import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { extractNasVideoCoverFrame } from '@/components/photo-cull/DeckVideoPlayer';
import { logNasImageLoadFail } from '@/lib/diagnostics/appLogger';
import { compactThumbReadyState } from '@/lib/photo-cull/nasThumbDiag';
import type { CullAsset, SynologyPhotosSpace } from '@/lib/photo-cull/types';
import { resolveImageViewCachePolicy } from '@/lib/storage/storagePolicy';
import type { NasServerConfig } from '@/lib/synology/nasKeychain';

import { buildDeckCardCoverCandidates } from './deckCardPureModel';

export { buildDeckCardCoverCandidates };

export interface UseDeckCardCoverStateOptions {
  asset: CullAsset;
  isTop: boolean;
  nasCfg?: NasServerConfig;
  fotoSid?: string | null;
  nasSpace?: SynologyPhotosSpace;
  passphrase?: string;
  pinnedSha256?: string | null;
  onVideoFrameCached?: (assetId: string, fileUri: string, durationSec?: number) => void;
  onCoverFallbackExhausted?: (asset: CullAsset) => void;
}

export function useDeckCardCoverState({
  asset,
  isTop,
  nasCfg,
  fotoSid,
  nasSpace,
  passphrase,
  pinnedSha256,
  onVideoFrameCached,
  onCoverFallbackExhausted,
}: UseDeckCardCoverStateOptions) {
  const [coverIdx, setCoverIdx] = useState(0);
  const [coverAllFailed, setCoverAllFailed] = useState(false);
  const [coverRetryNonce, setCoverRetryNonce] = useState(0);
  const [extractingCover, setExtractingCover] = useState(false);
  const extractedCoverAssetRef = useRef<string | null>(null);

  const coverCandidates = useMemo(
    () => buildDeckCardCoverCandidates(asset),
    [
      asset.id,
      asset.uri,
      asset.previewUri,
      asset.thumbUri,
      asset.previewFallbackUris,
      asset.thumbFallbackUris,
    ],
  );

  const activeCoverUri =
    coverCandidates[Math.min(coverIdx, Math.max(0, coverCandidates.length - 1))];
  const showCoverPlaceholder = coverAllFailed || !activeCoverUri;

  useEffect(() => {
    setCoverIdx(0);
    setCoverAllFailed(false);
    setExtractingCover(false);
  }, [asset.id, asset.uri, asset.previewUri]);

  useEffect(() => {
    if (
      !isTop ||
      asset.mediaType !== 'video' ||
      asset.source !== 'synology' ||
      !coverAllFailed ||
      !nasCfg ||
      !fotoSid ||
      !onVideoFrameCached ||
      extractedCoverAssetRef.current === asset.id
    ) {
      return;
    }
    extractedCoverAssetRef.current = asset.id;
    let cancelled = false;
    setExtractingCover(true);
    void extractNasVideoCoverFrame({
      asset,
      nasCfg,
      fotoSid,
      nasSpace,
      passphrase,
      pinnedSha256,
      isCancelled: () => cancelled,
    }).then((res) => {
      if (cancelled) return;
      setExtractingCover(false);
      if (res?.fileUri) {
        onVideoFrameCached(asset.id, res.fileUri, res.durationSec);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [
    asset,
    coverAllFailed,
    fotoSid,
    isTop,
    nasCfg,
    nasSpace,
    onVideoFrameCached,
    passphrase,
    pinnedSha256,
  ]);

  const handleCoverImageError = useCallback(
    (error?: string | null) => {
      logNasImageLoadFail({
        url: activeCoverUri,
        extra: {
          surface: 'deck',
          assetId: asset.id,
          ownerUserId: asset.ownerUserId,
          folderId: asset.folderId,
          mediaType: asset.mediaType,
          thumbReadyState: compactThumbReadyState(asset.thumbReadyState),
          cachePolicy: resolveImageViewCachePolicy(activeCoverUri),
          candidateIdx: coverIdx,
          candidateCount: coverCandidates.length,
          error: error ?? undefined,
        },
      });
      if (coverIdx + 1 < coverCandidates.length) {
        setCoverIdx((prev) => prev + 1);
      } else {
        setCoverAllFailed(true);
        onCoverFallbackExhausted?.(asset);
      }
    },
    [activeCoverUri, asset, coverCandidates.length, coverIdx, onCoverFallbackExhausted],
  );

  const handleRetryCover = useCallback(() => {
    extractedCoverAssetRef.current = null;
    setCoverIdx(0);
    setCoverAllFailed(false);
    setCoverRetryNonce((n) => n + 1);
  }, []);

  return {
    coverIdx,
    coverAllFailed,
    coverRetryNonce,
    extractingCover,
    coverCandidates,
    activeCoverUri,
    showCoverPlaceholder,
    handleCoverImageError,
    handleRetryCover,
  };
}
