import { NativeModule, requireOptionalNativeModule } from 'expo';

import type {
  NetSpeedOverlayModuleEvents,
  NetSpeedSample,
  OverlayConfig,
} from './NetSpeedOverlay.types';

export const DEFAULT_OVERLAY_CONFIG: OverlayConfig = {
  style: 'sparkline',
  unitMode: 'byte',
  intervalMs: 1000,
  idleFade: true,
  edgeSnap: true,
  mixAudio: true,
};

declare class NativeNetSpeedOverlayModule extends NativeModule<NetSpeedOverlayModuleEvents> {
  isSupported(): boolean;
  hasPermission(): Promise<boolean>;
  requestPermission(): Promise<boolean>;
  start(): Promise<void>;
  stop(): Promise<void>;
  isRunning(): Promise<boolean>;
  getLastSpeed(): Promise<NetSpeedSample>;
  sampleNow?(): Promise<NetSpeedSample>;
  updateConfig?(config: Partial<OverlayConfig>): Promise<OverlayConfig>;
  getConfig?(): Promise<OverlayConfig>;
  resetSessionStats?(): Promise<void>;
}

const nativeModule =
  requireOptionalNativeModule<NativeNetSpeedOverlayModule>('NetSpeedOverlay');

let fallbackConfig: OverlayConfig = { ...DEFAULT_OVERLAY_CONFIG };

const safeModule = {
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

  async hasPermission(): Promise<boolean> {
    if (!nativeModule || typeof nativeModule.hasPermission !== 'function') {
      return false;
    }
    return nativeModule.hasPermission();
  },

  async requestPermission(): Promise<boolean> {
    if (!nativeModule || typeof nativeModule.requestPermission !== 'function') {
      return false;
    }
    return nativeModule.requestPermission();
  },

  async start(): Promise<void> {
    if (!nativeModule || typeof nativeModule.start !== 'function') {
      throw new Error('原生网速悬浮窗模块尚未编译，请重新构建开发包');
    }
    return nativeModule.start();
  },

  async stop(): Promise<void> {
    if (!nativeModule || typeof nativeModule.stop !== 'function') {
      return;
    }
    return nativeModule.stop();
  },

  async isRunning(): Promise<boolean> {
    if (!nativeModule || typeof nativeModule.isRunning !== 'function') {
      return false;
    }
    return nativeModule.isRunning();
  },

  async getLastSpeed(): Promise<NetSpeedSample> {
    if (!nativeModule || typeof nativeModule.getLastSpeed !== 'function') {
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
    return nativeModule.getLastSpeed();
  },

  async sampleNow(): Promise<NetSpeedSample> {
    if (nativeModule && typeof nativeModule.sampleNow === 'function') {
      return nativeModule.sampleNow();
    }
    return safeModule.getLastSpeed();
  },

  async updateConfig(config: Partial<OverlayConfig>): Promise<OverlayConfig> {
    fallbackConfig = { ...fallbackConfig, ...config };
    if (nativeModule && typeof nativeModule.updateConfig === 'function') {
      return nativeModule.updateConfig(config);
    }
    return { ...fallbackConfig };
  },

  async getConfig(): Promise<OverlayConfig> {
    if (nativeModule && typeof nativeModule.getConfig === 'function') {
      return nativeModule.getConfig();
    }
    return { ...fallbackConfig };
  },

  async resetSessionStats(): Promise<void> {
    if (nativeModule && typeof nativeModule.resetSessionStats === 'function') {
      return nativeModule.resetSessionStats();
    }
  },
};

export default safeModule;
