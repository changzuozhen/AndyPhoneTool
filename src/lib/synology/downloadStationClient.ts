/**
 * Synology Download Station & File Station 目录浏览客户端：
 * - 任务列表与总速率统计（SYNO.DownloadStation.Task list）
 * - URI / magnet 链接创建任务（SYNO.DownloadStation.Task v3 create）
 * - .torrent 文件上传创建任务（SYNO.DownloadStation2.Task v2 entry.cgi multipart）
 * - 暂停 / 恢复 / 删除任务 & 共享文件夹选择器
 */
import NasTlsClient from 'nas-tls-client';
import {
  encodeSynologyForm,
  mapSynologyError,
  sanitizeTorrentFilename,
} from './formEncoding';
import {
  buildNasBaseUrl,
  postSynologyForm,
  SynologyApiError,
  uploadSynologyMultipart,
  type NasServerConfig,
} from './nasKeychain';

export type DownloadTaskStatus =
  | 'downloading'
  | 'seeding'
  | 'paused'
  | 'finished'
  | 'waiting'
  | 'hash_checking'
  | 'filehosting_waiting'
  | 'extracting'
  | 'error'
  | string;

export type DownloadFilterKey =
  | 'all'
  | 'downloading'
  | 'seeding'
  | 'paused'
  | 'finished'
  | 'error';

export interface DownloadTaskItem {
  id: string;
  title: string;
  size: number;
  status: DownloadTaskStatus;
  type: string;
  destination: string;
  speedDownload: number;
  speedUpload: number;
  sizeDownloaded: number;
  sizeUploaded: number;
  progress: number; // 0..1
  etaSeconds: number;
  uri?: string;
}

export interface NasFolderNode {
  name: string;
  path: string;
  isShare: boolean;
}

interface RawSynoTask {
  id: string;
  title: string;
  size: number;
  status: string;
  type: string;
  additional?: {
    detail?: {
      destination?: string;
      uri?: string;
    };
    transfer?: {
      size_downloaded?: number;
      size_uploaded?: number;
      speed_download?: number;
      speed_upload?: number;
    };
  };
}

export async function listDownloadTasks(
  cfg: NasServerConfig,
  sid: string,
): Promise<DownloadTaskItem[]> {
  const baseUrl = buildNasBaseUrl(cfg);
  const resp = await postSynologyForm<{ tasks?: RawSynoTask[] }>(
    baseUrl,
    '/webapi/DownloadStation/task.cgi',
    {
      api: 'SYNO.DownloadStation.Task',
      version: '1',
      method: 'list',
      additional: 'transfer,detail',
      _sid: sid,
    },
  );
  if (!resp.success) {
    const code = resp.error?.code ?? -1;
    throw new SynologyApiError(code, mapSynologyError(code, 'ds'));
  }

  return (resp.data?.tasks ?? []).map((t) => {
    const size = Number(t.size) || 0;
    const downloaded = Number(t.additional?.transfer?.size_downloaded) || 0;
    const speedDown = Number(t.additional?.transfer?.speed_download) || 0;
    const speedUp = Number(t.additional?.transfer?.speed_upload) || 0;
    const remaining = Math.max(0, size - downloaded);
    const etaSeconds = speedDown > 0 && remaining > 0 ? remaining / speedDown : 0;
    const progress = size > 0 ? Math.min(1, Math.max(0, downloaded / size)) : 0;

    return {
      id: t.id,
      title: t.title,
      size,
      status: t.status,
      type: t.type,
      destination: t.additional?.detail?.destination ?? '',
      uri: t.additional?.detail?.uri,
      speedDownload: speedDown,
      speedUpload: speedUp,
      sizeDownloaded: downloaded,
      sizeUploaded: Number(t.additional?.transfer?.size_uploaded) || 0,
      progress,
      etaSeconds,
    };
  });
}

export async function createTaskFromUri(
  cfg: NasServerConfig,
  sid: string,
  uri: string,
  destination?: string,
): Promise<void> {
  const baseUrl = buildNasBaseUrl(cfg);
  const params: Record<string, string> = {
    api: 'SYNO.DownloadStation.Task',
    version: '3',
    method: 'create',
    uri: uri.trim(),
    _sid: sid,
  };
  if (destination && destination.trim()) {
    params.destination = destination.trim().replace(/^\/+/, '');
  }
  const resp = await postSynologyForm<unknown>(
    baseUrl,
    '/webapi/DownloadStation/task.cgi',
    params,
  );
  if (!resp.success) {
    const code = resp.error?.code ?? -1;
    throw new SynologyApiError(code, mapSynologyError(code, 'ds'));
  }
}

export async function createTaskFromTorrentFile(
  cfg: NasServerConfig,
  sid: string,
  file: { uri: string; name: string; mimeType?: string; file?: File },
  destination?: string,
): Promise<void> {
  const baseUrl = buildNasBaseUrl(cfg);
  const cleanDest = (destination ?? '').trim().replace(/^\/+/, '');
  const safeName = sanitizeTorrentFilename(file.name);

  const fields: [string, string][] = [
    ['api', 'SYNO.DownloadStation2.Task'],
    ['method', 'create'],
    ['version', '2'],
    ['type', '"file"'],
    ['destination', JSON.stringify(cleanDest)],
    ['create_list', 'false'],
    ['mtime', String(Date.now())],
    ['file', '["torrent"]'],
  ];

  const query = encodeSynologyForm({ _sid: sid });
  const decoded = await uploadSynologyMultipart(
    baseUrl,
    `/webapi/entry.cgi?${query}`,
    fields,
    {
      fieldName: 'torrent',
      uri: file.uri,
      name: safeName,
      mimeType: file.mimeType || 'application/x-bittorrent',
      file: file.file,
    },
  );
  if (!decoded.success) {
    const code = decoded.error?.code ?? -1;
    throw new SynologyApiError(code, mapSynologyError(code, 'ds'));
  }
}

export async function pauseDownloadTasks(
  cfg: NasServerConfig,
  sid: string,
  ids: string[],
): Promise<void> {
  if (ids.length === 0) return;
  const resp = await postSynologyForm<unknown>(
    buildNasBaseUrl(cfg),
    '/webapi/DownloadStation/task.cgi',
    {
      api: 'SYNO.DownloadStation.Task',
      version: '1',
      method: 'pause',
      id: ids.join(','),
      _sid: sid,
    },
  );
  if (!resp.success) {
    const code = resp.error?.code ?? -1;
    throw new SynologyApiError(code, mapSynologyError(code, 'ds'));
  }
}

export async function resumeDownloadTasks(
  cfg: NasServerConfig,
  sid: string,
  ids: string[],
): Promise<void> {
  if (ids.length === 0) return;
  const resp = await postSynologyForm<unknown>(
    buildNasBaseUrl(cfg),
    '/webapi/DownloadStation/task.cgi',
    {
      api: 'SYNO.DownloadStation.Task',
      version: '1',
      method: 'resume',
      id: ids.join(','),
      _sid: sid,
    },
  );
  if (!resp.success) {
    const code = resp.error?.code ?? -1;
    throw new SynologyApiError(code, mapSynologyError(code, 'ds'));
  }
}

export async function deleteDownloadTasks(
  cfg: NasServerConfig,
  sid: string,
  ids: string[],
  forceComplete = false,
): Promise<void> {
  if (ids.length === 0) return;
  const resp = await postSynologyForm<unknown>(
    buildNasBaseUrl(cfg),
    '/webapi/DownloadStation/task.cgi',
    {
      api: 'SYNO.DownloadStation.Task',
      version: '1',
      method: 'delete',
      id: ids.join(','),
      force_complete: forceComplete ? 'true' : 'false',
      _sid: sid,
    },
  );
  if (!resp.success) {
    const code = resp.error?.code ?? -1;
    throw new SynologyApiError(code, mapSynologyError(code, 'ds'));
  }
}

export async function listNasShares(cfg: NasServerConfig, sid: string): Promise<NasFolderNode[]> {
  const resp = await postSynologyForm<{ shares?: { name: string; path: string }[] }>(
    buildNasBaseUrl(cfg),
    '/webapi/entry.cgi',
    {
      api: 'SYNO.FileStation.List',
      version: '2',
      method: 'list_share',
      _sid: sid,
    },
  );
  if (!resp.success) {
    const code = resp.error?.code ?? -1;
    throw new SynologyApiError(code, mapSynologyError(code, 'ds'));
  }
  return (resp.data?.shares ?? []).map((s) => ({
    name: s.name,
    path: s.path,
    isShare: true,
  }));
}

export async function listNasSubfolders(
  cfg: NasServerConfig,
  sid: string,
  folderPath: string,
): Promise<NasFolderNode[]> {
  const resp = await postSynologyForm<{ files?: { name: string; path: string }[] }>(
    buildNasBaseUrl(cfg),
    '/webapi/entry.cgi',
    {
      api: 'SYNO.FileStation.List',
      version: '2',
      method: 'list',
      folder_path: folderPath,
      filetype: 'dir',
      _sid: sid,
    },
  );
  if (!resp.success) {
    const code = resp.error?.code ?? -1;
    throw new SynologyApiError(code, mapSynologyError(code, 'ds'));
  }
  return (resp.data?.files ?? []).map((f) => ({
    name: f.name,
    path: f.path,
    isShare: false,
  }));
}

export function loadDemoDownloadTasks(): DownloadTaskItem[] {
  return [
    {
      id: 'demo-1',
      title: 'Ubuntu-26.04-desktop-arm64.iso',
      size: 4_850_000_000,
      status: 'downloading',
      type: 'bt',
      destination: 'downloads/iso',
      speedDownload: 28_400_000,
      speedUpload: 1_250_000,
      sizeDownloaded: 3_150_000_000,
      sizeUploaded: 420_000_000,
      progress: 0.649,
      etaSeconds: 60,
    },
    {
      id: 'demo-2',
      title: 'OpenSource-Documentary-4K-HDR.mkv',
      size: 14_200_000_000,
      status: 'seeding',
      type: 'bt',
      destination: 'video/documentary',
      speedDownload: 0,
      speedUpload: 4_800_000,
      sizeDownloaded: 14_200_000_000,
      sizeUploaded: 21_400_000_000,
      progress: 1,
      etaSeconds: 0,
    },
    {
      id: 'demo-3',
      title: 'Blender-4.5-Studio-Demo-Scenes.tar.zst',
      size: 2_100_000_000,
      status: 'paused',
      type: 'http',
      destination: 'downloads/assets',
      speedDownload: 0,
      speedUpload: 0,
      sizeDownloaded: 920_000_000,
      sizeUploaded: 0,
      progress: 0.438,
      etaSeconds: 0,
    },
    {
      id: 'demo-4',
      title: 'Audio-Samples-CC0-Collection.zip',
      size: 680_000_000,
      status: 'finished',
      type: 'https',
      destination: 'music/samples',
      speedDownload: 0,
      speedUpload: 0,
      sizeDownloaded: 680_000_000,
      sizeUploaded: 0,
      progress: 1,
      etaSeconds: 0,
    },
  ];
}
