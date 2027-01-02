import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import React from 'react';
import {
  Platform,
  Pressable,
  ScrollView,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';

import { InfoBadge, NoticeBanner } from '@/components/ui';
import { AppTheme } from '@/constants/theme';
import { formatCompactSize } from '@/lib/photo-cull/cullEngine';
import {
  applyAllPairSuggestions,
  applyKeepRoleProtection,
  applyPreferredRoleCleanup,
  buildEmptyDuplicatePreferences,
  type DuplicateCleanupPreferences,
  type DupScanMember,
  type FolderPairSuggestion,
} from '@/lib/photo-cull/duplicateCleanupPlan';

import { formatMtimeShort } from './DupMemberThumb';
import { duplicateCleanupStyles as styles } from './duplicateCleanupStyles';

type FolderPairChoice = DuplicateCleanupPreferences['pairChoiceByKey'][string];

export interface DuplicatePairCardProps {
  pair: FolderPairSuggestion;
  choice: FolderPairChoice | undefined;
  aProtected: boolean;
  bProtected: boolean;
  expanded: boolean;
  onToggleProtectFolder: (folderId: string) => void;
  onSetPairChoice: (pair: FolderPairSuggestion, choice: 'clean_a' | 'clean_b' | 'skip') => void;
  onToggleExpand: (pairKey: string) => void;
  onOpenPreview: (member: DupScanMember, groupKey?: string) => void;
  renderThumbnail: (
    member: DupScanMember,
    styleObj: StyleProp<ViewStyle>,
    compact?: boolean,
  ) => React.ReactNode;
}

export function DuplicatePairCard({
  pair,
  choice,
  aProtected,
  bProtected,
  expanded,
  onToggleProtectFolder,
  onSetPairChoice,
  onToggleExpand,
  onOpenPreview,
  renderThumbnail,
}: DuplicatePairCardProps) {
  const isCleanA = typeof choice === 'object' && choice?.cleanFolderId === pair.folderA.folderId;
  const isCleanB = typeof choice === 'object' && choice?.cleanFolderId === pair.folderB.folderId;
  const isSkip = choice === 'skip';

  return (
    <View style={styles.pairCard}>
      <View style={styles.pairHeaderRow}>
        <InfoBadge
          label={
            pair.exactGroupCount > 0
              ? `精确重复 ${pair.exactGroupCount} 组`
              : `差异 ${pair.diffGroupCount} 组`
          }
          tone={pair.exactGroupCount > 0 ? 'warm' : 'accent'}
        />
        {pair.exactWastedBytes > 0 ? (
          <InfoBadge label={`释放 ${formatCompactSize(pair.exactWastedBytes)}`} tone="accent" />
        ) : null}
        {pair.ratingConflictCount > 0 ? (
          <InfoBadge label={`星级冲突 ${pair.ratingConflictCount} 组`} tone="danger" />
        ) : null}
        {pair.mtimeDeltaDays !== null && Math.abs(pair.mtimeDeltaDays) >= 1 ? (
          <InfoBadge
            label={`写入差 ${Math.round(Math.abs(pair.mtimeDeltaDays))} 天`}
            tone="neutral"
          />
        ) : null}
      </View>

      <View style={styles.folderCompareBox}>
        <View
          style={[
            styles.folderRow,
            isCleanA && styles.folderRowClean,
            isCleanB && styles.folderRowKeep,
          ]}
        >
          <View style={styles.folderTagCol}>
            <InfoBadge
              label={`A · ${pair.folderA.roleLabel}`}
              tone={aProtected ? 'success' : isCleanA ? 'danger' : 'neutral'}
            />
            <Pressable
              onPress={() => onToggleProtectFolder(pair.folderA.folderId)}
              hitSlop={6}
              style={styles.lockBtn}
            >
              <Ionicons
                name={aProtected ? 'lock-closed' : 'lock-open-outline'}
                size={14}
                color={aProtected ? AppTheme.success : AppTheme.textSecondary}
              />
            </Pressable>
          </View>
          <Text style={styles.folderPathText} selectable>
            {pair.folderA.folderPath}
          </Text>
          <Text style={styles.folderSubMeta}>
            {`本次扫描 ${pair.folderA.totalItemsInScan} 项 · 中位写入 ${formatMtimeShort(pair.folderA.medianMtimeSec)}`}
          </Text>
        </View>

        <View
          style={[
            styles.folderRow,
            isCleanB && styles.folderRowClean,
            isCleanA && styles.folderRowKeep,
          ]}
        >
          <View style={styles.folderTagCol}>
            <InfoBadge
              label={`B · ${pair.folderB.roleLabel}`}
              tone={bProtected ? 'success' : isCleanB ? 'danger' : 'neutral'}
            />
            <Pressable
              onPress={() => onToggleProtectFolder(pair.folderB.folderId)}
              hitSlop={6}
              style={styles.lockBtn}
            >
              <Ionicons
                name={bProtected ? 'lock-closed' : 'lock-open-outline'}
                size={14}
                color={bProtected ? AppTheme.success : AppTheme.textSecondary}
              />
            </Pressable>
          </View>
          <Text style={styles.folderPathText} selectable>
            {pair.folderB.folderPath}
          </Text>
          <Text style={styles.folderSubMeta}>
            {`本次扫描 ${pair.folderB.totalItemsInScan} 项 · 中位写入 ${formatMtimeShort(pair.folderB.medianMtimeSec)}`}
          </Text>
        </View>
      </View>

      <Text style={styles.suggestionReasonText}>
        {`建议：${pair.suggestionReason}`}
        {pair.diffGroupCount > 0
          ? `（另含 ${pair.diffGroupCount} 组大小/分辨率有差异项，已转入「待人工核对」）`
          : ''}
      </Text>

      {pair.exactGroupCount > 0 ? (
        <View style={styles.pairChoiceRow}>
          <Pressable
            disabled={aProtected}
            onPress={() => onSetPairChoice(pair, 'clean_a')}
            style={[
              styles.choiceBtn,
              isCleanA && styles.choiceBtnDangerActive,
              aProtected && { opacity: 0.4 },
            ]}
          >
            <Text style={[styles.choiceBtnText, isCleanA && { color: '#FFFFFF' }]}>
              清理 A 留 B
            </Text>
          </Pressable>
          <Pressable
            disabled={bProtected}
            onPress={() => onSetPairChoice(pair, 'clean_b')}
            style={[
              styles.choiceBtn,
              isCleanB && styles.choiceBtnDangerActive,
              bProtected && { opacity: 0.4 },
            ]}
          >
            <Text style={[styles.choiceBtnText, isCleanB && { color: '#FFFFFF' }]}>
              清理 B 留 A
            </Text>
          </Pressable>
          <Pressable
            onPress={() => onSetPairChoice(pair, 'skip')}
            style={[styles.choiceBtn, isSkip && styles.choiceBtnNeutralActive]}
          >
            <Text style={styles.choiceBtnText}>暂不处理</Text>
          </Pressable>
        </View>
      ) : null}

      <Pressable onPress={() => onToggleExpand(pair.pairKey)} style={styles.expandSamplesBtn}>
        <Text style={styles.expandSamplesText}>
          {expanded ? '收起样本缩略图' : `展开样本（${pair.sampleGroups.length} 组）`}
        </Text>
        <Ionicons
          name={expanded ? 'chevron-up' : 'chevron-down'}
          size={14}
          color={AppTheme.textSecondary}
        />
      </Pressable>

      {expanded ? (
        <View style={styles.samplesWrap}>
          {pair.sampleGroups.map((g) => (
            <View key={g.groupKey} style={styles.sampleRow}>
              {g.members.slice(0, 2).map((m) => (
                <Pressable
                  key={m.id}
                  onPress={() => onOpenPreview(m, g.groupKey)}
                  style={styles.sampleThumbCell}
                >
                  {renderThumbnail(m, styles.sampleThumb, true)}
                  <Text style={styles.sampleCaption} numberOfLines={1}>
                    {`${m.filename} · #${m.id}`}
                  </Text>
                </Pressable>
              ))}
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

export interface DuplicatePairsSectionProps {
  folderPairSuggestions: readonly FolderPairSuggestion[];
  needsManualCount: number;
  prefs: DuplicateCleanupPreferences;
  expandedPairs: Readonly<Record<string, boolean>>;
  actionNotice: { tone: 'accent' | 'warm' | 'success'; message: string } | null;
  onChangePrefs: React.Dispatch<React.SetStateAction<DuplicateCleanupPreferences>>;
  onChangeActionNotice: (
    notice: { tone: 'accent' | 'warm' | 'success'; message: string } | null,
  ) => void;
  onSwitchToManualTab: () => void;
  onToggleProtectFolder: (folderId: string) => void;
  onSetPairChoice: (pair: FolderPairSuggestion, choice: 'clean_a' | 'clean_b' | 'skip') => void;
  onToggleExpandPair: (pairKey: string) => void;
  onOpenPreview: (member: DupScanMember, groupKey?: string) => void;
  renderThumbnail: (
    member: DupScanMember,
    styleObj: StyleProp<ViewStyle>,
    compact?: boolean,
  ) => React.ReactNode;
}

export function DuplicatePairsSection({
  folderPairSuggestions,
  needsManualCount,
  prefs,
  expandedPairs,
  actionNotice,
  onChangePrefs,
  onChangeActionNotice,
  onSwitchToManualTab,
  onToggleProtectFolder,
  onSetPairChoice,
  onToggleExpandPair,
  onOpenPreview,
  renderThumbnail,
}: DuplicatePairsSectionProps) {
  const applicableExactCount = folderPairSuggestions.filter(
    (s) => s.exactGroupCount > 0 && Boolean(s.suggestedCleanFolderId && s.suggestedKeepFolderId),
  ).length;
  const hasIpadExact = folderPairSuggestions.some(
    (s) =>
      s.exactGroupCount > 0 &&
      ((s.folderA.role === 'mobile_ipad' && s.folderB.role !== 'mobile_ipad') ||
        (s.folderB.role === 'mobile_ipad' && s.folderA.role !== 'mobile_ipad')),
  );

  return (
    <View style={styles.listStack}>
      {actionNotice ? (
        <NoticeBanner tone={actionNotice.tone} message={actionNotice.message} />
      ) : null}

      {folderPairSuggestions.length > 0 ? (
        <>
          {applicableExactCount === 0 ? (
            <NoticeBanner
              tone="warm"
              icon="eye-outline"
              message={`当前没有可自动处理的精确重复组，以下 ${folderPairSuggestions.length} 对目录均仅含大小或分辨率差异项，请前往「待人工核对」确认后再标 1★。`}
              actionLabel={`查看 ${needsManualCount} 组`}
              onPress={onSwitchToManualTab}
            />
          ) : null}
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.quickChipsRow}
          >
            <Pressable
              accessibilityState={{ disabled: applicableExactCount === 0 }}
              onPress={() => {
                if (applicableExactCount === 0) {
                  if (Platform.OS !== 'web') {
                    void Haptics.notificationAsync(
                      Haptics.NotificationFeedbackType.Warning,
                    ).catch(() => {});
                  }
                  onChangeActionNotice({
                    tone: 'warm',
                    message:
                      '当前无精确重复组可自动应用，请点击上方卡片或切换至「待人工核对」逐组确认。',
                  });
                  return;
                }
                if (Platform.OS !== 'web') {
                  void Haptics.selectionAsync().catch(() => {});
                }
                const nextPrefs = applyAllPairSuggestions(prefs, folderPairSuggestions);
                onChangePrefs(nextPrefs);
                const appliedCount = Object.values(nextPrefs.pairChoiceByKey).filter(
                  (c) => c && c !== 'skip',
                ).length;
                onChangeActionNotice(
                  appliedCount > 0
                    ? {
                        tone: 'success',
                        message: `已应用建议（当前 ${appliedCount} 对目录已设定清理方向）`,
                      }
                    : {
                        tone: 'warm',
                        message: '目标清理目录均已被保护锁定，未自动应用。',
                      },
                );
              }}
              style={[styles.quickChipPrimary, applicableExactCount === 0 && { opacity: 0.42 }]}
            >
              <Ionicons name="sparkles" size={13} color="#090D14" />
              <Text style={styles.quickChipPrimaryText}>
                {applicableExactCount > 0
                  ? `全部采用建议 (${applicableExactCount})`
                  : '全部采用建议'}
              </Text>
            </Pressable>

            <Pressable
              accessibilityState={{ disabled: !hasIpadExact }}
              onPress={() => {
                if (!hasIpadExact) {
                  if (Platform.OS !== 'web') {
                    void Haptics.notificationAsync(
                      Haptics.NotificationFeedbackType.Warning,
                    ).catch(() => {});
                  }
                  onChangeActionNotice({
                    tone: 'warm',
                    message: '当前无 iPad 备份相关的精确重复组可自动标记。',
                  });
                  return;
                }
                if (Platform.OS !== 'web') {
                  void Haptics.selectionAsync().catch(() => {});
                }
                onChangePrefs((prev) =>
                  applyPreferredRoleCleanup(prev, folderPairSuggestions, 'mobile_ipad'),
                );
                onChangeActionNotice({
                  tone: 'success',
                  message: '已为包含 iPad 备份的精确重复组设置优先清理方向。',
                });
              }}
              style={[styles.quickChip, !hasIpadExact && { opacity: 0.42 }]}
            >
              <Text style={styles.quickChipText}>优先清理 iPad 备份</Text>
            </Pressable>

            <Pressable
              onPress={() => {
                if (Platform.OS !== 'web') {
                  void Haptics.selectionAsync().catch(() => {});
                }
                onChangePrefs((prev) =>
                  applyKeepRoleProtection(prev, folderPairSuggestions, 'camera'),
                );
                onChangeActionNotice({
                  tone: 'accent',
                  message: '已锁定 /相机 主目录为保护保留状态。',
                });
              }}
              style={styles.quickChip}
            >
              <Ionicons name="shield-outline" size={13} color={AppTheme.success} />
              <Text style={styles.quickChipText}>保护 /相机 主目录</Text>
            </Pressable>

            <Pressable
              onPress={() => {
                onChangePrefs(buildEmptyDuplicatePreferences());
                onChangeActionNotice(null);
              }}
              style={styles.quickChip}
            >
              <Text style={styles.quickChipText}>清空偏好</Text>
            </Pressable>
          </ScrollView>
        </>
      ) : (
        <NoticeBanner
          tone="success"
          icon="checkmark-circle-outline"
          message="未发现跨目录重复组合，你可以切换到「待人工核对」查看同目录或有差异的副本。"
        />
      )}

      {folderPairSuggestions.map((pair) => (
        <DuplicatePairCard
          key={pair.pairKey}
          pair={pair}
          choice={prefs.pairChoiceByKey[pair.pairKey]}
          aProtected={prefs.protectedFolderIds.includes(pair.folderA.folderId)}
          bProtected={prefs.protectedFolderIds.includes(pair.folderB.folderId)}
          expanded={Boolean(expandedPairs[pair.pairKey])}
          onToggleProtectFolder={onToggleProtectFolder}
          onSetPairChoice={onSetPairChoice}
          onToggleExpand={onToggleExpandPair}
          onOpenPreview={onOpenPreview}
          renderThumbnail={renderThumbnail}
        />
      ))}
    </View>
  );
}
