/**
 * 待结算 / 全部已标网格复查页（PhotoCullReviewView）：
 * - 同时支持「全部已标（含已上云/已落库）」与「待同步 / 待提交草稿」两种模式的网格浏览、连续核对与批量多选改标/撤回；
 * - 顶栏标题随 `reviewSourceMode` 实时联动，消除统计口径混淆；
 * - NAS 模式下在 `1★ 淘汰` 视图直接提供已上云 1★ 原片二次确认清理快捷入口。
 */
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import { Stack } from 'expo-router';
import React, { useMemo } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Platform,
  Pressable,
  ScrollView,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { FloatingDebugOverlay } from '@/components/diagnostics/FloatingDebugOverlay';
import type { RetagTarget } from '@/components/photo-cull/CullAuditStageModal';
import { photoCullStyles as styles } from '@/components/photo-cull/styles';
import { ResponsiveContainer } from '@/components/ResponsiveContainer';
import { ScreenHeader } from '@/components/ScreenHeader';
import { ActionButton, SegmentedControl } from '@/components/ui';
import { AppTheme } from '@/constants/theme';
import {
  formatCompactSize,
  formatDurationSec,
  formatNasStarLabel,
  isCrossUserPersonalAsset,
  shouldOfferPostCommitCleanup,
  type AnnotatedReviewEntry,
  type NasStarCounts,
} from '@/lib/photo-cull/cullEngine';
import type { ReviewNasAnnotatedState } from '@/lib/photo-cull/hooks/usePhotoCullReviewScanner';
import type {
  CullAsset,
  CullSessionContext,
  HistoryEntry,
  PendingMutation,
  ReviewFilterId,
} from '@/lib/photo-cull/types';
import type { ResponsiveMetrics } from '@/lib/responsive/layoutMath';
import { resolveImageViewCachePolicy } from '@/lib/storage/storagePolicy';
import { formatBytes } from '@/lib/synology/formEncoding';

export interface RemoteScopeSwitchOfferPayload {
  session: CullSessionContext;
  deviceLabel: string;
  updatedAt: number;
  label: string;
  needsPassphrase: boolean;
}

export interface PhotoCullReviewViewProps {
  layout: ResponsiveMetrics;
  reviewColumns: number;
  reviewCellSize: number;
  isNasMode: boolean;
  isStarOnlyGuardActive: boolean;
  reviewSourceMode: 'annotated' | 'pending';
  onChangeReviewSourceMode: (mode: 'annotated' | 'pending') => void;
  reviewTab: ReviewFilterId;
  onChangeReviewTab: (tab: ReviewFilterId) => void;
  activeReviewTabs: readonly { id: ReviewFilterId; label: string }[];
  reviewTabCounts: Record<ReviewFilterId, number>;
  annotatedAllCount: number;
  activeReviewDisplayEntries: AnnotatedReviewEntry[];
  pendingItems: PendingMutation[];
  trashBytes: number;
  multiSelectMode: boolean;
  onSetMultiSelectMode: (enabled: boolean) => void;
  selectedReviewIds: Record<string, boolean>;
  onSetSelectedReviewIds: React.Dispatch<React.SetStateAction<Record<string, boolean>>>;
  onToggleSelectReview: (assetId: string) => void;
  onBatchRetagSelected: (entries: AnnotatedReviewEntry[], target: RetagTarget) => void;
  undoCount: number;
  lastHistoryEntry: HistoryEntry | null;
  lastActionSummary: string;
  onUndo: () => void;
  onBack: () => void;
  onOpenAuditAtAsset: (assetId: string) => void;
  commitNotice: string | null;
  errorMsg: string | null;
  floatingDebugEnabled: boolean;
  onCopyDiagnostics: () => void;
  onExportDiagnostics: () => void;
  remoteScopeSwitchOffer: RemoteScopeSwitchOfferPayload | null;
  onFollowRemoteScope: () => void;
  onDismissRemoteScope: () => void;
  reviewBaseScopeKey: string;
  reviewNasAnnotated: ReviewNasAnnotatedState;
  activeNasStarCounts: NasStarCounts | null;
  onCancelAlbumScan: () => void;
  onRestartAlbumScan: () => void;
  onReloadServerAnnotated: (reset: boolean) => void;
  postCommitStarBatchDone: boolean;
  postCommitOneStarAssets: CullAsset[];
  committedOneStarAssets: CullAsset[];
  currentFotoUserId?: number | null;
  onOpenOneStarCleanup: (targets: CullAsset[]) => void;
  mapAssetUri: (asset: CullAsset) => CullAsset;
  submitting: boolean;
  nasCommitFailedCount: number;
  onCommitBatch: () => void;
  remainingDeckCount: number;
  onNavigateViewMode: (mode: 'home' | 'deck') => void;
  modalsSlot: React.ReactNode;
}

export function PhotoCullReviewView({
  layout,
  reviewColumns,
  reviewCellSize,
  isNasMode,
  isStarOnlyGuardActive,
  reviewSourceMode,
  onChangeReviewSourceMode,
  reviewTab,
  onChangeReviewTab,
  activeReviewTabs,
  reviewTabCounts,
  annotatedAllCount,
  activeReviewDisplayEntries,
  pendingItems,
  trashBytes,
  multiSelectMode,
  onSetMultiSelectMode,
  selectedReviewIds,
  onSetSelectedReviewIds,
  onToggleSelectReview,
  onBatchRetagSelected,
  undoCount,
  lastHistoryEntry,
  lastActionSummary,
  onUndo,
  onBack,
  onOpenAuditAtAsset,
  commitNotice,
  errorMsg,
  floatingDebugEnabled,
  onCopyDiagnostics,
  onExportDiagnostics,
  remoteScopeSwitchOffer,
  onFollowRemoteScope,
  onDismissRemoteScope,
  reviewBaseScopeKey,
  reviewNasAnnotated,
  activeNasStarCounts,
  onCancelAlbumScan,
  onRestartAlbumScan,
  onReloadServerAnnotated,
  postCommitStarBatchDone,
  postCommitOneStarAssets,
  committedOneStarAssets,
  currentFotoUserId = null,
  onOpenOneStarCleanup,
  mapAssetUri,
  submitting,
  nasCommitFailedCount,
  onCommitBatch,
  remainingDeckCount,
  onNavigateViewMode,
  modalsSlot,
}: PhotoCullReviewViewProps): React.JSX.Element {
  const insets = useSafeAreaInsets();

  const selectedEntries = useMemo(
    () => activeReviewDisplayEntries.filter((entry) => Boolean(selectedReviewIds[entry.assetId])),
    [activeReviewDisplayEntries, selectedReviewIds],
  );

  const allDisplayedSelected =
    activeReviewDisplayEntries.length > 0 &&
    selectedEntries.length === activeReviewDisplayEntries.length;

  const syncedOneStarCandidates = useMemo(() => {
    if (!isNasMode || isStarOnlyGuardActive) return [];
    const byId = new Map<string, CullAsset>();
    for (const a of postCommitOneStarAssets) byId.set(a.id, a);
    for (const a of committedOneStarAssets) byId.set(a.id, a);
    if (reviewSourceMode === 'annotated') {
      for (const entry of activeReviewDisplayEntries) {
        if (entry.isCloudSynced && entry.starRating === 1) {
          byId.set(entry.assetId, entry.asset);
        }
      }
    }
    return [...byId.values()];
  }, [
    activeReviewDisplayEntries,
    committedOneStarAssets,
    isNasMode,
    isStarOnlyGuardActive,
    postCommitOneStarAssets,
    reviewSourceMode,
  ]);

  const hasCrossUserCleanupTarget = useMemo(
    () => syncedOneStarCandidates.some((a) => isCrossUserPersonalAsset(a, currentFotoUserId)),
    [currentFotoUserId, syncedOneStarCandidates],
  );

  const showOneStarCleanupBanner =
    isNasMode &&
    !isStarOnlyGuardActive &&
    syncedOneStarCandidates.length > 0 &&
    ((postCommitStarBatchDone &&
      shouldOfferPostCommitCleanup({
        committedOneStarCount: syncedOneStarCandidates.length,
        starOnlyGuard: isStarOnlyGuardActive,
      })) ||
      reviewTab === 'star_1' ||
      hasCrossUserCleanupTarget);

  const headerTitle = multiSelectMode
    ? `已选 ${selectedEntries.length} 张`
    : reviewSourceMode === 'annotated'
      ? `已标注汇总 (${annotatedAllCount})`
      : isNasMode
        ? `待同步星标 (${pendingItems.length})`
        : `待提交结算 (${pendingItems.length})`;

  const showBanners = Boolean(
    commitNotice ||
      errorMsg ||
      remoteScopeSwitchOffer ||
      (isNasMode && postCommitStarBatchDone && isStarOnlyGuardActive) ||
      showOneStarCleanupBanner ||
      (isNasMode &&
        reviewSourceMode === 'annotated' &&
        reviewNasAnnotated.scopeKey === reviewBaseScopeKey &&
        (reviewNasAnnotated.loading ||
          reviewNasAnnotated.cancelled ||
          reviewNasAnnotated.error)),
  );

  return (
    <View style={[styles.rootDark, { paddingBottom: insets.bottom }]}>
      <Stack.Screen options={{ headerShown: false }} />
      <ScreenHeader
        title={headerTitle}
        onBack={onBack}
        rightSlot={
          <View style={{ flexDirection: 'row', gap: 6, alignItems: 'center' }}>
            {activeReviewDisplayEntries.length > 0 && (
              <Pressable
                onPress={() => {
                  if (multiSelectMode) {
                    onSetMultiSelectMode(false);
                    onSetSelectedReviewIds({});
                  } else {
                    onSetMultiSelectMode(true);
                  }
                }}
                accessibilityRole="button"
                accessibilityLabel={multiSelectMode ? '完成并退出多选' : '进入批量多选'}
                style={[styles.selectModeBtn, multiSelectMode && styles.selectModeBtnActive]}
              >
                <Text
                  style={[
                    styles.selectModeText,
                    multiSelectMode && { color: '#090D14' },
                  ]}
                >
                  {multiSelectMode ? '完成' : '多选'}
                </Text>
              </Pressable>
            )}
            {undoCount > 0 && (
              <Pressable
                onPress={onUndo}
                accessibilityRole="button"
                accessibilityLabel={`撤销最近操作：${lastActionSummary}`}
                style={[styles.slimIconBtn, styles.iconBtnUndoReady]}
              >
                <Ionicons name="arrow-undo" size={16} color={AppTheme.accentWarm} />
              </Pressable>
            )}
          </View>
        }
      />

      <ResponsiveContainer style={styles.reviewTopMeta}>
        <SegmentedControl
          size="sm"
          tone="warm"
          value={reviewSourceMode}
          onChange={onChangeReviewSourceMode}
          options={[
            {
              value: 'annotated',
              label: '全部已标',
              count: annotatedAllCount,
              icon: 'checkmark-done-outline',
            },
            {
              value: 'pending',
              label: isNasMode ? '待同步' : '待提交',
              count: pendingItems.length,
              icon: isNasMode ? 'cloud-upload-outline' : 'layers-outline',
            },
          ]}
        />
        <View style={styles.reviewHeadlineRow}>
          {isNasMode ? (
            <Text style={styles.reviewFreedHeadline}>
              {reviewSourceMode === 'annotated' ? '当前筛选已标 ' : '待同步星标 '}
              <Text style={{ color: AppTheme.accentWarm }}>
                {activeReviewDisplayEntries.length} 张
              </Text>
              <Text style={{ color: AppTheme.textSecondary, fontSize: 12, fontWeight: '600' }}>
                {reviewSourceMode === 'annotated'
                  ? ' · 含☁️已上云与待同步'
                  : ' · 仅写星标，不删原片'}
              </Text>
            </Text>
          ) : (
            <Text style={styles.reviewFreedHeadline}>
              {reviewSourceMode === 'annotated' ? (
                <>
                  当前筛选已标{' '}
                  <Text style={{ color: AppTheme.accentWarm }}>
                    {activeReviewDisplayEntries.length} 张
                  </Text>
                </>
              ) : (
                <>
                  待删暂存预计释放{' '}
                  <Text style={{ color: AppTheme.accentWarm }}>{formatBytes(trashBytes)}</Text>
                </>
              )}
            </Text>
          )}
          {activeReviewDisplayEntries.length > 0 && !multiSelectMode ? (
            <Pressable
              onPress={() => {
                if (Platform.OS !== 'web') void Haptics.selectionAsync().catch(() => {});
                onOpenAuditAtAsset(activeReviewDisplayEntries[0].assetId);
              }}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel={`逐张核对当前 ${activeReviewDisplayEntries.length} 张照片`}
              style={({ pressed }) => [
                styles.auditStartBtn,
                pressed && { opacity: 0.8, transform: [{ scale: 0.97 }] },
              ]}
            >
              <Ionicons name="play" size={12} color="#090D14" />
              <Text style={styles.auditStartBtnText}>逐张核对</Text>
            </Pressable>
          ) : null}
        </View>
        <Text style={styles.reviewSubHint}>
          {multiSelectMode
            ? isNasMode
              ? '点选缩略图可批量改星级或撤回 0★ 未标星（支持一键撤销）'
              : '点选缩略图可批量改标或撤回未审（支持一键撤销）'
            : '轻点进入连续核对舞台（左右切图 · 双指放大 · 键盘 1/3/5/0 改标）· 长按批量多选'}
        </Text>
      </ResponsiveContainer>

      <ResponsiveContainer>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.reviewTabsRow}
          style={styles.reviewTabsScroll}
        >
          {activeReviewTabs.map((tab) => {
            const active = reviewTab === tab.id;
            const count = reviewTabCounts[tab.id];
            return (
              <Pressable
                key={tab.id}
                onPress={() => onChangeReviewTab(tab.id)}
                style={[styles.reviewTabPill, active && styles.reviewTabPillActive]}
              >
                <Text style={[styles.reviewTabLabel, active && styles.reviewTabLabelActive]}>
                  {tab.label}
                </Text>
                <Text style={[styles.reviewTabCount, active && styles.reviewTabCountActive]}>
                  {count}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
      </ResponsiveContainer>

      {showBanners && (
        <ResponsiveContainer style={styles.reviewBannersInner}>
          {remoteScopeSwitchOffer && (
            <View style={[styles.cloudAutoJumpBanner, { marginHorizontal: 0, marginTop: 0 }]}>
              <Ionicons name="swap-horizontal" size={15} color={AppTheme.accentWarm} />
              <Text style={styles.cloudAutoJumpText} numberOfLines={2}>
                {`${remoteScopeSwitchOffer.deviceLabel} 已切换至${remoteScopeSwitchOffer.label}`}
              </Text>
              <Pressable
                onPress={onFollowRemoteScope}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel="跟随切换评审范围"
                style={styles.cloudAutoJumpUndoBtn}
              >
                <Text style={styles.cloudAutoJumpUndoText}>跟随切换</Text>
              </Pressable>
              <Pressable
                onPress={onDismissRemoteScope}
                hitSlop={8}
                accessibilityLabel="忽略切换提示"
              >
                <Ionicons name="close" size={14} color={AppTheme.textSecondary} />
              </Pressable>
            </View>
          )}
          {isNasMode &&
            reviewSourceMode === 'annotated' &&
            reviewNasAnnotated.scopeKey === reviewBaseScopeKey &&
            (reviewNasAnnotated.loading ||
              reviewNasAnnotated.cancelled ||
              reviewNasAnnotated.error) && (
              <View style={styles.reviewScanCard}>
                <View style={styles.reviewScanHeaderRow}>
                  {reviewNasAnnotated.loading ? (
                    <ActivityIndicator size="small" color={AppTheme.accent} />
                  ) : (
                    <Ionicons
                      name={reviewNasAnnotated.error ? 'alert-circle' : 'pause-circle'}
                      size={15}
                      color={reviewNasAnnotated.error ? AppTheme.danger : AppTheme.accentWarm}
                    />
                  )}
                  <Text style={styles.reviewScanText} numberOfLines={2}>
                    {reviewNasAnnotated.mode === 'album_scan'
                      ? reviewNasAnnotated.loading
                        ? `正在扫描相册已标照片 · 已扫 ${reviewNasAnnotated.scanned}${reviewNasAnnotated.total ? ` / ${reviewNasAnnotated.total}` : ''}（找到 ${reviewNasAnnotated.assets.length} 张）`
                        : reviewNasAnnotated.error
                          ? `相册扫描失败：${reviewNasAnnotated.error}`
                          : `已取消扫描（已扫 ${reviewNasAnnotated.scanned}${reviewNasAnnotated.total ? ` / ${reviewNasAnnotated.total}` : ''}）`
                      : reviewNasAnnotated.loading
                        ? '正在从群晖加载全部已标星照片…'
                        : `加载云端已标照片失败：${reviewNasAnnotated.error}`}
                  </Text>
                  {reviewNasAnnotated.mode === 'album_scan' && reviewNasAnnotated.loading ? (
                    <Pressable
                      onPress={onCancelAlbumScan}
                      hitSlop={6}
                      style={styles.reviewScanActionBtn}
                    >
                      <Text style={styles.reviewScanActionText}>取消</Text>
                    </Pressable>
                  ) : (
                    <Pressable
                      onPress={() =>
                        reviewNasAnnotated.mode === 'album_scan'
                          ? onRestartAlbumScan()
                          : onReloadServerAnnotated(true)
                      }
                      hitSlop={6}
                      style={styles.reviewScanActionBtn}
                    >
                      <Text style={styles.reviewScanActionText}>
                        {reviewNasAnnotated.mode === 'album_scan' ? '重新扫描' : '重试'}
                      </Text>
                    </Pressable>
                  )}
                </View>
                {reviewNasAnnotated.mode === 'album_scan' && reviewNasAnnotated.loading ? (
                  <View style={styles.reviewScanTrack}>
                    <View
                      style={[
                        styles.reviewScanFill,
                        {
                          width: `${
                            reviewNasAnnotated.total && reviewNasAnnotated.total > 0
                              ? Math.min(
                                  100,
                                  Math.round(
                                    (reviewNasAnnotated.scanned / reviewNasAnnotated.total) * 100,
                                  ),
                                )
                              : 12
                          }%`,
                        },
                      ]}
                    />
                  </View>
                ) : null}
              </View>
            )}
          {commitNotice && (
            <View style={styles.successBanner}>
              <Ionicons name="checkmark-circle" size={15} color={AppTheme.success} />
              <Text style={styles.successBannerText}>{commitNotice}</Text>
            </View>
          )}
          {isNasMode && postCommitStarBatchDone && isStarOnlyGuardActive && (
            <View style={styles.guardSafeBanner}>
              <Ionicons name="shield-checkmark" size={16} color={AppTheme.success} />
              <Text style={styles.guardSafeText}>
                已完成星标标记（预设仅标星保护开启中），等待下游归档流程处理
              </Text>
            </View>
          )}
          {showOneStarCleanupBanner && (
            <Pressable
              onPress={() => onOpenOneStarCleanup(syncedOneStarCandidates)}
              accessibilityRole="button"
              accessibilityLabel={`前往清理已上云 1★ 淘汰原片，共 ${syncedOneStarCandidates.length} 张`}
              style={({ pressed }) => [
                styles.stageTwoEntryCard,
                pressed && { opacity: 0.82 },
              ]}
            >
              <Ionicons name="trash-outline" size={16} color={AppTheme.danger} />
              <Text style={styles.stageTwoEntryText}>
                {hasCrossUserCleanupTarget
                  ? `前往清理 1★ / 跨库待删原片（${syncedOneStarCandidates.length} 张 · 二次确认）`
                  : `前往清理已上云 1★ 淘汰原片（${syncedOneStarCandidates.length} 张 · 二次确认）`}
              </Text>
              <Ionicons name="chevron-forward" size={15} color={AppTheme.danger} />
            </Pressable>
          )}
          {errorMsg && (
            <View style={styles.dangerBanner}>
              <Ionicons name="alert-circle" size={15} color={AppTheme.danger} />
              <Text style={styles.dangerBannerText}>{errorMsg}</Text>
              {!floatingDebugEnabled && (
                <>
                  <Pressable
                    onPress={onCopyDiagnostics}
                    hitSlop={6}
                    style={styles.dangerGhostBtn}
                  >
                    <Text style={styles.dangerGhostBtnText}>复制诊断</Text>
                  </Pressable>
                  <Pressable
                    onPress={onExportDiagnostics}
                    hitSlop={6}
                    style={styles.dangerRetryBtn}
                  >
                    <Text style={styles.dangerRetryBtnText}>导出日志</Text>
                  </Pressable>
                </>
              )}
            </View>
          )}
        </ResponsiveContainer>
      )}

      <FlatList
        key={`review-grid-${reviewColumns}-${reviewSourceMode}`}
        data={activeReviewDisplayEntries}
        keyExtractor={(it) => it.assetId}
        numColumns={reviewColumns}
        style={[
          layout.isWide && {
            maxWidth: layout.contentMaxWidth,
            width: '100%',
            alignSelf: 'center',
          },
        ]}
        contentContainerStyle={styles.reviewGrid}
        columnWrapperStyle={activeReviewDisplayEntries.length > 0 ? { gap: 3 } : undefined}
        onEndReachedThreshold={0.45}
        onEndReached={() => {
          if (
            isNasMode &&
            reviewSourceMode === 'annotated' &&
            reviewNasAnnotated.scopeKey === reviewBaseScopeKey &&
            reviewNasAnnotated.mode === 'server_filter' &&
            reviewNasAnnotated.hasMore &&
            !reviewNasAnnotated.loading &&
            !reviewNasAnnotated.loadingMore
          ) {
            onReloadServerAnnotated(false);
          }
        }}
        ListFooterComponent={
          isNasMode &&
          reviewSourceMode === 'annotated' &&
          reviewNasAnnotated.scopeKey === reviewBaseScopeKey &&
          reviewNasAnnotated.mode === 'server_filter' &&
          (reviewNasAnnotated.hasMore || reviewNasAnnotated.loadingMore) ? (
            <View style={styles.reviewFooterMoreWrap}>
              <Pressable
                disabled={reviewNasAnnotated.loadingMore}
                onPress={() => onReloadServerAnnotated(false)}
                style={({ pressed }) => [
                  styles.reviewFooterMoreBtn,
                  pressed && { opacity: 0.8 },
                ]}
              >
                {reviewNasAnnotated.loadingMore ? (
                  <ActivityIndicator size="small" color={AppTheme.accent} />
                ) : null}
                <Text style={styles.reviewFooterMoreText}>
                  {reviewNasAnnotated.loadingMore
                    ? '正在加载更多已标照片…'
                    : `已载入 ${reviewNasAnnotated.assets.length}${
                        activeNasStarCounts ? ` / ${activeNasStarCounts.totalRated}` : '+'
                      } 张 · 点击加载更多`}
                </Text>
              </Pressable>
            </View>
          ) : undefined
        }
        ListEmptyComponent={
          <View style={styles.emptyReviewBox}>
            <Ionicons name="images-outline" size={38} color={AppTheme.textSecondary} />
            <Text style={styles.emptyDesc}>
              {reviewSourceMode === 'annotated'
                ? '当前分类下暂无已标注照片'
                : pendingItems.length === 0
                  ? isNasMode
                    ? '☁️ 星标草稿已全部自动同步上云（可切至「全部已标」查看或修改）'
                    : '当前没有待提交的删除或精选归档记录'
                  : '当前筛选分类下暂无记录'}
            </Text>
          </View>
        }
        renderItem={({ item }) => {
          const isSelected = Boolean(selectedReviewIds[item.assetId]);
          const durationText =
            item.asset.mediaType === 'video' ? formatDurationSec(item.asset.durationSec) : '';
          const badgeColor =
            typeof item.starRating === 'number'
              ? item.starRating === 0
                ? AppTheme.textSecondary
                : item.starRating === 1
                  ? AppTheme.danger
                  : item.starRating === 2
                    ? '#EAB308'
                    : item.starRating === 3
                      ? AppTheme.success
                      : item.starRating === 4
                        ? AppTheme.accent
                        : AppTheme.accentWarm
              : item.decision === 'trash'
                ? AppTheme.danger
                : item.targetAlbumName
                  ? AppTheme.accent
                  : item.decision === 'keep'
                    ? AppTheme.success
                    : AppTheme.accentWarm;
          const rawLabel =
            typeof item.starRating === 'number'
              ? item.starRating === 0
                ? '0★ 未标星'
                : formatNasStarLabel(item.starRating)
              : item.decision === 'trash'
                ? '待删'
                : item.targetAlbumName || (item.decision === 'keep' ? '保留' : '精选');
          const badgeLabel =
            isNasMode && item.isCloudSynced
              ? `☁️ ${rawLabel}`
              : isNasMode && item.isPendingSync
                ? `待·${rawLabel}`
                : rawLabel;
          const mappedAsset = mapAssetUri(item.asset);

          return (
            <Pressable
              onPress={() => {
                if (multiSelectMode) {
                  onToggleSelectReview(item.assetId);
                } else {
                  onOpenAuditAtAsset(item.assetId);
                }
              }}
              onLongPress={() => {
                if (Platform.OS !== 'web') {
                  void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
                }
                onSetMultiSelectMode(true);
                onSetSelectedReviewIds((prev) => ({ ...prev, [item.assetId]: true }));
              }}
              style={[
                styles.reviewCell,
                { width: reviewCellSize, height: reviewCellSize },
              ]}
            >
              {mappedAsset.thumbUri || mappedAsset.uri ? (
                <Image
                  source={{ uri: mappedAsset.thumbUri || mappedAsset.uri }}
                  style={[styles.cellImg, isSelected && { opacity: 0.45 }]}
                  contentFit="cover"
                  cachePolicy={resolveImageViewCachePolicy(
                    mappedAsset.thumbUri || mappedAsset.uri,
                  )}
                />
              ) : (
                <View style={[styles.cellPlaceholder, isSelected && { opacity: 0.45 }]}>
                  <Ionicons name="cloud-outline" size={22} color={AppTheme.textSecondary} />
                  <Text style={styles.cellPlaceholderText} numberOfLines={2}>
                    远端待同步
                  </Text>
                </View>
              )}
              <View style={[styles.cellBadge, { backgroundColor: badgeColor }]}>
                <Text style={styles.cellBadgeText} numberOfLines={1}>
                  {badgeLabel}
                </Text>
              </View>

              <View style={styles.cellBottomMeta} pointerEvents="none">
                {durationText ? (
                  <Text style={styles.cellBottomText}>{durationText}</Text>
                ) : (
                  <Text style={styles.cellBottomText}>
                    {formatCompactSize(item.asset.fileSize, item.asset.fileSizeEstimated)}
                  </Text>
                )}
              </View>

              {multiSelectMode && (
                <View style={[styles.selectCircle, isSelected && styles.selectCircleActive]}>
                  {isSelected && <Ionicons name="checkmark" size={13} color="#090D14" />}
                </View>
              )}
            </Pressable>
          );
        }}
      />

      {(multiSelectMode || undoCount > 0 || pendingItems.length > 0 || remainingDeckCount > 0) && (
        <View style={styles.reviewFooter}>
          <ResponsiveContainer style={styles.reviewFooterInner}>
            {multiSelectMode ? (
              <>
                <View style={styles.batchBar}>
                  <Pressable
                    onPress={() => {
                      if (allDisplayedSelected) {
                        onSetSelectedReviewIds({});
                      } else {
                        const next: Record<string, boolean> = {};
                        for (const it of activeReviewDisplayEntries) next[it.assetId] = true;
                        onSetSelectedReviewIds(next);
                      }
                    }}
                    style={styles.batchGhostBtn}
                  >
                    <Text style={styles.batchGhostText}>
                      {allDisplayedSelected ? '取消全选' : `全选本类 (${activeReviewDisplayEntries.length})`}
                    </Text>
                  </Pressable>
                  <Pressable
                    onPress={() => {
                      onSetMultiSelectMode(false);
                      onSetSelectedReviewIds({});
                    }}
                    style={styles.batchGhostBtn}
                  >
                    <Text style={styles.batchGhostText}>退出多选</Text>
                  </Pressable>
                </View>

                <View style={styles.batchRetagRow}>
                  {isNasMode ? (
                    <>
                      <Pressable
                        disabled={selectedEntries.length === 0}
                        onPress={() =>
                          onBatchRetagSelected(selectedEntries, { kind: 'nas_star', starRating: 0 })
                        }
                        style={[
                          styles.batchRetagChip,
                          {
                            borderColor: AppTheme.border,
                            backgroundColor: AppTheme.surface,
                          },
                          selectedEntries.length === 0 && { opacity: 0.35 },
                        ]}
                      >
                        <Text style={[styles.batchRetagChipText, { color: AppTheme.textSecondary }]}>
                          0★ 撤标 ({selectedEntries.length})
                        </Text>
                      </Pressable>
                      <Pressable
                        disabled={selectedEntries.length === 0}
                        onPress={() =>
                          onBatchRetagSelected(selectedEntries, { kind: 'nas_star', starRating: 1 })
                        }
                        style={[
                          styles.batchRetagChip,
                          {
                            borderColor: 'rgba(255,107,107,0.55)',
                            backgroundColor: 'rgba(255,107,107,0.16)',
                          },
                          selectedEntries.length === 0 && { opacity: 0.35 },
                        ]}
                      >
                        <Text style={[styles.batchRetagChipText, { color: AppTheme.danger }]}>
                          1★ 淘汰
                        </Text>
                      </Pressable>
                      <Pressable
                        disabled={selectedEntries.length === 0}
                        onPress={() =>
                          onBatchRetagSelected(selectedEntries, { kind: 'nas_star', starRating: 3 })
                        }
                        style={[
                          styles.batchRetagChip,
                          {
                            borderColor: 'rgba(74,222,128,0.55)',
                            backgroundColor: 'rgba(74,222,128,0.16)',
                          },
                          selectedEntries.length === 0 && { opacity: 0.35 },
                        ]}
                      >
                        <Text style={[styles.batchRetagChipText, { color: AppTheme.success }]}>
                          3★ 入库
                        </Text>
                      </Pressable>
                      <Pressable
                        disabled={selectedEntries.length === 0}
                        onPress={() =>
                          onBatchRetagSelected(selectedEntries, { kind: 'nas_star', starRating: 5 })
                        }
                        style={[
                          styles.batchRetagChip,
                          {
                            borderColor: 'rgba(255,179,71,0.55)',
                            backgroundColor: 'rgba(255,179,71,0.18)',
                          },
                          selectedEntries.length === 0 && { opacity: 0.35 },
                        ]}
                      >
                        <Text style={[styles.batchRetagChipText, { color: AppTheme.accentWarm }]}>
                          5★ 精选
                        </Text>
                      </Pressable>
                    </>
                  ) : (
                    <>
                      <Pressable
                        disabled={selectedEntries.length === 0}
                        onPress={() =>
                          onBatchRetagSelected(selectedEntries, {
                            kind: 'local_decision',
                            decision: 'unreviewed',
                          })
                        }
                        style={[
                          styles.batchRetagChip,
                          {
                            borderColor: AppTheme.border,
                            backgroundColor: AppTheme.surface,
                          },
                          selectedEntries.length === 0 && { opacity: 0.35 },
                        ]}
                      >
                        <Text style={[styles.batchRetagChipText, { color: AppTheme.textSecondary }]}>
                          撤回未审 ({selectedEntries.length})
                        </Text>
                      </Pressable>
                      <Pressable
                        disabled={selectedEntries.length === 0}
                        onPress={() =>
                          onBatchRetagSelected(selectedEntries, {
                            kind: 'local_decision',
                            decision: 'trash',
                          })
                        }
                        style={[
                          styles.batchRetagChip,
                          {
                            borderColor: 'rgba(255,107,107,0.55)',
                            backgroundColor: 'rgba(255,107,107,0.16)',
                          },
                          selectedEntries.length === 0 && { opacity: 0.35 },
                        ]}
                      >
                        <Text style={[styles.batchRetagChipText, { color: AppTheme.danger }]}>
                          标待删
                        </Text>
                      </Pressable>
                      <Pressable
                        disabled={selectedEntries.length === 0}
                        onPress={() =>
                          onBatchRetagSelected(selectedEntries, {
                            kind: 'local_decision',
                            decision: 'keep',
                          })
                        }
                        style={[
                          styles.batchRetagChip,
                          {
                            borderColor: 'rgba(74,222,128,0.55)',
                            backgroundColor: 'rgba(74,222,128,0.16)',
                          },
                          selectedEntries.length === 0 && { opacity: 0.35 },
                        ]}
                      >
                        <Text style={[styles.batchRetagChipText, { color: AppTheme.success }]}>
                          标保留
                        </Text>
                      </Pressable>
                      <Pressable
                        disabled={selectedEntries.length === 0}
                        onPress={() =>
                          onBatchRetagSelected(selectedEntries, {
                            kind: 'local_decision',
                            decision: 'favorite',
                          })
                        }
                        style={[
                          styles.batchRetagChip,
                          {
                            borderColor: 'rgba(255,179,71,0.55)',
                            backgroundColor: 'rgba(255,179,71,0.18)',
                          },
                          selectedEntries.length === 0 && { opacity: 0.35 },
                        ]}
                      >
                        <Text style={[styles.batchRetagChipText, { color: AppTheme.accentWarm }]}>
                          标精选
                        </Text>
                      </Pressable>
                    </>
                  )}
                </View>
              </>
            ) : (
              <>
                {lastHistoryEntry && (
                  <Pressable
                    onPress={onUndo}
                    accessibilityRole="button"
                    accessibilityLabel={`撤销最近操作：${lastActionSummary}`}
                    style={({ pressed }) => [
                      styles.reviewUndoBanner,
                      pressed && { opacity: 0.82 },
                    ]}
                  >
                    <View style={styles.undoBannerLeft}>
                      <Ionicons name="arrow-undo-circle" size={18} color={AppTheme.accentWarm} />
                      <Text style={styles.undoBannerSummary} numberOfLines={1} ellipsizeMode="tail">
                        最近：{lastActionSummary}
                      </Text>
                    </View>
                    <View style={styles.undoBannerCta}>
                      <Text style={styles.undoBannerCtaText}>
                        {undoCount > 1 ? `撤销 (${undoCount})` : '撤销'}
                      </Text>
                    </View>
                  </Pressable>
                )}
                {pendingItems.length > 0 ? (
                  <ActionButton
                    variant="warm"
                    size="lg"
                    fullWidth
                    loading={submitting}
                    disabled={submitting}
                    label={
                      submitting
                        ? isNasMode
                          ? '正在同步星标...'
                          : '正在提交结算...'
                        : isNasMode && nasCommitFailedCount > 0
                          ? `一键重试失败（${pendingItems.length} 张 · 不删原片）`
                          : isNasMode
                            ? `同步提交星标（${pendingItems.length} 张 · 不删原片）`
                            : `确认提交结算（${pendingItems.length} 张${trashBytes > 0 ? ` · 含待删移入最近删除` : ''}）`
                    }
                    onPress={onCommitBatch}
                  />
                ) : (
                  remainingDeckCount > 0 && (
                    <View style={styles.batchBar}>
                      <Pressable
                        onPress={() => onNavigateViewMode('home')}
                        style={styles.batchGhostBtn}
                      >
                        <Text style={styles.batchGhostText}>返回整理台</Text>
                      </Pressable>
                      <Pressable
                        onPress={() => onNavigateViewMode('deck')}
                        style={styles.batchPrimaryBtn}
                      >
                        <Ionicons name="play" size={16} color="#090D14" />
                        <Text style={styles.batchPrimaryText}>
                          继续评审（剩余 {remainingDeckCount} 张）
                        </Text>
                      </Pressable>
                    </View>
                  )
                )}
              </>
            )}
          </ResponsiveContainer>
        </View>
      )}

      {modalsSlot}
      <FloatingDebugOverlay hostScope="modal-screen" />
    </View>
  );
}
