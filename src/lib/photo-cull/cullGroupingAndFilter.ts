/**
 * 相册滑卡整理领域模块 1：RAW+JPG/MP4+XML 同词干成组、3s 连拍聚类与作用域筛选纯函数。
 * 约束：零 RN / Expo 依赖，供 App 与 `node --test` 共用。
 */
import type {
  CullAsset,
  CullDecision,
  CullScopeId,
  CullSortOrder,
  MonthSliceSummary,
  NasRatingFilter,
  PendingMutation,
  SynologyPhotosSpace,
  SynologyRawItem,
} from './types';

export const DEFAULT_FAVORITE_ALBUM = '光筛精选';

export const DECISION_LABELS: Record<CullDecision, string> = {
  trash: '待删',
  keep: '保留',
  favorite: '精选',
  skip: '跳过',
};

export const NAS_SCHEME_A_STARS: Record<
  Exclude<CullDecision, 'skip'>,
  { starRating: 1 | 3 | 5; label: string }
> = {
  trash: { starRating: 1, label: '1★ 淘汰' },
  keep: { starRating: 3, label: '3★ 入库' },
  favorite: { starRating: 5, label: '5★ 精选' },
};

export function formatNasStarLabel(starRating?: number): string {
  switch (starRating) {
    case 1:
      return '1★ 淘汰';
    case 2:
      return '2★ 待定';
    case 3:
      return '3★ 入库';
    case 4:
      return '4★ 优选';
    case 5:
      return '5★ 精选';
    default:
      return typeof starRating === 'number' && starRating > 0 ? `${starRating}★` : '未标星';
  }
}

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

export interface GroupSynologyOptions {
  space?: SynologyPhotosSpace;
  enableStemGrouping?: boolean;
}

export function groupSynologyStemAssets(
  items: SynologyRawItem[],
  options: GroupSynologyOptions = {},
): CullAsset[] {
  const space: SynologyPhotosSpace = options.space ?? 'shared';
  const enableStemGrouping = options.enableStemGrouping ?? true;

  const groups = new Map<
    string,
    {
      stemPart: string;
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
    const stemPart = enableStemGrouping ? parsed.stem || String(item.id) : String(item.id);
    const itemSpace: SynologyPhotosSpace = item.ownerUserId === 0 ? 'shared' : space;
    const dirPrefix =
      item.folderId !== undefined ? String(item.folderId) : (item.folderPath ?? '').trim();
    const groupKey = enableStemGrouping
      ? `${itemSpace}:${dirPrefix}:${stemPart}`
      : `item:${itemSpace}:${item.id}`;

    let bucket = groups.get(groupKey);
    if (!bucket) {
      const dotIdx = item.filename.lastIndexOf('.');
      const baseStem = dotIdx > 0 ? item.filename.slice(0, dotIdx) : item.filename;
      bucket = {
        stemPart,
        displayStem: parsed.kind === 'sidecar' ? baseStem.replace(/M01$/i, '') : baseStem,
        raws: [],
        photos: [],
        videos: [],
        sidecars: [],
        all: [],
      };
      groups.set(groupKey, bucket);
    }
    bucket.all.push(item);
    if (parsed.kind === 'raw') bucket.raws.push(item);
    else if (parsed.kind === 'photo') bucket.photos.push(item);
    else if (parsed.kind === 'video') bucket.videos.push(item);
    else if (parsed.kind === 'sidecar') bucket.sidecars.push(item);
  }

  const assets: CullAsset[] = [];
  for (const bucket of groups.values()) {
    const primary =
      bucket.photos[0] ??
      bucket.videos[0] ??
      bucket.raws[0] ??
      bucket.sidecars[0] ??
      bucket.all[0];
    if (!primary) continue;

    const badges: string[] = [];
    if (bucket.raws.length > 0 && bucket.photos.length > 0) badges.push('RAW+JPG');
    else if (bucket.raws.length > 0) badges.push('单RAW');
    if (bucket.videos.length > 0 && bucket.sidecars.length > 0) badges.push('MP4+XML');
    else if (
      bucket.sidecars.length > 0 &&
      bucket.videos.length === 0 &&
      bucket.photos.length === 0
    ) {
      badges.push('孤立侧车');
    }

    const totalSize = bucket.all.reduce((acc, it) => acc + Math.max(0, it.filesize || 0), 0);
    const maxRating = bucket.all.reduce((acc, it) => Math.max(acc, it.rating ?? 0), 0);
    const focusPoint = bucket.all.find((it) => it.focusPoint)?.focusPoint;
    const folderToken =
      primary.folderId !== undefined
        ? String(primary.folderId)
        : (primary.folderPath ?? '').trim() || 'path';
    const primarySpace: SynologyPhotosSpace = primary.ownerUserId === 0 ? 'shared' : space;
    const previewUri = primary.previewUri || primary.thumbnailUri;

    assets.push({
      id: `syno:${primarySpace}:${folderToken}:${bucket.stemPart}:${primary.id}`,
      source: 'synology',
      mediaType: bucket.videos.length > 0 && bucket.photos.length === 0 ? 'video' : 'photo',
      filename: primary.filename,
      uri: previewUri,
      thumbUri: primary.thumbnailUri,
      previewUri,
      ...(primary.thumbFallbackUris && primary.thumbFallbackUris.length > 0
        ? { thumbFallbackUris: primary.thumbFallbackUris }
        : {}),
      ...(primary.previewFallbackUris && primary.previewFallbackUris.length > 0
        ? { previewFallbackUris: primary.previewFallbackUris }
        : {}),
      ...(primary.thumbReadyState ? { thumbReadyState: primary.thumbReadyState } : {}),
      ...(typeof primary.durationSec === 'number' && primary.durationSec > 0
        ? { durationSec: primary.durationSec }
        : {}),
      folderId: primary.folderId,
      width: primary.width ?? 1600,
      height: primary.height ?? 1067,
      createdAt: (primary.time || 0) * 1000,
      fileSize: totalSize,
      fileSizeEstimated: false,
      groupStem: enableStemGrouping ? bucket.displayStem : undefined,
      sidecarBadges: badges,
      synologyItemIds: bucket.all.map((it) => it.id),
      synologyFiles: bucket.all.map((it) => ({
        id: it.id,
        filename: it.filename,
        filesize: Math.max(0, it.filesize || 0),
        rating: it.rating ?? 0,
        ...(typeof it.ownerUserId === 'number' ? { ownerUserId: it.ownerUserId } : {}),
      })),
      ...(typeof primary.ownerUserId === 'number' ? { ownerUserId: primary.ownerUserId } : {}),
      rating: maxRating,
      focusPoint,
      subtitle: primary.folderPath || (primarySpace === 'personal' ? '个人空间' : '共享空间'),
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

export function formatMonthKey(timestampMs: number): string {
  const date = new Date(timestampMs);
  if (Number.isNaN(date.getTime())) return 'unknown';
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}

export function sortCullAssets(
  assets: readonly CullAsset[],
  sortOrder: CullSortOrder = 'newest',
): CullAsset[] {
  const copy = [...assets];
  if (sortOrder === 'oldest') {
    return copy.sort((a, b) => a.createdAt - b.createdAt);
  }
  return copy.sort((a, b) => b.createdAt - a.createdAt);
}

export function mapNasRatingToDecision(rating: number): Exclude<CullDecision, 'skip'> {
  if (rating === 1) return 'trash';
  if (rating >= 4) return 'favorite';
  return 'keep';
}

/**
 * 构建当前数据源的有效已审状态表：
 * - NAS 模式以服务端 `asset.rating > 0` 为已审事实源，叠加当前 serverKey 下尚未提交的 `pendingMutations`；
 * - 本机 / 演示模式以 `persistedReviewedIds`（显式 keep 或已提交项）叠加 `pendingMutations`；
 * - 任何本轮内存跳过的 `sessionSkippedIds` 不计入已审表，重进范围时自然复现。
 */
export function buildEffectiveReviewedMap(
  assets: readonly CullAsset[],
  persistedReviewedIds: Record<string, CullDecision> = {},
  pendingMutations: Record<string, PendingMutation> = {},
): Record<string, CullDecision> {
  const effective: Record<string, CullDecision> = {};

  for (const [id, decision] of Object.entries(persistedReviewedIds)) {
    if (decision !== 'skip' && !id.startsWith('syno:')) {
      effective[id] = decision;
    }
  }

  for (const asset of assets) {
    if (asset.source === 'synology') {
      const pending = pendingMutations[asset.id];
      if (pending) {
        if (pending.starRating === 0) {
          delete effective[asset.id];
        } else {
          effective[asset.id] = pending.decision;
        }
      } else if ((asset.rating ?? 0) > 0) {
        effective[asset.id] = mapNasRatingToDecision(asset.rating ?? 0);
      }
    } else if (asset.id in pendingMutations) {
      effective[asset.id] = pendingMutations[asset.id].decision;
    }
  }

  for (const [id, pending] of Object.entries(pendingMutations)) {
    if (pending.starRating === 0) continue;
    if (!(id in effective)) {
      effective[id] = pending.decision;
    }
  }

  return effective;
}

export function computeMonthSlices(
  assets: readonly CullAsset[],
  reviewedIds: Record<string, CullDecision> = {},
): MonthSliceSummary[] {
  const map = new Map<string, MonthSliceSummary>();
  for (const asset of assets) {
    const key = formatMonthKey(asset.createdAt);
    if (key === 'unknown') continue;
    let entry = map.get(key);
    if (!entry) {
      const [year, month] = key.split('-');
      entry = {
        key,
        label: `${year}年${Number(month)}月`,
        total: 0,
        unreviewed: 0,
      };
      map.set(key, entry);
    }
    entry.total += 1;
    if (!(asset.id in reviewedIds)) {
      entry.unreviewed += 1;
    }
  }
  return [...map.values()].sort((a, b) => b.key.localeCompare(a.key));
}

export function computeScopeCounts(
  assets: readonly CullAsset[],
  reviewedIds: Record<string, CullDecision> = {},
  blindboxLimit = 30,
): Record<CullScopeId, number> {
  let all = 0;
  let screenshots = 0;
  let videos = 0;
  let bursts = 0;
  let nasFolder = 0;

  for (const a of assets) {
    if (a.id in reviewedIds) continue;
    all += 1;
    if (a.isScreenshot) screenshots += 1;
    if (a.mediaType === 'video') videos += 1;
    if (a.burstGroupId) bursts += 1;
    if (a.source === 'synology') nasFolder += 1;
  }

  return {
    all,
    blindbox30: Math.min(all, blindboxLimit),
    screenshots,
    videos,
    bursts,
    nas_folder: nasFolder,
  };
}

export function filterAssetsByScope(
  assets: CullAsset[],
  scope: CullScopeId,
  reviewedIds: Record<string, CullDecision> = {},
  options: {
    blindboxLimit?: number;
    randomFn?: () => number;
    sortOrder?: CullSortOrder;
    monthKey?: string | null;
  } = {},
): CullAsset[] {
  let pool = assets.filter((a) => !(a.id in reviewedIds));
  if (options.monthKey) {
    pool = pool.filter((a) => formatMonthKey(a.createdAt) === options.monthKey);
  }
  if (scope === 'screenshots') pool = pool.filter((a) => Boolean(a.isScreenshot));
  else if (scope === 'videos') pool = pool.filter((a) => a.mediaType === 'video');
  else if (scope === 'bursts') pool = pool.filter((a) => Boolean(a.burstGroupId));
  else if (scope === 'nas_folder') pool = pool.filter((a) => a.source === 'synology');
  else if (scope === 'blindbox30') {
    const limit = options.blindboxLimit ?? 30;
    const rnd = options.randomFn ?? Math.random;
    const shuffled = [...pool];
    for (let i = shuffled.length - 1; i > 0; i -= 1) {
      const j = Math.floor(rnd() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    return shuffled.slice(0, limit);
  }

  if (options.sortOrder) {
    return sortCullAssets(pool, options.sortOrder);
  }
  return pool;
}

/**
 * 按 NAS 状态筛选器过滤资产（服务端 rating 为进度唯一事实源）：
 * - 'unrated'（默认 0★ 未标星）：服务端 rating === 0 且未在待提交草稿池中；
 * - 'all'（全部）：包含已标星与未标星照片，方便复查或重调星级；
 * - 'one_star'（1★ 待清理）：服务端已标 1★（或待提交 1★）的淘汰照片。
 */
export function filterNasAssetsByRating(
  assets: readonly CullAsset[],
  ratingFilter: NasRatingFilter,
  pendingMutations: Record<string, PendingMutation> = {},
  options: {
    sortOrder?: CullSortOrder;
    monthKey?: string | null;
    scope?: CullScopeId;
    blindboxLimit?: number;
    randomFn?: () => number;
  } = {},
): CullAsset[] {
  let pool = assets.filter((asset) => {
    const pending = pendingMutations[asset.id];
    const serverRating = asset.rating ?? 0;
    if (ratingFilter === 'unrated') {
      return serverRating === 0 && !pending;
    }
    if (ratingFilter === 'one_star') {
      const effectiveRating = pending?.starRating ?? serverRating;
      return effectiveRating === 1;
    }
    return true;
  });

  if (options.monthKey) {
    pool = pool.filter((a) => formatMonthKey(a.createdAt) === options.monthKey);
  }
  if (options.scope === 'screenshots') {
    pool = pool.filter((a) => Boolean(a.isScreenshot));
  } else if (options.scope === 'videos') {
    pool = pool.filter((a) => a.mediaType === 'video');
  } else if (options.scope === 'bursts') {
    pool = pool.filter((a) => Boolean(a.burstGroupId));
  } else if (options.scope === 'blindbox30') {
    const limit = options.blindboxLimit ?? 30;
    const rnd = options.randomFn ?? Math.random;
    const shuffled = [...pool];
    for (let i = shuffled.length - 1; i > 0; i -= 1) {
      const j = Math.floor(rnd() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    return shuffled.slice(0, limit);
  }

  if (options.sortOrder) {
    return sortCullAssets(pool, options.sortOrder);
  }
  return pool;
}

/**
 * 增量翻页资产去重合并（突破旧版 160/180 硬上限，支持 >200 张连续分页加载）。
 */
export function mergePaginatedAssets(
  existing: readonly CullAsset[],
  incoming: readonly CullAsset[],
  options: {
    reclusterBursts?: boolean;
    sortOrder?: CullSortOrder;
  } = {},
): CullAsset[] {
  const byId = new Map<string, CullAsset>();
  for (const item of existing) {
    byId.set(item.id, item);
  }
  for (const item of incoming) {
    byId.set(item.id, item);
  }
  let merged = [...byId.values()];
  if (options.reclusterBursts) {
    merged = clusterBurstAssets(merged);
  }
  if (options.sortOrder) {
    merged = sortCullAssets(merged, options.sortOrder);
  }
  return merged;
}
