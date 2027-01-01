import { NativeModule, requireOptionalNativeModule } from 'expo';

import type {
  LanHandoffModuleEvents,
  LanHandoffSessionStatus,
  LanHandoffStartResult,
} from './LanHandoff.types';

declare class NativeLanHandoffModule extends NativeModule<LanHandoffModuleEvents> {
  isSupported(): boolean;
  startHandoffSessionAsync(
    payloadUtf8: string,
    ttlSeconds?: number,
  ): Promise<LanHandoffStartResult>;
  stopHandoffSessionAsync(): Promise<void>;
  getSessionStatusAsync(): Promise<LanHandoffSessionStatus>;
  receiveHandoffPayloadAsync(qrPayload: string, timeoutMs?: number): Promise<string>;
  encryptWithPinAsync(plaintextUtf8: string, pin: string): Promise<string>;
  decryptWithPinAsync(qrPayload: string, pin: string): Promise<string>;
}

const nativeModule = requireOptionalNativeModule<NativeLanHandoffModule>('LanHandoff');

function assertNativeAvailable(): NativeLanHandoffModule {
  if (!nativeModule) {
    throw new Error('LanHandoff native module is unavailable on this platform or build.');
  }
  return nativeModule;
}

const LanHandoff = {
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

  async startHandoffSessionAsync(
    payloadUtf8: string,
    ttlSeconds?: number,
  ): Promise<LanHandoffStartResult> {
    const mod = assertNativeAvailable();
    return mod.startHandoffSessionAsync(payloadUtf8, ttlSeconds ?? 90);
  },

  async stopHandoffSessionAsync(): Promise<void> {
    if (!nativeModule || typeof nativeModule.stopHandoffSessionAsync !== 'function') {
      return;
    }
    await nativeModule.stopHandoffSessionAsync();
  },

  async getSessionStatusAsync(): Promise<LanHandoffSessionStatus> {
    if (!nativeModule || typeof nativeModule.getSessionStatusAsync !== 'function') {
      return {
        active: false,
        consumed: false,
        expiresAtMs: 0,
      };
    }
    return nativeModule.getSessionStatusAsync();
  },

  async receiveHandoffPayloadAsync(qrPayload: string, timeoutMs?: number): Promise<string> {
    const mod = assertNativeAvailable();
    return mod.receiveHandoffPayloadAsync(qrPayload, timeoutMs ?? 8000);
  },

  async encryptWithPinAsync(plaintextUtf8: string, pin: string): Promise<string> {
    const mod = assertNativeAvailable();
    return mod.encryptWithPinAsync(plaintextUtf8, pin);
  },

  async decryptWithPinAsync(qrPayload: string, pin: string): Promise<string> {
    const mod = assertNativeAvailable();
    return mod.decryptWithPinAsync(qrPayload, pin);
  },
};

export default LanHandoff;
