/**
 * 暗房轻量视频播放器（基于 expo-video + 原生回环 Range 代理）：
 * - 仅在用户点击播放后按需挂载，切卡/失焦/进后台立即暂停并销毁代理与播放器实例。
 * - 群晖 NAS 自签名 HTTPS / 带鉴权视频统一通过 NasTlsClient 回环代理零全量缓冲串流。
 * - 支持多候选源（直连下载 Download <-> 转码串流 Streaming）错误回退与手动切换。
 * - 暴露 extractNasVideoCoverFrame 供无可用封面帧的 NAS 视频在后台按需抽帧回填。
 */
import { Ionicons } from '@expo/vector-icons';
import { useEvent } from 'expo';
import { useVideoPlayer, VideoView } from 'expo-video';
import NasTlsClient from 'nas-tls-client';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import { AppTheme } from '@/constants/theme';
import { resolveNasVideoStreamCandidates } from '@/lib/photo-cull/nasPhotosProvider';
import type { CullAsset, SynologyPhotosSpace } from '@/lib/photo-cull/types';
import type { NasVideoStreamCandidate } from '@/lib/photo-cull/videoStreamHelper';
import {
  getPinnedCertFingerprint,
  type NasServerConfig,
} from '@/lib/synology/nasKeychain';

export interface DeckVideoPlayerProps {
  asset: CullAsset;
  active: boolean;
  nasCfg?: NasServerConfig;
  fotoSid?: string | null;
  nasSpace?: SynologyPhotosSpace;
  passphrase?: string;
  pinnedSha256?: string | null;
  autoPlay?: boolean;
  extractMissingCover?: boolean;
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
        return {
          fileUri: extracted.fileUri,
          durationSec: extracted.durationSec,
        };
      }
    } finally {
      void NasTlsClient.unregisterStreamProxyAsync(reg.token);
    }
  }
  return null;
}

export function DeckVideoPlayer({
  asset,
  active,
  nasCfg,
  fotoSid,
  nasSpace,
  passphrase,
  pinnedSha256,
  autoPlay = true,
  extractMissingCover = false,
  onClose,
  onVideoFrameCached,
  onFirstFrame,
}: DeckVideoPlayerProps) {
  const [candidates, setCandidates] = useState<NasVideoStreamCandidate[]>([]);
  const [candidateIndex, setCandidateIndex] = useState(0);
  const [retryNonce, setRetryNonce] = useState(0);
  const [preparing, setPreparing] = useState(true);
  const [hasFirstFrame, setHasFirstFrame] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const proxyTokenRef = useRef<string | null>(null);
  const coverExtractedForRef = useRef<string | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const onFirstFrameRef = useRef(onFirstFrame);
  onFirstFrameRef.current = onFirstFrame;
  const onVideoFrameCachedRef = useRef(onVideoFrameCached);
  onVideoFrameCachedRef.current = onVideoFrameCached;

  const player = useVideoPlayer(null, (instance) => {
    instance.loop = false;
    instance.timeUpdateEventInterval = 0.25;
  });

  const statusPayload = useEvent(player, 'statusChange', {
    status: player.status,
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
    coverExtractedForRef.current = null;
  }, [asset.id]);

  // 解析候选源 -> 注册回环代理 -> 异步挂载播放源
  useEffect(() => {
    if (!active) return;

    let cancelled = false;
    setPreparing(true);
    setHasFirstFrame(false);
    setErrorMsg(null);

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
    } else if (statusPayload.status === 'loading') {
      setPreparing(true);
    } else if (statusPayload.status === 'error') {
      setPreparing(false);
      setErrorMsg(statusPayload.error?.message || '视频解码或网络串流失败');
    }
  }, [active, statusPayload.error?.message, statusPayload.status]);

  const currentCandidate = candidates[Math.min(candidateIndex, Math.max(0, candidates.length - 1))];
  const hasMultipleCandidates = candidates.length > 1;
  const nextCandidateIdx = hasMultipleCandidates ? (candidateIndex + 1) % candidates.length : 0;
  const nextCandidate = hasMultipleCandidates ? candidates[nextCandidateIdx] : null;

  const handleSwitchCandidate = useCallback(() => {
    if (!hasMultipleCandidates) return;
    setErrorMsg(null);
    setPreparing(true);
    setCandidateIndex((prev) => (prev + 1) % candidates.length);
  }, [candidates.length, hasMultipleCandidates]);

  const handleRetry = useCallback(() => {
    setErrorMsg(null);
    setPreparing(true);
    setRetryNonce((n) => n + 1);
  }, []);

  if (!active) return null;

  const showLoadingOverlay = (preparing || !hasFirstFrame) && !errorMsg;

  return (
    <View style={styles.container}>
      <VideoView
        player={player}
        style={styles.video}
        nativeControls
        contentFit="contain"
        fullscreenOptions={{ enable: true }}
        onFirstFrameRender={() => {
          setHasFirstFrame(true);
          setPreparing(false);
          onFirstFrameRef.current?.();
        }}
      />

      {/* 顶部控制条：候选模式切换 & 收起 */}
      <View style={styles.topBar} pointerEvents="box-none">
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
            onPress={() => {
              try {
                player.pause();
              } catch {
                // Ignore teardown errors
              }
              releaseProxy();
              onClose();
            }}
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
        <View style={styles.errorBanner}>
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
});
