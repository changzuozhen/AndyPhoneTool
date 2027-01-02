/**
 * NAS 远端已标星级统计与复查页分页/相册扫描控制器 Hook：
 * - 在整理台首页静默拉取时间线/文件夹 1★–5★ `count_with_filter` 精确分布；
 * - 在复查页「全部已标」按需拉取服务端已标条目或启动可取消的个人相册全量扫描。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { NasStarCounts } from '@/lib/photo-cull/cullEngine';
import {
  fetchNasPhotoAssetsPage,
  fetchNasRatingCountsByStar,
  scanNasAlbumAnnotatedAssets,
} from '@/lib/photo-cull/nasPhotosProvider';
import type {
  CullAsset,
  CullSortOrder,
  NasAlbumEntry,
  NasBrowseMode,
  ReviewFilterId,
  SynologyPhotosSpace,
} from '@/lib/photo-cull/types';
import type { NasServerConfig } from '@/lib/synology/nasKeychain';

export interface ReviewNasAnnotatedState {
  scopeKey: string;
  assets: CullAsset[];
  nextOffset: number;
  hasMore: boolean;
  loading: boolean;
  loadingMore: boolean;
  scanned: number;
  total: number | null;
  starCounts: NasStarCounts | null;
  mode: 'idle' | 'server_filter' | 'album_scan';
  cancelled: boolean;
  error: string | null;
}

export interface UsePhotoCullReviewScannerParams {
  storageHydrated: boolean;
  isNasMode: boolean;
  nasCfg: NasServerConfig;
  fotoSid: string | null;
  viewMode: 'home' | 'deck' | 'review';
  reviewSourceMode: 'annotated' | 'pending';
  reviewTab: ReviewFilterId;
  reviewBaseScopeKey: string;
  effectiveNasScopeSpace: SynologyPhotosSpace;
  effectiveNasScopeBrowseMode: NasBrowseMode;
  effectiveNasScopeFolderId?: number;
  effectiveNasScopeFolderPath: string;
  effectiveNasScopeAlbum: NasAlbumEntry | null;
  enableStemGrouping: boolean;
  sortOrder: CullSortOrder;
  executeNasPageFetchWithRecovery: (
    effectiveCfg: NasServerConfig,
    effectiveSid: string,
    fetchOpts: Parameters<typeof fetchNasPhotoAssetsPage>[2],
  ) => ReturnType<typeof fetchNasPhotoAssetsPage>;
}

export function usePhotoCullReviewScanner({
  storageHydrated,
  isNasMode,
  nasCfg,
  fotoSid,
  viewMode,
  reviewSourceMode,
  reviewTab,
  reviewBaseScopeKey,
  effectiveNasScopeSpace,
  effectiveNasScopeBrowseMode,
  effectiveNasScopeFolderId,
  effectiveNasScopeFolderPath,
  effectiveNasScopeAlbum,
  enableStemGrouping,
  sortOrder,
  executeNasPageFetchWithRecovery,
}: UsePhotoCullReviewScannerParams) {
  const [homeNasStarCounts, setHomeNasStarCounts] = useState<{
    scopeKey: string;
    counts: NasStarCounts;
  } | null>(null);

  const [reviewNasAnnotated, setReviewNasAnnotated] = useState<ReviewNasAnnotatedState>({
    scopeKey: '',
    assets: [],
    nextOffset: 0,
    hasMore: false,
    loading: false,
    loadingMore: false,
    scanned: 0,
    total: null,
    starCounts: null,
    mode: 'idle',
    cancelled: false,
    error: null,
  });

  const reviewScanCancelRef = useRef<{ cancelled: boolean }>({ cancelled: false });
  const reviewLoadEpochRef = useRef<number>(0);
  const starTabFetchedRef = useRef<Set<string>>(new Set());

  const cancelNasAlbumAnnotatedScan = useCallback(() => {
    reviewScanCancelRef.current.cancelled = true;
    setReviewNasAnnotated((prev) =>
      prev.mode === 'album_scan' && prev.loading
        ? { ...prev, loading: false, cancelled: true }
        : prev,
    );
  }, []);

  const loadNasReviewAnnotatedPage = useCallback(
    async (opts: { reset?: boolean; starFilter?: number }) => {
      if (!isNasMode || !nasCfg.host.trim() || !fotoSid) return;
      if (effectiveNasScopeBrowseMode === 'album') return;
      const targetScopeKey = reviewBaseScopeKey;
      const loadEpoch = opts.reset ? reviewLoadEpochRef.current + 1 : reviewLoadEpochRef.current;
      if (opts.reset) {
        reviewLoadEpochRef.current = loadEpoch;
      }
      const isSpecificStar =
        typeof opts.starFilter === 'number' && opts.starFilter >= 1 && opts.starFilter <= 5;
      const offset = opts.reset || isSpecificStar ? 0 : reviewNasAnnotated.nextOffset;
      const ratingValues = isSpecificStar ? [opts.starFilter!] : [1, 2, 3, 4, 5];

      setReviewNasAnnotated((prev) => ({
        ...prev,
        scopeKey: targetScopeKey,
        mode: 'server_filter',
        loading: opts.reset ? true : prev.loading,
        loadingMore: !opts.reset,
        cancelled: false,
        error: null,
        ...(opts.reset
          ? { assets: [], nextOffset: 0, hasMore: false, scanned: 0, total: null }
          : {}),
      }));

      try {
        const countsPromise =
          opts.reset && !isSpecificStar
            ? fetchNasRatingCountsByStar(nasCfg, fotoSid, {
                space: effectiveNasScopeSpace,
                browseMode: effectiveNasScopeBrowseMode,
                folderId: effectiveNasScopeFolderId,
                folderPath: effectiveNasScopeFolderPath || undefined,
              })
            : null;
        const page = await executeNasPageFetchWithRecovery(nasCfg, fotoSid, {
          space: effectiveNasScopeSpace,
          browseMode: effectiveNasScopeBrowseMode,
          folderId: effectiveNasScopeFolderId,
          folderPath: effectiveNasScopeFolderPath || undefined,
          sortOrder,
          offset,
          limit: 200,
          enableStemGrouping,
          includeTotalCount: opts.reset && !isSpecificStar,
          ratingValues,
        });
        const counts = countsPromise ? await countsPromise : null;
        if (loadEpoch !== reviewLoadEpochRef.current) return;
        if (counts) {
          setHomeNasStarCounts({ scopeKey: targetScopeKey, counts });
        }
        setReviewNasAnnotated((prev) => {
          const baseAssets = opts.reset && !isSpecificStar ? [] : prev.assets;
          const byId = new Map<string, CullAsset>();
          for (const a of baseAssets) byId.set(a.id, a);
          for (const a of page.assets) byId.set(a.id, a);
          return {
            scopeKey: targetScopeKey,
            assets: [...byId.values()],
            nextOffset: isSpecificStar ? prev.nextOffset : page.nextOffset,
            hasMore: isSpecificStar ? prev.hasMore : page.hasMore,
            loading: false,
            loadingMore: false,
            scanned: byId.size,
            total:
              counts?.totalRated ??
              (isSpecificStar ? prev.total : page.totalCount ?? prev.total),
            starCounts: counts ?? prev.starCounts,
            mode: 'server_filter',
            cancelled: false,
            error: null,
          };
        });
      } catch (err) {
        if (loadEpoch !== reviewLoadEpochRef.current) return;
        setReviewNasAnnotated((prev) => ({
          ...prev,
          scopeKey: targetScopeKey,
          loading: false,
          loadingMore: false,
          error: err instanceof Error ? err.message : String(err),
        }));
      }
    },
    [
      effectiveNasScopeBrowseMode,
      effectiveNasScopeFolderId,
      effectiveNasScopeFolderPath,
      effectiveNasScopeSpace,
      enableStemGrouping,
      executeNasPageFetchWithRecovery,
      fotoSid,
      isNasMode,
      nasCfg,
      reviewBaseScopeKey,
      reviewNasAnnotated.nextOffset,
      sortOrder,
    ],
  );

  const startNasAlbumAnnotatedScan = useCallback(async () => {
    if (!isNasMode || !nasCfg.host.trim() || !fotoSid) return;
    if (effectiveNasScopeBrowseMode !== 'album' || !effectiveNasScopeAlbum) return;
    reviewScanCancelRef.current.cancelled = true;
    const cancelToken = { cancelled: false };
    reviewScanCancelRef.current = cancelToken;
    const loadEpoch = reviewLoadEpochRef.current + 1;
    reviewLoadEpochRef.current = loadEpoch;
    const targetScopeKey = reviewBaseScopeKey;

    setReviewNasAnnotated({
      scopeKey: targetScopeKey,
      assets: [],
      nextOffset: 0,
      hasMore: false,
      loading: true,
      loadingMore: false,
      scanned: 0,
      total: effectiveNasScopeAlbum.itemCount > 0 ? effectiveNasScopeAlbum.itemCount : null,
      starCounts: null,
      mode: 'album_scan',
      cancelled: false,
      error: null,
    });

    try {
      const result = await scanNasAlbumAnnotatedAssets(nasCfg, fotoSid, {
        albumId: effectiveNasScopeAlbum.id,
        albumName: effectiveNasScopeAlbum.name,
        albumPassphrase: effectiveNasScopeAlbum.passphrase,
        sortOrder,
        enableStemGrouping: true,
        limitPerPage: 500,
        signal: cancelToken,
        onProgress: ({ scanned, total }) => {
          if (loadEpoch !== reviewLoadEpochRef.current) return;
          setReviewNasAnnotated((prev) =>
            prev.scopeKey === targetScopeKey
              ? { ...prev, scanned, total: total ?? prev.total }
              : prev,
          );
        },
      });
      if (loadEpoch !== reviewLoadEpochRef.current) return;
      setReviewNasAnnotated({
        scopeKey: targetScopeKey,
        assets: result.assets,
        nextOffset: result.scannedRawCount,
        hasMore: false,
        loading: false,
        loadingMore: false,
        scanned: result.scannedRawCount,
        total: result.totalRawCount,
        starCounts: result.starCounts,
        mode: 'album_scan',
        cancelled: result.cancelled,
        error: null,
      });
      setHomeNasStarCounts({ scopeKey: targetScopeKey, counts: result.starCounts });
    } catch (err) {
      if (loadEpoch !== reviewLoadEpochRef.current) return;
      setReviewNasAnnotated((prev) => ({
        ...prev,
        scopeKey: targetScopeKey,
        loading: false,
        loadingMore: false,
        error: err instanceof Error ? err.message : String(err),
      }));
    }
  }, [
    effectiveNasScopeAlbum,
    effectiveNasScopeBrowseMode,
    fotoSid,
    isNasMode,
    nasCfg,
    reviewBaseScopeKey,
    sortOrder,
  ]);

  useEffect(() => {
    reviewScanCancelRef.current.cancelled = true;
    reviewLoadEpochRef.current += 1;
    starTabFetchedRef.current.clear();
    setReviewNasAnnotated({
      scopeKey: reviewBaseScopeKey,
      assets: [],
      nextOffset: 0,
      hasMore: false,
      loading: false,
      loadingMore: false,
      scanned: 0,
      total: null,
      starCounts: null,
      mode: 'idle',
      cancelled: false,
      error: null,
    });
    setHomeNasStarCounts((prev) => (prev?.scopeKey === reviewBaseScopeKey ? prev : null));
  }, [reviewBaseScopeKey]);

  useEffect(() => {
    if (!storageHydrated || !isNasMode || !nasCfg.host.trim() || !fotoSid) return;
    if (effectiveNasScopeBrowseMode === 'album') return;
    if (homeNasStarCounts?.scopeKey === reviewBaseScopeKey) return;
    let alive = true;
    void fetchNasRatingCountsByStar(nasCfg, fotoSid, {
      space: effectiveNasScopeSpace,
      browseMode: effectiveNasScopeBrowseMode,
      folderId: effectiveNasScopeFolderId,
      folderPath: effectiveNasScopeFolderPath || undefined,
    }).then((counts) => {
      if (!alive || !counts) return;
      setHomeNasStarCounts({ scopeKey: reviewBaseScopeKey, counts });
    });
    return () => {
      alive = false;
    };
  }, [
    effectiveNasScopeBrowseMode,
    effectiveNasScopeFolderId,
    effectiveNasScopeFolderPath,
    effectiveNasScopeSpace,
    fotoSid,
    homeNasStarCounts?.scopeKey,
    isNasMode,
    nasCfg,
    reviewBaseScopeKey,
    storageHydrated,
  ]);

  useEffect(() => {
    if (viewMode !== 'review' || reviewSourceMode !== 'annotated') return;
    if (!isNasMode || !nasCfg.host.trim() || !fotoSid) return;
    if (
      reviewNasAnnotated.scopeKey === reviewBaseScopeKey &&
      (reviewNasAnnotated.mode !== 'idle' || reviewNasAnnotated.loading)
    ) {
      return;
    }
    if (effectiveNasScopeBrowseMode === 'album') {
      void startNasAlbumAnnotatedScan();
    } else {
      void loadNasReviewAnnotatedPage({ reset: true });
    }
  }, [
    effectiveNasScopeBrowseMode,
    fotoSid,
    isNasMode,
    loadNasReviewAnnotatedPage,
    nasCfg.host,
    reviewBaseScopeKey,
    reviewNasAnnotated.loading,
    reviewNasAnnotated.mode,
    reviewNasAnnotated.scopeKey,
    reviewSourceMode,
    startNasAlbumAnnotatedScan,
    viewMode,
  ]);

  useEffect(() => {
    if (viewMode !== 'review' || reviewSourceMode !== 'annotated' || !isNasMode) return;
    if (effectiveNasScopeBrowseMode === 'album') return;
    if (reviewNasAnnotated.scopeKey !== reviewBaseScopeKey || reviewNasAnnotated.loading) return;
    const starMatch = reviewTab.match(/^star_([1-5])$/);
    if (!starMatch) return;
    const star = Number(starMatch[1]);
    const fetchKey = `${reviewBaseScopeKey}|${star}`;
    if (starTabFetchedRef.current.has(fetchKey)) return;
    const sc = reviewNasAnnotated.starCounts;
    const serverStarCount = sc
      ? star === 1
        ? sc.star1
        : star === 2
          ? sc.star2
          : star === 3
            ? sc.star3
            : star === 4
              ? sc.star4
              : sc.star5
      : 0;
    if (serverStarCount <= 0) return;
    const loadedForStar = reviewNasAnnotated.assets.filter((a) => (a.rating ?? 0) === star).length;
    if (loadedForStar >= serverStarCount) return;
    starTabFetchedRef.current.add(fetchKey);
    void loadNasReviewAnnotatedPage({ reset: false, starFilter: star });
  }, [
    effectiveNasScopeBrowseMode,
    isNasMode,
    loadNasReviewAnnotatedPage,
    reviewBaseScopeKey,
    reviewNasAnnotated.assets,
    reviewNasAnnotated.loading,
    reviewNasAnnotated.scopeKey,
    reviewNasAnnotated.starCounts,
    reviewSourceMode,
    reviewTab,
    viewMode,
  ]);

  const activeNasStarCounts = useMemo<NasStarCounts | null>(() => {
    if (!isNasMode) return null;
    if (reviewNasAnnotated.scopeKey === reviewBaseScopeKey && reviewNasAnnotated.starCounts) {
      return reviewNasAnnotated.starCounts;
    }
    if (homeNasStarCounts?.scopeKey === reviewBaseScopeKey) {
      return homeNasStarCounts.counts;
    }
    return null;
  }, [
    homeNasStarCounts,
    isNasMode,
    reviewBaseScopeKey,
    reviewNasAnnotated.scopeKey,
    reviewNasAnnotated.starCounts,
  ]);

  return {
    homeNasStarCounts,
    setHomeNasStarCounts,
    reviewNasAnnotated,
    setReviewNasAnnotated,
    activeNasStarCounts,
    cancelNasAlbumAnnotatedScan,
    loadNasReviewAnnotatedPage,
    startNasAlbumAnnotatedScan,
  };
}
