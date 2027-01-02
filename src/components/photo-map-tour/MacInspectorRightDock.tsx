/**
 * Mac / 宽屏工作台右侧 380px「光影检视与并发监看舱」（按 F 显隐）：
 * - 上半区：常驻高清主画框（支持沙盘浮标零点击悬停即时预览）+ 单行暗房信息条 + 全屏灯箱 (Shift+F) + 「去审片台定位该张」；
 * - 中区：并发区间主/副支线双画框实时同屏对比 + Tab 键一键互换机位；
 * - 下半区：当前停留簇缩略图矩阵，指针悬停缩略图联动沙盘对应坐标呼吸脉冲（pulseCoord）。
 */
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import React, { useMemo, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { ActionButton, InfoBadge, LiquidGlassSurface } from '@/components/ui';
import { computeMinTouchHitSlop, DesignTokens } from '@/constants/designTokens';
import { formatRichTourMoment, resolveReadableLocation } from '@/lib/photo-map-tour/placeTimeFormatter';
import type {
  GeoTourPoint,
  StayNode,
  SubTrackRadarInfo,
} from '@/lib/photo-map-tour/types';

import {
  findStayForPoint,
  formatCoordSourceLabel,
  formatDarkroomMetaLine,
  resolvePointThumbUri,
} from './tourViewHelpers';

export interface MacInspectorRightDockProps {
  topOffset: number;
  bottomOffset: number;
  focusedPoint: GeoTourPoint | null;
  previewPoint: GeoTourPoint | null;
  points: readonly GeoTourPoint[];
  stayNodes: readonly StayNode[];
  primaryLaneId: string;
  activeRadars: readonly SubTrackRadarInfo[];
  onSelectPoint: (point: GeoTourPoint) => void;
  onHoverPointForPulse: (point: GeoTourPoint | null) => void;
  onSwapSubTrackLane: (laneId?: string) => void;
  onOpenLightbox: () => void;
  onJumpToPhotoCull: (assetId?: string) => void;
  onClose: () => void;
}

const HIT_SLOP_28 = computeMinTouchHitSlop(28, 28);

export function MacInspectorRightDock({
  topOffset, bottomOffset, focusedPoint, previewPoint, points, stayNodes,
  primaryLaneId, activeRadars, onSelectPoint, onHoverPointForPulse,
  onSwapSubTrackLane, onOpenLightbox, onJumpToPhotoCull, onClose,
}: MacInspectorRightDockProps): React.JSX.Element {
  const [failedUris, setFailedUris] = useState<Record<string, true>>({});
  const displayPt = previewPoint ?? focusedPoint;
  const isHoverPreview = Boolean(previewPoint && focusedPoint && previewPoint.assetId !== focusedPoint.assetId);

  const activeStay = useMemo(
    () => findStayForPoint(displayPt, stayNodes),
    [displayPt, stayNodes],
  );

  const stayClusterPoints = useMemo(() => {
    if (!activeStay) return displayPt ? [displayPt] : [];
    const idSet = new Set(activeStay.pointIds);
    return points.filter((p) => idSet.has(p.assetId)).slice(0, 24);
  }, [activeStay, displayPt, points]);

  const primaryUri = resolvePointThumbUri(displayPt);
  const coordMeta = displayPt ? formatCoordSourceLabel(displayPt.coordSource) : null;
  const displayLoc = displayPt
    ? resolveReadableLocation({ point: displayPt, stay: activeStay })
    : null;
  const displayMoment = displayPt
    ? formatRichTourMoment(displayPt.effectiveTimeMs)
    : null;
  const radar = activeRadars[0] ?? null;

  const tap = () => {
    if (Platform.OS !== 'web') void Haptics.selectionAsync();
  };

  return (
    <View pointerEvents="box-none" style={[styles.wrap, { top: topOffset, bottom: bottomOffset }]}>
      <LiquidGlassSurface overlapsPhoto borderRadius={18} style={styles.dock}>
        {/* 顶栏标题与快捷键标 */}
        <View style={styles.headerRow}>
          <View style={styles.titleRow}>
            <Ionicons name="aperture-outline" size={15} color={DesignTokens.text.accent} />
            <Text style={styles.titleText}>光影检视与并发监看</Text>
            <View pointerEvents="none" style={styles.keycap}>
              <Text style={styles.keycapText}>F</Text>
            </View>
            {isHoverPreview && <InfoBadge label="悬停预演" tone="accent" size="xs" />}
          </View>
          <Pressable
            onPress={() => { tap(); onClose(); }}
            hitSlop={HIT_SLOP_28}
            accessibilityRole="button"
            accessibilityLabel="收起右侧检视舱"
            style={({ pressed }) => [styles.iconBtn, pressed && styles.pressed]}
          >
            <Ionicons name="close" size={15} color={DesignTokens.text.secondary} />
          </Pressable>
        </View>

        <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.scrollContent}>
          {/* 上半区：常驻高清主画框 + 单行暗房信息 + 审片台定位 */}
          {displayPt ? (
            <View style={styles.heroCard}>
              <Pressable
                onPress={() => { tap(); onOpenLightbox(); }}
                accessibilityRole="button"
                accessibilityLabel="打开全屏大图灯箱 (Shift+F)"
                style={({ pressed }) => [styles.heroFrame, pressed && { opacity: 0.92 }]}
              >
                {primaryUri && !failedUris[displayPt.assetId] ? (
                  <Image
                    source={{ uri: primaryUri }}
                    style={styles.heroImg}
                    contentFit="cover"
                    onError={() => setFailedUris((m) => ({ ...m, [displayPt.assetId]: true }))}
                  />
                ) : (
                  <View style={styles.heroFallback}>
                    <Ionicons name="image-outline" size={28} color={DesignTokens.text.tertiary} />
                    <Text style={styles.fallbackName}>{displayPt.filename}</Text>
                  </View>
                )}

                <View pointerEvents="none" style={styles.heroTopBadges}>
                  {coordMeta && (
                    <InfoBadge label={coordMeta.label} tone={coordMeta.tone} size="xs" />
                  )}
                  <View style={styles.expandTag}>
                    <Ionicons name="expand-outline" size={11} color="#FFFFFF" />
                    <Text style={styles.expandTagText}>Shift+F</Text>
                  </View>
                </View>
              </Pressable>

              <View style={styles.metaBlock}>
                <View style={styles.placeLine}>
                  <Text numberOfLines={1} style={styles.placeTitle}>
                    {displayLoc?.fullPlace ?? displayPt.filename}
                  </Text>
                  <Text style={styles.timeText}>
                    {displayMoment?.compactStamp ?? '--:--'}
                  </Text>
                </View>
                <Text numberOfLines={1} style={styles.darkroomLine}>
                  {displayMoment?.periodLabel ? `${displayMoment.periodLabel} · ` : ''}
                  {formatDarkroomMetaLine(displayPt)}
                </Text>
              </View>

              <ActionButton
                label="去审片台定位该张"
                icon="images-outline"
                trailingIcon="chevron-forward"
                variant="outline"
                size="sm"
                fullWidth
                onPress={() => onJumpToPhotoCull(displayPt.assetId)}
              />
            </View>
          ) : (
            <View style={styles.emptyBox}>
              <Text style={styles.emptyText}>当前时间窗暂无有坐标照片</Text>
            </View>
          )}

          {/* 中区：并发双画框实时同屏对比 + Tab 互换 */}
          {radar && (
            <View style={styles.concurrentCard}>
              <View style={styles.concurrentHeader}>
                <View style={styles.titleRow}>
                  <View pointerEvents="none" style={[styles.dot, { backgroundColor: radar.colorToken }]} />
                  <Text style={styles.concurrentTitle}>
                    并发同刻 · {primaryLaneId} 线 vs {radar.label}
                  </Text>
                </View>
                <Pressable
                  onPress={() => { tap(); onSwapSubTrackLane(radar.laneId); }}
                  hitSlop={HIT_SLOP_28}
                  accessibilityRole="button"
                  accessibilityLabel="互换主副机位 (Tab)"
                  style={({ pressed }) => [styles.tabSwapBtn, pressed && styles.pressed]}
                >
                  <Ionicons name="swap-horizontal" size={12} color={DesignTokens.text.accent} />
                  <Text style={styles.tabSwapText}>Tab 互换</Text>
                </Pressable>
              </View>

              <View style={styles.dualRow}>
                <View style={styles.dualPane}>
                  <View style={styles.dualImgWrap}>
                    {primaryUri && !failedUris[displayPt?.assetId ?? ''] ? (
                      <Image source={{ uri: primaryUri }} style={styles.heroImg} contentFit="cover" />
                    ) : (
                      <View style={styles.heroFallback}>
                        <Text style={styles.fallbackName}>{primaryLaneId} 线</Text>
                      </View>
                    )}
                  </View>
                  <Text numberOfLines={1} style={styles.dualCaption}>
                    主线 · {displayLoc?.shortPlace ?? primaryLaneId}
                  </Text>
                </View>

                <Pressable
                  onPress={() => { tap(); onSwapSubTrackLane(radar.laneId); }}
                  accessibilityRole="button"
                  style={({ pressed }) => [styles.dualPane, pressed && styles.pressed]}
                >
                  <View style={[styles.dualImgWrap, { borderColor: radar.colorToken, borderWidth: 1 }]}>
                    {radar.latestThumbUri && !failedUris[radar.latestAssetId] ? (
                      <Image
                        source={{ uri: radar.latestThumbUri }}
                        style={styles.heroImg}
                        contentFit="cover"
                        onError={() => setFailedUris((m) => ({ ...m, [radar.latestAssetId]: true }))}
                      />
                    ) : (
                      <View style={styles.heroFallback}>
                        <Text style={[styles.fallbackName, { color: radar.colorToken }]}>{radar.label}</Text>
                      </View>
                    )}
                  </View>
                  <Text numberOfLines={1} style={[styles.dualCaption, { color: radar.colorToken }]}>
                    {radar.placeLabel} · {radar.distanceToPrimaryKm.toFixed(1)}km
                  </Text>
                </Pressable>
              </View>
            </View>
          )}

          {/* 下半区：当前停留簇缩略图矩阵（双向 Hover 脉冲联动） */}
          <View style={styles.matrixSection}>
            <View style={styles.placeLine}>
              <Text style={styles.sectionTitle}>
                当前停留簇 ({stayClusterPoints.length})
              </Text>
              {activeStay && activeStay.deviceCount > 1 && (
                <InfoBadge label={`${activeStay.deviceCount} 台设备同框`} tone="warm" size="xs" />
              )}
            </View>

            <View style={styles.matrixGrid}>
              {stayClusterPoints.map((pt) => {
                const uri = resolvePointThumbUri(pt);
                const selected = pt.assetId === focusedPoint?.assetId;
                const isInterp = pt.coordSource !== 'exif';
                return (
                  <Pressable
                    key={pt.assetId}
                    onPress={() => { tap(); onSelectPoint(pt); }}
                    onHoverIn={() => onHoverPointForPulse(pt)}
                    onHoverOut={() => onHoverPointForPulse(null)}
                    accessibilityRole="button"
                    accessibilityLabel={pt.filename}
                    style={({ pressed }) => [
                      styles.cell,
                      selected && styles.cellSelected,
                      isInterp && { borderStyle: 'dashed' },
                      pressed && styles.pressed,
                    ]}
                  >
                    {uri && !failedUris[pt.assetId] ? (
                      <Image
                        source={{ uri }}
                        style={styles.heroImg}
                        contentFit="cover"
                        onError={() => setFailedUris((m) => ({ ...m, [pt.assetId]: true }))}
                      />
                    ) : (
                      <View style={styles.heroFallback}>
                        <Ionicons name="image-outline" size={14} color={DesignTokens.text.tertiary} />
                      </View>
                    )}
                    {isInterp && (
                      <View pointerEvents="none" style={styles.cellBadge}>
                        <Text style={styles.cellBadgeText}>⏱</Text>
                      </View>
                    )}
                  </Pressable>
                );
              })}
            </View>
          </View>
        </ScrollView>
      </LiquidGlassSurface>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { position: 'absolute', right: 12, width: 380, zIndex: 34 },
  dock: { flex: 1, padding: 12, gap: 10 },
  headerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 1 },
  titleText: { color: DesignTokens.text.primary, fontSize: 13, fontWeight: '800' },
  keycap: {
    paddingHorizontal: 5, paddingVertical: 1, borderRadius: DesignTokens.radius.xs,
    backgroundColor: DesignTokens.readOnly.badgeNeutralBg, borderWidth: StyleSheet.hairlineWidth, borderColor: DesignTokens.readOnly.hairlineBorder,
  },
  keycapText: { color: DesignTokens.text.secondary, fontSize: 10, fontWeight: '700' },
  iconBtn: { width: 26, height: 26, borderRadius: DesignTokens.radius.md, alignItems: 'center', justifyContent: 'center' },
  scrollContent: { gap: 12, paddingBottom: 8 },
  heroCard: {
    padding: 8, borderRadius: DesignTokens.radius.xl, backgroundColor: 'rgba(20,23,31,0.72)',
    borderWidth: StyleSheet.hairlineWidth, borderColor: 'rgba(255,255,255,0.1)', gap: 8,
  },
  heroFrame: { width: '100%', height: 196, borderRadius: DesignTokens.radius.lg, overflow: 'hidden', backgroundColor: DesignTokens.surface.darkroom },
  heroImg: { width: '100%', height: '100%' },
  heroFallback: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 4, padding: 8 },
  fallbackName: { color: DesignTokens.text.tertiary, fontSize: 11, fontWeight: '600' },
  heroTopBadges: { position: 'absolute', top: 8, left: 8, right: 8, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  expandTag: {
    flexDirection: 'row', alignItems: 'center', gap: 3, paddingHorizontal: 6, paddingVertical: 2,
    borderRadius: DesignTokens.radius.xs, backgroundColor: 'rgba(9,13,20,0.78)',
  },
  expandTagText: { color: '#FFFFFF', fontSize: 9, fontWeight: '700' },
  metaBlock: { gap: 2 },
  placeLine: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6 },
  placeTitle: { flex: 1, color: DesignTokens.text.primary, fontSize: 13, fontWeight: '700' },
  timeText: { color: DesignTokens.text.secondary, fontSize: 11, fontVariant: ['tabular-nums'] },
  darkroomLine: { color: DesignTokens.text.tertiary, fontSize: 11, fontVariant: ['tabular-nums'] },
  emptyBox: { padding: 20, alignItems: 'center', borderRadius: DesignTokens.radius.lg, backgroundColor: 'rgba(20,23,31,0.6)' },
  emptyText: { color: DesignTokens.text.tertiary, fontSize: 12 },
  concurrentCard: {
    padding: 9, borderRadius: DesignTokens.radius.xl, backgroundColor: 'rgba(20,23,31,0.76)',
    borderWidth: StyleSheet.hairlineWidth, borderColor: 'rgba(77,163,255,0.32)', gap: 8,
  },
  concurrentHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6 },
  dot: { width: 7, height: 7, borderRadius: 3.5 },
  concurrentTitle: { color: DesignTokens.text.primary, fontSize: 11, fontWeight: '700' },
  tabSwapBtn: {
    flexDirection: 'row', alignItems: 'center', gap: 4, height: 24, paddingHorizontal: 8,
    borderRadius: DesignTokens.radius.pill, backgroundColor: 'rgba(77,163,255,0.16)', borderWidth: StyleSheet.hairlineWidth, borderColor: DesignTokens.text.accent,
  },
  tabSwapText: { color: DesignTokens.text.accent, fontSize: 10, fontWeight: '700' },
  dualRow: { flexDirection: 'row', gap: 8 },
  dualPane: { flex: 1, gap: 4 },
  dualImgWrap: { height: 92, borderRadius: DesignTokens.radius.md, overflow: 'hidden', backgroundColor: DesignTokens.surface.darkroom },
  dualCaption: { color: DesignTokens.text.secondary, fontSize: 10, fontWeight: '600' },
  matrixSection: { gap: 8 },
  sectionTitle: { color: DesignTokens.text.secondary, fontSize: 11, fontWeight: '700' },
  matrixGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  cell: {
    width: 108, height: 74, borderRadius: DesignTokens.radius.md, overflow: 'hidden',
    borderWidth: 1.2, borderColor: 'rgba(255,255,255,0.16)', backgroundColor: DesignTokens.surface.recessed,
  },
  cellSelected: { borderColor: DesignTokens.text.accent, borderWidth: 2 },
  cellBadge: {
    position: 'absolute', top: 3, right: 3, paddingHorizontal: 3,
    borderRadius: DesignTokens.radius.xs, backgroundColor: 'rgba(9,13,20,0.82)',
  },
  cellBadgeText: { fontSize: 9 },
  pressed: { opacity: DesignTokens.interactive.pressedOpacity, transform: [{ scale: DesignTokens.interactive.pressedScale }] },
});
