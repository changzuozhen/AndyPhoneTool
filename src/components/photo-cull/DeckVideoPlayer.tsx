/**
 * 暗房轻量视频播放器（基于 expo-video + 原生回环 Range 代理）：
 * - 仅在用户点击播放后按需挂载，切卡/失焦/进后台立即暂停并销毁代理与播放器实例。
 * - 支持两种控制形态：
 *   1) 默认系统控制条（`renderControls=true`, `nativeControls=true`），用于 AssetPreviewModal；
 *   2) 沉浸内联层（`renderControls=false`, `nativeControls=false`），置于 SwipeDeckCard 的 GestureDetector 内，
 *      搭配外部独立 DeckVideoInlineControls，确保播放中/暂停/播完后主画面仍可直接四向滑卡切图。
 * - 群晖 NAS 自签名 HTTPS / 带鉴权视频统一通过 NasTlsClient 回环代理零全量缓冲串流。
 * - 支持多候选源（直连下载 Download <-> 转码串流 Streaming）错误回退、手动切换与一键全屏原生播放。
 */
import { Ionicons } from '@expo/vector-icons';
import { useEvent, useEventListener } from 'expo';
import { useVideoPlayer, VideoView } from 'expo-video';
import NasTlsClient from 'nas-tls-client';
import React, {
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  ActivityIndicator,
  AppState,
  type GestureResponderEvent,
  type LayoutChangeEvent,
  PanResponder,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import { AppTheme } from '@/constants/theme';
import { resolveNasVideoStreamCandidates } from '@/lib/photo-cull/nasPhotosProvider';
import type { CullAsset, SynologyPhotosSpace } from '@/lib/photo-cull/types';
import {
  buildVideoKeyframeCacheKey,
  computeVideoKeyframeSlots,
  type NasVideoStreamCandidate,
} from '@/lib/photo-cull/videoStreamHelper';
import {
  getPinnedCertFingerprint,
  type NasServerConfig,
} from '@/lib/synology/nasKeychain';

export interface DeckVideoControlState {
  playing: boolean;
  ended: boolean;
  muted: boolean;
  currentTime: number;
  duration: number;
  preparing: boolean;
  hasFirstFrame: boolean;
  errorMsg: string | null;
  currentCandidate: NasVideoStreamCandidate | null;
  nextCandidate: NasVideoStreamCandidate | null;
  hasMultipleCandidates: boolean;
  isSynology: boolean;
}

export interface DeckVideoPlayerHandle {
  togglePlayPause: () => void;
  toggleMute: () => void;
  seekTo: (seconds: number) => void;
  enterFullscreen: () => void;
  switchCandidate: () => void;
  retry: () => void;
  close: () => void;
}

export interface DeckVideoPlayerProps {
  asset: CullAsset;
  active: boolean;
  nasCfg?: NasServerConfig;
  fotoSid?: string | null;
  nasSpace?: SynologyPhotosSpace;
  passphrase?: string;
  pinnedSha256?: string | null;
  autoPlay?: boolean;
  initialMuted?: boolean;
  initialSeekSec?: number;
  extractMissingCover?: boolean;
  nativeControls?: boolean;
  renderControls?: boolean;
  topInset?: number;
  bottomInset?: number;
  onControlStateChange?: (state: DeckVideoControlState) => void;
  onClose?: () => void;
  onVideoFrameCached?: (assetId: string, fileUri: string, durationSec?: number) => void;
  onFirstFrame?: () => void;
}

export interface ExtractNasVideoCoverParams {
  asset: CullAsset;
  nasCfg: NasServerConfig;
  fotoSid: string;
  nasSpace?: SynologyPhotosSpace;
  passphrase?: string;
  pinnedSha256?: string | null;
  isCancelled?: () => boolean;
}

export interface ExtractNasVideoCoverResult {
  fileUri: string;
  durationSec?: number;
}

export interface ExtractedVideoKeyframe {
  index: number;
  timeSec: number;
  label: string;
  fileUri: string;
  width?: number;
  height?: number;
  cached?: boolean;
}

export interface ExtractNasVideoKeyframesParams {
  asset: CullAsset;
  nasCfg: NasServerConfig;
  fotoSid: string;
  nasSpace?: SynologyPhotosSpace;
  passphrase?: string;
  pinnedSha256?: string | null;
  count?: number;
  maxDimensionPx?: number;
  isCancelled?: () => boolean;
  onKeyframe?: (frame: ExtractedVideoKeyframe, durationSec?: number) => void;
}

export interface ExtractNasVideoKeyframesResult {
  frames: ExtractedVideoKeyframe[];
  durationSec?: number;
  unsupported?: boolean;
  errorMessage?: string;
}

const knownVideoDurationsByAssetId = new Map<string, number>();

export function getCachedVideoDurationSec(assetId: string): number | undefined {
  return knownVideoDurationsByAssetId.get(assetId);
}

function rememberVideoDuration(assetId: string, durationSec?: number): void {
  if (typeof durationSec === 'number' && Number.isFinite(durationSec) && durationSec > 0) {
    knownVideoDurationsByAssetId.set(assetId, durationSec);
  }
}

export function formatVideoClock(rawSeconds: number): string {
  const safe = Number.isFinite(rawSeconds) && rawSeconds > 0 ? Math.floor(rawSeconds) : 0;
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function isHttpsUrl(url: string): boolean {
  return /^https:\/\//i.test(url.trim());
}

function formatCandidateLabel(kind: NasVideoStreamCandidate['kind']): string {
  return kind === 'streaming' ? '串流模式' : '直连原画';
}

async function resolveEffectivePinnedSha256(
  nasCfg: NasServerConfig | undefined,
  explicitPin?: string | null,
): Promise<string | undefined> {
  if (explicitPin && explicitPin.trim()) return explicitPin.trim();
  if (!nasCfg || nasCfg.scheme !== 'https' || !nasCfg.host.trim()) return undefined;
  try {
    const stored = await getPinnedCertFingerprint(nasCfg.host, nasCfg.port);
    return stored && stored.trim() ? stored.trim() : undefined;
  } catch {
    return undefined;
  }
}

async function resolvePlayableCandidates(params: {
  asset: CullAsset;
  nasCfg?: NasServerConfig;
  fotoSid?: string | null;
  nasSpace?: SynologyPhotosSpace;
  passphrase?: string;
}): Promise<NasVideoStreamCandidate[]> {
  const { asset, nasCfg, fotoSid, nasSpace, passphrase } = params;
  if (asset.source !== 'synology') {
    const uri = (asset.videoStreamUrl || asset.videoDownloadUrl || asset.uri || '').trim();
    return uri ? [{ kind: 'download', url: uri, cacheKey: `video:${asset.id}` }] : [];
  }

  if (nasCfg && fotoSid && fotoSid.trim()) {
    try {
      const resolved = await resolveNasVideoStreamCandidates(nasCfg, fotoSid, {
        id: asset.id,
        ownerUserId: asset.ownerUserId,
        synologyItemIds: asset.synologyItemIds,
        videoStreamUrl: asset.videoStreamUrl,
        videoDownloadUrl: asset.videoDownloadUrl,
        space: nasSpace,
        passphrase,
      });
      if (resolved.length > 0) return resolved;
    } catch {
      // Fall through to any pre-populated URLs on asset
    }
  }

  const fallbacks: NasVideoStreamCandidate[] = [];
  if (asset.videoDownloadUrl?.trim()) {
    fallbacks.push({
      kind: 'download',
      url: asset.videoDownloadUrl.trim(),
      cacheKey: `video:${asset.id}:download`,
    });
  }
  if (asset.videoStreamUrl?.trim()) {
    fallbacks.push({
      kind: 'streaming',
      url: asset.videoStreamUrl.trim(),
      cacheKey: `video:${asset.id}:streaming`,
    });
  }
  if (fallbacks.length === 0 && asset.uri?.trim() && /^https?:\/\//i.test(asset.uri)) {
    fallbacks.push({
      kind: 'download',
      url: asset.uri.trim(),
      cacheKey: `video:${asset.id}:fallback`,
    });
  }
  return fallbacks;
}

/**
 * 通过原生回环 Range 代理懒抽取 NAS 视频封面帧，并在完成后立即注销临时代理 token。
 */
export async function extractNasVideoCoverFrame(
  params: ExtractNasVideoCoverParams,
): Promise<ExtractNasVideoCoverResult | null> {
  const { asset, nasCfg, fotoSid, nasSpace, passphrase, pinnedSha256, isCancelled } = params;
  if (asset.source !== 'synology' || asset.mediaType !== 'video') return null;

  const candidates = await resolvePlayableCandidates({
    asset,
    nasCfg,
    fotoSid,
    nasSpace,
    passphrase,
  });
  if (candidates.length === 0 || isCancelled?.()) return null;

  const effectivePin = await resolveEffectivePinnedSha256(nasCfg, pinnedSha256);
  if (isCancelled?.()) return null;

  for (const candidate of candidates) {
    if (isCancelled?.()) return null;
    const reg = await NasTlsClient.registerStreamProxyAsync({
      url: candidate.url,
      pinnedSha256: isHttpsUrl(candidate.url) ? effectivePin : undefined,
      cacheKey: candidate.cacheKey,
      timeoutMs: 25_000,
    });
    if (!reg.ok || !reg.proxyUrl || !reg.token) {
      if (reg.token) {
        void NasTlsClient.unregisterStreamProxyAsync(reg.token);
      }
      continue;
    }

    try {
      if (isCancelled?.()) return null;
      const extracted = await NasTlsClient.extractVideoFrameToCacheAsync({
        url: reg.proxyUrl,
        cacheKey: `${asset.id}_preview`,
        maxDimensionPx: 1280,
        timeSec: 0.5,
        timeoutMs: 25_000,
      });
      if (extracted.ok && extracted.fileUri) {
        rememberVideoDuration(asset.id, extracted.durationSec);
        return {
          fileUri: extracted.fileUri,
          durationSec: extracted.durationSec ?? getCachedVideoDurationSec(asset.id),
        };
      }
    } finally {
      void NasTlsClient.unregisterStreamProxyAsync(reg.token);
    }
  }
  return null;
}

/**
 * 复用单个原生回环 Range 代理 token，顺序截取视频多处关键帧（默认 4 帧）作为快捷对比图并落盘缓存。
 * 若首帧命中磁盘缓存且未携带时长，则在后续非缓存帧返回真实时长后自动重算剩余采样点。
 */
export async function extractNasVideoKeyframes(
  params: ExtractNasVideoKeyframesParams,
): Promise<ExtractNasVideoKeyframesResult> {
  const {
    asset,
    nasCfg,
    fotoSid,
    nasSpace,
    passphrase,
    pinnedSha256,
    count = 4,
    maxDimensionPx = 640,
    isCancelled,
    onKeyframe,
  } = params;

  if (asset.source !== 'synology' || asset.mediaType !== 'video') {
    return { frames: [], errorMessage: '仅支持群晖视频关键帧截取' };
  }

  const candidates = await resolvePlayableCandidates({
    asset,
    nasCfg,
    fotoSid,
    nasSpace,
    passphrase,
  });
  if (candidates.length === 0 || isCancelled?.()) {
    return { frames: [], errorMessage: candidates.length === 0 ? '未找到可用的视频源' : undefined };
  }

  const effectivePin = await resolveEffectivePinnedSha256(nasCfg, pinnedSha256);
  if (isCancelled?.()) return { frames: [] };

  let lastErrorMessage: string | undefined;
  let knownDuration: number | undefined =
    (typeof asset.durationSec === 'number' && Number.isFinite(asset.durationSec) && asset.durationSec > 0
      ? asset.durationSec
      : undefined) ?? getCachedVideoDurationSec(asset.id);
  const sig = asset.fileSize && asset.fileSize > 0 ? String(asset.fileSize) : undefined;

  for (const candidate of candidates) {
    if (isCancelled?.()) return { frames: [], durationSec: knownDuration };
    const reg = await NasTlsClient.registerStreamProxyAsync({
      url: candidate.url,
      pinnedSha256: isHttpsUrl(candidate.url) ? effectivePin : undefined,
      cacheKey: candidate.cacheKey,
      timeoutMs: 25_000,
    });
    if (!reg.ok || !reg.proxyUrl || !reg.token) {
      if (reg.token) {
        void NasTlsClient.unregisterStreamProxyAsync(reg.token);
      }
      lastErrorMessage = reg.errorMessage || '本地串流代理初始化失败';
      continue;
    }

    const frames: ExtractedVideoKeyframe[] = [];
    try {
      let slots = computeVideoKeyframeSlots(knownDuration, { count });
      let slotIdx = 0;
      let recomputedWithDuration = Boolean(knownDuration);

      while (slotIdx < slots.length) {
        if (isCancelled?.()) {
          return { frames, durationSec: knownDuration };
        }
        const slot = slots[slotIdx];
        const extracted = await NasTlsClient.extractVideoFrameToCacheAsync({
          url: reg.proxyUrl,
          cacheKey: buildVideoKeyframeCacheKey(asset.id, slot.index, sig),
          maxDimensionPx,
          timeSec: slot.timeSec,
          timeoutMs: 25_000,
        });

        if (!extracted.ok || !extracted.fileUri) {
          if (extracted.errorCode === 'UNSUPPORTED') {
            return {
              frames,
              durationSec: knownDuration,
              unsupported: true,
              errorMessage: '当前平台暂不支持视频关键帧截取',
            };
          }
          lastErrorMessage = extracted.errorMessage || '关键帧截取失败';
          // 首帧就失败则尝试下一个候选源（如直连 -> 串流）
          if (frames.length === 0) break;
          slotIdx += 1;
          continue;
        }

        if (
          typeof extracted.durationSec === 'number' &&
          Number.isFinite(extracted.durationSec) &&
          extracted.durationSec > 0
        ) {
          knownDuration = extracted.durationSec;
          rememberVideoDuration(asset.id, extracted.durationSec);
        }

        const frame: ExtractedVideoKeyframe = {
          index: slot.index,
          timeSec: slot.timeSec,
          label: slot.label,
          fileUri: extracted.fileUri,
          width: extracted.width,
          height: extracted.height,
          cached: extracted.cached,
        };
        frames.push(frame);
        onKeyframe?.(frame, knownDuration);

        if (!recomputedWithDuration && knownDuration) {
          recomputedWithDuration = true;
          const updatedSlots = computeVideoKeyframeSlots(knownDuration, { count });
          const nextRemaining = updatedSlots.filter((s) => s.index > slot.index);
          slots = [...slots.slice(0, slotIdx + 1), ...nextRemaining];
        }

        slotIdx += 1;
      }

      if (frames.length > 0) {
        return { frames, durationSec: knownDuration };
      }
    } finally {
      void NasTlsClient.unregisterStreamProxyAsync(reg.token);
    }
  }

  return {
    frames: [],
    durationSec: knownDuration,
    errorMessage: lastErrorMessage || '关键帧截取失败',
  };
}

export const DeckVideoPlayer = React.forwardRef<DeckVideoPlayerHandle, DeckVideoPlayerProps>(
  function DeckVideoPlayer(
    {
      asset,
      active,
      nasCfg,
      fotoSid,
      nasSpace,
      passphrase,
      pinnedSha256,
      autoPlay = true,
      initialMuted = false,
      initialSeekSec,
      extractMissingCover = false,
      nativeControls = true,
      renderControls = true,
      topInset = 12,
      bottomInset = 64,
      onControlStateChange,
      onClose,
      onVideoFrameCached,
      onFirstFrame,
    },
    ref,
  ) {
    const [candidates, setCandidates] = useState<NasVideoStreamCandidate[]>([]);
    const [candidateIndex, setCandidateIndex] = useState(0);
    const [retryNonce, setRetryNonce] = useState(0);
    const [preparing, setPreparing] = useState(true);
    const [hasFirstFrame, setHasFirstFrame] = useState(false);
    const [errorMsg, setErrorMsg] = useState<string | null>(null);
    const [isEnded, setIsEnded] = useState(false);
    const [currentTime, setCurrentTime] = useState(0);
    const [durationSec, setDurationSec] = useState(asset.durationSec ?? 0);

    const videoViewRef = useRef<VideoView | null>(null);
    const proxyTokenRef = useRef<string | null>(null);
    const coverExtractedForRef = useRef<string | null>(null);
    const onCloseRef = useRef(onClose);
    onCloseRef.current = onClose;
    const onFirstFrameRef = useRef(onFirstFrame);
    onFirstFrameRef.current = onFirstFrame;
    const onVideoFrameCachedRef = useRef(onVideoFrameCached);
    onVideoFrameCachedRef.current = onVideoFrameCached;
    const onControlStateChangeRef = useRef(onControlStateChange);
    onControlStateChangeRef.current = onControlStateChange;
    const isEndedRef = useRef(false);
    isEndedRef.current = isEnded;
    const appliedInitialSeekForRef = useRef<string | null>(null);

    const player = useVideoPlayer(null, (instance) => {
      instance.loop = false;
      instance.muted = initialMuted;
      instance.timeUpdateEventInterval = 0.2;
    });

    const statusPayload = useEvent(player, 'statusChange', {
      status: player.status,
    });
    const playingPayload = useEvent(player, 'playingChange', {
      isPlaying: player.playing,
    });
    const mutedPayload = useEvent(player, 'mutedChange', {
      muted: player.muted,
    });

    useEventListener(player, 'timeUpdate', (payload) => {
      if (!active) return;
      const nextTime = typeof payload?.currentTime === 'number' ? payload.currentTime : 0;
      setCurrentTime(Math.max(0, nextTime));
      const d = player.duration;
      if (typeof d === 'number' && Number.isFinite(d) && d > 0) {
        setDurationSec(d);
      }
      if (isEndedRef.current && nextTime + 0.35 < (d || durationSec)) {
        setIsEnded(false);
      }
    });

    useEventListener(player, 'playToEnd', () => {
      if (!active) return;
      setIsEnded(true);
      const d = player.duration;
      if (typeof d === 'number' && Number.isFinite(d) && d > 0) {
        setDurationSec(d);
        setCurrentTime(d);
      }
    });

    const releaseProxy = useCallback(() => {
      const token = proxyTokenRef.current;
      proxyTokenRef.current = null;
      if (token) {
        void NasTlsClient.unregisterStreamProxyAsync(token);
      }
    }, []);

    // App 进入后台或非激活态时立即暂停播放并退出播放器
    useEffect(() => {
      if (!active) {
        try {
          player.pause();
        } catch {
          // Ignore teardown errors
        }
        releaseProxy();
        return;
      }
      const sub = AppState.addEventListener('change', (nextState) => {
        if (nextState !== 'active') {
          try {
            player.pause();
          } catch {
            // Ignore teardown errors
          }
          releaseProxy();
          onCloseRef.current?.();
        }
      });
      return () => {
        sub.remove();
      };
    }, [active, player, releaseProxy]);

    // 组件卸载时确保暂停并释放回环代理 token
    useEffect(() => {
      return () => {
        try {
          player.pause();
        } catch {
          // Ignore teardown errors
        }
        releaseProxy();
      };
    }, [player, releaseProxy]);

    // 切素材时重置候选索引与状态
    useEffect(() => {
      setCandidates([]);
      setCandidateIndex(0);
      setErrorMsg(null);
      setHasFirstFrame(false);
      setPreparing(true);
      setIsEnded(false);
      setCurrentTime(0);
      setDurationSec(asset.durationSec ?? 0);
      coverExtractedForRef.current = null;
      appliedInitialSeekForRef.current = null;
    }, [asset.durationSec, asset.id]);

    // 解析候选源 -> 注册回环代理 -> 异步挂载播放源
    useEffect(() => {
      if (!active) return;

      let cancelled = false;
      setPreparing(true);
      setHasFirstFrame(false);
      setErrorMsg(null);
      setIsEnded(false);
      setCurrentTime(0);

      const run = async () => {
        releaseProxy();

        const list = await resolvePlayableCandidates({
          asset,
          nasCfg,
          fotoSid,
          nasSpace,
          passphrase,
        });
        if (cancelled) return;

        setCandidates(list);
        if (list.length === 0) {
          setPreparing(false);
          setErrorMsg('未找到可用的视频播放地址');
          return;
        }

        const safeIdx = Math.min(candidateIndex, list.length - 1);
        const chosen = list[safeIdx];
        let playableUri = chosen.url;
        let proxyUrlForExtract: string | null = null;

        if (asset.source === 'synology') {
          const effectivePin = await resolveEffectivePinnedSha256(nasCfg, pinnedSha256);
          if (cancelled) return;

          const reg = await NasTlsClient.registerStreamProxyAsync({
            url: chosen.url,
            pinnedSha256: isHttpsUrl(chosen.url) ? effectivePin : undefined,
            cacheKey: chosen.cacheKey,
            timeoutMs: 30_000,
          });

          if (cancelled) {
            if (reg.token) {
              void NasTlsClient.unregisterStreamProxyAsync(reg.token);
            }
            return;
          }

          if (reg.ok && reg.proxyUrl && reg.token) {
            proxyTokenRef.current = reg.token;
            playableUri = reg.proxyUrl;
            proxyUrlForExtract = reg.proxyUrl;
          } else if (isHttpsUrl(chosen.url) && effectivePin) {
            setPreparing(false);
            setErrorMsg(reg.errorMessage || '本地安全串流代理初始化失败，请重试');
            return;
          }
        }

        try {
          await player.replaceAsync({ uri: playableUri });
          if (cancelled) return;
          if (
            typeof initialSeekSec === 'number' &&
            Number.isFinite(initialSeekSec) &&
            initialSeekSec > 0 &&
            appliedInitialSeekForRef.current !== `${asset.id}:${initialSeekSec}`
          ) {
            appliedInitialSeekForRef.current = `${asset.id}:${initialSeekSec}`;
            try {
              player.currentTime = initialSeekSec;
              setCurrentTime(initialSeekSec);
            } catch {
              // Ignore seek errors before readyToPlay
            }
          }
          if (autoPlay) {
            player.play();
          }
        } catch (err) {
          if (cancelled) return;
          setPreparing(false);
          setErrorMsg(err instanceof Error ? err.message : '视频源加载失败');
          return;
        }

        if (
          extractMissingCover &&
          proxyUrlForExtract &&
          onVideoFrameCachedRef.current &&
          coverExtractedForRef.current !== asset.id
        ) {
          coverExtractedForRef.current = asset.id;
          void NasTlsClient.extractVideoFrameToCacheAsync({
            url: proxyUrlForExtract,
            cacheKey: `${asset.id}_preview`,
            maxDimensionPx: 1280,
            timeSec: 0.5,
            timeoutMs: 25_000,
          }).then((res) => {
            if (!cancelled && res.ok && res.fileUri) {
              onVideoFrameCachedRef.current?.(asset.id, res.fileUri, res.durationSec);
            }
          });
        }
      };

      void run();

      return () => {
        cancelled = true;
        releaseProxy();
      };
    }, [
      active,
      asset,
      autoPlay,
      candidateIndex,
      extractMissingCover,
      fotoSid,
      initialSeekSec,
      nasCfg,
      nasSpace,
      passphrase,
      pinnedSha256,
      player,
      releaseProxy,
      retryNonce,
    ]);

    // 同步播放器状态与错误消息
    useEffect(() => {
      if (!active) return;
      if (statusPayload.status === 'readyToPlay') {
        setPreparing(false);
        setErrorMsg(null);
        const d = player.duration;
        if (typeof d === 'number' && Number.isFinite(d) && d > 0) {
          setDurationSec(d);
        }
      } else if (statusPayload.status === 'loading') {
        setPreparing(true);
      } else if (statusPayload.status === 'error') {
        setPreparing(false);
        setErrorMsg(statusPayload.error?.message || '视频解码或网络串流失败');
      }
    }, [active, player, statusPayload.error?.message, statusPayload.status]);

    const currentCandidate =
      candidates.length > 0
        ? candidates[Math.min(candidateIndex, Math.max(0, candidates.length - 1))]
        : null;
    const hasMultipleCandidates = candidates.length > 1;
    const nextCandidateIdx = hasMultipleCandidates ? (candidateIndex + 1) % candidates.length : 0;
    const nextCandidate = hasMultipleCandidates ? candidates[nextCandidateIdx] : null;

    const handleSwitchCandidate = useCallback(() => {
      if (!hasMultipleCandidates) return;
      setErrorMsg(null);
      setPreparing(true);
      setIsEnded(false);
      setCandidateIndex((prev) => (prev + 1) % candidates.length);
    }, [candidates.length, hasMultipleCandidates]);

    const handleRetry = useCallback(() => {
      setErrorMsg(null);
      setPreparing(true);
      setIsEnded(false);
      setRetryNonce((n) => n + 1);
    }, []);

    const handleClose = useCallback(() => {
      try {
        player.pause();
      } catch {
        // Ignore teardown errors
      }
      releaseProxy();
      onCloseRef.current?.();
    }, [player, releaseProxy]);

    const handleTogglePlayPause = useCallback(() => {
      try {
        if (isEndedRef.current) {
          player.currentTime = 0;
          setCurrentTime(0);
          setIsEnded(false);
          player.play();
          return;
        }
        if (player.playing) {
          player.pause();
        } else {
          player.play();
        }
      } catch {
        // Ignore player state errors during teardown
      }
    }, [player]);

    const handleToggleMute = useCallback(() => {
      try {
        player.muted = !player.muted;
      } catch {
        // Ignore player state errors during teardown
      }
    }, [player]);

    const handleSeekTo = useCallback(
      (seconds: number) => {
        try {
          const total =
            Number.isFinite(player.duration) && player.duration > 0
              ? player.duration
              : durationSec;
          const clamped = Math.max(0, total > 0 ? Math.min(total, seconds) : seconds);
          player.currentTime = clamped;
          setCurrentTime(clamped);
          if (isEndedRef.current && total > 0 && clamped + 0.35 < total) {
            setIsEnded(false);
          }
        } catch {
          // Ignore seek errors during teardown
        }
      },
      [durationSec, player],
    );

    const handleEnterFullscreen = useCallback(() => {
      void videoViewRef.current?.enterFullscreen?.();
    }, []);

    useImperativeHandle(
      ref,
      () => ({
        togglePlayPause: handleTogglePlayPause,
        toggleMute: handleToggleMute,
        seekTo: handleSeekTo,
        enterFullscreen: handleEnterFullscreen,
        switchCandidate: handleSwitchCandidate,
        retry: handleRetry,
        close: handleClose,
      }),
      [
        handleClose,
        handleEnterFullscreen,
        handleRetry,
        handleSeekTo,
        handleSwitchCandidate,
        handleToggleMute,
        handleTogglePlayPause,
      ],
    );

    const controlState = useMemo<DeckVideoControlState>(
      () => ({
        playing: Boolean(playingPayload.isPlaying),
        ended: isEnded,
        muted: Boolean(mutedPayload.muted),
        currentTime,
        duration: durationSec,
        preparing,
        hasFirstFrame,
        errorMsg,
        currentCandidate,
        nextCandidate,
        hasMultipleCandidates,
        isSynology: asset.source === 'synology',
      }),
      [
        asset.source,
        currentCandidate,
        currentTime,
        durationSec,
        errorMsg,
        hasFirstFrame,
        hasMultipleCandidates,
        isEnded,
        mutedPayload.muted,
        nextCandidate,
        playingPayload.isPlaying,
        preparing,
      ],
    );

    useEffect(() => {
      if (!active) return;
      onControlStateChangeRef.current?.(controlState);
    }, [active, controlState]);

    if (!active) return null;

    const showLoadingOverlay = (preparing || !hasFirstFrame) && !errorMsg;

    return (
      <View
        style={styles.container}
        pointerEvents={renderControls ? 'auto' : 'none'}
      >
        <VideoView
          ref={videoViewRef}
          player={player}
          style={styles.video}
          nativeControls={nativeControls}
          contentFit="contain"
          fullscreenOptions={{ enable: true }}
          onFirstFrameRender={() => {
            setHasFirstFrame(true);
            setPreparing(false);
            const d = player.duration;
            if (typeof d === 'number' && Number.isFinite(d) && d > 0) {
              setDurationSec(d);
            }
            onFirstFrameRef.current?.();
          }}
        />

        {renderControls && (
          <>
            {/* 顶部控制条：避让安全区，模式切换 & 收起 */}
            <View
              style={[styles.topBar, { top: Math.max(12, topInset) }]}
              pointerEvents="box-none"
            >
              <View style={styles.topLeft} pointerEvents="box-none">
                {currentCandidate && asset.source === 'synology' && (
                  <View style={styles.modePill}>
                    <Ionicons
                      name={currentCandidate.kind === 'streaming' ? 'flash' : 'download-outline'}
                      size={11}
                      color={AppTheme.accentWarm}
                    />
                    <Text style={styles.modePillText}>
                      {formatCandidateLabel(currentCandidate.kind)}
                    </Text>
                  </View>
                )}
                {hasMultipleCandidates && nextCandidate && (
                  <Pressable
                    onPress={handleSwitchCandidate}
                    hitSlop={6}
                    accessibilityRole="button"
                    accessibilityLabel={`切换为${formatCandidateLabel(nextCandidate.kind)}`}
                    style={({ pressed }) => [styles.switchBtn, pressed && { opacity: 0.72 }]}
                  >
                    <Ionicons name="swap-horizontal" size={12} color={AppTheme.textPrimary} />
                    <Text style={styles.switchBtnText}>
                      切至{formatCandidateLabel(nextCandidate.kind)}
                    </Text>
                  </Pressable>
                )}
              </View>

              {onClose && (
                <Pressable
                  onPress={handleClose}
                  hitSlop={8}
                  accessibilityRole="button"
                  accessibilityLabel="收起视频播放器"
                  style={({ pressed }) => [styles.closeBtn, pressed && { opacity: 0.75 }]}
                >
                  <Ionicons name="close" size={16} color={AppTheme.textPrimary} />
                  <Text style={styles.closeBtnText}>收起</Text>
                </Pressable>
              )}
            </View>

            {/* 首帧加载提示 */}
            {showLoadingOverlay && (
              <View style={styles.loadingOverlay} pointerEvents="none">
                <View style={styles.loadingCard}>
                  <ActivityIndicator size="small" color={AppTheme.accentWarm} />
                  <Text style={styles.loadingText}>正在建立高速串流...</Text>
                </View>
              </View>
            )}

            {/* 播放错误横幅与候选回退按钮 */}
            {errorMsg && (
              <View style={[styles.errorBanner, { bottom: Math.max(64, bottomInset) }]}>
                <View style={styles.errorHeader}>
                  <Ionicons name="alert-circle" size={16} color={AppTheme.danger} />
                  <Text style={styles.errorText} numberOfLines={3}>
                    {errorMsg}
                  </Text>
                </View>
                <View style={styles.errorActions}>
                  <Pressable
                    onPress={handleRetry}
                    accessibilityRole="button"
                    accessibilityLabel="重试播放"
                    style={({ pressed }) => [styles.errorBtn, pressed && { opacity: 0.78 }]}
                  >
                    <Ionicons name="refresh" size={13} color={AppTheme.textPrimary} />
                    <Text style={styles.errorBtnText}>重试</Text>
                  </Pressable>
                  {hasMultipleCandidates && nextCandidate && (
                    <Pressable
                      onPress={handleSwitchCandidate}
                      accessibilityRole="button"
                      accessibilityLabel={`切换为${formatCandidateLabel(nextCandidate.kind)}`}
                      style={({ pressed }) => [
                        styles.errorBtn,
                        styles.errorBtnPrimary,
                        pressed && { opacity: 0.8 },
                      ]}
                    >
                      <Ionicons name="swap-horizontal" size={13} color="#090D14" />
                      <Text style={styles.errorBtnPrimaryText}>
                        改用{formatCandidateLabel(nextCandidate.kind)}
                      </Text>
                    </Pressable>
                  )}
                </View>
              </View>
            )}
          </>
        )}
      </View>
    );
  },
);

export interface DeckVideoInlineControlsProps {
  state: DeckVideoControlState | null;
  playerRef: React.RefObject<DeckVideoPlayerHandle | null>;
  topInset?: number;
  leftInset?: number;
  rightInset?: number;
  bottomInset?: number;
}

/**
 * 方案 B 精简控制层（置于 SwipeDeckCard 的 GestureDetector 之外）：
 * - 顶部模式切换/收起胶囊避让状态栏与相册顶栏；
 * - 底部仅一条紧凑控制条拦截进度条 seek 触摸，画面其余区域 100% 透传四向滑卡手势；
 * - 播放结束/暂停时居中展示轻量重播/播放按钮，不挡滑卡，点全屏可进入系统原生播放器。
 */
export function DeckVideoInlineControls({
  state,
  playerRef,
  topInset = 12,
  leftInset = 12,
  rightInset = 12,
  bottomInset = 24,
}: DeckVideoInlineControlsProps) {
  const [trackWidth, setTrackWidth] = useState(0);
  const [scrubRatio, setScrubRatio] = useState<number | null>(null);
  const trackWidthRef = useRef(0);
  const trackPageXRef = useRef(0);
  const durationRef = useRef(0);
  durationRef.current = state?.duration ?? 0;

  const computeRatioFromLocation = useCallback((locationX: number) => {
    const w = trackWidthRef.current;
    if (w <= 0) return 0;
    return Math.max(0, Math.min(1, locationX / w));
  }, []);

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onStartShouldSetPanResponderCapture: () => true,
        onMoveShouldSetPanResponderCapture: () => true,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: (e: GestureResponderEvent) => {
          const ratio = computeRatioFromLocation(e.nativeEvent.locationX);
          trackPageXRef.current = e.nativeEvent.pageX - e.nativeEvent.locationX;
          setScrubRatio(ratio);
        },
        onPanResponderMove: (e: GestureResponderEvent) => {
          const localX = e.nativeEvent.pageX - trackPageXRef.current;
          const ratio = computeRatioFromLocation(localX);
          setScrubRatio(ratio);
        },
        onPanResponderRelease: (e: GestureResponderEvent) => {
          const localX = e.nativeEvent.pageX - trackPageXRef.current;
          const ratio = computeRatioFromLocation(localX);
          const total = durationRef.current;
          if (total > 0) {
            playerRef.current?.seekTo(ratio * total);
          }
          setScrubRatio(null);
        },
        onPanResponderTerminate: () => {
          setScrubRatio(null);
        },
      }),
    [computeRatioFromLocation, playerRef],
  );

  if (!state) return null;

  const totalSec = state.duration > 0 ? state.duration : 0;
  const liveRatio = totalSec > 0 ? Math.max(0, Math.min(1, state.currentTime / totalSec)) : 0;
  const shownRatio = scrubRatio ?? liveRatio;
  const shownSec = scrubRatio !== null && totalSec > 0 ? scrubRatio * totalSec : state.currentTime;
  const showLoadingOverlay = (state.preparing || !state.hasFirstFrame) && !state.errorMsg;
  const showCenterResume =
    !showLoadingOverlay && !state.errorMsg && (state.ended || !state.playing);

  const handleTrackLayout = (e: LayoutChangeEvent) => {
    const w = e.nativeEvent.layout.width;
    if (w > 0) {
      trackWidthRef.current = w;
      setTrackWidth(w);
    }
  };

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
      {/* 顶部模式切换与收起（位于相册顶栏下方，绝不撞状态栏） */}
      <View
        style={[
          styles.topBar,
          {
            top: Math.max(12, topInset),
            left: Math.max(12, leftInset),
            right: Math.max(12, rightInset),
          },
        ]}
        pointerEvents="box-none"
      >
        <View style={styles.topLeft} pointerEvents="box-none">
          {state.currentCandidate && state.isSynology && (
            <View style={styles.modePill}>
              <Ionicons
                name={state.currentCandidate.kind === 'streaming' ? 'flash' : 'download-outline'}
                size={11}
                color={AppTheme.accentWarm}
              />
              <Text style={styles.modePillText}>
                {formatCandidateLabel(state.currentCandidate.kind)}
              </Text>
            </View>
          )}
          {state.hasMultipleCandidates && state.nextCandidate && (
            <Pressable
              onPress={() => playerRef.current?.switchCandidate()}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel={`切换为${formatCandidateLabel(state.nextCandidate.kind)}`}
              style={({ pressed }) => [styles.switchBtn, pressed && { opacity: 0.72 }]}
            >
              <Ionicons name="swap-horizontal" size={12} color={AppTheme.textPrimary} />
              <Text style={styles.switchBtnText}>
                切至{formatCandidateLabel(state.nextCandidate.kind)}
              </Text>
            </Pressable>
          )}
        </View>

        <Pressable
          onPress={() => playerRef.current?.close()}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel="收起视频播放器"
          style={({ pressed }) => [styles.closeBtn, pressed && { opacity: 0.75 }]}
        >
          <Ionicons name="close" size={16} color={AppTheme.textPrimary} />
          <Text style={styles.closeBtnText}>收起</Text>
        </Pressable>
      </View>

      {/* 首帧加载中 */}
      {showLoadingOverlay && (
        <View style={styles.loadingOverlay} pointerEvents="none">
          <View style={styles.loadingCard}>
            <ActivityIndicator size="small" color={AppTheme.accentWarm} />
            <Text style={styles.loadingText}>正在建立高速串流...</Text>
          </View>
        </View>
      )}

      {/* 暂停或播放结束：居中轻量按钮，仅按钮吃点击，外部区域仍可四向滑卡 */}
      {showCenterResume && (
        <View style={styles.centerActionWrap} pointerEvents="box-none">
          <Pressable
            onPress={() => playerRef.current?.togglePlayPause()}
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel={state.ended ? '重播视频' : '继续播放视频'}
            style={({ pressed }) => [
              styles.centerResumeBtn,
              pressed && { opacity: 0.8, transform: [{ scale: 0.94 }] },
            ]}
          >
            <Ionicons
              name={state.ended ? 'refresh' : 'play'}
              size={28}
              color={AppTheme.accentWarm}
              style={state.ended ? undefined : { marginLeft: 3 }}
            />
          </Pressable>
          <Text style={styles.centerResumeHint}>
            {state.ended ? '已播完 · 直接滑卡整理或点重播' : '已暂停 · 直接滑卡整理或点继续'}
          </Text>
        </View>
      )}

      {/* 错误横幅（避开底栏与紧凑控制条） */}
      {state.errorMsg && (
        <View
          style={[
            styles.errorBanner,
            {
              bottom: Math.max(76, bottomInset + 56),
              left: Math.max(16, leftInset),
              right: Math.max(16, rightInset),
            },
          ]}
        >
          <View style={styles.errorHeader}>
            <Ionicons name="alert-circle" size={16} color={AppTheme.danger} />
            <Text style={styles.errorText} numberOfLines={3}>
              {state.errorMsg}
            </Text>
          </View>
          <View style={styles.errorActions}>
            <Pressable
              onPress={() => playerRef.current?.retry()}
              accessibilityRole="button"
              accessibilityLabel="重试播放"
              style={({ pressed }) => [styles.errorBtn, pressed && { opacity: 0.78 }]}
            >
              <Ionicons name="refresh" size={13} color={AppTheme.textPrimary} />
              <Text style={styles.errorBtnText}>重试</Text>
            </Pressable>
            {state.hasMultipleCandidates && state.nextCandidate && (
              <Pressable
                onPress={() => playerRef.current?.switchCandidate()}
                accessibilityRole="button"
                accessibilityLabel={`切换为${formatCandidateLabel(state.nextCandidate.kind)}`}
                style={({ pressed }) => [
                  styles.errorBtn,
                  styles.errorBtnPrimary,
                  pressed && { opacity: 0.8 },
                ]}
              >
                <Ionicons name="swap-horizontal" size={13} color="#090D14" />
                <Text style={styles.errorBtnPrimaryText}>
                  改用{formatCandidateLabel(state.nextCandidate.kind)}
                </Text>
              </Pressable>
            )}
          </View>
        </View>
      )}

      {/* 底部紧凑控制条（仅此一条吃触摸，其余画面 100% 透传滑卡手势） */}
      <View
        pointerEvents="box-none"
        style={[
          styles.inlineBarAnchor,
          {
            bottom: Math.max(14, bottomInset),
            paddingLeft: Math.max(12, leftInset),
            paddingRight: Math.max(12, rightInset),
          },
        ]}
      >
        <View style={styles.inlineBarPill}>
          <Pressable
            onPress={() => playerRef.current?.togglePlayPause()}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={state.ended ? '重播' : state.playing ? '暂停' : '播放'}
            style={({ pressed }) => [styles.inlineIconBtn, pressed && { opacity: 0.72 }]}
          >
            <Ionicons
              name={state.ended ? 'refresh' : state.playing ? 'pause' : 'play'}
              size={18}
              color={AppTheme.textPrimary}
            />
          </Pressable>

          <Text style={styles.inlineTimeText}>{formatVideoClock(shownSec)}</Text>

          <View
            style={styles.scrubberTouchArea}
            onLayout={handleTrackLayout}
            {...panResponder.panHandlers}
            accessibilityRole="adjustable"
            accessibilityLabel="视频播放进度条"
          >
            <View style={styles.scrubberTrack}>
              <View
                style={[
                  styles.scrubberFill,
                  { width: `${Math.round(shownRatio * 1000) / 10}%` },
                ]}
              />
            </View>
            {trackWidth > 0 && (
              <View
                pointerEvents="none"
                style={[
                  styles.scrubberThumb,
                  scrubRatio !== null && styles.scrubberThumbActive,
                  { left: Math.max(0, Math.min(trackWidth - 12, shownRatio * trackWidth - 6)) },
                ]}
              />
            )}
          </View>

          <Text style={styles.inlineTimeText}>
            {totalSec > 0 ? formatVideoClock(totalSec) : '--:--'}
          </Text>

          <Pressable
            onPress={() => playerRef.current?.toggleMute()}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={state.muted ? '取消静音' : '静音'}
            style={({ pressed }) => [styles.inlineIconBtn, pressed && { opacity: 0.72 }]}
          >
            <Ionicons
              name={state.muted ? 'volume-mute' : 'volume-high'}
              size={17}
              color={state.muted ? AppTheme.textSecondary : AppTheme.textPrimary}
            />
          </Pressable>

          <Pressable
            onPress={() => playerRef.current?.enterFullscreen()}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="全屏原生播放"
            style={({ pressed }) => [styles.inlineIconBtn, pressed && { opacity: 0.72 }]}
          >
            <Ionicons name="expand-outline" size={16} color={AppTheme.textPrimary} />
          </Pressable>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    ...StyleSheet.absoluteFill,
    backgroundColor: '#050608',
    justifyContent: 'center',
    alignItems: 'center',
  },
  video: {
    width: '100%',
    height: '100%',
  },
  topBar: {
    position: 'absolute',
    top: 12,
    left: 12,
    right: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  topLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexShrink: 1,
  },
  modePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: 'rgba(10,12,16,0.82)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,179,71,0.55)',
  },
  modePillText: {
    color: AppTheme.accentWarm,
    fontSize: 11,
    fontWeight: '700',
  },
  switchBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: 'rgba(18,22,30,0.84)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.22)',
  },
  switchBtnText: {
    color: AppTheme.textPrimary,
    fontSize: 11,
    fontWeight: '600',
  },
  closeBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: 'rgba(10,12,16,0.84)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.24)',
  },
  closeBtnText: {
    color: AppTheme.textPrimary,
    fontSize: 11,
    fontWeight: '700',
  },
  loadingOverlay: {
    ...StyleSheet.absoluteFill,
    justifyContent: 'center',
    alignItems: 'center',
  },
  loadingCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 12,
    backgroundColor: 'rgba(12,15,22,0.86)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,179,71,0.45)',
  },
  loadingText: {
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '600',
  },
  centerActionWrap: {
    ...StyleSheet.absoluteFill,
    justifyContent: 'center',
    alignItems: 'center',
    gap: 10,
  },
  centerResumeBtn: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: 'rgba(10,13,20,0.8)',
    borderWidth: 1.5,
    borderColor: 'rgba(255,179,71,0.78)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  centerResumeHint: {
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '600',
    backgroundColor: 'rgba(10,12,16,0.72)',
    paddingHorizontal: 11,
    paddingVertical: 4,
    borderRadius: 999,
    overflow: 'hidden',
  },
  errorBanner: {
    position: 'absolute',
    left: 16,
    right: 16,
    bottom: 64,
    padding: 12,
    borderRadius: 12,
    backgroundColor: 'rgba(22,12,16,0.94)',
    borderWidth: 1,
    borderColor: 'rgba(255,107,107,0.55)',
    gap: 10,
  },
  errorHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
  },
  errorText: {
    flex: 1,
    color: AppTheme.textPrimary,
    fontSize: 12,
    lineHeight: 17,
  },
  errorActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 8,
  },
  errorBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 8,
    backgroundColor: 'rgba(255,255,255,0.1)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.2)',
  },
  errorBtnText: {
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '700',
  },
  errorBtnPrimary: {
    backgroundColor: AppTheme.accentWarm,
    borderColor: AppTheme.accentWarm,
  },
  errorBtnPrimaryText: {
    color: '#090D14',
    fontSize: 12,
    fontWeight: '800',
  },
  inlineBarAnchor: {
    position: 'absolute',
    left: 0,
    right: 0,
    alignItems: 'center',
  },
  inlineBarPill: {
    width: '100%',
    maxWidth: 520,
    height: 44,
    borderRadius: 22,
    paddingHorizontal: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: 'rgba(10,13,20,0.86)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.2)',
  },
  inlineIconBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
  },
  inlineTimeText: {
    color: AppTheme.textPrimary,
    fontSize: 11,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
    minWidth: 34,
    textAlign: 'center',
  },
  scrubberTouchArea: {
    flex: 1,
    height: 32,
    justifyContent: 'center',
  },
  scrubberTrack: {
    height: 3,
    borderRadius: 1.5,
    backgroundColor: 'rgba(255,255,255,0.26)',
    overflow: 'hidden',
  },
  scrubberFill: {
    height: '100%',
    backgroundColor: AppTheme.accentWarm,
  },
  scrubberThumb: {
    position: 'absolute',
    width: 12,
    height: 12,
    borderRadius: 6,
    backgroundColor: AppTheme.accentWarm,
    shadowColor: '#000',
    shadowOpacity: 0.45,
    shadowRadius: 3,
    shadowOffset: { width: 0, height: 1 },
  },
  scrubberThumbActive: {
    transform: [{ scale: 1.25 }],
  },
});
