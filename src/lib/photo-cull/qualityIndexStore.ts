/**
 * 端侧图像质量索引持久化存储服务（Expo SDK v58 File/Directory API + AsyncStorage 断点/误报）：
 * - 原生端原子落盘至 `Paths.cache/quality-index/quality-index-v1.json`，Web 端自动降级为内存模式；
 * - 写入采用 1,500ms 防抖 + `.tmp` 临时文件原子替换，上限 20,000 条 / 4 MB / 60 天 TTL；
 * - 仅存储纯数值指标、engineVersion 与可选指纹，绝不落盘文件名、URI、相册名或目录路径；
 * - 扫描断点按 `scopeKey` 持久化至 `AsyncStorage`；误报标记仅本地记录 `assetId`，不影响星标。
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Directory, File, Paths } from 'expo-file-system';
import { Platform } from 'react-native';

import { logAppEvent } from '@/lib/diagnostics/appLogger';

import {
  QUALITY_ENGINE_VERSION,
  QUALITY_FALSE_POSITIVE_KEY,
  QUALITY_INDEX_DIR_NAME,
  QUALITY_INDEX_FILE_NAME,
  QUALITY_INDEX_MAX_BYTES,
  QUALITY_INDEX_MAX_ENTRIES,
  QUALITY_INDEX_TTL_MS,
  QUALITY_SCAN_CHECKPOINT_KEY,
  parseAndPrunePersistedQualityIndex,
  sanitizeFalsePositiveAssetIds,
  sanitizeQualityResultForPersistence,
  sanitizeQualityScanCheckpoint,
  sanitizeQualityScanCheckpointMap,
  serializePersistedQualityIndex,
  summarizePersistedQualityIndex,
  type PersistedQualityIndexEntry,
  type PersistedQualityIndexSummary,
  type QualityAnalysisResult,
  type QualityScanCheckpoint,
} from './qualityIndexPolicy';

const FLUSH_DEBOUNCE_MS = 1_500;

let memoryEntries: Record<string, PersistedQualityIndexEntry> = {};
let hydrated = false;
let hydrationPromise: Promise<void> | null = null;
let dirty = false;
let fileCorrupt = false;
let flushTimer: ReturnType<typeof setTimeout> | null = null;

let falsePositiveIds = new Set<string>();
let falsePositivesHydrated = false;
let falsePositivesHydrationPromise: Promise<void> | null = null;

function getCacheDirectory(): Directory {
  return new Directory(Paths.cache, QUALITY_INDEX_DIR_NAME);
}

function getIndexFile(): File {
  return new File(getCacheDirectory(), QUALITY_INDEX_FILE_NAME);
}

function getTempFile(): File {
  return new File(getCacheDirectory(), `${QUALITY_INDEX_FILE_NAME}.tmp`);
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
    flushPersistedQualityIndexSync();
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
    const fileBytes =
      typeof rawSize === 'number' && Number.isFinite(rawSize) && rawSize > 0
        ? Math.floor(rawSize)
        : 0;
    return { exists: true, fileBytes, indexFile };
  } catch {
    return { exists: false, fileBytes: 0, indexFile: null };
  }
}

function cloneEntry(entry: PersistedQualityIndexEntry): PersistedQualityIndexEntry {
  return {
    ...entry,
    regionSharpness: [...entry.regionSharpness],
    ...(entry.aesthetics ? { aesthetics: { ...entry.aesthetics } } : {}),
    ...(entry.nima
      ? {
          nima: {
            ...entry.nima,
            ...(entry.nima.regionTechnical
              ? { regionTechnical: [...entry.nima.regionTechnical] }
              : {}),
          },
        }
      : {}),
  };
}

export async function ensureQualityIndexHydrated(): Promise<void> {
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
      const parsed = parseAndPrunePersistedQualityIndex(rawText, {
        nowMs: Date.now(),
        maxEntries: QUALITY_INDEX_MAX_ENTRIES,
        maxBytes: QUALITY_INDEX_MAX_BYTES,
        ttlMs: QUALITY_INDEX_TTL_MS,
        expectedEngineVersion: QUALITY_ENGINE_VERSION,
      });

      if (parsed.corrupt) {
        memoryEntries = {};
        fileCorrupt = true;
        logAppEvent({
          channel: 'lifecycle',
          level: 'warn',
          event: 'quality_index_corrupt',
          message: '端侧质量索引文件损坏或版本不匹配，等待重建',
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

export function getPersistedQualityEntry(
  assetId: string,
  expectedFingerprint?: string,
  expectedEngineVersion = QUALITY_ENGINE_VERSION,
): PersistedQualityIndexEntry | null {
  if (!assetId || assetId.startsWith('demo-')) return null;
  const entry = memoryEntries[assetId];
  if (!entry) return null;
  if (entry.engineVersion !== expectedEngineVersion) return null;

  if (expectedFingerprint !== undefined && expectedFingerprint.length > 0) {
    if (!entry.fingerprint || entry.fingerprint !== expectedFingerprint) {
      return null;
    }
  }

  entry.updatedAt = Date.now();
  dirty = true;
  scheduleDebouncedFlush();
  return cloneEntry(entry);
}

export function getAllPersistedQualityEntriesSnapshot(): Record<string, PersistedQualityIndexEntry> {
  const out: Record<string, PersistedQualityIndexEntry> = {};
  for (const [assetId, entry] of Object.entries(memoryEntries)) {
    out[assetId] = cloneEntry(entry);
  }
  return out;
}

export function recordPersistedQualityResult(
  result: QualityAnalysisResult,
  fingerprint?: string,
  engineVersion = QUALITY_ENGINE_VERSION,
): void {
  const sanitized = sanitizeQualityResultForPersistence(result, {
    fingerprint,
    engineVersion,
    nowMs: Date.now(),
  });
  if (!sanitized) return;

  memoryEntries[sanitized.assetId] = sanitized;
  dirty = true;
  scheduleDebouncedFlush();
}

export function flushPersistedQualityIndexSync(): void {
  cancelScheduledFlush();
  if (!dirty) return;
  if (Platform.OS === 'web') {
    dirty = false;
    return;
  }

  try {
    const serialized = serializePersistedQualityIndex(memoryEntries, {
      nowMs: Date.now(),
      maxEntries: QUALITY_INDEX_MAX_ENTRIES,
      maxBytes: QUALITY_INDEX_MAX_BYTES,
      engineVersion: QUALITY_ENGINE_VERSION,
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
    const tmpFile = new File(dir, `${QUALITY_INDEX_FILE_NAME}.tmp`);
    const targetFile = new File(dir, QUALITY_INDEX_FILE_NAME);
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
      event: 'quality_index_flush_failed',
      message: '端侧质量索引落盘失败，保留内存缓存继续运行',
    });
  }
}

export function getQuickPersistedQualityIndexSummary(): PersistedQualityIndexSummary {
  if (!hydrated) {
    return {
      exists: false,
      fileBytes: 0,
      entryCount: 0,
      maxEntries: QUALITY_INDEX_MAX_ENTRIES,
      maxBytes: QUALITY_INDEX_MAX_BYTES,
      localCount: 0,
      synologyCount: 0,
      corrupt: false,
      oldestUpdatedAt: null,
      newestUpdatedAt: null,
    };
  }
  return inspectPersistedQualityIndexSummary();
}

export function inspectPersistedQualityIndexSummary(): PersistedQualityIndexSummary {
  const { exists, fileBytes, indexFile } = readDiskStatsSync();

  if (!hydrated) {
    if (exists && indexFile) {
      try {
        return summarizePersistedQualityIndex(indexFile.textSync(), fileBytes);
      } catch {
        return {
          exists: true,
          fileBytes,
          entryCount: 0,
          maxEntries: QUALITY_INDEX_MAX_ENTRIES,
          maxBytes: QUALITY_INDEX_MAX_BYTES,
          localCount: 0,
          synologyCount: 0,
          corrupt: true,
          oldestUpdatedAt: null,
          newestUpdatedAt: null,
        };
      }
    }
    return summarizePersistedQualityIndex(null, fileBytes);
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
    maxEntries: QUALITY_INDEX_MAX_ENTRIES,
    maxBytes: QUALITY_INDEX_MAX_BYTES,
    localCount,
    synologyCount,
    corrupt: fileCorrupt,
    oldestUpdatedAt,
    newestUpdatedAt,
  };
}

export async function clearPersistedQualityIndex(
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
          removedEntries = summarizePersistedQualityIndex(
            indexFile.textSync(),
            indexFile.size,
          ).entryCount;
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

    logAppEvent({
      channel: 'action',
      level: 'info',
      event: 'quality_index_cleared',
      message: `已清空端侧质量索引（${removedEntries} 条）`,
    });
    return { removedEntries };
  }

  await ensureQualityIndexHydrated();
  let removedEntries = 0;
  const nextEntries: Record<string, PersistedQualityIndexEntry> = {};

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
    flushPersistedQualityIndexSync();
  }

  logAppEvent({
    channel: 'action',
    level: 'info',
    event: 'quality_index_prefix_cleared',
    message: `已清理 ${sourcePrefix} 质量索引（${removedEntries} 条）`,
  });
  return { removedEntries };
}

async function loadCheckpointMap(): Promise<Record<string, QualityScanCheckpoint>> {
  try {
    const raw = await AsyncStorage.getItem(QUALITY_SCAN_CHECKPOINT_KEY);
    if (!raw) return {};
    return sanitizeQualityScanCheckpointMap(JSON.parse(raw));
  } catch {
    return {};
  }
}

export async function loadQualityScanCheckpoint(
  scopeKey: string,
): Promise<QualityScanCheckpoint | null> {
  const key = scopeKey.trim();
  if (!key) return null;
  const map = await loadCheckpointMap();
  return map[key] ?? null;
}

export async function saveQualityScanCheckpoint(
  checkpoint: QualityScanCheckpoint,
): Promise<void> {
  const sanitized = sanitizeQualityScanCheckpoint(checkpoint);
  if (!sanitized) return;
  try {
    const map = await loadCheckpointMap();
    map[sanitized.scopeKey] = sanitized;
    await AsyncStorage.setItem(QUALITY_SCAN_CHECKPOINT_KEY, JSON.stringify(map));
  } catch {
    logAppEvent({
      channel: 'lifecycle',
      level: 'warn',
      event: 'quality_checkpoint_save_failed',
      message: '保存初筛扫描断点失败',
    });
  }
}

export async function clearQualityScanCheckpoint(scopeKey?: string): Promise<void> {
  try {
    if (!scopeKey) {
      await AsyncStorage.removeItem(QUALITY_SCAN_CHECKPOINT_KEY);
      return;
    }
    const key = scopeKey.trim();
    if (!key) return;
    const map = await loadCheckpointMap();
    if (!(key in map)) return;
    delete map[key];
    if (Object.keys(map).length === 0) {
      await AsyncStorage.removeItem(QUALITY_SCAN_CHECKPOINT_KEY);
    } else {
      await AsyncStorage.setItem(QUALITY_SCAN_CHECKPOINT_KEY, JSON.stringify(map));
    }
  } catch {
    // 忽略清理断点异常
  }
}

export async function loadQualityFalsePositiveIds(): Promise<Set<string>> {
  if (falsePositivesHydrated) {
    return new Set(falsePositiveIds);
  }
  if (falsePositivesHydrationPromise) {
    await falsePositivesHydrationPromise;
    return new Set(falsePositiveIds);
  }

  falsePositivesHydrationPromise = (async () => {
    try {
      const raw = await AsyncStorage.getItem(QUALITY_FALSE_POSITIVE_KEY);
      if (raw) {
        falsePositiveIds = new Set(sanitizeFalsePositiveAssetIds(JSON.parse(raw)));
      } else {
        falsePositiveIds = new Set();
      }
    } catch {
      falsePositiveIds = new Set();
    } finally {
      falsePositivesHydrated = true;
      falsePositivesHydrationPromise = null;
    }
  })();

  await falsePositivesHydrationPromise;
  return new Set(falsePositiveIds);
}

export function isQualityFalsePositive(assetId: string): boolean {
  if (!assetId) return false;
  return falsePositiveIds.has(assetId);
}

export async function markQualityFalsePositive(
  assetId: string,
  flagged: boolean,
): Promise<Set<string>> {
  await loadQualityFalsePositiveIds();
  const trimmed = assetId.trim();
  if (!trimmed || trimmed.startsWith('demo-')) {
    return new Set(falsePositiveIds);
  }

  if (flagged) {
    falsePositiveIds.add(trimmed);
  } else {
    falsePositiveIds.delete(trimmed);
  }

  const sanitized = sanitizeFalsePositiveAssetIds([...falsePositiveIds]);
  falsePositiveIds = new Set(sanitized);

  try {
    if (sanitized.length === 0) {
      await AsyncStorage.removeItem(QUALITY_FALSE_POSITIVE_KEY);
    } else {
      await AsyncStorage.setItem(QUALITY_FALSE_POSITIVE_KEY, JSON.stringify(sanitized));
    }
  } catch {
    logAppEvent({
      channel: 'lifecycle',
      level: 'warn',
      event: 'quality_false_positive_save_failed',
      message: '保存误报标记失败',
    });
  }

  return new Set(falsePositiveIds);
}

export async function clearQualityFalsePositives(): Promise<void> {
  falsePositiveIds = new Set();
  falsePositivesHydrated = true;
  try {
    await AsyncStorage.removeItem(QUALITY_FALSE_POSITIVE_KEY);
  } catch {
    // 忽略清空异常
  }
}
