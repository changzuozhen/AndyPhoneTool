/**
 * 相册整理纯函数状态机与同词干成组引擎（无 RN 运行时依赖，供 App 与 node --test 共用）。
 */
import type {
  CullAsset,
  CullDecision,
  CullDeckState,
  CullScopeId,
  CullSortOrder,
  DetectedFace,
  HistoryEntry,
  MonthSliceSummary,
  NasCleanupGroupItem,
  NasCleanupManifest,
  NasRatingFilter,
  PendingMutation,
  QuickCapsule,
  ReviewFilterId,
  SynologyGroupFileMember,
  SynologyPhotosSpace,
  SynologyRawItem,
  ZoomLockMode,
} from './types';

export const DEFAULT_FAVORITE_ALBUM = '光筛精选';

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
        effective[asset.id] = pending.decision;
      } else if ((asset.rating ?? 0) > 0) {
        effective[asset.id] = mapNasRatingToDecision(asset.rating ?? 0);
      }
    } else if (asset.id in pendingMutations) {
      effective[asset.id] = pendingMutations[asset.id].decision;
    }
  }

  for (const [id, pending] of Object.entries(pendingMutations)) {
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
 * 增量翻页资产去重合并（突破旧版 160/180 硬上限，支持 >200 张连续分页加载）：
 * - 按 asset.id 保序去重（新页更新同 id 元数据，新增 id 追加）；
 * - 本机相册可选开启 `reclusterBursts` 使跨页边界的 3 秒连拍组正确聚合。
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

export function selectNasGridThumbSize(resolvedRoute?: string): 'sm' | 'm' {
  return resolvedRoute === 'relay' ? 'sm' : 'm';
}

export function resolveNasThumbConcurrency(resolvedRoute?: string): number {
  return resolvedRoute === 'relay' ? 3 : 8;
}

export interface SynologyApiVersionEntry {
  minVersion?: number;
  maxVersion?: number;
}

/**
 * 依据 `SYNO.API.Info` 返回协商接口版本，避免 DSM 7.2+ 下对 `Browse.Item` 传 `version=1`
 * 导致 `additional: ["rating"]` 触发参数校验失败（错误码 120）。
 */
export function negotiateSynologyApiVersion(
  apiInfoMap: Record<string, SynologyApiVersionEntry> | null | undefined,
  apiName: string,
  preferredVersion: number,
  fallbackVersion: number,
): string {
  const entry = apiInfoMap?.[apiName];
  if (!entry || typeof entry.maxVersion !== 'number' || !Number.isFinite(entry.maxVersion)) {
    return String(fallbackVersion);
  }
  const minV =
    typeof entry.minVersion === 'number' && Number.isFinite(entry.minVersion)
      ? Math.max(1, Math.floor(entry.minVersion))
      : 1;
  const maxV = Math.max(minV, Math.floor(entry.maxVersion));
  const clamped = Math.min(maxV, Math.max(minV, Math.floor(preferredVersion)));
  return String(clamped);
}

/**
 * DSM 7 `SYNO.Foto.Browse.Item` 规定 `album_id` 与 `passphrase` 严格互斥（同传会触发 120）；
 * 个人/拥有者相册（有效 `albumId > 0`）默认仅传 `album_id`；
 * 仅靠口令访问的共享相册（无有效 `albumId`）或显式 `preferPassphraseOnly` 回退时才单独传 `passphrase`。
 */
export function buildSynologyAlbumBrowseKeyParams(options: {
  albumId?: number;
  albumPassphrase?: string;
  preferPassphraseOnly?: boolean;
}): Record<string, string> {
  const cleanPassphrase = (options.albumPassphrase ?? '').trim();
  const hasValidAlbumId =
    typeof options.albumId === 'number' &&
    Number.isFinite(options.albumId) &&
    options.albumId > 0;
  if (options.preferPassphraseOnly && cleanPassphrase) {
    return { passphrase: cleanPassphrase };
  }
  if (hasValidAlbumId) {
    return { album_id: String(Math.floor(options.albumId!)) };
  }
  if (cleanPassphrase) {
    return { passphrase: cleanPassphrase };
  }
  return {};
}

export function shouldRetrySynologyBrowseWithoutSort(params: {
  hasSortBy: boolean;
  errorCode?: number;
  errorName?: string;
  errorReason?: string;
}): boolean {
  if (!params.hasSortBy) return false;
  if (
    params.errorCode === 105 ||
    params.errorCode === 106 ||
    params.errorCode === 107 ||
    params.errorCode === 119 ||
    params.errorCode === 160 ||
    params.errorCode === 642 ||
    params.errorCode === 402
  ) {
    return false;
  }
  if (params.errorCode !== 120) return true;
  const lowerName = (params.errorName ?? '').toLowerCase();
  const lowerReason = (params.errorReason ?? '').toLowerCase();
  if (lowerName === 'additional') return false;
  if (lowerReason.includes('id_folder required')) return false;
  if (lowerReason.includes('both set are not allowed')) return false;
  return true;
}

/**
 * DSM 7 `Browse.Folder` 根目录兼容策略：
 * - `parentId <= 0` 时默认不传 `id`（适配新版本 DSM 7 根目录列出）；
 * - 若返回失败或空列表（非会话过期码），需回退补传 `id='0'` 再试一次（适配旧版或特定机型 DSM 7）。
 */
export function buildSynologyFolderListParams(options: {
  api: string;
  version: string;
  sid: string;
  parentId?: number;
  offset?: number;
  limit?: number;
  forceRootIdZero?: boolean;
}): Record<string, string> {
  const parentId = options.parentId ?? 0;
  const params: Record<string, string> = {
    api: options.api,
    version: options.version,
    method: 'list',
    offset: String(options.offset ?? 0),
    limit: String(options.limit ?? 200),
    _sid: options.sid,
  };
  if (parentId > 0) {
    params.id = String(parentId);
  } else if (options.forceRootIdZero) {
    params.id = '0';
  }
  return params;
}

export function shouldFallbackSynologyRootFolderList(params: {
  parentId: number;
  success: boolean;
  listLength: number;
  errorCode?: number;
}): boolean {
  if (params.parentId > 0) return false;
  if (
    params.errorCode === 105 ||
    params.errorCode === 106 ||
    params.errorCode === 107 ||
    params.errorCode === 119
  ) {
    return false;
  }
  return !params.success || params.listLength === 0;
}

export function buildSynologyThumbnailUrl(params: {
  baseUrl: string;
  space: SynologyPhotosSpace;
  itemId: number;
  cacheKey: string;
  sid: string;
  size: 'sm' | 'm' | 'xl';
  ownerUserId?: number;
  passphrase?: string;
}): string {
  const effectiveSpace: SynologyPhotosSpace =
    params.space === 'shared' || params.ownerUserId === 0 ? 'shared' : 'personal';
  const thumbApi =
    effectiveSpace === 'shared' ? 'SYNO.FotoTeam.Thumbnail' : 'SYNO.Foto.Thumbnail';
  const entries: [string, string][] = [
    ['api', thumbApi],
    ['version', '2'],
    ['method', 'get'],
    ['mode', 'download'],
    ['id', String(params.itemId)],
    ['type', 'unit'],
    ['size', params.size],
    ['cache_key', params.cacheKey],
  ];
  const cleanPassphrase = (params.passphrase ?? '').trim();
  if (thumbApi === 'SYNO.Foto.Thumbnail' && cleanPassphrase) {
    entries.push(['passphrase', cleanPassphrase]);
  }
  entries.push(['_sid', params.sid]);
  const query = entries
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');
  return `${params.baseUrl}/webapi/entry.cgi?${query}`;
}

export async function runWithConcurrencyLimit<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const safeLimit = Math.max(1, Math.min(Math.floor(concurrency) || 1, items.length));
  const results = new Array<R>(items.length);
  let nextIdx = 0;

  async function runner(): Promise<void> {
    while (true) {
      const idx = nextIdx;
      nextIdx += 1;
      if (idx >= items.length) break;
      results[idx] = await worker(items[idx], idx);
    }
  }

  await Promise.all(Array.from({ length: safeLimit }, () => runner()));
  return results;
}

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
      now?: number;
    }
  | { type: 'UNDO' }
  | { type: 'JUMP_TO_ASSET'; assetId: string }
  | { type: 'JUMP_TO_INDEX'; index: number }
  | { type: 'STEP_RELATIVE'; delta: number }
  | { type: 'RESCUE_PENDING'; assetId: string }
  | { type: 'RESCUE_BATCH'; assetIds: string[] }
  | { type: 'UPDATE_PENDING_STAR'; assetId: string; starRating: 1 | 3 | 4 | 5; now?: number }
  | {
      type: 'RETAG_ASSET';
      assetId: string;
      asset: CullAsset;
      target:
        | { kind: 'nas_star'; starRating: 0 | 1 | 3 | 4 | 5 }
        | {
            kind: 'local_decision';
            decision: 'keep' | 'trash' | 'favorite' | 'unreviewed';
            targetAlbumName?: string;
          };
      now?: number;
    }
  | { type: 'UNMARK_ASSET'; assetId: string; isNasCloudRated?: boolean; now?: number }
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

      // D4：下滑「仅本轮跳过」仅写入内存 sessionSkippedIds，绝不进入持久化 reviewedIds 或 pendingMutations
      if (action.decision === 'skip') {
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
        // NAS 撤回草稿回到 Unreviewed（由服务端 rating 决定）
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
      const { assetId, asset, target } = action;
      const deckAssetIdx = state.assets.findIndex((a) => a.id === assetId);
      const deckAsset = deckAssetIdx >= 0 ? state.assets[deckAssetIdx] : undefined;
      const prevPending = state.pendingMutations[assetId] ?? null;
      const prevDecision = state.reviewedIds[assetId];
      const prevAssetRating = deckAsset ? deckAsset.rating : asset.rating;
      const nextReviewed = { ...state.reviewedIds };
      const nextPending = { ...state.pendingMutations };
      const now = action.now ?? Date.now();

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
                assetId,
                assetFilename: effectiveAsset.filename,
                prevIndex: state.currentIndex,
                prevDecision,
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
        return {
          ...state,
          reviewedIds: nextReviewed,
          pendingMutations: nextPending,
          history: [
            ...state.history,
            {
              kind: 'retag',
              source: 'synology',
              assetId,
              assetFilename: effectiveAsset.filename,
              prevIndex: state.currentIndex,
              prevDecision,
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
              assetId,
              assetFilename: effectiveAsset.filename,
              prevIndex: state.currentIndex,
              prevDecision,
              prevAssetRating,
              decision: undefined,
              prevPending,
              newPending: null,
            },
          ],
        };
      }

      const nextDecision = target.decision;
      const targetAlbumName = target.targetAlbumName;
      nextReviewed[assetId] = nextDecision;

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
        history: [
          ...state.history,
          {
            kind: 'retag',
            source: effectiveAsset.source,
            assetId,
            assetFilename: effectiveAsset.filename,
            prevIndex: state.currentIndex,
            prevDecision,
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
            // 若现有草稿是无 URI 的远端占位，且卡堆中已有真实 CullAsset，则顺带补齐真实资产引用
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

      // 确保已有真实决定的 ID 不残留在 sessionSkippedIds 中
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
 * 计算应落盘到 `local_reviewed_v2` 的本机已审表：
 * - 仅保存本机相册已显式 `keep` 或已提交完成（不再位于 `deckPending`）的记录；
 * - 未提交的 `trash` / `favorite` / 相册归档草稿只保存在 `local_pending_v2`，彻底杜绝杀后台后的幽灵照片；
 * - 过滤任何 `skip`、`syno:` 与 `demo-` 条目。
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

const DECISION_LABELS: Record<CullDecision, string> = {
  trash: '待删',
  keep: '保留',
  favorite: '精选',
  skip: '跳过',
};

export interface AssetReviewBadge {
  label: string;
  tone: 'danger' | 'success' | 'warm' | 'accent';
}

function nasStarTone(starRating?: number): AssetReviewBadge['tone'] {
  if (starRating === 1) return 'danger';
  if (starRating === 3) return 'success';
  if (starRating === 4) return 'accent';
  return 'warm';
}

/**
 * 计算回看已有暂存决策 / 本轮跳过 / 已审照片时卡片顶部展示的状态角标。
 * 严格遵循 NAS 方案 A 文案红线（左滑 / 1★ 显示「已标 1★ 淘汰」，禁止出现「待删」）。
 */
export function resolveAssetReviewBadge(params: {
  asset: CullAsset;
  pending?: PendingMutation | null;
  reviewedDecision?: CullDecision;
  isSessionSkipped?: boolean;
}): AssetReviewBadge | null {
  const { asset, pending, reviewedDecision, isSessionSkipped } = params;

  if (pending) {
    if (asset.source === 'synology' || typeof pending.starRating === 'number') {
      const rating =
        typeof pending.starRating === 'number'
          ? pending.starRating
          : pending.decision === 'trash'
            ? 1
            : pending.decision === 'favorite'
              ? 5
              : 3;
      return {
        label: `已标 ${formatNasStarLabel(rating)}`,
        tone: nasStarTone(rating),
      };
    }
    if (pending.decision === 'trash') {
      return { label: '已标待删', tone: 'danger' };
    }
    if (
      pending.targetAlbumName &&
      !(pending.decision === 'favorite' && pending.targetAlbumName === DEFAULT_FAVORITE_ALBUM)
    ) {
      return { label: `已归「${pending.targetAlbumName}」`, tone: 'accent' };
    }
    if (pending.decision === 'favorite') {
      return { label: '已标精选', tone: 'warm' };
    }
    return { label: '已标保留', tone: 'success' };
  }

  if (isSessionSkipped || reviewedDecision === 'skip') {
    return { label: '本轮已跳过', tone: 'accent' };
  }

  if (reviewedDecision) {
    if (asset.source === 'synology') {
      if ((asset.rating ?? 0) > 0) {
        return {
          label: `已标 ${formatNasStarLabel(asset.rating)}`,
          tone: nasStarTone(asset.rating),
        };
      }
      const mapped = NAS_SCHEME_A_STARS[reviewedDecision];
      return {
        label: `已标 ${mapped.label}`,
        tone: nasStarTone(mapped.starRating),
      };
    }
    if (reviewedDecision === 'trash') {
      return { label: '已标待删', tone: 'danger' };
    }
    if (reviewedDecision === 'favorite') {
      return { label: '已标精选', tone: 'warm' };
    }
    return { label: '已标保留', tone: 'success' };
  }

  if (asset.source === 'synology' && (asset.rating ?? 0) > 0) {
    return {
      label: `已标 ${formatNasStarLabel(asset.rating)}`,
      tone: nasStarTone(asset.rating),
    };
  }

  return null;
}

/**
 * 为 StageFooterBar 右侧大热区撤回胶囊生成紧凑动作摘要（不含文件名，确保加粗「撤回」CTA 不被挤压）。
 */
export function formatCompactUndoAction(entry: HistoryEntry): string {
  if (entry.kind === 'rescue') {
    const isNas =
      entry.source === 'synology' || typeof entry.prevPending?.starRating === 'number';
    return isNas ? '已撤回星标' : '已救回';
  }
  if (entry.kind === 'retag') {
    return `改标 ${formatNasStarLabel(entry.starRating)}`;
  }
  if (entry.targetAlbumName) {
    return `归入「${entry.targetAlbumName}」`;
  }
  if (typeof entry.starRating === 'number') {
    return entry.capsuleLabel || formatNasStarLabel(entry.starRating);
  }
  if (entry.capsuleLabel) {
    return entry.capsuleLabel;
  }
  return entry.decision ? DECISION_LABELS[entry.decision] : '已处理';
}

export function formatLastActionLabel(entry: HistoryEntry): string {
  const suffix = entry.assetFilename ? ` · ${entry.assetFilename}` : '';
  if (entry.kind === 'rescue') {
    const isNas =
      entry.source === 'synology' || typeof entry.prevPending?.starRating === 'number';
    return `${isNas ? '已撤回星标' : '已救回'}${suffix}`;
  }
  if (entry.kind === 'retag') {
    return `改标 ${formatNasStarLabel(entry.starRating)}${suffix}`;
  }
  if (entry.targetAlbumName) {
    return `归入「${entry.targetAlbumName}」${suffix}`;
  }
  if (typeof entry.starRating === 'number') {
    const label = entry.capsuleLabel || formatNasStarLabel(entry.starRating);
    return `${label}${suffix}`;
  }
  if (entry.capsuleLabel) {
    return `${entry.capsuleLabel}${suffix}`;
  }
  const decisionLabel = entry.decision ? DECISION_LABELS[entry.decision] : '已处理';
  return `${decisionLabel}${suffix}`;
}

export function getCapsuleMonogram(label: string): string {
  const clean = label.trim();
  if (!clean) return 'TAG';
  const starMatch = clean.match(/^([1-5]★)/);
  if (starMatch) return starMatch[1];
  if (/^[A-Za-z0-9\s]+$/.test(clean)) {
    return clean.replace(/\s+/g, '').slice(0, 3).toUpperCase();
  }
  if (clean.includes('精选')) return '精选';
  return clean.slice(0, 2);
}

export function matchesReviewFilter(item: PendingMutation, filter: ReviewFilterId): boolean {
  if (filter === 'all') return true;
  if (filter === 'star_1') return item.starRating === 1;
  if (filter === 'star_2') return item.starRating === 2;
  if (filter === 'star_3') return item.starRating === 3;
  if (filter === 'star_4') return item.starRating === 4;
  if (filter === 'star_5') return item.starRating === 5;
  if (filter === 'trash') return item.decision === 'trash' && typeof item.starRating !== 'number';
  if (filter === 'keep') {
    return (
      item.decision === 'keep' &&
      !item.targetAlbumName &&
      typeof item.starRating !== 'number'
    );
  }
  if (filter === 'star') return typeof item.starRating === 'number';
  if (filter === 'album') {
    return (
      Boolean(item.targetAlbumName) &&
      item.decision !== 'trash' &&
      typeof item.starRating !== 'number' &&
      !(item.decision === 'favorite' && item.targetAlbumName === DEFAULT_FAVORITE_ALBUM)
    );
  }
  if (filter === 'favorite') {
    return item.decision === 'favorite' && typeof item.starRating !== 'number';
  }
  return true;
}

export function filterPendingByTab(
  items: readonly PendingMutation[],
  tab: ReviewFilterId,
): PendingMutation[] {
  return items.filter((item) => matchesReviewFilter(item, tab));
}

export function computePendingTabCounts(
  items: readonly PendingMutation[],
): Record<ReviewFilterId, number> {
  const counts: Record<ReviewFilterId, number> = {
    all: items.length,
    trash: 0,
    keep: 0,
    favorite: 0,
    album: 0,
    star: 0,
    star_1: 0,
    star_2: 0,
    star_3: 0,
    star_4: 0,
    star_5: 0,
  };
  for (const item of items) {
    if (matchesReviewFilter(item, 'trash')) counts.trash += 1;
    if (matchesReviewFilter(item, 'keep')) counts.keep += 1;
    if (matchesReviewFilter(item, 'favorite')) counts.favorite += 1;
    if (matchesReviewFilter(item, 'album')) counts.album += 1;
    if (matchesReviewFilter(item, 'star')) counts.star += 1;
    if (matchesReviewFilter(item, 'star_1')) counts.star_1 += 1;
    if (matchesReviewFilter(item, 'star_2')) counts.star_2 += 1;
    if (matchesReviewFilter(item, 'star_3')) counts.star_3 += 1;
    if (matchesReviewFilter(item, 'star_4')) counts.star_4 += 1;
    if (matchesReviewFilter(item, 'star_5')) counts.star_5 += 1;
  }
  return counts;
}

export interface AnnotatedReviewEntry {
  assetId: string;
  asset: CullAsset;
  decision: CullDecision;
  starRating?: number;
  targetAlbumName?: string;
  isPendingSync: boolean;
  isCloudSynced: boolean;
  updatedAt: number;
}

export interface NasStarCounts {
  star1: number;
  star2: number;
  star3: number;
  star4: number;
  star5: number;
  totalRated: number;
  star0?: number;
}

export function buildSynologyFilteredItemParams(params: {
  api: string;
  version: string;
  sid: string;
  mode: 'list' | 'count';
  browseMode: 'timeline' | 'folder' | 'album';
  folderId?: number;
  ratingValues: readonly number[];
  sortOrder?: CullSortOrder;
  offset?: number;
  limit?: number;
  includeSort?: boolean;
}): Record<string, string> | null {
  // P6 实测确认：list_with_filter / count_with_filter 的 album_id 与 album=[id] 均会越界或退化为全库，相册场景严禁调用
  if (params.browseMode === 'album') {
    return null;
  }
  const normalizedRatings = [
    ...new Set(
      params.ratingValues
        .filter((r) => typeof r === 'number' && Number.isFinite(r))
        .map((r) => Math.floor(r))
        .filter((r) => r >= 0 && r <= 5),
    ),
  ].sort((a, b) => a - b);
  if (normalizedRatings.length === 0) {
    return null;
  }

  const out: Record<string, string> = {
    api: params.api,
    version: params.version,
    method: params.mode === 'count' ? 'count_with_filter' : 'list_with_filter',
    rating: JSON.stringify(normalizedRatings),
    _sid: params.sid,
  };
  if (
    params.browseMode === 'folder' &&
    typeof params.folderId === 'number' &&
    Number.isFinite(params.folderId) &&
    params.folderId > 0
  ) {
    // P4 实测确认：list_with_filter 使用 folder=[id] 数组，而非 folder_id
    out.folder = JSON.stringify([Math.floor(params.folderId)]);
  }
  if (params.mode === 'list') {
    out.offset = String(Math.max(0, Math.floor(params.offset ?? 0)));
    out.limit = String(Math.max(1, Math.floor(params.limit ?? 80)));
    out.additional = '["resolution","rating","thumbnail"]';
    if (params.includeSort !== false) {
      out.sort_by = 'takentime';
      out.sort_direction = params.sortOrder === 'oldest' ? 'asc' : 'desc';
    }
  }
  return out;
}

export function shouldFallbackFromSynologyRatingFilter(errorCode?: number): boolean {
  return errorCode === 103 || errorCode === 104 || errorCode === 120;
}

export function matchesPendingScopeFilter(
  pending: PendingMutation,
  scope: {
    space: SynologyPhotosSpace;
    browseMode: 'timeline' | 'folder' | 'album';
    folderId?: number;
    albumId?: number;
    scopeKey?: string;
  },
): boolean {
  if (pending.asset.source !== 'synology') return true;
  const pendingSpace: SynologyPhotosSpace =
    pending.space ?? (pending.assetId.startsWith('syno:personal:') ? 'personal' : 'shared');
  if (pendingSpace !== scope.space) return false;

  if (scope.browseMode === 'timeline') {
    return true;
  }
  if (scope.browseMode === 'album') {
    if (typeof pending.albumId === 'number' && typeof scope.albumId === 'number') {
      return pending.albumId === scope.albumId;
    }
    if (pending.scopeKey && scope.scopeKey) {
      return pending.scopeKey === scope.scopeKey;
    }
    return false;
  }
  // folder mode
  const effectiveFolderId = pending.folderId ?? pending.asset.folderId;
  if (typeof effectiveFolderId === 'number' && typeof scope.folderId === 'number') {
    return effectiveFolderId === scope.folderId;
  }
  if (pending.scopeKey && scope.scopeKey) {
    return pending.scopeKey === scope.scopeKey;
  }
  return false;
}

/**
 * 合并全部已标注照片（涵盖已上云 NAS 星标、本机已保留 `keep` 照片及未提交 `pendingMutations` 草稿），
 * 解决自动上云后复查页「空窗」痛点，并供「连续大图核对舞台」统一消费。
 */
export function buildAllAnnotatedEntries(params: {
  source: 'local' | 'synology' | 'demo';
  loadedAssets: readonly CullAsset[];
  reviewedIds: Record<string, CullDecision>;
  pendingMutations: Record<string, PendingMutation>;
  scopePendingFilter?: (pending: PendingMutation) => boolean;
}): AnnotatedReviewEntry[] {
  const byId = new Map<string, AnnotatedReviewEntry>();

  for (const asset of params.loadedAssets) {
    const pending = params.pendingMutations[asset.id];
    if (pending) {
      if (params.source === 'synology' && pending.starRating === 0) {
        continue;
      }
      byId.set(asset.id, {
        assetId: asset.id,
        asset: pending.asset ?? asset,
        decision: pending.decision,
        starRating: pending.starRating,
        targetAlbumName: pending.targetAlbumName,
        isPendingSync: true,
        isCloudSynced: false,
        updatedAt: pending.createdAt,
      });
      continue;
    }

    if (params.source === 'synology') {
      const rating = asset.rating ?? 0;
      if (rating > 0) {
        byId.set(asset.id, {
          assetId: asset.id,
          asset,
          decision: mapNasRatingToDecision(rating),
          starRating: rating,
          isPendingSync: false,
          isCloudSynced: true,
          updatedAt: asset.createdAt,
        });
      }
    } else {
      const dec = params.reviewedIds[asset.id];
      if (dec && dec !== 'skip') {
        byId.set(asset.id, {
          assetId: asset.id,
          asset,
          decision: dec,
          isPendingSync: false,
          isCloudSynced: false,
          updatedAt: asset.createdAt,
        });
      }
    }
  }

  for (const pending of Object.values(params.pendingMutations)) {
    if (byId.has(pending.assetId)) continue;
    if (params.source === 'synology' && pending.starRating === 0) continue;
    if (params.scopePendingFilter && !params.scopePendingFilter(pending)) continue;
    byId.set(pending.assetId, {
      assetId: pending.assetId,
      asset: pending.asset,
      decision: pending.decision,
      starRating: pending.starRating,
      targetAlbumName: pending.targetAlbumName,
      isPendingSync: true,
      isCloudSynced: false,
      updatedAt: pending.createdAt,
    });
  }

  return [...byId.values()].sort((a, b) => b.updatedAt - a.updatedAt);
}

export function matchesAnnotatedReviewFilter(
  entry: AnnotatedReviewEntry,
  filter: ReviewFilterId,
): boolean {
  if (filter === 'all') return true;
  if (filter === 'star_1') return entry.starRating === 1;
  if (filter === 'star_2') return entry.starRating === 2;
  if (filter === 'star_3') return entry.starRating === 3;
  if (filter === 'star_4') return entry.starRating === 4;
  if (filter === 'star_5') return typeof entry.starRating === 'number' && entry.starRating >= 5;
  if (filter === 'star') return typeof entry.starRating === 'number' && entry.starRating > 0;
  if (filter === 'trash') return entry.decision === 'trash' && typeof entry.starRating !== 'number';
  if (filter === 'keep') {
    return (
      entry.decision === 'keep' &&
      !entry.targetAlbumName &&
      typeof entry.starRating !== 'number'
    );
  }
  if (filter === 'album') {
    return (
      Boolean(entry.targetAlbumName) &&
      entry.decision !== 'trash' &&
      typeof entry.starRating !== 'number' &&
      !(entry.decision === 'favorite' && entry.targetAlbumName === DEFAULT_FAVORITE_ALBUM)
    );
  }
  if (filter === 'favorite') {
    return entry.decision === 'favorite' && typeof entry.starRating !== 'number';
  }
  return true;
}

export function computeAnnotatedTabCounts(
  items: readonly AnnotatedReviewEntry[],
): Record<ReviewFilterId, number> {
  const counts: Record<ReviewFilterId, number> = {
    all: items.length,
    trash: 0,
    keep: 0,
    favorite: 0,
    album: 0,
    star: 0,
    star_1: 0,
    star_2: 0,
    star_3: 0,
    star_4: 0,
    star_5: 0,
  };
  for (const item of items) {
    if (matchesAnnotatedReviewFilter(item, 'trash')) counts.trash += 1;
    if (matchesAnnotatedReviewFilter(item, 'keep')) counts.keep += 1;
    if (matchesAnnotatedReviewFilter(item, 'favorite')) counts.favorite += 1;
    if (matchesAnnotatedReviewFilter(item, 'album')) counts.album += 1;
    if (matchesAnnotatedReviewFilter(item, 'star')) counts.star += 1;
    if (matchesAnnotatedReviewFilter(item, 'star_1')) counts.star_1 += 1;
    if (matchesAnnotatedReviewFilter(item, 'star_2')) counts.star_2 += 1;
    if (matchesAnnotatedReviewFilter(item, 'star_3')) counts.star_3 += 1;
    if (matchesAnnotatedReviewFilter(item, 'star_4')) counts.star_4 += 1;
    if (matchesAnnotatedReviewFilter(item, 'star_5')) counts.star_5 += 1;
  }
  return counts;
}

export function formatDurationSec(seconds?: number): string {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds <= 0) return '';
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function formatAssetDateTime(timestampMs: number): string {
  const date = new Date(timestampMs);
  if (Number.isNaN(date.getTime())) return '';
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${y}-${m}-${d} ${hh}:${mm}`;
}

export function formatCompactSize(bytes: number, estimated?: boolean): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  const prefix = estimated ? '~' : '';
  if (bytes >= 1024 * 1024 * 1024) {
    return `${prefix}${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }
  if (bytes >= 1024 * 1024) {
    return `${prefix}${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  if (bytes >= 1024) {
    return `${prefix}${Math.round(bytes / 1024)} KB`;
  }
  return `${prefix}${bytes} B`;
}

export function formatAssetMetaLine(asset: CullAsset): string {
  const parts: string[] = [];
  const dt = formatAssetDateTime(asset.createdAt);
  if (dt) parts.push(dt);
  if (asset.width > 0 && asset.height > 0) {
    parts.push(`${asset.width}×${asset.height}`);
  }
  if (asset.mediaType === 'video' && asset.durationSec && asset.durationSec > 0) {
    parts.push(formatDurationSec(asset.durationSec));
  }
  const sz = formatCompactSize(asset.fileSize, asset.fileSizeEstimated);
  if (sz) parts.push(sz);
  return parts.join(' · ');
}

export function computeLocalCommitMutations(
  items: readonly PendingMutation[],
): {
  localAlbums: { assetId: string; targetAlbumName: string }[];
  localTrashIds: string[];
} {
  const localAlbums: { assetId: string; targetAlbumName: string }[] = [];
  const localTrashIds: string[] = [];
  for (const m of items) {
    if (m.asset.source !== 'local') continue;
    if (m.decision === 'trash') {
      localTrashIds.push(m.assetId);
    } else if (m.decision === 'favorite' || Boolean(m.targetAlbumName)) {
      localAlbums.push({
        assetId: m.assetId,
        targetAlbumName: m.targetAlbumName || DEFAULT_FAVORITE_ALBUM,
      });
    }
  }
  return { localAlbums, localTrashIds };
}

export function computeNearbyAssets(
  assets: readonly CullAsset[],
  currentIndex: number,
  radius = 5,
): { asset: CullAsset; index: number }[] {
  if (assets.length <= 1) return [];
  const start = Math.max(0, currentIndex - radius);
  const end = Math.min(assets.length - 1, currentIndex + radius);
  const result: { asset: CullAsset; index: number }[] = [];
  for (let i = start; i <= end; i += 1) {
    const asset = assets[i];
    if (asset) result.push({ asset, index: i });
  }
  return result;
}

/**
 * Layer 6 阶段二「1★ 待清理」专门清理纯函数契约：
 * - 展开每组连带的 RAW / JPG / HIF / MP4 / M01.XML 全部成员文件明细、实际总文件数与精确总字节；
 * - 校验 starOnlyGuard 护栏与 DSM 回收站高危二次确认门禁；
 * - 对账部分成功 / 部分失败结果，保留失败组以便一键重试。
 */
export function expandSynologyGroupFiles(asset: CullAsset): SynologyGroupFileMember[] {
  if (asset.synologyFiles && asset.synologyFiles.length > 0) {
    return asset.synologyFiles.map((f) => ({
      id: f.id,
      filename: f.filename,
      filesize: Math.max(0, f.filesize || 0),
      ...(typeof f.rating === 'number' ? { rating: f.rating } : {}),
      ...(typeof f.ownerUserId === 'number' ? { ownerUserId: f.ownerUserId } : {}),
    }));
  }
  const ids = asset.synologyItemIds ?? [];
  if (ids.length <= 1) {
    return [
      {
        id: ids[0] ?? 0,
        filename: asset.filename,
        filesize: Math.max(0, asset.fileSize || 0),
      },
    ];
  }
  const stem = asset.groupStem || asset.filename.replace(/\.[^.]+$/, '');
  return ids.map((id, idx) => ({
    id,
    filename: idx === 0 ? asset.filename : `${stem} · 关联副文件 #${id}`,
    filesize: idx === 0 ? Math.max(0, asset.fileSize || 0) : 0,
  }));
}

export function extractCommittedOneStarNasAssets(
  assets: readonly CullAsset[],
  pendingMutations: Record<string, PendingMutation> = {},
): CullAsset[] {
  return assets.filter((a) => {
    if (a.source !== 'synology') return false;
    // 阶段二仅清理已同步写回服务端 1★ 且未在草稿中改标其他星级的条目
    if (a.id in pendingMutations) return false;
    return (a.rating ?? 0) === 1;
  });
}

export function buildNasCleanupManifest(
  candidates: readonly CullAsset[],
  selectedIds?: ReadonlySet<string> | Record<string, boolean>,
): NasCleanupManifest {
  const isSelected = (id: string): boolean => {
    if (!selectedIds) return true;
    if ('has' in selectedIds && typeof selectedIds.has === 'function') {
      return selectedIds.has(id);
    }
    return Boolean((selectedIds as Record<string, boolean>)[id]);
  };

  const groups: NasCleanupGroupItem[] = [];
  let totalFileCount = 0;
  let totalBytes = 0;

  for (const asset of candidates) {
    if (asset.source !== 'synology' || !isSelected(asset.id)) continue;
    const files = expandSynologyGroupFiles(asset);
    const itemIds =
      asset.synologyItemIds && asset.synologyItemIds.length > 0
        ? asset.synologyItemIds
        : files.map((f) => f.id).filter((id) => id > 0);
    const filesSum = files.reduce((acc, f) => acc + Math.max(0, f.filesize || 0), 0);
    const groupBytes = filesSum > 0 ? filesSum : Math.max(0, asset.fileSize || 0);
    const space: SynologyPhotosSpace = asset.id.startsWith('syno:personal:')
      ? 'personal'
      : 'shared';

    groups.push({
      assetId: asset.id,
      asset,
      space,
      title: asset.groupStem ? `${asset.groupStem}（${files.length} 个文件）` : asset.filename,
      subtitle: asset.subtitle || (space === 'personal' ? '个人空间' : '共享空间'),
      itemIds,
      files,
      totalBytes: groupBytes,
    });
    totalFileCount += files.length;
    totalBytes += groupBytes;
  }

  return {
    groups,
    groupCount: groups.length,
    totalFileCount,
    totalBytes,
  };
}

export function shouldOfferPostCommitCleanup(params: {
  committedOneStarCount: number;
  starOnlyGuard: boolean;
}): boolean {
  return !params.starOnlyGuard && params.committedOneStarCount > 0;
}

export function canConfirmNasCleanup(params: {
  manifest: NasCleanupManifest;
  recycleBinAcknowledged: boolean;
  starOnlyGuard: boolean;
  busy: boolean;
}): boolean {
  if (params.starOnlyGuard || params.busy || !params.recycleBinAcknowledged) {
    return false;
  }
  return params.manifest.groupCount > 0 && params.manifest.totalFileCount > 0;
}

export function reconcileNasCleanupCandidates(
  candidates: readonly CullAsset[],
  succeededAssetIds: readonly string[],
): {
  remainingCandidates: CullAsset[];
  removedSet: Set<string>;
} {
  const removedSet = new Set(succeededAssetIds);
  return {
    remainingCandidates: candidates.filter((a) => !removedSet.has(a.id)),
    removedSet,
  };
}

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
 * 计算画布右下角悬浮验脸胶囊的三态显示模型：
 * - 0 人脸：若处于 pendingLatch 显示「即将聚焦…」；若处于 detecting 显示「识脸中…」；否则隐藏；
 * - 1x 待检态：显示「验脸 / 验脸 N」或「疑似闭眼 / N · 疑似闭眼」；
 * - 巡检放大态：显示「k/N」或「k/N · 疑似闭眼」+ 多人下一张箭头 + 独立关闭按钮 ×。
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
}): boolean {
  const { asset, pending, reviewedDecision, isSessionSkipped, filterMode, suspectAssetIds } = params;
  if (filterMode === 'all') return true;
  if (filterMode === 'suspect') {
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
