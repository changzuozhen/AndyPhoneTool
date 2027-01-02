/**
 * 相机评审预设新建 / 编辑弹窗（Layer 2c）：
 * - 支持配置预设名称、空间（共享/个人）、目录路径、同词干成组、默认筛选与仅标星安全护栏；
 * - 严格遵循 KeyboardAvoidingView + ScrollView + 1:1 唯一 KeyboardDoneAccessory 键盘规范。
 */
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
  Switch,
  Text,
  TextInput,
  type TextInputInstance,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { KeyboardDoneAccessory } from '@/components/KeyboardDoneAccessory';
import { ActionButton } from '@/components/ui';
import { AppTheme } from '@/constants/theme';
import { normalizePresetFolderPath } from '@/lib/photo-cull/cullPersistence';
import type {
  CameraReviewPreset,
  NasRatingFilter,
  SynologyPhotosSpace,
} from '@/lib/photo-cull/types';
import type { TimeAnchor } from '@/lib/photo-cull/timeAnchorModel';

const PRESET_ACCESSORY_IDS = {
  name: 'photo-cull-preset-name-kb',
  folder: 'photo-cull-preset-folder-kb',
} as const;

interface Props {
  visible: boolean;
  editingPreset: CameraReviewPreset | null;
  initialDraft?: {
    space?: SynologyPhotosSpace;
    folderPath?: string;
    name?: string;
    timeAnchorId?: string | null;
  } | null;
  onSave: (draft: Omit<CameraReviewPreset, 'id'> & { id?: string }) => void;
  onDelete?: (presetId: string) => void;
  onOpenFolderTree?: (currentSpace: SynologyPhotosSpace) => void;
  timeAnchors?: readonly TimeAnchor[];
  onCreateTimeAnchor?: () => void;
  onClose: () => void;
}

export function CameraPresetModal({
  visible,
  editingPreset,
  initialDraft,
  onSave,
  onDelete,
  onOpenFolderTree,
  timeAnchors = [],
  onCreateTimeAnchor,
  onClose,
}: Props) {
  const insets = useSafeAreaInsets();
  const [name, setName] = useState('');
  const [space, setSpace] = useState<SynologyPhotosSpace>('shared');
  const [folderPath, setFolderPath] = useState('/camera-inbox');
  const [enableStemGrouping, setEnableStemGrouping] = useState(true);
  const [defaultFilter, setDefaultFilter] = useState<NasRatingFilter>('unrated');
  const [starOnlyGuard, setStarOnlyGuard] = useState(true);
  const [timeAnchorId, setTimeAnchorId] = useState<string | null>(null);
  const [pinned, setPinned] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);

  const nameRef = useRef<TextInputInstance>(null);
  const folderRef = useRef<TextInputInstance>(null);
  const iosAccessory = (id: string) => (Platform.OS === 'ios' ? id : undefined);

  useEffect(() => {
    if (!visible) return;
    setValidationError(null);
    if (editingPreset) {
      setName(editingPreset.name);
      setSpace(editingPreset.space);
      setFolderPath(editingPreset.folderPath);
      setEnableStemGrouping(editingPreset.enableStemGrouping);
      setDefaultFilter(editingPreset.defaultFilter);
      setStarOnlyGuard(editingPreset.starOnlyGuard);
      setTimeAnchorId(
        initialDraft && 'timeAnchorId' in initialDraft
          ? (initialDraft.timeAnchorId ?? null)
          : (editingPreset.timeAnchorId ?? null),
      );
      setPinned(Boolean(editingPreset.pinned));
    } else {
      setName(initialDraft?.name ?? '微单收件箱');
      setSpace(initialDraft?.space ?? 'shared');
      setFolderPath(initialDraft?.folderPath ?? '/camera-inbox');
      setEnableStemGrouping(true);
      setDefaultFilter('unrated');
      setStarOnlyGuard(true);
      setTimeAnchorId(initialDraft?.timeAnchorId ?? null);
      setPinned(false);
    }
  }, [editingPreset, initialDraft, visible]);

  const handleClose = () => {
    Keyboard.dismiss();
    onClose();
  };

  const handleSubmit = () => {
    Keyboard.dismiss();
    const cleanPath = normalizePresetFolderPath(folderPath);
    if (!cleanPath || cleanPath === '/') {
      setValidationError('请输入具体的相机导入目录路径（如 /camera-inbox）');
      return;
    }
    const cleanName = name.trim() || cleanPath.split('/').filter(Boolean).pop() || '相机预设';
    onSave({
      id: editingPreset?.id,
      name: cleanName,
      space,
      folderPath: cleanPath,
      enableStemGrouping,
      defaultFilter,
      starOnlyGuard,
      timeAnchorId: timeAnchorId ?? null,
      pinned,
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
                  {editingPreset ? '编辑相机评审预设' : '新建相机评审预设'}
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
                  <Text style={styles.label}>预设名称</Text>
                  <TextInput
                    ref={nameRef}
                    value={name}
                    onChangeText={(t) => {
                      setName(t);
                      setValidationError(null);
                    }}
                    placeholder="如 微单收件箱 / SD 卡导入"
                    placeholderTextColor={AppTheme.textSecondary}
                    returnKeyType="next"
                    submitBehavior="submit"
                    inputAccessoryViewID={iosAccessory(PRESET_ACCESSORY_IDS.name)}
                    onSubmitEditing={() => folderRef.current?.focus()}
                    style={styles.input}
                  />
                </View>

                <View style={styles.fieldGroup}>
                  <Text style={styles.label}>所属相册空间</Text>
                  <View style={styles.segRow}>
                    {(
                      [
                        { id: 'shared', label: '共享空间' },
                        { id: 'personal', label: '个人空间' },
                      ] as const
                    ).map((opt) => (
                      <Pressable
                        key={opt.id}
                        onPress={() => setSpace(opt.id)}
                        style={[styles.segBtn, space === opt.id && styles.segBtnActive]}
                      >
                        <Text
                          style={[
                            styles.segText,
                            space === opt.id && { color: '#090D14' },
                          ]}
                        >
                          {opt.label}
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                </View>

                <View style={styles.fieldGroup}>
                  <View style={styles.labelRow}>
                    <Text style={styles.label}>目录路径</Text>
                    {onOpenFolderTree && (
                      <Pressable
                        onPress={() => {
                          Keyboard.dismiss();
                          onOpenFolderTree(space);
                        }}
                        hitSlop={6}
                      >
                        <Text style={styles.pickLink}>从目录树点选</Text>
                      </Pressable>
                    )}
                  </View>
                  <TextInput
                    ref={folderRef}
                    value={folderPath}
                    onChangeText={(t) => {
                      setFolderPath(t);
                      setValidationError(null);
                    }}
                    placeholder="如 /camera-inbox"
                    placeholderTextColor={AppTheme.textSecondary}
                    autoCapitalize="none"
                    autoCorrect={false}
                    spellCheck={false}
                    returnKeyType="done"
                    submitBehavior="blurAndSubmit"
                    inputAccessoryViewID={iosAccessory(PRESET_ACCESSORY_IDS.folder)}
                    onSubmitEditing={handleSubmit}
                    style={styles.input}
                  />
                </View>

                <View style={styles.fieldGroup}>
                  <Text style={styles.label}>进入预设时默认筛选</Text>
                  <View style={styles.segRow}>
                    {(
                      [
                        { id: 'unrated', label: '0★ 未标星' },
                        { id: 'all', label: '全部' },
                        { id: 'one_star', label: '1★ 待清理' },
                      ] as const
                    ).map((opt) => (
                      <Pressable
                        key={opt.id}
                        onPress={() => setDefaultFilter(opt.id)}
                        style={[styles.segBtn, defaultFilter === opt.id && styles.segBtnActive]}
                      >
                        <Text
                          style={[
                            styles.segText,
                            defaultFilter === opt.id && { color: '#090D14' },
                          ]}
                        >
                          {opt.label}
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                </View>

                <View style={styles.fieldGroup}>
                  <View style={styles.labelRow}>
                    <Text style={styles.label}>关联时间基准（自动显示月龄 / 纪念日）</Text>
                    {onCreateTimeAnchor ? (
                      <Pressable
                        onPress={() => {
                          Keyboard.dismiss();
                          onCreateTimeAnchor();
                        }}
                        hitSlop={6}
                      >
                        <Text style={styles.pickLink}>+ 新建基准</Text>
                      </Pressable>
                    ) : null}
                  </View>
                  {timeAnchors.length > 0 ? (
                    <View style={styles.anchorWrap}>
                      <Pressable
                        onPress={() => setTimeAnchorId(null)}
                        style={[styles.anchorChip, !timeAnchorId && styles.anchorChipActive]}
                      >
                        <Text
                          style={[
                            styles.anchorChipText,
                            !timeAnchorId && styles.anchorChipTextActive,
                          ]}
                        >
                          不绑定
                        </Text>
                      </Pressable>
                      {timeAnchors.map((anchor) => {
                        const active = timeAnchorId === anchor.id;
                        return (
                          <Pressable
                            key={anchor.id}
                            onPress={() => setTimeAnchorId(anchor.id)}
                            style={[styles.anchorChip, active && styles.anchorChipActive]}
                          >
                            <Text
                              style={[styles.anchorChipText, active && styles.anchorChipTextActive]}
                              numberOfLines={1}
                            >
                              {anchor.emoji} {anchor.label}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>
                  ) : (
                    <Text style={styles.anchorHint}>
                      暂无时间基准，点击右上角「+ 新建基准」即可立即添加并绑定。
                    </Text>
                  )}
                </View>

                <View style={styles.switchBox}>
                  <View style={styles.switchRow}>
                    <View style={styles.switchTextCol}>
                      <Text style={styles.switchTitle}>同词干自动成组</Text>
                      <Text style={styles.switchDesc}>
                        合并同目录下 RAW+JPG 与 MP4+M01.XML 整组同步星标
                      </Text>
                    </View>
                    <Switch
                      value={enableStemGrouping}
                      onValueChange={setEnableStemGrouping}
                      trackColor={{ false: '#2A2F3D', true: AppTheme.accentWarm }}
                    />
                  </View>

                  <View style={styles.divider} />

                  <View style={styles.switchRow}>
                    <View style={styles.switchTextCol}>
                      <Text style={styles.switchTitle}>仅标星安全护栏（推荐）</Text>
                      <Text style={styles.switchDesc}>
                        隐藏直接删除文件入口，仅写星标供下游归档处理
                      </Text>
                    </View>
                    <Switch
                      value={starOnlyGuard}
                      onValueChange={setStarOnlyGuard}
                      trackColor={{ false: '#2A2F3D', true: AppTheme.success }}
                    />
                  </View>

                  <View style={styles.divider} />

                  <View style={styles.switchRow}>
                    <View style={styles.switchTextCol}>
                      <Text style={styles.switchTitle}>置顶此预设</Text>
                      <Text style={styles.switchDesc}>固定显示在 NAS 整理台顶部首位</Text>
                    </View>
                    <Switch
                      value={pinned}
                      onValueChange={setPinned}
                      trackColor={{ false: '#2A2F3D', true: AppTheme.accentWarm }}
                    />
                  </View>
                </View>

                {validationError && (
                  <View style={styles.errBox}>
                    <Ionicons name="alert-circle" size={15} color={AppTheme.danger} />
                    <Text style={styles.errText}>{validationError}</Text>
                  </View>
                )}

                <ActionButton
                  variant="warm"
                  size="lg"
                  fullWidth
                  label={editingPreset ? '保存预设修改' : '创建相机预设'}
                  onPress={handleSubmit}
                />

                {editingPreset && onDelete && (
                  <Pressable
                    onPress={() => onDelete(editingPreset.id)}
                    style={({ pressed }) => [styles.deleteBtn, pressed && { opacity: 0.75 }]}
                  >
                    <Ionicons name="trash-outline" size={15} color={AppTheme.danger} />
                    <Text style={styles.deleteText}>删除此预设</Text>
                  </Pressable>
                )}
              </ScrollView>
            </View>
          </View>
        </KeyboardAvoidingView>
      </View>
      <KeyboardDoneAccessory nativeID={PRESET_ACCESSORY_IDS.name} />
      <KeyboardDoneAccessory nativeID={PRESET_ACCESSORY_IDS.folder} />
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
  labelRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  label: { color: AppTheme.textSecondary, fontSize: 11, fontWeight: '600', paddingLeft: 2 },
  pickLink: { color: AppTheme.accentWarm, fontSize: 11, fontWeight: '700' },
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
  segRow: { flexDirection: 'row', gap: 6 },
  segBtn: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: AppTheme.border,
    backgroundColor: AppTheme.background,
    alignItems: 'center',
  },
  segBtnActive: { backgroundColor: AppTheme.accentWarm, borderColor: AppTheme.accentWarm },
  segText: { color: AppTheme.textSecondary, fontSize: 12, fontWeight: '700' },
  anchorWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  anchorChip: {
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: AppTheme.border,
    backgroundColor: AppTheme.background,
  },
  anchorChipActive: {
    borderColor: AppTheme.accentWarm,
    backgroundColor: 'rgba(255,179,71,0.16)',
  },
  anchorChipText: { color: AppTheme.textSecondary, fontSize: 12, fontWeight: '700' },
  anchorChipTextActive: { color: AppTheme.accentWarm },
  anchorHint: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    lineHeight: 16,
    paddingHorizontal: 2,
  },
  switchBox: {
    backgroundColor: AppTheme.background,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: AppTheme.border,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    paddingVertical: 6,
  },
  switchTextCol: { flex: 1 },
  switchTitle: { color: AppTheme.textPrimary, fontSize: 13, fontWeight: '700' },
  switchDesc: { color: AppTheme.textSecondary, fontSize: 11, marginTop: 2, lineHeight: 15 },
  divider: { height: StyleSheet.hairlineWidth, backgroundColor: AppTheme.border },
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
