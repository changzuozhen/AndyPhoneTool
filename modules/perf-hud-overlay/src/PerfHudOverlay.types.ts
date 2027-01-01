import type {
  PerfHudConfig,
  PerfHudLayout,
  PerfHudSnapshot,
} from '../../../src/lib/diagnostics/perfHudModel';

export type NativePerfHudConfig = Omit<PerfHudConfig, 'enabled'>;

export type PerfHudConfigChangedEvent = {
  layout?: PerfHudLayout;
  passThrough?: boolean;
};

export type PerfHudOverlayModuleEvents = {
  onHudConfigChanged: (event: PerfHudConfigChangedEvent) => void;
};

export type { PerfHudSnapshot };
