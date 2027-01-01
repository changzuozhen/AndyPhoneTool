/**
 * 相册整理图片缓存配置、NAS TLS 磁盘缓存淘汰与滑动窗口预取控制器（Expo SDK v58）。
 * - iOS 端按动态配额配置 expo-image（SDImageCache）磁盘与内存对象上限；
 * - 统一扫描与按配额裁剪 5 个图片缓存桶（`nas-tls-cache`、`SDImageCache`、`image_manager_disk_cache`、`ExpoImage`、`com.bumptech.glide`）；
 * - 统一调度已固定自签名 HTTPS、HTTP/公信 HTTPS 与本机相册三条预取管线，
 *   并在本地已落盘时避免双重写入磁盘缓存，出队时复核窗口归属以取消过期请求。
 */
import { Directory, File, Paths } from 'expo-file-system';
import { Image } from 'expo-image';
import NasTlsClient from 'nas-tls-client';
import { Platform } from 'react-native';

import {
  getActiveCacheLeaseKeys,
  notifyCacheWrite,
  registerCacheGcRuntime,
  runBackgroundCacheGcNow,
  scheduleBackgroundCacheGc,
  type NativeCacheGcOptions,
  type NativeCacheGcResult,
} from '@/lib/storage/cacheGcScheduler';
import {
  DEFAULT_STORAGE_CACHE_POLICY,
  IMAGE_CACHE_ENGINE_DIR_NAMES,
  IMAGE_CACHE_MAX_SCAN_DEPTH,
  IMAGE_CACHE_TLS_DIR_NAME,
  clampImageCacheMb,
  computeImageCacheByteBudgets,
  planDiskCachePruning,
  resolvePrefetchActionForLocalFile,
} from '@/lib/storage/storagePolicy';
import type { SandboxBucketId, ScannedFileSummary } from '@/lib/storage/storageTypes';
import type { NasServerConfig } from '@/lib/synology/nasKeychain';
import { resolveNasThumbnailUriIfPinned } from './nasPhotosProvider';
import {
  inferStepDirection,
  planSlidingWindowPrefetch,
  type CullStepDirection,
  type PlannedPrefetchTask,
  type PrefetchNetworkProfile,
  type SlidingWindowPlan,
} from './slidingWindowPrefetch';
import type { CullAsset, PhotoSourceKind } from './types';

const IOS_IMAGE_MAX_MEMORY_COUNT = 48;
const DEFAULT_PRUNE_INTERVAL_MS = 25_000;
const MAX_CACHE_SCAN_DEPTH = IMAGE_CACHE_MAX_SCAN_DEPTH;
const QUICK_CACHE_USAGE_TTL_MS = 15_000;
const ASYNC_DELETE_CHUNK_SIZE = 24;
const ASYNC_SCAN_CHUNK_SIZE = 32;
const APPROX_THUMB_WRITE_BYTES = 256 * 1024;
const APPROX_PREVIEW_WRITE_BYTES = Math.round(1.5 * 1024 * 1024);

const ENGINE_CACHE_DIR_NAMES = IMAGE_CACHE_ENGINE_DIR_NAMES;

let activeQuotaMb = DEFAULT_STORAGE_CACHE_POLICY.maxImageCacheMb;
let configuredQuotaMb: number | null = null;

export interface QuickImageCacheUsage {
  totalBytes: number;
  totalFiles: number;
  tlsBytes: number;
  engineBytes: number;
  orphanTmpCount: number;
  duplicateImgCount: number;
}

const EMPTY_QUICK_USAGE: QuickImageCacheUsage = {
  totalBytes: 0,
  totalFiles: 0,
  tlsBytes: 0,
  engineBytes: 0,
  orphanTmpCount: 0,
  duplicateImgCount: 0,
};

let cachedQuickUsage: QuickImageCacheUsage = { ...EMPTY_QUICK_USAGE };
let lastQuickUsageMeasuredAt = 0;
let inflightUsagePromise: Promise<QuickImageCacheUsage> | null = null;

export function getCachedQuickImageCacheUsage(): QuickImageCacheUsage {
  return { ...cachedQuickUsage };
}

export function setCachedQuickImageCacheUsage(usage: QuickImageCacheUsage): void {
  cachedQuickUsage = {
    totalBytes: Math.max(0, usage.totalBytes),
    totalFiles: Math.max(0, usage.totalFiles),
    tlsBytes: Math.max(0, usage.tlsBytes),
    engineBytes: Math.max(0, usage.engineBytes),
    orphanTmpCount: Math.max(0, usage.orphanTmpCount),
    duplicateImgCount: Math.max(0, usage.duplicateImgCount),
  };
  lastQuickUsageMeasuredAt = Date.now();
}

export function invalidateQuickImageCacheUsage(): void {
  lastQuickUsageMeasuredAt = 0;
}

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

export interface EnforceImageCacheQuotaOptions {
  maxImageCacheMb?: number;
  protectedFileUris?: readonly string[];
  forceToTarget?: boolean;
}

export interface EnforceImageCacheQuotaResult {
  deletedFileUris: string[];
  deletedCount: number;
  remainingBytes: number;
  remainingFiles: number;
}

export interface PrefetchControllerStats {
  enqueuedCount: number;
  completedCount: number;
  failedCount: number;
  skippedStaleCount: number;
  evictedCount: number;
  activeCount: number;
  inFlightKeys: number;
  lastProfile: PrefetchNetworkProfile;
  lastDirection: CullStepDirection;
  lastPruneAt: number;
}

export interface PruneNasTlsDiskCacheOptions {
  protectedFileUris?: readonly string[];
  maxBytes?: number;
  targetBytes?: number;
  maxFiles?: number;
}

export interface PruneNasTlsDiskCacheResult {
  deletedFileUris: string[];
  remainingBytes: number;
  remainingFiles: number;
}

export interface SlidingWindowPrefetchSyncParams {
  source: PhotoSourceKind;
  assets: readonly CullAsset[];
  currentIndex: number;
  nasCfg?: NasServerConfig | null;
  resolvedUriMap?: Readonly<Record<string, string>>;
  pinnedAssetIds?: readonly string[];
  maxRetainedResolvedKeys?: number;
  hasMoreAssets?: boolean;
  loadingMore?: boolean;
  paginationThreshold?: number;
  onResolvedPatch?: (patch: Record<string, string>) => void;
  onEvictResolvedKeys?: (keys: string[]) => void;
  onLoadNextPage?: () => void;
}

export interface SlidingWindowPrefetchControllerOptions {
  pruneIntervalMs?: number;
  maxRetainedResolvedKeys?: number;
  paginationThreshold?: number;
  cachePruneOptions?: Omit<PruneNasTlsDiskCacheOptions, 'protectedFileUris'>;
}

export interface SlidingWindowPrefetchController {
  sync(params: SlidingWindowPrefetchSyncParams): SlidingWindowPlan | null;
  reset(): void;
  dispose(): void;
  getStats(): PrefetchControllerStats;
}

export function getActiveImageCacheQuotaMb(): number {
  return activeQuotaMb;
}

export function setActiveImageCacheQuotaMb(maxMb: number): void {
  const next = clampImageCacheMb(maxMb);
  if (next !== activeQuotaMb) {
    activeQuotaMb = next;
    configuredQuotaMb = null;
  }
}

export function configureCullImageCaches(maxImageCacheMb?: number): void {
  if (maxImageCacheMb !== undefined) {
    setActiveImageCacheQuotaMb(maxImageCacheMb);
  }
  if (Platform.OS !== 'ios') return;
  if (configuredQuotaMb === activeQuotaMb) return;
  configuredQuotaMb = activeQuotaMb;
  const budgets = computeImageCacheByteBudgets(activeQuotaMb);
  try {
    Image.configureCache({
      maxDiskSize: budgets.iosExpoImageMaxDiskBytes,
      maxMemoryCount: IOS_IMAGE_MAX_MEMORY_COUNT,
    });
  } catch {
    // 缓存上限配置失败不阻塞相册整理主流程
  }
}

export function configureCullImageCachesOnce(): void {
  configureCullImageCaches(activeQuotaMb);
}

function readFileModificationTime(file: File): number {
  if (typeof file.lastModified === 'number' && Number.isFinite(file.lastModified)) {
    return file.lastModified;
  }
  if (
    'modificationTime' in file &&
    typeof file.modificationTime === 'number' &&
    Number.isFinite(file.modificationTime)
  ) {
    return file.modificationTime;
  }
  return 0;
}

function readFileSizeBytes(file: File): number {
  if (typeof file.size === 'number' && Number.isFinite(file.size) && file.size > 0) {
    return file.size;
  }
  return 0;
}

function readEntryName(entry: File | Directory): string {
  try {
    if (typeof entry.name === 'string' && entry.name.length > 0) {
      return entry.name;
    }
  } catch {
    // 个别受限条目读取名称失败时回退至 URI 尾段
  }
  const cleanUri = (entry.uri ?? '').replace(/\/+$/, '');
  const idx = cleanUri.lastIndexOf('/');
  return idx >= 0 ? cleanUri.slice(idx + 1) : cleanUri;
}

interface ScannedCacheEntry {
  summary: ScannedFileSummary;
  file: File;
}

function collectCacheDirEntries(
  dir: Directory,
  bucketId: SandboxBucketId,
  baseRelativePath: string,
  depth: number,
  out: ScannedCacheEntry[],
  visitedDirUris: Set<string>,
): void {
  if (depth > MAX_CACHE_SCAN_DEPTH) return;
  let normalizedDirUri = '';
  try {
    if (!dir.exists) return;
    normalizedDirUri = dir.uri.replace(/\/+$/, '');
  } catch {
    return;
  }
  if (!normalizedDirUri || visitedDirUris.has(normalizedDirUri)) return;
  visitedDirUris.add(normalizedDirUri);

  let entries: (File | Directory)[] = [];
  try {
    entries = dir.list();
  } catch {
    return;
  }

  for (const entry of entries) {
    try {
      const name = readEntryName(entry);
      const relPath = baseRelativePath ? `${baseRelativePath}/${name}` : name;
      if (entry instanceof Directory) {
        collectCacheDirEntries(entry, bucketId, relPath, depth + 1, out, visitedDirUris);
      } else if (entry instanceof File) {
        const lowerName = name.toLowerCase();
        const isOrphanTmp = lowerName.endsWith('.tmp') || lowerName.endsWith('.part');
        const isDuplicateLocalImg =
          bucketId === 'image_cache_engine' && lowerName.endsWith('.img');
        out.push({
          file: entry,
          summary: {
            uri: entry.uri,
            name,
            relativePath: relPath,
            bucketId,
            sizeBytes: readFileSizeBytes(entry),
            modifiedAt: readFileModificationTime(entry),
            isOrphanTmp,
            isDuplicateLocalImg,
          },
        });
      }
    } catch {
      // 跳过单个受限或并发删除的条目，确保扫描稳定完成
    }
  }
}

function scanAllImageCacheEntries(): ScannedCacheEntry[] {
  if (Platform.OS === 'web') return [];
  const collected: ScannedCacheEntry[] = [];
  const visited = new Set<string>();

  try {
    collectCacheDirEntries(
      new Directory(Paths.cache, IMAGE_CACHE_TLS_DIR_NAME),
      'image_cache_tls',
      `cache/${IMAGE_CACHE_TLS_DIR_NAME}`,
      0,
      collected,
      visited,
    );
  } catch {
    // 忽略单个目录读取失败
  }

  for (const engineDirName of ENGINE_CACHE_DIR_NAMES) {
    try {
      collectCacheDirEntries(
        new Directory(Paths.cache, engineDirName),
        'image_cache_engine',
        `cache/${engineDirName}`,
        0,
        collected,
        visited,
      );
    } catch {
      // 忽略单个目录读取失败
    }
  }

  return collected;
}

function summarizeEntries(entries: readonly ScannedCacheEntry[]): QuickImageCacheUsage {
  let tlsBytes = 0;
  let engineBytes = 0;
  let orphanTmpCount = 0;
  let duplicateImgCount = 0;

  for (const { summary } of entries) {
    if (summary.bucketId === 'image_cache_tls') {
      tlsBytes += summary.sizeBytes;
    } else {
      engineBytes += summary.sizeBytes;
    }
    if (summary.isOrphanTmp) orphanTmpCount += 1;
    if (summary.isDuplicateLocalImg) duplicateImgCount += 1;
  }

  return {
    totalBytes: tlsBytes + engineBytes,
    totalFiles: entries.length,
    tlsBytes,
    engineBytes,
    orphanTmpCount,
    duplicateImgCount,
  };
}

async function scanCacheDirSummariesChunkedAsync(
  specs: readonly { dir: Directory; bucketId: SandboxBucketId; relBase: string }[],
): Promise<{ usage: QuickImageCacheUsage; summaries: ScannedFileSummary[] }> {
  const summaries: ScannedFileSummary[] = [];
  const visited = new Set<string>();
  const queue: Array<{ dir: Directory; bucketId: SandboxBucketId; relBase: string; depth: number }> =
    specs.map((spec) => ({ ...spec, depth: 0 }));

  let tlsBytes = 0;
  let engineBytes = 0;
  let orphanTmpCount = 0;
  let duplicateImgCount = 0;
  let processed = 0;

  while (queue.length > 0) {
    const current = queue.shift();
    if (!current || current.depth > MAX_CACHE_SCAN_DEPTH) continue;
    let normalizedDirUri = '';
    try {
      if (!current.dir.exists) continue;
      normalizedDirUri = current.dir.uri.replace(/\/+$/, '');
    } catch {
      continue;
    }
    if (!normalizedDirUri || visited.has(normalizedDirUri)) continue;
    visited.add(normalizedDirUri);

    let entries: (File | Directory)[] = [];
    try {
      entries = current.dir.list();
    } catch {
      continue;
    }

    for (const entry of entries) {
      try {
        const name = readEntryName(entry);
        const relPath = current.relBase ? `${current.relBase}/${name}` : name;
        if (entry instanceof Directory) {
          queue.push({
            dir: entry,
            bucketId: current.bucketId,
            relBase: relPath,
            depth: current.depth + 1,
          });
        } else if (entry instanceof File) {
          const lowerName = name.toLowerCase();
          const isOrphanTmp = lowerName.endsWith('.tmp') || lowerName.endsWith('.part');
          const isDuplicateLocalImg =
            current.bucketId === 'image_cache_engine' && lowerName.endsWith('.img');
          const sizeBytes = readFileSizeBytes(entry);
          const modifiedAt = readFileModificationTime(entry);
          if (current.bucketId === 'image_cache_tls') {
            tlsBytes += sizeBytes;
          } else {
            engineBytes += sizeBytes;
          }
          if (isOrphanTmp) orphanTmpCount += 1;
          if (isDuplicateLocalImg) duplicateImgCount += 1;
          summaries.push({
            uri: entry.uri,
            name,
            relativePath: relPath,
            bucketId: current.bucketId,
            sizeBytes,
            modifiedAt,
            isOrphanTmp,
            isDuplicateLocalImg,
          });
        }
      } catch {
        // 跳过受限或并发删除条目
      }
      processed += 1;
      if (processed % ASYNC_SCAN_CHUNK_SIZE === 0) {
        await yieldToEventLoop();
      }
    }
  }

  return {
    usage: {
      totalBytes: tlsBytes + engineBytes,
      totalFiles: summaries.length,
      tlsBytes,
      engineBytes,
      orphanTmpCount,
      duplicateImgCount,
    },
    summaries,
  };
}

/**
 * 异步非阻塞统计图片缓存占用：
 * - 优先调用原生后台线程 `NasTlsClient.scanImageCachesAsync`（不阻塞 JS/UI 线程）；
 * - 若旧原生包不支持，则自动退化为分片让出事件循环的异步遍历；
 * - 内置 TTL 缓存与并发去重，杜绝进页/切页/轮询重复扫盘。
 */
export async function measureQuickImageCacheUsageAsync(options?: {
  force?: boolean;
  maxAgeMs?: number;
}): Promise<QuickImageCacheUsage> {
  if (Platform.OS === 'web') {
    cachedQuickUsage = { ...EMPTY_QUICK_USAGE };
    lastQuickUsageMeasuredAt = Date.now();
    return { ...cachedQuickUsage };
  }

  const maxAgeMs = Math.max(0, options?.maxAgeMs ?? QUICK_CACHE_USAGE_TTL_MS);
  if (
    !options?.force &&
    lastQuickUsageMeasuredAt > 0 &&
    Date.now() - lastQuickUsageMeasuredAt <= maxAgeMs
  ) {
    return { ...cachedQuickUsage };
  }

  if (inflightUsagePromise) {
    return inflightUsagePromise;
  }

  const task = (async (): Promise<QuickImageCacheUsage> => {
    try {
      const nativeRes = await NasTlsClient.scanImageCachesAsync({ includeEntries: false });
      if (nativeRes) {
        const usage: QuickImageCacheUsage = {
          totalBytes: Math.max(0, nativeRes.totalBytes),
          totalFiles: Math.max(0, nativeRes.totalFiles),
          tlsBytes: Math.max(0, nativeRes.tlsBytes),
          engineBytes: Math.max(0, nativeRes.engineBytes),
          orphanTmpCount: Math.max(0, nativeRes.orphanTmpCount),
          duplicateImgCount: Math.max(0, nativeRes.duplicateImgCount),
        };
        setCachedQuickImageCacheUsage(usage);
        return { ...usage };
      }

      const specs: Array<{ dir: Directory; bucketId: SandboxBucketId; relBase: string }> = [
        {
          dir: new Directory(Paths.cache, IMAGE_CACHE_TLS_DIR_NAME),
          bucketId: 'image_cache_tls',
          relBase: `cache/${IMAGE_CACHE_TLS_DIR_NAME}`,
        },
        ...ENGINE_CACHE_DIR_NAMES.map((engineDirName) => ({
          dir: new Directory(Paths.cache, engineDirName),
          bucketId: 'image_cache_engine' as SandboxBucketId,
          relBase: `cache/${engineDirName}`,
        })),
      ];
      const { usage } = await scanCacheDirSummariesChunkedAsync(specs);
      setCachedQuickImageCacheUsage(usage);
      return { ...usage };
    } catch {
      return { ...cachedQuickUsage };
    } finally {
      inflightUsagePromise = null;
    }
  })();

  inflightUsagePromise = task;
  return task;
}

export function measureQuickImageCacheUsage(): QuickImageCacheUsage {
  if (Platform.OS === 'web') {
    return { ...EMPTY_QUICK_USAGE };
  }

  try {
    const usage = summarizeEntries(scanAllImageCacheEntries());
    setCachedQuickImageCacheUsage(usage);
    return usage;
  } catch {
    return { ...EMPTY_QUICK_USAGE };
  }
}

async function listCacheSummariesAsync(tlsOnly: boolean): Promise<ScannedFileSummary[]> {
  const nativeRes = await NasTlsClient.scanImageCachesAsync({
    includeEntries: true,
    tlsOnly,
  });
  if (nativeRes?.entries) {
    if (!tlsOnly) {
      setCachedQuickImageCacheUsage({
        totalBytes: Math.max(0, nativeRes.totalBytes),
        totalFiles: Math.max(0, nativeRes.totalFiles),
        tlsBytes: Math.max(0, nativeRes.tlsBytes),
        engineBytes: Math.max(0, nativeRes.engineBytes),
        orphanTmpCount: Math.max(0, nativeRes.orphanTmpCount),
        duplicateImgCount: Math.max(0, nativeRes.duplicateImgCount),
      });
    }
    return nativeRes.entries;
  }

  const specs: Array<{ dir: Directory; bucketId: SandboxBucketId; relBase: string }> = tlsOnly
    ? [
        {
          dir: new Directory(Paths.cache, IMAGE_CACHE_TLS_DIR_NAME),
          bucketId: 'image_cache_tls',
          relBase: `cache/${IMAGE_CACHE_TLS_DIR_NAME}`,
        },
      ]
    : [
        {
          dir: new Directory(Paths.cache, IMAGE_CACHE_TLS_DIR_NAME),
          bucketId: 'image_cache_tls',
          relBase: `cache/${IMAGE_CACHE_TLS_DIR_NAME}`,
        },
        ...ENGINE_CACHE_DIR_NAMES.map((engineDirName) => ({
          dir: new Directory(Paths.cache, engineDirName),
          bucketId: 'image_cache_engine' as SandboxBucketId,
          relBase: `cache/${engineDirName}`,
        })),
      ];
  const { usage, summaries } = await scanCacheDirSummariesChunkedAsync(specs);
  if (!tlsOnly) {
    setCachedQuickImageCacheUsage(usage);
  }
  return summaries;
}

async function deleteUrisChunkedAsync(
  uris: readonly string[],
  sizeByUri: ReadonlyMap<string, number>,
  initialBytes: number,
  initialFiles: number,
): Promise<EnforceImageCacheQuotaResult> {
  const deletedFileUris: string[] = [];
  let remainingBytes = initialBytes;
  let remainingFiles = initialFiles;

  for (let i = 0; i < uris.length; i += 1) {
    const uri = uris[i];
    try {
      const target = new File(uri);
      target.delete();
      deletedFileUris.push(uri);
      remainingBytes = Math.max(0, remainingBytes - (sizeByUri.get(uri) ?? 0));
      remainingFiles = Math.max(0, remainingFiles - 1);
    } catch {
      // 个别文件被占用或已移除时跳过，继续回收后续候选文件
    }
    if ((i + 1) % ASYNC_DELETE_CHUNK_SIZE === 0) {
      await yieldToEventLoop();
    }
  }

  return {
    deletedFileUris,
    deletedCount: deletedFileUris.length,
    remainingBytes,
    remainingFiles,
  };
}

function collectProtectedUrisForFallback(
  summaries: readonly ScannedFileSummary[],
  protectedUris?: readonly string[],
  protectedKeys?: readonly string[],
): string[] {
  const out = new Set<string>();
  if (protectedUris) {
    for (const uri of protectedUris) {
      if (uri) out.add(uri);
    }
  }
  const keyList = (protectedKeys ?? [])
    .filter((k) => typeof k === 'string' && k.length > 0)
    .map((k) => k.toLowerCase());
  if (keyList.length > 0) {
    for (const item of summaries) {
      const lowerUri = item.uri.toLowerCase();
      const lowerName = item.name.toLowerCase();
      const lowerRel = item.relativePath.toLowerCase();
      for (const key of keyList) {
        if (
          lowerUri === key ||
          lowerName === key ||
          lowerName.startsWith(`${key}.`) ||
          (key.length >= 12 && (lowerUri.includes(key) || lowerRel.includes(key)))
        ) {
          out.add(item.uri);
          break;
        }
      }
    }
  }
  return [...out];
}

async function runJsFallbackCacheGcAsync(
  options: NativeCacheGcOptions,
): Promise<NativeCacheGcResult> {
  const startedAt = Date.now();
  if (Platform.OS === 'web') {
    return {
      ran: false,
      skipped: true,
      cancelled: false,
      reason: 'web_unsupported',
      scannedBytes: 0,
      scannedFiles: 0,
      deletedCount: 0,
      freedBytes: 0,
      remainingBytes: 0,
      remainingFiles: 0,
      deletedUris: [],
      durationMs: 0,
    };
  }

  try {
    const tlsOnly = Boolean(options.tlsOnly);
    const summaries = await listCacheSummariesAsync(tlsOnly);
    if (summaries.length === 0) {
      if (!tlsOnly) {
        setCachedQuickImageCacheUsage({ ...EMPTY_QUICK_USAGE });
      }
      return {
        ran: true,
        skipped: false,
        cancelled: false,
        scannedBytes: 0,
        scannedFiles: 0,
        deletedCount: 0,
        freedBytes: 0,
        remainingBytes: 0,
        remainingFiles: 0,
        deletedUris: [],
        durationMs: Math.max(0, Date.now() - startedAt),
      };
    }

    const sizeByUri = new Map<string, number>();
    let scannedBytes = 0;
    for (const item of summaries) {
      sizeByUri.set(item.uri, item.sizeBytes);
      scannedBytes += item.sizeBytes;
    }

    const effectiveMaxBytes = options.force
      ? options.targetBytes
      : options.softLimitBytes;
    const protectedFileUris = collectProtectedUrisForFallback(
      summaries,
      options.protectedUris,
      options.protectedKeys,
    );

    const plan = planDiskCachePruning({
      files: summaries,
      maxBytes: effectiveMaxBytes,
      targetBytes: options.targetBytes,
      maxFiles: options.softLimitFiles,
      protectedFileUris,
      orphanTmpMaxAgeMs: options.orphanTmpMinAgeMs,
    });

    if (plan.toDeleteUris.length === 0) {
      return {
        ran: true,
        skipped: false,
        cancelled: false,
        scannedBytes,
        scannedFiles: summaries.length,
        deletedCount: 0,
        freedBytes: 0,
        remainingBytes: scannedBytes,
        remainingFiles: summaries.length,
        deletedUris: [],
        durationMs: Math.max(0, Date.now() - startedAt),
      };
    }

    const deleted = await deleteUrisChunkedAsync(
      plan.toDeleteUris,
      sizeByUri,
      scannedBytes,
      summaries.length,
    );
    const freedBytes = Math.max(0, scannedBytes - deleted.remainingBytes);
    if (deleted.deletedCount > 0) {
      invalidateQuickImageCacheUsage();
    }
    return {
      ran: true,
      skipped: false,
      cancelled: false,
      scannedBytes,
      scannedFiles: summaries.length,
      deletedCount: deleted.deletedCount,
      freedBytes,
      remainingBytes: deleted.remainingBytes,
      remainingFiles: deleted.remainingFiles,
      deletedUris: deleted.deletedFileUris,
      durationMs: Math.max(0, Date.now() - startedAt),
    };
  } catch {
    return {
      ran: false,
      skipped: true,
      cancelled: false,
      reason: 'js_fallback_error',
      scannedBytes: 0,
      scannedFiles: 0,
      deletedCount: 0,
      freedBytes: 0,
      remainingBytes: 0,
      remainingFiles: 0,
      deletedUris: [],
      durationMs: Math.max(0, Date.now() - startedAt),
    };
  }
}

registerCacheGcRuntime({
  getQuotaMb: getActiveImageCacheQuotaMb,
  fallbackPrune: runJsFallbackCacheGcAsync,
  onDidDeleteUris: () => {
    invalidateQuickImageCacheUsage();
  },
});

export async function enforceImageCacheQuotaAsync(
  options: EnforceImageCacheQuotaOptions = {},
): Promise<EnforceImageCacheQuotaResult> {
  if (Platform.OS === 'web') {
    return {
      deletedFileUris: [],
      deletedCount: 0,
      remainingBytes: 0,
      remainingFiles: 0,
    };
  }

  const quotaMb = options.maxImageCacheMb ?? activeQuotaMb;
  const reason = options.forceToTarget ? 'manual' : 'app_background';
  const result = await runBackgroundCacheGcNow(reason, {
    force: Boolean(options.forceToTarget),
    tlsOnly: false,
    maxImageCacheMb: quotaMb,
    protectedUris: options.protectedFileUris ? [...options.protectedFileUris] : undefined,
    useBackgroundTask: true,
  });

  if (!result) {
    return {
      deletedFileUris: [],
      deletedCount: 0,
      remainingBytes: 0,
      remainingFiles: 0,
    };
  }

  return {
    deletedFileUris: result.deletedUris,
    deletedCount: result.deletedCount,
    remainingBytes: result.remainingBytes,
    remainingFiles: result.remainingFiles,
  };
}

export async function pruneNasTlsDiskCacheAsync(
  options: PruneNasTlsDiskCacheOptions = {},
): Promise<PruneNasTlsDiskCacheResult> {
  if (Platform.OS === 'web') {
    return { deletedFileUris: [], remainingBytes: 0, remainingFiles: 0 };
  }

  const budgets = computeImageCacheByteBudgets(activeQuotaMb);
  const maxBytes = Math.max(0, options.maxBytes ?? budgets.tlsCacheSoftMaxBytes);
  const targetBytes = Math.min(
    maxBytes,
    Math.max(0, options.targetBytes ?? Math.round(budgets.tlsCacheSoftMaxBytes * 0.8)),
  );
  const maxFiles = Math.max(0, Math.floor(options.maxFiles ?? budgets.maxTotalFiles));

  const protectedUrisWithLeases = [
    ...(options.protectedFileUris ?? []),
    ...getActiveCacheLeaseKeys().filter((k) => k.startsWith('file://') || k.startsWith('/')),
  ];

  try {
    const summaries = await listCacheSummariesAsync(true);
    if (summaries.length === 0) {
      return { deletedFileUris: [], remainingBytes: 0, remainingFiles: 0 };
    }

    const sizeByUri = new Map<string, number>();
    let totalBytes = 0;
    for (const item of summaries) {
      sizeByUri.set(item.uri, item.sizeBytes);
      totalBytes += item.sizeBytes;
    }

    const plan = planDiskCachePruning({
      files: summaries,
      maxBytes,
      targetBytes,
      maxFiles,
      protectedFileUris: protectedUrisWithLeases,
    });

    if (plan.toDeleteUris.length === 0) {
      return {
        deletedFileUris: [],
        remainingBytes: totalBytes,
        remainingFiles: summaries.length,
      };
    }

    const result = await deleteUrisChunkedAsync(
      plan.toDeleteUris,
      sizeByUri,
      totalBytes,
      summaries.length,
    );
    if (result.deletedCount > 0) {
      invalidateQuickImageCacheUsage();
    }
    return {
      deletedFileUris: result.deletedFileUris,
      remainingBytes: result.remainingBytes,
      remainingFiles: result.remainingFiles,
    };
  } catch {
    return { deletedFileUris: [], remainingBytes: 0, remainingFiles: 0 };
  }
}

export function enforceImageCacheQuota(
  options: EnforceImageCacheQuotaOptions = {},
): EnforceImageCacheQuotaResult {
  if (Platform.OS === 'web') {
    return {
      deletedFileUris: [],
      deletedCount: 0,
      remainingBytes: 0,
      remainingFiles: 0,
    };
  }

  const quotaMb = options.maxImageCacheMb ?? activeQuotaMb;
  const budgets = computeImageCacheByteBudgets(quotaMb);

  try {
    const entries = scanAllImageCacheEntries();
    if (entries.length === 0) {
      return {
        deletedFileUris: [],
        deletedCount: 0,
        remainingBytes: 0,
        remainingFiles: 0,
      };
    }

    const entryByUri = new Map<string, ScannedCacheEntry>();
    let totalBytes = 0;
    for (const entry of entries) {
      entryByUri.set(entry.summary.uri, entry);
      totalBytes += entry.summary.sizeBytes;
    }

    const plan = planDiskCachePruning({
      files: entries.map((item) => item.summary),
      maxBytes: options.forceToTarget ? budgets.targetPruneBytes : budgets.maxTotalBytes,
      targetBytes: budgets.targetPruneBytes,
      maxFiles: budgets.maxTotalFiles,
      protectedFileUris: options.protectedFileUris,
    });

    const deletedFileUris: string[] = [];
    let remainingBytes = totalBytes;
    let remainingFiles = entries.length;

    for (const uri of plan.toDeleteUris) {
      const target = entryByUri.get(uri);
      if (!target) continue;
      try {
        target.file.delete();
        deletedFileUris.push(uri);
        remainingBytes = Math.max(0, remainingBytes - target.summary.sizeBytes);
        remainingFiles = Math.max(0, remainingFiles - 1);
      } catch {
        // 个别文件被占用或已移除时跳过，继续回收后续候选文件
      }
    }

    return {
      deletedFileUris,
      deletedCount: deletedFileUris.length,
      remainingBytes,
      remainingFiles,
    };
  } catch {
    return {
      deletedFileUris: [],
      deletedCount: 0,
      remainingBytes: 0,
      remainingFiles: 0,
    };
  } finally {
    invalidateQuickImageCacheUsage();
  }
}

export function pruneNasTlsDiskCache(
  options: PruneNasTlsDiskCacheOptions = {},
): PruneNasTlsDiskCacheResult {
  if (Platform.OS === 'web') {
    return { deletedFileUris: [], remainingBytes: 0, remainingFiles: 0 };
  }

  const budgets = computeImageCacheByteBudgets(activeQuotaMb);
  const maxBytes = Math.max(0, options.maxBytes ?? budgets.tlsCacheSoftMaxBytes);
  const targetBytes = Math.min(
    maxBytes,
    Math.max(0, options.targetBytes ?? Math.round(budgets.tlsCacheSoftMaxBytes * 0.8)),
  );
  const maxFiles = Math.max(0, Math.floor(options.maxFiles ?? budgets.maxTotalFiles));

  try {
    const collected: ScannedCacheEntry[] = [];
    collectCacheDirEntries(
      new Directory(Paths.cache, IMAGE_CACHE_TLS_DIR_NAME),
      'image_cache_tls',
      `cache/${IMAGE_CACHE_TLS_DIR_NAME}`,
      0,
      collected,
      new Set<string>(),
    );
    if (collected.length === 0) {
      return { deletedFileUris: [], remainingBytes: 0, remainingFiles: 0 };
    }

    const entryByUri = new Map<string, ScannedCacheEntry>();
    let totalBytes = 0;
    for (const item of collected) {
      entryByUri.set(item.summary.uri, item);
      totalBytes += item.summary.sizeBytes;
    }

    const plan = planDiskCachePruning({
      files: collected.map((item) => item.summary),
      maxBytes,
      targetBytes,
      maxFiles,
      protectedFileUris: options.protectedFileUris,
    });

    if (plan.toDeleteUris.length === 0) {
      return {
        deletedFileUris: [],
        remainingBytes: totalBytes,
        remainingFiles: collected.length,
      };
    }

    const deletedFileUris: string[] = [];
    let remainingBytes = totalBytes;
    let remainingFiles = collected.length;
    for (const uri of plan.toDeleteUris) {
      const target = entryByUri.get(uri);
      if (!target) continue;
      try {
        target.file.delete();
        deletedFileUris.push(uri);
        remainingBytes = Math.max(0, remainingBytes - target.summary.sizeBytes);
        remainingFiles = Math.max(0, remainingFiles - 1);
      } catch {
        // 个别文件被占用或已移除时跳过，继续回收后续候选文件
      }
    }

    return { deletedFileUris, remainingBytes, remainingFiles };
  } catch {
    return { deletedFileUris: [], remainingBytes: 0, remainingFiles: 0 };
  }
}

function resolveProfile(
  source: PhotoSourceKind,
  nasCfg?: NasServerConfig | null,
): PrefetchNetworkProfile {
  if (source === 'local') return 'local';
  if (nasCfg?.resolvedRoute === 'relay') return 'relay';
  return 'lan';
}

function taskKeyOf(task: PlannedPrefetchTask): string {
  return `${task.assetId}:${task.variant}`;
}

function stripVariantSuffix(resolvedKey: string): string {
  return resolvedKey.replace(/:(preview|thumb)$/, '');
}

function satisfiesPolicy(
  current: 'memory-disk' | 'disk' | undefined,
  needed: 'memory-disk' | 'disk',
): boolean {
  if (!current) return false;
  if (current === 'memory-disk') return true;
  return needed === 'disk';
}

export function createSlidingWindowPrefetchController(
  options: SlidingWindowPrefetchControllerOptions = {},
): SlidingWindowPrefetchController {
  const pruneIntervalMs = Math.max(5_000, options.pruneIntervalMs ?? DEFAULT_PRUNE_INTERVAL_MS);

  let disposed = false;
  let epoch = 0;
  let lastIndex = 0;
  let hasLastIndex = false;
  let currentSource: PhotoSourceKind = 'demo';
  let currentNasCfg: NasServerConfig | null = null;
  let currentConcurrency = 2;
  let activeTaskKeys = new Set<string>();
  let assetById = new Map<string, CullAsset>();
  let latestResolvedMap: Record<string, string> = {};
  let latestOnResolvedPatch: ((patch: Record<string, string>) => void) | undefined;
  let latestOnEvictResolvedKeys: ((keys: string[]) => void) | undefined;
  let pendingQueue: PlannedPrefetchTask[] = [];
  let inFlightKeys = new Set<string>();
  let prefetchedPolicyByKey = new Map<string, 'memory-disk' | 'disk'>();

  const stats: PrefetchControllerStats = {
    enqueuedCount: 0,
    completedCount: 0,
    failedCount: 0,
    skippedStaleCount: 0,
    evictedCount: 0,
    activeCount: 0,
    inFlightKeys: 0,
    lastProfile: 'local',
    lastDirection: 'forward',
    lastPruneAt: 0,
  };

  const prefetchLocalDiskFile = async (
    localUri: string,
    task: PlannedPrefetchTask,
    key: string,
    taskEpoch: number,
  ): Promise<void> => {
    const action = resolvePrefetchActionForLocalFile(task.cachePolicy);
    if (action === 'skip_already_on_disk') {
      if (taskEpoch === epoch) {
        prefetchedPolicyByKey.set(key, 'disk');
        stats.completedCount += 1;
      }
      return;
    }

    const ok = await Image.prefetch(localUri, 'memory');
    if (ok && taskEpoch === epoch) {
      prefetchedPolicyByKey.set(key, 'memory-disk');
      stats.completedCount += 1;
    } else if (!ok) {
      stats.failedCount += 1;
    }
  };

  const executeTask = async (
    task: PlannedPrefetchTask,
    taskEpoch: number,
  ): Promise<void> => {
    const key = taskKeyOf(task);
    const asset = assetById.get(task.assetId);
    if (!asset) {
      stats.skippedStaleCount += 1;
      return;
    }

    if (currentSource === 'demo') return;

    if (currentSource === 'local') {
      const targetUri = asset.previewUri || asset.uri;
      if (!targetUri) return;
      const ok = await Image.prefetch(targetUri, 'memory-disk');
      if (ok && taskEpoch === epoch) {
        prefetchedPolicyByKey.set(key, 'memory-disk');
        stats.completedCount += 1;
        notifyCacheWrite(
          task.variant === 'thumb'
            ? APPROX_THUMB_WRITE_BYTES
            : APPROX_PREVIEW_WRITE_BYTES,
        );
      } else if (!ok) {
        stats.failedCount += 1;
      }
      return;
    }

    // NAS 管线：区分已固定自签名 HTTPS 与 HTTP/公信 CA HTTPS
    const targetUrl =
      task.variant === 'thumb'
        ? asset.thumbUri || asset.uri
        : asset.previewUri || asset.uri;
    if (!targetUrl) return;

    const existingLocalUri = latestResolvedMap[key];
    if (existingLocalUri) {
      await prefetchLocalDiskFile(existingLocalUri, task, key, taskEpoch);
      return;
    }

    const nasCfg = currentNasCfg;
    if (!nasCfg) return;

    let pinnedLocalUri: string | null = null;
    if (nasCfg.scheme === 'https') {
      pinnedLocalUri = await resolveNasThumbnailUriIfPinned(
        nasCfg,
        targetUrl,
        `${asset.id}_${task.variant}`,
      );
    }

    if (disposed || taskEpoch !== epoch || !activeTaskKeys.has(key)) {
      stats.skippedStaleCount += 1;
      return;
    }

    if (pinnedLocalUri) {
      latestResolvedMap = { ...latestResolvedMap, [key]: pinnedLocalUri };
      latestOnResolvedPatch?.({ [key]: pinnedLocalUri });
      notifyCacheWrite(
        task.variant === 'thumb'
          ? APPROX_THUMB_WRITE_BYTES
          : APPROX_PREVIEW_WRITE_BYTES,
      );
      await prefetchLocalDiskFile(pinnedLocalUri, task, key, taskEpoch);
      return;
    }

    // HTTP 或未固定指纹的公信 CA HTTPS（如 QuickConnect 中继域名）直接交给 expo-image 预取
    const ok = await Image.prefetch(targetUrl, task.cachePolicy);
    if (ok && taskEpoch === epoch) {
      prefetchedPolicyByKey.set(key, task.cachePolicy);
      stats.completedCount += 1;
      if (task.cachePolicy === 'memory-disk' || task.cachePolicy === 'disk') {
        notifyCacheWrite(
          task.variant === 'thumb'
            ? APPROX_THUMB_WRITE_BYTES
            : APPROX_PREVIEW_WRITE_BYTES,
        );
      }
    } else if (!ok) {
      stats.failedCount += 1;
    }
  };

  const pump = (): void => {
    while (
      !disposed &&
      stats.activeCount < currentConcurrency &&
      pendingQueue.length > 0
    ) {
      const task = pendingQueue.shift();
      if (!task) break;
      const key = taskKeyOf(task);

      if (!activeTaskKeys.has(key)) {
        stats.skippedStaleCount += 1;
        continue;
      }
      if (inFlightKeys.has(key)) {
        continue;
      }
      if (satisfiesPolicy(prefetchedPolicyByKey.get(key), task.cachePolicy)) {
        continue;
      }

      const taskEpoch = epoch;
      stats.activeCount += 1;
      inFlightKeys.add(key);
      stats.inFlightKeys = inFlightKeys.size;

      void (async () => {
        try {
          await executeTask(task, taskEpoch);
        } catch {
          stats.failedCount += 1;
        } finally {
          inFlightKeys.delete(key);
          stats.inFlightKeys = inFlightKeys.size;
          stats.activeCount = Math.max(0, stats.activeCount - 1);
          pump();
        }
      })();
    }
  };

  const maybePruneDiskCache = (
    protectedAssetIds: readonly string[],
    pinnedAssetIds: readonly string[],
  ): void => {
    if (Platform.OS === 'web' || currentSource === 'demo') return;
    const now = Date.now();
    if (stats.lastPruneAt > 0 && now - stats.lastPruneAt < pruneIntervalMs) {
      return;
    }
    stats.lastPruneAt = now;

    const keepIds = new Set<string>([...protectedAssetIds, ...pinnedAssetIds]);
    const protectedUris: string[] = [];
    const protectedKeys: string[] = [];
    for (const [key, uri] of Object.entries(latestResolvedMap)) {
      if (keepIds.has(stripVariantSuffix(key))) {
        protectedUris.push(uri);
        protectedKeys.push(key);
      }
    }

    // 非阻塞委托给后台 GC 调度器，覆盖全部 5 个缓存桶并自动合并活跃租约
    scheduleBackgroundCacheGc('foreground_watermark', {
      tlsOnly: false,
      minCooldownMs: pruneIntervalMs,
      protectedKeys,
      protectedUris,
      onDeletedUris: (deletedUris) => {
        if (disposed || deletedUris.length === 0) return;
        const deletedSet = new Set<string>(deletedUris);
        const evictedKeys: string[] = [];
        for (const [key, uri] of Object.entries(latestResolvedMap)) {
          if (deletedSet.has(uri)) {
            evictedKeys.push(key);
            prefetchedPolicyByKey.delete(key);
          }
        }
        if (evictedKeys.length > 0) {
          const nextMap = { ...latestResolvedMap };
          for (const key of evictedKeys) {
            delete nextMap[key];
          }
          latestResolvedMap = nextMap;
          stats.evictedCount += evictedKeys.length;
          latestOnEvictResolvedKeys?.(evictedKeys);
        }
      },
    });
  };

  return {
    sync(params: SlidingWindowPrefetchSyncParams): SlidingWindowPlan | null {
      if (disposed) return null;

      if (params.source === 'demo') {
        currentSource = 'demo';
        activeTaskKeys = new Set<string>();
        pendingQueue = [];
        return null;
      }

      const profile = resolveProfile(params.source, params.nasCfg);
      const direction = hasLastIndex
        ? inferStepDirection(lastIndex, params.currentIndex, stats.lastDirection)
        : 'forward';

      lastIndex = params.currentIndex;
      hasLastIndex = true;
      currentSource = params.source;
      currentNasCfg = params.nasCfg ?? null;
      stats.lastProfile = profile;
      stats.lastDirection = direction;
      latestOnResolvedPatch = params.onResolvedPatch;
      latestOnEvictResolvedKeys = params.onEvictResolvedKeys;

      const resolvedInput = params.resolvedUriMap ?? {};
      latestResolvedMap = { ...resolvedInput };

      const nextAssetById = new Map<string, CullAsset>();
      const assetIds: string[] = [];
      for (const asset of params.assets) {
        assetIds.push(asset.id);
        nextAssetById.set(asset.id, asset);
      }
      assetById = nextAssetById;

      const plan = planSlidingWindowPrefetch({
        assetIds,
        currentIndex: params.currentIndex,
        direction,
        profile,
        existingResolvedKeys: Object.keys(latestResolvedMap),
        pinnedAssetIds: params.pinnedAssetIds,
        maxRetainedResolvedKeys:
          params.maxRetainedResolvedKeys ?? options.maxRetainedResolvedKeys,
        hasMoreAssets: params.hasMoreAssets,
        loadingMore: params.loadingMore,
        paginationThreshold:
          params.paginationThreshold ?? options.paginationThreshold,
      });

      const nextActiveKeys = new Set<string>(plan.tasks.map(taskKeyOf));
      for (const oldTask of pendingQueue) {
        if (!nextActiveKeys.has(taskKeyOf(oldTask))) {
          stats.skippedStaleCount += 1;
        }
      }

      activeTaskKeys = nextActiveKeys;
      currentConcurrency = plan.concurrency;

      if (plan.evictableResolvedKeys.length > 0) {
        const nextMap = { ...latestResolvedMap };
        for (const key of plan.evictableResolvedKeys) {
          delete nextMap[key];
          prefetchedPolicyByKey.delete(key);
        }
        latestResolvedMap = nextMap;
        stats.evictedCount += plan.evictableResolvedKeys.length;
        params.onEvictResolvedKeys?.(plan.evictableResolvedKeys);
      }

      if (plan.shouldLoadNextPage) {
        params.onLoadNextPage?.();
      }

      const nextQueue: PlannedPrefetchTask[] = [];
      for (const task of plan.tasks) {
        const key = taskKeyOf(task);
        if (inFlightKeys.has(key)) continue;
        if (satisfiesPolicy(prefetchedPolicyByKey.get(key), task.cachePolicy)) {
          continue;
        }
        nextQueue.push(task);
      }

      pendingQueue = nextQueue;
      stats.enqueuedCount += nextQueue.length;

      maybePruneDiskCache(plan.protectedAssetIds, params.pinnedAssetIds ?? []);
      pump();
      return plan;
    },

    reset(): void {
      epoch += 1;
      lastIndex = 0;
      hasLastIndex = false;
      currentNasCfg = null;
      activeTaskKeys.clear();
      assetById.clear();
      latestResolvedMap = {};
      pendingQueue = [];
      prefetchedPolicyByKey.clear();
      stats.lastDirection = 'forward';
      stats.activeCount = 0;
      stats.inFlightKeys = inFlightKeys.size;
    },

    dispose(): void {
      disposed = true;
      epoch += 1;
      pendingQueue = [];
      activeTaskKeys.clear();
      assetById.clear();
      latestResolvedMap = {};
      prefetchedPolicyByKey.clear();
      latestOnResolvedPatch = undefined;
      latestOnEvictResolvedKeys = undefined;
    },

    getStats(): PrefetchControllerStats {
      return { ...stats };
    },
  };
}
