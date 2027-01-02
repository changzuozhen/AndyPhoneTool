/**
 * 相册时空巡游（Photo Map Tour）渐进式逆地理富化 Hook：
 * - 优先对当前焦点照片所在网格即时调用原生 `CLGeocoder` 批量解析真实城市/区县/街道/地标；
 * - 后台受控队列按 ~110m 网格去重补齐其余缺失地名点，并原子写回 `geo-timeline-index` 持久化索引；
 * - 演示沙盒或已有有效地名的 NAS 资产直接跳过，零阻塞主线程。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Platform } from 'react-native';
import { reverseGeocodeStageCoords } from 'photo-map-stage';

import { buildGeoAssetFingerprint } from '@/lib/photo-map-tour/geoIndexPolicy';
import { recordPersistedGeoEntriesBatch } from '@/lib/photo-map-tour/geoIndexStore';
import {
  composePlaceHierarchy,
  isRawFallbackNoise,
} from '@/lib/photo-map-tour/placeTimeFormatter';
import type { RawTourAssetInput } from '@/lib/photo-map-tour/types';

interface ResolvedGridPlace {
  city: string;
  fullPlace: string;
}

const IMMEDIATE_BATCH_SIZE = 4;
const BACKGROUND_BATCH_SIZE = 5;
const BACKGROUND_BATCH_DELAY_MS = 320;

function toGridKey(lat: number, lon: number): string {
  return `${lat.toFixed(3)},${lon.toFixed(3)}`;
}

function sleepWithAbort(ms: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export function useTourPlaceEnrichment(
  rawAssets: readonly RawTourAssetInput[],
  focusedAssetId: string | null,
): RawTourAssetInput[] {
  const resolvedGridRef = useRef<Map<string, ResolvedGridPlace>>(new Map());
  const failedGridRef = useRef<Set<string>>(new Set());
  const [enrichTick, setEnrichTick] = useState(0);

  const latestRawRef = useRef(rawAssets);
  latestRawRef.current = rawAssets;
  const focusedRef = useRef(focusedAssetId);
  focusedRef.current = focusedAssetId;

  const focusedGridKey = useMemo(() => {
    if (!focusedAssetId) return null;
    const hit = rawAssets.find((a) => a.id === focusedAssetId);
    if (!hit?.wgs84 || !isRawFallbackNoise(hit.placeLabel)) return null;
    return toGridKey(hit.wgs84.lat, hit.wgs84.lon);
  }, [focusedAssetId, rawAssets]);

  useEffect(() => {
    if (Platform.OS !== 'ios' || rawAssets.length === 0) return undefined;

    const candidates = new Map<string, { lat: number; lon: number }>();
    for (const asset of rawAssets) {
      if (asset.source === 'demo' || !asset.wgs84) continue;
      if (!isRawFallbackNoise(asset.placeLabel)) continue;
      const key = toGridKey(asset.wgs84.lat, asset.wgs84.lon);
      if (resolvedGridRef.current.has(key) || failedGridRef.current.has(key)) continue;
      if (!candidates.has(key)) {
        candidates.set(key, { lat: asset.wgs84.lat, lon: asset.wgs84.lon });
      }
    }

    if (candidates.size === 0) return undefined;

    const queueKeys = [...candidates.keys()];
    if (focusedGridKey && candidates.has(focusedGridKey)) {
      const idx = queueKeys.indexOf(focusedGridKey);
      if (idx > 0) {
        queueKeys.splice(idx, 1);
        queueKeys.unshift(focusedGridKey);
      }
    }

    const controller = new AbortController();

    (async () => {
      let cursor = 0;
      let isFirstBatch = true;

      while (cursor < queueKeys.length && !controller.signal.aborted) {
        // 若用户已跳到队中尚未解析的新网格，实时插队到当前游标最前
        const curFocusId = focusedRef.current;
        if (curFocusId) {
          const focusAsset = latestRawRef.current.find((a) => a.id === curFocusId);
          if (focusAsset?.wgs84) {
            const fKey = toGridKey(focusAsset.wgs84.lat, focusAsset.wgs84.lon);
            const fIdx = queueKeys.indexOf(fKey, cursor);
            if (fIdx > cursor) {
              queueKeys.splice(fIdx, 1);
              queueKeys.splice(cursor, 0, fKey);
            }
          }
        }

        const batchSize = isFirstBatch ? IMMEDIATE_BATCH_SIZE : BACKGROUND_BATCH_SIZE;
        isFirstBatch = false;
        const batchKeys = queueKeys.slice(cursor, cursor + batchSize);
        cursor += batchKeys.length;

        const reqItems = batchKeys
          .map((key) => {
            const coord = candidates.get(key);
            return coord ? { key, lat: coord.lat, lon: coord.lon } : null;
          })
          .filter((v): v is { key: string; lat: number; lon: number } => v !== null);

        if (reqItems.length === 0) continue;

        const results = await reverseGeocodeStageCoords(reqItems);
        if (controller.signal.aborted) return;

        const returnedKeys = new Set<string>();
        const newlyResolved = new Map<string, ResolvedGridPlace>();
        for (const item of results) {
          returnedKeys.add(item.key);
          const hierarchy = composePlaceHierarchy({
            city: item.city,
            district: item.district,
            street: item.street,
            poi: item.poi,
          });
          if (!isRawFallbackNoise(hierarchy.fullPlace) && hierarchy.fullPlace !== '旅途停留点') {
            const resolved: ResolvedGridPlace = {
              city: hierarchy.city,
              fullPlace: hierarchy.fullPlace,
            };
            resolvedGridRef.current.set(item.key, resolved);
            newlyResolved.set(item.key, resolved);
          } else {
            failedGridRef.current.add(item.key);
          }
        }
        for (const req of reqItems) {
          if (!returnedKeys.has(req.key)) {
            failedGridRef.current.add(req.key);
          }
        }

        if (newlyResolved.size > 0) {
          const writes = [];
          for (const asset of latestRawRef.current) {
            if (!asset.wgs84 || asset.source === 'demo') continue;
            const gKey = toGridKey(asset.wgs84.lat, asset.wgs84.lon);
            const hit = newlyResolved.get(gKey);
            if (!hit) continue;
            writes.push({
              id: asset.id,
              t: asset.takenAtMs,
              lat: asset.wgs84.lat,
              lon: asset.wgs84.lon,
              alt: asset.wgs84.alt,
              place: hit.fullPlace,
              city: hit.city,
              cam: asset.cameraModel,
              tz: asset.exifTzOffset,
              fp: buildGeoAssetFingerprint({
                takenAtMs: asset.takenAtMs,
                fileSize: asset.fileSize,
                width: asset.width,
                height: asset.height,
              }),
            });
          }
          if (writes.length > 0) {
            recordPersistedGeoEntriesBatch(writes);
          }
          setEnrichTick((t) => t + 1);
        }

        if (cursor < queueKeys.length) {
          const ok = await sleepWithAbort(BACKGROUND_BATCH_DELAY_MS, controller.signal);
          if (!ok) return;
        }
      }
    })();

    return () => {
      controller.abort();
    };
  }, [rawAssets, focusedGridKey]);

  return useMemo(() => {
    if (enrichTick === 0 && resolvedGridRef.current.size === 0) {
      return rawAssets as RawTourAssetInput[];
    }
    let changed = false;
    const mapped = rawAssets.map((asset) => {
      if (!asset.wgs84 || !isRawFallbackNoise(asset.placeLabel)) return asset;
      const hit = resolvedGridRef.current.get(toGridKey(asset.wgs84.lat, asset.wgs84.lon));
      if (!hit) return asset;
      changed = true;
      return {
        ...asset,
        placeLabel: hit.fullPlace,
        cityLabel: isRawFallbackNoise(asset.cityLabel) ? hit.city : asset.cityLabel,
      };
    });
    return changed ? mapped : (rawAssets as RawTourAssetInput[]);
  }, [enrichTick, rawAssets]);
}
