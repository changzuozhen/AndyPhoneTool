import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      specifier.endsWith('.js') &&
      (specifier.startsWith('./') || specifier.startsWith('../')) &&
      context.parentURL?.includes('/packages/aptool/src/')
    ) {
      const candidate = new URL(specifier.replace(/\.js$/, '.ts'), context.parentURL);
      if (existsSync(fileURLToPath(candidate))) {
        return { url: candidate.href, shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  },
});

const collab = await import('../packages/aptool/src/lib/collab/index.ts');

const {
  DEFAULT_MAX_SLOTS,
  acquireSlot,
  collectLiveChangedFiles,
  detectScopeOverlaps,
  formatShanghaiWorktreeDirName,
  getCollabStatus,
  inspectActiveLocks,
  landSlot,
  normalizeScopePath,
  parseScopeCsv,
  parseSlotIdFromWorktreePath,
  pathsOverlap,
  releaseSlot,
  resolveCollabPaths,
  scanDiffForPrivacyViolations,
  shipRelease,
  updateSlotLease,
  withCollabLock,
} = collab;

interface TempFixture {
  rootDir: string;
  bareRemote: string;
  anchorRoot: string;
  poolRoot: string;
  cleanup: () => void;
}

function git(cwd: string, args: string[], env?: NodeJS.ProcessEnv): string {
  return execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    env: env ? { ...process.env, ...env } : process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function commitAll(cwd: string, message: string): string {
  git(cwd, ['add', '-A']);
  git(cwd, [
    '-c',
    'user.name=Collab Test',
    '-c',
    'user.email=collab-test@example.invalid',
    'commit',
    '-qm',
    message,
  ]);
  return git(cwd, ['rev-parse', 'HEAD']);
}

function createTempCollabFixture(): TempFixture {
  const rootDir = realpathSync(mkdtempSync(join(tmpdir(), 'aptool-collab-test-')));
  const bareRemote = join(rootDir, 'remote.git');
  const anchorRoot = join(rootDir, 'AndyPhoneTool');
  const poolRoot = join(rootDir, 'AndyPhoneTool-worktrees');

  execFileSync('git', ['init', '--bare', '-b', 'main', bareRemote], { stdio: 'ignore' });
  mkdirSync(anchorRoot, { recursive: true });
  git(anchorRoot, ['init', '-b', 'main']);
  git(anchorRoot, ['config', 'user.name', 'Collab Test']);
  git(anchorRoot, ['config', 'user.email', 'collab-test@example.invalid']);

  writeFileSync(join(anchorRoot, '.gitignore'), '.env.local\n.env.*.local\nnode_modules/\n', 'utf8');
  writeFileSync(join(anchorRoot, 'README.md'), '# Fixture Repo\n', 'utf8');
  mkdirSync(join(anchorRoot, 'src/features/home'), { recursive: true });
  mkdirSync(join(anchorRoot, 'src/features/settings'), { recursive: true });
  mkdirSync(join(anchorRoot, 'docs'), { recursive: true });
  writeFileSync(join(anchorRoot, 'src/features/home/index.ts'), 'export const home = 1;\n', 'utf8');
  writeFileSync(join(anchorRoot, 'src/features/settings/index.ts'), 'export const settings = 1;\n', 'utf8');
  writeFileSync(join(anchorRoot, 'docs/guide.md'), '# Guide\n', 'utf8');
  commitAll(anchorRoot, 'chore: initial fixture');

  git(anchorRoot, ['remote', 'add', 'origin', bareRemote]);
  git(anchorRoot, ['push', '-u', 'origin', 'main']);

  return {
    rootDir,
    bareRemote,
    anchorRoot,
    poolRoot,
    cleanup: () => {
      rmSync(rootDir, { recursive: true, force: true });
    },
  };
}

function writeAndCommit(wtPath: string, relPath: string, content: string, message: string): string {
  const fullPath = join(wtPath, relPath);
  mkdirSync(dirname(fullPath), { recursive: true });
  writeFileSync(fullPath, content, 'utf8');
  git(wtPath, ['add', relPath]);
  git(wtPath, [
    '-c',
    'user.name=Collab Test',
    '-c',
    'user.email=collab-test@example.invalid',
    'commit',
    '-qm',
    message,
  ]);
  return git(wtPath, ['rev-parse', 'HEAD']);
}

test('Scenario 1: 默认 8 槽位上限、可配置上限、释放后复用及满池 fail closed', async () => {
  assert.equal(DEFAULT_MAX_SLOTS, 8);

  const fixture = createTempCollabFixture();
  try {
    const paths = resolveCollabPaths(fixture.anchorRoot);
    assert.equal(paths.anchorRoot, fixture.anchorRoot);
    assert.equal(paths.poolRoot, fixture.poolRoot);
    assert.equal(paths.gitCommonDir, join(fixture.anchorRoot, '.git'));
    assert.equal(paths.collabDir, join(fixture.anchorRoot, '.git', 'aptool-collab'));

    const dirName = formatShanghaiWorktreeDirName('slot-3', new Date('2026-12-31T16:05:09Z'));
    assert.equal(dirName, '20270101-000509-slot-3-slot');
    assert.equal(parseSlotIdFromWorktreePath(join(fixture.poolRoot, dirName), fixture.poolRoot), 'slot-3');
    assert.equal(parseSlotIdFromWorktreePath(join(fixture.poolRoot, 'legacy-slot-2'), fixture.poolRoot), null);

    // maxSlots: 3 allocation
    const s1 = await acquireSlot({
      startDir: fixture.anchorRoot,
      branch: 'feat/task-1',
      intent: 'task 1',
      scope: 'src/features/home',
      maxSlots: 3,
      bootstrap: false,
      offline: true,
    });
    const s2 = await acquireSlot({
      startDir: fixture.anchorRoot,
      branch: 'feat/task-2',
      intent: 'task 2',
      scope: 'src/features/settings',
      maxSlots: 3,
      bootstrap: false,
      offline: true,
    });
    const s3 = await acquireSlot({
      startDir: fixture.anchorRoot,
      branch: 'feat/task-3',
      intent: 'task 3',
      scope: 'docs',
      maxSlots: 3,
      bootstrap: false,
      offline: true,
    });

    assert.equal(s1.slot.slotId, 'slot-1');
    assert.equal(s2.slot.slotId, 'slot-2');
    assert.equal(s3.slot.slotId, 'slot-3');

    // Pool full => fail closed
    await assert.rejects(
      () =>
        acquireSlot({
          startDir: fixture.anchorRoot,
          branch: 'feat/task-4',
          intent: 'overflow',
          maxSlots: 3,
          bootstrap: false,
          offline: true,
        }),
      /max|上限|full|已满|slot/i,
    );

    // Release slot-2 and verify reuse
    await releaseSlot({
      startDir: fixture.anchorRoot,
      slot: 'slot-2',
      offline: true,
    });
    const reused = await acquireSlot({
      startDir: fixture.anchorRoot,
      branch: 'feat/task-4',
      intent: 'reuse slot-2',
      scope: 'docs/guide.md',
      maxSlots: 3,
      bootstrap: false,
      offline: true,
    });
    assert.equal(reused.slot.slotId, 'slot-2');
    assert.equal(reused.slot.worktreePath, s2.slot.worktreePath);

    // Verify status reflects maxSlots=3 and 3 occupied slots
    const status = getCollabStatus({ startDir: fixture.anchorRoot, maxSlots: 3 });
    assert.equal(status.maxSlots, 3);
    assert.equal(status.slots.length, 3);
    assert.ok(status.slots.every((s) => s.state === 'BUSY'));
  } finally {
    fixture.cleanup();
  }
});

test('Scenario 2: 槽位三态（IDLE / BUSY / PARKED-DIRTY）识别、脏槽位防抢占与防 release 保护', async () => {
  const fixture = createTempCollabFixture();
  try {
    const acquired = await acquireSlot({
      startDir: fixture.anchorRoot,
      branch: 'feat/dirty-guard',
      intent: 'test state machine',
      scope: 'src/features/home',
      bootstrap: false,
      offline: true,
    });

    // Initially BUSY (clean + lease active)
    let status = getCollabStatus({ startDir: fixture.anchorRoot });
    let slot1 = status.slots.find((s) => s.slotId === 'slot-1');
    assert.ok(slot1);
    assert.equal(slot1.state, 'BUSY');

    // Release clean slot with no ahead commits => IDLE
    await releaseSlot({
      startDir: fixture.anchorRoot,
      slot: 'slot-1',
      offline: true,
    });
    status = getCollabStatus({ startDir: fixture.anchorRoot });
    slot1 = status.slots.find((s) => s.slotId === 'slot-1');
    assert.ok(slot1);
    assert.equal(slot1.state, 'IDLE');

    // Dirty the released slot => PARKED-DIRTY
    writeFileSync(join(acquired.slot.worktreePath, 'src/features/home/wip.ts'), 'export const wip = true;\n', 'utf8');
    status = getCollabStatus({ startDir: fixture.anchorRoot });
    slot1 = status.slots.find((s) => s.slotId === 'slot-1');
    assert.ok(slot1);
    assert.equal(slot1.state, 'PARKED-DIRTY');

    // Acquiring another branch must NOT preempt PARKED-DIRTY slot-1
    const second = await acquireSlot({
      startDir: fixture.anchorRoot,
      branch: 'feat/second-clean',
      intent: 'avoid dirty slot',
      bootstrap: false,
      offline: true,
    });
    assert.equal(second.slot.slotId, 'slot-2');

    // Force-releasing dirty slot-1 must fail closed
    await assert.rejects(
      () =>
        releaseSlot({
          startDir: fixture.anchorRoot,
          slot: 'slot-1',
          offline: true,
        }),
      /dirty|脏|uncommitted|未提交|PARKED/i,
    );

    // Clean slot-1 and test ahead > 0 protection against release
    rmSync(join(acquired.slot.worktreePath, 'src/features/home/wip.ts'));
    git(acquired.slot.worktreePath, ['switch', '-c', 'feat/unpushed']);
    writeAndCommit(acquired.slot.worktreePath, 'docs/unpushed.md', 'wip\n', 'feat: unpushed commit');
    await assert.rejects(
      () =>
        releaseSlot({
          startDir: fixture.anchorRoot,
          slot: 'slot-1',
          offline: true,
        }),
      /ahead|未推送|unpushed|commit/i,
    );
  } finally {
    fixture.cleanup();
  }
});

test('Scenario 3: 重叠雷达（同路径/父子目录/脏 anchor 主仓）与 strictOverlap 阻断', async () => {
  assert.equal(normalizeScopePath('./src/features/home/'), 'src/features/home');
  assert.deepEqual(parseScopeCsv(' src/a , ./src/b/ , src/a '), ['src/a', 'src/b']);
  assert.equal(pathsOverlap('src/features', 'src/features/home/index.ts'), true);
  assert.equal(pathsOverlap('src/features/home', 'src/features/settings'), false);
  assert.equal(pathsOverlap('.', 'docs/guide.md'), true);

  const fixture = createTempCollabFixture();
  try {
    // Dirty anchor file should be detected by overlap radar
    writeFileSync(join(fixture.anchorRoot, 'docs/guide.md'), '# Modified in Anchor\n', 'utf8');
    const liveAnchorFiles = collectLiveChangedFiles(fixture.anchorRoot, 'origin/main');
    assert.ok(liveAnchorFiles.includes('docs/guide.md'));

    // Acquire slot-1 touching src/features/home
    await acquireSlot({
      startDir: fixture.anchorRoot,
      branch: 'feat/home-ui',
      intent: 'home polish',
      scope: 'src/features/home',
      bootstrap: false,
      offline: true,
    });

    // Overlap with anchor dirty file (docs/guide.md) when requesting docs/
    const anchorOverlap = await acquireSlot({
      startDir: fixture.anchorRoot,
      branch: 'docs/update-guide',
      intent: 'update docs',
      scope: 'docs',
      bootstrap: false,
      offline: true,
      strictOverlap: false,
    });
    assert.ok(anchorOverlap.overlaps.length > 0);
    assert.ok(anchorOverlap.overlaps.some((o) => o.owner === 'anchor' || o.worktreePath === fixture.anchorRoot));

    // Update slot-2 scope to parent directory of slot-1
    await updateSlotLease({
      startDir: fixture.anchorRoot,
      slot: 'slot-2',
      scope: 'src/features',
    });
    const manualOverlaps = detectScopeOverlaps({
      targetScope: ['src/features/home/index.ts'],
      targetSlotId: 'slot-3',
      status: getCollabStatus({ startDir: fixture.anchorRoot }),
    });
    assert.ok(manualOverlaps.length >= 2);

    // strictOverlap: true must reject and NOT keep a new slot/lease
    await assert.rejects(
      () =>
        acquireSlot({
          startDir: fixture.anchorRoot,
          branch: 'feat/home-conflict',
          intent: 'conflicting home edit',
          scope: 'src/features/home/card.ts',
          bootstrap: false,
          offline: true,
          strictOverlap: true,
        }),
      /overlap|重叠|conflict/i,
    );
    const afterReject = getCollabStatus({ startDir: fixture.anchorRoot });
    assert.equal(afterReject.slots.find((s) => s.slotId === 'slot-3'), undefined);
  } finally {
    fixture.cleanup();
  }
});

test('Scenario 4: withCollabLock 陈旧死锁自愈与并发排队', async () => {
  const workDir = mkdtempSync(join(tmpdir(), 'aptool-lock-test-'));
  try {
    const locksDir = join(workDir, 'locks');
    mkdirSync(locksDir, { recursive: true });

    // Plant a stale lock owned by a non-existent PID
    const staleLockDir = join(locksDir, 'pool.lock');
    mkdirSync(staleLockDir, { recursive: true });
    writeFileSync(
      join(staleLockDir, 'owner.json'),
      JSON.stringify({
        pid: 999999,
        host: 'test-host',
        purpose: 'stale-test',
        acquiredAt: new Date(Date.now() - 60_000).toISOString(),
      }),
      'utf8',
    );

    const recovered = await withCollabLock(
      locksDir,
      'pool',
      async () => {
        const active = inspectActiveLocks(locksDir);
        assert.equal(active.length, 1);
        assert.equal(active[0]?.owner?.pid, process.pid);
        return 'ok';
      },
      { waitTimeoutMs: 5_000, pollMs: 20 },
    );
    assert.equal(recovered, 'ok');
    assert.equal(inspectActiveLocks(locksDir).length, 0);

    // Concurrent serialization test: two callers must never overlap inside critical section
    let inFlight = 0;
    let maxInFlight = 0;
    const order: string[] = [];

    const runTask = (name: string, delayMs: number) =>
      withCollabLock(
        locksDir,
        'land',
        async () => {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          order.push(`start:${name}`);
          await new Promise((resolve) => setTimeout(resolve, delayMs));
          order.push(`end:${name}`);
          inFlight -= 1;
          return name;
        },
        { waitTimeoutMs: 5_000, pollMs: 20 },
      );

    const results = await Promise.all([runTask('a', 80), runTask('b', 40)]);
    assert.deepEqual(results, ['a', 'b']);
    assert.equal(maxInFlight, 1);
    assert.deepEqual(order, ['start:a', 'end:a', 'start:b', 'end:b']);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('Scenario 5: scanDiffForPrivacyViolations 拦截违禁文件与敏感新增行并放行正常提交', () => {
  const fixture = createTempCollabFixture();
  try {
    // Clean normal commit passes
    git(fixture.anchorRoot, ['switch', '-c', 'feat/clean-doc']);
    writeAndCommit(fixture.anchorRoot, 'docs/clean.md', '# Clean Doc\nSafe content.\n', 'docs: add clean note');
    const cleanResult = scanDiffForPrivacyViolations(fixture.anchorRoot, 'origin/main');
    assert.equal(cleanResult.ok, true);
    assert.equal(cleanResult.violations.length, 0);

    // Add forbidden file (.env.local force-added)
    writeFileSync(join(fixture.anchorRoot, '.env.local'), 'EXPO_PUBLIC_DEMO=1\n', 'utf8');
    git(fixture.anchorRoot, ['add', '-f', '.env.local']);
    git(fixture.anchorRoot, ['commit', '-qm', 'test: add env local']);

    // Add sensitive content lines dynamically (avoid hardcoding real usernames/tokens)
    const currentUser = userInfo().username;
    const dynamicHomePath = ['/Users', currentUser, 'secret.txt'].join('/');
    const dynamicTeamLine = `${'DEVELOPMENT'}_TEAM = TEST999999`;
    const dynamicGhToken = `${'gh'}${'p_'}${'x'.repeat(24)}`;
    const dynamicPemHeader = `-----BEGIN ${'PRIVATE KEY'}-----`;

    writeAndCommit(
      fixture.anchorRoot,
      'docs/leaks.md',
      [dynamicHomePath, dynamicTeamLine, dynamicGhToken, dynamicPemHeader, ''].join('\n'),
      'test: add synthetic leaks',
    );

    const leakResult = scanDiffForPrivacyViolations(fixture.anchorRoot, 'origin/main');
    assert.equal(leakResult.ok, false);
    const serialized = JSON.stringify(leakResult.violations);
    assert.match(serialized, /\.env\.local/);
    assert.match(serialized, new RegExp(currentUser.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.match(serialized, /DEVELOPMENT_TEAM/);
    assert.match(serialized, /ghp_/);
    assert.match(serialized, /PRIVATE KEY/);
  } finally {
    fixture.cleanup();
  }
});

test('Scenario 6: 双槽并发 landSlot 自动 rebase + verify + FF push 与 shipRelease 脏仓阻断及合并搭车跳过', async () => {
  const fixture = createTempCollabFixture();
  try {
    const s1 = await acquireSlot({
      startDir: fixture.anchorRoot,
      branch: 'feat/slot1-change',
      intent: 'change home',
      scope: 'src/features/home',
      bootstrap: false,
      offline: true,
    });
    const s2 = await acquireSlot({
      startDir: fixture.anchorRoot,
      branch: 'feat/slot2-change',
      intent: 'change settings',
      scope: 'src/features/settings',
      bootstrap: false,
      offline: true,
    });

    writeAndCommit(s1.slot.worktreePath, 'src/features/home/a.ts', 'export const a = 1;\n', 'feat: add a');
    writeAndCommit(s2.slot.worktreePath, 'src/features/settings/b.ts', 'export const b = 2;\n', 'feat: add b');

    const verifyRuns: string[] = [];
    const runVerify = async (cwd: string) => {
      verifyRuns.push(cwd);
    };

    // Concurrent landing of both slots must serialize, rebase the second, re-verify, and FF push
    const [land1, land2] = await Promise.all([
      landSlot({
        startDir: s1.slot.worktreePath,
        slot: 'slot-1',
        remote: 'origin',
        verifyFn: runVerify,
      }),
      landSlot({
        startDir: s2.slot.worktreePath,
        slot: 'slot-2',
        remote: 'origin',
        verifyFn: runVerify,
      }),
    ]);

    assert.equal(land1.ok, true);
    assert.equal(land2.ok, true);
    // At least 3 verify runs total: slot1 (1) + slot2 initial (1) + slot2 post-rebase (1)
    assert.ok(verifyRuns.length >= 3, `expected >= 3 verify runs, got ${verifyRuns.length}`);

    // Verify linear history (no merge commits) on bare remote main
    const mergeCommits = git(fixture.bareRemote, ['rev-list', '--merges', 'main']);
    assert.equal(mergeCommits, '');

    // Both slots returned to IDLE (detached HEAD)
    const statusAfterLand = getCollabStatus({ startDir: fixture.anchorRoot });
    assert.equal(statusAfterLand.slots.find((s) => s.slotId === 'slot-1')?.state, 'IDLE');
    assert.equal(statusAfterLand.slots.find((s) => s.slotId === 'slot-2')?.state, 'IDLE');

    // shipRelease fails closed when anchorRoot is dirty
    writeFileSync(join(fixture.anchorRoot, 'docs/guide.md'), '# Dirty Anchor\n', 'utf8');
    await assert.rejects(
      () =>
        shipRelease({
          startDir: fixture.anchorRoot,
          remote: 'origin',
          listIosDevices: async () => [{ udid: 'IOS-MOCK-1', name: 'MockPhone', productType: 'iPhone' }],
          listAndroidDevices: async () => [],
          buildIosRelease: async () => undefined,
          installIosApp: async () => undefined,
        }),
      /dirty|脏|clean|未提交/i,
    );

    // Clean anchorRoot and verify first shipRelease builds once, second hits coalesced-skip
    git(fixture.anchorRoot, ['checkout', '--', 'docs/guide.md']);
    let iosBuildCalls = 0;
    const shipFirst = await shipRelease({
      startDir: fixture.anchorRoot,
      remote: 'origin',
      listIosDevices: async () => [{ udid: 'IOS-MOCK-1', name: 'MockPhone', productType: 'iPhone' }],
      listAndroidDevices: async () => [],
      buildIosRelease: async () => {
        iosBuildCalls += 1;
      },
      installIosApp: async () => undefined,
    });
    assert.equal(iosBuildCalls, 1);
    assert.notEqual(shipFirst.status, 'coalesced-skip');

    const paths = resolveCollabPaths(fixture.anchorRoot);
    assert.equal(existsSync(paths.lastReleaseFile), true);
    const saved = JSON.parse(readFileSync(paths.lastReleaseFile, 'utf8'));
    assert.equal(saved.headOid, git(fixture.anchorRoot, ['rev-parse', 'HEAD']));

    const shipSecond = await shipRelease({
      startDir: fixture.anchorRoot,
      remote: 'origin',
      listIosDevices: async () => [{ udid: 'IOS-MOCK-1', name: 'MockPhone', productType: 'iPhone' }],
      listAndroidDevices: async () => [],
      buildIosRelease: async () => {
        iosBuildCalls += 1;
      },
      installIosApp: async () => undefined,
    });
    assert.equal(shipSecond.status, 'coalesced-skip');
    assert.equal(iosBuildCalls, 1);
  } finally {
    fixture.cleanup();
  }
});
