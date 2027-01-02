/**
 * 智能初筛 · 疑点总览弹窗（Q4）：
 * - 单原生 Modal 呈现，轻点任意缩略图主体切换至 `CompareReviewStage`（零嵌套 Modal）。
 * - 顶栏下方展示作用域范围与一级状态筛选条（待确认 / 已处理 / 全部），默认只看「待确认」。
 * - 列表通过 `buildNormalizedSuspectEntries` 按统一拍摄时间升序排列（与胶片条、复核台同向）。
 * - 高置信待确认项右上角提供独立 34×34 复选框热区用于批量淘汰；已保留（>=2★/keep/favorite）、已排除与已淘汰项严格不入勾选项。
 * - 仅在作用域变更、全选/取消全选或批量提交后重置勾选状态，切 Tab 或从复核台返回不丢失勾选。
 */
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import React, { useEffect, useMemo, useState } from 'react';
import {
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import {
  QualityHelpButton,
  QualityHelpOverlay,
} from '@/components/photo-cull/QualityHelpOverlay';
import { AppTheme } from '@/constants/theme';
import {
  computeCompareAgreementRate,
  getSuspectReasonLabel,
  type QualityAssessment,
  type QualityEngineMode,
  type SuspectReason,
} from '@/lib/photo-cull/qualityScoring';
import {
  buildNormalizedSuspectEntries,
  type NormalizedSuspectEntry,
  type SuspectTriageStatusFilter,
} from '@/lib/photo-cull/suspectQueueModel';
import type { CullAsset, CullDecision, PendingMutation } from '@/lib/photo-cull/types';
import { resolveImageViewCachePolicy } from '@/lib/storage/storagePolicy';

export interface SuspectTriageModalProps {
  visible: boolean;
  isNasMode: boolean;
  engineMode: QualityEngineMode;
  assets: readonly CullAsset[];
  assessmentsById: Readonly<Record<string, QualityAssessment>>;
  falsePositiveIds: ReadonlySet<string>;
  pendingMutations: Readonly<Record<string, PendingMutation>>;
  reviewedIds: Readonly<Record<string, CullDecision>>;
  undoCount: number;
  scopeSummaryText?: string;
  globalNumberById?: Readonly<Record<string, number>>;
  undoLabel?: string;
  mapAssetUri: (asset: CullAsset) => CullAsset;
  onBatchReject: (assetIds: string[]) => void;
  onOpenCompare: (assetId: string, orderedSuspectIds: string[]) => void;
  onUndo?: () => void;
  onOpenScanSheet?: () => void;
  onClose: () => void;
}

type ReasonTab = 'all' | SuspectReason;
type CompareGroupTab = 'all' | 'agree' | 'system_only' | 'nima_only';

const REASON_TABS: readonly { id: ReasonTab; label: string }[] = [
  { id: 'all', label: '全部' },
  { id: 'blur', label: '失焦' },
  { id: 'blink', label: '闭眼' },
  { id: 'burst_inferior', label: '连拍次选' },
  { id: 'exposure', label: '曝光' },
  { id: 'low_quality', label: '低质量' },
];

const COMPARE_GROUP_TABS: readonly { id: CompareGroupTab; label: string }[] = [
  { id: 'all', label: '全部引擎' },
  { id: 'agree', label: '两引擎一致' },
  { id: 'system_only', label: '仅系统' },
  { id: 'nima_only', label: '仅 NIMA' },
];

const GRID_COLUMNS = 3;
const GRID_GAP = 6;
const HORIZONTAL_PADDING = 14;
const CONTENT_MAX_WIDTH = 760;

function pickThumbUri(asset: CullAsset): string {
  return asset.thumbUri || asset.previewUri || asset.uri;
}

function formatCardHourMinute(createdAt: number): string {
  if (!Number.isFinite(createdAt) || createdAt <= 0) return '--:--';
  const date = new Date(createdAt);
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function formatShortScore(
  assessment: QualityAssessment,
  engineMode: QualityEngineMode,
): string {
  if (
    engineMode === 'compare' &&
    assessment.systemScore !== undefined &&
    assessment.nimaScore !== undefined
  ) {
    return `系 ${assessment.systemScore.toFixed(2)} · N ${assessment.nimaScore.toFixed(1)}`;
  }
  if (assessment.effectiveSharpness !== undefined) {
    return `清晰 ${assessment.effectiveSharpness.toFixed(0)}`;
  }
  if (assessment.nimaScore !== undefined) {
    return `NIMA ${assessment.nimaScore.toFixed(1)}`;
  }
  if (assessment.systemScore !== undefined) {
    return `系统 ${assessment.systemScore.toFixed(2)}`;
  }
  return '';
}

function matchesCompareGroup(
  assessment: QualityAssessment,
  tab: CompareGroupTab,
): boolean {
  if (tab === 'all') return true;
  if (tab === 'agree') return assessment.enginesAgree === true;
  if (tab === 'system_only') {
    return assessment.systemIsSuspect === true && assessment.nimaIsSuspect === false;
  }
  return assessment.systemIsSuspect === false && assessment.nimaIsSuspect === true;
}

export function SuspectTriageModal({
  visible,
  isNasMode,
  engineMode,
  assets,
  assessmentsById,
  falsePositiveIds,
  pendingMutations,
  reviewedIds,
  undoCount,
  scopeSummaryText,
  globalNumberById,
  undoLabel,
  mapAssetUri,
  onBatchReject,
  onOpenCompare,
  onUndo,
  onOpenScanSheet,
  onClose,
}: SuspectTriageModalProps) {
  const insets = useSafeAreaInsets();
  const { width: vpW } = useWindowDimensions();

  const [statusFilter, setStatusFilter] = useState<SuspectTriageStatusFilter>('pending');
  const [reasonTab, setReasonTab] = useState<ReasonTab>('all');
  const [compareGroupTab, setCompareGroupTab] = useState<CompareGroupTab>('all');
  const [deselectedIds, setDeselectedIds] = useState<Set<string>>(() => new Set());
  const [helpOpen, setHelpOpen] = useState(false);

  useEffect(() => {
    if (!visible) {
      setHelpOpen(false);
    }
  }, [visible]);

  // 仅在扫描作用范围变更时清空取消勾选缓存，切 Tab 或从复核台返回时保留用户勾选
  useEffect(() => {
    setDeselectedIds(new Set());
  }, [scopeSummaryText]);

  const allEvaluated = useMemo(() => {
    const out: QualityAssessment[] = [];
    for (const asset of assets) {
      const a = assessmentsById[asset.id];
      if (a) out.push(a);
    }
    return out;
  }, [assets, assessmentsById]);

  const agreementSummary = useMemo(
    () => (engineMode === 'compare' ? computeCompareAgreementRate(allEvaluated) : null),
    [allEvaluated, engineMode],
  );

  const allSuspectEntries = useMemo<NormalizedSuspectEntry[]>(
    () =>
      buildNormalizedSuspectEntries({
        assets,
        assessmentsById,
        isNasMode,
        falsePositiveIds,
        pendingMutations,
        reviewedIds,
        globalNumberById,
      }),
    [
      assets,
      assessmentsById,
      falsePositiveIds,
      globalNumberById,
      isNasMode,
      pendingMutations,
      reviewedIds,
    ],
  );

  const statusCounts = useMemo(() => {
    let pending = 0;
    let handled = 0;
    for (const entry of allSuspectEntries) {
      if (entry.status === 'pending') pending += 1;
      else handled += 1;
    }
    return {
      pending,
      handled,
      all: allSuspectEntries.length,
    };
  }, [allSuspectEntries]);

  const statusFilteredEntries = useMemo(() => {
    if (statusFilter === 'all') return allSuspectEntries;
    if (statusFilter === 'pending') {
      return allSuspectEntries.filter((entry) => entry.status === 'pending');
    }
    return allSuspectEntries.filter((entry) => entry.status !== 'pending');
  }, [allSuspectEntries, statusFilter]);

  const reasonCounts = useMemo(() => {
    const counts: Record<ReasonTab, number> = {
      all: statusFilteredEntries.length,
      blur: 0,
      blink: 0,
      burst_inferior: 0,
      exposure: 0,
      low_quality: 0,
    };
    for (const entry of statusFilteredEntries) {
      for (const reason of entry.assessment.reasons) {
        counts[reason] += 1;
      }
    }
    return counts;
  }, [statusFilteredEntries]);

  const compareGroupCounts = useMemo(() => {
    const byReason =
      reasonTab === 'all'
        ? statusFilteredEntries
        : statusFilteredEntries.filter((entry) =>
            entry.assessment.reasons.includes(reasonTab),
          );
    const counts: Record<CompareGroupTab, number> = {
      all: byReason.length,
      agree: 0,
      system_only: 0,
      nima_only: 0,
    };
    for (const entry of byReason) {
      if (entry.assessment.enginesAgree === true) counts.agree += 1;
      else if (
        entry.assessment.systemIsSuspect === true &&
        entry.assessment.nimaIsSuspect === false
      ) {
        counts.system_only += 1;
      } else if (
        entry.assessment.systemIsSuspect === false &&
        entry.assessment.nimaIsSuspect === true
      ) {
        counts.nima_only += 1;
      }
    }
    return counts;
  }, [reasonTab, statusFilteredEntries]);

  const filteredItems = useMemo(() => {
    return statusFilteredEntries.filter((entry) => {
      if (reasonTab !== 'all' && !entry.assessment.reasons.includes(reasonTab)) {
        return false;
      }
      if (engineMode === 'compare' && !matchesCompareGroup(entry.assessment, compareGroupTab)) {
        return false;
      }
      return true;
    });
  }, [compareGroupTab, engineMode, reasonTab, statusFilteredEntries]);

  const selectableHighItems = useMemo(
    () =>
      filteredItems.filter(
        (entry) =>
          entry.assessment.confidence === 'high' && entry.status === 'pending',
      ),
    [filteredItems],
  );

  const selectedHighIds = useMemo(() => {
    return selectableHighItems
      .map((entry) => entry.asset.id)
      .filter((id) => !deselectedIds.has(id));
  }, [deselectedIds, selectableHighItems]);

  const orderedSuspectIds = useMemo(
    () => filteredItems.map((entry) => entry.asset.id),
    [filteredItems],
  );

  const allHighSelected =
    selectableHighItems.length > 0 && selectedHighIds.length === selectableHighItems.length;

  const contentWidth = Math.min(CONTENT_MAX_WIDTH, vpW);
  const cellSize = Math.floor(
    (contentWidth - HORIZONTAL_PADDING * 2 - GRID_GAP * (GRID_COLUMNS - 1)) / GRID_COLUMNS,
  );

  const handleToggleHighSelect = (assetId: string) => {
    if (Platform.OS !== 'web') {
      void Haptics.selectionAsync();
    }
    setDeselectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(assetId)) {
        next.delete(assetId);
      } else {
        next.add(assetId);
      }
      return next;
    });
  };

  const handleToggleSelectAllHigh = () => {
    if (Platform.OS !== 'web') {
      void Haptics.selectionAsync();
    }
    if (allHighSelected) {
      setDeselectedIds((prev) => {
        const next = new Set(prev);
        for (const item of selectableHighItems) {
          next.add(item.asset.id);
        }
        return next;
      });
    } else {
      setDeselectedIds((prev) => {
        const next = new Set(prev);
        for (const item of selectableHighItems) {
          next.delete(item.asset.id);
        }
        return next;
      });
    }
  };

  const handleConfirmBatchReject = () => {
    if (selectedHighIds.length === 0) return;
    if (Platform.OS !== 'web') {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    }
    onBatchReject(selectedHighIds);
    setDeselectedIds(new Set());
  };

  const primaryBatchLabel = isNasMode
    ? `将已勾选 ${selectedHighIds.length} 张标 1★`
    : `将已勾选 ${selectedHighIds.length} 张移入待删`;

  const renderGridCard = (entry: NormalizedSuspectEntry) => {
    const mapped = mapAssetUri(entry.asset);
    const thumbUri = pickThumbUri(mapped);
    const isHighSelectable =
      entry.assessment.confidence === 'high' && entry.status === 'pending';
    const isSelected = isHighSelectable && !deselectedIds.has(entry.asset.id);
    const primaryReason = entry.assessment.reasons[0];
    const extraReasonCount = Math.max(0, entry.assessment.reasons.length - 1);
    const scoreText = formatShortScore(entry.assessment, engineMode);
    const hhmm = formatCardHourMinute(entry.asset.createdAt);
    const posText =
      entry.globalNumber !== null ? `#${entry.globalNumber} · ${hhmm}` : hhmm;
    const isHandled = entry.status !== 'pending';

    return (
      <View
        key={entry.asset.id}
        style={[
          styles.gridCell,
          { width: cellSize, height: cellSize },
          isSelected && styles.gridCellSelected,
          entry.status === 'rejected' && styles.gridCellRejected,
          entry.status === 'kept' && styles.gridCellKept,
          entry.status === 'dismissed' && styles.gridCellDismissed,
        ]}
      >
        {/* 卡片主体：轻点统一进入对比复核台 */}
        <Pressable
          onPress={() => {
            if (Platform.OS !== 'web') void Haptics.selectionAsync();
            onOpenCompare(entry.asset.id, orderedSuspectIds);
          }}
          accessibilityRole="button"
          accessibilityLabel={`${entry.asset.filename}，${entry.assessment.summaryText}，轻点进入对比复核`}
          style={({ pressed }) => [
            StyleSheet.absoluteFill,
            pressed && { opacity: 0.82 },
          ]}
        >
          <Image
            source={{ uri: thumbUri }}
            cachePolicy={resolveImageViewCachePolicy(thumbUri)}
            contentFit="cover"
            transition={120}
            style={StyleSheet.absoluteFill}
          />

          {isHandled && (
            <View style={[StyleSheet.absoluteFill, styles.cellDimOverlay]} pointerEvents="none" />
          )}

          <View style={styles.cellTopRow} pointerEvents="none">
            <View style={styles.cellReasonPill}>
              <Text style={styles.cellReasonText} numberOfLines={1}>
                {primaryReason ? getSuspectReasonLabel(primaryReason) : '疑点'}
                {extraReasonCount > 0 ? ` +${extraReasonCount}` : ''}
              </Text>
            </View>

            {!isHighSelectable && entry.statusLabel ? (
              <View
                style={[
                  styles.statusBadge,
                  entry.status === 'rejected'
                    ? styles.statusBadgeReject
                    : entry.status === 'kept'
                      ? styles.statusBadgeKeep
                      : styles.statusBadgeDismissed,
                ]}
              >
                <Text
                  style={[
                    styles.statusBadgeText,
                    entry.status === 'dismissed' && styles.statusBadgeTextDismissed,
                  ]}
                  numberOfLines={1}
                >
                  {entry.statusLabel}
                </Text>
              </View>
            ) : !isHighSelectable && entry.status === 'pending' ? (
              <View style={styles.compareIconChip}>
                <Ionicons name="git-compare-outline" size={11} color="#FFD166" />
              </View>
            ) : null}
          </View>

          <View style={styles.cellBottomBar} pointerEvents="none">
            <Text style={styles.cellPositionText} numberOfLines={1}>
              {posText}
            </Text>
            {scoreText ? (
              <Text style={styles.cellScoreText} numberOfLines={1}>
                {scoreText}
              </Text>
            ) : null}
          </View>
        </Pressable>

        {/* 高置信 pending 卡片右上角独立 34×34 热区复选框（兄弟节点确保与卡片点击完全解耦） */}
        {isHighSelectable ? (
          <Pressable
            onPress={() => handleToggleHighSelect(entry.asset.id)}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: isSelected }}
            accessibilityLabel={`切换批量勾选 ${entry.asset.filename}`}
            style={styles.checkboxHitArea}
          >
            <View
              style={[
                styles.checkboxCircle,
                isSelected && styles.checkboxCircleSelected,
              ]}
            >
              {isSelected ? <Ionicons name="checkmark" size={12} color="#FFFFFF" /> : null}
            </View>
          </Pressable>
        ) : null}
      </View>
    );
  };

  const showBottomBar = selectableHighItems.length > 0;
  const resolvedUndoLabel = undoLabel ?? '撤销';

  const statusFilterOptions: readonly {
    id: SuspectTriageStatusFilter;
    label: string;
    count: number;
  }[] = [
    { id: 'pending', label: '待确认', count: statusCounts.pending },
    { id: 'handled', label: '已处理', count: statusCounts.handled },
    { id: 'all', label: '全部', count: statusCounts.all },
  ];

  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="fullScreen"
      onRequestClose={onClose}
    >
      <View style={[styles.root, { paddingTop: insets.top }]}>
        {/* 顶栏 */}
        <View style={styles.header}>
          <Pressable
            onPress={onClose}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="关闭疑点总览"
            style={styles.headerIconBtn}
          >
            <Ionicons name="close" size={20} color={AppTheme.textPrimary} />
          </Pressable>

          <View style={styles.headerCenter}>
            <Text style={styles.headerTitle} numberOfLines={1}>
              疑点总览
            </Text>
            <View
              style={[
                styles.headerCountBadge,
                statusCounts.pending === 0 && styles.headerCountBadgeDone,
              ]}
            >
              <Text
                style={[
                  styles.headerCountText,
                  statusCounts.pending === 0 && styles.headerCountTextDone,
                ]}
              >
                {statusCounts.pending === 0 ? '0 待审' : `${statusCounts.pending}`}
              </Text>
            </View>
          </View>

          <View style={styles.headerRight}>
            {undoCount > 0 && onUndo && (
              <Pressable
                onPress={onUndo}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel={resolvedUndoLabel}
                style={styles.headerPillBtn}
              >
                <Ionicons name="arrow-undo" size={14} color={AppTheme.accentWarm} />
                <Text style={styles.headerPillText} numberOfLines={1}>
                  {resolvedUndoLabel}
                </Text>
              </Pressable>
            )}
            {onOpenScanSheet && (
              <Pressable
                onPress={() => {
                  if (Platform.OS !== 'web') void Haptics.selectionAsync();
                  onOpenScanSheet();
                }}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel="打开初筛扫描面板"
                style={styles.headerPillBtn}
              >
                <Ionicons name="scan-outline" size={14} color={AppTheme.textPrimary} />
                <Text style={styles.headerPillText}>初筛</Text>
              </Pressable>
            )}
            <QualityHelpButton
              onPress={() => setHelpOpen(true)}
              accessibilityLabel="查看疑点总览说明"
            />
          </View>
        </View>

        {/* 范围摘要横幅 */}
        {scopeSummaryText ? (
          <View style={styles.scopeSummaryBar}>
            <Ionicons name="albums-outline" size={12} color={AppTheme.accentWarm} />
            <Text style={styles.scopeSummaryText} numberOfLines={1}>
              {scopeSummaryText}
            </Text>
          </View>
        ) : null}

        {/* 一级状态筛选条：待确认 | 已处理 | 全部 */}
        <View style={styles.statusFilterWrap}>
          <View style={styles.statusFilterTrack}>
            {statusFilterOptions.map((opt) => {
              const active = statusFilter === opt.id;
              return (
                <Pressable
                  key={opt.id}
                  onPress={() => {
                    if (active) return;
                    if (Platform.OS !== 'web') void Haptics.selectionAsync();
                    setStatusFilter(opt.id);
                  }}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  style={[
                    styles.statusFilterBtn,
                    active && styles.statusFilterBtnActive,
                  ]}
                >
                  <Text
                    style={[
                      styles.statusFilterText,
                      active && styles.statusFilterTextActive,
                    ]}
                    numberOfLines={1}
                  >
                    {opt.label} ({opt.count})
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        {/* 原因筛选 Tab */}
        <View style={styles.tabBarWrap}>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.tabScrollContent}
          >
            {REASON_TABS.map((tab) => {
              const count = reasonCounts[tab.id];
              const active = reasonTab === tab.id;
              return (
                <Pressable
                  key={tab.id}
                  onPress={() => {
                    if (Platform.OS !== 'web') void Haptics.selectionAsync();
                    setReasonTab(tab.id);
                  }}
                  style={[
                    styles.reasonTab,
                    active && styles.reasonTabActive,
                    !active && count === 0 && styles.reasonTabEmpty,
                  ]}
                >
                  <Text
                    style={[
                      styles.reasonTabText,
                      active && styles.reasonTabTextActive,
                    ]}
                  >
                    {tab.label}
                  </Text>
                  <Text
                    style={[
                      styles.reasonTabCount,
                      active && styles.reasonTabCountActive,
                    ]}
                  >
                    {count}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
        </View>

        {/* compare 模式：一致率与两引擎分组 */}
        {engineMode === 'compare' && agreementSummary && (
          <View style={styles.compareBanner}>
            <View style={styles.compareRateRow}>
              <Ionicons name="git-compare-outline" size={14} color={AppTheme.accentWarm} />
              <Text style={styles.compareRateText}>
                两引擎一致率{' '}
                <Text style={styles.compareRateValue}>
                  {agreementSummary.agreementRate !== null
                    ? `${Math.round(agreementSummary.agreementRate * 100)}%`
                    : '—'}
                </Text>
                {agreementSummary.comparableCount > 0
                  ? `（${agreementSummary.agreedCount}/${agreementSummary.comparableCount}）`
                  : ''}
              </Text>
              <Text style={styles.compareSubStats}>
                仅系统 {agreementSummary.systemOnlyCount} · 仅 NIMA {agreementSummary.nimaOnlyCount}
              </Text>
            </View>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.compareTabScroll}
            >
              {COMPARE_GROUP_TABS.map((tab) => {
                const active = compareGroupTab === tab.id;
                return (
                  <Pressable
                    key={tab.id}
                    onPress={() => {
                      if (Platform.OS !== 'web') void Haptics.selectionAsync();
                      setCompareGroupTab(tab.id);
                    }}
                    style={[
                      styles.compareTabPill,
                      active && styles.compareTabPillActive,
                    ]}
                  >
                    <Text
                      style={[
                        styles.compareTabText,
                        active && styles.compareTabTextActive,
                      ]}
                    >
                      {tab.label} {compareGroupCounts[tab.id]}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          </View>
        )}

        {/* 主列表：统一拍摄时间升序网格 */}
        <ScrollView
          style={styles.scroll}
          contentContainerStyle={[
            styles.scrollContent,
            {
              width: contentWidth,
              alignSelf: 'center',
              paddingBottom: (showBottomBar ? 114 : 28) + insets.bottom,
            },
          ]}
        >
          {filteredItems.length === 0 ? (
            <View style={styles.emptyWrap}>
              <Ionicons name="checkmark-circle-outline" size={44} color={AppTheme.success} />
              <Text style={styles.emptyTitle}>
                {allSuspectEntries.length === 0
                  ? '当前范围暂无检出疑点'
                  : statusFilter === 'pending' && statusCounts.pending === 0 && reasonTab === 'all'
                    ? '待确认疑点已全部处理'
                    : '当前筛选下没有疑点'}
              </Text>
              <Text style={styles.emptyDesc}>
                {allSuspectEntries.length === 0
                  ? '点击右上角「初筛」可开始或调整扫描范围。'
                  : statusFilter === 'pending' && statusCounts.pending === 0 && reasonTab === 'all'
                    ? `已处理 ${statusCounts.handled} 张照片，可切换上方「已处理」或「全部」复查。`
                    : '切换上方状态、原因 Tab 或引擎分组查看更多照片。'}
              </Text>
              <View style={styles.emptyActionsRow}>
                {reasonTab !== 'all' && (
                  <Pressable
                    onPress={() => setReasonTab('all')}
                    style={styles.emptyActionBtn}
                  >
                    <Text style={styles.emptyActionText}>查看全部原因</Text>
                  </Pressable>
                )}
                {statusFilter === 'pending' && statusCounts.handled > 0 && (
                  <Pressable
                    onPress={() => setStatusFilter('handled')}
                    style={styles.emptyActionBtn}
                  >
                    <Text style={styles.emptyActionText}>
                      查看已处理 ({statusCounts.handled})
                    </Text>
                  </Pressable>
                )}
              </View>
            </View>
          ) : (
            <View style={styles.section}>
              <View style={styles.sectionHeader}>
                <View style={styles.sectionTitleRow}>
                  <Ionicons name="time-outline" size={14} color={AppTheme.accentWarm} />
                  <Text style={styles.sectionTitle}>
                    按拍摄时间序（{filteredItems.length}）
                  </Text>
                </View>
                {selectableHighItems.length > 0 ? (
                  <Pressable
                    onPress={handleToggleSelectAllHigh}
                    hitSlop={6}
                    style={styles.selectAllBtn}
                  >
                    <Text style={styles.selectAllText}>
                      {allHighSelected
                        ? '取消全选高置信'
                        : `全选高置信 (${selectableHighItems.length})`}
                    </Text>
                  </Pressable>
                ) : null}
              </View>

              <View style={styles.scopeHintBox}>
                <Ionicons
                  name="information-circle-outline"
                  size={13}
                  color={AppTheme.accentWarm}
                  style={styles.scopeHintIcon}
                />
                <Text style={styles.sectionHint}>
                  轻点任意缩略图进入对比复核；
                  {selectableHighItems.length > 0
                    ? '高置信待确认项右上角复选框用于批量处理，已保留高星照自动受保护。'
                    : '按拍摄时间先后顺排，与复核台及胶片条保持同向。'}
                </Text>
              </View>

              <View style={styles.grid}>
                {filteredItems.map((entry) => renderGridCard(entry))}
              </View>
            </View>
          )}
        </ScrollView>

        {/* 高置信批量确认底栏 */}
        {showBottomBar && (
          <View
            style={[
              styles.bottomBar,
              { paddingBottom: Math.max(12, insets.bottom + 8) },
            ]}
          >
            <View style={styles.bottomBarInner}>
              <View style={styles.bottomInfo}>
                <Text style={styles.bottomCountText}>
                  已勾选 {selectedHighIds.length} / {selectableHighItems.length} 张高置信待确认项
                </Text>
                <Text style={styles.bottomSubText}>
                  不影响需对比区、未勾选项与已保留照片 ·{' '}
                  {isNasMode ? '仅标 1★ 淘汰，不删原文件' : '仅移入待删池'}（可整批撤销）
                </Text>
              </View>
              <Pressable
                onPress={handleConfirmBatchReject}
                disabled={selectedHighIds.length === 0}
                accessibilityRole="button"
                accessibilityLabel={primaryBatchLabel}
                style={({ pressed }) => [
                  styles.batchPrimaryBtn,
                  selectedHighIds.length === 0 && styles.batchPrimaryBtnDisabled,
                  pressed && selectedHighIds.length > 0 && { opacity: 0.85 },
                ]}
              >
                <Ionicons name="trash-outline" size={16} color="#FFFFFF" />
                <Text style={styles.batchPrimaryText}>{primaryBatchLabel}</Text>
              </Pressable>
            </View>
          </View>
        )}

        <QualityHelpOverlay
          visible={helpOpen}
          page="triage"
          isNasMode={isNasMode}
          onClose={() => setHelpOpen(false)}
        />
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: AppTheme.darkroom,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: 'rgba(255,255,255,0.1)',
  },
  headerIconBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: 'rgba(255,255,255,0.08)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerCenter: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  headerTitle: {
    color: AppTheme.textPrimary,
    fontSize: 16,
    fontWeight: '800',
  },
  headerCountBadge: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
    backgroundColor: 'rgba(239,68,68,0.22)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(239,68,68,0.55)',
  },
  headerCountBadgeDone: {
    backgroundColor: 'rgba(34,197,94,0.18)',
    borderColor: 'rgba(34,197,94,0.52)',
  },
  headerCountText: {
    color: '#FCA5A5',
    fontSize: 11,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  headerCountTextDone: {
    color: '#86EFAC',
  },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  headerPillBtn: {
    height: 32,
    maxWidth: 132,
    paddingHorizontal: 10,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.09)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.16)',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  headerPillText: {
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '700',
    flexShrink: 1,
  },
  scopeSummaryBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 7,
    backgroundColor: 'rgba(255,179,71,0.08)',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: 'rgba(255,179,71,0.2)',
  },
  scopeSummaryText: {
    flex: 1,
    color: AppTheme.accentWarm,
    fontSize: 11.5,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  statusFilterWrap: {
    paddingHorizontal: 14,
    paddingTop: 8,
    paddingBottom: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: 'rgba(255,255,255,0.08)',
  },
  statusFilterTrack: {
    flexDirection: 'row',
    padding: 3,
    borderRadius: 12,
    backgroundColor: 'rgba(255,255,255,0.06)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.1)',
    gap: 4,
  },
  statusFilterBtn: {
    flex: 1,
    height: 32,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 6,
  },
  statusFilterBtnActive: {
    backgroundColor: 'rgba(255,209,102,0.2)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,209,102,0.55)',
  },
  statusFilterText: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  statusFilterTextActive: {
    color: '#FFD166',
    fontWeight: '800',
  },
  tabBarWrap: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: 'rgba(255,255,255,0.08)',
  },
  tabScrollContent: {
    paddingHorizontal: 14,
    paddingVertical: 9,
    gap: 8,
  },
  reasonTab: {
    height: 32,
    paddingHorizontal: 12,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.07)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.1)',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  reasonTabActive: {
    backgroundColor: '#FFD166',
    borderColor: '#FDE68A',
  },
  reasonTabEmpty: {
    opacity: 0.5,
  },
  reasonTabText: {
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '700',
  },
  reasonTabTextActive: {
    color: '#090D14',
    fontWeight: '800',
  },
  reasonTabCount: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  reasonTabCountActive: {
    color: '#090D14',
  },
  compareBanner: {
    paddingHorizontal: 14,
    paddingTop: 10,
    paddingBottom: 8,
    gap: 8,
    backgroundColor: 'rgba(255,179,71,0.08)',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: 'rgba(255,179,71,0.22)',
  },
  compareRateRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexWrap: 'wrap',
  },
  compareRateText: {
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '600',
  },
  compareRateValue: {
    color: '#FFD166',
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  compareSubStats: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    marginLeft: 'auto',
  },
  compareTabScroll: {
    gap: 6,
  },
  compareTabPill: {
    height: 26,
    paddingHorizontal: 10,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.08)',
    justifyContent: 'center',
  },
  compareTabPillActive: {
    backgroundColor: 'rgba(255,209,102,0.25)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: '#FFD166',
  },
  compareTabText: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontWeight: '700',
  },
  compareTabTextActive: {
    color: '#FFD166',
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    paddingHorizontal: HORIZONTAL_PADDING,
    paddingTop: 12,
    gap: 16,
  },
  section: {
    gap: 8,
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  sectionTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  sectionTitle: {
    color: AppTheme.textPrimary,
    fontSize: 13.5,
    fontWeight: '800',
  },
  scopeHintBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 10,
    backgroundColor: 'rgba(255,179,71,0.08)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,179,71,0.28)',
  },
  scopeHintIcon: {
    marginTop: 1,
  },
  sectionHint: {
    flex: 1,
    color: AppTheme.textSecondary,
    fontSize: 11.5,
    lineHeight: 16,
  },
  selectAllBtn: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.09)',
  },
  selectAllText: {
    color: AppTheme.accentWarm,
    fontSize: 12,
    fontWeight: '700',
  },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: GRID_GAP,
  },
  gridCell: {
    borderRadius: 10,
    overflow: 'hidden',
    backgroundColor: '#11141B',
    borderWidth: 1.5,
    borderColor: 'rgba(255,255,255,0.1)',
  },
  gridCellSelected: {
    borderColor: '#EF4444',
    borderWidth: 2,
  },
  gridCellRejected: {
    borderColor: 'rgba(239,68,68,0.45)',
  },
  gridCellKept: {
    borderColor: 'rgba(34,197,94,0.5)',
  },
  gridCellDismissed: {
    borderColor: 'rgba(245,158,11,0.5)',
  },
  cellDimOverlay: {
    backgroundColor: 'rgba(0,0,0,0.42)',
  },
  cellTopRow: {
    position: 'absolute',
    top: 5,
    left: 5,
    right: 5,
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 4,
  },
  cellReasonPill: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    backgroundColor: 'rgba(10,12,18,0.82)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,179,71,0.55)',
    maxWidth: '66%',
  },
  cellReasonText: {
    color: '#FDE68A',
    fontSize: 10,
    fontWeight: '800',
  },
  checkboxHitArea: {
    position: 'absolute',
    top: 0,
    right: 0,
    width: 34,
    height: 34,
    alignItems: 'flex-end',
    justifyContent: 'flex-start',
    paddingTop: 5,
    paddingRight: 5,
    zIndex: 4,
  },
  checkboxCircle: {
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 1.5,
    borderColor: '#FFFFFF',
    backgroundColor: 'rgba(0,0,0,0.55)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkboxCircleSelected: {
    backgroundColor: '#DC2626',
    borderColor: '#FCA5A5',
  },
  statusBadge: {
    paddingHorizontal: 5,
    paddingVertical: 2,
    borderRadius: 5,
  },
  statusBadgeReject: {
    backgroundColor: '#DC2626',
  },
  statusBadgeKeep: {
    backgroundColor: 'rgba(22,163,74,0.92)',
  },
  statusBadgeDismissed: {
    backgroundColor: '#F59E0B',
  },
  statusBadgeText: {
    color: '#FFFFFF',
    fontSize: 9,
    fontWeight: '800',
  },
  statusBadgeTextDismissed: {
    color: '#090D14',
  },
  cellBottomBar: {
    position: 'absolute',
    bottom: 4,
    left: 4,
    right: 4,
    paddingHorizontal: 5,
    paddingVertical: 3,
    borderRadius: 6,
    backgroundColor: 'rgba(10,12,18,0.82)',
    gap: 1,
  },
  cellPositionText: {
    color: '#E5E7EB',
    fontSize: 9.5,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  cellScoreText: {
    color: '#FFD166',
    fontSize: 9,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  compareIconChip: {
    width: 19,
    height: 19,
    borderRadius: 9.5,
    backgroundColor: 'rgba(10,12,18,0.82)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyWrap: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 64,
    paddingHorizontal: 24,
    gap: 10,
  },
  emptyTitle: {
    color: AppTheme.textPrimary,
    fontSize: 16,
    fontWeight: '800',
    textAlign: 'center',
  },
  emptyDesc: {
    color: AppTheme.textSecondary,
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 19,
  },
  emptyActionsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: 8,
    marginTop: 6,
  },
  emptyActionBtn: {
    paddingHorizontal: 16,
    paddingVertical: 9,
    borderRadius: 999,
    backgroundColor: 'rgba(255,209,102,0.18)',
    borderWidth: 1,
    borderColor: '#FFD166',
  },
  emptyActionText: {
    color: '#FFD166',
    fontSize: 13,
    fontWeight: '700',
  },
  bottomBar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: 14,
    paddingTop: 10,
    backgroundColor: 'rgba(11,13,18,0.96)',
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: 'rgba(255,255,255,0.14)',
  },
  bottomBarInner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    maxWidth: CONTENT_MAX_WIDTH,
    width: '100%',
    alignSelf: 'center',
  },
  bottomInfo: {
    flex: 1,
    gap: 2,
  },
  bottomCountText: {
    color: AppTheme.textPrimary,
    fontSize: 13.5,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  bottomSubText: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    lineHeight: 15,
  },
  batchPrimaryBtn: {
    height: 44,
    paddingHorizontal: 16,
    borderRadius: 12,
    backgroundColor: '#DC2626',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    flexShrink: 0,
  },
  batchPrimaryBtnDisabled: {
    opacity: 0.4,
  },
  batchPrimaryText: {
    color: '#FFFFFF',
    fontSize: 13.5,
    fontWeight: '800',
  },
});
