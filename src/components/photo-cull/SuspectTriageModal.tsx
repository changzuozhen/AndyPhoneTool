/**
 * 智能初筛 · 疑点总览弹窗（Q4）：
 * - 单原生 Modal 呈现，点击「需对比」条目时交由上层切换至 `CompareReviewStage`（零嵌套 Modal）。
 * - 顶部按原因分 Tab（全部 · 失焦 · 闭眼 · 连拍次选 · 曝光 · 低质量），实时展示计数。
 * - `compare` 模式下额外展示两引擎一致率（复用 `computeCompareAgreementRate`）与「两引擎一致 / 仅系统 / 仅 NIMA」分组切换。
 * - 高置信区采用 3 列缩略图网格默认全选，点缩略图可取消勾选；底部主按钮严格区分 NAS「全部标 1★」与本机「全部待删」，派发可撤销批量 `RETAG_ASSET`。
 * - 需对比区点击任意一张进入 `CompareReviewStage`，并从该张开始按当前过滤顺序向后走。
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
import { resolveCurrentAssetMark } from '@/lib/photo-cull/cullEngine';
import {
  computeCompareAgreementRate,
  getSuspectReasonLabel,
  type QualityAssessment,
  type QualityEngineMode,
  type SuspectReason,
} from '@/lib/photo-cull/qualityScoring';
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

interface SuspectItem {
  asset: CullAsset;
  assessment: QualityAssessment;
  isFalsePositive: boolean;
  isRejected: boolean;
  isKept: boolean;
  markLabel: string | null;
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
  mapAssetUri,
  onBatchReject,
  onOpenCompare,
  onUndo,
  onOpenScanSheet,
  onClose,
}: SuspectTriageModalProps) {
  const insets = useSafeAreaInsets();
  const { width: vpW } = useWindowDimensions();

  const [reasonTab, setReasonTab] = useState<ReasonTab>('all');
  const [compareGroupTab, setCompareGroupTab] = useState<CompareGroupTab>('all');
  const [deselectedIds, setDeselectedIds] = useState<Set<string>>(() => new Set());
  const [helpOpen, setHelpOpen] = useState(false);

  useEffect(() => {
    if (!visible) {
      setHelpOpen(false);
    }
  }, [visible]);

  useEffect(() => {
    if (!visible) return;
    setDeselectedIds(new Set());
  }, [visible, reasonTab, compareGroupTab]);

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

  const allSuspectItems = useMemo<SuspectItem[]>(() => {
    const list: SuspectItem[] = [];
    for (const asset of assets) {
      const assessment = assessmentsById[asset.id];
      if (!assessment || assessment.reasons.length === 0 || !assessment.confidence) {
        continue;
      }
      const mark = resolveCurrentAssetMark({
        asset,
        pending: pendingMutations[asset.id] ?? null,
        reviewedDecision: reviewedIds[asset.id],
      });
      const isRejected = mark.isRejected;
      const isKept =
        mark.decision === 'keep' ||
        mark.decision === 'favorite' ||
        (isNasMode && typeof mark.starRating === 'number' && mark.starRating >= 2);
      const markLabel = isRejected
        ? isNasMode
          ? '1★'
          : '待删'
        : isKept
          ? isNasMode && mark.starRating
            ? `${mark.starRating}★`
            : '已留'
          : null;
      list.push({
        asset,
        assessment,
        isFalsePositive: falsePositiveIds.has(asset.id),
        isRejected,
        isKept,
        markLabel,
      });
    }
    return list;
  }, [assets, assessmentsById, falsePositiveIds, isNasMode, pendingMutations, reviewedIds]);

  const reasonCounts = useMemo(() => {
    const counts: Record<ReasonTab, number> = {
      all: allSuspectItems.length,
      blur: 0,
      blink: 0,
      burst_inferior: 0,
      exposure: 0,
      low_quality: 0,
    };
    for (const item of allSuspectItems) {
      for (const reason of item.assessment.reasons) {
        counts[reason] += 1;
      }
    }
    return counts;
  }, [allSuspectItems]);

  const compareGroupCounts = useMemo(() => {
    const byReason =
      reasonTab === 'all'
        ? allSuspectItems
        : allSuspectItems.filter((item) => item.assessment.reasons.includes(reasonTab));
    const counts: Record<CompareGroupTab, number> = {
      all: byReason.length,
      agree: 0,
      system_only: 0,
      nima_only: 0,
    };
    for (const item of byReason) {
      if (item.assessment.enginesAgree === true) counts.agree += 1;
      else if (
        item.assessment.systemIsSuspect === true &&
        item.assessment.nimaIsSuspect === false
      ) {
        counts.system_only += 1;
      } else if (
        item.assessment.systemIsSuspect === false &&
        item.assessment.nimaIsSuspect === true
      ) {
        counts.nima_only += 1;
      }
    }
    return counts;
  }, [allSuspectItems, reasonTab]);

  const filteredItems = useMemo(() => {
    return allSuspectItems.filter((item) => {
      if (reasonTab !== 'all' && !item.assessment.reasons.includes(reasonTab)) {
        return false;
      }
      if (engineMode === 'compare' && !matchesCompareGroup(item.assessment, compareGroupTab)) {
        return false;
      }
      return true;
    });
  }, [allSuspectItems, compareGroupTab, engineMode, reasonTab]);

  const highConfidenceItems = useMemo(
    () => filteredItems.filter((item) => item.assessment.confidence === 'high'),
    [filteredItems],
  );

  const compareConfidenceItems = useMemo(
    () => filteredItems.filter((item) => item.assessment.confidence !== 'high'),
    [filteredItems],
  );

  const selectableHighItems = useMemo(
    () => highConfidenceItems.filter((item) => !item.isRejected && !item.isFalsePositive),
    [highConfidenceItems],
  );

  const selectedHighIds = useMemo(() => {
    return selectableHighItems
      .map((item) => item.asset.id)
      .filter((id) => !deselectedIds.has(id));
  }, [deselectedIds, selectableHighItems]);

  const orderedSuspectIds = useMemo(
    () => [...compareConfidenceItems, ...highConfidenceItems].map((item) => item.asset.id),
    [compareConfidenceItems, highConfidenceItems],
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
      setDeselectedIds(new Set(selectableHighItems.map((i) => i.asset.id)));
    } else {
      setDeselectedIds(new Set());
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
    ? `全部标 1★${selectedHighIds.length > 0 ? `（${selectedHighIds.length}）` : ''}`
    : `全部待删${selectedHighIds.length > 0 ? `（${selectedHighIds.length}）` : ''}`;

  const renderGridCard = (item: SuspectItem, mode: 'high' | 'compare') => {
    const mapped = mapAssetUri(item.asset);
    const thumbUri = pickThumbUri(mapped);
    const canSelect = mode === 'high' && !item.isRejected && !item.isFalsePositive;
    const isSelected = canSelect && !deselectedIds.has(item.asset.id);
    const primaryReason = item.assessment.reasons[0];
    const extraReasonCount = Math.max(0, item.assessment.reasons.length - 1);
    const scoreText = formatShortScore(item.assessment, engineMode);

    return (
      <Pressable
        key={item.asset.id}
        onPress={() => {
          if (mode === 'high' && canSelect) {
            handleToggleHighSelect(item.asset.id);
          } else {
            if (Platform.OS !== 'web') void Haptics.selectionAsync();
            onOpenCompare(item.asset.id, orderedSuspectIds);
          }
        }}
        onLongPress={() => {
          if (Platform.OS !== 'web') void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
          onOpenCompare(item.asset.id, orderedSuspectIds);
        }}
        accessibilityRole="button"
        accessibilityLabel={`${item.asset.filename}，${item.assessment.summaryText}`}
        style={({ pressed }) => [
          styles.gridCell,
          { width: cellSize, height: cellSize },
          isSelected && styles.gridCellSelected,
          item.isRejected && styles.gridCellRejected,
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

        {(item.isRejected || item.isFalsePositive) && (
          <View style={[StyleSheet.absoluteFill, styles.cellDimOverlay]} pointerEvents="none" />
        )}

        <View style={styles.cellTopRow} pointerEvents="none">
          <View style={styles.cellReasonPill}>
            <Text style={styles.cellReasonText} numberOfLines={1}>
              {primaryReason ? getSuspectReasonLabel(primaryReason) : '疑点'}
              {extraReasonCount > 0 ? ` +${extraReasonCount}` : ''}
            </Text>
          </View>

          {mode === 'high' && canSelect ? (
            <View
              style={[
                styles.checkboxCircle,
                isSelected && styles.checkboxCircleSelected,
              ]}
            >
              {isSelected && <Ionicons name="checkmark" size={12} color="#FFFFFF" />}
            </View>
          ) : item.isFalsePositive ? (
            <View style={styles.fpBadge}>
              <Text style={styles.fpBadgeText}>误报</Text>
            </View>
          ) : item.markLabel ? (
            <View
              style={[
                styles.markBadge,
                item.isRejected ? styles.markBadgeReject : styles.markBadgeKeep,
              ]}
            >
              <Text style={styles.markBadgeText}>{item.markLabel}</Text>
            </View>
          ) : null}
        </View>

        <View style={styles.cellBottomRow} pointerEvents="none">
          {scoreText ? (
            <Text style={styles.cellScoreText} numberOfLines={1}>
              {scoreText}
            </Text>
          ) : (
            <View />
          )}
          {mode === 'compare' && (
            <View style={styles.compareIconChip}>
              <Ionicons name="git-compare-outline" size={10} color="#FFD166" />
            </View>
          )}
        </View>
      </Pressable>
    );
  };

  const showBottomBar = selectableHighItems.length > 0;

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
            <View style={styles.headerCountBadge}>
              <Text style={styles.headerCountText}>{allSuspectItems.length}</Text>
            </View>
          </View>

          <View style={styles.headerRight}>
            {undoCount > 0 && onUndo && (
              <Pressable
                onPress={onUndo}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel="撤销上一步操作"
                style={styles.headerPillBtn}
              >
                <Ionicons name="arrow-undo" size={14} color={AppTheme.accentWarm} />
                <Text style={styles.headerPillText}>撤销</Text>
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

        {/* 主列表 */}
        <ScrollView
          style={styles.scroll}
          contentContainerStyle={[
            styles.scrollContent,
            {
              width: contentWidth,
              alignSelf: 'center',
              paddingBottom: (showBottomBar ? 96 : 28) + insets.bottom,
            },
          ]}
        >
          {filteredItems.length === 0 ? (
            <View style={styles.emptyWrap}>
              <Ionicons name="checkmark-circle-outline" size={44} color={AppTheme.success} />
              <Text style={styles.emptyTitle}>
                {allSuspectItems.length === 0 ? '当前范围暂无检出疑点' : '当前筛选下没有疑点'}
              </Text>
              <Text style={styles.emptyDesc}>
                {allSuspectItems.length === 0
                  ? '点击右上角「初筛」可开始或继续端侧质量扫描。'
                  : '切换上方原因 Tab 或引擎分组查看更多照片。'}
              </Text>
              {reasonTab !== 'all' && (
                <Pressable
                  onPress={() => setReasonTab('all')}
                  style={styles.emptyActionBtn}
                >
                  <Text style={styles.emptyActionText}>查看全部疑点</Text>
                </Pressable>
              )}
            </View>
          ) : (
            <>
              {/* 高置信区 */}
              {highConfidenceItems.length > 0 && (
                <View style={styles.section}>
                  <View style={styles.sectionHeader}>
                    <View style={styles.sectionTitleRow}>
                      <View style={[styles.sectionDot, { backgroundColor: AppTheme.danger }]} />
                      <Text style={styles.sectionTitle}>
                        高置信（{highConfidenceItems.length}）
                      </Text>
                    </View>
                    {selectableHighItems.length > 0 && (
                      <Pressable
                        onPress={handleToggleSelectAllHigh}
                        hitSlop={6}
                        style={styles.selectAllBtn}
                      >
                        <Text style={styles.selectAllText}>
                          {allHighSelected ? '取消全选' : '全选'}
                        </Text>
                      </Pressable>
                    )}
                  </View>
                  <View style={styles.scopeHintBox}>
                    <Ionicons
                      name="information-circle-outline"
                      size={13}
                      color={AppTheme.accentWarm}
                      style={styles.scopeHintIcon}
                    />
                    <Text style={styles.sectionHint}>
                      默认勾选未处理项，轻点缩略图取消勾选，长按进入对比复核；底部按钮仅作用于已勾选的{' '}
                      {selectedHighIds.length} 张（可一键撤销，
                      {isNasMode ? 'NAS 仅标 1★ 淘汰、不直接删原文件' : '本机仅加入待删池、不直接删原文件'}
                      ）。
                    </Text>
                  </View>
                  <View style={styles.grid}>
                    {highConfidenceItems.map((item) => renderGridCard(item, 'high'))}
                  </View>
                </View>
              )}

              {/* 需对比区 */}
              {compareConfidenceItems.length > 0 && (
                <View style={styles.section}>
                  <View style={styles.sectionHeader}>
                    <View style={styles.sectionTitleRow}>
                      <View
                        style={[styles.sectionDot, { backgroundColor: AppTheme.accentWarm }]}
                      />
                      <Text style={styles.sectionTitle}>
                        需对比（{compareConfidenceItems.length}）
                      </Text>
                    </View>
                    <Text style={styles.sectionMeta}>点任一张进入对比复核台</Text>
                  </View>
                  <View style={styles.grid}>
                    {compareConfidenceItems.map((item) => renderGridCard(item, 'compare'))}
                  </View>
                </View>
              )}
            </>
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
                  已选 {selectedHighIds.length} / {selectableHighItems.length} 张
                </Text>
                <Text style={styles.bottomSubText}>
                  {isNasMode ? '仅标 1★ 淘汰，不删除原文件（可撤销）' : '仅加入待删池（可撤销）'}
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
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 999,
    backgroundColor: 'rgba(239,68,68,0.22)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(239,68,68,0.55)',
  },
  headerCountText: {
    color: '#FCA5A5',
    fontSize: 11,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  headerPillBtn: {
    height: 32,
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
  },
  tabBarWrap: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: 'rgba(255,255,255,0.08)',
  },
  tabScrollContent: {
    paddingHorizontal: 14,
    paddingVertical: 10,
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
    paddingTop: 14,
    gap: 20,
  },
  section: {
    gap: 8,
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  sectionTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  sectionDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  sectionTitle: {
    color: AppTheme.textPrimary,
    fontSize: 14,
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
  sectionMeta: {
    color: AppTheme.textSecondary,
    fontSize: 11,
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
    maxWidth: '72%',
  },
  cellReasonText: {
    color: '#FDE68A',
    fontSize: 10,
    fontWeight: '800',
  },
  checkboxCircle: {
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 1.5,
    borderColor: '#FFFFFF',
    backgroundColor: 'rgba(0,0,0,0.45)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkboxCircleSelected: {
    backgroundColor: '#DC2626',
    borderColor: '#FCA5A5',
  },
  fpBadge: {
    paddingHorizontal: 5,
    paddingVertical: 2,
    borderRadius: 5,
    backgroundColor: 'rgba(107,114,128,0.9)',
  },
  fpBadgeText: {
    color: '#FFFFFF',
    fontSize: 9,
    fontWeight: '800',
  },
  markBadge: {
    paddingHorizontal: 5,
    paddingVertical: 2,
    borderRadius: 5,
  },
  markBadgeReject: {
    backgroundColor: '#DC2626',
  },
  markBadgeKeep: {
    backgroundColor: 'rgba(34,197,94,0.9)',
  },
  markBadgeText: {
    color: '#FFFFFF',
    fontSize: 9,
    fontWeight: '800',
  },
  cellBottomRow: {
    position: 'absolute',
    bottom: 5,
    left: 5,
    right: 5,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 4,
  },
  cellScoreText: {
    color: '#F3F4F6',
    fontSize: 9.5,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    backgroundColor: 'rgba(10,12,18,0.78)',
    paddingHorizontal: 5,
    paddingVertical: 1.5,
    borderRadius: 4,
    overflow: 'hidden',
  },
  compareIconChip: {
    width: 18,
    height: 18,
    borderRadius: 9,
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
  },
  emptyDesc: {
    color: AppTheme.textSecondary,
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 19,
  },
  emptyActionBtn: {
    marginTop: 6,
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
    fontSize: 14,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  bottomSubText: {
    color: AppTheme.textSecondary,
    fontSize: 11,
  },
  batchPrimaryBtn: {
    height: 44,
    paddingHorizontal: 18,
    borderRadius: 12,
    backgroundColor: '#DC2626',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  batchPrimaryBtnDisabled: {
    opacity: 0.4,
  },
  batchPrimaryText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '800',
  },
});
