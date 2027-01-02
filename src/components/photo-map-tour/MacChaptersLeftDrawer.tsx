/**
 * Mac / 宽屏工作台左侧 232px「远行篇章与轨道导航栏」（按 H 显隐）：
 * - 常驻大本营标识（只读 InfoBadge）；
 * - 「仅巡游远行篇章」折叠日常通勤开关；
 * - 远行篇章列表（单击直飞目标时空）；
 * - 轨道 A/B/C 独奏高亮开关与相机虚拟时差快调入口。
 */
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import React from 'react';
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';

import { InfoBadge, LiquidGlassSurface } from '@/components/ui';
import { computeMinTouchHitSlop, DesignTokens } from '@/constants/designTokens';
import type { TrackLane, TripChapter } from '@/lib/photo-map-tour/types';

import { formatTourDateSpan } from './tourViewHelpers';

export interface MacChaptersLeftDrawerProps {
  topOffset: number;
  bottomOffset: number;
  homeBaseCity: string | null;
  onlyTripChapters: boolean;
  chapters: readonly TripChapter[];
  lanes: readonly TrackLane[];
  primaryLaneId: string;
  soloLaneId: string | null;
  cursorMs: number;
  activeOffsetCount: number;
  onToggleOnlyTripChapters: () => void;
  onSelectChapter: (chapter: TripChapter) => void;
  onToggleSoloLane: (laneId: string | null) => void;
  onOpenTimezoneModal: () => void;
  onClose: () => void;
}

const HIT_SLOP_28 = computeMinTouchHitSlop(28, 28);

export function MacChaptersLeftDrawer({
  topOffset,
  bottomOffset,
  homeBaseCity,
  onlyTripChapters,
  chapters,
  lanes,
  primaryLaneId,
  soloLaneId,
  cursorMs,
  activeOffsetCount,
  onToggleOnlyTripChapters,
  onSelectChapter,
  onToggleSoloLane,
  onOpenTimezoneModal,
  onClose,
}: MacChaptersLeftDrawerProps): React.JSX.Element {
  const tap = () => {
    if (Platform.OS !== 'web') void Haptics.selectionAsync();
  };

  const visibleChapters = onlyTripChapters
    ? chapters.filter((c) => !c.isHomeBaseCommute)
    : chapters;

  return (
    <View
      pointerEvents="box-none"
      style={[styles.wrap, { top: topOffset, bottom: bottomOffset }]}
    >
      <LiquidGlassSurface overlapsPhoto borderRadius={18} style={styles.drawer}>
        <View style={styles.headerRow}>
          <View style={styles.titleGroup}>
            <Ionicons name="compass-outline" size={15} color={DesignTokens.text.accent} />
            <Text style={styles.drawerTitle}>篇章与轨道</Text>
            <View pointerEvents="none" style={styles.keycapBadge}>
              <Text style={styles.keycapText}>H</Text>
            </View>
          </View>
          <Pressable
            onPress={() => { tap(); onClose(); }}
            hitSlop={HIT_SLOP_28}
            accessibilityRole="button"
            accessibilityLabel="收起左侧篇章栏"
            style={({ pressed }) => [styles.closeBtn, pressed && styles.pressed]}
          >
            <Ionicons name="close" size={14} color={DesignTokens.text.secondary} />
          </Pressable>
        </View>

        {homeBaseCity && (
          <View style={styles.homeBaseRow}>
            <InfoBadge label={`常驻大本营 · ${homeBaseCity}`} tone="warm" dot size="sm" />
          </View>
        )}

        <View style={styles.switchCard}>
          <View style={{ flex: 1 }}>
            <Text style={styles.switchTitle}>仅巡游远行篇章</Text>
            <Text style={styles.switchSub}>自动折叠常驻地日常通勤点</Text>
          </View>
          <Switch
            value={onlyTripChapters}
            onValueChange={() => { tap(); onToggleOnlyTripChapters(); }}
            trackColor={{ false: '#2E3340', true: DesignTokens.interactive.primaryBg }}
          />
        </View>

        <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.scrollBody}>
          <Text style={styles.sectionLabel}>
            旅途篇章 ({visibleChapters.length})
          </Text>
          {visibleChapters.length === 0 ? (
            <Text style={styles.emptyHint}>当前范围暂无多段篇章</Text>
          ) : (
            visibleChapters.map((ch) => {
              const isCurrent = cursorMs >= ch.startMs && cursorMs <= ch.endMs;
              return (
                <Pressable
                  key={ch.id}
                  onPress={() => { tap(); onSelectChapter(ch); }}
                  accessibilityRole="button"
                  style={({ pressed }) => [
                    styles.chapterRow,
                    isCurrent && styles.chapterRowActive,
                    pressed && styles.pressed,
                  ]}
                >
                  <View style={styles.chapterTop}>
                    <Text numberOfLines={1} style={styles.chapterTitle}>
                      {ch.title}
                    </Text>
                    <View pointerEvents="none" style={styles.countTag}>
                      <Text style={styles.countTagText}>{ch.pointCount}</Text>
                    </View>
                  </View>
                  <Text numberOfLines={1} style={styles.chapterSpan}>
                    {formatTourDateSpan(ch.startMs, ch.endMs)}
                  </Text>
                </Pressable>
              );
            })
          )}

          <Text style={[styles.sectionLabel, { marginTop: 8 }]}>
            多轨并发独奏 ({lanes.length})
          </Text>
          {lanes.map((lane) => {
            const isSolo = soloLaneId === lane.id;
            return (
              <Pressable
                key={lane.id}
                onPress={() => { tap(); onToggleSoloLane(isSolo ? null : lane.id); }}
                accessibilityRole="button"
                accessibilityState={{ selected: isSolo }}
                style={({ pressed }) => [
                  styles.laneRow,
                  isSolo && { borderColor: lane.colorToken, backgroundColor: 'rgba(255,255,255,0.09)' },
                  pressed && styles.pressed,
                ]}
              >
                <View pointerEvents="none" style={[styles.laneDot, { backgroundColor: lane.colorToken }]} />
                <Text style={styles.laneLabel}>
                  {lane.label}
                  {lane.id === primaryLaneId ? ' · 主机位' : ''}
                </Text>
                <Text style={styles.laneCount}>{isSolo ? '独奏中' : `${lane.pointCount} 张`}</Text>
              </Pressable>
            );
          })}
        </ScrollView>

        <Pressable
          onPress={() => { tap(); onOpenTimezoneModal(); }}
          accessibilityRole="button"
          style={({ pressed }) => [styles.tzEntryBtn, pressed && styles.pressed]}
        >
          <Ionicons name="time-outline" size={14} color={DesignTokens.text.warm} />
          <Text style={styles.tzEntryText}>
            机身虚拟时差{activeOffsetCount > 0 ? `（已调 ${activeOffsetCount} 台）` : ''}
          </Text>
          <Ionicons name="chevron-forward" size={13} color={DesignTokens.text.secondary} />
        </Pressable>
      </LiquidGlassSurface>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    position: 'absolute',
    left: 12,
    width: 232,
    zIndex: 34,
  },
  drawer: {
    flex: 1,
    padding: 12,
    gap: 10,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  titleGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  drawerTitle: {
    color: DesignTokens.text.primary,
    fontSize: 13,
    fontWeight: '800',
  },
  keycapBadge: {
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: DesignTokens.radius.xs,
    backgroundColor: DesignTokens.readOnly.badgeNeutralBg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: DesignTokens.readOnly.hairlineBorder,
  },
  keycapText: {
    color: DesignTokens.text.secondary,
    fontSize: 10,
    fontWeight: '700',
  },
  closeBtn: {
    width: 26,
    height: 26,
    borderRadius: DesignTokens.radius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  homeBaseRow: {
    flexDirection: 'row',
  },
  switchCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: DesignTokens.radius.lg,
    backgroundColor: 'rgba(20,23,31,0.72)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: DesignTokens.border.subtle,
  },
  switchTitle: {
    color: DesignTokens.text.primary,
    fontSize: 12,
    fontWeight: '700',
  },
  switchSub: {
    color: DesignTokens.text.tertiary,
    fontSize: 10,
  },
  scrollBody: {
    gap: 6,
    paddingBottom: 6,
  },
  sectionLabel: {
    color: DesignTokens.text.tertiary,
    fontSize: 11,
    fontWeight: '700',
  },
  emptyHint: {
    color: DesignTokens.text.tertiary,
    fontSize: 11,
    paddingVertical: 6,
  },
  chapterRow: {
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: DesignTokens.radius.lg,
    backgroundColor: 'rgba(30,35,48,0.62)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.08)',
    gap: 3,
  },
  chapterRowActive: {
    backgroundColor: 'rgba(77,163,255,0.16)',
    borderColor: DesignTokens.text.accent,
  },
  chapterTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
  },
  chapterTitle: {
    flex: 1,
    color: DesignTokens.text.primary,
    fontSize: 12,
    fontWeight: '700',
  },
  countTag: {
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: DesignTokens.radius.xs,
    backgroundColor: DesignTokens.readOnly.badgeNeutralBg,
  },
  countTagText: {
    color: DesignTokens.text.secondary,
    fontSize: 10,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  chapterSpan: {
    color: DesignTokens.text.tertiary,
    fontSize: 10,
    fontVariant: ['tabular-nums'],
  },
  laneRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    minHeight: 34,
    paddingHorizontal: 10,
    borderRadius: DesignTokens.radius.md,
    backgroundColor: 'rgba(26,29,38,0.7)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.08)',
  },
  laneDot: { width: 8, height: 8, borderRadius: 4 },
  laneLabel: {
    flex: 1,
    color: DesignTokens.text.primary,
    fontSize: 11,
    fontWeight: '700',
  },
  laneCount: {
    color: DesignTokens.text.secondary,
    fontSize: 10,
    fontWeight: '600',
  },
  tzEntryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 36,
    paddingHorizontal: 10,
    borderRadius: DesignTokens.radius.lg,
    backgroundColor: 'rgba(255,179,71,0.12)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,179,71,0.35)',
  },
  tzEntryText: {
    flex: 1,
    color: DesignTokens.text.warm,
    fontSize: 11,
    fontWeight: '700',
  },
  pressed: {
    opacity: DesignTokens.interactive.pressedOpacity,
    transform: [{ scale: DesignTokens.interactive.pressedScale }],
  },
});
