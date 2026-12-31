/**
 * 暗房大图预览弹窗：
 * - 用于「待结算复查页」点击缩略图预览（避免单点误救回）与「连拍胶片条」查看已审同簇照片。
 * - 零新增视频依赖：视频资源展示高清封面帧、时长与分辨率元数据提示。
 */
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import React from 'react';
import { Modal, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppTheme } from '@/constants/theme';
import {
  formatAssetMetaLine,
  formatDurationSec,
  formatNasStarLabel,
} from '@/lib/photo-cull/cullEngine';
import type { CullAsset, CullDecision, PendingMutation } from '@/lib/photo-cull/types';
import { resolveImageViewCachePolicy } from '@/lib/storage/storagePolicy';

interface Props {
  visible: boolean;
  asset: CullAsset | null;
  pendingItem?: PendingMutation | null;
  reviewedDecision?: CullDecision;
  indexLabel?: string;
  canStepPrev?: boolean;
  canStepNext?: boolean;
  onStepPrev?: () => void;
  onStepNext?: () => void;
  onRescue?: (assetId: string) => void;
  onChangeNasStar?: (assetId: string, starRating: 1 | 3 | 4 | 5) => void;
  onOpenInfo?: (asset: CullAsset) => void;
  onClose: () => void;
}

const NAS_QUICK_STARS: { rating: 1 | 3 | 4 | 5; label: string; color: string }[] = [
  { rating: 1, label: '1★ 淘汰', color: AppTheme.danger },
  { rating: 3, label: '3★ 入库', color: AppTheme.success },
  { rating: 4, label: '4★ 优选', color: AppTheme.accent },
  { rating: 5, label: '5★ 精选', color: AppTheme.accentWarm },
];

const DECISION_TEXT: Record<CullDecision, { label: string; color: string }> = {
  trash: { label: '待删', color: AppTheme.danger },
  keep: { label: '保留', color: AppTheme.success },
  favorite: { label: '精选', color: AppTheme.accentWarm },
  skip: { label: '跳过', color: AppTheme.accent },
};

export function AssetPreviewModal({
  visible,
  asset,
  pendingItem,
  reviewedDecision,
  indexLabel,
  canStepPrev = false,
  canStepNext = false,
  onStepPrev,
  onStepNext,
  onRescue,
  onChangeNasStar,
  onOpenInfo,
  onClose,
}: Props) {
  const insets = useSafeAreaInsets();

  if (!asset) return null;

  const badge = pendingItem
    ? typeof pendingItem.starRating === 'number'
      ? {
          label: `待同步星标：${formatNasStarLabel(pendingItem.starRating)}`,
          color:
            pendingItem.starRating === 1
              ? AppTheme.danger
              : pendingItem.starRating === 3
                ? AppTheme.success
                : pendingItem.starRating === 4
                  ? AppTheme.accent
                  : AppTheme.accentWarm,
        }
      : pendingItem.decision === 'trash'
        ? { label: '待移入最近删除', color: AppTheme.danger }
        : pendingItem.targetAlbumName
          ? { label: `归入「${pendingItem.targetAlbumName}」`, color: AppTheme.accent }
          : { label: '精选保留', color: AppTheme.accentWarm }
    : asset.source === 'synology' && (asset.rating ?? 0) > 0
      ? {
          label: `已标星：${formatNasStarLabel(asset.rating)}`,
          color:
            asset.rating === 1
              ? AppTheme.danger
              : asset.rating === 3
                ? AppTheme.success
                : asset.rating === 4
                  ? AppTheme.accent
                  : AppTheme.accentWarm,
        }
      : reviewedDecision
        ? {
            label: `已审：${DECISION_TEXT[reviewedDecision].label}`,
            color: DECISION_TEXT[reviewedDecision].color,
          }
        : null;

  const aspectText =
    asset.width > 0 && asset.height > 0 ? `${(asset.width / asset.height).toFixed(2)}:1` : '';
  const videoDuration = asset.mediaType === 'video' ? formatDurationSec(asset.durationSec) : '';

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View
        style={[
          styles.root,
          { paddingTop: Math.max(insets.top, 12), paddingBottom: Math.max(insets.bottom, 16) },
        ]}
      >
        <View style={styles.topBar}>
          <Pressable
            onPress={onClose}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="关闭预览"
            style={styles.iconBtn}
          >
            <Ionicons name="close" size={20} color={AppTheme.textPrimary} />
          </Pressable>
          <View style={styles.topCenter}>
            <Text style={styles.filename} numberOfLines={1}>
              {asset.groupStem ? `${asset.groupStem} · ${asset.filename}` : asset.filename}
            </Text>
            {indexLabel && <Text style={styles.indexText}>{indexLabel}</Text>}
          </View>
          <View style={styles.stepRow}>
            {onOpenInfo && (
              <Pressable
                onPress={() => onOpenInfo(asset)}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel="查看照片参数与位置"
                style={styles.iconBtn}
              >
                <Ionicons name="information-circle-outline" size={19} color={AppTheme.textPrimary} />
              </Pressable>
            )}
            {onStepPrev && (
              <Pressable
                onPress={onStepPrev}
                disabled={!canStepPrev}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel="上一张"
                style={[styles.iconBtn, !canStepPrev && { opacity: 0.3 }]}
              >
                <Ionicons name="chevron-back" size={18} color={AppTheme.textPrimary} />
              </Pressable>
            )}
            {onStepNext && (
              <Pressable
                onPress={onStepNext}
                disabled={!canStepNext}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel="下一张"
                style={[styles.iconBtn, !canStepNext && { opacity: 0.3 }]}
              >
                <Ionicons name="chevron-forward" size={18} color={AppTheme.textPrimary} />
              </Pressable>
            )}
          </View>
        </View>

        <View style={styles.stage}>
          <Image
            source={{ uri: asset.previewUri || asset.uri }}
            style={styles.image}
            contentFit="contain"
            cachePolicy={resolveImageViewCachePolicy(asset.previewUri || asset.uri)}
          />
          {asset.mediaType === 'video' && (
            <View style={styles.videoNotice} pointerEvents="none">
              <Ionicons name="videocam" size={14} color={AppTheme.accentWarm} />
              <Text style={styles.videoNoticeText}>
                视频封面帧预览{videoDuration ? ` · ${videoDuration}` : ''}
              </Text>
            </View>
          )}
        </View>

        <View style={styles.footer}>
          <View style={styles.metaRow}>
            {badge && (
              <View style={[styles.statusBadge, { borderColor: badge.color }]}>
                <Text style={[styles.statusText, { color: badge.color }]}>{badge.label}</Text>
              </View>
            )}
            {asset.sidecarBadges?.map((b) => (
              <View key={b} style={styles.sidecarBadge}>
                <Text style={styles.sidecarText}>{b}</Text>
              </View>
            ))}
            {aspectText ? <Text style={styles.aspectText}>{aspectText}</Text> : null}
          </View>
          <Text style={styles.metaLine} numberOfLines={2}>
            {formatAssetMetaLine(asset)}
            {asset.subtitle ? ` · ${asset.subtitle}` : ''}
          </Text>

          {pendingItem && asset.source === 'synology' && onChangeNasStar && (
            <View style={styles.retagRow}>
              {NAS_QUICK_STARS.map((opt) => {
                const active = pendingItem.starRating === opt.rating;
                return (
                  <Pressable
                    key={opt.rating}
                    onPress={() => {
                      if (Platform.OS !== 'web') {
                        void Haptics.selectionAsync();
                      }
                      onChangeNasStar(asset.id, opt.rating);
                    }}
                    accessibilityRole="button"
                    accessibilityLabel={`改为 ${opt.label}`}
                    style={({ pressed }) => [
                      styles.retagChip,
                      active && {
                        borderColor: opt.color,
                        backgroundColor: `${opt.color}24`,
                      },
                      pressed && { opacity: 0.78 },
                    ]}
                  >
                    <Text
                      style={[
                        styles.retagChipText,
                        active && { color: opt.color, fontWeight: '800' },
                      ]}
                    >
                      {opt.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          )}

          <View style={styles.actionRow}>
            <Pressable
              onPress={onClose}
              style={({ pressed }) => [styles.btnSecondary, pressed && { opacity: 0.75 }]}
            >
              <Text style={styles.btnSecondaryText}>返回</Text>
            </Pressable>
            {pendingItem && onRescue && (
              <Pressable
                onPress={() => onRescue(asset.id)}
                style={({ pressed }) => [styles.btnRescue, pressed && { opacity: 0.8 }]}
              >
                <Ionicons name="arrow-undo" size={16} color="#090D14" />
                <Text style={styles.btnRescueText}>
                  {pendingItem.asset.source === 'synology' ||
                  typeof pendingItem.starRating === 'number'
                    ? '撤回此项星标'
                    : pendingItem.decision === 'trash'
                      ? '救回保留'
                      : '撤回此项变更'}
                </Text>
              </Pressable>
            )}
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: 'rgba(4,5,7,0.98)',
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  topCenter: {
    flex: 1,
    minWidth: 0,
  },
  filename: {
    color: AppTheme.textPrimary,
    fontSize: 14,
    fontWeight: '700',
  },
  indexText: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontVariant: ['tabular-nums'],
    marginTop: 1,
  },
  stepRow: {
    flexDirection: 'row',
    gap: 6,
  },
  iconBtn: {
    width: 34,
    height: 34,
    borderRadius: 10,
    backgroundColor: 'rgba(255,255,255,0.08)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.16)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  stage: {
    flex: 1,
    marginHorizontal: 8,
    borderRadius: 12,
    overflow: 'hidden',
    backgroundColor: '#000',
    justifyContent: 'center',
    alignItems: 'center',
  },
  image: {
    width: '100%',
    height: '100%',
  },
  videoNotice: {
    position: 'absolute',
    bottom: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(8,10,14,0.84)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,179,71,0.5)',
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  videoNoticeText: {
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  footer: {
    paddingHorizontal: 16,
    paddingTop: 14,
    gap: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: 'rgba(255,255,255,0.1)',
  },
  metaRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 6,
  },
  statusBadge: {
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 2,
    backgroundColor: 'rgba(255,255,255,0.04)',
  },
  statusText: {
    fontSize: 11,
    fontWeight: '700',
  },
  sidecarBadge: {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,179,71,0.55)',
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  sidecarText: {
    color: AppTheme.accentWarm,
    fontSize: 10,
    fontWeight: '700',
  },
  aspectText: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontVariant: ['tabular-nums'],
  },
  metaLine: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    lineHeight: 17,
    fontVariant: ['tabular-nums'],
  },
  retagRow: {
    flexDirection: 'row',
    gap: 6,
    marginTop: 2,
  },
  retagChip: {
    flex: 1,
    minHeight: 38,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.14)',
    backgroundColor: AppTheme.surface,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 4,
  },
  retagChipText: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontWeight: '700',
  },
  actionRow: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 4,
  },
  btnSecondary: {
    paddingHorizontal: 18,
    minHeight: 44,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: AppTheme.border,
    backgroundColor: AppTheme.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  btnSecondaryText: {
    color: AppTheme.textPrimary,
    fontSize: 14,
    fontWeight: '700',
  },
  btnRescue: {
    flex: 1,
    minHeight: 44,
    borderRadius: 12,
    backgroundColor: AppTheme.accentWarm,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  btnRescueText: {
    color: '#090D14',
    fontSize: 14,
    fontWeight: '800',
  },
});
