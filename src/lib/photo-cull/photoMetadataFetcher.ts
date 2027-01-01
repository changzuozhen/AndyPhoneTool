/**
 * 照片富元数据读取器（Instant 基线 + 按需异步 EXIF / GPS / 群晖详细信息补全）。
 * - `demo`: 为演示沙盒样片提供拟真单反/手机 EXIF 与西湖/上海 GPS；截图与视频平滑降级。
 * - `local`: 在非 Web 端通过 Expo SDK 58 `expo-media-library` OOP `new Asset(id)` 读取 `getExif()` 与 `getLocation()`。
 * - `synology`: 调用 `SYNO.Foto(Team).Browse.Item` `method=get` 拉取 `exif`/`gps`/`address`/`video_meta`/`orientation`，
 *   兼容 DSM 120 `additional` 降级与可选相册 `passphrase`，任何异常均安全回退至基线元数据。
 */
import type * as MediaLibraryTypes from 'expo-media-library';
import { Platform } from 'react-native';

import { extractSynologyErrorReason } from '@/lib/synology/formEncoding';
import {
  buildNasBaseUrl,
  postSynologyForm,
  type NasServerConfig,
} from '@/lib/synology/nasKeychain';
import {
  normalizePhotoMetadata,
  type NormalizedPhotoMetadata,
  type SynologyItemMetadataRaw,
} from './photoMetadata';
import {
  FALLBACK_SYNOLOGY_ADDITIONAL,
  FULL_SYNOLOGY_ADDITIONAL,
  buildSynologyMetadataInFlightKey,
  sharedSynologyMetadataCapabilityCache,
  shouldDowngradeSynologyAdditionalOnError120,
} from './synologyMetadataStrategy';
import type { CullAsset, SynologyPhotosSpace } from './types';

export interface FetchAssetRichMetadataOptions {
  asset: CullAsset;
  nasCfg?: NasServerConfig;
  fotoSid?: string | null;
  nasSpace?: SynologyPhotosSpace;
  albumPassphrase?: string;
}

const synologyMetadataInFlight = new Map<string, Promise<NormalizedPhotoMetadata>>();

function getMediaLibSafe(): typeof MediaLibraryTypes | null {
  if (Platform.OS === 'web') return null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('expo-media-library') as typeof MediaLibraryTypes;
  } catch {
    return null;
  }
}

export function buildInstantAssetMetadata(asset: CullAsset): NormalizedPhotoMetadata {
  return normalizePhotoMetadata({ asset });
}

interface DemoMetadataPreset {
  rawExif: Record<string, unknown>;
  location: { latitude: number; longitude: number; altitude?: number | null };
  address: Record<string, unknown>;
}

const SONY_DEMO_PRESET: DemoMetadataPreset = {
  rawExif: {
    '{TIFF}': {
      Make: 'SONY',
      Model: 'SONY ILCE-7M4',
      Software: 'ILCE-7M4 v4.00',
    },
    '{Exif}': {
      LensModel: 'FE 35mm F1.4 GM',
      FocalLength: 35,
      FocalLenIn35mmFilm: 35,
      FNumber: 1.4,
      ExposureTime: 1 / 500,
      ISOSpeedRatings: [100],
      ExposureBiasValue: -0.3,
      Flash: 16,
      MeteringMode: 5,
      WhiteBalance: 0,
      ColorSpace: 1,
      OffsetTimeOriginal: '+08:00',
    },
    '{GPS}': {
      Latitude: 30.245,
      LatitudeRef: 'N',
      Longitude: 120.1408,
      LongitudeRef: 'E',
      Altitude: 18,
    },
  },
  location: {
    latitude: 30.245,
    longitude: 120.1408,
    altitude: 18,
  },
  address: {
    country: '中国',
    state: '浙江省',
    city: '杭州市',
    district: '西湖区',
    landmark: '西湖景区',
  },
};

const DEMO_PRESETS: Record<string, DemoMetadataPreset> = {
  'demo-cam-1': SONY_DEMO_PRESET,
  'demo-cam-2': SONY_DEMO_PRESET,
  'demo-cam-3': SONY_DEMO_PRESET,
  'demo-group-1': {
    rawExif: {
      '{TIFF}': {
        Make: 'Apple',
        Model: 'iPhone 13 Pro Max',
        Software: '18.2',
      },
      '{Exif}': {
        LensModel: 'iPhone 13 Pro Max back triple camera 5.7mm f/1.5',
        FocalLength: 5.7,
        FocalLenIn35mmFilm: 26,
        FNumber: 1.5,
        ExposureTime: 1 / 120,
        ISOSpeedRatings: [64],
        ExposureBiasValue: 0,
        Flash: 16,
        MeteringMode: 5,
        WhiteBalance: 0,
        ColorSpace: 65535,
        OffsetTimeOriginal: '+08:00',
      },
      '{GPS}': {
        Latitude: 31.2304,
        LatitudeRef: 'N',
        Longitude: 121.4737,
        LongitudeRef: 'E',
        Altitude: 12,
      },
    },
    location: {
      latitude: 31.2304,
      longitude: 121.4737,
      altitude: 12,
    },
    address: {
      country: '中国',
      state: '上海市',
      city: '上海市',
      district: '黄浦区',
    },
  },
};

function resolveSynologyPrimaryItemId(asset: CullAsset): number | null {
  const fromList = asset.synologyItemIds?.[0];
  if (typeof fromList === 'number' && Number.isFinite(fromList) && fromList > 0) {
    return Math.floor(fromList);
  }
  const match = /:(\d+)$/.exec(asset.id);
  if (match) {
    const parsed = Number(match[1]);
    if (Number.isFinite(parsed) && parsed > 0) return Math.floor(parsed);
  }
  return null;
}

function resolveSynologySpace(
  asset: CullAsset,
  override?: SynologyPhotosSpace,
): SynologyPhotosSpace {
  if (override === 'personal' || override === 'shared') return override;
  if (asset.id.startsWith('syno:personal:')) return 'personal';
  return 'shared';
}

function readLocationWithOptionalAltitude(
  loc: MediaLibraryTypes.Location | null,
): { latitude: number; longitude: number; altitude?: number | null } | null {
  if (
    !loc ||
    typeof loc.latitude !== 'number' ||
    typeof loc.longitude !== 'number' ||
    !Number.isFinite(loc.latitude) ||
    !Number.isFinite(loc.longitude)
  ) {
    return null;
  }
  const altCandidate = (loc as { altitude?: unknown }).altitude;
  const altitude =
    typeof altCandidate === 'number' && Number.isFinite(altCandidate) ? altCandidate : null;
  return {
    latitude: loc.latitude,
    longitude: loc.longitude,
    altitude,
  };
}

async function fetchLocalRichMetadata(asset: CullAsset): Promise<NormalizedPhotoMetadata> {
  const lib = getMediaLibSafe();
  if (!lib) {
    return buildInstantAssetMetadata(asset);
  }
  try {
    const assetObj = new lib.Asset(asset.id);
    const [rawExif, rawLocation] = await Promise.all([
      assetObj.getExif().catch(() => null),
      assetObj.getLocation().catch(() => null),
    ]);
    return normalizePhotoMetadata({
      asset,
      rawExif: rawExif && typeof rawExif === 'object' ? rawExif : null,
      location: readLocationWithOptionalAltitude(rawLocation),
    });
  } catch {
    return buildInstantAssetMetadata(asset);
  }
}

interface SynoItemGetResponse {
  list?: Array<{
    id?: number;
    additional?: SynologyItemMetadataRaw;
  }>;
}

async function fetchSynologyRichMetadata(
  options: FetchAssetRichMetadataOptions,
): Promise<NormalizedPhotoMetadata> {
  const { asset, nasCfg, fotoSid } = options;
  if (!nasCfg || !fotoSid) {
    return buildInstantAssetMetadata(asset);
  }
  const primaryId = resolveSynologyPrimaryItemId(asset);
  if (!primaryId) {
    return buildInstantAssetMetadata(asset);
  }

  const baseUrl = buildNasBaseUrl(nasCfg);
  const space = resolveSynologySpace(asset, options.nasSpace);
  const api = space === 'shared' ? 'SYNO.FotoTeam.Browse.Item' : 'SYNO.Foto.Browse.Item';
  const cleanPassphrase = options.albumPassphrase?.trim();
  const hasPassphrase = Boolean(cleanPassphrase);

  const inFlightKey = buildSynologyMetadataInFlightKey({
    baseUrl,
    api,
    itemId: primaryId,
    hasPassphrase,
  });
  const existingInFlight = synologyMetadataInFlight.get(inFlightKey);
  if (existingInFlight) {
    return existingInFlight;
  }

  const buildParams = (additional: string, includePassphrase: boolean): Record<string, string> => {
    const params: Record<string, string> = {
      api,
      version: '1',
      method: 'get',
      id: JSON.stringify([primaryId]),
      additional,
      _sid: fotoSid,
    };
    if (includePassphrase && cleanPassphrase) {
      params.passphrase = cleanPassphrase;
    }
    return params;
  };

  const task = (async (): Promise<NormalizedPhotoMetadata> => {
    try {
      let includePassphrase = hasPassphrase;
      const initialMode = sharedSynologyMetadataCapabilityCache.getMode(baseUrl, api);
      const initialAdditional =
        initialMode === 'fallback' ? FALLBACK_SYNOLOGY_ADDITIONAL : FULL_SYNOLOGY_ADDITIONAL;

      let resp = await postSynologyForm<SynoItemGetResponse>(
        baseUrl,
        '/webapi/entry.cgi',
        buildParams(initialAdditional, includePassphrase),
      );

      if (!resp.success && resp.error?.code === 120) {
        const detail = extractSynologyErrorReason(resp.error?.errors);
        if (detail?.name === 'passphrase' && includePassphrase) {
          includePassphrase = false;
          resp = await postSynologyForm<SynoItemGetResponse>(
            baseUrl,
            '/webapi/entry.cgi',
            buildParams(initialAdditional, false),
          );
        }
      }

      if (!resp.success && initialMode === 'full') {
        const detail = extractSynologyErrorReason(resp.error?.errors);
        if (shouldDowngradeSynologyAdditionalOnError120(resp.error?.code, detail?.name)) {
          const fallbackResp = await postSynologyForm<SynoItemGetResponse>(
            baseUrl,
            '/webapi/entry.cgi',
            buildParams(FALLBACK_SYNOLOGY_ADDITIONAL, includePassphrase),
          );
          if (fallbackResp.success) {
            // 仅在降级请求确实成功时按 (baseUrl, api) 持久化缓存，避免瞬时异常误锁降级态
            sharedSynologyMetadataCapabilityCache.markFallback(baseUrl, api);
          }
          resp = fallbackResp;
        }
      }

      if (!resp.success) {
        return buildInstantAssetMetadata(asset);
      }

      const additional = resp.data?.list?.[0]?.additional ?? null;
      if (!additional) {
        return buildInstantAssetMetadata(asset);
      }

      return normalizePhotoMetadata({
        asset,
        synologyAdditional: additional,
      });
    } catch {
      return buildInstantAssetMetadata(asset);
    } finally {
      synologyMetadataInFlight.delete(inFlightKey);
    }
  })();

  synologyMetadataInFlight.set(inFlightKey, task);
  return task;
}

export async function fetchAssetRichMetadata(
  options: FetchAssetRichMetadataOptions,
): Promise<NormalizedPhotoMetadata> {
  const { asset } = options;

  if (asset.source === 'demo') {
    const preset = DEMO_PRESETS[asset.id];
    if (!preset) {
      return buildInstantAssetMetadata(asset);
    }
    return normalizePhotoMetadata({
      asset,
      rawExif: preset.rawExif,
      location: preset.location,
      synologyAdditional: { address: preset.address },
    });
  }

  if (asset.source === 'local') {
    return fetchLocalRichMetadata(asset);
  }

  if (asset.source === 'synology') {
    return fetchSynologyRichMetadata(options);
  }

  return buildInstantAssetMetadata(asset);
}
