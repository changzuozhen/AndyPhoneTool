import {
  GlassContainer,
  GlassView,
  isGlassEffectAPIAvailable,
  isLiquidGlassAvailable,
  type GlassColorScheme,
  type GlassEffectStyleConfig,
  type GlassStyle,
} from 'expo-glass-effect';
import React, { useEffect, useState } from 'react';
import {
  AccessibilityInfo,
  Platform,
  StyleSheet,
  View,
  type ColorValue,
  type StyleProp,
  type ViewProps,
  type ViewStyle,
} from 'react-native';

export interface LiquidGlassSurfaceProps extends ViewProps {
  /**
   * 悬浮层是否与照片画面发生几何交叠。
   * - `false`（默认）：黑边档，使用 `regular` 玻璃材质
   * - `true`：叠图高透档，使用 `clear` 玻璃材质
   */
  overlapsPhoto?: boolean;
  /** 可选显式覆盖原生玻璃样式（`'regular' | 'clear' | 'none'`）。 */
  glassStyle?: GlassStyle;
  /** 是否以动画过渡玻璃样式切换（`animationDuration: 0.18s`）。 */
  animateStyle?: boolean;
  /** 自定义玻璃着色；默认按 `overlapsPhoto` 区分暗色通透度。 */
  tintColor?: ColorValue;
  /** 玻璃明暗方案，默认 `'dark'`。 */
  colorScheme?: GlassColorScheme;
  /** 是否启用原生按压折射交互态。 */
  isInteractive?: boolean;
  /** 圆角半径（默认 `18`），直接施加在原生 `GlassView` / 降级 `View` 以保证 `cornerConfiguration` 正确生效。 */
  borderRadius?: number;
  style?: StyleProp<ViewStyle>;
  children?: React.ReactNode;
}

export interface LiquidGlassContainerProps extends ViewProps {
  /** 相邻玻璃元素开始发生液态融合的距离（pt）。 */
  spacing?: number;
}

/**
 * 判断当前运行时是否支持原生 iOS Liquid Glass（`UIGlassEffect`）。
 * 安全包裹版本检测，兼容旧包、Android、Web 与 Node 测试环境。
 */
export function isNativeLiquidGlassSupported(): boolean {
  if (Platform.OS !== 'ios') {
    return false;
  }
  try {
    return isGlassEffectAPIAvailable() && isLiquidGlassAvailable();
  } catch {
    return false;
  }
}

function useReduceTransparencyEnabled(): boolean {
  const [reduceTransparency, setReduceTransparency] = useState(false);

  useEffect(() => {
    if (Platform.OS !== 'ios') {
      return undefined;
    }
    let cancelled = false;
    AccessibilityInfo.isReduceTransparencyEnabled()
      .then((enabled) => {
        if (!cancelled) {
          setReduceTransparency(Boolean(enabled));
        }
      })
      .catch(() => {});

    const subscription = AccessibilityInfo.addEventListener(
      'reduceTransparencyChanged',
      (enabled) => {
        setReduceTransparency(Boolean(enabled));
      },
    );

    return () => {
      cancelled = true;
      subscription.remove();
    };
  }, []);

  return reduceTransparency;
}

/**
 * 统一的跨平台 Liquid Glass 表面封装（iOS 26+ 原生 `UIGlassEffect` + 其余环境高通透暗色玻璃降级）。
 *
 * **UIKit 挂载陷阱（务必遵守）**：
 * `expo-glass-effect` 的 `GlassView.swift` 要求组件**初始挂载时有效 `opacity > 0.02`**
 * 才会安装 `UIGlassEffect`。因此任何淡入淡出 / 退避显隐动画必须放在挂载完成后的外层
 * Reanimated 容器上，**严禁以 `opacity: 0` 初始挂载本组件**。
 */
export function LiquidGlassSurface({
  overlapsPhoto = false,
  glassStyle,
  animateStyle = false,
  tintColor,
  colorScheme = 'dark',
  isInteractive = false,
  borderRadius = 18,
  style,
  children,
  ...rest
}: LiquidGlassSurfaceProps): React.JSX.Element {
  const reduceTransparency = useReduceTransparencyEnabled();
  const canUseNativeGlass = isNativeLiquidGlassSupported() && !reduceTransparency;

  if (!canUseNativeGlass) {
    return (
      <View
        {...rest}
        style={[
          styles.fallbackBase,
          overlapsPhoto ? styles.fallbackOverPhoto : styles.fallbackRegular,
          { borderRadius },
          style,
        ]}
      >
        {children}
      </View>
    );
  }

  const resolvedStyle: GlassStyle = glassStyle ?? (overlapsPhoto ? 'clear' : 'regular');
  const glassEffectStyle: GlassStyle | GlassEffectStyleConfig = animateStyle
    ? {
        style: resolvedStyle,
        animate: true,
        animationDuration: 0.18,
      }
    : resolvedStyle;
  const resolvedTint: ColorValue =
    tintColor ?? (overlapsPhoto ? 'rgba(10, 12, 18, 0.24)' : 'rgba(12, 15, 22, 0.36)');

  return (
    <GlassView
      {...rest}
      glassEffectStyle={glassEffectStyle}
      tintColor={resolvedTint}
      colorScheme={colorScheme}
      isInteractive={isInteractive}
      style={[styles.nativeBase, { borderRadius }, style]}
    >
      {children}
    </GlassView>
  );
}

/**
 * 原生 Liquid Glass 融合容器：支持原生且未开启减少透明度时渲染 `GlassContainer`，否则退回普通 `View`。
 */
export function LiquidGlassContainer({
  spacing,
  style,
  children,
  ...rest
}: LiquidGlassContainerProps): React.JSX.Element {
  const reduceTransparency = useReduceTransparencyEnabled();
  const canUseNativeGlass = isNativeLiquidGlassSupported() && !reduceTransparency;

  if (!canUseNativeGlass) {
    return (
      <View {...rest} style={style}>
        {children}
      </View>
    );
  }

  return (
    <GlassContainer {...rest} spacing={spacing} style={style}>
      {children}
    </GlassContainer>
  );
}

const styles = StyleSheet.create({
  nativeBase: {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.14)',
  },
  fallbackBase: {
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.14)',
  },
  fallbackOverPhoto: {
    backgroundColor: 'rgba(12, 15, 22, 0.66)',
  },
  fallbackRegular: {
    backgroundColor: 'rgba(14, 17, 24, 0.86)',
  },
});
