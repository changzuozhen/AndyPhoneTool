/**
 * 相册时空巡游（Photo Map Tour）拍摄时刻叙事格式化与地理位置层级清洗纯函数工具集。
 * 零 React Native / Expo / 原生模块依赖，仅包含公开城市中心坐标用于无离线逆地理结果时的方位兜底。
 */
import { computeBearingDeg, haversineDistanceKm } from './coords.ts';
import type { GeoTourPoint, StayNode, Wgs84Coord } from './types.ts';

const DEFAULT_CST_OFFSET_MS = 8 * 3_600_000;
const WEEKDAYS_ZH = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;
const COMPASS_8_ZH = [
  '北部',
  '东北',
  '东部',
  '东南',
  '南部',
  '西南',
  '西部',
  '西北',
] as const;

const RAW_MEDIA_EXT_RE =
  /\.(?:heic|heif|jpe?g|png|webp|gif|tiff?|arw|cr2|cr3|nef|dng|raf|rw2|orf|pef|srw|mov|mp4|m4v|avi|mkv)$/i;
const INTERNAL_STAY_ID_RE = /^stay-\d+$/i;
const TZ_OFFSET_RE = /^([+-])(\d{2}):?(\d{2})$/;

/** 仅收录公开城市中心坐标与覆盖半径，用于未完成逆地理编码时的即时可读方位兜底 */
const PUBLIC_CITY_ATLAS: ReadonlyArray<{
  name: string;
  center: Wgs84Coord;
  radiusKm: number;
}> = [
  { name: '北京', center: { lat: 39.9042, lon: 116.4074 }, radiusKm: 80 },
  { name: '上海', center: { lat: 31.2304, lon: 121.4737 }, radiusKm: 65 },
  { name: '杭州', center: { lat: 30.2741, lon: 120.1551 }, radiusKm: 65 },
  { name: '广州', center: { lat: 23.1291, lon: 113.2644 }, radiusKm: 65 },
  { name: '深圳', center: { lat: 22.5431, lon: 114.0579 }, radiusKm: 55 },
  { name: '成都', center: { lat: 30.5728, lon: 104.0668 }, radiusKm: 70 },
  { name: '重庆', center: { lat: 29.563, lon: 106.5516 }, radiusKm: 75 },
  { name: '南京', center: { lat: 32.0603, lon: 118.7969 }, radiusKm: 60 },
  { name: '苏州', center: { lat: 31.2989, lon: 120.5853 }, radiusKm: 55 },
  { name: '武汉', center: { lat: 30.5928, lon: 114.3055 }, radiusKm: 65 },
  { name: '西安', center: { lat: 34.3416, lon: 108.9398 }, radiusKm: 65 },
  { name: '天津', center: { lat: 39.0842, lon: 117.201 }, radiusKm: 65 },
  { name: '青岛', center: { lat: 36.0671, lon: 120.3826 }, radiusKm: 60 },
  { name: '厦门', center: { lat: 24.4798, lon: 118.0894 }, radiusKm: 50 },
  { name: '长沙', center: { lat: 28.2282, lon: 112.9388 }, radiusKm: 60 },
  { name: '郑州', center: { lat: 34.7466, lon: 113.6253 }, radiusKm: 60 },
  { name: '合肥', center: { lat: 31.8206, lon: 117.2272 }, radiusKm: 60 },
  { name: '宁波', center: { lat: 29.8683, lon: 121.544 }, radiusKm: 55 },
  { name: '无锡', center: { lat: 31.4912, lon: 120.3119 }, radiusKm: 50 },
  { name: '福州', center: { lat: 26.0745, lon: 119.2965 }, radiusKm: 55 },
  { name: '昆明', center: { lat: 24.8801, lon: 102.8329 }, radiusKm: 65 },
  { name: '贵阳', center: { lat: 26.6477, lon: 106.6302 }, radiusKm: 55 },
  { name: '三亚', center: { lat: 18.2528, lon: 109.5119 }, radiusKm: 55 },
  { name: '海口', center: { lat: 20.044, lon: 110.1983 }, radiusKm: 50 },
  { name: '哈尔滨', center: { lat: 45.8038, lon: 126.5349 }, radiusKm: 65 },
  { name: '沈阳', center: { lat: 41.8057, lon: 123.4315 }, radiusKm: 60 },
  { name: '大连', center: { lat: 38.914, lon: 121.6147 }, radiusKm: 60 },
  { name: '乌鲁木齐', center: { lat: 43.8256, lon: 87.6168 }, radiusKm: 70 },
  { name: '拉萨', center: { lat: 29.6525, lon: 91.1322 }, radiusKm: 60 },
  { name: '丽江', center: { lat: 26.855, lon: 100.2277 }, radiusKm: 55 },
  { name: '大理', center: { lat: 25.6065, lon: 100.2676 }, radiusKm: 55 },
  { name: '香港', center: { lat: 22.3193, lon: 114.1694 }, radiusKm: 40 },
  { name: '澳门', center: { lat: 22.1987, lon: 113.5439 }, radiusKm: 25 },
  { name: '台北', center: { lat: 25.033, lon: 121.5654 }, radiusKm: 45 },
  { name: '东京', center: { lat: 35.6762, lon: 139.6503 }, radiusKm: 65 },
  { name: '大阪', center: { lat: 34.6937, lon: 135.5023 }, radiusKm: 55 },
  { name: '京都', center: { lat: 35.0116, lon: 135.7681 }, radiusKm: 45 },
  { name: '首尔', center: { lat: 37.5665, lon: 126.978 }, radiusKm: 55 },
  { name: '新加坡', center: { lat: 1.3521, lon: 103.8198 }, radiusKm: 40 },
  { name: '曼谷', center: { lat: 13.7563, lon: 100.5018 }, radiusKm: 60 },
  { name: '巴黎', center: { lat: 48.8566, lon: 2.3522 }, radiusKm: 55 },
  { name: '伦敦', center: { lat: 51.5072, lon: -0.1276 }, radiusKm: 60 },
  { name: '纽约', center: { lat: 40.7128, lon: -74.006 }, radiusKm: 65 },
  { name: '悉尼', center: { lat: -33.8688, lon: 151.2093 }, radiusKm: 60 },
];

export interface RichTourMoment {
  dateWithWeekday: string;
  periodLabel: string;
  hm: string;
  compactStamp: string;
  cardStamp: string;
  fullNarrative: string;
}

export interface PlaceHierarchyResult {
  city: string;
  shortPlace: string;
  fullPlace: string;
}

function parseTzOffsetMs(exifTzOffset?: string): number {
  if (!exifTzOffset) return DEFAULT_CST_OFFSET_MS;
  const trimmed = exifTzOffset.trim();
  if (trimmed === 'Z' || trimmed === 'z') return 0;
  const match = TZ_OFFSET_RE.exec(trimmed);
  if (!match) return DEFAULT_CST_OFFSET_MS;
  const sign = match[1] === '-' ? -1 : 1;
  const hours = Number(match[2]);
  const mins = Number(match[3]);
  if (!Number.isFinite(hours) || !Number.isFinite(mins) || hours > 14 || mins >= 60) {
    return DEFAULT_CST_OFFSET_MS;
  }
  return sign * (hours * 60 + mins) * 60_000;
}

function resolvePeriodLabel(hour24: number): string {
  if (hour24 < 5) return '凌晨';
  if (hour24 < 8) return '清晨';
  if (hour24 < 12) return '上午';
  if (hour24 < 14) return '中午';
  if (hour24 < 17) return '下午';
  if (hour24 < 19) return '傍晚';
  return '夜晚';
}

/**
 * 将时间戳格式化为多层级可读拍摄时刻（年月日+星期+时段+时分）。
 */
export function formatRichTourMoment(
  timestampMs: number,
  exifTzOffset?: string,
): RichTourMoment {
  if (!Number.isFinite(timestampMs) || timestampMs <= 0) {
    return {
      dateWithWeekday: '--',
      periodLabel: '',
      hm: '--:--',
      compactStamp: '--:--',
      cardStamp: '--:--',
      fullNarrative: '时间待解析',
    };
  }
  const offsetMs = parseTzOffsetMs(exifTzOffset);
  const d = new Date(timestampMs + offsetMs);
  const year = d.getUTCFullYear();
  const month = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  const weekday = WEEKDAYS_ZH[d.getUTCDay()] ?? '';
  const hour24 = d.getUTCHours();
  const hh = String(hour24).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  const hm = `${hh}:${mm}`;
  const periodLabel = resolvePeriodLabel(hour24);
  const dateWithWeekday = `${year}-${month}-${day} ${weekday}`;
  const compactStamp = `${year}-${month}-${day} ${hm}`;
  const cardStamp = `${month}-${day} ${weekday} ${hm}`;
  const fullNarrative = `${dateWithWeekday} · ${periodLabel} ${hm}`;

  return {
    dateWithWeekday,
    periodLabel,
    hm,
    compactStamp,
    cardStamp,
    fullNarrative,
  };
}

/**
 * 格式化巡游播放时钟（00:38 / 01:52 / 1:05:12）。
 */
export function formatPlaybackClock(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '00:00';
  const totalSec = Math.max(0, Math.round(ms / 1000));
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hours > 0) {
    return `${hours}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/**
 * 格式化停留点耗时与照片张数摘要。
 */
export function formatStayDurationSummary(
  startMs: number,
  endMs: number,
  pointCount: number,
): string {
  const safeCount = Math.max(0, Math.floor(pointCount));
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    return safeCount > 1 ? `本站 ${safeCount} 张` : '单张抓拍';
  }
  const spanMins = Math.round((endMs - startMs) / 60_000);
  if (spanMins < 2) {
    return safeCount > 1 ? `本站 ${safeCount} 张` : '单张抓拍';
  }
  const durLabel =
    spanMins < 60 ? `停留 ${spanMins} 分钟` : `停留 ${Number((spanMins / 60).toFixed(1))} 小时`;
  return safeCount > 0 ? `${safeCount} 张 · ${durLabel}` : durLabel;
}

/**
 * 识别内部占位 ID（如 `stay-37`）与原始图像/视频文件名，禁止暴露为用户可见地名。
 */
export function isRawFallbackNoise(label?: string): boolean {
  if (!label) return true;
  const trimmed = label.trim();
  if (!trimmed) return true;
  if (INTERNAL_STAY_ID_RE.test(trimmed)) return true;
  if (RAW_MEDIA_EXT_RE.test(trimmed)) return true;
  if (trimmed === '未知地点' || trimmed === '未命名') return true;
  return false;
}

function normalizeCityToken(raw?: string): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  if (!trimmed || isRawFallbackNoise(trimmed)) return '';
  return trimmed.replace(/(?:特别行政区|自治区|市)$/u, '').trim() || trimmed;
}

function pushUniqueToken(list: string[], candidate?: string): void {
  if (!candidate) return;
  const cleaned = candidate.trim();
  if (!cleaned || isRawFallbackNoise(cleaned)) return;
  for (const existing of list) {
    if (existing === cleaned || existing.includes(cleaned)) return;
  }
  list.push(cleaned);
}

/**
 * 清洗并拼装城市/区县/街道/地标多层地理名称，确保紧凑短名与完整文本均不冗余。
 */
export function composePlaceHierarchy(parts: {
  city?: string;
  district?: string;
  street?: string;
  poi?: string;
}): PlaceHierarchyResult {
  const city = normalizeCityToken(parts.city);
  const district = parts.district?.trim() && !isRawFallbackNoise(parts.district) ? parts.district.trim() : '';
  const street = parts.street?.trim() && !isRawFallbackNoise(parts.street) ? parts.street.trim() : '';
  const poi = parts.poi?.trim() && !isRawFallbackNoise(parts.poi) ? parts.poi.trim() : '';

  const fullTokens: string[] = [];
  pushUniqueToken(fullTokens, city);
  pushUniqueToken(fullTokens, district);
  pushUniqueToken(fullTokens, street);
  pushUniqueToken(fullTokens, poi);
  const fullPlace = fullTokens.join(' · ') || '旅途停留点';

  const shortTokens: string[] = [];
  if (district && poi) {
    pushUniqueToken(shortTokens, district);
    pushUniqueToken(shortTokens, poi);
  } else if (district && street) {
    pushUniqueToken(shortTokens, district);
    pushUniqueToken(shortTokens, street);
  } else if (city && (poi || street || district)) {
    pushUniqueToken(shortTokens, city);
    pushUniqueToken(shortTokens, poi || street || district);
  } else {
    pushUniqueToken(shortTokens, poi || street || district || city);
  }
  const shortPlace = shortTokens.join(' · ') || fullPlace;

  return {
    city: city || district || '旅途地点',
    shortPlace,
    fullPlace,
  };
}

function estimateOfflineCitySector(coord: Wgs84Coord): PlaceHierarchyResult {
  let bestCity: (typeof PUBLIC_CITY_ATLAS)[number] | null = null;
  let bestDistKm = Number.POSITIVE_INFINITY;
  for (const entry of PUBLIC_CITY_ATLAS) {
    const dist = haversineDistanceKm(entry.center, coord);
    if (dist <= entry.radiusKm * 1.25 && dist < bestDistKm) {
      bestDistKm = dist;
      bestCity = entry;
    }
  }
  if (bestCity) {
    if (bestDistKm <= 3.5) {
      const label = `${bestCity.name} · 中心城区`;
      return { city: bestCity.name, shortPlace: label, fullPlace: label };
    }
    const bearing = computeBearingDeg(bestCity.center, coord);
    const sectorIdx = Math.round(bearing / 45) % 8;
    const dir = COMPASS_8_ZH[sectorIdx] ?? '周边';
    const label = `${bestCity.name} · ${dir}城区`;
    return { city: bestCity.name, shortPlace: label, fullPlace: label };
  }

  const ns = coord.lat >= 0 ? '北纬' : '南纬';
  const ew = coord.lon >= 0 ? '东经' : '西经';
  const latStr = Math.abs(coord.lat).toFixed(2);
  const lonStr = Math.abs(coord.lon).toFixed(2);
  return {
    city: '旅途足迹',
    shortPlace: `${latStr}°, ${lonStr}°`,
    fullPlace: `${ns} ${latStr}° · ${ew} ${lonStr}°`,
  };
}

/**
 * 统一解析照片或停留点的高可读地理文案（绝不回退到 stay-ID 或图片文件名）。
 */
export function resolveReadableLocation(params: {
  point?: Pick<GeoTourPoint, 'placeLabel' | 'cityLabel' | 'wgs84'> | null;
  stay?: Pick<StayNode, 'placeLabel' | 'cityLabel' | 'centerWgs84'> | null;
}): PlaceHierarchyResult {
  const { point, stay } = params;
  const rawPlace = !isRawFallbackNoise(point?.placeLabel)
    ? point!.placeLabel!.trim()
    : !isRawFallbackNoise(stay?.placeLabel)
      ? stay!.placeLabel!.trim()
      : '';
  const rawCity = !isRawFallbackNoise(point?.cityLabel)
    ? normalizeCityToken(point!.cityLabel)
    : !isRawFallbackNoise(stay?.cityLabel)
      ? normalizeCityToken(stay!.cityLabel)
      : '';

  if (rawPlace) {
    const city = rawCity || rawPlace;
    const fullPlace =
      rawCity && !rawPlace.includes(rawCity) ? `${rawCity} · ${rawPlace}` : rawPlace;
    return { city, shortPlace: rawPlace, fullPlace };
  }

  const coord = point?.wgs84 ?? stay?.centerWgs84;
  if (coord) {
    const offline = estimateOfflineCitySector(coord);
    if (rawCity && !offline.fullPlace.includes(rawCity)) {
      return {
        city: rawCity,
        shortPlace: `${rawCity} · 城区`,
        fullPlace: `${rawCity} · ${offline.fullPlace}`,
      };
    }
    return offline;
  }

  if (rawCity) {
    return {
      city: rawCity,
      shortPlace: `${rawCity} · 旅途停留`,
      fullPlace: `${rawCity} · 旅途停留`,
    };
  }

  return {
    city: '未知区域',
    shortPlace: '旅途停留点',
    fullPlace: '无地理位置描述',
  };
}
