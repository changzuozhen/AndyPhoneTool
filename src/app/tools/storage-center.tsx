import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { type Href, Stack, useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ResponsiveContainer } from '@/components/ResponsiveContainer';
import { ScreenHeader } from '@/components/ScreenHeader';
import { SectionHeader } from '@/components/SectionHeader';
import { AppLayout, AppTheme, DesignTokens, computeMinTouchHitSlop } from '@/constants/theme';
import { useResponsiveLayout } from '@/lib/responsive/useResponsiveLayout';
import {
  type CacheGcStatus,
  getCacheGcStatus,
  runBackgroundCacheGcNow,
  scheduleBackgroundCacheGc,
  subscribeCacheGcStatus,
} from '@/lib/storage/cacheGcScheduler';
import {
  executeStorageCleanup,
  inspectLocalStorageSnapshot,
  reconcileStorageKeychainMirrors,
  saveStorageCachePolicy,
  subscribeStorageCachePolicy,
} from '@/lib/storage/storageInspector';
import {
  IMAGE_CACHE_PRESETS_MB,
  MAX_IMAGE_CACHE_MB,
  MIN_IMAGE_CACHE_MB,
  buildTieredCleanupPlans,
  clampImageCacheMb,
  computeImageCacheByteBudgets,
  formatBytesHuman,
} from '@/lib/storage/storagePolicy';
import type {
  AsyncStorageKeyReport,
  CleanupTierId,
  KeychainSlotReport,
  L3CleanupSelection,
  LocalStorageSnapshot,
  SandboxBucketId,
  StorageBucketReport,
  StorageCleanupReceipt,
  StorageFindingSeverity,
  StorageHealthFinding,
  StorageRemediationAction,
  TieredCleanupPlan,
} from '@/lib/storage/storageTypes';

type DetailTabKey = 'buckets' | 'async' | 'keychain';

type BannerState = {
  tone: 'success' | 'warn' | 'danger';
  message: string;
};

type PendingConfirmState = {
  tier: 'L2' | 'L3';
  title: string;
  message: string;
  confirmLabel: string;
  l3Selection?: L3CleanupSelection;
};

const MUTED_SYSTEM_BAR_COLOR = '#6B7280';
const UNKNOWN_RESIDUE_BAR_COLOR = '#94A3B8';
const FACE_INDEX_BAR_COLOR = '#A78BFA';
const MONO_FONT = Platform.OS === 'ios' ? 'Menlo' : 'monospace';
const COMPACT_BTN_HIT_SLOP = computeMinTouchHitSlop(32);

function formatPresetLabel(mb: number): string {
  if (mb >= 1024 && mb % 1024 === 0) {
    return `${mb / 1024} GB`;
  }
  return `${mb} MB`;
}

function formatShortTimestamp(ts: number | null): string {
  if (!ts || !Number.isFinite(ts)) return '—';
  const d = new Date(ts);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${mi}`;
}

function getSeverityStyle(severity: StorageFindingSeverity): {
  color: string;
  bg: string;
  border: string;
  badgeBg: string;
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
} {
  switch (severity) {
    case 'danger':
      return {
        color: AppTheme.danger,
        bg: DesignTokens.readOnly.badgeDangerBg,
        border: 'rgba(255,107,107,0.35)',
        badgeBg: DesignTokens.readOnly.badgeDangerBg,
        icon: 'alert-circle-outline',
        label: '高风险',
      };
    case 'warn':
      return {
        color: AppTheme.accentWarm,
        bg: DesignTokens.readOnly.badgeWarmBg,
        border: 'rgba(255,179,71,0.35)',
        badgeBg: DesignTokens.readOnly.badgeWarmBg,
        icon: 'warning-outline',
        label: '需关注',
      };
    default:
      return {
        color: AppTheme.accent,
        bg: DesignTokens.readOnly.badgeAccentBg,
        border: 'rgba(77,163,255,0.32)',
        badgeBg: DesignTokens.readOnly.badgeAccentBg,
        icon: 'information-circle-outline',
        label: '提示',
      };
  }
}

function getCleanabilityBadge(cleanability: StorageBucketReport['cleanability']): {
  label: string;
  color: string;
  bg: string;
} {
  switch (cleanability) {
    case 'L1_safe':
      return {
        label: 'L1 安全可清',
        color: DesignTokens.readOnly.badgeSuccessFg,
        bg: DesignTokens.readOnly.badgeSuccessBg,
      };
    case 'L2_diag':
      return {
        label: 'L2 诊断日志',
        color: DesignTokens.readOnly.badgeWarmFg,
        bg: DesignTokens.readOnly.badgeWarmBg,
      };
    case 'readonly_system':
      return {
        label: '系统托管只读',
        color: DesignTokens.readOnly.badgeNeutralFg,
        bg: DesignTokens.readOnly.badgeNeutralBg,
      };
    default:
      return {
        label: '人工核查',
        color: DesignTokens.readOnly.badgeDangerFg,
        bg: DesignTokens.readOnly.badgeDangerBg,
      };
  }
}

function getMirrorStatusBadge(status: KeychainSlotReport['mirrorSyncStatus']): {
  label: string;
  color: string;
  bg: string;
} {
  switch (status) {
    case 'synced':
      return {
        label: '双写已对齐',
        color: DesignTokens.readOnly.badgeSuccessFg,
        bg: DesignTokens.readOnly.badgeSuccessBg,
      };
    case 'missing_mirror':
      return {
        label: '缺失镜像备份',
        color: DesignTokens.readOnly.badgeWarmFg,
        bg: DesignTokens.readOnly.badgeWarmBg,
      };
    case 'primary_missing':
      return {
        label: '主存储缺失',
        color: DesignTokens.readOnly.badgeDangerFg,
        bg: DesignTokens.readOnly.badgeDangerBg,
      };
    default:
      return {
        label: '独立槽位',
        color: DesignTokens.readOnly.badgeNeutralFg,
        bg: DesignTokens.readOnly.badgeNeutralBg,
      };
  }
}

export default function StorageCenterScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const layout = useResponsiveLayout();

  const [snapshot, setSnapshot] = useState<LocalStorageSnapshot | null>(null);
  const [gcStatus, setGcStatus] = useState<CacheGcStatus>(() => getCacheGcStatus());
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [banner, setBanner] = useState<BannerState | null>(null);
  const [lastReceipt, setLastReceipt] = useState<StorageCleanupReceipt | null>(null);
  const [customMbInput, setCustomMbInput] = useState('256');
  const [detailTab, setDetailTab] = useState<DetailTabKey>('buckets');
  const [expandedBuckets, setExpandedBuckets] = useState<Partial<Record<SandboxBucketId, boolean>>>(
    {},
  );
  const [l3Selection, setL3Selection] = useState<L3CleanupSelection>({
    clearLocalReviewedHistory: false,
    clearResumeBookmarksAndRecentScopes: false,
    clearUnknownAsyncKeys: false,
  });
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirmState | null>(null);

  const bannerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isMountedRef = useRef(true);
  const hasLoadedOnceRef = useRef(false);
  const prevGcRunningRef = useRef<boolean>(gcStatus.running);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (bannerTimerRef.current) {
        clearTimeout(bannerTimerRef.current);
      }
    };
  }, []);

  const showBanner = useCallback((tone: BannerState['tone'], message: string) => {
    if (!isMountedRef.current) return;
    setBanner({ tone, message });
    if (bannerTimerRef.current) {
      clearTimeout(bannerTimerRef.current);
    }
    bannerTimerRef.current = setTimeout(() => {
      if (isMountedRef.current) setBanner(null);
    }, 3400);
  }, []);

  const triggerHaptic = useCallback((type: 'selection' | 'success' | 'warn') => {
    if (Platform.OS === 'web') return;
    if (type === 'selection') {
      Haptics.selectionAsync().catch(() => {});
    } else if (type === 'success') {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    } else {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
    }
  }, []);

  const loadSnapshot = useCallback(
    async (mode: 'initial' | 'refresh' | 'silent' = 'silent') => {
      if (mode === 'initial') setLoading(true);
      if (mode === 'refresh') setRefreshing(true);
      try {
        const snap = await inspectLocalStorageSnapshot();
        if (!isMountedRef.current) return;
        setSnapshot(snap);
        setCustomMbInput(String(snap.policy.maxImageCacheMb));
      } catch (err) {
        const msg = err instanceof Error ? err.message : '扫描本地存储失败';
        showBanner('danger', `扫描失败：${msg}`);
      } finally {
        if (isMountedRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [showBanner],
  );

  useEffect(() => {
    const unsub = subscribeCacheGcStatus((next) => {
      if (!isMountedRef.current) return;
      const wasRunning = prevGcRunningRef.current;
      prevGcRunningRef.current = next.running;
      setGcStatus(next);
      if (wasRunning && !next.running) {
        void loadSnapshot('silent');
      }
    });
    return unsub;
  }, [loadSnapshot]);

  useEffect(() => {
    const unsub = subscribeStorageCachePolicy((nextPolicy) => {
      if (!isMountedRef.current) return;
      setSnapshot((prev) =>
        prev
          ? prev.policy.maxImageCacheMb === nextPolicy.maxImageCacheMb &&
            prev.policy.autoEnforceOnBackground === nextPolicy.autoEnforceOnBackground
            ? prev
            : { ...prev, policy: nextPolicy }
          : prev,
      );
      setCustomMbInput((prev) => {
        const nextStr = String(nextPolicy.maxImageCacheMb);
        return prev === nextStr ? prev : nextStr;
      });
    });
    return unsub;
  }, []);

  useFocusEffect(
    useCallback(() => {
      const mode = hasLoadedOnceRef.current ? 'silent' : 'initial';
      hasLoadedOnceRef.current = true;
      void loadSnapshot(mode);
    }, [loadSnapshot]),
  );

  const runManualPrune = useCallback(async () => {
    if (busyAction) return;
    setBusyAction('prune_quota');
    try {
      const result = await runBackgroundCacheGcNow('manual', {
        force: true,
        useBackgroundTask: true,
      });
      await loadSnapshot('silent');
      if (!isMountedRef.current) return;
      if (!result) {
        triggerHaptic('warn');
        showBanner('warn', '后台缓存裁剪暂不可用，请稍后重试');
        return;
      }
      if (result.skipped) {
        triggerHaptic('selection');
        showBanner(
          'warn',
          result.reason === 'already_running'
            ? '后台清理正在执行中，完成后将自动刷新占用'
            : '当前缓存已在目标水位以内，无需裁剪',
        );
        return;
      }
      triggerHaptic('success');
      if (result.deletedCount > 0) {
        showBanner(
          'success',
          `配额裁剪完成，释放 ${formatBytesHuman(Math.max(0, result.freedBytes))}，删除 ${result.deletedCount} 个文件${result.cancelled ? '（已响应系统中断）' : ''}`,
        );
      } else {
        showBanner('warn', '当前缓存已低于目标水位，无需裁剪');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '执行裁剪失败';
      triggerHaptic('warn');
      showBanner('danger', `清理失败：${msg}`);
    } finally {
      if (isMountedRef.current) setBusyAction(null);
    }
  }, [busyAction, loadSnapshot, showBanner, triggerHaptic]);

  const runCleanup = useCallback(
    async (tier: CleanupTierId, overrideL3?: L3CleanupSelection) => {
      if (tier === 'prune_quota') {
        void runManualPrune();
        return;
      }
      if (busyAction) return;
      setBusyAction(tier);
      setPendingConfirm(null);
      try {
        const receipt = await executeStorageCleanup({
          tier,
          l3Selection: tier === 'L3' ? (overrideL3 ?? l3Selection) : undefined,
        });
        if (!isMountedRef.current) return;
        setLastReceipt(receipt);
        setSnapshot(receipt.postSnapshot);
        setCustomMbInput(String(receipt.postSnapshot.policy.maxImageCacheMb));
        triggerHaptic('success');
        const freedLabel = formatBytesHuman(Math.max(0, receipt.freedBytes));
        const tierLabel =
          tier === 'face_cache_only' ? '验脸缓存清理' : `${tier} 清理`;
        showBanner(
          'success',
          `${tierLabel}完成，释放 ${freedLabel}，删除 ${receipt.deletedFilesCount} 个文件`,
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : '执行清理失败';
        triggerHaptic('warn');
        showBanner('danger', `清理失败：${msg}`);
      } finally {
        if (isMountedRef.current) setBusyAction(null);
      }
    },
    [busyAction, l3Selection, runManualPrune, showBanner, triggerHaptic],
  );

  const requestCleanupWithConfirm = useCallback(
    (plan: TieredCleanupPlan) => {
      if (
        plan.tier === 'prune_quota' ||
        plan.tier === 'face_cache_only' ||
        plan.tier === 'L1'
      ) {
        void runCleanup(plan.tier);
        return;
      }
      if (plan.tier === 'L3') {
        const hasAnySelected =
          l3Selection.clearLocalReviewedHistory ||
          l3Selection.clearResumeBookmarksAndRecentScopes ||
          l3Selection.clearUnknownAsyncKeys;
        if (!hasAnySelected) {
          showBanner('warn', '请先在 L3 卡片中勾选至少一项要清理的可选记录');
          return;
        }
      }

      const title =
        plan.tier === 'L2' ? '确认执行 L2 诊断与缓存清理？' : '确认执行 L3 深度清理？';
      const detailLines = [
        `预计释放：${formatBytesHuman(plan.estimatedFreedBytes)}`,
        `清理范围：${plan.willClearLabels.join('、')}`,
        `受保护保留：${plan.willPreserveLabels.join('、')}`,
      ];
      const message = detailLines.join('\n');
      const confirmLabel = plan.tier === 'L2' ? '确认执行 L2' : '确认执行 L3';

      if (Platform.OS === 'web') {
        setPendingConfirm({
          tier: plan.tier,
          title,
          message,
          confirmLabel,
          l3Selection: plan.tier === 'L3' ? { ...l3Selection } : undefined,
        });
        return;
      }

      Alert.alert(title, message, [
        { text: '取消', style: 'cancel' },
        {
          text: confirmLabel,
          style: plan.tier === 'L3' ? 'destructive' : 'default',
          onPress: () => {
            void runCleanup(plan.tier, plan.tier === 'L3' ? l3Selection : undefined);
          },
        },
      ]);
    },
    [l3Selection, runCleanup, showBanner],
  );

  const handleApplyQuotaMb = useCallback(
    async (rawMb: number) => {
      if (!snapshot || busyAction) return;
      const clampedMb = clampImageCacheMb(rawMb);
      setBusyAction('policy');
      try {
        const updatedPolicy = await saveStorageCachePolicy({ maxImageCacheMb: clampedMb });
        const nextBudget = computeImageCacheByteBudgets(updatedPolicy.maxImageCacheMb);
        if (!isMountedRef.current) return;
        setCustomMbInput(String(updatedPolicy.maxImageCacheMb));
        setSnapshot((prev) => (prev ? { ...prev, policy: updatedPolicy } : prev));

        const exceedsNewPolicy =
          snapshot.totalImageCacheBytes > nextBudget.maxTotalBytes ||
          snapshot.totalImageCacheFiles > nextBudget.maxTotalFiles;

        scheduleBackgroundCacheGc('policy_update', {
          useBackgroundTask: true,
          maxImageCacheMb: updatedPolicy.maxImageCacheMb,
        });

        triggerHaptic('selection');
        showBanner(
          'success',
          exceedsNewPolicy
            ? `上限已设为 ${formatPresetLabel(updatedPolicy.maxImageCacheMb)}，正在后台自动回收超额缓存（不影响正常使用）`
            : `图片缓存上限已更新为 ${formatPresetLabel(updatedPolicy.maxImageCacheMb)}`,
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : '更新配额失败';
        showBanner('danger', `配额更新失败：${msg}`);
      } finally {
        if (isMountedRef.current) setBusyAction(null);
      }
    },
    [busyAction, showBanner, snapshot, triggerHaptic],
  );

  const handleSubmitCustomMb = useCallback(() => {
    const parsed = Number.parseInt(customMbInput.trim(), 10);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      showBanner('warn', `请输入 ${MIN_IMAGE_CACHE_MB}–${MAX_IMAGE_CACHE_MB} 之间的有效整数 MB`);
      return;
    }
    const clamped = clampImageCacheMb(parsed);
    if (clamped !== parsed) {
      showBanner(
        'warn',
        `输入超出范围，已自动约束为 ${clamped} MB（允许 ${MIN_IMAGE_CACHE_MB}–${MAX_IMAGE_CACHE_MB} MB）`,
      );
    }
    void handleApplyQuotaMb(clamped);
  }, [customMbInput, handleApplyQuotaMb, showBanner]);

  const handleToggleAutoEnforce = useCallback(
    async (next: boolean) => {
      if (busyAction) return;
      setBusyAction('policy_toggle');
      try {
        const updated = await saveStorageCachePolicy({ autoEnforceOnBackground: next });
        if (!isMountedRef.current) return;
        setSnapshot((prev) => (prev ? { ...prev, policy: updated } : prev));
        if (next) {
          scheduleBackgroundCacheGc('policy_update', { useBackgroundTask: true });
        }
        triggerHaptic('selection');
        showBanner(
          'success',
          next ? '已开启切入后台时自动裁剪超额缓存' : '已关闭切入后台自动裁剪',
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : '切换失败';
        showBanner('danger', `设置更新失败：${msg}`);
      } finally {
        if (isMountedRef.current) setBusyAction(null);
      }
    },
    [busyAction, showBanner, triggerHaptic],
  );

  const handleReconcileKeychain = useCallback(async () => {
    if (busyAction) return;
    setBusyAction('reconcile');
    try {
      const result = await reconcileStorageKeychainMirrors();
      const refreshed = await inspectLocalStorageSnapshot();
      if (!isMountedRef.current) return;
      setSnapshot(refreshed);
      triggerHaptic('success');
      const syncedLabels: string[] = [];
      if (result.syncedNasConfig) syncedLabels.push('NAS 配置镜像');
      if (result.syncedCullContext) syncedLabels.push('相册整理上下文镜像');
      showBanner(
        'success',
        syncedLabels.length > 0
          ? `已完成对齐：${syncedLabels.join('、')}`
          : '双写备份已处于一致状态，无需额外写入',
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : '对齐钥匙串镜像失败';
      showBanner('danger', `对齐失败：${msg}`);
    } finally {
      if (isMountedRef.current) setBusyAction(null);
    }
  }, [busyAction, showBanner, triggerHaptic]);

  const handleFindingAction = useCallback(
    (action: StorageRemediationAction) => {
      switch (action) {
        case 'prune_quota':
          void runCleanup('prune_quota');
          break;
        case 'clear_face_cache':
          void runCleanup('face_cache_only');
          break;
        case 'clean_l1':
          void runCleanup('L1');
          break;
        case 'clean_l2': {
          const l2Plan = snapshot
            ? buildTieredCleanupPlans(snapshot, l3Selection).find((p) => p.tier === 'L2')
            : null;
          if (l2Plan) {
            requestCleanupWithConfirm(l2Plan);
          } else {
            void runCleanup('L2');
          }
          break;
        }
        case 'reconcile_backups':
          void handleReconcileKeychain();
          break;
        case 'open_photo_cull':
          router.push('/tools/photo-cull');
          break;
        case 'apply_compact_64mb':
          void handleApplyQuotaMb(64);
          break;
      }
    },
    [
      handleApplyQuotaMb,
      handleReconcileKeychain,
      l3Selection,
      requestCleanupWithConfirm,
      router,
      runCleanup,
      snapshot,
    ],
  );

  const toggleBucketExpand = useCallback((id: SandboxBucketId) => {
    setExpandedBuckets((prev) => ({ ...prev, [id]: !prev[id] }));
  }, []);

  const derived = useMemo(() => {
    if (!snapshot) return null;
    const budgets = computeImageCacheByteBudgets(snapshot.policy.maxImageCacheMb);
    const totalLocalBytes =
      snapshot.totalAppSandboxBytes +
      snapshot.asyncStorageTotalBytes +
      snapshot.keychainTotalBytes;

    const imageCacheBytes =
      (snapshot.buckets.image_cache_tls?.bytes ?? 0) +
      (snapshot.buckets.image_cache_engine?.bytes ?? 0);
    const faceIndexBytes = snapshot.buckets.face_detect_cache?.bytes ?? 0;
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
        tempAndLogsBytes +
        docsAndAsyncBytes +
        systemCacheBytes +
        unknownBytes,
    );

    const quotaRatio =
      budgets.maxTotalBytes > 0 ? snapshot.totalImageCacheBytes / budgets.maxTotalBytes : 0;
    const quotaColor =
      quotaRatio > 1
        ? AppTheme.danger
        : quotaRatio >= 0.8
          ? AppTheme.accentWarm
          : AppTheme.accent;

    const diskUsedRatio =
      snapshot.deviceTotalBytes &&
      snapshot.deviceAvailableBytes != null &&
      snapshot.deviceTotalBytes > 0
        ? Math.min(
            1,
            Math.max(0, (snapshot.deviceTotalBytes - snapshot.deviceAvailableBytes) / snapshot.deviceTotalBytes),
          )
        : null;

    const allPlans = buildTieredCleanupPlans(snapshot, l3Selection);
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
      budgets,
      filesOverLimit,
      isOverPolicy,
      totalLocalBytes,
      imageCacheBytes,
      faceIndexBytes,
      tempAndLogsBytes,
      docsAndAsyncBytes,
      systemCacheBytes,
      unknownBytes,
      distributionTotal,
      quotaRatio,
      quotaColor,
      diskUsedRatio,
      tieredPlans,
      sortedBuckets,
      sortedAsyncKeys,
      presentKeychainCount,
    };
  }, [l3Selection, snapshot]);

  const isBusy = busyAction !== null;

  return (
    <View style={styles.root}>
      <Stack.Screen options={{ headerShown: false }} />
      <ScreenHeader
        title="本地存储与缓存治理"
        onBack={() => router.back()}
        rightSlot={
          <View style={styles.headerActions}>
            <Pressable
              style={({ pressed }) => [styles.headerIconBtn, pressed && styles.pressed]}
              onPress={() => router.push('/settings' as Href)}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="打开全局设置"
            >
              <Ionicons name="settings-outline" size={20} color={AppTheme.textPrimary} />
            </Pressable>
            <Pressable
              style={({ pressed }) => [styles.headerIconBtn, pressed && styles.pressed]}
              onPress={() => void loadSnapshot('refresh')}
              disabled={refreshing || isBusy}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="重新扫描本地存储"
            >
              {refreshing ? (
                <ActivityIndicator size="small" color={AppTheme.accent} />
              ) : (
                <Ionicons name="refresh-outline" size={20} color={AppTheme.textPrimary} />
              )}
            </Pressable>
          </View>
        }
      />

      {banner ? (
        <ResponsiveContainer maxWidth={1080} style={styles.bannerOuter}>
          <View
            style={[
              styles.banner,
              banner.tone === 'success'
                ? styles.bannerSuccess
                : banner.tone === 'warn'
                  ? styles.bannerWarn
                  : styles.bannerDanger,
            ]}
          >
            <Ionicons
              name={
                banner.tone === 'success'
                  ? 'checkmark-circle-outline'
                  : banner.tone === 'warn'
                    ? 'warning-outline'
                    : 'alert-circle-outline'
              }
              size={16}
              color={
                banner.tone === 'success'
                  ? AppTheme.success
                  : banner.tone === 'warn'
                    ? AppTheme.accentWarm
                    : AppTheme.danger
              }
            />
            <Text
              style={[
                styles.bannerText,
                {
                  color:
                    banner.tone === 'success'
                      ? AppTheme.success
                      : banner.tone === 'warn'
                        ? AppTheme.accentWarm
                        : AppTheme.danger,
                },
              ]}
            >
              {banner.message}
            </Text>
          </View>
        </ResponsiveContainer>
      ) : null}

      {pendingConfirm ? (
        <ResponsiveContainer maxWidth={1080} style={styles.bannerOuter}>
          <View style={styles.inlineConfirmCard}>
            <Text style={styles.inlineConfirmTitle}>{pendingConfirm.title}</Text>
            <Text style={styles.inlineConfirmBody}>{pendingConfirm.message}</Text>
            <View style={styles.inlineConfirmActions}>
              <Pressable
                style={({ pressed }) => [styles.inlineCancelBtn, pressed && styles.pressed]}
                hitSlop={COMPACT_BTN_HIT_SLOP}
                accessibilityRole="button"
                accessibilityLabel="取消清理"
                onPress={() => setPendingConfirm(null)}
              >
                <Text style={styles.inlineCancelText}>取消</Text>
              </Pressable>
              <Pressable
                style={({ pressed }) => [
                  styles.inlineProceedBtn,
                  pendingConfirm.tier === 'L3'
                    ? { backgroundColor: AppTheme.danger }
                    : { backgroundColor: AppTheme.accentWarm },
                  pressed && styles.pressed,
                ]}
                hitSlop={COMPACT_BTN_HIT_SLOP}
                accessibilityRole="button"
                accessibilityLabel={pendingConfirm.confirmLabel}
                onPress={() =>
                  void runCleanup(pendingConfirm.tier, pendingConfirm.l3Selection)
                }
              >
                <Text style={styles.inlineProceedText}>{pendingConfirm.confirmLabel}</Text>
              </Pressable>
            </View>
          </View>
        </ResponsiveContainer>
      ) : null}

      <ScrollView
        contentContainerStyle={[
          styles.scrollContent,
          { paddingBottom: insets.bottom + 36 },
        ]}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => void loadSnapshot('refresh')}
            tintColor={AppTheme.accent}
            colors={[AppTheme.accent]}
          />
        }
      >
        <ResponsiveContainer maxWidth={1080} style={styles.body}>
          {loading && !snapshot ? (
            <View style={styles.loadingCard}>
              <ActivityIndicator size="large" color={AppTheme.accent} />
              <Text style={styles.loadingTitle}>正在扫描沙盒目录、键值存储与钥匙串槽位…</Text>
              <Text style={styles.loadingSub}>
                所有扫描仅读取元数据与字节数，不会读取或上传密码/Token 明文
              </Text>
            </View>
          ) : !snapshot || !derived ? (
            <View style={styles.loadingCard}>
              <Ionicons name="alert-circle-outline" size={28} color={AppTheme.danger} />
              <Text style={styles.loadingTitle}>暂时无法获取存储快照</Text>
              <Pressable
                style={({ pressed }) => [styles.primaryActionBtn, pressed && styles.pressed]}
                accessibilityRole="button"
                accessibilityLabel="重试扫描"
                onPress={() => void loadSnapshot('initial')}
              >
                <Text style={styles.primaryActionBtnText}>重试扫描</Text>
              </Pressable>
            </View>
          ) : (
            <>
              {/* 1. 总览与空间分布卡片 */}
              <View style={styles.section}>
                <View style={styles.sectionTopRow}>
                  <SectionHeader title="总览与空间分布" />
                  <View style={styles.scanMetaRow}>
                    <Text style={styles.scanMetaText}>
                      耗时 {snapshot.scanDurationMs} ms · {snapshot.platform.toUpperCase()}
                    </Text>
                    <Pressable
                      style={({ pressed }) => [styles.rescanBtn, pressed && styles.pressed]}
                      onPress={() => void loadSnapshot('refresh')}
                      disabled={refreshing || isBusy}
                    >
                      <Ionicons name="refresh-outline" size={13} color={AppTheme.accent} />
                      <Text style={styles.rescanBtnText}>重新扫描</Text>
                    </Pressable>
                  </View>
                </View>

                <View
                  style={[
                    styles.kpiGrid,
                    layout.isExpanded && styles.kpiGridExpanded,
                  ]}
                >
                  <MetricTile
                    label="应用本地总占用"
                    primary={formatBytesHuman(derived.totalLocalBytes)}
                    sub={`沙盒 ${formatBytesHuman(snapshot.totalAppSandboxBytes)} · 键值 ${formatBytesHuman(snapshot.asyncStorageTotalBytes)} · 钥匙串 ${formatBytesHuman(snapshot.keychainTotalBytes)}`}
                    accentColor={AppTheme.textPrimary}
                    expanded={layout.isExpanded}
                  />
                  <MetricTile
                    label="其中图片缓存"
                    primary={formatBytesHuman(snapshot.totalImageCacheBytes)}
                    sub={`上限 ${formatBytesHuman(derived.budgets.maxTotalBytes)} · ${snapshot.totalImageCacheFiles} / ${derived.budgets.maxTotalFiles} 个文件`}
                    accentColor={derived.quotaColor}
                    barRatio={Math.min(1, derived.quotaRatio)}
                    barColor={derived.quotaColor}
                    expanded={layout.isExpanded}
                  />
                  <MetricTile
                    label="可安全释放 L1"
                    primary={formatBytesHuman(snapshot.reclaimableL1Bytes)}
                    sub={`含 L2 可释放 ${formatBytesHuman(snapshot.reclaimableL2Bytes)}`}
                    accentColor={AppTheme.success}
                    expanded={layout.isExpanded}
                  />
                  <MetricTile
                    label="本机剩余 / 总磁盘"
                    primary={
                      snapshot.deviceAvailableBytes != null
                        ? formatBytesHuman(snapshot.deviceAvailableBytes)
                        : '—'
                    }
                    sub={
                      snapshot.deviceTotalBytes != null
                        ? `总容量 ${formatBytesHuman(snapshot.deviceTotalBytes)}`
                        : '当前环境不可读取设备磁盘信息'
                    }
                    accentColor={
                      derived.diskUsedRatio != null && derived.diskUsedRatio > 0.9
                        ? AppTheme.danger
                        : AppTheme.accentWarm
                    }
                    barRatio={derived.diskUsedRatio}
                    barColor={
                      derived.diskUsedRatio != null && derived.diskUsedRatio > 0.9
                        ? AppTheme.danger
                        : AppTheme.accentWarm
                    }
                    expanded={layout.isExpanded}
                  />
                </View>

                <View style={styles.card}>
                  <View style={styles.cardPad}>
                    <View style={styles.distHeader}>
                      <Text style={styles.cardTitle}>本地空间构成比例</Text>
                      <Text style={styles.cardSubMeta}>
                        {formatBytesHuman(derived.totalLocalBytes)}
                      </Text>
                    </View>
                    <View style={styles.stackedBar}>
                      {derived.imageCacheBytes > 0 ? (
                        <View
                          style={[
                            styles.stackedSeg,
                            {
                              flex: derived.imageCacheBytes / derived.distributionTotal,
                              backgroundColor: AppTheme.accent,
                            },
                          ]}
                        />
                      ) : null}
                      {derived.faceIndexBytes > 0 ? (
                        <View
                          style={[
                            styles.stackedSeg,
                            {
                              flex: derived.faceIndexBytes / derived.distributionTotal,
                              backgroundColor: FACE_INDEX_BAR_COLOR,
                            },
                          ]}
                        />
                      ) : null}
                      {derived.tempAndLogsBytes > 0 ? (
                        <View
                          style={[
                            styles.stackedSeg,
                            {
                              flex: derived.tempAndLogsBytes / derived.distributionTotal,
                              backgroundColor: AppTheme.accentWarm,
                            },
                          ]}
                        />
                      ) : null}
                      {derived.docsAndAsyncBytes > 0 ? (
                        <View
                          style={[
                            styles.stackedSeg,
                            {
                              flex: derived.docsAndAsyncBytes / derived.distributionTotal,
                              backgroundColor: AppTheme.success,
                            },
                          ]}
                        />
                      ) : null}
                      {derived.systemCacheBytes > 0 ? (
                        <View
                          style={[
                            styles.stackedSeg,
                            {
                              flex: derived.systemCacheBytes / derived.distributionTotal,
                              backgroundColor: MUTED_SYSTEM_BAR_COLOR,
                            },
                          ]}
                        />
                      ) : null}
                      {derived.unknownBytes > 0 ? (
                        <View
                          style={[
                            styles.stackedSeg,
                            {
                              flex: derived.unknownBytes / derived.distributionTotal,
                              backgroundColor: UNKNOWN_RESIDUE_BAR_COLOR,
                            },
                          ]}
                        />
                      ) : null}
                    </View>

                    <View style={styles.legendGrid}>
                      <LegendItem
                        color={AppTheme.accent}
                        label="图片缓存"
                        value={formatBytesHuman(derived.imageCacheBytes)}
                      />
                      <LegendItem
                        color={FACE_INDEX_BAR_COLOR}
                        label="端侧验脸索引"
                        value={formatBytesHuman(derived.faceIndexBytes)}
                      />
                      <LegendItem
                        color={AppTheme.accentWarm}
                        label="临时导出与日志"
                        value={formatBytesHuman(derived.tempAndLogsBytes)}
                      />
                      <LegendItem
                        color={AppTheme.success}
                        label="文档与键值存储"
                        value={formatBytesHuman(derived.docsAndAsyncBytes)}
                      />
                      <LegendItem
                        color={MUTED_SYSTEM_BAR_COLOR}
                        label="系统运行时缓存"
                        value={formatBytesHuman(derived.systemCacheBytes)}
                      />
                      {derived.unknownBytes > 0 ? (
                        <LegendItem
                          color={UNKNOWN_RESIDUE_BAR_COLOR}
                          label="未归类文件"
                          value={formatBytesHuman(derived.unknownBytes)}
                        />
                      ) : null}
                    </View>
                  </View>
                </View>
              </View>

              {/* 2. 问题暴露与一致性自检 */}
              <View style={styles.section}>
                <SectionHeader title="问题暴露与一致性自检" />
                <View style={styles.card}>
                  <View style={styles.cardPad}>
                    {snapshot.findings.length === 0 ? (
                      <View style={styles.allCleanBanner}>
                        <Ionicons
                          name="shield-checkmark-outline"
                          size={18}
                          color={AppTheme.success}
                        />
                        <View style={{ flex: 1, gap: 2 }}>
                          <Text style={styles.allCleanTitle}>未发现存储异常或配额越界</Text>
                          <Text style={styles.allCleanSub}>
                            已检查缓存上限、孤儿临时文件、双份缓存、未同步草稿、钥匙串镜像与 JSON 完整性。
                          </Text>
                        </View>
                      </View>
                    ) : (
                      <View style={styles.findingsList}>
                        {snapshot.findings.map((finding, idx) => (
                          <FindingCard
                            key={`${finding.code}-${idx}`}
                            finding={finding}
                            disabled={isBusy}
                            onAction={handleFindingAction}
                          />
                        ))}
                      </View>
                    )}

                    {snapshot.verifiedContracts.length > 0 ? (
                      <View style={styles.contractsWrap}>
                        <Text style={styles.contractsLabel}>已通过的一致性检查</Text>
                        <View style={styles.pillsRow}>
                          {snapshot.verifiedContracts.map((item, idx) => (
                            <View key={`${item}-${idx}`} style={styles.verifiedPill}>
                              <Ionicons
                                name="checkmark-circle"
                                size={13}
                                color={AppTheme.success}
                              />
                              <Text style={styles.verifiedPillText}>{item}</Text>
                            </View>
                          ))}
                        </View>
                      </View>
                    ) : null}
                  </View>
                </View>
              </View>

              {/* 3. 本地图片缓存空间上限配额配置区 */}
              <View style={styles.section}>
                <SectionHeader title="本地图片缓存空间上限" />
                <View style={styles.card}>
                  <View style={styles.cardPad}>
                    <View style={styles.quotaHeader}>
                      <View style={{ flex: 1, gap: 2 }}>
                        <Text style={styles.cardTitle}>
                          当前占用 {formatBytesHuman(snapshot.totalImageCacheBytes)} /{' '}
                          {formatBytesHuman(derived.budgets.maxTotalBytes)}
                        </Text>
                        <Text style={styles.cardSubMeta}>
                          占比 {Math.round(derived.quotaRatio * 100)}% · 目标回收线{' '}
                          {formatBytesHuman(derived.budgets.targetPruneBytes)} · 文件{' '}
                          {snapshot.totalImageCacheFiles} / {derived.budgets.maxTotalFiles}
                        </Text>
                      </View>
                      <View style={styles.quotaBadgesCol}>
                        {gcStatus.running ? (
                          <View
                            style={[
                              styles.quotaStatusPill,
                              styles.gcStatusPillRunning,
                            ]}
                          >
                            <ActivityIndicator size="small" color={AppTheme.accent} />
                            <Text style={[styles.quotaStatusText, { color: AppTheme.accent }]}>
                              后台清理中…
                            </Text>
                          </View>
                        ) : derived.isOverPolicy ? (
                          <View
                            style={[
                              styles.quotaStatusPill,
                              styles.gcStatusPillPending,
                            ]}
                          >
                            <Ionicons
                              name="time-outline"
                              size={12}
                              color={AppTheme.accentWarm}
                            />
                            <Text
                              style={[styles.quotaStatusText, { color: AppTheme.accentWarm }]}
                            >
                              超额 · 待后台回收
                            </Text>
                          </View>
                        ) : (
                          <View
                            style={[
                              styles.quotaStatusPill,
                              {
                                backgroundColor:
                                  derived.quotaRatio >= 0.8
                                    ? 'rgba(255,179,71,0.16)'
                                    : 'rgba(77,163,255,0.16)',
                              },
                            ]}
                          >
                            <Text style={[styles.quotaStatusText, { color: derived.quotaColor }]}>
                              {derived.quotaRatio >= 0.8 ? '接近上限' : '健康'}
                            </Text>
                          </View>
                        )}
                      </View>
                    </View>
                    {gcStatus.running || derived.isOverPolicy ? (
                      <Text style={styles.gcNoticeText}>
                        {gcStatus.running
                          ? '正在低优先级后台线程安全回收缓存，正常看图与审片不受影响'
                          : '当前字节或文件数暂时超出策略上限，将在空闲或切入后台时自动回收，正常使用不受影响'}
                      </Text>
                    ) : null}

                    <View style={styles.quotaTrack}>
                      <View
                        style={[
                          styles.quotaFill,
                          {
                            width: `${Math.min(100, Math.max(2, Math.round(derived.quotaRatio * 100)))}%`,
                            backgroundColor: derived.quotaColor,
                          },
                        ]}
                      />
                    </View>

                    <Text style={styles.budgetBreakdownText}>
                      分桶配额：NAS TLS 磁盘软上限{' '}
                      {formatBytesHuman(derived.budgets.tlsCacheSoftMaxBytes)} · 引擎磁盘上限{' '}
                      {formatBytesHuman(derived.budgets.iosExpoImageMaxDiskBytes)}
                    </Text>

                    <View style={styles.presetRow}>
                      {IMAGE_CACHE_PRESETS_MB.map((mb) => {
                        const active = snapshot.policy.maxImageCacheMb === mb;
                        return (
                          <Pressable
                            key={mb}
                            style={({ pressed }) => [
                              styles.presetPill,
                              active && styles.presetPillActive,
                              pressed && styles.pressed,
                            ]}
                            onPress={() => void handleApplyQuotaMb(mb)}
                            disabled={isBusy}
                          >
                            <Text
                              style={[
                                styles.presetPillText,
                                active && styles.presetPillTextActive,
                              ]}
                            >
                              {formatPresetLabel(mb)}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>

                    <View style={styles.customQuotaRow}>
                      <View style={styles.customInputWrap}>
                        <TextInput
                          style={styles.customInput}
                          value={customMbInput}
                          onChangeText={setCustomMbInput}
                          keyboardType="number-pad"
                          placeholder={`${MIN_IMAGE_CACHE_MB}–${MAX_IMAGE_CACHE_MB}`}
                          placeholderTextColor={AppTheme.textSecondary}
                          returnKeyType="done"
                          onSubmitEditing={handleSubmitCustomMb}
                          editable={!isBusy}
                        />
                        <Text style={styles.customInputUnit}>MB</Text>
                      </View>
                      <Pressable
                        style={({ pressed }) => [
                          styles.applyQuotaBtn,
                          isBusy && styles.btnDisabled,
                          pressed && styles.pressed,
                        ]}
                        onPress={handleSubmitCustomMb}
                        disabled={isBusy}
                      >
                        <Text style={styles.applyQuotaBtnText}>应用上限</Text>
                      </Pressable>
                    </View>

                    <View style={styles.switchRow}>
                      <View style={{ flex: 1, gap: 2 }}>
                        <Text style={styles.switchTitle}>切入后台时自动裁剪超额缓存</Text>
                        <Text style={styles.switchSub}>
                          自动清理 .tmp 孤儿文件、重复 .img 及超出配额的最旧缓存
                        </Text>
                      </View>
                      <Switch
                        value={snapshot.policy.autoEnforceOnBackground}
                        onValueChange={(next) => void handleToggleAutoEnforce(next)}
                        disabled={isBusy}
                        trackColor={{ false: AppTheme.border, true: AppTheme.accent }}
                      />
                    </View>

                    <Pressable
                      style={({ pressed }) => [
                        styles.pruneQuotaBtn,
                        isBusy && styles.btnDisabled,
                        pressed && styles.pressed,
                      ]}
                      onPress={() => void runCleanup('prune_quota')}
                      disabled={isBusy}
                    >
                      {busyAction === 'prune_quota' ? (
                        <ActivityIndicator size="small" color={AppTheme.accent} />
                      ) : (
                        <Ionicons name="cut-outline" size={16} color={AppTheme.accent} />
                      )}
                      <Text style={styles.pruneQuotaBtnText}>仅裁剪超额/异常缓存</Text>
                    </Pressable>
                  </View>
                </View>
              </View>

              {/* 3b. 端侧验脸特征加速缓存 */}
              <View style={styles.section}>
                <SectionHeader title="端侧验脸特征加速缓存" />
                <View style={styles.card}>
                  <View style={styles.cardPad}>
                    <View style={styles.quotaHeader}>
                      <View style={{ flex: 1, gap: 2 }}>
                        <Text style={styles.cardTitle}>
                          已缓存 {snapshot.faceCacheSummary.entryCount} /{' '}
                          {snapshot.faceCacheSummary.maxEntries} 张照片
                        </Text>
                        <Text style={styles.cardSubMeta}>
                          本机 {snapshot.faceCacheSummary.localCount} · NAS{' '}
                          {snapshot.faceCacheSummary.synologyCount} · 占用{' '}
                          {formatBytesHuman(snapshot.faceCacheSummary.fileBytes)} / 上限{' '}
                          {formatBytesHuman(snapshot.faceCacheSummary.maxBytes)}
                        </Text>
                      </View>
                      <View
                        style={[
                          styles.quotaStatusPill,
                          {
                            backgroundColor: snapshot.faceCacheSummary.corrupt
                              ? 'rgba(255,107,107,0.16)'
                              : 'rgba(74,222,128,0.16)',
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.quotaStatusText,
                            {
                              color: snapshot.faceCacheSummary.corrupt
                                ? AppTheme.danger
                                : AppTheme.success,
                            },
                          ]}
                        >
                          {snapshot.faceCacheSummary.corrupt ? '已损坏需重建' : '结构健康'}
                        </Text>
                      </View>
                    </View>

                    <View style={styles.quotaTrack}>
                      <View
                        style={[
                          styles.quotaFill,
                          {
                            width: `${Math.min(
                              100,
                              Math.max(
                                snapshot.faceCacheSummary.entryCount > 0 ||
                                  snapshot.faceCacheSummary.fileBytes > 0
                                  ? 2
                                  : 0,
                                Math.round(
                                  Math.max(
                                    snapshot.faceCacheSummary.maxEntries > 0
                                      ? snapshot.faceCacheSummary.entryCount /
                                          snapshot.faceCacheSummary.maxEntries
                                      : 0,
                                    snapshot.faceCacheSummary.maxBytes > 0
                                      ? snapshot.faceCacheSummary.fileBytes /
                                          snapshot.faceCacheSummary.maxBytes
                                      : 0,
                                  ) * 100,
                                ),
                              ),
                            )}%`,
                            backgroundColor: snapshot.faceCacheSummary.corrupt
                              ? AppTheme.danger
                              : FACE_INDEX_BAR_COLOR,
                          },
                        ]}
                      />
                    </View>

                    <Text style={styles.budgetBreakdownText}>
                      切图与重进审片台 0ms 命中人脸坐标，仅存归一化特征，不含图片文件与相册名
                    </Text>

                    <Pressable
                      style={({ pressed }) => [
                        styles.faceCacheClearBtn,
                        isBusy && styles.btnDisabled,
                        pressed && styles.pressed,
                      ]}
                      onPress={() => void runCleanup('face_cache_only')}
                      disabled={isBusy}
                    >
                      {busyAction === 'face_cache_only' ? (
                        <ActivityIndicator size="small" color={FACE_INDEX_BAR_COLOR} />
                      ) : (
                        <Ionicons name="sparkles-outline" size={16} color={FACE_INDEX_BAR_COLOR} />
                      )}
                      <Text style={styles.faceCacheClearBtnText}>仅清空验脸缓存</Text>
                    </Pressable>
                  </View>
                </View>
              </View>

              {/* 4. L1 / L2 / L3 分级空间清理 + 回执 */}
              <View style={styles.section}>
                <SectionHeader title="分级空间清理（L1 / L2 / L3）" />

                <View style={styles.protectedBanner}>
                  <Ionicons name="lock-closed-outline" size={16} color={AppTheme.success} />
                  <Text style={styles.protectedBannerText}>
                    强制保护：{snapshot.unsyncedDraftCount} 条待上云/待结算草稿（
                    {formatBytesHuman(snapshot.unsyncedDraftBytes)}）与 NAS 凭据受严格保护，L1–L3
                    清理均不会误删。
                  </Text>
                </View>

                {lastReceipt ? <CleanupReceiptCard receipt={lastReceipt} /> : null}

                <View style={styles.plansStack}>
                  {derived.tieredPlans.map((plan) => (
                    <CleanupPlanCard
                      key={plan.tier}
                      plan={plan}
                      busyTier={busyAction}
                      disabled={isBusy}
                      l3Selection={l3Selection}
                      onToggleL3={(key) =>
                        setL3Selection((prev) => ({ ...prev, [key]: !prev[key] }))
                      }
                      onExecute={() => requestCleanupWithConfirm(plan)}
                    />
                  ))}
                </View>
              </View>

              {/* 5. 全量本地存储透明明细区 */}
              <View style={styles.section}>
                <SectionHeader title="全量本地存储透明明细" />

                <View style={styles.segmentWrap}>
                  <SegmentButton
                    active={detailTab === 'buckets'}
                    label={`沙盒目录 (${derived.sortedBuckets.length})`}
                    onPress={() => setDetailTab('buckets')}
                  />
                  <SegmentButton
                    active={detailTab === 'async'}
                    label={`键值存储 (${derived.sortedAsyncKeys.length})`}
                    onPress={() => setDetailTab('async')}
                  />
                  <SegmentButton
                    active={detailTab === 'keychain'}
                    label={`钥匙串审计 (${derived.presentKeychainCount}/${snapshot.keychainSlots.length})`}
                    onPress={() => setDetailTab('keychain')}
                  />
                </View>

                {detailTab === 'buckets' ? (
                  <View style={styles.card}>
                    {derived.sortedBuckets.map((bucket, idx) => (
                      <BucketRow
                        key={bucket.id}
                        bucket={bucket}
                        expanded={Boolean(expandedBuckets[bucket.id])}
                        onToggle={() => toggleBucketExpand(bucket.id)}
                        isLast={idx === derived.sortedBuckets.length - 1}
                      />
                    ))}
                  </View>
                ) : detailTab === 'async' ? (
                  <View style={styles.card}>
                    {derived.sortedAsyncKeys.length === 0 ? (
                      <View style={styles.emptyBox}>
                        <Text style={styles.emptyBoxText}>当前无 AsyncStorage 键值记录</Text>
                      </View>
                    ) : (
                      derived.sortedAsyncKeys.map((entry, idx) => (
                        <AsyncKeyRow
                          key={entry.key}
                          entry={entry}
                          isLast={idx === derived.sortedAsyncKeys.length - 1}
                        />
                      ))
                    )}
                  </View>
                ) : (
                  <View style={styles.card}>
                    <View style={styles.keychainHeaderRow}>
                      <View style={{ flex: 1, gap: 2 }}>
                        <Text style={styles.cardTitle}>钥匙串槽位健康与容量审计</Text>
                        <Text style={styles.cardSubMeta}>
                          仅统计存在状态与 UTF-8 字节数，绝不展示任何密钥或会话明文
                        </Text>
                      </View>
                      <Pressable
                        style={({ pressed }) => [
                          styles.reconcileBtn,
                          isBusy && styles.btnDisabled,
                          pressed && styles.pressed,
                        ]}
                        onPress={() => void handleReconcileKeychain()}
                        disabled={isBusy}
                      >
                        {busyAction === 'reconcile' ? (
                          <ActivityIndicator size="small" color={AppTheme.background} />
                        ) : (
                          <Ionicons name="sync-outline" size={14} color={AppTheme.background} />
                        )}
                        <Text style={styles.reconcileBtnText}>一键对齐双写备份</Text>
                      </Pressable>
                    </View>
                    {snapshot.keychainSlots.map((slot, idx) => (
                      <KeychainSlotRow
                        key={slot.slotKey}
                        slot={slot}
                        isLast={idx === snapshot.keychainSlots.length - 1}
                      />
                    ))}
                  </View>
                )}
              </View>
            </>
          )}
        </ResponsiveContainer>
      </ScrollView>
    </View>
  );
}

function MetricTile({
  label,
  primary,
  sub,
  accentColor,
  barRatio,
  barColor,
  expanded,
}: {
  label: string;
  primary: string;
  sub: string;
  accentColor: string;
  barRatio?: number | null;
  barColor?: string;
  expanded?: boolean;
}) {
  return (
    <View style={[styles.metricTile, expanded && styles.metricTileExpanded]}>
      <Text style={styles.metricLabel}>{label}</Text>
      <Text style={[styles.metricPrimary, { color: accentColor }]} numberOfLines={1}>
        {primary}
      </Text>
      <Text style={styles.metricSub} numberOfLines={2}>
        {sub}
      </Text>
      {barRatio !== undefined && barRatio !== null ? (
        <View style={styles.metricBarTrack}>
          <View
            style={[
              styles.metricBarFill,
              {
                width: `${Math.max(4, Math.min(100, Math.round(barRatio * 100)))}%`,
                backgroundColor: barColor ?? accentColor,
              },
            ]}
          />
        </View>
      ) : null}
    </View>
  );
}

function LegendItem({
  color,
  label,
  value,
}: {
  color: string;
  label: string;
  value: string;
}) {
  return (
    <View style={styles.legendItem}>
      <View style={[styles.legendDot, { backgroundColor: color }]} />
      <Text style={styles.legendLabel}>{label}</Text>
      <Text style={styles.legendValue}>{value}</Text>
    </View>
  );
}

function FindingCard({
  finding,
  disabled,
  onAction,
}: {
  finding: StorageHealthFinding;
  disabled: boolean;
  onAction: (action: StorageRemediationAction) => void;
}) {
  const sev = getSeverityStyle(finding.severity);
  return (
    <View style={[styles.findingCard, { backgroundColor: sev.bg, borderColor: sev.border }]}>
      <View style={styles.findingHeader}>
        <Ionicons name={sev.icon} size={18} color={sev.color} />
        <Text style={[styles.findingTitle, { color: sev.color }]}>{finding.title}</Text>
        <View style={[styles.severityPill, { backgroundColor: sev.badgeBg }]}>
          <Text style={[styles.severityPillText, { color: sev.color }]}>{sev.label}</Text>
        </View>
      </View>
      <Text style={styles.findingDetail}>{finding.detail}</Text>
      <View style={styles.evidenceBox}>
        <Text style={styles.evidenceText}>{finding.evidenceText}</Text>
      </View>
      {finding.recommendedAction && finding.recommendedActionLabel ? (
        <View style={styles.findingFooter}>
          <Pressable
            style={({ pressed }) => [
              styles.findingCta,
              { borderColor: sev.border, backgroundColor: AppTheme.surfaceElevated },
              disabled && styles.btnDisabled,
              pressed && styles.pressed,
            ]}
            disabled={disabled}
            onPress={() => onAction(finding.recommendedAction!)}
          >
            <Text style={[styles.findingCtaText, { color: sev.color }]}>
              {finding.recommendedActionLabel}
            </Text>
            <Ionicons name="arrow-forward-outline" size={14} color={sev.color} />
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

function CleanupPlanCard({
  plan,
  busyTier,
  disabled,
  l3Selection,
  onToggleL3,
  onExecute,
}: {
  plan: TieredCleanupPlan;
  busyTier: string | null;
  disabled: boolean;
  l3Selection: L3CleanupSelection;
  onToggleL3: (key: keyof L3CleanupSelection) => void;
  onExecute: () => void;
}) {
  const toneColor =
    plan.riskTone === 'safe'
      ? AppTheme.success
      : plan.riskTone === 'moderate'
        ? AppTheme.accentWarm
        : AppTheme.danger;
  const toneBg =
    plan.riskTone === 'safe'
      ? DesignTokens.readOnly.badgeSuccessBg
      : plan.riskTone === 'moderate'
        ? DesignTokens.readOnly.badgeWarmBg
        : DesignTokens.readOnly.badgeDangerBg;

  const isL3 = plan.tier === 'L3';
  const l3HasSelection =
    l3Selection.clearLocalReviewedHistory ||
    l3Selection.clearResumeBookmarksAndRecentScopes ||
    l3Selection.clearUnknownAsyncKeys;
  const isRunningThis = busyTier === plan.tier;

  return (
    <View style={styles.card}>
      <View style={styles.cardPad}>
        <View style={styles.planTopRow}>
          <View style={{ flex: 1, gap: 4 }}>
            <View style={styles.planTitleRow}>
              <Text style={styles.planTitle}>{plan.title}</Text>
              <View style={[styles.badgePill, { backgroundColor: toneBg }]}>
                <Text style={[styles.badgePillText, { color: toneColor }]}>
                  {plan.badgeLabel}
                </Text>
              </View>
            </View>
            <Text style={styles.planEstText}>
              预计可释放：{formatBytesHuman(plan.estimatedFreedBytes)}
            </Text>
          </View>
        </View>

        <View style={styles.tagGroup}>
          <Text style={styles.tagGroupLabel}>清理内容</Text>
          <View style={styles.pillsRow}>
            {plan.willClearLabels.map((label, i) => (
              <View
                key={`clr-${i}`}
                style={[
                  styles.scopeTag,
                  {
                    backgroundColor:
                      plan.riskTone === 'destructive'
                        ? DesignTokens.readOnly.badgeDangerBg
                        : DesignTokens.readOnly.badgeWarmBg,
                    borderColor: DesignTokens.readOnly.hairlineBorder,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.scopeTagText,
                    {
                      color:
                        plan.riskTone === 'destructive'
                          ? AppTheme.danger
                          : AppTheme.accentWarm,
                    },
                  ]}
                >
                  {label}
                </Text>
              </View>
            ))}
          </View>
        </View>

        <View style={styles.tagGroup}>
          <Text style={styles.tagGroupLabel}>保留不受影响</Text>
          <View style={styles.pillsRow}>
            {plan.willPreserveLabels.map((label, i) => (
              <View key={`keep-${i}`} style={styles.preserveTag}>
                <Ionicons name="shield-checkmark-outline" size={12} color={AppTheme.success} />
                <Text style={styles.preserveTagText}>{label}</Text>
              </View>
            ))}
          </View>
        </View>

        {isL3 ? (
          <View style={styles.l3CheckList}>
            <CheckboxRow
              checked={l3Selection.clearLocalReviewedHistory}
              title="清除本机已整理历史记录"
              subtitle="删除 local_reviewed_v2 / reviewed_v1（不影响待结算草稿）"
              onPress={() => onToggleL3('clearLocalReviewedHistory')}
            />
            <CheckboxRow
              checked={l3Selection.clearResumeBookmarksAndRecentScopes}
              title="清除续看书签与最近作用域"
              subtitle="同步清空钥匙串上下文备份中的书签和最近列表（保留偏好设置）"
              onPress={() => onToggleL3('clearResumeBookmarksAndRecentScopes')}
            />
            <CheckboxRow
              checked={l3Selection.clearUnknownAsyncKeys}
              title="清除未归类残留键值"
              subtitle="仅清理未被当前版本识别的 unknown_residue AsyncStorage 键"
              onPress={() => onToggleL3('clearUnknownAsyncKeys')}
            />
          </View>
        ) : null}

        {plan.blockedNote ? (
          <Text style={styles.blockedNoteText}>{plan.blockedNote}</Text>
        ) : null}

        <Pressable
          style={({ pressed }) => [
            styles.planBtn,
            { backgroundColor: plan.riskTone === 'safe' ? AppTheme.success : toneColor },
            (disabled || (isL3 && !l3HasSelection)) && styles.btnDisabled,
            pressed && styles.pressed,
          ]}
          disabled={disabled || (isL3 && !l3HasSelection)}
          onPress={onExecute}
        >
          {isRunningThis ? (
            <ActivityIndicator size="small" color={AppTheme.background} />
          ) : (
            <Ionicons
              name={
                plan.tier === 'L1'
                  ? 'sparkles-outline'
                  : plan.tier === 'L2'
                    ? 'trash-bin-outline'
                    : 'warning-outline'
              }
              size={15}
              color={AppTheme.background}
            />
          )}
          <Text style={styles.planBtnText}>
            {isRunningThis
              ? '清理中…'
              : plan.tier === 'L1'
                ? '立即执行 L1 安全清理'
                : plan.tier === 'L2'
                  ? '确认并执行 L2 清理'
                  : '确认并执行 L3 深度清理'}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

function CheckboxRow({
  checked,
  title,
  subtitle,
  onPress,
}: {
  checked: boolean;
  title: string;
  subtitle: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      style={({ pressed }) => [styles.checkboxRow, pressed && styles.pressed]}
      onPress={onPress}
      accessibilityRole="checkbox"
      accessibilityState={{ checked }}
    >
      <Ionicons
        name={checked ? 'checkbox' : 'square-outline'}
        size={20}
        color={checked ? AppTheme.danger : AppTheme.textSecondary}
      />
      <View style={{ flex: 1, gap: 1 }}>
        <Text style={styles.checkboxTitle}>{title}</Text>
        <Text style={styles.checkboxSub}>{subtitle}</Text>
      </View>
    </Pressable>
  );
}

function CleanupReceiptCard({ receipt }: { receipt: StorageCleanupReceipt }) {
  const tierLabel =
    receipt.tier === 'prune_quota'
      ? '配额/异常裁剪'
      : receipt.tier === 'face_cache_only'
        ? '验脸缓存清理'
        : `${receipt.tier} 清理`;
  return (
    <View style={styles.receiptCard}>
      <View style={styles.receiptHeader}>
        <Ionicons name="receipt-outline" size={16} color={AppTheme.success} />
        <Text style={styles.receiptTitle}>清理核验回执 · {tierLabel}</Text>
        <Text style={styles.receiptTime}>
          {formatShortTimestamp(receipt.executedAt)} · {receipt.durationMs} ms
        </Text>
      </View>

      <View style={styles.receiptStatsRow}>
        <View style={styles.receiptStat}>
          <Text style={styles.receiptStatLabel}>应用总占用变化</Text>
          <Text style={styles.receiptStatValue}>
            {formatBytesHuman(receipt.beforeAppBytes)} → {formatBytesHuman(receipt.afterAppBytes)}
          </Text>
        </View>
        <View style={styles.receiptStat}>
          <Text style={styles.receiptStatLabel}>实际释放</Text>
          <Text style={[styles.receiptStatValue, { color: AppTheme.success }]}>
            {formatBytesHuman(Math.max(0, receipt.freedBytes))}
          </Text>
        </View>
      </View>

      <View style={styles.receiptMetaChips}>
        <View style={styles.receiptChip}>
          <Text style={styles.receiptChipText}>删除文件 {receipt.deletedFilesCount}</Text>
        </View>
        <View style={styles.receiptChip}>
          <Text style={styles.receiptChipText}>清理键值 {receipt.clearedAsyncKeysCount}</Text>
        </View>
        <View style={styles.receiptChip}>
          <Text
            style={[
              styles.receiptChipText,
              receipt.skippedLockedFilesCount > 0 && { color: AppTheme.accentWarm },
            ]}
          >
            跳过锁定 {receipt.skippedLockedFilesCount}
          </Text>
        </View>
      </View>

      {receipt.notes.length > 0 ? (
        <View style={styles.receiptNotes}>
          {receipt.notes.map((note, idx) => (
            <Text key={`note-${idx}`} style={styles.receiptNoteLine}>
              • {note}
            </Text>
          ))}
        </View>
      ) : null}
    </View>
  );
}

function SegmentButton({
  active,
  label,
  onPress,
}: {
  active: boolean;
  label: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      style={({ pressed }) => [
        styles.segmentBtn,
        active && styles.segmentBtnActive,
        pressed && styles.pressed,
      ]}
      hitSlop={COMPACT_BTN_HIT_SLOP}
      accessibilityRole="tab"
      accessibilityState={{ selected: active }}
      onPress={onPress}
    >
      <Text
        style={[styles.segmentBtnText, active && styles.segmentBtnTextActive]}
        numberOfLines={1}
      >
        {label}
      </Text>
    </Pressable>
  );
}

function BucketRow({
  bucket,
  expanded,
  onToggle,
  isLast,
}: {
  bucket: StorageBucketReport;
  expanded: boolean;
  onToggle: () => void;
  isLast: boolean;
}) {
  const clean = getCleanabilityBadge(bucket.cleanability);
  const hasSamples = bucket.samplePaths.length > 0;
  return (
    <View style={[styles.listRow, !isLast && styles.listRowBorder]}>
      <Pressable
        style={({ pressed }) => [
          styles.bucketHeader,
          pressed && hasSamples && styles.pressed,
        ]}
        onPress={hasSamples ? onToggle : undefined}
        disabled={!hasSamples}
        accessibilityRole={hasSamples ? 'button' : undefined}
        accessibilityState={hasSamples ? { expanded } : undefined}
      >
        <View style={{ flex: 1, gap: 4 }}>
          <View style={styles.rowTitleLine}>
            <Text style={styles.rowTitle}>{bucket.title}</Text>
            <View style={[styles.badgePill, { backgroundColor: clean.bg }]}>
              <Text style={[styles.badgePillText, { color: clean.color }]}>{clean.label}</Text>
            </View>
          </View>
          <Text style={styles.rowSubtitle}>{bucket.subtitle}</Text>
          <View style={styles.inlineBadges}>
            <Text style={styles.rowMetaText}>{bucket.fileCount} 个文件</Text>
            {bucket.oldestModifiedAt ? (
              <Text style={styles.rowMetaText}>
                {formatShortTimestamp(bucket.oldestModifiedAt)} ~{' '}
                {formatShortTimestamp(bucket.newestModifiedAt)}
              </Text>
            ) : null}
            {bucket.orphanTmpCount > 0 ? (
              <View style={styles.warnMiniBadge}>
                <Text style={styles.warnMiniBadgeText}>
                  孤儿 .tmp {bucket.orphanTmpCount} ({formatBytesHuman(bucket.orphanTmpBytes)})
                </Text>
              </View>
            ) : null}
            {bucket.duplicateImgCount > 0 ? (
              <View style={styles.dangerMiniBadge}>
                <Text style={styles.dangerMiniBadgeText}>
                  重复 .img {bucket.duplicateImgCount} (
                  {formatBytesHuman(bucket.duplicateImgBytes)})
                </Text>
              </View>
            ) : null}
          </View>
        </View>

        <View style={styles.rowRightCol}>
          <Text style={styles.rowSizeText}>{formatBytesHuman(bucket.bytes)}</Text>
          {hasSamples ? (
            <Ionicons
              name={expanded ? 'chevron-up-outline' : 'chevron-down-outline'}
              size={16}
              color={AppTheme.textSecondary}
            />
          ) : null}
        </View>
      </Pressable>

      {expanded && hasSamples ? (
        <View style={styles.samplePathsBox}>
          <Text style={styles.samplePathsTitle}>相对路径抽样（最多 5 条）</Text>
          {bucket.samplePaths.map((p, i) => (
            <Text key={`${bucket.id}-p-${i}`} style={styles.samplePathLine} numberOfLines={2}>
              {p}
            </Text>
          ))}
        </View>
      ) : null}
    </View>
  );
}

function AsyncKeyRow({
  entry,
  isLast,
}: {
  entry: AsyncStorageKeyReport;
  isLast: boolean;
}) {
  return (
    <View style={[styles.listRow, !isLast && styles.listRowBorder]}>
      <View style={styles.rowTopSplit}>
        <View style={{ flex: 1, gap: 3 }}>
          <View style={styles.rowTitleLine}>
            <Text style={styles.rowTitle}>{entry.title}</Text>
            <View style={styles.moduleTag}>
              <Text style={styles.moduleTagText}>{entry.moduleLabel}</Text>
            </View>
          </View>
          <Text style={styles.monoKeyText} numberOfLines={1}>
            {entry.key}
          </Text>
        </View>
        <Text style={styles.rowSizeText}>{formatBytesHuman(entry.bytes)}</Text>
      </View>

      <Text style={styles.rowSubtitle}>{entry.summaryText}</Text>

      <View style={styles.inlineBadges}>
        <View
          style={[
            styles.badgePill,
            {
              backgroundColor: entry.parseHealthy
                ? 'rgba(74,222,128,0.12)'
                : 'rgba(255,107,107,0.16)',
            },
          ]}
        >
          <Text
            style={[
              styles.badgePillText,
              { color: entry.parseHealthy ? AppTheme.success : AppTheme.danger },
            ]}
          >
            {entry.parseHealthy ? 'JSON 正常' : 'JSON 异常'}
          </Text>
        </View>

        <View
          style={[
            styles.badgePill,
            {
              backgroundColor: entry.canClearInL3
                ? 'rgba(255,179,71,0.14)'
                : 'rgba(77,163,255,0.14)',
            },
          ]}
        >
          <Text
            style={[
              styles.badgePillText,
              { color: entry.canClearInL3 ? AppTheme.accentWarm : AppTheme.accent },
            ]}
          >
            {entry.canClearInL3 ? 'L3 可选清理' : '受保护'}
          </Text>
        </View>

        {entry.itemCount !== null ? (
          <Text style={styles.rowMetaText}>{entry.itemCount} 项</Text>
        ) : null}
      </View>

      {entry.protectedReason ? (
        <Text style={styles.protectedReasonText}>保护原因：{entry.protectedReason}</Text>
      ) : null}
    </View>
  );
}

function KeychainSlotRow({
  slot,
  isLast,
}: {
  slot: KeychainSlotReport;
  isLast: boolean;
}) {
  const mirror = getMirrorStatusBadge(slot.mirrorSyncStatus);
  const ratio =
    slot.maxRecommendedBytes > 0 ? slot.bytes / slot.maxRecommendedBytes : 0;
  const nearLimit = slot.isBackupMirror && slot.bytes >= 1800;
  const meterColor =
    ratio > 1
      ? AppTheme.danger
      : nearLimit || ratio >= 0.85
        ? AppTheme.accentWarm
        : AppTheme.success;

  return (
    <View style={[styles.listRow, !isLast && styles.listRowBorder]}>
      <View style={styles.rowTopSplit}>
        <View style={{ flex: 1, gap: 3 }}>
          <View style={styles.rowTitleLine}>
            <View
              style={[
                styles.presenceDot,
                {
                  backgroundColor: slot.present
                    ? AppTheme.success
                    : MUTED_SYSTEM_BAR_COLOR,
                },
              ]}
            />
            <Text style={styles.rowTitle}>{slot.title}</Text>
            <View style={[styles.badgePill, { backgroundColor: mirror.bg }]}>
              <Text style={[styles.badgePillText, { color: mirror.color }]}>
                {mirror.label}
              </Text>
            </View>
          </View>
          <Text style={styles.monoKeyText} numberOfLines={1}>
            {slot.slotKey}
          </Text>
        </View>
        <Text style={[styles.rowSizeText, nearLimit && { color: AppTheme.accentWarm }]}>
          {slot.present ? `${slot.bytes} B` : '未写入'}
        </Text>
      </View>

      <Text style={styles.rowSubtitle}>{slot.summaryText}</Text>

      <View style={styles.meterBlock}>
        <View style={styles.metricBarTrack}>
          <View
            style={[
              styles.metricBarFill,
              {
                width: `${slot.present ? Math.max(3, Math.min(100, Math.round(ratio * 100))) : 0}%`,
                backgroundColor: meterColor,
              },
            ]}
          />
        </View>
        <Text style={[styles.meterLabel, nearLimit && { color: AppTheme.accentWarm }]}>
          {slot.bytes} / {slot.maxRecommendedBytes} B
          {nearLimit ? '（接近 2KB 安全上限）' : ''}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: AppTheme.background,
  },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  headerIconBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: AppTheme.surface,
  },
  pressed: {
    opacity: DesignTokens.interactive.pressedOpacity,
  },
  btnDisabled: {
    opacity: DesignTokens.interactive.disabledOpacity,
  },
  bannerOuter: {
    paddingHorizontal: AppLayout.screenPaddingX,
    paddingTop: 8,
  },
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 12,
    borderWidth: 1,
  },
  bannerSuccess: {
    backgroundColor: 'rgba(74,222,128,0.12)',
    borderColor: 'rgba(74,222,128,0.4)',
  },
  bannerWarn: {
    backgroundColor: 'rgba(255,179,71,0.12)',
    borderColor: 'rgba(255,179,71,0.4)',
  },
  bannerDanger: {
    backgroundColor: 'rgba(255,107,107,0.12)',
    borderColor: 'rgba(255,107,107,0.4)',
  },
  bannerText: {
    flex: 1,
    fontSize: 12,
    fontWeight: '600',
    lineHeight: 17,
  },
  inlineConfirmCard: {
    padding: 14,
    borderRadius: AppLayout.cardRadius,
    backgroundColor: AppTheme.surfaceElevated,
    borderWidth: 1,
    borderColor: AppTheme.accentWarm,
    gap: 10,
  },
  inlineConfirmTitle: {
    color: AppTheme.textPrimary,
    fontSize: 15,
    fontWeight: '700',
  },
  inlineConfirmBody: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    lineHeight: 19,
  },
  inlineConfirmActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 10,
  },
  inlineCancelBtn: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: AppTheme.border,
    backgroundColor: AppTheme.surface,
  },
  inlineCancelText: {
    color: AppTheme.textSecondary,
    fontSize: 13,
    fontWeight: '600',
  },
  inlineProceedBtn: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 10,
  },
  inlineProceedText: {
    color: AppTheme.background,
    fontSize: 13,
    fontWeight: '700',
  },
  scrollContent: {
    paddingTop: 12,
    paddingHorizontal: AppLayout.screenPaddingX,
  },
  body: {
    gap: 20,
  },
  loadingCard: {
    padding: 28,
    borderRadius: AppLayout.cardRadius,
    backgroundColor: AppTheme.surface,
    borderWidth: 1,
    borderColor: AppTheme.border,
    alignItems: 'center',
    gap: 10,
  },
  loadingTitle: {
    color: AppTheme.textPrimary,
    fontSize: 14,
    fontWeight: '700',
    textAlign: 'center',
  },
  loadingSub: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    lineHeight: 18,
    textAlign: 'center',
  },
  primaryActionBtn: {
    marginTop: 6,
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: AppLayout.buttonRadius,
    backgroundColor: AppTheme.accent,
  },
  primaryActionBtnText: {
    color: AppTheme.background,
    fontSize: 13,
    fontWeight: '700',
  },
  section: {
    gap: 10,
  },
  sectionTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  scanMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  scanMetaText: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontVariant: ['tabular-nums'],
  },
  rescanBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: AppTheme.border,
    backgroundColor: AppTheme.surface,
  },
  rescanBtnText: {
    color: AppTheme.accent,
    fontSize: 11,
    fontWeight: '700',
  },
  kpiGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  kpiGridExpanded: {
    flexWrap: 'nowrap',
  },
  metricTile: {
    width: '48.3%',
    flexGrow: 1,
    flexBasis: 160,
    padding: 13,
    borderRadius: AppLayout.cardRadius,
    backgroundColor: AppTheme.surface,
    borderWidth: 1,
    borderColor: AppTheme.border,
    gap: 5,
  },
  metricTileExpanded: {
    width: undefined,
    flex: 1,
    flexBasis: 0,
    flexShrink: 1,
    minWidth: 0,
  },
  metricLabel: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontWeight: '600',
  },
  metricPrimary: {
    fontSize: 20,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  metricSub: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    lineHeight: 15,
    fontVariant: ['tabular-nums'],
  },
  metricBarTrack: {
    height: 4,
    borderRadius: 2,
    backgroundColor: AppTheme.surfaceElevated,
    overflow: 'hidden',
    marginTop: 2,
  },
  metricBarFill: {
    height: '100%',
    borderRadius: 2,
  },
  card: {
    backgroundColor: AppTheme.surface,
    borderRadius: AppLayout.cardRadius,
    borderWidth: 1,
    borderColor: AppTheme.border,
    overflow: 'hidden',
  },
  cardPad: {
    padding: 14,
    gap: 12,
  },
  cardTitle: {
    color: AppTheme.textPrimary,
    fontSize: 14,
    fontWeight: '700',
  },
  cardSubMeta: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    lineHeight: 16,
    fontVariant: ['tabular-nums'],
  },
  distHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  stackedBar: {
    height: 12,
    borderRadius: 6,
    backgroundColor: AppTheme.surfaceElevated,
    flexDirection: 'row',
    overflow: 'hidden',
    gap: 1,
  },
  stackedSeg: {
    height: '100%',
    minWidth: 4,
  },
  legendGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  legendItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    width: '47%',
    flexGrow: 1,
    flexBasis: 140,
  },
  legendDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  legendLabel: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    flex: 1,
  },
  legendValue: {
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  allCleanBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 12,
    borderRadius: 12,
    backgroundColor: 'rgba(74,222,128,0.1)',
    borderWidth: 1,
    borderColor: 'rgba(74,222,128,0.3)',
  },
  allCleanTitle: {
    color: AppTheme.success,
    fontSize: 13,
    fontWeight: '700',
  },
  allCleanSub: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    lineHeight: 16,
  },
  findingsList: {
    gap: 10,
  },
  findingCard: {
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
    gap: 8,
  },
  findingHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  findingTitle: {
    flex: 1,
    fontSize: 13,
    fontWeight: '700',
  },
  severityPill: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: DesignTokens.radius.sm,
    borderWidth: 1,
    borderColor: DesignTokens.readOnly.hairlineBorder,
  },
  severityPillText: {
    fontSize: 10,
    fontWeight: '700',
  },
  findingDetail: {
    color: AppTheme.textPrimary,
    fontSize: 12,
    lineHeight: 17,
  },
  evidenceBox: {
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 8,
    backgroundColor: 'rgba(15,17,23,0.55)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: AppTheme.border,
  },
  evidenceText: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    lineHeight: 16,
    fontFamily: MONO_FONT,
  },
  findingFooter: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
  },
  findingCta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 9,
    borderWidth: 1,
  },
  findingCtaText: {
    fontSize: 12,
    fontWeight: '700',
  },
  contractsWrap: {
    gap: 8,
    paddingTop: 4,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: AppTheme.border,
  },
  contractsLabel: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontWeight: '600',
  },
  pillsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  verifiedPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: DesignTokens.radius.sm,
    backgroundColor: DesignTokens.readOnly.badgeSuccessBg,
    borderWidth: 1,
    borderColor: DesignTokens.readOnly.hairlineBorder,
  },
  verifiedPillText: {
    color: DesignTokens.readOnly.badgeSuccessFg,
    fontSize: 11,
    fontWeight: '600',
  },
  quotaHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 10,
  },
  quotaStatusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: DesignTokens.radius.sm,
    borderWidth: 1,
    borderColor: DesignTokens.readOnly.hairlineBorder,
  },
  quotaBadgesCol: {
    alignItems: 'flex-end',
    flexShrink: 0,
  },
  gcStatusPillRunning: {
    backgroundColor: DesignTokens.readOnly.badgeAccentBg,
  },
  gcStatusPillPending: {
    backgroundColor: DesignTokens.readOnly.badgeWarmBg,
  },
  gcNoticeText: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    lineHeight: 16,
  },
  quotaStatusText: {
    fontSize: 11,
    fontWeight: '700',
  },
  quotaTrack: {
    height: 10,
    borderRadius: 5,
    backgroundColor: AppTheme.surfaceElevated,
    overflow: 'hidden',
  },
  quotaFill: {
    height: '100%',
    borderRadius: 5,
  },
  budgetBreakdownText: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    lineHeight: 16,
    fontVariant: ['tabular-nums'],
  },
  presetRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  presetPill: {
    paddingHorizontal: 13,
    paddingVertical: 8,
    borderRadius: 999,
    backgroundColor: AppTheme.surfaceElevated,
    borderWidth: 1,
    borderColor: AppTheme.border,
  },
  presetPillActive: {
    backgroundColor: 'rgba(77,163,255,0.18)',
    borderColor: AppTheme.accent,
  },
  presetPillText: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  presetPillTextActive: {
    color: AppTheme.accent,
  },
  customQuotaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  customInputWrap: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: AppTheme.background,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: AppTheme.border,
    paddingHorizontal: 12,
    height: 42,
  },
  customInput: {
    flex: 1,
    color: AppTheme.textPrimary,
    fontSize: 14,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
    paddingVertical: 0,
  },
  customInputUnit: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    fontWeight: '700',
    marginLeft: 6,
  },
  applyQuotaBtn: {
    height: 42,
    paddingHorizontal: 16,
    borderRadius: 10,
    backgroundColor: AppTheme.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  applyQuotaBtnText: {
    color: AppTheme.background,
    fontSize: 13,
    fontWeight: '800',
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingTop: 6,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: AppTheme.border,
  },
  switchTitle: {
    color: AppTheme.textPrimary,
    fontSize: 13,
    fontWeight: '700',
  },
  switchSub: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    lineHeight: 16,
  },
  pruneQuotaBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    height: 42,
    borderRadius: AppLayout.buttonRadius,
    backgroundColor: AppTheme.surfaceElevated,
    borderWidth: 1,
    borderColor: AppTheme.accent,
  },
  pruneQuotaBtnText: {
    color: AppTheme.accent,
    fontSize: 13,
    fontWeight: '700',
  },
  faceCacheClearBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    height: 42,
    borderRadius: AppLayout.buttonRadius,
    backgroundColor: AppTheme.surfaceElevated,
    borderWidth: 1,
    borderColor: FACE_INDEX_BAR_COLOR,
  },
  faceCacheClearBtnText: {
    color: FACE_INDEX_BAR_COLOR,
    fontSize: 13,
    fontWeight: '700',
  },
  protectedBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 12,
    backgroundColor: 'rgba(74,222,128,0.1)',
    borderWidth: 1,
    borderColor: 'rgba(74,222,128,0.32)',
  },
  protectedBannerText: {
    flex: 1,
    color: AppTheme.success,
    fontSize: 12,
    fontWeight: '600',
    lineHeight: 17,
  },
  receiptCard: {
    padding: 13,
    borderRadius: AppLayout.cardRadius,
    backgroundColor: 'rgba(74,222,128,0.08)',
    borderWidth: 1,
    borderColor: 'rgba(74,222,128,0.35)',
    gap: 10,
  },
  receiptHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  receiptTitle: {
    flex: 1,
    color: AppTheme.success,
    fontSize: 13,
    fontWeight: '800',
  },
  receiptTime: {
    color: AppTheme.textSecondary,
    fontSize: 10,
    fontVariant: ['tabular-nums'],
  },
  receiptStatsRow: {
    flexDirection: 'row',
    gap: 12,
  },
  receiptStat: {
    flex: 1,
    gap: 2,
  },
  receiptStatLabel: {
    color: AppTheme.textSecondary,
    fontSize: 11,
  },
  receiptStatValue: {
    color: AppTheme.textPrimary,
    fontSize: 13,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  receiptMetaChips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  receiptChip: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: DesignTokens.radius.sm,
    backgroundColor: DesignTokens.readOnly.badgeNeutralBg,
    borderWidth: 1,
    borderColor: DesignTokens.readOnly.hairlineBorder,
  },
  receiptChipText: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  receiptNotes: {
    gap: 3,
    paddingTop: 4,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: 'rgba(74,222,128,0.22)',
  },
  receiptNoteLine: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    lineHeight: 16,
  },
  plansStack: {
    gap: 12,
  },
  planTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  planTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
  },
  planTitle: {
    color: AppTheme.textPrimary,
    fontSize: 15,
    fontWeight: '700',
  },
  planEstText: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  badgePill: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: DesignTokens.radius.sm,
    borderWidth: 1,
    borderColor: DesignTokens.readOnly.hairlineBorder,
  },
  badgePillText: {
    fontSize: 10,
    fontWeight: '700',
  },
  tagGroup: {
    gap: 6,
  },
  tagGroupLabel: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontWeight: '600',
  },
  scopeTag: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: DesignTokens.radius.sm,
    borderWidth: 1,
  },
  scopeTagText: {
    fontSize: 11,
    fontWeight: '600',
  },
  preserveTag: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: DesignTokens.radius.sm,
    backgroundColor: DesignTokens.readOnly.badgeSuccessBg,
    borderWidth: 1,
    borderColor: DesignTokens.readOnly.hairlineBorder,
  },
  preserveTagText: {
    color: DesignTokens.readOnly.badgeSuccessFg,
    fontSize: 11,
    fontWeight: '600',
  },
  l3CheckList: {
    gap: 8,
    padding: 10,
    borderRadius: 10,
    backgroundColor: AppTheme.background,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: AppTheme.border,
  },
  checkboxRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    paddingVertical: 3,
  },
  checkboxTitle: {
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '700',
  },
  checkboxSub: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    lineHeight: 15,
  },
  blockedNoteText: {
    color: AppTheme.accentWarm,
    fontSize: 11,
    lineHeight: 16,
  },
  planBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    height: 44,
    borderRadius: AppLayout.buttonRadius,
  },
  planBtnText: {
    color: AppTheme.background,
    fontSize: 13,
    fontWeight: '800',
  },
  segmentWrap: {
    flexDirection: 'row',
    backgroundColor: AppTheme.surface,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: AppTheme.border,
    padding: 4,
    gap: 4,
  },
  segmentBtn: {
    flex: 1,
    paddingVertical: 8,
    paddingHorizontal: 6,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segmentBtnActive: {
    backgroundColor: AppTheme.surfaceElevated,
  },
  segmentBtnText: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontWeight: '600',
  },
  segmentBtnTextActive: {
    color: AppTheme.accent,
    fontWeight: '800',
  },
  listRow: {
    paddingHorizontal: 14,
    paddingVertical: 12,
    gap: 6,
  },
  listRowBorder: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: AppTheme.border,
  },
  bucketHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
  },
  rowTopSplit: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 10,
  },
  rowTitleLine: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
  },
  rowTitle: {
    color: AppTheme.textPrimary,
    fontSize: 13,
    fontWeight: '700',
  },
  rowSubtitle: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    lineHeight: 16,
  },
  rowMetaText: {
    color: AppTheme.textSecondary,
    fontSize: 10,
    fontVariant: ['tabular-nums'],
  },
  rowRightCol: {
    alignItems: 'flex-end',
    gap: 4,
    flexShrink: 0,
  },
  rowSizeText: {
    color: AppTheme.textPrimary,
    fontSize: 13,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  inlineBadges: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
  },
  warnMiniBadge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: DesignTokens.radius.sm,
    backgroundColor: DesignTokens.readOnly.badgeWarmBg,
    borderWidth: 1,
    borderColor: DesignTokens.readOnly.hairlineBorder,
  },
  warnMiniBadgeText: {
    color: DesignTokens.readOnly.badgeWarmFg,
    fontSize: 10,
    fontWeight: '700',
  },
  dangerMiniBadge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: DesignTokens.radius.sm,
    backgroundColor: DesignTokens.readOnly.badgeDangerBg,
    borderWidth: 1,
    borderColor: DesignTokens.readOnly.hairlineBorder,
  },
  dangerMiniBadgeText: {
    color: DesignTokens.readOnly.badgeDangerFg,
    fontSize: 10,
    fontWeight: '700',
  },
  samplePathsBox: {
    marginTop: 4,
    padding: 10,
    borderRadius: 9,
    backgroundColor: AppTheme.background,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: AppTheme.border,
    gap: 4,
  },
  samplePathsTitle: {
    color: AppTheme.textSecondary,
    fontSize: 10,
    fontWeight: '700',
  },
  samplePathLine: {
    color: AppTheme.textPrimary,
    fontSize: 10,
    lineHeight: 14,
    fontFamily: MONO_FONT,
  },
  moduleTag: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: DesignTokens.radius.sm,
    backgroundColor: DesignTokens.readOnly.badgeNeutralBg,
    borderWidth: 1,
    borderColor: DesignTokens.readOnly.hairlineBorder,
  },
  moduleTagText: {
    color: DesignTokens.readOnly.badgeNeutralFg,
    fontSize: 10,
    fontWeight: '600',
  },
  monoKeyText: {
    color: AppTheme.textSecondary,
    fontSize: 10,
    fontFamily: MONO_FONT,
  },
  protectedReasonText: {
    color: AppTheme.accent,
    fontSize: 10,
    lineHeight: 14,
  },
  keychainHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: AppTheme.border,
    backgroundColor: 'rgba(36,40,51,0.55)',
  },
  reconcileBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 11,
    paddingVertical: 8,
    borderRadius: 9,
    backgroundColor: AppTheme.accent,
    flexShrink: 0,
  },
  reconcileBtnText: {
    color: AppTheme.background,
    fontSize: 11,
    fontWeight: '800',
  },
  presenceDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  meterBlock: {
    gap: 4,
    marginTop: 2,
  },
  meterLabel: {
    color: AppTheme.textSecondary,
    fontSize: 10,
    fontVariant: ['tabular-nums'],
  },
  emptyBox: {
    paddingVertical: 24,
    alignItems: 'center',
  },
  emptyBoxText: {
    color: AppTheme.textSecondary,
    fontSize: 12,
  },
});
