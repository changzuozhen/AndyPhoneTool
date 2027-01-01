/**
 * NAS 多端审片进度与预设分片同步纯函数引擎（/home/.andyphonetool/sync/devices/<deviceId>.json）。
 * 约束：零 React Native / expo-* 依赖，零无扩展名相对运行时导入（仅 import type），
 *       供 App 运行时与 node --test 直接共用。
 */
import type {
  CameraReviewPreset,
  CullResumeBookmark,
  CullScopeId,
  CullSessionContext,
  CullSortOrder,
  NasAlbumEntry,
  NasBrowseMode,
  NasRatingFilter,
  RecentNasScopeEntry,
  SynologyPhotosSpace,
} from './types';

export const SYNC_DEVICE_IDENTITY_KEY = 'andy_sync_device_identity_v1';
export const NAS_SYNC_DEVICES_DIR = '/home/.andyphonetool/sync/devices';

export const MAX_SYNC_BOOKMARKS = 24;
export const MAX_SYNC_SESSION_SKIPPED_IDS = 500;
export const MAX_SYNC_RECENT_SCOPES = 6;

export interface SyncDeviceIdentity {
  deviceId: string;
  deviceLabel: string;
  createdAt: number;
}

export type SyncableCameraPreset = CameraReviewPreset & {
  updatedAt?: number;
  deletedAt?: number;
};

export interface NasDeviceSyncShard {
  schemaVersion: 1;
  deviceId: string;
  deviceLabel: string;
  serverKey: string;
  updatedAt: number;
  bookmarks: CullResumeBookmark[];
  cameraPresets: SyncableCameraPreset[];
  recentNasScopes: RecentNasScopeEntry[];
  lastNasSession: CullSessionContext | null;
}

export interface RemoteBookmarkCandidate {
  bookmark: CullResumeBookmark;
  deviceId: string;
  deviceLabel: string;
}

export type AutoJumpDecision =
  | {
      shouldAutoJump: true;
      targetIndex: number;
      previousIndex: number;
      deviceLabel: string;
      remoteUpdatedAt: number;
    }
  | {
      shouldAutoJump: false;
    };

export interface MergeRemoteDeviceShardsInput {
  serverKey: string;
  localDeviceId: string;
  localBookmarks: Record<string, CullResumeBookmark>;
  localCameraPresets: readonly SyncableCameraPreset[];
  localRecentNasScopes: readonly RecentNasScopeEntry[];
  localLastSession?: CullSessionContext | null;
  remoteShards: readonly NasDeviceSyncShard[];
}

export interface MergeRemoteDeviceShardsResult {
  bookmarks: Record<string, CullResumeBookmark>;
  cameraPresets: SyncableCameraPreset[];
  cameraPresetTombstones: SyncableCameraPreset[];
  recentNasScopes: RecentNasScopeEntry[];
  latestRemoteBookmarksByScope: Record<string, RemoteBookmarkCandidate>;
  latestRemoteNasSession: {
    session: CullSessionContext;
    deviceId: string;
    deviceLabel: string;
    updatedAt: number;
  } | null;
  changed: {
    bookmarks: boolean;
    cameraPresets: boolean;
    recentNasScopes: boolean;
  };
}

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

function normalizeFolderPath(rawPath: string): string {
  const clean = rawPath
    .trim()
    .replace(/\/+/g, '/')
    .replace(/\/$/, '');
  if (!clean || clean === '/') return '/';
  return clean.startsWith('/') ? clean : `/${clean}`;
}

function toFiniteNonNegInt(value: unknown, fallback = 0): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return fallback;
  return Math.floor(value);
}

function toOptionalFiniteNonNegInt(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return undefined;
  return Math.floor(value);
}

export function sanitizeSyncDeviceId(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return cleaned || 'device-unknown';
}

function sanitizeNasAlbumWithoutPassphrase(raw: unknown): NasAlbumEntry | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const candidate = raw as Partial<NasAlbumEntry>;
  if (typeof candidate.id !== 'number' || !Number.isFinite(candidate.id)) return null;
  if (typeof candidate.name !== 'string' || !candidate.name.trim()) return null;
  const clean: NasAlbumEntry = {
    id: candidate.id,
    name: candidate.name.trim(),
    itemCount: typeof candidate.itemCount === 'number' && Number.isFinite(candidate.itemCount)
      ? Math.max(0, Math.floor(candidate.itemCount))
      : 0,
  };
  if (typeof candidate.type === 'string' && candidate.type) {
    clean.type = candidate.type;
  }
  if (typeof candidate.shared === 'boolean') {
    clean.shared = candidate.shared;
  }
  return clean;
}

function cloneNasAlbumWithOptionalPassphrase(
  album: NasAlbumEntry,
  passphrase?: string,
): NasAlbumEntry {
  const clean: NasAlbumEntry = {
    id: album.id,
    name: album.name.trim(),
    itemCount: Number.isFinite(album.itemCount) ? Math.max(0, Math.floor(album.itemCount)) : 0,
  };
  if (typeof album.type === 'string' && album.type) {
    clean.type = album.type;
  }
  if (typeof album.shared === 'boolean') {
    clean.shared = album.shared;
  }
  const effectivePass =
    typeof passphrase === 'string' && passphrase.trim()
      ? passphrase.trim()
      : typeof album.passphrase === 'string' && album.passphrase.trim()
        ? album.passphrase.trim()
        : undefined;
  if (effectivePass) {
    clean.passphrase = effectivePass;
  }
  return clean;
}

export function sanitizeNasSessionForSync(raw: unknown): CullSessionContext | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const c = raw as Partial<CullSessionContext>;
  if (c.source !== 'synology') return null;

  const scope: CullScopeId = c.scope && VALID_SCOPES.has(c.scope) ? c.scope : 'nas_folder';
  const nasSpace: SynologyPhotosSpace = c.nasSpace === 'personal' ? 'personal' : 'shared';
  const nasBrowseMode: NasBrowseMode =
    c.nasBrowseMode && VALID_NAS_BROWSE_MODES.has(c.nasBrowseMode)
      ? c.nasBrowseMode
      : 'timeline';
  const nasRatingFilter: NasRatingFilter =
    c.nasRatingFilter && VALID_NAS_FILTERS.has(c.nasRatingFilter)
      ? c.nasRatingFilter
      : 'unrated';
  const nasFolder =
    c.nasFolder && typeof c.nasFolder === 'object' && typeof c.nasFolder.path === 'string'
      ? {
          ...(typeof c.nasFolder.id === 'number' && Number.isFinite(c.nasFolder.id)
            ? { id: c.nasFolder.id }
            : {}),
          path: normalizeFolderPath(c.nasFolder.path),
        }
      : null;

  return {
    source: 'synology',
    scope,
    monthKey: typeof c.monthKey === 'string' && c.monthKey.trim() ? c.monthKey.trim() : null,
    nasSpace,
    nasBrowseMode,
    nasFolder,
    nasAlbum: sanitizeNasAlbumWithoutPassphrase(c.nasAlbum),
    nasRatingFilter,
    activePresetId:
      typeof c.activePresetId === 'string' && c.activePresetId.trim()
        ? c.activePresetId.trim()
        : null,
  };
}

export function sanitizeBookmarkForSync(raw: unknown): CullResumeBookmark | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const b = raw as Partial<CullResumeBookmark>;
  if (b.source !== 'synology') return null;
  if (typeof b.scopeKey !== 'string' || !b.scopeKey.trim()) return null;
  if (typeof b.anchorAssetId !== 'string' || !b.anchorAssetId.trim()) return null;

  const windowStartOffset = toOptionalFiniteNonNegInt(b.windowStartOffset);
  const rawAnchorOffset = toOptionalFiniteNonNegInt(b.rawAnchorOffset);
  const knownTotalCount = toOptionalFiniteNonNegInt(b.knownTotalCount);
  const skipped = Array.isArray(b.sessionSkippedIds)
    ? b.sessionSkippedIds
        .filter((id): id is string => typeof id === 'string' && id.length > 0)
        .slice(-MAX_SYNC_SESSION_SKIPPED_IDS)
    : [];

  return {
    scopeKey: b.scopeKey.trim(),
    title: typeof b.title === 'string' && b.title.trim() ? b.title.trim() : '相册评审',
    source: 'synology',
    anchorAssetId: b.anchorAssetId.trim(),
    anchorCreatedAt:
      typeof b.anchorCreatedAt === 'number' && Number.isFinite(b.anchorCreatedAt)
        ? b.anchorCreatedAt
        : 0,
    currentIndex: toFiniteNonNegInt(b.currentIndex),
    totalAtSave: toFiniteNonNegInt(b.totalAtSave),
    loadedOffset: toFiniteNonNegInt(b.loadedOffset),
    ...(windowStartOffset !== undefined ? { windowStartOffset } : {}),
    ...(rawAnchorOffset !== undefined ? { rawAnchorOffset } : {}),
    ...(knownTotalCount !== undefined ? { knownTotalCount } : {}),
    sessionSkippedIds: skipped,
    updatedAt: typeof b.updatedAt === 'number' && Number.isFinite(b.updatedAt) ? b.updatedAt : 0,
  };
}

export function sanitizeRecentScopeForSync(raw: unknown): RecentNasScopeEntry | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Partial<RecentNasScopeEntry>;
  if (typeof r.key !== 'string' || !r.key.trim()) return null;
  if (typeof r.label !== 'string' || !r.label.trim()) return null;
  if (r.browseMode !== 'folder' && r.browseMode !== 'album') return null;

  const space: SynologyPhotosSpace = r.space === 'personal' ? 'personal' : 'shared';
  const album = r.browseMode === 'album' ? sanitizeNasAlbumWithoutPassphrase(r.album) : null;
  const folder =
    r.browseMode === 'folder' && r.folder && typeof r.folder.path === 'string'
      ? {
          ...(typeof r.folder.id === 'number' && Number.isFinite(r.folder.id)
            ? { id: r.folder.id }
            : {}),
          path: normalizeFolderPath(r.folder.path),
        }
      : null;

  if (r.browseMode === 'album' && !album) return null;
  if (r.browseMode === 'folder' && !folder) return null;

  return {
    key: r.key.trim(),
    label: r.label.trim(),
    space,
    browseMode: r.browseMode,
    folder,
    album,
    updatedAt: typeof r.updatedAt === 'number' && Number.isFinite(r.updatedAt) ? r.updatedAt : 0,
  };
}

export function sanitizeCameraPresetForSync(raw: unknown): SyncableCameraPreset | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const p = raw as Partial<SyncableCameraPreset>;
  if (typeof p.id !== 'string' || !p.id.trim()) return null;
  if (typeof p.folderPath !== 'string' || !p.folderPath.trim()) return null;

  const normalizedPath = normalizeFolderPath(p.folderPath);
  const updatedAt = toOptionalFiniteNonNegInt(p.updatedAt);
  const deletedAt = toOptionalFiniteNonNegInt(p.deletedAt);

  return {
    id: p.id.trim(),
    name: typeof p.name === 'string' && p.name.trim() ? p.name.trim() : normalizedPath,
    space: p.space === 'personal' ? 'personal' : 'shared',
    folderPath: normalizedPath,
    enableStemGrouping: Boolean(p.enableStemGrouping),
    defaultFilter:
      p.defaultFilter && VALID_NAS_FILTERS.has(p.defaultFilter) ? p.defaultFilter : 'unrated',
    starOnlyGuard: Boolean(p.starOnlyGuard),
    ...(p.pinned ? { pinned: true } : {}),
    ...(updatedAt !== undefined ? { updatedAt } : {}),
    ...(deletedAt !== undefined ? { deletedAt } : {}),
  };
}

export function buildLocalNasDeviceSyncShard(input: {
  deviceId: string;
  deviceLabel: string;
  serverKey: string;
  updatedAt?: number;
  bookmarks: Record<string, CullResumeBookmark> | readonly CullResumeBookmark[];
  cameraPresets: readonly SyncableCameraPreset[];
  recentNasScopes: readonly RecentNasScopeEntry[];
  lastNasSession?: CullSessionContext | null;
}): NasDeviceSyncShard {
  const rawBookmarks = Array.isArray(input.bookmarks)
    ? input.bookmarks
    : Object.values(input.bookmarks);

  const bookmarks = rawBookmarks
    .map((item) => sanitizeBookmarkForSync(item))
    .filter((item): item is CullResumeBookmark => item !== null)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, MAX_SYNC_BOOKMARKS);

  const cameraPresets = input.cameraPresets
    .map((item) => sanitizeCameraPresetForSync(item))
    .filter((item): item is SyncableCameraPreset => item !== null);

  const recentNasScopes = input.recentNasScopes
    .map((item) => sanitizeRecentScopeForSync(item))
    .filter((item): item is RecentNasScopeEntry => item !== null)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, MAX_SYNC_RECENT_SCOPES);

  const lastNasSession = sanitizeNasSessionForSync(input.lastNasSession);

  return {
    schemaVersion: 1,
    deviceId: sanitizeSyncDeviceId(input.deviceId),
    deviceLabel: input.deviceLabel.trim() || 'Unknown Device',
    serverKey: input.serverKey.trim(),
    updatedAt:
      typeof input.updatedAt === 'number' && Number.isFinite(input.updatedAt)
        ? Math.floor(input.updatedAt)
        : Date.now(),
    bookmarks,
    cameraPresets,
    recentNasScopes,
    lastNasSession,
  };
}

export function parseNasDeviceSyncShard(raw: unknown): NasDeviceSyncShard | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const candidate = raw as Partial<NasDeviceSyncShard>;
  if (candidate.schemaVersion !== 1) return null;
  if (typeof candidate.deviceId !== 'string' || !candidate.deviceId.trim()) return null;
  if (typeof candidate.serverKey !== 'string' || !candidate.serverKey.trim()) return null;

  return buildLocalNasDeviceSyncShard({
    deviceId: candidate.deviceId,
    deviceLabel: typeof candidate.deviceLabel === 'string' ? candidate.deviceLabel : 'Other Device',
    serverKey: candidate.serverKey,
    updatedAt:
      typeof candidate.updatedAt === 'number' && Number.isFinite(candidate.updatedAt)
        ? candidate.updatedAt
        : 0,
    bookmarks: Array.isArray(candidate.bookmarks) ? candidate.bookmarks : [],
    cameraPresets: Array.isArray(candidate.cameraPresets) ? candidate.cameraPresets : [],
    recentNasScopes: Array.isArray(candidate.recentNasScopes) ? candidate.recentNasScopes : [],
    lastNasSession: candidate.lastNasSession ?? null,
  });
}

function getScopeDedupeIdentity(entry: RecentNasScopeEntry): string {
  if (entry.browseMode === 'album' && entry.album) {
    return `album:${entry.space}:${entry.album.id}`;
  }
  if (entry.browseMode === 'folder' && entry.folder?.path) {
    return `folder:${entry.space}:${normalizeFolderPath(entry.folder.path)}`;
  }
  return entry.key;
}

function getPresetEffectiveTimestamp(preset: SyncableCameraPreset): number {
  return Math.max(preset.updatedAt ?? 0, preset.deletedAt ?? 0);
}

function isPresetTombstone(preset: SyncableCameraPreset): boolean {
  if (typeof preset.deletedAt !== 'number' || preset.deletedAt <= 0) return false;
  return preset.deletedAt >= (preset.updatedAt ?? 0);
}

function sortPresetsStable(presets: readonly SyncableCameraPreset[]): SyncableCameraPreset[] {
  return [...presets].sort((a, b) => {
    const pinA = a.pinned ? 1 : 0;
    const pinB = b.pinned ? 1 : 0;
    if (pinA !== pinB) return pinB - pinA;
    return 0;
  });
}

export function mergeRemoteDeviceShards(
  input: MergeRemoteDeviceShardsInput,
): MergeRemoteDeviceShardsResult {
  const localId = sanitizeSyncDeviceId(input.localDeviceId);
  const matchingShards = input.remoteShards
    .map((shard) => parseNasDeviceSyncShard(shard))
    .filter(
      (shard): shard is NasDeviceSyncShard =>
        shard !== null &&
        shard.serverKey === input.serverKey &&
        shard.deviceId !== localId,
    );

  // 1) Merge cameraPresets by id (LWW via updatedAt / deletedAt tombstones)
  const presetWinnerById = new Map<string, SyncableCameraPreset>();
  for (const rawLocal of input.localCameraPresets) {
    const clean = sanitizeCameraPresetForSync(rawLocal);
    if (!clean) continue;
    presetWinnerById.set(clean.id, clean);
  }
  for (const shard of matchingShards) {
    for (const remotePreset of shard.cameraPresets) {
      const current = presetWinnerById.get(remotePreset.id);
      if (!current) {
        presetWinnerById.set(remotePreset.id, remotePreset);
        continue;
      }
      const curTs = getPresetEffectiveTimestamp(current);
      const remTs = getPresetEffectiveTimestamp(remotePreset);
      if (remTs > curTs) {
        presetWinnerById.set(remotePreset.id, remotePreset);
      } else if (remTs === curTs && isPresetTombstone(remotePreset) && !isPresetTombstone(current)) {
        presetWinnerById.set(remotePreset.id, remotePreset);
      }
    }
  }
  const activePresets: SyncableCameraPreset[] = [];
  const tombstonePresets: SyncableCameraPreset[] = [];
  for (const winner of presetWinnerById.values()) {
    if (isPresetTombstone(winner)) {
      tombstonePresets.push(winner);
    } else {
      activePresets.push(winner);
    }
  }
  const cameraPresets = sortPresetsStable(activePresets);
  const presetsChanged =
    JSON.stringify(
      input.localCameraPresets
        .map((p) => sanitizeCameraPresetForSync(p))
        .filter((p): p is SyncableCameraPreset => p !== null && !isPresetTombstone(p)),
    ) !== JSON.stringify(cameraPresets);

  // 2) Merge recentNasScopes (dedupe, cap 6, preserve local album passphrase by album.id)
  const localPassphraseByAlbumId = new Map<number, string>();
  if (
    input.localLastSession?.nasAlbum?.id !== undefined &&
    typeof input.localLastSession.nasAlbum.passphrase === 'string' &&
    input.localLastSession.nasAlbum.passphrase.trim()
  ) {
    localPassphraseByAlbumId.set(
      input.localLastSession.nasAlbum.id,
      input.localLastSession.nasAlbum.passphrase.trim(),
    );
  }
  for (const localScope of input.localRecentNasScopes) {
    const pass = localScope.album?.passphrase?.trim();
    if (localScope.album && pass) {
      localPassphraseByAlbumId.set(localScope.album.id, pass);
    }
  }

  const scopeWinnerByIdentity = new Map<string, RecentNasScopeEntry>();
  const considerScope = (entry: RecentNasScopeEntry): void => {
    const identity = getScopeDedupeIdentity(entry);
    const localPass = entry.album ? localPassphraseByAlbumId.get(entry.album.id) : undefined;
    const normalizedEntry: RecentNasScopeEntry = {
      key: entry.key,
      label: entry.label,
      space: entry.space,
      browseMode: entry.browseMode,
      folder: entry.folder
        ? {
            ...(entry.folder.id !== undefined ? { id: entry.folder.id } : {}),
            path: normalizeFolderPath(entry.folder.path),
          }
        : null,
      album: entry.album ? cloneNasAlbumWithOptionalPassphrase(entry.album, localPass) : null,
      updatedAt: entry.updatedAt,
    };
    const existing = scopeWinnerByIdentity.get(identity);
    if (!existing || normalizedEntry.updatedAt > existing.updatedAt) {
      scopeWinnerByIdentity.set(identity, normalizedEntry);
    }
  };

  for (const localScope of input.localRecentNasScopes) {
    considerScope(localScope);
  }
  for (const shard of matchingShards) {
    for (const remoteScope of shard.recentNasScopes) {
      considerScope(remoteScope);
    }
  }

  const recentNasScopes = [...scopeWinnerByIdentity.values()]
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, MAX_SYNC_RECENT_SCOPES);

  const scopesChanged =
    JSON.stringify(input.localRecentNasScopes) !== JSON.stringify(recentNasScopes);

  // 3) Merge synology bookmarks by scopeKey (keep local non-synology untouched)
  const nextBookmarks: Record<string, CullResumeBookmark> = { ...input.localBookmarks };
  const latestRemoteBookmarksByScope: Record<string, RemoteBookmarkCandidate> = {};
  let bookmarksChanged = false;

  for (const shard of matchingShards) {
    for (const remoteBookmark of shard.bookmarks) {
      if (remoteBookmark.source !== 'synology') continue;
      const scopeKey = remoteBookmark.scopeKey;

      const prevRemote = latestRemoteBookmarksByScope[scopeKey];
      if (!prevRemote || remoteBookmark.updatedAt > prevRemote.bookmark.updatedAt) {
        latestRemoteBookmarksByScope[scopeKey] = {
          bookmark: remoteBookmark,
          deviceId: shard.deviceId,
          deviceLabel: shard.deviceLabel,
        };
      }

      const existing = nextBookmarks[scopeKey];
      if (!existing || remoteBookmark.updatedAt > (existing.updatedAt ?? 0)) {
        nextBookmarks[scopeKey] = remoteBookmark;
        bookmarksChanged = true;
      }
    }
  }

  // Cap synology bookmarks at MAX_SYNC_BOOKMARKS while keeping all non-synology bookmarks untouched
  const synologyEntries = Object.values(nextBookmarks).filter((b) => b.source === 'synology');
  if (synologyEntries.length > MAX_SYNC_BOOKMARKS) {
    const keepSynoKeys = new Set(
      synologyEntries
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, MAX_SYNC_BOOKMARKS)
        .map((b) => b.scopeKey),
    );
    for (const b of synologyEntries) {
      if (!keepSynoKeys.has(b.scopeKey)) {
        delete nextBookmarks[b.scopeKey];
      }
    }
  }

  // 4) Pick latest remote NAS session
  let latestRemoteNasSession: MergeRemoteDeviceShardsResult['latestRemoteNasSession'] = null;
  for (const shard of matchingShards) {
    if (!shard.lastNasSession) continue;
    if (!latestRemoteNasSession || shard.updatedAt > latestRemoteNasSession.updatedAt) {
      latestRemoteNasSession = {
        session: shard.lastNasSession,
        deviceId: shard.deviceId,
        deviceLabel: shard.deviceLabel,
        updatedAt: shard.updatedAt,
      };
    }
  }

  return {
    bookmarks: nextBookmarks,
    cameraPresets,
    cameraPresetTombstones: tombstonePresets,
    recentNasScopes,
    latestRemoteBookmarksByScope,
    latestRemoteNasSession,
    changed: {
      bookmarks: bookmarksChanged,
      cameraPresets: presetsChanged,
      recentNasScopes: scopesChanged,
    },
  };
}

function resolveResumeDeckIndexFallback(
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

export function resolveAutoJumpDecision(params: {
  scopeKey: string;
  assets: readonly { id: string; createdAt: number }[];
  localBookmark?: CullResumeBookmark | null;
  remoteCandidate?: RemoteBookmarkCandidate | null;
  currentLocalIndex: number;
  sortOrder?: CullSortOrder;
  resolveDeckIndex?: (
    assets: readonly { id: string; createdAt: number }[],
    bookmark: CullResumeBookmark | null | undefined,
    sortOrder?: CullSortOrder,
  ) => number;
}): AutoJumpDecision {
  const { scopeKey, assets, localBookmark, remoteCandidate, currentLocalIndex, sortOrder } = params;
  if (!remoteCandidate || assets.length === 0) {
    return { shouldAutoJump: false };
  }
  if (remoteCandidate.bookmark.scopeKey !== scopeKey) {
    return { shouldAutoJump: false };
  }
  const localUpdatedAt = localBookmark?.updatedAt ?? 0;
  const remoteUpdatedAt = remoteCandidate.bookmark.updatedAt ?? 0;
  if (!(remoteUpdatedAt > localUpdatedAt)) {
    return { shouldAutoJump: false };
  }

  const resolveFn = params.resolveDeckIndex ?? resolveResumeDeckIndexFallback;
  const targetIndex = resolveFn(assets, remoteCandidate.bookmark, sortOrder ?? 'newest');
  if (targetIndex === currentLocalIndex) {
    return { shouldAutoJump: false };
  }

  return {
    shouldAutoJump: true,
    targetIndex,
    previousIndex: currentLocalIndex,
    deviceLabel: remoteCandidate.deviceLabel,
    remoteUpdatedAt,
  };
}
