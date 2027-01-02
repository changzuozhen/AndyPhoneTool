import * as Haptics from 'expo-haptics';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';
import { withTiming, type SharedValue } from 'react-native-reanimated';

import { computeFaceFocusTransform } from '@/lib/photo-cull/faceZoomMath';
import type { CullAsset, DetectedFace, ZoomLockMode } from '@/lib/photo-cull/types';
import {
  clampValue,
  clampZoomPan,
  computeFocusPointTransform,
  extractNormalizedZoomAnchor,
  MAX_ZOOM,
  MIN_ZOOM,
  resolveManualAnchorTransform,
  type ManualZoomAnchor,
} from '@/lib/photo-cull/zoomMath';

export interface ViewportSnapshot {
  scale: number;
  panX: number;
  panY: number;
  viewportW: number;
  viewportH: number;
  imageW: number;
  imageH: number;
}

export interface LockedViewportSnapshot {
  scale: number;
  panX: number;
  panY: number;
  hasCustomPan: boolean;
}

export interface UseDeckCardViewportSyncOptions {
  asset: CullAsset;
  isTop: boolean;
  effectiveFit: 'contain' | 'cover';
  zoomLocked: boolean;
  zoomScale: number;
  zoomLockMode: ZoomLockMode;
  detectedFaces: DetectedFace[];
  faceInspectActive: boolean;
  activeFaceIndex: number;
  heldFaceAnchor: { x: number; y: number; boxWidth?: number } | null;
  manualZoomAnchor: ManualZoomAnchor | null;
  lockedViewportRef?: React.MutableRefObject<LockedViewportSnapshot | null>;
  dragX?: SharedValue<number>;
  dragY?: SharedValue<number>;
  translateX: SharedValue<number>;
  translateY: SharedValue<number>;
  exitScale: SharedValue<number>;
  exitOpacity: SharedValue<number>;
  scaleSV: SharedValue<number>;
  panX: SharedValue<number>;
  panY: SharedValue<number>;
  viewportW: SharedValue<number>;
  viewportH: SharedValue<number>;
  imgW: SharedValue<number>;
  imgH: SharedValue<number>;
  isPinching: SharedValue<boolean>;
  panMode: SharedValue<0 | 1 | 2 | 3>;
  hadActiveDragOrPinchSV: SharedValue<boolean>;
  lastReportedZoomSV: SharedValue<number>;
  isFlyingOutRef: React.MutableRefObject<boolean>;
  onExitFaceInspect?: () => void;
  onManualZoomChange?: (anchor: { scale: number; focusX: number; focusY: number } | null) => void;
  onToggleManualZoomLock?: (
    currentScale: number,
    anchor: { scale: number; focusX: number; focusY: number },
  ) => void;
}

export function useDeckCardViewportSync({
  asset,
  isTop,
  effectiveFit,
  zoomLocked,
  zoomScale,
  zoomLockMode,
  detectedFaces,
  faceInspectActive,
  activeFaceIndex,
  heldFaceAnchor,
  manualZoomAnchor,
  lockedViewportRef,
  dragX,
  dragY,
  translateX,
  translateY,
  exitScale,
  exitOpacity,
  scaleSV,
  panX,
  panY,
  viewportW,
  viewportH,
  imgW,
  imgH,
  isPinching,
  panMode,
  hadActiveDragOrPinchSV,
  lastReportedZoomSV,
  isFlyingOutRef,
  onExitFaceInspect,
  onManualZoomChange,
  onToggleManualZoomLock,
}: UseDeckCardViewportSyncOptions) {
  const [displayZoom, setDisplayZoom] = useState(MIN_ZOOM);
  const [loadedSize, setLoadedSize] = useState<{ w: number; h: number }>({
    w: asset.width || 0,
    h: asset.height || 0,
  });

  const onExitFaceInspectRef = useRef(onExitFaceInspect);
  onExitFaceInspectRef.current = onExitFaceInspect;
  const onManualZoomChangeRef = useRef(onManualZoomChange);
  onManualZoomChangeRef.current = onManualZoomChange;
  const onToggleManualZoomLockRef = useRef(onToggleManualZoomLock);
  onToggleManualZoomLockRef.current = onToggleManualZoomLock;
  const faceInspectActiveRef = useRef(faceInspectActive);
  faceInspectActiveRef.current = faceInspectActive;
  const effectiveFitRef = useRef<'contain' | 'cover'>(effectiveFit);
  effectiveFitRef.current = effectiveFit;

  const emitManualZoomSnapshot = useCallback(
    (scale: number, nextPanX: number, nextPanY: number) => {
      if (faceInspectActiveRef.current) return;
      if (scale <= 1.05) {
        onManualZoomChangeRef.current?.(null);
        return;
      }
      const anchor = extractNormalizedZoomAnchor({
        scale,
        panX: nextPanX,
        panY: nextPanY,
        viewportW: viewportW.value,
        viewportH: viewportH.value,
        imageW: imgW.value,
        imageH: imgH.value,
        fitMode: effectiveFitRef.current,
      });
      onManualZoomChangeRef.current?.(anchor);
    },
    [imgH, imgW, viewportH, viewportW],
  );

  const recordLockedViewport = useCallback(
    (scale: number, nextPanX: number, nextPanY: number) => {
      if (!zoomLocked || !lockedViewportRef) return;
      lockedViewportRef.current = {
        scale,
        panX: nextPanX,
        panY: nextPanY,
        hasCustomPan: true,
      };
    },
    [lockedViewportRef, zoomLocked],
  );

  const prevAssetIdRef = useRef<string | null>(null);
  const prevIsTopRef = useRef<boolean>(isTop);
  const prevFaceInspectRef = useRef<boolean>(false);
  const prevFaceIndexRef = useRef<number>(activeFaceIndex);
  const prevEffectiveFitRef = useRef<'contain' | 'cover'>(effectiveFit);
  const wasHoldingFaceAnchorRef = useRef<boolean>(false);

  useEffect(() => {
    const assetChanged = prevAssetIdRef.current !== asset.id;
    const becameTop = isTop && !prevIsTopRef.current;
    const inspectToggledOff = prevFaceInspectRef.current && !faceInspectActive;
    const fitChanged = prevEffectiveFitRef.current !== effectiveFit;
    prevAssetIdRef.current = asset.id;
    prevIsTopRef.current = isTop;
    prevFaceInspectRef.current = faceInspectActive;
    prevFaceIndexRef.current = activeFaceIndex;
    prevEffectiveFitRef.current = effectiveFit;

    if (assetChanged || becameTop) {
      wasHoldingFaceAnchorRef.current = false;
      isFlyingOutRef.current = false;
      translateX.value = 0;
      translateY.value = 0;
      exitScale.value = 1;
      exitOpacity.value = 1;
      if (isTop && dragX && dragY) {
        dragX.value = 0;
        dragY.value = 0;
      }
      panMode.value = 0;
      isPinching.value = false;
      hadActiveDragOrPinchSV.value = false;
      imgW.value = asset.width || 1200;
      imgH.value = asset.height || 1600;
      setLoadedSize({ w: asset.width || 0, h: asset.height || 0 });
    }

    if (!isTop) {
      wasHoldingFaceAnchorRef.current = false;
      scaleSV.value = MIN_ZOOM;
      panX.value = 0;
      panY.value = 0;
      lastReportedZoomSV.value = MIN_ZOOM;
      setDisplayZoom(MIN_ZOOM);
      return;
    }

    const activeFace =
      faceInspectActive && detectedFaces.length > 0
        ? detectedFaces[
            ((activeFaceIndex % detectedFaces.length) + detectedFaces.length) %
              detectedFaces.length
          ]
        : null;

    if (activeFace) {
      const microPanFromAnchor = wasHoldingFaceAnchorRef.current && !assetChanged && !becameTop;
      wasHoldingFaceAnchorRef.current = false;
      const target = computeFaceFocusTransform({
        face: activeFace,
        viewportW: viewportW.value,
        viewportH: viewportH.value,
        imageW: asset.width || imgW.value,
        imageH: asset.height || imgH.value,
        fitMode: effectiveFit,
      });
      if (assetChanged || becameTop) {
        scaleSV.value = target.scale;
        panX.value = target.panX;
        panY.value = target.panY;
      } else {
        const duration = microPanFromAnchor ? 140 : 190;
        scaleSV.value = withTiming(target.scale, { duration });
        panX.value = withTiming(target.panX, { duration });
        panY.value = withTiming(target.panY, { duration });
      }
      lastReportedZoomSV.value = target.scale;
      setDisplayZoom(Number(target.scale.toFixed(2)));
      return;
    }

    if (faceInspectActive && heldFaceAnchor) {
      wasHoldingFaceAnchorRef.current = true;
      const boxW = Math.min(0.45, Math.max(0.06, heldFaceAnchor.boxWidth ?? 0.14));
      const syntheticTarget = {
        center: { x: heldFaceAnchor.x, y: heldFaceAnchor.y },
        eyeCenter: { x: heldFaceAnchor.x, y: heldFaceAnchor.y },
        box: {
          x: Math.max(0, Math.min(1 - boxW, heldFaceAnchor.x - boxW / 2)),
          y: Math.max(0, Math.min(1 - boxW, heldFaceAnchor.y - boxW / 2)),
          width: boxW,
          height: boxW,
        },
      };
      const target = computeFaceFocusTransform({
        face: syntheticTarget,
        viewportW: viewportW.value,
        viewportH: viewportH.value,
        imageW: asset.width || imgW.value,
        imageH: asset.height || imgH.value,
        fitMode: effectiveFit,
      });
      if (assetChanged || becameTop) {
        scaleSV.value = target.scale;
        panX.value = target.panX;
        panY.value = target.panY;
      } else {
        scaleSV.value = withTiming(target.scale, { duration: 140 });
        panX.value = withTiming(target.panX, { duration: 140 });
        panY.value = withTiming(target.panY, { duration: 140 });
      }
      lastReportedZoomSV.value = target.scale;
      setDisplayZoom(Number(target.scale.toFixed(2)));
      return;
    }

    if (fitChanged && !assetChanged && !becameTop && !faceInspectActive && !inspectToggledOff) {
      wasHoldingFaceAnchorRef.current = false;
      if (lockedViewportRef) {
        lockedViewportRef.current = null;
      }
      if (zoomLocked && zoomLockMode !== 'face_track') {
        const primaryFace = detectedFaces[0];
        const fallbackFocusX =
          asset.focusPoint?.x ?? primaryFace?.eyeCenter?.x ?? primaryFace?.center.x;
        const fallbackFocusY =
          asset.focusPoint?.y ?? primaryFace?.eyeCenter?.y ?? primaryFace?.center.y;
        const target = computeFocusPointTransform({
          targetZoomScale: zoomScale,
          focusX: fallbackFocusX,
          focusY: fallbackFocusY,
          viewportW: viewportW.value,
          viewportH: viewportH.value,
          imageW: asset.width || imgW.value,
          imageH: asset.height || imgH.value,
          fitMode: effectiveFit,
        });
        scaleSV.value = withTiming(target.scale, { duration: 180 });
        panX.value = withTiming(target.panX, { duration: 180 });
        panY.value = withTiming(target.panY, { duration: 180 });
        lastReportedZoomSV.value = target.scale;
        setDisplayZoom(target.scale);
        return;
      }
      scaleSV.value = withTiming(MIN_ZOOM, { duration: 180 });
      panX.value = withTiming(0, { duration: 180 });
      panY.value = withTiming(0, { duration: 180 });
      lastReportedZoomSV.value = MIN_ZOOM;
      setDisplayZoom(MIN_ZOOM);
      if (manualZoomAnchor) {
        emitManualZoomSnapshot(MIN_ZOOM, 0, 0);
      }
      return;
    }

    if (!faceInspectActive && manualZoomAnchor && manualZoomAnchor.scale > 1.05) {
      wasHoldingFaceAnchorRef.current = false;
      const target = resolveManualAnchorTransform({
        anchor: manualZoomAnchor,
        viewportW: viewportW.value,
        viewportH: viewportH.value,
        imageW: asset.width || imgW.value,
        imageH: asset.height || imgH.value,
        overrideScale: zoomLocked && zoomLockMode !== 'face_track' ? zoomScale : undefined,
        fitMode: effectiveFit,
      });
      if (assetChanged || becameTop) {
        scaleSV.value = target.scale;
        panX.value = target.panX;
        panY.value = target.panY;
      } else {
        scaleSV.value = withTiming(target.scale, { duration: 180 });
        panX.value = withTiming(target.panX, { duration: 180 });
        panY.value = withTiming(target.panY, { duration: 180 });
      }
      lastReportedZoomSV.value = target.scale;
      setDisplayZoom(Number(target.scale.toFixed(2)));
      return;
    }

    wasHoldingFaceAnchorRef.current = false;

    if (inspectToggledOff && zoomLockMode !== 'face_track' && !zoomLocked) {
      scaleSV.value = withTiming(MIN_ZOOM, { duration: 190 });
      panX.value = withTiming(0, { duration: 190 });
      panY.value = withTiming(0, { duration: 190 });
      lastReportedZoomSV.value = MIN_ZOOM;
      setDisplayZoom(MIN_ZOOM);
      return;
    }

    if (zoomLocked && zoomLockMode !== 'face_track') {
      const savedSnap = lockedViewportRef?.current;
      const primaryFace = detectedFaces[0];
      const fallbackFocusX =
        asset.focusPoint?.x ?? primaryFace?.eyeCenter?.x ?? primaryFace?.center.x;
      const fallbackFocusY =
        asset.focusPoint?.y ?? primaryFace?.eyeCenter?.y ?? primaryFace?.center.y;
      const target =
        savedSnap && savedSnap.hasCustomPan && Math.abs(savedSnap.scale - zoomScale) < 0.05
          ? (() => {
              const clamped = clampZoomPan(
                savedSnap.panX,
                savedSnap.panY,
                zoomScale,
                viewportW.value,
                viewportH.value,
                asset.width || imgW.value,
                asset.height || imgH.value,
                effectiveFit,
              );
              return { scale: zoomScale, panX: clamped.panX, panY: clamped.panY };
            })()
          : computeFocusPointTransform({
              targetZoomScale: zoomScale,
              focusX: fallbackFocusX,
              focusY: fallbackFocusY,
              viewportW: viewportW.value,
              viewportH: viewportH.value,
              imageW: asset.width || imgW.value,
              imageH: asset.height || imgH.value,
              fitMode: effectiveFit,
            });
      if (assetChanged || becameTop) {
        scaleSV.value = target.scale;
        panX.value = target.panX;
        panY.value = target.panY;
      } else {
        scaleSV.value = withTiming(target.scale, { duration: 200 });
        panX.value = withTiming(target.panX, { duration: 200 });
        panY.value = withTiming(target.panY, { duration: 200 });
      }
      lastReportedZoomSV.value = target.scale;
      setDisplayZoom(target.scale);
    } else {
      if (assetChanged || becameTop) {
        scaleSV.value = MIN_ZOOM;
        panX.value = 0;
        panY.value = 0;
      } else {
        scaleSV.value = withTiming(MIN_ZOOM, { duration: 200 });
        panX.value = withTiming(0, { duration: 200 });
        panY.value = withTiming(0, { duration: 200 });
      }
      lastReportedZoomSV.value = MIN_ZOOM;
      setDisplayZoom(MIN_ZOOM);
    }
  }, [
    activeFaceIndex,
    asset.focusPoint?.x,
    asset.focusPoint?.y,
    asset.height,
    asset.id,
    asset.width,
    detectedFaces,
    dragX,
    dragY,
    effectiveFit,
    emitManualZoomSnapshot,
    exitOpacity,
    exitScale,
    faceInspectActive,
    hadActiveDragOrPinchSV,
    heldFaceAnchor,
    imgH,
    imgW,
    isFlyingOutRef,
    isPinching,
    isTop,
    lastReportedZoomSV,
    lockedViewportRef,
    manualZoomAnchor,
    panMode,
    panX,
    panY,
    scaleSV,
    translateX,
    translateY,
    viewportH,
    viewportW,
    zoomLockMode,
    zoomLocked,
    zoomScale,
  ]);

  const resetZoom = useCallback(() => {
    if (Platform.OS !== 'web') {
      void Haptics.selectionAsync();
    }
    if (lockedViewportRef) {
      lockedViewportRef.current = null;
    }
    scaleSV.value = withTiming(MIN_ZOOM, { duration: 180 });
    panX.value = withTiming(0, { duration: 180 });
    panY.value = withTiming(0, { duration: 180 });
    lastReportedZoomSV.value = MIN_ZOOM;
    setDisplayZoom(MIN_ZOOM);
    emitManualZoomSnapshot(MIN_ZOOM, 0, 0);
    if (faceInspectActiveRef.current) {
      onExitFaceInspectRef.current?.();
    }
  }, [emitManualZoomSnapshot, lastReportedZoomSV, lockedViewportRef, panX, panY, scaleSV]);

  const setViewportTransform = useCallback(
    (nextScale: number, nextPanX: number, nextPanY: number, animated = false) => {
      const clampedScale = clampValue(nextScale, MIN_ZOOM, MAX_ZOOM);
      const clamped = clampZoomPan(
        nextPanX,
        nextPanY,
        clampedScale,
        viewportW.value,
        viewportH.value,
        imgW.value,
        imgH.value,
        effectiveFitRef.current,
      );
      if (animated) {
        scaleSV.value = withTiming(clampedScale, { duration: 180 });
        panX.value = withTiming(clamped.panX, { duration: 180 });
        panY.value = withTiming(clamped.panY, { duration: 180 });
      } else {
        scaleSV.value = clampedScale;
        panX.value = clamped.panX;
        panY.value = clamped.panY;
      }
      const prevReported = lastReportedZoomSV.value;
      lastReportedZoomSV.value = clampedScale;
      if (
        Math.abs(clampedScale - prevReported) >= 0.01 ||
        (clampedScale <= 1.05 && prevReported > 1.05)
      ) {
        setDisplayZoom(Number(clampedScale.toFixed(2)));
      }
      if (clampedScale <= 1.05) {
        if (lockedViewportRef) {
          lockedViewportRef.current = null;
        }
        emitManualZoomSnapshot(MIN_ZOOM, 0, 0);
      } else {
        recordLockedViewport(clampedScale, clamped.panX, clamped.panY);
      }
    },
    [
      emitManualZoomSnapshot,
      imgH,
      imgW,
      lastReportedZoomSV,
      lockedViewportRef,
      panX,
      panY,
      recordLockedViewport,
      scaleSV,
      viewportH,
      viewportW,
    ],
  );

  const getViewportSnapshot = useCallback(
    (): ViewportSnapshot => ({
      scale: scaleSV.value,
      panX: panX.value,
      panY: panY.value,
      viewportW: viewportW.value,
      viewportH: viewportH.value,
      imageW: imgW.value,
      imageH: imgH.value,
    }),
    [imgH, imgW, panX, panY, scaleSV, viewportH, viewportW],
  );

  const handleToggleLockPress = useCallback(() => {
    if (!onToggleManualZoomLockRef.current) return;
    if (Platform.OS !== 'web') {
      void Haptics.selectionAsync();
    }
    const anchor = extractNormalizedZoomAnchor({
      scale: scaleSV.value > 1.05 ? scaleSV.value : displayZoom,
      panX: panX.value,
      panY: panY.value,
      viewportW: viewportW.value,
      viewportH: viewportH.value,
      imageW: imgW.value,
      imageH: imgH.value,
      fitMode: effectiveFitRef.current,
    });
    onToggleManualZoomLockRef.current(displayZoom, anchor);
  }, [displayZoom, imgH, imgW, panX, panY, scaleSV, viewportH, viewportW]);

  return {
    displayZoom,
    setDisplayZoom,
    loadedSize,
    setLoadedSize,
    emitManualZoomSnapshot,
    recordLockedViewport,
    resetZoom,
    setViewportTransform,
    getViewportSnapshot,
    handleToggleLockPress,
  };
}
