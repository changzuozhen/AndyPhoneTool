/**
 * 群晖 Synology Photos 封面回退链与视频串流/下载候选 URL 纯函数工具。
 * 无 React Native / Expo 运行时依赖，供 App 与 node --test 共用。
 */
import type { CullAsset, NasThumbReadyState, SynologyPhotosSpace } from './types';

export type NasThumbSize = 'sm' | 'm' | 'xl';

export interface NasRawThumbnailInfo {
  sm?: string;
  m?: string;
  xl?: string;
  unit_id?: number;
  cache_key?: string;
}

export interface ParsedNasThumbnailState extends NasThumbReadyState {
  cacheKey?: string;
}

export type NasVideoStreamCandidateKind = 'download' | 'streaming';

export interface NasVideoStreamCandidate {
  kind: NasVideoStreamCandidateKind;
  url: string;
  cacheKey: string;
}

export interface NasThumbnailFallbackChain {
  thumbUri: string;
  thumbFallbackUris: string[];
  previewUri: string;
  previewFallbackUris: string[];
  thumbReadyState?: NasThumbReadyState;
}

export interface BuildNasVideoCandidateOptions {
  baseUrl: string;
  sid: string;
  space: SynologyPhotosSpace;
  itemId: number;
  ownerUserId?: number;
  passphrase?: string;
  resolvedRoute?: string;
  streamingAvailable?: boolean;
  downloadApiVersion?: string;
  streamingApiVersion?: string;
  cacheKey?: string;
}

export interface ApiVersionInfoLike {
  minVersion?: number;
  maxVersion?: number;
}

export interface ResolveNasVideoCandidatesInput {
  cfg: {
    scheme: 'https' | 'http';
    host: string;
    port: number;
    resolvedRoute?: string;
  };
  sid: string;
  asset: Pick<
    CullAsset,
    'id' | 'ownerUserId' | 'synologyItemIds' | 'videoStreamUrl' | 'videoDownloadUrl'
  > & {
    itemId?: number;
    space?: SynologyPhotosSpace;
    passphrase?: string;
    cacheKey?: string;
  };
  apiInfo?: Record<string, ApiVersionInfoLike> | null;
}

const UNUSABLE_THUMB_STATUSES = new Set(['broken', 'converting']);

export function normalizeBaseUrlForVideo(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, '');
}

export function buildBaseUrlFromConfig(cfg: {
  scheme: 'https' | 'http';
  host: string;
  port: number;
}): string {
  const cleanHost = cfg.host.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  const isDefaultPort =
    (cfg.scheme === 'https' && cfg.port === 443) || (cfg.scheme === 'http' && cfg.port === 80);
  return isDefaultPort ? `${cfg.scheme}://${cleanHost}` : `${cfg.scheme}://${cleanHost}:${cfg.port}`;
}

export function extractEffectiveSynologySpace(
  space?: SynologyPhotosSpace,
  ownerUserId?: number,
): SynologyPhotosSpace {
  return space === 'shared' || ownerUserId === 0 ? 'shared' : 'personal';
}

export function parseNasThumbnailState(
  thumbnail: NasRawThumbnailInfo | null | undefined,
  fallbackCacheKey: string,
): ParsedNasThumbnailState {
  const sm = typeof thumbnail?.sm === 'string' && thumbnail.sm.trim() ? thumbnail.sm.trim() : undefined;
  const m = typeof thumbnail?.m === 'string' && thumbnail.m.trim() ? thumbnail.m.trim() : undefined;
  const xl = typeof thumbnail?.xl === 'string' && thumbnail.xl.trim() ? thumbnail.xl.trim() : undefined;
  const unitId =
    typeof thumbnail?.unit_id === 'number' &&
    Number.isFinite(thumbnail.unit_id) &&
    thumbnail.unit_id > 0
      ? Math.floor(thumbnail.unit_id)
      : undefined;
  const rawCacheKey =
    typeof thumbnail?.cache_key === 'string' && thumbnail.cache_key.trim()
      ? thumbnail.cache_key.trim()
      : fallbackCacheKey;

  return {
    ...(sm ? { sm } : {}),
    ...(m ? { m } : {}),
    ...(xl ? { xl } : {}),
    ...(unitId !== undefined ? { unitId } : {}),
    cacheKey: rawCacheKey,
  };
}

export function toNasThumbReadyState(
  parsed: ParsedNasThumbnailState | undefined,
): NasThumbReadyState | undefined {
  if (!parsed) return undefined;
  const out: NasThumbReadyState = {};
  if (parsed.sm) out.sm = parsed.sm;
  if (parsed.m) out.m = parsed.m;
  if (parsed.xl) out.xl = parsed.xl;
  if (parsed.unitId !== undefined) out.unitId = parsed.unitId;
  return Object.keys(out).length > 0 ? out : undefined;
}

export function isNasThumbSizeUsable(status?: string): boolean {
  if (!status) return true;
  return !UNUSABLE_THUMB_STATUSES.has(status.trim().toLowerCase());
}

/**
 * 依据 DSM 返回的 `additional.thumbnail` 状态筛选可用尺寸顺序：
 * - 过滤显式标记为 `'broken'` 或 `'converting'` 的尺寸；
 * - 若所有尺寸均不可用（如全部 converting/broken），仍回退原始顺序供客户端尝试或走占位图。
 */
export function selectOrderedNasThumbSizes(
  state: NasThumbReadyState | undefined,
  preferred: readonly NasThumbSize[],
): NasThumbSize[] {
  const usable = preferred.filter((size) => isNasThumbSizeUsable(state?.[size]));
  return usable.length > 0 ? usable : [...preferred];
}

function buildThumbnailUrlForChain(params: {
  baseUrl: string;
  space: SynologyPhotosSpace;
  itemId: number;
  cacheKey: string;
  sid: string;
  size: NasThumbSize;
  ownerUserId?: number;
  passphrase?: string;
}): string {
  const effectiveSpace = extractEffectiveSynologySpace(params.space, params.ownerUserId);
  const thumbApi =
    effectiveSpace === 'shared' ? 'SYNO.FotoTeam.Thumbnail' : 'SYNO.Foto.Thumbnail';
  const entries: [string, string][] = [
    ['api', thumbApi],
    ['version', '2'],
    ['method', 'get'],
    ['mode', 'download'],
    ['id', String(params.itemId)],
    ['type', 'unit'],
    ['size', params.size],
    ['cache_key', params.cacheKey],
  ];
  const cleanPassphrase = (params.passphrase ?? '').trim();
  if (thumbApi === 'SYNO.Foto.Thumbnail' && cleanPassphrase) {
    entries.push(['passphrase', cleanPassphrase]);
  }
  entries.push(['_sid', params.sid]);
  const query = entries
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');
  return `${normalizeBaseUrlForVideo(params.baseUrl)}/webapi/entry.cgi?${query}`;
}

/**
 * 为单个 Synology 条目生成缩略图与预览图的有界回退链：
 * - 预览图首选 `xl -> m -> sm`
 * - 缩略图首选 `sm -> m -> xl`（中继）或 `m -> sm -> xl`（直连/局域网）
 * 自动跳过明确为 `'broken'` / `'converting'` 的尺寸。
 */
export function buildNasThumbnailFallbackChain(params: {
  baseUrl: string;
  space: SynologyPhotosSpace;
  itemId: number;
  cacheKey: string;
  sid: string;
  ownerUserId?: number;
  passphrase?: string;
  thumbState?: ParsedNasThumbnailState;
  preferredThumbSize: 'sm' | 'm';
}): NasThumbnailFallbackChain {
  const readyState = toNasThumbReadyState(params.thumbState);
  const thumbPreferred: readonly NasThumbSize[] =
    params.preferredThumbSize === 'sm' ? ['sm', 'm', 'xl'] : ['m', 'sm', 'xl'];
  const previewPreferred: readonly NasThumbSize[] = ['xl', 'm', 'sm'];

  const thumbSizes = selectOrderedNasThumbSizes(readyState, thumbPreferred);
  const previewSizes = selectOrderedNasThumbSizes(readyState, previewPreferred);
  const effectiveUnitId = readyState?.unitId ?? params.itemId;

  const cleanPassphrase = (params.passphrase ?? '').trim();
  const effectiveSpace = extractEffectiveSynologySpace(params.space, params.ownerUserId);
  const canUsePassphrase = effectiveSpace !== 'shared' && Boolean(cleanPassphrase);

  const urlFor = (size: NasThumbSize, id = effectiveUnitId, withPassphrase = true): string =>
    buildThumbnailUrlForChain({
      baseUrl: params.baseUrl,
      space: params.space,
      itemId: id,
      cacheKey: params.cacheKey,
      sid: params.sid,
      size,
      ownerUserId: params.ownerUserId,
      passphrase: withPassphrase ? params.passphrase : undefined,
    });

  const thumbUrls = thumbSizes.map((s) => urlFor(s, effectiveUnitId, canUsePassphrase));
  const previewUrls = previewSizes.map((s) => urlFor(s, effectiveUnitId, canUsePassphrase));

  if (readyState?.unitId !== undefined && readyState.unitId !== params.itemId) {
    thumbUrls.push(urlFor(thumbSizes[0], params.itemId, canUsePassphrase));
    previewUrls.push(urlFor(previewSizes[0], params.itemId, canUsePassphrase));
  }

  // 共享相册携带 passphrase 优先兼顾他人共享项；末尾追加一条无 passphrase 兜底，兼容极端 DSM 差异
  if (canUsePassphrase) {
    thumbUrls.push(urlFor(thumbSizes[0], effectiveUnitId, false));
    previewUrls.push(urlFor(previewSizes[0], effectiveUnitId, false));
  }

  return {
    thumbUri: thumbUrls[0],
    thumbFallbackUris: thumbUrls.slice(1),
    previewUri: previewUrls[0],
    previewFallbackUris: previewUrls.slice(1),
    ...(readyState ? { thumbReadyState: readyState } : {}),
  };
}

/**
 * 归一化 Synology `additional.video_meta.duration` 为秒：
 * DSM Photos 通常以毫秒返回整数（如 12345 -> 12.35s）；
 * `'auto'` 模式下仅将小于 1000 的非整数浮点数视为秒，其余均按毫秒换算。
 */
export function normalizeSynologyVideoDurationSec(
  rawDuration: unknown,
  unit: 'auto' | 'ms' | 's' = 'auto',
): number | undefined {
  let num: number;
  if (typeof rawDuration === 'number') {
    num = rawDuration;
  } else if (typeof rawDuration === 'string' && rawDuration.trim()) {
    num = Number(rawDuration.trim());
  } else {
    return undefined;
  }
  if (!Number.isFinite(num) || num <= 0) {
    return undefined;
  }

  let sec: number;
  if (unit === 'ms') {
    sec = num / 1000;
  } else if (unit === 's') {
    sec = num;
  } else {
    sec = !Number.isInteger(num) && num < 1000 ? num : num / 1000;
  }

  if (!Number.isFinite(sec) || sec <= 0) {
    return undefined;
  }
  return Math.round(sec * 100) / 100;
}

export function buildBrowseItemAdditionalList(
  mode: 'full_with_video' | 'standard' | 'legacy_no_rating',
): string {
  if (mode === 'full_with_video') {
    return '["resolution","rating","thumbnail","video_meta"]';
  }
  if (mode === 'legacy_no_rating') {
    return '["resolution","thumbnail"]';
  }
  return '["resolution","rating","thumbnail"]';
}

export function shouldDowngradeVideoMetaOnError120(
  errorCode?: number,
  errorName?: string,
): boolean {
  if (errorCode !== 120) return false;
  const lower = (errorName ?? '').trim().toLowerCase();
  return !lower || lower === 'additional';
}

export function buildNasVideoDownloadUrl(params: {
  baseUrl: string;
  space: SynologyPhotosSpace;
  itemId: number;
  sid: string;
  ownerUserId?: number;
  passphrase?: string;
  version?: string;
}): string {
  const effectiveSpace = extractEffectiveSynologySpace(params.space, params.ownerUserId);
  const api = effectiveSpace === 'shared' ? 'SYNO.FotoTeam.Download' : 'SYNO.Foto.Download';
  const entries: [string, string][] = [
    ['api', api],
    ['version', params.version || '2'],
    ['method', 'download'],
    ['item_id', JSON.stringify([params.itemId])],
  ];
  const cleanPassphrase = (params.passphrase ?? '').trim();
  if (api === 'SYNO.Foto.Download' && cleanPassphrase) {
    entries.push(['passphrase', cleanPassphrase]);
  }
  entries.push(['_sid', params.sid]);
  const query = entries
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');
  return `${normalizeBaseUrlForVideo(params.baseUrl)}/webapi/entry.cgi?${query}`;
}

export function buildNasVideoStreamingUrl(params: {
  baseUrl: string;
  space: SynologyPhotosSpace;
  itemId: number;
  sid: string;
  ownerUserId?: number;
  passphrase?: string;
  version?: string;
  quality?: 'high' | 'medium' | 'low';
}): string {
  const effectiveSpace = extractEffectiveSynologySpace(params.space, params.ownerUserId);
  const api = effectiveSpace === 'shared' ? 'SYNO.FotoTeam.Streaming' : 'SYNO.Foto.Streaming';
  const entries: [string, string][] = [
    ['api', api],
    ['version', params.version || '2'],
    ['method', 'video'],
    ['id', String(params.itemId)],
    ['quality', params.quality ?? 'high'],
  ];
  const cleanPassphrase = (params.passphrase ?? '').trim();
  if (api === 'SYNO.Foto.Streaming' && cleanPassphrase) {
    entries.push(['passphrase', cleanPassphrase]);
  }
  entries.push(['_sid', params.sid]);
  const query = entries
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');
  return `${normalizeBaseUrlForVideo(params.baseUrl)}/webapi/entry.cgi?${query}`;
}

function negotiateVersionFromInfo(
  apiInfo: Record<string, ApiVersionInfoLike> | null | undefined,
  apiName: string,
  preferred: number,
  fallback: number,
): string {
  const entry = apiInfo?.[apiName];
  if (!entry || typeof entry.maxVersion !== 'number' || !Number.isFinite(entry.maxVersion)) {
    return String(fallback);
  }
  const minV =
    typeof entry.minVersion === 'number' && Number.isFinite(entry.minVersion)
      ? Math.max(1, Math.floor(entry.minVersion))
      : 1;
  const maxV = Math.max(minV, Math.floor(entry.maxVersion));
  return String(Math.min(maxV, Math.max(minV, Math.floor(preferred))));
}

/**
 * 依据路由画像生成有序的视频播放候选列表：
 * - `lan` / `direct`（默认）：优先 `download` 直出硬解（零 NAS 转码），`streaming` 作为回退；
 * - `relay`：若 DSM 提供 `Streaming` API，优先 `streaming`，`download` 作为回退。
 */
export function buildNasVideoStreamCandidates(
  options: BuildNasVideoCandidateOptions,
): NasVideoStreamCandidate[] {
  const effectiveSpace = extractEffectiveSynologySpace(options.space, options.ownerUserId);
  const streamingAvailable = options.streamingAvailable !== false;
  const keyPrefix = (options.cacheKey ?? `${effectiveSpace}:${options.itemId}`).trim();

  const downloadCandidate: NasVideoStreamCandidate = {
    kind: 'download',
    url: buildNasVideoDownloadUrl({
      baseUrl: options.baseUrl,
      space: effectiveSpace,
      itemId: options.itemId,
      sid: options.sid,
      ownerUserId: options.ownerUserId,
      passphrase: options.passphrase,
      version: options.downloadApiVersion,
    }),
    cacheKey: `video:${keyPrefix}:download`,
  };

  if (!streamingAvailable) {
    return [downloadCandidate];
  }

  const streamingCandidate: NasVideoStreamCandidate = {
    kind: 'streaming',
    url: buildNasVideoStreamingUrl({
      baseUrl: options.baseUrl,
      space: effectiveSpace,
      itemId: options.itemId,
      sid: options.sid,
      ownerUserId: options.ownerUserId,
      passphrase: options.passphrase,
      version: options.streamingApiVersion,
    }),
    cacheKey: `video:${keyPrefix}:streaming`,
  };

  if (options.resolvedRoute === 'relay') {
    return [streamingCandidate, downloadCandidate];
  }
  return [downloadCandidate, streamingCandidate];
}

export function extractPrimarySynologyItemId(asset: {
  id: string;
  synologyItemIds?: number[];
  itemId?: number;
}): number | null {
  if (typeof asset.itemId === 'number' && Number.isFinite(asset.itemId) && asset.itemId > 0) {
    return Math.floor(asset.itemId);
  }
  const firstId = asset.synologyItemIds?.[0];
  if (typeof firstId === 'number' && Number.isFinite(firstId) && firstId > 0) {
    return Math.floor(firstId);
  }
  if (asset.id.startsWith('syno:')) {
    const parts = asset.id.split(':');
    const last = Number(parts[parts.length - 1]);
    if (Number.isInteger(last) && last > 0) {
      return last;
    }
  }
  return null;
}

export function extractSynologySpaceFromAssetId(assetId: string): SynologyPhotosSpace | undefined {
  if (!assetId.startsWith('syno:')) return undefined;
  const parts = assetId.split(':');
  if (parts[1] === 'shared') return 'shared';
  if (parts[1] === 'personal') return 'personal';
  return undefined;
}

/**
 * 纯函数版本：从 `cfg + sid + asset + apiInfo` 解析有序视频流候选列表。
 */
export function resolveNasVideoStreamCandidatesFromAsset(
  input: ResolveNasVideoCandidatesInput,
): NasVideoStreamCandidate[] {
  const { cfg, sid, asset, apiInfo } = input;
  const itemId = extractPrimarySynologyItemId(asset);
  if (itemId === null || !sid.trim() || !cfg.host.trim()) {
    return [];
  }

  const parsedSpace = asset.space ?? extractSynologySpaceFromAssetId(asset.id) ?? 'personal';
  const effectiveSpace = extractEffectiveSynologySpace(parsedSpace, asset.ownerUserId);
  const downloadApi =
    effectiveSpace === 'shared' ? 'SYNO.FotoTeam.Download' : 'SYNO.Foto.Download';
  const streamingApi =
    effectiveSpace === 'shared' ? 'SYNO.FotoTeam.Streaming' : 'SYNO.Foto.Streaming';

  const streamingAvailable = apiInfo ? Boolean(apiInfo[streamingApi]) : true;
  const downloadApiVersion = negotiateVersionFromInfo(apiInfo, downloadApi, 2, 2);
  const streamingApiVersion = negotiateVersionFromInfo(apiInfo, streamingApi, 2, 2);

  return buildNasVideoStreamCandidates({
    baseUrl: buildBaseUrlFromConfig(cfg),
    sid,
    space: effectiveSpace,
    itemId,
    ownerUserId: asset.ownerUserId,
    passphrase: asset.passphrase,
    resolvedRoute: cfg.resolvedRoute,
    streamingAvailable,
    downloadApiVersion,
    streamingApiVersion,
    cacheKey: asset.cacheKey ?? `${effectiveSpace}:${itemId}`,
  });
}

export interface VideoKeyframeSlot {
  index: number;
  timeSec: number;
  label: string;
  fraction?: number;
}

const DEFAULT_KEYFRAME_FRACTIONS: readonly number[] = [0.05, 0.35, 0.65, 0.9];
const FALLBACK_UNKNOWN_DURATION_PROBES: readonly { timeSec: number; label: string }[] = [
  { timeSec: 0.5, label: '首段' },
  { timeSec: 2.5, label: '0:02' },
  { timeSec: 6.0, label: '0:06' },
  { timeSec: 12.0, label: '0:12' },
];

export function formatShortVideoDuration(rawSeconds?: number | null): string {
  if (typeof rawSeconds !== 'number' || !Number.isFinite(rawSeconds) || rawSeconds < 0) {
    return '--:--';
  }
  const safe = Math.floor(rawSeconds);
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

/**
 * 为视频快速关键帧对比计算有界采样时间点：
 * - 已知时长时：超短视频（<=1.2s）采样 1~2 帧，常规视频默认按 `[5%, 35%, 65%, 90%]` 采样 4 帧，
 *   首帧上限 0.5s 以尽量避开片头黑场，尾帧留 0.2s 安全边距，并剔除间距过近（<0.35s）的重复点；
 * - 未知时长时：返回保守探测时间点，待首帧返回真实 `durationSec` 后再重算后续槽位。
 */
export function computeVideoKeyframeSlots(
  durationSec?: number | null,
  options?: { count?: number },
): VideoKeyframeSlot[] {
  const count = Math.max(1, Math.min(6, Math.floor(options?.count ?? 4)));
  if (typeof durationSec !== 'number' || !Number.isFinite(durationSec) || durationSec <= 0) {
    return FALLBACK_UNKNOWN_DURATION_PROBES.slice(0, count).map((probe, idx) => ({
      index: idx,
      timeSec: probe.timeSec,
      label: probe.label,
    }));
  }

  if (durationSec <= 1.2) {
    const first = Math.min(0.1, durationSec * 0.2);
    if (durationSec >= 0.6 && count >= 2) {
      const mid = Math.round(durationSec * 0.55 * 100) / 100;
      return [
        { index: 0, timeSec: Math.round(first * 100) / 100, label: formatShortVideoDuration(first), fraction: 0.2 },
        { index: 1, timeSec: mid, label: formatShortVideoDuration(mid), fraction: 0.55 },
      ];
    }
    return [
      { index: 0, timeSec: Math.round(first * 100) / 100, label: formatShortVideoDuration(first), fraction: 0.2 },
    ];
  }

  const fractions: number[] =
    count === 4
      ? [...DEFAULT_KEYFRAME_FRACTIONS]
      : count === 1
        ? [0.1]
        : Array.from({ length: count }, (_, i) => {
            const t = i / (count - 1);
            return 0.05 + t * 0.85;
          });

  const maxSafe = Math.max(0, durationSec - 0.2);
  const rawSlots: VideoKeyframeSlot[] = [];
  for (let i = 0; i < fractions.length; i += 1) {
    const frac = fractions[i];
    let target = durationSec * frac;
    if (i === 0) {
      target = Math.min(0.5, Math.max(0.1, durationSec * 0.12));
    }
    target = Math.max(0, Math.min(maxSafe, Math.round(target * 100) / 100));
    const prev = rawSlots[rawSlots.length - 1];
    if (prev && Math.abs(target - prev.timeSec) < 0.35) {
      continue;
    }
    rawSlots.push({
      index: rawSlots.length,
      timeSec: target,
      label: formatShortVideoDuration(target),
      fraction: frac,
    });
  }

  return rawSlots.length > 0
    ? rawSlots
    : [{ index: 0, timeSec: 0, label: '0:00', fraction: 0 }];
}

export function buildVideoKeyframeCacheKey(
  assetId: string,
  slotIndex: number,
  signature?: string | number | null,
): string {
  const cleanId = assetId.trim();
  const cleanSig =
    signature !== undefined && signature !== null ? String(signature).trim() : '';
  return cleanSig
    ? `${cleanId}_kf_${slotIndex}_${cleanSig}`
    : `${cleanId}_kf_${slotIndex}`;
}
