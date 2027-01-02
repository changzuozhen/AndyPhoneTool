/**
 * 相册整理分源持久化（v2）与旧版 v1 数据迁移（无 RN 运行时依赖，供 App 与 node --test 共用）：
 * - 本机相册：local_reviewed_v2（仅显式 keep 或已提交项） + local_pending_v2（未提交草稿即时落盘）
 * - 群晖 NAS：syno_pending_v2（按 serverKey 隔离草稿；已审进度以服务端 rating > 0 为唯一事实源）
 * - 相机预设与偏好：camera_presets_v1 + prefs_v1
 */
// @ts-ignore TS5097 (node --test ESM requires .ts specifier while tsconfig omits allowImportingTsExtensions)
import { ASYNC_STORAGE_KEYS, KEYCHAIN_SLOT_KEYS } from '../../constants/storageKeys.ts';
import type {
  CameraReviewPreset,
  CullDecision,
  CullResumeBookmark,
  CullScopeId,
  CullSessionContext,
  CullSortOrder,
  NasAlbumEntry,
  NasBrowseMode,
  NasRatingFilter,
  PendingMutation,
  PhotoCullPrefs,
  PhotoSourceKind,
  QuickCapsule,
  RecentNasScopeEntry,
  SynologyPhotosSpace,
} from './types';

export const LEGACY_REVIEWED_V1_KEY = ASYNC_STORAGE_KEYS.LEGACY_REVIEWED_V1;
export const LOCAL_REVIEWED_V2_KEY = ASYNC_STORAGE_KEYS.LOCAL_REVIEWED_V2;
export const LOCAL_PENDING_V2_KEY = ASYNC_STORAGE_KEYS.LOCAL_PENDING_V2;
export const SYNO_PENDING_V2_KEY = ASYNC_STORAGE_KEYS.SYNO_PENDING_V2;
export const SYNO_PENDING_TOMBSTONES_V1_KEY = ASYNC_STORAGE_KEYS.SYNO_PENDING_TOMBSTONES_V1;
export const CAMERA_PRESETS_V1_KEY = ASYNC_STORAGE_KEYS.CAMERA_PRESETS_V1;
export const CAMERA_PRESET_TOMBSTONES_V1_KEY = ASYNC_STORAGE_KEYS.CAMERA_PRESET_TOMBSTONES_V1;
export const CAPSULES_V1_KEY = ASYNC_STORAGE_KEYS.CAPSULES_V1;
export const PREFS_V1_KEY = ASYNC_STORAGE_KEYS.PREFS_V1;
export const RESUME_BOOKMARKS_V1_KEY = ASYNC_STORAGE_KEYS.RESUME_BOOKMARKS_V1;
export const RECENT_NAS_SCOPES_V1_KEY = ASYNC_STORAGE_KEYS.RECENT_NAS_SCOPES_V1;
export const COMPACT_CULL_CONTEXT_BACKUP_V1_KEY =
  KEYCHAIN_SLOT_KEYS.COMPACT_CULL_CONTEXT_BACKUP_V1;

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
  autoSyncNasRatings: true,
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

const VALID_SOURCES = new Set<PhotoSourceKind>(['local', 'synology', 'demo']);
const VALID_SCOPES = new Set<CullScopeId>([
  'all',
  'blindbox30',
  'screenshots',
  'videos',
  'bursts',
  'nas_folder',
]);
const VALID_NAS_BROWSE_MODES = new Set<NasBrowseMode>(['timeline', 'folder', 'album']);
const VALID_NAS_FILTERS = new Set<NasRatingFilter>(['unrated', 'all', 'one_star']);

function sanitizeNasAlbumEntry(raw: unknown): NasAlbumEntry | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const candidate = raw as Partial<NasAlbumEntry>;
  if (typeof candidate.id !== 'number' || !Number.isFinite(candidate.id)) return null;
  if (typeof candidate.name !== 'string' || !candidate.name.trim()) return null;
  return {
    id: candidate.id,
    name: candidate.name.trim(),
    itemCount: typeof candidate.itemCount === 'number' ? candidate.itemCount : 0,
    passphrase:
      typeof candidate.passphrase === 'string' && candidate.passphrase.trim()
        ? candidate.passphrase.trim()
        : undefined,
    type: typeof candidate.type === 'string' ? candidate.type : undefined,
    shared: typeof candidate.shared === 'boolean' ? candidate.shared : undefined,
  };
}

export function sanitizeSessionContext(raw: unknown): CullSessionContext | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const c = raw as Partial<CullSessionContext>;
  if (!c.source || !VALID_SOURCES.has(c.source)) return null;
  const scope: CullScopeId =
    c.scope && VALID_SCOPES.has(c.scope)
      ? c.scope
      : c.source === 'synology'
        ? 'nas_folder'
        : 'all';
  const nasBrowseMode: NasBrowseMode =
    c.nasBrowseMode && VALID_NAS_BROWSE_MODES.has(c.nasBrowseMode)
      ? c.nasBrowseMode
      : 'timeline';
  const nasSpace: SynologyPhotosSpace = c.nasSpace === 'personal' ? 'personal' : 'shared';
  const nasRatingFilter: NasRatingFilter =
    c.nasRatingFilter && VALID_NAS_FILTERS.has(c.nasRatingFilter)
      ? c.nasRatingFilter
      : 'unrated';
  const nasFolder =
    c.nasFolder && typeof c.nasFolder === 'object' && typeof c.nasFolder.path === 'string'
      ? {
          id:
            typeof c.nasFolder.id === 'number' && Number.isFinite(c.nasFolder.id)
              ? c.nasFolder.id
              : undefined,
          path: normalizePresetFolderPath(c.nasFolder.path),
        }
      : null;

  return {
    source: c.source,
    scope,
    monthKey: typeof c.monthKey === 'string' && c.monthKey.trim() ? c.monthKey.trim() : null,
    nasSpace,
    nasBrowseMode,
    nasFolder,
    nasAlbum: sanitizeNasAlbumEntry(c.nasAlbum),
    nasRatingFilter,
    activePresetId:
      typeof c.activePresetId === 'string' && c.activePresetId.trim()
        ? c.activePresetId.trim()
        : null,
  };
}

function toOptionalNonNegInt(val: unknown): number | undefined {
  if (typeof val !== 'number' || !Number.isFinite(val) || val < 0) return undefined;
  return Math.floor(val);
}

export function sanitizeResumeBookmarksMap(raw: unknown): Record<string, CullResumeBookmark> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const result: Record<string, CullResumeBookmark> = {};
  for (const [key, item] of Object.entries(raw as Record<string, unknown>)) {
    if (!key || !item || typeof item !== 'object' || Array.isArray(item)) continue;
    const b = item as Partial<CullResumeBookmark>;
    if (!b.source || !VALID_SOURCES.has(b.source)) continue;
    if (typeof b.anchorAssetId !== 'string' || !b.anchorAssetId) continue;
    const windowStartOffset = toOptionalNonNegInt(b.windowStartOffset);
    const rawAnchorOffset = toOptionalNonNegInt(b.rawAnchorOffset);
    const knownTotalCount = toOptionalNonNegInt(b.knownTotalCount);
    result[key] = {
      scopeKey: typeof b.scopeKey === 'string' && b.scopeKey ? b.scopeKey : key,
      title: typeof b.title === 'string' && b.title ? b.title : '相册评审',
      source: b.source,
      anchorAssetId: b.anchorAssetId,
      anchorCreatedAt:
        typeof b.anchorCreatedAt === 'number' && Number.isFinite(b.anchorCreatedAt)
          ? b.anchorCreatedAt
          : 0,
      currentIndex:
        typeof b.currentIndex === 'number' && Number.isFinite(b.currentIndex)
          ? Math.max(0, Math.floor(b.currentIndex))
          : 0,
      totalAtSave:
        typeof b.totalAtSave === 'number' && Number.isFinite(b.totalAtSave)
          ? Math.max(0, Math.floor(b.totalAtSave))
          : 0,
      loadedOffset:
        typeof b.loadedOffset === 'number' && Number.isFinite(b.loadedOffset)
          ? Math.max(0, Math.floor(b.loadedOffset))
          : 0,
      ...(windowStartOffset !== undefined ? { windowStartOffset } : {}),
      ...(rawAnchorOffset !== undefined ? { rawAnchorOffset } : {}),
      ...(knownTotalCount !== undefined ? { knownTotalCount } : {}),
      sessionSkippedIds: Array.isArray(b.sessionSkippedIds)
        ? b.sessionSkippedIds.filter((id): id is string => typeof id === 'string' && id.length > 0)
        : [],
      updatedAt:
        typeof b.updatedAt === 'number' && Number.isFinite(b.updatedAt) ? b.updatedAt : 0,
    };
  }
  return result;
}

export function sanitizeRecentNasScopes(raw: unknown): RecentNasScopeEntry[] {
  if (!Array.isArray(raw)) return [];
  const result: RecentNasScopeEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const r = item as Partial<RecentNasScopeEntry>;
    if (typeof r.key !== 'string' || !r.key) continue;
    if (typeof r.label !== 'string' || !r.label.trim()) continue;
    if (r.browseMode !== 'folder' && r.browseMode !== 'album') continue;
    const space: SynologyPhotosSpace = r.space === 'personal' ? 'personal' : 'shared';
    const album = r.browseMode === 'album' ? sanitizeNasAlbumEntry(r.album) : null;
    const folder =
      r.browseMode === 'folder' && r.folder && typeof r.folder.path === 'string'
        ? {
            id:
              typeof r.folder.id === 'number' && Number.isFinite(r.folder.id)
                ? r.folder.id
                : undefined,
            path: normalizePresetFolderPath(r.folder.path),
          }
        : null;
    if (r.browseMode === 'album' && !album) continue;
    if (r.browseMode === 'folder' && !folder) continue;
    result.push({
      key: r.key,
      label: r.label.trim(),
      space,
      browseMode: r.browseMode,
      folder,
      album,
      updatedAt:
        typeof r.updatedAt === 'number' && Number.isFinite(r.updatedAt) ? r.updatedAt : 0,
    });
  }
  return result.sort((a, b) => b.updatedAt - a.updatedAt);
}

export interface SynoPendingTombstoneEntry {
  assetId: string;
  space: SynologyPhotosSpace;
  itemIds: number[];
  decision: CullDecision;
  rating: number;
  updatedAt: number;
  clearedAt: number;
}

export function sanitizeCameraPresetTombstones(raw: unknown): CameraReviewPreset[] {
  if (!Array.isArray(raw)) return [];
  const byId = new Map<string, CameraReviewPreset>();
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const p = item as Partial<CameraReviewPreset>;
    if (typeof p.id !== 'string' || !p.id.trim()) continue;
    if (typeof p.folderPath !== 'string' || !p.folderPath.trim()) continue;
    const deletedAt = toOptionalNonNegInt(p.deletedAt);
    const updatedAt = toOptionalNonNegInt(p.updatedAt) ?? 0;
    if (!deletedAt || deletedAt <= 0 || deletedAt < updatedAt) continue;
    const normalizedPath = normalizePresetFolderPath(p.folderPath);
    const cleanTimeAnchorId =
      typeof p.timeAnchorId === 'string' && p.timeAnchorId.trim() ? p.timeAnchorId.trim() : null;
    const clean: CameraReviewPreset = {
      id: p.id.trim(),
      name: typeof p.name === 'string' && p.name.trim() ? p.name.trim() : normalizedPath,
      space: p.space === 'personal' ? 'personal' : 'shared',
      folderPath: normalizedPath,
      enableStemGrouping: Boolean(p.enableStemGrouping),
      defaultFilter:
        p.defaultFilter && VALID_NAS_FILTERS.has(p.defaultFilter) ? p.defaultFilter : 'unrated',
      starOnlyGuard: Boolean(p.starOnlyGuard),
      ...(cleanTimeAnchorId ? { timeAnchorId: cleanTimeAnchorId } : {}),
      ...(p.pinned ? { pinned: true } : {}),
      updatedAt,
      deletedAt,
    };
    const prev = byId.get(clean.id);
    if (!prev || (clean.deletedAt ?? 0) >= (prev.deletedAt ?? 0)) {
      byId.set(clean.id, clean);
    }
  }
  return [...byId.values()]
    .sort((a, b) => (b.deletedAt ?? 0) - (a.deletedAt ?? 0))
    .slice(0, 64);
}

export function sanitizeSynoPendingTombstonesByServer(
  raw: unknown,
): Record<string, Record<string, SynoPendingTombstoneEntry>> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const result: Record<string, Record<string, SynoPendingTombstoneEntry>> = {};
  for (const [serverKey, rawMap] of Object.entries(raw as Record<string, unknown>)) {
    if (!serverKey || !rawMap || typeof rawMap !== 'object' || Array.isArray(rawMap)) continue;
    const entries: SynoPendingTombstoneEntry[] = [];
    for (const [assetId, rawEntry] of Object.entries(rawMap as Record<string, unknown>)) {
      if (!assetId.startsWith('syno:') || !rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) {
        continue;
      }
      const c = rawEntry as Partial<SynoPendingTombstoneEntry>;
      const clearedAt = toOptionalNonNegInt(c.clearedAt);
      if (!clearedAt || clearedAt <= 0) continue;
      const updatedAt = toOptionalNonNegInt(c.updatedAt) ?? 0;
      const itemIds = Array.isArray(c.itemIds)
        ? c.itemIds
            .filter((n): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0)
            .map((n) => Math.floor(n))
            .slice(0, 16)
        : [];
      const rating =
        typeof c.rating === 'number' && Number.isFinite(c.rating)
          ? Math.min(5, Math.max(0, Math.floor(c.rating)))
          : 0;
      const decision: CullDecision =
        c.decision === 'keep' || c.decision === 'trash' || c.decision === 'favorite' || c.decision === 'skip'
          ? c.decision
          : 'skip';
      entries.push({
        assetId,
        space: c.space === 'personal' ? 'personal' : 'shared',
        itemIds,
        decision,
        rating,
        updatedAt,
        clearedAt,
      });
    }
    if (entries.length > 0) {
      entries.sort((a, b) => b.clearedAt - a.clearedAt);
      const map: Record<string, SynoPendingTombstoneEntry> = {};
      for (const item of entries.slice(0, 300)) {
        map[item.assetId] = item;
      }
      result[serverKey] = map;
    }
  }
  return result;
}

export interface HydratedPhotoCullStorage {
  localReviewed: Record<string, CullDecision>;
  localPending: Record<string, PendingMutation>;
  synoPendingByServer: Record<string, Record<string, PendingMutation>>;
  synoPendingTombstonesByServer?: Record<string, Record<string, SynoPendingTombstoneEntry>>;
  cameraPresets: CameraReviewPreset[];
  cameraPresetTombstones?: CameraReviewPreset[];
  capsules: QuickCapsule[] | null;
  prefs: PhotoCullPrefs;
  resumeBookmarks: Record<string, CullResumeBookmark>;
  recentNasScopes: RecentNasScopeEntry[];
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
    synoPendingTombstonesRaw,
    presetsRaw,
    presetTombstonesRaw,
    capsulesRaw,
    prefsRaw,
    resumeBookmarksRaw,
    recentNasScopesRaw,
  ] = await Promise.all([
    storage.getItem(LEGACY_REVIEWED_V1_KEY),
    storage.getItem(LOCAL_REVIEWED_V2_KEY),
    storage.getItem(LOCAL_PENDING_V2_KEY),
    storage.getItem(SYNO_PENDING_V2_KEY),
    storage.getItem(SYNO_PENDING_TOMBSTONES_V1_KEY),
    storage.getItem(CAMERA_PRESETS_V1_KEY),
    storage.getItem(CAMERA_PRESET_TOMBSTONES_V1_KEY),
    storage.getItem(CAPSULES_V1_KEY),
    storage.getItem(PREFS_V1_KEY),
    storage.getItem(RESUME_BOOKMARKS_V1_KEY),
    storage.getItem(RECENT_NAS_SCOPES_V1_KEY),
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
  const synoPendingTombstonesByServer = sanitizeSynoPendingTombstonesByServer(
    safeJsonParse(synoPendingTombstonesRaw),
  );
  const cameraPresetTombstones = sanitizeCameraPresetTombstones(safeJsonParse(presetTombstonesRaw));

  let cameraPresets: CameraReviewPreset[] = [];
  let migratedLegacyPreset = false;
  const parsedPresets = safeJsonParse(presetsRaw);
  if (Array.isArray(parsedPresets)) {
    cameraPresets = sanitizeCameraPresets(parsedPresets);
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
  const lastSession = sanitizeSessionContext(rawPrefs.lastSession);
  const parsedLastNasSession = sanitizeSessionContext(rawPrefs.lastNasSession);
  const lastNasSession =
    parsedLastNasSession?.source === 'synology'
      ? parsedLastNasSession
      : lastSession?.source === 'synology'
        ? lastSession
        : null;
  const lastSessionUpdatedAt = toOptionalNonNegInt(rawPrefs.lastSessionUpdatedAt);
  const prefs: PhotoCullPrefs = {
    gestureMode: rawPrefs.gestureMode === 'phoom_up' ? 'phoom_up' : 'four_way',
    sortOrder: rawPrefs.sortOrder === 'oldest' ? 'oldest' : 'newest',
    activePresetId: rawPrefs.activePresetId ?? null,
    nasSpace:
      rawPrefs.nasSpace ??
      (legacyNasCfg?.photosSpace === 'personal' ? 'personal' : DEFAULT_PHOTO_CULL_PREFS.nasSpace),
    autoSyncNasRatings:
      typeof rawPrefs.autoSyncNasRatings === 'boolean' ? rawPrefs.autoSyncNasRatings : true,
    ...(lastSession ? { lastSession } : {}),
    ...(lastNasSession ? { lastNasSession } : {}),
    ...(lastSessionUpdatedAt && lastSessionUpdatedAt > 0 ? { lastSessionUpdatedAt } : {}),
  };

  const resumeBookmarks = sanitizeResumeBookmarksMap(safeJsonParse(resumeBookmarksRaw));
  const recentNasScopes = sanitizeRecentNasScopes(safeJsonParse(recentNasScopesRaw));

  return {
    localReviewed,
    localPending,
    synoPendingByServer,
    synoPendingTombstonesByServer,
    cameraPresets,
    cameraPresetTombstones,
    capsules,
    prefs,
    resumeBookmarks,
    recentNasScopes,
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

export async function saveSynoPendingTombstonesV1(
  storage: StorageLike,
  byServer: Record<string, Record<string, SynoPendingTombstoneEntry>>,
): Promise<void> {
  const clean = sanitizeSynoPendingTombstonesByServer(byServer);
  await storage.setItem(SYNO_PENDING_TOMBSTONES_V1_KEY, JSON.stringify(clean));
}

export async function saveCameraPresetsV1(
  storage: StorageLike,
  presets: CameraReviewPreset[],
): Promise<void> {
  await storage.setItem(CAMERA_PRESETS_V1_KEY, JSON.stringify(sanitizeCameraPresets(presets)));
}

export async function saveCameraPresetTombstonesV1(
  storage: StorageLike,
  tombstones: readonly CameraReviewPreset[],
): Promise<void> {
  await storage.setItem(
    CAMERA_PRESET_TOMBSTONES_V1_KEY,
    JSON.stringify(sanitizeCameraPresetTombstones(tombstones)),
  );
}

export async function saveCapsulesV1(
  storage: StorageLike,
  capsules: readonly QuickCapsule[],
): Promise<void> {
  await storage.setItem(CAPSULES_V1_KEY, JSON.stringify(capsules));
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
  nowTs = Date.now(),
): CameraReviewPreset[] {
  const normalizedPath = normalizePresetFolderPath(draft.folderPath);
  const cleanName = draft.name.trim() || normalizedPath;
  const targetId = draft.id && draft.id.trim() ? draft.id.trim() : nowId ?? `preset-${nowTs}`;
  const prev = existing.find((p) => p.id === targetId);
  const stampedTs = Math.max(nowTs, (prev?.updatedAt ?? 0) + 1);
  const cleanTimeAnchorId =
    typeof draft.timeAnchorId === 'string' && draft.timeAnchorId.trim()
      ? draft.timeAnchorId.trim()
      : null;
  const item: CameraReviewPreset = {
    id: targetId,
    name: cleanName,
    space: draft.space,
    folderPath: normalizedPath,
    enableStemGrouping: draft.enableStemGrouping,
    defaultFilter: draft.defaultFilter,
    starOnlyGuard: draft.starOnlyGuard,
    ...(cleanTimeAnchorId ? { timeAnchorId: cleanTimeAnchorId } : {}),
    pinned: Boolean(draft.pinned),
    updatedAt: stampedTs,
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

export function deleteCameraPresetWithTombstone(
  existing: readonly CameraReviewPreset[],
  existingTombstones: readonly CameraReviewPreset[],
  presetId: string,
  nowTs = Date.now(),
): { presets: CameraReviewPreset[]; tombstones: CameraReviewPreset[] } {
  const target = existing.find((p) => p.id === presetId);
  const presets = existing.filter((p) => p.id !== presetId);
  if (!target) {
    return {
      presets,
      tombstones: sanitizeCameraPresetTombstones(existingTombstones),
    };
  }
  const prevTs = Math.max(target.updatedAt ?? 0, target.deletedAt ?? 0);
  const deletedAt = Math.max(nowTs, prevTs + 1);
  const tombstone: CameraReviewPreset = {
    ...target,
    updatedAt: target.updatedAt ?? 0,
    deletedAt,
  };
  const tombstones = sanitizeCameraPresetTombstones([
    tombstone,
    ...existingTombstones.filter((t) => t.id !== presetId),
  ]);
  return { presets, tombstones };
}

export function togglePinCameraPreset(
  existing: readonly CameraReviewPreset[],
  presetId: string,
  nowTs = Date.now(),
): CameraReviewPreset[] {
  return sortCameraPresets(
    existing.map((p) => {
      if (p.id !== presetId) return p;
      const stampedTs = Math.max(nowTs, (p.updatedAt ?? 0) + 1);
      return { ...p, pinned: !p.pinned, updatedAt: stampedTs };
    }),
  );
}

/**
 * 为断点续审书签生成精确隔离的 scopeKey：
 * 确保不同数据源、服务器、空间、目录/相册/预设、星标筛选、智能分类与排序各占独立书签。
 */
export function buildCullScopeBookmarkKey(params: {
  source: PhotoSourceKind;
  serverKey?: string;
  scope: CullScopeId;
  monthKey?: string | null;
  sortOrder: CullSortOrder;
  nasSpace?: SynologyPhotosSpace;
  nasBrowseMode?: NasBrowseMode;
  nasFolderPath?: string;
  nasFolderId?: number;
  nasAlbumId?: number;
  nasRatingFilter?: NasRatingFilter;
  activePresetId?: string | null;
}): string {
  const monthToken = params.monthKey ? params.monthKey.trim() : 'all';
  if (params.source !== 'synology') {
    return `${params.source}:${params.scope}:${monthToken}:${params.sortOrder}`;
  }
  const server = (params.serverKey ?? 'syno').trim() || 'syno';
  const space: SynologyPhotosSpace = params.nasSpace === 'personal' ? 'personal' : 'shared';
  const filter: NasRatingFilter = params.nasRatingFilter ?? 'unrated';
  let locationToken = 'timeline';
  if (params.activePresetId) {
    locationToken = `preset:${params.activePresetId}`;
  } else if (params.nasBrowseMode === 'album' && params.nasAlbumId !== undefined) {
    locationToken = `album:${params.nasAlbumId}`;
  } else if (params.nasBrowseMode === 'folder') {
    const cleanPath = params.nasFolderPath ? normalizePresetFolderPath(params.nasFolderPath) : '/';
    locationToken = `folder:${params.nasFolderId ?? 'path'}:${cleanPath}`;
  }
  return `syno:${server}:${space}:${locationToken}:${filter}:${params.scope}:${monthToken}:${params.sortOrder}`;
}

/**
 * 三级断点游标解析：
 * 1) 精确命中 anchorAssetId；
 * 2) 若锚点照片已被标星/删除移出未审池，则按排序方向顺延定位到时间戳紧邻下一张待审照片；
 * 3) 兜底钳制到 `Math.min(bookmark.currentIndex, assets.length - 1)`。
 */
export function resolveResumeDeckIndex(
  assets: readonly { id: string; createdAt: number }[],
  bookmark: CullResumeBookmark | null | undefined,
  sortOrder: CullSortOrder = 'newest',
): number {
  if (!bookmark || assets.length === 0) return 0;
  const exactIdx = assets.findIndex((a) => a.id === bookmark.anchorAssetId);
  if (exactIdx >= 0) return exactIdx;

  if (bookmark.anchorCreatedAt > 0) {
    const adjacentIdx = assets.findIndex((a) =>
      sortOrder === 'oldest'
        ? a.createdAt >= bookmark.anchorCreatedAt
        : a.createdAt <= bookmark.anchorCreatedAt,
    );
    if (adjacentIdx >= 0) return adjacentIdx;
  }

  return Math.min(Math.max(0, Math.floor(bookmark.currentIndex || 0)), assets.length - 1);
}

export function upsertResumeBookmark(
  existing: Record<string, CullResumeBookmark>,
  bookmark: CullResumeBookmark,
  maxEntries = 24,
): Record<string, CullResumeBookmark> {
  const merged: Record<string, CullResumeBookmark> = {
    ...existing,
    [bookmark.scopeKey]: bookmark,
  };
  const keys = Object.keys(merged);
  if (keys.length <= maxEntries) return merged;
  const trimmed = [...Object.values(merged)]
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, maxEntries);
  const next: Record<string, CullResumeBookmark> = {};
  for (const item of trimmed) {
    next[item.scopeKey] = item;
  }
  return next;
}

export function removeResumeBookmark(
  existing: Record<string, CullResumeBookmark>,
  scopeKey: string,
): Record<string, CullResumeBookmark> {
  if (!(scopeKey in existing)) return existing;
  const next = { ...existing };
  delete next[scopeKey];
  return next;
}

export function upsertRecentNasScope(
  existing: readonly RecentNasScopeEntry[],
  entry: Omit<RecentNasScopeEntry, 'updatedAt'> & { updatedAt?: number },
  maxEntries = 6,
): RecentNasScopeEntry[] {
  const stamped: RecentNasScopeEntry = {
    ...entry,
    folder: entry.folder
      ? {
          id: entry.folder.id,
          path: normalizePresetFolderPath(entry.folder.path),
        }
      : entry.folder,
    updatedAt: entry.updatedAt ?? Date.now(),
  };
  const filtered = existing.filter((item) => item.key !== stamped.key);
  return [stamped, ...filtered].slice(0, Math.max(1, maxEntries));
}

export async function saveResumeBookmarksV1(
  storage: StorageLike,
  map: Record<string, CullResumeBookmark>,
): Promise<void> {
  await storage.setItem(RESUME_BOOKMARKS_V1_KEY, JSON.stringify(sanitizeResumeBookmarksMap(map)));
}

export async function saveRecentNasScopesV1(
  storage: StorageLike,
  list: readonly RecentNasScopeEntry[],
): Promise<void> {
  await storage.setItem(RECENT_NAS_SCOPES_V1_KEY, JSON.stringify(sanitizeRecentNasScopes(list)));
}

export interface CompactCullContextBackupPayload {
  v: 1;
  updatedAt: number;
  prefs: PhotoCullPrefs;
  recentNasScopes: RecentNasScopeEntry[];
  resumeBookmarks: Record<string, CullResumeBookmark>;
  cameraPresets: CameraReviewPreset[];
}

export function getUtf8ByteLength(text: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text).length;
  }
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i += 1;
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

function sanitizeCameraPresets(raw: unknown): CameraReviewPreset[] {
  if (!Array.isArray(raw)) return [];
  const result: CameraReviewPreset[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const p = item as Partial<CameraReviewPreset>;
    if (typeof p.id !== 'string' || !p.id.trim()) continue;
    if (typeof p.folderPath !== 'string' || !p.folderPath.trim()) continue;
    const updatedAt = toOptionalNonNegInt(p.updatedAt);
    const deletedAt = toOptionalNonNegInt(p.deletedAt);
    if (deletedAt !== undefined && deletedAt > 0 && deletedAt >= (updatedAt ?? 0)) {
      continue;
    }
    const normalizedPath = normalizePresetFolderPath(p.folderPath);
    const cleanTimeAnchorId =
      typeof p.timeAnchorId === 'string' && p.timeAnchorId.trim() ? p.timeAnchorId.trim() : null;
    result.push({
      id: p.id.trim(),
      name: typeof p.name === 'string' && p.name.trim() ? p.name.trim() : normalizedPath,
      space: p.space === 'personal' ? 'personal' : 'shared',
      folderPath: normalizedPath,
      enableStemGrouping: Boolean(p.enableStemGrouping),
      defaultFilter:
        p.defaultFilter && VALID_NAS_FILTERS.has(p.defaultFilter) ? p.defaultFilter : 'unrated',
      starOnlyGuard: Boolean(p.starOnlyGuard),
      ...(cleanTimeAnchorId ? { timeAnchorId: cleanTimeAnchorId } : {}),
      ...(p.pinned ? { pinned: true } : {}),
      ...(updatedAt !== undefined ? { updatedAt } : {}),
    });
  }
  return sortCameraPresets(result);
}

function sanitizeCompactPrefs(raw: unknown): PhotoCullPrefs {
  const c =
    raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Partial<PhotoCullPrefs>) : {};
  const lastSession = sanitizeSessionContext(c.lastSession);
  return {
    gestureMode: c.gestureMode === 'phoom_up' ? 'phoom_up' : 'four_way',
    sortOrder: c.sortOrder === 'oldest' ? 'oldest' : 'newest',
    activePresetId:
      typeof c.activePresetId === 'string' && c.activePresetId.trim()
        ? c.activePresetId.trim()
        : null,
    nasSpace: c.nasSpace === 'personal' ? 'personal' : 'shared',
    autoSyncNasRatings: typeof c.autoSyncNasRatings === 'boolean' ? c.autoSyncNasRatings : true,
    ...(lastSession ? { lastSession } : {}),
  };
}

function bookmarkListToMap(list: readonly CullResumeBookmark[]): Record<string, CullResumeBookmark> {
  const map: Record<string, CullResumeBookmark> = {};
  for (const item of list) {
    map[item.scopeKey] = item;
  }
  return map;
}

/**
 * 构建用于 expo-secure-store（2048B 限制）的紧凑型整理上下文备份（默认 <= 1800 UTF-8 字节）。
 * 优先保留 prefs.lastSession 与最新断点书签，超长时依次裁减旧书签、旧范围、非置顶预设。
 */
export function buildCompactCullContextBackup(input: {
  prefs: PhotoCullPrefs;
  recentNasScopes: readonly RecentNasScopeEntry[];
  resumeBookmarks: Record<string, CullResumeBookmark>;
  cameraPresets: readonly CameraReviewPreset[];
  maxBytes?: number;
}): string {
  const maxBytes =
    typeof input.maxBytes === 'number' && Number.isFinite(input.maxBytes) && input.maxBytes > 0
      ? Math.floor(input.maxBytes)
      : 1800;

  const prefs = sanitizeCompactPrefs(input.prefs);
  const scopes = sanitizeRecentNasScopes(input.recentNasScopes).slice(0, 4);
  const presets = sanitizeCameraPresets(input.cameraPresets).slice(0, 4);
  const sanitizedBookmarks = sanitizeResumeBookmarksMap(input.resumeBookmarks);
  const bookmarks = Object.values(sanitizedBookmarks)
    .map((b) => ({ ...b, sessionSkippedIds: [] }))
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, 6);

  const updatedAt = Date.now();
  const serialize = (): string => {
    const payload: CompactCullContextBackupPayload = {
      v: 1,
      updatedAt,
      prefs,
      recentNasScopes: scopes,
      resumeBookmarks: bookmarkListToMap(bookmarks),
      cameraPresets: presets,
    };
    return JSON.stringify(payload);
  };

  let json = serialize();
  // 1) 优先裁减较旧书签，尽可能至少保留最新 1 条书签
  while (bookmarks.length > 1 && getUtf8ByteLength(json) > maxBytes) {
    bookmarks.pop();
    json = serialize();
  }
  // 2) 裁减较旧的最近访问目录/相册
  while (scopes.length > 0 && getUtf8ByteLength(json) > maxBytes) {
    scopes.pop();
    json = serialize();
  }
  // 3) 裁减非置顶预设（从末尾开始）
  while (getUtf8ByteLength(json) > maxBytes) {
    const lastNonPinnedIdx = presets.reduce(
      (found, p, idx) => (!p.pinned ? idx : found),
      -1,
    );
    if (lastNonPinnedIdx < 0) break;
    presets.splice(lastNonPinnedIdx, 1);
    json = serialize();
  }
  // 4) 仍超长时继续裁减剩余置顶预设
  while (presets.length > 0 && getUtf8ByteLength(json) > maxBytes) {
    presets.pop();
    json = serialize();
  }
  // 5) 最后才裁减仅存的 1 条书签，尽量保全 prefs.lastSession
  while (bookmarks.length > 0 && getUtf8ByteLength(json) > maxBytes) {
    bookmarks.pop();
    json = serialize();
  }

  return json;
}

export function parseCompactCullContextBackup(
  raw: string | null | undefined,
): CompactCullContextBackupPayload | null {
  if (!raw || typeof raw !== 'string') return null;
  const parsed = safeJsonParse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const candidate = parsed as Partial<CompactCullContextBackupPayload>;
  if (candidate.v !== 1) return null;
  return {
    v: 1,
    updatedAt:
      typeof candidate.updatedAt === 'number' && Number.isFinite(candidate.updatedAt)
        ? candidate.updatedAt
        : 0,
    prefs: sanitizeCompactPrefs(candidate.prefs),
    recentNasScopes: sanitizeRecentNasScopes(candidate.recentNasScopes),
    resumeBookmarks: sanitizeResumeBookmarksMap(candidate.resumeBookmarks),
    cameraPresets: sanitizeCameraPresets(candidate.cameraPresets),
  };
}

/**
 * 将 Keychain 紧凑备份合入 AsyncStorage 水合结果，用于重装/清空 AsyncStorage 后的无感自愈。
 */
export function mergeHydratedWithCompactBackup(
  hydrated: HydratedPhotoCullStorage,
  backup: CompactCullContextBackupPayload | null,
): { merged: HydratedPhotoCullStorage; restoredFromBackup: boolean } {
  if (!backup) {
    return { merged: hydrated, restoredFromBackup: false };
  }

  let restoredFromBackup = false;
  let prefs = hydrated.prefs;
  if (!hydrated.prefs.lastSession && backup.prefs.lastSession) {
    prefs = {
      ...hydrated.prefs,
      lastSession: backup.prefs.lastSession,
      sortOrder: backup.prefs.sortOrder,
      gestureMode: backup.prefs.gestureMode,
      activePresetId: backup.prefs.activePresetId ?? null,
      nasSpace: backup.prefs.nasSpace ?? 'shared',
      autoSyncNasRatings:
        typeof backup.prefs.autoSyncNasRatings === 'boolean'
          ? backup.prefs.autoSyncNasRatings
          : true,
    };
    restoredFromBackup = true;
  }

  const presetIds = new Set(hydrated.cameraPresets.map((p) => p.id));
  const tombstoneById = new Map(
    (hydrated.cameraPresetTombstones ?? []).map((t) => [t.id, t.deletedAt ?? 0] as const),
  );
  const nextPresets = [...hydrated.cameraPresets];
  let presetsChanged = false;
  for (const bp of backup.cameraPresets) {
    const tombDeletedAt = tombstoneById.get(bp.id) ?? 0;
    if (tombDeletedAt > 0 && tombDeletedAt >= (bp.updatedAt ?? 0)) {
      continue;
    }
    if (!presetIds.has(bp.id)) {
      presetIds.add(bp.id);
      nextPresets.push(bp);
      presetsChanged = true;
      restoredFromBackup = true;
    }
  }
  const cameraPresets = presetsChanged ? sortCameraPresets(nextPresets) : hydrated.cameraPresets;

  const scopeKeys = new Set(hydrated.recentNasScopes.map((s) => s.key));
  const nextScopes = [...hydrated.recentNasScopes];
  let scopesChanged = false;
  for (const bs of backup.recentNasScopes) {
    if (!scopeKeys.has(bs.key)) {
      scopeKeys.add(bs.key);
      nextScopes.push(bs);
      scopesChanged = true;
      restoredFromBackup = true;
    }
  }
  const recentNasScopes = scopesChanged
    ? nextScopes.sort((a, b) => b.updatedAt - a.updatedAt)
    : hydrated.recentNasScopes;

  const nextBookmarks = { ...hydrated.resumeBookmarks };
  let bookmarksChanged = false;
  for (const [scopeKey, backupBookmark] of Object.entries(backup.resumeBookmarks)) {
    const existing = nextBookmarks[scopeKey];
    if (!existing || backupBookmark.updatedAt > existing.updatedAt) {
      nextBookmarks[scopeKey] = backupBookmark;
      bookmarksChanged = true;
      restoredFromBackup = true;
    }
  }
  const resumeBookmarks = bookmarksChanged ? nextBookmarks : hydrated.resumeBookmarks;

  if (!restoredFromBackup) {
    return { merged: hydrated, restoredFromBackup: false };
  }

  return {
    merged: {
      ...hydrated,
      prefs,
      cameraPresets,
      recentNasScopes,
      resumeBookmarks,
    },
    restoredFromBackup: true,
  };
}

export interface ResolvedPostLoginNasScope {
  preserved: boolean;
  space: SynologyPhotosSpace;
  browseMode: NasBrowseMode;
  folder: { id?: number; path: string } | null;
  album: NasAlbumEntry | null;
  ratingFilter: NasRatingFilter;
  activePreset: CameraReviewPreset | null;
  scope: CullScopeId;
  monthKey: string | null;
}

/**
 * 登录 / 重登完成后解析应当保留的 NAS 浏览上下文：
 * - 同服务器或此前未配置/匿名：优先保留当前显式选择，其次回退到 savedLastSession（source=synology）；
 * - 切换到另一台已配置服务器或账号：干净重置为默认共享时间轴未标星视图。
 */
export function resolvePostLoginNasScope(params: {
  prevServerKey?: string | null;
  nextServerKey: string;
  currentContext: {
    nasSpace: SynologyPhotosSpace;
    nasBrowseMode: NasBrowseMode;
    nasFolder?: { id?: number; path: string } | null;
    nasAlbum?: NasAlbumEntry | null;
    nasRatingFilter: NasRatingFilter;
    activePresetId?: string | null;
    scope?: CullScopeId;
    monthKey?: string | null;
  };
  savedLastSession?: CullSessionContext | null;
  cameraPresets?: readonly CameraReviewPreset[];
}): ResolvedPostLoginNasScope {
  const prev = (params.prevServerKey ?? '').trim();
  const isSameOrUnconfigured =
    !prev ||
    prev.includes(':unconfigured:') ||
    prev.endsWith(':anonymous') ||
    prev === params.nextServerKey;

  if (!isSameOrUnconfigured) {
    return {
      preserved: false,
      space: 'shared',
      browseMode: 'timeline',
      folder: null,
      album: null,
      ratingFilter: 'unrated',
      activePreset: null,
      scope: 'nas_folder',
      monthKey: null,
    };
  }

  const cur = params.currentContext;
  const hasExplicitCurrent = Boolean(
    cur.activePresetId ||
      (cur.nasBrowseMode === 'album' && cur.nasAlbum) ||
      (cur.nasBrowseMode === 'folder' && cur.nasFolder?.path) ||
      cur.nasRatingFilter !== 'unrated' ||
      cur.nasSpace === 'personal' ||
      Boolean(cur.monthKey) ||
      (cur.scope && cur.scope !== 'nas_folder' && cur.scope !== 'all'),
  );

  const chosen = hasExplicitCurrent
    ? cur
    : params.savedLastSession?.source === 'synology'
      ? params.savedLastSession
      : cur;

  const presets = params.cameraPresets ?? [];
  const activePreset = chosen.activePresetId
    ? (presets.find((p) => p.id === chosen.activePresetId) ?? null)
    : null;

  const space: SynologyPhotosSpace = activePreset
    ? activePreset.space
    : chosen.nasSpace === 'personal'
      ? 'personal'
      : 'shared';
  const browseMode: NasBrowseMode = activePreset ? 'folder' : chosen.nasBrowseMode;
  const folder: { id?: number; path: string } | null = activePreset
    ? { path: normalizePresetFolderPath(activePreset.folderPath) }
    : chosen.nasBrowseMode === 'folder' && chosen.nasFolder?.path
      ? {
          id:
            typeof chosen.nasFolder.id === 'number' && Number.isFinite(chosen.nasFolder.id)
              ? chosen.nasFolder.id
              : undefined,
          path: normalizePresetFolderPath(chosen.nasFolder.path),
        }
      : null;
  const album: NasAlbumEntry | null = activePreset
    ? null
    : chosen.nasBrowseMode === 'album'
      ? (chosen.nasAlbum ?? null)
      : null;
  const ratingFilter: NasRatingFilter = chosen.nasRatingFilter ?? 'unrated';
  const scope: CullScopeId = !chosen.scope || chosen.scope === 'all' ? 'nas_folder' : chosen.scope;
  const monthKey =
    typeof chosen.monthKey === 'string' && chosen.monthKey.trim() ? chosen.monthKey.trim() : null;

  return {
    preserved: true,
    space,
    browseMode,
    folder,
    album,
    ratingFilter,
    activePreset,
    scope,
    monthKey,
  };
}
