import { Ionicons } from '@expo/vector-icons';
import React from 'react';
import { Pressable, Text, View } from 'react-native';

import { ActionButton } from '@/components/ui';
import { AppTheme } from '@/constants/theme';
import { formatCompactSize } from '@/lib/photo-cull/cullEngine';
import type {
  DupGroup,
  DuplicatePlanTotals,
  DupScanMember,
} from '@/lib/photo-cull/duplicateCleanupPlan';
import type { RunDuplicateScanResult } from '@/lib/photo-cull/duplicateScanRuntime';

import type { ManualGroupsSplit } from './DuplicateManualSection';
import { duplicateCleanupStyles as styles } from './duplicateCleanupStyles';

export type DuplicateModalStage = 'main' | 'confirm_mark' | 'done' | 'preview' | 'compare';

export interface DuplicateModalHeaderProps {
  stage: DuplicateModalStage;
  scanning: boolean;
  scanResult: RunDuplicateScanResult | null;
  currentScopeLabel: string;
  compareGroup: DupGroup | null;
  previewMember: DupScanMember | null;
  canCompareFromPreview: boolean;
  onBackOrClose: () => void;
  onOpenCompareFromPreview: () => void;
  onRescanOrStop: () => void;
}

export function DuplicateModalHeader({
  stage,
  scanning,
  scanResult,
  currentScopeLabel,
  compareGroup,
  previewMember,
  canCompareFromPreview,
  onBackOrClose,
  onOpenCompareFromPreview,
  onRescanOrStop,
}: DuplicateModalHeaderProps) {
  return (
    <View style={styles.header}>
      <Pressable onPress={onBackOrClose} hitSlop={8} style={styles.headerBackBtn}>
        <Ionicons
          name={stage === 'main' || stage === 'done' ? 'close' : 'chevron-back'}
          size={22}
          color={AppTheme.textPrimary}
        />
      </Pressable>
      <View style={{ flex: 1 }}>
        <Text style={styles.headerTitle} numberOfLines={1}>
          {stage === 'compare'
            ? `播放与关键帧对比${compareGroup ? ` · ${compareGroup.label}` : ''}`
            : stage === 'preview'
              ? previewMember?.kind === 'video'
                ? '副本视频查看'
                : '副本大图查看'
              : stage === 'confirm_mark'
                ? '确认标为 1★ 淘汰'
                : stage === 'done'
                  ? '已完成 1★ 标记'
                  : '重复照片扫描与去重建议'}
        </Text>
        <Text style={styles.headerSub} numberOfLines={1}>
          {stage === 'compare' && compareGroup
            ? `${compareGroup.members.length} 份副本 · ${compareGroup.diffSummaryTags.slice(0, 3).join(' · ') || '核对后可直接标记 1★'}`
            : scanResult && !scanning
              ? `${scanResult.scopeLabel} · 已扫 ${scanResult.scannedItemCount} 项`
              : currentScopeLabel}
        </Text>
      </View>
      {stage === 'preview' && canCompareFromPreview ? (
        <Pressable onPress={onOpenCompareFromPreview} hitSlop={6} style={styles.headerRescanBtn}>
          <Ionicons name="albums-outline" size={15} color={AppTheme.accentWarm} />
          <Text style={[styles.headerRescanText, { color: AppTheme.accentWarm }]}>整组对比</Text>
        </Pressable>
      ) : null}
      {stage === 'main' ? (
        <Pressable onPress={onRescanOrStop} hitSlop={6} style={styles.headerRescanBtn}>
          <Ionicons
            name={scanning ? 'stop-circle-outline' : 'refresh'}
            size={16}
            color={scanning ? AppTheme.danger : AppTheme.accent}
          />
          <Text style={[styles.headerRescanText, scanning && { color: AppTheme.danger }]}>
            {scanning ? '停止' : '重扫'}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

export interface DuplicateStickyFooterProps {
  totals: DuplicatePlanTotals;
  manualGroupsSplit: ManualGroupsSplit;
  scanning: boolean;
  bottomInset: number;
  onProceedConfirmMark: () => void;
  onGoCleanupAlreadyOneStar: () => void;
}

export function DuplicateStickyFooter({
  totals,
  manualGroupsSplit,
  scanning,
  bottomInset,
  onProceedConfirmMark,
  onGoCleanupAlreadyOneStar,
}: DuplicateStickyFooterProps) {
  return (
    <View style={[styles.stickyFooter, { paddingBottom: Math.max(12, bottomInset) }]}>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={styles.footerTitle}>
          {totals.totalTrashCount > 0
            ? `待标 1★ 清理 ${totals.totalTrashCount} 份 · 预计释放 ${formatCompactSize(totals.totalTrashBytes) || '0 B'}`
            : manualGroupsSplit.alreadyOneStarTargets.length > 0
              ? `已有 ${manualGroupsSplit.alreadyOneStarTargets.length} 份 1★ 淘汰 · 约 ${formatCompactSize(manualGroupsSplit.alreadyOneStarBytes)}`
              : '尚未选中待标 1★ 的副本'}
        </Text>
        <Text style={styles.footerSub} numberOfLines={1}>
          {`目录偏好 ${totals.autoTrashCount} 份 · 人工 ${totals.manualSelectedTrashCount} 份 · 未处理 ${manualGroupsSplit.undecidedItems.length} 组`}
        </Text>
      </View>
      {totals.totalTrashCount > 0 ? (
        <ActionButton
          label={`下一步：标 1★ (${totals.totalTrashCount})`}
          variant="destructive"
          disabled={scanning}
          onPress={onProceedConfirmMark}
        />
      ) : manualGroupsSplit.alreadyOneStarTargets.length > 0 ? (
        <ActionButton
          label={`去清理已标 1★ (${manualGroupsSplit.alreadyOneStarTargets.length})`}
          variant="warm"
          disabled={scanning}
          onPress={onGoCleanupAlreadyOneStar}
        />
      ) : (
        <ActionButton label="先点选要清理的副本" variant="outline" disabled onPress={() => {}} />
      )}
    </View>
  );
}
