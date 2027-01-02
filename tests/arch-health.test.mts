import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { runArchHealthCheck } from '../scripts/check-arch-health.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function withTempWorkspace(fn: (dir: string) => void): void {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'andy-arch-health-test-')));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function writeRel(root: string, relPath: string, content: string): void {
  const abs = join(root, relPath);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, content, 'utf8');
}

function seedCleanMiniProject(root: string): void {
  writeRel(root, 'AGENTS.md', '# Canonical Rules\n');
  writeRel(root, 'CLAUDE.md', '@AGENTS.md\n');
  writeRel(
    root,
    '.cursor/rules/gitignore.mdc',
    '---\nalwaysApply: true\n---\nSee root `AGENTS.md`.\n',
  );
  writeRel(
    root,
    'src/constants/storageKeys.ts',
    "export const ASYNC_STORAGE_KEYS = { DEMO: 'andy_tool_demo_v1' } as const;\n",
  );
  writeRel(
    root,
    'src/components/UsedBadge.tsx',
    'export function UsedBadge(): string { return "ok"; }\n',
  );
  writeRel(
    root,
    'src/app/index.tsx',
    [
      "import { ASYNC_STORAGE_KEYS } from '@/constants/storageKeys';",
      "import { UsedBadge } from '@/components/UsedBadge';",
      'export function Screen(): string { return `${ASYNC_STORAGE_KEYS.DEMO}:${UsedBadge()}`; }',
      '',
    ].join('\n'),
  );
}

test('check-arch-health: 当前仓库全量静态门禁 100% 通过且耗时 < 500ms', () => {
  const res = runArchHealthCheck({ rootDir: REPO_ROOT });
  assert.equal(
    res.ok,
    true,
    `期望当前仓库零架构/隐私违规，实际收到: ${JSON.stringify(res.errors)}`,
  );
  assert.ok(res.durationMs < 500, `期望架构扫描极速完成 (<500ms)，实际 ${res.durationMs}ms`);
});

test('check-arch-health: 精准拦截巨石超限、棘轮反弹、存储键绕过、孤儿组件、TS5097、本机路径与 AI 规则漂移', () => {
  withTempWorkspace((dir) => {
    seedCleanMiniProject(dir);
    assert.equal(runArchHealthCheck({ rootDir: dir }).ok, true);

    // 1) 新文件突破全局硬上限 & 已瘦身文件突破棘轮上限
    writeRel(
      dir,
      'src/lib/bloated.ts',
      Array.from({ length: 60 }, (_, i) => `export const v${i} = ${i};`).join('\n') + '\n',
    );
    writeRel(
      dir,
      'src/app/tools/camera-flash.tsx',
      Array.from({ length: 30 }, (_, i) => `export const c${i} = ${i};`).join('\n') + '\n',
    );

    // 2) 存储键直接传字面量 + 局部常量硬编码绕过 SSOT
    const leakedKey = ['andy_tool', 'unregistered_v1'].join('_');
    writeRel(
      dir,
      'src/lib/badStorage.ts',
      [
        `const LOCAL_KEY = '${leakedKey}';`,
        "export async function bad(AsyncStorage: { getItem: (k: string) => Promise<void> }) {",
        `  await AsyncStorage.getItem('${leakedKey}');`,
        '  return LOCAL_KEY;',
        '}',
        '',
      ].join('\n'),
    );

    // 3) 孤儿死组件（从 src/app/** 不可达，即使互相引用也必须被 BFS 抓出）
    writeRel(
      dir,
      'src/components/DeadA.tsx',
      "import { DeadB } from './DeadB';\nexport const DeadA = () => DeadB();\n",
    );
    writeRel(dir, 'src/components/DeadB.tsx', 'export const DeadB = () => "dead";\n');

    // 4) @ts-ignore TS5097 回潮
    const ts5097Comment = `// @ts-ignore ${'TS' + '5097'} regression`;
    writeRel(dir, 'src/lib/legacyIgnore.ts', `${ts5097Comment}\nexport const x = 1;\n`);

    // 5) 宿主绝对路径泄漏
    const leakedHostPath = ['', 'Users', 'alice_dev', 'private-repo'].join('/');
    writeRel(dir, 'docs/leak.md', `路径示例: ${leakedHostPath}\n`);

    // 6) .cursor/rules/*.mdc 漂移（未引用 AGENTS.md）
    writeRel(dir, '.cursor/rules/drifted.mdc', '---\nalwaysApply: true\n---\nOutdated rule copy\n');

    const res = runArchHealthCheck({
      rootDir: dir,
      defaultHardMaxLines: 50,
      ratchetCeilings: { 'src/app/tools/camera-flash.tsx': 20 },
    });

    assert.equal(res.ok, false);
    const rulesHit = new Set(res.errors.map((e: { rule: string }) => e.rule));
    assert.ok(rulesHit.has('max-file-lines-exceeded'));
    assert.ok(rulesHit.has('ratchet-ceiling-exceeded'));
    assert.ok(rulesHit.has('storage-direct-literal'));
    assert.ok(rulesHit.has('storage-key-bypass-ssot'));
    assert.ok(rulesHit.has('orphan-component'));
    assert.ok(rulesHit.has('ts5097-suppression-banned'));
    assert.ok(rulesHit.has('host-user-path'));
    assert.ok(rulesHit.has('ai-rules-ssot-drift'));

    const orphanFiles = res.errors
      .filter((e: { rule: string }) => e.rule === 'orphan-component')
      .map((e: { file: string }) => e.file)
      .sort();
    assert.deepEqual(orphanFiles, ['src/components/DeadA.tsx', 'src/components/DeadB.tsx']);
  });
});

test('managed git hooks: pre-commit 阻断 Anchor 主仓直改（支持逃生阀），放行隔离槽位并拦截暂存隐私违规', () => {
  withTempWorkspace((dir) => {
    const anchor = join(dir, 'anchor');
    const slot = join(dir, 'slot-1');
    mkdirSync(join(anchor, 'scripts', 'git-hooks'), { recursive: true });

    copyFileSync(
      join(REPO_ROOT, 'scripts', 'git-hooks', 'pre-commit'),
      join(anchor, 'scripts', 'git-hooks', 'pre-commit'),
    );
    copyFileSync(
      join(REPO_ROOT, 'scripts', 'git-hooks', 'pre-push'),
      join(anchor, 'scripts', 'git-hooks', 'pre-push'),
    );
    copyFileSync(
      join(REPO_ROOT, 'scripts', 'check-arch-health.mjs'),
      join(anchor, 'scripts', 'check-arch-health.mjs'),
    );
    chmodSync(join(anchor, 'scripts', 'git-hooks', 'pre-commit'), 0o755);
    chmodSync(join(anchor, 'scripts', 'git-hooks', 'pre-push'), 0o755);

    seedCleanMiniProject(anchor);

    const git = (cwd: string, args: string[], env?: Record<string, string | undefined>) =>
      execFileSync('git', ['-C', cwd, ...args], {
        encoding: 'utf8',
        env: env ? { ...process.env, ...env } : process.env,
        stdio: ['ignore', 'pipe', 'pipe'],
      });

    git(anchor, ['init', '-b', 'main']);
    git(anchor, ['config', 'user.name', 'Hook Test']);
    git(anchor, ['config', 'user.email', 'hook-test@example.invalid']);
    git(anchor, ['add', '.']);
    git(anchor, ['commit', '-qm', 'chore: bootstrap']);

    // 启用受管 hooksPath
    git(anchor, ['config', 'core.hooksPath', 'scripts/git-hooks']);

    // 1) 在 Anchor 直接 commit 必须被拦截
    writeRel(anchor, 'README.md', '# Direct edit on anchor\n');
    git(anchor, ['add', 'README.md']);
    assert.throws(
      () => git(anchor, ['commit', '-m', 'bad anchor commit']),
      /pre-commit:blocked/,
    );

    // 2) 显式传入 APTOOL_ALLOW_ANCHOR_COMMIT=1 逃生阀可放行合规提交
    git(anchor, ['commit', '-qm', 'emergency anchor commit'], {
      APTOOL_ALLOW_ANCHOR_COMMIT: '1',
    });

    // 3) 在 worktree 槽位内正常合规提交直接通过，但暂存本机绝对路径时被 pre-commit 拦截
    git(anchor, ['worktree', 'add', '-q', '-b', 'feat/hook-check', slot, 'main']);
    writeRel(slot, 'docs/ok.md', '使用 `/Users/<user>/repo` 占位符安全。\n');
    git(slot, ['add', 'docs/ok.md']);
    git(slot, ['commit', '-qm', 'docs: valid slot commit']);

    const badPath = ['', 'Users', 'bob_laptop', 'Desktop'].join('/');
    writeRel(slot, 'docs/bad.md', `泄漏路径 ${badPath}\n`);
    git(slot, ['add', 'docs/bad.md']);
    assert.throws(
      () => git(slot, ['commit', '-m', 'docs: leaked path']),
      /host-user-path|pre-commit:blocked/,
    );
  });
});
