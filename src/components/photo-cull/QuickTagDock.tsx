import { Ionicons } from '@expo/vector-icons';
import React, { useState } from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { AppTheme } from '@/constants/theme';
import type { QuickCapsule } from '@/lib/photo-cull/types';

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
  const [modalOpen, setModalOpen] = useState(false);
  const [draftName, setDraftName] = useState('');

  const handleConfirm = async () => {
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

      <Modal visible={modalOpen} transparent animationType="fade" onRequestClose={() => setModalOpen(false)}>
        <View style={styles.backdrop}>
          <View style={styles.dialog}>
            <Text style={styles.dialogTitle}>新增快捷相册胶囊</Text>
            <Text style={styles.dialogDesc}>点击胶囊将直接把当前照片归入该相册并滑向下一张。</Text>
            <TextInput
              value={draftName}
              onChangeText={setDraftName}
              placeholder="例如：宠物 / 建筑 / 凭证"
              placeholderTextColor={AppTheme.textSecondary}
              style={styles.input}
              autoFocus
            />
            <View style={styles.dialogActions}>
              <Pressable onPress={() => setModalOpen(false)} style={styles.btnGhost}>
                <Text style={styles.btnGhostText}>取消</Text>
              </Pressable>
              <Pressable onPress={() => void handleConfirm()} style={styles.btnPrimary}>
                <Text style={styles.btnPrimaryText}>添加</Text>
              </Pressable>
            </View>
          </View>
        </View>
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
    justifyContent: 'center',
    padding: 24,
  },
  dialog: {
    backgroundColor: AppTheme.surface,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: AppTheme.border,
    padding: 18,
    gap: 10,
  },
  dialogTitle: {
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
