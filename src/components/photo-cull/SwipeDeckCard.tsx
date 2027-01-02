/**
 * Phoom 风格滑卡组件（基于 Reanimated 4 + Gesture Handler）：
 * - 四向快筛（默认）：左滑待删 / 右滑保留 / 上滑精选 / 下滑跳过（已标照片保持已标，未标照片暂跳过稍后回看）
 * - Phoom 原生模式（phoom_up）：上滑删除（顶部浮动黑底琥珀金胶囊）/ 左右浏览切卡 / 下滑跳过
 * - 缩放态：保留双指自由捏合 (1x–5x)、触点坐标双击放大/复位、放大后单指边界内平移与一键重置
 * - 对焦点锁定：顶栏锁定放大倍率后切卡自动居中到 AF 对焦点，且 AF 框精准贴合 fitted image rect
 */
import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import React, { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { Platform, StyleSheet, useWindowDimensions, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  Extrapolation,
  interpolate,
  runOnJS,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';

import type { AssetReviewBadge } from '@/lib/photo-cull/cullEngine';
import type {
  CullAsset,
  CullDecision,
  CullGestureMode,
  DetectedFace,
  SynologyPhotosSpace,
  ZoomLockMode,
} from '@/lib/photo-cull/types';
import {
  CARD_PAN_MIN_DISTANCE_PT,
  clampZoomPan,
  MIN_ZOOM,
  type ManualZoomAnchor,
} from '@/lib/photo-cull/zoomMath';
import { useResponsiveLayout } from '@/lib/responsive/useResponsiveLayout';
import { resolveImageViewCachePolicy } from '@/lib/storage/storagePolicy';
import type { NasServerConfig } from '@/lib/synology/nasKeychain';

import {
  DeckVideoInlineControls,
  DeckVideoPlayer,
  type DeckVideoControlState,
  type DeckVideoPlayerHandle,
} from './DeckVideoPlayer';
import {
  DeckCardCoverPlaceholder,
  DeckCardExternalOverlays,
  DeckCardViewportOverlays,
  DeckCardVisualOverlays,
} from './deck-card/DeckCardVisualOverlays';
import {
  CARD_STAGE_SIDE_INSET,
  deckCardStyles as styles,
  DRAG_REBOUND_SPRING_CONFIG,
  FLING_VELOCITY,
  VERTICAL_THRESHOLD,
} from './deck-card/deckCardStyles';
import { useDeckCardCoverState } from './deck-card/useDeckCardCoverState';
import {
  useDeckCardViewportSync,
  type LockedViewportSnapshot,
  type ViewportSnapshot,
} from './deck-card/useDeckCardViewportSync';
import { useDeckCardZoomAndTapGestures } from './deck-card/useDeckCardZoomAndTapGestures';

export type { LockedViewportSnapshot, ViewportSnapshot };

const EMPTY_FACES: DetectedFace[] = [];

export interface SwipeDeckCardHandle {
  triggerSwipe: (decision: CullDecision) => void;
  setViewportTransform?: (
    scale: number,
    panX: number,
    panY: number,
    animated?: boolean,
  ) => void;
  resetZoom?: () => void;
  getViewportSnapshot?: () => ViewportSnapshot;
}

export interface SwipeDeckCardProps {
  asset: CullAsset;
  isTop: boolean;
  deckRole?: 'prev' | 'current' | 'next';
  reviewBadge?: AssetReviewBadge | null;
  hasEffectiveMark?: boolean;
  rejectVisualMode?: 'border' | 'dim' | 'stamp';
  onUnmarkCurrent?: () => void;
  contentFit?: 'contain' | 'cover';
  stageSideInset?: number;
  stageBorderless?: boolean;
  showCardBadges?: boolean;
  topOverlayInset?: number;
  topOverlayLeftInset?: number;
  topOverlayRightInset?: number;
  bottomOverlayInset?: number;
  zoomLocked: boolean;
  zoomScale: number;
  zoomLockMode?: ZoomLockMode;
  detectedFaces?: DetectedFace[];
  faceInspectActive?: boolean;
  activeFaceIndex?: number;
  heldFaceAnchor?: { x: number; y: number; boxWidth?: number } | null;
  manualZoomAnchor?: ManualZoomAnchor | null;
  gestureMode?: CullGestureMode;
  canStepPrev?: boolean;
  canStepNext?: boolean;
  lockedViewportRef?: React.MutableRefObject<LockedViewportSnapshot | null>;
  dragX?: SharedValue<number>;
  dragY?: SharedValue<number>;
  zoomSV?: SharedValue<number>;
  panXSV?: SharedValue<number>;
  panYSV?: SharedValue<number>;
  edgeTapExclusions?: {
    topExclusionH?: number;
    bottomExclusionH?: number;
    leftExclusionW?: number;
    rightExclusionW?: number;
  };
  onCenterTap?: () => void;
  onSwipeDecision: (decision: CullDecision) => void;
  onStepRelative?: (delta: -1 | 1) => void;
  onEdgeTapFeedback?: (
    side: 'left' | 'right',
    kind: 'step' | 'boundary',
    intent?: 'photo' | 'face',
  ) => void;
  onEnterFaceInspect?: (zeroBasedIdx: number) => void;
  onStepFace?: (delta: -1 | 1, side: 'left' | 'right') => void;
  onSingleFaceUpperTap?: (delta: -1 | 1, side: 'left' | 'right') => void;
  onExitFaceInspect?: () => void;
  onManualZoomChange?: (anchor: { scale: number; focusX: number; focusY: number } | null) => void;
  onToggleManualZoomLock?: (
    currentScale: number,
    anchor: { scale: number; focusX: number; focusY: number },
  ) => void;
  nasCfg?: NasServerConfig;
  fotoSid?: string | null;
  nasSpace?: SynologyPhotosSpace;
  passphrase?: string;
  pinnedSha256?: string | null;
  onVideoFrameCached?: (assetId: string, fileUri: string, durationSec?: number) => void;
  onCoverFallbackExhausted?: (asset: CullAsset) => void;
}

export const SwipeDeckCard = React.forwardRef<SwipeDeckCardHandle, SwipeDeckCardProps>(
  (
    {
      asset,
      isTop,
      deckRole,
      reviewBadge = null,
      hasEffectiveMark,
      rejectVisualMode = 'dim',
      onUnmarkCurrent,
      contentFit = 'contain',
      stageSideInset = CARD_STAGE_SIDE_INSET,
      stageBorderless = false,
      showCardBadges = true,
      topOverlayInset = 0,
      topOverlayLeftInset = 0,
      topOverlayRightInset = 0,
      bottomOverlayInset = 0,
      zoomLocked,
      zoomScale,
      zoomLockMode = 'off',
      detectedFaces = EMPTY_FACES,
      faceInspectActive = false,
      activeFaceIndex = 0,
      heldFaceAnchor = null,
      manualZoomAnchor = null,
      gestureMode = 'four_way',
      canStepPrev = false,
      canStepNext = false,
      lockedViewportRef,
      dragX,
      dragY,
      zoomSV,
      panXSV,
      panYSV,
      edgeTapExclusions,
      onCenterTap,
      onSwipeDecision,
      onStepRelative,
      onEdgeTapFeedback,
      onEnterFaceInspect,
      onStepFace,
      onSingleFaceUpperTap,
      onExitFaceInspect,
      onManualZoomChange,
      onToggleManualZoomLock,
      nasCfg,
      fotoSid,
      nasSpace,
      passphrase,
      pinnedSha256,
      onVideoFrameCached,
      onCoverFallbackExhausted,
    },
    ref,
  ) => {
    const { height: screenHeight } = useWindowDimensions();
    const layout = useResponsiveLayout();
    const isBorderless = stageBorderless || stageSideInset === 0;
    const effectiveCardWidth = isBorderless ? layout.width : layout.photoStageMaxWidth;
    const horizontalThreshold = Math.min(168, Math.max(76, effectiveCardWidth * 0.24));
    const isPhoomUp = gestureMode === 'phoom_up';
    const isPrevRole = deckRole === 'prev';
    const effectiveFit: 'contain' | 'cover' = faceInspectActive
      ? 'contain'
      : (contentFit ?? 'contain');

    const translateX = useSharedValue(0);
    const translateY = useSharedValue(0);
    const exitScale = useSharedValue(1);
    const exitOpacity = useSharedValue(1);

    const scaleSV = useSharedValue(MIN_ZOOM);
    const panX = useSharedValue(0);
    const panY = useSharedValue(0);

    const stageW = useSharedValue(Math.max(1, effectiveCardWidth));
    const stageH = useSharedValue(Math.max(1, screenHeight * 0.6));
    const viewportW = useSharedValue(Math.max(1, effectiveCardWidth - stageSideInset * 2));
    const viewportH = useSharedValue(Math.max(1, screenHeight * 0.56));
    const imgW = useSharedValue(asset.width || 1200);
    const imgH = useSharedValue(asset.height || 1600);
    const fitModeSV = useSharedValue<'contain' | 'cover'>(effectiveFit);

    const isPinching = useSharedValue(false);
    const pinchStartScale = useSharedValue(MIN_ZOOM);
    const pinchStartPanX = useSharedValue(0);
    const pinchStartPanY = useSharedValue(0);
    const pinchFocalX0 = useSharedValue(0);
    const pinchFocalY0 = useSharedValue(0);
    const lastReportedZoomSV = useSharedValue(MIN_ZOOM);

    // 0 = idle, 1 = card-swipe, 2 = image-pan, 3 = cancelled-by-multitouch
    const panMode = useSharedValue<0 | 1 | 2 | 3>(0);
    const panStartX = useSharedValue(0);
    const panStartY = useSharedValue(0);
    const hadActiveDragOrPinchSV = useSharedValue(false);
    const canStepPrevSV = useSharedValue(canStepPrev);
    const canStepNextSV = useSharedValue(canStepNext);
    const facesSV = useSharedValue<DetectedFace[]>(detectedFaces);
    const faceInspectActiveSV = useSharedValue(faceInspectActive);
    const faceCountSV = useSharedValue(detectedFaces.length);
    const topExclSV = useSharedValue(edgeTapExclusions?.topExclusionH ?? 0);
    const bottomExclSV = useSharedValue(edgeTapExclusions?.bottomExclusionH ?? 0);
    const leftExclSV = useSharedValue(edgeTapExclusions?.leftExclusionW ?? 0);
    const rightExclSV = useSharedValue(edgeTapExclusions?.rightExclusionW ?? 0);
    const hasCenterTapSV = useSharedValue(Boolean(onCenterTap));
    const hasSingleFaceUpperConfirmSV = useSharedValue(Boolean(onSingleFaceUpperTap));

    useAnimatedReaction(
      () => scaleSV.value,
      (nextScale) => {
        if (isTop && zoomSV) zoomSV.value = nextScale;
      },
      [isTop, zoomSV],
    );

    useAnimatedReaction(
      () => panX.value,
      (nextPanX) => {
        if (isTop && panXSV) panXSV.value = nextPanX;
      },
      [isTop, panXSV],
    );

    useAnimatedReaction(
      () => panY.value,
      (nextPanY) => {
        if (isTop && panYSV) panYSV.value = nextPanY;
      },
      [isTop, panYSV],
    );

    useEffect(() => {
      topExclSV.value = edgeTapExclusions?.topExclusionH ?? 0;
      bottomExclSV.value = edgeTapExclusions?.bottomExclusionH ?? 0;
      leftExclSV.value = edgeTapExclusions?.leftExclusionW ?? 0;
      rightExclSV.value = edgeTapExclusions?.rightExclusionW ?? 0;
    }, [
      bottomExclSV,
      edgeTapExclusions?.bottomExclusionH,
      edgeTapExclusions?.leftExclusionW,
      edgeTapExclusions?.rightExclusionW,
      edgeTapExclusions?.topExclusionH,
      leftExclSV,
      rightExclSV,
      topExclSV,
    ]);
    useEffect(() => {
      hasCenterTapSV.value = Boolean(onCenterTap);
    }, [hasCenterTapSV, onCenterTap]);
    useEffect(() => {
      hasSingleFaceUpperConfirmSV.value = Boolean(onSingleFaceUpperTap);
    }, [hasSingleFaceUpperConfirmSV, onSingleFaceUpperTap]);
    useEffect(() => {
      canStepPrevSV.value = canStepPrev;
      canStepNextSV.value = canStepNext;
    }, [canStepNext, canStepNextSV, canStepPrev, canStepPrevSV]);
    useEffect(() => {
      facesSV.value = detectedFaces;
      faceCountSV.value = detectedFaces.length;
    }, [detectedFaces, faceCountSV, facesSV]);
    useEffect(() => {
      faceInspectActiveSV.value = faceInspectActive;
    }, [faceInspectActive, faceInspectActiveSV]);
    useEffect(() => {
      fitModeSV.value = effectiveFit;
    }, [effectiveFit, fitModeSV]);

    const [viewportSize, setViewportSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
    const [isPlayingVideo, setIsPlayingVideo] = useState(false);
    const [videoControlState, setVideoControlState] = useState<DeckVideoControlState | null>(null);
    const videoPlayerRef = useRef<DeckVideoPlayerHandle | null>(null);
    const isPlayingVideoRef = useRef(false);
    isPlayingVideoRef.current = isPlayingVideo;
    const isFlyingOutRef = useRef(false);

    useEffect(() => {
      if (!isTop) {
        setIsPlayingVideo(false);
        setVideoControlState(null);
      }
    }, [isTop]);

    useEffect(() => {
      setIsPlayingVideo(false);
      setVideoControlState(null);
    }, [asset.id]);

    const {
      coverAllFailed,
      coverRetryNonce,
      extractingCover,
      activeCoverUri,
      showCoverPlaceholder,
      handleCoverImageError,
      handleRetryCover,
    } = useDeckCardCoverState({
      asset,
      isTop,
      nasCfg,
      fotoSid,
      nasSpace,
      passphrase,
      pinnedSha256,
      onVideoFrameCached,
      onCoverFallbackExhausted,
    });

    const {
      displayZoom,
      setDisplayZoom,
      loadedSize,
      setLoadedSize,
      emitManualZoomSnapshot,
      recordLockedViewport,
      resetZoom,
      setViewportTransform,
      getViewportSnapshot,
      handleToggleLockPress,
    } = useDeckCardViewportSync({
      asset,
      isTop,
      effectiveFit,
      zoomLocked,
      zoomScale,
      zoomLockMode,
      detectedFaces,
      faceInspectActive,
      activeFaceIndex,
      heldFaceAnchor,
      manualZoomAnchor,
      lockedViewportRef,
      dragX,
      dragY,
      translateX,
      translateY,
      exitScale,
      exitOpacity,
      scaleSV,
      panX,
      panY,
      viewportW,
      viewportH,
      imgW,
      imgH,
      isPinching,
      panMode,
      hadActiveDragOrPinchSV,
      lastReportedZoomSV,
      isFlyingOutRef,
      onExitFaceInspect,
      onManualZoomChange,
      onToggleManualZoomLock,
    });

    const onSwipeDecisionRef = useRef(onSwipeDecision);
    onSwipeDecisionRef.current = onSwipeDecision;
    const onStepRelativeRef = useRef(onStepRelative);
    onStepRelativeRef.current = onStepRelative;
    const onEdgeTapFeedbackRef = useRef(onEdgeTapFeedback);
    onEdgeTapFeedbackRef.current = onEdgeTapFeedback;
    const onEnterFaceInspectRef = useRef(onEnterFaceInspect);
    onEnterFaceInspectRef.current = onEnterFaceInspect;
    const onStepFaceRef = useRef(onStepFace);
    onStepFaceRef.current = onStepFace;
    const onSingleFaceUpperTapRef = useRef(onSingleFaceUpperTap);
    onSingleFaceUpperTapRef.current = onSingleFaceUpperTap;
    const lastSingleFaceEdgeTapRef = useRef<{
      side: 'left' | 'right';
      at: number;
      assetId: string;
    } | null>(null);
    const onExitFaceInspectRef = useRef(onExitFaceInspect);
    onExitFaceInspectRef.current = onExitFaceInspect;
    const onCenterTapRef = useRef(onCenterTap);
    onCenterTapRef.current = onCenterTap;

    const cancelFlyOut = useCallback(() => {
      isFlyingOutRef.current = false;
      exitScale.value = 1;
      exitOpacity.value = 1;
    }, [exitOpacity, exitScale]);

    const completeDecision = useCallback((decision: CullDecision) => {
      isFlyingOutRef.current = false;
      if (Platform.OS !== 'web') {
        void Haptics.impactAsync(
          decision === 'trash'
            ? Haptics.ImpactFeedbackStyle.Heavy
            : decision === 'favorite'
              ? Haptics.ImpactFeedbackStyle.Medium
              : Haptics.ImpactFeedbackStyle.Light,
        );
      }
      onSwipeDecisionRef.current(decision);
    }, []);

    const completeStep = useCallback(
      (delta: -1 | 1, edgeSide?: 'left' | 'right', intent?: 'photo' | 'face') => {
        if (Platform.OS !== 'web') {
          void Haptics.selectionAsync();
        }
        if (edgeSide) {
          onEdgeTapFeedbackRef.current?.(edgeSide, 'step', intent);
        }
        onStepRelativeRef.current?.(delta);
      },
      [],
    );

    const completeBoundaryTap = useCallback(
      (edgeSide: 'left' | 'right', intent?: 'photo' | 'face') => {
        if (Platform.OS !== 'web') {
          void Haptics.selectionAsync();
        }
        onEdgeTapFeedbackRef.current?.(edgeSide, 'boundary', intent);
      },
      [],
    );

    const notifyEnterFaceInspect = useCallback((zeroBasedIdx: number) => {
      if (Platform.OS !== 'web') {
        void Haptics.selectionAsync();
      }
      onEnterFaceInspectRef.current?.(zeroBasedIdx);
    }, []);

    const notifyStepFace = useCallback((delta: -1 | 1, side: 'left' | 'right') => {
      if (Platform.OS !== 'web') {
        void Haptics.selectionAsync();
      }
      onEdgeTapFeedbackRef.current?.(side, 'step', 'face');
      onStepFaceRef.current?.(delta, side);
    }, []);

    const notifySingleFaceUpperTap = useCallback(
      (delta: -1 | 1, side: 'left' | 'right') => {
        const now = Date.now();
        const prev = lastSingleFaceEdgeTapRef.current;
        if (
          prev &&
          prev.side === side &&
          prev.assetId === asset.id &&
          now - prev.at <= 1600
        ) {
          lastSingleFaceEdgeTapRef.current = null;
          const canMove = delta === -1 ? canStepPrevSV.value : canStepNextSV.value;
          if (canMove) {
            completeStep(delta, side, 'photo');
          } else {
            completeBoundaryTap(side, 'photo');
          }
          return;
        }
        lastSingleFaceEdgeTapRef.current = { side, at: now, assetId: asset.id };
        if (Platform.OS !== 'web') {
          void Haptics.selectionAsync();
        }
        onEdgeTapFeedbackRef.current?.(side, 'boundary', 'face');
        onSingleFaceUpperTapRef.current?.(delta, side);
      },
      [asset.id, canStepNextSV, canStepPrevSV, completeBoundaryTap, completeStep],
    );

    useEffect(() => {
      lastSingleFaceEdgeTapRef.current = null;
    }, [asset.id, faceInspectActive]);

    const notifyExitFaceInspect = useCallback(() => {
      onExitFaceInspectRef.current?.();
    }, []);

    const notifyCenterTap = useCallback(() => {
      if (isPlayingVideoRef.current) {
        videoPlayerRef.current?.togglePlayPause();
        return;
      }
      onCenterTapRef.current?.();
    }, []);

    const flyOut = useCallback(
      (decision: CullDecision) => {
        if (isFlyingOutRef.current) return;
        isFlyingOutRef.current = true;

        let targetX = 0;
        let targetY = 0;
        let targetScale = 1;
        let targetOpacity = 1;
        let duration = 220;

        if (isPhoomUp && decision === 'trash') {
          targetY = -screenHeight * 0.78;
          targetX = -18;
          targetScale = 0.92;
          targetOpacity = 0.35;
          duration = 210;
        } else if (decision === 'trash') {
          targetX = -effectiveCardWidth * 1.45;
          targetY = 48;
          targetScale = 0.92;
          targetOpacity = 0.35;
          duration = 210;
        } else if (decision === 'keep') {
          targetX = effectiveCardWidth * 1.45;
          targetY = -24;
          targetScale = 1;
          targetOpacity = 1;
        } else if (decision === 'favorite') {
          targetX = 0;
          targetY = -screenHeight * 0.72;
          targetScale = 1;
          targetOpacity = 1;
        } else {
          targetX = 0;
          targetY = screenHeight * 0.72;
          targetScale = 0.97;
          targetOpacity = 0.85;
        }

        if (isTop && dragX && dragY) {
          dragX.value = withTiming(targetX, { duration });
          dragY.value = withTiming(targetY, { duration });
        }
        exitScale.value = withTiming(targetScale, { duration });
        exitOpacity.value = withTiming(targetOpacity, { duration });
        translateX.value = withTiming(targetX, { duration });
        translateY.value = withTiming(targetY, { duration }, (finished) => {
          if (finished) runOnJS(completeDecision)(decision);
          else runOnJS(cancelFlyOut)();
        });
      },
      [
        cancelFlyOut,
        completeDecision,
        dragX,
        dragY,
        effectiveCardWidth,
        exitOpacity,
        exitScale,
        isPhoomUp,
        isTop,
        screenHeight,
        translateX,
        translateY,
      ],
    );

    useImperativeHandle(
      ref,
      () => ({
        triggerSwipe: flyOut,
        setViewportTransform,
        resetZoom,
        getViewportSnapshot,
      }),
      [flyOut, getViewportSnapshot, resetZoom, setViewportTransform],
    );

    const { pinchGesture, tapGestures } = useDeckCardZoomAndTapGestures({
      isTop,
      stageSideInset,
      zoomLocked,
      zoomScale,
      translateX,
      translateY,
      dragX,
      dragY,
      scaleSV,
      panX,
      panY,
      stageW,
      stageH,
      viewportW,
      viewportH,
      imgW,
      imgH,
      fitModeSV,
      isPinching,
      pinchStartScale,
      pinchStartPanX,
      pinchStartPanY,
      pinchFocalX0,
      pinchFocalY0,
      lastReportedZoomSV,
      panMode,
      hadActiveDragOrPinchSV,
      canStepPrevSV,
      canStepNextSV,
      facesSV,
      faceInspectActiveSV,
      faceCountSV,
      topExclSV,
      bottomExclSV,
      leftExclSV,
      rightExclSV,
      hasCenterTapSV,
      hasSingleFaceUpperConfirmSV,
      setDisplayZoom,
      emitManualZoomSnapshot,
      recordLockedViewport,
      notifyEnterFaceInspect,
      notifyExitFaceInspect,
      notifyStepFace,
      notifySingleFaceUpperTap,
      completeStep,
      completeBoundaryTap,
      notifyCenterTap,
    });

    const panGesture = useMemo(
      () =>
        Gesture.Pan()
          .enabled(isTop)
          .minDistance(CARD_PAN_MIN_DISTANCE_PT)
          .onStart((e) => {
            hadActiveDragOrPinchSV.value = true;
            if (isPinching.value || e.numberOfPointers > 1) {
              panMode.value = 3;
              return;
            }
            if (scaleSV.value > 1.02) {
              panMode.value = 2;
              panStartX.value = panX.value;
              panStartY.value = panY.value;
            } else {
              panMode.value = 1;
            }
          })
          .onUpdate((e) => {
            if (isPinching.value || e.numberOfPointers > 1) {
              if (panMode.value === 1) {
                translateX.value = withSpring(0, DRAG_REBOUND_SPRING_CONFIG);
                translateY.value = withSpring(0, DRAG_REBOUND_SPRING_CONFIG);
                if (dragX && dragY) {
                  dragX.value = withSpring(0, DRAG_REBOUND_SPRING_CONFIG);
                  dragY.value = withSpring(0, DRAG_REBOUND_SPRING_CONFIG);
                }
              }
              panMode.value = 3;
              return;
            }

            if (panMode.value === 2) {
              const clamped = clampZoomPan(
                panStartX.value + e.translationX,
                panStartY.value + e.translationY,
                scaleSV.value,
                viewportW.value,
                viewportH.value,
                imgW.value,
                imgH.value,
                fitModeSV.value,
              );
              panX.value = clamped.panX;
              panY.value = clamped.panY;
              return;
            }

            if (panMode.value === 1) {
              translateX.value = e.translationX;
              translateY.value = e.translationY;
              if (dragX && dragY) {
                dragX.value = e.translationX;
                dragY.value = e.translationY;
              }
            }
          })
          .onEnd((e) => {
            if (panMode.value === 2 && scaleSV.value > 1.02) {
              runOnJS(recordLockedViewport)(scaleSV.value, panX.value, panY.value);
              runOnJS(emitManualZoomSnapshot)(scaleSV.value, panX.value, panY.value);
            }
            if (panMode.value !== 1 || isPinching.value || scaleSV.value > 1.02) {
              if (translateX.value !== 0 || translateY.value !== 0) {
                translateX.value = withSpring(0, DRAG_REBOUND_SPRING_CONFIG);
                translateY.value = withSpring(0, DRAG_REBOUND_SPRING_CONFIG);
                if (dragX && dragY) {
                  dragX.value = withSpring(0, DRAG_REBOUND_SPRING_CONFIG);
                  dragY.value = withSpring(0, DRAG_REBOUND_SPRING_CONFIG);
                }
              }
              return;
            }

            const absX = Math.abs(e.translationX);
            const absY = Math.abs(e.translationY);

            if (
              absX >= absY &&
              (absX > horizontalThreshold || Math.abs(e.velocityX) > FLING_VELOCITY)
            ) {
              if (isPhoomUp) {
                const delta: -1 | 1 = e.translationX < 0 ? 1 : -1;
                translateX.value = withSpring(0, DRAG_REBOUND_SPRING_CONFIG);
                translateY.value = withSpring(0, DRAG_REBOUND_SPRING_CONFIG);
                if (dragX && dragY) {
                  dragX.value = withSpring(0, DRAG_REBOUND_SPRING_CONFIG);
                  dragY.value = withSpring(0, DRAG_REBOUND_SPRING_CONFIG);
                }
                runOnJS(completeStep)(delta);
                return;
              }

              const decision: CullDecision = e.translationX > 0 ? 'keep' : 'trash';
              const isTrash = decision === 'trash';
              const outX = isTrash ? -effectiveCardWidth * 1.45 : effectiveCardWidth * 1.45;
              const outY = isTrash ? 48 : -24;
              const exitDuration = isTrash ? 210 : 200;
              if (dragX) dragX.value = withTiming(outX, { duration: exitDuration });
              if (dragY) dragY.value = withTiming(outY, { duration: exitDuration });
              exitScale.value = withTiming(isTrash ? 0.92 : 1, { duration: exitDuration });
              exitOpacity.value = withTiming(isTrash ? 0.35 : 1, { duration: exitDuration });
              translateY.value = withTiming(outY, { duration: exitDuration });
              translateX.value = withTiming(outX, { duration: exitDuration }, (ok) => {
                if (ok) runOnJS(completeDecision)(decision);
                else runOnJS(cancelFlyOut)();
              });
              return;
            }

            if (
              absY > absX &&
              (absY > VERTICAL_THRESHOLD || Math.abs(e.velocityY) > FLING_VELOCITY)
            ) {
              const decision: CullDecision =
                e.translationY < 0 ? (isPhoomUp ? 'trash' : 'favorite') : 'skip';
              const isTrash = decision === 'trash';
              const isSkip = decision === 'skip';
              const outY = e.translationY < 0 ? -screenHeight * 0.78 : screenHeight * 0.72;
              const exitDuration = isTrash ? 210 : 200;
              if (dragY) dragY.value = withTiming(outY, { duration: exitDuration });
              exitScale.value = withTiming(isTrash ? 0.92 : isSkip ? 0.97 : 1, {
                duration: exitDuration,
              });
              exitOpacity.value = withTiming(isTrash ? 0.35 : isSkip ? 0.85 : 1, {
                duration: exitDuration,
              });
              translateY.value = withTiming(outY, { duration: exitDuration }, (ok) => {
                if (ok) runOnJS(completeDecision)(decision);
                else runOnJS(cancelFlyOut)();
              });
              return;
            }

            translateX.value = withSpring(0, DRAG_REBOUND_SPRING_CONFIG);
            translateY.value = withSpring(0, DRAG_REBOUND_SPRING_CONFIG);
            if (dragX && dragY) {
              dragX.value = withSpring(0, DRAG_REBOUND_SPRING_CONFIG);
              dragY.value = withSpring(0, DRAG_REBOUND_SPRING_CONFIG);
            }
          })
          .onFinalize(() => {
            panMode.value = 0;
          }),
      [
        cancelFlyOut,
        completeDecision,
        completeStep,
        dragX,
        dragY,
        effectiveCardWidth,
        emitManualZoomSnapshot,
        exitOpacity,
        exitScale,
        fitModeSV,
        hadActiveDragOrPinchSV,
        horizontalThreshold,
        imgH,
        imgW,
        isPhoomUp,
        isPinching,
        isTop,
        panMode,
        panStartX,
        panStartY,
        panX,
        panY,
        recordLockedViewport,
        scaleSV,
        screenHeight,
        translateX,
        translateY,
        viewportH,
        viewportW,
      ],
    );

    const composedGesture = useMemo(
      () => Gesture.Simultaneous(pinchGesture, panGesture, tapGestures),
      [panGesture, pinchGesture, tapGestures],
    );

    const cardAnimStyle = useAnimatedStyle(() => {
      if (isPrevRole) {
        return { opacity: 0 };
      }
      if (!isTop) {
        const dx = dragX ? Math.abs(dragX.value) : 0;
        const dy = dragY ? Math.abs(dragY.value) : 0;
        const progress = Math.min(
          1,
          Math.max(dx / Math.max(1, horizontalThreshold), dy / VERTICAL_THRESHOLD),
        );
        return {
          opacity: interpolate(progress, [0, 1], [0.58, 1], Extrapolation.CLAMP),
          transform: [
            { scale: interpolate(progress, [0, 1], [0.94, 1], Extrapolation.CLAMP) },
            { translateY: interpolate(progress, [0, 1], [10, 0], Extrapolation.CLAMP) },
          ],
        };
      }

      const rotateDeg = isPhoomUp
        ? interpolate(
            translateY.value,
            [-screenHeight * 0.4, 0, screenHeight * 0.4],
            [-4, 0, 3],
            Extrapolation.CLAMP,
          )
        : interpolate(
            translateX.value,
            [-effectiveCardWidth, 0, effectiveCardWidth],
            [-13, 0, 13],
            Extrapolation.CLAMP,
          );

      return {
        opacity: exitOpacity.value,
        transform: [
          { translateX: translateX.value },
          { translateY: translateY.value },
          { rotate: `${rotateDeg}deg` },
          { scale: exitScale.value },
        ],
      };
    });

    const viewportAnimStyle = useAnimatedStyle(() => ({
      transform: [
        { translateX: panX.value },
        { translateY: panY.value },
        { scale: scaleSV.value },
      ],
    }));

    return (
      <>
        <GestureDetector gesture={composedGesture}>
          <Animated.View
            pointerEvents={isTop ? 'auto' : 'none'}
            onLayout={(e) => {
              const { width, height } = e.nativeEvent.layout;
              if (width > 0) stageW.value = width;
              if (height > 0) stageH.value = height;
            }}
            style={[
              styles.cardStageWrap,
              { paddingHorizontal: stageSideInset },
              cardAnimStyle,
            ]}
          >
            <View
              onLayout={(e) => {
                const { width, height } = e.nativeEvent.layout;
                if (width > 0 && height > 0) {
                  viewportW.value = width;
                  viewportH.value = height;
                  if (scaleSV.value > 1.02) {
                    const clamped = clampZoomPan(
                      panX.value,
                      panY.value,
                      scaleSV.value,
                      width,
                      height,
                      imgW.value,
                      imgH.value,
                      fitModeSV.value,
                    );
                    panX.value = clamped.panX;
                    panY.value = clamped.panY;
                  }
                  setViewportSize((prev) =>
                    Math.abs(prev.w - width) > 0.5 || Math.abs(prev.h - height) > 0.5
                      ? { w: width, h: height }
                      : prev,
                  );
                }
              }}
              style={[styles.card, isBorderless && styles.cardBorderless]}
            >
              <Animated.View style={[styles.viewport, viewportAnimStyle]}>
                {showCoverPlaceholder ? (
                  <DeckCardCoverPlaceholder asset={asset} extractingCover={extractingCover} />
                ) : (
                  <Image
                    key={`${asset.id}:${coverRetryNonce}:${activeCoverUri}`}
                    source={{ uri: activeCoverUri }}
                    style={styles.image}
                    contentFit={effectiveFit}
                    cachePolicy={resolveImageViewCachePolicy(activeCoverUri)}
                    transition={110}
                    onError={(e) => handleCoverImageError(e?.error)}
                    onLoad={(e) => {
                      const w = e.source?.width ?? 0;
                      const h = e.source?.height ?? 0;
                      if (w > 0 && h > 0) {
                        imgW.value = w;
                        imgH.value = h;
                        setLoadedSize({ w, h });
                        if (scaleSV.value > 1.02) {
                          const clamped = clampZoomPan(
                            panX.value,
                            panY.value,
                            scaleSV.value,
                            viewportW.value,
                            viewportH.value,
                            w,
                            h,
                            fitModeSV.value,
                          );
                          panX.value = clamped.panX;
                          panY.value = clamped.panY;
                        }
                      }
                    }}
                  />
                )}
                {isTop && asset.mediaType === 'video' && isPlayingVideo ? (
                  <View style={StyleSheet.absoluteFill} pointerEvents="none">
                    <DeckVideoPlayer
                      ref={videoPlayerRef}
                      asset={asset}
                      active={isTop && isPlayingVideo}
                      nasCfg={nasCfg}
                      fotoSid={fotoSid}
                      nasSpace={nasSpace}
                      passphrase={passphrase}
                      pinnedSha256={pinnedSha256}
                      autoPlay
                      extractMissingCover={coverAllFailed}
                      nativeControls={false}
                      renderControls={false}
                      onControlStateChange={setVideoControlState}
                      onVideoFrameCached={onVideoFrameCached}
                      onClose={() => {
                        setIsPlayingVideo(false);
                        setVideoControlState(null);
                      }}
                    />
                  </View>
                ) : null}
                <DeckCardViewportOverlays
                  asset={asset}
                  isTop={isTop}
                  detectedFaces={detectedFaces}
                  effectiveFit={effectiveFit}
                  viewportSize={viewportSize}
                  loadedSize={loadedSize}
                />
              </Animated.View>

              <DeckCardVisualOverlays
                asset={asset}
                isTop={isTop}
                isBorderless={isBorderless}
                isPhoomUp={isPhoomUp}
                isPlayingVideo={isPlayingVideo}
                horizontalThreshold={horizontalThreshold}
                translateX={translateX}
                translateY={translateY}
                reviewBadge={reviewBadge}
                hasEffectiveMark={hasEffectiveMark}
                rejectVisualMode={rejectVisualMode}
                showCardBadges={showCardBadges}
                topOverlayInset={topOverlayInset}
                topOverlayLeftInset={topOverlayLeftInset}
                topOverlayRightInset={topOverlayRightInset}
                bottomOverlayInset={bottomOverlayInset}
                zoomLocked={zoomLocked}
                zoomScale={zoomScale}
                zoomLockMode={zoomLockMode}
                displayZoom={displayZoom}
                faceInspectActive={faceInspectActive}
                hasToggleManualZoomLock={Boolean(onToggleManualZoomLock)}
                onToggleManualZoomLockPress={handleToggleLockPress}
                onResetZoom={resetZoom}
                onUnmarkCurrent={onUnmarkCurrent}
              />
            </View>
          </Animated.View>
        </GestureDetector>

        <DeckCardExternalOverlays
          asset={asset}
          isTop={isTop}
          stageSideInset={stageSideInset}
          showCoverPlaceholder={showCoverPlaceholder}
          extractingCover={extractingCover}
          isPlayingVideo={isPlayingVideo}
          onRetryCover={handleRetryCover}
          onStartPlayVideo={() => setIsPlayingVideo(true)}
        />

        {isTop && asset.mediaType === 'video' && isPlayingVideo ? (
          <DeckVideoInlineControls
            state={videoControlState}
            playerRef={videoPlayerRef}
            topInset={topOverlayInset + 10}
            leftInset={topOverlayLeftInset + 10}
            rightInset={topOverlayRightInset + 10}
            bottomInset={(edgeTapExclusions?.bottomExclusionH ?? 0) + 12}
          />
        ) : null}
      </>
    );
  },
);
