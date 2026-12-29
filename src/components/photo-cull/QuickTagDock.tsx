import { Ionicons } from '@expo/vector-icons';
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
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { KeyboardDoneAccessory } from '@/components/KeyboardDoneAccessory';
import { AppTheme } from '@/constants/theme';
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
  const inputRef = useRef<TextInput>(null);
  const iosAccessoryId = Platform.OS === 'ios' ? QUICK_TAG_ACCESSORY_ID : undefined;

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

  return (
    <View style={styles.container}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.scrollRow}>
        {capsules.map((cap) => (
          <Pressable
            key={cap.id}
            onPress={() => onPressCapsule(cap)}
            style={({ pressed }) => [
              styles.pill,
              { borderColor: cap.accentColor },
              pressed && { opacity: 0.72 },
            ]}
          >
            <Ionicons
              name={cap.icon as React.ComponentProps<typeof Ionicons>['name']}
              size={14}
              color={cap.accentColor}
            />
            <Text style={styles.pillText}>{cap.label}</Text>
          </Pressable>
        ))}

        {allowCreateAlbum && (
          <Pressable
            onPress={() => setModalOpen(true)}
            style={({ pressed }) => [styles.pill, styles.addPill, pressed && { opacity: 0.72 }]}
          >
            <Ionicons name="add" size={15} color={AppTheme.textSecondary} />
            <Text style={[styles.pillText, { color: AppTheme.textSecondary }]}>新建胶囊</Text>
          </Pressable>
        )}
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
                  <Text style={styles.dialogTitle}>新增快捷相册胶囊</Text>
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
                  <Text style={styles.dialogDesc}>点击胶囊将直接把当前照片归入该相册并滑向下一张。</Text>
                  <TextInput
                    ref={inputRef}
                    value={draftName}
                    onChangeText={setDraftName}
                    placeholder="例如：宠物 / 建筑 / 凭证"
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
    paddingVertical: 6,
  },
  scrollRow: {
    paddingHorizontal: 14,
    gap: 8,
  },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 999,
    borderWidth: 1,
    backgroundColor: AppTheme.surfaceElevated,
  },
  addPill: {
    borderColor: AppTheme.border,
    borderStyle: 'dashed',
  },
  pillText: {
    color: AppTheme.textPrimary,
    fontSize: 13,
    fontWeight: '600',
  },
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.7)',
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
    backgroundColor: AppTheme.accent,
    borderRadius: 10,
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  btnPrimaryText: {
    color: '#fff',
    fontSize: 14,
    fontWeight: '700',
  },
});
