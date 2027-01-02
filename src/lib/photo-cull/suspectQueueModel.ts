/**
 * 智能初筛疑点队列与范围纯函数模型（零 React / RN / Expo 运行时依赖，供 App 与 node --test 共用）。
 * 覆盖：
 * 1) 4 档扫描范围解析与文案摘要（window / forward_200 / forward_500 / album_all）；
 * 2) 互斥四态（pending / rejected / dismissed / kept）与统一拍摄时间升序排序；
 * 3) 对比复核台双向与决策后导航（队尾不静默回卷 1/N）；
 * 4) 连拍组安全批量计划（保护高星/已保留/已排除/已淘汰照片）。
 */
import {
  resolveCurrentAssetMark,
  // @ts-ignore TS5097 (node --test ESM requires .ts specifier while tsconfig omits allowImportingTsExtensions)
} from './cullEngine.ts';
import type { QualityAssessment } from './qualityScoring';
import type { CullAsset, CullDecision, PendingMutation } from './types';

export type QualityScanRangeMode =
  | 'window'
  | 'forward_200'
  | 'forward_500'
  | 'album_all';

export interface QualityScanScopeSummary {
  rangeMode: QualityScanRangeMode;
  windowStartOffset: number;
  windowCount: number;
  currentGlobalOffset: number;
  albumTotalCount: number | null;
  activeRangeLabel: string;
  shortRangeLabel: string;
  hasExtendedOptions: boolean;
}

export interface ScanTargetWindowResolution {
  startOffset: number;
  targetCount: number;
  isExtendedFetch: boolean;
  plannedRangeLabel: string;
}

export type SuspectResolutionStatus =
  | 'pending'
  | 'rejected'
  | 'dismissed'
  | 'kept';

export type SuspectTriageStatusFilter = 'pending' | 'handled' | 'all';

export interface NormalizedSuspectEntry {
  asset: CullAsset;
  assessment: QualityAssessment;
  status: SuspectResolutionStatus;
  globalNumber: number | null;
  captureTimeLabel: string;
  positionLabel: string;
  statusLabel: string | null;
}

export interface SuspectStepNavigationResult {
  nextAssetId: string | null;
  boundary: 'none' | 'at_start' | 'at_end' | 'all_resolved';
  wrappedToRemainingPending: boolean;
}

export interface SafeBurstKeepBestPlan {
  keepAssetId: string;
  shouldWriteKeepMark: boolean;
  rejectAssetIds: string[];
  protectedCount: number;
}

function sanitizeNonNegativeInt(value: number | null | undefined, fallback = 0): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.floor(value));
}

function sanitizeNullableTotal(value: number | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.max(0, Math.floor(value));
}

function formatCount(n: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(n) ? n : 0));
  return String(safe).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function formatRangeBounds(startOffset: number, count: number): {
  startGlobal: number;
  endGlobal: number;
} {
  const startGlobal = startOffset + 1;
  const endGlobal = startOffset + Math.max(1, count);
  return { startGlobal, endGlobal };
}

function formatCaptureTimeParts(createdAt: number): {
  fullLabel: string;
  shortLabel: string;
} {
  if (typeof createdAt !== 'number' || !Number.isFinite(createdAt) || createdAt < 0) {
    return { fullLabel: '--', shortLabel: '--' };
  }
  const date = new Date(createdAt);
  if (Number.isNaN(date.getTime())) {
    return { fullLabel: '--', shortLabel: '--' };
  }
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  const seconds = String(date.getSeconds()).padStart(2, '0');
  const shortLabel = `${month}-${day} ${hours}:${minutes}`;
  return {
    fullLabel: `${shortLabel}:${seconds}`,
    shortLabel,
  };
}

export function resolveScanTargetWindow(params: {
  rangeMode: QualityScanRangeMode;
  windowStartOffset: number;
  windowCount: number;
  deckCurrentIndex: number;
  albumTotalCount: number | null;
}): ScanTargetWindowResolution {
  const windowStartOffset = sanitizeNonNegativeInt(params.windowStartOffset);
  const windowCount = sanitizeNonNegativeInt(params.windowCount);
  const deckCurrentIndex = sanitizeNonNegativeInt(params.deckCurrentIndex);
  const albumTotalCount = sanitizeNullableTotal(params.albumTotalCount);

  let startOffset: number;
  let targetCount: number;
  let isExtendedFetch: boolean;

  switch (params.rangeMode) {
    case 'forward_200': {
      startOffset = windowStartOffset + deckCurrentIndex;
      targetCount =
        albumTotalCount !== null
          ? Math.max(0, Math.min(200, albumTotalCount - startOffset))
          : 200;
      isExtendedFetch = true;
      break;
    }
    case 'forward_500': {
      startOffset = windowStartOffset + deckCurrentIndex;
      targetCount =
        albumTotalCount !== null
          ? Math.max(0, Math.min(500, albumTotalCount - startOffset))
          : 500;
      isExtendedFetch = true;
      break;
    }
    case 'album_all': {
      startOffset = 0;
      targetCount =
        albumTotalCount !== null ? Math.max(windowCount, albumTotalCount) : windowCount;
      isExtendedFetch =
        (albumTotalCount !== null && albumTotalCount > windowCount) ||
        windowStartOffset > 0;
      break;
    }
    case 'window':
    default: {
      startOffset = windowStartOffset;
      targetCount = windowCount;
      isExtendedFetch = false;
      break;
    }
  }

  let plannedRangeLabel: string;
  if (targetCount <= 0) {
    plannedRangeLabel =
      albumTotalCount !== null
        ? `当前范围 0 张（共 ${formatCount(albumTotalCount)} 张）`
        : '当前范围 0 张';
  } else {
    const { startGlobal, endGlobal } = formatRangeBounds(startOffset, targetCount);
    if (params.rangeMode === 'window') {
      plannedRangeLabel =
        albumTotalCount !== null
          ? `当前滑窗 #${startGlobal}–#${endGlobal}（${formatCount(targetCount)} / 共 ${formatCount(albumTotalCount)} 张）`
          : `当前滑窗 #${startGlobal}–#${endGlobal}（共 ${formatCount(targetCount)} 张）`;
    } else if (params.rangeMode === 'album_all') {
      plannedRangeLabel =
        albumTotalCount !== null
          ? `全相册 #1–#${endGlobal}（共 ${formatCount(targetCount)} 张）`
          : `全相册（共 ${formatCount(targetCount)} 张）`;
    } else {
      plannedRangeLabel =
        albumTotalCount !== null
          ? `往后扫 #${startGlobal}–#${endGlobal}（${formatCount(targetCount)} / 共 ${formatCount(albumTotalCount)} 张）`
          : `往后扫 #${startGlobal}–#${endGlobal}（共 ${formatCount(targetCount)} 张）`;
    }
  }

  return {
    startOffset,
    targetCount,
    isExtendedFetch,
    plannedRangeLabel,
  };
}

export function buildQualityScanScopeSummary(params: {
  rangeMode: QualityScanRangeMode;
  windowStartOffset: number;
  windowCount: number;
  deckCurrentIndex: number;
  albumTotalCount: number | null;
  scannedRange?: {
    startGlobalNumber: number;
    endGlobalNumber: number;
    count: number;
  } | null;
}): QualityScanScopeSummary {
  const windowStartOffset = sanitizeNonNegativeInt(params.windowStartOffset);
  const windowCount = sanitizeNonNegativeInt(params.windowCount);
  const deckCurrentIndex = sanitizeNonNegativeInt(params.deckCurrentIndex);
  const albumTotalCount = sanitizeNullableTotal(params.albumTotalCount);
  const currentGlobalOffset = windowStartOffset + deckCurrentIndex;
  const hasExtendedOptions =
    (albumTotalCount !== null && albumTotalCount > windowCount) || windowStartOffset > 0;

  const scannedRange = params.scannedRange;
  if (scannedRange && sanitizeNonNegativeInt(scannedRange.count) > 0) {
    const count = sanitizeNonNegativeInt(scannedRange.count);
    const startNum = Math.max(1, sanitizeNonNegativeInt(scannedRange.startGlobalNumber, 1));
    const endNum = Math.max(startNum, sanitizeNonNegativeInt(scannedRange.endGlobalNumber, startNum));
    const activeRangeLabel =
      albumTotalCount !== null
        ? `已扫 #${startNum}–#${endNum}（${formatCount(count)} / 共 ${formatCount(albumTotalCount)} 张）`
        : `已扫 #${startNum}–#${endNum}（共 ${formatCount(count)} 张）`;
    const shortRangeLabel =
      albumTotalCount !== null
        ? `#${startNum}–#${endNum} / ${formatCount(albumTotalCount)}`
        : `共 ${formatCount(count)} 张`;

    return {
      rangeMode: params.rangeMode,
      windowStartOffset,
      windowCount,
      currentGlobalOffset,
      albumTotalCount,
      activeRangeLabel,
      shortRangeLabel,
      hasExtendedOptions,
    };
  }

  const target = resolveScanTargetWindow({
    rangeMode: params.rangeMode,
    windowStartOffset,
    windowCount,
    deckCurrentIndex,
    albumTotalCount,
  });

  let shortRangeLabel: string;
  if (target.targetCount <= 0) {
    shortRangeLabel =
      albumTotalCount !== null ? `0 / ${formatCount(albumTotalCount)}` : '共 0 张';
  } else if (albumTotalCount !== null) {
    const { startGlobal, endGlobal } = formatRangeBounds(target.startOffset, target.targetCount);
    shortRangeLabel = `#${startGlobal}–#${endGlobal} / ${formatCount(albumTotalCount)}`;
  } else if (params.rangeMode === 'window' || params.rangeMode === 'album_all') {
    shortRangeLabel = `共 ${formatCount(target.targetCount)} 张`;
  } else {
    const { startGlobal, endGlobal } = formatRangeBounds(target.startOffset, target.targetCount);
    shortRangeLabel = `#${startGlobal}–#${endGlobal} / ${formatCount(target.targetCount)}`;
  }

  return {
    rangeMode: params.rangeMode,
    windowStartOffset,
    windowCount,
    currentGlobalOffset,
    albumTotalCount,
    activeRangeLabel: target.plannedRangeLabel,
    shortRangeLabel,
    hasExtendedOptions,
  };
}

export function classifySuspectResolution(params: {
  isNasMode: boolean;
  isFalsePositive: boolean;
  isRejected: boolean;
  decision: CullDecision | null;
  starRating: number | null;
}): { status: SuspectResolutionStatus; statusLabel: string | null } {
  const { isNasMode, isFalsePositive, isRejected, decision, starRating } = params;

  if (isRejected) {
    return {
      status: 'rejected',
      statusLabel: isNasMode ? '1★ 淘汰' : '待删',
    };
  }

  if (isFalsePositive) {
    return {
      status: 'dismissed',
      statusLabel: '已排除',
    };
  }

  const hasNasKeptStar = isNasMode && typeof starRating === 'number' && starRating >= 2;
  if (decision === 'keep' || decision === 'favorite' || hasNasKeptStar) {
    return {
      status: 'kept',
      statusLabel: hasNasKeptStar ? `${starRating}★ 保留` : '已留',
    };
  }

  return {
    status: 'pending',
    statusLabel: null,
  };
}

export function sortAssetsForUnifiedTimeline(
  assets: readonly CullAsset[],
  globalNumberById?: Readonly<Record<string, number>>,
): CullAsset[] {
  return [...assets].sort((a, b) => {
    const aTs = Number.isFinite(a.createdAt) ? a.createdAt : 0;
    const bTs = Number.isFinite(b.createdAt) ? b.createdAt : 0;
    if (aTs !== bTs) return aTs - bTs;

    if (globalNumberById) {
      const aNumRaw = globalNumberById[a.id];
      const bNumRaw = globalNumberById[b.id];
      const aNum =
        typeof aNumRaw === 'number' && Number.isFinite(aNumRaw)
          ? aNumRaw
          : Number.POSITIVE_INFINITY;
      const bNum =
        typeof bNumRaw === 'number' && Number.isFinite(bNumRaw)
          ? bNumRaw
          : Number.POSITIVE_INFINITY;
      if (aNum !== bNum) return aNum - bNum;
    }

    return a.id.localeCompare(b.id);
  });
}

export function buildNormalizedSuspectEntries(params: {
  assets: readonly CullAsset[];
  assessmentsById: Readonly<Record<string, QualityAssessment>>;
  isNasMode: boolean;
  falsePositiveIds: ReadonlySet<string>;
  pendingMutations: Readonly<Record<string, PendingMutation>>;
  reviewedIds: Readonly<Record<string, CullDecision>>;
  globalNumberById?: Readonly<Record<string, number>>;
}): NormalizedSuspectEntry[] {
  const {
    assets,
    assessmentsById,
    isNasMode,
    falsePositiveIds,
    pendingMutations,
    reviewedIds,
    globalNumberById,
  } = params;

  const suspectAssets: CullAsset[] = [];
  for (const asset of assets) {
    const assessment = assessmentsById[asset.id];
    if (!assessment || assessment.reasons.length === 0 || !assessment.confidence) {
      continue;
    }
    suspectAssets.push(asset);
  }

  // 严禁按高/中置信拆成两段拼接，保持单一统一拍摄时间升序
  const sortedAssets = sortAssetsForUnifiedTimeline(suspectAssets, globalNumberById);

  return sortedAssets.map((asset) => {
    const assessment = assessmentsById[asset.id];
    const mark = resolveCurrentAssetMark({
      asset,
      pending: pendingMutations[asset.id] ?? null,
      reviewedDecision: reviewedIds[asset.id],
    });
    const { status, statusLabel } = classifySuspectResolution({
      isNasMode,
      isFalsePositive: falsePositiveIds.has(asset.id),
      isRejected: mark.isRejected,
      decision: mark.decision,
      starRating: mark.starRating,
    });

    const rawGlobal = globalNumberById?.[asset.id];
    const globalNumber =
      typeof rawGlobal === 'number' && Number.isFinite(rawGlobal) && rawGlobal > 0
        ? Math.floor(rawGlobal)
        : null;

    const { fullLabel, shortLabel } = formatCaptureTimeParts(asset.createdAt);
    const positionLabel =
      globalNumber !== null
        ? shortLabel !== '--'
          ? `#${globalNumber} · ${shortLabel}`
          : `#${globalNumber}`
        : fullLabel;

    return {
      asset,
      assessment,
      status,
      globalNumber,
      captureTimeLabel: fullLabel,
      positionLabel,
      statusLabel,
    };
  });
}

export function resolveSuspectStepNavigation(params: {
  orderedSuspectIds: readonly string[];
  currentSuspectId: string | null;
  mode: 'prev' | 'next' | 'after_decision';
  pendingIdSet: ReadonlySet<string>;
}): SuspectStepNavigationResult {
  const { orderedSuspectIds, currentSuspectId, mode, pendingIdSet } = params;
  const len = orderedSuspectIds.length;

  if (len === 0) {
    return {
      nextAssetId: null,
      boundary:
        mode === 'prev' ? 'at_start' : mode === 'next' ? 'at_end' : 'all_resolved',
      wrappedToRemainingPending: false,
    };
  }

  const idx = currentSuspectId !== null ? orderedSuspectIds.indexOf(currentSuspectId) : -1;

  if (mode === 'prev') {
    if (idx > 0) {
      return {
        nextAssetId: orderedSuspectIds[idx - 1],
        boundary: 'none',
        wrappedToRemainingPending: false,
      };
    }
    return {
      nextAssetId: null,
      boundary: 'at_start',
      wrappedToRemainingPending: false,
    };
  }

  if (mode === 'next') {
    if (idx < 0) {
      return {
        nextAssetId: orderedSuspectIds[0],
        boundary: 'none',
        wrappedToRemainingPending: false,
      };
    }
    if (idx + 1 < len) {
      return {
        nextAssetId: orderedSuspectIds[idx + 1],
        boundary: 'none',
        wrappedToRemainingPending: false,
      };
    }
    // 已到最后一张（idx === len - 1），绝不静默回卷 orderedSuspectIds[0]
    for (let i = 0; i < idx; i += 1) {
      const candidateId = orderedSuspectIds[i];
      if (pendingIdSet.has(candidateId)) {
        return {
          nextAssetId: candidateId,
          boundary: 'none',
          wrappedToRemainingPending: true,
        };
      }
    }
    return {
      nextAssetId: null,
      boundary: 'all_resolved',
      wrappedToRemainingPending: false,
    };
  }

  // mode === 'after_decision'
  if (idx < 0) {
    for (let i = 0; i < len; i += 1) {
      const candidateId = orderedSuspectIds[i];
      if (candidateId !== currentSuspectId && pendingIdSet.has(candidateId)) {
        return {
          nextAssetId: candidateId,
          boundary: 'none',
          wrappedToRemainingPending: false,
        };
      }
    }
    return {
      nextAssetId: null,
      boundary: 'all_resolved',
      wrappedToRemainingPending: false,
    };
  }

  for (let i = idx + 1; i < len; i += 1) {
    const candidateId = orderedSuspectIds[i];
    if (candidateId !== currentSuspectId && pendingIdSet.has(candidateId)) {
      return {
        nextAssetId: candidateId,
        boundary: 'none',
        wrappedToRemainingPending: false,
      };
    }
  }

  for (let i = 0; i < idx; i += 1) {
    const candidateId = orderedSuspectIds[i];
    if (candidateId !== currentSuspectId && pendingIdSet.has(candidateId)) {
      return {
        nextAssetId: candidateId,
        boundary: 'none',
        wrappedToRemainingPending: true,
      };
    }
  }

  return {
    nextAssetId: null,
    boundary: 'all_resolved',
    wrappedToRemainingPending: false,
  };
}

export function planSafeBurstKeepBest(params: {
  bestAssetId: string;
  rankedAssetIds: readonly string[];
  assetsById: ReadonlyMap<string, CullAsset>;
  isNasMode: boolean;
  falsePositiveIds: ReadonlySet<string>;
  pendingMutations: Readonly<Record<string, PendingMutation>>;
  reviewedIds: Readonly<Record<string, CullDecision>>;
}): SafeBurstKeepBestPlan {
  const {
    bestAssetId,
    rankedAssetIds,
    assetsById,
    isNasMode,
    falsePositiveIds,
    pendingMutations,
    reviewedIds,
  } = params;

  let shouldWriteKeepMark = true;
  const bestAsset = assetsById.get(bestAssetId);
  if (bestAsset) {
    const bestMark = resolveCurrentAssetMark({
      asset: bestAsset,
      pending: pendingMutations[bestAssetId] ?? null,
      reviewedDecision: reviewedIds[bestAssetId],
    });
    const bestAlreadyKeptOrHigher =
      isNasMode && typeof bestMark.starRating === 'number'
        ? bestMark.starRating >= 3 || bestMark.decision === 'favorite'
        : bestMark.decision === 'keep' || bestMark.decision === 'favorite';
    if (bestAlreadyKeptOrHigher) {
      shouldWriteKeepMark = false;
    }
  }

  const rejectAssetIds: string[] = [];
  const seen = new Set<string>();
  let protectedCount = 0;

  for (const id of rankedAssetIds) {
    if (id === bestAssetId || seen.has(id)) continue;
    seen.add(id);

    const asset = assetsById.get(id);
    if (!asset) continue;

    const mark = resolveCurrentAssetMark({
      asset,
      pending: pendingMutations[id] ?? null,
      reviewedDecision: reviewedIds[id],
    });

    if (mark.isRejected) {
      continue;
    }

    const isKeptOrHighStar =
      mark.decision === 'keep' ||
      mark.decision === 'favorite' ||
      (isNasMode && typeof mark.starRating === 'number' && mark.starRating >= 2);

    if (isKeptOrHighStar) {
      protectedCount += 1;
      continue;
    }

    if (falsePositiveIds.has(id)) {
      continue;
    }

    rejectAssetIds.push(id);
  }

  return {
    keepAssetId: bestAssetId,
    shouldWriteKeepMark,
    rejectAssetIds,
    protectedCount,
  };
}
