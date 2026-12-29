import { Image } from 'expo-image';
import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { AppTheme } from '@/constants/theme';
import type { CullAsset } from '@/lib/photo-cull/types';

interface Props {
  currentAsset: CullAsset;
  allAssets: CullAsset[];
  onSelectAsset: (assetId: string) => void;
}

export function BurstFilmstrip({ currentAsset, allAssets, onSelectAsset }: Props) {
  if (!currentAsset.burstGroupId) return null;
  const peers = allAssets.filter((a) => a.burstGroupId === currentAsset.burstGroupId);
  if (peers.length < 2) return null;

  return (
    <View style={styles.wrapper}>
      <Text style={styles.caption}>
        连拍对比 {currentAsset.burstIndex ?? 1}/{peers.length}
      </Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.row}>
        {peers.map((peer, idx) => {
          const active = peer.id === currentAsset.id;
          return (
            <Pressable
              key={peer.id}
              onPress={() => onSelectAsset(peer.id)}
              style={[styles.thumbWrap, active && styles.thumbActive]}
            >
              <Image source={{ uri: peer.uri }} style={styles.thumb} contentFit="cover" />
              <View style={styles.idxBadge}>
                <Text style={styles.idxText}>{idx + 1}</Text>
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
    paddingTop: 6,
    paddingBottom: 2,
  },
  caption: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontWeight: '600',
    marginBottom: 4,
  },
  row: {
    gap: 8,
  },
  thumbWrap: {
    width: 44,
    height: 44,
    borderRadius: 8,
    overflow: 'hidden',
    borderWidth: 1.5,
    borderColor: 'transparent',
  },
  thumbActive: {
    borderColor: AppTheme.accent,
  },
  thumb: {
    width: '100%',
    height: '100%',
  },
  idxBadge: {
    position: 'absolute',
    bottom: 2,
    right: 2,
    backgroundColor: AppTheme.overlayScrim,
    borderRadius: 4,
    paddingHorizontal: 4,
  },
  idxText: {
    color: AppTheme.textPrimary,
    fontSize: 10,
    fontWeight: '700',
  },
});
