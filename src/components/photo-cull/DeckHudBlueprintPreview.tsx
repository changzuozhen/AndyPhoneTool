/**
 * 暗房美学「实时布局蓝图」交互预览台：
 * - 纯 View / StyleSheet 抽象摄影构图（零图片、零 SVG 依赖），可直接嵌入 DeckDisplaySheet 与设置页；
 * - 每个真实 HUD 模块映射为可点击轮廓，点一下即刻触发 Haptics 并切换显隐或循环状态；
 * - 实时跟随竖屏/横屏切换、hudChromeMode（floating/docked）、stageWidthMode、imageFit、
 *   filmstripOrientation 与 filmstripLandscapePolicy 真实渲染布局形态。
 */
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import React, { useEffect, useRef, useState } from 'react';
import {
  Platform,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';

import {
  AppTheme,
  DesignTokens,
  Primitives,
} from '@/constants/theme';
import {
  countVisibleHudComponents,
  DECK_FILMSTRIP_LANDSCAPE_LABELS,
  DECK_HUD_CHROME_LABELS,
  type DeckActionDockMode,
  type DeckDisplayConfig,
  type DeckFilmstripMode,
} from '@/lib/photo-cull/deckDisplayModel';

export interface DeckHudBlueprintPreviewProps {
  config: DeckDisplayConfig;
  onPatchConfig: (patch: Partial<DeckDisplayConfig>) => void;
  isNasMode?: boolean;
  initialOrientation?: 'portrait' | 'landscape';
  compact?: boolean;
}

type PreviewOrientation = 'portrait' | 'landscape';

function triggerSelectionHaptic() {
  if (Platform.OS !== 'web') {
    void Haptics.selectionAsync();
  }
}

function nextFilmstripMode(mode: DeckFilmstripMode): DeckFilmstripMode {
  if (mode === 'always') return 'burst_only';
  if (mode === 'burst_only') return 'hidden';
  return 'always';
}

function filmstripModeLabel(mode: DeckFilmstripMode): string {
  if (mode === 'always') return '始终显示';
  if (mode === 'burst_only') return '仅连拍';
  return '已隐藏';
}

function nextActionDockMode(mode: DeckActionDockMode): DeckActionDockMode {
  if (mode === 'full') return 'icons_only';
  if (mode === 'icons_only') return 'hidden';
  return 'full';
}

function actionDockModeLabel(mode: DeckActionDockMode): string {
  if (mode === 'full') return '完整图文';
  if (mode === 'icons_only') return '紧凑图标';
  return '纯手势';
}

function resolvePreviewFilmstripAxis(
  config: DeckDisplayConfig,
  orientation: PreviewOrientation,
): 'vertical' | 'horizontal' {
  if (config.filmstripOrientation === 'vertical') return 'vertical';
  if (config.filmstripOrientation === 'horizontal') return 'horizontal';
  return orientation === 'landscape' ? 'vertical' : 'horizontal';
}

interface BlueprintHitSlotProps {
  active: boolean;
  tone?: 'amber' | 'blue';
  subtleActive?: boolean;
  dashedOverride?: boolean;
  onPress: () => void;
  accessibilityLabel: string;
  accessibilityState?: { checked?: boolean; selected?: boolean };
  hitSlop?: { top?: number; bottom?: number; left?: number; right?: number };
  style?: StyleProp<ViewStyle>;
  children: React.ReactNode;
}

function BlueprintHitSlot({
  active,
  tone = 'blue',
  subtleActive = false,
  dashedOverride = false,
  onPress,
  accessibilityLabel,
  accessibilityState,
  hitSlop,
  style,
  children,
}: BlueprintHitSlotProps) {
  const activeBg =
    tone === 'amber'
      ? subtleActive
        ? Primitives.amber.ghostBg
        : Primitives.amber.activeBg
      : subtleActive
        ? Primitives.blue.ghostBg
        : Primitives.blue.activeBg;
  const activeBorder =
    tone === 'amber'
      ? subtleActive
        ? Primitives.amber.subtleBorder
        : Primitives.amber.border
      : subtleActive
        ? Primitives.blue.subtleBorder
        : Primitives.blue.border;

  return (
    <Pressable
      onPress={() => {
        triggerSelectionHaptic();
        onPress();
      }}
      hitSlop={hitSlop}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={accessibilityState}
      style={({ pressed }) => [
        styles.slotBase,
        active
          ? {
              backgroundColor: activeBg,
              borderColor: activeBorder,
              borderStyle: dashedOverride ? 'dashed' : 'solid',
              opacity: subtleActive ? 0.88 : 1,
            }
          : styles.slotInactive,
        style,
        pressed && styles.slotPressed,
      ]}
    >
      {children}
    </Pressable>
  );
}

/**
 * 纯 View/StyleSheet 暗房抽象摄影构图（山影 + 微光 + 取景十字线），零外部图片依赖。
 */
function AbstractPhotoCanvas({
  imageFit,
  framed,
  landscape,
}: {
  imageFit: DeckDisplayConfig['imageFit'];
  framed: boolean;
  landscape: boolean;
}) {
  // Contain adds subtle letterbox matting bands; smart adds gentle side/vertical cue.
  const insetStyle =
    imageFit === 'contain'
      ? landscape
        ? styles.photoMatContainLandscape
        : styles.photoMatContainPortrait
      : imageFit === 'smart'
        ? landscape
          ? styles.photoMatSmartLandscape
          : styles.photoMatSmartPortrait
        : styles.photoMatCover;

  return (
    <View
      pointerEvents="none"
      style={[
        styles.photoStageOuter,
        framed && styles.photoStageFramed,
      ]}
    >
      <View style={[styles.photoCanvas, insetStyle]}>
        {/* Sky gradient bands */}
        <View style={styles.skyTopBand} />
        <View style={styles.skyMidBand} />
        <View style={styles.horizonGlowBand} />

        {/* Soft dusk sun/moon orb */}
        <View
          style={[
            styles.celestialOrb,
            landscape ? styles.celestialOrbLandscape : styles.celestialOrbPortrait,
          ]}
        />

        {/* Distant & foreground abstract mountain silhouettes */}
        <View
          style={[
            styles.ridgeFarLeft,
            landscape ? styles.ridgeFarLeftLandscape : styles.ridgeFarLeftPortrait,
          ]}
        />
        <View
          style={[
            styles.ridgeMidRight,
            landscape ? styles.ridgeMidRightLandscape : styles.ridgeMidRightPortrait,
          ]}
        />
        <View style={styles.foregroundSlope} />

        {/* Rule-of-thirds / center viewfinder reticle */}
        <View style={styles.reticleVertical} />
        <View style={styles.reticleHorizontal} />
        <View style={styles.reticleCenterDot} />

        {/* Viewfinder corner registration ticks */}
        <View style={[styles.vfCorner, styles.vfTL]} />
        <View style={[styles.vfCorner, styles.vfTR]} />
        <View style={[styles.vfCorner, styles.vfBL]} />
        <View style={[styles.vfCorner, styles.vfBR]} />
      </View>
    </View>
  );
}

/**
 * 胶片表微型缩略格（纵向 / 横向自适应）。
 */
function FilmstripPreviewContent({
  vertical,
  mode,
  collapsed,
  slackHint,
}: {
  vertical: boolean;
  mode: DeckFilmstripMode;
  collapsed: boolean;
  slackHint: boolean;
}) {
  if (collapsed) {
    return (
      <View style={styles.filmstripCollapsedInner}>
        <Ionicons name="chevron-forward" size={9} color={AppTheme.accentWarm} />
      </View>
    );
  }
  if (mode === 'hidden') {
    return (
      <View style={styles.filmstripHiddenInner}>
        <Text style={styles.microDimText} numberOfLines={1}>
          {vertical ? '胶' : '胶片隐藏'}
        </Text>
      </View>
    );
  }

  const count = vertical ? 4 : 5;
  const activeIdx = vertical ? 1 : 2;
  return (
    <View style={[styles.filmstripFrames, vertical ? styles.filmstripFramesV : styles.filmstripFramesH]}>
      {Array.from({ length: count }).map((_, idx) => {
        const isActive = idx === activeIdx;
        return (
          <View
            key={idx}
            style={[
              vertical ? styles.filmThumbV : styles.filmThumbH,
              isActive
                ? styles.filmThumbActive
                : mode === 'burst_only'
                  ? styles.filmThumbBurst
                  : styles.filmThumbIdle,
            ]}
          />
        );
      })}
      {slackHint && vertical ? (
        <View style={styles.filmstripSlackPip} />
      ) : null}
    </View>
  );
}

/**
 * 操作主控坞微型按钮阵列（水平岛 / 纵向拇指轨）。
 */
function ActionDockContent({
  mode,
  vertical,
}: {
  mode: DeckActionDockMode;
  vertical: boolean;
}) {
  if (mode === 'hidden') {
    return (
      <View style={styles.dockHiddenInner}>
        <Ionicons name="hand-left-outline" size={vertical ? 10 : 10} color={AppTheme.textTertiary} />
        {!vertical ? <Text style={styles.microDimText}>纯手势</Text> : null}
      </View>
    );
  }

  const dotColors = [
    Primitives.red.solid,
    Primitives.neutral[300],
    Primitives.amber.solid,
    Primitives.green.solid,
  ];
  const isFull = mode === 'full';

  return (
    <View style={[styles.dockButtonsWrap, vertical ? styles.dockButtonsV : styles.dockButtonsH]}>
      {dotColors.map((color, idx) => (
        <View
          key={idx}
          style={[
            vertical ? styles.dockBtnSlotV : styles.dockBtnSlotH,
            isFull ? styles.dockBtnFull : styles.dockBtnCompact,
          ]}
        >
          <View style={[styles.dockColorDot, { backgroundColor: color }]} />
          {isFull && !vertical ? <View style={styles.dockMicroLabelBar} /> : null}
        </View>
      ))}
    </View>
  );
}

export function DeckHudBlueprintPreview({
  config,
  onPatchConfig,
  isNasMode = false,
  initialOrientation,
  compact = false,
}: DeckHudBlueprintPreviewProps) {
  const { width: winW, height: winH } = useWindowDimensions();
  const [manualOrientation, setManualOrientation] = useState<PreviewOrientation | null>(null);
  const [lastFeedback, setLastFeedback] = useState<string | null>(null);
  const feedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (feedbackTimerRef.current) {
        clearTimeout(feedbackTimerRef.current);
      }
    };
  }, []);

  const orientation: PreviewOrientation =
    manualOrientation ?? initialOrientation ?? (winW > winH ? 'landscape' : 'portrait');
  const isLandscape = orientation === 'landscape';
  const isDocked = config.hudChromeMode === 'docked';
  const isFramed = config.stageWidthMode === 'framed';

  const filmstripAxis = resolvePreviewFilmstripAxis(config, orientation);
  const isFilmstripVertical = filmstripAxis === 'vertical';
  const isFilmstripCollapsedInLandscape =
    isLandscape &&
    config.filmstripOrientation !== 'horizontal' &&
    config.filmstripLandscapePolicy === 'collapsed' &&
    config.filmstripMode !== 'hidden';
  const isFilmstripSlackHint =
    isLandscape &&
    config.filmstripOrientation !== 'horizontal' &&
    config.filmstripLandscapePolicy === 'slack_auto' &&
    config.filmstripMode !== 'hidden';

  const counts = countVisibleHudComponents(config, { isNasMode });

  const frameWidth = isLandscape ? (compact ? 250 : 272) : compact ? 132 : 140;
  const frameHeight = isLandscape ? (compact ? 146 : 158) : compact ? 204 : 220;

  const announce = (msg: string) => {
    setLastFeedback(msg);
    if (feedbackTimerRef.current) {
      clearTimeout(feedbackTimerRef.current);
    }
    feedbackTimerRef.current = setTimeout(() => {
      setLastFeedback(null);
    }, 1700);
  };

  const toggleBool = (
    key:
      | 'showProgressLine'
      | 'showTopModeChip'
      | 'showTopProgressChip'
      | 'showZoomLockBadge'
      | 'showResumeBanner'
      | 'showCardBadges'
      | 'showFacePill'
      | 'showExifHud'
      | 'showMetaFooter'
      | 'showZoomMinimap'
      | 'showUndoChip',
    label: string,
  ) => {
    const next = !config[key];
    onPatchConfig({ [key]: next });
    announce(`${next ? '已显示' : '已隐藏'} · ${label}`);
  };

  const cycleFilmstrip = () => {
    const next = nextFilmstripMode(config.filmstripMode);
    onPatchConfig({ filmstripMode: next });
    announce(`胶片表：${filmstripModeLabel(next)}`);
  };

  const cycleActionDock = () => {
    const next = nextActionDockMode(config.actionDockMode);
    onPatchConfig({ actionDockMode: next });
    announce(`主控坞：${actionDockModeLabel(next)}`);
  };

  const summaryParts: string[] = [
    isLandscape ? '横屏' : '竖屏',
    DECK_HUD_CHROME_LABELS[config.hudChromeMode],
  ];
  if (config.filmstripMode === 'hidden') {
    summaryParts.push('胶片表隐藏');
  } else if (isLandscape && config.filmstripOrientation !== 'horizontal') {
    summaryParts.push(`左侧${DECK_FILMSTRIP_LANDSCAPE_LABELS[config.filmstripLandscapePolicy]}`);
  } else if (isFilmstripVertical) {
    summaryParts.push('左侧纵向胶片表');
  } else {
    summaryParts.push('底部横向胶片表');
  }
  summaryParts.push(
    config.actionDockMode === 'hidden'
      ? '纯手势'
      : isLandscape
        ? isDocked
          ? '右侧分栏轨'
          : '右侧拇指轨'
        : isDocked
          ? '底部独立栏'
          : '底部水平岛',
  );
  const summaryLine = summaryParts.join(' · ');

  const renderProgressLine = () => (
    <BlueprintHitSlot
      active={config.showProgressLine}
      tone="amber"
      onPress={() => toggleBool('showProgressLine', '顶部进度线')}
      accessibilityLabel={`顶部进度线，当前${config.showProgressLine ? '显示' : '隐藏'}`}
      accessibilityState={{ checked: config.showProgressLine }}
      hitSlop={{ top: 10, bottom: 8, left: 0, right: 0 }}
      style={[
        styles.progressLineSlot,
        config.showProgressLine ? styles.progressLineActive : styles.progressLineInactive,
      ]}
    >
      {config.showProgressLine ? <View style={styles.progressLineFill} /> : null}
    </BlueprintHitSlot>
  );

  const renderTopBarControls = () => (
    <View
      style={[
        styles.topBarRow,
        config.topBarMode === 'full' && styles.topBarRowFull,
      ]}
    >
      <BlueprintHitSlot
        active={config.showTopModeChip}
        tone="blue"
        onPress={() => toggleBool('showTopModeChip', '范围与模式小签')}
        accessibilityLabel={`左上范围与模式小签，当前${config.showTopModeChip ? '显示' : '隐藏'}`}
        accessibilityState={{ checked: config.showTopModeChip }}
        hitSlop={{ top: 6, bottom: 6, left: 6, right: 4 }}
        style={styles.topModeChip}
      >
        <View
          style={[
            styles.microStatusDot,
            { backgroundColor: config.showTopModeChip ? AppTheme.accent : AppTheme.textTertiary },
          ]}
        />
        <Text
          style={[
            styles.microChipText,
            config.showTopModeChip ? styles.microBlueText : styles.microDimText,
          ]}
          numberOfLines={1}
        >
          范围·模式
        </Text>
      </BlueprintHitSlot>

      <View style={styles.topBarRightGroup}>
        {config.topBarMode === 'full' ? <View style={styles.topBarGhostPip} /> : null}
        <BlueprintHitSlot
          active={config.showTopProgressChip}
          tone="blue"
          onPress={() => toggleBool('showTopProgressChip', '右上计次胶囊')}
          accessibilityLabel={`右上计次胶囊，当前${config.showTopProgressChip ? '显示' : '隐藏'}`}
          accessibilityState={{ checked: config.showTopProgressChip }}
          hitSlop={{ top: 6, bottom: 6, left: 4, right: 6 }}
          style={styles.topProgressChip}
        >
          <Text
            style={[
              styles.microChipText,
              styles.tabularText,
              config.showTopProgressChip ? styles.microBlueText : styles.microDimText,
            ]}
            numberOfLines={1}
          >
            12/48
          </Text>
        </BlueprintHitSlot>
      </View>
    </View>
  );

  const renderStatusSubRow = () => (
    <View style={styles.statusSubRow}>
      <BlueprintHitSlot
        active={config.showResumeBanner}
        tone="blue"
        onPress={() => toggleBool('showResumeBanner', '续审小浮条')}
        accessibilityLabel={`续审小浮条，当前${config.showResumeBanner ? '显示' : '隐藏'}`}
        accessibilityState={{ checked: config.showResumeBanner }}
        hitSlop={{ top: 4, bottom: 4, left: 4, right: 4 }}
        style={styles.resumeBannerSlot}
      >
        <Ionicons
          name="play-skip-forward-outline"
          size={8}
          color={config.showResumeBanner ? AppTheme.accent : AppTheme.textTertiary}
        />
        <Text
          style={[
            styles.microChipText,
            config.showResumeBanner ? styles.microBlueText : styles.microDimText,
          ]}
          numberOfLines={1}
        >
          续审
        </Text>
      </BlueprintHitSlot>

      <BlueprintHitSlot
        active={config.showZoomLockBadge}
        tone="blue"
        onPress={() => toggleBool('showZoomLockBadge', '缩放/追脸锁徽章')}
        accessibilityLabel={`右上锁徽章，当前${config.showZoomLockBadge ? '显示' : '隐藏'}`}
        accessibilityState={{ checked: config.showZoomLockBadge }}
        hitSlop={{ top: 4, bottom: 6, left: 4, right: 6 }}
        style={styles.zoomLockSlot}
      >
        <Ionicons
          name={config.showZoomLockBadge ? 'lock-closed-outline' : 'lock-open-outline'}
          size={8}
          color={config.showZoomLockBadge ? AppTheme.accent : AppTheme.textTertiary}
        />
        <Text
          style={[
            styles.microChipText,
            config.showZoomLockBadge ? styles.microBlueText : styles.microDimText,
          ]}
          numberOfLines={1}
        >
          锁
        </Text>
      </BlueprintHitSlot>
    </View>
  );

  const renderFilmstripSlot = (vertical: boolean) => {
    const active = config.filmstripMode !== 'hidden';
    const subtle = config.filmstripMode === 'burst_only' || isFilmstripSlackHint;
    return (
      <BlueprintHitSlot
        active={active}
        tone="amber"
        subtleActive={subtle}
        dashedOverride={isFilmstripSlackHint}
        onPress={cycleFilmstrip}
        accessibilityLabel={`胶片表，当前${filmstripModeLabel(config.filmstripMode)}，点击切换`}
        hitSlop={{ top: 4, bottom: 4, left: 4, right: 4 }}
        style={[
          vertical
            ? isFilmstripCollapsedInLandscape
              ? styles.filmstripCollapsedRail
              : styles.filmstripVerticalRail
            : styles.filmstripHorizontalRail,
          isDocked && !isFilmstripCollapsedInLandscape && styles.dockedRailSurface,
        ]}
      >
        <FilmstripPreviewContent
          vertical={vertical}
          mode={config.filmstripMode}
          collapsed={isFilmstripCollapsedInLandscape}
          slackHint={isFilmstripSlackHint}
        />
      </BlueprintHitSlot>
    );
  };

  const renderActionDockSlot = (vertical: boolean) => {
    const active = config.actionDockMode !== 'hidden';
    const subtle = config.actionDockMode === 'icons_only';
    return (
      <BlueprintHitSlot
        active={active}
        tone="amber"
        subtleActive={subtle}
        onPress={cycleActionDock}
        accessibilityLabel={`主控坞，当前${actionDockModeLabel(config.actionDockMode)}，点击切换`}
        hitSlop={{ top: 4, bottom: 4, left: 4, right: 4 }}
        style={[
          vertical
            ? config.actionDockMode === 'full'
              ? styles.actionDockVerticalFull
              : styles.actionDockVerticalCompact
            : config.actionDockMode === 'full'
              ? styles.actionDockHorizontalFull
              : styles.actionDockHorizontalCompact,
          isDocked && styles.dockedDockSurface,
        ]}
      >
        <ActionDockContent mode={config.actionDockMode} vertical={vertical} />
      </BlueprintHitSlot>
    );
  };

  const renderStageOverlays = () => (
    <View style={styles.stageOverlayBody}>
      {/* Upper-left corner card badge & upper-right zoom minimap */}
      <View style={styles.stageUpperRow}>
        <BlueprintHitSlot
          active={config.showCardBadges}
          tone="blue"
          onPress={() => toggleBool('showCardBadges', '画布左上角标')}
          accessibilityLabel={`画布左上角标，当前${config.showCardBadges ? '显示' : '隐藏'}`}
          accessibilityState={{ checked: config.showCardBadges }}
          hitSlop={{ top: 4, bottom: 6, left: 4, right: 6 }}
          style={styles.cardBadgeSlot}
        >
          <Text
            style={[
              styles.microChipText,
              config.showCardBadges ? styles.microBlueText : styles.microDimText,
            ]}
            numberOfLines={1}
          >
            RAW
          </Text>
        </BlueprintHitSlot>

        <BlueprintHitSlot
          active={config.showZoomMinimap}
          tone="amber"
          onPress={() => toggleBool('showZoomMinimap', '定位小地图')}
          accessibilityLabel={`定位小地图，当前${config.showZoomMinimap ? '显示' : '隐藏'}`}
          accessibilityState={{ checked: config.showZoomMinimap }}
          hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
          style={[
            styles.zoomMinimapSlot,
            config.showZoomMinimap ? styles.zoomMinimapSlotActive : styles.zoomMinimapSlotInactive,
          ]}
        >
          <View
            style={[
              styles.zoomMinimapViewport,
              config.showZoomMinimap
                ? styles.zoomMinimapViewportActive
                : styles.zoomMinimapViewportInactive,
            ]}
          />
        </BlueprintHitSlot>
      </View>

      {/* Mid-right face pill & lower-left EXIF micro bar */}
      <View style={styles.stageLowerBand}>
        <View style={styles.facePillRow}>
          <BlueprintHitSlot
            active={config.showFacePill}
            tone="amber"
            onPress={() => toggleBool('showFacePill', '人脸闭眼浮标')}
            accessibilityLabel={`人脸闭眼浮标，当前${config.showFacePill ? '显示' : '隐藏'}`}
            accessibilityState={{ checked: config.showFacePill }}
            hitSlop={{ top: 6, bottom: 4, left: 6, right: 6 }}
            style={styles.facePillSlot}
          >
            <Ionicons
              name="eye-outline"
              size={8}
              color={config.showFacePill ? AppTheme.accentWarm : AppTheme.textTertiary}
            />
            <Text
              style={[
                styles.microChipText,
                config.showFacePill ? styles.microAmberText : styles.microDimText,
              ]}
              numberOfLines={1}
            >
              脸
            </Text>
          </BlueprintHitSlot>
        </View>

        <BlueprintHitSlot
          active={config.showExifHud}
          tone="blue"
          onPress={() => toggleBool('showExifHud', 'EXIF 参数微条')}
          accessibilityLabel={`EXIF 参数微条，当前${config.showExifHud ? '显示' : '隐藏'}`}
          accessibilityState={{ checked: config.showExifHud }}
          hitSlop={{ top: 4, bottom: 4, left: 4, right: 6 }}
          style={styles.exifHudSlot}
        >
          <Text
            style={[
              styles.microChipText,
              styles.tabularText,
              config.showExifHud ? styles.microBlueText : styles.microDimText,
            ]}
            numberOfLines={1}
          >
            f/2.8 · 1/500
          </Text>
        </BlueprintHitSlot>
      </View>
    </View>
  );

  const renderMetaAndUndoRow = () => (
    <View style={styles.metaUndoRow}>
      <BlueprintHitSlot
        active={config.showMetaFooter}
        tone="blue"
        onPress={() => toggleBool('showMetaFooter', '文件信息条/参数卡')}
        accessibilityLabel={`文件信息条，当前${config.showMetaFooter ? '显示' : '隐藏'}`}
        accessibilityState={{ checked: config.showMetaFooter }}
        hitSlop={{ top: 4, bottom: 4, left: 4, right: 4 }}
        style={styles.metaFooterSlot}
      >
        <Text
          style={[
            styles.microChipText,
            styles.tabularText,
            config.showMetaFooter ? styles.microBlueText : styles.microDimText,
          ]}
          numberOfLines={1}
        >
          IMG_2048
        </Text>
      </BlueprintHitSlot>

      <BlueprintHitSlot
        active={config.showUndoChip}
        tone="amber"
        onPress={() => toggleBool('showUndoChip', '撤回微签')}
        accessibilityLabel={`撤回微签，当前${config.showUndoChip ? '显示' : '隐藏'}`}
        accessibilityState={{ checked: config.showUndoChip }}
        hitSlop={{ top: 4, bottom: 6, left: 4, right: 4 }}
        style={styles.undoChipSlot}
      >
        <Ionicons
          name="arrow-undo-outline"
          size={9}
          color={config.showUndoChip ? AppTheme.accentWarm : AppTheme.textTertiary}
        />
      </BlueprintHitSlot>
    </View>
  );

  const renderPortraitDeviceInner = () => {
    const centerColumn = (
      <View style={styles.portraitMainCol}>
        {renderStatusSubRow()}
        {renderStageOverlays()}
        {!isFilmstripVertical ? (
          <View style={styles.horizontalFilmstripWrap}>{renderFilmstripSlot(false)}</View>
        ) : null}
        {renderMetaAndUndoRow()}
      </View>
    );

    return (
      <View style={styles.deviceScreen}>
        {!isDocked ? (
          <AbstractPhotoCanvas
            imageFit={config.imageFit}
            framed={isFramed}
            landscape={false}
          />
        ) : null}

        {/* Top progress hairline */}
        {renderProgressLine()}

        {/* Top bar */}
        <View style={[isDocked ? styles.dockedTopChrome : styles.floatingTopChrome]}>
          {renderTopBarControls()}
        </View>

        {/* Middle area */}
        <View style={[styles.portraitMiddleRegion, isDocked && styles.dockedMiddleBg]}>
          {isDocked ? (
            <AbstractPhotoCanvas
              imageFit={config.imageFit}
              framed={isFramed}
              landscape={false}
            />
          ) : null}
          <View style={styles.portraitMiddleRow}>
            {isFilmstripVertical ? (
              <View style={styles.verticalFilmstripWrap}>{renderFilmstripSlot(true)}</View>
            ) : null}
            {centerColumn}
          </View>
        </View>

        {/* Bottom horizontal dock */}
        <View style={[isDocked ? styles.dockedBottomChrome : styles.floatingBottomChrome]}>
          {renderActionDockSlot(false)}
        </View>
      </View>
    );
  };

  const renderLandscapeDeviceInner = () => (
    <View style={styles.deviceScreen}>
      {!isDocked ? (
        <AbstractPhotoCanvas
          imageFit={config.imageFit}
          framed={isFramed}
          landscape
        />
      ) : null}

      {/* Top progress hairline */}
      {renderProgressLine()}

      <View style={styles.landscapeShellRow}>
        {/* Left vertical filmstrip rail */}
        {isFilmstripVertical ? (
          <View
            style={[
              styles.landscapeLeftRailWrap,
              isDocked && styles.dockedLeftRailChrome,
            ]}
          >
            {renderFilmstripSlot(true)}
          </View>
        ) : null}

        {/* Center canvas & HUD */}
        <View style={[styles.landscapeCenterCol, isDocked && styles.dockedMiddleBg]}>
          {isDocked ? (
            <AbstractPhotoCanvas
              imageFit={config.imageFit}
              framed={isFramed}
              landscape
            />
          ) : null}

          <View style={[isDocked ? styles.dockedTopChromeCompact : styles.floatingTopChromeCompact]}>
            {renderTopBarControls()}
          </View>

          <View style={styles.landscapeCenterBody}>
            {renderStatusSubRow()}
            {renderStageOverlays()}
            {!isFilmstripVertical ? (
              <View style={styles.horizontalFilmstripWrap}>{renderFilmstripSlot(false)}</View>
            ) : null}
            {renderMetaAndUndoRow()}
          </View>
        </View>

        {/* Right vertical thumb rail */}
        <View
          style={[
            styles.landscapeRightRailWrap,
            isDocked && styles.dockedRightRailChrome,
          ]}
        >
          {renderActionDockSlot(true)}
        </View>
      </View>
    </View>
  );

  return (
    <View style={[styles.container, compact && styles.containerCompact]}>
      {/* Header */}
      <View style={styles.headerRow}>
        <View style={styles.headerLeft}>
          <View style={styles.headerTitleRow}>
            <Ionicons name="grid-outline" size={13} color={AppTheme.accentWarm} />
            <Text style={styles.headerTitle}>实时布局蓝图</Text>
          </View>
          <View style={styles.countBadge}>
            <View style={styles.countDot} />
            <Text style={styles.countBadgeText}>
              已显 {counts.visible}/{counts.total} 项
            </Text>
          </View>
        </View>

        {/* Orientation toggle capsule */}
        <View style={styles.orientationTrack}>
          {(['portrait', 'landscape'] as const).map((mode) => {
            const active = orientation === mode;
            return (
              <Pressable
                key={mode}
                onPress={() => {
                  if (active) return;
                  triggerSelectionHaptic();
                  setManualOrientation(mode);
                }}
                hitSlop={{ top: 8, bottom: 8, left: 4, right: 4 }}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                accessibilityLabel={mode === 'portrait' ? '切换为竖屏预览' : '切换为横屏预览'}
                style={({ pressed }) => [
                  styles.orientationItem,
                  active && styles.orientationItemActive,
                  pressed && !active && styles.orientationItemPressed,
                ]}
              >
                <Ionicons
                  name={mode === 'portrait' ? 'phone-portrait-outline' : 'phone-landscape-outline'}
                  size={11}
                  color={active ? AppTheme.accentWarm : AppTheme.textSecondary}
                />
                <Text
                  style={[
                    styles.orientationLabel,
                    active && styles.orientationLabelActive,
                  ]}
                >
                  {mode === 'portrait' ? '竖屏' : '横屏'}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      {/* Darkroom drafting grid stage */}
      <View style={[styles.stageBay, compact && styles.stageBayCompact]}>
        {/* Subtle blueprint grid lines */}
        <View pointerEvents="none" style={styles.gridOverlay}>
          <View style={[styles.gridHLine, { top: '25%' }]} />
          <View style={[styles.gridHLine, { top: '50%' }]} />
          <View style={[styles.gridHLine, { top: '75%' }]} />
          <View style={[styles.gridVLine, { left: '20%' }]} />
          <View style={[styles.gridVLine, { left: '40%' }]} />
          <View style={[styles.gridVLine, { left: '60%' }]} />
          <View style={[styles.gridVLine, { left: '80%' }]} />
        </View>

        {/* Drafting bay corner markers */}
        <View pointerEvents="none" style={[styles.bayMark, styles.bayTL]} />
        <View pointerEvents="none" style={[styles.bayMark, styles.bayTR]} />
        <View pointerEvents="none" style={[styles.bayMark, styles.bayBL]} />
        <View pointerEvents="none" style={[styles.bayMark, styles.bayBR]} />

        {/* Miniature device bezel */}
        <View
          style={[
            styles.deviceBezel,
            {
              width: frameWidth,
              height: frameHeight,
              borderRadius: isLandscape ? 16 : 18,
            },
          ]}
        >
          {isLandscape ? renderLandscapeDeviceInner() : renderPortraitDeviceInner()}
        </View>

        {/* Subtle corner auto-fade indicator badge */}
        {config.hudAutoFadeOnInteract ? (
          <View pointerEvents="none" style={styles.autoFadeTag}>
            <Ionicons name="sparkles-outline" size={9} color={AppTheme.accent} />
            <Text style={styles.autoFadeTagText}>交互淡出</Text>
          </View>
        ) : null}
      </View>

      {/* Legend & live summary footer */}
      <View style={styles.footerWrap}>
        <View style={styles.legendRow}>
          {lastFeedback ? (
            <View style={styles.feedbackPill}>
              <Ionicons name="checkmark-circle" size={11} color={AppTheme.accentWarm} />
              <Text style={styles.feedbackText} numberOfLines={1}>
                {lastFeedback}
              </Text>
            </View>
          ) : (
            <Text style={styles.tipText} numberOfLines={1}>
              轻点画框内任意模块即可快速显隐
            </Text>
          )}

          <View style={styles.legendDots}>
            <View style={styles.legendDotItem}>
              <View style={[styles.legendDot, { backgroundColor: AppTheme.accentWarm }]} />
              <Text style={styles.legendDotText}>主控</Text>
            </View>
            <View style={styles.legendDotItem}>
              <View style={[styles.legendDot, { backgroundColor: AppTheme.accent }]} />
              <Text style={styles.legendDotText}>信息</Text>
            </View>
            <View style={styles.legendDotItem}>
              <View style={styles.legendDashedDot} />
              <Text style={styles.legendDotText}>隐藏</Text>
            </View>
          </View>
        </View>

        <Text style={styles.summaryLine} numberOfLines={2}>
          {summaryLine}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    borderRadius: DesignTokens.radius.xl,
    backgroundColor: DesignTokens.surface.recessed,
    borderWidth: 1,
    borderColor: DesignTokens.border.card,
    padding: 12,
    gap: 10,
  },
  containerCompact: {
    padding: 10,
    gap: 8,
    borderRadius: DesignTokens.radius.lg,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    flexShrink: 1,
    minWidth: 0,
  },
  headerTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  headerTitle: {
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '700',
  },
  countBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: DesignTokens.radius.sm,
    backgroundColor: DesignTokens.readOnly.badgeWarmBg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: Primitives.amber.subtleBorder,
  },
  countDot: {
    width: 5,
    height: 5,
    borderRadius: 3,
    backgroundColor: AppTheme.accentWarm,
  },
  countBadgeText: {
    color: AppTheme.accentWarm,
    fontSize: 10,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  orientationTrack: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 2,
    borderRadius: DesignTokens.radius.pill,
    backgroundColor: DesignTokens.surface.darkroom,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: DesignTokens.border.card,
    gap: 2,
  },
  orientationItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: DesignTokens.radius.pill,
  },
  orientationItemActive: {
    backgroundColor: DesignTokens.surface.elevated,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: Primitives.amber.border,
  },
  orientationItemPressed: {
    backgroundColor: DesignTokens.surface.pressed,
  },
  orientationLabel: {
    color: AppTheme.textSecondary,
    fontSize: 10,
    fontWeight: '600',
  },
  orientationLabelActive: {
    color: AppTheme.accentWarm,
    fontWeight: '700',
  },

  /* Stage bay */
  stageBay: {
    minHeight: 238,
    borderRadius: DesignTokens.radius.lg,
    backgroundColor: DesignTokens.surface.darkroom,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: DesignTokens.border.subtle,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 10,
    paddingHorizontal: 10,
    overflow: 'hidden',
    position: 'relative',
  },
  stageBayCompact: {
    minHeight: 218,
    paddingVertical: 8,
    paddingHorizontal: 8,
  },
  gridOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
  },
  gridHLine: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: StyleSheet.hairlineWidth,
    backgroundColor: DesignTokens.border.subtle,
  },
  gridVLine: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: StyleSheet.hairlineWidth,
    backgroundColor: DesignTokens.border.subtle,
  },
  bayMark: {
    position: 'absolute',
    width: 8,
    height: 8,
    borderColor: Primitives.neutral[500],
  },
  bayTL: {
    top: 6,
    left: 6,
    borderTopWidth: 1,
    borderLeftWidth: 1,
  },
  bayTR: {
    top: 6,
    right: 6,
    borderTopWidth: 1,
    borderRightWidth: 1,
  },
  bayBL: {
    bottom: 6,
    left: 6,
    borderBottomWidth: 1,
    borderLeftWidth: 1,
  },
  bayBR: {
    bottom: 6,
    right: 6,
    borderBottomWidth: 1,
    borderRightWidth: 1,
  },
  autoFadeTag: {
    position: 'absolute',
    top: 7,
    right: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 5,
    paddingVertical: 2,
    borderRadius: DesignTokens.radius.xs,
    backgroundColor: DesignTokens.readOnly.badgeAccentBg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: Primitives.blue.subtleBorder,
  },
  autoFadeTagText: {
    color: AppTheme.accent,
    fontSize: 8,
    fontWeight: '700',
  },

  /* Miniature device frame */
  deviceBezel: {
    borderWidth: 1.5,
    borderColor: DesignTokens.border.interactive,
    backgroundColor: DesignTokens.surface.darkroom,
    padding: 3,
    overflow: 'hidden',
  },
  deviceScreen: {
    flex: 1,
    borderRadius: 12,
    overflow: 'hidden',
    backgroundColor: DesignTokens.surface.darkroom,
    position: 'relative',
  },

  /* Abstract photography composition */
  photoStageOuter: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  photoStageFramed: {
    margin: 5,
    borderRadius: 6,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: Primitives.neutral[600],
    overflow: 'hidden',
  },
  photoCanvas: {
    position: 'absolute',
    backgroundColor: Primitives.neutral[900],
    overflow: 'hidden',
  },
  photoMatCover: {
    top: 0,
    bottom: 0,
    left: 0,
    right: 0,
  },
  photoMatContainPortrait: {
    top: '14%',
    bottom: '14%',
    left: 0,
    right: 0,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: DesignTokens.border.subtle,
  },
  photoMatContainLandscape: {
    top: 0,
    bottom: 0,
    left: '10%',
    right: '10%',
    borderLeftWidth: StyleSheet.hairlineWidth,
    borderRightWidth: StyleSheet.hairlineWidth,
    borderColor: DesignTokens.border.subtle,
  },
  photoMatSmartPortrait: {
    top: '6%',
    bottom: '6%',
    left: 0,
    right: 0,
  },
  photoMatSmartLandscape: {
    top: 0,
    bottom: 0,
    left: '4%',
    right: '4%',
  },
  skyTopBand: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: '42%',
    backgroundColor: Primitives.blue.ghostBg,
  },
  skyMidBand: {
    position: 'absolute',
    top: '30%',
    left: 0,
    right: 0,
    height: '28%',
    backgroundColor: Primitives.neutral[850],
    opacity: 0.72,
  },
  horizonGlowBand: {
    position: 'absolute',
    top: '44%',
    left: 0,
    right: 0,
    height: '18%',
    backgroundColor: Primitives.amber.ghostBg,
  },
  celestialOrb: {
    position: 'absolute',
    borderRadius: 999,
    backgroundColor: Primitives.amber.softBg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: Primitives.amber.subtleBorder,
  },
  celestialOrbPortrait: {
    width: 18,
    height: 18,
    top: '28%',
    right: '24%',
  },
  celestialOrbLandscape: {
    width: 16,
    height: 16,
    top: '22%',
    right: '28%',
  },
  ridgeFarLeft: {
    position: 'absolute',
    backgroundColor: Primitives.neutral[750],
    transform: [{ rotate: '45deg' }],
    borderRadius: 4,
    opacity: 0.9,
  },
  ridgeFarLeftPortrait: {
    width: 96,
    height: 96,
    left: -18,
    bottom: 8,
  },
  ridgeFarLeftLandscape: {
    width: 120,
    height: 120,
    left: -20,
    bottom: -44,
  },
  ridgeMidRight: {
    position: 'absolute',
    backgroundColor: Primitives.neutral[800],
    transform: [{ rotate: '45deg' }],
    borderRadius: 6,
  },
  ridgeMidRightPortrait: {
    width: 112,
    height: 112,
    right: -34,
    bottom: -14,
  },
  ridgeMidRightLandscape: {
    width: 136,
    height: 136,
    right: -28,
    bottom: -62,
  },
  foregroundSlope: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: '22%',
    backgroundColor: Primitives.neutral[950],
    opacity: 0.68,
  },
  reticleVertical: {
    position: 'absolute',
    top: '18%',
    bottom: '18%',
    left: '50%',
    width: StyleSheet.hairlineWidth,
    backgroundColor: DesignTokens.border.subtle,
  },
  reticleHorizontal: {
    position: 'absolute',
    left: '18%',
    right: '18%',
    top: '50%',
    height: StyleSheet.hairlineWidth,
    backgroundColor: DesignTokens.border.subtle,
  },
  reticleCenterDot: {
    position: 'absolute',
    top: '50%',
    left: '50%',
    width: 4,
    height: 4,
    marginTop: -2,
    marginLeft: -2,
    borderRadius: 2,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: Primitives.amber.subtleBorder,
  },
  vfCorner: {
    position: 'absolute',
    width: 6,
    height: 6,
    borderColor: Primitives.neutral[400],
    opacity: 0.45,
  },
  vfTL: { top: '18%', left: '16%', borderTopWidth: 1, borderLeftWidth: 1 },
  vfTR: { top: '18%', right: '16%', borderTopWidth: 1, borderRightWidth: 1 },
  vfBL: { bottom: '18%', left: '16%', borderBottomWidth: 1, borderLeftWidth: 1 },
  vfBR: { bottom: '18%', right: '16%', borderBottomWidth: 1, borderRightWidth: 1 },

  /* Slot states */
  slotBase: {
    borderWidth: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  slotInactive: {
    backgroundColor: 'transparent',
    borderColor: Primitives.neutral[500],
    borderStyle: 'dashed',
    opacity: 0.34,
  },
  slotPressed: {
    opacity: 0.68,
    transform: [{ scale: 0.96 }],
  },

  /* Progress line */
  progressLineSlot: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: 4,
    zIndex: 10,
    borderRadius: 0,
    borderTopWidth: 0,
    borderLeftWidth: 0,
    borderRightWidth: 0,
    alignItems: 'flex-start',
    justifyContent: 'center',
  },
  progressLineActive: {
    backgroundColor: Primitives.amber.ghostBg,
    borderBottomWidth: 0,
  },
  progressLineInactive: {
    borderBottomWidth: 1,
    borderStyle: 'dashed',
    borderColor: Primitives.neutral[500],
    opacity: 0.34,
  },
  progressLineFill: {
    width: '44%',
    height: 2.5,
    borderRadius: 2,
    backgroundColor: AppTheme.accentWarm,
  },

  /* Top bar */
  floatingTopChrome: {
    paddingTop: 7,
    paddingHorizontal: 5,
    zIndex: 5,
  },
  dockedTopChrome: {
    paddingTop: 6,
    paddingBottom: 4,
    paddingHorizontal: 5,
    backgroundColor: DesignTokens.surface.card,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: DesignTokens.border.card,
    zIndex: 5,
  },
  floatingTopChromeCompact: {
    paddingTop: 6,
    paddingHorizontal: 5,
    zIndex: 5,
  },
  dockedTopChromeCompact: {
    paddingTop: 5,
    paddingBottom: 3,
    paddingHorizontal: 5,
    backgroundColor: DesignTokens.surface.card,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: DesignTokens.border.card,
    zIndex: 5,
  },
  topBarRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 4,
    minHeight: 16,
  },
  topBarRowFull: {
    minHeight: 20,
  },
  topBarRightGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
  },
  topBarGhostPip: {
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: Primitives.neutral[600],
    opacity: 0.65,
  },
  topModeChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2.5,
    height: 15,
    paddingHorizontal: 4.5,
    borderRadius: DesignTokens.radius.pill,
  },
  topProgressChip: {
    height: 15,
    paddingHorizontal: 4.5,
    borderRadius: DesignTokens.radius.pill,
  },
  microStatusDot: {
    width: 4,
    height: 4,
    borderRadius: 2,
  },
  microChipText: {
    fontSize: 7,
    fontWeight: '700',
    lineHeight: 9,
  },
  microBlueText: {
    color: AppTheme.accent,
  },
  microAmberText: {
    color: AppTheme.accentWarm,
  },
  microDimText: {
    color: AppTheme.textTertiary,
  },
  tabularText: {
    fontVariant: ['tabular-nums'],
  },

  /* Status sub row (resume banner + zoom lock) */
  statusSubRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 4,
  },
  resumeBannerSlot: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    height: 14,
    paddingHorizontal: 5,
    borderRadius: DesignTokens.radius.xs,
    flexShrink: 1,
  },
  zoomLockSlot: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    height: 14,
    paddingHorizontal: 4,
    borderRadius: DesignTokens.radius.xs,
  },

  /* Portrait layout */
  portraitMiddleRegion: {
    flex: 1,
    position: 'relative',
    paddingHorizontal: 5,
    paddingTop: 4,
    paddingBottom: 4,
  },
  dockedMiddleBg: {
    backgroundColor: DesignTokens.surface.darkroom,
  },
  portraitMiddleRow: {
    flex: 1,
    flexDirection: 'row',
    gap: 4,
  },
  portraitMainCol: {
    flex: 1,
    justifyContent: 'space-between',
    gap: 4,
  },
  verticalFilmstripWrap: {
    justifyContent: 'center',
    paddingVertical: 2,
  },
  horizontalFilmstripWrap: {
    width: '100%',
  },
  floatingBottomChrome: {
    paddingHorizontal: 6,
    paddingBottom: 5,
    zIndex: 5,
  },
  dockedBottomChrome: {
    paddingHorizontal: 6,
    paddingVertical: 4,
    backgroundColor: DesignTokens.surface.card,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: DesignTokens.border.card,
    zIndex: 5,
  },

  /* Landscape layout */
  landscapeShellRow: {
    flex: 1,
    flexDirection: 'row',
    paddingTop: 2,
  },
  landscapeLeftRailWrap: {
    justifyContent: 'center',
    paddingLeft: 4,
    paddingVertical: 6,
    zIndex: 5,
  },
  dockedLeftRailChrome: {
    paddingLeft: 3,
    paddingRight: 3,
    backgroundColor: DesignTokens.surface.card,
    borderRightWidth: StyleSheet.hairlineWidth,
    borderRightColor: DesignTokens.border.card,
  },
  landscapeCenterCol: {
    flex: 1,
    position: 'relative',
    overflow: 'hidden',
  },
  landscapeCenterBody: {
    flex: 1,
    paddingHorizontal: 5,
    paddingTop: 3,
    paddingBottom: 5,
    justifyContent: 'space-between',
    gap: 3,
  },
  landscapeRightRailWrap: {
    justifyContent: 'center',
    paddingRight: 4,
    paddingVertical: 6,
    zIndex: 5,
  },
  dockedRightRailChrome: {
    paddingLeft: 3,
    paddingRight: 3,
    backgroundColor: DesignTokens.surface.card,
    borderLeftWidth: StyleSheet.hairlineWidth,
    borderLeftColor: DesignTokens.border.card,
  },

  /* Stage inner overlays */
  stageOverlayBody: {
    flex: 1,
    justifyContent: 'space-between',
  },
  stageUpperRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 4,
  },
  cardBadgeSlot: {
    height: 13,
    paddingHorizontal: 4,
    borderRadius: DesignTokens.radius.xs,
  },
  zoomMinimapSlot: {
    width: 18,
    height: 14,
    borderRadius: 3,
    position: 'relative',
    overflow: 'hidden',
  },
  zoomMinimapSlotActive: {
    backgroundColor: Primitives.neutral[950],
    borderColor: AppTheme.accentWarm,
    borderWidth: 1,
  },
  zoomMinimapSlotInactive: {
    backgroundColor: 'transparent',
    borderColor: Primitives.neutral[500],
    borderStyle: 'dashed',
    borderWidth: 1,
    opacity: 0.34,
  },
  zoomMinimapViewport: {
    position: 'absolute',
    top: 2,
    left: 2,
    width: 8,
    height: 6,
    borderRadius: 1,
    borderWidth: 1,
  },
  zoomMinimapViewportActive: {
    borderColor: AppTheme.accentWarm,
    backgroundColor: Primitives.amber.softBg,
  },
  zoomMinimapViewportInactive: {
    borderColor: Primitives.neutral[500],
    borderStyle: 'dashed',
    backgroundColor: 'transparent',
  },
  stageLowerBand: {
    gap: 3,
  },
  facePillRow: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
  },
  facePillSlot: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    height: 14,
    paddingHorizontal: 4.5,
    borderRadius: DesignTokens.radius.pill,
  },
  exifHudSlot: {
    alignSelf: 'flex-start',
    height: 13,
    paddingHorizontal: 4.5,
    borderRadius: DesignTokens.radius.xs,
  },

  /* Meta & undo row */
  metaUndoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 4,
  },
  metaFooterSlot: {
    flex: 1,
    height: 15,
    paddingHorizontal: 5,
    borderRadius: DesignTokens.radius.xs,
    alignItems: 'flex-start',
  },
  undoChipSlot: {
    width: 18,
    height: 15,
    borderRadius: DesignTokens.radius.pill,
  },

  /* Filmstrip slots */
  filmstripVerticalRail: {
    width: 24,
    height: '100%',
    borderRadius: DesignTokens.radius.xs,
    paddingVertical: 3,
  },
  filmstripCollapsedRail: {
    width: 11,
    height: 44,
    borderRadius: DesignTokens.radius.xs,
  },
  filmstripHorizontalRail: {
    width: '100%',
    height: 22,
    borderRadius: DesignTokens.radius.xs,
    paddingHorizontal: 3,
  },
  dockedRailSurface: {
    backgroundColor: DesignTokens.surface.elevated,
  },
  filmstripCollapsedInner: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  filmstripHiddenInner: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  filmstripFrames: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2.5,
    position: 'relative',
  },
  filmstripFramesV: {
    flexDirection: 'column',
  },
  filmstripFramesH: {
    flexDirection: 'row',
  },
  filmThumbV: {
    width: 16,
    height: 18,
    borderRadius: 2.5,
  },
  filmThumbH: {
    width: 18,
    height: 14,
    borderRadius: 2.5,
  },
  filmThumbIdle: {
    backgroundColor: Primitives.neutral[600],
    opacity: 0.72,
  },
  filmThumbBurst: {
    backgroundColor: Primitives.amber.softBg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: Primitives.amber.subtleBorder,
  },
  filmThumbActive: {
    backgroundColor: Primitives.amber.activeBg,
    borderWidth: 1,
    borderColor: AppTheme.accentWarm,
  },
  filmstripSlackPip: {
    position: 'absolute',
    top: -1,
    right: -1,
    width: 4,
    height: 4,
    borderRadius: 2,
    backgroundColor: AppTheme.accent,
  },

  /* Action dock slots */
  actionDockHorizontalFull: {
    width: '100%',
    height: 26,
    borderRadius: DesignTokens.radius.md,
    paddingHorizontal: 5,
  },
  actionDockHorizontalCompact: {
    width: '100%',
    height: 20,
    borderRadius: DesignTokens.radius.pill,
    paddingHorizontal: 6,
  },
  actionDockVerticalFull: {
    width: 26,
    height: '100%',
    borderRadius: DesignTokens.radius.md,
    paddingVertical: 5,
  },
  actionDockVerticalCompact: {
    width: 20,
    height: '100%',
    borderRadius: DesignTokens.radius.pill,
    paddingVertical: 5,
  },
  dockedDockSurface: {
    borderRadius: DesignTokens.radius.xs,
    backgroundColor: DesignTokens.surface.elevated,
  },
  dockHiddenInner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 3,
  },
  dockButtonsWrap: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'space-evenly',
    width: '100%',
  },
  dockButtonsH: {
    flexDirection: 'row',
  },
  dockButtonsV: {
    flexDirection: 'column',
  },
  dockBtnSlotH: {
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 1.5,
  },
  dockBtnSlotV: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  dockBtnFull: {
    paddingHorizontal: 2,
    paddingVertical: 2,
  },
  dockBtnCompact: {
    padding: 1,
  },
  dockColorDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  dockMicroLabelBar: {
    width: 10,
    height: 2,
    borderRadius: 1,
    backgroundColor: Primitives.neutral[300],
    opacity: 0.72,
  },

  /* Footer */
  footerWrap: {
    gap: 4,
  },
  legendRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  tipText: {
    flex: 1,
    color: AppTheme.textTertiary,
    fontSize: 10,
    fontWeight: '500',
  },
  feedbackPill: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  feedbackText: {
    color: AppTheme.accentWarm,
    fontSize: 10,
    fontWeight: '700',
  },
  legendDots: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  legendDotItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
  },
  legendDot: {
    width: 5,
    height: 5,
    borderRadius: 3,
  },
  legendDashedDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: Primitives.neutral[400],
  },
  legendDotText: {
    color: AppTheme.textTertiary,
    fontSize: 9,
    fontWeight: '600',
  },
  summaryLine: {
    color: AppTheme.textSecondary,
    fontSize: 10,
    fontWeight: '600',
    lineHeight: 14,
  },
});
