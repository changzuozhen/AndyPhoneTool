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
  resolveTonePalette,
  type IoniconGlyphName,
  type SemanticTone,
} from './uiTypes';

export interface ActionChipProps {
  label: string;
  onPress: () => void;
  icon?: IoniconGlyphName;
  trailingIcon?: IoniconGlyphName;
  tone?: SemanticTone;
  size?: 'sm' | 'md';
  loading?: boolean;
  disabled?: boolean;
  showHitTargetDebug?: boolean;
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
}

export function ActionChip({
  label,
  onPress,
  icon,
  trailingIcon,
  tone = 'neutral',
  size = 'sm',
  loading = false,
  disabled = false,
  showHitTargetDebug = false,
  accessibilityLabel,
  style,
}: ActionChipProps): React.JSX.Element {
  const palette = resolveTonePalette(tone);
  const visualHeight = size === 'sm' ? 30 : 34;
  const hitSlop = computeMinTouchHitSlop(visualHeight);
  const isDisabled = disabled || loading;

  const isNeutral = tone === 'neutral';
  const bg = isNeutral ? DesignTokens.interactive.secondaryBg : palette.softBg;
  const border = isNeutral ? DesignTokens.interactive.secondaryBorder : palette.border;
  const fg = isNeutral ? DesignTokens.text.primary : palette.text;

  const handlePress = () => {
    if (isDisabled) return;
    if (Platform.OS !== 'web') {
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
        styles.chip,
        size === 'sm' ? styles.chipSm : styles.chipMd,
        { backgroundColor: bg, borderColor: border },
        pressed && !isDisabled && styles.pressed,
        isDisabled && styles.disabled,
        showHitTargetDebug && styles.debugVisible,
        style,
      ]}
    >
      {loading ? (
        <ActivityIndicator size={12} color={fg} />
      ) : icon ? (
        <Ionicons name={icon} size={size === 'sm' ? 13 : 14} color={fg} />
      ) : null}
      <Text
        style={[
          styles.label,
          size === 'md' && styles.labelMd,
          { color: fg },
        ]}
        numberOfLines={1}
      >
        {label}
      </Text>
      {!loading && trailingIcon ? (
        <Ionicons name={trailingIcon} size={12} color={fg} />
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
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    borderRadius: DesignTokens.radius.pill,
    borderWidth: 1,
    position: 'relative',
  },
  chipSm: {
    minHeight: 30,
    paddingHorizontal: 11,
    paddingVertical: 5,
  },
  chipMd: {
    minHeight: 34,
    paddingHorizontal: 13,
    paddingVertical: 7,
  },
  label: {
    fontSize: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  labelMd: {
    fontSize: 13,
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
