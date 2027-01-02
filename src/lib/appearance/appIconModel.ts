/**
 * App 图标主题与调试信息模式纯模型：定义 4 套品牌方案（E/D/F/C）、原生 alternate icon 映射、
 * 存储键、解析/序列化与状态同步推导。
 * 约束：零 React Native / expo-* 依赖，仅 import type，零无扩展名相对运行时导入，供 App 与 node --test 共用。
 */

import { ASYNC_STORAGE_KEYS } from '../../constants/storageKeys.ts';

export const APP_ICON_PREFS_STORAGE_KEY = ASYNC_STORAGE_KEYS.APP_ICON_PREFS;

export const DEBUG_NATIVE_ICON_NAME = 'AppIconDebug' as const;

export type AppIconThemeId = 'dial' | 'multitool' | 'deck' | 'prism';

export type BrandNativeIconName =
  | 'AppIconDial'
  | 'AppIconMultitool'
  | 'AppIconDeck'
  | 'AppIconPrism';

export type NativeAppIconName = BrandNativeIconName | typeof DEBUG_NATIVE_ICON_NAME;

export interface AppIconThemeMeta {
  id: AppIconThemeId;
  code: 'E' | 'D' | 'F' | 'C';
  title: string;
  shortTitle: string;
  subtitle: string;
  nativeIconName: BrandNativeIconName;
  accentColor: string;
  isDefault?: boolean;
}

export const APP_ICON_THEMES: readonly AppIconThemeMeta[] = [
  {
    id: 'dial',
    code: 'E',
    title: '方案 E · 精密表盘旋钮',
    shortTitle: '精密表盘',
    subtitle: '深空金属旋钮与蓝宝石刻度',
    nativeIconName: 'AppIconDial',
    accentColor: '#4DA3FF',
    isDefault: true,
  },
  {
    id: 'multitool',
    code: 'D',
    title: '方案 D · 口袋多用模块',
    shortTitle: '口袋模块',
    subtitle: '阳极氧化模块与琥珀指示灯',
    nativeIconName: 'AppIconMultitool',
    accentColor: '#FFB347',
  },
  {
    id: 'deck',
    code: 'F',
    title: '方案 F · 三层玻璃滑卡',
    shortTitle: '玻璃滑卡',
    subtitle: '层叠半透玻璃与冰蓝切面',
    nativeIconName: 'AppIconDeck',
    accentColor: '#7AD0FF',
  },
  {
    id: 'prism',
    code: 'C',
    title: '方案 C · 光学玻璃棱镜',
    shortTitle: '玻璃棱镜',
    subtitle: '折射光学棱镜与电光蓝光晕',
    nativeIconName: 'AppIconPrism',
    accentColor: '#4DA3FF',
  },
];

const THEME_BY_ID: Record<AppIconThemeId, AppIconThemeMeta> = {
  dial: APP_ICON_THEMES[0],
  multitool: APP_ICON_THEMES[1],
  deck: APP_ICON_THEMES[2],
  prism: APP_ICON_THEMES[3],
};

const NATIVE_NAME_TO_THEME_ID: Record<string, AppIconThemeId> = {
  AppIconDial: 'dial',
  AppIconMultitool: 'multitool',
  AppIconDeck: 'deck',
  AppIconPrism: 'prism',
};

export interface AppIconPreferences {
  selectedTheme: AppIconThemeId;
  debugInfoMode: boolean;
}

export const DEFAULT_APP_ICON_PREFS: AppIconPreferences = {
  selectedTheme: 'dial',
  debugInfoMode: false,
};

export function isAppIconThemeId(value: unknown): value is AppIconThemeId {
  return value === 'dial' || value === 'multitool' || value === 'deck' || value === 'prism';
}

export function getAppIconThemeMeta(id: AppIconThemeId): AppIconThemeMeta {
  return THEME_BY_ID[id] ?? THEME_BY_ID.dial;
}

export function resolveTargetNativeIconName(prefs: AppIconPreferences): NativeAppIconName {
  if (prefs.debugInfoMode) {
    return DEBUG_NATIVE_ICON_NAME;
  }
  return getAppIconThemeMeta(prefs.selectedTheme).nativeIconName;
}

export interface NativeIconReconcileOptions {
  primaryIconIsDebug?: boolean;
}

export function isNativeIconMatchingTarget(
  currentNativeIconName: string | null | undefined,
  targetIconName: NativeAppIconName,
  options?: NativeIconReconcileOptions,
): boolean {
  const current = currentNativeIconName?.trim() || null;
  if (current === targetIconName) {
    return true;
  }
  if (
    current === null &&
    targetIconName === 'AppIconDial' &&
    options?.primaryIconIsDebug !== true
  ) {
    return true;
  }
  return false;
}

export function inferPrefsFromNativeIconName(
  iconName: string | null | undefined,
  fallbackTheme: AppIconThemeId = 'dial',
  options?: NativeIconReconcileOptions,
): AppIconPreferences {
  const safeFallback: AppIconThemeId = isAppIconThemeId(fallbackTheme) ? fallbackTheme : 'dial';
  if (iconName === DEBUG_NATIVE_ICON_NAME) {
    return {
      selectedTheme: safeFallback,
      debugInfoMode: true,
    };
  }
  if (iconName === null || iconName === undefined || iconName.trim() === '') {
    if (options?.primaryIconIsDebug === true) {
      return {
        selectedTheme: safeFallback,
        debugInfoMode: true,
      };
    }
    return {
      selectedTheme: 'dial',
      debugInfoMode: false,
    };
  }
  const matchedTheme = NATIVE_NAME_TO_THEME_ID[iconName.trim()];
  if (matchedTheme) {
    return {
      selectedTheme: matchedTheme,
      debugInfoMode: false,
    };
  }
  return {
    selectedTheme: safeFallback,
    debugInfoMode: false,
  };
}

export function normalizeAppIconPreferences(
  input: unknown,
  fallback: AppIconPreferences = DEFAULT_APP_ICON_PREFS,
): AppIconPreferences {
  const safeFallbackTheme = isAppIconThemeId(fallback.selectedTheme)
    ? fallback.selectedTheme
    : DEFAULT_APP_ICON_PREFS.selectedTheme;
  const safeFallbackDebug =
    typeof fallback.debugInfoMode === 'boolean'
      ? fallback.debugInfoMode
      : DEFAULT_APP_ICON_PREFS.debugInfoMode;

  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return {
      selectedTheme: safeFallbackTheme,
      debugInfoMode: safeFallbackDebug,
    };
  }

  const obj = input as Record<string, unknown>;
  return {
    selectedTheme: isAppIconThemeId(obj.selectedTheme) ? obj.selectedTheme : safeFallbackTheme,
    debugInfoMode:
      typeof obj.debugInfoMode === 'boolean' ? obj.debugInfoMode : safeFallbackDebug,
  };
}

export function parseAppIconPreferences(raw: string | null | undefined): AppIconPreferences {
  if (!raw || typeof raw !== 'string') {
    return { ...DEFAULT_APP_ICON_PREFS };
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    return normalizeAppIconPreferences(parsed, DEFAULT_APP_ICON_PREFS);
  } catch {
    return { ...DEFAULT_APP_ICON_PREFS };
  }
}

export function serializeAppIconPreferences(prefs: AppIconPreferences): string {
  const normalized = normalizeAppIconPreferences(prefs, DEFAULT_APP_ICON_PREFS);
  return JSON.stringify(normalized);
}

export function formatActiveAppIconLabel(prefs: AppIconPreferences): string {
  const meta = getAppIconThemeMeta(prefs.selectedTheme);
  if (prefs.debugInfoMode) {
    return `调试信息模式（关闭后恢复 ${meta.code} · ${meta.shortTitle}）`;
  }
  return meta.isDefault ? `${meta.title}（默认）` : meta.title;
}
