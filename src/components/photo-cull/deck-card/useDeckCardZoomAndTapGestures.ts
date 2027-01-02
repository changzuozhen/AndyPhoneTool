import { useMemo } from 'react';
import { Gesture } from 'react-native-gesture-handler';
import {
  runOnJS,
  withSpring,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';

import {
  computeFaceFocusTransform,
  findMagneticFaceAtTap,
} from '@/lib/photo-cull/faceZoomMath';
import type { DetectedFace } from '@/lib/photo-cull/types';
import {
  clampZoomPan,
  computeDoubleTapTransform,
  computePinchTransform,
  DEFAULT_DOUBLE_TAP_ZOOM,
  DOUBLE_TAP_MAX_DELAY_MS,
  EDGE_TAP_ZONE_RATIO,
  evaluateEdgeTapNavigation,
  MAX_ZOOM,
  MIN_ZOOM,
  shouldFailDoubleTapOnTouchDown,
  SINGLE_EDGE_TAP_MAX_DISTANCE_PT,
  SINGLE_EDGE_TAP_MAX_DURATION_MS,
} from '@/lib/photo-cull/zoomMath';

import { DRAG_REBOUND_SPRING_CONFIG } from './deckCardStyles';

function isInExclusion(
  x: number,
  y: number,
  w: number,
  h: number,
  top: number,
  bottom: number,
  left: number,
  right: number,
): boolean {
  'worklet';
  if (top > 0 && y < top) return true;
  if (bottom > 0 && h > 0 && y > h - bottom) return true;
  if (left > 0 && x < left) return true;
  if (right > 0 && w > 0 && x > w - right) return true;
  return false;
}

export interface UseDeckCardZoomAndTapGesturesOptions {
  isTop: boolean;
  stageSideInset: number;
  zoomLocked: boolean;
  zoomScale: number;
  translateX: SharedValue<number>;
  translateY: SharedValue<number>;
  dragX?: SharedValue<number>;
  dragY?: SharedValue<number>;
  scaleSV: SharedValue<number>;
  panX: SharedValue<number>;
  panY: SharedValue<number>;
  stageW: SharedValue<number>;
  stageH: SharedValue<number>;
  viewportW: SharedValue<number>;
  viewportH: SharedValue<number>;
  imgW: SharedValue<number>;
  imgH: SharedValue<number>;
  fitModeSV: SharedValue<'contain' | 'cover'>;
  isPinching: SharedValue<boolean>;
  pinchStartScale: SharedValue<number>;
  pinchStartPanX: SharedValue<number>;
  pinchStartPanY: SharedValue<number>;
  pinchFocalX0: SharedValue<number>;
  pinchFocalY0: SharedValue<number>;
  lastReportedZoomSV: SharedValue<number>;
  panMode: SharedValue<0 | 1 | 2 | 3>;
  hadActiveDragOrPinchSV: SharedValue<boolean>;
  canStepPrevSV: SharedValue<boolean>;
  canStepNextSV: SharedValue<boolean>;
  facesSV: SharedValue<DetectedFace[]>;
  faceInspectActiveSV: SharedValue<boolean>;
  faceCountSV: SharedValue<number>;
  topExclSV: SharedValue<number>;
  bottomExclSV: SharedValue<number>;
  leftExclSV: SharedValue<number>;
  rightExclSV: SharedValue<number>;
  hasCenterTapSV: SharedValue<boolean>;
  hasSingleFaceUpperConfirmSV: SharedValue<boolean>;
  setDisplayZoom: (zoom: number) => void;
  emitManualZoomSnapshot: (scale: number, panX: number, panY: number) => void;
  recordLockedViewport: (scale: number, panX: number, panY: number) => void;
  notifyEnterFaceInspect: (zeroBasedIdx: number) => void;
  notifyExitFaceInspect: () => void;
  notifyStepFace: (delta: -1 | 1, side: 'left' | 'right') => void;
  notifySingleFaceUpperTap: (delta: -1 | 1, side: 'left' | 'right') => void;
  completeStep: (delta: -1 | 1, edgeSide?: 'left' | 'right', intent?: 'photo' | 'face') => void;
  completeBoundaryTap: (edgeSide: 'left' | 'right', intent?: 'photo' | 'face') => void;
  notifyCenterTap: () => void;
}

export function useDeckCardZoomAndTapGestures({
  isTop,
  stageSideInset,
  zoomLocked,
  zoomScale,
  translateX,
  translateY,
  dragX,
  dragY,
  scaleSV,
  panX,
  panY,
  stageW,
  stageH,
  viewportW,
  viewportH,
  imgW,
  imgH,
  fitModeSV,
  isPinching,
  pinchStartScale,
  pinchStartPanX,
  pinchStartPanY,
  pinchFocalX0,
  pinchFocalY0,
  lastReportedZoomSV,
  panMode,
  hadActiveDragOrPinchSV,
  canStepPrevSV,
  canStepNextSV,
  facesSV,
  faceInspectActiveSV,
  faceCountSV,
  topExclSV,
  bottomExclSV,
  leftExclSV,
  rightExclSV,
  hasCenterTapSV,
  hasSingleFaceUpperConfirmSV,
  setDisplayZoom,
  emitManualZoomSnapshot,
  recordLockedViewport,
  notifyEnterFaceInspect,
  notifyExitFaceInspect,
  notifyStepFace,
  notifySingleFaceUpperTap,
  completeStep,
  completeBoundaryTap,
  notifyCenterTap,
}: UseDeckCardZoomAndTapGesturesOptions) {
  const pinchGesture = useMemo(
    () =>
      Gesture.Pinch()
        .enabled(isTop)
        .onStart((e) => {
          isPinching.value = true;
          hadActiveDragOrPinchSV.value = true;
          if (panMode.value === 1) {
            translateX.value = withSpring(0, DRAG_REBOUND_SPRING_CONFIG);
            translateY.value = withSpring(0, DRAG_REBOUND_SPRING_CONFIG);
            if (dragX && dragY) {
              dragX.value = withSpring(0, DRAG_REBOUND_SPRING_CONFIG);
              dragY.value = withSpring(0, DRAG_REBOUND_SPRING_CONFIG);
            }
          }
          panMode.value = 3;
          pinchStartScale.value = scaleSV.value;
          pinchStartPanX.value = panX.value;
          pinchStartPanY.value = panY.value;
          pinchFocalX0.value = e.focalX;
          pinchFocalY0.value = e.focalY;
        })
        .onUpdate((e) => {
          const next = computePinchTransform({
            startScale: pinchStartScale.value,
            startPanX: pinchStartPanX.value,
            startPanY: pinchStartPanY.value,
            startFocalX: pinchFocalX0.value,
            startFocalY: pinchFocalY0.value,
            currentFocalX: e.focalX,
            currentFocalY: e.focalY,
            gestureScale: e.scale,
            viewportW: viewportW.value,
            viewportH: viewportH.value,
            imageW: imgW.value,
            imageH: imgH.value,
            fitMode: fitModeSV.value,
          });
          scaleSV.value = next.scale;
          panX.value = next.panX;
          panY.value = next.panY;

          if (Math.abs(next.scale - lastReportedZoomSV.value) >= 0.1) {
            lastReportedZoomSV.value = next.scale;
            runOnJS(setDisplayZoom)(Number(next.scale.toFixed(2)));
          }
        })
        .onFinalize(() => {
          isPinching.value = false;
          if (scaleSV.value < 1.05) {
            scaleSV.value = withTiming(MIN_ZOOM, { duration: 180 });
            panX.value = withTiming(0, { duration: 180 });
            panY.value = withTiming(0, { duration: 180 });
            lastReportedZoomSV.value = MIN_ZOOM;
            runOnJS(setDisplayZoom)(MIN_ZOOM);
            runOnJS(emitManualZoomSnapshot)(MIN_ZOOM, 0, 0);
            if (faceInspectActiveSV.value) {
              runOnJS(notifyExitFaceInspect)();
            }
            return;
          }
          const clampedScale = Math.min(scaleSV.value, MAX_ZOOM);
          const clamped = clampZoomPan(
            panX.value,
            panY.value,
            clampedScale,
            viewportW.value,
            viewportH.value,
            imgW.value,
            imgH.value,
            fitModeSV.value,
          );
          if (scaleSV.value > MAX_ZOOM) {
            scaleSV.value = withTiming(clampedScale, { duration: 180 });
          }
          panX.value = withTiming(clamped.panX, { duration: 150 });
          panY.value = withTiming(clamped.panY, { duration: 150 });
          lastReportedZoomSV.value = clampedScale;
          runOnJS(setDisplayZoom)(Number(clampedScale.toFixed(2)));
          runOnJS(recordLockedViewport)(clampedScale, clamped.panX, clamped.panY);
          runOnJS(emitManualZoomSnapshot)(clampedScale, clamped.panX, clamped.panY);
        }),
    [
      dragX,
      dragY,
      emitManualZoomSnapshot,
      faceInspectActiveSV,
      fitModeSV,
      hadActiveDragOrPinchSV,
      imgH,
      imgW,
      isPinching,
      isTop,
      lastReportedZoomSV,
      notifyExitFaceInspect,
      panMode,
      panX,
      panY,
      pinchFocalX0,
      pinchFocalY0,
      pinchStartPanX,
      pinchStartPanY,
      pinchStartScale,
      recordLockedViewport,
      scaleSV,
      setDisplayZoom,
      translateX,
      translateY,
      viewportH,
      viewportW,
    ],
  );

  const doubleTap = useMemo(
    () =>
      Gesture.Tap()
        .enabled(isTop)
        .numberOfTaps(2)
        .maxDelay(DOUBLE_TAP_MAX_DELAY_MS)
        .maxDuration(260)
        .maxDistance(26)
        .onTouchesDown((e, stateManager) => {
          const touch = e.changedTouches[0] ?? e.allTouches[0];
          if (!touch) return;
          if (
            isInExclusion(
              touch.x,
              touch.y,
              stageW.value,
              stageH.value,
              topExclSV.value,
              bottomExclSV.value,
              leftExclSV.value,
              rightExclSV.value,
            )
          ) {
            stateManager.fail();
            return;
          }
          if (
            shouldFailDoubleTapOnTouchDown({
              isTop,
              tapX: touch.x,
              viewportW: stageW.value,
              currentScale: scaleSV.value,
              isPinching: isPinching.value,
              panMode: panMode.value,
              faceInspectActive: faceInspectActiveSV.value,
              faceCount: faceCountSV.value,
            })
          ) {
            stateManager.fail();
          }
        })
        .onEnd((e) => {
          const innerTapX = Math.max(0, Math.min(viewportW.value, e.x - stageSideInset));
          if (scaleSV.value <= 1.05 && facesSV.value.length > 0) {
            const matched = findMagneticFaceAtTap({
              faces: facesSV.value,
              tapX: innerTapX,
              tapY: e.y,
              viewportW: viewportW.value,
              viewportH: viewportH.value,
              imageW: imgW.value,
              imageH: imgH.value,
              fitMode: fitModeSV.value,
            });
            if (matched) {
              const faceTarget = computeFaceFocusTransform({
                face: matched,
                viewportW: viewportW.value,
                viewportH: viewportH.value,
                imageW: imgW.value,
                imageH: imgH.value,
                fitMode: fitModeSV.value,
              });
              scaleSV.value = withTiming(faceTarget.scale, { duration: 220 });
              panX.value = withTiming(faceTarget.panX, { duration: 220 });
              panY.value = withTiming(faceTarget.panY, { duration: 220 });
              lastReportedZoomSV.value = faceTarget.scale;
              runOnJS(setDisplayZoom)(Number(faceTarget.scale.toFixed(2)));
              runOnJS(notifyEnterFaceInspect)(Math.max(0, matched.index - 1));
              return;
            }
          }
          const wasZoomed = scaleSV.value > 1.05;
          const target = computeDoubleTapTransform({
            currentScale: scaleSV.value,
            targetZoomScale: zoomLocked ? Math.max(2, zoomScale) : DEFAULT_DOUBLE_TAP_ZOOM,
            tapX: innerTapX,
            tapY: e.y,
            viewportW: viewportW.value,
            viewportH: viewportH.value,
            imageW: imgW.value,
            imageH: imgH.value,
            fitMode: fitModeSV.value,
          });
          scaleSV.value = withTiming(target.scale, { duration: 220 });
          panX.value = withTiming(target.panX, { duration: 220 });
          panY.value = withTiming(target.panY, { duration: 220 });
          lastReportedZoomSV.value = target.scale;
          runOnJS(setDisplayZoom)(Number(target.scale.toFixed(2)));
          runOnJS(emitManualZoomSnapshot)(target.scale, target.panX, target.panY);
          if (wasZoomed && faceInspectActiveSV.value) {
            runOnJS(notifyExitFaceInspect)();
          }
        }),
    [
      bottomExclSV,
      emitManualZoomSnapshot,
      faceCountSV,
      faceInspectActiveSV,
      facesSV,
      fitModeSV,
      imgH,
      imgW,
      isPinching,
      isTop,
      lastReportedZoomSV,
      leftExclSV,
      notifyEnterFaceInspect,
      notifyExitFaceInspect,
      panMode,
      panX,
      panY,
      rightExclSV,
      scaleSV,
      setDisplayZoom,
      stageH,
      stageSideInset,
      stageW,
      topExclSV,
      viewportH,
      viewportW,
      zoomLocked,
      zoomScale,
    ],
  );

  const singleEdgeTap = useMemo(
    () =>
      Gesture.Tap()
        .enabled(isTop)
        .numberOfTaps(1)
        .maxDuration(SINGLE_EDGE_TAP_MAX_DURATION_MS)
        .maxDistance(SINGLE_EDGE_TAP_MAX_DISTANCE_PT)
        .onTouchesDown((e) => {
          if (e.numberOfTouches === 1 && !isPinching.value && panMode.value === 0) {
            hadActiveDragOrPinchSV.value = false;
          } else if (e.numberOfTouches > 1) {
            hadActiveDragOrPinchSV.value = true;
          }
        })
        .onEnd((e) => {
          if (
            isInExclusion(
              e.x,
              e.y,
              stageW.value,
              stageH.value,
              topExclSV.value,
              bottomExclSV.value,
              leftExclSV.value,
              rightExclSV.value,
            )
          ) {
            return;
          }
          const verdict = evaluateEdgeTapNavigation({
            isTop,
            tapX: e.x,
            tapY: e.y,
            viewportW: stageW.value,
            viewportH: stageH.value,
            currentScale: scaleSV.value,
            isPinching: isPinching.value,
            panMode: panMode.value,
            hadActiveDragOrPinch: hadActiveDragOrPinchSV.value,
            canStepPrev: canStepPrevSV.value,
            canStepNext: canStepNextSV.value,
            faceInspectActive: faceInspectActiveSV.value,
            faceCount: faceCountSV.value,
            confirmSingleFaceUpper: hasSingleFaceUpperConfirmSV.value,
          });
          if (verdict.action === 'step_face') {
            runOnJS(notifyStepFace)(verdict.delta, verdict.side);
          } else if (verdict.action === 'single_face_hint') {
            runOnJS(notifySingleFaceUpperTap)(verdict.delta, verdict.side);
          } else if (verdict.action === 'step') {
            const intent =
              faceInspectActiveSV.value || scaleSV.value > 1.05 ? 'photo' : undefined;
            runOnJS(completeStep)(verdict.delta, verdict.side, intent);
          } else if (verdict.action === 'boundary') {
            const intent =
              faceInspectActiveSV.value || scaleSV.value > 1.05 ? 'photo' : undefined;
            runOnJS(completeBoundaryTap)(verdict.side, intent);
          } else if (
            hasCenterTapSV.value &&
            isTop &&
            stageW.value > 0 &&
            scaleSV.value <= 1.05 &&
            !isPinching.value &&
            panMode.value === 0 &&
            !hadActiveDragOrPinchSV.value &&
            e.x >= stageW.value * EDGE_TAP_ZONE_RATIO &&
            e.x <= stageW.value * (1 - EDGE_TAP_ZONE_RATIO)
          ) {
            runOnJS(notifyCenterTap)();
          }
        }),
    [
      bottomExclSV,
      canStepNextSV,
      canStepPrevSV,
      completeBoundaryTap,
      completeStep,
      faceCountSV,
      faceInspectActiveSV,
      hadActiveDragOrPinchSV,
      hasCenterTapSV,
      hasSingleFaceUpperConfirmSV,
      isPinching,
      isTop,
      leftExclSV,
      notifyCenterTap,
      notifySingleFaceUpperTap,
      notifyStepFace,
      panMode,
      rightExclSV,
      scaleSV,
      stageH,
      stageW,
      topExclSV,
    ],
  );

  const tapGestures = useMemo(
    () => Gesture.Exclusive(doubleTap, singleEdgeTap),
    [doubleTap, singleEdgeTap],
  );

  return {
    pinchGesture,
    tapGestures,
  };
}
