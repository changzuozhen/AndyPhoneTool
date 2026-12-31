/**
 * 连拍 / 邻近时间线胶片条：
 * - 处于 3s 连拍簇时优先展示「连拍优选」同簇缩略图，并在每张角标展示当前已审决策状态（待删/保留/精选/跳过）。
 * - 非连拍场景自动回退为当前切片的邻近胶片条，方便快速回溯/切换预览。
 * - 若点击的连拍同簇照片已不在当前 deck 队列（如已被审过过滤），回传 `inDeck=false` 由上层打开预览弹窗而非静默无响应。
 */
import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import React, { useMemo } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { AppTheme } from '@/constants/theme';
import { computeNearbyAssets } from '@/lib/photo-cull/cullEngine';
import type { CullAsset, CullDecision, PendingMutation } from '@/lib/photo-cull/types';
import { resolveImageViewCachePolicy } from '@/lib/storage/storagePolicy';

interface Props {
  currentAsset: CullAsset;
  allAssets: CullAsset[];
  deckAssets: CullAsset[];
  currentIndex: number;
  reviewedIds: Record<string, CullDecision>;
  pendingMutations?: Record<string, PendingMutation>;
  sessionSkippedIds?: string[];
  showNearbyFallback?: boolean;
  onSelectAsset: (assetId: string, inDeck: boolean) => void;
}

const DECISION_META: Record<
  CullDecision,
  { color: string; icon: React.ComponentProps<typeof Ionicons>['name'] }
> = {
  trash: { color: AppTheme.danger, icon: 'close' },
  keep: { color: AppTheme.success, icon: 'checkmark' },
  favorite: { color: AppTheme.accentWarm, icon: 'star' },
  skip: { color: AppTheme.accent, icon: 'arrow-down' },
};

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
}: Props) {
  const deckIdSet = useMemo(() => new Set(deckAssets.map((a) => a.id)), [deckAssets]);
  const skippedIdSet = useMemo(() => new Set(sessionSkippedIds), [sessionSkippedIds]);

  const burstPeers = useMemo(() => {
    if (!currentAsset.burstGroupId) return [];
    return allAssets.filter((a) => a.burstGroupId === currentAsset.burstGroupId);
  }, [allAssets, currentAsset.burstGroupId]);

  const isBurst = burstPeers.length >= 2;
  const nearbyItems = useMemo(() => {
    if (isBurst || !showNearbyFallback) return [];
    return computeNearbyAssets(deckAssets, currentIndex, 5);
  }, [currentIndex, deckAssets, isBurst, showNearbyFallback]);

  const displayList = isBurst
    ? burstPeers.map((asset, i) => ({ asset, label: `${i + 1}`, inDeck: deckIdSet.has(asset.id) }))
    : nearbyItems.map(({ asset, index }) => ({ asset, label: `${index + 1}`, inDeck: true }));

  if (displayList.length < 2) return null;

  return (
    <View style={styles.wrapper}>
      <View style={styles.headerRow}>
        <Text style={[styles.caption, isBurst && styles.captionBurst]}>
          {isBurst
            ? `连拍优选 ${currentAsset.burstIndex ?? 1}/${burstPeers.length}`
            : `邻近胶片 · ${currentIndex + 1}/${deckAssets.length}`}
        </Text>
      </View>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.row}
      >
        {displayList.map(({ asset: peer, label, inDeck }) => {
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
          return (
            <Pressable
              key={peer.id}
              onPress={() => onSelectAsset(peer.id, inDeck)}
              accessibilityRole="button"
              accessibilityLabel={`${isBurst ? '连拍' : '照片'} ${label}${
                typeof effectiveStar === 'number'
                  ? `，星标：${effectiveStar}★`
                  : decision
                    ? `，状态：${decision}`
                    : ''
              }`}
              style={({ pressed }) => [
                styles.thumbWrap,
                isBurst ? styles.thumbBurst : styles.thumbNearby,
                active && styles.thumbActive,
                !inDeck && !active && styles.thumbOutOfDeck,
                pressed && { opacity: 0.72 },
              ]}
            >
              <Image
                source={{ uri: peer.thumbUri || peer.uri }}
                style={styles.thumb}
                contentFit="cover"
                cachePolicy={resolveImageViewCachePolicy(peer.thumbUri || peer.uri)}
              />
              {peer.mediaType === 'video' && (
                <View style={styles.videoCorner}>
                  <Ionicons name="videocam" size={9} color="#fff" />
                </View>
              )}
              {typeof effectiveStar === 'number' && effectiveStar > 0 ? (
                <View style={[styles.starPillDot, { backgroundColor: starColor }]}>
                  <Text style={styles.starPillText}>{effectiveStar}★</Text>
                </View>
              ) : (
                decMeta && (
                  <View style={[styles.decisionDot, { backgroundColor: decMeta.color }]}>
                    <Ionicons name={decMeta.icon} size={8} color="#090D14" />
                  </View>
                )
              )}
              <View style={styles.idxBadge}>
                <Text style={styles.idxText}>{label}</Text>
              </View>
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    paddingHorizontal: 14,
    paddingTop: 4,
    paddingBottom: 2,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 4,
  },
  caption: {
    color: AppTheme.textSecondary,
    fontSize: 10,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  captionBurst: {
    color: AppTheme.accentWarm,
  },
  row: {
    gap: 6,
  },
  thumbWrap: {
    borderRadius: 7,
    overflow: 'hidden',
    borderWidth: 1.5,
    borderColor: 'rgba(255,255,255,0.1)',
    backgroundColor: '#111318',
  },
  thumbBurst: {
    width: 44,
    height: 44,
  },
  thumbNearby: {
    width: 36,
    height: 36,
  },
  thumbActive: {
    borderColor: AppTheme.accentWarm,
    borderWidth: 2,
  },
  thumbOutOfDeck: {
    opacity: 0.62,
  },
  thumb: {
    width: '100%',
    height: '100%',
  },
  videoCorner: {
    position: 'absolute',
    top: 2,
    left: 2,
    backgroundColor: 'rgba(0,0,0,0.68)',
    borderRadius: 3,
    padding: 1,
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
  idxBadge: {
    position: 'absolute',
    bottom: 1,
    right: 2,
    backgroundColor: 'rgba(0,0,0,0.7)',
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
