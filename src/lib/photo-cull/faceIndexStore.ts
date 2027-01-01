/**
 * 端侧人脸特征索引持久化存储服务（Expo SDK v58 File/Directory API）：
 * - 原生端原子落盘至 `Paths.cache/face-detect-cache/face-index-v1.json`，Web 端自动降级为内存模式；
 * - 写入采用 1,500ms 防抖 + `.tmp` 临时文件原子替换，避免高频滑卡阻塞主线程或写坏索引；
 * - 仅存储归一化坐标与数值评分，绝不落盘文件名、URI、字幕、相册名或路径。
 */
import { Directory, File, Paths } from 'expo-file-system';
import { Platform } from 'react-native';

import { logAppEvent } from '@/lib/diagnostics/appLogger';

import {
  FACE_DETECT_CACHE_DIR_NAME,
  FACE_DETECT_CACHE_FILE_NAME,
  FACE_INDEX_MAX_BYTES,
  FACE_INDEX_MAX_ENTRIES,
  FACE_INDEX_TTL_MS,
  parseAndPrunePersistedFaceIndex,
  sanitizeFaceResultForPersistence,
  serializePersistedFaceIndex,
  summarizePersistedFaceIndex,
  type PersistedFaceIndexEntry,
  type PersistedFaceIndexSummary,
} from './faceIndexPolicy';
import type { FaceDetectionResult } from './types';

const FLUSH_DEBOUNCE_MS = 1_500;

let memoryEntries: Record<string, PersistedFaceIndexEntry> = {};
let hydrated = false;
let hydrationPromise: Promise<void> | null = null;
let dirty = false;
let fileCorrupt = false;
let flushTimer: ReturnType<typeof setTimeout> | null = null;

const memoryResetHooks = new Set<(sourcePrefix?: string) => void>();

function getCacheDirectory(): Directory {
  return new Directory(Paths.cache, FACE_DETECT_CACHE_DIR_NAME);
}

function getIndexFile(): File {
  return new File(getCacheDirectory(), FACE_DETECT_CACHE_FILE_NAME);
}

function getTempFile(): File {
  return new File(getCacheDirectory(), `${FACE_DETECT_CACHE_FILE_NAME}.tmp`);
}

function ensureCacheDirSync(): Directory {
  const dir = getCacheDirectory();
  if (!dir.exists) {
    dir.create({ idempotent: true, intermediates: true });
  }
  return dir;
}

function cancelScheduledFlush(): void {
  if (flushTimer !== null) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
}

function scheduleDebouncedFlush(): void {
  if (Platform.OS === 'web') return;
  if (flushTimer !== null) {
    clearTimeout(flushTimer);
  }
  flushTimer = setTimeout(() => {
    flushTimer = null;
    flushPersistedFaceIndexSync();
  }, FLUSH_DEBOUNCE_MS);
}

function deleteFileSafely(file: File): void {
  try {
    if (file.exists) {
      file.delete();
    }
  } catch {
    // 忽略删除不存在或受限文件时的异常
  }
}

function readDiskStatsSync(): { exists: boolean; fileBytes: number; indexFile: File | null } {
  if (Platform.OS === 'web') {
    return { exists: false, fileBytes: 0, indexFile: null };
  }
  try {
    const indexFile = getIndexFile();
    const exists = indexFile.exists;
    if (!exists) {
      return { exists: false, fileBytes: 0, indexFile };
    }
    const rawSize = indexFile.size;
    const fileBytes = typeof rawSize === 'number' && Number.isFinite(rawSize) && rawSize > 0
      ? Math.floor(rawSize)
      : 0;
    return { exists: true, fileBytes, indexFile };
  } catch {
    return { exists: false, fileBytes: 0, indexFile: null };
  }
}

function cloneFaceResultFromEntry(entry: PersistedFaceIndexEntry): FaceDetectionResult {
  return {
    assetId: entry.assetId,
    imageWidth: entry.imageWidth,
    imageHeight: entry.imageHeight,
    durationMs: entry.durationMs,
    precision: 'full',
    faces: entry.faces.map((face) => ({
      ...face,
      box: { ...face.box },
      center: { ...face.center },
      ...(face.eyeCenter ? { eyeCenter: { ...face.eyeCenter } } : {}),
    })),
  };
}

function notifyMemoryCacheResetHooks(sourcePrefix?: string): void {
  for (const hook of memoryResetHooks) {
    try {
      hook(sourcePrefix);
    } catch {
      // 忽略单个回调异常，确保其余缓存复位正常完成
    }
  }
}

export function registerFaceMemoryCacheResetHook(
  fn: (sourcePrefix?: string) => void,
): () => void {
  memoryResetHooks.add(fn);
  return () => {
    memoryResetHooks.delete(fn);
  };
}

export async function ensureFaceIndexHydrated(): Promise<void> {
  if (hydrated) return;
  if (hydrationPromise) return hydrationPromise;

  hydrationPromise = (async () => {
    if (Platform.OS === 'web') {
      hydrated = true;
      return;
    }

    try {
      const indexFile = getIndexFile();
      if (!indexFile.exists) {
        memoryEntries = {};
        fileCorrupt = false;
        hydrated = true;
        return;
      }

      const rawText = indexFile.textSync();
      const parsed = parseAndPrunePersistedFaceIndex(rawText, {
        nowMs: Date.now(),
        maxEntries: FACE_INDEX_MAX_ENTRIES,
        maxBytes: FACE_INDEX_MAX_BYTES,
        ttlMs: FACE_INDEX_TTL_MS,
      });

      if (parsed.corrupt) {
        memoryEntries = {};
        fileCorrupt = true;
        logAppEvent({
          channel: 'lifecycle',
          level: 'warn',
          event: 'face_index_corrupt',
          message: '端侧验脸索引文件损坏或版本不匹配，等待重建',
        });
      } else {
        memoryEntries = parsed.entries;
        fileCorrupt = false;
        if (parsed.prunedCount > 0) {
          dirty = true;
          scheduleDebouncedFlush();
        }
      }
    } catch {
      memoryEntries = {};
      fileCorrupt = true;
    } finally {
      hydrated = true;
      hydrationPromise = null;
    }
  })();

  return hydrationPromise;
}

export function getPersistedFaceResult(
  assetId: string,
  expectedFingerprint?: string,
): FaceDetectionResult | null {
  if (!assetId || assetId.startsWith('demo-')) return null;
  const entry = memoryEntries[assetId];
  if (!entry) return null;

  if (expectedFingerprint !== undefined && expectedFingerprint.length > 0) {
    if (!entry.fingerprint || entry.fingerprint !== expectedFingerprint) {
      return null;
    }
  }

  entry.updatedAt = Date.now();
  dirty = true;
  scheduleDebouncedFlush();
  return cloneFaceResultFromEntry(entry);
}

export function recordPersistedFaceResult(
  result: FaceDetectionResult,
  fingerprint?: string,
): void {
  const sanitized = sanitizeFaceResultForPersistence(result, fingerprint, Date.now());
  if (!sanitized) return;

  memoryEntries[sanitized.assetId] = sanitized;
  dirty = true;
  scheduleDebouncedFlush();
}

export function flushPersistedFaceIndexSync(): void {
  cancelScheduledFlush();
  if (!dirty) return;
  if (Platform.OS === 'web') {
    dirty = false;
    return;
  }

  try {
    const serialized = serializePersistedFaceIndex(memoryEntries, {
      nowMs: Date.now(),
      maxEntries: FACE_INDEX_MAX_ENTRIES,
      maxBytes: FACE_INDEX_MAX_BYTES,
    });
    memoryEntries = serialized.keptEntries;

    if (Object.keys(serialized.keptEntries).length === 0) {
      deleteFileSafely(getTempFile());
      deleteFileSafely(getIndexFile());
      fileCorrupt = false;
      dirty = false;
      return;
    }

    const dir = ensureCacheDirSync();
    const tmpFile = new File(dir, `${FACE_DETECT_CACHE_FILE_NAME}.tmp`);
    const targetFile = new File(dir, FACE_DETECT_CACHE_FILE_NAME);
    tmpFile.create({ intermediates: true, overwrite: true });
    tmpFile.writeSync(serialized.json);
    tmpFile.moveSync(targetFile, { overwrite: true });

    fileCorrupt = false;
    dirty = false;
  } catch {
    deleteFileSafely(getTempFile());
    logAppEvent({
      channel: 'lifecycle',
      level: 'warn',
      event: 'face_index_flush_failed',
      message: '端侧验脸索引落盘失败，保留内存缓存继续运行',
    });
  }
}

/**
 * O(1) 轻量验脸索引摘要：绝不在未水合时调用 `textSync()` 同步读盘，
 * 供调试快照 provider 与高频视图安全读取。
 */
export function getQuickPersistedFaceIndexSummary(): PersistedFaceIndexSummary {
  if (!hydrated) {
    return {
      exists: false,
      fileBytes: 0,
      entryCount: 0,
      maxEntries: FACE_INDEX_MAX_ENTRIES,
      maxBytes: FACE_INDEX_MAX_BYTES,
      localCount: 0,
      synologyCount: 0,
      corrupt: false,
      oldestUpdatedAt: null,
      newestUpdatedAt: null,
    };
  }
  return inspectPersistedFaceIndexSummary();
}

export function inspectPersistedFaceIndexSummary(): PersistedFaceIndexSummary {
  const { exists, fileBytes, indexFile } = readDiskStatsSync();

  if (!hydrated) {
    if (exists && indexFile) {
      try {
        const rawText = indexFile.textSync();
        return summarizePersistedFaceIndex(rawText, fileBytes);
      } catch {
        return {
          exists: true,
          fileBytes,
          entryCount: 0,
          maxEntries: FACE_INDEX_MAX_ENTRIES,
          maxBytes: FACE_INDEX_MAX_BYTES,
          localCount: 0,
          synologyCount: 0,
          corrupt: true,
          oldestUpdatedAt: null,
          newestUpdatedAt: null,
        };
      }
    }
    return summarizePersistedFaceIndex(null, fileBytes);
  }

  let entryCount = 0;
  let localCount = 0;
  let synologyCount = 0;
  let oldestUpdatedAt: number | null = null;
  let newestUpdatedAt: number | null = null;

  for (const [assetId, entry] of Object.entries(memoryEntries)) {
    entryCount += 1;
    if (assetId.startsWith('syno:')) {
      synologyCount += 1;
    } else if (!assetId.startsWith('demo-')) {
      localCount += 1;
    }
    if (oldestUpdatedAt === null || entry.updatedAt < oldestUpdatedAt) {
      oldestUpdatedAt = entry.updatedAt;
    }
    if (newestUpdatedAt === null || entry.updatedAt > newestUpdatedAt) {
      newestUpdatedAt = entry.updatedAt;
    }
  }

  return {
    exists: exists || entryCount > 0,
    fileBytes,
    entryCount,
    maxEntries: FACE_INDEX_MAX_ENTRIES,
    maxBytes: FACE_INDEX_MAX_BYTES,
    localCount,
    synologyCount,
    corrupt: fileCorrupt,
    oldestUpdatedAt,
    newestUpdatedAt,
  };
}

export function prunePersistedFaceIndex(): {
  prunedCount: number;
  remainingEntries: number;
  byteLength: number;
} {
  const nowMs = Date.now();
  let prunedCount = 0;
  const survivors: Record<string, PersistedFaceIndexEntry> = {};

  for (const [key, entry] of Object.entries(memoryEntries)) {
    if (nowMs - entry.updatedAt > FACE_INDEX_TTL_MS) {
      prunedCount += 1;
      continue;
    }
    survivors[key] = entry;
  }

  const beforeSerializeCount = Object.keys(survivors).length;
  const serialized = serializePersistedFaceIndex(survivors, {
    nowMs,
    maxEntries: FACE_INDEX_MAX_ENTRIES,
    maxBytes: FACE_INDEX_MAX_BYTES,
  });
  const remainingEntries = Object.keys(serialized.keptEntries).length;
  if (remainingEntries < beforeSerializeCount) {
    prunedCount += beforeSerializeCount - remainingEntries;
  }

  memoryEntries = serialized.keptEntries;
  if (prunedCount > 0) {
    dirty = true;
  }
  if (dirty) {
    flushPersistedFaceIndexSync();
  }

  return {
    prunedCount,
    remainingEntries,
    byteLength: serialized.byteLength,
  };
}

export async function clearPersistedFaceIndex(
  options: { sourcePrefix?: 'syno:' | 'local' } = {},
): Promise<{ removedEntries: number }> {
  cancelScheduledFlush();

  const sourcePrefix = options.sourcePrefix;
  if (!sourcePrefix) {
    let removedEntries = Object.keys(memoryEntries).length;
    if (!hydrated && Platform.OS !== 'web') {
      try {
        const indexFile = getIndexFile();
        if (indexFile.exists) {
          removedEntries = summarizePersistedFaceIndex(indexFile.textSync(), indexFile.size).entryCount;
        }
      } catch {
        // 忽略读取失败，直接执行清空
      }
    }

    memoryEntries = {};
    hydrated = true;
    fileCorrupt = false;
    dirty = false;

    if (Platform.OS !== 'web') {
      deleteFileSafely(getTempFile());
      deleteFileSafely(getIndexFile());
    }

    notifyMemoryCacheResetHooks(undefined);
    logAppEvent({
      channel: 'action',
      level: 'info',
      event: 'face_index_cleared',
      message: `已清空端侧验脸索引（${removedEntries} 条）`,
    });
    return { removedEntries };
  }

  await ensureFaceIndexHydrated();
  let removedEntries = 0;
  const nextEntries: Record<string, PersistedFaceIndexEntry> = {};

  for (const [assetId, entry] of Object.entries(memoryEntries)) {
    const matchesPrefix =
      sourcePrefix === 'syno:'
        ? assetId.startsWith('syno:')
        : !assetId.startsWith('syno:') && !assetId.startsWith('demo-');
    if (matchesPrefix) {
      removedEntries += 1;
    } else {
      nextEntries[assetId] = entry;
    }
  }

  memoryEntries = nextEntries;
  if (removedEntries > 0) {
    dirty = true;
    flushPersistedFaceIndexSync();
  }

  notifyMemoryCacheResetHooks(sourcePrefix);
  logAppEvent({
    channel: 'action',
    level: 'info',
    event: 'face_index_prefix_cleared',
    message: `已清理 ${sourcePrefix} 验脸索引（${removedEntries} 条）`,
  });
  return { removedEntries };
}
