import { Ionicons } from '@expo/vector-icons';
import { useRouter, type Href } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';

import { SectionHeader } from '@/components/SectionHeader';
import {
  ProvenanceLine,
  SettingsSubPageShell,
  SwitchRow,
  formatShortTime,
  navigateSettingsBack,
  settingsSharedStyles as styles,
  useSettingsFeedback,
} from '@/components/settings/SettingsSectionPrimitives';
import { InteractiveRow } from '@/components/ui';
import { AppTheme } from '@/constants/theme';
import { getRuntimeBuildProvenance } from '@/lib/build-provenance/runtimeProvenance';
import {
  requestOpenFloatingDebugDrawer,
  updateFloatingDebugPreferences,
  useFloatingDebugPreferences,
} from '@/lib/diagnostics/debugPreferences';
import {
  copyDiagnosticReportToClipboard,
  exportDiagnosticLogFile,
} from '@/lib/diagnostics/diagnosticExport';
import { useResponsiveLayout } from '@/lib/responsive/useResponsiveLayout';

const DEBUG_EDGE_OPTIONS: readonly { value: 'left' | 'right'; label: string }[] = [
  { value: 'left', label: '左侧' },
  { value: 'right', label: '右侧' },
];

export default function SettingsDiagnosticsScreen() {
  const router = useRouter();
  const layout = useResponsiveLayout();
  const debugPrefs = useFloatingDebugPreferences();
  const buildProvenance = useMemo(() => getRuntimeBuildProvenance(), []);
  const { banner, showBanner, haptic, isMountedRef } = useSettingsFeedback();

  const [busyKey, setBusyKey] = useState<string | null>(null);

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
  }, [haptic, isMountedRef, showBanner]);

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
  }, [haptic, isMountedRef, showBanner]);

  const isBusy = busyKey !== null;

  return (
    <SettingsSubPageShell
      title="诊断与系统"
      onBack={() => navigateSettingsBack(router)}
      banner={banner}
    >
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
      </View>

      <View style={styles.section}>
        <SectionHeader title="当前运行构建溯源" />
        <View style={styles.card}>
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
                <ProvenanceLine
                  label="构建时间"
                  value={buildProvenance.builtAtShort || formatShortTime(buildProvenance.builtAt)}
                  mono
                />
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
            onPress={() => router.navigate('/tools/device-info')}
          >
            <Ionicons name="hardware-chip-outline" size={16} color={AppTheme.textPrimary} />
            <Text style={styles.secondaryBtnText}>查看设备信息与完整构建溯源</Text>
            <Ionicons name="chevron-forward" size={15} color={AppTheme.textSecondary} />
          </Pressable>
        </View>
      </View>

      <View style={styles.section}>
        <SectionHeader title="调试与验证工具" />
        <InteractiveRow
          title="NAS 同步与星级过滤验证"
          subtitle="执行 P1–P11 只读探测并落盘报告，用于收口 TODO 待确认项"
          icon="flask-outline"
          trailing="chevron"
          onPress={() => router.navigate('/tools/nas-sync-probe' as Href)}
        />
        <InteractiveRow
          title="Synology API 调试台"
          subtitle="已验证只读 API 契约清单、单接口实测与避坑指南"
          icon="code-slash-outline"
          trailing="chevron"
          onPress={() => router.navigate('/tools/synology-api-lab' as Href)}
        />
      </View>
    </SettingsSubPageShell>
  );
}
