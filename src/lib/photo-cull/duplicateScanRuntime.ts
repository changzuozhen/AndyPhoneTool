/**
 * NAS 重复照片全量扫描与批量标记 1★ 运行时。
 * - 扫描 100% 只读：相册场景固定走 Browse.Item.list(limit=500) 避开 P6 album_id 越界 bug；
 * - 写入仅执行安全的 `1★ 淘汰` 标星（不直接删除原文件），删除一律交由 NasOneStarCleanupModal 二次确认执行。
 */
import { logActionEvent } from '@/lib/diagnostics/appLogger';
import {
  selectNasGridThumbSize,
} from './cullEngine';
import {
  buildDuplicateScanAnalysis,
  parseCacheKeyMtimeSec,
  parseDupFilenameParts,
  type DuplicateScanAnalysis,
  type DupScanMember,
  type MarkOneStarTarget,
} from './duplicateCleanupPlan';
import {
  resolveNasFolderPathsMap,
  updateNasPhotoRatings,
} from './nasPhotosProvider';
import {
  buildNasBaseUrl,
  postSynologyForm,
  trySilentRelogin,
  type NasServerConfig,
} from '@/lib/synology/nasKeychain';
import {
  buildBrowseItemAdditionalList,
  buildNasThumbnailFallbackChain,
  normalizeSynologyVideoDurationSec,
  parseNasThumbnailState,
  shouldDowngradeVideoMetaOnError120,
} from './videoStreamHelper';
import type { CameraReviewPreset, SynologyPhotosSpace } from './types';

const SCAN_PAGE_LIMIT = 500;
const MAX_SCAN_ITEMS_DEFAULT = 25_000;

export type DuplicateScanScope =
  | {
      kind: 'album';
      space: 'personal';
      albumId: number;
      albumName: string;
      itemCount?: number;
    }
  | {
      kind: 'folder';
      space: SynologyPhotosSpace;
      folderId?: number;
      folderPath: string;
    }
  | {
      kind: 'all';
      space: SynologyPhotosSpace;
    };

interface RawSynoScanItem {
  id: number;
  filename: string;
  filesize: number;
  time: number;
  type: string;
  folder_id?: number;
  owner_user_id?: number;
  additional?: {
    resolution?: { width?: number; height?: number };
    rating?: number;
    thumbnail?: {
      sm?: string;
      m?: string;
      xl?: string;
      unit_id?: number;
      cache_key?: string;
    };
    video_meta?: {
      duration?: unknown;
    };
  };
}

export interface RunDuplicateScanResult {
  analysis: DuplicateScanAnalysis;
  scannedItemCount: number;
  serverTotalCount: number | null;
  pagesFetched: number;
  durationMs: number;
  truncated: boolean;
  cancelled: boolean;
  scopeLabel: string;
}

export function formatDuplicateScanScopeLabel(scope: DuplicateScanScope): string {
  if (scope.kind === 'album') {
    return `相册 · ${scope.albumName}`;
  }
  if (scope.kind === 'folder') {
    return `${scope.space === 'personal' ? '个人' : '共享'}目录 · ${scope.folderPath || '/'}`;
  }
  return scope.space === 'personal' ? '个人空间全库' : '共享空间全库';
}

export async function runNasDuplicateScan(params: {
  cfg: NasServerConfig;
  sid: string;
  scope: DuplicateScanScope;
  albumPassphrase?: string;
  presets?: readonly CameraReviewPreset[];
  maxItems?: number;
  abortSignal?: { aborted: boolean };
  onProgress?: (info: { phase: 'items' | 'folders'; message: string; loaded: number; total: number | null }) => void;
  onSessionExpiredRelogin?: () => Promise<string | null>;
}): Promise<RunDuplicateScanResult> {
  const { cfg, scope, abortSignal, onProgress } = params;
  const maxItems = params.maxItems ?? MAX_SCAN_ITEMS_DEFAULT;
  const startedAt = Date.now();
  const baseUrl = buildNasBaseUrl(cfg);
  const space: SynologyPhotosSpace = scope.kind === 'album' ? 'personal' : scope.space;
  const itemApi = space === 'shared' ? 'SYNO.FotoTeam.Browse.Item' : 'SYNO.Foto.Browse.Item';
  const gridThumbSize = selectNasGridThumbSize(cfg.resolvedRoute);
  const cleanPassphrase = (params.albumPassphrase ?? '').trim();
  const effectiveThumbPassphrase =
    scope.kind === 'album' && cleanPassphrase ? cleanPassphrase : undefined;
  let additionalMode: 'full_with_video' | 'standard' = 'full_with_video';
  let activeSid = params.sid;
  let reloginAttempted = false;

  const scopeLabel = formatDuplicateScanScopeLabel(scope);
  const rawItems: RawSynoScanItem[] = [];
  let pagesFetched = 0;
  let offset = 0;
  let truncated = false;
  let cancelled = false;

  // 先取估算总数（用于进度条展示）
  let serverTotalCount: number | null =
    scope.kind === 'album' && typeof scope.itemCount === 'number' && scope.itemCount > 0
      ? scope.itemCount
      : null;
  if (serverTotalCount === null) {
    try {
      const countParams: Record<string, string> = {
        api: itemApi,
        version: '1',
        method: 'count',
        _sid: activeSid,
      };
      if (scope.kind === 'album') countParams.album_id = String(scope.albumId);
      else if (scope.kind === 'folder' && scope.folderId && scope.folderId > 0) {
        countParams.folder_id = String(scope.folderId);
      }
      const cResp = await postSynologyForm<{ count?: number }>(baseUrl, '/webapi/entry.cgi', countParams);
      if (cResp.success && typeof cResp.data?.count === 'number') {
        serverTotalCount = Math.max(0, Math.floor(cResp.data.count));
      }
    } catch {
      // ignore count error
    }
  }

  while (rawItems.length < maxItems) {
    if (abortSignal?.aborted) {
      cancelled = true;
      break;
    }
    const listParams: Record<string, string> = {
      api: itemApi,
      version: '4',
      method: 'list',
      offset: String(offset),
      limit: String(SCAN_PAGE_LIMIT),
      sort_by: 'takentime',
      sort_direction: 'asc',
      additional: buildBrowseItemAdditionalList(additionalMode),
      _sid: activeSid,
    };
    if (scope.kind === 'album') listParams.album_id = String(scope.albumId);
    else if (scope.kind === 'folder' && scope.folderId && scope.folderId > 0) {
      listParams.folder_id = String(scope.folderId);
    }

    let resp = await postSynologyForm<{ list?: RawSynoScanItem[] }>(baseUrl, '/webapi/entry.cgi', listParams);
    if (!resp.success && (resp.error?.code === 105 || resp.error?.code === 106 || resp.error?.code === 107 || resp.error?.code === 119) && !reloginAttempted) {
      reloginAttempted = true;
      let refreshed: string | null = null;
      if (params.onSessionExpiredRelogin) {
        refreshed = await params.onSessionExpiredRelogin();
      } else {
        const reloginRes = await trySilentRelogin(cfg, 'Foto');
        if (reloginRes.ok) refreshed = reloginRes.sid;
      }
      if (refreshed) {
        activeSid = refreshed;
        listParams._sid = activeSid;
        resp = await postSynologyForm<{ list?: RawSynoScanItem[] }>(baseUrl, '/webapi/entry.cgi', listParams);
      }
    }

    if (
      !resp.success &&
      additionalMode === 'full_with_video' &&
      shouldDowngradeVideoMetaOnError120(
        resp.error?.code,
        typeof (resp.error?.errors as { name?: unknown } | undefined)?.name === 'string'
          ? (resp.error?.errors as { name: string }).name
          : undefined,
      )
    ) {
      additionalMode = 'standard';
      listParams.additional = buildBrowseItemAdditionalList('standard');
      resp = await postSynologyForm<{ list?: RawSynoScanItem[] }>(baseUrl, '/webapi/entry.cgi', listParams);
    }

    if (!resp.success) {
      throw new Error(`扫描失败（DSM 错误码 ${resp.error?.code ?? '?'}）`);
    }

    const batch = resp.data?.list ?? [];
    pagesFetched += 1;
    for (const it of batch) rawItems.push(it);
    onProgress?.({
      phase: 'items',
      message: serverTotalCount
        ? `已扫描 ${rawItems.length} / ${serverTotalCount} 项（第 ${pagesFetched} 页）`
        : `已扫描 ${rawItems.length} 项（第 ${pagesFetched} 页）`,
      loaded: rawItems.length,
      total: serverTotalCount,
    });

    if (batch.length < SCAN_PAGE_LIMIT) break;
    offset += batch.length;
    if (rawItems.length >= maxItems) {
      truncated = true;
      break;
    }
  }

  // 先粗跑一轮识别涉及重复的 folderId，再按需 BFS 解析真实目录路径（避免无关目录无谓遍历）
  const draftMembers: DupScanMember[] = rawItems.map((it) => {
    const parts = parseDupFilenameParts(it.filename);
    const thumbState = parseNasThumbnailState(it.additional?.thumbnail, `${it.id}_${it.time}`);
    const cacheKey = thumbState.cacheKey ?? `${it.id}_${it.time}`;
    const fidStr =
      it.folder_id !== undefined
        ? String(it.folder_id)
        : scope.kind === 'folder' && scope.folderId !== undefined
          ? String(scope.folderId)
          : '?';
    const itemSpace: SynologyPhotosSpace = it.owner_user_id === 0 ? 'shared' : space;
    const chain = buildNasThumbnailFallbackChain({
      baseUrl,
      space: itemSpace,
      itemId: it.id,
      cacheKey,
      sid: activeSid,
      ownerUserId: it.owner_user_id,
      passphrase: effectiveThumbPassphrase,
      thumbState,
      preferredThumbSize: gridThumbSize,
    });
    const durationSec = normalizeSynologyVideoDurationSec(it.additional?.video_meta?.duration);
    return {
      id: it.id,
      space: itemSpace,
      filename: it.filename,
      stem: parts.stem,
      baseStem: parts.baseStem,
      ext: parts.ext,
      kind: parts.kind,
      hadCopySuffix: parts.hadCopySuffix,
      folderId: fidStr,
      folderPath: fidStr === '?' ? scopeLabel : `(目录 #${fidStr})`,
      filesize: Math.max(0, it.filesize || 0),
      width: it.additional?.resolution?.width ?? 0,
      height: it.additional?.resolution?.height ?? 0,
      time: it.time || 0,
      mtimeSec: parseCacheKeyMtimeSec(cacheKey),
      rating: it.additional?.rating ?? 0,
      ownerUserId: it.owner_user_id,
      passphrase: effectiveThumbPassphrase,
      cacheKey,
      ...(durationSec !== undefined ? { durationSec } : {}),
      thumbUri: chain.thumbUri,
      previewUri: chain.previewUri,
      thumbFallbackUris: chain.thumbFallbackUris,
      previewFallbackUris: chain.previewFallbackUris,
      thumbReadyState: chain.thumbReadyState,
    };
  });

  const starOnlyGuardFolderPaths = (params.presets ?? [])
    .filter((p) => p.starOnlyGuard && p.space === space)
    .map((p) => p.folderPath);

  const prelim = buildDuplicateScanAnalysis(draftMembers, { starOnlyGuardFolderPaths });
  const targetFolderIds = new Set<number>();
  for (const g of prelim.groups) {
    for (const fid of g.folderIds) {
      if (/^\d+$/.test(fid)) targetFolderIds.add(Number(fid));
    }
  }

  let folderPathMap = new Map<number, string>();
  if (targetFolderIds.size > 0 && !abortSignal?.aborted) {
    onProgress?.({
      phase: 'folders',
      message: `正在解析 ${targetFolderIds.size} 个重复相关目录路径…`,
      loaded: rawItems.length,
      total: serverTotalCount,
    });
    folderPathMap = await resolveNasFolderPathsMap(cfg, activeSid, space, targetFolderIds, {
      maxFoldersWalked: 1200,
      maxDepth: 7,
    });
  }

  const enrichedMembers: DupScanMember[] = draftMembers.map((m) => {
    const resolved = /^\d+$/.test(m.folderId) ? folderPathMap.get(Number(m.folderId)) : undefined;
    return resolved ? { ...m, folderPath: resolved } : m;
  });

  const analysis = buildDuplicateScanAnalysis(enrichedMembers, { starOnlyGuardFolderPaths });
  const durationMs = Date.now() - startedAt;

  logActionEvent('cull.dup.scan_done', `重复照片扫描完成：精确重复 ${analysis.totalExactGroups} 组 / 差异待人工 ${analysis.totalDiffSizeGroups} 组`, {
    durationMs,
    meta: {
      scopeKind: scope.kind,
      space,
      scannedItemCount: rawItems.length,
      pagesFetched,
      truncated,
      cancelled,
      exactDupGroups: analysis.totalExactGroups,
      exactDupWastedBytes: analysis.totalExactWastedBytes,
      diffSizeGroups: analysis.totalDiffSizeGroups,
      folderPairCount: analysis.folderPairSuggestions.length,
      resolvedFolderCount: folderPathMap.size,
    },
  });

  return {
    analysis,
    scannedItemCount: rawItems.length,
    serverTotalCount,
    pagesFetched,
    durationMs,
    truncated,
    cancelled,
    scopeLabel,
  };
}

export interface MarkDuplicateOneStarResult {
  succeededTargets: MarkOneStarTarget[];
  failedTargets: MarkOneStarTarget[];
  skippedAlreadyOneStarCount: number;
  refreshedSid?: string;
}

export async function markDuplicateMembersOneStar(params: {
  cfg: NasServerConfig;
  sid: string;
  targets: readonly MarkOneStarTarget[];
  onProgress?: (info: { done: number; total: number }) => void;
  onSessionExpiredRelogin?: () => Promise<string | null>;
}): Promise<MarkDuplicateOneStarResult> {
  const toUpdate = params.targets.filter((t) => t.prevRating !== 1);
  const alreadyOneStar = params.targets.filter((t) => t.prevRating === 1);

  if (toUpdate.length === 0) {
    return {
      succeededTargets: alreadyOneStar,
      failedTargets: [],
      skippedAlreadyOneStarCount: alreadyOneStar.length,
    };
  }

  let activeSid = params.sid;
  let refreshedSid: string | undefined;
  const succeededTargets: MarkOneStarTarget[] = [...alreadyOneStar];
  const failedTargets: MarkOneStarTarget[] = [];

  const CHUNK_SIZE = 15;
  for (let i = 0; i < toUpdate.length; i += CHUNK_SIZE) {
    const chunk = toUpdate.slice(i, i + CHUNK_SIZE);
    const targetByKey = new Map<string, MarkOneStarTarget>(
      chunk.map((t) => [`${t.space}:${t.itemId}`, t]),
    );
    const updates = chunk.map((t) => ({
      assetId: `${t.space}:${t.itemId}`,
      space: t.space,
      itemIds: [t.itemId],
      rating: 1,
    }));

    const res = await updateNasPhotoRatings(params.cfg, activeSid, updates, {
      onSessionExpiredRelogin: async () => {
        const nextSid = params.onSessionExpiredRelogin
          ? await params.onSessionExpiredRelogin()
          : null;
        if (nextSid) {
          activeSid = nextSid;
          refreshedSid = nextSid;
        }
        return nextSid;
      },
    });
    if (res.refreshedSid) {
      activeSid = res.refreshedSid;
      refreshedSid = res.refreshedSid;
    }

    for (const id of res.succeededAssetIds) {
      const target = targetByKey.get(id);
      if (target) succeededTargets.push(target);
    }
    for (const id of res.failedAssetIds) {
      const target = targetByKey.get(id);
      if (target) failedTargets.push(target);
    }

    params.onProgress?.({ done: Math.min(toUpdate.length, i + chunk.length), total: toUpdate.length });
  }

  logActionEvent('cull.dup.mark_one_star', `重复副本标 1★ 完成：成功 ${succeededTargets.length} / 失败 ${failedTargets.length}`, {
    meta: {
      totalTargets: params.targets.length,
      alreadyOneStarCount: alreadyOneStar.length,
      succeededCount: succeededTargets.length,
      failedCount: failedTargets.length,
    },
  });

  return {
    succeededTargets,
    failedTargets,
    skippedAlreadyOneStarCount: alreadyOneStar.length,
    refreshedSid,
  };
}
