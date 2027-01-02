import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import type { OverlayConfig, OverlayIntervalMs } from 'net-speed-overlay';

import { SectionHeader } from '@/components/SectionHeader';
import { PerfHudSettingsCard } from '@/components/settings/PerfHudSettingsCard';
import {
  SettingsSubPageShell,
  ShortcutChip,
  SwitchRow,
  navigateSettingsBack,
  settingsSharedStyles as styles,
  useSettingsFeedback,
} from '@/components/settings/SettingsSectionPrimitives';
import { InfoBadge } from '@/components/ui';
import { AppLayout, AppTheme, DesignTokens } from '@/constants/theme';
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
import type { OverlayDisplayStyle, SpeedUnitMode } from '@/lib/net-speed/speedMetrics';
import {
  DEFAULT_OVERLAY_PREFS,
  loadOverlayPrefs,
  subscribeOverlayPrefs,
  updateOverlayPrefs,
} from '@/lib/netSpeedOverlay';
import { useResponsiveLayout } from '@/lib/responsive/useResponsiveLayout';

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

const TELEMETRY_POLLING_INTERVAL_OPTIONS: readonly TelemetryPollingIntervalMs[] = [5000, 10000];
const SENSOR_INTERVAL_OPTIONS: readonly SensorSampleIntervalMs[] = [300, 100];

export default function SettingsMonitorScreen() {
  const router = useRouter();
  const layout = useResponsiveLayout();
  const perfPrefs = usePerfMonitorPreferences();
  const enabledPerfCount = countEnabledPerfMonitors(perfPrefs);
  const { banner, showBanner, haptic, isMountedRef } = useSettingsFeedback();

  const [overlayPrefs, setOverlayPrefs] = useState<OverlayConfig>(DEFAULT_OVERLAY_PREFS);

  const refreshOverlay = useCallback(async () => {
    const next = await loadOverlayPrefs().catch(() => null);
    if (isMountedRef.current && next) {
      setOverlayPrefs(next);
    }
  }, [isMountedRef]);

  useEffect(() => {
    const unsub = subscribeOverlayPrefs((next) => {
      if (isMountedRef.current) setOverlayPrefs(next);
    });
    return unsub;
  }, [isMountedRef]);

  useFocusEffect(
    useCallback(() => {
      void refreshOverlay();
    }, [refreshOverlay]),
  );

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
    [haptic, isMountedRef, showBanner],
  );

  return (
    <SettingsSubPageShell
      title="监控与浮窗"
      onBack={() => navigateSettingsBack(router)}
      onRefresh={() => void refreshOverlay()}
      banner={banner}
    >
      {/* 0. 三层监控职责与生效范围一眼自明对照卡 */}
      <View style={monitorScopeStyles.guideCard}>
        <Text style={monitorScopeStyles.guideHeading}>三类实时监控的生效边界（互不冲突，可按需组合）</Text>
        <View style={monitorScopeStyles.guideRow}>
          <InfoBadge label="App 内跨页" tone="accent" dot />
          <Text style={monitorScopeStyles.guideText}>
            <Text style={monitorScopeStyles.guideStrong}>应用内性能 HUD</Text>：覆盖在审片台、弹窗等所有 App 内页面之上，实时看帧率/掉帧/CPU/内存/网速。
          </Text>
        </View>
        <View style={monitorScopeStyles.guideRow}>
          <InfoBadge label="桌面 / 跨 App" tone="warm" dot />
          <Text style={monitorScopeStyles.guideText}>
            <Text style={monitorScopeStyles.guideStrong}>系统网速悬浮窗</Text>：切回主屏幕或打开其他应用时，通过 iOS 画中画 / Android 悬浮窗继续看上下行网速。
          </Text>
        </View>
        <View style={monitorScopeStyles.guideRow}>
          <InfoBadge label="仅单页前台" tone="neutral" dot />
          <Text style={monitorScopeStyles.guideText}>
            <Text style={monitorScopeStyles.guideStrong}>设备信息页内高开销采样</Text>：仅在打开「设备信息中心」页面时采样 FPS 瓦片、传感器与定时遥测，离开即休眠零耗电。
          </Text>
        </View>
      </View>

      {/* 1. 应用内性能 HUD（原生透传） */}
      <View style={styles.section}>
        <View style={styles.sectionTopRow}>
          <SectionHeader title="应用内性能 HUD" />
          <InfoBadge label="App 内跨页浮层" tone="accent" />
        </View>
        <PerfHudSettingsCard />
      </View>

      {/* 2. 系统网速悬浮窗默认偏好 */}
      <View style={styles.section}>
        <View style={styles.sectionTopRow}>
          <SectionHeader title="系统网速悬浮窗默认偏好" />
          <InfoBadge label="切回桌面 / 跨 App 小窗" tone="warm" />
        </View>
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

      {/* 3. FPS / 传感器 / 定时轮询按需开关 */}
      <View style={styles.section}>
        <View style={styles.sectionTopRow}>
          <SectionHeader title="设备信息页内高开销采样" />
          <InfoBadge label="仅设备信息中心页内生效" tone="neutral" />
        </View>
        <View style={styles.card}>
          <View style={styles.sectionTopRow}>
            <Text style={styles.subLabel}>
              默认全部关闭（离开该页零耗电，不影响上方性能 HUD）· 已开 {enabledPerfCount}/3
            </Text>
            <Pressable
              style={({ pressed }) => [styles.inlineRefreshBtn, pressed && styles.pressed]}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel={
                enabledPerfCount > 0 ? '关闭全部性能监控' : '开启全部性能监控'
              }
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
        </View>
      </View>
    </SettingsSubPageShell>
  );
}

const monitorScopeStyles = StyleSheet.create({
  guideCard: {
    backgroundColor: DesignTokens.surface.recessed,
    borderRadius: AppLayout.cardRadius,
    borderWidth: 1,
    borderColor: DesignTokens.readOnly.recessedBorder,
    padding: 13,
    gap: 8,
  },
  guideHeading: {
    color: AppTheme.textPrimary,
    fontSize: 12.5,
    fontWeight: '700',
    marginBottom: 2,
  },
  guideRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
  },
  guideText: {
    flex: 1,
    color: AppTheme.textSecondary,
    fontSize: 12,
    lineHeight: 17,
  },
  guideStrong: {
    color: AppTheme.textPrimary,
    fontWeight: '700',
  },
});
