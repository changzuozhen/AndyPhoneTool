export type SaveToLibraryResult =
  | { ok: true; assetId: string }
  | {
      ok: false;
      reason: 'web_unsupported' | 'permission_denied' | 'error';
      canAskAgain?: boolean;
      message: string;
    };

export type MediaLibraryPermissionSnapshot = {
  granted: boolean;
  canAskAgain: boolean;
};

export type MediaLibrarySaveAdapter = {
  platformOs: string;
  getPermissionsAsync: (writeOnly: boolean) => Promise<MediaLibraryPermissionSnapshot>;
  requestPermissionsAsync: (writeOnly: boolean) => Promise<MediaLibraryPermissionSnapshot>;
  createAsset: (uri: string) => Promise<{ id: string }>;
  classifyError?: (error: unknown, fallback: string) => string;
};

export type ImpactFeedbackLevel = 'light' | 'medium' | 'heavy';
export type NotificationFeedbackLevel = 'success' | 'warning' | 'error';

function loadPlatformOs(): string {
  try {
    // 延迟加载以支持 Node 单测直接导入本模块
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { Platform } = require('react-native') as { Platform: { OS: string } };
    return Platform.OS;
  } catch {
    return 'web';
  }
}

export async function triggerSelectionHaptic(): Promise<void> {
  if (loadPlatformOs() === 'web') return;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const Haptics = require('expo-haptics') as typeof import('expo-haptics');
    await Haptics.selectionAsync();
  } catch {
    // 忽略无震动马达或不支持环境
  }
}

export async function triggerImpactHaptic(level: ImpactFeedbackLevel): Promise<void> {
  if (loadPlatformOs() === 'web') return;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const Haptics = require('expo-haptics') as typeof import('expo-haptics');
    const style =
      level === 'heavy'
        ? Haptics.ImpactFeedbackStyle.Heavy
        : level === 'light'
          ? Haptics.ImpactFeedbackStyle.Light
          : Haptics.ImpactFeedbackStyle.Medium;
    await Haptics.impactAsync(style);
  } catch {
    // 忽略不支持环境
  }
}

export async function triggerNotificationHaptic(
  level: NotificationFeedbackLevel,
): Promise<void> {
  if (loadPlatformOs() === 'web') return;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const Haptics = require('expo-haptics') as typeof import('expo-haptics');
    const type =
      level === 'success'
        ? Haptics.NotificationFeedbackType.Success
        : level === 'warning'
          ? Haptics.NotificationFeedbackType.Warning
          : Haptics.NotificationFeedbackType.Error;
    await Haptics.notificationAsync(type);
  } catch {
    // 忽略不支持环境
  }
}

/**
 * 纯注入式相册保存流程（便于 Node 单元测试完整覆盖全部权限分支）。
 */
export async function saveCaptureToLibraryWithAdapter(
  uri: string,
  adapter: MediaLibrarySaveAdapter,
): Promise<SaveToLibraryResult> {
  if (adapter.platformOs === 'web') {
    return {
      ok: false,
      reason: 'web_unsupported',
      message: '已拍摄完成（Web 端暂不支持写入系统相册）。',
    };
  }

  try {
    const current = await adapter.getPermissionsAsync(true);
    const finalPerm = current.granted
      ? current
      : current.canAskAgain
        ? await adapter.requestPermissionsAsync(true)
        : current;

    if (!finalPerm.granted) {
      return {
        ok: false,
        reason: 'permission_denied',
        canAskAgain: finalPerm.canAskAgain,
        message: finalPerm.canAskAgain
          ? '需要相册写入权限才能保存，请重试并允许权限。'
          : '相册写入权限已关闭，请前往系统设置开启。',
      };
    }

    const asset = await adapter.createAsset(uri);
    return { ok: true, assetId: asset.id };
  } catch (error) {
    const fallback = '保存到系统相册失败';
    const message = adapter.classifyError
      ? adapter.classifyError(error, fallback)
      : error instanceof Error && error.message.trim().length > 0
        ? `${fallback}（${error.message.trim()}）`
        : fallback;
    return {
      ok: false,
      reason: 'error',
      message,
    };
  }
}

/**
 * 使用 Expo SDK 58 `expo-media-library` 新版 OOP API (`Asset.create`) 保存拍照或录像到系统相册。
 */
export async function saveCaptureToLibrary(
  uri: string,
  classifyError?: (error: unknown, fallback: string) => string,
): Promise<SaveToLibraryResult> {
  const platformOs = loadPlatformOs();
  if (platformOs === 'web') {
    return saveCaptureToLibraryWithAdapter(uri, {
      platformOs: 'web',
      getPermissionsAsync: async () => ({ granted: false, canAskAgain: false }),
      requestPermissionsAsync: async () => ({ granted: false, canAskAgain: false }),
      createAsset: async () => ({ id: '' }),
      classifyError,
    });
  }

  // 延迟加载以兼容 Web 预览（与 localMediaProvider 保持一致）
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const mediaLib = require('expo-media-library') as typeof import('expo-media-library');

  return saveCaptureToLibraryWithAdapter(uri, {
    platformOs,
    getPermissionsAsync: (writeOnly) => mediaLib.getPermissionsAsync(writeOnly),
    requestPermissionsAsync: (writeOnly) => mediaLib.requestPermissionsAsync(writeOnly),
    createAsset: async (assetUri) => {
      const asset = await mediaLib.Asset.create(assetUri);
      return { id: asset.id };
    },
    classifyError,
  });
}
