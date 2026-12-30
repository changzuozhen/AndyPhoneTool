/**
 * 群晖 Synology Photos 数据源：
 * 复用共享 nasKeychain 的 Foto 会话，支持全空间时间线与指定目录读取、同目录同词干合并（RAW+JPG / MP4+XML）与 1★–5★ 星标回写。
 */
import {
  encodeSynologyForm,
  isSynologySessionExpiredCode,
  mapSynologyError,
} from '@/lib/synology/formEncoding';
import {
  buildNasBaseUrl,
  downloadSynologyThumbToCache,
  postSynologyForm,
  SynologyApiError,
  type NasServerConfig,
} from '@/lib/synology/nasKeychain';
import { groupSynologyStemAssets } from './cullEngine';
import type { CullAsset, SynologyPhotosSpace, SynologyRawItem } from './types';

interface SynoFolderNode {
  id: number;
  name: string;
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

export async function resolvePhotosFolderId(
  baseUrl: string,
  sid: string,
  space: SynologyPhotosSpace,
  folderPath: string,
): Promise<number> {
  const api = space === 'shared' ? 'SYNO.FotoTeam.Browse.Folder' : 'SYNO.Foto.Browse.Folder';
  const segments = folderPath
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean);

  let parentId = 0;
  for (const seg of segments) {
    const resp = await postSynologyForm<{ list?: SynoFolderNode[] }>(baseUrl, '/webapi/entry.cgi', {
      api,
      version: '1',
      method: 'list',
      id: String(parentId),
      offset: '0',
      limit: '200',
      _sid: sid,
    });
    if (!resp.success) {
      const code = resp.error?.code ?? -1;
      throw new SynologyApiError(code, mapSynologyError(code, 'foto'));
    }
    const found = (resp.data?.list ?? []).find(
      (f) => f.name.toLowerCase() === seg.toLowerCase(),
    );
    if (!found) {
      throw new Error(`未找到目录：${seg}`);
    }
    parentId = found.id;
  }
  return parentId;
}

export interface FetchNasPhotoOptions {
  space?: SynologyPhotosSpace;
  folderPath?: string;
  folderId?: number;
  offset?: number;
  limit?: number;
  enableStemGrouping?: boolean;
}

export async function fetchNasPhotoAssets(
  cfg: NasServerConfig,
  sid: string,
  optionsOrLimit: FetchNasPhotoOptions | number = {},
): Promise<CullAsset[]> {
  const opts: FetchNasPhotoOptions =
    typeof optionsOrLimit === 'number' ? { limit: optionsOrLimit } : optionsOrLimit;
  const space: SynologyPhotosSpace = opts.space ?? 'shared';
  const limit = opts.limit ?? 160;
  const offset = opts.offset ?? 0;
  const cleanFolderPath = (opts.folderPath ?? '').trim();

  const baseUrl = buildNasBaseUrl(cfg);
  let resolvedFolderId: number | undefined = opts.folderId;
  if (resolvedFolderId === undefined && cleanFolderPath && cleanFolderPath !== '/') {
    resolvedFolderId = await resolvePhotosFolderId(baseUrl, sid, space, cleanFolderPath);
  }

  const itemApi = space === 'shared' ? 'SYNO.FotoTeam.Browse.Item' : 'SYNO.Foto.Browse.Item';
  const thumbApi = space === 'shared' ? 'SYNO.FotoTeam.Thumbnail' : 'SYNO.Foto.Thumbnail';

  const params: Record<string, string> = {
    api: itemApi,
    version: '1',
    method: 'list',
    offset: String(offset),
    limit: String(limit),
    additional: '["resolution","rating","thumbnail"]',
    _sid: sid,
  };
  if (resolvedFolderId !== undefined) {
    params.folder_id = String(resolvedFolderId);
  }

  const resp = await postSynologyForm<{ list?: SynoBrowseItemRaw[] }>(
    baseUrl,
    '/webapi/entry.cgi',
    params,
  );
  if (!resp.success) {
    const code = resp.error?.code ?? -1;
    throw new SynologyApiError(code, mapSynologyError(code, 'foto'));
  }

  const buildThumbUrl = (itemId: number, cacheKey: string, size: 'sm' | 'm' | 'xl') =>
    `${baseUrl}/webapi/entry.cgi?${encodeSynologyForm({
      api: thumbApi,
      version: '2',
      method: 'get',
      mode: 'download',
      id: String(itemId),
      type: 'unit',
      size,
      cache_key: cacheKey,
      _sid: sid,
    })}`;

  const rawItems: SynologyRawItem[] = (resp.data?.list ?? []).map((it) => {
    const cacheKey = it.additional?.thumbnail?.cache_key ?? `${it.id}_${it.time}`;
    const previewUrl = buildThumbUrl(it.id, cacheKey, 'xl');
    const smallThumbUrl = buildThumbUrl(it.id, cacheKey, 'm');
    return {
      id: it.id,
      filename: it.filename,
      filesize: it.filesize,
      time: it.time,
      type: it.type,
      thumbnailUri: smallThumbUrl,
      previewUri: previewUrl,
      width: it.additional?.resolution?.width,
      height: it.additional?.resolution?.height,
      rating: it.additional?.rating ?? 0,
      folderId: it.folder_id ?? resolvedFolderId,
      folderPath: cleanFolderPath || undefined,
    };
  });

  return groupSynologyStemAssets(rawItems, {
    space,
    enableStemGrouping: opts.enableStemGrouping ?? true,
  });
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
