/**
 * 本地存储透视、图片缓存配额与分级清理的纯 TypeScript 契约类型。
 * 约束：零 React Native / expo-* 运行时依赖，供 App 与 node --test 共用。
 */

export type ImageCachePresetMb = 128 | 256 | 512 | 1024 | 2048 | 4096 | 8192;

export interface StorageCachePolicyPrefs {
  maxImageCacheMb: number;
  autoEnforceOnBackground: boolean;
  updatedAt: number;
}

export type SandboxBucketId =
  | 'image_cache_tls'
  | 'image_cache_engine'
  | 'face_detect_cache'
  | 'geo_timeline_index'
  | 'temp_exports_picker'
  | 'diag_logs'
  | 'system_runtime_cache'
  | 'app_documents'
  | 'unknown_files';

export type CleanupTierId = 'prune_quota' | 'face_cache_only' | 'L1' | 'L2' | 'L3';

export interface ScannedFileSummary {
  uri: string;
  name: string;
  relativePath: string;
  bucketId: SandboxBucketId;
  sizeBytes: number;
  modifiedAt: number;
  isOrphanTmp: boolean;
  isDuplicateLocalImg: boolean;
}

export type BucketCleanability =
  | 'L1_safe'
  | 'L2_diag'
  | 'readonly_system'
  | 'inspect_manual';

export interface StorageBucketReport {
  id: SandboxBucketId;
  title: string;
  subtitle: string;
  cleanability: BucketCleanability;
  bytes: number;
  fileCount: number;
  orphanTmpCount: number;
  orphanTmpBytes: number;
  duplicateImgCount: number;
  duplicateImgBytes: number;
  oldestModifiedAt: number | null;
  newestModifiedAt: number | null;
  samplePaths: string[];
}

export type AsyncStorageCategoryId =
  | 'protected_drafts'
  | 'cull_history'
  | 'preferences_config'
  | 'unknown_residue';

export type AsyncStorageModuleLabel =
  | '相册整理'
  | '时空巡游'
  | 'NAS 连接'
  | '系统调试'
  | '首页与网速'
  | '本地存储'
  | '未归类残留';

export interface AsyncStorageKeyReport {
  key: string;
  title: string;
  moduleLabel: AsyncStorageModuleLabel;
  category: AsyncStorageCategoryId;
  bytes: number;
  itemCount: number | null;
  summaryText: string;
  parseHealthy: boolean;
  canClearInL3: boolean;
  protectedReason?: string;
}

export type KeychainMirrorSyncStatus =
  | 'synced'
  | 'missing_mirror'
  | 'primary_missing'
  | 'not_applicable';

export interface KeychainSlotReport {
  slotKey: string;
  title: string;
  present: boolean;
  bytes: number;
  maxRecommendedBytes: number;
  isBackupMirror: boolean;
  mirrorSyncStatus: KeychainMirrorSyncStatus;
  summaryText: string;
}

export type StorageFindingSeverity = 'info' | 'warn' | 'danger';

export type StorageFindingCode =
  | 'IMAGE_CACHE_OVER_LIMIT'
  | 'IMAGE_CACHE_NEAR_LIMIT'
  | 'IMAGE_CACHE_ORPHAN_OR_DUPLICATE'
  | 'FACE_CACHE_CORRUPT_OR_OVERSIZED'
  | 'UNSYNCED_CULL_DRAFTS'
  | 'KEYCHAIN_BACKUP_DRIFT'
  | 'KEYCHAIN_SLOT_NEAR_2KB'
  | 'TEMP_EXPORT_ACCUMULATION'
  | 'ASYNC_STORAGE_CORRUPT_JSON'
  | 'UNKNOWN_STORAGE_RESIDUE'
  | 'DEVICE_DISK_LOW';

export type StorageRemediationAction =
  | 'prune_quota'
  | 'clear_face_cache'
  | 'clean_l1'
  | 'clean_l2'
  | 'reconcile_backups'
  | 'open_photo_cull'
  | 'apply_compact_64mb';

export interface StorageHealthFinding {
  code: StorageFindingCode;
  severity: StorageFindingSeverity;
  title: string;
  detail: string;
  evidenceText: string;
  recommendedAction?: StorageRemediationAction;
  recommendedActionLabel?: string;
}

export interface FaceCacheStorageSummary {
  exists: boolean;
  fileBytes: number;
  entryCount: number;
  maxEntries: number;
  maxBytes: number;
  localCount: number;
  synologyCount: number;
  corrupt: boolean;
  oldestUpdatedAt: number | null;
  newestUpdatedAt: number | null;
}

export interface LocalStorageSnapshot {
  capturedAt: number;
  scanDurationMs: number;
  platform: 'ios' | 'android' | 'web';
  deviceTotalBytes: number | null;
  deviceAvailableBytes: number | null;
  policy: StorageCachePolicyPrefs;
  totalAppSandboxBytes: number;
  totalImageCacheBytes: number;
  totalImageCacheFiles: number;
  reclaimableL1Bytes: number;
  reclaimableL2Bytes: number;
  reclaimableL3Bytes: number;
  unsyncedDraftCount: number;
  unsyncedDraftBytes: number;
  faceCacheSummary: FaceCacheStorageSummary;
  buckets: Record<SandboxBucketId, StorageBucketReport>;
  asyncStorageTotalBytes: number;
  asyncStorageKeys: AsyncStorageKeyReport[];
  keychainTotalBytes: number;
  keychainSlots: KeychainSlotReport[];
  findings: StorageHealthFinding[];
  verifiedContracts: string[];
}

export interface L3CleanupSelection {
  clearLocalReviewedHistory: boolean;
  clearResumeBookmarksAndRecentScopes: boolean;
  clearUnknownAsyncKeys: boolean;
}

export interface TieredCleanupPlan {
  tier: CleanupTierId;
  title: string;
  badgeLabel: string;
  riskTone: 'safe' | 'moderate' | 'destructive';
  estimatedFreedBytes: number;
  willClearLabels: string[];
  willPreserveLabels: string[];
  impactSummary?: string;
  requiresConfirmation: boolean;
  blockedNote?: string;
}

export interface StorageCleanupRequest {
  tier: CleanupTierId;
  protectedFileUris?: readonly string[];
  l3Selection?: L3CleanupSelection;
}

export interface StorageCleanupReceipt {
  tier: CleanupTierId;
  executedAt: number;
  durationMs: number;
  beforeAppBytes: number;
  afterAppBytes: number;
  freedBytes: number;
  deletedFilesCount: number;
  clearedAsyncKeysCount: number;
  skippedLockedFilesCount: number;
  notes: string[];
  postSnapshot: LocalStorageSnapshot;
}
