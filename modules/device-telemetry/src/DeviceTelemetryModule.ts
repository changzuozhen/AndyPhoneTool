import { NativeModule, requireOptionalNativeModule } from 'expo';

import type {
  DeviceTelemetryModuleEvents,
  NativeDeviceTelemetrySnapshot,
} from './DeviceTelemetry.types';

declare class NativeDeviceTelemetryModule extends NativeModule<DeviceTelemetryModuleEvents> {
  isSupported(): boolean;
  getSnapshotAsync(): Promise<NativeDeviceTelemetrySnapshot>;
}

const nativeModule =
  requireOptionalNativeModule<NativeDeviceTelemetryModule>('DeviceTelemetry');

const safeTelemetryModule = {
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

  async getSnapshotAsync(): Promise<NativeDeviceTelemetrySnapshot | null> {
    if (!nativeModule || typeof nativeModule.getSnapshotAsync !== 'function') {
      return null;
    }
    try {
      return await nativeModule.getSnapshotAsync();
    } catch {
      return null;
    }
  },
};

export default safeTelemetryModule;
