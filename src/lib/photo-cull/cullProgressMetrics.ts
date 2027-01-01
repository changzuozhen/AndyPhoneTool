/**
 * 相册审片进度与标注统计纯函数模型（无 RN / Expo 运行时依赖，供 App 与 node --test 共用）。
 */
import type {
  CullAsset,
  CullDecision,
  PendingMutation,
  PhotoSourceKind,
} from './types';

export interface CullAnnotationBreakdown {
  source: PhotoSourceKind;
  loadedPhotoCount: number;
  loadedRawFileCount: number;
  multiFilePhotoCount: number;
  knownTotalPhotoCount: number | null;
  isKnownTotalApproximateByGrouping: boolean;
  hasMoreAssets: boolean;
  windowStartOffset: number;
  loadedAnnotatedCount: number;
  loadedUnannotatedCount: number;
  syncedOrPersistedAnnotatedCount: number;
  pendingDraftCount: number;
  deckTotalCount: number;
  deckAnnotatedCount: number;
  deckRemainingUnannotatedCount: number;
  nasStars: {
    star5: number;
    star4: number;
    star3: number;
    star2: number;
    star1: number;
  };
  localDecisions: {
    keep: number;
    favorite: number;
    trash: number;
  };
  loadedAnnotationRatio: number;
  labels: {
    scopeScaleText: string;
    multiFileNoteText: string | null;
    annotationHeadlineText: string;
    deckCornerPrimaryText: string;
    deckCornerSubText: string;
  };
}

export interface ComputeCullAnnotationBreakdownParams {
  source: PhotoSourceKind;
  loadedAssets: readonly CullAsset[];
  deckAssets: readonly CullAsset[];
  currentIndex: number;
  windowStartOffset: number;
  hasMoreAssets: boolean;
  knownTotalCount?: number | null;
  serverRawTotalCount?: number | null;
  reviewedIds: Readonly<Record<string, CullDecision>>;
  pendingMutations: Readonly<Record<string, PendingMutation>>;
}

function getAssetRawFileCount(asset: CullAsset): number {
  return Math.max(1, asset.synologyFiles?.length ?? asset.synologyItemIds?.length ?? 1);
}

function getEffectiveNasStar(asset: CullAsset, pending: PendingMutation | undefined): number {
  return (
    pending?.starRating ??
    (pending
      ? pending.decision === 'trash'
        ? 1
        : pending.decision === 'favorite'
          ? 5
          : 3
      : (asset.rating ?? 0))
  );
}

function isAssetAnnotated(
  asset: CullAsset,
  source: PhotoSourceKind,
  reviewedIds: Readonly<Record<string, CullDecision>>,
  pendingMutations: Readonly<Record<string, PendingMutation>>,
): boolean {
  const pending = pendingMutations[asset.id];
  if (source === 'synology') {
    return getEffectiveNasStar(asset, pending) > 0 || Boolean(pending);
  }
  const decision = pending?.decision ?? reviewedIds[asset.id];
  return Boolean(decision && decision !== 'skip');
}

export function formatPhotoUnitCount(photoCount: number, rawFileCount?: number | null): string {
  if (rawFileCount && rawFileCount > photoCount) {
    return `${photoCount} 张照片（含 ${rawFileCount} 个文件）`;
  }
  return `${photoCount} 张照片`;
}

export function computeCullAnnotationBreakdown(
  params: ComputeCullAnnotationBreakdownParams,
): CullAnnotationBreakdown {
  const { source, loadedAssets, deckAssets, hasMoreAssets, reviewedIds, pendingMutations } = params;
  const windowStartOffset = Math.max(0, Math.floor(params.windowStartOffset || 0));
  const loadedPhotoCount = loadedAssets.length;

  let loadedRawFileCount = 0;
  let multiFilePhotoCount = 0;
  let loadedAnnotatedCount = 0;
  let syncedOrPersistedAnnotatedCount = 0;

  const nasStars = {
    star5: 0,
    star4: 0,
    star3: 0,
    star2: 0,
    star1: 0,
  };
  const localDecisions = {
    keep: 0,
    favorite: 0,
    trash: 0,
  };

  for (const asset of loadedAssets) {
    const rawCount = getAssetRawFileCount(asset);
    loadedRawFileCount += rawCount;
    if (rawCount > 1) {
      multiFilePhotoCount += 1;
    }

    const pending = pendingMutations[asset.id];
    if (source === 'synology') {
      const effectiveStar = getEffectiveNasStar(asset, pending);
      if (effectiveStar > 0 || Boolean(pending)) {
        loadedAnnotatedCount += 1;
        if (!pending && (asset.rating ?? 0) > 0) {
          syncedOrPersistedAnnotatedCount += 1;
        }
        if (effectiveStar >= 5) {
          nasStars.star5 += 1;
        } else if (effectiveStar === 4) {
          nasStars.star4 += 1;
        } else if (effectiveStar === 3) {
          nasStars.star3 += 1;
        } else if (effectiveStar === 2) {
          nasStars.star2 += 1;
        } else if (effectiveStar === 1) {
          nasStars.star1 += 1;
        } else {
          nasStars.star3 += 1;
        }
      }
    } else {
      const decision = pending?.decision ?? reviewedIds[asset.id];
      if (decision && decision !== 'skip') {
        loadedAnnotatedCount += 1;
        if (!pending) {
          syncedOrPersistedAnnotatedCount += 1;
        }
        if (decision === 'trash') {
          localDecisions.trash += 1;
        } else if (decision === 'favorite' || Boolean(pending?.targetAlbumName)) {
          localDecisions.favorite += 1;
        } else {
          localDecisions.keep += 1;
        }
      }
    }
  }

  let knownTotalPhotoCount: number | null = null;
  let isKnownTotalApproximateByGrouping = false;

  if (
    typeof params.knownTotalCount === 'number' &&
    Number.isFinite(params.knownTotalCount) &&
    params.knownTotalCount > 0
  ) {
    knownTotalPhotoCount = Math.floor(params.knownTotalCount);
    isKnownTotalApproximateByGrouping = false;
  } else if (
    typeof params.serverRawTotalCount === 'number' &&
    Number.isFinite(params.serverRawTotalCount) &&
    params.serverRawTotalCount > 0
  ) {
    if (multiFilePhotoCount > 0 && loadedRawFileCount > loadedPhotoCount && loadedPhotoCount > 0) {
      knownTotalPhotoCount = Math.max(
        loadedPhotoCount,
        Math.round(params.serverRawTotalCount * (loadedPhotoCount / loadedRawFileCount)),
      );
      isKnownTotalApproximateByGrouping = true;
    } else {
      knownTotalPhotoCount = Math.floor(params.serverRawTotalCount);
      isKnownTotalApproximateByGrouping = false;
    }
  } else if (!hasMoreAssets && windowStartOffset === 0) {
    knownTotalPhotoCount = loadedPhotoCount;
    isKnownTotalApproximateByGrouping = false;
  } else {
    knownTotalPhotoCount = null;
    isKnownTotalApproximateByGrouping = false;
  }

  const loadedUnannotatedCount = Math.max(0, loadedPhotoCount - loadedAnnotatedCount);
  const pendingDraftCount = Object.keys(pendingMutations).length;

  let deckAnnotatedCount = 0;
  for (const asset of deckAssets) {
    if (isAssetAnnotated(asset, source, reviewedIds, pendingMutations)) {
      deckAnnotatedCount += 1;
    }
  }
  const deckTotalCount = deckAssets.length;
  const deckRemainingUnannotatedCount = Math.max(0, deckTotalCount - deckAnnotatedCount);

  const loadedAnnotationRatio =
    loadedPhotoCount > 0 ? Math.min(1, Math.max(0, loadedAnnotatedCount / loadedPhotoCount)) : 0;

  let scopeScaleText: string;
  if (knownTotalPhotoCount !== null) {
    if (!hasMoreAssets && windowStartOffset === 0 && knownTotalPhotoCount === loadedPhotoCount) {
      scopeScaleText = `共 ${loadedPhotoCount} 张照片`;
    } else if (windowStartOffset > 0) {
      scopeScaleText = `全范围${isKnownTotalApproximateByGrouping ? '约 ' : '共 '}${knownTotalPhotoCount} 张 · 当前窗口 ${loadedPhotoCount} 张（#${windowStartOffset + 1} 起）`;
    } else {
      scopeScaleText = `全范围${isKnownTotalApproximateByGrouping ? '约 ' : '共 '}${knownTotalPhotoCount} 张 · 已载入 ${loadedPhotoCount} 张`;
    }
  } else {
    scopeScaleText = `已载入 ${loadedPhotoCount}${hasMoreAssets ? '+' : ''} 张照片`;
  }

  const multiFileNoteText =
    multiFilePhotoCount > 0
      ? `含 ${multiFilePhotoCount} 张 RAW+JPG 同拍（关联 ${loadedRawFileCount} 个文件）`
      : null;

  const annotationHeadlineText = `已标注 ${loadedAnnotatedCount} 张 · 待标注 ${loadedUnannotatedCount}${hasMoreAssets ? '+' : ''} 张`;

  const activeAnnotated = Math.max(loadedAnnotatedCount, deckAnnotatedCount);
  const deckCornerPrimaryText = `已标 ${activeAnnotated}`;
  const deckCornerSubText =
    source === 'synology'
      ? pendingDraftCount > 0
        ? `待上云 ${pendingDraftCount} 张`
        : activeAnnotated > 0
          ? '☁️ 已上云'
          : `待审 ${deckRemainingUnannotatedCount} 张`
      : pendingDraftCount > 0
        ? `待结算 ${pendingDraftCount} 张`
        : `待审 ${deckRemainingUnannotatedCount} 张`;

  return {
    source,
    loadedPhotoCount,
    loadedRawFileCount,
    multiFilePhotoCount,
    knownTotalPhotoCount,
    isKnownTotalApproximateByGrouping,
    hasMoreAssets,
    windowStartOffset,
    loadedAnnotatedCount,
    loadedUnannotatedCount,
    syncedOrPersistedAnnotatedCount,
    pendingDraftCount,
    deckTotalCount,
    deckAnnotatedCount,
    deckRemainingUnannotatedCount,
    nasStars,
    localDecisions,
    loadedAnnotationRatio,
    labels: {
      scopeScaleText,
      multiFileNoteText,
      annotationHeadlineText,
      deckCornerPrimaryText,
      deckCornerSubText,
    },
  };
}
