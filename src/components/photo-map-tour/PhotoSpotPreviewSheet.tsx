/**
 * 照片浮标高清预览卡、全屏大图灯箱 (Shift+F) 与无位置照片胶片抽屉（PhotoSpotPreviewSheet）：
 * - 展示高清成片、EXIF 相机机型、位置名称、只读 `⏱ 轨迹推算` / `原生 EXIF 坐标` InfoBadge；
 * - 同停留点相邻照片胶片速切，或无坐标照片列表点看；
 * - 支持一键「去审片台定位该张」双向跳回。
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
  View,
} from 'react-native';

import { ActionButton, InfoBadge } from '@/components/ui';
import { computeMinTouchHitSlop, DesignTokens } from '@/constants/designTokens';
import { formatRichTourMoment, resolveReadableLocation } from '@/lib/photo-map-tour/placeTimeFormatter';
import type { GeoTourPoint, StayNode } from '@/lib/photo-map-tour/types';

import {
  findStayForPoint,
  formatCoordSourceLabel,
  formatDarkroomMetaLine,
  resolvePointThumbUri,
} from './tourViewHelpers';

export interface PhotoSpotPreviewSheetProps {
  mode: 'closed' | 'spot_card' | 'missing_drawer' | 'lightbox';
  focusedPoint: GeoTourPoint | null;
  points: readonly GeoTourPoint[];
  missingPoints: readonly GeoTourPoint[];
  stayNodes: readonly StayNode[];
  onSelectPoint: (point: GeoTourPoint) => void;
  onStepPoint: (delta: -1 | 1) => void;
  onJumpToPhotoCull: (assetId?: string) => void;
  onClose: () => void;
}

const HIT_SLOP_28 = computeMinTouchHitSlop(28, 28);

export function PhotoSpotPreviewSheet({
  mode, focusedPoint, points, missingPoints, stayNodes,
  onSelectPoint, onStepPoint, onJumpToPhotoCull, onClose,
}: PhotoSpotPreviewSheetProps): React.JSX.Element {
  const [selectedMissingId, setSelectedMissingId] = useState<string | null>(null);
  const [failedUris, setFailedUris] = useState<Record<string, true>>({});

  useEffect(() => {
    if (mode === 'missing_drawer' && missingPoints.length > 0) {
      setSelectedMissingId((prev) =>
        prev && missingPoints.some((p) => p.assetId === prev) ? prev : missingPoints[0].assetId,
      );
    }
  }, [missingPoints, mode]);

  const activePoint = useMemo(() => {
    if (mode === 'missing_drawer') {
      return missingPoints.find((p) => p.assetId === selectedMissingId) ?? missingPoints[0] ?? null;
    }
    return focusedPoint;
  }, [focusedPoint, missingPoints, mode, selectedMissingId]);

  const siblingPoints = useMemo(() => {
    if (mode === 'missing_drawer') return missingPoints.slice(0, 60);
    const stay = findStayForPoint(focusedPoint, stayNodes);
    if (!stay) return focusedPoint ? [focusedPoint] : [];
    const idSet = new Set(stay.pointIds);
    return points.filter((p) => idSet.has(p.assetId)).slice(0, 36);
  }, [focusedPoint, missingPoints, mode, points, stayNodes]);

  const visible = mode !== 'closed';
  const isLightbox = mode === 'lightbox';
  const imgUri = resolvePointThumbUri(activePoint);
  const coordInfo = activePoint ? formatCoordSourceLabel(activePoint.coordSource) : null;
  const activeStay = mode === 'missing_drawer' ? null : findStayForPoint(activePoint, stayNodes);
  const activeLoc = activePoint
    ? resolveReadableLocation({ point: activePoint, stay: activeStay })
    : null;
  const activeMoment = activePoint
    ? formatRichTourMoment(activePoint.effectiveTimeMs)
    : null;

  const tap = () => {
    if (Platform.OS !== 'web') void Haptics.selectionAsync();
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={[styles.backdrop, isLightbox && styles.backdropDarkroom]}>
        <View style={[styles.sheet, isLightbox && styles.sheetLightbox]}>
          <View style={styles.headerRow}>
            <View style={styles.titleRow}>
              <Ionicons
                name={mode === 'missing_drawer' ? 'film-outline' : 'image-outline'}
                size={16}
                color={DesignTokens.text.accent}
              />
              <Text numberOfLines={1} style={styles.title}>
                {mode === 'missing_drawer'
                  ? `无地理位置胶片刻度（${missingPoints.length} 张）`
                  : activeLoc?.fullPlace ?? '照片详情'}
              </Text>
              {coordInfo && <InfoBadge label={coordInfo.label} tone={coordInfo.tone} size="xs" />}
            </View>

            <Pressable
              onPress={() => { tap(); onClose(); }}
              hitSlop={HIT_SLOP_28}
              accessibilityRole="button"
              accessibilityLabel="关闭预览"
              style={({ pressed }) => [styles.closeBtn, pressed && styles.pressed]}
            >
              <Ionicons name="close" size={18} color={DesignTokens.text.secondary} />
            </Pressable>
          </View>

          {activePoint ? (
            <>
              <View style={[styles.stageBox, isLightbox && styles.stageBoxLightbox]}>
                {imgUri && !failedUris[activePoint.assetId] ? (
                  <Image
                    source={{ uri: imgUri }}
                    style={styles.stageImg}
                    contentFit="contain"
                    onError={() => setFailedUris((m) => ({ ...m, [activePoint.assetId]: true }))}
                  />
                ) : (
                  <View style={styles.fallbackBox}>
                    <Ionicons name="image-outline" size={34} color={DesignTokens.text.tertiary} />
                    <Text style={styles.fallbackText}>{activePoint.filename}</Text>
                  </View>
                )}

                {mode !== 'missing_drawer' && points.length > 1 && (
                  <>
                    <Pressable
                      onPress={() => { tap(); onStepPoint(-1); }}
                      hitSlop={HIT_SLOP_28}
                      accessibilityRole="button"
                      accessibilityLabel="上一张照片"
                      style={({ pressed }) => [styles.navArrow, { left: 10 }, pressed && styles.pressed]}
                    >
                      <Ionicons name="chevron-back" size={18} color="#FFFFFF" />
                    </Pressable>
                    <Pressable
                      onPress={() => { tap(); onStepPoint(1); }}
                      hitSlop={HIT_SLOP_28}
                      accessibilityRole="button"
                      accessibilityLabel="下一张照片"
                      style={({ pressed }) => [styles.navArrow, { right: 10 }, pressed && styles.pressed]}
                    >
                      <Ionicons name="chevron-forward" size={18} color="#FFFFFF" />
                    </Pressable>
                  </>
                )}
              </View>

              <View style={styles.metaRow}>
                <View style={{ flex: 1, gap: 2 }}>
                  <Text numberOfLines={1} style={styles.metaPrimary}>
                    {activeMoment?.fullNarrative ?? '--'} · {activePoint.filename}
                  </Text>
                  <Text numberOfLines={1} style={styles.metaSecondary}>
                    {formatDarkroomMetaLine(activePoint)}
                    {activePoint.effectiveTimeMs !== activePoint.takenAtMs ? ' · 已叠加虚拟时差' : ''}
                  </Text>
                </View>

                <ActionButton
                  label="去审片台定位该张"
                  variant="primary"
                  size="sm"
                  icon="images-outline"
                  trailingIcon="chevron-forward"
                  onPress={() => onJumpToPhotoCull(activePoint.assetId)}
                />
              </View>

              {siblingPoints.length > 1 && (
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={styles.stripRow}
                >
                  {siblingPoints.map((pt) => {
                    const uri = resolvePointThumbUri(pt);
                    const selected = pt.assetId === activePoint.assetId;
                    const interp = pt.coordSource === 'interpolated_bridge' || pt.coordSource === 'interpolated_snap';
                    return (
                      <Pressable
                        key={pt.assetId}
                        onPress={() => {
                          tap();
                          if (mode === 'missing_drawer') setSelectedMissingId(pt.assetId);
                          else onSelectPoint(pt);
                        }}
                        accessibilityRole="button"
                        style={({ pressed }) => [
                          styles.thumbCell,
                          selected && styles.thumbCellActive,
                          interp && { borderStyle: 'dashed' },
                          pressed && styles.pressed,
                        ]}
                      >
                        {uri && !failedUris[pt.assetId] ? (
                          <Image source={{ uri }} style={styles.stageImg} contentFit="cover" />
                        ) : (
                          <View style={styles.fallbackBox}>
                            <Ionicons name="image-outline" size={14} color={DesignTokens.text.tertiary} />
                          </View>
                        )}
                      </Pressable>
                    );
                  })}
                </ScrollView>
              )}
            </>
          ) : (
            <View style={styles.fallbackBox}>
              <Text style={styles.fallbackText}>暂无可预览的照片</Text>
            </View>
          )}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1, backgroundColor: DesignTokens.surface.overlayScrim,
    alignItems: 'center', justifyContent: 'center', padding: 16,
  },
  backdropDarkroom: { backgroundColor: 'rgba(6, 9, 14, 0.96)', padding: 12 },
  sheet: {
    width: '100%', maxWidth: 640, borderRadius: DesignTokens.radius.xxl,
    backgroundColor: DesignTokens.surface.card, borderWidth: 1, borderColor: DesignTokens.border.card,
    padding: 14, gap: 12,
  },
  sheetLightbox: { maxWidth: 1080, height: '92%', backgroundColor: DesignTokens.surface.darkroom },
  headerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  titleRow: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 7 },
  title: { flexShrink: 1, color: DesignTokens.text.primary, fontSize: 15, fontWeight: '800' },
  closeBtn: { width: 30, height: 30, borderRadius: DesignTokens.radius.md, alignItems: 'center', justifyContent: 'center' },
  stageBox: {
    width: '100%', height: 300, borderRadius: DesignTokens.radius.xl,
    backgroundColor: DesignTokens.surface.darkroom, overflow: 'hidden', justifyContent: 'center',
  },
  stageBoxLightbox: { flex: 1, height: undefined },
  stageImg: { width: '100%', height: '100%' },
  fallbackBox: { flex: 1, minHeight: 120, alignItems: 'center', justifyContent: 'center', gap: 6 },
  fallbackText: { color: DesignTokens.text.tertiary, fontSize: 12 },
  navArrow: {
    position: 'absolute', top: '44%', width: 34, height: 34, borderRadius: DesignTokens.radius.pill,
    backgroundColor: 'rgba(15, 23, 42, 0.78)', borderWidth: StyleSheet.hairlineWidth, borderColor: 'rgba(255,255,255,0.22)',
    alignItems: 'center', justifyContent: 'center',
  },
  metaRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 },
  metaPrimary: { color: DesignTokens.text.primary, fontSize: 12, fontWeight: '700', fontVariant: ['tabular-nums'] },
  metaSecondary: { color: DesignTokens.text.secondary, fontSize: 11, fontVariant: ['tabular-nums'] },
  stripRow: { gap: 6, paddingTop: 2 },
  thumbCell: {
    width: 52, height: 52, borderRadius: DesignTokens.radius.md, overflow: 'hidden',
    borderWidth: 1.2, borderColor: 'rgba(255,255,255,0.18)', backgroundColor: DesignTokens.surface.recessed,
  },
  thumbCellActive: { borderColor: DesignTokens.text.accent, borderWidth: 2 },
  pressed: { opacity: DesignTokens.interactive.pressedOpacity, transform: [{ scale: DesignTokens.interactive.pressedScale }] },
});
