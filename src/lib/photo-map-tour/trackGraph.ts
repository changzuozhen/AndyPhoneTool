/**
 * 多活跃轨头分合图（Split-Merge Track Graph）与停留点吸附状态机。
 * 纯 TypeScript、零 React Native / Expo 运行时依赖。
 */
import { annotateHomeBaseStays } from './chapters.ts';
import {
  computeGroundSpeedKmh,
  haversineDistanceKm,
  haversineDistanceMeters,
  sampleGreatCircleArc,
} from './coords.ts';
import {
  applyVirtualCameraTimeOffsets,
  interpolateMissingTrackCoords,
} from './interpolation.ts';
import {
  DEFAULT_MAP_TOUR_STRATEGY,
  type CameraTimeOffsetMap,
  type ForkMergeEvent,
  type GeoTourPoint,
  type MapTourStrategyConfig,
  type RawTourAssetInput,
  type StayNode,
  type TrackGraphResult,
  type TrackLane,
  type TrackSegment,
  type TrackSegmentKind,
  type Wgs84Coord,
} from './types.ts';

export const TRACK_LANE_PALETTE = [
  '#4DA3FF',
  '#FFB347',
  '#4ADE80',
  '#C084FC',
  '#38BDF8',
  '#FB7185',
] as const;

const STALE_BRANCH_RETIRE_MS = 12 * 3_600_000;
const CO_TRAVEL_NARROW_WINDOW_MS = 30 * 60_000;
const REUNION_CO_LOCATED_WINDOW_MS = 45 * 60_000;
const REUNION_DIVERGENCE_LOOKAHEAD_MS = 3 * 3_600_000;
const PING_PONG_MIN_DISTANCE_KM = 2.0;
const PING_PONG_MAX_STEP_MS = 90 * 60_000;
const PING_PONG_LOOKAHEAD_MS = 2 * 3_600_000;
const MAX_METRO_FORK_ANCHOR_KM = 120;
const MIN_CONCURRENT_FORK_DISTANCE_KM = 1.8;

export interface BuildPhotoMapTrackGraphOptions {
  cameraOffsets?: CameraTimeOffsetMap;
  onlyThreeStarPlus?: boolean;
  strategy?: Partial<MapTourStrategyConfig>;
}

interface MutableStayNode {
  id: string;
  laneId: string;
  anchorWgs84: Wgs84Coord;
  centerWgs84: Wgs84Coord;
  startMs: number;
  endMs: number;
  points: GeoTourPoint[];
  deviceKeys: Set<string>;
  ownerIds: Set<number>;
  actorKeys: Set<string>;
}

interface PendingSegmentSpec {
  id: string;
  laneId: string;
  fromStayId: string;
  toStayId: string;
  kind: TrackSegmentKind;
}

interface ActiveHead {
  laneId: string;
  laneIndex: number;
  currentStay: MutableStayNode;
  stayHistory: MutableStayNode[];
  lastTimeMs: number;
  seenActors: Set<string>;
}

function formatLaneId(index: number): string {
  if (index < 26) {
    return String.fromCharCode(65 + index);
  }
  const hi = Math.floor(index / 26) - 1;
  const lo = index % 26;
  return `${String.fromCharCode(65 + hi)}${String.fromCharCode(65 + lo)}`;
}

function getPointDeviceKey(p: GeoTourPoint): string | null {
  if (p.ownerUserId !== undefined && p.cameraModel) {
    return `${p.ownerUserId}::${p.cameraModel}`;
  }
  if (p.ownerUserId !== undefined) {
    return `owner:${p.ownerUserId}`;
  }
  if (p.cameraModel) {
    return `cam:${p.cameraModel}`;
  }
  return null;
}

function getPointActorKey(p: GeoTourPoint): string | null {
  if (p.ownerUserId !== undefined) {
    return `owner:${p.ownerUserId}`;
  }
  if (p.cameraModel) {
    return `cam:${p.cameraModel}`;
  }
  return null;
}

function createMutableStay(id: string, laneId: string, point: GeoTourPoint): MutableStayNode {
  const coord = point.wgs84!;
  const deviceKeys = new Set<string>();
  const dev = getPointDeviceKey(point);
  if (dev) deviceKeys.add(dev);
  const ownerIds = new Set<number>();
  if (point.ownerUserId !== undefined) ownerIds.add(point.ownerUserId);
  const actorKeys = new Set<string>();
  const actor = getPointActorKey(point);
  if (actor) actorKeys.add(actor);

  point.laneId = laneId;
  point.stayNodeId = id;

  return {
    id,
    laneId,
    anchorWgs84: { ...coord },
    centerWgs84: { ...coord },
    startMs: point.effectiveTimeMs,
    endMs: point.effectiveTimeMs,
    points: [point],
    deviceKeys,
    ownerIds,
    actorKeys,
  };
}

function absorbPointIntoStay(stay: MutableStayNode, point: GeoTourPoint): void {
  stay.points.push(point);
  if (point.effectiveTimeMs < stay.startMs) stay.startMs = point.effectiveTimeMs;
  if (point.effectiveTimeMs > stay.endMs) stay.endMs = point.effectiveTimeMs;

  const dev = getPointDeviceKey(point);
  if (dev) stay.deviceKeys.add(dev);
  if (point.ownerUserId !== undefined) stay.ownerIds.add(point.ownerUserId);
  const actor = getPointActorKey(point);
  if (actor) stay.actorKeys.add(actor);

  let sumLat = 0;
  let sumLon = 0;
  let sumAlt = 0;
  let altCount = 0;
  for (const pt of stay.points) {
    const c = pt.wgs84!;
    sumLat += c.lat;
    sumLon += c.lon;
    if (c.alt !== undefined && Number.isFinite(c.alt)) {
      sumAlt += c.alt;
      altCount += 1;
    }
  }
  const n = stay.points.length;
  stay.centerWgs84 =
    altCount > 0
      ? { lat: sumLat / n, lon: sumLon / n, alt: sumAlt / altCount }
      : { lat: sumLat / n, lon: sumLon / n };

  point.laneId = stay.laneId;
  point.stayNodeId = stay.id;
}

function selectCoverAssetId(points: readonly GeoTourPoint[]): string {
  if (points.length === 1) return points[0].assetId;
  const medianIdx = Math.floor((points.length - 1) / 2);

  const pickBest = (candidates: Array<{ pt: GeoTourPoint; idx: number }>): string => {
    candidates.sort((a, b) => {
      const aCamLand = a.pt.isDedicatedCamera && a.pt.width >= a.pt.height ? 1 : 0;
      const bCamLand = b.pt.isDedicatedCamera && b.pt.width >= b.pt.height ? 1 : 0;
      if (aCamLand !== bCamLand) return bCamLand - aCamLand;
      const areaDiff = b.pt.width * b.pt.height - a.pt.width * a.pt.height;
      if (areaDiff !== 0) return areaDiff;
      const medDiff = Math.abs(a.idx - medianIdx) - Math.abs(b.idx - medianIdx);
      if (medDiff !== 0) return medDiff;
      return a.idx - b.idx;
    });
    return candidates[0].pt.assetId;
  };

  const indexed = points.map((pt, idx) => ({ pt, idx }));
  for (const targetStar of [5, 4, 3]) {
    const tier = indexed.filter((x) =>
      targetStar === 5 ? x.pt.rating >= 5 : x.pt.rating === targetStar,
    );
    if (tier.length > 0) return pickBest(tier);
  }

  const camLandscape = indexed.filter(
    (x) => x.pt.isDedicatedCamera && x.pt.width >= x.pt.height,
  );
  if (camLandscape.length > 0) return pickBest(camLandscape);

  return points[medianIdx].assetId;
}

function pickDominantLabel(values: ReadonlyArray<string | undefined>): string | undefined {
  const counts = new Map<string, number>();
  for (const v of values) {
    const trimmed = v?.trim();
    if (!trimmed) continue;
    counts.set(trimmed, (counts.get(trimmed) ?? 0) + 1);
  }
  let best: string | undefined;
  let bestCount = 0;
  for (const [label, count] of counts.entries()) {
    if (count > bestCount) {
      bestCount = count;
      best = label;
    }
  }
  return best;
}

function finalizeStayNode(stay: MutableStayNode): StayNode {
  let maxRadius = 0;
  let maxRating = 0;
  let hasInterpolated = false;

  for (const pt of stay.points) {
    const d = haversineDistanceMeters(stay.centerWgs84, pt.wgs84!);
    if (d > maxRadius) maxRadius = d;
    if (pt.rating > maxRating) maxRating = pt.rating;
    if (pt.coordSource === 'interpolated_bridge' || pt.coordSource === 'interpolated_snap') {
      hasInterpolated = true;
    }
  }

  return {
    id: stay.id,
    laneId: stay.laneId,
    centerWgs84: stay.centerWgs84,
    radiusMeters: Number(maxRadius.toFixed(2)),
    startMs: stay.startMs,
    endMs: stay.endMs,
    pointIds: stay.points.map((p) => p.assetId),
    coverAssetId: selectCoverAssetId(stay.points),
    deviceCount: Math.max(1, stay.deviceKeys.size),
    ownerIds: [...stay.ownerIds].sort((a, b) => a - b),
    placeLabel: pickDominantLabel(stay.points.map((p) => p.placeLabel)),
    cityLabel: pickDominantLabel(stay.points.map((p) => p.cityLabel)),
    isHomeBase: false,
    hasInterpolated,
    maxRating,
  };
}

function hasReturnToOriginWithinLookahead(
  validPoints: readonly GeoTourPoint[],
  fromIdx: number,
  originWgs84: Wgs84Coord,
  arrivalTimeMs: number,
  strategy: MapTourStrategyConfig,
): boolean {
  const deadline = arrivalTimeMs + strategy.flightReturnLookaheadMs;
  for (let j = fromIdx + 1; j < validPoints.length; j += 1) {
    const q = validPoints[j];
    if (q.effectiveTimeMs > deadline) break;
    if (haversineDistanceKm(originWgs84, q.wgs84!) <= strategy.flightReturnRadiusKm) {
      return true;
    }
  }
  return false;
}

function isConcurrentPingPongFromHead(
  head: ActiveHead,
  point: GeoTourPoint,
  pointIdx: number,
  validPoints: readonly GeoTourPoint[],
  strategy: MapTourStrategyConfig,
): boolean {
  const locH = head.currentStay.centerWgs84;
  const locP = point.wgs84!;
  const distKm = haversineDistanceKm(locH, locP);
  const dtMs = point.effectiveTimeMs - head.lastTimeMs;

  if (distKm < PING_PONG_MIN_DISTANCE_KM || dtMs > PING_PONG_MAX_STEP_MS) {
    return false;
  }

  const nearThresholdKm = Math.min(2.0, distKm * 0.25);
  const deadline = point.effectiveTimeMs + PING_PONG_LOOKAHEAD_MS;
  const pActor = getPointActorKey(point);
  let returnToHIdx = -1;

  for (let j = pointIdx + 1; j < validPoints.length; j += 1) {
    const q = validPoints[j];
    if (q.effectiveTimeMs > deadline) break;
    const dToH = haversineDistanceKm(locH, q.wgs84!);
    if (dToH <= nearThresholdKm) {
      returnToHIdx = j;
      const roundTripDistKm = distKm + haversineDistanceKm(locP, q.wgs84!);
      const roundTripMs = Math.max(1, q.effectiveTimeMs - head.lastTimeMs);
      const roundTripSpeedKmh = roundTripDistKm / (roundTripMs / 3_600_000);
      if (roundTripSpeedKmh > strategy.maxGroundSpeedKmh) {
        return true;
      }
      const qActor = getPointActorKey(q);
      if (pActor && qActor && pActor !== qActor && head.currentStay.actorKeys.has(qActor)) {
        return true;
      }
      break;
    }
  }

  if (returnToHIdx !== -1) {
    for (let k = returnToHIdx + 1; k < validPoints.length; k += 1) {
      const r = validPoints[k];
      if (r.effectiveTimeMs > deadline) break;
      if (haversineDistanceKm(locP, r.wgs84!) <= nearThresholdKm) {
        return true;
      }
    }
  }

  return false;
}

function tryFindReunionMergeHeads(
  activeHeads: readonly ActiveHead[],
  point: GeoTourPoint,
  pointIdx: number,
  validPoints: readonly GeoTourPoint[],
  strategy: MapTourStrategyConfig,
): ActiveHead[] | null {
  if (activeHeads.length < 2) return null;
  const t = point.effectiveTimeMs;
  const locP = point.wgs84!;

  const compatible = activeHeads.filter((h) => {
    const distM = haversineDistanceMeters(h.currentStay.centerWgs84, locP);
    if (distM <= strategy.coTravelMergeRadiusMeters) return true;
    const dtMs = Math.max(60_000, t - h.lastTimeMs);
    return computeGroundSpeedKmh(h.currentStay.centerWgs84, locP, dtMs) <= strategy.maxGroundSpeedKmh;
  });
  if (compatible.length < 2) return null;

  const coLocatedPoints: GeoTourPoint[] = [];
  for (let j = pointIdx; j < validPoints.length; j += 1) {
    const q = validPoints[j];
    if (q.effectiveTimeMs - t > REUNION_CO_LOCATED_WINDOW_MS) break;
    if (haversineDistanceMeters(locP, q.wgs84!) <= strategy.coTravelMergeRadiusMeters) {
      coLocatedPoints.push(q);
    }
  }

  const sepRadiusM = Math.max(1_500, strategy.coTravelMergeRadiusMeters * 3);
  for (let j = pointIdx + 1; j < validPoints.length; j += 1) {
    const r = validPoints[j];
    if (r.effectiveTimeMs - t > REUNION_DIVERGENCE_LOOKAHEAD_MS) break;
    if (haversineDistanceMeters(locP, r.wgs84!) <= strategy.coTravelMergeRadiusMeters) continue;

    for (const h of compatible) {
      const oldDistFromP = haversineDistanceMeters(h.currentStay.centerWgs84, locP);
      if (
        oldDistFromP > sepRadiusM &&
        haversineDistanceMeters(h.currentStay.centerWgs84, r.wgs84!) <= 1_500
      ) {
        return null;
      }
    }
  }

  const windowActors = new Set<string>();
  for (const q of coLocatedPoints) {
    const actor = getPointActorKey(q);
    if (actor) windowActors.add(actor);
  }

  const sortedCompatible = [...compatible].sort((a, b) => a.laneIndex - b.laneIndex);
  const trunk = sortedCompatible[0];
  const merging: ActiveHead[] = [trunk];

  for (let idx = 1; idx < sortedCompatible.length; idx += 1) {
    const branch = sortedCompatible[idx];
    let trunkActorPresent = false;
    let branchActorPresent = false;
    for (const a of windowActors) {
      if (trunk.seenActors.has(a)) trunkActorPresent = true;
      if (branch.seenActors.has(a)) branchActorPresent = true;
    }

    const distinctActorsReunited =
      windowActors.size >= 2 && trunkActorPresent && branchActorPresent;
    const anonymousConvergence =
      (trunk.seenActors.size === 0 || branch.seenActors.size === 0) &&
      coLocatedPoints.length >= 2 &&
      haversineDistanceMeters(branch.currentStay.centerWgs84, locP) > strategy.stayRadiusMeters;

    if (distinctActorsReunited || anonymousConvergence) {
      merging.push(branch);
    }
  }

  return merging.length >= 2 ? merging : null;
}

function findForkAnchorStay(
  parentHead: ActiveHead,
  point: GeoTourPoint,
  strategy: MapTourStrategyConfig,
): MutableStayNode | null {
  const t = point.effectiveTimeMs;
  const history = parentHead.stayHistory;

  for (let k = history.length - 2; k >= 0; k -= 1) {
    const candidate = history[k];
    if (t - candidate.endMs > strategy.stayMaxGapMs * 2) break;
    const distKm = haversineDistanceKm(candidate.centerWgs84, point.wgs84!);
    if (distKm <= MAX_METRO_FORK_ANCHOR_KM) {
      const dtMs = Math.max(15 * 60_000, t - candidate.startMs);
      if (computeGroundSpeedKmh(candidate.centerWgs84, point.wgs84!, dtMs) <= strategy.maxGroundSpeedKmh) {
        return candidate;
      }
    }
  }

  const current = parentHead.currentStay;
  const distCurrentKm = haversineDistanceKm(current.centerWgs84, point.wgs84!);
  if (distCurrentKm <= MAX_METRO_FORK_ANCHOR_KM && t > current.startMs) {
    if (
      computeGroundSpeedKmh(current.centerWgs84, point.wgs84!, t - current.startMs) <=
      strategy.maxGroundSpeedKmh
    ) {
      return current;
    }
  }

  return null;
}

/**
 * 构建完整相册时空巡游多轨分合图（星标快筛 + 时差校准 + 轨迹插值 + 停留吸附 + 分叉/汇合/飞行弧）。
 */
export function buildPhotoMapTrackGraph(
  rawInputs: readonly RawTourAssetInput[],
  options?: BuildPhotoMapTrackGraphOptions,
): TrackGraphResult {
  const strategy: MapTourStrategyConfig = {
    ...DEFAULT_MAP_TOUR_STRATEGY,
    ...(options?.strategy ?? {}),
  };

  const offsetPoints = applyVirtualCameraTimeOffsets(rawInputs, options?.cameraOffsets ?? {});
  const cameraModelSet = new Set<string>();
  for (const pt of offsetPoints) {
    if (pt.cameraModel) cameraModelSet.add(pt.cameraModel);
  }
  const cameraModels = [...cameraModelSet].sort((a, b) => a.localeCompare(b));

  const interpolated = interpolateMissingTrackCoords(offsetPoints, strategy);
  const activePoints = options?.onlyThreeStarPlus
    ? interpolated.filter((p) => p.rating >= 3)
    : interpolated;

  const validPoints: GeoTourPoint[] = [];
  const missingPoints: GeoTourPoint[] = [];
  for (const pt of activePoints) {
    if (!pt.isMissingCoord && pt.wgs84 !== undefined) {
      validPoints.push({ ...pt });
    } else {
      missingPoints.push({ ...pt, isMissingCoord: true, laneId: undefined, stayNodeId: undefined });
    }
  }

  const allTimes = activePoints.map((p) => p.effectiveTimeMs);
  const tMinMs = allTimes.length > 0 ? Math.min(...allTimes) : 0;
  const tMaxMs = allTimes.length > 0 ? Math.max(...allTimes) : 0;

  let exifCount = 0;
  let interpolatedCount = 0;
  for (const pt of validPoints) {
    if (pt.coordSource === 'exif') exifCount += 1;
    else interpolatedCount += 1;
  }

  if (validPoints.length === 0) {
    return {
      points: [],
      missingPoints,
      stayNodes: [],
      segments: [],
      lanes: [],
      forkMergeEvents: [],
      primaryLaneId: '',
      tMinMs,
      tMaxMs,
      cameraModels,
      stats: {
        totalInputCount: rawInputs.length,
        exifCount: 0,
        interpolatedCount: 0,
        missingCount: missingPoints.length,
      },
    };
  }

  const allStays: MutableStayNode[] = [];
  const pendingSegments: PendingSegmentSpec[] = [];
  const forkMergeEvents: ForkMergeEvent[] = [];
  const activeHeads: ActiveHead[] = [];
  const createdLanes: Array<{ id: string; index: number }> = [];

  const allocateLane = (): { id: string; index: number } => {
    const index = createdLanes.length;
    const id = formatLaneId(index);
    const lane = { id, index };
    createdLanes.push(lane);
    return lane;
  };

  const openStay = (laneId: string, pt: GeoTourPoint): MutableStayNode => {
    const stay = createMutableStay(`stay-${allStays.length + 1}`, laneId, pt);
    allStays.push(stay);
    return stay;
  };

  const pushSegment = (laneId: string, fromStayId: string, toStayId: string, kind: TrackSegmentKind) => {
    if (fromStayId === toStayId) return;
    pendingSegments.push({
      id: `seg-${pendingSegments.length + 1}`,
      laneId,
      fromStayId,
      toStayId,
      kind,
    });
  };

  for (let i = 0; i < validPoints.length; i += 1) {
    const pt = validPoints[i];
    const t = pt.effectiveTimeMs;
    const actor = getPointActorKey(pt);

    if (activeHeads.length === 0) {
      const lane = allocateLane();
      const firstStay = openStay(lane.id, pt);
      const seenActors = new Set<string>();
      if (actor) seenActors.add(actor);
      activeHeads.push({
        laneId: lane.id,
        laneIndex: lane.index,
        currentStay: firstStay,
        stayHistory: [firstStay],
        lastTimeMs: t,
        seenActors,
      });
      continue;
    }

    // 超过 12 小时静默的未合并旧支线自动归档，保持跨日/跨月主航线干净
    if (activeHeads.length > 1) {
      activeHeads.sort((a, b) => a.laneIndex - b.laneIndex);
      for (let hIdx = activeHeads.length - 1; hIdx >= 1; hIdx -= 1) {
        if (t - activeHeads[hIdx].lastTimeMs > STALE_BRANCH_RETIRE_MS) {
          activeHeads.splice(hIdx, 1);
        }
      }
    }

    // 1. 检查多活跃轨头重逢汇合（Reunion Merge）
    const mergingHeads = tryFindReunionMergeHeads(activeHeads, pt, i, validPoints, strategy);
    if (mergingHeads) {
      const trunk = mergingHeads[0];
      const prevTrunkCenter = { ...trunk.currentStay.centerWgs84 };
      let reunionStay: MutableStayNode;

      if (
        t - trunk.lastTimeMs < strategy.stayMaxGapMs &&
        haversineDistanceMeters(trunk.currentStay.centerWgs84, pt.wgs84!) <=
          strategy.coTravelMergeRadiusMeters
      ) {
        absorbPointIntoStay(trunk.currentStay, pt);
        reunionStay = trunk.currentStay;
      } else {
        const prevStay = trunk.currentStay;
        reunionStay = openStay(trunk.laneId, pt);
        trunk.currentStay = reunionStay;
        trunk.stayHistory.push(reunionStay);
        pushSegment(trunk.laneId, prevStay.id, reunionStay.id, 'ground');
      }
      trunk.lastTimeMs = t;
      if (actor) trunk.seenActors.add(actor);

      for (let mIdx = 1; mIdx < mergingHeads.length; mIdx += 1) {
        const branch = mergingHeads[mIdx];
        pushSegment(branch.laneId, branch.currentStay.id, reunionStay.id, 'ground');
        forkMergeEvents.push({
          id: `merge-${forkMergeEvents.length + 1}`,
          kind: 'merge',
          atMs: reunionStay.startMs,
          anchorStayId: reunionStay.id,
          fromLaneId: branch.laneId,
          toLaneId: trunk.laneId,
          gapDistanceKm: Number(
            haversineDistanceKm(branch.currentStay.centerWgs84, prevTrunkCenter).toFixed(3),
          ),
        });
        for (const a of branch.seenActors) trunk.seenActors.add(a);
        const pos = activeHeads.indexOf(branch);
        if (pos !== -1) activeHeads.splice(pos, 1);
      }
      continue;
    }

    // 2. 检查当前活跃轨头的直接停留吸附（含 <= 300m 同行多设备合流）
    let bestStayHead: ActiveHead | null = null;
    let bestStayDistM = Number.POSITIVE_INFINITY;
    for (const head of activeHeads) {
      const dtMs = t - head.lastTimeMs;
      if (dtMs >= strategy.stayMaxGapMs) continue;
      const isCoTravelMultiActor =
        dtMs <= CO_TRAVEL_NARROW_WINDOW_MS &&
        actor !== null &&
        head.currentStay.actorKeys.size > 0 &&
        !head.currentStay.actorKeys.has(actor);
      const effectiveRadiusM = isCoTravelMultiActor
        ? Math.max(strategy.stayRadiusMeters, strategy.coTravelMergeRadiusMeters)
        : strategy.stayRadiusMeters;

      const dAnchor = haversineDistanceMeters(head.currentStay.anchorWgs84, pt.wgs84!);
      const dCenter = haversineDistanceMeters(head.currentStay.centerWgs84, pt.wgs84!);
      if (dAnchor <= effectiveRadiusM && dCenter <= effectiveRadiusM * 1.15) {
        if (dCenter < bestStayDistM) {
          bestStayDistM = dCenter;
          bestStayHead = head;
        }
      }
    }

    if (bestStayHead) {
      absorbPointIntoStay(bestStayHead.currentStay, pt);
      bestStayHead.lastTimeMs = t;
      if (actor) bestStayHead.seenActors.add(actor);
      continue;
    }

    // 3. 单轨活跃时的跨城飞跃判定（flight_arc）
    if (activeHeads.length === 1) {
      const sole = activeHeads[0];
      const silenceMs = t - sole.lastTimeMs;
      const distKm = haversineDistanceKm(sole.currentStay.centerWgs84, pt.wgs84!);
      if (
        distKm >= strategy.minFlightDistanceKm &&
        silenceMs >= strategy.minFlightSilenceMs &&
        !hasReturnToOriginWithinLookahead(
          validPoints,
          i,
          sole.currentStay.centerWgs84,
          t,
          strategy,
        )
      ) {
        const prevStay = sole.currentStay;
        const nextStay = openStay(sole.laneId, pt);
        sole.currentStay = nextStay;
        sole.stayHistory.push(nextStay);
        sole.lastTimeMs = t;
        if (actor) sole.seenActors.add(actor);
        pushSegment(sole.laneId, prevStay.id, nextStay.id, 'flight_arc');
        continue;
      }
    }

    // 4. 地面常规移动匹配（排除异地交替并发 Ping-Pong；< 1.8km 短距 GPS 抖动/步移不误判并发分叉）
    let bestGroundHead: ActiveHead | null = null;
    let bestGroundScore = Number.POSITIVE_INFINITY;
    for (const head of activeHeads) {
      const dtMs = Math.max(0, t - head.lastTimeMs);
      const effectiveDtMs = Math.max(60_000, dtMs);
      const distKm = haversineDistanceKm(head.currentStay.centerWgs84, pt.wgs84!);
      const speedKmh = computeGroundSpeedKmh(head.currentStay.centerWgs84, pt.wgs84!, effectiveDtMs);
      const isShortLocalHop = distKm < MIN_CONCURRENT_FORK_DISTANCE_KM && dtMs < strategy.stayMaxGapMs;
      if (!isShortLocalHop && speedKmh > strategy.maxGroundSpeedKmh) continue;
      if (isConcurrentPingPongFromHead(head, pt, i, validPoints, strategy)) continue;

      const actorPenalty = actor && head.seenActors.has(actor) ? 0 : 0.25;
      const score = distKm + actorPenalty;
      if (score < bestGroundScore) {
        bestGroundScore = score;
        bestGroundHead = head;
      }
    }

    if (bestGroundHead) {
      const prevStay = bestGroundHead.currentStay;
      const nextStay = openStay(bestGroundHead.laneId, pt);
      bestGroundHead.currentStay = nextStay;
      bestGroundHead.stayHistory.push(nextStay);
      bestGroundHead.lastTimeMs = t;
      if (actor) bestGroundHead.seenActors.add(actor);
      pushSegment(bestGroundHead.laneId, prevStay.id, nextStay.id, 'ground');
      continue;
    }

    // 5. 并发分叉（Fork 新支线轨头）
    activeHeads.sort((a, b) => a.laneIndex - b.laneIndex);
    const parentHead = activeHeads[0];
    const newLane = allocateLane();
    const branchStay = openStay(newLane.id, pt);
    const anchorStay = findForkAnchorStay(parentHead, pt, strategy);

    if (anchorStay) {
      pushSegment(newLane.id, anchorStay.id, branchStay.id, 'ground');
    }

    forkMergeEvents.push({
      id: `fork-${forkMergeEvents.length + 1}`,
      kind: 'fork',
      atMs: t,
      anchorStayId: (anchorStay ?? parentHead.currentStay).id,
      fromLaneId: parentHead.laneId,
      toLaneId: newLane.id,
      gapDistanceKm: Number(
        haversineDistanceKm(parentHead.currentStay.centerWgs84, pt.wgs84!).toFixed(3),
      ),
    });

    const branchActors = new Set<string>();
    if (actor) branchActors.add(actor);
    activeHeads.push({
      laneId: newLane.id,
      laneIndex: newLane.index,
      currentStay: branchStay,
      stayHistory: anchorStay ? [anchorStay, branchStay] : [branchStay],
      lastTimeMs: t,
      seenActors: branchActors,
    });
  }

  const stayNodes = allStays.map(finalizeStayNode);
  const stayById = new Map(stayNodes.map((s) => [s.id, s]));
  const pointsById = new Map(validPoints.map((p) => [p.assetId, p]));
  annotateHomeBaseStays(stayNodes, pointsById, strategy);

  const segments: TrackSegment[] = [];
  for (const spec of pendingSegments) {
    const fromStay = stayById.get(spec.fromStayId);
    const toStay = stayById.get(spec.toStayId);
    if (!fromStay || !toStay) continue;
    const startMs = Math.min(fromStay.endMs, toStay.startMs);
    const endMs = Math.max(fromStay.endMs, toStay.startMs);
    const durationMs = Math.max(0, endMs - startMs);
    const distanceKm = haversineDistanceKm(fromStay.centerWgs84, toStay.centerWgs84);
    const waypoints =
      spec.kind === 'flight_arc'
        ? sampleGreatCircleArc(fromStay.centerWgs84, toStay.centerWgs84, 24)
        : [fromStay.centerWgs84, toStay.centerWgs84];

    segments.push({
      id: spec.id,
      laneId: spec.laneId,
      fromStayId: spec.fromStayId,
      toStayId: spec.toStayId,
      kind: spec.kind,
      startMs,
      endMs,
      distanceKm: Number(distanceKm.toFixed(3)),
      durationMs,
      speedKmh: Number(
        computeGroundSpeedKmh(fromStay.centerWgs84, toStay.centerWgs84, durationMs).toFixed(2),
      ),
      waypoints,
    });
  }

  const lanes: TrackLane[] = createdLanes.map(({ id, index }) => {
    const laneStays = stayNodes.filter((s) => s.laneId === id);
    const laneSegments = segments.filter((s) => s.laneId === id);
    const lanePoints = validPoints.filter((p) => p.laneId === id);

    let lStart = Number.POSITIVE_INFINITY;
    let lEnd = Number.NEGATIVE_INFINITY;
    for (const s of laneStays) {
      if (s.startMs < lStart) lStart = s.startMs;
      if (s.endMs > lEnd) lEnd = s.endMs;
    }
    for (const seg of laneSegments) {
      if (seg.startMs < lStart) lStart = seg.startMs;
      if (seg.endMs > lEnd) lEnd = seg.endMs;
    }

    return {
      id,
      colorToken: TRACK_LANE_PALETTE[index % TRACK_LANE_PALETTE.length],
      label: `${id} 线`,
      startMs: Number.isFinite(lStart) ? lStart : tMinMs,
      endMs: Number.isFinite(lEnd) ? lEnd : tMaxMs,
      stayNodeIds: laneStays.map((s) => s.id),
      segmentIds: laneSegments.map((s) => s.id),
      pointCount: lanePoints.length,
      isPrimaryCandidate: false,
    };
  });

  let primaryLaneId = '';
  if (lanes.length > 0) {
    let bestIdx = 0;
    for (let i = 1; i < lanes.length; i += 1) {
      const currSpan = lanes[i].endMs - lanes[i].startMs;
      const bestSpan = lanes[bestIdx].endMs - lanes[bestIdx].startMs;
      if (
        lanes[i].pointCount > lanes[bestIdx].pointCount ||
        (lanes[i].pointCount === lanes[bestIdx].pointCount && currSpan > bestSpan)
      ) {
        bestIdx = i;
      }
    }
    lanes[bestIdx].isPrimaryCandidate = true;
    primaryLaneId = lanes[bestIdx].id;
  }

  return {
    points: validPoints,
    missingPoints,
    stayNodes,
    segments,
    lanes,
    forkMergeEvents,
    primaryLaneId,
    tMinMs,
    tMaxMs,
    cameraModels,
    stats: {
      totalInputCount: rawInputs.length,
      exifCount,
      interpolatedCount,
      missingCount: missingPoints.length,
    },
  };
}
