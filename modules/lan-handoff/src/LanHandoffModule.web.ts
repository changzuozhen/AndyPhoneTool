import { NativeModule, registerWebModule } from 'expo';

import type {
  LanHandoffModuleEvents,
  LanHandoffSessionStatus,
  LanHandoffStartResult,
} from './LanHandoff.types';

class LanHandoffModule extends NativeModule<LanHandoffModuleEvents> {
  isSupported(): boolean {
    return false;
  }

  async startHandoffSessionAsync(
    _payloadUtf8: string,
    _ttlSeconds?: number,
  ): Promise<LanHandoffStartResult> {
    throw new Error('LanHandoff is not supported on web.');
  }

  async stopHandoffSessionAsync(): Promise<void> {}

  async getSessionStatusAsync(): Promise<LanHandoffSessionStatus> {
    return {
      active: false,
      consumed: false,
      expiresAtMs: 0,
    };
  }

  async receiveHandoffPayloadAsync(_qrPayload: string, _timeoutMs?: number): Promise<string> {
    throw new Error('LanHandoff is not supported on web.');
  }

  async encryptWithPinAsync(_plaintextUtf8: string, _pin: string): Promise<string> {
    throw new Error('LanHandoff is not supported on web.');
  }

  async decryptWithPinAsync(_qrPayload: string, _pin: string): Promise<string> {
    throw new Error('LanHandoff is not supported on web.');
  }
}

export default registerWebModule(LanHandoffModule, 'LanHandoff');
