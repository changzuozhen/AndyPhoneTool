/**
 * 共享 Synology NAS 连接配置与系统钥匙串凭据管理：
 * - 非敏感服务器地址配置存 AsyncStorage；
 * - 密码与独立会话 SID（DownloadStation / Foto）存系统原生钥匙串 expo-secure-store（Web 端不落盘）。
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import { encodeSynologyForm, mapSynologyError, normalizeNasServerEndpoint } from './formEncoding';

export type SynologySessionName = 'DownloadStation' | 'Foto';

export interface NasServerConfig {
  scheme: 'https' | 'http';
  host: string;
  port: number;
  account: string;
  photosSpace: 'shared' | 'personal';
  photosFolder: string;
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
  ]);
}

export async function postSynologyForm<T>(
  baseUrl: string,
  cgiPath: string,
  params: Record<string, string>,
): Promise<{ success: boolean; data?: T; error?: { code?: number } }> {
  const response = await fetch(`${baseUrl}${cgiPath}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: encodeSynologyForm(params),
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  return response.json();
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
