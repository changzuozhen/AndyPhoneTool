import { Ionicons } from '@expo/vector-icons';
import * as Brightness from 'expo-brightness';
import {
  CameraView,
  type FocusMode,
  useCameraPermissions,
  useMicrophonePermissions,
} from 'expo-camera';
import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import type * as MediaLibraryTypes from 'expo-media-library';
import { Stack, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  type LayoutChangeEvent,
  Linking,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  Easing,
  runOnJS,
  useAnimatedProps,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { PrimaryButton } from '@/components/PrimaryButton';
import { AppTheme, DesignTokens, computeMinTouchHitSlop } from '@/constants/theme';
import { useResponsiveLayout } from '@/lib/responsive/useResponsiveLayout';
import {
  buildPreviewFocusMargins,
  canSwitchCameraOrCaptureMode,
  type CaptureKind,
  type CaptureMode,
  clampFocusPoint,
  classifyCaptureError,
  computeNextAutofocusTrigger,
  FOCUS_PULSE_DURATION_MS,
  FOCUS_RETRIGGER_DELAY_MS,
  FOCUS_RING_SIZE,
  FOCUS_RING_VISIBLE_MS,
  type FocusPoint,
  type FocusStatus,
  formatCaptureSuccessLabel,
  formatFocusStatusLabel,
  formatRecordingDuration,
  type LensMode,
  PINCH_ZOOM_SENSITIVITY,
  type PreviewBounds,
  resolveMicrophoneRecordingPolicy,
  type SavedCaptureFeedback,
} from '@/lib/camera-flash/cameraHelpers';

const AnimatedCameraView = Animated.createAnimatedComponent(CameraView);
const SETTINGS_CHIP_HIT_SLOP = computeMinTouchHitSlop(24);
const INLINE_LINK_HIT_SLOP = computeMinTouchHitSlop(20);
const TOP_PILL_HIT_SLOP = computeMinTouchHitSlop(34, 34);

type FeedbackBanner =
  | {
      kind: 'saving';
      message: string;
    }
  | {
      kind: 'saved';
      capture: SavedCaptureFeedback;
    }
  | {
      kind: 'error';
      message: string;
      showSettingsButton?: boolean;
    };

type SaveToLibraryResult =
  | { ok: true; assetId: string }
  | {
      ok: false;
      reason: 'web_unsupported' | 'permission_denied' | 'error';
      canAskAgain?: boolean;
      message: string;
    };

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function triggerSelectionHaptic(): Promise<void> {
  if (Platform.OS === 'web') return;
  try {
    await Haptics.selectionAsync();
  } catch {
    // 忽略无震动马达或不支持环境
  }
}

async function triggerImpactHaptic(style: Haptics.ImpactFeedbackStyle): Promise<void> {
  if (Platform.OS === 'web') return;
  try {
    await Haptics.impactAsync(style);
  } catch {
    // 忽略不支持环境
  }
}

async function triggerNotificationHaptic(
  type: Haptics.NotificationFeedbackType,
): Promise<void> {
  if (Platform.OS === 'web') return;
  try {
    await Haptics.notificationAsync(type);
  } catch {
    // 忽略不支持环境
  }
}

/**
 * 使用 Expo SDK 58 `expo-media-library` 新版 OOP API (`Asset.create`) 保存拍照或录像到系统相册。
 */
async function saveCaptureToLibrary(uri: string): Promise<SaveToLibraryResult> {
  if (Platform.OS === 'web') {
    return {
      ok: false,
      reason: 'web_unsupported',
      message: '已拍摄完成（Web 端暂不支持写入系统相册）。',
    };
  }

  try {
    // 延迟加载以兼容 Web 预览（与 localMediaProvider 保持一致）
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mediaLib = require('expo-media-library') as typeof MediaLibraryTypes;
    const current = await mediaLib.getPermissionsAsync(true);
    const finalPerm = current.granted
      ? current
      : current.canAskAgain
        ? await mediaLib.requestPermissionsAsync(true)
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

    const asset = await mediaLib.Asset.create(uri);
    return { ok: true, assetId: asset.id };
  } catch (error) {
    return {
      ok: false,
      reason: 'error',
      message: classifyCaptureError(error, '保存到系统相册失败'),
    };
  }
}

export default function CameraFlashToolScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const layout = useResponsiveLayout();
  const [permission, requestPermission] = useCameraPermissions();
  const [micPermission, requestMicPermission] = useMicrophonePermissions();

  const [cameraMode, setCameraMode] = useState<LensMode>(() =>
    layout.formFactor === 'mac' ? 'mirror' : 'rear',
  );
  const [macFallbackNotice, setMacFallbackNotice] = useState<string | null>(() =>
    layout.formFactor === 'mac'
      ? 'Mac 通常无后置闪光灯，已优先使用前置补光镜/预览（如设备有摄像头）'
      : null,
  );
  const userPickedLensRef = useRef(false);
  const [captureMode, setCaptureMode] = useState<CaptureMode>('picture');
  const [zoom, setZoom] = useState(0);
  const [cameraReady, setCameraReady] = useState(false);
  const [isSwitchingCaptureMode, setIsSwitchingCaptureMode] = useState(false);
  const [rearTorchEnabled, setRearTorchEnabled] = useState(true);
  const [mirrorLightEnabled, setMirrorLightEnabled] = useState(true);
  const [torchActive, setTorchActive] = useState(false);
  const [userMuted, setUserMuted] = useState(false);

  const [isCapturingPhoto, setIsCapturingPhoto] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [lastCapture, setLastCapture] = useState<SavedCaptureFeedback | null>(null);
  const [feedbackBanner, setFeedbackBanner] = useState<FeedbackBanner | null>(null);

  const [autofocus, setAutofocus] = useState<FocusMode>('off');
  const [focusStatus, setFocusStatus] = useState<FocusStatus>('auto');
  const [focusPoint, setFocusPoint] = useState<FocusPoint | null>(null);

  const [cameraError, setCameraError] = useState<string | null>(null);
  const [screenLightError, setScreenLightError] = useState<string | null>(null);
  const [topBarHeight, setTopBarHeight] = useState(insets.top + 52);
  const [bottomPanelHeight, setBottomPanelHeight] = useState(insets.bottom + 248);

  const cameraRef = useRef<CameraView | null>(null);
  const isMountedRef = useRef(true);
  const originalBrightness = useRef<number | null>(null);
  const brightnessOperation = useRef(0);
  const hasPromptedMicRef = useRef(false);
  const micPermissionRef = useRef(micPermission);
  const autofocusRef = useRef<FocusMode>('off');
  const isRecordingRef = useRef(false);
  const isStartingRecordingRef = useRef(false);
  const isStoppingRecordingRef = useRef(false);
  const recordingStartTsRef = useRef(0);

  const previewLayoutRef = useRef<PreviewBounds>({ width: 0, height: 0 });
  const topBarHeightRef = useRef(topBarHeight);
  const bottomPanelHeightRef = useRef(bottomPanelHeight);
  const mirrorIlluminatedRef = useRef(false);

  const recordingIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const focusRetriggerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const focusResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const focusIdleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const feedbackDismissTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const captureModeSwitchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cameraZoom = useSharedValue(0);
  const gestureStartZoom = useSharedValue(0);
  const lastReportedZoom = useSharedValue(0);
  const focusRingX = useSharedValue(0);
  const focusRingY = useSharedValue(0);
  const focusRingOpacity = useSharedValue(0);
  const focusRingScale = useSharedValue(1.25);
  const recordingDotOpacity = useSharedValue(1);

  const isMirrorMode = cameraMode === 'mirror';
  const mirrorIlluminated = isMirrorMode && mirrorLightEnabled;
  const canSwitchMode = canSwitchCameraOrCaptureMode({
    isRecording,
    isCapturingPhoto,
  });

  const micPolicy = useMemo(
    () => resolveMicrophoneRecordingPolicy(micPermission, userMuted),
    [micPermission, userMuted],
  );

  micPermissionRef.current = micPermission;
  mirrorIlluminatedRef.current = mirrorIlluminated;
  topBarHeightRef.current = topBarHeight;
  bottomPanelHeightRef.current = bottomPanelHeight;

  const clearRecordingTimer = useCallback(() => {
    if (recordingIntervalRef.current) {
      clearInterval(recordingIntervalRef.current);
      recordingIntervalRef.current = null;
    }
  }, []);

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

  const clearFeedbackTimer = useCallback(() => {
    if (feedbackDismissTimerRef.current) {
      clearTimeout(feedbackDismissTimerRef.current);
      feedbackDismissTimerRef.current = null;
    }
  }, []);

  const clearCaptureSwitchTimer = useCallback(() => {
    if (captureModeSwitchTimerRef.current) {
      clearTimeout(captureModeSwitchTimerRef.current);
      captureModeSwitchTimerRef.current = null;
    }
  }, []);

  const showFeedback = useCallback(
    (banner: FeedbackBanner, autoDismissMs?: number) => {
      clearFeedbackTimer();
      setFeedbackBanner(banner);
      if (autoDismissMs && autoDismissMs > 0) {
        feedbackDismissTimerRef.current = setTimeout(() => {
          if (isMountedRef.current) {
            setFeedbackBanner(null);
          }
        }, autoDismissMs);
      }
    },
    [clearFeedbackTimer],
  );

  useEffect(() => {
    if (!permission?.granted) {
      void requestPermission();
    }
  }, [permission, requestPermission]);

  const syncScreenBrightness = useCallback(async (illuminate: boolean) => {
    const operation = brightnessOperation.current + 1;
    brightnessOperation.current = operation;

    try {
      if (originalBrightness.current === null) {
        originalBrightness.current = await Brightness.getBrightnessAsync();
      }
      if (operation !== brightnessOperation.current) {
        return;
      }

      await Brightness.setBrightnessAsync(
        illuminate ? 1 : originalBrightness.current,
      );
      if (operation === brightnessOperation.current && isMountedRef.current) {
        setScreenLightError(null);
      }
    } catch {
      if (operation === brightnessOperation.current && isMountedRef.current) {
        setScreenLightError('无法调整屏幕亮度，请使用系统亮度控制。');
      }
    }
  }, []);

  useEffect(() => {
    void syncScreenBrightness(isMirrorMode && mirrorLightEnabled);
  }, [isMirrorMode, mirrorLightEnabled, syncScreenBrightness]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      void syncScreenBrightness(
        state === 'active' && isMirrorMode && mirrorLightEnabled,
      );
      if (state !== 'active' && isRecordingRef.current && !isStoppingRecordingRef.current) {
        isStoppingRecordingRef.current = true;
        try {
          cameraRef.current?.stopRecording();
        } catch {
          // 忽略后台切出时的停止异常
        }
      }
    });
    return () => subscription.remove();
  }, [isMirrorMode, mirrorLightEnabled, syncScreenBrightness]);

  useEffect(() => {
    if (isRecording) {
      recordingDotOpacity.value = withRepeat(
        withSequence(
          withTiming(0.25, { duration: 480 }),
          withTiming(1, { duration: 480 }),
        ),
        -1,
        false,
      );
    } else {
      recordingDotOpacity.value = withTiming(1, { duration: 150 });
    }
  }, [isRecording, recordingDotOpacity]);

  useEffect(
    () => () => {
      isMountedRef.current = false;
      clearRecordingTimer();
      clearFocusTimers();
      clearFeedbackTimer();
      clearCaptureSwitchTimer();
      if (isRecordingRef.current) {
        isRecordingRef.current = false;
        try {
          cameraRef.current?.stopRecording();
        } catch {
          // 忽略卸载期间的原生清理异常
        }
      }
      brightnessOperation.current += 1;
      if (originalBrightness.current !== null) {
        void Brightness.setBrightnessAsync(originalBrightness.current);
      }
    },
    [clearCaptureSwitchTimer, clearFeedbackTimer, clearFocusTimers, clearRecordingTimer],
  );

  const resetFocusState = useCallback(() => {
    clearFocusTimers();
    autofocusRef.current = 'off';
    setAutofocus('off');
    setFocusStatus('auto');
    setFocusPoint(null);
    focusRingOpacity.value = 0;
  }, [clearFocusTimers, focusRingOpacity]);

  const handleModeChange = useCallback(
    (mode: LensMode) => {
      if (mode === cameraMode || !canSwitchMode) {
        return;
      }

      userPickedLensRef.current = true;
      resetFocusState();
      setTorchActive(false);
      setCameraReady(false);
      setCameraError(null);
      setCameraMode(mode);
      cameraZoom.value = 0;
      gestureStartZoom.value = 0;
      lastReportedZoom.value = 0;
      setZoom(0);
    },
    [
      cameraMode,
      cameraZoom,
      canSwitchMode,
      gestureStartZoom,
      lastReportedZoom,
      resetFocusState,
    ],
  );

  const handleCaptureModeChange = useCallback(
    (nextMode: CaptureMode) => {
      if (nextMode === captureMode || !canSwitchMode) {
        return;
      }

      clearCaptureSwitchTimer();
      setCameraError(null);
      setCaptureMode(nextMode);
      setIsSwitchingCaptureMode(true);
      captureModeSwitchTimerRef.current = setTimeout(() => {
        if (isMountedRef.current) {
          setIsSwitchingCaptureMode(false);
        }
      }, 240);

      void triggerSelectionHaptic();

      if (
        nextMode === 'video' &&
        !userMuted &&
        !hasPromptedMicRef.current &&
        micPermissionRef.current &&
        !micPermissionRef.current.granted &&
        micPermissionRef.current.canAskAgain
      ) {
        hasPromptedMicRef.current = true;
        void requestMicPermission();
      }
    },
    [canSwitchMode, captureMode, clearCaptureSwitchTimer, requestMicPermission, userMuted],
  );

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
      cameraReady,
      clearFocusTimers,
      focusRingOpacity,
      focusRingScale,
      focusRingX,
      focusRingY,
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

  const animatedRecordingDotStyle = useAnimatedStyle(() => ({
    opacity: recordingDotOpacity.value,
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

  const handleCameraReady = useCallback(() => {
    setCameraError(null);
    setCameraReady(true);
  }, []);

  const handleCameraError = useCallback((event: { message: string }) => {
    setCameraReady(false);
    setTorchActive(false);
    setCameraError(event.message || '相机启动失败');
  }, []);

  // Mac 运行环境检测完成后，若用户尚未手动选择镜头则自动降级至前置补光镜，避免强开后置 torch
  useEffect(() => {
    if (
      layout.formFactor === 'mac' &&
      !userPickedLensRef.current &&
      !isRecordingRef.current &&
      !isCapturingPhoto
    ) {
      setMacFallbackNotice(
        'Mac 通常无后置闪光灯，已优先使用前置补光镜/预览（如设备有摄像头）',
      );
      if (cameraMode !== 'mirror') {
        resetFocusState();
        setTorchActive(false);
        setRearTorchEnabled(false);
        setCameraReady(false);
        setCameraError(null);
        setCameraMode('mirror');
      }
    }
  }, [cameraMode, isCapturingPhoto, layout.formFactor, resetFocusState]);

  // 相机就绪或切换拍照/录像模式后延迟同步 torch（解决 expo-camera 首次及会话重配后 enableTorch 不生效）
  useEffect(() => {
    if (
      isMirrorMode ||
      !cameraReady ||
      !rearTorchEnabled ||
      (layout.formFactor === 'mac' && !userPickedLensRef.current)
    ) {
      if (cameraReady) {
        setTorchActive(false);
      }
      return;
    }

    setTorchActive(false);
    const timer = setTimeout(() => setTorchActive(true), 100);
    return () => clearTimeout(timer);
  }, [cameraReady, captureMode, isMirrorMode, layout.formFactor, rearTorchEnabled]);

  const persistAndShowCapture = useCallback(
    async (uri: string, kind: CaptureKind, durationSec?: number, muted?: boolean) => {
      showFeedback({
        kind: 'saving',
        message: kind === 'photo' ? '正在保存照片到相册…' : '正在保存视频到相册…',
      });

      const saved = await saveCaptureToLibrary(uri);
      if (!isMountedRef.current) {
        return;
      }

      if (saved.ok) {
        const entry: SavedCaptureFeedback = {
          kind,
          uri,
          assetId: saved.assetId,
          savedAt: Date.now(),
          durationSec,
          muted,
          label: formatCaptureSuccessLabel(kind, durationSec, muted),
        };
        setLastCapture(entry);
        showFeedback({ kind: 'saved', capture: entry }, 4500);
        void triggerNotificationHaptic(Haptics.NotificationFeedbackType.Success);
        return;
      }

      if (saved.reason === 'web_unsupported') {
        const entry: SavedCaptureFeedback = {
          kind,
          uri,
          savedAt: Date.now(),
          durationSec,
          muted,
          label: saved.message,
        };
        setLastCapture(entry);
        showFeedback({ kind: 'saved', capture: entry }, 4500);
        return;
      }

      showFeedback(
        {
          kind: 'error',
          message: saved.message,
          showSettingsButton:
            saved.reason === 'permission_denied' && saved.canAskAgain === false,
        },
        7000,
      );
      void triggerNotificationHaptic(Haptics.NotificationFeedbackType.Error);
    },
    [showFeedback],
  );

  const handleTakePhoto = useCallback(async () => {
    if (
      !cameraReady ||
      isSwitchingCaptureMode ||
      isCapturingPhoto ||
      isRecordingRef.current ||
      !cameraRef.current
    ) {
      return;
    }

    setIsCapturingPhoto(true);
    setCameraError(null);
    void triggerImpactHaptic(Haptics.ImpactFeedbackStyle.Medium);

    try {
      const photo = await cameraRef.current.takePictureAsync({
        quality: 0.92,
        skipProcessing: false,
      });

      if (!isMountedRef.current) {
        return;
      }

      if (!photo?.uri) {
        showFeedback({ kind: 'error', message: '未能获取拍摄照片，请重试。' }, 5000);
        void triggerNotificationHaptic(Haptics.NotificationFeedbackType.Error);
        return;
      }

      await persistAndShowCapture(photo.uri, 'photo');
    } catch (error) {
      if (!isMountedRef.current) {
        return;
      }
      showFeedback(
        {
          kind: 'error',
          message: classifyCaptureError(error, '拍照失败'),
        },
        6000,
      );
      void triggerNotificationHaptic(Haptics.NotificationFeedbackType.Error);
    } finally {
      if (isMountedRef.current) {
        setIsCapturingPhoto(false);
      }
    }
  }, [
    cameraReady,
    isCapturingPhoto,
    isSwitchingCaptureMode,
    persistAndShowCapture,
    showFeedback,
  ]);

  const handleStopRecording = useCallback(() => {
    if (!isRecordingRef.current || isStoppingRecordingRef.current) {
      return;
    }

    isStoppingRecordingRef.current = true;
    void triggerImpactHaptic(Haptics.ImpactFeedbackStyle.Medium);
    try {
      cameraRef.current?.stopRecording();
    } catch (error) {
      isStoppingRecordingRef.current = false;
      showFeedback(
        {
          kind: 'error',
          message: classifyCaptureError(error, '停止录像失败'),
        },
        5000,
      );
    }
  }, [showFeedback]);

  const handleStartRecording = useCallback(async () => {
    if (
      !cameraReady ||
      isSwitchingCaptureMode ||
      isCapturingPhoto ||
      isRecordingRef.current ||
      isStartingRecordingRef.current ||
      !cameraRef.current
    ) {
      return;
    }

    if (Platform.OS === 'web') {
      showFeedback(
        {
          kind: 'error',
          message: 'Web 端不支持视频录像，请在 iOS 或 Android 真机上使用。',
        },
        5000,
      );
      return;
    }

    isStartingRecordingRef.current = true;
    setCameraError(null);

    let effectiveMicGranted = micPermissionRef.current?.granted ?? false;
    let micCanAskAgain = micPermissionRef.current?.canAskAgain ?? true;

    if (!userMuted && !effectiveMicGranted && micCanAskAgain && !hasPromptedMicRef.current) {
      hasPromptedMicRef.current = true;
      try {
        const nextMicPerm = await requestMicPermission();
        if (!isMountedRef.current) {
          isStartingRecordingRef.current = false;
          return;
        }
        effectiveMicGranted = nextMicPerm.granted;
        micCanAskAgain = nextMicPerm.canAskAgain;

        if (nextMicPerm.granted) {
          // 等待 React 将 mute=false 同步到原生会话音频输入
          await delay(180);
          if (!isMountedRef.current) {
            isStartingRecordingRef.current = false;
            return;
          }
        }
      } catch {
        effectiveMicGranted = false;
      }
    }

    const recordedMuted = userMuted || !effectiveMicGranted;
    if (!userMuted && !effectiveMicGranted) {
      showFeedback(
        {
          kind: 'error',
          message: micCanAskAgain
            ? '未授权麦克风，已自动切换为静音录像。'
            : '麦克风权限已关闭，当前为静音录像，可前往设置开启。',
          showSettingsButton: !micCanAskAgain,
        },
        4500,
      );
    }

    const cameraInstance = cameraRef.current;
    if (!cameraInstance) {
      isStartingRecordingRef.current = false;
      return;
    }

    isRecordingRef.current = true;
    isStoppingRecordingRef.current = false;
    recordingStartTsRef.current = Date.now();
    setIsRecording(true);
    setRecordingSeconds(0);
    clearRecordingTimer();
    recordingIntervalRef.current = setInterval(() => {
      if (!isMountedRef.current || !isRecordingRef.current) {
        return;
      }
      const nextSeconds = Math.floor((Date.now() - recordingStartTsRef.current) / 1000);
      setRecordingSeconds((prev) => (prev === nextSeconds ? prev : nextSeconds));
    }, 250);

    void triggerImpactHaptic(Haptics.ImpactFeedbackStyle.Heavy);
    isStartingRecordingRef.current = false;

    try {
      const result = await cameraInstance.recordAsync();
      const elapsedSeconds = Math.max(
        1,
        Math.round((Date.now() - recordingStartTsRef.current) / 1000),
      );
      clearRecordingTimer();
      isRecordingRef.current = false;
      isStoppingRecordingRef.current = false;

      if (!isMountedRef.current) {
        return;
      }

      setIsRecording(false);
      setRecordingSeconds(0);

      if (!result?.uri) {
        showFeedback(
          { kind: 'error', message: '录像未生成有效视频文件，请重试。' },
          5000,
        );
        void triggerNotificationHaptic(Haptics.NotificationFeedbackType.Error);
        return;
      }

      await persistAndShowCapture(result.uri, 'video', elapsedSeconds, recordedMuted);
    } catch (error) {
      clearRecordingTimer();
      isRecordingRef.current = false;
      isStoppingRecordingRef.current = false;

      if (!isMountedRef.current) {
        return;
      }

      setIsRecording(false);
      setRecordingSeconds(0);
      showFeedback(
        {
          kind: 'error',
          message: classifyCaptureError(error, '视频录像失败'),
        },
        6000,
      );
      void triggerNotificationHaptic(Haptics.NotificationFeedbackType.Error);
    }
  }, [
    cameraReady,
    clearRecordingTimer,
    isCapturingPhoto,
    isSwitchingCaptureMode,
    persistAndShowCapture,
    requestMicPermission,
    showFeedback,
    userMuted,
  ]);

  const handlePrimaryCapturePress = useCallback(() => {
    if (captureMode === 'picture') {
      void handleTakePhoto();
      return;
    }
    if (isRecording) {
      handleStopRecording();
    } else {
      void handleStartRecording();
    }
  }, [captureMode, handleStartRecording, handleStopRecording, handleTakePhoto, isRecording]);

  const handleMicTogglePress = useCallback(async () => {
    if (isRecording) {
      return;
    }

    if (micPermission?.granted) {
      setUserMuted((muted) => !muted);
      void triggerSelectionHaptic();
      return;
    }

    if (micPolicy.needsSettingsRedirect) {
      void Linking.openSettings();
      return;
    }

    hasPromptedMicRef.current = true;
    const result = await requestMicPermission();
    if (!isMountedRef.current) {
      return;
    }
    if (result.granted) {
      setUserMuted(false);
      void triggerSelectionHaptic();
    } else {
      showFeedback(
        {
          kind: 'error',
          message: result.canAskAgain
            ? '未授权麦克风，录像将自动静音。'
            : '麦克风权限已关闭，请前往系统设置开启以录制声音。',
          showSettingsButton: !result.canAskAgain,
        },
        6000,
      );
    }
  }, [
    isRecording,
    micPermission?.granted,
    micPolicy.needsSettingsRedirect,
    requestMicPermission,
    showFeedback,
  ]);

  const handleBackPress = useCallback(() => {
    if (isRecordingRef.current && !isStoppingRecordingRef.current) {
      isStoppingRecordingRef.current = true;
      try {
        cameraRef.current?.stopRecording();
      } catch {
        // 忽略返回时的原生停止异常
      }
    }
    router.back();
  }, [router]);

  const handlePreviewLayout = useCallback((event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    previewLayoutRef.current = { width, height };
  }, []);

  const handleTopBarLayout = useCallback((event: LayoutChangeEvent) => {
    const nextHeight = Math.round(event.nativeEvent.layout.height);
    if (nextHeight > 0) {
      setTopBarHeight((prev) => (Math.abs(prev - nextHeight) >= 2 ? nextHeight : prev));
    }
  }, []);

  const handleBottomPanelLayout = useCallback((event: LayoutChangeEvent) => {
    const nextHeight = Math.round(event.nativeEvent.layout.height);
    if (nextHeight > 0) {
      setBottomPanelHeight((prev) =>
        Math.abs(prev - nextHeight) >= 2 ? nextHeight : prev,
      );
    }
  }, []);

  if (!permission) {
    return (
      <View style={styles.centered}>
        <ActivityIndicator color={AppTheme.accent} />
      </View>
    );
  }

  if (!permission.granted) {
    return (
      <View style={styles.centered}>
        <Stack.Screen options={{ title: '手电筒相机', headerShown: false }} />
        <Ionicons name="camera-outline" size={48} color={AppTheme.textSecondary} />
        <Text style={styles.permissionTitle}>需要相机权限</Text>
        <Text style={styles.permissionText}>
          手电筒相机与化妆镜模式需要访问摄像头，用于照明预览、拍照与录像。
        </Text>
        <View style={styles.permissionButton}>
          <PrimaryButton
            label={permission.canAskAgain ? '授权相机' : '打开系统设置'}
            onPress={
              permission.canAskAgain ? requestPermission : () => Linking.openSettings()
            }
          />
        </View>
        <Pressable
          style={({ pressed }) => [styles.secondaryButton, pressed && styles.pressed]}
          accessibilityRole="button"
          hitSlop={computeMinTouchHitSlop(34)}
          onPress={() => router.back()}>
          <Text style={styles.secondaryButtonText}>返回</Text>
        </Pressable>
      </View>
    );
  }

  const lightEnabled = isMirrorMode ? mirrorLightEnabled : rearTorchEnabled;
  const focusLabel = formatFocusStatusLabel(focusStatus);
  const shutterDisabled =
    !cameraReady || isSwitchingCaptureMode || (captureMode === 'picture' && isCapturingPhoto);
  const mirrorFrameTop = Math.max(insets.top + 60, topBarHeight + 8);
  const mirrorFrameBottom = bottomPanelHeight + 12;

  return (
    <View style={[styles.root, mirrorIlluminated && styles.mirrorLightRoot]}>
      <Stack.Screen
        options={{ title: isMirrorMode ? '化妆镜' : '手电筒相机', headerShown: false }}
      />
      <View style={[styles.cameraContainer, mirrorIlluminated && styles.mirrorLightRoot]}>
        <GestureDetector gesture={previewGesture}>
          <View
            onLayout={handlePreviewLayout}
            style={[
              StyleSheet.absoluteFill,
              mirrorIlluminated && {
                top: mirrorFrameTop,
                right: 22,
                bottom: mirrorFrameBottom,
                left: 22,
                borderRadius: 28,
                overflow: 'hidden',
              },
            ]}>
            <AnimatedCameraView
              ref={cameraRef}
              key={cameraMode}
              style={StyleSheet.absoluteFill}
              facing={isMirrorMode ? 'front' : 'back'}
              mode={captureMode}
              mirror={isMirrorMode}
              mute={micPolicy.mute}
              autofocus={autofocus}
              enableTorch={!isMirrorMode && torchActive}
              animatedProps={animatedCameraProps}
              onCameraReady={handleCameraReady}
              onMountError={handleCameraError}
            />

            {/* 后置默认空闲时的微弱中心取景参考框；点击屏幕对焦后由黄色对焦框接管 */}
            {!isMirrorMode && !focusPoint ? (
              <View style={[styles.idleFocusRing, styles.idleFocusRingCenter]} pointerEvents="none">
                <View style={styles.idleCornerTL} />
                <View style={styles.idleCornerTR} />
                <View style={styles.idleCornerBL} />
                <View style={styles.idleCornerBR} />
              </View>
            ) : null}

            {/* 点按屏幕对焦黄色动态对焦框 */}
            <Animated.View
              pointerEvents="none"
              style={[styles.tapFocusReticle, animatedFocusReticleStyle]}>
              <View style={styles.focusCornerTL} />
              <View style={styles.focusCornerTR} />
              <View style={styles.focusCornerBL} />
              <View style={styles.focusCornerBR} />
              <View style={styles.focusCenterDot} />
              <View style={styles.focusBadgeTag}>
                <Text style={styles.focusBadgeText}>
                  {focusStatus === 'focusing' ? 'AF' : '已对焦'}
                </Text>
              </View>
            </Animated.View>
          </View>
        </GestureDetector>

        {/* 顶部栏：返回、标题/录像实时计时胶囊、麦克风开关与变焦比例 */}
        <View
          onLayout={handleTopBarLayout}
          style={[styles.topBar, { paddingTop: insets.top + 4 }]}
          pointerEvents="box-none">
          <Pressable
            accessibilityLabel="返回"
            accessibilityRole="button"
            style={({ pressed }) => [styles.backButton, pressed && styles.pressed]}
            onPress={handleBackPress}
            hitSlop={8}>
            <Ionicons name="chevron-back" size={24} color="#fff" />
          </Pressable>

          {isRecording ? (
            <View style={styles.recordingBadge} accessibilityLiveRegion="polite">
              <Animated.View style={[styles.recordingDot, animatedRecordingDotStyle]} />
              <Text style={styles.recordingLabel}>REC</Text>
              <Text style={styles.recordingTimer}>
                {formatRecordingDuration(recordingSeconds)}
              </Text>
              {micPolicy.mute ? <Text style={styles.recordingMuteTag}>静音</Text> : null}
            </View>
          ) : (
            <Text
              style={[styles.topTitle, mirrorIlluminated && styles.mirrorLightText]}
              numberOfLines={1}>
              {isMirrorMode ? '化妆镜' : '手电筒相机'}
            </Text>
          )}

          <View style={styles.topRightGroup} pointerEvents="box-none">
            {captureMode === 'video' ? (
              <Pressable
                accessibilityLabel={
                  micPolicy.mute ? '开启录像声音或授权麦克风' : '静音录像'
                }
                accessibilityRole="button"
                disabled={isRecording}
                hitSlop={TOP_PILL_HIT_SLOP}
                onPress={() => void handleMicTogglePress()}
                style={({ pressed }) => [
                  styles.topPillButton,
                  micPolicy.mute && styles.topPillButtonWarn,
                  isRecording && styles.disabledControl,
                  pressed && !isRecording && styles.pressed,
                ]}>
                <Ionicons
                  name={micPolicy.mute ? 'mic-off' : 'mic'}
                  size={15}
                  color={micPolicy.mute ? AppTheme.accentWarm : '#fff'}
                />
              </Pressable>
            ) : null}

            <View style={styles.zoomBadge}>
              <Text style={styles.zoomText}>{Math.round(zoom * 100)}%</Text>
            </View>
          </View>
        </View>

        {/* 悬浮反馈胶囊：保存中 / 最新拍照录像缩略图 / 可执行错误与设置跳转 */}
        {feedbackBanner ? (
          <View
            style={[
              styles.feedbackWrapper,
              { bottom: bottomPanelHeight + (layout.isWide ? 26 : 10) },
            ]}
            pointerEvents="box-none">
            <View
              style={[
                styles.feedbackPill,
                feedbackBanner.kind === 'error' && styles.feedbackPillError,
                mirrorIlluminated &&
                  feedbackBanner.kind !== 'error' &&
                  styles.feedbackPillMirror,
              ]}>
              {feedbackBanner.kind === 'saving' ? (
                <>
                  <ActivityIndicator size="small" color={AppTheme.accent} />
                  <Text
                    style={[
                      styles.feedbackText,
                      mirrorIlluminated && styles.mirrorLightText,
                    ]}
                    numberOfLines={2}>
                    {feedbackBanner.message}
                  </Text>
                </>
              ) : feedbackBanner.kind === 'saved' ? (
                <>
                  {feedbackBanner.capture.kind === 'photo' ? (
                    <Image
                      source={{ uri: feedbackBanner.capture.uri }}
                      style={styles.feedbackThumb}
                      contentFit="cover"
                    />
                  ) : (
                    <View style={styles.feedbackVideoThumb}>
                      <Ionicons name="videocam" size={16} color="#fff" />
                      {typeof feedbackBanner.capture.durationSec === 'number' ? (
                        <Text style={styles.feedbackVideoDuration}>
                          {formatRecordingDuration(feedbackBanner.capture.durationSec)}
                        </Text>
                      ) : null}
                    </View>
                  )}
                  <View style={styles.feedbackBody}>
                    <View style={styles.feedbackTitleRow}>
                      <Ionicons
                        name="checkmark-circle"
                        size={14}
                        color={AppTheme.success}
                      />
                      <Text
                        style={[
                          styles.feedbackText,
                          mirrorIlluminated && styles.mirrorLightText,
                        ]}
                        numberOfLines={2}>
                        {feedbackBanner.capture.label}
                      </Text>
                    </View>
                  </View>
                  <Pressable
                    accessibilityLabel="关闭提示"
                    accessibilityRole="button"
                    hitSlop={8}
                    style={({ pressed }) => [pressed && styles.pressed]}
                    onPress={() => {
                      clearFeedbackTimer();
                      setFeedbackBanner(null);
                    }}>
                    <Ionicons
                      name="close"
                      size={16}
                      color={mirrorIlluminated ? '#5F6570' : AppTheme.textSecondary}
                    />
                  </Pressable>
                </>
              ) : (
                <>
                  <Ionicons name="alert-circle" size={18} color={AppTheme.danger} />
                  <Text style={styles.feedbackErrorText} numberOfLines={2}>
                    {feedbackBanner.message}
                  </Text>
                  {feedbackBanner.showSettingsButton ? (
                    <Pressable
                      accessibilityLabel="前往系统设置"
                      accessibilityRole="button"
                      hitSlop={SETTINGS_CHIP_HIT_SLOP}
                      style={({ pressed }) => [styles.settingsChip, pressed && styles.pressed]}
                      onPress={() => void Linking.openSettings()}>
                      <Text style={styles.settingsChipText}>去设置</Text>
                    </Pressable>
                  ) : null}
                  <Pressable
                    accessibilityLabel="关闭错误提示"
                    accessibilityRole="button"
                    hitSlop={8}
                    style={({ pressed }) => [pressed && styles.pressed]}
                    onPress={() => {
                      clearFeedbackTimer();
                      setFeedbackBanner(null);
                    }}>
                    <Ionicons name="close" size={16} color="#F3D6D6" />
                  </Pressable>
                </>
              )}
            </View>
          </View>
        ) : null}

        {/* 底部控制面板 */}
        <View
          pointerEvents="box-none"
          style={[
            styles.bottomPanelHost,
            layout.isWide && styles.bottomPanelHostWide,
          ]}>
        <View
          onLayout={handleBottomPanelLayout}
          style={[
            styles.bottomPanel,
            layout.isWide && styles.bottomPanelWide,
            mirrorIlluminated && styles.mirrorLightPanel,
            { paddingBottom: layout.isWide ? 18 : insets.bottom + 18 },
          ]}>
          {macFallbackNotice ? (
            <View
              style={[
                styles.macNoticeBanner,
                mirrorIlluminated && styles.macNoticeBannerMirror,
              ]}>
              <Ionicons
                name="laptop-outline"
                size={14}
                color={mirrorIlluminated ? '#334155' : AppTheme.accent}
              />
              <Text
                style={[
                  styles.macNoticeText,
                  mirrorIlluminated && styles.mirrorLightHint,
                ]}>
                {macFallbackNotice}
              </Text>
            </View>
          ) : null}
          {/* 镜头与补光场景切换：后置照明 / 前置化妆镜 */}
          <View
            style={[
              styles.modeSwitcher,
              mirrorIlluminated && styles.modeSwitcherMirror,
              !canSwitchMode && styles.disabledControl,
            ]}>
            <Pressable
              accessibilityLabel="后置照明"
              accessibilityRole="button"
              accessibilityState={{ selected: !isMirrorMode, disabled: !canSwitchMode }}
              disabled={!canSwitchMode}
              onPress={() => handleModeChange('rear')}
              style={({ pressed }) => [
                styles.modeOption,
                !isMirrorMode && styles.modeOptionActive,
                pressed && canSwitchMode && styles.pressed,
              ]}>
              <Ionicons
                name="flashlight-outline"
                size={15}
                color={!isMirrorMode ? '#fff' : mirrorIlluminated ? '#5F6570' : AppTheme.textSecondary}
              />
              <Text
                style={[
                  styles.modeText,
                  mirrorIlluminated && styles.mirrorLightHint,
                  !isMirrorMode && styles.modeTextActive,
                ]}>
                后置照明
              </Text>
            </Pressable>
            <Pressable
              accessibilityLabel="前置化妆镜"
              accessibilityRole="button"
              accessibilityState={{ selected: isMirrorMode, disabled: !canSwitchMode }}
              disabled={!canSwitchMode}
              onPress={() => handleModeChange('mirror')}
              style={({ pressed }) => [
                styles.modeOption,
                isMirrorMode && styles.modeOptionActive,
                pressed && canSwitchMode && styles.pressed,
              ]}>
              <Ionicons
                name="person-outline"
                size={15}
                color={isMirrorMode ? '#fff' : mirrorIlluminated ? '#5F6570' : AppTheme.textSecondary}
              />
              <Text
                style={[
                  styles.modeText,
                  mirrorIlluminated && styles.mirrorLightHint,
                  isMirrorMode && styles.modeTextActive,
                ]}>
                前置化妆镜
              </Text>
            </Pressable>
          </View>

          {/* 拍摄模式切换：拍照 / 录像 */}
          <View style={styles.captureModeRow}>
            <View
              style={[
                styles.captureModePill,
                mirrorIlluminated && styles.captureModePillMirror,
                !canSwitchMode && styles.disabledControl,
              ]}>
              <Pressable
                accessibilityLabel="拍照模式"
                accessibilityRole="button"
                accessibilityState={{
                  selected: captureMode === 'picture',
                  disabled: !canSwitchMode,
                }}
                disabled={!canSwitchMode}
                onPress={() => handleCaptureModeChange('picture')}
                style={({ pressed }) => [
                  styles.captureModeOption,
                  captureMode === 'picture' && styles.captureModeOptionActive,
                  pressed && canSwitchMode && styles.pressed,
                ]}>
                <Ionicons
                  name="camera-outline"
                  size={14}
                  color={
                    captureMode === 'picture'
                      ? '#111318'
                      : mirrorIlluminated
                        ? '#5F6570'
                        : AppTheme.textSecondary
                  }
                />
                <Text
                  style={[
                    styles.captureModeText,
                    mirrorIlluminated && styles.mirrorLightHint,
                    captureMode === 'picture' && styles.captureModeTextActive,
                  ]}>
                  拍照
                </Text>
              </Pressable>
              <Pressable
                accessibilityLabel="录像模式"
                accessibilityRole="button"
                accessibilityState={{
                  selected: captureMode === 'video',
                  disabled: !canSwitchMode,
                }}
                disabled={!canSwitchMode}
                onPress={() => handleCaptureModeChange('video')}
                style={({ pressed }) => [
                  styles.captureModeOption,
                  captureMode === 'video' && styles.captureModeOptionVideoActive,
                  pressed && canSwitchMode && styles.pressed,
                ]}>
                <Ionicons
                  name="videocam-outline"
                  size={14}
                  color={
                    captureMode === 'video'
                      ? '#fff'
                      : mirrorIlluminated
                        ? '#5F6570'
                        : AppTheme.textSecondary
                  }
                />
                <Text
                  style={[
                    styles.captureModeText,
                    mirrorIlluminated && styles.mirrorLightHint,
                    captureMode === 'video' && styles.captureModeTextVideoActive,
                  ]}>
                  录像
                </Text>
              </Pressable>
            </View>
          </View>

          {/* 主操控行：最近拍摄缩略图 | 快门/录像按钮 | 照明开关 */}
          <View style={styles.shutterRow}>
            <View style={styles.sideSlot}>
              <Pressable
                accessibilityLabel={
                  lastCapture ? `查看最近保存：${lastCapture.label}` : '暂无最近拍摄'
                }
                accessibilityRole="button"
                disabled={!lastCapture}
                onPress={() => {
                  if (lastCapture) {
                    showFeedback({ kind: 'saved', capture: lastCapture }, 4000);
                  }
                }}
                style={({ pressed }) => [
                  styles.thumbSlotButton,
                  mirrorIlluminated && styles.sideButtonMirror,
                  !lastCapture && styles.thumbSlotEmpty,
                  pressed && Boolean(lastCapture) && styles.pressedScale,
                ]}>
                {lastCapture ? (
                  lastCapture.kind === 'photo' ? (
                    <Image
                      source={{ uri: lastCapture.uri }}
                      style={styles.thumbSlotImage}
                      contentFit="cover"
                    />
                  ) : (
                    <View style={styles.thumbSlotVideo}>
                      <Ionicons name="videocam" size={18} color="#fff" />
                      <Text style={styles.thumbSlotVideoTime}>
                        {formatRecordingDuration(lastCapture.durationSec ?? 0)}
                      </Text>
                    </View>
                  )
                ) : (
                  <Ionicons
                    name="images-outline"
                    size={20}
                    color={mirrorIlluminated ? '#9AA0AA' : AppTheme.textSecondary}
                  />
                )}
              </Pressable>
              <Text
                style={[styles.sideCaption, mirrorIlluminated && styles.mirrorLightHint]}
                numberOfLines={1}>
                {lastCapture
                  ? lastCapture.kind === 'photo'
                    ? '已存照片'
                    : '已存视频'
                  : '相册'}
              </Text>
            </View>

            <Pressable
              accessibilityLabel={
                captureMode === 'picture'
                  ? '拍照'
                  : isRecording
                    ? '停止录像'
                    : '开始录像'
              }
              accessibilityRole="button"
              accessibilityState={{ disabled: shutterDisabled }}
              disabled={shutterDisabled}
              onPress={handlePrimaryCapturePress}
              style={({ pressed }) => [
                styles.shutterOuter,
                mirrorIlluminated && styles.shutterOuterMirror,
                captureMode === 'video' && styles.shutterOuterVideo,
                shutterDisabled && styles.disabledControl,
                pressed && !shutterDisabled && styles.shutterPressed,
              ]}>
              {isCapturingPhoto ? (
                <ActivityIndicator
                  color={captureMode === 'video' ? '#fff' : '#111318'}
                />
              ) : captureMode === 'picture' ? (
                <View
                  style={[
                    styles.shutterInnerPhoto,
                    mirrorIlluminated && styles.shutterInnerPhotoMirror,
                  ]}
                />
              ) : isRecording ? (
                <View style={styles.shutterInnerStop} />
              ) : (
                <View style={styles.shutterInnerRecord} />
              )}
            </Pressable>

            <View style={styles.sideSlot}>
              <Pressable
                accessibilityLabel={
                  isMirrorMode
                    ? mirrorLightEnabled
                      ? '关闭屏幕补光'
                      : '开启屏幕补光'
                    : rearTorchEnabled
                      ? '关闭手电筒'
                      : '开启手电筒'
                }
                accessibilityRole="button"
                accessibilityState={{ selected: lightEnabled }}
                onPress={() => {
                  void triggerSelectionHaptic();
                  if (isMirrorMode) {
                    setMirrorLightEnabled((enabled) => !enabled);
                  } else {
                    setRearTorchEnabled((enabled) => !enabled);
                  }
                }}
                style={({ pressed }) => [
                  styles.lightToggleButton,
                  mirrorIlluminated && styles.sideButtonMirror,
                  lightEnabled && styles.lightToggleActive,
                  pressed && styles.pressedScale,
                ]}>
                <Ionicons
                  name={
                    isMirrorMode
                      ? lightEnabled
                        ? 'sunny'
                        : 'sunny-outline'
                      : lightEnabled
                        ? 'flashlight'
                        : 'flashlight-outline'
                  }
                  size={22}
                  color={
                    lightEnabled
                      ? '#111318'
                      : mirrorIlluminated
                        ? '#111318'
                        : '#fff'
                  }
                />
              </Pressable>
              <Text
                style={[styles.sideCaption, mirrorIlluminated && styles.mirrorLightHint]}
                numberOfLines={1}>
                {isMirrorMode
                  ? lightEnabled
                    ? '关闭补光'
                    : '开启补光'
                  : lightEnabled
                    ? '关闭照明'
                    : '开启照明'}
              </Text>
            </View>
          </View>

          {/* 状态栏与对焦/麦克风提示 */}
          <View style={styles.statusRow}>
            <View
              style={[
                styles.statusDot,
                isRecording
                  ? styles.statusDotRecording
                  : lightEnabled && styles.statusDotOn,
              ]}
            />
            <Text
              style={[styles.statusText, mirrorIlluminated && styles.mirrorLightText]}
              numberOfLines={1}>
              {cameraError
                ? '相机启动失败'
                : isRecording
                  ? `录像中 ${formatRecordingDuration(recordingSeconds)}`
                  : isMirrorMode
                    ? mirrorLightEnabled
                      ? '补光已开'
                      : '补光已关'
                    : rearTorchEnabled
                      ? '手电筒已开'
                      : '手电筒已关'}
            </Text>
            <View
              style={[
                styles.focusPill,
                focusStatus === 'focusing' && styles.focusPillActive,
                mirrorIlluminated && styles.focusPillMirror,
              ]}>
              <Text
                style={[
                  styles.focusPillText,
                  focusStatus === 'focusing' && styles.focusPillTextActive,
                  mirrorIlluminated && styles.mirrorLightText,
                ]}>
                {focusLabel}
              </Text>
            </View>
            <Text
              style={[styles.hintText, mirrorIlluminated && styles.mirrorLightHint]}
              numberOfLines={1}>
              点按对焦 · 双指缩放
            </Text>
          </View>

          {captureMode === 'video' && micPolicy.statusNote ? (
            <View style={styles.micNoteRow}>
              <Text
                style={[styles.platformNote, mirrorIlluminated && styles.mirrorLightHint]}
                numberOfLines={1}>
                {micPolicy.statusNote}
              </Text>
              {micPolicy.needsSettingsRedirect ? (
                <Pressable
                  accessibilityLabel="打开设置开启麦克风"
                  accessibilityRole="button"
                  hitSlop={INLINE_LINK_HIT_SLOP}
                  style={({ pressed }) => [styles.inlineLinkBtn, pressed && styles.pressed]}
                  onPress={() => void Linking.openSettings()}>
                  <Text style={styles.inlineLinkText}>去设置</Text>
                  <Ionicons name="chevron-forward" size={12} color={AppTheme.accent} />
                </Pressable>
              ) : null}
            </View>
          ) : null}

          {cameraError ? <Text style={styles.errorText}>{cameraError}</Text> : null}
          {screenLightError && isMirrorMode ? (
            <Text style={styles.errorText}>{screenLightError}</Text>
          ) : null}
        </View>
        </View>
      </View>
    </View>
  );
}

const cornerBase = {
  position: 'absolute' as const,
  width: 16,
  height: 16,
  borderColor: AppTheme.accentWarm,
};

const idleCornerBase = {
  position: 'absolute' as const,
  width: 14,
  height: 14,
  borderColor: 'rgba(255,179,71,0.55)',
};

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#000',
  },
  mirrorLightRoot: {
    backgroundColor: '#fff',
  },
  cameraContainer: {
    flex: 1,
    backgroundColor: '#000',
  },
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
    paddingHorizontal: 32,
    backgroundColor: AppTheme.background,
  },
  permissionTitle: {
    color: AppTheme.textPrimary,
    fontSize: 20,
    fontWeight: '700',
    marginTop: 8,
  },
  permissionText: {
    color: AppTheme.textSecondary,
    fontSize: 14,
    textAlign: 'center',
    lineHeight: 20,
  },
  permissionButton: {
    marginTop: 8,
    alignSelf: 'stretch',
    width: '100%',
    maxWidth: 320,
  },
  secondaryButton: {
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  secondaryButtonText: {
    color: AppTheme.textSecondary,
    fontSize: 14,
  },
  idleFocusRing: {
    position: 'absolute',
    width: 68,
    height: 68,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.22)',
    borderRadius: 6,
  },
  idleFocusRingCenter: {
    top: '40%',
    left: '50%',
    marginLeft: -34,
    marginTop: -34,
  },
  idleCornerTL: {
    ...idleCornerBase,
    top: -1,
    left: -1,
    borderTopWidth: 2,
    borderLeftWidth: 2,
  },
  idleCornerTR: {
    ...idleCornerBase,
    top: -1,
    right: -1,
    borderTopWidth: 2,
    borderRightWidth: 2,
  },
  idleCornerBL: {
    ...idleCornerBase,
    bottom: -1,
    left: -1,
    borderBottomWidth: 2,
    borderLeftWidth: 2,
  },
  idleCornerBR: {
    ...idleCornerBase,
    bottom: -1,
    right: -1,
    borderBottomWidth: 2,
    borderRightWidth: 2,
  },
  tapFocusReticle: {
    position: 'absolute',
    top: 0,
    left: 0,
    width: FOCUS_RING_SIZE,
    height: FOCUS_RING_SIZE,
    borderWidth: 1.5,
    borderColor: 'rgba(255, 209, 92, 0.92)',
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255, 179, 71, 0.08)',
  },
  focusCornerTL: {
    ...cornerBase,
    top: -2,
    left: -2,
    borderTopWidth: 2.5,
    borderLeftWidth: 2.5,
    borderTopLeftRadius: 6,
  },
  focusCornerTR: {
    ...cornerBase,
    top: -2,
    right: -2,
    borderTopWidth: 2.5,
    borderRightWidth: 2.5,
    borderTopRightRadius: 6,
  },
  focusCornerBL: {
    ...cornerBase,
    bottom: -2,
    left: -2,
    borderBottomWidth: 2.5,
    borderLeftWidth: 2.5,
    borderBottomLeftRadius: 6,
  },
  focusCornerBR: {
    ...cornerBase,
    bottom: -2,
    right: -2,
    borderBottomWidth: 2.5,
    borderRightWidth: 2.5,
    borderBottomRightRadius: 6,
  },
  focusCenterDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: AppTheme.accentWarm,
  },
  focusBadgeTag: {
    position: 'absolute',
    bottom: -22,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    backgroundColor: 'rgba(0,0,0,0.62)',
  },
  focusBadgeText: {
    color: AppTheme.accentWarm,
    fontSize: 10,
    fontWeight: '700',
  },
  topBar: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingBottom: 6,
  },
  backButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: AppTheme.overlayButton,
  },
  topTitle: {
    color: '#fff',
    fontSize: 17,
    fontWeight: '600',
    flex: 1,
  },
  pressed: {
    opacity: DesignTokens.interactive.pressedOpacity,
  },
  pressedScale: {
    opacity: DesignTokens.interactive.pressedOpacity,
    transform: [{ scale: DesignTokens.interactive.pressedScale }],
  },
  recordingBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: DesignTokens.radius.sm,
    backgroundColor: 'rgba(185, 28, 28, 0.92)',
  },
  recordingDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: '#fff',
  },
  recordingLabel: {
    color: '#fff',
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.6,
  },
  recordingTimer: {
    color: '#fff',
    fontSize: 13,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  recordingMuteTag: {
    color: '#FDE68A',
    fontSize: 11,
    fontWeight: '700',
    marginLeft: 2,
  },
  topRightGroup: {
    marginLeft: 'auto',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  topPillButton: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: AppTheme.overlayButton,
  },
  topPillButtonWarn: {
    borderWidth: 1,
    borderColor: 'rgba(255,179,71,0.55)',
  },
  zoomBadge: {
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: DesignTokens.radius.sm,
    backgroundColor: AppTheme.overlayButton,
    borderWidth: 1,
    borderColor: DesignTokens.readOnly.hairlineBorder,
  },
  zoomText: {
    color: '#fff',
    fontSize: 12,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  feedbackWrapper: {
    position: 'absolute',
    left: 16,
    right: 16,
    alignItems: 'center',
  },
  feedbackPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    maxWidth: '100%',
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: 16,
    backgroundColor: 'rgba(20, 23, 31, 0.92)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.14)',
  },
  feedbackPillMirror: {
    backgroundColor: 'rgba(255, 255, 255, 0.96)',
    borderColor: 'rgba(17, 19, 24, 0.12)',
  },
  feedbackPillError: {
    backgroundColor: 'rgba(76, 22, 26, 0.95)',
    borderColor: 'rgba(255, 107, 107, 0.45)',
  },
  feedbackThumb: {
    width: 36,
    height: 36,
    borderRadius: 8,
    backgroundColor: '#242833',
  },
  feedbackVideoThumb: {
    width: 40,
    height: 36,
    borderRadius: 8,
    backgroundColor: '#242833',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 1,
  },
  feedbackVideoDuration: {
    color: '#fff',
    fontSize: 9,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  feedbackBody: {
    flexShrink: 1,
  },
  feedbackTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  feedbackText: {
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '600',
    flexShrink: 1,
  },
  feedbackErrorText: {
    color: '#FFE4E6',
    fontSize: 12,
    fontWeight: '600',
    flexShrink: 1,
  },
  settingsChip: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: DesignTokens.radius.pill,
    backgroundColor: 'rgba(255,255,255,0.18)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.28)',
  },
  settingsChipText: {
    color: '#fff',
    fontSize: 11,
    fontWeight: '700',
  },
  bottomPanelHost: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
  },
  bottomPanelHostWide: {
    paddingHorizontal: 16,
  },
  bottomPanel: {
    width: '100%',
    gap: 10,
    paddingHorizontal: 20,
    paddingTop: 14,
    backgroundColor: AppTheme.overlayScrim,
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
  },
  bottomPanelWide: {
    maxWidth: 520,
    alignSelf: 'center',
    borderRadius: 24,
    marginBottom: 16,
  },
  macNoticeBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 10,
    backgroundColor: 'rgba(56, 189, 248, 0.14)',
    borderWidth: 1,
    borderColor: 'rgba(56, 189, 248, 0.3)',
  },
  macNoticeBannerMirror: {
    backgroundColor: '#F1F5F9',
    borderColor: 'rgba(15, 23, 42, 0.14)',
  },
  macNoticeText: {
    flex: 1,
    color: AppTheme.textPrimary,
    fontSize: 11,
    lineHeight: 16,
  },
  mirrorLightPanel: {
    backgroundColor: '#fff',
  },
  mirrorLightText: {
    color: '#111318',
  },
  mirrorLightHint: {
    color: '#5F6570',
  },
  modeSwitcher: {
    flexDirection: 'row',
    gap: 6,
    padding: 4,
    borderRadius: 14,
    backgroundColor: 'rgba(36,40,51,0.92)',
  },
  modeSwitcherMirror: {
    backgroundColor: '#ECEFF4',
  },
  modeOption: {
    flex: 1,
    minHeight: 36,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    borderRadius: 10,
  },
  modeOptionActive: {
    backgroundColor: AppTheme.accent,
  },
  modeText: {
    color: AppTheme.textSecondary,
    fontSize: 13,
    fontWeight: '700',
  },
  modeTextActive: {
    color: '#fff',
  },
  captureModeRow: {
    alignItems: 'center',
  },
  captureModePill: {
    flexDirection: 'row',
    gap: 4,
    padding: 3,
    borderRadius: 18,
    backgroundColor: 'rgba(36,40,51,0.92)',
  },
  captureModePillMirror: {
    backgroundColor: '#ECEFF4',
  },
  captureModeOption: {
    minWidth: 82,
    height: 30,
    paddingHorizontal: 14,
    borderRadius: 15,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
  },
  captureModeOptionActive: {
    backgroundColor: AppTheme.accentWarm,
  },
  captureModeOptionVideoActive: {
    backgroundColor: '#DC2626',
  },
  captureModeText: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    fontWeight: '700',
  },
  captureModeTextActive: {
    color: '#111318',
  },
  captureModeTextVideoActive: {
    color: '#fff',
  },
  shutterRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  sideSlot: {
    width: 76,
    alignItems: 'center',
    gap: 5,
  },
  sideCaption: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontWeight: '600',
  },
  thumbSlotButton: {
    width: 48,
    height: 48,
    borderRadius: 14,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(36,40,51,0.92)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.16)',
  },
  thumbSlotEmpty: {
    opacity: 0.72,
  },
  thumbSlotImage: {
    width: '100%',
    height: '100%',
  },
  thumbSlotVideo: {
    width: '100%',
    height: '100%',
    backgroundColor: '#1E222E',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 1,
  },
  thumbSlotVideoTime: {
    color: '#fff',
    fontSize: 9,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  sideButtonMirror: {
    backgroundColor: '#ECEFF4',
    borderColor: 'rgba(17,19,24,0.12)',
  },
  shutterOuter: {
    width: 72,
    height: 72,
    borderRadius: 36,
    borderWidth: 4,
    borderColor: '#fff',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.14)',
  },
  shutterOuterMirror: {
    borderColor: '#111318',
    backgroundColor: 'rgba(17,19,24,0.08)',
  },
  shutterOuterVideo: {
    borderColor: '#FCA5A5',
  },
  shutterPressed: {
    transform: [{ scale: 0.94 }],
  },
  shutterInnerPhoto: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: '#fff',
  },
  shutterInnerPhotoMirror: {
    backgroundColor: '#111318',
  },
  shutterInnerRecord: {
    width: 54,
    height: 54,
    borderRadius: 27,
    backgroundColor: '#EF4444',
  },
  shutterInnerStop: {
    width: 28,
    height: 28,
    borderRadius: 7,
    backgroundColor: '#EF4444',
  },
  lightToggleButton: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(36,40,51,0.92)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.16)',
  },
  lightToggleActive: {
    backgroundColor: AppTheme.accentWarm,
    borderColor: AppTheme.accentWarm,
  },
  disabledControl: {
    opacity: 0.42,
  },
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  statusDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: AppTheme.textSecondary,
  },
  statusDotOn: {
    backgroundColor: AppTheme.accentWarm,
  },
  statusDotRecording: {
    backgroundColor: '#EF4444',
  },
  statusText: {
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '600',
  },
  focusPill: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: DesignTokens.radius.sm,
    backgroundColor: DesignTokens.readOnly.badgeNeutralBg,
    borderWidth: 1,
    borderColor: DesignTokens.readOnly.hairlineBorder,
  },
  focusPillMirror: {
    backgroundColor: '#ECEFF4',
    borderColor: 'rgba(17,19,24,0.1)',
  },
  focusPillActive: {
    backgroundColor: DesignTokens.readOnly.badgeWarmBg,
    borderColor: 'rgba(255, 179, 71, 0.24)',
  },
  focusPillText: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontWeight: '600',
  },
  focusPillTextActive: {
    color: AppTheme.accentWarm,
  },
  hintText: {
    flex: 1,
    textAlign: 'right',
    color: AppTheme.textSecondary,
    fontSize: 11,
  },
  micNoteRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  platformNote: {
    flex: 1,
    color: AppTheme.textSecondary,
    fontSize: 11,
    lineHeight: 16,
  },
  inlineLinkBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
  },
  inlineLinkText: {
    color: AppTheme.accent,
    fontSize: 11,
    fontWeight: '700',
  },
  errorText: {
    color: AppTheme.danger,
    fontSize: 12,
    lineHeight: 18,
  },
});
