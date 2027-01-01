/**
 * 暗房风格滚轮日期时间选择器（零新增原生依赖）。
 * 基于 ScrollView + snapToInterval + decelerationRate="fast" + expo-haptics 实现，
 * 兼容 iOS / iPad / Android / Web，支持年月日联动（含闰年天数 clamp）与快捷「此刻」。
 */
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import React, { useCallback, useEffect, useMemo, useRef } from 'react';
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollViewInstance,
} from 'react-native';

import { AppTheme, Primitives } from '@/constants/theme';

const ITEM_HEIGHT = 38;
const VISIBLE_ROWS = 5;
const SIDE_PADDING_ROWS = Math.floor(VISIBLE_ROWS / 2); // 2
const WHEEL_HEIGHT = ITEM_HEIGHT * VISIBLE_ROWS; // 190
const SIDE_PADDING = ITEM_HEIGHT * SIDE_PADDING_ROWS; // 76

export interface WheelDateTimeParts {
  year: number;
  month: number; // 1-12
  day: number; // 1-31
  hour: number; // 0-23
  minute: number; // 0-59
}

export interface WheelDateTimePickerProps {
  value: WheelDateTimeParts;
  onChange: (next: WheelDateTimeParts) => void;
  onNowPress?: () => void;
  minYear?: number;
  maxYear?: number;
  label?: string;
}

function pad2(n: number): string {
  return String(Math.floor(Math.abs(n))).padStart(2, '0');
}

function getDaysInMonth(year: number, month1To12: number): number {
  return new Date(Date.UTC(year, month1To12, 0)).getUTCDate();
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function triggerSelectionHaptic(): void {
  if (Platform.OS === 'web') return;
  try {
    void Haptics.selectionAsync();
  } catch {
    // 忽略不支持触觉反馈的设备
  }
}

interface WheelColumnOption {
  value: number;
  label: string;
}

interface WheelColumnProps {
  options: WheelColumnOption[];
  selectedValue: number;
  onSelect: (value: number) => void;
  flex?: number;
  accentSelected?: boolean;
  accessibilityLabel: string;
}

function WheelColumn({
  options,
  selectedValue,
  onSelect,
  flex = 1,
  accentSelected = false,
  accessibilityLabel,
}: WheelColumnProps) {
  const scrollRef = useRef<ScrollViewInstance>(null);
  const selectedIndex = useMemo(() => {
    const idx = options.findIndex((o) => o.value === selectedValue);
    return idx >= 0 ? idx : 0;
  }, [options, selectedValue]);

  const lastCommittedIndexRef = useRef<number>(selectedIndex);
  const isUserDraggingRef = useRef(false);
  const hasLaidOutRef = useRef(false);
  const prevOptionsLengthRef = useRef<number>(options.length);
  const settleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearSettleTimer = () => {
    if (settleTimerRef.current) {
      clearTimeout(settleTimerRef.current);
      settleTimerRef.current = null;
    }
  };

  useEffect(() => {
    return () => clearSettleTimer();
  }, []);

  const handleLayout = useCallback(() => {
    if (hasLaidOutRef.current) return;
    hasLaidOutRef.current = true;
    lastCommittedIndexRef.current = selectedIndex;
    scrollRef.current?.scrollTo({ y: selectedIndex * ITEM_HEIGHT, animated: false });
  }, [selectedIndex]);

  // 外部受控值变化（例如「此刻」、闰年天数 clamp、弹窗重新打开）或选项数量变化时同步滚动位置
  useEffect(() => {
    if (!hasLaidOutRef.current || isUserDraggingRef.current) {
      prevOptionsLengthRef.current = options.length;
      return;
    }
    const targetY = selectedIndex * ITEM_HEIGHT;
    const lengthChanged = prevOptionsLengthRef.current !== options.length;
    prevOptionsLengthRef.current = options.length;

    if (lengthChanged) {
      lastCommittedIndexRef.current = selectedIndex;
      scrollRef.current?.scrollTo({ y: targetY, animated: false });
      return;
    }

    if (selectedIndex !== lastCommittedIndexRef.current) {
      lastCommittedIndexRef.current = selectedIndex;
      scrollRef.current?.scrollTo({ y: targetY, animated: true });
    }
  }, [options.length, selectedIndex]);

  const commitOffset = useCallback(
    (offsetY: number) => {
      if (options.length === 0) return;
      const nextIndex = clamp(Math.round(offsetY / ITEM_HEIGHT), 0, options.length - 1);
      const nextOption = options[nextIndex];
      if (!nextOption) return;
      if (nextIndex !== lastCommittedIndexRef.current) {
        lastCommittedIndexRef.current = nextIndex;
        triggerSelectionHaptic();
        onSelect(nextOption.value);
      }
    },
    [onSelect, options],
  );

  const handleScrollBeginDrag = useCallback(() => {
    isUserDraggingRef.current = true;
    clearSettleTimer();
  }, []);

  const handleScrollEndDrag = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      const y = e.nativeEvent.contentOffset.y;
      clearSettleTimer();
      // 若没有触发 momentum（慢速拖拽松手），短延迟后提交选中项
      settleTimerRef.current = setTimeout(() => {
        isUserDraggingRef.current = false;
        commitOffset(y);
      }, 90);
    },
    [commitOffset],
  );

  const handleMomentumScrollBegin = useCallback(() => {
    clearSettleTimer();
    isUserDraggingRef.current = true;
  }, []);

  const handleMomentumScrollEnd = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      clearSettleTimer();
      isUserDraggingRef.current = false;
      commitOffset(e.nativeEvent.contentOffset.y);
    },
    [commitOffset],
  );

  const handleItemPress = useCallback(
    (index: number, option: WheelColumnOption) => {
      clearSettleTimer();
      isUserDraggingRef.current = false;
      scrollRef.current?.scrollTo({ y: index * ITEM_HEIGHT, animated: true });
      if (index !== lastCommittedIndexRef.current) {
        lastCommittedIndexRef.current = index;
        triggerSelectionHaptic();
        onSelect(option.value);
      }
    },
    [onSelect],
  );

  return (
    <View style={[styles.column, { flex }]} accessibilityLabel={accessibilityLabel}>
      <ScrollView
        ref={scrollRef}
        showsVerticalScrollIndicator={false}
        nestedScrollEnabled
        bounces={false}
        overScrollMode="never"
        decelerationRate="fast"
        snapToInterval={ITEM_HEIGHT}
        snapToAlignment="start"
        scrollEventThrottle={16}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.wheelContent}
        onLayout={handleLayout}
        onScrollBeginDrag={handleScrollBeginDrag}
        onScrollEndDrag={handleScrollEndDrag}
        onMomentumScrollBegin={handleMomentumScrollBegin}
        onMomentumScrollEnd={handleMomentumScrollEnd}
      >
        {options.map((option, index) => {
          const distance = Math.abs(index - selectedIndex);
          const isActive = distance === 0;
          const isNear = distance === 1;
          return (
            <Pressable
              key={option.value}
              onPress={() => handleItemPress(index, option)}
              style={styles.wheelItem}
              accessibilityRole="button"
              accessibilityState={{ selected: isActive }}
              accessibilityLabel={`${option.label}`}
            >
              <Text
                style={[
                  styles.itemText,
                  isActive
                    ? accentSelected
                      ? styles.itemTextActiveWarm
                      : styles.itemTextActive
                    : isNear
                      ? styles.itemTextNear
                      : styles.itemTextFar,
                ]}
                numberOfLines={1}
              >
                {option.label}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}

export function WheelDateTimePicker({
  value,
  onChange,
  onNowPress,
  minYear = 1970,
  maxYear,
  label = '日期与时间',
}: WheelDateTimePickerProps) {
  const currentYear = new Date().getFullYear();
  const resolvedMinYear = Math.min(minYear, value.year);
  const resolvedMaxYear = Math.max(maxYear ?? currentYear + 10, value.year);

  const yearOptions = useMemo<WheelColumnOption[]>(() => {
    const list: WheelColumnOption[] = [];
    for (let y = resolvedMinYear; y <= resolvedMaxYear; y += 1) {
      list.push({ value: y, label: String(y) });
    }
    return list;
  }, [resolvedMaxYear, resolvedMinYear]);

  const monthOptions = useMemo<WheelColumnOption[]>(
    () => Array.from({ length: 12 }, (_, i) => ({ value: i + 1, label: `${pad2(i + 1)}` })),
    [],
  );

  const maxDayInMonth = getDaysInMonth(value.year, value.month);
  const dayOptions = useMemo<WheelColumnOption[]>(
    () =>
      Array.from({ length: maxDayInMonth }, (_, i) => ({
        value: i + 1,
        label: `${pad2(i + 1)}`,
      })),
    [maxDayInMonth],
  );

  const hourOptions = useMemo<WheelColumnOption[]>(
    () => Array.from({ length: 24 }, (_, i) => ({ value: i, label: pad2(i) })),
    [],
  );

  const minuteOptions = useMemo<WheelColumnOption[]>(
    () => Array.from({ length: 60 }, (_, i) => ({ value: i, label: pad2(i) })),
    [],
  );

  const handleYearSelect = useCallback(
    (year: number) => {
      const nextMaxDay = getDaysInMonth(year, value.month);
      onChange({
        ...value,
        year,
        day: Math.min(value.day, nextMaxDay),
      });
    },
    [onChange, value],
  );

  const handleMonthSelect = useCallback(
    (month: number) => {
      const nextMaxDay = getDaysInMonth(value.year, month);
      onChange({
        ...value,
        month,
        day: Math.min(value.day, nextMaxDay),
      });
    },
    [onChange, value],
  );

  const handleDaySelect = useCallback(
    (day: number) => {
      onChange({ ...value, day });
    },
    [onChange, value],
  );

  const handleHourSelect = useCallback(
    (hour: number) => {
      onChange({ ...value, hour });
    },
    [onChange, value],
  );

  const handleMinuteSelect = useCallback(
    (minute: number) => {
      onChange({ ...value, minute });
    },
    [onChange, value],
  );

  const handleNowPress = useCallback(() => {
    triggerSelectionHaptic();
    if (onNowPress) {
      onNowPress();
      return;
    }
    const now = new Date();
    onChange({
      year: now.getFullYear(),
      month: now.getMonth() + 1,
      day: now.getDate(),
      hour: now.getHours(),
      minute: now.getMinutes(),
    });
  }, [onChange, onNowPress]);

  const formattedSummary = `${value.year}-${pad2(value.month)}-${pad2(value.day)} ${pad2(value.hour)}:${pad2(value.minute)}`;

  return (
    <View style={styles.container}>
      <View style={styles.topRow}>
        <Text style={styles.label}>{label}</Text>
        <View style={styles.summaryActions}>
          <View style={styles.summaryPill}>
            <Ionicons name="calendar-outline" size={12} color={AppTheme.accentWarm} />
            <Text style={styles.summaryText}>{formattedSummary}</Text>
          </View>
          <Pressable
            onPress={handleNowPress}
            hitSlop={6}
            style={({ pressed }) => [styles.nowBtn, pressed && styles.nowBtnPressed]}
            accessibilityRole="button"
            accessibilityLabel="设为此刻"
          >
            <Text style={styles.nowBtnText}>此刻</Text>
          </Pressable>
        </View>
      </View>

      <View style={styles.pickerShell}>
        <View style={styles.colHeaderRow}>
          <Text style={[styles.colHeader, { flex: 1.35 }]}>年</Text>
          <Text style={[styles.colHeader, { flex: 0.9 }]}>月</Text>
          <Text style={[styles.colHeader, { flex: 0.9 }]}>日</Text>
          <View style={styles.colHeaderDividerSpace} />
          <Text style={[styles.colHeader, { flex: 0.85 }]}>时</Text>
          <View style={styles.colonHeaderSpace} />
          <Text style={[styles.colHeader, { flex: 0.85 }]}>分</Text>
        </View>

        <View style={styles.wheelsViewport}>
          {/* 选中行高亮条 */}
          <View pointerEvents="none" style={styles.activeBand} />

          <View style={styles.wheelsRow}>
            <WheelColumn
              options={yearOptions}
              selectedValue={value.year}
              onSelect={handleYearSelect}
              flex={1.35}
              accessibilityLabel="选择年份"
            />
            <WheelColumn
              options={monthOptions}
              selectedValue={value.month}
              onSelect={handleMonthSelect}
              flex={0.9}
              accessibilityLabel="选择月份"
            />
            <WheelColumn
              options={dayOptions}
              selectedValue={clamp(value.day, 1, maxDayInMonth)}
              onSelect={handleDaySelect}
              flex={0.9}
              accessibilityLabel="选择日期"
            />

            <View style={styles.groupDividerWrap}>
              <View style={styles.groupDivider} />
            </View>

            <WheelColumn
              options={hourOptions}
              selectedValue={value.hour}
              onSelect={handleHourSelect}
              flex={0.85}
              accentSelected
              accessibilityLabel="选择小时"
            />
            <View style={styles.colonWrap}>
              <Text style={styles.colonText}>:</Text>
            </View>
            <WheelColumn
              options={minuteOptions}
              selectedValue={value.minute}
              onSelect={handleMinuteSelect}
              flex={0.85}
              accentSelected
              accessibilityLabel="选择分钟"
            />
          </View>

          {/* 顶部/底部渐变感遮罩（纯 View 分层，无额外原生渐变依赖） */}
          <View pointerEvents="none" style={styles.fadeTop}>
            <View style={styles.fadeLayerStrong} />
            <View style={styles.fadeLayerSoft} />
          </View>
          <View pointerEvents="none" style={styles.fadeBottom}>
            <View style={styles.fadeLayerSoft} />
            <View style={styles.fadeLayerStrong} />
          </View>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    gap: 6,
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    flexWrap: 'wrap',
  },
  label: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontWeight: '600',
    paddingLeft: 2,
  },
  summaryActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  summaryPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
    backgroundColor: Primitives.amber.softBg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: Primitives.amber.border,
  },
  summaryText: {
    color: AppTheme.accentWarm,
    fontSize: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    letterSpacing: 0.2,
  },
  nowBtn: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
    backgroundColor: AppTheme.background,
    borderWidth: 1,
    borderColor: AppTheme.borderInteractive,
  },
  nowBtnPressed: {
    opacity: 0.72,
    backgroundColor: AppTheme.surfacePressed,
  },
  nowBtnText: {
    color: AppTheme.textPrimary,
    fontSize: 11,
    fontWeight: '700',
  },
  pickerShell: {
    backgroundColor: AppTheme.background,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: AppTheme.border,
    paddingTop: 7,
    paddingBottom: 4,
    paddingHorizontal: 8,
    overflow: 'hidden',
  },
  colHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingBottom: 4,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: AppTheme.borderSubtle,
  },
  colHeader: {
    color: AppTheme.textTertiary,
    fontSize: 10,
    fontWeight: '700',
    textAlign: 'center',
    letterSpacing: 0.4,
  },
  colHeaderDividerSpace: {
    width: 11,
  },
  colonHeaderSpace: {
    width: 10,
  },
  wheelsViewport: {
    position: 'relative',
    height: WHEEL_HEIGHT,
    overflow: 'hidden',
  },
  activeBand: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: SIDE_PADDING,
    height: ITEM_HEIGHT,
    borderRadius: 10,
    backgroundColor: Primitives.amber.softBg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: Primitives.amber.border,
  },
  wheelsRow: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'stretch',
  },
  column: {
    height: WHEEL_HEIGHT,
  },
  wheelContent: {
    paddingVertical: SIDE_PADDING,
  },
  wheelItem: {
    height: ITEM_HEIGHT,
    alignItems: 'center',
    justifyContent: 'center',
  },
  itemText: {
    fontVariant: ['tabular-nums'],
    textAlign: 'center',
  },
  itemTextActive: {
    color: AppTheme.textPrimary,
    fontSize: 16,
    fontWeight: '800',
  },
  itemTextActiveWarm: {
    color: AppTheme.accentWarm,
    fontSize: 16,
    fontWeight: '800',
  },
  itemTextNear: {
    color: AppTheme.textSecondary,
    fontSize: 14,
    fontWeight: '600',
    opacity: 0.56,
  },
  itemTextFar: {
    color: AppTheme.textTertiary,
    fontSize: 12.5,
    fontWeight: '500',
    opacity: 0.28,
  },
  groupDividerWrap: {
    width: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  groupDivider: {
    width: StyleSheet.hairlineWidth,
    height: ITEM_HEIGHT * 2.6,
    backgroundColor: AppTheme.borderSubtle,
  },
  colonWrap: {
    width: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  colonText: {
    color: AppTheme.accentWarm,
    fontSize: 15,
    fontWeight: '800',
    marginTop: -2,
  },
  fadeTop: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: SIDE_PADDING,
  },
  fadeBottom: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    height: SIDE_PADDING,
  },
  fadeLayerStrong: {
    flex: 1,
    backgroundColor: AppTheme.background,
    opacity: 0.42,
  },
  fadeLayerSoft: {
    flex: 1,
    backgroundColor: AppTheme.background,
    opacity: 0.14,
  },
});
