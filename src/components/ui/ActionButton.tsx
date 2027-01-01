import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import React from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  type StyleProp,
  StyleSheet,
  Text,
  View,
  type ViewStyle,
} from 'react-native';

import {
  DesignTokens,
  computeMinTouchHitSlop,
  type IoniconGlyphName,
} from './uiTypes';

export type ActionButtonVariant =
  | 'primary'
  | 'warm'
  | 'secondary'
  | 'outline'
  | 'warmOutline'
  | 'destructive'
  | 'destructiveSoft'
  | 'stop'
  | 'ghost';

export type ActionButtonSize = 'sm' | 'md' | 'lg';

export interface ActionButtonProps {
  label: string;
  onPress: () => void;
  variant?: ActionButtonVariant;
  size?: ActionButtonSize;
  icon?: IoniconGlyphName;
  trailingIcon?: IoniconGlyphName;
  loading?: boolean;
  disabled?: boolean;
  fullWidth?: boolean;
  haptic?: boolean;
  accessibilityLabel?: string;
  showHitTargetDebug?: boolean;
  style?: StyleProp<ViewStyle>;
}

const SIZE_METRICS: Record<
  ActionButtonSize,
  { minHeight: number; paddingHorizontal: number; fontSize: number; iconSize: number; radius: number }
> = {
  sm: {
    minHeight: 34,
    paddingHorizontal: 12,
    fontSize: 12,
    iconSize: 14,
    radius: DesignTokens.radius.md,
  },
  md: {
    minHeight: 42,
    paddingHorizontal: 16,
    fontSize: 13,
    iconSize: 16,
    radius: DesignTokens.radius.lg,
  },
  lg: {
    minHeight: 48,
    paddingHorizontal: 20,
    fontSize: 15,
    iconSize: 18,
    radius: DesignTokens.radius.lg,
  },
};

function resolveVariantColors(variant: ActionButtonVariant): {
  bg: string;
  fg: string;
  borderColor?: string;
} {
  const it = DesignTokens.interactive;
  switch (variant) {
    case 'primary':
      return { bg: it.primaryBg, fg: it.primaryFg };
    case 'warm':
      return { bg: it.warmPrimaryBg, fg: it.warmPrimaryFg };
    case 'secondary':
      return {
        bg: it.secondaryBg,
        fg: it.secondaryFg,
        borderColor: it.secondaryBorder,
      };
    case 'outline':
      return {
        bg: it.outlineAccentBg,
        fg: it.outlineAccentFg,
        borderColor: it.outlineAccentBorder,
      };
    case 'warmOutline':
      return {
        bg: it.outlineWarmBg,
        fg: it.outlineWarmFg,
        borderColor: it.outlineWarmBorder,
      };
    case 'destructive':
      return { bg: it.destructiveBg, fg: it.destructiveFg };
    case 'destructiveSoft':
      return {
        bg: it.destructiveSoftBg,
        fg: it.destructiveSoftFg,
        borderColor: it.destructiveSoftBorder,
      };
    case 'stop':
      return { bg: it.stopBg, fg: it.stopFg };
    case 'ghost':
      return {
        bg: 'transparent',
        fg: DesignTokens.text.secondary,
        borderColor: DesignTokens.border.card,
      };
  }
}

export function ActionButton({
  label,
  onPress,
  variant = 'primary',
  size = 'lg',
  icon,
  trailingIcon,
  loading = false,
  disabled = false,
  fullWidth = false,
  haptic = true,
  accessibilityLabel,
  showHitTargetDebug = false,
  style,
}: ActionButtonProps): React.JSX.Element {
  const metrics = SIZE_METRICS[size];
  const palette = resolveVariantColors(variant);
  const hitSlop = computeMinTouchHitSlop(metrics.minHeight);
  const isDisabled = disabled || loading;

  const handlePress = () => {
    if (isDisabled) return;
    if (haptic && Platform.OS !== 'web') {
      void Haptics.selectionAsync().catch(() => {});
    }
    onPress();
  };

  return (
    <Pressable
      onPress={handlePress}
      disabled={isDisabled}
      hitSlop={hitSlop}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled: isDisabled, busy: loading }}
      style={({ pressed }) => [
        styles.base,
        {
          minHeight: metrics.minHeight,
          paddingHorizontal: metrics.paddingHorizontal,
          borderRadius: metrics.radius,
          backgroundColor: palette.bg,
        },
        palette.borderColor
          ? { borderWidth: 1, borderColor: palette.borderColor }
          : null,
        fullWidth && styles.fullWidth,
        pressed && !isDisabled && styles.pressed,
        isDisabled && styles.disabled,
        showHitTargetDebug && styles.debugOutline,
        style,
      ]}
    >
      {loading ? (
        <ActivityIndicator size="small" color={palette.fg} />
      ) : icon ? (
        <Ionicons name={icon} size={metrics.iconSize} color={palette.fg} />
      ) : null}
      <Text
        style={[
          styles.label,
          { color: palette.fg, fontSize: metrics.fontSize },
        ]}
        numberOfLines={1}
      >
        {label}
      </Text>
      {!loading && trailingIcon ? (
        <Ionicons name={trailingIcon} size={metrics.iconSize - 1} color={palette.fg} />
      ) : null}
      {showHitTargetDebug && hitSlop ? (
        <View
          pointerEvents="none"
          style={[
            styles.hitSlopDebugBox,
            {
              top: -hitSlop.top,
              bottom: -hitSlop.bottom,
              left: -hitSlop.left,
              right: -hitSlop.right,
            },
          ]}
        />
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    position: 'relative',
  },
  fullWidth: {
    alignSelf: 'stretch',
    width: '100%',
  },
  label: {
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  pressed: {
    opacity: DesignTokens.interactive.pressedOpacity,
    transform: [{ scale: DesignTokens.interactive.pressedScale }],
  },
  disabled: {
    opacity: DesignTokens.interactive.disabledOpacity,
  },
  debugOutline: {
    overflow: 'visible',
  },
  hitSlopDebugBox: {
    position: 'absolute',
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: DesignTokens.text.warm,
    borderRadius: DesignTokens.radius.md,
    backgroundColor: 'rgba(255, 179, 71, 0.06)',
  },
});
