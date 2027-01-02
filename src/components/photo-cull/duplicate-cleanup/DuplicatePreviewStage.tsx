import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import React from 'react';
import { ActivityIndicator, Pressable, ScrollView, Text, View } from 'react-native';

import { DeckVideoPlayer } from '@/components/photo-cull/DeckVideoPlayer';
import { AppTheme } from '@/constants/theme';
import { formatAssetDateTime, formatNasStarLabel } from '@/lib/photo-cull/cullEngine';
import type { DupScanMember } from '@/lib/photo-cull/duplicateCleanupPlan';
import type { CullAsset } from '@/lib/photo-cull/types';
import { formatShortVideoDuration } from '@/lib/photo-cull/videoStreamHelper';
import { resolveImageViewCachePolicy } from '@/lib/storage/storagePolicy';
import { formatBytes } from '@/lib/synology/formEncoding';
import type { NasServerConfig } from '@/lib/synology/nasKeychain';

import { DupMemberThumb, formatMtimeShort, memberToThumbAsset } from './DupMemberThumb';
import { duplicateCleanupStyles as styles } from './duplicateCleanupStyles';
import type { KeyframeMemberState } from './useDuplicateMediaKeyframeQueue';

export interface DuplicatePreviewStageProps {
  previewMember: DupScanMember;
  nasCfg: NasServerConfig;
  fotoSid: string | null;
  albumPassphrase?: string;
  mapAssetUri: (asset: CullAsset) => CullAsset;
  previewPlaying: boolean;
  previewSeekSec?: number;
  onChangePreviewPlaying: (playing: boolean) => void;
  onChangePreviewSeekSec: (seekSec: number | undefined) => void;
  videoCoverUri?: string;
  videoDurationSec?: number;
  coverExtracting: boolean;
  keyframeState?: KeyframeMemberState;
  onEnqueueVideoCoverExtraction: (member: DupScanMember) => void;
  onExtractMemberKeyframes: (member: DupScanMember) => void;
  onVideoFrameCached?: (assetId: string, fileUri: string, durationSec?: number) => void;
}

export function DuplicatePreviewStage({
  previewMember,
  nasCfg,
  fotoSid,
  albumPassphrase,
  mapAssetUri,
  previewPlaying,
  previewSeekSec,
  onChangePreviewPlaying,
  onChangePreviewSeekSec,
  videoCoverUri,
  videoDurationSec,
  coverExtracting,
  keyframeState: kfState,
  onEnqueueVideoCoverExtraction,
  onExtractMemberKeyframes,
  onVideoFrameCached,
}: DuplicatePreviewStageProps) {
  const previewAsset = memberToThumbAsset(previewMember, albumPassphrase);
  const mappedPreview = mapAssetUri(previewAsset);
  const thumbUri = videoCoverUri || mappedPreview.thumbUri || '';
  const xlUri = videoCoverUri || mappedPreview.previewUri || mappedPreview.uri;
  const isXlCached = Boolean((videoCoverUri || mappedPreview.previewUri)?.startsWith('file://'));
  const isVideo = previewMember.kind === 'video';
  const effectiveDuration = videoDurationSec ?? previewMember.durationSec;

  return (
    <ScrollView contentContainerStyle={styles.previewWrap}>
      <View style={styles.previewImgBox}>
        {isVideo && previewPlaying ? (
          <DeckVideoPlayer
            asset={{ ...previewAsset, durationSec: effectiveDuration }}
            active
            nasCfg={nasCfg}
            fotoSid={fotoSid}
            nasSpace={previewMember.space}
            passphrase={previewMember.passphrase ?? albumPassphrase}
            autoPlay
            initialSeekSec={previewSeekSec}
            extractMissingCover
            nativeControls
            renderControls
            onVideoFrameCached={onVideoFrameCached}
            onClose={() => onChangePreviewPlaying(false)}
          />
        ) : (
          <>
            {isVideo ? (
              <DupMemberThumb
                member={previewMember}
                styleObj={styles.previewImg}
                mappedAsset={mappedPreview}
                overrideUri={videoCoverUri}
                durationSec={effectiveDuration}
                coverExtracting={coverExtracting}
                onImageFailed={onEnqueueVideoCoverExtraction}
                contentFit="contain"
              />
            ) : (
              <Image
                source={{ uri: xlUri }}
                placeholder={thumbUri ? { uri: thumbUri } : undefined}
                placeholderContentFit="contain"
                style={styles.previewImg}
                contentFit="contain"
                transition={160}
                cachePolicy={resolveImageViewCachePolicy(xlUri)}
              />
            )}
            <View style={styles.previewQualityBadge}>
              {!isVideo && !isXlCached && nasCfg.scheme === 'https' ? (
                <ActivityIndicator size="small" color={AppTheme.accentWarm} />
              ) : (
                <Ionicons
                  name={
                    isVideo
                      ? 'videocam-outline'
                      : isXlCached
                        ? 'checkmark-circle'
                        : 'image-outline'
                  }
                  size={13}
                  color={
                    isVideo
                      ? AppTheme.accentWarm
                      : isXlCached
                        ? AppTheme.success
                        : AppTheme.accentWarm
                  }
                />
              )}
              <Text style={styles.previewQualityText}>
                {isVideo
                  ? effectiveDuration && effectiveDuration > 0
                    ? `视频封面 · ${formatShortVideoDuration(effectiveDuration)}`
                    : '视频封面'
                  : isXlCached
                    ? '高清预览 (XL)'
                    : nasCfg.scheme === 'https'
                      ? '正在加载高清预览 (XL)…'
                      : '预览 (XL)'}
              </Text>
            </View>
            {isVideo ? (
              <Pressable
                onPress={() => {
                  onChangePreviewSeekSec(undefined);
                  onChangePreviewPlaying(true);
                }}
                style={styles.previewPlayCenterBtn}
              >
                <Ionicons name="play" size={28} color="#090D14" style={{ marginLeft: 3 }} />
                <Text style={styles.previewPlayCenterText}>播放视频</Text>
              </Pressable>
            ) : null}
          </>
        )}
      </View>

      {isVideo ? (
        <View style={styles.previewKeyframeCard}>
          <View style={styles.previewKfHeader}>
            <Text style={styles.previewKfTitle}>关键帧快捷对比（点任意帧跳到该秒播放）</Text>
            <Pressable
              onPress={() => onExtractMemberKeyframes(previewMember)}
              disabled={kfState?.status === 'loading'}
              style={styles.compareActionChip}
            >
              {kfState?.status === 'loading' ? (
                <ActivityIndicator size="small" color={AppTheme.accentWarm} />
              ) : (
                <Ionicons name="film-outline" size={13} color={AppTheme.accentWarm} />
              )}
              <Text style={styles.compareActionChipText}>
                {kfState?.status === 'loading'
                  ? '截帧中…'
                  : kfState?.frames.length
                    ? '重截'
                    : '截取关键帧'}
              </Text>
            </Pressable>
          </View>
          {kfState?.frames.length ? (
            <View style={styles.kfStripRow}>
              {kfState.frames.map((frame) => (
                <Pressable
                  key={frame.index}
                  onPress={() => {
                    onChangePreviewSeekSec(frame.timeSec);
                    onChangePreviewPlaying(true);
                  }}
                  style={styles.kfTile}
                >
                  <Image
                    source={{ uri: frame.fileUri }}
                    style={styles.kfTileImg}
                    contentFit="cover"
                    cachePolicy={resolveImageViewCachePolicy(frame.fileUri)}
                  />
                  <View style={styles.kfTileLabelBar}>
                    <Text style={styles.kfTileLabel}>{frame.label}</Text>
                  </View>
                </Pressable>
              ))}
            </View>
          ) : kfState?.errorMessage ? (
            <Text style={styles.kfHintText}>{kfState.errorMessage}</Text>
          ) : (
            <Text style={styles.kfHintText}>
              点击「截取关键帧」可快速抽取首段 / 1/3 / 2/3 / 尾段画面
            </Text>
          )}
        </View>
      ) : null}

      <View style={styles.previewMetaCard}>
        <Text style={styles.previewFilename}>{previewMember.filename}</Text>
        <Text style={styles.previewPath}>{previewMember.folderPath}</Text>
        <Text style={styles.previewMetaLine}>
          {`#${previewMember.id} · ${previewMember.width}×${previewMember.height}${effectiveDuration ? ` · ${formatShortVideoDuration(effectiveDuration)}` : ''} · ${formatBytes(previewMember.filesize)} · ${formatNasStarLabel(previewMember.rating)}`}
        </Text>
        <Text style={styles.previewMetaLine}>
          {`拍摄 ${formatAssetDateTime(previewMember.time * 1000)} · 写入 ${formatMtimeShort(previewMember.mtimeSec)}`}
        </Text>
      </View>
    </ScrollView>
  );
}
