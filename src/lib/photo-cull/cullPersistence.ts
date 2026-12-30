/**
 * 相册整理分源持久化（v2）与旧版 v1 数据迁移（无 RN 运行时依赖，供 App 与 node --test 共用）：
 * - 本机相册：local_reviewed_v2（仅显式 keep 或已提交项） + local_pending_v2（未提交草稿即时落盘）
 * - 群晖 NAS：syno_pending_v2（按 serverKey 隔离草稿；已审进度以服务端 rating > 0 为唯一事实源）
 * - 相机预设与偏好：camera_presets_v1 + prefs_v1
 */
import type {
  CameraReviewPreset,
  CullDecision,
  PendingMutation,
  PhotoCullPrefs,
  QuickCapsule,
  SynologyPhotosSpace,
} from './types';

export const LEGACY_REVIEWED_V1_KEY = 'andy_tool_photo_cull_reviewed_v1';
export const LOCAL_REVIEWED_V2_KEY = 'andy_tool_photo_cull_local_reviewed_v2';
export const LOCAL_PENDING_V2_KEY = 'andy_tool_photo_cull_local_pending_v2';
export const SYNO_PENDING_V2_KEY = 'andy_tool_photo_cull_syno_pending_v2';
export const CAMERA_PRESETS_V1_KEY = 'andy_tool_photo_cull_camera_presets_v1';
export const CAPSULES_V1_KEY = 'andy_tool_photo_cull_capsules_v1';
export const PREFS_V1_KEY = 'andy_tool_photo_cull_prefs_v1';

export interface StorageLike {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

export interface NasEndpointIdentity {
  scheme: 'https' | 'http';
  host: string;
  port: number;
  account: string;
  connectionMode?: 'direct' | 'quickconnect';
  quickConnectId?: string;
  photosSpace?: SynologyPhotosSpace;
  photosFolder?: string;
}

export const DEFAULT_PHOTO_CULL_PREFS: PhotoCullPrefs = {
  gestureMode: 'four_way',
  sortOrder: 'newest',
  activePresetId: null,
  nasSpace: 'shared',
};

const VALID_PERSISTED_DECISIONS = new Set<CullDecision>(['keep', 'trash', 'favorite']);

function extractNormalizedEndpoint(
  rawHost: string,
  fallbackScheme: 'https' | 'http',
  fallbackPort: number,
): { host: string; port: number } {
  const trimmed = (rawHost ?? '').trim();
  if (!trimmed) return { host: '', port: fallbackPort };
  const candidateUrl = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : `${fallbackScheme}://${trimmed}`;
  try {
    const parsed = new URL(candidateUrl);
    const scheme = parsed.protocol === 'http:' ? 'http' : 'https';
    const port = parsed.port
      ? Number(parsed.port)
      : /^https?:\/\//i.test(trimmed)
        ? scheme === 'http'
          ? 5000
          : 5001
        : fallbackPort;
    return { host: parsed.hostname.toLowerCase(), port };
  } catch {
    return { host: trimmed.toLowerCase(), port: fallbackPort };
  }
}

export function buildNasPendingServerKey(cfg: NasEndpointIdentity): string {
  const cleanAccount = (cfg.account ?? '').trim().toLowerCase();
  const qcId = (cfg.quickConnectId ?? '').trim().toLowerCase();
  if (cfg.connectionMode === 'quickconnect' && qcId) {
    return `qc:${qcId}:${cleanAccount || 'anonymous'}`;
  }
  const normalized = extractNormalizedEndpoint(
    cfg.host ?? '',
    cfg.scheme ?? 'https',
    cfg.port || (cfg.scheme === 'http' ? 5000 : 5001),
  );
  if (!normalized.host) {
    return `direct:unconfigured:${cleanAccount || 'anonymous'}`;
  }
  return `direct:${normalized.host}:${normalized.port}:${cleanAccount || 'anonymous'}`;
}

export function sanitizeLocalReviewedMap(raw: unknown): Record<string, CullDecision> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const result: Record<string, CullDecision> = {};
  for (const [id, decision] of Object.entries(raw as Record<string, unknown>)) {
    if (!id || id.startsWith('syno:') || id.startsWith('demo-')) continue;
    if (typeof decision === 'string' && VALID_PERSISTED_DECISIONS.has(decision as CullDecision)) {
      result[id] = decision as CullDecision;
    }
  }
  return result;
}

export function sanitizePendingMutationMap(
  raw: unknown,
  expectedSource?: 'local' | 'synology',
): Record<string, PendingMutation> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const result: Record<string, PendingMutation> = {};
  for (const [id, item] of Object.entries(raw as Record<string, unknown>)) {
    if (!id || !item || typeof item !== 'object' || Array.isArray(item)) continue;
    const candidate = item as PendingMutation;
    if (!candidate.asset || typeof candidate.asset.id !== 'string') continue;
    if (expectedSource && candidate.asset.source !== expectedSource) continue;
    result[id] = candidate;
  }
  return result;
}

export function sanitizeSynoPendingByServer(
  raw: unknown,
): Record<string, Record<string, PendingMutation>> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const result: Record<string, Record<string, PendingMutation>> = {};
  for (const [serverKey, map] of Object.entries(raw as Record<string, unknown>)) {
    if (!serverKey) continue;
    const clean = sanitizePendingMutationMap(map, 'synology');
    if (Object.keys(clean).length > 0) {
      result[serverKey] = clean;
    }
  }
  return result;
}

export function buildMigratedPresetFromLegacyNasConfig(
  cfg?: NasEndpointIdentity | null,
): CameraReviewPreset | null {
  if (!cfg) return null;
  const hasServer = Boolean((cfg.host ?? '').trim() || (cfg.quickConnectId ?? '').trim());
  const rawFolder = (cfg.photosFolder ?? '').trim();
  if (!hasServer || !rawFolder) return null;
  const normalizedFolder = rawFolder.startsWith('/') ? rawFolder : `/${rawFolder}`;
  return {
    id: 'preset-migrated-default',
    name: '历史默认相机目录',
    space: cfg.photosSpace === 'personal' ? 'personal' : 'shared',
    folderPath: normalizedFolder,
    enableStemGrouping: true,
    defaultFilter: 'unrated',
    starOnlyGuard: true,
    pinned: true,
  };
}

function safeJsonParse(raw: string | null): unknown {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export interface HydratedPhotoCullStorage {
  localReviewed: Record<string, CullDecision>;
  localPending: Record<string, PendingMutation>;
  synoPendingByServer: Record<string, Record<string, PendingMutation>>;
  cameraPresets: CameraReviewPreset[];
  capsules: QuickCapsule[] | null;
  prefs: PhotoCullPrefs;
  migratedFromV1: boolean;
  migratedLegacyPreset: boolean;
}

export async function hydratePhotoCullStorage(
  storage: StorageLike,
  legacyNasCfg?: NasEndpointIdentity | null,
): Promise<HydratedPhotoCullStorage> {
  const [
    legacyV1Raw,
    localReviewedV2Raw,
    localPendingV2Raw,
    synoPendingV2Raw,
    presetsRaw,
    capsulesRaw,
    prefsRaw,
  ] = await Promise.all([
    storage.getItem(LEGACY_REVIEWED_V1_KEY),
    storage.getItem(LOCAL_REVIEWED_V2_KEY),
    storage.getItem(LOCAL_PENDING_V2_KEY),
    storage.getItem(SYNO_PENDING_V2_KEY),
    storage.getItem(CAMERA_PRESETS_V1_KEY),
    storage.getItem(CAPSULES_V1_KEY),
    storage.getItem(PREFS_V1_KEY),
  ]);

  let localReviewed = sanitizeLocalReviewedMap(safeJsonParse(localReviewedV2Raw));
  const localPending = sanitizePendingMutationMap(safeJsonParse(localPendingV2Raw), 'local');
  // 确保任何处于 local_pending_v2 的待提交草稿不会残留在 local_reviewed_v2 中造成幽灵照片
  for (const pendingId of Object.keys(localPending)) {
    delete localReviewed[pendingId];
  }

  let migratedFromV1 = false;
  if (legacyV1Raw !== null) {
    const migrated = sanitizeLocalReviewedMap(safeJsonParse(legacyV1Raw));
    for (const pendingId of Object.keys(localPending)) {
      delete migrated[pendingId];
    }
    localReviewed = { ...migrated, ...localReviewed };
    migratedFromV1 = true;
    await Promise.all([
      storage.setItem(LOCAL_REVIEWED_V2_KEY, JSON.stringify(localReviewed)),
      storage.removeItem(LEGACY_REVIEWED_V1_KEY),
    ]);
  }

  const synoPendingByServer = sanitizeSynoPendingByServer(safeJsonParse(synoPendingV2Raw));

  let cameraPresets: CameraReviewPreset[] = [];
  let migratedLegacyPreset = false;
  const parsedPresets = safeJsonParse(presetsRaw);
  if (Array.isArray(parsedPresets)) {
    cameraPresets = parsedPresets as CameraReviewPreset[];
  } else if (presetsRaw === null) {
    const migratedPreset = buildMigratedPresetFromLegacyNasConfig(legacyNasCfg);
    if (migratedPreset) {
      cameraPresets = [migratedPreset];
      migratedLegacyPreset = true;
      await storage.setItem(CAMERA_PRESETS_V1_KEY, JSON.stringify(cameraPresets));
    }
  }

  const parsedCapsules = safeJsonParse(capsulesRaw);
  const capsules = Array.isArray(parsedCapsules) ? (parsedCapsules as QuickCapsule[]) : null;

  const parsedPrefs = safeJsonParse(prefsRaw);
  const rawPrefs =
    parsedPrefs && typeof parsedPrefs === 'object' && !Array.isArray(parsedPrefs)
      ? (parsedPrefs as Partial<PhotoCullPrefs>)
      : {};
  const prefs: PhotoCullPrefs = {
    gestureMode: rawPrefs.gestureMode === 'phoom_up' ? 'phoom_up' : 'four_way',
    sortOrder: rawPrefs.sortOrder === 'oldest' ? 'oldest' : 'newest',
    activePresetId: rawPrefs.activePresetId ?? null,
    nasSpace:
      rawPrefs.nasSpace ??
      (legacyNasCfg?.photosSpace === 'personal' ? 'personal' : DEFAULT_PHOTO_CULL_PREFS.nasSpace),
  };

  return {
    localReviewed,
    localPending,
    synoPendingByServer,
    cameraPresets,
    capsules,
    prefs,
    migratedFromV1,
    migratedLegacyPreset,
  };
}

export async function saveLocalReviewedV2(
  storage: StorageLike,
  map: Record<string, CullDecision>,
): Promise<void> {
  const clean = sanitizeLocalReviewedMap(map);
  await storage.setItem(LOCAL_REVIEWED_V2_KEY, JSON.stringify(clean));
}

export async function saveLocalPendingV2(
  storage: StorageLike,
  map: Record<string, PendingMutation>,
): Promise<void> {
  const clean = sanitizePendingMutationMap(map, 'local');
  await storage.setItem(LOCAL_PENDING_V2_KEY, JSON.stringify(clean));
}

export async function saveSynoPendingV2(
  storage: StorageLike,
  byServer: Record<string, Record<string, PendingMutation>>,
): Promise<void> {
  const clean = sanitizeSynoPendingByServer(byServer);
  await storage.setItem(SYNO_PENDING_V2_KEY, JSON.stringify(clean));
}

export async function saveCameraPresetsV1(
  storage: StorageLike,
  presets: CameraReviewPreset[],
): Promise<void> {
  await storage.setItem(CAMERA_PRESETS_V1_KEY, JSON.stringify(presets));
}

export async function savePhotoCullPrefsV1(
  storage: StorageLike,
  prefs: PhotoCullPrefs,
): Promise<void> {
  await storage.setItem(PREFS_V1_KEY, JSON.stringify(prefs));
}

export function normalizePresetFolderPath(rawPath: string): string {
  const clean = rawPath
    .trim()
    .replace(/\/+/g, '/')
    .replace(/\/$/, '');
  if (!clean || clean === '/') return '/';
  return clean.startsWith('/') ? clean : `/${clean}`;
}

export function sortCameraPresets(presets: readonly CameraReviewPreset[]): CameraReviewPreset[] {
  return [...presets].sort((a, b) => {
    const pinA = a.pinned ? 1 : 0;
    const pinB = b.pinned ? 1 : 0;
    if (pinA !== pinB) return pinB - pinA;
    return 0;
  });
}

export function upsertCameraPreset(
  existing: readonly CameraReviewPreset[],
  draft: Omit<CameraReviewPreset, 'id' | 'folderPath'> & { id?: string; folderPath: string },
  nowId?: string,
): CameraReviewPreset[] {
  const normalizedPath = normalizePresetFolderPath(draft.folderPath);
  const cleanName = draft.name.trim() || normalizedPath;
  const targetId = draft.id && draft.id.trim() ? draft.id.trim() : nowId ?? `preset-${Date.now()}`;
  const item: CameraReviewPreset = {
    id: targetId,
    name: cleanName,
    space: draft.space,
    folderPath: normalizedPath,
    enableStemGrouping: draft.enableStemGrouping,
    defaultFilter: draft.defaultFilter,
    starOnlyGuard: draft.starOnlyGuard,
    pinned: Boolean(draft.pinned),
  };
  const idx = existing.findIndex((p) => p.id === targetId);
  const next = idx >= 0 ? existing.map((p, i) => (i === idx ? item : p)) : [...existing, item];
  return sortCameraPresets(next);
}

export function deleteCameraPreset(
  existing: readonly CameraReviewPreset[],
  presetId: string,
): CameraReviewPreset[] {
  return existing.filter((p) => p.id !== presetId);
}

export function togglePinCameraPreset(
  existing: readonly CameraReviewPreset[],
  presetId: string,
): CameraReviewPreset[] {
  return sortCameraPresets(
    existing.map((p) => (p.id === presetId ? { ...p, pinned: !p.pinned } : p)),
  );
}
