/**
 * 100% 只读全相册重复文件审计 + 目录名解析 + P6 相册过滤归属核验运行时。
 * - 复用当前 App/模拟器共享 Keychain NAS Foto 登录态，不修改或删除任何照片/星标/同步分片；
 * - 报告落盘至 Paths.cache/app-logs/nas-dup-audit-latest.json（不含 _sid、密码、passphrase、IP/域名或账号）。
 */
import { File } from 'expo-file-system';

import {
  analyzeFullAlbumDuplicates,
  evaluateAlbumListWithFilterMembership,
  type AlbumFilterMembershipEval,
  type AuditRawItem,
  type FullAlbumDuplicateAudit,
} from '@/lib/photo-cull/duplicateAuditLogic';
import { normalizeFolderJoinPath } from '@/lib/photo-cull/duplicateCleanupPlan';
import { listNasPersonalAlbums, listNasPhotoFolders } from '@/lib/photo-cull/nasPhotosProvider';
import {
  buildNasBaseUrl,
  getStoredSid,
  loadNasConfig,
  postSynologyForm,
  trySilentRelogin,
  type NasServerConfig,
} from '@/lib/synology/nasKeychain';
import { flushAppLogsSync, getAppLogsDirectory, logActionEvent } from './appLogger';

const DUP_AUDIT_REPORT_FILENAME = 'nas-dup-audit-latest.json';
const AUDIT_PAGE_LIMIT = 500;
const MAX_AUDIT_ITEMS_PER_ALBUM = 20_000;

interface RawBrowseItem {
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
    thumbnail?: { cache_key?: string };
  };
}

export interface AlbumDupAuditEntry {
  albumId: number;
  albumName: string;
  albumType: string;
  albumShared: boolean;
  albumItemCount: number;
  pagesFetched: number;
  scanDurationMs: number;
  truncated: boolean;
  audit: FullAlbumDuplicateAudit;
  p6Membership: AlbumFilterMembershipEval | null;
}

export interface NasDupAuditReport {
  schemaVersion: 1;
  generatedAtIso: string;
  resolvedRoute: string;
  globalRatedCount: number | null;
  folderTreeWalkedCount: number;
  folderTreeTruncated: boolean;
  resolvedFolderPaths: Record<string, string>;
  albums: AlbumDupAuditEntry[];
  conditionAlbumsProbe: {
    ok: boolean;
    total?: number;
    errorCode?: number;
    items?: Array<{ id: number; name: string; itemCount: number; shared: boolean }>;
  };
}

export function getNasDupAuditReportFile(): File {
  return new File(getAppLogsDirectory(), DUP_AUDIT_REPORT_FILENAME);
}

export function loadLastNasDupAuditReport(): NasDupAuditReport | null {
  try {
    const file = getNasDupAuditReportFile();
    if (!file.exists) return null;
    const raw = file.textSync();
    const parsed = JSON.parse(raw) as Partial<NasDupAuditReport>;
    if (parsed.schemaVersion !== 1 || !Array.isArray(parsed.albums)) return null;
    return parsed as NasDupAuditReport;
  } catch {
    return null;
  }
}

async function ensureActiveSid(cfg: NasServerConfig): Promise<string | null> {
  const existing = await getStoredSid('Foto');
  if (existing) return existing;
  const relogin = await trySilentRelogin(cfg, 'Foto');
  return relogin.ok ? relogin.sid : null;
}

function mapRawItem(it: RawBrowseItem): AuditRawItem {
  return {
    id: it.id,
    filename: it.filename,
    filesize: Math.max(0, it.filesize || 0),
    time: it.time || 0,
    type: it.type || 'photo',
    folderId: it.folder_id,
    ownerUserId: it.owner_user_id,
    width: it.additional?.resolution?.width,
    height: it.additional?.resolution?.height,
    rating: it.additional?.rating ?? 0,
    cacheKey: it.additional?.thumbnail?.cache_key,
  };
}

async function scanFullAlbum(
  cfg: NasServerConfig,
  sid: string,
  albumId: number,
  onProgress?: (msg: string) => void,
  label?: string,
): Promise<{ items: AuditRawItem[]; pagesFetched: number; durationMs: number; truncated: boolean }> {
  const baseUrl = buildNasBaseUrl(cfg);
  const startedAt = Date.now();
  const items: AuditRawItem[] = [];
  let offset = 0;
  let pagesFetched = 0;
  let truncated = false;

  while (items.length < MAX_AUDIT_ITEMS_PER_ALBUM) {
    const resp = await postSynologyForm<{ list?: RawBrowseItem[] }>(baseUrl, '/webapi/entry.cgi', {
      api: 'SYNO.Foto.Browse.Item',
      version: '4',
      method: 'list',
      album_id: String(albumId),
      offset: String(offset),
      limit: String(AUDIT_PAGE_LIMIT),
      sort_by: 'takentime',
      sort_direction: 'asc',
      additional: '["resolution","rating","thumbnail"]',
      _sid: sid,
    });
    if (!resp.success) break;
    const rawList = resp.data?.list ?? [];
    pagesFetched += 1;
    for (const raw of rawList) items.push(mapRawItem(raw));
    onProgress?.(`正在扫描 ${label ?? `#${albumId}`}：已读取 ${items.length} 项（第 ${pagesFetched} 页）`);
    if (rawList.length < AUDIT_PAGE_LIMIT) break;
    offset += rawList.length;
    if (items.length >= MAX_AUDIT_ITEMS_PER_ALBUM) {
      truncated = true;
      break;
    }
  }

  return {
    items,
    pagesFetched,
    durationMs: Date.now() - startedAt,
    truncated,
  };
}

async function resolveFolderPathsBfs(
  cfg: NasServerConfig,
  sid: string,
  targetIds: ReadonlySet<string>,
  onProgress?: (msg: string) => void,
): Promise<{ map: Map<string, string>; walkedCount: number; truncated: boolean }> {
  const map = new Map<string, string>();
  const queue: Array<{ id: number; path: string; depth: number }> = [{ id: 0, path: '/', depth: 0 }];
  let walkedCount = 0;
  let truncated = false;
  const MAX_FOLDERS_WALKED = 800;
  const MAX_DEPTH = 6;

  const allFound = () => {
    for (const id of targetIds) {
      if (id !== '?' && !map.has(id)) return false;
    }
    return true;
  };

  while (queue.length > 0 && !allFound()) {
    if (walkedCount >= MAX_FOLDERS_WALKED) {
      truncated = true;
      break;
    }
    const cur = queue.shift()!;
    if (cur.depth >= MAX_DEPTH) continue;
    try {
      const children = await listNasPhotoFolders(cfg, sid, {
        space: 'personal',
        parentId: cur.id,
        offset: 0,
        limit: 500,
      });
      for (const ch of children) {
        walkedCount += 1;
        const fullPath = normalizeFolderJoinPath(cur.path, ch.name);
        map.set(String(ch.id), fullPath);
        if (walkedCount < MAX_FOLDERS_WALKED) {
          queue.push({ id: ch.id, path: fullPath, depth: cur.depth + 1 });
        }
      }
      if (walkedCount % 100 === 0) {
        onProgress?.(`正在解析目录路径：已遍历 ${walkedCount} 个目录…`);
      }
    } catch {
      // ignore individual unreadable node
    }
  }

  return { map, walkedCount, truncated };
}

export async function runNasDuplicateAndP6Audit(options?: {
  onProgress?: (msg: string) => void;
}): Promise<NasDupAuditReport> {
  const onProgress = options?.onProgress;
  const cfg = await loadNasConfig();
  if (!cfg.host.trim()) {
    throw new Error('NAS 尚未配置');
  }
  const sid = await ensureActiveSid(cfg);
  if (!sid) {
    throw new Error('缺少有效的 Foto 会话，请先在光筛页面登录');
  }
  const baseUrl = buildNasBaseUrl(cfg);

  onProgress?.('正在拉取个人相册列表与全库已标星总数…');
  const [albums, globalRatedResp, condAlbumsResp] = await Promise.all([
    listNasPersonalAlbums(cfg, sid, { offset: 0, limit: 150 }),
    postSynologyForm<{ count?: number }>(baseUrl, '/webapi/entry.cgi', {
      api: 'SYNO.Foto.Browse.Item',
      version: '2',
      method: 'count_with_filter',
      rating: '[1,2,3,4,5]',
      _sid: sid,
    }),
    postSynologyForm<{ list?: Array<{ id: number; name?: string; item_count?: number; shared?: boolean }> }>(
      baseUrl,
      '/webapi/entry.cgi',
      {
        api: 'SYNO.Foto.Browse.ConditionAlbum',
        version: '2',
        method: 'list',
        offset: '0',
        limit: '50',
        _sid: sid,
      },
    ),
  ]);

  const globalRatedCount =
    globalRatedResp.success && typeof globalRatedResp.data?.count === 'number'
      ? globalRatedResp.data.count
      : null;

  // 优先审计 #40 (ILCE-7RM5 / condition) + #49 (小满社交 / normal)；若不存在则回退到首个 condition 与首个 normal
  const targetAlbums = (() => {
    const picked: typeof albums = [];
    const pushUnique = (al: (typeof albums)[number] | undefined) => {
      if (al && !picked.some((p) => p.id === al.id)) picked.push(al);
    };
    pushUnique(albums.find((a) => a.id === 40));
    pushUnique(albums.find((a) => a.id === 49));
    if (picked.length < 2) {
      pushUnique(albums.find((a) => a.type === 'condition' && a.itemCount > 0));
      pushUnique(albums.find((a) => a.type === 'normal' && a.itemCount > 0));
    }
    return picked;
  })();

  const scannedEntries: Array<{
    al: (typeof albums)[number];
    scan: Awaited<ReturnType<typeof scanFullAlbum>>;
    prelimAudit: FullAlbumDuplicateAudit;
    itemIdSet: Set<number>;
  }> = [];
  const targetFolderIds = new Set<string>();

  for (const al of targetAlbums) {
    const scan = await scanFullAlbum(cfg, sid, al.id, onProgress, `${al.name} (#${al.id})`);
    const prelimAudit = analyzeFullAlbumDuplicates(scan.items);
    const itemIdSet = new Set(scan.items.map((it) => it.id));
    for (const pair of prelimAudit.folderPairStats) {
      if (pair.folderAId !== '?') targetFolderIds.add(pair.folderAId);
      if (pair.folderBId !== '?') targetFolderIds.add(pair.folderBId);
    }
    for (const f of prelimAudit.topFolders.slice(0, 15)) {
      if (f.folderId !== '?') targetFolderIds.add(f.folderId);
    }
    scannedEntries.push({ al, scan, prelimAudit, itemIdSet });
  }

  onProgress?.(`正在解析 ${targetFolderIds.size} 个相关文件夹路径…`);
  const folderWalk = await resolveFolderPathsBfs(cfg, sid, targetFolderIds, onProgress);

  const albumReports: AlbumDupAuditEntry[] = [];
  for (const entry of scannedEntries) {
    const { al, scan, itemIdSet } = entry;
    const audit = analyzeFullAlbumDuplicates(scan.items, folderWalk.map);

    onProgress?.(`正在执行 P6 归属核验：${al.name} (#${al.id})…`);
    const [p6CountResp, p6ListResp] = await Promise.all([
      postSynologyForm<{ count?: number }>(baseUrl, '/webapi/entry.cgi', {
        api: 'SYNO.Foto.Browse.Item',
        version: '2',
        method: 'count_with_filter',
        album_id: String(al.id),
        rating: '[1,2,3,4,5]',
        _sid: sid,
      }),
      postSynologyForm<{ list?: RawBrowseItem[] }>(baseUrl, '/webapi/entry.cgi', {
        api: 'SYNO.Foto.Browse.Item',
        version: '2',
        method: 'list_with_filter',
        album_id: String(al.id),
        offset: '0',
        limit: '50',
        rating: '[1,2,3,4,5]',
        sort_by: 'takentime',
        sort_direction: 'desc',
        additional: '["rating"]',
        _sid: sid,
      }),
    ]);

    const filterCountWithAlbumId =
      p6CountResp.success && typeof p6CountResp.data?.count === 'number'
        ? p6CountResp.data.count
        : null;
    const sampleItems = p6ListResp.success ? (p6ListResp.data?.list ?? []).map(mapRawItem) : [];

    const p6Membership = evaluateAlbumListWithFilterMembership({
      albumId: al.id,
      albumType: al.type ?? 'unknown',
      albumItemCount: al.itemCount,
      albumItemIdSet: itemIdSet,
      albumExactRatedCount: audit.exactRatedCount,
      globalRatedCount,
      filterCountWithAlbumId,
      sampleItems,
    });

    albumReports.push({
      albumId: al.id,
      albumName: al.name,
      albumType: al.type ?? 'unknown',
      albumShared: Boolean(al.shared),
      albumItemCount: al.itemCount,
      pagesFetched: scan.pagesFetched,
      scanDurationMs: scan.durationMs,
      truncated: scan.truncated,
      audit,
      p6Membership,
    });
  }

  const resolvedFolderPaths: Record<string, string> = {};
  for (const id of targetFolderIds) {
    const p = folderWalk.map.get(id);
    if (p) resolvedFolderPaths[id] = p;
  }

  const report: NasDupAuditReport = {
    schemaVersion: 1,
    generatedAtIso: new Date().toISOString(),
    resolvedRoute: cfg.resolvedRoute ?? 'unknown',
    globalRatedCount,
    folderTreeWalkedCount: folderWalk.walkedCount,
    folderTreeTruncated: folderWalk.truncated,
    resolvedFolderPaths,
    albums: albumReports,
    conditionAlbumsProbe: condAlbumsResp.success
      ? {
          ok: true,
          total: condAlbumsResp.data?.list?.length ?? 0,
          items: (condAlbumsResp.data?.list ?? []).map((it) => ({
            id: it.id,
            name: it.name ?? '',
            itemCount: it.item_count ?? 0,
            shared: Boolean(it.shared),
          })),
        }
      : {
          ok: false,
          errorCode: condAlbumsResp.error?.code,
        },
  };

  try {
    const file = getNasDupAuditReportFile();
    if (!file.exists) {
      file.create({ intermediates: true, overwrite: true });
    }
    file.write(JSON.stringify(report, null, 2));
  } catch {
    // 忽略落盘异常
  }

  logActionEvent('nas.dup_audit.done', '完成全相册重复文件与 P6 归属只读审计', {
    meta: {
      globalRatedCount,
      folderTreeWalkedCount: folderWalk.walkedCount,
      conditionAlbumsOk: report.conditionAlbumsProbe.ok,
      conditionAlbumsTotal: report.conditionAlbumsProbe.total,
      albums: albumReports.map((a) => ({
        id: a.albumId,
        type: a.albumType,
        total: a.audit.totalItems,
        exactDupGroups: a.audit.exactDupGroups,
        exactDupExtraItems: a.audit.exactDupExtraItems,
        exactDupWastedBytes: a.audit.exactDupWastedBytes,
        exactDupRatingConflicts: a.audit.exactDupRatingConflictGroups,
        diffSizeSameExt: a.audit.sameTimeStemDiffSizeSameExtGroups,
        exactRated: a.audit.exactRatedCount,
        p6Verdict: a.p6Membership?.verdict,
        p6Count: a.p6Membership?.filterCountWithAlbumId,
        p6OutOfAlbum: a.p6Membership?.sampleOutOfAlbumCount,
      })),
    },
  });
  flushAppLogsSync();
  return report;
}
