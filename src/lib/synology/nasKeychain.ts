/**
 * 共享 Synology NAS 连接配置与系统钥匙串凭据管理：
 * - 非敏感服务器地址配置存 AsyncStorage；
 * - 密码与独立会话 SID（DownloadStation / Foto）存系统原生钥匙串 expo-secure-store（Web 端不落盘）。
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Directory, Paths } from 'expo-file-system';
import { Image } from 'expo-image';
import * as SecureStore from 'expo-secure-store';
import NasTlsClient from 'nas-tls-client';
import { Platform } from 'react-native';

import {
  ASYNC_STORAGE_KEYS,
  KEYCHAIN_SLOT_KEYS,
} from '@/constants/storageKeys';
import {
  logNetEvent,
  recordNasThumbTransfer,
} from '@/lib/diagnostics/appLogger';
import {
  deleteSecureStoreSafe,
  readSecureStoreSafe,
  writeSecureStoreAfterFirstUnlock,
} from '@/lib/storage/secureStoreHelper';
import type { NasThumbDiagExtraMeta } from '@/lib/photo-cull/nasThumbDiag';
import { consumeSynologyFaultBeforeRequest } from '@/lib/diagnostics/debugRegistryLogic';
import {
  maskAccountOrIdentifier,
  sanitizeSynologyParamsForLog,
} from '@/lib/diagnostics/logFormat';
import {
  buildNasDeviceTrustKey,
  buildNasTrustKey,
  classifyNasNetworkError,
  encodeSynologyForm,
  formatNasDiagnosticDetail,
  isSynologySessionExpiredCode,
  mapSynologyError,
  normalizeCertFingerprint,
  normalizeNasServerEndpoint,
  resolveSelfHealingNasConfig,
  sanitizeOtpCode,
} from './formEncoding';
import { resolveQuickConnectEndpoint } from './quickConnect';
import type { QuickConnectRouteKind } from './quickConnectLogic';

export type SynologySessionName = 'DownloadStation' | 'Foto' | 'FileStation';

export const DEFAULT_NAS_DEVICE_NAME = 'AndyPhoneTool';

export interface NasServerConfig {
  scheme: 'https' | 'http';
  host: string;
  port: number;
  account: string;
  /** @deprecated 仅用于旧版配置一次性迁移至相机评审预设，登录链路不再读写 */
  photosSpace?: 'shared' | 'personal';
  /** @deprecated 仅用于旧版配置一次性迁移至相机评审预设，登录链路不再读写 */
  photosFolder?: string;
  connectionMode: 'direct' | 'quickconnect';
  quickConnectId: string;
  resolvedRoute?: QuickConnectRouteKind;
}

export class SynologyApiError extends Error {
  readonly code: number;
  readonly isSessionExpired: boolean;
  readonly details?: unknown;

  constructor(code: number, message: string, details?: unknown) {
    super(message);
    this.name = 'SynologyApiError';
    this.code = code;
    this.isSessionExpired = isSynologySessionExpiredCode(code);
    this.details = details;
  }
}

export class SynologyTwoFactorRequiredError extends Error {
  readonly deviceTokenExpired: boolean;

  constructor(deviceTokenExpired = false) {
    super(
      deviceTokenExpired
        ? '此设备的可信状态已失效，请重新输入 6 位双重验证（2FA）动态码'
        : '需要 6 位双重验证（2FA）动态码，请打开 Synology Secure SignIn 或验证器获取',
    );
    this.name = 'SynologyTwoFactorRequiredError';
    this.deviceTokenExpired = deviceTokenExpired;
  }
}

export class SynologyOtpInvalidError extends Error {
  constructor() {
    super('双重验证动态码错误或已过期（404），请重新复制最新 6 位验证码');
    this.name = 'SynologyOtpInvalidError';
  }
}

export class SynologyNetworkError extends Error {
  readonly endpointUrl: string;
  readonly errorCode: string;
  readonly osErrorCode?: number;
  readonly transport: 'native' | 'fetch';
  readonly rawMessage?: string;
  readonly canSwitchToHttp: boolean;
  readonly diagnosticDetail: string;

  constructor(params: {
    message: string;
    endpointUrl: string;
    errorCode: string;
    osErrorCode?: number;
    transport: 'native' | 'fetch';
    rawMessage?: string;
    canSwitchToHttp: boolean;
  }) {
    super(params.message);
    this.name = 'SynologyNetworkError';
    this.endpointUrl = params.endpointUrl;
    this.errorCode = params.errorCode;
    this.osErrorCode = params.osErrorCode;
    this.transport = params.transport;
    this.rawMessage = params.rawMessage;
    this.canSwitchToHttp = params.canSwitchToHttp;
    this.diagnosticDetail = formatNasDiagnosticDetail({
      endpointUrl: params.endpointUrl,
      errorCode: params.errorCode,
      osErrorCode: params.osErrorCode,
      transport: params.transport,
      rawMessage: params.rawMessage,
    });
  }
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
  connectionMode: 'direct',
  quickConnectId: '',
};

export const CONFIG_STORAGE_KEY = ASYNC_STORAGE_KEYS.NAS_SERVER_CONFIG;
export const CONFIG_SECRET_BACKUP_KEY = KEYCHAIN_SLOT_KEYS.NAS_SERVER_CONFIG_BACKUP;
export const PASSWORD_KEY = KEYCHAIN_SLOT_KEYS.NAS_PASSWORD;
export const DS_SID_KEY = KEYCHAIN_SLOT_KEYS.NAS_DS_SID;
export const FOTO_SID_KEY = KEYCHAIN_SLOT_KEYS.NAS_FOTO_SID;
export const FS_SID_KEY = KEYCHAIN_SLOT_KEYS.NAS_FS_SID;
export const TRUSTED_CERTS_KEY = KEYCHAIN_SLOT_KEYS.NAS_TRUSTED_CERTS;
export const DEVICE_TOKENS_KEY = KEYCHAIN_SLOT_KEYS.NAS_DEVICE_TOKENS;

function getSessionKey(sessionName: SynologySessionName): string {
  switch (sessionName) {
    case 'DownloadStation':
      return DS_SID_KEY;
    case 'FileStation':
      return FS_SID_KEY;
    case 'Foto':
    default:
      return FOTO_SID_KEY;
  }
}

// Web 预览模式下仅保活于当前内存会话，不持久化敏感信息
const webMemorySecrets = new Map<string, string>();
const nasAuthChangeListeners = new Set<() => void>();

export interface NasSharedCredentialStatus {
  config: NasServerConfig;
  configured: boolean;
  hasSavedPassword: boolean;
  fotoLoggedIn: boolean;
  downloadStationLoggedIn: boolean;
  deviceTrusted: boolean;
  pinnedCertCount: number;
}

export function subscribeNasAuthChanges(listener: () => void): () => void {
  nasAuthChangeListeners.add(listener);
  return () => {
    nasAuthChangeListeners.delete(listener);
  };
}

function notifyNasAuthChanges(): void {
  for (const listener of nasAuthChangeListeners) {
    try {
      listener();
    } catch {
      // 单个订阅方异常不影响其他监听者
    }
  }
}

async function setSecret(key: string, value: string): Promise<void> {
  await writeSecureStoreAfterFirstUnlock(key, value, webMemorySecrets);
}

async function getSecret(key: string): Promise<string | null> {
  return readSecureStoreSafe(key, webMemorySecrets);
}

async function deleteSecret(key: string): Promise<void> {
  await deleteSecureStoreSafe(key, webMemorySecrets);
}

export function buildNasBaseUrl(cfg: NasServerConfig): string {
  const normalized = normalizeNasServerEndpoint(cfg.host, cfg.scheme, cfg.port);
  return `${normalized.scheme}://${normalized.host}:${normalized.port}`;
}

const endpointRouteHints = new Map<string, string>();

function updateEndpointRouteHint(cfg: NasServerConfig): void {
  const host = cfg.host.trim().toLowerCase();
  if (!host) return;
  const route =
    cfg.connectionMode === 'quickconnect'
      ? cfg.resolvedRoute || 'quickconnect'
      : 'direct';
  endpointRouteHints.set(`${host}:${cfg.port}`, route);
}

function getEndpointRouteHint(host: string, port: number): string {
  return endpointRouteHints.get(`${host.trim().toLowerCase()}:${port}`) ?? 'direct';
}

export async function loadNasConfig(): Promise<NasServerConfig> {
  const [primaryRaw, backupSecretRaw, deviceTokensRaw] = await Promise.all([
    AsyncStorage.getItem(CONFIG_STORAGE_KEY).catch(() => null),
    getSecret(CONFIG_SECRET_BACKUP_KEY).catch(() => null),
    getSecret(DEVICE_TOKENS_KEY).catch(() => null),
  ]);
  const resolved = resolveSelfHealingNasConfig({
    primaryRaw,
    backupSecretRaw,
    deviceTokensRaw,
    defaultConfig: DEFAULT_NAS_CONFIG,
  });
  const cfg = resolved.config as NasServerConfig;
  const { photosSpace: _legacySpace, photosFolder: _legacyFolder, ...cleanCfg } = cfg;
  const serializedClean = JSON.stringify(cleanCfg);
  if (resolved.shouldHealPrimary) {
    void AsyncStorage.setItem(CONFIG_STORAGE_KEY, serializedClean).catch(() => {});
  }
  if (resolved.shouldHealBackup) {
    void setSecret(CONFIG_SECRET_BACKUP_KEY, serializedClean).catch(() => {});
  }
  updateEndpointRouteHint(cfg);
  return cfg;
}

export async function saveNasConfig(cfg: NasServerConfig): Promise<void> {
  const { photosSpace: _legacySpace, photosFolder: _legacyFolder, ...cleanCfg } = cfg;
  updateEndpointRouteHint(cleanCfg);
  const serialized = JSON.stringify(cleanCfg);
  await AsyncStorage.setItem(CONFIG_STORAGE_KEY, serialized);
  await setSecret(CONFIG_SECRET_BACKUP_KEY, serialized).catch(() => {});
  notifyNasAuthChanges();
}

export async function getStoredPassword(): Promise<string | null> {
  return getSecret(PASSWORD_KEY);
}

export async function getStoredSid(sessionName: SynologySessionName): Promise<string | null> {
  return getSecret(getSessionKey(sessionName));
}

export async function clearStoredSid(sessionName: SynologySessionName): Promise<void> {
  await deleteSecret(getSessionKey(sessionName));
  notifyNasAuthChanges();
}

export async function clearAllNasSecrets(): Promise<void> {
  await Promise.all([
    deleteSecret(PASSWORD_KEY),
    deleteSecret(DS_SID_KEY),
    deleteSecret(FOTO_SID_KEY),
    deleteSecret(FS_SID_KEY),
    deleteSecret(TRUSTED_CERTS_KEY),
    deleteSecret(DEVICE_TOKENS_KEY),
    deleteSecret(CONFIG_SECRET_BACKUP_KEY),
  ]);
  notifyNasAuthChanges();
}

async function readDeviceTokenMap(): Promise<Record<string, string>> {
  try {
    const raw = await getSecret(DEVICE_TOKENS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as Record<string, string>;
  } catch {
    return {};
  }
}

export async function getStoredDeviceId(
  host: string,
  port: number,
  account: string,
): Promise<string | null> {
  const cleanHost = host.trim();
  const cleanAccount = account.trim();
  if (!cleanHost || !cleanAccount) return null;
  const map = await readDeviceTokenMap();
  const value = map[buildNasDeviceTrustKey(cleanHost, port, cleanAccount)];
  return value && value.trim() ? value.trim() : null;
}

export async function saveStoredDeviceId(
  host: string,
  port: number,
  account: string,
  deviceId: string,
): Promise<void> {
  const cleanHost = host.trim();
  const cleanAccount = account.trim();
  const cleanId = deviceId.trim();
  if (!cleanHost || !cleanAccount || !cleanId) return;
  const map = await readDeviceTokenMap();
  map[buildNasDeviceTrustKey(cleanHost, port, cleanAccount)] = cleanId;
  await setSecret(DEVICE_TOKENS_KEY, JSON.stringify(map));
}

export async function clearStoredDeviceId(
  host: string,
  port: number,
  account: string,
): Promise<void> {
  const cleanHost = host.trim();
  const cleanAccount = account.trim();
  if (!cleanHost || !cleanAccount) return;
  const map = await readDeviceTokenMap();
  const key = buildNasDeviceTrustKey(cleanHost, port, cleanAccount);
  if (!(key in map)) return;
  delete map[key];
  await setSecret(DEVICE_TOKENS_KEY, JSON.stringify(map));
  notifyNasAuthChanges();
}

function resolveDeviceTrustTarget(cfg: NasServerConfig): {
  host: string;
  port: number;
  account: string;
} {
  const cleanAccount = cfg.account.trim();
  if (cfg.connectionMode === 'quickconnect' && cfg.quickConnectId.trim()) {
    return {
      host: `qc:${cfg.quickConnectId.trim().toLowerCase()}`,
      port: 0,
      account: cleanAccount,
    };
  }
  const normalized = normalizeNasServerEndpoint(cfg.host, cfg.scheme, cfg.port);
  return {
    host: normalized.host,
    port: normalized.port,
    account: cleanAccount,
  };
}

export async function getStoredDeviceIdForConfig(cfg: NasServerConfig): Promise<string | null> {
  const target = resolveDeviceTrustTarget(cfg);
  return getStoredDeviceId(target.host, target.port, target.account);
}

export async function clearStoredDeviceIdForConfig(cfg: NasServerConfig): Promise<void> {
  const target = resolveDeviceTrustTarget(cfg);
  return clearStoredDeviceId(target.host, target.port, target.account);
}

export async function resolveQuickConnectConfig(
  cfg: NasServerConfig,
  onProgress?: (stage: string) => void,
): Promise<NasServerConfig> {
  const resolved = await resolveQuickConnectEndpoint(cfg.quickConnectId, {
    onProgress,
    getPinnedCert: getPinnedCertFingerprint,
  });
  const nextCfg: NasServerConfig = {
    ...cfg,
    connectionMode: 'quickconnect',
    quickConnectId: resolved.quickConnectId,
    scheme: resolved.scheme,
    host: resolved.host,
    port: resolved.port,
    resolvedRoute: resolved.routeKind,
  };
  updateEndpointRouteHint(nextCfg);
  return nextCfg;
}

export async function tryReconnectQuickConnect(
  cfg: NasServerConfig,
): Promise<NasServerConfig | null> {
  if (cfg.connectionMode !== 'quickconnect' || !cfg.quickConnectId.trim()) {
    return null;
  }
  const start = Date.now();
  try {
    const nextCfg = await resolveQuickConnectConfig(cfg);
    await saveNasConfig(nextCfg);
    logNetEvent('nas.qc.reconnect', `QuickConnect 重连成功（${nextCfg.resolvedRoute ?? 'unknown'}）`, {
      durationMs: Date.now() - start,
      meta: { quickConnectId: nextCfg.quickConnectId, routeKind: nextCfg.resolvedRoute },
    });
    return nextCfg;
  } catch (err) {
    logNetEvent(
      'nas.qc.reconnect_fail',
      `QuickConnect 重连失败：${err instanceof Error ? err.message : String(err)}`,
      {
        level: 'warn',
        durationMs: Date.now() - start,
        meta: { quickConnectId: cfg.quickConnectId },
      },
    );
    return null;
  }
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
  notifyNasAuthChanges();
}

export async function clearPinnedCertFingerprint(host: string, port: number): Promise<void> {
  const cleanHost = host.trim();
  if (!cleanHost) return;
  const map = await readTrustedCertMap();
  const key = buildNasTrustKey(cleanHost, port);
  if (!(key in map)) return;
  delete map[key];
  await setSecret(TRUSTED_CERTS_KEY, JSON.stringify(map));
  notifyNasAuthChanges();
}

export async function clearAllPinnedCertFingerprints(): Promise<number> {
  const map = await readTrustedCertMap();
  const count = Object.keys(map).length;
  if (count === 0) return 0;
  await deleteSecret(TRUSTED_CERTS_KEY);
  notifyNasAuthChanges();
  return count;
}

export async function inspectNasSharedCredentialStatus(): Promise<NasSharedCredentialStatus> {
  const config = await loadNasConfig();
  const configured =
    config.connectionMode === 'quickconnect'
      ? config.quickConnectId.trim().length > 0
      : config.host.trim().length > 0;
  const [savedPassword, fotoSid, dsSid, deviceId, trustedCertMap] = await Promise.all([
    getStoredPassword().catch(() => null),
    getStoredSid('Foto').catch(() => null),
    getStoredSid('DownloadStation').catch(() => null),
    getStoredDeviceIdForConfig(config).catch(() => null),
    readTrustedCertMap().catch(() => ({})),
  ]);
  return {
    config,
    configured,
    hasSavedPassword: Boolean(savedPassword && savedPassword.length > 0),
    fotoLoggedIn: Boolean(fotoSid && fotoSid.trim().length > 0),
    downloadStationLoggedIn: Boolean(dsSid && dsSid.trim().length > 0),
    deviceTrusted: Boolean(deviceId),
    pinnedCertCount: Object.keys(trustedCertMap).length,
  };
}

function handleNativeTlsFailure(
  endpointUrl: string,
  endpoint: { scheme: 'https' | 'http'; host: string; port: number },
  res: {
    tlsUntrusted?: boolean;
    certFingerprint?: string;
    certSubject?: string;
    errorCode?: string;
    osErrorCode?: number;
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
  throw new SynologyNetworkError({
    message: classified.message,
    endpointUrl,
    errorCode: (res.errorCode ?? classified.kind).toUpperCase(),
    osErrorCode: res.osErrorCode,
    transport: 'native',
    rawMessage: res.errorMessage,
    canSwitchToHttp: classified.canSwitchToHttp,
  });
}

export async function postSynologyForm<T>(
  baseUrl: string,
  cgiPath: string,
  params: Record<string, string>,
): Promise<{ success: boolean; data?: T; error?: { code?: number; errors?: unknown } }> {
  const fullUrl = `${baseUrl}${cgiPath}`;
  const body = encodeSynologyForm(params);
  const endpoint = parseEndpointFromUrl(baseUrl);
  const startedAt = Date.now();
  const routeKind = getEndpointRouteHint(endpoint.host, endpoint.port);
  const apiName = params.api || 'unknown';
  const methodName = params.method || 'unknown';
  const safeParams = sanitizeSynologyParamsForLog(params);

  const recordOutcome = (outcome: {
    transport: 'native' | 'fetch';
    status?: number;
    success: boolean;
    errorCode?: number | string;
    errors?: unknown;
    errorMessage?: string;
  }) => {
    const durationMs = Date.now() - startedAt;
    const level = outcome.success ? 'info' : 'warn';
    const summary = outcome.success
      ? `${apiName}.${methodName} 成功`
      : `${apiName}.${methodName} 失败${outcome.errorCode !== undefined ? ` (${outcome.errorCode})` : ''}${outcome.errorMessage ? `：${outcome.errorMessage}` : ''}`;
    logNetEvent('nas.api.request', summary, {
      level,
      durationMs,
      meta: {
        api: apiName,
        method: methodName,
        cgiPath: cgiPath.split('?')[0],
        scheme: endpoint.scheme,
        routeKind,
        transport: outcome.transport,
        ...(outcome.status !== undefined ? { status: outcome.status } : {}),
        success: outcome.success,
        ...(outcome.errorCode !== undefined ? { errorCode: outcome.errorCode } : {}),
        ...(outcome.errors !== undefined ? { errors: outcome.errors } : {}),
        params: safeParams,
      },
    });
  };

  const fault = consumeSynologyFaultBeforeRequest(apiName);
  if (fault) {
    if (fault.extraLatencyMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, fault.extraLatencyMs));
    }
    if (typeof fault.injectedErrorCode === 'number') {
      recordOutcome({
        transport: 'native',
        status: 200,
        success: false,
        errorCode: fault.injectedErrorCode,
        errorMessage: `故障注入 (${fault.injectedErrorCode})`,
      });
      return {
        success: false,
        error: { code: fault.injectedErrorCode },
      };
    }
  }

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
          recordOutcome({
            transport: 'native',
            status: nativeRes.status,
            success: false,
            errorCode: `HTTP_${nativeRes.status}`,
          });
          throw new Error(`HTTP ${nativeRes.status}`);
        }
        recordOutcome({
          transport: 'native',
          status: nativeRes.status,
          success: false,
          errorCode: nativeRes.tlsUntrusted ? 'TLS_UNTRUSTED' : nativeRes.errorCode ?? 'NETWORK_ERROR',
          errorMessage: nativeRes.errorMessage,
        });
        handleNativeTlsFailure(fullUrl, endpoint, nativeRes, pinnedSha256);
      }
      try {
        const parsed = JSON.parse(nativeRes.bodyText) as {
          success: boolean;
          data?: T;
          error?: { code?: number; errors?: unknown };
        };
        recordOutcome({
          transport: 'native',
          status: nativeRes.status,
          success: Boolean(parsed.success),
          errorCode: parsed.error?.code,
          errors: parsed.error?.errors,
        });
        return parsed;
      } catch {
        recordOutcome({
          transport: 'native',
          status: nativeRes.status,
          success: false,
          errorCode: 'NON_JSON',
        });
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
    const rawMessage = err instanceof Error ? err.message : String(err);
    const classified = classifyNasNetworkError({
      errorMessage: rawMessage,
      scheme: endpoint.scheme,
    });
    recordOutcome({
      transport: 'fetch',
      success: false,
      errorCode: classified.kind.toUpperCase(),
      errorMessage: rawMessage,
    });
    throw new SynologyNetworkError({
      message: classified.message,
      endpointUrl: fullUrl,
      errorCode: classified.kind.toUpperCase(),
      transport: 'fetch',
      rawMessage,
      canSwitchToHttp: classified.canSwitchToHttp,
    });
  }
  if (!response.ok) {
    recordOutcome({
      transport: 'fetch',
      status: response.status,
      success: false,
      errorCode: `HTTP_${response.status}`,
    });
    throw new Error(`HTTP ${response.status}`);
  }
  try {
    const parsed = (await response.json()) as {
      success: boolean;
      data?: T;
      error?: { code?: number; errors?: unknown };
    };
    recordOutcome({
      transport: 'fetch',
      status: response.status,
      success: Boolean(parsed.success),
      errorCode: parsed.error?.code,
      errors: parsed.error?.errors,
    });
    return parsed;
  } catch {
    recordOutcome({
      transport: 'fetch',
      status: response.status,
      success: false,
      errorCode: 'NON_JSON',
    });
    throw new Error(
      `NAS 返回了非 JSON 响应（HTTP ${response.status}），请检查协议（HTTP/HTTPS）与端口是否为 DSM 端口`,
    );
  }
}

export async function uploadSynologyMultipart<T = unknown>(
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
): Promise<{ success: boolean; data?: T; error?: { code?: number } }> {
  const fullUrl = `${baseUrl}${cgiPathWithQuery}`;
  const endpoint = parseEndpointFromUrl(baseUrl);
  const startedAt = Date.now();
  const routeKind = getEndpointRouteHint(endpoint.host, endpoint.port);
  const safeParams = sanitizeSynologyParamsForLog(fields);
  const apiName = String(safeParams.api ?? 'SYNO.DownloadStation2.Task');
  const methodName = String(safeParams.method ?? 'create');
  const resolvedMimeType = file.mimeType || 'application/x-bittorrent';

  const recordMultipart = (outcome: {
    transport: 'native' | 'fetch';
    status?: number;
    success: boolean;
    errorCode?: number | string;
    errorMessage?: string;
  }) => {
    logNetEvent(
      'nas.api.multipart',
      outcome.success
        ? `${apiName}.${methodName} 上传成功`
        : `${apiName}.${methodName} 上传失败${outcome.errorCode !== undefined ? ` (${outcome.errorCode})` : ''}`,
      {
        level: outcome.success ? 'info' : 'warn',
        durationMs: Date.now() - startedAt,
        meta: {
          api: apiName,
          method: methodName,
          cgiPath: cgiPathWithQuery.split('?')[0],
          scheme: endpoint.scheme,
          routeKind,
          transport: outcome.transport,
          ...(outcome.status !== undefined ? { status: outcome.status } : {}),
          success: outcome.success,
          ...(outcome.errorCode !== undefined ? { errorCode: outcome.errorCode } : {}),
          ...(outcome.errorMessage ? { errorMessage: outcome.errorMessage } : {}),
          params: safeParams,
        },
      },
    );
  };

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
      mimeType: resolvedMimeType,
      ...(pinnedSha256 ? { pinnedSha256 } : {}),
      timeoutMs,
    });
    if (nativeRes) {
      if (!nativeRes.ok) {
        if (nativeRes.status >= 400) {
          recordMultipart({
            transport: 'native',
            status: nativeRes.status,
            success: false,
            errorCode: `HTTP_${nativeRes.status}`,
          });
          throw new Error(`HTTP ${nativeRes.status}`);
        }
        recordMultipart({
          transport: 'native',
          status: nativeRes.status,
          success: false,
          errorCode: nativeRes.tlsUntrusted ? 'TLS_UNTRUSTED' : nativeRes.errorCode ?? 'NETWORK_ERROR',
          errorMessage: nativeRes.errorMessage,
        });
        handleNativeTlsFailure(fullUrl, endpoint, nativeRes, pinnedSha256);
      }
      try {
        const parsed = JSON.parse(nativeRes.bodyText) as {
          success: boolean;
          data?: T;
          error?: { code?: number };
        };
        recordMultipart({
          transport: 'native',
          status: nativeRes.status,
          success: Boolean(parsed.success),
          errorCode: parsed.error?.code,
        });
        return parsed;
      } catch {
        recordMultipart({
          transport: 'native',
          status: nativeRes.status,
          success: false,
          errorCode: 'NON_JSON',
        });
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
      type: resolvedMimeType,
    } as unknown as Blob);
  }

  let response: Response;
  try {
    response = await fetch(fullUrl, {
      method: 'POST',
      body: form,
    });
  } catch (err) {
    const rawMessage = err instanceof Error ? err.message : String(err);
    const classified = classifyNasNetworkError({
      errorMessage: rawMessage,
      scheme: endpoint.scheme,
    });
    recordMultipart({
      transport: 'fetch',
      success: false,
      errorCode: classified.kind.toUpperCase(),
      errorMessage: rawMessage,
    });
    throw new SynologyNetworkError({
      message: classified.message,
      endpointUrl: fullUrl,
      errorCode: classified.kind.toUpperCase(),
      transport: 'fetch',
      rawMessage,
      canSwitchToHttp: classified.canSwitchToHttp,
    });
  }
  if (!response.ok) {
    recordMultipart({
      transport: 'fetch',
      status: response.status,
      success: false,
      errorCode: `HTTP_${response.status}`,
    });
    throw new Error(`HTTP ${response.status}`);
  }
  const parsed = (await response.json()) as {
    success: boolean;
    data?: T;
    error?: { code?: number };
  };
  recordMultipart({
    transport: 'fetch',
    status: response.status,
    success: Boolean(parsed.success),
    errorCode: parsed.error?.code,
  });
  return parsed;
}

export async function downloadSynologyThumbToCache(
  cfg: NasServerConfig,
  url: string,
  cacheKey: string,
  diagMeta?: NasThumbDiagExtraMeta,
): Promise<string | null> {
  if (cfg.scheme !== 'https' || !NasTlsClient.isSupported()) {
    return null;
  }
  const normalized = normalizeNasServerEndpoint(cfg.host, cfg.scheme, cfg.port);
  const pinnedSha256 = await getPinnedCertFingerprint(normalized.host, normalized.port);
  if (!pinnedSha256) {
    return null;
  }
  const startedAt = Date.now();
  const res = await NasTlsClient.downloadToCacheAsync({
    url,
    cacheKey,
    pinnedSha256,
    timeoutMs: 20_000,
  });
  const ok = Boolean(res?.ok && res.fileUri);
  recordNasThumbTransfer({
    kind: 'thumb',
    ok,
    durationMs: Date.now() - startedAt,
    statusOrCode: res?.errorCode || res?.status,
    url,
    extraMeta: {
      ...diagMeta,
      status: res?.status,
      contentType: res?.contentType,
      errorMessage: res?.errorMessage,
      routeKind: cfg.resolvedRoute,
    },
  });
  return ok ? res!.fileUri! : null;
}

/**
 * 为端侧 Vision / ML Kit 验脸统一下载（或 0ms 命中磁盘缓存）NAS 预览图，
 * 兼容 HTTP、QuickConnect 公信 CA HTTPS 及已固定自签名指纹的 HTTPS。
 */
export async function downloadNasImageToCacheForVision(
  cfg: NasServerConfig,
  url: string,
  cacheKey: string,
  diagMeta?: NasThumbDiagExtraMeta,
): Promise<string | null> {
  if (!NasTlsClient.isSupported() || !url) {
    return null;
  }
  const normalized = normalizeNasServerEndpoint(cfg.host, cfg.scheme, cfg.port);
  const pinnedSha256 =
    cfg.scheme === 'https' && normalized.host
      ? await getPinnedCertFingerprint(normalized.host, normalized.port)
      : null;
  const startedAt = Date.now();
  const res = await NasTlsClient.downloadToCacheAsync({
    url,
    cacheKey,
    pinnedSha256: pinnedSha256 ?? undefined,
    timeoutMs: 15_000,
  });
  const ok = Boolean(res?.ok && res.fileUri);
  recordNasThumbTransfer({
    kind: 'vision',
    ok,
    durationMs: Date.now() - startedAt,
    statusOrCode: res?.errorCode || res?.status,
    url,
    extraMeta: {
      ...diagMeta,
      status: res?.status,
      contentType: res?.contentType,
      errorMessage: res?.errorMessage,
      routeKind: cfg.resolvedRoute,
    },
  });
  return ok ? res!.fileUri! : null;
}

export interface LoginSynologyOptions {
  otpCode?: string;
  rememberPassword?: boolean;
  rememberDevice?: boolean;
}

/**
 * SYNO.API.Auth v7 两段式登录：
 * - 不传 enable_syno_token，保持纯 _sid 无 Cookie 模式以规避 DSM 105 错误循环；
 * - 若钥匙串已有该 host:port:account 的 device_id，自动附带实现免 OTP 登录；
 * - 传入 6 位 otpCode 且 rememberDevice !== false 时请求 enable_device_token=yes，登录成功后保存返回的 did / device_id。
 */
export async function loginSynologySession(
  cfg: NasServerConfig,
  password: string,
  sessionName: SynologySessionName,
  options?: LoginSynologyOptions,
): Promise<{ sid: string; deviceTrusted: boolean }> {
  const normalized = normalizeNasServerEndpoint(cfg.host, cfg.scheme, cfg.port);
  const cleanAccount = cfg.account.trim();
  const baseUrl = `${normalized.scheme}://${normalized.host}:${normalized.port}`;
  const cleanOtp = sanitizeOtpCode(options?.otpCode ?? '');
  const rememberPassword = options?.rememberPassword ?? true;
  const rememberDevice = options?.rememberDevice ?? true;
  const trustTarget = resolveDeviceTrustTarget({
    ...cfg,
    scheme: normalized.scheme,
    host: normalized.host,
    port: normalized.port,
    account: cleanAccount,
  });

  const params: Record<string, string> = {
    api: 'SYNO.API.Auth',
    version: '7',
    method: 'login',
    account: cleanAccount,
    passwd: password,
    session: sessionName,
    format: 'sid',
  };

  let usedDeviceId: string | null = null;
  if (cleanOtp) {
    params.otp_code = cleanOtp;
    if (rememberDevice) {
      params.enable_device_token = 'yes';
      params.device_name = DEFAULT_NAS_DEVICE_NAME;
    }
  } else {
    usedDeviceId = await getStoredDeviceId(
      trustTarget.host,
      trustTarget.port,
      trustTarget.account,
    );
    if (usedDeviceId) {
      params.device_id = usedDeviceId;
      params.device_name = DEFAULT_NAS_DEVICE_NAME;
    }
  }

  const resp = await postSynologyForm<{ sid?: string; did?: string; device_id?: string }>(
    baseUrl,
    '/webapi/entry.cgi',
    params,
  );
  if (!resp.success || !resp.data?.sid) {
    const code = resp.error?.code ?? -1;
    logNetEvent('nas.auth.login_fail', `NAS 登录未通过 (${code})`, {
      level: code === 403 ? 'info' : 'warn',
      meta: {
        session: sessionName,
        account: maskAccountOrIdentifier(cleanAccount),
        code,
        usedOtp: Boolean(cleanOtp),
        usedDeviceId: Boolean(usedDeviceId),
      },
    });
    if (code === 403) {
      if (usedDeviceId) {
        await clearStoredDeviceId(trustTarget.host, trustTarget.port, trustTarget.account);
      }
      throw new SynologyTwoFactorRequiredError(Boolean(usedDeviceId));
    }
    if (code === 404) {
      throw new SynologyOtpInvalidError();
    }
    throw new SynologyApiError(code, mapSynologyError(code, 'auth'));
  }

  const returnedDeviceId = resp.data.did || resp.data.device_id;
  if (returnedDeviceId && returnedDeviceId.trim()) {
    await saveStoredDeviceId(
      trustTarget.host,
      trustTarget.port,
      trustTarget.account,
      returnedDeviceId.trim(),
    );
  }

  await setSecret(getSessionKey(sessionName), resp.data.sid);
  if (rememberPassword && password) {
    await setSecret(PASSWORD_KEY, password);
  }
  await saveNasConfig({
    ...cfg,
    scheme: normalized.scheme,
    host: normalized.host,
    port: normalized.port,
    account: cleanAccount,
  });
  logNetEvent('nas.auth.login_ok', `NAS 登录成功 (${sessionName})`, {
    meta: {
      session: sessionName,
      account: maskAccountOrIdentifier(cleanAccount),
      usedOtp: Boolean(cleanOtp),
      deviceTrusted: Boolean(returnedDeviceId || usedDeviceId),
      routeKind: cfg.resolvedRoute ?? 'direct',
    },
  });
  notifyNasAuthChanges();
  return { sid: resp.data.sid, deviceTrusted: Boolean(returnedDeviceId || usedDeviceId) };
}

export async function clearLocalNasImageCaches(): Promise<void> {
  if (Platform.OS === 'web') return;
  try {
    const tlsCacheDir = new Directory(Paths.cache, 'nas-tls-cache');
    if (tlsCacheDir.exists) {
      tlsCacheDir.delete();
    }
  } catch {
    // 缓存目录清理失败不阻塞退出主流程
  }
  await Promise.allSettled([Image.clearMemoryCache(), Image.clearDiskCache()]);
}

export async function logoutSynologySession(
  cfg: NasServerConfig,
  sessionName: SynologySessionName,
  options?: {
    sid?: string | null;
    clearDeviceTrust?: boolean;
    clearImageCache?: boolean;
  },
): Promise<{ remoteLoggedOut: boolean }> {
  const activeSid = options?.sid || (await getStoredSid(sessionName));
  let remoteLoggedOut = false;

  if (activeSid && cfg.host.trim()) {
    const baseUrl = buildNasBaseUrl(cfg);
    try {
      const resp = await Promise.race([
        postSynologyForm<unknown>(baseUrl, '/webapi/entry.cgi', {
          api: 'SYNO.API.Auth',
          version: '7',
          method: 'logout',
          session: sessionName,
          _sid: activeSid,
        }),
        new Promise<{ success: boolean }>((_, reject) => {
          setTimeout(() => reject(new Error('LOGOUT_TIMEOUT')), 5_000);
        }),
      ]);
      remoteLoggedOut = Boolean(resp?.success);
    } catch {
      remoteLoggedOut = false;
    }
  }

  await clearStoredSid(sessionName);
  if (options?.clearDeviceTrust) {
    await clearStoredDeviceIdForConfig(cfg);
  }
  // 保留服务器配置与已保存的账号密码（PASSWORD_KEY），仅在明确退出时清理会话令牌与缓存
  if (options?.clearImageCache !== false) {
    await clearLocalNasImageCaches();
  }
  logNetEvent('nas.auth.logout', `已退出 NAS 会话 (${sessionName})`, {
    meta: {
      session: sessionName,
      account: maskAccountOrIdentifier(cfg.account),
      remoteLoggedOut,
      clearedDeviceTrust: Boolean(options?.clearDeviceTrust),
      clearedImageCache: options?.clearImageCache !== false,
    },
  });
  notifyNasAuthChanges();
  return { remoteLoggedOut };
}

export async function logoutAllSynologySessions(options?: {
  clearDeviceTrust?: boolean;
  clearImageCache?: boolean;
}): Promise<{ fotoRemoteLoggedOut: boolean; dsRemoteLoggedOut: boolean }> {
  const cfg = await loadNasConfig();
  const fotoRes = await logoutSynologySession(cfg, 'Foto', {
    clearDeviceTrust: options?.clearDeviceTrust,
    clearImageCache: false,
  });
  await logoutSynologySession(cfg, 'FileStation', {
    clearDeviceTrust: false,
    clearImageCache: false,
  }).catch(() => {});
  const dsRes = await logoutSynologySession(cfg, 'DownloadStation', {
    clearDeviceTrust: options?.clearDeviceTrust,
    clearImageCache: options?.clearImageCache,
  });
  return {
    fotoRemoteLoggedOut: fotoRes.remoteLoggedOut,
    dsRemoteLoggedOut: dsRes.remoteLoggedOut,
  };
}

export type SilentReloginResult =
  | { ok: true; sid: string }
  | { ok: false; reason: 'no_password' }
  | { ok: false; reason: 'two_factor_required'; deviceTokenExpired: boolean }
  | { ok: false; reason: 'error'; message: string };

/**
 * 会话过期时的单次静默续期：使用钥匙串保存的密码与 device_id 自动重登。
 */
export async function trySilentRelogin(
  cfg: NasServerConfig,
  sessionName: SynologySessionName,
): Promise<SilentReloginResult> {
  const savedPassword = await getStoredPassword();
  if (!savedPassword) {
    return { ok: false, reason: 'no_password' };
  }
  try {
    const res = await loginSynologySession(cfg, savedPassword, sessionName);
    return { ok: true, sid: res.sid };
  } catch (err) {
    if (err instanceof SynologyTwoFactorRequiredError) {
      return {
        ok: false,
        reason: 'two_factor_required',
        deviceTokenExpired: err.deviceTokenExpired,
      };
    }
    return {
      ok: false,
      reason: 'error',
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

export interface NasHandoffCredentialsExport {
  serverConfig: NasServerConfig | null;
  trustedCerts: Record<string, string>;
  hasSavedPassword: boolean;
  password?: string;
  deviceToken?: string;
}

export interface ImportNasHandoffResult {
  configSaved: boolean;
  loggedInFoto: boolean;
  twoFactorRequired: boolean;
  loginError?: string;
}

function hasUsableNasServer(cfg: NasServerConfig | null | undefined): cfg is NasServerConfig {
  if (!cfg) return false;
  if (cfg.host && cfg.host.trim().length > 0) return true;
  return cfg.connectionMode === 'quickconnect' && Boolean(cfg.quickConnectId?.trim());
}

function stripLegacyNasConfigFields(cfg: NasServerConfig): NasServerConfig {
  const { photosSpace: _legacySpace, photosFolder: _legacyFolder, ...cleanCfg } = cfg;
  return cleanCfg;
}

/**
 * 导出用于跨设备 Handoff 的 NAS 连接配置与可选凭据：
 * - 仅在 `options.includeSecrets === true` 时包含密码与当前服务器/账号的 device_id（did）；
 * - 绝不导出任何 `_sid`。
 */
export async function exportNasCredentialsForHandoff(options: {
  includeSecrets: boolean;
}): Promise<NasHandoffCredentialsExport> {
  const [config, trustedCertsRaw, savedPassword] = await Promise.all([
    loadNasConfig().catch(() => ({ ...DEFAULT_NAS_CONFIG })),
    readTrustedCertMap().catch(() => ({} as Record<string, string>)),
    getStoredPassword().catch(() => null),
  ]);

  const cleanConfig = hasUsableNasServer(config) ? stripLegacyNasConfigFields(config) : null;
  const trustedCerts: Record<string, string> = {};
  for (const [key, value] of Object.entries(trustedCertsRaw)) {
    if (!key || typeof value !== 'string') continue;
    const normalized = normalizeCertFingerprint(value);
    if (normalized) {
      trustedCerts[key] = normalized;
    }
  }
  const hasSavedPassword = Boolean(savedPassword && savedPassword.length > 0);

  const result: NasHandoffCredentialsExport = {
    serverConfig: cleanConfig,
    trustedCerts,
    hasSavedPassword,
  };

  if (options.includeSecrets) {
    if (savedPassword && savedPassword.length > 0) {
      result.password = savedPassword;
    }
    if (cleanConfig && cleanConfig.account.trim()) {
      const deviceToken = await getStoredDeviceIdForConfig(cleanConfig).catch(() => null);
      if (deviceToken && deviceToken.trim()) {
        result.deviceToken = deviceToken.trim();
      }
    }
  }

  return result;
}

/**
 * 导入来自其他设备的 NAS 配置与可选凭据，并在条件允许时独立签发新的 Foto / FileStation `_sid`。
 * 任何网络、2FA 或权限错误均安全捕获并返回结构化结果，绝不抛出未捕获异常。
 */
export async function importNasCredentialsFromHandoff(
  payload: NasHandoffCredentialsExport,
): Promise<ImportNasHandoffResult> {
  const result: ImportNasHandoffResult = {
    configSaved: false,
    loggedInFoto: false,
    twoFactorRequired: false,
  };

  try {
    const prevCfg = await loadNasConfig().catch(() => ({ ...DEFAULT_NAS_CONFIG }));
    const prevTarget = resolveDeviceTrustTarget(prevCfg);
    const prevIdentityKey = buildNasDeviceTrustKey(
      prevTarget.host,
      prevTarget.port,
      prevTarget.account,
    );

    // 1) 合并受信任的 HTTPS 证书指纹
    if (payload.trustedCerts && typeof payload.trustedCerts === 'object') {
      const existingCerts = await readTrustedCertMap().catch(() => ({} as Record<string, string>));
      let certsChanged = false;
      for (const [key, rawFp] of Object.entries(payload.trustedCerts)) {
        if (!key || typeof rawFp !== 'string') continue;
        const normalizedFp = normalizeCertFingerprint(rawFp);
        if (!normalizedFp) continue;
        if (existingCerts[key] !== normalizedFp) {
          existingCerts[key] = normalizedFp;
          certsChanged = true;
        }
      }
      if (certsChanged) {
        await setSecret(TRUSTED_CERTS_KEY, JSON.stringify(existingCerts));
      }
    }

    // 2) 保存服务器配置，并在服务器/账号变更时清理本地过期 _sid
    let activeCfg: NasServerConfig | null = hasUsableNasServer(prevCfg)
      ? stripLegacyNasConfigFields(prevCfg)
      : null;

    if (hasUsableNasServer(payload.serverConfig)) {
      const rawCfg = payload.serverConfig;
      const normalized = normalizeNasServerEndpoint(rawCfg.host, rawCfg.scheme, rawCfg.port);
      const nextCfg = stripLegacyNasConfigFields({
        ...DEFAULT_NAS_CONFIG,
        ...rawCfg,
        scheme: normalized.scheme,
        host: normalized.host,
        port: normalized.port,
        account: (rawCfg.account ?? '').trim(),
        connectionMode: rawCfg.connectionMode === 'quickconnect' ? 'quickconnect' : 'direct',
        quickConnectId: (rawCfg.quickConnectId ?? '').trim(),
      });

      const nextTarget = resolveDeviceTrustTarget(nextCfg);
      const nextIdentityKey = buildNasDeviceTrustKey(
        nextTarget.host,
        nextTarget.port,
        nextTarget.account,
      );

      await saveNasConfig(nextCfg);
      result.configSaved = true;
      activeCfg = nextCfg;

      if (prevIdentityKey !== nextIdentityKey) {
        await Promise.all([
          deleteSecret(FOTO_SID_KEY),
          deleteSecret(DS_SID_KEY),
          deleteSecret(FS_SID_KEY),
        ]);
      }
    }

    // 3) 若携带密码则落盘，并按需保存 device_id 后尝试独立登录 Foto（与 best-effort FileStation）
    const incomingPassword =
      typeof payload.password === 'string' && payload.password.length > 0
        ? payload.password
        : null;

    if (incomingPassword) {
      await setSecret(PASSWORD_KEY, incomingPassword);

      if (activeCfg && activeCfg.account.trim()) {
        if (typeof payload.deviceToken === 'string' && payload.deviceToken.trim()) {
          const trustTarget = resolveDeviceTrustTarget(activeCfg);
          await saveStoredDeviceId(
            trustTarget.host,
            trustTarget.port,
            trustTarget.account,
            payload.deviceToken.trim(),
          );
        }

        let loginCfg = activeCfg;
        if (
          !loginCfg.host.trim() &&
          loginCfg.connectionMode === 'quickconnect' &&
          loginCfg.quickConnectId.trim()
        ) {
          try {
            loginCfg = await resolveQuickConnectConfig(loginCfg);
            await saveNasConfig(loginCfg);
          } catch (qcErr) {
            result.loginError = qcErr instanceof Error ? qcErr.message : String(qcErr);
            notifyNasAuthChanges();
            return result;
          }
        }

        if (loginCfg.host.trim()) {
          try {
            await loginSynologySession(loginCfg, incomingPassword, 'Foto', {
              rememberPassword: true,
            });
            result.loggedInFoto = true;

            // 最佳努力为 FileStation 签发独立 _sid，供后续多端进度同步静默使用
            await loginSynologySession(loginCfg, incomingPassword, 'FileStation', {
              rememberPassword: true,
            }).catch(() => {});
          } catch (err) {
            if (err instanceof SynologyTwoFactorRequiredError) {
              result.twoFactorRequired = true;
              result.loginError = err.message;
            } else {
              result.loginError = err instanceof Error ? err.message : String(err);
            }
          }
        }
      }
    }

    notifyNasAuthChanges();
    return result;
  } catch (err) {
    result.loginError = err instanceof Error ? err.message : String(err);
    return result;
  }
}
