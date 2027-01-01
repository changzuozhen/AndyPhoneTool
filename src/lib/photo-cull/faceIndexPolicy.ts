/**
 * 端侧人脸特征索引持久化纯策略层（无 RN/expo 运行时依赖，供 App 与 node --test 共用）。
 * 隐私红线：持久化条目仅允许 assetId、可选指纹 fingerprint、图片宽高、归一化人脸框与数值评分、耗时和时间戳；
 * 严禁写入 filename、uri、subtitle、相册名、主机名或目录路径等敏感信息。
 */
import type { DetectedFace, FaceDetectionResult } from './types';

export const FACE_DETECT_CACHE_DIR_NAME = 'face-detect-cache';
export const FACE_DETECT_CACHE_FILE_NAME = 'face-index-v1.json';
export const FACE_INDEX_SCHEMA_VERSION = 2;
export const FACE_INDEX_MAX_ENTRIES = 2000;
export const FACE_INDEX_MAX_BYTES = Math.round(1.5 * 1024 * 1024);
export const FACE_INDEX_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const SAFE_FINGERPRINT_RE = /^[A-Za-z0-9:._-]{1,64}$/;

export interface PersistedFaceIndexEntry {
  assetId: string;
  fingerprint?: string;
  imageWidth: number;
  imageHeight: number;
  faces: DetectedFace[];
  durationMs: number;
  updatedAt: number;
}

export interface PersistedFaceIndexPayload {
  version: number;
  updatedAt: number;
  entries: Record<string, PersistedFaceIndexEntry>;
}

export interface PersistedFaceIndexSummary {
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

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function sanitizeFingerprint(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!SAFE_FINGERPRINT_RE.test(trimmed)) return undefined;
  return trimmed;
}

function sanitizeFace(raw: unknown): DetectedFace | null {
  if (!isPlainObject(raw)) return null;
  if (!isFiniteNumber(raw.index) || !isFiniteNumber(raw.confidence)) return null;
  if (!isPlainObject(raw.box) || !isPlainObject(raw.center)) return null;

  const { box, center } = raw;
  if (
    !isFiniteNumber(box.x) ||
    !isFiniteNumber(box.y) ||
    !isFiniteNumber(box.width) ||
    !isFiniteNumber(box.height) ||
    !isFiniteNumber(center.x) ||
    !isFiniteNumber(center.y)
  ) {
    return null;
  }

  const face: DetectedFace = {
    index: Math.floor(raw.index),
    box: {
      x: box.x,
      y: box.y,
      width: box.width,
      height: box.height,
    },
    center: {
      x: center.x,
      y: center.y,
    },
    blinkSuspected: Boolean(raw.blinkSuspected),
    confidence: raw.confidence,
  };

  if (isPlainObject(raw.eyeCenter) && isFiniteNumber(raw.eyeCenter.x) && isFiniteNumber(raw.eyeCenter.y)) {
    face.eyeCenter = {
      x: raw.eyeCenter.x,
      y: raw.eyeCenter.y,
    };
  }
  if (isFiniteNumber(raw.leftEyeOpenScore)) {
    face.leftEyeOpenScore = raw.leftEyeOpenScore;
  }
  if (isFiniteNumber(raw.rightEyeOpenScore)) {
    face.rightEyeOpenScore = raw.rightEyeOpenScore;
  }
  if (isFiniteNumber(raw.yawDeg)) {
    face.yawDeg = raw.yawDeg;
  }
  if (isFiniteNumber(raw.rollDeg)) {
    face.rollDeg = raw.rollDeg;
  }

  return face;
}

function sanitizeEntry(raw: unknown, expectedAssetId?: string): PersistedFaceIndexEntry | null {
  if (!isPlainObject(raw)) return null;
  const assetId = typeof raw.assetId === 'string' ? raw.assetId.trim() : expectedAssetId ?? '';
  if (!assetId || assetId.startsWith('demo-')) return null;
  if (expectedAssetId !== undefined && assetId !== expectedAssetId) return null;
  if (!isFiniteNumber(raw.imageWidth) || !isFiniteNumber(raw.imageHeight)) return null;
  if (!isFiniteNumber(raw.updatedAt)) return null;
  if (!Array.isArray(raw.faces)) return null;

  const faces: DetectedFace[] = [];
  for (const item of raw.faces) {
    const sanitized = sanitizeFace(item);
    if (sanitized) faces.push(sanitized);
  }

  const entry: PersistedFaceIndexEntry = {
    assetId,
    imageWidth: Math.max(0, Math.floor(raw.imageWidth)),
    imageHeight: Math.max(0, Math.floor(raw.imageHeight)),
    faces,
    durationMs: isFiniteNumber(raw.durationMs) ? Math.max(0, Math.round(raw.durationMs)) : 0,
    updatedAt: Math.max(0, Math.floor(raw.updatedAt)),
  };

  const fp = sanitizeFingerprint(raw.fingerprint);
  if (fp) {
    entry.fingerprint = fp;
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

export function buildAssetFaceFingerprint(asset: {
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

export function sanitizeFaceResultForPersistence(
  result: FaceDetectionResult,
  fingerprint?: string,
  nowMs = Date.now(),
): PersistedFaceIndexEntry | null {
  if (result.precision === 'coarse') return null;
  if (result.failed === true) return null;
  const assetId = typeof result.assetId === 'string' ? result.assetId.trim() : '';
  if (!assetId || assetId.startsWith('demo-')) return null;
  if (
    !isFiniteNumber(result.imageWidth) ||
    !isFiniteNumber(result.imageHeight) ||
    result.imageWidth <= 0 ||
    result.imageHeight <= 0
  ) {
    return null;
  }
  if (!Array.isArray(result.faces)) return null;

  const faces: DetectedFace[] = [];
  for (const item of result.faces) {
    const sanitized = sanitizeFace(item);
    if (sanitized) faces.push(sanitized);
  }

  const entry: PersistedFaceIndexEntry = {
    assetId,
    imageWidth: Math.max(0, Math.floor(result.imageWidth)),
    imageHeight: Math.max(0, Math.floor(result.imageHeight)),
    faces,
    durationMs: isFiniteNumber(result.durationMs) ? Math.max(0, Math.round(result.durationMs)) : 0,
    updatedAt: isFiniteNumber(nowMs) ? Math.max(0, Math.floor(nowMs)) : Date.now(),
  };

  const fp = sanitizeFingerprint(fingerprint);
  if (fp) {
    entry.fingerprint = fp;
  }

  return entry;
}

export function serializePersistedFaceIndex(
  entries: Record<string, PersistedFaceIndexEntry>,
  options: { nowMs?: number; maxEntries?: number; maxBytes?: number } = {},
): {
  json: string;
  keptEntries: Record<string, PersistedFaceIndexEntry>;
  byteLength: number;
} {
  const nowMs = isFiniteNumber(options.nowMs) ? Math.floor(options.nowMs) : Date.now();
  const maxEntries = Math.max(0, Math.floor(options.maxEntries ?? FACE_INDEX_MAX_ENTRIES));
  const maxBytes = Math.max(0, Math.floor(options.maxBytes ?? FACE_INDEX_MAX_BYTES));

  const validList: PersistedFaceIndexEntry[] = [];
  for (const [key, rawEntry] of Object.entries(entries)) {
    const sanitized = sanitizeEntry(rawEntry, key);
    if (sanitized) validList.push(sanitized);
  }

  validList.sort((a, b) => b.updatedAt - a.updatedAt);
  const capped = validList.slice(0, maxEntries);

  const buildPayloadJson = (count: number): { json: string; keptEntries: Record<string, PersistedFaceIndexEntry>; byteLength: number } => {
    const keptEntries: Record<string, PersistedFaceIndexEntry> = {};
    for (let i = 0; i < count; i += 1) {
      const entry = capped[i];
      keptEntries[entry.assetId] = entry;
    }
    const payload: PersistedFaceIndexPayload = {
      version: FACE_INDEX_SCHEMA_VERSION,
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

export function parseAndPrunePersistedFaceIndex(
  rawText: string | null | undefined,
  options: { nowMs?: number; maxEntries?: number; maxBytes?: number; ttlMs?: number } = {},
): {
  entries: Record<string, PersistedFaceIndexEntry>;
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
    parsed.version !== FACE_INDEX_SCHEMA_VERSION ||
    !isPlainObject(parsed.entries)
  ) {
    return { entries: {}, corrupt: true, prunedCount: 0 };
  }

  const nowMs = isFiniteNumber(options.nowMs) ? Math.floor(options.nowMs) : Date.now();
  const maxEntries = Math.max(0, Math.floor(options.maxEntries ?? FACE_INDEX_MAX_ENTRIES));
  const ttlMs = isFiniteNumber(options.ttlMs) ? Math.max(0, options.ttlMs) : FACE_INDEX_TTL_MS;

  let prunedCount = 0;
  const validList: PersistedFaceIndexEntry[] = [];
  for (const [key, rawEntry] of Object.entries(parsed.entries)) {
    const sanitized = sanitizeEntry(rawEntry, key);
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

  let entries: Record<string, PersistedFaceIndexEntry> = {};
  for (const entry of validList) {
    entries[entry.assetId] = entry;
  }

  if (isFiniteNumber(options.maxBytes) && options.maxBytes > 0) {
    const beforeCount = validList.length;
    const serialized = serializePersistedFaceIndex(entries, {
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

export function summarizePersistedFaceIndex(
  rawText: string | null | undefined,
  fileBytes: number,
): PersistedFaceIndexSummary {
  const safeBytes = isFiniteNumber(fileBytes) ? Math.max(0, Math.floor(fileBytes)) : 0;
  const emptySummary: PersistedFaceIndexSummary = {
    exists: safeBytes > 0,
    fileBytes: safeBytes,
    entryCount: 0,
    maxEntries: FACE_INDEX_MAX_ENTRIES,
    maxBytes: FACE_INDEX_MAX_BYTES,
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
    parsed.version !== FACE_INDEX_SCHEMA_VERSION ||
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
    maxEntries: FACE_INDEX_MAX_ENTRIES,
    maxBytes: FACE_INDEX_MAX_BYTES,
    localCount,
    synologyCount,
    corrupt: false,
    oldestUpdatedAt,
    newestUpdatedAt,
  };
}
