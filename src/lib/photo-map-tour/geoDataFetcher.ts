/**
 * 相册时空巡游三源渐进式数据获取器（群晖 NAS / 本机相册 / 离线演示沙盒）：
 * - 群晖铁律（P6）：相册固定经 `fetchNasPhotoAssetsPage` 调 `Browse.Item.list(album_id)`，严禁对相册调 `list_with_filter`；
 * - 命中 `geoIndexStore` 的条目毫秒级直出并统计 `indexHitRate`；
 * - 未命中部分先用 `planStratifiedSampleIndices` 均匀抽样代表帧执行第一波批量补全（100 ID/批，兼容 DSM 120 降级与 passphrase 互斥回退），
 *   第一时间回调 `onProgress` 点亮首屏版图，再流式补齐剩余批次并落盘本机索引。
 */
import type * as MediaLibraryTypes from 'expo-media-library';
import { Platform } from 'react-native';

import { requestLocalPhotoPermission } from '@/lib/photo-cull/localMediaProvider';
import { fetchNasPhotoAssetsPage } from '@/lib/photo-cull/nasPhotosProvider';
import {
  normalizePhotoMetadata,
  type SynologyItemMetadataRaw,
} from '@/lib/photo-cull/photoMetadata';
import {
  sharedSynologyMetadataCapabilityCache,
  shouldDowngradeSynologyAdditionalOnError120,
} from '@/lib/photo-cull/synologyMetadataStrategy';
import type { CullAsset, SynologyPhotosSpace } from '@/lib/photo-cull/types';
import { extractSynologyErrorReason } from '@/lib/synology/formEncoding';
import {
  buildNasBaseUrl,
  postSynologyForm,
  type NasServerConfig,
} from '@/lib/synology/nasKeychain';

import { loadDemoMapTourAssets } from './demoTourDataset.ts';
import {
  SYNOLOGY_GEO_BATCH_SIZE,
  buildGeoAssetFingerprint,
  buildSynologyGeoBatchGetParams,
  chunkSynologyItemIds,
  planStratifiedSampleIndices,
  resolveSynologyGeoConcurrency,
  type PersistedGeoIndexEntry,
  type SynologyGeoRouteKind,
} from './geoIndexPolicy.ts';
import {
  ensureGeoIndexHydrated,
  flushPersistedGeoIndexSync,
  getPersistedGeoEntry,
  recordPersistedGeoEntriesBatch,
  type GeoIndexWriteInput,
} from './geoIndexStore.ts';
import { normalizeCameraModelName } from './interpolation.ts';
import type { PhotoMapSourceKind, RawTourAssetInput, Wgs84Coord } from './types.ts';

const NAS_LIST_PAGE_SIZE = 200;
const LOCAL_LIST_PAGE_SIZE = 200;
const DEFAULT_MAX_NAS_ASSETS = 6_000;
const DEFAULT_MAX_LOCAL_ASSETS = 2_000;
const LOCAL_META_CONCURRENCY = 8;
const FIRST_WAVE_SAMPLE_BUDGET = 200;
const BACKFILL_PROGRESS_MIN_INTERVAL_MS = 650;

export interface GeoProgressiveProgress {
  phase: 'listing' | 'sample_wave' | 'backfill_wave' | 'completed';
  assets: RawTourAssetInput[];
  totalDiscovered: number;
  resolvedMetaCount: number;
  withCoordCount: number;
  indexHitCount: number;
  indexHitRate: number;
  isComplete: boolean;
}

export interface GeoProgressiveResult {
  assets: RawTourAssetInput[];
  totalDiscovered: number;
  resolvedMetaCount: number;
  withCoordCount: number;
  indexHitCount: number;
  indexHitRate: number;
  elapsedMs: number;
  aborted: boolean;
}

export interface LoadGeoTourAssetsOptions {
  source: PhotoMapSourceKind;
  nasCfg?: NasServerConfig;
  fotoSid?: string | null;
  nasSpace?: 'personal' | 'shared';
  nasBrowseMode?: 'timeline' | 'folder' | 'album';
  nasFolderId?: number;
  nasFolderPath?: string;
  nasAlbumId?: number;
  nasAlbumName?: string;
  nasAlbumPassphrase?: string;
  maxAssets?: number;
  routeKind?: SynologyGeoRouteKind;
  signal?: AbortSignal;
  onProgress?: (progress: GeoProgressiveProgress) => void;
}

interface SynoBatchGetResponse {
  list?: Array<{
    id?: number;
    additional?: SynologyItemMetadataRaw;
  }>;
}

function getMediaLibSafe(): typeof MediaLibraryTypes | null {
  if (Platform.OS === 'web') return null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('expo-media-library') as typeof MediaLibraryTypes;
  } catch {
    return null;
  }
}

function cullAssetToBaseTourInput(asset: CullAsset): RawTourAssetInput {
  return {
    id: asset.id,
    source: asset.source,
    mediaType: asset.mediaType,
    filename: asset.filename,
    uri: asset.previewUri || asset.uri,
    thumbUri: asset.thumbUri,
    previewUri: asset.previewUri,
    width: asset.width,
    height: asset.height,
    takenAtMs: asset.createdAt,
    ownerUserId: asset.ownerUserId,
    rating: asset.rating ?? 0,
    isScreenshot: asset.isScreenshot,
    groupStem: asset.groupStem,
    folderId: asset.folderId,
    synologyItemIds: asset.synologyItemIds ? [...asset.synologyItemIds] : undefined,
    subtitle: asset.subtitle,
    fileSize: asset.fileSize,
    durationSec: asset.durationSec,
  };
}

function applyCachedEntryToInput(target: RawTourAssetInput, entry: PersistedGeoIndexEntry): void {
  if (entry.lat !== undefined && entry.lon !== undefined) {
    const coord: Wgs84Coord = { lat: entry.lat, lon: entry.lon };
    if (entry.alt !== undefined) coord.alt = entry.alt;
    target.wgs84 = coord;
  }
  if (entry.place) target.placeLabel = entry.place;
  if (entry.city) target.cityLabel = entry.city;
  if (entry.cam) target.cameraModel = entry.cam;
  if (entry.tz) target.exifTzOffset = entry.tz;
}

function extractAddressLabels(address: Record<string, unknown> | null | undefined): {
  cityLabel?: string;
  placeLabel?: string;
} {
  if (!address || typeof address !== 'object') return {};
  const readStr = (keys: readonly string[]): string | undefined => {
    for (const k of keys) {
      const v = address[k];
      if (typeof v === 'string' && v.trim().length > 0) return v.trim();
    }
    return undefined;
  };
  const cityLabel = readStr(['city', 'town', 'state']);
  const landmark = readStr(['landmark', 'route', 'district']);
  const placeLabel =
    cityLabel && landmark && landmark !== cityLabel
      ? `${cityLabel} · ${landmark}`
      : landmark ?? cityLabel;
  return { cityLabel, placeLabel };
}

function resolveSynologyPrimaryItemId(asset: RawTourAssetInput): number | null {
  const fromList = asset.synologyItemIds?.[0];
  if (typeof fromList === 'number' && Number.isSafeInteger(fromList) && fromList > 0) {
    return fromList;
  }
  const match = /:(\d+)$/.exec(asset.id);
  if (match) {
    const parsed = Number(match[1]);
    if (Number.isSafeInteger(parsed) && parsed > 0) return parsed;
  }
  return null;
}

function countWithCoords(assets: readonly RawTourAssetInput[]): number {
  let count = 0;
  for (const a of assets) {
    if (a.wgs84 !== undefined) count += 1;
  }
  return count;
}

function emitSnapshot(
  onProgress: LoadGeoTourAssetsOptions['onProgress'],
  params: {
    phase: GeoProgressiveProgress['phase'];
    assets: readonly RawTourAssetInput[];
    resolvedMetaCount: number;
    indexHitCount: number;
    isComplete: boolean;
  },
): void {
  if (!onProgress) return;
  const totalDiscovered = params.assets.length;
  const indexHitRate =
    totalDiscovered > 0 ? Number((params.indexHitCount / totalDiscovered).toFixed(4)) : 0;
  onProgress({
    phase: params.phase,
    assets: params.assets.map((a) => (a.wgs84 ? { ...a, wgs84: { ...a.wgs84 } } : { ...a })),
    totalDiscovered,
    resolvedMetaCount: params.resolvedMetaCount,
    withCoordCount: countWithCoords(params.assets),
    indexHitCount: params.indexHitCount,
    indexHitRate,
    isComplete: params.isComplete,
  });
}

async function runPool<T>(
  items: readonly T[],
  concurrency: number,
  signal: AbortSignal | undefined,
  workerFn: (item: T) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;
  const poolSize = Math.max(1, Math.min(concurrency, items.length));
  let cursor = 0;

  const runner = async () => {
    while (true) {
      if (signal?.aborted) break;
      const idx = cursor;
      cursor += 1;
      if (idx >= items.length) break;
      await workerFn(items[idx]);
    }
  };

  await Promise.all(Array.from({ length: poolSize }, () => runner()));
}

async function fetchSynologyGeoBatchMap(params: {
  baseUrl: string;
  space: SynologyPhotosSpace;
  sid: string;
  batchIds: readonly number[];
  passphrase?: string;
}): Promise<Map<number, SynologyItemMetadataRaw>> {
  const result = new Map<number, SynologyItemMetadataRaw>();
  if (params.batchIds.length === 0) return result;

  const api =
    params.space === 'shared' ? 'SYNO.FotoTeam.Browse.Item' : 'SYNO.Foto.Browse.Item';
  const cleanPassphrase = params.passphrase?.trim();
  let includePassphrase = Boolean(cleanPassphrase);
  const initialMode = sharedSynologyMetadataCapabilityCache.getMode(params.baseUrl, api);

  let resp = await postSynologyForm<SynoBatchGetResponse>(
    params.baseUrl,
    '/webapi/entry.cgi',
    buildSynologyGeoBatchGetParams({
      space: params.space,
      itemIds: params.batchIds,
      sid: params.sid,
      additionalMode: initialMode,
      passphrase: includePassphrase ? cleanPassphrase : undefined,
    }),
  );

  // 相册 passphrase 被部分接口拒绝（错误码 120, name='passphrase'）时回退去掉 passphrase 重试
  if (!resp.success && resp.error?.code === 120 && includePassphrase) {
    const detail = extractSynologyErrorReason(resp.error?.errors);
    if (detail?.name === 'passphrase') {
      includePassphrase = false;
      resp = await postSynologyForm<SynoBatchGetResponse>(
        params.baseUrl,
        '/webapi/entry.cgi',
        buildSynologyGeoBatchGetParams({
          space: params.space,
          itemIds: params.batchIds,
          sid: params.sid,
          additionalMode: initialMode,
        }),
      );
    }
  }

  // DSM 120 additional 降级并记忆能力缓存
  if (!resp.success && initialMode === 'full') {
    const detail = extractSynologyErrorReason(resp.error?.errors);
    if (shouldDowngradeSynologyAdditionalOnError120(resp.error?.code, detail?.name)) {
      const fallbackResp = await postSynologyForm<SynoBatchGetResponse>(
        params.baseUrl,
        '/webapi/entry.cgi',
        buildSynologyGeoBatchGetParams({
          space: params.space,
          itemIds: params.batchIds,
          sid: params.sid,
          additionalMode: 'fallback',
          passphrase: includePassphrase ? cleanPassphrase : undefined,
        }),
      );
      if (fallbackResp.success) {
        sharedSynologyMetadataCapabilityCache.markFallback(params.baseUrl, api);
      }
      resp = fallbackResp;
    }
  }

  if (!resp.success || !Array.isArray(resp.data?.list)) {
    return result;
  }

  for (const row of resp.data.list) {
    if (typeof row.id === 'number' && row.additional && typeof row.additional === 'object') {
      result.set(row.id, row.additional);
    }
  }
  return result;
}

function splitFirstWaveAndBackfill(missIndices: readonly number[]): {
  firstWave: number[];
  backfill: number[];
} {
  if (missIndices.length <= FIRST_WAVE_SAMPLE_BUDGET) {
    return { firstWave: [...missIndices], backfill: [] };
  }
  const samplePositions = new Set(
    planStratifiedSampleIndices(missIndices.length, FIRST_WAVE_SAMPLE_BUDGET),
  );
  const firstWave: number[] = [];
  const backfill: number[] = [];
  for (let i = 0; i < missIndices.length; i += 1) {
    if (samplePositions.has(i)) firstWave.push(missIndices[i]);
    else backfill.push(missIndices[i]);
  }
  return { firstWave, backfill };
}

/**
 * 渐进式加载时空巡游资产与 GPS / 相机型号 / 时区元数据。
 */
export async function loadGeoTourAssetsProgressive(
  options: LoadGeoTourAssetsOptions,
): Promise<GeoProgressiveResult> {
  const startedAt = Date.now();

  // ── 1. 离线演示沙盒：毫秒级直出 ──
  if (options.source === 'demo') {
    const demoAssets = loadDemoMapTourAssets();
    emitSnapshot(options.onProgress, {
      phase: 'completed',
      assets: demoAssets,
      resolvedMetaCount: demoAssets.length,
      indexHitCount: 0,
      isComplete: true,
    });
    return {
      assets: demoAssets,
      totalDiscovered: demoAssets.length,
      resolvedMetaCount: demoAssets.length,
      withCoordCount: countWithCoords(demoAssets),
      indexHitCount: 0,
      indexHitRate: 0,
      elapsedMs: Math.max(0, Date.now() - startedAt),
      aborted: Boolean(options.signal?.aborted),
    };
  }

  await ensureGeoIndexHydrated();

  // ── 2. 群晖 Synology Photos 数据源（严守 P6 铁律：相册固定调 Browse.Item.list） ──
  if (options.source === 'synology') {
    const { nasCfg, fotoSid } = options;
    if (!nasCfg || !fotoSid) {
      throw new Error('群晖时空巡游缺少有效的 NAS 连接配置或 Photos 会话');
    }

    const browseMode = options.nasBrowseMode ?? 'timeline';
    const space: SynologyPhotosSpace =
      browseMode === 'album' ? 'personal' : options.nasSpace ?? 'shared';
    const maxAssets = Math.max(1, options.maxAssets ?? DEFAULT_MAX_NAS_ASSETS);

    const rawCullAssets: CullAsset[] = [];
    let offset = 0;
    while (!options.signal?.aborted && rawCullAssets.length < maxAssets) {
      const pageLimit = Math.min(NAS_LIST_PAGE_SIZE, maxAssets - rawCullAssets.length);
      // 严禁传 ratingValues，确保相册与列表始终走标准 Browse.Item.list，绝不对相册调 list_with_filter
      const page = await fetchNasPhotoAssetsPage(nasCfg, fotoSid, {
        space,
        browseMode,
        folderId: options.nasFolderId,
        folderPath: options.nasFolderPath,
        albumId: options.nasAlbumId,
        albumName: options.nasAlbumName,
        albumPassphrase: options.nasAlbumPassphrase,
        sortOrder: 'oldest',
        offset,
        limit: pageLimit,
        enableStemGrouping: true,
      });

      rawCullAssets.push(...page.assets);
      offset = page.nextOffset;
      if (!page.hasMore || page.rawCount <= 0) break;
    }

    const assets: RawTourAssetInput[] = rawCullAssets.map(cullAssetToBaseTourInput);
    const fingerprints = assets.map((a) =>
      buildGeoAssetFingerprint({
        takenAtMs: a.takenAtMs,
        fileSize: a.fileSize,
        width: a.width,
        height: a.height,
      }),
    );

    let indexHitCount = 0;
    let resolvedMetaCount = 0;
    const missIndices: number[] = [];

    for (let i = 0; i < assets.length; i += 1) {
      const cached = getPersistedGeoEntry(assets[i].id, fingerprints[i]);
      if (cached) {
        applyCachedEntryToInput(assets[i], cached);
        indexHitCount += 1;
        resolvedMetaCount += 1;
      } else {
        missIndices.push(i);
      }
    }

    if (indexHitCount > 0 || missIndices.length > 0) {
      emitSnapshot(options.onProgress, {
        phase: 'listing',
        assets,
        resolvedMetaCount,
        indexHitCount,
        isComplete: missIndices.length === 0,
      });
    }

    if (missIndices.length > 0 && !options.signal?.aborted) {
      const baseUrl = buildNasBaseUrl(nasCfg);
      const inferRouteFromCfg = (): SynologyGeoRouteKind => {
        if (nasCfg.resolvedRoute === 'lan_smartdns' || nasCfg.resolvedRoute === 'lan_ip') {
          return 'lan';
        }
        if (nasCfg.resolvedRoute === 'wan_direct' || nasCfg.connectionMode === 'direct') {
          return 'direct';
        }
        if (nasCfg.resolvedRoute === 'relay') {
          return 'relay';
        }
        return 'unknown';
      };
      const effectiveRoute: SynologyGeoRouteKind = options.routeKind ?? inferRouteFromCfg();
      const concurrency = resolveSynologyGeoConcurrency(effectiveRoute);
      const { firstWave, backfill } = splitFirstWaveAndBackfill(missIndices);

      const hydrateWave = async (
        waveIndices: readonly number[],
        phase: 'sample_wave' | 'backfill_wave',
      ) => {
        if (waveIndices.length === 0 || options.signal?.aborted) return;
        let lastBackfillEmitMs = Date.now();
        const indicesByItemId = new Map<number, number[]>();
        const itemIds: number[] = [];

        for (const assetIdx of waveIndices) {
          const itemId = resolveSynologyPrimaryItemId(assets[assetIdx]);
          if (itemId === null) {
            resolvedMetaCount += 1;
            continue;
          }
          const bucket = indicesByItemId.get(itemId);
          if (bucket) {
            bucket.push(assetIdx);
          } else {
            indicesByItemId.set(itemId, [assetIdx]);
            itemIds.push(itemId);
          }
        }

        const batches = chunkSynologyItemIds(itemIds, SYNOLOGY_GEO_BATCH_SIZE);
        await runPool(batches, concurrency, options.signal, async (batchIds) => {
          if (options.signal?.aborted) return;
          const metaMap = await fetchSynologyGeoBatchMap({
            baseUrl,
            space,
            sid: fotoSid,
            batchIds,
            passphrase: browseMode === 'album' ? options.nasAlbumPassphrase : undefined,
          });

          const toPersist: GeoIndexWriteInput[] = [];
          for (const itemId of batchIds) {
            const targetIndices = indicesByItemId.get(itemId) ?? [];
            const synoMeta = metaMap.get(itemId) ?? null;

            for (const idx of targetIndices) {
              const target = assets[idx];
              const cullBase = rawCullAssets[idx];
              if (synoMeta) {
                const normalized = normalizePhotoMetadata({
                  asset: cullBase,
                  synologyAdditional: synoMeta,
                });
                const normCam = normalizeCameraModelName(normalized.camera.cameraDisplay);
                if (normCam) target.cameraModel = normCam;
                if (normalized.captureTime.timezoneOffset) {
                  target.exifTzOffset = normalized.captureTime.timezoneOffset;
                }
                if (
                  normalized.location.hasCoordinates &&
                  normalized.location.latitude !== undefined &&
                  normalized.location.longitude !== undefined
                ) {
                  target.wgs84 = {
                    lat: normalized.location.latitude,
                    lon: normalized.location.longitude,
                    ...(normalized.location.altitudeMeters !== undefined
                      ? { alt: normalized.location.altitudeMeters }
                      : {}),
                  };
                }
                const addr = extractAddressLabels(synoMeta.address);
                if (addr.cityLabel) target.cityLabel = addr.cityLabel;
                if (addr.placeLabel) {
                  target.placeLabel = addr.placeLabel;
                } else if (normalized.location.placeDisplay) {
                  target.placeLabel = normalized.location.placeDisplay;
                }
              }

              resolvedMetaCount += 1;
              toPersist.push({
                id: target.id,
                t: target.takenAtMs,
                lat: target.wgs84?.lat,
                lon: target.wgs84?.lon,
                alt: target.wgs84?.alt,
                place: target.placeLabel,
                city: target.cityLabel,
                cam: target.cameraModel,
                tz: target.exifTzOffset,
                fp: fingerprints[idx],
              });
            }
          }

          recordPersistedGeoEntriesBatch(toPersist);
          if (phase === 'backfill_wave') {
            const nowMs = Date.now();
            if (nowMs - lastBackfillEmitMs >= BACKFILL_PROGRESS_MIN_INTERVAL_MS) {
              lastBackfillEmitMs = nowMs;
              emitSnapshot(options.onProgress, {
                phase: 'backfill_wave',
                assets,
                resolvedMetaCount,
                indexHitCount,
                isComplete: false,
              });
            }
          }
        });

        if (phase === 'sample_wave' && !options.signal?.aborted) {
          emitSnapshot(options.onProgress, {
            phase: 'sample_wave',
            assets,
            resolvedMetaCount,
            indexHitCount,
            isComplete: backfill.length === 0,
          });
        }
      };

      await hydrateWave(firstWave, 'sample_wave');
      await hydrateWave(backfill, 'backfill_wave');
      flushPersistedGeoIndexSync();
    }

    const aborted = Boolean(options.signal?.aborted);
    emitSnapshot(options.onProgress, {
      phase: 'completed',
      assets,
      resolvedMetaCount,
      indexHitCount,
      isComplete: !aborted,
    });

    const totalDiscovered = assets.length;
    return {
      assets,
      totalDiscovered,
      resolvedMetaCount,
      withCoordCount: countWithCoords(assets),
      indexHitCount,
      indexHitRate:
        totalDiscovered > 0 ? Number((indexHitCount / totalDiscovered).toFixed(4)) : 0,
      elapsedMs: Math.max(0, Date.now() - startedAt),
      aborted,
    };
  }

  // ── 3. 本机系统相册数据源（直接读 Query 元数据 + Asset.getLocation，零 getUri / getExif 原图解码） ──
  const lib = getMediaLibSafe();
  if (!lib) {
    throw new Error('本机系统相册仅支持 iOS / Android 真机与模拟器，请切换为「演示沙盒」或「NAS 相册」');
  }
  const perm = await requestLocalPhotoPermission();
  if (!perm.granted) {
    throw new Error('尚未授予系统相册访问权限，请前往系统设置开启照片读取权限');
  }

  const maxLocalAssets = Math.max(1, options.maxAssets ?? DEFAULT_MAX_LOCAL_ASSETS);
  const assets: RawTourAssetInput[] = [];
  let localOffset = 0;

  while (!options.signal?.aborted && assets.length < maxLocalAssets) {
    const limit = Math.min(LOCAL_LIST_PAGE_SIZE, maxLocalAssets - assets.length);
    const metas = await new lib.Query()
      .within(lib.AssetField.MEDIA_TYPE, [lib.MediaType.IMAGE, lib.MediaType.VIDEO])
      .orderBy({ key: lib.AssetField.CREATION_TIME, ascending: true })
      .offset(localOffset)
      .limit(limit)
      .exeForMetadata();

    for (const meta of metas) {
      const filename = meta.filename ?? `${meta.id}.jpg`;
      const isVideo = meta.mediaType === lib.MediaType.VIDEO;
      const isScreenshot =
        (Array.isArray(meta.mediaSubtypes) &&
          meta.mediaSubtypes.includes(lib.MediaSubtype.SCREENSHOT)) ||
        /^screenshot/i.test(filename) ||
        filename.toLowerCase().includes('screenshot');
      const width = meta.width ?? 1200;
      const height = meta.height ?? 1600;
      const durationSec = isVideo ? Math.round((meta.duration ?? 0) / 1000) : undefined;
      const estimatedBytes = isVideo
        ? Math.max(4_000_000, Math.round((durationSec || 5) * 2_200_000))
        : Math.max(600_000, Math.round((width * height) / 4));

      assets.push({
        id: meta.id,
        source: 'local',
        mediaType: isVideo ? 'video' : 'photo',
        filename,
        uri: meta.id,
        thumbUri: meta.id,
        previewUri: meta.id,
        width,
        height,
        takenAtMs: meta.creationTime ?? meta.modificationTime ?? Date.now(),
        rating: 0,
        isScreenshot,
        subtitle: isVideo ? `视频 · ${durationSec ?? 0}s` : '本机相册',
        fileSize: estimatedBytes,
        durationSec,
      });
    }

    localOffset += metas.length;
    if (metas.length < limit || metas.length === 0) break;
  }

  const fingerprints = assets.map((a) =>
    buildGeoAssetFingerprint({
      takenAtMs: a.takenAtMs,
      fileSize: a.fileSize,
      width: a.width,
      height: a.height,
    }),
  );

  let indexHitCount = 0;
  let resolvedMetaCount = 0;
  const missIndices: number[] = [];

  for (let i = 0; i < assets.length; i += 1) {
    const cached = getPersistedGeoEntry(assets[i].id, fingerprints[i]);
    if (cached) {
      applyCachedEntryToInput(assets[i], cached);
      indexHitCount += 1;
      resolvedMetaCount += 1;
    } else {
      missIndices.push(i);
    }
  }

  if (indexHitCount > 0 || missIndices.length > 0) {
    emitSnapshot(options.onProgress, {
      phase: 'listing',
      assets,
      resolvedMetaCount,
      indexHitCount,
      isComplete: missIndices.length === 0,
    });
  }

  if (missIndices.length > 0 && !options.signal?.aborted) {
    const { firstWave, backfill } = splitFirstWaveAndBackfill(missIndices);

    const hydrateLocalWave = async (
      waveIndices: readonly number[],
      phase: 'sample_wave' | 'backfill_wave',
    ) => {
      if (waveIndices.length === 0 || options.signal?.aborted) return;
      const pendingWrites: GeoIndexWriteInput[] = [];
      let lastBackfillEmitMs = Date.now();

      await runPool(waveIndices, LOCAL_META_CONCURRENCY, options.signal, async (idx) => {
        if (options.signal?.aborted) return;
        const target = assets[idx];
        try {
          const assetObj = new lib.Asset(target.id);
          // 仅读取 PhotoKit 数据库内存中的 location 属性，绝不调 getExif() 避免触发 requestContentEditingInput 全图解码与 iCloud 下载
          const rawLoc = await assetObj.getLocation().catch(() => null);
          if (
            rawLoc &&
            typeof rawLoc.latitude === 'number' &&
            typeof rawLoc.longitude === 'number' &&
            Number.isFinite(rawLoc.latitude) &&
            Number.isFinite(rawLoc.longitude)
          ) {
            target.wgs84 = {
              lat: rawLoc.latitude,
              lon: rawLoc.longitude,
            };
          }
        } catch {
          // 单张本机 Location 读取异常不阻塞队列
        }

        resolvedMetaCount += 1;
        pendingWrites.push({
          id: target.id,
          t: target.takenAtMs,
          lat: target.wgs84?.lat,
          lon: target.wgs84?.lon,
          alt: target.wgs84?.alt,
          cam: target.cameraModel,
          tz: target.exifTzOffset,
          fp: fingerprints[idx],
        });

        if (phase === 'backfill_wave') {
          const nowMs = Date.now();
          if (nowMs - lastBackfillEmitMs >= BACKFILL_PROGRESS_MIN_INTERVAL_MS) {
            lastBackfillEmitMs = nowMs;
            emitSnapshot(options.onProgress, {
              phase: 'backfill_wave',
              assets,
              resolvedMetaCount,
              indexHitCount,
              isComplete: false,
            });
          }
        }
      });

      recordPersistedGeoEntriesBatch(pendingWrites);
      emitSnapshot(options.onProgress, {
        phase,
        assets,
        resolvedMetaCount,
        indexHitCount,
        isComplete: phase === 'backfill_wave' || backfill.length === 0,
      });
    };

    await hydrateLocalWave(firstWave, 'sample_wave');
    await hydrateLocalWave(backfill, 'backfill_wave');
    flushPersistedGeoIndexSync();
  }

  const aborted = Boolean(options.signal?.aborted);
  emitSnapshot(options.onProgress, {
    phase: 'completed',
    assets,
    resolvedMetaCount,
    indexHitCount,
    isComplete: !aborted,
  });

  const totalDiscovered = assets.length;
  return {
    assets,
    totalDiscovered,
    resolvedMetaCount,
    withCoordCount: countWithCoords(assets),
    indexHitCount,
    indexHitRate:
      totalDiscovered > 0 ? Number((indexHitCount / totalDiscovered).toFixed(4)) : 0,
    elapsedMs: Math.max(0, Date.now() - startedAt),
    aborted,
  };
}
