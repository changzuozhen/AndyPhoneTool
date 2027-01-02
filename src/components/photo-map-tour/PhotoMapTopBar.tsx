/**
 * 航图沙盘顶栏双玻璃胶囊 HUD（左上数据源/快筛/推算开关/扫描进度环 + 右上 2D-3D/底图/时差校准/设置）。
 * 严守 LiquidGlassSurface 初始 opacity > 0.02 挂载规范与 Affordance 热区/圆角铁律。
 */
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import React from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import { LiquidGlassSurface } from '@/components/ui';
import { computeMinTouchHitSlop, DesignTokens } from '@/constants/designTokens';
import type { GeoTourPrefs, PhotoMapSourceKind } from '@/lib/photo-map-tour/types';

import { formatScopeSummaryLabel, type TourNasScopeConfig } from './tourViewHelpers';
import type { TourScanState } from './useTourSourceAndBridge';

export interface PhotoMapTopBarProps {
  topInset: number;
  isDesktopWorkbench: boolean;
  source: PhotoMapSourceKind;
  nasScope: TourNasScopeConfig;
  prefs: GeoTourPrefs;
  scanState: TourScanState;
  interpolatedCount: number;
  hasTimezoneAlert: boolean;
  leftDrawerOpen: boolean;
  rightDockOpen: boolean;
  onBack: () => void;
  onOpenScopeSheet: () => void;
  onToggleThreeStar: () => void;
  onToggleInterpolatedVisible: () => void;
  onToggle3D: () => void;
  onToggleMapStyle: () => void;
  onOpenTimezoneModal: () => void;
  onToggleLeftDrawer: () => void;
  onToggleRightDock: () => void;
  onOpenKeymap: () => void;
  onEnterZenMode: () => void;
}

const HIT_SLOP_32 = computeMinTouchHitSlop(32, 32);

function tapHaptic(): void {
  if (Platform.OS !== 'web') {
    void Haptics.selectionAsync();
  }
}

export function PhotoMapTopBar({
  topInset,
  isDesktopWorkbench,
  source,
  nasScope,
  prefs,
  scanState,
  interpolatedCount,
  hasTimezoneAlert,
  leftDrawerOpen,
  rightDockOpen,
  onBack,
  onOpenScopeSheet,
  onToggleThreeStar,
  onToggleInterpolatedVisible,
  onToggle3D,
  onToggleMapStyle,
  onOpenTimezoneModal,
  onToggleLeftDrawer,
  onToggleRightDock,
  onOpenKeymap,
  onEnterZenMode,
}: PhotoMapTopBarProps): React.JSX.Element {
  const scopeLabel = formatScopeSummaryLabel(source, nasScope);
  const scanPct =
    scanState.totalDiscovered > 0
      ? Math.min(100, Math.round((scanState.resolvedMetaCount / scanState.totalDiscovered) * 100))
      : 100;

  return (
    <View
      pointerEvents="box-none"
      style={[styles.rowWrap, { top: Math.max(10, topInset + 6) }]}
    >
      {/* 左上玻璃胶囊：返回 + 范围选择 + 全部/3★+ + 推算点显隐 + 渐进扫描进度 */}
      <LiquidGlassSurface overlapsPhoto borderRadius={DesignTokens.radius.pill} style={styles.capsule}>
        <Pressable
          onPress={() => { tapHaptic(); onBack(); }}
          hitSlop={HIT_SLOP_32}
          accessibilityRole="button"
          accessibilityLabel="返回上一页"
          style={({ pressed }) => [styles.iconBtn, pressed && styles.pressed]}
        >
          <Ionicons name="chevron-back" size={18} color={DesignTokens.text.primary} />
        </Pressable>

        {isDesktopWorkbench && (
          <Pressable
            onPress={() => { tapHaptic(); onToggleLeftDrawer(); }}
            hitSlop={HIT_SLOP_32}
            accessibilityRole="button"
            accessibilityLabel="切换左侧远行篇章栏 (H)"
            style={({ pressed }) => [
              styles.pillBtn,
              leftDrawerOpen && styles.pillBtnActive,
              pressed && styles.pressed,
            ]}
          >
            <Ionicons
              name="list-outline"
              size={14}
              color={leftDrawerOpen ? DesignTokens.text.accent : DesignTokens.text.secondary}
            />
          </Pressable>
        )}

        <Pressable
          onPress={() => { tapHaptic(); onOpenScopeSheet(); }}
          hitSlop={HIT_SLOP_32}
          accessibilityRole="button"
          accessibilityLabel={`切换数据源与范围，当前：${scopeLabel}`}
          style={({ pressed }) => [styles.scopeBtn, pressed && styles.pressed]}
        >
          <Ionicons
            name={source === 'synology' ? 'server-outline' : source === 'local' ? 'phone-portrait-outline' : 'sparkles-outline'}
            size={13}
            color={DesignTokens.text.accent}
          />
          <Text numberOfLines={1} style={styles.scopeText}>
            {scopeLabel}
          </Text>
          <Ionicons name="chevron-down" size={12} color={DesignTokens.text.secondary} />
        </Pressable>

        <Pressable
          onPress={() => { tapHaptic(); onToggleThreeStar(); }}
          hitSlop={HIT_SLOP_32}
          accessibilityRole="button"
          accessibilityState={{ selected: prefs.onlyThreeStarPlus }}
          accessibilityLabel="切换仅看三星及以上精选照片"
          style={({ pressed }) => [
            styles.pillBtn,
            prefs.onlyThreeStarPlus && styles.pillBtnWarm,
            pressed && styles.pressed,
          ]}
        >
          <Text
            style={[
              styles.pillLabel,
              prefs.onlyThreeStarPlus && { color: DesignTokens.text.warm },
            ]}
          >
            {prefs.onlyThreeStarPlus ? '★ 3★+ 精选' : '全部照片'}
          </Text>
        </Pressable>

        <Pressable
          onPress={() => { tapHaptic(); onToggleInterpolatedVisible(); }}
          hitSlop={HIT_SLOP_32}
          accessibilityRole="button"
          accessibilityState={{ selected: prefs.showInterpolatedMarkers }}
          accessibilityLabel="显隐手机轨迹推算照片点"
          style={({ pressed }) => [
            styles.pillBtn,
            prefs.showInterpolatedMarkers && styles.pillBtnActive,
            pressed && styles.pressed,
          ]}
        >
          <Text
            style={[
              styles.pillLabel,
              prefs.showInterpolatedMarkers && { color: DesignTokens.text.accent },
            ]}
          >
            ⏱ 推算{interpolatedCount > 0 ? ` ${interpolatedCount}` : ''}
          </Text>
        </Pressable>

        {scanState.loading && (
          <View pointerEvents="none" style={styles.scanBadge}>
            <ActivityIndicator size="small" color={DesignTokens.text.accent} />
            <Text style={styles.scanText}>{scanPct}%</Text>
          </View>
        )}
      </LiquidGlassSurface>

      {/* 右上控制胶囊：2D/3D + 底图切换 + 机身时差 + 存储/设置 (+ Mac 检视舱/快捷键/Zen) */}
      <LiquidGlassSurface overlapsPhoto borderRadius={DesignTokens.radius.pill} style={styles.capsule}>
        <Pressable
          onPress={() => { tapHaptic(); onToggle3D(); }}
          hitSlop={HIT_SLOP_32}
          accessibilityRole="button"
          accessibilityState={{ selected: prefs.is3DEnabled }}
          accessibilityLabel="切换 2D 垂直与 3D 地形倾角"
          style={({ pressed }) => [
            styles.pillBtn,
            prefs.is3DEnabled && styles.pillBtnActive,
            pressed && styles.pressed,
          ]}
        >
          <Text style={[styles.pillLabel, prefs.is3DEnabled && { color: DesignTokens.text.accent }]}>
            {prefs.is3DEnabled ? '3D' : '2D'}
          </Text>
        </Pressable>

        <Pressable
          onPress={() => { tapHaptic(); onToggleMapStyle(); }}
          hitSlop={HIT_SLOP_32}
          accessibilityRole="button"
          accessibilityLabel="切换暗色航图与卫星地形底图"
          style={({ pressed }) => [
            styles.iconBtn,
            prefs.mapStyleMode === 'hybrid' && styles.pillBtnActive,
            pressed && styles.pressed,
          ]}
        >
          <Ionicons
            name={prefs.mapStyleMode === 'hybrid' ? 'earth' : 'map-outline'}
            size={16}
            color={prefs.mapStyleMode === 'hybrid' ? DesignTokens.text.accent : DesignTokens.text.primary}
          />
        </Pressable>

        <Pressable
          onPress={() => { tapHaptic(); onOpenTimezoneModal(); }}
          hitSlop={HIT_SLOP_32}
          accessibilityRole="button"
          accessibilityLabel="打开相机机身虚拟时差校准"
          style={({ pressed }) => [styles.iconBtn, pressed && styles.pressed]}
        >
          <Ionicons
            name="time-outline"
            size={16}
            color={hasTimezoneAlert ? DesignTokens.text.warm : DesignTokens.text.primary}
          />
          {hasTimezoneAlert && <View pointerEvents="none" style={styles.alertDot} />}
        </Pressable>

        {isDesktopWorkbench && (
          <>
            <Pressable
              onPress={() => { tapHaptic(); onToggleRightDock(); }}
              hitSlop={HIT_SLOP_32}
              accessibilityRole="button"
              accessibilityLabel="切换右侧光影检视与并发监看舱 (F)"
              style={({ pressed }) => [
                styles.iconBtn,
                rightDockOpen && styles.pillBtnActive,
                pressed && styles.pressed,
              ]}
            >
              <Ionicons
                name="albums-outline"
                size={15}
                color={rightDockOpen ? DesignTokens.text.accent : DesignTokens.text.secondary}
              />
            </Pressable>
            <Pressable
              onPress={() => { tapHaptic(); onOpenKeymap(); }}
              hitSlop={HIT_SLOP_32}
              accessibilityRole="button"
              accessibilityLabel="查看左手快捷键速查表 (?)"
              style={({ pressed }) => [styles.iconBtn, pressed && styles.pressed]}
            >
              <Ionicons name="keypad-outline" size={15} color={DesignTokens.text.secondary} />
            </Pressable>
          </>
        )}

        <Pressable
          onPress={() => { tapHaptic(); onEnterZenMode(); }}
          hitSlop={HIT_SLOP_32}
          accessibilityRole="button"
          accessibilityLabel="进入纯净沙盘模式"
          style={({ pressed }) => [styles.iconBtn, pressed && styles.pressed]}
        >
          <Ionicons name="expand-outline" size={15} color={DesignTokens.text.secondary} />
        </Pressable>

        <Pressable
          onPress={() => { tapHaptic(); onOpenScopeSheet(); }}
          hitSlop={HIT_SLOP_32}
          accessibilityRole="button"
          accessibilityLabel="打开巡游范围与本地时空索引设置"
          style={({ pressed }) => [styles.iconBtn, pressed && styles.pressed]}
        >
          <Ionicons name="options-outline" size={16} color={DesignTokens.text.primary} />
        </Pressable>
      </LiquidGlassSurface>
    </View>
  );
}

const styles = StyleSheet.create({
  rowWrap: {
    position: 'absolute',
    left: 12,
    right: 12,
    zIndex: 40,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 8,
  },
  capsule: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 6,
    paddingVertical: 5,
    gap: 4,
    maxWidth: '100%',
  },
  iconBtn: {
    width: 30,
    height: 30,
    borderRadius: DesignTokens.radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scopeBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    maxWidth: 168,
    height: 30,
    paddingHorizontal: 9,
    borderRadius: DesignTokens.radius.pill,
    backgroundColor: 'rgba(36, 41, 54, 0.72)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: DesignTokens.border.interactive,
  },
  scopeText: {
    color: DesignTokens.text.primary,
    fontSize: 12,
    fontWeight: '700',
    flexShrink: 1,
  },
  pillBtn: {
    height: 30,
    paddingHorizontal: 9,
    borderRadius: DesignTokens.radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
    flexDirection: 'row',
    gap: 4,
  },
  pillBtnActive: {
    backgroundColor: 'rgba(77, 163, 255, 0.18)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(77, 163, 255, 0.45)',
  },
  pillBtnWarm: {
    backgroundColor: 'rgba(255, 179, 71, 0.2)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 179, 71, 0.45)',
  },
  pillLabel: {
    color: DesignTokens.text.secondary,
    fontSize: 11,
    fontWeight: '700',
  },
  scanBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 6,
    paddingVertical: 3,
    borderRadius: DesignTokens.radius.sm,
    backgroundColor: DesignTokens.readOnly.badgeAccentBg,
  },
  scanText: {
    color: DesignTokens.text.accent,
    fontSize: 10,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  alertDot: {
    position: 'absolute',
    top: 4,
    right: 4,
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: DesignTokens.text.warm,
  },
  pressed: {
    opacity: DesignTokens.interactive.pressedOpacity,
    transform: [{ scale: DesignTokens.interactive.pressedScale }],
  },
});
