/**
 * 坐标投影、境内外纠偏（WGS-84 ↔ GCJ-02）与球面几何纯函数工具集。
 * 零 React Native / Expo 运行时依赖。
 */
import type {
  Gcj02Coord,
  MapViewportRegion,
  ProjectedCoord,
  Wgs84Coord,
} from './types.ts';

const EARTH_RADIUS_METERS = 6_371_000;
const EARTH_RADIUS_KM = 6_371;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

/** Krasovsky 椭球参数（GCJ-02 标准） */
const KRASOVSKY_A = 6_378_245.0;
const KRASOVSKY_EE = 0.00669342162296594323;

/** 中国大陆简化外包多边形顶点 [lat, lon]，覆盖主要边境与沿海轮廓并排除境外首都与公海 */
const CHINA_MAINLAND_POLYGON: ReadonlyArray<readonly [number, number]> = [
  [48.4, 134.8], // 黑龙江抚远
  [45.0, 131.3], // 黑龙江东境（避开符拉迪沃斯托克）
  [42.4, 130.6], // 吉林珲春
  [41.7, 127.0], // 长白山
  [39.9, 124.4], // 丹东
  [38.7, 121.2], // 大连南端
  [40.8, 121.0], // 渤海湾北岸锦州
  [38.9, 117.8], // 天津东侧海岸
  [37.8, 122.5], // 威海
  [35.5, 119.9], // 青岛南侧
  [31.2, 122.3], // 上海长江口外缘
  [29.8, 122.5], // 舟山群岛外缘
  [27.5, 121.2], // 温州沿海
  [25.4, 119.8], // 福州平潭（避开台湾海峡与台北）
  [23.6, 117.5], // 汕头/漳州沿海
  [22.48, 114.6], // 深圳东侧大鹏
  [22.45, 113.7], // 珠江口（深圳在内，港岛在外）
  [21.9, 113.0], // 珠海西侧
  [20.2, 110.2], // 雷州半岛南端
  [21.5, 108.0], // 防城港
  [22.8, 105.8], // 桂滇边境（避开河内）
  [21.1, 101.6], // 西双版纳
  [24.5, 97.6], // 瑞丽
  [28.2, 97.2], // 藏东南
  [27.8, 92.0], // 藏南
  [27.5, 88.2], // 亚东
  [28.8, 84.5], // 珠峰西侧
  [31.5, 79.0], // 阿里地区
  [35.5, 75.5], // 喀喇昆仑
  [39.2, 73.5], // 帕米尔/喀什西
  [42.5, 80.2], // 伊犁西境
  [45.2, 82.0], // 阿拉山口
  [48.8, 87.2], // 喀纳斯/阿勒泰
  [45.0, 93.0], // 新疆东境
  [42.7, 101.0], // 额济纳（避开乌兰巴托）
  [43.2, 111.5], // 二连浩特
  [46.8, 118.5], // 呼伦贝尔西
  [49.6, 117.5], // 满洲里
  [53.5, 122.4], // 漠河
  [50.2, 127.5], // 黑河
];

function isInPointPolygon(
  lat: number,
  lon: number,
  polygon: ReadonlyArray<readonly [number, number]>,
): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [yi, xi] = polygon[i];
    const [yj, xj] = polygon[j];
    const intersect =
      yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi;
    if (intersect) {
      inside = !inside;
    }
  }
  return inside;
}

/**
 * 纯本地判断坐标是否位于中国大陆（含海南岛）范围内。
 * 排除东京、首尔、巴黎、纽约、台湾、港澳及远海区域。
 */
export function isInsideChinaMainland(lat: number, lon: number): boolean {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    return false;
  }
  if (lat < 17.9 || lat > 53.6 || lon < 73.4 || lon > 135.1) {
    return false;
  }
  // 海南岛范围
  if (lat >= 18.0 && lat <= 20.3 && lon >= 108.5 && lon <= 111.3) {
    return true;
  }
  return isInPointPolygon(lat, lon, CHINA_MAINLAND_POLYGON);
}

function transformLatDelta(x: number, y: number): number {
  let ret =
    -100.0 +
    2.0 * x +
    3.0 * y +
    0.2 * y * y +
    0.1 * x * y +
    0.2 * Math.sqrt(Math.abs(x));
  ret +=
    ((20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) *
      2.0) /
    3.0;
  ret +=
    ((20.0 * Math.sin(y * Math.PI) + 40.0 * Math.sin((y / 3.0) * Math.PI)) *
      2.0) /
    3.0;
  ret +=
    ((160.0 * Math.sin((y / 12.0) * Math.PI) +
      320.0 * Math.sin((y * Math.PI) / 30.0)) *
      2.0) /
    3.0;
  return ret;
}

function transformLonDelta(x: number, y: number): number {
  let ret =
    300.0 +
    x +
    2.0 * y +
    0.1 * x * x +
    0.1 * x * y +
    0.1 * Math.sqrt(Math.abs(x));
  ret +=
    ((20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) *
      2.0) /
    3.0;
  ret +=
    ((20.0 * Math.sin(x * Math.PI) + 40.0 * Math.sin((x / 3.0) * Math.PI)) *
      2.0) /
    3.0;
  ret +=
    ((150.0 * Math.sin((x / 12.0) * Math.PI) +
      300.0 * Math.sin((x / 30.0) * Math.PI)) *
      2.0) /
    3.0;
  return ret;
}

function computeGcjOffset(lat: number, lon: number): { dLat: number; dLon: number } {
  const radLat = lat * DEG_TO_RAD;
  let magic = Math.sin(radLat);
  magic = 1 - KRASOVSKY_EE * magic * magic;
  const sqrtMagic = Math.sqrt(magic);
  const rawDLat = transformLatDelta(lon - 105.0, lat - 35.0);
  const rawDLon = transformLonDelta(lon - 105.0, lat - 35.0);
  const dLat =
    (rawDLat * 180.0) /
    (((KRASOVSKY_A * (1 - KRASOVSKY_EE)) / (magic * sqrtMagic)) * Math.PI);
  const dLon =
    (rawDLon * 180.0) /
    ((KRASOVSKY_A / sqrtMagic) * Math.cos(radLat) * Math.PI);
  return { dLat, dLon };
}

/**
 * 标准 WGS-84 → GCJ-02 偏移；中国大陆境外直接原样透传。
 */
export function wgs84ToGcj02(wgs: Wgs84Coord): Gcj02Coord {
  if (!isInsideChinaMainland(wgs.lat, wgs.lon)) {
    return wgs.alt !== undefined
      ? { lat: wgs.lat, lon: wgs.lon, alt: wgs.alt }
      : { lat: wgs.lat, lon: wgs.lon };
  }
  const { dLat, dLon } = computeGcjOffset(wgs.lat, wgs.lon);
  const lat = wgs.lat + dLat;
  const lon = wgs.lon + dLon;
  return wgs.alt !== undefined ? { lat, lon, alt: wgs.alt } : { lat, lon };
}

/**
 * 迭代法高精度 GCJ-02 → WGS-84 逆纠偏（误差 < 1e-9°）。
 * 中国大陆境外直接原样透传。
 */
export function gcj02ToWgs84(gcj: Gcj02Coord): Wgs84Coord {
  if (!isInsideChinaMainland(gcj.lat, gcj.lon)) {
    return gcj.alt !== undefined
      ? { lat: gcj.lat, lon: gcj.lon, alt: gcj.alt }
      : { lat: gcj.lat, lon: gcj.lon };
  }
  let lat = gcj.lat;
  let lon = gcj.lon;
  for (let i = 0; i < 6; i += 1) {
    const { dLat, dLon } = computeGcjOffset(lat, lon);
    const errLat = lat + dLat - gcj.lat;
    const errLon = lon + dLon - gcj.lon;
    lat -= errLat;
    lon -= errLon;
    if (Math.abs(errLat) < 1e-10 && Math.abs(errLon) < 1e-10) {
      break;
    }
  }
  return gcj.alt !== undefined ? { lat, lon, alt: gcj.alt } : { lat, lon };
}

/**
 * 渲染投影：默认 gcj02_auto 下仅中国大陆执行 WGS-84 → GCJ-02，境外保持 WGS-84。
 */
export function projectCoordForMap(
  coord: Wgs84Coord,
  mode: 'gcj02_auto' | 'wgs84' = 'gcj02_auto',
): ProjectedCoord {
  if (mode === 'wgs84' || !isInsideChinaMainland(coord.lat, coord.lon)) {
    return coord.alt !== undefined
      ? { lat: coord.lat, lon: coord.lon, alt: coord.alt, coordSystem: 'wgs84' }
      : { lat: coord.lat, lon: coord.lon, coordSystem: 'wgs84' };
  }
  const gcj = wgs84ToGcj02(coord);
  return gcj.alt !== undefined
    ? { lat: gcj.lat, lon: gcj.lon, alt: gcj.alt, coordSystem: 'gcj02' }
    : { lat: gcj.lat, lon: gcj.lon, coordSystem: 'gcj02' };
}

/**
 * Haversine 球面距离（米）。
 */
export function haversineDistanceMeters(a: Wgs84Coord, b: Wgs84Coord): number {
  const dLat = (b.lat - a.lat) * DEG_TO_RAD;
  const dLon = (b.lon - a.lon) * DEG_TO_RAD;
  const lat1 = a.lat * DEG_TO_RAD;
  const lat2 = b.lat * DEG_TO_RAD;
  const sinDLat = Math.sin(dLat / 2);
  const sinDLon = Math.sin(dLon / 2);
  const h =
    sinDLat * sinDLat + Math.cos(lat1) * Math.cos(lat2) * sinDLon * sinDLon;
  const clamped = Math.min(1, Math.max(0, h));
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.sqrt(clamped));
}

/**
 * Haversine 球面距离（千米）。
 */
export function haversineDistanceKm(a: Wgs84Coord, b: Wgs84Coord): number {
  return (haversineDistanceMeters(a, b) / EARTH_RADIUS_METERS) * EARTH_RADIUS_KM;
}

/**
 * 计算两点间的地面平均速度（km/h）。
 * 距离为 0 或 deltaMs < 0 返回 0；时间间隔为 0 且距离 > 0 返回 Infinity。
 */
export function computeGroundSpeedKmh(
  a: Wgs84Coord,
  b: Wgs84Coord,
  deltaMs: number,
): number {
  if (!Number.isFinite(deltaMs) || deltaMs < 0) {
    return 0;
  }
  const distKm = haversineDistanceKm(a, b);
  if (distKm <= 0) {
    return 0;
  }
  if (deltaMs === 0) {
    return Number.POSITIVE_INFINITY;
  }
  return distKm / (deltaMs / 3_600_000);
}

/**
 * 计算从 a 指向 b 的球面初始方位角（0..360°，正北为 0，顺时针）。
 */
export function computeBearingDeg(a: Wgs84Coord, b: Wgs84Coord): number {
  const lat1 = a.lat * DEG_TO_RAD;
  const lat2 = b.lat * DEG_TO_RAD;
  const dLon = (b.lon - a.lon) * DEG_TO_RAD;
  const y = Math.sin(dLon) * Math.cos(lat2);
  const x =
    Math.cos(lat1) * Math.sin(lat2) -
    Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
  const bearing = Math.atan2(y, x) * RAD_TO_DEG;
  return (bearing + 360) % 360;
}

/**
 * 球面线性插值（SLERP），alpha ∈ [0, 1]。
 * 对重合或极近点退化为线性插值避免零除。
 */
export function slerpWgs84(
  a: Wgs84Coord,
  b: Wgs84Coord,
  alpha: number,
): Wgs84Coord {
  const t = Math.min(1, Math.max(0, Number.isFinite(alpha) ? alpha : 0));
  const interpolateAlt = (): number | undefined => {
    if (a.alt !== undefined && b.alt !== undefined) {
      return a.alt + (b.alt - a.alt) * t;
    }
    return t < 0.5 ? a.alt : b.alt;
  };
  if (t === 0) {
    return a.alt !== undefined ? { lat: a.lat, lon: a.lon, alt: a.alt } : { lat: a.lat, lon: a.lon };
  }
  if (t === 1) {
    return b.alt !== undefined ? { lat: b.lat, lon: b.lon, alt: b.alt } : { lat: b.lat, lon: b.lon };
  }

  const lat1 = a.lat * DEG_TO_RAD;
  const lon1 = a.lon * DEG_TO_RAD;
  const lat2 = b.lat * DEG_TO_RAD;
  const lon2 = b.lon * DEG_TO_RAD;

  const ax = Math.cos(lat1) * Math.cos(lon1);
  const ay = Math.cos(lat1) * Math.sin(lon1);
  const az = Math.sin(lat1);
  const bx = Math.cos(lat2) * Math.cos(lon2);
  const by = Math.cos(lat2) * Math.sin(lon2);
  const bz = Math.sin(lat2);

  const dot = Math.min(1, Math.max(-1, ax * bx + ay * by + az * bz));
  const omega = Math.acos(dot);

  let lat: number;
  let lon: number;
  if (omega < 1e-8) {
    lat = a.lat + (b.lat - a.lat) * t;
    lon = a.lon + (b.lon - a.lon) * t;
  } else {
    const sinOmega = Math.sin(omega);
    const w1 = Math.sin((1 - t) * omega) / sinOmega;
    const w2 = Math.sin(t * omega) / sinOmega;
    const x = w1 * ax + w2 * bx;
    const y = w1 * ay + w2 * by;
    const z = w1 * az + w2 * bz;
    lat = Math.atan2(z, Math.hypot(x, y)) * RAD_TO_DEG;
    lon = Math.atan2(y, x) * RAD_TO_DEG;
  }

  const alt = interpolateAlt();
  return alt !== undefined ? { lat, lon, alt } : { lat, lon };
}

/**
 * 沿地球大圆弧采样 steps + 1 个航点（含首尾）。
 */
export function sampleGreatCircleArc(
  a: Wgs84Coord,
  b: Wgs84Coord,
  steps = 24,
): Wgs84Coord[] {
  const safeSteps = Math.max(1, Math.floor(Number.isFinite(steps) ? steps : 24));
  const points: Wgs84Coord[] = [];
  for (let i = 0; i <= safeSteps; i += 1) {
    points.push(slerpWgs84(a, b, i / safeSteps));
  }
  return points;
}

/**
 * 计算坐标集合的视口包围盒与建议跨度（处理跨越 ±180° 日界线情况）。
 */
export function computeBoundingRegion(
  coords: readonly Wgs84Coord[],
): MapViewportRegion {
  if (coords.length === 0) {
    return {
      centerLat: 35.0,
      centerLon: 105.0,
      spanMeters: 4_000_000,
      latDelta: 36,
      lonDelta: 50,
    };
  }
  if (coords.length === 1) {
    return {
      centerLat: coords[0].lat,
      centerLon: coords[0].lon,
      spanMeters: 1_200,
      latDelta: 0.012,
      lonDelta: 0.012,
    };
  }

  let minLat = coords[0].lat;
  let maxLat = coords[0].lat;
  let minLonDirect = coords[0].lon;
  let maxLonDirect = coords[0].lon;
  const shiftedLons: number[] = [];

  for (const c of coords) {
    if (c.lat < minLat) minLat = c.lat;
    if (c.lat > maxLat) maxLat = c.lat;
    if (c.lon < minLonDirect) minLonDirect = c.lon;
    if (c.lon > maxLonDirect) maxLonDirect = c.lon;
    shiftedLons.push(c.lon < 0 ? c.lon + 360 : c.lon);
  }

  const directLonSpan = maxLonDirect - minLonDirect;
  const minLonShifted = Math.min(...shiftedLons);
  const maxLonShifted = Math.max(...shiftedLons);
  const wrappedLonSpan = maxLonShifted - minLonShifted;

  let centerLon: number;
  let lonDelta: number;
  if (wrappedLonSpan < directLonSpan) {
    lonDelta = wrappedLonSpan;
    const rawCenter = (minLonShifted + maxLonShifted) / 2;
    centerLon = rawCenter > 180 ? rawCenter - 360 : rawCenter;
  } else {
    lonDelta = directLonSpan;
    centerLon = (minLonDirect + maxLonDirect) / 2;
  }

  const centerLat = (minLat + maxLat) / 2;
  const latDelta = maxLat - minLat;

  const nsMeters = haversineDistanceMeters(
    { lat: minLat, lon: centerLon },
    { lat: maxLat, lon: centerLon },
  );
  const ewMeters = haversineDistanceMeters(
    { lat: centerLat, lon: centerLon - lonDelta / 2 },
    { lat: centerLat, lon: centerLon + lonDelta / 2 },
  );
  const spanMeters = Math.max(500, Math.hypot(nsMeters, ewMeters) * 1.25);

  return {
    centerLat,
    centerLon,
    spanMeters,
    latDelta: Math.max(0.005, latDelta * 1.25),
    lonDelta: Math.max(0.005, lonDelta * 1.25),
  };
}
