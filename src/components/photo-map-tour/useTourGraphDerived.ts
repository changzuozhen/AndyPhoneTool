/**
 * 相册时空巡游（Photo Map Tour）时空图派生计算 Hook：
 * - 多轨分合图、大本营与远行篇章、相机整小时错位试算、五模式活跃时间窗、三级视口 LOD 浮标、纠偏折线与波形桶。
 */
import { useMemo } from 'react';
import type { StageMarkerItem, StageTrackPolyline } from 'photo-map-stage';

import {
  buildTripChapters,
  filterGraphForTripChaptersOnly,
} from '@/lib/photo-map-tour/chapters';
import {
  computeBoundingRegion,
  projectCoordForMap,
} from '@/lib/photo-map-tour/coords';
import {
  buildCruiseDirectorSchedule,
  buildProjectedTrackPolylines,
  buildViewportLodMarkers,
  computeActiveSubTrackRadars,
  computeWaveformDensityBuckets,
} from '@/lib/photo-map-tour/director';
import { detectCameraHourShiftHint } from '@/lib/photo-map-tour/interpolation';
import { buildPhotoMapTrackGraph, TRACK_LANE_PALETTE } from '@/lib/photo-map-tour/trackGraph';
import type {
  CameraTimeOffsetMap,
  GeoTourPoint,
  GeoTourPrefs,
  MapViewportRegion,
  RawTourAssetInput,
} from '@/lib/photo-map-tour/types';

export interface UseTourGraphDerivedParams {
  rawAssets: readonly RawTourAssetInput[];
  cameraOffsets: CameraTimeOffsetMap;
  prefs: GeoTourPrefs;
  cursorMs: number;
  windowSpanMs: number;
  focusedAssetId: string | null;
  hoveredAssetId: string | null;
  primaryLaneOverride: string;
  soloLaneId: string | null;
  viewportRegion: MapViewportRegion;
  isDesktopWorkbench: boolean;
  isScanning?: boolean;
}

const CRUISE_WINDOW_BUCKET_MS = 5 * 60_000;
const HINT_SAMPLE_BUDGET = 600;

function sampleAssetsForShiftHints(rawAssets: readonly RawTourAssetInput[]): readonly RawTourAssetInput[] {
  if (rawAssets.length <= HINT_SAMPLE_BUDGET) return rawAssets;
  const step = rawAssets.length / HINT_SAMPLE_BUDGET;
  const sampled: RawTourAssetInput[] = [];
  for (let i = 0; i < HINT_SAMPLE_BUDGET; i += 1) {
    sampled.push(rawAssets[Math.min(rawAssets.length - 1, Math.floor(i * step))]);
  }
  return sampled;
}

export function useTourGraphDerived(params: UseTourGraphDerivedParams) {
  const {
    rawAssets,
    cameraOffsets,
    prefs,
    cursorMs,
    windowSpanMs,
    focusedAssetId,
    hoveredAssetId,
    primaryLaneOverride,
    soloLaneId,
    viewportRegion,
    isDesktopWorkbench,
    isScanning = false,
  } = params;

  const fullGraph = useMemo(
    () =>
      buildPhotoMapTrackGraph(rawAssets, {
        cameraOffsets,
        onlyThreeStarPlus: prefs.onlyThreeStarPlus,
        strategy: {
          enableInterpolation: prefs.enableInterpolation,
          interpolateAllMissing: prefs.interpolateAllMissing,
        },
      }),
    [
      rawAssets,
      cameraOffsets,
      prefs.onlyThreeStarPlus,
      prefs.enableInterpolation,
      prefs.interpolateAllMissing,
    ],
  );

  const chaptersInfo = useMemo(() => buildTripChapters(fullGraph), [fullGraph]);

  const activeGraph = useMemo(() => {
    if (!prefs.onlyTripChapters) return fullGraph;
    const awayFiltered = filterGraphForTripChaptersOnly(fullGraph, chaptersInfo.chapters);
    return awayFiltered.points.length > 0 ? awayFiltered : fullGraph;
  }, [fullGraph, chaptersInfo.chapters, prefs.onlyTripChapters]);

  const cameraShiftHints = useMemo(() => {
    if (isScanning || rawAssets.length === 0) return [];
    return detectCameraHourShiftHint(sampleAssetsForShiftHints(rawAssets));
  }, [isScanning, rawAssets]);

  const primaryLaneId = useMemo(() => {
    if (
      primaryLaneOverride &&
      activeGraph.lanes.some((l) => l.id === primaryLaneOverride)
    ) {
      return primaryLaneOverride;
    }
    return activeGraph.primaryLaneId;
  }, [activeGraph.lanes, activeGraph.primaryLaneId, primaryLaneOverride]);

  const boundingRegion = useMemo(
    () =>
      computeBoundingRegion(
        activeGraph.points
          .filter(
            (p): p is GeoTourPoint & { wgs84: NonNullable<GeoTourPoint['wgs84']> } =>
              Boolean(p.wgs84),
          )
          .map((p) => projectCoordForMap(p.wgs84, 'gcj02_auto')),
      ),
    [activeGraph.points],
  );

  const [windowStartMs, windowEndMs] = useMemo((): [number, number] => {
    const { tMinMs, tMaxMs } = activeGraph;
    if (activeGraph.points.length === 0) return [0, 0];
    if (prefs.browseMode === 'album' || prefs.browseMode === 'tracks') {
      return [tMinMs, tMaxMs];
    }
    if (prefs.browseMode === 'single') {
      const pt =
        activeGraph.points.find((p) => p.assetId === focusedAssetId) ?? activeGraph.points[0];
      const stay = activeGraph.stayNodes.find((s) => s.id === pt.stayNodeId);
      return stay
        ? [stay.startMs - 60_000, stay.endMs + 60_000]
        : [pt.effectiveTimeMs - 300_000, pt.effectiveTimeMs + 300_000];
    }
    if (prefs.browseMode === 'cruise') {
      const quantizedEnd = Math.min(
        tMaxMs,
        Math.ceil((cursorMs + 15 * 60_000) / CRUISE_WINDOW_BUCKET_MS) * CRUISE_WINDOW_BUCKET_MS,
      );
      return [tMinMs, Math.max(tMinMs, quantizedEnd)];
    }
    if (!Number.isFinite(windowSpanMs)) {
      return [tMinMs, tMaxMs];
    }
    const half = windowSpanMs / 2;
    return [Math.max(tMinMs, cursorMs - half), Math.min(tMaxMs, cursorMs + half)];
  }, [activeGraph, cursorMs, focusedAssetId, prefs.browseMode, windowSpanMs]);

  const lodMarkers = useMemo(
    () =>
      buildViewportLodMarkers(activeGraph, viewportRegion, {
        windowStartMs,
        windowEndMs,
        showInterpolated: prefs.showInterpolatedMarkers,
        focusedAssetId,
        hoveredAssetId,
        browseMode: prefs.browseMode,
        highlightedLaneId: soloLaneId ?? primaryLaneId,
      }),
    [
      activeGraph,
      focusedAssetId,
      hoveredAssetId,
      prefs.browseMode,
      prefs.showInterpolatedMarkers,
      primaryLaneId,
      soloLaneId,
      viewportRegion,
      windowEndMs,
      windowStartMs,
    ],
  );

  const laneColorMap = useMemo(
    () => new Map(activeGraph.lanes.map((l) => [l.id, l.colorToken])),
    [activeGraph.lanes],
  );

  const stageMarkers = useMemo<StageMarkerItem[]>(
    () =>
      lodMarkers
        .map((m) => ({
          id: m.id,
          stayNodeId: m.stayNodeId,
          assetId: m.assetId,
          laneId: m.laneId,
          tier: m.tier,
          lat: m.coord.lat,
          lon: m.coord.lon,
          title: m.title,
          subtitle: m.subtitle,
          count: m.count,
          deviceCount: m.deviceCount,
          rating: m.rating,
          isInterpolated: m.isInterpolated,
          isSelected: m.assetId === focusedAssetId,
          isHighlighted: m.assetId === hoveredAssetId,
          thumbUri: m.thumbUri,
          stackThumbUris: m.stackThumbUris,
          colorHex: laneColorMap.get(m.laneId) ?? TRACK_LANE_PALETTE[0],
        }))
        .sort(
          (a, b) =>
            (a.isSelected ? 2 : a.isHighlighted ? 1 : 0) -
            (b.isSelected ? 2 : b.isHighlighted ? 1 : 0),
        ),
    [focusedAssetId, hoveredAssetId, laneColorMap, lodMarkers],
  );

  const stagePolylines = useMemo<StageTrackPolyline[]>(
    () =>
      buildProjectedTrackPolylines(activeGraph, {
        windowStartMs,
        windowEndMs,
        activeLaneId: primaryLaneId,
        soloLaneId,
      }).map((p) => ({
        id: p.id,
        laneId: p.laneId,
        kind: p.kind,
        colorHex: p.colorHex,
        isPrimary: p.isPrimary,
        isDimmed: p.isDimmed,
        distanceKm: p.distanceKm,
        coords: p.coords.map((c) => ({ lat: c.lat, lon: c.lon })),
      })),
    [activeGraph, primaryLaneId, soloLaneId, windowEndMs, windowStartMs],
  );

  const activeRadars = useMemo(
    () =>
      computeActiveSubTrackRadars(
        activeGraph,
        cursorMs,
        primaryLaneId,
        prefs.browseMode === 'window' ? windowSpanMs : 10 * 60_000,
      ),
    [activeGraph, cursorMs, prefs.browseMode, primaryLaneId, windowSpanMs],
  );

  const waveformBuckets = useMemo(
    () => computeWaveformDensityBuckets(activeGraph, isDesktopWorkbench ? 64 : 40),
    [activeGraph, isDesktopWorkbench],
  );

  const cruiseSchedule = useMemo(
    () =>
      buildCruiseDirectorSchedule(fullGraph, {
        onlyTripChapters: prefs.onlyTripChapters,
        chapters: chaptersInfo.chapters,
        laneId: primaryLaneId,
      }),
    [chaptersInfo.chapters, fullGraph, prefs.onlyTripChapters, primaryLaneId],
  );

  return {
    fullGraph,
    chaptersInfo,
    activeGraph,
    cameraShiftHints,
    primaryLaneId,
    boundingRegion,
    windowStartMs,
    windowEndMs,
    lodMarkers,
    laneColorMap,
    stageMarkers,
    stagePolylines,
    activeRadars,
    waveformBuckets,
    cruiseSchedule,
  };
}
