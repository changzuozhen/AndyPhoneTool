/**
 * 时间基准（宝宝出生 / 领养 / 纪念日等）新建与编辑弹窗。
 * 遵循 KeyboardAvoidingView + ScrollView + 1:1 唯一 KeyboardDoneAccessory 键盘规范。
 * 零个人硬编码默认值，数据仅保存在本机 AsyncStorage。
 */
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  type TextInputInstance,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { KeyboardDoneAccessory } from '@/components/KeyboardDoneAccessory';
import { PrimaryButton } from '@/components/PrimaryButton';
import { AppTheme, Primitives } from '@/constants/theme';
import {
  TIME_ANCHOR_EMOJI_PRESETS,
  computeCalendarElapsed,
  formatAnchorDateTimeDisplay,
  formatTimeAnchorDetail,
  formatTimestampInTzParts,
  formatTzOffsetLabel,
  getDeviceTzOffsetMinutes,
  parseLocalDateTimeInput,
  parseTzOffsetMinutes,
  type TimeAnchor,
  type TimeAnchorOverYearMode,
} from '@/lib/photo-cull/timeAnchorModel';

const ACCESSORY_IDS = {
  label: 'time-anchor-label-kb',
  date: 'time-anchor-date-kb',
  time: 'time-anchor-time-kb',
} as const;

const COMMON_TZ_OFFSETS = [480, 540, 0, -300, -480] as const;

export interface TimeAnchorModalProps {
  visible: boolean;
  editingAnchor: TimeAnchor | null;
  initialTimestampMs?: number | null;
  initialTzOffset?: string | number | null;
  overYearMode?: TimeAnchorOverYearMode;
  onSave: (draft: Omit<TimeAnchor, 'id' | 'updatedAt'> & { id?: string }) => void;
  onDelete?: (anchorId: string) => void;
  onClose: () => void;
}

function pad2(n: number): string {
  return String(Math.floor(Math.abs(n))).padStart(2, '0');
}

export function TimeAnchorModal({
  visible,
  editingAnchor,
  initialTimestampMs = null,
  initialTzOffset = null,
  overYearMode = 'years_months_days',
  onSave,
  onDelete,
  onClose,
}: TimeAnchorModalProps) {
  const insets = useSafeAreaInsets();
  const [label, setLabel] = useState('');
  const [emoji, setEmoji] = useState('👶');
  const [dateStr, setDateStr] = useState('');
  const [timeStr, setTimeStr] = useState('00:00');
  const [tzOffsetMinutes, setTzOffsetMinutes] = useState<number>(() => getDeviceTzOffsetMinutes());
  const [validationError, setValidationError] = useState<string | null>(null);

  const labelRef = useRef<TextInputInstance>(null);
  const dateRef = useRef<TextInputInstance>(null);
  const timeRef = useRef<TextInputInstance>(null);
  const iosAccessory = (id: string) => (Platform.OS === 'ios' ? id : undefined);

  const tzCandidates = useMemo(() => {
    const deviceOffset = getDeviceTzOffsetMinutes();
    const list: number[] = [deviceOffset];
    for (const candidate of COMMON_TZ_OFFSETS) {
      if (!list.includes(candidate)) list.push(candidate);
    }
    if (editingAnchor?.tzOffsetMinutes !== undefined && !list.includes(editingAnchor.tzOffsetMinutes)) {
      list.push(editingAnchor.tzOffsetMinutes);
    }
    const parsedInitTz = parseTzOffsetMinutes(initialTzOffset);
    if (parsedInitTz !== undefined && !list.includes(parsedInitTz)) {
      list.push(parsedInitTz);
    }
    return list;
  }, [editingAnchor?.tzOffsetMinutes, initialTzOffset]);

  useEffect(() => {
    if (!visible) return;
    setValidationError(null);
    if (editingAnchor) {
      const display = formatAnchorDateTimeDisplay(editingAnchor);
      setLabel(editingAnchor.label);
      setEmoji(editingAnchor.emoji);
      setDateStr(display.dateDisplay);
      setTimeStr(display.timeDisplay);
      setTzOffsetMinutes(
        editingAnchor.tzOffsetMinutes ?? getDeviceTzOffsetMinutes(new Date(editingAnchor.anchorTimestampMs)),
      );
    } else if (
      typeof initialTimestampMs === 'number' &&
      Number.isFinite(initialTimestampMs) &&
      initialTimestampMs > 0
    ) {
      const resolvedOffset =
        parseTzOffsetMinutes(initialTzOffset) ??
        getDeviceTzOffsetMinutes(new Date(initialTimestampMs));
      const parts = formatTimestampInTzParts(initialTimestampMs, resolvedOffset);
      setLabel('');
      setEmoji('👶');
      setDateStr(`${parts.year}-${pad2(parts.month)}-${pad2(parts.day)}`);
      setTimeStr(`${pad2(parts.hour)}:${pad2(parts.minute)}`);
      setTzOffsetMinutes(resolvedOffset);
    } else {
      const deviceOffset = getDeviceTzOffsetMinutes();
      setLabel('');
      setEmoji('👶');
      setDateStr('');
      setTimeStr('08:00');
      setTzOffsetMinutes(deviceOffset);
    }
  }, [editingAnchor, initialTimestampMs, initialTzOffset, visible]);

  const livePreview = useMemo(() => {
    if (!dateStr.trim()) return null;
    const parsed = parseLocalDateTimeInput(dateStr, timeStr, tzOffsetMinutes);
    if (!parsed.ok) return null;
    const previewAnchor: TimeAnchor = {
      id: editingAnchor?.id ?? 'preview',
      label: label.trim() || '基准',
      emoji,
      anchorTimestampMs: parsed.value.timestampMs,
      tzOffsetMinutes: parsed.value.tzOffsetMinutes,
    };
    const elapsed = computeCalendarElapsed(Date.now(), previewAnchor);
    if (!elapsed) return null;
    return formatTimeAnchorDetail(elapsed, previewAnchor, overYearMode);
  }, [dateStr, editingAnchor?.id, emoji, label, overYearMode, timeStr, tzOffsetMinutes]);

  const handleClose = () => {
    Keyboard.dismiss();
    onClose();
  };

  const handleSubmit = () => {
    Keyboard.dismiss();
    const cleanLabel = label.trim();
    if (!cleanLabel) {
      setValidationError('请输入名称（如：宝宝、二宝、领养日）');
      return;
    }
    const parsed = parseLocalDateTimeInput(dateStr, timeStr, tzOffsetMinutes);
    if (!parsed.ok) {
      setValidationError(parsed.error);
      return;
    }
    if (Platform.OS !== 'web') {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    }
    onSave({
      id: editingAnchor?.id,
      label: cleanLabel,
      emoji,
      anchorTimestampMs: parsed.value.timestampMs,
      tzOffsetMinutes: parsed.value.tzOffsetMinutes,
    });
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={handleClose}>
      <View style={styles.backdrop}>
        <Pressable style={StyleSheet.absoluteFill} onPress={Keyboard.dismiss} accessible={false} />
        <KeyboardAvoidingView
          style={styles.kav}
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          pointerEvents="box-none"
        >
          <View
            style={[
              styles.cardWrap,
              {
                paddingTop: Math.max(insets.top + 12, 20),
                paddingBottom: Math.max(insets.bottom + 12, 20),
              },
            ]}
            pointerEvents="box-none"
          >
            <View style={styles.card}>
              <View style={styles.header}>
                <Text style={styles.title}>
                  {editingAnchor ? '编辑时间基准' : '新建时间基准'}
                </Text>
                <View style={styles.headerRight}>
                  <Pressable onPress={Keyboard.dismiss} hitSlop={8} style={styles.dismissKbBtn}>
                    <Ionicons name="chevron-down" size={14} color={AppTheme.textSecondary} />
                    <Text style={styles.dismissKbText}>收起键盘</Text>
                  </Pressable>
                  <Pressable onPress={handleClose} hitSlop={8} style={styles.closeBtn}>
                    <Ionicons name="close" size={18} color={AppTheme.textSecondary} />
                  </Pressable>
                </View>
              </View>

              <ScrollView
                style={styles.scroll}
                contentContainerStyle={styles.scrollContent}
                keyboardShouldPersistTaps="handled"
                keyboardDismissMode="on-drag"
                showsVerticalScrollIndicator={false}
              >
                <View style={styles.fieldGroup}>
                  <Text style={styles.label}>名称</Text>
                  <TextInput
                    ref={labelRef}
                    value={label}
                    onChangeText={(t) => {
                      setLabel(t);
                      setValidationError(null);
                    }}
                    placeholder="如：宝宝、领养日、结婚纪念"
                    placeholderTextColor={AppTheme.textSecondary}
                    maxLength={24}
                    returnKeyType="next"
                    submitBehavior="submit"
                    inputAccessoryViewID={iosAccessory(ACCESSORY_IDS.label)}
                    onSubmitEditing={() => dateRef.current?.focus()}
                    style={styles.input}
                  />
                </View>

                <View style={styles.fieldGroup}>
                  <Text style={styles.label}>图标</Text>
                  <View style={styles.emojiRow}>
                    {TIME_ANCHOR_EMOJI_PRESETS.map((item) => {
                      const active = emoji === item;
                      return (
                        <Pressable
                          key={item}
                          onPress={() => {
                            if (Platform.OS !== 'web') void Haptics.selectionAsync();
                            setEmoji(item);
                          }}
                          style={[styles.emojiPill, active && styles.emojiPillActive]}
                        >
                          <Text style={styles.emojiText}>{item}</Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>

                <View style={styles.dateTimeRow}>
                  <View style={[styles.fieldGroup, styles.dateCol]}>
                    <Text style={styles.label}>日期（YYYY-MM-DD）</Text>
                    <TextInput
                      ref={dateRef}
                      value={dateStr}
                      onChangeText={(t) => {
                        setDateStr(t);
                        setValidationError(null);
                      }}
                      placeholder="2026-05-01"
                      placeholderTextColor={AppTheme.textSecondary}
                      keyboardType={Platform.OS === 'ios' ? 'numbers-and-punctuation' : 'default'}
                      autoCapitalize="none"
                      autoCorrect={false}
                      returnKeyType="next"
                      submitBehavior="submit"
                      inputAccessoryViewID={iosAccessory(ACCESSORY_IDS.date)}
                      onSubmitEditing={() => timeRef.current?.focus()}
                      style={[styles.input, styles.monoInput]}
                    />
                  </View>

                  <View style={[styles.fieldGroup, styles.timeCol]}>
                    <Text style={styles.label}>时间（HH:mm）</Text>
                    <TextInput
                      ref={timeRef}
                      value={timeStr}
                      onChangeText={(t) => {
                        setTimeStr(t);
                        setValidationError(null);
                      }}
                      placeholder="08:30"
                      placeholderTextColor={AppTheme.textSecondary}
                      keyboardType={Platform.OS === 'ios' ? 'numbers-and-punctuation' : 'default'}
                      autoCapitalize="none"
                      autoCorrect={false}
                      returnKeyType="done"
                      submitBehavior="blurAndSubmit"
                      inputAccessoryViewID={iosAccessory(ACCESSORY_IDS.time)}
                      onSubmitEditing={handleSubmit}
                      style={[styles.input, styles.monoInput]}
                    />
                  </View>
                </View>

                <View style={styles.fieldGroup}>
                  <Text style={styles.label}>基准时区</Text>
                  <View style={styles.tzWrap}>
                    {tzCandidates.map((offset) => {
                      const active = tzOffsetMinutes === offset;
                      const isDevice = offset === getDeviceTzOffsetMinutes();
                      return (
                        <Pressable
                          key={offset}
                          onPress={() => {
                            if (Platform.OS !== 'web') void Haptics.selectionAsync();
                            setTzOffsetMinutes(offset);
                          }}
                          style={[styles.tzChip, active && styles.tzChipActive]}
                        >
                          <Text style={[styles.tzChipText, active && styles.tzChipTextActive]}>
                            {isDevice
                              ? `本机 ${formatTzOffsetLabel(offset)}`
                              : formatTzOffsetLabel(offset)}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>

                {livePreview && (
                  <View style={styles.previewBox}>
                    <Text style={styles.previewLabel}>相对此刻实时预览</Text>
                    <Text style={styles.previewHeadline}>{livePreview.headline}</Text>
                    <Text style={styles.previewMeta}>{livePreview.metaLine}</Text>
                  </View>
                )}

                {validationError && (
                  <View style={styles.errBox}>
                    <Ionicons name="alert-circle" size={15} color={AppTheme.danger} />
                    <Text style={styles.errText}>{validationError}</Text>
                  </View>
                )}

                <PrimaryButton
                  label={editingAnchor ? '保存时间基准' : '添加时间基准'}
                  onPress={handleSubmit}
                />

                {editingAnchor && onDelete && (
                  <Pressable
                    onPress={() => onDelete(editingAnchor.id)}
                    style={({ pressed }) => [styles.deleteBtn, pressed && { opacity: 0.75 }]}
                  >
                    <Ionicons name="trash-outline" size={15} color={AppTheme.danger} />
                    <Text style={styles.deleteText}>删除此时间基准</Text>
                  </Pressable>
                )}
              </ScrollView>
            </View>
          </View>
        </KeyboardAvoidingView>
      </View>
      <KeyboardDoneAccessory nativeID={ACCESSORY_IDS.label} />
      <KeyboardDoneAccessory nativeID={ACCESSORY_IDS.date} />
      <KeyboardDoneAccessory nativeID={ACCESSORY_IDS.time} />
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.76)' },
  kav: { flex: 1 },
  cardWrap: { flex: 1, justifyContent: 'center', paddingHorizontal: 20 },
  card: {
    backgroundColor: AppTheme.surface,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: AppTheme.border,
    padding: 18,
    maxHeight: '100%',
    flexShrink: 1,
    width: '100%',
    maxWidth: 480,
    alignSelf: 'center',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    marginBottom: 10,
  },
  title: { flex: 1, color: AppTheme.textPrimary, fontSize: 16, fontWeight: '800' },
  headerRight: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  dismissKbBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: AppTheme.border,
    backgroundColor: AppTheme.background,
  },
  dismissKbText: { color: AppTheme.textSecondary, fontSize: 11, fontWeight: '600' },
  closeBtn: { width: 28, height: 28, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  scroll: { flexGrow: 0, flexShrink: 1 },
  scrollContent: { gap: 11 },
  fieldGroup: { gap: 5 },
  label: { color: AppTheme.textSecondary, fontSize: 11, fontWeight: '600', paddingLeft: 2 },
  input: {
    backgroundColor: AppTheme.background,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: AppTheme.border,
    color: AppTheme.textPrimary,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 13,
  },
  monoInput: {
    fontVariant: ['tabular-nums'],
  },
  dateTimeRow: {
    flexDirection: 'row',
    gap: 8,
  },
  dateCol: {
    flex: 1.4,
  },
  timeCol: {
    flex: 1,
  },
  emojiRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  emojiPill: {
    width: 38,
    height: 36,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: AppTheme.background,
    borderWidth: 1,
    borderColor: AppTheme.border,
  },
  emojiPillActive: {
    backgroundColor: Primitives.amber.softBg,
    borderColor: AppTheme.accentWarm,
  },
  emojiText: {
    fontSize: 18,
  },
  tzWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  tzChip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: AppTheme.background,
    borderWidth: 1,
    borderColor: AppTheme.border,
  },
  tzChipActive: {
    backgroundColor: Primitives.amber.softBg,
    borderColor: AppTheme.accentWarm,
  },
  tzChipText: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  tzChipTextActive: {
    color: AppTheme.accentWarm,
  },
  previewBox: {
    padding: 11,
    borderRadius: 12,
    backgroundColor: Primitives.amber.softBg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: Primitives.amber.border,
    gap: 3,
  },
  previewLabel: {
    color: AppTheme.textSecondary,
    fontSize: 10,
    fontWeight: '700',
  },
  previewHeadline: {
    color: AppTheme.accentWarm,
    fontSize: 13.5,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  previewMeta: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontVariant: ['tabular-nums'],
  },
  errBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    padding: 9,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: AppTheme.danger,
    backgroundColor: 'rgba(255,107,107,0.08)',
  },
  errText: { flex: 1, color: AppTheme.danger, fontSize: 12 },
  deleteBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingVertical: 9,
  },
  deleteText: { color: AppTheme.danger, fontSize: 13, fontWeight: '700' },
});
