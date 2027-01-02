/**
 * 滑卡审片台「显示与布局」实时预览配置抽屉：
 * - 使用较轻的半透明遮罩，方便用户调节画布比例、宽度、浮标与工具栏时实时看到背后照片与 HUD 变化；
 * - 内嵌可点击交互的「实时布局蓝图」预览台，轻点画框模块即可显隐/循环状态；
 * - 将全量 HUD 与布局选项重组为清爽 4 大分组：画布与形态、胶片表与导航、信息与状态浮标、操作与交互坞；
 * - iPad 宽屏下渲染为底部居中的圆角浮动卡片（maxWidth: 540），手机端为紧凑底部抽屉。
 */
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import React, { useMemo, useState } from 'react';
import {
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { DeckHudBlueprintPreview } from '@/components/photo-cull/DeckHudBlueprintPreview';
import {
  AppTheme,
  DesignTokens,
  Primitives,
} from '@/constants/theme';
import {
  detectActivePerfHudPreset,
  PERF_HUD_PRESETS,
} from '@/lib/diagnostics/perfHudModel';
import {
  applyPerfHudPresetSelection,
  updatePerfHudPreferences,
  usePerfHudPreferences,
} from '@/lib/diagnostics/perfHudPrefs';
import {
  countVisibleHudComponents,
  DECK_FILMSTRIP_LANDSCAPE_LABELS,
  DECK_FILMSTRIP_ORIENTATION_LABELS,
  DECK_HUD_CHROME_LABELS,
  DECK_REJECT_VISUAL_MODE_LABELS,
  formatDeckDisplaySummary,
  type DeckActionDockMode,
  type DeckDisplayConfig,
  type DeckFilmstripLandscapePolicy,
  type DeckFilmstripMode,
  type DeckFilmstripOrientation,
  type DeckHudChromeMode,
  type DeckImageFitMode,
  type DeckLayoutPresetId,
  type DeckRejectVisualMode,
  type DeckStageWidthMode,
  type DeckTopBarMode,
} from '@/lib/photo-cull/deckDisplayModel';
import {
  TIME_ANCHOR_OVERRIDE_OFF,
  TIME_ANCHOR_OVER_YEAR_LABELS,
  resolveEffectiveTimeAnchor,
  type TimeAnchor,
  type TimeAnchorConfig,
  type TimeAnchorOverYearMode,
} from '@/lib/photo-cull/timeAnchorModel';
import {
  buildCullKeyboardShortcutsModel,
  type CullShortcutScope,
} from '@/lib/photo-cull/gestureGuideModel';
import type { CullGestureMode } from '@/lib/photo-cull/types';
import { useResponsiveLayout } from '@/lib/responsive/useResponsiveLayout';

export interface DeckDisplaySheetProps {
  visible: boolean;
  onClose: () => void;
  config: DeckDisplayConfig;
  onPatchConfig: (patch: Partial<DeckDisplayConfig>) => void;
  onSelectPreset: (presetId: Exclude<DeckLayoutPresetId, 'custom'>) => void;
  // Compact top-bar quick actions tucked inside this secondary menu:
  gestureMode?: CullGestureMode;
  gestureModeLabel: string;
  onToggleGestureMode: () => void;
  zoomLockLabel?: string;
  onCycleZoomLock?: () => void;
  cloudSyncLabel?: string;
  cloudSyncTone?: 'ok' | 'busy' | 'pending' | 'error';
  onPressCloudSync?: () => void;
  onOpenGestureGuide: () => void;
  timeAnchorConfig?: TimeAnchorConfig;
  presetTimeAnchorId?: string | null;
  presetTimeAnchorLabel?: string | null;
  onChangeTimeAnchorOverride?: (overrideId: string | null) => void;
  onChangeTimeAnchorOverYearMode?: (mode: TimeAnchorOverYearMode) => void;
  onAddTimeAnchor?: () => void;
  onEditTimeAnchor?: (anchor: TimeAnchor) => void;
  isNasMode: boolean;
}

interface PresetOption {
  id: Exclude<DeckLayoutPresetId, 'custom'>;
  label: string;
  desc: string;
  icon: keyof typeof Ionicons.glyphMap;
}

const PRESET_OPTIONS: PresetOption[] = [
  { id: 'immersive', label: '沉浸看图', desc: '最大化画面', icon: 'expand-outline' },
  { id: 'balanced', label: '均衡审片', desc: '清爽默认', icon: 'grid-outline' },
  { id: 'professional', label: '专业全显', desc: '悬浮全参', icon: 'layers-outline' },
];

const HUD_CHROME_OPTIONS: { value: DeckHudChromeMode; label: string }[] = [
  { value: 'floating', label: DECK_HUD_CHROME_LABELS.floating },
  { value: 'docked', label: DECK_HUD_CHROME_LABELS.docked },
];

const IMAGE_FIT_OPTIONS: { value: DeckImageFitMode; label: string }[] = [
  { value: 'contain', label: '完整原图' },
  { value: 'cover', label: '铺满裁切' },
  { value: 'smart', label: '同向自动' },
];

const STAGE_WIDTH_OPTIONS: { value: DeckStageWidthMode; label: string }[] = [
  { value: 'full', label: '贴边全宽' },
  { value: 'framed', label: '居中画框' },
];

const REJECT_VISUAL_OPTIONS: { value: DeckRejectVisualMode; label: string }[] = [
  { value: 'border', label: DECK_REJECT_VISUAL_MODE_LABELS.border },
  { value: 'dim', label: DECK_REJECT_VISUAL_MODE_LABELS.dim },
  { value: 'stamp', label: DECK_REJECT_VISUAL_MODE_LABELS.stamp },
];

const TOP_BAR_OPTIONS: { value: DeckTopBarMode; label: string }[] = [
  { value: 'compact', label: '精简' },
  { value: 'full', label: '完整' },
];

const FILMSTRIP_OPTIONS: { value: DeckFilmstripMode; label: string }[] = [
  { value: 'always', label: '始终' },
  { value: 'burst_only', label: '仅连拍' },
  { value: 'hidden', label: '隐藏' },
];

const FILMSTRIP_ORIENTATION_OPTIONS: { value: DeckFilmstripOrientation; label: string }[] = [
  { value: 'auto', label: DECK_FILMSTRIP_ORIENTATION_LABELS.auto },
  { value: 'vertical', label: DECK_FILMSTRIP_ORIENTATION_LABELS.vertical },
  { value: 'horizontal', label: DECK_FILMSTRIP_ORIENTATION_LABELS.horizontal },
];

const FILMSTRIP_LANDSCAPE_OPTIONS: { value: DeckFilmstripLandscapePolicy; label: string }[] = [
  { value: 'always_vertical', label: DECK_FILMSTRIP_LANDSCAPE_LABELS.always_vertical },
  { value: 'slack_auto', label: DECK_FILMSTRIP_LANDSCAPE_LABELS.slack_auto },
  { value: 'collapsed', label: DECK_FILMSTRIP_LANDSCAPE_LABELS.collapsed },
];

const ACTION_DOCK_OPTIONS: { value: DeckActionDockMode; label: string }[] = [
  { value: 'full', label: '完整图文' },
  { value: 'icons_only', label: '紧凑图标' },
  { value: 'hidden', label: '纯手势' },
];

function triggerSelectionHaptic() {
  if (Platform.OS !== 'web') {
    void Haptics.selectionAsync();
  }
}

interface SectionHeaderProps {
  icon: keyof typeof Ionicons.glyphMap;
  title: string;
  meta?: string;
  tone?: 'warm' | 'accent';
}

function SectionHeader({ icon, title, meta, tone = 'accent' }: SectionHeaderProps) {
  return (
    <View style={styles.sectionTitleRow}>
      <View style={styles.sectionTitleLeft}>
        <Ionicons
          name={icon}
          size={13}
          color={tone === 'warm' ? AppTheme.accentWarm : AppTheme.accent}
        />
        <Text style={styles.sectionTitle}>{title}</Text>
      </View>
      {meta ? (
        <View style={styles.sectionMetaBadge}>
          <Text style={styles.sectionMetaText}>{meta}</Text>
        </View>
      ) : null}
    </View>
  );
}

interface SegmentedRowProps<T extends string> {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onSelect: (value: T) => void;
  hint?: string;
}

function SegmentedRow<T extends string>({
  label,
  value,
  options,
  onSelect,
  hint,
}: SegmentedRowProps<T>) {
  return (
    <View style={styles.fieldBlock}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <View style={styles.segmentTrack}>
        {options.map((opt) => {
          const active = opt.value === value;
          return (
            <Pressable
              key={opt.value}
              onPress={() => {
                if (active) return;
                triggerSelectionHaptic();
                onSelect(opt.value);
              }}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              style={({ pressed }) => [
                styles.segmentItem,
                active && styles.segmentItemActive,
                pressed && !active && styles.segmentItemPressed,
              ]}
            >
              <Text
                style={[styles.segmentText, active && styles.segmentTextActive]}
                numberOfLines={1}
              >
                {opt.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
      {hint ? <Text style={styles.fieldHint}>{hint}</Text> : null}
    </View>
  );
}

interface SwitchRowProps {
  label: string;
  hint?: string;
  value: boolean;
  onValueChange: (next: boolean) => void;
  showDivider?: boolean;
}

function SwitchRow({ label, hint, value, onValueChange, showDivider = true }: SwitchRowProps) {
  return (
    <Pressable
      onPress={() => {
        triggerSelectionHaptic();
        onValueChange(!value);
      }}
      style={[styles.switchRow, showDivider && styles.switchRowDivider]}
      accessibilityRole="switch"
      accessibilityState={{ checked: value }}
      accessibilityLabel={label}
    >
      <View style={styles.switchTextWrap}>
        <Text style={styles.switchLabel} numberOfLines={1}>
          {label}
        </Text>
        {hint ? (
          <Text style={styles.switchHint} numberOfLines={1}>
            {hint}
          </Text>
        ) : null}
      </View>
      <Switch
        value={value}
        onValueChange={(next) => {
          triggerSelectionHaptic();
          onValueChange(next);
        }}
        trackColor={{
          false: Primitives.neutral[600],
          true: Primitives.amber.border,
        }}
        thumbColor={value ? AppTheme.accentWarm : Primitives.neutral[300]}
        ios_backgroundColor={Primitives.neutral[600]}
        style={Platform.OS === 'ios' ? styles.iosSwitchCompact : undefined}
      />
    </Pressable>
  );
}

function resolveCloudSyncVisual(tone: DeckDisplaySheetProps['cloudSyncTone']): {
  color: string;
  bg: string;
  border: string;
  icon: keyof typeof Ionicons.glyphMap;
} {
  switch (tone) {
    case 'error':
      return {
        color: AppTheme.danger,
        bg: Primitives.red.softBg,
        border: Primitives.red.border,
        icon: 'cloud-offline-outline',
      };
    case 'pending':
      return {
        color: AppTheme.accentWarm,
        bg: Primitives.amber.softBg,
        border: Primitives.amber.border,
        icon: 'cloud-upload-outline',
      };
    case 'busy':
      return {
        color: AppTheme.accent,
        bg: Primitives.blue.softBg,
        border: Primitives.blue.border,
        icon: 'sync-outline',
      };
    default:
      return {
        color: AppTheme.success,
        bg: Primitives.green.softBg,
        border: Primitives.green.border,
        icon: 'cloud-done-outline',
      };
  }
}

export function DeckDisplaySheet({
  visible,
  onClose,
  config,
  onPatchConfig,
  onSelectPreset,
  gestureMode,
  gestureModeLabel,
  onToggleGestureMode,
  zoomLockLabel,
  onCycleZoomLock,
  cloudSyncLabel,
  cloudSyncTone = 'ok',
  onPressCloudSync,
  onOpenGestureGuide,
  timeAnchorConfig,
  presetTimeAnchorId = null,
  presetTimeAnchorLabel = null,
  onChangeTimeAnchorOverride,
  onChangeTimeAnchorOverYearMode,
  onAddTimeAnchor,
  onEditTimeAnchor,
  isNasMode,
}: DeckDisplaySheetProps) {
  const insets = useSafeAreaInsets();
  const layout = useResponsiveLayout();
  const perfHudConfig = usePerfHudPreferences();
  const activePerfHudPreset = detectActivePerfHudPreset(perfHudConfig);
  const perfHudOnlyAlert = Boolean(perfHudConfig.onlyShowOnAlert);
  const summaryText = formatDeckDisplaySummary(config);
  const hudCounts = countVisibleHudComponents(config, { isNasMode });
  const cloudVisual = resolveCloudSyncVisual(cloudSyncTone);
  const [shortcutsExpanded, setShortcutsExpanded] = useState(Platform.OS === 'web');
  const [shortcutScope, setShortcutScope] = useState<CullShortcutScope>('deck');

  const resolvedGestureMode: CullGestureMode =
    gestureMode ??
    (gestureModeLabel.toLowerCase().includes('phoom') || gestureModeLabel.includes('上滑')
      ? 'phoom_up'
      : 'four_way');

  const shortcutsModel = useMemo(
    () =>
      buildCullKeyboardShortcutsModel({
        gestureMode: resolvedGestureMode,
        isNasMode,
        scope: shortcutScope,
      }),
    [isNasMode, resolvedGestureMode, shortcutScope],
  );

  const imageFitHint =
    config.imageFit === 'cover'
      ? '边缘可能裁切；进入「追脸验焦」时会自动切回完整原图。'
      : config.imageFit === 'smart'
        ? '同向且裁切 ≤18% 时自动铺满；验脸时自动切回完整原图。'
        : undefined;

  const navVisibleCount = [
    config.filmstripMode !== 'hidden',
    config.showProgressLine,
    config.showTopProgressChip,
    config.showTopModeChip,
  ].filter(Boolean).length;

  const overlayVisibleCount = [
    config.showExifHud,
    config.showMetaFooter,
    config.showFacePill,
    config.showCardBadges,
    config.showZoomLockBadge,
    config.showZoomMinimap,
    config.showResumeBanner,
    config.showCloudAutoJumpToast,
  ].filter(Boolean).length;

  const dockActiveCount =
    (config.actionDockMode !== 'hidden' ? 1 : 0) +
    (config.showUndoChip ? 1 : 0) +
    (!isNasMode && config.localAlbumDockDefaultOpen ? 1 : 0);
  const dockTotalCount = isNasMode ? 2 : 3;

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
    >
      <View style={[styles.backdrop, layout.isWide && styles.backdropWide]}>
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={onClose}
          accessible={false}
        />

        <View
          style={[
            styles.sheet,
            layout.isWide ? styles.sheetWide : styles.sheetPhone,
            {
              marginBottom: layout.isWide ? Math.max(insets.bottom, 20) : 0,
              paddingBottom: layout.isWide ? 16 : Math.max(insets.bottom + 12, 18),
            },
          ]}
        >
          <View style={styles.handle} />

          {/* Header */}
          <View style={styles.header}>
            <View style={styles.headerIconBox}>
              <Ionicons name="options-outline" size={18} color={AppTheme.accentWarm} />
            </View>
            <View style={styles.headerTextWrap}>
              <Text style={styles.title}>显示与布局</Text>
              <Text style={styles.subtitle} numberOfLines={2}>
                {summaryText} · {hudCounts.visible}/{hudCounts.total} 项开启
              </Text>
            </View>
            <Pressable
              onPress={() => {
                triggerSelectionHaptic();
                onClose();
              }}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="关闭显示与布局面板"
              style={({ pressed }) => [
                styles.closeBtn,
                pressed && { opacity: 0.72 },
              ]}
            >
              <Ionicons name="close" size={18} color={AppTheme.textSecondary} />
            </Pressable>
          </View>

          <ScrollView
            style={styles.scroll}
            contentContainerStyle={styles.scrollContent}
            showsVerticalScrollIndicator={false}
            bounces={false}
          >
            {/* 一键预设 */}
            <View style={styles.section}>
              <View style={styles.sectionTitleRow}>
                <Text style={styles.sectionTitle}>一键预设</Text>
                {config.presetId === 'custom' ? (
                  <View style={styles.customBadge}>
                    <Text style={styles.customBadgeText}>自定义</Text>
                  </View>
                ) : null}
              </View>
              <View style={styles.presetRow}>
                {PRESET_OPTIONS.map((preset) => {
                  const active = config.presetId === preset.id;
                  return (
                    <Pressable
                      key={preset.id}
                      onPress={() => {
                        triggerSelectionHaptic();
                        onSelectPreset(preset.id);
                      }}
                      accessibilityRole="button"
                      accessibilityState={{ selected: active }}
                      style={({ pressed }) => [
                        styles.presetCard,
                        active && styles.presetCardActive,
                        pressed && { opacity: 0.82 },
                      ]}
                    >
                      <Ionicons
                        name={preset.icon}
                        size={16}
                        color={active ? AppTheme.accentWarm : AppTheme.textSecondary}
                      />
                      <Text
                        style={[
                          styles.presetTitle,
                          active && styles.presetTitleActive,
                        ]}
                        numberOfLines={1}
                      >
                        {preset.label}
                      </Text>
                      <Text
                        style={[
                          styles.presetDesc,
                          active && styles.presetDescActive,
                        ]}
                        numberOfLines={1}
                      >
                        {preset.desc}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            {/* 实时布局蓝图预览台 */}
            <DeckHudBlueprintPreview
              config={config}
              onPatchConfig={onPatchConfig}
              isNasMode={isNasMode}
            />

            {/* 快捷工具栏 */}
            <View style={styles.section}>
              <Text style={styles.sectionTitle}>快捷工具栏</Text>
              <View style={styles.quickPillWrap}>
                <Pressable
                  onPress={() => {
                    triggerSelectionHaptic();
                    onOpenGestureGuide();
                  }}
                  accessibilityRole="button"
                  accessibilityLabel="打开手势与验脸说明"
                  style={({ pressed }) => [
                    styles.quickPill,
                    styles.quickPillWarmActive,
                    pressed && styles.quickPillPressed,
                  ]}
                >
                  <Ionicons name="help-circle-outline" size={14} color={AppTheme.accentWarm} />
                  <Text style={[styles.quickPillText, { color: AppTheme.accentWarm }]}>
                    手势说明 (?)
                  </Text>
                </Pressable>

                <Pressable
                  onPress={() => {
                    triggerSelectionHaptic();
                    onToggleGestureMode();
                  }}
                  accessibilityRole="button"
                  style={({ pressed }) => [
                    styles.quickPill,
                    pressed && styles.quickPillPressed,
                  ]}
                >
                  <Ionicons name="swap-horizontal-outline" size={14} color={AppTheme.accent} />
                  <Text style={styles.quickPillText}>手势模式 ({gestureModeLabel})</Text>
                </Pressable>

                {zoomLockLabel && onCycleZoomLock ? (
                  <Pressable
                    onPress={() => {
                      triggerSelectionHaptic();
                      onCycleZoomLock();
                    }}
                    accessibilityRole="button"
                    style={({ pressed }) => [
                      styles.quickPill,
                      pressed && styles.quickPillPressed,
                    ]}
                  >
                    <Ionicons name="scan-outline" size={14} color={AppTheme.accentWarm} />
                    <Text style={styles.quickPillText}>{zoomLockLabel}</Text>
                  </Pressable>
                ) : null}

                {isNasMode && cloudSyncLabel && onPressCloudSync ? (
                  <Pressable
                    onPress={() => {
                      triggerSelectionHaptic();
                      onPressCloudSync();
                    }}
                    accessibilityRole="button"
                    style={({ pressed }) => [
                      styles.quickPill,
                      {
                        backgroundColor: cloudVisual.bg,
                        borderColor: cloudVisual.border,
                      },
                      pressed && { opacity: 0.78 },
                    ]}
                  >
                    <Ionicons name={cloudVisual.icon} size={14} color={cloudVisual.color} />
                    <Text style={[styles.quickPillText, { color: cloudVisual.color }]}>
                      {cloudSyncLabel}
                    </Text>
                  </Pressable>
                ) : null}

                <Pressable
                  onPress={() => {
                    triggerSelectionHaptic();
                    void updatePerfHudPreferences({ enabled: !perfHudConfig.enabled });
                  }}
                  accessibilityRole="switch"
                  accessibilityState={{ checked: perfHudConfig.enabled }}
                  accessibilityLabel="性能 HUD"
                  style={({ pressed }) => [
                    styles.quickPill,
                    perfHudConfig.enabled && styles.quickPillHudActive,
                    pressed && styles.quickPillPressed,
                  ]}
                >
                  <Ionicons
                    name="speedometer-outline"
                    size={14}
                    color={perfHudConfig.enabled ? AppTheme.accent : AppTheme.textSecondary}
                  />
                  <Text
                    style={[
                      styles.quickPillText,
                      perfHudConfig.enabled && { color: AppTheme.accent },
                    ]}
                  >
                    {perfHudConfig.enabled ? '性能 HUD · 开' : '性能 HUD'}
                  </Text>
                </Pressable>

                {perfHudConfig.enabled ? (
                  <>
                    <Pressable
                      onPress={() => {
                        triggerSelectionHaptic();
                        void updatePerfHudPreferences({
                          passThrough: !perfHudConfig.passThrough,
                        });
                      }}
                      accessibilityRole="switch"
                      accessibilityState={{ checked: perfHudConfig.passThrough }}
                      accessibilityLabel="性能 HUD 手势穿透"
                      style={({ pressed }) => [
                        styles.quickPill,
                        styles.quickPillCompact,
                        perfHudConfig.passThrough && styles.quickPillWarmActive,
                        pressed && styles.quickPillPressed,
                      ]}
                    >
                      <Ionicons
                        name={perfHudConfig.passThrough ? 'hand-left-outline' : 'move-outline'}
                        size={12}
                        color={
                          perfHudConfig.passThrough
                            ? AppTheme.accentWarm
                            : AppTheme.textSecondary
                        }
                      />
                      <Text
                        style={[
                          styles.quickPillCompactText,
                          perfHudConfig.passThrough && { color: AppTheme.accentWarm },
                        ]}
                      >
                        穿透
                      </Text>
                    </Pressable>

                    <Pressable
                      onPress={() => {
                        triggerSelectionHaptic();
                        void updatePerfHudPreferences({
                          onlyShowOnAlert: !perfHudOnlyAlert,
                        });
                      }}
                      accessibilityRole="switch"
                      accessibilityState={{ checked: perfHudOnlyAlert }}
                      accessibilityLabel="性能 HUD 仅异常显形"
                      style={({ pressed }) => [
                        styles.quickPill,
                        styles.quickPillCompact,
                        perfHudOnlyAlert && styles.quickPillGreenActive,
                        pressed && styles.quickPillPressed,
                      ]}
                    >
                      <Ionicons
                        name="pulse-outline"
                        size={12}
                        color={perfHudOnlyAlert ? AppTheme.success : AppTheme.textSecondary}
                      />
                      <Text
                        style={[
                          styles.quickPillCompactText,
                          perfHudOnlyAlert && { color: AppTheme.success },
                        ]}
                      >
                        仅异常
                      </Text>
                    </Pressable>

                    {PERF_HUD_PRESETS.map((preset) => {
                      const active = activePerfHudPreset === preset.id;
                      return (
                        <Pressable
                          key={preset.id}
                          onPress={() => {
                            triggerSelectionHaptic();
                            void applyPerfHudPresetSelection(preset.id, {
                              autoEnable: true,
                            });
                          }}
                          accessibilityRole="button"
                          accessibilityState={{ selected: active }}
                          style={({ pressed }) => [
                            styles.quickPill,
                            styles.quickPillCompact,
                            active && styles.quickPillHudActive,
                            pressed && styles.quickPillPressed,
                          ]}
                        >
                          <Text
                            style={[
                              styles.quickPillCompactText,
                              active && { color: AppTheme.accent },
                            ]}
                            numberOfLines={1}
                          >
                            {preset.label}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </>
                ) : null}
              </View>
            </View>

            {/* 分组 1：画布与形态 */}
            <View style={styles.groupCard}>
              <SectionHeader
                icon="scan-outline"
                title="画布与形态"
                meta={DECK_HUD_CHROME_LABELS[config.hudChromeMode]}
                tone="warm"
              />
              <SegmentedRow
                label="界面形态"
                value={config.hudChromeMode}
                options={HUD_CHROME_OPTIONS}
                onSelect={(hudChromeMode) => onPatchConfig({ hudChromeMode })}
                hint="自适应悬浮启用全屏几何预算与原生 Liquid Glass；传统分栏保持独立上下留边布局。"
              />
              <SegmentedRow
                label="图片填充"
                value={config.imageFit}
                options={IMAGE_FIT_OPTIONS}
                onSelect={(imageFit) => onPatchConfig({ imageFit })}
                hint={imageFitHint}
              />
              <SegmentedRow
                label="画布宽度"
                value={config.stageWidthMode}
                options={STAGE_WIDTH_OPTIONS}
                onSelect={(stageWidthMode) => onPatchConfig({ stageWidthMode })}
              />
              <SegmentedRow
                label="已淘汰视觉"
                value={config.rejectVisualMode}
                options={REJECT_VISUAL_OPTIONS}
                onSelect={(rejectVisualMode) => onPatchConfig({ rejectVisualMode })}
                hint={
                  isNasMode
                    ? '区分「1★ 淘汰」照片的卡片提示强度，默认废片压暗。'
                    : '区分「待删」照片的卡片提示强度，默认废片压暗。'
                }
              />
              <View style={styles.switchCard}>
                <SwitchRow
                  label="浮标叠入黑边"
                  hint="半透明浮标可覆盖照片留边区域"
                  value={config.floatOverlaysInStage}
                  onValueChange={(floatOverlaysInStage) =>
                    onPatchConfig({ floatOverlaysInStage })
                  }
                />
                <SwitchRow
                  label="缩放/拖拽时自动淡出 HUD"
                  hint="查看焦点细节时临时隐藏四周控件"
                  value={config.hudAutoFadeOnInteract}
                  onValueChange={(hudAutoFadeOnInteract) =>
                    onPatchConfig({ hudAutoFadeOnInteract })
                  }
                  showDivider={false}
                />
              </View>
            </View>

            {/* 分组 2：胶片表与导航 */}
            <View style={styles.groupCard}>
              <SectionHeader
                icon="film-outline"
                title="胶片表与导航"
                meta={`${navVisibleCount}/4 开启`}
                tone="warm"
              />
              <SegmentedRow
                label="显示策略"
                value={config.filmstripMode}
                options={FILMSTRIP_OPTIONS}
                onSelect={(filmstripMode) => onPatchConfig({ filmstripMode })}
              />
              <SegmentedRow
                label="排列方向"
                value={config.filmstripOrientation}
                options={FILMSTRIP_ORIENTATION_OPTIONS}
                onSelect={(filmstripOrientation) => onPatchConfig({ filmstripOrientation })}
              />
              <SegmentedRow
                label="横屏展开策略"
                value={config.filmstripLandscapePolicy}
                options={FILMSTRIP_LANDSCAPE_OPTIONS}
                onSelect={(filmstripLandscapePolicy) =>
                  onPatchConfig({ filmstripLandscapePolicy })
                }
                hint="横屏且非固定横向时生效，可在上方蓝图切到横屏实时查看。"
              />
              <SegmentedRow
                label="顶栏精简度"
                value={config.topBarMode}
                options={TOP_BAR_OPTIONS}
                onSelect={(topBarMode) => onPatchConfig({ topBarMode })}
              />
              <View style={styles.switchCard}>
                <SwitchRow
                  label="顶部进度线"
                  value={config.showProgressLine}
                  onValueChange={(showProgressLine) => onPatchConfig({ showProgressLine })}
                />
                <SwitchRow
                  label="顶部计次胶囊"
                  value={config.showTopProgressChip}
                  onValueChange={(showTopProgressChip) =>
                    onPatchConfig({ showTopProgressChip })
                  }
                />
                <SwitchRow
                  label="手势模式微签"
                  hint="左上角范围与当前手势模式小签"
                  value={config.showTopModeChip}
                  onValueChange={(showTopModeChip) => onPatchConfig({ showTopModeChip })}
                  showDivider={false}
                />
              </View>
            </View>

            {/* 分组 3：信息与状态浮标 */}
            <View style={styles.groupCard}>
              <SectionHeader
                icon="pricetag-outline"
                title="信息与状态浮标"
                meta={`${overlayVisibleCount}/8 开启`}
                tone="accent"
              />
              <View style={styles.switchCard}>
                <SwitchRow
                  label="EXIF 参数条"
                  value={config.showExifHud}
                  onValueChange={(showExifHud) => onPatchConfig({ showExifHud })}
                />
                <SwitchRow
                  label="文件信息行 / 参数卡"
                  value={config.showMetaFooter}
                  onValueChange={(showMetaFooter) => onPatchConfig({ showMetaFooter })}
                />
                <SwitchRow
                  label="人脸闭眼浮标"
                  value={config.showFacePill}
                  onValueChange={(showFacePill) => onPatchConfig({ showFacePill })}
                />
                <SwitchRow
                  label="画布角标"
                  value={config.showCardBadges}
                  onValueChange={(showCardBadges) => onPatchConfig({ showCardBadges })}
                />
                <SwitchRow
                  label="缩放 / 追脸锁徽章"
                  value={config.showZoomLockBadge}
                  onValueChange={(showZoomLockBadge) =>
                    onPatchConfig({ showZoomLockBadge })
                  }
                />
                <SwitchRow
                  label="定位小地图"
                  hint="缩放/铺满/验脸时自动避让显示"
                  value={config.showZoomMinimap}
                  onValueChange={(showZoomMinimap) =>
                    onPatchConfig({ showZoomMinimap })
                  }
                />
                <SwitchRow
                  label="接续横幅"
                  value={config.showResumeBanner}
                  onValueChange={(showResumeBanner) => onPatchConfig({ showResumeBanner })}
                />
                <SwitchRow
                  label="跨端同步提示"
                  value={config.showCloudAutoJumpToast}
                  onValueChange={(showCloudAutoJumpToast) =>
                    onPatchConfig({ showCloudAutoJumpToast })
                  }
                  showDivider={false}
                />
              </View>
            </View>

            {/* 时间基准（宝宝月龄 / 纪念日）— 审片过程中可直接新建/切换/编辑 */}
            {timeAnchorConfig && onChangeTimeAnchorOverride ? (() => {
              const effectiveAnchor = resolveEffectiveTimeAnchor(
                timeAnchorConfig,
                presetTimeAnchorId,
              );
              const metaBadgeText =
                timeAnchorConfig.anchors.length === 0
                  ? '未配置'
                  : timeAnchorConfig.activeAnchorIdOverride === TIME_ANCHOR_OVERRIDE_OFF
                    ? '临时隐藏'
                    : effectiveAnchor
                      ? `${effectiveAnchor.emoji} ${effectiveAnchor.label}`
                      : '未启用';
              return (
                <View style={styles.groupCard}>
                  <SectionHeader
                    icon="time-outline"
                    title="时间基准（月龄 / 纪念日）"
                    meta={metaBadgeText}
                    tone="warm"
                  />
                  {timeAnchorConfig.anchors.length > 0 ? (
                    <>
                      <View style={styles.quickPillWrap}>
                        <Pressable
                          onPress={() => {
                            triggerSelectionHaptic();
                            onChangeTimeAnchorOverride(null);
                          }}
                          style={({ pressed }) => [
                            styles.quickPill,
                            styles.quickPillCompact,
                            timeAnchorConfig.activeAnchorIdOverride === null &&
                              styles.quickPillWarmActive,
                            pressed && styles.quickPillPressed,
                          ]}
                        >
                          <Text
                            style={[
                              styles.quickPillCompactText,
                              timeAnchorConfig.activeAnchorIdOverride === null && {
                                color: AppTheme.accentWarm,
                              },
                            ]}
                          >
                            {presetTimeAnchorLabel ? `跟随预设(${presetTimeAnchorLabel})` : '跟随预设'}
                          </Text>
                        </Pressable>
                        <Pressable
                          onPress={() => {
                            triggerSelectionHaptic();
                            onChangeTimeAnchorOverride(TIME_ANCHOR_OVERRIDE_OFF);
                          }}
                          style={({ pressed }) => [
                            styles.quickPill,
                            styles.quickPillCompact,
                            timeAnchorConfig.activeAnchorIdOverride === TIME_ANCHOR_OVERRIDE_OFF &&
                              styles.quickPillHudActive,
                            pressed && styles.quickPillPressed,
                          ]}
                        >
                          <Text
                            style={[
                              styles.quickPillCompactText,
                              timeAnchorConfig.activeAnchorIdOverride === TIME_ANCHOR_OVERRIDE_OFF && {
                                color: AppTheme.accent,
                              },
                            ]}
                          >
                            临时隐藏
                          </Text>
                        </Pressable>
                        {timeAnchorConfig.anchors.map((anchor) => {
                          const active = timeAnchorConfig.activeAnchorIdOverride === anchor.id;
                          return (
                            <Pressable
                              key={anchor.id}
                              onPress={() => {
                                triggerSelectionHaptic();
                                onChangeTimeAnchorOverride(anchor.id);
                              }}
                              style={({ pressed }) => [
                                styles.quickPill,
                                styles.quickPillCompact,
                                active && styles.quickPillWarmActive,
                                pressed && styles.quickPillPressed,
                              ]}
                            >
                              <Text
                                style={[
                                  styles.quickPillCompactText,
                                  active && { color: AppTheme.accentWarm },
                                ]}
                                numberOfLines={1}
                              >
                                {anchor.emoji} {anchor.label}
                              </Text>
                            </Pressable>
                          );
                        })}
                      </View>
                      {(onAddTimeAnchor || (effectiveAnchor && onEditTimeAnchor)) ? (
                        <View style={styles.anchorActionRow}>
                          {onAddTimeAnchor ? (
                            <Pressable
                              onPress={() => {
                                triggerSelectionHaptic();
                                onAddTimeAnchor();
                              }}
                              style={({ pressed }) => [
                                styles.quickPill,
                                styles.quickPillCompact,
                                styles.quickPillWarmActive,
                                pressed && styles.quickPillPressed,
                              ]}
                            >
                              <Ionicons name="add" size={13} color={AppTheme.accentWarm} />
                              <Text style={[styles.quickPillCompactText, { color: AppTheme.accentWarm }]}>
                                新增基准
                              </Text>
                            </Pressable>
                          ) : null}
                          {effectiveAnchor && onEditTimeAnchor ? (
                            <Pressable
                              onPress={() => {
                                triggerSelectionHaptic();
                                onEditTimeAnchor(effectiveAnchor);
                              }}
                              style={({ pressed }) => [
                                styles.quickPill,
                                styles.quickPillCompact,
                                pressed && styles.quickPillPressed,
                              ]}
                            >
                              <Ionicons name="create-outline" size={12} color={AppTheme.textSecondary} />
                              <Text style={styles.quickPillCompactText}>
                                编辑「{effectiveAnchor.label}」
                              </Text>
                            </Pressable>
                          ) : null}
                        </View>
                      ) : null}
                      {onChangeTimeAnchorOverYearMode ? (
                        <SegmentedRow
                          label="满 1 岁后显示格式"
                          value={timeAnchorConfig.overYearMode}
                          options={[
                            {
                              value: 'years_months_days',
                              label: TIME_ANCHOR_OVER_YEAR_LABELS.years_months_days,
                            },
                            {
                              value: 'total_months_days',
                              label: TIME_ANCHOR_OVER_YEAR_LABELS.total_months_days,
                            },
                          ]}
                          onSelect={onChangeTimeAnchorOverYearMode}
                          hint="底栏行首与横屏左卡同步生效，轻点徽章可切换累计第 N 天。"
                        />
                      ) : null}
                    </>
                  ) : (
                    <View style={styles.anchorEmptyBlock}>
                      <Text style={styles.fieldHint}>
                        添加宝宝出生日或其他纪念日后，会立即显示在当前审片台底栏行首与横屏左卡（仅存本机）。
                      </Text>
                      {onAddTimeAnchor ? (
                        <Pressable
                          onPress={() => {
                            triggerSelectionHaptic();
                            onAddTimeAnchor();
                          }}
                          accessibilityRole="button"
                          style={({ pressed }) => [
                            styles.anchorPrimaryBtn,
                            pressed && styles.quickPillPressed,
                          ]}
                        >
                          <Ionicons name="add-circle-outline" size={16} color={AppTheme.accentWarm} />
                          <Text style={styles.anchorPrimaryBtnText}>添加时间基准</Text>
                        </Pressable>
                      ) : null}
                    </View>
                  )}
                </View>
              );
            })() : null}

            {/* 分组 4：操作与交互坞 */}
            <View style={styles.groupCard}>
              <SectionHeader
                icon="apps-outline"
                title="操作与交互坞"
                meta={`${dockActiveCount}/${dockTotalCount} 开启`}
                tone="warm"
              />
              <SegmentedRow
                label="操作坞样式"
                value={config.actionDockMode}
                options={ACTION_DOCK_OPTIONS}
                onSelect={(actionDockMode) => onPatchConfig({ actionDockMode })}
                hint="竖屏渲染为底部水平岛，横屏渲染为右侧纵向拇指轨。"
              />
              <View style={styles.switchCard}>
                <SwitchRow
                  label="悬浮撤回微签"
                  value={config.showUndoChip}
                  onValueChange={(showUndoChip) => onPatchConfig({ showUndoChip })}
                  showDivider={!isNasMode}
                />
                {!isNasMode ? (
                  <SwitchRow
                    label="默认展开相册快捷坞"
                    value={config.localAlbumDockDefaultOpen}
                    onValueChange={(localAlbumDockDefaultOpen) =>
                      onPatchConfig({ localAlbumDockDefaultOpen })
                    }
                    showDivider={false}
                  />
                ) : null}
              </View>
            </View>

            {/* 键盘与外接快捷键速查 */}
            <View style={styles.groupCard}>
              <Pressable
                onPress={() => {
                  triggerSelectionHaptic();
                  setShortcutsExpanded((prev) => !prev);
                }}
                accessibilityRole="button"
                accessibilityState={{ expanded: shortcutsExpanded }}
                accessibilityLabel="键盘与外接快捷键速查"
                style={styles.sectionTitleRow}
              >
                <View style={styles.sectionTitleLeft}>
                  <Ionicons name="keypad-outline" size={13} color={AppTheme.accent} />
                  <Text style={styles.sectionTitle}>键盘与外接快捷键速查</Text>
                </View>
                <View style={styles.sectionTitleLeft}>
                  <View style={styles.sectionMetaBadge}>
                    <Text style={styles.sectionMetaText}>iPad / Mac / Web</Text>
                  </View>
                  <Ionicons
                    name={shortcutsExpanded ? 'chevron-up' : 'chevron-down'}
                    size={15}
                    color={AppTheme.textSecondary}
                  />
                </View>
              </Pressable>

              {shortcutsExpanded ? (
                <View style={styles.shortcutsBody}>
                  <View style={styles.quickPillWrap}>
                    {(
                      [
                        { id: 'deck', label: '主舞台' },
                        { id: 'audit', label: '连续核对' },
                        { id: 'compare', label: '初筛对比' },
                      ] as const
                    ).map((sc) => {
                      const active = shortcutScope === sc.id;
                      return (
                        <Pressable
                          key={sc.id}
                          onPress={() => {
                            triggerSelectionHaptic();
                            setShortcutScope(sc.id);
                          }}
                          accessibilityRole="tab"
                          accessibilityState={{ selected: active }}
                          style={[
                            styles.quickPill,
                            styles.quickPillCompact,
                            active && styles.quickPillHudActive,
                          ]}
                        >
                          <Text
                            style={[
                              styles.quickPillCompactText,
                              active && { color: AppTheme.accent },
                            ]}
                          >
                            {sc.label}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                  <View style={styles.shortcutList}>
                    {shortcutsModel.items.map((item) => (
                      <View
                        key={`${shortcutsModel.scope}-${item.keys}`}
                        style={styles.shortcutRow}
                      >
                        <View style={styles.shortcutKeyBadge}>
                          <Text style={styles.shortcutKeyText}>{item.keys}</Text>
                        </View>
                        <Text style={styles.shortcutActionText} numberOfLines={2}>
                          {item.action}
                        </Text>
                      </View>
                    ))}
                  </View>
                </View>
              ) : null}
            </View>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.38)',
    justifyContent: 'flex-end',
  },
  backdropWide: {
    paddingHorizontal: 16,
    alignItems: 'center',
  },
  sheet: {
    backgroundColor: DesignTokens.surface.canvas,
    borderColor: DesignTokens.border.card,
    paddingHorizontal: 16,
    paddingTop: 10,
  },
  sheetPhone: {
    width: '100%',
    maxHeight: '84%',
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    borderTopWidth: 1,
  },
  sheetWide: {
    width: '100%',
    maxWidth: 540,
    maxHeight: '80%',
    borderRadius: 22,
    borderWidth: 1,
  },
  handle: {
    width: 36,
    height: 4,
    borderRadius: 2,
    backgroundColor: Primitives.neutral[500],
    alignSelf: 'center',
    marginBottom: 10,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 11,
    paddingBottom: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: DesignTokens.border.subtle,
  },
  headerIconBox: {
    width: 36,
    height: 36,
    borderRadius: 11,
    backgroundColor: Primitives.amber.softBg,
    borderWidth: 1,
    borderColor: Primitives.amber.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTextWrap: {
    flex: 1,
    minWidth: 0,
  },
  title: {
    color: AppTheme.textPrimary,
    fontSize: 16,
    fontWeight: '800',
  },
  subtitle: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    lineHeight: 15,
    marginTop: 2,
    fontVariant: ['tabular-nums'],
  },
  closeBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: DesignTokens.surface.elevated,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: DesignTokens.border.card,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scroll: {
    flexShrink: 1,
  },
  scrollContent: {
    paddingTop: 14,
    paddingBottom: 10,
    gap: 14,
  },
  section: {
    gap: 9,
  },
  groupCard: {
    gap: 10,
    padding: 12,
    borderRadius: DesignTokens.radius.xl,
    backgroundColor: DesignTokens.surface.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: DesignTokens.border.card,
  },
  sectionTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  sectionTitleLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  sectionTitle: {
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 0.2,
  },
  sectionMetaBadge: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: DesignTokens.radius.sm,
    backgroundColor: DesignTokens.readOnly.badgeNeutralBg,
  },
  sectionMetaText: {
    color: AppTheme.textSecondary,
    fontSize: 10,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  customBadge: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: DesignTokens.radius.sm,
    backgroundColor: DesignTokens.readOnly.badgeAccentBg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: Primitives.blue.border,
  },
  customBadgeText: {
    color: AppTheme.accent,
    fontSize: 10,
    fontWeight: '700',
  },
  presetRow: {
    flexDirection: 'row',
    gap: 8,
  },
  presetCard: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 3,
    paddingVertical: 10,
    paddingHorizontal: 6,
    borderRadius: DesignTokens.radius.lg,
    backgroundColor: DesignTokens.surface.card,
    borderWidth: 1,
    borderColor: DesignTokens.border.card,
  },
  presetCardActive: {
    backgroundColor: Primitives.amber.softBg,
    borderColor: Primitives.amber.border,
  },
  presetTitle: {
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '700',
    marginTop: 1,
  },
  presetTitleActive: {
    color: AppTheme.accentWarm,
  },
  presetDesc: {
    color: AppTheme.textSecondary,
    fontSize: 10,
  },
  presetDescActive: {
    color: AppTheme.accentWarm,
    opacity: 0.85,
  },
  quickPillWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  quickPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: DesignTokens.radius.pill,
    backgroundColor: DesignTokens.surface.elevated,
    borderWidth: 1,
    borderColor: DesignTokens.border.interactive,
  },
  quickPillPressed: {
    opacity: 0.72,
  },
  quickPillCompact: {
    paddingHorizontal: 9,
    paddingVertical: 5,
    gap: 4,
  },
  quickPillHudActive: {
    backgroundColor: Primitives.blue.softBg,
    borderColor: Primitives.blue.border,
  },
  quickPillWarmActive: {
    backgroundColor: Primitives.amber.softBg,
    borderColor: Primitives.amber.border,
  },
  quickPillGreenActive: {
    backgroundColor: Primitives.green.softBg,
    borderColor: Primitives.green.border,
  },
  quickPillText: {
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '600',
  },
  quickPillCompactText: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontWeight: '600',
  },
  fieldBlock: {
    gap: 6,
  },
  fieldLabel: {
    color: AppTheme.textPrimary,
    fontSize: 12.5,
    fontWeight: '600',
  },
  fieldHint: {
    color: AppTheme.textTertiary,
    fontSize: 11,
    lineHeight: 15,
  },
  segmentTrack: {
    flexDirection: 'row',
    gap: 4,
    padding: 3,
    borderRadius: DesignTokens.radius.md,
    backgroundColor: DesignTokens.surface.recessed,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: DesignTokens.border.card,
  },
  segmentItem: {
    flex: 1,
    minHeight: 33,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 5,
  },
  segmentItemActive: {
    backgroundColor: AppTheme.surfaceElevated,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: Primitives.amber.border,
  },
  segmentItemPressed: {
    backgroundColor: DesignTokens.surface.pressed,
  },
  segmentText: {
    color: AppTheme.textSecondary,
    fontSize: 11.5,
    fontWeight: '600',
  },
  segmentTextActive: {
    color: AppTheme.accentWarm,
    fontWeight: '700',
  },
  switchCard: {
    borderRadius: DesignTokens.radius.lg,
    backgroundColor: DesignTokens.surface.recessed,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: DesignTokens.border.subtle,
    paddingHorizontal: 12,
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 44,
    gap: 12,
    paddingVertical: 4,
  },
  switchRowDivider: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: DesignTokens.border.subtle,
  },
  switchTextWrap: {
    flex: 1,
    minWidth: 0,
    gap: 1,
  },
  switchLabel: {
    color: AppTheme.textPrimary,
    fontSize: 13,
    fontWeight: '500',
  },
  switchHint: {
    color: AppTheme.textTertiary,
    fontSize: 10.5,
    lineHeight: 14,
  },
  iosSwitchCompact: {
    transform: [{ scaleX: 0.86 }, { scaleY: 0.86 }],
  },
  anchorEmptyBlock: {
    gap: 10,
  },
  anchorActionRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  anchorPrimaryBtn: {
    minHeight: 40,
    borderRadius: DesignTokens.radius.lg,
    borderWidth: 1,
    borderColor: Primitives.amber.border,
    backgroundColor: Primitives.amber.softBg,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 14,
  },
  anchorPrimaryBtnText: {
    color: AppTheme.accentWarm,
    fontSize: 13,
    fontWeight: '700',
  },
  shortcutsBody: {
    gap: 9,
    paddingTop: 2,
  },
  shortcutList: {
    gap: 6,
  },
  shortcutRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  shortcutKeyBadge: {
    minWidth: 56,
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 6,
    backgroundColor: DesignTokens.surface.recessed,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: DesignTokens.border.interactive,
    alignItems: 'center',
  },
  shortcutKeyText: {
    color: AppTheme.accentWarm,
    fontSize: 10.5,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  shortcutActionText: {
    flex: 1,
    color: AppTheme.textSecondary,
    fontSize: 11.5,
    lineHeight: 15,
  },
});
