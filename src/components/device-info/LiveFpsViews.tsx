import { Ionicons } from '@expo/vector-icons';
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { AppLayout, AppTheme, DesignTokens } from '@/constants/theme';
import { useLiveFps } from '@/lib/device-info/liveFpsSampler';

interface LiveFpsDashTileProps {
  active: boolean;
  enabled: boolean;
  maxRefreshRateHz?: number | null;
  expanded?: boolean;
  onPress?: () => void;
}

/**
 * 独立 `React.memo` FPS 仪表盘瓦片：
 * 帧率 rAF 更新仅重渲染本瓦片，绝不触发外层 `DeviceInfoScreen` 全树重绘。
 */
export const LiveFpsDashTile = React.memo(function LiveFpsDashTile({
  active,
  enabled,
  maxRefreshRateHz,
  expanded,
  onPress,
}: LiveFpsDashTileProps) {
  const liveFps = useLiveFps(active && enabled);
  const ratio =
    enabled && liveFps != null && maxRefreshRateHz
      ? Math.min(1, liveFps / maxRefreshRateHz)
      : null;

  const primaryText = !enabled ? '未开启' : liveFps != null ? `${liveFps} FPS` : '采样中…';
  const secondaryText = !enabled
    ? '按需开启，避免常驻耗电'
    : `上限 ${maxRefreshRateHz ? `${Math.round(maxRefreshRateHz)} Hz` : '—'}`;
  const barColor = !enabled
    ? AppTheme.textSecondary
    : liveFps != null && liveFps < 30
      ? AppTheme.accentWarm
      : AppTheme.success;

  const content = (
    <>
      <View style={styles.dashTitleRow}>
        <Text style={styles.dashTitle} numberOfLines={1}>
          显示与帧率
        </Text>
        {onPress ? (
          enabled ? (
            <View style={styles.toggleBadgeActive}>
              <View style={styles.liveDot} />
              <Text style={styles.toggleBadgeTextActive}>点击暂停</Text>
            </View>
          ) : (
            <View style={styles.toggleBadgeIdle}>
              <Ionicons
                name="play-circle-outline"
                size={12}
                color={DesignTokens.text.secondary}
              />
              <Text style={styles.toggleBadgeTextIdle}>点击开启</Text>
            </View>
          )
        ) : null}
      </View>
      <Text
        style={[styles.dashPrimary, !enabled && styles.dashPrimaryMuted]}
        numberOfLines={1}
      >
        {primaryText}
      </Text>
      <Text style={styles.dashSecondary} numberOfLines={1}>
        {secondaryText}
      </Text>
      <View style={styles.dashBarTrack}>
        <View
          style={[
            styles.dashBarFill,
            {
              width: ratio != null ? `${Math.max(4, Math.round(ratio * 100))}%` : '0%',
              backgroundColor: barColor,
            },
          ]}
        />
      </View>
    </>
  );

  if (onPress) {
    return (
      <Pressable
        style={({ pressed }) => [
          styles.dashTileInteractive,
          enabled && styles.dashTileInteractiveActive,
          expanded && styles.dashTileExpanded,
          pressed && styles.dashTilePressed,
        ]}
        onPress={onPress}
        accessibilityRole="button"
        accessibilityState={{ selected: enabled }}
        accessibilityLabel={enabled ? '暂停实时 FPS 采样' : '开启实时 FPS 采样'}
      >
        {content}
      </Pressable>
    );
  }

  return (
    <View style={[styles.dashTileReadOnly, expanded && styles.dashTileExpanded]}>
      {content}
    </View>
  );
});

interface LiveFpsValueRowProps {
  active: boolean;
  enabled: boolean;
  onCopy: (label: string, value: string) => void;
}

export const LiveFpsValueRow = React.memo(function LiveFpsValueRow({
  active,
  enabled,
  onCopy,
}: LiveFpsValueRowProps) {
  const liveFps = useLiveFps(active && enabled);
  const display = !enabled
    ? '未开启（可在上方性能监控按需打开）'
    : liveFps != null
      ? `${liveFps} FPS`
      : '采样中…';

  return (
    <Pressable
      style={({ pressed }) => [styles.infoRow, pressed && styles.infoRowPressed]}
      onPress={() => onCopy('当前 UI 渲染帧率', display)}
      accessibilityRole="button"
      accessibilityLabel={`复制当前 UI 渲染帧率：${display}`}
    >
      <Text style={styles.infoLabel}>当前 UI 渲染帧率</Text>
      <View style={styles.infoValueGroup}>
        <Text
          style={[styles.infoValue, !enabled && styles.infoValueMuted]}
          numberOfLines={2}
        >
          {display}
        </Text>
        <Ionicons
          name="copy-outline"
          size={13}
          color={DesignTokens.text.tertiary}
          style={styles.copyIcon}
        />
      </View>
    </Pressable>
  );
});

const styles = StyleSheet.create({
  dashTileInteractive: {
    width: '48.4%',
    flexGrow: 1,
    flexBasis: 190,
    padding: 13,
    borderRadius: AppLayout.cardRadius,
    backgroundColor: DesignTokens.interactive.secondaryBg,
    borderWidth: 1,
    borderColor: DesignTokens.interactive.secondaryBorder,
    gap: 5,
  },
  dashTileInteractiveActive: {
    borderColor: 'rgba(74, 222, 128, 0.38)',
  },
  dashTileReadOnly: {
    width: '48.4%',
    flexGrow: 1,
    flexBasis: 190,
    padding: 13,
    borderRadius: AppLayout.cardRadius,
    backgroundColor: DesignTokens.surface.recessed,
    borderWidth: 1,
    borderColor: DesignTokens.readOnly.recessedBorder,
    gap: 5,
  },
  dashTilePressed: {
    opacity: DesignTokens.interactive.pressedOpacity,
    transform: [{ scale: DesignTokens.interactive.pressedScale }],
  },
  dashTileExpanded: {
    width: undefined,
    flex: 1,
    flexBasis: 0,
    flexShrink: 1,
    minWidth: 0,
  },
  dashTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 4,
  },
  dashTitle: {
    flexShrink: 1,
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontWeight: '600',
  },
  toggleBadgeIdle: {
    flexShrink: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: DesignTokens.radius.pill,
    backgroundColor: DesignTokens.interactive.pillIdleBg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: DesignTokens.interactive.pillIdleBorder,
  },
  toggleBadgeTextIdle: {
    color: DesignTokens.text.secondary,
    fontSize: 10,
    fontWeight: '600',
  },
  toggleBadgeActive: {
    flexShrink: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: DesignTokens.radius.pill,
    backgroundColor: 'rgba(74, 222, 128, 0.14)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(74, 222, 128, 0.4)',
  },
  toggleBadgeTextActive: {
    color: AppTheme.success,
    fontSize: 10,
    fontWeight: '700',
  },
  liveDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: AppTheme.success,
  },
  dashPrimary: {
    color: AppTheme.textPrimary,
    fontSize: 20,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  dashPrimaryMuted: {
    fontSize: 16,
    color: AppTheme.textSecondary,
  },
  dashSecondary: {
    color: AppTheme.textSecondary,
    fontSize: 11,
  },
  dashBarTrack: {
    height: 4,
    borderRadius: 2,
    backgroundColor: AppTheme.surfaceElevated,
    overflow: 'hidden',
    marginTop: 2,
  },
  dashBarFill: {
    height: '100%',
    borderRadius: 2,
  },
  infoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 12,
    paddingHorizontal: 12,
    gap: 12,
    borderRadius: DesignTokens.radius.sm,
  },
  infoRowPressed: {
    backgroundColor: DesignTokens.interactive.rowPressedBg,
  },
  infoLabel: {
    color: AppTheme.textSecondary,
    fontSize: 13,
  },
  infoValueGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    flexShrink: 1,
    gap: 6,
  },
  infoValue: {
    flexShrink: 1,
    color: AppTheme.textPrimary,
    fontSize: 13,
    fontWeight: '600',
    textAlign: 'right',
    fontVariant: ['tabular-nums'],
  },
  copyIcon: {
    opacity: 0.72,
  },
  infoValueMuted: {
    color: AppTheme.textSecondary,
    fontWeight: '500',
  },
});
