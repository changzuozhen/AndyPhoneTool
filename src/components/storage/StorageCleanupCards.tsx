import { Ionicons } from '@expo/vector-icons';
import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { ActionButton, InfoBadge } from '@/components/ui';
import { AppTheme, DesignTokens, computeMinTouchHitSlop } from '@/constants/theme';
import {
  L3_CLEANUP_OPTION_SPECS,
  formatStorageShortTimestamp,
  resolveCleanupTierImpactText,
  resolveFindingSeverityMeta,
} from '@/lib/storage/storageDashboardModel';
import { formatBytesHuman } from '@/lib/storage/storagePolicy';
import type {
  L3CleanupSelection,
  StorageCleanupReceipt,
  StorageHealthFinding,
  StorageRemediationAction,
  TieredCleanupPlan,
} from '@/lib/storage/storageTypes';

const EVIDENCE_TOGGLE_HIT_SLOP = computeMinTouchHitSlop(28);

export function FindingCard({
  finding,
  disabled,
  onAction,
}: {
  finding: StorageHealthFinding;
  disabled: boolean;
  onAction: (action: StorageRemediationAction) => void;
}): React.JSX.Element {
  const sev = resolveFindingSeverityMeta(finding.severity);
  const [showEvidence, setShowEvidence] = useState(finding.severity === 'danger');

  const borderColor =
    sev.tone === 'danger'
      ? 'rgba(255, 107, 107, 0.36)'
      : sev.tone === 'warm'
        ? 'rgba(255, 179, 71, 0.36)'
        : 'rgba(77, 163, 255, 0.32)';
  const bgColor =
    sev.tone === 'danger'
      ? DesignTokens.readOnly.badgeDangerBg
      : sev.tone === 'warm'
        ? DesignTokens.readOnly.badgeWarmBg
        : DesignTokens.readOnly.badgeAccentBg;
  const titleColor =
    sev.tone === 'danger'
      ? AppTheme.danger
      : sev.tone === 'warm'
        ? AppTheme.accentWarm
        : AppTheme.accent;

  return (
    <View style={[styles.findingCard, { backgroundColor: bgColor, borderColor }]}>
      <View style={styles.findingHeader}>
        <Ionicons name={sev.icon} size={18} color={titleColor} />
        <Text style={[styles.findingTitle, { color: titleColor }]}>{finding.title}</Text>
        <InfoBadge label={sev.label} tone={sev.tone} size="xs" />
      </View>

      <Text style={styles.findingDetail}>{finding.detail}</Text>

      {finding.evidenceText ? (
        <View style={styles.evidenceSection}>
          <Pressable
            onPress={() => setShowEvidence((prev) => !prev)}
            hitSlop={EVIDENCE_TOGGLE_HIT_SLOP}
            accessibilityRole="button"
            accessibilityState={{ expanded: showEvidence }}
            style={({ pressed }) => [styles.evidenceToggle, pressed && styles.pressed]}
          >
            <Text style={styles.evidenceToggleText}>
              {showEvidence ? '收起技术细节' : '查看检测依据与技术细节'}
            </Text>
            <Ionicons
              name={showEvidence ? 'chevron-up-outline' : 'chevron-down-outline'}
              size={13}
              color={AppTheme.textTertiary}
            />
          </Pressable>
          {showEvidence ? (
            <View style={styles.evidenceBox}>
              <Text style={styles.evidenceText}>{finding.evidenceText}</Text>
            </View>
          ) : null}
        </View>
      ) : null}

      {finding.recommendedAction && finding.recommendedActionLabel ? (
        <View style={styles.findingFooter}>
          <ActionButton
            label={finding.recommendedActionLabel}
            size="sm"
            variant={
              sev.tone === 'danger'
                ? 'destructiveSoft'
                : sev.tone === 'warm'
                  ? 'warmOutline'
                  : 'outline'
            }
            trailingIcon="arrow-forward-outline"
            disabled={disabled}
            onPress={() => onAction(finding.recommendedAction!)}
          />
        </View>
      ) : null}
    </View>
  );
}

function L3OptionCheckboxRow({
  checked,
  title,
  subtitle,
  onPress,
}: {
  checked: boolean;
  title: string;
  subtitle: string;
  onPress: () => void;
}): React.JSX.Element {
  return (
    <Pressable
      style={({ pressed }) => [
        styles.checkboxRow,
        checked && styles.checkboxRowActive,
        pressed && styles.pressed,
      ]}
      onPress={onPress}
      accessibilityRole="checkbox"
      accessibilityState={{ checked }}
    >
      <Ionicons
        name={checked ? 'checkbox' : 'square-outline'}
        size={20}
        color={checked ? AppTheme.danger : AppTheme.textSecondary}
      />
      <View style={styles.checkboxTextCol}>
        <Text style={styles.checkboxTitle}>{title}</Text>
        <Text style={styles.checkboxSub}>{subtitle}</Text>
      </View>
    </Pressable>
  );
}

export function CleanupPlanCard({
  plan,
  busyTier,
  disabled,
  l3Selection,
  onToggleL3,
  onExecute,
}: {
  plan: TieredCleanupPlan;
  busyTier: string | null;
  disabled: boolean;
  l3Selection: L3CleanupSelection;
  onToggleL3: (key: keyof L3CleanupSelection) => void;
  onExecute: () => void;
}): React.JSX.Element {
  const badgeTone =
    plan.riskTone === 'safe'
      ? 'success'
      : plan.riskTone === 'moderate'
        ? 'warm'
        : 'danger';

  const isL3 = plan.tier === 'L3';
  const l3HasSelection =
    l3Selection.clearLocalReviewedHistory ||
    l3Selection.clearResumeBookmarksAndRecentScopes ||
    l3Selection.clearUnknownAsyncKeys;
  const isRunningThis = busyTier === plan.tier;
  const impactText = plan.impactSummary ?? resolveCleanupTierImpactText(plan.tier);

  const buttonVariant =
    plan.tier === 'L1'
      ? 'primary'
      : plan.tier === 'L2'
        ? 'warm'
        : 'destructive';
  const buttonIcon =
    plan.tier === 'L1'
      ? 'sparkles-outline'
      : plan.tier === 'L2'
        ? 'trash-bin-outline'
        : 'warning-outline';
  const buttonLabel = isRunningThis
    ? '正在清理…'
    : plan.tier === 'L1'
      ? '立即执行无损清理（L1）'
      : plan.tier === 'L2'
        ? '确认并清理缓存与日志（L2）'
        : l3HasSelection
          ? '确认并执行历史重置（L3）'
          : '请先勾选上方要重置的项目';

  return (
    <View style={styles.card}>
      <View style={styles.cardPad}>
        <View style={styles.planTopRow}>
          <View style={styles.planTitleWrap}>
            <View style={styles.planTitleRow}>
              <Text style={styles.planTitle}>{plan.title}</Text>
              <InfoBadge label={plan.badgeLabel} tone={badgeTone} />
            </View>
            <Text style={styles.planEstText}>
              预计可释放：{formatBytesHuman(plan.estimatedFreedBytes)}
            </Text>
          </View>
        </View>

        <View style={styles.impactBox}>
          <Ionicons
            name="information-circle-outline"
            size={15}
            color={plan.riskTone === 'safe' ? AppTheme.success : AppTheme.accentWarm}
          />
          <Text style={styles.impactText}>清理后体感：{impactText}</Text>
        </View>

        <View style={styles.tagGroup}>
          <Text style={styles.tagGroupLabel}>本次将清理</Text>
          <View style={styles.pillsRow}>
            {plan.willClearLabels.map((label, i) => (
              <InfoBadge
                key={`clr-${i}`}
                label={label}
                tone={plan.riskTone === 'destructive' ? 'danger' : 'warm'}
              />
            ))}
          </View>
        </View>

        <View style={styles.tagGroup}>
          <Text style={styles.tagGroupLabel}>完整保留不受影响</Text>
          <View style={styles.pillsRow}>
            {plan.willPreserveLabels.map((label, i) => (
              <InfoBadge
                key={`keep-${i}`}
                label={label}
                tone="success"
                icon="shield-checkmark-outline"
              />
            ))}
          </View>
        </View>

        {isL3 ? (
          <View style={styles.l3CheckList}>
            {L3_CLEANUP_OPTION_SPECS.map((spec) => (
              <L3OptionCheckboxRow
                key={spec.key}
                checked={l3Selection[spec.key]}
                title={spec.title}
                subtitle={spec.subtitle}
                onPress={() => onToggleL3(spec.key)}
              />
            ))}
          </View>
        ) : null}

        {plan.blockedNote ? (
          <Text style={styles.blockedNoteText}>{plan.blockedNote}</Text>
        ) : null}

        <ActionButton
          label={buttonLabel}
          variant={buttonVariant}
          size="md"
          icon={buttonIcon}
          loading={isRunningThis}
          disabled={disabled || (isL3 && !l3HasSelection)}
          fullWidth
          onPress={onExecute}
        />
      </View>
    </View>
  );
}

export function CleanupReceiptCard({
  receipt,
}: {
  receipt: StorageCleanupReceipt;
}): React.JSX.Element {
  const tierLabel =
    receipt.tier === 'prune_quota'
      ? '配额智能裁剪'
      : receipt.tier === 'face_cache_only'
        ? '验脸加速缓存清理'
        : `${receipt.tier} 清理`;
  return (
    <View style={styles.receiptCard}>
      <View style={styles.receiptHeader}>
        <Ionicons name="receipt-outline" size={16} color={AppTheme.success} />
        <Text style={styles.receiptTitle}>清理核验回执 · {tierLabel}</Text>
        <Text style={styles.receiptTime}>
          {formatStorageShortTimestamp(receipt.executedAt)} · {receipt.durationMs} ms
        </Text>
      </View>

      <View style={styles.receiptStatsRow}>
        <View style={styles.receiptStat}>
          <Text style={styles.receiptStatLabel}>应用总占用变化</Text>
          <Text style={styles.receiptStatValue}>
            {formatBytesHuman(receipt.beforeAppBytes)} → {formatBytesHuman(receipt.afterAppBytes)}
          </Text>
        </View>
        <View style={styles.receiptStat}>
          <Text style={styles.receiptStatLabel}>实际释放空间</Text>
          <Text style={[styles.receiptStatValue, { color: AppTheme.success }]}>
            {formatBytesHuman(Math.max(0, receipt.freedBytes))}
          </Text>
        </View>
      </View>

      <View style={styles.pillsRow}>
        <InfoBadge label={`删除文件 ${receipt.deletedFilesCount}`} tone="neutral" />
        <InfoBadge label={`清理键值 ${receipt.clearedAsyncKeysCount}`} tone="neutral" />
        <InfoBadge
          label={`跳过使用中文件 ${receipt.skippedLockedFilesCount}`}
          tone={receipt.skippedLockedFilesCount > 0 ? 'warm' : 'neutral'}
        />
      </View>

      {receipt.notes.length > 0 ? (
        <View style={styles.receiptNotes}>
          {receipt.notes.map((note, idx) => (
            <Text key={`note-${idx}`} style={styles.receiptNoteLine}>
              • {note}
            </Text>
          ))}
        </View>
      ) : null}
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
  pressed: {
    opacity: DesignTokens.interactive.pressedOpacity,
  },
  findingCard: {
    borderRadius: DesignTokens.radius.lg,
    borderWidth: 1,
    padding: 13,
    gap: 8,
  },
  findingHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  findingTitle: {
    flex: 1,
    fontSize: 14,
    fontWeight: '700',
  },
  findingDetail: {
    color: AppTheme.textPrimary,
    fontSize: 12.5,
    lineHeight: 18,
  },
  evidenceSection: {
    gap: 6,
  },
  evidenceToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 4,
    paddingVertical: 2,
  },
  evidenceToggleText: {
    color: AppTheme.textTertiary,
    fontSize: 11.5,
    fontWeight: '600',
  },
  evidenceBox: {
    backgroundColor: DesignTokens.surface.recessed,
    borderRadius: DesignTokens.radius.sm,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: DesignTokens.readOnly.hairlineBorder,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  evidenceText: {
    color: AppTheme.textSecondary,
    fontSize: 11.5,
    lineHeight: 16,
    fontVariant: ['tabular-nums'],
  },
  findingFooter: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    paddingTop: 2,
  },
  planTopRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 8,
  },
  planTitleWrap: {
    flex: 1,
    gap: 4,
  },
  planTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
  },
  planTitle: {
    color: AppTheme.textPrimary,
    fontSize: 15,
    fontWeight: '700',
  },
  planEstText: {
    color: AppTheme.textSecondary,
    fontSize: 12.5,
    fontVariant: ['tabular-nums'],
  },
  impactBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 7,
    backgroundColor: DesignTokens.surface.recessed,
    borderRadius: DesignTokens.radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: DesignTokens.readOnly.hairlineBorder,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  impactText: {
    flex: 1,
    color: AppTheme.textPrimary,
    fontSize: 12,
    lineHeight: 17,
  },
  tagGroup: {
    gap: 6,
  },
  tagGroupLabel: {
    color: AppTheme.textTertiary,
    fontSize: 11.5,
    fontWeight: '600',
  },
  pillsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  l3CheckList: {
    gap: 8,
    paddingTop: 2,
  },
  checkboxRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    padding: 11,
    borderRadius: DesignTokens.radius.md,
    borderWidth: 1,
    borderColor: AppTheme.border,
    backgroundColor: DesignTokens.surface.recessed,
  },
  checkboxRowActive: {
    borderColor: 'rgba(255, 107, 107, 0.42)',
    backgroundColor: 'rgba(255, 107, 107, 0.08)',
  },
  checkboxTextCol: {
    flex: 1,
    gap: 3,
  },
  checkboxTitle: {
    color: AppTheme.textPrimary,
    fontSize: 13,
    fontWeight: '700',
  },
  checkboxSub: {
    color: AppTheme.textSecondary,
    fontSize: 11.5,
    lineHeight: 16,
  },
  blockedNoteText: {
    color: AppTheme.success,
    fontSize: 11.5,
    lineHeight: 16,
  },
  receiptCard: {
    backgroundColor: 'rgba(74, 222, 128, 0.07)',
    borderRadius: DesignTokens.radius.xl,
    borderWidth: 1,
    borderColor: 'rgba(74, 222, 128, 0.28)',
    padding: 14,
    gap: 10,
  },
  receiptHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
  },
  receiptTitle: {
    flex: 1,
    color: AppTheme.success,
    fontSize: 13.5,
    fontWeight: '700',
  },
  receiptTime: {
    color: AppTheme.textTertiary,
    fontSize: 11,
    fontVariant: ['tabular-nums'],
  },
  receiptStatsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
  },
  receiptStat: {
    flex: 1,
    minWidth: 140,
    gap: 2,
  },
  receiptStatLabel: {
    color: AppTheme.textSecondary,
    fontSize: 11,
  },
  receiptStatValue: {
    color: AppTheme.textPrimary,
    fontSize: 14,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  receiptNotes: {
    gap: 3,
  },
  receiptNoteLine: {
    color: AppTheme.textSecondary,
    fontSize: 11.5,
    lineHeight: 16,
  },
});
