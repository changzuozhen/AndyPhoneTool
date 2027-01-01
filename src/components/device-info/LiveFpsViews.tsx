import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { AppLayout, AppTheme } from '@/constants/theme';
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
    ? '按需开启 · 点击切换'
    : `上限 ${maxRefreshRateHz ? `${Math.round(maxRefreshRateHz)} Hz` : '—'}`;
  const barColor = !enabled
    ? AppTheme.textSecondary
    : liveFps != null && liveFps < 30
      ? AppTheme.accentWarm
      : AppTheme.success;

  const content = (
    <>
      <Text style={styles.dashTitle}>显示与帧率</Text>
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
          styles.dashTile,
          expanded && styles.dashTileExpanded,
          pressed && { opacity: 0.8 },
        ]}
        onPress={onPress}
        accessibilityRole="button"
        accessibilityLabel="切换实时 FPS 采样"
      >
        {content}
      </Pressable>
    );
  }

  return (
    <View style={[styles.dashTile, expanded && styles.dashTileExpanded]}>{content}</View>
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
      style={styles.infoRow}
      onPress={() => onCopy('当前 UI 渲染帧率', display)}
    >
      <Text style={styles.infoLabel}>当前 UI 渲染帧率</Text>
      <Text
        style={[styles.infoValue, !enabled && styles.infoValueMuted]}
        numberOfLines={2}
      >
        {display}
      </Text>
    </Pressable>
  );
});

const styles = StyleSheet.create({
  dashTile: {
    width: '48.4%',
    flexGrow: 1,
    flexBasis: 190,
    padding: 13,
    borderRadius: AppLayout.cardRadius,
    backgroundColor: AppTheme.surface,
    borderWidth: 1,
    borderColor: AppTheme.border,
    gap: 5,
  },
  dashTileExpanded: {
    width: undefined,
    flex: 1,
    flexBasis: 0,
    flexShrink: 1,
    minWidth: 0,
  },
  dashTitle: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontWeight: '600',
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
  },
  infoLabel: {
    color: AppTheme.textSecondary,
    fontSize: 13,
  },
  infoValue: {
    flexShrink: 1,
    color: AppTheme.textPrimary,
    fontSize: 13,
    fontWeight: '600',
    textAlign: 'right',
    fontVariant: ['tabular-nums'],
  },
  infoValueMuted: {
    color: AppTheme.textSecondary,
    fontWeight: '500',
  },
});
