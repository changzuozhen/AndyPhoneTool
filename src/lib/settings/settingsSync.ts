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
  CAPSULES_V1_KEY,
  COMPACT_CULL_CONTEXT_BACKUP_V1_KEY,
  DEFAULT_PHOTO_CULL_PREFS,
  PREFS_V1_KEY,
  buildCompactCullContextBackup,
  parseCompactCullContextBackup,
  sanitizeSessionContext,
  saveCapsulesV1,
  savePhotoCullPrefsV1,
} from '@/lib/photo-cull/cullPersistence';
import {
  DECK_DISPLAY_CONFIG_KEY,
  DEFAULT_DECK_DISPLAY_CONFIG,
  patchDeckDisplayConfig,
  sanitizeDeckDisplayConfig,
  type DeckDisplayConfig,
} from '@/lib/photo-cull/deckDisplayModel';
import { PHOTO_CULL_FACE_GUIDE_SEEN_V1_KEY } from '@/lib/photo-cull/gestureGuideModel';
import type { PhotoCullPrefs, QuickCapsule } from '@/lib/photo-cull/types';
import { emitLocalSyncDomainEdited } from '@/lib/synology/syncChangeBus';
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
const deckDisplayListeners = new Set<(config: DeckDisplayConfig) => void>();
const capsulesListeners = new Set<(capsules: QuickCapsule[]) => void>();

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

function notifyDeckDisplayListeners(config: DeckDisplayConfig): void {
  const snapshot: DeckDisplayConfig = { ...config };
  for (const listener of deckDisplayListeners) {
    try {
      listener(snapshot);
    } catch {
      // 单个订阅方异常不影响其他监听者
    }
  }
}

function notifyCapsulesListeners(capsules: readonly QuickCapsule[]): void {
  const snapshot = capsules.map((c) => ({ ...c }));
  for (const listener of capsulesListeners) {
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
  options?: { fromRemoteSync?: boolean },
): Promise<PhotoCullPrefs> {
  const current = await loadGlobalPhotoCullUiPrefs();
  const next = mergePhotoCullPrefsPatch(current.prefs, patch);
  const coreChanged =
    current.prefs.gestureMode !== next.gestureMode ||
    current.prefs.sortOrder !== next.sortOrder ||
    (current.prefs.activePresetId ?? null) !== (next.activePresetId ?? null) ||
    current.prefs.nasSpace !== next.nasSpace ||
    Boolean(current.prefs.autoSyncNasRatings ?? true) !== Boolean(next.autoSyncNasRatings ?? true);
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
  if (coreChanged && !options?.fromRemoteSync) {
    emitLocalSyncDomainEdited('photoCullPrefs');
  }
  return next;
}

export async function loadPhotoCullCapsules(): Promise<QuickCapsule[] | null> {
  const raw = await AsyncStorage.getItem(CAPSULES_V1_KEY).catch(() => null);
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as QuickCapsule[]) : null;
  } catch {
    return null;
  }
}

export async function savePhotoCullCapsules(
  capsules: readonly QuickCapsule[],
  options?: { fromRemoteSync?: boolean },
): Promise<void> {
  await saveCapsulesV1(AsyncStorage, capsules);
  notifyCapsulesListeners(capsules);
  if (!options?.fromRemoteSync) {
    emitLocalSyncDomainEdited('capsules');
  }
}

export function subscribePhotoCullCapsules(
  listener: (capsules: QuickCapsule[]) => void,
): () => void {
  capsulesListeners.add(listener);
  return () => {
    capsulesListeners.delete(listener);
  };
}

export async function loadDeckDisplayConfig(): Promise<DeckDisplayConfig> {
  const raw = await AsyncStorage.getItem(DECK_DISPLAY_CONFIG_KEY).catch(() => null);
  if (raw !== null) {
    try {
      const parsed: unknown = JSON.parse(raw);
      return sanitizeDeckDisplayConfig(parsed);
    } catch {
      // 配置 JSON 损坏时回退默认并保留旧 EXIF 开关偏好
    }
  }
  const pinRaw = await AsyncStorage.getItem(PIN_EXIF_HUD_STORAGE_KEY).catch(() => null);
  if (pinRaw === '1') {
    return patchDeckDisplayConfig(DEFAULT_DECK_DISPLAY_CONFIG, { showExifHud: true });
  }
  return { ...DEFAULT_DECK_DISPLAY_CONFIG };
}

export async function saveDeckDisplayConfig(
  next: DeckDisplayConfig,
  options?: { fromRemoteSync?: boolean },
): Promise<DeckDisplayConfig> {
  const sanitized = sanitizeDeckDisplayConfig(next);
  let changed = false;
  if (!options?.fromRemoteSync) {
    const prev = await loadDeckDisplayConfig();
    changed = JSON.stringify(prev) !== JSON.stringify(sanitized);
  }
  await AsyncStorage.setItem(DECK_DISPLAY_CONFIG_KEY, JSON.stringify(sanitized));

  const nextPinVal = sanitized.showExifHud ? '1' : '0';
  const prevPinRaw = await AsyncStorage.getItem(PIN_EXIF_HUD_STORAGE_KEY).catch(() => null);
  if (prevPinRaw !== nextPinVal) {
    await AsyncStorage.setItem(PIN_EXIF_HUD_STORAGE_KEY, nextPinVal);
    const current = await loadGlobalPhotoCullUiPrefs();
    notifyListeners({
      ...current,
      pinnedExifHud: sanitized.showExifHud,
    });
  }

  notifyDeckDisplayListeners(sanitized);
  if (changed && !options?.fromRemoteSync) {
    emitLocalSyncDomainEdited('deckDisplay');
  }
  return sanitized;
}

export function subscribeDeckDisplayConfig(
  listener: (config: DeckDisplayConfig) => void,
): () => void {
  deckDisplayListeners.add(listener);
  return () => {
    deckDisplayListeners.delete(listener);
  };
}

export async function setGlobalPinnedExifHud(
  pinned: boolean,
  options?: { fromRemoteSync?: boolean },
): Promise<boolean> {
  const nextPinned = Boolean(pinned);
  const prevPinRaw = await AsyncStorage.getItem(PIN_EXIF_HUD_STORAGE_KEY).catch(() => null);
  const changed = (prevPinRaw === '1') !== nextPinned;
  await AsyncStorage.setItem(PIN_EXIF_HUD_STORAGE_KEY, nextPinned ? '1' : '0');

  let mirroredDeckConfig: DeckDisplayConfig | null = null;
  try {
    const deckRaw = await AsyncStorage.getItem(DECK_DISPLAY_CONFIG_KEY);
    if (deckRaw !== null) {
      const parsed: unknown = JSON.parse(deckRaw);
      const currentDeck = sanitizeDeckDisplayConfig(parsed);
      if (currentDeck.showExifHud !== nextPinned) {
        mirroredDeckConfig = patchDeckDisplayConfig(currentDeck, {
          showExifHud: nextPinned,
        });
        await AsyncStorage.setItem(
          DECK_DISPLAY_CONFIG_KEY,
          JSON.stringify(mirroredDeckConfig),
        );
      } else {
        mirroredDeckConfig = currentDeck;
      }
    }
  } catch {
    // 镜像同步失败不阻断旧 EXIF HUD 开关
  }

  const current = await loadGlobalPhotoCullUiPrefs();
  notifyListeners({
    ...current,
    pinnedExifHud: nextPinned,
  });
  if (mirroredDeckConfig !== null) {
    notifyDeckDisplayListeners(mirroredDeckConfig);
  }
  if (changed && !options?.fromRemoteSync) {
    emitLocalSyncDomainEdited('deckDisplay');
  }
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
