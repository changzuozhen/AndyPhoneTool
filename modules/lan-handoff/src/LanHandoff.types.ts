export type LanHandoffModuleEvents = Record<string, never>;

export interface LanHandoffStartResult {
  qrPayload: string;
  port: number;
  candidates: string[];
  expiresAtMs: number;
}

export interface LanHandoffSessionStatus {
  active: boolean;
  consumed: boolean;
  expiresAtMs: number;
}
