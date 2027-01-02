import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import Animated, {
  Extrapolation,
  interpolate,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';

import { AppTheme } from '@/constants/theme';
import {
  formatCompactSize,
  formatDurationSec,
  type AssetReviewBadge,
} from '@/lib/photo-cull/cullEngine';
import type { CullAsset, DetectedFace, ZoomLockMode } from '@/lib/photo-cull/types';
import { computeFittedImageSize } from '@/lib/photo-cull/zoomMath';

import {
  hasEffectiveCardAnnotation,
  resolveDeckSkipStampLabel,
  SKIP_STAMP_KEEP_MARKED_LABEL,
  SKIP_STAMP_UNMARKED_LABEL,
} from './deckCardPureModel';
import {
  deckCardStyles as styles,
  STAMP_REVEAL_START_PX,
  VERTICAL_THRESHOLD,
} from './deckCardStyles';

export {
  hasEffectiveCardAnnotation,
  resolveDeckSkipStampLabel,
  SKIP_STAMP_KEEP_MARKED_LABEL,
  SKIP_STAMP_UNMARKED_LABEL,
};

export interface DeckCardCoverPlaceholderProps {
  asset: CullAsset;
  extractingCover: boolean;
}

export function DeckCardCoverPlaceholder({
  asset,
  extractingCover,
}: DeckCardCoverPlaceholderProps) {
  const videoDurationText = asset.mediaType === 'video' ? formatDurationSec(asset.durationSec) : '';
  return (
    <View style={styles.coverPlaceholderWrap}>
      <View style={styles.coverPlaceholderCard}>
        <Ionicons
          name={asset.mediaType === 'video' ? 'videocam-outline' : 'image-outline'}
          size={40}
          color={asset.mediaType === 'video' ? AppTheme.accentWarm : AppTheme.textSecondary}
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
        {extractingCover ? (
          <ActivityIndicator
            size="small"
            color={AppTheme.accentWarm}
            style={{ marginTop: 4 }}
          />
        ) : null}
      </View>
    </View>
  );
}

export interface DeckCardViewportOverlaysProps {
  asset: CullAsset;
  isTop: boolean;
  detectedFaces: DetectedFace[];
  effectiveFit: 'contain' | 'cover';
  viewportSize: { w: number; h: number };
  loadedSize: { w: number; h: number };
}

export function DeckCardViewportOverlays({
  asset,
  isTop,
  detectedFaces,
  effectiveFit,
  viewportSize,
  loadedSize,
}: DeckCardViewportOverlaysProps) {
  const faceHintOpacity = useSharedValue(0);
  const flashedHintAssetRef = useRef<string | null>(null);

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

  return (
    <>
      {focusBoxStyle ? (
        <View pointerEvents="none" style={[styles.focusBox, focusBoxStyle]}>
          <Text style={styles.focusTag}>AF</Text>
        </View>
      ) : null}
      {faceHintBoxes.length > 0 ? (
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
                <View style={[styles.faceCornerTL, { borderColor: cornerColor }]} />
                <View style={[styles.faceCornerTR, { borderColor: cornerColor }]} />
                <View style={[styles.faceCornerBL, { borderColor: cornerColor }]} />
                <View style={[styles.faceCornerBR, { borderColor: cornerColor }]} />
              </View>
            );
          })}
        </Animated.View>
      ) : null}
    </>
  );
}

export interface DeckCardVisualOverlaysProps {
  asset: CullAsset;
  isTop: boolean;
  isBorderless: boolean;
  isPhoomUp: boolean;
  isPlayingVideo: boolean;
  horizontalThreshold: number;
  translateX: SharedValue<number>;
  translateY: SharedValue<number>;
  reviewBadge: AssetReviewBadge | null;
  hasEffectiveMark?: boolean;
  rejectVisualMode: 'border' | 'dim' | 'stamp';
  showCardBadges: boolean;
  topOverlayInset: number;
  topOverlayLeftInset: number;
  topOverlayRightInset: number;
  bottomOverlayInset: number;
  zoomLocked: boolean;
  zoomScale: number;
  zoomLockMode: ZoomLockMode;
  displayZoom: number;
  faceInspectActive: boolean;
  hasToggleManualZoomLock: boolean;
  onToggleManualZoomLockPress: () => void;
  onResetZoom: () => void;
  onUnmarkCurrent?: () => void;
}

export function DeckCardVisualOverlays({
  asset,
  isTop,
  isBorderless,
  isPhoomUp,
  isPlayingVideo,
  horizontalThreshold,
  translateX,
  translateY,
  reviewBadge,
  hasEffectiveMark,
  rejectVisualMode,
  showCardBadges,
  topOverlayInset,
  topOverlayLeftInset,
  topOverlayRightInset,
  bottomOverlayInset,
  zoomLocked,
  zoomScale,
  zoomLockMode,
  displayZoom,
  faceInspectActive,
  hasToggleManualZoomLock,
  onToggleManualZoomLockPress,
  onResetZoom,
  onUnmarkCurrent,
}: DeckCardVisualOverlaysProps) {
  const [peekingOriginal, setPeekingOriginal] = useState(false);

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

  const skipStampInput = useMemo(
    () => ({
      hasEffectiveMark,
      reviewBadge,
      assetRating: asset.rating,
    }),
    [asset.rating, hasEffectiveMark, reviewBadge],
  );
  const cardAlreadyMarked = useMemo(
    () => hasEffectiveCardAnnotation(skipStampInput),
    [skipStampInput],
  );
  const skipStampLabel = useMemo(
    () => resolveDeckSkipStampLabel(skipStampInput),
    [skipStampInput],
  );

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

  return (
    <>
      {/* 已淘汰视觉层（全卡无死角警示，不阻塞任何手势；按住原图时隐藏压暗/红晕/印章） */}
      {showDimEffects ? (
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
      ) : null}

      {showStampEffect && reviewBadge ? (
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
      ) : null}

      {showRejectedBorder ? (
        <View
          pointerEvents="none"
          style={[
            styles.rejectedPerimeterBorder,
            isBorderless && styles.rejectedOverlayBorderless,
          ]}
        />
      ) : null}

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
          {isRejectedCard && reviewBadge && reviewBadgeColors && !isPlayingVideo ? (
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
              {isTop && onUnmarkCurrent ? (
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
              ) : null}
              {canPeekOriginal ? (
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
              ) : null}
            </View>
          ) : null}

          {showCardBadges && !isPlayingVideo ? (
            <>
              {!isRejectedCard && reviewBadge && reviewBadgeColors ? (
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
              ) : null}
              {asset.mediaType === 'video' ? (
                <View pointerEvents="none" style={styles.badgeDark}>
                  <Ionicons name="videocam" size={11} color={AppTheme.accentWarm} />
                  <Text style={styles.badgeDarkText}>{videoDurationText || '视频'}</Text>
                </View>
              ) : null}
              {asset.isScreenshot ? (
                <View pointerEvents="none" style={styles.badgeDark}>
                  <Ionicons name="crop" size={11} color={AppTheme.accentWarm} />
                  <Text style={styles.badgeDarkText}>截图</Text>
                </View>
              ) : null}
              {asset.sidecarBadges?.map((b) => (
                <View key={b} pointerEvents="none" style={styles.badgeGoldOutline}>
                  <Text style={styles.badgeGoldText}>{b}</Text>
                </View>
              ))}
              {!reviewBadge && typeof asset.rating === 'number' && asset.rating > 0 ? (
                <View pointerEvents="none" style={styles.badgeDark}>
                  <Ionicons name="star" size={10} color={AppTheme.accentWarm} />
                  <Text style={styles.badgeDarkText}>{asset.rating}</Text>
                </View>
              ) : null}
            </>
          ) : null}
        </View>

        <View style={styles.rightPills}>
          {zoomLocked &&
          !(
            displayZoom > 1.05 &&
            !faceInspectActive &&
            hasToggleManualZoomLock &&
            zoomLockMode !== 'face_track'
          ) ? (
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
          ) : null}
          {displayZoom > 1.05 && !faceInspectActive ? (
            hasToggleManualZoomLock ? (
              <View style={styles.manualZoomSplitPill}>
                {(() => {
                  const isManualLocked = zoomLocked && zoomLockMode !== 'face_track';
                  return (
                    <Pressable
                      onPress={onToggleManualZoomLockPress}
                      style={[
                        styles.manualZoomLockSegment,
                        isManualLocked && styles.manualZoomLockSegmentActive,
                      ]}
                      hitSlop={6}
                      accessibilityRole="button"
                      accessibilityLabel={
                        isManualLocked
                          ? '已锁同位，点击切换为智能同位'
                          : '智能同位，点击锁定同位倍率'
                      }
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
                  onPress={onResetZoom}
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
              <Pressable onPress={onResetZoom} style={styles.resetZoomPill} hitSlop={8}>
                <Ionicons name="contract-outline" size={11} color="#090D14" />
                <Text style={styles.resetZoomText}>{displayZoom.toFixed(1)}x · 还原</Text>
              </Pressable>
            )
          ) : displayZoom > 1.05 && faceInspectActive ? (
            <Pressable onPress={onResetZoom} style={styles.resetZoomPill} hitSlop={8}>
              <Ionicons name="contract-outline" size={11} color="#090D14" />
              <Text style={styles.resetZoomText}>{displayZoom.toFixed(1)}x · 重置</Text>
            </Pressable>
          ) : null}
        </View>
      </View>

      {/* 拖拽方向反馈色罩与发光边框 */}
      <Animated.View
        pointerEvents="none"
        style={[
          styles.dragFeedbackOverlay,
          isBorderless && styles.rejectedOverlayBorderless,
          dragFeedbackOverlayStyle,
        ]}
      />

      {/* 6 向拖拽实时浮标印章 */}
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
        <Ionicons
          name={cardAlreadyMarked ? 'checkmark-circle' : 'arrow-down-circle'}
          size={23}
          color={AppTheme.textOnBright}
        />
        <Text
          style={[styles.stampText, { color: AppTheme.textOnBright }]}
          numberOfLines={1}
        >
          {skipStampLabel}
        </Text>
      </Animated.View>

      <Animated.View
        style={[styles.stampPill, styles.stampBrowseLeft, browsePrevStyle]}
        pointerEvents="none"
      >
        <Ionicons name="chevron-back" size={20} color={AppTheme.textPrimary} />
        <Text style={[styles.stampText, { color: AppTheme.textPrimary }]}>上一张</Text>
      </Animated.View>

      <Animated.View
        style={[styles.stampPill, styles.stampBrowseRight, browseNextStyle]}
        pointerEvents="none"
      >
        <Text style={[styles.stampText, { color: AppTheme.textPrimary }]}>下一张</Text>
        <Ionicons name="chevron-forward" size={20} color={AppTheme.textPrimary} />
      </Animated.View>
    </>
  );
}

export interface DeckCardExternalOverlaysProps {
  asset: CullAsset;
  isTop: boolean;
  stageSideInset: number;
  showCoverPlaceholder: boolean;
  extractingCover: boolean;
  isPlayingVideo: boolean;
  onRetryCover: () => void;
  onStartPlayVideo: () => void;
}

export function DeckCardExternalOverlays({
  asset,
  isTop,
  stageSideInset,
  showCoverPlaceholder,
  extractingCover,
  isPlayingVideo,
  onRetryCover,
  onStartPlayVideo,
}: DeckCardExternalOverlaysProps) {
  return (
    <>
      {isTop && showCoverPlaceholder && !extractingCover && !isPlayingVideo ? (
        <View
          pointerEvents="box-none"
          style={[
            styles.cardStageWrap,
            { paddingHorizontal: stageSideInset },
            styles.externalOverlayCenter,
          ]}
        >
          <Pressable
            onPress={onRetryCover}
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
      ) : null}

      {isTop && asset.mediaType === 'video' && !isPlayingVideo ? (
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
              onStartPlayVideo();
            }}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="播放视频"
            style={({ pressed }) => [
              styles.videoPlayBtn,
              pressed && { opacity: 0.82, transform: [{ scale: 0.94 }] },
            ]}
          >
            <Ionicons
              name="play"
              size={30}
              color={AppTheme.accentWarm}
              style={{ marginLeft: 3 }}
            />
          </Pressable>
        </View>
      ) : null}
    </>
  );
}
