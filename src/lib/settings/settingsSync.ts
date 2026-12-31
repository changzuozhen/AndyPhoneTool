/**
 * 全局设置中心与相册整理页面的运行时偏好同步总线：
 * - 读写 AsyncStorage 中的相册偏好、EXIF 常驻开关、追脸手势引导已读标记；
 * - 修改相册偏好时同步更新 SecureStore 紧凑上下文备份（严格保留书签、范围、预设及 lastSession）；
 * - 通过内存 Pub/Sub 即时通知所有订阅页面刷新。
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

import {
  COMPACT_CULL_CONTEXT_BACKUP_V1_KEY,
  DEFAULT_PHOTO_CULL_PREFS,
  PREFS_V1_KEY,
  buildCompactCullContextBackup,
  parseCompactCullContextBackup,
  sanitizeSessionContext,
  savePhotoCullPrefsV1,
} from '@/lib/photo-cull/cullPersistence';
import { PHOTO_CULL_FACE_GUIDE_SEEN_V1_KEY } from '@/lib/photo-cull/gestureGuideModel';
import type { PhotoCullPrefs } from '@/lib/photo-cull/types';
import {
  PIN_EXIF_HUD_STORAGE_KEY,
  mergePhotoCullPrefsPatch,
  type EditablePhotoCullPrefsPatch,
} from './settingsModel';

export interface GlobalPhotoCullUiPrefs {
  prefs: PhotoCullPrefs;
  pinnedExifHud: boolean;
  faceGuideSeen: boolean;
}

const listeners = new Set<(state: GlobalPhotoCullUiPrefs) => void>();

function notifyListeners(state: GlobalPhotoCullUiPrefs): void {
  const snapshot: GlobalPhotoCullUiPrefs = {
    prefs: { ...state.prefs },
    pinnedExifHud: state.pinnedExifHud,
    faceGuideSeen: state.faceGuideSeen,
  };
  for (const listener of listeners) {
    try {
      listener(snapshot);
    } catch {
      // 单个订阅方异常不影响其他监听者
    }
  }
}

function parseStoredPhotoCullPrefs(raw: string | null): PhotoCullPrefs {
  if (!raw) return { ...DEFAULT_PHOTO_CULL_PREFS };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ...DEFAULT_PHOTO_CULL_PREFS };
    }
    const obj = parsed as Partial<PhotoCullPrefs>;
    const lastSession = sanitizeSessionContext(obj.lastSession);
    return {
      gestureMode: obj.gestureMode === 'phoom_up' ? 'phoom_up' : 'four_way',
      sortOrder: obj.sortOrder === 'oldest' ? 'oldest' : 'newest',
      activePresetId: obj.activePresetId ?? null,
      nasSpace: obj.nasSpace === 'personal' ? 'personal' : 'shared',
      autoSyncNasRatings:
        typeof obj.autoSyncNasRatings === 'boolean'
          ? obj.autoSyncNasRatings
          : DEFAULT_PHOTO_CULL_PREFS.autoSyncNasRatings,
      ...(lastSession ? { lastSession } : {}),
    };
  } catch {
    return { ...DEFAULT_PHOTO_CULL_PREFS };
  }
}

async function writeSecureStoreAfterFirstUnlock(key: string, value: string): Promise<void> {
  try {
    await SecureStore.setItemAsync(key, value, {
      keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK,
    });
  } catch {
    await SecureStore.setItemAsync(key, value);
  }
}

export async function loadGlobalPhotoCullUiPrefs(): Promise<GlobalPhotoCullUiPrefs> {
  const [prefsRaw, pinRaw, guideRaw] = await Promise.all([
    AsyncStorage.getItem(PREFS_V1_KEY).catch(() => null),
    AsyncStorage.getItem(PIN_EXIF_HUD_STORAGE_KEY).catch(() => null),
    AsyncStorage.getItem(PHOTO_CULL_FACE_GUIDE_SEEN_V1_KEY).catch(() => null),
  ]);

  return {
    prefs: parseStoredPhotoCullPrefs(prefsRaw),
    pinnedExifHud: pinRaw === '1',
    faceGuideSeen: guideRaw === '1',
  };
}

export async function patchGlobalPhotoCullPrefs(
  patch: EditablePhotoCullPrefsPatch,
): Promise<PhotoCullPrefs> {
  const current = await loadGlobalPhotoCullUiPrefs();
  const next = mergePhotoCullPrefsPatch(current.prefs, patch);
  await savePhotoCullPrefsV1(AsyncStorage, next);

  if (Platform.OS !== 'web') {
    try {
      const backupRaw = await SecureStore.getItemAsync(COMPACT_CULL_CONTEXT_BACKUP_V1_KEY);
      const parsedBackup = parseCompactCullContextBackup(backupRaw);
      if (parsedBackup) {
        const updatedBackup = buildCompactCullContextBackup({
          prefs: next,
          recentNasScopes: parsedBackup.recentNasScopes,
          resumeBookmarks: parsedBackup.resumeBookmarks,
          cameraPresets: parsedBackup.cameraPresets,
        });
        await writeSecureStoreAfterFirstUnlock(
          COMPACT_CULL_CONTEXT_BACKUP_V1_KEY,
          updatedBackup,
        );
      }
    } catch {
      // Keychain 镜像备份同步失败不阻断主偏好更新
    }
  }

  notifyListeners({
    ...current,
    prefs: next,
  });
  return next;
}

export async function setGlobalPinnedExifHud(pinned: boolean): Promise<boolean> {
  const nextPinned = Boolean(pinned);
  await AsyncStorage.setItem(PIN_EXIF_HUD_STORAGE_KEY, nextPinned ? '1' : '0');
  const current = await loadGlobalPhotoCullUiPrefs();
  notifyListeners({
    ...current,
    pinnedExifHud: nextPinned,
  });
  return nextPinned;
}

export async function resetGlobalPhotoCullGestureGuide(): Promise<void> {
  await AsyncStorage.setItem(PHOTO_CULL_FACE_GUIDE_SEEN_V1_KEY, '0');
  const current = await loadGlobalPhotoCullUiPrefs();
  notifyListeners({
    ...current,
    faceGuideSeen: false,
  });
}

export function subscribeGlobalPhotoCullUiPrefs(
  listener: (state: GlobalPhotoCullUiPrefs) => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
