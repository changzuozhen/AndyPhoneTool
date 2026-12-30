/**
 * 相册整理分源持久化（v2）与旧版 v1 数据迁移（无 RN 运行时依赖，供 App 与 node --test 共用）：
 * - 本机相册：local_reviewed_v2（仅显式 keep 或已提交项） + local_pending_v2（未提交草稿即时落盘）
 * - 群晖 NAS：syno_pending_v2（按 serverKey 隔离草稿；已审进度以服务端 rating > 0 为唯一事实源）
 * - 相机预设与偏好：camera_presets_v1 + prefs_v1
 */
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

export const LEGACY_REVIEWED_V1_KEY = 'andy_tool_photo_cull_reviewed_v1';
export const LOCAL_REVIEWED_V2_KEY = 'andy_tool_photo_cull_local_reviewed_v2';
export const LOCAL_PENDING_V2_KEY = 'andy_tool_photo_cull_local_pending_v2';
export const SYNO_PENDING_V2_KEY = 'andy_tool_photo_cull_syno_pending_v2';
export const CAMERA_PRESETS_V1_KEY = 'andy_tool_photo_cull_camera_presets_v1';
export const CAPSULES_V1_KEY = 'andy_tool_photo_cull_capsules_v1';
export const PREFS_V1_KEY = 'andy_tool_photo_cull_prefs_v1';
export const RESUME_BOOKMARKS_V1_KEY = 'andy_tool_photo_cull_resume_bookmarks_v1';
export const RECENT_NAS_SCOPES_V1_KEY = 'andy_tool_photo_cull_recent_nas_scopes_v1';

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

export function sanitizeResumeBookmarksMap(raw: unknown): Record<string, CullResumeBookmark> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const result: Record<string, CullResumeBookmark> = {};
  for (const [key, item] of Object.entries(raw as Record<string, unknown>)) {
    if (!key || !item || typeof item !== 'object' || Array.isArray(item)) continue;
    const b = item as Partial<CullResumeBookmark>;
    if (!b.source || !VALID_SOURCES.has(b.source)) continue;
    if (typeof b.anchorAssetId !== 'string' || !b.anchorAssetId) continue;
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

export interface HydratedPhotoCullStorage {
  localReviewed: Record<string, CullDecision>;
  localPending: Record<string, PendingMutation>;
  synoPendingByServer: Record<string, Record<string, PendingMutation>>;
  cameraPresets: CameraReviewPreset[];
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
    presetsRaw,
    capsulesRaw,
    prefsRaw,
    resumeBookmarksRaw,
    recentNasScopesRaw,
  ] = await Promise.all([
    storage.getItem(LEGACY_REVIEWED_V1_KEY),
    storage.getItem(LOCAL_REVIEWED_V2_KEY),
    storage.getItem(LOCAL_PENDING_V2_KEY),
    storage.getItem(SYNO_PENDING_V2_KEY),
    storage.getItem(CAMERA_PRESETS_V1_KEY),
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
  const lastSession = sanitizeSessionContext(rawPrefs.lastSession);
  const prefs: PhotoCullPrefs = {
    gestureMode: rawPrefs.gestureMode === 'phoom_up' ? 'phoom_up' : 'four_way',
    sortOrder: rawPrefs.sortOrder === 'oldest' ? 'oldest' : 'newest',
    activePresetId: rawPrefs.activePresetId ?? null,
    nasSpace:
      rawPrefs.nasSpace ??
      (legacyNasCfg?.photosSpace === 'personal' ? 'personal' : DEFAULT_PHOTO_CULL_PREFS.nasSpace),
    ...(lastSession ? { lastSession } : {}),
  };

  const resumeBookmarks = sanitizeResumeBookmarksMap(safeJsonParse(resumeBookmarksRaw));
  const recentNasScopes = sanitizeRecentNasScopes(safeJsonParse(recentNasScopesRaw));

  return {
    localReviewed,
    localPending,
    synoPendingByServer,
    cameraPresets,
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
