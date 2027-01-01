import { NativeModule, requireOptionalNativeModule } from 'expo';

import type {
  AppIconSwitcherModuleEvents,
  AppIconSwitchResult,
} from './AppIconSwitcher.types';

declare class NativeAppIconSwitcherModule extends NativeModule<AppIconSwitcherModuleEvents> {
  isSupported(): boolean;
  getCurrentIconName(): string | null;
  setAlternateIconAsync(iconName: string | null): Promise<AppIconSwitchResult>;
}

const nativeModule =
  requireOptionalNativeModule<NativeAppIconSwitcherModule>('AppIconSwitcher');

const safeAppIconSwitcher = {
  isSupported(): boolean {
    if (!nativeModule || typeof nativeModule.isSupported !== 'function') {
      return false;
    }
    try {
      return Boolean(nativeModule.isSupported());
    } catch {
      return false;
    }
  },

  getCurrentIconName(): string | null {
    if (!nativeModule || typeof nativeModule.getCurrentIconName !== 'function') {
      return null;
    }
    try {
      const value = nativeModule.getCurrentIconName();
      return typeof value === 'string' && value.length > 0 ? value : null;
    } catch {
      return null;
    }
  },

  async setAlternateIconAsync(iconName: string | null): Promise<AppIconSwitchResult> {
    if (!nativeModule || typeof nativeModule.setAlternateIconAsync !== 'function') {
      return { ok: false, iconName: null, error: 'unsupported' };
    }
    try {
      const normalized =
        typeof iconName === 'string' && iconName.length > 0 ? iconName : null;
      const result = await nativeModule.setAlternateIconAsync(normalized);
      return {
        ok: Boolean(result?.ok),
        iconName:
          typeof result?.iconName === 'string' && result.iconName.length > 0
            ? result.iconName
            : null,
        ...(result?.error ? { error: String(result.error) } : {}),
      };
    } catch (error) {
      return {
        ok: false,
        iconName: safeAppIconSwitcher.getCurrentIconName(),
        error: error instanceof Error ? error.message : String(error),
      };
    }
  },
};

export default safeAppIconSwitcher;
