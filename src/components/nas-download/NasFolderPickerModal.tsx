import { Ionicons } from '@expo/vector-icons';
import React, { useMemo } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import { ActionButton } from '@/components/ui';
import { AppTheme, DesignTokens, computeMinTouchHitSlop } from '@/constants/theme';
import { useResponsiveLayout } from '@/lib/responsive/useResponsiveLayout';
import type { NasFolderNode } from '@/lib/synology/downloadStationClient';
import { buildNasFolderBreadcrumbs } from '@/lib/synology/formEncoding';

const COMPACT_BTN_HIT_SLOP = computeMinTouchHitSlop(28);

export interface NasFolderPickerModalProps {
  visible: boolean;
  folderStack: readonly string[];
  folders: readonly NasFolderNode[];
  loading: boolean;
  onEnterFolder: (folder: NasFolderNode) => void;
  onNavigateBreadcrumb: (targetDepth: number) => void;
  onSelectPath: (cleanRelativePath: string) => void;
  onClose: () => void;
}

export function NasFolderPickerModal({
  visible,
  folderStack,
  folders,
  loading,
  onEnterFolder,
  onNavigateBreadcrumb,
  onSelectPath,
  onClose,
}: NasFolderPickerModalProps): React.JSX.Element {
  const layout = useResponsiveLayout();
  const breadcrumbs = useMemo(
    () => buildNasFolderBreadcrumbs(folderStack),
    [folderStack],
  );
  const currentFolderPath =
    folderStack.length > 0 ? folderStack[folderStack.length - 1] : null;

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={onClose}
          accessible={false}
        />
        <View style={[styles.card, { maxWidth: layout.modalMaxWidth }]}>
          <View style={styles.headerRow}>
            {folderStack.length > 0 ? (
              <Pressable
                onPress={() => onNavigateBreadcrumb(folderStack.length - 1)}
                disabled={loading}
                hitSlop={COMPACT_BTN_HIT_SLOP}
                accessibilityRole="button"
                accessibilityLabel="返回上一级目录"
                style={({ pressed }) => [
                  styles.upBtn,
                  loading && styles.disabled,
                  pressed && styles.pressed,
                ]}
              >
                <Ionicons name="arrow-back" size={14} color={AppTheme.accent} />
                <Text style={styles.upBtnText}>上一级</Text>
              </Pressable>
            ) : null}
            <Text style={styles.title} numberOfLines={1}>
              选择 NAS 保存目录
            </Text>
            <Pressable
              onPress={onClose}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="关闭目录选择弹窗"
              style={({ pressed }) => [styles.closeIconBtn, pressed && styles.pressed]}
            >
              <Ionicons name="close" size={18} color={AppTheme.textSecondary} />
            </Pressable>
          </View>

          {/* 可点击面包屑路径导航 */}
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.breadcrumbBar}
          >
            {breadcrumbs.map((crumb, idx) => {
              const isCurrent = idx === breadcrumbs.length - 1;
              return (
                <View key={`${crumb.depth}-${crumb.path}`} style={styles.crumbItemWrap}>
                  {idx > 0 ? (
                    <Ionicons
                      name="chevron-forward"
                      size={12}
                      color={AppTheme.textTertiary}
                    />
                  ) : null}
                  <Pressable
                    disabled={isCurrent || loading}
                    onPress={() => onNavigateBreadcrumb(crumb.depth)}
                    hitSlop={COMPACT_BTN_HIT_SLOP}
                    accessibilityRole="button"
                    accessibilityState={{ selected: isCurrent }}
                    style={({ pressed }) => [
                      styles.crumbChip,
                      isCurrent && styles.crumbChipActive,
                      pressed && !isCurrent && styles.pressed,
                    ]}
                  >
                    {crumb.depth === 0 ? (
                      <Ionicons
                        name="server-outline"
                        size={12}
                        color={isCurrent ? AppTheme.accent : AppTheme.textSecondary}
                      />
                    ) : null}
                    <Text
                      style={[
                        styles.crumbText,
                        isCurrent && styles.crumbTextActive,
                      ]}
                      numberOfLines={1}
                    >
                      {crumb.label}
                    </Text>
                  </Pressable>
                </View>
              );
            })}
          </ScrollView>

          {loading ? (
            <View style={styles.loadingWrap}>
              <ActivityIndicator color={AppTheme.accent} />
              <Text style={styles.loadingText}>正在读取目录列表…</Text>
            </View>
          ) : folders.length === 0 ? (
            <View style={styles.emptyWrap}>
              <Ionicons
                name="folder-open-outline"
                size={28}
                color={AppTheme.textTertiary}
              />
              <Text style={styles.emptyTitle}>
                {currentFolderPath
                  ? '此目录下没有子文件夹'
                  : '未读取到可用的 NAS 共享文件夹'}
              </Text>
              <Text style={styles.emptySub}>
                {currentFolderPath
                  ? '可直接点击下方「选当前目录」将下载文件保存到此处，或点「上一级」返回。'
                  : '请确认当前群晖账号拥有 File Station / Download Station 共享文件夹访问权限。'}
              </Text>
            </View>
          ) : (
            <ScrollView style={styles.listScroll}>
              {folders.map((f, idx) => (
                <View
                  key={f.path}
                  style={[
                    styles.folderRow,
                    idx < folders.length - 1 && styles.folderRowBorder,
                  ]}
                >
                  <Pressable
                    onPress={() => onEnterFolder(f)}
                    hitSlop={COMPACT_BTN_HIT_SLOP}
                    accessibilityRole="button"
                    accessibilityLabel={`进入子目录 ${f.name}`}
                    style={({ pressed }) => [styles.folderMain, pressed && styles.pressed]}
                  >
                    <Ionicons name="folder" size={17} color={AppTheme.accentWarm} />
                    <Text style={styles.folderName} numberOfLines={1}>
                      {f.name}
                    </Text>
                    <Ionicons
                      name="chevron-forward"
                      size={14}
                      color={DesignTokens.text.tertiary}
                    />
                  </Pressable>
                  <ActionButton
                    label="选此目录"
                    size="sm"
                    variant="outline"
                    onPress={() => onSelectPath(f.path.replace(/^\/+/, ''))}
                  />
                </View>
              ))}
            </ScrollView>
          )}

          <View style={styles.footerRow}>
            {currentFolderPath ? (
              <ActionButton
                label={`选当前目录（${currentFolderPath.replace(/^\/+/, '')}）`}
                icon="checkmark-circle-outline"
                size="sm"
                variant="primary"
                style={styles.flexBtn}
                disabled={loading}
                onPress={() => onSelectPath(currentFolderPath.replace(/^\/+/, ''))}
              />
            ) : null}
            <ActionButton
              label="关闭"
              size="sm"
              variant="secondary"
              onPress={onClose}
            />
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: AppTheme.overlayScrim,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 18,
  },
  card: {
    width: '100%',
    maxHeight: '78%',
    backgroundColor: AppTheme.surface,
    borderRadius: DesignTokens.radius.xxl,
    borderWidth: 1,
    borderColor: AppTheme.border,
    padding: 16,
    gap: 12,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  upBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: DesignTokens.radius.pill,
    backgroundColor: DesignTokens.interactive.outlineAccentBg,
    borderWidth: 1,
    borderColor: DesignTokens.interactive.outlineAccentBorder,
  },
  upBtnText: {
    color: AppTheme.accent,
    fontSize: 12,
    fontWeight: '700',
  },
  title: {
    flex: 1,
    color: AppTheme.textPrimary,
    fontSize: 16,
    fontWeight: '700',
  },
  closeIconBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: AppTheme.surfaceElevated,
  },
  pressed: {
    opacity: DesignTokens.interactive.pressedOpacity,
  },
  disabled: {
    opacity: DesignTokens.interactive.disabledOpacity,
  },
  breadcrumbBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingVertical: 2,
  },
  crumbItemWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  crumbChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: DesignTokens.radius.sm,
    backgroundColor: DesignTokens.surface.recessed,
    borderWidth: 1,
    borderColor: AppTheme.border,
  },
  crumbChipActive: {
    borderColor: DesignTokens.interactive.outlineAccentBorder,
    backgroundColor: DesignTokens.interactive.outlineAccentBg,
  },
  crumbText: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    fontWeight: '600',
  },
  crumbTextActive: {
    color: AppTheme.accent,
    fontWeight: '700',
  },
  loadingWrap: {
    paddingVertical: 28,
    alignItems: 'center',
    gap: 8,
  },
  loadingText: {
    color: AppTheme.textSecondary,
    fontSize: 12.5,
  },
  emptyWrap: {
    paddingVertical: 22,
    paddingHorizontal: 10,
    alignItems: 'center',
    gap: 6,
    backgroundColor: DesignTokens.surface.recessed,
    borderRadius: DesignTokens.radius.lg,
  },
  emptyTitle: {
    color: AppTheme.textPrimary,
    fontSize: 13.5,
    fontWeight: '700',
    textAlign: 'center',
  },
  emptySub: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    lineHeight: 17,
    textAlign: 'center',
  },
  listScroll: {
    maxHeight: 280,
    backgroundColor: DesignTokens.surface.recessed,
    borderRadius: DesignTokens.radius.lg,
    borderWidth: 1,
    borderColor: AppTheme.border,
  },
  folderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  folderRowBorder: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: AppTheme.border,
  },
  folderMain: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 4,
  },
  folderName: {
    flex: 1,
    color: AppTheme.textPrimary,
    fontSize: 13.5,
    fontWeight: '600',
  },
  footerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 8,
    paddingTop: 2,
  },
  flexBtn: {
    flex: 1,
  },
});
