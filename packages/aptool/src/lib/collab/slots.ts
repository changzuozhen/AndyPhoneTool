import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { hostname } from 'node:os';
import { dirname, join, resolve } from 'node:path';

import { type ActiveLockInfo, inspectActiveLocks, withCollabLock } from './locks.js';
import {
  collectLiveChangedFiles,
  detectScopeOverlaps,
  type OverlapMatch,
  parseScopeCsv,
} from './overlap.js';
import {
  type CollabPaths,
  ensureCollabDirs,
  formatShanghaiWorktreeDirName,
  hasGitRef,
  normalizeSlotId,
  parseSlotIdFromWorktreePath,
  parseSlotNumber,
  resolveCollabPaths,
  resolveMaxSlots,
  resolveRealPath,
  runGit,
  tryRunGit,
} from './paths.js';

export type SlotState = 'IDLE' | 'BUSY' | 'PARKED-DIRTY';

export type SlotLease = {
  slotId: string;
  worktreePath: string;
  branch: string | null;
  intent: string;
  scope: string[];
  baseRef: string;
  acquiredAt: string;
  updatedAt: string;
  pid: number;
  host: string;
};

export type SlotInfo = {
  slotId: string;
  slotNumber: number;
  worktreePath: string;
  state: SlotState;
  branch: string | null;
  detached: boolean;
  headOid: string | null;
  dirty: boolean;
  dirtyFiles: string[];
  activeGitOp: string | null;
  ahead: number;
  behind: number;
  lease: SlotLease | null;
  liveFiles: string[];
};

export type AnchorInfo = {
  worktreePath: string;
  branch: string | null;
  detached: boolean;
  headOid: string | null;
  dirty: boolean;
  dirtyFiles: string[];
  activeGitOp: string | null;
  liveFiles: string[];
};

export type CollabStatus = {
  maxSlots: number;
  paths: CollabPaths;
  baseRef: string;
  anchor: AnchorInfo;
  slots: SlotInfo[];
  nonStandardDirs: string[];
  poolCount: number;
  activeLocks: ActiveLockInfo[];
};

export type AcquireSlotOptions = {
  branch: string;
  intent?: string;
  scope?: string | string[];
  slot?: string;
  maxSlots?: number;
  reopen?: boolean;
  bootstrap?: boolean;
  strictOverlap?: boolean;
  offline?: boolean;
  baseRef?: string;
  startDir?: string;
};

export type AcquireSlotResult = {
  slot: SlotInfo;
  reused: boolean;
  created: boolean;
  bootstrapped: boolean;
  lease: SlotLease;
  overlaps: OverlapMatch[];
};

export type UpdateSlotLeaseOptions = {
  slot?: string;
  intent?: string;
  scope?: string | string[];
  startDir?: string;
};

export type UpdateSlotLeaseResult = {
  slotId: string;
  lease: SlotLease;
  overlaps: OverlapMatch[];
};

export type ReleaseSlotOptions = {
  slot?: string;
  deleteBranch?: boolean;
  offline?: boolean;
  startDir?: string;
};

export type ReleaseSlotResult = {
  slotId: string;
  worktreePath: string;
  previousBranch: string | null;
  deletedBranch: boolean;
  state: SlotState;
};

const ACTIVE_GIT_OP_MARKERS = [
  'rebase-merge',
  'rebase-apply',
  'MERGE_HEAD',
  'CHERRY_PICK_HEAD',
  'BISECT_LOG',
  'index.lock',
] as const;

const LOCK_SHA_MARKER = '.aptool-lock-sha256';
const WORKTREE_ENTRY_RELATIVE_TARGET = '../../packages/aptool';

function detectActiveGitOp(worktreePath: string): string | null {
  const rawGitDir = tryRunGit(worktreePath, ['rev-parse', '--git-dir']);
  if (!rawGitDir) return 'invalid-git-worktree';
  const gitDir = resolve(worktreePath, rawGitDir.trim());
  for (const marker of ACTIVE_GIT_OP_MARKERS) {
    if (existsSync(join(gitDir, marker))) {
      return marker;
    }
  }
  return null;
}

function listDirtyStatusFiles(worktreePath: string): string[] {
  const raw = tryRunGit(worktreePath, ['status', '--porcelain']);
  if (raw === null) return ['<invalid-git-worktree>'];
  return raw
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter(Boolean)
    .map((line) => line.slice(3).trim());
}

function resolveEffectiveBaseRef(repoPath: string, requestedBaseRef?: string): string {
  const candidate = requestedBaseRef?.trim() || 'origin/main';
  if (hasGitRef(repoPath, candidate)) return candidate;
  if (candidate !== 'main' && hasGitRef(repoPath, 'main')) return 'main';
  return 'HEAD';
}

function readBranchAndHead(worktreePath: string): {
  branch: string | null;
  detached: boolean;
  headOid: string | null;
} {
  const headOid = tryRunGit(worktreePath, ['rev-parse', 'HEAD'])?.trim() || null;
  const branchRef = tryRunGit(worktreePath, ['symbolic-ref', '--short', '-q', 'HEAD'])?.trim();
  if (branchRef) {
    return { branch: branchRef, detached: false, headOid };
  }
  return { branch: null, detached: true, headOid };
}

function countAheadBehind(worktreePath: string, baseRef: string): { ahead: number; behind: number } {
  if (!hasGitRef(worktreePath, 'HEAD') || !hasGitRef(worktreePath, baseRef)) {
    return { ahead: 0, behind: 0 };
  }
  const raw = tryRunGit(worktreePath, ['rev-list', '--left-right', '--count', `${baseRef}...HEAD`]);
  if (!raw) return { ahead: 0, behind: 0 };
  const parts = raw.trim().split(/\s+/);
  const behind = Number(parts[0] ?? 0);
  const ahead = Number(parts[1] ?? 0);
  return {
    ahead: Number.isFinite(ahead) ? ahead : 0,
    behind: Number.isFinite(behind) ? behind : 0,
  };
}

function leaseFilePath(leasesDir: string, slotId: string): string {
  return join(leasesDir, `${slotId}.json`);
}

function readLease(leasesDir: string, slotId: string): SlotLease | null {
  const file = leaseFilePath(leasesDir, slotId);
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as SlotLease;
  } catch {
    return null;
  }
}

function writeLease(leasesDir: string, lease: SlotLease): void {
  mkdirSync(leasesDir, { recursive: true });
  writeFileSync(leaseFilePath(leasesDir, lease.slotId), `${JSON.stringify(lease, null, 2)}\n`, 'utf8');
}

function removeLease(leasesDir: string, slotId: string): void {
  const file = leaseFilePath(leasesDir, slotId);
  if (existsSync(file)) {
    rmSync(file, { force: true });
  }
}

function inspectWorktree(
  worktreePath: string,
  baseRef: string,
  lease: SlotLease | null,
  slotId: string,
  slotNumber: number,
): SlotInfo {
  const dirtyFiles = listDirtyStatusFiles(worktreePath);
  const activeGitOp = detectActiveGitOp(worktreePath);
  const dirty = dirtyFiles.length > 0 || activeGitOp !== null;
  const { branch, detached, headOid } = readBranchAndHead(worktreePath);
  const { ahead, behind } = countAheadBehind(worktreePath, baseRef);
  const liveFiles = collectLiveChangedFiles(worktreePath, baseRef);

  let state: SlotState;
  if (dirty) {
    state = 'PARKED-DIRTY';
  } else if (lease !== null || (!detached && ahead > 0)) {
    state = 'BUSY';
  } else {
    state = 'IDLE';
  }

  return {
    slotId,
    slotNumber,
    worktreePath,
    state,
    branch,
    detached,
    headOid,
    dirty,
    dirtyFiles,
    activeGitOp,
    ahead,
    behind,
    lease,
    liveFiles,
  };
}

function inspectAnchor(anchorRoot: string, baseRef: string): AnchorInfo {
  const dirtyFiles = listDirtyStatusFiles(anchorRoot);
  const activeGitOp = detectActiveGitOp(anchorRoot);
  const dirty = dirtyFiles.length > 0 || activeGitOp !== null;
  const { branch, detached, headOid } = readBranchAndHead(anchorRoot);
  const liveFiles = collectLiveChangedFiles(anchorRoot, baseRef);

  return {
    worktreePath: anchorRoot,
    branch,
    detached,
    headOid,
    dirty,
    dirtyFiles,
    activeGitOp,
    liveFiles,
  };
}

function listPoolEntries(paths: CollabPaths): {
  slotDirs: Array<{ slotId: string; slotNumber: number; worktreePath: string }>;
  nonStandardDirs: string[];
} {
  if (!existsSync(paths.poolRoot)) {
    return { slotDirs: [], nonStandardDirs: [] };
  }

  const slotDirs: Array<{ slotId: string; slotNumber: number; worktreePath: string }> = [];
  const nonStandardDirs: string[] = [];

  for (const entry of readdirSync(paths.poolRoot, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    if (!entry.isDirectory()) continue;
    const fullPath = resolveRealPath(join(paths.poolRoot, entry.name));
    const slotId = parseSlotIdFromWorktreePath(fullPath, paths.poolRoot);
    if (slotId) {
      const slotNumber = parseSlotNumber(slotId);
      if (slotNumber !== null) {
        slotDirs.push({ slotId, slotNumber, worktreePath: fullPath });
        continue;
      }
    }
    nonStandardDirs.push(fullPath);
  }

  slotDirs.sort((a, b) => a.slotNumber - b.slotNumber);
  nonStandardDirs.sort((a, b) => a.localeCompare(b));
  return { slotDirs, nonStandardDirs };
}

function sha256File(filePath: string): string {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

function copyTreeWithApfsCow(srcDir: string, destDir: string): void {
  rmSync(destDir, { recursive: true, force: true });
  try {
    execFileSync('cp', ['-cR', srcDir, destDir], { stdio: ['ignore', 'pipe', 'pipe'] });
  } catch {
    rmSync(destDir, { recursive: true, force: true });
    execFileSync('cp', ['-R', srcDir, destDir], { stdio: ['ignore', 'pipe', 'pipe'] });
  }
}

function ensureAptoolWorkspaceSymlink(slotPath: string): void {
  const scopeDir = join(slotPath, 'node_modules', '@andyphonetool');
  const linkPath = join(scopeDir, 'aptool');
  if (!existsSync(join(slotPath, 'node_modules'))) return;

  mkdirSync(scopeDir, { recursive: true });
  try {
    const stat = lstatSync(linkPath);
    if (stat.isSymbolicLink() || stat.isDirectory() || stat.isFile()) {
      rmSync(linkPath, { recursive: true, force: true });
    }
  } catch {
    // link does not exist yet
  }
  symlinkSync(WORKTREE_ENTRY_RELATIVE_TARGET, linkPath);
}

export function bootstrapSlotEnv(anchorRoot: string, slotPath: string): void {
  const fileTargets = ['.env.local', 'scripts/npm-binary-mirrors.env', 'expo-env.d.ts'];
  for (const relPath of fileTargets) {
    const src = join(anchorRoot, relPath);
    if (!existsSync(src)) continue;
    const dest = join(slotPath, relPath);
    mkdirSync(dirname(dest), { recursive: true });
    cpSync(src, dest, { force: true });
  }

  const expoTypesSrc = join(anchorRoot, '.expo', 'types');
  if (existsSync(expoTypesSrc)) {
    const expoTypesDest = join(slotPath, '.expo', 'types');
    mkdirSync(dirname(expoTypesDest), { recursive: true });
    rmSync(expoTypesDest, { recursive: true, force: true });
    cpSync(expoTypesSrc, expoTypesDest, { recursive: true, force: true });
  }

  const anchorLockPath = join(anchorRoot, 'package-lock.json');
  const anchorNodeModules = join(anchorRoot, 'node_modules');
  const slotNodeModules = join(slotPath, 'node_modules');
  const expectedSha = existsSync(anchorLockPath) ? sha256File(anchorLockPath) : null;

  if (expectedSha && existsSync(anchorNodeModules)) {
    const shaMarkerPath = join(slotNodeModules, LOCK_SHA_MARKER);
    const currentSha = existsSync(shaMarkerPath)
      ? readFileSync(shaMarkerPath, 'utf8').trim()
      : null;

    if (currentSha !== expectedSha) {
      copyTreeWithApfsCow(anchorNodeModules, slotNodeModules);
      ensureAptoolWorkspaceSymlink(slotPath);
      writeFileSync(shaMarkerPath, `${expectedSha}\n`, 'utf8');
    } else {
      ensureAptoolWorkspaceSymlink(slotPath);
    }
  }

  const anchorAptoolNodeModules = join(anchorRoot, 'packages', 'aptool', 'node_modules');
  const slotAptoolNodeModules = join(slotPath, 'packages', 'aptool', 'node_modules');
  if (existsSync(anchorAptoolNodeModules)) {
    const subShaPath = join(slotAptoolNodeModules, LOCK_SHA_MARKER);
    const currentSubSha = existsSync(subShaPath)
      ? readFileSync(subShaPath, 'utf8').trim()
      : null;
    if (!existsSync(slotAptoolNodeModules) || (expectedSha && currentSubSha !== expectedSha)) {
      mkdirSync(dirname(slotAptoolNodeModules), { recursive: true });
      copyTreeWithApfsCow(anchorAptoolNodeModules, slotAptoolNodeModules);
      if (expectedSha) {
        writeFileSync(subShaPath, `${expectedSha}\n`, 'utf8');
      }
    }
  }

  const anchorAptoolDist = join(anchorRoot, 'packages', 'aptool', 'dist');
  const slotAptoolDist = join(slotPath, 'packages', 'aptool', 'dist');
  if (existsSync(anchorAptoolDist) && !existsSync(slotAptoolDist)) {
    mkdirSync(dirname(slotAptoolDist), { recursive: true });
    cpSync(anchorAptoolDist, slotAptoolDist, { recursive: true, force: true });
  }
}

export function getCollabStatus(opts?: {
  startDir?: string;
  maxSlots?: number;
  baseRef?: string;
}): CollabStatus {
  const paths = resolveCollabPaths(opts?.startDir);
  const maxSlots = resolveMaxSlots(opts?.maxSlots);
  const baseRef = resolveEffectiveBaseRef(paths.anchorRoot, opts?.baseRef);
  const anchor = inspectAnchor(paths.anchorRoot, baseRef);
  const { slotDirs, nonStandardDirs } = listPoolEntries(paths);

  const slots = slotDirs.map((entry) =>
    inspectWorktree(
      entry.worktreePath,
      baseRef,
      readLease(paths.leasesDir, entry.slotId),
      entry.slotId,
      entry.slotNumber,
    ),
  );

  return {
    maxSlots,
    paths,
    baseRef,
    anchor,
    slots,
    nonStandardDirs,
    poolCount: slotDirs.length + nonStandardDirs.length,
    activeLocks: inspectActiveLocks(paths.locksDir),
  };
}

function resolveSlotFromInput(status: CollabStatus, slotInput?: string): SlotInfo {
  if (slotInput?.trim()) {
    const normalized = normalizeSlotId(slotInput);
    const found = status.slots.find((s) => s.slotId === normalized);
    if (!found) {
      throw new Error(`未找到槽位 ${normalized}`);
    }
    return found;
  }

  const inferred = parseSlotIdFromWorktreePath(status.paths.currentRoot, status.paths.poolRoot);
  if (!inferred) {
    throw new Error('当前不在槽位 worktree 目录中，请通过 --slot <slotId> 指定目标槽位');
  }
  const found = status.slots.find((s) => s.slotId === inferred);
  if (!found) {
    throw new Error(`当前目录对应的槽位 ${inferred} 未在池中注册`);
  }
  return found;
}

function fetchOriginMainIfPresent(anchorRoot: string): void {
  const hasOrigin = tryRunGit(anchorRoot, ['remote', 'get-url', 'origin']) !== null;
  if (!hasOrigin) return;
  runGit(anchorRoot, ['fetch', 'origin', 'main']);
}

export async function acquireSlot(opts: AcquireSlotOptions): Promise<AcquireSlotResult> {
  const branch = opts.branch.trim();
  if (!branch) {
    throw new Error('--branch 不能为空');
  }
  if (branch === 'main' || branch === 'HEAD') {
    throw new Error(`禁止在协作槽位直接占用受保护分支: ${branch}`);
  }

  const paths = resolveCollabPaths(opts.startDir);
  const maxSlots = resolveMaxSlots(opts.maxSlots);
  ensureCollabDirs(paths);

  if (tryRunGit(paths.anchorRoot, ['check-ref-format', '--branch', branch]) === null) {
    throw new Error(`非法 Git 分支名: ${branch}`);
  }

  return withCollabLock(
    paths.locksDir,
    'pool',
    () => {
      if (!opts.offline) {
        fetchOriginMainIfPresent(paths.anchorRoot);
      }

      const status = getCollabStatus({
        startDir: paths.anchorRoot,
        maxSlots,
        baseRef: opts.baseRef,
      });
      const baseRef = status.baseRef;

      // Ensure branch isn't already checked out in anchor or any BUSY/PARKED-DIRTY slot
      if (status.anchor.branch === branch) {
        throw new Error(`分支 ${branch} 当前已在主工作区检出`);
      }
      const occupiedElsewhere = status.slots.find(
        (s) => s.branch === branch && s.state !== 'IDLE',
      );
      if (occupiedElsewhere) {
        throw new Error(
          `分支 ${branch} 已被 ${occupiedElsewhere.slotId} (${occupiedElsewhere.state}) 占用`,
        );
      }

      const branchExistsLocally = hasGitRef(paths.anchorRoot, `refs/heads/${branch}`);
      if (branchExistsLocally && !opts.reopen) {
        throw new Error(`本地分支 ${branch} 已存在；若需在槽位继续开发请加 --reopen`);
      }

      let targetSlotId: string;
      let targetSlotNumber: number;
      let slotPath: string;
      let created = false;
      let previousHeadOid: string | null = null;

      if (opts.slot?.trim()) {
        targetSlotId = normalizeSlotId(opts.slot);
        const parsedNum = parseSlotNumber(targetSlotId);
        if (parsedNum === null || parsedNum > maxSlots) {
          throw new Error(`指定槽位 ${targetSlotId} 超出最大上限 ${maxSlots}`);
        }
        targetSlotNumber = parsedNum;
        const existing = status.slots.find((s) => s.slotId === targetSlotId);
        if (existing) {
          if (existing.state !== 'IDLE') {
            throw new Error(
              `槽位 ${targetSlotId} 当前状态为 ${existing.state}，禁止抢占非 IDLE 槽位`,
            );
          }
          slotPath = existing.worktreePath;
          previousHeadOid = existing.headOid;
        } else {
          if (status.poolCount >= maxSlots) {
            throw new Error(
              `槽位池已满（当前 ${status.poolCount}/${maxSlots}，含非标准目录 ${status.nonStandardDirs.length} 个），拒绝新建 ${targetSlotId}`,
            );
          }
          slotPath = join(paths.poolRoot, formatShanghaiWorktreeDirName(targetSlotId));
          runGit(paths.anchorRoot, ['worktree', 'add', '--detach', slotPath, baseRef]);
          slotPath = resolveRealPath(slotPath);
          created = true;
        }
      } else {
        // Prefer an IDLE slot already on the target branch if reopening, otherwise lowest IDLE slot
        const idleSlots = status.slots.filter((s) => s.state === 'IDLE');
        const preferredIdle =
          idleSlots.find((s) => s.branch === branch) ?? idleSlots[0];

        if (preferredIdle) {
          targetSlotId = preferredIdle.slotId;
          targetSlotNumber = preferredIdle.slotNumber;
          slotPath = preferredIdle.worktreePath;
          previousHeadOid = preferredIdle.headOid;
        } else {
          if (status.poolCount >= maxSlots) {
            throw new Error(
              `槽位池已满（当前 ${status.poolCount}/${maxSlots}，含非标准目录 ${status.nonStandardDirs.length} 个），请先释放空闲槽位或增大 maxSlots`,
            );
          }
          const usedNumbers = new Set(status.slots.map((s) => s.slotNumber));
          let freeNum: number | null = null;
          for (let n = 1; n <= maxSlots; n += 1) {
            if (!usedNumbers.has(n)) {
              freeNum = n;
              break;
            }
          }
          if (freeNum === null) {
            throw new Error(`无可用槽位编号（1..${maxSlots} 已全部占用）`);
          }
          targetSlotNumber = freeNum;
          targetSlotId = `slot-${freeNum}`;
          slotPath = join(paths.poolRoot, formatShanghaiWorktreeDirName(targetSlotId));
          runGit(paths.anchorRoot, ['worktree', 'add', '--detach', slotPath, baseRef]);
          slotPath = resolveRealPath(slotPath);
          created = true;
        }
      }

      // If another IDLE slot happens to hold `branch`, detach it before switching
      const idleHoldingBranch = status.slots.find(
        (s) => s.slotId !== targetSlotId && s.state === 'IDLE' && s.branch === branch,
      );
      if (idleHoldingBranch) {
        runGit(idleHoldingBranch.worktreePath, ['switch', '--detach']);
      }

      const createdNewBranch = !branchExistsLocally;
      if (branchExistsLocally && opts.reopen) {
        runGit(slotPath, ['switch', branch]);
      } else {
        runGit(slotPath, ['switch', '-c', branch, baseRef]);
      }

      let bootstrapped = false;
      if (opts.bootstrap !== false) {
        bootstrapSlotEnv(paths.anchorRoot, slotPath);
        bootstrapped = true;
      }

      const scope = parseScopeCsv(opts.scope);
      const liveFiles = collectLiveChangedFiles(slotPath, baseRef);
      const targetScope = scope.length > 0 ? scope : liveFiles;
      const overlaps = detectScopeOverlaps({
        targetScope,
        targetSlotId,
        status,
      });

      if (opts.strictOverlap && overlaps.length > 0) {
        // Roll back slot checkout / worktree creation before throwing
        try {
          if (created) {
            runGit(paths.anchorRoot, ['worktree', 'remove', '--force', slotPath]);
          } else if (previousHeadOid) {
            runGit(slotPath, ['switch', '--detach', previousHeadOid]);
          } else {
            runGit(slotPath, ['switch', '--detach']);
          }
          if (createdNewBranch) {
            tryRunGit(paths.anchorRoot, ['branch', '-D', branch]);
          }
        } catch {
          // Best-effort rollback
        }

        const summary = overlaps
          .map(
            (o) =>
              `${o.owner}(${o.matchedPaths.map((m) => `${m.requested}<->${m.existing}`).join(', ')})`,
          )
          .join('; ');
        throw new Error(`检测到路径重叠（strictOverlap 已开启），拒绝分配槽位: ${summary}`);
      }

      const nowIso = new Date().toISOString();
      const lease: SlotLease = {
        slotId: targetSlotId,
        worktreePath: slotPath,
        branch,
        intent: opts.intent?.trim() ?? '',
        scope,
        baseRef,
        acquiredAt: nowIso,
        updatedAt: nowIso,
        pid: process.pid,
        host: hostname(),
      };
      writeLease(paths.leasesDir, lease);

      const finalSlot = inspectWorktree(slotPath, baseRef, lease, targetSlotId, targetSlotNumber);

      return {
        slot: finalSlot,
        reused: !created,
        created,
        bootstrapped,
        lease,
        overlaps,
      };
    },
    { purpose: `acquire:${branch}` },
  );
}

export async function updateSlotLease(opts: UpdateSlotLeaseOptions): Promise<UpdateSlotLeaseResult> {
  const paths = resolveCollabPaths(opts.startDir);
  ensureCollabDirs(paths);

  return withCollabLock(
    paths.locksDir,
    'pool',
    () => {
      const status = getCollabStatus({ startDir: paths.anchorRoot });
      const target = resolveSlotFromInput(status, opts.slot);

      if (target.state === 'IDLE') {
        throw new Error(`槽位 ${target.slotId} 当前为 IDLE，请先执行 slot acquire`);
      }

      const nowIso = new Date().toISOString();
      const prevLease = target.lease;
      const nextScope =
        opts.scope !== undefined ? parseScopeCsv(opts.scope) : (prevLease?.scope ?? []);
      const nextIntent =
        opts.intent !== undefined ? opts.intent.trim() : (prevLease?.intent ?? '');

      const lease: SlotLease = {
        slotId: target.slotId,
        worktreePath: target.worktreePath,
        branch: target.branch,
        intent: nextIntent,
        scope: nextScope,
        baseRef: prevLease?.baseRef ?? status.baseRef,
        acquiredAt: prevLease?.acquiredAt ?? nowIso,
        updatedAt: nowIso,
        pid: process.pid,
        host: hostname(),
      };

      writeLease(paths.leasesDir, lease);

      const overlapTargets = nextScope.length > 0 ? nextScope : target.liveFiles;
      const overlaps = detectScopeOverlaps({
        targetScope: overlapTargets,
        targetSlotId: target.slotId,
        status,
      });

      return {
        slotId: target.slotId,
        lease,
        overlaps,
      };
    },
    { purpose: `update:${opts.slot ?? 'current'}` },
  );
}

export async function releaseSlot(opts?: ReleaseSlotOptions): Promise<ReleaseSlotResult> {
  const paths = resolveCollabPaths(opts?.startDir);
  ensureCollabDirs(paths);

  return withCollabLock(
    paths.locksDir,
    'pool',
    () => {
      if (!opts?.offline) {
        try {
          fetchOriginMainIfPresent(paths.anchorRoot);
        } catch {
          // Non-fatal in release when checking local ahead state
        }
      }

      const status = getCollabStatus({ startDir: paths.anchorRoot });
      const target = resolveSlotFromInput(status, opts?.slot);

      if (target.dirty || target.state === 'PARKED-DIRTY') {
        throw new Error(
          `槽位 ${target.slotId} 处于 PARKED-DIRTY（存在未提交改动或进行中的 Git 操作），拒绝释放`,
        );
      }

      const { ahead } = countAheadBehind(target.worktreePath, status.baseRef);
      if (!target.detached && ahead > 0 && !opts?.deleteBranch) {
        throw new Error(
          `槽位 ${target.slotId} 分支 ${target.branch} 尚有 ${ahead} 个未合入提交（ahead > 0）；请先 slot land 或传 --delete-branch`,
        );
      }

      const previousBranch = target.branch;
      if (!target.detached) {
        runGit(target.worktreePath, ['switch', '--detach']);
      }

      let deletedBranch = false;
      if (opts?.deleteBranch && previousBranch && previousBranch !== 'main') {
        runGit(target.worktreePath, ['branch', ahead > 0 ? '-D' : '-d', previousBranch]);
        deletedBranch = true;
      }

      removeLease(paths.leasesDir, target.slotId);
      const updated = inspectWorktree(
        target.worktreePath,
        status.baseRef,
        null,
        target.slotId,
        target.slotNumber,
      );

      return {
        slotId: target.slotId,
        worktreePath: target.worktreePath,
        previousBranch,
        deletedBranch,
        state: updated.state,
      };
    },
    { purpose: `release:${opts?.slot ?? 'current'}` },
  );
}
