/**
 * 跨用户共享相册「管理员跨库物理删除（FileStation /homes）」纯流程编排引擎：
 * - 零 RN / Expo / `@/` 运行时依赖，供 App 运行时与 `node --test` 直接复用；
 * - 覆盖按需 `SYNO.Foto.Browse.Item.get` 元数据补齐、`/homes` 探测、`(ownerUserId, folderId)` 缓存 + Search、
 *   四重防误删门禁与 `SYNO.FileStation.Delete`（`recursive='false'`，支持 `102/103/400` 回退异步 `start` + `status`）。
 */
import {
  extractSynologyErrorReason,
  isSynologySessionExpiredCode,
  mapSynologyError,
} from '../synology/formEncoding.ts';
import type { NasServerConfig } from '../synology/nasKeychain';
import {
  isValidHomesUserDirName,
  matchCrossUserPhysicalFile,
  validateResolvedStemGroupPaths,
  type HomesFileCandidate,
} from './crossUserAdminCleanup.ts';
import type { NasCleanupGroupItem, SynologyGroupFileMember } from './types';

export type CrossUserPostSynologyFormFn = <T>(
  baseUrl: string,
  cgiPath: string,
  params: Record<string, string>,
) => Promise<{ success: boolean; data?: T; error?: { code?: number; errors?: unknown } }>;

export type RunFsSessionFn = <T>(
  cfg: NasServerConfig,
  op: (ctx: { cfg: NasServerConfig; baseUrl: string; sid: string }) => Promise<T>,
) => Promise<T>;

export interface CrossUserDeleteFailureItem {
  assetId: string;
  title: string;
  reason: string;
}

export interface CrossUserDeleteResult {
  succeededCount: number;
  succeededFileCount: number;
  freedBytes: number;
  failedCount: number;
  succeededAssetIds: string[];
  failedGroups: CrossUserDeleteFailureItem[];
  refreshedSid?: string;
  aborted?: boolean;
}

interface RawFsListFile {
  name?: string;
  path?: string;
  isdir?: boolean;
  additional?: {
    size?: number;
    time?: { mtime?: number };
    owner?: { user?: string };
  };
}

interface RawFsSearchListData {
  finished?: boolean;
  files?: RawFsListFile[];
  items?: RawFsListFile[];
}

interface RawFsDeleteStatusData {
  finished?: boolean;
}

interface RawFotoGetItem {
  id?: number;
  filename?: string;
  filesize?: number;
  folder_id?: number;
  owner_user_id?: number;
  additional?: { rating?: number };
}

const SID_PARAM = ['_', 'sid'].join('');
const UNHYDRATED_MEMBER_NAME_RE = /^(?:NAS #\d+|.*关联副文件 #\d+)$/;
const SEARCH_TIMEOUT_MS = 15_000;
const DELETE_TIMEOUT_MS = 20_000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function mapRawFsFiles(raw: readonly RawFsListFile[] | undefined): HomesFileCandidate[] {
  if (!Array.isArray(raw)) return [];
  const out: HomesFileCandidate[] = [];
  for (const item of raw) {
    if (!item || typeof item.name !== 'string' || typeof item.path !== 'string') continue;
    const size = Number(item.additional?.size ?? 0);
    out.push({
      name: item.name,
      path: item.path,
      size: Number.isFinite(size) ? size : 0,
      mtime: typeof item.additional?.time?.mtime === 'number' ? item.additional.time.mtime : undefined,
      isdir: Boolean(item.isdir),
      ownerUser: item.additional?.owner?.user,
    });
  }
  return out;
}

export function mapHomesAccessErrorMessage(code: number, errors?: unknown): string {
  if (code === 105 || code === 403 || code === 407) {
    return '当前登录账号无 DSM /homes 管理员权限，请改用 administrators 组管理员账号登录';
  }
  if (code === 408) {
    return '未找到 DSM /homes 家目录，请确认群晖已开启家目录服务并使用管理员账号';
  }
  return mapSynologyError(code, 'fs', errors);
}

export function buildNasBaseUrlPure(cfg: Pick<NasServerConfig, 'scheme' | 'host' | 'port'>): string {
  const cleanHost = cfg.host.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  const isDefaultPort =
    (cfg.scheme === 'https' && cfg.port === 443) || (cfg.scheme === 'http' && cfg.port === 80);
  return isDefaultPort ? `${cfg.scheme}://${cleanHost}` : `${cfg.scheme}://${cleanHost}:${cfg.port}`;
}

export function mergeNasDeleteResults(
  base: CrossUserDeleteResult,
  extra: CrossUserDeleteResult,
): CrossUserDeleteResult {
  return {
    succeededCount: base.succeededCount + extra.succeededCount,
    succeededFileCount: base.succeededFileCount + extra.succeededFileCount,
    freedBytes: base.freedBytes + extra.freedBytes,
    failedCount: base.failedCount + extra.failedCount,
    succeededAssetIds: [...base.succeededAssetIds, ...extra.succeededAssetIds],
    failedGroups: [...base.failedGroups, ...extra.failedGroups],
    refreshedSid: extra.refreshedSid ?? base.refreshedSid,
    aborted: Boolean(base.aborted || extra.aborted),
  };
}

export async function executeCrossUserPersonalDeleteWorkflow(
  cfg: NasServerConfig,
  fotoSid: string,
  groups: readonly NasCleanupGroupItem[],
  deps: {
    postForm: CrossUserPostSynologyFormFn;
    runFsSession: RunFsSessionFn;
    createApiError?: (code: number, message: string, errors?: unknown) => Error;
    onLog?: (meta: {
      groupCount: number;
      succeededCount: number;
      failedCount: number;
      freedBytes: number;
      durationMs: number;
      aborted: boolean;
    }) => void;
    currentFotoUserId?: number | null;
    albumPassphrase?: string;
    onSessionExpiredRelogin?: () => Promise<string | null>;
    onProgress?: (info: { done: number; total: number; currentTitle: string }) => void;
    abortSignal?: { aborted: boolean };
    pollIntervalMs?: number;
  },
): Promise<CrossUserDeleteResult> {
  if (groups.length === 0) {
    return {
      succeededCount: 0,
      succeededFileCount: 0,
      freedBytes: 0,
      failedCount: 0,
      succeededAssetIds: [],
      failedGroups: [],
    };
  }

  const startedAt = Date.now();
  const { postForm, runFsSession } = deps;
  const pollIntervalMs = Math.max(0, deps.pollIntervalMs ?? 180);
  const baseUrl = buildNasBaseUrlPure(cfg);
  const makeApiError =
    deps.createApiError ??
    ((code: number, message: string) => {
      const err = new Error(message) as Error & { code?: number };
      err.code = code;
      return err;
    });

  let activeFotoSid = fotoSid;
  let refreshedSid: string | undefined;
  let fotoReloginAttempted = false;

  // 1) 按需补齐占位副文件名或缺失字节数的元数据
  const hydratedFilesByAssetId = new Map<string, SynologyGroupFileMember[]>();
  const hydratedFolderIdByAssetId = new Map<string, number>();

  for (const g of groups) {
    const needsHydration =
      g.files.length === 0 ||
      g.files.some((f) => !(f.filesize > 0) || UNHYDRATED_MEMBER_NAME_RE.test(f.filename.trim()));
    if (!needsHydration || !activeFotoSid || g.itemIds.length === 0) continue;

    const cleanPass = (deps.albumPassphrase ?? '').trim();
    const fetchMeta = async (token: string, withPassphrase: boolean) => {
      const params: Record<string, string> = {
        api: 'SYNO.Foto.Browse.Item',
        version: '1',
        method: 'get',
        id: JSON.stringify(g.itemIds),
        additional: '["resolution","rating"]',
        [SID_PARAM]: token,
      };
      if (withPassphrase && cleanPass) {
        params.passphrase = cleanPass;
      }
      return postForm<{ list?: RawFotoGetItem[] }>(baseUrl, '/webapi/entry.cgi', params);
    };

    try {
      let resp = await fetchMeta(activeFotoSid, Boolean(cleanPass));
      if (
        !resp.success &&
        resp.error?.code === 120 &&
        cleanPass &&
        extractSynologyErrorReason(resp.error?.errors)?.name === 'passphrase'
      ) {
        resp = await fetchMeta(activeFotoSid, false);
      }
      if (
        !resp.success &&
        isSynologySessionExpiredCode(resp.error?.code ?? -1) &&
        !fotoReloginAttempted &&
        deps.onSessionExpiredRelogin
      ) {
        fotoReloginAttempted = true;
        const newSid = await deps.onSessionExpiredRelogin();
        if (newSid) {
          activeFotoSid = newSid;
          refreshedSid = newSid;
          resp = await fetchMeta(activeFotoSid, Boolean(cleanPass));
        }
      }
      const list = resp.data?.list ?? [];
      if (resp.success && list.length > 0) {
        const nextFiles: SynologyGroupFileMember[] = [];
        for (const it of list) {
          if (typeof it.id !== 'number' || !it.filename || typeof it.filesize !== 'number') continue;
          nextFiles.push({
            id: it.id,
            filename: it.filename,
            filesize: it.filesize,
            rating: it.additional?.rating ?? 0,
            ...(typeof it.owner_user_id === 'number' ? { ownerUserId: it.owner_user_id } : {}),
          });
          if (typeof it.folder_id === 'number' && it.folder_id > 0) {
            hydratedFolderIdByAssetId.set(g.assetId, it.folder_id);
          }
        }
        if (nextFiles.length > 0) {
          hydratedFilesByAssetId.set(g.assetId, nextFiles);
        }
      }
    } catch {
      // 补齐失败交由后续精确文件门禁 fail closed 拦截
    }
  }

  let succeededCount = 0;
  let succeededFileCount = 0;
  let freedBytes = 0;
  let failedCount = 0;
  const succeededAssetIds: string[] = [];
  const failedGroups: CrossUserDeleteFailureItem[] = [];
  let aborted = false;

  const failAllRemaining = (reason: string, startIndex = 0) => {
    for (let i = startIndex; i < groups.length; i += 1) {
      const g = groups[i];
      failedCount += 1;
      failedGroups.push({ assetId: g.assetId, title: g.title, reason });
    }
  };

  try {
    await runFsSession(cfg, async ({ cfg: activeCfg, baseUrl: fsBaseUrl, sid: fsSid }) => {
      // 2) 探测 /homes 下其他成员的 Photos 个人空间根目录
      const homesResp = await postForm<{ files?: RawFsListFile[] }>(
        fsBaseUrl,
        '/webapi/entry.cgi',
        {
          api: 'SYNO.FileStation.List',
          version: '2',
          method: 'list',
          folder_path: '/homes',
          filetype: 'dir',
          limit: '500',
          [SID_PARAM]: fsSid,
        },
      );
      if (!homesResp.success) {
        const code = homesResp.error?.code ?? -1;
        throw makeApiError(
          code,
          mapHomesAccessErrorMessage(code, homesResp.error?.errors),
          homesResp.error?.errors,
        );
      }

      const excludedSelf =
        typeof deps.currentFotoUserId === 'number' && deps.currentFotoUserId > 0
          ? activeCfg.account
          : null;
      const userDirNames = (homesResp.data?.files ?? [])
        .filter((item) => item.isdir !== false && typeof item.name === 'string')
        .map((item) => item.name!.trim())
        .filter((name) => isValidHomesUserDirName(name, excludedSelf));

      const candidatePhotosRoots: string[] = [];
      let sawPermissionDenied = false;
      for (const username of userDirNames) {
        const photosRoot = `/homes/${username}/Photos`;
        const checkResp = await postForm<{ files?: RawFsListFile[] }>(
          fsBaseUrl,
          '/webapi/entry.cgi',
          {
            api: 'SYNO.FileStation.List',
            version: '2',
            method: 'list',
            folder_path: photosRoot,
            limit: '1',
            [SID_PARAM]: fsSid,
          },
        );
        if (checkResp.success) {
          candidatePhotosRoots.push(photosRoot);
        } else if (
          checkResp.error?.code === 105 ||
          checkResp.error?.code === 403 ||
          checkResp.error?.code === 407
        ) {
          sawPermissionDenied = true;
        }
      }

      if (candidatePhotosRoots.length === 0) {
        failAllRemaining(
          sawPermissionDenied
            ? '当前登录账号无 DSM /homes 管理员权限，请改用 administrators 组管理员账号登录'
            : '在 /homes 下未找到其他成员的个人空间 Photos 目录',
        );
        return;
      }

      const ownerUsernameByFotoUid = new Map<number, string>();
      const dirPathByOwnerAndFolder = new Map<string, string>();
      const dirListingCache = new Map<string, HomesFileCandidate[]>();

      const listDirFiles = async (dirPath: string): Promise<HomesFileCandidate[]> => {
        const cached = dirListingCache.get(dirPath);
        if (cached) return cached;
        const resp = await postForm<{ files?: RawFsListFile[] }>(
          fsBaseUrl,
          '/webapi/entry.cgi',
          {
            api: 'SYNO.FileStation.List',
            version: '2',
            method: 'list',
            folder_path: dirPath,
            additional: '["size","time","owner"]',
            limit: '1000',
            [SID_PARAM]: fsSid,
          },
        );
        if (!resp.success) return [];
        const mapped = mapRawFsFiles(resp.data?.files);
        dirListingCache.set(dirPath, mapped);
        return mapped;
      };

      const runSearchOnRoots = async (
        roots: readonly string[],
        filename: string,
        filesize: number,
      ): Promise<HomesFileCandidate[]> => {
        const execSingleStart = async (folderPathParam: string) =>
          postForm<{ taskid?: string }>(fsBaseUrl, '/webapi/entry.cgi', {
            api: 'SYNO.FileStation.Search',
            version: '2',
            method: 'start',
            folder_path: folderPathParam,
            pattern: filename,
            recursive: 'true',
            filetype: 'file',
            size_from: String(filesize),
            size_to: String(filesize),
            [SID_PARAM]: fsSid,
          });

        const taskIds: string[] = [];
        const batchStart = await execSingleStart(JSON.stringify(roots));
        if (batchStart.success && batchStart.data?.taskid) {
          taskIds.push(batchStart.data.taskid);
        } else if (
          (batchStart.error?.code === 400 || batchStart.error?.code === 120) &&
          roots.length >= 1
        ) {
          for (const root of roots) {
            const singleStart = await execSingleStart(root);
            if (singleStart.success && singleStart.data?.taskid) {
              taskIds.push(singleStart.data.taskid);
            }
          }
        }

        const collected: HomesFileCandidate[] = [];
        for (const taskId of taskIds) {
          let listUseJsonTaskId = false;
          try {
            const deadline = Date.now() + SEARCH_TIMEOUT_MS;
            while (Date.now() < deadline) {
              const listResp = await postForm<RawFsSearchListData>(
                fsBaseUrl,
                '/webapi/entry.cgi',
                {
                  api: 'SYNO.FileStation.Search',
                  version: '2',
                  method: 'list',
                  taskid: listUseJsonTaskId ? JSON.stringify(taskId) : taskId,
                  offset: '0',
                  limit: '200',
                  additional: '["size","time","owner"]',
                  [SID_PARAM]: fsSid,
                },
              );
              if (
                !listResp.success &&
                !listUseJsonTaskId &&
                (listResp.error?.code === 400 || listResp.error?.code === 120)
              ) {
                listUseJsonTaskId = true;
                continue;
              }
              if (!listResp.success) break;
              const rawFiles = listResp.data?.files ?? listResp.data?.items ?? [];
              if (listResp.data?.finished !== false) {
                collected.push(...mapRawFsFiles(rawFiles));
                break;
              }
              if (pollIntervalMs > 0) await sleep(pollIntervalMs);
            }
          } finally {
            await postForm<unknown>(fsBaseUrl, '/webapi/entry.cgi', {
              api: 'SYNO.FileStation.Search',
              version: '2',
              method: 'clean',
              taskid: listUseJsonTaskId ? JSON.stringify(taskId) : taskId,
              [SID_PARAM]: fsSid,
            }).catch(() => {});
          }
        }
        return collected;
      };

      const executeDeletePaths = async (
        paths: readonly string[],
      ): Promise<{ ok: true } | { ok: false; reason: string }> => {
        const pathJson = JSON.stringify(paths);
        const delResp = await postForm<unknown>(fsBaseUrl, '/webapi/entry.cgi', {
          api: 'SYNO.FileStation.Delete',
          version: '2',
          method: 'delete',
          path: pathJson,
          recursive: 'false',
          [SID_PARAM]: fsSid,
        });
        if (delResp.success) return { ok: true };

        const code = delResp.error?.code ?? -1;
        if (code !== 102 && code !== 103 && code !== 400) {
          return { ok: false, reason: mapHomesAccessErrorMessage(code, delResp.error?.errors) };
        }

        const startResp = await postForm<{ taskid?: string }>(
          fsBaseUrl,
          '/webapi/entry.cgi',
          {
            api: 'SYNO.FileStation.Delete',
            version: '2',
            method: 'start',
            path: pathJson,
            recursive: 'false',
            [SID_PARAM]: fsSid,
          },
        );
        if (!startResp.success || !startResp.data?.taskid) {
          const sCode = startResp.error?.code ?? code;
          return { ok: false, reason: mapHomesAccessErrorMessage(sCode, startResp.error?.errors) };
        }

        const taskId = startResp.data.taskid;
        let useJsonTaskId = false;
        const deadline = Date.now() + DELETE_TIMEOUT_MS;
        while (Date.now() < deadline) {
          const statusResp = await postForm<RawFsDeleteStatusData>(
            fsBaseUrl,
            '/webapi/entry.cgi',
            {
              api: 'SYNO.FileStation.Delete',
              version: '2',
              method: 'status',
              taskid: useJsonTaskId ? JSON.stringify(taskId) : taskId,
              [SID_PARAM]: fsSid,
            },
          );
          if (
            !statusResp.success &&
            !useJsonTaskId &&
            (statusResp.error?.code === 400 || statusResp.error?.code === 120)
          ) {
            useJsonTaskId = true;
            continue;
          }
          if (!statusResp.success) {
            const stCode = statusResp.error?.code ?? -1;
            return { ok: false, reason: mapHomesAccessErrorMessage(stCode, statusResp.error?.errors) };
          }
          if (statusResp.data?.finished === true) return { ok: true };
          if (pollIntervalMs > 0) await sleep(pollIntervalMs);
        }
        return { ok: false, reason: 'FileStation 删除任务超时，请稍后刷新核对' };
      };

      // 3) 逐组定位唯一文件并执行物理删除
      for (let idx = 0; idx < groups.length; idx += 1) {
        if (deps.abortSignal?.aborted) {
          aborted = true;
          break;
        }
        const g = groups[idx];
        deps.onProgress?.({ done: idx, total: groups.length, currentTitle: g.title });

        const effectiveFiles = hydratedFilesByAssetId.get(g.assetId) ?? g.files;
        const effectiveFolderId = hydratedFolderIdByAssetId.get(g.assetId) ?? g.asset.folderId;

        if (effectiveFiles.length === 0) {
          failedCount += 1;
          failedGroups.push({
            assetId: g.assetId,
            title: g.title,
            reason: '缺少精确原文件名或字节大小，已拒绝跨库物理删除',
          });
          continue;
        }

        const resolvedEntries: Array<{ path: string; username: string; parentDir: string }> = [];
        let groupResolveError: string | null = null;

        for (const f of effectiveFiles) {
          const ownerUid =
            typeof f.ownerUserId === 'number' && f.ownerUserId > 0
              ? Math.floor(f.ownerUserId)
              : typeof g.asset.ownerUserId === 'number' && g.asset.ownerUserId > 0
                ? Math.floor(g.asset.ownerUserId)
                : null;
          const boundUsername = ownerUid ? ownerUsernameByFotoUid.get(ownerUid) ?? null : null;
          const folderCacheKey =
            ownerUid && effectiveFolderId && effectiveFolderId > 0
              ? `${ownerUid}:${effectiveFolderId}`
              : null;

          let matched = null as ReturnType<typeof matchCrossUserPhysicalFile> | null;
          const cachedDir = folderCacheKey ? dirPathByOwnerAndFolder.get(folderCacheKey) : undefined;
          if (cachedDir) {
            const dirCandidates = await listDirFiles(cachedDir);
            const fastRes = matchCrossUserPhysicalFile(f, dirCandidates, { boundUsername });
            if (fastRes.ok) {
              matched = fastRes;
            }
          }

          if (!matched) {
            const searchRoots = boundUsername
              ? [`/homes/${boundUsername}/Photos`]
              : candidatePhotosRoots;
            const searchCandidates = await runSearchOnRoots(searchRoots, f.filename, f.filesize);
            matched = matchCrossUserPhysicalFile(f, searchCandidates, { boundUsername });
          }

          if (!matched.ok) {
            groupResolveError = matched.reason;
            break;
          }

          if (ownerUid) {
            ownerUsernameByFotoUid.set(ownerUid, matched.username);
            if (folderCacheKey) {
              dirPathByOwnerAndFolder.set(folderCacheKey, matched.parentDir);
            }
          }
          resolvedEntries.push({
            path: matched.match.path,
            username: matched.username,
            parentDir: matched.parentDir,
          });
        }

        if (groupResolveError) {
          failedCount += 1;
          failedGroups.push({ assetId: g.assetId, title: g.title, reason: groupResolveError });
          continue;
        }

        const validation = validateResolvedStemGroupPaths(resolvedEntries);
        if (!validation.ok) {
          failedCount += 1;
          failedGroups.push({ assetId: g.assetId, title: g.title, reason: validation.reason });
          continue;
        }

        const delResult = await executeDeletePaths(validation.paths);
        if (delResult.ok) {
          succeededCount += 1;
          succeededFileCount += effectiveFiles.length;
          const actualBytes = effectiveFiles.reduce(
            (acc, f) => acc + Math.max(0, f.filesize || 0),
            0,
          );
          freedBytes += actualBytes > 0 ? actualBytes : g.totalBytes;
          succeededAssetIds.push(g.assetId);
        } else {
          failedCount += 1;
          failedGroups.push({ assetId: g.assetId, title: g.title, reason: delResult.reason });
        }
      }
    });
  } catch (err) {
    const errCode = (err as { code?: number })?.code;
    const reason =
      typeof errCode === 'number'
        ? mapHomesAccessErrorMessage(errCode)
        : err instanceof Error
          ? err.message
          : String(err);
    failAllRemaining(reason, succeededCount + failedCount);
  }

  deps.onLog?.({
    groupCount: groups.length,
    succeededCount,
    failedCount,
    freedBytes,
    durationMs: Date.now() - startedAt,
    aborted,
  });

  return {
    succeededCount,
    succeededFileCount,
    freedBytes,
    failedCount,
    succeededAssetIds,
    failedGroups,
    refreshedSid,
    aborted,
  };
}
