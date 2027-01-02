/**
 * 镜头编舞纯几何规划器（两段式「先缩放框入下一段 -> 再平移落位」）。
 * 零 React Native / Expo 运行时依赖。
 */
import { haversineDistanceMeters, slerpWgs84 } from './coords.ts';
import type { Wgs84Coord } from './types.ts';

export interface CameraFramingKeyframe {
  lat: number;
  lon: number;
  spanMeters: number;
  pitchDeg?: number;
  headingDeg?: number;
  durationMs: number;
  holdMs?: number;
}

export interface PlanFrameThenMoveParams {
  currentCenter: Wgs84Coord;
  currentSpanMeters: number;
  fromCoord?: Wgs84Coord | null;
  toCoord: Wgs84Coord;
  targetSpanMeters: number;
  targetPitchDeg?: number;
  targetHeadingDeg?: number;
  viewportAspectRatio?: number;
  speedMultiplier?: number;
  minFramingSpanMeters?: number;
}

export interface PlannedCameraTransition {
  framingStage: CameraFramingKeyframe | null;
  moveStage: CameraFramingKeyframe;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function nsMeters(a: Wgs84Coord, b: Wgs84Coord): number {
  return haversineDistanceMeters({ lat: a.lat, lon: a.lon }, { lat: b.lat, lon: a.lon });
}

function ewMeters(a: Wgs84Coord, b: Wgs84Coord): number {
  return haversineDistanceMeters({ lat: a.lat, lon: a.lon }, { lat: a.lat, lon: b.lon });
}

/**
 * 规划从当前视口到目标坐标的镜头过渡：
 * - 若目标已在舒适内视口且无需航弧抬升，则直接单段平移；
 * - 否则先拉远并向起点/目标锚点居中以同时框入 [anchor -> toCoord]，短暂停留后再落位。
 */
export function planFrameThenMoveCamera(
  params: PlanFrameThenMoveParams,
): PlannedCameraTransition {
  const { currentCenter, fromCoord, toCoord, targetPitchDeg, targetHeadingDeg } = params;
  const safeCurrentSpan = clamp(params.currentSpanMeters, 250, 32_000_000);
  const safeTargetSpan = clamp(params.targetSpanMeters, 250, 32_000_000);
  const aspect = clamp(params.viewportAspectRatio ?? 1.0, 0.58, 1.75);
  const aspectScale = Math.min(1.3, Math.max(0.65, aspect));
  const speed = clamp(params.speedMultiplier ?? 1, 0.25, 6);

  const nsFromCur = nsMeters(currentCenter, toCoord);
  const ewFromCur = ewMeters(currentCenter, toCoord);
  const innerHalfNs = safeCurrentSpan * 0.33;
  const innerHalfEw = safeCurrentSpan * aspectScale * 0.33;
  const needsArcLift = (params.minFramingSpanMeters ?? 0) > safeCurrentSpan * 1.25;

  if (!needsArcLift && nsFromCur <= innerHalfNs && ewFromCur <= innerHalfEw) {
    return {
      framingStage: null,
      moveStage: {
        lat: toCoord.lat,
        lon: toCoord.lon,
        spanMeters: safeTargetSpan,
        pitchDeg: targetPitchDeg,
        headingDeg: targetHeadingDeg,
        durationMs: clamp(Math.round(380 / speed), 140, 680),
      },
    };
  }

  const anchor =
    fromCoord && haversineDistanceMeters(fromCoord, currentCenter) < safeCurrentSpan * 1.8
      ? fromCoord
      : currentCenter;
  const segDistMeters = haversineDistanceMeters(anchor, toCoord);
  const ratio = Math.min(1, Math.max(0, (segDistMeters - 25_000) / 325_000));
  const anchorPull = 0.12 + ratio * 0.3;
  const frameCenter = slerpWgs84(anchor, toCoord, anchorPull);

  const maxHalfNs = Math.max(nsMeters(frameCenter, anchor), nsMeters(frameCenter, toCoord));
  const maxHalfEw =
    Math.max(ewMeters(frameCenter, anchor), ewMeters(frameCenter, toCoord)) / aspectScale;
  const rawFrameSpan = Math.max(
    safeCurrentSpan * 1.06,
    Math.max(maxHalfNs, maxHalfEw) * 2.78,
    segDistMeters * 1.65,
    params.minFramingSpanMeters ?? 0,
  );
  const framingSpanMeters = Math.round(
    clamp(rawFrameSpan, Math.max(600, safeTargetSpan * 1.15), 22_000_000),
  );

  return {
    framingStage: {
      lat: frameCenter.lat,
      lon: frameCenter.lon,
      spanMeters: framingSpanMeters,
      pitchDeg: Math.min(targetPitchDeg ?? 0, 22),
      headingDeg: targetHeadingDeg,
      durationMs: clamp(Math.round(390 / speed), 160, 650),
      holdMs: clamp(Math.round(85 / speed), 35, 140),
    },
    moveStage: {
      lat: toCoord.lat,
      lon: toCoord.lon,
      spanMeters: safeTargetSpan,
      pitchDeg: targetPitchDeg,
      headingDeg: targetHeadingDeg,
      durationMs: clamp(Math.round((segDistMeters > 60_000 ? 680 : 520) / speed), 220, 960),
    },
  };
}
