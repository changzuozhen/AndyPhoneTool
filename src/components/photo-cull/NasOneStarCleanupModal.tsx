/**
 * Layer 6 阶段二「1★ 待清理」专门清理高危二次确认弹窗：
 * - 完整展开每组同词干连带的全部实际文件清单（.JPG / .ARW / .HIF / .MP4 / M01.XML）及各自字节大小；
 * - 汇总已选组数 + 实际展开文件总数 + 精确总字节数；
 * - 强制展示 DSM 共享文件夹 / home 回收站不可逆安全警示，未显式勾选确认前严格禁用「确认清理」按钮；
 * - 展示执行结果回执，保留失败组支持一键重试。
 */
import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppTheme, DesignTokens } from '@/constants/theme';
import { useResponsiveLayout } from '@/lib/responsive/useResponsiveLayout';
import {
  buildNasCleanupManifest,
  canConfirmNasCleanup,
  formatCompactSize,
} from '@/lib/photo-cull/cullEngine';
import type { DeleteNasPhotoGroupsResult } from '@/lib/photo-cull/nasPhotosProvider';
import type { CullAsset, NasCleanupGroupItem } from '@/lib/photo-cull/types';
import { resolveImageViewCachePolicy } from '@/lib/storage/storagePolicy';
import { formatBytes } from '@/lib/synology/formEncoding';

interface Props {
  visible: boolean;
  candidates: CullAsset[];
  starOnlyGuard: boolean;
  busy: boolean;
  lastResult: DeleteNasPhotoGroupsResult | null;
  mapAssetUri: (asset: CullAsset) => CullAsset;
  onExecuteCleanup: (groups: NasCleanupGroupItem[]) => Promise<void>;
  onRescueThreeStar?: (asset: CullAsset) => void;
  onPreviewAsset?: (asset: CullAsset) => void;
  onClose: () => void;
  allowRescueWhenGuarded?: boolean;
  initialUnselectedIds?: ReadonlySet<string>;
  conflictMetaByAssetId?: Readonly<
    Record<
      string,
      {
        conflict?: 'none' | 'zero_star' | 'high_star';
        detail?: string | null;
        isOtherOwner?: boolean;
        space?: 'personal' | 'shared';
      }
    >
  >;
  progress?: { done: number; total: number; currentTitle: string } | null;
  onAbort?: () => void;
  titleText?: string;
  currentFotoUserId?: number | null;
}

export function NasOneStarCleanupModal({
  visible,
  candidates,
  starOnlyGuard,
  busy,
  lastResult,
  mapAssetUri,
  onExecuteCleanup,
  onRescueThreeStar,
  onPreviewAsset,
  onClose,
  allowRescueWhenGuarded = false,
  initialUnselectedIds,
  conflictMetaByAssetId,
  progress = null,
  onAbort,
  titleText = '阶段二 · 清理 1★ 淘汰照片',
  currentFotoUserId = null,
}: Props) {
  const insets = useSafeAreaInsets();
  const layout = useResponsiveLayout();
  const [selectedMap, setSelectedMap] = useState<Record<string, boolean>>({});
  const [recycleAcknowledged, setRecycleAcknowledged] = useState(false);

  // 打开弹窗或候选集更新时，默认勾选当前全部待清理组（排除 initialUnselectedIds 指定的冲突组）
  useEffect(() => {
    if (!visible) {
      setRecycleAcknowledged(false);
      return;
    }
    setSelectedMap((prev) => {
      const next: Record<string, boolean> = {};
      let addedNew = false;
      for (const item of candidates) {
        if (item.id in prev) {
          next[item.id] = prev[item.id];
        } else {
          next[item.id] = !initialUnselectedIds?.has(item.id);
          addedNew = true;
        }
      }
      if (addedNew && Object.keys(prev).length === 0) {
        setRecycleAcknowledged(false);
      }
      return next;
    });
  }, [candidates, initialUnselectedIds, visible]);

  const manifest = useMemo(() => {
    const built = buildNasCleanupManifest(candidates, selectedMap, { currentFotoUserId });
    if (conflictMetaByAssetId) {
      for (const g of built.groups) {
        const meta = conflictMetaByAssetId[g.assetId];
        if (meta) {
          g.siblingConflict = meta.conflict;
          g.isOtherOwner = meta.isOtherOwner;
        }
      }
    }
    return built;
  }, [candidates, conflictMetaByAssetId, currentFotoUserId, selectedMap]);
  const hasCrossUserPersonal = useMemo(
    () => manifest.groups.some((g) => Boolean(g.isCrossUserPersonal)),
    [manifest.groups],
  );

  const allSelected = candidates.length > 0 && manifest.groupCount === candidates.length;
  const confirmEnabled = canConfirmNasCleanup({
    manifest,
    recycleBinAcknowledged: recycleAcknowledged,
    starOnlyGuard,
    busy,
  });

  const toggleGroup = (assetId: string) => {
    if (busy) return;
    setSelectedMap((prev) => {
      const nextVal = !prev[assetId];
      // 新增待删勾选时要求重新确认清单与回收站状态
      if (nextVal) {
        setRecycleAcknowledged(false);
      }
      return { ...prev, [assetId]: nextVal };
    });
  };

  const toggleSelectAll = () => {
    if (busy) return;
    if (allSelected) {
      setSelectedMap(Object.fromEntries(candidates.map((c) => [c.id, false])));
    } else {
      setRecycleAcknowledged(false);
      setSelectedMap(Object.fromEntries(candidates.map((c) => [c.id, true])));
    }
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={[styles.backdrop, layout.isWide && styles.backdropWide]}>
        <View
          style={[
            styles.sheet,
            layout.isWide && styles.sheetWide,
            {
              marginBottom: layout.isWide ? Math.max(insets.bottom, 16) : 0,
              paddingTop: layout.isWide ? 18 : Math.max(insets.top + 8, 16),
              paddingBottom: layout.isWide ? 18 : Math.max(insets.bottom + 14, 18),
            },
          ]}
        >
          <View style={styles.header}>
            <View style={styles.headerTitleRow}>
              <View style={styles.dangerIconBadge}>
                <Ionicons name="warning" size={16} color={AppTheme.danger} />
              </View>
              <Text style={styles.title}>{titleText}</Text>
            </View>
            <Pressable
              onPress={onClose}
              disabled={busy}
              hitSlop={8}
              style={[styles.closeBtn, busy && { opacity: 0.4 }]}
            >
              <Ionicons name="close" size={20} color={AppTheme.textSecondary} />
            </Pressable>
          </View>

          {/* 待删清单统计总览：组数 + 展开文件总数 + 精确总字节 */}
          <View style={styles.summaryCard}>
            <View style={styles.summaryMetric}>
              <Text style={styles.summaryValue}>{manifest.groupCount}</Text>
              <Text style={styles.summaryLabel}>待清理组数</Text>
            </View>
            <View style={styles.summarySep} />
            <View style={styles.summaryMetric}>
              <Text style={styles.summaryValue}>{manifest.totalFileCount}</Text>
              <Text style={styles.summaryLabel}>实际原文件总数</Text>
            </View>
            <View style={styles.summarySep} />
            <View style={styles.summaryMetric}>
              <Text style={[styles.summaryValue, { color: AppTheme.danger }]}>
                {formatBytes(manifest.totalBytes)}
              </Text>
              <Text style={styles.summaryLabel}>精确涉及空间</Text>
            </View>
          </View>

          {/* 醒目 DSM 回收站高危警示 */}
          <View style={styles.warningBox}>
            <Ionicons name="alert-circle" size={17} color={AppTheme.danger} />
            <Text style={styles.warningText}>
              Synology Photos 删除接口仅在对应共享文件夹或 home{' '}
              <Text style={styles.warningBold}>已启用 DSM 回收站</Text>
              时才会将文件移入回收站；若未启用回收站，删除操作将
              <Text style={styles.warningBold}>不可逆且永久清除原文件</Text>。
              {hasCrossUserPersonal
                ? ' 其中他人个人空间照片将通过管理员 FileStation (/homes) 跨库物理删除原文件，请确认 DSM homes 共享文件夹已开启回收站。'
                : ''}
            </Text>
          </View>

          {/* 执行结果回执（成功释放空间 + 失败组详情保留可重试） */}
          {lastResult && (
            <View
              style={[
                styles.receiptBox,
                lastResult.failedCount > 0 ? styles.receiptWarn : styles.receiptOk,
              ]}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <Ionicons
                  name={lastResult.failedCount > 0 ? 'warning-outline' : 'checkmark-circle'}
                  size={16}
                  color={lastResult.failedCount > 0 ? AppTheme.accentWarm : AppTheme.success}
                />
                <Text style={styles.receiptHeadline}>
                  已清理 {lastResult.succeededCount} 组（{lastResult.succeededFileCount} 个文件），释放{' '}
                  {formatBytes(lastResult.freedBytes)}
                  {lastResult.aborted ? ' · 已中止' : ''}
                  {lastResult.failedCount > 0 ? ` · 失败 ${lastResult.failedCount} 组` : ''}
                </Text>
              </View>
              {lastResult.failedGroups.slice(0, 3).map((fg) => (
                <Text key={fg.assetId} style={styles.receiptFailLine} numberOfLines={1}>
                  • {fg.title}：{fg.reason}
                </Text>
              ))}
            </View>
          )}

          {/* 成组展开文件明细列表 */}
          <View style={styles.listHeader}>
            <Text style={styles.listHeaderTitle}>
              成组原文件清单（共 {candidates.length} 组候选）
            </Text>
            {candidates.length > 0 && (
              <Pressable onPress={toggleSelectAll} hitSlop={6}>
                <Text style={styles.selectAllLink}>{allSelected ? '取消全选' : '全选全部'}</Text>
              </Pressable>
            )}
          </View>

          <ScrollView style={styles.listScroll} contentContainerStyle={styles.listContent}>
            {candidates.length === 0 ? (
              <View style={styles.emptyBox}>
                <Ionicons name="checkmark-done-circle" size={38} color={AppTheme.success} />
                <Text style={styles.emptyText}>当前所有 1★ 待清理条目均已处理完毕</Text>
              </View>
            ) : (
              candidates.map((cand) => {
                const singleManifest = buildNasCleanupManifest([cand], undefined, {
                  currentFotoUserId,
                });
                const group = singleManifest.groups[0];
                if (!group) return null;
                const checked = Boolean(selectedMap[cand.id]);
                const mapped = mapAssetUri(cand);
                const failedEntry = lastResult?.failedGroups.find((f) => f.assetId === cand.id);
                const meta = conflictMetaByAssetId?.[cand.id];
                const isHighConflict = meta?.conflict === 'high_star';
                const isZeroConflict = meta?.conflict === 'zero_star';

                return (
                  <Pressable
                    key={cand.id}
                    onPress={() => toggleGroup(cand.id)}
                    style={[
                      styles.groupCard,
                      checked && styles.groupCardSelected,
                      isHighConflict && styles.groupCardHighConflict,
                      isZeroConflict && !isHighConflict && styles.groupCardZeroConflict,
                      failedEntry && styles.groupCardFailed,
                    ]}
                  >
                    <View style={styles.groupTopRow}>
                      <View
                        style={[
                          styles.checkbox,
                          checked && styles.checkboxChecked,
                        ]}
                      >
                        {checked && <Ionicons name="checkmark" size={13} color="#090D14" />}
                      </View>
                      <Pressable
                        onPress={(e) => {
                          e.stopPropagation?.();
                          onPreviewAsset?.(cand);
                        }}
                        hitSlop={6}
                        accessibilityRole="button"
                        accessibilityLabel={`查看大图核对 ${group.title}`}
                        style={({ pressed }) => [pressed && { opacity: 0.78 }]}
                      >
                        <Image
                          source={{ uri: mapped.thumbUri || mapped.uri }}
                          style={styles.thumb}
                          contentFit="cover"
                          cachePolicy={resolveImageViewCachePolicy(mapped.thumbUri || mapped.uri)}
                        />
                      </Pressable>
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <Text style={styles.groupTitle} numberOfLines={1}>
                          {group.title}
                        </Text>
                        <Text style={styles.groupSub} numberOfLines={1}>
                          {meta?.space === 'personal'
                            ? '个人 · '
                            : meta?.space === 'shared'
                              ? '共享 · '
                              : ''}
                          {group.subtitle} · 合计 {formatBytes(group.totalBytes)}
                          {group.isCrossUserPersonal
                            ? ' · 他人个人空间（跨库物理删）'
                            : meta?.isOtherOwner
                              ? ' · 非本人'
                              : ''}
                        </Text>
                      </View>
                      {onRescueThreeStar && (!starOnlyGuard || allowRescueWhenGuarded) ? (
                        <Pressable
                          onPress={(e) => {
                            e.stopPropagation?.();
                            onRescueThreeStar(cand);
                          }}
                          disabled={busy}
                          hitSlop={6}
                          accessibilityRole="button"
                          accessibilityLabel={
                            group.isCrossUserPersonal
                              ? `将 ${group.title} 移出待删清单`
                              : `救回 ${group.title} 为 3★ 入库`
                          }
                          style={({ pressed }) => [
                            styles.rescueThreeStarBtn,
                            pressed && { opacity: 0.78, transform: [{ scale: 0.96 }] },
                          ]}
                        >
                          <Ionicons name="arrow-undo" size={11} color={AppTheme.success} />
                          <Text style={styles.rescueThreeStarText}>
                            {group.isCrossUserPersonal ? '移出待删' : '救回3★'}
                          </Text>
                        </Pressable>
                      ) : null}
                    </View>

                    {(isHighConflict || isZeroConflict) && meta?.detail ? (
                      <View
                        style={[
                          styles.conflictBanner,
                          isHighConflict ? styles.conflictBannerHigh : styles.conflictBannerZero,
                        ]}
                      >
                        <Ionicons
                          name={isHighConflict ? 'warning' : 'alert-circle-outline'}
                          size={13}
                          color={isHighConflict ? AppTheme.danger : AppTheme.accentWarm}
                        />
                        <Text
                          style={[
                            styles.conflictBannerText,
                            { color: isHighConflict ? AppTheme.danger : AppTheme.accentWarm },
                          ]}
                        >
                          {meta.detail}
                        </Text>
                      </View>
                    ) : null}

                    {/* 展开显示组内全部连带文件（.JPG / .ARW / .MP4 / M01.XML） */}
                    <View style={styles.fileListBox}>
                      {group.files.map((file) => {
                        const star = typeof file.rating === 'number' ? file.rating : undefined;
                        const starHigh = star !== undefined && star >= 2;
                        const starZero = star !== undefined && star <= 0;
                        return (
                          <View key={`${cand.id}-${file.id}-${file.filename}`} style={styles.fileRow}>
                            <Ionicons
                              name="document-outline"
                              size={12}
                              color={AppTheme.textSecondary}
                            />
                            <Text style={styles.fileName} numberOfLines={1} ellipsizeMode="middle">
                              {file.filename}
                            </Text>
                            {star !== undefined ? (
                              <Text
                                style={[
                                  styles.fileStarTag,
                                  starHigh && styles.fileStarTagHigh,
                                  starZero && styles.fileStarTagZero,
                                ]}
                              >
                                {star}★
                              </Text>
                            ) : null}
                            <Text style={styles.fileSize}>
                              {file.filesize > 0
                                ? formatCompactSize(file.filesize, false)
                                : `#${file.id}`}
                            </Text>
                          </View>
                        );
                      })}
                    </View>

                    {failedEntry && (
                      <Text style={styles.groupFailReason}>
                        删除失败：{failedEntry.reason}
                      </Text>
                    )}
                  </Pressable>
                );
              })
            )}
          </ScrollView>

          {candidates.length > 0 && (
            <View style={styles.footer}>
              {starOnlyGuard ? (
                <View style={styles.guardBlockedBox}>
                  <Ionicons name="shield-checkmark" size={16} color={AppTheme.success} />
                  <Text style={styles.guardBlockedText}>
                    当前相机评审预设已开启「仅标星安全模式」，已禁用直接删除原文件。
                  </Text>
                </View>
              ) : (
                <>
                  <Pressable
                    onPress={() => !busy && setRecycleAcknowledged((v) => !v)}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: recycleAcknowledged }}
                    style={styles.ackRow}
                  >
                    <View
                      style={[
                        styles.checkbox,
                        recycleAcknowledged && styles.checkboxDangerChecked,
                      ]}
                    >
                      {recycleAcknowledged && (
                        <Ionicons name="checkmark" size={13} color="#090D14" />
                      )}
                    </View>
                    <Text style={styles.ackText}>我已确认文件清单与 DSM 回收站状态</Text>
                  </Pressable>

                  {busy && progress ? (
                    <View style={styles.progressBarBox}>
                      <View style={styles.progressTopRow}>
                        <Text style={styles.progressText} numberOfLines={1}>
                          进度 {progress.done}/{progress.total} · {progress.currentTitle}
                        </Text>
                        {onAbort ? (
                          <Pressable onPress={onAbort} hitSlop={6} style={styles.abortBtn}>
                            <Text style={styles.abortBtnText}>中止</Text>
                          </Pressable>
                        ) : null}
                      </View>
                      <View style={styles.progressTrack}>
                        <View
                          style={[
                            styles.progressFill,
                            {
                              width: `${Math.min(
                                100,
                                Math.round((progress.done / Math.max(1, progress.total)) * 100),
                              )}%`,
                            },
                          ]}
                        />
                      </View>
                    </View>
                  ) : null}

                  <View style={styles.actionRow}>
                    <Pressable
                      onPress={onClose}
                      disabled={busy}
                      style={[styles.cancelBtn, busy && { opacity: 0.4 }]}
                    >
                      <Text style={styles.cancelBtnText}>暂不清理</Text>
                    </Pressable>

                    <Pressable
                      onPress={() => {
                        if (confirmEnabled) {
                          void onExecuteCleanup(manifest.groups);
                        }
                      }}
                      disabled={!confirmEnabled}
                      accessibilityRole="button"
                      accessibilityState={{ disabled: !confirmEnabled }}
                      style={[
                        styles.dangerConfirmBtn,
                        !confirmEnabled && styles.dangerConfirmBtnDisabled,
                      ]}
                    >
                      {busy ? (
                        <ActivityIndicator size="small" color="#fff" />
                      ) : (
                        <Ionicons name="trash" size={16} color="#fff" />
                      )}
                      <Text style={styles.dangerConfirmText}>
                        {busy
                          ? '正在删除原文件...'
                          : lastResult && lastResult.failedCount > 0
                            ? `重试清理（${manifest.groupCount} 组 / ${manifest.totalFileCount} 文件）`
                            : `确认清理（${manifest.groupCount} 组 / ${manifest.totalFileCount} 文件）`}
                      </Text>
                    </Pressable>
                  </View>
                </>
              )}
            </View>
          )}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.82)',
    justifyContent: 'flex-end',
  },
  backdropWide: {
    paddingHorizontal: 16,
  },
  sheet: {
    backgroundColor: AppTheme.surface,
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    borderWidth: 1,
    borderColor: 'rgba(255,107,107,0.35)',
    paddingHorizontal: 16,
    maxHeight: '90%',
    gap: 10,
  },
  sheetWide: {
    width: '100%',
    maxWidth: 640,
    alignSelf: 'center',
    borderRadius: 24,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  headerTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 8, flex: 1 },
  dangerIconBadge: {
    width: 30,
    height: 30,
    borderRadius: 9,
    backgroundColor: 'rgba(255,107,107,0.14)',
    borderWidth: 1,
    borderColor: 'rgba(255,107,107,0.42)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: { color: AppTheme.textPrimary, fontSize: 16, fontWeight: '800' },
  closeBtn: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center' },

  summaryCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: DesignTokens.surface.recessed,
    borderRadius: 13,
    borderWidth: 1,
    borderColor: DesignTokens.readOnly.recessedBorder,
    paddingVertical: 10,
    paddingHorizontal: 8,
  },
  summaryMetric: { flex: 1, alignItems: 'center', gap: 2 },
  summaryValue: {
    color: AppTheme.textPrimary,
    fontSize: 16,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  summaryLabel: { color: AppTheme.textSecondary, fontSize: 11, fontWeight: '600' },
  summarySep: { width: StyleSheet.hairlineWidth, height: 26, backgroundColor: AppTheme.border },

  warningBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    padding: 11,
    borderRadius: 12,
    backgroundColor: 'rgba(255,107,107,0.1)',
    borderWidth: 1,
    borderColor: 'rgba(255,107,107,0.48)',
  },
  warningText: {
    flex: 1,
    color: AppTheme.textPrimary,
    fontSize: 12,
    lineHeight: 17,
  },
  warningBold: {
    color: AppTheme.danger,
    fontWeight: '800',
  },

  receiptBox: {
    padding: 10,
    borderRadius: 11,
    borderWidth: 1,
    gap: 4,
  },
  receiptOk: {
    backgroundColor: 'rgba(74,222,128,0.1)',
    borderColor: 'rgba(74,222,128,0.45)',
  },
  receiptWarn: {
    backgroundColor: 'rgba(255,179,71,0.1)',
    borderColor: 'rgba(255,179,71,0.45)',
  },
  receiptHeadline: {
    flex: 1,
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  receiptFailLine: {
    color: AppTheme.danger,
    fontSize: 11,
    paddingLeft: 4,
  },

  listHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 2,
  },
  listHeaderTitle: { color: AppTheme.textSecondary, fontSize: 12, fontWeight: '700' },
  selectAllLink: { color: AppTheme.accentWarm, fontSize: 12, fontWeight: '700' },

  listScroll: { maxHeight: 310 },
  listContent: { gap: 8, paddingBottom: 6 },
  groupCard: {
    backgroundColor: AppTheme.background,
    borderRadius: 13,
    borderWidth: 1,
    borderColor: AppTheme.border,
    padding: 10,
    gap: 8,
  },
  groupCardSelected: {
    borderColor: 'rgba(255,107,107,0.48)',
  },
  groupCardZeroConflict: {
    borderColor: 'rgba(255,179,71,0.5)',
  },
  groupCardHighConflict: {
    borderColor: 'rgba(255,107,107,0.72)',
    backgroundColor: 'rgba(255,107,107,0.05)',
  },
  groupCardFailed: {
    borderColor: AppTheme.danger,
    backgroundColor: 'rgba(255,107,107,0.06)',
  },
  groupTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  thumb: {
    width: 42,
    height: 42,
    borderRadius: 8,
    backgroundColor: '#111318',
  },
  groupTitle: { color: AppTheme.textPrimary, fontSize: 13, fontWeight: '700' },
  groupSub: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    marginTop: 2,
    fontVariant: ['tabular-nums'],
  },
  fileListBox: {
    backgroundColor: 'rgba(255,255,255,0.03)',
    borderRadius: 9,
    paddingHorizontal: 9,
    paddingVertical: 6,
    gap: 4,
  },
  fileRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  fileName: {
    flex: 1,
    color: AppTheme.textPrimary,
    fontSize: 11,
    fontVariant: ['tabular-nums'],
  },
  fileSize: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  fileStarTag: {
    fontSize: 10,
    fontWeight: '800',
    color: AppTheme.textSecondary,
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 5,
    backgroundColor: 'rgba(255,255,255,0.06)',
    fontVariant: ['tabular-nums'],
  },
  fileStarTagZero: {
    color: AppTheme.accentWarm,
    backgroundColor: 'rgba(255,179,71,0.14)',
  },
  fileStarTagHigh: {
    color: AppTheme.danger,
    backgroundColor: 'rgba(255,107,107,0.18)',
  },
  conflictBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 8,
    borderWidth: 1,
  },
  conflictBannerZero: {
    backgroundColor: 'rgba(255,179,71,0.09)',
    borderColor: 'rgba(255,179,71,0.4)',
  },
  conflictBannerHigh: {
    backgroundColor: 'rgba(255,107,107,0.1)',
    borderColor: 'rgba(255,107,107,0.45)',
  },
  conflictBannerText: {
    flex: 1,
    fontSize: 11,
    fontWeight: '700',
  },
  progressBarBox: {
    gap: 5,
    paddingVertical: 4,
  },
  progressTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  progressText: {
    flex: 1,
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontVariant: ['tabular-nums'],
  },
  abortBtn: {
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: 'rgba(255,179,71,0.45)',
    backgroundColor: 'rgba(255,179,71,0.12)',
  },
  abortBtnText: {
    color: AppTheme.accentWarm,
    fontSize: 11,
    fontWeight: '700',
  },
  progressTrack: {
    height: 4,
    borderRadius: 2,
    backgroundColor: 'rgba(255,255,255,0.08)',
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    backgroundColor: AppTheme.danger,
  },
  groupFailReason: {
    color: AppTheme.danger,
    fontSize: 11,
    fontWeight: '600',
  },
  rescueThreeStarBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    minHeight: 28,
    paddingHorizontal: 9,
    borderRadius: DesignTokens.radius.pill,
    borderWidth: 1,
    borderColor: 'rgba(74,222,128,0.45)',
    backgroundColor: 'rgba(74,222,128,0.12)',
  },
  rescueThreeStarText: {
    color: AppTheme.success,
    fontSize: 11,
    fontWeight: '700',
  },

  checkbox: {
    width: 21,
    height: 21,
    borderRadius: 6,
    borderWidth: 1.5,
    borderColor: AppTheme.textSecondary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkboxChecked: {
    backgroundColor: AppTheme.accentWarm,
    borderColor: AppTheme.accentWarm,
  },
  checkboxDangerChecked: {
    backgroundColor: AppTheme.danger,
    borderColor: AppTheme.danger,
  },

  emptyBox: { alignItems: 'center', justifyContent: 'center', paddingVertical: 32, gap: 8 },
  emptyText: { color: AppTheme.textSecondary, fontSize: 13 },

  footer: {
    gap: 10,
    paddingTop: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: AppTheme.border,
  },
  guardBlockedBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 11,
    borderRadius: 11,
    backgroundColor: 'rgba(74,222,128,0.1)',
    borderWidth: 1,
    borderColor: 'rgba(74,222,128,0.4)',
  },
  guardBlockedText: { flex: 1, color: AppTheme.success, fontSize: 12, fontWeight: '600' },
  ackRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    paddingVertical: 2,
  },
  ackText: {
    flex: 1,
    color: AppTheme.textPrimary,
    fontSize: 13,
    fontWeight: '700',
  },
  actionRow: {
    flexDirection: 'row',
    gap: 10,
  },
  cancelBtn: {
    paddingHorizontal: 16,
    minHeight: 46,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: AppTheme.border,
    backgroundColor: AppTheme.background,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cancelBtnText: { color: AppTheme.textPrimary, fontSize: 13, fontWeight: '700' },
  dangerConfirmBtn: {
    flex: 1,
    minHeight: 46,
    borderRadius: 12,
    backgroundColor: AppTheme.danger,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 12,
  },
  dangerConfirmBtnDisabled: {
    opacity: 0.32,
  },
  dangerConfirmText: {
    color: '#fff',
    fontSize: 13,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
});
