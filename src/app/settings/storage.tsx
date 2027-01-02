import { Ionicons } from '@expo/vector-icons';
import DeviceTelemetry from 'device-telemetry';
import { Paths } from 'expo-file-system';
import { useFocusEffect, useRouter, type Href } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, Keyboard, Platform, Pressable, Text, TextInput, View } from 'react-native';

import { KeyboardDoneAccessory } from '@/components/KeyboardDoneAccessory';
import { SectionHeader } from '@/components/SectionHeader';
import {
  SettingsSubPageShell,
  SettingsWebConfirmModal,
  SwitchRow,
  navigateSettingsBack,
  settingsSharedStyles as styles,
  useSettingsFeedback,
} from '@/components/settings/SettingsSectionPrimitives';
import { AppTheme } from '@/constants/theme';
import {
  createEmptyNimaModelsStatus,
  type NimaModelsStatus,
} from '@/lib/photo-cull/nimaModelPolicy';
import {
  deleteNimaModels,
  inspectNimaModelsStatus,
  isNimaSandboxSupported,
  subscribeNimaModelsStatus,
} from '@/lib/photo-cull/nimaModelStore';
import {
  enforceImageCacheQuotaAsync,
  getCachedQuickImageCacheUsage,
  measureQuickImageCacheUsageAsync,
  type QuickImageCacheUsage,
} from '@/lib/photo-cull/imageCacheManager';
import { useResponsiveLayout } from '@/lib/responsive/useResponsiveLayout';
import {
  STORAGE_QUOTA_PRESET_OPTIONS,
  computeQuotaUsageTone,
  formatStorageQuotaMbLabel,
  parseCustomQuotaMbInput,
} from '@/lib/settings/settingsModel';
import { scheduleBackgroundCacheGc } from '@/lib/storage/cacheGcScheduler';
import {
  loadStorageCachePolicy,
  saveStorageCachePolicy,
  subscribeStorageCachePolicy,
} from '@/lib/storage/storageInspector';
import {
  DEFAULT_STORAGE_CACHE_POLICY,
  IMAGE_CACHE_PRESETS_MB,
  LARGE_IMAGE_CACHE_WARNING_MIN_MB,
  MAX_IMAGE_CACHE_MB,
  MIN_IMAGE_CACHE_MB,
  computeImageCacheByteBudgets,
  evaluateImageCachePresetSpaceWarning,
  formatBytesHuman,
} from '@/lib/storage/storagePolicy';
import type { StorageCachePolicyPrefs } from '@/lib/storage/storageTypes';

const CUSTOM_MB_ACCESSORY_ID = 'settings-storage-custom-quota-mb-done';

const EXTRA_PRESET_TAGS: Readonly<Record<number, string>> = {
  4096: '初筛推荐',
  8192: '超大库',
};

const STORAGE_PRESET_BUTTON_OPTIONS = IMAGE_CACHE_PRESETS_MB.map((mb) => {
  const existing = STORAGE_QUOTA_PRESET_OPTIONS.find((item) => item.mb === mb);
  if (existing) return existing;
  return {
    mb,
    label: formatStorageQuotaMbLabel(mb),
    tag: EXTRA_PRESET_TAGS[mb] ?? '大容量',
  };
});

async function readDeviceAvailableBytes(): Promise<number | null> {
  if (Platform.OS !== 'web') {
    try {
      const value = Paths.availableDiskSpace;
      if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
        return value;
      }
    } catch {
      // Fallback to DeviceTelemetry below.
    }
  }
  try {
    const telemetry = await DeviceTelemetry.getSnapshotAsync();
    const value = telemetry?.storageAvailableBytes;
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
      return value;
    }
  } catch {
    return null;
  }
  return null;
}

export default function SettingsStorageScreen() {
  const router = useRouter();
  const layout = useResponsiveLayout();
  const { banner, showBanner, webConfirm, setWebConfirm, haptic, isMountedRef } =
    useSettingsFeedback();

  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [nimaStatus, setNimaStatus] = useState<NimaModelsStatus>(() =>
    createEmptyNimaModelsStatus(isNimaSandboxSupported()),
  );
  const [storagePolicy, setStoragePolicy] = useState<StorageCachePolicyPrefs>(
    DEFAULT_STORAGE_CACHE_POLICY,
  );
  const [cacheUsage, setCacheUsage] = useState<QuickImageCacheUsage>(() =>
    getCachedQuickImageCacheUsage(),
  );
  const [customMbInput, setCustomMbInput] = useState(
    String(DEFAULT_STORAGE_CACHE_POLICY.maxImageCacheMb),
  );
  const [customMbError, setCustomMbError] = useState<string | null>(null);

  const refreshCacheUsage = useCallback(
    async (options?: { force?: boolean }) => {
      const next = await measureQuickImageCacheUsageAsync({
        force: options?.force,
        maxAgeMs: 10_000,
      });
      if (isMountedRef.current) setCacheUsage(next);
      return next;
    },
    [isMountedRef],
  );

  const refreshAll = useCallback(async () => {
    const [policy, usage, nextNima] = await Promise.all([
      loadStorageCachePolicy().catch(() => null),
      measureQuickImageCacheUsageAsync({ maxAgeMs: 10_000 }).catch(() => null),
      inspectNimaModelsStatus().catch(() => null),
    ]);
    if (!isMountedRef.current) return;
    if (policy) {
      setStoragePolicy(policy);
      setCustomMbInput(String(policy.maxImageCacheMb));
    }
    if (usage) setCacheUsage(usage);
    if (nextNima) setNimaStatus(nextNima);
  }, [isMountedRef]);

  useEffect(() => {
    const unsub = subscribeStorageCachePolicy((next) => {
      if (!isMountedRef.current) return;
      setStoragePolicy(next);
      setCustomMbInput(String(next.maxImageCacheMb));
    });
    const unsubNima = subscribeNimaModelsStatus((next) => {
      if (isMountedRef.current) setNimaStatus(next);
    });
    return () => {
      unsub();
      unsubNima();
    };
  }, [isMountedRef]);

  useFocusEffect(
    useCallback(() => {
      void refreshAll();
    }, [refreshAll]),
  );

  const quotaTone = useMemo(
    () => computeQuotaUsageTone(cacheUsage.totalBytes, storagePolicy.maxImageCacheMb),
    [cacheUsage.totalBytes, storagePolicy.maxImageCacheMb],
  );
  const quotaBudgets = useMemo(
    () => computeImageCacheByteBudgets(storagePolicy.maxImageCacheMb),
    [storagePolicy.maxImageCacheMb],
  );
  const quotaColor =
    quotaTone.tone === 'danger'
      ? AppTheme.danger
      : quotaTone.tone === 'warn'
        ? AppTheme.accentWarm
        : AppTheme.accent;

  const applyQuotaMb = useCallback(
    async (maxImageCacheMb: number, clampedNote?: string) => {
      setBusyKey('quota');
      setCustomMbError(null);
      haptic('selection');
      try {
        const saved = await saveStorageCachePolicy({ maxImageCacheMb });
        const nextBudget = computeImageCacheByteBudgets(saved.maxImageCacheMb);
        const exceedsNewPolicy =
          cacheUsage.totalBytes > nextBudget.maxTotalBytes ||
          cacheUsage.totalFiles > nextBudget.maxTotalFiles;

        if (isMountedRef.current) {
          setStoragePolicy(saved);
          setCustomMbInput(String(saved.maxImageCacheMb));
        }

        scheduleBackgroundCacheGc('policy_update', {
          useBackgroundTask: true,
          maxImageCacheMb: saved.maxImageCacheMb,
        });

        haptic('success');
        showBanner(
          'success',
          exceedsNewPolicy
            ? `已切换至 ${formatStorageQuotaMbLabel(saved.maxImageCacheMb)}${clampedNote ?? ''}，超额部分将在后台自动回收`
            : `已将图片缓存限额更新为 ${formatStorageQuotaMbLabel(saved.maxImageCacheMb)}${clampedNote ?? ''}`,
        );
      } catch {
        showBanner('danger', '保存缓存限额失败，请稍后重试');
      } finally {
        if (isMountedRef.current) setBusyKey(null);
      }
    },
    [cacheUsage.totalBytes, cacheUsage.totalFiles, haptic, isMountedRef, showBanner],
  );

  const confirmAndApplyQuotaMb = useCallback(
    async (mb: number, clampedNote?: string) => {
      if (mb >= LARGE_IMAGE_CACHE_WARNING_MIN_MB) {
        const availableBytes = await readDeviceAvailableBytes();
        const warning = evaluateImageCachePresetSpaceWarning(mb, availableBytes);
        if (warning) {
          haptic('warn');
          const presetLabel = formatStorageQuotaMbLabel(warning.presetMb);
          const recommendedLabel = formatStorageQuotaMbLabel(warning.recommendedMb);
          if (Platform.OS === 'web') {
            setWebConfirm({
              title: '剩余空间不足',
              message: warning.message,
              confirmLabel: `仍要设为 ${presetLabel}`,
              destructive: true,
              onConfirm: () => applyQuotaMb(warning.presetMb, clampedNote),
            });
            return;
          }
          Alert.alert('剩余空间不足', warning.message, [
            { text: '取消', style: 'cancel' },
            {
              text: `降到 ${recommendedLabel}`,
              onPress: () => void applyQuotaMb(warning.recommendedMb),
            },
            {
              text: `仍要设为 ${presetLabel}`,
              style: 'destructive',
              onPress: () => void applyQuotaMb(warning.presetMb, clampedNote),
            },
          ]);
          return;
        }
      }
      await applyQuotaMb(mb, clampedNote);
    },
    [applyQuotaMb, haptic, setWebConfirm],
  );

  const handleSelectPresetMb = useCallback(
    async (mb: number) => {
      await confirmAndApplyQuotaMb(mb);
    },
    [confirmAndApplyQuotaMb],
  );

  const handleApplyCustomMb = useCallback(() => {
    Keyboard.dismiss();
    const parsed = parseCustomQuotaMbInput(customMbInput);
    if (!parsed.ok) {
      setCustomMbError(parsed.error);
      haptic('warn');
      return;
    }
    const clampedNote = parsed.wasClamped
      ? `（已按 ${MIN_IMAGE_CACHE_MB}–${MAX_IMAGE_CACHE_MB} MB 范围自动修正）`
      : undefined;
    void confirmAndApplyQuotaMb(parsed.mb, clampedNote);
  }, [confirmAndApplyQuotaMb, customMbInput, haptic]);

  const handleToggleAutoEnforce = useCallback(
    async (value: boolean) => {
      haptic('selection');
      setStoragePolicy((prev) => ({ ...prev, autoEnforceOnBackground: value }));
      const saved = await saveStorageCachePolicy({ autoEnforceOnBackground: value });
      if (isMountedRef.current) setStoragePolicy(saved);
      if (value) {
        scheduleBackgroundCacheGc('policy_update', { useBackgroundTask: true });
      }
      showBanner('success', value ? '已开启切入后台自动按限额裁剪' : '已关闭切入后台自动裁剪');
    },
    [haptic, isMountedRef, showBanner],
  );

  const handleManualPrune = useCallback(async () => {
    setBusyKey('prune');
    haptic('selection');
    try {
      const beforeBytes = (await measureQuickImageCacheUsageAsync({ force: true })).totalBytes;
      const result = await enforceImageCacheQuotaAsync({
        maxImageCacheMb: storagePolicy.maxImageCacheMb,
        forceToTarget: true,
      });
      const afterUsage = await measureQuickImageCacheUsageAsync({ force: true });
      const freedBytes = Math.max(0, beforeBytes - afterUsage.totalBytes);
      setCacheUsage(afterUsage);
      haptic('success');
      if (result.deletedCount > 0) {
        showBanner(
          'success',
          `已裁剪清理 ${result.deletedCount} 个缓存文件，释放 ${formatBytesHuman(freedBytes)}`,
        );
      } else {
        showBanner(
          'warn',
          `当前缓存 ${formatBytesHuman(afterUsage.totalBytes)} 已低于目标水位，无需裁剪`,
        );
      }
    } catch {
      showBanner('danger', '执行缓存裁剪时发生异常');
    } finally {
      if (isMountedRef.current) setBusyKey(null);
    }
  }, [haptic, isMountedRef, showBanner, storagePolicy.maxImageCacheMb]);

  const runDeleteNimaModels = useCallback(async () => {
    setBusyKey('nima');
    try {
      const { removedBytes } = await deleteNimaModels();
      const nextNima = await inspectNimaModelsStatus();
      if (isMountedRef.current) setNimaStatus(nextNima);
      haptic('success');
      showBanner(
        'success',
        removedBytes > 0
          ? `已删除 NIMA 模型，释放 ${formatBytesHuman(removedBytes)}`
          : '已清理 NIMA 模型缓存目录',
      );
    } catch {
      showBanner('danger', '删除 NIMA 模型时发生异常');
    } finally {
      if (isMountedRef.current) setBusyKey(null);
    }
  }, [haptic, isMountedRef, showBanner]);

  const handleConfirmDeleteNima = useCallback(() => {
    const title = '删除 NIMA 模型？';
    const message =
      '将从 App 沙盒中永久删除已安装的 NIMA 技术/美学模型权重，可随时在「相册与审片」设置中重新下载或导入。';
    if (Platform.OS === 'web') {
      setWebConfirm({
        title,
        message,
        confirmLabel: '删除模型',
        destructive: true,
        onConfirm: runDeleteNimaModels,
      });
      return;
    }
    Alert.alert(title, message, [
      { text: '取消', style: 'cancel' },
      { text: '删除模型', style: 'destructive', onPress: () => void runDeleteNimaModels() },
    ]);
  }, [runDeleteNimaModels, setWebConfirm]);

  const hasNimaFiles =
    nimaStatus.totalBytes > 0 || nimaStatus.technical.present || nimaStatus.aesthetic.present;
  const isBusy = busyKey !== null;

  return (
    <SettingsSubPageShell
      title="存储与缓存"
      onBack={() => navigateSettingsBack(router)}
      onRefresh={() => void refreshCacheUsage({ force: true })}
      banner={banner}
      footer={
        <KeyboardDoneAccessory nativeID={CUSTOM_MB_ACCESSORY_ID} onDone={handleApplyCustomMb} />
      }
    >
      <View style={styles.section}>
        <View style={styles.sectionTopRow}>
          <SectionHeader title="存储空间与图片缓存限额" />
          <Pressable
            style={({ pressed }) => [styles.inlineRefreshBtn, pressed && styles.pressed]}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="刷新缓存占用"
            onPress={() => {
              haptic('selection');
              void refreshCacheUsage({ force: true });
            }}
          >
            <Ionicons name="refresh-outline" size={13} color={AppTheme.accent} />
            <Text style={styles.inlineRefreshText}>刷新占用</Text>
          </Pressable>
        </View>

        <View style={styles.card}>
          <View style={styles.quotaSummaryRow}>
            <View style={styles.quotaNumbers}>
              <Text style={styles.quotaUsedValue}>
                {formatBytesHuman(cacheUsage.totalBytes)}
              </Text>
              <Text style={styles.quotaLimitLabel}>
                / {formatBytesHuman(quotaBudgets.maxTotalBytes)}（{quotaTone.percentText}）
              </Text>
            </View>
            <View
              style={[
                styles.statusBadge,
                {
                  backgroundColor:
                    quotaTone.tone === 'danger'
                      ? 'rgba(255,107,107,0.14)'
                      : quotaTone.tone === 'warn'
                        ? 'rgba(255,179,71,0.14)'
                        : 'rgba(77,163,255,0.14)',
                },
              ]}
            >
              <Text style={[styles.statusBadgeText, { color: quotaColor }]}>
                {quotaTone.tone === 'danger'
                  ? '已超额'
                  : quotaTone.tone === 'warn'
                    ? '接近上限'
                    : '水位健康'}
              </Text>
            </View>
          </View>

          <View style={styles.progressTrack}>
            <View
              style={[
                styles.progressFill,
                {
                  width: `${Math.min(100, Math.max(0, quotaTone.ratio * 100))}%`,
                  backgroundColor: quotaColor,
                },
              ]}
            />
          </View>

          <Text style={styles.metaCaption}>
            {cacheUsage.totalFiles} 个文件 · TLS 缓存 {formatBytesHuman(cacheUsage.tlsBytes)} ·
            图片引擎 {formatBytesHuman(cacheUsage.engineBytes)}
            {cacheUsage.orphanTmpCount > 0 ? ` · 残余 tmp ${cacheUsage.orphanTmpCount}` : ''}
            {cacheUsage.duplicateImgCount > 0
              ? ` · 重复本机副本 ${cacheUsage.duplicateImgCount}`
              : ''}
          </Text>

          <View style={styles.subBlock}>
            <Text style={styles.subLabel}>
              快捷容量档位（调低后超额部分将在后台自动回收，不阻塞操作）
            </Text>
            <View style={styles.presetGrid}>
              {STORAGE_PRESET_BUTTON_OPTIONS.map((option) => {
                const active = storagePolicy.maxImageCacheMb === option.mb;
                return (
                  <Pressable
                    key={option.mb}
                    disabled={isBusy}
                    style={({ pressed }) => [
                      styles.presetPill,
                      active && styles.presetPillActive,
                      pressed && styles.pressed,
                      isBusy && styles.disabledOpacity,
                    ]}
                    onPress={() => void handleSelectPresetMb(option.mb)}
                  >
                    <View style={styles.presetTopRow}>
                      <Text
                        style={[styles.presetValue, active && styles.presetValueActive]}
                      >
                        {option.label}
                      </Text>
                      {option.recommended ? <View style={styles.recommendDot} /> : null}
                    </View>
                    <Text style={[styles.presetTag, active && styles.presetTagActive]}>
                      {option.tag}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>

          <View style={styles.subBlock}>
            <Text style={styles.subLabel}>
              自定义整数限额（{MIN_IMAGE_CACHE_MB}–{MAX_IMAGE_CACHE_MB} MB）
            </Text>
            <View style={styles.customInputRow}>
              <TextInput
                style={styles.customInput}
                value={customMbInput}
                onChangeText={(text) => {
                  setCustomMbInput(text);
                  if (customMbError) setCustomMbError(null);
                }}
                keyboardType="number-pad"
                returnKeyType="done"
                onSubmitEditing={handleApplyCustomMb}
                placeholder="例如 512"
                placeholderTextColor={AppTheme.textSecondary}
                inputAccessoryViewID={
                  Platform.OS === 'ios' ? CUSTOM_MB_ACCESSORY_ID : undefined
                }
                maxLength={5}
              />
              <Text style={styles.unitSuffix}>MB</Text>
              <Pressable
                style={({ pressed }) => [
                  styles.applyBtn,
                  pressed && styles.pressed,
                  isBusy && styles.disabledOpacity,
                ]}
                disabled={isBusy}
                onPress={handleApplyCustomMb}
              >
                {busyKey === 'quota' ? (
                  <ActivityIndicator size="small" color="#0B111C" />
                ) : (
                  <Text style={styles.applyBtnText}>应用</Text>
                )}
              </Pressable>
            </View>
            {customMbError ? <Text style={styles.inlineError}>{customMbError}</Text> : null}
          </View>

          <View style={styles.divider} />

          <SwitchRow
            title="切入后台自动按限额裁剪"
            subtitle="每次离开前台时自动清理超额缩略图与过期临时文件"
            value={storagePolicy.autoEnforceOnBackground}
            onValueChange={(v) => void handleToggleAutoEnforce(v)}
          />

          <View style={[styles.dualBtnRow, layout.isCompact && styles.dualBtnColumn]}>
            <Pressable
              style={({ pressed }) => [
                styles.primaryOutlineBtn,
                !layout.isCompact && styles.flexBtn,
                pressed && styles.pressed,
                isBusy && styles.disabledOpacity,
              ]}
              disabled={isBusy}
              onPress={() => void handleManualPrune()}
            >
              {busyKey === 'prune' ? (
                <ActivityIndicator size="small" color={AppTheme.accent} />
              ) : (
                <Ionicons name="cut-outline" size={16} color={AppTheme.accent} />
              )}
              <Text style={styles.primaryOutlineBtnText}>立即按限额裁剪缓存</Text>
            </Pressable>
            <Pressable
              style={({ pressed }) => [
                styles.secondaryBtn,
                !layout.isCompact && styles.flexBtn,
                pressed && styles.pressed,
              ]}
              onPress={() => router.navigate('/tools/storage-center' as Href)}
            >
              <Ionicons name="analytics-outline" size={16} color={AppTheme.textPrimary} />
              <Text style={styles.secondaryBtnText}>本地存储与缓存治理中心</Text>
              <Ionicons name="chevron-forward" size={15} color={AppTheme.textSecondary} />
            </Pressable>
          </View>
          <View style={styles.divider} />

          <View style={styles.subBlock}>
            <Text style={styles.subLabel}>NIMA 质量模型缓存（按需下载 · Apache-2.0）</Text>
            <Text style={styles.metaCaption}>
              {!nimaStatus.platformSupported
                ? '当前平台不支持本地模型缓存'
                : nimaStatus.ready
                  ? `已就绪 · 占用 ${formatBytesHuman(nimaStatus.totalBytes)}（tech + aes）`
                  : hasNimaFiles
                    ? `部分安装 · 占用 ${formatBytesHuman(nimaStatus.totalBytes)}`
                    : '未下载（0 B）'}
            </Text>
            {hasNimaFiles ? (
              <Pressable
                style={({ pressed }) => [
                  styles.dangerBtn,
                  pressed && styles.pressed,
                  isBusy && styles.disabledOpacity,
                ]}
                disabled={isBusy}
                onPress={handleConfirmDeleteNima}
              >
                {busyKey === 'nima' ? (
                  <ActivityIndicator size="small" color={AppTheme.danger} />
                ) : (
                  <Ionicons name="trash-outline" size={16} color={AppTheme.danger} />
                )}
                <Text style={styles.dangerBtnText}>删除 NIMA 模型</Text>
              </Pressable>
            ) : null}
          </View>
        </View>
      </View>

      <SettingsWebConfirmModal
        webConfirm={webConfirm}
        onClose={() => setWebConfirm(null)}
      />
    </SettingsSubPageShell>
  );
}
