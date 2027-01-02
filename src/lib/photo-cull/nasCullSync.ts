/**
 * NAS 多端审片进度、标记状态与全局/工具偏好分片同步纯函数引擎
 * （/home/.andyphonetool/sync/devices/<deviceId>.json）。
 * 约束：零 React Native / expo-* 依赖，零无扩展名相对运行时导入（仅 import type），
 *       供 App 运行时与 node --test 直接共用。
 */
import { ASYNC_STORAGE_KEYS } from '../../constants/storageKeys.ts';
import type {
  DeckActionDockMode,
  DeckDisplayConfig,
  DeckFilmstripLandscapePolicy,
  DeckFilmstripMode,
  DeckFilmstripOrientation,
  DeckHudChromeMode,
  DeckImageFitMode,
  DeckLayoutPresetId,
  DeckRejectVisualMode,
  DeckStageWidthMode,
  DeckTopBarMode,
} from './deckDisplayModel';
import type {
  CameraReviewPreset,
  CullDecision,
  CullGestureMode,
  CullResumeBookmark,
  CullScopeId,
  CullSessionContext,
  CullSortOrder,
  NasAlbumEntry,
  NasBrowseMode,
  NasRatingFilter,
  PendingMutation,
  QuickCapsule,
  RecentNasScopeEntry,
  SynologyPhotosSpace,
} from './types';

export const SYNC_DEVICE_IDENTITY_KEY = ASYNC_STORAGE_KEYS.SYNC_DEVICE_IDENTITY;
export const SYNC_PREFS_META_V1_KEY = ASYNC_STORAGE_KEYS.SYNC_PREFS_META_V1;
export const NAS_SYNC_DEVICES_DIR = '/home/.andyphonetool/sync/devices';

export const MAX_SYNC_BOOKMARKS = 24;
export const MAX_SYNC_SESSION_SKIPPED_IDS = 500;
export const MAX_SYNC_RECENT_SCOPES = 6;
export const MAX_SYNC_PENDING_RATINGS = 300;
export const MAX_SYNC_CAPSULES = 24;
export const MAX_SYNC_PINNED_TOOLS = 24;
export const MAX_SYNC_PRESET_TOMBSTONES = 64;

export type SyncDeckFormFactorSlot = 'phone' | 'tablet';

export interface SyncDeviceIdentity {
  deviceId: string;
  deviceLabel: string;
  createdAt: number;
}

export type SyncableCameraPreset = CameraReviewPreset & {
  updatedAt?: number;
  deletedAt?: number;
};

export interface SyncableNasPendingRating {
  assetId: string;
  space: SynologyPhotosSpace;
  itemIds: number[];
  decision: CullDecision;
  rating: number;
  ownerUserId?: number;
  updatedAt: number;
  clearedAt?: number;
}

export interface VersionedSyncBox<T> {
  value: T;
  updatedAt: number;
}

export interface SyncablePhotoCullCorePrefs {
  gestureMode: CullGestureMode;
  sortOrder: CullSortOrder;
  activePresetId: string | null;
  nasSpace: SynologyPhotosSpace;
  autoSyncNasRatings: boolean;
}

export interface SyncableOverlayPrefs {
  style: 'sparkline' | 'compact' | 'minimal';
  unitMode: 'byte' | 'bit';
  intervalMs: 500 | 1000 | 2000;
  idleFade: boolean;
  edgeSnap: boolean;
  mixAudio: boolean;
}

export interface SyncableDeckDisplaySlots {
  phone?: VersionedSyncBox<DeckDisplayConfig>;
  tablet?: VersionedSyncBox<DeckDisplayConfig>;
}

export interface SyncablePreferencesBundle {
  photoCullPrefs?: VersionedSyncBox<SyncablePhotoCullCorePrefs>;
  capsules?: VersionedSyncBox<QuickCapsule[]>;
  toolHubPinnedIds?: VersionedSyncBox<string[]>;
  netSpeedOverlay?: VersionedSyncBox<SyncableOverlayPrefs>;
  deckDisplayByFormFactor?: SyncableDeckDisplaySlots;
}

export interface NasDeviceSyncShard {
  schemaVersion: 1;
  deviceId: string;
  deviceLabel: string;
  formFactorSlot?: SyncDeckFormFactorSlot;
  serverKey: string;
  updatedAt: number;
  bookmarks: CullResumeBookmark[];
  cameraPresets: SyncableCameraPreset[];
  recentNasScopes: RecentNasScopeEntry[];
  lastNasSession: CullSessionContext | null;
  lastNasSessionUpdatedAt?: number;
  pendingNasRatings?: SyncableNasPendingRating[];
  preferences?: SyncablePreferencesBundle;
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
  localFormFactorSlot?: SyncDeckFormFactorSlot;
  localBookmarks: Record<string, CullResumeBookmark>;
  localCameraPresets: readonly SyncableCameraPreset[];
  localRecentNasScopes: readonly RecentNasScopeEntry[];
  localLastSession?: CullSessionContext | null;
  localPendingNasRatings?: readonly SyncableNasPendingRating[];
  localPreferences?: SyncablePreferencesBundle;
  remoteShards: readonly NasDeviceSyncShard[];
}

export interface MergeRemoteDeviceShardsResult {
  bookmarks: Record<string, CullResumeBookmark>;
  cameraPresets: SyncableCameraPreset[];
  cameraPresetTombstones: SyncableCameraPreset[];
  recentNasScopes: RecentNasScopeEntry[];
  pendingNasRatings: Record<string, SyncableNasPendingRating>;
  pendingNasRatingTombstones: Record<string, SyncableNasPendingRating>;
  preferences: SyncablePreferencesBundle;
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
    cameraPresetTombstones: boolean;
    recentNasScopes: boolean;
    pendingNasRatings: boolean;
    pendingNasRatingTombstones: boolean;
    photoCullPrefs: boolean;
    capsules: boolean;
    toolHubPinnedIds: boolean;
    netSpeedOverlay: boolean;
    deckDisplayForLocalSlot: boolean;
    deckDisplaySlotsMeta: boolean;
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
const VALID_DECISIONS = new Set<CullDecision>(['keep', 'trash', 'favorite', 'skip']);

const DEFAULT_SYNC_DECK_DISPLAY: DeckDisplayConfig = {
  presetId: 'balanced',
  hudChromeMode: 'floating',
  imageFit: 'contain',
  stageWidthMode: 'full',
  rejectVisualMode: 'dim',
  floatOverlaysInStage: true,
  topBarMode: 'compact',
  showExifHud: false,
  showMetaFooter: true,
  filmstripMode: 'always',
  filmstripOrientation: 'auto',
  filmstripLandscapePolicy: 'always_vertical',
  showProgressLine: true,
  showTopProgressChip: true,
  showTopModeChip: true,
  showZoomLockBadge: true,
  showZoomMinimap: true,
  showUndoChip: true,
  hudAutoFadeOnInteract: true,
  showFacePill: true,
  showCardBadges: true,
  actionDockMode: 'full',
  showResumeBanner: true,
  showCloudAutoJumpToast: true,
  localAlbumDockDefaultOpen: true,
};

const DECK_PRESET_TEMPLATES: Readonly<
  Record<Exclude<DeckLayoutPresetId, 'custom'>, Omit<DeckDisplayConfig, 'presetId'>>
> = {
  balanced: {
    hudChromeMode: 'floating',
    imageFit: 'contain',
    stageWidthMode: 'full',
    rejectVisualMode: 'dim',
    floatOverlaysInStage: true,
    topBarMode: 'compact',
    showExifHud: false,
    showMetaFooter: true,
    filmstripMode: 'always',
    filmstripOrientation: 'auto',
    filmstripLandscapePolicy: 'always_vertical',
    showProgressLine: true,
    showTopProgressChip: true,
    showTopModeChip: true,
    showZoomLockBadge: true,
    showZoomMinimap: true,
    showUndoChip: true,
    hudAutoFadeOnInteract: true,
    showFacePill: true,
    showCardBadges: true,
    actionDockMode: 'full',
    showResumeBanner: true,
    showCloudAutoJumpToast: true,
    localAlbumDockDefaultOpen: true,
  },
  immersive: {
    hudChromeMode: 'floating',
    imageFit: 'smart',
    stageWidthMode: 'full',
    rejectVisualMode: 'dim',
    floatOverlaysInStage: true,
    topBarMode: 'compact',
    showExifHud: false,
    showMetaFooter: false,
    filmstripMode: 'burst_only',
    filmstripOrientation: 'auto',
    filmstripLandscapePolicy: 'slack_auto',
    showProgressLine: true,
    showTopProgressChip: true,
    showTopModeChip: false,
    showZoomLockBadge: true,
    showZoomMinimap: true,
    showUndoChip: false,
    hudAutoFadeOnInteract: true,
    showFacePill: true,
    showCardBadges: false,
    actionDockMode: 'icons_only',
    showResumeBanner: false,
    showCloudAutoJumpToast: true,
    localAlbumDockDefaultOpen: false,
  },
  professional: {
    hudChromeMode: 'floating',
    imageFit: 'contain',
    stageWidthMode: 'full',
    rejectVisualMode: 'dim',
    floatOverlaysInStage: true,
    topBarMode: 'full',
    showExifHud: true,
    showMetaFooter: true,
    filmstripMode: 'always',
    filmstripOrientation: 'auto',
    filmstripLandscapePolicy: 'always_vertical',
    showProgressLine: true,
    showTopProgressChip: true,
    showTopModeChip: true,
    showZoomLockBadge: true,
    showZoomMinimap: true,
    showUndoChip: true,
    hudAutoFadeOnInteract: true,
    showFacePill: true,
    showCardBadges: true,
    actionDockMode: 'full',
    showResumeBanner: true,
    showCloudAutoJumpToast: true,
    localAlbumDockDefaultOpen: true,
  },
};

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

/**
 * 保留最新出现顺序的尾部去重（最新跳过的 ID 排在末尾，上限 maxCount）。
 */
export function dedupeTailStrings(
  lists: readonly (readonly string[])[],
  maxCount = MAX_SYNC_SESSION_SKIPPED_IDS,
): string[] {
  const seenFromEnd = new Set<string>();
  const reversedResult: string[] = [];
  for (let li = lists.length - 1; li >= 0; li -= 1) {
    const arr = lists[li];
    for (let i = arr.length - 1; i >= 0; i -= 1) {
      const item = arr[i];
      if (typeof item !== 'string' || !item) continue;
      if (seenFromEnd.has(item)) continue;
      seenFromEnd.add(item);
      reversedResult.push(item);
      if (reversedResult.length >= maxCount) {
        return reversedResult.reverse();
      }
    }
  }
  return reversedResult.reverse();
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
    itemCount:
      typeof candidate.itemCount === 'number' && Number.isFinite(candidate.itemCount)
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
  const rawSkipped = Array.isArray(b.sessionSkippedIds)
    ? b.sessionSkippedIds.filter((id): id is string => typeof id === 'string' && id.length > 0)
    : [];
  const skipped = dedupeTailStrings([rawSkipped], MAX_SYNC_SESSION_SKIPPED_IDS);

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

  const cleanTimeAnchorId =
    typeof p.timeAnchorId === 'string' && p.timeAnchorId.trim() ? p.timeAnchorId.trim() : null;

  return {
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
    ...(deletedAt !== undefined ? { deletedAt } : {}),
  };
}

/**
 * 脱敏清洗单条 NAS 待上云星标草稿（严禁包含 asset / uri / _sid / passphrase）。
 */
export function sanitizePendingNasRatingForSync(raw: unknown): SyncableNasPendingRating | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const c = raw as Partial<SyncableNasPendingRating>;
  if (typeof c.assetId !== 'string') return null;
  const assetId = c.assetId.trim();
  if (!assetId.startsWith('syno:')) return null;

  const itemIds: number[] = [];
  if (Array.isArray(c.itemIds)) {
    for (const rawId of c.itemIds) {
      if (typeof rawId !== 'number' || !Number.isFinite(rawId) || rawId <= 0) continue;
      const cleanId = Math.floor(rawId);
      if (!itemIds.includes(cleanId)) {
        itemIds.push(cleanId);
        if (itemIds.length >= 16) break;
      }
    }
  }

  // 若是未消解活跃草稿，必须具备可提交给 SYNO.Foto 的正整数 itemIds
  const updatedAt = toFiniteNonNegInt(c.updatedAt, 0);
  const clearedAt = toOptionalFiniteNonNegInt(c.clearedAt);
  const isTombstone = clearedAt !== undefined && clearedAt > 0 && clearedAt >= updatedAt;
  if (!isTombstone && itemIds.length === 0) return null;

  const inferredSpace: SynologyPhotosSpace = assetId.startsWith('syno:personal:')
    ? 'personal'
    : c.space === 'personal'
      ? 'personal'
      : 'shared';

  const decision: CullDecision =
    c.decision && VALID_DECISIONS.has(c.decision) ? c.decision : 'keep';
  const fallbackRating =
    decision === 'trash' ? 1 : decision === 'favorite' ? 5 : decision === 'skip' ? 0 : 3;
  const rating =
    typeof c.rating === 'number' && Number.isFinite(c.rating)
      ? Math.min(5, Math.max(0, Math.floor(c.rating)))
      : fallbackRating;
  const ownerUserId = toOptionalFiniteNonNegInt(c.ownerUserId);

  return {
    assetId,
    space: inferredSpace,
    itemIds,
    decision,
    rating,
    ...(ownerUserId !== undefined && ownerUserId > 0 ? { ownerUserId } : {}),
    updatedAt,
    ...(clearedAt !== undefined && clearedAt > 0 ? { clearedAt } : {}),
  };
}

function inferSynoItemIdsFromAssetId(assetId: string): number[] {
  // e.g. "syno:shared:12345" or "syno:personal:98:stem:12345"
  const parts = assetId.split(':');
  for (let i = parts.length - 1; i >= 2; i -= 1) {
    if (/^\d+$/.test(parts[i])) {
      const n = Number(parts[i]);
      if (Number.isSafeInteger(n) && n > 0) return [n];
    }
  }
  return [];
}

/**
 * 从本机 PendingMutation 映射与已清理墓碑构建纯脱敏待上云星标列表（完全剥离含 _sid/passphrase 的 CullAsset URI）。
 */
export function buildSyncablePendingNasRatings(
  pendingMutations: Record<string, PendingMutation> | undefined,
  tombstones?: Record<
    string,
    {
      assetId: string;
      space?: SynologyPhotosSpace;
      itemIds?: readonly number[];
      decision?: CullDecision;
      rating?: number;
      updatedAt: number;
      clearedAt: number;
    }
  >,
): SyncableNasPendingRating[] {
  const byId = new Map<string, SyncableNasPendingRating>();

  if (tombstones) {
    for (const [keyId, tomb] of Object.entries(tombstones)) {
      const clean = sanitizePendingNasRatingForSync({
        assetId: tomb.assetId || keyId,
        space: tomb.space,
        itemIds: tomb.itemIds ?? [],
        decision: tomb.decision ?? 'skip',
        rating: tomb.rating ?? 0,
        updatedAt: tomb.updatedAt,
        clearedAt: tomb.clearedAt,
      });
      if (clean) {
        byId.set(clean.assetId, clean);
      }
    }
  }

  if (pendingMutations) {
    for (const [keyId, mut] of Object.entries(pendingMutations)) {
      if (!mut || typeof mut !== 'object') continue;
      const assetId = (mut.assetId || keyId || '').trim();
      if (!assetId.startsWith('syno:')) continue;
      const rawIds =
        Array.isArray(mut.asset?.synologyItemIds) && mut.asset.synologyItemIds.length > 0
          ? mut.asset.synologyItemIds
          : inferSynoItemIdsFromAssetId(assetId);
      const rating =
        typeof mut.starRating === 'number' && Number.isFinite(mut.starRating)
          ? mut.starRating
          : mut.decision === 'trash'
            ? 1
            : mut.decision === 'favorite'
              ? 5
              : mut.decision === 'skip'
                ? 0
                : 3;
      const clean = sanitizePendingNasRatingForSync({
        assetId,
        space: assetId.startsWith('syno:personal:') ? 'personal' : 'shared',
        itemIds: rawIds,
        decision: mut.decision,
        rating,
        ownerUserId: mut.asset?.ownerUserId,
        updatedAt: mut.createdAt,
      });
      if (!clean) continue;
      const existingTomb = byId.get(clean.assetId);
      if (
        !existingTomb ||
        getPendingRatingEffectiveTimestamp(clean) > getPendingRatingEffectiveTimestamp(existingTomb)
      ) {
        byId.set(clean.assetId, clean);
      }
    }
  }

  return [...byId.values()]
    .sort(
      (a, b) => getPendingRatingEffectiveTimestamp(b) - getPendingRatingEffectiveTimestamp(a),
    )
    .slice(0, MAX_SYNC_PENDING_RATINGS);
}

function sanitizeDeckDisplayForSync(raw: unknown): DeckDisplayConfig | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const defaults = DEFAULT_SYNC_DECK_DISPLAY;
  const imageFit: DeckImageFitMode =
    obj.imageFit === 'contain' || obj.imageFit === 'cover' || obj.imageFit === 'smart'
      ? obj.imageFit
      : defaults.imageFit;
  const stageWidthMode: DeckStageWidthMode =
    obj.stageWidthMode === 'full' || obj.stageWidthMode === 'framed'
      ? obj.stageWidthMode
      : defaults.stageWidthMode;
  const topBarMode: DeckTopBarMode =
    obj.topBarMode === 'compact' || obj.topBarMode === 'full'
      ? obj.topBarMode
      : defaults.topBarMode;
  const filmstripMode: DeckFilmstripMode =
    obj.filmstripMode === 'always' ||
    obj.filmstripMode === 'burst_only' ||
    obj.filmstripMode === 'hidden'
      ? obj.filmstripMode
      : defaults.filmstripMode;
  const filmstripOrientation: DeckFilmstripOrientation =
    obj.filmstripOrientation === 'auto' ||
    obj.filmstripOrientation === 'vertical' ||
    obj.filmstripOrientation === 'horizontal'
      ? obj.filmstripOrientation
      : defaults.filmstripOrientation;
  const filmstripLandscapePolicy: DeckFilmstripLandscapePolicy =
    obj.filmstripLandscapePolicy === 'always_vertical' ||
    obj.filmstripLandscapePolicy === 'slack_auto' ||
    obj.filmstripLandscapePolicy === 'collapsed'
      ? obj.filmstripLandscapePolicy
      : defaults.filmstripLandscapePolicy;
  const actionDockMode: DeckActionDockMode =
    obj.actionDockMode === 'full' ||
    obj.actionDockMode === 'icons_only' ||
    obj.actionDockMode === 'hidden'
      ? obj.actionDockMode
      : defaults.actionDockMode;

  const hudChromeMode: DeckHudChromeMode =
    obj.hudChromeMode === 'floating' || obj.hudChromeMode === 'docked'
      ? obj.hudChromeMode
      : defaults.hudChromeMode;
  const rejectVisualMode: DeckRejectVisualMode =
    obj.rejectVisualMode === 'border' ||
    obj.rejectVisualMode === 'dim' ||
    obj.rejectVisualMode === 'stamp'
      ? obj.rejectVisualMode
      : defaults.rejectVisualMode;

  const fields: Omit<DeckDisplayConfig, 'presetId'> = {
    hudChromeMode,
    imageFit,
    stageWidthMode,
    rejectVisualMode,
    floatOverlaysInStage:
      typeof obj.floatOverlaysInStage === 'boolean'
        ? obj.floatOverlaysInStage
        : defaults.floatOverlaysInStage,
    topBarMode,
    showExifHud:
      typeof obj.showExifHud === 'boolean' ? obj.showExifHud : defaults.showExifHud,
    showMetaFooter:
      typeof obj.showMetaFooter === 'boolean' ? obj.showMetaFooter : defaults.showMetaFooter,
    filmstripMode,
    filmstripOrientation,
    filmstripLandscapePolicy,
    showProgressLine:
      typeof obj.showProgressLine === 'boolean'
        ? obj.showProgressLine
        : defaults.showProgressLine,
    showTopProgressChip:
      typeof obj.showTopProgressChip === 'boolean'
        ? obj.showTopProgressChip
        : defaults.showTopProgressChip,
    showTopModeChip:
      typeof obj.showTopModeChip === 'boolean'
        ? obj.showTopModeChip
        : defaults.showTopModeChip,
    showZoomLockBadge:
      typeof obj.showZoomLockBadge === 'boolean'
        ? obj.showZoomLockBadge
        : defaults.showZoomLockBadge,
    showZoomMinimap:
      typeof obj.showZoomMinimap === 'boolean'
        ? obj.showZoomMinimap
        : defaults.showZoomMinimap,
    showUndoChip:
      typeof obj.showUndoChip === 'boolean' ? obj.showUndoChip : defaults.showUndoChip,
    hudAutoFadeOnInteract:
      typeof obj.hudAutoFadeOnInteract === 'boolean'
        ? obj.hudAutoFadeOnInteract
        : defaults.hudAutoFadeOnInteract,
    showFacePill:
      typeof obj.showFacePill === 'boolean' ? obj.showFacePill : defaults.showFacePill,
    showCardBadges:
      typeof obj.showCardBadges === 'boolean' ? obj.showCardBadges : defaults.showCardBadges,
    actionDockMode,
    showResumeBanner:
      typeof obj.showResumeBanner === 'boolean'
        ? obj.showResumeBanner
        : defaults.showResumeBanner,
    showCloudAutoJumpToast:
      typeof obj.showCloudAutoJumpToast === 'boolean'
        ? obj.showCloudAutoJumpToast
        : defaults.showCloudAutoJumpToast,
    localAlbumDockDefaultOpen:
      typeof obj.localAlbumDockDefaultOpen === 'boolean'
        ? obj.localAlbumDockDefaultOpen
        : defaults.localAlbumDockDefaultOpen,
  };

  let presetId: DeckLayoutPresetId = 'custom';
  for (const key of ['balanced', 'immersive', 'professional'] as const) {
    const tpl = DECK_PRESET_TEMPLATES[key];
    if (
      fields.hudChromeMode === tpl.hudChromeMode &&
      fields.imageFit === tpl.imageFit &&
      fields.stageWidthMode === tpl.stageWidthMode &&
      fields.rejectVisualMode === tpl.rejectVisualMode &&
      fields.floatOverlaysInStage === tpl.floatOverlaysInStage &&
      fields.topBarMode === tpl.topBarMode &&
      fields.showExifHud === tpl.showExifHud &&
      fields.showMetaFooter === tpl.showMetaFooter &&
      fields.filmstripMode === tpl.filmstripMode &&
      fields.filmstripOrientation === tpl.filmstripOrientation &&
      fields.filmstripLandscapePolicy === tpl.filmstripLandscapePolicy &&
      fields.showProgressLine === tpl.showProgressLine &&
      fields.showTopProgressChip === tpl.showTopProgressChip &&
      fields.showTopModeChip === tpl.showTopModeChip &&
      fields.showZoomLockBadge === tpl.showZoomLockBadge &&
      fields.showZoomMinimap === tpl.showZoomMinimap &&
      fields.showUndoChip === tpl.showUndoChip &&
      fields.hudAutoFadeOnInteract === tpl.hudAutoFadeOnInteract &&
      fields.showFacePill === tpl.showFacePill &&
      fields.showCardBadges === tpl.showCardBadges &&
      fields.actionDockMode === tpl.actionDockMode &&
      fields.showResumeBanner === tpl.showResumeBanner &&
      fields.showCloudAutoJumpToast === tpl.showCloudAutoJumpToast &&
      fields.localAlbumDockDefaultOpen === tpl.localAlbumDockDefaultOpen
    ) {
      presetId = key;
      break;
    }
  }

  return {
    presetId,
    ...fields,
  };
}

function sanitizeQuickCapsuleForSync(raw: unknown): QuickCapsule | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const c = raw as Partial<QuickCapsule>;
  if (typeof c.id !== 'string' || !c.id.trim()) return null;
  if (typeof c.label !== 'string' || !c.label.trim()) return null;
  const actionKind = c.actionKind === 'synology_star' ? 'synology_star' : 'album';
  const decision: CullDecision =
    c.decision && VALID_DECISIONS.has(c.decision) ? c.decision : 'keep';
  const clean: QuickCapsule = {
    id: c.id.trim().slice(0, 64),
    label: c.label.trim().slice(0, 48),
    icon: typeof c.icon === 'string' && c.icon.trim() ? c.icon.trim().slice(0, 40) : 'folder-open',
    actionKind,
    decision,
    accentColor:
      typeof c.accentColor === 'string' && c.accentColor.trim()
        ? c.accentColor.trim().slice(0, 24)
        : '#38BDF8',
  };
  if (typeof c.targetAlbumName === 'string' && c.targetAlbumName.trim()) {
    clean.targetAlbumName = c.targetAlbumName.trim().slice(0, 64);
  }
  if (typeof c.starRating === 'number' && Number.isFinite(c.starRating)) {
    clean.starRating = Math.min(5, Math.max(0, Math.floor(c.starRating)));
  }
  return clean;
}

function sanitizeOverlayPrefsForSync(raw: unknown): SyncableOverlayPrefs | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Partial<SyncableOverlayPrefs>;
  const style =
    o.style === 'minimal' || o.style === 'compact' || o.style === 'sparkline'
      ? o.style
      : 'sparkline';
  const unitMode = o.unitMode === 'bit' ? 'bit' : 'byte';
  const intervalMs =
    o.intervalMs === 500 || o.intervalMs === 1000 || o.intervalMs === 2000 ? o.intervalMs : 1000;
  return {
    style,
    unitMode,
    intervalMs,
    idleFade: typeof o.idleFade === 'boolean' ? o.idleFade : true,
    edgeSnap: typeof o.edgeSnap === 'boolean' ? o.edgeSnap : true,
    mixAudio: typeof o.mixAudio === 'boolean' ? o.mixAudio : true,
  };
}

function sanitizePhotoCullCorePrefsForSync(raw: unknown): SyncablePhotoCullCorePrefs | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const p = raw as Partial<SyncablePhotoCullCorePrefs>;
  return {
    gestureMode: p.gestureMode === 'phoom_up' ? 'phoom_up' : 'four_way',
    sortOrder: p.sortOrder === 'oldest' ? 'oldest' : 'newest',
    activePresetId:
      typeof p.activePresetId === 'string' && p.activePresetId.trim()
        ? p.activePresetId.trim()
        : null,
    nasSpace: p.nasSpace === 'personal' ? 'personal' : 'shared',
    autoSyncNasRatings: typeof p.autoSyncNasRatings === 'boolean' ? p.autoSyncNasRatings : true,
  };
}

function sanitizePinnedToolIdsForSync(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null;
  const result: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim().slice(0, 64);
    if (!trimmed || result.includes(trimmed)) continue;
    result.push(trimmed);
    if (result.length >= MAX_SYNC_PINNED_TOOLS) break;
  }
  return result;
}

function sanitizeVersionedBox<T>(
  raw: unknown,
  sanitizeValue: (val: unknown) => T | null,
): VersionedSyncBox<T> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const box = raw as { value?: unknown; updatedAt?: unknown };
  const updatedAt = toOptionalFiniteNonNegInt(box.updatedAt);
  if (!updatedAt || updatedAt <= 0) return undefined;
  const cleanVal = sanitizeValue(box.value);
  if (cleanVal === null) return undefined;
  return {
    value: cleanVal,
    updatedAt,
  };
}

export function sanitizePreferencesBundleForSync(
  raw: unknown,
): SyncablePreferencesBundle | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const b = raw as Record<string, unknown>;

  const photoCullPrefs = sanitizeVersionedBox(b.photoCullPrefs, sanitizePhotoCullCorePrefsForSync);
  const capsules = sanitizeVersionedBox(b.capsules, (val) => {
    if (!Array.isArray(val)) return null;
    const list: QuickCapsule[] = [];
    const seen = new Set<string>();
    for (const item of val) {
      const clean = sanitizeQuickCapsuleForSync(item);
      if (!clean || seen.has(clean.id)) continue;
      seen.add(clean.id);
      list.push(clean);
      if (list.length >= MAX_SYNC_CAPSULES) break;
    }
    return list;
  });
  const toolHubPinnedIds = sanitizeVersionedBox(b.toolHubPinnedIds, sanitizePinnedToolIdsForSync);
  const netSpeedOverlay = sanitizeVersionedBox(b.netSpeedOverlay, sanitizeOverlayPrefsForSync);

  let deckDisplayByFormFactor: SyncableDeckDisplaySlots | undefined;
  if (
    b.deckDisplayByFormFactor &&
    typeof b.deckDisplayByFormFactor === 'object' &&
    !Array.isArray(b.deckDisplayByFormFactor)
  ) {
    const rawSlots = b.deckDisplayByFormFactor as Record<string, unknown>;
    const phone = sanitizeVersionedBox(rawSlots.phone, sanitizeDeckDisplayForSync);
    const tablet = sanitizeVersionedBox(rawSlots.tablet, sanitizeDeckDisplayForSync);
    if (phone || tablet) {
      deckDisplayByFormFactor = {
        ...(phone ? { phone } : {}),
        ...(tablet ? { tablet } : {}),
      };
    }
  }

  if (
    !photoCullPrefs &&
    !capsules &&
    !toolHubPinnedIds &&
    !netSpeedOverlay &&
    !deckDisplayByFormFactor
  ) {
    return undefined;
  }

  return {
    ...(photoCullPrefs ? { photoCullPrefs } : {}),
    ...(capsules ? { capsules } : {}),
    ...(toolHubPinnedIds ? { toolHubPinnedIds } : {}),
    ...(netSpeedOverlay ? { netSpeedOverlay } : {}),
    ...(deckDisplayByFormFactor ? { deckDisplayByFormFactor } : {}),
  };
}

export function buildLocalNasDeviceSyncShard(input: {
  deviceId: string;
  deviceLabel: string;
  formFactorSlot?: SyncDeckFormFactorSlot;
  serverKey: string;
  updatedAt?: number;
  bookmarks: Record<string, CullResumeBookmark> | readonly CullResumeBookmark[];
  cameraPresets: readonly SyncableCameraPreset[];
  recentNasScopes: readonly RecentNasScopeEntry[];
  lastNasSession?: CullSessionContext | null;
  lastNasSessionUpdatedAt?: number;
  pendingNasRatings?: readonly SyncableNasPendingRating[];
  preferences?: SyncablePreferencesBundle;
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
  const lastNasSessionUpdatedAtRaw = toOptionalFiniteNonNegInt(input.lastNasSessionUpdatedAt);
  const lastNasSessionUpdatedAt =
    lastNasSession && lastNasSessionUpdatedAtRaw && lastNasSessionUpdatedAtRaw > 0
      ? lastNasSessionUpdatedAtRaw
      : undefined;

  const pendingNasRatings = Array.isArray(input.pendingNasRatings)
    ? input.pendingNasRatings
        .map((item) => sanitizePendingNasRatingForSync(item))
        .filter((item): item is SyncableNasPendingRating => item !== null)
        .sort(
          (a, b) =>
            getPendingRatingEffectiveTimestamp(b) - getPendingRatingEffectiveTimestamp(a),
        )
        .slice(0, MAX_SYNC_PENDING_RATINGS)
    : undefined;

  const preferences = sanitizePreferencesBundleForSync(input.preferences);
  const formFactorSlot: SyncDeckFormFactorSlot | undefined =
    input.formFactorSlot === 'phone' || input.formFactorSlot === 'tablet'
      ? input.formFactorSlot
      : undefined;

  return {
    schemaVersion: 1,
    deviceId: sanitizeSyncDeviceId(input.deviceId),
    deviceLabel: input.deviceLabel.trim() || 'Unknown Device',
    ...(formFactorSlot ? { formFactorSlot } : {}),
    serverKey: input.serverKey.trim(),
    updatedAt:
      typeof input.updatedAt === 'number' && Number.isFinite(input.updatedAt)
        ? Math.floor(input.updatedAt)
        : Date.now(),
    bookmarks,
    cameraPresets,
    recentNasScopes,
    lastNasSession,
    ...(lastNasSessionUpdatedAt ? { lastNasSessionUpdatedAt } : {}),
    ...(pendingNasRatings && pendingNasRatings.length > 0 ? { pendingNasRatings } : {}),
    ...(preferences ? { preferences } : {}),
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
    formFactorSlot: candidate.formFactorSlot,
    serverKey: candidate.serverKey,
    updatedAt:
      typeof candidate.updatedAt === 'number' && Number.isFinite(candidate.updatedAt)
        ? candidate.updatedAt
        : 0,
    bookmarks: Array.isArray(candidate.bookmarks) ? candidate.bookmarks : [],
    cameraPresets: Array.isArray(candidate.cameraPresets) ? candidate.cameraPresets : [],
    recentNasScopes: Array.isArray(candidate.recentNasScopes) ? candidate.recentNasScopes : [],
    lastNasSession: candidate.lastNasSession ?? null,
    lastNasSessionUpdatedAt: candidate.lastNasSessionUpdatedAt,
    pendingNasRatings: Array.isArray(candidate.pendingNasRatings)
      ? candidate.pendingNasRatings
      : undefined,
    preferences: candidate.preferences,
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

function getPendingRatingEffectiveTimestamp(item: SyncableNasPendingRating): number {
  return Math.max(item.updatedAt, item.clearedAt ?? 0);
}

function isPendingRatingTombstone(item: SyncableNasPendingRating): boolean {
  if (typeof item.clearedAt !== 'number' || item.clearedAt <= 0) return false;
  return item.clearedAt >= item.updatedAt;
}

function sortPresetsStable(presets: readonly SyncableCameraPreset[]): SyncableCameraPreset[] {
  return [...presets].sort((a, b) => {
    const pinA = a.pinned ? 1 : 0;
    const pinB = b.pinned ? 1 : 0;
    if (pinA !== pinB) return pinB - pinA;
    return 0;
  });
}

function pickNewerVersionedBox<T>(
  localBox: VersionedSyncBox<T> | undefined,
  remoteCandidates: readonly (VersionedSyncBox<T> | undefined)[],
): { winner: VersionedSyncBox<T> | undefined; changedFromLocal: boolean } {
  let winner = localBox;
  for (const remote of remoteCandidates) {
    if (!remote) continue;
    if (!winner || remote.updatedAt > winner.updatedAt) {
      winner = remote;
    }
  }
  const changedFromLocal =
    winner !== undefined &&
    (!localBox ||
      winner.updatedAt !== localBox.updatedAt ||
      JSON.stringify(winner.value) !== JSON.stringify(localBox.value));
  return { winner, changedFromLocal };
}

export function mergeRemoteDeviceShards(
  input: MergeRemoteDeviceShardsInput,
): MergeRemoteDeviceShardsResult {
  const localId = sanitizeSyncDeviceId(input.localDeviceId);
  const localSlot: SyncDeckFormFactorSlot =
    input.localFormFactorSlot === 'tablet' ? 'tablet' : 'phone';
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
  const initialLocalActivePresets: SyncableCameraPreset[] = [];
  const initialLocalTombstonePresets: SyncableCameraPreset[] = [];
  for (const rawLocal of input.localCameraPresets) {
    const clean = sanitizeCameraPresetForSync(rawLocal);
    if (!clean) continue;
    presetWinnerById.set(clean.id, clean);
    if (isPresetTombstone(clean)) {
      initialLocalTombstonePresets.push(clean);
    } else {
      initialLocalActivePresets.push(clean);
    }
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
  const rawTombstonePresets: SyncableCameraPreset[] = [];
  for (const winner of presetWinnerById.values()) {
    if (isPresetTombstone(winner)) {
      rawTombstonePresets.push(winner);
    } else {
      activePresets.push(winner);
    }
  }
  const cameraPresets = sortPresetsStable(activePresets);
  const cameraPresetTombstones = rawTombstonePresets
    .sort((a, b) => (b.deletedAt ?? 0) - (a.deletedAt ?? 0))
    .slice(0, MAX_SYNC_PRESET_TOMBSTONES);
  const presetsChanged =
    JSON.stringify(sortPresetsStable(initialLocalActivePresets)) !==
    JSON.stringify(cameraPresets);
  const presetTombstonesChanged =
    JSON.stringify(
      [...initialLocalTombstonePresets]
        .sort((a, b) => (b.deletedAt ?? 0) - (a.deletedAt ?? 0))
        .slice(0, MAX_SYNC_PRESET_TOMBSTONES),
    ) !== JSON.stringify(cameraPresetTombstones);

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

  // 3) Merge synology bookmarks by scopeKey (cursor LWW + sessionSkippedIds cross-device union!)
  const nextBookmarks: Record<string, CullResumeBookmark> = { ...input.localBookmarks };
  const latestRemoteBookmarksByScope: Record<string, RemoteBookmarkCandidate> = {};
  const remoteBookmarksGroupedByScope = new Map<string, CullResumeBookmark[]>();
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

      const list = remoteBookmarksGroupedByScope.get(scopeKey);
      if (list) {
        list.push(remoteBookmark);
      } else {
        remoteBookmarksGroupedByScope.set(scopeKey, [remoteBookmark]);
      }
    }
  }

  for (const [scopeKey, remoteList] of remoteBookmarksGroupedByScope.entries()) {
    const existingLocal = nextBookmarks[scopeKey];
    const allForScope: CullResumeBookmark[] =
      existingLocal && existingLocal.source === 'synology'
        ? [existingLocal, ...remoteList]
        : [...remoteList];
    // 按 updatedAt 升序排列：最新书签位于末尾，保证最新游标胜出且最新跳过 ID 位于尾部不被截断
    allForScope.sort((a, b) => (a.updatedAt ?? 0) - (b.updatedAt ?? 0));
    const cursorWinner = allForScope[allForScope.length - 1];
    const unionSkippedIds = dedupeTailStrings(
      allForScope.map((b) => b.sessionSkippedIds ?? []),
      MAX_SYNC_SESSION_SKIPPED_IDS,
    );
    const mergedBookmark: CullResumeBookmark = {
      ...cursorWinner,
      sessionSkippedIds: unionSkippedIds,
    };
    if (!existingLocal || JSON.stringify(existingLocal) !== JSON.stringify(mergedBookmark)) {
      nextBookmarks[scopeKey] = mergedBookmark;
      bookmarksChanged = true;
    }
  }

  // latestRemoteBookmarksByScope 也附带跨端 union 后的 sessionSkippedIds，方便滑卡台直接消费
  for (const [scopeKey, candidate] of Object.entries(latestRemoteBookmarksByScope)) {
    const mergedForScope = nextBookmarks[scopeKey];
    if (mergedForScope && mergedForScope.source === 'synology') {
      latestRemoteBookmarksByScope[scopeKey] = {
        ...candidate,
        bookmark: {
          ...candidate.bookmark,
          sessionSkippedIds: mergedForScope.sessionSkippedIds,
        },
      };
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
        bookmarksChanged = true;
      }
    }
  }

  // 4) Merge pendingNasRatings by assetId (LWW + clearedAt tombstone wins ties to prevent rollback)
  const pendingWinnerById = new Map<string, SyncableNasPendingRating>();
  const initialLocalActivePending: Record<string, SyncableNasPendingRating> = {};
  const initialLocalPendingTombstones: Record<string, SyncableNasPendingRating> = {};

  for (const rawLocal of input.localPendingNasRatings ?? []) {
    const clean = sanitizePendingNasRatingForSync(rawLocal);
    if (!clean) continue;
    pendingWinnerById.set(clean.assetId, clean);
    if (isPendingRatingTombstone(clean)) {
      initialLocalPendingTombstones[clean.assetId] = clean;
    } else {
      initialLocalActivePending[clean.assetId] = clean;
    }
  }

  for (const shard of matchingShards) {
    for (const remoteItem of shard.pendingNasRatings ?? []) {
      const current = pendingWinnerById.get(remoteItem.assetId);
      if (!current) {
        pendingWinnerById.set(remoteItem.assetId, remoteItem);
        continue;
      }
      const curTs = getPendingRatingEffectiveTimestamp(current);
      const remTs = getPendingRatingEffectiveTimestamp(remoteItem);
      if (remTs > curTs) {
        pendingWinnerById.set(remoteItem.assetId, remoteItem);
      } else if (
        remTs === curTs &&
        isPendingRatingTombstone(remoteItem) &&
        !isPendingRatingTombstone(current)
      ) {
        pendingWinnerById.set(remoteItem.assetId, remoteItem);
      }
    }
  }

  const sortedPendingWinners = [...pendingWinnerById.values()]
    .sort(
      (a, b) => getPendingRatingEffectiveTimestamp(b) - getPendingRatingEffectiveTimestamp(a),
    )
    .slice(0, MAX_SYNC_PENDING_RATINGS);

  const pendingNasRatings: Record<string, SyncableNasPendingRating> = {};
  const pendingNasRatingTombstones: Record<string, SyncableNasPendingRating> = {};
  for (const winner of sortedPendingWinners) {
    if (isPendingRatingTombstone(winner)) {
      pendingNasRatingTombstones[winner.assetId] = winner;
    } else {
      pendingNasRatings[winner.assetId] = winner;
    }
  }

  const pendingNasRatingsChanged =
    JSON.stringify(initialLocalActivePending) !== JSON.stringify(pendingNasRatings);
  const pendingNasRatingTombstonesChanged =
    JSON.stringify(initialLocalPendingTombstones) !== JSON.stringify(pendingNasRatingTombstones);

  // 5) Merge versioned preferences (LWW + phone/tablet DeckDisplayConfig slot isolation)
  const localPrefsBundle = sanitizePreferencesBundleForSync(input.localPreferences) ?? {};
  const photoCullPrefsPick = pickNewerVersionedBox(
    localPrefsBundle.photoCullPrefs,
    matchingShards.map((s) => s.preferences?.photoCullPrefs),
  );
  const capsulesPick = pickNewerVersionedBox(
    localPrefsBundle.capsules,
    matchingShards.map((s) => s.preferences?.capsules),
  );
  const toolHubPinnedPick = pickNewerVersionedBox(
    localPrefsBundle.toolHubPinnedIds,
    matchingShards.map((s) => s.preferences?.toolHubPinnedIds),
  );
  const netSpeedOverlayPick = pickNewerVersionedBox(
    localPrefsBundle.netSpeedOverlay,
    matchingShards.map((s) => s.preferences?.netSpeedOverlay),
  );
  const phoneDeckPick = pickNewerVersionedBox(
    localPrefsBundle.deckDisplayByFormFactor?.phone,
    matchingShards.map((s) => s.preferences?.deckDisplayByFormFactor?.phone),
  );
  const tabletDeckPick = pickNewerVersionedBox(
    localPrefsBundle.deckDisplayByFormFactor?.tablet,
    matchingShards.map((s) => s.preferences?.deckDisplayByFormFactor?.tablet),
  );

  const mergedDeckSlots: SyncableDeckDisplaySlots | undefined =
    phoneDeckPick.winner || tabletDeckPick.winner
      ? {
          ...(phoneDeckPick.winner ? { phone: phoneDeckPick.winner } : {}),
          ...(tabletDeckPick.winner ? { tablet: tabletDeckPick.winner } : {}),
        }
      : undefined;

  const mergedPreferences: SyncablePreferencesBundle = {
    ...(photoCullPrefsPick.winner ? { photoCullPrefs: photoCullPrefsPick.winner } : {}),
    ...(capsulesPick.winner ? { capsules: capsulesPick.winner } : {}),
    ...(toolHubPinnedPick.winner ? { toolHubPinnedIds: toolHubPinnedPick.winner } : {}),
    ...(netSpeedOverlayPick.winner ? { netSpeedOverlay: netSpeedOverlayPick.winner } : {}),
    ...(mergedDeckSlots ? { deckDisplayByFormFactor: mergedDeckSlots } : {}),
  };

  const deckDisplayForLocalSlotChanged =
    localSlot === 'tablet'
      ? tabletDeckPick.changedFromLocal
      : phoneDeckPick.changedFromLocal;
  const deckDisplaySlotsMetaChanged =
    phoneDeckPick.changedFromLocal || tabletDeckPick.changedFromLocal;

  // 6) Pick latest remote NAS session (prefer explicit lastNasSessionUpdatedAt over shard.updatedAt)
  let latestRemoteNasSession: MergeRemoteDeviceShardsResult['latestRemoteNasSession'] = null;
  for (const shard of matchingShards) {
    if (!shard.lastNasSession) continue;
    const effectiveSessionUpdatedAt =
      typeof shard.lastNasSessionUpdatedAt === 'number' && shard.lastNasSessionUpdatedAt > 0
        ? shard.lastNasSessionUpdatedAt
        : shard.updatedAt;
    if (!latestRemoteNasSession || effectiveSessionUpdatedAt > latestRemoteNasSession.updatedAt) {
      const remoteAlbum = shard.lastNasSession.nasAlbum;
      const localPass = remoteAlbum ? localPassphraseByAlbumId.get(remoteAlbum.id) : undefined;
      latestRemoteNasSession = {
        session: {
          ...shard.lastNasSession,
          nasAlbum: remoteAlbum
            ? cloneNasAlbumWithOptionalPassphrase(remoteAlbum, localPass)
            : null,
        },
        deviceId: shard.deviceId,
        deviceLabel: shard.deviceLabel,
        updatedAt: effectiveSessionUpdatedAt,
      };
    }
  }

  return {
    bookmarks: nextBookmarks,
    cameraPresets,
    cameraPresetTombstones,
    recentNasScopes,
    pendingNasRatings,
    pendingNasRatingTombstones,
    preferences: mergedPreferences,
    latestRemoteBookmarksByScope,
    latestRemoteNasSession,
    changed: {
      bookmarks: bookmarksChanged,
      cameraPresets: presetsChanged,
      cameraPresetTombstones: presetTombstonesChanged,
      recentNasScopes: scopesChanged,
      pendingNasRatings: pendingNasRatingsChanged,
      pendingNasRatingTombstones: pendingNasRatingTombstonesChanged,
      photoCullPrefs: photoCullPrefsPick.changedFromLocal,
      capsules: capsulesPick.changedFromLocal,
      toolHubPinnedIds: toolHubPinnedPick.changedFromLocal,
      netSpeedOverlay: netSpeedOverlayPick.changedFromLocal,
      deckDisplayForLocalSlot: deckDisplayForLocalSlotChanged,
      deckDisplaySlotsMeta: deckDisplaySlotsMetaChanged,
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
