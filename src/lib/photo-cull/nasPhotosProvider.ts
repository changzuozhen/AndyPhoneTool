/**
 * 群晖 Synology Photos 数据源：
 * - 复用共享 nasKeychain 的 Foto 会话，覆盖个人空间（SYNO.Foto.*）与共享空间（SYNO.FotoTeam.*）；
 * - 支持全库时间线（Browse.Item / Browse.Timeline）、文件夹目录树逐级下钻（Browse.Folder）与个人空间相册（Browse.Album）；
 * - 支持 offset+limit 增量分页（移除 160 硬截断）、sm/m/xl 缩略图分级（兼容 Relay 中继降流）与同目录同词干成组写回星标。
 */
import { logActionEvent } from '@/lib/diagnostics/appLogger';
import {
  extractSynologyErrorReason,
  isSynologySessionExpiredCode,
  mapSynologyError,
} from '@/lib/synology/formEncoding';
import {
  buildNasBaseUrl,
  downloadNasImageToCacheForVision,
  downloadSynologyThumbToCache,
  postSynologyForm,
  SynologyApiError,
  type NasServerConfig,
} from '@/lib/synology/nasKeychain';
import {
  buildSynologyAlbumBrowseKeyParams,
  buildSynologyFilteredItemParams,
  buildSynologyFolderListParams,
  buildSynologyThumbnailUrl,
  groupSynologyStemAssets,
  negotiateSynologyApiVersion,
  selectNasGridThumbSize,
  shouldFallbackFromSynologyRatingFilter,
  shouldFallbackSynologyRootFolderList,
  shouldRetrySynologyBrowseWithoutSort,
  type NasStarCounts,
  type SynologyApiVersionEntry,
} from './cullEngine';
import { isCrossUserPersonalCleanupGroup } from './crossUserAdminCleanup';
import {
  deleteCrossUserPersonalGroupsViaFileStation,
  mergeNasDeleteResults,
} from './nasAdminCrossUserDeleteRuntime';
import { normalizeFolderJoinPath } from './duplicateCleanupPlan';
import { analyzeNasPageRawDuplicates } from './duplicateDiagnostics';
import { clearSynologyMetadataCapabilityCache } from './synologyMetadataStrategy';
import type { NasThumbDiagExtraMeta } from './nasThumbDiag';
import {
  buildGlobalOneStarFilterParams,
} from './globalOneStarCleanupLogic';
import {
  buildBrowseItemAdditionalList,
  buildNasThumbnailFallbackChain,
  normalizeSynologyVideoDurationSec,
  parseNasThumbnailState,
  resolveNasVideoStreamCandidatesFromAsset,
  shouldDowngradeVideoMetaOnError120,
  type NasRawThumbnailInfo,
  type NasVideoStreamCandidate,
} from './videoStreamHelper';
import type {
  CullAsset,
  CullSortOrder,
  NasAlbumEntry,
  NasBrowseMode,
  NasCleanupGroupItem,
  NasFolderEntry,
  SynologyPhotosSpace,
  SynologyRawItem,
} from './types';

export const NAS_PAGE_SIZE = 80;

const FOTO_API_INFO_QUERY = [
  'SYNO.Foto.Browse.Item',
  'SYNO.FotoTeam.Browse.Item',
  'SYNO.Foto.Browse.Folder',
  'SYNO.FotoTeam.Browse.Folder',
  'SYNO.Foto.Browse.Album',
  'SYNO.Foto.Sharing.Misc',
  'SYNO.Foto.UserInfo',
  'SYNO.Foto.Download',
  'SYNO.FotoTeam.Download',
  'SYNO.Foto.Streaming',
  'SYNO.FotoTeam.Streaming',
].join(',');

const apiInfoCacheByBaseUrl = new Map<string, Record<string, SynologyApiVersionEntry>>();
const apiInfoInFlightByBaseUrl = new Map<
  string,
  Promise<Record<string, SynologyApiVersionEntry> | null>
>();
const videoMetaUnsupportedEndpoints = new Set<string>();
const fotoUserIdCache = new Map<string, number>();

function buildVideoMetaEndpointKey(baseUrl: string, itemApi: string): string {
  return `${baseUrl.trim().replace(/\/+$/, '').toLowerCase()}::${itemApi}`;
}

export function clearFotoApiInfoCache(): void {
  apiInfoCacheByBaseUrl.clear();
  apiInfoInFlightByBaseUrl.clear();
  videoMetaUnsupportedEndpoints.clear();
  fotoUserIdCache.clear();
  clearSynologyMetadataCapabilityCache();
}

async function getFotoApiInfoMap(
  baseUrl: string,
): Promise<Record<string, SynologyApiVersionEntry> | null> {
  const cached = apiInfoCacheByBaseUrl.get(baseUrl);
  if (cached) return cached;
  const inflight = apiInfoInFlightByBaseUrl.get(baseUrl);
  if (inflight) return inflight;

  const task = (async () => {
    try {
      const resp = await postSynologyForm<Record<string, SynologyApiVersionEntry>>(
        baseUrl,
        '/webapi/entry.cgi',
        {
          api: 'SYNO.API.Info',
          version: '1',
          method: 'query',
          query: FOTO_API_INFO_QUERY,
        },
      );
      if (resp.success && resp.data && typeof resp.data === 'object') {
        apiInfoCacheByBaseUrl.set(baseUrl, resp.data);
        return resp.data;
      }
      return null;
    } catch {
      return null;
    } finally {
      apiInfoInFlightByBaseUrl.delete(baseUrl);
    }
  })();

  apiInfoInFlightByBaseUrl.set(baseUrl, task);
  return task;
}

export class NasSharedSpaceRestrictedError extends Error {
  constructor(
    message = '当前账号在共享空间未开放全库或目录权限，已自动回退至「个人空间」',
  ) {
    super(message);
    this.name = 'NasSharedSpaceRestrictedError';
  }
}

interface SynoFolderNodeRaw {
  id: number;
  name: string;
  parent?: number;
}

interface SynoAlbumNodeRaw {
  id: number;
  name: string;
  item_count?: number;
  passphrase?: string;
  type?: string;
  shared?: boolean;
}

interface SynoBrowseItemRaw {
  id: number;
  filename: string;
  filesize: number;
  time: number;
  type: string;
  folder_id?: number;
  owner_user_id?: number;
  additional?: {
    resolution?: { width?: number; height?: number };
    rating?: number;
    thumbnail?: NasRawThumbnailInfo;
    video_meta?: { duration?: number; width?: number; height?: number };
  };
}

export class NasFolderNotFoundError extends Error {
  readonly folderPath: string;
  readonly missingSegment: string;

  constructor(folderPath: string, missingSegment: string) {
    super(`未找到目录：${folderPath}（缺失节点「${missingSegment}」）`);
    this.name = 'NasFolderNotFoundError';
    this.folderPath = folderPath;
    this.missingSegment = missingSegment;
  }
}

export type PostSynologyFormFn = <T>(
  baseUrl: string,
  cgiPath: string,
  params: Record<string, string>,
) => Promise<{ success: boolean; data?: T; error?: { code?: number; errors?: unknown } }>;

export async function listNasPhotoFolders(
  cfg: NasServerConfig,
  sid: string,
  options: {
    space: SynologyPhotosSpace;
    parentId?: number;
    offset?: number;
    limit?: number;
    postFormFn?: PostSynologyFormFn;
    apiInfoOverride?: Record<string, SynologyApiVersionEntry> | null;
  },
): Promise<NasFolderEntry[]> {
  const postForm = options.postFormFn ?? postSynologyForm;
  const baseUrl = buildNasBaseUrl(cfg);
  const api =
    options.space === 'shared' ? 'SYNO.FotoTeam.Browse.Folder' : 'SYNO.Foto.Browse.Folder';
  const apiInfo =
    options.apiInfoOverride !== undefined ? options.apiInfoOverride : await getFotoApiInfoMap(baseUrl);
  const version = negotiateSynologyApiVersion(apiInfo, api, 2, 1);
  const parentId = options.parentId ?? 0;

  const params = buildSynologyFolderListParams({
    api,
    version,
    sid,
    parentId,
    offset: options.offset,
    limit: options.limit,
  });

  let resp = await postForm<{ list?: SynoFolderNodeRaw[] }>(
    baseUrl,
    '/webapi/entry.cgi',
    params,
  );
  // DSM 7 根目录优先缺省 id；若部分机型返回失败或空列表，再回退传 id='0' 重试一次
  if (
    shouldFallbackSynologyRootFolderList({
      parentId,
      success: resp.success,
      listLength: resp.data?.list?.length ?? 0,
      errorCode: resp.error?.code,
    })
  ) {
    const retryResp = await postForm<{ list?: SynoFolderNodeRaw[] }>(
      baseUrl,
      '/webapi/entry.cgi',
      buildSynologyFolderListParams({
        api,
        version,
        sid,
        parentId,
        offset: options.offset,
        limit: options.limit,
        forceRootIdZero: true,
      }),
    );
    if (retryResp.success && ((retryResp.data?.list?.length ?? 0) > 0 || !resp.success)) {
      resp = retryResp;
    }
  }

  if (!resp.success) {
    const code = resp.error?.code ?? -1;
    throw new SynologyApiError(
      code,
      mapSynologyError(code, 'foto', resp.error?.errors),
      resp.error?.errors,
    );
  }

  return (resp.data?.list ?? [])
    .map((node) => ({
      id: node.id,
      name: node.name,
      parentId: node.parent ?? parentId,
    }))
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
}

export async function listNasPersonalAlbums(
  cfg: NasServerConfig,
  sid: string,
  options: { offset?: number; limit?: number } = {},
): Promise<NasAlbumEntry[]> {
  const baseUrl = buildNasBaseUrl(cfg);
  const api = 'SYNO.Foto.Browse.Album';
  const apiInfo = await getFotoApiInfoMap(baseUrl);
  const version = negotiateSynologyApiVersion(apiInfo, api, 4, 1);
  const offset = options.offset ?? 0;
  const limit = options.limit ?? 100;
  const sharingVer = negotiateSynologyApiVersion(apiInfo, 'SYNO.Foto.Sharing.Misc', 1, 1);
  const [resp, sharedWithMeResp] = await Promise.all([
    postSynologyForm<{ list?: SynoAlbumNodeRaw[] }>(baseUrl, '/webapi/entry.cgi', {
      api, version, method: 'list', offset: String(offset), limit: String(limit), ['_sid']: sid,
    }),
    offset === 0
      ? postSynologyForm<{ list?: SynoAlbumNodeRaw[] }>(baseUrl, '/webapi/entry.cgi', {
          api: 'SYNO.Foto.Sharing.Misc', version: sharingVer, method: 'list_shared_with_me',
          offset: '0', limit: String(limit), ['_sid']: sid,
        }).catch(() => null)
      : Promise.resolve(null),
  ]);
  if (!resp.success) {
    const code = resp.error?.code ?? -1;
    throw new SynologyApiError(code, mapSynologyError(code, 'foto', resp.error?.errors), resp.error?.errors);
  }
  const albums: NasAlbumEntry[] = (resp.data?.list ?? []).map((al) => ({
    id: al.id, name: al.name, itemCount: al.item_count ?? 0,
    passphrase: al.passphrase || undefined, type: al.type, shared: al.shared,
  }));
  const seenIds = new Set(albums.map((a) => a.id));
  for (const al of sharedWithMeResp?.success ? (sharedWithMeResp.data?.list ?? []) : []) {
    if (typeof al.id === 'number' && al.id > 0 && al.name && !seenIds.has(al.id)) {
      seenIds.add(al.id);
      albums.push({
        id: al.id, name: al.name, itemCount: al.item_count ?? 0,
        passphrase: al.passphrase || undefined, type: al.type, shared: true, sharedWithMe: true,
      });
    }
  }
  return albums;
}

export async function resolvePhotosFolderId(
  cfg: NasServerConfig,
  sid: string,
  space: SynologyPhotosSpace,
  folderPath: string,
): Promise<number> {
  const segments = folderPath
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean);

  let parentId = 0;
  for (const seg of segments) {
    const children = await listNasPhotoFolders(cfg, sid, {
      space,
      parentId,
      offset: 0,
      limit: 500,
    });
    const found = children.find((f) => f.name.toLowerCase() === seg.toLowerCase());
    if (!found) {
      throw new NasFolderNotFoundError(folderPath, seg);
    }
    parentId = found.id;
  }
  return parentId;
}

export interface FetchNasPhotoOptions {
  space?: SynologyPhotosSpace;
  browseMode?: NasBrowseMode;
  folderPath?: string;
  folderId?: number;
  albumId?: number;
  albumName?: string;
  albumPassphrase?: string;
  sortOrder?: CullSortOrder;
  offset?: number;
  limit?: number;
  enableStemGrouping?: boolean;
  includeTotalCount?: boolean;
  ratingValues?: readonly number[];
}

export interface NasPhotosPageResult {
  assets: CullAsset[];
  rawCount: number;
  nextOffset: number;
  hasMore: boolean;
  resolvedFolderId?: number;
  autoSelectedFolder?: { id: number; path: string };
  totalCount?: number | null;
  usedServerRatingFilter?: boolean;
}

export async function fetchNasPhotoAssetsPage(
  cfg: NasServerConfig,
  sid: string,
  options: FetchNasPhotoOptions = {},
): Promise<NasPhotosPageResult> {
  const space: SynologyPhotosSpace =
    options.browseMode === 'album' ? 'personal' : options.space ?? 'shared';
  const limit = Math.max(1, options.limit ?? NAS_PAGE_SIZE);
  const offset = Math.max(0, options.offset ?? 0);
  const cleanFolderPath = (options.folderPath ?? '').trim();

  const baseUrl = buildNasBaseUrl(cfg);
  let resolvedFolderId: number | undefined = options.folderId;
  let autoSelectedFolder: { id: number; path: string } | undefined;
  if (
    options.browseMode !== 'album' &&
    resolvedFolderId === undefined &&
    cleanFolderPath &&
    cleanFolderPath !== '/'
  ) {
    resolvedFolderId = await resolvePhotosFolderId(cfg, sid, space, cleanFolderPath);
  }

  const itemApi = space === 'shared' ? 'SYNO.FotoTeam.Browse.Item' : 'SYNO.Foto.Browse.Item';
  const apiInfo = await getFotoApiInfoMap(baseUrl);
  const version = negotiateSynologyApiVersion(apiInfo, itemApi, 4, 4);
  const filterVersion = negotiateSynologyApiVersion(apiInfo, itemApi, 2, 2);
  const requestedRatingValues =
    options.browseMode !== 'album' &&
    Array.isArray(options.ratingValues) &&
    options.ratingValues.length > 0
      ? options.ratingValues
      : null;
  let serverFilterActive =
    Boolean(requestedRatingValues) && Number(filterVersion) >= 2;
  const effectiveBrowseMode: NasBrowseMode =
    options.browseMode === 'album'
      ? 'album'
      : options.browseMode === 'folder' || (resolvedFolderId !== undefined && resolvedFolderId > 0)
        ? 'folder'
        : 'timeline';

  const buildBrowseParams = (opts?: {
    folderOverride?: number;
    preferPassphraseOnly?: boolean;
    disableServerFilter?: boolean;
  }): Record<string, string> => {
    const effectiveFolder = opts?.folderOverride ?? resolvedFolderId;
    if (
      !opts?.disableServerFilter &&
      serverFilterActive &&
      requestedRatingValues &&
      options.browseMode !== 'album'
    ) {
      const filteredParams = buildSynologyFilteredItemParams({
        api: itemApi,
        version: filterVersion,
        sid,
        mode: 'list',
        browseMode: effectiveFolder !== undefined && effectiveFolder > 0 ? 'folder' : 'timeline',
        folderId: effectiveFolder,
        ratingValues: requestedRatingValues,
        sortOrder: options.sortOrder,
        offset,
        limit,
      });
      if (filteredParams) {
        return filteredParams;
      }
    }
    const videoMetaKey = buildVideoMetaEndpointKey(baseUrl, itemApi);
    const additionalList = videoMetaUnsupportedEndpoints.has(videoMetaKey)
      ? buildBrowseItemAdditionalList('standard')
      : buildBrowseItemAdditionalList('full_with_video');
    const p: Record<string, string> = {
      api: itemApi,
      version,
      method: 'list',
      offset: String(offset),
      limit: String(limit),
      sort_by: 'takentime',
      sort_direction: options.sortOrder === 'oldest' ? 'asc' : 'desc',
      additional: additionalList,
      _sid: sid,
    };
    if (
      options.browseMode === 'album' &&
      (options.albumId !== undefined || Boolean(options.albumPassphrase?.trim()))
    ) {
      Object.assign(
        p,
        buildSynologyAlbumBrowseKeyParams({
          albumId: options.albumId,
          albumPassphrase: options.albumPassphrase,
          preferPassphraseOnly: opts?.preferPassphraseOnly,
        }),
      );
    } else if (effectiveFolder !== undefined && effectiveFolder > 0) {
      p.folder_id = String(effectiveFolder);
    }
    return p;
  };

  const executeItemList = async (params: Record<string, string>) => {
    let workingParams = { ...params };
    let r = await postSynologyForm<{ list?: SynoBrowseItemRaw[] }>(
      baseUrl,
      '/webapi/entry.cgi',
      workingParams,
    );
    const initialErrDetail = !r.success ? extractSynologyErrorReason(r.error?.errors) : null;
    // 兼容部分 DSM 7 版本全库或条件相册不支持显式 sort_by=takentime（含返回 120）
    if (
      !r.success &&
      shouldRetrySynologyBrowseWithoutSort({
        hasSortBy: Boolean(workingParams.sort_by),
        errorCode: r.error?.code,
        errorName: initialErrDetail?.name,
        errorReason: initialErrDetail?.reason,
      })
    ) {
      const noSortParams = { ...workingParams };
      delete noSortParams.sort_by;
      delete noSortParams.sort_direction;
      const retryResp = await postSynologyForm<{ list?: SynoBrowseItemRaw[] }>(
        baseUrl,
        '/webapi/entry.cgi',
        noSortParams,
      );
      workingParams = noSortParams;
      if (retryResp.success || retryResp.error?.code === 120) {
        r = retryResp;
      }
    }
    // 兼容部分 DSM 7 版本 Browse.Item.list 不支持 additional 中包含 video_meta（返回 120）
    const errAfterSort = !r.success ? extractSynologyErrorReason(r.error?.errors) : null;
    if (
      !r.success &&
      workingParams.additional?.includes('"video_meta"') &&
      shouldDowngradeVideoMetaOnError120(r.error?.code, errAfterSort?.name)
    ) {
      videoMetaUnsupportedEndpoints.add(buildVideoMetaEndpointKey(baseUrl, itemApi));
      const standardParams = {
        ...workingParams,
        additional: buildBrowseItemAdditionalList('standard'),
      };
      const standardResp = await postSynologyForm<{ list?: SynoBrowseItemRaw[] }>(
        baseUrl,
        '/webapi/entry.cgi',
        standardParams,
      );
      workingParams = standardParams;
      if (standardResp.success || standardResp.error?.code === 120) {
        r = standardResp;
      }
    }
    // 兼容极旧版 DSM（仅支持 v1 Browse.Item 且 additional 不允许带 rating）
    if (
      !r.success &&
      r.error?.code === 120 &&
      extractSynologyErrorReason(r.error?.errors)?.name === 'additional'
    ) {
      const legacyParams = {
        ...workingParams,
        additional: buildBrowseItemAdditionalList('legacy_no_rating'),
      };
      const legacyResp = await postSynologyForm<{ list?: SynoBrowseItemRaw[] }>(
        baseUrl,
        '/webapi/entry.cgi',
        legacyParams,
      );
      if (legacyResp.success) {
        r = legacyResp;
      }
    }
    return r;
  };

  const fetchScopeTotalCount = async (opts?: {
    preferPassphraseOnly?: boolean;
    folderOverride?: number;
    disableServerFilter?: boolean;
  }): Promise<number | null> => {
    try {
      const effectiveFolder = opts?.folderOverride ?? resolvedFolderId;
      let p: Record<string, string> | null = null;
      if (
        !opts?.disableServerFilter &&
        serverFilterActive &&
        requestedRatingValues &&
        options.browseMode !== 'album'
      ) {
        p = buildSynologyFilteredItemParams({
          api: itemApi,
          version: filterVersion,
          sid,
          mode: 'count',
          browseMode:
            effectiveFolder !== undefined && effectiveFolder > 0 ? 'folder' : effectiveBrowseMode,
          folderId: effectiveFolder,
          ratingValues: requestedRatingValues,
        });
      }
      if (!p) {
        p = {
          api: itemApi,
          version: '1',
          method: 'count',
          _sid: sid,
        };
        if (
          options.browseMode === 'album' &&
          (options.albumId !== undefined || Boolean(options.albumPassphrase?.trim()))
        ) {
          Object.assign(
            p,
            buildSynologyAlbumBrowseKeyParams({
              albumId: options.albumId,
              albumPassphrase: options.albumPassphrase,
              preferPassphraseOnly: opts?.preferPassphraseOnly,
            }),
          );
        } else if (effectiveFolder !== undefined && effectiveFolder > 0) {
          p.folder_id = String(effectiveFolder);
        }
      }
      const r = await postSynologyForm<{ count?: number }>(
        baseUrl,
        '/webapi/entry.cgi',
        p,
      );
      if (
        r.success &&
        typeof r.data?.count === 'number' &&
        Number.isFinite(r.data.count)
      ) {
        return Math.max(0, Math.floor(r.data.count));
      }
      return null;
    } catch {
      return null;
    }
  };

  const initialCountPromise = options.includeTotalCount ? fetchScopeTotalCount() : null;

  let resp = await executeItemList(buildBrowseParams());
  let usedPassphraseFallback = false;

  // 若服务端不支持 list_with_filter（103/104/120，非 shared id_folder required），自动降级回 Browse.Item.list
  if (
    serverFilterActive &&
    !resp.success &&
    !isSynologySessionExpiredCode(resp.error?.code ?? -1) &&
    shouldFallbackFromSynologyRatingFilter(resp.error?.code) &&
    !(
      resp.error?.code === 120 &&
      space === 'shared' &&
      (resolvedFolderId === undefined || resolvedFolderId <= 0) &&
      extractSynologyErrorReason(resp.error?.errors)?.reason
        ?.toLowerCase()
        .includes('id_folder required')
    )
  ) {
    const fallbackResp = await executeItemList(
      buildBrowseParams({ disableServerFilter: true }),
    );
    if (fallbackResp.success) {
      resp = fallbackResp;
      serverFilterActive = false;
    }
  }

  // 默认个人/拥有者相册仅传 album_id；若因无拥有者权限失败且携带共享 passphrase（非会话过期），回退仅传 passphrase 重试一次
  if (
    options.browseMode === 'album' &&
    !resp.success &&
    !isSynologySessionExpiredCode(resp.error?.code ?? -1) &&
    Boolean(options.albumPassphrase?.trim()) &&
    typeof options.albumId === 'number' &&
    options.albumId > 0
  ) {
    const passphraseResp = await executeItemList(
      buildBrowseParams({ preferPassphraseOnly: true }),
    );
    if (passphraseResp.success) {
      resp = passphraseResp;
      usedPassphraseFallback = true;
    }
  }

  // 共享空间无 folder_id 报 120 (id_folder required for non management user) 时，区分「会话过期伪装 Guest」与「仅子目录授权」
  if (
    !resp.success &&
    resp.error?.code === 120 &&
    space === 'shared' &&
    (resolvedFolderId === undefined || resolvedFolderId <= 0) &&
    extractSynologyErrorReason(resp.error?.errors)?.reason
      ?.toLowerCase()
      .includes('id_folder required')
  ) {
    const userResp = await postSynologyForm<unknown>(baseUrl, '/webapi/entry.cgi', {
      api: 'SYNO.Foto.UserInfo',
      version: '1',
      method: 'get',
      _sid: sid,
    });
    if (!userResp.success && isSynologySessionExpiredCode(userResp.error?.code ?? -1)) {
      const expiredCode = userResp.error?.code ?? 119;
      throw new SynologyApiError(
        expiredCode,
        mapSynologyError(expiredCode, 'foto', userResp.error?.errors),
        userResp.error?.errors,
      );
    }
    const topFolders = await listNasPhotoFolders(cfg, sid, {
      space: 'shared',
      parentId: 0,
      limit: 50,
    });
    if (topFolders.length > 0) {
      const first = topFolders[0];
      resolvedFolderId = first.id;
      autoSelectedFolder = { id: first.id, path: `/${first.name}` };
      resp = await executeItemList(buildBrowseParams({ folderOverride: first.id }));
    } else {
      throw new NasSharedSpaceRestrictedError();
    }
  }

  if (!resp.success) {
    const code = resp.error?.code ?? -1;
    throw new SynologyApiError(
      code,
      mapSynologyError(code, 'foto', resp.error?.errors),
      resp.error?.errors,
    );
  }

  const rawList = resp.data?.list ?? [];
  const gridThumbSize = selectNasGridThumbSize(cfg.resolvedRoute);
  // 共享/带口令相册的 Browse.Item.list 走 album_id 时仍需给 SYNO.Foto.Thumbnail 携带 passphrase，
  // 否则他人共享进同一相册的照片（如不同 owner_user_id）可能缺权限返回 HTTP 错误；
  // 无 passphrase 候选由 buildNasThumbnailFallbackChain 自动追加到回退链末尾兜底。
  const cleanAlbumPassphrase = (options.albumPassphrase ?? '').trim();
  const usedPassphraseKey =
    options.browseMode === 'album' && Boolean(cleanAlbumPassphrase);
  const effectiveThumbPassphrase = usedPassphraseKey ? cleanAlbumPassphrase : undefined;
  const subtitleLabel =
    options.browseMode === 'album' && options.albumName
      ? `相册 · ${options.albumName}`
      : autoSelectedFolder?.path || cleanFolderPath || undefined;

  const cacheKeyById = new Map<number, string>();
  const rawItems: SynologyRawItem[] = rawList.map((it) => {
    const thumbState = parseNasThumbnailState(it.additional?.thumbnail, `${it.id}_${it.time}`);
    const cacheKey = thumbState.cacheKey ?? `${it.id}_${it.time}`;
    cacheKeyById.set(it.id, cacheKey);
    const chain = buildNasThumbnailFallbackChain({
      baseUrl,
      space,
      itemId: it.id,
      cacheKey,
      sid,
      ownerUserId: it.owner_user_id,
      passphrase: effectiveThumbPassphrase,
      thumbState,
      preferredThumbSize: gridThumbSize,
    });
    const durationSec = normalizeSynologyVideoDurationSec(it.additional?.video_meta?.duration);
    return {
      id: it.id,
      filename: it.filename,
      filesize: it.filesize,
      time: it.time,
      type: it.type,
      thumbnailUri: chain.thumbUri,
      previewUri: chain.previewUri,
      thumbFallbackUris: chain.thumbFallbackUris,
      previewFallbackUris: chain.previewFallbackUris,
      thumbReadyState: chain.thumbReadyState,
      ...(durationSec !== undefined ? { durationSec } : {}),
      width: it.additional?.resolution?.width,
      height: it.additional?.resolution?.height,
      rating: it.additional?.rating ?? 0,
      folderId: it.folder_id ?? resolvedFolderId,
      folderPath: subtitleLabel,
      ownerUserId: it.owner_user_id,
    };
  });

  const grouped = groupSynologyStemAssets(rawItems, {
    space,
    enableStemGrouping: options.enableStemGrouping ?? true,
  });

  const firstRaw = rawList[0];
  const pageDiag = analyzeNasPageRawDuplicates(rawItems, grouped, {
    space,
    browseMode: options.browseMode ?? 'timeline',
    offset,
    limit,
    albumId: options.browseMode === 'album' ? options.albumId : undefined,
    albumName: options.browseMode === 'album' ? options.albumName : undefined,
    folderId: resolvedFolderId,
    sortOrder: options.sortOrder,
    enableStemGrouping: options.enableStemGrouping ?? true,
    cacheKeyById,
    thumbPassphraseEnabled: usedPassphraseKey,
    rawItemKeys: firstRaw ? Object.keys(firstRaw) : undefined,
    rawAdditionalKeys:
      firstRaw?.additional && typeof firstRaw.additional === 'object'
        ? Object.keys(firstRaw.additional)
        : undefined,
  });
  logActionEvent(
    'cull.nas.page_diag',
    `NAS 分页诊断 offset=${offset} raw=${rawList.length} grouped=${grouped.length}` +
      (pageDiag.hasAnomalies
        ? `（精确重复组 ${pageDiag.meta.exactDupGroups} / 同秒同尺寸组 ${pageDiag.meta.sameTimeSizeResGroups}）`
        : ''),
    {
      level: pageDiag.hasAnomalies ? 'warn' : 'info',
      meta: pageDiag.meta,
    },
  );

  let totalCount: number | null | undefined;
  if (options.includeTotalCount) {
    if (requestedRatingValues && !serverFilterActive) {
      // 服务端星级过滤降级时，不把未过滤全量总数冒充为过滤总数
      totalCount = null;
    } else {
      totalCount = await initialCountPromise;
      if (usedPassphraseFallback && (totalCount === null || totalCount === undefined)) {
        totalCount = await fetchScopeTotalCount({ preferPassphraseOnly: true });
      } else if (autoSelectedFolder) {
        totalCount = await fetchScopeTotalCount({ folderOverride: autoSelectedFolder.id });
      }
    }
  }

  return {
    assets: grouped,
    rawCount: rawList.length,
    nextOffset: offset + rawList.length,
    hasMore: rawList.length >= limit,
    resolvedFolderId,
    autoSelectedFolder,
    usedServerRatingFilter: serverFilterActive,
    ...(options.includeTotalCount ? { totalCount: totalCount ?? null } : {}),
  };
}

/**
 * 并行查询时间线或指定目录下 1★–5★（可选含 0★）的精确 count_with_filter 统计。
 * 严格跳过 album 场景（P6 实测确认 DSM 不支持按相册调用 count_with_filter）。
 */
export async function fetchNasRatingCountsByStar(
  cfg: NasServerConfig,
  sid: string,
  options: {
    space: SynologyPhotosSpace;
    browseMode: NasBrowseMode;
    folderId?: number;
    folderPath?: string;
    includeZero?: boolean;
  },
): Promise<NasStarCounts | null> {
  if (options.browseMode === 'album') return null;
  const baseUrl = buildNasBaseUrl(cfg);
  let resolvedFolderId = options.folderId;
  const cleanFolderPath = (options.folderPath ?? '').trim();
  if (resolvedFolderId === undefined && cleanFolderPath && cleanFolderPath !== '/') {
    try {
      resolvedFolderId = await resolvePhotosFolderId(
        cfg,
        sid,
        options.space,
        cleanFolderPath,
      );
    } catch {
      return null;
    }
  }

  const itemApi =
    options.space === 'shared' ? 'SYNO.FotoTeam.Browse.Item' : 'SYNO.Foto.Browse.Item';
  const apiInfo = await getFotoApiInfoMap(baseUrl);
  const filterVersion = negotiateSynologyApiVersion(apiInfo, itemApi, 2, 2);
  if (Number(filterVersion) < 2) return null;

  const queryStar = async (star: number): Promise<number | null> => {
    const params = buildSynologyFilteredItemParams({
      api: itemApi,
      version: filterVersion,
      sid,
      mode: 'count',
      browseMode:
        resolvedFolderId !== undefined && resolvedFolderId > 0 ? 'folder' : 'timeline',
      folderId: resolvedFolderId,
      ratingValues: [star],
    });
    if (!params) return null;
    try {
      const r = await postSynologyForm<{ count?: number }>(
        baseUrl,
        '/webapi/entry.cgi',
        params,
      );
      if (
        !r.success ||
        typeof r.data?.count !== 'number' ||
        !Number.isFinite(r.data.count)
      ) {
        return null;
      }
      return Math.max(0, Math.floor(r.data.count));
    } catch {
      return null;
    }
  };

  const stars = options.includeZero ? [0, 1, 2, 3, 4, 5] : [1, 2, 3, 4, 5];
  const results = await Promise.all(stars.map((s) => queryStar(s)));
  if (results.some((v) => v === null)) return null;

  const byStar = new Map<number, number>();
  stars.forEach((s, idx) => byStar.set(s, results[idx] as number));
  const star1 = byStar.get(1) ?? 0;
  const star2 = byStar.get(2) ?? 0;
  const star3 = byStar.get(3) ?? 0;
  const star4 = byStar.get(4) ?? 0;
  const star5 = byStar.get(5) ?? 0;
  return {
    star1,
    star2,
    star3,
    star4,
    star5,
    totalRated: star1 + star2 + star3 + star4 + star5,
    ...(options.includeZero ? { star0: byStar.get(0) ?? 0 } : {}),
  };
}

export interface ScanNasAlbumAnnotatedResult {
  assets: CullAsset[];
  starCounts: NasStarCounts;
  scannedRawCount: number;
  totalRawCount: number | null;
  cancelled: boolean;
}

/**
 * 相册专用可取消全量星标扫描（严格使用 Browse.Item.list limit=500；P6/P9 实测：
 * 363 项约 189ms、11138 项约 8.24s，绝不走会产生越界数据的 list_with_filter）。
 */
export async function scanNasAlbumAnnotatedAssets(
  cfg: NasServerConfig,
  sid: string,
  options: {
    albumId?: number;
    albumName?: string;
    albumPassphrase?: string;
    sortOrder?: CullSortOrder;
    enableStemGrouping?: boolean;
    limitPerPage?: number;
    signal?: { cancelled: boolean };
    onProgress?: (progress: {
      scanned: number;
      total: number | null;
      matched: number;
    }) => void;
  },
): Promise<ScanNasAlbumAnnotatedResult> {
  const space: SynologyPhotosSpace = 'personal';
  const baseUrl = buildNasBaseUrl(cfg);
  const itemApi = 'SYNO.Foto.Browse.Item';
  const apiInfo = await getFotoApiInfoMap(baseUrl);
  const version = negotiateSynologyApiVersion(apiInfo, itemApi, 4, 4);
  const pageLimit = Math.max(80, Math.min(500, options.limitPerPage ?? 500));
  const gridThumbSize = selectNasGridThumbSize(cfg.resolvedRoute);
  const hasValidAlbumId =
    typeof options.albumId === 'number' &&
    Number.isFinite(options.albumId) &&
    options.albumId > 0;
  let usePassphraseOnly = !hasValidAlbumId && Boolean(options.albumPassphrase?.trim());

  const fetchCount = async (preferPassphraseOnly: boolean): Promise<number | null> => {
    try {
      const p: Record<string, string> = {
        api: itemApi,
        version: '1',
        method: 'count',
        _sid: sid,
        ...buildSynologyAlbumBrowseKeyParams({
          albumId: options.albumId,
          albumPassphrase: options.albumPassphrase,
          preferPassphraseOnly,
        }),
      };
      const r = await postSynologyForm<{ count?: number }>(
        baseUrl,
        '/webapi/entry.cgi',
        p,
      );
      if (
        r.success &&
        typeof r.data?.count === 'number' &&
        Number.isFinite(r.data.count)
      ) {
        return Math.max(0, Math.floor(r.data.count));
      }
      return null;
    } catch {
      return null;
    }
  };

  let totalRawCount = await fetchCount(usePassphraseOnly);
  const rawItems: SynologyRawItem[] = [];
  const seenItemIds = new Set<number>();
  let offset = 0;
  let matchedRawCount = 0;
  let cancelled = false;
  let triedPassphraseFallback = false;

  while (true) {
    if (options.signal?.cancelled) {
      cancelled = true;
      break;
    }
    const buildParams = (preferPassphraseOnly: boolean): Record<string, string> => ({
      api: itemApi,
      version,
      method: 'list',
      offset: String(offset),
      limit: String(pageLimit),
      sort_by: 'takentime',
      sort_direction: options.sortOrder === 'oldest' ? 'asc' : 'desc',
      additional: '["resolution","rating","thumbnail"]',
      _sid: sid,
      ...buildSynologyAlbumBrowseKeyParams({
        albumId: options.albumId,
        albumPassphrase: options.albumPassphrase,
        preferPassphraseOnly,
      }),
    });

    let resp = await postSynologyForm<{ list?: SynoBrowseItemRaw[] }>(
      baseUrl,
      '/webapi/entry.cgi',
      buildParams(usePassphraseOnly),
    );
    if (
      !resp.success &&
      shouldRetrySynologyBrowseWithoutSort({
        hasSortBy: true,
        errorCode: resp.error?.code,
        errorName: extractSynologyErrorReason(resp.error?.errors)?.name,
        errorReason: extractSynologyErrorReason(resp.error?.errors)?.reason,
      })
    ) {
      const noSort = buildParams(usePassphraseOnly);
      delete noSort.sort_by;
      delete noSort.sort_direction;
      resp = await postSynologyForm<{ list?: SynoBrowseItemRaw[] }>(
        baseUrl,
        '/webapi/entry.cgi',
        noSort,
      );
    }
    if (
      !resp.success &&
      !triedPassphraseFallback &&
      !usePassphraseOnly &&
      !isSynologySessionExpiredCode(resp.error?.code ?? -1) &&
      Boolean(options.albumPassphrase?.trim()) &&
      hasValidAlbumId
    ) {
      triedPassphraseFallback = true;
      usePassphraseOnly = true;
      const fallbackResp = await postSynologyForm<{ list?: SynoBrowseItemRaw[] }>(
        baseUrl,
        '/webapi/entry.cgi',
        buildParams(true),
      );
      if (fallbackResp.success) {
        resp = fallbackResp;
        if (totalRawCount === null) {
          totalRawCount = await fetchCount(true);
        }
      }
    }

    if (!resp.success) {
      const code = resp.error?.code ?? -1;
      throw new SynologyApiError(
        code,
        mapSynologyError(code, 'foto', resp.error?.errors),
        resp.error?.errors,
      );
    }

    const batch = resp.data?.list ?? [];
    const cleanBatchPassphrase = (options.albumPassphrase ?? '').trim();
    const effectiveThumbPassphrase = cleanBatchPassphrase || undefined;
    const subtitleLabel = options.albumName ? `相册 · ${options.albumName}` : undefined;

    for (const it of batch) {
      if (seenItemIds.has(it.id)) continue;
      seenItemIds.add(it.id);
      const rating = it.additional?.rating ?? 0;
      if (rating > 0) matchedRawCount += 1;
      const thumbState = parseNasThumbnailState(it.additional?.thumbnail, `${it.id}_${it.time}`);
      const cacheKey = thumbState.cacheKey ?? `${it.id}_${it.time}`;
      const chain = buildNasThumbnailFallbackChain({
        baseUrl,
        space,
        itemId: it.id,
        cacheKey,
        sid,
        ownerUserId: it.owner_user_id,
        passphrase: effectiveThumbPassphrase,
        thumbState,
        preferredThumbSize: gridThumbSize,
      });
      const durationSec = normalizeSynologyVideoDurationSec(it.additional?.video_meta?.duration);
      rawItems.push({
        id: it.id,
        filename: it.filename,
        filesize: it.filesize,
        time: it.time,
        type: it.type,
        thumbnailUri: chain.thumbUri,
        previewUri: chain.previewUri,
        thumbFallbackUris: chain.thumbFallbackUris,
        previewFallbackUris: chain.previewFallbackUris,
        thumbReadyState: chain.thumbReadyState,
        ...(durationSec !== undefined ? { durationSec } : {}),
        width: it.additional?.resolution?.width,
        height: it.additional?.resolution?.height,
        rating,
        folderId: it.folder_id,
        folderPath: subtitleLabel,
        ownerUserId: it.owner_user_id,
      });
    }

    offset += batch.length;
    options.onProgress?.({
      scanned: offset,
      total: totalRawCount,
      matched: matchedRawCount,
    });
    if (batch.length < pageLimit) break;
    if (totalRawCount !== null && offset >= totalRawCount) break;
  }

  const grouped = groupSynologyStemAssets(rawItems, {
    space,
    enableStemGrouping: options.enableStemGrouping ?? true,
  });
  const ratedAssets = grouped.filter((a) => (a.rating ?? 0) > 0);
  const starCounts: NasStarCounts = {
    star1: 0,
    star2: 0,
    star3: 0,
    star4: 0,
    star5: 0,
    totalRated: ratedAssets.length,
  };
  for (const asset of ratedAssets) {
    const r = asset.rating ?? 0;
    if (r >= 5) starCounts.star5 += 1;
    else if (r === 4) starCounts.star4 += 1;
    else if (r === 3) starCounts.star3 += 1;
    else if (r === 2) starCounts.star2 += 1;
    else if (r === 1) starCounts.star1 += 1;
  }

  return {
    assets: ratedAssets,
    starCounts,
    scannedRawCount: offset,
    totalRawCount,
    cancelled,
  };
}

export async function fetchNasPhotoAssets(
  cfg: NasServerConfig,
  sid: string,
  optionsOrLimit: FetchNasPhotoOptions | number = {},
): Promise<CullAsset[]> {
  const opts: FetchNasPhotoOptions =
    typeof optionsOrLimit === 'number' ? { limit: optionsOrLimit } : optionsOrLimit;
  const page = await fetchNasPhotoAssetsPage(cfg, sid, opts);
  return page.assets;
}

const pinnedInFlight = new Map<string, Promise<string | null>>();
const visionInFlight = new Map<string, Promise<string | null>>();

export async function resolveNasVideoStreamCandidates(
  cfg: NasServerConfig,
  sid: string,
  asset: Pick<
    CullAsset,
    'id' | 'ownerUserId' | 'synologyItemIds' | 'videoStreamUrl' | 'videoDownloadUrl'
  > & {
    itemId?: number;
    space?: SynologyPhotosSpace;
    passphrase?: string;
    cacheKey?: string;
  },
  options?: {
    apiInfoOverride?: Record<string, SynologyApiVersionEntry> | null;
  },
): Promise<NasVideoStreamCandidate[]> {
  const baseUrl = buildNasBaseUrl(cfg);
  const apiInfo =
    options?.apiInfoOverride !== undefined
      ? options.apiInfoOverride
      : await getFotoApiInfoMap(baseUrl);
  return resolveNasVideoStreamCandidatesFromAsset({
    cfg,
    sid,
    asset,
    apiInfo,
  });
}

export async function resolveNasThumbnailUriIfPinned(
  cfg: NasServerConfig,
  uri: string,
  cacheKey: string,
  diagMeta?: NasThumbDiagExtraMeta,
): Promise<string | null> {
  const existing = pinnedInFlight.get(cacheKey);
  if (existing) {
    return existing;
  }
  const task = downloadSynologyThumbToCache(cfg, uri, cacheKey, diagMeta).finally(() => {
    pinnedInFlight.delete(cacheKey);
  });
  pinnedInFlight.set(cacheKey, task);
  return task;
}

export async function resolveNasVisionCacheUri(
  cfg: NasServerConfig,
  uri: string,
  cacheKey: string,
  diagMeta?: NasThumbDiagExtraMeta,
): Promise<string | null> {
  const pendingPinned = pinnedInFlight.get(cacheKey);
  if (pendingPinned) {
    try {
      const pinnedUri = await pendingPinned;
      if (pinnedUri) {
        return pinnedUri;
      }
    } catch {
      // Fall through to vision cache download if pinned download failed.
    }
  }
  const existingVision = visionInFlight.get(cacheKey);
  if (existingVision) {
    return existingVision;
  }
  const task = downloadNasImageToCacheForVision(cfg, uri, cacheKey, diagMeta).finally(() => {
    visionInFlight.delete(cacheKey);
  });
  visionInFlight.set(cacheKey, task);
  return task;
}

export async function updateNasPhotoRatings(
  cfg: NasServerConfig,
  sid: string,
  updates: { assetId?: string; space?: SynologyPhotosSpace; itemIds: number[]; rating: number }[],
  options?: {
    defaultSpace?: SynologyPhotosSpace;
    onSessionExpiredRelogin?: () => Promise<string | null>;
  },
): Promise<{
  succeededCount: number;
  failedCount: number;
  succeededAssetIds: string[];
  failedAssetIds: string[];
  refreshedSid?: string;
}> {
  const baseUrl = buildNasBaseUrl(cfg);
  const fallbackSpace: SynologyPhotosSpace = options?.defaultSpace ?? 'shared';
  let activeSid = sid;
  let refreshedSid: string | undefined;
  let reloginAttempted = false;

  let succeededCount = 0;
  let failedCount = 0;
  const succeededAssetIds: string[] = [];
  const failedAssetIds: string[] = [];

  for (const u of updates) {
    if (u.itemIds.length === 0) {
      failedCount += 1;
      if (u.assetId) failedAssetIds.push(u.assetId);
      continue;
    }
    const itemSpace = u.space ?? fallbackSpace;
    const api = itemSpace === 'shared' ? 'SYNO.FotoTeam.Browse.Item' : 'SYNO.Foto.Browse.Item';

    const executeSet = async (token: string) =>
      postSynologyForm<unknown>(baseUrl, '/webapi/entry.cgi', {
        api,
        version: '1',
        method: 'set',
        id: JSON.stringify(u.itemIds),
        rating: String(u.rating),
        _sid: token,
      });

    try {
      let resp = await executeSet(activeSid);
      if (
        !resp.success &&
        isSynologySessionExpiredCode(resp.error?.code ?? -1) &&
        !reloginAttempted &&
        options?.onSessionExpiredRelogin
      ) {
        reloginAttempted = true;
        const newSid = await options.onSessionExpiredRelogin();
        if (newSid) {
          activeSid = newSid;
          refreshedSid = newSid;
          resp = await executeSet(activeSid);
        }
      }

      if (resp.success) {
        succeededCount += 1;
        if (u.assetId) succeededAssetIds.push(u.assetId);
      } else {
        failedCount += 1;
        if (u.assetId) failedAssetIds.push(u.assetId);
      }
    } catch {
      failedCount += 1;
      if (u.assetId) failedAssetIds.push(u.assetId);
    }
  }
  return { succeededCount, failedCount, succeededAssetIds, failedAssetIds, refreshedSid };
}

export interface NasDeleteFailureItem {
  assetId: string;
  title: string;
  reason: string;
}

export interface DeleteNasPhotoGroupsResult {
  succeededCount: number;
  succeededFileCount: number;
  freedBytes: number;
  failedCount: number;
  succeededAssetIds: string[];
  failedGroups: NasDeleteFailureItem[];
  refreshedSid?: string;
  aborted?: boolean;
}

export interface GlobalOneStarSpaceFetchResult {
  space: SynologyPhotosSpace;
  rawItems: SynologyRawItem[];
  serverTotalCount: number | null;
  truncated: boolean;
  filteredOutMismatchCount: number;
  durationMs: number;
  refreshedSid?: string;
  error?: string;
  errorCode?: number;
}

/**
 * DSM 7.2+ / Synology Photos 1.9+ 全局 1★ 直查：
 * - 走 SYNO.Foto(Team).Browse.Item list_with_filter / count_with_filter（rating=[1]）；
 * - 严格按客户端 rating === 1 再次校验防异常过滤误返回；
 * - 支持会话过期单次静默重登。
 */
export async function fetchGlobalOneStarRawItems(
  cfg: NasServerConfig,
  sid: string,
  space: SynologyPhotosSpace,
  options?: {
    pageSize?: number;
    maxItems?: number;
    onSessionExpiredRelogin?: () => Promise<string | null>;
  },
): Promise<GlobalOneStarSpaceFetchResult> {
  const startedAt = Date.now();
  const baseUrl = buildNasBaseUrl(cfg);
  const itemApi = space === 'shared' ? 'SYNO.FotoTeam.Browse.Item' : 'SYNO.Foto.Browse.Item';
  const apiInfo = await getFotoApiInfoMap(baseUrl);
  const version = negotiateSynologyApiVersion(apiInfo, itemApi, 2, 2);
  const pageSize = Math.max(1, Math.min(500, options?.pageSize ?? 200));
  const maxItems = Math.max(pageSize, options?.maxItems ?? 2000);
  const gridThumbSize = selectNasGridThumbSize(cfg.resolvedRoute);

  let activeSid = sid;
  let refreshedSid: string | undefined;
  let reloginAttempted = false;

  const execForm = async <T>(params: Record<string, string>) => {
    let resp = await postSynologyForm<T>(baseUrl, '/webapi/entry.cgi', params);
    if (
      !resp.success &&
      isSynologySessionExpiredCode(resp.error?.code ?? -1) &&
      !reloginAttempted &&
      options?.onSessionExpiredRelogin
    ) {
      reloginAttempted = true;
      const newSid = await options.onSessionExpiredRelogin();
      if (newSid) {
        activeSid = newSid;
        refreshedSid = newSid;
        resp = await postSynologyForm<T>(baseUrl, '/webapi/entry.cgi', {
          ...params,
          _sid: activeSid,
        });
      }
    }
    return resp;
  };

  try {
    const countResp = await execForm<{ count?: number }>(
      buildGlobalOneStarFilterParams({
        space,
        version,
        sid: activeSid,
        mode: 'count',
      }),
    );
    const serverTotalCount =
      countResp.success &&
      typeof countResp.data?.count === 'number' &&
      Number.isFinite(countResp.data.count)
        ? Math.max(0, Math.floor(countResp.data.count))
        : null;

    if (serverTotalCount === 0) {
      return {
        space,
        rawItems: [],
        serverTotalCount: 0,
        truncated: false,
        filteredOutMismatchCount: 0,
        durationMs: Date.now() - startedAt,
        refreshedSid,
      };
    }

    const rawItems: SynologyRawItem[] = [];
    const seenIds = new Set<number>();
    let offset = 0;
    let truncated = false;
    let filteredOutMismatchCount = 0;

    while (rawItems.length < maxItems) {
      const listResp = await execForm<{ list?: SynoBrowseItemRaw[] }>(
        buildGlobalOneStarFilterParams({
          space,
          version,
          sid: activeSid,
          mode: 'list',
          offset,
          limit: pageSize,
        }),
      );
      if (!listResp.success) {
        const code = listResp.error?.code ?? -1;
        return {
          space,
          rawItems,
          serverTotalCount,
          truncated: false,
          filteredOutMismatchCount,
          durationMs: Date.now() - startedAt,
          refreshedSid,
          errorCode: code,
          error: mapSynologyError(code, 'foto', listResp.error?.errors),
        };
      }

      const batch = listResp.data?.list ?? [];
      for (const it of batch) {
        if (seenIds.has(it.id)) continue;
        seenIds.add(it.id);
        const itemRating = it.additional?.rating ?? 0;
        if (itemRating !== 1) {
          filteredOutMismatchCount += 1;
          continue;
        }
        const cacheKey = it.additional?.thumbnail?.cache_key ?? `${it.id}_${it.time}`;
        const smallThumbUrl = buildSynologyThumbnailUrl({
          baseUrl,
          space,
          itemId: it.id,
          cacheKey,
          sid: activeSid,
          size: gridThumbSize,
          ownerUserId: it.owner_user_id,
        });
        const xlPreviewUrl = buildSynologyThumbnailUrl({
          baseUrl,
          space,
          itemId: it.id,
          cacheKey,
          sid: activeSid,
          size: 'xl',
          ownerUserId: it.owner_user_id,
        });
        rawItems.push({
          id: it.id,
          filename: it.filename,
          filesize: it.filesize,
          time: it.time,
          type: it.type,
          thumbnailUri: smallThumbUrl,
          previewUri: xlPreviewUrl,
          width: it.additional?.resolution?.width,
          height: it.additional?.resolution?.height,
          rating: itemRating,
          folderId: it.folder_id,
          ownerUserId: it.owner_user_id,
        });
      }

      offset += batch.length;
      if (batch.length < pageSize) break;
      if (serverTotalCount !== null && offset >= serverTotalCount) break;
      if (rawItems.length >= maxItems) {
        truncated = true;
        break;
      }
    }

    return {
      space,
      rawItems,
      serverTotalCount,
      truncated,
      filteredOutMismatchCount,
      durationMs: Date.now() - startedAt,
      refreshedSid,
    };
  } catch (err) {
    return {
      space,
      rawItems: [],
      serverTotalCount: null,
      truncated: false,
      filteredOutMismatchCount: 0,
      durationMs: Date.now() - startedAt,
      refreshedSid,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function getCurrentFotoUserId(
  cfg: NasServerConfig,
  sid: string,
): Promise<number | null> {
  try {
    const baseUrl = buildNasBaseUrl(cfg);
    const resp = await postSynologyForm<{ user_id?: number; id?: number }>(
      baseUrl,
      '/webapi/entry.cgi',
      {
        api: 'SYNO.Foto.UserInfo',
        version: '1',
        method: 'get',
        _sid: sid,
      },
    );
    if (!resp.success || !resp.data) return null;
    const candidate = resp.data.user_id ?? resp.data.id;
    return typeof candidate === 'number' && Number.isFinite(candidate) && candidate > 0
      ? Math.floor(candidate)
      : null;
  } catch {
    return null;
  }
}

export async function getCachedCurrentFotoUserId(cfg: NasServerConfig, sid: string): Promise<number | null> {
  if (!sid) return null;
  const key = `${buildNasBaseUrl(cfg)}::${sid}`;
  if (fotoUserIdCache.has(key)) return fotoUserIdCache.get(key)!;
  const uid = await getCurrentFotoUserId(cfg, sid);
  if (uid !== null) fotoUserIdCache.set(key, uid);
  return uid;
}

/**
 * 浅层 BFS 解析指定空间目标 folderId 的可读目录路径。
 */
export async function resolveNasFolderPathsMap(
  cfg: NasServerConfig,
  sid: string,
  space: SynologyPhotosSpace,
  targetFolderIds: ReadonlySet<number>,
  options?: { maxFoldersWalked?: number; maxDepth?: number },
): Promise<Map<number, string>> {
  const map = new Map<number, string>();
  if (targetFolderIds.size === 0) return map;

  const maxWalked = options?.maxFoldersWalked ?? 600;
  const maxDepth = options?.maxDepth ?? 6;
  const queue: Array<{ id: number; path: string; depth: number }> = [
    { id: 0, path: '/', depth: 0 },
  ];
  let walked = 0;

  const allResolved = () => {
    for (const id of targetFolderIds) {
      if (!map.has(id)) return false;
    }
    return true;
  };

  while (queue.length > 0 && !allResolved() && walked < maxWalked) {
    const cur = queue.shift()!;
    if (cur.depth >= maxDepth) continue;
    try {
      const children = await listNasPhotoFolders(cfg, sid, {
        space,
        parentId: cur.id,
        offset: 0,
        limit: 500,
      });
      for (const ch of children) {
        walked += 1;
        const fullPath = normalizeFolderJoinPath(cur.path, ch.name);
        map.set(ch.id, fullPath);
        if (walked < maxWalked) {
          queue.push({ id: ch.id, path: fullPath, depth: cur.depth + 1 });
        }
      }
    } catch {
      // 跳过无权限或读取失败的目录节点
    }
  }
  return map;
}

/**
 * 拉取指定目录内完整原始条目（用于按同词干核对并展开副文件及其各自星级）。
 */
export async function fetchNasFolderRawItemsForExpansion(
  cfg: NasServerConfig,
  sid: string,
  space: SynologyPhotosSpace,
  folderId: number,
  options?: { limitPerPage?: number; maxPages?: number },
): Promise<SynologyRawItem[]> {
  const baseUrl = buildNasBaseUrl(cfg);
  const itemApi = space === 'shared' ? 'SYNO.FotoTeam.Browse.Item' : 'SYNO.Foto.Browse.Item';
  const apiInfo = await getFotoApiInfoMap(baseUrl);
  const version = negotiateSynologyApiVersion(apiInfo, itemApi, 4, 2);
  const gridThumbSize = selectNasGridThumbSize(cfg.resolvedRoute);
  const limit = Math.max(1, Math.min(500, options?.limitPerPage ?? 500));
  const maxPages = Math.max(1, options?.maxPages ?? 8);
  const items: SynologyRawItem[] = [];

  for (let page = 0; page < maxPages; page += 1) {
    const offset = page * limit;
    const resp = await postSynologyForm<{ list?: SynoBrowseItemRaw[] }>(
      baseUrl,
      '/webapi/entry.cgi',
      {
        api: itemApi,
        version,
        method: 'list',
        folder_id: String(folderId),
        offset: String(offset),
        limit: String(limit),
        additional: '["resolution","rating","thumbnail"]',
        _sid: sid,
      },
    );
    if (!resp.success) {
      break;
    }
    const batch = resp.data?.list ?? [];
    for (const it of batch) {
      const cacheKey = it.additional?.thumbnail?.cache_key ?? `${it.id}_${it.time}`;
      const smallThumbUrl = buildSynologyThumbnailUrl({
        baseUrl,
        space,
        itemId: it.id,
        cacheKey,
        sid,
        size: gridThumbSize,
        ownerUserId: it.owner_user_id,
      });
      const xlPreviewUrl = buildSynologyThumbnailUrl({
        baseUrl,
        space,
        itemId: it.id,
        cacheKey,
        sid,
        size: 'xl',
        ownerUserId: it.owner_user_id,
      });
      items.push({
        id: it.id,
        filename: it.filename,
        filesize: it.filesize,
        time: it.time,
        type: it.type,
        thumbnailUri: smallThumbUrl,
        previewUri: xlPreviewUrl,
        width: it.additional?.resolution?.width,
        height: it.additional?.resolution?.height,
        rating: it.additional?.rating ?? 0,
        folderId: it.folder_id ?? folderId,
        ownerUserId: it.owner_user_id,
      });
    }
    if (batch.length < limit) break;
  }

  return items;
}

/**
 * Layer 6 阶段二高危二次确认后执行群晖原文件删除：
 * - 按同词干整组 itemIds 调用 SYNO.Foto(Team).Browse.Item method=delete；
 * - 若特定 DSM 版本返回 102/103（方法由后台文件任务提供），平滑回退至 BackgroundTask.File method=delete；
 * - 支持会话过期（105/106/107/119）单次静默重登续传，单组失败不中断其余组并保留失败组供一键重试。
 */
export async function deleteNasPhotoGroups(
  cfg: NasServerConfig,
  sid: string,
  groups: readonly NasCleanupGroupItem[],
  options?: {
    currentFotoUserId?: number | null;
    albumPassphrase?: string;
    onSessionExpiredRelogin?: () => Promise<string | null>;
    onProgress?: (info: { done: number; total: number; currentTitle: string }) => void;
    abortSignal?: { aborted: boolean };
  },
): Promise<DeleteNasPhotoGroupsResult> {
  const baseUrl = buildNasBaseUrl(cfg);
  let activeSid = sid;
  let refreshedSid: string | undefined;
  let reloginAttempted = false;
  const effectiveUid =
    options?.currentFotoUserId !== undefined
      ? options.currentFotoUserId
      : await getCachedCurrentFotoUserId(cfg, activeSid);
  const regularGroups: NasCleanupGroupItem[] = [];
  const crossUserGroups: NasCleanupGroupItem[] = [];
  for (const g of groups) {
    if (isCrossUserPersonalCleanupGroup(g, effectiveUid)) crossUserGroups.push(g);
    else regularGroups.push(g);
  }

  let succeededCount = 0;
  let succeededFileCount = 0;
  let freedBytes = 0;
  let failedCount = 0;
  const succeededAssetIds: string[] = [];
  const failedGroups: NasDeleteFailureItem[] = [];
  let aborted = false;

  for (let idx = 0; idx < regularGroups.length; idx += 1) {
    if (options?.abortSignal?.aborted) {
      aborted = true;
      break;
    }
    const g = regularGroups[idx];
    options?.onProgress?.({ done: idx, total: groups.length, currentTitle: g.title });
    if (g.itemIds.length === 0) {
      failedCount += 1;
      failedGroups.push({
        assetId: g.assetId,
        title: g.title,
        reason: '缺少群晖条目 ID',
      });
      continue;
    }

    const browseApi =
      g.space === 'shared' ? 'SYNO.FotoTeam.Browse.Item' : 'SYNO.Foto.Browse.Item';
    const bgTaskApi =
      g.space === 'shared'
        ? 'SYNO.FotoTeam.BackgroundTask.File'
        : 'SYNO.Foto.BackgroundTask.File';

    const executeDelete = async (token: string) => {
      const primaryResp = await postSynologyForm<unknown>(baseUrl, '/webapi/entry.cgi', {
        api: browseApi,
        version: '1',
        method: 'delete',
        id: JSON.stringify(g.itemIds),
        _sid: token,
      });
      if (
        !primaryResp.success &&
        (primaryResp.error?.code === 102 || primaryResp.error?.code === 103)
      ) {
        return postSynologyForm<unknown>(baseUrl, '/webapi/entry.cgi', {
          api: bgTaskApi,
          version: '1',
          method: 'delete',
          id: JSON.stringify(g.itemIds),
          _sid: token,
        });
      }
      return primaryResp;
    };

    try {
      let resp = await executeDelete(activeSid);
      if (
        !resp.success &&
        isSynologySessionExpiredCode(resp.error?.code ?? -1) &&
        !reloginAttempted &&
        options?.onSessionExpiredRelogin
      ) {
        reloginAttempted = true;
        const newSid = await options.onSessionExpiredRelogin();
        if (newSid) {
          activeSid = newSid;
          refreshedSid = newSid;
          resp = await executeDelete(activeSid);
        }
      }

      if (resp.success) {
        succeededCount += 1;
        succeededFileCount += g.files.length;
        freedBytes += g.totalBytes;
        succeededAssetIds.push(g.assetId);
      } else {
        const code = resp.error?.code ?? -1;
        failedCount += 1;
        failedGroups.push({
          assetId: g.assetId,
          title: g.title,
          reason: mapSynologyError(code, 'foto'),
        });
      }
    } catch (err) {
      failedCount += 1;
      failedGroups.push({
        assetId: g.assetId,
        title: g.title,
        reason: err instanceof Error ? err.message : String(err),
      });
    }
  }

  const baseResult: DeleteNasPhotoGroupsResult = {
    succeededCount,
    succeededFileCount,
    freedBytes,
    failedCount,
    succeededAssetIds,
    failedGroups,
    refreshedSid,
    aborted,
  };
  if (crossUserGroups.length > 0 && !aborted) {
    const crossRes = await deleteCrossUserPersonalGroupsViaFileStation(cfg, activeSid, crossUserGroups, {
      currentFotoUserId: effectiveUid,
      albumPassphrase: options?.albumPassphrase,
      onSessionExpiredRelogin: options?.onSessionExpiredRelogin,
      onProgress: options?.onProgress
        ? (p) => options.onProgress!({ ...p, done: regularGroups.length + p.done, total: groups.length })
        : undefined,
      abortSignal: options?.abortSignal,
    });
    return mergeNasDeleteResults(baseResult, crossRes);
  }
  return baseResult;
}
