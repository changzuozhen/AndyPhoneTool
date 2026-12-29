export type OverlayDisplayStyle = 'sparkline' | 'compact' | 'minimal';

export type SpeedUnitMode = 'byte' | 'bit';

export type OverlayLinkType = 'wifi' | 'cellular' | 'ethernet' | 'unknown';

export type OverlayIntervalMs = 500 | 1000 | 2000;

export type OverlayConfig = {
  style: OverlayDisplayStyle;
  unitMode: SpeedUnitMode;
  intervalMs: OverlayIntervalMs;
  idleFade: boolean;
  edgeSnap: boolean;
  mixAudio: boolean;
};

export type NetSpeedSample = {
  downloadBps: number;
  uploadBps: number;
  linkType?: OverlayLinkType;
  interfaceName?: string;
  sessionRxBytes?: number;
  sessionTxBytes?: number;
  peakDownloadBps?: number;
  peakUploadBps?: number;
};

export type NetSpeedOverlayModuleEvents = Record<string, never>;
