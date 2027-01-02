/**
 * 航图沙盘导演引擎（五模式视口 LOD 预算、投影折线、并发支线雷达、弹性巡游时间表与波形密度桶）。
 * 纯 TypeScript、零 React Native / Expo 运行时依赖。
 */
import { buildTripChapters, filterGraphForTripChaptersOnly, resolveStayCityName } from './chapters.ts';
import {
  computeBearingDeg,
  haversineDistanceKm,
  haversineDistanceMeters,
  projectCoordForMap,
  slerpWgs84,
} from './coords.ts';
import { TRACK_LANE_PALETTE } from './trackGraph.ts';
import { formatRichTourMoment, resolveReadableLocation } from './placeTimeFormatter.ts';
import {
  DEFAULT_MAP_TOUR_STRATEGY,
  type CruiseScheduleStep,
  type GeoTourPoint,
  type LodMarkerItem,
  type LodZoomTier,
  type MapViewportRegion,
  type PhotoMapBrowseMode,
  type ProjectedCoord,
  type StayNode,
  type SubTrackRadarInfo,
  type TrackGraphResult,
  type TrackSegmentKind,
  type TripChapter,
  type Wgs84Coord,
} from './types.ts';

/** 时间窗预设宽度阶梯：[30m, 2h, 6h, 24h, 全程] */
export const TIME_WINDOW_PRESETS_MS = [
  30 * 60_000,
  2 * 3_600_000,
  6 * 3_600_000,
  24 * 3_600_000,
  Number.POSITIVE_INFINITY,
] as const;

const FINITE_WINDOW_PRESETS_MS = [
  30 * 60_000,
  2 * 3_600_000,
  6 * 3_600_000,
  24 * 3_600_000,
] as const;

const HARD_MAX_LOD_MARKERS = 60;
const NIGHT_SILENCE_THRESHOLD_MS = 3 * 3_600_000;

/**
 * 在预设阶梯与全程跨度之间收窄（narrow）或展宽（widen）时间窗宽度。
 */
export function stepTimeWindowWidth(
  currentSpanMs: number,
  direction: 'narrow' | 'widen',
  totalSpanMs: number,
): number {
  const safeTotal =
    Number.isFinite(totalSpanMs) && totalSpanMs > 0
      ? totalSpanMs
      : FINITE_WINDOW_PRESETS_MS[FINITE_WINDOW_PRESETS_MS.length - 1];

  const rungs: number[] = [];
  for (const preset of FINITE_WINDOW_PRESETS_MS) {
    if (preset < safeTotal) {
      rungs.push(preset);
    }
  }
  rungs.push(safeTotal);

  const effectiveCurrent =
    !Number.isFinite(currentSpanMs) || currentSpanMs <= 0 || currentSpanMs > safeTotal
      ? safeTotal
      : currentSpanMs;

  if (direction === 'narrow') {
    for (let i = rungs.length - 1; i >= 0; i -= 1) {
      if (rungs[i] < effectiveCurrent * 0.98) {
        return rungs[i];
      }
    }
    return rungs[0];
  }

  for (let i = 0; i < rungs.length; i += 1) {
    if (rungs[i] > effectiveCurrent * 1.02) {
      return rungs[i];
    }
  }
  return rungs[rungs.length - 1];
}

/**
 * 根据地图视口跨度（米）判定三级照片浮标呼吸层级。
 */
export function resolveLodZoomTier(spanMeters: number): LodZoomTier {
  if (!Number.isFinite(spanMeters) || spanMeters > 35_000) {
    return 'far_cluster';
  }
  if (spanMeters >= 3_500) {
    return 'mid_stack';
  }
  return 'near_frame';
}

function normalizeLonDiffDeg(aLon: number, bLon: number): number {
  const diff = ((aLon - bLon + 540) % 360) - 180;
  return Math.abs(diff);
}

function isCoordInBufferedViewport(coord: ProjectedCoord, region: MapViewportRegion): boolean {
  if (!Number.isFinite(region.spanMeters) || region.spanMeters >= 8_000_000) {
    return true;
  }
  const bufferFactor = 1.35;
  const latHalf =
    region.latDelta !== undefined && Number.isFinite(region.latDelta) && region.latDelta > 0
      ? (region.latDelta / 2) * bufferFactor
      : Math.max(0.006, (region.spanMeters / 111_320) * 0.72);
  const cosLat = Math.max(0.15, Math.cos((region.centerLat * Math.PI) / 180));
  const lonHalf =
    region.lonDelta !== undefined && Number.isFinite(region.lonDelta) && region.lonDelta > 0
      ? (region.lonDelta / 2) * bufferFactor
      : Math.min(180, latHalf / cosLat);

  return (
    Math.abs(coord.lat - region.centerLat) <= latHalf &&
    normalizeLonDiffDeg(coord.lon, region.centerLon) <= lonHalf
  );
}

function isInterpolatedPoint(p: GeoTourPoint): boolean {
  return p.coordSource === 'interpolated_bridge' || p.coordSource === 'interpolated_snap';
}

function rankPointsForCover(
  points: readonly GeoTourPoint[],
  focusedAssetId?: string | null,
): GeoTourPoint[] {
  const medianIdx = Math.floor((points.length - 1) / 2);
  return points
    .map((pt, idx) => ({ pt, idx }))
    .sort((a, b) => {
      const aFocus = focusedAssetId && a.pt.assetId === focusedAssetId ? 1 : 0;
      const bFocus = focusedAssetId && b.pt.assetId === focusedAssetId ? 1 : 0;
      if (aFocus !== bFocus) return bFocus - aFocus;
      if (a.pt.rating !== b.pt.rating) return b.pt.rating - a.pt.rating;
      const aCam = a.pt.isDedicatedCamera && a.pt.width >= a.pt.height ? 1 : 0;
      const bCam = b.pt.isDedicatedCamera && b.pt.width >= b.pt.height ? 1 : 0;
      if (aCam !== bCam) return bCam - aCam;
      const areaDiff = b.pt.width * b.pt.height - a.pt.width * a.pt.height;
      if (areaDiff !== 0) return areaDiff;
      return Math.abs(a.idx - medianIdx) - Math.abs(b.idx - medianIdx);
    })
    .map((x) => x.pt);
}

function countDistinctDevices(points: readonly GeoTourPoint[]): number {
  const keys = new Set<string>();
  for (const p of points) {
    if (p.ownerUserId !== undefined && p.cameraModel) keys.add(`${p.ownerUserId}::${p.cameraModel}`);
    else if (p.ownerUserId !== undefined) keys.add(`owner:${p.ownerUserId}`);
    else if (p.cameraModel) keys.add(`cam:${p.cameraModel}`);
  }
  return Math.max(1, keys.size);
}

function trimCandidatesToBudget<T extends { item: LodMarkerItem; priority: number }>(
  candidates: readonly T[],
  budget: number,
): LodMarkerItem[] {
  if (candidates.length <= budget) {
    return candidates.map((c) => c.item);
  }
  const sorted = [...candidates].sort((a, b) => {
    if (b.priority !== a.priority) return b.priority - a.priority;
    return a.item.takenAtMs - b.item.takenAtMs;
  });

  // 优先保底高优条目（焦点、高亮轨、高星级），其余按时间均匀抽稀覆盖全航段
  const guaranteedCount = Math.min(budget, Math.ceil(budget * 0.6));
  const selected = new Set<string>();
  const picked: LodMarkerItem[] = [];

  for (let i = 0; i < guaranteedCount; i += 1) {
    selected.add(sorted[i].item.id);
    picked.push(sorted[i].item);
  }

  const remaining = candidates.filter((c) => !selected.has(c.item.id));
  const slotsLeft = budget - picked.length;
  if (slotsLeft > 0 && remaining.length > 0) {
    for (let k = 0; k < slotsLeft; k += 1) {
      const idx =
        slotsLeft === 1
          ? 0
          : Math.min(
              remaining.length - 1,
              Math.round((k * (remaining.length - 1)) / (slotsLeft - 1)),
            );
      const chosen = remaining[idx];
      if (!selected.has(chosen.item.id)) {
        selected.add(chosen.item.id);
        picked.push(chosen.item);
      }
    }
    for (const c of remaining) {
      if (picked.length >= budget) break;
      if (!selected.has(c.item.id)) {
        selected.add(c.item.id);
        picked.push(c.item);
      }
    }
  }

  picked.sort((a, b) => (a.takenAtMs !== b.takenAtMs ? a.takenAtMs - b.takenAtMs : a.id.localeCompare(b.id)));
  return picked.slice(0, budget);
}

function sortMarkersByZOrder(
  markers: LodMarkerItem[],
  focusedAssetId: string | null,
  hoveredAssetId: string | null,
): LodMarkerItem[] {
  const zRank = (item: LodMarkerItem): number => {
    if (focusedAssetId && item.assetId === focusedAssetId) return 2;
    if (hoveredAssetId && item.assetId === hoveredAssetId) return 1;
    return 0;
  };
  return markers.sort((a, b) => {
    const zDiff = zRank(a) - zRank(b);
    if (zDiff !== 0) return zDiff;
    return a.takenAtMs !== b.takenAtMs ? a.takenAtMs - b.takenAtMs : a.id.localeCompare(b.id);
  });
}

/**
 * 构建当前地图视口与时间窗下的三级 LOD 照片浮标列表（默认 <= 48，硬上限绝不超过 60）。
 */
export function buildViewportLodMarkers(
  graph: TrackGraphResult,
  region: MapViewportRegion,
  options?: {
    windowStartMs?: number;
    windowEndMs?: number;
    showInterpolated?: boolean;
    focusedAssetId?: string | null;
    hoveredAssetId?: string | null;
    browseMode?: PhotoMapBrowseMode;
    coLocatedCollapseMeters?: number;
    highlightedLaneId?: string | null;
    maxMarkers?: number;
    coordMode?: 'gcj02_auto' | 'wgs84';
  },
): LodMarkerItem[] {
  const rawMax = options?.maxMarkers ?? DEFAULT_MAP_TOUR_STRATEGY.maxLodMarkers;
  const budget = Math.min(
    HARD_MAX_LOD_MARKERS,
    Math.max(1, Number.isFinite(rawMax) ? Math.floor(rawMax) : DEFAULT_MAP_TOUR_STRATEGY.maxLodMarkers),
  );
  const wStart = options?.windowStartMs ?? Number.NEGATIVE_INFINITY;
  const wEnd = options?.windowEndMs ?? Number.POSITIVE_INFINITY;
  const showInterpolated = options?.showInterpolated ?? true;
  const coordMode = options?.coordMode ?? 'gcj02_auto';
  const focusedAssetId = options?.focusedAssetId ?? null;
  const hoveredAssetId = options?.hoveredAssetId ?? null;
  const browseMode = options?.browseMode;
  const collapseMeters = options?.coLocatedCollapseMeters ?? 20;
  const highlightedLaneId = options?.highlightedLaneId ?? null;

  const activePoints = graph.points.filter((p) => {
    if (!p.wgs84) return false;
    if (p.effectiveTimeMs < wStart || p.effectiveTimeMs > wEnd) return false;
    if (!showInterpolated && isInterpolatedPoint(p)) return false;
    return true;
  });
  if (activePoints.length === 0) return [];

  const tier = resolveLodZoomTier(region.spanMeters);
  const stayById = new Map(graph.stayNodes.map((s) => [s.id, s]));

  const finalize = (candidates: Array<{ item: LodMarkerItem; priority: number }>): LodMarkerItem[] =>
    sortMarkersByZOrder(trimCandidatesToBudget(candidates, budget), focusedAssetId, hoveredAssetId);

  if (tier === 'near_frame') {
    const buildNearCandidate = (pt: GeoTourPoint, count = 1, deviceCountOverride?: number) => {
      const projected = projectCoordForMap(pt.wgs84!, coordMode);
      const isFocused = focusedAssetId !== null && pt.assetId === focusedAssetId;
      const isHovered = hoveredAssetId !== null && pt.assetId === hoveredAssetId;
      const stay = pt.stayNodeId ? stayById.get(pt.stayNodeId) : undefined;
      const laneId = pt.laneId ?? stay?.laneId ?? graph.primaryLaneId;
      const interp = isInterpolatedPoint(pt);
      const loc = resolveReadableLocation({ point: pt, stay });
      const moment = formatRichTourMoment(pt.effectiveTimeMs);
      const item: LodMarkerItem = {
        id: `near:${pt.assetId}`,
        stayNodeId: pt.stayNodeId ?? `stay:${pt.assetId}`,
        assetId: pt.assetId,
        laneId,
        tier: 'near_frame',
        coord: projected,
        title: loc.shortPlace,
        subtitle: interp ? `${moment.cardStamp} · ⏱推算` : moment.cardStamp,
        count,
        deviceCount: deviceCountOverride ?? stay?.deviceCount ?? 1,
        rating: pt.rating,
        isInterpolated: interp,
        thumbUri: pt.thumbUri ?? pt.previewUri ?? pt.uri,
        takenAtMs: pt.effectiveTimeMs,
      };
      const priority =
        (isFocused ? 10_000 : 0) +
        (isHovered ? 2_000 : 0) +
        (highlightedLaneId && laneId === highlightedLaneId ? 500 : 0) +
        pt.rating * 50 +
        (pt.isDedicatedCamera ? 20 : 0);
      return { item, priority };
    };

    const focusPt =
      browseMode === 'single' && focusedAssetId !== null
        ? activePoints.find((p) => p.assetId === focusedAssetId)
        : undefined;

    if (focusPt) {
      let focusCount = 1;
      let focusDeviceCount = (focusPt.stayNodeId ? stayById.get(focusPt.stayNodeId)?.deviceCount : undefined) ?? 1;
      const candidates: Array<{ item: LodMarkerItem; priority: number }> = [];
      for (const pt of activePoints) {
        if (pt.assetId === focusPt.assetId) continue;
        const sameStay = Boolean(focusPt.stayNodeId && pt.stayNodeId === focusPt.stayNodeId);
        if (sameStay || haversineDistanceMeters(focusPt.wgs84!, pt.wgs84!) < 40) {
          focusCount += 1;
          const ptDev = (pt.stayNodeId ? stayById.get(pt.stayNodeId)?.deviceCount : undefined) ?? 1;
          focusDeviceCount = Math.max(focusDeviceCount, ptDev);
          continue;
        }
        const projected = projectCoordForMap(pt.wgs84!, coordMode);
        if (!isCoordInBufferedViewport(projected, region)) continue;
        candidates.push(buildNearCandidate(pt));
      }
      candidates.push(buildNearCandidate(focusPt, focusCount, focusDeviceCount));
      return finalize(candidates);
    }

    const sortedPoints = [...activePoints].sort((a, b) => {
      const aFocus = focusedAssetId !== null && a.assetId === focusedAssetId ? 1 : 0;
      const bFocus = focusedAssetId !== null && b.assetId === focusedAssetId ? 1 : 0;
      if (aFocus !== bFocus) return bFocus - aFocus;
      const aHover = hoveredAssetId !== null && a.assetId === hoveredAssetId ? 1 : 0;
      const bHover = hoveredAssetId !== null && b.assetId === hoveredAssetId ? 1 : 0;
      if (aHover !== bHover) return bHover - aHover;
      if (a.rating !== b.rating) return b.rating - a.rating;
      return b.effectiveTimeMs - a.effectiveTimeMs;
    });

    const kept: Array<{ item: LodMarkerItem; priority: number; wgs84: Wgs84Coord }> = [];
    for (const pt of sortedPoints) {
      const projected = projectCoordForMap(pt.wgs84!, coordMode);
      const isFocused = focusedAssetId !== null && pt.assetId === focusedAssetId;
      if (!isFocused && !isCoordInBufferedViewport(projected, region)) continue;

      const host = kept.find((k) => haversineDistanceMeters(k.wgs84, pt.wgs84!) <= collapseMeters);
      if (host) {
        host.item.count += 1;
        const ptDev = (pt.stayNodeId ? stayById.get(pt.stayNodeId)?.deviceCount : undefined) ?? 1;
        host.item.deviceCount = Math.max(host.item.deviceCount, ptDev);
        continue;
      }
      kept.push({ ...buildNearCandidate(pt), wgs84: pt.wgs84! });
    }
    return finalize(kept);
  }

  const pointsByStay = new Map<string, GeoTourPoint[]>();
  for (const pt of activePoints) {
    const sid = pt.stayNodeId ?? `stay:${pt.assetId}`;
    const list = pointsByStay.get(sid);
    if (list) list.push(pt);
    else pointsByStay.set(sid, [pt]);
  }

  if (tier === 'mid_stack') {
    const candidates: Array<{ item: LodMarkerItem; priority: number }> = [];
    for (const [sid, pts] of pointsByStay.entries()) {
      const stay = stayById.get(sid);
      const centerWgs = stay?.centerWgs84 ?? pts[0].wgs84!;
      const projected = projectCoordForMap(centerWgs, coordMode);
      const hasFocused = focusedAssetId !== null && pts.some((p) => p.assetId === focusedAssetId);
      if (!hasFocused && !isCoordInBufferedViewport(projected, region)) continue;

      const ranked = rankPointsForCover(pts, focusedAssetId);
      const cover = ranked[0];
      const stackThumbUris: string[] = [];
      for (const p of ranked) {
        const u = p.thumbUri ?? p.previewUri ?? p.uri;
        if (u && !stackThumbUris.includes(u)) {
          stackThumbUris.push(u);
          if (stackThumbUris.length >= 3) break;
        }
      }
      const laneId = stay?.laneId ?? cover.laneId ?? graph.primaryLaneId;
      const maxRating = Math.max(...pts.map((p) => p.rating));
      const allInterp = pts.every(isInterpolatedPoint);
      const devCount = stay?.deviceCount ?? countDistinctDevices(pts);
      const loc = resolveReadableLocation({ point: cover, stay });
      const moment = formatRichTourMoment(cover.effectiveTimeMs);

      const item: LodMarkerItem = {
        id: `mid:${sid}`,
        stayNodeId: sid,
        assetId: cover.assetId,
        laneId,
        tier: 'mid_stack',
        coord: projected,
        title: loc.shortPlace,
        subtitle:
          devCount > 1
            ? `${moment.cardStamp} · ${pts.length}张·${devCount}机位`
            : `${moment.cardStamp} · ${pts.length}张`,
        count: pts.length,
        deviceCount: devCount,
        rating: maxRating,
        isInterpolated: allInterp,
        thumbUri: cover.thumbUri ?? cover.previewUri ?? cover.uri,
        takenAtMs: cover.effectiveTimeMs,
        stackThumbUris,
      };
      const priority =
        (hasFocused ? 10_000 : 0) +
        (highlightedLaneId && laneId === highlightedLaneId ? 500 : 0) +
        maxRating * 50 +
        Math.min(200, pts.length * 4);
      candidates.push({ item, priority });
    }
    return finalize(candidates);
  }

  // far_cluster：按空间网格 + 城市聚合大簇
  const cellDeg = Math.max(0.12, ((Number.isFinite(region.spanMeters) ? region.spanMeters : 500_000) / 111_320) * 0.14);
  const clusters = new Map<
    string,
    { stays: StayNode[]; points: GeoTourPoint[]; firstStayId: string; cityLabel: string }
  >();

  for (const [sid, pts] of pointsByStay.entries()) {
    const stay = stayById.get(sid);
    const centerWgs = stay?.centerWgs84 ?? pts[0].wgs84!;
    const projected = projectCoordForMap(centerWgs, coordMode);
    const hasFocused = focusedAssetId !== null && pts.some((p) => p.assetId === focusedAssetId);
    if (!hasFocused && !isCoordInBufferedViewport(projected, region)) continue;

    const city = stay
      ? resolveStayCityName(stay)
      : resolveStayCityName({
          cityLabel: pts[0].cityLabel,
          placeLabel: pts[0].placeLabel,
          centerWgs84: centerWgs,
        });
    const gridKey = `${Math.round(projected.lat / cellDeg)}:${Math.round(projected.lon / cellDeg)}`;
    const bucket = clusters.get(gridKey);
    if (bucket) {
      if (stay) bucket.stays.push(stay);
      bucket.points.push(...pts);
    } else {
      clusters.set(gridKey, {
        stays: stay ? [stay] : [],
        points: [...pts],
        firstStayId: sid,
        cityLabel: city,
      });
    }
  }

  const candidates: Array<{ item: LodMarkerItem; priority: number }> = [];
  for (const [gridKey, cluster] of clusters.entries()) {
    const ranked = rankPointsForCover(cluster.points, focusedAssetId);
    const cover = ranked[0];
    let sumLat = 0;
    let sumLon = 0;
    for (const p of cluster.points) {
      sumLat += p.wgs84!.lat;
      sumLon += p.wgs84!.lon;
    }
    const meanWgs: Wgs84Coord = {
      lat: sumLat / cluster.points.length,
      lon: sumLon / cluster.points.length,
    };
    const projected = projectCoordForMap(meanWgs, coordMode);
    const hasFocused =
      focusedAssetId !== null && cluster.points.some((p) => p.assetId === focusedAssetId);
    const maxRating = Math.max(...cluster.points.map((p) => p.rating));
    const devCount = countDistinctDevices(cluster.points);
    const laneId = cover.laneId ?? cluster.stays[0]?.laneId ?? graph.primaryLaneId;

    const item: LodMarkerItem = {
      id: `far:${gridKey}:${cluster.firstStayId}`,
      stayNodeId: cover.stayNodeId ?? cluster.firstStayId,
      assetId: cover.assetId,
      laneId,
      tier: 'far_cluster',
      coord: projected,
      title: cluster.cityLabel,
      subtitle: `${cluster.points.length} 张`,
      count: cluster.points.length,
      deviceCount: devCount,
      rating: maxRating,
      isInterpolated: cluster.points.every(isInterpolatedPoint),
      thumbUri: cover.thumbUri ?? cover.previewUri ?? cover.uri,
      takenAtMs: cover.effectiveTimeMs,
    };
    const priority =
      (hasFocused ? 10_000 : 0) +
      (highlightedLaneId && laneId === highlightedLaneId ? 500 : 0) +
      maxRating * 50 +
      Math.min(400, cluster.points.length * 3);
    candidates.push({ item, priority });
  }

  return finalize(candidates);
}

/**
 * 构建投送至原生地图层的纠偏折线与大圆虚线航弧集合。
 */
export function buildProjectedTrackPolylines(
  graph: TrackGraphResult,
  options?: {
    windowStartMs?: number;
    windowEndMs?: number;
    activeLaneId?: string;
    soloLaneId?: string | null;
    coordMode?: 'gcj02_auto' | 'wgs84';
  },
): Array<{
  id: string;
  laneId: string;
  kind: TrackSegmentKind;
  colorHex: string;
  isPrimary: boolean;
  isDimmed: boolean;
  distanceKm: number;
  coords: ProjectedCoord[];
}> {
  const wStart = options?.windowStartMs ?? Number.NEGATIVE_INFINITY;
  const wEnd = options?.windowEndMs ?? Number.POSITIVE_INFINITY;
  const coordMode = options?.coordMode ?? 'gcj02_auto';
  const soloLaneId = options?.soloLaneId ?? null;
  const primaryId = soloLaneId ?? options?.activeLaneId ?? graph.primaryLaneId;
  const laneColorMap = new Map(graph.lanes.map((l) => [l.id, l.colorToken]));

  const out: Array<{
    id: string;
    laneId: string;
    kind: TrackSegmentKind;
    colorHex: string;
    isPrimary: boolean;
    isDimmed: boolean;
    distanceKm: number;
    coords: ProjectedCoord[];
  }> = [];

  for (const seg of graph.segments) {
    if (soloLaneId && seg.laneId !== soloLaneId) continue;
    if (seg.endMs < wStart || seg.startMs > wEnd) continue;
    if (seg.waypoints.length < 2) continue;

    const coords = seg.waypoints.map((wp) => projectCoordForMap(wp, coordMode));
    const isPrimary = seg.laneId === primaryId;
    out.push({
      id: seg.id,
      laneId: seg.laneId,
      kind: seg.kind,
      colorHex: laneColorMap.get(seg.laneId) ?? TRACK_LANE_PALETTE[0],
      isPrimary,
      isDimmed: !isPrimary,
      distanceKm: seg.distanceKm,
      coords,
    });
  }

  return out;
}

function estimateLaneSnapshotAt(
  graph: TrackGraphResult,
  laneId: string,
  cursorMs: number,
): {
  coord: Wgs84Coord;
  stay: StayNode;
  latestPoint: GeoTourPoint | null;
} | null {
  const laneStays = graph.stayNodes
    .filter((s) => s.laneId === laneId)
    .sort((a, b) => a.startMs - b.startMs);
  if (laneStays.length === 0) return null;

  let chosenStay = laneStays[0];
  let coord = chosenStay.centerWgs84;

  for (let i = 0; i < laneStays.length; i += 1) {
    const st = laneStays[i];
    if (cursorMs >= st.startMs && cursorMs <= st.endMs) {
      chosenStay = st;
      coord = st.centerWgs84;
      break;
    }
    if (st.endMs < cursorMs) {
      chosenStay = st;
      coord = st.centerWgs84;
      const next = laneStays[i + 1];
      if (next && cursorMs < next.startMs && next.startMs > st.endMs) {
        const alpha = (cursorMs - st.endMs) / (next.startMs - st.endMs);
        coord = slerpWgs84(st.centerWgs84, next.centerWgs84, alpha);
        if (alpha > 0.5) chosenStay = next;
      }
    }
  }

  const lanePoints = graph.points
    .filter((p) => p.laneId === laneId)
    .sort((a, b) => a.effectiveTimeMs - b.effectiveTimeMs);

  let latestPoint: GeoTourPoint | null = lanePoints[0] ?? null;
  for (const pt of lanePoints) {
    if (pt.effectiveTimeMs <= cursorMs) {
      latestPoint = pt;
    } else {
      break;
    }
  }

  return { coord, stay: chosenStay, latestPoint };
}

/**
 * 计算当前游标（或时间窗）落入并发分叉区间时的右上角活跃支线雷达信息。
 */
export function computeActiveSubTrackRadars(
  graph: TrackGraphResult,
  cursorMs: number,
  primaryLaneId: string,
  windowSpanMs = 0,
): SubTrackRadarInfo[] {
  if (graph.lanes.length <= 1) return [];

  const halfSpan = Number.isFinite(windowSpanMs) && windowSpanMs > 0 ? windowSpanMs / 2 : 0;
  const qStart = cursorMs - halfSpan;
  const qEnd = cursorMs + halfSpan;

  const laneById = new Map(graph.lanes.map((l) => [l.id, l]));
  const stayById = new Map(graph.stayNodes.map((s) => [s.id, s]));
  const activeConcurrentLanes = new Map<string, number>();

  for (const fork of graph.forkMergeEvents) {
    if (fork.kind !== 'fork') continue;
    const branchId = fork.toLaneId;
    const parentId = fork.fromLaneId;
    const branchLane = laneById.get(branchId);
    if (!branchLane) continue;

    const merge = graph.forkMergeEvents.find(
      (ev) => ev.kind === 'merge' && ev.fromLaneId === branchId && ev.atMs >= fork.atMs,
    );

    // 若主线在共同锚点之后已先一步进入分叉停留点，将并发起点提前到该分叉停留点
    const anchorStay = stayById.get(fork.anchorStayId);
    let concStartMs = fork.atMs;
    if (anchorStay) {
      const parentDiverged = graph.stayNodes.find(
        (s) =>
          s.laneId === parentId &&
          s.id !== anchorStay.id &&
          s.startMs >= anchorStay.endMs &&
          s.startMs <= fork.atMs,
      );
      if (parentDiverged) {
        concStartMs = Math.min(concStartMs, parentDiverged.startMs);
      }
    }
    const concEndMs = merge ? merge.atMs : branchLane.endMs;
    const isActive = merge
      ? qEnd >= concStartMs && qStart < concEndMs
      : qEnd >= concStartMs && qStart <= concEndMs;

    if (isActive) {
      activeConcurrentLanes.set(branchId, fork.atMs);
      if (!activeConcurrentLanes.has(parentId)) {
        activeConcurrentLanes.set(parentId, fork.atMs);
      }
    }
  }

  if (activeConcurrentLanes.size === 0) return [];

  const effectivePrimaryId = laneById.has(primaryLaneId) ? primaryLaneId : graph.primaryLaneId;
  const primarySnap = estimateLaneSnapshotAt(graph, effectivePrimaryId, cursorMs);
  if (!primarySnap) return [];

  const radars: SubTrackRadarInfo[] = [];
  for (const [laneId, forkedAtMs] of activeConcurrentLanes.entries()) {
    if (laneId === effectivePrimaryId) continue;
    const lane = laneById.get(laneId);
    if (!lane) continue;
    const subSnap = estimateLaneSnapshotAt(graph, laneId, cursorMs);
    if (!subSnap) continue;

    const distKm = haversineDistanceKm(primarySnap.coord, subSnap.coord);
    const latestPt = subSnap.latestPoint;
    radars.push({
      laneId: lane.id,
      label: lane.label,
      colorToken: lane.colorToken,
      activeStayId: subSnap.stay.id,
      placeLabel: resolveReadableLocation({ stay: subSnap.stay, point: latestPt }).shortPlace,
      distanceToPrimaryKm: Number(distKm.toFixed(2)),
      latestAssetId: latestPt?.assetId ?? subSnap.stay.coverAssetId,
      latestThumbUri: latestPt?.thumbUri ?? latestPt?.previewUri ?? latestPt?.uri,
      forkedAtMs,
      atMs: cursorMs,
    });
  }

  radars.sort((a, b) => a.laneId.localeCompare(b.laneId));
  return radars;
}

/**
 * 构建弹性巡游导演时间表（停留慢放轮播封面、>3h 夜间极快跳过、跨城飞行抬升 pitchDeg: 48）。
 */
export function buildCruiseDirectorSchedule(
  graph: TrackGraphResult,
  options?: {
    onlyTripChapters?: boolean;
    chapters?: readonly TripChapter[];
    laneId?: string;
    coordMode?: 'gcj02_auto' | 'wgs84';
  },
): CruiseScheduleStep[] {
  const coordMode = options?.coordMode ?? 'gcj02_auto';
  let workingGraph = graph;
  if (options?.onlyTripChapters) {
    const chapters = options.chapters ?? buildTripChapters(graph).chapters;
    workingGraph = filterGraphForTripChaptersOnly(graph, chapters);
  }

  if (workingGraph.stayNodes.length === 0) return [];

  const targetLaneId = options?.laneId ?? workingGraph.primaryLaneId;
  let stays = workingGraph.stayNodes
    .filter((s) => s.laneId === targetLaneId)
    .sort((a, b) => a.startMs - b.startMs);
  if (stays.length === 0) {
    stays = [...workingGraph.stayNodes].sort((a, b) => a.startMs - b.startMs);
  }

  const pointsById = new Map(workingGraph.points.map((p) => [p.assetId, p]));
  const segByPair = new Map(
    workingGraph.segments.map((s) => [`${s.laneId}::${s.fromStayId}->${s.toStayId}`, s]),
  );

  const schedule: CruiseScheduleStep[] = [];
  let prevHeading = 0;

  for (let i = 0; i < stays.length; i += 1) {
    const stay = stays[i];
    const stayProjected = projectCoordForMap(stay.centerWgs84, coordMode);

    if (i > 0) {
      const prev = stays[i - 1];
      const seg =
        segByPair.get(`${stay.laneId}::${prev.id}->${stay.id}`) ??
        segByPair.get(`${workingGraph.primaryLaneId}::${prev.id}->${stay.id}`);
      const distKm = haversineDistanceKm(prev.centerWgs84, stay.centerWgs84);
      const gapMs = Math.max(0, stay.startMs - prev.endMs);
      const heading = distKm > 0.02 ? computeBearingDeg(prev.centerWgs84, stay.centerWgs84) : prevHeading;
      prevHeading = heading;

      const isFlight =
        seg?.kind === 'flight_arc' || distKm >= DEFAULT_MAP_TOUR_STRATEGY.minFlightDistanceKm;

      if (isFlight) {
        schedule.push({
          id: `cruise-step-${schedule.length + 1}`,
          kind: 'flight_hop',
          laneId: stay.laneId,
          startMs: prev.endMs,
          endMs: stay.startMs,
          durationPlaybackMs: 2_600,
          focusAssetIds: [stay.coverAssetId],
          targetCoord: stayProjected,
          spanMeters: Math.max(140_000, Math.min(3_600_000, Math.round(distKm * 650))),
          pitchDeg: 48,
          headingDeg: Number(heading.toFixed(1)),
          label: `跨城飞跃 · ${resolveReadableLocation({ stay }).city}`,
        });
      } else if (gapMs > NIGHT_SILENCE_THRESHOLD_MS) {
        schedule.push({
          id: `cruise-step-${schedule.length + 1}`,
          kind: 'night_skip',
          laneId: stay.laneId,
          startMs: prev.endMs,
          endMs: stay.startMs,
          durationPlaybackMs: 600,
          focusAssetIds: [stay.coverAssetId],
          targetCoord: stayProjected,
          spanMeters: Math.max(3_200, Math.min(45_000, Math.round(distKm * 1_300 + 3_200))),
          pitchDeg: 26,
          headingDeg: Number(heading.toFixed(1)),
          label: `夜间静默跳过 · ${Math.max(3, Math.round(gapMs / 3_600_000))}h`,
        });
      } else if (distKm > 0.03 || gapMs > 0) {
        schedule.push({
          id: `cruise-step-${schedule.length + 1}`,
          kind: 'ground_move',
          laneId: stay.laneId,
          startMs: prev.endMs,
          endMs: stay.startMs,
          durationPlaybackMs: Math.min(2_000, Math.max(900, Math.round(750 + distKm * 45))),
          focusAssetIds: [stay.coverAssetId],
          targetCoord: stayProjected,
          spanMeters: Math.max(1_800, Math.min(28_000, Math.round(distKm * 1_350 + 1_600))),
          pitchDeg: 36,
          headingDeg: Number(heading.toFixed(1)),
          label: `漫游前往 · ${resolveReadableLocation({ stay }).shortPlace}`,
        });
      }
    } else if (stays.length > 1) {
      const next = stays[1];
      if (haversineDistanceKm(stay.centerWgs84, next.centerWgs84) > 0.02) {
        prevHeading = computeBearingDeg(stay.centerWgs84, next.centerWgs84);
      }
    }

    const stayPts = stay.pointIds
      .map((id) => pointsById.get(id))
      .filter((p): p is GeoTourPoint => p !== undefined);
    const ranked = rankPointsForCover(stayPts);
    const focusAssetIds: string[] = [stay.coverAssetId];
    for (const pt of ranked) {
      if (focusAssetIds.length >= 4) break;
      if (!focusAssetIds.includes(pt.assetId)) {
        focusAssetIds.push(pt.assetId);
      }
    }

    const dwellMs = Math.min(
      4_800,
      1_800 + Math.max(0, focusAssetIds.length - 1) * 850 + (stay.maxRating >= 4 ? 400 : 0),
    );
    schedule.push({
      id: `cruise-step-${schedule.length + 1}`,
      kind: 'stay_dwell',
      laneId: stay.laneId,
      startMs: stay.startMs,
      endMs: stay.endMs,
      durationPlaybackMs: dwellMs,
      anchorStayId: stay.id,
      focusAssetIds,
      targetCoord: stayProjected,
      spanMeters: Math.max(900, Math.min(2_800, Math.round(stay.radiusMeters * 6 + 900))),
      pitchDeg: 42,
      headingDeg: Number(prevHeading.toFixed(1)),
      label: `驻留 · ${resolveReadableLocation({ stay }).shortPlace}`,
    });
  }

  return schedule;
}

function easeInOutCubic(t: number): number {
  const x = Math.min(1, Math.max(0, t));
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

/**
 * 在巡游时间表任意播放经过毫秒处采样实时镜头目标、游标时刻与当前轮播焦点照片。
 */
export function sampleCruisePlaybackAt(
  schedule: readonly CruiseScheduleStep[],
  elapsedPlaybackMs: number,
): {
  cursorMs: number;
  step: CruiseScheduleStep | null;
  targetCoord: ProjectedCoord | null;
  spanMeters: number;
  pitchDeg: number;
  headingDeg: number;
  focusAssetId: string | null;
  progress: number;
  finished: boolean;
} {
  if (schedule.length === 0) {
    return {
      cursorMs: 0,
      step: null,
      targetCoord: null,
      spanMeters: 4_000_000,
      pitchDeg: 0,
      headingDeg: 0,
      focusAssetId: null,
      progress: 0,
      finished: true,
    };
  }

  let totalDurationMs = 0;
  for (const s of schedule) {
    totalDurationMs += Math.max(1, s.durationPlaybackMs);
  }

  const safeElapsed = Number.isFinite(elapsedPlaybackMs) ? Math.max(0, elapsedPlaybackMs) : 0;
  const clamped = Math.min(totalDurationMs, safeElapsed);
  const finished = safeElapsed >= totalDurationMs;
  const progress = totalDurationMs > 0 ? Number((clamped / totalDurationMs).toFixed(4)) : 1;

  let acc = 0;
  let stepIdx = schedule.length - 1;
  let localAlpha = 1;

  for (let i = 0; i < schedule.length; i += 1) {
    const dur = Math.max(1, schedule[i].durationPlaybackMs);
    if (clamped <= acc + dur || i === schedule.length - 1) {
      stepIdx = i;
      localAlpha = Math.min(1, Math.max(0, (clamped - acc) / dur));
      break;
    }
    acc += dur;
  }

  const step = schedule[stepIdx];
  const prevStep = stepIdx > 0 ? schedule[stepIdx - 1] : null;
  const eased = easeInOutCubic(localAlpha);
  const cursorMs = Math.round(step.startMs + (step.endMs - step.startMs) * localAlpha);

  let focusAssetId: string | null = null;
  if (step.focusAssetIds.length > 0) {
    const idx = Math.min(
      step.focusAssetIds.length - 1,
      Math.floor(localAlpha * step.focusAssetIds.length),
    );
    focusAssetId = step.focusAssetIds[idx];
  }

  let targetCoord: ProjectedCoord = step.targetCoord;
  let spanMeters = step.spanMeters;
  const pitchDeg = step.pitchDeg;

  if (prevStep && step.kind !== 'stay_dwell') {
    const interpWgs = slerpWgs84(prevStep.targetCoord, step.targetCoord, eased);
    targetCoord = {
      ...interpWgs,
      coordSystem: step.targetCoord.coordSystem,
    };
    if (step.kind === 'flight_hop') {
      const baseSpan = prevStep.spanMeters + (2_400 - prevStep.spanMeters) * eased;
      const arcBoost = Math.sin(Math.PI * localAlpha) * step.spanMeters;
      spanMeters = Math.round(Math.max(baseSpan, arcBoost));
    } else {
      spanMeters = Math.round(prevStep.spanMeters + (step.spanMeters - prevStep.spanMeters) * eased);
    }
  }

  return {
    cursorMs,
    step,
    targetCoord,
    spanMeters,
    pitchDeg,
    headingDeg: step.headingDeg,
    focusAssetId,
    progress,
    finished,
  };
}

/**
 * 将焦点照片/停留点反向定位到巡游时间表的精确累计播放毫秒，保障点选与步进后总进度条零回弹对齐。
 */
export function findCruiseElapsedForAsset(
  schedule: readonly CruiseScheduleStep[],
  assetId: string,
  stayNodeId?: string,
  fallbackTimeMs?: number,
): number {
  if (schedule.length === 0) return 0;

  let acc = 0;
  for (const step of schedule) {
    const dur = Math.max(1, step.durationPlaybackMs);
    if (step.kind === 'stay_dwell') {
      const idx = step.focusAssetIds.indexOf(assetId);
      if (idx >= 0) {
        const count = Math.max(1, step.focusAssetIds.length);
        return Math.round(acc + ((idx + 0.25) / count) * dur);
      }
    }
    acc += dur;
  }

  if (stayNodeId) {
    acc = 0;
    for (const step of schedule) {
      const dur = Math.max(1, step.durationPlaybackMs);
      if (step.kind === 'stay_dwell' && step.anchorStayId === stayNodeId) {
        if (fallbackTimeMs !== undefined && step.endMs > step.startMs) {
          const alpha = Math.min(0.95, Math.max(0.05, (fallbackTimeMs - step.startMs) / (step.endMs - step.startMs)));
          return Math.round(acc + alpha * dur);
        }
        return Math.round(acc + dur * 0.2);
      }
      acc += dur;
    }
  }

  if (fallbackTimeMs !== undefined) {
    acc = 0;
    for (const step of schedule) {
      const dur = Math.max(1, step.durationPlaybackMs);
      if (fallbackTimeMs <= step.startMs) return Math.round(acc);
      if (fallbackTimeMs <= step.endMs) {
        const span = Math.max(1, step.endMs - step.startMs);
        const alpha = Math.min(1, Math.max(0, (fallbackTimeMs - step.startMs) / span));
        return Math.round(acc + alpha * dur);
      }
      acc += dur;
    }
  }

  return 0;
}

/**
 * 计算底部磁性时间轴的拍摄密度波形柱与无坐标刻度分布。
 */
export function computeWaveformDensityBuckets(
  graph: TrackGraphResult,
  bucketCount = 48,
): Array<{
  startMs: number;
  endMs: number;
  count: number;
  missingCount: number;
  laneIds: string[];
}> {
  const safeCount = Math.max(1, Math.min(240, Math.floor(bucketCount)));
  if (graph.points.length === 0 && graph.missingPoints.length === 0) {
    return [];
  }

  const tMin = graph.tMinMs;
  const totalSpan = Math.max(1, graph.tMaxMs - tMin);
  const stepMs = totalSpan / safeCount;

  const buckets = Array.from({ length: safeCount }, (_, i) => ({
    startMs: Math.round(tMin + i * stepMs),
    endMs: i === safeCount - 1 ? graph.tMaxMs : Math.round(tMin + (i + 1) * stepMs),
    count: 0,
    missingCount: 0,
    lanes: new Set<string>(),
  }));

  const resolveIdx = (t: number): number =>
    Math.min(safeCount - 1, Math.max(0, Math.floor(((t - tMin) / totalSpan) * safeCount)));

  for (const pt of graph.points) {
    const b = buckets[resolveIdx(pt.effectiveTimeMs)];
    b.count += 1;
    if (pt.laneId) b.lanes.add(pt.laneId);
  }
  for (const mp of graph.missingPoints) {
    const b = buckets[resolveIdx(mp.effectiveTimeMs)];
    b.missingCount += 1;
  }

  return buckets.map((b) => ({
    startMs: b.startMs,
    endMs: b.endMs,
    count: b.count,
    missingCount: b.missingCount,
    laneIds: [...b.lanes].sort((a, c) => a.localeCompare(c)),
  }));
}
