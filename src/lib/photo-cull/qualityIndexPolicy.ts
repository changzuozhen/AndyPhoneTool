/**
 * 端侧图像质量索引持久化纯策略层（无 RN/expo 运行时依赖，供 App 与 node --test 共用）。
 * 隐私红线：持久化条目仅允许 assetId、可选指纹 fingerprint、引擎版本、纯数值质量指标、耗时和时间戳；
 * 严禁写入 filename、uri、subtitle、相册名、主机名或目录路径等敏感信息。
 */

// @ts-ignore TS5097 (node --test ESM requires .ts specifier while tsconfig omits allowImportingTsExtensions)
import { ASYNC_STORAGE_KEYS } from '../../constants/storageKeys.ts';

export const QUALITY_INDEX_DIR_NAME = 'quality-index';
export const QUALITY_INDEX_FILE_NAME = 'quality-index-v1.json';
export const QUALITY_INDEX_SCHEMA_VERSION = 1;
export const QUALITY_INDEX_MAX_ENTRIES = 20_000;
export const QUALITY_INDEX_MAX_BYTES = 4 * 1024 * 1024;
export const QUALITY_INDEX_TTL_MS = 60 * 24 * 60 * 60 * 1000;
export const QUALITY_SCAN_CHECKPOINT_KEY = ASYNC_STORAGE_KEYS.QUALITY_SCAN_CHECKPOINT;
export const QUALITY_FALSE_POSITIVE_KEY = ASYNC_STORAGE_KEYS.QUALITY_FALSE_POSITIVE;
export const QUALITY_ENGINE_VERSION = 1;
export const QUALITY_FALSE_POSITIVE_MAX_IDS = 5_000;

const SAFE_FINGERPRINT_RE = /^[A-Za-z0-9:._-]{1,64}$/;
const SAFE_SCOPE_KEY_RE = /^[^\u0000-\u001f]{1,200}$/;

export type QualityScanEngine = 'system' | 'nima' | 'compare';

export interface QualityAestheticsScore {
  overall: number;
  isUtility: boolean;
}

export interface QualityNimaScore {
  technical: number;
  aesthetic: number;
  regionTechnical?: number[];
}

/**
 * 与 `modules/image-quality-analyzer` 及 `docs/photo-cull-design.md` §16.3 对齐的质量分析结果契约。
 */
export interface QualityAnalysisResult {
  assetId: string;
  globalSharpness: number;
  regionSharpness: number[];
  clipHigh: number;
  clipLow: number;
  meanLuma: number;
  aesthetics?: QualityAestheticsScore;
  nima?: QualityNimaScore;
  durationMs: number;
}

export interface PersistedQualityIndexEntry {
  assetId: string;
  fingerprint?: string;
  engineVersion: number;
  globalSharpness: number;
  regionSharpness: number[];
  clipHigh: number;
  clipLow: number;
  meanLuma: number;
  aesthetics?: QualityAestheticsScore;
  nima?: QualityNimaScore;
  durationMs: number;
  updatedAt: number;
}

export interface PersistedQualityIndexPayload {
  version: number;
  engineVersion: number;
  updatedAt: number;
  entries: Record<string, PersistedQualityIndexEntry>;
}

export interface PersistedQualityIndexSummary {
  exists: boolean;
  fileBytes: number;
  entryCount: number;
  maxEntries: number;
  maxBytes: number;
  localCount: number;
  synologyCount: number;
  corrupt: boolean;
  oldestUpdatedAt: number | null;
  newestUpdatedAt: number | null;
}

export interface QualityScanCheckpoint {
  scopeKey: string;
  offset: number;
  batchNumber: number;
  engine: QualityScanEngine;
  totalKnown?: number;
  updatedAt: number;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function sanitizeFingerprint(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!SAFE_FINGERPRINT_RE.test(trimmed)) return undefined;
  return trimmed;
}

function sanitizeNumericArray(
  raw: unknown,
  min: number,
  max: number,
  maxItems = 32,
): number[] {
  if (!Array.isArray(raw)) return [];
  const out: number[] = [];
  for (let i = 0; i < raw.length && out.length < maxItems; i += 1) {
    const item = raw[i];
    if (isFiniteNumber(item)) {
      out.push(clamp(item, min, max));
    }
  }
  return out;
}

function sanitizeAesthetics(raw: unknown): QualityAestheticsScore | undefined {
  if (!isPlainObject(raw)) return undefined;
  if (!isFiniteNumber(raw.overall) || typeof raw.isUtility !== 'boolean') {
    return undefined;
  }
  return {
    overall: clamp(raw.overall, -1, 1),
    isUtility: raw.isUtility,
  };
}

function sanitizeNima(raw: unknown): QualityNimaScore | undefined {
  if (!isPlainObject(raw)) return undefined;
  if (!isFiniteNumber(raw.technical) || !isFiniteNumber(raw.aesthetic)) {
    return undefined;
  }
  const nima: QualityNimaScore = {
    technical: clamp(raw.technical, 0, 10),
    aesthetic: clamp(raw.aesthetic, 0, 10),
  };
  if (Array.isArray(raw.regionTechnical)) {
    const regions = sanitizeNumericArray(raw.regionTechnical, 0, 10);
    if (regions.length > 0) {
      nima.regionTechnical = regions;
    }
  }
  return nima;
}

function sanitizeEntry(
  raw: unknown,
  expectedAssetId?: string,
  expectedEngineVersion?: number,
): PersistedQualityIndexEntry | null {
  if (!isPlainObject(raw)) return null;
  const assetId = typeof raw.assetId === 'string' ? raw.assetId.trim() : expectedAssetId ?? '';
  if (!assetId || assetId.startsWith('demo-')) return null;
  if (expectedAssetId !== undefined && assetId !== expectedAssetId) return null;

  const engineVersion = isFiniteNumber(raw.engineVersion)
    ? Math.max(0, Math.floor(raw.engineVersion))
    : QUALITY_ENGINE_VERSION;
  if (expectedEngineVersion !== undefined && engineVersion !== expectedEngineVersion) {
    return null;
  }

  if (
    !isFiniteNumber(raw.globalSharpness) ||
    !isFiniteNumber(raw.clipHigh) ||
    !isFiniteNumber(raw.clipLow) ||
    !isFiniteNumber(raw.meanLuma) ||
    !isFiniteNumber(raw.updatedAt)
  ) {
    return null;
  }

  const entry: PersistedQualityIndexEntry = {
    assetId,
    engineVersion,
    globalSharpness: Math.max(0, raw.globalSharpness),
    regionSharpness: sanitizeNumericArray(raw.regionSharpness, 0, Number.MAX_SAFE_INTEGER),
    clipHigh: clamp(raw.clipHigh, 0, 1),
    clipLow: clamp(raw.clipLow, 0, 1),
    meanLuma: clamp(raw.meanLuma, 0, 1),
    durationMs: isFiniteNumber(raw.durationMs) ? Math.max(0, Math.round(raw.durationMs)) : 0,
    updatedAt: Math.max(0, Math.floor(raw.updatedAt)),
  };

  const fp = sanitizeFingerprint(raw.fingerprint);
  if (fp) {
    entry.fingerprint = fp;
  }

  const aesthetics = sanitizeAesthetics(raw.aesthetics);
  if (aesthetics) {
    entry.aesthetics = aesthetics;
  }

  const nima = sanitizeNima(raw.nima);
  if (nima) {
    entry.nima = nima;
  }

  return entry;
}

function computeUtf8ByteLength(text: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text).byteLength;
  }
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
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

export function buildAssetQualityFingerprint(asset: {
  createdAt?: number;
  width?: number;
  height?: number;
  fileSize?: number;
}): string {
  const createdAt = isFiniteNumber(asset.createdAt) ? Math.floor(asset.createdAt) : 0;
  const width = isFiniteNumber(asset.width) ? Math.floor(asset.width) : 0;
  const height = isFiniteNumber(asset.height) ? Math.floor(asset.height) : 0;
  const fileSize = isFiniteNumber(asset.fileSize) ? Math.floor(asset.fileSize) : 0;
  return `${createdAt}:${width}x${height}:${fileSize}`;
}

export function sanitizeQualityResultForPersistence(
  result: QualityAnalysisResult,
  options: {
    fingerprint?: string;
    engineVersion?: number;
    nowMs?: number;
  } = {},
): PersistedQualityIndexEntry | null {
  const assetId = typeof result.assetId === 'string' ? result.assetId.trim() : '';
  if (!assetId || assetId.startsWith('demo-')) return null;

  if (
    !isFiniteNumber(result.globalSharpness) ||
    !isFiniteNumber(result.clipHigh) ||
    !isFiniteNumber(result.clipLow) ||
    !isFiniteNumber(result.meanLuma)
  ) {
    return null;
  }

  const nowMs = isFiniteNumber(options.nowMs) ? Math.max(0, Math.floor(options.nowMs)) : Date.now();
  const engineVersion = isFiniteNumber(options.engineVersion)
    ? Math.max(0, Math.floor(options.engineVersion))
    : QUALITY_ENGINE_VERSION;

  const entry: PersistedQualityIndexEntry = {
    assetId,
    engineVersion,
    globalSharpness: Math.max(0, result.globalSharpness),
    regionSharpness: sanitizeNumericArray(result.regionSharpness, 0, Number.MAX_SAFE_INTEGER),
    clipHigh: clamp(result.clipHigh, 0, 1),
    clipLow: clamp(result.clipLow, 0, 1),
    meanLuma: clamp(result.meanLuma, 0, 1),
    durationMs: isFiniteNumber(result.durationMs) ? Math.max(0, Math.round(result.durationMs)) : 0,
    updatedAt: nowMs,
  };

  const fp = sanitizeFingerprint(options.fingerprint);
  if (fp) {
    entry.fingerprint = fp;
  }

  const aesthetics = sanitizeAesthetics(result.aesthetics);
  if (aesthetics) {
    entry.aesthetics = aesthetics;
  }

  const nima = sanitizeNima(result.nima);
  if (nima) {
    entry.nima = nima;
  }

  return entry;
}

export function serializePersistedQualityIndex(
  entries: Record<string, PersistedQualityIndexEntry>,
  options: {
    nowMs?: number;
    maxEntries?: number;
    maxBytes?: number;
    engineVersion?: number;
  } = {},
): {
  json: string;
  keptEntries: Record<string, PersistedQualityIndexEntry>;
  byteLength: number;
} {
  const nowMs = isFiniteNumber(options.nowMs) ? Math.floor(options.nowMs) : Date.now();
  const maxEntries = Math.max(0, Math.floor(options.maxEntries ?? QUALITY_INDEX_MAX_ENTRIES));
  const maxBytes = Math.max(0, Math.floor(options.maxBytes ?? QUALITY_INDEX_MAX_BYTES));
  const engineVersion = isFiniteNumber(options.engineVersion)
    ? Math.max(0, Math.floor(options.engineVersion))
    : QUALITY_ENGINE_VERSION;

  const validList: PersistedQualityIndexEntry[] = [];
  for (const [key, rawEntry] of Object.entries(entries)) {
    const sanitized = sanitizeEntry(rawEntry, key);
    if (sanitized) validList.push(sanitized);
  }

  validList.sort((a, b) => b.updatedAt - a.updatedAt);
  const capped = validList.slice(0, maxEntries);

  const buildPayloadJson = (count: number): {
    json: string;
    keptEntries: Record<string, PersistedQualityIndexEntry>;
    byteLength: number;
  } => {
    const keptEntries: Record<string, PersistedQualityIndexEntry> = {};
    for (let i = 0; i < count; i += 1) {
      const entry = capped[i];
      keptEntries[entry.assetId] = entry;
    }
    const payload: PersistedQualityIndexPayload = {
      version: QUALITY_INDEX_SCHEMA_VERSION,
      engineVersion,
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

  const full = buildPayloadJson(capped.length);
  if (maxBytes <= 0 || full.byteLength <= maxBytes) {
    return full;
  }

  let lo = 0;
  let hi = capped.length;
  let best = buildPayloadJson(0);
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    const candidate = buildPayloadJson(mid);
    if (candidate.byteLength <= maxBytes) {
      best = candidate;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best;
}

export function parseAndPrunePersistedQualityIndex(
  rawText: string | null | undefined,
  options: {
    nowMs?: number;
    maxEntries?: number;
    maxBytes?: number;
    ttlMs?: number;
    expectedEngineVersion?: number;
  } = {},
): {
  entries: Record<string, PersistedQualityIndexEntry>;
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
    parsed.version !== QUALITY_INDEX_SCHEMA_VERSION ||
    !isPlainObject(parsed.entries)
  ) {
    return { entries: {}, corrupt: true, prunedCount: 0 };
  }

  const nowMs = isFiniteNumber(options.nowMs) ? Math.floor(options.nowMs) : Date.now();
  const maxEntries = Math.max(0, Math.floor(options.maxEntries ?? QUALITY_INDEX_MAX_ENTRIES));
  const ttlMs = isFiniteNumber(options.ttlMs) ? Math.max(0, options.ttlMs) : QUALITY_INDEX_TTL_MS;
  const expectedEngineVersion = isFiniteNumber(options.expectedEngineVersion)
    ? Math.max(0, Math.floor(options.expectedEngineVersion))
    : QUALITY_ENGINE_VERSION;

  let prunedCount = 0;
  const validList: PersistedQualityIndexEntry[] = [];
  for (const [key, rawEntry] of Object.entries(parsed.entries)) {
    const sanitized = sanitizeEntry(rawEntry, key, expectedEngineVersion);
    if (!sanitized) {
      prunedCount += 1;
      continue;
    }
    if (ttlMs > 0 && nowMs - sanitized.updatedAt > ttlMs) {
      prunedCount += 1;
      continue;
    }
    validList.push(sanitized);
  }

  validList.sort((a, b) => b.updatedAt - a.updatedAt);
  if (validList.length > maxEntries) {
    prunedCount += validList.length - maxEntries;
    validList.length = maxEntries;
  }

  let entries: Record<string, PersistedQualityIndexEntry> = {};
  for (const entry of validList) {
    entries[entry.assetId] = entry;
  }

  if (isFiniteNumber(options.maxBytes) && options.maxBytes > 0) {
    const beforeCount = validList.length;
    const serialized = serializePersistedQualityIndex(entries, {
      nowMs,
      maxEntries,
      maxBytes: options.maxBytes,
      engineVersion: expectedEngineVersion,
    });
    entries = serialized.keptEntries;
    const afterCount = Object.keys(entries).length;
    if (afterCount < beforeCount) {
      prunedCount += beforeCount - afterCount;
    }
  }

  return { entries, corrupt: false, prunedCount };
}

export function summarizePersistedQualityIndex(
  rawText: string | null | undefined,
  fileBytes: number,
): PersistedQualityIndexSummary {
  const safeBytes = isFiniteNumber(fileBytes) ? Math.max(0, Math.floor(fileBytes)) : 0;
  const emptySummary: PersistedQualityIndexSummary = {
    exists: safeBytes > 0,
    fileBytes: safeBytes,
    entryCount: 0,
    maxEntries: QUALITY_INDEX_MAX_ENTRIES,
    maxBytes: QUALITY_INDEX_MAX_BYTES,
    localCount: 0,
    synologyCount: 0,
    corrupt: false,
    oldestUpdatedAt: null,
    newestUpdatedAt: null,
  };

  if (rawText == null || rawText.trim().length === 0) {
    return emptySummary;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return {
      ...emptySummary,
      exists: true,
      corrupt: true,
    };
  }

  if (
    !isPlainObject(parsed) ||
    parsed.version !== QUALITY_INDEX_SCHEMA_VERSION ||
    !isPlainObject(parsed.entries)
  ) {
    return {
      ...emptySummary,
      exists: true,
      corrupt: true,
    };
  }

  let entryCount = 0;
  let localCount = 0;
  let synologyCount = 0;
  let oldestUpdatedAt: number | null = null;
  let newestUpdatedAt: number | null = null;

  for (const [key, rawEntry] of Object.entries(parsed.entries)) {
    const sanitized = sanitizeEntry(rawEntry, key);
    if (!sanitized) continue;
    entryCount += 1;
    if (sanitized.assetId.startsWith('syno:')) {
      synologyCount += 1;
    } else if (!sanitized.assetId.startsWith('demo-')) {
      localCount += 1;
    }
    if (oldestUpdatedAt === null || sanitized.updatedAt < oldestUpdatedAt) {
      oldestUpdatedAt = sanitized.updatedAt;
    }
    if (newestUpdatedAt === null || sanitized.updatedAt > newestUpdatedAt) {
      newestUpdatedAt = sanitized.updatedAt;
    }
  }

  return {
    exists: true,
    fileBytes: safeBytes,
    entryCount,
    maxEntries: QUALITY_INDEX_MAX_ENTRIES,
    maxBytes: QUALITY_INDEX_MAX_BYTES,
    localCount,
    synologyCount,
    corrupt: false,
    oldestUpdatedAt,
    newestUpdatedAt,
  };
}

function isQualityScanEngine(value: unknown): value is QualityScanEngine {
  return value === 'system' || value === 'nima' || value === 'compare';
}

export function sanitizeQualityScanCheckpoint(raw: unknown): QualityScanCheckpoint | null {
  if (!isPlainObject(raw)) return null;
  const scopeKey = typeof raw.scopeKey === 'string' ? raw.scopeKey.trim() : '';
  if (!scopeKey || !SAFE_SCOPE_KEY_RE.test(scopeKey)) return null;
  if (!isFiniteNumber(raw.offset) || !isFiniteNumber(raw.batchNumber) || !isFiniteNumber(raw.updatedAt)) {
    return null;
  }
  const engine: QualityScanEngine = isQualityScanEngine(raw.engine) ? raw.engine : 'system';
  const checkpoint: QualityScanCheckpoint = {
    scopeKey,
    offset: Math.max(0, Math.floor(raw.offset)),
    batchNumber: Math.max(0, Math.floor(raw.batchNumber)),
    engine,
    updatedAt: Math.max(0, Math.floor(raw.updatedAt)),
  };
  if (isFiniteNumber(raw.totalKnown) && raw.totalKnown >= 0) {
    checkpoint.totalKnown = Math.floor(raw.totalKnown);
  }
  return checkpoint;
}

export function sanitizeQualityScanCheckpointMap(
  raw: unknown,
): Record<string, QualityScanCheckpoint> {
  if (!isPlainObject(raw)) return {};
  const result: Record<string, QualityScanCheckpoint> = {};
  for (const [key, value] of Object.entries(raw)) {
    const sanitized = sanitizeQualityScanCheckpoint(value);
    if (sanitized && sanitized.scopeKey === key) {
      result[key] = sanitized;
    }
  }
  return result;
}

export function sanitizeFalsePositiveAssetIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || trimmed.startsWith('demo-') || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
    if (out.length >= QUALITY_FALSE_POSITIVE_MAX_IDS) break;
  }
  return out;
}
