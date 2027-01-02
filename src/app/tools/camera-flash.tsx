import {
  CameraView,
  useCameraPermissions,
  useMicrophonePermissions,
} from 'expo-camera';
import { Stack, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  type LayoutChangeEvent,
  Linking,
  Platform,
  StyleSheet,
  View,
} from 'react-native';
import { GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { CameraControlPanel } from '@/components/camera-flash/CameraControlPanel';
import {
  CameraFeedbackBanner,
  type FeedbackBanner,
} from '@/components/camera-flash/CameraFeedbackBanner';
import { CameraFocusReticle } from '@/components/camera-flash/CameraFocusReticle';
import { CameraPermissionView } from '@/components/camera-flash/CameraPermissionView';
import { CameraTopHud } from '@/components/camera-flash/CameraTopHud';
import { cameraFlashStyles as styles } from '@/components/camera-flash/cameraFlashStyles';
import { FloatingDebugOverlay } from '@/components/diagnostics/FloatingDebugOverlay';
import { safeNavigateBack } from '@/components/ScreenHeader';
import { AppTheme } from '@/constants/theme';
import { useResponsiveLayout } from '@/lib/responsive/useResponsiveLayout';
import {
  canSwitchCameraOrCaptureMode,
  type CaptureKind,
  type CaptureMode,
  classifyCaptureError,
  formatCaptureSuccessLabel,
  formatFocusStatusLabel,
  formatZoomBadgeLabel,
  isZoomModified,
  type LensMode,
  type PreviewBounds,
  resolveMicrophoneRecordingPolicy,
  type SavedCaptureFeedback,
} from '@/lib/camera-flash/cameraHelpers';
import {
  saveCaptureToLibrary,
  triggerImpactHaptic,
  triggerNotificationHaptic,
  triggerSelectionHaptic,
} from '@/lib/camera-flash/mediaLibrarySaver';
import { useCameraFocusAndZoom } from '@/lib/camera-flash/useCameraFocusAndZoom';
import { useMirrorScreenBrightness } from '@/lib/camera-flash/useMirrorScreenBrightness';

const AnimatedCameraView = Animated.createAnimatedComponent(CameraView);

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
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

  const [cameraError, setCameraError] = useState<string | null>(null);
  const [topBarHeight, setTopBarHeight] = useState(insets.top + 52);
  const [bottomPanelHeight, setBottomPanelHeight] = useState(insets.bottom + 248);

  const cameraRef = useRef<CameraView | null>(null);
  const isMountedRef = useRef(true);
  const hasPromptedMicRef = useRef(false);
  const micPermissionRef = useRef(micPermission);
  const isRecordingRef = useRef(false);
  const isStartingRecordingRef = useRef(false);
  const isStoppingRecordingRef = useRef(false);
  const recordingStartTsRef = useRef(0);

  const previewLayoutRef = useRef<PreviewBounds>({ width: 0, height: 0 });
  const topBarHeightRef = useRef(topBarHeight);
  const bottomPanelHeightRef = useRef(bottomPanelHeight);
  const mirrorIlluminatedRef = useRef(false);

  const recordingIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const feedbackDismissTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const captureModeSwitchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const recordingDotOpacity = useSharedValue(1);
  const {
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
  } = useCameraFocusAndZoom({
    cameraReady,
    isMountedRef,
    mirrorIlluminatedRef,
    topBarHeightRef,
    bottomPanelHeightRef,
    previewLayoutRef,
  });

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

  const handleAppInactive = useCallback(() => {
    if (isRecordingRef.current && !isStoppingRecordingRef.current) {
      isStoppingRecordingRef.current = true;
      try {
        cameraRef.current?.stopRecording();
      } catch {
        // 忽略后台切出时的停止异常
      }
    }
  }, []);

  const { screenLightError } = useMirrorScreenBrightness({
    shouldIlluminate: isMirrorMode && mirrorLightEnabled,
    onAppInactive: handleAppInactive,
  });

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
    },
    [clearCaptureSwitchTimer, clearFeedbackTimer, clearFocusTimers, clearRecordingTimer],
  );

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
      resetZoomImmediate();
    },
    [cameraMode, canSwitchMode, resetFocusState, resetZoomImmediate],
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

  const animatedRecordingDotStyle = useAnimatedStyle(() => ({
    opacity: recordingDotOpacity.value,
  }));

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

      const saved = await saveCaptureToLibrary(uri, classifyCaptureError);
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
        void triggerNotificationHaptic('success');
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
      void triggerNotificationHaptic('error');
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
    void triggerImpactHaptic('medium');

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
        void triggerNotificationHaptic('error');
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
      void triggerNotificationHaptic('error');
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
    void triggerImpactHaptic('medium');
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

    void triggerImpactHaptic('heavy');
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
        void triggerNotificationHaptic('error');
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
      void triggerNotificationHaptic('error');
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
    safeNavigateBack();
  }, []);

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

  const handleOpenSettings = useCallback(() => {
    void Linking.openSettings();
  }, []);

  const handleDismissFeedback = useCallback(() => {
    clearFeedbackTimer();
    setFeedbackBanner(null);
  }, [clearFeedbackTimer]);

  const handlePressLastCaptureOrCull = useCallback(() => {
    if (lastCapture) {
      showFeedback({ kind: 'saved', capture: lastCapture }, 4000);
    } else {
      void triggerSelectionHaptic();
      router.push('/tools/photo-cull');
    }
  }, [lastCapture, router, showFeedback]);

  const handleToggleLight = useCallback(() => {
    void triggerSelectionHaptic();
    if (isMirrorMode) {
      setMirrorLightEnabled((enabled) => !enabled);
    } else {
      setRearTorchEnabled((enabled) => !enabled);
    }
  }, [isMirrorMode]);

  if (!permission) {
    return (
      <View style={styles.centered}>
        <ActivityIndicator color={AppTheme.accent} />
      </View>
    );
  }

  if (!permission.granted) {
    return (
      <CameraPermissionView
        canAskAgain={permission.canAskAgain}
        onRequestPermission={() => void requestPermission()}
        onOpenSettings={handleOpenSettings}
        onBack={() => safeNavigateBack()}
      />
    );
  }

  const lightEnabled = isMirrorMode ? mirrorLightEnabled : rearTorchEnabled;
  const focusLabel = formatFocusStatusLabel(focusStatus);
  const zoomed = isZoomModified(zoom);
  const zoomBadgeLabel = formatZoomBadgeLabel(zoom);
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

            <CameraFocusReticle
              showIdleRing={!isMirrorMode && !focusPoint}
              focusStatus={focusStatus}
              animatedStyle={animatedFocusReticleStyle}
            />
          </View>
        </GestureDetector>

        <CameraTopHud
          topInset={insets.top}
          isMirrorMode={isMirrorMode}
          mirrorIlluminated={mirrorIlluminated}
          isRecording={isRecording}
          recordingSeconds={recordingSeconds}
          captureMode={captureMode}
          micMuted={micPolicy.mute}
          zoomed={zoomed}
          zoomBadgeLabel={zoomBadgeLabel}
          animatedRecordingDotStyle={animatedRecordingDotStyle}
          onLayout={handleTopBarLayout}
          onBackPress={handleBackPress}
          onMicTogglePress={() => void handleMicTogglePress()}
          onResetZoom={handleResetZoom}
        />

        {feedbackBanner ? (
          <CameraFeedbackBanner
            banner={feedbackBanner}
            bottomOffset={bottomPanelHeight + (layout.isWide ? 26 : 10)}
            mirrorIlluminated={mirrorIlluminated}
            onDismiss={handleDismissFeedback}
            onOpenSettings={handleOpenSettings}
          />
        ) : null}

        <CameraControlPanel
          isWide={layout.isWide}
          bottomInset={insets.bottom}
          mirrorIlluminated={mirrorIlluminated}
          macFallbackNotice={macFallbackNotice}
          canSwitchMode={canSwitchMode}
          isMirrorMode={isMirrorMode}
          captureMode={captureMode}
          lastCapture={lastCapture}
          isRecording={isRecording}
          isCapturingPhoto={isCapturingPhoto}
          shutterDisabled={shutterDisabled}
          lightEnabled={lightEnabled}
          rearTorchEnabled={rearTorchEnabled}
          mirrorLightEnabled={mirrorLightEnabled}
          cameraError={cameraError}
          screenLightError={screenLightError}
          recordingSeconds={recordingSeconds}
          focusStatus={focusStatus}
          focusLabel={focusLabel}
          micPolicy={micPolicy}
          onLayout={handleBottomPanelLayout}
          onModeChange={handleModeChange}
          onCaptureModeChange={handleCaptureModeChange}
          onPressLastCaptureOrCull={handlePressLastCaptureOrCull}
          onPrimaryCapturePress={handlePrimaryCapturePress}
          onToggleLight={handleToggleLight}
          onOpenSettings={handleOpenSettings}
        />
      </View>
      <FloatingDebugOverlay hostScope="modal-screen" />
    </View>
  );
}
