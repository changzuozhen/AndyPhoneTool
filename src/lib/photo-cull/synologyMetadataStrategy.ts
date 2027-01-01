/**
 * 群晖 Photos Item.get 元数据 `additional` 能力降级缓存策略（零 React Native / expo-* 依赖）。
 * - 按 `(baseUrl, api)` 记忆 DSM 120 (`additional/condition`) 降级状态，
 *   避免后续每张照片都重复发送全量 additional 触发 120 错误重试与双倍中继往返。
 * - 支持清空缓存以便切换 NAS、重置 API info 或 DSM 升级后重新探测。
 */

export const FULL_SYNOLOGY_ADDITIONAL =
  '["resolution","rating","exif","gps","address","video_meta","orientation"]';
export const FALLBACK_SYNOLOGY_ADDITIONAL = '["resolution","exif","gps"]';

export type SynologyAdditionalMode = 'full' | 'fallback';

export function buildSynologyMetadataEndpointKey(baseUrl: string, api: string): string {
  return `${baseUrl.trim().replace(/\/+$/, '').toLowerCase()}::${api.trim()}`;
}

export function buildSynologyMetadataInFlightKey(params: {
  baseUrl: string;
  api: string;
  itemId: number;
  hasPassphrase: boolean;
}): string {
  return `${buildSynologyMetadataEndpointKey(params.baseUrl, params.api)}::${params.itemId}::${
    params.hasPassphrase ? 'p' : 'n'
  }`;
}

export function shouldDowngradeSynologyAdditionalOnError120(
  errorCode: number | undefined,
  errorParamName: string | undefined,
): boolean {
  if (errorCode !== 120) return false;
  return !errorParamName || errorParamName === 'additional';
}

export interface SynologyMetadataCapabilityCache {
  getMode(baseUrl: string, api: string): SynologyAdditionalMode;
  markFallback(baseUrl: string, api: string): void;
  clear(): void;
  size(): number;
}

export function createSynologyMetadataCapabilityCache(): SynologyMetadataCapabilityCache {
  const modeByEndpoint = new Map<string, SynologyAdditionalMode>();

  return {
    getMode(baseUrl: string, api: string): SynologyAdditionalMode {
      const key = buildSynologyMetadataEndpointKey(baseUrl, api);
      return modeByEndpoint.get(key) ?? 'full';
    },
    markFallback(baseUrl: string, api: string): void {
      const key = buildSynologyMetadataEndpointKey(baseUrl, api);
      modeByEndpoint.set(key, 'fallback');
    },
    clear(): void {
      modeByEndpoint.clear();
    },
    size(): number {
      return modeByEndpoint.size;
    },
  };
}

export const sharedSynologyMetadataCapabilityCache = createSynologyMetadataCapabilityCache();

export function clearSynologyMetadataCapabilityCache(): void {
  sharedSynologyMetadataCapabilityCache.clear();
}
