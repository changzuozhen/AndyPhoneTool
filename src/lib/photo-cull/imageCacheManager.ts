/**
 * 相册整理图片缓存配置、NAS TLS 磁盘缓存淘汰与滑动窗口预取控制器（Expo SDK v58）。
 * - iOS 端幂等配置 expo-image（SDImageCache）磁盘与内存对象上限；
 * - 定期按修改时间淘汰 `nas-tls-cache` 中未受保护的旧文件；
 * - 统一调度已固定自签名 HTTPS、HTTP/公信 HTTPS 与本机相册三条预取管线，
 *   并在每次出队时复核窗口归属以取消过期请求。
 */
import { Directory, File, Paths } from 'expo-file-system';
import { Image } from 'expo-image';
import { Platform } from 'react-native';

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

const IOS_IMAGE_MAX_DISK_BYTES = 160 * 1024 * 1024;
const IOS_IMAGE_MAX_MEMORY_COUNT = 48;

const DEFAULT_TLS_CACHE_MAX_BYTES = 120 * 1024 * 1024;
const DEFAULT_TLS_CACHE_TARGET_BYTES = 96 * 1024 * 1024;
const DEFAULT_TLS_CACHE_MAX_FILES = 160;
const DEFAULT_PRUNE_INTERVAL_MS = 30_000;

let cullImageCachesConfigured = false;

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

export function configureCullImageCachesOnce(): void {
  if (cullImageCachesConfigured) return;
  if (Platform.OS !== 'ios') return;
  cullImageCachesConfigured = true;
  try {
    Image.configureCache({
      maxDiskSize: IOS_IMAGE_MAX_DISK_BYTES,
      maxMemoryCount: IOS_IMAGE_MAX_MEMORY_COUNT,
    });
  } catch {
    // 缓存上限配置失败不阻塞相册整理主流程
  }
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

export function pruneNasTlsDiskCache(
  options: PruneNasTlsDiskCacheOptions = {},
): PruneNasTlsDiskCacheResult {
  if (Platform.OS === 'web') {
    return { deletedFileUris: [], remainingBytes: 0, remainingFiles: 0 };
  }

  const maxBytes = Math.max(0, options.maxBytes ?? DEFAULT_TLS_CACHE_MAX_BYTES);
  const targetBytes = Math.min(
    maxBytes,
    Math.max(0, options.targetBytes ?? DEFAULT_TLS_CACHE_TARGET_BYTES),
  );
  const maxFiles = Math.max(0, Math.floor(options.maxFiles ?? DEFAULT_TLS_CACHE_MAX_FILES));
  const protectedSet = new Set<string>(options.protectedFileUris ?? []);

  try {
    const cacheDir = new Directory(Paths.cache, 'nas-tls-cache');
    if (!cacheDir.exists) {
      return { deletedFileUris: [], remainingBytes: 0, remainingFiles: 0 };
    }

    const entries = cacheDir.list();
    const files: { file: File; uri: string; size: number; mtime: number }[] = [];
    let totalBytes = 0;

    for (const entry of entries) {
      if (!(entry instanceof File)) continue;
      const size = readFileSizeBytes(entry);
      const mtime = readFileModificationTime(entry);
      files.push({ file: entry, uri: entry.uri, size, mtime });
      totalBytes += size;
    }

    let remainingBytes = totalBytes;
    let remainingFiles = files.length;

    if (remainingBytes <= maxBytes && remainingFiles <= maxFiles) {
      return { deletedFileUris: [], remainingBytes, remainingFiles };
    }

    const evictable = files
      .filter((item) => !protectedSet.has(item.uri))
      .sort((a, b) => a.mtime - b.mtime || a.uri.localeCompare(b.uri));

    const deletedFileUris: string[] = [];
    for (const item of evictable) {
      if (remainingBytes <= targetBytes && remainingFiles <= maxFiles) break;
      try {
        item.file.delete();
        deletedFileUris.push(item.uri);
        remainingBytes = Math.max(0, remainingBytes - item.size);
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
  let pruning = false;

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
      const ok = await Image.prefetch(existingLocalUri, task.cachePolicy);
      if (ok && taskEpoch === epoch) {
        prefetchedPolicyByKey.set(key, task.cachePolicy);
        stats.completedCount += 1;
      } else if (!ok) {
        stats.failedCount += 1;
      }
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
      const ok = await Image.prefetch(pinnedLocalUri, task.cachePolicy);
      if (ok && taskEpoch === epoch) {
        prefetchedPolicyByKey.set(key, task.cachePolicy);
        stats.completedCount += 1;
      } else if (!ok) {
        stats.failedCount += 1;
      }
      return;
    }

    // HTTP 或未固定指纹的公信 CA HTTPS（如 QuickConnect 中继域名）直接交给 expo-image 预取
    const ok = await Image.prefetch(targetUrl, task.cachePolicy);
    if (ok && taskEpoch === epoch) {
      prefetchedPolicyByKey.set(key, task.cachePolicy);
      stats.completedCount += 1;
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
    if (Platform.OS === 'web' || pruning || currentSource !== 'synology') return;
    const now = Date.now();
    if (stats.lastPruneAt > 0 && now - stats.lastPruneAt < pruneIntervalMs) {
      return;
    }

    pruning = true;
    stats.lastPruneAt = now;

    try {
      const keepIds = new Set<string>([...protectedAssetIds, ...pinnedAssetIds]);
      const protectedFileUris: string[] = [];
      for (const [key, uri] of Object.entries(latestResolvedMap)) {
        if (keepIds.has(stripVariantSuffix(key))) {
          protectedFileUris.push(uri);
        }
      }

      const result = pruneNasTlsDiskCache({
        ...options.cachePruneOptions,
        protectedFileUris,
      });

      if (result.deletedFileUris.length > 0) {
        const deletedSet = new Set<string>(result.deletedFileUris);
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
      }
    } finally {
      pruning = false;
    }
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
