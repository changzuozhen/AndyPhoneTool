import { NativeModule, requireOptionalNativeModule } from 'expo';

import type {
  NativePerfHudConfig,
  PerfHudAnomalyEvent,
  PerfHudConfigChangedEvent,
  PerfHudOverlayModuleEvents,
  PerfHudSnapshot,
} from './PerfHudOverlay.types';

declare class NativePerfHudOverlayModule extends NativeModule<PerfHudOverlayModuleEvents> {
  isSupported(): boolean;
  configure(config: NativePerfHudConfig): void;
  start(config?: NativePerfHudConfig): void;
  stop(): void;
  isRunning(): boolean;
  getSnapshot(): PerfHudSnapshot | null;
  setContextLabel(label: string | null): void;
}

const nativeModule =
  requireOptionalNativeModule<NativePerfHudOverlayModule>('PerfHudOverlay');

const safePerfHudModule = {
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

  configure(config: NativePerfHudConfig): void {
    if (!nativeModule || typeof nativeModule.configure !== 'function') return;
    try {
      nativeModule.configure(config);
    } catch {
      // 忽略旧二进制或不支持环境下的异常
    }
  },

  start(config?: NativePerfHudConfig): void {
    if (!nativeModule || typeof nativeModule.start !== 'function') return;
    try {
      if (config) {
        nativeModule.start(config);
      } else {
        nativeModule.start();
      }
    } catch {
      // 忽略异常
    }
  },

  stop(): void {
    if (!nativeModule || typeof nativeModule.stop !== 'function') return;
    try {
      nativeModule.stop();
    } catch {
      // 忽略异常
    }
  },

  isRunning(): boolean {
    if (!nativeModule || typeof nativeModule.isRunning !== 'function') return false;
    try {
      return Boolean(nativeModule.isRunning());
    } catch {
      return false;
    }
  },

  getSnapshot(): PerfHudSnapshot | null {
    if (!nativeModule || typeof nativeModule.getSnapshot !== 'function') return null;
    try {
      return nativeModule.getSnapshot() ?? null;
    } catch {
      return null;
    }
  },

  setContextLabel(label: string | null): void {
    if (!nativeModule || typeof nativeModule.setContextLabel !== 'function') return;
    try {
      nativeModule.setContextLabel(label);
    } catch {
      // 忽略异常
    }
  },

  addConfigChangedListener(
    listener: (event: PerfHudConfigChangedEvent) => void,
  ): { remove: () => void } {
    if (!nativeModule || typeof nativeModule.addListener !== 'function') {
      return { remove: () => {} };
    }
    try {
      return nativeModule.addListener('onHudConfigChanged', listener);
    } catch {
      return { remove: () => {} };
    }
  },

  addAnomalyListener(
    listener: (event: PerfHudAnomalyEvent) => void,
  ): { remove: () => void } {
    if (!nativeModule || typeof nativeModule.addListener !== 'function') {
      return { remove: () => {} };
    }
    try {
      return nativeModule.addListener('onPerfAnomaly', listener);
    } catch {
      return { remove: () => {} };
    }
  },
};

export default safePerfHudModule;
