/**
 * Phoom 风格四向滑卡组件（基于 Reanimated 4 + Gesture Handler）：
 * - 1.0x 态：左滑待删 / 右滑保留 / 上滑精选 / 下滑跳过
 * - 缩放态：支持双指自由捏合 (1x–5x)、触点坐标双击放大/复位、放大后单指边界内平移与一键重置
 * - 对焦点锁定：顶栏锁定放大倍率后切卡自动居中到 AF 对焦点
 */
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import React, { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { Dimensions, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  Extrapolation,
  interpolate,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { AppTheme } from '@/constants/theme';
import type { CullAsset, CullDecision } from '@/lib/photo-cull/types';
import {
  clampZoomPan,
  computeDoubleTapTransform,
  computeFocusPointTransform,
  computePinchTransform,
  DEFAULT_DOUBLE_TAP_ZOOM,
  MAX_ZOOM,
  MIN_ZOOM,
} from '@/lib/photo-cull/zoomMath';
import { formatBytes } from '@/lib/synology/formEncoding';

const { width: SCREEN_WIDTH, height: SCREEN_HEIGHT } = Dimensions.get('window');
const HORIZONTAL_THRESHOLD = SCREEN_WIDTH * 0.25;
const VERTICAL_THRESHOLD = 95;
const FLING_VELOCITY = 760;

export interface SwipeDeckCardHandle {
  triggerSwipe: (decision: CullDecision) => void;
}

interface Props {
  asset: CullAsset;
  isTop: boolean;
  zoomLocked: boolean;
  zoomScale: number;
  onSwipeDecision: (decision: CullDecision) => void;
}

export const SwipeDeckCard = React.forwardRef<SwipeDeckCardHandle, Props>(
  ({ asset, isTop, zoomLocked, zoomScale, onSwipeDecision }, ref) => {
    const translateX = useSharedValue(0);
    const translateY = useSharedValue(0);

    const scaleSV = useSharedValue(MIN_ZOOM);
    const panX = useSharedValue(0);
    const panY = useSharedValue(0);

    const viewportW = useSharedValue(SCREEN_WIDTH - 28);
    const viewportH = useSharedValue(SCREEN_HEIGHT * 0.58);
    const imgW = useSharedValue(asset.width || 1200);
    const imgH = useSharedValue(asset.height || 1600);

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

    const [displayZoom, setDisplayZoom] = useState(MIN_ZOOM);
    const prevAssetIdRef = useRef<string | null>(null);
    const onSwipeDecisionRef = useRef(onSwipeDecision);
    onSwipeDecisionRef.current = onSwipeDecision;

    const completeDecision = useCallback((decision: CullDecision) => {
      if (Platform.OS !== 'web') {
        void Haptics.impactAsync(
          decision === 'trash' || decision === 'favorite'
            ? Haptics.ImpactFeedbackStyle.Medium
            : Haptics.ImpactFeedbackStyle.Light,
        );
      }
      onSwipeDecisionRef.current(decision);
    }, []);

    useEffect(() => {
      const assetChanged = prevAssetIdRef.current !== asset.id;
      prevAssetIdRef.current = asset.id;

      if (assetChanged) {
        translateX.value = 0;
        translateY.value = 0;
        panMode.value = 0;
        isPinching.value = false;
        imgW.value = asset.width || 1200;
        imgH.value = asset.height || 1600;
      }

      if (zoomLocked) {
        const target = computeFocusPointTransform({
          targetZoomScale: zoomScale,
          focusX: asset.focusPoint?.x,
          focusY: asset.focusPoint?.y,
          viewportW: viewportW.value,
          viewportH: viewportH.value,
          imageW: asset.width || imgW.value,
          imageH: asset.height || imgH.value,
        });
        if (assetChanged) {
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
        if (assetChanged) {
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
      asset.focusPoint?.x,
      asset.focusPoint?.y,
      asset.height,
      asset.id,
      asset.width,
      imgH,
      imgW,
      isPinching,
      lastReportedZoomSV,
      panMode,
      panX,
      panY,
      scaleSV,
      translateX,
      translateY,
      viewportH,
      viewportW,
      zoomLocked,
      zoomScale,
    ]);

    const flyOut = useCallback(
      (decision: CullDecision) => {
        const targetX =
          decision === 'keep' ? SCREEN_WIDTH * 1.45 : decision === 'trash' ? -SCREEN_WIDTH * 1.45 : 0;
        const targetY =
          decision === 'favorite' ? -SCREEN_HEIGHT * 0.7 : decision === 'skip' ? SCREEN_HEIGHT * 0.7 : 0;

        translateX.value = withTiming(targetX, { duration: 220 });
        translateY.value = withTiming(targetY, { duration: 220 }, (finished) => {
          if (finished) runOnJS(completeDecision)(decision);
        });
      },
      [completeDecision, translateX, translateY],
    );

    useImperativeHandle(ref, () => ({ triggerSwipe: flyOut }), [flyOut]);

    const resetZoom = useCallback(() => {
      scaleSV.value = withTiming(MIN_ZOOM, { duration: 180 });
      panX.value = withTiming(0, { duration: 180 });
      panY.value = withTiming(0, { duration: 180 });
      lastReportedZoomSV.value = MIN_ZOOM;
      setDisplayZoom(MIN_ZOOM);
    }, [lastReportedZoomSV, panX, panY, scaleSV]);

    const pinchGesture = useMemo(
      () =>
        Gesture.Pinch()
          .enabled(isTop)
          .onStart((e) => {
            isPinching.value = true;
            if (panMode.value === 1) {
              translateX.value = withSpring(0, { damping: 18, stiffness: 220 });
              translateY.value = withSpring(0, { damping: 18, stiffness: 220 });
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
            );
            if (scaleSV.value > MAX_ZOOM) {
              scaleSV.value = withTiming(clampedScale, { duration: 180 });
            }
            panX.value = withTiming(clamped.panX, { duration: 150 });
            panY.value = withTiming(clamped.panY, { duration: 150 });
            lastReportedZoomSV.value = clampedScale;
            runOnJS(setDisplayZoom)(Number(clampedScale.toFixed(2)));
          }),
      [
        imgH,
        imgW,
        isPinching,
        isTop,
        lastReportedZoomSV,
        panMode,
        panX,
        panY,
        pinchFocalX0,
        pinchFocalY0,
        pinchStartPanX,
        pinchStartPanY,
        pinchStartScale,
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
          .minDistance(8)
          .onStart((e) => {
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
                translateX.value = withSpring(0, { damping: 18, stiffness: 220 });
                translateY.value = withSpring(0, { damping: 18, stiffness: 220 });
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
              );
              panX.value = clamped.panX;
              panY.value = clamped.panY;
              return;
            }

            if (panMode.value === 1) {
              translateX.value = e.translationX;
              translateY.value = e.translationY;
            }
          })
          .onEnd((e) => {
            if (panMode.value !== 1 || isPinching.value || scaleSV.value > 1.02) {
              if (translateX.value !== 0 || translateY.value !== 0) {
                translateX.value = withSpring(0, { damping: 18, stiffness: 220 });
                translateY.value = withSpring(0, { damping: 18, stiffness: 220 });
              }
              return;
            }

            const absX = Math.abs(e.translationX);
            const absY = Math.abs(e.translationY);

            if (
              absX >= absY &&
              (absX > HORIZONTAL_THRESHOLD || Math.abs(e.velocityX) > FLING_VELOCITY)
            ) {
              const decision: CullDecision = e.translationX > 0 ? 'keep' : 'trash';
              const outX = decision === 'keep' ? SCREEN_WIDTH * 1.45 : -SCREEN_WIDTH * 1.45;
              translateX.value = withTiming(outX, { duration: 200 }, (ok) => {
                if (ok) runOnJS(completeDecision)(decision);
              });
              return;
            }

            if (
              absY > absX &&
              (absY > VERTICAL_THRESHOLD || Math.abs(e.velocityY) > FLING_VELOCITY)
            ) {
              const decision: CullDecision = e.translationY < 0 ? 'favorite' : 'skip';
              const outY = decision === 'favorite' ? -SCREEN_HEIGHT * 0.7 : SCREEN_HEIGHT * 0.7;
              translateY.value = withTiming(outY, { duration: 200 }, (ok) => {
                if (ok) runOnJS(completeDecision)(decision);
              });
              return;
            }

            translateX.value = withSpring(0, { damping: 18, stiffness: 220 });
            translateY.value = withSpring(0, { damping: 18, stiffness: 220 });
          })
          .onFinalize(() => {
            panMode.value = 0;
          }),
      [
        completeDecision,
        imgH,
        imgW,
        isPinching,
        isTop,
        panMode,
        panStartX,
        panStartY,
        panX,
        panY,
        scaleSV,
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
          .maxDuration(250)
          .maxDistance(24)
          .onEnd((e) => {
            const target = computeDoubleTapTransform({
              currentScale: scaleSV.value,
              targetZoomScale: zoomLocked ? Math.max(2, zoomScale) : DEFAULT_DOUBLE_TAP_ZOOM,
              tapX: e.x,
              tapY: e.y,
              viewportW: viewportW.value,
              viewportH: viewportH.value,
              imageW: imgW.value,
              imageH: imgH.value,
            });
            scaleSV.value = withTiming(target.scale, { duration: 220 });
            panX.value = withTiming(target.panX, { duration: 220 });
            panY.value = withTiming(target.panY, { duration: 220 });
            lastReportedZoomSV.value = target.scale;
            runOnJS(setDisplayZoom)(Number(target.scale.toFixed(2)));
          }),
      [imgH, imgW, isTop, lastReportedZoomSV, panX, panY, scaleSV, viewportH, viewportW, zoomLocked, zoomScale],
    );

    const composedGesture = useMemo(
      () => Gesture.Simultaneous(pinchGesture, panGesture, doubleTap),
      [doubleTap, panGesture, pinchGesture],
    );

    const cardAnimStyle = useAnimatedStyle(() => {
      const rotateDeg = interpolate(
        translateX.value,
        [-SCREEN_WIDTH, 0, SCREEN_WIDTH],
        [-14, 0, 14],
        Extrapolation.CLAMP,
      );
      return {
        transform: [
          { translateX: translateX.value },
          { translateY: translateY.value },
          { rotate: `${rotateDeg}deg` },
          { scale: isTop ? 1 : 0.95 },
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

    const keepStampStyle = useAnimatedStyle(() => ({
      opacity: interpolate(translateX.value, [20, HORIZONTAL_THRESHOLD], [0, 1], Extrapolation.CLAMP),
    }));
    const trashStampStyle = useAnimatedStyle(() => ({
      opacity: interpolate(translateX.value, [-HORIZONTAL_THRESHOLD, -20], [1, 0], Extrapolation.CLAMP),
    }));
    const favStampStyle = useAnimatedStyle(() => ({
      opacity: interpolate(translateY.value, [-VERTICAL_THRESHOLD, -20], [1, 0], Extrapolation.CLAMP),
    }));
    const skipStampStyle = useAnimatedStyle(() => ({
      opacity: interpolate(translateY.value, [20, VERTICAL_THRESHOLD], [0, 1], Extrapolation.CLAMP),
    }));

    return (
      <GestureDetector gesture={composedGesture}>
        <Animated.View
          onLayout={(e) => {
            const { width, height } = e.nativeEvent.layout;
            if (width > 0 && height > 0) {
              viewportW.value = width;
              viewportH.value = height;
            }
          }}
          style={[styles.card, cardAnimStyle, !isTop && styles.backCard]}
        >
          <Animated.View style={[styles.viewport, viewportAnimStyle]}>
            <Image
              source={{ uri: asset.uri }}
              style={styles.image}
              contentFit="contain"
              transition={120}
              onLoad={(e) => {
                const w = e.source?.width ?? 0;
                const h = e.source?.height ?? 0;
                if (w > 0 && h > 0) {
                  imgW.value = w;
                  imgH.value = h;
                  if (scaleSV.value > 1.02) {
                    const clamped = clampZoomPan(
                      panX.value,
                      panY.value,
                      scaleSV.value,
                      viewportW.value,
                      viewportH.value,
                      w,
                      h,
                    );
                    panX.value = clamped.panX;
                    panY.value = clamped.panY;
                  }
                }
              }}
            />
            {asset.focusPoint && (
              <View
                pointerEvents="none"
                style={[
                  styles.focusBox,
                  {
                    left: `${Math.max(4, Math.min(82, asset.focusPoint.x * 100 - 7))}%`,
                    top: `${Math.max(4, Math.min(82, asset.focusPoint.y * 100 - 7))}%`,
                  },
                ]}
              >
                <Text style={styles.focusTag}>AF</Text>
              </View>
            )}
          </Animated.View>

          <View style={styles.topOverlay}>
            <View style={styles.badgeRow}>
              {asset.sidecarBadges?.map((b) => (
                <View key={b} style={styles.badge}>
                  <Text style={styles.badgeText}>{b}</Text>
                </View>
              ))}
              {asset.mediaType === 'video' && (
                <View style={styles.badge}>
                  <Ionicons name="videocam" size={12} color={AppTheme.accent} />
                  <Text style={styles.badgeText}>视频</Text>
                </View>
              )}
              {asset.isScreenshot && (
                <View style={styles.badge}>
                  <Text style={styles.badgeText}>截图</Text>
                </View>
              )}
            </View>
            <View style={styles.rightPills}>
              {displayZoom > 1.05 && (
                <Pressable onPress={resetZoom} style={styles.resetZoomPill} hitSlop={6}>
                  <Ionicons name="contract-outline" size={12} color="#fff" />
                  <Text style={styles.resetZoomText}>重置 1x</Text>
                </Pressable>
              )}
              <View style={styles.sizePill}>
                <Text style={styles.sizeText}>{formatBytes(asset.fileSize)}</Text>
              </View>
            </View>
          </View>

          <View style={styles.bottomInfo}>
            <Text style={styles.filename} numberOfLines={1}>
              {asset.groupStem ? `${asset.groupStem} · ${asset.filename}` : asset.filename}
            </Text>
            <Text style={styles.subtitle} numberOfLines={1}>
              {asset.subtitle || '双指捏合或双击缩放 · 放大后单指平移'} ·{' '}
              {displayZoom > 1.05 ? `${displayZoom.toFixed(1)}x` : '1.0x'}
            </Text>
          </View>

          <Animated.View style={[styles.stamp, styles.stampKeep, keepStampStyle]} pointerEvents="none">
            <Text style={[styles.stampText, { color: AppTheme.success }]}>保留</Text>
          </Animated.View>
          <Animated.View style={[styles.stamp, styles.stampTrash, trashStampStyle]} pointerEvents="none">
            <Text style={[styles.stampText, { color: AppTheme.danger }]}>待删</Text>
          </Animated.View>
          <Animated.View style={[styles.stamp, styles.stampFav, favStampStyle]} pointerEvents="none">
            <Text style={[styles.stampText, { color: AppTheme.accentWarm }]}>精选 ★</Text>
          </Animated.View>
          <Animated.View style={[styles.stamp, styles.stampSkip, skipStampStyle]} pointerEvents="none">
            <Text style={[styles.stampText, { color: AppTheme.accent }]}>跳过</Text>
          </Animated.View>
        </Animated.View>
      </GestureDetector>
    );
  },
);

const styles = StyleSheet.create({
  card: {
    position: 'absolute',
    width: '100%',
    height: '100%',
    borderRadius: 20,
    overflow: 'hidden',
    backgroundColor: '#07090D',
    borderWidth: 1,
    borderColor: AppTheme.border,
  },
  backCard: {
    opacity: 0.65,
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
  focusBox: {
    position: 'absolute',
    width: '14%',
    aspectRatio: 1,
    borderWidth: 2,
    borderColor: AppTheme.success,
    borderRadius: 4,
    alignItems: 'flex-start',
  },
  focusTag: {
    backgroundColor: AppTheme.success,
    color: '#052E16',
    fontSize: 9,
    fontWeight: '800',
    paddingHorizontal: 3,
  },
  topOverlay: {
    position: 'absolute',
    top: 12,
    left: 12,
    right: 12,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  badgeRow: {
    flexDirection: 'row',
    gap: 6,
  },
  rightPills: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: 'rgba(77,163,255,0.22)',
    borderWidth: 1,
    borderColor: 'rgba(77,163,255,0.55)',
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  badgeText: {
    color: AppTheme.textPrimary,
    fontSize: 11,
    fontWeight: '700',
  },
  resetZoomPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: 'rgba(77,163,255,0.88)',
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  resetZoomText: {
    color: '#fff',
    fontSize: 11,
    fontWeight: '700',
  },
  sizePill: {
    backgroundColor: AppTheme.overlayButton,
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  sizeText: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontWeight: '600',
  },
  bottomInfo: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: 14,
    paddingVertical: 10,
    backgroundColor: AppTheme.overlayScrim,
  },
  filename: {
    color: AppTheme.textPrimary,
    fontSize: 14,
    fontWeight: '700',
  },
  subtitle: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    marginTop: 2,
  },
  stamp: {
    position: 'absolute',
    borderWidth: 3,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 5,
    backgroundColor: AppTheme.overlayScrim,
  },
  stampKeep: {
    top: 52,
    left: 20,
    borderColor: AppTheme.success,
    transform: [{ rotate: '-10deg' }],
  },
  stampTrash: {
    top: 52,
    right: 20,
    borderColor: AppTheme.danger,
    transform: [{ rotate: '10deg' }],
  },
  stampFav: {
    bottom: 74,
    alignSelf: 'center',
    borderColor: AppTheme.accentWarm,
  },
  stampSkip: {
    top: 52,
    alignSelf: 'center',
    borderColor: AppTheme.accent,
  },
  stampText: {
    fontSize: 20,
    fontWeight: '800',
  },
});
