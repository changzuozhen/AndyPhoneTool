/**
 * 相册滑卡整理领域模块 2：群晖 Synology Photos API 协议参数协商、缩略图 URL 构造与并发限流器。
 * 约束：零 RN / Expo 依赖，供 App 与 `node --test` 共用。
 */
import type { CullSortOrder, SynologyPhotosSpace } from './types';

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
 * DSM 7 `SYNO.Foto.Browse.Item` 规定 `album_id` 与 `passphrase` 严格互斥（同传会触发 120）。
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
 * DSM 7 `Browse.Folder` 根目录兼容策略。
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
  // list_with_filter / count_with_filter 的 album_id 与 album=[id] 均会越界或退化为全库，相册场景严禁调用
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
