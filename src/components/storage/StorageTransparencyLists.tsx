import { Ionicons } from '@expo/vector-icons';
import React from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';

import { InfoBadge } from '@/components/ui';
import { AppTheme, DesignTokens } from '@/constants/theme';
import {
  formatStorageShortTimestamp,
  resolveBucketCleanabilityBadge,
  resolveKeychainMirrorBadge,
} from '@/lib/storage/storageDashboardModel';
import { formatBytesHuman } from '@/lib/storage/storagePolicy';
import type {
  AsyncStorageKeyReport,
  KeychainSlotReport,
  StorageBucketReport,
} from '@/lib/storage/storageTypes';

const MONO_FONT = Platform.OS === 'ios' ? 'Menlo' : 'monospace';

export function BucketRow({
  bucket,
  expanded,
  onToggle,
  isLast,
}: {
  bucket: StorageBucketReport;
  expanded: boolean;
  onToggle: () => void;
  isLast: boolean;
}): React.JSX.Element {
  const clean = resolveBucketCleanabilityBadge(bucket.cleanability);
  const hasSamples = bucket.samplePaths.length > 0;

  return (
    <View style={[styles.listRow, !isLast && styles.listRowBorder]}>
      <Pressable
        style={({ pressed }) => [
          styles.bucketHeader,
          pressed && hasSamples && styles.pressed,
        ]}
        onPress={hasSamples ? onToggle : undefined}
        disabled={!hasSamples}
        accessibilityRole={hasSamples ? 'button' : undefined}
        accessibilityState={hasSamples ? { expanded } : undefined}
      >
        <View style={styles.leftCol}>
          <View style={styles.rowTitleLine}>
            <Text style={styles.rowTitle}>{bucket.title}</Text>
            <InfoBadge label={clean.label} tone={clean.tone} size="xs" />
          </View>
          <Text style={styles.rowSubtitle}>{bucket.subtitle}</Text>
          <View style={styles.inlineBadges}>
            <Text style={styles.rowMetaText}>{bucket.fileCount} 个文件</Text>
            {bucket.oldestModifiedAt ? (
              <Text style={styles.rowMetaText}>
                {formatStorageShortTimestamp(bucket.oldestModifiedAt)} ~{' '}
                {formatStorageShortTimestamp(bucket.newestModifiedAt)}
              </Text>
            ) : null}
            {bucket.orphanTmpCount > 0 ? (
              <InfoBadge
                label={`中断残留 ${bucket.orphanTmpCount} (${formatBytesHuman(bucket.orphanTmpBytes)})`}
                tone="warm"
                size="xs"
              />
            ) : null}
            {bucket.duplicateImgCount > 0 ? (
              <InfoBadge
                label={`重复缓存 ${bucket.duplicateImgCount} (${formatBytesHuman(bucket.duplicateImgBytes)})`}
                tone="danger"
                size="xs"
              />
            ) : null}
          </View>
        </View>

        <View style={styles.rowRightCol}>
          <Text style={styles.rowSizeText}>{formatBytesHuman(bucket.bytes)}</Text>
          {hasSamples ? (
            <View style={styles.expandCue}>
              <Text style={styles.expandCueText}>{expanded ? '收起' : '抽样'}</Text>
              <Ionicons
                name={expanded ? 'chevron-up-outline' : 'chevron-down-outline'}
                size={15}
                color={AppTheme.textSecondary}
              />
            </View>
          ) : null}
        </View>
      </Pressable>

      {expanded && hasSamples ? (
        <View style={styles.samplePathsBox}>
          <Text style={styles.samplePathsTitle}>沙盒相对路径抽样（最多 5 条，已隐去本机绝对路径）</Text>
          {bucket.samplePaths.map((p, i) => (
            <Text key={`${bucket.id}-p-${i}`} style={styles.samplePathLine} numberOfLines={2}>
              {p}
            </Text>
          ))}
        </View>
      ) : null}
    </View>
  );
}

export function AsyncKeyRow({
  entry,
  isLast,
}: {
  entry: AsyncStorageKeyReport;
  isLast: boolean;
}): React.JSX.Element {
  return (
    <View style={[styles.listRow, !isLast && styles.listRowBorder]}>
      <View style={styles.rowTopSplit}>
        <View style={styles.leftCol}>
          <View style={styles.rowTitleLine}>
            <Text style={styles.rowTitle}>{entry.title}</Text>
            <InfoBadge label={entry.moduleLabel} tone="neutral" size="xs" />
          </View>
          <Text style={styles.rowSubtitle}>{entry.summaryText}</Text>
        </View>
        <Text style={styles.rowSizeText}>{formatBytesHuman(entry.bytes)}</Text>
      </View>

      <View style={styles.inlineBadges}>
        <InfoBadge
          label={entry.parseHealthy ? '结构正常' : '格式异常'}
          tone={entry.parseHealthy ? 'success' : 'danger'}
          size="xs"
        />
        <InfoBadge
          label={entry.canClearInL3 ? 'L3 可按需重置' : '受保护配置'}
          tone={entry.canClearInL3 ? 'warm' : 'accent'}
          size="xs"
        />
        {entry.itemCount !== null ? (
          <Text style={styles.rowMetaText}>{entry.itemCount} 项</Text>
        ) : null}
      </View>

      {entry.protectedReason ? (
        <Text style={styles.protectedReasonText}>保护说明：{entry.protectedReason}</Text>
      ) : null}
      <Text style={styles.monoKeyText} numberOfLines={1}>
        键名：{entry.key}
      </Text>
    </View>
  );
}

export function KeychainSlotRow({
  slot,
  isLast,
}: {
  slot: KeychainSlotReport;
  isLast: boolean;
}): React.JSX.Element {
  const mirror = resolveKeychainMirrorBadge(slot.mirrorSyncStatus);
  const ratio =
    slot.maxRecommendedBytes > 0 ? slot.bytes / slot.maxRecommendedBytes : 0;
  const nearLimit = slot.isBackupMirror && slot.bytes >= 1800;
  const meterColor =
    ratio > 1
      ? AppTheme.danger
      : nearLimit || ratio >= 0.85
        ? AppTheme.accentWarm
        : AppTheme.success;

  return (
    <View style={[styles.listRow, !isLast && styles.listRowBorder]}>
      <View style={styles.rowTopSplit}>
        <View style={styles.leftCol}>
          <View style={styles.rowTitleLine}>
            <View
              style={[
                styles.presenceDot,
                {
                  backgroundColor: slot.present
                    ? AppTheme.success
                    : AppTheme.textTertiary,
                },
              ]}
            />
            <Text style={styles.rowTitle}>{slot.title}</Text>
            <InfoBadge label={mirror.label} tone={mirror.tone} size="xs" />
          </View>
          <Text style={styles.rowSubtitle}>{slot.summaryText}</Text>
        </View>
        <Text style={[styles.rowSizeText, nearLimit && { color: AppTheme.accentWarm }]}>
          {slot.present ? `${slot.bytes} B` : '未写入'}
        </Text>
      </View>

      <View style={styles.meterBlock}>
        <View style={styles.metricBarTrack}>
          <View
            style={[
              styles.metricBarFill,
              {
                width: `${slot.present ? Math.max(3, Math.min(100, Math.round(ratio * 100))) : 0}%`,
                backgroundColor: meterColor,
              },
            ]}
          />
        </View>
        <View style={styles.slotMetaFooter}>
          <Text style={styles.monoKeyText} numberOfLines={1}>
            槽位：{slot.slotKey}
          </Text>
          <Text style={[styles.meterLabel, nearLimit && { color: AppTheme.accentWarm }]}>
            {slot.bytes} / {slot.maxRecommendedBytes} B
            {nearLimit ? '（接近 2 KB 安全上限）' : ''}
          </Text>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  listRow: {
    paddingHorizontal: 15,
    paddingVertical: 13,
    gap: 7,
  },
  listRowBorder: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: AppTheme.border,
  },
  pressed: {
    opacity: DesignTokens.interactive.pressedOpacity,
  },
  bucketHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 10,
  },
  rowTopSplit: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 10,
  },
  leftCol: {
    flex: 1,
    gap: 4,
  },
  rowTitleLine: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 7,
  },
  rowTitle: {
    color: AppTheme.textPrimary,
    fontSize: 13.5,
    fontWeight: '700',
  },
  rowSubtitle: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    lineHeight: 17,
  },
  inlineBadges: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 7,
  },
  rowMetaText: {
    color: AppTheme.textTertiary,
    fontSize: 11.5,
    fontVariant: ['tabular-nums'],
  },
  rowRightCol: {
    alignItems: 'flex-end',
    gap: 5,
  },
  rowSizeText: {
    color: AppTheme.textPrimary,
    fontSize: 13,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    fontFamily: MONO_FONT,
  },
  expandCue: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
  },
  expandCueText: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontWeight: '600',
  },
  samplePathsBox: {
    backgroundColor: DesignTokens.surface.recessed,
    borderRadius: DesignTokens.radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: DesignTokens.readOnly.hairlineBorder,
    padding: 10,
    gap: 4,
  },
  samplePathsTitle: {
    color: AppTheme.textTertiary,
    fontSize: 11,
    fontWeight: '600',
  },
  samplePathLine: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontFamily: MONO_FONT,
  },
  protectedReasonText: {
    color: AppTheme.textTertiary,
    fontSize: 11.5,
    lineHeight: 16,
  },
  monoKeyText: {
    color: AppTheme.textTertiary,
    fontSize: 10.5,
    fontFamily: MONO_FONT,
  },
  presenceDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  meterBlock: {
    gap: 5,
    paddingTop: 2,
  },
  metricBarTrack: {
    height: 5,
    borderRadius: 3,
    backgroundColor: 'rgba(255, 255, 255, 0.08)',
    overflow: 'hidden',
  },
  metricBarFill: {
    height: '100%',
    borderRadius: 3,
  },
  slotMetaFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  meterLabel: {
    color: AppTheme.textTertiary,
    fontSize: 11,
    fontVariant: ['tabular-nums'],
  },
});
