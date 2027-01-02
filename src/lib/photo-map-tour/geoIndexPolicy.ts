/**
 * 相册时空巡游（Photo Map Tour）本地时空索引持久化与群晖批量拉取纯策略层。
 * 零 React Native / Expo 运行时依赖，供 App 与 node --test 直接共用。
 *
 * 隐私红线：
 * - PersistedGeoIndexEntry 仅允许 id、t、lat/lon/alt、place/city、cam、tz、fp、u；
 * - 严禁写入 URI、文件名、主机/IP、目录名或口令；自动剔除 demo- 样片条目。
 */
import { ASYNC_STORAGE_KEYS } from '../../constants/storageKeys.ts';
import type {
  CameraTimeOffsetMap,
  GeoTourPrefs,
  PhotoMapBrowseMode,
  PhotoMapSourceKind,
} from './types.ts';

export const GEO_INDEX_DIR_NAME = 'geo-timeline-index';
export const GEO_INDEX_FILE_NAME = 'geo-timeline-index-v1.json';
export const GEO_INDEX_SCHEMA_VERSION = 1;
export const GEO_INDEX_MAX_ENTRIES = 60_000;
export const GEO_INDEX_MAX_BYTES = 12 * 1024 * 1024;
export const GEO_INDEX_TTL_MS = 90 * 24 * 60 * 60 * 1000;
export const SYNOLOGY_GEO_BATCH_SIZE = 100;

export const GEO_TOUR_PREFS_KEY = ASYNC_STORAGE_KEYS.GEO_TOUR_PREFS_V1;
export const GEO_CAMERA_TZ_OFFSETS_KEY = ASYNC_STORAGE_KEYS.GEO_CAMERA_TZ_OFFSETS_V1;
export const GEO_TOUR_SCAN_CHECKPOINT_KEY = ASYNC_STORAGE_KEYS.GEO_TOUR_SCAN_CHECKPOINT_V1;

const SAFE_FINGERPRINT_RE = /^[A-Za-z0-9:._-]{1,64}$/;
const SAFE_TZ_RE = /^[+-]\d{2}:?\d{2}$|^Z$/i;
const SAFE_SCOPE_KEY_RE = /^[^\u0000-\u001f]{1,200}$/;
const FORBIDDEN_TEXT_RE = /(?:^|[\s/\\])(?:file|content|ph|assets-library|https?):|\/Users\/|\.\.[/\\]/i;
const MAX_LABEL_LENGTH = 64;
const MAX_CAM_LENGTH = 48;
const MAX_OFFSET_ABS_MS = 24 * 60 * 60 * 1000;
const DEFAULT_SAMPLE_BUDGET = 240;

export type SynologyGeoRouteKind = 'lan' | 'direct' | 'relay' | 'unknown';

export interface PersistedGeoIndexEntry {
  id: string;
  t: number;
  lat?: number;
  lon?: number;
  alt?: number;
  place?: string;
  city?: string;
  cam?: string;
  tz?: string;
  fp?: string;
  u: number;
}

export interface PersistedGeoIndexPayload {
  version: number;
  updatedAt: number;
  entries: Record<string, PersistedGeoIndexEntry>;
}

export interface PersistedGeoIndexSummary {
  exists: boolean;
  fileBytes: number;
  entryCount: number;
  maxEntries: number;
  maxBytes: number;
  withCoordCount: number;
  localCount: number;
  synologyCount: number;
  corrupt: boolean;
  oldestUpdatedAt: number | null;
  newestUpdatedAt: number | null;
}

export interface GeoTourScanCheckpoint {
  scopeKey: string;
  offset: number;
  batchNumber: number;
  totalKnown?: number;
  updatedAt: number;
}

export const DEFAULT_GEO_TOUR_PREFS: GeoTourPrefs = {
  lastSource: 'demo',
  browseMode: 'tracks',
  onlyThreeStarPlus: false,
  enableInterpolation: true,
  showInterpolatedMarkers: true,
  interpolateAllMissing: false,
  onlyTripChapters: false,
  mapStyleMode: 'muted_dark',
  is3DEnabled: true,
  updatedAt: 0,
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function computeUtf8ByteLength(text: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text).byteLength;
  }
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

function sanitizeSafeLabel(raw: unknown, maxLen: number): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!trimmed || FORBIDDEN_TEXT_RE.test(trimmed)) return undefined;
  return trimmed.slice(0, maxLen);
}

function sanitizeFingerprint(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  return SAFE_FINGERPRINT_RE.test(trimmed) ? trimmed : undefined;
}

function sanitizeTzOffset(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  return SAFE_TZ_RE.test(trimmed) ? trimmed : undefined;
}

/** 生成用于增量比对的脱敏资产指纹 */
export function buildGeoAssetFingerprint(asset: {
  takenAtMs?: number;
  fileSize?: number;
  width?: number;
  height?: number;
}): string {
  const t = isFiniteNumber(asset.takenAtMs) ? Math.floor(asset.takenAtMs) : 0;
  const w = isFiniteNumber(asset.width) ? Math.floor(asset.width) : 0;
  const h = isFiniteNumber(asset.height) ? Math.floor(asset.height) : 0;
  const s = isFiniteNumber(asset.fileSize) ? Math.floor(asset.fileSize) : 0;
  return `${t}:${w}x${h}:${s}`;
}

/** 校验并脱敏单条时空索引记录（剔除一切非白名单字段与非法坐标） */
export function sanitizeGeoIndexEntry(
  raw: unknown,
  expectedId?: string,
): PersistedGeoIndexEntry | null {
  if (!isPlainObject(raw)) return null;
  const id = typeof raw.id === 'string' ? raw.id.trim() : expectedId ?? '';
  if (!id || id.startsWith('demo-') || id.length > 160 || FORBIDDEN_TEXT_RE.test(id)) {
    return null;
  }
  if (expectedId !== undefined && id !== expectedId) return null;
  if (!isFiniteNumber(raw.t) || !isFiniteNumber(raw.u)) return null;

  const entry: PersistedGeoIndexEntry = {
    id,
    t: Math.floor(raw.t),
    u: Math.max(0, Math.floor(raw.u)),
  };

  if (
    isFiniteNumber(raw.lat) &&
    isFiniteNumber(raw.lon) &&
    raw.lat >= -90 &&
    raw.lat <= 90 &&
    raw.lon >= -180 &&
    raw.lon <= 180
  ) {
    entry.lat = raw.lat;
    entry.lon = raw.lon;
    if (isFiniteNumber(raw.alt) && raw.alt >= -1_000 && raw.alt <= 20_000) {
      entry.alt = raw.alt;
    }
  }

  const place = sanitizeSafeLabel(raw.place, MAX_LABEL_LENGTH);
  if (place) entry.place = place;
  const city = sanitizeSafeLabel(raw.city, MAX_LABEL_LENGTH);
  if (city) entry.city = city;
  const cam = sanitizeSafeLabel(raw.cam, MAX_CAM_LENGTH);
  if (cam) entry.cam = cam;
  const tz = sanitizeTzOffset(raw.tz);
  if (tz) entry.tz = tz;
  const fp = sanitizeFingerprint(raw.fp);
  if (fp) entry.fp = fp;

  return entry;
}

/** 按 u 降序（LRU）序列化时空索引，超条目上限截断、超字节上限二分裁剪 */
export function serializePersistedGeoIndex(
  entries: Record<string, PersistedGeoIndexEntry>,
  options: {
    nowMs?: number;
    maxEntries?: number;
    maxBytes?: number;
  } = {},
): {
  json: string;
  keptEntries: Record<string, PersistedGeoIndexEntry>;
  byteLength: number;
} {
  const nowMs = isFiniteNumber(options.nowMs) ? Math.floor(options.nowMs) : Date.now();
  const maxEntries = Math.max(0, Math.floor(options.maxEntries ?? GEO_INDEX_MAX_ENTRIES));
  const maxBytes = Math.max(0, Math.floor(options.maxBytes ?? GEO_INDEX_MAX_BYTES));

  const validList: PersistedGeoIndexEntry[] = [];
  for (const [key, rawEntry] of Object.entries(entries)) {
    const sanitized = sanitizeGeoIndexEntry(rawEntry, key);
    if (sanitized) validList.push(sanitized);
  }

  validList.sort((a, b) => (b.u !== a.u ? b.u - a.u : a.id.localeCompare(b.id)));
  const capped = validList.slice(0, maxEntries);

  const buildPayload = (count: number) => {
    const keptEntries: Record<string, PersistedGeoIndexEntry> = {};
    for (let i = 0; i < count; i += 1) {
      const entry = capped[i];
      keptEntries[entry.id] = entry;
    }
    const payload: PersistedGeoIndexPayload = {
      version: GEO_INDEX_SCHEMA_VERSION,
      updatedAt: nowMs,
      entries: keptEntries,
    };
    const json = JSON.stringify(payload);
    return {
      json,
      keptEntries,
      byteLength: computeUtf8ByteLength(json),
    };
  };

  const full = buildPayload(capped.length);
  if (maxBytes <= 0 || full.byteLength <= maxBytes) {
    return full;
  }

  let lo = 0;
  let hi = capped.length;
  let best = buildPayload(0);
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    const candidate = buildPayload(mid);
    if (candidate.byteLength <= maxBytes) {
      best = candidate;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best;
}

/** 解析、校验并执行 90 天 TTL / LRU / 字节预算淘汰 */
export function parseAndPrunePersistedGeoIndex(
  rawText: string | null | undefined,
  options: {
    nowMs?: number;
    maxEntries?: number;
    maxBytes?: number;
    ttlMs?: number;
  } = {},
): {
  entries: Record<string, PersistedGeoIndexEntry>;
  corrupt: boolean;
  prunedCount: number;
} {
  if (rawText == null || rawText.trim().length === 0) {
    return { entries: {}, corrupt: false, prunedCount: 0 };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { entries: {}, corrupt: true, prunedCount: 0 };
  }

  if (
    !isPlainObject(parsed) ||
    parsed.version !== GEO_INDEX_SCHEMA_VERSION ||
    !isPlainObject(parsed.entries)
  ) {
    return { entries: {}, corrupt: true, prunedCount: 0 };
  }

  const nowMs = isFiniteNumber(options.nowMs) ? Math.floor(options.nowMs) : Date.now();
  const maxEntries = Math.max(0, Math.floor(options.maxEntries ?? GEO_INDEX_MAX_ENTRIES));
  const ttlMs = isFiniteNumber(options.ttlMs) ? Math.max(0, options.ttlMs) : GEO_INDEX_TTL_MS;

  let prunedCount = 0;
  const validList: PersistedGeoIndexEntry[] = [];
  for (const [key, rawEntry] of Object.entries(parsed.entries)) {
    const sanitized = sanitizeGeoIndexEntry(rawEntry, key);
    if (!sanitized) {
      prunedCount += 1;
      continue;
    }
    if (ttlMs > 0 && nowMs - sanitized.u > ttlMs) {
      prunedCount += 1;
      continue;
    }
    validList.push(sanitized);
  }

  validList.sort((a, b) => (b.u !== a.u ? b.u - a.u : a.id.localeCompare(b.id)));
  if (validList.length > maxEntries) {
    prunedCount += validList.length - maxEntries;
    validList.length = maxEntries;
  }

  let entries: Record<string, PersistedGeoIndexEntry> = {};
  for (const entry of validList) {
    entries[entry.id] = entry;
  }

  if (isFiniteNumber(options.maxBytes) && options.maxBytes > 0) {
    const beforeCount = validList.length;
    const serialized = serializePersistedGeoIndex(entries, {
      nowMs,
      maxEntries,
      maxBytes: options.maxBytes,
    });
    entries = serialized.keptEntries;
    const afterCount = Object.keys(entries).length;
    if (afterCount < beforeCount) {
      prunedCount += beforeCount - afterCount;
    }
  }

  return { entries, corrupt: false, prunedCount };
}

/** 生成本地时空索引健康度摘要 */
export function summarizePersistedGeoIndex(
  rawText: string | null | undefined,
  fileBytes: number,
): PersistedGeoIndexSummary {
  const safeBytes = isFiniteNumber(fileBytes) ? Math.max(0, Math.floor(fileBytes)) : 0;
  const base: PersistedGeoIndexSummary = {
    exists: safeBytes > 0,
    fileBytes: safeBytes,
    entryCount: 0,
    maxEntries: GEO_INDEX_MAX_ENTRIES,
    maxBytes: GEO_INDEX_MAX_BYTES,
    withCoordCount: 0,
    localCount: 0,
    synologyCount: 0,
    corrupt: false,
    oldestUpdatedAt: null,
    newestUpdatedAt: null,
  };

  if (rawText == null || rawText.trim().length === 0) return base;

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { ...base, exists: true, corrupt: true };
  }

  if (
    !isPlainObject(parsed) ||
    parsed.version !== GEO_INDEX_SCHEMA_VERSION ||
    !isPlainObject(parsed.entries)
  ) {
    return { ...base, exists: true, corrupt: true };
  }

  let entryCount = 0;
  let withCoordCount = 0;
  let localCount = 0;
  let synologyCount = 0;
  let oldestUpdatedAt: number | null = null;
  let newestUpdatedAt: number | null = null;

  for (const [key, rawEntry] of Object.entries(parsed.entries)) {
    const sanitized = sanitizeGeoIndexEntry(rawEntry, key);
    if (!sanitized) continue;
    entryCount += 1;
    if (sanitized.lat !== undefined && sanitized.lon !== undefined) {
      withCoordCount += 1;
    }
    if (sanitized.id.startsWith('syno:')) {
      synologyCount += 1;
    } else {
      localCount += 1;
    }
    if (oldestUpdatedAt === null || sanitized.u < oldestUpdatedAt) oldestUpdatedAt = sanitized.u;
    if (newestUpdatedAt === null || sanitized.u > newestUpdatedAt) newestUpdatedAt = sanitized.u;
  }

  return {
    ...base,
    exists: true,
    entryCount,
    withCoordCount,
    localCount,
    synologyCount,
    oldestUpdatedAt,
    newestUpdatedAt,
  };
}

/** 去重并按正整数切分群晖 Item ID 批次（默认 100 个/批） */
export function chunkSynologyItemIds(
  ids: readonly number[],
  batchSize = SYNOLOGY_GEO_BATCH_SIZE,
): number[][] {
  const safeSize = Math.max(1, Math.min(SYNOLOGY_GEO_BATCH_SIZE, Math.floor(batchSize) || SYNOLOGY_GEO_BATCH_SIZE));
  const seen = new Set<number>();
  const unique: number[] = [];
  for (const id of ids) {
    if (!Number.isSafeInteger(id) || id <= 0 || seen.has(id)) continue;
    seen.add(id);
    unique.push(id);
  }
  const chunks: number[][] = [];
  for (let i = 0; i < unique.length; i += safeSize) {
    chunks.push(unique.slice(i, i + safeSize));
  }
  return chunks;
}

/** 构造群晖 Photos 批量 GPS/EXIF get 请求参数（严守 passphrase 与 album_id 互斥） */
export function buildSynologyGeoBatchGetParams(options: {
  space: 'personal' | 'shared';
  itemIds: readonly number[];
  sid: string;
  additionalMode?: 'full' | 'fallback';
  passphrase?: string;
}): Record<string, string> {
  const batches = chunkSynologyItemIds(options.itemIds, SYNOLOGY_GEO_BATCH_SIZE);
  const batchIds = batches[0] ?? [];
  const params: Record<string, string> = {
    api: options.space === 'shared' ? 'SYNO.FotoTeam.Browse.Item' : 'SYNO.Foto.Browse.Item',
    version: '1',
    method: 'get',
    id: JSON.stringify(batchIds),
    additional:
      options.additionalMode === 'fallback'
        ? '["gps","exif"]'
        : '["gps","address","exif"]',
    ['_sid']: options.sid,
  };
  const trimmedPassphrase = options.passphrase?.trim();
  if (trimmedPassphrase) {
    params.passphrase = trimmedPassphrase;
  }
  return params;
}

/** 按网络路由模式决定群晖批量 GPS 拉取并发上限 */
export function resolveSynologyGeoConcurrency(routeKind?: SynologyGeoRouteKind): number {
  if (routeKind === 'lan' || routeKind === 'direct') return 5;
  if (routeKind === 'relay') return 2;
  return 3;
}

/** 均匀分层抽样代表帧索引（用于 2~3 秒首屏点亮航图） */
export function planStratifiedSampleIndices(
  totalCount: number,
  sampleBudget = DEFAULT_SAMPLE_BUDGET,
): number[] {
  const n = Math.floor(totalCount);
  const budget = Math.floor(sampleBudget);
  if (!Number.isFinite(n) || n <= 0 || !Number.isFinite(budget) || budget <= 0) {
    return [];
  }
  if (budget >= n) {
    return Array.from({ length: n }, (_, i) => i);
  }
  if (budget === 1) {
    return [0];
  }
  const indices: number[] = [];
  const seen = new Set<number>();
  for (let i = 0; i < budget; i += 1) {
    const idx = Math.round((i * (n - 1)) / (budget - 1));
    if (!seen.has(idx)) {
      seen.add(idx);
      indices.push(idx);
    }
  }
  return indices;
}

function isSourceKind(value: unknown): value is PhotoMapSourceKind {
  return value === 'local' || value === 'synology' || value === 'demo';
}

function isBrowseMode(value: unknown): value is PhotoMapBrowseMode {
  return (
    value === 'single' ||
    value === 'window' ||
    value === 'album' ||
    value === 'tracks' ||
    value === 'cruise'
  );
}

/** 校验并补齐航图用户偏好 */
export function sanitizeGeoTourPrefs(raw: unknown): GeoTourPrefs {
  if (!isPlainObject(raw)) {
    return { ...DEFAULT_GEO_TOUR_PREFS };
  }
  return {
    lastSource: isSourceKind(raw.lastSource) ? raw.lastSource : DEFAULT_GEO_TOUR_PREFS.lastSource,
    browseMode: isBrowseMode(raw.browseMode) ? raw.browseMode : DEFAULT_GEO_TOUR_PREFS.browseMode,
    onlyThreeStarPlus:
      typeof raw.onlyThreeStarPlus === 'boolean'
        ? raw.onlyThreeStarPlus
        : DEFAULT_GEO_TOUR_PREFS.onlyThreeStarPlus,
    enableInterpolation:
      typeof raw.enableInterpolation === 'boolean'
        ? raw.enableInterpolation
        : DEFAULT_GEO_TOUR_PREFS.enableInterpolation,
    showInterpolatedMarkers:
      typeof raw.showInterpolatedMarkers === 'boolean'
        ? raw.showInterpolatedMarkers
        : DEFAULT_GEO_TOUR_PREFS.showInterpolatedMarkers,
    interpolateAllMissing:
      typeof raw.interpolateAllMissing === 'boolean'
        ? raw.interpolateAllMissing
        : DEFAULT_GEO_TOUR_PREFS.interpolateAllMissing,
    onlyTripChapters:
      typeof raw.onlyTripChapters === 'boolean'
        ? raw.onlyTripChapters
        : DEFAULT_GEO_TOUR_PREFS.onlyTripChapters,
    mapStyleMode:
      raw.mapStyleMode === 'hybrid' || raw.mapStyleMode === 'muted_dark'
        ? raw.mapStyleMode
        : DEFAULT_GEO_TOUR_PREFS.mapStyleMode,
    is3DEnabled:
      typeof raw.is3DEnabled === 'boolean'
        ? raw.is3DEnabled
        : DEFAULT_GEO_TOUR_PREFS.is3DEnabled,
    updatedAt: isFiniteNumber(raw.updatedAt) ? Math.max(0, Math.floor(raw.updatedAt)) : 0,
  };
}

/** 校验相机型号 -> 虚拟时差毫秒偏移表 */
export function sanitizeCameraTzOffsets(raw: unknown): CameraTimeOffsetMap {
  if (!isPlainObject(raw)) return {};
  const result: CameraTimeOffsetMap = {};
  for (const [key, value] of Object.entries(raw)) {
    const normKey = key.trim().replace(/\s+/g, ' ').toUpperCase();
    if (!normKey || normKey.length > MAX_CAM_LENGTH || FORBIDDEN_TEXT_RE.test(normKey)) continue;
    if (!isFiniteNumber(value) || Math.abs(value) > MAX_OFFSET_ABS_MS) continue;
    result[normKey] = Math.round(value);
  }
  return result;
}

/** 校验航图后台扫描断点映射表 */
export function sanitizeGeoScanCheckpointMap(
  raw: unknown,
): Record<string, GeoTourScanCheckpoint> {
  if (!isPlainObject(raw)) return {};
  const result: Record<string, GeoTourScanCheckpoint> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!isPlainObject(value)) continue;
    const scopeKey = typeof value.scopeKey === 'string' ? value.scopeKey.trim() : '';
    if (!scopeKey || scopeKey !== key || !SAFE_SCOPE_KEY_RE.test(scopeKey)) continue;
    if (
      !isFiniteNumber(value.offset) ||
      !isFiniteNumber(value.batchNumber) ||
      !isFiniteNumber(value.updatedAt)
    ) {
      continue;
    }
    const checkpoint: GeoTourScanCheckpoint = {
      scopeKey,
      offset: Math.max(0, Math.floor(value.offset)),
      batchNumber: Math.max(0, Math.floor(value.batchNumber)),
      updatedAt: Math.max(0, Math.floor(value.updatedAt)),
    };
    if (isFiniteNumber(value.totalKnown) && value.totalKnown >= 0) {
      checkpoint.totalKnown = Math.floor(value.totalKnown);
    }
    result[scopeKey] = checkpoint;
  }
  return result;
}
