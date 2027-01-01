import type {
  PerfHudAnomalyEvent,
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
  onPerfAnomaly: (event: PerfHudAnomalyEvent) => void;
};

export type { PerfHudAnomalyEvent, PerfHudSnapshot };
