/**
 * 本地存储配额策略、防双重落盘判定、沙盒/键值分类脱敏、LRU 裁剪计划与健康自检纯函数。
 * 约束：零 React Native / expo-* 依赖，零无扩展名相对运行时导入（仅 import type），
 *       供 App 运行时与 node --test 直接共用。
 */
// @ts-ignore TS5097 (node --test ESM requires .ts specifier while tsconfig omits allowImportingTsExtensions)
import { ASYNC_STORAGE_KEYS, type KnownAsyncStorageKey } from '../../constants/storageKeys.ts';
import type {
  AsyncStorageKeyReport,
  CleanupTierId,
  FaceCacheStorageSummary,
  ImageCachePresetMb,
  KeychainSlotReport,
  L3CleanupSelection,
  LocalStorageSnapshot,
  SandboxBucketId,
  ScannedFileSummary,
  StorageBucketReport,
  StorageCachePolicyPrefs,
  StorageFindingSeverity,
  StorageHealthFinding,
  TieredCleanupPlan,
} from './storageTypes';

export const STORAGE_CACHE_POLICY_KEY = ASYNC_STORAGE_KEYS.STORAGE_CACHE_POLICY;

export const IMAGE_CACHE_PRESETS_MB: readonly ImageCachePresetMb[] = [
  128, 256, 512, 1024, 2048, 4096, 8192,
];

export const MIN_IMAGE_CACHE_MB = 32;
export const MAX_IMAGE_CACHE_MB = 8192;
export const LARGE_IMAGE_CACHE_WARNING_MIN_MB = 4096;
export const MAX_IMAGE_CACHE_FILES = 24_576;

export const DEFAULT_STORAGE_CACHE_POLICY: StorageCachePolicyPrefs = {
  maxImageCacheMb: 512,
  autoEnforceOnBackground: true,
  updatedAt: 0,
};

export const IMAGE_CACHE_TLS_DIR_NAME = 'nas-tls-cache';

export const IMAGE_CACHE_ENGINE_DIR_NAMES = [
  'com.hackemist.SDImageCache',
  'image_manager_disk_cache',
  'ExpoImage',
  'com.bumptech.glide',
] as const;

export const IMAGE_CACHE_BUCKET_DIR_NAMES = [
  IMAGE_CACHE_TLS_DIR_NAME,
  ...IMAGE_CACHE_ENGINE_DIR_NAMES,
] as const;

export const IMAGE_CACHE_MAX_SCAN_DEPTH = 6;

const BYTES_PER_MB = 1024 * 1024;
const BYTES_PER_GB = 1024 * 1024 * 1024;
const DEFAULT_ORPHAN_TMP_MAX_AGE_MS = 10 * 60 * 1000;
const KEYCHAIN_BACKUP_WARN_THRESHOLD_BYTES = 1800;
const TEMP_EXPORT_INFO_BYTES = 10 * 1024 * 1024;
const TEMP_EXPORT_WARN_BYTES = 30 * 1024 * 1024;
const TEMP_EXPORT_INFO_FILE_COUNT = 20;
const DEVICE_LOW_WARN_BYTES = 3 * BYTES_PER_GB;
const DEVICE_LOW_DANGER_BYTES = 1 * BYTES_PER_GB;
const LARGE_IMAGE_CACHE_HEADROOM_BYTES = 2 * BYTES_PER_GB;

const L3_REVIEWED_HISTORY_KEYS = new Set([
  'andy_tool_photo_cull_local_reviewed_v2',
  'andy_tool_photo_cull_reviewed_v1',
]);

const L3_BOOKMARK_SCOPE_KEYS = new Set([
  'andy_tool_photo_cull_resume_bookmarks_v1',
  'andy_tool_photo_cull_recent_nas_scopes_v1',
]);

export interface ImageCacheByteBudgets {
  maxTotalBytes: number;
  targetPruneBytes: number;
  iosExpoImageMaxDiskBytes: number;
  tlsCacheSoftMaxBytes: number;
  maxTotalFiles: number;
}

export interface ImageCachePresetSpaceWarning {
  presetMb: number;
  recommendedMb: ImageCachePresetMb;
  requiredBytes: number;
  availableBytes: number;
  message: string;
}

export interface PlanDiskCachePruningInput {
  files: readonly ScannedFileSummary[];
  maxBytes: number;
  targetBytes: number;
  maxFiles: number;
  protectedFileUris?: readonly string[];
  nowMs?: number;
  orphanTmpMaxAgeMs?: number;
}

export interface PlanDiskCachePruningResult {
  toDeleteUris: string[];
  deletedOrphanTmpCount: number;
  deletedDuplicateImgCount: number;
  deletedLruCount: number;
  projectedRemainingBytes: number;
  projectedRemainingFiles: number;
  skippedProtectedCount: number;
}

export interface StorageHealthEvaluationInput {
  deviceTotalBytes: number | null;
  deviceAvailableBytes: number | null;
  policy: StorageCachePolicyPrefs;
  totalImageCacheBytes: number;
  totalImageCacheFiles: number;
  unsyncedDraftCount: number;
  unsyncedDraftBytes: number;
  faceCacheSummary?: FaceCacheStorageSummary;
  buckets: Record<SandboxBucketId, StorageBucketReport>;
  asyncStorageKeys: readonly AsyncStorageKeyReport[];
  keychainSlots: readonly KeychainSlotReport[];
}

export interface StorageHealthEvaluationResult {
  findings: StorageHealthFinding[];
  verifiedContracts: string[];
}

export function clampImageCacheMb(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return DEFAULT_STORAGE_CACHE_POLICY.maxImageCacheMb;
  }
  const rounded = Math.round(raw);
  if (rounded < MIN_IMAGE_CACHE_MB) return MIN_IMAGE_CACHE_MB;
  if (rounded > MAX_IMAGE_CACHE_MB) return MAX_IMAGE_CACHE_MB;
  return rounded;
}

export function sanitizeStorageCachePolicy(raw: unknown): StorageCachePolicyPrefs {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_STORAGE_CACHE_POLICY };
  }
  const obj = raw as Record<string, unknown>;
  const updatedAt =
    typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt) && obj.updatedAt >= 0
      ? Math.round(obj.updatedAt)
      : 0;
  return {
    maxImageCacheMb: clampImageCacheMb(obj.maxImageCacheMb),
    autoEnforceOnBackground:
      typeof obj.autoEnforceOnBackground === 'boolean'
        ? obj.autoEnforceOnBackground
        : DEFAULT_STORAGE_CACHE_POLICY.autoEnforceOnBackground,
    updatedAt,
  };
}

export function computeImageCacheByteBudgets(
  maxImageCacheMb: number,
): ImageCacheByteBudgets {
  const clampedMb = clampImageCacheMb(maxImageCacheMb);
  const maxTotalBytes = clampedMb * BYTES_PER_MB;
  return {
    maxTotalBytes,
    targetPruneBytes: Math.round(0.8 * maxTotalBytes),
    iosExpoImageMaxDiskBytes: Math.round(0.45 * maxTotalBytes),
    tlsCacheSoftMaxBytes: Math.round(0.55 * maxTotalBytes),
    maxTotalFiles: Math.max(1200, Math.min(MAX_IMAGE_CACHE_FILES, Math.round(clampedMb * 3))),
  };
}

/**
 * 评估选择大缓存上限（>= 4 GB）时的设备剩余空间风险。
 * 当剩余空间已知且 `< 所选上限 + 2 GB` 时返回警告与建议降一档的推荐值；否则返回 `null`。
 */
export function evaluateImageCachePresetSpaceWarning(
  presetMb: number,
  deviceAvailableBytes: number | null,
): ImageCachePresetSpaceWarning | null {
  if (
    typeof presetMb !== 'number' ||
    !Number.isFinite(presetMb) ||
    presetMb < LARGE_IMAGE_CACHE_WARNING_MIN_MB
  ) {
    return null;
  }
  if (
    deviceAvailableBytes === null ||
    typeof deviceAvailableBytes !== 'number' ||
    !Number.isFinite(deviceAvailableBytes) ||
    deviceAvailableBytes < 0
  ) {
    return null;
  }
  const clampedMb = clampImageCacheMb(presetMb);
  if (clampedMb < LARGE_IMAGE_CACHE_WARNING_MIN_MB) {
    return null;
  }
  const requiredBytes = clampedMb * BYTES_PER_MB + LARGE_IMAGE_CACHE_HEADROOM_BYTES;
  if (deviceAvailableBytes >= requiredBytes) {
    return null;
  }

  let recommendedMb: ImageCachePresetMb = 2048;
  for (let i = IMAGE_CACHE_PRESETS_MB.length - 1; i >= 0; i -= 1) {
    const candidate = IMAGE_CACHE_PRESETS_MB[i];
    if (candidate < clampedMb) {
      recommendedMb = candidate;
      break;
    }
  }

  const presetLabel =
    clampedMb >= 1024 && clampedMb % 1024 === 0
      ? `${clampedMb / 1024} GB`
      : `${clampedMb} MB`;
  const recommendedLabel =
    recommendedMb >= 1024 && recommendedMb % 1024 === 0
      ? `${recommendedMb / 1024} GB`
      : `${recommendedMb} MB`;

  return {
    presetMb: clampedMb,
    recommendedMb,
    requiredBytes,
    availableBytes: deviceAvailableBytes,
    message: `当前设备剩余空间约 ${formatBytesHuman(deviceAvailableBytes)}，不足以在 ${presetLabel} 缓存上限外保留 2 GB 安全余量（建议至少 ${formatBytesHuman(requiredBytes)}）。建议降为 ${recommendedLabel}。`,
  };
}

export interface CacheLeaseRegistry {
  acquire(key: string, ttlMs?: number, nowMs?: number): () => void;
  getActiveKeys(nowMs?: number): string[];
  hasActiveKey(key: string, nowMs?: number): boolean;
  size(nowMs?: number): number;
  clear(): void;
}

/**
 * 纯内存引用计数 + 安全 TTL 租约注册表，用于保护活跃视图与 Vision 验脸正在读取的缓存文件/键，
 * 避免后台 GC 误删；忘记释放的租约会在 TTL 到期后自动失效。
 */
export function createCacheLeaseRegistry(defaultTtlMs = 30_000): CacheLeaseRegistry {
  interface LeaseToken {
    id: number;
    expiresAt: number;
  }

  let nextId = 1;
  const leases = new Map<string, LeaseToken[]>();

  const pruneExpiredForKey = (key: string, nowMs: number): LeaseToken[] | undefined => {
    const tokens = leases.get(key);
    if (!tokens || tokens.length === 0) {
      leases.delete(key);
      return undefined;
    }
    const live = tokens.filter((token) => token.expiresAt > nowMs);
    if (live.length === 0) {
      leases.delete(key);
      return undefined;
    }
    if (live.length !== tokens.length) {
      leases.set(key, live);
      return live;
    }
    return tokens;
  };

  const pruneAllExpired = (nowMs: number): void => {
    for (const key of leases.keys()) {
      pruneExpiredForKey(key, nowMs);
    }
  };

  return {
    acquire(key: string, ttlMs = defaultTtlMs, nowMs = Date.now()): () => void {
      const normalized = typeof key === 'string' ? key.trim() : '';
      if (!normalized) {
        return () => {};
      }
      const safeTtlMs = Number.isFinite(ttlMs) ? Math.max(0, ttlMs) : defaultTtlMs;
      const tokenId = nextId;
      nextId += 1;
      const token: LeaseToken = {
        id: tokenId,
        expiresAt: nowMs + safeTtlMs,
      };
      const existing = pruneExpiredForKey(normalized, nowMs);
      if (existing) {
        existing.push(token);
      } else {
        leases.set(normalized, [token]);
      }

      let released = false;
      return () => {
        if (released) return;
        released = true;
        const current = leases.get(normalized);
        if (!current) return;
        const remaining = current.filter((item) => item.id !== tokenId);
        if (remaining.length === 0) {
          leases.delete(normalized);
        } else {
          leases.set(normalized, remaining);
        }
      };
    },

    getActiveKeys(nowMs = Date.now()): string[] {
      pruneAllExpired(nowMs);
      return [...leases.keys()];
    },

    hasActiveKey(key: string, nowMs = Date.now()): boolean {
      const normalized = typeof key === 'string' ? key.trim() : '';
      if (!normalized) return false;
      return Boolean(pruneExpiredForKey(normalized, nowMs));
    },

    size(nowMs = Date.now()): number {
      pruneAllExpired(nowMs);
      return leases.size;
    },

    clear(): void {
      leases.clear();
    },
  };
}

/**
 * 防双重落盘：已位于 `file://.../nas-tls-cache/` 的图片只允许走内存缓存，
 * 避免 expo-image / SDImageCache 在磁盘再复制一份 `.img`。
 */
export function resolveImageViewCachePolicy(
  uri: string | null | undefined,
): 'memory' | 'memory-disk' {
  if (typeof uri !== 'string') return 'memory-disk';
  const normalized = uri.trim().toLowerCase();
  if (normalized.startsWith('file://') && normalized.includes('/nas-tls-cache/')) {
    return 'memory';
  }
  return 'memory-disk';
}

/**
 * 预取本地 `nas-tls-cache` 文件时的动作映射：
 * - 若调用方只要求磁盘落盘（`'disk'`），本地已有文件直接跳过；
 * - 若调用方要求 `'memory-disk'`，仅预热内存缓存。
 */
export function resolvePrefetchActionForLocalFile(
  requestedPolicy: 'memory-disk' | 'disk',
): 'skip_already_on_disk' | 'memory_only' {
  return requestedPolicy === 'disk' ? 'skip_already_on_disk' : 'memory_only';
}

export function createEmptyBucketReports(): Record<SandboxBucketId, StorageBucketReport> {
  return {
    image_cache_tls: {
      id: 'image_cache_tls',
      title: 'NAS 加密图片缓存',
      subtitle: '自签名 HTTPS/TLS 通道落盘的缩略图与原图（nas-tls-cache）',
      cleanability: 'L1_safe',
      bytes: 0,
      fileCount: 0,
      orphanTmpCount: 0,
      orphanTmpBytes: 0,
      duplicateImgCount: 0,
      duplicateImgBytes: 0,
      oldestModifiedAt: null,
      newestModifiedAt: null,
      samplePaths: [],
    },
    image_cache_engine: {
      id: 'image_cache_engine',
      title: '图片引擎磁盘缓存',
      subtitle: 'expo-image / SDImageCache / Glide 磁盘缓存',
      cleanability: 'L1_safe',
      bytes: 0,
      fileCount: 0,
      orphanTmpCount: 0,
      orphanTmpBytes: 0,
      duplicateImgCount: 0,
      duplicateImgBytes: 0,
      oldestModifiedAt: null,
      newestModifiedAt: null,
      samplePaths: [],
    },
    face_detect_cache: {
      id: 'face_detect_cache',
      title: '端侧验脸特征索引',
      subtitle: '照片归一化人脸框与闭眼特征缓存（face-detect-cache，命中后切图 0ms 免重算）',
      cleanability: 'L1_safe',
      bytes: 0,
      fileCount: 0,
      orphanTmpCount: 0,
      orphanTmpBytes: 0,
      duplicateImgCount: 0,
      duplicateImgBytes: 0,
      oldestModifiedAt: null,
      newestModifiedAt: null,
      samplePaths: [],
    },
    temp_exports_picker: {
      id: 'temp_exports_picker',
      title: '临时导出与选择器缓存',
      subtitle: '诊断导出包、弹弓导出图及文件/相册选择器临时副本',
      cleanability: 'L1_safe',
      bytes: 0,
      fileCount: 0,
      orphanTmpCount: 0,
      orphanTmpBytes: 0,
      duplicateImgCount: 0,
      duplicateImgBytes: 0,
      oldestModifiedAt: null,
      newestModifiedAt: null,
      samplePaths: [],
    },
    diag_logs: {
      id: 'diag_logs',
      title: '诊断日志与调试快照',
      subtitle: 'app-logs 运行日志及 state-snapshot 调试桥接文件',
      cleanability: 'L2_diag',
      bytes: 0,
      fileCount: 0,
      orphanTmpCount: 0,
      orphanTmpBytes: 0,
      duplicateImgCount: 0,
      duplicateImgBytes: 0,
      oldestModifiedAt: null,
      newestModifiedAt: null,
      samplePaths: [],
    },
    system_runtime_cache: {
      id: 'system_runtime_cache',
      title: '系统运行时缓存',
      subtitle: '系统网络库、WebKit 与 Expo/RN 托管缓存（只读展示）',
      cleanability: 'readonly_system',
      bytes: 0,
      fileCount: 0,
      orphanTmpCount: 0,
      orphanTmpBytes: 0,
      duplicateImgCount: 0,
      duplicateImgBytes: 0,
      oldestModifiedAt: null,
      newestModifiedAt: null,
      samplePaths: [],
    },
    app_documents: {
      id: 'app_documents',
      title: '应用文档目录',
      subtitle: 'Documents 持久文件与本地数据库存储',
      cleanability: 'inspect_manual',
      bytes: 0,
      fileCount: 0,
      orphanTmpCount: 0,
      orphanTmpBytes: 0,
      duplicateImgCount: 0,
      duplicateImgBytes: 0,
      oldestModifiedAt: null,
      newestModifiedAt: null,
      samplePaths: [],
    },
    unknown_files: {
      id: 'unknown_files',
      title: '未归类沙盒残留',
      subtitle: '未命中已知白名单目录的沙盒条目，建议人工核查',
      cleanability: 'inspect_manual',
      bytes: 0,
      fileCount: 0,
      orphanTmpCount: 0,
      orphanTmpBytes: 0,
      duplicateImgCount: 0,
      duplicateImgBytes: 0,
      oldestModifiedAt: null,
      newestModifiedAt: null,
      samplePaths: [],
    },
  };
}

export function classifySandboxTopEntry(
  location: 'cache' | 'document',
  entryName: string,
  isDirectory: boolean,
): SandboxBucketId {
  const clean = entryName.trim();
  const lower = clean.toLowerCase();

  if (lower === 'nas-tls-cache') {
    return 'image_cache_tls';
  }
  if (location === 'cache' && lower === 'face-detect-cache') {
    return 'face_detect_cache';
  }
  if (lower === 'app-logs' || lower === 'logs') {
    return 'diag_logs';
  }
  if (
    lower === 'diag-exports' ||
    lower === 'slingshot-exports' ||
    lower === 'documentpicker' ||
    lower === 'imagepicker' ||
    lower === 'inbox' ||
    lower === 'tmp' ||
    lower === 'temp' ||
    lower === 'exports' ||
    (!isDirectory && (lower.endsWith('.tmp') || lower.endsWith('.part')))
  ) {
    return 'temp_exports_picker';
  }

  if (location === 'document') {
    return 'app_documents';
  }

  if (
    lower === 'com.hackemist.sdimagecache' ||
    lower === 'image_manager_disk_cache' ||
    lower === 'expoimage' ||
    lower === 'com.bumptech.glide' ||
    lower.startsWith('sdimagecache')
  ) {
    return 'image_cache_engine';
  }

  if (
    lower.startsWith('com.apple.') ||
    lower.startsWith('org.reactjs.') ||
    lower.startsWith('io.expo.') ||
    lower.startsWith('expo-') ||
    lower === 'fscacheddata' ||
    lower === 'webkit' ||
    lower === 'httpstorages' ||
    lower === 'httpcache' ||
    lower === 'okhttp' ||
    lower === 'nsurlsessiond' ||
    lower === 'splashboard' ||
    lower === 'snapshots' ||
    lower === 'code_cache' ||
    lower === 'oat' ||
    lower === 'rctasynclocalstorage_v1' ||
    lower === 'cache.db' ||
    lower === 'cache.db-wal' ||
    lower === 'cache.db-shm' ||
    lower === 'profileinstalled' ||
    lower.startsWith('com.changzuozhen.andyphonetool') ||
    lower.startsWith('com.andyphonetool') ||
    (!isDirectory && (lower.endsWith('.sqlite') || lower.endsWith('.sqlite-wal') || lower.endsWith('.sqlite-shm')))
  ) {
    return 'system_runtime_cache';
  }

  return 'unknown_files';
}

function measureUtf8Bytes(value: string): number {
  let bytes = 0;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < value.length) {
      const next = value.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function parseJsonSafe(rawValue: string | null): { ok: boolean; value: unknown } {
  if (rawValue === null) return { ok: true, value: null };
  try {
    return { ok: true, value: JSON.parse(rawValue) as unknown };
  } catch {
    return { ok: false, value: null };
  }
}

function countNestedRecordEntries(value: unknown): { outerCount: number; innerCount: number } {
  if (!isPlainRecord(value)) return { outerCount: 0, innerCount: 0 };
  const outerEntries = Object.entries(value);
  let innerCount = 0;
  for (const [, bucket] of outerEntries) {
    if (isPlainRecord(bucket)) {
      innerCount += Object.keys(bucket).length;
    }
  }
  return { outerCount: outerEntries.length, innerCount };
}

type KnownKeyClassifier = (
  rawValue: string | null,
  bytes: number,
) => Omit<AsyncStorageKeyReport, 'key'>;

/**
 * 编译期穷尽注册表：新增任何 `KnownAsyncStorageKey`（src/constants/storageKeys.ts）时，
 * TypeScript 会强制要求在此补充脱敏分类器，从根源杜绝活跃业务键落入 `unknown_residue` 被 L3 误删。
 */
const KNOWN_ASYNC_KEY_CLASSIFIERS: Record<KnownAsyncStorageKey, KnownKeyClassifier> = {
  andy_tool_photo_cull_local_pending_v2: (rawValue, bytes) => {
    const parsed = parseJsonSafe(rawValue);
    const count = isPlainRecord(parsed.value) ? Object.keys(parsed.value).length : 0;
    return {
      title: '本机相册待结算草稿',
      moduleLabel: '相册整理',
      category: 'protected_drafts',
      bytes,
      itemCount: parsed.ok ? count : null,
      summaryText: parsed.ok ? `${count} 条本机待结算变更` : 'JSON 解析异常，请勿盲目清空',
      parseHealthy: parsed.ok,
      canClearInL3: false,
      protectedReason: '含未提交的本机相册操作草稿，L1–L3 强制保护',
    };
  },

  andy_tool_photo_cull_syno_pending_v2: (rawValue, bytes) => {
    const parsed = parseJsonSafe(rawValue);
    const { outerCount, innerCount } = countNestedRecordEntries(parsed.value);
    return {
      title: 'NAS 待上云星标草稿',
      moduleLabel: '相册整理',
      category: 'protected_drafts',
      bytes,
      itemCount: parsed.ok ? innerCount : null,
      summaryText: parsed.ok
        ? `${outerCount} 个会话源，共 ${innerCount} 条待上云变更`
        : 'JSON 解析异常，请勿盲目清空',
      parseHealthy: parsed.ok,
      canClearInL3: false,
      protectedReason: '含未同步至 NAS 的星标/评分草稿，L1–L3 强制保护',
    };
  },

  andy_tool_photo_cull_syno_pending_tombstones_v1: (rawValue, bytes) => {
    const parsed = parseJsonSafe(rawValue);
    const { outerCount, innerCount } = countNestedRecordEntries(parsed.value);
    const flatCount =
      innerCount > 0
        ? innerCount
        : Array.isArray(parsed.value)
          ? parsed.value.length
          : isPlainRecord(parsed.value)
            ? Object.keys(parsed.value).length
            : 0;
    return {
      title: 'NAS 待同步草稿撤标墓碑',
      moduleLabel: '相册整理',
      category: 'preferences_config',
      bytes,
      itemCount: parsed.ok ? flatCount : null,
      summaryText: parsed.ok
        ? outerCount > 0
          ? `${outerCount} 个会话源，共 ${flatCount} 条防复活撤标记录`
          : `${flatCount} 条防复活撤标记录`
        : 'JSON 解析异常',
      parseHealthy: parsed.ok,
      canClearInL3: false,
      protectedReason: '防止多端云同步时已撤销的星标草稿被旧分片重新覆盖',
    };
  },

  andy_tool_photo_cull_local_reviewed_v2: (rawValue, bytes) => {
    const parsed = parseJsonSafe(rawValue);
    const count = isPlainRecord(parsed.value) ? Object.keys(parsed.value).length : 0;
    return {
      title: '本机相册已审历史 (v2)',
      moduleLabel: '相册整理',
      category: 'cull_history',
      bytes,
      itemCount: parsed.ok ? count : null,
      summaryText: parsed.ok ? `${count} 条本机已审记录` : 'JSON 解析异常',
      parseHealthy: parsed.ok,
      canClearInL3: true,
    };
  },

  andy_tool_photo_cull_reviewed_v1: (rawValue, bytes) => {
    const parsed = parseJsonSafe(rawValue);
    const count = isPlainRecord(parsed.value) ? Object.keys(parsed.value).length : 0;
    return {
      title: '旧版已审历史 (v1)',
      moduleLabel: '相册整理',
      category: 'cull_history',
      bytes,
      itemCount: parsed.ok ? count : null,
      summaryText: parsed.ok ? `${count} 条旧版历史记录` : 'JSON 解析异常',
      parseHealthy: parsed.ok,
      canClearInL3: true,
    };
  },

  andy_tool_photo_cull_resume_bookmarks_v1: (rawValue, bytes) => {
    const parsed = parseJsonSafe(rawValue);
    const count = isPlainRecord(parsed.value) ? Object.keys(parsed.value).length : 0;
    return {
      title: '相册续审断点书签',
      moduleLabel: '相册整理',
      category: 'cull_history',
      bytes,
      itemCount: parsed.ok ? count : null,
      summaryText: parsed.ok ? `${count} 条续审断点书签` : 'JSON 解析异常',
      parseHealthy: parsed.ok,
      canClearInL3: true,
    };
  },

  andy_tool_photo_cull_recent_nas_scopes_v1: (rawValue, bytes) => {
    const parsed = parseJsonSafe(rawValue);
    const count = Array.isArray(parsed.value) ? parsed.value.length : 0;
    return {
      title: '最近浏览的 NAS 范围',
      moduleLabel: '相册整理',
      category: 'cull_history',
      bytes,
      itemCount: parsed.ok ? count : null,
      summaryText: parsed.ok ? `${count} 条最近范围记录（已脱敏）` : 'JSON 解析异常',
      parseHealthy: parsed.ok,
      canClearInL3: true,
    };
  },

  andy_tool_photo_cull_prefs_v1: (rawValue, bytes) => {
    const parsed = parseJsonSafe(rawValue);
    const obj = isPlainRecord(parsed.value) ? parsed.value : null;
    const gestureLabel =
      obj?.gestureMode === 'phoom_up'
        ? '上滑模式'
        : obj?.gestureMode === 'four_way'
          ? '四向手势'
          : '默认';
    const sortLabel =
      obj?.sortOrder === 'oldest'
        ? '最旧优先'
        : obj?.sortOrder === 'newest'
          ? '最新优先'
          : '默认';
    const autoSyncLabel =
      typeof obj?.autoSyncNasRatings === 'boolean'
        ? obj.autoSyncNasRatings
          ? '开'
          : '关'
        : '默认';
    const hasSession = isPlainRecord(obj?.lastSession);
    return {
      title: '相册整理偏好与上下文',
      moduleLabel: '相册整理',
      category: 'preferences_config',
      bytes,
      itemCount: obj ? Object.keys(obj).length : null,
      summaryText: parsed.ok
        ? `手势: ${gestureLabel} · 排序: ${sortLabel} · 自动上云: ${autoSyncLabel} · 含会话源: ${hasSession ? '是' : '否'}`
        : 'JSON 解析异常',
      parseHealthy: parsed.ok,
      canClearInL3: false,
      protectedReason: '保留审片手势、排序与当前会话上下文',
    };
  },

  andy_tool_photo_cull_camera_presets_v1: (rawValue, bytes) => {
    const parsed = parseJsonSafe(rawValue);
    const count = Array.isArray(parsed.value) ? parsed.value.length : 0;
    return {
      title: '相机机型筛选预设',
      moduleLabel: '相册整理',
      category: 'preferences_config',
      bytes,
      itemCount: parsed.ok ? count : null,
      summaryText: parsed.ok ? `${count} 组相机预设` : 'JSON 解析异常',
      parseHealthy: parsed.ok,
      canClearInL3: false,
      protectedReason: '用户自定义相机筛选预设',
    };
  },

  andy_tool_photo_cull_camera_preset_tombstones_v1: (rawValue, bytes) => {
    const parsed = parseJsonSafe(rawValue);
    const count = Array.isArray(parsed.value)
      ? parsed.value.length
      : isPlainRecord(parsed.value)
        ? Object.keys(parsed.value).length
        : 0;
    return {
      title: '相机预设删除同步墓碑',
      moduleLabel: '相册整理',
      category: 'preferences_config',
      bytes,
      itemCount: parsed.ok ? count : null,
      summaryText: parsed.ok ? `${count} 条已删预设同步墓碑` : 'JSON 解析异常',
      parseHealthy: parsed.ok,
      canClearInL3: false,
      protectedReason: '防止多端同步时已删除的相机预设被远端旧分片复活',
    };
  },

  andy_tool_photo_cull_capsules_v1: (rawValue, bytes) => {
    const parsed = parseJsonSafe(rawValue);
    const count = Array.isArray(parsed.value) ? parsed.value.length : 0;
    return {
      title: '快捷筛选胶囊',
      moduleLabel: '相册整理',
      category: 'preferences_config',
      bytes,
      itemCount: parsed.ok ? count : null,
      summaryText: parsed.ok ? `${count} 个快捷筛选胶囊` : 'JSON 解析异常',
      parseHealthy: parsed.ok,
      canClearInL3: false,
      protectedReason: '用户自定义快捷筛选配置',
    };
  },

  andy_tool_photo_cull_time_anchor_v1: (rawValue, bytes) => {
    const parsed = parseJsonSafe(rawValue);
    const obj = isPlainRecord(parsed.value) ? parsed.value : null;
    const anchorCount = Array.isArray(obj?.anchors) ? obj.anchors.length : 0;
    const modeLabel =
      obj?.displayMode === 'anchor_age'
        ? '相对时长/月龄'
        : obj?.displayMode === 'date_only'
          ? '仅拍摄日期'
          : '双显或默认';
    return {
      title: '时间锚点与纪念日基准',
      moduleLabel: '相册整理',
      category: 'preferences_config',
      bytes,
      itemCount: parsed.ok ? anchorCount : null,
      summaryText: parsed.ok
        ? `${anchorCount} 个时间基准锚点（已脱敏） · 显示: ${modeLabel}`
        : 'JSON 解析异常',
      parseHealthy: parsed.ok,
      canClearInL3: false,
      protectedReason: '用户配置的纪念日/成长时间基准锚点，L1–L3 强制保护',
    };
  },

  andy_tool_photo_cull_quality_scan_checkpoint_v1: (rawValue, bytes) => {
    const parsed = parseJsonSafe(rawValue);
    const count = isPlainRecord(parsed.value) ? Object.keys(parsed.value).length : 0;
    return {
      title: '智能初筛扫描断点',
      moduleLabel: '相册整理',
      category: 'preferences_config',
      bytes,
      itemCount: parsed.ok ? count : null,
      summaryText: parsed.ok ? `${count} 个范围初筛续扫断点（已脱敏）` : 'JSON 解析异常',
      parseHealthy: parsed.ok,
      canClearInL3: false,
      protectedReason: '保留大相册智能质量初筛的分批续扫进度',
    };
  },

  andy_tool_photo_cull_quality_false_positives_v1: (rawValue, bytes) => {
    const parsed = parseJsonSafe(rawValue);
    const count = Array.isArray(parsed.value)
      ? parsed.value.length
      : isPlainRecord(parsed.value)
        ? Object.keys(parsed.value).length
        : 0;
    return {
      title: '智能初筛误报白名单',
      moduleLabel: '相册整理',
      category: 'preferences_config',
      bytes,
      itemCount: parsed.ok ? count : null,
      summaryText: parsed.ok ? `已排除 ${count} 张人工确认非废片照片` : 'JSON 解析异常',
      parseHealthy: parsed.ok,
      canClearInL3: false,
      protectedReason: '用户手动排除的初筛误报白名单，避免重复提示疑点',
    };
  },

  andy_tool_photo_cull_quality_engine_v1: (rawValue, bytes) => {
    const clean = rawValue?.trim() ?? '';
    const healthy =
      rawValue === null || clean === 'system' || clean === 'nima' || clean === 'hybrid';
    const engineLabel =
      clean === 'nima'
        ? 'CoreML NIMA 美学模型'
        : clean === 'hybrid'
          ? '混合双引擎'
          : '系统原生视觉';
    return {
      title: '智能初筛评分引擎偏好',
      moduleLabel: '相册整理',
      category: 'preferences_config',
      bytes,
      itemCount: null,
      summaryText: healthy ? `当前引擎: ${engineLabel}` : '引擎枚举值格式异常',
      parseHealthy: healthy,
      canClearInL3: false,
      protectedReason: '智能初筛质量评分引擎选择偏好',
    };
  },

  andy_sync_device_identity_v1: (rawValue, bytes) => {
    const parsed = parseJsonSafe(rawValue);
    const obj = isPlainRecord(parsed.value) ? parsed.value : null;
    const hasDeviceId = typeof obj?.deviceId === 'string' && obj.deviceId.trim().length > 0;
    const hasLabel = typeof obj?.deviceLabel === 'string' && obj.deviceLabel.trim().length > 0;
    return {
      title: '多端同步设备标识',
      moduleLabel: '相册整理',
      category: 'preferences_config',
      bytes,
      itemCount: obj ? Object.keys(obj).length : null,
      summaryText: parsed.ok
        ? `设备 ID 已配置: ${hasDeviceId ? '是' : '否'} · 标签已配置: ${hasLabel ? '是' : '否'}`
        : 'JSON 解析异常',
      parseHealthy: parsed.ok,
      canClearInL3: false,
      protectedReason: '标识本机在 NAS 多端同步目录中的分片文件名，避免产生孤儿分片',
    };
  },

  andy_nas_sync_prefs_meta_v1: (rawValue, bytes) => {
    const parsed = parseJsonSafe(rawValue);
    const count = isPlainRecord(parsed.value) ? Object.keys(parsed.value).length : 0;
    return {
      title: '多端偏好同步版本元数据',
      moduleLabel: '相册整理',
      category: 'preferences_config',
      bytes,
      itemCount: parsed.ok ? count : null,
      summaryText: parsed.ok ? `${count} 个同步配置域时间戳记录` : 'JSON 解析异常',
      parseHealthy: parsed.ok,
      canClearInL3: false,
      protectedReason: '维护多设备偏好 LWW（最后写入胜出）合并时间戳，防止旧配置回滚',
    };
  },

  'andyphonetool.photo_cull.pin_exif_hud.v1': (rawValue, bytes) => {
    const healthy = rawValue === null || rawValue === '1' || rawValue === '0';
    return {
      title: 'EXIF 悬浮信息常驻开关',
      moduleLabel: '相册整理',
      category: 'preferences_config',
      bytes,
      itemCount: null,
      summaryText: !healthy ? '开关值格式异常' : rawValue === '1' ? '常驻显示: 开' : '常驻显示: 关',
      parseHealthy: healthy,
      canClearInL3: false,
      protectedReason: '界面显示偏好',
    };
  },

  'andyphonetool.photo_cull.deck_display_v1': (rawValue, bytes) => {
    const parsed = parseJsonSafe(rawValue);
    const obj = isPlainRecord(parsed.value) ? parsed.value : null;
    const presetLabel =
      obj?.presetId === 'immersive'
        ? '沉浸看图'
        : obj?.presetId === 'professional'
          ? '专业全显'
          : obj?.presetId === 'custom'
            ? '自定义'
            : obj?.presetId === 'balanced'
              ? '均衡审片'
              : '默认';
    const widthLabel =
      obj?.stageWidthMode === 'framed'
        ? '卡片留边'
        : obj?.stageWidthMode === 'full'
          ? '贴边全宽'
          : '默认';
    const fitLabel =
      obj?.imageFit === 'cover'
        ? '铺满裁切'
        : obj?.imageFit === 'smart'
          ? '智能铺满'
          : obj?.imageFit === 'contain'
            ? '完整原图'
            : '默认';
    return {
      title: '审片画布与显示布局偏好',
      moduleLabel: '相册整理',
      category: 'preferences_config',
      bytes,
      itemCount: obj ? Object.keys(obj).length : null,
      summaryText: parsed.ok
        ? `预设: ${presetLabel} · ${widthLabel} · ${fitLabel}`
        : 'JSON 解析异常',
      parseHealthy: parsed.ok,
      canClearInL3: false,
      protectedReason: '用户自定义的审片画布显示与布局偏好',
    };
  },

  'andyphonetool.photo_cull.face_guide_seen.v1': (rawValue, bytes) => {
    const healthy = rawValue === null || rawValue === '1' || rawValue === '0';
    return {
      title: '追脸手势引导已读标记',
      moduleLabel: '相册整理',
      category: 'preferences_config',
      bytes,
      itemCount: null,
      summaryText: !healthy ? '标记值格式异常' : rawValue === '1' ? '已阅读追脸引导' : '尚未阅读',
      parseHealthy: healthy,
      canClearInL3: false,
      protectedReason: '引导状态偏好',
    };
  },

  'andyphonetool.photo_cull.deck_guide_seen.v1': (rawValue, bytes) => {
    const healthy = rawValue === null || rawValue === '1' || rawValue === '0';
    return {
      title: '1x 滑卡舞台手势引导已读标记',
      moduleLabel: '相册整理',
      category: 'preferences_config',
      bytes,
      itemCount: null,
      summaryText: !healthy ? '标记值格式异常' : rawValue === '1' ? '已阅读滑卡手势引导' : '尚未阅读',
      parseHealthy: healthy,
      canClearInL3: false,
      protectedReason: '引导状态偏好',
    };
  },

  andy_nas_server_config_v1: (rawValue, bytes) => {
    const parsed = parseJsonSafe(rawValue);
    const obj = isPlainRecord(parsed.value) ? parsed.value : null;
    const modeLabel =
      obj?.connectionMode === 'quickconnect'
        ? 'QuickConnect'
        : obj?.connectionMode === 'direct'
          ? '直连'
          : '未设置';
    const schemeLabel =
      obj?.scheme === 'http' ? 'HTTP' : obj?.scheme === 'https' ? 'HTTPS' : '默认';
    const spaceLabel =
      obj?.photosSpace === 'personal'
        ? '个人空间'
        : obj?.photosSpace === 'shared'
          ? '共享空间'
          : '默认';
    const hasAccount = typeof obj?.account === 'string' && obj.account.trim().length > 0;
    const fieldCount = obj ? Object.keys(obj).length : 0;
    return {
      title: 'NAS 连接配置（已脱敏）',
      moduleLabel: 'NAS 连接',
      category: 'preferences_config',
      bytes,
      itemCount: parsed.ok ? fieldCount : null,
      summaryText: parsed.ok
        ? `模式: ${modeLabel} · 协议: ${schemeLabel} · 空间: ${spaceLabel} · 账号已配置: ${hasAccount ? '是' : '否'}`
        : 'JSON 解析异常',
      parseHealthy: parsed.ok,
      canClearInL3: false,
      protectedReason: '核心 NAS 服务器连接配置，L1–L3 强制保护',
    };
  },

  'andyphonetool:debug-pill:v1': (rawValue, bytes) => {
    const parsed = parseJsonSafe(rawValue);
    const obj = isPlainRecord(parsed.value) ? parsed.value : null;
    const count = obj ? Object.keys(obj).length : 0;
    const enabledLabel =
      typeof obj?.enabled === 'boolean' ? (obj.enabled ? '开' : '关') : '默认';
    return {
      title: '调试悬浮球偏好',
      moduleLabel: '系统调试',
      category: 'preferences_config',
      bytes,
      itemCount: parsed.ok ? count : null,
      summaryText: parsed.ok ? `悬浮球: ${enabledLabel} · ${count} 个配置项` : 'JSON 解析异常',
      parseHealthy: parsed.ok,
      canClearInL3: false,
      protectedReason: '调试入口显示偏好',
    };
  },

  'andyphonetool:perf-monitor:v1': (rawValue, bytes) => {
    const parsed = parseJsonSafe(rawValue);
    const obj = isPlainRecord(parsed.value) ? parsed.value : null;
    const count = obj ? Object.keys(obj).length : 0;
    const onCount =
      (obj?.liveFpsEnabled === true ? 1 : 0) +
      (obj?.liveSensorsEnabled === true ? 1 : 0) +
      (obj?.telemetryPollingEnabled === true ? 1 : 0);
    return {
      title: '性能监控按需开关偏好',
      moduleLabel: '系统调试',
      category: 'preferences_config',
      bytes,
      itemCount: parsed.ok ? count : null,
      summaryText: parsed.ok
        ? `已开启 ${onCount}/3 项高开销实时监控`
        : 'JSON 解析异常',
      parseHealthy: parsed.ok,
      canClearInL3: false,
      protectedReason: '性能监控开关偏好',
    };
  },

  'andyphonetool:perf-hud:v1': (rawValue, bytes) => {
    const parsed = parseJsonSafe(rawValue);
    const obj = isPlainRecord(parsed.value) ? parsed.value : null;
    const count = obj ? Object.keys(obj).length : 0;
    const enabledLabel =
      typeof obj?.enabled === 'boolean' ? (obj.enabled ? '开' : '关') : '默认';
    const layoutLabel = typeof obj?.layout === 'string' ? obj.layout : '默认';
    return {
      title: '应用内性能 HUD 浮层偏好',
      moduleLabel: '系统调试',
      category: 'preferences_config',
      bytes,
      itemCount: parsed.ok ? count : null,
      summaryText: parsed.ok
        ? `性能 HUD: ${enabledLabel} · 形态: ${layoutLabel}`
        : 'JSON 解析异常',
      parseHealthy: parsed.ok,
      canClearInL3: false,
      protectedReason: '应用内原生透传性能监控 HUD 外观与开关偏好',
    };
  },

  'andyphonetool:tool-hub-prefs:v1': (rawValue, bytes) => {
    const parsed = parseJsonSafe(rawValue);
    const obj = isPlainRecord(parsed.value) ? parsed.value : null;
    const count = obj ? Object.keys(obj).length : 0;
    return {
      title: '工具首页偏好',
      moduleLabel: '首页与网速',
      category: 'preferences_config',
      bytes,
      itemCount: parsed.ok ? count : null,
      summaryText: parsed.ok ? `${count} 个首页偏好项` : 'JSON 解析异常',
      parseHealthy: parsed.ok,
      canClearInL3: false,
      protectedReason: '工具首页布局与置顶偏好',
    };
  },

  andy_net_speed_overlay_prefs_v1: (rawValue, bytes) => {
    const parsed = parseJsonSafe(rawValue);
    const obj = isPlainRecord(parsed.value) ? parsed.value : null;
    const count = obj ? Object.keys(obj).length : 0;
    return {
      title: '网速悬浮窗配置',
      moduleLabel: '首页与网速',
      category: 'preferences_config',
      bytes,
      itemCount: parsed.ok ? count : null,
      summaryText: parsed.ok ? `${count} 个悬浮窗显示配置项` : 'JSON 解析异常',
      parseHealthy: parsed.ok,
      canClearInL3: false,
      protectedReason: '网速悬浮窗显示偏好',
    };
  },

  andy_tool_app_icon_prefs_v1: (rawValue, bytes) => {
    const parsed = parseJsonSafe(rawValue);
    const obj = isPlainRecord(parsed.value) ? parsed.value : null;
    const theme =
      obj?.selectedTheme === 'multitool' ||
      obj?.selectedTheme === 'deck' ||
      obj?.selectedTheme === 'prism' ||
      obj?.selectedTheme === 'dial'
        ? obj.selectedTheme
        : 'dial';
    const debugLabel = obj?.debugInfoMode === true ? '开' : '关';
    return {
      title: '外观与桌面图标偏好',
      moduleLabel: '首页与网速',
      category: 'preferences_config',
      bytes,
      itemCount: obj ? Object.keys(obj).length : null,
      summaryText: parsed.ok
        ? `主题: ${theme} · 调试图标模式: ${debugLabel}`
        : 'JSON 解析异常',
      parseHealthy: parsed.ok,
      canClearInL3: false,
      protectedReason: '用户选择的品牌图标主题与调试图标开关偏好',
    };
  },

  [STORAGE_CACHE_POLICY_KEY]: (rawValue, bytes) => {
    const parsed = parseJsonSafe(rawValue);
    const policy = sanitizeStorageCachePolicy(parsed.value);
    return {
      title: '本地图片缓存配额策略',
      moduleLabel: '本地存储',
      category: 'preferences_config',
      bytes,
      itemCount:
        parsed.ok && isPlainRecord(parsed.value) ? Object.keys(parsed.value).length : null,
      summaryText: parsed.ok
        ? `上限: ${policy.maxImageCacheMb} MB · 后台自动裁剪: ${policy.autoEnforceOnBackground ? '开' : '关'}`
        : 'JSON 解析异常',
      parseHealthy: parsed.ok,
      canClearInL3: false,
      protectedReason: '当前存储配额治理策略',
    };
  },
};

/**
 * 对 AsyncStorage 单个键值做分类、JSON 健康检查与强脱敏摘要生成。
 * 隐私保证：绝不在 `summaryText` 中输出主机名、IP、QuickConnect ID、账号、相册名、路径或原始值。
 */
export function classifyAsyncStorageEntry(
  key: string,
  rawValue: string | null,
): AsyncStorageKeyReport {
  const bytes = rawValue === null ? 0 : measureUtf8Bytes(rawValue);

  if (Object.prototype.hasOwnProperty.call(KNOWN_ASYNC_KEY_CLASSIFIERS, key)) {
    const classifier = KNOWN_ASYNC_KEY_CLASSIFIERS[key as KnownAsyncStorageKey];
    return {
      key,
      ...classifier(rawValue, bytes),
    };
  }

  const trimmed = rawValue?.trim() ?? '';
  const looksLikeJson = trimmed.startsWith('{') || trimmed.startsWith('[');
  const parsed = looksLikeJson ? parseJsonSafe(rawValue) : { ok: true, value: null };
  const count = Array.isArray(parsed.value)
    ? parsed.value.length
    : isPlainRecord(parsed.value)
      ? Object.keys(parsed.value).length
      : null;
  return {
    key,
    title: '未归类键值残留',
    moduleLabel: '未归类残留',
    category: 'unknown_residue',
    bytes,
    itemCount: parsed.ok ? count : null,
    summaryText: parsed.ok
      ? `未在已知键清单内（${bytes} B）`
      : `未归类键且 JSON 解析异常（${bytes} B）`,
    parseHealthy: parsed.ok,
    canClearInL3: true,
  };
}

/**
 * 规划磁盘图片缓存裁剪：
 * 1. 先清理未受保护的超时孤儿 `.tmp` 文件和重复落盘的 `.img` 文件（不受配额是否超限影响）；
 * 2. 若剩余总字节或文件数仍超过 `maxBytes` / `maxFiles`，按最旧 `modifiedAt` 顺序 LRU 淘汰，
 *    直到降回 `targetBytes` 与 `maxFiles` 以内；受保护 URI 始终保留。
 */
export function planDiskCachePruning(
  input: PlanDiskCachePruningInput,
): PlanDiskCachePruningResult {
  const nowMs = input.nowMs ?? Date.now();
  const orphanTmpMaxAgeMs = input.orphanTmpMaxAgeMs ?? DEFAULT_ORPHAN_TMP_MAX_AGE_MS;
  const maxBytes = Math.max(0, input.maxBytes);
  const targetBytes = Math.max(0, Math.min(input.targetBytes, maxBytes));
  const maxFiles = Math.max(0, Math.floor(input.maxFiles));
  const protectedSet = new Set(input.protectedFileUris ?? []);

  const toDeleteUris: string[] = [];
  let deletedOrphanTmpCount = 0;
  let deletedDuplicateImgCount = 0;
  let deletedLruCount = 0;
  let skippedProtectedCount = 0;
  const skippedProtectedUris = new Set<string>();

  const survivors: ScannedFileSummary[] = [];

  for (const file of input.files) {
    const isStaleOrphanTmp =
      file.isOrphanTmp && nowMs - file.modifiedAt >= orphanTmpMaxAgeMs;
    const isProtected = protectedSet.has(file.uri);

    if (isStaleOrphanTmp || file.isDuplicateLocalImg) {
      if (isProtected) {
        if (!skippedProtectedUris.has(file.uri)) {
          skippedProtectedUris.add(file.uri);
          skippedProtectedCount += 1;
        }
        survivors.push(file);
      } else {
        toDeleteUris.push(file.uri);
        if (isStaleOrphanTmp) {
          deletedOrphanTmpCount += 1;
        } else {
          deletedDuplicateImgCount += 1;
        }
      }
    } else {
      survivors.push(file);
    }
  }

  let remainingBytes = survivors.reduce((sum, file) => sum + Math.max(0, file.sizeBytes), 0);
  let remainingFiles = survivors.length;

  if (remainingBytes > maxBytes || remainingFiles > maxFiles) {
    const sorted = [...survivors].sort((a, b) => {
      if (a.modifiedAt !== b.modifiedAt) return a.modifiedAt - b.modifiedAt;
      return a.uri.localeCompare(b.uri);
    });

    for (const file of sorted) {
      if (remainingBytes <= targetBytes && remainingFiles <= maxFiles) {
        break;
      }
      if (protectedSet.has(file.uri)) {
        if (!skippedProtectedUris.has(file.uri)) {
          skippedProtectedUris.add(file.uri);
          skippedProtectedCount += 1;
        }
        continue;
      }
      toDeleteUris.push(file.uri);
      deletedLruCount += 1;
      remainingBytes = Math.max(0, remainingBytes - Math.max(0, file.sizeBytes));
      remainingFiles = Math.max(0, remainingFiles - 1);
    }
  }

  return {
    toDeleteUris,
    deletedOrphanTmpCount,
    deletedDuplicateImgCount,
    deletedLruCount,
    projectedRemainingBytes: remainingBytes,
    projectedRemainingFiles: remainingFiles,
    skippedProtectedCount,
  };
}

const SEVERITY_RANK: Record<StorageFindingSeverity, number> = {
  danger: 0,
  warn: 1,
  info: 2,
};

export function formatBytesHuman(bytes: number): string {
  const safe = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  if (safe < 1024) return `${Math.round(safe)} B`;
  if (safe < BYTES_PER_MB) {
    const kb = safe / 1024;
    return `${kb.toFixed(kb >= 100 ? 0 : 1)} KB`;
  }
  if (safe < BYTES_PER_GB) {
    const mb = safe / BYTES_PER_MB;
    return `${mb.toFixed(mb >= 100 ? 0 : 1)} MB`;
  }
  return `${(safe / BYTES_PER_GB).toFixed(2)} GB`;
}

export function evaluateStorageHealthFindings(
  input: StorageHealthEvaluationInput,
): StorageHealthEvaluationResult {
  const findings: StorageHealthFinding[] = [];
  const verifiedContracts: string[] = [];
  const budgets = computeImageCacheByteBudgets(input.policy.maxImageCacheMb);

  // 1 & 2: Image cache quota
  if (input.totalImageCacheBytes > budgets.maxTotalBytes) {
    const overBytes = input.totalImageCacheBytes - budgets.maxTotalBytes;
    findings.push({
      code: 'IMAGE_CACHE_OVER_LIMIT',
      severity: 'danger',
      title: '本地图片缓存已超出上限',
      detail: `当前缓存占用已超过设定的 ${input.policy.maxImageCacheMb} MB 配额，建议立即按 LRU 裁剪至 80% 安全线。`,
      evidenceText: `${formatBytesHuman(input.totalImageCacheBytes)} / ${input.policy.maxImageCacheMb} MB（超额 ${formatBytesHuman(overBytes)}，共 ${input.totalImageCacheFiles} 个文件）`,
      recommendedAction: 'prune_quota',
      recommendedActionLabel: '裁剪至上限 80%',
    });
  } else if (input.totalImageCacheBytes >= budgets.targetPruneBytes) {
    const pct = Math.round((input.totalImageCacheBytes / budgets.maxTotalBytes) * 100);
    findings.push({
      code: 'IMAGE_CACHE_NEAR_LIMIT',
      severity: 'warn',
      title: '本地图片缓存接近配额上限',
      detail: '缓存水位已达到 80% 预警线，可提前清理最旧缓存或按需调整配额。',
      evidenceText: `${formatBytesHuman(input.totalImageCacheBytes)} / ${input.policy.maxImageCacheMb} MB（${pct}%）`,
      recommendedAction: 'prune_quota',
      recommendedActionLabel: '提前裁剪缓存',
    });
  } else {
    verifiedContracts.push('图片缓存占用处于配额安全区间');
  }

  // 3: Orphan .tmp or duplicate .img files
  const orphanTmpCount =
    input.buckets.image_cache_tls.orphanTmpCount +
    input.buckets.image_cache_engine.orphanTmpCount;
  const orphanTmpBytes =
    input.buckets.image_cache_tls.orphanTmpBytes +
    input.buckets.image_cache_engine.orphanTmpBytes;
  const duplicateImgCount =
    input.buckets.image_cache_tls.duplicateImgCount +
    input.buckets.image_cache_engine.duplicateImgCount;
  const duplicateImgBytes =
    input.buckets.image_cache_tls.duplicateImgBytes +
    input.buckets.image_cache_engine.duplicateImgBytes;

  if (orphanTmpCount > 0 || duplicateImgCount > 0) {
    const parts: string[] = [];
    if (orphanTmpCount > 0) {
      parts.push(`孤儿临时文件 ${orphanTmpCount} 个（${formatBytesHuman(orphanTmpBytes)}）`);
    }
    if (duplicateImgCount > 0) {
      parts.push(`重复落盘 .img ${duplicateImgCount} 个（${formatBytesHuman(duplicateImgBytes)}）`);
    }
    findings.push({
      code: 'IMAGE_CACHE_ORPHAN_OR_DUPLICATE',
      severity: 'warn',
      title: '检测到孤儿临时文件或重复图片缓存',
      detail: '中断下载残留的 .tmp 或引擎重复拷贝的 .img 会白占存储空间，可安全裁剪而不影响热数据。',
      evidenceText: parts.join('；'),
      recommendedAction: 'prune_quota',
      recommendedActionLabel: '清理异常与重复缓存',
    });
  } else {
    verifiedContracts.push('未发现孤儿临时文件或重复落盘图片');
  }

  // 3b: Face detection index cache health & quota
  const faceBucket = input.buckets.face_detect_cache;
  const faceSummary = input.faceCacheSummary;
  const faceMaxBytes = faceSummary?.maxBytes ?? 1572864;
  const faceCorrupt = Boolean(faceSummary?.corrupt);
  const faceOrphanTmpCount = faceBucket.orphanTmpCount;
  const faceBucketOversized = faceBucket.bytes > faceMaxBytes;
  const faceFileOversized = Boolean(faceSummary && faceSummary.fileBytes > faceSummary.maxBytes);

  if (faceCorrupt || faceOrphanTmpCount > 0 || faceBucketOversized || faceFileOversized) {
    const faceEvidenceParts: string[] = [];
    if (faceCorrupt) {
      faceEvidenceParts.push('索引文件结构损坏');
    }
    if (faceOrphanTmpCount > 0) {
      faceEvidenceParts.push(
        `残留临时文件 ${faceOrphanTmpCount} 个（${formatBytesHuman(faceBucket.orphanTmpBytes)}）`,
      );
    }
    if (faceBucketOversized || faceFileOversized) {
      const actualBytes = Math.max(faceBucket.bytes, faceSummary?.fileBytes ?? 0);
      faceEvidenceParts.push(
        `占用 ${formatBytesHuman(actualBytes)} / 上限 ${formatBytesHuman(faceMaxBytes)}`,
      );
    }
    findings.push({
      code: 'FACE_CACHE_CORRUPT_OR_OVERSIZED',
      severity: 'warn',
      title: '端侧验脸特征索引异常或超限',
      detail: '持久化人脸坐标索引出现损坏、残留临时文件或超出配额，建议一键重建索引以恢复 0ms 命中。',
      evidenceText: faceEvidenceParts.join('；'),
      recommendedAction: 'clear_face_cache',
      recommendedActionLabel: '重建验脸索引缓存',
    });
  } else {
    verifiedContracts.push('端侧验脸特征索引结构健康且容量受控');
  }

  // 4: Unsynced cull drafts
  if (input.unsyncedDraftCount > 0) {
    findings.push({
      code: 'UNSYNCED_CULL_DRAFTS',
      severity: 'warn',
      title: '存在受保护的待同步审片草稿',
      detail: '这些草稿尚未提交到本机相册或 NAS 服务端，L1–L3 清理均不会触碰它们。',
      evidenceText: `共 ${input.unsyncedDraftCount} 条待结算/待上云记录（约 ${formatBytesHuman(input.unsyncedDraftBytes)}）`,
      recommendedAction: 'open_photo_cull',
      recommendedActionLabel: '前往相册整理同步',
    });
  } else {
    verifiedContracts.push('相册待结算/待上云草稿已全部清空');
  }

  // 5: Keychain backup drift
  const driftedSlots = input.keychainSlots.filter(
    (slot) =>
      slot.mirrorSyncStatus === 'missing_mirror' ||
      slot.mirrorSyncStatus === 'primary_missing',
  );
  if (driftedSlots.length > 0) {
    const labels = driftedSlots.map((slot) => `${slot.title}（${slot.mirrorSyncStatus === 'missing_mirror' ? '缺镜像' : '缺主存储'}）`);
    findings.push({
      code: 'KEYCHAIN_BACKUP_DRIFT',
      severity: 'warn',
      title: '配置防重装安全备份尚未同步',
      detail: '主配置与系统钥匙串安全备份存在差异，一键同步后可在重装或系统回收缓存时自动无感恢复连接配置。',
      evidenceText: labels.join('；'),
      recommendedAction: 'reconcile_backups',
      recommendedActionLabel: '一键同步安全备份',
    });
  } else if (input.keychainSlots.length > 0) {
    verifiedContracts.push('Keychain 备份镜像与主存储已对齐');
  }

  // 6: Keychain slot near 2KB limit
  const nearLimitSlots = input.keychainSlots.filter((slot) => {
    if (!slot.present || slot.maxRecommendedBytes <= 0) return false;
    const warnThreshold =
      slot.maxRecommendedBytes <= 2048
        ? Math.min(KEYCHAIN_BACKUP_WARN_THRESHOLD_BYTES, Math.round(slot.maxRecommendedBytes * 0.9))
        : Math.round(slot.maxRecommendedBytes * 0.9);
    return slot.bytes >= warnThreshold;
  });
  if (nearLimitSlots.length > 0) {
    findings.push({
      code: 'KEYCHAIN_SLOT_NEAR_2KB',
      severity: 'warn',
      title: 'Keychain 备份槽位接近建议字节上限',
      detail: '部分系统对单条 Keychain/SecureStore 值存在约 2 KB 限制，继续增长可能导致写入失败。',
      evidenceText: nearLimitSlots
        .map((slot) => `${slot.title}：${slot.bytes} / ${slot.maxRecommendedBytes} B`)
        .join('；'),
    });
  } else if (input.keychainSlots.length > 0) {
    verifiedContracts.push('Keychain 各槽位字节数处于安全水位');
  }

  // 7: Temp/export accumulation
  const tempBucket = input.buckets.temp_exports_picker;
  if (
    tempBucket.bytes >= TEMP_EXPORT_INFO_BYTES ||
    tempBucket.fileCount >= TEMP_EXPORT_INFO_FILE_COUNT
  ) {
    findings.push({
      code: 'TEMP_EXPORT_ACCUMULATION',
      severity: tempBucket.bytes >= TEMP_EXPORT_WARN_BYTES ? 'warn' : 'info',
      title: '临时导出与选择器缓存持续累积',
      detail: '诊断导出包、弹弓导出图片及系统选择器临时副本可随 L1 安全清空。',
      evidenceText: `${formatBytesHuman(tempBucket.bytes)}（${tempBucket.fileCount} 个文件）`,
      recommendedAction: 'clean_l1',
      recommendedActionLabel: '执行 L1 安全清理',
    });
  }

  // 8: Corrupt JSON in AsyncStorage
  const corruptKeys = input.asyncStorageKeys.filter((entry) => !entry.parseHealthy);
  if (corruptKeys.length > 0) {
    findings.push({
      code: 'ASYNC_STORAGE_CORRUPT_JSON',
      severity: 'danger',
      title: '检测到键值存储解析异常',
      detail: '以下键的内容不符合预期格式，可能导致对应功能读取失败或回退默认值。',
      evidenceText: corruptKeys.map((entry) => `${entry.moduleLabel}：${entry.key}`).join('；'),
    });
  } else {
    verifiedContracts.push('AsyncStorage 已登记键格式解析健康');
  }

  // 9: Unknown residue (sandbox or AsyncStorage)
  const unknownAsyncKeys = input.asyncStorageKeys.filter(
    (entry) => entry.category === 'unknown_residue',
  );
  const unknownBucket = input.buckets.unknown_files;
  if (
    unknownBucket.bytes > 0 ||
    unknownBucket.fileCount > 0 ||
    unknownAsyncKeys.length > 0
  ) {
    const parts: string[] = [];
    if (unknownBucket.fileCount > 0 || unknownBucket.bytes > 0) {
      parts.push(`沙盒未归类 ${unknownBucket.fileCount} 个文件（${formatBytesHuman(unknownBucket.bytes)}）`);
    }
    if (unknownAsyncKeys.length > 0) {
      parts.push(`未归类键值 ${unknownAsyncKeys.length} 项`);
    }
    findings.push({
      code: 'UNKNOWN_STORAGE_RESIDUE',
      severity: 'info',
      title: '发现未归类沙盒或键值残留',
      detail: '这些条目不在当前已知清单内，可展开明细核查，未归类键值支持在 L3 中按需清理。',
      evidenceText: parts.join('；'),
    });
  } else {
    verifiedContracts.push('未检测到未归类沙盒或键值残留');
  }

  // 10: Device disk low
  if (input.deviceAvailableBytes !== null && input.deviceAvailableBytes >= 0) {
    const ratio =
      input.deviceTotalBytes !== null && input.deviceTotalBytes > 0
        ? input.deviceAvailableBytes / input.deviceTotalBytes
        : null;
    const isDanger =
      input.deviceAvailableBytes < DEVICE_LOW_DANGER_BYTES ||
      (ratio !== null && ratio < 0.05);
    const isWarn =
      input.deviceAvailableBytes < DEVICE_LOW_WARN_BYTES ||
      (ratio !== null && ratio < 0.1);

    if (isDanger || isWarn) {
      const ratioText = ratio !== null ? `（占比 ${(ratio * 100).toFixed(1)}%）` : '';
      findings.push({
        code: 'DEVICE_DISK_LOW',
        severity: isDanger ? 'danger' : 'warn',
        title: '本机剩余磁盘空间偏低',
        detail: '系统可用空间紧张，建议收紧图片缓存上限至 64 MB 紧凑配额并及时裁剪缓存。',
        evidenceText: `可用 ${formatBytesHuman(input.deviceAvailableBytes)}${ratioText}`,
        recommendedAction: 'apply_compact_64mb',
        recommendedActionLabel: '切换 64 MB 紧凑配额',
      });
    } else {
      verifiedContracts.push('本机磁盘可用空间充足');
    }
  }

  findings.sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]);

  return { findings, verifiedContracts };
}

function estimateQuotaPruneFreedBytes(snapshot: LocalStorageSnapshot): number {
  const budgets = computeImageCacheByteBudgets(snapshot.policy.maxImageCacheMb);
  const anomalyBytes =
    snapshot.buckets.image_cache_tls.orphanTmpBytes +
    snapshot.buckets.image_cache_tls.duplicateImgBytes +
    snapshot.buckets.image_cache_engine.orphanTmpBytes +
    snapshot.buckets.image_cache_engine.duplicateImgBytes;
  const remainingAfterAnomaly = Math.max(0, snapshot.totalImageCacheBytes - anomalyBytes);
  const excessBytes =
    remainingAfterAnomaly > budgets.maxTotalBytes
      ? Math.max(0, remainingAfterAnomaly - budgets.targetPruneBytes)
      : 0;
  return Math.min(snapshot.totalImageCacheBytes, anomalyBytes + excessBytes);
}

function estimateSelectedL3AsyncBytes(
  snapshot: LocalStorageSnapshot,
  selection: L3CleanupSelection,
): number {
  let bytes = 0;
  for (const entry of snapshot.asyncStorageKeys) {
    if (!entry.canClearInL3) continue;
    if (selection.clearLocalReviewedHistory && L3_REVIEWED_HISTORY_KEYS.has(entry.key)) {
      bytes += entry.bytes;
    } else if (
      selection.clearResumeBookmarksAndRecentScopes &&
      L3_BOOKMARK_SCOPE_KEYS.has(entry.key)
    ) {
      bytes += entry.bytes;
    } else if (selection.clearUnknownAsyncKeys && entry.category === 'unknown_residue') {
      bytes += entry.bytes;
    }
  }
  return bytes;
}

export function buildTieredCleanupPlans(
  snapshot: LocalStorageSnapshot,
  l3Selection?: Partial<L3CleanupSelection>,
): TieredCleanupPlan[] {
  const selection: L3CleanupSelection = {
    clearLocalReviewedHistory: Boolean(l3Selection?.clearLocalReviewedHistory),
    clearResumeBookmarksAndRecentScopes: Boolean(
      l3Selection?.clearResumeBookmarksAndRecentScopes,
    ),
    clearUnknownAsyncKeys: Boolean(l3Selection?.clearUnknownAsyncKeys),
  };

  const basePreserved: string[] = [
    'NAS 服务器配置与 Keychain 凭据',
    '待结算/待上云审片草稿',
    '手势、相机预设与缓存配额策略',
  ];

  const protectedNote =
    snapshot.unsyncedDraftCount > 0
      ? `检测到 ${snapshot.unsyncedDraftCount} 条待结算/待上云草稿，已强制锁定保护，L1–L3 均不会删除。`
      : undefined;

  const prunePlan: TieredCleanupPlan = {
    tier: 'prune_quota' as CleanupTierId,
    title: '按配额智能裁剪缓存',
    badgeLabel: '智能裁剪',
    riskTone: 'safe',
    estimatedFreedBytes: estimateQuotaPruneFreedBytes(snapshot),
    willClearLabels: ['中断下载残留临时文件', '重复落盘图片缓存', '超出上限的最旧图片缓存'],
    willPreserveLabels: [
      '热缓存与活跃窗口图片',
      '端侧验脸特征索引（配额内保留免重算）',
      '诊断日志与调试快照',
      ...basePreserved,
    ],
    impactSummary: '仅回收残留临时文件与超出配额的最旧图片，当前浏览、审片进度与账号设置零影响。',
    requiresConfirmation: false,
  };

  const l1Plan: TieredCleanupPlan = {
    tier: 'L1',
    title: '无损缓存清理（L1）',
    badgeLabel: '推荐 · 零数据损失',
    riskTone: 'safe',
    estimatedFreedBytes: Math.max(0, snapshot.reclaimableL1Bytes),
    willClearLabels: [
      'NAS 加密图片磁盘缓存',
      '图片渲染引擎磁盘缓存',
      '端侧验脸特征索引缓存',
      '临时导出与选择器副本',
    ],
    willPreserveLabels: ['诊断日志与调试快照', '本地已审历史与续审断点', ...basePreserved],
    impactSummary:
      '不影响任何账号、设置与审片进度；首次重看远端大图或验脸时将自动重新缓存。',
    requiresConfirmation: false,
  };

  const l2Plan: TieredCleanupPlan = {
    tier: 'L2',
    title: '缓存与诊断日志清理（L2）',
    badgeLabel: '含排障日志',
    riskTone: 'moderate',
    estimatedFreedBytes: Math.max(0, snapshot.reclaimableL2Bytes),
    willClearLabels: ['L1 全部图片与临时缓存', '本地运行排障日志', '调试桥接状态快照'],
    willPreserveLabels: ['本地已审历史与续审断点', ...basePreserved],
    impactSummary:
      '同 L1 无损保留全部账号与审片进度，并一并清空本地排障日志（若刚遇到问题需导出反馈，请先导出日志再清理）。',
    requiresConfirmation: true,
  };

  const l3ClearLabels: string[] = ['L2 全部缓存与排障日志'];
  if (selection.clearLocalReviewedHistory) {
    l3ClearLabels.push('本机相册已整理跳过记忆');
  }
  if (selection.clearResumeBookmarksAndRecentScopes) {
    l3ClearLabels.push('续看位置书签与最近目录记录');
  }
  if (selection.clearUnknownAsyncKeys) {
    l3ClearLabels.push('旧版本未识别配置残留');
  }

  const l3PreserveLabels: string[] = [...basePreserved];
  if (!selection.clearLocalReviewedHistory) {
    l3PreserveLabels.push('本机相册已整理历史');
  }
  if (!selection.clearResumeBookmarksAndRecentScopes) {
    l3PreserveLabels.push('续看位置书签与最近目录');
  }
  if (!selection.clearUnknownAsyncKeys) {
    l3PreserveLabels.push('未识别配置残留');
  }

  const l3SelectedBytes = estimateSelectedL3AsyncBytes(snapshot, selection);

  const l3Plan: TieredCleanupPlan = {
    tier: 'L3',
    title: '审片足迹与历史重置（L3）',
    badgeLabel: '需确认 · 可选范围',
    riskTone: 'destructive',
    estimatedFreedBytes: Math.max(0, snapshot.reclaimableL2Bytes + l3SelectedBytes),
    willClearLabels: l3ClearLabels,
    willPreserveLabels: l3PreserveLabels,
    impactSummary:
      '按下方勾选项重置本机相册「已整理过」记忆或续看书签；系统相册原片、待同步草稿与 NAS 凭据始终锁定保护。',
    requiresConfirmation: true,
    blockedNote: protectedNote,
  };

  return [prunePlan, l1Plan, l2Plan, l3Plan];
}
