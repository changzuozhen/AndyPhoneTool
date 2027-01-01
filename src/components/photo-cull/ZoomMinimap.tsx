/**
 * 暗房 Navigator 质感原生 Liquid Glass 悬浮缩放定位小地图：
 * - UI 线程实时计算可视窗口矩形与四周轻暗化遮罩（零 JS 往返）
 * - 支持单击瞬移、拖拽框体实时联动主图、双击或右上角 `1x` 微标一键还原
 * - 叠加归一化人脸定位微点（当前人脸放大为琥珀金圆点）
 * - 严避 `GlassView.swift` 初始 `opacity: 0` 挂载陷阱
 */
import { Image } from 'expo-image';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  runOnJS,
  useAnimatedProps,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';

import { LiquidGlassSurface } from '@/components/ui/LiquidGlassSurface';
import { AppTheme } from '@/constants/theme';
import type { DetectedFace } from '@/lib/photo-cull/types';
import {
  clampValue,
  clampZoomPan,
  computeFittedImageSize,
  DOUBLE_TAP_MAX_DELAY_MS,
} from '@/lib/photo-cull/zoomMath';
import { resolveImageViewCachePolicy } from '@/lib/storage/storagePolicy';

const MINIMAP_BEZEL = 2;
const MINIMAP_RADIUS = 10;
const MINIMAP_INNER_RADIUS = 8;
const SCRIM_COLOR = 'rgba(4, 6, 10, 0.5)';

export interface ZoomMinimapProps {
  uri: string;
  imageW: number;
  imageH: number;
  viewportW: number;
  viewportH: number;
  fitMode: 'contain' | 'cover';
  width: number;
  height: number;
  zoomSV: SharedValue<number>;
  panXSV: SharedValue<number>;
  panYSV: SharedValue<number>;
  faces?: DetectedFace[];
  activeFaceIndex?: number;
  visible: boolean;
  overlapsPhoto?: boolean;
  onRequestPan: (targetPanX: number, targetPanY: number, currentScale: number) => void;
  onRequestResetZoom: () => void;
}

interface MinimapRect {
  left: number;
  top: number;
  boxW: number;
  boxH: number;
}

function computeViewportBoxInThumb(
  scale: number,
  panX: number,
  panY: number,
  viewportW: number,
  viewportH: number,
  imageW: number,
  imageH: number,
  fitMode: 'contain' | 'cover',
  thumbW: number,
  thumbH: number,
  thumbOffsetX: number,
  thumbOffsetY: number,
): MinimapRect {
  'worklet';
  const safeScale = Math.max(1, scale);
  const { fitW, fitH } = computeFittedImageSize(
    viewportW,
    viewportH,
    imageW,
    imageH,
    fitMode,
  );
  const scaledW = Math.max(1, fitW * safeScale);
  const scaledH = Math.max(1, fitH * safeScale);
  const visW = Math.min(1, Math.max(0.02, viewportW / scaledW));
  const visH = Math.min(1, Math.max(0.02, viewportH / scaledH));
  const cx = 0.5 - panX / scaledW;
  const cy = 0.5 - panY / scaledH;
  const normLeft = clampValue(cx - visW / 2, 0, Math.max(0, 1 - visW));
  const normTop = clampValue(cy - visH / 2, 0, Math.max(0, 1 - visH));
  return {
    left: thumbOffsetX + normLeft * thumbW,
    top: thumbOffsetY + normTop * thumbH,
    boxW: Math.max(6, visW * thumbW),
    boxH: Math.max(6, visH * thumbH),
  };
}

function computeMinimapPanTarget(
  localX: number,
  localY: number,
  scale: number,
  thumbW: number,
  thumbH: number,
  thumbOffsetX: number,
  thumbOffsetY: number,
  viewportW: number,
  viewportH: number,
  imageW: number,
  imageH: number,
  fitMode: 'contain' | 'cover',
): { panX: number; panY: number; scale: number } {
  'worklet';
  const safeScale = Math.max(1, scale);
  const normX = clampValue(
    (localX - MINIMAP_BEZEL - thumbOffsetX) / Math.max(1, thumbW),
    0,
    1,
  );
  const normY = clampValue(
    (localY - MINIMAP_BEZEL - thumbOffsetY) / Math.max(1, thumbH),
    0,
    1,
  );
  const { fitW, fitH } = computeFittedImageSize(
    viewportW,
    viewportH,
    imageW,
    imageH,
    fitMode,
  );
  const rawPanX = (0.5 - normX) * fitW * safeScale;
  const rawPanY = (0.5 - normY) * fitH * safeScale;
  const clamped = clampZoomPan(
    rawPanX,
    rawPanY,
    safeScale,
    viewportW,
    viewportH,
    imageW,
    imageH,
    fitMode,
  );
  return { panX: clamped.panX, panY: clamped.panY, scale: safeScale };
}

export function ZoomMinimap({
  uri,
  imageW,
  imageH,
  viewportW,
  viewportH,
  fitMode,
  width,
  height,
  zoomSV,
  panXSV,
  panYSV,
  faces,
  activeFaceIndex = -1,
  visible,
  overlapsPhoto = true,
  onRequestPan,
  onRequestResetZoom,
}: ZoomMinimapProps): React.JSX.Element | null {
  // 首次 visible 为 true 才挂载 GlassView，确保初始挂载有效 opacity === 1，避免 GlassView.swift 跳过 UIGlassEffect 安装
  const [hasBeenVisible, setHasBeenVisible] = useState(visible);

  useEffect(() => {
    if (visible && !hasBeenVisible) {
      setHasBeenVisible(true);
    }
  }, [hasBeenVisible, visible]);

  const containerOpacity = useSharedValue(1);
  const interactingSV = useSharedValue(0);
  const visibleSV = useSharedValue(visible);

  useEffect(() => {
    visibleSV.value = visible;
    if (!hasBeenVisible) {
      return;
    }
    containerOpacity.value = withTiming(visible ? 1 : 0, { duration: 140 });
  }, [containerOpacity, hasBeenVisible, visible, visibleSV]);

  const safeWidth = Math.max(1, width);
  const safeHeight = Math.max(1, height);
  const innerW = Math.max(1, safeWidth - MINIMAP_BEZEL * 2);
  const innerH = Math.max(1, safeHeight - MINIMAP_BEZEL * 2);

  const thumbMetrics = useMemo(() => {
    const { fitW, fitH } = computeFittedImageSize(innerW, innerH, imageW, imageH, 'contain');
    return {
      thumbW: fitW,
      thumbH: fitH,
      thumbOffsetX: (innerW - fitW) / 2,
      thumbOffsetY: (innerH - fitH) / 2,
    };
  }, [imageH, imageW, innerH, innerW]);

  const { thumbW, thumbH, thumbOffsetX, thumbOffsetY } = thumbMetrics;

  const onRequestPanRef = useRef(onRequestPan);
  onRequestPanRef.current = onRequestPan;
  const onRequestResetZoomRef = useRef(onRequestResetZoom);
  onRequestResetZoomRef.current = onRequestResetZoom;

  const dispatchPan = useCallback((targetPanX: number, targetPanY: number, currentScale: number) => {
    onRequestPanRef.current(targetPanX, targetPanY, currentScale);
  }, []);

  const dispatchResetZoom = useCallback(() => {
    onRequestResetZoomRef.current();
  }, []);

  const composedGesture = useMemo(() => {
    const panGesture = Gesture.Pan()
      .minDistance(3)
      .shouldCancelWhenOutside(false)
      .onStart((e) => {
        interactingSV.value = withTiming(1, { duration: 90 });
        if (!visibleSV.value) {
          return;
        }
        const target = computeMinimapPanTarget(
          e.x,
          e.y,
          zoomSV.value,
          thumbW,
          thumbH,
          thumbOffsetX,
          thumbOffsetY,
          viewportW,
          viewportH,
          imageW,
          imageH,
          fitMode,
        );
        runOnJS(dispatchPan)(target.panX, target.panY, target.scale);
      })
      .onUpdate((e) => {
        if (!visibleSV.value) {
          return;
        }
        const target = computeMinimapPanTarget(
          e.x,
          e.y,
          zoomSV.value,
          thumbW,
          thumbH,
          thumbOffsetX,
          thumbOffsetY,
          viewportW,
          viewportH,
          imageW,
          imageH,
          fitMode,
        );
        runOnJS(dispatchPan)(target.panX, target.panY, target.scale);
      })
      .onFinalize(() => {
        interactingSV.value = withTiming(0, { duration: 220 });
      });

    const doubleTap = Gesture.Tap()
      .numberOfTaps(2)
      .maxDelay(DOUBLE_TAP_MAX_DELAY_MS)
      .maxDuration(260)
      .maxDistance(16)
      .onEnd(() => {
        if (!visibleSV.value) {
          return;
        }
        runOnJS(dispatchResetZoom)();
      });

    const singleTap = Gesture.Tap()
      .numberOfTaps(1)
      .maxDuration(320)
      .maxDistance(12)
      .onStart(() => {
        interactingSV.value = withTiming(1, { duration: 80 });
      })
      .onEnd((e) => {
        if (!visibleSV.value) {
          return;
        }
        const target = computeMinimapPanTarget(
          e.x,
          e.y,
          zoomSV.value,
          thumbW,
          thumbH,
          thumbOffsetX,
          thumbOffsetY,
          viewportW,
          viewportH,
          imageW,
          imageH,
          fitMode,
        );
        runOnJS(dispatchPan)(target.panX, target.panY, target.scale);
      })
      .onFinalize(() => {
        interactingSV.value = withTiming(0, { duration: 240 });
      });

    return Gesture.Simultaneous(panGesture, Gesture.Exclusive(doubleTap, singleTap));
  }, [
    dispatchPan,
    dispatchResetZoom,
    fitMode,
    imageH,
    imageW,
    interactingSV,
    thumbH,
    thumbOffsetX,
    thumbOffsetY,
    thumbW,
    viewportH,
    viewportW,
    visibleSV,
    zoomSV,
  ]);

  const outerAnimStyle = useAnimatedStyle(() => ({
    opacity: containerOpacity.value,
  }));

  const viewportBoxAnimStyle = useAnimatedStyle(() => {
    const rect = computeViewportBoxInThumb(
      zoomSV.value,
      panXSV.value,
      panYSV.value,
      viewportW,
      viewportH,
      imageW,
      imageH,
      fitMode,
      thumbW,
      thumbH,
      thumbOffsetX,
      thumbOffsetY,
    );
    return {
      left: rect.left,
      top: rect.top,
      width: rect.boxW,
      height: rect.boxH,
    };
  }, [fitMode, imageH, imageW, panXSV, panYSV, thumbH, thumbOffsetX, thumbOffsetY, thumbW, viewportH, viewportW, zoomSV]);

  const topScrimAnimStyle = useAnimatedStyle(() => {
    const rect = computeViewportBoxInThumb(
      zoomSV.value,
      panXSV.value,
      panYSV.value,
      viewportW,
      viewportH,
      imageW,
      imageH,
      fitMode,
      thumbW,
      thumbH,
      thumbOffsetX,
      thumbOffsetY,
    );
    return {
      left: thumbOffsetX,
      top: thumbOffsetY,
      width: thumbW,
      height: Math.max(0, rect.top - thumbOffsetY),
    };
  }, [fitMode, imageH, imageW, panXSV, panYSV, thumbH, thumbOffsetX, thumbOffsetY, thumbW, viewportH, viewportW, zoomSV]);

  const bottomScrimAnimStyle = useAnimatedStyle(() => {
    const rect = computeViewportBoxInThumb(
      zoomSV.value,
      panXSV.value,
      panYSV.value,
      viewportW,
      viewportH,
      imageW,
      imageH,
      fitMode,
      thumbW,
      thumbH,
      thumbOffsetX,
      thumbOffsetY,
    );
    const boxBottom = rect.top + rect.boxH;
    const thumbBottom = thumbOffsetY + thumbH;
    return {
      left: thumbOffsetX,
      top: boxBottom,
      width: thumbW,
      height: Math.max(0, thumbBottom - boxBottom),
    };
  }, [fitMode, imageH, imageW, panXSV, panYSV, thumbH, thumbOffsetX, thumbOffsetY, thumbW, viewportH, viewportW, zoomSV]);

  const leftScrimAnimStyle = useAnimatedStyle(() => {
    const rect = computeViewportBoxInThumb(
      zoomSV.value,
      panXSV.value,
      panYSV.value,
      viewportW,
      viewportH,
      imageW,
      imageH,
      fitMode,
      thumbW,
      thumbH,
      thumbOffsetX,
      thumbOffsetY,
    );
    return {
      left: thumbOffsetX,
      top: rect.top,
      width: Math.max(0, rect.left - thumbOffsetX),
      height: rect.boxH,
    };
  }, [fitMode, imageH, imageW, panXSV, panYSV, thumbH, thumbOffsetX, thumbOffsetY, thumbW, viewportH, viewportW, zoomSV]);

  const rightScrimAnimStyle = useAnimatedStyle(() => {
    const rect = computeViewportBoxInThumb(
      zoomSV.value,
      panXSV.value,
      panYSV.value,
      viewportW,
      viewportH,
      imageW,
      imageH,
      fitMode,
      thumbW,
      thumbH,
      thumbOffsetX,
      thumbOffsetY,
    );
    const boxRight = rect.left + rect.boxW;
    const thumbRight = thumbOffsetX + thumbW;
    return {
      left: boxRight,
      top: rect.top,
      width: Math.max(0, thumbRight - boxRight),
      height: rect.boxH,
    };
  }, [fitMode, imageH, imageW, panXSV, panYSV, thumbH, thumbOffsetX, thumbOffsetY, thumbW, viewportH, viewportW, zoomSV]);

  const resetBadgeAnimStyle = useAnimatedStyle(() => {
    const zoomed = zoomSV.value > 1.05;
    return {
      opacity: zoomed ? (interactingSV.value > 0.1 ? 1 : 0.78) : 0,
    };
  }, [interactingSV, zoomSV]);

  const resetBadgeAnimatedProps = useAnimatedProps(() => {
    const zoomed = zoomSV.value > 1.05;
    return {
      pointerEvents: (zoomed ? 'auto' : 'none') as 'auto' | 'none',
    };
  }, [zoomSV]);

  const faceDots = useMemo(() => {
    if (!faces?.length) {
      return [];
    }
    return faces.map((face, idx) => {
      const isActive = idx === activeFaceIndex;
      const dotSize = isActive ? 6 : 4;
      const cx = thumbOffsetX + clampValue(face.center.x, 0, 1) * thumbW;
      const cy = thumbOffsetY + clampValue(face.center.y, 0, 1) * thumbH;
      return {
        key: `${face.index}-${idx}`,
        isActive,
        left: cx - dotSize / 2,
        top: cy - dotSize / 2,
        size: dotSize,
      };
    });
  }, [activeFaceIndex, faces, thumbH, thumbOffsetX, thumbOffsetY, thumbW]);

  if (!hasBeenVisible) {
    return null;
  }

  return (
    <Animated.View
      pointerEvents={visible ? 'auto' : 'none'}
      style={[
        styles.outerWrap,
        { width: safeWidth, height: safeHeight },
        outerAnimStyle,
      ]}
    >
      <LiquidGlassSurface
        overlapsPhoto={overlapsPhoto}
        borderRadius={MINIMAP_RADIUS}
        style={styles.glassSurface}
      >
        <GestureDetector gesture={composedGesture}>
          <View style={styles.gestureArea}>
            <View style={styles.innerClip}>
              <Image
                source={{ uri }}
                style={styles.thumbImage}
                contentFit="contain"
                cachePolicy={resolveImageViewCachePolicy(uri)}
                transition={0}
              />

              {/* 四周轻暗化遮罩，突出当前可视窗口 */}
              <Animated.View pointerEvents="none" style={[styles.scrim, topScrimAnimStyle]} />
              <Animated.View pointerEvents="none" style={[styles.scrim, bottomScrimAnimStyle]} />
              <Animated.View pointerEvents="none" style={[styles.scrim, leftScrimAnimStyle]} />
              <Animated.View pointerEvents="none" style={[styles.scrim, rightScrimAnimStyle]} />

              {/* 人脸位置微点 */}
              {faceDots.map((dot) => (
                <View
                  key={dot.key}
                  pointerEvents="none"
                  style={[
                    styles.faceDot,
                    dot.isActive ? styles.faceDotActive : styles.faceDotIdle,
                    {
                      left: dot.left,
                      top: dot.top,
                      width: dot.size,
                      height: dot.size,
                      borderRadius: dot.size / 2,
                    },
                  ]}
                />
              ))}

              {/* 当前可视视口琥珀金描边框 */}
              <Animated.View
                pointerEvents="none"
                style={[styles.viewportBox, viewportBoxAnimStyle]}
              />
            </View>
          </View>
        </GestureDetector>

        {/* 极简右上 1x 还原微标（仅缩放态显示且独立消费点击） */}
        <Animated.View
          animatedProps={resetBadgeAnimatedProps}
          style={[styles.resetBadgeWrap, resetBadgeAnimStyle]}
        >
          <Pressable
            onPress={dispatchResetZoom}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel="还原 1x 视图"
            style={({ pressed }) => [styles.resetBadge, pressed && styles.resetBadgePressed]}
          >
            <Text style={styles.resetBadgeText}>1x</Text>
          </Pressable>
        </Animated.View>
      </LiquidGlassSurface>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  outerWrap: {
    shadowColor: '#000',
    shadowOpacity: 0.42,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
  },
  glassSurface: {
    flex: 1,
    padding: MINIMAP_BEZEL,
  },
  gestureArea: {
    flex: 1,
  },
  innerClip: {
    flex: 1,
    borderRadius: MINIMAP_INNER_RADIUS,
    overflow: 'hidden',
    backgroundColor: 'rgba(5, 7, 11, 0.54)',
  },
  thumbImage: {
    width: '100%',
    height: '100%',
  },
  scrim: {
    position: 'absolute',
    backgroundColor: SCRIM_COLOR,
  },
  viewportBox: {
    position: 'absolute',
    borderWidth: 1.5,
    borderColor: AppTheme.accentWarm,
    borderRadius: 3,
    backgroundColor: 'rgba(255, 179, 71, 0.06)',
  },
  faceDot: {
    position: 'absolute',
  },
  faceDotIdle: {
    backgroundColor: 'rgba(255, 255, 255, 0.72)',
  },
  faceDotActive: {
    backgroundColor: AppTheme.accentWarm,
    borderWidth: 1,
    borderColor: 'rgba(9, 13, 20, 0.88)',
  },
  resetBadgeWrap: {
    position: 'absolute',
    top: 4,
    right: 4,
  },
  resetBadge: {
    paddingHorizontal: 4,
    paddingVertical: 1.5,
    borderRadius: 5,
    backgroundColor: 'rgba(9, 13, 20, 0.82)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 179, 71, 0.62)',
  },
  resetBadgePressed: {
    opacity: 0.72,
  },
  resetBadgeText: {
    color: AppTheme.accentWarm,
    fontSize: 9,
    fontWeight: '800',
    lineHeight: 11,
    fontVariant: ['tabular-nums'],
  },
});
