import * as Device from 'expo-device';
import { File } from 'expo-file-system';
import { AppState, Platform } from 'react-native';

import {
  DEBUG_BRIDGE_SCHEMA_VERSION,
  DEBUG_MAILBOX_FILENAMES,
} from '@/constants/debugBridgeContract';
import { getRuntimeBuildProvenance } from '@/lib/build-provenance/runtimeProvenance';
import { getFloatingDebugPreferencesSync } from '@/lib/diagnostics/debugPreferences';
import {
  getPerfMonitorPreferencesSync,
  updatePerfMonitorPreferences,
} from '@/lib/diagnostics/perfMonitorPrefs';
import { loadOverlayPrefs } from '@/lib/netSpeedOverlay';
import { getQuickPersistedFaceIndexSummary } from '@/lib/photo-cull/faceIndexStore';
import {
  enforceImageCacheQuotaAsync,
  getCachedQuickImageCacheUsage,
  invalidateQuickImageCacheUsage,
  measureQuickImageCacheUsageAsync,
} from '@/lib/photo-cull/imageCacheManager';
import { clearFotoApiInfoCache } from '@/lib/photo-cull/nasPhotosProvider';
import { buildMaskedNasStatusSummary } from '@/lib/settings/settingsModel';
import { loadGlobalPhotoCullUiPrefs } from '@/lib/settings/settingsSync';
import {
  executeStorageCleanup,
  getCachedStorageCachePolicy,
  inspectLocalStorageSnapshot,
} from '@/lib/storage/storageInspector';
import {
  clearLocalNasImageCaches,
  getStoredSid,
  inspectNasSharedCredentialStatus,
  loadNasConfig,
} from '@/lib/synology/nasKeychain';
import { loadToolHubPreferences } from '@/lib/tools/toolPreferences';

import {
  clearAllAppLogs,
  flushAppLogsSync,
  getAppLogsDirectory,
  getLogStats,
  logActionEvent,
  logErrorEvent,
  readPersistedAndMemoryLogs,
} from './appLogger';
import {
  type DebugActionArgs,
  createDebugRegistry,
  getSynologyFaultState,
  parseDebugControlUrl,
  resetSynologyFaultState,
  setSynologyFaultState,
} from './debugRegistryLogic';
import {
  connectLiveDebugServer,
  disconnectLiveDebugServer,
  getLiveDebugBridgeState,
  pushLiveDebugSnapshot,
} from './liveDebugClient';
import { maskAccountOrIdentifier, maskLogIpOrHost, redactLogMeta } from './logFormat';

function sanitizeBridgeValue(value: unknown): unknown {
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeBridgeValue(item));
  }
  return redactLogMeta(value as Record<string, unknown>) ?? {};
}

export const appDebugRegistry = createDebugRegistry({
  sanitize: sanitizeBridgeValue,
});

interface NasSnapshotCache {
  updatedAt: string | null;
  hasConfig: boolean;
  connectionMode: string | null;
  scheme: string | null;
  port: number | null;
  hostMasked: string | null;
  accountMasked: string | null;
  hasQuickConnectId: boolean;
  hasFotoSid: boolean;
  hasDownloadSid: boolean;
}

const runtimeContext = {
  pathname: '/',
  appState: String(AppState.currentState),
  updatedAt: new Date().toISOString(),
};

let nasSnapshotCache: NasSnapshotCache = {
  updatedAt: null,
  hasConfig: false,
  connectionMode: null,
  scheme: null,
  port: null,
  hostMasked: null,
  accountMasked: null,
  hasQuickConnectId: false,
  hasFotoSid: false,
  hasDownloadSid: false,
};

const handledControlIds = new Set<string>();
let initialized = false;
let mailboxPollTimer: ReturnType<typeof setInterval> | null = null;
let mailboxInFlight = false;
let lastCorruptMailboxRaw: string | null = null;

export function updateDebugAppContext(patch: {
  pathname?: string;
  appState?: string;
}): void {
  if (typeof patch.pathname === 'string' && patch.pathname) {
    runtimeContext.pathname = patch.pathname;
  }
  if (typeof patch.appState === 'string' && patch.appState) {
    runtimeContext.appState = patch.appState;
  }
  runtimeContext.updatedAt = new Date().toISOString();
}

export async function refreshNasBridgeSnapshot(): Promise<NasSnapshotCache> {
  try {
    const [cfg, fotoSid, downloadSid] = await Promise.all([
      loadNasConfig(),
      getStoredSid('Foto'),
      getStoredSid('DownloadStation'),
    ]);
    nasSnapshotCache = {
      updatedAt: new Date().toISOString(),
      hasConfig: Boolean(cfg && (cfg.host || cfg.quickConnectId)),
      connectionMode: cfg?.connectionMode ?? null,
      scheme: cfg?.scheme ?? null,
      port: cfg?.port ?? null,
      hostMasked: cfg?.host ? maskLogIpOrHost(cfg.host) : null,
      accountMasked: cfg?.account ? maskAccountOrIdentifier(cfg.account) : null,
      hasQuickConnectId: Boolean(cfg?.quickConnectId),
      hasFotoSid: Boolean(fotoSid),
      hasDownloadSid: Boolean(downloadSid),
    };
  } catch {
    // 保留上次缓存
  }
  return nasSnapshotCache;
}

export interface PersistedDebugSnapshot {
  schemaVersion: number;
  capturedAt: string;
  provenance: ReturnType<typeof getRuntimeBuildProvenance>;
  logStats: ReturnType<typeof getLogStats>;
  registeredActions: ReturnType<typeof appDebugRegistry.listActions>;
  snapshots: Record<string, unknown>;
}

export function buildCurrentDebugSnapshot(): PersistedDebugSnapshot {
  return {
    schemaVersion: DEBUG_BRIDGE_SCHEMA_VERSION,
    capturedAt: new Date().toISOString(),
    provenance: getRuntimeBuildProvenance(),
    logStats: getLogStats(),
    registeredActions: appDebugRegistry.listActions(),
    snapshots: appDebugRegistry.collectSnapshots(),
  };
}

export async function persistLatestDebugSnapshot(): Promise<PersistedDebugSnapshot> {
  await refreshNasBridgeSnapshot();
  flushAppLogsSync();
  const payload = buildCurrentDebugSnapshot();
  if (Platform.OS !== 'web') {
    try {
      const dir = getAppLogsDirectory();
      const file = new File(dir, DEBUG_MAILBOX_FILENAMES.snapshot);
      file.write(JSON.stringify(payload, null, 2));
    } catch {
      // 忽略缓存写入异常，避免干扰主流程
    }
  }
  void pushLiveDebugSnapshot(payload);
  return payload;
}

async function executeRegisteredAndPersist(
  action: string,
  args?: DebugActionArgs
): Promise<{
  ok: boolean;
  action: string;
  result?: unknown;
  error?: string;
  elapsedMs: number;
}> {
  const outcome = await appDebugRegistry.executeAction(action, args);
  await persistLatestDebugSnapshot();
  return outcome;
}

function registerBuiltinProvidersAndActions(): void {
  if (initialized) return;
  initialized = true;

  appDebugRegistry.registerSnapshotProvider(
    'app',
    () => ({
      pathname: runtimeContext.pathname,
      appState: runtimeContext.appState,
      contextUpdatedAt: runtimeContext.updatedAt,
      platform: Platform.OS,
      osVersion: String(Platform.Version),
      provenance: getRuntimeBuildProvenance(),
      logStats: getLogStats(),
      activeFault: getSynologyFaultState(),
      liveBridge: getLiveDebugBridgeState(),
      perfMonitorPrefs: getPerfMonitorPreferencesSync(),
    }),
    '应用运行态'
  );

  appDebugRegistry.registerSnapshotProvider(
    'nas',
    () => ({ ...nasSnapshotCache }),
    'NAS 会话摘要'
  );

  appDebugRegistry.registerSnapshotProvider(
    'storage',
    () => ({
      policy: getCachedStorageCachePolicy(),
      quickCacheUsage: getCachedQuickImageCacheUsage(),
      faceCache: getQuickPersistedFaceIndexSummary(),
    }),
    '本地存储配额'
  );

  appDebugRegistry.registerActions([
    {
      name: 'logs.mark',
      label: '打点标记',
      description: '写入一条锚点日志供 diff 对照',
      group: 'logs',
      run: (args) => {
        const label =
          typeof args?.label === 'string' && args.label.trim()
            ? args.label.trim()
            : 'manual-mark';
        const entry = logActionEvent('debug.mark', `调试锚点: ${label}`, {
          meta: {
            label,
            path: runtimeContext.pathname,
          },
        });
        flushAppLogsSync();
        return {
          markSeq: entry.seq,
          ts: entry.ts,
          iso: entry.iso,
          label,
        };
      },
    },
    {
      name: 'logs.clear',
      label: '清空日志',
      description: '清空内存环形缓冲与本地 logs-*.jsonl',
      group: 'logs',
      dangerous: true,
      run: async () => {
        await clearAllAppLogs();
        return { cleared: true };
      },
    },
    {
      name: 'diag.snapshot',
      label: '刷新状态快照',
      description: `立即采集全部页面快照并落盘 ${DEBUG_MAILBOX_FILENAMES.snapshot}`,
      group: 'logs',
      run: async () => {
        await measureQuickImageCacheUsageAsync({ force: true });
        const snap = await persistLatestDebugSnapshot();
        return snap;
      },
    },
    {
      name: 'perf.set',
      label: '更新性能监控开关',
      description: '按需开关 FPS / 传感器 / 定时遥测轮询',
      group: 'logs',
      run: async (args) => {
        const next = await updatePerfMonitorPreferences({
          ...(typeof args?.liveFpsEnabled === 'boolean'
            ? { liveFpsEnabled: args.liveFpsEnabled }
            : {}),
          ...(typeof args?.liveSensorsEnabled === 'boolean'
            ? { liveSensorsEnabled: args.liveSensorsEnabled }
            : {}),
          ...(typeof args?.telemetryPollingEnabled === 'boolean'
            ? { telemetryPollingEnabled: args.telemetryPollingEnabled }
            : {}),
        });
        logActionEvent('debug.perf.set', '调试台更新性能监控开关', {
          meta: { ...next },
        });
        return next;
      },
    },
    {
      name: 'cache.clear_nas_images',
      label: '清 NAS 图片缓存',
      description: '清理 Expo Image 内存与磁盘图片缓存',
      group: 'cache',
      run: async () => {
        await clearLocalNasImageCaches();
        invalidateQuickImageCacheUsage();
        await measureQuickImageCacheUsageAsync({ force: true });
        logActionEvent('debug.cache.clear_nas_images', '调试台清理 NAS 本地图片缓存');
        return { cleared: true };
      },
    },
    {
      name: 'cache.clear_foto_api_info',
      label: '清 Foto API 缓存',
      description: '重置 Synology Photos API 端点发现缓存',
      group: 'cache',
      run: () => {
        clearFotoApiInfoCache();
        logActionEvent('debug.cache.clear_foto_api_info', '调试台重置 Foto API info 缓存');
        return { cleared: true };
      },
    },
    {
      name: 'storage.clear_face_cache',
      label: '清空验脸特征索引',
      description: '清空端侧验脸持久化索引与内存缓存队列',
      group: 'cache',
      run: async () => executeStorageCleanup({ tier: 'face_cache_only' }),
    },
    {
      name: 'settings.summary',
      label: '读取全局设置摘要',
      description: '只读返回脱敏后的存储配额、NAS 会话、相册与浮窗设置摘要',
      group: 'storage',
      run: async () => {
        const [nasStatus, cullUi, overlayPrefs, toolPrefs] = await Promise.all([
          inspectNasSharedCredentialStatus(),
          loadGlobalPhotoCullUiPrefs(),
          loadOverlayPrefs(),
          loadToolHubPreferences(),
        ]);
        const nasSummary = buildMaskedNasStatusSummary({
          connectionMode: nasStatus.config.connectionMode ?? 'direct',
          scheme: nasStatus.config.scheme,
          hasHost: Boolean(nasStatus.config.host.trim()),
          hasQuickConnectId: Boolean(nasStatus.config.quickConnectId.trim()),
          account: nasStatus.config.account,
          resolvedRoute: nasStatus.config.resolvedRoute,
          hasSavedPassword: nasStatus.hasSavedPassword,
          fotoLoggedIn: nasStatus.fotoLoggedIn,
          downloadStationLoggedIn: nasStatus.downloadStationLoggedIn,
          deviceTrusted: nasStatus.deviceTrusted,
          pinnedCertCount: nasStatus.pinnedCertCount,
        });
        const debugPillPrefs = getFloatingDebugPreferencesSync();
        const perfMonitorPrefs = getPerfMonitorPreferencesSync();
        return {
          storagePolicy: getCachedStorageCachePolicy(),
          nasSummary,
          photoCullUiPrefs: {
            gestureMode: cullUi.prefs.gestureMode,
            sortOrder: cullUi.prefs.sortOrder,
            nasSpace: cullUi.prefs.nasSpace ?? 'shared',
            autoSyncNasRatings: cullUi.prefs.autoSyncNasRatings ?? true,
            pinnedExifHud: cullUi.pinnedExifHud,
          },
          overlayPrefs,
          debugPillPrefs,
          perfMonitorPrefs,
          toolHubCounts: {
            pinnedCount: toolPrefs.pinnedIds.length,
            recentCount: toolPrefs.recentIds.length,
          },
        };
      },
    },
    {
      name: 'storage.inspect',
      label: '本地存储全量扫描',
      description: '扫描沙盒目录、AsyncStorage、Keychain 与一致性问题',
      group: 'storage',
      run: async () => {
        const snapshot = await inspectLocalStorageSnapshot();
        logActionEvent('debug.storage.inspect', '调试台执行本地存储全量扫描', {
          meta: {
            totalAppSandboxBytes: snapshot.totalAppSandboxBytes,
            totalImageCacheBytes: snapshot.totalImageCacheBytes,
            findingsCount: snapshot.findings.length,
          },
        });
        return snapshot;
      },
    },
    {
      name: 'storage.enforce_quota',
      label: '执行图片缓存配额裁剪',
      description: '清理孤立临时文件、重复图缓存并按 LRU 裁剪至配额目标',
      group: 'storage',
      run: async () => {
        const result = await enforceImageCacheQuotaAsync();
        logActionEvent('debug.storage.enforce_quota', '调试台执行图片缓存配额裁剪', {
          meta: {
            deletedCount: result.deletedCount,
            remainingBytes: result.remainingBytes,
          },
        });
        return result;
      },
    },
    {
      name: 'storage.clean_l1',
      label: '执行 L1 安全缓存清理',
      description: '清理全部图片磁盘/内存缓存与临时导出目录（保留草稿与日志）',
      group: 'storage',
      run: async () => {
        const receipt = await executeStorageCleanup({ tier: 'L1' });
        logActionEvent('debug.storage.clean_l1', '调试台执行 L1 安全缓存清理', {
          meta: {
            freedBytes: receipt.freedBytes,
            deletedFilesCount: receipt.deletedFilesCount,
          },
        });
        return receipt;
      },
    },
    {
      name: 'storage.clean_l2',
      label: '执行 L2 缓存+日志清理',
      description: '清理 L1 缓存并清空本地运行诊断日志与快照',
      group: 'storage',
      dangerous: true,
      run: async () => {
        const receipt = await executeStorageCleanup({ tier: 'L2' });
        logActionEvent('debug.storage.clean_l2', '调试台执行 L2 缓存与日志清理', {
          meta: {
            freedBytes: receipt.freedBytes,
            deletedFilesCount: receipt.deletedFilesCount,
          },
        });
        return receipt;
      },
    },
    {
      name: 'fault.inject_119',
      label: '单次注入 NAS 119',
      description: '下一次非 Auth 的 Synology 请求返回 119 会话过期并自动清除',
      group: 'fault',
      run: (args) => {
        const cfg = setSynologyFaultState({
          errorCode: 119,
          apiMatch: typeof args?.apiMatch === 'string' ? args.apiMatch : null,
          remainingCount: 1,
        });
        logActionEvent('debug.fault.set', '已开启单次 Synology 119 故障注入', {
          level: 'warn',
          meta: { errorCode: cfg.errorCode, apiMatch: cfg.apiMatch },
        });
        return cfg;
      },
    },
    {
      name: 'fault.inject_120',
      label: '单次注入 NAS 120',
      description: '下一次非 Auth 的 Synology 请求返回 120 参数错误并自动清除',
      group: 'fault',
      run: (args) => {
        const cfg = setSynologyFaultState({
          errorCode: 120,
          apiMatch: typeof args?.apiMatch === 'string' ? args.apiMatch : null,
          remainingCount: 1,
        });
        logActionEvent('debug.fault.set', '已开启单次 Synology 120 故障注入', {
          level: 'warn',
          meta: { errorCode: cfg.errorCode, apiMatch: cfg.apiMatch },
        });
        return cfg;
      },
    },
    {
      name: 'fault.set_latency_1500',
      label: '单次注入 1500ms 延迟',
      description: '下一次 Synology 请求延迟 1500ms 后再执行',
      group: 'fault',
      run: (args) => {
        const cfg = setSynologyFaultState({
          latencyMs: 1_500,
          apiMatch: typeof args?.apiMatch === 'string' ? args.apiMatch : null,
          remainingCount: 1,
        });
        logActionEvent('debug.fault.set', '已开启单次 Synology 1500ms 延迟注入', {
          level: 'warn',
          meta: { latencyMs: cfg.latencyMs, apiMatch: cfg.apiMatch },
        });
        return cfg;
      },
    },
    {
      name: 'fault.reset',
      label: '清除故障注入',
      description: '清除所有待触发的 Synology 故障注入规则',
      group: 'fault',
      run: () => {
        resetSynologyFaultState();
        logActionEvent('debug.fault.reset', '已清除 Synology 故障注入');
        return { cleared: true };
      },
    },
    {
      name: 'bridge.connect',
      label: '连接 Live Bridge',
      description: '连接电脑端 aptool diag tail --live HTTP 服务',
      group: 'bridge',
      run: async (args) => {
        const serverUrl = typeof args?.serverUrl === 'string' ? args.serverUrl : '';
        const token = typeof args?.token === 'string' ? args.token : undefined;
        const recentEntries = await readPersistedAndMemoryLogs();
        const state = await connectLiveDebugServer(serverUrl, {
          token,
          getInitialPayload: () => ({
            snapshot: buildCurrentDebugSnapshot(),
            recentEntries: recentEntries.slice(-80),
          }),
          onCommand: async (cmd) => executeRegisteredAndPersist(cmd.action, cmd.args),
        });
        return state;
      },
    },
    {
      name: 'bridge.disconnect',
      label: '断开 Live Bridge',
      description: '断开当前 L2 Live Debug Server 长轮询',
      group: 'bridge',
      run: () => {
        return disconnectLiveDebugServer('用户或命令触发断开');
      },
    },
  ]);
}

export function initDebugBridge(): void {
  registerBuiltinProvidersAndActions();
  void persistLatestDebugSnapshot();
}

function writeMailboxResult(payload: {
  id: string;
  action: string;
  ok: boolean;
  result?: unknown;
  error?: string;
  elapsedMs?: number;
}): void {
  if (Platform.OS === 'web') return;
  try {
    const dir = getAppLogsDirectory();
    const out = {
      ...payload,
      finishedAt: new Date().toISOString(),
    };
    const file = new File(dir, DEBUG_MAILBOX_FILENAMES.result);
    file.write(JSON.stringify(out, null, 2));
  } catch {
    // 忽略信箱写回异常
  }
}

function rememberControlId(id: string | undefined): boolean {
  if (!id) return true;
  if (handledControlIds.has(id)) return false;
  handledControlIds.add(id);
  if (handledControlIds.size > 100) {
    const first = handledControlIds.values().next().value;
    if (first) handledControlIds.delete(first);
  }
  return true;
}

async function consumeMailboxRequestFile(options?: {
  fallbackId?: string;
  fallbackAction?: string;
  writeMissingError?: boolean;
}): Promise<boolean> {
  if (Platform.OS === 'web') return false;
  const dir = getAppLogsDirectory();
  const reqFile = new File(dir, DEBUG_MAILBOX_FILENAMES.request);
  if (!reqFile.exists) {
    lastCorruptMailboxRaw = null;
    if (options?.writeMissingError) {
      writeMailboxResult({
        id: options.fallbackId ?? 'mailbox-missing',
        action: options.fallbackAction ?? 'unknown',
        ok: false,
        error: `${DEBUG_MAILBOX_FILENAMES.request} 不存在`,
      });
    }
    return false;
  }

  const rawReq = await reqFile.text();
  let req: {
    id?: string;
    action?: string;
    args?: DebugActionArgs;
  };
  try {
    req = JSON.parse(rawReq) as {
      id?: string;
      action?: string;
      args?: DebugActionArgs;
    };
    lastCorruptMailboxRaw = null;
  } catch (err) {
    // 若宿主机正在非原子写入，保留一次重试机会；连续两次读到相同损坏内容再清理
    if (lastCorruptMailboxRaw !== rawReq) {
      lastCorruptMailboxRaw = rawReq;
      return false;
    }
    lastCorruptMailboxRaw = null;
    try {
      reqFile.delete();
    } catch {
      // 忽略删除异常
    }
    const msg = err instanceof Error ? err.message : String(err);
    if (options?.fallbackId) {
      writeMailboxResult({
        id: options.fallbackId,
        action: options.fallbackAction ?? 'unknown',
        ok: false,
        error: `${DEBUG_MAILBOX_FILENAMES.request} 解析失败: ${msg}`,
      });
    }
    return true;
  }

  const reqId = req.id || options?.fallbackId || `cmd-${Date.now()}`;
  const actionName = req.action || options?.fallbackAction || '';

  // 先删除请求文件再执行，避免重入或误删并发写入的新指令
  try {
    reqFile.delete();
  } catch {
    // 忽略删除异常
  }

  if (req.id && req.id !== options?.fallbackId && !rememberControlId(req.id)) {
    return true;
  }

  if (!actionName) {
    writeMailboxResult({
      id: reqId,
      action: '',
      ok: false,
      error: `${DEBUG_MAILBOX_FILENAMES.request} 缺少 action 字段`,
    });
    return true;
  }

  const outcome = await executeRegisteredAndPersist(actionName, req.args);
  writeMailboxResult({
    id: reqId,
    action: actionName,
    ok: outcome.ok,
    ...(outcome.ok ? { result: outcome.result } : { error: outcome.error }),
    elapsedMs: outcome.elapsedMs,
  });
  return true;
}

export async function pollMailboxCommandOnce(): Promise<boolean> {
  if (Platform.OS === 'web' || mailboxInFlight) return false;
  mailboxInFlight = true;
  try {
    initDebugBridge();
    return await consumeMailboxRequestFile();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logErrorEvent('debug.ctl.failed', `轮询 ${DEBUG_MAILBOX_FILENAMES.request} 失败: ${msg}`);
    return false;
  } finally {
    mailboxInFlight = false;
  }
}

export function startMailboxPollingIfEligible(): void {
  if (Platform.OS === 'web') return;
  // 仅模拟器/仿真器开启前景定时轮询，避免真机产生额外磁盘/电量开销
  if (Device.isDevice !== false) return;
  if (AppState.currentState !== 'active') return;
  if (mailboxPollTimer) return;
  mailboxPollTimer = setInterval(() => {
    void pollMailboxCommandOnce();
  }, 350);
}

export function stopMailboxPolling(): void {
  if (!mailboxPollTimer) return;
  clearInterval(mailboxPollTimer);
  mailboxPollTimer = null;
}

export async function handleIncomingDebugControlUrl(rawUrl: string): Promise<boolean> {
  initDebugBridge();
  const parsed = parseDebugControlUrl(rawUrl);
  if (!parsed) return false;
  if (!rememberControlId(parsed.id)) {
    return true;
  }

  try {
    if (parsed.mailbox && Platform.OS !== 'web') {
      const handled = await consumeMailboxRequestFile({
        fallbackId: parsed.id,
        fallbackAction: parsed.action,
        writeMissingError: !parsed.action,
      });
      if (handled || !parsed.action) {
        return true;
      }
    }

    if (parsed.action) {
      const mergedArgs: DebugActionArgs = {
        ...(parsed.args ?? {}),
        ...(parsed.serverUrl ? { serverUrl: parsed.serverUrl } : {}),
        ...(parsed.token ? { token: parsed.token } : {}),
      };
      const outcome = await executeRegisteredAndPersist(parsed.action, mergedArgs);
      if (parsed.id) {
        writeMailboxResult({
          id: parsed.id,
          action: parsed.action,
          ok: outcome.ok,
          ...(outcome.ok ? { result: outcome.result } : { error: outcome.error }),
          elapsedMs: outcome.elapsedMs,
        });
      }
      return true;
    }

    if (parsed.serverUrl) {
      const outcome = await executeRegisteredAndPersist('bridge.connect', {
        serverUrl: parsed.serverUrl,
        ...(parsed.token ? { token: parsed.token } : {}),
      });
      if (parsed.id) {
        writeMailboxResult({
          id: parsed.id,
          action: 'bridge.connect',
          ok: outcome.ok,
          ...(outcome.ok ? { result: outcome.result } : { error: outcome.error }),
          elapsedMs: outcome.elapsedMs,
        });
      }
      return true;
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logErrorEvent('debug.ctl.failed', `处理 debug-ctl 指令失败: ${msg}`);
    if (parsed.id) {
      writeMailboxResult({
        id: parsed.id,
        action: parsed.action ?? 'unknown',
        ok: false,
        error: msg,
      });
    }
  }
  return true;
}
