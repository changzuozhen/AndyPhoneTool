/**
 * 相机型号识别、RAW+JPG 同词干归一、虚拟时差校准、手机轨迹时间插值与整小时错位试算。
 * 纯 TypeScript、零 React Native / Expo 运行时依赖。
 */
import { haversineDistanceKm, slerpWgs84 } from './coords.ts';
import {
  DEFAULT_MAP_TOUR_STRATEGY,
  type CameraTimeOffsetMap,
  type GeoTourPoint,
  type MapTourStrategyConfig,
  type RawTourAssetInput,
  type Wgs84Coord,
} from './types.ts';

const HOUR_MS = 3_600_000;

const DEDICATED_CAMERA_PATTERN =
  /\b(?:SONY|ILCE|CANON|EOS|NIKON|FUJIFILM|X-T\d*|X-H\d*|X-S\d*|X-E\d*|X-PRO\d*|X100\w*|LUMIX|LEICA|HASSELBLAD|RICOH|OLYMPUS|OM-[\w-]+|GR(?:\s|-)?(?:IIIX?|II|I|[0-9]+)?)\b/i;

const RAW_EXT_PATTERN = /\.(?:arw|cr2|cr3|nef|nrw|raf|dng|rw2|orf|pef|srw)$/i;
const PREVIEW_EXT_PATTERN = /\.(?:jpe?g|heic|heif|png|webp|avif)$/i;

function isValidWgs84(coord?: Wgs84Coord): coord is Wgs84Coord {
  return (
    coord !== undefined &&
    Number.isFinite(coord.lat) &&
    Number.isFinite(coord.lon) &&
    coord.lat >= -90 &&
    coord.lat <= 90 &&
    coord.lon >= -180 &&
    coord.lon <= 180
  );
}

/**
 * 归一化相机型号字符串（去首尾空白、压缩连续空格并转大写）。
 */
export function normalizeCameraModelName(raw?: string): string | undefined {
  if (!raw) {
    return undefined;
  }
  const normalized = raw.trim().replace(/\s+/g, ' ').toUpperCase();
  return normalized.length > 0 ? normalized : undefined;
}

/**
 * 判断是否属于独立相机/微单机型，或因 RAW+JPG 同词干配对判定为相机素材。
 */
export function isDedicatedCameraModel(
  cameraModel?: string,
  sidecarStemMatch?: boolean,
): boolean {
  if (sidecarStemMatch) {
    return true;
  }
  const normalized = normalizeCameraModelName(cameraModel);
  if (!normalized) {
    return false;
  }
  return DEDICATED_CAMERA_PATTERN.test(normalized);
}

function getPreviewRank(filename: string): number {
  if (PREVIEW_EXT_PATTERN.test(filename)) {
    return 2;
  }
  if (RAW_EXT_PATTERN.test(filename)) {
    return 0;
  }
  return 1;
}

function compareSidecarCandidates(a: RawTourAssetInput, b: RawTourAssetInput): number {
  const aHasGps = isValidWgs84(a.wgs84) ? 1 : 0;
  const bHasGps = isValidWgs84(b.wgs84) ? 1 : 0;
  if (aHasGps !== bHasGps) {
    return bHasGps - aHasGps;
  }
  const aRating = a.rating ?? 0;
  const bRating = b.rating ?? 0;
  if (aRating !== bRating) {
    return bRating - aRating;
  }
  const aPreview = getPreviewRank(a.filename);
  const bPreview = getPreviewRank(b.filename);
  if (aPreview !== bPreview) {
    return bPreview - aPreview;
  }
  const aHasThumb = a.previewUri || a.thumbUri ? 1 : 0;
  const bHasThumb = b.previewUri || b.thumbUri ? 1 : 0;
  if (aHasThumb !== bHasThumb) {
    return bHasThumb - aHasThumb;
  }
  const aArea = a.width * a.height;
  const bArea = b.width * b.height;
  if (aArea !== bArea) {
    return bArea - aArea;
  }
  return a.id.localeCompare(b.id);
}

function mergeSidecarGroup(group: readonly RawTourAssetInput[]): {
  asset: RawTourAssetInput;
  sidecarStemMatch: boolean;
} {
  if (group.length === 1) {
    return { asset: group[0], sidecarStemMatch: false };
  }
  const sorted = [...group].sort(compareSidecarCandidates);
  const winner = sorted[0];
  let maxRating = winner.rating ?? 0;
  let wgs84 = isValidWgs84(winner.wgs84) ? winner.wgs84 : undefined;
  let { cameraModel, placeLabel, cityLabel, subtitle, thumbUri, previewUri, ownerUserId } = winner;

  for (const item of sorted) {
    if ((item.rating ?? 0) > maxRating) maxRating = item.rating ?? 0;
    if (!wgs84 && isValidWgs84(item.wgs84)) wgs84 = item.wgs84;
    if (!cameraModel && item.cameraModel) cameraModel = item.cameraModel;
    if (!placeLabel && item.placeLabel) placeLabel = item.placeLabel;
    if (!cityLabel && item.cityLabel) cityLabel = item.cityLabel;
    if (!subtitle && item.subtitle) subtitle = item.subtitle;
    if (!thumbUri && item.thumbUri) thumbUri = item.thumbUri;
    if (!previewUri && item.previewUri) previewUri = item.previewUri;
    if (ownerUserId === undefined && item.ownerUserId !== undefined) ownerUserId = item.ownerUserId;
  }

  return {
    asset: {
      ...winner,
      rating: maxRating,
      wgs84,
      cameraModel,
      placeLabel,
      cityLabel,
      subtitle,
      thumbUri,
      previewUri,
      ownerUserId,
    },
    sidecarStemMatch: true,
  };
}

function buildNormalizedOffsets(offsets: CameraTimeOffsetMap): Map<string, number> {
  const map = new Map<string, number>();
  for (const [key, value] of Object.entries(offsets)) {
    const normKey = normalizeCameraModelName(key);
    if (normKey && Number.isFinite(value)) {
      map.set(normKey, value);
    }
  }
  return map;
}

/**
 * 同 folderId + 同 groupStem（非空）去重合并为单时空锚点，
 * 叠加按相机型号的虚拟时差偏移，并按 effectiveTimeMs 升序稳定排序。
 */
export function applyVirtualCameraTimeOffsets(
  inputs: readonly RawTourAssetInput[],
  offsets: CameraTimeOffsetMap,
): GeoTourPoint[] {
  const normalizedOffsets = buildNormalizedOffsets(offsets);
  const grouped = new Map<string, RawTourAssetInput[]>();
  const singletons: RawTourAssetInput[] = [];

  for (const item of inputs) {
    const stem = item.groupStem?.trim().toLowerCase();
    if (stem && stem.length > 0) {
      const key = `${item.source}::${item.folderId ?? 'none'}::${stem}`;
      const bucket = grouped.get(key);
      if (bucket) {
        bucket.push(item);
      } else {
        grouped.set(key, [item]);
      }
    } else {
      singletons.push(item);
    }
  }

  const mergedEntries: Array<{ asset: RawTourAssetInput; sidecarStemMatch: boolean }> = [];
  for (const group of grouped.values()) {
    mergedEntries.push(mergeSidecarGroup(group));
  }
  for (const item of singletons) {
    mergedEntries.push({ asset: item, sidecarStemMatch: false });
  }

  const pointsWithOrder = mergedEntries.map(({ asset, sidecarStemMatch }, index) => {
    const normCam = normalizeCameraModelName(asset.cameraModel);
    const offsetMs = normCam ? (normalizedOffsets.get(normCam) ?? 0) : 0;
    const hasGps = isValidWgs84(asset.wgs84);
    const point: GeoTourPoint = {
      assetId: asset.id,
      source: asset.source,
      mediaType: asset.mediaType,
      filename: asset.filename,
      uri: asset.uri,
      thumbUri: asset.thumbUri,
      previewUri: asset.previewUri,
      width: asset.width,
      height: asset.height,
      takenAtMs: asset.takenAtMs,
      effectiveTimeMs: asset.takenAtMs + offsetMs,
      cameraModel: normCam,
      isDedicatedCamera: isDedicatedCameraModel(normCam, sidecarStemMatch),
      ownerUserId: asset.ownerUserId,
      rating: asset.rating ?? 0,
      isScreenshot: Boolean(asset.isScreenshot),
      groupStem: asset.groupStem,
      folderId: asset.folderId,
      coordSource: hasGps ? 'exif' : 'missing',
      wgs84: hasGps ? cloneWgs84(asset.wgs84!) : undefined,
      placeLabel: asset.placeLabel,
      cityLabel: asset.cityLabel,
      subtitle: asset.subtitle,
      isMissingCoord: !hasGps,
    };
    return { point, index };
  });

  pointsWithOrder.sort((a, b) => {
    if (a.point.effectiveTimeMs !== b.point.effectiveTimeMs) {
      return a.point.effectiveTimeMs - b.point.effectiveTimeMs;
    }
    return a.index - b.index;
  });

  return pointsWithOrder.map((entry) => entry.point);
}

interface AnchorSample {
  effectiveTimeMs: number;
  wgs84: Wgs84Coord;
  placeLabel?: string;
  cityLabel?: string;
}

function findSurroundingAnchors(
  anchors: readonly AnchorSample[],
  targetTimeMs: number,
): { prev: AnchorSample | null; next: AnchorSample | null } {
  if (anchors.length === 0) {
    return { prev: null, next: null };
  }
  let lo = 0;
  let hi = anchors.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (anchors[mid].effectiveTimeMs <= targetTimeMs) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  const prev = hi >= 0 ? anchors[hi] : null;
  const next = lo < anchors.length ? anchors[lo] : null;
  return { prev, next };
}

function tryInterpolateTimestamp(
  anchors: readonly AnchorSample[],
  targetTimeMs: number,
  strategy: MapTourStrategyConfig,
):
  | {
      coordSource: 'interpolated_bridge' | 'interpolated_snap';
      wgs84: Wgs84Coord;
      placeLabel?: string;
      cityLabel?: string;
    }
  | null {
  const { prev, next } = findSurroundingAnchors(anchors, targetTimeMs);
  if (!prev && !next) {
    return null;
  }

  if (prev && next) {
    const spanMs = next.effectiveTimeMs - prev.effectiveTimeMs;
    if (spanMs > 0 && spanMs <= strategy.maxInterpBridgeMs) {
      const distKm = haversineDistanceKm(prev.wgs84, next.wgs84);
      if (distKm <= strategy.maxInterpDistanceKm) {
        const alpha = (targetTimeMs - prev.effectiveTimeMs) / spanMs;
        const coord = slerpWgs84(prev.wgs84, next.wgs84, alpha);
        const near = alpha <= 0.5 ? prev : next;
        return {
          coordSource: 'interpolated_bridge',
          wgs84: coord,
          placeLabel: near.placeLabel,
          cityLabel: near.cityLabel,
        };
      }
    }
  }

  const prevDt = prev ? targetTimeMs - prev.effectiveTimeMs : Number.POSITIVE_INFINITY;
  const nextDt = next ? next.effectiveTimeMs - targetTimeMs : Number.POSITIVE_INFINITY;
  const chosen = prevDt <= nextDt ? prev : next;
  const minDt = Math.min(prevDt, nextDt);
  if (chosen && minDt <= strategy.maxInterpSnapMs) {
    return {
      coordSource: 'interpolated_snap',
      wgs84: cloneWgs84(chosen.wgs84),
      placeLabel: chosen.placeLabel,
      cityLabel: chosen.cityLabel,
    };
  }

  return null;
}

function cloneWgs84(coord: Wgs84Coord): Wgs84Coord {
  return coord.alt !== undefined
    ? { lat: coord.lat, lon: coord.lon, alt: coord.alt }
    : { lat: coord.lat, lon: coord.lon };
}

function collectAnchors(
  points: readonly GeoTourPoint[],
  excludeCameraModel?: string,
): AnchorSample[] {
  const anchors: AnchorSample[] = [];
  for (const p of points) {
    if (
      !p.isScreenshot &&
      p.coordSource === 'exif' &&
      isValidWgs84(p.wgs84) &&
      Number.isFinite(p.effectiveTimeMs) &&
      (excludeCameraModel === undefined || p.cameraModel !== excludeCameraModel)
    ) {
      anchors.push({
        effectiveTimeMs: p.effectiveTimeMs,
        wgs84: p.wgs84,
        placeLabel: p.placeLabel,
        cityLabel: p.cityLabel,
      });
    }
  }
  anchors.sort((a, b) => a.effectiveTimeMs - b.effectiveTimeMs);
  return anchors;
}

/**
 * 基于手机 EXIF 锚点为缺少坐标的非截图点执行时间桥接插值 / 单侧吸附。
 */
export function interpolateMissingTrackCoords(
  points: readonly GeoTourPoint[],
  strategy: MapTourStrategyConfig = DEFAULT_MAP_TOUR_STRATEGY,
): GeoTourPoint[] {
  if (!strategy.enableInterpolation) {
    return points.map((p) => ({ ...p }));
  }
  const anchors = collectAnchors(points);
  if (anchors.length === 0) {
    return points.map((p) => ({ ...p }));
  }

  return points.map((p) => {
    if ((!p.isMissingCoord && p.coordSource !== 'missing') || p.isScreenshot) {
      return { ...p };
    }
    if (!p.isDedicatedCamera && !strategy.interpolateAllMissing) {
      return { ...p };
    }
    const match = tryInterpolateTimestamp(anchors, p.effectiveTimeMs, strategy);
    if (!match) {
      return { ...p };
    }
    return {
      ...p,
      coordSource: match.coordSource,
      wgs84: match.wgs84,
      isMissingCoord: false,
      placeLabel: p.placeLabel ?? match.placeLabel,
      cityLabel: p.cityLabel ?? match.cityLabel,
    };
  });
}

/**
 * 扫描未校准前几乎无插值命中的微单机型，试算 -14..+14 整小时偏移，
 * 返回能显著提升轨迹锚点命中率的整小时错位建议（如 +8h 错位照片建议 -8h）。
 */
export function detectCameraHourShiftHint(
  inputs: readonly RawTourAssetInput[],
  strategy: MapTourStrategyConfig = DEFAULT_MAP_TOUR_STRATEGY,
): Array<{
  cameraModel: string;
  suggestedOffsetHours: number;
  baselineHitCount: number;
  shiftedHitCount: number;
}> {
  const baselinePoints = applyVirtualCameraTimeOffsets(inputs, {});
  const missingByCamera = new Map<string, GeoTourPoint[]>();

  for (const p of baselinePoints) {
    if (!p.isMissingCoord || p.isScreenshot || !p.isDedicatedCamera || !p.cameraModel) {
      continue;
    }
    const list = missingByCamera.get(p.cameraModel);
    if (list) list.push(p);
    else missingByCamera.set(p.cameraModel, [p]);
  }
  if (missingByCamera.size === 0) return [];

  const effectiveStrategy: MapTourStrategyConfig = { ...strategy, enableInterpolation: true };
  const suggestions: Array<{
    cameraModel: string;
    suggestedOffsetHours: number;
    baselineHitCount: number;
    shiftedHitCount: number;
  }> = [];

  for (const [cameraModel, camPoints] of missingByCamera.entries()) {
    // 排除该待校准机身自身的锚点，避免自校准干扰
    const anchors = collectAnchors(baselinePoints, cameraModel);
    if (anchors.length === 0) continue;

    let baselineHitCount = 0;
    for (const p of camPoints) {
      if (tryInterpolateTimestamp(anchors, p.effectiveTimeMs, effectiveStrategy)) {
        baselineHitCount += 1;
      }
    }
    if (baselineHitCount / camPoints.length >= 0.35) continue;

    let bestOffsetHours = 0;
    let bestHitCount = baselineHitCount;
    let bestBridgeCount = -1;

    for (let offsetHours = -14; offsetHours <= 14; offsetHours += 1) {
      if (offsetHours === 0) continue;
      const deltaMs = offsetHours * HOUR_MS;
      let hitCount = 0;
      let bridgeCount = 0;
      for (const p of camPoints) {
        const res = tryInterpolateTimestamp(anchors, p.effectiveTimeMs + deltaMs, effectiveStrategy);
        if (res) {
          hitCount += 1;
          if (res.coordSource === 'interpolated_bridge') bridgeCount += 1;
        }
      }
      const isBetter =
        hitCount > bestHitCount ||
        (hitCount === bestHitCount &&
          hitCount > baselineHitCount &&
          (bridgeCount > bestBridgeCount ||
            (bridgeCount === bestBridgeCount && Math.abs(offsetHours) < Math.abs(bestOffsetHours))));
      if (isBetter) {
        bestOffsetHours = offsetHours;
        bestHitCount = hitCount;
        bestBridgeCount = bridgeCount;
      }
    }

    const gain = bestHitCount - baselineHitCount;
    const isSignificant =
      bestOffsetHours !== 0 &&
      bestHitCount > 0 &&
      (camPoints.length <= 2 ? gain >= 1 : gain >= 2 || gain / camPoints.length >= 0.4);
    if (isSignificant) {
      suggestions.push({
        cameraModel,
        suggestedOffsetHours: bestOffsetHours,
        baselineHitCount,
        shiftedHitCount: bestHitCount,
      });
    }
  }

  suggestions.sort((a, b) => {
    const gainDiff =
      b.shiftedHitCount - b.baselineHitCount - (a.shiftedHitCount - a.baselineHitCount);
    return gainDiff !== 0 ? gainDiff : a.cameraModel.localeCompare(b.cameraModel);
  });
  return suggestions;
}
