import React from 'react';
import { StyleSheet, Switch, Text, TextInput, View } from 'react-native';

import {
  ActionButton,
  FilterPill,
  InfoBadge,
  NoticeBanner,
} from '@/components/ui';
import { AppTheme, DesignTokens } from '@/constants/theme';
import type { CacheGcStatus } from '@/lib/storage/cacheGcScheduler';
import {
  type StorageDashboardViewModel,
  formatStoragePresetLabel,
} from '@/lib/storage/storageDashboardModel';
import {
  IMAGE_CACHE_PRESETS_MB,
  MAX_IMAGE_CACHE_MB,
  MIN_IMAGE_CACHE_MB,
  type ImageCacheByteBudgets,
  formatBytesHuman,
} from '@/lib/storage/storagePolicy';
import type {
  FaceCacheStorageSummary,
  LocalStorageSnapshot,
} from '@/lib/storage/storageTypes';

const MUTED_SYSTEM_BAR_COLOR = '#6B7280';
const UNKNOWN_RESIDUE_BAR_COLOR = '#94A3B8';
const FACE_INDEX_BAR_COLOR = '#A78BFA';

export function StorageDistributionCard({
  derived,
}: {
  derived: StorageDashboardViewModel;
}): React.JSX.Element {
  const legendItems = [
    {
      color: AppTheme.accent,
      label: '图片缓存',
      value: formatBytesHuman(derived.imageCacheBytes),
    },
    {
      color: FACE_INDEX_BAR_COLOR,
      label: '端侧验脸索引',
      value: formatBytesHuman(derived.faceIndexBytes),
    },
    {
      color: AppTheme.accentWarm,
      label: '临时导出与日志',
      value: formatBytesHuman(derived.tempAndLogsBytes),
    },
    {
      color: AppTheme.success,
      label: '文档与配置键值',
      value: formatBytesHuman(derived.docsAndAsyncBytes),
    },
    {
      color: MUTED_SYSTEM_BAR_COLOR,
      label: '系统运行时缓存',
      value: formatBytesHuman(derived.systemCacheBytes),
    },
    ...(derived.unknownBytes > 0
      ? [
          {
            color: UNKNOWN_RESIDUE_BAR_COLOR,
            label: '未归类文件',
            value: formatBytesHuman(derived.unknownBytes),
          },
        ]
      : []),
  ];

  return (
    <View style={styles.card}>
      <View style={styles.cardPad}>
        <View style={styles.distHeader}>
          <Text style={styles.cardTitle}>本地空间构成比例</Text>
          <Text style={styles.cardSubMeta}>{formatBytesHuman(derived.totalLocalBytes)}</Text>
        </View>
        <View style={styles.stackedBar}>
          {derived.imageCacheBytes > 0 ? (
            <View
              style={{
                flex: derived.imageCacheBytes / derived.distributionTotal,
                backgroundColor: AppTheme.accent,
              }}
            />
          ) : null}
          {derived.faceIndexBytes > 0 ? (
            <View
              style={{
                flex: derived.faceIndexBytes / derived.distributionTotal,
                backgroundColor: FACE_INDEX_BAR_COLOR,
              }}
            />
          ) : null}
          {derived.tempAndLogsBytes > 0 ? (
            <View
              style={{
                flex: derived.tempAndLogsBytes / derived.distributionTotal,
                backgroundColor: AppTheme.accentWarm,
              }}
            />
          ) : null}
          {derived.docsAndAsyncBytes > 0 ? (
            <View
              style={{
                flex: derived.docsAndAsyncBytes / derived.distributionTotal,
                backgroundColor: AppTheme.success,
              }}
            />
          ) : null}
          {derived.systemCacheBytes > 0 ? (
            <View
              style={{
                flex: derived.systemCacheBytes / derived.distributionTotal,
                backgroundColor: MUTED_SYSTEM_BAR_COLOR,
              }}
            />
          ) : null}
          {derived.unknownBytes > 0 ? (
            <View
              style={{
                flex: derived.unknownBytes / derived.distributionTotal,
                backgroundColor: UNKNOWN_RESIDUE_BAR_COLOR,
              }}
            />
          ) : null}
        </View>

        <View style={styles.legendGrid}>
          {legendItems.map((item) => (
            <View key={item.label} style={styles.legendItem}>
              <View style={[styles.legendDot, { backgroundColor: item.color }]} />
              <Text style={styles.legendLabel}>{item.label}</Text>
              <Text style={styles.legendValue}>{item.value}</Text>
            </View>
          ))}
        </View>
      </View>
    </View>
  );
}

export function StorageImageQuotaCard({
  snapshot,
  budgets,
  derived,
  gcStatus,
  customMbInput,
  onChangeCustomMbInput,
  onSelectPresetMb,
  onSubmitCustomMb,
  onToggleAutoEnforce,
  onPruneQuota,
  busyAction,
  isBusy,
}: {
  snapshot: LocalStorageSnapshot;
  budgets: ImageCacheByteBudgets;
  derived: StorageDashboardViewModel;
  gcStatus: CacheGcStatus;
  customMbInput: string;
  onChangeCustomMbInput: (text: string) => void;
  onSelectPresetMb: (mb: number) => void;
  onSubmitCustomMb: () => void;
  onToggleAutoEnforce: (next: boolean) => void;
  onPruneQuota: () => void;
  busyAction: string | null;
  isBusy: boolean;
}): React.JSX.Element {
  const barColor =
    derived.quotaTone === 'danger'
      ? AppTheme.danger
      : derived.quotaTone === 'warm'
        ? AppTheme.accentWarm
        : AppTheme.accent;

  return (
    <View style={styles.card}>
      <View style={styles.cardPad}>
        <View style={styles.quotaHeader}>
          <View style={styles.flexGap2}>
            <Text style={styles.cardTitle}>
              当前占用 {formatBytesHuman(snapshot.totalImageCacheBytes)} /{' '}
              {formatBytesHuman(budgets.maxTotalBytes)}
            </Text>
            <Text style={styles.cardSubMeta}>
              已用 {Math.round(derived.quotaRatio * 100)}% · 自动回收目标线{' '}
              {formatBytesHuman(budgets.targetPruneBytes)} · 文件{' '}
              {snapshot.totalImageCacheFiles} / {budgets.maxTotalFiles}
            </Text>
          </View>
          {gcStatus.running ? (
            <InfoBadge label="后台回收中…" tone="accent" dot />
          ) : derived.isOverPolicy ? (
            <InfoBadge label="超额 · 待后台回收" tone="warm" icon="time-outline" />
          ) : (
            <InfoBadge
              label={derived.quotaRatio >= 0.8 ? '接近上限' : '水位健康'}
              tone={derived.quotaTone}
              dot
            />
          )}
        </View>

        {gcStatus.running || derived.isOverPolicy ? (
          <NoticeBanner
            tone={gcStatus.running ? 'accent' : 'warm'}
            message={
              gcStatus.running
                ? '正在低优先级后台线程安全回收超额缓存，正常看图与滑卡审片不受影响。'
                : '当前缓存暂时超出设定上限，将在空闲或切入后台时自动裁剪最旧图片，不影响正常使用。'
            }
          />
        ) : null}

        <View style={styles.quotaTrack}>
          <View
            style={[
              styles.quotaFill,
              {
                width: `${Math.min(100, Math.max(2, Math.round(derived.quotaRatio * 100)))}%`,
                backgroundColor: barColor,
              },
            ]}
          />
        </View>

        <Text style={styles.budgetBreakdownText}>
          自动配额分配：NAS 加密图软上限 {formatBytesHuman(budgets.tlsCacheSoftMaxBytes)} · 渲染引擎磁盘上限{' '}
          {formatBytesHuman(budgets.iosExpoImageMaxDiskBytes)}
        </Text>

        <View style={styles.presetRow}>
          {IMAGE_CACHE_PRESETS_MB.map((mb) => (
            <FilterPill
              key={mb}
              size="sm"
              label={formatStoragePresetLabel(mb)}
              selected={snapshot.policy.maxImageCacheMb === mb}
              disabled={isBusy}
              onPress={() => onSelectPresetMb(mb)}
            />
          ))}
        </View>

        <View style={styles.customQuotaRow}>
          <View style={styles.customInputWrap}>
            <TextInput
              style={styles.customInput}
              value={customMbInput}
              onChangeText={onChangeCustomMbInput}
              keyboardType="number-pad"
              placeholder={`${MIN_IMAGE_CACHE_MB}–${MAX_IMAGE_CACHE_MB}`}
              placeholderTextColor={AppTheme.textSecondary}
              returnKeyType="done"
              onSubmitEditing={onSubmitCustomMb}
              editable={!isBusy}
            />
            <Text style={styles.customInputUnit}>MB</Text>
          </View>
          <ActionButton
            label="应用自定义上限"
            size="md"
            variant="primary"
            disabled={isBusy}
            onPress={onSubmitCustomMb}
          />
        </View>

        <View style={styles.switchRow}>
          <View style={styles.flexGap2}>
            <Text style={styles.switchTitle}>切入后台时自动回收超额缓存</Text>
            <Text style={styles.switchSub}>
              退回桌面时静默清理中断临时文件、重复缓存及超出上限的最旧图片
            </Text>
          </View>
          <Switch
            value={snapshot.policy.autoEnforceOnBackground}
            onValueChange={onToggleAutoEnforce}
            disabled={isBusy}
            trackColor={{ false: AppTheme.border, true: AppTheme.accent }}
          />
        </View>

        <ActionButton
          label="仅裁剪超额与残留缓存（保留常用热图）"
          icon="cut-outline"
          size="md"
          variant="outline"
          loading={busyAction === 'prune_quota'}
          disabled={isBusy}
          fullWidth
          onPress={onPruneQuota}
        />
      </View>
    </View>
  );
}

export function StorageFaceCacheCard({
  faceCacheSummary,
  busyAction,
  isBusy,
  onClearFaceCache,
}: {
  faceCacheSummary: FaceCacheStorageSummary;
  busyAction: string | null;
  isBusy: boolean;
  onClearFaceCache: () => void;
}): React.JSX.Element {
  const ratioPct = Math.min(
    100,
    Math.max(
      faceCacheSummary.entryCount > 0 || faceCacheSummary.fileBytes > 0 ? 2 : 0,
      Math.round(
        Math.max(
          faceCacheSummary.maxEntries > 0
            ? faceCacheSummary.entryCount / faceCacheSummary.maxEntries
            : 0,
          faceCacheSummary.maxBytes > 0
            ? faceCacheSummary.fileBytes / faceCacheSummary.maxBytes
            : 0,
        ) * 100,
      ),
    ),
  );

  return (
    <View style={styles.card}>
      <View style={styles.cardPad}>
        <View style={styles.quotaHeader}>
          <View style={styles.flexGap2}>
            <Text style={styles.cardTitle}>
              已加速 {faceCacheSummary.entryCount} / {faceCacheSummary.maxEntries} 张照片
            </Text>
            <Text style={styles.cardSubMeta}>
              本机 {faceCacheSummary.localCount} · NAS {faceCacheSummary.synologyCount} · 占用{' '}
              {formatBytesHuman(faceCacheSummary.fileBytes)} / 上限{' '}
              {formatBytesHuman(faceCacheSummary.maxBytes)}
            </Text>
          </View>
          <InfoBadge
            label={faceCacheSummary.corrupt ? '需重建索引' : '结构健康'}
            tone={faceCacheSummary.corrupt ? 'danger' : 'success'}
            dot
          />
        </View>

        <View style={styles.quotaTrack}>
          <View
            style={[
              styles.quotaFill,
              {
                width: `${ratioPct}%`,
                backgroundColor: faceCacheSummary.corrupt
                  ? AppTheme.danger
                  : FACE_INDEX_BAR_COLOR,
              },
            ]}
          />
        </View>

        <Text style={styles.budgetBreakdownText}>
          切图与重进审片台 0ms 直接定位人脸眼部焦点；仅存归一化坐标，不含任何原图或相册名
        </Text>

        <ActionButton
          label="仅清空验脸加速索引（下次看图自动重算）"
          icon="sparkles-outline"
          size="md"
          variant="secondary"
          loading={busyAction === 'face_cache_only'}
          disabled={isBusy}
          fullWidth
          onPress={onClearFaceCache}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: AppTheme.surface,
    borderRadius: DesignTokens.radius.xl,
    borderWidth: 1,
    borderColor: AppTheme.border,
    overflow: 'hidden',
  },
  cardPad: {
    padding: 16,
    gap: 12,
  },
  flexGap2: {
    flex: 1,
    gap: 2,
  },
  distHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  cardTitle: {
    color: AppTheme.textPrimary,
    fontSize: 14.5,
    fontWeight: '700',
  },
  cardSubMeta: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    lineHeight: 17,
    fontVariant: ['tabular-nums'],
  },
  stackedBar: {
    height: 10,
    borderRadius: 5,
    backgroundColor: DesignTokens.surface.recessed,
    flexDirection: 'row',
    overflow: 'hidden',
  },
  legendGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  legendItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minWidth: '45%',
  },
  legendDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  legendLabel: {
    color: AppTheme.textSecondary,
    fontSize: 12,
  },
  legendValue: {
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  quotaHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 10,
  },
  quotaTrack: {
    height: 8,
    borderRadius: 4,
    backgroundColor: DesignTokens.surface.recessed,
    overflow: 'hidden',
  },
  quotaFill: {
    height: '100%',
    borderRadius: 4,
  },
  budgetBreakdownText: {
    color: AppTheme.textTertiary,
    fontSize: 11.5,
    lineHeight: 16,
    fontVariant: ['tabular-nums'],
  },
  presetRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  customQuotaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  customInputWrap: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: DesignTokens.surface.recessed,
    borderRadius: DesignTokens.radius.lg,
    borderWidth: 1,
    borderColor: AppTheme.border,
    paddingHorizontal: 12,
    minHeight: 42,
  },
  customInput: {
    flex: 1,
    color: AppTheme.textPrimary,
    fontSize: 14,
    fontWeight: '600',
    paddingVertical: 8,
    fontVariant: ['tabular-nums'],
  },
  customInputUnit: {
    color: AppTheme.textTertiary,
    fontSize: 12,
    fontWeight: '700',
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingVertical: 4,
  },
  switchTitle: {
    color: AppTheme.textPrimary,
    fontSize: 13.5,
    fontWeight: '600',
  },
  switchSub: {
    color: AppTheme.textSecondary,
    fontSize: 11.5,
    lineHeight: 16,
  },
});
