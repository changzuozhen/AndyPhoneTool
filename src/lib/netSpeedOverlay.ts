import AsyncStorage from '@react-native-async-storage/async-storage';

import type { OverlayConfig } from 'net-speed-overlay';
import NetSpeedOverlay from 'net-speed-overlay';
import { Linking, PermissionsAndroid, Platform } from 'react-native';

import {
  computeJitterMs,
  evaluateLatencyGrade,
  formatSpeedByUnit,
  type LatencyProbeResult,
  type SpeedUnitMode,
} from './net-speed/speedMetrics';
import { ASYNC_STORAGE_KEYS } from '@/constants/storageKeys';
import { emitLocalSyncDomainEdited } from './synology/syncChangeBus';

const PREFS_STORAGE_KEY = ASYNC_STORAGE_KEYS.NET_SPEED_OVERLAY_PREFS;

export const DEFAULT_OVERLAY_PREFS: OverlayConfig = {
  style: 'sparkline',
  unitMode: 'byte',
  intervalMs: 1000,
  idleFade: true,
  edgeSnap: true,
  mixAudio: true,
};

export type ProbeTarget = {
  id: string;
  label: string;
  url: string;
};

export const DEFAULT_PROBE_TARGETS: ProbeTarget[] = [
  {
    id: 'cloudflare',
    label: 'Cloudflare 边缘节点',
    url: 'https://1.1.1.1/cdn-cgi/trace',
  },
  {
    id: 'apple',
    label: 'Apple 连通性节点',
    url: 'https://captive.apple.com/hotspot-detect.html',
  },
  {
    id: 'cn',
    label: '国内网络探测',
    url: 'https://connectivitycheck.platform.hicloud.com/generate_204',
  },
];

const ERROR_PATTERNS: Array<{ match: RegExp; message: string }> = [
  {
    match: /E_NO_PERMISSION|Overlay permission|悬浮窗权限/i,
    message: '未获得「显示在其他应用上层」权限，请在系统设置中开启后重试。',
  },
  {
    match: /E_NO_CONTEXT|React context/i,
    message: '应用尚未就绪，请返回后重新进入此页面。',
  },
  {
    match: /不支持画中画|Picture in Picture|PiP/i,
    message: '当前设备不支持画中画，无法显示网速悬浮窗。',
  },
  {
    match: /画中画暂不可用|notPossible/i,
    message: '画中画暂不可用，请保持 App 在前台后重试。',
  },
  {
    match: /无法获取应用窗口|noWindow/i,
    message: '无法初始化悬浮窗，请完全关闭 App 后重新打开。',
  },
  {
    match: /E_START_TIMEOUT|启动超时/i,
    message: '悬浮窗启动超时。请确认权限仍然开启，然后重试。',
  },
  {
    match: /启动画中画失败|startFailed|failed to start/i,
    message: '画中画启动失败，请确认没有其他画中画正在运行后重试。',
  },
];

export function mapOverlayError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const matched = ERROR_PATTERNS.find(({ match }) => match.test(message));
  return matched?.message ?? (message || '操作失败，请稍后重试');
}

export function formatSpeed(
  bytesPerSecond: number,
  unitMode: SpeedUnitMode = 'byte',
): string {
  return formatSpeedByUnit(bytesPerSecond, unitMode).text;
}

export async function loadOverlayPrefs(): Promise<OverlayConfig> {
  try {
    const raw = await AsyncStorage.getItem(PREFS_STORAGE_KEY);
    if (!raw) return DEFAULT_OVERLAY_PREFS;
    return { ...DEFAULT_OVERLAY_PREFS, ...JSON.parse(raw) };
  } catch {
    return DEFAULT_OVERLAY_PREFS;
  }
}

const overlayPrefsListeners = new Set<(config: OverlayConfig) => void>();

export function subscribeOverlayPrefs(
  listener: (config: OverlayConfig) => void,
): () => void {
  overlayPrefsListeners.add(listener);
  return () => {
    overlayPrefsListeners.delete(listener);
  };
}

function notifyOverlayPrefsListeners(config: OverlayConfig): void {
  const snapshot: OverlayConfig = { ...config };
  for (const listener of overlayPrefsListeners) {
    try {
      listener(snapshot);
    } catch {
      // 单个订阅方异常不影响其他监听者
    }
  }
}

export async function saveOverlayPrefs(
  config: OverlayConfig,
  options?: { fromRemoteSync?: boolean },
): Promise<void> {
  let changed = false;
  if (!options?.fromRemoteSync) {
    const prev = await loadOverlayPrefs();
    changed = JSON.stringify(prev) !== JSON.stringify(config);
  }
  try {
    await AsyncStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(config));
  } catch {
    // 忽略本地存储写入异常
  } finally {
    notifyOverlayPrefsListeners(config);
    if (changed && !options?.fromRemoteSync) {
      emitLocalSyncDomainEdited('netSpeedOverlay');
    }
  }
}

export async function updateOverlayPrefs(
  patch: Partial<OverlayConfig>,
): Promise<OverlayConfig> {
  const current = await loadOverlayPrefs();
  let next: OverlayConfig = { ...current, ...patch };
  await saveOverlayPrefs(next);

  if (NetSpeedOverlay.isSupported()) {
    try {
      if (await NetSpeedOverlay.isRunning()) {
        const updated = await NetSpeedOverlay.updateConfig(patch);
        if (updated && typeof updated === 'object') {
          next = { ...next, ...updated };
          await saveOverlayPrefs(next);
        }
      }
    } catch {
      // 原生悬浮窗配置更新失败时保留已保存偏好
    }
  }

  return next;
}

async function measureSingleRtt(url: string, timeoutMs = 3500): Promise<number> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const startedAt = Date.now();
  try {
    await fetch(url, {
      method: 'GET',
      cache: 'no-store',
      signal: controller.signal,
    });
    return Math.max(1, Date.now() - startedAt);
  } finally {
    clearTimeout(timer);
  }
}

export async function probeEndpointLatency(
  target: ProbeTarget,
  rounds = 3,
): Promise<LatencyProbeResult> {
  const rtts: number[] = [];
  let lastError: string | undefined;

  for (let i = 0; i < rounds; i += 1) {
    try {
      const rtt = await measureSingleRtt(target.url);
      rtts.push(rtt);
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
  }

  if (rtts.length === 0) {
    const grade = evaluateLatencyGrade(null);
    return {
      id: target.id,
      label: target.label,
      url: target.url,
      rttMs: null,
      jitterMs: 0,
      grade: grade.grade,
      gradeLabel: grade.label,
      ok: false,
      error: lastError ?? '请求超时或不可达',
    };
  }

  const avgRtt = Math.round(rtts.reduce((sum, v) => sum + v, 0) / rtts.length);
  const jitterMs = computeJitterMs(rtts);
  const grade = evaluateLatencyGrade(avgRtt, jitterMs);

  return {
    id: target.id,
    label: target.label,
    url: target.url,
    rttMs: avgRtt,
    jitterMs,
    grade: grade.grade,
    gradeLabel: grade.label,
    ok: true,
  };
}

export async function ensureAndroidNotificationPermission(): Promise<boolean> {
  if (Platform.OS !== 'android' || Number(Platform.Version) < 33) {
    return true;
  }

  const permission = PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS;
  const alreadyGranted = await PermissionsAndroid.check(permission);
  if (alreadyGranted) {
    return true;
  }

  const result = await PermissionsAndroid.request(permission, {
    title: '通知权限',
    message: '网速悬浮窗需要通知权限以显示实时速率通知，便于你从通知栏停止监控。',
    buttonPositive: '允许',
    buttonNegative: '暂不',
  });

  return result === PermissionsAndroid.RESULTS.GRANTED;
}

export function openAppSettings(): void {
  Linking.openSettings().catch(() => {});
}

export function getPlatformHint(running: boolean): string {
  if (Platform.OS === 'ios') {
    return running
      ? '画中画运行中。切到桌面或其他 App 后可看到宽幅网速小窗；在样式区切换形态将实时调整画幅。'
      : 'iOS 通过画中画显示网速，默认开启音频混音以免打断后台音乐；未启动画中画时本页也会实时采样。';
  }

  return running
    ? '系统悬浮窗运行中（已过滤 VPN 隧道双重计数）。支持拖动贴边、双击浮窗切换样式，以及闲时自动半透明降噪。'
    : 'Android 使用 SYSTEM_ALERT_WINDOW 显示全局网速，并在未开浮窗时同样可在页内观察实时波形。';
}

export function getHeroDescription(): string {
  if (Platform.OS === 'ios') {
    return '宽幅画中画渲染 + 本页 60 点双轨波形 + 多节点延迟探测。';
  }

  return '可定制形态的系统悬浮条（防 VPN 双重计数、贴边磁吸、闲时降噪）+ 实时延迟诊断。';
}

export function getPermissionGuide(): string {
  if (Platform.OS === 'android') {
    return '请在系统设置中为 AndyPhoneTool 开启「显示在其他应用上层」，返回 App 后会自动刷新状态。';
  }

  return '请确认设备支持画中画。开启后需切到后台查看系统小窗，本页顶部卡片可直接预览采样速率。';
}
