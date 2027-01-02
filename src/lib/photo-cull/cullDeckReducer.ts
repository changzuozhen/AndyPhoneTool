/**
 * 相册滑卡整理领域模块 3：滑卡核心状态机 `cullDeckReducer`、原子批量 `UNDO` 与本机已审表对账。
 * 约束：零 RN / Expo 依赖，供 App 与 `node --test` 共用。
 */
import {
  DECISION_LABELS,
  formatNasStarLabel,
  mapNasRatingToDecision,
  NAS_SCHEME_A_STARS,
  // @ts-ignore TS5097 (node --test ESM requires .ts specifier while tsconfig omits allowImportingTsExtensions)
} from './cullGroupingAndFilter.ts';
import type {
  CullAsset,
  CullDecision,
  CullDeckState,
  HistoryEntry,
  PendingMutation,
  QuickCapsule,
  SynologyPhotosSpace,
} from './types';

export type RetagActionTarget =
  | { kind: 'nas_star'; starRating: 0 | 1 | 3 | 4 | 5 }
  | {
      kind: 'local_decision';
      decision: 'keep' | 'trash' | 'favorite' | 'unreviewed';
      targetAlbumName?: string;
    };

export function createInitialDeckState(
  assets: CullAsset[],
  reviewedIds: Record<string, CullDecision> = {},
  pendingMutations: Record<string, PendingMutation> = {},
  sessionSkippedIds: string[] = [],
  initialIndex = 0,
): CullDeckState {
  const safeIndex =
    assets.length === 0
      ? 0
      : Math.min(Math.max(0, Math.floor(initialIndex) || 0), assets.length - 1);
  return {
    assets,
    currentIndex: safeIndex,
    reviewedIds: { ...reviewedIds },
    pendingMutations: { ...pendingMutations },
    sessionSkippedIds: [...sessionSkippedIds],
    history: [],
    zoomLocked: false,
    zoomScale: 1,
  };
}

export type DeckAction =
  | {
      type: 'DECIDE_CURRENT';
      decision: CullDecision;
      capsule?: QuickCapsule;
      batchId?: string;
      now?: number;
    }
  | { type: 'UNDO' }
  | { type: 'JUMP_TO_ASSET'; assetId: string }
  | { type: 'JUMP_TO_INDEX'; index: number }
  | { type: 'STEP_RELATIVE'; delta: number }
  | { type: 'RESCUE_PENDING'; assetId: string; batchId?: string }
  | { type: 'RESCUE_BATCH'; assetIds: string[]; batchId?: string }
  | { type: 'UPDATE_PENDING_STAR'; assetId: string; starRating: 1 | 3 | 4 | 5; now?: number }
  | {
      type: 'RETAG_ASSET';
      assetId: string;
      asset: CullAsset;
      target: RetagActionTarget;
      batchId?: string;
      now?: number;
    }
  | {
      type: 'RETAG_BATCH';
      items: ReadonlyArray<{
        assetId: string;
        asset: CullAsset;
        target: RetagActionTarget;
      }>;
      batchId?: string;
      advanceToIndex?: number;
      now?: number;
    }
  | { type: 'UNMARK_ASSET'; assetId: string; isNasCloudRated?: boolean; batchId?: string; now?: number }
  | { type: 'REMOVE_DELETED_ASSETS'; removedIds: string[] }
  | { type: 'TOGGLE_ZOOM_LOCK'; scale?: number }
  | { type: 'SET_ZOOM_LOCK'; locked: boolean; scale?: number }
  | { type: 'APPEND_ASSETS'; assets: CullAsset[] }
  | { type: 'PREPEND_ASSETS'; assets: CullAsset[] }
  | {
      type: 'MARK_MUTATIONS_CLOUD_SYNCED';
      syncedItems: {
        assetId: string;
        starRating: number;
        mutationCreatedAt: number;
      }[];
    }
  | {
      type: 'APPLY_REMOTE_SYNC_STATE';
      mergedSessionSkippedIds?: readonly string[];
      remotePendingRatings?: Record<
        string,
        {
          assetId: string;
          space: SynologyPhotosSpace;
          itemIds: number[];
          decision: CullDecision;
          rating: number;
          updatedAt: number;
        }
      >;
      clearedPendingByAssetId?: Record<string, number>;
    }
  | { type: 'COMMIT_PENDING_SUCCESS'; committedIds: string[] };

function applySingleRetagToState(
  state: CullDeckState,
  item: {
    assetId: string;
    asset: CullAsset;
    target: RetagActionTarget;
  },
  now: number,
  batchId?: string,
  prevIndexOverride?: number,
): CullDeckState {
  const { assetId, asset, target } = item;
  const deckAssetIdx = state.assets.findIndex((a) => a.id === assetId);
  const deckAsset = deckAssetIdx >= 0 ? state.assets[deckAssetIdx] : undefined;
  const prevPending = state.pendingMutations[assetId] ?? null;
  const prevDecision = state.reviewedIds[assetId];
  const prevSessionSkipped = state.sessionSkippedIds.includes(assetId);
  const prevAssetRating = deckAsset ? deckAsset.rating : asset.rating;
  const nextReviewed = { ...state.reviewedIds };
  const nextPending = { ...state.pendingMutations };
  const recordedPrevIndex = prevIndexOverride ?? state.currentIndex;
  const batchPatch = batchId ? { batchId } : {};

  if (target.kind === 'nas_star') {
    const rating = target.starRating;
    const effectiveAsset = deckAsset ?? prevPending?.asset ?? asset;
    if (rating === 0) {
      delete nextReviewed[assetId];
      const zeroPending: PendingMutation = {
        assetId,
        asset: effectiveAsset,
        decision: 'skip',
        starRating: 0,
        createdAt: now,
      };
      nextPending[assetId] = zeroPending;
      const nextAssets =
        deckAssetIdx >= 0
          ? state.assets.map((a, idx) => (idx === deckAssetIdx ? { ...a, rating: 0 } : a))
          : state.assets;
      return {
        ...state,
        assets: nextAssets,
        reviewedIds: nextReviewed,
        pendingMutations: nextPending,
        history: [
          ...state.history,
          {
            kind: 'retag',
            source: 'synology',
            ...batchPatch,
            assetId,
            assetFilename: effectiveAsset.filename,
            prevIndex: recordedPrevIndex,
            prevDecision,
            prevSessionSkipped,
            prevAssetRating,
            decision: 'skip',
            capsuleLabel: '0★ 未标星',
            starRating: 0,
            prevPending,
            newPending: zeroPending,
          },
        ],
      };
    }

    const nextDecision = mapNasRatingToDecision(rating);
    const nextLabel = formatNasStarLabel(rating);
    const updatedPending: PendingMutation = {
      assetId,
      asset: effectiveAsset,
      decision: nextDecision,
      starRating: rating,
      createdAt: now,
    };
    nextReviewed[assetId] = nextDecision;
    nextPending[assetId] = updatedPending;
    const nextSessionSkipped = prevSessionSkipped
      ? state.sessionSkippedIds.filter((id) => id !== assetId)
      : state.sessionSkippedIds;
    return {
      ...state,
      reviewedIds: nextReviewed,
      pendingMutations: nextPending,
      sessionSkippedIds: nextSessionSkipped,
      history: [
        ...state.history,
        {
          kind: 'retag',
          source: 'synology',
          ...batchPatch,
          assetId,
          assetFilename: effectiveAsset.filename,
          prevIndex: recordedPrevIndex,
          prevDecision,
          prevSessionSkipped,
          prevAssetRating,
          decision: nextDecision,
          capsuleLabel: nextLabel,
          starRating: rating,
          prevPending,
          newPending: updatedPending,
        },
      ],
    };
  }

  // local_decision: 支持在 keep / trash / favorite / unreviewed / 相册归类 间幂等互改
  const effectiveAsset = deckAsset ?? prevPending?.asset ?? asset;
  if (target.decision === 'unreviewed') {
    delete nextReviewed[assetId];
    delete nextPending[assetId];
    return {
      ...state,
      reviewedIds: nextReviewed,
      pendingMutations: nextPending,
      history: [
        ...state.history,
        {
          kind: 'rescue',
          source: effectiveAsset.source,
          ...batchPatch,
          assetId,
          assetFilename: effectiveAsset.filename,
          prevIndex: recordedPrevIndex,
          prevDecision,
          prevSessionSkipped,
          prevAssetRating,
          decision: undefined,
          capsuleLabel: '撤回未审',
          prevPending,
          newPending: null,
        },
      ],
    };
  }

  const nextDecision = target.decision;
  const targetAlbumName = target.targetAlbumName;
  nextReviewed[assetId] = nextDecision;
  const nextSessionSkipped = prevSessionSkipped
    ? state.sessionSkippedIds.filter((id) => id !== assetId)
    : state.sessionSkippedIds;

  let createdPending: PendingMutation | null = null;
  if (nextDecision === 'trash' || nextDecision === 'favorite' || Boolean(targetAlbumName)) {
    createdPending = {
      assetId,
      asset: effectiveAsset,
      decision: nextDecision,
      targetAlbumName,
      createdAt: now,
    };
    nextPending[assetId] = createdPending;
  } else {
    delete nextPending[assetId];
  }

  return {
    ...state,
    reviewedIds: nextReviewed,
    pendingMutations: nextPending,
    sessionSkippedIds: nextSessionSkipped,
    history: [
      ...state.history,
      {
        kind: 'retag',
        source: effectiveAsset.source,
        ...batchPatch,
        assetId,
        assetFilename: effectiveAsset.filename,
        prevIndex: recordedPrevIndex,
        prevDecision,
        prevSessionSkipped,
        prevAssetRating,
        decision: nextDecision,
        targetAlbumName,
        capsuleLabel: targetAlbumName
          ? `归入「${targetAlbumName}」`
          : DECISION_LABELS[nextDecision],
        prevPending,
        newPending: createdPending,
      },
    ],
  };
}

function applySingleUndoEntry(state: CullDeckState, last: HistoryEntry): CullDeckState {
  const nextReviewed = { ...state.reviewedIds };
  if (last.prevDecision !== undefined) {
    nextReviewed[last.assetId] = last.prevDecision;
  } else {
    delete nextReviewed[last.assetId];
  }
  const nextPending = { ...state.pendingMutations };
  if (last.prevPending) {
    nextPending[last.assetId] = last.prevPending;
  } else {
    delete nextPending[last.assetId];
  }
  let nextSessionSkipped = state.sessionSkippedIds;
  if (last.prevSessionSkipped) {
    if (!nextSessionSkipped.includes(last.assetId)) {
      nextSessionSkipped = [...nextSessionSkipped, last.assetId];
    }
  } else if (nextSessionSkipped.includes(last.assetId)) {
    nextSessionSkipped = nextSessionSkipped.filter((id) => id !== last.assetId);
  }
  let nextAssets = state.assets;
  const shouldRestoreNumericRating = typeof last.prevAssetRating === 'number';
  const shouldRestoreUndefinedRating =
    last.prevAssetRating === undefined &&
    'prevAssetRating' in last &&
    last.source === 'synology';
  if (shouldRestoreNumericRating || shouldRestoreUndefinedRating) {
    const assetIdx = state.assets.findIndex((a) => a.id === last.assetId);
    if (assetIdx >= 0 && state.assets[assetIdx].rating !== last.prevAssetRating) {
      nextAssets = state.assets.slice();
      nextAssets[assetIdx] = {
        ...nextAssets[assetIdx],
        rating: last.prevAssetRating,
      };
    }
  }
  return {
    ...state,
    assets: nextAssets,
    currentIndex: last.prevIndex,
    reviewedIds: nextReviewed,
    pendingMutations: nextPending,
    sessionSkippedIds: nextSessionSkipped,
    history: state.history.slice(0, -1),
  };
}

export function cullDeckReducer(state: CullDeckState, action: DeckAction): CullDeckState {
  switch (action.type) {
    case 'DECIDE_CURRENT': {
      const current = state.assets[state.currentIndex];
      if (!current) return state;

      const prevPending = state.pendingMutations[current.id] ?? null;
      const prevDecision = state.reviewedIds[current.id];
      const prevSessionSkipped = state.sessionSkippedIds.includes(current.id);
      const nextReviewed = { ...state.reviewedIds };
      const nextPending = { ...state.pendingMutations };
      const batchPatch = action.batchId ? { batchId: action.batchId } : {};

      // D4：下滑跳过
      // - 若当前卡片已具备有效决策或星标草稿（非 skip 且非 0★ 撤标），下滑严格保持原标记不变，仅推进游标到下一张，绝不静默清空用户已打的星标或决策；
      // - 若当前卡片尚未标记，则记入内存 sessionSkippedIds，重进范围或回看未审时自然复现。
      if (action.decision === 'skip') {
        const hasActivePendingMark =
          prevPending !== null &&
          prevPending.decision !== 'skip' &&
          prevPending.starRating !== 0;
        const hasActiveReviewedMark =
          prevDecision !== undefined && prevDecision !== 'skip';
        const hasActiveMark = hasActivePendingMark || hasActiveReviewedMark;

        if (hasActiveMark) {
          return {
            ...state,
            currentIndex: Math.min(state.currentIndex + 1, state.assets.length),
            history: [
              ...state.history,
              {
                kind: 'decide',
                source: current.source,
                ...batchPatch,
                assetId: current.id,
                assetFilename: current.filename,
                prevIndex: state.currentIndex,
                prevDecision,
                prevSessionSkipped,
                prevAssetRating: current.rating,
                decision: 'skip',
                capsuleLabel: '保持已标 · 跳过',
                prevPending,
                newPending: prevPending,
              },
            ],
          };
        }

        delete nextReviewed[current.id];
        delete nextPending[current.id];
        const nextSessionSkipped = prevSessionSkipped
          ? state.sessionSkippedIds
          : [...state.sessionSkippedIds, current.id];

        return {
          ...state,
          currentIndex: Math.min(state.currentIndex + 1, state.assets.length),
          reviewedIds: nextReviewed,
          pendingMutations: nextPending,
          sessionSkippedIds: nextSessionSkipped,
          history: [
            ...state.history,
            {
              kind: 'decide',
              source: current.source,
              ...batchPatch,
              assetId: current.id,
              assetFilename: current.filename,
              prevIndex: state.currentIndex,
              prevDecision,
              prevSessionSkipped,
              prevAssetRating: current.rating,
              decision: 'skip',
              prevPending,
              newPending: null,
            },
          ],
        };
      }

      const nextSessionSkipped = prevSessionSkipped
        ? state.sessionSkippedIds.filter((id) => id !== current.id)
        : state.sessionSkippedIds;
      nextReviewed[current.id] = action.decision;

      let createdPending: PendingMutation | null = null;
      let resolvedStarRating = action.capsule?.starRating;
      let resolvedCapsuleLabel = action.capsule?.label;

      if (current.source === 'synology') {
        // D2 NAS 方案 A：左滑=1★淘汰，右滑=3★入库，上滑=5★精选，快捷胶囊=对应星标
        if (typeof resolvedStarRating !== 'number') {
          const mapped = NAS_SCHEME_A_STARS[action.decision];
          resolvedStarRating = mapped.starRating;
          resolvedCapsuleLabel = resolvedCapsuleLabel ?? mapped.label;
        } else if (!resolvedCapsuleLabel) {
          resolvedCapsuleLabel = formatNasStarLabel(resolvedStarRating);
        }
        createdPending = {
          assetId: current.id,
          asset: current,
          decision: action.decision,
          starRating: resolvedStarRating,
          createdAt: action.now ?? Date.now(),
        };
        nextPending[current.id] = createdPending;
      } else {
        const needsCommit =
          action.decision === 'trash' ||
          action.decision === 'favorite' ||
          Boolean(action.capsule?.targetAlbumName) ||
          typeof action.capsule?.starRating === 'number';

        if (needsCommit) {
          createdPending = {
            assetId: current.id,
            asset: current,
            decision: action.decision,
            targetAlbumName: action.capsule?.targetAlbumName,
            starRating: action.capsule?.starRating,
            createdAt: action.now ?? Date.now(),
          };
          nextPending[current.id] = createdPending;
        } else {
          delete nextPending[current.id];
        }
      }

      return {
        ...state,
        currentIndex: Math.min(state.currentIndex + 1, state.assets.length),
        reviewedIds: nextReviewed,
        pendingMutations: nextPending,
        sessionSkippedIds: nextSessionSkipped,
        history: [
          ...state.history,
          {
            kind: 'decide',
            source: current.source,
            ...batchPatch,
            assetId: current.id,
            assetFilename: current.filename,
            prevIndex: state.currentIndex,
            prevDecision,
            prevSessionSkipped,
            prevAssetRating: current.rating,
            decision: action.decision,
            capsuleLabel: resolvedCapsuleLabel,
            targetAlbumName: action.capsule?.targetAlbumName,
            starRating: resolvedStarRating,
            prevPending,
            newPending: createdPending,
          },
        ],
      };
    }

    case 'UNDO': {
      const last = state.history[state.history.length - 1];
      if (!last) return state;
      const targetBatchId = last.batchId;
      if (!targetBatchId) {
        return applySingleUndoEntry(state, last);
      }
      let nextState = state;
      while (nextState.history.length > 0) {
        const tail = nextState.history[nextState.history.length - 1];
        if (!tail || tail.batchId !== targetBatchId) break;
        nextState = applySingleUndoEntry(nextState, tail);
      }
      return nextState;
    }

    case 'JUMP_TO_ASSET': {
      const idx = state.assets.findIndex((a) => a.id === action.assetId);
      if (idx < 0) return state;
      return { ...state, currentIndex: idx };
    }

    case 'JUMP_TO_INDEX': {
      if (state.assets.length === 0) return state;
      const safeIdx = Math.min(Math.max(0, Math.floor(action.index) || 0), state.assets.length - 1);
      if (safeIdx === state.currentIndex) return state;
      return { ...state, currentIndex: safeIdx };
    }

    case 'STEP_RELATIVE': {
      if (state.assets.length === 0) return state;
      const maxIndex = Math.max(0, state.assets.length - 1);
      const nextIdx = Math.min(maxIndex, Math.max(0, state.currentIndex + action.delta));
      if (nextIdx === state.currentIndex) return state;
      return { ...state, currentIndex: nextIdx };
    }

    case 'RESCUE_PENDING': {
      const prevPending = state.pendingMutations[action.assetId];
      if (!prevPending) return state;
      const prevDecision = state.reviewedIds[action.assetId];
      const deckAsset = state.assets.find((a) => a.id === action.assetId);
      const prevAssetRating = deckAsset ? deckAsset.rating : prevPending.asset.rating;
      const nextPending = { ...state.pendingMutations };
      delete nextPending[action.assetId];
      const nextReviewed = { ...state.reviewedIds };
      const isSynology = prevPending.asset.source === 'synology';
      if (isSynology) {
        if ((prevPending.asset.rating ?? 0) > 0) {
          nextReviewed[action.assetId] = mapNasRatingToDecision(prevPending.asset.rating ?? 0);
        } else {
          delete nextReviewed[action.assetId];
        }
      } else {
        nextReviewed[action.assetId] = 'keep';
      }
      return {
        ...state,
        reviewedIds: nextReviewed,
        pendingMutations: nextPending,
        history: [
          ...state.history,
          {
            kind: 'rescue',
            source: prevPending.asset.source,
            ...(action.batchId ? { batchId: action.batchId } : {}),
            assetId: action.assetId,
            assetFilename: prevPending.asset.filename,
            prevIndex: state.currentIndex,
            prevDecision,
            prevAssetRating,
            decision: isSynology ? undefined : 'keep',
            prevPending,
            newPending: null,
          },
        ],
      };
    }

    case 'RESCUE_BATCH': {
      const validIds = action.assetIds.filter((id) => Boolean(state.pendingMutations[id]));
      if (validIds.length === 0) return state;
      const nextPending = { ...state.pendingMutations };
      const nextReviewed = { ...state.reviewedIds };
      const addedHistory: HistoryEntry[] = [];
      const batchPatch = action.batchId ? { batchId: action.batchId } : {};
      for (const id of validIds) {
        const prevPending = nextPending[id];
        if (!prevPending) continue;
        const prevDecision = nextReviewed[id];
        const deckAsset = state.assets.find((a) => a.id === id);
        const prevAssetRating = deckAsset ? deckAsset.rating : prevPending.asset.rating;
        delete nextPending[id];
        const isSynology = prevPending.asset.source === 'synology';
        if (isSynology) {
          if ((prevPending.asset.rating ?? 0) > 0) {
            nextReviewed[id] = mapNasRatingToDecision(prevPending.asset.rating ?? 0);
          } else {
            delete nextReviewed[id];
          }
        } else {
          nextReviewed[id] = 'keep';
        }
        addedHistory.push({
          kind: 'rescue',
          source: prevPending.asset.source,
          ...batchPatch,
          assetId: id,
          assetFilename: prevPending.asset.filename,
          prevIndex: state.currentIndex,
          prevDecision,
          prevAssetRating,
          decision: isSynology ? undefined : 'keep',
          prevPending,
          newPending: null,
        });
      }
      return {
        ...state,
        reviewedIds: nextReviewed,
        pendingMutations: nextPending,
        history: [...state.history, ...addedHistory],
      };
    }

    case 'UPDATE_PENDING_STAR': {
      const prevPending = state.pendingMutations[action.assetId];
      if (!prevPending || prevPending.starRating === action.starRating) return state;
      const deckAsset = state.assets.find((a) => a.id === action.assetId);
      const prevAssetRating = deckAsset ? deckAsset.rating : prevPending.asset.rating;
      const nextDecision = mapNasRatingToDecision(action.starRating);
      const nextLabel = formatNasStarLabel(action.starRating);
      const updatedPending: PendingMutation = {
        ...prevPending,
        decision: nextDecision,
        starRating: action.starRating,
        createdAt: action.now ?? prevPending.createdAt,
      };
      return {
        ...state,
        reviewedIds: {
          ...state.reviewedIds,
          [action.assetId]: nextDecision,
        },
        pendingMutations: {
          ...state.pendingMutations,
          [action.assetId]: updatedPending,
        },
        history: [
          ...state.history,
          {
            kind: 'retag',
            source: prevPending.asset.source,
            assetId: action.assetId,
            assetFilename: prevPending.asset.filename,
            prevIndex: state.currentIndex,
            prevDecision: state.reviewedIds[action.assetId],
            prevAssetRating,
            decision: nextDecision,
            capsuleLabel: nextLabel,
            starRating: action.starRating,
            prevPending,
            newPending: updatedPending,
          },
        ],
      };
    }

    case 'RETAG_ASSET': {
      const now = action.now ?? Date.now();
      return applySingleRetagToState(
        state,
        {
          assetId: action.assetId,
          asset: action.asset,
          target: action.target,
        },
        now,
        action.batchId,
      );
    }

    case 'RETAG_BATCH': {
      if (action.items.length === 0) return state;
      const now = action.now ?? Date.now();
      const effectiveBatchId = action.batchId ?? `retag-batch-${now}`;
      const originIndex = state.currentIndex;
      let nextState = state;
      for (const item of action.items) {
        nextState = applySingleRetagToState(
          nextState,
          item,
          now,
          effectiveBatchId,
          originIndex,
        );
      }
      if (typeof action.advanceToIndex === 'number' && Number.isFinite(action.advanceToIndex)) {
        const clamped = Math.min(
          Math.max(0, Math.floor(action.advanceToIndex)),
          nextState.assets.length,
        );
        if (clamped !== nextState.currentIndex) {
          nextState = { ...nextState, currentIndex: clamped };
        }
      }
      return nextState;
    }

    case 'UNMARK_ASSET': {
      const { assetId } = action;
      const deckAssetIdx = state.assets.findIndex((a) => a.id === assetId);
      const deckAsset = deckAssetIdx >= 0 ? state.assets[deckAssetIdx] : undefined;
      const prevPending = state.pendingMutations[assetId] ?? null;
      const prevDecision = state.reviewedIds[assetId];
      const prevSessionSkipped = state.sessionSkippedIds.includes(assetId);
      const prevAssetRating = deckAsset ? deckAsset.rating : prevPending?.asset.rating;
      const effectiveAsset = deckAsset ?? prevPending?.asset;
      const isCloudRated =
        action.isNasCloudRated !== undefined
          ? action.isNasCloudRated
          : Boolean(effectiveAsset && effectiveAsset.source === 'synology' && (effectiveAsset.rating ?? 0) > 0);
      const shouldWriteZeroPending = isCloudRated && Boolean(effectiveAsset);

      if (!prevPending && prevDecision === undefined && !prevSessionSkipped && !shouldWriteZeroPending) {
        return state;
      }

      const nextReviewed = { ...state.reviewedIds };
      delete nextReviewed[assetId];
      const nextPending = { ...state.pendingMutations };
      const nextSessionSkipped = prevSessionSkipped
        ? state.sessionSkippedIds.filter((id) => id !== assetId)
        : state.sessionSkippedIds;
      let nextAssets = state.assets;
      let createdPending: PendingMutation | null = null;

      if (shouldWriteZeroPending && effectiveAsset) {
        createdPending = {
          assetId,
          asset: effectiveAsset,
          decision: 'skip',
          starRating: 0,
          createdAt: action.now ?? Date.now(),
        };
        nextPending[assetId] = createdPending;
        if (deckAssetIdx >= 0 && state.assets[deckAssetIdx].rating !== 0) {
          nextAssets = state.assets.map((a, idx) =>
            idx === deckAssetIdx ? { ...a, rating: 0 } : a,
          );
        }
      } else {
        delete nextPending[assetId];
      }

      return {
        ...state,
        assets: nextAssets,
        reviewedIds: nextReviewed,
        pendingMutations: nextPending,
        sessionSkippedIds: nextSessionSkipped,
        history: [
          ...state.history,
          {
            kind: 'rescue',
            source: effectiveAsset?.source ?? 'local',
            ...(action.batchId ? { batchId: action.batchId } : {}),
            assetId,
            assetFilename: effectiveAsset?.filename ?? assetId,
            prevIndex: state.currentIndex,
            prevDecision,
            prevSessionSkipped,
            prevAssetRating,
            decision: shouldWriteZeroPending ? 'skip' : undefined,
            starRating: shouldWriteZeroPending ? 0 : undefined,
            capsuleLabel: shouldWriteZeroPending ? '0★ 未标星' : undefined,
            prevPending,
            newPending: createdPending,
          },
        ],
      };
    }

    case 'REMOVE_DELETED_ASSETS': {
      if (action.removedIds.length === 0) return state;
      const removedSet = new Set(action.removedIds);
      let shiftBeforeCurrent = 0;
      for (let i = 0; i < state.currentIndex && i < state.assets.length; i += 1) {
        if (removedSet.has(state.assets[i].id)) {
          shiftBeforeCurrent += 1;
        }
      }
      const nextAssets = state.assets.filter((a) => !removedSet.has(a.id));
      const nextIndex = Math.max(
        0,
        Math.min(state.currentIndex - shiftBeforeCurrent, nextAssets.length),
      );
      return {
        ...state,
        assets: nextAssets,
        currentIndex: nextIndex,
      };
    }

    case 'TOGGLE_ZOOM_LOCK': {
      const nextLock = !state.zoomLocked;
      return {
        ...state,
        zoomLocked: nextLock,
        zoomScale: nextLock ? (action.scale ?? 2.4) : 1,
      };
    }

    case 'SET_ZOOM_LOCK': {
      return {
        ...state,
        zoomLocked: action.locked,
        zoomScale: action.locked ? (action.scale ?? 2.5) : 1,
      };
    }

    case 'APPEND_ASSETS': {
      if (action.assets.length === 0) return state;
      const existingIds = new Set(state.assets.map((a) => a.id));
      const fresh = action.assets.filter((a) => !existingIds.has(a.id));
      if (fresh.length === 0) return state;
      return {
        ...state,
        assets: [...state.assets, ...fresh],
      };
    }

    case 'PREPEND_ASSETS': {
      if (action.assets.length === 0) return state;
      const existingIds = new Set(state.assets.map((a) => a.id));
      const fresh: CullAsset[] = [];
      for (const asset of action.assets) {
        if (existingIds.has(asset.id)) continue;
        existingIds.add(asset.id);
        fresh.push(asset);
      }
      if (fresh.length === 0) return state;
      return {
        ...state,
        assets: [...fresh, ...state.assets],
        currentIndex: state.currentIndex + fresh.length,
      };
    }

    case 'MARK_MUTATIONS_CLOUD_SYNCED': {
      if (action.syncedItems.length === 0) return state;
      const syncedById = new Map<
        string,
        { assetId: string; starRating: number; mutationCreatedAt: number }
      >();
      for (const item of action.syncedItems) {
        const prev = syncedById.get(item.assetId);
        if (!prev || item.mutationCreatedAt >= prev.mutationCreatedAt) {
          syncedById.set(item.assetId, item);
        }
      }

      const nextPending = { ...state.pendingMutations };
      const ratingUpdates = new Map<string, number>();
      let pendingChanged = false;

      for (const item of syncedById.values()) {
        const curPending = state.pendingMutations[item.assetId];
        const matchesSynced =
          curPending !== undefined &&
          curPending.starRating === item.starRating &&
          curPending.createdAt <= item.mutationCreatedAt;
        if (matchesSynced) {
          delete nextPending[item.assetId];
          pendingChanged = true;
        }
        if (!curPending || matchesSynced) {
          ratingUpdates.set(item.assetId, item.starRating);
        }
      }

      let assetsChanged = false;
      let nextAssets = state.assets;
      if (ratingUpdates.size > 0) {
        nextAssets = state.assets.map((asset) => {
          const nextRating = ratingUpdates.get(asset.id);
          if (nextRating === undefined || asset.rating === nextRating) {
            return asset;
          }
          assetsChanged = true;
          return { ...asset, rating: nextRating };
        });
      }

      if (!pendingChanged && !assetsChanged) return state;
      return {
        ...state,
        assets: assetsChanged ? nextAssets : state.assets,
        pendingMutations: pendingChanged ? nextPending : state.pendingMutations,
      };
    }

    case 'APPLY_REMOTE_SYNC_STATE': {
      let nextPending = state.pendingMutations;
      let nextReviewed = state.reviewedIds;
      let nextSkipped = state.sessionSkippedIds;
      let changed = false;

      const ensureMutableMaps = () => {
        if (!changed) {
          nextPending = { ...state.pendingMutations };
          nextReviewed = { ...state.reviewedIds };
        }
      };

      const deckAssetsById = new Map(state.assets.map((a) => [a.id, a] as const));

      if (action.clearedPendingByAssetId) {
        for (const [assetId, clearedAt] of Object.entries(action.clearedPendingByAssetId)) {
          const curPending = nextPending[assetId];
          if (curPending && clearedAt >= curPending.createdAt) {
            ensureMutableMaps();
            delete nextPending[assetId];
            const deckAsset = deckAssetsById.get(assetId);
            if (deckAsset && (deckAsset.rating ?? 0) > 0) {
              nextReviewed[assetId] = mapNasRatingToDecision(deckAsset.rating ?? 0);
            } else {
              delete nextReviewed[assetId];
            }
            changed = true;
          }
        }
      }

      if (action.remotePendingRatings) {
        for (const [assetId, draft] of Object.entries(action.remotePendingRatings)) {
          if (!assetId.startsWith('syno:')) continue;
          const curPending = nextPending[assetId];
          if (curPending && curPending.createdAt >= draft.updatedAt) {
            const realAsset = deckAssetsById.get(assetId);
            if (realAsset && !curPending.asset.uri) {
              ensureMutableMaps();
              nextPending[assetId] = { ...curPending, asset: realAsset };
              changed = true;
            }
            continue;
          }
          const realAsset = deckAssetsById.get(assetId);
          const fallbackAsset: CullAsset = realAsset ?? {
            id: assetId,
            source: 'synology',
            mediaType: 'photo',
            filename: draft.itemIds[0] ? `NAS #${draft.itemIds[0]}` : assetId,
            uri: '',
            width: 0,
            height: 0,
            createdAt: draft.updatedAt,
            fileSize: 0,
            synologyItemIds: [...draft.itemIds],
            rating: 0,
          };
          ensureMutableMaps();
          nextPending[assetId] = {
            assetId,
            asset: fallbackAsset,
            decision: draft.decision,
            starRating: draft.rating,
            createdAt: draft.updatedAt,
          };
          if (draft.rating === 0 || draft.decision === 'skip') {
            delete nextReviewed[assetId];
          } else {
            nextReviewed[assetId] = draft.decision;
          }
          changed = true;
        }
      }

      if (action.mergedSessionSkippedIds && action.mergedSessionSkippedIds.length > 0) {
        const existingSkippedSet = new Set(state.sessionSkippedIds);
        const additions: string[] = [];
        for (const id of action.mergedSessionSkippedIds) {
          if (!id || existingSkippedSet.has(id)) continue;
          if (id in nextReviewed || id in nextPending) continue;
          existingSkippedSet.add(id);
          additions.push(id);
        }
        if (additions.length > 0) {
          nextSkipped = [...state.sessionSkippedIds, ...additions];
          changed = true;
        }
      }

      if (changed && nextSkipped.length > 0) {
        const filteredSkips = nextSkipped.filter(
          (id) => !(id in nextReviewed) && !(id in nextPending),
        );
        if (filteredSkips.length !== nextSkipped.length) {
          nextSkipped = filteredSkips;
        }
      }

      if (!changed) return state;
      return {
        ...state,
        pendingMutations: nextPending,
        reviewedIds: nextReviewed,
        sessionSkippedIds: nextSkipped,
      };
    }

    case 'COMMIT_PENDING_SUCCESS': {
      const committed = new Set(action.committedIds);
      const nextPending = { ...state.pendingMutations };
      for (const id of committed) delete nextPending[id];
      return {
        ...state,
        pendingMutations: nextPending,
        history: state.history.filter((entry) => !committed.has(entry.assetId)),
      };
    }

    default:
      return state;
  }
}

export function reconcileReviewedIds(
  outerReviewed: Record<string, CullDecision>,
  deckAssets: readonly CullAsset[],
  deckReviewed: Record<string, CullDecision>,
): Record<string, CullDecision> {
  const next: Record<string, CullDecision> = { ...outerReviewed };
  for (const asset of deckAssets) {
    if (asset.id in deckReviewed) {
      next[asset.id] = deckReviewed[asset.id];
    } else {
      delete next[asset.id];
    }
  }
  for (const [assetId, decision] of Object.entries(deckReviewed)) {
    next[assetId] = decision;
  }
  return next;
}

/**
 * 计算应落盘到 `local_reviewed_v2` 的本机已审表。
 */
export function reconcileLocalPersistedReviewedIds(
  outerLocalReviewed: Record<string, CullDecision>,
  deckAssets: readonly CullAsset[],
  deckReviewed: Record<string, CullDecision>,
  deckPending: Record<string, PendingMutation>,
): Record<string, CullDecision> {
  const next: Record<string, CullDecision> = { ...outerLocalReviewed };
  for (const asset of deckAssets) {
    if (asset.source !== 'local') continue;
    const dec = deckReviewed[asset.id];
    if (dec && dec !== 'skip' && !(asset.id in deckPending)) {
      next[asset.id] = dec;
    } else {
      delete next[asset.id];
    }
  }
  for (const [assetId, decision] of Object.entries(deckReviewed)) {
    if (assetId.startsWith('syno:') || assetId.startsWith('demo-')) continue;
    if (decision !== 'skip' && !(assetId in deckPending)) {
      next[assetId] = decision;
    } else {
      delete next[assetId];
    }
  }
  for (const pendingId of Object.keys(deckPending)) {
    delete next[pendingId];
  }
  return next;
}
