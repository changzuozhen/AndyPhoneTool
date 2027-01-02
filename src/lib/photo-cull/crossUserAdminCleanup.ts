/**
 * 跨用户共享相册「管理员跨库物理删除（FileStation /homes）」纯函数模型。
 * 约束：零 RN / Expo / `@/` 运行时依赖，供 App 与 `node --test` 直接共用。
 */
import type {
  CullAsset,
  NasCleanupGroupItem,
  PendingMutation,
  SynologyGroupFileMember,
} from './types';

export interface HomesFileCandidate {
  name: string;
  path: string;
  size: number;
  mtime?: number;
  isdir?: boolean;
  ownerUser?: string;
}

export type CrossUserFileMatchResult =
  | {
      ok: true;
      match: HomesFileCandidate;
      username: string;
      parentDir: string;
    }
  | {
      ok: false;
      reason: string;
    };

export type StemGroupPathsValidationResult =
  | { ok: true; paths: string[] }
  | { ok: false; reason: string };

const PLACEHOLDER_FILENAME_RE = /^NAS #\d+$/;
const UNHYDRATED_MEMBER_FILENAME_RE = /^(?:NAS #\d+|.*关联副文件 #\d+)$/;

/**
 * 判断是否属于「他人个人空间」照片（在共享相册中由其他成员从其个人空间上传）。
 * 仅对 `syno:personal:` 且 `ownerUserId` 为正整数且不等于当前登录 UID 的资产返回 true。
 */
export function isCrossUserPersonalAsset(
  asset: Pick<CullAsset, 'id' | 'source' | 'ownerUserId' | 'synologyFiles'>,
  currentFotoUserId: number | null | undefined,
): boolean {
  if (asset.source !== 'synology') return false;
  if (!asset.id.startsWith('syno:personal:')) return false;
  if (asset.ownerUserId === 0) return false;
  if (
    typeof currentFotoUserId !== 'number' ||
    !Number.isFinite(currentFotoUserId) ||
    currentFotoUserId <= 0
  ) {
    return false;
  }
  const currentUid = Math.floor(currentFotoUserId);
  if (
    typeof asset.ownerUserId === 'number' &&
    Number.isFinite(asset.ownerUserId) &&
    asset.ownerUserId > 0 &&
    Math.floor(asset.ownerUserId) !== currentUid
  ) {
    return true;
  }
  if (Array.isArray(asset.synologyFiles)) {
    return asset.synologyFiles.some(
      (f) =>
        typeof f.ownerUserId === 'number' &&
        Number.isFinite(f.ownerUserId) &&
        f.ownerUserId > 0 &&
        Math.floor(f.ownerUserId) !== currentUid,
    );
  }
  return false;
}

/**
 * 判断清理组是否属于「他人个人空间」跨库物理删除目标。
 */
export function isCrossUserPersonalCleanupGroup(
  group: Pick<NasCleanupGroupItem, 'space' | 'asset' | 'files' | 'isCrossUserPersonal'>,
  currentFotoUserId: number | null | undefined,
): boolean {
  if (group.space !== 'personal') return false;
  if (group.isCrossUserPersonal === true) return true;
  if (isCrossUserPersonalAsset(group.asset, currentFotoUserId)) return true;
  if (
    typeof currentFotoUserId !== 'number' ||
    !Number.isFinite(currentFotoUserId) ||
    currentFotoUserId <= 0
  ) {
    return false;
  }
  const currentUid = Math.floor(currentFotoUserId);
  return group.files.some(
    (f) =>
      typeof f.ownerUserId === 'number' &&
      Number.isFinite(f.ownerUserId) &&
      f.ownerUserId > 0 &&
      Math.floor(f.ownerUserId) !== currentUid,
  );
}

/**
 * 判断是否为多端同步拉回但尚未在当前设备加载详情的占位资产。
 */
export function isPlaceholderSyncAsset(
  asset: Pick<CullAsset, 'filename' | 'fileSize'>,
): boolean {
  return asset.fileSize <= 0 && PLACEHOLDER_FILENAME_RE.test(asset.filename.trim());
}

/**
 * 将待上云草稿按 Synology Photos API 可写性分流：
 * - 常规本人个人空间 / 共享空间 -> `syncableToFoto`
 * - 他人个人空间淘汰（1★ / trash） -> `crossUserTrash`（不调 Browse.Item.set，留待管理员 FileStation 删除）
 * - 他人个人空间非淘汰标记 -> `crossUserNonTrash`（仅保留本地记录，不向群晖发必败请求）
 */
export function partitionNasPendingForRatingSync(
  pendingItems: readonly PendingMutation[],
  currentFotoUserId: number | null | undefined,
): {
  syncableToFoto: PendingMutation[];
  crossUserTrash: PendingMutation[];
  crossUserNonTrash: PendingMutation[];
} {
  const syncableToFoto: PendingMutation[] = [];
  const crossUserTrash: PendingMutation[] = [];
  const crossUserNonTrash: PendingMutation[] = [];

  for (const m of pendingItems) {
    if (!isCrossUserPersonalAsset(m.asset, currentFotoUserId)) {
      syncableToFoto.push(m);
      continue;
    }
    const effectiveRating =
      typeof m.starRating === 'number' && Number.isFinite(m.starRating)
        ? Math.floor(m.starRating)
        : m.decision === 'trash'
          ? 1
          : m.decision === 'favorite'
            ? 5
            : m.decision === 'skip'
              ? 0
              : 3;
    if (m.decision === 'trash' || effectiveRating === 1) {
      crossUserTrash.push(m);
    } else {
      crossUserNonTrash.push(m);
    }
  }

  return { syncableToFoto, crossUserTrash, crossUserNonTrash };
}

/**
 * 汇总进入阶段二清理弹窗的 NAS 候选资产：
 * 1) 已同步云端 1★ 且不在待改草稿中的资产；
 * 2) 本地/同步草稿中已标淘汰（1★ / trash）且经当前列表水合后确认为他人个人空间的完整资产。
 */
export function extractStageTwoCleanupNasAssets(
  allAssets: readonly CullAsset[],
  pendingMutations: Readonly<Record<string, PendingMutation>> = {},
  currentFotoUserId: number | null | undefined = null,
): CullAsset[] {
  const allAssetsMap = new Map<string, CullAsset>();
  const byId = new Map<string, CullAsset>();

  for (const asset of allAssets) {
    allAssetsMap.set(asset.id, asset);
    if (asset.source !== 'synology') continue;
    if (asset.id in pendingMutations) continue;
    if ((asset.rating ?? 0) === 1) {
      byId.set(asset.id, asset);
    }
  }

  for (const mut of Object.values(pendingMutations)) {
    if (mut.asset.source !== 'synology') continue;
    const isTrashDraft = mut.decision === 'trash' || mut.starRating === 1;
    if (!isTrashDraft) continue;
    const liveAsset = allAssetsMap.get(mut.assetId) ?? mut.asset;
    if (!isCrossUserPersonalAsset(liveAsset, currentFotoUserId)) continue;
    if (isPlaceholderSyncAsset(liveAsset)) continue;
    byId.set(liveAsset.id, { ...liveAsset, rating: 1 });
  }

  return [...byId.values()];
}

export function normalizeHomesCandidatePath(rawPath: string): string {
  const cleaned = rawPath.trim().replace(/\\/g, '/').replace(/\/+/g, '/');
  if (!cleaned || cleaned === '/') return '/';
  const withLead = cleaned.startsWith('/') ? cleaned : `/${cleaned}`;
  return withLead.length > 1 && withLead.endsWith('/') ? withLead.slice(0, -1) : withLead;
}

/**
 * 校验 `/homes/<user>` 下的用户目录名，严格排除 `#recycle`、`@eaDir`、`#snapshot`、`.SYNOPPSDB` 等系统目录及当前登录用户自身。
 */
export function isValidHomesUserDirName(
  name: string,
  excludedCurrentAccount?: string | null,
): boolean {
  const trimmed = name.trim();
  if (!trimmed || trimmed === '.' || trimmed === '..') return false;
  if (trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('\0')) return false;
  const first = trimmed[0];
  if (first === '.' || first === '#' || first === '@') return false;
  if (
    excludedCurrentAccount &&
    excludedCurrentAccount.trim() &&
    trimmed.toLowerCase() === excludedCurrentAccount.trim().toLowerCase()
  ) {
    return false;
  }
  return true;
}

export function extractHomesUsernameFromPath(filePath: string): string | null {
  const norm = normalizeHomesCandidatePath(filePath);
  const match = /^\/homes\/([^/]+)\/Photos\/.+/i.exec(norm);
  if (!match) return null;
  const username = match[1];
  return isValidHomesUserDirName(username) ? username : null;
}

/**
 * 门禁 1：校验目标文件路径严格处于 `/homes/<user>/Photos/...` 下，且全路径不含 `.` / `..` / `#` / `@` / `.SYNOPPSDB` 系统段。
 */
export function isSafeHomesPhotosFilePath(filePath: string): boolean {
  const norm = normalizeHomesCandidatePath(filePath);
  if (!/^\/homes\/[^/]+\/Photos\/.+/i.test(norm)) return false;
  const segments = norm.slice(1).split('/');
  if (segments.length < 4) return false;
  if (segments[0].toLowerCase() !== 'homes') return false;
  if (!isValidHomesUserDirName(segments[1])) return false;
  if (segments[2].toLowerCase() !== 'photos') return false;

  for (let i = 3; i < segments.length; i += 1) {
    const seg = segments[i];
    if (!seg || seg === '.' || seg === '..') return false;
    if (seg.startsWith('#') || seg.startsWith('@')) return false;
    if (seg.toUpperCase() === '.SYNOPPSDB') return false;
  }
  return true;
}

/**
 * 门禁 2 & 3：校验文件名与字节大小 100% 精确相等；仅当唯一命中 1 条安全路径时放行，`>1` 副本严格 fail closed。
 */
export function matchCrossUserPhysicalFile(
  target: Pick<SynologyGroupFileMember, 'filename' | 'filesize'>,
  candidates: readonly HomesFileCandidate[],
  options?: { boundUsername?: string | null },
): CrossUserFileMatchResult {
  const cleanName = (target.filename ?? '').trim();
  if (
    !cleanName ||
    UNHYDRATED_MEMBER_FILENAME_RE.test(cleanName) ||
    typeof target.filesize !== 'number' ||
    !Number.isFinite(target.filesize) ||
    target.filesize <= 0
  ) {
    return {
      ok: false,
      reason: '缺少精确原文件名或字节大小，已拒绝跨库物理删除',
    };
  }

  const boundLower = options?.boundUsername?.trim().toLowerCase() || null;
  const uniqueByPath = new Map<string, HomesFileCandidate>();

  for (const cand of candidates) {
    if (cand.isdir) continue;
    const normPath = normalizeHomesCandidatePath(cand.path);
    if (!isSafeHomesPhotosFilePath(normPath)) continue;
    if (cand.name !== cleanName) continue;
    if (!normPath.endsWith(`/${cleanName}`)) continue;
    if (cand.size !== target.filesize) continue;

    const username = extractHomesUsernameFromPath(normPath);
    if (!username) continue;
    if (boundLower && username.toLowerCase() !== boundLower) continue;

    if (!uniqueByPath.has(normPath)) {
      uniqueByPath.set(normPath, { ...cand, path: normPath });
    }
  }

  const matches = [...uniqueByPath.values()];
  if (matches.length === 0) {
    return {
      ok: false,
      reason: '在 /homes/*/Photos 下未找到同名同字节原文件',
    };
  }
  if (matches.length > 1) {
    return {
      ok: false,
      reason: '存在多个同名同字节文件副本，为防误删已跳过跨库自动删除',
    };
  }

  const winner = matches[0];
  const username = extractHomesUsernameFromPath(winner.path)!;
  const lastSlash = winner.path.lastIndexOf('/');
  const parentDir = lastSlash > 0 ? winner.path.slice(0, lastSlash) : '/';

  return {
    ok: true,
    match: winner,
    username,
    parentDir,
  };
}

/**
 * 门禁 4：校验同词干多文件组（如 RAW+JPG）全部文件均归属同一成员的同一父目录。
 */
export function validateResolvedStemGroupPaths(
  resolved: readonly { path: string; username: string; parentDir: string }[],
): StemGroupPathsValidationResult {
  if (resolved.length === 0) {
    return { ok: false, reason: '未解析到可删除的原文件路径' };
  }
  const baseUser = resolved[0].username.trim().toLowerCase();
  const baseParent = normalizeHomesCandidatePath(resolved[0].parentDir);
  const uniquePaths: string[] = [];
  const seen = new Set<string>();

  for (const item of resolved) {
    const normPath = normalizeHomesCandidatePath(item.path);
    if (!isSafeHomesPhotosFilePath(normPath)) {
      return { ok: false, reason: '目标文件路径未通过 /homes/*/Photos 安全校验' };
    }
    const itemUser = item.username.trim().toLowerCase();
    const itemParent = normalizeHomesCandidatePath(item.parentDir);
    if (itemUser !== baseUser || itemParent !== baseParent) {
      return {
        ok: false,
        reason: '同词干主副文件不在同一成员目录，为防误删已跳过该组',
      };
    }
    if (!seen.has(normPath)) {
      seen.add(normPath);
      uniquePaths.push(normPath);
    }
  }

  return { ok: true, paths: uniquePaths };
}
