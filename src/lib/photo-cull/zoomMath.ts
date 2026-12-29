/**
 * 相册滑卡整理（/tools/photo-cull）纯函数缩放与边界平移计算。
 * 所有函数均标注 `'worklet';`，以同时兼容 Reanimated UI 线程手势回调与 `node --test`。
 */

export const MIN_ZOOM = 1;
export const MAX_ZOOM = 5;
export const DEFAULT_DOUBLE_TAP_ZOOM = 2.5;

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
): { fitW: number; fitH: number } {
  'worklet';
  const safeVW = viewportW > 0 ? viewportW : 1;
  const safeVH = viewportH > 0 ? viewportH : 1;
  if (imageW <= 0 || imageH <= 0) {
    return { fitW: safeVW, fitH: safeVH };
  }
  const viewportRatio = safeVW / safeVH;
  const imageRatio = imageW / imageH;
  if (imageRatio > viewportRatio) {
    return { fitW: safeVW, fitH: safeVW / imageRatio };
  }
  return { fitW: safeVH * imageRatio, fitH: safeVH };
}

export function computeMaxPanBounds(
  scale: number,
  viewportW: number,
  viewportH: number,
  imageW: number,
  imageH: number,
): { maxPanX: number; maxPanY: number } {
  'worklet';
  if (scale <= 1.001) {
    return { maxPanX: 0, maxPanY: 0 };
  }
  const { fitW, fitH } = computeFittedImageSize(viewportW, viewportH, imageW, imageH);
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
): { panX: number; panY: number } {
  'worklet';
  const { maxPanX, maxPanY } = computeMaxPanBounds(scale, viewportW, viewportH, imageW, imageH);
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
}): { scale: number; panX: number; panY: number } {
  'worklet';
  const safeStartScale = Math.max(0.5, params.startScale);
  const minScale = params.minRubberScale ?? 0.85;
  const maxScale = params.maxRubberScale ?? 6.0;
  const nextScale = clampValue(safeStartScale * Math.max(0.1, params.gestureScale), minScale, maxScale);

  if (nextScale <= 1) {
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
}): { scale: number; panX: number; panY: number } {
  'worklet';
  const nextScale = clampValue(params.targetZoomScale, MIN_ZOOM, MAX_ZOOM);
  if (nextScale <= 1.001) {
    return { scale: MIN_ZOOM, panX: 0, panY: 0 };
  }
  const { fitW, fitH } = computeFittedImageSize(
    params.viewportW,
    params.viewportH,
    params.imageW,
    params.imageH,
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
  );
  return {
    scale: nextScale,
    panX: clamped.panX,
    panY: clamped.panY,
  };
}
