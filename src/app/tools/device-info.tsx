import { Ionicons } from '@expo/vector-icons';
import DeviceTelemetry from 'device-telemetry';
import {
  BatteryState,
  useBatteryLevel,
  useBatteryState,
  useLowPowerMode,
} from 'expo-battery';
import * as Clipboard from 'expo-clipboard';
import * as Device from 'expo-device';
import * as Haptics from 'expo-haptics';
import { getIpAddressAsync, useNetworkState } from 'expo-network';
import { type Href, Stack, useFocusEffect, useRouter } from 'expo-router';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AppState,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { DebugIconPreview } from '@/components/DebugIconPreview';
import { LiveFpsDashTile, LiveFpsValueRow } from '@/components/device-info/LiveFpsViews';
import { SensorLabSection } from '@/components/device-info/SensorLabSection';
import { ResponsiveContainer } from '@/components/ResponsiveContainer';
import { ScreenHeader, safeNavigateBack } from '@/components/ScreenHeader';
import { SectionHeader } from '@/components/SectionHeader';
import { AppLayout, AppTheme, DesignTokens, computeMinTouchHitSlop } from '@/constants/theme';
import { useResponsiveLayout } from '@/lib/responsive/useResponsiveLayout';
import { maskEndpointIp } from '@/lib/build-provenance/buildProvenance';
import { getRuntimeBuildProvenance } from '@/lib/build-provenance/runtimeProvenance';
import {
  buildDiagnosticMarkdownReport,
  estimateBatteryPowerWatts,
  formatStorageOrMemoryBytes,
  formatThermalState,
  maskIpAddress,
  type DeviceTelemetrySnapshot,
} from '@/lib/device-info/deviceDiagnostics';
import { getLastSampledLiveFps } from '@/lib/device-info/liveFpsSampler';
import {
  clearAllAppLogs,
  getMemoryLogEntries,
  subscribeAppLogs,
} from '@/lib/diagnostics/appLogger';
import {
  requestOpenFloatingDebugDrawer,
  updateFloatingDebugPreferences,
  useFloatingDebugPreferences,
} from '@/lib/diagnostics/debugPreferences';
import {
  copyDiagnosticReportToClipboard,
  exportDiagnosticLogFile,
} from '@/lib/diagnostics/diagnosticExport';
import type { AppLogEntry } from '@/lib/diagnostics/logFormat';
import { countEnabledPerfMonitors } from '@/lib/diagnostics/perfMonitorModel';
import {
  setAllPerfMonitorsEnabled,
  updatePerfMonitorPreferences,
  usePerfMonitorPreferences,
} from '@/lib/diagnostics/perfMonitorPrefs';
import { formatTrafficTotal } from '@/lib/net-speed/speedMetrics';
import {
  getCachedQuickImageCacheUsage,
  measureQuickImageCacheUsageAsync,
} from '@/lib/photo-cull/imageCacheManager';
import {
  getCachedStorageCachePolicy,
  loadStorageCachePolicy,
  subscribeStorageCachePolicy,
} from '@/lib/storage/storageInspector';
import { formatBytesHuman } from '@/lib/storage/storagePolicy';

type CategoryKey =
  | 'all'
  | 'logs'
  | 'build'
  | 'hardware'
  | 'memory'
  | 'battery'
  | 'network'
  | 'display'
  | 'sensors';

type LogFilterKey = 'all' | 'net' | 'action' | 'nav' | 'errors';

const CATEGORIES: Array<{ key: CategoryKey; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'logs', label: '运行日志' },
  { key: 'build', label: '构建溯源' },
  { key: 'hardware', label: '硬件系统' },
  { key: 'memory', label: '内存存储' },
  { key: 'battery', label: '电池散热' },
  { key: 'network', label: '网络网卡' },
  { key: 'display', label: '屏幕显示' },
  { key: 'sensors', label: '传感器实验室' },
];

const LOG_FILTERS: Array<{ key: LogFilterKey; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'net', label: '网络' },
  { key: 'action', label: '操作' },
  { key: 'nav', label: '路由' },
  { key: 'errors', label: '仅异常' },
];

const BATTERY_STATE_LABEL: Record<number, string> = {
  [BatteryState.UNKNOWN]: '未知',
  [BatteryState.UNPLUGGED]: '使用电池中',
  [BatteryState.CHARGING]: '充电中',
  [BatteryState.FULL]: '已充满',
  [BatteryState.NOT_CHARGING]: '未充电',
};

const CHIP_HIT_SLOP = computeMinTouchHitSlop(28);
const FILTER_PILL_HIT_SLOP = computeMinTouchHitSlop(30);
const DRAWER_BTN_HIT_SLOP = computeMinTouchHitSlop(28);

function formatUptime(ms: number): string {
  const totalMinutes = Math.floor(ms / 60000);
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  const hhmm = `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
  return days > 0 ? `${days} 天 ${hhmm}` : hhmm;
}

function getToneColor(tone: 'success' | 'warn' | 'danger' | 'neutral'): string {
  switch (tone) {
    case 'success':
      return AppTheme.success;
    case 'warn':
      return AppTheme.accentWarm;
    case 'danger':
      return AppTheme.danger;
    default:
      return AppTheme.textSecondary;
  }
}

export default function DeviceInfoScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const layout = useResponsiveLayout();

  const [category, setCategory] = useState<CategoryKey>('all');
  const [maskSensitive, setMaskSensitive] = useState(true);
  const [copiedBanner, setCopiedBanner] = useState<string | null>(null);
  const [uptime, setUptime] = useState<string>('—');
  const [ipAddress, setIpAddress] = useState<string | null>(null);
  const [telemetry, setTelemetry] = useState<DeviceTelemetrySnapshot | null>(null);
  const [isFocused, setIsFocused] = useState(true);
  const [isAppActive, setIsAppActive] = useState(() => AppState.currentState === 'active');

  const perfPrefs = usePerfMonitorPreferences();
  const enabledPerfCount = countEnabledPerfMonitors(perfPrefs);
  const [logEntries, setLogEntries] = useState<AppLogEntry[]>(() => getMemoryLogEntries());
  const [logFilter, setLogFilter] = useState<LogFilterKey>('all');
  const [exportBusy, setExportBusy] = useState(false);
  const [storagePolicy, setStoragePolicy] = useState(() => getCachedStorageCachePolicy());
  const [quickCacheUsage, setQuickCacheUsage] = useState(() => getCachedQuickImageCacheUsage());

  const batteryLevel = useBatteryLevel();
  const batteryState = useBatteryState();
  const lowPowerMode = useLowPowerMode();
  const network = useNetworkState();
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback((message: string) => {
    setCopiedBanner(message);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => setCopiedBanner(null), 1800);
  }, []);

  const copyText = useCallback(
    async (label: string, value: string) => {
      await Clipboard.setStringAsync(value);
      if (Platform.OS !== 'web') {
        Haptics.selectionAsync().catch(() => {});
      }
      showToast(`已复制：${label}`);
    },
    [showToast],
  );

  const refreshStaticAndTelemetry = useCallback(async (forceCache = false) => {
    void measureQuickImageCacheUsageAsync({
      force: forceCache,
      maxAgeMs: 15_000,
    }).then((usage) => {
      setQuickCacheUsage((prev) =>
        prev.totalBytes === usage.totalBytes && prev.totalFiles === usage.totalFiles
          ? prev
          : usage,
      );
    });
    Device.getUptimeAsync()
      .then((ms) => setUptime(formatUptime(ms)))
      .catch(() => {});
    getIpAddressAsync()
      .then((ip) => setIpAddress(ip))
      .catch(() => {});
    const snap = await DeviceTelemetry.getSnapshotAsync();
    if (snap) {
      setTelemetry(snap as DeviceTelemetrySnapshot);
    }
  }, []);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => {
      setIsAppActive(next === 'active');
    });
    return () => sub.remove();
  }, []);

  // 进页读取一次；仅在用户主动开启「定时遥测与缓存轮询」且页面聚焦在前台时才启动定时器
  useEffect(() => {
    refreshStaticAndTelemetry(false).catch(() => {});
  }, [refreshStaticAndTelemetry]);

  useEffect(() => {
    if (!perfPrefs.telemetryPollingEnabled || !isFocused || !isAppActive) {
      return;
    }
    const timer = setInterval(() => {
      refreshStaticAndTelemetry(false).catch(() => {});
    }, perfPrefs.telemetryPollingIntervalMs);
    return () => clearInterval(timer);
  }, [
    isAppActive,
    isFocused,
    perfPrefs.telemetryPollingEnabled,
    perfPrefs.telemetryPollingIntervalMs,
    refreshStaticAndTelemetry,
  ]);

  useEffect(() => {
    setLogEntries(getMemoryLogEntries());
    return subscribeAppLogs(() => {
      setLogEntries(getMemoryLogEntries());
    });
  }, []);

  useEffect(() => {
    const unsub = subscribeStorageCachePolicy(setStoragePolicy);
    void loadStorageCachePolicy().then(setStoragePolicy).catch(() => {});
    return unsub;
  }, []);

  useFocusEffect(
    useCallback(() => {
      setIsFocused(true);
      setStoragePolicy(getCachedStorageCachePolicy());
      void measureQuickImageCacheUsageAsync({ maxAgeMs: 15_000 }).then(setQuickCacheUsage);
      return () => setIsFocused(false);
    }, []),
  );

  const floatingDebugPrefs = useFloatingDebugPreferences();
  const isMonitoringActive = isFocused && isAppActive;

  const brand = Device.brand ?? Device.manufacturer ?? '—';
  const modelName = Device.modelName ?? '—';
  const osLabel = `${Device.osName ?? '—'} ${Device.osVersion ?? ''}`.trim();
  const arch = Device.supportedCpuArchitectures?.[0] ?? '—';
  const batteryPercent = batteryLevel >= 0 ? Math.round(batteryLevel * 100) : null;
  const batteryStateLabel = BATTERY_STATE_LABEL[batteryState] ?? '未知';

  const memTotal = telemetry?.memoryTotalBytes ?? Device.totalMemory ?? null;
  const memUsed = telemetry?.memoryUsedBytes ?? null;
  const memRatio =
    memTotal && memUsed && memTotal > 0 ? Math.min(1, memUsed / memTotal) : null;

  const diskTotal = telemetry?.storageTotalBytes ?? null;
  const diskAvail = telemetry?.storageAvailableBytes ?? null;
  const diskUsed =
    diskTotal != null && diskAvail != null ? Math.max(0, diskTotal - diskAvail) : null;
  const diskRatio =
    diskTotal && diskUsed != null && diskTotal > 0
      ? Math.min(1, diskUsed / diskTotal)
      : null;

  const thermal = formatThermalState(telemetry?.thermalState ?? 'unknown');
  const powerWatts = estimateBatteryPowerWatts(
    telemetry?.batteryVoltageMv,
    telemetry?.batteryCurrentMicroAmps,
  );

  const displayIp = maskSensitive ? maskIpAddress(ipAddress) : ipAddress ?? '—';
  const buildProvenance = useMemo(() => getRuntimeBuildProvenance(), []);
  const displayMetroEndpoint = buildProvenance?.metroEndpoint
    ? maskSensitive
      ? maskEndpointIp(buildProvenance.metroEndpoint, maskIpAddress)
      : buildProvenance.metroEndpoint
    : '离线独立包（无 Metro 依赖）';

  const buildCurrentHeaderMarkdown = useCallback(
    () =>
      buildDiagnosticMarkdownReport(
        {
          brand,
          modelName,
          osLabel,
          arch,
          uptimeLabel: uptime,
          batteryPercent,
          batteryStateLabel,
          lowPowerMode,
          networkType: network.type ?? '未知',
          isConnected: Boolean(network.isConnected),
          isInternetReachable: Boolean(network.isInternetReachable),
          ipAddress,
          liveFps: perfPrefs.liveFpsEnabled ? getLastSampledLiveFps() : null,
          telemetry,
          buildProvenance,
        },
        maskSensitive,
      ),
    [
      arch,
      batteryPercent,
      batteryStateLabel,
      brand,
      buildProvenance,
      ipAddress,
      lowPowerMode,
      modelName,
      maskSensitive,
      network.isConnected,
      network.isInternetReachable,
      network.type,
      osLabel,
      perfPrefs.liveFpsEnabled,
      telemetry,
      uptime,
    ],
  );

  const handleCopyReport = async () => {
    const md = buildCurrentHeaderMarkdown();
    const res = await copyDiagnosticReportToClipboard({
      customHeaderMarkdown: md,
      maskSensitive,
    });
    if (Platform.OS !== 'web') {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    }
    showToast(`已复制诊断报告（含 ${res.entryCount} 条运行日志）`);
  };

  const handleExportLogs = async () => {
    if (exportBusy) return;
    setExportBusy(true);
    try {
      const md = buildCurrentHeaderMarkdown();
      const res = await exportDiagnosticLogFile({
        customHeaderMarkdown: md,
        maskSensitive,
      });
      if (Platform.OS !== 'web') {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      }
      showToast(
        res.shared
          ? `已调起系统分享：${res.fileName}`
          : `已准备诊断日志（${res.entryCount} 条）`,
      );
    } finally {
      setExportBusy(false);
    }
  };

  const handleClearLogs = async () => {
    await clearAllAppLogs();
    if (Platform.OS !== 'web') {
      Haptics.selectionAsync().catch(() => {});
    }
    showToast('已清空本地运行日志');
  };

  const logStats = useMemo(() => {
    let errorCount = 0;
    let warnCount = 0;
    for (const item of logEntries) {
      if (item.level === 'error') errorCount += 1;
      else if (item.level === 'warn') warnCount += 1;
    }
    return { total: logEntries.length, errorCount, warnCount };
  }, [logEntries]);

  const filteredLogEntries = useMemo(() => {
    const reversed = [...logEntries].reverse();
    const filtered = reversed.filter((entry) => {
      if (logFilter === 'all') return true;
      if (logFilter === 'errors') return entry.level === 'error' || entry.level === 'warn';
      if (logFilter === 'nav') return entry.channel === 'nav' || entry.channel === 'lifecycle';
      return entry.channel === logFilter;
    });
    return filtered.slice(0, 40);
  }, [logEntries, logFilter]);

  const shouldShow = (key: Exclude<CategoryKey, 'all'>) =>
    category === 'all' || category === key;

  return (
    <View style={styles.root}>
      <Stack.Screen options={{ headerShown: false }} />
      <ScreenHeader
        title="设备信息中心"
        onBack={() => safeNavigateBack()}
        rightSlot={
          <Pressable
            style={({ pressed }) => [styles.headerIconBtn, pressed && { opacity: 0.78 }]}
            onPress={() => router.push('/settings' as Href)}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="打开全局设置"
          >
            <Ionicons name="settings-outline" size={20} color={AppTheme.textPrimary} />
          </Pressable>
        }
      />

      {/* 顶部工具栏 */}
      <ResponsiveContainer maxWidth={1080}>
        <View style={styles.toolbar}>
          <Pressable
            style={({ pressed }) => [
              styles.toolChip,
              maskSensitive && styles.toolChipActive,
              pressed && styles.pressed,
            ]}
            hitSlop={CHIP_HIT_SLOP}
            accessibilityRole="button"
            accessibilityState={{ selected: maskSensitive }}
            onPress={() => setMaskSensitive((prev) => !prev)}>
            <Ionicons
              name={maskSensitive ? 'eye-off-outline' : 'eye-outline'}
              size={14}
              color={maskSensitive ? AppTheme.accent : AppTheme.textSecondary}
            />
            <Text
              style={[
                styles.toolChipText,
                maskSensitive && styles.toolChipTextActive,
              ]}>
              {maskSensitive ? 'IP 已脱敏' : '显示完整 IP'}
            </Text>
          </Pressable>

          <View style={styles.toolbarRight}>
            <Pressable
              style={({ pressed }) => [styles.toolChip, pressed && styles.pressed]}
              hitSlop={CHIP_HIT_SLOP}
              accessibilityRole="button"
              onPress={() => refreshStaticAndTelemetry(true).catch(() => {})}>
              <Ionicons name="refresh-outline" size={14} color={AppTheme.textSecondary} />
              <Text style={styles.toolChipText}>刷新</Text>
            </Pressable>

            <Pressable
              style={({ pressed }) => [styles.toolChip, pressed && styles.pressed]}
              hitSlop={CHIP_HIT_SLOP}
              accessibilityRole="button"
              onPress={() => void handleExportLogs()}>
              <Ionicons name="share-outline" size={14} color={AppTheme.accentWarm} />
              <Text style={[styles.toolChipText, { color: AppTheme.accentWarm }]}>
                {exportBusy ? '准备中' : '导出日志'}
              </Text>
            </Pressable>

            <Pressable
              style={({ pressed }) => [styles.reportButton, pressed && styles.pressed]}
              hitSlop={CHIP_HIT_SLOP}
              accessibilityRole="button"
              onPress={() => void handleCopyReport()}>
              <Ionicons name="copy-outline" size={14} color={DesignTokens.text.onBright} />
              <Text style={styles.reportButtonText}>复制报告</Text>
            </Pressable>
          </View>
        </View>

        {copiedBanner ? (
          <View style={styles.toastBanner}>
            <Text style={styles.toastText}>{copiedBanner}</Text>
          </View>
        ) : (
          <View style={styles.copyHintRow}>
            <Ionicons name="copy-outline" size={12} color={DesignTokens.text.tertiary} />
            <Text style={styles.copyHintText}>
              轻点任意参数或网卡行即可复制（支持 IP 隐私脱敏与导出 Markdown 诊断报告）
            </Text>
          </View>
        )}
      </ResponsiveContainer>

      <ScrollView
        contentContainerStyle={[
          styles.content,
          { paddingBottom: insets.bottom + 32 },
        ]}
        showsVerticalScrollIndicator={false}>
        <ResponsiveContainer maxWidth={1080} style={styles.responsiveBody}>
        {/* 四宫格实时概览仪表盘 */}
        <View style={[styles.dashboardGrid, layout.isExpanded && styles.dashboardGridExpanded]}>
          <DashTile
            title="运行内存"
            primary={
              memRatio != null
                ? `${Math.round(memRatio * 100)}%`
                : formatStorageOrMemoryBytes(memTotal)
            }
            secondary={
              memUsed != null && memTotal != null
                ? `${formatStorageOrMemoryBytes(memUsed)} / ${formatStorageOrMemoryBytes(memTotal)}`
                : '总内存'
            }
            ratio={memRatio}
            barColor={AppTheme.accent}
            expanded={layout.isExpanded}
          />
          <DashTile
            title="内部存储"
            primary={
              diskAvail != null ? `余 ${formatStorageOrMemoryBytes(diskAvail)}` : '—'
            }
            secondary={
              diskTotal != null
                ? `总容量 ${formatStorageOrMemoryBytes(diskTotal)}`
                : '需原生遥测'
            }
            ratio={diskRatio}
            barColor={AppTheme.accentWarm}
            expanded={layout.isExpanded}
          />
          <DashTile
            title="电池与散热"
            primary={batteryPercent != null ? `${batteryPercent}%` : '—'}
            secondary={`${thermal.label}${
              telemetry?.batteryTemperatureC != null
                ? ` · ${telemetry.batteryTemperatureC.toFixed(1)}°C`
                : ''
            }${powerWatts != null ? ` · ${powerWatts}W` : ''}`}
            ratio={batteryPercent != null ? batteryPercent / 100 : null}
            barColor={getToneColor(thermal.tone)}
            expanded={layout.isExpanded}
          />
          <LiveFpsDashTile
            active={isMonitoringActive}
            enabled={perfPrefs.liveFpsEnabled}
            maxRefreshRateHz={telemetry?.maxRefreshRateHz}
            expanded={layout.isExpanded}
            onPress={() =>
              void updatePerfMonitorPreferences({ liveFpsEnabled: !perfPrefs.liveFpsEnabled })
            }
          />
        </View>

        {/* 按需性能监控快捷开关栏 */}
        <View style={styles.perfBarCard}>
          <View style={styles.perfBarHeader}>
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={styles.perfBarTitle}>
                性能监控（默认关闭 · 已开 {enabledPerfCount}/3）
              </Text>
              <Text style={styles.perfBarDesc}>
                高开销采样默认休眠，仅在排查卡顿或硬件状态时按需打开；全局设置与调试台可同步控制。
              </Text>
            </View>
            <Pressable
              style={({ pressed }) => [
                styles.toolChip,
                enabledPerfCount > 0 && styles.toolChipActive,
                pressed && styles.pressed,
              ]}
              hitSlop={CHIP_HIT_SLOP}
              accessibilityRole="button"
              accessibilityState={{ selected: enabledPerfCount > 0 }}
              onPress={() => void setAllPerfMonitorsEnabled(enabledPerfCount === 0)}
            >
              <Ionicons
                name={enabledPerfCount > 0 ? 'pause-outline' : 'play-outline'}
                size={13}
                color={enabledPerfCount > 0 ? AppTheme.accent : AppTheme.textSecondary}
              />
              <Text
                style={[
                  styles.toolChipText,
                  enabledPerfCount > 0 && styles.toolChipTextActive,
                ]}
              >
                {enabledPerfCount > 0 ? '全关' : '全开'}
              </Text>
            </Pressable>
          </View>
          <View style={styles.perfChipRow}>
            <Pressable
              style={({ pressed }) => [
                styles.toolChip,
                perfPrefs.liveFpsEnabled && styles.toolChipActive,
                pressed && styles.pressed,
              ]}
              hitSlop={CHIP_HIT_SLOP}
              accessibilityRole="button"
              accessibilityState={{ selected: perfPrefs.liveFpsEnabled }}
              onPress={() =>
                void updatePerfMonitorPreferences({ liveFpsEnabled: !perfPrefs.liveFpsEnabled })
              }
            >
              <Ionicons
                name="speedometer-outline"
                size={13}
                color={perfPrefs.liveFpsEnabled ? AppTheme.accent : AppTheme.textSecondary}
              />
              <Text
                style={[
                  styles.toolChipText,
                  perfPrefs.liveFpsEnabled && styles.toolChipTextActive,
                ]}
              >
                实时 FPS {perfPrefs.liveFpsEnabled ? '开' : '关'}
              </Text>
            </Pressable>

            <Pressable
              style={({ pressed }) => [
                styles.toolChip,
                perfPrefs.liveSensorsEnabled && styles.toolChipActive,
                pressed && styles.pressed,
              ]}
              hitSlop={CHIP_HIT_SLOP}
              accessibilityRole="button"
              accessibilityState={{ selected: perfPrefs.liveSensorsEnabled }}
              onPress={() =>
                void updatePerfMonitorPreferences({
                  liveSensorsEnabled: !perfPrefs.liveSensorsEnabled,
                })
              }
            >
              <Ionicons
                name="compass-outline"
                size={13}
                color={perfPrefs.liveSensorsEnabled ? AppTheme.accent : AppTheme.textSecondary}
              />
              <Text
                style={[
                  styles.toolChipText,
                  perfPrefs.liveSensorsEnabled && styles.toolChipTextActive,
                ]}
              >
                传感器 {perfPrefs.liveSensorsEnabled ? `${perfPrefs.sensorIntervalMs}ms` : '关'}
              </Text>
            </Pressable>

            <Pressable
              style={({ pressed }) => [
                styles.toolChip,
                perfPrefs.telemetryPollingEnabled && styles.toolChipActive,
                pressed && styles.pressed,
              ]}
              hitSlop={CHIP_HIT_SLOP}
              accessibilityRole="button"
              accessibilityState={{ selected: perfPrefs.telemetryPollingEnabled }}
              onPress={() =>
                void updatePerfMonitorPreferences({
                  telemetryPollingEnabled: !perfPrefs.telemetryPollingEnabled,
                })
              }
            >
              <Ionicons
                name="pulse-outline"
                size={13}
                color={
                  perfPrefs.telemetryPollingEnabled ? AppTheme.accent : AppTheme.textSecondary
                }
              />
              <Text
                style={[
                  styles.toolChipText,
                  perfPrefs.telemetryPollingEnabled && styles.toolChipTextActive,
                ]}
              >
                定时轮询{' '}
                {perfPrefs.telemetryPollingEnabled
                  ? `${perfPrefs.telemetryPollingIntervalMs / 1000}s`
                  : '关'}
              </Text>
            </Pressable>
          </View>
        </View>

        {/* 分类过滤胶囊栏 */}
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.filterBar}>
          {CATEGORIES.map((item) => {
            const selected = category === item.key;
            return (
              <Pressable
                key={item.key}
                style={({ pressed }) => [
                  styles.filterPill,
                  selected && styles.filterPillActive,
                  pressed && styles.pressed,
                ]}
                hitSlop={FILTER_PILL_HIT_SLOP}
                accessibilityRole="button"
                accessibilityState={{ selected }}
                onPress={() => setCategory(item.key)}>
                <Text
                  style={[
                    styles.filterPillText,
                    selected && styles.filterPillTextActive,
                  ]}>
                  {item.label}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>

        {shouldShow('logs') ? (
          <Section title="运行诊断日志中心（全链路自动脱敏）">
            <View style={styles.card}>
              <View style={styles.logSummaryHeader}>
                <View style={{ flex: 1, gap: 3 }}>
                  <Text style={styles.logSummaryTitle}>
                    已采集 {logStats.total} 条 · 异常 {logStats.errorCount} / 告警 {logStats.warnCount}
                  </Text>
                  <Text style={styles.logSummaryDesc}>
                    涵盖脱敏后的 NAS 网络请求、关键操作、页面路由与前后台状态；密码、OTP、_sid、passphrase 绝不落盘。
                  </Text>
                </View>
              </View>

              <View style={styles.floatingToggleRow}>
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={styles.floatingToggleTitle}>全局悬浮调试胶囊</Text>
                  <Text style={styles.logSummaryDesc}>
                    开启后全局常驻贴边悬浮，并隐藏各页面报错条冗余导出按钮
                  </Text>
                </View>
                <Pressable
                  style={({ pressed }) => [styles.openDrawerBtn, pressed && styles.pressed]}
                  hitSlop={DRAWER_BTN_HIT_SLOP}
                  accessibilityRole="button"
                  onPress={() => {
                    if (!floatingDebugPrefs.enabled) {
                      void updateFloatingDebugPreferences({ enabled: true }).then(() =>
                        requestOpenFloatingDebugDrawer(),
                      );
                    } else {
                      requestOpenFloatingDebugDrawer();
                    }
                  }}
                >
                  <Text style={styles.openDrawerBtnText}>打开调试台</Text>
                </Pressable>
                <Switch
                  value={floatingDebugPrefs.enabled}
                  onValueChange={(next) => void updateFloatingDebugPreferences({ enabled: next })}
                  trackColor={{ false: AppTheme.border, true: AppTheme.accent }}
                />
              </View>

              <View style={styles.logActionBar}>
                <Pressable
                  style={styles.logPrimaryBtn}
                  onPress={() => void handleExportLogs()}
                  disabled={exportBusy}
                >
                  <Ionicons name="share-outline" size={14} color={AppTheme.background} />
                  <Text style={styles.logPrimaryBtnText}>
                    {exportBusy ? '正在导出...' : '导出日志文件'}
                  </Text>
                </Pressable>
                <Pressable
                  style={styles.logSecondaryBtn}
                  onPress={() => void handleCopyReport()}
                >
                  <Ionicons name="copy-outline" size={14} color={AppTheme.accent} />
                  <Text style={styles.logSecondaryBtnText}>复制诊断报告</Text>
                </Pressable>
                <Pressable
                  style={styles.logDangerBtn}
                  onPress={() => void handleClearLogs()}
                >
                  <Ionicons name="trash-outline" size={14} color={AppTheme.danger} />
                  <Text style={styles.logDangerBtnText}>清空</Text>
                </Pressable>
              </View>

              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.logFilterRow}
              >
                {LOG_FILTERS.map((f) => {
                  const active = logFilter === f.key;
                  return (
                    <Pressable
                      key={f.key}
                      onPress={() => setLogFilter(f.key)}
                      style={[styles.logFilterChip, active && styles.logFilterChipActive]}
                    >
                      <Text
                        style={[
                          styles.logFilterText,
                          active && styles.logFilterTextActive,
                        ]}
                      >
                        {f.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </ScrollView>

              {filteredLogEntries.length === 0 ? (
                <View style={styles.logEmptyBox}>
                  <Text style={styles.logEmptyText}>当前筛选条件下暂无运行日志</Text>
                </View>
              ) : (
                <View style={styles.logListWrap}>
                  {filteredLogEntries.map((item) => {
                    const levelColor =
                      item.level === 'error'
                        ? AppTheme.danger
                        : item.level === 'warn'
                          ? AppTheme.accentWarm
                          : AppTheme.success;
                    return (
                      <Pressable
                        key={`${item.seq}-${item.ts}`}
                        style={({ pressed }) => [
                          styles.logEntryCard,
                          pressed && styles.copyPressedBg,
                        ]}
                        accessibilityRole="button"
                        accessibilityLabel={`复制日志 ${item.event}`}
                        onPress={() => copyText(item.event, JSON.stringify(item, null, 2))}
                      >
                        <View style={styles.logEntryTop}>
                          <Text style={[styles.logLevelBadge, { color: levelColor }]}>
                            {item.level.toUpperCase()}
                          </Text>
                          <Text style={styles.logEventText} numberOfLines={1}>
                            {item.channel} · {item.event}
                          </Text>
                          <Text style={styles.logTimeText}>
                            {item.iso.slice(11, 19)}
                            {item.durationMs !== undefined ? ` · ${item.durationMs}ms` : ''}
                          </Text>
                          <Ionicons
                            name="copy-outline"
                            size={12}
                            color={DesignTokens.text.tertiary}
                            style={styles.copyIcon}
                          />
                        </View>
                        <Text style={styles.logMsgText} numberOfLines={2}>
                          {item.message}
                          {item.repeatCount && item.repeatCount > 1 ? ` (×${item.repeatCount})` : ''}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              )}
            </View>
          </Section>
        ) : null}

        {shouldShow('build') && buildProvenance ? (
          <Section title="构建溯源与调试图标">
            <View style={styles.card}>
              <View style={styles.provenanceHeader}>
                <DebugIconPreview provenance={buildProvenance} size={104} />
                <View style={styles.provenanceSummary}>
                  <Text style={styles.provenanceBadgeTitle}>
                    {buildProvenance.variant === 'release'
                      ? 'Release 离线包'
                      : 'Debug 开发包'}{' '}
                    · {buildProvenance.platform.toUpperCase()}
                  </Text>
                  <Text style={styles.provenanceMeta}>
                    桌面图标同步承载 7 行构建诊断信息，可在主屏直接核对当前包来源。
                  </Text>
                  <Text
                    style={[
                      styles.provenanceStateTag,
                      {
                        color: buildProvenance.dirty
                          ? AppTheme.accentWarm
                          : AppTheme.success,
                      },
                    ]}
                  >
                    {buildProvenance.dirty
                      ? `工作区含未提交改动 (+${buildProvenance.dirtyCount})`
                      : '工作区干净 · 与提交一致'}
                  </Text>
                </View>
              </View>
              <InfoRow
                label="Bundle / Package ID"
                value={
                  buildProvenance.platform === 'ios'
                    ? buildProvenance.bundleId
                    : buildProvenance.androidPackage
                }
                onCopy={copyText}
              />
              <InfoRow
                label="构建类型与引擎"
                value={`${buildProvenance.variant === 'release' ? 'Release 离线 JS' : 'Debug Metro'} · ${buildProvenance.target} · v${buildProvenance.version}${buildProvenance.buildNumber ? `#${buildProvenance.buildNumber}` : ''}`}
                onCopy={copyText}
              />
              <InfoRow
                label="Git 分支与远端同步"
                value={`${buildProvenance.branch} (${
                  buildProvenance.ahead === 0 && buildProvenance.behind === 0
                    ? '已同步'
                    : `↑${buildProvenance.ahead} ↓${buildProvenance.behind}`
                }${buildProvenance.worktreeTag ? ` · ${buildProvenance.worktreeTag}` : ''})`}
                onCopy={copyText}
              />
              <InfoRow
                label="Commit 与未提交改动"
                value={`${buildProvenance.commit.slice(0, 10)}${buildProvenance.dirty ? ` (+${buildProvenance.dirtyCount})` : ''}`}
                valueColor={buildProvenance.dirty ? AppTheme.accentWarm : AppTheme.textPrimary}
                onCopy={copyText}
              />
              <InfoRow
                label="Metro 调试端点"
                value={displayMetroEndpoint}
                onCopy={copyText}
              />
              {buildProvenance.note ? (
                <InfoRow
                  label="自定义备注"
                  value={buildProvenance.note}
                  valueColor="#FDE68A"
                  onCopy={copyText}
                />
              ) : null}
              <InfoRow
                label="构建时间（北京时间）"
                value={`${buildProvenance.builtAtShort}${buildProvenance.builtAt ? ` (${buildProvenance.builtAt})` : ''}`}
                onCopy={copyText}
                last
              />
            </View>
          </Section>
        ) : null}

        {shouldShow('hardware') ? (
          <Section title="硬件与系统">
            <View style={styles.card}>
              <InfoRow label="品牌 / 型号" value={`${brand} ${modelName}`.trim()} onCopy={copyText} />
              <InfoRow label="底层硬件代号" value={telemetry?.deviceModelId ?? telemetry?.board ?? '—'} onCopy={copyText} />
              <InfoRow
                label="芯片 / 架构"
                value={
                  [telemetry?.socManufacturer, telemetry?.socModel, arch]
                    .filter((x) => x && x !== '—')
                    .join(' · ') || '—'
                }
                onCopy={copyText}
              />
              <InfoRow
                label="CPU 核心"
                value={
                  telemetry?.cpuCount != null
                    ? `${telemetry.activeCpuCount ?? telemetry.cpuCount} 活跃 / ${telemetry.cpuCount} 核心`
                    : '—'
                }
                onCopy={copyText}
              />
              {telemetry?.cpuFrequenciesKhz && telemetry.cpuFrequenciesKhz.length > 0 ? (
                <InfoRow
                  label="核心实时主频"
                  value={telemetry.cpuFrequenciesKhz
                    .slice(0, 8)
                    .map((khz) => `${Math.round(khz / 1000)}MHz`)
                    .join(' · ')}
                  onCopy={copyText}
                />
              ) : null}
              <InfoRow label="操作系统" value={osLabel} onCopy={copyText} />
              <InfoRow label="开机运行时长" value={uptime} onCopy={copyText} />
              <InfoRow
                label="热状态评级"
                value={`${thermal.label} · ${thermal.detail}`}
                valueColor={getToneColor(thermal.tone)}
                onCopy={copyText}
                last
              />
            </View>
          </Section>
        ) : null}

        {shouldShow('memory') ? (
          <Section title="内存与存储分布">
            <View style={styles.card}>
              <InfoRow
                label="物理内存"
                value={`${formatStorageOrMemoryBytes(memUsed)} 已用 / ${formatStorageOrMemoryBytes(memTotal)}`}
                onCopy={copyText}
              />
              <InfoRow
                label="可用内存"
                value={formatStorageOrMemoryBytes(telemetry?.memoryAvailableBytes)}
                onCopy={copyText}
              />
              {telemetry?.memoryActiveBytes != null ? (
                <InfoRow
                  label="Mach 分布 (Active / Wired / 压缩)"
                  value={`${formatStorageOrMemoryBytes(telemetry.memoryActiveBytes)} / ${formatStorageOrMemoryBytes(telemetry.memoryWiredBytes)} / ${formatStorageOrMemoryBytes(telemetry.memoryCompressedBytes)}`}
                  onCopy={copyText}
                />
              ) : null}
              <InfoRow
                label="本 App 可用余量"
                value={formatStorageOrMemoryBytes(telemetry?.appAvailableMemoryBytes)}
                onCopy={copyText}
              />
              <InfoRow
                label="存储空间"
                value={`可用 ${formatStorageOrMemoryBytes(diskAvail)} / 总计 ${formatStorageOrMemoryBytes(diskTotal)}`}
                onCopy={copyText}
                last
              />
            </View>

            <Pressable
              style={({ pressed }) => [
                styles.storageCenterCard,
                pressed && { opacity: 0.8 },
              ]}
              accessibilityRole="button"
              accessibilityLabel="打开应用本地存储与缓存治理"
              onPress={() => router.push('/tools/storage-center' as Href)}
            >
              <View style={styles.storageCenterIconBox}>
                <Ionicons name="layers-outline" size={18} color={AppTheme.success} />
              </View>
              <View style={styles.storageCenterTextCol}>
                <Text style={styles.storageCenterTitle}>应用本地存储与缓存治理</Text>
                <Text style={styles.storageCenterSub} numberOfLines={1}>
                  {Platform.OS !== 'web'
                    ? `图片缓存 ${formatBytesHuman(quickCacheUsage.totalBytes)} / 上限 ${storagePolicy.maxImageCacheMb} MB · ${quickCacheUsage.totalFiles} 个文件`
                    : '沙盒目录、键值存储透视与 L1–L3 分级清理'}
                </Text>
              </View>
              <Ionicons name="chevron-forward" size={16} color={AppTheme.textSecondary} />
            </Pressable>
          </Section>
        ) : null}

        {shouldShow('battery') ? (
          <Section title="电池与电源遥测">
            <View style={styles.card}>
              <InfoRow
                label="剩余电量"
                value={batteryPercent != null ? `${batteryPercent}% · ${batteryStateLabel}` : '不可用'}
                onCopy={copyText}
              />
              <InfoRow
                label="低电量模式"
                value={lowPowerMode ? '已开启' : '关闭'}
                onCopy={copyText}
              />
              <InfoRow
                label="电池温度"
                value={
                  telemetry?.batteryTemperatureC != null
                    ? `${telemetry.batteryTemperatureC.toFixed(1)} °C`
                    : 'iOS 未开放电芯温度'
                }
                onCopy={copyText}
              />
              <InfoRow
                label="电压 / 估算功率"
                value={
                  telemetry?.batteryVoltageMv != null
                    ? `${telemetry.batteryVoltageMv} mV${powerWatts != null ? ` · ${powerWatts} W` : ''}`
                    : '—'
                }
                onCopy={copyText}
              />
              <InfoRow
                label="健康度 / 供电方式"
                value={
                  [telemetry?.batteryHealth, telemetry?.batteryTechnology, telemetry?.batteryPlugged]
                    .filter(Boolean)
                    .join(' · ') || batteryStateLabel
                }
                onCopy={copyText}
                last
              />
            </View>
          </Section>
        ) : null}

        {shouldShow('display') ? (
          <Section title="屏幕与刷新率">
            <View style={styles.card}>
              <InfoRow
                label="原生像素分辨率"
                value={
                  telemetry?.screenWidthPx && telemetry?.screenHeightPx
                    ? `${telemetry.screenWidthPx} × ${telemetry.screenHeightPx} px`
                    : '—'
                }
                onCopy={copyText}
              />
              <InfoRow
                label="屏幕缩放倍率"
                value={telemetry?.screenScale != null ? `${telemetry.screenScale}x` : '—'}
                onCopy={copyText}
              />
              <InfoRow
                label="屏幕最高刷新率"
                value={telemetry?.maxRefreshRateHz != null ? `${Math.round(telemetry.maxRefreshRateHz)} Hz` : '—'}
                onCopy={copyText}
              />
              <LiveFpsValueRow
                active={isMonitoringActive}
                enabled={perfPrefs.liveFpsEnabled}
                onCopy={copyText}
              />
            </View>
          </Section>
        ) : null}

        {shouldShow('network') ? (
          <Section title="网络状态与网卡接口表">
            <View style={styles.card}>
              <InfoRow label="主网络类型" value={network.type ?? '未知'} onCopy={copyText} />
              <InfoRow
                label="连通性"
                value={`连接：${network.isConnected ? '是' : '否'} · 公网：${network.isInternetReachable ? '可达' : '未确认'}`}
                onCopy={copyText}
              />
              <InfoRow
                label="VPN 隧道"
                value={telemetry?.vpnActive ? '检测到活跃隧道 (utun/tun)' : '未检测到'}
                valueColor={telemetry?.vpnActive ? AppTheme.accentWarm : AppTheme.textPrimary}
                onCopy={copyText}
              />
              <InfoRow
                label="当前 IP 地址"
                value={displayIp}
                onCopy={copyText}
                last={!telemetry?.interfaces || telemetry.interfaces.length === 0}
              />

              {telemetry?.interfaces && telemetry.interfaces.length > 0 ? (
                <View style={styles.ifaceListWrap}>
                  {telemetry.interfaces.map((iface) => {
                    const v4 = maskSensitive ? maskIpAddress(iface.ipv4) : iface.ipv4;
                    const v6 = maskSensitive ? maskIpAddress(iface.ipv6) : iface.ipv6;
                    return (
                      <Pressable
                        key={iface.name}
                        style={({ pressed }) => [
                          styles.ifaceCard,
                          pressed && styles.copyPressedBg,
                        ]}
                        accessibilityRole="button"
                        accessibilityLabel={`复制网卡信息 ${iface.name}`}
                        onPress={() =>
                          copyText(
                            iface.name,
                            `${iface.name} (${iface.kind}) IPv4=${v4 ?? '—'} MTU=${iface.mtu ?? '—'}`,
                          )
                        }>
                        <View style={styles.ifaceTop}>
                          <Text style={styles.ifaceName}>
                            {iface.name} · {iface.kind.toUpperCase()}
                          </Text>
                          <View style={styles.ifaceRightMeta}>
                            <Text
                              style={[
                                styles.ifaceState,
                                { color: iface.up ? AppTheme.success : AppTheme.textSecondary },
                              ]}>
                              {iface.up ? 'UP' : 'DOWN'}
                              {iface.mtu ? ` · MTU ${iface.mtu}` : ''}
                            </Text>
                            <Ionicons
                              name="copy-outline"
                              size={12}
                              color={DesignTokens.text.tertiary}
                              style={styles.copyIcon}
                            />
                          </View>
                        </View>
                        {v4 ? <Text style={styles.ifaceAddr}>IPv4: {v4}{iface.netmask ? ` (${iface.netmask})` : ''}</Text> : null}
                        {v6 ? <Text style={styles.ifaceAddr}>IPv6: {v6}</Text> : null}
                        {iface.rxBytes != null || iface.txBytes != null ? (
                          <Text style={styles.ifaceAddr}>
                            累计流量: ↓ {formatTrafficTotal(iface.rxBytes ?? 0)} / ↑{' '}
                            {formatTrafficTotal(iface.txBytes ?? 0)}
                          </Text>
                        ) : null}
                      </Pressable>
                    );
                  })}
                </View>
              ) : null}
            </View>
          </Section>
        ) : null}

        {shouldShow('sensors') ? (
          <SensorLabSection
            enabled={perfPrefs.liveSensorsEnabled}
            active={isMonitoringActive}
            intervalMs={perfPrefs.sensorIntervalMs}
            onToggleEnabled={(next) =>
              void updatePerfMonitorPreferences({ liveSensorsEnabled: next })
            }
            onChangeInterval={(next) =>
              void updatePerfMonitorPreferences({ sensorIntervalMs: next })
            }
          />
        ) : null}
        </ResponsiveContainer>
      </ScrollView>
    </View>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <View style={styles.section}>
      <SectionHeader title={title} />
      {children}
    </View>
  );
}

function DashTile({
  title,
  primary,
  secondary,
  ratio,
  barColor,
  expanded,
}: {
  title: string;
  primary: string;
  secondary: string;
  ratio: number | null;
  barColor: string;
  expanded?: boolean;
}) {
  return (
    <View style={[styles.dashTile, expanded && styles.dashTileExpanded]}>
      <Text style={styles.dashTitle}>{title}</Text>
      <Text style={styles.dashPrimary} numberOfLines={1}>
        {primary}
      </Text>
      <Text style={styles.dashSecondary} numberOfLines={1}>
        {secondary}
      </Text>
      <View style={styles.dashBarTrack}>
        <View
          style={[
            styles.dashBarFill,
            {
              width: ratio != null ? `${Math.max(4, Math.round(ratio * 100))}%` : '0%',
              backgroundColor: barColor,
            },
          ]}
        />
      </View>
    </View>
  );
}

const InfoRow = React.memo(function InfoRow({
  label,
  value,
  valueColor,
  onCopy,
  last,
}: {
  label: string;
  value: string;
  valueColor?: string;
  onCopy: (label: string, value: string) => void;
  last?: boolean;
}) {
  return (
    <Pressable
      style={({ pressed }) => [
        styles.infoRow,
        !last && styles.infoRowBorder,
        pressed && styles.copyPressedBg,
      ]}
      accessibilityRole="button"
      accessibilityLabel={`复制${label}：${value}`}
      onPress={() => onCopy(label, value)}>
      <Text style={styles.infoLabel}>{label}</Text>
      <View style={styles.infoValueGroup}>
        <Text
          style={[styles.infoValue, valueColor ? { color: valueColor } : null]}
          numberOfLines={2}>
          {value}
        </Text>
        <Ionicons
          name="copy-outline"
          size={13}
          color={DesignTokens.text.tertiary}
          style={styles.copyIcon}
        />
      </View>
    </Pressable>
  );
});

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: AppTheme.background,
  },
  headerIconBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: AppTheme.surface,
  },
  toolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: AppLayout.screenPaddingX,
    paddingBottom: 10,
  },
  toolbarRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  pressed: {
    opacity: DesignTokens.interactive.pressedOpacity,
  },
  copyPressedBg: {
    backgroundColor: DesignTokens.interactive.rowPressedBg,
  },
  copyIcon: {
    opacity: 0.72,
  },
  toolChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: DesignTokens.radius.pill,
    backgroundColor: DesignTokens.interactive.pillIdleBg,
    borderWidth: 1,
    borderColor: DesignTokens.interactive.pillIdleBorder,
  },
  toolChipActive: {
    borderColor: DesignTokens.interactive.pillActiveBorder,
    backgroundColor: DesignTokens.interactive.pillActiveBg,
  },
  toolChipText: {
    color: DesignTokens.interactive.pillIdleFg,
    fontSize: 12,
    fontWeight: '600',
  },
  toolChipTextActive: {
    color: DesignTokens.interactive.pillActiveFg,
  },
  reportButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: DesignTokens.radius.pill,
    backgroundColor: AppTheme.accent,
  },
  reportButtonText: {
    color: DesignTokens.text.onBright,
    fontSize: 12,
    fontWeight: '700',
  },
  toastBanner: {
    marginHorizontal: AppLayout.screenPaddingX,
    marginBottom: 8,
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderRadius: 10,
    backgroundColor: 'rgba(74, 222, 128, 0.16)',
    borderWidth: 1,
    borderColor: AppTheme.success,
  },
  toastText: {
    color: AppTheme.success,
    fontSize: 12,
    fontWeight: '600',
    textAlign: 'center',
  },
  copyHintRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    marginHorizontal: AppLayout.screenPaddingX,
    marginBottom: 8,
  },
  copyHintText: {
    flexShrink: 1,
    color: DesignTokens.text.tertiary,
    fontSize: 11,
    lineHeight: 15,
    textAlign: 'center',
  },
  content: {
    paddingTop: 4,
    paddingHorizontal: AppLayout.screenPaddingX,
  },
  responsiveBody: {
    gap: 18,
  },
  dashboardGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  dashboardGridExpanded: {
    flexWrap: 'nowrap',
  },
  dashTile: {
    width: '48.4%',
    flexGrow: 1,
    flexBasis: 190,
    padding: 13,
    borderRadius: AppLayout.cardRadius,
    backgroundColor: DesignTokens.surface.recessed,
    borderWidth: 1,
    borderColor: DesignTokens.readOnly.recessedBorder,
    gap: 5,
  },
  dashTileExpanded: {
    width: undefined,
    flex: 1,
    flexBasis: 0,
    flexShrink: 1,
    minWidth: 0,
  },
  dashTitle: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontWeight: '600',
  },
  dashPrimary: {
    color: AppTheme.textPrimary,
    fontSize: 20,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  dashSecondary: {
    color: AppTheme.textSecondary,
    fontSize: 11,
  },
  dashBarTrack: {
    height: 4,
    borderRadius: 2,
    backgroundColor: AppTheme.surfaceElevated,
    overflow: 'hidden',
    marginTop: 2,
  },
  dashBarFill: {
    height: '100%',
    borderRadius: 2,
  },
  filterBar: {
    gap: 8,
    paddingVertical: 2,
  },
  filterPill: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
    backgroundColor: AppTheme.surface,
    borderWidth: 1,
    borderColor: AppTheme.border,
  },
  filterPillActive: {
    backgroundColor: 'rgba(77, 163, 255, 0.16)',
    borderColor: AppTheme.accent,
  },
  filterPillText: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    fontWeight: '600',
  },
  filterPillTextActive: {
    color: AppTheme.accent,
  },
  section: {
    gap: 10,
  },
  provenanceHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    padding: 12,
    borderBottomWidth: 1,
    borderBottomColor: AppTheme.border,
  },
  provenanceSummary: {
    flex: 1,
    gap: 5,
  },
  provenanceBadgeTitle: {
    color: AppTheme.textPrimary,
    fontSize: 15,
    fontWeight: '700',
  },
  provenanceMeta: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    lineHeight: 17,
  },
  provenanceStateTag: {
    fontSize: 11,
    fontWeight: '700',
    marginTop: 2,
  },
  card: {
    backgroundColor: AppTheme.surface,
    borderRadius: AppLayout.cardRadius,
    borderWidth: 1,
    borderColor: AppTheme.border,
    overflow: 'hidden',
    padding: 4,
  },
  infoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 12,
    paddingHorizontal: 12,
    gap: 12,
  },
  infoRowBorder: {
    borderBottomWidth: 1,
    borderBottomColor: AppTheme.border,
  },
  infoLabel: {
    color: AppTheme.textSecondary,
    fontSize: 13,
  },
  infoValueGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    flexShrink: 1,
    gap: 6,
  },
  infoValue: {
    flexShrink: 1,
    color: AppTheme.textPrimary,
    fontSize: 13,
    fontWeight: '600',
    textAlign: 'right',
    fontVariant: ['tabular-nums'],
  },
  ifaceListWrap: {
    padding: 10,
    gap: 8,
    borderTopWidth: 1,
    borderTopColor: AppTheme.border,
  },
  ifaceCard: {
    padding: 10,
    borderRadius: 10,
    backgroundColor: AppTheme.surfaceElevated,
    borderWidth: 1,
    borderColor: DesignTokens.border.subtle,
    gap: 3,
  },
  ifaceTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  ifaceRightMeta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  ifaceName: {
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '700',
  },
  ifaceState: {
    fontSize: 11,
    fontWeight: '700',
  },
  ifaceAddr: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontVariant: ['tabular-nums'],
  },
  sensorControls: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingHorizontal: 10,
    paddingTop: 8,
    paddingBottom: 10,
  },
  levelLabRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingHorizontal: 12,
    paddingBottom: 12,
  },
  levelTarget: {
    width: 84,
    height: 84,
    borderRadius: 42,
    backgroundColor: AppTheme.background,
    borderWidth: 1,
    borderColor: AppTheme.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  levelCrossH: {
    position: 'absolute',
    width: '80%',
    height: 1,
    backgroundColor: AppTheme.border,
  },
  levelCrossV: {
    position: 'absolute',
    width: 1,
    height: '80%',
    backgroundColor: AppTheme.border,
  },
  levelBubble: {
    width: 14,
    height: 14,
    borderRadius: 7,
  },
  levelReadout: {
    flex: 1,
    gap: 3,
  },
  levelTitle: {
    color: AppTheme.textPrimary,
    fontSize: 13,
    fontWeight: '700',
  },
  levelMeta: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    fontVariant: ['tabular-nums'],
  },
  levelCompass: {
    color: AppTheme.accentWarm,
    fontSize: 12,
    fontWeight: '700',
    marginTop: 2,
    fontVariant: ['tabular-nums'],
  },
  sensorFallbackNotice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginHorizontal: 10,
    marginBottom: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 10,
    backgroundColor: 'rgba(255, 179, 71, 0.1)',
    borderWidth: 1,
    borderColor: 'rgba(255, 179, 71, 0.28)',
  },
  sensorFallbackText: {
    flex: 1,
    color: AppTheme.accentWarm,
    fontSize: 12,
    lineHeight: 17,
  },
  sensorGrid: {
    flexDirection: 'row',
    gap: 8,
    paddingHorizontal: 10,
    paddingBottom: 10,
  },
  sensorCard: {
    flex: 1,
    backgroundColor: AppTheme.surfaceElevated,
    borderRadius: 10,
    padding: 10,
    gap: 4,
  },
  sensorTitle: {
    color: AppTheme.textPrimary,
    fontSize: 11,
    fontWeight: '700',
    marginBottom: 2,
  },
  sensorData: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontVariant: ['tabular-nums'],
  },
  envSensorRow: {
    flexDirection: 'row',
    justifyContent: 'space-around',
    paddingHorizontal: 12,
    paddingBottom: 10,
  },
  envSensorText: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    fontVariant: ['tabular-nums'],
  },
  logSummaryHeader: {
    paddingHorizontal: 12,
    paddingTop: 10,
    paddingBottom: 6,
  },
  logSummaryTitle: {
    color: AppTheme.textPrimary,
    fontSize: 13,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  logSummaryDesc: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    lineHeight: 16,
  },
  floatingToggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderTopWidth: 1,
    borderTopColor: AppTheme.border,
  },
  floatingToggleTitle: {
    color: AppTheme.textPrimary,
    fontSize: 13,
    fontWeight: '700',
  },
  openDrawerBtn: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: AppTheme.border,
    backgroundColor: AppTheme.surfaceElevated,
  },
  openDrawerBtnText: {
    color: AppTheme.accent,
    fontSize: 11,
    fontWeight: '700',
  },
  logActionBar: {
    flexDirection: 'row',
    gap: 8,
    paddingHorizontal: 12,
    paddingBottom: 10,
  },
  logPrimaryBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingVertical: 8,
    borderRadius: 10,
    backgroundColor: AppTheme.accentWarm,
  },
  logPrimaryBtnText: {
    color: AppTheme.background,
    fontSize: 12,
    fontWeight: '800',
  },
  logSecondaryBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: AppTheme.border,
    backgroundColor: AppTheme.surfaceElevated,
  },
  logSecondaryBtnText: {
    color: AppTheme.accent,
    fontSize: 12,
    fontWeight: '700',
  },
  logDangerBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: 'rgba(255,107,107,0.45)',
    backgroundColor: 'rgba(255,107,107,0.1)',
  },
  logDangerBtnText: {
    color: AppTheme.danger,
    fontSize: 12,
    fontWeight: '700',
  },
  logFilterRow: {
    gap: 6,
    paddingHorizontal: 12,
    paddingBottom: 8,
  },
  logFilterChip: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: AppTheme.border,
    backgroundColor: AppTheme.background,
  },
  logFilterChipActive: {
    borderColor: AppTheme.accentWarm,
    backgroundColor: 'rgba(255,179,71,0.14)',
  },
  logFilterText: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontWeight: '600',
  },
  logFilterTextActive: {
    color: AppTheme.accentWarm,
    fontWeight: '800',
  },
  logEmptyBox: {
    paddingVertical: 20,
    alignItems: 'center',
  },
  logEmptyText: {
    color: AppTheme.textSecondary,
    fontSize: 12,
  },
  logListWrap: {
    paddingHorizontal: 10,
    paddingBottom: 10,
    gap: 6,
  },
  logEntryCard: {
    padding: 9,
    borderRadius: 10,
    backgroundColor: AppTheme.surfaceElevated,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: AppTheme.border,
    gap: 3,
  },
  logEntryTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  logLevelBadge: {
    fontSize: 10,
    fontWeight: '800',
  },
  logEventText: {
    flex: 1,
    color: AppTheme.textPrimary,
    fontSize: 11,
    fontWeight: '700',
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
  },
  logTimeText: {
    color: AppTheme.textSecondary,
    fontSize: 10,
    fontVariant: ['tabular-nums'],
  },
  logMsgText: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    lineHeight: 15,
  },
  storageCenterCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: AppTheme.surface,
    borderRadius: AppLayout.cardRadius,
    borderWidth: 1,
    borderColor: AppTheme.border,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  storageCenterIconBox: {
    width: 34,
    height: 34,
    borderRadius: 10,
    backgroundColor: 'rgba(74, 222, 128, 0.14)',
    borderWidth: 1,
    borderColor: 'rgba(74, 222, 128, 0.35)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  storageCenterTextCol: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  storageCenterTitle: {
    color: AppTheme.textPrimary,
    fontSize: 14,
    fontWeight: '700',
  },
  storageCenterSub: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    fontVariant: ['tabular-nums'],
  },
  perfBarCard: {
    backgroundColor: AppTheme.surface,
    borderRadius: AppLayout.cardRadius,
    borderWidth: 1,
    borderColor: AppTheme.border,
    padding: 12,
    gap: 10,
  },
  perfBarHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  perfBarTitle: {
    color: AppTheme.textPrimary,
    fontSize: 13,
    fontWeight: '700',
  },
  perfBarDesc: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    lineHeight: 16,
  },
  perfChipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
});
