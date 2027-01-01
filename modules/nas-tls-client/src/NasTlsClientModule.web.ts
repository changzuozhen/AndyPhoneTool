import { NativeModule, registerWebModule } from 'expo';

import type {
  NasTlsClientModuleEvents,
  NativeCacheScanOptions,
  NativeCacheScanResult,
  NativeTlsDownloadOptions,
  NativeTlsDownloadResponse,
  NativeTlsGetOptions,
  NativeTlsHttpResponse,
  NativeTlsMultipartOptions,
  NativeTlsPostFormOptions,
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
}

export default registerWebModule(NasTlsClientModule, 'NasTlsClient');
