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

export interface TelemetryTileProps {
  label: string;
  value: string;
  subtitle?: string;
  tone?: SemanticTone;
  icon?: IoniconGlyphName;
  dot?: boolean;
  ratio?: number | null;
  /** 若提供 onPress，则自动切换为凸起可交互样式并在右上角渲染操作指示符 */
  onPress?: () => void;
  actionHintLabel?: string;
  style?: StyleProp<ViewStyle>;
}

/**
 * 遥测/状态指标槽（TelemetryTile）：
 * - 默认（无 onPress）：采用内嵌下沉底色 `surface.recessed (#14171F)` + 弱分割线，一眼看懂为只读仪表盘读数；
 * - 若传入 `onPress`：自动升级为凸起 `interactive.secondaryBg` + 亮描边 + 右上角动作角标，消除只读与可点砖块混淆。
 */
export function TelemetryTile({
  label,
  value,
  subtitle,
  tone = 'neutral',
  icon,
  dot = false,
  ratio,
  onPress,
  actionHintLabel,
  style,
}: TelemetryTileProps): React.JSX.Element {
  const palette = resolveTonePalette(tone);
  const interactive = typeof onPress === 'function';
  const clampedRatio =
    typeof ratio === 'number' && Number.isFinite(ratio)
      ? Math.max(0, Math.min(1, ratio))
      : null;

  const content = (
    <>
      <View style={styles.headRow}>
        <View style={styles.headLeft}>
          {dot ? (
            <View style={[styles.dot, { backgroundColor: palette.solid }]} />
          ) : icon ? (
            <Ionicons name={icon} size={13} color={palette.text} />
          ) : null}
          <Text style={styles.label} numberOfLines={1}>
            {label}
          </Text>
        </View>
        {interactive ? (
          <View style={styles.interactiveCue}>
            {actionHintLabel ? (
              <Text style={styles.interactiveCueText}>{actionHintLabel}</Text>
            ) : null}
            <Ionicons
              name="chevron-forward"
              size={12}
              color={DesignTokens.text.accent}
            />
          </View>
        ) : null}
      </View>

      <Text
        style={[
          styles.value,
          tone !== 'neutral' && { color: palette.text },
        ]}
        numberOfLines={1}
      >
        {value}
      </Text>

      {clampedRatio !== null ? (
        <View style={styles.barTrack}>
          <View
            style={[
              styles.barFill,
              {
                width: `${Math.round(clampedRatio * 100)}%`,
                backgroundColor: palette.solid,
              },
            ]}
          />
        </View>
      ) : null}

      {subtitle ? (
        <Text style={styles.subtitle} numberOfLines={1}>
          {subtitle}
        </Text>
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
        accessibilityLabel={`${label}：${value}`}
        style={({ pressed }) => [
          styles.tileInteractive,
          pressed && styles.tilePressed,
          style,
        ]}
      >
        {content}
      </Pressable>
    );
  }

  return (
    <View style={[styles.tileReadOnly, style]}>
      {content}
    </View>
  );
}

const styles = StyleSheet.create({
  tileReadOnly: {
    backgroundColor: DesignTokens.readOnly.recessedBg,
    borderRadius: DesignTokens.radius.md,
    borderWidth: 1,
    borderColor: DesignTokens.readOnly.recessedBorder,
    paddingHorizontal: 11,
    paddingVertical: 9,
    gap: 4,
  },
  tileInteractive: {
    backgroundColor: DesignTokens.interactive.secondaryBg,
    borderRadius: DesignTokens.radius.lg,
    borderWidth: 1,
    borderColor: DesignTokens.interactive.secondaryBorder,
    paddingHorizontal: 11,
    paddingVertical: 9,
    gap: 4,
  },
  tilePressed: {
    backgroundColor: DesignTokens.interactive.rowPressedBg,
    opacity: DesignTokens.interactive.pressedOpacity,
    transform: [{ scale: DesignTokens.interactive.pressedScale }],
  },
  headRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
  },
  headLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    flex: 1,
    minWidth: 0,
  },
  dot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  label: {
    color: DesignTokens.text.secondary,
    fontSize: 11,
    fontWeight: '600',
  },
  interactiveCue: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
  },
  interactiveCueText: {
    color: DesignTokens.text.accent,
    fontSize: 10,
    fontWeight: '700',
  },
  value: {
    color: DesignTokens.text.primary,
    fontSize: 15,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
  },
  barTrack: {
    height: 4,
    borderRadius: 2,
    backgroundColor: 'rgba(255, 255, 255, 0.07)',
    overflow: 'hidden',
    marginTop: 2,
  },
  barFill: {
    height: '100%',
    borderRadius: 2,
  },
  subtitle: {
    color: DesignTokens.text.tertiary,
    fontSize: 11,
    fontVariant: ['tabular-nums'],
  },
});
