/**
 * 相册整理纯函数状态机与同词干成组引擎（无 RN 运行时依赖，供 App 与 node --test 共用）。
 */
import type {
  CullAsset,
  CullDecision,
  CullDeckState,
  CullScopeId,
  HistoryEntry,
  PendingMutation,
  QuickCapsule,
  SynologyRawItem,
} from './types';

const RAW_EXTS = new Set(['.arw', '.cr2', '.cr3', '.dng', '.raf', '.nef']);
const PHOTO_EXTS = new Set(['.jpg', '.jpeg', '.hif', '.heic', '.heif', '.png', '.tif', '.tiff']);
const VIDEO_EXTS = new Set(['.mp4', '.mov', '.mts', '.m4v']);
const SIDECAR_EXTS = new Set(['.xml', '.aae', '.xmp']);

export function normalizePhotoStem(filename: string): {
  stem: string;
  ext: string;
  kind: 'raw' | 'photo' | 'video' | 'sidecar' | 'other';
} {
  const trimmed = filename.trim();
  const dotIdx = trimmed.lastIndexOf('.');
  const rawStem = dotIdx > 0 ? trimmed.slice(0, dotIdx) : trimmed;
  const ext = dotIdx > 0 ? trimmed.slice(dotIdx).toLowerCase() : '';

  let stem = rawStem.normalize('NFC');
  let kind: 'raw' | 'photo' | 'video' | 'sidecar' | 'other' = 'other';

  if (RAW_EXTS.has(ext)) {
    kind = 'raw';
  } else if (PHOTO_EXTS.has(ext)) {
    kind = 'photo';
  } else if (VIDEO_EXTS.has(ext)) {
    kind = 'video';
  } else if (SIDECAR_EXTS.has(ext)) {
    kind = 'sidecar';
    if (ext === '.xml' && /M01$/i.test(stem) && stem.length > 3) {
      stem = stem.slice(0, -3);
    }
  }

  return { stem: stem.toLowerCase(), ext, kind };
}

export function groupSynologyStemAssets(items: SynologyRawItem[]): CullAsset[] {
  const groups = new Map<
    string,
    {
      displayStem: string;
      raws: SynologyRawItem[];
      photos: SynologyRawItem[];
      videos: SynologyRawItem[];
      sidecars: SynologyRawItem[];
      all: SynologyRawItem[];
    }
  >();

  for (const item of items) {
    const parsed = normalizePhotoStem(item.filename);
    const key = parsed.stem || String(item.id);
    let bucket = groups.get(key);
    if (!bucket) {
      const dotIdx = item.filename.lastIndexOf('.');
      const baseStem = dotIdx > 0 ? item.filename.slice(0, dotIdx) : item.filename;
      bucket = {
        displayStem: parsed.kind === 'sidecar' ? baseStem.replace(/M01$/i, '') : baseStem,
        raws: [],
        photos: [],
        videos: [],
        sidecars: [],
        all: [],
      };
      groups.set(key, bucket);
    }
    bucket.all.push(item);
    if (parsed.kind === 'raw') bucket.raws.push(item);
    else if (parsed.kind === 'photo') bucket.photos.push(item);
    else if (parsed.kind === 'video') bucket.videos.push(item);
    else if (parsed.kind === 'sidecar') bucket.sidecars.push(item);
  }

  const assets: CullAsset[] = [];
  for (const [stemKey, bucket] of groups.entries()) {
    const primary =
      bucket.photos[0] ?? bucket.videos[0] ?? bucket.raws[0] ?? bucket.sidecars[0] ?? bucket.all[0];
    if (!primary) continue;

    const badges: string[] = [];
    if (bucket.raws.length > 0 && bucket.photos.length > 0) badges.push('RAW+JPG');
    else if (bucket.raws.length > 0) badges.push('单RAW');
    if (bucket.videos.length > 0 && bucket.sidecars.length > 0) badges.push('MP4+XML');
    else if (bucket.sidecars.length > 0 && bucket.videos.length === 0 && bucket.photos.length === 0) {
      badges.push('孤立侧车');
    }

    const totalSize = bucket.all.reduce((acc, it) => acc + Math.max(0, it.filesize || 0), 0);
    const maxRating = bucket.all.reduce((acc, it) => Math.max(acc, it.rating ?? 0), 0);
    const focusPoint = bucket.all.find((it) => it.focusPoint)?.focusPoint;

    assets.push({
      id: `syno:${stemKey}:${primary.id}`,
      source: 'synology',
      mediaType: bucket.videos.length > 0 && bucket.photos.length === 0 ? 'video' : 'photo',
      filename: primary.filename,
      uri: primary.thumbnailUri,
      width: primary.width ?? 1600,
      height: primary.height ?? 1067,
      createdAt: (primary.time || 0) * 1000,
      fileSize: totalSize,
      groupStem: bucket.displayStem,
      sidecarBadges: badges,
      synologyItemIds: bucket.all.map((it) => it.id),
      rating: maxRating,
      focusPoint,
      subtitle: primary.folderPath ?? '/camera',
    });
  }

  return assets.sort((a, b) => b.createdAt - a.createdAt);
}

export function clusterBurstAssets(assets: CullAsset[], gapMs = 3000): CullAsset[] {
  if (assets.length === 0) return [];
  const sorted = [...assets].sort((a, b) => a.createdAt - b.createdAt);
  const clusters: CullAsset[][] = [];
  let current: CullAsset[] = [sorted[0]];

  for (let i = 1; i < sorted.length; i += 1) {
    const prev = sorted[i - 1];
    const item = sorted[i];
    if (
      item.mediaType === 'photo' &&
      prev.mediaType === 'photo' &&
      Math.abs(item.createdAt - prev.createdAt) <= gapMs
    ) {
      current.push(item);
    } else {
      clusters.push(current);
      current = [item];
    }
  }
  clusters.push(current);

  const annotatedById = new Map<string, CullAsset>();
  let groupSeq = 1;
  for (const cluster of clusters) {
    if (cluster.length >= 2) {
      const burstGroupId = `burst-${groupSeq}`;
      groupSeq += 1;
      cluster.forEach((item, idx) => {
        annotatedById.set(item.id, {
          ...item,
          burstGroupId,
          burstIndex: idx + 1,
          burstTotal: cluster.length,
        });
      });
    } else {
      annotatedById.set(cluster[0].id, cluster[0]);
    }
  }

  return assets.map((a) => annotatedById.get(a.id) ?? a);
}

export function filterAssetsByScope(
  assets: CullAsset[],
  scope: CullScopeId,
  reviewedIds: Record<string, CullDecision> = {},
  options: { blindboxLimit?: number; randomFn?: () => number } = {},
): CullAsset[] {
  const unreviewed = assets.filter((a) => !(a.id in reviewedIds));
  if (scope === 'all') return unreviewed;
  if (scope === 'screenshots') return unreviewed.filter((a) => Boolean(a.isScreenshot));
  if (scope === 'videos') return unreviewed.filter((a) => a.mediaType === 'video');
  if (scope === 'bursts') return unreviewed.filter((a) => Boolean(a.burstGroupId));
  if (scope === 'nas_folder') return unreviewed.filter((a) => a.source === 'synology');
  if (scope === 'blindbox30') {
    const limit = options.blindboxLimit ?? 30;
    const rnd = options.randomFn ?? Math.random;
    const pool = [...unreviewed];
    for (let i = pool.length - 1; i > 0; i -= 1) {
      const j = Math.floor(rnd() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    return pool.slice(0, limit);
  }
  return unreviewed;
}

export function createInitialDeckState(
  assets: CullAsset[],
  reviewedIds: Record<string, CullDecision> = {},
  pendingMutations: Record<string, PendingMutation> = {},
): CullDeckState {
  return {
    assets,
    currentIndex: 0,
    reviewedIds: { ...reviewedIds },
    pendingMutations: { ...pendingMutations },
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
      now?: number;
    }
  | { type: 'UNDO' }
  | { type: 'JUMP_TO_ASSET'; assetId: string }
  | { type: 'RESCUE_PENDING'; assetId: string }
  | { type: 'TOGGLE_ZOOM_LOCK'; scale?: number }
  | { type: 'COMMIT_PENDING_SUCCESS'; committedIds: string[] };

export function cullDeckReducer(state: CullDeckState, action: DeckAction): CullDeckState {
  switch (action.type) {
    case 'DECIDE_CURRENT': {
      const current = state.assets[state.currentIndex];
      if (!current) return state;

      const prevPending = state.pendingMutations[current.id] ?? null;
      const prevDecision = state.reviewedIds[current.id];
      const nextReviewed = { ...state.reviewedIds, [current.id]: action.decision };
      const nextPending = { ...state.pendingMutations };

      let createdPending: PendingMutation | null = null;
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

      return {
        ...state,
        currentIndex: Math.min(state.currentIndex + 1, state.assets.length),
        reviewedIds: nextReviewed,
        pendingMutations: nextPending,
        history: [
          ...state.history,
          {
            kind: 'decide',
            assetId: current.id,
            assetFilename: current.filename,
            prevIndex: state.currentIndex,
            prevDecision,
            decision: action.decision,
            capsuleLabel: action.capsule?.label,
            targetAlbumName: action.capsule?.targetAlbumName,
            starRating: action.capsule?.starRating,
            prevPending,
            newPending: createdPending,
          },
        ],
      };
    }

    case 'UNDO': {
      const last = state.history[state.history.length - 1];
      if (!last) return state;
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
      return {
        ...state,
        currentIndex: last.prevIndex,
        reviewedIds: nextReviewed,
        pendingMutations: nextPending,
        history: state.history.slice(0, -1),
      };
    }

    case 'JUMP_TO_ASSET': {
      const idx = state.assets.findIndex((a) => a.id === action.assetId);
      if (idx < 0) return state;
      return { ...state, currentIndex: idx };
    }

    case 'RESCUE_PENDING': {
      const prevPending = state.pendingMutations[action.assetId];
      if (!prevPending) return state;
      const prevDecision = state.reviewedIds[action.assetId];
      const nextPending = { ...state.pendingMutations };
      delete nextPending[action.assetId];
      return {
        ...state,
        reviewedIds: { ...state.reviewedIds, [action.assetId]: 'keep' },
        pendingMutations: nextPending,
        history: [
          ...state.history,
          {
            kind: 'rescue',
            assetId: action.assetId,
            assetFilename: prevPending.asset.filename,
            prevIndex: state.currentIndex,
            prevDecision,
            decision: 'keep',
            prevPending,
            newPending: null,
          },
        ],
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

const DECISION_LABELS: Record<CullDecision, string> = {
  trash: '待删',
  keep: '保留',
  favorite: '精选',
  skip: '跳过',
};

export function formatLastActionLabel(entry: HistoryEntry): string {
  const suffix = entry.assetFilename ? ` · ${entry.assetFilename}` : '';
  if (entry.kind === 'rescue') {
    return `已救回${suffix}`;
  }
  if (entry.targetAlbumName) {
    return `归入「${entry.targetAlbumName}」${suffix}`;
  }
  if (typeof entry.starRating === 'number') {
    const label = entry.capsuleLabel || `${entry.starRating}★`;
    return `${label}${suffix}`;
  }
  if (entry.capsuleLabel) {
    return `${entry.capsuleLabel}${suffix}`;
  }
  const decisionLabel = entry.decision ? DECISION_LABELS[entry.decision] : '已处理';
  return `${decisionLabel}${suffix}`;
}
