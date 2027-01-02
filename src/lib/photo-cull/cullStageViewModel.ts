/**
 * 相册滑卡整理领域模块 5：舞台追脸胶囊/倍率锁、全快筛回绕寻址与完结态战果闭环纯模型。
 * 约束：零 RN / Expo 依赖，供 App 与 `node --test` 共用。
 */
import {
  mapNasRatingToDecision,
  NAS_SCHEME_A_STARS,
  // @ts-ignore TS5097 (node --test ESM requires .ts specifier while tsconfig omits allowImportingTsExtensions)
} from './cullGroupingAndFilter.ts';
import {
  formatCompactSize,
  // @ts-ignore TS5097 (node --test ESM requires .ts specifier while tsconfig omits allowImportingTsExtensions)
} from './cullReviewModel.ts';
import type {
  CullAsset,
  CullDecision,
  DetectedFace,
  PendingMutation,
  PhotoSourceKind,
  ZoomLockMode,
} from './types';

export interface ZoomLockStateDescriptor {
  mode: ZoomLockMode;
  zoomLocked: boolean;
  zoomScale: number;
  label: string;
}

export function describeZoomLockMode(mode: ZoomLockMode): ZoomLockStateDescriptor {
  switch (mode) {
    case 'face_track':
      return {
        mode: 'face_track',
        zoomLocked: true,
        zoomScale: 2.5,
        label: '🙂 追脸锁',
      };
    case 'fixed_2_4':
      return {
        mode: 'fixed_2_4',
        zoomLocked: true,
        zoomScale: 2.4,
        label: '2.4x',
      };
    case 'fixed_3_6':
      return {
        mode: 'fixed_3_6',
        zoomLocked: true,
        zoomScale: 3.6,
        label: '3.6x',
      };
    case 'off':
    default:
      return {
        mode: 'off',
        zoomLocked: false,
        zoomScale: 1,
        label: '关闭',
      };
  }
}

/**
 * 顶栏 zoomLockPill 四态循环：
 * 关闭 -> 🙂 追脸锁（若当前端侧检测不可用则跳过）-> 2.4x -> 3.6x -> 关闭
 */
export function cycleZoomLockMode(
  current: ZoomLockMode,
  faceTrackAvailable = true,
): ZoomLockStateDescriptor {
  let next: ZoomLockMode;
  if (current === 'off') {
    next = faceTrackAvailable ? 'face_track' : 'fixed_2_4';
  } else if (current === 'face_track') {
    next = 'fixed_2_4';
  } else if (current === 'fixed_2_4') {
    next = 'fixed_3_6';
  } else {
    next = 'off';
  }
  return describeZoomLockMode(next);
}

export interface FaceInspectPillModel {
  visible: boolean;
  mainLabel: string;
  hasBlinkWarning: boolean;
  showNextChevron: boolean;
  showCloseButton: boolean;
  faceTrackLocked?: boolean;
  isDetecting?: boolean;
  isPendingLatch?: boolean;
  isCoarse?: boolean;
}

/**
 * 计算画布右下角悬浮验脸胶囊的三态显示模型。
 */
export function resolveFaceInspectPillModel(params: {
  faces: readonly DetectedFace[];
  inspectActive: boolean;
  activeFaceIndex: number;
  faceTrackLocked?: boolean;
  detecting?: boolean;
  pendingLatch?: boolean;
  coarseOnly?: boolean;
}): FaceInspectPillModel {
  const {
    faces,
    inspectActive,
    activeFaceIndex,
    faceTrackLocked,
    detecting,
    pendingLatch,
    coarseOnly,
  } = params;
  const total = faces.length;
  const trackPatch =
    typeof faceTrackLocked === 'boolean' ? { faceTrackLocked } : {};
  if (total === 0) {
    if (pendingLatch) {
      return {
        visible: true,
        mainLabel: '即将聚焦…',
        hasBlinkWarning: false,
        showNextChevron: false,
        showCloseButton: true,
        isDetecting: true,
        isPendingLatch: true,
        ...trackPatch,
      };
    }
    if (detecting) {
      return {
        visible: true,
        mainLabel: '识脸中…',
        hasBlinkWarning: false,
        showNextChevron: false,
        showCloseButton: inspectActive,
        isDetecting: true,
        isPendingLatch: false,
        ...trackPatch,
      };
    }
    return {
      visible: false,
      mainLabel: '',
      hasBlinkWarning: false,
      showNextChevron: false,
      showCloseButton: false,
      ...trackPatch,
    };
  }

  const coarsePatch = coarseOnly ? { isCoarse: true } : {};

  if (!inspectActive) {
    const anyBlink = faces.some((f) => f.blinkSuspected);
    if (anyBlink) {
      return {
        visible: true,
        mainLabel: total === 1 ? '疑似闭眼' : `${total} · 疑似闭眼`,
        hasBlinkWarning: true,
        showNextChevron: false,
        showCloseButton: false,
        ...trackPatch,
        ...coarsePatch,
      };
    }
    return {
      visible: true,
      mainLabel: total === 1 ? '验脸' : `验脸 ${total}`,
      hasBlinkWarning: false,
      showNextChevron: false,
      showCloseButton: false,
      ...trackPatch,
      ...coarsePatch,
    };
  }

  const safeIdx = ((activeFaceIndex % total) + total) % total;
  const activeFace = faces[safeIdx];
  const blink = Boolean(activeFace?.blinkSuspected);
  return {
    visible: true,
    mainLabel: blink ? `${safeIdx + 1}/${total} · 疑似闭眼` : `${safeIdx + 1}/${total}`,
    hasBlinkWarning: blink,
    showNextChevron: total >= 2,
    showCloseButton: true,
    ...trackPatch,
    ...coarsePatch,
  };
}

export type DeckQuickFilterMode = 'all' | 'unreviewed' | 'keep_plus' | 'rejected' | 'suspect';

export function getDeckQuickFilterLabel(
  mode: DeckQuickFilterMode,
  isNasMode: boolean,
): string {
  switch (mode) {
    case 'all':
      return '全部';
    case 'unreviewed':
      return '未审';
    case 'keep_plus':
      return isNasMode ? '3★+' : '保留+';
    case 'rejected':
      return isNasMode ? '1★ 淘汰' : '待删';
    case 'suspect':
      return '⚠ 疑点';
  }
}

export interface ResolvedCurrentAssetMark {
  decision: CullDecision | null;
  starRating: number | null;
  isRejected: boolean;
  source: 'pending' | 'reviewed' | 'cloud' | 'none';
}

export function resolveCurrentAssetMark(params: {
  asset: CullAsset;
  pending?: PendingMutation | null;
  reviewedDecision?: CullDecision | null;
  isSessionSkipped?: boolean;
}): ResolvedCurrentAssetMark {
  const { asset, pending, reviewedDecision, isSessionSkipped } = params;
  const isSynology = asset.source === 'synology';

  if (pending) {
    if (pending.starRating === 0) {
      return {
        decision: null,
        starRating: 0,
        isRejected: false,
        source: 'pending',
      };
    }
    if (pending.decision === 'skip') {
      return {
        decision: 'skip',
        starRating: typeof pending.starRating === 'number' ? pending.starRating : null,
        isRejected: false,
        source: 'pending',
      };
    }
    const starRating =
      typeof pending.starRating === 'number'
        ? pending.starRating
        : isSynology
          ? NAS_SCHEME_A_STARS[pending.decision].starRating
          : null;
    const isRejected = pending.decision === 'trash' || (isSynology && starRating === 1);
    return {
      decision: pending.decision,
      starRating,
      isRejected,
      source: 'pending',
    };
  }

  if (isSynology && (asset.rating ?? 0) > 0) {
    const rating = asset.rating ?? 0;
    return {
      decision: mapNasRatingToDecision(rating),
      starRating: rating,
      isRejected: rating === 1,
      source: 'cloud',
    };
  }

  if (reviewedDecision) {
    if (reviewedDecision === 'skip') {
      return {
        decision: 'skip',
        starRating: null,
        isRejected: false,
        source: 'reviewed',
      };
    }
    return {
      decision: reviewedDecision,
      starRating: isSynology ? (typeof asset.rating === 'number' ? asset.rating : null) : null,
      isRejected: reviewedDecision === 'trash',
      source: 'reviewed',
    };
  }

  if (isSessionSkipped) {
    return {
      decision: 'skip',
      starRating: null,
      isRejected: false,
      source: 'reviewed',
    };
  }

  return {
    decision: null,
    starRating: isSynology ? (asset.rating ?? 0) : null,
    isRejected: false,
    source: 'none',
  };
}

export function matchesDeckQuickFilter(params: {
  asset: CullAsset;
  pending?: PendingMutation | null;
  reviewedDecision?: CullDecision | null;
  isSessionSkipped?: boolean;
  filterMode: DeckQuickFilterMode;
  suspectAssetIds?: ReadonlySet<string>;
  falsePositiveIds?: ReadonlySet<string>;
}): boolean {
  const {
    asset,
    pending,
    reviewedDecision,
    isSessionSkipped,
    filterMode,
    suspectAssetIds,
    falsePositiveIds,
  } = params;
  if (filterMode === 'all') return true;
  if (filterMode === 'suspect') {
    if (falsePositiveIds?.has(asset.id)) return false;
    return Boolean(suspectAssetIds?.has(asset.id));
  }
  const mark = resolveCurrentAssetMark({ asset, pending, reviewedDecision, isSessionSkipped });
  if (filterMode === 'unreviewed') {
    return mark.decision === null || mark.decision === 'skip';
  }
  if (filterMode === 'keep_plus') {
    return (
      mark.decision === 'keep' ||
      mark.decision === 'favorite' ||
      (typeof mark.starRating === 'number' && mark.starRating >= 2)
    );
  }
  return mark.isRejected;
}

export function findNextFilteredIndex(params: {
  assets: readonly CullAsset[];
  startIndex: number;
  delta: number;
  filterMode: DeckQuickFilterMode;
  pendingMutations?: Record<string, PendingMutation>;
  reviewedIds?: Record<string, CullDecision>;
  sessionSkippedIds?: readonly string[];
  suspectAssetIds?: ReadonlySet<string>;
  falsePositiveIds?: ReadonlySet<string>;
  wrap?: boolean;
}): number {
  const {
    assets,
    startIndex,
    delta,
    filterMode,
    pendingMutations,
    reviewedIds,
    sessionSkippedIds,
    suspectAssetIds,
    falsePositiveIds,
    wrap = false,
  } = params;
  const len = assets.length;
  if (len === 0) return -1;

  const skippedSet = sessionSkippedIds ? new Set(sessionSkippedIds) : null;
  const matchesAt = (idx: number): boolean => {
    const asset = assets[idx];
    if (!asset) return false;
    return matchesDeckQuickFilter({
      asset,
      pending: pendingMutations?.[asset.id] ?? null,
      reviewedDecision: reviewedIds?.[asset.id] ?? null,
      isSessionSkipped: skippedSet ? skippedSet.has(asset.id) : false,
      filterMode,
      suspectAssetIds,
      falsePositiveIds,
    });
  };

  if (delta === 0) {
    return startIndex >= 0 && startIndex < len && matchesAt(startIndex) ? startIndex : -1;
  }

  const step = delta > 0 ? 1 : -1;
  const maxSteps = wrap ? len - 1 : len;
  for (let i = 1; i <= maxSteps; i += 1) {
    let idx = startIndex + step * i;
    if (wrap) {
      idx = ((idx % len) + len) % len;
    } else if (idx < 0 || idx >= len) {
      break;
    }
    if (matchesAt(idx)) return idx;
  }
  return -1;
}

/**
 * 判片切卡后在任意快筛模式（`unreviewed` / `keep_plus` / `rejected` / `suspect`）下自动定位下一张匹配卡：
 * - 先检查 `DECIDE_CURRENT` 默认推进到的 `predictedIndex` 是否已命中；
 * - 若未命中，优先向后查找（`delta: 1, wrap: false`）；
 * - 若后方已无匹配项，自动回绕查找前序漏审/匹配卡片（`wrap: true`），全部无匹配时返回 `{ targetIndex: -1, wrapped: false, exhausted: true }`。
 */
export function resolvePostDecisionFilteredIndex(params: {
  assets: readonly CullAsset[];
  decidedIndex: number;
  predictedIndex: number;
  filterMode: DeckQuickFilterMode;
  pendingMutations?: Record<string, PendingMutation>;
  reviewedIds?: Record<string, CullDecision>;
  sessionSkippedIds?: readonly string[];
  suspectAssetIds?: ReadonlySet<string>;
  falsePositiveIds?: ReadonlySet<string>;
}): {
  targetIndex: number;
  wrapped: boolean;
  exhausted: boolean;
} {
  const {
    assets,
    decidedIndex,
    predictedIndex,
    filterMode,
    pendingMutations,
    reviewedIds,
    sessionSkippedIds,
    suspectAssetIds,
    falsePositiveIds,
  } = params;
  if (filterMode === 'all' || assets.length === 0) {
    return { targetIndex: predictedIndex, wrapped: false, exhausted: false };
  }

  const directHit = findNextFilteredIndex({
    assets,
    startIndex: predictedIndex,
    delta: 0,
    filterMode,
    pendingMutations,
    reviewedIds,
    sessionSkippedIds,
    suspectAssetIds,
    falsePositiveIds,
  });
  if (directHit >= 0) {
    return { targetIndex: directHit, wrapped: false, exhausted: false };
  }

  const forwardIdx = findNextFilteredIndex({
    assets,
    startIndex: decidedIndex,
    delta: 1,
    filterMode,
    pendingMutations,
    reviewedIds,
    sessionSkippedIds,
    suspectAssetIds,
    falsePositiveIds,
    wrap: false,
  });
  if (forwardIdx >= 0) {
    return { targetIndex: forwardIdx, wrapped: false, exhausted: false };
  }

  const wrappedIdx = findNextFilteredIndex({
    assets,
    startIndex: decidedIndex,
    delta: 1,
    filterMode,
    pendingMutations,
    reviewedIds,
    sessionSkippedIds,
    suspectAssetIds,
    falsePositiveIds,
    wrap: true,
  });
  if (wrappedIdx >= 0) {
    return { targetIndex: wrappedIdx, wrapped: true, exhausted: false };
  }

  return { targetIndex: -1, wrapped: false, exhausted: true };
}

export function resolveBurstGroupRejectOthersIds(params: {
  assets: readonly CullAsset[];
  currentAsset: CullAsset | null | undefined;
  pendingMutations?: Record<string, PendingMutation>;
  reviewedIds?: Record<string, CullDecision>;
}): {
  totalInGroup: number;
  otherIds: string[];
  unrejectedOtherIds: string[];
} {
  const { assets, currentAsset, pendingMutations, reviewedIds } = params;
  const groupId = currentAsset?.burstGroupId;
  if (!currentAsset || !groupId) {
    return { totalInGroup: 0, otherIds: [], unrejectedOtherIds: [] };
  }

  let totalInGroup = 0;
  const otherIds: string[] = [];
  const unrejectedOtherIds: string[] = [];

  for (const asset of assets) {
    if (asset.burstGroupId !== groupId) continue;
    totalInGroup += 1;
    if (asset.id === currentAsset.id) continue;
    otherIds.push(asset.id);
    const mark = resolveCurrentAssetMark({
      asset,
      pending: pendingMutations?.[asset.id] ?? null,
      reviewedDecision: reviewedIds?.[asset.id] ?? null,
    });
    if (!mark.isRejected) {
      unrejectedOtherIds.push(asset.id);
    }
  }

  return { totalInGroup, otherIds, unrejectedOtherIds };
}

export type DeckCompletionActionId =
  | 'review_skipped'
  | 'sync_nas_now'
  | 'audit_trash_or_one_star'
  | 'open_one_star_cleanup'
  | 'view_favorites'
  | 'view_all_annotated'
  | 'load_more'
  | 'back_home';

export interface DeckCompletionActionItem {
  id: DeckCompletionActionId;
  label: string;
  primary: boolean;
  count?: number;
}

export interface DeckCompletionBadgeItem {
  id: string;
  label: string;
  count: number;
  tone: 'warm' | 'accent' | 'success' | 'danger' | 'neutral';
}

export interface DeckCompletionSummaryModel {
  isOriginallyEmptyScope: boolean;
  headline: string;
  subtitle: string;
  summaryBadges: DeckCompletionBadgeItem[];
  actions: DeckCompletionActionItem[];
}

/**
 * 构建滑卡完结态（或空范围态）的自解释战果摘要与下一步行动闭环模型（供 Wave 2 滑卡舞台直接消费）。
 */
export function buildDeckCompletionSummaryModel(params: {
  source: PhotoSourceKind;
  deckAssets: readonly CullAsset[];
  loadedAssets: readonly CullAsset[];
  pendingMutations: Readonly<Record<string, PendingMutation>>;
  reviewedIds: Readonly<Record<string, CullDecision>>;
  sessionSkippedIds: readonly string[];
  trashBytes?: number;
  hasMoreAssets?: boolean;
  starOnlyGuard?: boolean;
}): DeckCompletionSummaryModel {
  const {
    source,
    deckAssets,
    loadedAssets,
    pendingMutations,
    reviewedIds,
    sessionSkippedIds,
    trashBytes = 0,
    hasMoreAssets = false,
    starOnlyGuard = false,
  } = params;
  const isNas = source === 'synology';
  const pendingList = Object.values(pendingMutations).filter((m) => m.starRating !== 0);
  const pendingCount = Object.keys(pendingMutations).length;
  const skippedIdSet = new Set(sessionSkippedIds);
  const effectiveSkippedCount = deckAssets.filter((a) => {
    const mark = resolveCurrentAssetMark({
      asset: a,
      pending: pendingMutations[a.id] ?? null,
      reviewedDecision: reviewedIds[a.id] ?? null,
      isSessionSkipped: skippedIdSet.has(a.id),
    });
    return mark.decision === 'skip' || (skippedIdSet.has(a.id) && mark.decision === null);
  }).length;

  let star5 = 0;
  let star4 = 0;
  let star3 = 0;
  let star1 = 0;
  let syncedOneStar = 0;
  let localKeep = 0;
  let localFav = 0;
  let localTrash = 0;
  let totalAnnotated = 0;

  const pool = loadedAssets.length > 0 ? loadedAssets : deckAssets;
  for (const asset of pool) {
    const pending = pendingMutations[asset.id];
    const mark = resolveCurrentAssetMark({
      asset,
      pending: pending ?? null,
      reviewedDecision: reviewedIds[asset.id] ?? null,
    });
    if (isNas) {
      const s = mark.starRating ?? 0;
      if (s > 0) {
        totalAnnotated += 1;
        if (s >= 5) star5 += 1;
        else if (s === 4) star4 += 1;
        else if (s === 3) star3 += 1;
        else if (s === 1) {
          star1 += 1;
          if (!pending && (asset.rating ?? 0) === 1) syncedOneStar += 1;
        }
      }
    } else if (mark.decision && mark.decision !== 'skip') {
      totalAnnotated += 1;
      if (mark.isRejected) localTrash += 1;
      else if (mark.decision === 'favorite' || Boolean(pending?.targetAlbumName)) localFav += 1;
      else localKeep += 1;
    }
  }

  const isOriginallyEmptyScope =
    deckAssets.length === 0 && pendingCount === 0 && totalAnnotated === 0;

  const summaryBadges: DeckCompletionBadgeItem[] = [];
  if (isNas) {
    if (star5 > 0) summaryBadges.push({ id: 'star5', label: `5★ 精选 ${star5}`, count: star5, tone: 'warm' });
    if (star4 > 0) summaryBadges.push({ id: 'star4', label: `4★ 优选 ${star4}`, count: star4, tone: 'accent' });
    if (star3 > 0) summaryBadges.push({ id: 'star3', label: `3★ 入库 ${star3}`, count: star3, tone: 'success' });
    if (star1 > 0) summaryBadges.push({ id: 'star1', label: `1★ 淘汰 ${star1}`, count: star1, tone: 'danger' });
  } else {
    if (localFav > 0) summaryBadges.push({ id: 'fav', label: `精选 ${localFav}`, count: localFav, tone: 'warm' });
    if (localKeep > 0) summaryBadges.push({ id: 'keep', label: `保留 ${localKeep}`, count: localKeep, tone: 'success' });
    if (localTrash > 0) summaryBadges.push({ id: 'trash', label: `待删 ${localTrash}`, count: localTrash, tone: 'danger' });
  }
  if (effectiveSkippedCount > 0) {
    summaryBadges.push({
      id: 'skipped',
      label: `本轮跳过 ${effectiveSkippedCount}`,
      count: effectiveSkippedCount,
      tone: 'neutral',
    });
  }

  let headline: string;
  let subtitle: string;
  if (isOriginallyEmptyScope) {
    headline = '当前范围暂无待审照片';
    subtitle = isNas
      ? '可切换筛选条件（如查看全部 / 1★ 待清理）或返回整理台选择其他目录'
      : '当前分类或月份切片没有未整理照片，可返回整理台查看其他分类';
  } else {
    headline = effectiveSkippedCount > 0 ? '本轮首遍快筛已完成' : '本切片已整理完毕';
    if (isNas) {
      subtitle =
        pendingCount > 0
          ? `还有 ${pendingCount} 张星标草稿待同步至群晖（仅写星标，不删除原文件）`
          : totalAnnotated > 0
            ? `☁️ 已标 ${totalAnnotated} 张星标均已同步至群晖（未删除任何原文件）`
            : '当前范围已浏览完毕';
    } else {
      const sizePart = trashBytes > 0 ? ` · 预计释放 ${formatCompactSize(trashBytes)}` : '';
      subtitle =
        localTrash > 0
          ? `待删暂存池 ${localTrash} 张${sizePart}（需二次确认才移入系统「最近删除」）`
          : pendingList.length > 0
            ? `待归档精选/相册 ${pendingList.length} 张`
            : `已完成标注 ${totalAnnotated} 张 · 无待删照片`;
    }
  }

  const actions: DeckCompletionActionItem[] = [];
  const pushAction = (id: DeckCompletionActionId, label: string, count?: number) => {
    actions.push({
      id,
      label,
      primary: actions.length === 0,
      ...(typeof count === 'number' ? { count } : {}),
    });
  };

  if (effectiveSkippedCount > 0) {
    pushAction('review_skipped', `回看本轮跳过 (${effectiveSkippedCount} 张)`, effectiveSkippedCount);
  }
  if (hasMoreAssets) {
    pushAction('load_more', `继续加载下一批（已载入 ${pool.length} 张）`);
  }
  if (isNas) {
    if (pendingCount > 0) {
      pushAction('sync_nas_now', `立即同步星标 (${pendingCount} 张)`, pendingCount);
    }
    if (star1 > 0) {
      pushAction('audit_trash_or_one_star', `复核 1★ 淘汰 (${star1} 张)`, star1);
      if (syncedOneStar > 0 && pendingCount === 0 && !starOnlyGuard) {
        pushAction('open_one_star_cleanup', `前往清理 1★ 原片 (${syncedOneStar} 张)`, syncedOneStar);
      }
    }
    if (star5 + star4 > 0) {
      pushAction('view_favorites', `查看 4★/5★ 精选汇总 (${star5 + star4} 张)`, star5 + star4);
    } else if (totalAnnotated > 0) {
      pushAction('view_all_annotated', `复核全部已标 (${totalAnnotated} 张)`, totalAnnotated);
    }
  } else {
    if (localTrash > 0) {
      pushAction('audit_trash_or_one_star', `复核并结算待删池 (${localTrash} 张)`, localTrash);
    } else if (pendingList.length > 0) {
      pushAction('view_all_annotated', `确认提交精选归档 (${pendingList.length} 张)`, pendingList.length);
    }
    if (localFav > 0) {
      pushAction('view_favorites', `查看精选汇总 (${localFav} 张)`, localFav);
    } else if (totalAnnotated > 0 && localTrash === 0 && pendingList.length === 0) {
      pushAction('view_all_annotated', `查看已标记录 (${totalAnnotated} 张)`, totalAnnotated);
    }
  }
  pushAction('back_home', '返回整理台');

  return {
    isOriginallyEmptyScope,
    headline,
    subtitle,
    summaryBadges,
    actions,
  };
}
