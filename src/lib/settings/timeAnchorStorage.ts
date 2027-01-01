/**
 * 时间基准（Time Anchor）本机持久化与跨页面实时 Pub/Sub 总线。
 * 数据仅存本机 AsyncStorage，绝不写入代码库或日志，保障家庭/个人隐私。
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

import {
  DEFAULT_TIME_ANCHOR_CONFIG,
  TIME_ANCHOR_CONFIG_V1_KEY,
  sanitizeTimeAnchorConfig,
  type TimeAnchorConfig,
} from '@/lib/photo-cull/timeAnchorModel';

const listeners = new Set<(config: TimeAnchorConfig) => void>();

function cloneConfig(cfg: TimeAnchorConfig): TimeAnchorConfig {
  return {
    ...cfg,
    anchors: cfg.anchors.map((a) => ({ ...a })),
  };
}

function notify(cfg: TimeAnchorConfig): void {
  const snap = cloneConfig(cfg);
  for (const listener of listeners) {
    try {
      listener(snap);
    } catch {
      // 忽略单个订阅方异常
    }
  }
}

export async function loadTimeAnchorConfig(): Promise<TimeAnchorConfig> {
  const raw = await AsyncStorage.getItem(TIME_ANCHOR_CONFIG_V1_KEY).catch(() => null);
  if (!raw) return cloneConfig(DEFAULT_TIME_ANCHOR_CONFIG);
  try {
    return sanitizeTimeAnchorConfig(JSON.parse(raw));
  } catch {
    return cloneConfig(DEFAULT_TIME_ANCHOR_CONFIG);
  }
}

export async function saveTimeAnchorConfig(next: TimeAnchorConfig): Promise<TimeAnchorConfig> {
  const clean = sanitizeTimeAnchorConfig(next);
  await AsyncStorage.setItem(TIME_ANCHOR_CONFIG_V1_KEY, JSON.stringify(clean));
  notify(clean);
  return clean;
}

export async function patchTimeAnchorConfig(
  patch: Partial<TimeAnchorConfig>,
): Promise<TimeAnchorConfig> {
  const current = await loadTimeAnchorConfig();
  return saveTimeAnchorConfig({
    ...current,
    ...patch,
  });
}

export function subscribeTimeAnchorConfig(
  listener: (config: TimeAnchorConfig) => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
