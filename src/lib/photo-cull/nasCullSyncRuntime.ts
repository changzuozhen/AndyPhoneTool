/**
 * NAS 多端标记状态与全局/工具配置同步运行时编排层（RN / Expo）：
 * - 管理持久化设备身份（SYNC_DEVICE_IDENTITY_KEY）与本机屏幕形态槽位（phone / tablet）；
 * - 维护内存 mtime 缓存与签名短路：远端分片 mtime 未变时零下载、零冗余落盘；
 * - pullAndMergeNasCullSync(): 增量拉取并合并远端书签（含 0★ sessionSkippedIds union）、
 *   相机预设（含 deletedAt 墓碑）、待上云星标草稿（脱敏 itemIds/rating + clearedAt 墓碑）
 *   以及带 updatedAt 版本号的全局/工具偏好（PhotoCullPrefs、capsules、toolHub.pinnedIds、
 *   netSpeedOverlay、按 phone/tablet 隔离的 DeckDisplayConfig），并通过 Pub/Sub 热应用到已挂载页面；
 * - pushLocalNasCullShard() & 自动防抖推送：本地标记或偏好修改后自动打时间戳并防抖上云，退后台立即补推；
 * - 权限不足（105/402）或离线错误均优雅捕获，绝不抛出未捕获异常。
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Device from 'expo-device';
import NetSpeedOverlay from 'net-speed-overlay';
import { Dimensions, Platform } from 'react-native';

import { logActionEvent } from '@/lib/diagnostics/appLogger';
import {
  DEFAULT_OVERLAY_PREFS,
  loadOverlayPrefs,
  saveOverlayPrefs,
} from '@/lib/netSpeedOverlay';
import {
  DECK_DISPLAY_CONFIG_KEY,
  DEFAULT_DECK_DISPLAY_CONFIG,
  type DeckDisplayConfig,
} from '@/lib/photo-cull/deckDisplayModel';
import {
  loadDeckDisplayConfig,
  patchGlobalPhotoCullPrefs,
  saveDeckDisplayConfig,
  savePhotoCullCapsules,
} from '@/lib/settings/settingsSync';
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
  subscribeLocalSyncDomainEdited,
  type SyncableLocalEditDomain,
} from '@/lib/synology/syncChangeBus';
import {
  loadToolHubPreferences,
  saveToolHubPreferences,
} from '@/lib/tools/toolPreferences';
import {
  buildNasPendingServerKey,
  CAPSULES_V1_KEY,
  DEFAULT_PHOTO_CULL_PREFS,
  hydratePhotoCullStorage,
  PREFS_V1_KEY,
  resolveResumeDeckIndex,
  saveCameraPresetsV1,
  saveCameraPresetTombstonesV1,
  saveRecentNasScopesV1,
  saveResumeBookmarksV1,
  saveSynoPendingTombstonesV1,
  saveSynoPendingV2,
  type SynoPendingTombstoneEntry,
} from './cullPersistence';
import {
  buildLocalNasDeviceSyncShard,
  buildSyncablePendingNasRatings,
  mergeRemoteDeviceShards,
  NAS_SYNC_DEVICES_DIR,
  parseNasDeviceSyncShard,
  resolveAutoJumpDecision,
  sanitizePreferencesBundleForSync,
  sanitizeSyncDeviceId,
  SYNC_DEVICE_IDENTITY_KEY,
  SYNC_PREFS_META_V1_KEY,
  type AutoJumpDecision,
  type NasDeviceSyncShard,
  type RemoteBookmarkCandidate,
  type SyncableCameraPreset,
  type SyncableDeckDisplaySlots,
  type SyncableNasPendingRating,
  type SyncableOverlayPrefs,
  type SyncablePhotoCullCorePrefs,
  type SyncablePreferencesBundle,
  type SyncDeckFormFactorSlot,
  type SyncDeviceIdentity,
} from './nasCullSync';
import type {
  CullAsset,
  CullDecision,
  CullResumeBookmark,
  CullSessionContext,
  CullSortOrder,
  PendingMutation,
  PhotoCullPrefs,
  RecentNasScopeEntry,
  SynologyPhotosSpace,
} from './types';

interface CachedRemoteShard {
  mtime: number;
  shard: NasDeviceSyncShard;
}

interface StoredSyncPrefsMetaV1 {
  v: 1;
  photoCullPrefsUpdatedAt: number;
  capsulesUpdatedAt: number;
  toolHubPinnedIdsUpdatedAt: number;
  netSpeedOverlayUpdatedAt: number;
  deckDisplayByFormFactor: SyncableDeckDisplaySlots;
}

const remoteShardCache = new Map<string, CachedRemoteShard>();
let cachedIdentity: SyncDeviceIdentity | null = null;
let cachedFormFactorSlot: SyncDeckFormFactorSlot | null = null;
let cachedPrefsMeta: StoredSyncPrefsMetaV1 | null = null;

let activePullPromise: Promise<PullAndMergeNasCullSyncResult> | null = null;
let lastAutoPullCheckAt = 0;
let lastAppliedRemoteSignature = '';
let lastAppliedAtLocalEditSeq = -1;
let localEditSeq = 0;

let globalRuntimeInitialized = false;
let dirtyLocalPushPending = false;
let scheduledPushTimer: ReturnType<typeof setTimeout> | null = null;
let activePushPromise: Promise<PushLocalNasCullShardResult> | null = null;

const pullResultListeners = new Set<(result: PullAndMergeNasCullSyncResult) => void>();

export function subscribeNasCullSyncPulled(
  listener: (result: PullAndMergeNasCullSyncResult) => void,
): () => void {
  pullResultListeners.add(listener);
  return () => {
    pullResultListeners.delete(listener);
  };
}

function notifyPullResultListeners(result: PullAndMergeNasCullSyncResult): void {
  for (const listener of pullResultListeners) {
    try {
      listener(result);
    } catch {
      // 单个订阅者异常不阻断其他订阅者
    }
  }
}

function buildDefaultDeviceLabel(): string {
  const model = typeof Device.modelName === 'string' ? Device.modelName.trim() : '';
  if (model) return model;
  if (Platform.OS === 'ios') {
    return (Platform as { isPad?: boolean }).isPad ? 'iPad' : 'iOS Device';
  }
  if (Platform.OS === 'android') return 'Android Device';
  return 'Web Browser';
}

function generateDeviceId(label: string): string {
  const slug = sanitizeSyncDeviceId(label.toLowerCase()).slice(0, 24) || 'dev';
  const rand = Math.random().toString(36).slice(2, 10);
  const stamp = Date.now().toString(36).slice(-4);
  return sanitizeSyncDeviceId(`${slug}-${stamp}${rand}`);
}

export async function resolveCurrentDeviceDeckFormFactorSlot(): Promise<SyncDeckFormFactorSlot> {
  if (cachedFormFactorSlot) return cachedFormFactorSlot;
  if (Platform.OS === 'ios' && (Platform as { isPad?: boolean }).isPad) {
    cachedFormFactorSlot = 'tablet';
    return 'tablet';
  }
  let resolvedType: Device.DeviceType | null | undefined = Device.deviceType;
  if (Platform.OS !== 'web') {
    try {
      resolvedType = await Device.getDeviceTypeAsync();
    } catch {
      resolvedType = Device.deviceType;
    }
  }
  if (
    resolvedType === Device.DeviceType.TABLET ||
    resolvedType === Device.DeviceType.DESKTOP
  ) {
    cachedFormFactorSlot = 'tablet';
    return 'tablet';
  }
  if (resolvedType === Device.DeviceType.PHONE) {
    cachedFormFactorSlot = 'phone';
    return 'phone';
  }
  const win = Dimensions.get('window');
  const shortest = Math.min(win.width || 0, win.height || 0);
  cachedFormFactorSlot = shortest >= 600 ? 'tablet' : 'phone';
  return cachedFormFactorSlot;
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

function createEmptySyncPrefsMeta(): StoredSyncPrefsMetaV1 {
  return {
    v: 1,
    photoCullPrefsUpdatedAt: 0,
    capsulesUpdatedAt: 0,
    toolHubPinnedIdsUpdatedAt: 0,
    netSpeedOverlayUpdatedAt: 0,
    deckDisplayByFormFactor: {},
  };
}

async function loadStoredSyncPrefsMeta(): Promise<StoredSyncPrefsMetaV1> {
  if (cachedPrefsMeta) {
    return cachedPrefsMeta;
  }
  try {
    const raw = await AsyncStorage.getItem(SYNC_PREFS_META_V1_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<StoredSyncPrefsMetaV1>;
      if (parsed && typeof parsed === 'object' && parsed.v === 1) {
        const sanitizedBundle = sanitizePreferencesBundleForSync({
          deckDisplayByFormFactor: parsed.deckDisplayByFormFactor,
        });
        cachedPrefsMeta = {
          v: 1,
          photoCullPrefsUpdatedAt:
            typeof parsed.photoCullPrefsUpdatedAt === 'number' &&
            Number.isFinite(parsed.photoCullPrefsUpdatedAt) &&
            parsed.photoCullPrefsUpdatedAt >= 0
              ? Math.floor(parsed.photoCullPrefsUpdatedAt)
              : 0,
          capsulesUpdatedAt:
            typeof parsed.capsulesUpdatedAt === 'number' &&
            Number.isFinite(parsed.capsulesUpdatedAt) &&
            parsed.capsulesUpdatedAt >= 0
              ? Math.floor(parsed.capsulesUpdatedAt)
              : 0,
          toolHubPinnedIdsUpdatedAt:
            typeof parsed.toolHubPinnedIdsUpdatedAt === 'number' &&
            Number.isFinite(parsed.toolHubPinnedIdsUpdatedAt) &&
            parsed.toolHubPinnedIdsUpdatedAt >= 0
              ? Math.floor(parsed.toolHubPinnedIdsUpdatedAt)
              : 0,
          netSpeedOverlayUpdatedAt:
            typeof parsed.netSpeedOverlayUpdatedAt === 'number' &&
            Number.isFinite(parsed.netSpeedOverlayUpdatedAt) &&
            parsed.netSpeedOverlayUpdatedAt >= 0
              ? Math.floor(parsed.netSpeedOverlayUpdatedAt)
              : 0,
          deckDisplayByFormFactor: sanitizedBundle?.deckDisplayByFormFactor ?? {},
        };
        return cachedPrefsMeta;
      }
    }
  } catch {
    // 元数据损坏时回退至零基线
  }
  cachedPrefsMeta = createEmptySyncPrefsMeta();
  return cachedPrefsMeta;
}

async function saveStoredSyncPrefsMeta(meta: StoredSyncPrefsMetaV1): Promise<void> {
  cachedPrefsMeta = meta;
  try {
    await AsyncStorage.setItem(SYNC_PREFS_META_V1_KEY, JSON.stringify(meta));
  } catch {
    // 忽略元数据写入异常，保留内存态
  }
}

function toCoreCullPrefs(prefs: PhotoCullPrefs): SyncablePhotoCullCorePrefs {
  return {
    gestureMode: prefs.gestureMode === 'phoom_up' ? 'phoom_up' : 'four_way',
    sortOrder: prefs.sortOrder === 'oldest' ? 'oldest' : 'newest',
    activePresetId: prefs.activePresetId ?? null,
    nasSpace: prefs.nasSpace === 'personal' ? 'personal' : 'shared',
    autoSyncNasRatings:
      typeof prefs.autoSyncNasRatings === 'boolean' ? prefs.autoSyncNasRatings : true,
  };
}

function toSyncableOverlayPrefs(raw: {
  style: string;
  unitMode: string;
  intervalMs: number;
  idleFade: boolean;
  edgeSnap: boolean;
  mixAudio: boolean;
}): SyncableOverlayPrefs {
  return {
    style:
      raw.style === 'minimal' || raw.style === 'compact' || raw.style === 'sparkline'
        ? raw.style
        : 'sparkline',
    unitMode: raw.unitMode === 'bit' ? 'bit' : 'byte',
    intervalMs:
      raw.intervalMs === 500 || raw.intervalMs === 1000 || raw.intervalMs === 2000
        ? raw.intervalMs
        : 1000,
    idleFade: Boolean(raw.idleFade),
    edgeSnap: Boolean(raw.edgeSnap),
    mixAudio: Boolean(raw.mixAudio),
  };
}

/**
 * 构建本机版本化偏好包：
 * - 若用户已在本机修改过但尚无时间戳（历史存量非默认配置），自动赋予基线 updatedAt = 1，
 *   既不会被全新空白设备（updatedAt = 0，不进分片）覆盖，也不会压过另一台有真实时间戳（Date.now()）的最新配置。
 */
async function collectLocalPreferencesBundle(params: {
  slot: SyncDeckFormFactorSlot;
  hydratedPrefs: PhotoCullPrefs;
  hydratedCapsules: NasDeviceSyncShard['preferences'] extends infer _T
    ? NonNullable<Awaited<ReturnType<typeof hydratePhotoCullStorage>>['capsules']> | null
    : never;
}): Promise<{
  bundle: SyncablePreferencesBundle;
  toolHubRecentIds: string[];
  localDeckDisplay: DeckDisplayConfig;
  meta: StoredSyncPrefsMetaV1;
}> {
  const [meta, toolPrefs, overlayPrefs, localDeckDisplay, rawPrefsStr, rawCapsulesStr, rawDeckStr] =
    await Promise.all([
      loadStoredSyncPrefsMeta(),
      loadToolHubPreferences(),
      loadOverlayPrefs(),
      loadDeckDisplayConfig(),
      AsyncStorage.getItem(PREFS_V1_KEY).catch(() => null),
      AsyncStorage.getItem(CAPSULES_V1_KEY).catch(() => null),
      AsyncStorage.getItem(DECK_DISPLAY_CONFIG_KEY).catch(() => null),
    ]);

  const coreCull = toCoreCullPrefs(params.hydratedPrefs);
  const defaultCoreCull = toCoreCullPrefs(DEFAULT_PHOTO_CULL_PREFS);
  let cullTs = meta.photoCullPrefsUpdatedAt;
  if (cullTs === 0 && rawPrefsStr !== null && JSON.stringify(coreCull) !== JSON.stringify(defaultCoreCull)) {
    cullTs = 1;
  }

  let capsulesTs = meta.capsulesUpdatedAt;
  if (capsulesTs === 0 && rawCapsulesStr !== null && params.hydratedCapsules !== null) {
    capsulesTs = 1;
  }

  let pinnedTs = meta.toolHubPinnedIdsUpdatedAt;
  if (pinnedTs === 0 && toolPrefs.pinnedIds.length > 0) {
    pinnedTs = 1;
  }

  const syncOverlay = toSyncableOverlayPrefs(overlayPrefs);
  const defaultOverlay = toSyncableOverlayPrefs(DEFAULT_OVERLAY_PREFS);
  let overlayTs = meta.netSpeedOverlayUpdatedAt;
  if (overlayTs === 0 && JSON.stringify(syncOverlay) !== JSON.stringify(defaultOverlay)) {
    overlayTs = 1;
  }

  const nextDeckSlots: SyncableDeckDisplaySlots = {
    ...meta.deckDisplayByFormFactor,
  };
  const currentSlotBox = nextDeckSlots[params.slot];
  if (currentSlotBox && currentSlotBox.updatedAt > 0) {
    nextDeckSlots[params.slot] = {
      value: localDeckDisplay,
      updatedAt: currentSlotBox.updatedAt,
    };
  } else if (
    rawDeckStr !== null &&
    JSON.stringify(localDeckDisplay) !== JSON.stringify(DEFAULT_DECK_DISPLAY_CONFIG)
  ) {
    nextDeckSlots[params.slot] = {
      value: localDeckDisplay,
      updatedAt: 1,
    };
  }

  const bundle: SyncablePreferencesBundle = {
    ...(cullTs > 0 ? { photoCullPrefs: { value: coreCull, updatedAt: cullTs } } : {}),
    ...(capsulesTs > 0 && params.hydratedCapsules !== null
      ? { capsules: { value: params.hydratedCapsules, updatedAt: capsulesTs } }
      : {}),
    ...(pinnedTs > 0
      ? { toolHubPinnedIds: { value: toolPrefs.pinnedIds, updatedAt: pinnedTs } }
      : {}),
    ...(overlayTs > 0
      ? { netSpeedOverlay: { value: syncOverlay, updatedAt: overlayTs } }
      : {}),
    ...(nextDeckSlots.phone || nextDeckSlots.tablet
      ? { deckDisplayByFormFactor: nextDeckSlots }
      : {}),
  };

  return {
    bundle,
    toolHubRecentIds: toolPrefs.recentIds,
    localDeckDisplay,
    meta,
  };
}

function buildPendingMutationFromSyncRating(
  draft: SyncableNasPendingRating,
  existingPending?: PendingMutation,
): PendingMutation {
  const existingAsset = existingPending?.asset;
  const ownerPatch =
    typeof draft.ownerUserId === 'number' && draft.ownerUserId > 0
      ? { ownerUserId: draft.ownerUserId }
      : {};
  const asset: CullAsset =
    existingAsset && existingAsset.id === draft.assetId
      ? {
          ...existingAsset,
          ...(existingAsset.ownerUserId === undefined ? ownerPatch : {}),
          synologyItemIds:
            existingAsset.synologyItemIds && existingAsset.synologyItemIds.length > 0
              ? existingAsset.synologyItemIds
              : [...draft.itemIds],
        }
      : {
          id: draft.assetId,
          source: 'synology',
          mediaType: 'photo',
          filename: draft.itemIds[0] ? `NAS #${draft.itemIds[0]}` : draft.assetId,
          uri: '',
          width: 0,
          height: 0,
          createdAt: draft.updatedAt,
          fileSize: 0,
          synologyItemIds: [...draft.itemIds],
          rating: 0,
          ...ownerPatch,
        };

  return {
    assetId: draft.assetId,
    asset,
    decision: draft.decision,
    starRating: draft.rating,
    createdAt: draft.updatedAt,
  };
}

export async function recordLocalSynoPendingTombstones(params: {
  serverKey: string;
  entries: readonly {
    assetId: string;
    space?: SynologyPhotosSpace;
    itemIds?: readonly number[];
    decision?: CullDecision;
    rating?: number;
    updatedAt: number;
    clearedAt?: number;
  }[];
}): Promise<void> {
  if (!params.serverKey || params.entries.length === 0) return;
  try {
    const hydrated = await hydratePhotoCullStorage(AsyncStorage);
    const byServer = { ...(hydrated.synoPendingTombstonesByServer ?? {}) };
    const serverMap: Record<string, SynoPendingTombstoneEntry> = {
      ...(byServer[params.serverKey] ?? {}),
    };
    const now = Date.now();
    for (const item of params.entries) {
      if (!item.assetId.startsWith('syno:')) continue;
      const clearedAt = Math.max(item.clearedAt ?? now, item.updatedAt, 1);
      const prev = serverMap[item.assetId];
      if (prev && prev.clearedAt > clearedAt) continue;
      serverMap[item.assetId] = {
        assetId: item.assetId,
        space:
          item.space ??
          (item.assetId.startsWith('syno:personal:') ? 'personal' : 'shared'),
        itemIds: item.itemIds ? [...item.itemIds] : prev?.itemIds ?? [],
        decision: item.decision ?? prev?.decision ?? 'skip',
        rating: item.rating ?? prev?.rating ?? 0,
        updatedAt: item.updatedAt,
        clearedAt,
      };
    }
    byServer[params.serverKey] = serverMap;
    await saveSynoPendingTombstonesV1(AsyncStorage, byServer);
    localEditSeq += 1;
    scheduleGlobalNasSyncPush(2_200);
  } catch {
    // 墓碑记录失败不阻塞审片交互
  }
}

export function clearNasCullSyncMemoryCache(): void {
  remoteShardCache.clear();
  lastAppliedRemoteSignature = '';
  lastAppliedAtLocalEditSeq = -1;
}

export interface PullAndMergeNasCullSyncResult {
  ok: boolean;
  serverKey: string;
  formFactorSlot: SyncDeckFormFactorSlot;
  remoteShardsCount: number;
  downloadedCount: number;
  previousLocalBookmarksByScope: Record<string, CullResumeBookmark>;
  bookmarks: Record<string, CullResumeBookmark>;
  cameraPresets: SyncableCameraPreset[];
  cameraPresetTombstones: SyncableCameraPreset[];
  recentNasScopes: RecentNasScopeEntry[];
  pendingNasRatings: Record<string, SyncableNasPendingRating>;
  pendingNasRatingTombstones: Record<string, SyncableNasPendingRating>;
  preferences: SyncablePreferencesBundle;
  latestRemoteBookmarksByScope: Record<string, RemoteBookmarkCandidate>;
  latestRemoteNasSession: {
    session: CullSessionContext;
    deviceId: string;
    deviceLabel: string;
    updatedAt: number;
  } | null;
  changed: MergeRemoteDeviceShardsResultChanged;
  errorCode?: number | string;
  errorMessage?: string;
}

type MergeRemoteDeviceShardsResultChanged = ReturnType<typeof mergeRemoteDeviceShards>['changed'];

const ALL_FALSE_CHANGED: MergeRemoteDeviceShardsResultChanged = {
  bookmarks: false,
  cameraPresets: false,
  cameraPresetTombstones: false,
  recentNasScopes: false,
  pendingNasRatings: false,
  pendingNasRatingTombstones: false,
  photoCullPrefs: false,
  capsules: false,
  toolHubPinnedIds: false,
  netSpeedOverlay: false,
  deckDisplayForLocalSlot: false,
  deckDisplaySlotsMeta: false,
};

export async function pullAndMergeNasCullSync(options?: {
  serverConfig?: NasServerConfig;
  force?: boolean;
}): Promise<PullAndMergeNasCullSyncResult> {
  if (activePullPromise && !options?.force) {
    return activePullPromise;
  }

  const runPull = async (): Promise<PullAndMergeNasCullSyncResult> => {
    const slot = await resolveCurrentDeviceDeckFormFactorSlot();
    const emptyResult = (
      serverKey: string,
      errorCode?: number | string,
      errorMessage?: string,
    ): PullAndMergeNasCullSyncResult => ({
      ok: false,
      serverKey,
      formFactorSlot: slot,
      remoteShardsCount: 0,
      downloadedCount: 0,
      previousLocalBookmarksByScope: {},
      bookmarks: {},
      cameraPresets: [],
      cameraPresetTombstones: [],
      recentNasScopes: [],
      pendingNasRatings: {},
      pendingNasRatingTombstones: {},
      preferences: {},
      latestRemoteBookmarksByScope: {},
      latestRemoteNasSession: null,
      changed: { ...ALL_FALSE_CHANGED },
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
      const remoteFiles = files
        .filter((f) => f.name.endsWith('.json') && f.name !== localFileName)
        .sort((a, b) => a.name.localeCompare(b.name));

      const remoteSignature = `${serverKey}|${remoteFiles
        .map((f) => `${f.name}:${f.mtime}`)
        .join(',')}`;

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

      // 快速短路：远端分片 mtime 集合完全未变且本机无新编辑时，零落盘直接返回
      if (
        !options?.force &&
        downloadedCount === 0 &&
        remoteSignature === lastAppliedRemoteSignature &&
        lastAppliedAtLocalEditSeq === localEditSeq
      ) {
        return {
          ok: true,
          serverKey,
          formFactorSlot: slot,
          remoteShardsCount: remoteShards.length,
          downloadedCount: 0,
          previousLocalBookmarksByScope: {},
          bookmarks: {},
          cameraPresets: [],
          cameraPresetTombstones: [],
          recentNasScopes: [],
          pendingNasRatings: {},
          pendingNasRatingTombstones: {},
          preferences: {},
          latestRemoteBookmarksByScope: {},
          latestRemoteNasSession: null,
          changed: { ...ALL_FALSE_CHANGED },
        };
      }

      const hydrated = await hydratePhotoCullStorage(AsyncStorage, cfg);
      const localPendingMap = hydrated.synoPendingByServer[serverKey] ?? {};
      const localPendingTombstones =
        hydrated.synoPendingTombstonesByServer?.[serverKey] ?? {};
      const localPendingNasRatings = buildSyncablePendingNasRatings(
        localPendingMap,
        localPendingTombstones,
      );
      const localPrefsCollected = await collectLocalPreferencesBundle({
        slot,
        hydratedPrefs: hydrated.prefs,
        hydratedCapsules: hydrated.capsules,
      });

      const merged = mergeRemoteDeviceShards({
        serverKey,
        localDeviceId: identity.deviceId,
        localFormFactorSlot: slot,
        localBookmarks: hydrated.resumeBookmarks,
        localCameraPresets: [
          ...(hydrated.cameraPresets as SyncableCameraPreset[]),
          ...((hydrated.cameraPresetTombstones ?? []) as SyncableCameraPreset[]),
        ],
        localRecentNasScopes: hydrated.recentNasScopes,
        localLastSession: hydrated.prefs.lastSession,
        localPendingNasRatings,
        localPreferences: localPrefsCollected.bundle,
        remoteShards,
      });

      const writes: Promise<unknown>[] = [];
      if (merged.changed.bookmarks) {
        writes.push(saveResumeBookmarksV1(AsyncStorage, merged.bookmarks));
      }
      if (merged.changed.cameraPresets) {
        writes.push(saveCameraPresetsV1(AsyncStorage, merged.cameraPresets));
      }
      if (merged.changed.cameraPresetTombstones) {
        writes.push(
          saveCameraPresetTombstonesV1(AsyncStorage, merged.cameraPresetTombstones),
        );
      }
      if (merged.changed.recentNasScopes) {
        writes.push(saveRecentNasScopesV1(AsyncStorage, merged.recentNasScopes));
      }

      if (merged.changed.pendingNasRatings || merged.changed.pendingNasRatingTombstones) {
        const nextSynoPendingByServer = { ...hydrated.synoPendingByServer };
        const nextServerPending: Record<string, PendingMutation> = {};
        for (const [assetId, draft] of Object.entries(merged.pendingNasRatings)) {
          nextServerPending[assetId] = buildPendingMutationFromSyncRating(
            draft,
            localPendingMap[assetId],
          );
        }
        if (Object.keys(nextServerPending).length > 0) {
          nextSynoPendingByServer[serverKey] = nextServerPending;
        } else {
          delete nextSynoPendingByServer[serverKey];
        }
        writes.push(saveSynoPendingV2(AsyncStorage, nextSynoPendingByServer));

        const nextTombstonesByServer = {
          ...(hydrated.synoPendingTombstonesByServer ?? {}),
        };
        const nextServerTombstones: Record<string, SynoPendingTombstoneEntry> = {};
        for (const [assetId, tomb] of Object.entries(merged.pendingNasRatingTombstones)) {
          if (typeof tomb.clearedAt === 'number' && tomb.clearedAt > 0) {
            nextServerTombstones[assetId] = {
              assetId,
              space: tomb.space,
              itemIds: tomb.itemIds,
              decision: tomb.decision,
              rating: tomb.rating,
              updatedAt: tomb.updatedAt,
              clearedAt: tomb.clearedAt,
            };
          }
        }
        if (Object.keys(nextServerTombstones).length > 0) {
          nextTombstonesByServer[serverKey] = nextServerTombstones;
        } else {
          delete nextTombstonesByServer[serverKey];
        }
        writes.push(saveSynoPendingTombstonesV1(AsyncStorage, nextTombstonesByServer));
      }

      // 热应用版本化全局/工具偏好（带 fromRemoteSync: true 防止反向触发本地编辑循环 push）
      const nextMeta: StoredSyncPrefsMetaV1 = {
        ...localPrefsCollected.meta,
        ...(merged.preferences.photoCullPrefs
          ? { photoCullPrefsUpdatedAt: merged.preferences.photoCullPrefs.updatedAt }
          : {}),
        ...(merged.preferences.capsules
          ? { capsulesUpdatedAt: merged.preferences.capsules.updatedAt }
          : {}),
        ...(merged.preferences.toolHubPinnedIds
          ? { toolHubPinnedIdsUpdatedAt: merged.preferences.toolHubPinnedIds.updatedAt }
          : {}),
        ...(merged.preferences.netSpeedOverlay
          ? { netSpeedOverlayUpdatedAt: merged.preferences.netSpeedOverlay.updatedAt }
          : {}),
        deckDisplayByFormFactor:
          merged.preferences.deckDisplayByFormFactor ??
          localPrefsCollected.meta.deckDisplayByFormFactor,
      };

      if (merged.changed.photoCullPrefs && merged.preferences.photoCullPrefs) {
        const remoteCullPrefs = merged.preferences.photoCullPrefs.value;
        writes.push(
          patchGlobalPhotoCullPrefs(
            {
              gestureMode: remoteCullPrefs.gestureMode,
              sortOrder: remoteCullPrefs.sortOrder,
              nasSpace: remoteCullPrefs.nasSpace,
              autoSyncNasRatings: remoteCullPrefs.autoSyncNasRatings,
            },
            { fromRemoteSync: true },
          ),
        );
      }

      if (merged.changed.capsules && merged.preferences.capsules) {
        writes.push(
          savePhotoCullCapsules(merged.preferences.capsules.value, {
            fromRemoteSync: true,
          }),
        );
      }

      if (merged.changed.toolHubPinnedIds && merged.preferences.toolHubPinnedIds) {
        writes.push(
          saveToolHubPreferences(
            {
              pinnedIds: merged.preferences.toolHubPinnedIds.value,
              recentIds: localPrefsCollected.toolHubRecentIds,
            },
            { fromRemoteSync: true },
          ),
        );
      }

      if (merged.changed.netSpeedOverlay && merged.preferences.netSpeedOverlay) {
        const nextOverlay = merged.preferences.netSpeedOverlay.value;
        writes.push(
          (async () => {
            await saveOverlayPrefs(nextOverlay, { fromRemoteSync: true });
            if (NetSpeedOverlay.isSupported()) {
              try {
                if (await NetSpeedOverlay.isRunning()) {
                  await NetSpeedOverlay.updateConfig(nextOverlay);
                }
              } catch {
                // 原生浮窗未运行或暂不可更新时忽略
              }
            }
          })(),
        );
      }

      if (merged.changed.deckDisplayForLocalSlot) {
        const slotWinner = merged.preferences.deckDisplayByFormFactor?.[slot];
        if (slotWinner) {
          writes.push(
            saveDeckDisplayConfig(slotWinner.value, { fromRemoteSync: true }),
          );
        }
      }

      if (
        merged.changed.photoCullPrefs ||
        merged.changed.capsules ||
        merged.changed.toolHubPinnedIds ||
        merged.changed.netSpeedOverlay ||
        merged.changed.deckDisplaySlotsMeta
      ) {
        writes.push(saveStoredSyncPrefsMeta(nextMeta));
      }

      if (writes.length > 0) {
        await Promise.all(writes);
      }

      lastAppliedRemoteSignature = remoteSignature;
      lastAppliedAtLocalEditSeq = localEditSeq;

      const anyChanged = Object.values(merged.changed).some(Boolean);
      if (downloadedCount > 0 || anyChanged) {
        logActionEvent('nas.sync.pull', 'NAS 多端配置与标记状态拉取合并完成', {
          meta: {
            slot,
            remoteShardsCount: remoteShards.length,
            downloadedCount,
            changedBookmarks: merged.changed.bookmarks,
            changedPresets: merged.changed.cameraPresets,
            changedPendingRatings: merged.changed.pendingNasRatings,
            changedPrefs:
              merged.changed.photoCullPrefs ||
              merged.changed.capsules ||
              merged.changed.toolHubPinnedIds ||
              merged.changed.netSpeedOverlay ||
              merged.changed.deckDisplayForLocalSlot,
          },
        });
      }

      const result: PullAndMergeNasCullSyncResult = {
        ok: true,
        serverKey,
        formFactorSlot: slot,
        remoteShardsCount: remoteShards.length,
        downloadedCount,
        previousLocalBookmarksByScope: hydrated.resumeBookmarks,
        bookmarks: merged.bookmarks,
        cameraPresets: merged.cameraPresets,
        cameraPresetTombstones: merged.cameraPresetTombstones,
        recentNasScopes: merged.recentNasScopes,
        pendingNasRatings: merged.pendingNasRatings,
        pendingNasRatingTombstones: merged.pendingNasRatingTombstones,
        preferences: merged.preferences,
        latestRemoteBookmarksByScope: merged.latestRemoteBookmarksByScope,
        latestRemoteNasSession: merged.latestRemoteNasSession,
        changed: merged.changed,
      };

      notifyPullResultListeners(result);
      return result;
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
  };

  const promise = runPull().finally(() => {
    if (activePullPromise === promise) {
      activePullPromise = null;
    }
  });
  activePullPromise = promise;
  return promise;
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
  if (scheduledPushTimer) {
    clearTimeout(scheduledPushTimer);
    scheduledPushTimer = null;
  }

  const runPush = async (): Promise<PushLocalNasCullShardResult> => {
    let serverKey = '';
    try {
      const cfg = options?.serverConfig ?? (await loadNasConfig());
      if (!cfg.host.trim()) {
        dirtyLocalPushPending = false;
        return {
          ok: false,
          serverKey: '',
          errorCode: 'NOT_CONFIGURED',
          errorMessage: 'NAS 尚未配置',
        };
      }
      serverKey = buildNasPendingServerKey(cfg);
      const pushStartedEditSeq = localEditSeq;

      const [identity, slot, hydrated] = await Promise.all([
        getOrCreateSyncDeviceIdentity(),
        resolveCurrentDeviceDeckFormFactorSlot(),
        hydratePhotoCullStorage(AsyncStorage, cfg),
      ]);

      const localPrefsCollected = await collectLocalPreferencesBundle({
        slot,
        hydratedPrefs: hydrated.prefs,
        hydratedCapsules: hydrated.capsules,
      });

      const pendingNasRatings = buildSyncablePendingNasRatings(
        hydrated.synoPendingByServer[serverKey],
        hydrated.synoPendingTombstonesByServer?.[serverKey],
      );

      const lastNasSessionForShard =
        hydrated.prefs.lastSession?.source === 'synology'
          ? hydrated.prefs.lastSession
          : hydrated.prefs.lastNasSession?.source === 'synology'
            ? hydrated.prefs.lastNasSession
            : null;
      const shard = buildLocalNasDeviceSyncShard({
        deviceId: identity.deviceId,
        deviceLabel: identity.deviceLabel,
        formFactorSlot: slot,
        serverKey,
        bookmarks: hydrated.resumeBookmarks,
        cameraPresets: [
          ...(hydrated.cameraPresets as SyncableCameraPreset[]),
          ...((hydrated.cameraPresetTombstones ?? []) as SyncableCameraPreset[]),
        ],
        recentNasScopes: hydrated.recentNasScopes,
        lastNasSession: lastNasSessionForShard,
        lastNasSessionUpdatedAt: hydrated.prefs.lastSessionUpdatedAt,
        pendingNasRatings,
        preferences: localPrefsCollected.bundle,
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

      if (localEditSeq === pushStartedEditSeq) {
        dirtyLocalPushPending = false;
      }

      logActionEvent('nas.sync.push', 'NAS 本机配置与进度分片已同步', {
        meta: {
          slot,
          fileName,
          bookmarkCount: shard.bookmarks.length,
          presetCount: shard.cameraPresets.length,
          pendingRatingCount: shard.pendingNasRatings?.length ?? 0,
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
  };

  if (activePushPromise) {
    // 若当前已有推送在进行中，待其结束后再补推一次最新状态
    dirtyLocalPushPending = true;
    return activePushPromise.then(() =>
      dirtyLocalPushPending ? pushLocalNasCullShard(options) : { ok: true, serverKey: '' },
    );
  }

  const promise = runPush().finally(() => {
    if (activePushPromise === promise) {
      activePushPromise = null;
    }
  });
  activePushPromise = promise;
  return promise;
}

export function scheduleGlobalNasSyncPush(delayMs = 2_200): void {
  dirtyLocalPushPending = true;
  if (scheduledPushTimer) {
    clearTimeout(scheduledPushTimer);
  }
  scheduledPushTimer = setTimeout(() => {
    scheduledPushTimer = null;
    void pushLocalNasCullShard();
  }, Math.max(250, delayMs));
}

export async function flushPendingGlobalNasPushOnBackground(): Promise<void> {
  if (!dirtyLocalPushPending && !scheduledPushTimer) return;
  await pushLocalNasCullShard();
}

async function stampLocalPreferenceDomainEdit(
  domain: SyncableLocalEditDomain,
  timestamp: number,
): Promise<void> {
  localEditSeq += 1;
  if (
    domain === 'photoCullPrefs' ||
    domain === 'capsules' ||
    domain === 'toolHubPinnedIds' ||
    domain === 'netSpeedOverlay' ||
    domain === 'deckDisplay'
  ) {
    const [meta, slot] = await Promise.all([
      loadStoredSyncPrefsMeta(),
      resolveCurrentDeviceDeckFormFactorSlot(),
    ]);
    const nextMeta: StoredSyncPrefsMetaV1 = {
      ...meta,
      deckDisplayByFormFactor: { ...meta.deckDisplayByFormFactor },
    };
    if (domain === 'photoCullPrefs') {
      nextMeta.photoCullPrefsUpdatedAt = Math.max(
        timestamp,
        meta.photoCullPrefsUpdatedAt + 1,
      );
    } else if (domain === 'capsules') {
      nextMeta.capsulesUpdatedAt = Math.max(timestamp, meta.capsulesUpdatedAt + 1);
    } else if (domain === 'toolHubPinnedIds') {
      nextMeta.toolHubPinnedIdsUpdatedAt = Math.max(
        timestamp,
        meta.toolHubPinnedIdsUpdatedAt + 1,
      );
    } else if (domain === 'netSpeedOverlay') {
      nextMeta.netSpeedOverlayUpdatedAt = Math.max(
        timestamp,
        meta.netSpeedOverlayUpdatedAt + 1,
      );
    } else if (domain === 'deckDisplay') {
      const deckCfg = await loadDeckDisplayConfig();
      const prevTs = meta.deckDisplayByFormFactor[slot]?.updatedAt ?? 0;
      nextMeta.deckDisplayByFormFactor[slot] = {
        value: deckCfg,
        updatedAt: Math.max(timestamp, prevTs + 1),
      };
    }
    await saveStoredSyncPrefsMeta(nextMeta);
    scheduleGlobalNasSyncPush(2_000);
    return;
  }

  // bookmarks / pendingRatings / cameraPresets
  scheduleGlobalNasSyncPush(domain === 'cameraPresets' ? 1_200 : 4_000);
}

/**
 * 初始化全局 NAS 自动同步总线（由根布局 _layout.tsx 在挂载时注册一次）。
 */
export function initGlobalNasAutoSyncRuntime(): () => void {
  if (globalRuntimeInitialized) {
    return () => {};
  }
  globalRuntimeInitialized = true;
  const unsub = subscribeLocalSyncDomainEdited((ev) => {
    void stampLocalPreferenceDomainEdit(ev.domain, ev.timestamp);
  });
  return () => {
    unsub();
    globalRuntimeInitialized = false;
  };
}

/**
 * 全局生命周期自动版本检测与热拉取（启动 / 切回前台 / 进入工具页）：
 * - 默认带最小间隔节流（6s），远端分片 mtime 未变时仅一次轻量目录列表查询（零下载）。
 */
export async function triggerGlobalNasAutoPullCheck(
  reason: 'app_startup' | 'app_foreground' | 'route_enter',
  options?: { minIntervalMs?: number; force?: boolean },
): Promise<PullAndMergeNasCullSyncResult | null> {
  const now = Date.now();
  const minInterval = options?.minIntervalMs ?? 6_000;
  if (!options?.force && lastAutoPullCheckAt > 0 && now - lastAutoPullCheckAt < minInterval) {
    return null;
  }
  lastAutoPullCheckAt = now;
  const res = await pullAndMergeNasCullSync({ force: options?.force });
  if (!res.ok && res.errorCode === 'NOT_CONFIGURED') {
    return null;
  }
  logActionEvent('nas.sync.auto_check', `NAS 自动版本检测 (${reason})`, {
    meta: {
      reason,
      ok: res.ok,
      downloadedCount: res.downloadedCount,
      remoteShardsCount: res.remoteShardsCount,
    },
  });
  return res;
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
