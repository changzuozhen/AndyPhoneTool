/**
 * 全屏缩略图进度定位与稀疏分段跳转纯函数模型（无 RN / Expo 运行时依赖，供 App 与 node --test 共用）。
 */
import type {
  CullAsset,
  CullDecision,
  CullResumeBookmark,
  PendingMutation,
} from './types';

export type ProgressGridFilterId = 'all' | 'unreviewed' | 'reviewed' | 'burst_or_group';

export interface ProgressGridCellItem {
  asset: CullAsset;
  deckIndex: number;
  globalNumber: number;
  isCurrent: boolean;
  decision?: CullDecision;
  effectiveStarRating: number;
  isPendingSync: boolean;
  isCloudSynced: boolean;
  isGroupOrBurst: boolean;
  groupBadgeText?: string;
}

export interface ProgressGridRow {
  rowIndex: number;
  key: string;
  cells: ProgressGridCellItem[];
}

export interface ProgressQuickJumpSegment {
  id: string;
  label: string;
  targetGlobalNumber: number;
  targetRawOffset: number;
  inLoadedWindow: boolean;
  targetDeckIndex?: number;
}

export function estimateBookmarkRawAnchorOffset(
  bookmark: Pick<
    CullResumeBookmark,
    'currentIndex' | 'totalAtSave' | 'loadedOffset' | 'windowStartOffset' | 'rawAnchorOffset'
  >,
): number {
  if (
    typeof bookmark.rawAnchorOffset === 'number' &&
    Number.isFinite(bookmark.rawAnchorOffset) &&
    bookmark.rawAnchorOffset >= 0
  ) {
    return Math.floor(bookmark.rawAnchorOffset);
  }
  const windowStart = Math.max(0, Math.floor(bookmark.windowStartOffset ?? 0));
  if (windowStart > 0) {
    return windowStart + Math.max(0, Math.floor(bookmark.currentIndex || 0));
  }
  if (bookmark.loadedOffset > 0 && bookmark.totalAtSave > 0) {
    return Math.floor(
      (Math.max(0, bookmark.currentIndex || 0) / bookmark.totalAtSave) * bookmark.loadedOffset,
    );
  }
  return Math.max(0, Math.floor(bookmark.currentIndex || 0));
}

export function computeDirectSeekWindowOffset(params: {
  targetRawOffset: number;
  pageSize: number;
  thresholdOffset?: number;
}): { shouldSparseSeek: boolean; startOffset: number; pagesToFetch: number } {
  const pageSize = Math.max(1, Math.floor(params.pageSize));
  const threshold = params.thresholdOffset ?? pageSize * 2;
  const target = Math.max(0, Math.floor(params.targetRawOffset));

  if (target < threshold) {
    return { shouldSparseSeek: false, startOffset: 0, pagesToFetch: 1 };
  }
  const startOffset = Math.max(
    0,
    Math.floor((target - Math.floor(pageSize / 2)) / pageSize) * pageSize,
  );
  return { shouldSparseSeek: true, startOffset, pagesToFetch: 2 };
}

export function formatDeckProgressDisplay(params: {
  currentIndex: number;
  deckCount: number;
  windowStartOffset: number;
  hasMoreAssets: boolean;
  knownTotalCount?: number | null;
  annotatedCount?: number;
}): {
  chipLabel: string;
  detailLabel: string;
  progressRatio: number;
  currentGlobalNumber: number;
} {
  const deckCount = Math.max(0, Math.floor(params.deckCount || 0));
  const windowStartOffset = Math.max(0, Math.floor(params.windowStartOffset || 0));
  const currentIndex = Math.max(0, Math.floor(params.currentIndex || 0));
  const knownTotalCount =
    typeof params.knownTotalCount === 'number' &&
    Number.isFinite(params.knownTotalCount) &&
    params.knownTotalCount > 0
      ? Math.floor(params.knownTotalCount)
      : null;
  const annotatedSuffix =
    typeof params.annotatedCount === 'number' &&
    Number.isFinite(params.annotatedCount) &&
    params.annotatedCount > 0 &&
    deckCount > 0
      ? ` · 已标注 ${Math.floor(params.annotatedCount)} 张`
      : '';

  if (windowStartOffset > 0) {
    const currentGlobalNumber =
      windowStartOffset + (deckCount > 0 ? Math.min(currentIndex + 1, deckCount) : 1);
    const chipLabel =
      knownTotalCount && knownTotalCount >= currentGlobalNumber
        ? `#${currentGlobalNumber}/${knownTotalCount}`
        : `#${currentGlobalNumber}${params.hasMoreAssets ? '+' : ''}`;
    const totalSuffix = knownTotalCount
      ? ` / 总计约 ${knownTotalCount}`
      : params.hasMoreAssets
        ? '+'
        : '';
    const detailLabel = `第 ${currentGlobalNumber} 张（当前分段自 #${windowStartOffset + 1} 起，共 ${deckCount} 张${totalSuffix}）${annotatedSuffix}`;
    const denom = knownTotalCount || windowStartOffset + Math.max(deckCount, 1);
    const progressRatio = Math.min(1, Math.max(0, currentGlobalNumber / Math.max(1, denom)));
    return {
      chipLabel,
      detailLabel,
      progressRatio,
      currentGlobalNumber,
    };
  }

  const currentGlobalNumber = deckCount > 0 ? Math.min(currentIndex + 1, deckCount) : 0;
  const chipLabel =
    deckCount > 0
      ? `${currentGlobalNumber}/${deckCount}${params.hasMoreAssets ? '+' : ''}`
      : '0/0';
  const detailSuffix =
    knownTotalCount && knownTotalCount > deckCount
      ? `（全库约 ${knownTotalCount}）`
      : params.hasMoreAssets
        ? '+'
        : '';
  const detailLabel =
    deckCount > 0
      ? `第 ${currentGlobalNumber} / ${deckCount}${detailSuffix} 张${annotatedSuffix}`
      : '暂无可审照片';
  const denom =
    deckCount > 0
      ? knownTotalCount && knownTotalCount > deckCount
        ? knownTotalCount
        : deckCount
      : 1;
  const progressRatio =
    deckCount > 0 ? Math.min(1, Math.max(0, currentGlobalNumber / Math.max(1, denom))) : 0;
  return {
    chipLabel,
    detailLabel,
    progressRatio,
    currentGlobalNumber,
  };
}

export function buildProgressGridItemsAndRows(params: {
  assets: readonly CullAsset[];
  currentIndex: number;
  windowStartOffset: number;
  reviewedIds: Record<string, CullDecision>;
  pendingMutations: Record<string, PendingMutation>;
  filter: ProgressGridFilterId;
  numColumns?: number;
}): {
  items: ProgressGridCellItem[];
  rows: ProgressGridRow[];
  counts: Record<ProgressGridFilterId, number>;
  activeRowIndex: number;
} {
  const safeWindowStart = Math.max(0, Math.floor(params.windowStartOffset || 0));
  const safeCurrentIndex = Math.max(0, Math.floor(params.currentIndex || 0));
  const cols = Math.max(1, Math.floor(params.numColumns ?? 4));

  const counts: Record<ProgressGridFilterId, number> = {
    all: params.assets.length,
    unreviewed: 0,
    reviewed: 0,
    burst_or_group: 0,
  };

  const items: ProgressGridCellItem[] = [];

  for (let deckIndex = 0; deckIndex < params.assets.length; deckIndex += 1) {
    const asset = params.assets[deckIndex];
    const decision = params.reviewedIds[asset.id];
    const pending = params.pendingMutations[asset.id];
    const serverRating = asset.rating ?? 0;
    const effectiveStarRating = pending?.starRating ?? serverRating;
    const isPendingSync = Boolean(pending);
    const isCloudSynced = !pending && serverRating > 0;
    const burstTotal = asset.burstTotal ?? 0;
    const groupFileCount = asset.synologyFiles?.length ?? 0;
    const isGroupOrBurst = burstTotal > 1 || groupFileCount > 1;
    const groupBadgeText =
      burstTotal > 1
        ? `连拍${burstTotal}`
        : groupFileCount > 1
          ? `同组${groupFileCount}`
          : undefined;

    const isUnreviewed = !decision && serverRating <= 0 && !pending;
    const isReviewed = Boolean(decision) || serverRating > 0 || isPendingSync;

    if (isUnreviewed) counts.unreviewed += 1;
    if (isReviewed) counts.reviewed += 1;
    if (isGroupOrBurst) counts.burst_or_group += 1;

    const matchesFilter =
      params.filter === 'all' ||
      (params.filter === 'unreviewed' && isUnreviewed) ||
      (params.filter === 'reviewed' && isReviewed) ||
      (params.filter === 'burst_or_group' && isGroupOrBurst);

    if (!matchesFilter) continue;

    items.push({
      asset,
      deckIndex,
      globalNumber: safeWindowStart + deckIndex + 1,
      isCurrent: deckIndex === safeCurrentIndex,
      decision,
      effectiveStarRating,
      isPendingSync,
      isCloudSynced,
      isGroupOrBurst,
      groupBadgeText,
    });
  }

  const rows: ProgressGridRow[] = [];
  let activeRowIndex = -1;
  let closestRowIndex = 0;
  let minDistance = Number.POSITIVE_INFINITY;

  for (let i = 0; i < items.length; i += cols) {
    const rowIndex = rows.length;
    const cells = items.slice(i, i + cols);
    for (const cell of cells) {
      if (cell.isCurrent) {
        activeRowIndex = rowIndex;
      }
      const dist = Math.abs(cell.deckIndex - safeCurrentIndex);
      if (dist < minDistance) {
        minDistance = dist;
        closestRowIndex = rowIndex;
      }
    }
    rows.push({
      rowIndex,
      key: `row-${rowIndex}-${cells[0]?.asset.id ?? 'empty'}`,
      cells,
    });
  }

  return {
    items,
    rows,
    counts,
    activeRowIndex: activeRowIndex >= 0 ? activeRowIndex : rows.length > 0 ? closestRowIndex : 0,
  };
}

export function buildProgressQuickJumpSegments(params: {
  deckCount: number;
  windowStartOffset: number;
  nextPageOffset: number;
  hasMoreAssets: boolean;
  knownTotalCount?: number | null;
}): ProgressQuickJumpSegment[] {
  const safeWindowStart = Math.max(0, Math.floor(params.windowStartOffset || 0));
  const safeDeckCount = Math.max(0, Math.floor(params.deckCount || 0));
  const safeNextOffset = Math.max(0, Math.floor(params.nextPageOffset || 0));
  const safeKnownTotal =
    typeof params.knownTotalCount === 'number' &&
    Number.isFinite(params.knownTotalCount) &&
    params.knownTotalCount > 0
      ? Math.floor(params.knownTotalCount)
      : 0;
  const windowEnd = safeWindowStart + safeDeckCount;
  const effectiveTotal = Math.max(windowEnd, safeNextOffset, safeKnownTotal);

  const makeSegment = (
    id: string,
    label: string,
    targetGlobalNumber: number,
  ): ProgressQuickJumpSegment => {
    const clampedGlobal = Math.max(1, Math.floor(targetGlobalNumber));
    const targetRawOffset = Math.max(0, clampedGlobal - 1);
    const inLoadedWindow =
      safeDeckCount > 0 && targetRawOffset >= safeWindowStart && targetRawOffset < windowEnd;
    return {
      id,
      label,
      targetGlobalNumber: clampedGlobal,
      targetRawOffset,
      inLoadedWindow,
      ...(inLoadedWindow ? { targetDeckIndex: targetRawOffset - safeWindowStart } : {}),
    };
  };

  const segments: ProgressQuickJumpSegment[] = [makeSegment('start', '首张 #1', 1)];

  if (effectiveTotal >= 40) {
    for (const pct of [20, 40, 60, 80]) {
      const target = Math.max(1, Math.min(effectiveTotal, Math.round((effectiveTotal * pct) / 100)));
      segments.push(makeSegment(`pct_${pct}`, `${pct}%`, target));
    }
    segments.push(makeSegment('end', '末尾', effectiveTotal));
  }

  return segments;
}

export function resolveTargetJumpRequest(params: {
  requestedOneBasedNumber: number;
  deckCount: number;
  windowStartOffset: number;
  nextPageOffset: number;
  knownTotalCount?: number | null;
}): { mode: 'in_window'; deckIndex: number } | { mode: 'sparse_seek'; targetRawOffset: number } {
  const safeWindowStart = Math.max(0, Math.floor(params.windowStartOffset || 0));
  const safeDeckCount = Math.max(0, Math.floor(params.deckCount || 0));
  let clampedOneBased = Number.isFinite(params.requestedOneBasedNumber)
    ? Math.max(1, Math.floor(params.requestedOneBasedNumber))
    : 1;

  if (
    typeof params.knownTotalCount === 'number' &&
    Number.isFinite(params.knownTotalCount) &&
    params.knownTotalCount > 0
  ) {
    clampedOneBased = Math.min(clampedOneBased, Math.floor(params.knownTotalCount));
  }

  const targetZeroBased = clampedOneBased - 1;
  if (
    safeDeckCount > 0 &&
    targetZeroBased >= safeWindowStart &&
    targetZeroBased < safeWindowStart + safeDeckCount
  ) {
    return { mode: 'in_window', deckIndex: targetZeroBased - safeWindowStart };
  }
  return { mode: 'sparse_seek', targetRawOffset: targetZeroBased };
}
