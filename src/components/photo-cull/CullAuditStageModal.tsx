/**
 * 已标注照片沉浸式连续核对舞台（CullAuditStageModal）：
 * - 同构全屏暗房画布 + 自适应空间规则引擎（`computeAdaptiveStageLayout`）+ 原生 `<LiquidGlassSurface />`；
 * - 顶栏为分体玻璃胶囊（左上关闭/范围标题、右上进度计次与自动推进开关）；
 * - 改标操作坞遵循法则 1 视口锚点：横宽屏 `right_rail`，竖/方屏 `bottom_island`（限宽 520pt），
 *   并按 `overlapsPhoto` 自动切换 `'regular' | 'clear'` 光学档位；
 * - 支持双指 1x–5x 捏合缩放、双击放大/复位、左右轻滑/边缘点按切图、未放大下滑关闭；
 * - 缩放/拖拽时 120ms 自动淡出退避外层 HUD 容器，1x 中央单击切换纯净看图（严禁初始 opacity: 0 挂载 GlassView）。
 */
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  runOnJS,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import {
  InfoBadge,
  LiquidGlassContainer,
  LiquidGlassSurface,
} from '@/components/ui';
import { AppTheme, DesignTokens, type SemanticTone } from '@/constants/theme';
import {
  BOTTOM_ISLAND_MAX_WIDTH,
  computeAdaptiveStageLayout,
  RIGHT_RAIL_WIDTH,
} from '@/lib/photo-cull/adaptiveStageLayout';
import {
  formatAssetMetaLine,
  formatDurationSec,
  formatNasStarLabel,
  type AnnotatedReviewEntry,
} from '@/lib/photo-cull/cullEngine';
import type { CullAsset, PhotoSourceKind } from '@/lib/photo-cull/types';
import {
  DOUBLE_TAP_MAX_DELAY_MS,
  EDGE_TAP_ZONE_RATIO,
  isTapInCenterSafeZone,
  isTapInEdgeZone,
  isTapInExclusionZone,
} from '@/lib/photo-cull/zoomMath';
import { resolveImageViewCachePolicy } from '@/lib/storage/storagePolicy';

export type RetagTarget =
  | { kind: 'nas_star'; starRating: 0 | 1 | 3 | 4 | 5 }
  | {
      kind: 'local_decision';
      decision: 'keep' | 'trash' | 'favorite' | 'unreviewed';
      targetAlbumName?: string;
    };

export interface CullAuditStageModalProps {
  visible: boolean;
  source: PhotoSourceKind;
  filterLabel: string;
  entries: readonly AnnotatedReviewEntry[];
  initialAssetId: string | null;
  undoCount?: number;
  mapAssetUri: (asset: CullAsset) => CullAsset;
  onRetag: (entry: AnnotatedReviewEntry, target: RetagTarget) => void;
  onUndo?: () => void;
  onOpenInfo?: (asset: CullAsset) => void;
  onJumpToDeck?: (assetId: string) => void;
  onClose: (lastAssetId: string | null) => void;
}

const NAS_RETAG_OPTIONS: readonly {
  rating: 0 | 1 | 3 | 4 | 5;
  label: string;
  shortLabel: string;
  railLabel: string;
  tone: SemanticTone;
  color: string;
}[] = [
  { rating: 0, label: '0★ 撤回', shortLabel: '0★撤', railLabel: '0★', tone: 'neutral', color: AppTheme.textSecondary },
  { rating: 1, label: '1★ 淘汰', shortLabel: '1★删', railLabel: '1★', tone: 'danger', color: AppTheme.danger },
  { rating: 3, label: '3★ 入库', shortLabel: '3★留', railLabel: '3★', tone: 'success', color: AppTheme.success },
  { rating: 4, label: '4★ 优选', shortLabel: '4★优', railLabel: '4★', tone: 'accent', color: AppTheme.accent },
  { rating: 5, label: '5★ 精选', shortLabel: '5★选', railLabel: '5★', tone: 'warm', color: AppTheme.accentWarm },
];

const LOCAL_RETAG_OPTIONS: readonly {
  decision: 'unreviewed' | 'trash' | 'keep' | 'favorite';
  label: string;
  icon: keyof typeof Ionicons.glyphMap;
  color: string;
}[] = [
  { decision: 'unreviewed', label: '撤回未审', icon: 'arrow-undo-outline', color: AppTheme.textSecondary },
  { decision: 'trash', label: '待删', icon: 'trash-outline', color: AppTheme.danger },
  { decision: 'keep', label: '保留', icon: 'checkmark-circle-outline', color: AppTheme.success },
  { decision: 'favorite', label: '精选', icon: 'star-outline', color: AppTheme.accentWarm },
];

function getEntryBadgeMeta(
  source: PhotoSourceKind,
  entry: AnnotatedReviewEntry,
): { label: string; tone: SemanticTone } {
  if (source === 'synology') {
    const star = entry.starRating ?? 0;
    const prefix = entry.isPendingSync ? '待·' : '☁️ ';
    if (star === 0) return { label: `${prefix}未标星`, tone: 'neutral' };
    if (star === 1) return { label: `${prefix}${formatNasStarLabel(1)}`, tone: 'danger' };
    if (star === 4) return { label: `${prefix}${formatNasStarLabel(4)}`, tone: 'accent' };
    if (star >= 5) return { label: `${prefix}${formatNasStarLabel(5)}`, tone: 'warm' };
    return { label: `${prefix}${formatNasStarLabel(star)}`, tone: 'success' };
  }
  const pendingPrefix = entry.isPendingSync ? '待·' : '';
  if (entry.decision === 'trash') return { label: `${pendingPrefix}待删`, tone: 'danger' };
  if (entry.targetAlbumName) return { label: `${pendingPrefix}归「${entry.targetAlbumName}」`, tone: 'accent' };
  if (entry.decision === 'favorite') return { label: `${pendingPrefix}精选`, tone: 'warm' };
  return { label: `${pendingPrefix}保留`, tone: 'success' };
}

export function CullAuditStageModal({
  visible,
  source,
  filterLabel,
  entries,
  initialAssetId,
  undoCount = 0,
  mapAssetUri,
  onRetag,
  onUndo,
  onOpenInfo,
  onJumpToDeck,
  onClose,
}: CullAuditStageModalProps): React.JSX.Element | null {
  const insets = useSafeAreaInsets();
  const { width: screenWidth, height: screenHeight } = useWindowDimensions();

  // 打开时锁定本次会话快照，避免改标移出当前分类后下标漂移吞掉紧邻照片
  const [sessionEntries, setSessionEntries] = useState<AnnotatedReviewEntry[]>([]);
  const [localOverrides, setLocalOverrides] = useState<
    Record<string, { starRating?: number; decision?: 'keep' | 'trash' | 'favorite' | 'unreviewed' }>
  >({});
  const [currentIndex, setCurrentIndex] = useState(0);
  const [autoAdvance, setAutoAdvance] = useState(true);
  const [hudVisible, setHudVisible] = useState(true);
  const [hudEvading, setHudEvading] = useState(false);
  const [toastText, setToastText] = useState<string | null>(null);
  const wasVisibleRef = useRef(false);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const advanceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Reanimated 手势缩放、滑切与 HUD 退避状态（初始均为 1，避免初始 opacity: 0 挂载 GlassView）
  const scale = useSharedValue(1);
  const savedScale = useSharedValue(1);
  const translateX = useSharedValue(0);
  const translateY = useSharedValue(0);
  const savedPanX = useSharedValue(0);
  const savedPanY = useSharedValue(0);
  const swipeX = useSharedValue(0);
  const swipeY = useSharedValue(0);
  const dragActiveSV = useSharedValue(0);
  const hudVisibleSV = useSharedValue(1);
  const hudEvadingSV = useSharedValue(0);
  const hudOpacitySV = useSharedValue(1);
  const stageWSV = useSharedValue(screenWidth);
  const stageHSV = useSharedValue(screenHeight);
  const topExclSV = useSharedValue(0);
  const bottomExclSV = useSharedValue(0);
  const leftExclSV = useSharedValue(0);
  const rightExclSV = useSharedValue(0);

  const resetZoomAndSwipe = useCallback(() => {
    scale.value = withTiming(1, { duration: 160 });
    savedScale.value = 1;
    translateX.value = withTiming(0, { duration: 160 });
    translateY.value = withTiming(0, { duration: 160 });
    savedPanX.value = 0;
    savedPanY.value = 0;
    swipeX.value = 0;
    swipeY.value = 0;
    dragActiveSV.value = 0;
  }, [dragActiveSV, savedPanX, savedPanY, savedScale, scale, swipeX, swipeY, translateX, translateY]);

  useEffect(() => {
    if (visible && !wasVisibleRef.current) {
      const snapshot = [...entries];
      setSessionEntries(snapshot);
      setLocalOverrides({});
      const foundIdx = initialAssetId
        ? snapshot.findIndex((it) => it.assetId === initialAssetId)
        : 0;
      setCurrentIndex(foundIdx >= 0 ? foundIdx : 0);
      setToastText(null);
      setHudVisible(true);
      setHudEvading(false);
      hudVisibleSV.value = 1;
      hudEvadingSV.value = 0;
      hudOpacitySV.value = 1;
      resetZoomAndSwipe();
    }
    wasVisibleRef.current = visible;
  }, [
    entries,
    hudEvadingSV,
    hudOpacitySV,
    hudVisibleSV,
    initialAssetId,
    resetZoomAndSwipe,
    visible,
  ]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      if (advanceTimerRef.current) clearTimeout(advanceTimerRef.current);
    };
  }, []);

  const currentEntry = sessionEntries[currentIndex] ?? null;
  const liveEntry = currentEntry
    ? entries.find((e) => e.assetId === currentEntry.assetId)
    : undefined;
  const override = currentEntry ? localOverrides[currentEntry.assetId] : undefined;
  const effectiveEntry: AnnotatedReviewEntry | null = currentEntry
    ? override
      ? {
          ...currentEntry,
          starRating:
            typeof override.starRating === 'number'
              ? override.starRating
              : liveEntry?.starRating ?? currentEntry.starRating,
          decision:
            override.decision && override.decision !== 'unreviewed'
              ? override.decision
              : liveEntry?.decision ?? currentEntry.decision,
          isPendingSync: true,
          isCloudSynced: false,
        }
      : liveEntry ?? currentEntry
    : null;

  const mappedAsset = effectiveEntry ? mapAssetUri(effectiveEntry.asset) : null;
  const photoW = mappedAsset?.width ?? 0;
  const photoH = mappedAsset?.height ?? 0;

  const stageLayout = useMemo(
    () =>
      computeAdaptiveStageLayout({
        viewportW: screenWidth,
        viewportH: screenHeight,
        insets,
        photoW,
        photoH,
        isBurst: false,
        hudVisible: hudVisible && !hudEvading,
        filmstripMode: 'hidden',
        actionDockMode: 'full',
        showMetaFooter: true,
        showExifHud: false,
        fitMode: 'contain',
        hudChromeMode: 'floating',
      }),
    [hudEvading, hudVisible, insets, photoH, photoW, screenHeight, screenWidth],
  );

  useEffect(() => {
    stageWSV.value = screenWidth;
    stageHSV.value = screenHeight;
    topExclSV.value = stageLayout.exclusions.topExclusionH;
    bottomExclSV.value = stageLayout.exclusions.bottomExclusionH;
    leftExclSV.value = stageLayout.exclusions.leftExclusionW;
    rightExclSV.value = stageLayout.exclusions.rightExclusionW;
  }, [
    bottomExclSV,
    leftExclSV,
    rightExclSV,
    screenHeight,
    screenWidth,
    stageHSV,
    stageLayout.exclusions.bottomExclusionH,
    stageLayout.exclusions.leftExclusionW,
    stageLayout.exclusions.rightExclusionW,
    stageLayout.exclusions.topExclusionH,
    stageWSV,
    topExclSV,
  ]);

  useEffect(() => {
    const nextVal = hudVisible ? 1 : 0;
    hudVisibleSV.value = nextVal;
    if (hudEvadingSV.value === 0) {
      hudOpacitySV.value = withTiming(nextVal, { duration: 160 });
    }
  }, [hudEvadingSV, hudOpacitySV, hudVisible, hudVisibleSV]);

  useAnimatedReaction(
    () => scale.value > 1.05 || dragActiveSV.value === 1,
    (evading, prev) => {
      if (evading !== prev) {
        hudEvadingSV.value = evading ? 1 : 0;
        runOnJS(setHudEvading)(evading);
      }
      const target = evading ? 0 : hudVisibleSV.value;
      hudOpacitySV.value = withTiming(target, { duration: evading ? 120 : 160 });
    },
  );

  const toggleHudVisible = useCallback(() => {
    setHudVisible((prev) => !prev);
  }, []);

  const showQuickToast = useCallback((msg: string) => {
    setToastText(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToastText(null), 1100);
  }, []);

  const stepTo = useCallback(
    (delta: -1 | 1) => {
      if (sessionEntries.length === 0) return;
      const next = currentIndex + delta;
      if (next < 0) {
        if (Platform.OS !== 'web') void Haptics.selectionAsync().catch(() => {});
        showQuickToast('已是本组第 1 张');
        return;
      }
      if (next >= sessionEntries.length) {
        if (Platform.OS !== 'web') void Haptics.selectionAsync().catch(() => {});
        showQuickToast('已核对完最后 1 张');
        return;
      }
      if (Platform.OS !== 'web') void Haptics.selectionAsync().catch(() => {});
      resetZoomAndSwipe();
      setCurrentIndex(next);
    },
    [currentIndex, resetZoomAndSwipe, sessionEntries.length, showQuickToast],
  );

  const handleClose = useCallback(() => {
    if (advanceTimerRef.current) clearTimeout(advanceTimerRef.current);
    onClose(currentEntry?.assetId ?? null);
  }, [currentEntry?.assetId, onClose]);

  const handleApplyRetag = useCallback(
    (target: RetagTarget) => {
      if (!currentEntry) return;
      if (Platform.OS !== 'web') {
        void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
      }

      if (target.kind === 'nas_star') {
        setLocalOverrides((prev) => ({
          ...prev,
          [currentEntry.assetId]: { starRating: target.starRating },
        }));
        showQuickToast(
          target.starRating === 0
            ? '已撤回星标（0★）'
            : `已改为 ${formatNasStarLabel(target.starRating)}`,
        );
      } else {
        setLocalOverrides((prev) => ({
          ...prev,
          [currentEntry.assetId]: { decision: target.decision },
        }));
        const label =
          target.decision === 'unreviewed'
            ? '已撤回未审'
            : target.decision === 'trash'
              ? '已改为待删'
              : target.decision === 'favorite'
                ? '已改为精选'
                : '已改为保留';
        showQuickToast(label);
      }

      onRetag(currentEntry, target);

      if (autoAdvance && currentIndex < sessionEntries.length - 1) {
        if (advanceTimerRef.current) clearTimeout(advanceTimerRef.current);
        advanceTimerRef.current = setTimeout(() => {
          advanceTimerRef.current = null;
          resetZoomAndSwipe();
          setCurrentIndex((idx) => Math.min(idx + 1, sessionEntries.length - 1));
        }, 180);
      }
    },
    [
      autoAdvance,
      currentEntry,
      currentIndex,
      onRetag,
      resetZoomAndSwipe,
      sessionEntries.length,
      showQuickToast,
    ],
  );

  useEffect(() => {
    if (!visible || Platform.OS !== 'web' || typeof window === 'undefined') {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as { tagName?: string; isContentEditable?: boolean } | null;
      const tag = target?.tagName?.toUpperCase();
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) {
        return;
      }

      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        handleClose();
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        event.stopImmediatePropagation();
        stepTo(-1);
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        event.stopImmediatePropagation();
        stepTo(1);
      } else if (event.key === '0') {
        event.preventDefault();
        event.stopImmediatePropagation();
        handleApplyRetag(
          source === 'synology'
            ? { kind: 'nas_star', starRating: 0 }
            : { kind: 'local_decision', decision: 'unreviewed' },
        );
      } else if (event.key === '1') {
        event.preventDefault();
        event.stopImmediatePropagation();
        handleApplyRetag(
          source === 'synology'
            ? { kind: 'nas_star', starRating: 1 }
            : { kind: 'local_decision', decision: 'trash' },
        );
      } else if (event.key === '3') {
        event.preventDefault();
        event.stopImmediatePropagation();
        handleApplyRetag(
          source === 'synology'
            ? { kind: 'nas_star', starRating: 3 }
            : { kind: 'local_decision', decision: 'keep' },
        );
      } else if (event.key === '4' && source === 'synology') {
        event.preventDefault();
        event.stopImmediatePropagation();
        handleApplyRetag({ kind: 'nas_star', starRating: 4 });
      } else if (event.key === '5') {
        event.preventDefault();
        event.stopImmediatePropagation();
        handleApplyRetag(
          source === 'synology'
            ? { kind: 'nas_star', starRating: 5 }
            : { kind: 'local_decision', decision: 'favorite' },
        );
      } else if ((event.key === 'i' || event.key === 'I') && onOpenInfo && effectiveEntry) {
        event.preventDefault();
        event.stopImmediatePropagation();
        onOpenInfo(effectiveEntry.asset);
      } else if ((event.key === 'z' || event.key === 'Z') && onUndo && undoCount > 0) {
        event.preventDefault();
        event.stopImmediatePropagation();
        onUndo();
      }
    };

    window.addEventListener('keydown', onKeyDown, { capture: true });
    return () => {
      window.removeEventListener('keydown', onKeyDown, { capture: true });
    };
  }, [
    effectiveEntry,
    handleApplyRetag,
    handleClose,
    onOpenInfo,
    onUndo,
    source,
    stepTo,
    undoCount,
    visible,
  ]);

  const pinchGesture = Gesture.Pinch()
    .onBegin(() => {
      dragActiveSV.value = 1;
    })
    .onUpdate((e) => {
      const next = Math.max(1, Math.min(5, savedScale.value * e.scale));
      scale.value = next;
    })
    .onEnd(() => {
      if (scale.value <= 1.04) {
        scale.value = withTiming(1, { duration: 150 });
        savedScale.value = 1;
        translateX.value = withTiming(0, { duration: 150 });
        translateY.value = withTiming(0, { duration: 150 });
        savedPanX.value = 0;
        savedPanY.value = 0;
      } else {
        savedScale.value = scale.value;
      }
    })
    .onFinalize(() => {
      dragActiveSV.value = 0;
    });

  const panGesture = Gesture.Pan()
    .minDistance(10)
    .onUpdate((e) => {
      if (
        savedScale.value > 1.05 ||
        Math.abs(e.translationX) > 18 ||
        Math.abs(e.translationY) > 18
      ) {
        dragActiveSV.value = 1;
      }
      if (savedScale.value > 1.05) {
        translateX.value = savedPanX.value + e.translationX;
        translateY.value = savedPanY.value + e.translationY;
      } else {
        swipeX.value = e.translationX;
        if (e.translationY > 0) {
          swipeY.value = e.translationY * 0.6;
        }
      }
    })
    .onEnd((e) => {
      if (savedScale.value > 1.05) {
        savedPanX.value = translateX.value;
        savedPanY.value = translateY.value;
        return;
      }
      if (e.translationY > 110 && Math.abs(e.translationX) < 80) {
        swipeY.value = withTiming(300, { duration: 150 });
        runOnJS(handleClose)();
        return;
      }
      const threshold = Math.min(84, screenWidth * 0.22);
      if (e.translationX <= -threshold || e.velocityX <= -600) {
        swipeX.value = withSpring(0, { damping: 24, stiffness: 260 });
        swipeY.value = withSpring(0, { damping: 24, stiffness: 260 });
        runOnJS(stepTo)(1);
      } else if (e.translationX >= threshold || e.velocityX >= 600) {
        swipeX.value = withSpring(0, { damping: 24, stiffness: 260 });
        swipeY.value = withSpring(0, { damping: 24, stiffness: 260 });
        runOnJS(stepTo)(-1);
      } else {
        swipeX.value = withSpring(0, { damping: 22, stiffness: 260 });
        swipeY.value = withSpring(0, { damping: 22, stiffness: 260 });
      }
    })
    .onFinalize(() => {
      dragActiveSV.value = 0;
    });

  const doubleTapGesture = Gesture.Tap()
    .numberOfTaps(2)
    .maxDelay(DOUBLE_TAP_MAX_DELAY_MS)
    .onTouchesDown((e, stateManager) => {
      if (e.allTouches.length !== 1) return;
      const touch = e.allTouches[0];
      if (
        isTapInExclusionZone({
          tapX: touch.x,
          tapY: touch.y,
          viewportW: stageWSV.value,
          viewportH: stageHSV.value,
          topExclusionH: topExclSV.value,
          bottomExclusionH: bottomExclSV.value,
          leftExclusionW: leftExclSV.value,
          rightExclusionW: rightExclSV.value,
        }) ||
        isTapInEdgeZone(touch.x, stageWSV.value)
      ) {
        stateManager.fail();
      }
    })
    .onEnd(() => {
      if (savedScale.value > 1.1) {
        scale.value = withTiming(1, { duration: 180 });
        savedScale.value = 1;
        translateX.value = withTiming(0, { duration: 180 });
        translateY.value = withTiming(0, { duration: 180 });
        savedPanX.value = 0;
        savedPanY.value = 0;
      } else {
        scale.value = withTiming(2.5, { duration: 180 });
        savedScale.value = 2.5;
      }
    });

  const singleTapGesture = Gesture.Tap()
    .maxDuration(350)
    .maxDistance(18)
    .onEnd((e, success) => {
      if (!success || scale.value > 1.05 || dragActiveSV.value === 1) return;
      if (
        isTapInExclusionZone({
          tapX: e.x,
          tapY: e.y,
          viewportW: stageWSV.value,
          viewportH: stageHSV.value,
          topExclusionH: topExclSV.value,
          bottomExclusionH: bottomExclSV.value,
          leftExclusionW: leftExclSV.value,
          rightExclusionW: rightExclSV.value,
        })
      ) {
        return;
      }
      if (isTapInEdgeZone(e.x, stageWSV.value)) {
        runOnJS(stepTo)(e.x < stageWSV.value * EDGE_TAP_ZONE_RATIO ? -1 : 1);
      } else if (isTapInCenterSafeZone(e.x, stageWSV.value)) {
        runOnJS(toggleHudVisible)();
      }
    });

  const composedGesture = Gesture.Simultaneous(
    pinchGesture,
    panGesture,
    Gesture.Exclusive(doubleTapGesture, singleTapGesture),
  );

  const imageAnimStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: swipeX.value + translateX.value },
      { translateY: swipeY.value + translateY.value },
      { scale: scale.value },
    ],
  }));

  const hudAnimatedStyle = useAnimatedStyle(() => ({
    opacity: hudOpacitySV.value,
  }));

  if (!visible || !effectiveEntry || !mappedAsset) return null;

  const badgeMeta = getEntryBadgeMeta(source, effectiveEntry);
  const videoDuration =
    mappedAsset.mediaType === 'video' ? formatDurationSec(mappedAsset.durationSec) : '';
  const activeNasStar = override?.starRating ?? effectiveEntry.starRating ?? 0;
  const activeLocalDec = override?.decision ?? effectiveEntry.decision;
  const isRightRail = stageLayout.dockPlacement === 'right_rail';
  const hudInteractive = hudVisible && !hudEvading;
  const topOverlaps = stageLayout.overlapsPhoto.topHeader;
  const bottomOverlaps =
    stageLayout.overlapsPhoto.bottomDock || stageLayout.overlapsPhoto.metaFooter;
  const railOverlaps = stageLayout.overlapsPhoto.rightRail;
  const metaCardOverlaps = stageLayout.overlapsPhoto.metaFooter;
  const topOffset = Math.max(insets.top, 10) + 6;
  const bottomOffset = Math.max(insets.bottom, 10) + 4;
  const leftOffset = Math.max(insets.left, 10) + 2;
  const rightOffset = Math.max(insets.right, 10) + 2;

  return (
    <Modal
      visible={visible}
      transparent={false}
      animationType="fade"
      statusBarTranslucent
      onRequestClose={handleClose}
    >
      <View style={styles.root}>
        {/* 同构全屏手势画布 */}
        <GestureDetector gesture={composedGesture}>
          <View style={[StyleSheet.absoluteFill, styles.stageFill]}>
            <Animated.View style={[styles.imageWrap, imageAnimStyle]}>
              <Image
                source={{ uri: mappedAsset.previewUri || mappedAsset.uri }}
                style={styles.image}
                contentFit="contain"
                cachePolicy={resolveImageViewCachePolicy(
                  mappedAsset.previewUri || mappedAsset.uri,
                )}
                recyclingKey={mappedAsset.id}
              />
            </Animated.View>
          </View>
        </GestureDetector>

        {/* 视频时长角标 */}
        {videoDuration ? (
          <View
            style={[
              styles.videoTag,
              {
                bottom: isRightRail
                  ? bottomOffset + 48
                  : bottomOffset + 152,
              },
            ]}
            pointerEvents="none"
          >
            <InfoBadge
              label={`视频封面 · ${videoDuration}`}
              tone="warm"
              icon="videocam"
            />
          </View>
        ) : null}

        {/* 轻量操作提示 */}
        {toastText ? (
          <View
            style={[styles.toastWrap, { top: topOffset + 54 }]}
            pointerEvents="none"
          >
            <LiquidGlassSurface
              overlapsPhoto
              borderRadius={DesignTokens.radius.pill}
              style={styles.toastPill}
            >
              <Ionicons name="checkmark-circle" size={14} color={AppTheme.success} />
              <Text style={styles.toastText}>{toastText}</Text>
            </LiquidGlassSurface>
          </View>
        ) : null}

        {/* 外层 HUD 容器统一承载 120ms 退避与纯净看图显隐动画（避免初始 opacity: 0 挂载 GlassView） */}
        <Animated.View
          style={[StyleSheet.absoluteFill, hudAnimatedStyle]}
          pointerEvents={hudInteractive ? 'box-none' : 'none'}
        >
          {/* 分体玻璃顶栏：左上退出/范围标题 + 右上进度计次与自动推进开关 */}
          <View
            style={[
              styles.topBarRow,
              {
                top: topOffset,
                left: leftOffset,
                right: rightOffset,
              },
            ]}
            pointerEvents="box-none"
          >
            <LiquidGlassSurface
              overlapsPhoto={topOverlaps}
              animateStyle
              borderRadius={DesignTokens.radius.pill}
              style={styles.topLeftCapsule}
            >
              <Pressable
                onPress={handleClose}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel="关闭连续核对并返回网格"
                style={({ pressed }) => [styles.topCloseBtn, pressed && styles.pressed]}
              >
                <Ionicons name="close" size={18} color={AppTheme.textPrimary} />
              </Pressable>
              <Text style={styles.topTitle} numberOfLines={1}>
                快速核对 · {filterLabel}
              </Text>
            </LiquidGlassSurface>

            <LiquidGlassContainer spacing={8} style={styles.topRightGroup}>
              <LiquidGlassSurface
                overlapsPhoto={topOverlaps}
                animateStyle
                borderRadius={DesignTokens.radius.pill}
                style={styles.topCounterCapsule}
              >
                <Text style={styles.topCounterText} numberOfLines={1}>
                  {currentIndex + 1} / {sessionEntries.length}
                </Text>
              </LiquidGlassSurface>

              <LiquidGlassSurface
                overlapsPhoto={topOverlaps}
                animateStyle
                borderRadius={DesignTokens.radius.pill}
                style={[
                  styles.topModeCapsule,
                  autoAdvance && styles.topModeCapsuleActive,
                ]}
              >
                <Pressable
                  onPress={() => {
                    if (Platform.OS !== 'web') void Haptics.selectionAsync().catch(() => {});
                    setAutoAdvance((v) => !v);
                  }}
                  hitSlop={6}
                  accessibilityRole="switch"
                  accessibilityState={{ checked: autoAdvance }}
                  accessibilityLabel={autoAdvance ? '改标后自动切下一张已开启' : '改标后停留当前照片'}
                  style={({ pressed }) => [styles.topModeBtn, pressed && styles.pressed]}
                >
                  <Ionicons
                    name={autoAdvance ? 'flash' : 'pin-outline'}
                    size={12}
                    color={autoAdvance ? DesignTokens.text.onBright : AppTheme.textSecondary}
                  />
                  <Text
                    style={[
                      styles.modePillText,
                      autoAdvance && { color: DesignTokens.text.onBright },
                    ]}
                    numberOfLines={1}
                  >
                    {autoAdvance ? '自动下一张' : '留本张'}
                  </Text>
                </Pressable>
              </LiquidGlassSurface>
            </LiquidGlassContainer>
          </View>

          {isRightRail ? (
            <>
              {/* 法则 1 横宽屏：右侧拇指改标操作轨（宽度严格对齐 RIGHT_RAIL_WIDTH） */}
              <View
                style={[
                  styles.rightRailAnchor,
                  {
                    right: rightOffset,
                    top: topOffset + 52,
                    bottom: bottomOffset + 12,
                  },
                ]}
                pointerEvents="box-none"
              >
                <LiquidGlassSurface
                  overlapsPhoto={railOverlaps}
                  animateStyle
                  borderRadius={28}
                  style={styles.rightRailSurface}
                >
                  <Pressable
                    onPress={() => stepTo(-1)}
                    disabled={currentIndex <= 0}
                    hitSlop={6}
                    accessibilityRole="button"
                    accessibilityLabel="上一张"
                    style={({ pressed }) => [
                      styles.railNavBtn,
                      currentIndex <= 0 && styles.disabled,
                      pressed && styles.pressedScale,
                    ]}
                  >
                    <Ionicons name="chevron-up" size={18} color={AppTheme.textPrimary} />
                  </Pressable>

                  <View style={styles.railDivider} />

                  {source === 'synology'
                    ? NAS_RETAG_OPTIONS.map((opt) => {
                        const active = activeNasStar === opt.rating;
                        return (
                          <Pressable
                            key={opt.rating}
                            onPress={() =>
                              handleApplyRetag({ kind: 'nas_star', starRating: opt.rating })
                            }
                            hitSlop={4}
                            accessibilityRole="button"
                            accessibilityState={{ selected: active }}
                            accessibilityLabel={`改标为 ${opt.label}`}
                            style={({ pressed }) => [
                              styles.railRetagBtn,
                              active && {
                                borderColor: opt.color,
                                backgroundColor: `${opt.color}28`,
                              },
                              pressed && styles.pressedScale,
                            ]}
                          >
                            <Text
                              style={[
                                styles.railRetagText,
                                active && { color: opt.color, fontWeight: '800' },
                              ]}
                              numberOfLines={1}
                            >
                              {opt.railLabel}
                            </Text>
                          </Pressable>
                        );
                      })
                    : LOCAL_RETAG_OPTIONS.map((opt) => {
                        const active = activeLocalDec === opt.decision;
                        return (
                          <Pressable
                            key={opt.decision}
                            onPress={() =>
                              handleApplyRetag({
                                kind: 'local_decision',
                                decision: opt.decision,
                              })
                            }
                            hitSlop={4}
                            accessibilityRole="button"
                            accessibilityState={{ selected: active }}
                            accessibilityLabel={`改标为 ${opt.label}`}
                            style={({ pressed }) => [
                              styles.railRetagBtn,
                              active && {
                                borderColor: opt.color,
                                backgroundColor: `${opt.color}28`,
                              },
                              pressed && styles.pressedScale,
                            ]}
                          >
                            <Ionicons
                              name={opt.icon}
                              size={16}
                              color={active ? opt.color : AppTheme.textSecondary}
                            />
                          </Pressable>
                        );
                      })}

                  <View style={styles.railDivider} />

                  <Pressable
                    onPress={() => stepTo(1)}
                    disabled={currentIndex >= sessionEntries.length - 1}
                    hitSlop={6}
                    accessibilityRole="button"
                    accessibilityLabel="下一张"
                    style={({ pressed }) => [
                      styles.railNavBtn,
                      currentIndex >= sessionEntries.length - 1 && styles.disabled,
                      pressed && styles.pressedScale,
                    ]}
                  >
                    <Ionicons name="chevron-down" size={18} color={AppTheme.textPrimary} />
                  </Pressable>
                </LiquidGlassSurface>
              </View>

              {/* 横宽屏左下紧凑信息与辅助动作胶囊 */}
              <View
                style={[
                  styles.leftBottomMetaAnchor,
                  {
                    left: leftOffset,
                    bottom: bottomOffset,
                    maxWidth: Math.max(
                      200,
                      screenWidth - leftOffset - rightOffset - RIGHT_RAIL_WIDTH - 20,
                    ),
                  },
                ]}
                pointerEvents="box-none"
              >
                <LiquidGlassSurface
                  overlapsPhoto={metaCardOverlaps}
                  animateStyle
                  borderRadius={DesignTokens.radius.pill}
                  style={styles.leftMetaCapsule}
                >
                  <InfoBadge label={badgeMeta.label} tone={badgeMeta.tone} dot />
                  <Text style={styles.leftMetaText} numberOfLines={1}>
                    {mappedAsset.filename} · {formatAssetMetaLine(mappedAsset)}
                    {Platform.OS === 'web'
                      ? ` · 键 ←/→ · ${source === 'synology' ? '1/3/4/5/0' : '1/3/5/0'}`
                      : ''}
                  </Text>
                  {onUndo && undoCount > 0 ? (
                    <Pressable
                      onPress={onUndo}
                      hitSlop={6}
                      accessibilityRole="button"
                      accessibilityLabel="撤销上一步改标"
                      style={({ pressed }) => [styles.compactAuxBtn, pressed && styles.pressed]}
                    >
                      <Ionicons name="arrow-undo" size={13} color={AppTheme.accentWarm} />
                      <Text style={styles.compactUndoText}>撤销</Text>
                    </Pressable>
                  ) : onJumpToDeck ? (
                    <Pressable
                      onPress={() => {
                        onJumpToDeck(effectiveEntry.assetId);
                        onClose(effectiveEntry.assetId);
                      }}
                      hitSlop={6}
                      accessibilityRole="button"
                      accessibilityLabel="在主审片台中定位此张"
                      style={({ pressed }) => [styles.compactAuxBtn, pressed && styles.pressed]}
                    >
                      <Ionicons name="locate-outline" size={13} color={AppTheme.accent} />
                      <Text style={styles.compactJumpText}>主舞台</Text>
                    </Pressable>
                  ) : null}
                  {onOpenInfo ? (
                    <Pressable
                      onPress={() => onOpenInfo(effectiveEntry.asset)}
                      hitSlop={8}
                      accessibilityRole="button"
                      accessibilityLabel="查看拍摄参数与位置"
                      style={({ pressed }) => [styles.miniIconBtn, pressed && styles.pressed]}
                    >
                      <Ionicons
                        name="information-circle-outline"
                        size={16}
                        color={AppTheme.textSecondary}
                      />
                    </Pressable>
                  ) : null}
                </LiquidGlassSurface>
              </View>
            </>
          ) : (
            /* 法则 1 竖/方屏：底部居中玻璃操作岛（限宽 520pt） */
            <View
              style={[styles.bottomIslandAnchor, { bottom: bottomOffset }]}
              pointerEvents="box-none"
            >
              <LiquidGlassSurface
                overlapsPhoto={bottomOverlaps}
                animateStyle
                borderRadius={22}
                style={[
                  styles.bottomIslandSurface,
                  {
                    width: stageLayout.dockWidth,
                    maxWidth: BOTTOM_ISLAND_MAX_WIDTH,
                  },
                ]}
              >
                <View style={styles.metaLineRow}>
                  <InfoBadge label={badgeMeta.label} tone={badgeMeta.tone} dot />
                  <Text style={styles.metaLineText} numberOfLines={1}>
                    {mappedAsset.filename} · {formatAssetMetaLine(mappedAsset)}
                  </Text>
                  {onOpenInfo ? (
                    <Pressable
                      onPress={() => onOpenInfo(effectiveEntry.asset)}
                      hitSlop={8}
                      accessibilityRole="button"
                      accessibilityLabel="查看拍摄参数与位置"
                      style={({ pressed }) => [styles.miniIconBtn, pressed && styles.pressed]}
                    >
                      <Ionicons
                        name="information-circle-outline"
                        size={16}
                        color={AppTheme.textSecondary}
                      />
                    </Pressable>
                  ) : null}
                </View>

                {source === 'synology' ? (
                  <View style={styles.retagBar}>
                    {NAS_RETAG_OPTIONS.map((opt) => {
                      const active = activeNasStar === opt.rating;
                      return (
                        <Pressable
                          key={opt.rating}
                          onPress={() =>
                            handleApplyRetag({ kind: 'nas_star', starRating: opt.rating })
                          }
                          accessibilityRole="button"
                          accessibilityState={{ selected: active }}
                          accessibilityLabel={`改标为 ${opt.label}`}
                          style={({ pressed }) => [
                            styles.retagBtn,
                            active && {
                              borderColor: opt.color,
                              backgroundColor: `${opt.color}26`,
                            },
                            pressed && styles.pressedScale,
                          ]}
                        >
                          <Text
                            style={[
                              styles.retagBtnText,
                              active && { color: opt.color, fontWeight: '800' },
                            ]}
                            numberOfLines={1}
                          >
                            {opt.shortLabel}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                ) : (
                  <View style={styles.retagBar}>
                    {LOCAL_RETAG_OPTIONS.map((opt) => {
                      const active = activeLocalDec === opt.decision;
                      return (
                        <Pressable
                          key={opt.decision}
                          onPress={() =>
                            handleApplyRetag({
                              kind: 'local_decision',
                              decision: opt.decision,
                            })
                          }
                          accessibilityRole="button"
                          accessibilityState={{ selected: active }}
                          accessibilityLabel={`改标为 ${opt.label}`}
                          style={({ pressed }) => [
                            styles.retagBtn,
                            active && {
                              borderColor: opt.color,
                              backgroundColor: `${opt.color}26`,
                            },
                            pressed && styles.pressedScale,
                          ]}
                        >
                          <Ionicons
                            name={opt.icon}
                            size={14}
                            color={active ? opt.color : AppTheme.textSecondary}
                          />
                          <Text
                            style={[
                              styles.retagBtnText,
                              active && { color: opt.color, fontWeight: '800' },
                            ]}
                            numberOfLines={1}
                          >
                            {opt.label}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                )}

                <View style={styles.bottomActions}>
                  <Pressable
                    onPress={() => stepTo(-1)}
                    disabled={currentIndex <= 0}
                    hitSlop={6}
                    accessibilityRole="button"
                    accessibilityLabel="上一张"
                    style={({ pressed }) => [
                      styles.navBtn,
                      currentIndex <= 0 && styles.disabled,
                      pressed && styles.pressed,
                    ]}
                  >
                    <Ionicons name="chevron-back" size={16} color={AppTheme.textPrimary} />
                    <Text style={styles.navBtnText}>上一张</Text>
                  </Pressable>

                  {onUndo && undoCount > 0 ? (
                    <Pressable
                      onPress={onUndo}
                      hitSlop={6}
                      accessibilityRole="button"
                      accessibilityLabel="撤销上一步改标"
                      style={({ pressed }) => [styles.undoBtn, pressed && styles.pressed]}
                    >
                      <Ionicons name="arrow-undo" size={14} color={AppTheme.accentWarm} />
                      <Text style={styles.undoBtnText}>撤销</Text>
                    </Pressable>
                  ) : onJumpToDeck ? (
                    <Pressable
                      onPress={() => {
                        onJumpToDeck(effectiveEntry.assetId);
                        onClose(effectiveEntry.assetId);
                      }}
                      hitSlop={6}
                      accessibilityRole="button"
                      accessibilityLabel="在主审片台中定位此张"
                      style={({ pressed }) => [styles.jumpBtn, pressed && styles.pressed]}
                    >
                      <Ionicons name="locate-outline" size={14} color={AppTheme.accent} />
                      <Text style={styles.jumpBtnText}>去主舞台</Text>
                    </Pressable>
                  ) : (
                    <View style={styles.flexSpacer} />
                  )}

                  <Pressable
                    onPress={() => stepTo(1)}
                    disabled={currentIndex >= sessionEntries.length - 1}
                    hitSlop={6}
                    accessibilityRole="button"
                    accessibilityLabel="下一张"
                    style={({ pressed }) => [
                      styles.navBtn,
                      currentIndex >= sessionEntries.length - 1 && styles.disabled,
                      pressed && styles.pressed,
                    ]}
                  >
                    <Text style={styles.navBtnText}>下一张</Text>
                    <Ionicons name="chevron-forward" size={16} color={AppTheme.textPrimary} />
                  </Pressable>
                </View>
              </LiquidGlassSurface>
            </View>
          )}
        </Animated.View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: DesignTokens.surface.darkroom,
  },
  stageFill: {
    justifyContent: 'center',
    alignItems: 'center',
    overflow: 'hidden',
  },
  imageWrap: {
    width: '100%',
    height: '100%',
  },
  image: {
    width: '100%',
    height: '100%',
  },
  topBarRow: {
    position: 'absolute',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  topLeftCapsule: {
    flexShrink: 1,
    maxWidth: '54%',
    height: 40,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingLeft: 4,
    paddingRight: 12,
  },
  topCloseBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  topTitle: {
    flexShrink: 1,
    color: AppTheme.textPrimary,
    fontSize: 13,
    fontWeight: '700',
  },
  topRightGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  topCounterCapsule: {
    height: 36,
    paddingHorizontal: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  topCounterText: {
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  topModeCapsule: {
    height: 36,
    justifyContent: 'center',
  },
  topModeCapsuleActive: {
    backgroundColor: AppTheme.accentWarm,
    borderColor: AppTheme.accentWarm,
  },
  topModeBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    height: 36,
    paddingHorizontal: 10,
  },
  modePillText: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontWeight: '700',
  },
  rightRailAnchor: {
    position: 'absolute',
    justifyContent: 'center',
    alignItems: 'center',
  },
  rightRailSurface: {
    width: RIGHT_RAIL_WIDTH,
    paddingVertical: 6,
    paddingHorizontal: 5,
    alignItems: 'center',
    gap: 4,
  },
  railNavBtn: {
    width: 44,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  railDivider: {
    width: 24,
    height: StyleSheet.hairlineWidth,
    backgroundColor: 'rgba(255, 255, 255, 0.16)',
    marginVertical: 2,
  },
  railRetagBtn: {
    width: 44,
    height: 40,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.12)',
    backgroundColor: 'rgba(255, 255, 255, 0.06)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  railRetagText: {
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  leftBottomMetaAnchor: {
    position: 'absolute',
    alignItems: 'flex-start',
  },
  leftMetaCapsule: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingLeft: 10,
    paddingRight: 6,
    paddingVertical: 6,
  },
  leftMetaText: {
    flexShrink: 1,
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontVariant: ['tabular-nums'],
  },
  compactAuxBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: DesignTokens.radius.pill,
    backgroundColor: 'rgba(255, 255, 255, 0.08)',
  },
  compactUndoText: {
    color: AppTheme.accentWarm,
    fontSize: 11,
    fontWeight: '700',
  },
  compactJumpText: {
    color: AppTheme.accent,
    fontSize: 11,
    fontWeight: '700',
  },
  bottomIslandAnchor: {
    position: 'absolute',
    left: 0,
    right: 0,
    alignItems: 'center',
  },
  bottomIslandSurface: {
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 8,
  },
  videoTag: {
    position: 'absolute',
    alignSelf: 'center',
  },
  toastWrap: {
    position: 'absolute',
    alignSelf: 'center',
  },
  toastPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  toastText: {
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '700',
  },
  metaLineRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  metaLineText: {
    flex: 1,
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontVariant: ['tabular-nums'],
  },
  miniIconBtn: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255, 255, 255, 0.08)',
  },
  retagBar: {
    flexDirection: 'row',
    gap: 6,
  },
  retagBtn: {
    flex: 1,
    minHeight: 40,
    borderRadius: DesignTokens.radius.lg,
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.14)',
    backgroundColor: 'rgba(255, 255, 255, 0.06)',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    paddingHorizontal: 4,
  },
  retagBtnText: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontWeight: '700',
  },
  bottomActions: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  navBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 3,
    minHeight: 36,
    paddingHorizontal: 12,
    borderRadius: DesignTokens.radius.md,
    backgroundColor: 'rgba(255, 255, 255, 0.08)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.14)',
  },
  navBtnText: {
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '700',
  },
  undoBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    minHeight: 36,
    paddingHorizontal: 13,
    borderRadius: DesignTokens.radius.pill,
    borderWidth: 1,
    borderColor: 'rgba(255, 179, 71, 0.45)',
    backgroundColor: 'rgba(255, 179, 71, 0.16)',
  },
  undoBtnText: {
    color: AppTheme.accentWarm,
    fontSize: 12,
    fontWeight: '700',
  },
  jumpBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    minHeight: 36,
    paddingHorizontal: 13,
    borderRadius: DesignTokens.radius.pill,
    borderWidth: 1,
    borderColor: 'rgba(77, 163, 255, 0.42)',
    backgroundColor: 'rgba(77, 163, 255, 0.14)',
  },
  jumpBtnText: {
    color: AppTheme.accent,
    fontSize: 12,
    fontWeight: '700',
  },
  flexSpacer: {
    flex: 1,
  },
  pressed: {
    opacity: DesignTokens.interactive.pressedOpacity,
  },
  pressedScale: {
    opacity: DesignTokens.interactive.pressedOpacity,
    transform: [{ scale: 0.96 }],
  },
  disabled: {
    opacity: 0.35,
  },
});
