import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import React from 'react';
import { Platform, Pressable, StyleSheet, Switch, Text, View } from 'react-native';

import { AppTheme, DesignTokens } from '@/constants/theme';
import {
  PERF_HUD_INTERVAL_OPTIONS,
  PERF_HUD_LAYOUT_OPTIONS,
  PERF_HUD_METRIC_CATALOG,
  PERF_HUD_OPACITY_OPTIONS,
  PERF_HUD_PRESETS,
  PERF_HUD_SIZE_OPTIONS,
  PERF_HUD_STRIP_POSITION_OPTIONS,
  PERF_HUD_THEME_OPTIONS,
  detectActivePerfHudPreset,
  getPerfHudMetricMeta,
  type PerfHudConfig,
} from '@/lib/diagnostics/perfHudModel';
import {
  applyPerfHudPresetSelection,
  isPerfHudNativeSupported,
  togglePerfHudMetricSelection,
  updatePerfHudPreferences,
  usePerfHudPreferences,
} from '@/lib/diagnostics/perfHudPrefs';

function triggerSelectionHaptic(): void {
  if (Platform.OS === 'web') return;
  void Haptics.selectionAsync().catch(() => {});
}

function getPreviewSurfaceStyle(config: PerfHudConfig) {
  switch (config.theme) {
    case 'obsidian':
      return {
        backgroundColor: 'rgba(10, 12, 20, 0.92)',
        borderColor: 'rgba(255, 255, 255, 0.18)',
        borderWidth: 1,
      };
    case 'minimal':
      return {
        backgroundColor: 'rgba(0, 0, 0, 0.24)',
        borderColor: 'transparent',
        borderWidth: 0,
      };
    case 'alert':
      return {
        backgroundColor: 'rgba(15, 20, 32, 0.78)',
        borderColor: 'rgba(251, 178, 56, 0.72)',
        borderWidth: 1,
      };
    default:
      return {
        backgroundColor: 'rgba(16, 23, 40, 0.65)',
        borderColor: 'rgba(255, 255, 255, 0.24)',
        borderWidth: 1,
      };
  }
}

export function PerfHudSettingsCard() {
  const config = usePerfHudPreferences();
  const supported = isPerfHudNativeSupported();
  const activePreset = detectActivePerfHudPreset(config);
  const previewSurface = getPreviewSurfaceStyle(config);

  const previewFontSize =
    config.size === 'sm' ? 10 : config.size === 'lg' ? 12.5 : 11;

  return (
    <View style={styles.card}>
      <View style={styles.headerRow}>
        <View style={styles.headerTextWrap}>
          <Text style={styles.title}>应用内性能 HUD（原生透传）</Text>
          <Text style={styles.subtitle}>
            {supported
              ? '不受系统 PiP 尺寸限制，可盖在审片页和弹窗之上；切出 App 时仍可配合系统网速浮窗'
              : '当前环境未包含原生 PerfHudOverlay 模块（Web 或需重新编译原生包）'}
          </Text>
        </View>
        <Switch
          value={config.enabled}
          disabled={!supported}
          onValueChange={(v) => {
            triggerSelectionHaptic();
            void updatePerfHudPreferences({ enabled: v });
          }}
          trackColor={{ false: AppTheme.border, true: AppTheme.accent }}
        />
      </View>

      {/* 实时样式预览 */}
      <View style={styles.previewStage}>
        {config.onlyShowOnAlert ? (
          <View style={styles.previewDotRow}>
            <View style={[styles.previewDotPill, { opacity: Math.min(config.opacity, 0.85) }]}>
              <View style={styles.previewDotCore} />
            </View>
            <Text style={styles.previewDotLabel}>
              正常态已缩成低调绿点 · 触发异常时自动展开胶囊与心电图
            </Text>
          </View>
        ) : (
          <View
            style={[
              styles.previewHud,
              config.layout === 'strip' && styles.previewHudStrip,
              config.layout === 'card' && styles.previewHudCard,
              previewSurface,
              { opacity: config.opacity },
            ]}
          >
            <View
              style={[
                styles.previewMetricsRow,
                (config.layout === 'strip' || config.layout === 'card') &&
                  styles.previewMetricsSpread,
              ]}
            >
              {config.metrics.map((key) => {
                const meta = getPerfHudMetricMeta(key);
                const valColor =
                  key === 'fps' || key === 'thermal'
                    ? '#6BEB9E'
                    : key === 'cpu'
                      ? '#60A5FA'
                      : key === 'net'
                        ? '#FFBD47'
                        : AppTheme.textPrimary;
                return (
                  <Text
                    key={key}
                    style={[styles.previewMetricText, { fontSize: previewFontSize }]}
                    numberOfLines={1}
                  >
                    {config.showLabels ? (
                      <Text style={styles.previewLabelText}>{meta.shortLabel} </Text>
                    ) : null}
                    <Text style={{ color: valColor, fontWeight: '700' }}>
                      {meta.sampleValue}
                    </Text>
                  </Text>
                );
              })}
            </View>
            {config.layout === 'card' ? (
              <View style={styles.previewSparkRow}>
                <View style={styles.previewSparkCell}>
                  <View style={styles.previewSparkHeader}>
                    <Text style={styles.previewSparkTitle}>FPS</Text>
                    <Text style={[styles.previewSparkVal, { color: '#6BEB9E' }]}>120</Text>
                  </View>
                  <View style={[styles.previewSparkTrack, { backgroundColor: 'rgba(74,222,128,0.34)' }]} />
                </View>
                <View style={styles.previewSparkCell}>
                  <View style={styles.previewSparkHeader}>
                    <Text style={styles.previewSparkTitle}>CPU</Text>
                    <Text style={[styles.previewSparkVal, { color: '#60A5FA' }]}>18%</Text>
                  </View>
                  <View style={[styles.previewSparkTrack, { backgroundColor: 'rgba(96,165,250,0.34)' }]} />
                </View>
                <View style={styles.previewSparkCell}>
                  <View style={styles.previewSparkHeader}>
                    <Text style={styles.previewSparkTitle}>NET</Text>
                    <Text style={[styles.previewSparkVal, { color: '#FFBD47' }]}>↓6.4M/s</Text>
                  </View>
                  <View style={[styles.previewSparkTrack, { backgroundColor: 'rgba(251,191,36,0.34)' }]} />
                </View>
              </View>
            ) : null}
          </View>
        )}
        <Text style={styles.previewCaption}>
          {config.enabled
            ? config.onlyShowOnAlert
              ? `已开启 · 仅异常显形${config.passThrough ? ' · 穿透' : ''}`
              : config.passThrough
                ? '已开启 · 穿透模式：手势直透底层页面'
                : '已开启 · 可交互：拖动贴边 · 单击切看板 · 双击换形态'
            : '当前未开启：点击上方或底部按钮即可开启实时浮窗'}
        </Text>
      </View>

      {/* 快捷预设 */}
      <View style={styles.group}>
        <Text style={styles.groupLabel}>快捷预设（一键套用并预览）</Text>
        <View style={styles.presetGrid}>
          {PERF_HUD_PRESETS.map((preset) => {
            const active = activePreset === preset.id;
            return (
              <Pressable
                key={preset.id}
                onPress={() => {
                  triggerSelectionHaptic();
                  void applyPerfHudPresetSelection(preset.id);
                }}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                style={({ pressed }) => [
                  styles.presetChip,
                  active && styles.chipActive,
                  pressed && styles.pressed,
                ]}
              >
                <Text style={[styles.presetTitle, active && styles.chipTextActive]}>
                  {preset.label}
                </Text>
                <Text style={styles.presetDesc} numberOfLines={2}>
                  {preset.desc}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      {/* 形态与位置 */}
      <View style={styles.group}>
        <Text style={styles.groupLabel}>浮窗形态</Text>
        <View style={styles.chipRow}>
          {PERF_HUD_LAYOUT_OPTIONS.map((opt) => {
            const active = config.layout === opt.value;
            return (
              <Pressable
                key={opt.value}
                onPress={() => {
                  triggerSelectionHaptic();
                  void updatePerfHudPreferences({ layout: opt.value });
                }}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                style={({ pressed }) => [
                  styles.optionChip,
                  active && styles.chipActive,
                  pressed && styles.pressed,
                ]}
              >
                <Text style={[styles.chipTitle, active && styles.chipTextActive]}>
                  {opt.label}
                </Text>
                <Text style={styles.chipDesc}>{opt.desc}</Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      {config.layout === 'strip' ? (
        <View style={styles.inlineRow}>
          <Text style={styles.groupLabel}>细条位置</Text>
          <View style={styles.segmentRow}>
            {PERF_HUD_STRIP_POSITION_OPTIONS.map((opt) => {
              const active = config.stripPosition === opt.value;
              return (
                <Pressable
                  key={opt.value}
                  onPress={() => {
                    triggerSelectionHaptic();
                    void updatePerfHudPreferences({ stripPosition: opt.value });
                  }}
                  style={({ pressed }) => [
                    styles.segBtn,
                    active && styles.segBtnActive,
                    pressed && styles.pressed,
                  ]}
                >
                  <Text style={[styles.segText, active && styles.chipTextActive]}>
                    {opt.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>
      ) : null}

      {/* 主题样式 */}
      <View style={styles.group}>
        <Text style={styles.groupLabel}>视觉主题</Text>
        <View style={styles.presetGrid}>
          {PERF_HUD_THEME_OPTIONS.map((opt) => {
            const active = config.theme === opt.value;
            return (
              <Pressable
                key={opt.value}
                onPress={() => {
                  triggerSelectionHaptic();
                  void updatePerfHudPreferences({ theme: opt.value });
                }}
                style={({ pressed }) => [
                  styles.themeChip,
                  active && styles.chipActive,
                  pressed && styles.pressed,
                ]}
              >
                <Text style={[styles.chipTitle, active && styles.chipTextActive]}>
                  {opt.label}
                </Text>
                <Text style={styles.chipDesc}>{opt.desc}</Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      {/* 包含指标（多选） */}
      <View style={styles.group}>
        <Text style={styles.groupLabel}>
          显示项目（已选 {config.metrics.length}/{PERF_HUD_METRIC_CATALOG.length} · 至少保留 1 项）
        </Text>
        <View style={styles.metricWrap}>
          {PERF_HUD_METRIC_CATALOG.map((meta) => {
            const selected = config.metrics.includes(meta.key);
            return (
              <Pressable
                key={meta.key}
                onPress={() => {
                  triggerSelectionHaptic();
                  void togglePerfHudMetricSelection(meta.key);
                }}
                accessibilityRole="button"
                accessibilityState={{ selected }}
                style={({ pressed }) => [
                  styles.metricChip,
                  selected && styles.chipActive,
                  pressed && styles.pressed,
                ]}
              >
                <Ionicons
                  name={selected ? 'checkmark-circle' : 'ellipse-outline'}
                  size={13}
                  color={selected ? AppTheme.accent : AppTheme.textSecondary}
                />
                <Text style={[styles.metricChipText, selected && styles.chipTextActive]}>
                  {meta.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      {/* 尺寸 / 透明度 / 刷新率 */}
      <View style={styles.inlineRow}>
        <Text style={styles.groupLabel}>尺寸</Text>
        <View style={styles.segmentRow}>
          {PERF_HUD_SIZE_OPTIONS.map((opt) => {
            const active = config.size === opt.value;
            return (
              <Pressable
                key={opt.value}
                onPress={() => {
                  triggerSelectionHaptic();
                  void updatePerfHudPreferences({ size: opt.value });
                }}
                style={({ pressed }) => [
                  styles.segBtn,
                  active && styles.segBtnActive,
                  pressed && styles.pressed,
                ]}
              >
                <Text style={[styles.segText, active && styles.chipTextActive]}>
                  {opt.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      <View style={styles.inlineRow}>
        <Text style={styles.groupLabel}>透明度</Text>
        <View style={styles.segmentRow}>
          {PERF_HUD_OPACITY_OPTIONS.map((val) => {
            const active = Math.abs(config.opacity - val) < 0.01;
            return (
              <Pressable
                key={val}
                onPress={() => {
                  triggerSelectionHaptic();
                  void updatePerfHudPreferences({ opacity: val });
                }}
                style={({ pressed }) => [
                  styles.segBtn,
                  active && styles.segBtnActive,
                  pressed && styles.pressed,
                ]}
              >
                <Text style={[styles.segText, active && styles.chipTextActive]}>
                  {Math.round(val * 100)}%
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      <View style={styles.inlineRow}>
        <Text style={styles.groupLabel}>采样周期</Text>
        <View style={styles.segmentRow}>
          {PERF_HUD_INTERVAL_OPTIONS.map((ms) => {
            const active = config.intervalMs === ms;
            return (
              <Pressable
                key={ms}
                onPress={() => {
                  triggerSelectionHaptic();
                  void updatePerfHudPreferences({ intervalMs: ms });
                }}
                style={({ pressed }) => [
                  styles.segBtn,
                  active && styles.segBtnActive,
                  pressed && styles.pressed,
                ]}
              >
                <Text style={[styles.segText, active && styles.chipTextActive]}>
                  {ms / 1000}s
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      {/* 行为开关 */}
      <View style={styles.switchItem}>
        <View style={styles.switchTextCol}>
          <Text style={styles.switchTitle}>手势穿透（审片推荐）</Text>
          <Text style={styles.switchSubtitle}>
            开启后浮窗不拦截任何点击/滑动/双指缩放；可在设置或 DBG 调试台随时关闭
          </Text>
        </View>
        <Switch
          value={config.passThrough}
          onValueChange={(v) => {
            triggerSelectionHaptic();
            void updatePerfHudPreferences({ passThrough: v });
          }}
          trackColor={{ false: AppTheme.border, true: AppTheme.accent }}
        />
      </View>

      <View style={styles.switchItem}>
        <View style={styles.switchTextCol}>
          <Text style={styles.switchTitle}>显示指标短标签</Text>
          <Text style={styles.switchSubtitle}>
            关闭后仅显示纯数值（如 `120`、`18%`、`1.8G`），更省宽度
          </Text>
        </View>
        <Switch
          value={config.showLabels}
          onValueChange={(v) => {
            triggerSelectionHaptic();
            void updatePerfHudPreferences({ showLabels: v });
          }}
          trackColor={{ false: AppTheme.border, true: AppTheme.accent }}
        />
      </View>

      <View style={styles.switchItem}>
        <View style={styles.switchTextCol}>
          <Text style={styles.switchTitle}>异常阈值自动变色</Text>
          <Text style={styles.switchSubtitle}>
            FPS &lt; 48 / 掉帧 ≥ 3 / CPU ≥ 65% / 可用内存 &lt; 500M / 发热严重时自动高亮预警；异常项包胶囊高亮并在下方展示心电图变化历史，同时写入诊断日志 `perfHud.anomaly`
          </Text>
        </View>
        <Switch
          value={config.autoWarnHighlight}
          onValueChange={(v) => {
            triggerSelectionHaptic();
            void updatePerfHudPreferences({ autoWarnHighlight: v });
          }}
          trackColor={{ false: AppTheme.border, true: AppTheme.accent }}
        />
      </View>

      <View style={styles.switchItem}>
        <View style={styles.switchTextCol}>
          <Text style={styles.switchTitle}>仅异常显形</Text>
          <Text style={styles.switchSubtitle}>
            正常时缩成低调绿点，掉帧/发热/内存告急时才弹亮异常指标及心电图变化曲线
          </Text>
        </View>
        <Switch
          value={Boolean(config.onlyShowOnAlert)}
          onValueChange={(v) => {
            triggerSelectionHaptic();
            void updatePerfHudPreferences({ onlyShowOnAlert: v });
          }}
          trackColor={{ false: AppTheme.border, true: AppTheme.accent }}
        />
      </View>

      <Pressable
        onPress={() => {
          triggerSelectionHaptic();
          void updatePerfHudPreferences({ enabled: !config.enabled });
        }}
        disabled={!supported}
        accessibilityRole="button"
        accessibilityLabel={config.enabled ? '关闭应用内性能 HUD' : '立即开启应用内性能 HUD'}
        style={({ pressed }) => [
          styles.footerToggleBtn,
          config.enabled && styles.footerToggleBtnStop,
          !supported && styles.footerToggleBtnDisabled,
          pressed && supported && styles.pressed,
        ]}
      >
        <Ionicons
          name={config.enabled ? 'eye-off-outline' : 'eye-outline'}
          size={15}
          color={config.enabled ? AppTheme.danger : AppTheme.background}
        />
        <Text
          style={[
            styles.footerToggleText,
            config.enabled && styles.footerToggleTextStop,
          ]}
        >
          {config.enabled ? '关闭性能 HUD' : '立即开启性能 HUD'}
        </Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: AppTheme.surface,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: AppTheme.border,
    padding: 14,
    gap: 12,
  },
  pressed: {
    opacity: DesignTokens.interactive.pressedOpacity,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  headerTextWrap: {
    flex: 1,
    gap: 3,
  },
  title: {
    color: AppTheme.textPrimary,
    fontSize: 15,
    fontWeight: '700',
  },
  subtitle: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    lineHeight: 16,
  },
  previewStage: {
    backgroundColor: '#0A0D14',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: AppTheme.border,
    paddingHorizontal: 10,
    paddingVertical: 12,
    alignItems: 'center',
    gap: 8,
  },
  previewHud: {
    borderRadius: 14,
    paddingHorizontal: 10,
    paddingVertical: 5,
    maxWidth: '100%',
  },
  previewHudStrip: {
    width: '100%',
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  previewHudCard: {
    width: '86%',
    borderRadius: 12,
    paddingHorizontal: 10,
    paddingVertical: 7,
    gap: 6,
  },
  previewMetricsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 8,
  },
  previewMetricsSpread: {
    justifyContent: 'space-between',
    gap: 4,
  },
  previewMetricText: {
    color: AppTheme.textPrimary,
    fontFamily: Platform.select({ ios: 'Menlo', android: 'monospace' }),
  },
  previewLabelText: {
    color: 'rgba(255,255,255,0.58)',
    fontWeight: '500',
  },
  previewSparkRow: {
    flexDirection: 'row',
    gap: 8,
  },
  previewSparkCell: {
    flex: 1,
    gap: 2,
  },
  previewSparkHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  previewSparkTitle: {
    color: 'rgba(255,255,255,0.55)',
    fontSize: 8,
    fontWeight: '600',
    fontFamily: Platform.select({ ios: 'Menlo', android: 'monospace' }),
  },
  previewSparkVal: {
    fontSize: 8,
    fontWeight: '700',
    fontFamily: Platform.select({ ios: 'Menlo', android: 'monospace' }),
  },
  previewSparkTrack: {
    height: 10,
    borderRadius: 3,
  },
  previewCaption: {
    color: AppTheme.textSecondary,
    fontSize: 11,
  },
  previewDotRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 4,
    paddingHorizontal: 8,
  },
  previewDotPill: {
    width: 22,
    height: 16,
    borderRadius: 8,
    backgroundColor: 'rgba(16, 23, 40, 0.72)',
    borderWidth: 1,
    borderColor: 'rgba(107, 235, 158, 0.35)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  previewDotCore: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
    backgroundColor: '#6BEB9E',
  },
  previewDotLabel: {
    color: '#A7F3D0',
    fontSize: 11,
    fontWeight: '600',
    flexShrink: 1,
  },
  group: {
    gap: 7,
  },
  groupLabel: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    fontWeight: '600',
  },
  presetGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  presetChip: {
    width: '48%',
    flexGrow: 1,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: AppTheme.border,
    backgroundColor: AppTheme.surfaceElevated,
    padding: 9,
    gap: 3,
  },
  presetTitle: {
    color: AppTheme.textPrimary,
    fontSize: 12.5,
    fontWeight: '700',
  },
  presetDesc: {
    color: AppTheme.textSecondary,
    fontSize: 10.5,
    lineHeight: 14,
  },
  chipRow: {
    flexDirection: 'row',
    gap: 8,
  },
  optionChip: {
    flex: 1,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: AppTheme.border,
    backgroundColor: AppTheme.surfaceElevated,
    paddingHorizontal: 8,
    paddingVertical: 8,
    alignItems: 'center',
    gap: 2,
  },
  themeChip: {
    width: '48%',
    flexGrow: 1,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: AppTheme.border,
    backgroundColor: AppTheme.surfaceElevated,
    paddingHorizontal: 10,
    paddingVertical: 8,
    gap: 2,
  },
  chipActive: {
    borderColor: AppTheme.accent,
    backgroundColor: 'rgba(77, 163, 255, 0.14)',
  },
  chipTitle: {
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '700',
  },
  chipDesc: {
    color: AppTheme.textSecondary,
    fontSize: 10,
  },
  chipTextActive: {
    color: AppTheme.accent,
  },
  metricWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 7,
  },
  metricChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 6,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: AppTheme.border,
    backgroundColor: AppTheme.surfaceElevated,
  },
  metricChipText: {
    color: AppTheme.textSecondary,
    fontSize: 11.5,
    fontWeight: '600',
  },
  inlineRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  segmentRow: {
    flexDirection: 'row',
    gap: 5,
    backgroundColor: AppTheme.background,
    borderRadius: 9,
    padding: 3,
  },
  segBtn: {
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 7,
  },
  segBtnActive: {
    backgroundColor: AppTheme.surfaceElevated,
  },
  segText: {
    color: AppTheme.textSecondary,
    fontSize: 11.5,
    fontWeight: '600',
  },
  switchItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingTop: 2,
  },
  switchTextCol: {
    flex: 1,
    gap: 2,
  },
  switchTitle: {
    color: AppTheme.textPrimary,
    fontSize: 13,
    fontWeight: '600',
  },
  switchSubtitle: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    lineHeight: 15,
  },
  footerToggleBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    height: 38,
    borderRadius: 10,
    backgroundColor: AppTheme.accent,
    marginTop: 2,
  },
  footerToggleBtnStop: {
    backgroundColor: 'rgba(239, 68, 68, 0.14)',
    borderWidth: 1,
    borderColor: 'rgba(239, 68, 68, 0.45)',
  },
  footerToggleBtnDisabled: {
    opacity: 0.45,
  },
  footerToggleText: {
    color: AppTheme.background,
    fontSize: 13,
    fontWeight: '700',
  },
  footerToggleTextStop: {
    color: AppTheme.danger,
  },
});
