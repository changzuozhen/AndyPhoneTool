/**
 * Phoom 风格四向滑卡组件（基于 Reanimated 4 + Gesture Handler）：
 * 左滑待删 / 右滑保留 / 上滑精选 / 下滑跳过 / 双击对焦点放大 2.4x + 绿框 AF 标记。
 */
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import React, { useEffect, useImperativeHandle, useState } from 'react';
import { Dimensions, Platform, StyleSheet, Text, View } from 'react-native';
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
    const [localZoomed, setLocalZoomed] = useState(false);

    useEffect(() => {
      translateX.value = 0;
      translateY.value = 0;
      setLocalZoomed(false);
    }, [asset.id, translateX, translateY]);

    const effectiveZoom = zoomLocked ? zoomScale : localZoomed ? 2.4 : 1;

    const completeDecision = (decision: CullDecision) => {
      if (Platform.OS !== 'web') {
        void Haptics.impactAsync(
          decision === 'trash' || decision === 'favorite'
            ? Haptics.ImpactFeedbackStyle.Medium
            : Haptics.ImpactFeedbackStyle.Light,
        );
      }
      onSwipeDecision(decision);
    };

    const flyOut = (decision: CullDecision) => {
      const targetX =
        decision === 'keep' ? SCREEN_WIDTH * 1.45 : decision === 'trash' ? -SCREEN_WIDTH * 1.45 : 0;
      const targetY =
        decision === 'favorite' ? -SCREEN_HEIGHT * 0.7 : decision === 'skip' ? SCREEN_HEIGHT * 0.7 : 0;

      translateX.value = withTiming(targetX, { duration: 220 });
      translateY.value = withTiming(targetY, { duration: 220 }, (finished) => {
        if (finished) runOnJS(completeDecision)(decision);
      });
    };

    useImperativeHandle(ref, () => ({ triggerSwipe: flyOut }));

    const panGesture = Gesture.Pan()
      .enabled(isTop)
      .onUpdate((e) => {
        translateX.value = e.translationX;
        translateY.value = e.translationY;
      })
      .onEnd((e) => {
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
      });

    const toggleLocalZoom = () => setLocalZoomed((prev) => !prev);
    const doubleTap = Gesture.Tap()
      .enabled(isTop)
      .numberOfTaps(2)
      .onEnd(() => runOnJS(toggleLocalZoom)());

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

    const fx = asset.focusPoint?.x ?? 0.5;
    const fy = asset.focusPoint?.y ?? 0.5;
    const zoomOffsetX = effectiveZoom > 1 ? (0.5 - fx) * 180 : 0;
    const zoomOffsetY = effectiveZoom > 1 ? (0.5 - fy) * 240 : 0;

    return (
      <GestureDetector gesture={Gesture.Simultaneous(panGesture, doubleTap)}>
        <Animated.View style={[styles.card, cardAnimStyle, !isTop && styles.backCard]}>
          <View
            style={[
              styles.viewport,
              {
                transform: [
                  { scale: effectiveZoom },
                  { translateX: zoomOffsetX },
                  { translateY: zoomOffsetY },
                ],
              },
            ]}
          >
            <Image source={{ uri: asset.uri }} style={styles.image} contentFit="contain" transition={120} />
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
          </View>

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
            <View style={styles.sizePill}>
              <Text style={styles.sizeText}>{formatBytes(asset.fileSize)}</Text>
            </View>
          </View>

          <View style={styles.bottomInfo}>
            <Text style={styles.filename} numberOfLines={1}>
              {asset.groupStem ? `${asset.groupStem} · ${asset.filename}` : asset.filename}
            </Text>
            <Text style={styles.subtitle} numberOfLines={1}>
              {asset.subtitle || '双击对焦点放大 2.4x'} · {effectiveZoom > 1 ? `${effectiveZoom.toFixed(1)}x` : '1.0x'}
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
