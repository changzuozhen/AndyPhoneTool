import { Directory, File, Paths } from 'expo-file-system';
import NasTlsClient from 'nas-tls-client';
import { Platform } from 'react-native';

import {
  buildNasImageFailureMeta,
  createNasImageLogDeduper,
  type NasThumbDiagExtraMeta,
} from '@/lib/photo-cull/nasThumbDiag';
import {
  type AppLogEntry,
  type LogChannel,
  type LogEntryInput,
  type LogLevel,
  LogRingBuffer,
  mergeAndDedupeLogEntries,
  parseJsonlEntries,
} from './logFormat';

const MAX_LOG_FILE_BYTES = 512 * 1024;
const FLUSH_DEBOUNCE_MS = 1_000;
const THUMB_BATCH_FLUSH_COUNT = 30;

const ringBuffer = new LogRingBuffer(600, 3_000);
const listeners = new Set<() => void>();
const newEntryListeners = new Set<(entry: AppLogEntry) => void>();
let pendingDiskLines: string[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;

interface ThumbStatsBucket {
  okCount: number;
  failCount: number;
  totalDurationMs: number;
}

const thumbStats: Record<'thumb' | 'vision', ThumbStatsBucket> = {
  thumb: { okCount: 0, failCount: 0, totalDurationMs: 0 },
  vision: { okCount: 0, failCount: 0, totalDurationMs: 0 },
};
const imageFailDeduper = createNasImageLogDeduper(30_000, 400);

function notifyListeners(newEntry?: AppLogEntry): void {
  for (const fn of listeners) {
    try {
      fn();
    } catch {
      // 忽略订阅者异常
    }
  }
  if (newEntry) {
    for (const fn of newEntryListeners) {
      try {
        fn(newEntry);
      } catch {
        // 忽略新日志订阅者异常
      }
    }
  }
}

export function getAppLogsDirectory(): Directory {
  let baseDir: Directory = Paths.cache;
  if (Platform.OS === 'android') {
    const extUri = NasTlsClient.getExternalCacheDirUri();
    if (extUri) {
      try {
        const extDir = new Directory(extUri);
        if (!extDir.exists) {
          extDir.create({ idempotent: true, intermediates: true });
        }
        baseDir = extDir;
      } catch {
        baseDir = Paths.cache;
      }
    }
  }
  const dir = new Directory(baseDir, 'app-logs');
  if (!dir.exists) {
    dir.create({ idempotent: true, intermediates: true });
  }
  return dir;
}

function getLogDirectory(): Directory {
  return getAppLogsDirectory();
}

function writeBatchToDiskSync(lines: string[]): void {
  if (Platform.OS === 'web' || lines.length === 0) return;
  try {
    const dir = getLogDirectory();
    let currentFile = new File(dir, 'logs-current.jsonl');
    const payload = `${lines.join('\n')}\n`;

    if (currentFile.exists && currentFile.size + payload.length > MAX_LOG_FILE_BYTES) {
      const prevFile = new File(dir, 'logs-prev.jsonl');
      if (prevFile.exists) {
        prevFile.delete();
      }
      currentFile.moveSync(prevFile);
      currentFile = new File(dir, 'logs-current.jsonl');
    }

    if (!currentFile.exists) {
      currentFile.create({ intermediates: true, overwrite: true });
      currentFile.write(payload);
    } else {
      currentFile.write(payload, { append: true });
    }
  } catch {
    // 日志落盘失败时静默降级，保证不影响业务主链路
  }
}

export function flushAppLogsSync(): void {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (pendingDiskLines.length === 0) return;
  const batch = pendingDiskLines;
  pendingDiskLines = [];
  writeBatchToDiskSync(batch);
}

function scheduleDiskFlush(immediate: boolean): void {
  if (Platform.OS === 'web') return;
  if (immediate) {
    flushAppLogsSync();
    return;
  }
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    flushAppLogsSync();
  }, FLUSH_DEBOUNCE_MS);
}

export function logAppEvent(input: LogEntryInput): AppLogEntry {
  const { entry, folded } = ringBuffer.append(input, { maskHost: true });
  if (!folded) {
    pendingDiskLines.push(JSON.stringify(entry));
    scheduleDiskFlush(entry.level === 'error');
  }
  notifyListeners(folded ? undefined : entry);
  return entry;
}

export function logNetEvent(
  event: string,
  message: string,
  options?: { level?: LogLevel; durationMs?: number; meta?: Record<string, unknown> },
): AppLogEntry {
  return logAppEvent({
    channel: 'net',
    level: options?.level ?? 'info',
    event,
    message,
    durationMs: options?.durationMs,
    meta: options?.meta,
  });
}

export function logActionEvent(
  event: string,
  message: string,
  options?: { level?: LogLevel; durationMs?: number; meta?: Record<string, unknown> },
): AppLogEntry {
  return logAppEvent({
    channel: 'action',
    level: options?.level ?? 'info',
    event,
    message,
    durationMs: options?.durationMs,
    meta: options?.meta,
  });
}

export function logNavEvent(
  event: string,
  message: string,
  options?: { level?: LogLevel; durationMs?: number; meta?: Record<string, unknown> },
): AppLogEntry {
  return logAppEvent({
    channel: 'nav',
    level: options?.level ?? 'info',
    event,
    message,
    durationMs: options?.durationMs,
    meta: options?.meta,
  });
}

export function logLifecycleEvent(
  event: string,
  message: string,
  options?: { level?: LogLevel; meta?: Record<string, unknown> },
): AppLogEntry {
  return logAppEvent({
    channel: 'lifecycle',
    level: options?.level ?? 'info',
    event,
    message,
    meta: options?.meta,
  });
}

export function logErrorEvent(
  event: string,
  message: string,
  options?: { channel?: LogChannel; durationMs?: number; meta?: Record<string, unknown> },
): AppLogEntry {
  return logAppEvent({
    channel: options?.channel ?? 'error',
    level: 'error',
    event,
    message,
    durationMs: options?.durationMs,
    meta: options?.meta,
  });
}

export function flushNasThumbStats(kind?: 'thumb' | 'vision'): void {
  const targets: ('thumb' | 'vision')[] = kind ? [kind] : ['thumb', 'vision'];
  for (const target of targets) {
    const bucket = thumbStats[target];
    const total = bucket.okCount + bucket.failCount;
    if (total === 0) continue;
    const avgMs = Math.round(bucket.totalDurationMs / total);
    logNetEvent(
      `nas.${target}.batch_stats`,
      `NAS ${target === 'thumb' ? '缩略图' : '验脸大图'}缓存统计：成功 ${bucket.okCount}，失败 ${bucket.failCount}`,
      {
        level: bucket.failCount > 0 ? 'warn' : 'info',
        durationMs: avgMs,
        meta: {
          kind: target,
          okCount: bucket.okCount,
          failCount: bucket.failCount,
          avgMs,
        },
      },
    );
    bucket.okCount = 0;
    bucket.failCount = 0;
    bucket.totalDurationMs = 0;
  }
}

export function recordNasThumbTransfer(params: {
  kind: 'thumb' | 'vision';
  ok: boolean;
  durationMs: number;
  statusOrCode?: string | number;
  url?: string | null;
  extraMeta?: NasThumbDiagExtraMeta;
}): void {
  const bucket = thumbStats[params.kind];
  if (params.ok) {
    bucket.okCount += 1;
  } else {
    bucket.failCount += 1;
    const diagMeta =
      params.url || params.extraMeta
        ? buildNasImageFailureMeta({ url: params.url, extra: params.extraMeta })
        : {};
    logNetEvent(
      `nas.${params.kind}.fail`,
      `NAS ${params.kind === 'thumb' ? '缩略图' : '验脸图'}下载失败`,
      {
        level: 'warn',
        durationMs: params.durationMs,
        meta: {
          kind: params.kind,
          statusOrCode: params.statusOrCode,
          ...diagMeta,
        },
      },
    );
  }
  bucket.totalDurationMs += Math.max(0, params.durationMs);
  if (bucket.okCount + bucket.failCount >= THUMB_BATCH_FLUSH_COUNT) {
    flushNasThumbStats(params.kind);
  }
}

export function logNasImageLoadFail(params: {
  url?: string | null;
  extra: NasThumbDiagExtraMeta;
}): void {
  const dedupeKey = [
    params.extra.surface ?? 'unknown',
    params.extra.assetId ?? '',
    String(params.extra.candidateIdx ?? 0),
    String(params.extra.candidateCount ?? 1),
  ].join('|');
  if (!imageFailDeduper.shouldLog(dedupeKey)) {
    return;
  }
  const meta = buildNasImageFailureMeta({
    url: params.url,
    extra: params.extra,
  });
  const surface = params.extra.surface ?? 'image';
  const itemHint =
    typeof meta.itemId === 'number'
      ? ` #${meta.itemId}`
      : params.extra.assetId
        ? ` ${params.extra.assetId}`
        : '';
  logNetEvent(
    'nas.image.fail',
    `图片加载失败 (${surface}${itemHint})`,
    {
      level: 'warn',
      meta,
    },
  );
}

export function getMemoryLogEntries(): AppLogEntry[] {
  return ringBuffer.getAll();
}

export function getLogStats(): { total: number; errorCount: number; warnCount: number } {
  return ringBuffer.getStats();
}

export function subscribeAppLogs(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function subscribeNewLogEntry(listener: (entry: AppLogEntry) => void): () => void {
  newEntryListeners.add(listener);
  return () => {
    newEntryListeners.delete(listener);
  };
}

export async function readPersistedAndMemoryLogs(): Promise<AppLogEntry[]> {
  flushNasThumbStats();
  flushAppLogsSync();
  const memoryEntries = ringBuffer.getAll();
  if (Platform.OS === 'web') {
    return memoryEntries;
  }

  let diskEntries: AppLogEntry[] = [];
  try {
    const dir = getLogDirectory();
    const prevFile = new File(dir, 'logs-prev.jsonl');
    const currentFile = new File(dir, 'logs-current.jsonl');
    const [prevText, curText] = await Promise.all([
      prevFile.exists ? prevFile.text().catch(() => '') : Promise.resolve(''),
      currentFile.exists ? currentFile.text().catch(() => '') : Promise.resolve(''),
    ]);
    diskEntries = [
      ...parseJsonlEntries(prevText),
      ...parseJsonlEntries(curText),
    ];
  } catch {
    diskEntries = [];
  }
  return mergeAndDedupeLogEntries(diskEntries, memoryEntries);
}

export async function clearAllAppLogs(): Promise<void> {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  pendingDiskLines = [];
  thumbStats.thumb = { okCount: 0, failCount: 0, totalDurationMs: 0 };
  thumbStats.vision = { okCount: 0, failCount: 0, totalDurationMs: 0 };
  ringBuffer.clear();

  if (Platform.OS !== 'web') {
    try {
      const dir = getLogDirectory();
      for (const name of ['logs-current.jsonl', 'logs-prev.jsonl']) {
        const file = new File(dir, name);
        if (file.exists) {
          file.delete();
        }
      }
    } catch {
      // 忽略磁盘清理错误
    }
  }
  notifyListeners();
}
