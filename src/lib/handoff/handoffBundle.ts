/**
 * 跨设备扫码接续数据包（pure TypeScript，零 React / RN / Expo 运行时依赖）：
 * - 定义 DeviceHandoffBundleV1 结构；
 * - 提供脱敏打包函数 buildSanitizedHandoffBundle（支持独立控制 NAS 登录凭据与相册口令，支持 L1 单码 compactMode）；
 * - 提供幂等合并函数 mergeImportedHandoffBundle（严格保留本地已解锁相册口令、local 书签不受影响）。
 */
import type {
  CameraReviewPreset,
  CullResumeBookmark,
  CullSessionContext,
  NasAlbumEntry,
  PhotoCullPrefs,
  QuickCapsule,
  RecentNasScopeEntry,
} from '../photo-cull/types';

export interface HandoffNasServerConfig {
  scheme: 'https' | 'http';
  host: string;
  port: number;
  account: string;
  connectionMode: 'direct' | 'quickconnect';
  quickConnectId: string;
  resolvedRoute?: string;
}

export interface HandoffOverlayConfig {
  style: 'sparkline' | 'compact' | 'minimal';
  unitMode: 'byte' | 'bit';
  intervalMs: 500 | 1000 | 2000;
  idleFade: boolean;
  edgeSnap: boolean;
  mixAudio: boolean;
}

export interface HandoffNasCredentialsExport {
  serverConfig: HandoffNasServerConfig | null;
  trustedCerts: Record<string, string>;
  hasSavedPassword: boolean;
  password?: string;
  deviceToken?: string;
}

export interface HandoffBookmarkWireEntry {
  scopeKey: string;
  title: string;
  source: 'synology';
  anchorAssetId: string;
  anchorCreatedAt: number;
  currentIndex: number;
  totalAtSave: number;
  loadedOffset: number;
  windowStartOffset?: number;
  rawAnchorOffset?: number;
  knownTotalCount?: number;
  sessionSkippedIds?: string[];
  updatedAt: number;
}

export interface DeviceHandoffBundleV1 {
  schemaVersion: 1;
  createdAt: number;
  senderLabel: string;
  flags: {
    includedNasPassword: boolean;
    includedAlbumPassphrases: boolean;
    compactMode: boolean;
  };
  nas: {
    serverConfig: HandoffNasServerConfig | null;
    trustedCerts: Record<string, string>;
    password?: string;
    deviceToken?: string;
  };
  toolHub: {
    pinnedIds: string[];
  };
  netSpeed: HandoffOverlayConfig;
  photoCull: {
    prefs: PhotoCullPrefs;
    cameraPresets: CameraReviewPreset[];
    capsules: QuickCapsule[];
    recentNasScopes: RecentNasScopeEntry[];
    nasBookmarks: HandoffBookmarkWireEntry[];
    pinExifHud: boolean;
  };
}

export interface BuildHandoffBundleInput {
  senderLabel: string;
  createdAt?: number;
  includeNasPassword: boolean;
  includeAlbumPassphrases: boolean;
  compactMode?: boolean;
  nas: HandoffNasCredentialsExport;
  toolHub: {
    pinnedIds: string[];
  };
  netSpeed: HandoffOverlayConfig;
  photoCull: {
    prefs: PhotoCullPrefs;
    cameraPresets: CameraReviewPreset[];
    capsules: QuickCapsule[];
    recentNasScopes: RecentNasScopeEntry[];
    nasBookmarks: readonly CullResumeBookmark[];
    pinExifHud: boolean;
  };
  /** 仅 compactMode 下使用的软字节预算（默认 550 字节） */
  compactTargetBytes?: number;
}

export interface LocalHandoffMergeState {
  toolHub: {
    pinnedIds: string[];
    recentIds: string[];
  };
  netSpeed: HandoffOverlayConfig;
  photoCull: {
    prefs: PhotoCullPrefs;
    cameraPresets: CameraReviewPreset[];
    capsules: QuickCapsule[] | null;
    recentNasScopes: RecentNasScopeEntry[];
    resumeBookmarks: Record<string, CullResumeBookmark>;
    pinExifHud: boolean;
  };
}

export interface MergeImportedHandoffStats {
  presetsImported: number;
  bookmarksImported: number;
  recentScopesImported: number;
  pinnedToolsImported: number;
}

export type MergeImportedHandoffResult =
  | {
      ok: true;
      bundle: DeviceHandoffBundleV1;
      nas: {
        serverConfig: HandoffNasServerConfig | null;
        trustedCerts: Record<string, string>;
        hasSavedPassword: boolean;
        password?: string;
        deviceToken?: string;
      };
      merged: LocalHandoffMergeState;
      stats: MergeImportedHandoffStats;
    }
  | {
      ok: false;
      error: string;
    };

const MAX_PINNED_TOOLS = 24;
const MAX_BOOKMARKS = 24;
const MAX_RECENT_SCOPES = 6;
const DEFAULT_COMPACT_TARGET_BYTES = 550;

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

function sanitizeStringArray(raw: unknown, maxLength: number): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || out.includes(trimmed)) continue;
    out.push(trimmed);
    if (out.length >= maxLength) break;
  }
  return out;
}

function sanitizeTrustedCerts(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (key && typeof val === 'string' && val.trim()) {
      out[key] = val.trim();
    }
  }
  return out;
}

function sanitizeServerConfig(raw: unknown): HandoffNasServerConfig | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const c = raw as Partial<HandoffNasServerConfig>;
  const scheme: 'https' | 'http' = c.scheme === 'http' ? 'http' : 'https';
  const connectionMode: 'direct' | 'quickconnect' =
    c.connectionMode === 'quickconnect' ? 'quickconnect' : 'direct';
  const port =
    typeof c.port === 'number' && Number.isFinite(c.port) && c.port > 0 && c.port <= 65535
      ? Math.floor(c.port)
      : scheme === 'http'
        ? 5000
        : 5001;
  const config: HandoffNasServerConfig = {
    scheme,
    host: typeof c.host === 'string' ? c.host.trim() : '',
    port,
    account: typeof c.account === 'string' ? c.account.trim() : '',
    connectionMode,
    quickConnectId: typeof c.quickConnectId === 'string' ? c.quickConnectId.trim() : '',
  };
  if (typeof c.resolvedRoute === 'string' && c.resolvedRoute.trim()) {
    config.resolvedRoute = c.resolvedRoute.trim();
  }
  return config;
}

function sanitizeOverlayConfig(raw: unknown, fallback?: HandoffOverlayConfig): HandoffOverlayConfig {
  const base: HandoffOverlayConfig = fallback ?? {
    style: 'sparkline',
    unitMode: 'byte',
    intervalMs: 1000,
    idleFade: true,
    edgeSnap: true,
    mixAudio: true,
  };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ...base };
  const c = raw as Partial<HandoffOverlayConfig>;
  const style =
    c.style === 'sparkline' || c.style === 'compact' || c.style === 'minimal'
      ? c.style
      : base.style;
  const unitMode = c.unitMode === 'byte' || c.unitMode === 'bit' ? c.unitMode : base.unitMode;
  const intervalMs =
    c.intervalMs === 500 || c.intervalMs === 1000 || c.intervalMs === 2000
      ? c.intervalMs
      : base.intervalMs;
  return {
    style,
    unitMode,
    intervalMs,
    idleFade: typeof c.idleFade === 'boolean' ? c.idleFade : base.idleFade,
    edgeSnap: typeof c.edgeSnap === 'boolean' ? c.edgeSnap : base.edgeSnap,
    mixAudio: typeof c.mixAudio === 'boolean' ? c.mixAudio : base.mixAudio,
  };
}

function sanitizeAlbumEntry(
  raw: NasAlbumEntry | null | undefined,
  includePassphrase: boolean,
): NasAlbumEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  if (typeof raw.id !== 'number' || !Number.isFinite(raw.id)) return null;
  if (typeof raw.name !== 'string' || !raw.name.trim()) return null;
  const clean: NasAlbumEntry = {
    id: raw.id,
    name: raw.name.trim(),
    itemCount: typeof raw.itemCount === 'number' && Number.isFinite(raw.itemCount) ? raw.itemCount : 0,
  };
  if (includePassphrase && typeof raw.passphrase === 'string' && raw.passphrase.trim()) {
    clean.passphrase = raw.passphrase.trim();
  }
  if (typeof raw.type === 'string' && raw.type) clean.type = raw.type;
  if (typeof raw.shared === 'boolean') clean.shared = raw.shared;
  return clean;
}

function sanitizeSessionContext(
  raw: CullSessionContext | null | undefined,
  includePassphrase: boolean,
): CullSessionContext | null {
  if (!raw || typeof raw !== 'object') return null;
  if (raw.source !== 'local' && raw.source !== 'synology' && raw.source !== 'demo') return null;
  const nasAlbum = sanitizeAlbumEntry(raw.nasAlbum, includePassphrase);
  const next: CullSessionContext = {
    source: raw.source,
    scope: raw.scope ?? (raw.source === 'synology' ? 'nas_folder' : 'all'),
    monthKey: typeof raw.monthKey === 'string' && raw.monthKey.trim() ? raw.monthKey.trim() : null,
    nasSpace: raw.nasSpace === 'personal' ? 'personal' : 'shared',
    nasBrowseMode:
      raw.nasBrowseMode === 'folder' || raw.nasBrowseMode === 'album'
        ? raw.nasBrowseMode
        : 'timeline',
    nasFolder:
      raw.nasFolder && typeof raw.nasFolder.path === 'string' && raw.nasFolder.path.trim()
        ? {
            ...(typeof raw.nasFolder.id === 'number' && Number.isFinite(raw.nasFolder.id)
              ? { id: raw.nasFolder.id }
              : {}),
            path: raw.nasFolder.path.trim(),
          }
        : null,
    nasAlbum,
    nasRatingFilter:
      raw.nasRatingFilter === 'all' || raw.nasRatingFilter === 'one_star'
        ? raw.nasRatingFilter
        : 'unrated',
    activePresetId:
      typeof raw.activePresetId === 'string' && raw.activePresetId.trim()
        ? raw.activePresetId.trim()
        : null,
  };
  return next;
}

function sanitizePreset(raw: unknown): CameraReviewPreset | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const p = raw as Partial<CameraReviewPreset>;
  if (typeof p.id !== 'string' || !p.id.trim()) return null;
  if (typeof p.folderPath !== 'string' || !p.folderPath.trim()) return null;
  const normalizedPath = p.folderPath.trim().replace(/\/+/g, '/').replace(/\/$/, '') || '/';
  const folderPath = normalizedPath.startsWith('/') ? normalizedPath : `/${normalizedPath}`;
  const out: CameraReviewPreset = {
    id: p.id.trim(),
    name: typeof p.name === 'string' && p.name.trim() ? p.name.trim() : folderPath,
    space: p.space === 'personal' ? 'personal' : 'shared',
    folderPath,
    enableStemGrouping: Boolean(p.enableStemGrouping),
    defaultFilter:
      p.defaultFilter === 'all' || p.defaultFilter === 'one_star' ? p.defaultFilter : 'unrated',
    starOnlyGuard: Boolean(p.starOnlyGuard),
  };
  if (p.pinned) out.pinned = true;
  return out;
}

function sanitizeCapsule(raw: unknown): QuickCapsule | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const c = raw as Partial<QuickCapsule>;
  if (typeof c.id !== 'string' || !c.id.trim()) return null;
  if (typeof c.label !== 'string' || !c.label.trim()) return null;
  if (c.actionKind !== 'album' && c.actionKind !== 'synology_star') return null;
  const out: QuickCapsule = {
    id: c.id.trim(),
    label: c.label.trim(),
    icon: typeof c.icon === 'string' && c.icon ? c.icon : 'star',
    actionKind: c.actionKind,
    decision:
      c.decision === 'keep' ||
      c.decision === 'trash' ||
      c.decision === 'favorite' ||
      c.decision === 'skip'
        ? c.decision
        : 'keep',
    accentColor:
      typeof c.accentColor === 'string' && c.accentColor ? c.accentColor : '#4DA3FF',
  };
  if (typeof c.targetAlbumName === 'string' && c.targetAlbumName.trim()) {
    out.targetAlbumName = c.targetAlbumName.trim();
  }
  if (typeof c.starRating === 'number' && Number.isFinite(c.starRating)) {
    out.starRating = c.starRating;
  }
  return out;
}

function sanitizeRecentScope(
  raw: unknown,
  includePassphrase: boolean,
): RecentNasScopeEntry | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Partial<RecentNasScopeEntry>;
  if (typeof r.key !== 'string' || !r.key.trim()) return null;
  if (typeof r.label !== 'string' || !r.label.trim()) return null;
  if (r.browseMode !== 'folder' && r.browseMode !== 'album') return null;
  const space = r.space === 'personal' ? 'personal' : 'shared';
  const album =
    r.browseMode === 'album' ? sanitizeAlbumEntry(r.album, includePassphrase) : null;
  const folder =
    r.browseMode === 'folder' && r.folder && typeof r.folder.path === 'string' && r.folder.path.trim()
      ? {
          ...(typeof r.folder.id === 'number' && Number.isFinite(r.folder.id)
            ? { id: r.folder.id }
            : {}),
          path: r.folder.path.trim(),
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

function toNonNegInt(val: unknown): number | undefined {
  if (typeof val !== 'number' || !Number.isFinite(val) || val < 0) return undefined;
  return Math.floor(val);
}

function sanitizeBookmarkWire(
  raw: unknown,
  compactMode: boolean,
): HandoffBookmarkWireEntry | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const b = raw as Partial<CullResumeBookmark>;
  // 严禁跨设备导出本机相册 PhotoKit ID 或 demo 占位书签
  if (b.source !== 'synology') return null;
  if (typeof b.scopeKey !== 'string' || !b.scopeKey.trim()) return null;
  if (typeof b.anchorAssetId !== 'string' || !b.anchorAssetId.trim()) return null;

  const entry: HandoffBookmarkWireEntry = {
    scopeKey: b.scopeKey.trim(),
    title: typeof b.title === 'string' && b.title.trim() ? b.title.trim() : 'NAS 评审',
    source: 'synology',
    anchorAssetId: b.anchorAssetId.trim(),
    anchorCreatedAt:
      typeof b.anchorCreatedAt === 'number' && Number.isFinite(b.anchorCreatedAt)
        ? b.anchorCreatedAt
        : 0,
    currentIndex: toNonNegInt(b.currentIndex) ?? 0,
    totalAtSave: toNonNegInt(b.totalAtSave) ?? 0,
    loadedOffset: toNonNegInt(b.loadedOffset) ?? 0,
    updatedAt: typeof b.updatedAt === 'number' && Number.isFinite(b.updatedAt) ? b.updatedAt : 0,
  };

  const windowStartOffset = toNonNegInt(b.windowStartOffset);
  const rawAnchorOffset = toNonNegInt(b.rawAnchorOffset);
  const knownTotalCount = toNonNegInt(b.knownTotalCount);
  if (windowStartOffset !== undefined) entry.windowStartOffset = windowStartOffset;
  if (rawAnchorOffset !== undefined) entry.rawAnchorOffset = rawAnchorOffset;
  if (knownTotalCount !== undefined) entry.knownTotalCount = knownTotalCount;

  if (!compactMode) {
    entry.sessionSkippedIds = Array.isArray(b.sessionSkippedIds)
      ? b.sessionSkippedIds
          .filter((id): id is string => typeof id === 'string' && id.length > 0)
          .slice(-500)
      : [];
  }
  return entry;
}

function wireToFullBookmark(wire: HandoffBookmarkWireEntry): CullResumeBookmark {
  return {
    scopeKey: wire.scopeKey,
    title: wire.title,
    source: 'synology',
    anchorAssetId: wire.anchorAssetId,
    anchorCreatedAt: wire.anchorCreatedAt,
    currentIndex: wire.currentIndex,
    totalAtSave: wire.totalAtSave,
    loadedOffset: wire.loadedOffset,
    ...(wire.windowStartOffset !== undefined ? { windowStartOffset: wire.windowStartOffset } : {}),
    ...(wire.rawAnchorOffset !== undefined ? { rawAnchorOffset: wire.rawAnchorOffset } : {}),
    ...(wire.knownTotalCount !== undefined ? { knownTotalCount: wire.knownTotalCount } : {}),
    sessionSkippedIds: Array.isArray(wire.sessionSkippedIds)
      ? wire.sessionSkippedIds.filter((id): id is string => typeof id === 'string' && id.length > 0)
      : [],
    updatedAt: wire.updatedAt,
  };
}

/**
 * 构建已脱敏的跨设备交接数据包。
 * - `!includeNasPassword`: 严格剥离 `nas.password` 与 `nas.deviceToken`；
 * - `!includeAlbumPassphrases`: 严格剥离 `lastSession.nasAlbum.passphrase` 与 `recentNasScopes[].album.passphrase`；
 * - 永远仅保留 `source === 'synology'` 的审片书签，绝不包含 `_sid` 或本机 PhotoKit ID；
 * - `compactMode: true` 时省略 `sessionSkippedIds`，仅保留最新 2 条书签并按需裁减辅助列表以控制在单码容量内。
 */
export function buildSanitizedHandoffBundle(
  input: BuildHandoffBundleInput,
): DeviceHandoffBundleV1 {
  const compactMode = Boolean(input.compactMode);
  const includeNasPassword = Boolean(input.includeNasPassword);
  const includeAlbumPassphrases = Boolean(input.includeAlbumPassphrases);
  const compactTargetBytes =
    typeof input.compactTargetBytes === 'number' && input.compactTargetBytes > 0
      ? Math.floor(input.compactTargetBytes)
      : DEFAULT_COMPACT_TARGET_BYTES;

  const cleanServerConfig = sanitizeServerConfig(input.nas.serverConfig);
  const cleanTrustedCerts = compactMode ? {} : sanitizeTrustedCerts(input.nas.trustedCerts);

  const nasPayload: DeviceHandoffBundleV1['nas'] = {
    serverConfig: cleanServerConfig,
    trustedCerts: cleanTrustedCerts,
  };
  let actuallyIncludedPassword = false;
  if (includeNasPassword) {
    if (typeof input.nas.password === 'string' && input.nas.password.length > 0) {
      nasPayload.password = input.nas.password;
      actuallyIncludedPassword = true;
    }
    if (typeof input.nas.deviceToken === 'string' && input.nas.deviceToken.trim().length > 0) {
      nasPayload.deviceToken = input.nas.deviceToken.trim();
    }
  }

  const rawLastSession = sanitizeSessionContext(
    input.photoCull.prefs.lastSession,
    includeAlbumPassphrases,
  );
  const prefs: PhotoCullPrefs = {
    gestureMode: input.photoCull.prefs.gestureMode === 'phoom_up' ? 'phoom_up' : 'four_way',
    sortOrder: input.photoCull.prefs.sortOrder === 'oldest' ? 'oldest' : 'newest',
    activePresetId: input.photoCull.prefs.activePresetId ?? null,
    nasSpace: input.photoCull.prefs.nasSpace === 'personal' ? 'personal' : 'shared',
    autoSyncNasRatings:
      typeof input.photoCull.prefs.autoSyncNasRatings === 'boolean'
        ? input.photoCull.prefs.autoSyncNasRatings
        : true,
    ...(rawLastSession ? { lastSession: rawLastSession } : {}),
  };

  const presets = (input.photoCull.cameraPresets ?? [])
    .map((p) => sanitizePreset(p))
    .filter((p): p is CameraReviewPreset => p !== null);

  const capsules = compactMode
    ? []
    : (input.photoCull.capsules ?? [])
        .map((c) => sanitizeCapsule(c))
        .filter((c): c is QuickCapsule => c !== null);

  const recentNasScopes = (input.photoCull.recentNasScopes ?? [])
    .map((s) => sanitizeRecentScope(s, includeAlbumPassphrases))
    .filter((s): s is RecentNasScopeEntry => s !== null)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, compactMode ? 2 : MAX_RECENT_SCOPES);

  const nasBookmarks = (input.photoCull.nasBookmarks ?? [])
    .map((b) => sanitizeBookmarkWire(b, compactMode))
    .filter((b): b is HandoffBookmarkWireEntry => b !== null)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, compactMode ? 2 : MAX_BOOKMARKS);

  const pinnedIds = sanitizeStringArray(
    input.toolHub.pinnedIds,
    compactMode ? 6 : MAX_PINNED_TOOLS,
  );

  const bundle: DeviceHandoffBundleV1 = {
    schemaVersion: 1,
    createdAt: input.createdAt ?? Date.now(),
    senderLabel: input.senderLabel.trim() || 'AndyPhoneTool',
    flags: {
      includedNasPassword: actuallyIncludedPassword,
      includedAlbumPassphrases: includeAlbumPassphrases,
      compactMode,
    },
    nas: nasPayload,
    toolHub: {
      pinnedIds,
    },
    netSpeed: sanitizeOverlayConfig(input.netSpeed),
    photoCull: {
      prefs,
      cameraPresets: compactMode ? presets.slice(0, 2) : presets,
      capsules,
      recentNasScopes,
      nasBookmarks,
      pinExifHud: Boolean(input.photoCull.pinExifHud),
    },
  };

  // L1 单码离线口令兜底：若 JSON 超过目标字节数，按优先级逐级裁减非核心元数据
  if (compactMode) {
    const byteLen = () => getUtf8ByteLength(JSON.stringify(bundle));
    while (bundle.photoCull.recentNasScopes.length > 0 && byteLen() > compactTargetBytes) {
      bundle.photoCull.recentNasScopes.pop();
    }
    while (bundle.photoCull.cameraPresets.length > 0 && byteLen() > compactTargetBytes) {
      bundle.photoCull.cameraPresets.pop();
    }
    while (bundle.toolHub.pinnedIds.length > 0 && byteLen() > compactTargetBytes) {
      bundle.toolHub.pinnedIds.pop();
    }
    while (bundle.photoCull.nasBookmarks.length > 1 && byteLen() > compactTargetBytes) {
      bundle.photoCull.nasBookmarks.pop();
    }
    if (bundle.photoCull.prefs.lastSession && byteLen() > compactTargetBytes) {
      delete bundle.photoCull.prefs.lastSession;
    }
    while (bundle.photoCull.nasBookmarks.length > 0 && byteLen() > compactTargetBytes) {
      bundle.photoCull.nasBookmarks.pop();
    }
  }

  return bundle;
}

/**
 * 校验并合并接收到的 DeviceHandoffBundleV1 JSON。
 * 保证：
 * - 仅接受 schemaVersion === 1；
 * - 仅合并 source === 'synology' 的书签（按 updatedAt LWW），不动本地相册书签；
 * - 若导入的 recentNasScopes 或 lastSession 缺少加密相册 passphrase，严格保留本地已有口令；
 * - toolHub.pinnedIds 取并集（上限 24）。
 */
export function mergeImportedHandoffBundle(
  rawJson: string | unknown,
  localState: LocalHandoffMergeState,
): MergeImportedHandoffResult {
  let parsed: unknown = rawJson;
  if (typeof rawJson === 'string') {
    try {
      parsed = JSON.parse(rawJson);
    } catch {
      return { ok: false, error: '数据包 JSON 解析失败，可能二维码已损坏或口令错误。' };
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: '数据包格式无效。' };
  }

  const candidate = parsed as Partial<DeviceHandoffBundleV1>;
  if (candidate.schemaVersion !== 1) {
    return {
      ok: false,
      error: `不支持的交接包版本（schemaVersion=${String(candidate.schemaVersion)}），请更新两端 App。`,
    };
  }

  const rawNas = candidate.nas;
  const serverConfig = sanitizeServerConfig(rawNas?.serverConfig);
  const trustedCerts = sanitizeTrustedCerts(rawNas?.trustedCerts);
  const password =
    typeof rawNas?.password === 'string' && rawNas.password.length > 0
      ? rawNas.password
      : undefined;
  const deviceToken =
    typeof rawNas?.deviceToken === 'string' && rawNas.deviceToken.trim().length > 0
      ? rawNas.deviceToken.trim()
      : undefined;

  const incomingPinned = sanitizeStringArray(candidate.toolHub?.pinnedIds, MAX_PINNED_TOOLS);
  const mergedPinned = [...localState.toolHub.pinnedIds];
  let pinnedToolsImported = 0;
  for (const id of incomingPinned) {
    if (!mergedPinned.includes(id) && mergedPinned.length < MAX_PINNED_TOOLS) {
      mergedPinned.push(id);
      pinnedToolsImported += 1;
    }
  }

  const mergedNetSpeed = sanitizeOverlayConfig(candidate.netSpeed, localState.netSpeed);

  const rawPhotoCull = candidate.photoCull;
  const incomingPresets = Array.isArray(rawPhotoCull?.cameraPresets)
    ? rawPhotoCull.cameraPresets
        .map((p) => sanitizePreset(p))
        .filter((p): p is CameraReviewPreset => p !== null)
    : [];
  const presetMap = new Map<string, CameraReviewPreset>();
  for (const lp of localState.photoCull.cameraPresets) {
    presetMap.set(lp.id, lp);
  }
  let presetsImported = 0;
  for (const rp of incomingPresets) {
    presetMap.set(rp.id, rp);
    presetsImported += 1;
  }
  const mergedPresets = Array.from(presetMap.values()).sort((a, b) => {
    const pinA = a.pinned ? 1 : 0;
    const pinB = b.pinned ? 1 : 0;
    return pinB - pinA;
  });

  const incomingCapsules = Array.isArray(rawPhotoCull?.capsules)
    ? rawPhotoCull.capsules
        .map((c) => sanitizeCapsule(c))
        .filter((c): c is QuickCapsule => c !== null)
    : [];
  let mergedCapsules: QuickCapsule[] | null = localState.photoCull.capsules;
  if (incomingCapsules.length > 0) {
    const capsuleMap = new Map<string, QuickCapsule>();
    for (const lc of localState.photoCull.capsules ?? []) {
      capsuleMap.set(lc.id, lc);
    }
    for (const rc of incomingCapsules) {
      capsuleMap.set(rc.id, rc);
    }
    mergedCapsules = Array.from(capsuleMap.values());
  }

  // 构建本地已知加密相册口令索引（albumId -> passphrase）
  const localPassphraseByAlbumId = new Map<number, string>();
  const localLastAlbum = localState.photoCull.prefs.lastSession?.nasAlbum;
  if (localLastAlbum?.id !== undefined && localLastAlbum.passphrase) {
    localPassphraseByAlbumId.set(localLastAlbum.id, localLastAlbum.passphrase);
  }
  for (const ls of localState.photoCull.recentNasScopes) {
    if (ls.album?.id !== undefined && ls.album.passphrase) {
      localPassphraseByAlbumId.set(ls.album.id, ls.album.passphrase);
    }
  }

  const incomingScopes = Array.isArray(rawPhotoCull?.recentNasScopes)
    ? rawPhotoCull.recentNasScopes
        .map((s) => sanitizeRecentScope(s, true))
        .filter((s): s is RecentNasScopeEntry => s !== null)
    : [];
  const scopeMap = new Map<string, RecentNasScopeEntry>();
  for (const ls of localState.photoCull.recentNasScopes) {
    scopeMap.set(ls.key, ls);
  }
  let recentScopesImported = 0;
  for (const rs of incomingScopes) {
    const existing = scopeMap.get(rs.key);
    let nextEntry = rs;
    if (rs.album) {
      const preservedPassphrase =
        rs.album.passphrase ||
        existing?.album?.passphrase ||
        localPassphraseByAlbumId.get(rs.album.id);
      if (preservedPassphrase) {
        nextEntry = {
          ...rs,
          album: {
            ...rs.album,
            passphrase: preservedPassphrase,
          },
        };
      }
    }
    if (!existing || nextEntry.updatedAt >= existing.updatedAt) {
      scopeMap.set(rs.key, nextEntry);
      recentScopesImported += 1;
    } else if (existing.album && !existing.album.passphrase && nextEntry.album?.passphrase) {
      scopeMap.set(rs.key, {
        ...existing,
        album: {
          ...existing.album,
          passphrase: nextEntry.album.passphrase,
        },
      });
    }
  }
  const mergedScopes = Array.from(scopeMap.values())
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, MAX_RECENT_SCOPES);

  // 合并书签：严格过滤 source === 'synology'，按 updatedAt LWW，并保留所有 local/demo 书签
  const mergedBookmarks: Record<string, CullResumeBookmark> = {
    ...localState.photoCull.resumeBookmarks,
  };
  const incomingBookmarks = Array.isArray(rawPhotoCull?.nasBookmarks)
    ? rawPhotoCull.nasBookmarks
        .map((b) => sanitizeBookmarkWire(b, false))
        .filter((b): b is HandoffBookmarkWireEntry => b !== null)
    : [];
  let bookmarksImported = 0;
  for (const wire of incomingBookmarks) {
    const full = wireToFullBookmark(wire);
    const existing = mergedBookmarks[full.scopeKey];
    if (!existing || (existing.source === 'synology' && full.updatedAt >= existing.updatedAt)) {
      mergedBookmarks[full.scopeKey] = full;
      bookmarksImported += 1;
    }
  }
  // 限制最多保留 MAX_BOOKMARKS 条 synology 书签，保留所有 local 书签
  const localOnlyBookmarks: CullResumeBookmark[] = [];
  const synoBookmarks: CullResumeBookmark[] = [];
  for (const bm of Object.values(mergedBookmarks)) {
    if (bm.source === 'synology') synoBookmarks.push(bm);
    else localOnlyBookmarks.push(bm);
  }
  synoBookmarks.sort((a, b) => b.updatedAt - a.updatedAt);
  const cappedBookmarks: Record<string, CullResumeBookmark> = {};
  for (const bm of localOnlyBookmarks) {
    cappedBookmarks[bm.scopeKey] = bm;
  }
  for (const bm of synoBookmarks.slice(0, MAX_BOOKMARKS)) {
    cappedBookmarks[bm.scopeKey] = bm;
  }

  // 合并 prefs 与 lastSession（若导入会话指向同加密相册但无口令，则保留本地口令）
  const rawPrefs = rawPhotoCull?.prefs;
  const importedLastSession = sanitizeSessionContext(rawPrefs?.lastSession, true);
  let nextLastSession = localState.photoCull.prefs.lastSession;
  if (importedLastSession) {
    if (importedLastSession.nasAlbum && !importedLastSession.nasAlbum.passphrase) {
      const preserved = localPassphraseByAlbumId.get(importedLastSession.nasAlbum.id);
      if (preserved) {
        importedLastSession.nasAlbum = {
          ...importedLastSession.nasAlbum,
          passphrase: preserved,
        };
      }
    }
    nextLastSession = importedLastSession;
  }
  const mergedPrefs: PhotoCullPrefs = {
    gestureMode:
      rawPrefs?.gestureMode === 'phoom_up' || rawPrefs?.gestureMode === 'four_way'
        ? rawPrefs.gestureMode
        : localState.photoCull.prefs.gestureMode,
    sortOrder:
      rawPrefs?.sortOrder === 'oldest' || rawPrefs?.sortOrder === 'newest'
        ? rawPrefs.sortOrder
        : localState.photoCull.prefs.sortOrder,
    activePresetId:
      rawPrefs && 'activePresetId' in rawPrefs
        ? (rawPrefs.activePresetId ?? null)
        : localState.photoCull.prefs.activePresetId,
    nasSpace:
      rawPrefs?.nasSpace === 'personal' || rawPrefs?.nasSpace === 'shared'
        ? rawPrefs.nasSpace
        : localState.photoCull.prefs.nasSpace,
    autoSyncNasRatings:
      typeof rawPrefs?.autoSyncNasRatings === 'boolean'
        ? rawPrefs.autoSyncNasRatings
        : localState.photoCull.prefs.autoSyncNasRatings,
    ...(nextLastSession ? { lastSession: nextLastSession } : {}),
  };

  const mergedPinExifHud =
    typeof rawPhotoCull?.pinExifHud === 'boolean'
      ? rawPhotoCull.pinExifHud
      : localState.photoCull.pinExifHud;

  const normalizedBundle: DeviceHandoffBundleV1 = {
    schemaVersion: 1,
    createdAt:
      typeof candidate.createdAt === 'number' && Number.isFinite(candidate.createdAt)
        ? candidate.createdAt
        : 0,
    senderLabel:
      typeof candidate.senderLabel === 'string' && candidate.senderLabel.trim()
        ? candidate.senderLabel.trim()
        : '其他设备',
    flags: {
      includedNasPassword: Boolean(candidate.flags?.includedNasPassword && password),
      includedAlbumPassphrases: Boolean(candidate.flags?.includedAlbumPassphrases),
      compactMode: Boolean(candidate.flags?.compactMode),
    },
    nas: {
      serverConfig,
      trustedCerts,
      ...(password ? { password } : {}),
      ...(deviceToken ? { deviceToken } : {}),
    },
    toolHub: {
      pinnedIds: incomingPinned,
    },
    netSpeed: sanitizeOverlayConfig(candidate.netSpeed),
    photoCull: {
      prefs: mergedPrefs,
      cameraPresets: incomingPresets,
      capsules: incomingCapsules,
      recentNasScopes: incomingScopes,
      nasBookmarks: incomingBookmarks,
      pinExifHud: mergedPinExifHud,
    },
  };

  return {
    ok: true,
    bundle: normalizedBundle,
    nas: {
      serverConfig,
      trustedCerts,
      hasSavedPassword: Boolean(password),
      ...(password ? { password } : {}),
      ...(deviceToken ? { deviceToken } : {}),
    },
    merged: {
      toolHub: {
        pinnedIds: mergedPinned,
        recentIds: [...localState.toolHub.recentIds],
      },
      netSpeed: mergedNetSpeed,
      photoCull: {
        prefs: mergedPrefs,
        cameraPresets: mergedPresets,
        capsules: mergedCapsules,
        recentNasScopes: mergedScopes,
        resumeBookmarks: cappedBookmarks,
        pinExifHud: mergedPinExifHud,
      },
    },
    stats: {
      presetsImported,
      bookmarksImported,
      recentScopesImported,
      pinnedToolsImported,
    },
  };
}
