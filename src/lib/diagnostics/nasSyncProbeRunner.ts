/**
 * NAS 同步与 DSM 星级过滤能力只读探测运行时。
 * 约束：
 * - 100% 只读：绝不修改/删除任何照片、星标、相册或线上同步分片；
 * - 严格脱敏：报告与日志中严禁写入 _sid、password、passphrase、OTP、真实 host/IP、QuickConnect ID 或文件名/路径明文；
 * - 自动落盘最新报告至 Paths.cache/app-logs/nas-sync-probe-latest.json，供本地调试/验收直接读取收口 TODO。
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Device from 'expo-device';
import { File } from 'expo-file-system';
import { Platform } from 'react-native';

import {
  buildNasPendingServerKey,
  hydratePhotoCullStorage,
} from '@/lib/photo-cull/cullPersistence';
import {
  NAS_SYNC_DEVICES_DIR,
  parseNasDeviceSyncShard,
  SYNC_DEVICE_IDENTITY_KEY,
  type NasDeviceSyncShard,
} from '@/lib/photo-cull/nasCullSync';
import {
  listNasPersonalAlbums,
  listNasPhotoFolders,
} from '@/lib/photo-cull/nasPhotosProvider';
import {
  downloadNasJsonFile,
  listNasDirectoryFiles,
} from '@/lib/synology/fileStationClient';
import {
  extractSynologyErrorReason,
  isSynologySessionExpiredCode,
} from '@/lib/synology/formEncoding';
import {
  buildNasBaseUrl,
  getStoredSid,
  loadNasConfig,
  postSynologyForm,
  SynologyApiError,
  trySilentRelogin,
  type NasServerConfig,
} from '@/lib/synology/nasKeychain';
import { flushAppLogsSync, getAppLogsDirectory, logActionEvent } from './appLogger';
import {
  countProbeStatuses,
  evaluateAlbumFilterCompatibility,
  evaluateUnratedCrossCheck,
  PROBE_STEP_CATALOG,
  sanitizeShortDeviceTag,
  summarizeRatingDistribution,
  type NasSyncProbeReport,
  type ProbeStepId,
  type ProbeStepResult,
} from './nasSyncProbeLogic';

const PROBE_REPORT_FILENAME = 'nas-sync-probe-latest.json';

const API_INFO_TARGETS = [
  'SYNO.API.Info',
  'SYNO.Foto.Browse.Item',
  'SYNO.FotoTeam.Browse.Item',
  'SYNO.Foto.Browse.Folder',
  'SYNO.FotoTeam.Browse.Folder',
  'SYNO.Foto.Browse.Album',
  'SYNO.Foto.Browse.ConditionAlbum',
  'SYNO.Foto.Search.Filter',
  'SYNO.FotoTeam.Search.Filter',
  'SYNO.Foto.Search.Search',
  'SYNO.FotoTeam.Search.Search',
  'SYNO.FileStation.List',
].join(',');

interface ApiVersionEntry {
  minVersion?: number;
  maxVersion?: number;
}

interface RawSynoItem {
  id?: number;
  rating?: number;
  time?: number;
  type?: string;
  folder_id?: number;
  owner_user_id?: number;
  additional?: {
    rating?: number;
  };
}

interface RawAlbumEntry {
  id: number;
  name?: string;
  item_count?: number;
  type?: string;
  shared?: boolean;
  condition?: unknown;
  passphrase?: string;
}

export interface ProbeExecutionContext {
  cfg: NasServerConfig;
  baseUrl: string;
  sid: string;
  apiInfo: Record<string, ApiVersionEntry> | null;
  personalTotalCount: number | null;
  personalRatedCount: number | null;
  firstAlbum: { id: number; itemCount: number; type?: string; shared?: boolean; hasPassphrase: boolean } | null;
}

export interface RunNasSyncProbeOptions {
  stepIds?: readonly ProbeStepId[];
  includeSharedSpace?: boolean;
  includeAlbumLimit500?: boolean;
  onStepUpdate?: (step: ProbeStepResult) => void;
}

function getStepMeta(id: ProbeStepId): { title: string } {
  return PROBE_STEP_CATALOG.find((s) => s.id === id) ?? { title: id };
}

function extractItemRating(item: RawSynoItem): number {
  const r = item.additional?.rating ?? item.rating ?? 0;
  return typeof r === 'number' && Number.isFinite(r) ? Math.floor(r) : 0;
}

function formatErrorInfo(err: unknown): { code?: number | string; detail: string } {
  if (err instanceof SynologyApiError) {
    const parsed = extractSynologyErrorReason(err.details);
    const suffix = parsed
      ? ` [${parsed.name ?? ''}${parsed.reason ? `: ${parsed.reason}` : ''}]`
      : '';
    return { code: err.code, detail: `${err.message}${suffix}`.trim() };
  }
  if (err && typeof err === 'object') {
    const e = err as { code?: number | string; message?: string };
    return { code: e.code, detail: e.message ? String(e.message) : String(err) };
  }
  return { detail: String(err) };
}

function pickPreferredVersion(
  apiInfo: Record<string, ApiVersionEntry> | null,
  apiName: string,
  preferred: number,
  fallback = 2,
): string {
  const entry = apiInfo?.[apiName];
  if (!entry || typeof entry.maxVersion !== 'number' || !Number.isFinite(entry.maxVersion)) {
    return String(fallback);
  }
  const minV = Math.max(1, Math.floor(entry.minVersion ?? 1));
  const maxV = Math.max(minV, Math.floor(entry.maxVersion));
  return String(Math.min(maxV, Math.max(minV, preferred)));
}

function formatSessionSummaryForLog(
  session: NasDeviceSyncShard['lastNasSession'] | undefined | null,
): Record<string, unknown> | null {
  if (!session) return null;
  return {
    source: session.source,
    scope: session.scope,
    nasSpace: session.nasSpace,
    nasBrowseMode: session.nasBrowseMode,
    nasRatingFilter: session.nasRatingFilter,
    hasNasFolder: Boolean(session.nasFolder?.path),
    nasFolderDepth: session.nasFolder?.path
      ? session.nasFolder.path.split('/').filter(Boolean).length
      : 0,
    hasNasFolderId: typeof session.nasFolder?.id === 'number',
    hasNasAlbum: Boolean(session.nasAlbum),
    nasAlbumId: session.nasAlbum?.id ?? null,
    nasAlbumType: session.nasAlbum?.type ?? null,
    hasActivePresetId: Boolean(session.activePresetId),
  };
}

function getLatestReportedFile(): File | null {
  if (Platform.OS === 'web') return null;
  try {
    return new File(getAppLogsDirectory(), PROBE_REPORT_FILENAME);
  } catch {
    return null;
  }
}

export function loadLastNasSyncProbeReport(): NasSyncProbeReport | null {
  const file = getLatestReportedFile();
  if (!file || !file.exists) return null;
  try {
    const raw = file.textSync();
    const parsed = JSON.parse(raw) as NasSyncProbeReport;
    if (parsed && parsed.schemaVersion === 1 && Array.isArray(parsed.steps)) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

export function saveNasSyncProbeReport(report: NasSyncProbeReport): string | null {
  const file = getLatestReportedFile();
  if (!file) return null;
  try {
    if (!file.exists) {
      file.create({ intermediates: true, overwrite: true });
    }
    file.write(JSON.stringify(report, null, 2));
    return file.uri;
  } catch {
    return null;
  }
}

export function clearLastNasSyncProbeReport(): void {
  const file = getLatestReportedFile();
  if (!file || !file.exists) return;
  try {
    file.delete();
  } catch {
    // 忽略删除异常
  }
}

async function callSyno<T>(
  ctx: ProbeExecutionContext,
  params: Record<string, string>,
): Promise<{
  success: boolean;
  data?: T;
  error?: { code?: number; errors?: unknown };
  durationMs: number;
  versionUsed: string;
}> {
  const startedAt = Date.now();
  const payload = { ...params, _sid: ctx.sid };
  let resp = await postSynologyForm<T>(ctx.baseUrl, '/webapi/entry.cgi', payload);
  if (!resp.success && isSynologySessionExpiredCode(resp.error?.code ?? -1)) {
    const relogin = await trySilentRelogin(ctx.cfg, 'Foto');
    if (relogin.ok) {
      ctx.sid = relogin.sid;
      resp = await postSynologyForm<T>(ctx.baseUrl, '/webapi/entry.cgi', {
        ...params,
        _sid: ctx.sid,
      });
    }
  }
  return {
    ...resp,
    durationMs: Date.now() - startedAt,
    versionUsed: params.version ?? '1',
  };
}

function summarizeApiError(res: { error?: { code?: number; errors?: unknown } }): {
  code?: number;
  detail: string;
} {
  const code = res.error?.code;
  const parsed = extractSynologyErrorReason(res.error?.errors);
  if (parsed?.name || parsed?.reason) {
    return {
      code,
      detail: `${parsed.name ?? ''}${parsed.reason ? `: ${parsed.reason}` : ''}`.trim(),
    };
  }
  return { code, detail: code !== undefined ? `DSM code ${code}` : '未知错误' };
}

async function ensureProbeContext(): Promise<{
  ctx: ProbeExecutionContext | null;
  cfg: NasServerConfig;
  hasFotoSession: boolean;
}> {
  const cfg = await loadNasConfig();
  let sid = await getStoredSid('Foto');
  if (!cfg.host.trim()) {
    return { ctx: null, cfg, hasFotoSession: false };
  }
  if (!sid) {
    const relogin = await trySilentRelogin(cfg, 'Foto');
    if (relogin.ok) {
      sid = relogin.sid;
    }
  }
  if (!sid) {
    return { ctx: null, cfg, hasFotoSession: false };
  }
  const ctx: ProbeExecutionContext = {
    cfg,
    baseUrl: buildNasBaseUrl(cfg),
    sid,
    apiInfo: null,
    personalTotalCount: null,
    personalRatedCount: null,
    firstAlbum: null,
  };
  return { ctx, cfg, hasFotoSession: true };
}

async function runP1ApiInfo(ctx: ProbeExecutionContext): Promise<ProbeStepResult> {
  const startedAt = Date.now();
  const res = await postSynologyForm<Record<string, ApiVersionEntry>>(
    ctx.baseUrl,
    '/webapi/entry.cgi',
    {
      api: 'SYNO.API.Info',
      version: '1',
      method: 'query',
      query: API_INFO_TARGETS,
    },
  );
  if (!res.success || !res.data) {
    const err = summarizeApiError(res);
    return {
      id: 'P1_api_info',
      title: getStepMeta('P1_api_info').title,
      status: 'fail',
      summary: `SYNO.API.Info 查询失败 (${err.code ?? '?'})`,
      durationMs: Date.now() - startedAt,
      errorCode: err.code,
      errorDetail: err.detail,
      details: {},
    };
  }
  ctx.apiInfo = res.data;
  const versions: Record<string, string> = {};
  for (const key of API_INFO_TARGETS.split(',')) {
    const info = res.data[key];
    versions[key] = info ? `${info.minVersion ?? '?'}..${info.maxVersion ?? '?'}` : 'MISSING';
  }
  const browseMax = res.data['SYNO.Foto.Browse.Item']?.maxVersion ?? 0;
  const teamBrowseMax = res.data['SYNO.FotoTeam.Browse.Item']?.maxVersion ?? 0;
  return {
    id: 'P1_api_info',
    title: getStepMeta('P1_api_info').title,
    status: browseMax >= 2 ? 'pass' : 'warn',
    summary: `Personal Browse.Item maxV=${browseMax} · Shared maxV=${teamBrowseMax}`,
    durationMs: Date.now() - startedAt,
    details: { versions },
  };
}

async function ensureApiInfo(ctx: ProbeExecutionContext): Promise<void> {
  if (ctx.apiInfo) return;
  await runP1ApiInfo(ctx);
}

async function runP2PersonalRatedFilter(ctx: ProbeExecutionContext): Promise<ProbeStepResult> {
  const startedAt = Date.now();
  await ensureApiInfo(ctx);
  const vList = pickPreferredVersion(ctx.apiInfo, 'SYNO.Foto.Browse.Item', 2, 2);

  const totalResp = await callSyno<{ count?: number }>(ctx, {
    api: 'SYNO.Foto.Browse.Item',
    version: '1',
    method: 'count',
  });
  const totalCount =
    totalResp.success && typeof totalResp.data?.count === 'number'
      ? totalResp.data.count
      : null;
  ctx.personalTotalCount = totalCount;

  const probeCases = [
    { label: 'rating_1', rating: [1] },
    { label: 'rating_1_to_5', rating: [1, 2, 3, 4, 5] },
    { label: 'rating_3_to_5', rating: [3, 4, 5] },
  ];

  const caseResults: Record<string, unknown> = {};
  let anyUnsupported = false;
  let anyMismatch = false;
  let anyFail = false;

  for (const c of probeCases) {
    const ratingJson = JSON.stringify(c.rating);
    const [countRes, listRes] = await Promise.all([
      callSyno<{ count?: number }>(ctx, {
        api: 'SYNO.Foto.Browse.Item',
        version: vList,
        method: 'count_with_filter',
        rating: ratingJson,
      }),
      callSyno<{ list?: RawSynoItem[] }>(ctx, {
        api: 'SYNO.Foto.Browse.Item',
        version: vList,
        method: 'list_with_filter',
        rating: ratingJson,
        offset: '0',
        limit: '25',
        sort_by: 'takentime',
        sort_direction: 'desc',
        additional: '["rating"]',
      }),
    ]);

    if (!listRes.success) {
      const err = summarizeApiError(listRes);
      if (err.code === 103 || err.code === 104) anyUnsupported = true;
      else anyFail = true;
      caseResults[c.label] = {
        ok: false,
        countOk: countRes.success,
        countError: countRes.success ? null : summarizeApiError(countRes),
        listError: err,
        version: vList,
      };
      continue;
    }

    const items = listRes.data?.list ?? [];
    const dist = summarizeRatingDistribution(items.map(extractItemRating));
    const mismatch = dist.mismatchAgainst(c.rating);
    if (mismatch > 0) anyMismatch = true;
    const countVal =
      countRes.success && typeof countRes.data?.count === 'number'
        ? countRes.data.count
        : null;
    if (c.label === 'rating_1_to_5') {
      ctx.personalRatedCount = countVal;
    }
    const times = items.map((it) => it.time ?? 0).filter((t) => t > 0);
    const isDescSorted = times.every((t, idx) => idx === 0 || times[idx - 1] >= t);

    caseResults[c.label] = {
      ok: true,
      version: vList,
      count: countVal,
      sampleLen: items.length,
      byStar: dist.byStar,
      mismatchCount: mismatch,
      isDescSorted,
      listMs: listRes.durationMs,
      countMs: countRes.durationMs,
    };
  }

  let status: ProbeStepResult['status'] = 'pass';
  let summary = `个人空间已标星服务端过滤可用（总 ${totalCount ?? '?'} · 已标 ${ctx.personalRatedCount ?? '?'}）`;
  if (anyUnsupported && !ctx.personalRatedCount) {
    status = 'unsupported';
    summary = 'DSM 拒绝 list_with_filter（错误码 103/104）';
  } else if (anyFail) {
    status = 'fail';
    summary = '部分已标星过滤请求失败，详见 JSON';
  } else if (anyMismatch) {
    status = 'warn';
    summary = '接口成功但返回条目星级与过滤条件不完全一致';
  }

  return {
    id: 'P2_personal_rated_filter',
    title: getStepMeta('P2_personal_rated_filter').title,
    status,
    summary,
    durationMs: Date.now() - startedAt,
    details: {
      totalCount,
      versionUsed: vList,
      cases: caseResults,
    },
  };
}

async function runP3PersonalUnratedFilter(ctx: ProbeExecutionContext): Promise<ProbeStepResult> {
  const startedAt = Date.now();
  await ensureApiInfo(ctx);
  const vList = pickPreferredVersion(ctx.apiInfo, 'SYNO.Foto.Browse.Item', 2, 2);

  if (ctx.personalTotalCount === null) {
    const t = await callSyno<{ count?: number }>(ctx, {
      api: 'SYNO.Foto.Browse.Item',
      version: '1',
      method: 'count',
    });
    ctx.personalTotalCount =
      t.success && typeof t.data?.count === 'number' ? t.data.count : null;
  }
  if (ctx.personalRatedCount === null) {
    const r = await callSyno<{ count?: number }>(ctx, {
      api: 'SYNO.Foto.Browse.Item',
      version: vList,
      method: 'count_with_filter',
      rating: '[1,2,3,4,5]',
    });
    ctx.personalRatedCount =
      r.success && typeof r.data?.count === 'number' ? r.data.count : null;
  }

  const [countRes, listRes] = await Promise.all([
    callSyno<{ count?: number }>(ctx, {
      api: 'SYNO.Foto.Browse.Item',
      version: vList,
      method: 'count_with_filter',
      rating: '[0]',
    }),
    callSyno<{ list?: RawSynoItem[] }>(ctx, {
      api: 'SYNO.Foto.Browse.Item',
      version: vList,
      method: 'list_with_filter',
      rating: '[0]',
      offset: '0',
      limit: '25',
      sort_by: 'takentime',
      sort_direction: 'desc',
      additional: '["rating"]',
    }),
  ]);

  if (!listRes.success || !countRes.success) {
    const err = summarizeApiError(!listRes.success ? listRes : countRes);
    return {
      id: 'P3_personal_unrated_filter',
      title: getStepMeta('P3_personal_unrated_filter').title,
      status: err.code === 103 || err.code === 104 || err.code === 120 ? 'unsupported' : 'fail',
      summary: `rating=[0] 不被服务端接受 (code=${err.code ?? '?'})`,
      durationMs: Date.now() - startedAt,
      errorCode: err.code,
      errorDetail: err.detail,
      details: {
        versionUsed: vList,
        totalCount: ctx.personalTotalCount,
        ratedCount: ctx.personalRatedCount,
        countError: countRes.success ? null : summarizeApiError(countRes),
        listError: listRes.success ? null : summarizeApiError(listRes),
      },
    };
  }

  const items = listRes.data?.list ?? [];
  const returnedRatings = items.map(extractItemRating);
  const unratedCount = typeof countRes.data?.count === 'number' ? countRes.data.count : 0;
  const dist = summarizeRatingDistribution(returnedRatings);
  const check =
    ctx.personalTotalCount !== null && ctx.personalRatedCount !== null
      ? evaluateUnratedCrossCheck({
          totalCount: ctx.personalTotalCount,
          ratedCount: ctx.personalRatedCount,
          unratedCount,
          returnedRatings,
        })
      : null;

  const status: ProbeStepResult['status'] = check
    ? check.exactMatch
      ? 'pass'
      : 'warn'
    : dist.mismatchAgainst([0]) === 0
      ? 'pass'
      : 'warn';

  return {
    id: 'P3_personal_unrated_filter',
    title: getStepMeta('P3_personal_unrated_filter').title,
    status,
    summary: check
      ? check.exactMatch
        ? `rating=[0] 精确可用！total=${check.totalCount} - rated=${check.ratedCount} = unrated=${check.unratedCount}`
        : `rating=[0] 存在偏差 delta=${check.delta}，抽样非零=${!check.allReturnedItemsZero}`
      : `rating=[0] 返回 count=${unratedCount}，抽样 ${items.length} 条`,
    durationMs: Date.now() - startedAt,
    details: {
      versionUsed: vList,
      unratedCount,
      sampleLen: items.length,
      byStar: dist.byStar,
      crossCheck: check,
      listMs: listRes.durationMs,
      countMs: countRes.durationMs,
    },
  };
}

async function runP4PersonalFolderFilter(ctx: ProbeExecutionContext): Promise<ProbeStepResult> {
  const startedAt = Date.now();
  await ensureApiInfo(ctx);
  const vList = pickPreferredVersion(ctx.apiInfo, 'SYNO.Foto.Browse.Item', 2, 2);

  let targetFolderId: number | null = null;
  let targetFolderBaseCount: number | null = null;
  let targetFolderHasRated = false;
  let fallbackFolderId: number | null = null;
  let fallbackFolderBaseCount: number | null = null;
  let scannedCount = 0;
  try {
    const inspectCandidateFolder = async (fid: number): Promise<boolean> => {
      if (scannedCount >= 40) return false;
      scannedCount += 1;
      const c = await callSyno<{ count?: number }>(ctx, {
        api: 'SYNO.Foto.Browse.Item',
        version: '1',
        method: 'count',
        folder_id: String(fid),
      });
      if (!c.success || typeof c.data?.count !== 'number' || c.data.count <= 0) {
        return false;
      }
      if (fallbackFolderId === null) {
        fallbackFolderId = fid;
        fallbackFolderBaseCount = c.data.count;
      }
      const rc = await callSyno<{ count?: number }>(ctx, {
        api: 'SYNO.Foto.Browse.Item',
        version: vList,
        method: 'count_with_filter',
        folder: JSON.stringify([fid]),
        rating: '[1,2,3,4,5]',
      });
      if (rc.success && typeof rc.data?.count === 'number' && rc.data.count > 0) {
        targetFolderId = fid;
        targetFolderBaseCount = c.data.count;
        targetFolderHasRated = true;
        return true;
      }
      return false;
    };

    const rootFolders = await listNasPhotoFolders(ctx.cfg, ctx.sid, {
      space: 'personal',
      parentId: 0,
      limit: 30,
    });
    for (const folder of rootFolders) {
      if (await inspectCandidateFolder(folder.id)) break;
      const sub = await listNasPhotoFolders(ctx.cfg, ctx.sid, {
        space: 'personal',
        parentId: folder.id,
        limit: 15,
      });
      for (const child of sub) {
        if (await inspectCandidateFolder(child.id)) break;
        const grand = await listNasPhotoFolders(ctx.cfg, ctx.sid, {
          space: 'personal',
          parentId: child.id,
          limit: 10,
        });
        for (const leaf of grand) {
          if (await inspectCandidateFolder(leaf.id)) break;
        }
        if (targetFolderId !== null) break;
      }
      if (targetFolderId !== null) break;
    }
    if (targetFolderId === null && fallbackFolderId !== null) {
      targetFolderId = fallbackFolderId;
      targetFolderBaseCount = fallbackFolderBaseCount;
    }
  } catch (err) {
    const info = formatErrorInfo(err);
    return {
      id: 'P4_personal_folder_filter',
      title: getStepMeta('P4_personal_folder_filter').title,
      status: 'fail',
      summary: `枚举个人目录失败：${info.detail}`,
      durationMs: Date.now() - startedAt,
      errorCode: info.code,
      errorDetail: info.detail,
      details: {},
    };
  }

  if (targetFolderId === null) {
    return {
      id: 'P4_personal_folder_filter',
      title: getStepMeta('P4_personal_folder_filter').title,
      status: 'skipped',
      summary: '个人空间未找到直接包含文件的样本目录（前 3 层）',
      durationMs: Date.now() - startedAt,
      details: { scannedCount },
    };
  }

  const folderJson = JSON.stringify([targetFolderId]);
  const [filterAllCount, ratedCount, unratedCount, ratedSample] = await Promise.all([
    callSyno<{ count?: number }>(ctx, {
      api: 'SYNO.Foto.Browse.Item',
      version: vList,
      method: 'count_with_filter',
      folder: folderJson,
    }),
    callSyno<{ count?: number }>(ctx, {
      api: 'SYNO.Foto.Browse.Item',
      version: vList,
      method: 'count_with_filter',
      folder: folderJson,
      rating: '[1,2,3,4,5]',
    }),
    callSyno<{ count?: number }>(ctx, {
      api: 'SYNO.Foto.Browse.Item',
      version: vList,
      method: 'count_with_filter',
      folder: folderJson,
      rating: '[0]',
    }),
    callSyno<{ list?: RawSynoItem[] }>(ctx, {
      api: 'SYNO.Foto.Browse.Item',
      version: vList,
      method: 'list_with_filter',
      folder: folderJson,
      rating: '[1,2,3,4,5]',
      offset: '0',
      limit: '25',
      additional: '["rating"]',
    }),
  ]);

  const filterAllVal =
    filterAllCount.success && typeof filterAllCount.data?.count === 'number'
      ? filterAllCount.data.count
      : null;
  const ratedVal =
    ratedCount.success && typeof ratedCount.data?.count === 'number'
      ? ratedCount.data.count
      : null;
  const unratedVal =
    unratedCount.success && typeof unratedCount.data?.count === 'number'
      ? unratedCount.data.count
      : null;
  const sampleItems = ratedSample.data?.list ?? [];
  const sampleDist = summarizeRatingDistribution(sampleItems.map(extractItemRating));
  const allMatchFolder = sampleItems.every(
    (it) => it.folder_id === undefined || it.folder_id === targetFolderId,
  );
  const allRatedValid = sampleDist.mismatchAgainst([1, 2, 3, 4, 5]) === 0;
  const baseMatches = filterAllVal !== null && filterAllVal === targetFolderBaseCount;
  const sumMatches =
    ratedVal !== null &&
    unratedVal !== null &&
    targetFolderBaseCount !== null &&
    ratedVal + unratedVal === targetFolderBaseCount;

  const status: ProbeStepResult['status'] = !ratedSample.success
    ? 'fail'
    : baseMatches && allMatchFolder && allRatedValid && sumMatches
      ? 'pass'
      : 'warn';

  return {
    id: 'P4_personal_folder_filter',
    title: getStepMeta('P4_personal_folder_filter').title,
    status,
    summary: `folder=[${targetFolderId}] 原数=${targetFolderBaseCount} · filter全=${filterAllVal ?? '?'} · 已标=${ratedVal ?? '?'} · 0★=${unratedVal ?? '?'} · 含标星样本=${targetFolderHasRated}`,
    durationMs: Date.now() - startedAt,
    details: {
      folderId: targetFolderId,
      scannedCount,
      foundRatedFolder: targetFolderHasRated,
      baseCount: targetFolderBaseCount,
      filterAllCount: filterAllVal,
      ratedCount: ratedVal,
      unratedCount: unratedVal,
      ratedSampleLen: sampleItems.length,
      allMatchFolder,
      allRatedValid,
      baseMatches,
      sumMatches,
      ratedSampleByStar: sampleDist.byStar,
    },
  };
}

async function runP5SharedSpaceFilter(
  ctx: ProbeExecutionContext,
  enabled: boolean,
): Promise<ProbeStepResult> {
  const startedAt = Date.now();
  if (!enabled) {
    return {
      id: 'P5_shared_space_filter',
      title: getStepMeta('P5_shared_space_filter').title,
      status: 'skipped',
      summary: '用户已关闭共享空间探测开关',
      durationMs: 0,
      details: {},
    };
  }
  await ensureApiInfo(ctx);
  const vList = pickPreferredVersion(ctx.apiInfo, 'SYNO.FotoTeam.Browse.Item', 2, 2);

  const rootCountRes = await callSyno<{ count?: number }>(ctx, {
    api: 'SYNO.FotoTeam.Browse.Item',
    version: '1',
    method: 'count',
  });
  let scopeLabel = 'shared_root';
  let folderId: number | null = null;
  let baseCount: number | null =
    rootCountRes.success && typeof rootCountRes.data?.count === 'number'
      ? rootCountRes.data.count
      : null;

  if (!rootCountRes.success) {
    scopeLabel = 'shared_subfolder_fallback';
    try {
      const topFolders = await listNasPhotoFolders(ctx.cfg, ctx.sid, {
        space: 'shared',
        parentId: 0,
        limit: 20,
      });
      for (const f of topFolders) {
        const fc = await callSyno<{ count?: number }>(ctx, {
          api: 'SYNO.FotoTeam.Browse.Item',
          version: '1',
          method: 'count',
          folder_id: String(f.id),
        });
        if (fc.success && typeof fc.data?.count === 'number' && fc.data.count > 0) {
          folderId = f.id;
          baseCount = fc.data.count;
          break;
        }
      }
    } catch (err) {
      const info = formatErrorInfo(err);
      return {
        id: 'P5_shared_space_filter',
        title: getStepMeta('P5_shared_space_filter').title,
        status: info.code === 801 || info.code === 803 ? 'unsupported' : 'fail',
        summary: `共享空间不可访问：${info.detail}`,
        durationMs: Date.now() - startedAt,
        errorCode: info.code,
        errorDetail: info.detail,
        details: {
          rootCountError: summarizeApiError(rootCountRes),
        },
      };
    }
  }

  const baseFilter: Record<string, string> =
    folderId !== null ? { folder: JSON.stringify([folderId]) } : {};

  const [ratedCount, unratedCount, ratedSample] = await Promise.all([
    callSyno<{ count?: number }>(ctx, {
      api: 'SYNO.FotoTeam.Browse.Item',
      version: vList,
      method: 'count_with_filter',
      ...baseFilter,
      rating: '[1,2,3,4,5]',
    }),
    callSyno<{ count?: number }>(ctx, {
      api: 'SYNO.FotoTeam.Browse.Item',
      version: vList,
      method: 'count_with_filter',
      ...baseFilter,
      rating: '[0]',
    }),
    callSyno<{ list?: RawSynoItem[] }>(ctx, {
      api: 'SYNO.FotoTeam.Browse.Item',
      version: vList,
      method: 'list_with_filter',
      ...baseFilter,
      rating: '[1,2,3,4,5]',
      offset: '0',
      limit: '20',
      additional: '["rating"]',
    }),
  ]);

  const ratedVal =
    ratedCount.success && typeof ratedCount.data?.count === 'number'
      ? ratedCount.data.count
      : null;
  const unratedVal =
    unratedCount.success && typeof unratedCount.data?.count === 'number'
      ? unratedCount.data.count
      : null;

  return {
    id: 'P5_shared_space_filter',
    title: getStepMeta('P5_shared_space_filter').title,
    status: ratedSample.success ? 'pass' : 'fail',
    summary: ratedSample.success
      ? `共享空间(${scopeLabel}) 原数=${baseCount ?? '?'} · 已标=${ratedVal ?? '?'} · 0★=${unratedVal ?? '不支持'}`
      : `共享空间 list_with_filter 失败`,
    durationMs: Date.now() - startedAt,
    errorCode: ratedSample.success ? undefined : summarizeApiError(ratedSample).code,
    errorDetail: ratedSample.success ? undefined : summarizeApiError(ratedSample).detail,
    details: {
      scopeLabel,
      versionUsed: vList,
      folderId,
      rootCountOk: rootCountRes.success,
      rootCountError: rootCountRes.success ? null : summarizeApiError(rootCountRes),
      baseCount,
      ratedCount: ratedVal,
      unratedCount: unratedVal,
      unratedOk: unratedCount.success,
      unratedError: unratedCount.success ? null : summarizeApiError(unratedCount),
      ratedSampleLen: ratedSample.data?.list?.length ?? 0,
      ratedSampleByStar: summarizeRatingDistribution(
        (ratedSample.data?.list ?? []).map(extractItemRating),
      ).byStar,
    },
  };
}

async function ensureFirstAlbum(ctx: ProbeExecutionContext): Promise<void> {
  if (ctx.firstAlbum) return;
  try {
    const albums = await listNasPersonalAlbums(ctx.cfg, ctx.sid, { offset: 0, limit: 50 });
    const sorted = [...albums]
      .filter((a) => a.itemCount > 0)
      .sort((a, b) => b.itemCount - a.itemCount);
    const pick = sorted[0] ?? albums[0];
    if (pick) {
      ctx.firstAlbum = {
        id: pick.id,
        itemCount: pick.itemCount,
        type: pick.type,
        shared: pick.shared,
        hasPassphrase: Boolean(pick.passphrase),
      };
    }
  } catch {
    ctx.firstAlbum = null;
  }
}

async function runP6AlbumFilterCompat(ctx: ProbeExecutionContext): Promise<ProbeStepResult> {
  const startedAt = Date.now();
  await ensureApiInfo(ctx);
  const vList = pickPreferredVersion(ctx.apiInfo, 'SYNO.Foto.Browse.Item', 2, 2);
  const vBrowse = pickPreferredVersion(ctx.apiInfo, 'SYNO.Foto.Browse.Item', 4, 2);

  let albums: { id: number; itemCount: number; type?: string; shared?: boolean; hasPassphrase: boolean }[] = [];
  try {
    const rawAlbums = await listNasPersonalAlbums(ctx.cfg, ctx.sid, { offset: 0, limit: 100 });
    albums = rawAlbums
      .filter((a) => a.itemCount > 0)
      .sort((a, b) => b.itemCount - a.itemCount)
      .map((a) => ({
        id: a.id,
        itemCount: a.itemCount,
        type: a.type,
        shared: a.shared,
        hasPassphrase: Boolean(a.passphrase),
      }));
  } catch (err) {
    const info = formatErrorInfo(err);
    return {
      id: 'P6_album_filter_compat',
      title: getStepMeta('P6_album_filter_compat').title,
      status: 'fail',
      summary: `获取相册列表失败：${info.detail}`,
      durationMs: Date.now() - startedAt,
      errorCode: info.code,
      errorDetail: info.detail,
      details: {},
    };
  }

  if (albums.length === 0) {
    return {
      id: 'P6_album_filter_compat',
      title: getStepMeta('P6_album_filter_compat').title,
      status: 'skipped',
      summary: '个人空间暂无非空相册，无法实测 album_id 兼容性',
      durationMs: Date.now() - startedAt,
      details: {},
    };
  }

  const largestCond = albums.find((a) => a.type === 'condition') ?? null;
  const largestNormal = albums.find((a) => a.type === 'normal') ?? null;
  const targets = [largestCond, largestNormal].filter(
    (a): a is NonNullable<typeof a> => a !== null,
  );
  if (targets.length === 0) targets.push(albums[0]);

  if (ctx.personalRatedCount === null) {
    const g = await callSyno<{ count?: number }>(ctx, {
      api: 'SYNO.Foto.Browse.Item',
      version: vList,
      method: 'count_with_filter',
      rating: '[1,2,3,4,5]',
    });
    ctx.personalRatedCount =
      g.success && typeof g.data?.count === 'number' ? g.data.count : null;
  }

  // 取全局已标星样本 ID（前 50），用于判断返回项是否与全库重合（被忽略）
  const globalSampleRes = await callSyno<{ list?: RawSynoItem[] }>(ctx, {
    api: 'SYNO.Foto.Browse.Item',
    version: vList,
    method: 'list_with_filter',
    rating: '[1,2,3,4,5]',
    offset: '0',
    limit: '50',
    sort_by: 'takentime',
    sort_direction: 'desc',
    additional: '["rating"]',
  });
  const globalSampleIds = new Set(
    (globalSampleRes.data?.list ?? []).map((it) => it.id).filter((id): id is number => typeof id === 'number'),
  );

  const probeOneAlbum = async (album: typeof albums[number]) => {
    const aid = String(album.id);
    const [
      baseAlbumCount,
      filterNoRatingCount,
      filterRatedCount,
      filterUnratedCount,
      filterArrayAlbumCount,
      filterRatedList,
      browseDescSample,
    ] = await Promise.all([
      callSyno<{ count?: number }>(ctx, {
        api: 'SYNO.Foto.Browse.Item',
        version: '1',
        method: 'count',
        album_id: aid,
      }),
      callSyno<{ count?: number }>(ctx, {
        api: 'SYNO.Foto.Browse.Item',
        version: vList,
        method: 'count_with_filter',
        album_id: aid,
      }),
      callSyno<{ count?: number }>(ctx, {
        api: 'SYNO.Foto.Browse.Item',
        version: vList,
        method: 'count_with_filter',
        album_id: aid,
        rating: '[1,2,3,4,5]',
      }),
      callSyno<{ count?: number }>(ctx, {
        api: 'SYNO.Foto.Browse.Item',
        version: vList,
        method: 'count_with_filter',
        album_id: aid,
        rating: '[0]',
      }),
      callSyno<{ count?: number }>(ctx, {
        api: 'SYNO.Foto.Browse.Item',
        version: vList,
        method: 'count_with_filter',
        album: JSON.stringify([album.id]),
        rating: '[1,2,3,4,5]',
      }),
      callSyno<{ list?: RawSynoItem[] }>(ctx, {
        api: 'SYNO.Foto.Browse.Item',
        version: vList,
        method: 'list_with_filter',
        album_id: aid,
        rating: '[1,2,3,4,5]',
        offset: '0',
        limit: '30',
        sort_by: 'takentime',
        sort_direction: 'desc',
        additional: '["rating"]',
      }),
      callSyno<{ list?: RawSynoItem[] }>(ctx, {
        api: 'SYNO.Foto.Browse.Item',
        version: vBrowse,
        method: 'list',
        album_id: aid,
        offset: '0',
        limit: '500',
        sort_by: 'takentime',
        sort_direction: 'desc',
        additional: '["rating"]',
      }),
    ]);

    const ratedItems = filterRatedList.data?.list ?? [];
    const ratedIds = ratedItems.map((it) => it.id).filter((id): id is number => typeof id === 'number');
    const uniqueRatedIds = new Set(ratedIds);
    const browseIds = new Set(
      (browseDescSample.data?.list ?? [])
        .map((it) => it.id)
        .filter((id): id is number => typeof id === 'number'),
    );
    const ownerZeroCount = ratedItems.filter((it) => it.owner_user_id === 0).length;
    const ownerNonZeroCount = ratedItems.filter(
      (it) => typeof it.owner_user_id === 'number' && it.owner_user_id > 0,
    ).length;
    const uniqueFolderIds = new Set(
      ratedItems.map((it) => it.folder_id).filter((id): id is number => typeof id === 'number'),
    );
    const inGlobalTop50 = ratedIds.filter((id) => globalSampleIds.has(id)).length;
    const inBrowseTop500 = ratedIds.filter((id) => browseIds.has(id)).length;
    const ratedProbeCount =
      filterRatedCount.success && typeof filterRatedCount.data?.count === 'number'
        ? filterRatedCount.data.count
        : null;
    const compat = evaluateAlbumFilterCompatibility({
      albumItemCount: album.itemCount,
      globalRatedCount: ctx.personalRatedCount,
      success: filterRatedCount.success || filterRatedList.success,
      albumProbeCount: ratedProbeCount,
      sampleItemCount: ratedItems.length,
      errorCode: !filterRatedCount.success
        ? filterRatedCount.error?.code
        : filterRatedList.error?.code,
    });

    return {
      album,
      baseAlbumCount: baseAlbumCount.success ? baseAlbumCount.data?.count ?? null : summarizeApiError(baseAlbumCount),
      filterNoRatingCount: filterNoRatingCount.success
        ? filterNoRatingCount.data?.count ?? null
        : summarizeApiError(filterNoRatingCount),
      filterRatedCount: filterRatedCount.success
        ? filterRatedCount.data?.count ?? null
        : summarizeApiError(filterRatedCount),
      filterUnratedCount: filterUnratedCount.success
        ? filterUnratedCount.data?.count ?? null
        : summarizeApiError(filterUnratedCount),
      filterArrayAlbumCount: filterArrayAlbumCount.success
        ? filterArrayAlbumCount.data?.count ?? null
        : summarizeApiError(filterArrayAlbumCount),
      sampleStats: {
        len: ratedItems.length,
        uniqueIds: uniqueRatedIds.size,
        ownerZeroCount,
        ownerNonZeroCount,
        uniqueFolderCount: uniqueFolderIds.size,
        inGlobalTop50,
        inBrowseTop500,
        byStar: summarizeRatingDistribution(ratedItems.map(extractItemRating)).byStar,
      },
      compat,
    };
  };

  const results = [];
  for (const t of targets) {
    results.push(await probeOneAlbum(t));
  }

  return {
    id: 'P6_album_filter_compat',
    title: getStepMeta('P6_album_filter_compat').title,
    status: results.some((r) => r.compat.verdict === 'inconclusive' || r.compat.verdict === 'silently_ignored_global')
      ? 'warn'
      : 'pass',
    summary: `已深度对比 ${results.length} 个相册（含 condition/normal，全库已标=${ctx.personalRatedCount ?? '?'}）`,
    durationMs: Date.now() - startedAt,
    details: {
      totalNonEmptyAlbums: albums.length,
      globalRatedCount: ctx.personalRatedCount,
      globalTotalCount: ctx.personalTotalCount,
      results,
    },
  };
}

async function runP7SearchFilterSchema(ctx: ProbeExecutionContext): Promise<ProbeStepResult> {
  const startedAt = Date.now();
  await ensureApiInfo(ctx);
  const vPersonal = pickPreferredVersion(ctx.apiInfo, 'SYNO.Foto.Search.Filter', 1, 1);
  const vTeam = pickPreferredVersion(ctx.apiInfo, 'SYNO.FotoTeam.Search.Filter', 1, 1);

  const [personalRes, teamRes] = await Promise.all([
    callSyno<Record<string, unknown>>(ctx, {
      api: 'SYNO.Foto.Search.Filter',
      version: vPersonal,
      method: 'list',
    }),
    callSyno<Record<string, unknown>>(ctx, {
      api: 'SYNO.FotoTeam.Search.Filter',
      version: vTeam,
      method: 'list',
    }),
  ]);

  const summarizeFilterData = (data?: Record<string, unknown>) => {
    if (!data || typeof data !== 'object') return null;
    const keys = Object.keys(data).sort();
    const rawRating = data.rating;
    const ratingShape = Array.isArray(rawRating)
      ? rawRating.slice(0, 12)
      : rawRating && typeof rawRating === 'object'
        ? Object.keys(rawRating as Record<string, unknown>)
        : rawRating ?? null;
    return {
      keys,
      hasRating: 'rating' in data,
      hasFavorite: 'favorite' in data,
      ratingShape,
    };
  };

  return {
    id: 'P7_search_filter_schema',
    title: getStepMeta('P7_search_filter_schema').title,
    status: personalRes.success ? 'pass' : 'fail',
    summary: personalRes.success
      ? `个人过滤器含 rating=${Boolean(personalRes.data && 'rating' in personalRes.data)} · favorite=${Boolean(personalRes.data && 'favorite' in personalRes.data)}`
      : 'Search.Filter.list 调用失败',
    durationMs: Date.now() - startedAt,
    details: {
      personal: personalRes.success
        ? summarizeFilterData(personalRes.data)
        : summarizeApiError(personalRes),
      shared: teamRes.success
        ? summarizeFilterData(teamRes.data)
        : summarizeApiError(teamRes),
    },
  };
}

async function runP8SyncShardsAudit(cfg: NasServerConfig): Promise<ProbeStepResult> {
  const startedAt = Date.now();
  const serverKey = buildNasPendingServerKey(cfg);
  const [hydrated, rawIdentity] = await Promise.all([
    hydratePhotoCullStorage(AsyncStorage, cfg),
    AsyncStorage.getItem(SYNC_DEVICE_IDENTITY_KEY).catch(() => null),
  ]);

  let localDeviceId = 'unknown';
  let localDeviceTag = 'unknown';
  if (rawIdentity) {
    try {
      const parsed = JSON.parse(rawIdentity) as { deviceId?: string; deviceLabel?: string };
      localDeviceId = parsed.deviceId ?? 'unknown';
      localDeviceTag = sanitizeShortDeviceTag(parsed.deviceLabel ?? parsed.deviceId ?? 'unknown');
    } catch {
      // 忽略损坏 JSON
    }
  }

  let remoteShardSummaries: Record<string, unknown>[] = [];
  let fsError: { code?: number | string; detail: string } | null = null;
  try {
    const files = await listNasDirectoryFiles(NAS_SYNC_DEVICES_DIR, cfg);
    const jsonFiles = files.filter((f) => f.name.endsWith('.json'));
    for (const f of jsonFiles) {
      let parsedShard: NasDeviceSyncShard | null = null;
      let downloadErr: string | null = null;
      try {
        const raw = await downloadNasJsonFile<unknown>(f.path, cfg);
        parsedShard = parseNasDeviceSyncShard(raw);
      } catch (err) {
        downloadErr = formatErrorInfo(err).detail;
      }
      const isSelf = f.name === `${localDeviceId}.json`;
      remoteShardSummaries.push({
        isSelf,
        fileTag: sanitizeShortDeviceTag(f.name.replace(/\.json$/i, '')),
        sizeBytes: f.size,
        fsMtimeSec: f.mtime,
        fsMtimeIso: f.mtime > 0 ? new Date(f.mtime * 1000).toISOString() : null,
        parsedOk: Boolean(parsedShard),
        ...(downloadErr ? { downloadErr } : {}),
        ...(parsedShard
          ? {
              deviceTag: sanitizeShortDeviceTag(parsedShard.deviceLabel),
              formFactorSlot: parsedShard.formFactorSlot ?? null,
              serverKeyMatchesLocal: parsedShard.serverKey === serverKey,
              shardUpdatedAtIso:
                parsedShard.updatedAt > 0
                  ? new Date(parsedShard.updatedAt).toISOString()
                  : null,
              bookmarkCount: parsedShard.bookmarks.length,
              presetCount: parsedShard.cameraPresets.length,
              recentScopeCount: parsedShard.recentNasScopes.length,
              pendingRatingCount: parsedShard.pendingNasRatings?.length ?? 0,
              pendingActiveCount: (parsedShard.pendingNasRatings ?? []).filter(
                (p) => !(typeof p.clearedAt === 'number' && p.clearedAt >= p.updatedAt),
              ).length,
              pendingTombstoneCount: (parsedShard.pendingNasRatings ?? []).filter(
                (p) => typeof p.clearedAt === 'number' && p.clearedAt >= p.updatedAt,
              ).length,
              lastNasSession: formatSessionSummaryForLog(parsedShard.lastNasSession),
            }
          : {}),
      });
    }
  } catch (err) {
    fsError = formatErrorInfo(err);
  }

  const localPendingCount = Object.keys(hydrated.synoPendingByServer[serverKey] ?? {}).length;
  return {
    id: 'P8_sync_shards_audit',
    title: getStepMeta('P8_sync_shards_audit').title,
    status: fsError ? 'fail' : remoteShardSummaries.length > 0 ? 'pass' : 'warn',
    summary: fsError
      ? `读取同步目录失败：${fsError.detail}`
      : `共发现 ${remoteShardSummaries.length} 个设备分片 · 本地待同步星标=${localPendingCount}`,
    durationMs: Date.now() - startedAt,
    errorCode: fsError?.code,
    errorDetail: fsError?.detail,
    details: {
      localDeviceTag,
      localLastSession: formatSessionSummaryForLog(hydrated.prefs.lastSession),
      localBookmarkCount: Object.keys(hydrated.resumeBookmarks).length,
      localRecentScopeCount: hydrated.recentNasScopes.length,
      localPendingCount,
      remoteShards: remoteShardSummaries,
    },
  };
}

async function runP9AlbumPagingBenchmark(
  ctx: ProbeExecutionContext,
  includeLimit500: boolean,
): Promise<ProbeStepResult> {
  const startedAt = Date.now();
  await ensureApiInfo(ctx);
  await ensureFirstAlbum(ctx);
  if (!ctx.firstAlbum) {
    return {
      id: 'P9_album_paging_benchmark',
      title: getStepMeta('P9_album_paging_benchmark').title,
      status: 'skipped',
      summary: '个人空间暂无相册，跳过分页基准测试',
      durationMs: Date.now() - startedAt,
      details: {},
    };
  }
  const vList = pickPreferredVersion(ctx.apiInfo, 'SYNO.Foto.Browse.Item', 4, 2);
  const limits = includeLimit500 ? [80, 200, 500] : [80, 200];
  const results: Record<string, unknown> = {};
  let anyFail = false;

  for (const limit of limits) {
    const res = await callSyno<{ list?: RawSynoItem[] }>(ctx, {
      api: 'SYNO.Foto.Browse.Item',
      version: vList,
      method: 'list',
      album_id: String(ctx.firstAlbum.id),
      offset: '0',
      limit: String(limit),
      sort_by: 'takentime',
      sort_direction: 'desc',
      additional: '["rating"]',
    });
    if (!res.success) {
      anyFail = true;
      results[`limit_${limit}`] = {
        ok: false,
        durationMs: res.durationMs,
        error: summarizeApiError(res),
      };
      continue;
    }
    const items = res.data?.list ?? [];
    const dist = summarizeRatingDistribution(items.map(extractItemRating));
    results[`limit_${limit}`] = {
      ok: true,
      returned: items.length,
      durationMs: res.durationMs,
      byStar: dist.byStar,
    };
  }

  return {
    id: 'P9_album_paging_benchmark',
    title: getStepMeta('P9_album_paging_benchmark').title,
    status: anyFail ? 'warn' : 'pass',
    summary: `相册 #${ctx.firstAlbum.id}（总 ${ctx.firstAlbum.itemCount} 项）分页基准完成`,
    durationMs: Date.now() - startedAt,
    details: {
      albumItemCount: ctx.firstAlbum.itemCount,
      versionUsed: vList,
      runs: results,
    },
  };
}

async function runP10ConditionAlbums(ctx: ProbeExecutionContext): Promise<ProbeStepResult> {
  const startedAt = Date.now();
  await ensureApiInfo(ctx);
  const vCond = pickPreferredVersion(ctx.apiInfo, 'SYNO.Foto.Browse.ConditionAlbum', 4, 2);

  const res = await callSyno<{ list?: RawAlbumEntry[] }>(ctx, {
    api: 'SYNO.Foto.Browse.ConditionAlbum',
    version: vCond,
    method: 'list',
    offset: '0',
    limit: '50',
  });

  if (!res.success) {
    const err = summarizeApiError(res);
    return {
      id: 'P10_condition_albums',
      title: getStepMeta('P10_condition_albums').title,
      status: err.code === 103 || err.code === 104 ? 'unsupported' : 'fail',
      summary: `ConditionAlbum.list 调用失败 (${err.code ?? '?'})`,
      durationMs: Date.now() - startedAt,
      errorCode: err.code,
      errorDetail: err.detail,
      details: { versionUsed: vCond },
    };
  }

  const list = res.data?.list ?? [];
  const sampleShapes = list.slice(0, 5).map((al) => {
    const cond = al.condition;
    const condKeys =
      cond && typeof cond === 'object' && !Array.isArray(cond)
        ? Object.keys(cond as Record<string, unknown>).sort()
        : [];
    const hasRatingRule =
      cond && typeof cond === 'object'
        ? JSON.stringify(cond).toLowerCase().includes('rating')
        : false;
    return {
      id: al.id,
      itemCount: al.item_count ?? 0,
      shared: Boolean(al.shared),
      rowKeys: Object.keys(al).sort(),
      conditionKeys: condKeys,
      hasRatingRule,
    };
  });

  // 尝试用 ConditionAlbum.get 读取首个条件相册的 condition 结构（只读、仅留键名与是否含 rating）
  let getSample: Record<string, unknown> | null = null;
  if (list[0]) {
    const gRes = await callSyno<{ album?: RawAlbumEntry; list?: RawAlbumEntry[] }>(ctx, {
      api: 'SYNO.Foto.Browse.ConditionAlbum',
      version: vCond,
      method: 'get',
      id: String(list[0].id),
    });
    if (gRes.success && gRes.data) {
      const target = gRes.data.album ?? gRes.data.list?.[0] ?? (gRes.data as unknown as RawAlbumEntry);
      const cond = target?.condition;
      getSample = {
        ok: true,
        rowKeys: target && typeof target === 'object' ? Object.keys(target).sort() : [],
        conditionKeys:
          cond && typeof cond === 'object' && !Array.isArray(cond)
            ? Object.keys(cond as Record<string, unknown>).sort()
            : [],
        hasRatingRule:
          cond && typeof cond === 'object'
            ? JSON.stringify(cond).toLowerCase().includes('rating')
            : false,
      };
    } else {
      getSample = { ok: false, error: summarizeApiError(gRes) };
    }
  }

  return {
    id: 'P10_condition_albums',
    title: getStepMeta('P10_condition_albums').title,
    status: 'pass',
    summary: `共 ${list.length} 个条件相册（version=${vCond}，无 additional 参数）`,
    durationMs: Date.now() - startedAt,
    details: {
      versionUsed: vCond,
      totalReturned: list.length,
      sampleShapes,
      getSample,
    },
  };
}

async function runP11ExactStarBreakdown(ctx: ProbeExecutionContext): Promise<ProbeStepResult> {
  const startedAt = Date.now();
  await ensureApiInfo(ctx);
  const vList = pickPreferredVersion(ctx.apiInfo, 'SYNO.Foto.Browse.Item', 2, 2);

  const [totalRes, allRatedRes, starResponses, twoStarSample] = await Promise.all([
    callSyno<{ count?: number }>(ctx, {
      api: 'SYNO.Foto.Browse.Item',
      version: '1',
      method: 'count',
    }),
    callSyno<{ count?: number }>(ctx, {
      api: 'SYNO.Foto.Browse.Item',
      version: vList,
      method: 'count_with_filter',
      rating: '[1,2,3,4,5]',
    }),
    Promise.all(
      [0, 1, 2, 3, 4, 5].map((star) =>
        callSyno<{ count?: number }>(ctx, {
          api: 'SYNO.Foto.Browse.Item',
          version: vList,
          method: 'count_with_filter',
          rating: JSON.stringify([star]),
        }).then((r) => ({
          star,
          ok: r.success,
          count: r.success && typeof r.data?.count === 'number' ? r.data.count : null,
          ms: r.durationMs,
        })),
      ),
    ),
    callSyno<{ list?: RawSynoItem[] }>(ctx, {
      api: 'SYNO.Foto.Browse.Item',
      version: vList,
      method: 'list_with_filter',
      rating: '[2]',
      offset: '0',
      limit: '20',
      additional: '["rating"]',
    }),
  ]);

  const byStar: Record<string, number | null> = {};
  let sumAll = 0;
  let allOk = true;
  for (const s of starResponses) {
    byStar[String(s.star)] = s.count;
    if (s.count === null) allOk = false;
    else sumAll += s.count;
  }
  const totalCount =
    totalRes.success && typeof totalRes.data?.count === 'number' ? totalRes.data.count : null;
  const allRatedCount =
    allRatedRes.success && typeof allRatedRes.data?.count === 'number'
      ? allRatedRes.data.count
      : null;
  const twoStarDist = summarizeRatingDistribution(
    (twoStarSample.data?.list ?? []).map(extractItemRating),
  );
  const exactTotalMatch = allOk && totalCount !== null && sumAll === totalCount;
  const twoStarPure = twoStarSample.success && twoStarDist.mismatchAgainst([2]) === 0;

  return {
    id: 'P11_exact_star_breakdown',
    title: getStepMeta('P11_exact_star_breakdown').title,
    status: exactTotalMatch && twoStarPure ? 'pass' : 'warn',
    summary: `0..5★ 求和=${sumAll} vs total=${totalCount ?? '?'}（2★=${byStar['2'] ?? '?'}，抽样纯2★=${twoStarPure}）`,
    durationMs: Date.now() - startedAt,
    details: {
      totalCount,
      allRatedCount,
      byStar,
      sumAll,
      exactTotalMatch,
      twoStarSampleLen: twoStarSample.data?.list?.length ?? 0,
      twoStarSampleByStar: twoStarDist.byStar,
      twoStarPure,
      timingsMs: starResponses.reduce<Record<string, number>>((acc, s) => {
        acc[String(s.star)] = s.ms;
        return acc;
      }, {}),
    },
  };
}

export async function runNasSyncProbeSuite(
  options: RunNasSyncProbeOptions = {},
): Promise<NasSyncProbeReport> {
  const includeSharedSpace = options.includeSharedSpace ?? true;
  const includeAlbumLimit500 = options.includeAlbumLimit500 ?? true;
  const targetStepIds: ProbeStepId[] = options.stepIds
    ? [...options.stepIds]
    : PROBE_STEP_CATALOG.map((s) => s.id);

  const { ctx, cfg, hasFotoSession } = await ensureProbeContext();
  const steps: ProbeStepResult[] = [];

  for (const id of targetStepIds) {
    const meta = getStepMeta(id);
    const runningStep: ProbeStepResult = {
      id,
      title: meta.title,
      status: 'running',
      summary: '正在探测…',
      durationMs: 0,
      details: {},
    };
    options.onStepUpdate?.(runningStep);

    let result: ProbeStepResult;
    if (!ctx) {
      result = {
        id,
        title: meta.title,
        status: 'skipped',
        summary: cfg.host.trim() ? '缺少有效的 NAS Foto 会话，请先登录后重试' : '尚未配置 NAS 连接',
        durationMs: 0,
        details: {},
      };
    } else {
      try {
        switch (id) {
          case 'P1_api_info':
            result = await runP1ApiInfo(ctx);
            break;
          case 'P2_personal_rated_filter':
            result = await runP2PersonalRatedFilter(ctx);
            break;
          case 'P3_personal_unrated_filter':
            result = await runP3PersonalUnratedFilter(ctx);
            break;
          case 'P4_personal_folder_filter':
            result = await runP4PersonalFolderFilter(ctx);
            break;
          case 'P5_shared_space_filter':
            result = await runP5SharedSpaceFilter(ctx, includeSharedSpace);
            break;
          case 'P6_album_filter_compat':
            result = await runP6AlbumFilterCompat(ctx);
            break;
          case 'P7_search_filter_schema':
            result = await runP7SearchFilterSchema(ctx);
            break;
          case 'P8_sync_shards_audit':
            result = await runP8SyncShardsAudit(cfg);
            break;
          case 'P9_album_paging_benchmark':
            result = await runP9AlbumPagingBenchmark(ctx, includeAlbumLimit500);
            break;
          case 'P10_condition_albums':
            result = await runP10ConditionAlbums(ctx);
            break;
          case 'P11_exact_star_breakdown':
            result = await runP11ExactStarBreakdown(ctx);
            break;
        }
      } catch (err) {
        const info = formatErrorInfo(err);
        result = {
          id,
          title: meta.title,
          status: 'fail',
          summary: `异常中断：${info.detail}`,
          durationMs: 0,
          errorCode: info.code,
          errorDetail: info.detail,
          details: {},
        };
      }
    }

    steps.push(result);
    options.onStepUpdate?.(result);
    logActionEvent('nas.probe.step', `[${result.id}] ${result.status}: ${result.summary}`, {
      level: result.status === 'fail' ? 'error' : result.status === 'warn' ? 'warn' : 'info',
      durationMs: result.durationMs,
      meta: {
        probeId: result.id,
        status: result.status,
        ...(result.errorCode !== undefined ? { errorCode: result.errorCode } : {}),
        details: result.details,
      },
    });
  }

  const now = new Date();
  const report: NasSyncProbeReport = {
    schemaVersion: 1,
    generatedAtIso: now.toISOString(),
    generatedAtTs: now.getTime(),
    platform: `${Platform.OS} ${String(Platform.Version ?? '')}`.trim(),
    deviceModel: Device.modelName ?? 'Unknown',
    nasConfigured: Boolean(cfg.host.trim()),
    hasFotoSession,
    connectionMode: cfg.connectionMode ?? 'direct',
    resolvedRoute: cfg.resolvedRoute ?? 'unknown',
    options: { includeSharedSpace, includeAlbumLimit500 },
    steps,
    summaryCounts: countProbeStatuses(steps),
  };

  saveNasSyncProbeReport(report);
  logActionEvent('nas.probe.summary', 'NAS 同步与星级过滤探测完成', {
    meta: {
      nasConfigured: report.nasConfigured,
      hasFotoSession: report.hasFotoSession,
      connectionMode: report.connectionMode,
      resolvedRoute: report.resolvedRoute,
      summaryCounts: report.summaryCounts,
    },
  });
  flushAppLogsSync();
  return report;
}
