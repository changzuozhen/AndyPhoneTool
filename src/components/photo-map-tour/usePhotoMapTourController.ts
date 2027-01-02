/**
 * 相册时空巡游（Photo Map Tour）总状态编排 Hook：
 * - 三源渐进加载（demo / local / synology）、时空索引摘要与相机虚拟时差持久化；
 * - 五套浏览模式统一时间窗上下文 [windowStartMs, windowEndMs] + focusedAssetId + primaryLaneId；
 * - 接入 useTourMotionAndHotkeys（导演自动巡游 + 手势让权 + 左手 WASD 流体快捷键）；
 * - 注册 `aptool diag` 14 字段零坐标脱敏快照与 `photoMapTour.resetView` 动作；
 * - 与 `photo-cull` 无敏感 URL 参数双向跳回。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  StageCameraTarget, StageHoverEvent, StageMarkerEvent, StagePulseCoord, StageRegionChangeEvent,
} from 'photo-map-stage';

import { planFrameThenMoveCamera } from '@/lib/photo-map-tour/cameraChoreography';
import { computeBoundingRegion, projectCoordForMap } from '@/lib/photo-map-tour/coords';
import { stepTimeWindowWidth } from '@/lib/photo-map-tour/director';
import {
  formatRichTourMoment,
  formatStayDurationSummary,
  resolveReadableLocation,
} from '@/lib/photo-map-tour/placeTimeFormatter';
import { TRACK_LANE_PALETTE } from '@/lib/photo-map-tour/trackGraph';
import type {
  GeoTourPoint, MapViewportRegion, PhotoMapBrowseMode, StayNode, SubTrackRadarInfo, TripChapter,
} from '@/lib/photo-map-tour/types';

import { suggestSpanMetersForWindowWidth } from './tourViewHelpers';
import { useTourGraphDerived } from './useTourGraphDerived';
import { useTourMotionAndHotkeys } from './useTourMotionAndHotkeys';
import { useTourPlaceEnrichment } from './useTourPlaceEnrichment';
import { useTourDiagBridge, useTourSourceAndBridge } from './useTourSourceAndBridge';

export interface TourNarrativeMeta {
  timePrimary: string;
  timeShort: string;
  locationPrimary: string;
  locationShort: string;
  actionBadge: string;
  actionTone: 'accent' | 'warm' | 'neutral';
  staySummary: string;
  stationOrderLabel: string;
  photoOrderLabel: string;
  activePhotoIndex: number;
  totalPhotoCount: number;
}

const DEFAULT_WINDOW_SPAN_MS = 2 * 3_600_000;

export function usePhotoMapTourController(isDesktopWorkbench: boolean) {
  const {
    prefs, updatePrefs, source, nasCfg, fotoSid, nasScope, rawAssets, scanState,
    indexSummary, cameraOffsets, updateCameraOffset, resetAllCameraOffsets,
    applySourceAndScope, clearAllLocalGeoCache, refreshTour, jumpToPhotoCullWithPoint,
  } = useTourSourceAndBridge();

  const [cursorMs, setCursorMs] = useState(0);
  const [windowSpanMs, setWindowSpanMs] = useState<number>(DEFAULT_WINDOW_SPAN_MS);
  const [focusedAssetId, setFocusedAssetId] = useState<string | null>(null);
  const [hoveredAssetId, setHoveredAssetId] = useState<string | null>(null);
  const [pulseCoord, setPulseCoord] = useState<StagePulseCoord | null>(null);
  const [primaryLaneOverride, setPrimaryLaneOverride] = useState<string>('');
  const [soloLaneId, setSoloLaneId] = useState<string | null>(null);
  const [viewportRegion, setViewportRegion] = useState<MapViewportRegion>({
    centerLat: 31.2, centerLon: 120.6, spanMeters: 600_000,
  });
  const viewportRegionRef = useRef(viewportRegion);
  viewportRegionRef.current = viewportRegion;
  const lastFocusedCoordRef = useRef<{ lat: number; lon: number } | null>(null);
  const syncCruiseRef = useRef<(assetId: string, stayNodeId?: string, timeMs?: number) => void>(() => {});
  const [cameraCommand, setCameraCommand] = useState<StageCameraTarget | null>(null);
  const cameraSeqRef = useRef(1);

  const [zenMode, setZenMode] = useState(false);
  const [leftDrawerOpen, setLeftDrawerOpen] = useState(true);
  const [rightDockOpen, setRightDockOpen] = useState(true);
  const [bottomFilmstripExpanded, setBottomFilmstripExpanded] = useState(false);
  const [scopeSheetOpen, setScopeSheetOpen] = useState(false);
  const [tzModalOpen, setTzModalOpen] = useState(false);
  const [keymapOpen, setKeymapOpen] = useState(false);
  const [spotPreviewMode, setSpotPreviewMode] = useState<'closed' | 'spot_card' | 'missing_drawer' | 'lightbox'>('closed');

  const pushCamera = useCallback(
    (target: Omit<StageCameraTarget, 'seq'>) => {
      cameraSeqRef.current += 1;
      setCameraCommand({
        ...target,
        pitchDeg: target.pitchDeg ?? (prefs.is3DEnabled ? 42 : 0),
        seq: cameraSeqRef.current,
      });
    },
    [prefs.is3DEnabled],
  );

  const enrichedAssets = useTourPlaceEnrichment(rawAssets, focusedAssetId);

  const {
    fullGraph, chaptersInfo, activeGraph, cameraShiftHints, primaryLaneId,
    boundingRegion, windowStartMs, windowEndMs, lodMarkers, laneColorMap,
    stageMarkers, stagePolylines, activeRadars, waveformBuckets, cruiseSchedule,
  } = useTourGraphDerived({
    rawAssets: enrichedAssets, cameraOffsets, prefs, cursorMs, windowSpanMs, focusedAssetId,
    hoveredAssetId, primaryLaneOverride, soloLaneId, viewportRegion, isDesktopWorkbench,
    isScanning: scanState.loading,
  });

  // 数据源或图首次就绪时初始化焦点、时间游标与全局包围镜头
  const lastGraphScopeSigRef = useRef<string>('');
  useEffect(() => {
    if (activeGraph.points.length === 0) return;
    const sig = `${source}::${nasScope.space}::${nasScope.browseMode}::${nasScope.album?.id ?? ''}::${nasScope.folderPath ?? ''}`;
    const isNewScope = lastGraphScopeSigRef.current !== sig;
    if (isNewScope) {
      lastGraphScopeSigRef.current = sig;
      const initialPt = activeGraph.points[0];
      setFocusedAssetId(initialPt.assetId);
      setCursorMs(initialPt.effectiveTimeMs);
      if (initialPt.wgs84) {
        const proj = projectCoordForMap(initialPt.wgs84, 'gcj02_auto');
        lastFocusedCoordRef.current = { lat: proj.lat, lon: proj.lon };
      } else {
        lastFocusedCoordRef.current = null;
      }
      setViewportRegion(boundingRegion);
      pushCamera({
        lat: boundingRegion.centerLat,
        lon: boundingRegion.centerLon,
        spanMeters: boundingRegion.spanMeters,
        durationMs: 420,
      });
    } else if (
      !focusedAssetId ||
      !activeGraph.points.some((p) => p.assetId === focusedAssetId)
    ) {
      const fallbackPt = activeGraph.points[0];
      setFocusedAssetId(fallbackPt.assetId);
      setCursorMs(fallbackPt.effectiveTimeMs);
      if (fallbackPt.wgs84) {
        const proj = projectCoordForMap(fallbackPt.wgs84, 'gcj02_auto');
        lastFocusedCoordRef.current = { lat: proj.lat, lon: proj.lon };
      } else {
        lastFocusedCoordRef.current = null;
      }
    }
  }, [activeGraph.points, boundingRegion, focusedAssetId, nasScope, pushCamera, source]);

  // ── 核心交互回调（切换模式、步进焦点、缩放时间窗、并发互换机位、跳回审片台） ──
  const focusPointOnMap = useCallback(
    (pt: GeoTourPoint, customSpanMeters?: number) => {
      setFocusedAssetId(pt.assetId);
      setCursorMs(pt.effectiveTimeMs);
      syncCruiseRef.current(pt.assetId, pt.stayNodeId, pt.effectiveTimeMs);
      if (pt.wgs84) {
        const proj = projectCoordForMap(pt.wgs84, 'gcj02_auto');
        const curRegion = viewportRegionRef.current;
        const targetSpan =
          customSpanMeters ??
          (prefs.browseMode === 'single' ? 1_400 : Math.min(curRegion.spanMeters, 12_000));
        const plan = planFrameThenMoveCamera({
          currentCenter: { lat: curRegion.centerLat, lon: curRegion.centerLon },
          currentSpanMeters: curRegion.spanMeters,
          fromCoord: lastFocusedCoordRef.current,
          toCoord: proj,
          targetSpanMeters: targetSpan,
          targetPitchDeg: prefs.is3DEnabled ? 42 : 0,
        });
        lastFocusedCoordRef.current = { lat: proj.lat, lon: proj.lon };
        pushCamera({
          lat: plan.moveStage.lat,
          lon: plan.moveStage.lon,
          spanMeters: plan.moveStage.spanMeters,
          pitchDeg: plan.moveStage.pitchDeg,
          headingDeg: plan.moveStage.headingDeg,
          durationMs: plan.moveStage.durationMs,
          viaFraming: plan.framingStage ?? undefined,
        });
      } else {
        lastFocusedCoordRef.current = null;
      }
    },
    [prefs.browseMode, prefs.is3DEnabled, pushCamera],
  );

  const switchBrowseMode = useCallback(
    (nextMode: PhotoMapBrowseMode) => {
      updatePrefs({ browseMode: nextMode });
      if (nextMode === 'album' || nextMode === 'tracks') {
        pushCamera({
          lat: boundingRegion.centerLat,
          lon: boundingRegion.centerLon,
          spanMeters: boundingRegion.spanMeters,
          durationMs: 480,
        });
      } else if (nextMode === 'single') {
        const pt =
          activeGraph.points.find((p) => p.assetId === focusedAssetId) ?? activeGraph.points[0];
        if (pt?.wgs84) {
          const proj = projectCoordForMap(pt.wgs84, 'gcj02_auto');
          pushCamera({ lat: proj.lat, lon: proj.lon, spanMeters: 1_400, durationMs: 420 });
        }
      }
    },
    [activeGraph.points, boundingRegion, focusedAssetId, pushCamera, updatePrefs],
  );

  const scrubToTimeMs = useCallback(
    (nextMs: number, syncCamera = false) => {
      if (activeGraph.points.length === 0) return;
      const clamped = Math.min(activeGraph.tMaxMs, Math.max(activeGraph.tMinMs, Math.round(nextMs)));
      setCursorMs(clamped);
      let nearest = activeGraph.points[0];
      let minDiff = Math.abs(nearest.effectiveTimeMs - clamped);
      for (const pt of activeGraph.points) {
        const diff = Math.abs(pt.effectiveTimeMs - clamped);
        if (diff < minDiff) {
          minDiff = diff;
          nearest = pt;
        }
      }
      setFocusedAssetId(nearest.assetId);
      syncCruiseRef.current(nearest.assetId, nearest.stayNodeId, nearest.effectiveTimeMs);
      if (syncCamera && nearest.wgs84) {
        const proj = projectCoordForMap(nearest.wgs84, 'gcj02_auto');
        pushCamera({
          lat: proj.lat,
          lon: proj.lon,
          spanMeters: viewportRegion.spanMeters,
          durationMs: 140,
        });
      }
    },
    [activeGraph, pushCamera, viewportRegion.spanMeters],
  );

  const stepSinglePoint = useCallback(
    (delta: -1 | 1) => {
      if (activeGraph.points.length === 0) return;
      const curIdx = activeGraph.points.findIndex((p) => p.assetId === focusedAssetId);
      const nextIdx = Math.min(
        activeGraph.points.length - 1,
        Math.max(0, (curIdx === -1 ? 0 : curIdx) + delta),
      );
      focusPointOnMap(activeGraph.points[nextIdx]);
    },
    [activeGraph.points, focusPointOnMap, focusedAssetId],
  );

  const stepStayOrChapter = useCallback(
    (delta: -1 | 1) => {
      if (activeGraph.stayNodes.length === 0) return;
      const sortedStays = [...activeGraph.stayNodes].sort((a, b) => a.startMs - b.startMs);
      const curPt = activeGraph.points.find((p) => p.assetId === focusedAssetId);
      const curStayIdx = sortedStays.findIndex((s) => s.id === curPt?.stayNodeId);
      const nextStay =
        sortedStays[
          Math.min(sortedStays.length - 1, Math.max(0, (curStayIdx === -1 ? 0 : curStayIdx) + delta))
        ];
      const coverPt = activeGraph.points.find((p) => p.assetId === nextStay.coverAssetId);
      if (coverPt) {
        focusPointOnMap(coverPt, Math.max(1_800, nextStay.radiusMeters * 8));
      }
    },
    [activeGraph.points, activeGraph.stayNodes, focusPointOnMap, focusedAssetId],
  );

  const handleStepWindowWidth = useCallback(
    (direction: 'narrow' | 'widen') => {
      const totalSpan = Math.max(60_000, activeGraph.tMaxMs - activeGraph.tMinMs);
      if (prefs.browseMode === 'single') {
        if (direction === 'widen') {
          setWindowSpanMs(30 * 60_000);
          updatePrefs({ browseMode: 'window' });
          const curPt = activeGraph.points.find((p) => p.assetId === focusedAssetId);
          if (curPt?.wgs84) {
            const proj = projectCoordForMap(curPt.wgs84, 'gcj02_auto');
            pushCamera({ lat: proj.lat, lon: proj.lon, spanMeters: 2_600, durationMs: 320 });
          }
        }
        return;
      }
      if (direction === 'narrow' && prefs.browseMode === 'window' && windowSpanMs <= 31 * 60_000) {
        switchBrowseMode('single');
        return;
      }
      const baseCurrent =
        prefs.browseMode === 'album' || prefs.browseMode === 'tracks' ? totalSpan : windowSpanMs;
      const nextSpan = stepTimeWindowWidth(baseCurrent, direction, totalSpan);
      setWindowSpanMs(nextSpan);
      if (nextSpan >= totalSpan * 0.98) {
        switchBrowseMode('album');
      } else {
        if (prefs.browseMode !== 'window') updatePrefs({ browseMode: 'window' });
        const curPt = activeGraph.points.find((p) => p.assetId === focusedAssetId);
        const targetSpanM = suggestSpanMetersForWindowWidth(nextSpan, totalSpan, boundingRegion.spanMeters);
        if (curPt?.wgs84) {
          const proj = projectCoordForMap(curPt.wgs84, 'gcj02_auto');
          pushCamera({ lat: proj.lat, lon: proj.lon, spanMeters: targetSpanM, durationMs: 320 });
        }
      }
    },
    [
      activeGraph.points,
      activeGraph.tMaxMs,
      activeGraph.tMinMs,
      boundingRegion.spanMeters,
      focusedAssetId,
      prefs.browseMode,
      pushCamera,
      switchBrowseMode,
      updatePrefs,
      windowSpanMs,
    ],
  );

  const swapSubTrackLane = useCallback(
    (targetLaneId?: string) => {
      const chosen =
        (targetLaneId && activeRadars.find((r) => r.laneId === targetLaneId)) ?? activeRadars[0];
      if (!chosen) return;
      setPrimaryLaneOverride(chosen.laneId);
      setSoloLaneId(null);
      const branchPt =
        activeGraph.points.find((p) => p.assetId === chosen.latestAssetId) ??
        activeGraph.points.find((p) => p.laneId === chosen.laneId);
      if (branchPt) {
        focusPointOnMap(branchPt, 3_600);
      }
    },
    [activeGraph.points, activeRadars, focusPointOnMap],
  );

  const replayFromFork = useCallback(
    (radar?: SubTrackRadarInfo) => {
      const chosen = radar ?? activeRadars[0];
      if (!chosen) return;
      setPrimaryLaneOverride(chosen.laneId);
      scrubToTimeMs(chosen.forkedAtMs, true);
    },
    [activeRadars, scrubToTimeMs],
  );

  const recenterFocus = useCallback(() => {
    const pt =
      activeGraph.points.find((p) => p.assetId === focusedAssetId) ?? activeGraph.points[0];
    if (pt && prefs.browseMode !== 'album' && prefs.browseMode !== 'tracks') {
      focusPointOnMap(pt);
    } else {
      pushCamera({
        lat: boundingRegion.centerLat,
        lon: boundingRegion.centerLon,
        spanMeters: boundingRegion.spanMeters,
        durationMs: 420,
      });
    }
  }, [activeGraph.points, boundingRegion, focusPointOnMap, focusedAssetId, prefs.browseMode, pushCamera]);

  const anyModalOpen =
    scopeSheetOpen || tzModalOpen || keymapOpen || spotPreviewMode !== 'closed';

  const motion = useTourMotionAndHotkeys({
    browseMode: prefs.browseMode,
    anyModalOpen,
    tMinMs: activeGraph.tMinMs,
    tMaxMs: activeGraph.tMaxMs,
    cursorMs,
    windowSpanMs,
    viewportRegion,
    is3DEnabled: prefs.is3DEnabled,
    cruiseSchedule,
    activeRadars,
    onSwitchBrowseMode: switchBrowseMode,
    onScrubToTimeMs: scrubToTimeMs,
    onStepSinglePoint: stepSinglePoint,
    onStepStayOrChapter: stepStayOrChapter,
    onStepWindowWidth: handleStepWindowWidth,
    onSwapSubTrackLane: swapSubTrackLane,
    onReplayFromFork: replayFromFork,
    onRecenterFocus: recenterFocus,
    onToggle3D: () => updatePrefs({ is3DEnabled: !prefs.is3DEnabled }),
    onToggleThreeStarFilter: () => updatePrefs({ onlyThreeStarPlus: !prefs.onlyThreeStarPlus }),
    onToggleRightDock: () => setRightDockOpen((v) => !v),
    onToggleLeftDrawer: () => setLeftDrawerOpen((v) => !v),
    onToggleZenMode: () => setZenMode((v) => !v),
    onToggleLightbox: () =>
      setSpotPreviewMode((m) => (m === 'lightbox' ? 'closed' : 'lightbox')),
    onToggleKeymapSheet: () => setKeymapOpen((v) => !v),
    onApplyCruiseSample: ({ cursorMs: nextMs, focusAssetId, camera }) => {
      setCursorMs(nextMs);
      if (focusAssetId) setFocusedAssetId(focusAssetId);
      if (camera) pushCamera(camera);
    },
  });
  syncCruiseRef.current = motion.syncCruiseToAsset;

  const seekSinglePhotoByRatio = useCallback(
    (ratio: number, isDragging: boolean) => {
      if (activeGraph.points.length === 0) return;
      const clamped = Math.min(1, Math.max(0, Number.isFinite(ratio) ? ratio : 0));
      const idx = Math.min(
        activeGraph.points.length - 1,
        Math.max(0, Math.round(clamped * (activeGraph.points.length - 1))),
      );
      const pt = activeGraph.points[idx];
      if (!isDragging) {
        focusPointOnMap(pt);
        return;
      }
      setFocusedAssetId(pt.assetId);
      setCursorMs(pt.effectiveTimeMs);
      syncCruiseRef.current(pt.assetId, pt.stayNodeId, pt.effectiveTimeMs);
      if (pt.wgs84) {
        const proj = projectCoordForMap(pt.wgs84, 'gcj02_auto');
        lastFocusedCoordRef.current = { lat: proj.lat, lon: proj.lon };
        pushCamera({ lat: proj.lat, lon: proj.lon, spanMeters: 1_400, durationMs: 120 });
      }
    },
    [activeGraph.points, focusPointOnMap, pushCamera],
  );

  const jumpToPhotoCull = useCallback(
    async (targetAssetId?: string) => {
      const pt =
        activeGraph.points.find((p) => p.assetId === (targetAssetId ?? focusedAssetId)) ??
        activeGraph.missingPoints.find((p) => p.assetId === targetAssetId) ??
        activeGraph.points[0] ??
        null;
      setSpotPreviewMode('closed');
      await jumpToPhotoCullWithPoint(pt);
    },
    [activeGraph.missingPoints, activeGraph.points, focusedAssetId, jumpToPhotoCullWithPoint],
  );

  useTourDiagBridge(
    {
      source,
      browseMode: prefs.browseMode,
      onlyThreeStarPlus: prefs.onlyThreeStarPlus,
      interpolationEnabled: prefs.enableInterpolation,
      totalAssets: activeGraph.stats.totalInputCount,
      resolvedExifCount: activeGraph.stats.exifCount,
      interpolatedCount: activeGraph.stats.interpolatedCount,
      missingCount: activeGraph.stats.missingCount,
      stayNodeCount: activeGraph.stayNodes.length,
      trackLaneCount: activeGraph.lanes.length,
      forkMergeCount: activeGraph.forkMergeEvents.length,
      lodRenderedCount: stageMarkers.length,
      indexHitRate: scanState.indexHitRate,
      lastScanMs: scanState.lastScanMs,
    },
    () => {
      setZenMode(false);
      setSoloLaneId(null);
      setPrimaryLaneOverride('');
      switchBrowseMode('album');
    },
  );

  const focusedPoint = useMemo(
    () =>
      activeGraph.points.find((p) => p.assetId === focusedAssetId) ??
      activeGraph.points[0] ??
      null,
    [activeGraph.points, focusedAssetId],
  );

  const previewPoint = useMemo(
    () =>
      (hoveredAssetId
        ? activeGraph.points.find((p) => p.assetId === hoveredAssetId)
        : null) ?? focusedPoint,
    [activeGraph.points, focusedPoint, hoveredAssetId],
  );

  const sortedStayNodes = useMemo(
    () => [...activeGraph.stayNodes].sort((a, b) => a.startMs - b.startMs),
    [activeGraph.stayNodes],
  );

  const narrativeMeta = useMemo<TourNarrativeMeta>(() => {
    const activePoint = focusedPoint;
    const stay = activePoint?.stayNodeId
      ? sortedStayNodes.find((s) => s.id === activePoint.stayNodeId) ?? null
      : null;
    const moment = formatRichTourMoment(activePoint?.effectiveTimeMs ?? cursorMs);
    const loc = resolveReadableLocation({ point: activePoint, stay });
    const totalPhotoCount = activeGraph.points.length;
    const activePhotoIndex = activePoint
      ? Math.max(0, activeGraph.points.findIndex((p) => p.assetId === activePoint.assetId))
      : 0;
    const stayIdx = stay ? sortedStayNodes.findIndex((s) => s.id === stay.id) : -1;
    const stationOrderLabel =
      sortedStayNodes.length > 0 && stayIdx >= 0
        ? `第 ${stayIdx + 1}/${sortedStayNodes.length} 站`
        : sortedStayNodes.length > 0
          ? `共 ${sortedStayNodes.length} 站`
          : '';
    const photoOrderLabel = totalPhotoCount > 0 ? `${activePhotoIndex + 1}/${totalPhotoCount} 张` : '0 张';

    let actionBadge = 'EXIF 原点';
    let actionTone: TourNarrativeMeta['actionTone'] = 'accent';
    if (prefs.browseMode === 'cruise' && motion.currentCruiseStep) {
      switch (motion.currentCruiseStep.kind) {
        case 'stay_dwell':
          actionBadge = '驻留';
          actionTone = 'accent';
          break;
        case 'ground_move':
          actionBadge = '漫游前往';
          actionTone = 'accent';
          break;
        case 'night_skip':
          actionBadge = '夜间快进';
          actionTone = 'neutral';
          break;
        case 'flight_hop':
          actionBadge = '跨城飞跃';
          actionTone = 'warm';
          break;
      }
    } else if (activePoint && activePoint.coordSource !== 'exif') {
      actionBadge = '⏱ 轨迹推算';
      actionTone = 'warm';
    } else if (stay) {
      actionBadge = formatStayDurationSummary(stay.startMs, stay.endMs, stay.pointIds.length);
      actionTone = 'neutral';
    }

    return {
      timePrimary: moment.fullNarrative,
      timeShort: moment.cardStamp,
      locationPrimary: loc.fullPlace,
      locationShort: loc.shortPlace,
      actionBadge,
      actionTone,
      staySummary: stay
        ? formatStayDurationSummary(stay.startMs, stay.endMs, stay.pointIds.length)
        : '',
      stationOrderLabel,
      photoOrderLabel,
      activePhotoIndex,
      totalPhotoCount,
    };
  }, [
    activeGraph.points,
    cursorMs,
    focusedPoint,
    motion.currentCruiseStep,
    prefs.browseMode,
    sortedStayNodes,
  ]);

  const handleRegionChange = useCallback((ev: { nativeEvent: StageRegionChangeEvent }) => {
    const r = ev.nativeEvent;
    setViewportRegion((prev) => {
      const spanDiffRatio =
        Math.abs(r.spanMeters - prev.spanMeters) / Math.max(1, prev.spanMeters);
      if (
        Math.abs(r.centerLat - prev.centerLat) < 1e-4 &&
        Math.abs(r.centerLon - prev.centerLon) < 1e-4 &&
        spanDiffRatio < 0.04
      ) {
        return prev;
      }
      return {
        centerLat: r.centerLat,
        centerLon: r.centerLon,
        spanMeters: r.spanMeters,
        latDelta: r.latDelta,
        lonDelta: r.lonDelta,
      };
    });
  }, []);

  const handleMarkerPress = useCallback(
    (ev: { nativeEvent: StageMarkerEvent }) => {
      const m = ev.nativeEvent;
      const pt = activeGraph.points.find((p) => p.assetId === m.assetId);
      const foundLod = lodMarkers.find((item) => item.id === m.id);
      if (foundLod?.tier === 'far_cluster' && pt?.wgs84) {
        const proj = projectCoordForMap(pt.wgs84, 'gcj02_auto');
        lastFocusedCoordRef.current = { lat: proj.lat, lon: proj.lon };
        setFocusedAssetId(pt.assetId);
        setCursorMs(pt.effectiveTimeMs);
        pushCamera({ lat: proj.lat, lon: proj.lon, spanMeters: 16_000, durationMs: 420 });
        return;
      }
      if (pt) {
        setFocusedAssetId(pt.assetId);
        setCursorMs(pt.effectiveTimeMs);
        if (pt.wgs84) {
          const proj = projectCoordForMap(pt.wgs84, 'gcj02_auto');
          lastFocusedCoordRef.current = { lat: proj.lat, lon: proj.lon };
        } else {
          lastFocusedCoordRef.current = null;
        }
        if (!isDesktopWorkbench || !rightDockOpen) {
          setSpotPreviewMode('spot_card');
        }
      }
    },
    [activeGraph.points, isDesktopWorkbench, lodMarkers, pushCamera, rightDockOpen],
  );

  const handleMarkerHoverChange = useCallback((ev: { nativeEvent: StageHoverEvent }) => {
    setHoveredAssetId(ev.nativeEvent.assetId ?? null);
  }, []);

  const selectChapter = useCallback(
    (chapter: TripChapter) => {
      setCursorMs(chapter.startMs);
      setWindowSpanMs(Math.max(30 * 60_000, chapter.endMs - chapter.startMs));
      updatePrefs({ browseMode: 'window' });
      const chapterPts = activeGraph.points.filter(
        (p) => p.effectiveTimeMs >= chapter.startMs && p.effectiveTimeMs <= chapter.endMs && p.wgs84,
      );
      if (chapterPts.length > 0) {
        const focusPt = chapterPts.find((p) => p.assetId === chapter.coverAssetId) ?? chapterPts[0];
        setFocusedAssetId(focusPt.assetId);
        const focusProj = projectCoordForMap(focusPt.wgs84!, 'gcj02_auto');
        lastFocusedCoordRef.current = { lat: focusProj.lat, lon: focusProj.lon };
        const box = computeBoundingRegion(
          chapterPts.map((p) => projectCoordForMap(p.wgs84!, 'gcj02_auto')),
        );
        pushCamera({
          lat: box.centerLat,
          lon: box.centerLon,
          spanMeters: box.spanMeters,
          durationMs: 460,
        });
      }
    },
    [activeGraph.points, pushCamera, updatePrefs],
  );

  const hoverStayPointForPulse = useCallback(
    (pt: GeoTourPoint | null) => {
      if (!pt?.wgs84) {
        setPulseCoord(null);
        return;
      }
      const proj = projectCoordForMap(pt.wgs84, 'gcj02_auto');
      setPulseCoord({
        lat: proj.lat,
        lon: proj.lon,
        colorHex: (pt.laneId ? laneColorMap.get(pt.laneId) : undefined) ?? TRACK_LANE_PALETTE[0],
      });
    },
    [laneColorMap],
  );

  return {
    prefs, updatePrefs, source, nasCfg, fotoSid, nasScope, applySourceAndScope,
    scanState, indexSummary, refreshTour, clearAllLocalGeoCache,
    fullGraph, activeGraph, chapters: chaptersInfo.chapters, homeBaseCity: chaptersInfo.homeBaseCity,
    cameraOffsets, cameraShiftHints, updateCameraOffset, resetAllCameraOffsets,
    cursorMs, windowStartMs, windowEndMs, windowSpanMs,
    setWindowSpanMs: (span: number) => {
      setWindowSpanMs(span);
      if (!Number.isFinite(span)) switchBrowseMode('album');
      else if (prefs.browseMode !== 'window') updatePrefs({ browseMode: 'window' });
    },
    focusedPoint, previewPoint, focusedAssetId, narrativeMeta, focusPointOnMap,
    pulseCoord, hoverStayPointForPulse, primaryLaneId, soloLaneId, setSoloLaneId,
    stageMarkers, stagePolylines, activeRadars, waveformBuckets, cameraCommand,
    switchBrowseMode, scrubToTimeMs, seekSinglePhotoByRatio, stepSinglePoint, stepStayOrChapter,
    handleStepWindowWidth, swapSubTrackLane, replayFromFork, recenterFocus,
    selectChapter, jumpToPhotoCull, handleRegionChange, handleMarkerPress, handleMarkerHoverChange,
    motion, zenMode, setZenMode, leftDrawerOpen, setLeftDrawerOpen,
    rightDockOpen, setRightDockOpen, bottomFilmstripExpanded, setBottomFilmstripExpanded,
    scopeSheetOpen, setScopeSheetOpen, tzModalOpen, setTzModalOpen,
    keymapOpen, setKeymapOpen, spotPreviewMode, setSpotPreviewMode, anyModalOpen,
  };
}

export type PhotoMapTourController = ReturnType<typeof usePhotoMapTourController>;
export type { StayNode };
