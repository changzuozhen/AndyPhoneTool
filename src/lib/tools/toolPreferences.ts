import AsyncStorage from '@react-native-async-storage/async-storage';

import { ASYNC_STORAGE_KEYS } from '@/constants/storageKeys';
import { emitLocalSyncDomainEdited } from '@/lib/synology/syncChangeBus';

const STORAGE_KEY = ASYNC_STORAGE_KEYS.TOOL_HUB_PREFS;

export type ToolHubPreferences = {
  pinnedIds: string[];
  recentIds: string[];
};

const EMPTY_PREFERENCES: ToolHubPreferences = {
  pinnedIds: [],
  recentIds: [],
};

function sanitizeStringArray(value: unknown, maxLength: number): string[] {
  if (!Array.isArray(value)) return [];
  const result: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || result.includes(trimmed)) continue;
    result.push(trimmed);
    if (result.length >= maxLength) break;
  }
  return result;
}

export async function loadToolHubPreferences(): Promise<ToolHubPreferences> {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...EMPTY_PREFERENCES, pinnedIds: [], recentIds: [] };
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ...EMPTY_PREFERENCES, pinnedIds: [], recentIds: [] };
    }
    const record = parsed as Record<string, unknown>;
    return {
      pinnedIds: sanitizeStringArray(record.pinnedIds, 24),
      recentIds: sanitizeStringArray(record.recentIds, 12),
    };
  } catch {
    return { ...EMPTY_PREFERENCES, pinnedIds: [], recentIds: [] };
  }
}

const toolHubPrefsListeners = new Set<(prefs: ToolHubPreferences) => void>();

export function subscribeToolHubPreferences(
  listener: (prefs: ToolHubPreferences) => void,
): () => void {
  toolHubPrefsListeners.add(listener);
  return () => {
    toolHubPrefsListeners.delete(listener);
  };
}

function notifyToolHubPrefsListeners(prefs: ToolHubPreferences): void {
  const snapshot: ToolHubPreferences = {
    pinnedIds: [...prefs.pinnedIds],
    recentIds: [...prefs.recentIds],
  };
  for (const listener of toolHubPrefsListeners) {
    try {
      listener(snapshot);
    } catch {
      // 单个订阅方异常不影响其他监听者
    }
  }
}

export async function saveToolHubPreferences(
  prefs: ToolHubPreferences,
  options?: { fromRemoteSync?: boolean },
): Promise<void> {
  const payload: ToolHubPreferences = {
    pinnedIds: sanitizeStringArray(prefs.pinnedIds, 24),
    recentIds: sanitizeStringArray(prefs.recentIds, 12),
  };
  let pinnedChanged = false;
  if (!options?.fromRemoteSync) {
    const prev = await loadToolHubPreferences();
    pinnedChanged = JSON.stringify(prev.pinnedIds) !== JSON.stringify(payload.pinnedIds);
  }
  try {
    await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // 存储不可用时静默降级为内存状态，避免阻断首页浏览
  } finally {
    notifyToolHubPrefsListeners(payload);
    if (pinnedChanged && !options?.fromRemoteSync) {
      emitLocalSyncDomainEdited('toolHubPinnedIds');
    }
  }
}

export async function clearRecentToolIds(): Promise<ToolHubPreferences> {
  const current = await loadToolHubPreferences();
  const next: ToolHubPreferences = {
    pinnedIds: current.pinnedIds,
    recentIds: [],
  };
  await saveToolHubPreferences(next);
  return next;
}

export async function clearPinnedToolIds(): Promise<ToolHubPreferences> {
  const current = await loadToolHubPreferences();
  const next: ToolHubPreferences = {
    pinnedIds: [],
    recentIds: current.recentIds,
  };
  await saveToolHubPreferences(next);
  return next;
}
