/**
 * 零外部运行时依赖的诊断日志与快照纯函数解析/聚合器（CLI 与 Node 单测共用）。
 */

export interface DiagLogEntry {
  seq: number;
  ts: number;
  iso: string;
  channel: string;
  level: string;
  event: string;
  message: string;
  durationMs?: number;
  repeatCount?: number;
  meta?: Record<string, unknown>;
}

export interface DiagRegisteredAction {
  name: string;
  label: string;
  description?: string;
  group: string;
  dangerous: boolean;
}

export interface DiagStateSnapshot {
  schemaVersion: number;
  capturedAt: string;
  provenance?: Record<string, unknown> | null;
  logStats?: { total: number; errorCount: number; warnCount: number };
  registeredActions?: DiagRegisteredAction[];
  snapshots?: Record<string, unknown>;
}

export interface DiagCmdResult {
  id: string;
  action: string;
  ok: boolean;
  result?: unknown;
  error?: string;
  elapsedMs?: number;
  finishedAt: string;
}

export interface DiagLogFilter {
  channel?: string;
  level?: string;
  sinceTs?: number;
  sinceSeq?: number;
  grep?: string;
  limit?: number;
}

export interface DiagDiffResult {
  anchorFound: boolean;
  anchorLabel: string | null;
  anchorTs: number | null;
  anchorSeq: number | null;
  addedCount: number;
  countsByChannel: Record<string, number>;
  countsByLevel: Record<string, number>;
  errors: DiagLogEntry[];
  warnings: DiagLogEntry[];
  netFailures: DiagLogEntry[];
  changedSnapshotKeys: string[];
  addedEntries: DiagLogEntry[];
}

export function parseDiagJsonl(raw: string): DiagLogEntry[] {
  if (!raw || typeof raw !== 'string') return [];
  const entries: DiagLogEntry[] = [];
  for (const rawLine of raw.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    try {
      const parsed = JSON.parse(line) as Partial<DiagLogEntry>;
      if (
        typeof parsed === 'object' &&
        parsed !== null &&
        typeof parsed.ts === 'number' &&
        typeof parsed.event === 'string' &&
        typeof parsed.message === 'string'
      ) {
        entries.push({
          seq: typeof parsed.seq === 'number' ? parsed.seq : 0,
          ts: parsed.ts,
          iso: typeof parsed.iso === 'string' ? parsed.iso : new Date(parsed.ts).toISOString(),
          channel: typeof parsed.channel === 'string' ? parsed.channel : 'unknown',
          level: typeof parsed.level === 'string' ? parsed.level : 'info',
          event: parsed.event,
          message: parsed.message,
          ...(typeof parsed.durationMs === 'number' ? { durationMs: parsed.durationMs } : {}),
          ...(typeof parsed.repeatCount === 'number' ? { repeatCount: parsed.repeatCount } : {}),
          ...(parsed.meta && typeof parsed.meta === 'object' && !Array.isArray(parsed.meta)
            ? { meta: parsed.meta }
            : {}),
        });
      }
    } catch {
      // 忽略截断行或损坏行
    }
  }
  return entries;
}

export function mergeDiagLogs(prevText: string, currentText: string): DiagLogEntry[] {
  const seen = new Set<string>();
  const combined: DiagLogEntry[] = [];
  for (const item of [...parseDiagJsonl(prevText), ...parseDiagJsonl(currentText)]) {
    const key = `${item.ts}:${item.seq}:${item.event}`;
    if (seen.has(key)) continue;
    seen.add(key);
    combined.push(item);
  }
  combined.sort((a, b) => (a.ts !== b.ts ? a.ts - b.ts : a.seq - b.seq));
  return combined;
}

export function filterDiagLogs(
  entries: DiagLogEntry[],
  filter?: DiagLogFilter
): DiagLogEntry[] {
  if (!filter) return [...entries];
  const grepLower = filter.grep?.trim().toLowerCase() ?? '';
  let out = entries.filter((item) => {
    if (filter.channel && filter.channel !== 'all' && item.channel !== filter.channel) {
      return false;
    }
    if (filter.level && filter.level !== 'all') {
      if (filter.level === 'warn+' && item.level === 'info') return false;
      if (filter.level !== 'warn+' && item.level !== filter.level) return false;
    }
    if (typeof filter.sinceTs === 'number' && item.ts < filter.sinceTs) {
      return false;
    }
    if (typeof filter.sinceSeq === 'number' && item.seq <= filter.sinceSeq) {
      return false;
    }
    if (grepLower) {
      const hay = `${item.event} ${item.message} ${item.meta ? JSON.stringify(item.meta) : ''}`.toLowerCase();
      if (!hay.includes(grepLower)) return false;
    }
    return true;
  });

  if (typeof filter.limit === 'number' && filter.limit > 0 && out.length > filter.limit) {
    out = out.slice(-filter.limit);
  }
  return out;
}

export function findMarkEntry(entries: DiagLogEntry[], label?: string): DiagLogEntry | null {
  const targetLabel = label?.trim();
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const item = entries[i];
    if (item.event !== 'debug.mark') continue;
    if (!targetLabel) return item;
    const metaLabel = typeof item.meta?.label === 'string' ? item.meta.label : '';
    if (metaLabel === targetLabel || item.message.includes(targetLabel)) {
      return item;
    }
  }
  return null;
}

export function computeDiagDiff(params: {
  entries: DiagLogEntry[];
  sinceMark?: string;
  sinceTs?: number;
  baselineSnapshot?: Record<string, unknown> | null;
  currentSnapshot?: Record<string, unknown> | null;
}): DiagDiffResult {
  let anchorFound = false;
  let anchorLabel: string | null = null;
  let anchorTs: number | null = null;
  let anchorSeq: number | null = null;

  if (params.sinceMark !== undefined) {
    const mark = findMarkEntry(params.entries, params.sinceMark || undefined);
    if (mark) {
      anchorFound = true;
      anchorLabel =
        typeof mark.meta?.label === 'string' ? mark.meta.label : params.sinceMark || null;
      anchorTs = mark.ts;
      anchorSeq = mark.seq;
    }
  } else if (typeof params.sinceTs === 'number' && Number.isFinite(params.sinceTs)) {
    anchorFound = true;
    anchorTs = params.sinceTs;
  }

  const addedEntries = params.entries.filter((item) => {
    if (anchorTs === null) return true;
    if (item.ts > anchorTs) return true;
    if (item.ts === anchorTs && anchorSeq !== null && item.seq > anchorSeq) return true;
    return false;
  });

  const countsByChannel: Record<string, number> = {};
  const countsByLevel: Record<string, number> = {};
  const errors: DiagLogEntry[] = [];
  const warnings: DiagLogEntry[] = [];
  const netFailures: DiagLogEntry[] = [];

  for (const item of addedEntries) {
    countsByChannel[item.channel] = (countsByChannel[item.channel] ?? 0) + 1;
    countsByLevel[item.level] = (countsByLevel[item.level] ?? 0) + 1;
    if (item.level === 'error') errors.push(item);
    if (item.level === 'warn') warnings.push(item);
    if (item.channel === 'net' && item.level !== 'info') netFailures.push(item);
  }

  const changedSnapshotKeys: string[] = [];
  const baseSnaps =
    params.baselineSnapshot &&
    typeof params.baselineSnapshot === 'object' &&
    'snapshots' in params.baselineSnapshot &&
    params.baselineSnapshot.snapshots &&
    typeof params.baselineSnapshot.snapshots === 'object'
      ? (params.baselineSnapshot.snapshots as Record<string, unknown>)
      : (params.baselineSnapshot ?? {});
  const curSnaps =
    params.currentSnapshot &&
    typeof params.currentSnapshot === 'object' &&
    'snapshots' in params.currentSnapshot &&
    params.currentSnapshot.snapshots &&
    typeof params.currentSnapshot.snapshots === 'object'
      ? (params.currentSnapshot.snapshots as Record<string, unknown>)
      : (params.currentSnapshot ?? {});

  const allKeys = new Set([...Object.keys(baseSnaps), ...Object.keys(curSnaps)]);
  for (const key of Array.from(allKeys).sort()) {
    if (JSON.stringify(baseSnaps[key]) !== JSON.stringify(curSnaps[key])) {
      changedSnapshotKeys.push(key);
    }
  }

  return {
    anchorFound,
    anchorLabel,
    anchorTs,
    anchorSeq,
    addedCount: addedEntries.length,
    countsByChannel,
    countsByLevel,
    errors,
    warnings,
    netFailures,
    changedSnapshotKeys,
    addedEntries,
  };
}

export function formatDiagEntryLine(entry: DiagLogEntry): string {
  const time = entry.iso.includes('T') ? entry.iso.slice(11, 19) : entry.iso;
  const dur = entry.durationMs !== undefined ? ` (${entry.durationMs}ms)` : '';
  const rep = entry.repeatCount && entry.repeatCount > 1 ? ` x${entry.repeatCount}` : '';
  const metaText = entry.meta ? ` ${JSON.stringify(entry.meta)}` : '';
  return `[${time}] #${entry.seq} [${entry.channel}/${entry.level}] ${entry.event}: ${entry.message}${dur}${rep}${metaText}`;
}
