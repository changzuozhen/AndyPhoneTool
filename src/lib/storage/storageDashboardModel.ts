/**
 * 本地存储治理中心（storage-center.tsx）的纯视图模型、空间分布与人话说明派生逻辑。
 * 约束：零 React Native / expo-* 运行时依赖，零无扩展名相对运行时导入（仅 import type），
 *       供 App 运行时与 `node --test` 直接共用。
 */
import type { SemanticTone } from '../../constants/designTokens';
import type { ImageCacheByteBudgets } from './storagePolicy';
import type {
  AsyncStorageKeyReport,
  CleanupTierId,
  KeychainMirrorSyncStatus,
  L3CleanupSelection,
  LocalStorageSnapshot,
  StorageBucketReport,
  StorageFindingSeverity,
  TieredCleanupPlan,
} from './storageTypes';

export type StorageDetailTabKey = 'buckets' | 'async' | 'keychain';

export interface L3CleanupOptionSpec {
  key: keyof L3CleanupSelection;
  title: string;
  subtitle: string;
}

/**
 * 面向普通用户的 L3 可选重置项人话说明（隐藏内部存储键名与工程黑话）。
 */
export const L3_CLEANUP_OPTION_SPECS: readonly L3CleanupOptionSpec[] = [
  {
    key: 'clearLocalReviewedHistory',
    title: '重置本机相册「已整理过」的跳过记忆',
    subtitle:
      '清空后，本机相册中曾滑过的照片将重新回到「未审」状态（不影响待删除暂存池与系统相册原片）',
  },
  {
    key: 'clearResumeBookmarksAndRecentScopes',
    title: '清空续看位置书签与最近打开的目录记录',
    subtitle:
      '同步清空防重装安全备份中的进度书签与最近目录列表（完整保留手势、画布布局与相机预设）',
  },
  {
    key: 'clearUnknownAsyncKeys',
    title: '清理旧版本遗留的未识别配置项',
    subtitle: '仅移除当前版本不再使用的历史残留键值，所有现役设置与时间基准均受严格保护',
  },
];

export interface StorageDashboardViewModel {
  totalLocalBytes: number;
  imageCacheBytes: number;
  faceIndexBytes: number;
  geoIndexBytes: number;
  tempAndLogsBytes: number;
  docsAndAsyncBytes: number;
  systemCacheBytes: number;
  unknownBytes: number;
  distributionTotal: number;
  quotaRatio: number;
  quotaTone: Exclude<SemanticTone, 'neutral'>;
  filesOverLimit: boolean;
  isOverPolicy: boolean;
  diskUsedRatio: number | null;
  diskTone: Exclude<SemanticTone, 'neutral'>;
  tieredPlans: TieredCleanupPlan[];
  sortedBuckets: StorageBucketReport[];
  sortedAsyncKeys: AsyncStorageKeyReport[];
  presentKeychainCount: number;
}

export function formatStoragePresetLabel(mb: number): string {
  if (mb >= 1024 && mb % 1024 === 0) {
    return `${mb / 1024} GB`;
  }
  return `${mb} MB`;
}

export function formatStorageShortTimestamp(ts: number | null): string {
  if (!ts || !Number.isFinite(ts)) return '—';
  const d = new Date(ts);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${mi}`;
}

export function resolveFindingSeverityMeta(severity: StorageFindingSeverity): {
  tone: Exclude<SemanticTone, 'neutral'>;
  icon: 'alert-circle-outline' | 'warning-outline' | 'information-circle-outline';
  label: string;
} {
  switch (severity) {
    case 'danger':
      return {
        tone: 'danger',
        icon: 'alert-circle-outline',
        label: '需立即处理',
      };
    case 'warn':
      return {
        tone: 'warm',
        icon: 'warning-outline',
        label: '建议处理',
      };
    default:
      return {
        tone: 'accent',
        icon: 'information-circle-outline',
        label: '提示',
      };
  }
}

export function resolveBucketCleanabilityBadge(
  cleanability: StorageBucketReport['cleanability'],
): {
  label: string;
  tone: SemanticTone;
} {
  switch (cleanability) {
    case 'L1_safe':
      return { label: '无损可清 (L1)', tone: 'success' };
    case 'L2_diag':
      return { label: '排障日志 (L2)', tone: 'warm' };
    case 'readonly_system':
      return { label: '系统托管只读', tone: 'neutral' };
    default:
      return { label: '需人工核查', tone: 'danger' };
  }
}

export function resolveKeychainMirrorBadge(status: KeychainMirrorSyncStatus): {
  label: string;
  tone: SemanticTone;
} {
  switch (status) {
    case 'synced':
      return { label: '安全备份已同步', tone: 'success' };
    case 'missing_mirror':
      return { label: '待写入备份', tone: 'warm' };
    case 'primary_missing':
      return { label: '主配置待恢复', tone: 'danger' };
    default:
      return { label: '独立加密槽位', tone: 'neutral' };
  }
}

export function resolveCleanupTierImpactText(tier: CleanupTierId): string {
  switch (tier) {
    case 'L1':
      return '不影响任何账号、设置与审片进度；首次重看远端大图或验脸时将自动重新缓存。';
    case 'L2':
      return '不影响账号与审片进度，并一并清空本地排障日志（若刚遇到异常需反馈，请先导出日志再清理）。';
    case 'L3':
      return '除清空缓存与日志外，将按下方勾选项重置本机审片历史或进度书签（待同步草稿与 NAS 凭据始终受保护）。';
    default:
      return '仅回收中断残留文件与超出配额的最旧图片，活跃浏览不受影响。';
  }
}

export function buildStorageDashboardViewModel(params: {
  snapshot: LocalStorageSnapshot;
  budgets: ImageCacheByteBudgets;
  allPlans: readonly TieredCleanupPlan[];
}): StorageDashboardViewModel {
  const { snapshot, budgets, allPlans } = params;

  const totalLocalBytes =
    snapshot.totalAppSandboxBytes +
    snapshot.asyncStorageTotalBytes +
    snapshot.keychainTotalBytes;

  const imageCacheBytes =
    (snapshot.buckets.image_cache_tls?.bytes ?? 0) +
    (snapshot.buckets.image_cache_engine?.bytes ?? 0);
  const faceIndexBytes = snapshot.buckets.face_detect_cache?.bytes ?? 0;
  const geoIndexBytes = snapshot.buckets.geo_timeline_index?.bytes ?? 0;
  const tempAndLogsBytes =
    (snapshot.buckets.temp_exports_picker?.bytes ?? 0) +
    (snapshot.buckets.diag_logs?.bytes ?? 0);
  const docsAndAsyncBytes =
    (snapshot.buckets.app_documents?.bytes ?? 0) + snapshot.asyncStorageTotalBytes;
  const systemCacheBytes = snapshot.buckets.system_runtime_cache?.bytes ?? 0;
  const unknownBytes = snapshot.buckets.unknown_files?.bytes ?? 0;
  const distributionTotal = Math.max(
    1,
    imageCacheBytes +
      faceIndexBytes +
      geoIndexBytes +
      tempAndLogsBytes +
      docsAndAsyncBytes +
      systemCacheBytes +
      unknownBytes,
  );

  const quotaRatio =
    budgets.maxTotalBytes > 0 ? snapshot.totalImageCacheBytes / budgets.maxTotalBytes : 0;
  const quotaTone: Exclude<SemanticTone, 'neutral'> =
    quotaRatio > 1 ? 'danger' : quotaRatio >= 0.8 ? 'warm' : 'accent';

  const diskUsedRatio =
    snapshot.deviceTotalBytes &&
    snapshot.deviceAvailableBytes != null &&
    snapshot.deviceTotalBytes > 0
      ? Math.min(
          1,
          Math.max(
            0,
            (snapshot.deviceTotalBytes - snapshot.deviceAvailableBytes) /
              snapshot.deviceTotalBytes,
          ),
        )
      : null;
  const diskTone: Exclude<SemanticTone, 'neutral'> =
    diskUsedRatio != null && diskUsedRatio > 0.9 ? 'danger' : 'warm';

  const tieredPlans = (['L1', 'L2', 'L3'] as const)
    .map((tier) => allPlans.find((p) => p.tier === tier))
    .filter((p): p is TieredCleanupPlan => Boolean(p));

  const sortedBuckets = Object.values(snapshot.buckets).sort((a, b) => b.bytes - a.bytes);
  const sortedAsyncKeys = [...snapshot.asyncStorageKeys].sort((a, b) => b.bytes - a.bytes);
  const presentKeychainCount = snapshot.keychainSlots.filter((s) => s.present).length;

  const filesOverLimit = snapshot.totalImageCacheFiles > budgets.maxTotalFiles;
  const isOverPolicy =
    snapshot.totalImageCacheBytes > budgets.maxTotalBytes || filesOverLimit;

  return {
    totalLocalBytes,
    imageCacheBytes,
    faceIndexBytes,
    geoIndexBytes,
    tempAndLogsBytes,
    docsAndAsyncBytes,
    systemCacheBytes,
    unknownBytes,
    distributionTotal,
    quotaRatio,
    quotaTone,
    filesOverLimit,
    isOverPolicy,
    diskUsedRatio,
    diskTone,
    tieredPlans,
    sortedBuckets,
    sortedAsyncKeys,
    presentKeychainCount,
  };
}
