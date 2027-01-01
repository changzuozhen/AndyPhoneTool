/**
 * 跨设备扫码接续运行时桥接（RN / Expo）：
 * - 采集本机 NAS 配置/证书（按需含密码与 device_id，永不导出 _sid）、工具置顶、网速浮窗偏好、相册审片预设与 NAS 书签；
 * - 接收并合并数据包，调用 importNasCredentialsFromHandoff 独立签发接收端会话，写回 AsyncStorage 并通知订阅总线。
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Device from 'expo-device';
import NetSpeedOverlay from 'net-speed-overlay';
import { Platform } from 'react-native';

import { loadOverlayPrefs, saveOverlayPrefs } from '@/lib/netSpeedOverlay';
import {
  CAPSULES_V1_KEY,
  hydratePhotoCullStorage,
  saveCameraPresetsV1,
  savePhotoCullPrefsV1,
  saveRecentNasScopesV1,
  saveResumeBookmarksV1,
} from '@/lib/photo-cull/cullPersistence';
import { PIN_EXIF_HUD_STORAGE_KEY } from '@/lib/settings/settingsModel';
import { setGlobalPinnedExifHud } from '@/lib/settings/settingsSync';
import {
  exportNasCredentialsForHandoff,
  importNasCredentialsFromHandoff,
  type NasHandoffCredentialsExport,
  type NasServerConfig,
} from '@/lib/synology/nasKeychain';
import {
  loadToolHubPreferences,
  saveToolHubPreferences,
} from '@/lib/tools/toolPreferences';
import {
  buildSanitizedHandoffBundle,
  getUtf8ByteLength,
  mergeImportedHandoffBundle,
  type DeviceHandoffBundleV1,
  type HandoffNasServerConfig,
} from './handoffBundle';

export interface LocalHandoffPreview {
  senderLabel: string;
  hasNasConfig: boolean;
  nasModeLabel: string;
  maskedNasAccount: string;
  pinnedCertCount: number;
  hasSavedPassword: boolean;
  hasAlbumPassphrases: boolean;
  presetsCount: number;
  nasBookmarksCount: number;
  recentScopesCount: number;
  pinnedToolsCount: number;
}

export interface HandoffApplySummary {
  senderLabel: string;
  nasConfigured: boolean;
  nasAccount: string;
  nasLoggedIn: boolean;
  twoFactorRequired: boolean;
  nasLoginError?: string;
  presetsImported: number;
  bookmarksImported: number;
  recentScopesImported: number;
  pinnedToolsImported: number;
  hasActiveNasSession: boolean;
}

export interface BuiltHandoffBundleResult {
  json: string;
  byteLength: number;
  bundle: DeviceHandoffBundleV1;
}

function getLocalSenderLabel(): string {
  const model = Device.modelName?.trim();
  if (model) return model;
  if (Platform.OS === 'ios') return (Platform as { isPad?: boolean }).isPad ? 'iPad' : 'iPhone';
  if (Platform.OS === 'android') return 'Android 设备';
  return 'AndyPhoneTool';
}

function maskAccountLabel(account: string): string {
  const trimmed = account.trim();
  if (!trimmed) return '—';
  if (trimmed.length <= 2) return `${trimmed[0]}***`;
  if (trimmed.length <= 5) return `${trimmed[0]}***${trimmed[trimmed.length - 1]}`;
  return `${trimmed.slice(0, 2)}***${trimmed.slice(-2)}`;
}

/**
 * 生成 6 位随机一次性数字口令（用于 L1 离线单码兜底）。
 */
export function generateRandomPin6(): string {
  const cryptoObj = globalThis.crypto as
    | { getRandomValues?: (arr: Uint32Array) => Uint32Array }
    | undefined;
  if (cryptoObj?.getRandomValues) {
    const buf = new Uint32Array(1);
    cryptoObj.getRandomValues(buf);
    return String(buf[0] % 1_000_000).padStart(6, '0');
  }
  return String(Math.floor(Math.random() * 1_000_000)).padStart(6, '0');
}

/**
 * 读取当前设备可分享项目摘要（不包含任何密码、口令或 _sid）。
 */
export async function collectLocalHandoffPreview(): Promise<LocalHandoffPreview> {
  const [nasExport, cullState, toolPrefs] = await Promise.all([
    exportNasCredentialsForHandoff({ includeSecrets: false }).catch(
      (): NasHandoffCredentialsExport => ({
        serverConfig: null,
        trustedCerts: {},
        hasSavedPassword: false,
      }),
    ),
    hydratePhotoCullStorage(AsyncStorage),
    loadToolHubPreferences(),
  ]);

  const cfg = nasExport.serverConfig;
  const hasNasConfig = Boolean(
    cfg &&
      (cfg.connectionMode === 'quickconnect'
        ? cfg.quickConnectId.trim().length > 0
        : cfg.host.trim().length > 0),
  );
  const nasModeLabel = !hasNasConfig
    ? '未配置'
    : cfg!.connectionMode === 'quickconnect'
      ? `QuickConnect · ${cfg!.scheme.toUpperCase()}`
      : `直连 · ${cfg!.scheme.toUpperCase()}`;

  const hasAlbumPassphrases = Boolean(
    cullState.prefs.lastSession?.nasAlbum?.passphrase ||
      cullState.recentNasScopes.some((s) => Boolean(s.album?.passphrase)),
  );
  const nasBookmarksCount = Object.values(cullState.resumeBookmarks).filter(
    (b) => b.source === 'synology',
  ).length;

  return {
    senderLabel: getLocalSenderLabel(),
    hasNasConfig,
    nasModeLabel,
    maskedNasAccount: maskAccountLabel(cfg?.account ?? ''),
    pinnedCertCount: Object.keys(nasExport.trustedCerts ?? {}).length,
    hasSavedPassword: nasExport.hasSavedPassword,
    hasAlbumPassphrases,
    presetsCount: cullState.cameraPresets.length,
    nasBookmarksCount,
    recentScopesCount: cullState.recentNasScopes.length,
    pinnedToolsCount: toolPrefs.pinnedIds.length,
  };
}

/**
 * 采集当前设备状态并按用户勾选的隐私选项构建脱敏 JSON 数据包。
 */
export async function buildLocalHandoffBundleJson(options: {
  includeNasPassword: boolean;
  includeAlbumPassphrases: boolean;
  compactMode: boolean;
}): Promise<BuiltHandoffBundleResult> {
  const [nasExport, cullState, overlayPrefs, toolPrefs, pinExifRaw] = await Promise.all([
    exportNasCredentialsForHandoff({ includeSecrets: options.includeNasPassword }).catch(
      (): NasHandoffCredentialsExport => ({
        serverConfig: null,
        trustedCerts: {},
        hasSavedPassword: false,
      }),
    ),
    hydratePhotoCullStorage(AsyncStorage),
    loadOverlayPrefs(),
    loadToolHubPreferences(),
    AsyncStorage.getItem(PIN_EXIF_HUD_STORAGE_KEY).catch(() => null),
  ]);

  const bundle = buildSanitizedHandoffBundle({
    senderLabel: getLocalSenderLabel(),
    includeNasPassword: options.includeNasPassword,
    includeAlbumPassphrases: options.includeAlbumPassphrases,
    compactMode: options.compactMode,
    nas: {
      serverConfig: nasExport.serverConfig
        ? {
            scheme: nasExport.serverConfig.scheme,
            host: nasExport.serverConfig.host,
            port: nasExport.serverConfig.port,
            account: nasExport.serverConfig.account,
            connectionMode: nasExport.serverConfig.connectionMode,
            quickConnectId: nasExport.serverConfig.quickConnectId,
            ...(nasExport.serverConfig.resolvedRoute
              ? { resolvedRoute: nasExport.serverConfig.resolvedRoute }
              : {}),
          }
        : null,
      trustedCerts: nasExport.trustedCerts ?? {},
      hasSavedPassword: nasExport.hasSavedPassword,
      ...(options.includeNasPassword && nasExport.password
        ? { password: nasExport.password }
        : {}),
      ...(options.includeNasPassword && nasExport.deviceToken
        ? { deviceToken: nasExport.deviceToken }
        : {}),
    },
    toolHub: {
      pinnedIds: toolPrefs.pinnedIds,
    },
    netSpeed: {
      style: overlayPrefs.style,
      unitMode: overlayPrefs.unitMode,
      intervalMs: overlayPrefs.intervalMs,
      idleFade: overlayPrefs.idleFade,
      edgeSnap: overlayPrefs.edgeSnap,
      mixAudio: overlayPrefs.mixAudio,
    },
    photoCull: {
      prefs: cullState.prefs,
      cameraPresets: cullState.cameraPresets,
      capsules: cullState.capsules ?? [],
      recentNasScopes: cullState.recentNasScopes,
      nasBookmarks: Object.values(cullState.resumeBookmarks),
      pinExifHud: pinExifRaw === '1',
    },
  });

  const json = JSON.stringify(bundle);
  return {
    json,
    byteLength: getUtf8ByteLength(json),
    bundle,
  };
}

function toNasServerConfig(raw: HandoffNasServerConfig | null): NasServerConfig | null {
  if (!raw) return null;
  return {
    scheme: raw.scheme,
    host: raw.host,
    port: raw.port,
    account: raw.account,
    connectionMode: raw.connectionMode,
    quickConnectId: raw.quickConnectId,
    ...(raw.resolvedRoute
      ? { resolvedRoute: raw.resolvedRoute as NasServerConfig['resolvedRoute'] }
      : {}),
  };
}

/**
 * 解析、合并并应用接收到的交接包 JSON。
 * 若包含 NAS 密码 / deviceToken，则尝试静默签发本设备独立会话（绝不复用发送端 _sid）。
 */
export async function applyImportedHandoffBundleJson(
  rawJson: string,
): Promise<HandoffApplySummary> {
  const [localCull, localOverlay, localToolPrefs, localPinExifRaw] = await Promise.all([
    hydratePhotoCullStorage(AsyncStorage),
    loadOverlayPrefs(),
    loadToolHubPreferences(),
    AsyncStorage.getItem(PIN_EXIF_HUD_STORAGE_KEY).catch(() => null),
  ]);

  const mergeResult = mergeImportedHandoffBundle(rawJson, {
    toolHub: localToolPrefs,
    netSpeed: {
      style: localOverlay.style,
      unitMode: localOverlay.unitMode,
      intervalMs: localOverlay.intervalMs,
      idleFade: localOverlay.idleFade,
      edgeSnap: localOverlay.edgeSnap,
      mixAudio: localOverlay.mixAudio,
    },
    photoCull: {
      prefs: localCull.prefs,
      cameraPresets: localCull.cameraPresets,
      capsules: localCull.capsules,
      recentNasScopes: localCull.recentNasScopes,
      resumeBookmarks: localCull.resumeBookmarks,
      pinExifHud: localPinExifRaw === '1',
    },
  });

  if (!mergeResult.ok) {
    throw new Error(mergeResult.error);
  }

  const { bundle, nas, merged, stats } = mergeResult;

  // 1) 并行持久化非凭据配置与偏好
  const persistTasks: Promise<unknown>[] = [
    saveToolHubPreferences(merged.toolHub),
    saveOverlayPrefs(merged.netSpeed),
    savePhotoCullPrefsV1(AsyncStorage, merged.photoCull.prefs),
    saveCameraPresetsV1(AsyncStorage, merged.photoCull.cameraPresets),
    saveRecentNasScopesV1(AsyncStorage, merged.photoCull.recentNasScopes),
    saveResumeBookmarksV1(AsyncStorage, merged.photoCull.resumeBookmarks),
    setGlobalPinnedExifHud(merged.photoCull.pinExifHud),
  ];
  if (merged.photoCull.capsules !== null) {
    persistTasks.push(
      AsyncStorage.setItem(CAPSULES_V1_KEY, JSON.stringify(merged.photoCull.capsules)).catch(
        () => {},
      ),
    );
  }
  await Promise.all(persistTasks);

  // 2) Best-effort 同步运行中的原生网速悬浮窗配置
  if (NetSpeedOverlay.isSupported()) {
    try {
      if (await NetSpeedOverlay.isRunning()) {
        await NetSpeedOverlay.updateConfig(merged.netSpeed);
      }
    } catch {
      // 悬浮窗未运行或更新失败不影响配置导入结果
    }
  }

  // 3) 导入 NAS 服务器配置、证书指纹及可选登录凭据，并签发本设备独立会话
  const nasConfig = toNasServerConfig(nas.serverConfig);
  const nasConfigured = Boolean(
    nasConfig &&
      (nasConfig.connectionMode === 'quickconnect'
        ? nasConfig.quickConnectId.trim().length > 0
        : nasConfig.host.trim().length > 0),
  );
  let nasLoggedIn = false;
  let twoFactorRequired = false;
  let nasLoginError: string | undefined;

  if (nasConfigured || Object.keys(nas.trustedCerts).length > 0) {
    try {
      const importRes = await importNasCredentialsFromHandoff({
        serverConfig: nasConfig,
        trustedCerts: nas.trustedCerts,
        hasSavedPassword: Boolean(nas.password),
        ...(nas.password ? { password: nas.password } : {}),
        ...(nas.deviceToken ? { deviceToken: nas.deviceToken } : {}),
      });
      nasLoggedIn = importRes.loggedInFoto;
      twoFactorRequired = importRes.twoFactorRequired;
      nasLoginError = importRes.loginError;
    } catch (err) {
      nasLoginError = err instanceof Error ? err.message : String(err);
    }
  }

  return {
    senderLabel: bundle.senderLabel,
    nasConfigured,
    nasAccount: nasConfig?.account ? maskAccountLabel(nasConfig.account) : '—',
    nasLoggedIn,
    twoFactorRequired,
    ...(nasLoginError ? { nasLoginError } : {}),
    presetsImported: stats.presetsImported,
    bookmarksImported: stats.bookmarksImported,
    recentScopesImported: stats.recentScopesImported,
    pinnedToolsImported: stats.pinnedToolsImported,
    hasActiveNasSession: Boolean(
      merged.photoCull.prefs.lastSession?.source === 'synology' ||
        stats.bookmarksImported > 0 ||
        nasConfigured,
    ),
  };
}
