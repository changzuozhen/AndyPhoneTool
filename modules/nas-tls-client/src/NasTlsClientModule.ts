import { NativeModule, requireOptionalNativeModule } from 'expo';

import type {
  NasTlsClientModuleEvents,
  NativeCacheGcOptions,
  NativeCacheGcResult,
  NativeCacheScanOptions,
  NativeCacheScanResult,
  NativeStreamProxyRegisterOptions,
  NativeStreamProxyRegisterResponse,
  NativeTlsDownloadOptions,
  NativeTlsDownloadResponse,
  NativeTlsGetOptions,
  NativeTlsHttpResponse,
  NativeTlsMultipartOptions,
  NativeTlsPostFormOptions,
  NativeVideoFrameExtractOptions,
  NativeVideoFrameExtractResponse,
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
  registerStreamProxyAsync(
    options: NativeStreamProxyRegisterOptions,
  ): Promise<NativeStreamProxyRegisterResponse>;
  unregisterStreamProxyAsync(token: string): Promise<void>;
  stopStreamProxyAsync(): Promise<void>;
  extractVideoFrameToCacheAsync(
    options: NativeVideoFrameExtractOptions,
  ): Promise<NativeVideoFrameExtractResponse>;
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

  async registerStreamProxyAsync(
    options: NativeStreamProxyRegisterOptions,
  ): Promise<NativeStreamProxyRegisterResponse> {
    if (!nativeModule || typeof nativeModule.registerStreamProxyAsync !== 'function') {
      return {
        ok: false,
        errorCode: 'UNSUPPORTED',
        errorMessage: 'Stream proxy is not available on this platform',
      };
    }
    try {
      return await nativeModule.registerStreamProxyAsync(options);
    } catch (err) {
      return {
        ok: false,
        errorCode: 'PROXY_ERROR',
        errorMessage: err instanceof Error ? err.message : String(err),
      };
    }
  },

  async unregisterStreamProxyAsync(token: string): Promise<void> {
    if (!nativeModule || typeof nativeModule.unregisterStreamProxyAsync !== 'function') {
      return;
    }
    try {
      await nativeModule.unregisterStreamProxyAsync(token);
    } catch {
      // Ignore cleanup errors on teardown
    }
  },

  async stopStreamProxyAsync(): Promise<void> {
    if (!nativeModule || typeof nativeModule.stopStreamProxyAsync !== 'function') {
      return;
    }
    try {
      await nativeModule.stopStreamProxyAsync();
    } catch {
      // Ignore cleanup errors on teardown
    }
  },

  async extractVideoFrameToCacheAsync(
    options: NativeVideoFrameExtractOptions,
  ): Promise<NativeVideoFrameExtractResponse> {
    if (!nativeModule || typeof nativeModule.extractVideoFrameToCacheAsync !== 'function') {
      return {
        ok: false,
        errorCode: 'UNSUPPORTED',
        errorMessage: 'Video frame extraction is not available on this platform',
      };
    }
    try {
      return await nativeModule.extractVideoFrameToCacheAsync(options);
    } catch (err) {
      return {
        ok: false,
        errorCode: 'EXTRACT_ERROR',
        errorMessage: err instanceof Error ? err.message : String(err),
      };
    }
  },
};

export default safeNasTlsClient;
