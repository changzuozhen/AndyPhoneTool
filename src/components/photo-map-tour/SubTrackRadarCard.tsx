/**
 * 并发时段右上角「支线雷达小窗」（<= 168×96pt）：
 * - 展示支线色点、轨名、地名、实时抓拍缩略图与距主线直线距离；
 * - 单击一键 flyTo 互换主/副机位；
 * - 长按或点菜单按钮支持「回到分叉时刻重走该支线」与「在轨迹模式同览全部并发线」。
 */
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import React, { useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';

import { LiquidGlassSurface } from '@/components/ui';
import { computeMinTouchHitSlop, DesignTokens } from '@/constants/designTokens';
import type { SubTrackRadarInfo } from '@/lib/photo-map-tour/types';

export interface SubTrackRadarCardProps {
  topOffset: number;
  rightOffset?: number;
  radars: readonly SubTrackRadarInfo[];
  onSwapPrimaryLane: (laneId: string) => void;
  onReplayFromFork: (radar: SubTrackRadarInfo) => void;
  onViewAllConcurrentTracks: () => void;
}

const MENU_HIT_SLOP = computeMinTouchHitSlop(26, 26);

export function SubTrackRadarCard({
  topOffset,
  rightOffset = 12,
  radars,
  onSwapPrimaryLane,
  onReplayFromFork,
  onViewAllConcurrentTracks,
}: SubTrackRadarCardProps): React.JSX.Element | null {
  const [menuOpen, setMenuOpen] = useState(false);
  const [thumbFailed, setThumbFailed] = useState<Record<string, true>>({});

  if (radars.length === 0) return null;
  const primaryRadar = radars[0];
  const initialChar = (primaryRadar.placeLabel.trim().charAt(0) || primaryRadar.laneId).toUpperCase();
  const canShowImg = Boolean(primaryRadar.latestThumbUri) && !thumbFailed[primaryRadar.latestAssetId];

  const triggerHaptic = () => {
    if (Platform.OS !== 'web') void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  };

  return (
    <View
      pointerEvents="box-none"
      style={[styles.anchorWrap, { top: topOffset, right: rightOffset }]}
    >
      {/* LiquidGlassSurface 始终以有效 opacity=1 初始挂载 */}
      <LiquidGlassSurface overlapsPhoto borderRadius={DesignTokens.radius.xl} style={styles.card}>
        <Pressable
          onPress={() => {
            triggerHaptic();
            setMenuOpen(false);
            onSwapPrimaryLane(primaryRadar.laneId);
          }}
          onLongPress={() => {
            triggerHaptic();
            setMenuOpen((v) => !v);
          }}
          accessibilityRole="button"
          accessibilityLabel={`${primaryRadar.label} 位于 ${primaryRadar.placeLabel}，距主线 ${primaryRadar.distanceToPrimaryKm} 公里，单击飞跃切换主副机位，长按展开更多并发操作`}
          style={({ pressed }) => [styles.mainBody, pressed && styles.pressed]}
        >
          <View style={styles.thumbFrame}>
            {canShowImg ? (
              <Image
                source={{ uri: primaryRadar.latestThumbUri }}
                style={styles.thumbImg}
                contentFit="cover"
                onError={() =>
                  setThumbFailed((prev) => ({ ...prev, [primaryRadar.latestAssetId]: true }))
                }
              />
            ) : (
              <View style={[styles.thumbFallback, { borderColor: primaryRadar.colorToken }]}>
                <Text style={[styles.thumbChar, { color: primaryRadar.colorToken }]}>
                  {initialChar}
                </Text>
              </View>
            )}
          </View>

          <View style={styles.metaCol}>
            <View style={styles.titleRow}>
              <View
                pointerEvents="none"
                style={[styles.laneDot, { backgroundColor: primaryRadar.colorToken }]}
              />
              <Text numberOfLines={1} style={styles.laneTitle}>
                {primaryRadar.label}
                {radars.length > 1 ? ` +${radars.length - 1}` : ''}
              </Text>
              <Pressable
                onPress={() => {
                  triggerHaptic();
                  setMenuOpen((v) => !v);
                }}
                hitSlop={MENU_HIT_SLOP}
                accessibilityRole="button"
                accessibilityLabel="展开支线操作菜单"
                style={({ pressed }) => [styles.moreBtn, pressed && styles.pressed]}
              >
                <Ionicons name="ellipsis-horizontal" size={13} color={DesignTokens.text.secondary} />
              </Pressable>
            </View>

            <Text numberOfLines={1} style={styles.placeText}>
              {primaryRadar.placeLabel}
            </Text>

            <View style={styles.distRow}>
              <Text style={styles.distText}>
                距主线 {primaryRadar.distanceToPrimaryKm.toFixed(1)} km
              </Text>
              <Ionicons name="swap-horizontal" size={11} color={DesignTokens.text.accent} />
            </View>
          </View>
        </Pressable>
      </LiquidGlassSurface>

      {menuOpen && (
        <LiquidGlassSurface overlapsPhoto borderRadius={DesignTokens.radius.lg} style={styles.menuSheet}>
          <Pressable
            onPress={() => {
              triggerHaptic();
              setMenuOpen(false);
              onReplayFromFork(primaryRadar);
            }}
            accessibilityRole="button"
            style={({ pressed }) => [styles.menuItem, pressed && styles.menuItemPressed]}
          >
            <Ionicons name="git-branch-outline" size={14} color={DesignTokens.text.warm} />
            <Text style={styles.menuItemText}>回到分叉时刻重走该支线</Text>
          </Pressable>
          <Pressable
            onPress={() => {
              triggerHaptic();
              setMenuOpen(false);
              onViewAllConcurrentTracks();
            }}
            accessibilityRole="button"
            style={({ pressed }) => [styles.menuItem, pressed && styles.menuItemPressed]}
          >
            <Ionicons name="analytics-outline" size={14} color={DesignTokens.text.accent} />
            <Text style={styles.menuItemText}>在轨迹模式同览全部并发线</Text>
          </Pressable>
        </LiquidGlassSurface>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  anchorWrap: {
    position: 'absolute',
    zIndex: 38,
    alignItems: 'flex-end',
    gap: 6,
  },
  card: {
    width: 168,
    maxHeight: 96,
    padding: 7,
  },
  mainBody: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  thumbFrame: {
    width: 46,
    height: 52,
    borderRadius: DesignTokens.radius.md,
    overflow: 'hidden',
    backgroundColor: DesignTokens.surface.recessed,
  },
  thumbImg: {
    width: '100%',
    height: '100%',
  },
  thumbFallback: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderRadius: DesignTokens.radius.md,
  },
  thumbChar: {
    fontSize: 15,
    fontWeight: '800',
  },
  metaCol: {
    flex: 1,
    gap: 2,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  laneDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  laneTitle: {
    flex: 1,
    color: DesignTokens.text.primary,
    fontSize: 11,
    fontWeight: '800',
  },
  moreBtn: {
    width: 22,
    height: 20,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: DesignTokens.radius.xs,
  },
  placeText: {
    color: DesignTokens.text.secondary,
    fontSize: 11,
    fontWeight: '600',
  },
  distRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 1,
  },
  distText: {
    color: DesignTokens.text.accent,
    fontSize: 10,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  menuSheet: {
    width: 204,
    padding: 4,
    gap: 2,
  },
  menuItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    minHeight: 38,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: DesignTokens.radius.md,
  },
  menuItemPressed: {
    backgroundColor: 'rgba(255, 255, 255, 0.1)',
  },
  menuItemText: {
    color: DesignTokens.text.primary,
    fontSize: 12,
    fontWeight: '600',
  },
  pressed: {
    opacity: DesignTokens.interactive.pressedOpacity,
    transform: [{ scale: DesignTokens.interactive.pressedScale }],
  },
});
