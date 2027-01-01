export type NasTlsClientModuleEvents = Record<string, never>;

export type NativeTlsGetOptions = {
  url: string;
  headers?: Record<string, string>;
  pinnedSha256?: string;
  timeoutMs?: number;
};

export type NativeTlsPostFormOptions = {
  url: string;
  body: string;
  headers?: Record<string, string>;
  pinnedSha256?: string;
  timeoutMs?: number;
};

export type NativeTlsMultipartOptions = {
  url: string;
  fields: [string, string][];
  fileFieldName: string;
  fileUri: string;
  fileName: string;
  mimeType: string;
  pinnedSha256?: string;
  timeoutMs?: number;
};

export type NativeTlsDownloadOptions = {
  url: string;
  cacheKey: string;
  pinnedSha256?: string;
  timeoutMs?: number;
};

export type NativeTlsHttpResponse = {
  ok: boolean;
  status: number;
  bodyText: string;
  tlsUntrusted?: boolean;
  certFingerprint?: string;
  certSubject?: string;
  errorCode?: string;
  osErrorCode?: number;
  errorMessage?: string;
};

export type NativeTlsDownloadResponse = {
  ok: boolean;
  status: number;
  fileUri?: string;
  contentType?: string;
  tlsUntrusted?: boolean;
  certFingerprint?: string;
  certSubject?: string;
  errorCode?: string;
  osErrorCode?: number;
  errorMessage?: string;
};

export type NativeCacheScanEntry = {
  uri: string;
  name: string;
  relativePath: string;
  bucketId: 'image_cache_tls' | 'image_cache_engine';
  sizeBytes: number;
  modifiedAt: number;
  isOrphanTmp: boolean;
  isDuplicateLocalImg: boolean;
};

export type NativeCacheScanOptions = {
  includeEntries?: boolean;
  tlsOnly?: boolean;
};

export type NativeCacheScanResult = {
  totalBytes: number;
  totalFiles: number;
  tlsBytes: number;
  engineBytes: number;
  orphanTmpCount: number;
  duplicateImgCount: number;
  entries?: NativeCacheScanEntry[];
};

export interface NativeCacheGcOptions {
  softLimitBytes: number;
  targetBytes: number;
  softLimitFiles: number;
  targetFiles: number;
  orphanTmpMinAgeMs?: number;
  minDeleteAgeMs?: number;
  tlsOnly?: boolean;
  force?: boolean;
  protectedKeys?: string[];
  protectedUris?: string[];
  useBackgroundTask?: boolean;
}

export interface NativeCacheGcResult {
  ran: boolean;
  skipped: boolean;
  cancelled: boolean;
  reason?: string;
  scannedBytes: number;
  scannedFiles: number;
  deletedCount: number;
  freedBytes: number;
  remainingBytes: number;
  remainingFiles: number;
  deletedUris: string[];
  durationMs: number;
}

export type NativeStreamProxyRegisterOptions = {
  url: string;
  pinnedSha256?: string;
  cacheKey?: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
};

export type NativeStreamProxyRegisterResponse = {
  ok: boolean;
  proxyUrl?: string;
  token?: string;
  errorCode?: string;
  errorMessage?: string;
};

export type NativeVideoFrameExtractOptions = {
  url: string;
  cacheKey: string;
  pinnedSha256?: string;
  headers?: Record<string, string>;
  maxDimensionPx?: number;
  timeSec?: number;
  timeoutMs?: number;
};

export type NativeVideoFrameExtractResponse = {
  ok: boolean;
  fileUri?: string;
  width?: number;
  height?: number;
  durationSec?: number;
  cached?: boolean;
  errorCode?: string;
  errorMessage?: string;
};
