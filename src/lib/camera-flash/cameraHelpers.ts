export type LensMode = 'rear' | 'mirror';
export type CaptureMode = 'picture' | 'video';
export type FocusStatus = 'auto' | 'focusing' | 'locked';
export type CameraAutofocusProp = 'on' | 'off';
export type CaptureKind = 'photo' | 'video';

export type PreviewBounds = {
  width: number;
  height: number;
};

export type FocusSafeMargins = {
  top?: number;
  bottom?: number;
  left?: number;
  right?: number;
};

export type FocusPoint = {
  x: number;
  y: number;
  normalizedX: number;
  normalizedY: number;
};

export type PermissionSnapshot =
  | {
      granted: boolean;
      canAskAgain: boolean;
      status?: string;
    }
  | null
  | undefined;

export type MicrophoneRecordingPolicy = {
  mute: boolean;
  shouldRequestPermission: boolean;
  needsSettingsRedirect: boolean;
  audioState: 'enabled' | 'muted_by_user' | 'muted_no_permission';
  statusNote: string | null;
};

export type SavedCaptureFeedback = {
  kind: CaptureKind;
  uri: string;
  assetId?: string;
  savedAt: number;
  durationSec?: number;
  muted?: boolean;
  label: string;
};

export const FOCUS_RING_SIZE = 74;
export const FOCUS_EDGE_PADDING = 44;
export const FOCUS_PULSE_DURATION_MS = 650;
export const FOCUS_RETRIGGER_DELAY_MS = 60;
export const FOCUS_RING_VISIBLE_MS = 2200;
export const PINCH_ZOOM_SENSITIVITY = 0.28;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function roundTo(value: number, decimals = 4): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

/**
 * 将录像秒数格式化为 MM:SS（向下取整，非法或负数归零）。
 */
export function formatRecordingDuration(totalSeconds: number): string {
  const safeSeconds =
    Number.isFinite(totalSeconds) && totalSeconds > 0 ? Math.floor(totalSeconds) : 0;
  const minutes = Math.floor(safeSeconds / 60);
  const seconds = safeSeconds % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

/**
 * 计算预览区域内的安全对焦边距，确保对焦框不被顶部栏或底部控制面板遮挡。
 */
export function buildPreviewFocusMargins(
  isMirrorIlluminated: boolean,
  topBarHeight: number,
  bottomPanelHeight: number,
): FocusSafeMargins {
  if (isMirrorIlluminated) {
    return {
      top: FOCUS_EDGE_PADDING,
      bottom: FOCUS_EDGE_PADDING,
      left: FOCUS_EDGE_PADDING,
      right: FOCUS_EDGE_PADDING,
    };
  }

  return {
    top: Math.max(FOCUS_EDGE_PADDING, Math.max(0, topBarHeight) + 12),
    bottom: Math.max(FOCUS_EDGE_PADDING, Math.max(0, bottomPanelHeight) + 12),
    left: FOCUS_EDGE_PADDING,
    right: FOCUS_EDGE_PADDING,
  };
}

/**
 * 将屏幕点击坐标钳制在安全取景框范围内，并输出归一化坐标 [0, 1]。
 */
export function clampFocusPoint(
  tapX: number,
  tapY: number,
  bounds: PreviewBounds,
  margins: FocusSafeMargins = {},
): FocusPoint | null {
  if (
    !Number.isFinite(tapX) ||
    !Number.isFinite(tapY) ||
    !Number.isFinite(bounds.width) ||
    !Number.isFinite(bounds.height) ||
    bounds.width <= 0 ||
    bounds.height <= 0
  ) {
    return null;
  }

  const leftPad = Math.max(0, margins.left ?? FOCUS_EDGE_PADDING);
  const rightPad = Math.max(0, margins.right ?? FOCUS_EDGE_PADDING);
  const topPad = Math.max(0, margins.top ?? FOCUS_EDGE_PADDING);
  const bottomPad = Math.max(0, margins.bottom ?? FOCUS_EDGE_PADDING);

  const minX = leftPad;
  const maxX = bounds.width - rightPad;
  const minY = topPad;
  const maxY = bounds.height - bottomPad;

  const x = minX <= maxX ? clamp(tapX, minX, maxX) : bounds.width / 2;
  const y = minY <= maxY ? clamp(tapY, minY, maxY) : bounds.height / 2;

  return {
    x: roundTo(x, 2),
    y: roundTo(y, 2),
    normalizedX: roundTo(clamp(x / bounds.width, 0, 1), 4),
    normalizedY: roundTo(clamp(y / bounds.height, 0, 1), 4),
  };
}

/**
 * 获取当前可用取景区域的中心对焦点。
 */
export function getDefaultCenterFocusPoint(
  bounds: PreviewBounds,
  margins: FocusSafeMargins = {},
): FocusPoint | null {
  if (
    !Number.isFinite(bounds.width) ||
    !Number.isFinite(bounds.height) ||
    bounds.width <= 0 ||
    bounds.height <= 0
  ) {
    return null;
  }

  const leftPad = Math.max(0, margins.left ?? FOCUS_EDGE_PADDING);
  const rightPad = Math.max(0, margins.right ?? FOCUS_EDGE_PADDING);
  const topPad = Math.max(0, margins.top ?? FOCUS_EDGE_PADDING);
  const bottomPad = Math.max(0, margins.bottom ?? FOCUS_EDGE_PADDING);

  const centerX =
    leftPad + rightPad < bounds.width
      ? leftPad + (bounds.width - leftPad - rightPad) / 2
      : bounds.width / 2;
  const centerY =
    topPad + bottomPad < bounds.height
      ? topPad + (bounds.height - topPad - bottomPad) / 2
      : bounds.height / 2;

  return clampFocusPoint(centerX, centerY, bounds, margins);
}

/**
 * 计算点击对焦触发时 `expo-camera` `autofocus` 属性的下一步切换状态。
 * - `expo-camera@57.0.6` 仅暴露 `autofocus: 'on' | 'off'`：
 *   - `'off'` 为连续自动对焦（iOS continuousAutoFocus / Android cancelFocusAndMetering）
 *   - `'on'` 触发一次原生自动对焦脉冲（iOS autoFocus / Android startFocusAndMetering）
 * - 若当前已处于 `'on'`，需先短暂回落 `'off'` 再切回 `'on'`，保证原生层再次收到变更并重触发对焦。
 */
export function computeNextAutofocusTrigger(currentAutofocus: CameraAutofocusProp): {
  immediate: CameraAutofocusProp;
  needsRetriggerDelay: boolean;
} {
  if (currentAutofocus === 'on') {
    return {
      immediate: 'off',
      needsRetriggerDelay: true,
    };
  }
  return {
    immediate: 'on',
    needsRetriggerDelay: false,
  };
}

/**
 * 解析录像时的麦克风权限与静音策略，避免权限缺失导致原生 `recordAsync` 抛错崩溃。
 */
export function resolveMicrophoneRecordingPolicy(
  micPermission: PermissionSnapshot,
  userMuted: boolean,
): MicrophoneRecordingPolicy {
  if (userMuted) {
    return {
      mute: true,
      shouldRequestPermission: false,
      needsSettingsRedirect: false,
      audioState: 'muted_by_user',
      statusNote: '已手动静音录像',
    };
  }

  if (micPermission?.granted) {
    return {
      mute: false,
      shouldRequestPermission: false,
      needsSettingsRedirect: false,
      audioState: 'enabled',
      statusNote: null,
    };
  }

  if (micPermission && micPermission.canAskAgain === false) {
    return {
      mute: true,
      shouldRequestPermission: false,
      needsSettingsRedirect: true,
      audioState: 'muted_no_permission',
      statusNote: '未开启麦克风权限，当前将以静音录像',
    };
  }

  return {
    mute: true,
    shouldRequestPermission: true,
    needsSettingsRedirect: false,
    audioState: 'muted_no_permission',
    statusNote: '授权麦克风后可同步录声，否则将静音录像',
  };
}

/**
 * 防止录像或拍照过程中切换镜头/拍摄模式造成中断或状态错乱。
 */
export function canSwitchCameraOrCaptureMode(state: {
  isRecording: boolean;
  isCapturingPhoto: boolean;
}): boolean {
  return !state.isRecording && !state.isCapturingPhoto;
}

/**
 * 统一的双指捏合缩放数学，输出钳制在 [0, 1]。
 */
export function computeNextPinchZoom(
  startZoom: number,
  gestureScale: number,
  sensitivity = PINCH_ZOOM_SENSITIVITY,
): number {
  const safeStart = Number.isFinite(startZoom) ? clamp(startZoom, 0, 1) : 0;
  const safeScale = Number.isFinite(gestureScale) ? Math.max(gestureScale, 0.01) : 1;
  const delta = Math.log(safeScale) * sensitivity;
  return clamp(safeStart + delta, 0, 1);
}

/**
 * 判断当前变焦值是否已偏离默认 1.0×。
 */
export function isZoomModified(zoom: number): boolean {
  if (!Number.isFinite(zoom)) {
    return false;
  }
  return Math.round(clamp(zoom, 0, 1) * 100) >= 1;
}

/**
 * 格式化右上角变焦胶囊文案：未缩放显示 `1.0×`，缩放后显示百分比与复位提示。
 */
export function formatZoomBadgeLabel(zoom: number): string {
  if (!Number.isFinite(zoom)) {
    return '1.0×';
  }
  const percent = Math.round(clamp(zoom, 0, 1) * 100);
  if (percent < 1) {
    return '1.0×';
  }
  return `+${percent}% · 点此复位`;
}

/**
 * 对焦状态中文展示文案。
 */
export function formatFocusStatusLabel(status: FocusStatus): string {
  switch (status) {
    case 'focusing':
      return '正在对焦…';
    case 'locked':
      return '已对焦';
    default:
      return '自动对焦';
  }
}

/**
 * 拍照/录像保存成功后的反馈文案。
 */
export function formatCaptureSuccessLabel(
  kind: CaptureKind,
  durationSec?: number,
  muted?: boolean,
): string {
  if (kind === 'photo') {
    return '照片已保存到系统相册';
  }
  const durationText = formatRecordingDuration(durationSec ?? 0);
  return muted
    ? `静音视频已保存到相册 (${durationText})`
    : `视频已保存到相册 (${durationText})`;
}

/**
 * 将拍照、录像或相册保存过程中的异常转为可执行的中文提示。
 */
export function classifyCaptureError(error: unknown, fallback: string): string {
  const rawMessage =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : '';
  const lower = rawMessage.toLowerCase();

  if (lower.includes('simulator') || lower.includes('not supported')) {
    return '当前模拟器不支持摄像头录像，请在真机上使用。';
  }
  if (lower.includes('permission') || lower.includes('record_audio') || lower.includes('denied')) {
    return '缺少必要权限，请在系统设置中检查相机、麦克风或相册权限。';
  }
  if (lower.includes('unmount')) {
    return '页面已关闭，操作已取消。';
  }
  if (rawMessage.trim().length > 0) {
    return `${fallback}（${rawMessage.trim()}）`;
  }
  return fallback;
}
