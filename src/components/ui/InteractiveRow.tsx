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
  resolveTonePalette,
  type IoniconGlyphName,
  type SemanticTone,
} from './uiTypes';

export type InteractiveTrailingKind = 'chevron' | 'copy' | 'external' | 'none';

export interface InteractiveRowProps {
  title: string;
  subtitle?: string;
  valueText?: string;
  icon?: IoniconGlyphName;
  tone?: SemanticTone;
  trailing?: InteractiveTrailingKind;
  onPress: () => void;
  disabled?: boolean;
  bordered?: boolean;
  monoValue?: boolean;
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
}

const TRAILING_ICONS: Record<Exclude<InteractiveTrailingKind, 'none'>, IoniconGlyphName> = {
  chevron: 'chevron-forward',
  copy: 'copy-outline',
  external: 'open-outline',
};

export function InteractiveRow({
  title,
  subtitle,
  valueText,
  icon,
  tone = 'accent',
  trailing = 'chevron',
  onPress,
  disabled = false,
  bordered = true,
  monoValue = false,
  accessibilityLabel,
  style,
}: InteractiveRowProps): React.JSX.Element {
  const palette = resolveTonePalette(tone);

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
      accessibilityRole="button"
      accessibilityLabel={
        accessibilityLabel ?? (valueText ? `${title}：${valueText}` : title)
      }
      accessibilityState={{ disabled }}
      style={({ pressed }) => [
        styles.row,
        bordered && styles.rowBordered,
        pressed && !disabled && styles.rowPressed,
        disabled && styles.rowDisabled,
        style,
      ]}
    >
      {icon ? (
        <View
          style={[
            styles.iconBox,
            { backgroundColor: palette.softBg, borderColor: palette.subtleBorder },
          ]}
        >
          <Ionicons name={icon} size={17} color={palette.text} />
        </View>
      ) : null}

      <View style={styles.textCol}>
        <Text style={styles.title} numberOfLines={1}>
          {title}
        </Text>
        {subtitle ? (
          <Text style={styles.subtitle} numberOfLines={2}>
            {subtitle}
          </Text>
        ) : null}
      </View>

      {valueText ? (
        <Text
          style={[
            styles.valueText,
            monoValue && styles.monoText,
          ]}
          numberOfLines={1}
        >
          {valueText}
        </Text>
      ) : null}

      {trailing !== 'none' ? (
        <Ionicons
          name={TRAILING_ICONS[trailing]}
          size={trailing === 'chevron' ? 16 : 14}
          color={trailing === 'chevron' ? palette.text : DesignTokens.text.tertiary}
        />
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 11,
    paddingHorizontal: 13,
    paddingVertical: 10,
  },
  rowBordered: {
    borderRadius: DesignTokens.radius.lg,
    borderWidth: 1,
    borderColor: DesignTokens.interactive.secondaryBorder,
    backgroundColor: DesignTokens.interactive.secondaryBg,
  },
  rowPressed: {
    backgroundColor: DesignTokens.interactive.rowPressedBg,
    opacity: 0.9,
    transform: [{ scale: 0.992 }],
  },
  rowDisabled: {
    opacity: DesignTokens.interactive.disabledOpacity,
  },
  iconBox: {
    width: 34,
    height: 34,
    borderRadius: DesignTokens.radius.md,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  textCol: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  title: {
    color: DesignTokens.text.primary,
    fontSize: 14,
    fontWeight: '600',
  },
  subtitle: {
    color: DesignTokens.text.secondary,
    fontSize: 12,
    lineHeight: 17,
  },
  valueText: {
    color: DesignTokens.text.primary,
    fontSize: 13,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
    maxWidth: '48%',
    textAlign: 'right',
  },
  monoText: {
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
    fontSize: 12,
  },
});
