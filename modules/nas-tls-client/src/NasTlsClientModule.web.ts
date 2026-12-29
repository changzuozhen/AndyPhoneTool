import { NativeModule, registerWebModule } from 'expo';

import type {
  NasTlsClientModuleEvents,
  NativeTlsDownloadOptions,
  NativeTlsDownloadResponse,
  NativeTlsHttpResponse,
  NativeTlsMultipartOptions,
  NativeTlsPostFormOptions,
} from './NasTlsClient.types';

class NasTlsClientModule extends NativeModule<NasTlsClientModuleEvents> {
  isSupported(): boolean {
    return false;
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
}

export default registerWebModule(NasTlsClientModule, 'NasTlsClient');
