/**
 * 相册重复照片排查诊断纯函数（零 React / RN / Expo 运行时依赖，零无扩展名运行时导入）。
 * - 仅供诊断日志采集使用，不改变任何分组、去重、标星或删除语义；
 * - 所有样本均输出为紧凑单行字符串（避免触发日志脱敏器 depth>=4 截断或超过单字段长度上限），
 *   且严禁包含 URI、_sid、passphrase、账号或主机地址。
 */
import type { CullAsset, SynologyPhotosSpace, SynologyRawItem } from './types';

export interface StripCopySuffixResult {
  baseStem: string;
  hadCopySuffix: boolean;
}

const RAW_EXTS = new Set(['.arw', '.cr2', '.cr3', '.dng', '.raf', '.nef']);
const PHOTO_EXTS = new Set(['.jpg', '.jpeg', '.hif', '.heic', '.heif', '.png', '.tif', '.tiff']);
const VIDEO_EXTS = new Set(['.mp4', '.mov', '.mts', '.m4v']);
const SIDECAR_EXTS = new Set(['.xml', '.aae', '.xmp']);

const MAX_GROUP_SAMPLES = 8;
const MAX_MEMBERS_PER_GROUP = 4;
const MAX_SAMPLE_LINE_LEN = 320;
const MAX_FOLDER_ID_SAMPLE = 12;

function clampLine(text: string, maxLen = MAX_SAMPLE_LINE_LEN): string {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, maxLen - 1)}…`;
}

function parseFilenameParts(filename: string): {
  stem: string;
  ext: string;
  kind: 'raw' | 'photo' | 'video' | 'sidecar' | 'other';
} {
  const trimmed = filename.trim();
  const dotIdx = trimmed.lastIndexOf('.');
  const rawStem = dotIdx > 0 ? trimmed.slice(0, dotIdx) : trimmed;
  const ext = dotIdx > 0 ? trimmed.slice(dotIdx).toLowerCase() : '';
  let stem = rawStem.normalize('NFC');
  let kind: 'raw' | 'photo' | 'video' | 'sidecar' | 'other' = 'other';

  if (RAW_EXTS.has(ext)) {
    kind = 'raw';
  } else if (PHOTO_EXTS.has(ext)) {
    kind = 'photo';
  } else if (VIDEO_EXTS.has(ext)) {
    kind = 'video';
  } else if (SIDECAR_EXTS.has(ext)) {
    kind = 'sidecar';
    if (ext === '.xml' && /M01$/i.test(stem) && stem.length > 3) {
      stem = stem.slice(0, -3);
    }
  }
  return { stem: stem.toLowerCase(), ext, kind };
}

/**
 * 剥离常见重复副本后缀（仅用于诊断分类）：
 * 例：`dsc00013 (1)`、`dsc00013_1`、`dsc00013-2`、`dsc00013 copy`、`dsc00013 副本` -> `dsc00013`。
 * 保留普通相机编号（如 `dsc00013`、`img_20240216`）。
 */
export function stripCopySuffix(rawStem: string): StripCopySuffixResult {
  const trimmed = rawStem.trim().normalize('NFC').toLowerCase();
  if (!trimmed) return { baseStem: '', hadCopySuffix: false };

  const patterns: RegExp[] = [
    /\s*\((\d{1,2})\)$/,
    /\s+(?:copy|副本)(?:\s*\d{1,2})?$/i,
    /[_-](?:copy|副本)(?:\d{1,2})?$/i,
    /([_-])(\d)$/,
  ];

  for (const re of patterns) {
    const match = re.exec(trimmed);
    if (!match) continue;
    const candidate = trimmed.slice(0, match.index).trim();
    if (candidate.length >= 3) {
      // 对末尾 `_\d` / `-\d`，仅当主体本身结尾已有 >=3 位数字（如 `dsc00013_1` / `img_1234-2`）时才视作副本后缀
      if (re === patterns[3] && !/\d{3,}$/.test(candidate)) {
        continue;
      }
      return { baseStem: candidate, hadCopySuffix: true };
    }
  }

  return { baseStem: trimmed, hadCopySuffix: false };
}

export interface NasRawItemDiagExtra {
  cacheKey?: string;
  rawKeys?: readonly string[];
  additionalKeys?: readonly string[];
}

export interface NasPageRawDiagResult {
  hasAnomalies: boolean;
  meta: Record<string, unknown>;
}

function formatRawMember(item: SynologyRawItem, cacheKey?: string): string {
  const fid = item.folderId !== undefined ? String(item.folderId) : '?';
  const uid = item.ownerUserId !== undefined ? String(item.ownerUserId) : '?';
  const r = item.rating ?? 0;
  const sz = Math.max(0, item.filesize || 0);
  const ck = cacheKey ? `/ck=${cacheKey}` : '';
  return `#${item.id}/f${fid}/u${uid}/r${r}/sz${sz}/${item.filename}${ck}`;
}

function formatAssetMember(asset: CullAsset): string {
  const ids =
    asset.synologyItemIds && asset.synologyItemIds.length > 0
      ? asset.synologyItemIds.join('+')
      : asset.id.slice(-16);
  const fid = asset.folderId !== undefined ? String(asset.folderId) : '?';
  const r = asset.rating ?? 0;
  const sz = Math.max(0, asset.fileSize || 0);
  const tSec = Math.floor((asset.createdAt || 0) / 1000);
  const badge = asset.sidecarBadges && asset.sidecarBadges.length > 0 ? `/[${asset.sidecarBadges.join(',')}]` : '';
  return `#${ids}/f${fid}/r${r}/t${tSec}/sz${sz}/${asset.filename}${badge}`;
}

function collectSampleLines<K, T>(
  buckets: Iterable<[K, T[]]>,
  minSize: number,
  formatHeader: (key: K, items: T[]) => string,
  formatMember: (item: T) => string,
  maxGroups = MAX_GROUP_SAMPLES,
): { count: number; extraCount: number; samples: string[] } {
  let count = 0;
  let extraCount = 0;
  const samples: string[] = [];

  for (const [key, items] of buckets) {
    if (items.length < minSize) continue;
    count += 1;
    extraCount += items.length - 1;
    if (samples.length < maxGroups) {
      const shown = items.slice(0, MAX_MEMBERS_PER_GROUP).map(formatMember);
      const tail = items.length > MAX_MEMBERS_PER_GROUP ? `,+${items.length - MAX_MEMBERS_PER_GROUP}` : '';
      samples.push(clampLine(`${formatHeader(key, items)}: ${shown.join(', ')}${tail}`));
    }
  }

  return { count, extraCount, samples };
}

export function analyzeNasPageRawDuplicates(
  rawItems: readonly SynologyRawItem[],
  groupedAssets: readonly CullAsset[],
  context: {
    space: SynologyPhotosSpace;
    browseMode: string;
    offset: number;
    limit: number;
    albumId?: number;
    albumName?: string;
    folderId?: number;
    sortOrder?: string;
    enableStemGrouping: boolean;
    cacheKeyById?: ReadonlyMap<number, string>;
    rawItemKeys?: readonly string[];
    rawAdditionalKeys?: readonly string[];
    thumbPassphraseEnabled?: boolean;
    albumShared?: boolean;
  },
): NasPageRawDiagResult {
  const folderSet = new Set<string>();
  const ownerCountsMap = new Map<string, number>();
  const byId = new Map<number, SynologyRawItem[]>();
  const byFolderStem = new Map<string, SynologyRawItem[]>();
  const byExactSig = new Map<string, SynologyRawItem[]>();
  const byTimeSizeRes = new Map<string, SynologyRawItem[]>();
  const byTimeBaseStem = new Map<string, SynologyRawItem[]>();
  const byTimeOnly = new Map<number, SynologyRawItem[]>();

  const pushMap = <K>(map: Map<K, SynologyRawItem[]>, key: K, item: SynologyRawItem) => {
    let arr = map.get(key);
    if (!arr) {
      arr = [];
      map.set(key, arr);
    }
    arr.push(item);
  };

  for (const item of rawItems) {
    const fid = item.folderId !== undefined ? String(item.folderId) : '?';
    folderSet.add(fid);
    const uidKey = item.ownerUserId !== undefined ? `u${item.ownerUserId}` : 'u?';
    ownerCountsMap.set(uidKey, (ownerCountsMap.get(uidKey) ?? 0) + 1);
    const parsed = parseFilenameParts(item.filename);
    const { baseStem } = stripCopySuffix(parsed.stem);
    const tSec = Math.floor(item.time || 0);
    const sz = Math.max(0, item.filesize || 0);
    const w = item.width ?? 0;
    const h = item.height ?? 0;

    pushMap(byId, item.id, item);
    pushMap(byFolderStem, `${fid}|${parsed.stem || item.id}`, item);
    if (tSec > 0 && sz > 0 && w > 0 && h > 0) {
      pushMap(byExactSig, `${baseStem}|t${tSec}|sz${sz}|${w}x${h}`, item);
      pushMap(byTimeSizeRes, `t${tSec}|sz${sz}|${w}x${h}`, item);
    } else if (tSec > 0 && baseStem) {
      pushMap(byExactSig, `${baseStem}|t${tSec}|sz${sz}|${w}x${h}`, item);
    }
    if (tSec > 0 && baseStem) {
      pushMap(byTimeBaseStem, `${baseStem}|t${tSec}`, item);
    }
    if (tSec > 0) {
      pushMap(byTimeOnly, tSec, item);
    }
  }

  const formatRaw = (it: SynologyRawItem) => formatRawMember(it, context.cacheKeyById?.get(it.id));

  const sameIdRes = collectSampleLines(
    byId.entries(),
    2,
    (k, items) => `id=${k}x${items.length}`,
    formatRaw,
    4,
  );
  const sameFolderStemRes = collectSampleLines(
    byFolderStem.entries(),
    2,
    (k, items) => `${k}x${items.length}`,
    formatRaw,
    4,
  );
  const exactRes = collectSampleLines(
    byExactSig.entries(),
    2,
    (k, items) => `exact[${k}]x${items.length}`,
    formatRaw,
    MAX_GROUP_SAMPLES,
  );
  const timeSizeRes = collectSampleLines(
    byTimeSizeRes.entries(),
    2,
    (k, items) => `tsr[${k}]x${items.length}`,
    formatRaw,
    6,
  );

  // 同秒+同基础词干但大小/分辨率/扩展名不同（区分 RAW+JPG、跨目录不同质量副本）
  const diffSizeStemBuckets = new Map<string, SynologyRawItem[]>();
  for (const [k, items] of byTimeBaseStem.entries()) {
    if (items.length < 2) continue;
    const sizeSet = new Set(items.map((it) => `${it.filesize || 0}|${it.width ?? 0}x${it.height ?? 0}`));
    if (sizeSet.size > 1) {
      diffSizeStemBuckets.set(k, items);
    }
  }
  const diffSizeStemRes = collectSampleLines(
    diffSizeStemBuckets.entries(),
    2,
    (k, items) => `diffSz[${k}]x${items.length}`,
    formatRaw,
    6,
  );

  let sameTimeOnlyPairCount = 0;
  for (const items of byTimeOnly.values()) {
    if (items.length >= 2) sameTimeOnlyPairCount += 1;
  }

  const first = rawItems[0];
  const last = rawItems[rawItems.length - 1];
  const folderIds = [...folderSet].slice(0, MAX_FOLDER_ID_SAMPLE);
  const ownerCounts = [...ownerCountsMap.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, MAX_FOLDER_ID_SAMPLE)
    .map(([u, count]) => `${u}:${count}`);
  const hasAnomalies =
    sameIdRes.count > 0 ||
    exactRes.count > 0 ||
    timeSizeRes.count > 0 ||
    diffSizeStemRes.count > 0;

  return {
    hasAnomalies,
    meta: {
      space: context.space,
      browseMode: context.browseMode,
      offset: context.offset,
      limit: context.limit,
      ...(context.albumId !== undefined ? { albumId: context.albumId } : {}),
      ...(context.albumName ? { albumName: context.albumName } : {}),
      ...(context.folderId !== undefined ? { folderId: context.folderId } : {}),
      ...(context.sortOrder ? { sortOrder: context.sortOrder } : {}),
      enableStemGrouping: context.enableStemGrouping,
      rawCount: rawItems.length,
      groupedCount: groupedAssets.length,
      stemMergedCount: Math.max(0, rawItems.length - groupedAssets.length),
      uniqueFolderCount: folderSet.size,
      folderIds,
      ownerCounts,
      ...(context.thumbPassphraseEnabled !== undefined
        ? { thumbPassphraseEnabled: context.thumbPassphraseEnabled }
        : {}),
      ...(context.albumShared !== undefined ? { albumShared: context.albumShared } : {}),
      sameIdDupGroups: sameIdRes.count,
      sameFolderStemGroups: sameFolderStemRes.count,
      exactDupGroups: exactRes.count,
      exactDupExtraItems: exactRes.extraCount,
      sameTimeSizeResGroups: timeSizeRes.count,
      sameTimeStemDiffSizeGroups: diffSizeStemRes.count,
      sameTimeOnlyGroups: sameTimeOnlyPairCount,
      ...(first ? { firstItem: clampLine(`t${Math.floor(first.time || 0)} ${formatRaw(first)}`) } : {}),
      ...(last ? { lastItem: clampLine(`t${Math.floor(last.time || 0)} ${formatRaw(last)}`) } : {}),
      ...(context.offset === 0 && context.rawItemKeys && context.rawItemKeys.length > 0
        ? { rawItemKeys: context.rawItemKeys.slice(0, 20) }
        : {}),
      ...(context.offset === 0 && context.rawAdditionalKeys && context.rawAdditionalKeys.length > 0
        ? { rawAdditionalKeys: context.rawAdditionalKeys.slice(0, 20) }
        : {}),
      ...(sameIdRes.samples.length > 0 ? { sameIdSamples: sameIdRes.samples } : {}),
      ...(exactRes.samples.length > 0 ? { exactDupSamples: exactRes.samples } : {}),
      ...(timeSizeRes.samples.length > 0 && timeSizeRes.count !== exactRes.count
        ? { timeSizeSamples: timeSizeRes.samples }
        : {}),
      ...(diffSizeStemRes.samples.length > 0 ? { diffSizeStemSamples: diffSizeStemRes.samples } : {}),
    },
  };
}

export interface PoolDupDiagResult {
  hasAnomalies: boolean;
  meta: Record<string, unknown>;
}

export function analyzePoolCrossPageDuplicates(
  assets: readonly CullAsset[],
  context: {
    phase: 'refresh' | 'load_more' | 'load_earlier';
    source: string;
    offset?: number;
    incomingCount?: number;
    addedDeckCount?: number;
    hasMore?: boolean;
    albumId?: number;
    ratingFilter?: string;
  },
): PoolDupDiagResult {
  const byAssetId = new Map<string, CullAsset[]>();
  const bySynoItemId = new Map<number, CullAsset[]>();
  const byFolderStem = new Map<string, CullAsset[]>();
  const byExactSig = new Map<string, CullAsset[]>();
  const byTimeSizeRes = new Map<string, CullAsset[]>();

  const pushMap = <K>(map: Map<K, CullAsset[]>, key: K, asset: CullAsset) => {
    let arr = map.get(key);
    if (!arr) {
      arr = [];
      map.set(key, arr);
    }
    arr.push(asset);
  };

  for (const asset of assets) {
    pushMap(byAssetId, asset.id, asset);
    if (asset.source === 'synology') {
      const space = asset.id.startsWith('syno:personal:') ? 'personal' : 'shared';
      const dir =
        asset.folderId !== undefined ? String(asset.folderId) : (asset.subtitle ?? '').trim() || '?';
      const parsed = parseFilenameParts(asset.filename);
      const { baseStem } = stripCopySuffix(parsed.stem);
      const tSec = Math.floor((asset.createdAt || 0) / 1000);
      const sz = Math.max(0, asset.fileSize || 0);
      const w = asset.width || 0;
      const h = asset.height || 0;

      for (const itemId of asset.synologyItemIds ?? []) {
        pushMap(bySynoItemId, itemId, asset);
      }
      if (parsed.stem) {
        pushMap(byFolderStem, `${space}|${dir}|${parsed.stem}`, asset);
      }
      if (tSec > 0 && sz > 0 && w > 0 && h > 0) {
        pushMap(byExactSig, `${baseStem}|t${tSec}|sz${sz}|${w}x${h}`, asset);
        pushMap(byTimeSizeRes, `t${tSec}|sz${sz}|${w}x${h}`, asset);
      }
    }
  }

  const sameAssetIdRes = collectSampleLines(
    byAssetId.entries(),
    2,
    (k, items) => `aid=${k}x${items.length}`,
    formatAssetMember,
    4,
  );
  const overlapItemIdRes = collectSampleLines(
    bySynoItemId.entries(),
    2,
    (k, items) => `item=${k}x${items.length}`,
    formatAssetMember,
    6,
  );
  const crossPageStemRes = collectSampleLines(
    byFolderStem.entries(),
    2,
    (k, items) => `stem[${k}]x${items.length}`,
    formatAssetMember,
    6,
  );
  const exactDupRes = collectSampleLines(
    byExactSig.entries(),
    2,
    (k, items) => `exact[${k}]x${items.length}`,
    formatAssetMember,
    MAX_GROUP_SAMPLES,
  );
  const timeSizeRes = collectSampleLines(
    byTimeSizeRes.entries(),
    2,
    (k, items) => `tsr[${k}]x${items.length}`,
    formatAssetMember,
    6,
  );

  const hasAnomalies =
    sameAssetIdRes.count > 0 ||
    overlapItemIdRes.count > 0 ||
    crossPageStemRes.count > 0 ||
    exactDupRes.count > 0 ||
    timeSizeRes.count > 0;

  return {
    hasAnomalies,
    meta: {
      phase: context.phase,
      source: context.source,
      totalAssets: assets.length,
      ...(context.offset !== undefined ? { offset: context.offset } : {}),
      ...(context.incomingCount !== undefined ? { incomingCount: context.incomingCount } : {}),
      ...(context.addedDeckCount !== undefined ? { addedDeckCount: context.addedDeckCount } : {}),
      ...(context.hasMore !== undefined ? { hasMore: context.hasMore } : {}),
      ...(context.albumId !== undefined ? { albumId: context.albumId } : {}),
      ...(context.ratingFilter ? { ratingFilter: context.ratingFilter } : {}),
      sameAssetIdGroups: sameAssetIdRes.count,
      overlapItemIdGroups: overlapItemIdRes.count,
      crossPageStemSplitGroups: crossPageStemRes.count,
      exactDupGroups: exactDupRes.count,
      exactDupExtraAssets: exactDupRes.extraCount,
      sameTimeSizeResGroups: timeSizeRes.count,
      ...(overlapItemIdRes.samples.length > 0 ? { overlapItemIdSamples: overlapItemIdRes.samples } : {}),
      ...(crossPageStemRes.samples.length > 0 ? { crossPageStemSamples: crossPageStemRes.samples } : {}),
      ...(exactDupRes.samples.length > 0 ? { exactDupSamples: exactDupRes.samples } : {}),
      ...(timeSizeRes.samples.length > 0 && timeSizeRes.count !== exactDupRes.count
        ? { timeSizeSamples: timeSizeRes.samples }
        : {}),
    },
  };
}

export function analyzeReviewListDuplicates(
  entries: readonly { assetId: string; asset: CullAsset }[],
  context: {
    source: string;
    sourceMode: 'annotated' | 'pending';
    tab: string;
  },
): PoolDupDiagResult {
  const assets = entries.map((e) => e.asset);
  const res = analyzePoolCrossPageDuplicates(assets, {
    phase: 'refresh',
    source: context.source,
  });
  return {
    hasAnomalies: res.hasAnomalies,
    meta: {
      source: context.source,
      sourceMode: context.sourceMode,
      tab: context.tab,
      totalEntries: entries.length,
      sameAssetIdGroups: res.meta.sameAssetIdGroups,
      overlapItemIdGroups: res.meta.overlapItemIdGroups,
      crossPageStemSplitGroups: res.meta.crossPageStemSplitGroups,
      exactDupGroups: res.meta.exactDupGroups,
      exactDupExtraAssets: res.meta.exactDupExtraAssets,
      sameTimeSizeResGroups: res.meta.sameTimeSizeResGroups,
      ...(res.meta.overlapItemIdSamples ? { overlapItemIdSamples: res.meta.overlapItemIdSamples } : {}),
      ...(res.meta.crossPageStemSamples ? { crossPageStemSamples: res.meta.crossPageStemSamples } : {}),
      ...(res.meta.exactDupSamples ? { exactDupSamples: res.meta.exactDupSamples } : {}),
      ...(res.meta.timeSizeSamples ? { timeSizeSamples: res.meta.timeSizeSamples } : {}),
    },
  };
}
