/**
 * 滑卡审片台「显示与布局」实时预览配置抽屉：
 * - 使用较轻的半透明遮罩（rgba(0,0,0,0.35)），方便用户调节画布比例、宽度、浮标与工具栏时实时看到背后照片与 HUD 变化；
 * - iPad 宽屏下渲染为底部居中的圆角浮动卡片（maxWidth: 520），手机端为紧凑底部抽屉；
 * - 集中收纳精简顶栏下沉的快捷动作（手势说明、手势模式切换、追脸锁、NAS 云同步状态）。
 */
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import React from 'react';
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

import { AppTheme } from '@/constants/theme';
import {
  DECK_HUD_CHROME_LABELS,
  formatDeckDisplaySummary,
  type DeckActionDockMode,
  type DeckDisplayConfig,
  type DeckFilmstripMode,
  type DeckHudChromeMode,
  type DeckImageFitMode,
  type DeckLayoutPresetId,
  type DeckStageWidthMode,
  type DeckTopBarMode,
} from '@/lib/photo-cull/deckDisplayModel';
import { useResponsiveLayout } from '@/lib/responsive/useResponsiveLayout';

export interface DeckDisplaySheetProps {
  visible: boolean;
  onClose: () => void;
  config: DeckDisplayConfig;
  onPatchConfig: (patch: Partial<DeckDisplayConfig>) => void;
  onSelectPreset: (presetId: Exclude<DeckLayoutPresetId, 'custom'>) => void;
  // Compact top-bar quick actions tucked inside this secondary menu:
  gestureModeLabel: string;
  onToggleGestureMode: () => void;
  zoomLockLabel?: string;
  onCycleZoomLock?: () => void;
  cloudSyncLabel?: string;
  cloudSyncTone?: 'ok' | 'busy' | 'pending' | 'error';
  onPressCloudSync?: () => void;
  onOpenGestureGuide: () => void;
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
  { id: 'professional', label: '专业全显', desc: '参数与胶片', icon: 'layers-outline' },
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

const TOP_BAR_OPTIONS: { value: DeckTopBarMode; label: string }[] = [
  { value: 'compact', label: '精简' },
  { value: 'full', label: '完整' },
];

const FILMSTRIP_OPTIONS: { value: DeckFilmstripMode; label: string }[] = [
  { value: 'always', label: '始终' },
  { value: 'burst_only', label: '仅连拍' },
  { value: 'hidden', label: '隐藏' },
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
  value: boolean;
  onValueChange: (next: boolean) => void;
  showDivider?: boolean;
}

function SwitchRow({ label, value, onValueChange, showDivider = true }: SwitchRowProps) {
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
      <Text style={styles.switchLabel} numberOfLines={1}>
        {label}
      </Text>
      <Switch
        value={value}
        onValueChange={(next) => {
          triggerSelectionHaptic();
          onValueChange(next);
        }}
        trackColor={{
          false: 'rgba(255,255,255,0.16)',
          true: 'rgba(255,179,71,0.72)',
        }}
        thumbColor={value ? AppTheme.accentWarm : '#D1D5DB'}
        ios_backgroundColor="rgba(255,255,255,0.16)"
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
        bg: 'rgba(255,107,107,0.14)',
        border: 'rgba(255,107,107,0.45)',
        icon: 'cloud-offline-outline',
      };
    case 'pending':
      return {
        color: AppTheme.accentWarm,
        bg: 'rgba(255,179,71,0.14)',
        border: 'rgba(255,179,71,0.45)',
        icon: 'cloud-upload-outline',
      };
    case 'busy':
      return {
        color: AppTheme.accent,
        bg: 'rgba(77,163,255,0.14)',
        border: 'rgba(77,163,255,0.45)',
        icon: 'sync-outline',
      };
    default:
      return {
        color: AppTheme.success,
        bg: 'rgba(74,222,128,0.12)',
        border: 'rgba(74,222,128,0.38)',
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
  gestureModeLabel,
  onToggleGestureMode,
  zoomLockLabel,
  onCycleZoomLock,
  cloudSyncLabel,
  cloudSyncTone = 'ok',
  onPressCloudSync,
  onOpenGestureGuide,
  isNasMode,
}: DeckDisplaySheetProps) {
  const insets = useSafeAreaInsets();
  const layout = useResponsiveLayout();
  const summaryText = formatDeckDisplaySummary(config);
  const cloudVisual = resolveCloudSyncVisual(cloudSyncTone);

  const imageFitHint =
    config.imageFit === 'cover'
      ? '边缘可能裁切；进入「追脸验焦」时会自动切回完整原图。'
      : config.imageFit === 'smart'
        ? '同向且裁切 ≤18% 时自动铺满；验脸时自动切回完整原图。'
        : undefined;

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
                {summaryText}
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
            {/* 1. 一键预设 */}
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

            {/* 2. 快捷工具栏 */}
            <View style={styles.section}>
              <Text style={styles.sectionTitle}>快捷工具栏</Text>
              <View style={styles.quickPillWrap}>
                <Pressable
                  onPress={() => {
                    triggerSelectionHaptic();
                    onOpenGestureGuide();
                  }}
                  accessibilityRole="button"
                  style={({ pressed }) => [
                    styles.quickPill,
                    pressed && styles.quickPillPressed,
                  ]}
                >
                  <Ionicons name="help-circle-outline" size={14} color={AppTheme.textPrimary} />
                  <Text style={styles.quickPillText}>手势说明 (?)</Text>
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
              </View>
            </View>

            {/* 3. 画布显示 */}
            <View style={styles.section}>
              <Text style={styles.sectionTitle}>画布显示</Text>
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
              <View style={styles.switchCard}>
                <SwitchRow
                  label="浮标半透明叠入画布黑边"
                  value={config.floatOverlaysInStage}
                  onValueChange={(floatOverlaysInStage) =>
                    onPatchConfig({ floatOverlaysInStage })
                  }
                  showDivider={false}
                />
              </View>
            </View>

            {/* 4. 工具栏与信息层 */}
            <View style={styles.section}>
              <Text style={styles.sectionTitle}>工具栏与信息层</Text>
              <SegmentedRow
                label="顶栏精简度"
                value={config.topBarMode}
                options={TOP_BAR_OPTIONS}
                onSelect={(topBarMode) => onPatchConfig({ topBarMode })}
              />
              <SegmentedRow
                label="邻近胶片条"
                value={config.filmstripMode}
                options={FILMSTRIP_OPTIONS}
                onSelect={(filmstripMode) => onPatchConfig({ filmstripMode })}
              />
              <SegmentedRow
                label="底部操作栏"
                value={config.actionDockMode}
                options={ACTION_DOCK_OPTIONS}
                onSelect={(actionDockMode) => onPatchConfig({ actionDockMode })}
              />

              <View style={styles.switchCard}>
                <SwitchRow
                  label="EXIF 参数条"
                  value={config.showExifHud}
                  onValueChange={(showExifHud) => onPatchConfig({ showExifHud })}
                />
                <SwitchRow
                  label="文件信息行"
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
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.35)',
    justifyContent: 'flex-end',
  },
  backdropWide: {
    paddingHorizontal: 16,
    alignItems: 'center',
  },
  sheet: {
    backgroundColor: 'rgba(22,25,34,0.95)',
    borderColor: 'rgba(255,255,255,0.14)',
    paddingHorizontal: 16,
    paddingTop: 10,
  },
  sheetPhone: {
    width: '100%',
    maxHeight: '78%',
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    borderTopWidth: 1,
  },
  sheetWide: {
    width: '100%',
    maxWidth: 520,
    maxHeight: '72%',
    borderRadius: 22,
    borderWidth: 1,
  },
  handle: {
    width: 36,
    height: 4,
    borderRadius: 2,
    backgroundColor: 'rgba(255,255,255,0.22)',
    alignSelf: 'center',
    marginBottom: 10,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 11,
    paddingBottom: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: 'rgba(255,255,255,0.1)',
  },
  headerIconBox: {
    width: 36,
    height: 36,
    borderRadius: 11,
    backgroundColor: 'rgba(255,179,71,0.14)',
    borderWidth: 1,
    borderColor: 'rgba(255,179,71,0.42)',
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
  },
  closeBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: 'rgba(255,255,255,0.08)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.14)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  scroll: {
    flexShrink: 1,
  },
  scrollContent: {
    paddingTop: 14,
    paddingBottom: 6,
    gap: 16,
  },
  section: {
    gap: 9,
  },
  sectionTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  sectionTitle: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.4,
  },
  customBadge: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 999,
    backgroundColor: 'rgba(77,163,255,0.14)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(77,163,255,0.45)',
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
    borderRadius: 12,
    backgroundColor: 'rgba(255,255,255,0.05)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.1)',
  },
  presetCardActive: {
    backgroundColor: 'rgba(255,179,71,0.16)',
    borderColor: 'rgba(255,179,71,0.68)',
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
    color: 'rgba(255,179,71,0.85)',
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
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.06)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.12)',
  },
  quickPillPressed: {
    opacity: 0.72,
  },
  quickPillText: {
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '600',
  },
  fieldBlock: {
    gap: 6,
  },
  fieldLabel: {
    color: AppTheme.textPrimary,
    fontSize: 13,
    fontWeight: '600',
  },
  fieldHint: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    lineHeight: 15,
  },
  segmentTrack: {
    flexDirection: 'row',
    gap: 4,
    padding: 3,
    borderRadius: 11,
    backgroundColor: 'rgba(0,0,0,0.3)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.1)',
  },
  segmentItem: {
    flex: 1,
    minHeight: 33,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 6,
  },
  segmentItemActive: {
    backgroundColor: AppTheme.surfaceElevated,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,179,71,0.55)',
  },
  segmentItemPressed: {
    backgroundColor: 'rgba(255,255,255,0.06)',
  },
  segmentText: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    fontWeight: '600',
  },
  segmentTextActive: {
    color: AppTheme.accentWarm,
    fontWeight: '700',
  },
  switchCard: {
    borderRadius: 12,
    backgroundColor: 'rgba(255,255,255,0.04)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.1)',
    paddingHorizontal: 12,
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 44,
    gap: 12,
  },
  switchRowDivider: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: 'rgba(255,255,255,0.08)',
  },
  switchLabel: {
    flex: 1,
    color: AppTheme.textPrimary,
    fontSize: 13,
    fontWeight: '500',
  },
  iosSwitchCompact: {
    transform: [{ scaleX: 0.86 }, { scaleY: 0.86 }],
  },
});
