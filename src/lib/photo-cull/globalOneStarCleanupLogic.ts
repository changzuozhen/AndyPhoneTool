/**
 * 全局 1★ 清理中心纯函数模型（无 RN 运行时依赖，供 App 与 node --test 共用）。
 * 覆盖：
 * - 构造 SYNO.Foto(Team).Browse.Item list_with_filter / count_with_filter（rating=[1]）参数；
 * - 同目录同词干副文件展开与星级冲突分级（0★ 橙色默认可勾 / 2★–5★ 红色默认不勾）；
 * - 排除本地待同步草稿（syno_pending_v2）中已改出 1★ 的条目；
 * - 按目录路径匹配相机预设 starOnlyGuard 护栏（默认跳过全选，允许显式解锁）；
 * 约束：零 RN 依赖，零无扩展名相对运行时导入（仅 import type），供 App 与 node --test 直接共用。
 */
import type {
  CameraReviewPreset,
  CullAsset,
  NasCleanupManifest,
  PendingMutation,
  SynologyGroupFileMember,
  SynologyPhotosSpace,
  SynologyRawItem,
} from './types';

export type SiblingRatingConflict = 'none' | 'zero_star' | 'high_star';

export interface GlobalOneStarEntry {
  asset: CullAsset;
  space: SynologyPhotosSpace;
  folderId?: number;
  folderPath: string;
  protectedByPresetName: string | null;
  siblingConflict: SiblingRatingConflict;
  conflictDetail: string | null;
  isExpanded: boolean;
  isOtherOwner: boolean;
  fileCount: number;
  totalBytes: number;
  defaultSelected: boolean;
}

export interface GlobalOneStarFolderGroup {
  key: string;
  space: SynologyPhotosSpace;
  folderId?: number;
  folderPath: string;
  entries: GlobalOneStarEntry[];
  groupCount: number;
  fileCount: number;
  totalBytes: number;
  protectedCount: number;
  zeroStarConflictCount: number;
  highStarConflictCount: number;
}

export function normalizeNasFolderPath(rawPath: string | undefined | null): string {
  const trimmed = (rawPath ?? '').trim();
  if (!trimmed || trimmed === '/') return '/';
  const withLeading = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  return withLeading.replace(/\/+$/, '') || '/';
}

export function buildGlobalOneStarFilterParams(params: {
  space: SynologyPhotosSpace;
  version: string;
  sid: string;
  mode: 'list' | 'count';
  offset?: number;
  limit?: number;
}): Record<string, string> {
  const api =
    params.space === 'shared' ? 'SYNO.FotoTeam.Browse.Item' : 'SYNO.Foto.Browse.Item';
  if (params.mode === 'count') {
    return {
      api,
      version: params.version,
      method: 'count_with_filter',
      rating: '[1]',
      _sid: params.sid,
    };
  }
  return {
    api,
    version: params.version,
    method: 'list_with_filter',
    rating: '[1]',
    offset: String(Math.max(0, Math.floor(params.offset ?? 0))),
    limit: String(Math.max(1, Math.floor(params.limit ?? 200))),
    sort_by: 'takentime',
    sort_direction: 'desc',
    additional: '["resolution","rating","thumbnail"]',
    _sid: params.sid,
  };
}

export function classifySiblingRatingConflict(
  files: readonly SynologyGroupFileMember[],
): {
  conflict: SiblingRatingConflict;
  detail: string | null;
} {
  if (files.length <= 1) {
    return { conflict: 'none', detail: null };
  }
  let hasOneStar = false;
  let zeroCount = 0;
  let highCount = 0;
  const highStars = new Set<number>();

  for (const f of files) {
    const rating = typeof f.rating === 'number' && Number.isFinite(f.rating) ? Math.floor(f.rating) : 0;
    if (rating === 1) {
      hasOneStar = true;
    } else if (rating <= 0) {
      zeroCount += 1;
    } else if (rating >= 2) {
      highCount += 1;
      highStars.add(rating);
    }
  }

  if (highCount > 0) {
    const starLabels = [...highStars]
      .sort((a, b) => b - a)
      .map((s) => `${s}★`)
      .join('/');
    return {
      conflict: 'high_star',
      detail: `含 ${highCount} 个 ${starLabels} 副文件，整组删将连带移除`,
    };
  }
  if (hasOneStar && zeroCount > 0) {
    return {
      conflict: 'zero_star',
      detail: `含 ${zeroCount} 个 0★ 未标星副文件`,
    };
  }
  return { conflict: 'none', detail: null };
}

export function matchStarOnlyGuardPreset(
  space: SynologyPhotosSpace,
  folderPath: string,
  presets: readonly CameraReviewPreset[],
): string | null {
  const normTarget = normalizeNasFolderPath(folderPath);
  if (normTarget === '/') return null;

  let bestPreset: { name: string; pathLen: number } | null = null;
  for (const preset of presets) {
    if (preset.deletedAt && preset.deletedAt > 0) continue;
    if (!preset.starOnlyGuard) continue;
    if (preset.space !== space) continue;
    const normPreset = normalizeNasFolderPath(preset.folderPath);
    if (normPreset === '/') continue;
    const matched = normTarget === normPreset || normTarget.startsWith(`${normPreset}/`);
    if (matched && (!bestPreset || normPreset.length > bestPreset.pathLen)) {
      bestPreset = { name: preset.name, pathLen: normPreset.length };
    }
  }
  return bestPreset?.name ?? null;
}

export function excludePendingOverriddenOneStar(
  assets: readonly CullAsset[],
  pendingMutations: Record<string, PendingMutation>,
): {
  eligibleAssets: CullAsset[];
  overriddenCount: number;
  localOneStarDraftCount: number;
  otherPendingDraftCount: number;
} {
  const pendingIds = new Set(Object.keys(pendingMutations));
  const pendingItemIds = new Set<number>();
  let localOneStarDraftCount = 0;
  let otherPendingDraftCount = 0;

  for (const mut of Object.values(pendingMutations)) {
    if (mut.asset.source !== 'synology') continue;
    if (mut.starRating === 1) localOneStarDraftCount += 1;
    else otherPendingDraftCount += 1;
    for (const id of mut.asset.synologyItemIds ?? []) {
      if (id > 0) pendingItemIds.add(id);
    }
  }

  const eligibleAssets: CullAsset[] = [];
  let overriddenCount = 0;

  for (const asset of assets) {
    const idHit = pendingIds.has(asset.id);
    const memberHit = (asset.synologyItemIds ?? []).some((id) => pendingItemIds.has(id));
    if (idHit || memberHit) {
      overriddenCount += 1;
      continue;
    }
    eligibleAssets.push(asset);
  }

  return {
    eligibleAssets,
    overriddenCount,
    localOneStarDraftCount,
    otherPendingDraftCount,
  };
}

export function expandOneStarGroupMembers(params: {
  seedItems: readonly SynologyRawItem[];
  folderRawItems: readonly SynologyRawItem[];
  space: SynologyPhotosSpace;
  folderPath: string;
  normalizeStem: (filename: string) => { stem: string };
  groupAssets: (
    items: SynologyRawItem[],
    options: { space: SynologyPhotosSpace; enableStemGrouping: boolean },
  ) => CullAsset[];
}): CullAsset[] {
  const seedStemSet = new Set<string>();
  const seedIds = new Set<number>();
  for (const s of params.seedItems) {
    seedIds.add(s.id);
    const parsed = params.normalizeStem(s.filename);
    if (parsed.stem) seedStemSet.add(parsed.stem);
  }

  const byId = new Map<number, SynologyRawItem>();
  for (const item of params.folderRawItems) {
    const parsed = params.normalizeStem(item.filename);
    if (seedIds.has(item.id) || (parsed.stem && seedStemSet.has(parsed.stem))) {
      byId.set(item.id, {
        ...item,
        folderPath: params.folderPath || item.folderPath,
      });
    }
  }
  for (const seed of params.seedItems) {
    if (!byId.has(seed.id)) {
      byId.set(seed.id, {
        ...seed,
        folderPath: params.folderPath || seed.folderPath,
      });
    }
  }

  return params.groupAssets([...byId.values()], {
    space: params.space,
    enableStemGrouping: true,
  });
}

export function buildGlobalOneStarEntries(params: {
  assets: readonly CullAsset[];
  spaceByAssetId: ReadonlyMap<string, SynologyPhotosSpace>;
  folderPathBySpaceAndId: ReadonlyMap<string, string>;
  expandedAssetIds: ReadonlySet<string>;
  presets: readonly CameraReviewPreset[];
  currentUserId?: number | null;
}): GlobalOneStarEntry[] {
  const entries: GlobalOneStarEntry[] = [];
  for (const asset of params.assets) {
    const space =
      params.spaceByAssetId.get(asset.id) ??
      (asset.id.startsWith('syno:personal:') ? 'personal' : 'shared');
    const folderId = asset.folderId;
    const lookupKey = folderId !== undefined ? `${space}:${folderId}` : '';
    const resolvedPath =
      (lookupKey ? params.folderPathBySpaceAndId.get(lookupKey) : undefined) ||
      asset.subtitle ||
      (folderId !== undefined ? `目录 #${folderId}` : space === 'personal' ? '个人空间' : '共享空间');
    const files = asset.synologyFiles ?? [];
    const { conflict, detail } = classifySiblingRatingConflict(files);
    const protectedByPresetName = matchStarOnlyGuardPreset(space, resolvedPath, params.presets);
    const isOtherOwner =
      space === 'shared' &&
      typeof params.currentUserId === 'number' &&
      params.currentUserId > 0 &&
      typeof asset.ownerUserId === 'number' &&
      asset.ownerUserId > 0 &&
      asset.ownerUserId !== params.currentUserId;

    const totalBytes =
      files.length > 0
        ? files.reduce((acc, f) => acc + Math.max(0, f.filesize || 0), 0)
        : Math.max(0, asset.fileSize || 0);
    const fileCount =
      files.length > 0 ? files.length : Math.max(1, asset.synologyItemIds?.length ?? 1);
    const defaultSelected = !protectedByPresetName && conflict !== 'high_star';

    entries.push({
      asset: {
        ...asset,
        subtitle: resolvedPath,
      },
      space,
      folderId,
      folderPath: resolvedPath,
      protectedByPresetName,
      siblingConflict: conflict,
      conflictDetail: detail,
      isExpanded: params.expandedAssetIds.has(asset.id),
      isOtherOwner,
      fileCount,
      totalBytes,
      defaultSelected,
    });
  }
  return entries.sort((a, b) => b.asset.createdAt - a.asset.createdAt);
}

export function groupGlobalOneStarByFolder(
  entries: readonly GlobalOneStarEntry[],
): GlobalOneStarFolderGroup[] {
  const map = new Map<string, GlobalOneStarFolderGroup>();
  for (const entry of entries) {
    const key = `${entry.space}:${entry.folderId ?? entry.folderPath}`;
    let group = map.get(key);
    if (!group) {
      group = {
        key,
        space: entry.space,
        folderId: entry.folderId,
        folderPath: entry.folderPath,
        entries: [],
        groupCount: 0,
        fileCount: 0,
        totalBytes: 0,
        protectedCount: 0,
        zeroStarConflictCount: 0,
        highStarConflictCount: 0,
      };
      map.set(key, group);
    }
    group.entries.push(entry);
    group.groupCount += 1;
    group.fileCount += entry.fileCount;
    group.totalBytes += entry.totalBytes;
    if (entry.protectedByPresetName) group.protectedCount += 1;
    if (entry.siblingConflict === 'zero_star') group.zeroStarConflictCount += 1;
    if (entry.siblingConflict === 'high_star') group.highStarConflictCount += 1;
  }

  return [...map.values()].sort((a, b) => {
    if (b.groupCount !== a.groupCount) return b.groupCount - a.groupCount;
    if (a.space !== b.space) return a.space === 'personal' ? -1 : 1;
    return a.folderPath.localeCompare(b.folderPath, 'zh-CN');
  });
}

export function computeGlobalOneStarSelection(
  entries: readonly GlobalOneStarEntry[],
  selectedMap: Readonly<Record<string, boolean>>,
  options: {
    includeProtectedPresets: boolean;
    buildManifest: (
      candidates: readonly CullAsset[],
      selectedIds?: ReadonlySet<string> | Record<string, boolean>,
    ) => NasCleanupManifest;
  },
): {
  manifest: NasCleanupManifest;
  selectableIds: string[];
  allSelectableChecked: boolean;
  protectedCount: number;
  highStarConflictIds: string[];
  selectedEntries: GlobalOneStarEntry[];
} {
  let protectedCount = 0;
  const selectableIds: string[] = [];
  const highStarConflictIds: string[] = [];
  const selectedEntries: GlobalOneStarEntry[] = [];
  const activeSelectedMap: Record<string, boolean> = {};

  for (const e of entries) {
    if (e.protectedByPresetName) protectedCount += 1;
    if (e.siblingConflict === 'high_star') highStarConflictIds.push(e.asset.id);
    const isProtectedBlocked = Boolean(e.protectedByPresetName) && !options.includeProtectedPresets;
    const isAutoSelectable = !isProtectedBlocked && e.siblingConflict !== 'high_star';
    if (isAutoSelectable) {
      selectableIds.push(e.asset.id);
    }
    if (!isProtectedBlocked && selectedMap[e.asset.id]) {
      activeSelectedMap[e.asset.id] = true;
      selectedEntries.push(e);
    }
  }

  const allSelectableChecked =
    selectableIds.length > 0 && selectableIds.every((id) => Boolean(activeSelectedMap[id]));

  const manifest = options.buildManifest(
    entries.map((e) => e.asset),
    activeSelectedMap,
  );
  // 补齐冲突级别与非本人标记，供二次确认弹窗精确高亮
  const entryById = new Map(entries.map((e) => [e.asset.id, e]));
  for (const g of manifest.groups) {
    const matched = entryById.get(g.assetId);
    if (matched) {
      g.siblingConflict = matched.siblingConflict;
      g.isOtherOwner = matched.isOtherOwner;
    }
  }

  return {
    manifest,
    selectableIds,
    allSelectableChecked,
    protectedCount,
    highStarConflictIds,
    selectedEntries,
  };
}
