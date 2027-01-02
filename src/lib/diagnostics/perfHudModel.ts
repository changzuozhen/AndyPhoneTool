/**
 * 应用内原生透传性能 HUD（PerfHudOverlay）纯模型：
 * - 零 React Native / expo-* 依赖，供 App 与 `node --test` 共用；
 * - 涵盖形态、主题预设、可配置指标清单、阈值预警与格式预览。
 */

// @ts-ignore TS5097 (node --test ESM requires .ts specifier while tsconfig omits allowImportingTsExtensions)
import { ASYNC_STORAGE_KEYS } from '../../constants/storageKeys.ts';

export const PERF_HUD_PREFS_KEY = ASYNC_STORAGE_KEYS.PERF_HUD_PREFS;

export type PerfHudLayout = 'pill' | 'strip' | 'card';
export type PerfHudTheme = 'glass' | 'obsidian' | 'minimal' | 'alert';
export type PerfHudSize = 'sm' | 'md' | 'lg';
export type PerfHudStripPosition = 'top' | 'bottom';
export type PerfHudIntervalMs = 500 | 1000 | 2000;
export type PerfHudSeverity = 'ok' | 'warn' | 'critical' | 'neutral';

export type PerfHudMetricKey =
  | 'fps'
  | 'jank'
  | 'frameMs'
  | 'cpu'
  | 'memApp'
  | 'memAvail'
  | 'net'
  | 'thermal'
  | 'battery';

export type PerfHudPresetId = 'cull_strip' | 'compact_pill' | 'gpu_watch' | 'ghost_fps';

export interface PerfHudConfig {
  enabled: boolean;
  layout: PerfHudLayout;
  theme: PerfHudTheme;
  size: PerfHudSize;
  stripPosition: PerfHudStripPosition;
  opacity: number;
  intervalMs: PerfHudIntervalMs;
  metrics: PerfHudMetricKey[];
  passThrough: boolean;
  showLabels: boolean;
  autoWarnHighlight: boolean;
  onlyShowOnAlert: boolean;
}

export interface PerfHudAnomalyEvent {
  key: PerfHudMetricKey;
  severity: 'warn' | 'critical';
  value: string;
  previousSeverity: PerfHudSeverity;
  contextLabel?: string | null;
  timestamp: number;
  fps?: number | null;
  cpuPercent?: number | null;
  memAvailBytes?: number | null;
  thermalState?: string | null;
  jankCount?: number | null;
}

export interface PerfHudHysteresisEntry {
  effectiveSeverity: PerfHudSeverity;
  holdRemaining: number;
}

export type PerfHudHysteresisState = Partial<Record<PerfHudMetricKey, PerfHudHysteresisEntry>>;

export interface PerfHudAnomalyThrottleEntry {
  severity: 'warn' | 'critical';
  timestamp: number;
}

export type PerfHudAnomalyThrottleState = Partial<
  Record<PerfHudMetricKey, PerfHudAnomalyThrottleEntry>
>;

export const PERF_HUD_HYSTERESIS_HOLD_CYCLES = 2;
export const PERF_HUD_ANOMALY_THROTTLE_MS = 10_000;

export interface PerfHudMetricMeta {
  key: PerfHudMetricKey;
  label: string;
  shortLabel: string;
  description: string;
  platformNote?: string;
  sampleValue: string;
}

export interface PerfHudPreset {
  id: PerfHudPresetId;
  label: string;
  desc: string;
  patch: Omit<PerfHudConfig, 'enabled'>;
}

export interface PerfHudSnapshot {
  platform: 'ios' | 'android' | 'web';
  running: boolean;
  timestamp: number;
  fps?: number | null;
  targetFps?: number | null;
  jankCount?: number | null;
  worstFrameMs?: number | null;
  gpuFrameMs?: number | null;
  cpuPercent?: number | null;
  memAppBytes?: number | null;
  memAvailBytes?: number | null;
  downloadBps?: number | null;
  uploadBps?: number | null;
  thermalState?: 'nominal' | 'fair' | 'serious' | 'critical' | 'unknown';
  batteryTempC?: number | null;
  batteryPowerMw?: number | null;
  batteryLevel?: number | null;
  contextLabel?: string | null;
}

export const ALL_PERF_HUD_METRICS: readonly PerfHudMetricKey[] = [
  'fps',
  'jank',
  'frameMs',
  'cpu',
  'memApp',
  'memAvail',
  'net',
  'thermal',
  'battery',
];

export const PERF_HUD_METRIC_CATALOG: readonly PerfHudMetricMeta[] = [
  {
    key: 'fps',
    label: '实时 FPS',
    shortLabel: 'FPS',
    description: '原生显示帧率（CADisplayLink / Choreographer）',
    sampleValue: '120',
  },
  {
    key: 'jank',
    label: '掉帧计数',
    shortLabel: 'JANK',
    description: '本周期内超过帧预算 1.5 倍的长帧数',
    sampleValue: '0',
  },
  {
    key: 'frameMs',
    label: '帧耗时',
    shortLabel: 'MS',
    description: 'iOS 为最差帧耗时；Android 为 GPU/渲染耗时',
    sampleValue: '8.3ms',
  },
  {
    key: 'cpu',
    label: 'CPU 占用',
    shortLabel: 'CPU',
    description: '本进程 CPU 占比（按多核归一化 0–100%）',
    sampleValue: '18%',
  },
  {
    key: 'memApp',
    label: '进程内存',
    shortLabel: 'MEM',
    description: 'iOS phys_footprint；Android Native+JVM 堆',
    sampleValue: '412M',
  },
  {
    key: 'memAvail',
    label: '可用余量',
    shortLabel: 'FREE',
    description: '距系统强杀/可用内存余量（防 OOM 首选）',
    sampleValue: '1.8G',
  },
  {
    key: 'net',
    label: '实时网速',
    shortLabel: 'NET',
    description: '设备上下行速率（应用内直采，无需开 PiP）',
    sampleValue: '↓6.4M',
  },
  {
    key: 'thermal',
    label: '发热档位',
    shortLabel: 'TEMP',
    description: '系统热状态（凉 / 温 / 热 / 烫）',
    sampleValue: '凉',
  },
  {
    key: 'battery',
    label: '电池温度/功耗',
    shortLabel: 'BAT',
    description: 'Android 含电池温度与估算功耗；iOS 为电量',
    platformNote: 'Android 更完整',
    sampleValue: '34°C',
  },
];

export const PERF_HUD_LAYOUT_OPTIONS: readonly {
  value: PerfHudLayout;
  label: string;
  desc: string;
}[] = [
  { value: 'pill', label: '微胶囊', desc: '单行贴边可拖' },
  { value: 'strip', label: '审片细条', desc: '顶/底全宽不挡图' },
  { value: 'card', label: '双行看板', desc: '含迷你趋势条' },
];

export const PERF_HUD_THEME_OPTIONS: readonly {
  value: PerfHudTheme;
  label: string;
  desc: string;
}[] = [
  { value: 'glass', label: '液态深玻', desc: '磨砂通透' },
  { value: 'obsidian', label: '暗黑高对比', desc: '审片首选' },
  { value: 'minimal', label: '极简隐形', desc: '几乎无底框' },
  { value: 'alert', label: '预警高亮', desc: '异常自动显色' },
];

export const PERF_HUD_SIZE_OPTIONS: readonly {
  value: PerfHudSize;
  label: string;
}[] = [
  { value: 'sm', label: '小' },
  { value: 'md', label: '中' },
  { value: 'lg', label: '大' },
];

export const PERF_HUD_STRIP_POSITION_OPTIONS: readonly {
  value: PerfHudStripPosition;
  label: string;
}[] = [
  { value: 'top', label: '顶部' },
  { value: 'bottom', label: '底部' },
];

export const PERF_HUD_INTERVAL_OPTIONS: readonly PerfHudIntervalMs[] = [500, 1000, 2000];
export const PERF_HUD_OPACITY_OPTIONS: readonly number[] = [0.55, 0.72, 0.85, 0.94, 1.0];

export const DEFAULT_PERF_HUD_CONFIG: PerfHudConfig = {
  enabled: false,
  layout: 'pill',
  theme: 'glass',
  size: 'md',
  stripPosition: 'top',
  opacity: 0.94,
  intervalMs: 1000,
  metrics: ['fps', 'cpu', 'memAvail', 'net', 'thermal'],
  passThrough: false,
  showLabels: true,
  autoWarnHighlight: true,
  onlyShowOnAlert: false,
};

export const PERF_HUD_PRESETS: readonly PerfHudPreset[] = [
  {
    id: 'cull_strip',
    label: '审片细条',
    desc: '顶部细条 · 手势全穿透 · 盯 FPS/余量/发热',
    patch: {
      layout: 'strip',
      theme: 'obsidian',
      size: 'sm',
      stripPosition: 'top',
      opacity: 0.85,
      intervalMs: 1000,
      metrics: ['fps', 'jank', 'cpu', 'memAvail', 'net', 'thermal'],
      passThrough: true,
      showLabels: true,
      autoWarnHighlight: true,
      onlyShowOnAlert: false,
    },
  },
  {
    id: 'compact_pill',
    label: '随身微胶囊',
    desc: '可拖贴边 · 4 项精简核心指标',
    patch: {
      layout: 'pill',
      theme: 'glass',
      size: 'md',
      stripPosition: 'top',
      opacity: 0.94,
      intervalMs: 1000,
      metrics: ['fps', 'cpu', 'memAvail', 'net'],
      passThrough: false,
      showLabels: true,
      autoWarnHighlight: true,
      onlyShowOnAlert: false,
    },
  },
  {
    id: 'gpu_watch',
    label: '渲染哨兵',
    desc: '双行看板 + 趋势条 · 排查卡顿与掉帧',
    patch: {
      layout: 'card',
      theme: 'alert',
      size: 'md',
      stripPosition: 'top',
      opacity: 0.94,
      intervalMs: 500,
      metrics: ['fps', 'frameMs', 'jank', 'cpu', 'memApp', 'thermal'],
      passThrough: false,
      showLabels: true,
      autoWarnHighlight: true,
      onlyShowOnAlert: false,
    },
  },
  {
    id: 'ghost_fps',
    label: '隐形帧率标',
    desc: '极简无框 · 手势穿透 · 超低存在感',
    patch: {
      layout: 'pill',
      theme: 'minimal',
      size: 'sm',
      stripPosition: 'top',
      opacity: 0.72,
      intervalMs: 1000,
      metrics: ['fps', 'jank', 'thermal'],
      passThrough: true,
      showLabels: false,
      autoWarnHighlight: true,
      onlyShowOnAlert: false,
    },
  },
];

const VALID_LAYOUTS = new Set<PerfHudLayout>(['pill', 'strip', 'card']);
const VALID_THEMES = new Set<PerfHudTheme>(['glass', 'obsidian', 'minimal', 'alert']);
const VALID_SIZES = new Set<PerfHudSize>(['sm', 'md', 'lg']);
const VALID_POSITIONS = new Set<PerfHudStripPosition>(['top', 'bottom']);
const VALID_METRICS = new Set<PerfHudMetricKey>(ALL_PERF_HUD_METRICS);

function sanitizeMetrics(raw: unknown, fallback: PerfHudMetricKey[]): PerfHudMetricKey[] {
  if (!Array.isArray(raw)) {
    return [...fallback];
  }
  const seen = new Set<PerfHudMetricKey>();
  const result: PerfHudMetricKey[] = [];
  for (const item of raw) {
    if (typeof item === 'string' && VALID_METRICS.has(item as PerfHudMetricKey)) {
      const key = item as PerfHudMetricKey;
      if (!seen.has(key)) {
        seen.add(key);
        result.push(key);
      }
    }
  }
  // 至少保留 1 项指标，避免空浮窗无法辨认
  return result.length > 0 ? result : [...fallback];
}

export function clampPerfHudOpacity(raw: unknown, fallback: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return fallback;
  }
  const clamped = Math.min(1, Math.max(0.35, raw));
  return Math.round(clamped * 100) / 100;
}

export function sanitizePerfHudConfig(
  raw: unknown,
  fallback: PerfHudConfig = DEFAULT_PERF_HUD_CONFIG,
): PerfHudConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...fallback, metrics: [...fallback.metrics] };
  }
  const obj = raw as Record<string, unknown>;
  const layout =
    typeof obj.layout === 'string' && VALID_LAYOUTS.has(obj.layout as PerfHudLayout)
      ? (obj.layout as PerfHudLayout)
      : fallback.layout;
  const theme =
    typeof obj.theme === 'string' && VALID_THEMES.has(obj.theme as PerfHudTheme)
      ? (obj.theme as PerfHudTheme)
      : fallback.theme;
  const size =
    typeof obj.size === 'string' && VALID_SIZES.has(obj.size as PerfHudSize)
      ? (obj.size as PerfHudSize)
      : fallback.size;
  const stripPosition =
    typeof obj.stripPosition === 'string' &&
    VALID_POSITIONS.has(obj.stripPosition as PerfHudStripPosition)
      ? (obj.stripPosition as PerfHudStripPosition)
      : fallback.stripPosition;
  const intervalMs: PerfHudIntervalMs =
    obj.intervalMs === 500 || obj.intervalMs === 1000 || obj.intervalMs === 2000
      ? obj.intervalMs
      : fallback.intervalMs;

  return {
    enabled: typeof obj.enabled === 'boolean' ? obj.enabled : fallback.enabled,
    layout,
    theme,
    size,
    stripPosition,
    opacity: clampPerfHudOpacity(obj.opacity, fallback.opacity),
    intervalMs,
    metrics: sanitizeMetrics(obj.metrics, fallback.metrics),
    passThrough:
      typeof obj.passThrough === 'boolean' ? obj.passThrough : fallback.passThrough,
    showLabels:
      typeof obj.showLabels === 'boolean' ? obj.showLabels : fallback.showLabels,
    autoWarnHighlight:
      typeof obj.autoWarnHighlight === 'boolean'
        ? obj.autoWarnHighlight
        : fallback.autoWarnHighlight,
    onlyShowOnAlert:
      typeof obj.onlyShowOnAlert === 'boolean'
        ? obj.onlyShowOnAlert
        : fallback.onlyShowOnAlert,
  };
}

export function togglePerfHudMetric(
  current: readonly PerfHudMetricKey[],
  key: PerfHudMetricKey,
): PerfHudMetricKey[] {
  const exists = current.includes(key);
  if (exists) {
    // 禁止取消最后一项，避免出现空白浮窗
    if (current.length <= 1) {
      return [...current];
    }
    return current.filter((item) => item !== key);
  }
  const nextSet = new Set<PerfHudMetricKey>([...current, key]);
  return ALL_PERF_HUD_METRICS.filter((item) => nextSet.has(item));
}

export function applyPerfHudPreset(
  current: PerfHudConfig,
  presetId: PerfHudPresetId,
  options?: { autoEnable?: boolean },
): PerfHudConfig {
  const preset = PERF_HUD_PRESETS.find((item) => item.id === presetId);
  if (!preset) return { ...current, metrics: [...current.metrics] };
  return {
    ...preset.patch,
    metrics: [...preset.patch.metrics],
    enabled: options?.autoEnable ? true : current.enabled,
  };
}

function sameMetricsList(
  a: readonly PerfHudMetricKey[],
  b: readonly PerfHudMetricKey[],
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function detectActivePerfHudPreset(config: PerfHudConfig): PerfHudPresetId | null {
  for (const preset of PERF_HUD_PRESETS) {
    const p = preset.patch;
    if (
      config.layout === p.layout &&
      config.theme === p.theme &&
      config.size === p.size &&
      config.stripPosition === p.stripPosition &&
      Math.abs(config.opacity - p.opacity) < 0.01 &&
      config.intervalMs === p.intervalMs &&
      config.passThrough === p.passThrough &&
      config.showLabels === p.showLabels &&
      config.autoWarnHighlight === p.autoWarnHighlight &&
      config.onlyShowOnAlert === p.onlyShowOnAlert &&
      sameMetricsList(config.metrics, p.metrics)
    ) {
      return preset.id;
    }
  }
  return null;
}

export function evaluatePerfMetricSeverity(
  key: PerfHudMetricKey,
  snapshot: PerfHudSnapshot,
): PerfHudSeverity {
  switch (key) {
    case 'fps': {
      const fps = snapshot.fps;
      if (fps == null || !Number.isFinite(fps)) return 'neutral';
      if (fps < 30) return 'critical';
      if (fps < 48) return 'warn';
      return 'ok';
    }
    case 'jank': {
      const jank = snapshot.jankCount;
      if (jank == null || !Number.isFinite(jank)) return 'neutral';
      if (jank >= 8) return 'critical';
      if (jank >= 3) return 'warn';
      return 'ok';
    }
    case 'frameMs': {
      const ms = snapshot.gpuFrameMs ?? snapshot.worstFrameMs;
      if (ms == null || !Number.isFinite(ms)) return 'neutral';
      if (ms >= 33) return 'critical';
      if (ms >= 20) return 'warn';
      return 'ok';
    }
    case 'cpu': {
      const cpu = snapshot.cpuPercent;
      if (cpu == null || !Number.isFinite(cpu)) return 'neutral';
      if (cpu >= 85) return 'critical';
      if (cpu >= 65) return 'warn';
      return 'ok';
    }
    case 'memAvail': {
      const avail = snapshot.memAvailBytes;
      if (avail == null || !Number.isFinite(avail)) return 'neutral';
      const mb = avail / (1024 * 1024);
      if (mb < 250) return 'critical';
      if (mb < 500) return 'warn';
      return 'ok';
    }
    case 'thermal': {
      const t = snapshot.thermalState;
      if (t === 'critical') return 'critical';
      if (t === 'serious') return 'warn';
      if (t === 'fair') return 'neutral';
      if (t === 'nominal') return 'ok';
      return 'neutral';
    }
    case 'battery': {
      const temp = snapshot.batteryTempC;
      if (temp != null && Number.isFinite(temp)) {
        if (temp >= 43) return 'critical';
        if (temp >= 39) return 'warn';
        return 'ok';
      }
      return 'neutral';
    }
    default:
      return 'neutral';
  }
}

export function formatHudBytesCompact(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return '—';
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) {
    return `${(mb / 1024).toFixed(1)}G`;
  }
  if (mb >= 100) {
    return `${Math.round(mb)}M`;
  }
  return `${mb.toFixed(0)}M`;
}

export function formatHudSpeedCompact(bps: number | null | undefined): string {
  if (bps == null || !Number.isFinite(bps) || bps < 0) return '—';
  if (bps < 1024) return `${Math.round(bps)}B`;
  const kb = bps / 1024;
  if (kb < 1024) return kb >= 100 ? `${Math.round(kb)}K` : `${kb.toFixed(0)}K`;
  const mb = kb / 1024;
  return mb >= 10 ? `${mb.toFixed(0)}M` : `${mb.toFixed(1)}M`;
}

export function formatThermalShortLabel(
  state: PerfHudSnapshot['thermalState'] | undefined,
): string {
  switch (state) {
    case 'nominal':
      return '凉';
    case 'fair':
      return '温';
    case 'serious':
      return '热';
    case 'critical':
      return '烫';
    default:
      return '—';
  }
}

export function getPerfHudMetricMeta(key: PerfHudMetricKey): PerfHudMetricMeta {
  return (
    PERF_HUD_METRIC_CATALOG.find((item) => item.key === key) ?? PERF_HUD_METRIC_CATALOG[0]
  );
}

/**
 * 2 周期滞回防抖：触发 warn / critical 后至少保持 holdCycles 个采样周期再回落，
 * warn -> critical 升级立即生效，避免临界值抖动闪屏。
 */
export function stepPerfHudHysteresis(
  prev: PerfHudHysteresisEntry | undefined,
  rawSeverity: PerfHudSeverity,
  holdCycles: number = PERF_HUD_HYSTERESIS_HOLD_CYCLES,
): PerfHudHysteresisEntry {
  const safeHold = Math.max(0, Math.floor(holdCycles));
  if (rawSeverity === 'critical') {
    return { effectiveSeverity: 'critical', holdRemaining: safeHold };
  }
  if (rawSeverity === 'warn') {
    if (prev?.effectiveSeverity === 'critical' && prev.holdRemaining > 0) {
      return { effectiveSeverity: 'critical', holdRemaining: prev.holdRemaining - 1 };
    }
    return { effectiveSeverity: 'warn', holdRemaining: safeHold };
  }
  if (
    prev &&
    (prev.effectiveSeverity === 'warn' || prev.effectiveSeverity === 'critical') &&
    prev.holdRemaining > 0
  ) {
    return {
      effectiveSeverity: prev.effectiveSeverity,
      holdRemaining: prev.holdRemaining - 1,
    };
  }
  return { effectiveSeverity: rawSeverity, holdRemaining: 0 };
}

/**
 * 异常日志节流：同一指标同一级别在 throttleMs（默认 10s）内只上报一次，
 * 但 warn -> critical 升级立即放行。
 */
export function shouldEmitPerfHudAnomaly(
  prev: PerfHudAnomalyThrottleEntry | undefined,
  severity: 'warn' | 'critical',
  nowMs: number,
  throttleMs: number = PERF_HUD_ANOMALY_THROTTLE_MS,
): boolean {
  if (!prev) return true;
  if (prev.severity === 'warn' && severity === 'critical') return true;
  if (prev.severity !== severity) return true;
  return nowMs - prev.timestamp >= throttleMs;
}
