import AsyncStorage from '@react-native-async-storage/async-storage';
import AppIconSwitcher from 'app-icon-switcher';
import { useEffect, useState } from 'react';
import { Image, Platform, type ImageSourcePropType } from 'react-native';

import { getRuntimeBuildProvenance } from '@/lib/build-provenance/runtimeProvenance';

import {
  APP_ICON_PREFS_STORAGE_KEY,
  DEFAULT_APP_ICON_PREFS,
  inferPrefsFromNativeIconName,
  isNativeIconMatchingTarget,
  normalizeAppIconPreferences,
  parseAppIconPreferences,
  resolveTargetNativeIconName,
  serializeAppIconPreferences,
  type AppIconPreferences,
  type AppIconThemeId,
} from './appIconModel';

export const APP_ICON_THUMB_SOURCES: Record<AppIconThemeId, ImageSourcePropType> = {
  dial: require('@/assets/images/brand/thumb-icon-dial.jpg'),
  multitool: require('@/assets/images/brand/thumb-icon-multitool.jpg'),
  deck: require('@/assets/images/brand/thumb-icon-deck.jpg'),
  prism: require('@/assets/images/brand/thumb-icon-prism.jpg'),
};

export interface ApplyAppIconResult {
  prefs: AppIconPreferences;
  nativeApplied: boolean;
  nativeSupported: boolean;
  error?: string;
}

let currentPrefs: AppIconPreferences = { ...DEFAULT_APP_ICON_PREFS };
let hydrated = false;
let hydratePromise: Promise<AppIconPreferences> | null = null;
const prefListeners = new Set<(prefs: AppIconPreferences) => void>();

function notifyListeners(): void {
  const snapshot: AppIconPreferences = { ...currentPrefs };
  for (const listener of prefListeners) {
    try {
      listener(snapshot);
    } catch {
      // 忽略单个订阅者异常
    }
  }
}

export function isAppIconSwitchSupported(): boolean {
  if (Platform.OS === 'web') return false;
  try {
    return Boolean(AppIconSwitcher.isSupported());
  } catch {
    return false;
  }
}

function getSafeCurrentNativeIconName(): { ok: true; name: string | null } | { ok: false } {
  if (!isAppIconSwitchSupported()) return { ok: false };
  try {
    return { ok: true, name: AppIconSwitcher.getCurrentIconName() ?? null };
  } catch {
    return { ok: false };
  }
}

function resolveWebIconHref(asset: unknown): string | null {
  if (typeof asset === 'string' && asset.trim().length > 0) {
    return asset;
  }
  if (asset && typeof asset === 'object' && !Array.isArray(asset)) {
    const rec = asset as Record<string, unknown>;
    if (typeof rec.uri === 'string' && rec.uri.trim().length > 0) {
      return rec.uri;
    }
    if (typeof rec.default === 'string' && rec.default.trim().length > 0) {
      return rec.default;
    }
  }
  try {
    const resolved = Image.resolveAssetSource(asset as ImageSourcePropType);
    if (resolved?.uri) return resolved.uri;
  } catch {
    // 忽略 Web 环境非数值资源解析异常
  }
  return null;
}

function updateWebFavicon(themeId: AppIconThemeId): void {
  if (Platform.OS !== 'web' || typeof document === 'undefined') return;
  try {
    const href = resolveWebIconHref(APP_ICON_THUMB_SOURCES[themeId]);
    if (!href) return;
    let link = document.querySelector<HTMLLinkElement>('link[rel~="icon"]');
    if (!link) {
      link = document.createElement('link');
      link.rel = 'icon';
      document.head.appendChild(link);
    }
    link.type = 'image/jpeg';
    link.href = href;
  } catch {
    // 忽略非标准 DOM 环境错误
  }
}

export function getAppIconPreferencesSync(): AppIconPreferences {
  return { ...currentPrefs };
}

export async function loadAppIconPreferences(): Promise<AppIconPreferences> {
  if (hydratePromise) return hydratePromise;
  hydratePromise = (async () => {
    let stored: AppIconPreferences = { ...DEFAULT_APP_ICON_PREFS };
    try {
      const raw = await AsyncStorage.getItem(APP_ICON_PREFS_STORAGE_KEY);
      stored = parseAppIconPreferences(raw);
    } catch {
      stored = { ...DEFAULT_APP_ICON_PREFS };
    }

    let resolved = stored;
    const nativeState = getSafeCurrentNativeIconName();
    const primaryIconIsDebug = Boolean(getRuntimeBuildProvenance()?.primaryIconIsDebug);
    if (nativeState.ok) {
      const reconciled = inferPrefsFromNativeIconName(nativeState.name, stored.selectedTheme, {
        primaryIconIsDebug,
      });
      if (
        reconciled.selectedTheme !== stored.selectedTheme ||
        reconciled.debugInfoMode !== stored.debugInfoMode
      ) {
        resolved = reconciled;
        try {
          await AsyncStorage.setItem(
            APP_ICON_PREFS_STORAGE_KEY,
            serializeAppIconPreferences(resolved),
          );
        } catch {
          // 忽略静默回写失败
        }
      }
    }

    currentPrefs = resolved;
    hydrated = true;
    if (Platform.OS === 'web') {
      updateWebFavicon(resolved.selectedTheme);
    }
    notifyListeners();
    return { ...currentPrefs };
  })().finally(() => {
    hydratePromise = null;
  });
  return hydratePromise;
}

export async function saveAndApplyAppIconPreferences(
  patch: Partial<AppIconPreferences>,
): Promise<ApplyAppIconResult> {
  const base = hydrated ? currentPrefs : await loadAppIconPreferences();
  const next = normalizeAppIconPreferences(patch, base);
  currentPrefs = next;
  hydrated = true;
  notifyListeners();

  try {
    await AsyncStorage.setItem(APP_ICON_PREFS_STORAGE_KEY, serializeAppIconPreferences(next));
  } catch {
    // 忽略持久化失败，仍继续尝试应用图标与通知界面
  }

  if (Platform.OS === 'web') {
    updateWebFavicon(next.selectedTheme);
    return {
      prefs: { ...next },
      nativeApplied: false,
      nativeSupported: false,
    };
  }

  const nativeSupported = isAppIconSwitchSupported();
  if (!nativeSupported) {
    return {
      prefs: { ...next },
      nativeApplied: false,
      nativeSupported: false,
      error: '当前运行环境不支持动态切换桌面图标（请使用 iOS / Android 真机自定义构建包）',
    };
  }

  const targetIconName = resolveTargetNativeIconName(next);
  const currentNative = getSafeCurrentNativeIconName();
  const primaryIconIsDebug = Boolean(getRuntimeBuildProvenance()?.primaryIconIsDebug);
  if (
    currentNative.ok &&
    isNativeIconMatchingTarget(currentNative.name, targetIconName, { primaryIconIsDebug })
  ) {
    return {
      prefs: { ...next },
      nativeApplied: true,
      nativeSupported: true,
    };
  }

  try {
    const result = await AppIconSwitcher.setAlternateIconAsync(targetIconName);
    if (result?.ok) {
      return {
        prefs: { ...next },
        nativeApplied: true,
        nativeSupported: true,
      };
    }
    return {
      prefs: { ...next },
      nativeApplied: false,
      nativeSupported: true,
      error: result?.error || '系统未能切换桌面图标，请稍后重试',
    };
  } catch (err) {
    const message =
      err instanceof Error && err.message.trim().length > 0
        ? err.message
        : '调用原生图标切换接口失败';
    return {
      prefs: { ...next },
      nativeApplied: false,
      nativeSupported: true,
      error: message,
    };
  }
}

export function subscribeAppIconPreferences(
  listener: (prefs: AppIconPreferences) => void,
): () => void {
  prefListeners.add(listener);
  return () => {
    prefListeners.delete(listener);
  };
}

export function useAppIconPreferences(): AppIconPreferences {
  const [prefs, setPrefs] = useState<AppIconPreferences>(() => ({ ...currentPrefs }));

  useEffect(() => {
    void loadAppIconPreferences();
    const handler = (next: AppIconPreferences) => {
      setPrefs((prev) =>
        prev.selectedTheme === next.selectedTheme && prev.debugInfoMode === next.debugInfoMode
          ? prev
          : next,
      );
    };
    prefListeners.add(handler);
    return () => {
      prefListeners.delete(handler);
    };
  }, []);

  return prefs;
}
