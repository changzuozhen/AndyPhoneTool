/**
 * 共享 Synology NAS 连接配置与系统钥匙串凭据管理：
 * - 非敏感服务器地址配置存 AsyncStorage；
 * - 密码与独立会话 SID（DownloadStation / Foto）存系统原生钥匙串 expo-secure-store（Web 端不落盘）。
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import NasTlsClient from 'nas-tls-client';
import { Platform } from 'react-native';
import {
  buildNasTrustKey,
  classifyNasNetworkError,
  encodeSynologyForm,
  mapSynologyError,
  normalizeCertFingerprint,
  normalizeNasServerEndpoint,
} from './formEncoding';

export type SynologySessionName = 'DownloadStation' | 'Foto';

export interface NasServerConfig {
  scheme: 'https' | 'http';
  host: string;
  port: number;
  account: string;
  photosSpace: 'shared' | 'personal';
  photosFolder: string;
}

export class SynologyTlsUntrustedError extends Error {
  readonly host: string;
  readonly port: number;
  readonly fingerprint: string;
  readonly subject?: string;
  readonly previousPinnedFingerprint?: string | null;

  constructor(params: {
    host: string;
    port: number;
    fingerprint: string;
    subject?: string;
    previousPinnedFingerprint?: string | null;
  }) {
    const changed =
      params.previousPinnedFingerprint &&
      params.previousPinnedFingerprint !== params.fingerprint;
    super(
      changed
        ? `警告：${params.host}:${params.port} 的 HTTPS 证书指纹已变更，请重新核对后再决定是否信任`
        : `检测到 ${params.host}:${params.port} 使用未受系统信任的自签名 HTTPS 证书，请确认指纹后信任或改用 HTTP（5000）`,
    );
    this.name = 'SynologyTlsUntrustedError';
    this.host = params.host;
    this.port = params.port;
    this.fingerprint = params.fingerprint;
    this.subject = params.subject;
    this.previousPinnedFingerprint = params.previousPinnedFingerprint ?? null;
  }
}

export const DEFAULT_NAS_CONFIG: NasServerConfig = {
  scheme: 'https',
  host: '',
  port: 5001,
  account: '',
  photosSpace: 'shared',
  photosFolder: '/camera',
};

const CONFIG_STORAGE_KEY = 'andy_nas_server_config_v1';
const PASSWORD_KEY = 'andy_nas_password_v1';
const DS_SID_KEY = 'andy_nas_ds_sid_v1';
const FOTO_SID_KEY = 'andy_nas_foto_sid_v1';
const TRUSTED_CERTS_KEY = 'andy_nas_trusted_certs_v1';

// Web 预览模式下仅保活于当前内存会话，不持久化敏感信息
const webMemorySecrets = new Map<string, string>();

async function setSecret(key: string, value: string): Promise<void> {
  if (Platform.OS === 'web') {
    webMemorySecrets.set(key, value);
    return;
  }
  await SecureStore.setItemAsync(key, value);
}

async function getSecret(key: string): Promise<string | null> {
  if (Platform.OS === 'web') {
    return webMemorySecrets.get(key) ?? null;
  }
  return SecureStore.getItemAsync(key);
}

async function deleteSecret(key: string): Promise<void> {
  if (Platform.OS === 'web') {
    webMemorySecrets.delete(key);
    return;
  }
  await SecureStore.deleteItemAsync(key);
}

export function buildNasBaseUrl(cfg: NasServerConfig): string {
  const normalized = normalizeNasServerEndpoint(cfg.host, cfg.scheme, cfg.port);
  return `${normalized.scheme}://${normalized.host}:${normalized.port}`;
}

export async function loadNasConfig(): Promise<NasServerConfig> {
  try {
    const raw = await AsyncStorage.getItem(CONFIG_STORAGE_KEY);
    if (!raw) return DEFAULT_NAS_CONFIG;
    return { ...DEFAULT_NAS_CONFIG, ...JSON.parse(raw) };
  } catch {
    return DEFAULT_NAS_CONFIG;
  }
}

export async function saveNasConfig(cfg: NasServerConfig): Promise<void> {
  await AsyncStorage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(cfg));
}

export async function getStoredPassword(): Promise<string | null> {
  return getSecret(PASSWORD_KEY);
}

export async function getStoredSid(sessionName: SynologySessionName): Promise<string | null> {
  return getSecret(sessionName === 'DownloadStation' ? DS_SID_KEY : FOTO_SID_KEY);
}

export async function clearStoredSid(sessionName: SynologySessionName): Promise<void> {
  await deleteSecret(sessionName === 'DownloadStation' ? DS_SID_KEY : FOTO_SID_KEY);
}

export async function clearAllNasSecrets(): Promise<void> {
  await Promise.all([
    deleteSecret(PASSWORD_KEY),
    deleteSecret(DS_SID_KEY),
    deleteSecret(FOTO_SID_KEY),
    deleteSecret(TRUSTED_CERTS_KEY),
  ]);
}

function parseEndpointFromUrl(urlString: string): { scheme: 'https' | 'http'; host: string; port: number } {
  try {
    const parsed = new URL(urlString);
    const scheme: 'https' | 'http' = parsed.protocol === 'http:' ? 'http' : 'https';
    const port = parsed.port ? Number(parsed.port) : scheme === 'https' ? 443 : 80;
    return { scheme, host: parsed.hostname, port };
  } catch {
    return normalizeNasServerEndpoint(urlString, 'https', 5001);
  }
}

async function readTrustedCertMap(): Promise<Record<string, string>> {
  try {
    const raw = await getSecret(TRUSTED_CERTS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as Record<string, string>;
  } catch {
    return {};
  }
}

export async function getPinnedCertFingerprint(host: string, port: number): Promise<string | null> {
  const cleanHost = host.trim();
  if (!cleanHost) return null;
  const map = await readTrustedCertMap();
  const fp = map[buildNasTrustKey(cleanHost, port)];
  return fp ? normalizeCertFingerprint(fp) : null;
}

export async function pinCertFingerprint(
  host: string,
  port: number,
  fingerprint: string,
): Promise<void> {
  const cleanHost = host.trim();
  const normalized = normalizeCertFingerprint(fingerprint);
  if (!cleanHost || !normalized) return;
  const map = await readTrustedCertMap();
  map[buildNasTrustKey(cleanHost, port)] = normalized;
  await setSecret(TRUSTED_CERTS_KEY, JSON.stringify(map));
}

export async function clearPinnedCertFingerprint(host: string, port: number): Promise<void> {
  const cleanHost = host.trim();
  if (!cleanHost) return;
  const map = await readTrustedCertMap();
  const key = buildNasTrustKey(cleanHost, port);
  if (!(key in map)) return;
  delete map[key];
  await setSecret(TRUSTED_CERTS_KEY, JSON.stringify(map));
}

function handleNativeTlsFailure(
  endpoint: { scheme: 'https' | 'http'; host: string; port: number },
  res: {
    tlsUntrusted?: boolean;
    certFingerprint?: string;
    certSubject?: string;
    errorCode?: string;
    errorMessage?: string;
  },
  pinnedSha256: string | null,
): never {
  if (res.tlsUntrusted && res.certFingerprint) {
    throw new SynologyTlsUntrustedError({
      host: endpoint.host,
      port: endpoint.port,
      fingerprint: normalizeCertFingerprint(res.certFingerprint),
      subject: res.certSubject,
      previousPinnedFingerprint: pinnedSha256,
    });
  }
  const classified = classifyNasNetworkError({
    errorCode: res.errorCode,
    errorMessage: res.errorMessage,
    scheme: endpoint.scheme,
  });
  throw new Error(classified.message);
}

export async function postSynologyForm<T>(
  baseUrl: string,
  cgiPath: string,
  params: Record<string, string>,
): Promise<{ success: boolean; data?: T; error?: { code?: number } }> {
  const fullUrl = `${baseUrl}${cgiPath}`;
  const body = encodeSynologyForm(params);
  const endpoint = parseEndpointFromUrl(baseUrl);

  if (NasTlsClient.isSupported()) {
    const pinnedSha256 =
      endpoint.scheme === 'https'
        ? await getPinnedCertFingerprint(endpoint.host, endpoint.port)
        : null;
    const nativeRes = await NasTlsClient.postFormAsync({
      url: fullUrl,
      body,
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      ...(pinnedSha256 ? { pinnedSha256 } : {}),
      timeoutMs: 20_000,
    });
    if (nativeRes) {
      if (!nativeRes.ok) {
        if (nativeRes.status >= 400) {
          throw new Error(`HTTP ${nativeRes.status}`);
        }
        handleNativeTlsFailure(endpoint, nativeRes, pinnedSha256);
      }
      try {
        return JSON.parse(nativeRes.bodyText) as {
          success: boolean;
          data?: T;
          error?: { code?: number };
        };
      } catch {
        throw new Error(
          `NAS 返回了非 JSON 响应（HTTP ${nativeRes.status}），请检查协议（HTTP/HTTPS）与端口是否为 DSM 端口`,
        );
      }
    }
  }

  let response: Response;
  try {
    response = await fetch(fullUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body,
    });
  } catch (err) {
    const classified = classifyNasNetworkError({
      errorMessage: err instanceof Error ? err.message : String(err),
      scheme: endpoint.scheme,
    });
    throw new Error(classified.message);
  }
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  try {
    return (await response.json()) as {
      success: boolean;
      data?: T;
      error?: { code?: number };
    };
  } catch {
    throw new Error(
      `NAS 返回了非 JSON 响应（HTTP ${response.status}），请检查协议（HTTP/HTTPS）与端口是否为 DSM 端口`,
    );
  }
}

export async function uploadSynologyMultipart(
  baseUrl: string,
  cgiPathWithQuery: string,
  fields: [string, string][],
  file: {
    fieldName: string;
    uri: string;
    name: string;
    mimeType?: string;
    file?: File;
  },
  timeoutMs = 30_000,
): Promise<{ success: boolean; error?: { code?: number } }> {
  const fullUrl = `${baseUrl}${cgiPathWithQuery}`;
  const endpoint = parseEndpointFromUrl(baseUrl);

  if (!file.file && NasTlsClient.isSupported()) {
    const pinnedSha256 =
      endpoint.scheme === 'https'
        ? await getPinnedCertFingerprint(endpoint.host, endpoint.port)
        : null;
    const nativeRes = await NasTlsClient.uploadMultipartAsync({
      url: fullUrl,
      fields,
      fileFieldName: file.fieldName,
      fileUri: file.uri,
      fileName: file.name,
      mimeType: file.mimeType || 'application/x-bittorrent',
      ...(pinnedSha256 ? { pinnedSha256 } : {}),
      timeoutMs,
    });
    if (nativeRes) {
      if (!nativeRes.ok) {
        if (nativeRes.status >= 400) {
          throw new Error(`HTTP ${nativeRes.status}`);
        }
        handleNativeTlsFailure(endpoint, nativeRes, pinnedSha256);
      }
      try {
        return JSON.parse(nativeRes.bodyText) as { success: boolean; error?: { code?: number } };
      } catch {
        throw new Error(
          `NAS 返回了非 JSON 响应（HTTP ${nativeRes.status}），请检查协议（HTTP/HTTPS）与端口是否为 DSM 端口`,
        );
      }
    }
  }

  const form = new FormData();
  for (const [k, v] of fields) {
    form.append(k, v);
  }
  if (file.file) {
    form.append(file.fieldName, file.file, file.name);
  } else {
    form.append(file.fieldName, {
      uri: file.uri,
      name: file.name,
      type: file.mimeType || 'application/x-bittorrent',
    } as unknown as Blob);
  }

  let response: Response;
  try {
    response = await fetch(fullUrl, {
      method: 'POST',
      body: form,
    });
  } catch (err) {
    const classified = classifyNasNetworkError({
      errorMessage: err instanceof Error ? err.message : String(err),
      scheme: endpoint.scheme,
    });
    throw new Error(classified.message);
  }
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  return (await response.json()) as { success: boolean; error?: { code?: number } };
}

export async function downloadSynologyThumbToCache(
  cfg: NasServerConfig,
  url: string,
  cacheKey: string,
): Promise<string | null> {
  if (cfg.scheme !== 'https' || !NasTlsClient.isSupported()) {
    return null;
  }
  const normalized = normalizeNasServerEndpoint(cfg.host, cfg.scheme, cfg.port);
  const pinnedSha256 = await getPinnedCertFingerprint(normalized.host, normalized.port);
  if (!pinnedSha256) {
    return null;
  }
  const res = await NasTlsClient.downloadToCacheAsync({
    url,
    cacheKey,
    pinnedSha256,
    timeoutMs: 20_000,
  });
  return res?.ok && res.fileUri ? res.fileUri : null;
}

export async function loginSynologySession(
  cfg: NasServerConfig,
  password: string,
  sessionName: SynologySessionName,
  otpCode?: string,
  rememberPassword = true,
): Promise<{ sid: string }> {
  const baseUrl = buildNasBaseUrl(cfg);
  const params: Record<string, string> = {
    api: 'SYNO.API.Auth',
    version: '6',
    method: 'login',
    account: cfg.account.trim(),
    passwd: password,
    session: sessionName,
    format: 'sid',
  };
  if (otpCode && otpCode.trim()) {
    params.otp_code = otpCode.trim();
  }

  const resp = await postSynologyForm<{ sid?: string }>(baseUrl, '/webapi/auth.cgi', params);
  if (!resp.success || !resp.data?.sid) {
    const code = resp.error?.code ?? -1;
    throw new Error(mapSynologyError(code, 'auth'));
  }

  await setSecret(sessionName === 'DownloadStation' ? DS_SID_KEY : FOTO_SID_KEY, resp.data.sid);
  if (rememberPassword && password) {
    await setSecret(PASSWORD_KEY, password);
  }
  await saveNasConfig(cfg);
  return { sid: resp.data.sid };
}
