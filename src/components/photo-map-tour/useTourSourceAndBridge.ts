/**
 * 相册时空巡游（Photo Map Tour）数据源渐进加载、相机时差持久化、审片台双向桥接与 `aptool diag` 脱敏注册 Hook。
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { type Href, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';

import {
  DEBUG_PHOTO_MAP_TOUR_RESET_ACTION,
  DEBUG_PHOTO_MAP_TOUR_SNAPSHOT_KEY,
} from '@/constants/debugBridgeContract';
import { appDebugRegistry } from '@/lib/diagnostics/debugBridgeRuntime';
import {
  buildCullScopeBookmarkKey,
  buildNasPendingServerKey,
  hydratePhotoCullStorage,
  savePhotoCullPrefsV1,
  saveResumeBookmarksV1,
  upsertResumeBookmark,
} from '@/lib/photo-cull/cullPersistence';
import {
  loadGeoTourAssetsProgressive,
  type GeoProgressiveProgress,
} from '@/lib/photo-map-tour/geoDataFetcher';
import {
  DEFAULT_GEO_TOUR_PREFS,
  type PersistedGeoIndexSummary,
} from '@/lib/photo-map-tour/geoIndexPolicy';
import {
  clearAllGeoTourLocalData,
  inspectPersistedGeoIndexSummary,
  loadGeoCameraTzOffsets,
  loadGeoTourPrefs,
  saveGeoCameraTzOffsets,
  saveGeoTourPrefs,
} from '@/lib/photo-map-tour/geoIndexStore';
import type {
  CameraTimeOffsetMap,
  GeoTourPoint,
  GeoTourPrefs,
  PhotoMapDiagSnapshot,
  PhotoMapSourceKind,
  RawTourAssetInput,
} from '@/lib/photo-map-tour/types';
import {
  DEFAULT_NAS_CONFIG,
  getStoredSid,
  loadNasConfig,
  type NasServerConfig,
} from '@/lib/synology/nasKeychain';

import { DEFAULT_TOUR_NAS_SCOPE, type TourNasScopeConfig } from './tourViewHelpers';

export interface TourScanState {
  loading: boolean;
  phase: GeoProgressiveProgress['phase'];
  totalDiscovered: number;
  resolvedMetaCount: number;
  indexHitRate: number;
  lastScanMs: number;
  errorMsg: string | null;
}

export function useTourSourceAndBridge() {
  const router = useRouter();
  const searchParams = useLocalSearchParams<{ from?: string; source?: string }>();

  const [prefs, setPrefs] = useState<GeoTourPrefs>(DEFAULT_GEO_TOUR_PREFS);
  const [source, setSource] = useState<PhotoMapSourceKind>('demo');
  const [nasCfg, setNasCfg] = useState<NasServerConfig>(DEFAULT_NAS_CONFIG);
  const [fotoSid, setFotoSid] = useState<string | null>(null);
  const [nasScope, setNasScope] = useState<TourNasScopeConfig>(DEFAULT_TOUR_NAS_SCOPE);
  const [cameraOffsets, setCameraOffsets] = useState<CameraTimeOffsetMap>({});
  const [bootstrapped, setBootstrapped] = useState(false);

  const [rawAssets, setRawAssets] = useState<RawTourAssetInput[]>([]);
  const [scanState, setScanState] = useState<TourScanState>({
    loading: false,
    phase: 'completed',
    totalDiscovered: 0,
    resolvedMetaCount: 0,
    indexHitRate: 0,
    lastScanMs: 0,
    errorMsg: null,
  });
  const [indexSummary, setIndexSummary] = useState<PersistedGeoIndexSummary>(() =>
    inspectPersistedGeoIndexSummary(),
  );
  const [reloadNonce, setReloadNonce] = useState(0);

  useEffect(() => {
    let active = true;
    (async () => {
      const [savedPrefs, savedOffsets, cfg, sid] = await Promise.all([
        loadGeoTourPrefs(),
        loadGeoCameraTzOffsets(),
        loadNasConfig(),
        getStoredSid('Foto'),
      ]);
      const cullHydrated = await hydratePhotoCullStorage(AsyncStorage, cfg).catch(() => null);
      if (!active) return;

      setPrefs(savedPrefs);
      setCameraOffsets(savedOffsets);
      setNasCfg(cfg);
      setFotoSid(sid);

      let resolvedSource: PhotoMapSourceKind = savedPrefs.lastSource;
      const fromCull = searchParams.from === 'photo-cull';
      const paramSource = searchParams.source;
      if (paramSource === 'local' || paramSource === 'synology' || paramSource === 'demo') {
        resolvedSource = paramSource;
      } else if (fromCull && cullHydrated?.prefs.lastSession?.source) {
        resolvedSource = cullHydrated.prefs.lastSession.source;
      }

      const session =
        cullHydrated?.prefs.lastSession?.source === 'synology'
          ? cullHydrated.prefs.lastSession
          : cullHydrated?.prefs.lastNasSession ?? null;

      if (session) {
        const matchedPreset = session.activePresetId
          ? cullHydrated?.cameraPresets.find((p) => p.id === session.activePresetId)
          : null;
        if (matchedPreset) {
          setNasScope({
            space: matchedPreset.space,
            browseMode: 'folder',
            folderPath: matchedPreset.folderPath,
          });
        } else {
          setNasScope({
            space: session.nasSpace,
            browseMode: session.nasBrowseMode,
            folderId: session.nasFolder?.id,
            folderPath: session.nasFolder?.path,
            album: session.nasAlbum ?? null,
          });
        }
      }

      if (resolvedSource === 'synology' && (!sid || (!cfg.host && !cfg.quickConnectId))) {
        resolvedSource = 'demo';
      }
      setSource(resolvedSource);
      setBootstrapped(true);
    })();
    return () => {
      active = false;
    };
  }, [searchParams.from, searchParams.source]);

  const updatePrefs = useCallback((patch: Partial<GeoTourPrefs>) => {
    setPrefs((prev) => {
      const next = { ...prev, ...patch, updatedAt: Date.now() };
      void saveGeoTourPrefs(patch);
      return next;
    });
  }, []);

  useEffect(() => {
    if (!bootstrapped) return undefined;
    const controller = new AbortController();
    const startedAt = Date.now();
    setScanState((prev) => ({ ...prev, loading: true, phase: 'listing', errorMsg: null }));

    loadGeoTourAssetsProgressive({
      source,
      nasCfg,
      fotoSid,
      nasSpace: nasScope.space,
      nasBrowseMode: nasScope.browseMode,
      nasFolderId: nasScope.folderId,
      nasFolderPath: nasScope.folderPath,
      nasAlbumId: nasScope.album?.id,
      nasAlbumName: nasScope.album?.name,
      nasAlbumPassphrase: nasScope.album?.passphrase,
      signal: controller.signal,
      onProgress: (prog) => {
        if (controller.signal.aborted) return;
        setRawAssets(prog.assets);
        setScanState({
          loading: !prog.isComplete,
          phase: prog.phase,
          totalDiscovered: prog.totalDiscovered,
          resolvedMetaCount: prog.resolvedMetaCount,
          indexHitRate: prog.indexHitRate,
          lastScanMs: Math.max(0, Date.now() - startedAt),
          errorMsg: null,
        });
      },
    })
      .then((res) => {
        if (controller.signal.aborted) return;
        setRawAssets(res.assets);
        setScanState({
          loading: false,
          phase: 'completed',
          totalDiscovered: res.totalDiscovered,
          resolvedMetaCount: res.resolvedMetaCount,
          indexHitRate: res.indexHitRate,
          lastScanMs: res.elapsedMs,
          errorMsg: null,
        });
        setIndexSummary(inspectPersistedGeoIndexSummary());
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setScanState((prev) => ({
          ...prev,
          loading: false,
          phase: 'completed',
          errorMsg: err instanceof Error ? err.message : String(err),
        }));
      });

    return () => {
      controller.abort();
    };
  }, [bootstrapped, source, nasCfg, fotoSid, nasScope, reloadNonce]);

  const updateCameraOffset = useCallback((cameraModel: string, offsetMs: number) => {
    setCameraOffsets((prev) => {
      const next = { ...prev };
      if (offsetMs === 0) delete next[cameraModel];
      else next[cameraModel] = offsetMs;
      void saveGeoCameraTzOffsets(next);
      return next;
    });
  }, []);

  const resetAllCameraOffsets = useCallback(() => {
    setCameraOffsets({});
    void saveGeoCameraTzOffsets({});
  }, []);

  const applySourceAndScope = useCallback(
    (nextSource: PhotoMapSourceKind, nextNasScope?: TourNasScopeConfig) => {
      setSource(nextSource);
      updatePrefs({ lastSource: nextSource });
      if (nextNasScope) setNasScope(nextNasScope);
      setReloadNonce((n) => n + 1);
    },
    [updatePrefs],
  );

  const clearAllLocalGeoCache = useCallback(async () => {
    await clearAllGeoTourLocalData();
    setCameraOffsets({});
    setIndexSummary(inspectPersistedGeoIndexSummary());
    setReloadNonce((n) => n + 1);
  }, []);

  const jumpToPhotoCullWithPoint = useCallback(
    async (pt: GeoTourPoint | null) => {
      if (!pt) {
        router.push('/tools/photo-cull' as Href);
        return;
      }
      try {
        const hydrated = await hydratePhotoCullStorage(AsyncStorage, nasCfg);
        const serverKey = buildNasPendingServerKey(nasCfg);
        const scope = source === 'synology' ? 'nas_folder' : 'all';
        const scopeKey = buildCullScopeBookmarkKey({
          source,
          serverKey,
          scope,
          sortOrder: hydrated.prefs.sortOrder,
          nasSpace: nasScope.space,
          nasBrowseMode: nasScope.browseMode,
          nasFolderPath: nasScope.folderPath,
          nasFolderId: nasScope.folderId,
          nasAlbumId: nasScope.album?.id,
          nasRatingFilter: 'all',
        });
        const nextBookmarks = upsertResumeBookmark(hydrated.resumeBookmarks, {
          scopeKey,
          title: '时空巡游定位',
          source,
          anchorAssetId: pt.assetId,
          anchorCreatedAt: pt.takenAtMs,
          currentIndex: 0,
          totalAtSave: rawAssets.length,
          loadedOffset: 0,
          sessionSkippedIds: [],
          updatedAt: Date.now(),
        });
        const nextSession = {
          source,
          scope: scope as 'all' | 'nas_folder',
          monthKey: null,
          nasSpace: nasScope.space,
          nasBrowseMode: nasScope.browseMode,
          nasFolder: nasScope.folderPath
            ? { id: nasScope.folderId, path: nasScope.folderPath }
            : null,
          nasAlbum: nasScope.album ?? null,
          nasRatingFilter: 'all' as const,
          activePresetId: null,
        };
        await Promise.all([
          saveResumeBookmarksV1(AsyncStorage, nextBookmarks),
          savePhotoCullPrefsV1(AsyncStorage, {
            ...hydrated.prefs,
            lastSession: nextSession,
            ...(source === 'synology' ? { lastNasSession: nextSession } : {}),
            lastSessionUpdatedAt: Date.now(),
          }),
        ]);
      } catch {
        // 存储异常不阻断路由跳转
      }
      router.push('/tools/photo-cull' as Href);
    },
    [nasCfg, nasScope, rawAssets.length, router, source],
  );

  return {
    prefs,
    updatePrefs,
    source,
    nasCfg,
    fotoSid,
    nasScope,
    rawAssets,
    scanState,
    indexSummary,
    cameraOffsets,
    updateCameraOffset,
    resetAllCameraOffsets,
    applySourceAndScope,
    clearAllLocalGeoCache,
    refreshTour: () => setReloadNonce((n) => n + 1),
    jumpToPhotoCullWithPoint,
  };
}

export function useTourDiagBridge(
  snapshot: PhotoMapDiagSnapshot,
  onResetView: () => void,
): void {
  const snapRef = useRef<PhotoMapDiagSnapshot>(snapshot);
  snapRef.current = snapshot;
  const resetRef = useRef(onResetView);
  resetRef.current = onResetView;

  useEffect(() => {
    const disposeSnap = appDebugRegistry.registerSnapshotProvider(
      DEBUG_PHOTO_MAP_TOUR_SNAPSHOT_KEY,
      () => ({
        source: snapRef.current.source,
        browseMode: snapRef.current.browseMode,
        onlyThreeStarPlus: snapRef.current.onlyThreeStarPlus,
        interpolationEnabled: snapRef.current.interpolationEnabled,
        totalAssets: snapRef.current.totalAssets,
        resolvedExifCount: snapRef.current.resolvedExifCount,
        interpolatedCount: snapRef.current.interpolatedCount,
        missingCount: snapRef.current.missingCount,
        stayNodeCount: snapRef.current.stayNodeCount,
        trackLaneCount: snapRef.current.trackLaneCount,
        forkMergeCount: snapRef.current.forkMergeCount,
        lodRenderedCount: snapRef.current.lodRenderedCount,
        indexHitRate: snapRef.current.indexHitRate,
        lastScanMs: snapRef.current.lastScanMs,
      }),
      '相册时空巡游脱敏状态指标',
    );
    const disposeAction = appDebugRegistry.registerAction({
      name: DEBUG_PHOTO_MAP_TOUR_RESET_ACTION,
      label: '重置时空巡游镜头与模式',
      description: '切回整册全局航图视角并解除轨道独奏与纯净沙盘隐藏态',
      group: 'tool',
      run: () => {
        resetRef.current();
        return { reset: true, browseMode: 'album' };
      },
    });
    return () => {
      disposeSnap();
      disposeAction();
    };
  }, []);
}
