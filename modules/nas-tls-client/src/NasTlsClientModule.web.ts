import { NativeModule, registerWebModule } from 'expo';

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

class NasTlsClientModule extends NativeModule<NasTlsClientModuleEvents> {
  isSupported(): boolean {
    return false;
  }

  async getTextAsync(_options: NativeTlsGetOptions): Promise<NativeTlsHttpResponse | null> {
    return null;
  }

  async postFormAsync(_options: NativeTlsPostFormOptions): Promise<NativeTlsHttpResponse | null> {
    return null;
  }

  async uploadMultipartAsync(
    _options: NativeTlsMultipartOptions,
  ): Promise<NativeTlsHttpResponse | null> {
    return null;
  }

  async downloadToCacheAsync(
    _options: NativeTlsDownloadOptions,
  ): Promise<NativeTlsDownloadResponse | null> {
    return null;
  }

  getExternalCacheDirUri(): string | null {
    return null;
  }

  async launchAppPackageAsync(_packageName: string): Promise<boolean> {
    return false;
  }

  async scanImageCachesAsync(
    _options?: NativeCacheScanOptions,
  ): Promise<NativeCacheScanResult | null> {
    return null;
  }

  async pruneImageCachesBackgroundAsync(
    _options: NativeCacheGcOptions,
  ): Promise<NativeCacheGcResult> {
    return {
      ran: false,
      skipped: true,
      cancelled: false,
      reason: 'unsupported',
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

  async registerStreamProxyAsync(
    _options: NativeStreamProxyRegisterOptions,
  ): Promise<NativeStreamProxyRegisterResponse> {
    return {
      ok: false,
      errorCode: 'UNSUPPORTED',
      errorMessage: 'Stream proxy is not supported on web',
    };
  }

  async unregisterStreamProxyAsync(_token: string): Promise<void> {}

  async stopStreamProxyAsync(): Promise<void> {}

  async extractVideoFrameToCacheAsync(
    _options: NativeVideoFrameExtractOptions,
  ): Promise<NativeVideoFrameExtractResponse> {
    return {
      ok: false,
      errorCode: 'UNSUPPORTED',
      errorMessage: 'Video frame extraction is not supported on web',
    };
  }
}

export default registerWebModule(NasTlsClientModule, 'NasTlsClient');
