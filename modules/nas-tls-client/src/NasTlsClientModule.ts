import { NativeModule, requireOptionalNativeModule } from 'expo';

import type {
  NasTlsClientModuleEvents,
  NativeCacheGcOptions,
  NativeCacheGcResult,
  NativeCacheScanOptions,
  NativeCacheScanResult,
  NativeTlsDownloadOptions,
  NativeTlsDownloadResponse,
  NativeTlsGetOptions,
  NativeTlsHttpResponse,
  NativeTlsMultipartOptions,
  NativeTlsPostFormOptions,
} from './NasTlsClient.types';

function makeSkippedGcResult(reason: string): NativeCacheGcResult {
  return {
    ran: false,
    skipped: true,
    cancelled: false,
    reason,
    scannedBytes: 0,
    scannedFiles: 0,
    deletedCount: 0,
    freedBytes: 0,
    remainingBytes: 0,
    remainingFiles: 0,
    deletedUris: [],
    durationMs: 0,
  };
}

declare class NativeNasTlsClientModule extends NativeModule<NasTlsClientModuleEvents> {
  isSupported(): boolean;
  getTextAsync(options: NativeTlsGetOptions): Promise<NativeTlsHttpResponse>;
  postFormAsync(options: NativeTlsPostFormOptions): Promise<NativeTlsHttpResponse>;
  uploadMultipartAsync(options: NativeTlsMultipartOptions): Promise<NativeTlsHttpResponse>;
  downloadToCacheAsync(options: NativeTlsDownloadOptions): Promise<NativeTlsDownloadResponse>;
  getExternalCacheDirUri(): string | null;
  launchAppPackageAsync(packageName: string): Promise<boolean>;
  scanImageCachesAsync(options?: NativeCacheScanOptions): Promise<NativeCacheScanResult>;
  pruneImageCachesBackgroundAsync(options: NativeCacheGcOptions): Promise<NativeCacheGcResult>;
}

const nativeModule = requireOptionalNativeModule<NativeNasTlsClientModule>('NasTlsClient');

const safeNasTlsClient = {
  isSupported(): boolean {
    if (!nativeModule || typeof nativeModule.isSupported !== 'function') {
      return false;
    }
    try {
      return nativeModule.isSupported();
    } catch {
      return false;
    }
  },

  async getTextAsync(options: NativeTlsGetOptions): Promise<NativeTlsHttpResponse | null> {
    if (!nativeModule || typeof nativeModule.getTextAsync !== 'function') {
      return null;
    }
    try {
      return await nativeModule.getTextAsync(options);
    } catch (err) {
      return {
        ok: false,
        status: 0,
        bodyText: '',
        errorCode: 'NETWORK_ERROR',
        errorMessage: err instanceof Error ? err.message : String(err),
      };
    }
  },

  async postFormAsync(options: NativeTlsPostFormOptions): Promise<NativeTlsHttpResponse | null> {
    if (!nativeModule || typeof nativeModule.postFormAsync !== 'function') {
      return null;
    }
    try {
      return await nativeModule.postFormAsync(options);
    } catch (err) {
      return {
        ok: false,
        status: 0,
        bodyText: '',
        errorCode: 'NETWORK_ERROR',
        errorMessage: err instanceof Error ? err.message : String(err),
      };
    }
  },

  async uploadMultipartAsync(
    options: NativeTlsMultipartOptions,
  ): Promise<NativeTlsHttpResponse | null> {
    if (!nativeModule || typeof nativeModule.uploadMultipartAsync !== 'function') {
      return null;
    }
    try {
      return await nativeModule.uploadMultipartAsync(options);
    } catch (err) {
      return {
        ok: false,
        status: 0,
        bodyText: '',
        errorCode: 'NETWORK_ERROR',
        errorMessage: err instanceof Error ? err.message : String(err),
      };
    }
  },

  async downloadToCacheAsync(
    options: NativeTlsDownloadOptions,
  ): Promise<NativeTlsDownloadResponse | null> {
    if (!nativeModule || typeof nativeModule.downloadToCacheAsync !== 'function') {
      return null;
    }
    try {
      return await nativeModule.downloadToCacheAsync(options);
    } catch (err) {
      return {
        ok: false,
        status: 0,
        errorCode: 'NETWORK_ERROR',
        errorMessage: err instanceof Error ? err.message : String(err),
      };
    }
  },

  getExternalCacheDirUri(): string | null {
    if (!nativeModule || typeof nativeModule.getExternalCacheDirUri !== 'function') {
      return null;
    }
    try {
      return nativeModule.getExternalCacheDirUri();
    } catch {
      return null;
    }
  },

  async launchAppPackageAsync(packageName: string): Promise<boolean> {
    if (!nativeModule || typeof nativeModule.launchAppPackageAsync !== 'function') {
      return false;
    }
    try {
      return await nativeModule.launchAppPackageAsync(packageName);
    } catch {
      return false;
    }
  },

  async scanImageCachesAsync(
    options?: NativeCacheScanOptions,
  ): Promise<NativeCacheScanResult | null> {
    if (!nativeModule || typeof nativeModule.scanImageCachesAsync !== 'function') {
      return null;
    }
    try {
      return await nativeModule.scanImageCachesAsync(options ?? {});
    } catch {
      return null;
    }
  },

  async pruneImageCachesBackgroundAsync(
    options: NativeCacheGcOptions,
  ): Promise<NativeCacheGcResult> {
    if (!nativeModule || typeof nativeModule.pruneImageCachesBackgroundAsync !== 'function') {
      return makeSkippedGcResult('unsupported');
    }
    try {
      return await nativeModule.pruneImageCachesBackgroundAsync(options);
    } catch (err) {
      return makeSkippedGcResult(err instanceof Error && err.message ? err.message : 'error');
    }
  },
};

export default safeNasTlsClient;
