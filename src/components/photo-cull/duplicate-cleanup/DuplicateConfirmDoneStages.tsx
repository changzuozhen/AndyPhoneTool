import React from 'react';
import { ActivityIndicator, ScrollView, Text, View } from 'react-native';

import { ActionButton, NoticeBanner } from '@/components/ui';
import { AppTheme } from '@/constants/theme';
import { formatCompactSize } from '@/lib/photo-cull/cullEngine';
import {
  buildNasCleanupAssetsFromMembers,
  type DuplicatePlanTotals,
  type MarkOneStarTarget,
} from '@/lib/photo-cull/duplicateCleanupPlan';
import type { CullAsset } from '@/lib/photo-cull/types';

import { scheduleAfterModalClose } from './dupThumbModel';
import { duplicateCleanupStyles as styles } from './duplicateCleanupStyles';

export interface MarkDoneSummary {
  succeededTargets: MarkOneStarTarget[];
  failedTargets: MarkOneStarTarget[];
  skippedAlreadyOneStarCount: number;
}

export interface DuplicateConfirmMarkStageProps {
  totals: DuplicatePlanTotals;
  markingBusy: boolean;
  markProgress: { done: number; total: number };
  onExecuteMarkOneStar: () => void;
  onBackToMain: () => void;
}

export function DuplicateConfirmMarkStage({
  totals,
  markingBusy,
  markProgress,
  onExecuteMarkOneStar,
  onBackToMain,
}: DuplicateConfirmMarkStageProps) {
  return (
    <ScrollView contentContainerStyle={styles.centeredStage}>
      <NoticeBanner
        tone="warm"
        icon="shield-checkmark-outline"
        title="安全两阶段清理：本次仅标 1★，不删除原文件"
        message="所有选中的多余副本将先写入 1★ 淘汰星标；完成后你可以立即进入阶段二二次确认删除，或随时在群晖里撤销。"
      />
      <View style={styles.confirmCard}>
        <View style={styles.confirmRow}>
          <Text style={styles.confirmLabel}>按目录偏好命中</Text>
          <Text style={styles.confirmVal}>
            {`${totals.autoGroupCount} 组 / ${totals.autoTrashCount} 份（${formatCompactSize(totals.autoTrashBytes)}）`}
          </Text>
        </View>
        <View style={styles.confirmRow}>
          <Text style={styles.confirmLabel}>人工核对已选</Text>
          <Text style={styles.confirmVal}>
            {`${totals.manualSelectedGroupCount} 组 / ${totals.manualSelectedTrashCount} 份（${formatCompactSize(totals.manualSelectedTrashBytes)}）`}
          </Text>
        </View>
        <View style={styles.divider} />
        <View style={styles.confirmRow}>
          <Text style={styles.confirmLabelStrong}>合计标 1★ 清理</Text>
          <Text style={[styles.confirmVal, { color: AppTheme.danger, fontSize: 16 }]}>
            {`${totals.totalTrashCount} 份 · ${formatCompactSize(totals.totalTrashBytes)}`}
          </Text>
        </View>
        {totals.alreadyOneStarCount > 0 ? (
          <Text style={styles.confirmHint}>
            {`其中 ${totals.alreadyOneStarCount} 份已经是 1★，将跳过重复写入。`}
          </Text>
        ) : null}
        {totals.unresolvedManualCount > 0 ? (
          <Text style={styles.confirmHint}>
            {`另有 ${totals.unresolvedManualCount} 组差异/未指定组暂未选中，本次不会处理。`}
          </Text>
        ) : null}
      </View>

      {markingBusy ? (
        <View style={styles.progressBox}>
          <ActivityIndicator size="small" color={AppTheme.accent} />
          <Text style={styles.progressText}>
            {`正在标记 1★：${markProgress.done} / ${markProgress.total}…`}
          </Text>
        </View>
      ) : null}

      <ActionButton
        label={
          markingBusy ? '正在标记 1★…' : `确认标为 1★ 淘汰（${totals.totalTrashCount} 份）`
        }
        variant="destructive"
        icon="flag-outline"
        loading={markingBusy}
        disabled={markingBusy}
        fullWidth
        onPress={onExecuteMarkOneStar}
      />
      <ActionButton
        label="返回继续调整"
        variant="ghost"
        disabled={markingBusy}
        fullWidth
        onPress={onBackToMain}
      />
    </ScrollView>
  );
}

export interface DuplicateDoneStageProps {
  markDoneInfo: MarkDoneSummary;
  onClose: () => void;
  onProceedToStageTwoCleanup: (assets: CullAsset[]) => void;
  onOpenGlobalOneStarCenter?: () => void;
  onBackToMain: () => void;
}

export function DuplicateDoneStage({
  markDoneInfo,
  onClose,
  onProceedToStageTwoCleanup,
  onOpenGlobalOneStarCenter,
  onBackToMain,
}: DuplicateDoneStageProps) {
  return (
    <ScrollView contentContainerStyle={styles.centeredStage}>
      <NoticeBanner
        tone={markDoneInfo.failedTargets.length > 0 ? 'warm' : 'success'}
        icon={
          markDoneInfo.failedTargets.length > 0 ? 'warning-outline' : 'checkmark-circle-outline'
        }
        title={`已标记 ${markDoneInfo.succeededTargets.length} 份重复副本为 1★ 淘汰`}
        message={
          markDoneInfo.failedTargets.length > 0
            ? `另有 ${markDoneInfo.failedTargets.length} 份写入失败，请稍后重试或返回查看。`
            : '原文件尚未删除。你可以立即前往阶段二勾选回收站确认后彻底释放空间，或留待稍后在「全局 1★ 清理中心」统一处理。'
        }
      />
      {markDoneInfo.succeededTargets.length > 0 ? (
        <ActionButton
          label={`前往阶段二删除这 ${markDoneInfo.succeededTargets.length} 份 1★ 副本`}
          icon="trash-bin-outline"
          variant="destructive"
          fullWidth
          onPress={() => {
            const assets = buildNasCleanupAssetsFromMembers(markDoneInfo.succeededTargets);
            scheduleAfterModalClose(onClose, () => {
              onProceedToStageTwoCleanup(assets);
            });
          }}
        />
      ) : null}
      {onOpenGlobalOneStarCenter ? (
        <ActionButton
          label="打开全局 1★ 清理中心"
          icon="layers-outline"
          variant="outline"
          fullWidth
          onPress={() => {
            scheduleAfterModalClose(onClose, () => {
              onOpenGlobalOneStarCenter();
            });
          }}
        />
      ) : null}
      <ActionButton
        label="返回继续处理其余差异项"
        variant="ghost"
        fullWidth
        onPress={onBackToMain}
      />
    </ScrollView>
  );
}
