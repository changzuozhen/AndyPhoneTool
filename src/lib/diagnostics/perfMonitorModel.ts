/**
 * 性能监控按需开关纯模型（零 React Native / expo-* 依赖，供 App 与 node --test 共用）。
 * 设计目标：默认关闭全部高开销实时监控（FPS rAF、传感器高频采样、定时遥测/缓存轮询），
 * 仅在用户主动排查问题时按需开启，正常使用期间零额外后台开销。
 */

import { ASYNC_STORAGE_KEYS } from '../../constants/storageKeys.ts';

export const PERF_MONITOR_PREFS_KEY = ASYNC_STORAGE_KEYS.PERF_MONITOR_PREFS;

export type TelemetryPollingIntervalMs = 5000 | 10000;
export type SensorSampleIntervalMs = 100 | 300;

export interface PerfMonitorPreferences {
  /** 实时 FPS 计数（requestAnimationFrame 循环），默认关闭 */
  liveFpsEnabled: boolean;
  /** 实时传感器实验室（加速度/陀螺仪/磁力/气压/照度），默认关闭 */
  liveSensorsEnabled: boolean;
  /** 设备信息页定时遥测与缓存占用轮询，默认关闭（仅进页与手动刷新读取一次） */
  telemetryPollingEnabled: boolean;
  /** 定时遥测轮询间隔（ms）：5000 / 10000，默认 5000 */
  telemetryPollingIntervalMs: TelemetryPollingIntervalMs;
  /** 传感器采样间隔（ms）：300 / 100，默认 300（低开销） */
  sensorIntervalMs: SensorSampleIntervalMs;
}

export const DEFAULT_PERF_MONITOR_PREFS: PerfMonitorPreferences = {
  liveFpsEnabled: false,
  liveSensorsEnabled: false,
  telemetryPollingEnabled: false,
  telemetryPollingIntervalMs: 5000,
  sensorIntervalMs: 300,
};

export function sanitizePerfMonitorPreferences(
  raw: unknown,
  fallback: PerfMonitorPreferences = DEFAULT_PERF_MONITOR_PREFS,
): PerfMonitorPreferences {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...fallback };
  }
  const obj = raw as Record<string, unknown>;
  const pollingInterval: TelemetryPollingIntervalMs =
    obj.telemetryPollingIntervalMs === 10000 || obj.telemetryPollingIntervalMs === 5000
      ? obj.telemetryPollingIntervalMs
      : fallback.telemetryPollingIntervalMs;
  const sensorInterval: SensorSampleIntervalMs =
    obj.sensorIntervalMs === 100 || obj.sensorIntervalMs === 300
      ? obj.sensorIntervalMs
      : fallback.sensorIntervalMs;

  return {
    liveFpsEnabled:
      typeof obj.liveFpsEnabled === 'boolean' ? obj.liveFpsEnabled : fallback.liveFpsEnabled,
    liveSensorsEnabled:
      typeof obj.liveSensorsEnabled === 'boolean'
        ? obj.liveSensorsEnabled
        : fallback.liveSensorsEnabled,
    telemetryPollingEnabled:
      typeof obj.telemetryPollingEnabled === 'boolean'
        ? obj.telemetryPollingEnabled
        : fallback.telemetryPollingEnabled,
    telemetryPollingIntervalMs: pollingInterval,
    sensorIntervalMs: sensorInterval,
  };
}

export function countEnabledPerfMonitors(prefs: PerfMonitorPreferences): number {
  return (
    Number(prefs.liveFpsEnabled) +
    Number(prefs.liveSensorsEnabled) +
    Number(prefs.telemetryPollingEnabled)
  );
}

export function buildAllPerfMonitorsPatch(enabled: boolean): Partial<PerfMonitorPreferences> {
  return {
    liveFpsEnabled: enabled,
    liveSensorsEnabled: enabled,
    telemetryPollingEnabled: enabled,
  };
}
