/**
 * 画布右下角内侧悬浮验脸胶囊（挂载在 SwipeDeckCard GestureDetector 上方的兄弟层）：
 * - 外层 `pointerEvents="box-none"`，胶囊原生视图直接消费点击，绝不穿透触发卡片右边缘 26% 翻页手势；
 * - 拖拽卡片（|dragX| > 18 || |dragY| > 18）时平滑淡出，不遮挡飞卡或画面主体；
 * - 支持三态展示：1x 待检态（含闭眼暖色警示点）、巡检态主热区循环切脸 + 右侧独立 [×] 一键还原 1x。
 */
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import React, { useEffect } from 'react';
import { ActivityIndicator, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, {
  useAnimatedProps,
  useAnimatedStyle,
  useSharedValue,
  withSequence,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';

import { AppTheme } from '@/constants/theme';
import { resolveFaceInspectPillModel } from '@/lib/photo-cull/cullEngine';
import type { DetectedFace } from '@/lib/photo-cull/types';

interface Props {
  faces: readonly DetectedFace[];
  inspectActive: boolean;
  activeFaceIndex: number;
  faceTrackLocked?: boolean;
  detecting?: boolean;
  pendingLatch?: boolean;
  coarseOnly?: boolean;
  dragX: SharedValue<number>;
  dragY: SharedValue<number>;
  onPressMain: () => void;
  onPressClose: () => void;
  onRecenterCurrentFace?: () => void;
  onToggleFaceTrackLock?: () => void;
}

export function FaceInspectFloatingPill({
  faces,
  inspectActive,
  activeFaceIndex,
  faceTrackLocked = false,
  detecting = false,
  pendingLatch = false,
  coarseOnly = false,
  dragX,
  dragY,
  onPressMain,
  onPressClose,
  onRecenterCurrentFace,
  onToggleFaceTrackLock,
}: Props) {
  const model = resolveFaceInspectPillModel({
    faces,
    inspectActive,
    activeFaceIndex,
    faceTrackLocked,
    detecting,
    pendingLatch,
    coarseOnly,
  });

  const pulseScale = useSharedValue(1);

  useEffect(() => {
    if (!model.visible) return;
    pulseScale.value = withSequence(
      withTiming(1.06, { duration: 70 }),
      withTiming(1, { duration: 120 }),
    );
  }, [activeFaceIndex, inspectActive, model.visible, pulseScale]);

  const wrapperAnimStyle = useAnimatedStyle(() => {
    const dragging = Math.abs(dragX.value) > 18 || Math.abs(dragY.value) > 18;
    return {
      opacity: withTiming(dragging ? 0 : 1, { duration: 110 }),
      transform: [{ scale: pulseScale.value }],
    };
  });

  const wrapperAnimatedProps = useAnimatedProps(() => {
    const dragging = Math.abs(dragX.value) > 18 || Math.abs(dragY.value) > 18;
    return {
      pointerEvents: (dragging ? 'none' : 'box-none') as 'none' | 'box-none',
    };
  });

  if (!model.visible) {
    return null;
  }

  const isSingleFaceInspect = inspectActive && !model.isDetecting && faces.length <= 1;

  return (
    <View style={styles.overlayRoot} pointerEvents="box-none">
      <Animated.View
        animatedProps={wrapperAnimatedProps}
        style={[styles.pillAnchor, wrapperAnimStyle]}
      >
        <View
          style={[
            styles.pillContainer,
            model.isDetecting && styles.pillContainerDetecting,
            inspectActive && styles.pillContainerInspect,
            model.hasBlinkWarning && styles.pillContainerBlink,
          ]}
        >
          <Pressable
            onPress={() => {
              if (Platform.OS !== 'web') {
                void Haptics.selectionAsync();
              }
              if (isSingleFaceInspect && onRecenterCurrentFace) {
                onRecenterCurrentFace();
              } else {
                onPressMain();
              }
            }}
            hitSlop={{ top: 6, bottom: 6, left: 6, right: model.showCloseButton ? 2 : 6 }}
            accessibilityRole="button"
            accessibilityLabel={
              model.isPendingLatch
                ? '人脸识别中，已预约自动聚焦'
                : model.isDetecting
                  ? '正在识脸…'
                  : isSingleFaceInspect
                    ? `当前仅 1 张人脸（${model.mainLabel}），点此重新居中对焦；点右侧关闭按钮退出并还原 1x`
                    : inspectActive
                      ? `当前人脸 ${model.mainLabel}，点此切换下一张人脸`
                      : `验脸：${model.mainLabel}`
            }
            style={({ pressed }) => [
              styles.mainTouchArea,
              pressed && { opacity: 0.78 },
            ]}
          >
            {model.isDetecting ? (
              model.isPendingLatch ? (
                <Ionicons name="hourglass-outline" size={13} color={AppTheme.accent} />
              ) : (
                <ActivityIndicator
                  size="small"
                  color={AppTheme.accent}
                  style={styles.detectingSpinner}
                />
              )
            ) : (
              <Text style={styles.emojiIcon}>🙂</Text>
            )}
            {model.hasBlinkWarning && <View style={styles.blinkDot} />}
            <Text
              style={[
                styles.mainText,
                model.isDetecting && { color: AppTheme.accent },
                model.hasBlinkWarning && { color: AppTheme.accentWarm },
              ]}
              numberOfLines={1}
            >
              {model.mainLabel}
            </Text>
            {model.showNextChevron && (
              <Ionicons
                name="caret-forward"
                size={11}
                color={model.hasBlinkWarning ? AppTheme.accentWarm : AppTheme.textSecondary}
              />
            )}
          </Pressable>

          {inspectActive && onToggleFaceTrackLock && (
            <>
              <View style={styles.divider} />
              <Pressable
                onPress={() => {
                  if (Platform.OS !== 'web') {
                    void Haptics.selectionAsync();
                  }
                  onToggleFaceTrackLock();
                }}
                hitSlop={{ top: 6, bottom: 6, left: 2, right: 2 }}
                accessibilityRole="button"
                accessibilityLabel={
                  model.faceTrackLocked ? '解除跨图追脸锁' : '开启跨图追脸锁'
                }
                style={({ pressed }) => [
                  styles.trackLockTouchArea,
                  model.faceTrackLocked && styles.trackLockTouchAreaActive,
                  pressed && { opacity: 0.75 },
                ]}
              >
                <Ionicons
                  name={model.faceTrackLocked ? 'lock-closed' : 'lock-open-outline'}
                  size={12}
                  color={model.faceTrackLocked ? '#090D14' : AppTheme.accentWarm}
                />
                <Text
                  style={[
                    styles.trackLockText,
                    model.faceTrackLocked && { color: '#090D14' },
                  ]}
                >
                  追脸
                </Text>
              </Pressable>
            </>
          )}

          {model.showCloseButton && (
            <>
              <View style={styles.divider} />
              <Pressable
                onPress={() => {
                  if (Platform.OS !== 'web') {
                    void Haptics.selectionAsync();
                  }
                  onPressClose();
                }}
                hitSlop={{ top: 6, bottom: 6, left: 2, right: 6 }}
                accessibilityRole="button"
                accessibilityLabel="退出验脸巡检并还原 1x 全图"
                style={({ pressed }) => [
                  styles.closeTouchArea,
                  pressed && { opacity: 0.75 },
                ]}
              >
                <Text style={styles.closeScaleHint}>1x</Text>
                <Ionicons name="close" size={14} color={AppTheme.textPrimary} />
              </Pressable>
            </>
          )}
        </View>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  overlayRoot: {
    ...StyleSheet.absoluteFill,
  },
  pillAnchor: {
    position: 'absolute',
    right: 18,
    bottom: 12,
  },
  pillContainer: {
    height: 37,
    borderRadius: 999,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(10, 12, 18, 0.88)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.24)',
    shadowColor: '#000',
    shadowOpacity: 0.4,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 3 },
  },
  pillContainerInspect: {
    borderColor: 'rgba(77, 163, 255, 0.72)',
    backgroundColor: 'rgba(12, 16, 26, 0.94)',
  },
  pillContainerDetecting: {
    borderColor: 'rgba(77, 163, 255, 0.52)',
    backgroundColor: 'rgba(12, 16, 26, 0.9)',
  },
  pillContainerBlink: {
    borderColor: 'rgba(255, 179, 71, 0.82)',
    backgroundColor: 'rgba(24, 17, 10, 0.94)',
  },
  mainTouchArea: {
    height: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 12,
  },
  detectingSpinner: {
    width: 14,
    height: 14,
    transform: [{ scale: 0.72 }],
  },
  emojiIcon: {
    fontSize: 13,
  },
  blinkDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: AppTheme.accentWarm,
  },
  mainText: {
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  divider: {
    width: StyleSheet.hairlineWidth,
    height: 18,
    backgroundColor: 'rgba(255, 255, 255, 0.2)',
  },
  trackLockTouchArea: {
    height: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 9,
  },
  trackLockTouchAreaActive: {
    backgroundColor: AppTheme.accentWarm,
  },
  trackLockText: {
    color: AppTheme.accentWarm,
    fontSize: 11,
    fontWeight: '800',
  },
  closeTouchArea: {
    height: '100%',
    minWidth: 42,
    paddingHorizontal: 9,
    flexDirection: 'row',
    gap: 2,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255, 255, 255, 0.08)',
    borderTopRightRadius: 999,
    borderBottomRightRadius: 999,
  },
  closeScaleHint: {
    color: AppTheme.textSecondary,
    fontSize: 10,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
});
