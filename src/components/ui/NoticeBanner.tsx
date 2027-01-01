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

export interface NoticeBannerProps {
  message: string;
  title?: string;
  tone?: Exclude<SemanticTone, 'neutral'>;
  icon?: IoniconGlyphName;
  /** 若传入 onPress，右侧强制渲染明确 CTA 胶囊或箭头，禁止与只读提示框视觉混用 */
  onPress?: () => void;
  actionLabel?: string;
  style?: StyleProp<ViewStyle>;
}

const DEFAULT_ICONS: Record<Exclude<SemanticTone, 'neutral'>, IoniconGlyphName> = {
  accent: 'information-circle-outline',
  warm: 'warning-outline',
  success: 'checkmark-circle-outline',
  danger: 'alert-circle-outline',
};

export function NoticeBanner({
  message,
  title,
  tone = 'accent',
  icon,
  onPress,
  actionLabel,
  style,
}: NoticeBannerProps): React.JSX.Element {
  const palette = resolveTonePalette(tone);
  const resolvedIcon = icon ?? DEFAULT_ICONS[tone];
  const interactive = typeof onPress === 'function';

  const inner = (
    <>
      <Ionicons name={resolvedIcon} size={17} color={palette.text} />
      <View style={styles.textCol}>
        {title ? (
          <Text style={[styles.title, { color: palette.text }]}>{title}</Text>
        ) : null}
        <Text style={styles.message}>{message}</Text>
      </View>
      {interactive ? (
        <View
          style={[
            styles.ctaPill,
            { backgroundColor: palette.softBg, borderColor: palette.border },
          ]}
        >
          {actionLabel ? (
            <Text style={[styles.ctaText, { color: palette.text }]}>
              {actionLabel}
            </Text>
          ) : null}
          <Ionicons name="chevron-forward" size={13} color={palette.text} />
        </View>
      ) : null}
    </>
  );

  if (interactive) {
    return (
      <Pressable
        onPress={() => {
          if (Platform.OS !== 'web') {
            void Haptics.selectionAsync().catch(() => {});
          }
          onPress();
        }}
        accessibilityRole="button"
        accessibilityLabel={actionLabel ? `${message}，${actionLabel}` : message}
        style={({ pressed }) => [
          styles.bannerInteractive,
          {
            backgroundColor: palette.softBg,
            borderColor: palette.border,
          },
          pressed && styles.pressed,
          style,
        ]}
      >
        {inner}
      </Pressable>
    );
  }

  return (
    <View
      style={[
        styles.bannerReadOnly,
        {
          backgroundColor: palette.ghostBg,
          borderLeftColor: palette.solid,
          borderColor: palette.subtleBorder,
        },
        style,
      ]}
    >
      {inner}
    </View>
  );
}

const styles = StyleSheet.create({
  bannerReadOnly: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: DesignTokens.radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderLeftWidth: 3,
  },
  bannerInteractive: {
    minHeight: 46,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: DesignTokens.radius.lg,
    borderWidth: 1,
  },
  pressed: {
    opacity: DesignTokens.interactive.pressedOpacity,
    transform: [{ scale: 0.99 }],
  },
  textCol: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  title: {
    fontSize: 13,
    fontWeight: '700',
  },
  message: {
    color: DesignTokens.text.primary,
    fontSize: 12,
    lineHeight: 17,
  },
  ctaPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: DesignTokens.radius.pill,
    borderWidth: 1,
  },
  ctaText: {
    fontSize: 11,
    fontWeight: '700',
  },
});
