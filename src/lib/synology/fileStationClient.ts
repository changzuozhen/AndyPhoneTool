/**
 * Synology FileStation 轻量级 JSON 同步客户端（/webapi/entry.cgi）：
 * - 按需惰性创建独立 'FileStation' 会话（复用共享密码与 device_id，免重复 OTP）；
 * - 遇到会话过期错误码（105/106/107/119）自动静默续期并重试一次；
 * - JSON 下载走 NasTlsClient.getTextAsync + fetch 兜底（绝不落盘到图片缓存 downloadToCacheAsync）；
 * - JSON 上传写入 Paths.cache 临时文件并通过 uploadSynologyMultipart 上传，finally 必删临时文件；
 * - 严禁日志打印原始 JSON 正文或凭据。
 */
import { File as ExpoFile, Paths } from 'expo-file-system';
import NasTlsClient from 'nas-tls-client';
import { Platform } from 'react-native';

import { logNetEvent } from '@/lib/diagnostics/appLogger';
import {
  classifyNasNetworkError,
  encodeSynologyForm,
  isSynologySessionExpiredCode,
  mapSynologyError,
  normalizeCertFingerprint,
  normalizeNasServerEndpoint,
} from './formEncoding';
import {
  buildNasBaseUrl,
  getPinnedCertFingerprint,
  getStoredSid,
  loadNasConfig,
  postSynologyForm,
  SynologyApiError,
  SynologyNetworkError,
  SynologyTlsUntrustedError,
  SynologyTwoFactorRequiredError,
  trySilentRelogin,
  uploadSynologyMultipart,
  type NasServerConfig,
} from './nasKeychain';

export interface NasFileEntry {
  name: string;
  path: string;
  size: number;
  mtime: number;
}

interface RawFileStationListItem {
  name?: string;
  path?: string;
  isdir?: boolean;
  additional?: {
    size?: number;
    time?: {
      mtime?: number;
    };
  };
}

let pendingFsRelogin: Promise<string> | null = null;

function normalizeNasPath(rawPath: string): string {
  const cleaned = rawPath
    .trim()
    .replace(/\\/g, '/')
    .replace(/\/+/g, '/');
  if (!cleaned || cleaned === '/') return '/';
  const withLead = cleaned.startsWith('/') ? cleaned : `/${cleaned}`;
  return withLead.endsWith('/') ? withLead.slice(0, -1) : withLead;
}

function splitParentAndName(folderPath: string): { parent: string; name: string } | null {
  const normalized = normalizeNasPath(folderPath);
  if (normalized === '/') return null;
  const lastSlash = normalized.lastIndexOf('/');
  if (lastSlash < 0) return null;
  const name = normalized.slice(lastSlash + 1).trim();
  if (!name) return null;
  const parent = lastSlash === 0 ? '/' : normalized.slice(0, lastSlash);
  return { parent, name };
}

function measureUtf8Bytes(text: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text).length;
  }
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i += 1;
    } else bytes += 3;
  }
  return bytes;
}

function sanitizeUploadFileName(rawName: string): string {
  const cleaned = rawName.trim().replace(/["\\/:\r\n*?<>|]/g, '_');
  if (!cleaned) return 'sync.json';
  return cleaned.endsWith('.json') ? cleaned : `${cleaned}.json`;
}

function isApiErrorEnvelope(
  parsed: unknown,
): parsed is { success: false; error: { code: number; errors?: unknown } } {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
  const candidate = parsed as Record<string, unknown>;
  if (candidate.success !== false) return false;
  const err = candidate.error;
  return Boolean(
    err &&
      typeof err === 'object' &&
      !Array.isArray(err) &&
      typeof (err as Record<string, unknown>).code === 'number',
  );
}

async function resolveTargetConfig(cfgOverride?: NasServerConfig): Promise<NasServerConfig> {
  const cfg = cfgOverride ?? (await loadNasConfig());
  if (!cfg.host.trim()) {
    throw new SynologyApiError(105, 'NAS 服务器地址尚未配置，无法访问 FileStation');
  }
  return cfg;
}

async function resolveFileStationSid(
  cfg: NasServerConfig,
  forceRefresh = false,
): Promise<string> {
  if (!forceRefresh) {
    const savedSid = await getStoredSid('FileStation').catch(() => null);
    if (savedSid && savedSid.trim()) {
      return savedSid.trim();
    }
  }

  if (pendingFsRelogin) {
    return pendingFsRelogin;
  }

  const loginTask = (async () => {
    const res = await trySilentRelogin(cfg, 'FileStation');
    if (res.ok) {
      return res.sid;
    }
    if (res.reason === 'two_factor_required') {
      throw new SynologyTwoFactorRequiredError(res.deviceTokenExpired);
    }
    if (res.reason === 'no_password') {
      throw new SynologyApiError(105, '未保存 NAS 登录密码，无法创建 FileStation 会话');
    }
    throw new SynologyApiError(-1, res.message);
  })();

  pendingFsRelogin = loginTask;
  try {
    return await loginTask;
  } finally {
    if (pendingFsRelogin === loginTask) {
      pendingFsRelogin = null;
    }
  }
}

async function withFileStationRetry<T>(
  cfg: NasServerConfig,
  op: (sid: string) => Promise<T>,
): Promise<T> {
  const firstSid = await resolveFileStationSid(cfg, false);
  try {
    return await op(firstSid);
  } catch (err) {
    if (err instanceof SynologyApiError && isSynologySessionExpiredCode(err.code)) {
      const refreshedSid = await resolveFileStationSid(cfg, true);
      return await op(refreshedSid);
    }
    throw err;
  }
}

export async function runWithFileStationSession<T>(
  cfgOverride: NasServerConfig | undefined,
  op: (ctx: { cfg: NasServerConfig; baseUrl: string; sid: string }) => Promise<T>,
): Promise<T> {
  const cfg = await resolveTargetConfig(cfgOverride);
  const baseUrl = buildNasBaseUrl(cfg);
  return withFileStationRetry(cfg, (sid) => op({ cfg, baseUrl, sid }));
}

export async function ensureNasFolder(
  folderPath: string,
  cfgOverride?: NasServerConfig,
): Promise<void> {
  const parts = splitParentAndName(folderPath);
  if (!parts) return;
  const cfg = await resolveTargetConfig(cfgOverride);
  const baseUrl = buildNasBaseUrl(cfg);
  const startedAt = Date.now();

  await withFileStationRetry(cfg, async (sid) => {
    const resp = await postSynologyForm<unknown>(baseUrl, '/webapi/entry.cgi', {
      api: 'SYNO.FileStation.CreateFolder',
      version: '2',
      method: 'create',
      folder_path: parts.parent,
      name: parts.name,
      force_parent: 'true',
      _sid: sid,
    });
    if (!resp.success) {
      const code = resp.error?.code ?? -1;
      throw new SynologyApiError(code, mapSynologyError(code, 'fs', resp.error?.errors));
    }
  });

  logNetEvent('nas.fs.ensure_folder', 'FileStation 目录就绪', {
    durationMs: Date.now() - startedAt,
    meta: { folderName: parts.name },
  });
}

export async function listNasDirectoryFiles(
  folderPath: string,
  cfgOverride?: NasServerConfig,
): Promise<NasFileEntry[]> {
  const normalizedFolder = normalizeNasPath(folderPath);
  const cfg = await resolveTargetConfig(cfgOverride);
  const baseUrl = buildNasBaseUrl(cfg);
  const startedAt = Date.now();

  const entries = await withFileStationRetry(cfg, async (sid) => {
    const resp = await postSynologyForm<{ files?: RawFileStationListItem[] }>(
      baseUrl,
      '/webapi/entry.cgi',
      {
        api: 'SYNO.FileStation.List',
        version: '2',
        method: 'list',
        folder_path: normalizedFolder,
        additional: '["time","size"]',
        _sid: sid,
      },
    );
    if (!resp.success) {
      const code = resp.error?.code ?? -1;
      // 目标同步目录尚未创建时返回空列表而非抛错
      if (code === 408) {
        return [] as NasFileEntry[];
      }
      throw new SynologyApiError(code, mapSynologyError(code, 'fs', resp.error?.errors));
    }

    const rawFiles = resp.data?.files ?? [];
    const results: NasFileEntry[] = [];
    for (const item of rawFiles) {
      if (item.isdir) continue;
      if (typeof item.name !== 'string' || !item.name.trim()) continue;
      if (typeof item.path !== 'string' || !item.path.trim()) continue;
      results.push({
        name: item.name,
        path: item.path,
        size: Number(item.additional?.size) || 0,
        mtime: Number(item.additional?.time?.mtime) || 0,
      });
    }
    return results;
  });

  logNetEvent('nas.fs.list', `FileStation 列出文件 (${entries.length})`, {
    durationMs: Date.now() - startedAt,
    meta: { fileCount: entries.length },
  });
  return entries;
}

async function getTextWithNasTls(
  cfg: NasServerConfig,
  fullUrl: string,
): Promise<{ status: number; bodyText: string }> {
  const endpoint = normalizeNasServerEndpoint(cfg.host, cfg.scheme, cfg.port);

  if (NasTlsClient.isSupported()) {
    const pinnedSha256 =
      endpoint.scheme === 'https'
        ? await getPinnedCertFingerprint(endpoint.host, endpoint.port)
        : null;
    const nativeRes = await NasTlsClient.getTextAsync({
      url: fullUrl,
      ...(pinnedSha256 ? { pinnedSha256 } : {}),
      timeoutMs: 15_000,
    });
    if (nativeRes) {
      if (!nativeRes.ok) {
        if (nativeRes.status >= 400) {
          return { status: nativeRes.status, bodyText: nativeRes.bodyText ?? '' };
        }
        if (nativeRes.tlsUntrusted && nativeRes.certFingerprint) {
          throw new SynologyTlsUntrustedError({
            host: endpoint.host,
            port: endpoint.port,
            fingerprint: normalizeCertFingerprint(nativeRes.certFingerprint),
            subject: nativeRes.certSubject,
            previousPinnedFingerprint: pinnedSha256,
          });
        }
        const classified = classifyNasNetworkError({
          errorCode: nativeRes.errorCode,
          errorMessage: nativeRes.errorMessage,
          scheme: endpoint.scheme,
        });
        throw new SynologyNetworkError({
          message: classified.message,
          endpointUrl: fullUrl.split('?')[0],
          errorCode: (nativeRes.errorCode ?? classified.kind).toUpperCase(),
          osErrorCode: nativeRes.osErrorCode,
          transport: 'native',
          rawMessage: nativeRes.errorMessage,
          canSwitchToHttp: classified.canSwitchToHttp,
        });
      }
      return { status: nativeRes.status, bodyText: nativeRes.bodyText };
    }
  }

  let response: Response;
  try {
    response = await fetch(fullUrl, { method: 'GET' });
  } catch (err) {
    const rawMessage = err instanceof Error ? err.message : String(err);
    const classified = classifyNasNetworkError({
      errorMessage: rawMessage,
      scheme: endpoint.scheme,
    });
    throw new SynologyNetworkError({
      message: classified.message,
      endpointUrl: fullUrl.split('?')[0],
      errorCode: classified.kind.toUpperCase(),
      transport: 'fetch',
      rawMessage,
      canSwitchToHttp: classified.canSwitchToHttp,
    });
  }
  const bodyText = await response.text();
  return { status: response.status, bodyText };
}

export async function downloadNasJsonFile<T>(
  filePath: string,
  cfgOverride?: NasServerConfig,
): Promise<T | null> {
  const normalizedPath = normalizeNasPath(filePath);
  const cfg = await resolveTargetConfig(cfgOverride);
  const baseUrl = buildNasBaseUrl(cfg);
  const startedAt = Date.now();
  const fileName = normalizedPath.split('/').pop() ?? '';

  const result = await withFileStationRetry(cfg, async (sid) => {
    const query = encodeSynologyForm({
      api: 'SYNO.FileStation.Download',
      version: '2',
      method: 'download',
      path: normalizedPath,
      mode: 'download',
      _sid: sid,
    });
    const fullUrl = `${baseUrl}/webapi/entry.cgi?${query}`;
    const res = await getTextWithNasTls(cfg, fullUrl);

    if (res.status === 404) {
      return null;
    }
    if (res.status >= 400) {
      throw new Error(`HTTP ${res.status}`);
    }
    if (!res.bodyText || !res.bodyText.trim()) {
      return null;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(res.bodyText);
    } catch {
      logNetEvent('nas.fs.download_bad_json', 'FileStation JSON 文件解析失败', {
        level: 'warn',
        durationMs: Date.now() - startedAt,
        meta: { fileName, byteLength: measureUtf8Bytes(res.bodyText) },
      });
      return null;
    }

    if (isApiErrorEnvelope(parsed)) {
      const code = parsed.error.code;
      if (code === 408) {
        return null;
      }
      throw new SynologyApiError(code, mapSynologyError(code, 'fs', parsed.error.errors));
    }

    return parsed as T;
  });

  logNetEvent('nas.fs.download', result ? 'FileStation JSON 下载完成' : 'FileStation JSON 文件不存在或为空', {
    durationMs: Date.now() - startedAt,
    meta: { fileName, found: Boolean(result) },
  });
  return result;
}

export async function uploadNasJsonFile(
  folderPath: string,
  fileName: string,
  data: unknown,
  cfgOverride?: NasServerConfig,
): Promise<void> {
  const normalizedFolder = normalizeNasPath(folderPath);
  const safeFileName = sanitizeUploadFileName(fileName);
  const cfg = await resolveTargetConfig(cfgOverride);
  const baseUrl = buildNasBaseUrl(cfg);
  const jsonText = JSON.stringify(data);
  const byteLength = measureUtf8Bytes(jsonText);
  const startedAt = Date.now();

  let tempFile: ExpoFile | null = null;
  try {
    const fields: [string, string][] = [
      ['api', 'SYNO.FileStation.Upload'],
      ['version', '2'],
      ['method', 'upload'],
      ['path', normalizedFolder],
      ['create_parents', 'true'],
      ['overwrite', 'true'],
    ];

    if (Platform.OS === 'web') {
      const webFile = new File([jsonText], safeFileName, { type: 'application/json' });
      await withFileStationRetry(cfg, async (sid) => {
        const query = encodeSynologyForm({ _sid: sid });
        const decoded = await uploadSynologyMultipart(
          baseUrl,
          `/webapi/entry.cgi?${query}`,
          fields,
          {
            fieldName: 'file',
            uri: '',
            name: safeFileName,
            mimeType: 'application/json',
            file: webFile,
          },
        );
        if (!decoded.success) {
          const code = decoded.error?.code ?? -1;
          throw new SynologyApiError(code, mapSynologyError(code, 'fs'));
        }
      });
    } else {
      const uniqueName = `nas-fs-upload-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.tmp.json`;
      tempFile = new ExpoFile(Paths.cache, uniqueName);
      tempFile.create({ overwrite: true });
      tempFile.write(jsonText);

      const tempUri = tempFile.uri;
      await withFileStationRetry(cfg, async (sid) => {
        const query = encodeSynologyForm({ _sid: sid });
        const decoded = await uploadSynologyMultipart(
          baseUrl,
          `/webapi/entry.cgi?${query}`,
          fields,
          {
            fieldName: 'file',
            uri: tempUri,
            name: safeFileName,
            mimeType: 'application/json',
          },
        );
        if (!decoded.success) {
          const code = decoded.error?.code ?? -1;
          throw new SynologyApiError(code, mapSynologyError(code, 'fs'));
        }
      });
    }

    logNetEvent('nas.fs.upload', 'FileStation JSON 上传成功', {
      durationMs: Date.now() - startedAt,
      meta: { fileName: safeFileName, byteLength },
    });
  } catch (err) {
    logNetEvent('nas.fs.upload_fail', 'FileStation JSON 上传失败', {
      level: 'warn',
      durationMs: Date.now() - startedAt,
      meta: {
        fileName: safeFileName,
        byteLength,
        errorCode: err instanceof SynologyApiError ? err.code : 'UPLOAD_ERROR',
      },
    });
    throw err;
  } finally {
    if (tempFile) {
      try {
        if (tempFile.exists) {
          tempFile.delete();
        }
      } catch {
        // 清理临时上传文件失败不影响主流程
      }
    }
  }
}
