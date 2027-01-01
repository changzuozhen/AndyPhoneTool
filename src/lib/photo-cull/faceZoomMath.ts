/**
 * 相册端侧智能验脸与自适应眼部聚焦纯函数库（无 RN 运行时依赖，同时标注 `'worklet';` 供 Reanimated UI 线程与 `node --test` 共用）。
 * 所有归一化坐标严格采用左上角原点 `[0, 1]`。
 */
import type { DetectedFace, NormalizedRect } from './types';

export const FACE_MIN_AREA_RATIO = 0.0005;
export const FACE_MIN_SHORT_SIDE_PX = 28;
export const BLINK_MIN_FACE_SHORT_SIDE_PX = 42;
export const BLINK_MAX_ABS_YAW_DEG = 45;
export const BLINK_PROFILE_NEAR_EYE_YAW_DEG = 25;
export const IOS_EAR_BLINK_THRESHOLD = 0.145;
export const ANDROID_OPEN_PROB_BLINK_THRESHOLD = 0.32;
export const FACE_SORT_X_TIE_EPSILON = 0.04;

export const FACE_ZOOM_MIN_SCALE = 2.0;
export const FACE_ZOOM_MAX_SCALE = 4.8;
export const FACE_TARGET_VIEWPORT_OCCUPANCY = 0.42;
export const FACE_GOLDEN_VIEWPORT_Y = 0.46;
export const FACE_DOUBLE_TAP_MAGNET_EXPANSION = 1.6;

function clamp01(value: number): number {
  'worklet';
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function clampLocal(value: number, min: number, max: number): number {
  'worklet';
  if (min > max) return min;
  return Math.min(max, Math.max(min, value));
}

/**
 * 与 `zoomMath.ts#computeFittedImageSize` 保持完全一致。
 * 因本仓未启用 `allowImportingTsExtensions`（`TS5097`）且 `node --test` 原生 ESM 不支持无扩展名相对运行时导入，
 * 本文件维持零相对运行时导入以同时兼容 `tsc --noEmit`、`node --test`、Metro 与 Reanimated worklet。
 */
function computeFittedSizeLocal(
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

/**
 * 与 `zoomMath.ts#clampZoomPan` 保持完全一致。
 */
function clampPanLocal(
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
  if (fitMode === 'cover') {
    if (scale < 1) {
      return { panX: 0, panY: 0 };
    }
  } else if (scale <= 1.001) {
    return { panX: 0, panY: 0 };
  }
  const { fitW, fitH } = computeFittedSizeLocal(viewportW, viewportH, imageW, imageH, fitMode);
  const maxPanX = Math.max(0, (fitW * scale - viewportW) / 2);
  const maxPanY = Math.max(0, (fitH * scale - viewportH) / 2);
  return {
    panX: clampLocal(panX, -maxPanX, maxPanX),
    panY: clampLocal(panY, -maxPanY, maxPanY),
  };
}

/**
 * 将 Apple Vision 左下角原点归一化矩形翻转为标准左上角原点 `[0, 1]` 矩形。
 */
export function flipVisionBottomLeftRectToTopLeft(rect: NormalizedRect): NormalizedRect {
  const width = clamp01(rect.width);
  const height = clamp01(rect.height);
  const x = clamp01(rect.x);
  const y = clamp01(1 - rect.y - height);
  return { x, y, width, height };
}

/**
 * 将 Apple Vision 左下角原点归一化点翻转为标准左上角原点 `[0, 1]` 坐标。
 */
export function flipVisionBottomLeftPointToTopLeft(pt: {
  x: number;
  y: number;
}): { x: number; y: number } {
  return {
    x: clamp01(pt.x),
    y: clamp01(1 - pt.y),
  };
}

/**
 * 对眼部多边形特征点（像素坐标）按 `-rollRad` 旋转扶正后计算眼部纵横比（EAR = eyeHeight / eyeWidth）。
 * 中段取 `|rx - midRx| <= 0.3 * widthPx` 区间上下眼睑跨度，以适配弯月笑眼闭眼弧线。
 */
export function computeDeRotatedEyeAspectRatio(
  pointsPx: readonly { x: number; y: number }[],
  rollRad = 0,
): { ear: number; widthPx: number; centerPx: { x: number; y: number } } | null {
  if (pointsPx.length < 2) return null;

  let sumX = 0;
  let sumY = 0;
  for (const p of pointsPx) {
    sumX += p.x;
    sumY += p.y;
  }
  const cx = sumX / pointsPx.length;
  const cy = sumY / pointsPx.length;

  const angle = Number.isFinite(rollRad) ? -rollRad : 0;
  const cosA = Math.cos(angle);
  const sinA = Math.sin(angle);

  let minRx = Infinity;
  let maxRx = -Infinity;
  let minRyAll = Infinity;
  let maxRyAll = -Infinity;
  const rotated: { rx: number; ry: number }[] = [];

  for (const p of pointsPx) {
    const dx = p.x - cx;
    const dy = p.y - cy;
    const rx = dx * cosA - dy * sinA;
    const ry = dx * sinA + dy * cosA;
    rotated.push({ rx, ry });
    if (rx < minRx) minRx = rx;
    if (rx > maxRx) maxRx = rx;
    if (ry < minRyAll) minRyAll = ry;
    if (ry > maxRyAll) maxRyAll = ry;
  }

  const widthPx = maxRx - minRx;
  if (!Number.isFinite(widthPx) || widthPx <= 0.5) {
    return null;
  }

  const midRx = (minRx + maxRx) / 2;
  const bandHalf = 0.3 * widthPx;
  let minRyMid = Infinity;
  let maxRyMid = -Infinity;
  let midCount = 0;
  for (const pt of rotated) {
    if (Math.abs(pt.rx - midRx) <= bandHalf) {
      midCount += 1;
      if (pt.ry < minRyMid) minRyMid = pt.ry;
      if (pt.ry > maxRyMid) maxRyMid = pt.ry;
    }
  }

  const heightPx =
    midCount >= 2 ? Math.max(0, maxRyMid - minRyMid) : Math.max(0, maxRyAll - minRyAll);
  return {
    ear: heightPx / widthPx,
    widthPx,
    centerPx: { x: cx, y: cy },
  };
}

/**
 * 疑似闭眼判定与防误报护栏：
 * - 仅当检测图中人脸短边 >= 42px 且 |yaw| <= 45° 时参与判定；
 * - 25° < |yaw| <= 45° 时仅评估朝向镜头的近端眼；
 * - |yaw| <= 25° 时任一有效眼低于 threshold 即标记 `blinkSuspected = true`。
 */
export function evaluateFaceBlinkSuspected(params: {
  faceShortSidePx: number;
  yawDeg?: number;
  leftEyeOpenScore?: number;
  rightEyeOpenScore?: number;
  nearEye?: 'left' | 'right';
  threshold: number;
}): boolean {
  const { faceShortSidePx, yawDeg, leftEyeOpenScore, rightEyeOpenScore, nearEye, threshold } =
    params;
  if (!Number.isFinite(faceShortSidePx) || faceShortSidePx < BLINK_MIN_FACE_SHORT_SIDE_PX) {
    return false;
  }
  const absYaw = typeof yawDeg === 'number' && Number.isFinite(yawDeg) ? Math.abs(yawDeg) : 0;
  if (absYaw > BLINK_MAX_ABS_YAW_DEG) {
    return false;
  }

  const validLeft =
    typeof leftEyeOpenScore === 'number' && Number.isFinite(leftEyeOpenScore)
      ? leftEyeOpenScore
      : null;
  const validRight =
    typeof rightEyeOpenScore === 'number' && Number.isFinite(rightEyeOpenScore)
      ? rightEyeOpenScore
      : null;

  if (absYaw > BLINK_PROFILE_NEAR_EYE_YAW_DEG) {
    const resolvedNearEye: 'left' | 'right' =
      nearEye ?? ((yawDeg ?? 0) > 0 ? 'left' : 'right');
    const score = resolvedNearEye === 'left' ? validLeft : validRight;
    if (score === null) {
      const fallback = validLeft ?? validRight;
      return fallback !== null && fallback < threshold;
    }
    return score < threshold;
  }

  if (validLeft !== null && validLeft < threshold) return true;
  if (validRight !== null && validRight < threshold) return true;
  return false;
}

/**
 * 过滤远景路人噪点并按画面严格从左到右（centerX 升序，|Δx| < 0.04 按 centerY 升序）排序赋 1..N 序号。
 */
export function normalizeAndSortDetectedFaces(
  rawFaces: readonly Omit<DetectedFace, 'index'>[],
  imageWidth: number,
  imageHeight: number,
): DetectedFace[] {
  const safeW = imageWidth > 0 ? imageWidth : 1;
  const safeH = imageHeight > 0 ? imageHeight : 1;

  const filtered = rawFaces
    .map((face) => {
      const boxWidth = clamp01(face.box.width);
      const boxHeight = clamp01(face.box.height);
      const boxX = clamp01(face.box.x);
      const boxY = clamp01(face.box.y);
      const centerX = clamp01(face.center?.x ?? boxX + boxWidth / 2);
      const centerY = clamp01(face.center?.y ?? boxY + boxHeight / 2);
      const eyeCenter = face.eyeCenter
        ? { x: clamp01(face.eyeCenter.x), y: clamp01(face.eyeCenter.y) }
        : undefined;
      return {
        ...face,
        box: { x: boxX, y: boxY, width: boxWidth, height: boxHeight },
        center: { x: centerX, y: centerY },
        eyeCenter,
      };
    })
    .filter((face) => {
      const areaRatio = face.box.width * face.box.height;
      if (areaRatio < FACE_MIN_AREA_RATIO) return false;
      const pxW = face.box.width * safeW;
      const pxH = face.box.height * safeH;
      const shortSidePx = Math.min(pxW, pxH);
      return shortSidePx >= FACE_MIN_SHORT_SIDE_PX;
    });

  filtered.sort((a, b) => {
    const dx = a.center.x - b.center.x;
    if (Math.abs(dx) >= FACE_SORT_X_TIE_EPSILON) {
      return dx;
    }
    return a.center.y - b.center.y;
  });

  return filtered.map((face, idx) => ({
    ...face,
    index: idx + 1,
  }));
}

/**
 * 计算单人脸验脸聚焦变换：
 * - 焦点优先使用双眼中心 `eyeCenter`，缺失时回退 `[centerX, box.y + 0.38 * box.height]`；
 * - 自适应倍率使人脸占视口短边约 42%（[2.0x, 4.8x]）；
 * - 水平居中、垂直对齐视口 46% 黄金视觉位，并经贴边钳制避免露黑底。
 */
export function computeFaceFocusTransform(params: {
  face: Pick<DetectedFace, 'box' | 'center' | 'eyeCenter'>;
  viewportW: number;
  viewportH: number;
  imageW: number;
  imageH: number;
  overrideScale?: number;
  fitMode?: 'contain' | 'cover';
}): { scale: number; panX: number; panY: number } {
  'worklet';
  const fitMode = params.fitMode ?? 'contain';
  const vw = params.viewportW > 0 ? params.viewportW : 1;
  const vh = params.viewportH > 0 ? params.viewportH : 1;
  const { fitW, fitH } = computeFittedSizeLocal(vw, vh, params.imageW, params.imageH, fitMode);

  let nextScale: number;
  if (typeof params.overrideScale === 'number' && Number.isFinite(params.overrideScale)) {
    nextScale = clampLocal(params.overrideScale, FACE_ZOOM_MIN_SCALE, FACE_ZOOM_MAX_SCALE);
  } else {
    const faceFitPx = Math.max(
      12,
      Math.max(params.face.box.width * fitW, params.face.box.height * fitH),
    );
    const viewportShort = Math.min(vw, vh);
    const targetFacePx = viewportShort * FACE_TARGET_VIEWPORT_OCCUPANCY;
    const rawScale = targetFacePx / faceFitPx;
    nextScale = clampLocal(rawScale, FACE_ZOOM_MIN_SCALE, FACE_ZOOM_MAX_SCALE);
  }

  const anchorX = params.face.eyeCenter
    ? params.face.eyeCenter.x
    : params.face.center.x;
  const anchorY = params.face.eyeCenter
    ? params.face.eyeCenter.y
    : params.face.box.y + 0.38 * params.face.box.height;

  const rawPanX = -nextScale * (anchorX - 0.5) * fitW;
  const targetOffsetY = (FACE_GOLDEN_VIEWPORT_Y - 0.5) * vh;
  const rawPanY = targetOffsetY - nextScale * (anchorY - 0.5) * fitH;

  const clamped = clampPanLocal(
    rawPanX,
    rawPanY,
    nextScale,
    vw,
    vh,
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
 * `1x` 态中间区域双击磁吸检测：若触点落在某张人脸 `1.6x` 外扩感应框内则返回最近人脸，否则返回 null。
 */
export function findMagneticFaceAtTap(params: {
  faces: readonly DetectedFace[];
  tapX: number;
  tapY: number;
  viewportW: number;
  viewportH: number;
  imageW: number;
  imageH: number;
  expansion?: number;
  fitMode?: 'contain' | 'cover';
}): DetectedFace | null {
  'worklet';
  if (!params.faces || params.faces.length === 0 || params.viewportW <= 0 || params.viewportH <= 0) {
    return null;
  }
  const fitMode = params.fitMode ?? 'contain';
  const { fitW, fitH } = computeFittedSizeLocal(
    params.viewportW,
    params.viewportH,
    params.imageW,
    params.imageH,
    fitMode,
  );
  if (fitW <= 0 || fitH <= 0) return null;

  const offsetX = (params.viewportW - fitW) / 2;
  const offsetY = (params.viewportH - fitH) / 2;
  const normX = (params.tapX - offsetX) / fitW;
  const normY = (params.tapY - offsetY) / fitH;
  if (normX < 0 || normX > 1 || normY < 0 || normY > 1) {
    return null;
  }

  const expansion = params.expansion ?? FACE_DOUBLE_TAP_MAGNET_EXPANSION;
  let bestFace: DetectedFace | null = null;
  let bestDistSq = Infinity;

  for (let i = 0; i < params.faces.length; i += 1) {
    const face = params.faces[i];
    const halfW = (face.box.width * expansion) / 2;
    const halfH = (face.box.height * expansion) / 2;
    const cx = face.center.x;
    const cy = face.center.y;
    if (
      normX >= cx - halfW &&
      normX <= cx + halfW &&
      normY >= cy - halfH &&
      normY <= cy + halfH
    ) {
      const anchorX = face.eyeCenter ? face.eyeCenter.x : cx;
      const anchorY = face.eyeCenter ? face.eyeCenter.y : cy;
      const dx = normX - anchorX;
      const dy = normY - anchorY;
      const distSq = dx * dx + dy * dy;
      if (distSq < bestDistSq) {
        bestDistSq = distSq;
        bestFace = face;
      }
    }
  }
  return bestFace;
}

/**
 * 顶栏 `🙂 追脸锁` 跨帧人物匹配：在下一张照片候选人脸中寻找空间位置与尺幅最接近的目标脸。
 */
export function matchFaceAcrossFrames(
  targetAnchor: { x: number; y: number; boxWidth?: number } | null | undefined,
  candidateFaces: readonly DetectedFace[],
): DetectedFace | null {
  if (candidateFaces.length === 0) return null;
  if (!targetAnchor) return candidateFaces[0];

  let best: DetectedFace = candidateFaces[0];
  let bestScore = Infinity;
  for (const face of candidateFaces) {
    const anchor = face.eyeCenter ?? face.center;
    const dx = anchor.x - targetAnchor.x;
    const dy = anchor.y - targetAnchor.y;
    const spatialDist = Math.hypot(dx, dy);
    const sizePenalty =
      typeof targetAnchor.boxWidth === 'number' && targetAnchor.boxWidth > 0
        ? Math.abs(face.box.width - targetAnchor.boxWidth) * 0.35
        : 0;
    const score = spatialDist + sizePenalty;
    if (score < bestScore) {
      bestScore = score;
      best = face;
    }
  }
  return best;
}

/**
 * 多人脸巡检首尾循环切脸索引计算（0-based）。
 */
export function cycleFaceIndex(
  currentZeroBasedIdx: number,
  totalFaces: number,
  delta: -1 | 1,
): number {
  'worklet';
  if (totalFaces <= 0) return 0;
  const safeIdx = ((currentZeroBasedIdx % totalFaces) + totalFaces) % totalFaces;
  return (safeIdx + delta + totalFaces) % totalFaces;
}
