/**
 * 本地存储配额持久化、全量沙盒/AsyncStorage/Keychain 透明扫描与 L1–L3 分级清理执行器。
 * 隐私边界：绝不在快照、回执或日志中输出任何密码、_sid、OTP、QuickConnect ID、
 * 主机名、私有 IP、个人相册名或宿主绝对路径。
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import DeviceTelemetry from 'device-telemetry';
import { Directory, File, Paths } from 'expo-file-system';
import { Image } from 'expo-image';
import * as SecureStore from 'expo-secure-store';
import NasTlsClient from 'nas-tls-client';
import { Platform } from 'react-native';

import {
  clearAllAppLogs,
  getAppLogsDirectory,
  logActionEvent,
} from '@/lib/diagnostics/appLogger';
import {
  COMPACT_CULL_CONTEXT_BACKUP_V1_KEY,
  LEGACY_REVIEWED_V1_KEY,
  LOCAL_PENDING_V2_KEY,
  LOCAL_REVIEWED_V2_KEY,
  PREFS_V1_KEY,
  RECENT_NAS_SCOPES_V1_KEY,
  RESUME_BOOKMARKS_V1_KEY,
  SYNO_PENDING_V2_KEY,
  buildCompactCullContextBackup,
  getUtf8ByteLength,
  hydratePhotoCullStorage,
  mergeHydratedWithCompactBackup,
  parseCompactCullContextBackup,
  saveCameraPresetsV1,
  savePhotoCullPrefsV1,
  saveRecentNasScopesV1,
  saveResumeBookmarksV1,
} from '@/lib/photo-cull/cullPersistence';
import {
  clearPersistedFaceIndex,
  flushPersistedFaceIndexSync,
  inspectPersistedFaceIndexSummary,
  prunePersistedFaceIndex,
} from '@/lib/photo-cull/faceIndexStore';
import {
  configureCullImageCaches,
  enforceImageCacheQuotaAsync,
  setActiveImageCacheQuotaMb,
  setCachedQuickImageCacheUsage,
} from '@/lib/photo-cull/imageCacheManager';
import { loadNasConfig, saveNasConfig } from '@/lib/synology/nasKeychain';
import {
  DEFAULT_STORAGE_CACHE_POLICY,
  IMAGE_CACHE_ENGINE_DIR_NAMES,
  IMAGE_CACHE_MAX_SCAN_DEPTH,
  STORAGE_CACHE_POLICY_KEY,
  classifyAsyncStorageEntry,
  classifySandboxTopEntry,
  createEmptyBucketReports,
  evaluateStorageHealthFindings,
  formatBytesHuman,
  sanitizeStorageCachePolicy,
} from './storagePolicy';
import type {
  AsyncStorageKeyReport,
  KeychainMirrorSyncStatus,
  KeychainSlotReport,
  LocalStorageSnapshot,
  SandboxBucketId,
  StorageCachePolicyPrefs,
  StorageCleanupReceipt,
  StorageCleanupRequest,
} from './storageTypes';

const NAS_CONFIG_STORAGE_KEY = 'andy_nas_server_config_v1';
const NAS_CONFIG_BACKUP_KEY = 'andy_nas_server_config_backup_v1';

const MAX_SANDBOX_SCAN_DEPTH = IMAGE_CACHE_MAX_SCAN_DEPTH;
const MAX_SAMPLE_PATHS_PER_BUCKET = 5;

const DEBUG_BRIDGE_FILES = [
  'state-snapshot.json',
  'cmd-request.json',
  'cmd-result.json',
] as const;

const TEMP_EXPORT_DIR_NAMES = [
  'diag-exports',
  'slingshot-exports',
  'DocumentPicker',
  'ImagePicker',
  'Inbox',
  'tmp',
  'temp',
  'exports',
] as const;

const ENGINE_CACHE_DIR_NAMES = IMAGE_CACHE_ENGINE_DIR_NAMES;

const PROTECTED_KEYS_NEVER_DELETE = new Set<string>([
  LOCAL_PENDING_V2_KEY,
  SYNO_PENDING_V2_KEY,
  NAS_CONFIG_STORAGE_KEY,
  PREFS_V1_KEY,
  STORAGE_CACHE_POLICY_KEY,
]);

interface KeychainSlotSpec {
  slotKey: string;
  title: string;
  maxRecommendedBytes: number;
  isBackupMirror: boolean;
}

const KEYCHAIN_AUDIT_SLOTS: readonly KeychainSlotSpec[] = [
  {
    slotKey: 'andy_nas_password_v1',
    title: 'NAS 登录密码',
    maxRecommendedBytes: 2048,
    isBackupMirror: false,
  },
  {
    slotKey: 'andy_nas_foto_sid_v1',
    title: 'Photos 会话令牌',
    maxRecommendedBytes: 2048,
    isBackupMirror: false,
  },
  {
    slotKey: 'andy_nas_ds_sid_v1',
    title: 'DownloadStation 会话令牌',
    maxRecommendedBytes: 2048,
    isBackupMirror: false,
  },
  {
    slotKey: 'andy_nas_fs_sid_v1',
    title: 'FileStation 会话令牌',
    maxRecommendedBytes: 2048,
    isBackupMirror: false,
  },
  {
    slotKey: 'andy_nas_trusted_certs_v1',
    title: 'HTTPS 固定证书指纹',
    maxRecommendedBytes: 2048,
    isBackupMirror: false,
  },
  {
    slotKey: 'andy_nas_device_tokens_v1',
    title: '2FA 可信设备令牌',
    maxRecommendedBytes: 2048,
    isBackupMirror: false,
  },
  {
    slotKey: NAS_CONFIG_BACKUP_KEY,
    title: 'NAS 连接配置镜像备份',
    maxRecommendedBytes: 2048,
    isBackupMirror: true,
  },
  {
    slotKey: COMPACT_CULL_CONTEXT_BACKUP_V1_KEY,
    title: '相册整理上下文紧凑备份',
    maxRecommendedBytes: 2048,
    isBackupMirror: true,
  },
];

let cachedPolicy: StorageCachePolicyPrefs = { ...DEFAULT_STORAGE_CACHE_POLICY };
const policyListeners = new Set<(prefs: StorageCachePolicyPrefs) => void>();

function notifyPolicyListeners(prefs: StorageCachePolicyPrefs): void {
  const snapshot = { ...prefs };
  for (const listener of policyListeners) {
    try {
      listener(snapshot);
    } catch {
      // 忽略单个订阅者异常
    }
  }
}

export function getCachedStorageCachePolicy(): StorageCachePolicyPrefs {
  return { ...cachedPolicy };
}

export function subscribeStorageCachePolicy(
  listener: (prefs: StorageCachePolicyPrefs) => void,
): () => void {
  policyListeners.add(listener);
  return () => {
    policyListeners.delete(listener);
  };
}

export async function loadStorageCachePolicy(): Promise<StorageCachePolicyPrefs> {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_CACHE_POLICY_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as unknown;
      cachedPolicy = sanitizeStorageCachePolicy(parsed);
    } else {
      cachedPolicy = { ...DEFAULT_STORAGE_CACHE_POLICY };
    }
  } catch {
    cachedPolicy = { ...DEFAULT_STORAGE_CACHE_POLICY };
  }
  setActiveImageCacheQuotaMb(cachedPolicy.maxImageCacheMb);
  configureCullImageCaches(cachedPolicy.maxImageCacheMb);
  notifyPolicyListeners(cachedPolicy);
  return { ...cachedPolicy };
}

export async function saveStorageCachePolicy(
  patch: Partial<Pick<StorageCachePolicyPrefs, 'maxImageCacheMb' | 'autoEnforceOnBackground'>>,
): Promise<StorageCachePolicyPrefs> {
  const next = sanitizeStorageCachePolicy({
    ...cachedPolicy,
    ...patch,
    updatedAt: Date.now(),
  });
  cachedPolicy = next;
  setActiveImageCacheQuotaMb(next.maxImageCacheMb);
  configureCullImageCaches(next.maxImageCacheMb);
  try {
    await AsyncStorage.setItem(STORAGE_CACHE_POLICY_KEY, JSON.stringify(next));
  } catch {
    // 持久化失败仍保留内存最新策略并通知订阅者
  }
  logActionEvent(
    'storage.policy.update',
    `更新图片缓存配额为 ${next.maxImageCacheMb} MB`,
    {
      meta: {
        maxImageCacheMb: next.maxImageCacheMb,
        autoEnforceOnBackground: next.autoEnforceOnBackground,
      },
    },
  );
  notifyPolicyListeners(next);
  return { ...next };
}

function readPositiveNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value;
  }
  return null;
}

async function resolveDeviceDiskSpace(): Promise<{
  deviceTotalBytes: number | null;
  deviceAvailableBytes: number | null;
}> {
  let deviceTotalBytes: number | null = null;
  let deviceAvailableBytes: number | null = null;

  if (Platform.OS !== 'web') {
    try {
      deviceTotalBytes = readPositiveNumber(Paths.totalDiskSpace);
    } catch {
      deviceTotalBytes = null;
    }
    try {
      deviceAvailableBytes = readPositiveNumber(Paths.availableDiskSpace);
    } catch {
      deviceAvailableBytes = null;
    }
  }

  if (deviceTotalBytes === null || deviceAvailableBytes === null) {
    const telemetry = await DeviceTelemetry.getSnapshotAsync();
    if (telemetry) {
      if (deviceTotalBytes === null) {
        deviceTotalBytes = readPositiveNumber(telemetry.storageTotalBytes);
      }
      if (deviceAvailableBytes === null) {
        deviceAvailableBytes = readPositiveNumber(telemetry.storageAvailableBytes);
      }
    }
  }

  return { deviceTotalBytes, deviceAvailableBytes };
}

function normalizeDirUri(uri: string): string {
  return uri.replace(/\/+$/, '');
}

function readEntryName(entry: File | Directory): string {
  try {
    if (typeof entry.name === 'string' && entry.name.length > 0) {
      return entry.name;
    }
  } catch {
    // 忽略读取异常
  }
  const clean = normalizeDirUri(entry.uri ?? '');
  const idx = clean.lastIndexOf('/');
  return idx >= 0 ? clean.slice(idx + 1) : clean;
}

function readFileSize(file: File): number {
  try {
    if (typeof file.size === 'number' && Number.isFinite(file.size) && file.size > 0) {
      return file.size;
    }
  } catch {
    // 忽略受限文件
  }
  return 0;
}

function readFileMtime(file: File): number {
  try {
    if (typeof file.lastModified === 'number' && Number.isFinite(file.lastModified)) {
      return file.lastModified;
    }
    if (
      'modificationTime' in file &&
      typeof file.modificationTime === 'number' &&
      Number.isFinite(file.modificationTime)
    ) {
      return file.modificationTime;
    }
  } catch {
    // 忽略受限文件
  }
  return 0;
}

interface SandboxRoot {
  dir: Directory;
  location: 'cache' | 'document';
  label: string;
}

function getSandboxRoots(): SandboxRoot[] {
  if (Platform.OS === 'web') return [];
  const roots: SandboxRoot[] = [];
  const seenUris = new Set<string>();

  const pushRoot = (dir: Directory, location: 'cache' | 'document', label: string): void => {
    try {
      const key = normalizeDirUri(dir.uri);
      if (!key || seenUris.has(key)) return;
      seenUris.add(key);
      roots.push({ dir, location, label });
    } catch {
      // 忽略无效目录
    }
  };

  try {
    pushRoot(Paths.cache, 'cache', 'cache');
  } catch {
    // 忽略
  }

  if (Platform.OS === 'android') {
    try {
      const extUri = NasTlsClient.getExternalCacheDirUri();
      if (extUri && extUri.trim()) {
        pushRoot(new Directory(extUri), 'cache', 'ext-cache');
      }
    } catch {
      // 忽略外部缓存读取异常
    }
  }

  try {
    pushRoot(Paths.document, 'document', 'document');
  } catch {
    // 忽略
  }

  return roots;
}

function recordFileIntoBucket(
  buckets: ReturnType<typeof createEmptyBucketReports>,
  bucketId: SandboxBucketId,
  relativePath: string,
  sizeBytes: number,
  modifiedAt: number,
  isOrphanTmp: boolean,
  isDuplicateLocalImg: boolean,
): void {
  const bucket = buckets[bucketId];
  bucket.bytes += sizeBytes;
  bucket.fileCount += 1;

  if (isOrphanTmp) {
    bucket.orphanTmpCount += 1;
    bucket.orphanTmpBytes += sizeBytes;
  }
  if (isDuplicateLocalImg) {
    bucket.duplicateImgCount += 1;
    bucket.duplicateImgBytes += sizeBytes;
  }
  if (modifiedAt > 0) {
    if (bucket.oldestModifiedAt === null || modifiedAt < bucket.oldestModifiedAt) {
      bucket.oldestModifiedAt = modifiedAt;
    }
    if (bucket.newestModifiedAt === null || modifiedAt > bucket.newestModifiedAt) {
      bucket.newestModifiedAt = modifiedAt;
    }
  }
  if (bucket.samplePaths.length < MAX_SAMPLE_PATHS_PER_BUCKET) {
    bucket.samplePaths.push(relativePath);
  }
}

function walkBucketDirectory(
  dir: Directory,
  bucketId: SandboxBucketId,
  relativePrefix: string,
  depth: number,
  buckets: ReturnType<typeof createEmptyBucketReports>,
  visitedDirUris: Set<string>,
): void {
  if (depth > MAX_SANDBOX_SCAN_DEPTH) return;
  let normUri = '';
  try {
    if (!dir.exists) return;
    normUri = normalizeDirUri(dir.uri);
  } catch {
    return;
  }
  if (!normUri || visitedDirUris.has(normUri)) return;
  visitedDirUris.add(normUri);

  let entries: (File | Directory)[] = [];
  try {
    entries = dir.list();
  } catch {
    return;
  }

  for (const entry of entries) {
    try {
      const name = readEntryName(entry);
      const relPath = relativePrefix ? `${relativePrefix}/${name}` : name;
      if (entry instanceof Directory) {
        walkBucketDirectory(entry, bucketId, relPath, depth + 1, buckets, visitedDirUris);
      } else if (entry instanceof File) {
        const lowerName = name.toLowerCase();
        const isOrphanTmp = lowerName.endsWith('.tmp') || lowerName.endsWith('.part');
        const isDuplicateLocalImg =
          bucketId === 'image_cache_engine' && lowerName.endsWith('.img');
        recordFileIntoBucket(
          buckets,
          bucketId,
          relPath,
          readFileSize(entry),
          readFileMtime(entry),
          isOrphanTmp,
          isDuplicateLocalImg,
        );
      }
    } catch {
      // 跳过单个受限或并发变动的文件，不中断整次扫描
    }
  }
}

function scanSandboxBuckets(): ReturnType<typeof createEmptyBucketReports> {
  const buckets = createEmptyBucketReports();
  const roots = getSandboxRoots();
  const visitedDirUris = new Set<string>();

  for (const root of roots) {
    let topEntries: (File | Directory)[] = [];
    try {
      if (!root.dir.exists) continue;
      topEntries = root.dir.list();
    } catch {
      continue;
    }

    for (const entry of topEntries) {
      try {
        const name = readEntryName(entry);
        const isDir = entry instanceof Directory;
        const bucketId = classifySandboxTopEntry(root.location, name, isDir);
        const relPath = `${root.label}/${name}`;

        if (isDir) {
          walkBucketDirectory(entry, bucketId, relPath, 1, buckets, visitedDirUris);
        } else if (entry instanceof File) {
          const lowerName = name.toLowerCase();
          const isOrphanTmp = lowerName.endsWith('.tmp') || lowerName.endsWith('.part');
          const isDuplicateLocalImg =
            bucketId === 'image_cache_engine' && lowerName.endsWith('.img');
          recordFileIntoBucket(
            buckets,
            bucketId,
            relPath,
            readFileSize(entry),
            readFileMtime(entry),
            isOrphanTmp,
            isDuplicateLocalImg,
          );
        }
      } catch {
        // 跳过受限顶层条目
      }
    }
  }

  return buckets;
}

function parseJsonObjectSafe(raw: string | null | undefined): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function hasNonEmptyNasConfigFields(obj: Record<string, unknown> | null): boolean {
  if (!obj) return false;
  const host = typeof obj.host === 'string' ? obj.host.trim() : '';
  const qc = typeof obj.quickConnectId === 'string' ? obj.quickConnectId.trim() : '';
  const account = typeof obj.account === 'string' ? obj.account.trim() : '';
  return Boolean(host || qc || account);
}

function buildNormalizedNasIdentitySignature(obj: Record<string, unknown> | null): string {
  if (!obj) return '';
  return JSON.stringify({
    scheme: obj.scheme === 'http' ? 'http' : 'https',
    host: typeof obj.host === 'string' ? obj.host.trim().toLowerCase() : '',
    port: typeof obj.port === 'number' && Number.isFinite(obj.port) ? obj.port : 5001,
    account: typeof obj.account === 'string' ? obj.account.trim().toLowerCase() : '',
    connectionMode: obj.connectionMode === 'quickconnect' ? 'quickconnect' : 'direct',
    quickConnectId:
      typeof obj.quickConnectId === 'string' ? obj.quickConnectId.trim().toLowerCase() : '',
  });
}

function evaluateNasMirrorStatus(
  primaryRaw: string | null | undefined,
  backupRaw: string | null | undefined,
): KeychainMirrorSyncStatus {
  const primaryObj = parseJsonObjectSafe(primaryRaw);
  const backupObj = parseJsonObjectSafe(backupRaw);
  const hasPrimary = hasNonEmptyNasConfigFields(primaryObj);
  const hasBackup = hasNonEmptyNasConfigFields(backupObj);

  if (!hasPrimary && !hasBackup) return 'synced';
  if (hasPrimary && !hasBackup) return 'missing_mirror';
  if (!hasPrimary && hasBackup) return 'primary_missing';
  return buildNormalizedNasIdentitySignature(primaryObj) ===
    buildNormalizedNasIdentitySignature(backupObj)
    ? 'synced'
    : 'missing_mirror';
}

function evaluateCullContextMirrorStatus(
  rawAsyncByKey: Map<string, string | null>,
  backupRaw: string | null | undefined,
): KeychainMirrorSyncStatus {
  const prefsObj = parseJsonObjectSafe(rawAsyncByKey.get(PREFS_V1_KEY));
  const bookmarksObj = parseJsonObjectSafe(rawAsyncByKey.get(RESUME_BOOKMARKS_V1_KEY));
  const scopesRaw = rawAsyncByKey.get(RECENT_NAS_SCOPES_V1_KEY);
  const presetsRaw = rawAsyncByKey.get('andy_tool_photo_cull_camera_presets_v1');

  const hasPrimaryLastSession = Boolean(
    prefsObj?.lastSession &&
      typeof prefsObj.lastSession === 'object' &&
      !Array.isArray(prefsObj.lastSession),
  );
  let hasPrimaryExtras = false;
  if (bookmarksObj && Object.keys(bookmarksObj).length > 0) hasPrimaryExtras = true;
  if (!hasPrimaryExtras && scopesRaw) {
    try {
      const parsed = JSON.parse(scopesRaw) as unknown;
      if (Array.isArray(parsed) && parsed.length > 0) hasPrimaryExtras = true;
    } catch {
      // 忽略损坏 JSON
    }
  }
  if (!hasPrimaryExtras && presetsRaw) {
    try {
      const parsed = JSON.parse(presetsRaw) as unknown;
      if (Array.isArray(parsed) && parsed.length > 0) hasPrimaryExtras = true;
    } catch {
      // 忽略损坏 JSON
    }
  }
  const hasPrimary = hasPrimaryLastSession || hasPrimaryExtras;

  const backup = parseCompactCullContextBackup(backupRaw);
  const hasBackupLastSession = Boolean(backup?.prefs?.lastSession);
  const hasBackup = Boolean(
    backup &&
      (hasBackupLastSession ||
        backup.recentNasScopes.length > 0 ||
        Object.keys(backup.resumeBookmarks).length > 0 ||
        backup.cameraPresets.length > 0),
  );

  if (!hasPrimary && !hasBackup) return 'synced';
  if (hasPrimary && !hasBackup) return 'missing_mirror';
  if (!hasPrimaryLastSession && hasBackupLastSession) return 'primary_missing';
  return 'synced';
}

function summarizeKeychainSlot(
  spec: KeychainSlotSpec,
  present: boolean,
  bytes: number,
  mirrorSyncStatus: KeychainMirrorSyncStatus,
): string {
  if (Platform.OS === 'web') {
    return 'Web 预览模式不持久化钥匙串';
  }
  if (!present) {
    if (mirrorSyncStatus === 'missing_mirror') return '未写入镜像备份（待对齐）';
    return '当前槽位为空';
  }
  if (mirrorSyncStatus === 'primary_missing') {
    return `已存在镜像（${bytes} B），主存储缺失可自愈`;
  }
  if (mirrorSyncStatus === 'missing_mirror') {
    return `已存储（${bytes} B），与主存储不一致待对齐`;
  }
  if (mirrorSyncStatus === 'synced') {
    return `已存储并对齐（${bytes} B）`;
  }
  return `已安全存储（${bytes} B，内容已隐藏）`;
}

async function auditKeychainSlots(
  rawAsyncByKey: Map<string, string | null>,
): Promise<{ slots: KeychainSlotReport[]; totalBytes: number }> {
  const slots: KeychainSlotReport[] = [];
  let totalBytes = 0;

  for (const spec of KEYCHAIN_AUDIT_SLOTS) {
    if (Platform.OS === 'web') {
      slots.push({
        slotKey: spec.slotKey,
        title: spec.title,
        present: false,
        bytes: 0,
        maxRecommendedBytes: spec.maxRecommendedBytes,
        isBackupMirror: spec.isBackupMirror,
        mirrorSyncStatus: 'not_applicable',
        summaryText: 'Web 预览模式不持久化钥匙串',
      });
      continue;
    }

    let rawValue: string | null = null;
    try {
      rawValue = await SecureStore.getItemAsync(spec.slotKey);
    } catch {
      rawValue = null;
    }

    const present = typeof rawValue === 'string' && rawValue.length > 0;
    const bytes = present && rawValue ? getUtf8ByteLength(rawValue) : 0;
    totalBytes += bytes;

    let mirrorSyncStatus: KeychainMirrorSyncStatus = 'not_applicable';
    if (spec.slotKey === NAS_CONFIG_BACKUP_KEY) {
      mirrorSyncStatus = evaluateNasMirrorStatus(
        rawAsyncByKey.get(NAS_CONFIG_STORAGE_KEY),
        rawValue,
      );
    } else if (spec.slotKey === COMPACT_CULL_CONTEXT_BACKUP_V1_KEY) {
      mirrorSyncStatus = evaluateCullContextMirrorStatus(rawAsyncByKey, rawValue);
    }

    slots.push({
      slotKey: spec.slotKey,
      title: spec.title,
      present,
      bytes,
      maxRecommendedBytes: spec.maxRecommendedBytes,
      isBackupMirror: spec.isBackupMirror,
      mirrorSyncStatus,
      summaryText: summarizeKeychainSlot(spec, present, bytes, mirrorSyncStatus),
    });
  }

  return { slots, totalBytes };
}

async function writeSecureStoreAfterFirstUnlock(key: string, value: string): Promise<void> {
  if (Platform.OS === 'web') return;
  try {
    await SecureStore.setItemAsync(key, value, {
      keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK,
    });
  } catch {
    await SecureStore.setItemAsync(key, value);
  }
}

export async function inspectLocalStorageSnapshot(): Promise<LocalStorageSnapshot> {
  const startedAt = Date.now();
  const policy = getCachedStorageCachePolicy();

  // 扫描沙盒前先将内存中的防抖验脸索引同步落盘，确保字节与状态一致
  try {
    flushPersistedFaceIndexSync();
  } catch {
    // 忽略落盘异常，继续扫描并暴露健康状态
  }

  const [diskSpace, asyncPairsResult] = await Promise.all([
    resolveDeviceDiskSpace(),
    (async () => {
      try {
        const keys = await AsyncStorage.getAllKeys();
        if (keys.length === 0) return [] as readonly [string, string | null][];
        return await AsyncStorage.multiGet(keys);
      } catch {
        return [] as readonly [string, string | null][];
      }
    })(),
  ]);

  const buckets = scanSandboxBuckets();
  const faceCacheSummary = inspectPersistedFaceIndexSummary();

  const rawAsyncByKey = new Map<string, string | null>();
  const asyncStorageKeys: AsyncStorageKeyReport[] = [];
  let asyncStorageTotalBytes = 0;
  let unsyncedDraftCount = 0;
  let unsyncedDraftBytes = 0;

  for (const [key, value] of asyncPairsResult) {
    rawAsyncByKey.set(key, value);
    const report = classifyAsyncStorageEntry(key, value);
    asyncStorageKeys.push(report);
    asyncStorageTotalBytes += report.bytes;
    if (key === LOCAL_PENDING_V2_KEY || key === SYNO_PENDING_V2_KEY) {
      unsyncedDraftCount += report.itemCount ?? 0;
      unsyncedDraftBytes += report.bytes;
    }
  }
  asyncStorageKeys.sort((a, b) => b.bytes - a.bytes || a.key.localeCompare(b.key));

  const { slots: keychainSlots, totalBytes: keychainTotalBytes } =
    await auditKeychainSlots(rawAsyncByKey);

  const totalAppSandboxBytes = (Object.keys(buckets) as SandboxBucketId[]).reduce(
    (sum, bucketId) => sum + buckets[bucketId].bytes,
    0,
  );
  const totalImageCacheBytes =
    buckets.image_cache_tls.bytes + buckets.image_cache_engine.bytes;
  const totalImageCacheFiles =
    buckets.image_cache_tls.fileCount + buckets.image_cache_engine.fileCount;
  setCachedQuickImageCacheUsage({
    totalBytes: totalImageCacheBytes,
    totalFiles: totalImageCacheFiles,
    tlsBytes: buckets.image_cache_tls.bytes,
    engineBytes: buckets.image_cache_engine.bytes,
    orphanTmpCount:
      buckets.image_cache_tls.orphanTmpCount + buckets.image_cache_engine.orphanTmpCount,
    duplicateImgCount:
      buckets.image_cache_tls.duplicateImgCount + buckets.image_cache_engine.duplicateImgCount,
  });
  const reclaimableL1Bytes =
    totalImageCacheBytes +
    buckets.face_detect_cache.bytes +
    buckets.temp_exports_picker.bytes;
  const reclaimableL2Bytes = reclaimableL1Bytes + buckets.diag_logs.bytes;
  const l3ClearableAsyncBytes = asyncStorageKeys.reduce(
    (sum, item) => (item.canClearInL3 ? sum + item.bytes : sum),
    0,
  );
  const reclaimableL3Bytes = reclaimableL2Bytes + l3ClearableAsyncBytes;

  const { findings, verifiedContracts } = evaluateStorageHealthFindings({
    deviceTotalBytes: diskSpace.deviceTotalBytes,
    deviceAvailableBytes: diskSpace.deviceAvailableBytes,
    policy,
    totalImageCacheBytes,
    totalImageCacheFiles,
    unsyncedDraftCount,
    unsyncedDraftBytes,
    faceCacheSummary,
    buckets,
    asyncStorageKeys,
    keychainSlots,
  });

  const platform: 'ios' | 'android' | 'web' =
    Platform.OS === 'ios' ? 'ios' : Platform.OS === 'android' ? 'android' : 'web';

  return {
    capturedAt: Date.now(),
    scanDurationMs: Math.max(0, Date.now() - startedAt),
    platform,
    deviceTotalBytes: diskSpace.deviceTotalBytes,
    deviceAvailableBytes: diskSpace.deviceAvailableBytes,
    policy,
    totalAppSandboxBytes,
    totalImageCacheBytes,
    totalImageCacheFiles,
    reclaimableL1Bytes,
    reclaimableL2Bytes,
    reclaimableL3Bytes,
    unsyncedDraftCount,
    unsyncedDraftBytes,
    faceCacheSummary,
    buckets,
    asyncStorageTotalBytes,
    asyncStorageKeys,
    keychainTotalBytes,
    keychainSlots,
    findings,
    verifiedContracts,
  };
}

export async function reconcileStorageKeychainMirrors(): Promise<{
  syncedNasConfig: boolean;
  syncedCullContext: boolean;
}> {
  if (Platform.OS === 'web') {
    return { syncedNasConfig: false, syncedCullContext: false };
  }

  let syncedNasConfig = false;
  let syncedCullContext = false;

  // 1) NAS 连接配置主/镜像双写对齐（调用 loadNasConfig 触发自愈）
  try {
    const [primaryRaw, backupRaw] = await Promise.all([
      AsyncStorage.getItem(NAS_CONFIG_STORAGE_KEY).catch(() => null),
      SecureStore.getItemAsync(NAS_CONFIG_BACKUP_KEY).catch(() => null),
    ]);
    const beforeStatus = evaluateNasMirrorStatus(primaryRaw, backupRaw);
    const cfg = await loadNasConfig();
    if (
      beforeStatus !== 'synced' ||
      ((cfg.host.trim() || cfg.quickConnectId.trim() || cfg.account.trim()) &&
        (!primaryRaw || !backupRaw))
    ) {
      await saveNasConfig(cfg);
      syncedNasConfig = true;
    }
  } catch {
    // 忽略单侧对齐失败，保留另一侧继续
  }

  // 2) 相册整理上下文紧凑备份双向对齐
  try {
    const [hydrated, backupRaw] = await Promise.all([
      hydratePhotoCullStorage(AsyncStorage),
      SecureStore.getItemAsync(COMPACT_CULL_CONTEXT_BACKUP_V1_KEY).catch(() => null),
    ]);
    const parsedBackup = parseCompactCullContextBackup(backupRaw);
    const { merged, restoredFromBackup } = mergeHydratedWithCompactBackup(
      hydrated,
      parsedBackup,
    );

    if (restoredFromBackup) {
      await Promise.all([
        savePhotoCullPrefsV1(AsyncStorage, merged.prefs),
        saveCameraPresetsV1(AsyncStorage, merged.cameraPresets),
        saveRecentNasScopesV1(AsyncStorage, merged.recentNasScopes),
        saveResumeBookmarksV1(AsyncStorage, merged.resumeBookmarks),
      ]);
    }

    const hasContext = Boolean(
      merged.prefs.lastSession ||
        merged.recentNasScopes.length > 0 ||
        Object.keys(merged.resumeBookmarks).length > 0 ||
        merged.cameraPresets.length > 0,
    );
    if (hasContext) {
      const compactJson = buildCompactCullContextBackup({
        prefs: merged.prefs,
        recentNasScopes: merged.recentNasScopes,
        resumeBookmarks: merged.resumeBookmarks,
        cameraPresets: merged.cameraPresets,
      });
      await writeSecureStoreAfterFirstUnlock(COMPACT_CULL_CONTEXT_BACKUP_V1_KEY, compactJson);
      if (restoredFromBackup || !backupRaw || backupRaw.trim().length === 0) {
        syncedCullContext = true;
      }
    } else if (restoredFromBackup) {
      syncedCullContext = true;
    }
  } catch {
    // 忽略单侧对齐失败
  }

  logActionEvent(
    'storage.mirrors.reconcile',
    `Keychain 镜像对齐完成（NAS: ${syncedNasConfig ? '已同步' : '已对齐'}，相册上下文: ${syncedCullContext ? '已同步' : '已对齐'}）`,
    { meta: { syncedNasConfig, syncedCullContext } },
  );

  return { syncedNasConfig, syncedCullContext };
}

interface DeleteCounters {
  deletedFilesCount: number;
  skippedLockedFilesCount: number;
}

function deleteDirectoryFilesRecursive(
  dir: Directory,
  counters: DeleteCounters,
  depth = 0,
): void {
  if (depth > MAX_SANDBOX_SCAN_DEPTH) return;
  let entries: (File | Directory)[] = [];
  try {
    if (!dir.exists) return;
    entries = dir.list();
  } catch {
    return;
  }

  for (const entry of entries) {
    try {
      if (entry instanceof Directory) {
        deleteDirectoryFilesRecursive(entry, counters, depth + 1);
        try {
          entry.delete();
        } catch {
          // 非空或系统占用的子目录跳过
        }
      } else if (entry instanceof File) {
        try {
          entry.delete();
          counters.deletedFilesCount += 1;
        } catch {
          counters.skippedLockedFilesCount += 1;
        }
      }
    } catch {
      counters.skippedLockedFilesCount += 1;
    }
  }
}

function countFilesInDirectory(dir: Directory): number {
  try {
    if (!dir.exists) return 0;
    let count = 0;
    for (const entry of dir.list()) {
      if (entry instanceof File) {
        count += 1;
      } else if (entry instanceof Directory) {
        count += countFilesInDirectory(entry);
      }
    }
    return count;
  } catch {
    return 0;
  }
}

async function clearFaceDetectCacheBucket(
  counters: DeleteCounters,
): Promise<{ removedEntries: number }> {
  const cacheRoots =
    Platform.OS === 'web'
      ? []
      : getSandboxRoots().filter((root) => root.location === 'cache');

  const deletedCountAtStart = counters.deletedFilesCount;
  let beforeFiles = 0;
  for (const root of cacheRoots) {
    try {
      beforeFiles += countFilesInDirectory(new Directory(root.dir, 'face-detect-cache'));
    } catch {
      // 忽略目录异常
    }
  }

  const res = await clearPersistedFaceIndex();

  for (const root of cacheRoots) {
    try {
      const faceDir = new Directory(root.dir, 'face-detect-cache');
      const remainingBeforeSweep = countFilesInDirectory(faceDir);
      if (remainingBeforeSweep > 0) {
        deleteDirectoryFilesRecursive(faceDir, counters);
      }
    } catch {
      // 忽略目录异常
    }
  }

  let afterFiles = 0;
  for (const root of cacheRoots) {
    try {
      afterFiles += countFilesInDirectory(new Directory(root.dir, 'face-detect-cache'));
    } catch {
      // 忽略目录异常
    }
  }
  const deletedBySweep = counters.deletedFilesCount - deletedCountAtStart;
  const deltaRemovedByStore = Math.max(0, beforeFiles - afterFiles - deletedBySweep);
  if (deltaRemovedByStore > 0) {
    counters.deletedFilesCount += deltaRemovedByStore;
  }

  return res;
}

function cleanStaleTempFilesInFaceDetectCache(counters: DeleteCounters): number {
  if (Platform.OS === 'web') return 0;
  const cacheRoots = getSandboxRoots().filter((root) => root.location === 'cache');
  let deleted = 0;
  for (const root of cacheRoots) {
    try {
      const faceDir = new Directory(root.dir, 'face-detect-cache');
      if (!faceDir.exists) continue;
      for (const entry of faceDir.list()) {
        if (!(entry instanceof File)) continue;
        const lowerName = readEntryName(entry).toLowerCase();
        if (lowerName.endsWith('.tmp') || lowerName.endsWith('.part')) {
          try {
            entry.delete();
            counters.deletedFilesCount += 1;
            deleted += 1;
          } catch {
            counters.skippedLockedFilesCount += 1;
          }
        }
      }
    } catch {
      // 忽略目录异常
    }
  }
  return deleted;
}

async function executeL1Cleanup(
  counters: DeleteCounters,
  notes: string[],
): Promise<void> {
  if (Platform.OS === 'web') {
    await clearPersistedFaceIndex();
    notes.push('Web 预览模式无需清理原生磁盘缓存，已清空内存验脸索引');
    return;
  }

  const cacheRoots = getSandboxRoots().filter((root) => root.location === 'cache');

  // 1) 原子清空端侧验脸特征索引（内存 + 队列 + 磁盘文件）
  await clearFaceDetectCacheBucket(counters);

  // 2) 清理 nas-tls-cache 与临时导出目录
  for (const root of cacheRoots) {
    try {
      deleteDirectoryFilesRecursive(new Directory(root.dir, 'nas-tls-cache'), counters);
    } catch {
      // 忽略目录异常
    }
    for (const dirName of TEMP_EXPORT_DIR_NAMES) {
      try {
        deleteDirectoryFilesRecursive(new Directory(root.dir, dirName), counters);
      } catch {
        // 忽略目录异常
      }
    }
    // 清理 cache 顶层散落的 .tmp / .part 文件
    try {
      if (root.dir.exists) {
        for (const entry of root.dir.list()) {
          if (!(entry instanceof File)) continue;
          const lowerName = readEntryName(entry).toLowerCase();
          if (lowerName.endsWith('.tmp') || lowerName.endsWith('.part')) {
            try {
              entry.delete();
              counters.deletedFilesCount += 1;
            } catch {
              counters.skippedLockedFilesCount += 1;
            }
          }
        }
      }
    } catch {
      // 忽略顶层读取异常
    }
  }

  // 3) 清空 expo-image 内存与磁盘缓存
  await Promise.allSettled([Image.clearMemoryCache(), Image.clearDiskCache()]);

  // 4) 兜底清理引擎磁盘缓存中的残留文件
  for (const root of cacheRoots) {
    for (const engineName of ENGINE_CACHE_DIR_NAMES) {
      try {
        deleteDirectoryFilesRecursive(new Directory(root.dir, engineName), counters);
      } catch {
        // 忽略目录异常
      }
    }
  }

  notes.push('已清空图片缓存、验脸特征索引与临时导出目录（L1）');
}

async function executeL2Cleanup(
  counters: DeleteCounters,
  notes: string[],
): Promise<void> {
  await executeL1Cleanup(counters, notes);
  if (Platform.OS === 'web') return;

  let logsDir: Directory | null = null;
  let beforeLogFiles = 0;
  try {
    logsDir = getAppLogsDirectory();
    if (logsDir.exists) {
      for (const entry of logsDir.list()) {
        if (entry instanceof File) beforeLogFiles += 1;
      }
    }
  } catch {
    logsDir = null;
  }

  try {
    await clearAllAppLogs();
  } catch {
    // 继续清理调试桥接文件
  }

  if (logsDir) {
    for (const fileName of DEBUG_BRIDGE_FILES) {
      try {
        const file = new File(logsDir, fileName);
        if (file.exists) {
          file.delete();
        }
      } catch {
        counters.skippedLockedFilesCount += 1;
      }
    }
    let afterLogFiles = 0;
    try {
      if (logsDir.exists) {
        for (const entry of logsDir.list()) {
          if (entry instanceof File) afterLogFiles += 1;
        }
      }
    } catch {
      afterLogFiles = 0;
    }
    if (beforeLogFiles > afterLogFiles) {
      counters.deletedFilesCount += beforeLogFiles - afterLogFiles;
    }
  }

  notes.push('已清空应用诊断日志与调试桥接快照（L2）');
}

export async function executeStorageCleanup(
  request: StorageCleanupRequest,
): Promise<StorageCleanupReceipt> {
  const startedAt = Date.now();
  const beforeSnapshot = await inspectLocalStorageSnapshot();
  const beforeAppBytes =
    beforeSnapshot.totalAppSandboxBytes +
    beforeSnapshot.asyncStorageTotalBytes +
    beforeSnapshot.keychainTotalBytes;

  const counters: DeleteCounters = {
    deletedFilesCount: 0,
    skippedLockedFilesCount: 0,
  };
  let clearedAsyncKeysCount = 0;
  const notes: string[] = [];

  if (request.tier === 'prune_quota') {
    const pruneResult = await enforceImageCacheQuotaAsync({
      maxImageCacheMb: beforeSnapshot.policy.maxImageCacheMb,
      protectedFileUris: request.protectedFileUris,
      forceToTarget: true,
    });
    counters.deletedFilesCount += pruneResult.deletedCount;
    notes.push(
      `按配额裁剪完成：删除 ${pruneResult.deletedCount} 个文件，剩余图片缓存 ${formatBytesHuman(pruneResult.remainingBytes)}`,
    );

    const facePrune = prunePersistedFaceIndex();
    const deletedFaceTmp = cleanStaleTempFilesInFaceDetectCache(counters);
    if (facePrune.prunedCount > 0 || deletedFaceTmp > 0) {
      const parts: string[] = [];
      if (facePrune.prunedCount > 0) {
        parts.push(`淘汰 ${facePrune.prunedCount} 条过期或超限索引`);
      }
      if (deletedFaceTmp > 0) {
        parts.push(`清理 ${deletedFaceTmp} 个残留 .tmp 文件`);
      }
      notes.push(`验脸索引维护：${parts.join('，')}`);
    }
  } else if (request.tier === 'face_cache_only') {
    const res = await clearFaceDetectCacheBucket(counters);
    notes.push(`已清空 ${res.removedEntries} 条验脸特征缓存与磁盘索引`);
  } else if (request.tier === 'L1') {
    await executeL1Cleanup(counters, notes);
  } else if (request.tier === 'L2') {
    await executeL2Cleanup(counters, notes);
  } else if (request.tier === 'L3') {
    await executeL2Cleanup(counters, notes);
    const sel = request.l3Selection;
    const keysToRemove = new Set<string>();

    if (sel?.clearLocalReviewedHistory) {
      keysToRemove.add(LOCAL_REVIEWED_V2_KEY);
      keysToRemove.add(LEGACY_REVIEWED_V1_KEY);
      notes.push('已请求清理本机相册已审历史 (v1/v2)');
    }

    if (sel?.clearResumeBookmarksAndRecentScopes) {
      keysToRemove.add(RESUME_BOOKMARKS_V1_KEY);
      keysToRemove.add(RECENT_NAS_SCOPES_V1_KEY);
      if (Platform.OS !== 'web') {
        try {
          const backupRaw = await SecureStore.getItemAsync(
            COMPACT_CULL_CONTEXT_BACKUP_V1_KEY,
          );
          const parsedBackup = parseCompactCullContextBackup(backupRaw);
          if (parsedBackup) {
            const nextCompact = buildCompactCullContextBackup({
              prefs: parsedBackup.prefs,
              cameraPresets: parsedBackup.cameraPresets,
              resumeBookmarks: {},
              recentNasScopes: [],
            });
            await writeSecureStoreAfterFirstUnlock(
              COMPACT_CULL_CONTEXT_BACKUP_V1_KEY,
              nextCompact,
            );
            notes.push('已同步清空 Keychain 紧凑备份中的续审书签与最近范围（保留偏好与相机预设）');
          }
        } catch {
          notes.push('同步更新 Keychain 紧凑备份失败，未影响主配置');
        }
      }
    }

    if (sel?.clearUnknownAsyncKeys) {
      for (const item of beforeSnapshot.asyncStorageKeys) {
        if (item.category === 'unknown_residue' && !PROTECTED_KEYS_NEVER_DELETE.has(item.key)) {
          keysToRemove.add(item.key);
        }
      }
      notes.push('已请求清理未归类键值残留');
    }

    // 二次防线：强制排除待上云/待结算草稿与核心配置
    for (const protectedKey of PROTECTED_KEYS_NEVER_DELETE) {
      keysToRemove.delete(protectedKey);
    }

    const existingKeys = new Set(beforeSnapshot.asyncStorageKeys.map((item) => item.key));
    const removalList = [...keysToRemove].filter((key) => existingKeys.has(key));
    if (removalList.length > 0) {
      try {
        await AsyncStorage.multiRemove(removalList);
        clearedAsyncKeysCount = removalList.length;
      } catch {
        for (const key of removalList) {
          try {
            await AsyncStorage.removeItem(key);
            clearedAsyncKeysCount += 1;
          } catch {
            // 忽略单个键删除失败
          }
        }
      }
    }

    if (beforeSnapshot.unsyncedDraftCount > 0) {
      notes.push(`已强制保留 ${beforeSnapshot.unsyncedDraftCount} 条待同步审片草稿与 NAS 凭据`);
    }
  }

  const postSnapshot = await inspectLocalStorageSnapshot();
  const afterAppBytes =
    postSnapshot.totalAppSandboxBytes +
    postSnapshot.asyncStorageTotalBytes +
    postSnapshot.keychainTotalBytes;
  const freedBytes = Math.max(0, beforeAppBytes - afterAppBytes);

  logActionEvent(
    'storage.cleanup.done',
    `存储清理完成（${request.tier}）：释放 ${formatBytesHuman(freedBytes)}`,
    {
      meta: {
        tier: request.tier,
        freedBytes,
        deletedFilesCount: counters.deletedFilesCount,
        clearedAsyncKeysCount,
        skippedLockedFilesCount: counters.skippedLockedFilesCount,
      },
    },
  );

  return {
    tier: request.tier,
    executedAt: Date.now(),
    durationMs: Math.max(0, Date.now() - startedAt),
    beforeAppBytes,
    afterAppBytes,
    freedBytes,
    deletedFilesCount: counters.deletedFilesCount,
    clearedAsyncKeysCount,
    skippedLockedFilesCount: counters.skippedLockedFilesCount,
    notes,
    postSnapshot,
  };
}
