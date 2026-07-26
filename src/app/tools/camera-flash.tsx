import { Ionicons } from '@expo/vector-icons';
import * as Brightness from 'expo-brightness';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { Stack, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  Linking,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  runOnJS,
  useAnimatedProps,
  useSharedValue,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { PrimaryButton } from '@/components/PrimaryButton';
import { AppTheme } from '@/constants/theme';

const PINCH_ZOOM_SENSITIVITY = 0.28;
const AnimatedCameraView = Animated.createAnimatedComponent(CameraView);
type CameraMode = 'rear' | 'mirror';

export default function CameraFlashToolScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const [permission, requestPermission] = useCameraPermissions();
  const [cameraMode, setCameraMode] = useState<CameraMode>('rear');
  const [zoom, setZoom] = useState(0);
  const [cameraReady, setCameraReady] = useState(false);
  const [rearTorchEnabled, setRearTorchEnabled] = useState(true);
  const [mirrorLightEnabled, setMirrorLightEnabled] = useState(true);
  const [torchActive, setTorchActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [screenLightError, setScreenLightError] = useState<string | null>(null);
  const originalBrightness = useRef<number | null>(null);
  const brightnessOperation = useRef(0);
  const cameraZoom = useSharedValue(0);
  const gestureStartZoom = useSharedValue(0);
  const lastReportedZoom = useSharedValue(0);
  const isMirrorMode = cameraMode === 'mirror';

  useEffect(() => {
    if (!permission?.granted) {
      requestPermission();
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
      if (operation === brightnessOperation.current) {
        setScreenLightError(null);
      }
    } catch {
      if (operation === brightnessOperation.current) {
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
    });
    return () => subscription.remove();
  }, [isMirrorMode, mirrorLightEnabled, syncScreenBrightness]);

  useEffect(
    () => () => {
      brightnessOperation.current += 1;
      if (originalBrightness.current !== null) {
        void Brightness.setBrightnessAsync(originalBrightness.current);
      }
    },
    [],
  );

  const handleModeChange = useCallback(
    (mode: CameraMode) => {
      if (mode === cameraMode) {
        return;
      }

      setTorchActive(false);
      setCameraReady(false);
      setCameraError(null);
      setCameraMode(mode);
      cameraZoom.value = 0;
      gestureStartZoom.value = 0;
      lastReportedZoom.value = 0;
      setZoom(0);
    },
    [cameraMode, cameraZoom, gestureStartZoom, lastReportedZoom],
  );

  const animatedCameraProps = useAnimatedProps(() => ({
    zoom: cameraZoom.value,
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

  const handleCameraReady = useCallback(() => {
    setCameraError(null);
    setCameraReady(true);
  }, []);

  const handleCameraError = useCallback((event: { message: string }) => {
    setCameraReady(false);
    setTorchActive(false);
    setCameraError(event.message || '相机启动失败');
  }, []);

  // 相机就绪后延迟开启 torch（解决 expo-camera 首次 enableTorch 不生效）
  useEffect(() => {
    if (isMirrorMode || !cameraReady || !rearTorchEnabled) {
      if (cameraReady) {
        setTorchActive(false);
      }
      return;
    }

    setTorchActive(false);
    const timer = setTimeout(() => setTorchActive(true), 80);
    return () => clearTimeout(timer);
  }, [cameraReady, isMirrorMode, rearTorchEnabled]);

  const mirrorIlluminated = isMirrorMode && mirrorLightEnabled;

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
          手电筒与化妆镜模式需要访问摄像头，用于照明和实时预览。
        </Text>
        <View style={styles.permissionButton}>
          <PrimaryButton
            label={permission.canAskAgain ? '授权相机' : '打开系统设置'}
            onPress={permission.canAskAgain ? requestPermission : () => Linking.openSettings()}
          />
        </View>
        <Pressable style={styles.secondaryButton} onPress={() => router.back()}>
          <Text style={styles.secondaryButtonText}>返回</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <View style={[styles.root, mirrorIlluminated && styles.mirrorLightRoot]}>
      <Stack.Screen
        options={{ title: isMirrorMode ? '化妆镜' : '手电筒相机', headerShown: false }}
      />
      <View style={[styles.cameraContainer, mirrorIlluminated && styles.mirrorLightRoot]}>
        <GestureDetector gesture={pinchGesture}>
          <View
            style={[
              StyleSheet.absoluteFill,
              mirrorIlluminated && {
                top: insets.top + 68,
                right: 22,
                bottom: insets.bottom + 222,
                left: 22,
                borderRadius: 28,
                overflow: 'hidden',
              },
            ]}>
            <AnimatedCameraView
              key={cameraMode}
              style={StyleSheet.absoluteFill}
              facing={isMirrorMode ? 'front' : 'back'}
              autofocus="off"
              enableTorch={!isMirrorMode && torchActive}
              animatedProps={animatedCameraProps}
              onCameraReady={handleCameraReady}
              onMountError={handleCameraError}
            />
          </View>
        </GestureDetector>

        {!isMirrorMode ? (
          <View style={[styles.focusRing, styles.focusRingCenter]} pointerEvents="none">
            <View style={styles.focusCornerTL} />
            <View style={styles.focusCornerTR} />
            <View style={styles.focusCornerBL} />
            <View style={styles.focusCornerBR} />
          </View>
        ) : null}

        <View style={[styles.topBar, { paddingTop: insets.top }]} pointerEvents="box-none">
          <Pressable style={styles.backButton} onPress={() => router.back()} hitSlop={8}>
            <Ionicons name="chevron-back" size={24} color="#fff" />
          </Pressable>
          <Text
            style={[styles.topTitle, mirrorIlluminated && styles.mirrorLightText]}
            numberOfLines={1}>
            {isMirrorMode ? '化妆镜' : '手电筒相机'}
          </Text>
          <View style={styles.zoomBadge}>
            <Text style={styles.zoomText}>{Math.round(zoom * 100)}%</Text>
          </View>
        </View>

        <View
          style={[
            styles.bottomPanel,
            mirrorIlluminated && styles.mirrorLightPanel,
            { paddingBottom: insets.bottom + 24 },
          ]}>
          <View style={styles.modeSwitcher}>
            <Pressable
              accessibilityLabel="后置照明"
              accessibilityRole="button"
              accessibilityState={{ selected: !isMirrorMode }}
              onPress={() => handleModeChange('rear')}
              style={[styles.modeOption, !isMirrorMode && styles.modeOptionActive]}>
              <Ionicons
                name="flashlight-outline"
                size={16}
                color={!isMirrorMode ? '#fff' : AppTheme.textSecondary}
              />
              <Text style={[styles.modeText, !isMirrorMode && styles.modeTextActive]}>
                后置照明
              </Text>
            </Pressable>
            <Pressable
              accessibilityLabel="前置化妆镜"
              accessibilityRole="button"
              accessibilityState={{ selected: isMirrorMode }}
              onPress={() => handleModeChange('mirror')}
              style={[styles.modeOption, isMirrorMode && styles.modeOptionActive]}>
              <Ionicons
                name="person-outline"
                size={16}
                color={isMirrorMode ? '#fff' : AppTheme.textSecondary}
              />
              <Text style={[styles.modeText, isMirrorMode && styles.modeTextActive]}>
                前置化妆镜
              </Text>
            </Pressable>
          </View>

          <View style={styles.statusRow}>
            <View
              style={[
                styles.statusDot,
                (isMirrorMode ? mirrorLightEnabled : rearTorchEnabled) &&
                  styles.statusDotOn,
              ]}
            />
            <Text
              style={[styles.statusText, mirrorIlluminated && styles.mirrorLightText]}>
              {cameraError
                ? '相机启动失败'
                : isMirrorMode
                  ? mirrorLightEnabled
                    ? '屏幕补光已开启'
                    : '屏幕补光已关闭'
                  : rearTorchEnabled
                    ? '手电筒已开启'
                    : '闪光灯已关闭'}
            </Text>
            <Text
              style={[styles.hintText, mirrorIlluminated && styles.mirrorLightHint]}>
              {isMirrorMode ? '双指捏合缩放 · 前置镜像预览' : '双指捏合缩放 · 系统自动对焦'}
            </Text>
          </View>
          <PrimaryButton
            label={
              isMirrorMode
                ? mirrorLightEnabled
                  ? '关闭屏幕补光'
                  : '开启屏幕补光'
                : rearTorchEnabled
                  ? '关闭手电筒'
                  : '开启手电筒'
            }
            onPress={() => {
              if (isMirrorMode) {
                setMirrorLightEnabled((enabled) => !enabled);
              } else {
                setRearTorchEnabled((enabled) => !enabled);
              }
            }}
            variant={
              (isMirrorMode ? mirrorLightEnabled : rearTorchEnabled) ? 'stop' : 'primary'
            }
          />
          {cameraError ? <Text style={styles.errorText}>{cameraError}</Text> : null}
          {screenLightError && isMirrorMode ? (
            <Text style={styles.errorText}>{screenLightError}</Text>
          ) : null}
          <Text
            style={[styles.platformNote, mirrorIlluminated && styles.mirrorLightHint]}>
            {isMirrorMode
              ? mirrorLightEnabled
                ? '白色边框与最高屏幕亮度用于面部补光；关闭后自动恢复全屏预览。'
                : '当前为全屏前置预览；开启补光后会恢复白色照明边框。'
              : '闪光灯采用稳定的开关控制；部分设备不支持可靠的亮度档位。'}
          </Text>
        </View>
      </View>
    </View>
  );
}

const cornerBase = {
  position: 'absolute' as const,
  width: 18,
  height: 18,
  borderColor: AppTheme.accentWarm,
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
  focusRing: {
    position: 'absolute',
    width: 72,
    height: 72,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.35)',
    borderRadius: 4,
  },
  focusRingCenter: {
    top: '42%',
    left: '50%',
    marginLeft: -36,
    marginTop: -36,
  },
  focusCornerTL: {
    ...cornerBase,
    top: -1,
    left: -1,
    borderTopWidth: 2,
    borderLeftWidth: 2,
  },
  focusCornerTR: {
    ...cornerBase,
    top: -1,
    right: -1,
    borderTopWidth: 2,
    borderRightWidth: 2,
  },
  focusCornerBL: {
    ...cornerBase,
    bottom: -1,
    left: -1,
    borderBottomWidth: 2,
    borderLeftWidth: 2,
  },
  focusCornerBR: {
    ...cornerBase,
    bottom: -1,
    right: -1,
    borderBottomWidth: 2,
    borderRightWidth: 2,
  },
  topBar: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingBottom: 4,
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
    flexShrink: 1,
  },
  zoomBadge: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 12,
    backgroundColor: AppTheme.overlayButton,
  },
  zoomText: {
    color: '#fff',
    fontSize: 12,
    fontWeight: '600',
  },
  bottomPanel: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    gap: 12,
    paddingHorizontal: 20,
    paddingTop: 16,
    backgroundColor: AppTheme.overlayScrim,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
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
  modeOption: {
    flex: 1,
    minHeight: 38,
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
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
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
  statusText: {
    color: AppTheme.textPrimary,
    fontSize: 13,
    fontWeight: '600',
  },
  hintText: {
    flex: 1,
    color: AppTheme.textSecondary,
    fontSize: 12,
  },
  platformNote: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    lineHeight: 16,
  },
  errorText: {
    color: AppTheme.danger,
    fontSize: 12,
    lineHeight: 18,
  },
});
