/**
 * 按相机机身型号虚拟时差校准弹窗（CameraTimezoneModal）：
 * - 按 camera.model 汇总照片数量、推算命中数与当前偏移；
 * - 展示整小时错位自动试算横幅（detectCameraHourShiftHint）支持一键套用；
 * - 支持 ±1h ~ ±14h 时区快调、±15m 精细微调与单机/全局重置（纯端侧计算，绝不改写原片）。
 */
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import React, { useMemo } from 'react';
import {
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import { ActionButton, InfoBadge, NoticeBanner } from '@/components/ui';
import { computeMinTouchHitSlop, DesignTokens } from '@/constants/designTokens';
import { isDedicatedCameraModel } from '@/lib/photo-map-tour/interpolation';
import type { CameraTimeOffsetMap, GeoTourPoint } from '@/lib/photo-map-tour/types';

import { formatOffsetLabel } from './tourViewHelpers';

export interface CameraHourShiftHint {
  cameraModel: string;
  suggestedOffsetHours: number;
  baselineHitCount: number;
  shiftedHitCount: number;
}

export interface CameraTimezoneModalProps {
  visible: boolean;
  cameraModels: readonly string[];
  allPoints: readonly GeoTourPoint[];
  cameraOffsets: CameraTimeOffsetMap;
  shiftHints: readonly CameraHourShiftHint[];
  onUpdateOffset: (cameraModel: string, offsetMs: number) => void;
  onResetAll: () => void;
  onClose: () => void;
}

const HOUR_MS = 3_600_000;
const MIN_15_MS = 15 * 60_000;
const MAX_OFFSET_MS = 14 * HOUR_MS;
const QUICK_HOURS = [-12, -8, -5, -1, 0, 1, 8, 9] as const;
const HIT_SLOP_28 = computeMinTouchHitSlop(28, 34);

function clampOffsetMs(ms: number): number {
  return Math.min(MAX_OFFSET_MS, Math.max(-MAX_OFFSET_MS, Math.round(ms)));
}

export function CameraTimezoneModal({
  visible, cameraModels, allPoints, cameraOffsets, shiftHints,
  onUpdateOffset, onResetAll, onClose,
}: CameraTimezoneModalProps): React.JSX.Element {
  const statsByCamera = useMemo(() => {
    const map = new Map<string, { total: number; exif: number; interp: number; dedicated: boolean }>();
    for (const model of cameraModels) {
      map.set(model, {
        total: 0,
        exif: 0,
        interp: 0,
        dedicated: isDedicatedCameraModel(model),
      });
    }
    for (const pt of allPoints) {
      if (!pt.cameraModel) continue;
      let row = map.get(pt.cameraModel);
      if (!row) {
        row = { total: 0, exif: 0, interp: 0, dedicated: pt.isDedicatedCamera };
        map.set(pt.cameraModel, row);
      }
      row.total += 1;
      if (pt.coordSource === 'exif') row.exif += 1;
      else if (pt.coordSource !== 'missing') row.interp += 1;
      if (pt.isDedicatedCamera) row.dedicated = true;
    }
    return [...map.entries()].sort((a, b) => {
      if (a[1].dedicated !== b[1].dedicated) return a[1].dedicated ? -1 : 1;
      return b[1].total - a[1].total;
    });
  }, [allPoints, cameraModels]);

  const tap = () => {
    if (Platform.OS !== 'web') void Haptics.selectionAsync();
  };

  const hasAnyOffset = Object.keys(cameraOffsets).length > 0;

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.card}>
          <View style={styles.headerRow}>
            <View style={styles.titleRow}>
              <Ionicons name="time-outline" size={18} color={DesignTokens.text.warm} />
              <Text style={styles.title}>按机型虚拟时差校准</Text>
            </View>
            <Pressable
              onPress={() => { tap(); onClose(); }}
              hitSlop={HIT_SLOP_28}
              accessibilityRole="button"
              accessibilityLabel="关闭时差校准弹窗"
              style={({ pressed }) => [styles.closeBtn, pressed && styles.pressed]}
            >
              <Ionicons name="close" size={18} color={DesignTokens.text.secondary} />
            </Pressable>
          </View>

          <Text style={styles.subtitle}>
            跨时区旅行忘改微单时钟时，可按机身型号叠加虚拟时间偏移，毫秒级重排轨迹并激活手机坐标反哺（绝不改写原片）。
          </Text>

          <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.scrollBody}>
            {shiftHints.map((hint) => {
              const sign = hint.suggestedOffsetHours > 0 ? '+' : '';
              const targetMs = hint.suggestedOffsetHours * HOUR_MS;
              const alreadyApplied = (cameraOffsets[hint.cameraModel] ?? 0) === targetMs;
              if (alreadyApplied) return null;
              return (
                <NoticeBanner
                  key={hint.cameraModel}
                  tone="warm"
                  icon="sparkles-outline"
                  title={`检测到 ${hint.cameraModel} 存在整小时错位`}
                  message={`建议偏移 ${sign}${hint.suggestedOffsetHours}h，轨迹插值命中可由 ${hint.baselineHitCount} 张提升至 ${hint.shiftedHitCount} 张`}
                  actionLabel={`套用 ${sign}${hint.suggestedOffsetHours}h`}
                  onPress={() => {
                    tap();
                    onUpdateOffset(hint.cameraModel, targetMs);
                  }}
                />
              );
            })}

            {statsByCamera.length === 0 ? (
              <View style={styles.emptyBox}>
                <Text style={styles.emptyText}>当前范围尚未识别到 EXIF 相机型号信息</Text>
              </View>
            ) : (
              statsByCamera.map(([model, stat]) => {
                const curMs = cameraOffsets[model] ?? 0;
                return (
                  <View key={model} style={styles.camCard}>
                    <View style={styles.camTop}>
                      <View style={styles.titleRow}>
                        <Ionicons
                          name={stat.dedicated ? 'camera-outline' : 'phone-portrait-outline'}
                          size={15}
                          color={stat.dedicated ? DesignTokens.text.warm : DesignTokens.text.accent}
                        />
                        <Text style={styles.camName}>{model}</Text>
                        <InfoBadge
                          label={stat.dedicated ? '微单/相机' : '移动设备'}
                          tone={stat.dedicated ? 'warm' : 'neutral'}
                          size="xs"
                        />
                      </View>
                      {curMs !== 0 && (
                        <Pressable
                          onPress={() => { tap(); onUpdateOffset(model, 0); }}
                          hitSlop={HIT_SLOP_28}
                          accessibilityRole="button"
                          style={({ pressed }) => [styles.resetLink, pressed && styles.pressed]}
                        >
                          <Text style={styles.resetLinkText}>归零</Text>
                        </Pressable>
                      )}
                    </View>

                    <View style={styles.statRow}>
                      <Text style={styles.statText}>
                        共 {stat.total} 张 · 原生 GPS {stat.exif} 张 · 轨迹推算 {stat.interp} 张
                      </Text>
                      <InfoBadge
                        label={formatOffsetLabel(curMs)}
                        tone={curMs !== 0 ? 'warm' : 'neutral'}
                        size="xs"
                        mono
                      />
                    </View>

                    {/* 快捷时区胶囊 */}
                    <View style={styles.quickRow}>
                      {QUICK_HOURS.map((h) => {
                        const target = h * HOUR_MS;
                        const active = curMs === target;
                        const label = h === 0 ? '0h' : h > 0 ? `+${h}h` : `${h}h`;
                        return (
                          <Pressable
                            key={h}
                            onPress={() => { tap(); onUpdateOffset(model, target); }}
                            hitSlop={HIT_SLOP_28}
                            accessibilityRole="button"
                            style={({ pressed }) => [
                              styles.chip,
                              active && styles.chipActive,
                              pressed && styles.pressed,
                            ]}
                          >
                            <Text style={[styles.chipText, active && styles.chipTextActive]}>
                              {label}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>

                    {/* ±1h 步进与 ±15m 微调 */}
                    <View style={styles.fineRow}>
                      {[
                        { label: '-1h', delta: -HOUR_MS },
                        { label: '-15m', delta: -MIN_15_MS },
                        { label: '+15m', delta: MIN_15_MS },
                        { label: '+1h', delta: HOUR_MS },
                      ].map((step) => (
                        <Pressable
                          key={step.label}
                          onPress={() => { tap(); onUpdateOffset(model, clampOffsetMs(curMs + step.delta)); }}
                          hitSlop={HIT_SLOP_28}
                          accessibilityRole="button"
                          style={({ pressed }) => [styles.fineBtn, pressed && styles.pressed]}
                        >
                          <Text style={styles.fineBtnText}>{step.label}</Text>
                        </Pressable>
                      ))}
                    </View>
                  </View>
                );
              })
            )}
          </ScrollView>

          <View style={styles.footerRow}>
            {hasAnyOffset && (
              <ActionButton
                label="重置全部机型"
                variant="destructiveSoft"
                size="sm"
                onPress={onResetAll}
              />
            )}
            <View style={{ flex: 1 }} />
            <ActionButton label="完成" variant="primary" size="sm" onPress={onClose} />
          </View>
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
  card: {
    width: '100%', maxWidth: 540, maxHeight: '86%', borderRadius: DesignTokens.radius.xxl,
    backgroundColor: DesignTokens.surface.card, borderWidth: 1, borderColor: DesignTokens.border.card,
    padding: 16, gap: 12,
  },
  headerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 7, flexShrink: 1 },
  title: { color: DesignTokens.text.primary, fontSize: 16, fontWeight: '800' },
  closeBtn: { width: 30, height: 30, borderRadius: DesignTokens.radius.md, alignItems: 'center', justifyContent: 'center' },
  subtitle: { color: DesignTokens.text.secondary, fontSize: 12, lineHeight: 17 },
  scrollBody: { gap: 10, paddingBottom: 6 },
  emptyBox: { padding: 24, alignItems: 'center', borderRadius: DesignTokens.radius.lg, backgroundColor: DesignTokens.surface.recessed },
  emptyText: { color: DesignTokens.text.tertiary, fontSize: 12 },
  camCard: {
    padding: 12, borderRadius: DesignTokens.radius.xl, backgroundColor: DesignTokens.surface.recessed,
    borderWidth: StyleSheet.hairlineWidth, borderColor: DesignTokens.border.card, gap: 8,
  },
  camTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  camName: { color: DesignTokens.text.primary, fontSize: 13, fontWeight: '700', flexShrink: 1 },
  resetLink: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: DesignTokens.radius.pill, backgroundColor: DesignTokens.surface.elevated },
  resetLinkText: { color: DesignTokens.text.warm, fontSize: 11, fontWeight: '700' },
  statRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 },
  statText: { color: DesignTokens.text.secondary, fontSize: 11, fontVariant: ['tabular-nums'] },
  quickRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 5 },
  chip: {
    height: 28, paddingHorizontal: 9, borderRadius: DesignTokens.radius.pill,
    backgroundColor: DesignTokens.surface.elevated, borderWidth: 1, borderColor: DesignTokens.border.interactive,
    alignItems: 'center', justifyContent: 'center',
  },
  chipActive: { backgroundColor: 'rgba(255,179,71,0.2)', borderColor: DesignTokens.text.warm },
  chipText: { color: DesignTokens.text.secondary, fontSize: 11, fontWeight: '700', fontVariant: ['tabular-nums'] },
  chipTextActive: { color: DesignTokens.text.warm },
  fineRow: { flexDirection: 'row', gap: 6 },
  fineBtn: {
    flex: 1, height: 30, borderRadius: DesignTokens.radius.md, backgroundColor: DesignTokens.surface.elevated,
    borderWidth: StyleSheet.hairlineWidth, borderColor: DesignTokens.border.interactive, alignItems: 'center', justifyContent: 'center',
  },
  fineBtnText: { color: DesignTokens.text.primary, fontSize: 11, fontWeight: '700', fontVariant: ['tabular-nums'] },
  footerRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingTop: 4 },
  pressed: { opacity: DesignTokens.interactive.pressedOpacity, transform: [{ scale: DesignTokens.interactive.pressedScale }] },
});
