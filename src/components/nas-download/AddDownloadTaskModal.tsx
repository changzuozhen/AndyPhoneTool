import { Ionicons } from '@expo/vector-icons';
import type * as DocumentPicker from 'expo-document-picker';
import React, { useRef } from 'react';
import {
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  type ScrollViewInstance,
  StyleSheet,
  Text,
  TextInput,
  type TextInputInstance,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { KeyboardDoneAccessory } from '@/components/KeyboardDoneAccessory';
import { ActionButton, NoticeBanner } from '@/components/ui';
import { AppTheme, DesignTokens, computeMinTouchHitSlop } from '@/constants/theme';
import {
  copyDiagnosticReportToClipboard,
  exportDiagnosticLogFile,
} from '@/lib/diagnostics/diagnosticExport';
import { useResponsiveLayout } from '@/lib/responsive/useResponsiveLayout';

const NAS_ADD_ACCESSORY_IDS = {
  uri: 'nas-download-add-uri-kb',
  dest: 'nas-download-add-dest-kb',
} as const;

const COMPACT_BTN_HIT_SLOP = computeMinTouchHitSlop(28);

export interface AddDownloadTaskModalProps {
  visible: boolean;
  isDemoMode: boolean;
  uriInput: string;
  onChangeUri: (text: string) => void;
  destInput: string;
  onChangeDest: (text: string) => void;
  pickedFile: DocumentPicker.DocumentPickerAsset | null;
  onClearPickedFile: () => void;
  onPasteClipboard: () => void;
  onPickTorrent: () => void;
  onOpenFolderPicker: () => void;
  onSubmit: () => void;
  onClose: () => void;
  busy: boolean;
  errorMessage: string | null;
  floatingDebugEnabled: boolean;
}

export function AddDownloadTaskModal({
  visible,
  isDemoMode,
  uriInput,
  onChangeUri,
  destInput,
  onChangeDest,
  pickedFile,
  onClearPickedFile,
  onPasteClipboard,
  onPickTorrent,
  onOpenFolderPicker,
  onSubmit,
  onClose,
  busy,
  errorMessage,
  floatingDebugEnabled,
}: AddDownloadTaskModalProps): React.JSX.Element {
  const insets = useSafeAreaInsets();
  const layout = useResponsiveLayout();
  const addScrollRef = useRef<ScrollViewInstance>(null);
  const uriInputRef = useRef<TextInputInstance>(null);
  const destInputRef = useRef<TextInputInstance>(null);

  const iosAccessoryId = (id: string) => (Platform.OS === 'ios' ? id : undefined);

  const handleDestSubmit = () => {
    Keyboard.dismiss();
    if (!busy && (uriInput.trim() || pickedFile)) {
      onSubmit();
    }
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.modalBackdrop}>
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={Keyboard.dismiss}
          accessible={false}
        />
        <KeyboardAvoidingView
          style={styles.modalKav}
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          pointerEvents="box-none"
        >
          <View
            style={[
              styles.modalCardWrap,
              {
                paddingTop: Math.max(insets.top + 12, 20),
                paddingBottom: Math.max(insets.bottom + 12, 20),
              },
            ]}
            pointerEvents="box-none"
          >
            <View style={[styles.modalCard, { maxWidth: layout.modalMaxWidth }]}>
              <View style={styles.modalHeader}>
                <Text style={styles.modalTitle}>
                  {isDemoMode ? '新建模拟下载任务（离线演示）' : '新建下载任务'}
                </Text>
                <View style={styles.modalHeaderActions}>
                  <Pressable
                    onPress={Keyboard.dismiss}
                    hitSlop={8}
                    accessibilityRole="button"
                    accessibilityLabel="收起键盘"
                    style={({ pressed }) => [
                      styles.dismissKbBtn,
                      pressed && styles.pressed,
                    ]}
                  >
                    <Ionicons
                      name="chevron-down"
                      size={14}
                      color={AppTheme.textSecondary}
                    />
                    <Text style={styles.dismissKbText}>收起键盘</Text>
                  </Pressable>
                  <Pressable
                    onPress={onClose}
                    hitSlop={8}
                    accessibilityRole="button"
                    accessibilityLabel="关闭弹窗"
                    style={({ pressed }) => [
                      styles.modalCloseBtn,
                      pressed && styles.pressed,
                    ]}
                  >
                    <Ionicons name="close" size={18} color={AppTheme.textSecondary} />
                  </Pressable>
                </View>
              </View>

              <ScrollView
                ref={addScrollRef}
                style={styles.modalScroll}
                contentContainerStyle={styles.modalScrollContent}
                keyboardShouldPersistTaps="handled"
                keyboardDismissMode="on-drag"
                showsVerticalScrollIndicator={false}
              >
                {isDemoMode ? (
                  <NoticeBanner
                    tone="warm"
                    message="当前处于离线演示预览，提交后仅在本地生成模拟任务，不会发往真实群晖 NAS。"
                  />
                ) : null}

                <View style={styles.quickBtnRow}>
                  <ActionButton
                    label="粘贴剪贴板链接"
                    icon="clipboard-outline"
                    size="sm"
                    variant="outline"
                    style={styles.flexBtn}
                    onPress={onPasteClipboard}
                  />
                  <ActionButton
                    label="选择 .torrent 种子"
                    icon="document-attach-outline"
                    size="sm"
                    variant="warmOutline"
                    style={styles.flexBtn}
                    onPress={onPickTorrent}
                  />
                </View>

                {pickedFile ? (
                  <View style={styles.pickedBox}>
                    <Ionicons
                      name="document-text-outline"
                      size={17}
                      color={AppTheme.accentWarm}
                    />
                    <Text style={styles.pickedName} numberOfLines={1}>
                      种子文件：{pickedFile.name}
                    </Text>
                    <Pressable
                      onPress={onClearPickedFile}
                      hitSlop={COMPACT_BTN_HIT_SLOP}
                      accessibilityRole="button"
                      accessibilityLabel="移除已选种子文件"
                    >
                      <Ionicons
                        name="close-circle"
                        size={18}
                        color={AppTheme.textSecondary}
                      />
                    </Pressable>
                  </View>
                ) : (
                  <TextInput
                    ref={uriInputRef}
                    value={uriInput}
                    onChangeText={onChangeUri}
                    placeholder="粘贴 magnet:?xt=urn:btih:... 或 https:// 直链"
                    placeholderTextColor={AppTheme.textSecondary}
                    autoCapitalize="none"
                    autoCorrect={false}
                    multiline
                    returnKeyType="next"
                    submitBehavior="submit"
                    inputAccessoryViewID={iosAccessoryId(NAS_ADD_ACCESSORY_IDS.uri)}
                    onSubmitEditing={() => destInputRef.current?.focus()}
                    style={[styles.input, styles.multilineInput]}
                  />
                )}

                <View style={styles.destSection}>
                  <Text style={styles.fieldLabel}>NAS 保存目录（可选，留空使用群晖默认下载目录）</Text>
                  <View style={styles.destRow}>
                    <TextInput
                      ref={destInputRef}
                      value={destInput}
                      onChangeText={onChangeDest}
                      placeholder="如 downloads/movies"
                      placeholderTextColor={AppTheme.textSecondary}
                      autoCapitalize="none"
                      autoCorrect={false}
                      returnKeyType="done"
                      submitBehavior="blurAndSubmit"
                      inputAccessoryViewID={iosAccessoryId(NAS_ADD_ACCESSORY_IDS.dest)}
                      onFocus={() => {
                        setTimeout(
                          () => addScrollRef.current?.scrollToEnd({ animated: true }),
                          120,
                        );
                      }}
                      onSubmitEditing={handleDestSubmit}
                      style={[styles.input, styles.flexInput]}
                    />
                    <Pressable
                      onPress={onOpenFolderPicker}
                      hitSlop={computeMinTouchHitSlop(42, 42)}
                      accessibilityRole="button"
                      accessibilityLabel="浏览 NAS 目标目录"
                      style={({ pressed }) => [styles.browseBtn, pressed && styles.pressed]}
                    >
                      <Ionicons
                        name="folder-open-outline"
                        size={18}
                        color={AppTheme.textPrimary}
                      />
                    </Pressable>
                  </View>
                </View>

                {errorMessage ? (
                  <View style={styles.modalErrorBoxCol}>
                    <View style={styles.modalErrorRow}>
                      <Ionicons name="alert-circle" size={15} color={AppTheme.danger} />
                      <Text style={styles.modalErrorText}>{errorMessage}</Text>
                    </View>
                    {!floatingDebugEnabled ? (
                      <View style={styles.diagActionsRow}>
                        <ActionButton
                          label="复制诊断"
                          size="sm"
                          variant="secondary"
                          onPress={() => void copyDiagnosticReportToClipboard()}
                        />
                        <ActionButton
                          label="导出日志"
                          size="sm"
                          variant="outline"
                          onPress={() => void exportDiagnosticLogFile()}
                        />
                      </View>
                    ) : null}
                  </View>
                ) : null}

                <ActionButton
                  label={
                    busy
                      ? '正在提交…'
                      : isDemoMode
                        ? '添加到离线演示队列'
                        : '投递到群晖 Download Station'
                  }
                  variant={isDemoMode ? 'warm' : 'primary'}
                  loading={busy}
                  disabled={busy}
                  fullWidth
                  onPress={onSubmit}
                />

                <Pressable
                  onPress={onClose}
                  hitSlop={COMPACT_BTN_HIT_SLOP}
                  style={styles.cancelLink}
                >
                  <Text style={styles.cancelLinkText}>取消</Text>
                </Pressable>
              </ScrollView>
            </View>
          </View>
        </KeyboardAvoidingView>
      </View>

      {!pickedFile ? <KeyboardDoneAccessory nativeID={NAS_ADD_ACCESSORY_IDS.uri} /> : null}
      <KeyboardDoneAccessory nativeID={NAS_ADD_ACCESSORY_IDS.dest} />
    </Modal>
  );
}

const styles = StyleSheet.create({
  modalBackdrop: {
    flex: 1,
    backgroundColor: AppTheme.overlayScrim,
  },
  modalKav: {
    flex: 1,
  },
  modalCardWrap: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 16,
  },
  modalCard: {
    width: '100%',
    maxHeight: '88%',
    backgroundColor: AppTheme.surface,
    borderRadius: DesignTokens.radius.xxl,
    borderWidth: 1,
    borderColor: AppTheme.border,
    overflow: 'hidden',
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 13,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: AppTheme.border,
  },
  modalTitle: {
    color: AppTheme.textPrimary,
    fontSize: 16,
    fontWeight: '700',
  },
  modalHeaderActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  dismissKbBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: DesignTokens.radius.pill,
    backgroundColor: AppTheme.surfaceElevated,
    borderWidth: 1,
    borderColor: AppTheme.borderInteractive,
  },
  dismissKbText: {
    color: AppTheme.textSecondary,
    fontSize: 11.5,
    fontWeight: '600',
  },
  modalCloseBtn: {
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
  modalScroll: {
    maxHeight: '100%',
  },
  modalScrollContent: {
    padding: 16,
    gap: 13,
  },
  quickBtnRow: {
    flexDirection: 'row',
    gap: 8,
  },
  flexBtn: {
    flex: 1,
  },
  pickedBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: DesignTokens.surface.recessed,
    borderRadius: DesignTokens.radius.lg,
    borderWidth: 1,
    borderColor: 'rgba(255, 179, 71, 0.4)',
    paddingHorizontal: 12,
    paddingVertical: 11,
  },
  pickedName: {
    flex: 1,
    color: AppTheme.textPrimary,
    fontSize: 13.5,
    fontWeight: '600',
  },
  input: {
    backgroundColor: DesignTokens.surface.recessed,
    borderRadius: DesignTokens.radius.lg,
    borderWidth: 1,
    borderColor: AppTheme.border,
    paddingHorizontal: 12,
    paddingVertical: 11,
    color: AppTheme.textPrimary,
    fontSize: 14,
  },
  multilineInput: {
    minHeight: 76,
    textAlignVertical: 'top',
  },
  destSection: {
    gap: 6,
  },
  fieldLabel: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    fontWeight: '600',
  },
  destRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  flexInput: {
    flex: 1,
  },
  browseBtn: {
    width: 44,
    height: 44,
    borderRadius: DesignTokens.radius.lg,
    backgroundColor: AppTheme.surfaceElevated,
    borderWidth: 1,
    borderColor: AppTheme.borderInteractive,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalErrorBoxCol: {
    backgroundColor: DesignTokens.readOnly.badgeDangerBg,
    borderRadius: DesignTokens.radius.md,
    borderWidth: 1,
    borderColor: 'rgba(255, 107, 107, 0.35)',
    padding: 11,
    gap: 8,
  },
  modalErrorRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 6,
  },
  modalErrorText: {
    flex: 1,
    color: AppTheme.danger,
    fontSize: 12.5,
    lineHeight: 17,
  },
  diagActionsRow: {
    flexDirection: 'row',
    gap: 8,
  },
  cancelLink: {
    alignSelf: 'flex-end',
    paddingTop: 4,
  },
  cancelLinkText: {
    color: AppTheme.textSecondary,
    fontSize: 13,
  },
});
