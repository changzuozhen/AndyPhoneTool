/**
 * Phoom 风格快捷相册/星标胶囊栏：
 * 采用圆角方形 2–3 字符 Monogram 磁贴 + 短标签，选中/按下高亮琥珀金边框。
 */
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import React, { useEffect, useRef, useState } from 'react';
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
import { AppTheme } from '@/constants/theme';
import { getCapsuleMonogram } from '@/lib/photo-cull/cullEngine';
import type { QuickCapsule } from '@/lib/photo-cull/types';

const QUICK_TAG_ACCESSORY_ID = 'quick-tag-dock-kb';

interface Props {
  capsules: QuickCapsule[];
  allowCreateAlbum: boolean;
  onPressCapsule: (capsule: QuickCapsule) => void;
  onCreateAlbum: (albumName: string) => Promise<void>;
}

export function QuickTagDock({
  capsules,
  allowCreateAlbum,
  onPressCapsule,
  onCreateAlbum,
}: Props) {
  const insets = useSafeAreaInsets();
  const [modalOpen, setModalOpen] = useState(false);
  const [draftName, setDraftName] = useState('');
  const [activeId, setActiveId] = useState<string | null>(null);
  const activeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inputRef = useRef<TextInputInstance>(null);
  const iosAccessoryId = Platform.OS === 'ios' ? QUICK_TAG_ACCESSORY_ID : undefined;

  useEffect(() => {
    return () => {
      if (activeTimerRef.current) clearTimeout(activeTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!modalOpen || Platform.OS !== 'web') return;
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [modalOpen]);

  const closeModal = () => {
    Keyboard.dismiss();
    setModalOpen(false);
  };

  const handleConfirm = async () => {
    Keyboard.dismiss();
    const clean = draftName.trim();
    if (!clean) return;
    await onCreateAlbum(clean);
    setDraftName('');
    setModalOpen(false);
  };

  const handleTilePress = (cap: QuickCapsule) => {
    if (Platform.OS !== 'web') {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    }
    setActiveId(cap.id);
    if (activeTimerRef.current) clearTimeout(activeTimerRef.current);
    activeTimerRef.current = setTimeout(() => setActiveId(null), 260);
    onPressCapsule(cap);
  };

  return (
    <View style={styles.container}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.scrollRow}
      >
        {allowCreateAlbum && (
          <Pressable
            onPress={() => setModalOpen(true)}
            accessibilityRole="button"
            accessibilityLabel="新增快捷相册"
            style={({ pressed }) => [styles.tileWrap, pressed && { opacity: 0.72 }]}
          >
            <View style={[styles.tileBox, styles.addTileBox]}>
              <Ionicons name="add" size={20} color={AppTheme.textSecondary} />
            </View>
            <Text style={[styles.tileLabel, { color: AppTheme.textSecondary }]} numberOfLines={1}>
              新建
            </Text>
          </Pressable>
        )}

        {capsules.map((cap) => {
          const monogram = getCapsuleMonogram(cap.label);
          const highlighted = activeId === cap.id;
          return (
            <Pressable
              key={cap.id}
              onPress={() => handleTilePress(cap)}
              accessibilityRole="button"
              accessibilityLabel={`快捷归档：${cap.label}`}
              style={({ pressed }) => [styles.tileWrap, pressed && { opacity: 0.75, transform: [{ scale: 0.94 }] }]}
            >
              <View
                style={[
                  styles.tileBox,
                  {
                    borderColor: highlighted ? AppTheme.accentWarm : `${cap.accentColor}66`,
                    backgroundColor: highlighted ? 'rgba(255,179,71,0.18)' : '#14171F',
                  },
                ]}
              >
                <Text
                  style={[
                    styles.monogram,
                    { color: highlighted ? AppTheme.accentWarm : cap.accentColor },
                  ]}
                  numberOfLines={1}
                >
                  {monogram}
                </Text>
              </View>
              <Text
                style={[styles.tileLabel, highlighted && { color: AppTheme.accentWarm }]}
                numberOfLines={1}
              >
                {cap.label}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>

      <Modal
        visible={modalOpen}
        transparent
        animationType="fade"
        onShow={() => inputRef.current?.focus()}
        onRequestClose={closeModal}
      >
        <View style={styles.backdrop}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={Keyboard.dismiss}
            accessible={false}
          />
          <KeyboardAvoidingView
            style={styles.kav}
            behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
            pointerEvents="box-none"
          >
            <View
              style={[
                styles.dialogWrap,
                {
                  paddingTop: Math.max(insets.top + 12, 20),
                  paddingBottom: Math.max(insets.bottom + 12, 20),
                },
              ]}
              pointerEvents="box-none"
            >
              <View style={styles.dialog}>
                <View style={styles.dialogHeader}>
                  <Text style={styles.dialogTitle}>新增快捷相册磁贴</Text>
                  <View style={styles.dialogHeaderActions}>
                    <Pressable
                      onPress={Keyboard.dismiss}
                      hitSlop={8}
                      accessibilityRole="button"
                      accessibilityLabel="收起键盘"
                      style={({ pressed }) => [styles.dismissKbBtn, pressed && { opacity: 0.72 }]}
                    >
                      <Ionicons name="chevron-down" size={14} color={AppTheme.textSecondary} />
                      <Text style={styles.dismissKbText}>收起键盘</Text>
                    </Pressable>
                    <Pressable
                      onPress={closeModal}
                      hitSlop={8}
                      accessibilityRole="button"
                      accessibilityLabel="关闭弹窗"
                      style={({ pressed }) => [styles.closeBtn, pressed && { opacity: 0.72 }]}
                    >
                      <Ionicons name="close" size={18} color={AppTheme.textSecondary} />
                    </Pressable>
                  </View>
                </View>

                <ScrollView
                  style={styles.dialogScroll}
                  contentContainerStyle={styles.dialogScrollContent}
                  keyboardShouldPersistTaps="handled"
                  keyboardDismissMode="on-drag"
                  showsVerticalScrollIndicator={false}
                >
                  <Text style={styles.dialogDesc}>
                    点击磁贴将直接把当前照片归入该相册，并带飞出动画切到下一张。
                  </Text>
                  <TextInput
                    ref={inputRef}
                    value={draftName}
                    onChangeText={setDraftName}
                    placeholder="例如：宠物 / 建筑 / 凭证 / Barcelona"
                    placeholderTextColor={AppTheme.textSecondary}
                    style={styles.input}
                    returnKeyType="done"
                    submitBehavior="blurAndSubmit"
                    inputAccessoryViewID={iosAccessoryId}
                    onSubmitEditing={() => void handleConfirm()}
                  />
                  <View style={styles.dialogActions}>
                    <Pressable onPress={closeModal} style={styles.btnGhost}>
                      <Text style={styles.btnGhostText}>取消</Text>
                    </Pressable>
                    <Pressable onPress={() => void handleConfirm()} style={styles.btnPrimary}>
                      <Text style={styles.btnPrimaryText}>添加</Text>
                    </Pressable>
                  </View>
                </ScrollView>
              </View>
            </View>
          </KeyboardAvoidingView>
        </View>
        <KeyboardDoneAccessory nativeID={QUICK_TAG_ACCESSORY_ID} />
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    paddingTop: 4,
    paddingBottom: 4,
  },
  scrollRow: {
    paddingHorizontal: 14,
    gap: 10,
  },
  tileWrap: {
    width: 54,
    alignItems: 'center',
    gap: 4,
  },
  tileBox: {
    width: 50,
    height: 40,
    borderRadius: 11,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#14171F',
  },
  addTileBox: {
    borderColor: AppTheme.border,
    borderStyle: 'dashed',
    backgroundColor: 'rgba(255,255,255,0.03)',
  },
  monogram: {
    fontSize: 12,
    fontWeight: '800',
    letterSpacing: 0.4,
  },
  tileLabel: {
    color: AppTheme.textSecondary,
    fontSize: 10,
    fontWeight: '600',
    textAlign: 'center',
  },
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.74)',
  },
  kav: {
    flex: 1,
  },
  dialogWrap: {
    flex: 1,
    justifyContent: 'center',
    paddingHorizontal: 24,
  },
  dialog: {
    backgroundColor: AppTheme.surface,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: AppTheme.border,
    padding: 18,
    maxHeight: '100%',
    flexShrink: 1,
    width: '100%',
    maxWidth: 460,
    alignSelf: 'center',
  },
  dialogHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    marginBottom: 8,
    flexShrink: 0,
  },
  dialogHeaderActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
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
  dismissKbText: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontWeight: '600',
  },
  closeBtn: {
    width: 28,
    height: 28,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dialogScroll: {
    flexGrow: 0,
    flexShrink: 1,
  },
  dialogScrollContent: {
    gap: 10,
  },
  dialogTitle: {
    flex: 1,
    color: AppTheme.textPrimary,
    fontSize: 17,
    fontWeight: '700',
  },
  dialogDesc: {
    color: AppTheme.textSecondary,
    fontSize: 13,
  },
  input: {
    backgroundColor: AppTheme.background,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: AppTheme.border,
    color: AppTheme.textPrimary,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
  },
  dialogActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 10,
    marginTop: 4,
  },
  btnGhost: {
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  btnGhostText: {
    color: AppTheme.textSecondary,
    fontSize: 14,
    fontWeight: '600',
  },
  btnPrimary: {
    backgroundColor: AppTheme.accentWarm,
    borderRadius: 10,
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  btnPrimaryText: {
    color: '#090D14',
    fontSize: 14,
    fontWeight: '800',
  },
});
