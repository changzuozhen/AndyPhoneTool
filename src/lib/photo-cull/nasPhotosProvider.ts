/**
 * 群晖 Synology Photos 数据源：
 * - 复用共享 nasKeychain 的 Foto 会话，覆盖个人空间（SYNO.Foto.*）与共享空间（SYNO.FotoTeam.*）；
 * - 支持全库时间线（Browse.Item / Browse.Timeline）、文件夹目录树逐级下钻（Browse.Folder）与个人空间相册（Browse.Album）；
 * - 支持 offset+limit 增量分页（移除 160 硬截断）、sm/m/xl 缩略图分级（兼容 Relay 中继降流）与同目录同词干成组写回星标。
 */
import { isSynologySessionExpiredCode, mapSynologyError } from '@/lib/synology/formEncoding';
import {
  buildNasBaseUrl,
  downloadSynologyThumbToCache,
  postSynologyForm,
  SynologyApiError,
  type NasServerConfig,
} from '@/lib/synology/nasKeychain';
import {
  buildSynologyThumbnailUrl,
  groupSynologyStemAssets,
  selectNasGridThumbSize,
} from './cullEngine';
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
  additional?: {
    resolution?: { width?: number; height?: number };
    rating?: number;
    thumbnail?: { cache_key?: string };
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

export async function listNasPhotoFolders(
  cfg: NasServerConfig,
  sid: string,
  options: {
    space: SynologyPhotosSpace;
    parentId?: number;
    offset?: number;
    limit?: number;
  },
): Promise<NasFolderEntry[]> {
  const baseUrl = buildNasBaseUrl(cfg);
  const api =
    options.space === 'shared' ? 'SYNO.FotoTeam.Browse.Folder' : 'SYNO.Foto.Browse.Folder';
  const parentId = options.parentId ?? 0;

  const params: Record<string, string> = {
    api,
    version: '1',
    method: 'list',
    offset: String(options.offset ?? 0),
    limit: String(options.limit ?? 200),
    _sid: sid,
  };
  if (parentId > 0) {
    params.id = String(parentId);
  } else {
    params.id = '0';
  }

  let resp = await postSynologyForm<{ list?: SynoFolderNodeRaw[] }>(
    baseUrl,
    '/webapi/entry.cgi',
    params,
  );
  // 部分 DSM 7 子版本根目录不传 id=0 而需缺省 id（自动获取 root 下第一层目录）
  if (!resp.success && parentId === 0) {
    const fallbackParams = { ...params };
    delete fallbackParams.id;
    const retryResp = await postSynologyForm<{ list?: SynoFolderNodeRaw[] }>(
      baseUrl,
      '/webapi/entry.cgi',
      fallbackParams,
    );
    if (retryResp.success) {
      resp = retryResp;
    }
  }

  if (!resp.success) {
    const code = resp.error?.code ?? -1;
    throw new SynologyApiError(code, mapSynologyError(code, 'foto'));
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
  const resp = await postSynologyForm<{ list?: SynoAlbumNodeRaw[] }>(
    baseUrl,
    '/webapi/entry.cgi',
    {
      api: 'SYNO.Foto.Browse.Album',
      version: '1',
      method: 'list',
      offset: String(options.offset ?? 0),
      limit: String(options.limit ?? 100),
      _sid: sid,
    },
  );
  if (!resp.success) {
    const code = resp.error?.code ?? -1;
    throw new SynologyApiError(code, mapSynologyError(code, 'foto'));
  }

  return (resp.data?.list ?? []).map((al) => ({
    id: al.id,
    name: al.name,
    itemCount: al.item_count ?? 0,
    passphrase: al.passphrase || undefined,
    type: al.type,
    shared: al.shared,
  }));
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
}

export interface NasPhotosPageResult {
  assets: CullAsset[];
  rawCount: number;
  nextOffset: number;
  hasMore: boolean;
  resolvedFolderId?: number;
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
  if (
    options.browseMode !== 'album' &&
    resolvedFolderId === undefined &&
    cleanFolderPath &&
    cleanFolderPath !== '/'
  ) {
    resolvedFolderId = await resolvePhotosFolderId(cfg, sid, space, cleanFolderPath);
  }

  const itemApi = space === 'shared' ? 'SYNO.FotoTeam.Browse.Item' : 'SYNO.Foto.Browse.Item';
  const params: Record<string, string> = {
    api: itemApi,
    version: '1',
    method: 'list',
    offset: String(offset),
    limit: String(limit),
    sort_by: 'takentime',
    sort_direction: options.sortOrder === 'oldest' ? 'asc' : 'desc',
    additional: '["resolution","rating","thumbnail"]',
    _sid: sid,
  };

  if (options.browseMode === 'album' && options.albumId !== undefined) {
    params.album_id = String(options.albumId);
    if (options.albumPassphrase) {
      params.passphrase = options.albumPassphrase;
    }
  } else if (resolvedFolderId !== undefined && resolvedFolderId > 0) {
    params.folder_id = String(resolvedFolderId);
  }

  let resp = await postSynologyForm<{ list?: SynoBrowseItemRaw[] }>(
    baseUrl,
    '/webapi/entry.cgi',
    params,
  );
  // 兼容部分 DSM 7 版本全库或条件相册不支持显式 sort_by 参数的情况
  if (!resp.success && params.sort_by) {
    const fallbackParams = { ...params };
    delete fallbackParams.sort_by;
    delete fallbackParams.sort_direction;
    const retryResp = await postSynologyForm<{ list?: SynoBrowseItemRaw[] }>(
      baseUrl,
      '/webapi/entry.cgi',
      fallbackParams,
    );
    if (retryResp.success) {
      resp = retryResp;
    }
  }

  if (!resp.success) {
    const code = resp.error?.code ?? -1;
    throw new SynologyApiError(code, mapSynologyError(code, 'foto'));
  }

  const rawList = resp.data?.list ?? [];
  const gridThumbSize = selectNasGridThumbSize(cfg.resolvedRoute);
  const subtitleLabel =
    options.browseMode === 'album' && options.albumName
      ? `相册 · ${options.albumName}`
      : cleanFolderPath || undefined;

  const rawItems: SynologyRawItem[] = rawList.map((it) => {
    const cacheKey = it.additional?.thumbnail?.cache_key ?? `${it.id}_${it.time}`;
    const smallThumbUrl = buildSynologyThumbnailUrl({
      baseUrl,
      space,
      itemId: it.id,
      cacheKey,
      sid,
      size: gridThumbSize,
    });
    const xlPreviewUrl = buildSynologyThumbnailUrl({
      baseUrl,
      space,
      itemId: it.id,
      cacheKey,
      sid,
      size: 'xl',
    });
    return {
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
      folderId: it.folder_id ?? resolvedFolderId,
      folderPath: subtitleLabel,
    };
  });

  const grouped = groupSynologyStemAssets(rawItems, {
    space,
    enableStemGrouping: options.enableStemGrouping ?? true,
  });

  return {
    assets: grouped,
    rawCount: rawList.length,
    nextOffset: offset + rawList.length,
    hasMore: rawList.length >= limit,
    resolvedFolderId,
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

export async function resolveNasThumbnailUriIfPinned(
  cfg: NasServerConfig,
  uri: string,
  cacheKey: string,
): Promise<string | null> {
  return downloadSynologyThumbToCache(cfg, uri, cacheKey);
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
    onSessionExpiredRelogin?: () => Promise<string | null>;
  },
): Promise<DeleteNasPhotoGroupsResult> {
  const baseUrl = buildNasBaseUrl(cfg);
  let activeSid = sid;
  let refreshedSid: string | undefined;
  let reloginAttempted = false;

  let succeededCount = 0;
  let succeededFileCount = 0;
  let freedBytes = 0;
  let failedCount = 0;
  const succeededAssetIds: string[] = [];
  const failedGroups: NasDeleteFailureItem[] = [];

  for (const g of groups) {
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

  return {
    succeededCount,
    succeededFileCount,
    freedBytes,
    failedCount,
    succeededAssetIds,
    failedGroups,
    refreshedSid,
  };
}
