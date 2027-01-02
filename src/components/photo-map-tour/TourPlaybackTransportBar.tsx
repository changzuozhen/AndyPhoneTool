/**
 * 相册时空巡游（Photo Map Tour）总进度条与媒体播控栏（TourPlaybackTransportBar）：
 * - cruise 模式按巡游导演总时长均匀映射（含各驻留站刻度点），展示已播/总时长与百分比；
 * - single 模式按照片序号 1..N 均匀映射，彻底避免跨年相册在日历条上被挤压；
 * - 提供完整「上一站 / 上一张 / 播放·暂停·重播 / 下一张 / 下一站」与倍速控制。
 */
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import React, { useRef } from 'react';
import {
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type GestureResponderEvent,
} from 'react-native';

import { computeMinTouchHitSlop, DesignTokens } from '@/constants/designTokens';
import { formatPlaybackClock } from '@/lib/photo-map-tour/placeTimeFormatter';

import { CRUISE_SPEED_STEPS, type CruiseSpeedMultiplier } from './tourViewHelpers';

export interface TourPlaybackTransportBarProps {
  mode: 'cruise' | 'single';
  compact?: boolean;
  progress01: number;
  isPlaying: boolean;
  isFinished?: boolean;
  elapsedPlaybackMs?: number;
  totalPlaybackMs?: number;
  stationTickRatios?: readonly number[];
  activePhotoIndex1?: number;
  totalPhotoCount?: number;
  cruiseSpeed?: CruiseSpeedMultiplier;
  onSeekProgress: (progress01: number, isDragging: boolean) => void;
  onTogglePlay: () => void;
  onStepPhoto: (delta: -1 | 1) => void;
  onStepStay: (delta: -1 | 1) => void;
  onSelectSpeed?: (speed: CruiseSpeedMultiplier) => void;
}

const HIT_SLOP_32 = computeMinTouchHitSlop(32, 34);

function tap(): void {
  if (Platform.OS !== 'web') {
    void Haptics.selectionAsync();
  }
}

export function TourPlaybackTransportBar({
  mode,
  compact = false,
  progress01,
  isPlaying,
  isFinished = false,
  elapsedPlaybackMs = 0,
  totalPlaybackMs = 0,
  stationTickRatios = [],
  activePhotoIndex1 = 1,
  totalPhotoCount = 1,
  cruiseSpeed = 1,
  onSeekProgress,
  onTogglePlay,
  onStepPhoto,
  onStepStay,
  onSelectSpeed,
}: TourPlaybackTransportBarProps): React.JSX.Element {
  const trackWidthRef = useRef(260);
  const clampedProgress = Number.isFinite(progress01)
    ? Math.min(1, Math.max(0, progress01))
    : 0;
  const speed = cruiseSpeed > 0 ? cruiseSpeed : 1;

  const leftText =
    mode === 'cruise'
      ? formatPlaybackClock(elapsedPlaybackMs / speed)
      : `第 ${Math.max(1, activePhotoIndex1)} 张`;
  const rightText =
    mode === 'cruise'
      ? `${formatPlaybackClock(totalPlaybackMs / speed)} · ${Math.round(clampedProgress * 100)}%`
      : `共 ${Math.max(1, totalPhotoCount)} 张`;

  const emitSeek = (ev: GestureResponderEvent, dragging: boolean) => {
    const x = ev.nativeEvent.locationX;
    const ratio = Math.min(1, Math.max(0, x / Math.max(40, trackWidthRef.current)));
    onSeekProgress(ratio, dragging);
  };

  const playLabel = isPlaying ? '暂停' : isFinished ? '重播' : mode === 'cruise' ? '巡游' : '播放';
  const playIcon: keyof typeof Ionicons.glyphMap = isPlaying
    ? 'pause'
    : isFinished
      ? 'refresh'
      : 'play';

  return (
    <View style={[styles.root, compact && styles.rootCompact]}>
      {/* 总进度条行 */}
      <View style={styles.progressRow}>
        <Text numberOfLines={1} style={styles.clockText}>
          {leftText}
        </Text>

        <View
          onLayout={(e) => {
            trackWidthRef.current = e.nativeEvent.layout.width;
          }}
          onStartShouldSetResponder={() => true}
          onMoveShouldSetResponder={() => true}
          onResponderTerminationRequest={() => false}
          onResponderGrant={(e) => {
            tap();
            emitSeek(e, true);
          }}
          onResponderMove={(e) => emitSeek(e, true)}
          onResponderRelease={(e) => emitSeek(e, false)}
          onResponderTerminate={(e) => emitSeek(e, false)}
          accessibilityRole="adjustable"
          accessibilityLabel={mode === 'cruise' ? '巡游总进度条' : '照片序号进度条'}
          style={styles.trackHitArea}
        >
          <View pointerEvents="none" style={styles.trackRail}>
            <View style={[styles.trackFill, { width: `${clampedProgress * 100}%` }]} />
            {stationTickRatios.map((r, idx) => (
              <View
                key={`tick-${idx}`}
                style={[styles.stationDot, { left: `${Math.min(99, Math.max(1, r * 100))}%` }]}
              />
            ))}
          </View>
          <View
            pointerEvents="none"
            style={[styles.thumbKnob, { left: `${clampedProgress * 100}%` }]}
          />
        </View>

        <Text numberOfLines={1} style={[styles.clockText, styles.clockTextRight]}>
          {rightText}
        </Text>
      </View>

      {/* 播控与倍速行 */}
      <View style={styles.controlsRow}>
        <View style={styles.transportCluster}>
          <Pressable
            onPress={() => {
              tap();
              onStepStay(-1);
            }}
            hitSlop={HIT_SLOP_32}
            accessibilityRole="button"
            accessibilityLabel="上一站"
            style={({ pressed }) => [styles.ctrlBtn, pressed && styles.pressed]}
          >
            <Ionicons name="play-skip-back" size={14} color={DesignTokens.text.secondary} />
          </Pressable>

          <Pressable
            onPress={() => {
              tap();
              onStepPhoto(-1);
            }}
            hitSlop={HIT_SLOP_32}
            accessibilityRole="button"
            accessibilityLabel="上一张照片"
            style={({ pressed }) => [styles.ctrlBtn, pressed && styles.pressed]}
          >
            <Ionicons name="play-back" size={14} color={DesignTokens.text.primary} />
          </Pressable>

          <Pressable
            onPress={() => {
              tap();
              onTogglePlay();
            }}
            hitSlop={HIT_SLOP_32}
            accessibilityRole="button"
            accessibilityLabel={isPlaying ? '暂停巡游' : '开始自动巡游'}
            style={({ pressed }) => [
              styles.heroPlayBtn,
              compact && styles.heroPlayBtnCompact,
              pressed && styles.pressed,
            ]}
          >
            <Ionicons name={playIcon} size={14} color={DesignTokens.text.onBright} />
            <Text style={styles.heroPlayText}>{playLabel}</Text>
          </Pressable>

          <Pressable
            onPress={() => {
              tap();
              onStepPhoto(1);
            }}
            hitSlop={HIT_SLOP_32}
            accessibilityRole="button"
            accessibilityLabel="下一张照片"
            style={({ pressed }) => [styles.ctrlBtn, pressed && styles.pressed]}
          >
            <Ionicons name="play-forward" size={14} color={DesignTokens.text.primary} />
          </Pressable>

          <Pressable
            onPress={() => {
              tap();
              onStepStay(1);
            }}
            hitSlop={HIT_SLOP_32}
            accessibilityRole="button"
            accessibilityLabel="下一站"
            style={({ pressed }) => [styles.ctrlBtn, pressed && styles.pressed]}
          >
            <Ionicons name="play-skip-forward" size={14} color={DesignTokens.text.secondary} />
          </Pressable>
        </View>

        {mode === 'cruise' && onSelectSpeed && (
          <View style={styles.speedCluster}>
            {CRUISE_SPEED_STEPS.map((spd) => {
              const active = cruiseSpeed === spd;
              return (
                <Pressable
                  key={spd}
                  onPress={() => {
                    tap();
                    onSelectSpeed(spd);
                  }}
                  hitSlop={HIT_SLOP_32}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  style={({ pressed }) => [
                    styles.speedChip,
                    active && styles.speedChipActive,
                    pressed && styles.pressed,
                  ]}
                >
                  <Text style={[styles.speedText, active && styles.speedTextActive]}>
                    {spd}x
                  </Text>
                </Pressable>
              );
            })}
          </View>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: DesignTokens.radius.lg,
    backgroundColor: 'rgba(15, 19, 28, 0.78)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.12)',
  },
  rootCompact: {
    paddingVertical: 5,
    gap: 5,
  },
  progressRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  clockText: {
    minWidth: 44,
    color: DesignTokens.text.secondary,
    fontSize: 11,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  clockTextRight: {
    minWidth: 70,
    textAlign: 'right',
  },
  trackHitArea: {
    flex: 1,
    height: 24,
    justifyContent: 'center',
  },
  trackRail: {
    height: 5,
    borderRadius: 3,
    backgroundColor: 'rgba(148, 163, 184, 0.24)',
    overflow: 'hidden',
    position: 'relative',
  },
  trackFill: {
    height: '100%',
    borderRadius: 3,
    backgroundColor: DesignTokens.text.accent,
  },
  stationDot: {
    position: 'absolute',
    top: 1.5,
    width: 2,
    height: 2,
    borderRadius: 1,
    backgroundColor: 'rgba(255, 255, 255, 0.45)',
    marginLeft: -1,
  },
  thumbKnob: {
    position: 'absolute',
    width: 14,
    height: 14,
    borderRadius: 7,
    marginLeft: -7,
    backgroundColor: '#FFFFFF',
    borderWidth: 2,
    borderColor: DesignTokens.text.accent,
    shadowColor: '#000000',
    shadowOpacity: 0.45,
    shadowRadius: 3,
    shadowOffset: { width: 0, height: 1 },
  },
  controlsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 6,
  },
  transportCluster: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  ctrlBtn: {
    width: 32,
    height: 30,
    borderRadius: DesignTokens.radius.md,
    backgroundColor: 'rgba(36, 41, 54, 0.78)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: DesignTokens.border.interactive,
    alignItems: 'center',
    justifyContent: 'center',
  },
  heroPlayBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    height: 30,
    paddingHorizontal: 13,
    borderRadius: DesignTokens.radius.pill,
    backgroundColor: DesignTokens.interactive.primaryBg,
  },
  heroPlayBtnCompact: {
    height: 28,
    paddingHorizontal: 11,
  },
  heroPlayText: {
    color: DesignTokens.text.onBright,
    fontSize: 12,
    fontWeight: '800',
  },
  speedCluster: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  speedChip: {
    height: 26,
    paddingHorizontal: 8,
    borderRadius: DesignTokens.radius.pill,
    backgroundColor: 'rgba(30, 35, 48, 0.85)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: DesignTokens.border.interactive,
    alignItems: 'center',
    justifyContent: 'center',
  },
  speedChipActive: {
    backgroundColor: 'rgba(77, 163, 255, 0.22)',
    borderColor: DesignTokens.text.accent,
  },
  speedText: {
    color: DesignTokens.text.secondary,
    fontSize: 10.5,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  speedTextActive: {
    color: DesignTokens.text.accent,
  },
  pressed: {
    opacity: DesignTokens.interactive.pressedOpacity,
    transform: [{ scale: DesignTokens.interactive.pressedScale }],
  },
});
