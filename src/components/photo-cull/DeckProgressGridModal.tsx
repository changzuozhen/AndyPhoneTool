/**
 * 全屏暗房缩略图进度定位弹窗：
 * - 支持响应式 4/6/8 列虚拟化小缩略图网格（固定行高 + 精确 getItemLayout + 节流可见行按需拉取）；
 * - 支持分段百分比快捷跳转（首张 / 20% / 40% / 60% / 80% / 末尾）与精确输入张数定位；
 * - 支持按「全部 / 未审 / 已标星·已审 / 连拍·组」筛选，以及一键返回跳转前位置 / 回首张；
 * - NAS 模式下在顶栏展示轻量云同步状态胶囊（已上云 / 同步中 / 待同步 / 待重试）。
 */
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Keyboard,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppTheme, DesignTokens } from '@/constants/theme';
import { logNasImageLoadFail } from '@/lib/diagnostics/appLogger';
import { compactThumbReadyState } from '@/lib/photo-cull/nasThumbDiag';
import { useResponsiveLayout } from '@/lib/responsive/useResponsiveLayout';
import { computeCullAnnotationBreakdown } from '@/lib/photo-cull/cullProgressMetrics';
import {
  buildProgressGridItemsAndRows,
  buildProgressQuickJumpSegments,
  formatDeckProgressDisplay,
  resolveTargetJumpRequest,
  type ProgressGridCellItem,
  type ProgressGridFilterId,
  type ProgressGridRow,
  type ProgressQuickJumpSegment,
} from '@/lib/photo-cull/progressGridModel';
import type {
  CullAsset,
  CullDecision,
  PendingMutation,
  PhotoSourceKind,
} from '@/lib/photo-cull/types';
import { resolveImageViewCachePolicy } from '@/lib/storage/storagePolicy';

export interface CloudSyncStatusDisplay {
  enabled: boolean;
  syncing: boolean;
  pendingCount: number;
  syncedCount: number;
  failedCount: number;
}

export interface DeckProgressGridModalProps {
  visible: boolean;
  scopeTitle: string;
  source: PhotoSourceKind;
  assets: CullAsset[];
  allLoadedAssets?: CullAsset[];
  currentIndex: number;
  windowStartOffset: number;
  nextPageOffset: number;
  hasMoreAssets: boolean;
  knownTotalCount?: number | null;
  serverRawTotalCount?: number | null;
  loadingWindow: boolean;
  loadingEarlier: boolean;
  loadingMore: boolean;
  reviewedIds: Record<string, CullDecision>;
  pendingMutations: Record<string, PendingMutation>;
  cloudSyncStatus?: CloudSyncStatusDisplay | null;
  lastJumpOriginLabel?: string | null;
  mapAssetUri: (asset: CullAsset) => CullAsset;
  onSelectDeckIndex: (deckIndex: number) => void;
  onSeekToRawOffset: (targetRawOffset: number) => void;
  onLoadEarlierWindow: () => void;
  onLoadMoreWindow: () => void;
  onReturnToJumpOrigin?: () => void;
  onResetToFirstPhoto: () => void;
  onResolveVisibleThumbs?: (assets: CullAsset[]) => void;
  onToggleAutoSync?: () => void;
  onFlushCloudSync?: () => void;
  onOpenAnnotatedReview?: () => void;
  onClose: () => void;
}

const GRID_PADDING_X = 8;
const CELL_GAP = 4;
const ROW_BOTTOM_GAP = 6;
const THUMB_RESOLVE_THROTTLE_MS = 120;

const FILTER_DEFS: ReadonlyArray<{ id: ProgressGridFilterId; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'unreviewed', label: '未标注' },
  { id: 'reviewed', label: '已标注' },
  { id: 'burst_or_group', label: '连拍/RAW同拍' },
];

interface BadgeAppearance {
  label: string;
  color: string;
  bgColor: string;
  borderColor: string;
}

function getStatusBadge(cell: ProgressGridCellItem): BadgeAppearance | null {
  const star = cell.effectiveStarRating;
  if (star === 1) {
    return {
      label: cell.isPendingSync ? '待·1★' : '1★ 淘汰',
      color: '#FFFFFF',
      bgColor: '#EF4444',
      borderColor: '#DC2626',
    };
  }
  if (star >= 5) {
    return {
      label: cell.isPendingSync ? '待·★5' : '★5',
      color: '#090D14',
      bgColor: 'rgba(255,179,71,0.92)',
      borderColor: AppTheme.accentWarm,
    };
  }
  if (star === 4) {
    return {
      label: cell.isPendingSync ? '待·★4' : '★4',
      color: '#090D14',
      bgColor: 'rgba(77,163,255,0.92)',
      borderColor: AppTheme.accent,
    };
  }
  if (star === 3) {
    return {
      label: cell.isPendingSync ? '待·★3' : '★3',
      color: '#090D14',
      bgColor: 'rgba(74,222,128,0.92)',
      borderColor: AppTheme.success,
    };
  }
  if (star === 2) {
    return {
      label: cell.isPendingSync ? '待·★2' : '★2',
      color: AppTheme.textPrimary,
      bgColor: 'rgba(36,40,51,0.9)',
      borderColor: AppTheme.border,
    };
  }
  if (cell.decision === 'trash') {
    return {
      label: cell.isPendingSync ? '待删' : '删',
      color: '#FFFFFF',
      bgColor: '#EF4444',
      borderColor: '#DC2626',
    };
  }
  if (cell.decision === 'favorite') {
    return {
      label: cell.isPendingSync ? '待·精选' : '精选',
      color: '#090D14',
      bgColor: 'rgba(255,179,71,0.9)',
      borderColor: AppTheme.accentWarm,
    };
  }
  if (cell.decision === 'keep') {
    return {
      label: cell.isPendingSync ? '待·留' : '留',
      color: '#090D14',
      bgColor: 'rgba(74,222,128,0.9)',
      borderColor: AppTheme.success,
    };
  }
  if (cell.decision === 'skip') {
    return {
      label: '⏭',
      color: '#FFFFFF',
      bgColor: 'rgba(77,163,255,0.82)',
      borderColor: AppTheme.accent,
    };
  }
  if (cell.isPendingSync) {
    return {
      label: '待',
      color: '#090D14',
      bgColor: 'rgba(255,179,71,0.9)',
      borderColor: AppTheme.accentWarm,
    };
  }
  return null;
}

function selectionHaptic(): void {
  if (Platform.OS !== 'web') {
    void Haptics.selectionAsync();
  }
}

interface GridCellProps {
  cell: ProgressGridCellItem;
  cellSize: number;
  mappedUri?: string;
  onPress: (deckIndex: number) => void;
}

const ProgressGridCell = React.memo(function ProgressGridCell({
  cell,
  cellSize,
  mappedUri,
  onPress,
}: GridCellProps) {
  const statusBadge = getStatusBadge(cell);
  const isVideo = cell.asset.mediaType === 'video';
  const isRejected = cell.effectiveStarRating === 1 || cell.decision === 'trash';

  return (
    <Pressable
      onPress={() => onPress(cell.deckIndex)}
      accessibilityRole="button"
      accessibilityLabel={`第 ${cell.globalNumber} 张${cell.isCurrent ? '，当前浏览' : ''}${statusBadge ? `，${statusBadge.label}` : ''}`}
      style={({ pressed }) => [
        styles.cell,
        { width: cellSize, height: cellSize },
        isRejected && !cell.isCurrent && styles.cellRejected,
        cell.isCurrent && styles.cellCurrent,
        pressed && styles.cellPressed,
      ]}
    >
      <View style={styles.cellPlaceholder}>
        <Ionicons
          name={isVideo ? 'videocam-outline' : 'image-outline'}
          size={18}
          color={AppTheme.textSecondary}
        />
      </View>

      {mappedUri ? (
        <Image
          source={{ uri: mappedUri }}
          style={StyleSheet.absoluteFill}
          contentFit="cover"
          cachePolicy={resolveImageViewCachePolicy(mappedUri)}
          recyclingKey={cell.asset.id}
          transition={80}
          onError={(e) => {
            logNasImageLoadFail({
              url: mappedUri,
              extra: {
                surface: 'grid',
                assetId: cell.asset.id,
                globalNumber: cell.globalNumber,
                ownerUserId: cell.asset.ownerUserId,
                folderId: cell.asset.folderId,
                mediaType: cell.asset.mediaType,
                thumbReadyState: compactThumbReadyState(cell.asset.thumbReadyState),
                cachePolicy: resolveImageViewCachePolicy(mappedUri),
                error: e?.error,
              },
            });
          }}
        />
      ) : null}

      {isRejected && (
        <View pointerEvents="none" style={styles.cellRejectedOverlay}>
          <View style={styles.cellRejectedScrimDark} />
          <View style={styles.cellRejectedScrimTint} />
          <View style={styles.cellRejectedBottomStrip} />
        </View>
      )}

      {/* Top row: global #N badge (left) and burst/group or video badge (right) */}
      <View style={styles.cellTopRow} pointerEvents="none">
        <View style={[styles.numBadge, cell.isCurrent && styles.numBadgeCurrent]}>
          <Text
            style={[styles.numBadgeText, cell.isCurrent && styles.numBadgeTextCurrent]}
            numberOfLines={1}
          >
            #{cell.globalNumber}
          </Text>
        </View>

        {cell.groupBadgeText ? (
          <View style={styles.groupBadge}>
            <Text style={styles.groupBadgeText} numberOfLines={1}>
              {cell.groupBadgeText}
            </Text>
          </View>
        ) : isVideo ? (
          <View style={styles.videoBadge}>
            <Ionicons name="play" size={9} color={AppTheme.textPrimary} />
          </View>
        ) : null}
      </View>

      {/* Bottom row: "当前" pill (left) and rating/decision badge (right) */}
      <View style={styles.cellBottomRow} pointerEvents="none">
        {cell.isCurrent ? (
          <View style={styles.currentBadge}>
            <Text style={styles.currentBadgeText}>当前</Text>
          </View>
        ) : (
          <View />
        )}

        {statusBadge ? (
          <View
            style={[
              styles.statusBadge,
              {
                backgroundColor: statusBadge.bgColor,
                borderColor: statusBadge.borderColor,
              },
            ]}
          >
            <Text
              style={[styles.statusBadgeText, { color: statusBadge.color }]}
              numberOfLines={1}
            >
              {statusBadge.label}
            </Text>
          </View>
        ) : cell.isCloudSynced ? (
          <View style={styles.cloudDotBadge}>
            <Ionicons name="cloud-done" size={10} color={AppTheme.success} />
          </View>
        ) : null}
      </View>
    </Pressable>
  );
});

export function DeckProgressGridModal({
  visible,
  scopeTitle,
  source,
  assets,
  allLoadedAssets,
  currentIndex,
  windowStartOffset,
  nextPageOffset,
  hasMoreAssets,
  knownTotalCount,
  serverRawTotalCount,
  loadingWindow,
  loadingEarlier,
  loadingMore,
  reviewedIds,
  pendingMutations,
  cloudSyncStatus,
  lastJumpOriginLabel,
  mapAssetUri,
  onSelectDeckIndex,
  onSeekToRawOffset,
  onLoadEarlierWindow,
  onLoadMoreWindow,
  onReturnToJumpOrigin,
  onResetToFirstPhoto,
  onResolveVisibleThumbs,
  onToggleAutoSync,
  onFlushCloudSync,
  onOpenAnnotatedReview,
  onClose,
}: DeckProgressGridModalProps): React.JSX.Element {
  const insets = useSafeAreaInsets();
  const { width: windowWidth } = useWindowDimensions();
  const layout = useResponsiveLayout();
  const numColumns = layout.isExpanded ? 8 : layout.isWide ? 6 : 4;
  const effectiveWidth = Math.min(windowWidth, layout.contentMaxWidth);

  const [filter, setFilter] = useState<ProgressGridFilterId>('all');
  const [jumpInput, setJumpInput] = useState('');
  const [jumpError, setJumpError] = useState<string | null>(null);

  const flatListRef = useRef<FlatList<ProgressGridRow> | null>(null);
  const wasVisibleRef = useRef(false);
  const scrollRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const openScrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const onResolveVisibleThumbsRef = useRef(onResolveVisibleThumbs);
  onResolveVisibleThumbsRef.current = onResolveVisibleThumbs;

  const pendingVisibleAssetsRef = useRef<Map<string, CullAsset>>(new Map());
  const visibleThrottleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Reset filter & inline input feedback each time modal opens
  useEffect(() => {
    if (visible && !wasVisibleRef.current) {
      setFilter('all');
      setJumpError(null);
      setJumpInput('');
    }
    wasVisibleRef.current = visible;
  }, [visible]);

  useEffect(() => {
    return () => {
      if (scrollRetryTimerRef.current) {
        clearTimeout(scrollRetryTimerRef.current);
        scrollRetryTimerRef.current = null;
      }
      if (openScrollTimerRef.current) {
        clearTimeout(openScrollTimerRef.current);
        openScrollTimerRef.current = null;
      }
      if (visibleThrottleTimerRef.current) {
        clearTimeout(visibleThrottleTimerRef.current);
        visibleThrottleTimerRef.current = null;
      }
      pendingVisibleAssetsRef.current.clear();
    };
  }, []);

  const cellSize = useMemo(() => {
    const availableWidth = Math.max(240, effectiveWidth - GRID_PADDING_X * 2);
    return Math.floor((availableWidth - CELL_GAP * (numColumns - 1)) / numColumns);
  }, [effectiveWidth, numColumns]);
  const rowHeight = cellSize + ROW_BOTTOM_GAP;

  const breakdown = useMemo(
    () =>
      computeCullAnnotationBreakdown({
        source,
        loadedAssets: allLoadedAssets ?? assets,
        deckAssets: assets,
        currentIndex,
        windowStartOffset,
        hasMoreAssets,
        knownTotalCount,
        serverRawTotalCount,
        reviewedIds,
        pendingMutations,
      }),
    [
      source,
      allLoadedAssets,
      assets,
      currentIndex,
      windowStartOffset,
      hasMoreAssets,
      knownTotalCount,
      serverRawTotalCount,
      reviewedIds,
      pendingMutations,
    ],
  );

  const progressDisplay = useMemo(
    () =>
      formatDeckProgressDisplay({
        currentIndex,
        deckCount: assets.length,
        windowStartOffset,
        hasMoreAssets,
        knownTotalCount,
        annotatedCount: breakdown.loadedAnnotatedCount,
      }),
    [
      currentIndex,
      assets.length,
      windowStartOffset,
      hasMoreAssets,
      knownTotalCount,
      breakdown.loadedAnnotatedCount,
    ],
  );

  const annotationPills = useMemo(() => {
    if (breakdown.loadedAnnotatedCount <= 0) return [];
    if (source === 'synology') {
      const items = [
        {
          key: 'star5',
          label: `★5 ${breakdown.nasStars.star5}`,
          count: breakdown.nasStars.star5,
          color: AppTheme.accentWarm,
          bgColor: 'rgba(255,179,71,0.14)',
          borderColor: 'rgba(255,179,71,0.42)',
        },
        {
          key: 'star4',
          label: `★4 ${breakdown.nasStars.star4}`,
          count: breakdown.nasStars.star4,
          color: AppTheme.accent,
          bgColor: 'rgba(77,163,255,0.14)',
          borderColor: 'rgba(77,163,255,0.42)',
        },
        {
          key: 'star3',
          label: `★3 ${breakdown.nasStars.star3}`,
          count: breakdown.nasStars.star3,
          color: AppTheme.success,
          bgColor: 'rgba(74,222,128,0.14)',
          borderColor: 'rgba(74,222,128,0.42)',
        },
        {
          key: 'star2',
          label: `★2 ${breakdown.nasStars.star2}`,
          count: breakdown.nasStars.star2,
          color: '#EAB308',
          bgColor: 'rgba(234,179,8,0.14)',
          borderColor: 'rgba(234,179,8,0.42)',
        },
        {
          key: 'star1',
          label: `1★ ${breakdown.nasStars.star1}`,
          count: breakdown.nasStars.star1,
          color: AppTheme.danger,
          bgColor: 'rgba(255,107,107,0.14)',
          borderColor: 'rgba(255,107,107,0.42)',
        },
      ];
      return items.filter((it) => it.count > 0);
    }
    const items = [
      {
        key: 'keep',
        label: `留 ${breakdown.localDecisions.keep}`,
        count: breakdown.localDecisions.keep,
        color: AppTheme.success,
        bgColor: 'rgba(74,222,128,0.14)',
        borderColor: 'rgba(74,222,128,0.42)',
      },
      {
        key: 'favorite',
        label: `选 ${breakdown.localDecisions.favorite}`,
        count: breakdown.localDecisions.favorite,
        color: AppTheme.accentWarm,
        bgColor: 'rgba(255,179,71,0.14)',
        borderColor: 'rgba(255,179,71,0.42)',
      },
      {
        key: 'trash',
        label: `删 ${breakdown.localDecisions.trash}`,
        count: breakdown.localDecisions.trash,
        color: AppTheme.danger,
        bgColor: 'rgba(255,107,107,0.14)',
        borderColor: 'rgba(255,107,107,0.42)',
      },
    ];
    return items.filter((it) => it.count > 0);
  }, [breakdown, source]);

  const gridModel = useMemo(
    () =>
      buildProgressGridItemsAndRows({
        assets,
        currentIndex,
        windowStartOffset,
        reviewedIds,
        pendingMutations,
        filter,
        numColumns,
      }),
    [assets, currentIndex, windowStartOffset, reviewedIds, pendingMutations, filter, numColumns],
  );

  const quickSegments = useMemo(
    () =>
      buildProgressQuickJumpSegments({
        deckCount: assets.length,
        windowStartOffset,
        nextPageOffset,
        hasMoreAssets,
        knownTotalCount,
      }),
    [assets.length, windowStartOffset, nextPageOffset, hasMoreAssets, knownTotalCount],
  );

  const effectiveMaxHint = useMemo(() => {
    const loadedEnd = windowStartOffset + assets.length;
    return Math.max(loadedEnd, nextPageOffset, knownTotalCount ?? 0);
  }, [windowStartOffset, assets.length, nextPageOffset, knownTotalCount]);

  const safeInitialRowIndex =
    gridModel.rows.length > 0 &&
    gridModel.activeRowIndex > 0 &&
    gridModel.activeRowIndex < gridModel.rows.length
      ? gridModel.activeRowIndex
      : undefined;

  // Scroll smoothly to active row when modal opens (in case FlatList stays mounted or mounts fresh)
  useEffect(() => {
    if (!visible || gridModel.rows.length === 0) return;
    if (gridModel.activeRowIndex <= 0) return;
    const targetRow = Math.min(gridModel.activeRowIndex, gridModel.rows.length - 1);

    if (openScrollTimerRef.current) {
      clearTimeout(openScrollTimerRef.current);
    }
    openScrollTimerRef.current = setTimeout(() => {
      openScrollTimerRef.current = null;
      flatListRef.current?.scrollToIndex({
        index: targetRow,
        animated: false,
        viewPosition: 0.35,
      });
    }, 60);

    return () => {
      if (openScrollTimerRef.current) {
        clearTimeout(openScrollTimerRef.current);
        openScrollTimerRef.current = null;
      }
    };
    // Only trigger when modal becomes visible, not on every background mutation
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  const getItemLayout = useCallback(
    (_data: ArrayLike<ProgressGridRow> | null | undefined, index: number) => ({
      length: rowHeight,
      offset: rowHeight * index,
      index,
    }),
    [rowHeight],
  );

  const handleScrollToIndexFailed = useCallback(
    (info: { index: number; averageItemLength: number }) => {
      if (scrollRetryTimerRef.current) {
        clearTimeout(scrollRetryTimerRef.current);
      }
      const fallbackOffset = Math.max(0, info.index * rowHeight);
      scrollRetryTimerRef.current = setTimeout(() => {
        scrollRetryTimerRef.current = null;
        flatListRef.current?.scrollToOffset({
          offset: fallbackOffset,
          animated: false,
        });
      }, 60);
    },
    [rowHeight],
  );

  const viewabilityConfig = useRef({
    itemVisiblePercentThreshold: 10,
  }).current;

  const onViewableItemsChanged = useRef(
    ({
      viewableItems,
    }: {
      viewableItems: ReadonlyArray<{ item: ProgressGridRow; isViewable: boolean }>;
    }) => {
      const resolver = onResolveVisibleThumbsRef.current;
      if (!resolver) return;

      let added = false;
      for (const token of viewableItems) {
        if (!token.isViewable || !token.item?.cells) continue;
        for (const cell of token.item.cells) {
          if (!pendingVisibleAssetsRef.current.has(cell.asset.id)) {
            pendingVisibleAssetsRef.current.set(cell.asset.id, cell.asset);
            added = true;
          }
        }
      }
      if (!added) return;

      if (!visibleThrottleTimerRef.current) {
        visibleThrottleTimerRef.current = setTimeout(() => {
          visibleThrottleTimerRef.current = null;
          const batch = Array.from(pendingVisibleAssetsRef.current.values());
          pendingVisibleAssetsRef.current.clear();
          if (batch.length > 0) {
            onResolveVisibleThumbsRef.current?.(batch);
          }
        }, THUMB_RESOLVE_THROTTLE_MS);
      }
    },
  ).current;

  const handleSelectCell = useCallback(
    (deckIndex: number) => {
      selectionHaptic();
      Keyboard.dismiss();
      onSelectDeckIndex(deckIndex);
    },
    [onSelectDeckIndex],
  );

  const handlePressSegment = useCallback(
    (seg: ProgressQuickJumpSegment) => {
      selectionHaptic();
      Keyboard.dismiss();
      setJumpError(null);
      if (seg.inLoadedWindow && typeof seg.targetDeckIndex === 'number') {
        onSelectDeckIndex(seg.targetDeckIndex);
      } else {
        onSeekToRawOffset(seg.targetRawOffset);
      }
    },
    [onSelectDeckIndex, onSeekToRawOffset],
  );

  const handleSubmitNumericJump = useCallback(() => {
    const trimmed = jumpInput.trim();
    const parsed = Number.parseInt(trimmed, 10);
    if (!/^\d+$/.test(trimmed) || !Number.isFinite(parsed) || parsed < 1) {
      setJumpError('请输入 ≥ 1 的有效张数');
      return;
    }
    setJumpError(null);
    Keyboard.dismiss();
    selectionHaptic();

    const res = resolveTargetJumpRequest({
      requestedOneBasedNumber: parsed,
      deckCount: assets.length,
      windowStartOffset,
      nextPageOffset,
      knownTotalCount,
    });
    if (res.mode === 'in_window') {
      onSelectDeckIndex(res.deckIndex);
    } else {
      onSeekToRawOffset(res.targetRawOffset);
    }
  }, [
    jumpInput,
    assets.length,
    windowStartOffset,
    nextPageOffset,
    knownTotalCount,
    onSelectDeckIndex,
    onSeekToRawOffset,
  ]);

  const handleEndReached = useCallback(() => {
    if (!loadingMore && !loadingWindow && hasMoreAssets && assets.length > 0) {
      onLoadMoreWindow();
    }
  }, [loadingMore, loadingWindow, hasMoreAssets, assets.length, onLoadMoreWindow]);

  const handleCloudBadgePress = useCallback(() => {
    if (!cloudSyncStatus) return;
    selectionHaptic();
    if (cloudSyncStatus.failedCount > 0 || cloudSyncStatus.pendingCount > 0) {
      onFlushCloudSync?.();
    } else {
      onToggleAutoSync?.();
    }
  }, [cloudSyncStatus, onFlushCloudSync, onToggleAutoSync]);

  const handleSelectFilter = useCallback((nextFilter: ProgressGridFilterId) => {
    selectionHaptic();
    setFilter(nextFilter);
  }, []);

  const cloudBadge = useMemo(() => {
    if (source !== 'synology' || !cloudSyncStatus) return null;
    if (cloudSyncStatus.syncing) {
      return {
        label: '同步中',
        color: AppTheme.accent,
        borderColor: 'rgba(77,163,255,0.45)',
        bgColor: 'rgba(77,163,255,0.14)',
        icon: 'cloud-upload-outline' as const,
        spinning: true,
      };
    }
    if (cloudSyncStatus.failedCount > 0) {
      return {
        label: `待重试 ${cloudSyncStatus.failedCount}`,
        color: AppTheme.danger,
        borderColor: 'rgba(255,107,107,0.5)',
        bgColor: 'rgba(255,107,107,0.14)',
        icon: 'cloud-offline-outline' as const,
        spinning: false,
      };
    }
    if (cloudSyncStatus.pendingCount > 0) {
      return {
        label: `待同步 ${cloudSyncStatus.pendingCount}`,
        color: AppTheme.accentWarm,
        borderColor: 'rgba(255,179,71,0.48)',
        bgColor: 'rgba(255,179,71,0.12)',
        icon: 'cloud-upload-outline' as const,
        spinning: false,
      };
    }
    if (!cloudSyncStatus.enabled) {
      return {
        label: '自动同步已关',
        color: AppTheme.textSecondary,
        borderColor: AppTheme.border,
        bgColor: AppTheme.surfaceElevated,
        icon: 'cloud-outline' as const,
        spinning: false,
      };
    }
    return {
      label: `☁️ 已上云 ${cloudSyncStatus.syncedCount}`,
      color: AppTheme.success,
      borderColor: 'rgba(74,222,128,0.42)',
      bgColor: 'rgba(74,222,128,0.12)',
      icon: null,
      spinning: false,
    };
  }, [source, cloudSyncStatus]);

  const renderRow = useCallback(
    ({ item: row }: { item: ProgressGridRow }) => (
      <View style={[styles.gridRow, { height: rowHeight, paddingBottom: ROW_BOTTOM_GAP }]}>
        {row.cells.map((cell) => {
          const mapped = mapAssetUri(cell.asset);
          const uri = mapped.thumbUri || mapped.uri;
          return (
            <ProgressGridCell
              key={cell.asset.id}
              cell={cell}
              cellSize={cellSize}
              mappedUri={uri}
              onPress={handleSelectCell}
            />
          );
        })}
      </View>
    ),
    [rowHeight, cellSize, mapAssetUri, handleSelectCell],
  );

  const listHeader = useMemo(() => {
    if (windowStartOffset <= 0) return null;
    return (
      <Pressable
        onPress={onLoadEarlierWindow}
        disabled={loadingEarlier}
        accessibilityRole="button"
        accessibilityLabel={`加载前序分段，当前从第 ${windowStartOffset + 1} 张起`}
        style={({ pressed }) => [
          styles.windowLoadBtn,
          styles.windowLoadBtnTop,
          loadingEarlier && styles.btnDisabled,
          pressed && !loadingEarlier && styles.btnPressed,
        ]}
      >
        {loadingEarlier ? (
          <ActivityIndicator size="small" color={AppTheme.accent} />
        ) : null}
        <Text style={styles.windowLoadBtnText}>
          {loadingEarlier
            ? '正在加载前序分段...'
            : `⬆ 加载前序分段（当前从 #${windowStartOffset + 1} 起）`}
        </Text>
      </Pressable>
    );
  }, [windowStartOffset, loadingEarlier, onLoadEarlierWindow]);

  const listFooter = useMemo(() => {
    if (hasMoreAssets) {
      return (
        <Pressable
          onPress={onLoadMoreWindow}
          disabled={loadingMore}
          accessibilityRole="button"
          accessibilityLabel="加载更多后续缩略图"
          style={({ pressed }) => [
            styles.windowLoadBtn,
            styles.windowLoadBtnBottom,
            loadingMore && styles.btnDisabled,
            pressed && !loadingMore && styles.btnPressed,
          ]}
        >
          {loadingMore ? (
            <ActivityIndicator size="small" color={AppTheme.accent} />
          ) : null}
          <Text style={styles.windowLoadBtnText}>
            {loadingMore ? '正在加载更多缩略图...' : '⬇ 加载更多后续缩略图'}
          </Text>
        </Pressable>
      );
    }
    if (assets.length > 0) {
      return (
        <View style={styles.listEndCaptionBox}>
          <Text style={styles.listEndCaption}>
            已加载当前范围全部缩略图（共 {assets.length} 张照片）
          </Text>
        </View>
      );
    }
    return null;
  }, [hasMoreAssets, loadingMore, onLoadMoreWindow, assets.length]);

  const listEmpty = useMemo(() => {
    if (loadingWindow) return null;
    return (
      <View style={styles.emptyBox}>
        <Ionicons name="grid-outline" size={32} color={AppTheme.textSecondary} />
        <Text style={styles.emptyTitle}>
          {filter === 'all' ? '当前范围暂无缩略图' : '当前筛选条件下暂无照片'}
        </Text>
        {filter !== 'all' ? (
          <Pressable
            onPress={() => handleSelectFilter('all')}
            style={({ pressed }) => [styles.emptyResetBtn, pressed && styles.btnPressed]}
          >
            <Text style={styles.emptyResetBtnText}>查看全部 ({gridModel.counts.all})</Text>
          </Pressable>
        ) : null}
      </View>
    );
  }, [loadingWindow, filter, gridModel.counts.all, handleSelectFilter]);

  const progressPercent = Math.max(0, Math.min(100, (progressDisplay.progressRatio || 0) * 100));

  return (
    <Modal
      visible={visible}
      transparent={false}
      animationType="fade"
      statusBarTranslucent
      presentationStyle={Platform.OS === 'ios' ? 'fullScreen' : undefined}
      onRequestClose={onClose}
    >
      <View
        style={[
          styles.root,
          {
            paddingTop: Math.max(insets.top, 12),
            paddingBottom: Math.max(insets.bottom, 10),
          },
        ]}
      >
        <View
          style={[
            styles.contentFrame,
            layout.isWide && { maxWidth: layout.contentMaxWidth },
          ]}
        >
        {/* Top Header */}
        <View style={styles.header}>
          <View style={styles.headerLeft}>
            <Text style={styles.title} numberOfLines={1}>
              全屏缩略图进度定位
            </Text>
            <Text style={styles.scopeSubtitle} numberOfLines={1}>
              {scopeTitle}
            </Text>
            <Text style={styles.progressSummary} numberOfLines={1}>
              {progressDisplay.detailLabel}
            </Text>
          </View>

          <View style={styles.headerRight}>
            {cloudBadge ? (
              <Pressable
                onPress={handleCloudBadgePress}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel={cloudBadge.label}
                style={({ pressed }) => [
                  styles.cloudBadge,
                  {
                    backgroundColor: cloudBadge.bgColor,
                    borderColor: cloudBadge.borderColor,
                  },
                  pressed && styles.btnPressed,
                ]}
              >
                {cloudBadge.spinning ? (
                  <ActivityIndicator size={11} color={cloudBadge.color} />
                ) : cloudBadge.icon ? (
                  <Ionicons name={cloudBadge.icon} size={12} color={cloudBadge.color} />
                ) : null}
                <Text
                  style={[styles.cloudBadgeText, { color: cloudBadge.color }]}
                  numberOfLines={1}
                >
                  {cloudBadge.label}
                </Text>
              </Pressable>
            ) : null}

            <Pressable
              onPress={() => {
                selectionHaptic();
                onClose();
              }}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="关闭全屏缩略图进度定位"
              style={({ pressed }) => [styles.closeBtn, pressed && styles.btnPressed]}
            >
              <Ionicons name="close" size={20} color={AppTheme.textPrimary} />
            </Pressable>
          </View>
        </View>

        {/* Thin progress bar */}
        <View style={styles.progressTrack}>
          <View style={[styles.progressFill, { width: `${progressPercent}%` }]} />
        </View>

        {/* Compact annotation breakdown strip */}
        <View style={styles.annotationStrip}>
          <View style={styles.annotationPrimaryRow}>
            <Text style={styles.annotationHeadline} numberOfLines={1}>
              {breakdown.labels.annotationHeadlineText}
            </Text>
            {annotationPills.length > 0 ? (
              <View style={styles.annotationPillsRow}>
                {annotationPills.map((pill) => (
                  <View
                    key={pill.key}
                    style={[
                      styles.annotationPill,
                      {
                        backgroundColor: pill.bgColor,
                        borderColor: pill.borderColor,
                      },
                    ]}
                  >
                    <Text
                      style={[styles.annotationPillText, { color: pill.color }]}
                      numberOfLines={1}
                    >
                      {pill.label}
                    </Text>
                  </View>
                ))}
              </View>
            ) : null}
          </View>
          {breakdown.labels.multiFileNoteText ? (
            <Text style={styles.annotationMultiFileNote} numberOfLines={1}>
              {breakdown.labels.multiFileNoteText}
            </Text>
          ) : null}
        </View>

        {/* Quick Jump Bar: Segments + Inline Numeric Input */}
        <View style={styles.controlsCard}>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={styles.segmentScrollContent}
          >
            {quickSegments.map((seg) => {
              const isNearCurrent =
                Math.abs(seg.targetGlobalNumber - progressDisplay.currentGlobalNumber) <= 1;
              return (
                <Pressable
                  key={seg.id}
                  onPress={() => handlePressSegment(seg)}
                  accessibilityRole="button"
                  accessibilityLabel={`跳转至 ${seg.label}${seg.inLoadedWindow ? '' : '（按偏移定位加载）'}`}
                  style={({ pressed }) => [
                    styles.segmentPill,
                    seg.inLoadedWindow
                      ? styles.segmentPillLoaded
                      : styles.segmentPillRemote,
                    isNearCurrent && styles.segmentPillCurrent,
                    pressed && styles.btnPressed,
                  ]}
                >
                  <Text
                    style={[
                      styles.segmentPillText,
                      isNearCurrent && styles.segmentPillTextCurrent,
                    ]}
                  >
                    {seg.label}
                  </Text>
                  {!seg.inLoadedWindow ? (
                    <Ionicons
                      name="locate-outline"
                      size={11}
                      color={AppTheme.accentWarm}
                    />
                  ) : null}
                </Pressable>
              );
            })}
          </ScrollView>

          <View style={styles.numericJumpRow}>
            <Text style={styles.numericJumpLabel}>跳至第</Text>
            <TextInput
              value={jumpInput}
              onChangeText={(text) => {
                setJumpInput(text.replace(/[^0-9]/g, ''));
                if (jumpError) setJumpError(null);
              }}
              keyboardType="number-pad"
              returnKeyType="go"
              onSubmitEditing={handleSubmitNumericJump}
              placeholder={effectiveMaxHint > 0 ? `1-${effectiveMaxHint}` : '1'}
              placeholderTextColor={AppTheme.textSecondary}
              maxLength={7}
              style={styles.numericInput}
              accessibilityLabel="输入目标张数"
            />
            <Text style={styles.numericJumpLabel}>张</Text>
            <Pressable
              onPress={handleSubmitNumericJump}
              accessibilityRole="button"
              accessibilityLabel="定位到输入张数"
              style={({ pressed }) => [
                styles.numericJumpBtn,
                pressed && styles.btnPressed,
              ]}
            >
              <Ionicons name="locate" size={13} color="#090D14" />
              <Text style={styles.numericJumpBtnText}>定位</Text>
            </Pressable>
            {jumpError ? (
              <Text style={styles.jumpErrorText} numberOfLines={1}>
                {jumpError}
              </Text>
            ) : null}
          </View>
        </View>

        {/* Filter & Recovery Row */}
        <View style={styles.filterRecoverySection}>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={styles.filterScrollContent}
          >
            {FILTER_DEFS.map((def) => {
              const active = filter === def.id;
              const count = gridModel.counts[def.id];
              return (
                <Pressable
                  key={def.id}
                  onPress={() => handleSelectFilter(def.id)}
                  accessibilityRole="tab"
                  accessibilityState={{ selected: active }}
                  style={({ pressed }) => [
                    styles.filterChip,
                    active && styles.filterChipActive,
                    pressed && !active && styles.btnPressed,
                  ]}
                >
                  <Text
                    style={[
                      styles.filterChipText,
                      active && styles.filterChipTextActive,
                    ]}
                  >
                    {def.label} ({count})
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>

          <View style={styles.recoveryRow}>
            {lastJumpOriginLabel && onReturnToJumpOrigin ? (
              <Pressable
                onPress={() => {
                  selectionHaptic();
                  onReturnToJumpOrigin();
                }}
                accessibilityRole="button"
                accessibilityLabel={`返回跳转前位置 ${lastJumpOriginLabel}`}
                style={({ pressed }) => [
                  styles.returnOriginBtn,
                  pressed && styles.btnPressed,
                ]}
              >
                <Text style={styles.returnOriginText} numberOfLines={1}>
                  ↩ 返回跳转前 · {lastJumpOriginLabel}
                </Text>
              </Pressable>
            ) : (
              <View style={styles.recoverySpacer} />
            )}

            {onOpenAnnotatedReview && breakdown.loadedAnnotatedCount > 0 ? (
              <Pressable
                onPress={() => {
                  selectionHaptic();
                  onOpenAnnotatedReview();
                }}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel={`核对已标注照片，共 ${breakdown.loadedAnnotatedCount} 张`}
                style={({ pressed }) => [
                  styles.auditReviewBtn,
                  pressed && styles.btnPressed,
                ]}
              >
                <Ionicons name="checkmark-done-outline" size={12} color={AppTheme.accentWarm} />
                <Text style={styles.auditReviewBtnText}>
                  核对已标 ({breakdown.loadedAnnotatedCount})
                </Text>
              </Pressable>
            ) : null}

            <Pressable
              onPress={() => {
                selectionHaptic();
                onResetToFirstPhoto();
              }}
              accessibilityRole="button"
              accessibilityLabel="回到第一张照片"
              style={({ pressed }) => [
                styles.resetFirstBtn,
                pressed && styles.btnPressed,
              ]}
            >
              <Ionicons
                name="play-skip-back-outline"
                size={12}
                color={AppTheme.textPrimary}
              />
              <Text style={styles.resetFirstText}>回首张</Text>
            </Pressable>
          </View>
        </View>

        {/* Virtualized Responsive Thumbnail Grid */}
        <View style={styles.gridContainer}>
          <FlatList
            key={`progress-grid-${numColumns}`}
            ref={flatListRef}
            data={gridModel.rows}
            keyExtractor={(row) => row.key}
            renderItem={renderRow}
            getItemLayout={getItemLayout}
            initialScrollIndex={safeInitialRowIndex}
            onScrollToIndexFailed={handleScrollToIndexFailed}
            initialNumToRender={16}
            maxToRenderPerBatch={12}
            windowSize={7}
            removeClippedSubviews={Platform.OS === 'android'}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={styles.gridContent}
            onViewableItemsChanged={onViewableItemsChanged}
            viewabilityConfig={viewabilityConfig}
            ListHeaderComponent={listHeader ?? undefined}
            ListFooterComponent={listFooter ?? undefined}
            ListEmptyComponent={listEmpty ?? undefined}
            onEndReached={handleEndReached}
            onEndReachedThreshold={0.5}
          />

          {loadingWindow ? (
            <View style={styles.loadingOverlay}>
              <View style={styles.loadingCard}>
                <ActivityIndicator size="large" color={AppTheme.accentWarm} />
                <Text style={styles.loadingTitle}>正在定位目标分段缩略图...</Text>
              </View>
            </View>
          ) : null}
        </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: AppTheme.background,
  },
  contentFrame: {
    flex: 1,
    width: '100%',
    alignSelf: 'center',
  },

  header: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 10,
    paddingHorizontal: 14,
    paddingBottom: 8,
  },
  headerLeft: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  title: {
    color: AppTheme.textPrimary,
    fontSize: 16,
    fontWeight: '800',
  },
  scopeSubtitle: {
    color: AppTheme.accent,
    fontSize: 12,
    fontWeight: '700',
  },
  progressSummary: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingTop: 2,
  },
  cloudBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    minHeight: 28,
    paddingHorizontal: 8,
    borderRadius: 999,
    borderWidth: 1,
  },
  cloudBadgeText: {
    fontSize: 11,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  closeBtn: {
    width: 34,
    height: 34,
    borderRadius: 11,
    backgroundColor: AppTheme.surfaceElevated,
    borderWidth: 1,
    borderColor: AppTheme.border,
    alignItems: 'center',
    justifyContent: 'center',
  },

  progressTrack: {
    height: 3,
    backgroundColor: AppTheme.surface,
    marginHorizontal: 14,
    borderRadius: 999,
    overflow: 'hidden',
    marginBottom: 8,
  },
  progressFill: {
    height: '100%',
    backgroundColor: AppTheme.accentWarm,
    borderRadius: 999,
  },

  annotationStrip: {
    marginHorizontal: 12,
    marginBottom: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 10,
    backgroundColor: AppTheme.surface,
    borderWidth: 1,
    borderColor: AppTheme.border,
    gap: 3,
  },
  annotationPrimaryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 6,
  },
  annotationHeadline: {
    color: AppTheme.textPrimary,
    fontSize: 11,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  annotationPillsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 4,
  },
  annotationPill: {
    paddingHorizontal: 6,
    paddingVertical: 1.5,
    borderRadius: DesignTokens.radius.sm,
    borderWidth: StyleSheet.hairlineWidth,
  },
  annotationPillText: {
    fontSize: 10,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  annotationMultiFileNote: {
    color: AppTheme.textSecondary,
    fontSize: 10,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },

  controlsCard: {
    marginHorizontal: 12,
    backgroundColor: AppTheme.surface,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: AppTheme.border,
    paddingVertical: 8,
    gap: 8,
    marginBottom: 8,
  },
  segmentScrollContent: {
    paddingHorizontal: 10,
    gap: 6,
    alignItems: 'center',
  },
  segmentPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    minHeight: 28,
    paddingHorizontal: 10,
    borderRadius: 999,
    borderWidth: 1,
  },
  segmentPillLoaded: {
    backgroundColor: AppTheme.surfaceElevated,
    borderColor: AppTheme.border,
  },
  segmentPillRemote: {
    backgroundColor: 'rgba(255,179,71,0.08)',
    borderColor: 'rgba(255,179,71,0.42)',
    borderStyle: 'dashed',
  },
  segmentPillCurrent: {
    backgroundColor: 'rgba(255,179,71,0.18)',
    borderColor: AppTheme.accentWarm,
    borderStyle: 'solid',
  },
  segmentPillText: {
    color: AppTheme.textPrimary,
    fontSize: 11,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  segmentPillTextCurrent: {
    color: AppTheme.accentWarm,
  },

  numericJumpRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
  },
  numericJumpLabel: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    fontWeight: '600',
  },
  numericInput: {
    minWidth: 78,
    maxWidth: 108,
    height: 32,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: AppTheme.border,
    backgroundColor: AppTheme.background,
    color: AppTheme.textPrimary,
    fontSize: 13,
    fontWeight: '700',
    textAlign: 'center',
    paddingHorizontal: 8,
    paddingVertical: 0,
    fontVariant: ['tabular-nums'],
  },
  numericJumpBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    height: 32,
    paddingHorizontal: 12,
    borderRadius: 8,
    backgroundColor: AppTheme.accentWarm,
  },
  numericJumpBtnText: {
    color: '#090D14',
    fontSize: 12,
    fontWeight: '800',
  },
  jumpErrorText: {
    flex: 1,
    color: AppTheme.danger,
    fontSize: 11,
    fontWeight: '600',
  },

  filterRecoverySection: {
    gap: 6,
    marginBottom: 8,
  },
  filterScrollContent: {
    paddingHorizontal: 12,
    gap: 6,
    alignItems: 'center',
  },
  filterChip: {
    minHeight: 30,
    paddingHorizontal: 11,
    borderRadius: DesignTokens.radius.pill,
    borderWidth: 1,
    borderColor: DesignTokens.interactive.pillIdleBorder,
    backgroundColor: DesignTokens.interactive.pillIdleBg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  filterChipActive: {
    backgroundColor: 'rgba(77,163,255,0.16)',
    borderColor: AppTheme.accent,
  },
  filterChipText: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  filterChipTextActive: {
    color: AppTheme.accent,
  },

  recoveryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingHorizontal: 12,
  },
  recoverySpacer: {
    flex: 1,
  },
  returnOriginBtn: {
    flexShrink: 1,
    minHeight: 28,
    paddingHorizontal: 10,
    borderRadius: 8,
    backgroundColor: 'rgba(77,163,255,0.14)',
    borderWidth: 1,
    borderColor: 'rgba(77,163,255,0.4)',
    justifyContent: 'center',
  },
  returnOriginText: {
    color: AppTheme.accent,
    fontSize: 11,
    fontWeight: '700',
  },
  resetFirstBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    minHeight: 28,
    paddingHorizontal: 10,
    borderRadius: 8,
    backgroundColor: AppTheme.surfaceElevated,
    borderWidth: 1,
    borderColor: AppTheme.border,
  },
  resetFirstText: {
    color: AppTheme.textPrimary,
    fontSize: 11,
    fontWeight: '700',
  },
  auditReviewBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    minHeight: 28,
    paddingHorizontal: 10,
    borderRadius: DesignTokens.radius.pill,
    backgroundColor: 'rgba(255,179,71,0.14)',
    borderWidth: 1,
    borderColor: 'rgba(255,179,71,0.44)',
  },
  auditReviewBtnText: {
    color: AppTheme.accentWarm,
    fontSize: 11,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },

  gridContainer: {
    flex: 1,
    position: 'relative',
  },
  gridContent: {
    paddingHorizontal: GRID_PADDING_X,
    paddingTop: 4,
    paddingBottom: 20,
    flexGrow: 1,
  },
  gridRow: {
    flexDirection: 'row',
    gap: CELL_GAP,
  },
  cell: {
    borderRadius: 7,
    overflow: 'hidden',
    backgroundColor: AppTheme.surface,
    borderWidth: 1,
    borderColor: AppTheme.border,
    position: 'relative',
  },
  cellCurrent: {
    borderWidth: 2,
    borderColor: AppTheme.accentWarm,
  },
  cellRejected: {
    borderWidth: 2,
    borderColor: '#EF4444',
  },
  cellRejectedOverlay: {
    ...StyleSheet.absoluteFill,
  },
  cellRejectedScrimDark: {
    ...StyleSheet.absoluteFill,
    backgroundColor: 'rgba(10,12,18,0.48)',
  },
  cellRejectedScrimTint: {
    ...StyleSheet.absoluteFill,
    backgroundColor: 'rgba(220,38,38,0.16)',
  },
  cellRejectedBottomStrip: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: 2.5,
    backgroundColor: '#EF4444',
  },
  cellPressed: {
    opacity: 0.78,
  },
  cellPlaceholder: {
    ...StyleSheet.absoluteFill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: AppTheme.surface,
  },

  cellTopRow: {
    position: 'absolute',
    top: 3,
    left: 3,
    right: 3,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 3,
  },
  numBadge: {
    paddingHorizontal: 4,
    paddingVertical: 1,
    borderRadius: 4,
    backgroundColor: AppTheme.overlayButton,
  },
  numBadgeCurrent: {
    backgroundColor: 'rgba(255,179,71,0.92)',
  },
  numBadgeText: {
    color: AppTheme.textPrimary,
    fontSize: 9,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  numBadgeTextCurrent: {
    color: '#090D14',
  },
  groupBadge: {
    paddingHorizontal: 4,
    paddingVertical: 1,
    borderRadius: 4,
    backgroundColor: 'rgba(15,17,23,0.78)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(77,163,255,0.6)',
  },
  groupBadgeText: {
    color: AppTheme.accent,
    fontSize: 8,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  videoBadge: {
    width: 16,
    height: 16,
    borderRadius: 8,
    backgroundColor: AppTheme.overlayButton,
    alignItems: 'center',
    justifyContent: 'center',
  },

  cellBottomRow: {
    position: 'absolute',
    bottom: 3,
    left: 3,
    right: 3,
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    gap: 3,
  },
  currentBadge: {
    paddingHorizontal: 4,
    paddingVertical: 1,
    borderRadius: 4,
    backgroundColor: AppTheme.accentWarm,
  },
  currentBadgeText: {
    color: '#090D14',
    fontSize: 9,
    fontWeight: '900',
  },
  statusBadge: {
    paddingHorizontal: 4,
    paddingVertical: 1,
    borderRadius: 4,
    borderWidth: StyleSheet.hairlineWidth,
  },
  statusBadgeText: {
    fontSize: 9,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  cloudDotBadge: {
    width: 16,
    height: 16,
    borderRadius: 8,
    backgroundColor: 'rgba(15,17,23,0.75)',
    alignItems: 'center',
    justifyContent: 'center',
  },

  windowLoadBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    minHeight: 40,
    borderRadius: 10,
    backgroundColor: AppTheme.surfaceElevated,
    borderWidth: 1,
    borderColor: 'rgba(77,163,255,0.42)',
    paddingHorizontal: 14,
  },
  windowLoadBtnTop: {
    marginBottom: 8,
  },
  windowLoadBtnBottom: {
    marginTop: 6,
  },
  windowLoadBtnText: {
    color: AppTheme.accent,
    fontSize: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  listEndCaptionBox: {
    alignItems: 'center',
    paddingVertical: 14,
  },
  listEndCaption: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },

  emptyBox: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 56,
    gap: 10,
  },
  emptyTitle: {
    color: AppTheme.textSecondary,
    fontSize: 13,
    fontWeight: '600',
  },
  emptyResetBtn: {
    minHeight: 34,
    paddingHorizontal: 14,
    borderRadius: 9,
    backgroundColor: AppTheme.surfaceElevated,
    borderWidth: 1,
    borderColor: AppTheme.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyResetBtnText: {
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '700',
  },

  loadingOverlay: {
    ...StyleSheet.absoluteFill,
    backgroundColor: AppTheme.overlayScrim,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
  },
  loadingCard: {
    alignItems: 'center',
    gap: 12,
    paddingVertical: 22,
    paddingHorizontal: 26,
    borderRadius: 16,
    backgroundColor: AppTheme.surface,
    borderWidth: 1,
    borderColor: AppTheme.border,
  },
  loadingTitle: {
    color: AppTheme.textPrimary,
    fontSize: 13,
    fontWeight: '700',
  },

  btnDisabled: {
    opacity: 0.55,
  },
  btnPressed: {
    opacity: 0.76,
  },
});
