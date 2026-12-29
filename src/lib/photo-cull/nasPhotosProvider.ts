/**
 * 群晖 Synology Photos 数据源：
 * 复用共享 nasKeychain 的 Foto 会话，读取指定目录、合并 RAW+JPG / MP4+XML 并回写 1★–5★ 星标。
 */
import { encodeSynologyForm, mapSynologyError } from '@/lib/synology/formEncoding';
import {
  buildNasBaseUrl,
  downloadSynologyThumbToCache,
  postSynologyForm,
  SynologyApiError,
  type NasServerConfig,
} from '@/lib/synology/nasKeychain';
import { groupSynologyStemAssets } from './cullEngine';
import type { CullAsset, SynologyRawItem } from './types';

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
  additional?: {
    resolution?: { width?: number; height?: number };
    rating?: number;
    thumbnail?: { cache_key?: string };
  };
}

async function resolvePhotosFolderId(
  baseUrl: string,
  sid: string,
  space: 'shared' | 'personal',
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

export async function fetchNasPhotoAssets(
  cfg: NasServerConfig,
  sid: string,
  limit = 160,
): Promise<CullAsset[]> {
  const baseUrl = buildNasBaseUrl(cfg);
  const folderId = await resolvePhotosFolderId(baseUrl, sid, cfg.photosSpace, cfg.photosFolder);
  const itemApi = cfg.photosSpace === 'shared' ? 'SYNO.FotoTeam.Browse.Item' : 'SYNO.Foto.Browse.Item';
  const thumbApi = cfg.photosSpace === 'shared' ? 'SYNO.FotoTeam.Thumbnail' : 'SYNO.Foto.Thumbnail';

  const resp = await postSynologyForm<{ list?: SynoBrowseItemRaw[] }>(baseUrl, '/webapi/entry.cgi', {
    api: itemApi,
    version: '1',
    method: 'list',
    folder_id: String(folderId),
    offset: '0',
    limit: String(limit),
    additional: '["resolution","rating","thumbnail"]',
    _sid: sid,
  });
  if (!resp.success) {
    const code = resp.error?.code ?? -1;
    throw new SynologyApiError(code, mapSynologyError(code, 'foto'));
  }

  const rawItems: SynologyRawItem[] = (resp.data?.list ?? []).map((it) => {
    const cacheKey = it.additional?.thumbnail?.cache_key ?? `${it.id}_${it.time}`;
    const thumbUrl = `${baseUrl}/webapi/entry.cgi?${encodeSynologyForm({
      api: thumbApi,
      version: '2',
      method: 'get',
      mode: 'download',
      id: String(it.id),
      type: 'unit',
      size: 'xl',
      cache_key: cacheKey,
      _sid: sid,
    })}`;
    return {
      id: it.id,
      filename: it.filename,
      filesize: it.filesize,
      time: it.time,
      type: it.type,
      thumbnailUri: thumbUrl,
      width: it.additional?.resolution?.width,
      height: it.additional?.resolution?.height,
      rating: it.additional?.rating ?? 0,
      folderPath: cfg.photosFolder,
    };
  });

  return groupSynologyStemAssets(rawItems);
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
  updates: { assetId?: string; itemIds: number[]; rating: number }[],
): Promise<{
  succeededCount: number;
  failedCount: number;
  succeededAssetIds: string[];
  failedAssetIds: string[];
}> {
  const baseUrl = buildNasBaseUrl(cfg);
  const api = cfg.photosSpace === 'shared' ? 'SYNO.FotoTeam.Browse.Item' : 'SYNO.Foto.Browse.Item';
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
    try {
      const resp = await postSynologyForm<unknown>(baseUrl, '/webapi/entry.cgi', {
        api,
        version: '1',
        method: 'set',
        id: JSON.stringify(u.itemIds),
        rating: String(u.rating),
        _sid: sid,
      });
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
  return { succeededCount, failedCount, succeededAssetIds, failedAssetIds };
}
