/**
 * 退出滑卡台底部轻抽屉（P6a · 单手拇指可达）：
 * - 当存在尚未提交/同步的草稿时拦截退出，不采用屏幕居中 Alert，全部按钮集中在下半屏黄金拇指热区；
 * - 提供「立即同步并退出（主推）」「同步并留在此处继续审（NAS 中途落库）」「暂存草稿直接退出（下次续审）」与「继续审片」。
 */
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import React from 'react';
import {
  ActivityIndicator,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppTheme } from '@/constants/theme';
import { useResponsiveLayout } from '@/lib/responsive/useResponsiveLayout';
import { formatBytes } from '@/lib/synology/formEncoding';

interface Props {
  visible: boolean;
  isNasMode: boolean;
  pendingCount: number;
  annotatedCount?: number;
  trashBytes: number;
  scopeTitle: string;
  progressLabel: string;
  hasRemainingCards: boolean;
  submitting: boolean;
  onSyncAndExit: () => void;
  onSyncAndContinueDeck?: () => void;
  onSaveDraftAndExit: () => void;
  onCancel: () => void;
}

export function DeckExitConfirmSheet({
  visible,
  isNasMode,
  pendingCount,
  annotatedCount,
  trashBytes,
  scopeTitle,
  progressLabel,
  hasRemainingCards,
  submitting,
  onSyncAndExit,
  onSyncAndContinueDeck,
  onSaveDraftAndExit,
  onCancel,
}: Props) {
  const insets = useSafeAreaInsets();
  const layout = useResponsiveLayout();

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={() => {
        if (!submitting) onCancel();
      }}
    >
      <View style={[styles.backdrop, layout.isWide && styles.backdropWide]}>
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={() => {
            if (!submitting) onCancel();
          }}
          accessible={false}
        />
        <View
          style={[
            styles.sheet,
            layout.isWide && styles.sheetWide,
            {
              marginBottom: layout.isWide ? Math.max(insets.bottom, 16) : 0,
              paddingBottom: layout.isWide ? 18 : Math.max(insets.bottom + 14, 20),
            },
          ]}
        >
          <View style={styles.handle} />

          <View style={styles.header}>
            <View style={styles.headerIconBox}>
              <Ionicons
                name={isNasMode ? 'cloud-upload-outline' : 'layers-outline'}
                size={20}
                color={AppTheme.accentWarm}
              />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.title}>
                {isNasMode
                  ? `还有 ${pendingCount} 张星标草稿未同步`
                  : `还有 ${pendingCount} 张待结算照片未提交`}
              </Text>
              <Text style={styles.subtitle} numberOfLines={2}>
                已自动保存当前断点（
                {typeof annotatedCount === 'number' && annotatedCount > 0
                  ? `当前已标注 ${annotatedCount} 张 · `
                  : ''}
                {scopeTitle} · {progressLabel}
                {!isNasMode && trashBytes > 0 ? ` · 预计释放 ${formatBytes(trashBytes)}` : ''}）
              </Text>
            </View>
          </View>

          <View style={styles.actions}>
            <Pressable
              onPress={() => {
                if (Platform.OS !== 'web') {
                  void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
                }
                onSyncAndExit();
              }}
              disabled={submitting}
              accessibilityRole="button"
              accessibilityLabel={
                isNasMode
                  ? `立即同步 ${pendingCount} 张星标并退出`
                  : `立即结算 ${pendingCount} 张并退出`
              }
              style={({ pressed }) => [
                styles.primaryBtn,
                submitting && { opacity: 0.72 },
                pressed && !submitting && { opacity: 0.86 },
              ]}
            >
              {submitting ? (
                <ActivityIndicator size="small" color="#090D14" />
              ) : (
                <Ionicons
                  name={isNasMode ? 'cloud-done' : 'checkmark-done-circle'}
                  size={18}
                  color="#090D14"
                />
              )}
              <Text style={styles.primaryBtnText}>
                {submitting
                  ? isNasMode
                    ? '正在写回群晖星标...'
                    : '正在提交结算...'
                  : isNasMode
                    ? `立即同步 ${pendingCount} 张星标并退出`
                    : `立即结算 ${pendingCount} 张并退出`}
              </Text>
            </Pressable>

            {isNasMode && hasRemainingCards && onSyncAndContinueDeck ? (
              <Pressable
                onPress={() => {
                  if (Platform.OS !== 'web') {
                    void Haptics.selectionAsync();
                  }
                  onSyncAndContinueDeck();
                }}
                disabled={submitting}
                accessibilityRole="button"
                accessibilityLabel="同步本批星标并留在此处继续审"
                style={({ pressed }) => [
                  styles.secondaryHighlightBtn,
                  submitting && { opacity: 0.5 },
                  pressed && !submitting && { opacity: 0.82 },
                ]}
              >
                <Ionicons name="sync-outline" size={16} color={AppTheme.accentWarm} />
                <Text style={styles.secondaryHighlightText}>
                  同步本批星标并留在此处继续审
                </Text>
              </Pressable>
            ) : null}

            <Pressable
              onPress={() => {
                if (Platform.OS !== 'web') {
                  void Haptics.selectionAsync();
                }
                onSaveDraftAndExit();
              }}
              disabled={submitting}
              accessibilityRole="button"
              accessibilityLabel="暂存草稿直接退出，下次从此处续审"
              style={({ pressed }) => [
                styles.draftExitBtn,
                submitting && { opacity: 0.5 },
                pressed && !submitting && { opacity: 0.8 },
              ]}
            >
              <Ionicons name="bookmark-outline" size={16} color={AppTheme.textPrimary} />
              <Text style={styles.draftExitBtnText}>
                暂存草稿直接退出（下次从此处续审）
              </Text>
            </Pressable>

            <Pressable
              onPress={onCancel}
              disabled={submitting}
              accessibilityRole="button"
              accessibilityLabel="取消并返回继续审片"
              style={({ pressed }) => [
                styles.cancelBtn,
                submitting && { opacity: 0.45 },
                pressed && !submitting && { opacity: 0.72 },
              ]}
            >
              <Text style={styles.cancelBtnText}>取消 · 继续审片</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.72)',
    justifyContent: 'flex-end',
  },
  backdropWide: {
    paddingHorizontal: 16,
  },
  sheet: {
    backgroundColor: AppTheme.surface,
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    borderTopWidth: 1,
    borderColor: 'rgba(255,255,255,0.12)',
    paddingHorizontal: 16,
    paddingTop: 10,
    gap: 14,
  },
  sheetWide: {
    width: '100%',
    maxWidth: 640,
    alignSelf: 'center',
    borderRadius: 24,
    borderWidth: 1,
  },
  handle: {
    width: 38,
    height: 4,
    borderRadius: 2,
    backgroundColor: 'rgba(255,255,255,0.22)',
    alignSelf: 'center',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  headerIconBox: {
    width: 40,
    height: 40,
    borderRadius: 12,
    backgroundColor: 'rgba(255,179,71,0.14)',
    borderWidth: 1,
    borderColor: 'rgba(255,179,71,0.45)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    color: AppTheme.textPrimary,
    fontSize: 16,
    fontWeight: '800',
  },
  subtitle: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    lineHeight: 17,
    marginTop: 2,
    fontVariant: ['tabular-nums'],
  },
  actions: {
    gap: 9,
  },
  primaryBtn: {
    minHeight: 48,
    borderRadius: 13,
    backgroundColor: AppTheme.accentWarm,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 14,
  },
  primaryBtnText: {
    color: '#090D14',
    fontSize: 15,
    fontWeight: '800',
  },
  secondaryHighlightBtn: {
    minHeight: 44,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: 'rgba(255,179,71,0.52)',
    backgroundColor: 'rgba(255,179,71,0.1)',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    paddingHorizontal: 14,
  },
  secondaryHighlightText: {
    color: AppTheme.accentWarm,
    fontSize: 13,
    fontWeight: '700',
  },
  draftExitBtn: {
    minHeight: 46,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.16)',
    backgroundColor: AppTheme.background,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    paddingHorizontal: 14,
  },
  draftExitBtnText: {
    color: AppTheme.textPrimary,
    fontSize: 13,
    fontWeight: '700',
  },
  cancelBtn: {
    minHeight: 44,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cancelBtnText: {
    color: AppTheme.textSecondary,
    fontSize: 13,
    fontWeight: '700',
  },
});
