import { Ionicons } from '@expo/vector-icons';
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { ActionButton, InfoBadge, TelemetryTile } from '@/components/ui';
import { AppTheme, DesignTokens } from '@/constants/theme';
import type { DownloadTaskItem } from '@/lib/synology/downloadStationClient';
import {
  type DownloadEmptyStateMeta,
  formatBytes,
  formatEta,
  formatSpeedBps,
} from '@/lib/synology/formEncoding';

const STATUS_META: Record<
  string,
  { label: string; color: string; tone: 'accent' | 'success' | 'warm' | 'danger' | 'neutral' }
> = {
  downloading: { label: '下载中', color: AppTheme.accent, tone: 'accent' },
  seeding: { label: '做种中', color: AppTheme.success, tone: 'success' },
  paused: { label: '已暂停', color: AppTheme.accentWarm, tone: 'warm' },
  finished: { label: '已完成', color: AppTheme.textSecondary, tone: 'neutral' },
  waiting: { label: '等待中', color: AppTheme.textSecondary, tone: 'neutral' },
  hash_checking: { label: '校验中', color: AppTheme.accent, tone: 'accent' },
  error: { label: '异常', color: AppTheme.danger, tone: 'danger' },
};

export function NasDownloadWelcomeCard({
  canQuickNasLogin,
  onPressConnect,
  onPressDemo,
}: {
  canQuickNasLogin: boolean;
  onPressConnect: () => void;
  onPressDemo: () => void;
}): React.JSX.Element {
  return (
    <View style={styles.welcomeCard}>
      <View style={styles.welcomeIconWrap}>
        <Ionicons name="cloud-download-outline" size={28} color={AppTheme.accent} />
      </View>
      <Text style={styles.welcomeTitle}>连接群晖 Download Station</Text>
      <Text style={styles.welcomeSub}>
        支持 QuickConnect 异地穿透与局域网自签 HTTPS 直连，可远程监控实时下载/做种速率、粘贴磁力链或上传 .torrent 种子文件。
      </Text>
      <View style={styles.welcomeBtnRow}>
        <ActionButton
          label={canQuickNasLogin ? '一键连接群晖 NAS' : '配置并登录群晖 NAS'}
          icon="key-outline"
          size="md"
          variant="primary"
          onPress={onPressConnect}
        />
        <ActionButton
          label="先看离线演示预览"
          icon="eye-outline"
          size="md"
          variant="secondary"
          onPress={onPressDemo}
        />
      </View>
    </View>
  );
}

export function NasDownloadSpeedHeroCard({
  heroLabel,
  loading,
  totalDown,
  totalUp,
  activeCount,
  totalCount,
  onRefresh,
}: {
  heroLabel: string;
  loading: boolean;
  totalDown: number;
  totalUp: number;
  activeCount: number;
  totalCount: number;
  onRefresh: () => void;
}): React.JSX.Element {
  return (
    <View style={styles.heroCard}>
      <View style={styles.heroTop}>
        <Text style={styles.heroLabel} numberOfLines={1}>
          {heroLabel}
        </Text>
        <ActionButton
          label="刷新"
          icon="refresh"
          size="sm"
          variant="ghost"
          loading={loading}
          onPress={onRefresh}
        />
      </View>

      <View style={styles.kpiRow}>
        <TelemetryTile
          label="总下行速率"
          value={`↓ ${formatSpeedBps(totalDown)}`}
          tone="success"
          style={styles.kpiTile}
        />
        <TelemetryTile
          label="总上行速率"
          value={`↑ ${formatSpeedBps(totalUp)}`}
          tone="accent"
          style={styles.kpiTile}
        />
        <TelemetryTile
          label="活跃 / 总任务"
          value={`${activeCount} / ${totalCount}`}
          tone="neutral"
          style={styles.kpiTile}
        />
      </View>
    </View>
  );
}

export function DownloadTaskCard({
  task,
  cardWidth,
  onTogglePause,
  onRequestRemove,
}: {
  task: DownloadTaskItem;
  cardWidth?: number;
  onTogglePause: () => void;
  onRequestRemove: () => void;
}): React.JSX.Element {
  const meta = STATUS_META[task.status] ?? {
    label: task.status,
    color: AppTheme.textSecondary,
    tone: 'neutral' as const,
  };
  const isPaused = task.status === 'paused';

  return (
    <View
      style={[
        styles.taskCard,
        cardWidth !== undefined && cardWidth > 0 ? { width: cardWidth } : null,
      ]}
    >
      <View style={styles.taskTop}>
        <Text style={styles.taskTitle} numberOfLines={2}>
          {task.title}
        </Text>
        <InfoBadge label={meta.label} tone={meta.tone} dot size="xs" />
      </View>

      <View style={styles.progressTrack}>
        <View
          style={[
            styles.progressFill,
            {
              width: `${Math.min(100, Math.max(0, task.progress * 100))}%`,
              backgroundColor: meta.color,
            },
          ]}
        />
      </View>

      <View style={styles.taskMetaRow}>
        <Text style={styles.taskMeta}>
          {(task.progress * 100).toFixed(1)}% · {formatBytes(task.size)}
        </Text>
        <Text style={styles.taskMeta} numberOfLines={1}>
          {task.speedDownload > 0
            ? `↓ ${formatSpeedBps(task.speedDownload)} · 剩余 ${formatEta(task.etaSeconds)}`
            : task.speedUpload > 0
              ? `↑ ${formatSpeedBps(task.speedUpload)}`
              : `目录：${task.destination || '默认'}`}
        </Text>
      </View>

      <View style={styles.taskActions}>
        <ActionButton
          label={isPaused ? '继续' : '暂停'}
          icon={isPaused ? 'play' : 'pause'}
          size="sm"
          variant="secondary"
          onPress={onTogglePause}
        />
        <ActionButton
          label="移除"
          icon="trash-outline"
          size="sm"
          variant="destructiveSoft"
          onPress={onRequestRemove}
        />
      </View>
    </View>
  );
}

export function DownloadEmptyStateCard({
  meta,
  onAction,
}: {
  meta: DownloadEmptyStateMeta;
  onAction: () => void;
}): React.JSX.Element {
  return (
    <View style={styles.emptyCard}>
      <Ionicons
        name={
          meta.actionKind === 'reset_filter' ? 'filter-outline' : 'cloud-download-outline'
        }
        size={26}
        color={AppTheme.textTertiary}
      />
      <Text style={styles.emptyTitle}>{meta.title}</Text>
      <Text style={styles.emptySub}>{meta.subtitle}</Text>
      <ActionButton
        label={meta.actionLabel}
        icon={
          meta.actionKind === 'reset_filter'
            ? 'refresh-outline'
            : meta.actionKind === 'open_login'
              ? 'key-outline'
              : 'add'
        }
        size="sm"
        variant="primary"
        onPress={onAction}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  welcomeCard: {
    backgroundColor: AppTheme.surface,
    borderRadius: DesignTokens.radius.xxl,
    borderWidth: 1,
    borderColor: AppTheme.border,
    padding: 22,
    alignItems: 'center',
    gap: 10,
  },
  welcomeIconWrap: {
    width: 52,
    height: 52,
    borderRadius: 26,
    backgroundColor: DesignTokens.interactive.outlineAccentBg,
    borderWidth: 1,
    borderColor: DesignTokens.interactive.outlineAccentBorder,
    alignItems: 'center',
    justifyContent: 'center',
  },
  welcomeTitle: {
    color: AppTheme.textPrimary,
    fontSize: 16,
    fontWeight: '800',
    textAlign: 'center',
  },
  welcomeSub: {
    color: AppTheme.textSecondary,
    fontSize: 12.5,
    lineHeight: 18,
    textAlign: 'center',
  },
  welcomeBtnRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: 10,
    paddingTop: 4,
  },
  heroCard: {
    backgroundColor: AppTheme.surface,
    borderRadius: DesignTokens.radius.xl,
    borderWidth: 1,
    borderColor: AppTheme.border,
    padding: 14,
    gap: 10,
  },
  heroTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  heroLabel: {
    flex: 1,
    color: AppTheme.textSecondary,
    fontSize: 12.5,
    fontWeight: '600',
  },
  kpiRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  kpiTile: {
    flex: 1,
    minWidth: 105,
  },
  taskCard: {
    backgroundColor: AppTheme.surface,
    borderRadius: DesignTokens.radius.xl,
    borderWidth: 1,
    borderColor: AppTheme.border,
    padding: 14,
    gap: 10,
  },
  taskTop: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 8,
  },
  taskTitle: {
    flex: 1,
    color: AppTheme.textPrimary,
    fontSize: 13.5,
    fontWeight: '700',
    lineHeight: 19,
  },
  progressTrack: {
    height: 6,
    borderRadius: 3,
    backgroundColor: DesignTokens.surface.recessed,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    borderRadius: 3,
  },
  taskMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 6,
  },
  taskMeta: {
    color: AppTheme.textSecondary,
    fontSize: 11.5,
    fontVariant: ['tabular-nums'],
  },
  taskActions: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 8,
  },
  emptyCard: {
    backgroundColor: AppTheme.surface,
    borderRadius: DesignTokens.radius.xl,
    borderWidth: 1,
    borderColor: AppTheme.border,
    padding: 24,
    alignItems: 'center',
    gap: 8,
  },
  emptyTitle: {
    color: AppTheme.textPrimary,
    fontSize: 14,
    fontWeight: '700',
    textAlign: 'center',
  },
  emptySub: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    lineHeight: 17,
    textAlign: 'center',
    paddingBottom: 4,
  },
});
