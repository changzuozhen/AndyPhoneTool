/**
 * 照片相对时间基准微徽章（L1 承载）：
 * - `default`：底栏元数据行首独立琥珀徽章（永不参与文件名截断，支持 `floatingMetaFullRow` 与 `stageFooterBar`）
 * - `compact`：超大竖图留白不足时的紧凑微胶囊
 * - `card`：横屏 `right_rail` 左侧参数卡顶部双行排版
 * 轻点徽章原地切换「自然月/天/时 ↔ 累计第 N 天」显示模式。
 */
import * as Haptics from 'expo-haptics';
import React from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';

import { AppTheme, Primitives } from '@/constants/theme';
import {
  formatTimeAnchorBadge,
  type TimeAnchor,
  type TimeAnchorDisplayMode,
  type TimeAnchorElapsed,
  type TimeAnchorOverYearMode,
} from '@/lib/photo-cull/timeAnchorModel';

export interface TimeAnchorBadgeProps {
  anchor: TimeAnchor;
  elapsed: TimeAnchorElapsed;
  overYearMode: TimeAnchorOverYearMode;
  displayMode: TimeAnchorDisplayMode;
  variant?: 'default' | 'compact' | 'card';
  onToggleDisplayMode?: () => void;
}

export function TimeAnchorBadge({
  anchor,
  elapsed,
  overYearMode,
  displayMode,
  variant = 'default',
  onToggleDisplayMode,
}: TimeAnchorBadgeProps) {
  const formatted = formatTimeAnchorBadge(elapsed, {
    overYearMode,
    displayMode,
    compact: variant === 'compact',
  });
  const isMilestone = Boolean(formatted.milestoneLabel && !elapsed.isBefore);
  const isBefore = elapsed.isBefore;

  const handlePress = () => {
    if (!onToggleDisplayMode) return;
    if (Platform.OS !== 'web') {
      void Haptics.selectionAsync();
    }
    onToggleDisplayMode();
  };

  const a11yParts = [
    anchor.label,
    isBefore ? '前' : '后',
    formatted.primary,
    formatted.secondary,
    formatted.milestoneLabel,
  ]
    .filter(Boolean)
    .join(' ');

  if (variant === 'card') {
    const lineTwo = [formatted.secondary, formatted.milestoneLabel].filter(Boolean).join(' · ');
    return (
      <Pressable
        onPress={handlePress}
        hitSlop={{ top: 4, bottom: 4, left: 4, right: 4 }}
        accessibilityRole="button"
        accessibilityLabel={`${a11yParts}，点按切换累计天数`}
        style={({ pressed }) => [
          styles.cardWrap,
          isBefore && styles.cardWrapBefore,
          isMilestone && styles.cardWrapMilestone,
          pressed && styles.pressed,
        ]}
      >
        <Text
          style={[
            styles.cardPrimary,
            isBefore && styles.textBefore,
            isMilestone && styles.textMilestone,
          ]}
          numberOfLines={1}
          adjustsFontSizeToFit
        >
          {anchor.emoji} {formatted.primary}
        </Text>
        {lineTwo ? (
          <Text
            style={[
              styles.cardSecondary,
              isBefore && styles.textBeforeMuted,
              isMilestone && styles.textMilestone,
            ]}
            numberOfLines={1}
          >
            {lineTwo}
          </Text>
        ) : null}
      </Pressable>
    );
  }

  const isCompact = variant === 'compact';
  const showInlineMilestone = !isCompact && isMilestone && Boolean(formatted.milestoneLabel);

  return (
    <Pressable
      onPress={handlePress}
      hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
      accessibilityRole="button"
      accessibilityLabel={`${a11yParts}，点按切换累计天数`}
      style={({ pressed }) => [
        isCompact ? styles.pillCompact : styles.pillDefault,
        isBefore && styles.pillBefore,
        isMilestone && styles.pillMilestone,
        pressed && styles.pressed,
      ]}
    >
      <Text style={isCompact ? styles.emojiCompact : styles.emojiDefault}>{anchor.emoji}</Text>
      <Text
        style={[
          isCompact ? styles.primaryCompact : styles.primaryDefault,
          isBefore && styles.textBefore,
          isMilestone && styles.textMilestone,
        ]}
        numberOfLines={1}
      >
        {formatted.primary}
        {!isCompact && formatted.secondary ? ` ${formatted.secondary}` : ''}
      </Text>
      {showInlineMilestone ? (
        <View style={styles.milestoneDotTag}>
          <Text style={styles.milestoneTagText}>{formatted.milestoneLabel}</Text>
        </View>
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  pressed: {
    opacity: 0.72,
    transform: [{ scale: 0.98 }],
  },
  pillDefault: {
    height: 22,
    borderRadius: 999,
    paddingHorizontal: 7,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    backgroundColor: Primitives.amber.softBg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: Primitives.amber.border,
    flexShrink: 0,
  },
  pillCompact: {
    height: 28,
    borderRadius: 999,
    paddingHorizontal: 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    backgroundColor: Primitives.amber.softBg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: Primitives.amber.border,
    flexShrink: 0,
  },
  pillBefore: {
    backgroundColor: Primitives.blue.softBg,
    borderColor: Primitives.blue.subtleBorder,
  },
  pillMilestone: {
    backgroundColor: 'rgba(255, 179, 71, 0.24)',
    borderWidth: 1,
    borderColor: AppTheme.accentWarm,
  },
  emojiDefault: {
    fontSize: 11,
  },
  emojiCompact: {
    fontSize: 11,
  },
  primaryDefault: {
    color: AppTheme.accentWarm,
    fontSize: 10.5,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  primaryCompact: {
    color: AppTheme.accentWarm,
    fontSize: 11,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  textBefore: {
    color: AppTheme.accent,
  },
  textBeforeMuted: {
    color: 'rgba(77, 163, 255, 0.85)',
  },
  textMilestone: {
    color: '#FFE2A8',
  },
  milestoneDotTag: {
    marginLeft: 2,
    paddingHorizontal: 4,
    paddingVertical: 0.5,
    borderRadius: 4,
    backgroundColor: 'rgba(255, 179, 71, 0.28)',
  },
  milestoneTagText: {
    color: '#FFE2A8',
    fontSize: 8.5,
    fontWeight: '800',
  },
  cardWrap: {
    borderRadius: 10,
    paddingHorizontal: 7,
    paddingVertical: 5,
    marginBottom: 2,
    gap: 1,
    backgroundColor: Primitives.amber.softBg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: Primitives.amber.border,
  },
  cardWrapBefore: {
    backgroundColor: Primitives.blue.softBg,
    borderColor: Primitives.blue.subtleBorder,
  },
  cardWrapMilestone: {
    backgroundColor: 'rgba(255, 179, 71, 0.24)',
    borderWidth: 1,
    borderColor: AppTheme.accentWarm,
  },
  cardPrimary: {
    color: AppTheme.accentWarm,
    fontSize: 11,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  cardSecondary: {
    color: 'rgba(255, 210, 140, 0.92)',
    fontSize: 9.5,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
});
