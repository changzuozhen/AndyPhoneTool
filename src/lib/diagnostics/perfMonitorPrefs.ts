import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useState } from 'react';

import {
  DEFAULT_PERF_MONITOR_PREFS,
  PERF_MONITOR_PREFS_KEY,
  buildAllPerfMonitorsPatch,
  sanitizePerfMonitorPreferences,
  type PerfMonitorPreferences,
} from './perfMonitorModel';

let currentPrefs: PerfMonitorPreferences = { ...DEFAULT_PERF_MONITOR_PREFS };
let hydrated = false;
let hydratePromise: Promise<PerfMonitorPreferences> | null = null;
const prefListeners = new Set<(prefs: PerfMonitorPreferences) => void>();

function notifyListeners(): void {
  const snapshot: PerfMonitorPreferences = { ...currentPrefs };
  for (const listener of prefListeners) {
    try {
      listener(snapshot);
    } catch {
      // 忽略单个订阅者异常
    }
  }
}

export function getPerfMonitorPreferencesSync(): PerfMonitorPreferences {
  return { ...currentPrefs };
}

export async function hydratePerfMonitorPreferences(): Promise<PerfMonitorPreferences> {
  if (hydrated) return { ...currentPrefs };
  if (hydratePromise) return hydratePromise;
  hydratePromise = (async () => {
    try {
      const raw = await AsyncStorage.getItem(PERF_MONITOR_PREFS_KEY);
      if (raw) {
        currentPrefs = sanitizePerfMonitorPreferences(JSON.parse(raw), DEFAULT_PERF_MONITOR_PREFS);
      } else {
        currentPrefs = { ...DEFAULT_PERF_MONITOR_PREFS };
      }
    } catch {
      currentPrefs = { ...DEFAULT_PERF_MONITOR_PREFS };
    } finally {
      hydrated = true;
      notifyListeners();
    }
    return { ...currentPrefs };
  })();
  return hydratePromise;
}

export async function updatePerfMonitorPreferences(
  patch: Partial<PerfMonitorPreferences>,
): Promise<PerfMonitorPreferences> {
  currentPrefs = sanitizePerfMonitorPreferences({ ...currentPrefs, ...patch }, currentPrefs);
  hydrated = true;
  notifyListeners();
  try {
    await AsyncStorage.setItem(PERF_MONITOR_PREFS_KEY, JSON.stringify(currentPrefs));
  } catch {
    // 忽略持久化失败，保留内存最新状态
  }
  return { ...currentPrefs };
}

export async function setAllPerfMonitorsEnabled(
  enabled: boolean,
): Promise<PerfMonitorPreferences> {
  return updatePerfMonitorPreferences(buildAllPerfMonitorsPatch(enabled));
}

export function usePerfMonitorPreferences(): PerfMonitorPreferences {
  const [prefs, setPrefs] = useState<PerfMonitorPreferences>(() => ({ ...currentPrefs }));

  useEffect(() => {
    void hydratePerfMonitorPreferences();
    const handler = (next: PerfMonitorPreferences) => {
      setPrefs((prev) =>
        prev.liveFpsEnabled === next.liveFpsEnabled &&
        prev.liveSensorsEnabled === next.liveSensorsEnabled &&
        prev.telemetryPollingEnabled === next.telemetryPollingEnabled &&
        prev.telemetryPollingIntervalMs === next.telemetryPollingIntervalMs &&
        prev.sensorIntervalMs === next.sensorIntervalMs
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
