import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import React from 'react';
import { ActivityIndicator, Pressable, ScrollView, Text, View } from 'react-native';

import { DeckVideoPlayer } from '@/components/photo-cull/DeckVideoPlayer';
import { InfoBadge } from '@/components/ui';
import { AppTheme } from '@/constants/theme';
import { formatNasStarLabel } from '@/lib/photo-cull/cullEngine';
import type {
  DupGroup,
  DuplicateCleanupPlan,
  DupScanMember,
} from '@/lib/photo-cull/duplicateCleanupPlan';
import type { CullAsset } from '@/lib/photo-cull/types';
import { formatShortVideoDuration } from '@/lib/photo-cull/videoStreamHelper';
import { resolveImageViewCachePolicy } from '@/lib/storage/storagePolicy';
import { formatBytes } from '@/lib/synology/formEncoding';
import type { NasServerConfig } from '@/lib/synology/nasKeychain';

import { DupMemberThumb, formatMtimeShort, memberToThumbAsset } from './DupMemberThumb';
import { duplicateCleanupStyles as styles } from './duplicateCleanupStyles';
import type { KeyframeMemberState } from './useDuplicateMediaKeyframeQueue';

type ManualDuplicateGroupItem = DuplicateCleanupPlan['needsManual'][number];

export interface DuplicateCompareStageProps {
  compareGroup: DupGroup;
  compareManualItem: ManualDuplicateGroupItem | null;
  isWideCompare: boolean;
  bottomInset: number;
  nasCfg: NasServerConfig;
  fotoSid: string | null;
  albumPassphrase?: string;
  mapAssetUri: (asset: CullAsset) => CullAsset;
  activePlayMemberIds: readonly number[];
  dualMutedPlay: boolean;
  playSeekByMemberId: Readonly<Record<number, number>>;
  selectedKeyframeSlot: number | null;
  keyframesByMemberId: Readonly<Record<number, KeyframeMemberState>>;
  keyframeBatchBusy: boolean;
  videoCoverByMemberId: Readonly<Record<number, string>>;
  videoDurationByMemberId: Readonly<Record<number, number>>;
  coverExtractingIds: Readonly<Record<number, boolean>>;
  onKeepAllAndExit: (groupKey: string) => void;
  onToggleKeyframeBatch: (group: DupGroup) => void;
  onToggleDualPlayAll: (group: DupGroup) => void;
  onSelectKeyframeSlot: (slot: number | null) => void;
  onToggleComparePlay: (memberId: number, seekSec?: number) => void;
  onStopMemberPlay: (memberId: number) => void;
  onOpenPreview: (member: DupScanMember, groupKey: string) => void;
  onExtractMemberKeyframes: (member: DupScanMember) => void;
  onToggleManualMember: (
    group: DupGroup,
    memberId: number,
    suggestedKeepIds: readonly number[],
  ) => void;
  onEnqueueVideoCoverExtraction: (member: DupScanMember) => void;
  onVideoFrameCached?: (assetId: string, fileUri: string, durationSec?: number) => void;
}

export function DuplicateCompareStage({
  compareGroup,
  compareManualItem,
  isWideCompare,
  bottomInset,
  nasCfg,
  fotoSid,
  albumPassphrase,
  mapAssetUri,
  activePlayMemberIds,
  dualMutedPlay,
  playSeekByMemberId,
  selectedKeyframeSlot,
  keyframesByMemberId,
  keyframeBatchBusy,
  videoCoverByMemberId,
  videoDurationByMemberId,
  coverExtractingIds,
  onKeepAllAndExit,
  onToggleKeyframeBatch,
  onToggleDualPlayAll,
  onSelectKeyframeSlot,
  onToggleComparePlay,
  onStopMemberPlay,
  onOpenPreview,
  onExtractMemberKeyframes,
  onToggleManualMember,
  onEnqueueVideoCoverExtraction,
  onVideoFrameCached,
}: DuplicateCompareStageProps) {
  const videoMembers = compareGroup.members.filter((m) => m.kind === 'video');
  const hasVideos = videoMembers.length > 0;
  const canDualPlay = videoMembers.length >= 2;
  const keepSet = new Set(compareManualItem?.effectiveKeepIds ?? []);
  const trashSet = new Set(compareManualItem?.effectiveTrashIds ?? []);
  const hasGroupTrash = trashSet.size > 0;
  const currentKeepIds =
    compareManualItem?.effectiveKeepIds ?? compareGroup.members.map((mm) => mm.id);

  return (
    <ScrollView
      contentContainerStyle={[
        styles.compareScroll,
        { paddingBottom: Math.max(24, bottomInset + 12) },
      ]}
    >
      <View style={styles.compareToolbar}>
        <View style={styles.diffTagsRow}>
          {compareGroup.diffSummaryTags.map((tag) => (
            <InfoBadge
              key={tag}
              label={tag}
              tone={
                tag.includes('星级不一致')
                  ? 'danger'
                  : tag.includes('大小差') || tag.includes('分辨率') || tag.includes('时长差')
                    ? 'warm'
                    : 'neutral'
              }
            />
          ))}
        </View>

        <View style={styles.compareToolbarActions}>
          <Pressable
            onPress={() => onKeepAllAndExit(compareGroup.groupKey)}
            style={styles.compareKeepAllBtn}
          >
            <Ionicons name="checkmark-done-outline" size={14} color={AppTheme.success} />
            <Text style={styles.compareKeepAllBtnText}>都保留</Text>
          </Pressable>

          {hasVideos ? (
            <>
              <Pressable
                onPress={() => onToggleKeyframeBatch(compareGroup)}
                style={[
                  styles.compareToolbarBtn,
                  keyframeBatchBusy && styles.compareToolbarBtnDanger,
                ]}
              >
                {keyframeBatchBusy ? (
                  <ActivityIndicator size="small" color={AppTheme.danger} />
                ) : (
                  <Ionicons name="film-outline" size={14} color={AppTheme.accentWarm} />
                )}
                <Text
                  style={[
                    styles.compareToolbarBtnText,
                    keyframeBatchBusy && { color: AppTheme.danger },
                  ]}
                >
                  {keyframeBatchBusy ? '停止截帧' : '重截关键帧'}
                </Text>
              </Pressable>

              {canDualPlay ? (
                <Pressable
                  onPress={() => onToggleDualPlayAll(compareGroup)}
                  style={[
                    styles.compareToolbarBtn,
                    dualMutedPlay &&
                      activePlayMemberIds.length > 0 &&
                      styles.compareToolbarBtnActive,
                  ]}
                >
                  <Ionicons
                    name={
                      dualMutedPlay && activePlayMemberIds.length > 0
                        ? 'stop-circle-outline'
                        : 'play-circle-outline'
                    }
                    size={14}
                    color={
                      dualMutedPlay && activePlayMemberIds.length > 0 ? '#090D14' : AppTheme.accent
                    }
                  />
                  <Text
                    style={[
                      styles.compareToolbarBtnText,
                      dualMutedPlay && activePlayMemberIds.length > 0 && { color: '#090D14' },
                    ]}
                  >
                    {dualMutedPlay && activePlayMemberIds.length > 0
                      ? '停止同播'
                      : '同时静音播放'}
                  </Text>
                </Pressable>
              ) : null}

              {selectedKeyframeSlot !== null ? (
                <Pressable
                  onPress={() => onSelectKeyframeSlot(null)}
                  style={styles.compareToolbarBtn}
                >
                  <Ionicons name="close-circle-outline" size={14} color={AppTheme.textSecondary} />
                  <Text style={styles.compareToolbarBtnText}>回到封面</Text>
                </Pressable>
              ) : null}
            </>
          ) : null}
        </View>
      </View>

      {hasVideos ? (
        <Text style={styles.compareTipText}>
          提示：点任意关键帧会在所有副本间同步高亮同一阶段画面，方便对比清晰度、画幅与内容；也可直接点「播放」或「同时静音播放」。
        </Text>
      ) : null}

      <View style={[styles.compareGrid, isWideCompare && styles.compareGridWide]}>
        {compareGroup.members.map((m) => {
          const isVideo = m.kind === 'video';
          const isPlaying = activePlayMemberIds.includes(m.id);
          const isTrash = trashSet.has(m.id);
          const isOnlyKeeper = keepSet.has(m.id) && keepSet.size <= 1;
          const isNasAlreadyOne = !isTrash && m.rating === 1;
          const mappedAsset = mapAssetUri(memberToThumbAsset(m, albumPassphrase));
          const effectiveDuration = videoDurationByMemberId[m.id] ?? m.durationSec;
          const kfState = keyframesByMemberId[m.id];
          const selectedFrame =
            selectedKeyframeSlot !== null
              ? kfState?.frames.find((f) => f.index === selectedKeyframeSlot) ??
                kfState?.frames[kfState.frames.length - 1]
              : undefined;
          const shownOverrideUri = selectedFrame?.fileUri || videoCoverByMemberId[m.id];

          return (
            <View
              key={m.id}
              style={[
                styles.compareCard,
                isWideCompare && styles.compareCardWide,
                isTrash
                  ? styles.memberCardTrash
                  : isNasAlreadyOne
                    ? styles.memberCardOneStar
                    : hasGroupTrash
                      ? styles.memberCardKeep
                      : null,
              ]}
            >
              <View style={styles.compareMediaStage}>
                {isVideo && isPlaying ? (
                  <DeckVideoPlayer
                    asset={{ ...mappedAsset, durationSec: effectiveDuration }}
                    active
                    nasCfg={nasCfg}
                    fotoSid={fotoSid}
                    nasSpace={m.space}
                    passphrase={m.passphrase ?? albumPassphrase}
                    autoPlay
                    initialMuted={dualMutedPlay}
                    initialSeekSec={playSeekByMemberId[m.id]}
                    extractMissingCover
                    nativeControls
                    renderControls={false}
                    onVideoFrameCached={onVideoFrameCached}
                    onClose={() => onStopMemberPlay(m.id)}
                  />
                ) : (
                  <>
                    <DupMemberThumb
                      member={m}
                      styleObj={styles.compareMediaFill}
                      mappedAsset={mappedAsset}
                      overrideUri={shownOverrideUri}
                      durationSec={effectiveDuration}
                      coverExtracting={Boolean(coverExtractingIds[m.id])}
                      onImageFailed={onEnqueueVideoCoverExtraction}
                      contentFit="contain"
                    />
                    {selectedFrame ? (
                      <View style={styles.compareFramePill}>
                        <Text style={styles.compareFramePillText}>
                          {`关键帧 #${selectedFrame.index + 1} · ${selectedFrame.label}`}
                        </Text>
                      </View>
                    ) : null}
                  </>
                )}

                {isVideo ? (
                  <View style={styles.compareMediaControlsRow}>
                    <Pressable
                      onPress={() =>
                        onToggleComparePlay(
                          m.id,
                          !isPlaying && selectedFrame ? selectedFrame.timeSec : undefined,
                        )
                      }
                      style={[styles.comparePlayBtn, isPlaying && styles.comparePlayBtnActive]}
                    >
                      <Ionicons
                        name={isPlaying ? 'stop' : 'play'}
                        size={12}
                        color={isPlaying ? '#FFFFFF' : '#090D14'}
                      />
                      <Text
                        style={[styles.comparePlayBtnText, isPlaying && { color: '#FFFFFF' }]}
                      >
                        {isPlaying
                          ? '停止播放'
                          : selectedFrame
                            ? `从 ${selectedFrame.label} 播`
                            : '播放视频'}
                      </Text>
                    </Pressable>
                    <Pressable
                      onPress={() => onOpenPreview(m, compareGroup.groupKey)}
                      style={styles.compareExpandBtn}
                    >
                      <Ionicons name="expand-outline" size={13} color={AppTheme.textPrimary} />
                    </Pressable>
                  </View>
                ) : null}
              </View>

              {isVideo ? (
                <View style={styles.compareKfSection}>
                  <View style={styles.compareKfHeaderRow}>
                    <Text style={styles.compareKfLabel}>
                      {kfState?.status === 'loading'
                        ? `正在抽取关键帧 (${kfState.frames.length}/4)…`
                        : kfState?.frames.length
                          ? `关键帧 (${kfState.frames.length})`
                          : kfState?.status === 'unsupported'
                            ? '当前平台暂不支持截帧'
                            : kfState?.status === 'error'
                              ? '截帧失败'
                              : '待截取关键帧'}
                    </Text>
                    {kfState?.status === 'error' ? (
                      <Pressable onPress={() => onExtractMemberKeyframes(m)} hitSlop={6}>
                        <Text style={styles.compareRetryText}>重试</Text>
                      </Pressable>
                    ) : null}
                  </View>
                  {kfState?.frames.length ? (
                    <View style={styles.kfStripRow}>
                      {kfState.frames.map((frame) => {
                        const isSlotActive = selectedKeyframeSlot === frame.index;
                        return (
                          <Pressable
                            key={frame.index}
                            onPress={() =>
                              onSelectKeyframeSlot(
                                selectedKeyframeSlot === frame.index ? null : frame.index,
                              )
                            }
                            style={[styles.kfTile, isSlotActive && styles.kfTileActive]}
                          >
                            <Image
                              source={{ uri: frame.fileUri }}
                              style={styles.kfTileImg}
                              contentFit="cover"
                              cachePolicy={resolveImageViewCachePolicy(frame.fileUri)}
                            />
                            <View
                              style={[
                                styles.kfTileLabelBar,
                                isSlotActive && styles.kfTileLabelBarActive,
                              ]}
                            >
                              <Text
                                style={[
                                  styles.kfTileLabel,
                                  isSlotActive && { color: '#090D14' },
                                ]}
                              >
                                {frame.label}
                              </Text>
                            </View>
                          </Pressable>
                        );
                      })}
                    </View>
                  ) : kfState?.status === 'loading' ? (
                    <View style={styles.kfLoadingBox}>
                      <ActivityIndicator size="small" color={AppTheme.accentWarm} />
                      <Text style={styles.kfHintText}>正在通过 Range 代理读取关键帧…</Text>
                    </View>
                  ) : (
                    <Text style={styles.kfHintText}>{kfState?.errorMessage || '暂无关键帧'}</Text>
                  )}
                </View>
              ) : null}

              <View style={styles.compareMetaBlock}>
                <Text style={styles.memberFilename} numberOfLines={1}>
                  {m.filename}
                </Text>
                <Text style={styles.memberPath} numberOfLines={2}>
                  {m.folderPath}
                </Text>
                <Text style={styles.compareMetaStrong}>
                  {`${formatBytes(m.filesize)}${effectiveDuration ? ` · ${formatShortVideoDuration(effectiveDuration)}` : ''} · ${m.width}×${m.height}`}
                </Text>
                <Text style={styles.memberMeta}>
                  {`#${m.id} · ${formatNasStarLabel(m.rating)} · 写入 ${formatMtimeShort(m.mtimeSec)}`}
                </Text>
              </View>

              <Pressable
                onPress={() => onToggleManualMember(compareGroup, m.id, currentKeepIds)}
                disabled={isOnlyKeeper}
                style={[
                  styles.memberToggleBtn,
                  isTrash
                    ? styles.memberToggleBtnTrash
                    : isNasAlreadyOne
                      ? styles.memberToggleBtnOneStar
                      : isOnlyKeeper
                        ? styles.memberToggleBtnKeep
                        : styles.memberToggleBtnMarkAction,
                  isOnlyKeeper && { opacity: 0.72 },
                ]}
              >
                <Ionicons
                  name={
                    isTrash
                      ? 'arrow-undo-outline'
                      : isNasAlreadyOne
                        ? 'trash-outline'
                        : isOnlyKeeper
                          ? 'checkmark-circle'
                          : 'flag-outline'
                  }
                  size={13}
                  color={
                    isTrash
                      ? '#FFFFFF'
                      : isNasAlreadyOne
                        ? AppTheme.accentWarm
                        : isOnlyKeeper
                          ? AppTheme.success
                          : AppTheme.danger
                  }
                />
                <Text
                  style={[
                    styles.memberToggleText,
                    isTrash && { color: '#FFFFFF' },
                    isNasAlreadyOne && { color: AppTheme.accentWarm },
                    !isTrash && !isNasAlreadyOne && !isOnlyKeeper && { color: AppTheme.danger },
                  ]}
                  numberOfLines={1}
                >
                  {isTrash
                    ? '已标淘汰 · 点此恢复'
                    : isOnlyKeeper
                      ? '✓ 保留（至少留1份）'
                      : isNasAlreadyOne
                        ? '已是1★ · 纳入清理'
                        : hasGroupTrash
                          ? '也标 1★ 淘汰'
                          : '标 1★ 淘汰这张'}
                </Text>
              </Pressable>
            </View>
          );
        })}
      </View>
    </ScrollView>
  );
}
