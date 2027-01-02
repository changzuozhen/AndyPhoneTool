/**
 * 相册时空巡游（Photo Map Tour）端侧脱敏时空索引与偏好持久化存储服务：
 * - 原生端原子落盘至 `Paths.cache/geo-timeline-index/geo-timeline-index-v1.json`，Web 端自动降级为内存模式；
 * - 写入采用 1,500ms 防抖 + `.tmp` 临时文件 `moveSync` 原子替换（上限 60,000 条 / 12 MB / 90 天 TTL）；
 * - 封装 `GEO_TOUR_PREFS_V1`、`GEO_CAMERA_TZ_OFFSETS_V1`、`GEO_TOUR_SCAN_CHECKPOINT_V1` 与一键清空 `clearAllGeoTourLocalData()`；
 * - 严守隐私红线：日志与持久化索引绝不写入 URI、文件名、目录路径、NAS IP 或会话口令。
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Directory, File, Paths } from 'expo-file-system';
import { Platform } from 'react-native';

import { logAppEvent } from '@/lib/diagnostics/appLogger';

import {
  DEFAULT_GEO_TOUR_PREFS,
  GEO_CAMERA_TZ_OFFSETS_KEY,
  GEO_INDEX_DIR_NAME,
  GEO_INDEX_FILE_NAME,
  GEO_INDEX_MAX_BYTES,
  GEO_INDEX_MAX_ENTRIES,
  GEO_INDEX_TTL_MS,
  GEO_TOUR_PREFS_KEY,
  GEO_TOUR_SCAN_CHECKPOINT_KEY,
  parseAndPrunePersistedGeoIndex,
  sanitizeCameraTzOffsets,
  sanitizeGeoIndexEntry,
  sanitizeGeoScanCheckpointMap,
  sanitizeGeoTourPrefs,
  serializePersistedGeoIndex,
  summarizePersistedGeoIndex,
  type GeoTourScanCheckpoint,
  type PersistedGeoIndexEntry,
  type PersistedGeoIndexSummary,
} from './geoIndexPolicy.ts';
import type { CameraTimeOffsetMap, GeoTourPrefs } from './types.ts';

const FLUSH_DEBOUNCE_MS = 1_500;

let memoryEntries: Record<string, PersistedGeoIndexEntry> = {};
let hydrated = false;
let hydrationPromise: Promise<void> | null = null;
let dirty = false;
let fileCorrupt = false;
let flushTimer: ReturnType<typeof setTimeout> | null = null;

function getCacheDirectory(): Directory {
  return new Directory(Paths.cache, GEO_INDEX_DIR_NAME);
}

function getIndexFile(): File {
  return new File(getCacheDirectory(), GEO_INDEX_FILE_NAME);
}

function getTempFile(): File {
  return new File(getCacheDirectory(), `${GEO_INDEX_FILE_NAME}.tmp`);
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
    flushPersistedGeoIndexSync();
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
    if (!indexFile.exists) {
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

export async function ensureGeoIndexHydrated(): Promise<void> {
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
      const parsed = parseAndPrunePersistedGeoIndex(rawText, {
        nowMs: Date.now(),
        maxEntries: GEO_INDEX_MAX_ENTRIES,
        maxBytes: GEO_INDEX_MAX_BYTES,
        ttlMs: GEO_INDEX_TTL_MS,
      });

      if (parsed.corrupt) {
        memoryEntries = {};
        fileCorrupt = true;
        logAppEvent({
          channel: 'lifecycle',
          level: 'warn',
          event: 'geo_index_corrupt',
          message: '端侧时空巡游索引文件损坏或版本不匹配，等待重建',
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

export function getPersistedGeoEntry(
  assetId: string,
  expectedFingerprint?: string,
): PersistedGeoIndexEntry | null {
  if (!assetId || assetId.startsWith('demo-')) return null;
  const entry = memoryEntries[assetId];
  if (!entry) return null;

  if (expectedFingerprint !== undefined && expectedFingerprint.length > 0) {
    if (!entry.fp || entry.fp !== expectedFingerprint) {
      return null;
    }
  }

  entry.u = Date.now();
  dirty = true;
  scheduleDebouncedFlush();
  return { ...entry };
}

export function getAllPersistedGeoEntriesSnapshot(): Record<string, PersistedGeoIndexEntry> {
  const out: Record<string, PersistedGeoIndexEntry> = {};
  for (const [id, entry] of Object.entries(memoryEntries)) {
    out[id] = { ...entry };
  }
  return out;
}

export type GeoIndexWriteInput = Omit<PersistedGeoIndexEntry, 'u'> & { u?: number };

export function recordPersistedGeoEntry(input: GeoIndexWriteInput): PersistedGeoIndexEntry | null {
  const sanitized = sanitizeGeoIndexEntry({
    ...input,
    u: input.u ?? Date.now(),
  });
  if (!sanitized) return null;

  memoryEntries[sanitized.id] = sanitized;
  dirty = true;
  scheduleDebouncedFlush();
  return { ...sanitized };
}

export function recordPersistedGeoEntriesBatch(items: readonly GeoIndexWriteInput[]): number {
  const nowMs = Date.now();
  let written = 0;
  for (const item of items) {
    const sanitized = sanitizeGeoIndexEntry({
      ...item,
      u: item.u ?? nowMs,
    });
    if (sanitized) {
      memoryEntries[sanitized.id] = sanitized;
      written += 1;
    }
  }
  if (written > 0) {
    dirty = true;
    scheduleDebouncedFlush();
  }
  return written;
}

export function flushPersistedGeoIndexSync(): void {
  cancelScheduledFlush();
  if (!dirty) return;
  if (Platform.OS === 'web') {
    dirty = false;
    return;
  }

  try {
    const serialized = serializePersistedGeoIndex(memoryEntries, {
      nowMs: Date.now(),
      maxEntries: GEO_INDEX_MAX_ENTRIES,
      maxBytes: GEO_INDEX_MAX_BYTES,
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
    const tmpFile = new File(dir, `${GEO_INDEX_FILE_NAME}.tmp`);
    const targetFile = new File(dir, GEO_INDEX_FILE_NAME);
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
      event: 'geo_index_flush_failed',
      message: '端侧时空巡游索引落盘失败，保留内存缓存继续运行',
    });
  }
}

export function getQuickPersistedGeoIndexSummary(): PersistedGeoIndexSummary {
  if (!hydrated) {
    return {
      exists: false,
      fileBytes: 0,
      entryCount: 0,
      maxEntries: GEO_INDEX_MAX_ENTRIES,
      maxBytes: GEO_INDEX_MAX_BYTES,
      withCoordCount: 0,
      localCount: 0,
      synologyCount: 0,
      corrupt: false,
      oldestUpdatedAt: null,
      newestUpdatedAt: null,
    };
  }
  return inspectPersistedGeoIndexSummary();
}

export function inspectPersistedGeoIndexSummary(): PersistedGeoIndexSummary {
  const { exists, fileBytes, indexFile } = readDiskStatsSync();

  if (!hydrated) {
    if (exists && indexFile) {
      try {
        return summarizePersistedGeoIndex(indexFile.textSync(), fileBytes);
      } catch {
        return {
          exists: true,
          fileBytes,
          entryCount: 0,
          maxEntries: GEO_INDEX_MAX_ENTRIES,
          maxBytes: GEO_INDEX_MAX_BYTES,
          withCoordCount: 0,
          localCount: 0,
          synologyCount: 0,
          corrupt: true,
          oldestUpdatedAt: null,
          newestUpdatedAt: null,
        };
      }
    }
    return summarizePersistedGeoIndex(null, fileBytes);
  }

  let entryCount = 0;
  let withCoordCount = 0;
  let localCount = 0;
  let synologyCount = 0;
  let oldestUpdatedAt: number | null = null;
  let newestUpdatedAt: number | null = null;

  for (const [id, entry] of Object.entries(memoryEntries)) {
    entryCount += 1;
    if (entry.lat !== undefined && entry.lon !== undefined) {
      withCoordCount += 1;
    }
    if (id.startsWith('syno:')) {
      synologyCount += 1;
    } else if (!id.startsWith('demo-')) {
      localCount += 1;
    }
    if (oldestUpdatedAt === null || entry.u < oldestUpdatedAt) {
      oldestUpdatedAt = entry.u;
    }
    if (newestUpdatedAt === null || entry.u > newestUpdatedAt) {
      newestUpdatedAt = entry.u;
    }
  }

  return {
    exists: exists || entryCount > 0,
    fileBytes,
    entryCount,
    maxEntries: GEO_INDEX_MAX_ENTRIES,
    maxBytes: GEO_INDEX_MAX_BYTES,
    withCoordCount,
    localCount,
    synologyCount,
    corrupt: fileCorrupt,
    oldestUpdatedAt,
    newestUpdatedAt,
  };
}

export async function clearPersistedGeoIndex(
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
          removedEntries = summarizePersistedGeoIndex(indexFile.textSync(), indexFile.size).entryCount;
        }
      } catch {
        // 忽略读取异常，继续清空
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
      event: 'geo_index_cleared',
      message: `已清空端侧时空巡游索引（${removedEntries} 条）`,
    });
    return { removedEntries };
  }

  await ensureGeoIndexHydrated();
  let removedEntries = 0;
  const nextEntries: Record<string, PersistedGeoIndexEntry> = {};

  for (const [id, entry] of Object.entries(memoryEntries)) {
    const matches =
      sourcePrefix === 'syno:'
        ? id.startsWith('syno:')
        : !id.startsWith('syno:') && !id.startsWith('demo-');
    if (matches) {
      removedEntries += 1;
    } else {
      nextEntries[id] = entry;
    }
  }

  memoryEntries = nextEntries;
  if (removedEntries > 0) {
    dirty = true;
    flushPersistedGeoIndexSync();
  }

  logAppEvent({
    channel: 'action',
    level: 'info',
    event: 'geo_index_prefix_cleared',
    message: `已清理 ${sourcePrefix} 时空巡游索引（${removedEntries} 条）`,
  });
  return { removedEntries };
}

export async function loadGeoTourPrefs(): Promise<GeoTourPrefs> {
  try {
    const raw = await AsyncStorage.getItem(GEO_TOUR_PREFS_KEY);
    if (!raw) return { ...DEFAULT_GEO_TOUR_PREFS };
    return sanitizeGeoTourPrefs(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_GEO_TOUR_PREFS };
  }
}

export async function saveGeoTourPrefs(patch: Partial<GeoTourPrefs>): Promise<GeoTourPrefs> {
  const current = await loadGeoTourPrefs();
  const next = sanitizeGeoTourPrefs({
    ...current,
    ...patch,
    updatedAt: Date.now(),
  });
  try {
    await AsyncStorage.setItem(GEO_TOUR_PREFS_KEY, JSON.stringify(next));
  } catch {
    logAppEvent({
      channel: 'lifecycle',
      level: 'warn',
      event: 'geo_prefs_save_failed',
      message: '保存相册时空巡游偏好失败',
    });
  }
  return next;
}

export async function loadGeoCameraTzOffsets(): Promise<CameraTimeOffsetMap> {
  try {
    const raw = await AsyncStorage.getItem(GEO_CAMERA_TZ_OFFSETS_KEY);
    if (!raw) return {};
    return sanitizeCameraTzOffsets(JSON.parse(raw));
  } catch {
    return {};
  }
}

export async function saveGeoCameraTzOffsets(
  offsets: CameraTimeOffsetMap,
): Promise<CameraTimeOffsetMap> {
  const sanitized = sanitizeCameraTzOffsets(offsets);
  try {
    if (Object.keys(sanitized).length === 0) {
      await AsyncStorage.removeItem(GEO_CAMERA_TZ_OFFSETS_KEY);
    } else {
      await AsyncStorage.setItem(GEO_CAMERA_TZ_OFFSETS_KEY, JSON.stringify(sanitized));
    }
  } catch {
    logAppEvent({
      channel: 'lifecycle',
      level: 'warn',
      event: 'geo_tz_offsets_save_failed',
      message: '保存相机虚拟时差配置失败',
    });
  }
  return sanitized;
}

async function loadCheckpointMap(): Promise<Record<string, GeoTourScanCheckpoint>> {
  try {
    const raw = await AsyncStorage.getItem(GEO_TOUR_SCAN_CHECKPOINT_KEY);
    if (!raw) return {};
    return sanitizeGeoScanCheckpointMap(JSON.parse(raw));
  } catch {
    return {};
  }
}

export async function loadGeoTourScanCheckpoint(
  scopeKey: string,
): Promise<GeoTourScanCheckpoint | null> {
  const key = scopeKey.trim();
  if (!key) return null;
  const map = await loadCheckpointMap();
  return map[key] ?? null;
}

export async function saveGeoTourScanCheckpoint(checkpoint: GeoTourScanCheckpoint): Promise<void> {
  const key = checkpoint.scopeKey?.trim();
  if (!key) return;
  try {
    const map = await loadCheckpointMap();
    const nextMap = sanitizeGeoScanCheckpointMap({
      ...map,
      [key]: { ...checkpoint, scopeKey: key },
    });
    if (!(key in nextMap)) return;
    await AsyncStorage.setItem(GEO_TOUR_SCAN_CHECKPOINT_KEY, JSON.stringify(nextMap));
  } catch {
    logAppEvent({
      channel: 'lifecycle',
      level: 'warn',
      event: 'geo_checkpoint_save_failed',
      message: '保存相册时空巡游扫描断点失败',
    });
  }
}

export async function clearGeoTourScanCheckpoint(scopeKey?: string): Promise<void> {
  try {
    if (!scopeKey) {
      await AsyncStorage.removeItem(GEO_TOUR_SCAN_CHECKPOINT_KEY);
      return;
    }
    const key = scopeKey.trim();
    if (!key) return;
    const map = await loadCheckpointMap();
    if (!(key in map)) return;
    delete map[key];
    if (Object.keys(map).length === 0) {
      await AsyncStorage.removeItem(GEO_TOUR_SCAN_CHECKPOINT_KEY);
    } else {
      await AsyncStorage.setItem(GEO_TOUR_SCAN_CHECKPOINT_KEY, JSON.stringify(map));
    }
  } catch {
    // 忽略断点清理异常
  }
}

export async function clearAllGeoTourLocalData(): Promise<{ removedEntries: number }> {
  const { removedEntries } = await clearPersistedGeoIndex();
  try {
    await Promise.all([
      AsyncStorage.removeItem(GEO_TOUR_PREFS_KEY),
      AsyncStorage.removeItem(GEO_CAMERA_TZ_OFFSETS_KEY),
      AsyncStorage.removeItem(GEO_TOUR_SCAN_CHECKPOINT_KEY),
    ]);
  } catch {
    // 忽略偏好键清理异常
  }
  logAppEvent({
    channel: 'action',
    level: 'info',
    event: 'geo_all_local_data_cleared',
    message: `已清空全部本地时空巡游缓存与虚拟时差配置（${removedEntries} 条索引）`,
  });
  return { removedEntries };
}
