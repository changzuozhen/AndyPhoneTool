import { useCallback, useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';

import {
  extractNasVideoCoverFrame,
  extractNasVideoKeyframes,
  type ExtractedVideoKeyframe,
} from '@/components/photo-cull/DeckVideoPlayer';
import type { DupGroup, DupScanMember } from '@/lib/photo-cull/duplicateCleanupPlan';
import type { NasServerConfig } from '@/lib/synology/nasKeychain';

import { isThumbStateUnusable, memberToThumbAsset } from './dupThumbModel';

export interface KeyframeMemberState {
  status: 'idle' | 'loading' | 'done' | 'error' | 'unsupported';
  frames: ExtractedVideoKeyframe[];
  durationSec?: number;
  errorMessage?: string;
}

export interface UseDuplicateMediaKeyframeQueueOptions {
  visible: boolean;
  stage: 'main' | 'confirm_mark' | 'done' | 'preview' | 'compare';
  activeTab: 'pairs' | 'manual';
  nasCfg: NasServerConfig;
  fotoSid: string | null;
  albumPassphrase?: string;
  hasPlan: boolean;
  visibleManualGroups: readonly { group: DupGroup }[];
  compareGroup: DupGroup | null;
  onVideoFrameCached?: (assetId: string, fileUri: string, durationSec?: number) => void;
}

export function useDuplicateMediaKeyframeQueue({
  visible,
  stage,
  activeTab,
  nasCfg,
  fotoSid,
  albumPassphrase,
  hasPlan,
  visibleManualGroups,
  compareGroup,
  onVideoFrameCached,
}: UseDuplicateMediaKeyframeQueueOptions) {
  const [keyframesByMemberId, setKeyframesByMemberId] = useState<
    Record<number, KeyframeMemberState>
  >({});
  const [keyframeBatchBusy, setKeyframeBatchBusy] = useState(false);
  const [videoCoverByMemberId, setVideoCoverByMemberId] = useState<Record<number, string>>({});
  const [videoDurationByMemberId, setVideoDurationByMemberId] = useState<Record<number, number>>(
    {},
  );
  const [coverExtractingIds, setCoverExtractingIds] = useState<Record<number, boolean>>({});

  const keyframeAbortRef = useRef<{ aborted: boolean }>({ aborted: false });
  const coverAttemptedIdsRef = useRef<Set<number>>(new Set());
  const coverActiveRef = useRef<boolean>(false);
  const coverQueueRef = useRef<DupScanMember[]>([]);
  const autoExtractedGroupRef = useRef<string | null>(null);

  const abortKeyframeExtraction = useCallback(() => {
    keyframeAbortRef.current.aborted = true;
  }, []);

  const resetMediaKeyframeQueue = useCallback(() => {
    keyframeAbortRef.current.aborted = true;
    setVideoCoverByMemberId({});
    setVideoDurationByMemberId({});
    setKeyframesByMemberId({});
    setKeyframeBatchBusy(false);
    coverAttemptedIdsRef.current.clear();
    coverQueueRef.current = [];
  }, []);

  useEffect(() => {
    if (!visible) {
      keyframeAbortRef.current.aborted = true;
      setKeyframeBatchBusy(false);
      coverQueueRef.current = [];
    }
  }, [visible]);

  // 串行懒抽取缺失/损坏缩略图的视频封面帧（仅在 DSM 缩略图不可用或加载失败时触发，避免冲击 NAS）
  const pumpCoverQueue = useCallback(async () => {
    if (coverActiveRef.current || !visible || !fotoSid || !nasCfg.host.trim()) return;
    coverActiveRef.current = true;
    try {
      while (coverQueueRef.current.length > 0) {
        const nextMember = coverQueueRef.current.shift();
        if (!nextMember) break;
        if (Platform.OS === 'android' || Platform.OS === 'web') break;
        setCoverExtractingIds((prev) => ({ ...prev, [nextMember.id]: true }));
        try {
          const thumbAsset = memberToThumbAsset(nextMember, albumPassphrase);
          const res = await extractNasVideoCoverFrame({
            asset: thumbAsset,
            nasCfg,
            fotoSid,
            nasSpace: nextMember.space,
            passphrase: nextMember.passphrase ?? albumPassphrase,
          });
          if (res?.fileUri) {
            setVideoCoverByMemberId((prev) => ({ ...prev, [nextMember.id]: res.fileUri }));
            if (res.durationSec && res.durationSec > 0) {
              setVideoDurationByMemberId((prev) => ({ ...prev, [nextMember.id]: res.durationSec! }));
            }
            onVideoFrameCached?.(thumbAsset.id, res.fileUri, res.durationSec);
          }
        } catch {
          // 忽略单个视频封面抽取失败，由占位卡引导用户点击对比播放
        } finally {
          setCoverExtractingIds((prev) => {
            if (!prev[nextMember.id]) return prev;
            const copy = { ...prev };
            delete copy[nextMember.id];
            return copy;
          });
        }
      }
    } finally {
      coverActiveRef.current = false;
    }
  }, [albumPassphrase, fotoSid, nasCfg, onVideoFrameCached, visible]);

  const enqueueVideoCoverExtraction = useCallback(
    (member: DupScanMember) => {
      if (member.kind !== 'video') return;
      if (!fotoSid || !nasCfg.host.trim()) return;
      if (coverAttemptedIdsRef.current.has(member.id)) return;
      coverAttemptedIdsRef.current.add(member.id);
      coverQueueRef.current.push(member);
      void pumpCoverQueue();
    },
    [fotoSid, nasCfg.host, pumpCoverQueue],
  );

  // 对明确标记全部缩略图尺寸不可用的视频主动排队抽封面帧
  useEffect(() => {
    if (!visible || !hasPlan || activeTab !== 'manual') return;
    if (Platform.OS === 'android' || Platform.OS === 'web') return;
    for (const item of visibleManualGroups.slice(0, 8)) {
      for (const m of item.group.members) {
        if (m.kind === 'video' && isThumbStateUnusable(m)) {
          enqueueVideoCoverExtraction(m);
        }
      }
    }
  }, [activeTab, enqueueVideoCoverExtraction, hasPlan, visible, visibleManualGroups]);

  const handleExtractMemberKeyframes = useCallback(
    async (member: DupScanMember) => {
      if (member.kind !== 'video' || !fotoSid || !nasCfg.host.trim()) return;
      if (keyframeAbortRef.current.aborted) {
        keyframeAbortRef.current = { aborted: false };
      }
      const thumbAsset = memberToThumbAsset(member, albumPassphrase);
      setKeyframesByMemberId((prev) => ({
        ...prev,
        [member.id]: {
          status: 'loading',
          frames: prev[member.id]?.frames ?? [],
          durationSec: videoDurationByMemberId[member.id] ?? member.durationSec,
        },
      }));
      const res = await extractNasVideoKeyframes({
        asset: {
          ...thumbAsset,
          durationSec: videoDurationByMemberId[member.id] ?? member.durationSec,
        },
        nasCfg,
        fotoSid,
        nasSpace: member.space,
        passphrase: member.passphrase ?? albumPassphrase,
        count: 4,
        maxDimensionPx: 640,
        isCancelled: () => keyframeAbortRef.current.aborted,
        onKeyframe: (frame, dur) => {
          if (dur && dur > 0) {
            setVideoDurationByMemberId((prev) => ({ ...prev, [member.id]: dur }));
          }
          if (frame.index === 0) {
            setVideoCoverByMemberId((prev) =>
              prev[member.id] ? prev : { ...prev, [member.id]: frame.fileUri },
            );
            onVideoFrameCached?.(thumbAsset.id, frame.fileUri, dur);
          }
          setKeyframesByMemberId((prev) => {
            const cur = prev[member.id]?.frames ?? [];
            const nextFrames = [...cur.filter((f) => f.index !== frame.index), frame].sort(
              (a, b) => a.index - b.index,
            );
            return {
              ...prev,
              [member.id]: {
                status: 'loading',
                frames: nextFrames,
                durationSec: dur ?? prev[member.id]?.durationSec,
              },
            };
          });
        },
      });

      if (res.durationSec && res.durationSec > 0) {
        setVideoDurationByMemberId((prev) => ({ ...prev, [member.id]: res.durationSec! }));
      }

      setKeyframesByMemberId((prev) => ({
        ...prev,
        [member.id]: {
          status: res.unsupported
            ? 'unsupported'
            : res.frames.length > 0
              ? 'done'
              : 'error',
          frames: res.frames.length > 0 ? res.frames : prev[member.id]?.frames ?? [],
          durationSec: res.durationSec ?? prev[member.id]?.durationSec,
          errorMessage: res.errorMessage,
        },
      }));
    },
    [albumPassphrase, fotoSid, nasCfg, onVideoFrameCached, videoDurationByMemberId],
  );

  const handleExtractGroupKeyframes = useCallback(
    async (group: DupGroup, force = false) => {
      const videoMembers = group.members.filter((m) => m.kind === 'video');
      if (videoMembers.length === 0 || !fotoSid || !nasCfg.host.trim()) return;
      keyframeAbortRef.current = { aborted: false };
      setKeyframeBatchBusy(true);
      try {
        for (const m of videoMembers) {
          if (keyframeAbortRef.current.aborted) break;
          const existing = keyframesByMemberId[m.id];
          if (!force && existing?.status === 'done' && existing.frames.length > 0) {
            continue;
          }
          await handleExtractMemberKeyframes(m);
        }
      } finally {
        setKeyframeBatchBusy(false);
      }
    },
    [fotoSid, handleExtractMemberKeyframes, keyframesByMemberId, nasCfg.host],
  );

  // 打开视频组对比台时，自动温和触发一次关键帧提取
  useEffect(() => {
    if (!visible || stage !== 'compare' || !compareGroup) {
      if (stage !== 'compare') autoExtractedGroupRef.current = null;
      return;
    }
    const hasVideo = compareGroup.members.some((m) => m.kind === 'video');
    if (!hasVideo) return;
    if (autoExtractedGroupRef.current === compareGroup.groupKey) return;
    autoExtractedGroupRef.current = compareGroup.groupKey;
    void handleExtractGroupKeyframes(compareGroup, false);
  }, [compareGroup, handleExtractGroupKeyframes, stage, visible]);

  return {
    keyframesByMemberId,
    keyframeBatchBusy,
    videoCoverByMemberId,
    videoDurationByMemberId,
    coverExtractingIds,
    enqueueVideoCoverExtraction,
    handleExtractMemberKeyframes,
    handleExtractGroupKeyframes,
    abortKeyframeExtraction,
    resetMediaKeyframeQueue,
  };
}
