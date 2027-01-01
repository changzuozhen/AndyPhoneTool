/**
 * NAS 多端同步运行时编排层（RN / Expo）：
 * - 管理持久化设备身份（SYNC_DEVICE_IDENTITY_KEY）；
 * - 维护内存 mtime 缓存，避免重复下载未变更的远端设备分片；
 * - pullAndMergeNasCullSync(): 拉取并合并远端分片到 AsyncStorage；
 * - pushLocalNasCullShard(): 清洗并上传本机分片到 /home/.andyphonetool/sync/devices/<deviceId>.json；
 * - 权限不足（105/402）或离线错误均优雅捕获，绝不抛出未捕获异常。
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Device from 'expo-device';
import { Platform } from 'react-native';

import { logActionEvent } from '@/lib/diagnostics/appLogger';
import {
  downloadNasJsonFile,
  ensureNasFolder,
  listNasDirectoryFiles,
  uploadNasJsonFile,
} from '@/lib/synology/fileStationClient';
import {
  loadNasConfig,
  SynologyApiError,
  SynologyTwoFactorRequiredError,
  type NasServerConfig,
} from '@/lib/synology/nasKeychain';
import {
  buildNasPendingServerKey,
  hydratePhotoCullStorage,
  resolveResumeDeckIndex,
  saveCameraPresetsV1,
  saveRecentNasScopesV1,
  saveResumeBookmarksV1,
} from './cullPersistence';
import {
  buildLocalNasDeviceSyncShard,
  mergeRemoteDeviceShards,
  NAS_SYNC_DEVICES_DIR,
  parseNasDeviceSyncShard,
  resolveAutoJumpDecision,
  sanitizeSyncDeviceId,
  SYNC_DEVICE_IDENTITY_KEY,
  type AutoJumpDecision,
  type NasDeviceSyncShard,
  type RemoteBookmarkCandidate,
  type SyncableCameraPreset,
  type SyncDeviceIdentity,
} from './nasCullSync';
import type {
  CullResumeBookmark,
  CullSessionContext,
  CullSortOrder,
  RecentNasScopeEntry,
} from './types';

interface CachedRemoteShard {
  mtime: number;
  shard: NasDeviceSyncShard;
}

const remoteShardCache = new Map<string, CachedRemoteShard>();
let cachedIdentity: SyncDeviceIdentity | null = null;

function buildDefaultDeviceLabel(): string {
  const model = typeof Device.modelName === 'string' ? Device.modelName.trim() : '';
  if (model) return model;
  if (Platform.OS === 'ios') return 'iOS Device';
  if (Platform.OS === 'android') return 'Android Device';
  return 'Web Browser';
}

function generateDeviceId(label: string): string {
  const slug = sanitizeSyncDeviceId(label.toLowerCase()).slice(0, 24) || 'dev';
  const rand = Math.random().toString(36).slice(2, 10);
  const stamp = Date.now().toString(36).slice(-4);
  return sanitizeSyncDeviceId(`${slug}-${stamp}${rand}`);
}

export async function getOrCreateSyncDeviceIdentity(): Promise<SyncDeviceIdentity> {
  if (cachedIdentity) {
    return { ...cachedIdentity };
  }
  try {
    const raw = await AsyncStorage.getItem(SYNC_DEVICE_IDENTITY_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<SyncDeviceIdentity>;
      if (typeof parsed.deviceId === 'string' && parsed.deviceId.trim()) {
        cachedIdentity = {
          deviceId: sanitizeSyncDeviceId(parsed.deviceId),
          deviceLabel:
            typeof parsed.deviceLabel === 'string' && parsed.deviceLabel.trim()
              ? parsed.deviceLabel.trim()
              : buildDefaultDeviceLabel(),
          createdAt:
            typeof parsed.createdAt === 'number' && Number.isFinite(parsed.createdAt)
              ? parsed.createdAt
              : Date.now(),
        };
        return { ...cachedIdentity };
      }
    }
  } catch {
    // 解析异常时重新生成设备身份
  }

  const deviceLabel = buildDefaultDeviceLabel();
  const created: SyncDeviceIdentity = {
    deviceId: generateDeviceId(deviceLabel),
    deviceLabel,
    createdAt: Date.now(),
  };
  cachedIdentity = created;
  try {
    await AsyncStorage.setItem(SYNC_DEVICE_IDENTITY_KEY, JSON.stringify(created));
  } catch {
    // 持久化失败仍保留内存身份以完成本次会话
  }
  return { ...created };
}

export function clearNasCullSyncMemoryCache(): void {
  remoteShardCache.clear();
}

export interface PullAndMergeNasCullSyncResult {
  ok: boolean;
  serverKey: string;
  remoteShardsCount: number;
  downloadedCount: number;
  previousLocalBookmarksByScope: Record<string, CullResumeBookmark>;
  bookmarks: Record<string, CullResumeBookmark>;
  cameraPresets: SyncableCameraPreset[];
  recentNasScopes: RecentNasScopeEntry[];
  latestRemoteBookmarksByScope: Record<string, RemoteBookmarkCandidate>;
  latestRemoteNasSession: {
    session: CullSessionContext;
    deviceId: string;
    deviceLabel: string;
    updatedAt: number;
  } | null;
  changed: {
    bookmarks: boolean;
    cameraPresets: boolean;
    recentNasScopes: boolean;
  };
  errorCode?: number | string;
  errorMessage?: string;
}

export async function pullAndMergeNasCullSync(options?: {
  serverConfig?: NasServerConfig;
  force?: boolean;
}): Promise<PullAndMergeNasCullSyncResult> {
  const emptyResult = (
    serverKey: string,
    errorCode?: number | string,
    errorMessage?: string,
  ): PullAndMergeNasCullSyncResult => ({
    ok: false,
    serverKey,
    remoteShardsCount: 0,
    downloadedCount: 0,
    previousLocalBookmarksByScope: {},
    bookmarks: {},
    cameraPresets: [],
    recentNasScopes: [],
    latestRemoteBookmarksByScope: {},
    latestRemoteNasSession: null,
    changed: { bookmarks: false, cameraPresets: false, recentNasScopes: false },
    errorCode,
    errorMessage,
  });

  let serverKey = '';
  try {
    const cfg = options?.serverConfig ?? (await loadNasConfig());
    if (!cfg.host.trim()) {
      return emptyResult('', 'NOT_CONFIGURED', 'NAS 尚未配置');
    }
    serverKey = buildNasPendingServerKey(cfg);
    const identity = await getOrCreateSyncDeviceIdentity();
    const localFileName = `${identity.deviceId}.json`;

    const files = await listNasDirectoryFiles(NAS_SYNC_DEVICES_DIR, cfg);
    const remoteFiles = files.filter(
      (f) => f.name.endsWith('.json') && f.name !== localFileName,
    );

    const activeCacheKeys = new Set<string>();
    const remoteShards: NasDeviceSyncShard[] = [];
    let downloadedCount = 0;

    for (const file of remoteFiles) {
      const cacheKey = `${serverKey}::${file.name}`;
      activeCacheKeys.add(cacheKey);
      const cached = remoteShardCache.get(cacheKey);

      if (!options?.force && cached && cached.mtime === file.mtime) {
        remoteShards.push(cached.shard);
        continue;
      }

      const rawShard = await downloadNasJsonFile<unknown>(file.path, cfg);
      downloadedCount += 1;
      const parsed = parseNasDeviceSyncShard(rawShard);
      if (parsed) {
        remoteShardCache.set(cacheKey, { mtime: file.mtime, shard: parsed });
        remoteShards.push(parsed);
      }
    }

    // 清理该 serverKey 下已删除的远端分片缓存
    for (const key of [...remoteShardCache.keys()]) {
      if (key.startsWith(`${serverKey}::`) && !activeCacheKeys.has(key)) {
        remoteShardCache.delete(key);
      }
    }

    const hydrated = await hydratePhotoCullStorage(AsyncStorage, cfg);
    const merged = mergeRemoteDeviceShards({
      serverKey,
      localDeviceId: identity.deviceId,
      localBookmarks: hydrated.resumeBookmarks,
      localCameraPresets: hydrated.cameraPresets as SyncableCameraPreset[],
      localRecentNasScopes: hydrated.recentNasScopes,
      localLastSession: hydrated.prefs.lastSession,
      remoteShards,
    });

    const writes: Promise<void>[] = [];
    if (merged.changed.bookmarks) {
      writes.push(saveResumeBookmarksV1(AsyncStorage, merged.bookmarks));
    }
    if (merged.changed.cameraPresets) {
      writes.push(saveCameraPresetsV1(AsyncStorage, merged.cameraPresets));
    }
    if (merged.changed.recentNasScopes) {
      writes.push(saveRecentNasScopesV1(AsyncStorage, merged.recentNasScopes));
    }
    if (writes.length > 0) {
      await Promise.all(writes);
    }

    logActionEvent('nas.sync.pull', 'NAS 多端进度拉取合并完成', {
      meta: {
        remoteShardsCount: remoteShards.length,
        downloadedCount,
        changedBookmarks: merged.changed.bookmarks,
        changedPresets: merged.changed.cameraPresets,
        changedScopes: merged.changed.recentNasScopes,
      },
    });

    return {
      ok: true,
      serverKey,
      remoteShardsCount: remoteShards.length,
      downloadedCount,
      previousLocalBookmarksByScope: hydrated.resumeBookmarks,
      bookmarks: merged.bookmarks,
      cameraPresets: merged.cameraPresets,
      recentNasScopes: merged.recentNasScopes,
      latestRemoteBookmarksByScope: merged.latestRemoteBookmarksByScope,
      latestRemoteNasSession: merged.latestRemoteNasSession,
      changed: merged.changed,
    };
  } catch (err) {
    const errorCode =
      err instanceof SynologyApiError
        ? err.code
        : err instanceof SynologyTwoFactorRequiredError
          ? 403
          : 'SYNC_PULL_ERROR';
    const errorMessage = err instanceof Error ? err.message : String(err);
    logActionEvent('nas.sync.pull_fail', 'NAS 多端进度拉取跳过', {
      level: 'warn',
      meta: { errorCode },
    });
    return emptyResult(serverKey, errorCode, errorMessage);
  }
}

export interface PushLocalNasCullShardResult {
  ok: boolean;
  serverKey: string;
  fileName?: string;
  errorCode?: number | string;
  errorMessage?: string;
}

export async function pushLocalNasCullShard(options?: {
  serverConfig?: NasServerConfig;
}): Promise<PushLocalNasCullShardResult> {
  let serverKey = '';
  try {
    const cfg = options?.serverConfig ?? (await loadNasConfig());
    if (!cfg.host.trim()) {
      return { ok: false, serverKey: '', errorCode: 'NOT_CONFIGURED', errorMessage: 'NAS 尚未配置' };
    }
    serverKey = buildNasPendingServerKey(cfg);
    const [identity, hydrated] = await Promise.all([
      getOrCreateSyncDeviceIdentity(),
      hydratePhotoCullStorage(AsyncStorage, cfg),
    ]);

    const shard = buildLocalNasDeviceSyncShard({
      deviceId: identity.deviceId,
      deviceLabel: identity.deviceLabel,
      serverKey,
      bookmarks: hydrated.resumeBookmarks,
      cameraPresets: hydrated.cameraPresets as SyncableCameraPreset[],
      recentNasScopes: hydrated.recentNasScopes,
      lastNasSession: hydrated.prefs.lastSession,
    });

    const fileName = `${identity.deviceId}.json`;
    try {
      await uploadNasJsonFile(NAS_SYNC_DEVICES_DIR, fileName, shard, cfg);
    } catch (uploadErr) {
      if (uploadErr instanceof SynologyApiError && uploadErr.code === 408) {
        await ensureNasFolder(NAS_SYNC_DEVICES_DIR, cfg);
        await uploadNasJsonFile(NAS_SYNC_DEVICES_DIR, fileName, shard, cfg);
      } else {
        throw uploadErr;
      }
    }

    logActionEvent('nas.sync.push', 'NAS 本机进度分片已同步', {
      meta: {
        fileName,
        bookmarkCount: shard.bookmarks.length,
        presetCount: shard.cameraPresets.length,
        recentScopeCount: shard.recentNasScopes.length,
      },
    });

    return { ok: true, serverKey, fileName };
  } catch (err) {
    const errorCode =
      err instanceof SynologyApiError
        ? err.code
        : err instanceof SynologyTwoFactorRequiredError
          ? 403
          : 'SYNC_PUSH_ERROR';
    const errorMessage = err instanceof Error ? err.message : String(err);
    logActionEvent('nas.sync.push_fail', 'NAS 本机进度分片上传跳过', {
      level: 'warn',
      meta: { errorCode },
    });
    return { ok: false, serverKey, errorCode, errorMessage };
  }
}

export function resolveAutoJumpDecisionWithPersistence(params: {
  scopeKey: string;
  assets: readonly { id: string; createdAt: number }[];
  localBookmark?: CullResumeBookmark | null;
  remoteCandidate?: RemoteBookmarkCandidate | null;
  currentLocalIndex: number;
  sortOrder?: CullSortOrder;
}): AutoJumpDecision {
  return resolveAutoJumpDecision({
    ...params,
    resolveDeckIndex: resolveResumeDeckIndex,
  });
}
