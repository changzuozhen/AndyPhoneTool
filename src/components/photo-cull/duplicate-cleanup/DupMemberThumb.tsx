import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';

import { AppTheme } from '@/constants/theme';
import { formatAssetDateTime } from '@/lib/photo-cull/cullEngine';
import type { DupScanMember } from '@/lib/photo-cull/duplicateCleanupPlan';
import type { CullAsset } from '@/lib/photo-cull/types';
import { formatShortVideoDuration } from '@/lib/photo-cull/videoStreamHelper';
import { resolveImageViewCachePolicy } from '@/lib/storage/storagePolicy';

import {
  buildDupMemberThumbCandidates,
  isThumbStateUnusable,
  memberToThumbAsset,
} from './dupThumbModel';
import { duplicateCleanupStyles as styles } from './duplicateCleanupStyles';

export { buildDupMemberThumbCandidates, isThumbStateUnusable, memberToThumbAsset };

export function formatMtimeShort(mtimeSec: number | null): string {
  if (!mtimeSec || mtimeSec <= 0) return '写入时间未知';
  return formatAssetDateTime(mtimeSec * 1000);
}

export interface DupMemberThumbProps {
  member: DupScanMember;
  styleObj: StyleProp<ViewStyle>;
  mappedAsset: CullAsset;
  overrideUri?: string;
  durationSec?: number;
  coverExtracting?: boolean;
  onImageFailed?: (member: DupScanMember) => void;
  contentFit?: 'cover' | 'contain';
  compact?: boolean;
}

export function DupMemberThumb({
  member,
  styleObj,
  mappedAsset,
  overrideUri,
  durationSec,
  coverExtracting = false,
  onImageFailed,
  contentFit = 'cover',
  compact = false,
}: DupMemberThumbProps) {
  const candidates = useMemo(
    () => buildDupMemberThumbCandidates(mappedAsset, overrideUri),
    [mappedAsset, overrideUri],
  );

  const candidatesKey = candidates.join('|');
  const [candIdx, setCandIdx] = useState(0);
  const [failedAll, setFailedAll] = useState(false);

  useEffect(() => {
    setCandIdx(0);
    setFailedAll(false);
  }, [candidatesKey]);

  const activeUri = !failedAll && candIdx < candidates.length ? candidates[candIdx] : '';
  const effectiveDuration = durationSec ?? member.durationSec;
  const isVideo = member.kind === 'video';

  return (
    <View style={[styleObj, styles.thumbFrame]}>
      {activeUri ? (
        <Image
          source={{ uri: activeUri }}
          style={StyleSheet.absoluteFill}
          contentFit={contentFit}
          cachePolicy={resolveImageViewCachePolicy(activeUri)}
          onError={() => {
            if (candIdx + 1 < candidates.length) {
              setCandIdx((prev) => prev + 1);
            } else {
              setFailedAll(true);
              onImageFailed?.(member);
            }
          }}
        />
      ) : null}

      {!activeUri ? (
        <View style={styles.thumbPlaceholder}>
          {coverExtracting ? (
            <ActivityIndicator size="small" color={AppTheme.accentWarm} />
          ) : (
            <Ionicons
              name={isVideo ? 'videocam-outline' : 'image-outline'}
              size={compact ? 18 : 24}
              color={AppTheme.textSecondary}
            />
          )}
          <Text style={styles.thumbPlaceholderText} numberOfLines={2}>
            {coverExtracting
              ? '正在抽取封面帧…'
              : isVideo
                ? '暂无缩略图\n点对比可播放/截帧'
                : '缩略图加载失败'}
          </Text>
        </View>
      ) : null}

      {isVideo ? (
        <View style={styles.videoBadge}>
          <Ionicons name="play" size={9} color="#090D14" />
          <Text style={styles.videoBadgeText}>
            {effectiveDuration && effectiveDuration > 0
              ? formatShortVideoDuration(effectiveDuration)
              : '视频'}
          </Text>
        </View>
      ) : null}
    </View>
  );
}
