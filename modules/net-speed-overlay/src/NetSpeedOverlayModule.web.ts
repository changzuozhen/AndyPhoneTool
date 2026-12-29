import { NativeModule, registerWebModule } from 'expo';

import type {
  NetSpeedOverlayModuleEvents,
  NetSpeedSample,
  OverlayConfig,
} from './NetSpeedOverlay.types';

const DEFAULT_CONFIG: OverlayConfig = {
  style: 'sparkline',
  unitMode: 'byte',
  intervalMs: 1000,
  idleFade: true,
  edgeSnap: true,
  mixAudio: true,
};

class NetSpeedOverlayModule extends NativeModule<NetSpeedOverlayModuleEvents> {
  private config: OverlayConfig = { ...DEFAULT_CONFIG };

  isSupported(): boolean {
    return false;
  }

  async hasPermission(): Promise<boolean> {
    return false;
  }

  async requestPermission(): Promise<boolean> {
    return false;
  }

  async start(): Promise<void> {}

  async stop(): Promise<void> {}

  async isRunning(): Promise<boolean> {
    return false;
  }

  async getLastSpeed(): Promise<NetSpeedSample> {
    return {
      downloadBps: 0,
      uploadBps: 0,
      linkType: 'unknown',
      interfaceName: '',
      sessionRxBytes: 0,
      sessionTxBytes: 0,
      peakDownloadBps: 0,
      peakUploadBps: 0,
    };
  }

  async sampleNow(): Promise<NetSpeedSample> {
    return this.getLastSpeed();
  }

  async updateConfig(patch: Partial<OverlayConfig>): Promise<OverlayConfig> {
    this.config = { ...this.config, ...patch };
    return { ...this.config };
  }

  async getConfig(): Promise<OverlayConfig> {
    return { ...this.config };
  }

  async resetSessionStats(): Promise<void> {}
}

export default registerWebModule(NetSpeedOverlayModule, 'NetSpeedOverlay');
