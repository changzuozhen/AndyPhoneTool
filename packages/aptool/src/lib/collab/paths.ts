import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, realpathSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

import { findProjectRoot } from '../project.js';

export const DEFAULT_MAX_SLOTS = 8;
export const MIN_MAX_SLOTS = 1;
export const MAX_ALLOWED_SLOTS = 32;

const SLOT_DIR_REGEX = /^(?:\d{8}-\d{6}-)?(slot-\d+)(?:-slot)?$/;

export type CollabPaths = {
  currentRoot: string;
  anchorRoot: string;
  gitCommonDir: string;
  poolRoot: string;
  collabDir: string;
  leasesDir: string;
  locksDir: string;
  lastReleaseFile: string;
};

export function resolveRealPath(targetPath: string): string {
  const abs = resolve(targetPath);
  if (!existsSync(abs)) return abs;
  try {
    return realpathSync(abs);
  } catch {
    return abs;
  }
}

export function runGit(
  cwd: string,
  args: string[],
  env?: NodeJS.ProcessEnv,
): string {
  return execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    env: env ? { ...process.env, ...env } : process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trimEnd();
}

export function tryRunGit(
  cwd: string,
  args: string[],
  env?: NodeJS.ProcessEnv,
): string | null {
  try {
    return runGit(cwd, args, env);
  } catch {
    return null;
  }
}

export function hasGitRef(cwd: string, ref: string): boolean {
  return tryRunGit(cwd, ['rev-parse', '--verify', '--quiet', ref]) !== null;
}

export function resolveMaxSlots(override?: number): number {
  if (override !== undefined) {
    if (!Number.isInteger(override) || override < MIN_MAX_SLOTS || override > MAX_ALLOWED_SLOTS) {
      throw new Error(
        `maxSlots 必须是 ${MIN_MAX_SLOTS}..${MAX_ALLOWED_SLOTS} 之间的整数，收到: ${override}`,
      );
    }
    return override;
  }

  const rawEnv = process.env.APTOOL_MAX_SLOTS?.trim();
  if (!rawEnv) {
    return DEFAULT_MAX_SLOTS;
  }
  const parsed = Number(rawEnv);
  if (!Number.isInteger(parsed)) {
    throw new Error(`环境变量 APTOOL_MAX_SLOTS 必须是整数，收到: ${rawEnv}`);
  }
  if (parsed < MIN_MAX_SLOTS || parsed > MAX_ALLOWED_SLOTS) {
    return Math.min(MAX_ALLOWED_SLOTS, Math.max(MIN_MAX_SLOTS, parsed));
  }
  return parsed;
}

function parseFirstWorktreeRoot(porcelainOutput: string): string | null {
  for (const line of porcelainOutput.split(/\r?\n/)) {
    if (line.startsWith('worktree ')) {
      const rawPath = line.slice('worktree '.length).trim();
      if (rawPath) return resolveRealPath(rawPath);
    }
  }
  return null;
}

export function resolveCollabPaths(startDir?: string): CollabPaths {
  const probeDir = startDir
    ? resolveRealPath(startDir)
    : process.env.APTOOL_ROOT && existsSync(join(process.env.APTOOL_ROOT, 'package.json'))
      ? resolveRealPath(process.env.APTOOL_ROOT)
      : process.cwd();

  const gitTop = tryRunGit(probeDir, ['rev-parse', '--show-toplevel'])?.trim() ?? null;
  const currentRoot = resolveRealPath(gitTop ?? findProjectRoot(startDir));
  const rawCommonDir = runGit(currentRoot, ['rev-parse', '--git-common-dir']).trim();
  const gitCommonDir = resolveRealPath(resolve(currentRoot, rawCommonDir));

  const wtPorcelain = runGit(currentRoot, ['worktree', 'list', '--porcelain']);
  const anchorRoot = parseFirstWorktreeRoot(wtPorcelain) ?? currentRoot;

  const envPool = process.env.APTOOL_WORKTREES_DIR?.trim();
  const poolRoot = envPool
    ? resolveRealPath(resolve(currentRoot, envPool))
    : join(dirname(anchorRoot), `${basename(anchorRoot)}-worktrees`);

  const collabDir = join(gitCommonDir, 'aptool-collab');
  return {
    currentRoot,
    anchorRoot,
    gitCommonDir,
    poolRoot,
    collabDir,
    leasesDir: join(collabDir, 'leases'),
    locksDir: join(collabDir, 'locks'),
    lastReleaseFile: join(collabDir, 'last-release.json'),
  };
}

export function ensureManagedGitHooks(anchorRoot: string): boolean {
  const managedPreCommit = join(anchorRoot, 'scripts', 'git-hooks', 'pre-commit');
  if (!existsSync(managedPreCommit)) {
    return false;
  }
  const currentHooksPath = tryRunGit(anchorRoot, ['config', '--local', '--get', 'core.hooksPath'])?.trim();
  if (currentHooksPath === 'scripts/git-hooks') {
    return false;
  }
  return tryRunGit(anchorRoot, ['config', '--local', 'core.hooksPath', 'scripts/git-hooks']) !== null;
}

export function ensureCollabDirs(paths: CollabPaths): void {
  mkdirSync(paths.poolRoot, { recursive: true });
  mkdirSync(paths.collabDir, { recursive: true });
  mkdirSync(paths.leasesDir, { recursive: true });
  mkdirSync(paths.locksDir, { recursive: true });
  ensureManagedGitHooks(paths.anchorRoot);
}

export function formatShanghaiWorktreeDirName(slotId: string, now = new Date()): string {
  const normalizedSlotId = normalizeSlotId(slotId);
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });

  const parts = new Map<string, string>();
  for (const part of formatter.formatToParts(now)) {
    parts.set(part.type, part.value);
  }

  const yyyy = parts.get('year') ?? '1970';
  const mm = parts.get('month') ?? '01';
  const dd = parts.get('day') ?? '01';
  const rawHour = parts.get('hour') ?? '00';
  const hh = rawHour === '24' ? '00' : rawHour;
  const mi = parts.get('minute') ?? '00';
  const ss = parts.get('second') ?? '00';

  return `${yyyy}${mm}${dd}-${hh}${mi}${ss}-${normalizedSlotId}-slot`;
}

export function normalizeSlotId(input: string): string {
  const trimmed = input.trim().toLowerCase();
  if (/^\d+$/.test(trimmed)) {
    return `slot-${Number(trimmed)}`;
  }
  const match = trimmed.match(/^slot-(\d+)$/);
  if (!match) {
    throw new Error(`非法槽位 ID: ${input}（期望格式如 slot-1）`);
  }
  const num = Number(match[1]);
  if (!Number.isInteger(num) || num < 1) {
    throw new Error(`非法槽位编号: ${input}`);
  }
  return `slot-${num}`;
}

export function parseSlotNumber(slotId: string): number | null {
  const match = slotId.match(/^slot-(\d+)$/);
  if (!match) return null;
  const n = Number(match[1]);
  return Number.isInteger(n) && n >= 1 ? n : null;
}

export function parseSlotIdFromWorktreePath(wtPath: string, poolRoot: string): string | null {
  const resolvedWt = resolveRealPath(wtPath);
  const resolvedPool = resolveRealPath(poolRoot);
  if (dirname(resolvedWt) !== resolvedPool) {
    return null;
  }
  const dirName = basename(resolvedWt);
  const match = dirName.match(SLOT_DIR_REGEX);
  return match?.[1] ?? null;
}
