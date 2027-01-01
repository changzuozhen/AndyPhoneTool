import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useState } from 'react';

import PerfHudOverlay, { type NativePerfHudConfig } from 'perf-hud-overlay';

import { logActionEvent } from './appLogger';
import {
  DEFAULT_PERF_HUD_CONFIG,
  PERF_HUD_PREFS_KEY,
  applyPerfHudPreset,
  sanitizePerfHudConfig,
  togglePerfHudMetric,
  type PerfHudConfig,
  type PerfHudMetricKey,
  type PerfHudPresetId,
  type PerfHudSnapshot,
} from './perfHudModel';

let currentConfig: PerfHudConfig = {
  ...DEFAULT_PERF_HUD_CONFIG,
  metrics: [...DEFAULT_PERF_HUD_CONFIG.metrics],
};
let hydrated = false;
let hydratePromise: Promise<PerfHudConfig> | null = null;
let nativeListenerAttached = false;
const listeners = new Set<(cfg: PerfHudConfig) => void>();

function toNativeConfig(cfg: PerfHudConfig): NativePerfHudConfig {
  return {
    layout: cfg.layout,
    theme: cfg.theme,
    size: cfg.size,
    stripPosition: cfg.stripPosition,
    opacity: cfg.opacity,
    intervalMs: cfg.intervalMs,
    metrics: [...cfg.metrics],
    passThrough: cfg.passThrough,
    showLabels: cfg.showLabels,
    autoWarnHighlight: cfg.autoWarnHighlight,
  };
}

function notifyListeners(): void {
  const snapshot: PerfHudConfig = {
    ...currentConfig,
    metrics: [...currentConfig.metrics],
  };
  for (const listener of listeners) {
    try {
      listener(snapshot);
    } catch {
      // 忽略单个订阅者异常
    }
  }
}

function syncNative(cfg: PerfHudConfig): void {
  if (!PerfHudOverlay.isSupported()) return;
  const nativeCfg = toNativeConfig(cfg);
  if (cfg.enabled) {
    if (PerfHudOverlay.isRunning()) {
      PerfHudOverlay.configure(nativeCfg);
    } else {
      PerfHudOverlay.start(nativeCfg);
    }
  } else if (PerfHudOverlay.isRunning()) {
    PerfHudOverlay.stop();
  } else {
    PerfHudOverlay.configure(nativeCfg);
  }
}

function ensureNativeListener(): void {
  if (nativeListenerAttached || !PerfHudOverlay.isSupported()) return;
  nativeListenerAttached = true;
  PerfHudOverlay.addConfigChangedListener((event) => {
    const patch: Partial<PerfHudConfig> = {};
    if (event.layout === 'pill' || event.layout === 'strip' || event.layout === 'card') {
      patch.layout = event.layout;
    }
    if (typeof event.passThrough === 'boolean') {
      patch.passThrough = event.passThrough;
    }
    if (Object.keys(patch).length === 0) return;
    currentConfig = sanitizePerfHudConfig({ ...currentConfig, ...patch }, currentConfig);
    notifyListeners();
    void AsyncStorage.setItem(PERF_HUD_PREFS_KEY, JSON.stringify(currentConfig)).catch(() => {});
  });
}

export function getPerfHudConfigSync(): PerfHudConfig {
  return { ...currentConfig, metrics: [...currentConfig.metrics] };
}

export function getPerfHudSnapshotSync(): PerfHudSnapshot | null {
  return PerfHudOverlay.getSnapshot();
}

export function isPerfHudNativeSupported(): boolean {
  return PerfHudOverlay.isSupported();
}

export function setPerfHudContextLabel(label: string | null): void {
  PerfHudOverlay.setContextLabel(label);
}

export async function hydratePerfHudPreferences(): Promise<PerfHudConfig> {
  ensureNativeListener();
  if (hydrated) return getPerfHudConfigSync();
  if (hydratePromise) return hydratePromise;
  hydratePromise = (async () => {
    try {
      const raw = await AsyncStorage.getItem(PERF_HUD_PREFS_KEY);
      if (raw) {
        currentConfig = sanitizePerfHudConfig(JSON.parse(raw), DEFAULT_PERF_HUD_CONFIG);
      } else {
        currentConfig = {
          ...DEFAULT_PERF_HUD_CONFIG,
          metrics: [...DEFAULT_PERF_HUD_CONFIG.metrics],
        };
      }
    } catch {
      currentConfig = {
        ...DEFAULT_PERF_HUD_CONFIG,
        metrics: [...DEFAULT_PERF_HUD_CONFIG.metrics],
      };
    } finally {
      hydrated = true;
      syncNative(currentConfig);
      notifyListeners();
    }
    return getPerfHudConfigSync();
  })();
  return hydratePromise;
}

export async function updatePerfHudPreferences(
  patch: Partial<PerfHudConfig>,
): Promise<PerfHudConfig> {
  ensureNativeListener();
  currentConfig = sanitizePerfHudConfig({ ...currentConfig, ...patch }, currentConfig);
  hydrated = true;
  syncNative(currentConfig);
  notifyListeners();
  logActionEvent(
    'perfHud.update',
    `性能 HUD 配置更新：${currentConfig.enabled ? '开启' : '关闭'} (${currentConfig.layout}/${currentConfig.theme})`,
    {
      meta: {
        enabled: currentConfig.enabled,
        layout: currentConfig.layout,
        theme: currentConfig.theme,
        size: currentConfig.size,
        opacity: currentConfig.opacity,
        intervalMs: currentConfig.intervalMs,
        passThrough: currentConfig.passThrough,
        metrics: currentConfig.metrics,
        nativeRunning: PerfHudOverlay.isRunning(),
      },
    },
  );
  try {
    await AsyncStorage.setItem(PERF_HUD_PREFS_KEY, JSON.stringify(currentConfig));
  } catch {
    // 忽略持久化失败，保留内存与原生最新状态
  }
  return getPerfHudConfigSync();
}

export async function applyPerfHudPresetSelection(
  presetId: PerfHudPresetId,
  options?: { autoEnable?: boolean },
): Promise<PerfHudConfig> {
  const next = applyPerfHudPreset(currentConfig, presetId, options);
  return updatePerfHudPreferences(next);
}

export async function togglePerfHudMetricSelection(
  key: PerfHudMetricKey,
): Promise<PerfHudConfig> {
  const metrics = togglePerfHudMetric(currentConfig.metrics, key);
  return updatePerfHudPreferences({ metrics });
}

export function usePerfHudPreferences(): PerfHudConfig {
  const [prefs, setPrefs] = useState<PerfHudConfig>(() => getPerfHudConfigSync());

  useEffect(() => {
    void hydratePerfHudPreferences();
    const handler = (next: PerfHudConfig) => {
      setPrefs(next);
    };
    listeners.add(handler);
    return () => {
      listeners.delete(handler);
    };
  }, []);

  return prefs;
}
