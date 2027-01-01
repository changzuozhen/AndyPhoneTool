import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import React from 'react';
import {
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
  resolveTonePalette,
  type IoniconGlyphName,
  type SemanticTone,
} from './uiTypes';

export interface FilterPillProps {
  label: string;
  selected?: boolean;
  onPress: () => void;
  count?: number;
  icon?: IoniconGlyphName;
  dotColor?: string;
  tone?: SemanticTone;
  size?: 'sm' | 'md';
  disabled?: boolean;
  showHitTargetDebug?: boolean;
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
}

export function FilterPill({
  label,
  selected = false,
  onPress,
  count,
  icon,
  dotColor,
  tone = 'accent',
  size = 'md',
  disabled = false,
  showHitTargetDebug = false,
  accessibilityLabel,
  style,
}: FilterPillProps): React.JSX.Element {
  const palette = resolveTonePalette(tone);
  const visualHeight = size === 'sm' ? 30 : 34;
  const hitSlop = computeMinTouchHitSlop(visualHeight);

  const handlePress = () => {
    if (disabled) return;
    if (Platform.OS !== 'web') {
      void Haptics.selectionAsync().catch(() => {});
    }
    onPress();
  };

  return (
    <Pressable
      onPress={handlePress}
      disabled={disabled}
      hitSlop={hitSlop}
      accessibilityRole="tab"
      accessibilityState={{ selected, disabled }}
      accessibilityLabel={
        accessibilityLabel ?? (typeof count === 'number' ? `${label} (${count})` : label)
      }
      style={({ pressed }) => [
        styles.pill,
        size === 'sm' ? styles.pillSm : styles.pillMd,
        selected && {
          backgroundColor: palette.activeBg,
          borderColor: palette.solid,
        },
        pressed && !disabled && styles.pressed,
        disabled && styles.disabled,
        showHitTargetDebug && styles.debugVisible,
        style,
      ]}
    >
      {dotColor ? (
        <View
          style={[
            styles.dot,
            { backgroundColor: dotColor, opacity: selected ? 1 : 0.72 },
          ]}
        />
      ) : null}
      {icon ? (
        <Ionicons
          name={icon}
          size={size === 'sm' ? 12 : 14}
          color={selected ? palette.text : DesignTokens.interactive.pillIdleFg}
        />
      ) : null}
      <Text
        style={[
          styles.label,
          size === 'sm' && styles.labelSm,
          selected && { color: palette.text, fontWeight: '800' },
        ]}
        numberOfLines={1}
      >
        {label}
      </Text>
      {typeof count === 'number' ? (
        <View
          style={[
            styles.countBox,
            selected && { backgroundColor: palette.softBg },
          ]}
        >
          <Text
            style={[
              styles.countText,
              selected && { color: palette.text },
            ]}
          >
            {count}
          </Text>
        </View>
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
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    borderRadius: DesignTokens.radius.pill,
    borderWidth: 1,
    borderColor: DesignTokens.interactive.pillIdleBorder,
    backgroundColor: DesignTokens.interactive.pillIdleBg,
    position: 'relative',
  },
  pillSm: {
    minHeight: 30,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  pillMd: {
    minHeight: 34,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  label: {
    color: DesignTokens.interactive.pillIdleFg,
    fontSize: 13,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  labelSm: {
    fontSize: 12,
  },
  countBox: {
    minWidth: 18,
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: DesignTokens.radius.xs,
    backgroundColor: 'rgba(255, 255, 255, 0.06)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  countText: {
    color: DesignTokens.text.secondary,
    fontSize: 11,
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
  debugVisible: {
    overflow: 'visible',
  },
  hitSlopDebugBox: {
    position: 'absolute',
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: DesignTokens.text.warm,
    borderRadius: DesignTokens.radius.pill,
    backgroundColor: 'rgba(255, 179, 71, 0.06)',
  },
});
