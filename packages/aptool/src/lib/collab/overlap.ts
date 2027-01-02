import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';

import { hasGitRef, tryRunGit } from './paths.js';

export type OverlapPeer = {
  owner: string;
  slotId: string | null;
  worktreePath: string;
  branch: string | null;
  intent: string | null;
  scope: string[];
  liveFiles: string[];
};

export type OverlapMatch = {
  owner: string;
  slotId: string | null;
  worktreePath: string;
  branch: string | null;
  intent: string | null;
  matchedPaths: Array<{ requested: string; existing: string }>;
};

export type DetectScopeOverlapsInput = {
  targetScope: string[];
  targetSlotId?: string | null;
  status: {
    anchor: {
      worktreePath?: string;
      path?: string;
      branch?: string | null;
      dirty?: boolean;
      liveFiles: string[];
    };
    slots: Array<{
      slotId: string;
      worktreePath?: string;
      path?: string;
      state: string;
      branch: string | null;
      lease?: { intent?: string | null; scope?: string[] } | null;
      liveFiles: string[];
    }>;
  };
};

export function normalizeScopePath(input: string): string {
  let normalized = input.trim().replaceAll('\\', '/');
  while (normalized.startsWith('./')) {
    normalized = normalized.slice(2);
  }
  while (normalized.length > 1 && normalized.endsWith('/')) {
    normalized = normalized.slice(0, -1);
  }
  if (!normalized || normalized === '.') {
    return '.';
  }
  return normalized;
}

export function parseScopeCsv(scope?: string | string[]): string[] {
  if (!scope) return [];
  const rawItems = Array.isArray(scope) ? scope : [scope];
  const seen = new Set<string>();
  const result: string[] = [];

  for (const item of rawItems) {
    for (const part of item.split(',')) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      const normalized = normalizeScopePath(trimmed);
      if (!seen.has(normalized)) {
        seen.add(normalized);
        result.push(normalized);
      }
    }
  }
  return result;
}

export function pathsOverlap(aRaw: string, bRaw: string): boolean {
  const a = normalizeScopePath(aRaw);
  const b = normalizeScopePath(bRaw);
  if (a === '.' || b === '.') {
    return true;
  }
  return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

function parseNullDelimitedGitPaths(raw: string): string[] {
  return raw
    .split('\0')
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => normalizeScopePath(p))
    .filter((p) => p !== '.');
}

export function collectLiveChangedFiles(
  worktreePath: string,
  baseRef = 'origin/main',
): string[] {
  if (!existsSync(worktreePath)) return [];

  const files = new Set<string>();

  if (hasGitRef(worktreePath, 'HEAD')) {
    const resolvedBase = hasGitRef(worktreePath, baseRef)
      ? baseRef
      : baseRef !== 'main' && hasGitRef(worktreePath, 'main')
        ? 'main'
        : null;

    if (resolvedBase) {
      const mergeBase =
        tryRunGit(worktreePath, ['merge-base', 'HEAD', resolvedBase])?.trim() ?? resolvedBase;
      try {
        const diffRaw = execFileSync(
          'git',
          ['-C', worktreePath, 'diff', '--name-only', '-z', mergeBase, 'HEAD'],
          { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
        );
        for (const p of parseNullDelimitedGitPaths(diffRaw)) {
          files.add(p);
        }
      } catch {
        // Ignore diff failures on unborn or detached edge states
      }
    }
  }

  try {
    const statusRaw = execFileSync(
      'git',
      ['-C', worktreePath, 'status', '--porcelain=v1', '-z', '-uall'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    );
    const tokens = statusRaw.split('\0');
    for (let i = 0; i < tokens.length; i += 1) {
      const entry = tokens[i];
      if (!entry || entry.length < 4) continue;
      const xy = entry.slice(0, 2);
      const path1 = normalizeScopePath(entry.slice(3));
      if (path1 && path1 !== '.') {
        files.add(path1);
      }
      if (xy.includes('R') || xy.includes('C')) {
        const path2Raw = tokens[i + 1];
        if (path2Raw) {
          const path2 = normalizeScopePath(path2Raw);
          if (path2 && path2 !== '.') {
            files.add(path2);
          }
          i += 1;
        }
      }
    }
  } catch {
    // Ignore status errors
  }

  return Array.from(files).sort((a, b) => a.localeCompare(b));
}

export function detectScopeOverlaps(input: DetectScopeOverlapsInput): OverlapMatch[] {
  const requestedPaths = parseScopeCsv(input.targetScope);
  if (requestedPaths.length === 0) return [];

  const peers: OverlapPeer[] = [];

  const anchorPath = input.status.anchor.worktreePath ?? input.status.anchor.path ?? '';
  if (input.status.anchor.dirty || input.status.anchor.liveFiles.length > 0) {
    peers.push({
      owner: 'anchor',
      slotId: null,
      worktreePath: anchorPath,
      branch: input.status.anchor.branch ?? 'main',
      intent: '主仓未提交改动',
      scope: [],
      liveFiles: input.status.anchor.liveFiles,
    });
  }

  for (const slot of input.status.slots) {
    if (input.targetSlotId && slot.slotId === input.targetSlotId) continue;
    if (slot.state === 'IDLE') continue;
    peers.push({
      owner: slot.slotId,
      slotId: slot.slotId,
      worktreePath: slot.worktreePath ?? slot.path ?? '',
      branch: slot.branch,
      intent: slot.lease?.intent ?? null,
      scope: slot.lease?.scope ?? [],
      liveFiles: slot.liveFiles,
    });
  }

  const matches: OverlapMatch[] = [];
  for (const peer of peers) {
    const peerPaths = Array.from(
      new Set([
        ...parseScopeCsv(peer.scope),
        ...peer.liveFiles.map((f) => normalizeScopePath(f)).filter((f) => f !== '.'),
      ]),
    );
    if (peerPaths.length === 0) continue;

    const matchedPaths: Array<{ requested: string; existing: string }> = [];
    for (const req of requestedPaths) {
      for (const existing of peerPaths) {
        if (pathsOverlap(req, existing)) {
          matchedPaths.push({ requested: req, existing });
        }
      }
    }

    if (matchedPaths.length > 0) {
      matches.push({
        owner: peer.owner,
        slotId: peer.slotId,
        worktreePath: peer.worktreePath,
        branch: peer.branch,
        intent: peer.intent,
        matchedPaths,
      });
    }
  }

  return matches;
}
