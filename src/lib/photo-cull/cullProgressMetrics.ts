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

export interface DeckTopPositionPillParams {
  currentIndex: number;
  deckTotalCount: number;
  windowStartOffset?: number;
  knownTotalCount?: number | null;
  hasMoreAssets?: boolean;
  filterActive?: boolean;
  filterLabel?: string | null;
}

export interface DeckTopPositionPillModel {
  positionText: string;
  subLabel: string | null;
  accessibilityLabel: string;
}

/**
 * 格式化舞台顶栏「位置胶囊」纯文案模型：
 * - 严格区分「筛选子集位置」与「全范围/稀疏窗口全局位置」，绝不混用口径不一致的分母。
 */
export function formatDeckTopPositionPill(
  params: DeckTopPositionPillParams,
): DeckTopPositionPillModel {
  const deckTotal = Math.max(0, Math.floor(params.deckTotalCount || 0));
  const filterActive = Boolean(params.filterActive);
  const filterLabel = params.filterLabel?.trim() || null;

  if (deckTotal <= 0) {
    const subLabel = filterActive ? filterLabel ?? '筛选为空' : null;
    return {
      positionText: '0 / 0',
      subLabel,
      accessibilityLabel: subLabel ? `当前位置 0 / 0，${subLabel}` : '当前位置 0 / 0',
    };
  }

  const clampedIndex = Math.min(
    deckTotal - 1,
    Math.max(0, Math.floor(params.currentIndex || 0)),
  );

  if (filterActive) {
    const positionText = `${clampedIndex + 1} / ${deckTotal}`;
    const subLabel = filterLabel ?? '筛选中';
    return {
      positionText,
      subLabel,
      accessibilityLabel: `${subLabel}第 ${clampedIndex + 1} 张，共 ${deckTotal} 张`,
    };
  }

  const windowOffset = Math.max(0, Math.floor(params.windowStartOffset || 0));
  const globalPos = windowOffset + clampedIndex + 1;
  const loadedCeiling = windowOffset + deckTotal;
  const knownTotal =
    typeof params.knownTotalCount === 'number' &&
    Number.isFinite(params.knownTotalCount) &&
    params.knownTotalCount > 0
      ? Math.max(loadedCeiling, Math.floor(params.knownTotalCount))
      : null;

  if (knownTotal !== null) {
    const positionText = `${globalPos} / ${knownTotal}`;
    const subLabel =
      windowOffset > 0
        ? `窗口 ${deckTotal} 张`
        : params.hasMoreAssets && deckTotal < knownTotal
          ? `已载 ${deckTotal}`
          : null;
    return {
      positionText,
      subLabel,
      accessibilityLabel: `第 ${globalPos} 张，全范围共 ${knownTotal} 张`,
    };
  }

  const suffix = params.hasMoreAssets ? '+' : '';
  const positionText = `${globalPos} / ${loadedCeiling}${suffix}`;
  const subLabel = windowOffset > 0 ? `#${windowOffset + 1} 起` : null;
  return {
    positionText,
    subLabel,
    accessibilityLabel: `第 ${globalPos} 张，当前已载入 ${loadedCeiling}${suffix} 张`,
  };
}

export type DeckExitQueueIconRole =
  | 'trash'
  | 'albums'
  | 'check'
  | 'cloud_done'
  | 'cloud_sync'
  | 'cloud_upload'
  | 'cloud_alert';

export type DeckExitQueueTone = 'neutral' | 'accent' | 'warm' | 'danger' | 'success';

export interface DeckExitQueuePillParams {
  source: PhotoSourceKind;
  annotatedCount: number;
  pendingDraftCount: number;
  localTrashCount?: number;
  localArchiveCount?: number;
  nasSyncState?: 'idle' | 'syncing' | 'error';
}

export interface DeckExitQueuePillModel {
  primaryText: string;
  secondaryText: string;
  badgeText: string;
  iconRole: DeckExitQueueIconRole;
  tone: DeckExitQueueTone;
  accessibilityLabel: string;
}

/**
 * 格式化舞台顶栏/出口「待结算 / 云同步队列胶囊」纯模型：
 * - 本机模式：严格区分「有待删（trash 图标 + 暖色提示暂存）」与「0 待删（albums/check 图标）」，
 *   杜绝 0 张待删时仍展示令人恐慌的垃圾桶图标；
 * - NAS 模式：固定输出「已标 N」+ 云同步四态（已上云 / 同步中… / 待上云 M / 待重试）。
 */
export function formatDeckExitQueuePill(
  params: DeckExitQueuePillParams,
): DeckExitQueuePillModel {
  const annotated = Math.max(0, Math.floor(params.annotatedCount || 0));
  const pending = Math.max(0, Math.floor(params.pendingDraftCount || 0));

  if (params.source === 'synology') {
    const primaryText = `已标 ${annotated}`;
    const syncState = params.nasSyncState ?? 'idle';

    if (syncState === 'error') {
      const secondaryText = pending > 0 ? `⚠️ 待重试 ${pending}` : '⚠️ 同步异常';
      return {
        primaryText,
        secondaryText,
        badgeText: `${primaryText} · ${secondaryText}`,
        iconRole: 'cloud_alert',
        tone: 'danger',
        accessibilityLabel: `群晖星标已标 ${annotated} 张，${
          pending > 0 ? `${pending} 张待重试同步` : '云同步异常，点此查看'
        }`,
      };
    }

    if (syncState === 'syncing') {
      const secondaryText = pending > 0 ? `☁️ 同步中 ${pending}` : '☁️ 同步中…';
      return {
        primaryText,
        secondaryText,
        badgeText: `${primaryText} · ${secondaryText}`,
        iconRole: 'cloud_sync',
        tone: 'accent',
        accessibilityLabel: `群晖星标已标 ${annotated} 张，正在后台同步上云`,
      };
    }

    if (pending > 0) {
      const secondaryText = `☁️ 待上云 ${pending}`;
      return {
        primaryText,
        secondaryText,
        badgeText: `${primaryText} · ${secondaryText}`,
        iconRole: 'cloud_upload',
        tone: 'warm',
        accessibilityLabel: `群晖星标已标 ${annotated} 张，还有 ${pending} 张草稿待同步上云`,
      };
    }

    const secondaryText = '☁️ 已上云';
    return {
      primaryText,
      secondaryText,
      badgeText: annotated > 0 ? `${primaryText} · ${secondaryText}` : primaryText,
      iconRole: 'cloud_done',
      tone: annotated > 0 ? 'success' : 'neutral',
      accessibilityLabel:
        annotated > 0
          ? `群晖星标已标 ${annotated} 张，已全部同步上云`
          : '群晖星标已标 0 张',
    };
  }

  // 本机相册 / 演示沙盒模式
  const trashCount = Math.max(0, Math.floor(params.localTrashCount ?? 0));
  const archiveCount = Math.max(
    0,
    Math.floor(params.localArchiveCount ?? Math.max(0, pending - trashCount)),
  );

  if (trashCount > 0) {
    const primaryText = `待删 ${trashCount}`;
    const secondaryText = archiveCount > 0 ? `归档 ${archiveCount}` : '暂存待复核';
    const badgeText =
      archiveCount > 0 ? `待删 ${trashCount} · 归档 ${archiveCount}` : primaryText;
    return {
      primaryText,
      secondaryText,
      badgeText,
      iconRole: 'trash',
      tone: 'warm',
      accessibilityLabel: `待删暂存池 ${trashCount} 张${
        archiveCount > 0 ? `，待归档 ${archiveCount} 张` : ''
      }，需进入复核台二次确认才移入最近删除`,
    };
  }

  if (archiveCount > 0) {
    const primaryText = `待归档 ${archiveCount}`;
    const secondaryText = '0 待删';
    return {
      primaryText,
      secondaryText,
      badgeText: primaryText,
      iconRole: 'albums',
      tone: 'accent',
      accessibilityLabel: `待归档 ${archiveCount} 张，当前无待删照片`,
    };
  }

  const primaryText = `已审 ${annotated}`;
  const secondaryText = '0 待删';
  return {
    primaryText,
    secondaryText,
    badgeText: primaryText,
    iconRole: 'check',
    tone: annotated > 0 ? 'success' : 'neutral',
    accessibilityLabel: `已审阅 ${annotated} 张，当前无待删照片`,
  };
}
