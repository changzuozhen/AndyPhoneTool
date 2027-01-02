/**
 * 紧凑端与平板端底部悬浮玻璃驾驶舱（PhotoMapBottomDock）：
 * - 五模式切换（single / window / album / tracks / cruise）；
 * - 双泳道并发时间轴搓动条与时间窗预设宽度调节；
 * - 巡游 0.5x/1x/2x/4x 倍速控制与手势让权后的「从此处继续巡游」恢复按钮；
 * - 可折叠胶片条与「无位置照片胶片刻度」浮层入口。
 */
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import React, { useRef, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, View, type GestureResponderEvent } from 'react-native';

import { InfoBadge, LiquidGlassSurface } from '@/components/ui';
import { computeMinTouchHitSlop, DesignTokens } from '@/constants/designTokens';
import type { GeoTourPoint, PhotoMapBrowseMode, TrackLane } from '@/lib/photo-map-tour/types';

import { TourPlaybackTransportBar } from './TourPlaybackTransportBar';
import {
  BROWSE_MODE_META, FINITE_WINDOW_OPTIONS, resolvePointThumbUri, type CruiseSpeedMultiplier,
} from './tourViewHelpers';
import type { TourNarrativeMeta } from './usePhotoMapTourController';

export interface PhotoMapBottomDockProps {
  bottomInset: number;
  browseMode: PhotoMapBrowseMode;
  tMinMs: number;
  tMaxMs: number;
  cursorMs: number;
  windowStartMs: number;
  windowEndMs: number;
  windowSpanMs: number;
  points: readonly GeoTourPoint[];
  missingCount: number;
  lanes: readonly TrackLane[];
  primaryLaneId: string;
  soloLaneId: string | null;
  focusedAssetId: string | null;
  filmstripExpanded: boolean;
  narrativeMeta: TourNarrativeMeta;
  isPlayingCruise: boolean;
  isFinishedCruise: boolean;
  cruiseSpeed: CruiseSpeedMultiplier;
  cruiseProgress: number;
  elapsedCruiseDurationMs: number;
  totalCruiseDurationMs: number;
  stationTickRatios: readonly number[];
  interruptedByGesture: boolean;
  onSwitchMode: (mode: PhotoMapBrowseMode) => void;
  onScrubTimeMs: (nextMs: number, syncCamera?: boolean) => void;
  onSeekCruiseProgress: (ratio: number, isDragging: boolean) => void;
  onSeekSingleRatio: (ratio: number, isDragging: boolean) => void;
  onSelectWindowSpan: (spanMs: number) => void;
  onToggleSoloLane: (laneId: string | null) => void;
  onSelectPoint: (point: GeoTourPoint) => void;
  onStepPhoto: (delta: -1 | 1) => void;
  onStepStay: (delta: -1 | 1) => void;
  onToggleFilmstrip: () => void;
  onToggleCruisePlay: () => void;
  onResumeCruise: () => void;
  onSelectCruiseSpeed: (speed: CruiseSpeedMultiplier) => void;
  onOpenMissingDrawer: () => void;
}

const HIT_SLOP_30 = computeMinTouchHitSlop(30, 36);

export function PhotoMapBottomDock({
  bottomInset, browseMode, tMinMs, tMaxMs, cursorMs, windowStartMs, windowEndMs, windowSpanMs,
  points, missingCount, lanes, primaryLaneId, soloLaneId, focusedAssetId, filmstripExpanded,
  narrativeMeta, isPlayingCruise, isFinishedCruise, cruiseSpeed, cruiseProgress,
  elapsedCruiseDurationMs, totalCruiseDurationMs, stationTickRatios, interruptedByGesture,
  onSwitchMode, onScrubTimeMs, onSeekCruiseProgress, onSeekSingleRatio, onSelectWindowSpan,
  onToggleSoloLane, onSelectPoint, onStepPhoto, onStepStay, onToggleFilmstrip,
  onToggleCruisePlay, onResumeCruise, onSelectCruiseSpeed, onOpenMissingDrawer,
}: PhotoMapBottomDockProps): React.JSX.Element {
  const trackWidthRef = useRef(280);
  const [failedThumbs, setFailedThumbs] = useState<Record<string, true>>({});

  const totalSpan = Math.max(1, tMaxMs - tMinMs);
  const cursorRatio = points.length > 0 ? Math.min(1, Math.max(0, (cursorMs - tMinMs) / totalSpan)) : 0;
  const winStartRatio = points.length > 0 ? Math.min(1, Math.max(0, (windowStartMs - tMinMs) / totalSpan)) : 0;
  const winWidthRatio = points.length > 0
    ? Math.min(1 - winStartRatio, Math.max(0.025, (windowEndMs - windowStartMs) / totalSpan))
    : 1;
  const singleProgress01 =
    narrativeMeta.totalPhotoCount > 1
      ? narrativeMeta.activePhotoIndex / (narrativeMeta.totalPhotoCount - 1)
      : 0;

  const handleTrackTouch = (ev: GestureResponderEvent) => {
    if (points.length === 0) return;
    const x = ev.nativeEvent.locationX;
    const ratio = Math.min(1, Math.max(0, x / Math.max(40, trackWidthRef.current)));
    onScrubTimeMs(tMinMs + ratio * totalSpan, true);
  };

  const tap = () => {
    if (Platform.OS !== 'web') void Haptics.selectionAsync();
  };

  const filmPoints = points.filter(
    (p) => p.effectiveTimeMs >= windowStartMs && p.effectiveTimeMs <= windowEndMs,
  );
  const visibleFilmPoints = (filmPoints.length > 0 ? filmPoints : points).slice(0, 36);

  return (
    <View
      pointerEvents="box-none"
      style={[styles.wrap, { bottom: Math.max(10, bottomInset + 6) }]}
    >
      {interruptedByGesture && (
        <LiquidGlassSurface overlapsPhoto borderRadius={DesignTokens.radius.pill} style={styles.resumeFloat}>
          <Pressable
            onPress={() => { tap(); onResumeCruise(); }}
            hitSlop={HIT_SLOP_30}
            accessibilityRole="button"
            accessibilityLabel="从此处继续自动巡游"
            style={({ pressed }) => [styles.resumeBtn, pressed && styles.pressed]}
          >
            <Ionicons name="play" size={14} color={DesignTokens.text.onBright} />
            <Text style={styles.resumeBtnText}>从此处继续巡游</Text>
          </Pressable>
        </LiquidGlassSurface>
      )}

      <LiquidGlassSurface overlapsPhoto borderRadius={20} style={styles.dock}>
        {/* 双行时空叙事头栏：明确展示拍摄日期/星期/时段/时刻 + 完整地理位置 + 站/张序号 */}
        <View style={styles.narrativeBlock}>
          <View style={styles.headerRow}>
            <View style={styles.timeMetaRow}>
              <Ionicons name="time-outline" size={13} color={DesignTokens.text.accent} />
              <Text numberOfLines={1} style={styles.dateText}>
                {narrativeMeta.timePrimary}
              </Text>
              {(narrativeMeta.stationOrderLabel || narrativeMeta.photoOrderLabel) && (
                <View pointerEvents="none" style={styles.orderChip}>
                  <Text style={styles.orderChipText}>
                    {[narrativeMeta.stationOrderLabel, narrativeMeta.photoOrderLabel]
                      .filter(Boolean)
                      .join(' · ')}
                  </Text>
                </View>
              )}
            </View>

            <View style={styles.rightTools}>
              {missingCount > 0 && (
                <Pressable
                  onPress={() => { tap(); onOpenMissingDrawer(); }}
                  hitSlop={HIT_SLOP_30}
                  accessibilityRole="button"
                  accessibilityLabel={`查看 ${missingCount} 张无位置照片`}
                  style={({ pressed }) => [styles.missingPill, pressed && styles.pressed]}
                >
                  <Ionicons name="film-outline" size={12} color={DesignTokens.text.secondary} />
                  <Text style={styles.missingPillText}>无位置 {missingCount}</Text>
                </Pressable>
              )}

              <Pressable
                onPress={() => { tap(); onToggleFilmstrip(); }}
                hitSlop={HIT_SLOP_30}
                accessibilityRole="button"
                accessibilityLabel={filmstripExpanded ? '收起胶片条' : '展开胶片条'}
                style={({ pressed }) => [styles.iconToggle, pressed && styles.pressed]}
              >
                <Ionicons
                  name={filmstripExpanded ? 'chevron-down' : 'images-outline'}
                  size={14}
                  color={filmstripExpanded ? DesignTokens.text.accent : DesignTokens.text.secondary}
                />
              </Pressable>
            </View>
          </View>

          <View style={styles.locationRow}>
            <InfoBadge
              label={narrativeMeta.actionBadge}
              tone={narrativeMeta.actionTone}
              size="xs"
            />
            <Ionicons name="location-sharp" size={12} color={DesignTokens.text.warm} />
            <Text numberOfLines={1} style={styles.locationText}>
              {narrativeMeta.locationPrimary}
            </Text>
            {narrativeMeta.staySummary &&
              narrativeMeta.staySummary !== narrativeMeta.actionBadge && (
                <Text numberOfLines={1} style={styles.staySummaryText}>
                  · {narrativeMeta.staySummary}
                </Text>
              )}
          </View>
        </View>

        {/* 中区：按模式展示窗口预设 / 轨道独奏开关 / 巡游倍速控制 */}
        {browseMode === 'window' && (
          <View style={styles.subControlRow}>
            <Text style={styles.subLabel}>时间窗</Text>
            {FINITE_WINDOW_OPTIONS.map((opt) => {
              const active =
                !Number.isFinite(opt.spanMs)
                  ? !Number.isFinite(windowSpanMs)
                  : Math.abs(windowSpanMs - opt.spanMs) < opt.spanMs * 0.25;
              return (
                <Pressable
                  key={opt.label}
                  onPress={() => { tap(); onSelectWindowSpan(opt.spanMs); }}
                  hitSlop={HIT_SLOP_30}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  style={({ pressed }) => [
                    styles.miniChip,
                    active && styles.miniChipActive,
                    pressed && styles.pressed,
                  ]}
                >
                  <Text style={[styles.miniChipText, active && styles.miniChipTextActive]}>
                    {opt.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        )}

        {browseMode === 'tracks' && lanes.length > 0 && (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.subControlRow}>
            <Pressable
              onPress={() => { tap(); onToggleSoloLane(null); }}
              hitSlop={HIT_SLOP_30}
              accessibilityRole="button"
              style={({ pressed }) => [
                styles.miniChip,
                soloLaneId === null && styles.miniChipActive,
                pressed && styles.pressed,
              ]}
            >
              <Text style={[styles.miniChipText, soloLaneId === null && styles.miniChipTextActive]}>
                全部并发轨 ({lanes.length})
              </Text>
            </Pressable>
            {lanes.map((lane) => {
              const active = soloLaneId === lane.id;
              return (
                <Pressable
                  key={lane.id}
                  onPress={() => { tap(); onToggleSoloLane(active ? null : lane.id); }}
                  hitSlop={HIT_SLOP_30}
                  accessibilityRole="button"
                  style={({ pressed }) => [
                    styles.miniChip,
                    active && { borderColor: lane.colorToken, backgroundColor: 'rgba(255,255,255,0.12)' },
                    pressed && styles.pressed,
                  ]}
                >
                  <View pointerEvents="none" style={[styles.laneDot, { backgroundColor: lane.colorToken }]} />
                  <Text style={[styles.miniChipText, active && { color: DesignTokens.text.primary }]}>
                    {lane.label}{lane.id === primaryLaneId ? '·主' : ''} ({lane.pointCount})
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
        )}

        {browseMode === 'cruise' || browseMode === 'single' ? (
          <TourPlaybackTransportBar
            mode={browseMode === 'cruise' ? 'cruise' : 'single'}
            compact
            progress01={browseMode === 'cruise' ? cruiseProgress : singleProgress01}
            isPlaying={browseMode === 'cruise' ? isPlayingCruise : false}
            isFinished={browseMode === 'cruise' ? isFinishedCruise : false}
            elapsedPlaybackMs={elapsedCruiseDurationMs}
            totalPlaybackMs={totalCruiseDurationMs}
            stationTickRatios={browseMode === 'cruise' ? stationTickRatios : []}
            activePhotoIndex1={narrativeMeta.activePhotoIndex + 1}
            totalPhotoCount={narrativeMeta.totalPhotoCount}
            cruiseSpeed={cruiseSpeed}
            onSeekProgress={browseMode === 'cruise' ? onSeekCruiseProgress : onSeekSingleRatio}
            onTogglePlay={onToggleCruisePlay}
            onStepPhoto={onStepPhoto}
            onStepStay={onStepStay}
            onSelectSpeed={browseMode === 'cruise' ? onSelectCruiseSpeed : undefined}
          />
        ) : (
          <View style={styles.timelineRow}>
            <View
              onLayout={(e) => { trackWidthRef.current = e.nativeEvent.layout.width; }}
              onStartShouldSetResponder={() => true}
              onMoveShouldSetResponder={() => true}
              onResponderGrant={handleTrackTouch}
              onResponderMove={handleTrackTouch}
              style={styles.scrubTrack}
            >
              <View
                pointerEvents="none"
                style={[
                  styles.windowBand,
                  { left: `${winStartRatio * 100}%`, width: `${winWidthRatio * 100}%` },
                ]}
              />
              {lanes.slice(0, 3).map((lane, idx) => {
                const lStart = Math.min(1, Math.max(0, (lane.startMs - tMinMs) / totalSpan));
                const lWidth = Math.min(1 - lStart, Math.max(0.03, (lane.endMs - lane.startMs) / totalSpan));
                return (
                  <View
                    key={lane.id}
                    pointerEvents="none"
                    style={[
                      styles.swimlaneBar,
                      {
                        top: 6 + idx * 7,
                        left: `${lStart * 100}%`,
                        width: `${lWidth * 100}%`,
                        backgroundColor: lane.colorToken,
                        opacity: soloLaneId && soloLaneId !== lane.id ? 0.25 : 0.88,
                      },
                    ]}
                  />
                );
              })}
              <View
                pointerEvents="none"
                style={[styles.playhead, { left: `${cursorRatio * 100}%` }]}
              />
            </View>

            <Pressable
              onPress={() => { tap(); onToggleCruisePlay(); }}
              hitSlop={HIT_SLOP_30}
              accessibilityRole="button"
              accessibilityLabel="启动巡游播放"
              style={({ pressed }) => [styles.playPill, pressed && styles.pressed]}
            >
              <Ionicons name="play" size={12} color={DesignTokens.text.onBright} />
              <Text style={styles.playPillText}>巡游</Text>
            </Pressable>
          </View>
        )}

        {/* 可折叠胶片条 */}
        {filmstripExpanded && visibleFilmPoints.length > 0 && (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.filmRow}
          >
            {visibleFilmPoints.map((pt) => {
              const uri = resolvePointThumbUri(pt);
              const selected = pt.assetId === focusedAssetId;
              const isInterp = pt.coordSource !== 'exif';
              return (
                <Pressable
                  key={pt.assetId}
                  onPress={() => { tap(); onSelectPoint(pt); }}
                  accessibilityRole="button"
                  accessibilityLabel={pt.placeLabel ?? pt.filename}
                  style={({ pressed }) => [
                    styles.filmThumb,
                    selected && styles.filmThumbActive,
                    isInterp && { borderStyle: 'dashed' },
                    pressed && styles.pressed,
                  ]}
                >
                  {uri && !failedThumbs[pt.assetId] ? (
                    <Image
                      source={{ uri }}
                      style={styles.filmImg}
                      contentFit="cover"
                      onError={() => setFailedThumbs((m) => ({ ...m, [pt.assetId]: true }))}
                    />
                  ) : (
                    <View style={styles.filmFallback}>
                      <Ionicons name="image-outline" size={14} color={DesignTokens.text.tertiary} />
                    </View>
                  )}
                  {isInterp && (
                    <View pointerEvents="none" style={styles.filmMicroBadge}>
                      <Text style={styles.filmMicroText}>⏱</Text>
                    </View>
                  )}
                </Pressable>
              );
            })}
          </ScrollView>
        )}

        {/* 底行：五套浏览模式切换胶囊 */}
        <View accessibilityRole="tablist" style={styles.modeBar}>
          {BROWSE_MODE_META.map((item) => {
            const selected = browseMode === item.id;
            return (
              <Pressable
                key={item.id}
                onPress={() => { tap(); onSwitchMode(item.id); }}
                hitSlop={HIT_SLOP_30}
                accessibilityRole="tab"
                accessibilityState={{ selected }}
                style={({ pressed }) => [
                  styles.modeTab,
                  selected && styles.modeTabActive,
                  pressed && styles.pressed,
                ]}
              >
                <Text style={[styles.modeTabText, selected && styles.modeTabTextActive]}>
                  {item.shortLabel}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </LiquidGlassSurface>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { position: 'absolute', left: 12, right: 12, zIndex: 35, alignItems: 'center', gap: 8 },
  resumeFloat: { paddingHorizontal: 4, paddingVertical: 4 },
  resumeBtn: {
    flexDirection: 'row', alignItems: 'center', gap: 6, height: 32, paddingHorizontal: 14,
    borderRadius: DesignTokens.radius.pill, backgroundColor: DesignTokens.interactive.primaryBg,
  },
  resumeBtnText: { color: DesignTokens.text.onBright, fontSize: 12, fontWeight: '800' },
  dock: { width: '100%', maxWidth: 680, paddingHorizontal: 12, paddingVertical: 10, gap: 7 },
  narrativeBlock: { gap: 4 },
  headerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  timeMetaRow: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 6, minWidth: 0 },
  dateText: { flexShrink: 1, color: DesignTokens.text.primary, fontSize: 12.5, fontWeight: '800', fontVariant: ['tabular-nums'] },
  orderChip: {
    paddingHorizontal: 6, paddingVertical: 1.5, borderRadius: DesignTokens.radius.pill,
    backgroundColor: 'rgba(36,41,54,0.82)', borderWidth: StyleSheet.hairlineWidth, borderColor: DesignTokens.border.interactive,
  },
  orderChipText: { color: DesignTokens.text.secondary, fontSize: 10, fontWeight: '700', fontVariant: ['tabular-nums'] },
  locationRow: { flexDirection: 'row', alignItems: 'center', gap: 5, minWidth: 0 },
  locationText: { flexShrink: 1, color: DesignTokens.text.primary, fontSize: 11.5, fontWeight: '600' },
  staySummaryText: { color: DesignTokens.text.tertiary, fontSize: 11, fontVariant: ['tabular-nums'] },
  rightTools: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  missingPill: {
    flexDirection: 'row', alignItems: 'center', gap: 4, height: 26, paddingHorizontal: 8,
    borderRadius: DesignTokens.radius.pill, backgroundColor: 'rgba(36,41,54,0.75)',
    borderWidth: StyleSheet.hairlineWidth, borderColor: DesignTokens.border.interactive,
  },
  missingPillText: { color: DesignTokens.text.secondary, fontSize: 11, fontWeight: '600' },
  iconToggle: {
    width: 28, height: 26, borderRadius: DesignTokens.radius.md,
    alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(36,41,54,0.65)',
  },
  subControlRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  subLabel: { color: DesignTokens.text.tertiary, fontSize: 11, fontWeight: '600' },
  miniChip: {
    flexDirection: 'row', alignItems: 'center', gap: 4, height: 26, paddingHorizontal: 9,
    borderRadius: DesignTokens.radius.pill, backgroundColor: 'rgba(30,35,48,0.8)',
    borderWidth: StyleSheet.hairlineWidth, borderColor: DesignTokens.border.interactive,
  },
  miniChipActive: { backgroundColor: 'rgba(77,163,255,0.2)', borderColor: DesignTokens.text.accent },
  miniChipText: { color: DesignTokens.text.secondary, fontSize: 11, fontWeight: '700' },
  miniChipTextActive: { color: DesignTokens.text.accent },
  laneDot: { width: 6, height: 6, borderRadius: 3 },
  playPill: {
    flexDirection: 'row', alignItems: 'center', gap: 4, height: 26, paddingHorizontal: 11,
    borderRadius: DesignTokens.radius.pill, backgroundColor: DesignTokens.interactive.primaryBg,
  },
  playPillText: { color: DesignTokens.text.onBright, fontSize: 11, fontWeight: '800' },
  timelineRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  stepArrow: {
    width: 28, height: 28, borderRadius: DesignTokens.radius.md,
    backgroundColor: 'rgba(36,41,54,0.75)', alignItems: 'center', justifyContent: 'center',
  },
  scrubTrack: {
    flex: 1, height: 30, borderRadius: DesignTokens.radius.md, backgroundColor: 'rgba(20,23,31,0.86)',
    borderWidth: StyleSheet.hairlineWidth, borderColor: 'rgba(255,255,255,0.12)', overflow: 'hidden', justifyContent: 'center',
  },
  windowBand: {
    position: 'absolute', top: 0, bottom: 0, backgroundColor: 'rgba(77,163,255,0.16)',
    borderLeftWidth: 1, borderRightWidth: 1, borderColor: 'rgba(77,163,255,0.5)',
  },
  swimlaneBar: { position: 'absolute', height: 3.5, borderRadius: 2 },
  playhead: { position: 'absolute', top: 2, bottom: 2, width: 2.5, borderRadius: 1.5, backgroundColor: '#FFFFFF' },
  filmRow: { gap: 6, paddingVertical: 2 },
  filmThumb: {
    width: 44, height: 44, borderRadius: DesignTokens.radius.md, overflow: 'hidden',
    borderWidth: 1.2, borderColor: 'rgba(255,255,255,0.18)', backgroundColor: DesignTokens.surface.recessed,
  },
  filmThumbActive: { borderColor: DesignTokens.text.accent, borderWidth: 2 },
  filmImg: { width: '100%', height: '100%' },
  filmFallback: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  filmMicroBadge: {
    position: 'absolute', top: 2, right: 2, paddingHorizontal: 2,
    borderRadius: DesignTokens.radius.xs, backgroundColor: 'rgba(9,13,20,0.82)',
  },
  filmMicroText: { fontSize: 8 },
  modeBar: { flexDirection: 'row', backgroundColor: 'rgba(20,23,31,0.82)', borderRadius: DesignTokens.radius.lg, padding: 3, gap: 3 },
  modeTab: { flex: 1, height: 30, borderRadius: DesignTokens.radius.md, alignItems: 'center', justifyContent: 'center' },
  modeTabActive: { backgroundColor: DesignTokens.surface.elevated, borderWidth: StyleSheet.hairlineWidth, borderColor: DesignTokens.text.accent },
  modeTabText: { color: DesignTokens.text.secondary, fontSize: 12, fontWeight: '700' },
  modeTabTextActive: { color: DesignTokens.text.accent },
  pressed: { opacity: DesignTokens.interactive.pressedOpacity, transform: [{ scale: DesignTokens.interactive.pressedScale }] },
});
