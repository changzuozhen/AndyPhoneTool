import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useState } from 'react';

import { ASYNC_STORAGE_KEYS } from '@/constants/storageKeys';

const DEBUG_PILL_PREFS_KEY = ASYNC_STORAGE_KEYS.DEBUG_PILL_PREFS;

export interface FloatingDebugPreferences {
  enabled: boolean;
  edge: 'left' | 'right';
  yRatio: number;
}

const DEFAULT_PREFS: FloatingDebugPreferences = {
  enabled: true,
  edge: 'right',
  yRatio: 0.82,
};

let currentPrefs: FloatingDebugPreferences = { ...DEFAULT_PREFS };
let hydrated = false;
let hydratePromise: Promise<FloatingDebugPreferences> | null = null;
const prefListeners = new Set<(prefs: FloatingDebugPreferences) => void>();
const drawerOpenListeners = new Set<() => void>();

function notifyPrefs(): void {
  for (const listener of prefListeners) {
    try {
      listener({ ...currentPrefs });
    } catch {
      // 忽略订阅者异常
    }
  }
}

export function getFloatingDebugPreferencesSync(): FloatingDebugPreferences {
  return { ...currentPrefs };
}

export async function hydrateFloatingDebugPreferences(): Promise<FloatingDebugPreferences> {
  if (hydrated) return { ...currentPrefs };
  if (hydratePromise) return hydratePromise;
  hydratePromise = (async () => {
    try {
      const raw = await AsyncStorage.getItem(DEBUG_PILL_PREFS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<FloatingDebugPreferences>;
        currentPrefs = {
          enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : DEFAULT_PREFS.enabled,
          edge: parsed.edge === 'left' || parsed.edge === 'right' ? parsed.edge : DEFAULT_PREFS.edge,
          yRatio:
            typeof parsed.yRatio === 'number' && Number.isFinite(parsed.yRatio)
              ? Math.min(1, Math.max(0, parsed.yRatio))
              : DEFAULT_PREFS.yRatio,
        };
      }
    } catch {
      currentPrefs = { ...DEFAULT_PREFS };
    } finally {
      hydrated = true;
      notifyPrefs();
    }
    return { ...currentPrefs };
  })();
  return hydratePromise;
}

export async function updateFloatingDebugPreferences(
  patch: Partial<FloatingDebugPreferences>
): Promise<FloatingDebugPreferences> {
  currentPrefs = {
    enabled: typeof patch.enabled === 'boolean' ? patch.enabled : currentPrefs.enabled,
    edge: patch.edge === 'left' || patch.edge === 'right' ? patch.edge : currentPrefs.edge,
    yRatio:
      typeof patch.yRatio === 'number' && Number.isFinite(patch.yRatio)
        ? Math.min(1, Math.max(0, patch.yRatio))
        : currentPrefs.yRatio,
  };
  hydrated = true;
  notifyPrefs();
  try {
    await AsyncStorage.setItem(DEBUG_PILL_PREFS_KEY, JSON.stringify(currentPrefs));
  } catch {
    // 忽略持久化失败
  }
  return { ...currentPrefs };
}

export function useFloatingDebugPreferences(): FloatingDebugPreferences {
  const [prefs, setPrefs] = useState<FloatingDebugPreferences>(() => ({ ...currentPrefs }));

  useEffect(() => {
    void hydrateFloatingDebugPreferences();
    const handler = (next: FloatingDebugPreferences) => {
      setPrefs(next);
    };
    prefListeners.add(handler);
    return () => {
      prefListeners.delete(handler);
    };
  }, []);

  return prefs;
}

export function requestOpenFloatingDebugDrawer(): void {
  for (const listener of drawerOpenListeners) {
    try {
      listener();
    } catch {
      // 忽略异常
    }
  }
}

export function subscribeOpenFloatingDebugDrawer(listener: () => void): () => void {
  drawerOpenListeners.add(listener);
  return () => {
    drawerOpenListeners.delete(listener);
  };
}
