/**
 * Mac / 宽屏工作台底部宽幅「磁性波形时间轴」（MagneticWaveformTimeline）：
 * - 拍摄密度波形柱 + 多轨并发彩色泳道；
 * - 类似 Final Cut Pro 的指针悬停掠过预演（Hover Skimming）+ 水平拖拽/滚轮搓动推进；
 * - 五模式胶囊（1..5 快捷键提示）+ 时间窗预设 + 0.5x~4x 巡游倍速与手势恢复入口。
 */
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import React, { useMemo, useRef, useState } from 'react';
import {
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type GestureResponderEvent,
} from 'react-native';

import { InfoBadge, LiquidGlassSurface } from '@/components/ui';
import { computeMinTouchHitSlop, DesignTokens } from '@/constants/designTokens';
import { formatRichTourMoment } from '@/lib/photo-map-tour/placeTimeFormatter';
import type {
  PhotoMapBrowseMode,
  TrackLane,
} from '@/lib/photo-map-tour/types';

import { TourPlaybackTransportBar } from './TourPlaybackTransportBar';
import {
  BROWSE_MODE_META,
  CRUISE_SPEED_STEPS,
  FINITE_WINDOW_OPTIONS,
  type CruiseSpeedMultiplier,
} from './tourViewHelpers';
import type { TourNarrativeMeta } from './usePhotoMapTourController';

export interface WaveformBucketItem {
  startMs: number;
  endMs: number;
  count: number;
  missingCount: number;
  laneIds: string[];
}

export interface MagneticWaveformTimelineProps {
  bottomInset: number;
  leftOffset: number;
  rightOffset: number;
  browseMode: PhotoMapBrowseMode;
  tMinMs: number;
  tMaxMs: number;
  cursorMs: number;
  windowStartMs: number;
  windowEndMs: number;
  windowSpanMs: number;
  buckets: readonly WaveformBucketItem[];
  lanes: readonly TrackLane[];
  soloLaneId: string | null;
  missingCount: number;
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
  onStepPhoto: (delta: -1 | 1) => void;
  onStepStay: (delta: -1 | 1) => void;
  onSelectWindowSpan: (spanMs: number) => void;
  onStepWindowWidth: (direction: 'narrow' | 'widen') => void;
  onToggleCruisePlay: () => void;
  onResumeCruise: () => void;
  onSelectCruiseSpeed: (speed: CruiseSpeedMultiplier) => void;
  onOpenMissingDrawer: () => void;
}

const HIT_SLOP_28 = computeMinTouchHitSlop(28, 34);

export function MagneticWaveformTimeline({
  bottomInset, leftOffset, rightOffset, browseMode, tMinMs, tMaxMs,
  cursorMs, windowStartMs, windowEndMs, windowSpanMs, buckets, lanes,
  soloLaneId, missingCount, narrativeMeta, isPlayingCruise, isFinishedCruise,
  cruiseSpeed, cruiseProgress, elapsedCruiseDurationMs, totalCruiseDurationMs,
  stationTickRatios, interruptedByGesture, onSwitchMode, onScrubTimeMs,
  onSeekCruiseProgress, onSeekSingleRatio, onStepPhoto, onStepStay,
  onSelectWindowSpan, onStepWindowWidth, onToggleCruisePlay, onResumeCruise,
  onSelectCruiseSpeed, onOpenMissingDrawer,
}: MagneticWaveformTimelineProps): React.JSX.Element {
  const barWidthRef = useRef(640);
  const [hoverRatio, setHoverRatio] = useState<number | null>(null);

  const totalSpan = Math.max(1, tMaxMs - tMinMs);
  const hasData = buckets.length > 0 && tMaxMs >= tMinMs;
  const maxBucketCount = useMemo(
    () => Math.max(1, ...buckets.map((b) => b.count)),
    [buckets],
  );

  const cursorRatio = hasData ? Math.min(1, Math.max(0, (cursorMs - tMinMs) / totalSpan)) : 0;
  const winStartRatio = hasData ? Math.min(1, Math.max(0, (windowStartMs - tMinMs) / totalSpan)) : 0;
  const winWidthRatio = hasData
    ? Math.min(1 - winStartRatio, Math.max(0.015, (windowEndMs - windowStartMs) / totalSpan))
    : 1;

  const hoverTimeMs = hoverRatio !== null ? Math.round(tMinMs + hoverRatio * totalSpan) : null;

  const scrubFromLocationX = (x: number) => {
    if (!hasData) return;
    const ratio = Math.min(1, Math.max(0, x / Math.max(60, barWidthRef.current)));
    onScrubTimeMs(tMinMs + ratio * totalSpan, true);
  };

  const handleResponder = (ev: GestureResponderEvent) => {
    scrubFromLocationX(ev.nativeEvent.locationX);
  };

  const tap = () => {
    if (Platform.OS !== 'web') void Haptics.selectionAsync();
  };

  const webPointerProps = Platform.OS === 'web'
    ? ({
        onPointerMove: (e: { nativeEvent?: { offsetX?: number } }) => {
          const ox = e?.nativeEvent?.offsetX;
          if (typeof ox === 'number') {
            setHoverRatio(Math.min(1, Math.max(0, ox / Math.max(60, barWidthRef.current))));
          }
        },
        onPointerLeave: () => setHoverRatio(null),
        onWheel: (e: { deltaX?: number; deltaY?: number; shiftKey?: boolean }) => {
          if (!hasData) return;
          const dx = e.deltaX || 0;
          const dy = e.deltaY || 0;
          if (e.shiftKey && Math.abs(dy) > 4) {
            onStepWindowWidth(dy < 0 ? 'narrow' : 'widen');
            return;
          }
          const delta = Math.abs(dx) >= Math.abs(dy) ? dx : dy;
          if (Math.abs(delta) > 0.5) {
            const step = totalSpan * 0.0018 * delta;
            onScrubTimeMs(cursorMs + step, true);
          }
        },
      } as Record<string, unknown>)
    : {};

  return (
    <View
      pointerEvents="box-none"
      style={[
        styles.wrap,
        {
          bottom: Math.max(10, bottomInset + 6),
          left: leftOffset,
          right: rightOffset,
        },
      ]}
    >
      <LiquidGlassSurface overlapsPhoto borderRadius={18} style={styles.container}>
        {/* 顶栏：五模式切换胶囊 + 窗口预设 + 巡游播放/倍速 + 无位置刻度 */}
        <View style={styles.topBar}>
          <View accessibilityRole="tablist" style={styles.modeGroup}>
            {BROWSE_MODE_META.map((m) => {
              const selected = browseMode === m.id;
              return (
                <Pressable
                  key={m.id}
                  onPress={() => { tap(); onSwitchMode(m.id); }}
                  hitSlop={HIT_SLOP_28}
                  accessibilityRole="tab"
                  accessibilityState={{ selected }}
                  style={({ pressed }) => [
                    styles.modePill,
                    selected && styles.modePillActive,
                    pressed && styles.pressed,
                  ]}
                >
                  <Text style={[styles.modeText, selected && styles.modeTextActive]}>
                    {m.shortLabel}
                  </Text>
                  <Text style={styles.modeKey}>{m.keyHint}</Text>
                </Pressable>
              );
            })}
          </View>

          <View style={styles.centerMeta}>
            {hoverTimeMs !== null ? (
              <InfoBadge
                label={`掠过预演 · ${formatRichTourMoment(hoverTimeMs).fullNarrative}`}
                tone="warm"
                size="xs"
                mono
              />
            ) : (
              <View style={styles.narrativeCenterRow}>
                <InfoBadge
                  label={narrativeMeta.actionBadge}
                  tone={narrativeMeta.actionTone}
                  size="xs"
                />
                <Text numberOfLines={1} style={styles.dateSpanText}>
                  {narrativeMeta.timePrimary}
                </Text>
                <Text numberOfLines={1} style={styles.placeSpanText}>
                  📍 {narrativeMeta.locationPrimary}
                </Text>
                {narrativeMeta.stationOrderLabel ? (
                  <Text numberOfLines={1} style={styles.orderSpanText}>
                    {narrativeMeta.stationOrderLabel} · {narrativeMeta.photoOrderLabel}
                  </Text>
                ) : null}
              </View>
            )}
          </View>

          <View style={styles.rightControls}>
            {interruptedByGesture && (
              <Pressable
                onPress={() => { tap(); onResumeCruise(); }}
                hitSlop={HIT_SLOP_28}
                accessibilityRole="button"
                style={({ pressed }) => [styles.resumePill, pressed && styles.pressed]}
              >
                <Ionicons name="play" size={12} color={DesignTokens.text.onBright} />
                <Text style={styles.resumeText}>继续巡游</Text>
              </Pressable>
            )}

            <View style={styles.windowGroup}>
              {FINITE_WINDOW_OPTIONS.map((opt) => {
                const active =
                  browseMode === 'window' &&
                  (!Number.isFinite(opt.spanMs)
                    ? !Number.isFinite(windowSpanMs)
                    : Math.abs(windowSpanMs - opt.spanMs) < opt.spanMs * 0.25);
                return (
                  <Pressable
                    key={opt.label}
                    onPress={() => { tap(); onSelectWindowSpan(opt.spanMs); }}
                    hitSlop={HIT_SLOP_28}
                    accessibilityRole="button"
                    style={({ pressed }) => [
                      styles.winChip,
                      active && styles.winChipActive,
                      pressed && styles.pressed,
                    ]}
                  >
                    <Text style={[styles.winChipText, active && styles.winChipTextActive]}>
                      {opt.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            <Pressable
              onPress={() => { tap(); onToggleCruisePlay(); }}
              hitSlop={HIT_SLOP_28}
              accessibilityRole="button"
              accessibilityLabel={isPlayingCruise ? '暂停巡游 (Space)' : '启动巡游 (Space)'}
              style={({ pressed }) => [styles.playBtn, pressed && styles.pressed]}
            >
              <Ionicons
                name={isPlayingCruise ? 'pause' : 'play'}
                size={13}
                color={DesignTokens.text.onBright}
              />
            </Pressable>

            {CRUISE_SPEED_STEPS.map((spd) => {
              const active = cruiseSpeed === spd;
              return (
                <Pressable
                  key={spd}
                  onPress={() => { tap(); onSelectCruiseSpeed(spd); }}
                  hitSlop={HIT_SLOP_28}
                  accessibilityRole="button"
                  style={({ pressed }) => [
                    styles.winChip,
                    active && styles.winChipActive,
                    pressed && styles.pressed,
                  ]}
                >
                  <Text style={[styles.winChipText, active && styles.winChipTextActive]}>{spd}x</Text>
                </Pressable>
              );
            })}

            {missingCount > 0 && (
              <Pressable
                onPress={() => { tap(); onOpenMissingDrawer(); }}
                hitSlop={HIT_SLOP_28}
                accessibilityRole="button"
                style={({ pressed }) => [styles.missingChip, pressed && styles.pressed]}
              >
                <Ionicons name="film-outline" size={12} color={DesignTokens.text.secondary} />
                <Text style={styles.winChipText}>无位置 {missingCount}</Text>
              </Pressable>
            )}
          </View>
        </View>

        {(browseMode === 'cruise' || browseMode === 'single') && (
          <TourPlaybackTransportBar
            mode={browseMode === 'cruise' ? 'cruise' : 'single'}
            compact
            progress01={
              browseMode === 'cruise'
                ? cruiseProgress
                : narrativeMeta.totalPhotoCount > 1
                  ? narrativeMeta.activePhotoIndex / (narrativeMeta.totalPhotoCount - 1)
                  : 0
            }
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
        )}

        {/* 下半区：磁性拍摄密度波形柱 + 多轨彩色并发泳道 */}
        <View
          {...webPointerProps}
          onLayout={(e) => { barWidthRef.current = e.nativeEvent.layout.width; }}
          onStartShouldSetResponder={() => true}
          onMoveShouldSetResponder={() => true}
          onResponderGrant={handleResponder}
          onResponderMove={handleResponder}
          style={styles.waveformCanvas}
        >
          <View
            pointerEvents="none"
            style={[
              styles.activeWindowOverlay,
              { left: `${winStartRatio * 100}%`, width: `${winWidthRatio * 100}%` },
            ]}
          />

          <View pointerEvents="none" style={styles.barsRow}>
            {buckets.map((b, idx) => {
              const hRatio = b.count > 0 ? Math.max(0.18, b.count / maxBucketCount) : 0.06;
              return (
                <View key={`${b.startMs}-${idx}`} style={styles.barSlot}>
                  <View
                    style={[
                      styles.densityBar,
                      {
                        height: `${Math.round(hRatio * 100)}%`,
                        backgroundColor:
                          b.count > 0 ? 'rgba(77,163,255,0.68)' : 'rgba(148,163,184,0.14)',
                      },
                    ]}
                  />
                  {b.missingCount > 0 && <View style={styles.missingTick} />}
                </View>
              );
            })}
          </View>

          <View pointerEvents="none" style={styles.swimlanesArea}>
            {lanes.slice(0, 4).map((lane, idx) => {
              const lStart = Math.min(1, Math.max(0, (lane.startMs - tMinMs) / totalSpan));
              const lWidth = Math.min(1 - lStart, Math.max(0.015, (lane.endMs - lane.startMs) / totalSpan));
              return (
                <View
                  key={lane.id}
                  style={[
                    styles.laneStrip,
                    {
                      top: idx * 4,
                      left: `${lStart * 100}%`,
                      width: `${lWidth * 100}%`,
                      backgroundColor: lane.colorToken,
                      opacity: soloLaneId && soloLaneId !== lane.id ? 0.22 : 0.9,
                    },
                  ]}
                />
              );
            })}
          </View>

          {hoverRatio !== null && (
            <View
              pointerEvents="none"
              style={[styles.skimLine, { left: `${hoverRatio * 100}%` }]}
            />
          )}

          <View
            pointerEvents="none"
            style={[styles.playheadLine, { left: `${cursorRatio * 100}%` }]}
          />
        </View>
      </LiquidGlassSurface>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { position: 'absolute', zIndex: 35 },
  container: { paddingHorizontal: 12, paddingVertical: 9, gap: 8 },
  topBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 },
  modeGroup: {
    flexDirection: 'row', backgroundColor: 'rgba(20,23,31,0.82)',
    borderRadius: DesignTokens.radius.lg, padding: 2, gap: 2,
  },
  modePill: {
    flexDirection: 'row', alignItems: 'center', gap: 4, height: 26,
    paddingHorizontal: 9, borderRadius: DesignTokens.radius.md,
  },
  modePillActive: {
    backgroundColor: DesignTokens.surface.elevated,
    borderWidth: StyleSheet.hairlineWidth, borderColor: DesignTokens.text.accent,
  },
  modeText: { color: DesignTokens.text.secondary, fontSize: 11, fontWeight: '700' },
  modeTextActive: { color: DesignTokens.text.accent },
  modeKey: { color: DesignTokens.text.tertiary, fontSize: 9, fontWeight: '700' },
  centerMeta: { flex: 1, alignItems: 'center', minWidth: 180 },
  narrativeCenterRow: { flexDirection: 'row', alignItems: 'center', gap: 7, maxWidth: '100%' },
  dateSpanText: { color: DesignTokens.text.primary, fontSize: 12, fontWeight: '700', fontVariant: ['tabular-nums'], flexShrink: 1 },
  placeSpanText: { color: DesignTokens.text.secondary, fontSize: 11.5, fontWeight: '600', flexShrink: 1 },
  orderSpanText: { color: DesignTokens.text.tertiary, fontSize: 10.5, fontWeight: '700', fontVariant: ['tabular-nums'] },
  rightControls: { flexDirection: 'row', alignItems: 'center', gap: 5, flexWrap: 'wrap' },
  resumePill: {
    flexDirection: 'row', alignItems: 'center', gap: 4, height: 26, paddingHorizontal: 10,
    borderRadius: DesignTokens.radius.pill, backgroundColor: DesignTokens.interactive.primaryBg,
  },
  resumeText: { color: DesignTokens.text.onBright, fontSize: 11, fontWeight: '800' },
  windowGroup: { flexDirection: 'row', gap: 3 },
  winChip: {
    height: 24, paddingHorizontal: 7, borderRadius: DesignTokens.radius.pill,
    backgroundColor: 'rgba(30,35,48,0.8)', borderWidth: StyleSheet.hairlineWidth, borderColor: DesignTokens.border.interactive,
    alignItems: 'center', justifyContent: 'center',
  },
  winChipActive: { backgroundColor: 'rgba(77,163,255,0.2)', borderColor: DesignTokens.text.accent },
  winChipText: { color: DesignTokens.text.secondary, fontSize: 10, fontWeight: '700' },
  winChipTextActive: { color: DesignTokens.text.accent },
  playBtn: {
    width: 28, height: 26, borderRadius: DesignTokens.radius.pill,
    backgroundColor: DesignTokens.interactive.primaryBg, alignItems: 'center', justifyContent: 'center',
  },
  missingChip: {
    flexDirection: 'row', alignItems: 'center', gap: 4, height: 24, paddingHorizontal: 8,
    borderRadius: DesignTokens.radius.pill, backgroundColor: 'rgba(36,41,54,0.76)',
    borderWidth: StyleSheet.hairlineWidth, borderColor: DesignTokens.border.interactive,
  },
  waveformCanvas: {
    height: 52, borderRadius: DesignTokens.radius.md, backgroundColor: 'rgba(15,18,26,0.9)',
    borderWidth: StyleSheet.hairlineWidth, borderColor: 'rgba(255,255,255,0.12)', overflow: 'hidden', justifyContent: 'space-between', paddingVertical: 4,
  },
  activeWindowOverlay: {
    position: 'absolute', top: 0, bottom: 0, backgroundColor: 'rgba(77,163,255,0.14)',
    borderLeftWidth: 1, borderRightWidth: 1, borderColor: 'rgba(77,163,255,0.48)',
  },
  barsRow: { flex: 1, flexDirection: 'row', alignItems: 'flex-end', paddingHorizontal: 4, gap: 2 },
  barSlot: { flex: 1, height: '100%', justifyContent: 'flex-end', alignItems: 'center' },
  densityBar: { width: '100%', borderRadius: 1.5, minHeight: 2 },
  missingTick: { width: 3, height: 3, borderRadius: 1.5, backgroundColor: DesignTokens.text.warm, marginTop: 1 },
  swimlanesArea: { height: 15, position: 'relative', marginTop: 3 },
  laneStrip: { position: 'absolute', height: 2.5, borderRadius: 1.5 },
  skimLine: { position: 'absolute', top: 0, bottom: 0, width: 1.5, backgroundColor: DesignTokens.text.warm },
  playheadLine: { position: 'absolute', top: 0, bottom: 0, width: 2.5, backgroundColor: '#FFFFFF' },
  pressed: { opacity: DesignTokens.interactive.pressedOpacity, transform: [{ scale: DesignTokens.interactive.pressedScale }] },
});
