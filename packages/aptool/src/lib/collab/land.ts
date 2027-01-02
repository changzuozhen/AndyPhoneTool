import { execFileSync, spawn } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { withCollabLock } from './locks.js';
import {
  ensureCollabDirs,
  normalizeSlotId,
  parseSlotIdFromWorktreePath,
  resolveCollabPaths,
  runGit,
  tryRunGit,
} from './paths.js';
import { scanDiffForPrivacyViolations } from './privacy.js';
import { shipRelease, type ShipReleaseResult } from './ship.js';
import { getCollabStatus } from './slots.js';

export type LandSlotOptions = {
  startDir?: string;
  slot?: string;
  ship?: boolean;
  docsOnly?: boolean;
  remote?: string;
  githubUser?: string;
  skipVerify?: boolean;
  skipPrivacyCheck?: boolean;
  verifyCommand?: string;
  verifyFn?: (cwd: string) => Promise<void> | void;
  waitTimeoutMs?: number;
  iconNote?: string;
};

export type LandSlotResult = {
  ok: true;
  slotId: string;
  worktreePath: string;
  branch: string;
  remote: string;
  landedOid: string;
  rebased: boolean;
  alreadyUpToDate: boolean;
  verifyRuns: number;
  shipResult?: ShipReleaseResult;
};

function extractGithubOwnerFromRemoteUrl(remoteUrl: string): string | null {
  const trimmed = remoteUrl.trim();
  // SSH: git@github.com:owner/repo.git or ssh://git@github.com/owner/repo.git
  const sshMatch = trimmed.match(/github\.com[:/]([^/]+)\/[^/]+?(?:\.git)?$/i);
  if (sshMatch?.[1]) {
    return sshMatch[1];
  }
  return null;
}

export function resolveGithubPushEnv(
  slotPath: string,
  remote: string,
  explicitUser?: string,
): NodeJS.ProcessEnv | undefined {
  let owner = explicitUser?.trim() || null;
  if (!owner) {
    const remoteUrl = tryRunGit(slotPath, ['remote', 'get-url', remote]);
    if (remoteUrl) {
      owner = extractGithubOwnerFromRemoteUrl(remoteUrl);
    }
  }
  if (!owner) return undefined;

  const cleanEnv: NodeJS.ProcessEnv = { ...process.env };
  delete cleanEnv.GH_TOKEN;
  delete cleanEnv.GITHUB_TOKEN;

  try {
    const token = execFileSync('gh', ['auth', 'token', '--user', owner], {
      env: cleanEnv,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
    if (!token) return undefined;

    const existingCountRaw = Number.parseInt(cleanEnv.GIT_CONFIG_COUNT ?? '0', 10);
    const baseIndex =
      Number.isFinite(existingCountRaw) && existingCountRaw > 0 ? existingCountRaw : 0;

    // Reset inherited credential helpers (e.g. ~/.gitconfig `env -u GH_TOKEN ...`)
    // and inject an inline helper reading APTOOL_GH_PUSH_TOKEN from subprocess env only.
    const configOverrides: Array<[string, string]> = [
      ['credential.helper', ''],
      ['credential.https://github.com.helper', ''],
      [
        'credential.https://github.com.helper',
        '!f() { test "$1" = get && printf "username=x-access-token\\npassword=%s\\n" "$APTOOL_GH_PUSH_TOKEN"; }; f',
      ],
    ];

    const pushEnv: NodeJS.ProcessEnv = {
      ...cleanEnv,
      APTOOL_GH_PUSH_TOKEN: token,
      GH_TOKEN: token,
      GITHUB_TOKEN: token,
      GIT_CONFIG_COUNT: String(baseIndex + configOverrides.length),
    };

    configOverrides.forEach(([key, value], offset) => {
      const idx = baseIndex + offset;
      pushEnv[`GIT_CONFIG_KEY_${idx}`] = key;
      pushEnv[`GIT_CONFIG_VALUE_${idx}`] = value;
    });

    return pushEnv;
  } catch {
    return undefined;
  }
}

async function runShellVerify(cwd: string, command: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn('sh', ['-lc', command], {
      cwd,
      env: { ...process.env, EXPO_NO_TELEMETRY: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const chunks: string[] = [];
    const appendChunk = (data: Buffer) => {
      chunks.push(data.toString('utf8'));
    };
    child.stdout?.on('data', appendChunk);
    child.stderr?.on('data', appendChunk);
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) {
        resolve();
      } else {
        const tail = chunks.join('').slice(-4000);
        reject(new Error(`校验命令失败 (${code}): ${command}\n${tail}`));
      }
    });
  });
}

async function runVerifyStep(
  slotPath: string,
  opts: LandSlotOptions,
): Promise<boolean> {
  if (opts.skipVerify) return false;
  if (opts.verifyFn) {
    await opts.verifyFn(slotPath);
    return true;
  }
  const command = opts.verifyCommand?.trim() || 'npm run verify';
  await runShellVerify(slotPath, command);
  return true;
}

function assertPrivacyClean(slotPath: string, baseRef: string, skip?: boolean): void {
  if (skip) return;
  const result = scanDiffForPrivacyViolations(slotPath, baseRef);
  if (!result.ok) {
    const details = result.violations
      .map((v) => `${v.file}${v.line ? `:${v.line}` : ''} [${v.rule}] ${v.detail}`)
      .join('; ');
    throw new Error(`隐私门禁拦截: ${details}`);
  }
}

export async function landSlot(opts: LandSlotOptions = {}): Promise<LandSlotResult> {
  const paths = resolveCollabPaths(opts.startDir);
  ensureCollabDirs(paths);

  const status = getCollabStatus({ startDir: paths.anchorRoot });
  const inferredSlotId = opts.slot?.trim()
    ? normalizeSlotId(opts.slot)
    : parseSlotIdFromWorktreePath(paths.currentRoot, paths.poolRoot);

  if (!inferredSlotId) {
    throw new Error('禁止对主工作区执行 slot land；请在槽位 worktree 内执行或传 --slot <slotId>');
  }

  const slotInfo = status.slots.find((s) => s.slotId === inferredSlotId);
  if (!slotInfo) {
    throw new Error(`未找到槽位: ${inferredSlotId}`);
  }
  if (slotInfo.worktreePath === paths.anchorRoot) {
    throw new Error('禁止对主工作区（anchorRoot）执行 slot land');
  }

  const slotPath = slotInfo.worktreePath;
  const assertReadyToLand = () => {
    const current = getCollabStatus({ startDir: paths.anchorRoot }).slots.find(
      (s) => s.slotId === inferredSlotId,
    );
    if (!current) {
      throw new Error(`槽位 ${inferredSlotId} 已不存在`);
    }
    if (current.dirty || current.activeGitOp) {
      throw new Error(`槽位 ${inferredSlotId} 存在未提交改动或进行中的 Git 操作，拒绝合入`);
    }
    if (current.detached || !current.branch) {
      throw new Error(`槽位 ${inferredSlotId} 当前处于 detached HEAD，无法合入`);
    }
    if (current.branch === 'main') {
      throw new Error(`槽位 ${inferredSlotId} 当前分支为 main，禁止直接合入`);
    }
    return current.branch;
  };

  const initialBranch = assertReadyToLand();
  const remote = opts.remote?.trim() || 'origin';
  const remoteMainRef = `${remote}/main`;

  let verifyRuns = 0;

  // Pre-lock validation round
  assertPrivacyClean(slotPath, remoteMainRef, opts.skipPrivacyCheck);
  if (await runVerifyStep(slotPath, opts)) {
    verifyRuns += 1;
  }

  const landOutput = await withCollabLock(
    paths.locksDir,
    'land',
    async () => {
      const branch = assertReadyToLand();
      if (branch !== initialBranch) {
        throw new Error(`槽位分支在等待锁期间发生变化: ${initialBranch} -> ${branch}`);
      }

      runGit(slotPath, ['fetch', remote, 'main']);
      const remoteMainOid = runGit(slotPath, ['rev-parse', remoteMainRef]).trim();
      let headOid = runGit(slotPath, ['rev-parse', 'HEAD']).trim();
      const mergeBase = runGit(slotPath, ['merge-base', 'HEAD', remoteMainOid]).trim();

      let rebased = false;
      const alreadyUpToDate = headOid === remoteMainOid;

      if (!alreadyUpToDate) {
        if (mergeBase !== remoteMainOid) {
          try {
            runGit(slotPath, ['rebase', remoteMainRef]);
          } catch (error) {
            tryRunGit(slotPath, ['rebase', '--abort']);
            const msg = error instanceof Error ? error.message : String(error);
            throw new Error(`rebase ${remoteMainRef} 冲突，已中止 rebase 并释放 land 锁: ${msg}`);
          }
          rebased = true;
          headOid = runGit(slotPath, ['rev-parse', 'HEAD']).trim();

          // Mandatory post-rebase privacy scan and verify re-run
          assertPrivacyClean(slotPath, remoteMainRef, opts.skipPrivacyCheck);
          if (await runVerifyStep(slotPath, opts)) {
            verifyRuns += 1;
          }
        }

        const pushEnv = resolveGithubPushEnv(slotPath, remote, opts.githubUser);
        runGit(slotPath, ['push', remote, 'HEAD:refs/heads/main'], pushEnv);

        runGit(slotPath, ['fetch', remote, 'main']);
        const verifiedRemoteOid = runGit(slotPath, ['rev-parse', remoteMainRef]).trim();
        if (verifiedRemoteOid !== headOid) {
          throw new Error(
            `推送后校验失败：HEAD (${headOid}) !== ${remoteMainRef} (${verifiedRemoteOid})`,
          );
        }
      }

      // Immediately return slot to IDLE
      runGit(slotPath, ['switch', '--detach', headOid]);
      runGit(slotPath, ['branch', '-d', branch]);

      const leaseFile = join(paths.leasesDir, `${inferredSlotId}.json`);
      if (existsSync(leaseFile)) {
        rmSync(leaseFile, { force: true });
      }

      return {
        branch,
        landedOid: headOid,
        rebased,
        alreadyUpToDate,
      };
    },
    {
      purpose: `land:${inferredSlotId}:${initialBranch}`,
      waitTimeoutMs: opts.waitTimeoutMs,
    },
  );

  let shipResult: ShipReleaseResult | undefined;
  if (opts.ship && !opts.docsOnly) {
    shipResult = await shipRelease({
      startDir: paths.anchorRoot,
      minCommit: landOutput.landedOid,
      remote,
      yes: true,
      iconNote: opts.iconNote,
      waitTimeoutMs: opts.waitTimeoutMs,
    });
  }

  return {
    ok: true,
    slotId: inferredSlotId,
    worktreePath: slotPath,
    branch: landOutput.branch,
    remote,
    landedOid: landOutput.landedOid,
    rebased: landOutput.rebased,
    alreadyUpToDate: landOutput.alreadyUpToDate,
    verifyRuns,
    ...(shipResult ? { shipResult } : {}),
  };
}
