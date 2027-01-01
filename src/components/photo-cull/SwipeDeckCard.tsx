/**
 * Phoom 风格滑卡组件（基于 Reanimated 4 + Gesture Handler）：
 * - 四向快筛（默认）：左滑待删 / 右滑保留 / 上滑精选 / 下滑跳过
 * - Phoom 原生模式（phoom_up）：上滑删除（顶部浮动黑底琥珀金胶囊）/ 左右浏览切卡 / 下滑跳过
 * - 缩放态：保留双指自由捏合 (1x–5x)、触点坐标双击放大/复位、放大后单指边界内平移与一键重置
 * - 对焦点锁定：顶栏锁定放大倍率后切卡自动居中到 AF 对焦点，且 AF 框精准贴合 fitted image rect
 */
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import React, { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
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
import { AppTheme } from '@/constants/theme';
import { logNasImageLoadFail } from '@/lib/diagnostics/appLogger';
import { compactThumbReadyState } from '@/lib/photo-cull/nasThumbDiag';
import { useResponsiveLayout } from '@/lib/responsive/useResponsiveLayout';
import {
  formatCompactSize,
  formatDurationSec,
  type AssetReviewBadge,
} from '@/lib/photo-cull/cullEngine';
import type { SynologyPhotosSpace } from '@/lib/photo-cull/types';
import type { NasServerConfig } from '@/lib/synology/nasKeychain';
import {
  DeckVideoInlineControls,
  DeckVideoPlayer,
  extractNasVideoCoverFrame,
  type DeckVideoControlState,
  type DeckVideoPlayerHandle,
} from './DeckVideoPlayer';
import {
  computeFaceFocusTransform,
  findMagneticFaceAtTap,
} from '@/lib/photo-cull/faceZoomMath';
import type {
  CullAsset,
  CullDecision,
  CullGestureMode,
  DetectedFace,
  ZoomLockMode,
} from '@/lib/photo-cull/types';
import { resolveImageViewCachePolicy } from '@/lib/storage/storagePolicy';
import {
  CARD_PAN_MIN_DISTANCE_PT,
  clampValue,
  clampZoomPan,
  computeDoubleTapTransform,
  computeFittedImageSize,
  computeFocusPointTransform,
  computePinchTransform,
  DEFAULT_DOUBLE_TAP_ZOOM,
  DOUBLE_TAP_MAX_DELAY_MS,
  EDGE_TAP_ZONE_RATIO,
  evaluateEdgeTapNavigation,
  extractNormalizedZoomAnchor,
  MAX_ZOOM,
  MIN_ZOOM,
  resolveManualAnchorTransform,
  shouldFailDoubleTapOnTouchDown,
  SINGLE_EDGE_TAP_MAX_DISTANCE_PT,
  SINGLE_EDGE_TAP_MAX_DURATION_MS,
  type ManualZoomAnchor,
} from '@/lib/photo-cull/zoomMath';

const FLING_VELOCITY = 740;
const VERTICAL_THRESHOLD = 88;
const CARD_STAGE_SIDE_INSET = 10;
const STAMP_REVEAL_START_PX = 12;
// Crisp rebound spring (mass=1, damping=38, stiffness=520 => zeta~0.83, ~210ms settle vs ~444ms before)
const DRAG_REBOUND_SPRING_CONFIG = {
  damping: 38,
  stiffness: 520,
  mass: 1,
} as const;
const EMPTY_FACES: DetectedFace[] = [];

function isInExclusion(
  x: number,
  y: number,
  w: number,
  h: number,
  top: number,
  bottom: number,
  left: number,
  right: number,
): boolean {
  'worklet';
  if (top > 0 && y < top) return true;
  if (bottom > 0 && h > 0 && y > h - bottom) return true;
  if (left > 0 && x < left) return true;
  if (right > 0 && w > 0 && x > w - right) return true;
  return false;
}

export interface ViewportSnapshot {
  scale: number;
  panX: number;
  panY: number;
  viewportW: number;
  viewportH: number;
  imageW: number;
  imageH: number;
}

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

export interface LockedViewportSnapshot {
  scale: number;
  panX: number;
  panY: number;
  hasCustomPan: boolean;
}

interface Props {
  asset: CullAsset;
  isTop: boolean;
  deckRole?: 'prev' | 'current' | 'next';
  reviewBadge?: AssetReviewBadge | null;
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
  onEdgeTapFeedback?: (side: 'left' | 'right', kind: 'step' | 'boundary', intent?: 'photo' | 'face') => void;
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

export const SwipeDeckCard = React.forwardRef<SwipeDeckCardHandle, Props>(
  (
    {
      asset,
      isTop,
      deckRole,
      reviewBadge = null,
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
    const faceHintOpacity = useSharedValue(0);
    const topExclSV = useSharedValue(edgeTapExclusions?.topExclusionH ?? 0);
    const bottomExclSV = useSharedValue(edgeTapExclusions?.bottomExclusionH ?? 0);
    const leftExclSV = useSharedValue(edgeTapExclusions?.leftExclusionW ?? 0);
    const rightExclSV = useSharedValue(edgeTapExclusions?.rightExclusionW ?? 0);
    const hasCenterTapSV = useSharedValue(Boolean(onCenterTap));
    const hasSingleFaceUpperConfirmSV = useSharedValue(Boolean(onSingleFaceUpperTap));

    useAnimatedReaction(
      () => scaleSV.value,
      (nextScale) => {
        if (isTop && zoomSV) {
          zoomSV.value = nextScale;
        }
      },
      [isTop, zoomSV],
    );

    useAnimatedReaction(
      () => panX.value,
      (nextPanX) => {
        if (isTop && panXSV) {
          panXSV.value = nextPanX;
        }
      },
      [isTop, panXSV],
    );

    useAnimatedReaction(
      () => panY.value,
      (nextPanY) => {
        if (isTop && panYSV) {
          panYSV.value = nextPanY;
        }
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

    const [displayZoom, setDisplayZoom] = useState(MIN_ZOOM);
    const [viewportSize, setViewportSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
    const [loadedSize, setLoadedSize] = useState<{ w: number; h: number }>({
      w: asset.width || 0,
      h: asset.height || 0,
    });
    const [coverIdx, setCoverIdx] = useState(0);
    const [coverAllFailed, setCoverAllFailed] = useState(false);
    const [coverRetryNonce, setCoverRetryNonce] = useState(0);
    const [extractingCover, setExtractingCover] = useState(false);
    const [isPlayingVideo, setIsPlayingVideo] = useState(false);
    const [peekingOriginal, setPeekingOriginal] = useState(false);
    const [videoControlState, setVideoControlState] = useState<DeckVideoControlState | null>(null);
    const videoPlayerRef = useRef<DeckVideoPlayerHandle | null>(null);
    const isPlayingVideoRef = useRef(false);
    isPlayingVideoRef.current = isPlayingVideo;

    const coverCandidates = useMemo(() => {
      const raw = [
        asset.uri,
        asset.previewUri,
        ...(asset.previewFallbackUris ?? []),
        asset.thumbUri,
        ...(asset.thumbFallbackUris ?? []),
      ];
      const seen = new Set<string>();
      const out: string[] = [];
      for (const item of raw) {
        const trimmed = typeof item === 'string' ? item.trim() : '';
        if (!trimmed || seen.has(trimmed)) continue;
        seen.add(trimmed);
        out.push(trimmed);
      }
      return out;
    }, [
      asset.id,
      asset.uri,
      asset.previewUri,
      asset.thumbUri,
      asset.previewFallbackUris,
      asset.thumbFallbackUris,
    ]);

    const activeCoverUri =
      coverCandidates[Math.min(coverIdx, Math.max(0, coverCandidates.length - 1))];
    const showCoverPlaceholder = coverAllFailed || !activeCoverUri;

    useEffect(() => {
      setCoverIdx(0);
      setCoverAllFailed(false);
      setExtractingCover(false);
    }, [asset.id, asset.uri, asset.previewUri]);

    const isRejectedCard = reviewBadge?.tone === 'danger';
    const showRejectedBorder = Boolean(isRejectedCard && !isPlayingVideo);
    const showRejectedVisuals = Boolean(showRejectedBorder && !peekingOriginal);
    const showDimEffects =
      showRejectedVisuals && (rejectVisualMode === 'dim' || rejectVisualMode === 'stamp');
    const showStampEffect = showRejectedVisuals && rejectVisualMode === 'stamp';
    const canPeekOriginal =
      Boolean(isTop && showRejectedBorder) &&
      (rejectVisualMode === 'dim' || rejectVisualMode === 'stamp');

    useEffect(() => {
      setPeekingOriginal(false);
    }, [asset.id, isRejectedCard, isTop, isPlayingVideo]);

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

    const extractedCoverAssetRef = useRef<string | null>(null);
    useEffect(() => {
      if (
        !isTop ||
        asset.mediaType !== 'video' ||
        asset.source !== 'synology' ||
        !coverAllFailed ||
        !nasCfg ||
        !fotoSid ||
        !onVideoFrameCached ||
        extractedCoverAssetRef.current === asset.id
      ) {
        return;
      }
      extractedCoverAssetRef.current = asset.id;
      let cancelled = false;
      setExtractingCover(true);
      void extractNasVideoCoverFrame({
        asset,
        nasCfg,
        fotoSid,
        nasSpace,
        passphrase,
        pinnedSha256,
        isCancelled: () => cancelled,
      }).then((res) => {
        if (cancelled) return;
        setExtractingCover(false);
        if (res?.fileUri) {
          onVideoFrameCached(asset.id, res.fileUri, res.durationSec);
        }
      });
      return () => {
        cancelled = true;
      };
    }, [
      asset,
      coverAllFailed,
      fotoSid,
      isTop,
      nasCfg,
      nasSpace,
      onVideoFrameCached,
      passphrase,
      pinnedSha256,
    ]);
    const prevAssetIdRef = useRef<string | null>(null);
    const prevIsTopRef = useRef<boolean>(isTop);
    const flashedHintAssetRef = useRef<string | null>(null);
    const isFlyingOutRef = useRef(false);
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
    const onManualZoomChangeRef = useRef(onManualZoomChange);
    onManualZoomChangeRef.current = onManualZoomChange;
    const onToggleManualZoomLockRef = useRef(onToggleManualZoomLock);
    onToggleManualZoomLockRef.current = onToggleManualZoomLock;
    const faceInspectActiveRef = useRef(faceInspectActive);
    faceInspectActiveRef.current = faceInspectActive;
    const effectiveFitRef = useRef<'contain' | 'cover'>(effectiveFit);
    effectiveFitRef.current = effectiveFit;

    const emitManualZoomSnapshot = useCallback(
      (scale: number, nextPanX: number, nextPanY: number) => {
        if (faceInspectActiveRef.current) return;
        if (scale <= 1.05) {
          onManualZoomChangeRef.current?.(null);
          return;
        }
        const anchor = extractNormalizedZoomAnchor({
          scale,
          panX: nextPanX,
          panY: nextPanY,
          viewportW: viewportW.value,
          viewportH: viewportH.value,
          imageW: imgW.value,
          imageH: imgH.value,
          fitMode: effectiveFitRef.current,
        });
        onManualZoomChangeRef.current?.(anchor);
      },
      [imgH, imgW, viewportH, viewportW],
    );

    const recordLockedViewport = useCallback(
      (scale: number, nextPanX: number, nextPanY: number) => {
        if (!zoomLocked || !lockedViewportRef) return;
        lockedViewportRef.current = {
          scale,
          panX: nextPanX,
          panY: nextPanY,
          hasCustomPan: true,
        };
      },
      [lockedViewportRef, zoomLocked],
    );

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

    // 顶卡首次检出人脸时在对应位置闪现 ~400ms 极细四角微标后自动淡出，绝不常驻遮挡五官
    useEffect(() => {
      if (!isTop || detectedFaces.length === 0) {
        faceHintOpacity.value = 0;
        return;
      }
      if (flashedHintAssetRef.current === asset.id) return;
      flashedHintAssetRef.current = asset.id;
      faceHintOpacity.value = 0.9;
      faceHintOpacity.value = withTiming(0, { duration: 420 });
    }, [asset.id, detectedFaces.length, faceHintOpacity, isTop]);

    const prevFaceInspectRef = useRef<boolean>(false);
    const prevFaceIndexRef = useRef<number>(activeFaceIndex);
    const prevEffectiveFitRef = useRef<'contain' | 'cover'>(effectiveFit);
    const wasHoldingFaceAnchorRef = useRef<boolean>(false);

    useEffect(() => {
      const assetChanged = prevAssetIdRef.current !== asset.id;
      const becameTop = isTop && !prevIsTopRef.current;
      const inspectToggledOff = prevFaceInspectRef.current && !faceInspectActive;
      const fitChanged = prevEffectiveFitRef.current !== effectiveFit;
      prevAssetIdRef.current = asset.id;
      prevIsTopRef.current = isTop;
      prevFaceInspectRef.current = faceInspectActive;
      prevFaceIndexRef.current = activeFaceIndex;
      prevEffectiveFitRef.current = effectiveFit;

      if (assetChanged || becameTop) {
        wasHoldingFaceAnchorRef.current = false;
        isFlyingOutRef.current = false;
        translateX.value = 0;
        translateY.value = 0;
        exitScale.value = 1;
        exitOpacity.value = 1;
        if (isTop && dragX && dragY) {
          dragX.value = 0;
          dragY.value = 0;
        }
        panMode.value = 0;
        isPinching.value = false;
        hadActiveDragOrPinchSV.value = false;
        imgW.value = asset.width || 1200;
        imgH.value = asset.height || 1600;
        setLoadedSize({ w: asset.width || 0, h: asset.height || 0 });
      }

      if (!isTop) {
        wasHoldingFaceAnchorRef.current = false;
        scaleSV.value = MIN_ZOOM;
        panX.value = 0;
        panY.value = 0;
        lastReportedZoomSV.value = MIN_ZOOM;
        setDisplayZoom(MIN_ZOOM);
        return;
      }

      const activeFace =
        faceInspectActive && detectedFaces.length > 0
          ? detectedFaces[((activeFaceIndex % detectedFaces.length) + detectedFaces.length) % detectedFaces.length]
          : null;

      if (activeFace) {
        const microPanFromAnchor =
          wasHoldingFaceAnchorRef.current && !assetChanged && !becameTop;
        wasHoldingFaceAnchorRef.current = false;
        const target = computeFaceFocusTransform({
          face: activeFace,
          viewportW: viewportW.value,
          viewportH: viewportH.value,
          imageW: asset.width || imgW.value,
          imageH: asset.height || imgH.value,
          fitMode: effectiveFit,
        });
        if (assetChanged || becameTop) {
          scaleSV.value = target.scale;
          panX.value = target.panX;
          panY.value = target.panY;
        } else {
          const duration = microPanFromAnchor ? 140 : 190;
          scaleSV.value = withTiming(target.scale, { duration });
          panX.value = withTiming(target.panX, { duration });
          panY.value = withTiming(target.panY, { duration });
        }
        lastReportedZoomSV.value = target.scale;
        setDisplayZoom(Number(target.scale.toFixed(2)));
        return;
      }

      if (faceInspectActive && heldFaceAnchor) {
        wasHoldingFaceAnchorRef.current = true;
        const boxW = Math.min(0.45, Math.max(0.06, heldFaceAnchor.boxWidth ?? 0.14));
        const syntheticTarget = {
          center: { x: heldFaceAnchor.x, y: heldFaceAnchor.y },
          eyeCenter: { x: heldFaceAnchor.x, y: heldFaceAnchor.y },
          box: {
            x: Math.max(0, Math.min(1 - boxW, heldFaceAnchor.x - boxW / 2)),
            y: Math.max(0, Math.min(1 - boxW, heldFaceAnchor.y - boxW / 2)),
            width: boxW,
            height: boxW,
          },
        };
        const target = computeFaceFocusTransform({
          face: syntheticTarget,
          viewportW: viewportW.value,
          viewportH: viewportH.value,
          imageW: asset.width || imgW.value,
          imageH: asset.height || imgH.value,
          fitMode: effectiveFit,
        });
        if (assetChanged || becameTop) {
          scaleSV.value = target.scale;
          panX.value = target.panX;
          panY.value = target.panY;
        } else {
          scaleSV.value = withTiming(target.scale, { duration: 140 });
          panX.value = withTiming(target.panX, { duration: 140 });
          panY.value = withTiming(target.panY, { duration: 140 });
        }
        lastReportedZoomSV.value = target.scale;
        setDisplayZoom(Number(target.scale.toFixed(2)));
        return;
      }

      if (fitChanged && !assetChanged && !becameTop && !faceInspectActive && !inspectToggledOff) {
        wasHoldingFaceAnchorRef.current = false;
        if (lockedViewportRef) {
          lockedViewportRef.current = null;
        }
        if (zoomLocked && zoomLockMode !== 'face_track') {
          const primaryFace = detectedFaces[0];
          const fallbackFocusX =
            asset.focusPoint?.x ?? primaryFace?.eyeCenter?.x ?? primaryFace?.center.x;
          const fallbackFocusY =
            asset.focusPoint?.y ?? primaryFace?.eyeCenter?.y ?? primaryFace?.center.y;
          const target = computeFocusPointTransform({
            targetZoomScale: zoomScale,
            focusX: fallbackFocusX,
            focusY: fallbackFocusY,
            viewportW: viewportW.value,
            viewportH: viewportH.value,
            imageW: asset.width || imgW.value,
            imageH: asset.height || imgH.value,
            fitMode: effectiveFit,
          });
          scaleSV.value = withTiming(target.scale, { duration: 180 });
          panX.value = withTiming(target.panX, { duration: 180 });
          panY.value = withTiming(target.panY, { duration: 180 });
          lastReportedZoomSV.value = target.scale;
          setDisplayZoom(target.scale);
          return;
        }
        scaleSV.value = withTiming(MIN_ZOOM, { duration: 180 });
        panX.value = withTiming(0, { duration: 180 });
        panY.value = withTiming(0, { duration: 180 });
        lastReportedZoomSV.value = MIN_ZOOM;
        setDisplayZoom(MIN_ZOOM);
        if (manualZoomAnchor) {
          emitManualZoomSnapshot(MIN_ZOOM, 0, 0);
        }
        return;
      }

      if (!faceInspectActive && manualZoomAnchor && manualZoomAnchor.scale > 1.05) {
        wasHoldingFaceAnchorRef.current = false;
        const target = resolveManualAnchorTransform({
          anchor: manualZoomAnchor,
          viewportW: viewportW.value,
          viewportH: viewportH.value,
          imageW: asset.width || imgW.value,
          imageH: asset.height || imgH.value,
          overrideScale: zoomLocked && zoomLockMode !== 'face_track' ? zoomScale : undefined,
          fitMode: effectiveFit,
        });
        if (assetChanged || becameTop) {
          scaleSV.value = target.scale;
          panX.value = target.panX;
          panY.value = target.panY;
        } else {
          scaleSV.value = withTiming(target.scale, { duration: 180 });
          panX.value = withTiming(target.panX, { duration: 180 });
          panY.value = withTiming(target.panY, { duration: 180 });
        }
        lastReportedZoomSV.value = target.scale;
        setDisplayZoom(Number(target.scale.toFixed(2)));
        return;
      }

      wasHoldingFaceAnchorRef.current = false;

      if (inspectToggledOff && zoomLockMode !== 'face_track' && !zoomLocked) {
        scaleSV.value = withTiming(MIN_ZOOM, { duration: 190 });
        panX.value = withTiming(0, { duration: 190 });
        panY.value = withTiming(0, { duration: 190 });
        lastReportedZoomSV.value = MIN_ZOOM;
        setDisplayZoom(MIN_ZOOM);
        return;
      }

      if (zoomLocked && zoomLockMode !== 'face_track') {
        const savedSnap = lockedViewportRef?.current;
        const primaryFace = detectedFaces[0];
        const fallbackFocusX =
          asset.focusPoint?.x ?? primaryFace?.eyeCenter?.x ?? primaryFace?.center.x;
        const fallbackFocusY =
          asset.focusPoint?.y ?? primaryFace?.eyeCenter?.y ?? primaryFace?.center.y;
        const target =
          savedSnap && savedSnap.hasCustomPan && Math.abs(savedSnap.scale - zoomScale) < 0.05
            ? (() => {
                const clamped = clampZoomPan(
                  savedSnap.panX,
                  savedSnap.panY,
                  zoomScale,
                  viewportW.value,
                  viewportH.value,
                  asset.width || imgW.value,
                  asset.height || imgH.value,
                  effectiveFit,
                );
                return { scale: zoomScale, panX: clamped.panX, panY: clamped.panY };
              })()
            : computeFocusPointTransform({
                targetZoomScale: zoomScale,
                focusX: fallbackFocusX,
                focusY: fallbackFocusY,
                viewportW: viewportW.value,
                viewportH: viewportH.value,
                imageW: asset.width || imgW.value,
                imageH: asset.height || imgH.value,
                fitMode: effectiveFit,
              });
        if (assetChanged || becameTop) {
          scaleSV.value = target.scale;
          panX.value = target.panX;
          panY.value = target.panY;
        } else {
          scaleSV.value = withTiming(target.scale, { duration: 200 });
          panX.value = withTiming(target.panX, { duration: 200 });
          panY.value = withTiming(target.panY, { duration: 200 });
        }
        lastReportedZoomSV.value = target.scale;
        setDisplayZoom(target.scale);
      } else {
        if (assetChanged || becameTop) {
          scaleSV.value = MIN_ZOOM;
          panX.value = 0;
          panY.value = 0;
        } else {
          scaleSV.value = withTiming(MIN_ZOOM, { duration: 200 });
          panX.value = withTiming(0, { duration: 200 });
          panY.value = withTiming(0, { duration: 200 });
        }
        lastReportedZoomSV.value = MIN_ZOOM;
        setDisplayZoom(MIN_ZOOM);
      }
    }, [
      activeFaceIndex,
      asset.focusPoint?.x,
      asset.focusPoint?.y,
      asset.height,
      asset.id,
      asset.width,
      detectedFaces,
      dragX,
      dragY,
      effectiveFit,
      emitManualZoomSnapshot,
      exitOpacity,
      exitScale,
      faceInspectActive,
      hadActiveDragOrPinchSV,
      heldFaceAnchor,
      imgH,
      imgW,
      isPinching,
      isTop,
      lastReportedZoomSV,
      lockedViewportRef,
      manualZoomAnchor,
      panMode,
      panX,
      panY,
      scaleSV,
      translateX,
      translateY,
      viewportH,
      viewportW,
      zoomLockMode,
      zoomLocked,
      zoomScale,
    ]);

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

    const resetZoom = useCallback(() => {
      if (Platform.OS !== 'web') {
        void Haptics.selectionAsync();
      }
      if (lockedViewportRef) {
        lockedViewportRef.current = null;
      }
      scaleSV.value = withTiming(MIN_ZOOM, { duration: 180 });
      panX.value = withTiming(0, { duration: 180 });
      panY.value = withTiming(0, { duration: 180 });
      lastReportedZoomSV.value = MIN_ZOOM;
      setDisplayZoom(MIN_ZOOM);
      emitManualZoomSnapshot(MIN_ZOOM, 0, 0);
      if (faceInspectActive) {
        onExitFaceInspectRef.current?.();
      }
    }, [emitManualZoomSnapshot, faceInspectActive, lastReportedZoomSV, lockedViewportRef, panX, panY, scaleSV]);

    const setViewportTransform = useCallback(
      (nextScale: number, nextPanX: number, nextPanY: number, animated = false) => {
        const clampedScale = clampValue(nextScale, MIN_ZOOM, MAX_ZOOM);
        const clamped = clampZoomPan(
          nextPanX,
          nextPanY,
          clampedScale,
          viewportW.value,
          viewportH.value,
          imgW.value,
          imgH.value,
          effectiveFitRef.current,
        );
        if (animated) {
          scaleSV.value = withTiming(clampedScale, { duration: 180 });
          panX.value = withTiming(clamped.panX, { duration: 180 });
          panY.value = withTiming(clamped.panY, { duration: 180 });
        } else {
          scaleSV.value = clampedScale;
          panX.value = clamped.panX;
          panY.value = clamped.panY;
        }
        const prevReported = lastReportedZoomSV.value;
        lastReportedZoomSV.value = clampedScale;
        if (
          Math.abs(clampedScale - prevReported) >= 0.01 ||
          (clampedScale <= 1.05 && prevReported > 1.05)
        ) {
          setDisplayZoom(Number(clampedScale.toFixed(2)));
        }
        if (clampedScale <= 1.05) {
          if (lockedViewportRef) {
            lockedViewportRef.current = null;
          }
          emitManualZoomSnapshot(MIN_ZOOM, 0, 0);
        } else {
          recordLockedViewport(clampedScale, clamped.panX, clamped.panY);
        }
      },
      [
        emitManualZoomSnapshot,
        imgH,
        imgW,
        lastReportedZoomSV,
        lockedViewportRef,
        panX,
        panY,
        recordLockedViewport,
        scaleSV,
        viewportH,
        viewportW,
      ],
    );

    const getViewportSnapshot = useCallback(
      (): ViewportSnapshot => ({
        scale: scaleSV.value,
        panX: panX.value,
        panY: panY.value,
        viewportW: viewportW.value,
        viewportH: viewportH.value,
        imageW: imgW.value,
        imageH: imgH.value,
      }),
      [imgH, imgW, panX, panY, scaleSV, viewportH, viewportW],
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

    const handleToggleLockPress = useCallback(() => {
      if (!onToggleManualZoomLockRef.current) return;
      if (Platform.OS !== 'web') {
        void Haptics.selectionAsync();
      }
      const anchor = extractNormalizedZoomAnchor({
        scale: scaleSV.value > 1.05 ? scaleSV.value : displayZoom,
        panX: panX.value,
        panY: panY.value,
        viewportW: viewportW.value,
        viewportH: viewportH.value,
        imageW: imgW.value,
        imageH: imgH.value,
        fitMode: effectiveFitRef.current,
      });
      onToggleManualZoomLockRef.current(displayZoom, anchor);
    }, [displayZoom, imgH, imgW, panX, panY, scaleSV, viewportH, viewportW]);

    const pinchGesture = useMemo(
      () =>
        Gesture.Pinch()
          .enabled(isTop)
          .onStart((e) => {
            isPinching.value = true;
            hadActiveDragOrPinchSV.value = true;
            if (panMode.value === 1) {
              translateX.value = withSpring(0, DRAG_REBOUND_SPRING_CONFIG);
              translateY.value = withSpring(0, DRAG_REBOUND_SPRING_CONFIG);
              if (dragX && dragY) {
                dragX.value = withSpring(0, DRAG_REBOUND_SPRING_CONFIG);
                dragY.value = withSpring(0, DRAG_REBOUND_SPRING_CONFIG);
              }
            }
            panMode.value = 3;
            pinchStartScale.value = scaleSV.value;
            pinchStartPanX.value = panX.value;
            pinchStartPanY.value = panY.value;
            pinchFocalX0.value = e.focalX;
            pinchFocalY0.value = e.focalY;
          })
          .onUpdate((e) => {
            const next = computePinchTransform({
              startScale: pinchStartScale.value,
              startPanX: pinchStartPanX.value,
              startPanY: pinchStartPanY.value,
              startFocalX: pinchFocalX0.value,
              startFocalY: pinchFocalY0.value,
              currentFocalX: e.focalX,
              currentFocalY: e.focalY,
              gestureScale: e.scale,
              viewportW: viewportW.value,
              viewportH: viewportH.value,
              imageW: imgW.value,
              imageH: imgH.value,
              fitMode: fitModeSV.value,
            });
            scaleSV.value = next.scale;
            panX.value = next.panX;
            panY.value = next.panY;

            if (Math.abs(next.scale - lastReportedZoomSV.value) >= 0.1) {
              lastReportedZoomSV.value = next.scale;
              runOnJS(setDisplayZoom)(Number(next.scale.toFixed(2)));
            }
          })
          .onFinalize(() => {
            isPinching.value = false;
            if (scaleSV.value < 1.05) {
              scaleSV.value = withTiming(MIN_ZOOM, { duration: 180 });
              panX.value = withTiming(0, { duration: 180 });
              panY.value = withTiming(0, { duration: 180 });
              lastReportedZoomSV.value = MIN_ZOOM;
              runOnJS(setDisplayZoom)(MIN_ZOOM);
              runOnJS(emitManualZoomSnapshot)(MIN_ZOOM, 0, 0);
              if (faceInspectActiveSV.value) {
                runOnJS(notifyExitFaceInspect)();
              }
              return;
            }
            const clampedScale = Math.min(scaleSV.value, MAX_ZOOM);
            const clamped = clampZoomPan(
              panX.value,
              panY.value,
              clampedScale,
              viewportW.value,
              viewportH.value,
              imgW.value,
              imgH.value,
              fitModeSV.value,
            );
            if (scaleSV.value > MAX_ZOOM) {
              scaleSV.value = withTiming(clampedScale, { duration: 180 });
            }
            panX.value = withTiming(clamped.panX, { duration: 150 });
            panY.value = withTiming(clamped.panY, { duration: 150 });
            lastReportedZoomSV.value = clampedScale;
            runOnJS(setDisplayZoom)(Number(clampedScale.toFixed(2)));
            runOnJS(recordLockedViewport)(clampedScale, clamped.panX, clamped.panY);
            runOnJS(emitManualZoomSnapshot)(clampedScale, clamped.panX, clamped.panY);
          }),
      [
        dragX,
        dragY,
        emitManualZoomSnapshot,
        faceInspectActiveSV,
        fitModeSV,
        hadActiveDragOrPinchSV,
        imgH,
        imgW,
        isPinching,
        isTop,
        lastReportedZoomSV,
        notifyExitFaceInspect,
        panMode,
        panX,
        panY,
        pinchFocalX0,
        pinchFocalY0,
        pinchStartPanX,
        pinchStartPanY,
        pinchStartScale,
        recordLockedViewport,
        scaleSV,
        translateX,
        translateY,
        viewportH,
        viewportW,
      ],
    );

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
                // Phoom 原生模式：左右轻滑仅浏览上一张 / 下一张（非破坏性）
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
        effectiveCardWidth,
        translateX,
        translateY,
        viewportH,
        viewportW,
      ],
    );

    const doubleTap = useMemo(
      () =>
        Gesture.Tap()
          .enabled(isTop)
          .numberOfTaps(2)
          .maxDelay(DOUBLE_TAP_MAX_DELAY_MS)
          .maxDuration(260)
          .maxDistance(26)
          .onTouchesDown((e, stateManager) => {
            const touch = e.changedTouches[0] ?? e.allTouches[0];
            if (!touch) return;
            if (
              isInExclusion(
                touch.x,
                touch.y,
                stageW.value,
                stageH.value,
                topExclSV.value,
                bottomExclSV.value,
                leftExclSV.value,
                rightExclSV.value,
              )
            ) {
              stateManager.fail();
              return;
            }
            if (
              shouldFailDoubleTapOnTouchDown({
                isTop,
                tapX: touch.x,
                viewportW: stageW.value,
                currentScale: scaleSV.value,
                isPinching: isPinching.value,
                panMode: panMode.value,
                faceInspectActive: faceInspectActiveSV.value,
                faceCount: faceCountSV.value,
              })
            ) {
              stateManager.fail();
            }
          })
          .onEnd((e) => {
            const innerTapX = Math.max(
              0,
              Math.min(viewportW.value, e.x - stageSideInset),
            );
            if (scaleSV.value <= 1.05 && facesSV.value.length > 0) {
              const matched = findMagneticFaceAtTap({
                faces: facesSV.value,
                tapX: innerTapX,
                tapY: e.y,
                viewportW: viewportW.value,
                viewportH: viewportH.value,
                imageW: imgW.value,
                imageH: imgH.value,
                fitMode: fitModeSV.value,
              });
              if (matched) {
                const faceTarget = computeFaceFocusTransform({
                  face: matched,
                  viewportW: viewportW.value,
                  viewportH: viewportH.value,
                  imageW: imgW.value,
                  imageH: imgH.value,
                  fitMode: fitModeSV.value,
                });
                scaleSV.value = withTiming(faceTarget.scale, { duration: 220 });
                panX.value = withTiming(faceTarget.panX, { duration: 220 });
                panY.value = withTiming(faceTarget.panY, { duration: 220 });
                lastReportedZoomSV.value = faceTarget.scale;
                runOnJS(setDisplayZoom)(Number(faceTarget.scale.toFixed(2)));
                runOnJS(notifyEnterFaceInspect)(Math.max(0, matched.index - 1));
                return;
              }
            }
            const wasZoomed = scaleSV.value > 1.05;
            const target = computeDoubleTapTransform({
              currentScale: scaleSV.value,
              targetZoomScale: zoomLocked ? Math.max(2, zoomScale) : DEFAULT_DOUBLE_TAP_ZOOM,
              tapX: innerTapX,
              tapY: e.y,
              viewportW: viewportW.value,
              viewportH: viewportH.value,
              imageW: imgW.value,
              imageH: imgH.value,
              fitMode: fitModeSV.value,
            });
            scaleSV.value = withTiming(target.scale, { duration: 220 });
            panX.value = withTiming(target.panX, { duration: 220 });
            panY.value = withTiming(target.panY, { duration: 220 });
            lastReportedZoomSV.value = target.scale;
            runOnJS(setDisplayZoom)(Number(target.scale.toFixed(2)));
            runOnJS(emitManualZoomSnapshot)(target.scale, target.panX, target.panY);
            if (wasZoomed && faceInspectActiveSV.value) {
              runOnJS(notifyExitFaceInspect)();
            }
          }),
      [
        bottomExclSV,
        emitManualZoomSnapshot,
        faceCountSV,
        faceInspectActiveSV,
        facesSV,
        fitModeSV,
        imgH,
        imgW,
        isPinching,
        isTop,
        lastReportedZoomSV,
        leftExclSV,
        notifyEnterFaceInspect,
        notifyExitFaceInspect,
        panMode,
        panX,
        panY,
        rightExclSV,
        scaleSV,
        stageH,
        stageSideInset,
        stageW,
        topExclSV,
        viewportH,
        viewportW,
        zoomLocked,
        zoomScale,
      ],
    );

    const singleEdgeTap = useMemo(
      () =>
        Gesture.Tap()
          .enabled(isTop)
          .numberOfTaps(1)
          .maxDuration(SINGLE_EDGE_TAP_MAX_DURATION_MS)
          .maxDistance(SINGLE_EDGE_TAP_MAX_DISTANCE_PT)
          .onTouchesDown((e) => {
            if (e.numberOfTouches === 1 && !isPinching.value && panMode.value === 0) {
              hadActiveDragOrPinchSV.value = false;
            } else if (e.numberOfTouches > 1) {
              hadActiveDragOrPinchSV.value = true;
            }
          })
          .onEnd((e) => {
            if (
              isInExclusion(
                e.x,
                e.y,
                stageW.value,
                stageH.value,
                topExclSV.value,
                bottomExclSV.value,
                leftExclSV.value,
                rightExclSV.value,
              )
            ) {
              return;
            }
            const verdict = evaluateEdgeTapNavigation({
              isTop,
              tapX: e.x,
              tapY: e.y,
              viewportW: stageW.value,
              viewportH: stageH.value,
              currentScale: scaleSV.value,
              isPinching: isPinching.value,
              panMode: panMode.value,
              hadActiveDragOrPinch: hadActiveDragOrPinchSV.value,
              canStepPrev: canStepPrevSV.value,
              canStepNext: canStepNextSV.value,
              faceInspectActive: faceInspectActiveSV.value,
              faceCount: faceCountSV.value,
              confirmSingleFaceUpper: hasSingleFaceUpperConfirmSV.value,
            });
            if (verdict.action === 'step_face') {
              runOnJS(notifyStepFace)(verdict.delta, verdict.side);
            } else if (verdict.action === 'single_face_hint') {
              runOnJS(notifySingleFaceUpperTap)(verdict.delta, verdict.side);
            } else if (verdict.action === 'step') {
              const intent = faceInspectActiveSV.value || scaleSV.value > 1.05 ? 'photo' : undefined;
              runOnJS(completeStep)(verdict.delta, verdict.side, intent);
            } else if (verdict.action === 'boundary') {
              const intent = faceInspectActiveSV.value || scaleSV.value > 1.05 ? 'photo' : undefined;
              runOnJS(completeBoundaryTap)(verdict.side, intent);
            } else if (
              hasCenterTapSV.value &&
              isTop &&
              stageW.value > 0 &&
              scaleSV.value <= 1.05 &&
              !isPinching.value &&
              panMode.value === 0 &&
              !hadActiveDragOrPinchSV.value &&
              e.x >= stageW.value * EDGE_TAP_ZONE_RATIO &&
              e.x <= stageW.value * (1 - EDGE_TAP_ZONE_RATIO)
            ) {
              runOnJS(notifyCenterTap)();
            }
          }),
      [
        bottomExclSV,
        canStepNextSV,
        canStepPrevSV,
        completeBoundaryTap,
        completeStep,
        faceCountSV,
        faceInspectActiveSV,
        hadActiveDragOrPinchSV,
        hasCenterTapSV,
        hasSingleFaceUpperConfirmSV,
        isPinching,
        isTop,
        leftExclSV,
        notifyCenterTap,
        notifySingleFaceUpperTap,
        notifyStepFace,
        panMode,
        rightExclSV,
        scaleSV,
        stageH,
        stageW,
        topExclSV,
      ],
    );

    const tapGestures = useMemo(
      () => Gesture.Exclusive(doubleTap, singleEdgeTap),
      [doubleTap, singleEdgeTap],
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
        const progress = Math.min(1, Math.max(dx / Math.max(1, horizontalThreshold), dy / VERTICAL_THRESHOLD));
        return {
          opacity: interpolate(progress, [0, 1], [0.58, 1], Extrapolation.CLAMP),
          transform: [
            { scale: interpolate(progress, [0, 1], [0.94, 1], Extrapolation.CLAMP) },
            { translateY: interpolate(progress, [0, 1], [10, 0], Extrapolation.CLAMP) },
          ],
        };
      }

      const rotateDeg = isPhoomUp
        ? interpolate(translateY.value, [-screenHeight * 0.4, 0, screenHeight * 0.4], [-4, 0, 3], Extrapolation.CLAMP)
        : interpolate(translateX.value, [-effectiveCardWidth, 0, effectiveCardWidth], [-13, 0, 13], Extrapolation.CLAMP);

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

    const dragFeedbackOverlayStyle = useAnimatedStyle(() => {
      const tx = translateX.value;
      const ty = translateY.value;
      const absX = Math.abs(tx);
      const absY = Math.abs(ty);
      const isHorizontal = absX >= absY;

      let progress = 0;
      let tint = 'rgba(0,0,0,0)';
      let border = 'rgba(0,0,0,0)';

      if (isHorizontal) {
        if (!isPhoomUp && tx > STAMP_REVEAL_START_PX) {
          progress = interpolate(
            tx,
            [STAMP_REVEAL_START_PX, horizontalThreshold * 0.85],
            [0, 1],
            Extrapolation.CLAMP,
          );
          tint = 'rgba(74, 222, 128, 0.16)';
          border = AppTheme.success;
        } else if (!isPhoomUp && tx < -STAMP_REVEAL_START_PX) {
          progress = interpolate(
            -tx,
            [STAMP_REVEAL_START_PX, horizontalThreshold * 0.85],
            [0, 1],
            Extrapolation.CLAMP,
          );
          tint = 'rgba(239, 68, 68, 0.18)';
          border = '#EF4444';
        }
      } else if (ty < -STAMP_REVEAL_START_PX) {
        progress = interpolate(
          -ty,
          [STAMP_REVEAL_START_PX, VERTICAL_THRESHOLD * 0.85],
          [0, 1],
          Extrapolation.CLAMP,
        );
        tint = 'rgba(255, 179, 71, 0.18)';
        border = AppTheme.accentWarm;
      } else if (ty > STAMP_REVEAL_START_PX) {
        progress = interpolate(
          ty,
          [STAMP_REVEAL_START_PX, VERTICAL_THRESHOLD * 0.85],
          [0, 1],
          Extrapolation.CLAMP,
        );
        tint = 'rgba(77, 163, 255, 0.16)';
        border = AppTheme.accent;
      }

      return {
        opacity: progress,
        backgroundColor: tint,
        borderColor: border,
      };
    });

    const keepStampStyle = useAnimatedStyle(() => {
      const tx = translateX.value;
      const ty = translateY.value;
      const active = !isPhoomUp && tx > 0 && Math.abs(tx) >= Math.abs(ty);
      return {
        opacity: active
          ? interpolate(
              tx,
              [STAMP_REVEAL_START_PX, horizontalThreshold * 0.4, horizontalThreshold * 0.85],
              [0, 0.82, 1],
              Extrapolation.CLAMP,
            )
          : 0,
        transform: [
          { rotate: '-6deg' },
          {
            scale: interpolate(
              tx,
              [STAMP_REVEAL_START_PX, horizontalThreshold * 0.85, horizontalThreshold * 1.15],
              [0.84, 1.0, 1.08],
              Extrapolation.CLAMP,
            ),
          },
        ],
      };
    });
    const trashStampStyle = useAnimatedStyle(() => {
      const tx = translateX.value;
      const ty = translateY.value;
      const active = isPhoomUp
        ? ty < 0 && Math.abs(ty) > Math.abs(tx)
        : tx < 0 && Math.abs(tx) >= Math.abs(ty);
      const dist = isPhoomUp ? -ty : -tx;
      const threshold = isPhoomUp ? VERTICAL_THRESHOLD : horizontalThreshold;
      return {
        opacity: active
          ? interpolate(
              dist,
              [STAMP_REVEAL_START_PX, threshold * 0.4, threshold * 0.85],
              [0, 0.82, 1],
              Extrapolation.CLAMP,
            )
          : 0,
        transform: isPhoomUp
          ? [
              {
                scale: interpolate(
                  dist,
                  [STAMP_REVEAL_START_PX, threshold * 0.85, threshold * 1.15],
                  [0.84, 1.0, 1.08],
                  Extrapolation.CLAMP,
                ),
              },
            ]
          : [
              { rotate: '6deg' },
              {
                scale: interpolate(
                  dist,
                  [STAMP_REVEAL_START_PX, threshold * 0.85, threshold * 1.15],
                  [0.84, 1.0, 1.08],
                  Extrapolation.CLAMP,
                ),
              },
            ],
      };
    });
    const favStampStyle = useAnimatedStyle(() => {
      const tx = translateX.value;
      const ty = translateY.value;
      const active = !isPhoomUp && ty < 0 && Math.abs(ty) > Math.abs(tx);
      const dist = -ty;
      return {
        opacity: active
          ? interpolate(
              dist,
              [STAMP_REVEAL_START_PX, VERTICAL_THRESHOLD * 0.4, VERTICAL_THRESHOLD * 0.85],
              [0, 0.82, 1],
              Extrapolation.CLAMP,
            )
          : 0,
        transform: [
          {
            scale: interpolate(
              dist,
              [STAMP_REVEAL_START_PX, VERTICAL_THRESHOLD * 0.85, VERTICAL_THRESHOLD * 1.15],
              [0.84, 1.0, 1.08],
              Extrapolation.CLAMP,
            ),
          },
        ],
      };
    });
    const skipStampStyle = useAnimatedStyle(() => {
      const tx = translateX.value;
      const ty = translateY.value;
      const active = ty > 0 && Math.abs(ty) > Math.abs(tx);
      return {
        opacity: active
          ? interpolate(
              ty,
              [STAMP_REVEAL_START_PX, VERTICAL_THRESHOLD * 0.4, VERTICAL_THRESHOLD * 0.85],
              [0, 0.82, 1],
              Extrapolation.CLAMP,
            )
          : 0,
        transform: [
          {
            scale: interpolate(
              ty,
              [STAMP_REVEAL_START_PX, VERTICAL_THRESHOLD * 0.85, VERTICAL_THRESHOLD * 1.15],
              [0.84, 1.0, 1.08],
              Extrapolation.CLAMP,
            ),
          },
        ],
      };
    });
    const browsePrevStyle = useAnimatedStyle(() => {
      const tx = translateX.value;
      const ty = translateY.value;
      const active = isPhoomUp && tx > 0 && Math.abs(tx) >= Math.abs(ty);
      return {
        opacity: active
          ? interpolate(
              tx,
              [STAMP_REVEAL_START_PX, horizontalThreshold * 0.45, horizontalThreshold * 0.9],
              [0, 0.78, 1],
              Extrapolation.CLAMP,
            )
          : 0,
      };
    });
    const browseNextStyle = useAnimatedStyle(() => {
      const tx = translateX.value;
      const ty = translateY.value;
      const active = isPhoomUp && tx < 0 && Math.abs(tx) >= Math.abs(ty);
      return {
        opacity: active
          ? interpolate(
              -tx,
              [STAMP_REVEAL_START_PX, horizontalThreshold * 0.45, horizontalThreshold * 0.9],
              [0, 0.78, 1],
              Extrapolation.CLAMP,
            )
          : 0,
      };
    });

    // 计算 AF 对焦框相对 fitted image rect 的精准坐标（修复横图黑边偏移）
    const focusBoxStyle = useMemo(() => {
      if (!asset.focusPoint || viewportSize.w <= 0 || viewportSize.h <= 0) return null;
      const srcW = loadedSize.w > 0 ? loadedSize.w : asset.width || 1200;
      const srcH = loadedSize.h > 0 ? loadedSize.h : asset.height || 1600;
      const { fitW, fitH } = computeFittedImageSize(
        viewportSize.w,
        viewportSize.h,
        srcW,
        srcH,
        effectiveFit,
      );
      const offsetX = (viewportSize.w - fitW) / 2;
      const offsetY = (viewportSize.h - fitH) / 2;
      const boxSize = Math.max(34, Math.min(54, Math.min(fitW, fitH) * 0.14));
      const left = Math.max(
        offsetX + 4,
        Math.min(offsetX + fitW - boxSize - 4, offsetX + asset.focusPoint.x * fitW - boxSize / 2),
      );
      const top = Math.max(
        offsetY + 4,
        Math.min(offsetY + fitH - boxSize - 4, offsetY + asset.focusPoint.y * fitH - boxSize / 2),
      );
      return { left, top, width: boxSize, height: boxSize };
    }, [
      asset.focusPoint,
      asset.height,
      asset.width,
      effectiveFit,
      loadedSize.h,
      loadedSize.w,
      viewportSize.h,
      viewportSize.w,
    ]);

    const faceHintBoxes = useMemo(() => {
      if (!isTop || detectedFaces.length === 0 || viewportSize.w <= 0 || viewportSize.h <= 0) {
        return [];
      }
      const srcW = loadedSize.w > 0 ? loadedSize.w : asset.width || 1200;
      const srcH = loadedSize.h > 0 ? loadedSize.h : asset.height || 1600;
      const { fitW, fitH } = computeFittedImageSize(
        viewportSize.w,
        viewportSize.h,
        srcW,
        srcH,
        effectiveFit,
      );
      const offsetX = (viewportSize.w - fitW) / 2;
      const offsetY = (viewportSize.h - fitH) / 2;
      return detectedFaces.map((f) => ({
        index: f.index,
        blinkSuspected: f.blinkSuspected,
        left: offsetX + f.box.x * fitW,
        top: offsetY + f.box.y * fitH,
        width: Math.max(18, f.box.width * fitW),
        height: Math.max(18, f.box.height * fitH),
      }));
    }, [
      asset.height,
      asset.width,
      detectedFaces,
      effectiveFit,
      isTop,
      loadedSize.h,
      loadedSize.w,
      viewportSize.h,
      viewportSize.w,
    ]);

    const faceHintAnimStyle = useAnimatedStyle(() => ({
      opacity: faceHintOpacity.value,
    }));

    const videoDurationText = asset.mediaType === 'video' ? formatDurationSec(asset.durationSec) : '';

    const reviewBadgeColors = reviewBadge
      ? reviewBadge.tone === 'danger'
        ? {
            bg: '#DC2626',
            border: 'rgba(254, 202, 202, 0.72)',
            text: '#FFFFFF',
          }
        : reviewBadge.tone === 'success'
          ? {
              bg: 'rgba(10, 12, 16, 0.90)',
              border: 'rgba(74, 222, 128, 0.80)',
              text: AppTheme.success,
            }
          : reviewBadge.tone === 'accent'
            ? {
                bg: 'rgba(10, 12, 16, 0.90)',
                border: 'rgba(77, 163, 255, 0.80)',
                text: AppTheme.accent,
              }
            : {
                bg: 'rgba(10, 12, 16, 0.90)',
                border: 'rgba(255, 179, 71, 0.82)',
                text: AppTheme.accentWarm,
              }
      : null;

    return (
      <>
        <GestureDetector gesture={composedGesture}>
          <Animated.View
            pointerEvents={isTop ? 'auto' : 'none'}
          onLayout={(e) => {
            const { width, height } = e.nativeEvent.layout;
            if (width > 0) {
              stageW.value = width;
            }
            if (height > 0) {
              stageH.value = height;
            }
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
                <View style={styles.coverPlaceholderWrap}>
                  <View style={styles.coverPlaceholderCard}>
                    <Ionicons
                      name={asset.mediaType === 'video' ? 'videocam-outline' : 'image-outline'}
                      size={40}
                      color={
                        asset.mediaType === 'video' ? AppTheme.accentWarm : AppTheme.textSecondary
                      }
                    />
                    <Text style={styles.coverPlaceholderTitle} numberOfLines={2}>
                      {asset.filename}
                    </Text>
                    <Text style={styles.coverPlaceholderMeta}>
                      {formatCompactSize(asset.fileSize)}
                      {videoDurationText ? ` · ${videoDurationText}` : ''}
                    </Text>
                    <Text style={styles.coverPlaceholderHint}>
                      {extractingCover
                        ? '正在提取视频封面帧...'
                        : asset.mediaType === 'video'
                          ? '点击播放尝试串流'
                          : '封面暂不可用'}
                    </Text>
                    {extractingCover && (
                      <ActivityIndicator
                        size="small"
                        color={AppTheme.accentWarm}
                        style={{ marginTop: 4 }}
                      />
                    )}
                  </View>
                </View>
              ) : (
                <Image
                  key={`${asset.id}:${coverRetryNonce}:${activeCoverUri}`}
                  source={{ uri: activeCoverUri }}
                  style={styles.image}
                  contentFit={effectiveFit}
                  cachePolicy={resolveImageViewCachePolicy(activeCoverUri)}
                  transition={110}
                  onError={(e) => {
                    logNasImageLoadFail({
                      url: activeCoverUri,
                      extra: {
                        surface: 'deck',
                        assetId: asset.id,
                        ownerUserId: asset.ownerUserId,
                        folderId: asset.folderId,
                        mediaType: asset.mediaType,
                        thumbReadyState: compactThumbReadyState(asset.thumbReadyState),
                        cachePolicy: resolveImageViewCachePolicy(activeCoverUri),
                        candidateIdx: coverIdx,
                        candidateCount: coverCandidates.length,
                        error: e?.error,
                      },
                    });
                    if (coverIdx + 1 < coverCandidates.length) {
                      setCoverIdx((prev) => prev + 1);
                    } else {
                      setCoverAllFailed(true);
                      onCoverFallbackExhausted?.(asset);
                    }
                  }}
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
              {isTop && asset.mediaType === 'video' && isPlayingVideo && (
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
              )}
              {focusBoxStyle && (
                <View pointerEvents="none" style={[styles.focusBox, focusBoxStyle]}>
                  <Text style={styles.focusTag}>AF</Text>
                </View>
              )}
              {faceHintBoxes.length > 0 && (
                <Animated.View
                  pointerEvents="none"
                  style={[StyleSheet.absoluteFill, faceHintAnimStyle]}
                >
                  {faceHintBoxes.map((fb) => {
                    const cornerColor = fb.blinkSuspected
                      ? AppTheme.accentWarm
                      : 'rgba(255,255,255,0.88)';
                    return (
                      <View
                        key={fb.index}
                        style={[
                          styles.faceCornerFrame,
                          {
                            left: fb.left,
                            top: fb.top,
                            width: fb.width,
                            height: fb.height,
                          },
                        ]}
                      >
                        <View
                          style={[
                            styles.faceCornerTL,
                            { borderColor: cornerColor },
                          ]}
                        />
                        <View
                          style={[
                            styles.faceCornerTR,
                            { borderColor: cornerColor },
                          ]}
                        />
                        <View
                          style={[
                            styles.faceCornerBL,
                            { borderColor: cornerColor },
                          ]}
                        />
                        <View
                          style={[
                            styles.faceCornerBR,
                            { borderColor: cornerColor },
                          ]}
                        />
                      </View>
                    );
                  })}
                </Animated.View>
              )}
            </Animated.View>

            {/* 已淘汰视觉层（全卡无死角警示，不阻塞任何手势；按住原图时隐藏压暗/红晕/印章） */}
            {showDimEffects && (
              <View pointerEvents="none" style={StyleSheet.absoluteFill}>
                <View style={styles.rejectedDimScrim} />
                <View style={styles.rejectedRedWash} />
                <View
                  style={[
                    styles.rejectedGlowOuter,
                    isBorderless && styles.rejectedOverlayBorderless,
                  ]}
                />
                <View
                  style={[
                    styles.rejectedGlowMid,
                    isBorderless && styles.rejectedOverlayBorderless,
                  ]}
                />
                <View
                  style={[
                    styles.rejectedGlowInner,
                    isBorderless && styles.rejectedOverlayBorderless,
                  ]}
                />
              </View>
            )}

            {showStampEffect && reviewBadge && (
              <View pointerEvents="none" style={styles.rejectedStampOverlay}>
                <View style={[styles.rejectedCornerAccent, styles.rejectedCornerTL]} />
                <View style={[styles.rejectedCornerAccent, styles.rejectedCornerTR]} />
                <View style={[styles.rejectedCornerAccent, styles.rejectedCornerBL]} />
                <View style={[styles.rejectedCornerAccent, styles.rejectedCornerBR]} />
                <View style={styles.rejectedDiagonalStamp}>
                  <View style={styles.rejectedDiagonalStampInner}>
                    <Ionicons name="close-circle" size={26} color="#EF4444" />
                    <Text style={styles.rejectedDiagonalStampText} numberOfLines={1}>
                      {reviewBadge.label}
                    </Text>
                  </View>
                </View>
              </View>
            )}

            {showRejectedBorder && (
              <View
                pointerEvents="none"
                style={[
                  styles.rejectedPerimeterBorder,
                  isBorderless && styles.rejectedOverlayBorderless,
                ]}
              />
            )}

            {/* 极简角标：不遮挡摄影主体（Phoom 沉浸暗房原则） */}
            <View
              style={[
                styles.topOverlay,
                topOverlayInset > 0 && { top: 10 + topOverlayInset },
                topOverlayLeftInset > 0 && { left: 10 + topOverlayLeftInset },
                topOverlayRightInset > 0 && { right: 10 + topOverlayRightInset },
              ]}
              pointerEvents="box-none"
            >
              <View style={styles.badgeRow} pointerEvents="box-none">
                {isRejectedCard && reviewBadge && reviewBadgeColors && !isPlayingVideo && (
                  <View style={styles.rejectedBannerCluster} pointerEvents="box-none">
                    <View
                      pointerEvents="none"
                      style={[
                        styles.reviewStatusBadgeDanger,
                        {
                          backgroundColor: reviewBadgeColors.bg,
                          borderColor: reviewBadgeColors.border,
                        },
                      ]}
                    >
                      <Ionicons name="close-circle" size={13} color={reviewBadgeColors.text} />
                      <Text
                        style={[
                          styles.reviewStatusBadgeDangerText,
                          { color: reviewBadgeColors.text },
                        ]}
                      >
                        {reviewBadge.label}
                      </Text>
                    </View>
                    {isTop && onUnmarkCurrent && (
                      <Pressable
                        onPress={onUnmarkCurrent}
                        hitSlop={6}
                        accessibilityRole="button"
                        accessibilityLabel="撤销当前标记"
                        style={({ pressed }) => [
                          styles.rejectedActionPill,
                          pressed && styles.rejectedActionPillPressed,
                        ]}
                      >
                        <Ionicons name="arrow-undo" size={11} color="#FFFFFF" />
                        <Text style={styles.rejectedActionPillText}>撤标</Text>
                      </Pressable>
                    )}
                    {canPeekOriginal && (
                      <Pressable
                        onPressIn={() => setPeekingOriginal(true)}
                        onPressOut={() => setPeekingOriginal(false)}
                        hitSlop={6}
                        accessibilityRole="button"
                        accessibilityLabel="按住看原图"
                        style={({ pressed }) => [
                          styles.rejectedActionPill,
                          (peekingOriginal || pressed) && styles.rejectedPeekPillActive,
                        ]}
                      >
                        <Ionicons
                          name={peekingOriginal ? 'eye' : 'eye-outline'}
                          size={12}
                          color={peekingOriginal ? '#090D14' : '#FFFFFF'}
                        />
                        <Text
                          style={[
                            styles.rejectedActionPillText,
                            peekingOriginal && styles.rejectedPeekPillActiveText,
                          ]}
                        >
                          {peekingOriginal ? '原图' : '按住看原图'}
                        </Text>
                      </Pressable>
                    )}
                  </View>
                )}
                {showCardBadges && !isPlayingVideo && (
                  <>
                    {!isRejectedCard && reviewBadge && reviewBadgeColors && (
                      <View
                        pointerEvents="none"
                        style={[
                          styles.reviewStatusBadge,
                          {
                            backgroundColor: reviewBadgeColors.bg,
                            borderColor: reviewBadgeColors.border,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.reviewStatusBadgeText,
                            { color: reviewBadgeColors.text },
                          ]}
                        >
                          {reviewBadge.label}
                        </Text>
                      </View>
                    )}
                    {asset.mediaType === 'video' && (
                      <View pointerEvents="none" style={styles.badgeDark}>
                        <Ionicons name="videocam" size={11} color={AppTheme.accentWarm} />
                        <Text style={styles.badgeDarkText}>
                          {videoDurationText || '视频'}
                        </Text>
                      </View>
                    )}
                    {asset.isScreenshot && (
                      <View pointerEvents="none" style={styles.badgeDark}>
                        <Ionicons name="crop" size={11} color={AppTheme.accentWarm} />
                        <Text style={styles.badgeDarkText}>截图</Text>
                      </View>
                    )}
                    {asset.sidecarBadges?.map((b) => (
                      <View key={b} pointerEvents="none" style={styles.badgeGoldOutline}>
                        <Text style={styles.badgeGoldText}>{b}</Text>
                      </View>
                    ))}
                    {!reviewBadge && typeof asset.rating === 'number' && asset.rating > 0 && (
                      <View pointerEvents="none" style={styles.badgeDark}>
                        <Ionicons name="star" size={10} color={AppTheme.accentWarm} />
                        <Text style={styles.badgeDarkText}>{asset.rating}</Text>
                      </View>
                    )}
                  </>
                )}
              </View>

              <View style={styles.rightPills}>
                {zoomLocked &&
                  !(
                    displayZoom > 1.05 &&
                    !faceInspectActive &&
                    Boolean(onToggleManualZoomLock) &&
                    zoomLockMode !== 'face_track'
                  ) && (
                    <View style={styles.lockBadge}>
                      <Ionicons
                        name={zoomLockMode === 'face_track' ? 'happy-outline' : 'lock-closed'}
                        size={10}
                        color="#090D14"
                      />
                      <Text style={styles.lockBadgeText}>
                        {zoomLockMode === 'face_track' ? '追脸' : `${zoomScale.toFixed(1)}x`}
                      </Text>
                    </View>
                  )}
                {displayZoom > 1.05 && !faceInspectActive ? (
                  onToggleManualZoomLock ? (
                    <View style={styles.manualZoomSplitPill}>
                      {(() => {
                        const isManualLocked = zoomLocked && zoomLockMode !== 'face_track';
                        return (
                          <Pressable
                            onPress={handleToggleLockPress}
                            style={[
                              styles.manualZoomLockSegment,
                              isManualLocked && styles.manualZoomLockSegmentActive,
                            ]}
                            hitSlop={6}
                            accessibilityRole="button"
                            accessibilityLabel={isManualLocked ? '已锁同位，点击切换为智能同位' : '智能同位，点击锁定同位倍率'}
                          >
                            <Ionicons
                              name={isManualLocked ? 'lock-closed' : 'lock-open-outline'}
                              size={11}
                              color={isManualLocked ? '#090D14' : AppTheme.accentWarm}
                            />
                            <Text
                              style={[
                                styles.manualZoomLockText,
                                isManualLocked && styles.manualZoomLockTextActive,
                              ]}
                            >
                              {isManualLocked ? '已锁同位' : '智能同位'}
                            </Text>
                          </Pressable>
                        );
                      })()}
                      <View style={styles.manualZoomDivider} />
                      <Pressable
                        onPress={resetZoom}
                        style={styles.manualZoomResetSegment}
                        hitSlop={6}
                        accessibilityRole="button"
                        accessibilityLabel="还原 1x 视图"
                      >
                        <Ionicons name="contract-outline" size={11} color="#090D14" />
                        <Text style={styles.resetZoomText}>{displayZoom.toFixed(1)}x · 还原</Text>
                      </Pressable>
                    </View>
                  ) : (
                    <Pressable onPress={resetZoom} style={styles.resetZoomPill} hitSlop={8}>
                      <Ionicons name="contract-outline" size={11} color="#090D14" />
                      <Text style={styles.resetZoomText}>{displayZoom.toFixed(1)}x · 还原</Text>
                    </Pressable>
                  )
                ) : displayZoom > 1.05 && faceInspectActive ? (
                  <Pressable onPress={resetZoom} style={styles.resetZoomPill} hitSlop={8}>
                    <Ionicons name="contract-outline" size={11} color="#090D14" />
                    <Text style={styles.resetZoomText}>{displayZoom.toFixed(1)}x · 重置</Text>
                  </Pressable>
                ) : null}
              </View>
            </View>

            {/* 拖拽方向反馈色罩与发光边框（UI 线程实时驱动，增强亮/暗图方向感知） */}
            <Animated.View
              pointerEvents="none"
              style={[
                styles.dragFeedbackOverlay,
                isBorderless && styles.rejectedOverlayBorderless,
                dragFeedbackOverlayStyle,
              ]}
            />

            {/* 拖拽实时浮标（高对比实心语义胶囊 + 阴影；NAS 模式严格遵循方案 A 星标语义，禁止误导性删除字样） */}
            <Animated.View
              style={[
                styles.stampPill,
                styles.stampKeep,
                topOverlayInset > 0 && { top: 60 + topOverlayInset },
                keepStampStyle,
              ]}
              pointerEvents="none"
            >
              <Ionicons
                name={asset.source === 'synology' ? 'star' : 'checkmark-circle'}
                size={23}
                color={AppTheme.textOnBright}
              />
              <Text style={[styles.stampText, { color: AppTheme.textOnBright }]}>
                {asset.source === 'synology' ? '3★ 入库' : '保留'}
              </Text>
            </Animated.View>

            <Animated.View
              style={[
                styles.stampPill,
                isPhoomUp ? styles.stampPhoomTrash : styles.stampTrash,
                topOverlayInset > 0 && {
                  top: (isPhoomUp ? 22 : 60) + topOverlayInset,
                },
                trashStampStyle,
              ]}
              pointerEvents="none"
            >
              <Ionicons
                name={asset.source === 'synology' ? 'star-outline' : 'trash'}
                size={23}
                color={isPhoomUp ? AppTheme.textOnBright : '#FFFFFF'}
              />
              <Text
                style={[
                  styles.stampText,
                  { color: isPhoomUp ? AppTheme.textOnBright : '#FFFFFF' },
                ]}
              >
                {asset.source === 'synology' ? '1★ 淘汰' : isPhoomUp ? '移入待删' : '待删'}
              </Text>
            </Animated.View>

            <Animated.View
              style={[
                styles.stampPill,
                styles.stampFav,
                bottomOverlayInset > 0 && { bottom: 32 + bottomOverlayInset },
                favStampStyle,
              ]}
              pointerEvents="none"
            >
              <Ionicons name="star" size={23} color={AppTheme.textOnBright} />
              <Text style={[styles.stampText, { color: AppTheme.textOnBright }]}>
                {asset.source === 'synology' ? '5★ 精选' : '精选'}
              </Text>
            </Animated.View>

            <Animated.View
              style={[
                styles.stampPill,
                styles.stampSkip,
                topOverlayInset > 0 && { top: 60 + topOverlayInset },
                skipStampStyle,
              ]}
              pointerEvents="none"
            >
              <Ionicons name="arrow-down-circle" size={23} color={AppTheme.textOnBright} />
              <Text style={[styles.stampText, { color: AppTheme.textOnBright }]}>本轮跳过</Text>
            </Animated.View>

            <Animated.View style={[styles.stampPill, styles.stampBrowseLeft, browsePrevStyle]} pointerEvents="none">
              <Ionicons name="chevron-back" size={20} color={AppTheme.textPrimary} />
              <Text style={[styles.stampText, { color: AppTheme.textPrimary }]}>上一张</Text>
            </Animated.View>

            <Animated.View style={[styles.stampPill, styles.stampBrowseRight, browseNextStyle]} pointerEvents="none">
              <Text style={[styles.stampText, { color: AppTheme.textPrimary }]}>下一张</Text>
              <Ionicons name="chevron-forward" size={20} color={AppTheme.textPrimary} />
            </Animated.View>
          </View>
        </Animated.View>
      </GestureDetector>

      {/* 封面加载失败后的重试按钮（置于 GestureDetector 外，避免与滑卡手势冲突） */}
      {isTop && showCoverPlaceholder && !extractingCover && !isPlayingVideo && (
        <View
          pointerEvents="box-none"
          style={[
            styles.cardStageWrap,
            { paddingHorizontal: stageSideInset },
            styles.externalOverlayCenter,
          ]}
        >
          <Pressable
            onPress={() => {
              extractedCoverAssetRef.current = null;
              setCoverIdx(0);
              setCoverAllFailed(false);
              setCoverRetryNonce((n) => n + 1);
            }}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="重新加载封面"
            style={({ pressed }) => [
              styles.coverRetryPill,
              asset.mediaType === 'video' && styles.coverRetryPillVideoOffset,
              pressed && { opacity: 0.78 },
            ]}
          >
            <Ionicons name="refresh" size={13} color={AppTheme.textPrimary} />
            <Text style={styles.coverRetryText}>重新加载封面</Text>
          </Pressable>
        </View>
      )}

      {/* 顶卡视频居中播放按钮（box-none 保证按钮外区域滑动/缩放手势完全穿透） */}
      {isTop && asset.mediaType === 'video' && !isPlayingVideo && (
        <View
          pointerEvents="box-none"
          style={[
            styles.cardStageWrap,
            { paddingHorizontal: stageSideInset },
            styles.externalOverlayCenter,
          ]}
        >
          <Pressable
            onPress={() => {
              if (Platform.OS !== 'web') {
                void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
              }
              setIsPlayingVideo(true);
            }}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="播放视频"
            style={({ pressed }) => [
              styles.videoPlayBtn,
              pressed && { opacity: 0.82, transform: [{ scale: 0.94 }] },
            ]}
          >
            <Ionicons name="play" size={30} color={AppTheme.accentWarm} style={{ marginLeft: 3 }} />
          </Pressable>
        </View>
      )}

      {/* 方案 B 精简控制层（置于 GestureDetector 外：顶部避让状态栏，底部仅控制条拦截 seek，主画面始终可滑卡） */}
      {isTop && asset.mediaType === 'video' && isPlayingVideo && (
        <DeckVideoInlineControls
          state={videoControlState}
          playerRef={videoPlayerRef}
          topInset={topOverlayInset + 10}
          leftInset={topOverlayLeftInset + 10}
          rightInset={topOverlayRightInset + 10}
          bottomInset={(edgeTapExclusions?.bottomExclusionH ?? 0) + 12}
        />
      )}
      </>
    );
  },
);

const styles = StyleSheet.create({
  cardStageWrap: {
    position: 'absolute',
    width: '100%',
    height: '100%',
  },
  card: {
    flex: 1,
    borderRadius: 18,
    overflow: 'hidden',
    backgroundColor: '#050608',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.12)',
  },
  cardBorderless: {
    borderRadius: 0,
    borderWidth: 0,
    borderColor: 'transparent',
  },
  rejectedDimScrim: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(10, 12, 18, 0.34)',
  },
  rejectedRedWash: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(220, 38, 38, 0.10)',
  },
  rejectedGlowOuter: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    borderRadius: 18,
    borderWidth: 28,
    borderColor: 'rgba(220, 38, 38, 0.08)',
  },
  rejectedGlowMid: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    borderRadius: 18,
    borderWidth: 14,
    borderColor: 'rgba(220, 38, 38, 0.16)',
  },
  rejectedGlowInner: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    borderRadius: 18,
    borderWidth: 7,
    borderColor: 'rgba(220, 38, 38, 0.28)',
  },
  rejectedPerimeterBorder: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    borderRadius: 18,
    borderWidth: 3.5,
    borderColor: '#EF4444',
  },
  rejectedOverlayBorderless: {
    borderRadius: 0,
  },
  rejectedStampOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    justifyContent: 'center',
    alignItems: 'center',
  },
  rejectedCornerAccent: {
    position: 'absolute',
    width: 26,
    height: 26,
    borderColor: 'rgba(239, 68, 68, 0.72)',
  },
  rejectedCornerTL: {
    top: 10,
    left: 10,
    borderTopWidth: 3,
    borderLeftWidth: 3,
  },
  rejectedCornerTR: {
    top: 10,
    right: 10,
    borderTopWidth: 3,
    borderRightWidth: 3,
  },
  rejectedCornerBL: {
    bottom: 10,
    left: 10,
    borderBottomWidth: 3,
    borderLeftWidth: 3,
  },
  rejectedCornerBR: {
    bottom: 10,
    right: 10,
    borderBottomWidth: 3,
    borderRightWidth: 3,
  },
  rejectedDiagonalStamp: {
    opacity: 0.26,
    transform: [{ rotate: '-18deg' }],
    padding: 4,
    borderWidth: 3,
    borderColor: '#EF4444',
    borderRadius: 10,
    backgroundColor: 'rgba(127, 29, 29, 0.18)',
  },
  rejectedDiagonalStampInner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderWidth: 1.5,
    borderColor: '#EF4444',
    borderRadius: 6,
    paddingHorizontal: 18,
    paddingVertical: 8,
  },
  rejectedDiagonalStampText: {
    color: '#EF4444',
    fontSize: 28,
    fontWeight: '900',
    letterSpacing: 3,
  },
  rejectedBannerCluster: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
  },
  reviewStatusBadgeDanger: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    borderWidth: 1,
    borderRadius: 7,
    paddingHorizontal: 9,
    paddingVertical: 4,
    shadowColor: '#000',
    shadowOpacity: 0.42,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
    elevation: 4,
  },
  reviewStatusBadgeDangerText: {
    fontSize: 12,
    fontWeight: '800',
    letterSpacing: 0.2,
  },
  rejectedActionPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.40)',
    backgroundColor: 'rgba(10, 12, 16, 0.92)',
    paddingHorizontal: 9,
    paddingVertical: 4,
    shadowColor: '#000',
    shadowOpacity: 0.36,
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 1 },
    elevation: 3,
  },
  rejectedActionPillPressed: {
    opacity: 0.78,
    backgroundColor: 'rgba(32, 37, 49, 0.96)',
  },
  rejectedPeekPillActive: {
    backgroundColor: AppTheme.accentWarm,
    borderColor: AppTheme.accentWarm,
  },
  rejectedActionPillText: {
    color: '#FFFFFF',
    fontSize: 11,
    fontWeight: '700',
  },
  rejectedPeekPillActiveText: {
    color: '#090D14',
    fontWeight: '800',
  },
  reviewStatusBadge: {
    backgroundColor: 'rgba(10, 12, 16, 0.90)',
    borderWidth: 1,
    borderRadius: 7,
    paddingHorizontal: 8,
    paddingVertical: 3.5,
    shadowColor: '#000',
    shadowOpacity: 0.32,
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 1 },
    elevation: 2,
  },
  reviewStatusBadgeText: {
    fontSize: 11,
    fontWeight: '800',
  },
  viewport: {
    flex: 1,
    width: '100%',
    height: '100%',
  },
  image: {
    width: '100%',
    height: '100%',
  },
  coverPlaceholderWrap: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: '#0D1017',
    paddingHorizontal: 28,
  },
  coverPlaceholderCard: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 26,
    paddingVertical: 22,
    borderRadius: 18,
    backgroundColor: '#131722',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.14)',
    maxWidth: 320,
    width: '100%',
  },
  coverPlaceholderTitle: {
    color: AppTheme.textPrimary,
    fontSize: 14,
    fontWeight: '700',
    textAlign: 'center',
  },
  coverPlaceholderMeta: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    fontVariant: ['tabular-nums'],
  },
  coverPlaceholderHint: {
    color: AppTheme.accentWarm,
    fontSize: 12,
    fontWeight: '600',
    textAlign: 'center',
  },
  externalOverlayCenter: {
    justifyContent: 'center',
    alignItems: 'center',
  },
  coverRetryPill: {
    marginTop: 170,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 13,
    paddingVertical: 7,
    borderRadius: 999,
    backgroundColor: 'rgba(24,29,40,0.9)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.22)',
  },
  coverRetryPillVideoOffset: {
    marginTop: 220,
  },
  coverRetryText: {
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '700',
  },
  videoPlayBtn: {
    width: 68,
    height: 68,
    borderRadius: 34,
    backgroundColor: 'rgba(10,13,20,0.8)',
    borderWidth: 1.5,
    borderColor: 'rgba(255,179,71,0.78)',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOpacity: 0.45,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
  },
  focusBox: {
    position: 'absolute',
    borderWidth: 1.5,
    borderColor: AppTheme.success,
    borderRadius: 4,
    alignItems: 'flex-start',
  },
  focusTag: {
    backgroundColor: AppTheme.success,
    color: '#052E16',
    fontSize: 8,
    fontWeight: '800',
    paddingHorizontal: 3,
    paddingVertical: 1,
  },
  faceCornerFrame: {
    position: 'absolute',
  },
  faceCornerTL: {
    position: 'absolute',
    top: 0,
    left: 0,
    width: 10,
    height: 10,
    borderTopWidth: 1.5,
    borderLeftWidth: 1.5,
    borderTopLeftRadius: 3,
  },
  faceCornerTR: {
    position: 'absolute',
    top: 0,
    right: 0,
    width: 10,
    height: 10,
    borderTopWidth: 1.5,
    borderRightWidth: 1.5,
    borderTopRightRadius: 3,
  },
  faceCornerBL: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    width: 10,
    height: 10,
    borderBottomWidth: 1.5,
    borderLeftWidth: 1.5,
    borderBottomLeftRadius: 3,
  },
  faceCornerBR: {
    position: 'absolute',
    bottom: 0,
    right: 0,
    width: 10,
    height: 10,
    borderBottomWidth: 1.5,
    borderRightWidth: 1.5,
    borderBottomRightRadius: 3,
  },
  topOverlay: {
    position: 'absolute',
    top: 10,
    left: 10,
    right: 10,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: 8,
  },
  badgeRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 5,
    flex: 1,
  },
  rightPills: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  badgeDark: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: 'rgba(10,12,16,0.88)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.22)',
    borderRadius: 7,
    paddingHorizontal: 7,
    paddingVertical: 3,
  },
  badgeDarkText: {
    color: AppTheme.textPrimary,
    fontSize: 10,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  badgeGoldOutline: {
    backgroundColor: 'rgba(10,12,16,0.88)',
    borderWidth: 1,
    borderColor: 'rgba(255,179,71,0.68)',
    borderRadius: 7,
    paddingHorizontal: 7,
    paddingVertical: 3,
  },
  badgeGoldText: {
    color: AppTheme.accentWarm,
    fontSize: 10,
    fontWeight: '700',
  },
  lockBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    backgroundColor: AppTheme.accentWarm,
    borderRadius: 7,
    paddingHorizontal: 7,
    paddingVertical: 3,
  },
  lockBadgeText: {
    color: '#090D14',
    fontSize: 10,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  resetZoomPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    backgroundColor: AppTheme.accentWarm,
    borderRadius: 7,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  manualZoomSplitPill: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 8,
    overflow: 'hidden',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,179,71,0.72)',
    backgroundColor: 'rgba(10,12,16,0.88)',
  },
  manualZoomLockSegment: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 7,
    paddingVertical: 4,
    backgroundColor: 'rgba(10,12,16,0.88)',
  },
  manualZoomLockSegmentActive: {
    backgroundColor: AppTheme.accentWarm,
  },
  manualZoomLockText: {
    color: AppTheme.accentWarm,
    fontSize: 10,
    fontWeight: '800',
  },
  manualZoomLockTextActive: {
    color: '#090D14',
  },
  manualZoomDivider: {
    width: StyleSheet.hairlineWidth,
    alignSelf: 'stretch',
    backgroundColor: 'rgba(9,13,20,0.28)',
  },
  manualZoomResetSegment: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 7,
    paddingVertical: 4,
    backgroundColor: AppTheme.accentWarm,
  },
  resetZoomText: {
    color: '#090D14',
    fontSize: 10,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  dragFeedbackOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    borderRadius: 18,
    borderWidth: 3,
  },
  stampPill: {
    position: 'absolute',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderWidth: 2,
    borderRadius: 999,
    paddingHorizontal: 18,
    paddingVertical: 10,
    backgroundColor: 'rgba(8,10,14,0.92)',
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.42,
    shadowRadius: 12,
    elevation: 10,
  },
  stampKeep: {
    top: 60,
    left: 20,
    backgroundColor: AppTheme.success,
    borderColor: 'rgba(255,255,255,0.48)',
  },
  stampTrash: {
    top: 60,
    right: 20,
    backgroundColor: '#DC2626',
    borderColor: 'rgba(255,255,255,0.48)',
  },
  stampPhoomTrash: {
    top: 22,
    alignSelf: 'center',
    backgroundColor: AppTheme.accentWarm,
    borderColor: 'rgba(255,255,255,0.48)',
  },
  stampFav: {
    bottom: 32,
    alignSelf: 'center',
    backgroundColor: AppTheme.accentWarm,
    borderColor: 'rgba(255,255,255,0.48)',
  },
  stampSkip: {
    top: 60,
    alignSelf: 'center',
    backgroundColor: AppTheme.accent,
    borderColor: 'rgba(255,255,255,0.48)',
  },
  stampBrowseLeft: {
    left: 20,
    top: '46%',
    backgroundColor: 'rgba(10,14,22,0.90)',
    borderColor: 'rgba(255,255,255,0.48)',
  },
  stampBrowseRight: {
    right: 20,
    top: '46%',
    backgroundColor: 'rgba(10,14,22,0.90)',
    borderColor: 'rgba(255,255,255,0.48)',
  },
  stampText: {
    fontSize: 19,
    fontWeight: '900',
    letterSpacing: 0.4,
  },
});
