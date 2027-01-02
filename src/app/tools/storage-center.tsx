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
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ResponsiveContainer } from '@/components/ResponsiveContainer';
import { ScreenHeader, safeNavigateBack } from '@/components/ScreenHeader';
import { SectionHeader } from '@/components/SectionHeader';
import {
  CleanupPlanCard,
  CleanupReceiptCard,
  FindingCard,
} from '@/components/storage/StorageCleanupCards';
import {
  StorageDistributionCard,
  StorageFaceCacheCard,
  StorageImageQuotaCard,
} from '@/components/storage/StorageQuotaAndOverviewCards';
import {
  AsyncKeyRow,
  BucketRow,
  KeychainSlotRow,
} from '@/components/storage/StorageTransparencyLists';
import {
  ActionButton,
  InfoBadge,
  NoticeBanner,
  SegmentedControl,
  TelemetryTile,
} from '@/components/ui';
import { AppTheme, DesignTokens } from '@/constants/theme';
import { useResponsiveLayout } from '@/lib/responsive/useResponsiveLayout';
import {
  type CacheGcStatus,
  getCacheGcStatus,
  runBackgroundCacheGcNow,
  scheduleBackgroundCacheGc,
  subscribeCacheGcStatus,
} from '@/lib/storage/cacheGcScheduler';
import {
  type StorageDetailTabKey,
  buildStorageDashboardViewModel,
  formatStoragePresetLabel,
} from '@/lib/storage/storageDashboardModel';
import {
  executeStorageCleanup,
  inspectLocalStorageSnapshot,
  reconcileStorageKeychainMirrors,
  saveStorageCachePolicy,
  subscribeStorageCachePolicy,
} from '@/lib/storage/storageInspector';
import {
  MAX_IMAGE_CACHE_MB,
  MIN_IMAGE_CACHE_MB,
  type ImageCachePresetSpaceWarning,
  buildTieredCleanupPlans,
  clampImageCacheMb,
  computeImageCacheByteBudgets,
  evaluateImageCachePresetSpaceWarning,
  formatBytesHuman,
} from '@/lib/storage/storagePolicy';
import type {
  CleanupTierId,
  L3CleanupSelection,
  LocalStorageSnapshot,
  SandboxBucketId,
  StorageCleanupReceipt,
  StorageRemediationAction,
  TieredCleanupPlan,
} from '@/lib/storage/storageTypes';

type BannerState = {
  tone: 'success' | 'warm' | 'danger';
  message: string;
};

type PendingConfirmState =
  | {
      kind: 'cleanup';
      tier: 'L2' | 'L3';
      title: string;
      message: string;
      confirmLabel: string;
      l3Selection?: L3CleanupSelection;
    }
  | {
      kind: 'quota_warning';
      warning: ImageCachePresetSpaceWarning;
    };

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
  const [customMbInput, setCustomMbInput] = useState('512');
  const [detailTab, setDetailTab] = useState<StorageDetailTabKey>('buckets');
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
      if (bannerTimerRef.current) clearTimeout(bannerTimerRef.current);
    };
  }, []);

  const showBanner = useCallback((tone: BannerState['tone'], message: string) => {
    if (!isMountedRef.current) return;
    setBanner({ tone, message });
    if (bannerTimerRef.current) clearTimeout(bannerTimerRef.current);
    bannerTimerRef.current = setTimeout(() => {
      if (isMountedRef.current) setBanner(null);
    }, 3600);
  }, []);

  const triggerHaptic = useCallback((type: 'selection' | 'success' | 'warn') => {
    if (Platform.OS === 'web') return;
    if (type === 'selection') Haptics.selectionAsync().catch(() => {});
    else if (type === 'success') {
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
    return subscribeCacheGcStatus((next) => {
      if (!isMountedRef.current) return;
      const wasRunning = prevGcRunningRef.current;
      prevGcRunningRef.current = next.running;
      setGcStatus(next);
      if (wasRunning && !next.running) void loadSnapshot('silent');
    });
  }, [loadSnapshot]);

  useEffect(() => {
    return subscribeStorageCachePolicy((nextPolicy) => {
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
        showBanner('warm', '后台缓存裁剪暂不可用，请稍后重试');
        return;
      }
      if (result.skipped) {
        triggerHaptic('selection');
        showBanner(
          'warm',
          result.reason === 'already_running'
            ? '后台清理正在执行中，完成后将自动刷新占用'
            : '当前缓存已在目标水位以内，无需裁剪',
        );
        return;
      }
      triggerHaptic('success');
      showBanner(
        result.deletedCount > 0 ? 'success' : 'warm',
        result.deletedCount > 0
          ? `配额裁剪完成，释放 ${formatBytesHuman(Math.max(0, result.freedBytes))}，清理 ${result.deletedCount} 个文件${result.cancelled ? '（已响应系统中断）' : ''}`
          : '当前缓存已低于目标水位，无需裁剪',
      );
    } catch (err) {
      triggerHaptic('warn');
      showBanner('danger', `清理失败：${err instanceof Error ? err.message : '执行裁剪失败'}`);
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
        const tierLabel = tier === 'face_cache_only' ? '验脸加速缓存清理' : `${tier} 清理`;
        showBanner(
          'success',
          `${tierLabel}完成，释放 ${formatBytesHuman(Math.max(0, receipt.freedBytes))}，删除 ${receipt.deletedFilesCount} 个文件`,
        );
      } catch (err) {
        triggerHaptic('warn');
        showBanner('danger', `清理失败：${err instanceof Error ? err.message : '执行清理失败'}`);
      } finally {
        if (isMountedRef.current) setBusyAction(null);
      }
    },
    [busyAction, l3Selection, runManualPrune, showBanner, triggerHaptic],
  );

  const requestCleanupWithConfirm = useCallback(
    (plan: TieredCleanupPlan) => {
      if (plan.tier === 'prune_quota' || plan.tier === 'face_cache_only' || plan.tier === 'L1') {
        void runCleanup(plan.tier);
        return;
      }
      if (plan.tier === 'L3') {
        const hasAnySelected =
          l3Selection.clearLocalReviewedHistory ||
          l3Selection.clearResumeBookmarksAndRecentScopes ||
          l3Selection.clearUnknownAsyncKeys;
        if (!hasAnySelected) {
          showBanner('warm', '请先在 L3 卡片中勾选至少一项需要重置的记录');
          return;
        }
      }

      const title =
        plan.tier === 'L2'
          ? '确认清理缓存与本地排障日志（L2）？'
          : '确认执行审片足迹与历史重置（L3）？';
      const message = [
        `预计释放：${formatBytesHuman(plan.estimatedFreedBytes)}`,
        plan.impactSummary ? `清理后体感：${plan.impactSummary}` : '',
        `清理范围：${plan.willClearLabels.join('、')}`,
        `完整保留：${plan.willPreserveLabels.join('、')}`,
      ]
        .filter(Boolean)
        .join('\n');
      const confirmLabel = plan.tier === 'L2' ? '确认执行 L2' : '确认执行 L3';

      if (Platform.OS === 'web') {
        setPendingConfirm({
          kind: 'cleanup',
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
          onPress: () => void runCleanup(plan.tier, plan.tier === 'L3' ? l3Selection : undefined),
        },
      ]);
    },
    [l3Selection, runCleanup, showBanner],
  );

  const commitQuotaMb = useCallback(
    async (clampedMb: number) => {
      if (!snapshot || busyAction) return;
      setPendingConfirm(null);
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
            ? `上限已设为 ${formatStoragePresetLabel(updatedPolicy.maxImageCacheMb)}，正在后台自动回收超额缓存（不影响正常使用）`
            : `图片缓存上限已更新为 ${formatStoragePresetLabel(updatedPolicy.maxImageCacheMb)}`,
        );
      } catch (err) {
        showBanner('danger', `配额更新失败：${err instanceof Error ? err.message : '更新配额失败'}`);
      } finally {
        if (isMountedRef.current) setBusyAction(null);
      }
    },
    [busyAction, showBanner, snapshot, triggerHaptic],
  );

  const handleRequestApplyQuotaMb = useCallback(
    (rawMb: number) => {
      if (!snapshot || busyAction) return;
      const clampedMb = clampImageCacheMb(rawMb);
      const spaceWarning = evaluateImageCachePresetSpaceWarning(
        clampedMb,
        snapshot.deviceAvailableBytes,
      );
      if (!spaceWarning) {
        void commitQuotaMb(clampedMb);
        return;
      }
      triggerHaptic('warn');
      if (Platform.OS === 'web') {
        setPendingConfirm({ kind: 'quota_warning', warning: spaceWarning });
        return;
      }
      Alert.alert('磁盘剩余空间余量偏紧', spaceWarning.message, [
        { text: '取消', style: 'cancel' },
        {
          text: `改用推荐 ${formatStoragePresetLabel(spaceWarning.recommendedMb)}`,
          onPress: () => void commitQuotaMb(spaceWarning.recommendedMb),
        },
        {
          text: `仍设为 ${formatStoragePresetLabel(spaceWarning.presetMb)}`,
          style: 'destructive',
          onPress: () => void commitQuotaMb(spaceWarning.presetMb),
        },
      ]);
    },
    [busyAction, commitQuotaMb, snapshot, triggerHaptic],
  );

  const handleSubmitCustomMb = useCallback(() => {
    const parsed = Number.parseInt(customMbInput.trim(), 10);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      showBanner('warm', `请输入 ${MIN_IMAGE_CACHE_MB}–${MAX_IMAGE_CACHE_MB} 之间的有效整数 MB`);
      return;
    }
    const clamped = clampImageCacheMb(parsed);
    if (clamped !== parsed) {
      showBanner(
        'warm',
        `输入超出范围，已按 ${MIN_IMAGE_CACHE_MB}–${MAX_IMAGE_CACHE_MB} MB 自动修正为 ${formatStoragePresetLabel(clamped)}`,
      );
    }
    handleRequestApplyQuotaMb(clamped);
  }, [customMbInput, handleRequestApplyQuotaMb, showBanner]);

  const handleToggleAutoEnforce = useCallback(
    async (next: boolean) => {
      if (busyAction) return;
      setBusyAction('policy_toggle');
      try {
        const updated = await saveStorageCachePolicy({ autoEnforceOnBackground: next });
        if (!isMountedRef.current) return;
        setSnapshot((prev) => (prev ? { ...prev, policy: updated } : prev));
        if (next) scheduleBackgroundCacheGc('policy_update', { useBackgroundTask: true });
        triggerHaptic('selection');
        showBanner('success', next ? '已开启切入后台时自动裁剪超额缓存' : '已关闭切入后台自动裁剪');
      } catch (err) {
        showBanner('danger', `设置更新失败：${err instanceof Error ? err.message : '切换失败'}`);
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
      const syncedLabels = [
        result.syncedNasConfig ? 'NAS 配置安全备份' : '',
        result.syncedCullContext ? '相册整理上下文备份' : '',
      ].filter(Boolean);
      showBanner(
        'success',
        syncedLabels.length > 0
          ? `已完成同步：${syncedLabels.join('、')}`
          : '防重装安全备份已处于一致状态，无需额外写入',
      );
    } catch (err) {
      showBanner('danger', `同步失败：${err instanceof Error ? err.message : '同步钥匙串备份失败'}`);
    } finally {
      if (isMountedRef.current) setBusyAction(null);
    }
  }, [busyAction, showBanner, triggerHaptic]);

  const handleFindingAction = useCallback(
    (action: StorageRemediationAction) => {
      if (action === 'prune_quota') void runCleanup('prune_quota');
      else if (action === 'clear_face_cache') void runCleanup('face_cache_only');
      else if (action === 'clean_l1') void runCleanup('L1');
      else if (action === 'clean_l2') {
        const l2Plan = snapshot
          ? buildTieredCleanupPlans(snapshot, l3Selection).find((p) => p.tier === 'L2')
          : null;
        if (l2Plan) requestCleanupWithConfirm(l2Plan);
        else void runCleanup('L2');
      } else if (action === 'reconcile_backups') void handleReconcileKeychain();
      else if (action === 'open_photo_cull') router.push('/tools/photo-cull');
      else if (action === 'apply_compact_64mb') handleRequestApplyQuotaMb(64);
    },
    [
      handleReconcileKeychain,
      handleRequestApplyQuotaMb,
      l3Selection,
      requestCleanupWithConfirm,
      router,
      runCleanup,
      snapshot,
    ],
  );

  const derived = useMemo(() => {
    if (!snapshot) return null;
    const budgets = computeImageCacheByteBudgets(snapshot.policy.maxImageCacheMb);
    const allPlans = buildTieredCleanupPlans(snapshot, l3Selection);
    return {
      budgets,
      ...buildStorageDashboardViewModel({ snapshot, budgets, allPlans }),
    };
  }, [l3Selection, snapshot]);

  const isBusy = busyAction !== null;

  return (
    <View style={styles.root}>
      <Stack.Screen options={{ headerShown: false }} />
      <ScreenHeader
        title="本地存储与缓存治理"
        dismissVariant="close"
        onBack={() => safeNavigateBack()}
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
          <NoticeBanner tone={banner.tone} message={banner.message} />
        </ResponsiveContainer>
      ) : null}

      {pendingConfirm ? (
        <ResponsiveContainer maxWidth={1080} style={styles.bannerOuter}>
          <View style={styles.inlineConfirmCard}>
            <Text style={styles.inlineConfirmTitle}>
              {pendingConfirm.kind === 'cleanup' ? pendingConfirm.title : '磁盘剩余空间余量偏紧'}
            </Text>
            <Text style={styles.inlineConfirmBody}>
              {pendingConfirm.kind === 'cleanup'
                ? pendingConfirm.message
                : pendingConfirm.warning.message}
            </Text>
            <View style={styles.inlineConfirmActions}>
              <ActionButton
                label="取消"
                size="sm"
                variant="secondary"
                onPress={() => setPendingConfirm(null)}
              />
              {pendingConfirm.kind === 'cleanup' ? (
                <ActionButton
                  label={pendingConfirm.confirmLabel}
                  size="sm"
                  variant={pendingConfirm.tier === 'L3' ? 'destructive' : 'warm'}
                  onPress={() => void runCleanup(pendingConfirm.tier, pendingConfirm.l3Selection)}
                />
              ) : (
                <>
                  <ActionButton
                    label={`改用推荐 ${formatStoragePresetLabel(pendingConfirm.warning.recommendedMb)}`}
                    size="sm"
                    variant="primary"
                    onPress={() => void commitQuotaMb(pendingConfirm.warning.recommendedMb)}
                  />
                  <ActionButton
                    label={`仍设为 ${formatStoragePresetLabel(pendingConfirm.warning.presetMb)}`}
                    size="sm"
                    variant="destructiveSoft"
                    onPress={() => void commitQuotaMb(pendingConfirm.warning.presetMb)}
                  />
                </>
              )}
            </View>
          </View>
        </ResponsiveContainer>
      ) : null}

      <ScrollView
        contentContainerStyle={[styles.scrollContent, { paddingBottom: insets.bottom + 36 }]}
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
              <Text style={styles.loadingTitle}>正在扫描沙盒目录、配置存储与安全钥匙串…</Text>
              <Text style={styles.loadingSub}>
                所有扫描仅读取文件体积与结构健康度，绝不读取或展示任何密码与会话明文
              </Text>
            </View>
          ) : !snapshot || !derived ? (
            <View style={styles.loadingCard}>
              <Ionicons name="alert-circle-outline" size={28} color={AppTheme.danger} />
              <Text style={styles.loadingTitle}>暂时无法获取存储快照</Text>
              <ActionButton label="重试扫描" size="md" onPress={() => void loadSnapshot('initial')} />
            </View>
          ) : (
            <>
              <View style={styles.section}>
                <View style={styles.sectionTopRow}>
                  <SectionHeader title="总览与空间分布" />
                  <View style={styles.scanMetaRow}>
                    <Text style={styles.scanMetaText}>
                      耗时 {snapshot.scanDurationMs} ms · {snapshot.platform.toUpperCase()}
                    </Text>
                    <ActionButton
                      label="重新扫描"
                      icon="refresh-outline"
                      size="sm"
                      variant="outline"
                      disabled={refreshing || isBusy}
                      onPress={() => void loadSnapshot('refresh')}
                    />
                  </View>
                </View>

                <View style={[styles.kpiGrid, layout.isExpanded && styles.kpiGridExpanded]}>
                  <TelemetryTile
                    label="应用本地总占用"
                    value={formatBytesHuman(derived.totalLocalBytes)}
                    subtitle={`沙盒 ${formatBytesHuman(snapshot.totalAppSandboxBytes)} · 配置 ${formatBytesHuman(snapshot.asyncStorageTotalBytes)} · 钥匙串 ${formatBytesHuman(snapshot.keychainTotalBytes)}`}
                    tone="neutral"
                    style={layout.isExpanded ? styles.kpiItemExpanded : styles.kpiItem}
                  />
                  <TelemetryTile
                    label="其中图片缓存"
                    value={formatBytesHuman(snapshot.totalImageCacheBytes)}
                    subtitle={`上限 ${formatBytesHuman(derived.budgets.maxTotalBytes)} · ${snapshot.totalImageCacheFiles} / ${derived.budgets.maxTotalFiles} 个文件`}
                    tone={derived.quotaTone}
                    ratio={Math.min(1, derived.quotaRatio)}
                    style={layout.isExpanded ? styles.kpiItemExpanded : styles.kpiItem}
                  />
                  <TelemetryTile
                    label="无损可释放空间"
                    value={formatBytesHuman(snapshot.reclaimableL1Bytes)}
                    subtitle={`图片与临时缓存 (L1) · 含排障日志共 ${formatBytesHuman(snapshot.reclaimableL2Bytes)}`}
                    tone="success"
                    style={layout.isExpanded ? styles.kpiItemExpanded : styles.kpiItem}
                  />
                  <TelemetryTile
                    label="本机剩余磁盘"
                    value={
                      snapshot.deviceAvailableBytes != null
                        ? formatBytesHuman(snapshot.deviceAvailableBytes)
                        : '—'
                    }
                    subtitle={
                      snapshot.deviceTotalBytes != null
                        ? `总容量 ${formatBytesHuman(snapshot.deviceTotalBytes)}`
                        : '当前环境不可读取设备磁盘容量'
                    }
                    tone={derived.diskTone}
                    ratio={derived.diskUsedRatio}
                    style={layout.isExpanded ? styles.kpiItemExpanded : styles.kpiItem}
                  />
                </View>

                <StorageDistributionCard derived={derived} />
              </View>

              <View style={styles.section}>
                <SectionHeader title="健康自检与异常建议" />
                <View style={styles.card}>
                  <View style={styles.cardPad}>
                    {snapshot.findings.length === 0 ? (
                      <NoticeBanner
                        tone="success"
                        icon="shield-checkmark-outline"
                        title="本地存储一切健康，无异常或超额占用"
                        message="已自动核验图片缓存水位、残留文件、待同步审片草稿保护、防重装安全备份与配置完整性。"
                      />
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
                        <Text style={styles.contractsLabel}>已通过的一致性核验</Text>
                        <View style={styles.pillsRow}>
                          {snapshot.verifiedContracts.map((item, idx) => (
                            <InfoBadge
                              key={`${item}-${idx}`}
                              label={item}
                              tone="success"
                              icon="checkmark-circle"
                            />
                          ))}
                        </View>
                      </View>
                    ) : null}
                  </View>
                </View>
              </View>

              <View style={styles.section}>
                <SectionHeader title="本地图片缓存空间上限" />
                <StorageImageQuotaCard
                  snapshot={snapshot}
                  budgets={derived.budgets}
                  derived={derived}
                  gcStatus={gcStatus}
                  customMbInput={customMbInput}
                  onChangeCustomMbInput={setCustomMbInput}
                  onSelectPresetMb={handleRequestApplyQuotaMb}
                  onSubmitCustomMb={handleSubmitCustomMb}
                  onToggleAutoEnforce={(next) => void handleToggleAutoEnforce(next)}
                  onPruneQuota={() => void runCleanup('prune_quota')}
                  busyAction={busyAction}
                  isBusy={isBusy}
                />
              </View>

              <View style={styles.section}>
                <SectionHeader title="端侧验脸特征加速缓存" />
                <StorageFaceCacheCard
                  faceCacheSummary={snapshot.faceCacheSummary}
                  busyAction={busyAction}
                  isBusy={isBusy}
                  onClearFaceCache={() => void runCleanup('face_cache_only')}
                />
              </View>

              <View style={styles.section}>
                <SectionHeader title="按需空间清理（无损缓存 → 历史重置）" />
                <NoticeBanner
                  tone="success"
                  icon="lock-closed-outline"
                  message={`安全底线：当前 ${snapshot.unsyncedDraftCount} 条待上云/待结算审片草稿（${formatBytesHuman(snapshot.unsyncedDraftBytes)}）、时间基准与 NAS 登录凭据均已强制锁定保护，下方任何档位清理都不会误删。`}
                />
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

              <View style={styles.section}>
                <SectionHeader title="全量本地存储透明明细" />
                <SegmentedControl
                  value={detailTab}
                  onChange={setDetailTab}
                  options={[
                    { value: 'buckets', label: '沙盒目录', count: derived.sortedBuckets.length },
                    { value: 'async', label: '配置与历史', count: derived.sortedAsyncKeys.length },
                    {
                      value: 'keychain',
                      label: `安全钥匙串 ${derived.presentKeychainCount}/${snapshot.keychainSlots.length}`,
                    },
                  ]}
                />

                {detailTab === 'buckets' ? (
                  <View style={styles.card}>
                    {derived.sortedBuckets.map((bucket, idx) => (
                      <BucketRow
                        key={bucket.id}
                        bucket={bucket}
                        expanded={Boolean(expandedBuckets[bucket.id])}
                        onToggle={() =>
                          setExpandedBuckets((prev) => ({ ...prev, [bucket.id]: !prev[bucket.id] }))
                        }
                        isLast={idx === derived.sortedBuckets.length - 1}
                      />
                    ))}
                  </View>
                ) : detailTab === 'async' ? (
                  <View style={styles.card}>
                    {derived.sortedAsyncKeys.length === 0 ? (
                      <View style={styles.emptyBox}>
                        <Text style={styles.emptyBoxText}>当前无本地配置键值记录</Text>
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
                      <View style={styles.flexGap2}>
                        <Text style={styles.cardTitle}>系统钥匙串安全槽位审计</Text>
                        <Text style={styles.cardSubMeta}>
                          仅统计存在状态与字节水位，绝不读取或展示任何密码与会话令牌明文
                        </Text>
                      </View>
                      <ActionButton
                        label="一键同步安全备份"
                        icon="sync-outline"
                        size="sm"
                        variant="primary"
                        loading={busyAction === 'reconcile'}
                        disabled={isBusy}
                        onPress={() => void handleReconcileKeychain()}
                      />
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

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: AppTheme.background },
  headerActions: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  headerIconBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: AppTheme.surfaceElevated,
    borderWidth: 1,
    borderColor: AppTheme.borderInteractive,
  },
  pressed: { opacity: DesignTokens.interactive.pressedOpacity },
  bannerOuter: { paddingHorizontal: 16, paddingTop: 8 },
  inlineConfirmCard: {
    backgroundColor: AppTheme.surfaceElevated,
    borderRadius: DesignTokens.radius.xl,
    borderWidth: 1,
    borderColor: AppTheme.accentWarm,
    padding: 14,
    gap: 10,
  },
  inlineConfirmTitle: { color: AppTheme.textPrimary, fontSize: 14.5, fontWeight: '700' },
  inlineConfirmBody: { color: AppTheme.textSecondary, fontSize: 12.5, lineHeight: 18 },
  inlineConfirmActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'flex-end',
    gap: 8,
  },
  scrollContent: { paddingTop: 12 },
  body: { paddingHorizontal: 16, gap: 22 },
  loadingCard: {
    backgroundColor: AppTheme.surface,
    borderRadius: DesignTokens.radius.xl,
    borderWidth: 1,
    borderColor: AppTheme.border,
    padding: 28,
    alignItems: 'center',
    gap: 10,
  },
  loadingTitle: {
    color: AppTheme.textPrimary,
    fontSize: 14.5,
    fontWeight: '700',
    textAlign: 'center',
  },
  loadingSub: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    lineHeight: 18,
    textAlign: 'center',
  },
  section: { gap: 12 },
  sectionTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 8,
  },
  scanMetaRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  scanMetaText: {
    color: AppTheme.textTertiary,
    fontSize: 11.5,
    fontVariant: ['tabular-nums'],
  },
  kpiGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  kpiGridExpanded: { flexWrap: 'nowrap' },
  kpiItem: { width: '48%', flexGrow: 1 },
  kpiItemExpanded: { flex: 1 },
  card: {
    backgroundColor: AppTheme.surface,
    borderRadius: DesignTokens.radius.xl,
    borderWidth: 1,
    borderColor: AppTheme.border,
    overflow: 'hidden',
  },
  cardPad: { padding: 16, gap: 12 },
  flexGap2: { flex: 1, gap: 2 },
  cardTitle: { color: AppTheme.textPrimary, fontSize: 14.5, fontWeight: '700' },
  cardSubMeta: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    lineHeight: 17,
    fontVariant: ['tabular-nums'],
  },
  findingsList: { gap: 10 },
  contractsWrap: { gap: 7, paddingTop: 4 },
  contractsLabel: { color: AppTheme.textTertiary, fontSize: 11.5, fontWeight: '600' },
  pillsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  plansStack: { gap: 12 },
  emptyBox: { padding: 24, alignItems: 'center' },
  emptyBoxText: { color: AppTheme.textSecondary, fontSize: 13 },
  keychainHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 10,
    paddingHorizontal: 15,
    paddingVertical: 13,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: AppTheme.border,
  },
});
