import { Ionicons } from '@expo/vector-icons';
import React from 'react';
import {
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

export interface InfoBadgeProps {
  label: string;
  tone?: SemanticTone;
  dot?: boolean;
  icon?: IoniconGlyphName;
  size?: 'xs' | 'sm';
  mono?: boolean;
  style?: StyleProp<ViewStyle>;
}

/**
 * 纯信息只读徽章（Read-only InfoBadge）：
 * 严格采用紧凑小圆角方标（radius.xs=5 / radius.sm=6）+ 极低透明度幽灵底 + 极弱分割边，
 * 视觉上与饱满凸起的可点击胶囊（FilterPill / ActionChip，radius.pill=999）一眼区分，杜绝误点。
 */
export function InfoBadge({
  label,
  tone = 'neutral',
  dot = false,
  icon,
  size = 'sm',
  mono = false,
  style,
}: InfoBadgeProps): React.JSX.Element {
  const palette = resolveTonePalette(tone);

  return (
    <View
      pointerEvents="none"
      style={[
        styles.badge,
        size === 'xs' ? styles.badgeXs : styles.badgeSm,
        {
          backgroundColor: palette.ghostBg,
          borderColor: palette.subtleBorder,
        },
        style,
      ]}
    >
      {dot ? (
        <View style={[styles.dot, { backgroundColor: palette.solid }]} />
      ) : null}
      {icon ? (
        <Ionicons
          name={icon}
          size={size === 'xs' ? 10 : 11}
          color={palette.text}
        />
      ) : null}
      <Text
        style={[
          styles.label,
          size === 'xs' && styles.labelXs,
          mono && styles.mono,
          { color: palette.text },
        ]}
        numberOfLines={1}
      >
        {label}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 4,
    borderWidth: StyleSheet.hairlineWidth,
  },
  badgeXs: {
    borderRadius: DesignTokens.radius.xs,
    paddingHorizontal: 5,
    paddingVertical: 1.5,
  },
  badgeSm: {
    borderRadius: DesignTokens.radius.sm,
    paddingHorizontal: 7,
    paddingVertical: 2.5,
  },
  dot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  label: {
    fontSize: 11,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  labelXs: {
    fontSize: 10,
  },
  mono: {
    fontFamily: 'SpaceMono',
  },
});
