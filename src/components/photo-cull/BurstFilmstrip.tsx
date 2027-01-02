/**
 * 连拍 / 邻近时间线胶片条（Darkroom Contact Sheet）：
 * - 处于 3s 连拍簇时优先展示「连拍优选」同簇缩略图，并在每张角标展示当前已审决策状态（待删/保留/精选/跳过）。
 * - 非连拍场景自动回退为当前切片的邻近胶片条（纵向半径 12 / 最多 25 张，横向半径 7 / 最多 15 张），并平滑居中当前激活帧。
 * - 若点击的连拍同簇照片已不在当前 deck 队列（如已被审过过滤），回传 `inDeck=false` 由上层打开预览弹窗而非静默无响应。
 */
import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  type LayoutChangeEvent,
  Pressable,
  ScrollView,
  type ScrollViewInstance,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { AppTheme } from '@/constants/theme';
import { logNasImageLoadFail } from '@/lib/diagnostics/appLogger';
import { compactThumbReadyState } from '@/lib/photo-cull/nasThumbDiag';
import { computeNearbyAssets } from '@/lib/photo-cull/cullEngine';
import type { CullAsset, CullDecision, PendingMutation } from '@/lib/photo-cull/types';
import { resolveImageViewCachePolicy } from '@/lib/storage/storagePolicy';

export interface BurstFilmstripProps {
  currentAsset: CullAsset;
  allAssets: CullAsset[];
  deckAssets: CullAsset[];
  currentIndex: number;
  reviewedIds: Record<string, CullDecision>;
  pendingMutations?: Record<string, PendingMutation>;
  sessionSkippedIds?: string[];
  showNearbyFallback?: boolean;
  onSelectAsset: (assetId: string, inDeck: boolean) => void;
  orientation?: 'horizontal' | 'vertical';
  collapsed?: boolean;
  onToggleExpand?: () => void;
  showCollapseAction?: boolean;
  maxHeight?: number;
  glass?: boolean;
  hideHeader?: boolean;
  /** 是否在当前激活帧显示琥珀金片门指示条（默认 true） */
  showFrameIndicator?: boolean;
  /** 收起按钮自定义文案（默认纵向 '收起' / 横向 '收起 ▴'） */
  collapseLabel?: string;
  /** 邻近胶片窗口半径（默认纵向 12 / 横向 7） */
  nearbyRadius?: number;
  /** 是否为 NAS 模式（用于文案区分：1★ vs 待删） */
  isNasMode?: boolean;
  /** 一键将当前连拍组其余照片标为淘汰（NAS 1★ / 本地待删） */
  onRejectRestOfBurst?: () => void;
  /** 当前连拍组内除当前张外待处理的其余照片数量 */
  burstRestCount?: number;
}

const ITEM_GAP = 6;
const VERTICAL_SLOT_HEIGHT = 50;
const VERTICAL_SLOT_WIDTH = 54;
const VERTICAL_PADDING_TOP = 4;
const VERTICAL_PADDING_BOTTOM = 8;
const HORIZONTAL_BURST_SLOT_WIDTH = 50;
const HORIZONTAL_NEARBY_SLOT_WIDTH = 44;
const HORIZONTAL_SLOT_HEIGHT = 48;
const HORIZONTAL_PADDING_X = 4;
const DEFAULT_VERTICAL_RADIUS = 12;
const DEFAULT_HORIZONTAL_RADIUS = 7;

const DECISION_META: Record<
  CullDecision,
  { color: string; icon: React.ComponentProps<typeof Ionicons>['name'] }
> = {
  trash: { color: AppTheme.danger, icon: 'close' },
  keep: { color: AppTheme.success, icon: 'checkmark' },
  favorite: { color: AppTheme.accentWarm, icon: 'star' },
  skip: { color: AppTheme.accent, icon: 'arrow-down' },
};

function buildFilmstripThumbCandidates(peer: CullAsset): string[] {
  const raw = [
    peer.thumbUri,
    ...(peer.thumbFallbackUris ?? []),
    peer.previewUri,
    ...(peer.previewFallbackUris ?? []),
    peer.uri,
  ];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const trimmed = typeof item === 'string' ? item.trim() : '';
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function FilmstripThumbImage({ peer }: { peer: CullAsset }) {
  const candidates = useMemo(
    () => buildFilmstripThumbCandidates(peer),
    [
      peer.id,
      peer.thumbUri,
      peer.previewUri,
      peer.uri,
      peer.thumbFallbackUris,
      peer.previewFallbackUris,
    ],
  );
  const [idx, setIdx] = useState(0);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setIdx(0);
    setFailed(false);
  }, [peer.id, peer.thumbUri, peer.previewUri]);

  if (failed || candidates.length === 0) {
    return (
      <View style={styles.thumbPlaceholder}>
        <Ionicons
          name={peer.mediaType === 'video' ? 'videocam-outline' : 'alert-circle-outline'}
          size={16}
          color={peer.mediaType === 'video' ? AppTheme.accentWarm : AppTheme.textSecondary}
        />
      </View>
    );
  }

  const activeUri = candidates[Math.min(idx, candidates.length - 1)];
  return (
    <Image
      source={{ uri: activeUri }}
      style={styles.thumb}
      contentFit="cover"
      cachePolicy={resolveImageViewCachePolicy(activeUri)}
      onError={(e) => {
        if (idx + 1 >= candidates.length) {
          logNasImageLoadFail({
            url: activeUri,
            extra: {
              surface: 'filmstrip',
              assetId: peer.id,
              ownerUserId: peer.ownerUserId,
              folderId: peer.folderId,
              mediaType: peer.mediaType,
              thumbReadyState: compactThumbReadyState(peer.thumbReadyState),
              cachePolicy: resolveImageViewCachePolicy(activeUri),
              candidateIdx: idx,
              candidateCount: candidates.length,
              error: e?.error,
            },
          });
          setFailed(true);
        } else {
          setIdx((prev) => prev + 1);
        }
      }}
    />
  );
}

export function BurstFilmstrip({
  currentAsset,
  allAssets,
  deckAssets,
  currentIndex,
  reviewedIds,
  pendingMutations,
  sessionSkippedIds = [],
  showNearbyFallback = true,
  onSelectAsset,
  orientation = 'horizontal',
  collapsed = false,
  onToggleExpand,
  showCollapseAction = false,
  maxHeight,
  glass = false,
  hideHeader = false,
  showFrameIndicator = true,
  collapseLabel,
  nearbyRadius,
  isNasMode = false,
  onRejectRestOfBurst,
  burstRestCount,
}: BurstFilmstripProps) {
  const isVertical = orientation === 'vertical';
  const resolvedRadius = nearbyRadius ?? (isVertical ? DEFAULT_VERTICAL_RADIUS : DEFAULT_HORIZONTAL_RADIUS);

  const scrollViewRef = useRef<ScrollViewInstance>(null);
  const [viewportLen, setViewportLen] = useState(0);
  const hasInitialScrolledRef = useRef(false);
  const prevOrientationRef = useRef(orientation);

  const deckIdSet = useMemo(() => new Set(deckAssets.map((a) => a.id)), [deckAssets]);
  const skippedIdSet = useMemo(() => new Set(sessionSkippedIds), [sessionSkippedIds]);

  const burstPeers = useMemo(() => {
    if (!currentAsset.burstGroupId) return [];
    return allAssets.filter((a) => a.burstGroupId === currentAsset.burstGroupId);
  }, [allAssets, currentAsset.burstGroupId]);

  const isBurst = burstPeers.length >= 2;
  const nearbyItems = useMemo(() => {
    if (isBurst || !showNearbyFallback) return [];
    return computeNearbyAssets(deckAssets, currentIndex, resolvedRadius);
  }, [currentIndex, deckAssets, isBurst, resolvedRadius, showNearbyFallback]);

  const displayList = useMemo(
    () =>
      isBurst
        ? burstPeers.map((asset, i) => ({
            asset,
            label: `${i + 1}`,
            inDeck: deckIdSet.has(asset.id),
          }))
        : nearbyItems.map(({ asset, index }) => ({
            asset,
            label: `${index + 1}`,
            inDeck: true,
          })),
    [burstPeers, deckIdSet, isBurst, nearbyItems],
  );

  const activeDisplayIndex = useMemo(
    () => displayList.findIndex((item) => item.asset.id === currentAsset.id),
    [currentAsset.id, displayList],
  );

  // 折叠或切换方向时重置首帧标志，确保再次展开/换向时无跳跃贴中当前帧
  useEffect(() => {
    if (collapsed) {
      hasInitialScrolledRef.current = false;
      setViewportLen(0);
      return;
    }
    if (prevOrientationRef.current !== orientation) {
      prevOrientationRef.current = orientation;
      hasInitialScrolledRef.current = false;
      setViewportLen(0);
    }
  }, [collapsed, orientation]);

  // 自动居中当前激活帧（首帧无动画防跳跃，切图平滑滚动）
  useEffect(() => {
    if (collapsed || displayList.length < 2 || activeDisplayIndex < 0 || viewportLen <= 0) {
      return;
    }
    const cellStep = isVertical
      ? VERTICAL_SLOT_HEIGHT
      : isBurst
        ? HORIZONTAL_BURST_SLOT_WIDTH
        : HORIZONTAL_NEARBY_SLOT_WIDTH;
    const padStart = isVertical ? VERTICAL_PADDING_TOP : HORIZONTAL_PADDING_X;
    const padEnd = isVertical ? VERTICAL_PADDING_BOTTOM : HORIZONTAL_PADDING_X;
    const itemCenter = padStart + activeDisplayIndex * (cellStep + ITEM_GAP) + cellStep / 2;
    const totalLen =
      padStart +
      displayList.length * cellStep +
      Math.max(0, displayList.length - 1) * ITEM_GAP +
      padEnd;
    const maxOffset = Math.max(0, totalLen - viewportLen);
    const targetOffset = Math.max(0, Math.min(maxOffset, itemCenter - viewportLen / 2));

    const shouldAnimate = hasInitialScrolledRef.current;
    hasInitialScrolledRef.current = true;

    const rafId = requestAnimationFrame(() => {
      if (isVertical) {
        scrollViewRef.current?.scrollTo({ y: targetOffset, animated: shouldAnimate });
      } else {
        scrollViewRef.current?.scrollTo({ x: targetOffset, animated: shouldAnimate });
      }
    });
    return () => cancelAnimationFrame(rafId);
  }, [activeDisplayIndex, collapsed, currentAsset.id, displayList.length, isBurst, isVertical, viewportLen]);

  const handleScrollLayout = (event: LayoutChangeEvent) => {
    const measured = isVertical
      ? event.nativeEvent.layout.height
      : event.nativeEvent.layout.width;
    if (measured > 0 && Math.abs(measured - viewportLen) > 1) {
      setViewportLen(measured);
    }
  };

  if (displayList.length < 2) return null;

  const burstIdx = currentAsset.burstIndex ?? 1;
  const burstCount = burstPeers.length;
  const totalDeckCount = Math.max(1, deckAssets.length);
  const progressRatio = Math.max(0, Math.min(1, (currentIndex + 1) / totalDeckCount));
  const resolvedCollapseLabel = collapseLabel ?? (isVertical ? '收起' : '收起 ▴');

  const collapsedLabel = isBurst
    ? `连拍 ${burstIdx}/${burstCount} ▾`
    : `胶片 ${currentIndex + 1}/${deckAssets.length} ▾`;
  const collapsedVerticalCount = isBurst
    ? `${burstIdx}/${burstCount}`
    : `${currentIndex + 1}/${deckAssets.length}`;

  if (collapsed) {
    if (isVertical) {
      return (
        <Pressable
          onPress={() => onToggleExpand?.()}
          accessibilityRole="button"
          accessibilityLabel={`展开${isBurst ? '连拍胶片表' : '邻近胶片表'}`}
          style={({ pressed }) => [
            styles.collapsedPillVertical,
            glass ? styles.collapsedPillGlass : styles.collapsedPillSolid,
            isBurst && !glass && styles.collapsedPillBurstSolid,
            pressed && { opacity: 0.72 },
          ]}
        >
          <Ionicons
            name="film-outline"
            size={13}
            color={isBurst ? AppTheme.accentWarm : AppTheme.textSecondary}
          />
          <Text
            style={[styles.collapsedTextVertical, isBurst && styles.captionBurst]}
            numberOfLines={1}
          >
            {collapsedVerticalCount}
          </Text>
          <Text
            style={[styles.collapsedChevronVertical, isBurst && styles.captionBurst]}
          >
            ▸
          </Text>
        </Pressable>
      );
    }

    return (
      <Pressable
        onPress={() => onToggleExpand?.()}
        accessibilityRole="button"
        accessibilityLabel={`展开${isBurst ? '连拍胶片条' : '邻近胶片条'}`}
        style={({ pressed }) => [
          styles.collapsedPill,
          glass ? styles.collapsedPillGlass : styles.collapsedPillSolid,
          isBurst && !glass && styles.collapsedPillBurstSolid,
          pressed && { opacity: 0.72 },
        ]}
      >
        <Ionicons
          name="film-outline"
          size={12}
          color={isBurst ? AppTheme.accentWarm : AppTheme.textSecondary}
        />
        <Text
          style={[styles.collapsedText, isBurst && styles.captionBurst]}
          numberOfLines={1}
        >
          {collapsedLabel}
        </Text>
      </Pressable>
    );
  }

  const canShowCollapse = Boolean(showCollapseAction && onToggleExpand);
  const canShowRejectRest = Boolean(burstRestCount && burstRestCount > 0 && onRejectRestOfBurst);
  const rejectRestLabel = isVertical
    ? isNasMode
      ? `留此\n余${burstRestCount}·1★`
      : `留此\n余${burstRestCount}删`
    : isNasMode
      ? `留此张 · 其余 ${burstRestCount} 标 1★`
      : `留此张 · 其余 ${burstRestCount} 待删`;
  const rejectRestA11yLabel = isNasMode
    ? `保留当前这张，并将同组其余 ${burstRestCount} 张标为 1★ 淘汰`
    : `保留当前这张，并将同组其余 ${burstRestCount} 张移入待删暂存池`;
  const showHeader = !hideHeader || canShowCollapse || canShowRejectRest;
  const captionText = isVertical
    ? isBurst
      ? `连拍 ${burstIdx}/${burstCount}`
      : `${currentIndex + 1}/${deckAssets.length}`
    : isBurst
      ? `连拍优选 ${burstIdx}/${burstCount}`
      : `邻近胶片 · ${currentIndex + 1}/${deckAssets.length}`;

  const renderThumbs = () =>
    displayList.map(({ asset: peer, label, inDeck }) => {
      const active = peer.id === currentAsset.id;
      const pending = pendingMutations?.[peer.id];
      const effectiveStar =
        peer.source === 'synology'
          ? pending?.starRating ?? ((peer.rating ?? 0) > 0 ? peer.rating : undefined)
          : undefined;
      const starColor =
        effectiveStar === 1
          ? AppTheme.danger
          : effectiveStar === 3
            ? AppTheme.success
            : effectiveStar === 4
              ? AppTheme.accent
              : AppTheme.accentWarm;
      const decision: CullDecision | undefined =
        reviewedIds[peer.id] ?? (skippedIdSet.has(peer.id) ? 'skip' : undefined);
      const decMeta = decision ? DECISION_META[decision] : null;
      const isRejected = effectiveStar === 1 || decision === 'trash';
      const isOutOfDeck = !inDeck && !active;

      return (
        <View
          key={peer.id}
          style={[
            styles.thumbSlot,
            isVertical
              ? styles.thumbSlotVertical
              : isBurst
                ? styles.thumbSlotHorizontalBurst
                : styles.thumbSlotHorizontalNearby,
          ]}
        >
          {active && showFrameIndicator && (
            <View
              pointerEvents="none"
              style={
                isVertical ? styles.frameIndicatorVertical : styles.frameIndicatorHorizontal
              }
            />
          )}
          <Pressable
            onPress={() => onSelectAsset(peer.id, inDeck)}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
            accessibilityLabel={`${isBurst ? '连拍' : '照片'} ${label}${
              typeof effectiveStar === 'number'
                ? `，星标：${effectiveStar}★`
                : decision
                  ? `，状态：${decision}`
                  : ''
            }`}
            style={({ pressed }) => [
              styles.thumbWrap,
              glass && styles.thumbWrapGlass,
              isVertical
                ? isBurst
                  ? styles.thumbBurstVertical
                  : styles.thumbNearbyVertical
                : isBurst
                  ? styles.thumbBurstHorizontal
                  : styles.thumbNearbyHorizontal,
              isRejected && !active && styles.thumbRejected,
              active && styles.thumbActive,
              isOutOfDeck && styles.thumbOutOfDeck,
              pressed && { opacity: 0.72 },
            ]}
          >
            <FilmstripThumbImage peer={peer} />
            {isRejected && (
              <View pointerEvents="none" style={styles.rejectedOverlay}>
                <View style={styles.rejectedScrimDark} />
                <View style={styles.rejectedScrimTint} />
                <View style={styles.rejectedSlash} />
                <View style={styles.rejectedBottomStrip} />
              </View>
            )}
            {peer.mediaType === 'video' && (
              <View style={styles.videoCorner}>
                <Ionicons name="videocam" size={9} color="#fff" />
              </View>
            )}
            {typeof effectiveStar === 'number' && effectiveStar > 0 ? (
              <View
                style={[
                  styles.starPillDot,
                  { backgroundColor: effectiveStar === 1 ? '#EF4444' : starColor },
                ]}
              >
                <Text
                  style={[
                    styles.starPillText,
                    effectiveStar === 1 && styles.starPillTextLight,
                  ]}
                >
                  {effectiveStar}★
                </Text>
              </View>
            ) : (
              decMeta && (
                <View
                  style={[
                    styles.decisionDot,
                    { backgroundColor: isRejected ? '#EF4444' : decMeta.color },
                    isRejected && styles.decisionDotRejected,
                  ]}
                >
                  <Ionicons
                    name={decMeta.icon}
                    size={isRejected ? 9 : 8}
                    color={isRejected ? '#FFFFFF' : '#090D14'}
                  />
                </View>
              )
            )}
            <View style={styles.idxBadge}>
              <Text style={styles.idxText}>{label}</Text>
            </View>
          </Pressable>
        </View>
      );
    });

  if (isVertical) {
    return (
      <View style={[styles.wrapperVertical, glass && styles.wrapperGlassVertical]}>
        {showHeader && (
          <View style={styles.headerColumn}>
            {!hideHeader && (
              <>
                <Text
                  style={[
                    styles.caption,
                    styles.captionVertical,
                    glass && styles.captionGlass,
                    isBurst && styles.captionBurst,
                  ]}
                  numberOfLines={1}
                >
                  {captionText}
                </Text>
                <View style={styles.progressTrack}>
                  <View
                    style={[
                      styles.progressFill,
                      { width: `${progressRatio * 100}%` },
                    ]}
                  />
                </View>
              </>
            )}
            {canShowRejectRest && (
              <Pressable
                onPress={onRejectRestOfBurst}
                hitSlop={4}
                accessibilityRole="button"
                accessibilityLabel={rejectRestA11yLabel}
                style={({ pressed }) => [
                  styles.rejectRestPillVertical,
                  pressed && { opacity: 0.72 },
                ]}
              >
                <Text style={styles.rejectRestPillTextVertical} numberOfLines={2}>
                  {rejectRestLabel}
                </Text>
              </Pressable>
            )}
            {canShowCollapse && (
              <Pressable
                onPress={onToggleExpand}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel="收起胶片表"
                style={({ pressed }) => [
                  styles.collapseBtnVertical,
                  glass && styles.collapseBtnGlass,
                  pressed && { opacity: 0.7 },
                ]}
              >
                <Text
                  style={[styles.collapseBtnTextVertical, glass && styles.collapseBtnTextGlass]}
                  numberOfLines={1}
                >
                  ‹ {resolvedCollapseLabel}
                </Text>
              </Pressable>
            )}
          </View>
        )}
        <ScrollView
          ref={scrollViewRef}
          onLayout={handleScrollLayout}
          showsVerticalScrollIndicator={false}
          style={[styles.scrollVertical, maxHeight != null ? { maxHeight } : undefined]}
          contentContainerStyle={styles.column}
        >
          {renderThumbs()}
        </ScrollView>
      </View>
    );
  }

  return (
    <View style={[styles.wrapper, glass && styles.wrapperGlass]}>
      {showHeader && (
        <View style={styles.headerRow}>
          {!hideHeader ? (
            <Text
              style={[
                styles.caption,
                glass && styles.captionGlass,
                isBurst && styles.captionBurst,
              ]}
            >
              {captionText}
            </Text>
          ) : (
            <View />
          )}
          <View style={styles.headerRowActions}>
            {canShowRejectRest && (
              <Pressable
                onPress={onRejectRestOfBurst}
                hitSlop={4}
                accessibilityRole="button"
                accessibilityLabel={rejectRestA11yLabel}
                style={({ pressed }) => [
                  styles.rejectRestPill,
                  pressed && { opacity: 0.72 },
                ]}
              >
                <Text style={styles.rejectRestPillText} numberOfLines={1}>
                  {rejectRestLabel}
                </Text>
              </Pressable>
            )}
            {canShowCollapse && (
              <Pressable
                onPress={onToggleExpand}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel="收起胶片条"
                style={({ pressed }) => [
                  styles.collapseBtn,
                  glass && styles.collapseBtnGlass,
                  pressed && { opacity: 0.7 },
                ]}
              >
                <Text style={[styles.collapseBtnText, glass && styles.collapseBtnTextGlass]}>
                  {resolvedCollapseLabel}
                </Text>
              </Pressable>
            )}
          </View>
        </View>
      )}
      <ScrollView
        ref={scrollViewRef}
        onLayout={handleScrollLayout}
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.row}
      >
        {renderThumbs()}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    paddingHorizontal: 10,
    paddingTop: 4,
    paddingBottom: 2,
  },
  wrapperVertical: {
    width: 62,
    alignItems: 'center',
    paddingHorizontal: 4,
    paddingTop: 6,
    paddingBottom: 4,
  },
  wrapperGlass: {
    backgroundColor: 'transparent',
    paddingHorizontal: 6,
    paddingVertical: 4,
  },
  wrapperGlassVertical: {
    backgroundColor: 'transparent',
    paddingHorizontal: 4,
    paddingTop: 6,
    paddingBottom: 4,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    marginBottom: 4,
    paddingHorizontal: 4,
  },
  headerRowActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  rejectRestPill: {
    paddingHorizontal: 8,
    paddingVertical: 2.5,
    borderRadius: 9,
    backgroundColor: 'rgba(255, 179, 71, 0.2)',
    borderWidth: 1,
    borderColor: 'rgba(255, 179, 71, 0.72)',
  },
  rejectRestPillText: {
    color: '#FFE0A3',
    fontSize: 9.5,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  rejectRestPillVertical: {
    paddingHorizontal: 4,
    paddingVertical: 2.5,
    borderRadius: 7,
    backgroundColor: 'rgba(255, 179, 71, 0.2)',
    borderWidth: 1,
    borderColor: 'rgba(255, 179, 71, 0.72)',
    maxWidth: 56,
  },
  rejectRestPillTextVertical: {
    color: '#FFE0A3',
    fontSize: 8.5,
    fontWeight: '800',
    textAlign: 'center',
    lineHeight: 10.5,
    fontVariant: ['tabular-nums'],
  },
  headerColumn: {
    width: '100%',
    alignItems: 'center',
    gap: 4,
    marginBottom: 5,
  },
  caption: {
    color: AppTheme.textSecondary,
    fontSize: 10,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  captionGlass: {
    color: 'rgba(245, 245, 247, 0.92)',
  },
  captionVertical: {
    fontSize: 9.5,
    letterSpacing: -0.2,
    textAlign: 'center',
  },
  captionBurst: {
    color: AppTheme.accentWarm,
  },
  progressTrack: {
    width: 44,
    height: 2,
    borderRadius: 1,
    backgroundColor: 'rgba(255,255,255,0.14)',
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    borderRadius: 1,
    backgroundColor: AppTheme.accentWarm,
  },
  collapsedPill: {
    height: 28,
    borderRadius: 14,
    paddingHorizontal: 11,
    flexDirection: 'row',
    gap: 5,
    alignItems: 'center',
    justifyContent: 'center',
    alignSelf: 'center',
  },
  collapsedPillVertical: {
    minWidth: 42,
    borderRadius: 16,
    paddingHorizontal: 6,
    paddingVertical: 8,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 3,
  },
  collapsedPillSolid: {
    backgroundColor: 'rgba(14,17,24,0.82)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.16)',
  },
  collapsedPillBurstSolid: {
    backgroundColor: 'rgba(255,179,71,0.16)',
    borderColor: 'rgba(255,179,71,0.58)',
  },
  collapsedPillGlass: {
    backgroundColor: 'transparent',
    borderWidth: 0,
  },
  collapsedText: {
    color: AppTheme.textPrimary,
    fontSize: 11,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  collapsedTextVertical: {
    color: AppTheme.textPrimary,
    fontSize: 9.5,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  collapsedChevronVertical: {
    color: AppTheme.textSecondary,
    fontSize: 10,
    fontWeight: '700',
    lineHeight: 11,
  },
  collapseBtn: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 9,
    backgroundColor: 'rgba(255,255,255,0.08)',
  },
  collapseBtnVertical: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 8,
    backgroundColor: 'rgba(255,255,255,0.08)',
  },
  collapseBtnGlass: {
    backgroundColor: 'rgba(255,255,255,0.16)',
  },
  collapseBtnText: {
    color: AppTheme.textSecondary,
    fontSize: 9,
    fontWeight: '700',
  },
  collapseBtnTextVertical: {
    color: AppTheme.textSecondary,
    fontSize: 9,
    fontWeight: '700',
  },
  collapseBtnTextGlass: {
    color: 'rgba(245, 245, 247, 0.9)',
  },
  scrollVertical: {
    width: '100%',
  },
  row: {
    paddingHorizontal: HORIZONTAL_PADDING_X,
    gap: ITEM_GAP,
    alignItems: 'center',
  },
  column: {
    paddingTop: VERTICAL_PADDING_TOP,
    paddingBottom: VERTICAL_PADDING_BOTTOM,
    gap: ITEM_GAP,
    alignItems: 'center',
  },
  thumbSlot: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  thumbSlotVertical: {
    width: VERTICAL_SLOT_WIDTH,
    height: VERTICAL_SLOT_HEIGHT,
  },
  thumbSlotHorizontalBurst: {
    width: HORIZONTAL_BURST_SLOT_WIDTH,
    height: HORIZONTAL_SLOT_HEIGHT,
    paddingBottom: 4,
  },
  thumbSlotHorizontalNearby: {
    width: HORIZONTAL_NEARBY_SLOT_WIDTH,
    height: HORIZONTAL_SLOT_HEIGHT,
    paddingBottom: 4,
  },
  frameIndicatorVertical: {
    position: 'absolute',
    left: 0,
    width: 3,
    height: 24,
    borderRadius: 2,
    backgroundColor: AppTheme.accentWarm,
    shadowColor: AppTheme.accentWarm,
    shadowOpacity: 0.7,
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 0 },
  },
  frameIndicatorHorizontal: {
    position: 'absolute',
    bottom: 0,
    width: 18,
    height: 2,
    borderRadius: 1,
    backgroundColor: AppTheme.accentWarm,
    shadowColor: AppTheme.accentWarm,
    shadowOpacity: 0.7,
    shadowRadius: 3,
    shadowOffset: { width: 0, height: 0 },
  },
  thumbWrap: {
    borderRadius: 8,
    overflow: 'hidden',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.16)',
    backgroundColor: '#111318',
  },
  thumbWrapGlass: {
    backgroundColor: 'transparent',
    borderColor: 'rgba(255,255,255,0.2)',
  },
  thumbBurstVertical: {
    width: 46,
    height: 46,
  },
  thumbNearbyVertical: {
    width: 44,
    height: 44,
  },
  thumbBurstHorizontal: {
    width: 44,
    height: 44,
  },
  thumbNearbyHorizontal: {
    width: 38,
    height: 38,
  },
  thumbActive: {
    borderColor: AppTheme.accentWarm,
    borderWidth: 2,
    transform: [{ scale: 1.04 }],
    shadowColor: AppTheme.accentWarm,
    shadowOpacity: 0.45,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 0 },
  },
  thumbRejected: {
    borderColor: '#EF4444',
    borderWidth: 2,
  },
  rejectedOverlay: {
    ...StyleSheet.absoluteFill,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  rejectedScrimDark: {
    ...StyleSheet.absoluteFill,
    backgroundColor: 'rgba(10,12,18,0.48)',
  },
  rejectedScrimTint: {
    ...StyleSheet.absoluteFill,
    backgroundColor: 'rgba(220,38,38,0.16)',
  },
  rejectedSlash: {
    position: 'absolute',
    width: '150%',
    height: 1.5,
    backgroundColor: 'rgba(239,68,68,0.78)',
    transform: [{ rotate: '-45deg' }],
  },
  rejectedBottomStrip: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: 2.5,
    backgroundColor: '#EF4444',
  },
  thumbOutOfDeck: {
    opacity: 0.56,
    borderStyle: 'dashed',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.34)',
  },
  thumb: {
    width: '100%',
    height: '100%',
  },
  thumbPlaceholder: {
    width: '100%',
    height: '100%',
    backgroundColor: '#181C26',
    alignItems: 'center',
    justifyContent: 'center',
  },
  videoCorner: {
    position: 'absolute',
    bottom: 2,
    left: 2,
    backgroundColor: 'rgba(0,0,0,0.72)',
    borderRadius: 3,
    padding: 1.5,
  },
  decisionDot: {
    position: 'absolute',
    top: 2,
    right: 2,
    width: 13,
    height: 13,
    borderRadius: 7,
    alignItems: 'center',
    justifyContent: 'center',
  },
  decisionDotRejected: {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: '#FFFFFF',
  },
  starPillDot: {
    position: 'absolute',
    top: 2,
    right: 2,
    borderRadius: 5,
    paddingHorizontal: 3,
    paddingVertical: 0.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  starPillText: {
    color: '#090D14',
    fontSize: 8,
    fontWeight: '900',
    fontVariant: ['tabular-nums'],
  },
  starPillTextLight: {
    color: '#FFFFFF',
  },
  idxBadge: {
    position: 'absolute',
    bottom: 1.5,
    right: 2,
    backgroundColor: 'rgba(0,0,0,0.72)',
    borderRadius: 3,
    paddingHorizontal: 3,
  },
  idxText: {
    color: AppTheme.textPrimary,
    fontSize: 9,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
});
