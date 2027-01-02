import { Ionicons } from '@expo/vector-icons';
import React from 'react';
import {
  Pressable,
  ScrollView,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';

import { FilterPill, InfoBadge, NoticeBanner } from '@/components/ui';
import { AppTheme } from '@/constants/theme';
import { formatCompactSize, formatNasStarLabel } from '@/lib/photo-cull/cullEngine';
import type {
  DupGroup,
  DuplicateCleanupPlan,
  DupScanMember,
  MarkOneStarTarget,
} from '@/lib/photo-cull/duplicateCleanupPlan';
import { formatShortVideoDuration } from '@/lib/photo-cull/videoStreamHelper';
import { formatBytes } from '@/lib/synology/formEncoding';

import { formatMtimeShort } from './DupMemberThumb';
import { duplicateCleanupStyles as styles } from './duplicateCleanupStyles';

type ManualDuplicateGroupItem = DuplicateCleanupPlan['needsManual'][number];

export type ManualFilter = 'all' | 'undecided' | 'already_one_star' | 'skipped';

export interface ManualGroupsSplit {
  alreadyOneStarGroupKeys: Set<string>;
  undecidedItems: ManualDuplicateGroupItem[];
  alreadyOneStarItems: ManualDuplicateGroupItem[];
  alreadyOneStarTargets: MarkOneStarTarget[];
  alreadyOneStarBytes: number;
}

export interface DuplicateManualSectionProps {
  plan: DuplicateCleanupPlan | null;
  manualFilter: ManualFilter;
  manualGroupsSplit: ManualGroupsSplit;
  visibleManualItems: readonly ManualDuplicateGroupItem[];
  videoDurationByMemberId: Readonly<Record<number, number>>;
  onChangeManualFilter: (filter: ManualFilter) => void;
  onGoCleanupAlreadyOneStar: () => void;
  onRestoreSkippedGroup: (groupKey: string) => void;
  onSkipManualGroup: (groupKey: string) => void;
  onOpenCompare: (group: DupGroup) => void;
  onOpenPreview: (member: DupScanMember, groupKey?: string) => void;
  onToggleManualMember: (
    group: DupGroup,
    memberId: number,
    suggestedKeepIds: readonly number[],
  ) => void;
  renderThumbnail: (
    member: DupScanMember,
    styleObj: StyleProp<ViewStyle>,
    compact?: boolean,
  ) => React.ReactNode;
}

export function DuplicateManualSection({
  plan,
  manualFilter,
  manualGroupsSplit,
  visibleManualItems,
  videoDurationByMemberId,
  onChangeManualFilter,
  onGoCleanupAlreadyOneStar,
  onRestoreSkippedGroup,
  onSkipManualGroup,
  onOpenCompare,
  onOpenPreview,
  onToggleManualMember,
  renderThumbnail,
}: DuplicateManualSectionProps) {
  return (
    <View style={styles.listStack}>
      {plan && plan.needsManual.length === 0 ? (
        <NoticeBanner
          tone="success"
          icon="checkmark-circle-outline"
          message="所有重复组均已按目录偏好匹配完成，无额外待人工核对项。"
        />
      ) : null}

      {manualGroupsSplit.alreadyOneStarItems.length > 0 ? (
        <NoticeBanner
          tone="accent"
          icon="trash-bin-outline"
          title={`其中 ${manualGroupsSplit.alreadyOneStarItems.length} 组已标过 1★ 淘汰（${formatCompactSize(manualGroupsSplit.alreadyOneStarBytes)}）`}
          message="同分辨率且体积差极小（多为写入星标/EXIF 元数据所致），无需逐组重新人工核对，可直接去阶段二确认删除。"
          actionLabel={`去清理 (${manualGroupsSplit.alreadyOneStarTargets.length})`}
          onPress={onGoCleanupAlreadyOneStar}
        />
      ) : null}

      {(plan?.needsManual.length ?? 0) > 0 || (plan?.skippedByUser.length ?? 0) > 0 ? (
        <>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.quickChipsRow}
          >
            <FilterPill
              label={`待决策 (${manualGroupsSplit.undecidedItems.length})`}
              selected={manualFilter === 'undecided'}
              onPress={() => onChangeManualFilter('undecided')}
            />
            {manualGroupsSplit.alreadyOneStarItems.length > 0 ? (
              <FilterPill
                label={`已标 1★ (${manualGroupsSplit.alreadyOneStarItems.length})`}
                selected={manualFilter === 'already_one_star'}
                onPress={() => onChangeManualFilter('already_one_star')}
              />
            ) : null}
            {(plan?.skippedByUser.length ?? 0) > 0 ? (
              <FilterPill
                label={`已选都保留 (${plan?.skippedByUser.length ?? 0})`}
                selected={manualFilter === 'skipped'}
                onPress={() => onChangeManualFilter('skipped')}
              />
            ) : null}
            <FilterPill
              label={`全部 (${plan?.needsManual.length ?? 0})`}
              selected={manualFilter === 'all'}
              onPress={() => onChangeManualFilter('all')}
            />
          </ScrollView>
          <Text style={styles.manualLegendText}>
            同秒连拍也可能带 _1/_2 后缀。确认是废片 → 点「标 1★ 淘汰这张」（阶段一只写星标，不直接删原片）；不同画面都想要 → 点右上角「都保留」。
          </Text>
        </>
      ) : null}

      {manualFilter === 'skipped' ? (
        (plan?.skippedByUser ?? []).length === 0 ? (
          <NoticeBanner
            tone="accent"
            icon="checkmark-done-outline"
            message="暂无已标记「都保留」的组。"
          />
        ) : (
          (plan?.skippedByUser ?? []).map((group) => (
            <View key={group.groupKey} style={styles.manualCard}>
              <View style={styles.manualHeaderRow}>
                <View style={{ flex: 1, gap: 4 }}>
                  <Text style={styles.manualTitle} numberOfLines={1}>
                    {group.label}
                  </Text>
                  <Text style={[styles.manualReason, { color: AppTheme.success }]}>
                    已选都保留（本次不标 1★）
                  </Text>
                </View>
                <Pressable
                  onPress={() => onRestoreSkippedGroup(group.groupKey)}
                  hitSlop={6}
                  style={styles.skipGroupBtn}
                >
                  <Text style={styles.skipGroupText}>撤销</Text>
                </Pressable>
              </View>
              <View style={styles.manualMembersGrid}>
                {group.members.map((m) => (
                  <View key={m.id} style={[styles.memberCard, styles.memberCardKeep]}>
                    <Pressable onPress={() => onOpenPreview(m, group.groupKey)}>
                      {renderThumbnail(m, styles.memberThumb, true)}
                    </Pressable>
                    <Text style={styles.memberFilename} numberOfLines={1}>
                      {m.filename}
                    </Text>
                    <Text style={styles.memberMeta}>{`#${m.id} · ${formatBytes(m.filesize)}`}</Text>
                  </View>
                ))}
              </View>
            </View>
          ))
        )
      ) : null}

      {manualFilter !== 'skipped'
        ? visibleManualItems.map((item) => {
            const { group } = item;
            const keepSet = new Set(item.effectiveKeepIds);
            const trashSet = new Set(item.effectiveTrashIds);
            const hasGroupTrash = trashSet.size > 0;
            const isAlreadyOneSide = manualGroupsSplit.alreadyOneStarGroupKeys.has(group.groupKey);
            const sizes = group.members.map((mm) => mm.filesize).filter((s) => s > 0);
            const tinyMetaDiff =
              sizes.length >= 2 &&
              Math.max(...sizes) > 0 &&
              Math.max(...sizes) - Math.min(...sizes) <= 256 * 1024 &&
              (Math.max(...sizes) - Math.min(...sizes)) / Math.max(...sizes) <= 0.01;

            return (
              <View key={group.groupKey} style={styles.manualCard}>
                <View style={styles.manualHeaderRow}>
                  <View style={{ flex: 1, gap: 4 }}>
                    <Text style={styles.manualTitle} numberOfLines={1}>
                      {group.label}
                    </Text>
                    <Text
                      style={[
                        styles.manualReason,
                        isAlreadyOneSide
                          ? { color: AppTheme.accent }
                          : item.reasonTone === 'danger'
                            ? { color: AppTheme.danger }
                            : item.reasonTone === 'warm'
                              ? { color: AppTheme.accentWarm }
                              : null,
                      ]}
                    >
                      {isAlreadyOneSide
                        ? '一侧已标 1★ 淘汰 · 无需重选，可直接去清理中心删除'
                        : item.reason}
                    </Text>
                  </View>
                  <View style={styles.manualHeaderActions}>
                    <Pressable
                      onPress={() => onOpenCompare(group)}
                      hitSlop={6}
                      style={styles.compareGroupBtn}
                    >
                      <Ionicons
                        name={
                          group.members.some((mm) => mm.kind === 'video')
                            ? 'film-outline'
                            : 'albums-outline'
                        }
                        size={13}
                        color={AppTheme.accentWarm}
                      />
                      <Text style={styles.compareGroupBtnText}>
                        {group.members.some((mm) => mm.kind === 'video')
                          ? '播放/关键帧对比'
                          : '并排对比'}
                      </Text>
                    </Pressable>
                    <Pressable
                      onPress={() => onSkipManualGroup(group.groupKey)}
                      hitSlop={6}
                      style={styles.keepAllGroupBtn}
                    >
                      <Ionicons name="checkmark-done-outline" size={13} color={AppTheme.success} />
                      <Text style={styles.keepAllGroupText}>都保留</Text>
                    </Pressable>
                  </View>
                </View>

                <View style={styles.diffTagsRow}>
                  {group.diffSummaryTags.map((tag) => (
                    <InfoBadge
                      key={tag}
                      label={tag}
                      tone={
                        tag.includes('星级不一致')
                          ? 'danger'
                          : tag.includes('大小差') ||
                              tag.includes('分辨率') ||
                              tag.includes('时长差')
                            ? 'warm'
                            : 'neutral'
                      }
                    />
                  ))}
                  {tinyMetaDiff ? <InfoBadge label="差异<1% · 疑为元数据" tone="accent" /> : null}
                </View>

                <View style={styles.manualMembersGrid}>
                  {group.members.map((m) => {
                    const isTrash = trashSet.has(m.id);
                    const isOnlyKeeper = keepSet.has(m.id) && keepSet.size <= 1;
                    const isNasAlreadyOne = !isTrash && m.rating === 1;
                    const statusPillLabel = isTrash
                      ? '待标 1★ 淘汰'
                      : isNasAlreadyOne
                        ? 'NAS 已是 1★'
                        : hasGroupTrash
                          ? '✓ 将保留'
                          : null;
                    const effectiveDur = videoDurationByMemberId[m.id] ?? m.durationSec;

                    return (
                      <View
                        key={m.id}
                        style={[
                          styles.memberCard,
                          isTrash
                            ? styles.memberCardTrash
                            : isNasAlreadyOne
                              ? styles.memberCardOneStar
                              : hasGroupTrash
                                ? styles.memberCardKeep
                                : null,
                        ]}
                      >
                        <Pressable
                          onPress={() => onOpenPreview(m, group.groupKey)}
                          style={{ position: 'relative' }}
                        >
                          {renderThumbnail(m, styles.memberThumb)}
                          {statusPillLabel ? (
                            <View
                              style={[
                                styles.memberStatusCornerPill,
                                isTrash
                                  ? styles.memberStatusCornerPillTrash
                                  : isNasAlreadyOne
                                    ? styles.memberStatusCornerPillOneStar
                                    : styles.memberStatusCornerPillKeep,
                              ]}
                            >
                              <Text
                                style={[
                                  styles.memberStatusCornerPillText,
                                  isTrash && { color: '#FFFFFF' },
                                  isNasAlreadyOne && { color: '#090D14' },
                                ]}
                              >
                                {statusPillLabel}
                              </Text>
                            </View>
                          ) : null}
                        </Pressable>
                        <Text style={styles.memberFilename} numberOfLines={1}>
                          {m.filename}
                        </Text>
                        <Text style={styles.memberPath} numberOfLines={2}>
                          {m.folderPath}
                        </Text>
                        <Text style={styles.memberMeta}>
                          {`#${m.id} · ${formatBytes(m.filesize)}${effectiveDur ? ` · ${formatShortVideoDuration(effectiveDur)}` : ''}`}
                        </Text>
                        <Text style={styles.memberMeta}>
                          {`${m.width}×${m.height} · ${formatNasStarLabel(m.rating)}`}
                        </Text>
                        <Text style={styles.memberMeta}>
                          {`写入 ${formatMtimeShort(m.mtimeSec)}`}
                        </Text>
                        <Pressable
                          onPress={() => onToggleManualMember(group, m.id, item.effectiveKeepIds)}
                          disabled={isOnlyKeeper}
                          style={[
                            styles.memberToggleBtn,
                            isTrash
                              ? styles.memberToggleBtnTrash
                              : isNasAlreadyOne
                                ? styles.memberToggleBtnOneStar
                                : isOnlyKeeper
                                  ? styles.memberToggleBtnKeep
                                  : styles.memberToggleBtnMarkAction,
                            isOnlyKeeper && { opacity: 0.72 },
                          ]}
                        >
                          <Ionicons
                            name={
                              isTrash
                                ? 'arrow-undo-outline'
                                : isNasAlreadyOne
                                  ? 'trash-outline'
                                  : isOnlyKeeper
                                    ? 'checkmark-circle'
                                    : 'flag-outline'
                            }
                            size={13}
                            color={
                              isTrash
                                ? '#FFFFFF'
                                : isNasAlreadyOne
                                  ? AppTheme.accentWarm
                                  : isOnlyKeeper
                                    ? AppTheme.success
                                    : AppTheme.danger
                            }
                          />
                          <Text
                            style={[
                              styles.memberToggleText,
                              isTrash && { color: '#FFFFFF' },
                              isNasAlreadyOne && { color: AppTheme.accentWarm },
                              !isTrash &&
                                !isNasAlreadyOne &&
                                !isOnlyKeeper && { color: AppTheme.danger },
                            ]}
                            numberOfLines={1}
                          >
                            {isTrash
                              ? '已标淘汰 · 点此恢复'
                              : isOnlyKeeper
                                ? '✓ 保留（至少留1份）'
                                : isNasAlreadyOne
                                  ? '已是1★ · 纳入清理'
                                  : hasGroupTrash
                                    ? '也标 1★ 淘汰'
                                    : '标 1★ 淘汰这张'}
                          </Text>
                        </Pressable>
                      </View>
                    );
                  })}
                </View>
              </View>
            );
          })
        : null}
    </View>
  );
}
