import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';

export type LockOwner = {
  pid: number;
  host: string;
  purpose: string;
  acquiredAt: string;
};

export type CollabLockName = 'pool' | 'land' | 'release' | (string & {});

export type WithCollabLockOptions = {
  purpose?: string;
  waitTimeoutMs?: number;
  pollMs?: number;
  staleMs?: number;
};

export type ActiveLockInfo = {
  name: string;
  lockDir: string;
  owner: LockOwner | null;
  pidAlive: boolean;
  ageMs: number;
  stale: boolean;
};

const DEFAULT_WAIT_TIMEOUTS_MS: Record<string, number> = {
  pool: 30_000,
  land: 300_000,
  release: 1_800_000,
};

const DEFAULT_POLL_MS = 250;
const OWNER_FILE_GRACE_MS = 5_000;

function defaultWaitTimeoutMs(lockName: string): number {
  return DEFAULT_WAIT_TIMEOUTS_MS[lockName] ?? 30_000;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    // EPERM indicates the process exists under another user
    return code === 'EPERM';
  }
}

function readLockOwner(lockDir: string): LockOwner | null {
  const ownerPath = join(lockDir, 'owner.json');
  if (!existsSync(ownerPath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(ownerPath, 'utf8')) as Partial<LockOwner>;
    if (
      typeof parsed.pid === 'number' &&
      typeof parsed.host === 'string' &&
      typeof parsed.purpose === 'string' &&
      typeof parsed.acquiredAt === 'string'
    ) {
      return {
        pid: parsed.pid,
        host: parsed.host,
        purpose: parsed.purpose,
        acquiredAt: parsed.acquiredAt,
      };
    }
    return null;
  } catch {
    return null;
  }
}

function getLockAgeMs(lockDir: string, owner: LockOwner | null): number {
  if (owner) {
    const acquiredMs = Date.parse(owner.acquiredAt);
    if (Number.isFinite(acquiredMs)) {
      return Math.max(0, Date.now() - acquiredMs);
    }
  }
  try {
    return Math.max(0, Date.now() - statSync(lockDir).mtimeMs);
  } catch {
    return 0;
  }
}

function isLockStale(lockDir: string, owner: LockOwner | null, staleMs: number): boolean {
  const ageMs = getLockAgeMs(lockDir, owner);
  if (!owner) {
    // Allow brief window for the winning process to finish writing owner.json
    return ageMs > Math.min(staleMs, OWNER_FILE_GRACE_MS);
  }
  const pidAlive = isPidAlive(owner.pid);
  if (!pidAlive) return true;
  if (ageMs > staleMs && !pidAlive) return true;
  return false;
}

export function inspectActiveLocks(locksDir: string): ActiveLockInfo[] {
  if (!existsSync(locksDir)) return [];

  const entries = readdirSync(locksDir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  const locks: ActiveLockInfo[] = [];

  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.endsWith('.lock')) continue;
    const lockDir = join(locksDir, entry.name);
    const owner = readLockOwner(lockDir);
    const pidAlive = owner ? isPidAlive(owner.pid) : false;
    const ageMs = getLockAgeMs(lockDir, owner);
    const lockName = entry.name.slice(0, -'.lock'.length);
    const staleThreshold = Math.max(defaultWaitTimeoutMs(lockName) * 2, 300_000);
    const stale = owner ? !pidAlive || (ageMs > staleThreshold && !pidAlive) : ageMs > OWNER_FILE_GRACE_MS;

    locks.push({
      name: lockName,
      lockDir,
      owner,
      pidAlive,
      ageMs,
      stale,
    });
  }

  return locks;
}

export async function withCollabLock<T>(
  locksDir: string,
  lockName: CollabLockName,
  fn: () => Promise<T> | T,
  opts?: WithCollabLockOptions,
): Promise<T> {
  mkdirSync(locksDir, { recursive: true });

  const lockDir = join(locksDir, `${lockName}.lock`);
  const ownerPath = join(lockDir, 'owner.json');
  const waitTimeoutMs = opts?.waitTimeoutMs ?? defaultWaitTimeoutMs(lockName);
  const pollMs = opts?.pollMs ?? DEFAULT_POLL_MS;
  const staleMs = opts?.staleMs ?? Math.max(waitTimeoutMs * 2, 300_000);
  const deadline = Date.now() + waitTimeoutMs;

  let acquiredOwner: LockOwner | null = null;

  while (true) {
    try {
      mkdirSync(lockDir);
      const owner: LockOwner = {
        pid: process.pid,
        host: hostname(),
        purpose: opts?.purpose ?? lockName,
        acquiredAt: new Date().toISOString(),
      };
      writeFileSync(ownerPath, `${JSON.stringify(owner, null, 2)}\n`, 'utf8');
      acquiredOwner = owner;
      break;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      if (code !== 'EEXIST') {
        throw error;
      }

      const existingOwner = readLockOwner(lockDir);
      if (isLockStale(lockDir, existingOwner, staleMs)) {
        try {
          rmSync(lockDir, { recursive: true, force: true });
          continue;
        } catch {
          // Another waiter may have cleared or re-acquired concurrently; continue polling
        }
      }

      if (Date.now() >= deadline) {
        const ownerDesc = existingOwner
          ? `pid=${existingOwner.pid}, purpose=${existingOwner.purpose}, acquiredAt=${existingOwner.acquiredAt}`
          : 'owner.json 不可读';
        throw new Error(`等待协作锁 ${lockName} 超时 (${waitTimeoutMs}ms)：当前持有者 [${ownerDesc}]`);
      }

      await sleep(pollMs);
    }
  }

  try {
    return await fn();
  } finally {
    const currentOwner = readLockOwner(lockDir);
    if (
      acquiredOwner &&
      (!currentOwner ||
        (currentOwner.pid === process.pid &&
          currentOwner.acquiredAt === acquiredOwner.acquiredAt))
    ) {
      rmSync(lockDir, { recursive: true, force: true });
    }
  }
}
