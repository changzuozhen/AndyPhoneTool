import type { FocusMode } from 'expo-camera';
import { type MutableRefObject, useCallback, useMemo, useRef, useState } from 'react';
import { Gesture } from 'react-native-gesture-handler';
import {
  Easing,
  runOnJS,
  useAnimatedProps,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSequence,
  withTiming,
} from 'react-native-reanimated';

import {
  buildPreviewFocusMargins,
  clampFocusPoint,
  computeNextAutofocusTrigger,
  FOCUS_PULSE_DURATION_MS,
  FOCUS_RETRIGGER_DELAY_MS,
  FOCUS_RING_SIZE,
  FOCUS_RING_VISIBLE_MS,
  type FocusPoint,
  type FocusStatus,
  isZoomModified,
  PINCH_ZOOM_SENSITIVITY,
  type PreviewBounds,
} from './cameraHelpers';
import { triggerSelectionHaptic } from './mediaLibrarySaver';

type UseCameraFocusAndZoomOptions = {
  cameraReady: boolean;
  isMountedRef: MutableRefObject<boolean>;
  mirrorIlluminatedRef: MutableRefObject<boolean>;
  topBarHeightRef: MutableRefObject<number>;
  bottomPanelHeightRef: MutableRefObject<number>;
  previewLayoutRef: MutableRefObject<PreviewBounds>;
};

export function useCameraFocusAndZoom({
  cameraReady,
  isMountedRef,
  mirrorIlluminatedRef,
  topBarHeightRef,
  bottomPanelHeightRef,
  previewLayoutRef,
}: UseCameraFocusAndZoomOptions) {
  const [zoom, setZoom] = useState(0);
  const [autofocus, setAutofocus] = useState<FocusMode>('off');
  const [focusStatus, setFocusStatus] = useState<FocusStatus>('auto');
  const [focusPoint, setFocusPoint] = useState<FocusPoint | null>(null);

  const autofocusRef = useRef<FocusMode>('off');
  const focusRetriggerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const focusResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const focusIdleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cameraZoom = useSharedValue(0);
  const gestureStartZoom = useSharedValue(0);
  const lastReportedZoom = useSharedValue(0);
  const focusRingX = useSharedValue(0);
  const focusRingY = useSharedValue(0);
  const focusRingOpacity = useSharedValue(0);
  const focusRingScale = useSharedValue(1.25);

  const clearFocusTimers = useCallback(() => {
    if (focusRetriggerTimerRef.current) {
      clearTimeout(focusRetriggerTimerRef.current);
      focusRetriggerTimerRef.current = null;
    }
    if (focusResetTimerRef.current) {
      clearTimeout(focusResetTimerRef.current);
      focusResetTimerRef.current = null;
    }
    if (focusIdleTimerRef.current) {
      clearTimeout(focusIdleTimerRef.current);
      focusIdleTimerRef.current = null;
    }
  }, []);

  const resetFocusState = useCallback(() => {
    clearFocusTimers();
    autofocusRef.current = 'off';
    setAutofocus('off');
    setFocusStatus('auto');
    setFocusPoint(null);
    focusRingOpacity.value = 0;
  }, [clearFocusTimers, focusRingOpacity]);

  const resetZoomImmediate = useCallback(() => {
    cameraZoom.value = 0;
    gestureStartZoom.value = 0;
    lastReportedZoom.value = 0;
    setZoom(0);
  }, [cameraZoom, gestureStartZoom, lastReportedZoom]);

  const handleResetZoom = useCallback(() => {
    if (!isZoomModified(zoom)) {
      return;
    }
    resetZoomImmediate();
    void triggerSelectionHaptic();
  }, [resetZoomImmediate, zoom]);

  const handlePreviewTap = useCallback(
    (tapX: number, tapY: number) => {
      if (!cameraReady) {
        return;
      }

      const margins = buildPreviewFocusMargins(
        mirrorIlluminatedRef.current,
        topBarHeightRef.current,
        bottomPanelHeightRef.current,
      );
      const clamped = clampFocusPoint(tapX, tapY, previewLayoutRef.current, margins);
      if (!clamped) {
        return;
      }

      setFocusPoint(clamped);
      focusRingX.value = clamped.x;
      focusRingY.value = clamped.y;
      focusRingScale.value = 1.32;
      focusRingOpacity.value = 1;
      focusRingScale.value = withSequence(
        withTiming(0.95, { duration: 150, easing: Easing.out(Easing.cubic) }),
        withTiming(1, { duration: 110, easing: Easing.out(Easing.quad) }),
      );
      focusRingOpacity.value = withSequence(
        withTiming(1, { duration: 90 }),
        withDelay(FOCUS_PULSE_DURATION_MS, withTiming(0.84, { duration: 180 })),
        withDelay(
          Math.max(400, FOCUS_RING_VISIBLE_MS - FOCUS_PULSE_DURATION_MS),
          withTiming(0, { duration: 280 }),
        ),
      );

      clearFocusTimers();
      setFocusStatus('focusing');

      const armPulseReset = () => {
        focusResetTimerRef.current = setTimeout(() => {
          if (!isMountedRef.current) return;
          autofocusRef.current = 'off';
          setAutofocus('off');
          setFocusStatus('locked');

          focusIdleTimerRef.current = setTimeout(() => {
            if (!isMountedRef.current) return;
            setFocusStatus('auto');
          }, Math.max(400, FOCUS_RING_VISIBLE_MS - FOCUS_PULSE_DURATION_MS));
        }, FOCUS_PULSE_DURATION_MS);
      };

      const trigger = computeNextAutofocusTrigger(autofocusRef.current);
      if (trigger.needsRetriggerDelay) {
        autofocusRef.current = 'off';
        setAutofocus('off');
        focusRetriggerTimerRef.current = setTimeout(() => {
          if (!isMountedRef.current) return;
          autofocusRef.current = 'on';
          setAutofocus('on');
          armPulseReset();
        }, FOCUS_RETRIGGER_DELAY_MS);
      } else {
        autofocusRef.current = 'on';
        setAutofocus('on');
        armPulseReset();
      }

      void triggerSelectionHaptic();
    },
    [
      bottomPanelHeightRef,
      cameraReady,
      clearFocusTimers,
      focusRingOpacity,
      focusRingScale,
      focusRingX,
      focusRingY,
      isMountedRef,
      mirrorIlluminatedRef,
      previewLayoutRef,
      topBarHeightRef,
    ],
  );

  const animatedCameraProps = useAnimatedProps(() => ({
    zoom: cameraZoom.value,
  }));

  const animatedFocusReticleStyle = useAnimatedStyle(() => ({
    opacity: focusRingOpacity.value,
    transform: [
      { translateX: focusRingX.value - FOCUS_RING_SIZE / 2 },
      { translateY: focusRingY.value - FOCUS_RING_SIZE / 2 },
      { scale: focusRingScale.value },
    ],
  }));

  const pinchGesture = useMemo(
    () =>
      Gesture.Pinch()
        .onBegin(() => {
          gestureStartZoom.value = cameraZoom.value;
          lastReportedZoom.value = cameraZoom.value;
        })
        .onUpdate((event) => {
          const delta = Math.log(Math.max(event.scale, 0.01)) * PINCH_ZOOM_SENSITIVITY;
          const next = Math.min(1, Math.max(0, gestureStartZoom.value + delta));
          cameraZoom.value = next;

          if (Math.abs(next - lastReportedZoom.value) >= 0.01) {
            lastReportedZoom.value = next;
            runOnJS(setZoom)(next);
          }
        })
        .onFinalize(() => {
          lastReportedZoom.value = cameraZoom.value;
          runOnJS(setZoom)(cameraZoom.value);
        }),
    [cameraZoom, gestureStartZoom, lastReportedZoom],
  );

  const tapGesture = useMemo(
    () =>
      Gesture.Tap()
        .numberOfTaps(1)
        .maxDistance(12)
        .maxDuration(350)
        .onEnd((event, success) => {
          if (!success) {
            return;
          }
          runOnJS(handlePreviewTap)(event.x, event.y);
        }),
    [handlePreviewTap],
  );

  const previewGesture = useMemo(
    () => Gesture.Race(pinchGesture, tapGesture),
    [pinchGesture, tapGesture],
  );

  return {
    zoom,
    autofocus,
    focusStatus,
    focusPoint,
    previewGesture,
    animatedCameraProps,
    animatedFocusReticleStyle,
    clearFocusTimers,
    resetFocusState,
    resetZoomImmediate,
    handleResetZoom,
  };
}
