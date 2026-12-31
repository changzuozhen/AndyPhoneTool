/**
 * 相册滑卡整理（/tools/photo-cull）EXIF / GPS / 拍摄参数归一化与 LRU 缓存。
 * 保持纯 TypeScript 且零无扩展名相对运行时导入，以兼容 Expo Metro 与 `node --test`。
 */

import type { PhotoSourceKind, SynologyGroupFileMember } from './types';

export interface MetadataAssetSummary {
  id: string;
  source: PhotoSourceKind;
  mediaType: 'photo' | 'video';
  filename: string;
  width: number;
  height: number;
  createdAt: number;
  fileSize: number;
  fileSizeEstimated?: boolean;
  durationSec?: number;
  isScreenshot?: boolean;
  groupStem?: string;
  sidecarBadges?: string[];
  synologyFiles?: SynologyGroupFileMember[];
  rating?: number;
  burstIndex?: number;
  burstTotal?: number;
  subtitle?: string;
}

export interface SynologyItemMetadataRaw {
  exif?: Record<string, unknown> | null;
  gps?: {
    latitude?: number | string | null;
    longitude?: number | string | null;
    altitude?: number | string | null;
  } | null;
  address?: Record<string, unknown> | null;
  video_meta?: Record<string, unknown> | null;
  orientation?: number | null;
  resolution?: { width?: number; height?: number } | null;
}

export interface NormalizedPhotoMetadata {
  assetId: string;
  hasCameraExif: boolean;
  camera: {
    make?: string;
    model?: string;
    cameraDisplay?: string;
    lensModel?: string;
    software?: string;
  };
  exposure: {
    focalLengthMm?: number;
    focalLength35mm?: number;
    focalDisplay?: string;
    focalCategoryLabel?: string;
    fNumber?: number;
    apertureDisplay?: string;
    exposureTimeSec?: number;
    shutterDisplay?: string;
    iso?: number;
    isoDisplay?: string;
    exposureBiasEv?: number;
    evDisplay?: string;
    flashLabel?: string;
    meteringLabel?: string;
    whiteBalanceLabel?: string;
    colorSpaceLabel?: string;
  };
  diagnostics: {
    slowShutterWarning: string | null;
    highIsoWarning: string | null;
    lightPeriodLabel: string;
  };
  captureTime: {
    timestampMs: number;
    fullLocalDisplay: string;
    timezoneOffset?: string;
    relativeDisplay: string;
  };
  location: {
    hasCoordinates: boolean;
    latitude?: number;
    longitude?: number;
    altitudeMeters?: number;
    decimalDisplay?: string;
    dmsDisplay?: string;
    altitudeDisplay?: string;
    placeDisplay?: string;
    appleMapsUrl?: string;
    androidGeoUrl?: string;
    webMapUrl?: string;
  };
  specs: {
    dimensionsDisplay: string;
    megapixelsDisplay?: string;
    aspectRatioDisplay?: string;
    orientationLabel: string;
    fileSizeDisplay: string;
    formatBadge: string;
    burstDisplay?: string;
    sidecarFiles?: Array<{ filename: string; sizeDisplay: string }>;
    videoSpecDisplay?: string;
  };
  compactHudLine: string;
}

const WEEKDAY_LABELS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;

const RAW_EXTENSIONS = new Set([
  'ARW',
  'CR2',
  'CR3',
  'NEF',
  'DNG',
  'RAF',
  'ORF',
  'RW2',
  'PEF',
  'SRW',
]);

const RASTER_COMPANION_EXTENSIONS = new Set(['JPG', 'JPEG', 'HEIC', 'HEIF']);

const KNOWN_ASPECT_RATIOS: ReadonlyArray<{ ratio: number; label: string }> = [
  { ratio: 1, label: '1:1' },
  { ratio: 5 / 4, label: '5:4' },
  { ratio: 4 / 5, label: '4:5' },
  { ratio: 4 / 3, label: '4:3' },
  { ratio: 3 / 4, label: '3:4' },
  { ratio: 3 / 2, label: '3:2' },
  { ratio: 2 / 3, label: '2:3' },
  { ratio: 16 / 10, label: '16:10' },
  { ratio: 10 / 16, label: '10:16' },
  { ratio: 16 / 9, label: '16:9' },
  { ratio: 9 / 16, label: '9:16' },
  { ratio: 19.5 / 9, label: '19.5:9' },
  { ratio: 9 / 19.5, label: '9:19.5' },
  { ratio: 21 / 9, label: '21:9' },
  { ratio: 9 / 21, label: '9:21' },
];

const SYNOLOGY_ADDRESS_KEYS = [
  'country',
  'state',
  'city',
  'town',
  'district',
  'route',
  'landmark',
] as const;

const DEFAULT_LRU_MAX_ENTRIES = 128;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function getNestedDict(
  root: Record<string, unknown> | null | undefined,
  key: string,
): Record<string, unknown> | null {
  if (!root) return null;
  const direct = root[key];
  if (isRecord(direct)) return direct;
  const targetLower = key.toLowerCase();
  for (const [k, v] of Object.entries(root)) {
    if (k.toLowerCase() === targetLower && isRecord(v)) {
      return v;
    }
  }
  return null;
}

function getTagFromDict(
  dict: Record<string, unknown> | null | undefined,
  keys: readonly string[],
): unknown {
  if (!dict) return undefined;
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(dict, key) && dict[key] !== undefined && dict[key] !== null) {
      return dict[key];
    }
  }
  const lowerMap = new Map<string, unknown>();
  for (const [k, v] of Object.entries(dict)) {
    if (v !== undefined && v !== null && !lowerMap.has(k.toLowerCase())) {
      lowerMap.set(k.toLowerCase(), v);
    }
  }
  for (const key of keys) {
    const found = lowerMap.get(key.toLowerCase());
    if (found !== undefined && found !== null) {
      return found;
    }
  }
  return undefined;
}

function pickTag(
  dicts: ReadonlyArray<Record<string, unknown> | null | undefined>,
  keys: readonly string[],
): unknown {
  for (const dict of dicts) {
    const value = getTagFromDict(dict, keys);
    if (value !== undefined && value !== null) {
      if (typeof value === 'string' && value.trim() === '') {
        continue;
      }
      return value;
    }
  }
  return undefined;
}

function parseNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.toLowerCase() === 'null' || trimmed.toLowerCase() === 'undefined') {
    return undefined;
  }
  return trimmed;
}

function parseNumericOrRational(raw: unknown): number | undefined {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? raw : undefined;
  }
  if (Array.isArray(raw)) {
    for (const item of raw) {
      const parsed = parseNumericOrRational(item);
      if (parsed !== undefined) return parsed;
    }
    return undefined;
  }
  if (typeof raw !== 'string') {
    return undefined;
  }
  const trimmed = raw.trim();
  if (!trimmed) return undefined;

  const rationalMatch = /^([+-]?\d+(?:\.\d+)?)\s*\/\s*([+-]?\d+(?:\.\d+)?)$/.exec(trimmed);
  if (rationalMatch) {
    const num = Number(rationalMatch[1]);
    const den = Number(rationalMatch[2]);
    if (Number.isFinite(num) && Number.isFinite(den) && den !== 0) {
      const quotient = num / den;
      return Number.isFinite(quotient) ? quotient : undefined;
    }
    return undefined;
  }

  const normalized = trimmed.replace(/,/g, '');
  if (/^[+-]?\d+(?:\.\d+)?$/.test(normalized)) {
    const num = Number(normalized);
    return Number.isFinite(num) ? num : undefined;
  }
  return undefined;
}

function parseAperture(raw: unknown): number | undefined {
  if (typeof raw === 'string') {
    const cleaned = raw.trim().replace(/^[fƒF]\s*\/?\s*/, '');
    const parsed = parseNumericOrRational(cleaned);
    return parsed !== undefined && parsed > 0 ? parsed : undefined;
  }
  const parsed = parseNumericOrRational(raw);
  return parsed !== undefined && parsed > 0 ? parsed : undefined;
}

function parseExposureTime(raw: unknown): number | undefined {
  if (typeof raw === 'string') {
    const cleaned = raw
      .trim()
      .replace(/\s*(?:sec(?:onds?)?|s|秒)\s*$/i, '');
    const parsed = parseNumericOrRational(cleaned);
    return parsed !== undefined && parsed > 0 ? parsed : undefined;
  }
  const parsed = parseNumericOrRational(raw);
  return parsed !== undefined && parsed > 0 ? parsed : undefined;
}

function parseFocalLength(raw: unknown): number | undefined {
  if (typeof raw === 'string') {
    const cleaned = raw.trim().replace(/\s*mm\s*$/i, '');
    const parsed = parseNumericOrRational(cleaned);
    return parsed !== undefined && parsed > 0 ? parsed : undefined;
  }
  const parsed = parseNumericOrRational(raw);
  return parsed !== undefined && parsed > 0 ? parsed : undefined;
}

function parseIso(raw: unknown): number | undefined {
  if (Array.isArray(raw)) {
    for (const item of raw) {
      const parsed = parseIso(item);
      if (parsed !== undefined) return parsed;
    }
    return undefined;
  }
  if (typeof raw === 'string') {
    const cleaned = raw.trim().replace(/^iso\s*/i, '');
    const parsed = parseNumericOrRational(cleaned);
    return parsed !== undefined && parsed > 0 ? Math.round(parsed) : undefined;
  }
  const parsed = parseNumericOrRational(raw);
  return parsed !== undefined && parsed > 0 ? Math.round(parsed) : undefined;
}

function parseExposureBias(raw: unknown): number | undefined {
  if (typeof raw === 'string') {
    const cleaned = raw.trim().replace(/\s*ev\s*$/i, '');
    return parseNumericOrRational(cleaned);
  }
  return parseNumericOrRational(raw);
}

function parseCoordinate(raw: unknown, ref: unknown, maxAbs: number): number | undefined {
  let value: number | undefined;

  if (Array.isArray(raw) && raw.length >= 2) {
    const deg = parseNumericOrRational(raw[0]);
    const min = parseNumericOrRational(raw[1]);
    const sec = raw.length >= 3 ? (parseNumericOrRational(raw[2]) ?? 0) : 0;
    if (deg !== undefined && min !== undefined && Number.isFinite(sec)) {
      const sign = deg < 0 ? -1 : 1;
      value = sign * (Math.abs(deg) + Math.abs(min) / 60 + Math.abs(sec) / 3600);
    }
  } else if (typeof raw === 'string') {
    const trimmed = raw.trim();
    // Android EXIF DMS string e.g. "30/1,14/1,4200/100"
    if (trimmed.includes(',')) {
      const parts = trimmed.split(',').map((p) => parseNumericOrRational(p.trim()));
      if (parts.length >= 2 && parts[0] !== undefined && parts[1] !== undefined) {
        const sec = parts[2] ?? 0;
        const sign = parts[0] < 0 ? -1 : 1;
        value = sign * (Math.abs(parts[0]) + Math.abs(parts[1]) / 60 + Math.abs(sec) / 3600);
      }
    } else {
      const hemisphereMatch = /\s*([NSEW])$/i.exec(trimmed);
      const numericPart = hemisphereMatch ? trimmed.slice(0, hemisphereMatch.index).trim() : trimmed;
      value = parseNumericOrRational(numericPart);
      if (value !== undefined && hemisphereMatch) {
        const h = hemisphereMatch[1].toUpperCase();
        if (h === 'S' || h === 'W') value = -Math.abs(value);
        if (h === 'N' || h === 'E') value = Math.abs(value);
      }
    }
  } else {
    value = parseNumericOrRational(raw);
  }

  if (value === undefined || !Number.isFinite(value) || Math.abs(value) > maxAbs) {
    return undefined;
  }

  if (typeof ref === 'string') {
    const normalizedRef = ref.trim().toUpperCase();
    if (normalizedRef === 'S' || normalizedRef === 'W') {
      value = -Math.abs(value);
    } else if (normalizedRef === 'N' || normalizedRef === 'E') {
      value = Math.abs(value);
    }
  }

  return Object.is(value, -0) ? 0 : value;
}

function parseAltitude(raw: unknown, ref: unknown): number | undefined {
  let value: number | undefined;
  if (typeof raw === 'string') {
    const cleaned = raw.trim().replace(/\s*(?:m|meters?)\s*$/i, '');
    value = parseNumericOrRational(cleaned);
  } else {
    value = parseNumericOrRational(raw);
  }
  if (value === undefined || !Number.isFinite(value)) return undefined;

  if (ref === 1 || ref === '1' || (typeof ref === 'string' && /below/i.test(ref))) {
    value = -Math.abs(value);
  }
  return Object.is(value, -0) ? 0 : value;
}

function formatCleanNumber(value: number, maxDecimals: number): string {
  const fixed = value.toFixed(maxDecimals);
  return maxDecimals > 0 ? fixed.replace(/\.?0+$/, '') : fixed;
}

function deduplicateCameraDisplay(
  make: string | undefined,
  model: string | undefined,
  fallbackCamera: string | undefined,
): string | undefined {
  const cleanMake = make?.trim();
  const cleanModel = model?.trim();
  const cleanFallback = fallbackCamera?.trim();

  if (cleanMake && cleanModel) {
    const makeLower = cleanMake.toLowerCase();
    const modelLower = cleanModel.toLowerCase();
    if (modelLower.startsWith(makeLower)) {
      return cleanModel;
    }
    const firstWord = makeLower.split(/\s+/)[0];
    if (firstWord && firstWord.length >= 3 && modelLower.startsWith(`${firstWord} `)) {
      return cleanModel;
    }
    return `${cleanMake} ${cleanModel}`;
  }
  if (cleanModel) return cleanModel;
  if (cleanFallback) return cleanFallback;
  if (cleanMake) return cleanMake;
  return undefined;
}

function formatFocalDisplay(
  focalLengthMm: number | undefined,
  focalLength35mm: number | undefined,
): string | undefined {
  if (focalLengthMm !== undefined && focalLength35mm !== undefined) {
    const mmStr = formatCleanNumber(focalLengthMm, 1);
    const eqStr = formatCleanNumber(focalLength35mm, 0);
    if (Math.abs(focalLength35mm - focalLengthMm) >= 1) {
      return `${mmStr}mm (等效 ${eqStr}mm)`;
    }
    return `${mmStr}mm`;
  }
  if (focalLengthMm !== undefined) {
    return `${formatCleanNumber(focalLengthMm, 1)}mm`;
  }
  if (focalLength35mm !== undefined) {
    return `${formatCleanNumber(focalLength35mm, 0)}mm`;
  }
  return undefined;
}

function resolveFocalCategoryLabel(effectiveMm: number | undefined): string | undefined {
  if (effectiveMm === undefined || !Number.isFinite(effectiveMm) || effectiveMm <= 0) {
    return undefined;
  }
  if (effectiveMm < 20) return '<20mm 超广角';
  if (effectiveMm <= 34) return '20-34mm 广角';
  if (effectiveMm <= 58) return '35-58mm 标准人文';
  if (effectiveMm <= 135) return '59-135mm 人像中长焦';
  return '>135mm 远摄长焦';
}

function formatShutterDisplay(exposureTimeSec: number | undefined): string | undefined {
  if (exposureTimeSec === undefined || !Number.isFinite(exposureTimeSec) || exposureTimeSec <= 0) {
    return undefined;
  }
  if (exposureTimeSec >= 0.3) {
    return `${formatCleanNumber(exposureTimeSec, 1)}s`;
  }
  const denom = Math.max(1, Math.round(1 / exposureTimeSec));
  return `1/${denom}s`;
}

function formatEvDisplay(ev: number | undefined): string | undefined {
  if (ev === undefined || !Number.isFinite(ev)) return undefined;
  if (Math.abs(ev) < 0.05) return '0 EV';
  const rounded = Math.round(ev * 10) / 10;
  if (rounded === 0) return '0 EV';
  const sign = rounded > 0 ? '+' : '';
  return `${sign}${formatCleanNumber(rounded, 1)} EV`;
}

function formatFlashLabel(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    const asNum = parseNumericOrRational(trimmed);
    if (asNum === undefined) return trimmed;
    raw = asNum;
  }
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const code = Math.round(raw);
    if (code === 0) return '未闪光';
    const fired = (code & 0x01) === 1;
    const mode = (code >> 3) & 0x03;
    if (fired) {
      if (mode === 3) return '自动闪光';
      if (mode === 1) return '强制闪光';
      return '闪光灯已触发';
    }
    if (mode === 3) return '自动未闪光';
    if (mode === 2) return '强制关闭闪光';
    return '未闪光';
  }
  return undefined;
}

function formatMeteringLabel(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    const asNum = parseNumericOrRational(trimmed);
    if (asNum === undefined) return trimmed;
    raw = asNum;
  }
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    switch (Math.round(raw)) {
      case 1:
        return '平均测光';
      case 2:
        return '中央重点测光';
      case 3:
        return '点测光';
      case 4:
        return '多点测光';
      case 5:
        return '评价测光';
      case 6:
        return '局部测光';
      default:
        return '未知测光';
    }
  }
  return undefined;
}

function formatWhiteBalanceLabel(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    const asNum = parseNumericOrRational(trimmed);
    if (asNum === undefined) return trimmed;
    raw = asNum;
  }
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const code = Math.round(raw);
    if (code === 0) return '自动白平衡';
    if (code === 1) return '手动白平衡';
  }
  return undefined;
}

function formatColorSpaceLabel(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    const asNum = parseNumericOrRational(trimmed);
    if (asNum === undefined) return trimmed;
    raw = asNum;
  }
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const code = Math.round(raw);
    if (code === 1) return 'sRGB';
    if (code === 2) return 'Adobe RGB';
    if (code === 65535) return '未校准';
  }
  return undefined;
}

function normalizeTimezoneOffset(raw: unknown): { label: string; offsetMinutes: number } | undefined {
  const str = parseNonEmptyString(raw);
  if (!str) return undefined;
  if (str.toUpperCase() === 'Z') {
    return { label: '+00:00', offsetMinutes: 0 };
  }
  const match = /^([+-])(\d{2}):?(\d{2})$/.exec(str);
  if (!match) return undefined;
  const sign = match[1] === '-' ? -1 : 1;
  const hours = Number(match[2]);
  const minutes = Number(match[3]);
  if (hours > 14 || minutes > 59) return undefined;
  return {
    label: `${match[1]}${match[2]}:${match[3]}`,
    offsetMinutes: sign * (hours * 60 + minutes),
  };
}

function pad2(n: number): string {
  return String(Math.floor(Math.abs(n))).padStart(2, '0');
}

function resolveCaptureClockParts(
  timestampMs: number,
  tzOffsetMinutes: number | undefined,
): {
  year: number;
  month: number;
  day: number;
  weekday: number;
  hour: number;
  minute: number;
  second: number;
} {
  if (tzOffsetMinutes !== undefined) {
    const shifted = new Date(timestampMs + tzOffsetMinutes * 60_000);
    return {
      year: shifted.getUTCFullYear(),
      month: shifted.getUTCMonth() + 1,
      day: shifted.getUTCDate(),
      weekday: shifted.getUTCDay(),
      hour: shifted.getUTCHours(),
      minute: shifted.getUTCMinutes(),
      second: shifted.getUTCSeconds(),
    };
  }
  const d = new Date(timestampMs);
  return {
    year: d.getFullYear(),
    month: d.getMonth() + 1,
    day: d.getDate(),
    weekday: d.getDay(),
    hour: d.getHours(),
    minute: d.getMinutes(),
    second: d.getSeconds(),
  };
}

function resolveLightPeriodLabel(hour: number, minute: number): string {
  const h = hour + minute / 60;
  if ((h >= 5 && h < 7) || (h >= 17 && h < 19)) {
    return '🌅 黄金时刻';
  }
  if ((h >= 4 && h < 5) || (h >= 19 && h < 20)) {
    return '🌆 蓝调时刻';
  }
  if (h >= 7 && h < 17) {
    return '☀️ 日间';
  }
  return '🌙 夜间';
}

function formatRelativeDisplay(timestampMs: number, nowMs: number): string {
  if (!Number.isFinite(timestampMs) || timestampMs <= 0) {
    return '未知时间';
  }
  const diffMs = nowMs - timestampMs;
  if (diffMs < 60_000) {
    return '刚刚';
  }
  const minutes = Math.floor(diffMs / 60_000);
  if (minutes < 60) {
    return `${minutes} 分钟前`;
  }
  const hours = Math.floor(diffMs / 3_600_000);
  if (hours < 24) {
    return `${hours} 小时前`;
  }
  const days = Math.floor(diffMs / 86_400_000);
  if (days < 30) {
    return `${days} 天前`;
  }
  const months = Math.floor(days / 30);
  if (months < 12) {
    return `${months} 个月前`;
  }
  const years = Math.floor(days / 365);
  return `${years} 年前`;
}

function formatDmsComponent(value: number, positiveDir: string, negativeDir: string): string {
  const dir = value < 0 ? negativeDir : positiveDir;
  const abs = Math.abs(value);
  let deg = Math.floor(abs);
  const minFloat = (abs - deg) * 60;
  let min = Math.floor(minFloat);
  let sec = Math.round((minFloat - min) * 60 * 10) / 10;

  if (sec >= 60) {
    sec = 0;
    min += 1;
  }
  if (min >= 60) {
    min = 0;
    deg += 1;
  }

  const secStr = sec.toFixed(1).padStart(4, '0');
  return `${deg}°${pad2(min)}′${secStr}″${dir}`;
}

function buildPlaceDisplay(address: Record<string, unknown> | null | undefined): string | undefined {
  if (!address) return undefined;
  const parts: string[] = [];
  const seen = new Set<string>();
  for (const key of SYNOLOGY_ADDRESS_KEYS) {
    const val = parseNonEmptyString(getTagFromDict(address, [key]));
    if (!val) continue;
    const dedupeKey = val.toLowerCase();
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    parts.push(val);
  }
  return parts.length > 0 ? parts.join(' · ') : undefined;
}

function gcd(a: number, b: number): number {
  let x = Math.abs(a);
  let y = Math.abs(b);
  while (y !== 0) {
    const t = y;
    y = x % y;
    x = t;
  }
  return x || 1;
}

function formatAspectRatio(width: number, height: number): string | undefined {
  if (width <= 0 || height <= 0) return undefined;
  const ratio = width / height;
  for (const candidate of KNOWN_ASPECT_RATIOS) {
    if (Math.abs(ratio - candidate.ratio) / candidate.ratio <= 0.03) {
      return candidate.label;
    }
  }
  const divisor = gcd(Math.round(width), Math.round(height));
  const rx = Math.round(width / divisor);
  const ry = Math.round(height / divisor);
  if (rx <= 32 && ry <= 32) {
    return `${rx}:${ry}`;
  }
  return `${ratio.toFixed(2)}:1`;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(1)} MB`;
  const gb = mb / 1024;
  return `${gb.toFixed(2)} GB`;
}

function extractExtension(filename: string): string {
  const dotIdx = filename.lastIndexOf('.');
  if (dotIdx < 0 || dotIdx === filename.length - 1) return '';
  return filename.slice(dotIdx + 1).trim().toUpperCase();
}

function resolveFormatBadge(asset: MetadataAssetSummary): string {
  const files = asset.synologyFiles;
  if (files && files.length > 1) {
    let hasRaw = false;
    let hasRaster = false;
    for (const file of files) {
      const ext = extractExtension(file.filename);
      if (RAW_EXTENSIONS.has(ext)) hasRaw = true;
      if (RASTER_COMPANION_EXTENSIONS.has(ext)) hasRaster = true;
    }
    if (hasRaw && hasRaster) {
      return 'RAW+JPG';
    }
  }

  const badges = asset.sidecarBadges;
  if (badges && badges.length > 0) {
    const upper = badges.map((b) => b.trim().toUpperCase());
    if (upper.some((b) => b === 'RAW+JPG' || b === 'RAW+JPEG')) {
      return 'RAW+JPG';
    }
    const hasRawBadge = upper.some((b) => b === 'RAW' || RAW_EXTENSIONS.has(b));
    const hasJpgBadge = upper.some((b) => RASTER_COMPANION_EXTENSIONS.has(b));
    if (hasRawBadge && hasJpgBadge) {
      return 'RAW+JPG';
    }
  }

  const ext = extractExtension(asset.filename);
  if (ext === 'JPEG') return 'JPG';
  if (ext) return ext;
  return asset.mediaType === 'video' ? 'MP4' : 'JPG';
}

function formatDuration(durationSec: number): string {
  const total = Math.max(0, Math.round(durationSec));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours > 0) {
    return `${hours}:${pad2(minutes)}:${pad2(seconds)}`;
  }
  return `${minutes}:${pad2(seconds)}`;
}

function buildVideoSpecDisplay(
  asset: MetadataAssetSummary,
  videoMeta: Record<string, unknown> | null | undefined,
): string | undefined {
  if (asset.mediaType !== 'video') return undefined;
  const parts: string[] = [];
  if (typeof asset.durationSec === 'number' && Number.isFinite(asset.durationSec) && asset.durationSec > 0) {
    parts.push(formatDuration(asset.durationSec));
  }
  if (videoMeta) {
    const codec = parseNonEmptyString(getTagFromDict(videoMeta, ['codec', 'video_codec', 'Codec']));
    if (codec) parts.push(codec.toUpperCase());

    const fps = parseNumericOrRational(getTagFromDict(videoMeta, ['frame_rate', 'fps', 'FrameRate']));
    if (fps !== undefined && fps > 0) {
      parts.push(`${formatCleanNumber(fps, 1)} fps`);
    }

    const bitrate = parseNumericOrRational(getTagFromDict(videoMeta, ['bitrate', 'video_bitrate']));
    if (bitrate !== undefined && bitrate > 0) {
      const mbps = bitrate > 1000 ? bitrate / 1_000_000 : bitrate;
      parts.push(`${formatCleanNumber(mbps, 1)} Mbps`);
    }
  }
  return parts.length > 0 ? parts.join(' · ') : undefined;
}

export function normalizePhotoMetadata(input: {
  asset: MetadataAssetSummary;
  rawExif?: Record<string, unknown> | null;
  location?: { latitude: number; longitude: number; altitude?: number | null } | null;
  synologyAdditional?: SynologyItemMetadataRaw | null;
  nowMs?: number;
}): NormalizedPhotoMetadata {
  const { asset, rawExif, location: explicitLocation, synologyAdditional } = input;
  const nowMs = typeof input.nowMs === 'number' && Number.isFinite(input.nowMs) ? input.nowMs : Date.now();

  const iosExifDict = getNestedDict(rawExif, '{Exif}');
  const iosTiffDict = getNestedDict(rawExif, '{TIFF}');
  const iosGpsDict = getNestedDict(rawExif, '{GPS}');
  const synologyExif = synologyAdditional?.exif ?? null;
  const synologyGps = synologyAdditional?.gps ?? null;

  const cameraDicts = [iosTiffDict, rawExif, synologyExif];
  const exposureDicts = [iosExifDict, rawExif, synologyExif];
  const gpsDicts = [iosGpsDict, rawExif];

  // Camera
  const make = parseNonEmptyString(pickTag(cameraDicts, ['Make', 'make']));
  const model = parseNonEmptyString(pickTag(cameraDicts, ['Model', 'model']));
  const synologyCamera = parseNonEmptyString(getTagFromDict(synologyExif, ['camera']));
  const cameraDisplay = deduplicateCameraDisplay(make, model, synologyCamera);
  const lensModel = parseNonEmptyString(
    pickTag([iosExifDict, rawExif, synologyExif], ['LensModel', 'lens_model', 'lens', 'Lens']),
  );
  const software = parseNonEmptyString(pickTag(cameraDicts, ['Software', 'software']));

  // Exposure
  const focalLengthMm = parseFocalLength(
    pickTag(exposureDicts, ['FocalLength', 'focal_length', 'focalLength']),
  );
  const focalLength35mm = parseFocalLength(
    pickTag(exposureDicts, [
      'FocalLenIn35mmFilm',
      'FocalLengthIn35mmFormat',
      'FocalLengthIn35mmFilm',
      'focal_length_35mm',
      'focalLength35mm',
    ]),
  );
  const focalDisplay = formatFocalDisplay(focalLengthMm, focalLength35mm);
  const effectiveFocalMm = focalLength35mm ?? focalLengthMm;
  const focalCategoryLabel = resolveFocalCategoryLabel(effectiveFocalMm);

  const fNumber = parseAperture(
    pickTag(exposureDicts, ['FNumber', 'f_number', 'aperture', 'ApertureValue']),
  );
  const apertureDisplay = fNumber !== undefined ? `ƒ/${formatCleanNumber(fNumber, 1)}` : undefined;

  const exposureTimeSec = parseExposureTime(
    pickTag(exposureDicts, ['ExposureTime', 'exposure_time', 'shutter_speed', 'shutter']),
  );
  const shutterDisplay = formatShutterDisplay(exposureTimeSec);

  const iso = parseIso(
    pickTag(exposureDicts, ['ISOSpeedRatings', 'PhotographicSensitivity', 'ISO', 'iso', 'ISOSpeed']),
  );
  const isoDisplay = iso !== undefined ? `ISO ${iso}` : undefined;

  const exposureBiasEv = parseExposureBias(
    pickTag(exposureDicts, ['ExposureBiasValue', 'exposure_bias', 'exposureBias', 'ev']),
  );
  const evDisplay = formatEvDisplay(exposureBiasEv);

  const flashLabel = formatFlashLabel(pickTag(exposureDicts, ['Flash', 'flash']));
  const meteringLabel = formatMeteringLabel(pickTag(exposureDicts, ['MeteringMode', 'metering_mode', 'metering']));
  const whiteBalanceLabel = formatWhiteBalanceLabel(
    pickTag(exposureDicts, ['WhiteBalance', 'white_balance', 'whiteBalance']),
  );
  const colorSpaceLabel = formatColorSpaceLabel(
    pickTag(exposureDicts, ['ColorSpace', 'color_space', 'colorSpace']),
  );

  const hasCameraExif = Boolean(
    cameraDisplay ||
      lensModel ||
      focalLengthMm !== undefined ||
      focalLength35mm !== undefined ||
      fNumber !== undefined ||
      exposureTimeSec !== undefined ||
      iso !== undefined ||
      exposureBiasEv !== undefined,
  );

  // Capture time & light period
  const tzInfo = normalizeTimezoneOffset(
    pickTag(exposureDicts, ['OffsetTimeOriginal', 'OffsetTime', 'OffsetTimeDigitized', 'timezone_offset']),
  );
  const timestampMs = Number.isFinite(asset.createdAt) ? asset.createdAt : 0;
  const clock = resolveCaptureClockParts(timestampMs, tzInfo?.offsetMinutes);
  const weekdayLabel = WEEKDAY_LABELS[clock.weekday] ?? '周日';
  const fullLocalDisplay =
    timestampMs > 0
      ? `${clock.year}-${pad2(clock.month)}-${pad2(clock.day)} ${weekdayLabel} ${pad2(clock.hour)}:${pad2(clock.minute)}:${pad2(clock.second)}`
      : '未知时间';
  const relativeDisplay = formatRelativeDisplay(timestampMs, nowMs);

  // Diagnostics
  const safeFocalMm = Math.max(30, effectiveFocalMm ?? 35);
  const safeShutterSec = 1 / safeFocalMm;
  const slowShutterWarning =
    exposureTimeSec !== undefined && exposureTimeSec > safeShutterSec + 1e-6
      ? `慢快门提醒：当前 ${shutterDisplay ?? formatShutterDisplay(exposureTimeSec)}，低于安全快门 1/${Math.round(safeFocalMm)}s`
      : null;

  const highIsoWarning =
    iso !== undefined && iso >= 3200
      ? `高感提醒：ISO ${iso}，注意暗部噪点与细节损失`
      : null;

  const lightPeriodLabel = resolveLightPeriodLabel(clock.hour, clock.minute);

  // Location
  let latitude: number | undefined;
  let longitude: number | undefined;
  let altitudeMeters: number | undefined;

  if (explicitLocation) {
    latitude = parseCoordinate(explicitLocation.latitude, undefined, 90);
    longitude = parseCoordinate(explicitLocation.longitude, undefined, 180);
    altitudeMeters = parseAltitude(explicitLocation.altitude, undefined);
  }

  if (latitude === undefined || longitude === undefined) {
    const rawLat = pickTag(gpsDicts, ['Latitude', 'GPSLatitude']);
    const rawLatRef = pickTag(gpsDicts, ['LatitudeRef', 'GPSLatitudeRef']);
    const rawLon = pickTag(gpsDicts, ['Longitude', 'GPSLongitude']);
    const rawLonRef = pickTag(gpsDicts, ['LongitudeRef', 'GPSLongitudeRef']);
    const parsedLat = parseCoordinate(rawLat, rawLatRef, 90);
    const parsedLon = parseCoordinate(rawLon, rawLonRef, 180);
    if (parsedLat !== undefined && parsedLon !== undefined) {
      latitude = parsedLat;
      longitude = parsedLon;
    }
  }

  if ((latitude === undefined || longitude === undefined) && synologyGps) {
    const parsedLat = parseCoordinate(synologyGps.latitude, undefined, 90);
    const parsedLon = parseCoordinate(synologyGps.longitude, undefined, 180);
    if (parsedLat !== undefined && parsedLon !== undefined) {
      latitude = parsedLat;
      longitude = parsedLon;
    }
  }

  if (altitudeMeters === undefined) {
    const rawAlt = pickTag(gpsDicts, ['Altitude', 'GPSAltitude']);
    const rawAltRef = pickTag(gpsDicts, ['AltitudeRef', 'GPSAltitudeRef']);
    altitudeMeters = parseAltitude(rawAlt, rawAltRef);
  }
  if (altitudeMeters === undefined && synologyGps) {
    altitudeMeters = parseAltitude(synologyGps.altitude, undefined);
  }

  const placeDisplay = buildPlaceDisplay(synologyAdditional?.address);
  const hasCoordinates = latitude !== undefined && longitude !== undefined;
  let decimalDisplay: string | undefined;
  let dmsDisplay: string | undefined;
  let appleMapsUrl: string | undefined;
  let androidGeoUrl: string | undefined;
  let webMapUrl: string | undefined;

  if (hasCoordinates && latitude !== undefined && longitude !== undefined) {
    decimalDisplay = `${latitude.toFixed(5)}, ${longitude.toFixed(5)}`;
    dmsDisplay = `${formatDmsComponent(latitude, 'N', 'S')} ${formatDmsComponent(longitude, 'E', 'W')}`;
    const labelEncoded = encodeURIComponent(placeDisplay ?? '拍摄位置');
    const lat6 = latitude.toFixed(6);
    const lon6 = longitude.toFixed(6);
    appleMapsUrl = `https://maps.apple.com/?ll=${lat6},${lon6}&q=${labelEncoded}`;
    androidGeoUrl = `geo:${lat6},${lon6}?q=${lat6},${lon6}(${labelEncoded})`;
    webMapUrl = `https://www.openstreetmap.org/?mlat=${lat6}&mlon=${lon6}#map=16/${lat6}/${lon6}`;
  }

  const altitudeDisplay =
    altitudeMeters !== undefined ? `海拔 ${Math.round(altitudeMeters)}m` : undefined;

  // Specs
  const width =
    asset.width > 0
      ? Math.round(asset.width)
      : Math.round(parseNumericOrRational(synologyAdditional?.resolution?.width) ?? 0);
  const height =
    asset.height > 0
      ? Math.round(asset.height)
      : Math.round(parseNumericOrRational(synologyAdditional?.resolution?.height) ?? 0);

  const hasDimensions = width > 0 && height > 0;
  const dimensionsDisplay = hasDimensions ? `${width} × ${height}` : '未知尺寸';
  const megapixelsDisplay = hasDimensions
    ? `${((width * height) / 1_000_000).toFixed(1)} MP`
    : undefined;
  const aspectRatioDisplay = hasDimensions ? formatAspectRatio(width, height) : undefined;
  const orientationLabel = !hasDimensions
    ? '方构图'
    : width > height
      ? '横构图'
      : height > width
        ? '竖构图'
        : '方构图';

  const rawFileSizeDisplay = formatBytes(asset.fileSize);
  const fileSizeDisplay = asset.fileSizeEstimated ? `约 ${rawFileSizeDisplay}` : rawFileSizeDisplay;
  const formatBadge = resolveFormatBadge(asset);

  const burstDisplay =
    asset.burstTotal !== undefined &&
    asset.burstTotal > 1 &&
    asset.burstIndex !== undefined
      ? `连拍第 ${asset.burstIndex} / ${asset.burstTotal} 张`
      : undefined;

  const sidecarFiles =
    asset.synologyFiles && asset.synologyFiles.length > 0
      ? asset.synologyFiles.map((file) => ({
          filename: file.filename,
          sizeDisplay: formatBytes(file.filesize),
        }))
      : undefined;

  const videoSpecDisplay = buildVideoSpecDisplay(asset, synologyAdditional?.video_meta);

  // Compact HUD line
  const compactFocal =
    focalLengthMm !== undefined
      ? `${formatCleanNumber(focalLengthMm, 1)}mm`
      : focalLength35mm !== undefined
        ? `${formatCleanNumber(focalLength35mm, 0)}mm`
        : undefined;

  const hudParts = hasCameraExif
    ? [cameraDisplay, compactFocal, apertureDisplay, shutterDisplay, isoDisplay]
    : [formatBadge, hasDimensions ? dimensionsDisplay : undefined, fileSizeDisplay, asset.isScreenshot ? '截图' : undefined];

  const compactHudLine = hudParts.filter((part): part is string => Boolean(part)).join(' · ');

  return {
    assetId: asset.id,
    hasCameraExif,
    camera: {
      make,
      model,
      cameraDisplay,
      lensModel,
      software,
    },
    exposure: {
      focalLengthMm,
      focalLength35mm,
      focalDisplay,
      focalCategoryLabel,
      fNumber,
      apertureDisplay,
      exposureTimeSec,
      shutterDisplay,
      iso,
      isoDisplay,
      exposureBiasEv,
      evDisplay,
      flashLabel,
      meteringLabel,
      whiteBalanceLabel,
      colorSpaceLabel,
    },
    diagnostics: {
      slowShutterWarning,
      highIsoWarning,
      lightPeriodLabel,
    },
    captureTime: {
      timestampMs,
      fullLocalDisplay,
      timezoneOffset: tzInfo?.label,
      relativeDisplay,
    },
    location: {
      hasCoordinates,
      latitude,
      longitude,
      altitudeMeters,
      decimalDisplay,
      dmsDisplay,
      altitudeDisplay,
      placeDisplay,
      appleMapsUrl,
      androidGeoUrl,
      webMapUrl,
    },
    specs: {
      dimensionsDisplay,
      megapixelsDisplay,
      aspectRatioDisplay,
      orientationLabel,
      fileSizeDisplay,
      formatBadge,
      burstDisplay,
      sidecarFiles,
      videoSpecDisplay,
    },
    compactHudLine,
  };
}

export class PhotoMetadataLruCache {
  private readonly maxEntries: number;
  private readonly store = new Map<string, NormalizedPhotoMetadata>();

  constructor(maxEntries = DEFAULT_LRU_MAX_ENTRIES) {
    if (typeof maxEntries !== 'number' || !Number.isFinite(maxEntries) || maxEntries < 1) {
      this.maxEntries = DEFAULT_LRU_MAX_ENTRIES;
    } else {
      this.maxEntries = Math.floor(maxEntries);
    }
  }

  get(assetId: string): NormalizedPhotoMetadata | undefined {
    const existing = this.store.get(assetId);
    if (existing === undefined) return undefined;
    // Refresh entry to MRU tail.
    this.store.delete(assetId);
    this.store.set(assetId, existing);
    return existing;
  }

  set(assetId: string, value: NormalizedPhotoMetadata): void {
    if (this.store.has(assetId)) {
      this.store.delete(assetId);
    } else {
      while (this.store.size >= this.maxEntries) {
        const oldestKey = this.store.keys().next().value;
        if (oldestKey === undefined) break;
        this.store.delete(oldestKey);
      }
    }
    this.store.set(assetId, value);
  }

  has(assetId: string): boolean {
    return this.store.has(assetId);
  }

  delete(assetId: string): void {
    this.store.delete(assetId);
  }

  clear(): void {
    this.store.clear();
  }

  get size(): number {
    return this.store.size;
  }
}
