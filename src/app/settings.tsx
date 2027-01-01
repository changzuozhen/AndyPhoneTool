import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { Stack, useFocusEffect, useRouter, type Href } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Keyboard,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { DeviceHandoffModal } from '@/components/handoff/DeviceHandoffModal';
import { KeyboardDoneAccessory } from '@/components/KeyboardDoneAccessory';
import { DeckHudBlueprintPreview } from '@/components/photo-cull/DeckHudBlueprintPreview';
import { ResponsiveContainer } from '@/components/ResponsiveContainer';
import { ScreenHeader } from '@/components/ScreenHeader';
import { SectionHeader } from '@/components/SectionHeader';
import { AppIconSettingsCard } from '@/components/settings/AppIconSettingsCard';
import { PerfHudSettingsCard } from '@/components/settings/PerfHudSettingsCard';
import { InteractiveRow } from '@/components/ui';
import { AppLayout, AppTheme, DesignTokens } from '@/constants/theme';
import { getRuntimeBuildProvenance } from '@/lib/build-provenance/runtimeProvenance';
import type { HandoffApplySummary } from '@/lib/handoff/handoffRuntime';
import {
  requestOpenFloatingDebugDrawer,
  updateFloatingDebugPreferences,
  useFloatingDebugPreferences,
} from '@/lib/diagnostics/debugPreferences';
import {
  copyDiagnosticReportToClipboard,
  exportDiagnosticLogFile,
} from '@/lib/diagnostics/diagnosticExport';
import type { OverlayDisplayStyle, SpeedUnitMode } from '@/lib/net-speed/speedMetrics';
import {
  DEFAULT_OVERLAY_PREFS,
  loadOverlayPrefs,
  subscribeOverlayPrefs,
  updateOverlayPrefs,
} from '@/lib/netSpeedOverlay';
import {
  countEnabledPerfMonitors,
  type SensorSampleIntervalMs,
  type TelemetryPollingIntervalMs,
} from '@/lib/diagnostics/perfMonitorModel';
import {
  setAllPerfMonitorsEnabled,
  updatePerfMonitorPreferences,
  usePerfMonitorPreferences,
} from '@/lib/diagnostics/perfMonitorPrefs';
import {
  DECK_FILMSTRIP_LANDSCAPE_LABELS,
  DECK_FILMSTRIP_ORIENTATION_LABELS,
  DECK_HUD_CHROME_LABELS,
  DECK_LAYOUT_PRESET_LABELS,
  DEFAULT_DECK_DISPLAY_CONFIG,
  applyDeckLayoutPreset,
  countVisibleHudComponents,
  formatDeckDisplaySummary,
  patchDeckDisplayConfig,
  type DeckActionDockMode,
  type DeckDisplayConfig,
  type DeckFilmstripLandscapePolicy,
  type DeckFilmstripMode,
  type DeckFilmstripOrientation,
  type DeckHudChromeMode,
  type DeckImageFitMode,
  type DeckStageWidthMode,
  type DeckTopBarMode,
  type NamedDeckLayoutPresetId,
} from '@/lib/photo-cull/deckDisplayModel';
import {
  enforceImageCacheQuotaAsync,
  getCachedQuickImageCacheUsage,
  measureQuickImageCacheUsageAsync,
  type QuickImageCacheUsage,
} from '@/lib/photo-cull/imageCacheManager';
import type { CullGestureMode, CullSortOrder, SynologyPhotosSpace } from '@/lib/photo-cull/types';
import { useResponsiveLayout } from '@/lib/responsive/useResponsiveLayout';
import {
  STORAGE_QUOTA_PRESET_OPTIONS,
  buildMaskedNasStatusSummary,
  computeQuotaUsageTone,
  formatStorageQuotaMbLabel,
  parseCustomQuotaMbInput,
} from '@/lib/settings/settingsModel';
import {
  loadDeckDisplayConfig,
  loadGlobalPhotoCullUiPrefs,
  patchGlobalPhotoCullPrefs,
  resetGlobalPhotoCullGestureGuide,
  saveDeckDisplayConfig,
  subscribeDeckDisplayConfig,
  subscribeGlobalPhotoCullUiPrefs,
  type GlobalPhotoCullUiPrefs,
} from '@/lib/settings/settingsSync';
import { scheduleBackgroundCacheGc } from '@/lib/storage/cacheGcScheduler';
import {
  loadStorageCachePolicy,
  saveStorageCachePolicy,
  subscribeStorageCachePolicy,
} from '@/lib/storage/storageInspector';
import {
  DEFAULT_STORAGE_CACHE_POLICY,
  MAX_IMAGE_CACHE_MB,
  MIN_IMAGE_CACHE_MB,
  computeImageCacheByteBudgets,
  formatBytesHuman,
} from '@/lib/storage/storagePolicy';
import type { StorageCachePolicyPrefs } from '@/lib/storage/storageTypes';
import {
  clearAllPinnedCertFingerprints,
  inspectNasSharedCredentialStatus,
  logoutAllSynologySessions,
  subscribeNasAuthChanges,
  type NasSharedCredentialStatus,
} from '@/lib/synology/nasKeychain';
import {
  clearPinnedToolIds,
  clearRecentToolIds,
  loadToolHubPreferences,
  subscribeToolHubPreferences,
  type ToolHubPreferences,
} from '@/lib/tools/toolPreferences';
import type { OverlayConfig, OverlayIntervalMs } from 'net-speed-overlay';

type SettingsFilterKey =
  | 'all'
  | 'appearance'
  | 'storage'
  | 'nas'
  | 'photo_cull'
  | 'net_speed'
  | 'diagnostics'
  | 'hub';

type BannerState = {
  tone: 'success' | 'warn' | 'danger';
  message: string;
};

type WebConfirmState = {
  title: string;
  message: string;
  confirmLabel: string;
  destructive?: boolean;
  onConfirm: () => Promise<void>;
};

const CUSTOM_MB_ACCESSORY_ID = 'settings-custom-quota-mb-done';
const MONO_FONT = Platform.OS === 'ios' ? 'Menlo' : 'monospace';

const FILTER_PILLS: readonly { key: SettingsFilterKey; label: string; icon: keyof typeof Ionicons.glyphMap }[] = [
  { key: 'all', label: '全部', icon: 'apps-outline' },
  { key: 'appearance', label: '外观与图标', icon: 'color-palette-outline' },
  { key: 'storage', label: '存储限额', icon: 'file-tray-stacked-outline' },
  { key: 'nas', label: '群晖 NAS', icon: 'server-outline' },
  { key: 'photo_cull', label: '相册整理', icon: 'images-outline' },
  { key: 'net_speed', label: '网速浮窗', icon: 'speedometer-outline' },
  { key: 'diagnostics', label: '调试诊断', icon: 'bug-outline' },
  { key: 'hub', label: '工作台', icon: 'grid-outline' },
];

const GESTURE_MODE_OPTIONS: readonly { value: CullGestureMode; label: string; hint: string }[] = [
  { value: 'four_way', label: '四向快筛', hint: '右留左删上星下跳' },
  { value: 'phoom_up', label: 'Phoom 上滑删', hint: '上滑删除 · 左右切换' },
];

const SORT_ORDER_OPTIONS: readonly { value: CullSortOrder; label: string }[] = [
  { value: 'newest', label: '最新优先' },
  { value: 'oldest', label: '最早优先' },
];

const NAS_SPACE_OPTIONS: readonly { value: SynologyPhotosSpace; label: string }[] = [
  { value: 'shared', label: '共享空间' },
  { value: 'personal', label: '个人空间' },
];

const DECK_PRESET_OPTIONS: readonly NamedDeckLayoutPresetId[] = [
  'immersive',
  'balanced',
  'professional',
];

const DECK_HUD_CHROME_OPTIONS: readonly { value: DeckHudChromeMode; label: string }[] = [
  { value: 'floating', label: DECK_HUD_CHROME_LABELS.floating },
  { value: 'docked', label: DECK_HUD_CHROME_LABELS.docked },
];

const DECK_IMAGE_FIT_OPTIONS: readonly { value: DeckImageFitMode; label: string }[] = [
  { value: 'contain', label: '完整原图' },
  { value: 'cover', label: '铺满裁切' },
  { value: 'smart', label: '同向自动' },
];

const DECK_STAGE_WIDTH_OPTIONS: readonly { value: DeckStageWidthMode; label: string }[] = [
  { value: 'full', label: '贴边全宽' },
  { value: 'framed', label: '居中画框' },
];

const DECK_TOP_BAR_OPTIONS: readonly { value: DeckTopBarMode; label: string }[] = [
  { value: 'compact', label: '精简' },
  { value: 'full', label: '完整' },
];

const DECK_FILMSTRIP_OPTIONS: readonly { value: DeckFilmstripMode; label: string }[] = [
  { value: 'always', label: '始终' },
  { value: 'burst_only', label: '仅连拍' },
  { value: 'hidden', label: '隐藏' },
];

const DECK_FILMSTRIP_ORIENTATION_OPTIONS: readonly {
  value: DeckFilmstripOrientation;
  label: string;
}[] = [
  { value: 'auto', label: DECK_FILMSTRIP_ORIENTATION_LABELS.auto },
  { value: 'vertical', label: DECK_FILMSTRIP_ORIENTATION_LABELS.vertical },
  { value: 'horizontal', label: DECK_FILMSTRIP_ORIENTATION_LABELS.horizontal },
];

const DECK_FILMSTRIP_LANDSCAPE_OPTIONS: readonly {
  value: DeckFilmstripLandscapePolicy;
  label: string;
}[] = [
  { value: 'always_vertical', label: DECK_FILMSTRIP_LANDSCAPE_LABELS.always_vertical },
  { value: 'slack_auto', label: DECK_FILMSTRIP_LANDSCAPE_LABELS.slack_auto },
  { value: 'collapsed', label: DECK_FILMSTRIP_LANDSCAPE_LABELS.collapsed },
];

const DECK_ACTION_DOCK_OPTIONS: readonly { value: DeckActionDockMode; label: string }[] = [
  { value: 'full', label: '完整图文' },
  { value: 'icons_only', label: '紧凑图标' },
  { value: 'hidden', label: '纯手势' },
];

const OVERLAY_STYLE_OPTIONS: readonly { value: OverlayDisplayStyle; label: string }[] = [
  { value: 'sparkline', label: '波形灵动窗' },
  { value: 'compact', label: '紧凑双项' },
  { value: 'minimal', label: '极简微标' },
];

const OVERLAY_UNIT_OPTIONS: readonly { value: SpeedUnitMode; label: string }[] = [
  { value: 'byte', label: 'MB/s' },
  { value: 'bit', label: 'Mbps' },
];

const OVERLAY_INTERVAL_OPTIONS: readonly OverlayIntervalMs[] = [500, 1000, 2000];

const DEBUG_EDGE_OPTIONS: readonly { value: 'left' | 'right'; label: string }[] = [
  { value: 'left', label: '左侧' },
  { value: 'right', label: '右侧' },
];

const TELEMETRY_POLLING_INTERVAL_OPTIONS: readonly TelemetryPollingIntervalMs[] = [5000, 10000];
const SENSOR_INTERVAL_OPTIONS: readonly SensorSampleIntervalMs[] = [300, 100];

function formatShortTime(raw: string | undefined | null): string {
  if (!raw) return '—';
  const trimmed = raw.trim();
  if (!trimmed) return '—';
  const parsed = Date.parse(trimmed);
  if (!Number.isFinite(parsed)) return trimmed.slice(0, 16);
  const d = new Date(parsed);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${mi}`;
}

export default function GlobalSettingsScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const layout = useResponsiveLayout();
  const debugPrefs = useFloatingDebugPreferences();
  const perfPrefs = usePerfMonitorPreferences();
  const enabledPerfCount = countEnabledPerfMonitors(perfPrefs);
  const buildProvenance = useMemo(() => getRuntimeBuildProvenance(), []);

  const [activeFilter, setActiveFilter] = useState<SettingsFilterKey>('all');
  const [banner, setBanner] = useState<BannerState | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [webConfirm, setWebConfirm] = useState<WebConfirmState | null>(null);
  const [handoffModalState, setHandoffModalState] = useState<{
    visible: boolean;
    mode: 'send' | 'receive';
  }>({ visible: false, mode: 'send' });

  // Section 1: Storage & image cache quota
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

  // Section 2: NAS shared credentials
  const [nasStatus, setNasStatus] = useState<NasSharedCredentialStatus | null>(null);
  const [clearDeviceTrustOnLogout, setClearDeviceTrustOnLogout] = useState(false);

  // Section 3: Photo cull prefs
  const [photoCullUi, setPhotoCullUi] = useState<GlobalPhotoCullUiPrefs>({
    prefs: {
      gestureMode: 'four_way',
      sortOrder: 'newest',
      nasSpace: 'shared',
      autoSyncNasRatings: true,
    },
    pinnedExifHud: false,
    faceGuideSeen: false,
  });
  const [deckDisplay, setDeckDisplay] = useState<DeckDisplayConfig>(
    DEFAULT_DECK_DISPLAY_CONFIG,
  );
  const deckDisplayRef = useRef<DeckDisplayConfig>(DEFAULT_DECK_DISPLAY_CONFIG);
  const [deckDisplayExpanded, setDeckDisplayExpanded] = useState(false);

  // Section 4: Net speed overlay prefs
  const [overlayPrefs, setOverlayPrefs] = useState<OverlayConfig>(DEFAULT_OVERLAY_PREFS);

  // Section 6: Tool hub prefs
  const [toolHubPrefs, setToolHubPrefs] = useState<ToolHubPreferences>({
    pinnedIds: [],
    recentIds: [],
  });

  const bannerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isMountedRef = useRef(true);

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
    }, 3600);
  }, []);

  const haptic = useCallback((kind: 'selection' | 'success' | 'warn') => {
    if (Platform.OS === 'web') return;
    if (kind === 'selection') {
      void Haptics.selectionAsync().catch(() => {});
    } else if (kind === 'success') {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    } else {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
    }
  }, []);

  const refreshNasStatus = useCallback(async () => {
    try {
      const next = await inspectNasSharedCredentialStatus();
      if (isMountedRef.current) setNasStatus(next);
    } catch {
      // 忽略单次状态读取异常
    }
  }, []);

  const refreshCacheUsage = useCallback(async (options?: { force?: boolean }) => {
    const next = await measureQuickImageCacheUsageAsync({
      force: options?.force,
      maxAgeMs: 10_000,
    });
    if (isMountedRef.current) setCacheUsage(next);
    return next;
  }, []);

  const applyDeckDisplayState = useCallback((next: DeckDisplayConfig) => {
    deckDisplayRef.current = next;
    setDeckDisplay(next);
  }, []);

  const refreshAll = useCallback(async () => {
    const [policy, nas, cullUi, nextDeckDisplay, overlay, hub, usage] = await Promise.all([
      loadStorageCachePolicy().catch(() => null),
      inspectNasSharedCredentialStatus().catch(() => null),
      loadGlobalPhotoCullUiPrefs().catch(() => null),
      loadDeckDisplayConfig().catch(() => null),
      loadOverlayPrefs().catch(() => null),
      loadToolHubPreferences().catch(() => null),
      measureQuickImageCacheUsageAsync({ maxAgeMs: 10_000 }).catch(() => null),
    ]);
    if (!isMountedRef.current) return;
    if (policy) {
      setStoragePolicy(policy);
      setCustomMbInput(String(policy.maxImageCacheMb));
    }
    if (nas) setNasStatus(nas);
    if (cullUi) setPhotoCullUi(cullUi);
    if (nextDeckDisplay) applyDeckDisplayState(nextDeckDisplay);
    if (overlay) setOverlayPrefs(overlay);
    if (hub) setToolHubPrefs(hub);
    if (usage) setCacheUsage(usage);
  }, [applyDeckDisplayState]);

  // 订阅跨页面同源变更
  useEffect(() => {
    const unsubPolicy = subscribeStorageCachePolicy((next) => {
      if (!isMountedRef.current) return;
      setStoragePolicy(next);
      setCustomMbInput(String(next.maxImageCacheMb));
    });
    const unsubNas = subscribeNasAuthChanges(() => {
      void refreshNasStatus();
    });
    const unsubCull = subscribeGlobalPhotoCullUiPrefs((next) => {
      if (isMountedRef.current) setPhotoCullUi(next);
    });
    const unsubDeckDisplay = subscribeDeckDisplayConfig((next) => {
      if (isMountedRef.current) applyDeckDisplayState(next);
    });
    const unsubOverlay = subscribeOverlayPrefs((next) => {
      if (isMountedRef.current) setOverlayPrefs(next);
    });
    const unsubHub = subscribeToolHubPreferences((next) => {
      if (isMountedRef.current) setToolHubPrefs(next);
    });

    return () => {
      unsubPolicy();
      unsubNas();
      unsubCull();
      unsubDeckDisplay();
      unsubOverlay();
      unsubHub();
    };
  }, [applyDeckDisplayState, refreshNasStatus]);

  useFocusEffect(
    useCallback(() => {
      void refreshAll();
    }, [refreshAll]),
  );

  const confirmAction = useCallback(
    (options: WebConfirmState) => {
      if (Platform.OS === 'web') {
        setWebConfirm(options);
        return;
      }
      Alert.alert(options.title, options.message, [
        { text: '取消', style: 'cancel' },
        {
          text: options.confirmLabel,
          style: options.destructive ? 'destructive' : 'default',
          onPress: () => {
            void options.onConfirm();
          },
        },
      ]);
    },
    [],
  );

  // ---- Section 1 handlers ----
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

        // 非阻塞调度后台 GC，立即确认保存结果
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
    [cacheUsage.totalBytes, cacheUsage.totalFiles, haptic, showBanner],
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
    void applyQuotaMb(parsed.mb, clampedNote);
  }, [applyQuotaMb, customMbInput, haptic]);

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
    [haptic, showBanner],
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
  }, [haptic, showBanner, storagePolicy.maxImageCacheMb]);

  // ---- Section 2 handlers ----
  const nasSummary = useMemo(() => {
    if (!nasStatus) return null;
    return buildMaskedNasStatusSummary({
      connectionMode: nasStatus.config.connectionMode,
      scheme: nasStatus.config.scheme,
      hasHost: Boolean(nasStatus.config.host?.trim()),
      hasQuickConnectId: Boolean(nasStatus.config.quickConnectId?.trim()),
      account: nasStatus.config.account,
      resolvedRoute: nasStatus.config.resolvedRoute,
      hasSavedPassword: nasStatus.hasSavedPassword,
      fotoLoggedIn: nasStatus.fotoLoggedIn,
      downloadStationLoggedIn: nasStatus.downloadStationLoggedIn,
      deviceTrusted: nasStatus.deviceTrusted,
      pinnedCertCount: nasStatus.pinnedCertCount,
    });
  }, [nasStatus]);

  const handleRequestLogoutAllNas = useCallback(() => {
    const clearTrust = clearDeviceTrustOnLogout;
    confirmAction({
      title: '退出全部 NAS 会话？',
      message: clearTrust
        ? '将注销 Photos 与 DownloadStation 登录态、清空图片缓存，并清除本机 2FA 免验信任记录。服务器地址与已保存账号密码将保留。'
        : '将注销 Photos 与 DownloadStation 登录态并清空图片缓存。服务器地址、已保存密码与本机 2FA 免验记录将保留。',
      confirmLabel: '确认退出',
      destructive: true,
      onConfirm: async () => {
        setBusyKey('nas-logout');
        try {
          const result = await logoutAllSynologySessions({
            clearDeviceTrust: clearTrust,
            clearImageCache: true,
          });
          await refreshNasStatus();
          await refreshCacheUsage({ force: true });
          haptic('success');
          const remoteParts = [
            result.fotoRemoteLoggedOut ? 'Photos 已远端注销' : 'Photos 本地已清除',
            result.dsRemoteLoggedOut ? 'DS 已远端注销' : 'DS 本地已清除',
          ];
          showBanner('success', `已退出全部 NAS 会话（${remoteParts.join(' · ')}）`);
        } catch {
          showBanner('danger', '退出 NAS 会话失败，请稍后重试');
        } finally {
          if (isMountedRef.current) setBusyKey(null);
        }
      },
    });
  }, [clearDeviceTrustOnLogout, confirmAction, haptic, refreshCacheUsage, refreshNasStatus, showBanner]);

  const handleClearPinnedCerts = useCallback(() => {
    confirmAction({
      title: '清除已固定的 HTTPS 证书指纹？',
      message: '清除后下次连接自签名 HTTPS NAS 时需要重新确认并信任证书指纹。',
      confirmLabel: '确认清除',
      destructive: true,
      onConfirm: async () => {
        setBusyKey('nas-certs');
        try {
          const count = await clearAllPinnedCertFingerprints();
          await refreshNasStatus();
          haptic('success');
          showBanner('success', `已清除 ${count} 条 HTTPS 证书指纹`);
        } catch {
          showBanner('danger', '清除证书指纹失败');
        } finally {
          if (isMountedRef.current) setBusyKey(null);
        }
      },
    });
  }, [confirmAction, haptic, refreshNasStatus, showBanner]);

  // ---- Section 3 handlers ----
  const handlePatchPhotoCull = useCallback(
    async (
      patch: Partial<{
        gestureMode: CullGestureMode;
        sortOrder: CullSortOrder;
        nasSpace: SynologyPhotosSpace;
        autoSyncNasRatings: boolean;
      }>,
      feedback: string,
    ) => {
      haptic('selection');
      setPhotoCullUi((prev) => ({
        ...prev,
        prefs: { ...prev.prefs, ...patch },
      }));
      try {
        const nextPrefs = await patchGlobalPhotoCullPrefs(patch);
        if (isMountedRef.current) {
          setPhotoCullUi((prev) => ({ ...prev, prefs: nextPrefs }));
        }
        showBanner('success', feedback);
      } catch {
        showBanner('danger', '保存相册整理偏好失败');
      }
    },
    [haptic, showBanner],
  );

  const handleSelectDeckPreset = useCallback(
    async (presetId: NamedDeckLayoutPresetId) => {
      haptic('selection');
      const next = applyDeckLayoutPreset(presetId, deckDisplayRef.current);
      applyDeckDisplayState(next);
      setPhotoCullUi((prev) => ({ ...prev, pinnedExifHud: next.showExifHud }));
      try {
        const saved = await saveDeckDisplayConfig(next);
        if (isMountedRef.current) {
          applyDeckDisplayState(saved);
          setPhotoCullUi((prev) => ({ ...prev, pinnedExifHud: saved.showExifHud }));
        }
        showBanner('success', `审片显示预设已切换为「${DECK_LAYOUT_PRESET_LABELS[presetId]}」`);
      } catch {
        showBanner('danger', '保存审片显示与布局失败');
      }
    },
    [applyDeckDisplayState, haptic, showBanner],
  );

  const handlePatchDeckDisplay = useCallback(
    async (patch: Partial<DeckDisplayConfig>, feedback?: string) => {
      haptic('selection');
      const next = patchDeckDisplayConfig(deckDisplayRef.current, patch);
      applyDeckDisplayState(next);
      if (patch.showExifHud !== undefined) {
        setPhotoCullUi((prev) => ({ ...prev, pinnedExifHud: next.showExifHud }));
      }
      try {
        const saved = await saveDeckDisplayConfig(next);
        if (isMountedRef.current) {
          applyDeckDisplayState(saved);
          setPhotoCullUi((prev) => ({ ...prev, pinnedExifHud: saved.showExifHud }));
        }
        if (feedback) showBanner('success', feedback);
      } catch {
        showBanner('danger', '保存审片显示与布局失败');
      }
    },
    [applyDeckDisplayState, haptic, showBanner],
  );

  const handleTogglePinnedExif = useCallback(
    async (value: boolean) => {
      await handlePatchDeckDisplay(
        { showExifHud: value },
        value ? '已开启常驻顶部 EXIF 参数条' : '已关闭常驻顶部 EXIF 参数条',
      );
    },
    [handlePatchDeckDisplay],
  );

  const handleResetGestureGuide = useCallback(async () => {
    haptic('selection');
    await resetGlobalPhotoCullGestureGuide();
    if (isMountedRef.current) {
      setPhotoCullUi((prev) => ({ ...prev, faceGuideSeen: false }));
    }
    showBanner('success', '已重置手势与验脸引导，下次进入相册整理时将重新展示');
  }, [haptic, showBanner]);

  // ---- Section 4 handlers ----
  const handleUpdateOverlay = useCallback(
    async (patch: Partial<OverlayConfig>, feedback?: string) => {
      haptic('selection');
      setOverlayPrefs((prev) => ({ ...prev, ...patch }));
      try {
        const next = await updateOverlayPrefs(patch);
        if (isMountedRef.current) setOverlayPrefs(next);
        if (feedback) showBanner('success', feedback);
      } catch {
        showBanner('danger', '更新网速悬浮窗偏好失败');
      }
    },
    [haptic, showBanner],
  );

  // ---- Section 5 handlers ----
  const handleOpenDebugDrawer = useCallback(async () => {
    haptic('selection');
    if (!debugPrefs.enabled) {
      await updateFloatingDebugPreferences({ enabled: true });
    }
    requestOpenFloatingDebugDrawer();
  }, [debugPrefs.enabled, haptic]);

  const handleCopyDiagReport = useCallback(async () => {
    setBusyKey('diag-copy');
    haptic('selection');
    try {
      const res = await copyDiagnosticReportToClipboard();
      haptic('success');
      showBanner(
        'success',
        `已复制脱敏诊断报告（共 ${res.entryCount} 条记录，告警/错误 ${res.errorCount} 条）`,
      );
    } catch {
      showBanner('danger', '复制诊断报告失败');
    } finally {
      if (isMountedRef.current) setBusyKey(null);
    }
  }, [haptic, showBanner]);

  const handleExportDiagLog = useCallback(async () => {
    setBusyKey('diag-export');
    haptic('selection');
    try {
      const res = await exportDiagnosticLogFile();
      haptic('success');
      showBanner(
        'success',
        res.shared
          ? `已导出日志 ${res.fileName}（${res.entryCount} 条）`
          : `已复制日志内容到剪贴板（${res.entryCount} 条）`,
      );
    } catch {
      showBanner('danger', '导出运行日志失败');
    } finally {
      if (isMountedRef.current) setBusyKey(null);
    }
  }, [haptic, showBanner]);

  // ---- Section 6 handlers ----
  const handleClearRecentTools = useCallback(async () => {
    haptic('selection');
    const next = await clearRecentToolIds();
    if (isMountedRef.current) setToolHubPrefs(next);
    showBanner('success', '已清空首页最近使用记录');
  }, [haptic, showBanner]);

  const handleClearPinnedTools = useCallback(async () => {
    haptic('selection');
    const next = await clearPinnedToolIds();
    if (isMountedRef.current) setToolHubPrefs(next);
    showBanner('success', '已重置首页全部置顶工具');
  }, [haptic, showBanner]);

  const showSection = (key: Exclude<SettingsFilterKey, 'all'>) =>
    activeFilter === 'all' || activeFilter === key;

  const isBusy = busyKey !== null;

  return (
    <View style={styles.root}>
      <Stack.Screen options={{ headerShown: false }} />
      <ScreenHeader
        title="全局设置中心"
        onBack={() => (router.canGoBack() ? router.back() : router.replace('/'))}
        maxWidth={960}
        rightSlot={
          <Pressable
            style={({ pressed }) => [styles.headerIconBtn, pressed && styles.pressed]}
            onPress={() => {
              haptic('selection');
              void refreshAll();
            }}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="刷新设置状态"
          >
            <Ionicons name="refresh-outline" size={18} color={AppTheme.textPrimary} />
          </Pressable>
        }
      />

      {/* 顶部横向分类筛选胶囊 */}
      <View style={styles.filterBarWrap}>
        <ResponsiveContainer maxWidth={960}>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.filterBarContent}
          >
            {FILTER_PILLS.map((pill) => {
              const active = activeFilter === pill.key;
              return (
                <Pressable
                  key={pill.key}
                  style={({ pressed }) => [
                    styles.filterPill,
                    active && styles.filterPillActive,
                    pressed && styles.pressed,
                  ]}
                  hitSlop={{ top: 6, bottom: 6, left: 2, right: 2 }}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  onPress={() => {
                    haptic('selection');
                    setActiveFilter(pill.key);
                  }}
                >
                  <Ionicons
                    name={pill.icon}
                    size={13}
                    color={active ? AppTheme.accent : AppTheme.textSecondary}
                  />
                  <Text style={[styles.filterPillText, active && styles.filterPillTextActive]}>
                    {pill.label}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
        </ResponsiveContainer>
      </View>

      {/* 顶部操作反馈横幅 */}
      {banner ? (
        <ResponsiveContainer maxWidth={960} style={styles.bannerWrap}>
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

      <ScrollView
        contentContainerStyle={[
          styles.scrollContent,
          { paddingBottom: Math.max(insets.bottom, 16) + 32 },
        ]}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <ResponsiveContainer maxWidth={960} style={styles.body}>
          {/* 快捷入口：跨设备扫码同步 */}
          {activeFilter === 'all' || activeFilter === 'nas' || activeFilter === 'hub' ? (
            <View style={styles.handoffCard}>
              <View style={styles.handoffHead}>
                <View style={styles.handoffIconWrap}>
                  <Ionicons name="qr-code-outline" size={20} color={AppTheme.accent} />
                </View>
                <View style={styles.handoffTextCol}>
                  <Text style={styles.handoffTitle}>跨设备扫码同步</Text>
                  <Text style={styles.handoffSubtitle}>
                    局域网免密直传 / 离线口令单码 · 同步 NAS 配置、审片预设、书签与偏好（不共享 _sid）
                  </Text>
                </View>
              </View>
              <View style={[styles.handoffBtnRow, layout.isCompact && styles.dualBtnColumn]}>
                <Pressable
                  style={({ pressed }) => [
                    styles.handoffPrimaryBtn,
                    !layout.isCompact && styles.flexBtn,
                    pressed && styles.pressed,
                  ]}
                  onPress={() => {
                    haptic('selection');
                    setHandoffModalState({ visible: true, mode: 'send' });
                  }}
                >
                  <Ionicons name="share-outline" size={16} color="#090D14" />
                  <Text style={styles.handoffPrimaryBtnText}>分享配置到新设备</Text>
                </Pressable>
                <Pressable
                  style={({ pressed }) => [
                    styles.handoffSecondaryBtn,
                    !layout.isCompact && styles.flexBtn,
                    pressed && styles.pressed,
                  ]}
                  onPress={() => {
                    haptic('selection');
                    setHandoffModalState({ visible: true, mode: 'receive' });
                  }}
                >
                  <Ionicons name="scan-outline" size={16} color={AppTheme.accent} />
                  <Text style={styles.handoffSecondaryBtnText}>扫码接收配置</Text>
                </Pressable>
              </View>
            </View>
          ) : null}

          {/* Section 0: 外观、图标与开机图 */}
          {showSection('appearance') ? (
            <View style={styles.section}>
              <SectionHeader title="外观、图标与开机图" />
              <AppIconSettingsCard
                buildProvenance={buildProvenance}
                onFeedback={showBanner}
              />
              <InteractiveRow
                title="Design Tokens 与组件规范预览"
                subtitle="查看调色板、可交互 vs 只读视觉规范及组件实时沙盒"
                icon="color-palette-outline"
                trailing="chevron"
                onPress={() => router.push('/tools/design-system' as Href)}
              />
            </View>
          ) : null}

          {/* Section 1: 置顶 · 存储空间与图片缓存限额 */}
          {showSection('storage') ? (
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
                {/* 占用概览与进度条 */}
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

                {/* 五档预设胶囊 */}
                <View style={styles.subBlock}>
                  <Text style={styles.subLabel}>快捷容量档位（调低后超额部分将在后台自动回收，不阻塞操作）</Text>
                  <View style={styles.presetGrid}>
                    {STORAGE_QUOTA_PRESET_OPTIONS.map((option) => {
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
                          onPress={() => void applyQuotaMb(option.mb)}
                        >
                          <View style={styles.presetTopRow}>
                            <Text
                              style={[
                                styles.presetValue,
                                active && styles.presetValueActive,
                              ]}
                            >
                              {option.label}
                            </Text>
                            {option.recommended ? (
                              <View style={styles.recommendDot} />
                            ) : null}
                          </View>
                          <Text
                            style={[
                              styles.presetTag,
                              active && styles.presetTagActive,
                            ]}
                          >
                            {option.tag}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>

                {/* 自定义输入 */}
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
                  {customMbError ? (
                    <Text style={styles.inlineError}>{customMbError}</Text>
                  ) : null}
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
                    onPress={() => router.push('/tools/storage-center' as Href)}
                  >
                    <Ionicons
                      name="analytics-outline"
                      size={16}
                      color={AppTheme.textPrimary}
                    />
                    <Text style={styles.secondaryBtnText}>本地存储与缓存治理中心</Text>
                    <Ionicons
                      name="chevron-forward"
                      size={15}
                      color={AppTheme.textSecondary}
                    />
                  </Pressable>
                </View>
              </View>
            </View>
          ) : null}

          {/* Section 2: 群晖 NAS 共享账号与安全凭据 */}
          {showSection('nas') ? (
            <View style={styles.section}>
              <SectionHeader title="群晖 NAS 共享账号与安全凭据" />
              <View style={styles.card}>
                {nasSummary ? (
                  <>
                    <View style={styles.nasHeaderRow}>
                      <View style={styles.nasIdentity}>
                        <Text style={styles.nasAccountText}>
                          {nasSummary.maskedAccount}
                        </Text>
                        <Text style={styles.nasModeText}>{nasSummary.modeLabel}</Text>
                      </View>
                      <View
                        style={[
                          styles.statusBadge,
                          {
                            backgroundColor:
                              nasSummary.activeSessionCount > 0
                                ? 'rgba(74,222,128,0.14)'
                                : 'rgba(156,163,175,0.14)',
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.statusBadgeText,
                            {
                              color:
                                nasSummary.activeSessionCount > 0
                                  ? AppTheme.success
                                  : AppTheme.textSecondary,
                            },
                          ]}
                        >
                          {nasSummary.activeSessionCount > 0
                            ? `${nasSummary.activeSessionCount} 个活跃会话`
                            : nasSummary.configured
                              ? '未登录'
                              : '未配置'}
                        </Text>
                      </View>
                    </View>

                    <View style={styles.badgeGrid}>
                      <StatusPill
                        icon="images-outline"
                        label="Photos"
                        value={nasSummary.fotoStatusLabel}
                        active={Boolean(nasStatus?.fotoLoggedIn)}
                      />
                      <StatusPill
                        icon="download-outline"
                        label="DownloadStation"
                        value={nasSummary.downloadStationStatusLabel}
                        active={Boolean(nasStatus?.downloadStationLoggedIn)}
                      />
                      <StatusPill
                        icon="shield-checkmark-outline"
                        label="2FA 免验"
                        value={nasSummary.deviceTrustLabel}
                        active={Boolean(nasStatus?.deviceTrusted)}
                      />
                      <StatusPill
                        icon="lock-closed-outline"
                        label="HTTPS 证书"
                        value={nasSummary.certStatusLabel}
                        active={Boolean(nasStatus && nasStatus.pinnedCertCount > 0)}
                      />
                    </View>
                  </>
                ) : (
                  <View style={styles.loadingInline}>
                    <ActivityIndicator size="small" color={AppTheme.accent} />
                    <Text style={styles.metaCaption}>正在读取脱敏凭据状态…</Text>
                  </View>
                )}

                <View style={styles.divider} />

                <SwitchRow
                  title="退出时同时清除本机 2FA 免验"
                  subtitle="开启后下次登录将需要重新输入 6 位动态码"
                  value={clearDeviceTrustOnLogout}
                  onValueChange={(v) => {
                    haptic('selection');
                    setClearDeviceTrustOnLogout(v);
                  }}
                />

                <View style={[styles.dualBtnRow, layout.isCompact && styles.dualBtnColumn]}>
                  <Pressable
                    style={({ pressed }) => [
                      styles.dangerBtn,
                      !layout.isCompact && styles.flexBtn,
                      pressed && styles.pressed,
                      isBusy && styles.disabledOpacity,
                    ]}
                    disabled={isBusy}
                    onPress={handleRequestLogoutAllNas}
                  >
                    {busyKey === 'nas-logout' ? (
                      <ActivityIndicator size="small" color={AppTheme.danger} />
                    ) : (
                      <Ionicons name="log-out-outline" size={16} color={AppTheme.danger} />
                    )}
                    <Text style={styles.dangerBtnText}>退出全部 NAS 会话</Text>
                  </Pressable>

                  {nasStatus && nasStatus.pinnedCertCount > 0 ? (
                    <Pressable
                      style={({ pressed }) => [
                        styles.warnOutlineBtn,
                        !layout.isCompact && styles.flexBtn,
                        pressed && styles.pressed,
                        isBusy && styles.disabledOpacity,
                      ]}
                      disabled={isBusy}
                      onPress={handleClearPinnedCerts}
                    >
                      {busyKey === 'nas-certs' ? (
                        <ActivityIndicator size="small" color={AppTheme.accentWarm} />
                      ) : (
                        <Ionicons
                          name="key-outline"
                          size={16}
                          color={AppTheme.accentWarm}
                        />
                      )}
                      <Text style={styles.warnOutlineBtnText}>
                        清除已固定 HTTPS 证书指纹（{nasStatus.pinnedCertCount}）
                      </Text>
                    </Pressable>
                  ) : null}
                </View>

                <View style={styles.shortcutRow}>
                  <ShortcutChip
                    icon="images-outline"
                    label="前往相册整理"
                    onPress={() => router.push('/tools/photo-cull')}
                  />
                  <ShortcutChip
                    icon="download-outline"
                    label="前往 NAS 下载"
                    onPress={() => router.push('/tools/nas-download')}
                  />
                </View>
              </View>
            </View>
          ) : null}

          {/* Section 3: 相册滑卡整理默认偏好 */}
          {showSection('photo_cull') ? (
            <View style={styles.section}>
              <SectionHeader title="相册滑卡整理默认偏好" />
              <View style={styles.card}>
                <View style={styles.optionGroup}>
                  <Text style={styles.subLabel}>滑动手势模式</Text>
                  <View style={styles.pillRow}>
                    {GESTURE_MODE_OPTIONS.map((item) => {
                      const active = photoCullUi.prefs.gestureMode === item.value;
                      return (
                        <Pressable
                          key={item.value}
                          style={({ pressed }) => [
                            styles.wideOptionPill,
                            active && styles.optionPillActive,
                            pressed && styles.pressed,
                          ]}
                          onPress={() =>
                            void handlePatchPhotoCull(
                              { gestureMode: item.value },
                              `手势模式已切换为「${item.label}」`,
                            )
                          }
                        >
                          <Text
                            style={[
                              styles.optionPillText,
                              active && styles.optionPillTextActive,
                            ]}
                          >
                            {item.label}
                          </Text>
                          <Text style={styles.optionPillHint}>{item.hint}</Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>

                <View style={[styles.twoColOptions, layout.isCompact && styles.twoColStack]}>
                  <View style={[styles.optionGroup, !layout.isCompact && styles.flexBtn]}>
                    <Text style={styles.subLabel}>默认排序</Text>
                    <View style={styles.pillRow}>
                      {SORT_ORDER_OPTIONS.map((item) => {
                        const active = photoCullUi.prefs.sortOrder === item.value;
                        return (
                          <Pressable
                            key={item.value}
                            style={({ pressed }) => [
                              styles.compactOptionPill,
                              active && styles.optionPillActive,
                              pressed && styles.pressed,
                            ]}
                            onPress={() =>
                              void handlePatchPhotoCull(
                                { sortOrder: item.value },
                                `默认排序已切换为「${item.label}」`,
                              )
                            }
                          >
                            <Text
                              style={[
                                styles.optionPillText,
                                active && styles.optionPillTextActive,
                              ]}
                            >
                              {item.label}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>
                  </View>

                  <View style={[styles.optionGroup, !layout.isCompact && styles.flexBtn]}>
                    <Text style={styles.subLabel}>默认 NAS 空间</Text>
                    <View style={styles.pillRow}>
                      {NAS_SPACE_OPTIONS.map((item) => {
                        const active = (photoCullUi.prefs.nasSpace ?? 'shared') === item.value;
                        return (
                          <Pressable
                            key={item.value}
                            style={({ pressed }) => [
                              styles.compactOptionPill,
                              active && styles.optionPillActive,
                              pressed && styles.pressed,
                            ]}
                            onPress={() =>
                              void handlePatchPhotoCull(
                                { nasSpace: item.value },
                                `默认 NAS 空间已切换为「${item.label}」`,
                              )
                            }
                          >
                            <Text
                              style={[
                                styles.optionPillText,
                                active && styles.optionPillTextActive,
                              ]}
                            >
                              {item.label}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>
                  </View>
                </View>

                <View style={styles.divider} />

                {/* 可折叠二级设置：审片显示与布局 */}
                <View style={styles.deckSubCard}>
                  <View style={styles.deckSubHeader}>
                    <View style={styles.deckSubTitleCol}>
                      <View style={styles.deckSubTitleRow}>
                        <Text style={styles.deckSubTitle}>审片显示与布局</Text>
                        {deckDisplay.presetId === 'custom' ? (
                          <View style={styles.deckCustomBadge}>
                            <Text style={styles.deckCustomBadgeText}>自定义</Text>
                          </View>
                        ) : null}
                      </View>
                      <Text style={styles.deckSubSummary} numberOfLines={1}>
                        {(() => {
                          const { visible, total } = countVisibleHudComponents(deckDisplay);
                          return `${formatDeckDisplaySummary(deckDisplay)} · 已显 ${visible}/${total} 项`;
                        })()}
                      </Text>
                    </View>
                    <Pressable
                      style={({ pressed }) => [styles.deckExpandBtn, pressed && styles.pressed]}
                      hitSlop={8}
                      onPress={() => {
                        haptic('selection');
                        setDeckDisplayExpanded((prev) => !prev);
                      }}
                      accessibilityRole="button"
                      accessibilityState={{ expanded: deckDisplayExpanded }}
                    >
                      <Text style={styles.deckExpandBtnText}>
                        {deckDisplayExpanded ? '收起细项' : '展开细项'}
                      </Text>
                      <Ionicons
                        name={deckDisplayExpanded ? 'chevron-up' : 'chevron-down'}
                        size={14}
                        color={AppTheme.accent}
                      />
                    </Pressable>
                  </View>

                  <View style={styles.pillRow}>
                    {DECK_PRESET_OPTIONS.map((presetId) => {
                      const active = deckDisplay.presetId === presetId;
                      return (
                        <Pressable
                          key={presetId}
                          style={({ pressed }) => [
                            styles.compactOptionPill,
                            active && styles.optionPillActive,
                            pressed && styles.pressed,
                          ]}
                          onPress={() => void handleSelectDeckPreset(presetId)}
                          accessibilityRole="button"
                          accessibilityState={{ selected: active }}
                        >
                          <Text
                            style={[
                              styles.optionPillText,
                              active && styles.optionPillTextActive,
                            ]}
                            numberOfLines={1}
                          >
                            {DECK_LAYOUT_PRESET_LABELS[presetId]}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>

                  <DeckHudBlueprintPreview
                    config={deckDisplay}
                    onPatchConfig={(patch) => void handlePatchDeckDisplay(patch)}
                    compact
                  />

                  {deckDisplayExpanded ? (
                    <View style={styles.deckExpandedBody}>
                      <View style={styles.divider} />

                      {/* 分组 1：画布与形态 */}
                      <View style={styles.deckGroupBlock}>
                        <Text style={styles.deckGroupHeader}>画布与形态</Text>

                        <View style={styles.optionGroup}>
                          <Text style={styles.subLabel}>界面形态</Text>
                          <View style={styles.pillRow}>
                            {DECK_HUD_CHROME_OPTIONS.map((item) => {
                              const active = deckDisplay.hudChromeMode === item.value;
                              return (
                                <Pressable
                                  key={item.value}
                                  style={({ pressed }) => [
                                    styles.compactOptionPill,
                                    active && styles.optionPillActive,
                                    pressed && styles.pressed,
                                  ]}
                                  onPress={() =>
                                    void handlePatchDeckDisplay({ hudChromeMode: item.value })
                                  }
                                  accessibilityRole="button"
                                  accessibilityState={{ selected: active }}
                                >
                                  <Text
                                    style={[
                                      styles.optionPillText,
                                      active && styles.optionPillTextActive,
                                    ]}
                                    numberOfLines={1}
                                  >
                                    {item.label}
                                  </Text>
                                </Pressable>
                              );
                            })}
                          </View>
                          <Text style={styles.metaCaption}>
                            自适应悬浮启用全屏几何预算与原生 Liquid Glass；传统分栏保持独立上下留边布局。
                          </Text>
                        </View>

                        <View style={styles.optionGroup}>
                          <Text style={styles.subLabel}>图片填充</Text>
                          <View style={styles.pillRow}>
                            {DECK_IMAGE_FIT_OPTIONS.map((item) => {
                              const active = deckDisplay.imageFit === item.value;
                              return (
                                <Pressable
                                  key={item.value}
                                  style={({ pressed }) => [
                                    styles.compactOptionPill,
                                    active && styles.optionPillActive,
                                    pressed && styles.pressed,
                                  ]}
                                  onPress={() =>
                                    void handlePatchDeckDisplay({ imageFit: item.value })
                                  }
                                  accessibilityRole="button"
                                  accessibilityState={{ selected: active }}
                                >
                                  <Text
                                    style={[
                                      styles.optionPillText,
                                      active && styles.optionPillTextActive,
                                    ]}
                                    numberOfLines={1}
                                  >
                                    {item.label}
                                  </Text>
                                </Pressable>
                              );
                            })}
                          </View>
                          {deckDisplay.imageFit === 'cover' ? (
                            <Text style={styles.metaCaption}>
                              边缘可能裁切；追脸验焦时自动回退完整原图。
                            </Text>
                          ) : deckDisplay.imageFit === 'smart' ? (
                            <Text style={styles.metaCaption}>
                              同向且裁切损失 ≤18% 时自动铺满，其余场景保留完整原图。
                            </Text>
                          ) : null}
                        </View>

                        <View style={styles.optionGroup}>
                          <Text style={styles.subLabel}>画布宽度</Text>
                          <View style={styles.pillRow}>
                            {DECK_STAGE_WIDTH_OPTIONS.map((item) => {
                              const active = deckDisplay.stageWidthMode === item.value;
                              return (
                                <Pressable
                                  key={item.value}
                                  style={({ pressed }) => [
                                    styles.compactOptionPill,
                                    active && styles.optionPillActive,
                                    pressed && styles.pressed,
                                  ]}
                                  onPress={() =>
                                    void handlePatchDeckDisplay({ stageWidthMode: item.value })
                                  }
                                  accessibilityRole="button"
                                  accessibilityState={{ selected: active }}
                                >
                                  <Text
                                    style={[
                                      styles.optionPillText,
                                      active && styles.optionPillTextActive,
                                    ]}
                                    numberOfLines={1}
                                  >
                                    {item.label}
                                  </Text>
                                </Pressable>
                              );
                            })}
                          </View>
                        </View>

                        <SwitchRow
                          title="浮标半透明叠入画布黑边"
                          subtitle="留边看图时将操作浮标叠入上下/左右黑边区域"
                          value={deckDisplay.floatOverlaysInStage}
                          onValueChange={(v) =>
                            void handlePatchDeckDisplay({ floatOverlaysInStage: v })
                          }
                        />
                        <SwitchRow
                          title="缩放/拖拽时自动淡出 HUD"
                          subtitle="关闭后放大或拖动画面时浮层保持常显（轻点中央仍可隐藏）"
                          value={deckDisplay.hudAutoFadeOnInteract}
                          onValueChange={(v) =>
                            void handlePatchDeckDisplay({ hudAutoFadeOnInteract: v })
                          }
                        />
                      </View>

                      <View style={styles.divider} />

                      {/* 分组 2：胶片表与导航 */}
                      <View style={styles.deckGroupBlock}>
                        <Text style={styles.deckGroupHeader}>胶片表与导航</Text>

                        <View style={styles.optionGroup}>
                          <Text style={styles.subLabel}>显示策略</Text>
                          <View style={styles.pillRow}>
                            {DECK_FILMSTRIP_OPTIONS.map((item) => {
                              const active = deckDisplay.filmstripMode === item.value;
                              return (
                                <Pressable
                                  key={item.value}
                                  style={({ pressed }) => [
                                    styles.compactOptionPill,
                                    active && styles.optionPillActive,
                                    pressed && styles.pressed,
                                  ]}
                                  onPress={() =>
                                    void handlePatchDeckDisplay({ filmstripMode: item.value })
                                  }
                                  accessibilityRole="button"
                                  accessibilityState={{ selected: active }}
                                >
                                  <Text
                                    style={[
                                      styles.optionPillText,
                                      active && styles.optionPillTextActive,
                                    ]}
                                    numberOfLines={1}
                                  >
                                    {item.label}
                                  </Text>
                                </Pressable>
                              );
                            })}
                          </View>
                        </View>

                        <View style={styles.optionGroup}>
                          <Text style={styles.subLabel}>排列方向</Text>
                          <View style={styles.pillRowWrap}>
                            {DECK_FILMSTRIP_ORIENTATION_OPTIONS.map((item) => {
                              const active = deckDisplay.filmstripOrientation === item.value;
                              return (
                                <Pressable
                                  key={item.value}
                                  style={({ pressed }) => [
                                    styles.compactOptionPill,
                                    active && styles.optionPillActive,
                                    pressed && styles.pressed,
                                  ]}
                                  onPress={() =>
                                    void handlePatchDeckDisplay({
                                      filmstripOrientation: item.value,
                                    })
                                  }
                                  accessibilityRole="button"
                                  accessibilityState={{ selected: active }}
                                >
                                  <Text
                                    style={[
                                      styles.optionPillText,
                                      active && styles.optionPillTextActive,
                                    ]}
                                    numberOfLines={1}
                                  >
                                    {item.label}
                                  </Text>
                                </Pressable>
                              );
                            })}
                          </View>
                        </View>

                        <View style={styles.optionGroup}>
                          <Text style={styles.subLabel}>横屏展开策略</Text>
                          <View style={styles.pillRowWrap}>
                            {DECK_FILMSTRIP_LANDSCAPE_OPTIONS.map((item) => {
                              const active =
                                deckDisplay.filmstripLandscapePolicy === item.value;
                              return (
                                <Pressable
                                  key={item.value}
                                  style={({ pressed }) => [
                                    styles.compactOptionPill,
                                    active && styles.optionPillActive,
                                    pressed && styles.pressed,
                                  ]}
                                  onPress={() =>
                                    void handlePatchDeckDisplay({
                                      filmstripLandscapePolicy: item.value,
                                    })
                                  }
                                  accessibilityRole="button"
                                  accessibilityState={{ selected: active }}
                                >
                                  <Text
                                    style={[
                                      styles.optionPillText,
                                      active && styles.optionPillTextActive,
                                    ]}
                                    numberOfLines={1}
                                  >
                                    {item.label}
                                  </Text>
                                </Pressable>
                              );
                            })}
                          </View>
                          <Text style={styles.metaCaption}>
                            横屏默认常驻左侧纵向胶片表，解决横图留白不足时胶片表自动隐藏的问题。
                          </Text>
                        </View>

                        <View style={styles.optionGroup}>
                          <Text style={styles.subLabel}>顶栏精简度</Text>
                          <View style={styles.pillRow}>
                            {DECK_TOP_BAR_OPTIONS.map((item) => {
                              const active = deckDisplay.topBarMode === item.value;
                              return (
                                <Pressable
                                  key={item.value}
                                  style={({ pressed }) => [
                                    styles.compactOptionPill,
                                    active && styles.optionPillActive,
                                    pressed && styles.pressed,
                                  ]}
                                  onPress={() =>
                                    void handlePatchDeckDisplay({ topBarMode: item.value })
                                  }
                                  accessibilityRole="button"
                                  accessibilityState={{ selected: active }}
                                >
                                  <Text
                                    style={[
                                      styles.optionPillText,
                                      active && styles.optionPillTextActive,
                                    ]}
                                    numberOfLines={1}
                                  >
                                    {item.label}
                                  </Text>
                                </Pressable>
                              );
                            })}
                          </View>
                        </View>

                        <SwitchRow
                          title="顶部极细进度线"
                          subtitle="在画布最顶端实时呈现当前审片进度比例"
                          value={deckDisplay.showProgressLine}
                          onValueChange={(v) =>
                            void handlePatchDeckDisplay({ showProgressLine: v })
                          }
                        />
                        <SwitchRow
                          title="顶部计次胶囊"
                          subtitle="显示右上角序号与已标张数胶囊（点击打开进度网格）"
                          value={deckDisplay.showTopProgressChip}
                          onValueChange={(v) =>
                            void handlePatchDeckDisplay({ showTopProgressChip: v })
                          }
                        />
                        <SwitchRow
                          title="手势模式微签"
                          subtitle="在左上顶栏胶囊内显示当前滑卡手势模式标签"
                          value={deckDisplay.showTopModeChip}
                          onValueChange={(v) =>
                            void handlePatchDeckDisplay({ showTopModeChip: v })
                          }
                        />
                      </View>

                      <View style={styles.divider} />

                      {/* 分组 3：信息与状态浮标 */}
                      <View style={styles.deckGroupBlock}>
                        <Text style={styles.deckGroupHeader}>信息与状态浮标</Text>

                        <SwitchRow
                          title="EXIF 参数条"
                          subtitle="看图时常驻显示焦段、光圈、快门与 ISO（与下方开关双向同步）"
                          value={deckDisplay.showExifHud}
                          onValueChange={(v) => void handleTogglePinnedExif(v)}
                        />
                        <SwitchRow
                          title="文件信息行"
                          subtitle="在画面下方展示文件名、尺寸与拍摄时间"
                          value={deckDisplay.showMetaFooter}
                          onValueChange={(v) =>
                            void handlePatchDeckDisplay({ showMetaFooter: v })
                          }
                        />
                        <SwitchRow
                          title="人脸闭眼浮标"
                          subtitle="端侧验脸命中后提示闭眼与对焦状态"
                          value={deckDisplay.showFacePill}
                          onValueChange={(v) =>
                            void handlePatchDeckDisplay({ showFacePill: v })
                          }
                        />
                        <SwitchRow
                          title="画布角标"
                          subtitle="在卡片角落显示实况、RAW、视频与星标角标"
                          value={deckDisplay.showCardBadges}
                          onValueChange={(v) =>
                            void handlePatchDeckDisplay({ showCardBadges: v })
                          }
                        />
                        <SwitchRow
                          title="缩放/追脸锁徽章"
                          subtitle="在右上角显示当前倍率锁定或追脸锁状态徽章"
                          value={deckDisplay.showZoomLockBadge}
                          onValueChange={(v) =>
                            void handlePatchDeckDisplay({ showZoomLockBadge: v })
                          }
                        />
                        <SwitchRow
                          title="定位小地图"
                          subtitle="铺满裁切、放大或验脸时自动在空白角显示视口导航缩略图"
                          value={deckDisplay.showZoomMinimap}
                          onValueChange={(v) =>
                            void handlePatchDeckDisplay({ showZoomMinimap: v })
                          }
                        />
                        <SwitchRow
                          title="接续横幅"
                          subtitle="存在未完成批次时在顶部展示一键续审提示"
                          value={deckDisplay.showResumeBanner}
                          onValueChange={(v) =>
                            void handlePatchDeckDisplay({ showResumeBanner: v })
                          }
                        />
                        <SwitchRow
                          title="跨端同步提示"
                          subtitle="同步或状态变化时显示轻量反馈提示"
                          value={deckDisplay.showCloudAutoJumpToast}
                          onValueChange={(v) =>
                            void handlePatchDeckDisplay({ showCloudAutoJumpToast: v })
                          }
                        />
                      </View>

                      <View style={styles.divider} />

                      {/* 分组 4：操作与交互坞 */}
                      <View style={styles.deckGroupBlock}>
                        <Text style={styles.deckGroupHeader}>操作与交互坞</Text>

                        <View style={styles.optionGroup}>
                          <Text style={styles.subLabel}>操作坞样式</Text>
                          <View style={styles.pillRow}>
                            {DECK_ACTION_DOCK_OPTIONS.map((item) => {
                              const active = deckDisplay.actionDockMode === item.value;
                              return (
                                <Pressable
                                  key={item.value}
                                  style={({ pressed }) => [
                                    styles.compactOptionPill,
                                    active && styles.optionPillActive,
                                    pressed && styles.pressed,
                                  ]}
                                  onPress={() =>
                                    void handlePatchDeckDisplay({ actionDockMode: item.value })
                                  }
                                  accessibilityRole="button"
                                  accessibilityState={{ selected: active }}
                                >
                                  <Text
                                    style={[
                                      styles.optionPillText,
                                      active && styles.optionPillTextActive,
                                    ]}
                                    numberOfLines={1}
                                  >
                                    {item.label}
                                  </Text>
                                </Pressable>
                              );
                            })}
                          </View>
                        </View>

                        <SwitchRow
                          title="悬浮撤回微签"
                          subtitle="在画布底栏或左下角保留上一步快速撤回胶囊"
                          value={deckDisplay.showUndoChip}
                          onValueChange={(v) =>
                            void handlePatchDeckDisplay({ showUndoChip: v })
                          }
                        />
                        <SwitchRow
                          title="默认展开相册快捷坞"
                          subtitle="进入本机相册整理时默认展开底部相册切换栏"
                          value={deckDisplay.localAlbumDockDefaultOpen}
                          onValueChange={(v) =>
                            void handlePatchDeckDisplay({ localAlbumDockDefaultOpen: v })
                          }
                        />
                      </View>
                    </View>
                  ) : null}
                </View>

                <View style={styles.divider} />

                <SwitchRow
                  title="NAS 星标后台自动上云"
                  subtitle="滑卡打星后自动同步至群晖 Photos 服务端"
                  value={Boolean(photoCullUi.prefs.autoSyncNasRatings)}
                  onValueChange={(v) =>
                    void handlePatchPhotoCull(
                      { autoSyncNasRatings: v },
                      v ? '已开启 NAS 星标后台自动上云' : '已关闭 NAS 星标后台自动上云',
                    )
                  }
                />

                <SwitchRow
                  title="常驻顶部 EXIF 参数条"
                  subtitle="看图时默认展示焦段、光圈、快门与 ISO"
                  value={deckDisplay.showExifHud}
                  onValueChange={(v) => void handleTogglePinnedExif(v)}
                />

                <Pressable
                  style={({ pressed }) => [styles.secondaryBtn, pressed && styles.pressed]}
                  onPress={() => void handleResetGestureGuide()}
                >
                  <Ionicons name="compass-outline" size={16} color={AppTheme.textPrimary} />
                  <Text style={styles.secondaryBtnText}>重置手势与验脸引导</Text>
                </Pressable>
              </View>
            </View>
          ) : null}

          {/* Section 4: 网速悬浮窗默认偏好 */}
          {showSection('net_speed') ? (
            <View style={styles.section}>
              <SectionHeader title="网速悬浮窗默认偏好" />
              <View style={styles.card}>
                <View style={styles.optionGroup}>
                  <Text style={styles.subLabel}>悬浮窗样式</Text>
                  <View style={styles.pillRowWrap}>
                    {OVERLAY_STYLE_OPTIONS.map((item) => {
                      const active = overlayPrefs.style === item.value;
                      return (
                        <Pressable
                          key={item.value}
                          style={({ pressed }) => [
                            styles.compactOptionPill,
                            active && styles.optionPillActive,
                            pressed && styles.pressed,
                          ]}
                          onPress={() =>
                            void handleUpdateOverlay(
                              { style: item.value },
                              `悬浮窗样式已切换为「${item.label}」`,
                            )
                          }
                        >
                          <Text
                            style={[
                              styles.optionPillText,
                              active && styles.optionPillTextActive,
                            ]}
                          >
                            {item.label}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>

                <View style={[styles.twoColOptions, layout.isCompact && styles.twoColStack]}>
                  <View style={[styles.optionGroup, !layout.isCompact && styles.flexBtn]}>
                    <Text style={styles.subLabel}>速率单位</Text>
                    <View style={styles.pillRow}>
                      {OVERLAY_UNIT_OPTIONS.map((item) => {
                        const active = overlayPrefs.unitMode === item.value;
                        return (
                          <Pressable
                            key={item.value}
                            style={({ pressed }) => [
                              styles.compactOptionPill,
                              active && styles.optionPillActive,
                              pressed && styles.pressed,
                            ]}
                            onPress={() =>
                              void handleUpdateOverlay(
                                { unitMode: item.value },
                                `速率单位已切换为 ${item.label}`,
                              )
                            }
                          >
                            <Text
                              style={[
                                styles.optionPillText,
                                active && styles.optionPillTextActive,
                              ]}
                            >
                              {item.label}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>
                  </View>

                  <View style={[styles.optionGroup, !layout.isCompact && styles.flexBtn]}>
                    <Text style={styles.subLabel}>刷新频率</Text>
                    <View style={styles.pillRow}>
                      {OVERLAY_INTERVAL_OPTIONS.map((ms) => {
                        const active = overlayPrefs.intervalMs === ms;
                        return (
                          <Pressable
                            key={ms}
                            style={({ pressed }) => [
                              styles.compactOptionPill,
                              active && styles.optionPillActive,
                              pressed && styles.pressed,
                            ]}
                            onPress={() =>
                              void handleUpdateOverlay(
                                { intervalMs: ms },
                                `刷新间隔已设为 ${ms}ms`,
                              )
                            }
                          >
                            <Text
                              style={[
                                styles.optionPillText,
                                active && styles.optionPillTextActive,
                              ]}
                            >
                              {ms}ms
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>
                  </View>
                </View>

                <View style={styles.divider} />

                <SwitchRow
                  title="闲时半透明降噪"
                  subtitle="无明显流量时自动降低悬浮窗不透明度"
                  value={Boolean(overlayPrefs.idleFade)}
                  onValueChange={(v) => void handleUpdateOverlay({ idleFade: v })}
                />

                <SwitchRow
                  title="贴边磁吸"
                  subtitle="拖动松手后自动吸附到屏幕左右边缘"
                  value={Boolean(overlayPrefs.edgeSnap)}
                  onValueChange={(v) => void handleUpdateOverlay({ edgeSnap: v })}
                />

                {Platform.OS === 'ios' ? (
                  <SwitchRow
                    title="画中画后台音频混音"
                    subtitle="允许与其他音频 App 共存以维持 iOS 画中画保活"
                    value={Boolean(overlayPrefs.mixAudio)}
                    onValueChange={(v) => void handleUpdateOverlay({ mixAudio: v })}
                  />
                ) : null}

                <View style={styles.shortcutRow}>
                  <ShortcutChip
                    icon="speedometer-outline"
                    label="前往网速悬浮窗控制"
                    onPress={() => router.navigate('/tools/net-speed')}
                  />
                </View>
              </View>
            </View>
          ) : null}

          {/* Section 5: 诊断调试与脱敏日志 */}
          {showSection('diagnostics') ? (
            <View style={styles.section}>
              <SectionHeader title="诊断调试与脱敏日志" />
              <View style={styles.card}>
                <SwitchRow
                  title="全局悬浮调试胶囊"
                  subtitle="在各页面边缘显示快捷日志、故障注入与状态抽屉入口"
                  value={debugPrefs.enabled}
                  onValueChange={(v) => {
                    haptic('selection');
                    void updateFloatingDebugPreferences({ enabled: v });
                  }}
                />

                <View style={styles.optionGroup}>
                  <Text style={styles.subLabel}>胶囊吸附边缘</Text>
                  <View style={styles.pillRow}>
                    {DEBUG_EDGE_OPTIONS.map((item) => {
                      const active = debugPrefs.edge === item.value;
                      return (
                        <Pressable
                          key={item.value}
                          style={({ pressed }) => [
                            styles.compactOptionPill,
                            active && styles.optionPillActive,
                            pressed && styles.pressed,
                          ]}
                          onPress={() => {
                            haptic('selection');
                            void updateFloatingDebugPreferences({ edge: item.value });
                          }}
                        >
                          <Text
                            style={[
                              styles.optionPillText,
                              active && styles.optionPillTextActive,
                            ]}
                          >
                            {item.label}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>

                <View style={styles.divider} />

                <View style={styles.optionGroup}>
                  <View style={styles.sectionTopRow}>
                    <Text style={styles.subLabel}>
                      性能监控按需开关（默认全部关闭 · 当前已开 {enabledPerfCount}/3）
                    </Text>
                    <Pressable
                      style={({ pressed }) => [styles.inlineRefreshBtn, pressed && styles.pressed]}
                      hitSlop={8}
                      accessibilityRole="button"
                      accessibilityLabel={enabledPerfCount > 0 ? '关闭全部性能监控' : '开启全部性能监控'}
                      onPress={() => {
                        haptic('selection');
                        void setAllPerfMonitorsEnabled(enabledPerfCount === 0);
                      }}
                    >
                      <Ionicons
                        name={enabledPerfCount > 0 ? 'pause-circle-outline' : 'play-circle-outline'}
                        size={13}
                        color={enabledPerfCount > 0 ? AppTheme.accentWarm : AppTheme.accent}
                      />
                      <Text
                        style={[
                          styles.inlineRefreshText,
                          enabledPerfCount > 0 && { color: AppTheme.accentWarm },
                        ]}
                      >
                        {enabledPerfCount > 0 ? '全部关闭' : '全部开启'}
                      </Text>
                    </Pressable>
                  </View>
                </View>

                <SwitchRow
                  title="实时 FPS 计数"
                  subtitle="开启后仅在设备信息中心前台运行 rAF 帧率采样（已独立 memo 隔离）"
                  value={perfPrefs.liveFpsEnabled}
                  onValueChange={(v) => {
                    haptic('selection');
                    void updatePerfMonitorPreferences({ liveFpsEnabled: v });
                  }}
                />

                <SwitchRow
                  title="实时传感器实验室"
                  subtitle="开启后按需订阅加速度/陀螺仪/磁力计/气压计，默认关闭零耗电"
                  value={perfPrefs.liveSensorsEnabled}
                  onValueChange={(v) => {
                    haptic('selection');
                    void updatePerfMonitorPreferences({ liveSensorsEnabled: v });
                  }}
                />

                {perfPrefs.liveSensorsEnabled ? (
                  <View style={styles.optionGroup}>
                    <Text style={styles.subLabel}>传感器刷新间隔</Text>
                    <View style={styles.pillRow}>
                      {SENSOR_INTERVAL_OPTIONS.map((ms) => {
                        const active = perfPrefs.sensorIntervalMs === ms;
                        return (
                          <Pressable
                            key={ms}
                            style={({ pressed }) => [
                              styles.compactOptionPill,
                              active && styles.optionPillActive,
                              pressed && styles.pressed,
                            ]}
                            onPress={() => {
                              haptic('selection');
                              void updatePerfMonitorPreferences({ sensorIntervalMs: ms });
                            }}
                          >
                            <Text
                              style={[
                                styles.optionPillText,
                                active && styles.optionPillTextActive,
                              ]}
                            >
                              {ms}ms{ms === 300 ? '（省电）' : '（高频）'}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>
                  </View>
                ) : null}

                <SwitchRow
                  title="定时遥测与缓存轮询"
                  subtitle="关闭时仅在进入设备信息中心或手动点击刷新时采集一次"
                  value={perfPrefs.telemetryPollingEnabled}
                  onValueChange={(v) => {
                    haptic('selection');
                    void updatePerfMonitorPreferences({ telemetryPollingEnabled: v });
                  }}
                />

                {perfPrefs.telemetryPollingEnabled ? (
                  <View style={styles.optionGroup}>
                    <Text style={styles.subLabel}>遥测轮询间隔</Text>
                    <View style={styles.pillRow}>
                      {TELEMETRY_POLLING_INTERVAL_OPTIONS.map((ms) => {
                        const active = perfPrefs.telemetryPollingIntervalMs === ms;
                        return (
                          <Pressable
                            key={ms}
                            style={({ pressed }) => [
                              styles.compactOptionPill,
                              active && styles.optionPillActive,
                              pressed && styles.pressed,
                            ]}
                            onPress={() => {
                              haptic('selection');
                              void updatePerfMonitorPreferences({ telemetryPollingIntervalMs: ms });
                            }}
                          >
                            <Text
                              style={[
                                styles.optionPillText,
                                active && styles.optionPillTextActive,
                              ]}
                            >
                              {ms / 1000}s
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>
                  </View>
                ) : null}

                <View style={styles.divider} />

                <PerfHudSettingsCard />

                <View style={styles.divider} />

                <View style={[styles.triBtnRow, layout.isCompact && styles.dualBtnColumn]}>
                  <Pressable
                    style={({ pressed }) => [
                      styles.primaryOutlineBtn,
                      !layout.isCompact && styles.triFlexBtn,
                      pressed && styles.pressed,
                    ]}
                    onPress={() => void handleOpenDebugDrawer()}
                  >
                    <Ionicons name="terminal-outline" size={16} color={AppTheme.accent} />
                    <Text style={styles.primaryOutlineBtnText}>打开悬浮调试抽屉</Text>
                  </Pressable>
                  <Pressable
                    style={({ pressed }) => [
                      styles.secondaryBtn,
                      !layout.isCompact && styles.triFlexBtn,
                      pressed && styles.pressed,
                      isBusy && styles.disabledOpacity,
                    ]}
                    disabled={isBusy}
                    onPress={() => void handleCopyDiagReport()}
                  >
                    {busyKey === 'diag-copy' ? (
                      <ActivityIndicator size="small" color={AppTheme.textPrimary} />
                    ) : (
                      <Ionicons name="copy-outline" size={16} color={AppTheme.textPrimary} />
                    )}
                    <Text style={styles.secondaryBtnText}>复制脱敏诊断报告</Text>
                  </Pressable>
                  <Pressable
                    style={({ pressed }) => [
                      styles.secondaryBtn,
                      !layout.isCompact && styles.triFlexBtn,
                      pressed && styles.pressed,
                      isBusy && styles.disabledOpacity,
                    ]}
                    disabled={isBusy}
                    onPress={() => void handleExportDiagLog()}
                  >
                    {busyKey === 'diag-export' ? (
                      <ActivityIndicator size="small" color={AppTheme.textPrimary} />
                    ) : (
                      <Ionicons name="share-outline" size={16} color={AppTheme.textPrimary} />
                    )}
                    <Text style={styles.secondaryBtnText}>导出运行日志</Text>
                  </Pressable>
                </View>
              </View>
              <InteractiveRow
                title="NAS 同步与星级过滤验证"
                subtitle="执行 P1–P11 只读探测并落盘报告，用于收口 TODO 待确认项"
                icon="flask-outline"
                trailing="chevron"
                onPress={() => router.push('/tools/nas-sync-probe' as Href)}
              />
              <InteractiveRow
                title="Synology API 调试台"
                subtitle="已验证只读 API 契约清单、单接口实测与避坑指南"
                icon="code-slash-outline"
                trailing="chevron"
                onPress={() => router.push('/tools/synology-api-lab' as Href)}
              />
            </View>
          ) : null}

          {/* Section 6: 首页工作台与构建溯源 */}
          {showSection('hub') ? (
            <View style={styles.section}>
              <SectionHeader title="首页工作台与构建溯源" />
              <View style={styles.card}>
                <View style={styles.statsPairRow}>
                  <View style={styles.statTile}>
                    <Text style={styles.statValue}>{toolHubPrefs.pinnedIds.length}</Text>
                    <Text style={styles.statLabel}>已置顶工具</Text>
                  </View>
                  <View style={styles.statTile}>
                    <Text style={styles.statValue}>{toolHubPrefs.recentIds.length}</Text>
                    <Text style={styles.statLabel}>最近使用记录</Text>
                  </View>
                </View>

                <View style={[styles.dualBtnRow, layout.isCompact && styles.dualBtnColumn]}>
                  <Pressable
                    style={({ pressed }) => [
                      styles.secondaryBtn,
                      !layout.isCompact && styles.flexBtn,
                      pressed && styles.pressed,
                      toolHubPrefs.recentIds.length === 0 && styles.disabledOpacity,
                    ]}
                    disabled={toolHubPrefs.recentIds.length === 0}
                    onPress={() => void handleClearRecentTools()}
                  >
                    <Ionicons name="time-outline" size={16} color={AppTheme.textPrimary} />
                    <Text style={styles.secondaryBtnText}>清空最近使用</Text>
                  </Pressable>
                  <Pressable
                    style={({ pressed }) => [
                      styles.secondaryBtn,
                      !layout.isCompact && styles.flexBtn,
                      pressed && styles.pressed,
                      toolHubPrefs.pinnedIds.length === 0 && styles.disabledOpacity,
                    ]}
                    disabled={toolHubPrefs.pinnedIds.length === 0}
                    onPress={() => void handleClearPinnedTools()}
                  >
                    <Ionicons name="pin-outline" size={16} color={AppTheme.textPrimary} />
                    <Text style={styles.secondaryBtnText}>重置全部置顶</Text>
                  </Pressable>
                </View>

                <View style={styles.divider} />

                <View style={styles.provenanceBox}>
                  <View style={styles.provenanceTopRow}>
                    <Text style={styles.provenanceTitle}>当前运行构建溯源</Text>
                    <View
                      style={[
                        styles.statusBadge,
                        {
                          backgroundColor:
                            buildProvenance?.variant === 'release'
                              ? 'rgba(74,222,128,0.14)'
                              : 'rgba(255,179,71,0.14)',
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.statusBadgeText,
                          {
                            color:
                              buildProvenance?.variant === 'release'
                                ? AppTheme.success
                                : AppTheme.accentWarm,
                          },
                        ]}
                      >
                        {buildProvenance ? buildProvenance.variant.toUpperCase() : 'UNKNOWN'}
                      </Text>
                    </View>
                  </View>

                  {buildProvenance ? (
                    <View style={styles.provenanceGrid}>
                      <ProvenanceLine label="Git Commit" value={buildProvenance.commitShort} mono />
                      <ProvenanceLine label="构建时间" value={buildProvenance.builtAtShort || formatShortTime(buildProvenance.builtAt)} mono />
                      <ProvenanceLine label="分支" value={buildProvenance.branchLabel} mono />
                      <ProvenanceLine
                        label="版本"
                        value={
                          buildProvenance.buildNumber
                            ? `${buildProvenance.version} (${buildProvenance.buildNumber})`
                            : buildProvenance.version
                        }
                        mono
                      />
                    </View>
                  ) : (
                    <Text style={styles.metaCaption}>当前运行环境未注入构建溯源元数据</Text>
                  )}
                </View>

                <Pressable
                  style={({ pressed }) => [styles.secondaryBtn, pressed && styles.pressed]}
                  onPress={() => router.push('/tools/device-info')}
                >
                  <Ionicons
                    name="hardware-chip-outline"
                    size={16}
                    color={AppTheme.textPrimary}
                  />
                  <Text style={styles.secondaryBtnText}>查看设备信息与完整构建溯源</Text>
                  <Ionicons
                    name="chevron-forward"
                    size={15}
                    color={AppTheme.textSecondary}
                  />
                </Pressable>
              </View>
            </View>
          ) : null}
        </ResponsiveContainer>
      </ScrollView>

      {/* 跨设备扫码接续弹窗 */}
      <DeviceHandoffModal
        visible={handoffModalState.visible}
        initialMode={handoffModalState.mode}
        onClose={() => setHandoffModalState((prev) => ({ ...prev, visible: false }))}
        onImportApplied={(summary: HandoffApplySummary) => {
          void refreshAll();
          if (summary.twoFactorRequired) {
            showBanner(
              'warn',
              `已接续 ${summary.senderLabel} 的配置（需输入 2FA 动态码完成 NAS 登录）`,
            );
          } else {
            showBanner(
              'success',
              `已接续 ${summary.senderLabel} 的配置（${summary.presetsImported} 预设 · ${summary.bookmarksImported} 书签）`,
            );
          }
        }}
      />

      {/* iOS 数字键盘顶部完成按钮 */}
      <KeyboardDoneAccessory nativeID={CUSTOM_MB_ACCESSORY_ID} onDone={handleApplyCustomMb} />

      {/* Web 端确认弹窗（原生端使用 Alert.alert） */}
      <Modal
        visible={Boolean(webConfirm)}
        transparent
        animationType="fade"
        onRequestClose={() => setWebConfirm(null)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>{webConfirm?.title}</Text>
            <Text style={styles.modalBody}>{webConfirm?.message}</Text>
            <View style={styles.modalActions}>
              <Pressable
                style={({ pressed }) => [styles.modalCancelBtn, pressed && styles.pressed]}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel="取消"
                onPress={() => setWebConfirm(null)}
              >
                <Text style={styles.modalCancelText}>取消</Text>
              </Pressable>
              <Pressable
                style={({ pressed }) => [
                  styles.modalConfirmBtn,
                  webConfirm?.destructive && { backgroundColor: AppTheme.danger },
                  pressed && styles.pressed,
                ]}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel={webConfirm?.confirmLabel ?? '确认'}
                onPress={() => {
                  const target = webConfirm;
                  setWebConfirm(null);
                  if (target) void target.onConfirm();
                }}
              >
                <Text style={styles.modalConfirmText}>
                  {webConfirm?.confirmLabel ?? '确认'}
                </Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

function SwitchRow({
  title,
  subtitle,
  value,
  onValueChange,
}: {
  title: string;
  subtitle: string;
  value: boolean;
  onValueChange: (next: boolean) => void;
}) {
  return (
    <View style={styles.switchRow}>
      <View style={styles.switchTextCol}>
        <Text style={styles.switchTitle}>{title}</Text>
        <Text style={styles.switchSubtitle}>{subtitle}</Text>
      </View>
      <Switch
        value={value}
        onValueChange={onValueChange}
        trackColor={{ false: AppTheme.surfaceElevated, true: 'rgba(77,163,255,0.5)' }}
        thumbColor={value ? AppTheme.accent : '#D1D5DB'}
      />
    </View>
  );
}

function StatusPill({
  icon,
  label,
  value,
  active,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  value: string;
  active: boolean;
}) {
  return (
    <View style={[styles.nasStatusPill, active && styles.nasStatusPillActive]}>
      <View style={styles.nasStatusPillHead}>
        <Ionicons
          name={icon}
          size={13}
          color={active ? AppTheme.success : AppTheme.textSecondary}
        />
        <Text style={styles.nasStatusPillLabel}>{label}</Text>
      </View>
      <Text
        style={[
          styles.nasStatusPillValue,
          active && { color: AppTheme.success },
        ]}
        numberOfLines={1}
      >
        {value}
      </Text>
    </View>
  );
}

function ShortcutChip({
  icon,
  label,
  onPress,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      style={({ pressed }) => [styles.shortcutChip, pressed && styles.pressed]}
      hitSlop={6}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
    >
      <Ionicons name={icon} size={14} color={AppTheme.accent} />
      <Text style={styles.shortcutChipText}>{label}</Text>
      <Ionicons name="chevron-forward" size={13} color={AppTheme.textSecondary} />
    </Pressable>
  );
}

function ProvenanceLine({
  label,
  value,
  mono,
}: {
  label: string;
  value: string;
  mono?: boolean;
}) {
  return (
    <View style={styles.provenanceLine}>
      <Text style={styles.provenanceKey}>{label}</Text>
      <Text style={[styles.provenanceVal, mono && styles.mono]} numberOfLines={1}>
        {value}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: AppTheme.background,
  },
  pressed: {
    opacity: 0.78,
  },
  disabledOpacity: {
    opacity: 0.45,
  },
  mono: {
    fontFamily: MONO_FONT,
  },
  headerIconBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: AppTheme.surface,
  },
  filterBarWrap: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: 'rgba(255,255,255,0.06)',
    backgroundColor: AppTheme.background,
  },
  filterBarContent: {
    paddingHorizontal: AppLayout.screenPaddingX,
    paddingVertical: 10,
    gap: 8,
  },
  filterPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: AppTheme.border,
    backgroundColor: AppTheme.surface,
  },
  filterPillActive: {
    borderColor: AppTheme.accent,
    backgroundColor: 'rgba(77,163,255,0.14)',
  },
  filterPillText: {
    color: AppTheme.textSecondary,
    fontSize: 13,
    fontWeight: '600',
  },
  filterPillTextActive: {
    color: AppTheme.accent,
  },
  bannerWrap: {
    paddingHorizontal: AppLayout.screenPaddingX,
    paddingTop: 10,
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
    backgroundColor: 'rgba(74,222,128,0.1)',
    borderColor: 'rgba(74,222,128,0.35)',
  },
  bannerWarn: {
    backgroundColor: 'rgba(255,179,71,0.1)',
    borderColor: 'rgba(255,179,71,0.35)',
  },
  bannerDanger: {
    backgroundColor: 'rgba(255,107,107,0.1)',
    borderColor: 'rgba(255,107,107,0.35)',
  },
  bannerText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '500',
  },
  scrollContent: {
    paddingTop: 16,
    paddingHorizontal: AppLayout.screenPaddingX,
  },
  body: {
    gap: AppLayout.sectionGap,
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
  inlineRefreshBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: 'rgba(77,163,255,0.12)',
  },
  inlineRefreshText: {
    color: AppTheme.accent,
    fontSize: 12,
    fontWeight: '600',
  },
  card: {
    backgroundColor: AppTheme.surface,
    borderRadius: AppLayout.cardRadius,
    borderWidth: 1,
    borderColor: AppTheme.border,
    padding: 16,
    gap: 14,
  },
  quotaSummaryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    flexWrap: 'wrap',
  },
  quotaNumbers: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 6,
    flexWrap: 'wrap',
  },
  quotaUsedValue: {
    color: AppTheme.textPrimary,
    fontSize: 22,
    fontWeight: '700',
    fontFamily: MONO_FONT,
  },
  quotaLimitLabel: {
    color: AppTheme.textSecondary,
    fontSize: 13,
    fontFamily: MONO_FONT,
  },
  statusBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: DesignTokens.radius.sm,
  },
  statusBadgeText: {
    fontSize: 11,
    fontWeight: '700',
  },
  progressTrack: {
    height: 8,
    borderRadius: 999,
    backgroundColor: AppTheme.surfaceElevated,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    borderRadius: 999,
  },
  metaCaption: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    lineHeight: 18,
  },
  subBlock: {
    gap: 8,
  },
  subLabel: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    fontWeight: '600',
  },
  presetGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  presetPill: {
    minWidth: 92,
    flexGrow: 1,
    flexBasis: '18%',
    paddingVertical: 10,
    paddingHorizontal: 10,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: AppTheme.border,
    backgroundColor: AppTheme.surfaceElevated,
    alignItems: 'center',
    gap: 2,
  },
  presetPillActive: {
    borderColor: AppTheme.accent,
    backgroundColor: 'rgba(77,163,255,0.16)',
  },
  presetTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  presetValue: {
    color: AppTheme.textPrimary,
    fontSize: 14,
    fontWeight: '700',
    fontFamily: MONO_FONT,
  },
  presetValueActive: {
    color: AppTheme.accent,
  },
  recommendDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: AppTheme.success,
  },
  presetTag: {
    color: AppTheme.textSecondary,
    fontSize: 11,
  },
  presetTagActive: {
    color: AppTheme.textPrimary,
  },
  customInputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  customInput: {
    flex: 1,
    height: 42,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: AppTheme.border,
    backgroundColor: AppTheme.background,
    color: AppTheme.textPrimary,
    paddingHorizontal: 12,
    fontSize: 15,
    fontFamily: MONO_FONT,
  },
  unitSuffix: {
    color: AppTheme.textSecondary,
    fontSize: 13,
    fontWeight: '700',
    fontFamily: MONO_FONT,
  },
  applyBtn: {
    height: 42,
    minWidth: 72,
    paddingHorizontal: 16,
    borderRadius: 10,
    backgroundColor: AppTheme.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  applyBtnText: {
    color: '#0B111C',
    fontSize: 14,
    fontWeight: '700',
  },
  inlineError: {
    color: AppTheme.danger,
    fontSize: 12,
  },
  divider: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: AppTheme.border,
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  switchTextCol: {
    flex: 1,
    gap: 2,
  },
  switchTitle: {
    color: AppTheme.textPrimary,
    fontSize: 14,
    fontWeight: '600',
  },
  switchSubtitle: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    lineHeight: 17,
  },
  dualBtnRow: {
    flexDirection: 'row',
    gap: 10,
  },
  triBtnRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  dualBtnColumn: {
    flexDirection: 'column',
  },
  flexBtn: {
    flex: 1,
    minWidth: 0,
  },
  triFlexBtn: {
    flexGrow: 1,
    flexBasis: 180,
  },
  primaryOutlineBtn: {
    minHeight: 42,
    borderRadius: 11,
    borderWidth: 1,
    borderColor: 'rgba(77,163,255,0.45)',
    backgroundColor: 'rgba(77,163,255,0.12)',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  primaryOutlineBtnText: {
    color: AppTheme.accent,
    fontSize: 13,
    fontWeight: '700',
  },
  secondaryBtn: {
    minHeight: 42,
    borderRadius: 11,
    borderWidth: 1,
    borderColor: AppTheme.border,
    backgroundColor: AppTheme.surfaceElevated,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  secondaryBtnText: {
    color: AppTheme.textPrimary,
    fontSize: 13,
    fontWeight: '600',
  },
  dangerBtn: {
    minHeight: 42,
    borderRadius: 11,
    borderWidth: 1,
    borderColor: 'rgba(255,107,107,0.45)',
    backgroundColor: 'rgba(255,107,107,0.1)',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  dangerBtnText: {
    color: AppTheme.danger,
    fontSize: 13,
    fontWeight: '700',
  },
  warnOutlineBtn: {
    minHeight: 42,
    borderRadius: 11,
    borderWidth: 1,
    borderColor: 'rgba(255,179,71,0.45)',
    backgroundColor: 'rgba(255,179,71,0.1)',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  warnOutlineBtnText: {
    color: AppTheme.accentWarm,
    fontSize: 13,
    fontWeight: '700',
  },
  nasHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  nasIdentity: {
    flex: 1,
    gap: 2,
  },
  nasAccountText: {
    color: AppTheme.textPrimary,
    fontSize: 16,
    fontWeight: '700',
    fontFamily: MONO_FONT,
  },
  nasModeText: {
    color: AppTheme.textSecondary,
    fontSize: 12,
  },
  badgeGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  nasStatusPill: {
    flexGrow: 1,
    flexBasis: '46%',
    minWidth: 130,
    backgroundColor: DesignTokens.surface.recessed,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: DesignTokens.readOnly.recessedBorder,
    paddingHorizontal: 10,
    paddingVertical: 8,
    gap: 3,
  },
  nasStatusPillActive: {
    borderColor: 'rgba(74,222,128,0.22)',
  },
  nasStatusPillHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  nasStatusPillLabel: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontWeight: '600',
  },
  nasStatusPillValue: {
    color: AppTheme.textPrimary,
    fontSize: 13,
    fontWeight: '600',
  },
  loadingInline: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 8,
  },
  shortcutRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  shortcutChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: 'rgba(77,163,255,0.28)',
    backgroundColor: 'rgba(77,163,255,0.08)',
  },
  shortcutChipText: {
    color: AppTheme.accent,
    fontSize: 12,
    fontWeight: '600',
  },
  optionGroup: {
    gap: 8,
  },
  twoColOptions: {
    flexDirection: 'row',
    gap: 12,
  },
  twoColStack: {
    flexDirection: 'column',
    gap: 12,
  },
  pillRow: {
    flexDirection: 'row',
    gap: 8,
  },
  pillRowWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  wideOptionPill: {
    flex: 1,
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: 11,
    borderWidth: 1,
    borderColor: AppTheme.border,
    backgroundColor: AppTheme.surfaceElevated,
    gap: 2,
  },
  compactOptionPill: {
    flex: 1,
    minWidth: 74,
    paddingVertical: 9,
    paddingHorizontal: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: AppTheme.border,
    backgroundColor: AppTheme.surfaceElevated,
    alignItems: 'center',
    justifyContent: 'center',
  },
  optionPillActive: {
    borderColor: AppTheme.accent,
    backgroundColor: 'rgba(77,163,255,0.16)',
  },
  optionPillText: {
    color: AppTheme.textPrimary,
    fontSize: 13,
    fontWeight: '600',
  },
  optionPillTextActive: {
    color: AppTheme.accent,
  },
  optionPillHint: {
    color: AppTheme.textSecondary,
    fontSize: 11,
  },
  deckSubCard: {
    backgroundColor: AppTheme.background,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: AppTheme.border,
    padding: 12,
    gap: 10,
  },
  deckSubHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  deckSubTitleCol: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  deckSubTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  deckSubTitle: {
    color: AppTheme.textPrimary,
    fontSize: 14,
    fontWeight: '700',
  },
  deckCustomBadge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: DesignTokens.radius.sm,
    backgroundColor: DesignTokens.readOnly.badgeAccentBg,
  },
  deckCustomBadgeText: {
    color: AppTheme.accent,
    fontSize: 10,
    fontWeight: '700',
  },
  deckSubSummary: {
    color: AppTheme.textSecondary,
    fontSize: 12,
  },
  deckExpandBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: 'rgba(77,163,255,0.12)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(77,163,255,0.35)',
  },
  deckExpandBtnText: {
    color: AppTheme.accent,
    fontSize: 12,
    fontWeight: '600',
  },
  deckExpandedBody: {
    gap: 12,
  },
  deckGroupBlock: {
    gap: 10,
  },
  deckGroupHeader: {
    color: AppTheme.accentWarm,
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 0.4,
  },
  statsPairRow: {
    flexDirection: 'row',
    gap: 10,
  },
  statTile: {
    flex: 1,
    backgroundColor: DesignTokens.surface.recessed,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: DesignTokens.readOnly.recessedBorder,
    paddingVertical: 12,
    paddingHorizontal: 14,
    alignItems: 'center',
    gap: 2,
  },
  statValue: {
    color: AppTheme.textPrimary,
    fontSize: 22,
    fontWeight: '700',
    fontFamily: MONO_FONT,
  },
  statLabel: {
    color: AppTheme.textSecondary,
    fontSize: 12,
  },
  provenanceBox: {
    backgroundColor: AppTheme.background,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: AppTheme.border,
    padding: 12,
    gap: 10,
  },
  provenanceTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  provenanceTitle: {
    color: AppTheme.textPrimary,
    fontSize: 13,
    fontWeight: '700',
  },
  provenanceGrid: {
    gap: 6,
  },
  provenanceLine: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  provenanceKey: {
    color: AppTheme.textSecondary,
    fontSize: 12,
  },
  provenanceVal: {
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '600',
    flexShrink: 1,
    textAlign: 'right',
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: AppTheme.overlayScrim,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  modalCard: {
    width: '100%',
    maxWidth: 420,
    backgroundColor: AppTheme.surface,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: AppTheme.border,
    padding: 20,
    gap: 12,
  },
  modalTitle: {
    color: AppTheme.textPrimary,
    fontSize: 17,
    fontWeight: '700',
  },
  modalBody: {
    color: AppTheme.textSecondary,
    fontSize: 14,
    lineHeight: 20,
  },
  modalActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 10,
    marginTop: 4,
  },
  modalCancelBtn: {
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: AppTheme.border,
    backgroundColor: AppTheme.surfaceElevated,
  },
  modalCancelText: {
    color: AppTheme.textPrimary,
    fontSize: 14,
    fontWeight: '600',
  },
  modalConfirmBtn: {
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 10,
    backgroundColor: AppTheme.accent,
  },
  modalConfirmText: {
    color: '#fff',
    fontSize: 14,
    fontWeight: '700',
  },
  handoffCard: {
    backgroundColor: AppTheme.surface,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: 'rgba(77,163,255,0.3)',
    padding: 14,
    gap: 12,
  },
  handoffHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  handoffIconWrap: {
    width: 40,
    height: 40,
    borderRadius: 12,
    backgroundColor: 'rgba(77,163,255,0.14)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  handoffTextCol: {
    flex: 1,
    gap: 3,
  },
  handoffTitle: {
    color: AppTheme.textPrimary,
    fontSize: 15,
    fontWeight: '800',
  },
  handoffSubtitle: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    lineHeight: 17,
  },
  handoffBtnRow: {
    flexDirection: 'row',
    gap: 10,
  },
  handoffPrimaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    height: 42,
    borderRadius: 11,
    backgroundColor: AppTheme.accent,
    paddingHorizontal: 14,
  },
  handoffPrimaryBtnText: {
    color: '#090D14',
    fontSize: 13,
    fontWeight: '800',
  },
  handoffSecondaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    height: 42,
    borderRadius: 11,
    borderWidth: 1,
    borderColor: AppTheme.accent,
    backgroundColor: 'rgba(77,163,255,0.08)',
    paddingHorizontal: 14,
  },
  handoffSecondaryBtnText: {
    color: AppTheme.accent,
    fontSize: 13,
    fontWeight: '700',
  },
});
