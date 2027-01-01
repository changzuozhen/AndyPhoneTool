/**
 * 全相册重复文件审计与 P6 相册过滤归属核验纯函数
 * （零 React / RN / Expo 运行时依赖，零无扩展名相对运行时导入）。
 */

export interface AuditRawItem {
  id: number;
  filename: string;
  filesize: number;
  time: number;
  type: string;
  folderId?: number;
  ownerUserId?: number;
  width?: number;
  height?: number;
  rating: number;
  cacheKey?: string;
}

export interface AuditFolderPairStat {
  pairKey: string;
  folderAId: string;
  folderAPath: string;
  folderBId: string;
  folderBPath: string;
  exactGroups: number;
  exactExtraItems: number;
  exactWastedBytes: number;
  renamedExactGroups: number;
  diffSizeGroups: number;
  diffSizeRawPlusJpgGroups: number;
  diffSizeSameExtGroups: number;
  ratingConflictGroups: number;
}

export interface AuditDuplicateSample {
  signature: string;
  kind: 'exact' | 'renamed_exact' | 'diff_size';
  members: Array<{
    id: number;
    filename: string;
    folderId: string;
    folderPath: string;
    filesize: number;
    width: number;
    height: number;
    time: number;
    rating: number;
    mtimeSec: number | null;
  }>;
}

export interface FullAlbumDuplicateAudit {
  totalItems: number;
  uniqueItemIds: number;
  sameIdDupCount: number;
  uniqueFolderCount: number;
  topFolders: Array<{ folderId: string; folderPath: string; count: number; ratedCount: number }>;
  ratingDist: Record<'0' | '1' | '2' | '3' | '4' | '5' | 'other', number>;
  exactRatedCount: number;
  exactDupGroups: number;
  exactDupExtraItems: number;
  exactDupWastedBytes: number;
  exactDupRatingConflictGroups: number;
  renamedExactDupGroups: number;
  renamedExactExtraItems: number;
  renamedExactWastedBytes: number;
  sameTimeStemDiffSizeGroups: number;
  sameTimeStemDiffSizeRawPlusJpgGroups: number;
  sameTimeStemDiffSizeSameExtGroups: number;
  sameFolderStemGroups: number;
  sameFolderStemCopySuffixGroups: number;
  sameFolderStemRawPlusJpgGroups: number;
  folderPairStats: AuditFolderPairStat[];
  exactDupSamples: AuditDuplicateSample[];
  renamedExactSamples: AuditDuplicateSample[];
  diffSizeSameExtSamples: AuditDuplicateSample[];
}

export interface AlbumFilterMembershipEval {
  albumId: number;
  albumType: string;
  albumItemCount: number;
  albumExactRatedCount: number;
  globalRatedCount: number | null;
  filterCountWithAlbumId: number | null;
  filterDeltaVsGlobal: number | null;
  filterDeltaVsAlbumExact: number | null;
  sampleTotal: number;
  sampleInAlbumCount: number;
  sampleOutOfAlbumCount: number;
  sampleUniqueFolders: string[];
  sampleByRating: Record<'0' | '1' | '2' | '3' | '4' | '5' | 'other', number>;
  sampleOutOfAlbumIds: number[];
  verdict:
    | 'album_scoped'
    | 'silently_ignored_global'
    | 'includes_out_of_album'
    | 'count_mismatch_extra'
    | 'inconclusive';
  reason: string;
}

const RAW_EXTS = new Set(['.arw', '.cr2', '.cr3', '.dng', '.raf', '.nef']);
const PHOTO_EXTS = new Set(['.jpg', '.jpeg', '.hif', '.heic', '.heif', '.png', '.tif', '.tiff']);
const VIDEO_EXTS = new Set(['.mp4', '.mov', '.mts', '.m4v']);
const SIDECAR_EXTS = new Set(['.xml', '.aae', '.xmp']);

function parseParts(filename: string): {
  stem: string;
  baseStem: string;
  ext: string;
  kind: 'raw' | 'photo' | 'video' | 'sidecar' | 'other';
  hadCopySuffix: boolean;
} {
  const trimmed = filename.trim();
  const dotIdx = trimmed.lastIndexOf('.');
  const rawStem = dotIdx > 0 ? trimmed.slice(0, dotIdx) : trimmed;
  const ext = dotIdx > 0 ? trimmed.slice(dotIdx).toLowerCase() : '';
  let stem = rawStem.normalize('NFC');
  let kind: 'raw' | 'photo' | 'video' | 'sidecar' | 'other' = 'other';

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

function parseCacheKeyMtime(cacheKey?: string): number | null {
  if (!cacheKey) return null;
  const m = /_(\d{9,11})$/.exec(cacheKey.trim());
  if (!m) return null;
  const sec = Number(m[1]);
  return Number.isFinite(sec) && sec > 0 ? sec : null;
}

function makeEmptyRatingDist(): Record<'0' | '1' | '2' | '3' | '4' | '5' | 'other', number> {
  return { '0': 0, '1': 0, '2': 0, '3': 0, '4': 0, '5': 0, other: 0 };
}

function bumpRating(
  dist: Record<'0' | '1' | '2' | '3' | '4' | '5' | 'other', number>,
  rating: number,
): void {
  if (rating === 0) dist['0'] += 1;
  else if (rating === 1) dist['1'] += 1;
  else if (rating === 2) dist['2'] += 1;
  else if (rating === 3) dist['3'] += 1;
  else if (rating === 4) dist['4'] += 1;
  else if (rating === 5) dist['5'] += 1;
  else dist.other += 1;
}

function formatFolderLabel(folderId: string, folderPathById?: ReadonlyMap<string, string>): string {
  if (folderId === '?') return '(unknown)';
  return folderPathById?.get(folderId) ?? `(folder#${folderId})`;
}

export function analyzeFullAlbumDuplicates(
  items: readonly AuditRawItem[],
  folderPathById?: ReadonlyMap<string, string>,
): FullAlbumDuplicateAudit {
  const seenIds = new Set<number>();
  let sameIdDupCount = 0;

  const folderCounts = new Map<string, { count: number; ratedCount: number }>();
  const ratingDist = makeEmptyRatingDist();
  let exactRatedCount = 0;

  const byExactSig = new Map<string, AuditRawItem[]>();
  const byTimeSizeRes = new Map<string, AuditRawItem[]>();
  const byTimeBaseStem = new Map<string, AuditRawItem[]>();
  const byFolderStem = new Map<string, AuditRawItem[]>();

  const pushMap = (map: Map<string, AuditRawItem[]>, key: string, item: AuditRawItem) => {
    let arr = map.get(key);
    if (!arr) {
      arr = [];
      map.set(key, arr);
    }
    arr.push(item);
  };

  for (const item of items) {
    if (seenIds.has(item.id)) sameIdDupCount += 1;
    else seenIds.add(item.id);

    const fid = item.folderId !== undefined ? String(item.folderId) : '?';
    const fc = folderCounts.get(fid) ?? { count: 0, ratedCount: 0 };
    fc.count += 1;
    if ((item.rating ?? 0) > 0) {
      fc.ratedCount += 1;
      exactRatedCount += 1;
    }
    folderCounts.set(fid, fc);
    bumpRating(ratingDist, item.rating ?? 0);

    const parts = parseParts(item.filename);
    const tSec = Math.floor(item.time || 0);
    const sz = Math.max(0, item.filesize || 0);
    const w = item.width ?? 0;
    const h = item.height ?? 0;

    if (parts.stem) {
      pushMap(byFolderStem, `${fid}|${parts.stem}`, item);
    }
    if (tSec > 0 && sz > 0 && w > 0 && h > 0) {
      if (parts.baseStem) {
        pushMap(byExactSig, `${parts.baseStem}|t${tSec}|sz${sz}|${w}x${h}`, item);
      }
      pushMap(byTimeSizeRes, `t${tSec}|sz${sz}|${w}x${h}`, item);
    }
    if (tSec > 0 && parts.baseStem) {
      pushMap(byTimeBaseStem, `${parts.baseStem}|t${tSec}`, item);
    }
  }

  const pairMap = new Map<string, AuditFolderPairStat>();
  const bumpPair = (
    itemsInGroup: readonly AuditRawItem[],
    update: (stat: AuditFolderPairStat) => void,
  ) => {
    const fids = [...new Set(itemsInGroup.map((it) => (it.folderId !== undefined ? String(it.folderId) : '?')))].sort();
    if (fids.length === 1) {
      fids.push(fids[0]);
    }
    for (let i = 0; i < fids.length; i += 1) {
      for (let j = i + 1; j < fids.length; j += 1) {
        const a = fids[i];
        const b = fids[j];
        const key = `${a}<->${b}`;
        let stat = pairMap.get(key);
        if (!stat) {
          stat = {
            pairKey: key,
            folderAId: a,
            folderAPath: formatFolderLabel(a, folderPathById),
            folderBId: b,
            folderBPath: formatFolderLabel(b, folderPathById),
            exactGroups: 0,
            exactExtraItems: 0,
            exactWastedBytes: 0,
            renamedExactGroups: 0,
            diffSizeGroups: 0,
            diffSizeRawPlusJpgGroups: 0,
            diffSizeSameExtGroups: 0,
            ratingConflictGroups: 0,
          };
          pairMap.set(key, stat);
        }
        update(stat);
      }
    }
  };

  const toSample = (
    signature: string,
    kind: AuditDuplicateSample['kind'],
    group: readonly AuditRawItem[],
  ): AuditDuplicateSample => ({
    signature,
    kind,
    members: group.slice(0, 6).map((it) => {
      const fid = it.folderId !== undefined ? String(it.folderId) : '?';
      return {
        id: it.id,
        filename: it.filename,
        folderId: fid,
        folderPath: formatFolderLabel(fid, folderPathById),
        filesize: Math.max(0, it.filesize || 0),
        width: it.width ?? 0,
        height: it.height ?? 0,
        time: Math.floor(it.time || 0),
        rating: it.rating ?? 0,
        mtimeSec: parseCacheKeyMtime(it.cacheKey),
      };
    }),
  });

  // 1) exactDupGroups: baseStem + time + filesize + width*height
  let exactDupGroups = 0;
  let exactDupExtraItems = 0;
  let exactDupWastedBytes = 0;
  let exactDupRatingConflictGroups = 0;
  const exactDupSamples: AuditDuplicateSample[] = [];
  const exactSeenPairs = new Set<string>();

  for (const [sig, group] of byExactSig.entries()) {
    if (group.length < 2) continue;
    exactDupGroups += 1;
    const extra = group.length - 1;
    exactDupExtraItems += extra;
    const wasted = extra * Math.max(0, group[0].filesize || 0);
    exactDupWastedBytes += wasted;
    const ratings = new Set(group.map((it) => it.rating ?? 0));
    const hasConflict = ratings.size > 1;
    if (hasConflict) exactDupRatingConflictGroups += 1;

    bumpPair(group, (st) => {
      st.exactGroups += 1;
      st.exactExtraItems += extra;
      st.exactWastedBytes += wasted;
      if (hasConflict) st.ratingConflictGroups += 1;
    });

    const pairKey = [...new Set(group.map((it) => String(it.folderId ?? '?')))].sort().join('<->');
    if (exactDupSamples.length < 12 && (!exactSeenPairs.has(pairKey) || exactDupSamples.length < 4)) {
      exactSeenPairs.add(pairKey);
      exactDupSamples.push(toSample(sig, 'exact', group));
    }
  }

  // 2) renamedExactDupGroups: same time + filesize + width*height, different baseStem
  let renamedExactDupGroups = 0;
  let renamedExactExtraItems = 0;
  let renamedExactWastedBytes = 0;
  const renamedExactSamples: AuditDuplicateSample[] = [];
  for (const [sig, group] of byTimeSizeRes.entries()) {
    if (group.length < 2) continue;
    const baseStems = new Set(group.map((it) => parseParts(it.filename).baseStem));
    if (baseStems.size <= 1) continue;
    renamedExactDupGroups += 1;
    const extra = group.length - 1;
    renamedExactExtraItems += extra;
    const wasted = extra * Math.max(0, group[0].filesize || 0);
    renamedExactWastedBytes += wasted;
    bumpPair(group, (st) => {
      st.renamedExactGroups += 1;
    });
    if (renamedExactSamples.length < 8) {
      renamedExactSamples.push(toSample(sig, 'renamed_exact', group));
    }
  }

  // 3) sameTimeStemDiffSizeGroups: same baseStem + time, different filesize or resolution
  let sameTimeStemDiffSizeGroups = 0;
  let sameTimeStemDiffSizeRawPlusJpgGroups = 0;
  let sameTimeStemDiffSizeSameExtGroups = 0;
  const diffSizeSameExtSamples: AuditDuplicateSample[] = [];

  for (const [sig, group] of byTimeBaseStem.entries()) {
    if (group.length < 2) continue;
    const sizeResSet = new Set(group.map((it) => `${it.filesize || 0}|${it.width ?? 0}x${it.height ?? 0}`));
    if (sizeResSet.size <= 1) continue;

    sameTimeStemDiffSizeGroups += 1;
    const kinds = new Set(group.map((it) => parseParts(it.filename).kind));
    const exts = new Set(group.map((it) => parseParts(it.filename).ext));
    const isRawPlusJpg = kinds.has('raw') && (kinds.has('photo') || kinds.has('video'));
    const isSameExt = exts.size === 1;
    if (isRawPlusJpg) sameTimeStemDiffSizeRawPlusJpgGroups += 1;
    if (isSameExt) sameTimeStemDiffSizeSameExtGroups += 1;

    bumpPair(group, (st) => {
      st.diffSizeGroups += 1;
      if (isRawPlusJpg) st.diffSizeRawPlusJpgGroups += 1;
      if (isSameExt) st.diffSizeSameExtGroups += 1;
    });
    if (isSameExt && diffSizeSameExtSamples.length < 10) {
      diffSizeSameExtSamples.push(toSample(sig, 'diff_size', group));
    }
  }

  // 4) sameFolderStemGroups
  let sameFolderStemGroups = 0;
  let sameFolderStemCopySuffixGroups = 0;
  let sameFolderStemRawPlusJpgGroups = 0;
  for (const group of byFolderStem.values()) {
    if (group.length < 2) continue;
    sameFolderStemGroups += 1;
    const kinds = new Set(group.map((it) => parseParts(it.filename).kind));
    if (kinds.has('raw') && kinds.has('photo')) sameFolderStemRawPlusJpgGroups += 1;
    if (group.some((it) => parseParts(it.filename).hadCopySuffix)) {
      sameFolderStemCopySuffixGroups += 1;
    }
  }

  const topFolders = [...folderCounts.entries()]
    .map(([folderId, v]) => ({
      folderId,
      folderPath: formatFolderLabel(folderId, folderPathById),
      count: v.count,
      ratedCount: v.ratedCount,
    }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 20);

  const folderPairStats = [...pairMap.values()]
    .sort(
      (a, b) =>
        b.exactGroups - a.exactGroups ||
        b.diffSizeSameExtGroups - a.diffSizeSameExtGroups ||
        b.renamedExactGroups - a.renamedExactGroups,
    )
    .slice(0, 25);

  return {
    totalItems: items.length,
    uniqueItemIds: seenIds.size,
    sameIdDupCount,
    uniqueFolderCount: folderCounts.size,
    topFolders,
    ratingDist,
    exactRatedCount,
    exactDupGroups,
    exactDupExtraItems,
    exactDupWastedBytes,
    exactDupRatingConflictGroups,
    renamedExactDupGroups,
    renamedExactExtraItems,
    renamedExactWastedBytes,
    sameTimeStemDiffSizeGroups,
    sameTimeStemDiffSizeRawPlusJpgGroups,
    sameTimeStemDiffSizeSameExtGroups,
    sameFolderStemGroups,
    sameFolderStemCopySuffixGroups,
    sameFolderStemRawPlusJpgGroups,
    folderPairStats,
    exactDupSamples,
    renamedExactSamples,
    diffSizeSameExtSamples,
  };
}

export function evaluateAlbumListWithFilterMembership(params: {
  albumId: number;
  albumType: string;
  albumItemCount: number;
  albumItemIdSet: ReadonlySet<number>;
  albumExactRatedCount: number;
  globalRatedCount: number | null;
  filterCountWithAlbumId: number | null;
  sampleItems: readonly AuditRawItem[];
}): AlbumFilterMembershipEval {
  const {
    albumId,
    albumType,
    albumItemCount,
    albumItemIdSet,
    albumExactRatedCount,
    globalRatedCount,
    filterCountWithAlbumId,
    sampleItems,
  } = params;

  let sampleInAlbumCount = 0;
  const outIds: number[] = [];
  const folderSet = new Set<string>();
  const sampleByRating = makeEmptyRatingDist();

  for (const item of sampleItems) {
    bumpRating(sampleByRating, item.rating ?? 0);
    if (item.folderId !== undefined) folderSet.add(String(item.folderId));
    if (albumItemIdSet.has(item.id)) sampleInAlbumCount += 1;
    else outIds.push(item.id);
  }

  const sampleOutOfAlbumCount = outIds.length;
  const deltaVsGlobal =
    filterCountWithAlbumId !== null && globalRatedCount !== null
      ? filterCountWithAlbumId - globalRatedCount
      : null;
  const deltaVsAlbumExact =
    filterCountWithAlbumId !== null ? filterCountWithAlbumId - albumExactRatedCount : null;

  let verdict: AlbumFilterMembershipEval['verdict'] = 'inconclusive';
  let reason = '样本不足以唯一判定';

  if (sampleItems.length > 0 && sampleOutOfAlbumCount > 0) {
    if (deltaVsGlobal === 0 && sampleOutOfAlbumCount > 0) {
      verdict = 'silently_ignored_global';
      reason = `count=${filterCountWithAlbumId} 等于全库=${globalRatedCount}，且抽样 ${sampleOutOfAlbumCount}/${sampleItems.length} 项不属于相册 #${albumId}`;
    } else {
      verdict = 'includes_out_of_album';
      reason = `抽样 ${sampleOutOfAlbumCount}/${sampleItems.length} 项不属于相册 #${albumId}（count=${filterCountWithAlbumId}, 相册真实已标=${albumExactRatedCount}, 全库=${globalRatedCount}）`;
    }
  } else if (
    filterCountWithAlbumId !== null &&
    deltaVsAlbumExact === 0 &&
    sampleOutOfAlbumCount === 0
  ) {
    verdict = 'album_scoped';
    reason = `count=${filterCountWithAlbumId} 与全扫真实已标数完全一致（${albumExactRatedCount}），抽样 ${sampleInAlbumCount}/${sampleItems.length} 全部属于相册 #${albumId}`;
  } else if (
    filterCountWithAlbumId !== null &&
    deltaVsAlbumExact !== null &&
    deltaVsAlbumExact !== 0
  ) {
    verdict = 'count_mismatch_extra';
    reason = `count=${filterCountWithAlbumId} 与全扫真实已标数=${albumExactRatedCount} 差值 ${deltaVsAlbumExact}（全库=${globalRatedCount}，抽样越界 ${sampleOutOfAlbumCount}/${sampleItems.length}）`;
  }

  return {
    albumId,
    albumType,
    albumItemCount,
    albumExactRatedCount,
    globalRatedCount,
    filterCountWithAlbumId,
    filterDeltaVsGlobal: deltaVsGlobal,
    filterDeltaVsAlbumExact: deltaVsAlbumExact,
    sampleTotal: sampleItems.length,
    sampleInAlbumCount,
    sampleOutOfAlbumCount,
    sampleUniqueFolders: [...folderSet].slice(0, 12),
    sampleByRating,
    sampleOutOfAlbumIds: outIds.slice(0, 10),
    verdict,
    reason,
  };
}
