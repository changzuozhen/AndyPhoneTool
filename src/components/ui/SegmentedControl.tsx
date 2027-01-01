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

export interface SegmentedOption<T extends string | number> {
  value: T;
  label: string;
  count?: number;
  icon?: IoniconGlyphName;
}

export interface SegmentedControlProps<T extends string | number> {
  options: readonly SegmentedOption<T>[];
  value: T;
  onChange: (next: T) => void;
  tone?: SemanticTone;
  size?: 'sm' | 'md';
  style?: StyleProp<ViewStyle>;
}

export function SegmentedControl<T extends string | number>({
  options,
  value,
  onChange,
  tone = 'accent',
  size = 'md',
  style,
}: SegmentedControlProps<T>): React.JSX.Element {
  const palette = resolveTonePalette(tone);
  const itemHeight = size === 'sm' ? 32 : 36;
  const hitSlop = computeMinTouchHitSlop(itemHeight);

  return (
    <View style={[styles.track, style]} accessibilityRole="tablist">
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <Pressable
            key={String(opt.value)}
            onPress={() => {
              if (opt.value === value) return;
              if (Platform.OS !== 'web') {
                void Haptics.selectionAsync().catch(() => {});
              }
              onChange(opt.value);
            }}
            hitSlop={hitSlop}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            style={({ pressed }) => [
              styles.item,
              { minHeight: itemHeight },
              active && [
                styles.itemActive,
                {
                  backgroundColor: palette.activeBg,
                  borderColor: palette.border,
                },
              ],
              pressed && !active && styles.itemPressed,
            ]}
          >
            {opt.icon ? (
              <Ionicons
                name={opt.icon}
                size={size === 'sm' ? 13 : 14}
                color={active ? palette.text : DesignTokens.text.secondary}
              />
            ) : null}
            <Text
              style={[
                styles.label,
                size === 'sm' && styles.labelSm,
                active && { color: palette.text, fontWeight: '800' },
              ]}
              numberOfLines={1}
            >
              {opt.label}
              {typeof opt.count === 'number' ? ` (${opt.count})` : ''}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  track: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    padding: 3,
    borderRadius: DesignTokens.radius.lg,
    backgroundColor: DesignTokens.interactive.segmentTrackBg,
    borderWidth: 1,
    borderColor: DesignTokens.interactive.segmentTrackBorder,
  },
  item: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingHorizontal: 10,
    borderRadius: DesignTokens.radius.md - 1,
    borderWidth: 1,
    borderColor: 'transparent',
  },
  itemActive: {
    borderWidth: 1,
  },
  itemPressed: {
    opacity: DesignTokens.interactive.pressedOpacity,
  },
  label: {
    color: DesignTokens.text.secondary,
    fontSize: 13,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  labelSm: {
    fontSize: 12,
  },
});
