/**
 * NAS 重复照片扫描、目录差异分析、清理偏好规划与待人工差异对比纯函数引擎
 * （零 React / RN / Expo 运行时依赖，零无扩展名相对运行时导入）。
 *
 * 安全红线：
 * 1) 仅将 `exact`（同空间+同拍摄秒+同分辨率+同精确字节+同归一化 stem）与 `renamed_exact` 纳入目录偏好自动匹配；
 * 2) 若 `clean` 侧星级高于 `keep` 侧（如要清理的是 5★、要保留的是 0★），强制转入 `needsManual` 防丢星标；
 * 3) 同秒同名但大小/分辨率不同的 `diff_size_same_ext`（如修图/重导出副本）永远进入 `needsManual`，展示差异供人工决定；
 * 4) RAW+JPG（不同扩展名且不同大小）绝不归入重复清理池；
 * 5) 单组至少保留 1 份副本（人工覆盖时强制护栏，不允许一组全部标清理）。
 */
import type { CullAsset, NasThumbReadyState, SynologyPhotosSpace } from './types';

export type DupGroupCategory = 'exact' | 'renamed_exact' | 'diff_size_same_ext';

export interface DupScanMember {
  id: number;
  space: SynologyPhotosSpace;
  filename: string;
  stem: string;
  baseStem: string;
  ext: string;
  kind: 'raw' | 'photo' | 'video' | 'sidecar' | 'other';
  hadCopySuffix: boolean;
  folderId: string;
  folderPath: string;
  filesize: number;
  width: number;
  height: number;
  time: number; // unix seconds
  mtimeSec: number | null;
  rating: number;
  ownerUserId?: number;
  passphrase?: string;
  cacheKey?: string;
  durationSec?: number;
  thumbUri: string;
  previewUri: string;
  thumbFallbackUris?: string[];
  previewFallbackUris?: string[];
  thumbReadyState?: NasThumbReadyState;
}

export interface DupGroup {
  groupKey: string;
  category: DupGroupCategory;
  label: string;
  members: DupScanMember[];
  wastedBytes: number;
  hasRatingConflict: boolean;
  maxRating: number;
  minRating: number;
  diffSummaryTags: string[];
  folderIds: string[];
  pairKey: string | null; // 当恰好涉及 2 个不同目录时为 `sortedA<->sortedB`
}

export type FolderRoleId = 'camera' | 'mobile_iphone' | 'mobile_ipad' | 'mobile_other' | 'regular';

export interface FolderMetaSummary {
  folderId: string;
  folderPath: string;
  role: FolderRoleId;
  roleLabel: string;
  totalItemsInScan: number;
  medianMtimeSec: number | null;
  isStarOnlyGuard: boolean;
}

export interface FolderPairSuggestion {
  pairKey: string;
  folderA: FolderMetaSummary;
  folderB: FolderMetaSummary;
  exactGroupCount: number;
  exactExtraCount: number;
  exactWastedBytes: number;
  diffGroupCount: number;
  ratingConflictCount: number;
  mtimeDeltaDays: number | null; // B - A（正数表示 B 更晚写入）
  suggestedCleanFolderId: string | null;
  suggestedKeepFolderId: string | null;
  suggestionReason: string;
  sampleGroups: DupGroup[];
}

export interface PairCleanupChoice {
  keepFolderId: string;
  cleanFolderId: string;
}

export interface GroupManualOverride {
  mode: 'custom' | 'skip';
  keepMemberIds: number[];
  trashMemberIds: number[];
}

export interface DuplicateCleanupPreferences {
  pairChoiceByKey: Record<string, PairCleanupChoice | 'skip'>;
  protectedFolderIds: string[];
  manualOverrides: Record<string, GroupManualOverride>;
}

export interface PlannedAutoMatchItem {
  group: DupGroup;
  keepMembers: DupScanMember[];
  trashMembers: DupScanMember[];
  reason: string;
}

export interface PlannedManualItem {
  group: DupGroup;
  reason: string;
  reasonTone: 'warm' | 'danger' | 'accent';
  suggestedKeepIds: number[];
  suggestedTrashIds: number[];
  override: GroupManualOverride | null;
  effectiveKeepIds: number[];
  effectiveTrashIds: number[];
}

export interface DuplicateCleanupPlan {
  autoMatched: PlannedAutoMatchItem[];
  needsManual: PlannedManualItem[];
  protectedSkipped: Array<{ group: DupGroup; reason: string }>;
  skippedByUser: DupGroup[];
}

export interface MarkOneStarTarget {
  space: SynologyPhotosSpace;
  itemId: number;
  groupKey: string;
  filename: string;
  folderId: string;
  folderPath: string;
  filesize: number;
  prevRating: number;
  isFromAutoPref: boolean;
  member: DupScanMember;
}

export interface DuplicatePlanTotals {
  autoGroupCount: number;
  autoTrashCount: number;
  autoTrashBytes: number;
  manualSelectedGroupCount: number;
  manualSelectedTrashCount: number;
  manualSelectedTrashBytes: number;
  unresolvedManualCount: number;
  protectedSkippedCount: number;
  alreadyOneStarCount: number;
  totalTrashCount: number;
  totalTrashBytes: number;
  toMarkOneStar: MarkOneStarTarget[];
}

const RAW_EXTS = new Set(['.arw', '.cr2', '.cr3', '.dng', '.raf', '.nef']);
const PHOTO_EXTS = new Set(['.jpg', '.jpeg', '.hif', '.heic', '.heif', '.png', '.tif', '.tiff']);
const VIDEO_EXTS = new Set(['.mp4', '.mov', '.mts', '.m4v']);
const SIDECAR_EXTS = new Set(['.xml', '.aae', '.xmp']);

/**
 * 归一化 Synology `Browse.Folder.list` 返回的子目录路径：
 * 部分 DSM 7.2 / Photos 1.9 部署返回的 `child.name` 已自带绝对路径（如 `/MobileBackup/iPhone/2024/02`），
 * 直接拼接会出现 `//MobileBackup//MobileBackup/...` 双前缀。
 */
export function normalizeFolderJoinPath(parentPath: string, childName: string): string {
  const cleanChild = childName.trim().replace(/\\/g, '/');
  if (!cleanChild) {
    return parentPath.trim().replace(/\/+/g, '/') || '/';
  }
  if (cleanChild.startsWith('/')) {
    const collapsed = cleanChild.replace(/\/+/g, '/');
    return collapsed.length > 1 ? collapsed.replace(/\/$/, '') : '/';
  }
  const cleanParent = parentPath.trim().replace(/\/+/g, '/').replace(/\/$/, '');
  const joined = cleanParent ? `${cleanParent}/${cleanChild}` : `/${cleanChild}`;
  return joined.replace(/\/+/g, '/');
}

export function parseDupFilenameParts(filename: string): {
  stem: string;
  baseStem: string;
  ext: string;
  kind: DupScanMember['kind'];
  hadCopySuffix: boolean;
} {
  const trimmed = filename.trim();
  const dotIdx = trimmed.lastIndexOf('.');
  const rawStem = dotIdx > 0 ? trimmed.slice(0, dotIdx) : trimmed;
  const ext = dotIdx > 0 ? trimmed.slice(dotIdx).toLowerCase() : '';
  let stem = rawStem.normalize('NFC');
  let kind: DupScanMember['kind'] = 'other';

  if (RAW_EXTS.has(ext)) kind = 'raw';
  else if (PHOTO_EXTS.has(ext)) kind = 'photo';
  else if (VIDEO_EXTS.has(ext)) kind = 'video';
  else if (SIDECAR_EXTS.has(ext)) {
    kind = 'sidecar';
    if (ext === '.xml' && /M01$/i.test(stem) && stem.length > 3) {
      stem = stem.slice(0, -3);
    }
  }

  const lower = stem.toLowerCase();
  const copyPatterns: RegExp[] = [
    /\s*\((\d{1,2})\)$/,
    /\s+(?:copy|副本)(?:\s*\d{1,2})?$/i,
    /[_-](?:copy|副本)(?:\d{1,2})?$/i,
    /([_-])(\d)$/,
  ];
  let baseStem = lower;
  let hadCopySuffix = false;
  for (const re of copyPatterns) {
    const match = re.exec(lower);
    if (!match) continue;
    const candidate = lower.slice(0, match.index).trim();
    if (candidate.length >= 3) {
      if (re === copyPatterns[3] && !/\d{3,}$/.test(candidate)) continue;
      baseStem = candidate;
      hadCopySuffix = true;
      break;
    }
  }
  return { stem: lower, baseStem, ext, kind, hadCopySuffix };
}

export function parseCacheKeyMtimeSec(cacheKey?: string): number | null {
  if (!cacheKey) return null;
  const m = /_(\d{9,11})$/.exec(cacheKey.trim());
  if (!m) return null;
  const sec = Number(m[1]);
  return Number.isFinite(sec) && sec > 0 ? sec : null;
}

export function classifyFolderRole(folderPath: string): { role: FolderRoleId; label: string } {
  const lower = folderPath.toLowerCase();
  if (lower.includes('/mobilebackup/ipad') || lower.includes('ipad')) {
    return { role: 'mobile_ipad', label: 'iPad 备份' };
  }
  if (lower.includes('/mobilebackup/iphone') || lower.includes('iphone')) {
    return { role: 'mobile_iphone', label: 'iPhone 备份' };
  }
  if (lower.includes('/mobilebackup')) {
    return { role: 'mobile_other', label: '手机备份' };
  }
  if (
    lower.includes('/相机') ||
    lower.includes('/camera') ||
    lower.includes('/dcim') ||
    lower.includes('/sony')
  ) {
    return { role: 'camera', label: '相机目录' };
  }
  return { role: 'regular', label: '常规目录' };
}

export function formatCompactBytesDiff(bytesDiff: number): string {
  const abs = Math.abs(bytesDiff);
  if (abs >= 1024 * 1024 * 1024) return `${(abs / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (abs >= 1024 * 1024) return `${(abs / (1024 * 1024)).toFixed(2)} MB`;
  if (abs >= 1024) return `${Math.round(abs / 1024)} KB`;
  return `${abs} B`;
}

export function formatDayDiffLabel(deltaSeconds: number): string {
  const days = Math.abs(deltaSeconds) / 86_400;
  if (days >= 1) return `相差 ${Math.round(days)} 天`;
  const hours = Math.abs(deltaSeconds) / 3_600;
  if (hours >= 1) return `相差 ${Math.round(hours)} 小时`;
  const mins = Math.abs(deltaSeconds) / 60;
  if (mins >= 1) return `相差 ${Math.round(mins)} 分钟`;
  return '写入时间相近';
}

function computeMedian(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

/**
 * 语义星级优先级（区分「未标注 0★」与「明确淘汰 1★」）：
 * - 1★（淘汰 / 待清理） -> -1
 * - 0★（未标注过星级） -> 0
 * - 2★..5★（保留 / 好评） -> 原星级（2..5）
 */
export function getEffectiveRatingRank(rating: number): number {
  const normalized = Number.isFinite(rating) ? Math.max(0, Math.floor(rating)) : 0;
  if (normalized === 1) return -1;
  return normalized;
}

export function hasMeaningfulRatingConflict(ratings: readonly number[]): boolean {
  const unique = new Set(
    ratings.map((r) => (Number.isFinite(r) ? Math.max(0, Math.floor(r)) : 0)),
  );
  if (unique.size <= 1) return false;
  // 0★（未标注）与 1★（待清理淘汰）属于标注前后的正常状态，不视为星级冲突
  if (unique.size === 2 && unique.has(0) && unique.has(1)) return false;
  return true;
}

function buildGroupDiffTags(category: DupGroupCategory, members: readonly DupScanMember[]): string[] {
  const tags: string[] = [];
  const folderSet = new Set(members.map((m) => m.folderId));
  if (folderSet.size > 1) tags.push('不同目录');
  else tags.push('同目录');

  const rawExts = new Set(
    members.map((m) => {
      const idx = m.filename.lastIndexOf('.');
      return idx > 0 ? m.filename.slice(idx) : '';
    }),
  );
  const lowerExts = new Set(members.map((m) => m.ext));
  if (rawExts.size > 1 && lowerExts.size === 1) {
    tags.push('扩展名大小写不同');
  }
  if (members.some((m) => m.hadCopySuffix)) {
    tags.push('含副本后缀');
  }
  if (category === 'renamed_exact') {
    tags.push('文件名不同但字节相同');
  }

  const sizes = members.map((m) => m.filesize).filter((s) => s > 0);
  if (sizes.length >= 2) {
    const minSz = Math.min(...sizes);
    const maxSz = Math.max(...sizes);
    if (maxSz !== minSz) {
      tags.push(`大小差 ${formatCompactBytesDiff(maxSz - minSz)}`);
    }
  }

  const resSet = new Set(members.map((m) => `${m.width}x${m.height}`));
  if (resSet.size > 1) tags.push('分辨率不同');

  const durations = members
    .map((m) => m.durationSec)
    .filter((d): d is number => typeof d === 'number' && Number.isFinite(d) && d > 0);
  if (durations.length >= 2) {
    const durDelta = Math.max(...durations) - Math.min(...durations);
    if (durDelta >= 1) {
      tags.push(`时长差 ${durDelta >= 60 ? `${Math.round(durDelta / 60)}m${Math.round(durDelta % 60)}s` : `${Math.round(durDelta)}s`}`);
    }
  }

  const mtimes = members.map((m) => m.mtimeSec).filter((t): t is number => typeof t === 'number' && t > 0);
  if (mtimes.length >= 2) {
    const delta = Math.max(...mtimes) - Math.min(...mtimes);
    if (delta >= 3_600) {
      tags.push(`写入${formatDayDiffLabel(delta)}`);
    }
  }

  const ratings = [...new Set(members.map((m) => m.rating))].sort((a, b) => b - a);
  if (ratings.length > 1) {
    if (!hasMeaningfulRatingConflict(ratings)) {
      tags.push('含已标 1★ 副本');
    } else {
      tags.push(`星级不一致 (${ratings.map((r) => `${r}★`).join(' vs ')})`);
    }
  }

  return tags;
}

export interface DuplicateScanAnalysis {
  groups: DupGroup[];
  folderMetaById: Record<string, FolderMetaSummary>;
  folderPairSuggestions: FolderPairSuggestion[];
  totalExactGroups: number;
  totalExactExtraItems: number;
  totalExactWastedBytes: number;
  totalDiffSizeGroups: number;
  totalRenamedExactGroups: number;
  totalRatingConflictGroups: number;
}

export function buildDuplicateScanAnalysis(
  members: readonly DupScanMember[],
  options?: {
    starOnlyGuardFolderPaths?: readonly string[];
  },
): DuplicateScanAnalysis {
  const guardPaths = (options?.starOnlyGuardFolderPaths ?? [])
    .map((p) => p.trim().toLowerCase().replace(/\/$/, ''))
    .filter((p) => p.length > 1);

  const isGuardedPath = (folderPath: string): boolean => {
    const norm = folderPath.trim().toLowerCase().replace(/\/$/, '');
    return guardPaths.some((gp) => norm === gp || norm.startsWith(`${gp}/`));
  };

  // 统计每个目录的总数与中位写入时间
  const folderCountMap = new Map<string, { path: string; count: number; mtimes: number[] }>();
  const byExactSig = new Map<string, DupScanMember[]>();
  const byTimeSizeRes = new Map<string, DupScanMember[]>();
  const byTimeBaseStemExt = new Map<string, DupScanMember[]>();

  const pushMap = (map: Map<string, DupScanMember[]>, key: string, m: DupScanMember) => {
    let arr = map.get(key);
    if (!arr) {
      arr = [];
      map.set(key, arr);
    }
    arr.push(m);
  };

  for (const m of members) {
    const fc = folderCountMap.get(m.folderId) ?? { path: m.folderPath, count: 0, mtimes: [] };
    fc.count += 1;
    if (m.mtimeSec && m.mtimeSec > 0) fc.mtimes.push(m.mtimeSec);
    if (!fc.path && m.folderPath) fc.path = m.folderPath;
    folderCountMap.set(m.folderId, fc);

    if (m.kind === 'sidecar') continue;
    const tSec = Math.floor(m.time || 0);
    if (tSec <= 0) continue;

    if (m.filesize > 0 && m.width > 0 && m.height > 0) {
      if (m.baseStem) {
        pushMap(byExactSig, `${m.space}|${m.baseStem}|t${tSec}|sz${m.filesize}|${m.width}x${m.height}`, m);
      }
      pushMap(byTimeSizeRes, `${m.space}|t${tSec}|sz${m.filesize}|${m.width}x${m.height}`, m);
    }
    if (m.baseStem && m.ext) {
      pushMap(byTimeBaseStemExt, `${m.space}|${m.baseStem}|${m.ext}|t${tSec}`, m);
    }
  }

  const folderMetaById: Record<string, FolderMetaSummary> = {};
  for (const [folderId, info] of folderCountMap.entries()) {
    const roleInfo = classifyFolderRole(info.path);
    folderMetaById[folderId] = {
      folderId,
      folderPath: info.path,
      role: roleInfo.role,
      roleLabel: roleInfo.label,
      totalItemsInScan: info.count,
      medianMtimeSec: computeMedian(info.mtimes),
      isStarOnlyGuard: isGuardedPath(info.path),
    };
  }

  // 防重复归簇：已进入 exact 的 item ID 组合不重复落入 renamed_exact 或 diff_size_same_ext
  const consumedIds = new Set<number>();
  const groups: DupGroup[] = [];

  const finalizeGroup = (
    groupKey: string,
    category: DupGroupCategory,
    rawMembers: DupScanMember[],
  ): DupGroup => {
    const dedupedById = new Map<number, DupScanMember>();
    for (const m of rawMembers) dedupedById.set(m.id, m);
    const list = [...dedupedById.values()].sort(
      (a, b) => (a.mtimeSec ?? a.time) - (b.mtimeSec ?? b.time) || a.id - b.id,
    );
    const folderIds = [...new Set(list.map((m) => m.folderId))].sort();
    const ratings = list.map((m) => m.rating);
    const maxRating = Math.max(...ratings);
    const minRating = Math.min(...ratings);
    const sizesSorted = [...list.map((m) => m.filesize)].sort((a, b) => b - a);
    // 估算可释放字节：保留最大的一份，其余为可释放估算
    const wastedBytes = sizesSorted.slice(1).reduce((acc, s) => acc + Math.max(0, s), 0);

    return {
      groupKey,
      category,
      label: list[0]?.filename ?? groupKey,
      members: list,
      wastedBytes,
      hasRatingConflict: hasMeaningfulRatingConflict(ratings),
      maxRating,
      minRating,
      diffSummaryTags: buildGroupDiffTags(category, list),
      folderIds,
      pairKey: folderIds.length === 2 ? `${folderIds[0]}<->${folderIds[1]}` : null,
    };
  };

  for (const [sig, rawGroup] of byExactSig.entries()) {
    const uniqueIds = new Set(rawGroup.map((m) => m.id));
    if (uniqueIds.size < 2) continue;
    const g = finalizeGroup(`exact:${sig}`, 'exact', rawGroup);
    groups.push(g);
    for (const m of g.members) consumedIds.add(m.id);
  }

  for (const [sig, rawGroup] of byTimeSizeRes.entries()) {
    const remaining = rawGroup.filter((m) => !consumedIds.has(m.id));
    const uniqueIds = new Set(remaining.map((m) => m.id));
    if (uniqueIds.size < 2) continue;
    const baseStems = new Set(remaining.map((m) => m.baseStem));
    if (baseStems.size <= 1) continue;
    const g = finalizeGroup(`renamed:${sig}`, 'renamed_exact', remaining);
    groups.push(g);
    for (const m of g.members) consumedIds.add(m.id);
  }

  for (const [sig, rawGroup] of byTimeBaseStemExt.entries()) {
    const remaining = rawGroup.filter((m) => !consumedIds.has(m.id));
    const uniqueIds = new Set(remaining.map((m) => m.id));
    if (uniqueIds.size < 2) continue;
    const sizeResSet = new Set(remaining.map((m) => `${m.filesize}|${m.width}x${m.height}`));
    if (sizeResSet.size <= 1) continue;
    const g = finalizeGroup(`diff:${sig}`, 'diff_size_same_ext', remaining);
    groups.push(g);
    for (const m of g.members) consumedIds.add(m.id);
  }

  // 构建按目录 pair 聚合的去重建议
  const pairBuckets = new Map<
    string,
    {
      folderAId: string;
      folderBId: string;
      exactGroupCount: number;
      exactExtraCount: number;
      exactWastedBytes: number;
      diffGroupCount: number;
      ratingConflictCount: number;
      sampleGroups: DupGroup[];
    }
  >();

  let totalExactGroups = 0;
  let totalExactExtraItems = 0;
  let totalExactWastedBytes = 0;
  let totalDiffSizeGroups = 0;
  let totalRenamedExactGroups = 0;
  let totalRatingConflictGroups = 0;

  for (const g of groups) {
    if (g.hasRatingConflict) totalRatingConflictGroups += 1;
    if (g.category === 'exact') {
      totalExactGroups += 1;
      totalExactExtraItems += Math.max(0, g.members.length - 1);
      totalExactWastedBytes += g.wastedBytes;
    } else if (g.category === 'renamed_exact') {
      totalRenamedExactGroups += 1;
      totalExactExtraItems += Math.max(0, g.members.length - 1);
      totalExactWastedBytes += g.wastedBytes;
    } else {
      totalDiffSizeGroups += 1;
    }

    if (!g.pairKey) continue;
    const [aId, bId] = g.pairKey.split('<->');
    let bucket = pairBuckets.get(g.pairKey);
    if (!bucket) {
      bucket = {
        folderAId: aId,
        folderBId: bId,
        exactGroupCount: 0,
        exactExtraCount: 0,
        exactWastedBytes: 0,
        diffGroupCount: 0,
        ratingConflictCount: 0,
        sampleGroups: [],
      };
      pairBuckets.set(g.pairKey, bucket);
    }
    if (g.hasRatingConflict) bucket.ratingConflictCount += 1;
    if (g.category === 'exact' || g.category === 'renamed_exact') {
      bucket.exactGroupCount += 1;
      bucket.exactExtraCount += Math.max(0, g.members.length - 1);
      bucket.exactWastedBytes += g.wastedBytes;
    } else {
      bucket.diffGroupCount += 1;
    }
    if (bucket.sampleGroups.length < 4) {
      bucket.sampleGroups.push(g);
    }
  }

  const folderPairSuggestions: FolderPairSuggestion[] = [...pairBuckets.entries()]
    .map(([pairKey, b]) => {
      const folderA = folderMetaById[b.folderAId] ?? {
        folderId: b.folderAId,
        folderPath: `(folder#${b.folderAId})`,
        role: 'regular' as FolderRoleId,
        roleLabel: '常规目录',
        totalItemsInScan: 0,
        medianMtimeSec: null,
        isStarOnlyGuard: false,
      };
      const folderB = folderMetaById[b.folderBId] ?? {
        folderId: b.folderBId,
        folderPath: `(folder#${b.folderBId})`,
        role: 'regular' as FolderRoleId,
        roleLabel: '常规目录',
        totalItemsInScan: 0,
        medianMtimeSec: null,
        isStarOnlyGuard: false,
      };
      const mtimeDeltaDays =
        folderA.medianMtimeSec !== null && folderB.medianMtimeSec !== null
          ? Math.round(((folderB.medianMtimeSec - folderA.medianMtimeSec) / 86_400) * 10) / 10
          : null;

      const heuristic = suggestFolderPairDirection(folderA, folderB, mtimeDeltaDays);

      return {
        pairKey,
        folderA,
        folderB,
        exactGroupCount: b.exactGroupCount,
        exactExtraCount: b.exactExtraCount,
        exactWastedBytes: b.exactWastedBytes,
        diffGroupCount: b.diffGroupCount,
        ratingConflictCount: b.ratingConflictCount,
        mtimeDeltaDays,
        suggestedCleanFolderId: heuristic.cleanFolderId,
        suggestedKeepFolderId: heuristic.keepFolderId,
        suggestionReason: heuristic.reason,
        sampleGroups: b.sampleGroups,
      };
    })
    .sort(
      (a, b) =>
        b.exactWastedBytes - a.exactWastedBytes ||
        b.exactGroupCount - a.exactGroupCount ||
        b.diffGroupCount - a.diffGroupCount,
    );

  return {
    groups,
    folderMetaById,
    folderPairSuggestions,
    totalExactGroups,
    totalExactExtraItems,
    totalExactWastedBytes,
    totalDiffSizeGroups,
    totalRenamedExactGroups,
    totalRatingConflictGroups,
  };
}

function suggestFolderPairDirection(
  a: FolderMetaSummary,
  b: FolderMetaSummary,
  mtimeDeltaDays: number | null,
): { keepFolderId: string | null; cleanFolderId: string | null; reason: string } {
  if (a.isStarOnlyGuard && !b.isStarOnlyGuard) {
    return {
      keepFolderId: a.folderId,
      cleanFolderId: b.folderId,
      reason: `左侧目录命中相机预设保护，建议保留 ${a.roleLabel}、清理另一侧`,
    };
  }
  if (b.isStarOnlyGuard && !a.isStarOnlyGuard) {
    return {
      keepFolderId: b.folderId,
      cleanFolderId: a.folderId,
      reason: `右侧目录命中相机预设保护，建议保留 ${b.roleLabel}、清理另一侧`,
    };
  }
  if (a.isStarOnlyGuard && b.isStarOnlyGuard) {
    return {
      keepFolderId: null,
      cleanFolderId: null,
      reason: '两侧目录均命中保护规则，请人工决定',
    };
  }

  // 规则 1：相机主目录 vs 手机备份目录 -> 建议保留相机目录、清理备份目录
  const aIsMobile = a.role === 'mobile_ipad' || a.role === 'mobile_iphone' || a.role === 'mobile_other';
  const bIsMobile = b.role === 'mobile_ipad' || b.role === 'mobile_iphone' || b.role === 'mobile_other';
  if (a.role === 'camera' && bIsMobile) {
    return {
      keepFolderId: a.folderId,
      cleanFolderId: b.folderId,
      reason: `建议保留相机主目录，清理 ${b.roleLabel} 中的重复副本`,
    };
  }
  if (b.role === 'camera' && aIsMobile) {
    return {
      keepFolderId: b.folderId,
      cleanFolderId: a.folderId,
      reason: `建议保留相机主目录，清理 ${a.roleLabel} 中的重复副本`,
    };
  }

  // 规则 2：iPhone 备份 vs iPad 备份 -> 建议清理 iPad 备份、保留 iPhone 备份
  if (a.role === 'mobile_iphone' && b.role === 'mobile_ipad') {
    return {
      keepFolderId: a.folderId,
      cleanFolderId: b.folderId,
      reason: '检测到手机与 iPad 双端重复备份，建议保留 iPhone 备份、清理 iPad 备份',
    };
  }
  if (b.role === 'mobile_iphone' && a.role === 'mobile_ipad') {
    return {
      keepFolderId: b.folderId,
      cleanFolderId: a.folderId,
      reason: '检测到手机与 iPad 双端重复备份，建议保留 iPhone 备份、清理 iPad 备份',
    };
  }

  // 规则 3：同类型目录，按中位写入时间建议保留较早导入、清理较晚导入副本
  if (mtimeDeltaDays !== null && Math.abs(mtimeDeltaDays) >= 1) {
    if (mtimeDeltaDays > 0) {
      return {
        keepFolderId: a.folderId,
        cleanFolderId: b.folderId,
        reason: `建议保留较早导入目录，清理晚约 ${Math.round(mtimeDeltaDays)} 天写入的副本`,
      };
    }
    return {
      keepFolderId: b.folderId,
      cleanFolderId: a.folderId,
      reason: `建议保留较早导入目录，清理晚约 ${Math.round(Math.abs(mtimeDeltaDays))} 天写入的副本`,
    };
  }

  return {
    keepFolderId: a.folderId,
    cleanFolderId: b.folderId,
    reason: '两目录完全重复，建议任选一侧保留（默认保留较早目录）',
  };
}

export function buildEmptyDuplicatePreferences(): DuplicateCleanupPreferences {
  return {
    pairChoiceByKey: {},
    protectedFolderIds: [],
    manualOverrides: {},
  };
}

export function applyAllPairSuggestions(
  prefs: DuplicateCleanupPreferences,
  suggestions: readonly FolderPairSuggestion[],
): DuplicateCleanupPreferences {
  const protectedSet = new Set(prefs.protectedFolderIds);
  const nextChoices = { ...prefs.pairChoiceByKey };
  for (const s of suggestions) {
    if (s.exactGroupCount <= 0) continue;
    if (!s.suggestedCleanFolderId || !s.suggestedKeepFolderId) continue;
    if (protectedSet.has(s.suggestedCleanFolderId)) continue;
    nextChoices[s.pairKey] = {
      keepFolderId: s.suggestedKeepFolderId,
      cleanFolderId: s.suggestedCleanFolderId,
    };
  }
  return {
    ...prefs,
    pairChoiceByKey: nextChoices,
  };
}

export function applyPreferredRoleCleanup(
  prefs: DuplicateCleanupPreferences,
  suggestions: readonly FolderPairSuggestion[],
  roleToClean: FolderRoleId,
): DuplicateCleanupPreferences {
  const protectedSet = new Set(prefs.protectedFolderIds);
  const nextChoices = { ...prefs.pairChoiceByKey };
  for (const s of suggestions) {
    if (s.exactGroupCount <= 0) continue;
    if (s.folderA.role === roleToClean && s.folderB.role !== roleToClean && !protectedSet.has(s.folderA.folderId)) {
      nextChoices[s.pairKey] = {
        keepFolderId: s.folderB.folderId,
        cleanFolderId: s.folderA.folderId,
      };
    } else if (s.folderB.role === roleToClean && s.folderA.role !== roleToClean && !protectedSet.has(s.folderB.folderId)) {
      nextChoices[s.pairKey] = {
        keepFolderId: s.folderA.folderId,
        cleanFolderId: s.folderB.folderId,
      };
    }
  }
  return {
    ...prefs,
    pairChoiceByKey: nextChoices,
  };
}

export function applyKeepRoleProtection(
  prefs: DuplicateCleanupPreferences,
  suggestions: readonly FolderPairSuggestion[],
  roleToKeep: FolderRoleId,
): DuplicateCleanupPreferences {
  const protectedSet = new Set(prefs.protectedFolderIds);
  const nextChoices = { ...prefs.pairChoiceByKey };
  for (const s of suggestions) {
    if (s.folderA.role === roleToKeep) protectedSet.add(s.folderA.folderId);
    if (s.folderB.role === roleToKeep) protectedSet.add(s.folderB.folderId);
    if (s.exactGroupCount <= 0) continue;
    if (s.folderA.role === roleToKeep && s.folderB.role !== roleToKeep && !protectedSet.has(s.folderB.folderId)) {
      nextChoices[s.pairKey] = {
        keepFolderId: s.folderA.folderId,
        cleanFolderId: s.folderB.folderId,
      };
    } else if (s.folderB.role === roleToKeep && s.folderA.role !== roleToKeep && !protectedSet.has(s.folderA.folderId)) {
      nextChoices[s.pairKey] = {
        keepFolderId: s.folderB.folderId,
        cleanFolderId: s.folderA.folderId,
      };
    }
  }
  return {
    ...prefs,
    pairChoiceByKey: nextChoices,
    protectedFolderIds: [...protectedSet],
  };
}

/**
 * 人工单组切换成员的「保留 / 标 1★ 清理」状态，强制守卫每组至少保留 1 份副本。
 */
export function toggleGroupMemberCleanup(
  group: DupGroup,
  currentOverride: GroupManualOverride | null | undefined,
  memberId: number,
  defaultKeepIds: readonly number[],
): GroupManualOverride {
  const allIds = group.members.map((m) => m.id);
  const allSet = new Set(allIds);
  if (!allSet.has(memberId)) {
    return (
      currentOverride ?? {
        mode: 'custom',
        keepMemberIds: [...defaultKeepIds],
        trashMemberIds: allIds.filter((id) => !defaultKeepIds.includes(id)),
      }
    );
  }

  const baseKeep = new Set<number>(
    currentOverride && currentOverride.mode === 'custom'
      ? currentOverride.keepMemberIds.filter((id) => allSet.has(id))
      : defaultKeepIds.filter((id) => allSet.has(id)),
  );
  if (baseKeep.size === 0 && allIds.length > 0) {
    baseKeep.add(allIds[0]);
  }

  if (baseKeep.has(memberId)) {
    // 防误删护栏：禁止把一组里最后一份保留项也切为清理
    if (baseKeep.size <= 1) {
      return {
        mode: 'custom',
        keepMemberIds: [...baseKeep],
        trashMemberIds: allIds.filter((id) => !baseKeep.has(id)),
      };
    }
    baseKeep.delete(memberId);
  } else {
    baseKeep.add(memberId);
  }

  const keepMemberIds = allIds.filter((id) => baseKeep.has(id));
  const trashMemberIds = allIds.filter((id) => !baseKeep.has(id));
  return { mode: 'custom', keepMemberIds, trashMemberIds };
}

function pickDefaultKeepIdForManualGroup(group: DupGroup): number {
  const sorted = [...group.members].sort((a, b) => {
    // 1) 优先保留语义星级更高的副本（2★..5★ > 0★未标注 > 1★淘汰）
    const rankDiff = getEffectiveRatingRank(b.rating) - getEffectiveRatingRank(a.rating);
    if (rankDiff !== 0) return rankDiff;
    // 2) 其次保留体积/分辨率更大的副本
    if (a.filesize !== b.filesize) return b.filesize - a.filesize;
    // 3) 其次保留不带副本后缀的
    if (a.hadCopySuffix !== b.hadCopySuffix) return a.hadCopySuffix ? 1 : -1;
    // 4) 最后保留更早导入/ID 更小的
    return (a.mtimeSec ?? a.time) - (b.mtimeSec ?? b.time) || a.id - b.id;
  });
  return sorted[0].id;
}

export function buildDuplicateCleanupPlan(
  analysis: DuplicateScanAnalysis,
  prefs: DuplicateCleanupPreferences,
): DuplicateCleanupPlan {
  const protectedSet = new Set(prefs.protectedFolderIds);
  const autoMatched: PlannedAutoMatchItem[] = [];
  const needsManual: PlannedManualItem[] = [];
  const protectedSkipped: Array<{ group: DupGroup; reason: string }> = [];
  const skippedByUser: DupGroup[] = [];

  for (const group of analysis.groups) {
    const manualOverride = prefs.manualOverrides[group.groupKey] ?? null;

    if (manualOverride?.mode === 'skip') {
      skippedByUser.push(group);
      continue;
    }

    const defaultKeepId = pickDefaultKeepIdForManualGroup(group);
    const defaultKeepIds = [defaultKeepId];

    // 用户对单组做过显式人工选择时优先尊重人工结果（仍守卫至少保留 1 份）
    if (manualOverride && manualOverride.mode === 'custom') {
      const validIds = new Set(group.members.map((m) => m.id));
      let keepIds = manualOverride.keepMemberIds.filter((id) => validIds.has(id));
      if (keepIds.length === 0) keepIds = [defaultKeepId];
      const keepSet = new Set(keepIds);
      const trashIds = group.members.map((m) => m.id).filter((id) => !keepSet.has(id));
      needsManual.push({
        group,
        reason:
          trashIds.length > 0
            ? `已选：保留 ${keepIds.length} 份 · 标 1★ 淘汰 ${trashIds.length} 份`
            : '当前全部保留（暂未标 1★ 淘汰）',
        reasonTone: trashIds.length > 0 ? 'accent' : group.hasRatingConflict ? 'danger' : 'warm',
        suggestedKeepIds: defaultKeepIds,
        suggestedTrashIds: group.members.map((m) => m.id).filter((id) => id !== defaultKeepId),
        override: manualOverride,
        effectiveKeepIds: keepIds,
        effectiveTrashIds: trashIds,
      });
      continue;
    }

    // 有差异副本（同秒同名但大小或分辨率不同）：永远进入人工核对
    if (group.category === 'diff_size_same_ext') {
      needsManual.push({
        group,
        reason: '大小或分辨率有差异（可能是修图/重导出版），请人工核对后再清理',
        reasonTone: 'warm',
        suggestedKeepIds: defaultKeepIds,
        suggestedTrashIds: [],
        override: null,
        effectiveKeepIds: group.members.map((m) => m.id),
        effectiveTrashIds: [],
      });
      continue;
    }

    // 恰好涉及 2 个不同目录且用户在目录偏好中指定了清理方向
    if (group.pairKey) {
      const choice = prefs.pairChoiceByKey[group.pairKey];
      if (choice === 'skip') {
        skippedByUser.push(group);
        continue;
      }
      if (choice) {
        if (protectedSet.has(choice.cleanFolderId)) {
          protectedSkipped.push({
            group,
            reason: `目标清理目录已设为保护保留`,
          });
          continue;
        }
        const keepMembers = group.members.filter((m) => m.folderId === choice.keepFolderId);
        const trashMembers = group.members.filter((m) => m.folderId === choice.cleanFolderId);
        if (keepMembers.length > 0 && trashMembers.length > 0) {
          const bestKeep = keepMembers.reduce((best, cur) =>
            getEffectiveRatingRank(cur.rating) > getEffectiveRatingRank(best.rating) ? cur : best,
          );
          const bestTrash = trashMembers.reduce((best, cur) =>
            getEffectiveRatingRank(cur.rating) > getEffectiveRatingRank(best.rating) ? cur : best,
          );
          const maxKeepRank = getEffectiveRatingRank(bestKeep.rating);
          const maxTrashRank = getEffectiveRatingRank(bestTrash.rating);
          // 高危护栏（按语义星级比较：2★..5★ > 0★未标注 > 1★淘汰）：
          // - 清理侧 1★ vs 保留侧 0★：属已按建议标 1★ 的正常状态，留在自动匹配组；
          // - 保留侧 1★ vs 清理侧 0★ 或 清理侧 >=2★ 高于保留侧：强制转人工保护。
          if (maxTrashRank > maxKeepRank) {
            const reason =
              maxKeepRank === -1
                ? `保留侧已标 1★ 淘汰，待清理侧为 ${bestTrash.rating}★，已转人工保护`
                : `待清理侧星级更高（${bestTrash.rating}★ vs ${bestKeep.rating}★），已转人工保护`;
            needsManual.push({
              group,
              reason,
              reasonTone: 'danger',
              suggestedKeepIds: defaultKeepIds,
              suggestedTrashIds: [],
              override: null,
              effectiveKeepIds: group.members.map((m) => m.id),
              effectiveTrashIds: [],
            });
            continue;
          }
          const cleanPath = analysis.folderMetaById[choice.cleanFolderId]?.folderPath ?? `#${choice.cleanFolderId}`;
          autoMatched.push({
            group,
            keepMembers,
            trashMembers,
            reason: `按目录偏好清理 ${cleanPath}`,
          });
          continue;
        }
      }
    }

    // 未命中目录偏好（同目录副本后缀、涉及 3+ 目录、或尚未选择偏好）
    const isSameFolder = group.folderIds.length === 1;
    needsManual.push({
      group,
      reason: isSameFolder
        ? '同目录内重复（如带副本后缀），请人工确认保留项'
        : group.hasRatingConflict
          ? '星级不一致，请人工确认要保留哪一份'
          : '尚未为此目录组合选择清理偏好',
      reasonTone: group.hasRatingConflict ? 'danger' : 'accent',
      suggestedKeepIds: defaultKeepIds,
      suggestedTrashIds: [],
      override: null,
      effectiveKeepIds: group.members.map((m) => m.id),
      effectiveTrashIds: [],
    });
  }

  // 人工列表排序：星级冲突置顶，其次大小有差异，其次未处理精确重复
  needsManual.sort((a, b) => {
    const score = (item: PlannedManualItem) => {
      if (item.group.hasRatingConflict) return 0;
      if (item.group.category === 'diff_size_same_ext') return 1;
      if (item.group.folderIds.length === 1) return 2;
      return 3;
    };
    return score(a) - score(b) || b.group.wastedBytes - a.group.wastedBytes;
  });

  return {
    autoMatched,
    needsManual,
    protectedSkipped,
    skippedByUser,
  };
}

export function computeDuplicatePlanTotals(plan: DuplicateCleanupPlan): DuplicatePlanTotals {
  const toMarkByKey = new Map<string, MarkOneStarTarget>();
  let autoTrashCount = 0;
  let autoTrashBytes = 0;
  let manualSelectedGroupCount = 0;
  let manualSelectedTrashCount = 0;
  let manualSelectedTrashBytes = 0;
  let unresolvedManualCount = 0;
  let alreadyOneStarCount = 0;

  for (const item of plan.autoMatched) {
    for (const m of item.trashMembers) {
      const k = `${m.space}:${m.id}`;
      if (toMarkByKey.has(k)) continue;
      autoTrashCount += 1;
      autoTrashBytes += Math.max(0, m.filesize || 0);
      if (m.rating === 1) {
        alreadyOneStarCount += 1;
      }
      toMarkByKey.set(k, {
        space: m.space,
        itemId: m.id,
        groupKey: item.group.groupKey,
        filename: m.filename,
        folderId: m.folderId,
        folderPath: m.folderPath,
        filesize: Math.max(0, m.filesize || 0),
        prevRating: m.rating,
        isFromAutoPref: true,
        member: m,
      });
    }
  }

  for (const item of plan.needsManual) {
    if (item.effectiveTrashIds.length === 0) {
      unresolvedManualCount += 1;
      continue;
    }
    const trashSet = new Set(item.effectiveTrashIds);
    manualSelectedGroupCount += 1;
    for (const m of item.group.members) {
      if (!trashSet.has(m.id)) continue;
      const k = `${m.space}:${m.id}`;
      if (toMarkByKey.has(k)) continue;
      manualSelectedTrashCount += 1;
      manualSelectedTrashBytes += Math.max(0, m.filesize || 0);
      if (m.rating === 1) {
        alreadyOneStarCount += 1;
      }
      toMarkByKey.set(k, {
        space: m.space,
        itemId: m.id,
        groupKey: item.group.groupKey,
        filename: m.filename,
        folderId: m.folderId,
        folderPath: m.folderPath,
        filesize: Math.max(0, m.filesize || 0),
        prevRating: m.rating,
        isFromAutoPref: false,
        member: m,
      });
    }
  }

  const allTargets = [...toMarkByKey.values()];
  return {
    autoGroupCount: plan.autoMatched.length,
    autoTrashCount,
    autoTrashBytes,
    manualSelectedGroupCount,
    manualSelectedTrashCount,
    manualSelectedTrashBytes,
    unresolvedManualCount,
    protectedSkippedCount: plan.protectedSkipped.length,
    alreadyOneStarCount,
    totalTrashCount: autoTrashCount + manualSelectedTrashCount,
    totalTrashBytes: autoTrashBytes + manualSelectedTrashBytes,
    toMarkOneStar: allTargets,
  };
}

/**
 * 将已标 1★ 的重复副本转为可直通 `NasOneStarCleanupModal` 阶段二安全删除弹窗的 `CullAsset[]`。
 */
export function buildNasCleanupAssetsFromMembers(
  targets: readonly MarkOneStarTarget[],
): CullAsset[] {
  return targets.map((t) => {
    const m = t.member;
    const numericFolderId = /^\d+$/.test(m.folderId) ? Number(m.folderId) : undefined;
    return {
      id: `syno:${m.space}:${m.folderId}:${m.baseStem}:${m.id}`,
      source: 'synology',
      mediaType: m.kind === 'video' ? 'video' : 'photo',
      filename: m.filename,
      uri: m.previewUri || m.thumbUri,
      thumbUri: m.thumbUri,
      previewUri: m.previewUri,
      folderId: numericFolderId,
      width: m.width || 1600,
      height: m.height || 1067,
      createdAt: (m.time || 0) * 1000,
      fileSize: Math.max(0, m.filesize || 0),
      fileSizeEstimated: false,
      groupStem: m.baseStem || undefined,
      synologyItemIds: [m.id],
      synologyFiles: [
        {
          id: m.id,
          filename: m.filename,
          filesize: Math.max(0, m.filesize || 0),
        },
      ],
      rating: 1,
      subtitle: m.folderPath || (m.space === 'personal' ? '个人空间' : '共享空间'),
    };
  });
}
