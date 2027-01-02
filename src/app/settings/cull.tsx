import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import { DeckHudBlueprintPreview } from '@/components/photo-cull/DeckHudBlueprintPreview';
import {
  QualityHelpButton,
  QualityHelpOverlay,
} from '@/components/photo-cull/QualityHelpOverlay';
import { TimeAnchorModal } from '@/components/photo-cull/TimeAnchorModal';
import { SectionHeader } from '@/components/SectionHeader';
import {
  SettingsSubPageShell,
  SettingsWebConfirmModal,
  SwitchRow,
  navigateSettingsBack,
  settingsSharedStyles as styles,
  useSettingsFeedback,
} from '@/components/settings/SettingsSectionPrimitives';
import { AppTheme, Primitives } from '@/constants/theme';
import {
  NIMA_MODEL_LICENSE_NOTICE,
  createEmptyNimaModelsStatus,
  formatShortSha256,
  getNimaModelSpec,
  hasConfiguredNimaDownload,
  type NimaModelKind,
  type NimaModelsStatus,
} from '@/lib/photo-cull/nimaModelPolicy';
import {
  deleteNimaModels,
  downloadNimaModel,
  getNimaPlatformKey,
  importNimaModelFromFile,
  inspectNimaModelsStatus,
  isNimaSandboxSupported,
  loadQualityEnginePref,
  saveQualityEnginePref,
  subscribeNimaModelsStatus,
  subscribeQualityEnginePref,
} from '@/lib/photo-cull/nimaModelStore';
import type { QualityEngineMode } from '@/lib/photo-cull/qualityScoring';
import { formatBytesHuman } from '@/lib/storage/storagePolicy';
import {
  DEFAULT_TIME_ANCHOR_CONFIG,
  TIME_ANCHOR_OVER_YEAR_LABELS,
  computeCalendarElapsed,
  deleteTimeAnchor,
  formatAnchorDateTimeDisplay,
  formatTimeAnchorDetail,
  upsertTimeAnchor,
  type TimeAnchor,
  type TimeAnchorConfig,
  type TimeAnchorOverYearMode,
} from '@/lib/photo-cull/timeAnchorModel';
import {
  loadTimeAnchorConfig,
  patchTimeAnchorConfig,
  saveTimeAnchorConfig,
  subscribeTimeAnchorConfig,
} from '@/lib/settings/timeAnchorStorage';
import {
  DECK_FILMSTRIP_LANDSCAPE_LABELS,
  DECK_FILMSTRIP_ORIENTATION_LABELS,
  DECK_HUD_CHROME_LABELS,
  DECK_LAYOUT_PRESET_LABELS,
  DECK_REJECT_VISUAL_MODE_LABELS,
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
  type DeckRejectVisualMode,
  type DeckStageWidthMode,
  type DeckTopBarMode,
  type NamedDeckLayoutPresetId,
} from '@/lib/photo-cull/deckDisplayModel';
import type { CullGestureMode, CullSortOrder, SynologyPhotosSpace } from '@/lib/photo-cull/types';
import { useResponsiveLayout } from '@/lib/responsive/useResponsiveLayout';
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

const DECK_REJECT_VISUAL_OPTIONS: readonly {
  value: DeckRejectVisualMode;
  label: string;
}[] = [
  { value: 'border', label: DECK_REJECT_VISUAL_MODE_LABELS.border },
  { value: 'dim', label: DECK_REJECT_VISUAL_MODE_LABELS.dim },
  { value: 'stamp', label: DECK_REJECT_VISUAL_MODE_LABELS.stamp },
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

const QUALITY_ENGINE_OPTIONS: readonly {
  value: QualityEngineMode;
  label: string;
  hint: string;
}[] = [
  { value: 'system', label: '系统引擎（默认）', hint: 'Laplacian + 曝光 + 闭眼' },
  { value: 'nima', label: 'NIMA', hint: 'idealo 双模型评分' },
  { value: 'compare', label: '双引擎对比', hint: '并排分数与一致率' },
];

export default function SettingsCullScreen() {
  const router = useRouter();
  const layout = useResponsiveLayout();
  const { banner, showBanner, webConfirm, setWebConfirm, haptic, isMountedRef } =
    useSettingsFeedback();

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
  const [timeAnchorConfig, setTimeAnchorConfig] = useState<TimeAnchorConfig>(
    DEFAULT_TIME_ANCHOR_CONFIG,
  );
  const [anchorModalState, setAnchorModalState] = useState<{
    open: boolean;
    editing: TimeAnchor | null;
  }>({ open: false, editing: null });
  const [qualityEngine, setQualityEngine] = useState<QualityEngineMode>('system');
  const [qualityHelpOpen, setQualityHelpOpen] = useState(false);
  const [nimaStatus, setNimaStatus] = useState<NimaModelsStatus>(() =>
    createEmptyNimaModelsStatus(isNimaSandboxSupported()),
  );
  const [nimaExpanded, setNimaExpanded] = useState(false);
  const [nimaTargetKind, setNimaTargetKind] = useState<NimaModelKind>('technical');
  const [nimaUrlInput, setNimaUrlInput] = useState('');
  const [nimaShaInput, setNimaShaInput] = useState('');
  const [nimaBusyAction, setNimaBusyAction] = useState<'download' | 'import' | 'delete' | null>(null);
  const [nimaProgressText, setNimaProgressText] = useState<string | null>(null);

  const applyDeckDisplayState = useCallback((next: DeckDisplayConfig) => {
    deckDisplayRef.current = next;
    setDeckDisplay(next);
  }, []);

  const refreshAll = useCallback(async () => {
    const [cullUi, nextDeckDisplay, nextAnchorCfg, nextEngine, nextNimaStatus] =
      await Promise.all([
        loadGlobalPhotoCullUiPrefs().catch(() => null),
        loadDeckDisplayConfig().catch(() => null),
        loadTimeAnchorConfig().catch(() => null),
        loadQualityEnginePref().catch(() => null),
        inspectNimaModelsStatus().catch(() => null),
      ]);
    if (!isMountedRef.current) return;
    if (cullUi) setPhotoCullUi(cullUi);
    if (nextDeckDisplay) applyDeckDisplayState(nextDeckDisplay);
    if (nextAnchorCfg) setTimeAnchorConfig(nextAnchorCfg);
    if (nextEngine) setQualityEngine(nextEngine);
    if (nextNimaStatus) setNimaStatus(nextNimaStatus);
  }, [applyDeckDisplayState, isMountedRef]);

  useEffect(() => {
    const unsubCull = subscribeGlobalPhotoCullUiPrefs((next) => {
      if (isMountedRef.current) setPhotoCullUi(next);
    });
    const unsubDeck = subscribeDeckDisplayConfig((next) => {
      if (isMountedRef.current) applyDeckDisplayState(next);
    });
    const unsubAnchors = subscribeTimeAnchorConfig((next) => {
      if (isMountedRef.current) setTimeAnchorConfig(next);
    });
    const unsubEngine = subscribeQualityEnginePref((next) => {
      if (isMountedRef.current) setQualityEngine(next);
    });
    const unsubNima = subscribeNimaModelsStatus((next) => {
      if (isMountedRef.current) setNimaStatus(next);
    });
    return () => {
      unsubCull();
      unsubDeck();
      unsubAnchors();
      unsubEngine();
      unsubNima();
    };
  }, [applyDeckDisplayState, isMountedRef]);

  useFocusEffect(
    useCallback(() => {
      void refreshAll();
    }, [refreshAll]),
  );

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
    [haptic, isMountedRef, showBanner],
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
    [applyDeckDisplayState, haptic, isMountedRef, showBanner],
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
    [applyDeckDisplayState, haptic, isMountedRef, showBanner],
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
    showBanner(
      'success',
      '已重置追脸验焦首次引导（下次开启验脸放大时自动展示；完整手势与快捷键可在审片台「显示与布局」菜单随时打开）',
    );
  }, [haptic, isMountedRef, showBanner]);

  const handleSaveTimeAnchor = useCallback(
    async (draft: Omit<TimeAnchor, 'id' | 'updatedAt'> & { id?: string }) => {
      try {
        const { config: next } = upsertTimeAnchor(timeAnchorConfig, draft);
        const saved = await saveTimeAnchorConfig(next);
        if (isMountedRef.current) {
          setTimeAnchorConfig(saved);
          setAnchorModalState({ open: false, editing: null });
        }
        showBanner('success', draft.id ? '已更新时间基准' : '已添加时间基准');
      } catch {
        showBanner('danger', '保存时间基准失败');
      }
    },
    [isMountedRef, showBanner, timeAnchorConfig],
  );

  const handleDeleteTimeAnchor = useCallback(
    async (anchorId: string) => {
      try {
        const next = deleteTimeAnchor(timeAnchorConfig, anchorId);
        const saved = await saveTimeAnchorConfig(next);
        if (isMountedRef.current) {
          setTimeAnchorConfig(saved);
          setAnchorModalState({ open: false, editing: null });
        }
        showBanner('success', '已删除时间基准');
      } catch {
        showBanner('danger', '删除时间基准失败');
      }
    },
    [isMountedRef, showBanner, timeAnchorConfig],
  );

  const handleChangeOverYearMode = useCallback(
    async (overYearMode: TimeAnchorOverYearMode) => {
      haptic('selection');
      setTimeAnchorConfig((prev) => ({ ...prev, overYearMode }));
      try {
        const saved = await patchTimeAnchorConfig({ overYearMode });
        if (isMountedRef.current) setTimeAnchorConfig(saved);
        showBanner(
          'success',
          `满 1 岁后格式已切换为「${TIME_ANCHOR_OVER_YEAR_LABELS[overYearMode]}」`,
        );
      } catch {
        showBanner('danger', '保存显示格式失败');
      }
    },
    [haptic, isMountedRef, showBanner],
  );

  const handleChangeQualityEngine = useCallback(
    async (mode: QualityEngineMode) => {
      haptic('selection');
      setQualityEngine(mode);
      try {
        const saved = await saveQualityEnginePref(mode);
        if (isMountedRef.current) setQualityEngine(saved);
        if ((saved === 'nima' || saved === 'compare') && !nimaStatus.ready) {
          showBanner(
            'warn',
            '已保存引擎偏好；NIMA 模型尚未就绪，扫描时将自动回退系统引擎，请先下载或导入模型',
          );
          setNimaExpanded(true);
        } else {
          const label =
            saved === 'system' ? '系统引擎' : saved === 'nima' ? 'NIMA' : '双引擎对比';
          showBanner('success', `智能初筛引擎已切换为「${label}」`);
        }
      } catch {
        showBanner('danger', '保存智能初筛引擎偏好失败');
      }
    },
    [haptic, isMountedRef, nimaStatus.ready, showBanner],
  );

  const handleDownloadNima = useCallback(async () => {
    haptic('selection');
    setNimaBusyAction('download');
    setNimaProgressText('正在下载并校验…');
    try {
      const installed = await downloadNimaModel({
        kind: nimaTargetKind,
        url: nimaUrlInput.trim() || undefined,
        expectedSha256: nimaShaInput.trim() || undefined,
        onProgress: (written, total) => {
          if (!isMountedRef.current) return;
          if (total > 0) {
            const pct = Math.min(100, Math.round((written / total) * 100));
            setNimaProgressText(`下载中 ${pct}%（${formatBytesHuman(written)}）`);
          } else {
            setNimaProgressText(`下载中 ${formatBytesHuman(written)}…`);
          }
        },
      });
      const updated = await inspectNimaModelsStatus();
      if (isMountedRef.current) setNimaStatus(updated);
      haptic('success');
      showBanner(
        'success',
        `已校验并安装 NIMA ${nimaTargetKind === 'technical' ? '技术' : '美学'}模型（${formatBytesHuman(installed.sizeBytes)}）`,
      );
    } catch (err) {
      haptic('warn');
      showBanner(
        'danger',
        err instanceof Error ? err.message : '下载或校验 NIMA 模型失败',
      );
    } finally {
      if (isMountedRef.current) {
        setNimaBusyAction(null);
        setNimaProgressText(null);
      }
    }
  }, [haptic, isMountedRef, nimaShaInput, nimaTargetKind, nimaUrlInput, showBanner]);

  const handleImportNima = useCallback(async () => {
    haptic('selection');
    setNimaBusyAction('import');
    setNimaProgressText('正在校验并导入…');
    try {
      const installed = await importNimaModelFromFile({
        kind: nimaTargetKind,
        expectedSha256: nimaShaInput.trim() || undefined,
      });
      if (!installed) return;
      const updated = await inspectNimaModelsStatus();
      if (isMountedRef.current) setNimaStatus(updated);
      haptic('success');
      showBanner(
        'success',
        nimaShaInput.trim()
          ? `已校验 SHA-256 并导入 NIMA ${nimaTargetKind === 'technical' ? '技术' : '美学'}模型`
          : `已导入 NIMA ${nimaTargetKind === 'technical' ? '技术' : '美学'}模型（${formatBytesHuman(installed.sizeBytes)}）`,
      );
    } catch (err) {
      haptic('warn');
      showBanner(
        'danger',
        err instanceof Error ? err.message : '导入 NIMA 模型失败',
      );
    } finally {
      if (isMountedRef.current) {
        setNimaBusyAction(null);
        setNimaProgressText(null);
      }
    }
  }, [haptic, isMountedRef, nimaShaInput, nimaTargetKind, showBanner]);

  const runDeleteNimaModels = useCallback(async () => {
    setNimaBusyAction('delete');
    try {
      const { removedBytes } = await deleteNimaModels();
      const updated = await inspectNimaModelsStatus();
      if (isMountedRef.current) setNimaStatus(updated);
      haptic('success');
      showBanner(
        'success',
        removedBytes > 0
          ? `已删除 NIMA 模型，释放 ${formatBytesHuman(removedBytes)}`
          : '已清理 NIMA 模型目录',
      );
    } catch {
      showBanner('danger', '删除 NIMA 模型失败');
    } finally {
      if (isMountedRef.current) setNimaBusyAction(null);
    }
  }, [haptic, isMountedRef, showBanner]);

  const handleConfirmDeleteNima = useCallback(() => {
    const title = '删除 NIMA 模型？';
    const message =
      '将从 App 沙盒中永久移除已安装的 NIMA 技术/美学模型权重，可随时重新下载或导入。不影响照片与质量索引。';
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

  const nimaPlatform = getNimaPlatformKey();
  const activeNimaSpec = getNimaModelSpec(nimaPlatform, nimaTargetKind);
  const activeManifestConfigured = hasConfiguredNimaDownload(activeNimaSpec);
  const hasAnyNimaFiles =
    nimaStatus.totalBytes > 0 || nimaStatus.technical.present || nimaStatus.aesthetic.present;
  const nimaBusy = nimaBusyAction !== null;

  return (
    <SettingsSubPageShell
      title="相册与审片"
      onBack={() => navigateSettingsBack(router)}
      onRefresh={() => void refreshAll()}
      banner={banner}
    >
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

                  <View style={styles.optionGroup}>
                    <Text style={styles.subLabel}>已淘汰视觉</Text>
                    <View style={styles.pillRow}>
                      {DECK_REJECT_VISUAL_OPTIONS.map((item) => {
                        const active = deckDisplay.rejectVisualMode === item.value;
                        return (
                          <Pressable
                            key={item.value}
                            style={({ pressed }) => [
                              styles.compactOptionPill,
                              active && styles.optionPillActive,
                              pressed && styles.pressed,
                            ]}
                            onPress={() =>
                              void handlePatchDeckDisplay(
                                { rejectVisualMode: item.value },
                                `已淘汰视觉已切换为「${item.label}」`,
                              )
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
                      回看已标待删（本机）或 1★ 淘汰（NAS）卡片时的画面警示样式，与审片台「显示与布局」面板实时同步。
                    </Text>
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
                        const active = deckDisplay.filmstripLandscapePolicy === item.value;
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
            <Text style={styles.secondaryBtnText}>重置追脸与手势首次引导</Text>
          </Pressable>
          <Text style={styles.metaCaption}>
            重置后下次在审片台开启追脸验焦时会自动弹出引导；四向滑卡手势与键盘快捷键速查也可随时在审片台顶栏「显示与布局」面板中打开。
          </Text>
        </View>
      </View>

      <View style={styles.section}>
        <View style={nimaStyles.sectionHeaderRow}>
          <SectionHeader title="智能初筛引擎" />
          <QualityHelpButton
            compact
            onPress={() => setQualityHelpOpen(true)}
            accessibilityLabel="查看智能初筛引擎与模型说明"
          />
        </View>
        <View style={styles.card}>
          <View style={styles.optionGroup}>
            <Text style={styles.subLabel}>初筛检测引擎</Text>
            <View style={styles.pillRow}>
              {QUALITY_ENGINE_OPTIONS.map((item) => {
                const active = qualityEngine === item.value;
                return (
                  <Pressable
                    key={item.value}
                    style={({ pressed }) => [
                      styles.wideOptionPill,
                      active && styles.optionPillActive,
                      pressed && styles.pressed,
                    ]}
                    onPress={() => void handleChangeQualityEngine(item.value)}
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
                    <Text style={styles.optionPillHint} numberOfLines={1}>
                      {item.hint}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            <Text style={styles.metaCaption}>
              {qualityEngine === 'compare'
                ? '双引擎对比会在审片角标与疑点总览中并排显示系统与 NIMA 分数及一致率（两模型均就绪时生效）。'
                : qualityEngine === 'nima'
                  ? '优先使用 NIMA 模型评分；模型未就绪时扫描自动回退至系统引擎，不会中断初筛。'
                  : '默认仅使用系统能力（灰度 Laplacian 清晰度、曝光直方图、端侧闭眼，iOS 18+ 附加系统美学分）。'}
            </Text>
          </View>

          <View style={styles.divider} />

          <View style={nimaStyles.statusBox}>
            <View style={nimaStyles.statusHead}>
              <Text style={styles.deckSubTitle}>NIMA 模型（idealo · Apache-2.0）</Text>
              <View
                style={[
                  styles.statusBadge,
                  {
                    backgroundColor: nimaStatus.ready
                      ? 'rgba(74,222,128,0.14)'
                      : hasAnyNimaFiles
                        ? 'rgba(255,179,71,0.14)'
                        : 'rgba(148,163,184,0.14)',
                  },
                ]}
              >
                <Text
                  style={[
                    styles.statusBadgeText,
                    {
                      color: nimaStatus.ready
                        ? AppTheme.success
                        : hasAnyNimaFiles
                          ? AppTheme.accentWarm
                          : AppTheme.textSecondary,
                    },
                  ]}
                >
                  {!nimaStatus.platformSupported
                    ? '当前平台不可用'
                    : nimaStatus.ready
                      ? '已就绪'
                      : hasAnyNimaFiles
                        ? '部分已安装'
                        : '未下载'}
                </Text>
              </View>
            </View>

            <Text style={styles.metaCaption}>
              技术模型：{nimaStatus.technical.present ? `已安装（${formatBytesHuman(nimaStatus.technical.sizeBytes)}）` : '未安装'}
              {' · '}
              美学模型：{nimaStatus.aesthetic.present ? `已安装（${formatBytesHuman(nimaStatus.aesthetic.sizeBytes)}）` : '未安装'}
              {nimaStatus.totalBytes > 0 ? ` · 共 ${formatBytesHuman(nimaStatus.totalBytes)}` : ''}
            </Text>

            {nimaStatus.technical.sha256 || nimaStatus.aesthetic.sha256 ? (
              <Text style={nimaStyles.shaCaption}>
                已校验摘要：tech {formatShortSha256(nimaStatus.technical.sha256)} · aes{' '}
                {formatShortSha256(nimaStatus.aesthetic.sha256)}
              </Text>
            ) : null}

            {nimaStatus.platformSupported ? (
              <>
                <View style={[styles.dualBtnRow, layout.isCompact && styles.dualBtnColumn]}>
                  <Pressable
                    style={({ pressed }) => [
                      styles.primaryOutlineBtn,
                      !layout.isCompact && styles.flexBtn,
                      pressed && styles.pressed,
                    ]}
                    onPress={() => {
                      haptic('selection');
                      setNimaExpanded((prev) => !prev);
                    }}
                  >
                    <Ionicons
                      name={nimaExpanded ? 'chevron-up' : 'cloud-download-outline'}
                      size={15}
                      color={AppTheme.accent}
                    />
                    <Text style={styles.primaryOutlineBtnText}>
                      {nimaExpanded ? '收起下载/导入' : '按需下载 / 导入模型'}
                    </Text>
                  </Pressable>
                  {hasAnyNimaFiles ? (
                    <Pressable
                      disabled={nimaBusy}
                      style={({ pressed }) => [
                        styles.dangerBtn,
                        !layout.isCompact && styles.flexBtn,
                        pressed && styles.pressed,
                        nimaBusy && styles.disabledOpacity,
                      ]}
                      onPress={handleConfirmDeleteNima}
                    >
                      {nimaBusyAction === 'delete' ? (
                        <ActivityIndicator size="small" color={AppTheme.danger} />
                      ) : (
                        <Ionicons name="trash-outline" size={15} color={AppTheme.danger} />
                      )}
                      <Text style={styles.dangerBtnText}>删除 NIMA 模型</Text>
                    </Pressable>
                  ) : null}
                </View>

                {nimaExpanded ? (
                  <View style={nimaStyles.panel}>
                    <Text style={styles.metaCaption}>
                      {activeManifestConfigured
                        ? '已检测到清单直连配置，点击即可经 HTTPS 下载并强制校验 SHA-256。'
                        : `当前未预置官方 CDN 直链（避免内置未校验权重）。请填入自建 HTTPS 镜像 URL 与期望 64 位 SHA-256 下载，或从本地导入 ${nimaPlatform === 'ios' ? '.mlmodel' : '.tflite'} 文件。`}
                    </Text>

                    <View style={styles.pillRow}>
                      {(['technical', 'aesthetic'] as const).map((kind) => {
                        const active = nimaTargetKind === kind;
                        return (
                          <Pressable
                            key={kind}
                            style={({ pressed }) => [
                              styles.compactOptionPill,
                              active && styles.optionPillActive,
                              pressed && styles.pressed,
                            ]}
                            onPress={() => {
                              haptic('selection');
                              setNimaTargetKind(kind);
                            }}
                          >
                            <Text
                              style={[
                                styles.optionPillText,
                                active && styles.optionPillTextActive,
                              ]}
                            >
                              {kind === 'technical' ? '技术模型 (Technical)' : '美学模型 (Aesthetic)'}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>

                    <View style={nimaStyles.inputGroup}>
                      <Text style={styles.subLabel}>
                        HTTPS 下载地址（仅允许公网 HTTPS，禁私网/localhost）
                      </Text>
                      <TextInput
                        style={nimaStyles.input}
                        value={nimaUrlInput}
                        onChangeText={setNimaUrlInput}
                        placeholder={
                          activeManifestConfigured
                            ? '留空使用预置 manifest 地址'
                            : `https://.../nima_${nimaTargetKind}.${nimaPlatform === 'ios' ? 'mlmodel' : 'tflite'}`
                        }
                        placeholderTextColor={AppTheme.textSecondary}
                        autoCapitalize="none"
                        autoCorrect={false}
                        editable={!nimaBusy}
                      />
                    </View>

                    <View style={nimaStyles.inputGroup}>
                      <Text style={styles.subLabel}>
                        期望 SHA-256（下载必填；本地导入填写后将强制校验）
                      </Text>
                      <TextInput
                        style={[nimaStyles.input, styles.mono]}
                        value={nimaShaInput}
                        onChangeText={setNimaShaInput}
                        placeholder="64 位十六进制 SHA-256 摘要"
                        placeholderTextColor={AppTheme.textSecondary}
                        autoCapitalize="none"
                        autoCorrect={false}
                        editable={!nimaBusy}
                      />
                    </View>

                    {nimaProgressText ? (
                      <Text style={nimaStyles.progressText}>{nimaProgressText}</Text>
                    ) : null}

                    <View style={[styles.dualBtnRow, layout.isCompact && styles.dualBtnColumn]}>
                      <Pressable
                        disabled={
                          nimaBusy || (!activeManifestConfigured && (!nimaUrlInput.trim() || !nimaShaInput.trim()))
                        }
                        style={({ pressed }) => [
                          styles.primaryOutlineBtn,
                          !layout.isCompact && styles.flexBtn,
                          pressed && styles.pressed,
                          (nimaBusy ||
                            (!activeManifestConfigured &&
                              (!nimaUrlInput.trim() || !nimaShaInput.trim()))) &&
                            styles.disabledOpacity,
                        ]}
                        onPress={() => void handleDownloadNima()}
                      >
                        {nimaBusyAction === 'download' ? (
                          <ActivityIndicator size="small" color={AppTheme.accent} />
                        ) : (
                          <Ionicons name="download-outline" size={15} color={AppTheme.accent} />
                        )}
                        <Text style={styles.primaryOutlineBtnText}>校验并下载</Text>
                      </Pressable>
                      <Pressable
                        disabled={nimaBusy}
                        style={({ pressed }) => [
                          styles.secondaryBtn,
                          !layout.isCompact && styles.flexBtn,
                          pressed && styles.pressed,
                          nimaBusy && styles.disabledOpacity,
                        ]}
                        onPress={() => void handleImportNima()}
                      >
                        {nimaBusyAction === 'import' ? (
                          <ActivityIndicator size="small" color={AppTheme.textPrimary} />
                        ) : (
                          <Ionicons name="folder-open-outline" size={15} color={AppTheme.textPrimary} />
                        )}
                        <Text style={styles.secondaryBtnText}>从本地导入</Text>
                      </Pressable>
                    </View>
                  </View>
                ) : null}
              </>
            ) : (
              <Text style={styles.metaCaption}>
                Web 端不支持端侧模型沙盒与 CoreML/LiteRT 推理，仅可使用演示沙盒或系统模式。
              </Text>
            )}
          </View>

          <View style={nimaStyles.licenseBox}>
            <Text style={nimaStyles.licenseText}>{NIMA_MODEL_LICENSE_NOTICE}</Text>
          </View>
        </View>
      </View>

      <View style={styles.section}>
        <SectionHeader title="时间基准（宝宝月龄 / 纪念日）" />
        <View style={styles.card}>
          <Text style={styles.metaCaption}>
            在相机评审预设中绑定基准后，进入对应目录会在审片台底栏行首与横屏左卡自动显示相对月/天/时；所有数据仅保存在本机。
          </Text>

          <View style={styles.optionGroup}>
            <Text style={styles.subLabel}>满 1 岁后显示格式</Text>
            <View style={styles.pillRow}>
              {(
                [
                  {
                    value: 'years_months_days',
                    label: TIME_ANCHOR_OVER_YEAR_LABELS.years_months_days,
                    hint: '如 1岁2月 12天',
                  },
                  {
                    value: 'total_months_days',
                    label: TIME_ANCHOR_OVER_YEAR_LABELS.total_months_days,
                    hint: '如 14月12天 5时',
                  },
                ] as const
              ).map((item) => {
                const active = timeAnchorConfig.overYearMode === item.value;
                return (
                  <Pressable
                    key={item.value}
                    style={({ pressed }) => [
                      styles.wideOptionPill,
                      active && styles.optionPillActive,
                      pressed && styles.pressed,
                    ]}
                    onPress={() => void handleChangeOverYearMode(item.value)}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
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

          <View style={styles.divider} />

          {timeAnchorConfig.anchors.length > 0 ? (
            <View style={anchorStyles.list}>
              {timeAnchorConfig.anchors.map((anchor) => {
                const dateMeta = formatAnchorDateTimeDisplay(anchor);
                const elapsed = computeCalendarElapsed(Date.now(), anchor);
                const summary = elapsed
                  ? formatTimeAnchorDetail(elapsed, anchor, timeAnchorConfig.overYearMode).headline
                  : dateMeta.fullDisplay;
                return (
                  <Pressable
                    key={anchor.id}
                    onPress={() => {
                      haptic('selection');
                      setAnchorModalState({ open: true, editing: anchor });
                    }}
                    style={({ pressed }) => [anchorStyles.row, pressed && styles.pressed]}
                  >
                    <View style={anchorStyles.emojiBox}>
                      <Text style={anchorStyles.emojiText}>{anchor.emoji}</Text>
                    </View>
                    <View style={anchorStyles.textCol}>
                      <Text style={anchorStyles.title} numberOfLines={1}>
                        {anchor.label}
                      </Text>
                      <Text style={anchorStyles.sub} numberOfLines={1}>
                        {dateMeta.fullDisplay}
                      </Text>
                      <Text style={anchorStyles.live} numberOfLines={1}>
                        此刻 · {summary}
                      </Text>
                    </View>
                    <Ionicons name="chevron-forward" size={16} color={AppTheme.textSecondary} />
                  </Pressable>
                );
              })}
            </View>
          ) : (
            <Text style={anchorStyles.emptyHint}>
              暂无时间基准。点击下方按钮添加（例如宝宝出生时间、领养日或纪念日）。
            </Text>
          )}

          <Pressable
            style={({ pressed }) => [styles.secondaryBtn, anchorStyles.addBtn, pressed && styles.pressed]}
            onPress={() => {
              haptic('selection');
              setAnchorModalState({ open: true, editing: null });
            }}
          >
            <Ionicons name="add-circle-outline" size={17} color={AppTheme.accentWarm} />
            <Text style={[styles.secondaryBtnText, { color: AppTheme.accentWarm }]}>
              添加时间基准
            </Text>
          </Pressable>
        </View>
      </View>

      <TimeAnchorModal
        visible={anchorModalState.open}
        editingAnchor={anchorModalState.editing}
        overYearMode={timeAnchorConfig.overYearMode}
        onSave={(draft) => void handleSaveTimeAnchor(draft)}
        onDelete={(id) => void handleDeleteTimeAnchor(id)}
        onClose={() => setAnchorModalState({ open: false, editing: null })}
      />

      <SettingsWebConfirmModal
        webConfirm={webConfirm}
        onClose={() => setWebConfirm(null)}
      />

      <QualityHelpOverlay
        visible={qualityHelpOpen}
        page="settings"
        isNasMode={true}
        useNativeModal={true}
        onClose={() => setQualityHelpOpen(false)}
      />
    </SettingsSubPageShell>
  );
}

const anchorStyles = StyleSheet.create({
  list: {
    gap: 8,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 10,
    borderRadius: 12,
    backgroundColor: AppTheme.background,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: AppTheme.border,
  },
  emojiBox: {
    width: 36,
    height: 36,
    borderRadius: 10,
    backgroundColor: Primitives.amber.softBg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: Primitives.amber.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emojiText: {
    fontSize: 18,
  },
  textCol: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  title: {
    color: AppTheme.textPrimary,
    fontSize: 13.5,
    fontWeight: '700',
  },
  sub: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontVariant: ['tabular-nums'],
  },
  live: {
    color: AppTheme.accentWarm,
    fontSize: 11,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  emptyHint: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    lineHeight: 17,
  },
  addBtn: {
    borderColor: Primitives.amber.border,
    backgroundColor: Primitives.amber.softBg,
  },
});

const nimaStyles = StyleSheet.create({
  sectionHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  statusBox: {
    gap: 10,
  },
  statusHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    flexWrap: 'wrap',
  },
  shaCaption: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontVariant: ['tabular-nums'],
  },
  panel: {
    gap: 10,
    padding: 12,
    borderRadius: 12,
    backgroundColor: AppTheme.background,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: AppTheme.border,
  },
  inputGroup: {
    gap: 5,
  },
  input: {
    height: 40,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: AppTheme.border,
    backgroundColor: AppTheme.surface,
    color: AppTheme.textPrimary,
    paddingHorizontal: 10,
    fontSize: 12.5,
  },
  progressText: {
    color: AppTheme.accent,
    fontSize: 12,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  licenseBox: {
    padding: 10,
    borderRadius: 10,
    backgroundColor: AppTheme.background,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: AppTheme.border,
  },
  licenseText: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    lineHeight: 16,
  },
});
