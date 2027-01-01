/**
 * 相册整理滑动窗口预取规划器（纯函数，无 RN/Expo 运行时依赖，供 App 与 node --test 共用）。
 * - 依据网络画像（lan / relay / local）与当前翻页方向计算分级预取窗口：
 *   - hot_memory：主预览图（memory-disk）
 *   - thumb_strip：缩略条与复查小图（disk）
 *   - warm_disk：前瞻远端预览图（disk）
 * - 自动按 `${assetId}:${variant}` 去重并保留最高优先级（最小 priority 数值）；
 * - 结合保护窗口与 pinnedAssetIds 输出可回收的解析缓存键与翻页信号。
 */

export type CullStepDirection = 'forward' | 'backward';
export type PrefetchNetworkProfile = 'lan' | 'relay' | 'local';
export type PrefetchTier = 'hot_memory' | 'warm_disk' | 'thumb_strip';

export interface PlannedPrefetchTask {
  assetId: string;
  index: number;
  variant: 'preview' | 'thumb';
  tier: PrefetchTier;
  cachePolicy: 'memory-disk' | 'disk';
  priority: number;
}

export interface SlidingWindowPlan {
  direction: CullStepDirection;
  profile: PrefetchNetworkProfile;
  concurrency: number;
  tasks: PlannedPrefetchTask[];
  protectedAssetIds: string[];
  evictableResolvedKeys: string[];
  shouldLoadNextPage: boolean;
}

export interface SlidingWindowPlanParams {
  assetIds: readonly string[];
  currentIndex: number;
  direction: CullStepDirection;
  profile: PrefetchNetworkProfile;
  existingResolvedKeys?: readonly string[];
  pinnedAssetIds?: readonly string[];
  maxRetainedResolvedKeys?: number;
  hasMoreAssets?: boolean;
  loadingMore?: boolean;
  paginationThreshold?: number;
}

interface OffsetRange {
  min: number;
  max: number;
}

interface ProfileWindowSpec {
  concurrency: number;
  hot: OffsetRange;
  warm: OffsetRange | null;
  thumb: OffsetRange | null;
  protected: OffsetRange;
}

const DEFAULT_MAX_RETAINED_RESOLVED_KEYS = 72;
const DEFAULT_PAGINATION_THRESHOLD = 12;

const FORWARD_WINDOW_SPECS: Record<PrefetchNetworkProfile, ProfileWindowSpec> = {
  lan: {
    concurrency: 4,
    hot: { min: -1, max: 3 },
    warm: { min: 4, max: 8 },
    thumb: { min: -5, max: 10 },
    protected: { min: -8, max: 16 },
  },
  relay: {
    concurrency: 2,
    hot: { min: -1, max: 2 },
    warm: { min: 3, max: 4 },
    thumb: { min: -3, max: 5 },
    protected: { min: -5, max: 8 },
  },
  local: {
    concurrency: 3,
    hot: { min: -1, max: 3 },
    warm: null,
    thumb: null,
    protected: { min: -6, max: 10 },
  },
};

function mirrorRange(range: OffsetRange): OffsetRange {
  return { min: -range.max, max: -range.min };
}

function resolveWindowSpec(
  profile: PrefetchNetworkProfile,
  direction: CullStepDirection,
): ProfileWindowSpec {
  const forward = FORWARD_WINDOW_SPECS[profile];
  if (direction === 'forward') return forward;
  return {
    concurrency: forward.concurrency,
    hot: mirrorRange(forward.hot),
    warm: forward.warm ? mirrorRange(forward.warm) : null,
    thumb: forward.thumb ? mirrorRange(forward.thumb) : null,
    protected: mirrorRange(forward.protected),
  };
}

function stripVariantSuffix(resolvedKey: string): string {
  return resolvedKey.replace(/:(preview|thumb)$/, '');
}

function computePriority(
  offset: number,
  direction: CullStepDirection,
  tier: PrefetchTier,
): number {
  const absDist = Math.abs(offset);
  const dirSign = direction === 'forward' ? 1 : -1;
  const sameDirection = offset === 0 || Math.sign(offset) === dirSign;
  const dirTieBreak = sameDirection ? 0 : 1;

  if (tier === 'hot_memory') {
    if (offset === 0) return 0;
    if (offset === dirSign) return 1;
    if (offset === -dirSign) return 2;
    return 10 + absDist * 2 + dirTieBreak;
  }

  if (tier === 'thumb_strip') {
    if (absDist <= 4) {
      return 50 + absDist * 2 + dirTieBreak;
    }
    return 100 + absDist * 2 + dirTieBreak;
  }

  // warm_disk
  return 500 + absDist * 2 + dirTieBreak;
}

export function inferStepDirection(
  prevIndex: number,
  currentIndex: number,
  prevDirection?: CullStepDirection,
): CullStepDirection {
  const fallback: CullStepDirection = prevDirection ?? 'forward';
  if (!Number.isFinite(prevIndex) || !Number.isFinite(currentIndex)) {
    return fallback;
  }
  if (currentIndex > prevIndex) return 'forward';
  if (currentIndex < prevIndex) return 'backward';
  return fallback;
}

export function planSlidingWindowPrefetch(
  params: SlidingWindowPlanParams,
): SlidingWindowPlan {
  const {
    assetIds,
    currentIndex,
    direction,
    profile,
    existingResolvedKeys = [],
    pinnedAssetIds = [],
    maxRetainedResolvedKeys = DEFAULT_MAX_RETAINED_RESOLVED_KEYS,
    hasMoreAssets = false,
    loadingMore = false,
    paginationThreshold = DEFAULT_PAGINATION_THRESHOLD,
  } = params;

  const spec = resolveWindowSpec(profile, direction);
  const total = assetIds.length;
  const maxRetained = Math.max(0, Math.floor(maxRetainedResolvedKeys));
  const threshold = Math.max(1, Math.floor(paginationThreshold));

  const pinnedSet = new Set<string>(pinnedAssetIds);
  const protectedAssetIds: string[] = [];
  const protectedSet = new Set<string>();
  const taskByKey = new Map<string, PlannedPrefetchTask>();

  const registerTask = (
    offset: number,
    index: number,
    variant: 'preview' | 'thumb',
    tier: PrefetchTier,
    cachePolicy: 'memory-disk' | 'disk',
  ): void => {
    if (index < 0 || index >= total) return;
    const assetId = assetIds[index];
    if (!assetId) return;
    const dedupeKey = `${assetId}:${variant}`;
    const priority = computePriority(offset, direction, tier);
    const existing = taskByKey.get(dedupeKey);
    if (!existing || priority < existing.priority) {
      taskByKey.set(dedupeKey, {
        assetId,
        index,
        variant,
        tier,
        cachePolicy,
        priority,
      });
    }
  };

  let safeIndex = 0;
  if (total > 0) {
    const rawIndex = Number.isFinite(currentIndex) ? Math.floor(currentIndex) : 0;
    safeIndex = Math.min(Math.max(0, rawIndex), total - 1);

    for (let offset = spec.protected.min; offset <= spec.protected.max; offset += 1) {
      const idx = safeIndex + offset;
      if (idx < 0 || idx >= total) continue;
      const assetId = assetIds[idx];
      if (!assetId || protectedSet.has(assetId)) continue;
      protectedSet.add(assetId);
      protectedAssetIds.push(assetId);
    }

    for (let offset = spec.hot.min; offset <= spec.hot.max; offset += 1) {
      registerTask(offset, safeIndex + offset, 'preview', 'hot_memory', 'memory-disk');
    }

    if (spec.thumb) {
      for (let offset = spec.thumb.min; offset <= spec.thumb.max; offset += 1) {
        registerTask(offset, safeIndex + offset, 'thumb', 'thumb_strip', 'disk');
      }
    }

    if (spec.warm) {
      for (let offset = spec.warm.min; offset <= spec.warm.max; offset += 1) {
        registerTask(offset, safeIndex + offset, 'preview', 'warm_disk', 'disk');
      }
    }
  }

  const tasks = [...taskByKey.values()].sort(
    (a, b) => a.priority - b.priority || a.index - b.index,
  );

  const evictableResolvedKeys: string[] = [];
  if (existingResolvedKeys.length > maxRetained) {
    const surplus = existingResolvedKeys.length - maxRetained;
    const seenKeys = new Set<string>();
    for (const key of existingResolvedKeys) {
      if (evictableResolvedKeys.length >= surplus) break;
      if (!key || seenKeys.has(key)) continue;
      seenKeys.add(key);
      const assetId = stripVariantSuffix(key);
      if (protectedSet.has(assetId) || pinnedSet.has(assetId)) continue;
      evictableResolvedKeys.push(key);
    }
  }

  const shouldLoadNextPage =
    Boolean(hasMoreAssets) &&
    !loadingMore &&
    total > 0 &&
    total - 1 - safeIndex <= threshold;

  return {
    direction,
    profile,
    concurrency: spec.concurrency,
    tasks,
    protectedAssetIds,
    evictableResolvedKeys,
    shouldLoadNextPage,
  };
}
