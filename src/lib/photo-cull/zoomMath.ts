/**
 * 相册滑卡整理（/tools/photo-cull）纯函数缩放与边界平移计算。
 * 所有函数均标注 `'worklet';`，以同时兼容 Reanimated UI 线程手势回调与 `node --test`。
 */

export const MIN_ZOOM = 1;
export const MAX_ZOOM = 5;
export const DEFAULT_DOUBLE_TAP_ZOOM = 2.5;
export const EDGE_TAP_ZONE_RATIO = 0.26;
export const FACE_INSPECT_EDGE_SPLIT_Y_RATIO = 0.5;
export const DOUBLE_TAP_MAX_DELAY_MS = 220;
export const SINGLE_EDGE_TAP_MAX_DURATION_MS = 380;
export const SINGLE_EDGE_TAP_MAX_DISTANCE_PT = 20;
export const CARD_PAN_MIN_DISTANCE_PT = 14;

export type EdgeTapResolution =
  | { action: 'ignore' }
  | { action: 'step'; delta: -1 | 1; side: 'left' | 'right' }
  | { action: 'step_face'; delta: -1 | 1; side: 'left' | 'right' }
  | { action: 'single_face_hint'; delta: -1 | 1; side: 'left' | 'right' }
  | { action: 'boundary'; side: 'left' | 'right' };

/**
 * 判断触点 X 是否位于屏幕左右贴边 26% 翻页/切脸热区。
 */
export function isTapInEdgeZone(tapX: number, viewportW: number): boolean {
  'worklet';
  if (viewportW <= 0 || tapX < 0 || tapX > viewportW) {
    return false;
  }
  const leftBoundary = viewportW * EDGE_TAP_ZONE_RATIO;
  const rightBoundary = viewportW * (1 - EDGE_TAP_ZONE_RATIO);
  return tapX < leftBoundary || tapX > rightBoundary;
}

/**
 * 判断触点 X 是否位于屏幕中间 [26%, 74%] 安全区（用于双击放大/退出或单击纯净看图切换）。
 */
export function isTapInCenterSafeZone(tapX: number, viewportW: number): boolean {
  'worklet';
  if (!Number.isFinite(tapX) || !Number.isFinite(viewportW) || viewportW <= 0) {
    return false;
  }
  const leftBoundary = viewportW * EDGE_TAP_ZONE_RATIO;
  const rightBoundary = viewportW * (1 - EDGE_TAP_ZONE_RATIO);
  return tapX >= leftBoundary && tapX <= rightBoundary;
}

/**
 * 判断触点是否落在动态悬浮 HUD 排除框内（命中则边缘翻页与双击拦截均让位给 HUD 控件）。
 */
export function isTapInExclusionZone(params: {
  tapX: number;
  tapY?: number;
  viewportW: number;
  viewportH?: number;
  topExclusionH?: number;
  bottomExclusionH?: number;
  leftExclusionW?: number;
  rightExclusionW?: number;
}): boolean {
  'worklet';
  const topExclusionH = params.topExclusionH ?? 0;
  const bottomExclusionH = params.bottomExclusionH ?? 0;
  const leftExclusionW = params.leftExclusionW ?? 0;
  const rightExclusionW = params.rightExclusionW ?? 0;

  if (
    Number.isFinite(params.viewportW) &&
    params.viewportW > 0 &&
    Number.isFinite(params.tapX)
  ) {
    if (leftExclusionW > 0 && params.tapX < leftExclusionW) {
      return true;
    }
    if (rightExclusionW > 0 && params.tapX > params.viewportW - rightExclusionW) {
      return true;
    }
  }

  if (
    typeof params.tapY === 'number' &&
    typeof params.viewportH === 'number' &&
    Number.isFinite(params.tapY) &&
    Number.isFinite(params.viewportH) &&
    params.viewportH > 0
  ) {
    if (topExclusionH > 0 && params.tapY < topExclusionH) {
      return true;
    }
    if (bottomExclusionH > 0 && params.tapY > params.viewportH - bottomExclusionH) {
      return true;
    }
  }

  return false;
}

/**
 * 判断验脸放大态贴边触点位于上半区（切脸）还是下半区（连拍切图）。
 * 缺省或无效坐标时默认返回 `'upper'` 以保持向后兼容。
 */
export function resolveFaceInspectEdgeBand(
  tapY?: number,
  viewportH?: number,
): 'upper' | 'lower' {
  'worklet';
  if (
    typeof tapY !== 'number' ||
    typeof viewportH !== 'number' ||
    !Number.isFinite(tapY) ||
    !Number.isFinite(viewportH) ||
    viewportH <= 0
  ) {
    return 'upper';
  }
  return tapY >= viewportH * FACE_INSPECT_EDGE_SPLIT_Y_RATIO ? 'lower' : 'upper';
}

export interface ComparableAssetMeta {
  id: string;
  mediaType: 'photo' | 'video';
  width: number;
  height: number;
  fileSize: number;
  createdAt: number;
  burstGroupId?: string;
}

export interface ManualZoomAnchor {
  scale: number;
  focusX: number;
  focusY: number;
  sourceAsset?: ComparableAssetMeta;
}

export type ZoomCarryOverReason =
  | 'explicit_lock'
  | 'same_burst'
  | 'similar_size_and_frame'
  | 'not_zoomed'
  | 'video_asset'
  | 'orientation_mismatch'
  | 'aspect_mismatch'
  | 'filesize_diverged';

/**
 * 空间分治双击仲裁：
 * - 只要 `isTop`、视口有效、非捏合且 `panMode === 0`，在任意缩放态（1x、验脸巡检态、手动放大态）下，
 *   触点落在左右 26% 贴边热区时 doubleTap 都在 onTouchesDown 立即主动 fail()，
 *   让 singleEdgeTap 抬手 0ms 无延迟触发，支持高频连点且绝不误放大/误退出；
 * - 中间 26%–74% 安全区返回 false，保留双击放大/退出还原 1x。
 */
export function shouldFailDoubleTapOnTouchDown(params: {
  isTop: boolean;
  tapX: number;
  tapY?: number;
  viewportW: number;
  viewportH?: number;
  currentScale: number;
  isPinching: boolean;
  panMode: number;
  faceInspectActive?: boolean;
  faceCount?: number;
  topExclusionH?: number;
  bottomExclusionH?: number;
  leftExclusionW?: number;
  rightExclusionW?: number;
}): boolean {
  'worklet';
  if (
    !params.isTop ||
    params.viewportW <= 0 ||
    params.isPinching ||
    params.panMode !== 0
  ) {
    return false;
  }
  if (isTapInExclusionZone(params)) {
    return false;
  }
  return isTapInEdgeZone(params.tapX, params.viewportW);
}

/**
 * 评估主卡左右边缘单击快速翻看/切脸热区与手势冲突仲裁：
 * - 左边缘 [0, 26%) -> 上一张 / 上一张脸 (-1)；
 * - 右边缘 (74%, 100%] -> 下一张 / 下一张脸 (+1)；
 * - 中间安全区 [26%, 74%] -> 忽略；
 * - 验脸放大态（faceInspectActive）且多人脸（faceCount >= 2）：
 *   上半区（< 50%）返回 step_face，下半区（>= 50%）返回 step / boundary；
 * - 验脸放大态（faceInspectActive）且仅单人脸（faceCount === 1）且开启 `confirmSingleFaceUpper`：
 *   上半区（< 50%）返回 single_face_hint（交由交互层提示仅 1 张脸，双击/再点才切图），下半区仍直切照片；
 * - 其余全部场景（1x、未启用单脸确认、无脸、以及手动放大态 currentScale > 1.02）：
 *   全高左右 26% 贴边均直接切上/下一张照片（step / boundary）；
 * - 多指捏合、拖拽中或底层卡自动禁用；
 * - 触点落在动态 HUD 排除框内时返回 ignore。
 */
export function evaluateEdgeTapNavigation(params: {
  isTop: boolean;
  tapX: number;
  tapY?: number;
  viewportW: number;
  viewportH?: number;
  currentScale: number;
  isPinching: boolean;
  panMode: number;
  hadActiveDragOrPinch?: boolean;
  canStepPrev: boolean;
  canStepNext: boolean;
  faceInspectActive?: boolean;
  faceCount?: number;
  confirmSingleFaceUpper?: boolean;
  topExclusionH?: number;
  bottomExclusionH?: number;
  leftExclusionW?: number;
  rightExclusionW?: number;
}): EdgeTapResolution {
  'worklet';
  if (
    !params.isTop ||
    params.viewportW <= 0 ||
    params.isPinching ||
    params.panMode !== 0 ||
    params.hadActiveDragOrPinch
  ) {
    return { action: 'ignore' };
  }
  if (params.tapX < 0 || params.tapX > params.viewportW) {
    return { action: 'ignore' };
  }
  if (isTapInExclusionZone(params)) {
    return { action: 'ignore' };
  }
  const leftBoundary = params.viewportW * EDGE_TAP_ZONE_RATIO;
  const rightBoundary = params.viewportW * (1 - EDGE_TAP_ZONE_RATIO);

  let side: 'left' | 'right' | null = null;
  let delta: -1 | 1 = 1;
  if (params.tapX < leftBoundary) {
    side = 'left';
    delta = -1;
  } else if (params.tapX > rightBoundary) {
    side = 'right';
    delta = 1;
  }
  if (!side) {
    return { action: 'ignore' };
  }

  if (Boolean(params.faceInspectActive)) {
    const faceCount = params.faceCount ?? 0;
    const band = resolveFaceInspectEdgeBand(params.tapY, params.viewportH);
    if (faceCount >= 2 && band === 'upper') {
      return { action: 'step_face', delta, side };
    }
    if (faceCount === 1 && params.confirmSingleFaceUpper && band === 'upper') {
      return { action: 'single_face_hint', delta, side };
    }
  }

  if (delta === -1) {
    return params.canStepPrev
      ? { action: 'step', delta: -1, side: 'left' }
      : { action: 'boundary', side: 'left' };
  }
  return params.canStepNext
    ? { action: 'step', delta: 1, side: 'right' }
    : { action: 'boundary', side: 'right' };
}

export function clampValue(value: number, min: number, max: number): number {
  'worklet';
  if (min > max) return min;
  return Math.min(max, Math.max(min, value));
}

export function computeFittedImageSize(
  viewportW: number,
  viewportH: number,
  imageW: number,
  imageH: number,
  fitMode: 'contain' | 'cover' = 'contain',
): { fitW: number; fitH: number } {
  'worklet';
  const safeVW = viewportW > 0 ? viewportW : 1;
  const safeVH = viewportH > 0 ? viewportH : 1;
  if (imageW <= 0 || imageH <= 0) {
    return { fitW: safeVW, fitH: safeVH };
  }
  const sx = safeVW / imageW;
  const sy = safeVH / imageH;
  const factor = fitMode === 'cover' ? Math.max(sx, sy) : Math.min(sx, sy);
  return { fitW: imageW * factor, fitH: imageH * factor };
}

export function computeMaxPanBounds(
  scale: number,
  viewportW: number,
  viewportH: number,
  imageW: number,
  imageH: number,
  fitMode: 'contain' | 'cover' = 'contain',
): { maxPanX: number; maxPanY: number } {
  'worklet';
  if (fitMode === 'cover') {
    if (scale < 1) {
      return { maxPanX: 0, maxPanY: 0 };
    }
  } else if (scale <= 1.001) {
    return { maxPanX: 0, maxPanY: 0 };
  }
  const { fitW, fitH } = computeFittedImageSize(viewportW, viewportH, imageW, imageH, fitMode);
  return {
    maxPanX: Math.max(0, (fitW * scale - viewportW) / 2),
    maxPanY: Math.max(0, (fitH * scale - viewportH) / 2),
  };
}

export function clampZoomPan(
  panX: number,
  panY: number,
  scale: number,
  viewportW: number,
  viewportH: number,
  imageW: number,
  imageH: number,
  fitMode: 'contain' | 'cover' = 'contain',
): { panX: number; panY: number } {
  'worklet';
  const { maxPanX, maxPanY } = computeMaxPanBounds(
    scale,
    viewportW,
    viewportH,
    imageW,
    imageH,
    fitMode,
  );
  return {
    panX: clampValue(panX, -maxPanX, maxPanX),
    panY: clampValue(panY, -maxPanY, maxPanY),
  };
}

export function computePinchTransform(params: {
  startScale: number;
  startPanX: number;
  startPanY: number;
  startFocalX: number;
  startFocalY: number;
  currentFocalX: number;
  currentFocalY: number;
  gestureScale: number;
  viewportW: number;
  viewportH: number;
  imageW: number;
  imageH: number;
  minRubberScale?: number;
  maxRubberScale?: number;
  fitMode?: 'contain' | 'cover';
}): { scale: number; panX: number; panY: number } {
  'worklet';
  const safeStartScale = Math.max(0.5, params.startScale);
  const minScale = params.minRubberScale ?? 0.85;
  const maxScale = params.maxRubberScale ?? 6.0;
  const fitMode = params.fitMode ?? 'contain';
  const nextScale = clampValue(safeStartScale * Math.max(0.1, params.gestureScale), minScale, maxScale);

  if (nextScale <= 1) {
    if (fitMode === 'cover' && nextScale === 1) {
      const clamped = clampZoomPan(
        params.startPanX,
        params.startPanY,
        nextScale,
        params.viewportW,
        params.viewportH,
        params.imageW,
        params.imageH,
        fitMode,
      );
      return { scale: nextScale, panX: clamped.panX, panY: clamped.panY };
    }
    return { scale: nextScale, panX: 0, panY: 0 };
  }

  const cx0 = params.startFocalX - params.viewportW / 2;
  const cy0 = params.startFocalY - params.viewportH / 2;
  const cx = params.currentFocalX - params.viewportW / 2;
  const cy = params.currentFocalY - params.viewportH / 2;
  const ratio = nextScale / safeStartScale;

  const rawPanX = cx - ratio * (cx0 - params.startPanX);
  const rawPanY = cy - ratio * (cy0 - params.startPanY);
  const clamped = clampZoomPan(
    rawPanX,
    rawPanY,
    nextScale,
    params.viewportW,
    params.viewportH,
    params.imageW,
    params.imageH,
    fitMode,
  );
  return {
    scale: nextScale,
    panX: clamped.panX,
    panY: clamped.panY,
  };
}

export function computeDoubleTapTransform(params: {
  currentScale: number;
  targetZoomScale: number;
  tapX: number;
  tapY: number;
  viewportW: number;
  viewportH: number;
  imageW: number;
  imageH: number;
  fitMode?: 'contain' | 'cover';
}): { scale: number; panX: number; panY: number } {
  'worklet';
  if (params.currentScale > 1.05) {
    return { scale: MIN_ZOOM, panX: 0, panY: 0 };
  }
  const nextScale = clampValue(params.targetZoomScale, 1.8, MAX_ZOOM);
  const tapRelX = params.tapX - params.viewportW / 2;
  const tapRelY = params.tapY - params.viewportH / 2;
  const rawPanX = -(nextScale - 1) * tapRelX;
  const rawPanY = -(nextScale - 1) * tapRelY;
  const clamped = clampZoomPan(
    rawPanX,
    rawPanY,
    nextScale,
    params.viewportW,
    params.viewportH,
    params.imageW,
    params.imageH,
    params.fitMode ?? 'contain',
  );
  return {
    scale: nextScale,
    panX: clamped.panX,
    panY: clamped.panY,
  };
}

export function computeFocusPointTransform(params: {
  targetZoomScale: number;
  focusX?: number;
  focusY?: number;
  viewportW: number;
  viewportH: number;
  imageW: number;
  imageH: number;
  fitMode?: 'contain' | 'cover';
}): { scale: number; panX: number; panY: number } {
  'worklet';
  const fitMode = params.fitMode ?? 'contain';
  const nextScale = clampValue(params.targetZoomScale, MIN_ZOOM, MAX_ZOOM);
  if (fitMode !== 'cover' && nextScale <= 1.001) {
    return { scale: MIN_ZOOM, panX: 0, panY: 0 };
  }
  const { fitW, fitH } = computeFittedImageSize(
    params.viewportW,
    params.viewportH,
    params.imageW,
    params.imageH,
    fitMode,
  );
  const fx = params.focusX ?? 0.5;
  const fy = params.focusY ?? 0.5;
  const rawPanX = -nextScale * (fx - 0.5) * fitW;
  const rawPanY = -nextScale * (fy - 0.5) * fitH;
  const clamped = clampZoomPan(
    rawPanX,
    rawPanY,
    nextScale,
    params.viewportW,
    params.viewportH,
    params.imageW,
    params.imageH,
    fitMode,
  );
  return {
    scale: nextScale,
    panX: clamped.panX,
    panY: clamped.panY,
  };
}

/**
 * 从当前缩放与平移状态反解归一化焦点锚点（focusX/focusY ∈ [0, 1]）。
 */
export function extractNormalizedZoomAnchor(params: {
  scale: number;
  panX: number;
  panY: number;
  viewportW: number;
  viewportH: number;
  imageW: number;
  imageH: number;
  fitMode?: 'contain' | 'cover';
}): { scale: number; focusX: number; focusY: number } {
  'worklet';
  const fitMode = params.fitMode ?? 'contain';
  if (fitMode !== 'cover' && params.scale <= 1.02) {
    return { scale: MIN_ZOOM, focusX: 0.5, focusY: 0.5 };
  }
  const { fitW, fitH } = computeFittedImageSize(
    params.viewportW,
    params.viewportH,
    params.imageW,
    params.imageH,
    fitMode,
  );
  const focusX = clampValue(0.5 - params.panX / Math.max(1, params.scale * fitW), 0, 1);
  const focusY = clampValue(0.5 - params.panY / Math.max(1, params.scale * fitH), 0, 1);
  const scale = clampValue(params.scale, MIN_ZOOM, MAX_ZOOM);
  return { scale, focusX, focusY };
}

/**
 * 将归一化焦点锚点映射回目标视口与图片分辨率下的安全缩放平移变换。
 */
export function resolveManualAnchorTransform(params: {
  anchor: Pick<ManualZoomAnchor, 'scale' | 'focusX' | 'focusY'>;
  viewportW: number;
  viewportH: number;
  imageW: number;
  imageH: number;
  overrideScale?: number;
  fitMode?: 'contain' | 'cover';
}): { scale: number; panX: number; panY: number } {
  'worklet';
  return computeFocusPointTransform({
    targetZoomScale: params.overrideScale ?? params.anchor.scale,
    focusX: params.anchor.focusX,
    focusY: params.anchor.focusY,
    viewportW: params.viewportW,
    viewportH: params.viewportH,
    imageW: params.imageW,
    imageH: params.imageH,
    fitMode: params.fitMode,
  });
}

/**
 * 评估切到下一张照片时是否应自动继承手动放大锚点。
 */
export function evaluateManualZoomCarryOver(params: {
  anchor: ManualZoomAnchor | null | undefined;
  nextAsset: ComparableAssetMeta | null | undefined;
  zoomLocked?: boolean;
}): { shouldCarryOver: boolean; reason: ZoomCarryOverReason } {
  'worklet';
  if (!params.anchor || params.anchor.scale <= 1.05 || !params.nextAsset) {
    return { shouldCarryOver: false, reason: 'not_zoomed' };
  }
  if (params.zoomLocked) {
    return { shouldCarryOver: true, reason: 'explicit_lock' };
  }
  if (
    params.nextAsset.mediaType !== 'photo' ||
    (params.anchor.sourceAsset && params.anchor.sourceAsset.mediaType !== 'photo')
  ) {
    return { shouldCarryOver: false, reason: 'video_asset' };
  }
  if (!params.anchor.sourceAsset) {
    return { shouldCarryOver: true, reason: 'similar_size_and_frame' };
  }

  const src = params.anchor.sourceAsset;
  if (src.burstGroupId && src.burstGroupId === params.nextAsset.burstGroupId) {
    return { shouldCarryOver: true, reason: 'same_burst' };
  }

  if (
    src.width > 0 &&
    src.height > 0 &&
    params.nextAsset.width > 0 &&
    params.nextAsset.height > 0
  ) {
    const r1 = src.width / src.height;
    const r2 = params.nextAsset.width / params.nextAsset.height;
    if ((r1 < 0.92 && r2 > 1.08) || (r1 > 1.08 && r2 < 0.92)) {
      return { shouldCarryOver: false, reason: 'orientation_mismatch' };
    }
    if (Math.abs(Math.log(r1 / r2)) > 0.2) {
      return { shouldCarryOver: false, reason: 'aspect_mismatch' };
    }
  }

  if (src.fileSize > 0 && params.nextAsset.fileSize > 0) {
    const sizeRatio =
      Math.max(src.fileSize, params.nextAsset.fileSize) /
      Math.min(src.fileSize, params.nextAsset.fileSize);
    const dtMs =
      src.createdAt > 0 && params.nextAsset.createdAt > 0
        ? Math.abs(src.createdAt - params.nextAsset.createdAt)
        : Number.POSITIVE_INFINITY;
    const maxAllowedRatio = dtMs <= 90_000 ? 2.35 : 1.8;
    if (sizeRatio > maxAllowedRatio) {
      return { shouldCarryOver: false, reason: 'filesize_diverged' };
    }
  }

  return { shouldCarryOver: true, reason: 'similar_size_and_frame' };
}
