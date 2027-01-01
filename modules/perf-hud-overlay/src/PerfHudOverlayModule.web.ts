import { NativeModule, registerWebModule } from 'expo';

import type {
  NativePerfHudConfig,
  PerfHudAnomalyEvent,
  PerfHudConfigChangedEvent,
  PerfHudOverlayModuleEvents,
  PerfHudSnapshot,
} from './PerfHudOverlay.types';

class PerfHudOverlayWebModule extends NativeModule<PerfHudOverlayModuleEvents> {
  isSupported(): boolean {
    return false;
  }

  configure(_config: NativePerfHudConfig): void {}
  start(_config?: NativePerfHudConfig): void {}
  stop(): void {}
  isRunning(): boolean {
    return false;
  }
  getSnapshot(): PerfHudSnapshot | null {
    return null;
  }
  setContextLabel(_label: string | null): void {}
  addConfigChangedListener(
    _listener: (event: PerfHudConfigChangedEvent) => void,
  ): { remove: () => void } {
    return { remove: () => {} };
  }
  addAnomalyListener(
    _listener: (event: PerfHudAnomalyEvent) => void,
  ): { remove: () => void } {
    return { remove: () => {} };
  }
}

export default registerWebModule(PerfHudOverlayWebModule, 'PerfHudOverlay');
