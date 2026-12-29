import { NativeModule, registerWebModule } from 'expo';

import type {
  DeviceTelemetryModuleEvents,
  NativeDeviceTelemetrySnapshot,
} from './DeviceTelemetry.types';

class DeviceTelemetryModule extends NativeModule<DeviceTelemetryModuleEvents> {
  isSupported(): boolean {
    return false;
  }

  async getSnapshotAsync(): Promise<NativeDeviceTelemetrySnapshot | null> {
    return null;
  }
}

export default registerWebModule(DeviceTelemetryModule, 'DeviceTelemetry');
