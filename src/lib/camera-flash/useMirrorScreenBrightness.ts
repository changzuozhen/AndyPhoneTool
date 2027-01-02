import * as Brightness from 'expo-brightness';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';

type UseMirrorScreenBrightnessOptions = {
  shouldIlluminate: boolean;
  onAppInactive?: () => void;
};

/**
 * 前置化妆镜补光屏幕亮度控制器：
 * 进入补光态前快照用户原始亮度，切后台或组件卸载时自动恢复，避免遗留刺眼最高亮度。
 */
export function useMirrorScreenBrightness({
  shouldIlluminate,
  onAppInactive,
}: UseMirrorScreenBrightnessOptions): { screenLightError: string | null } {
  const [screenLightError, setScreenLightError] = useState<string | null>(null);
  const isMountedRef = useRef(true);
  const originalBrightnessRef = useRef<number | null>(null);
  const brightnessOpRef = useRef(0);
  const onAppInactiveRef = useRef(onAppInactive);
  onAppInactiveRef.current = onAppInactive;

  const syncScreenBrightness = useCallback(async (illuminate: boolean) => {
    const operation = brightnessOpRef.current + 1;
    brightnessOpRef.current = operation;

    try {
      if (originalBrightnessRef.current === null) {
        originalBrightnessRef.current = await Brightness.getBrightnessAsync();
      }
      if (operation !== brightnessOpRef.current) {
        return;
      }

      await Brightness.setBrightnessAsync(
        illuminate ? 1 : originalBrightnessRef.current,
      );
      if (operation === brightnessOpRef.current && isMountedRef.current) {
        setScreenLightError(null);
      }
    } catch {
      if (operation === brightnessOpRef.current && isMountedRef.current) {
        setScreenLightError('无法调整屏幕亮度，请使用系统亮度控制。');
      }
    }
  }, []);

  useEffect(() => {
    void syncScreenBrightness(shouldIlluminate);
  }, [shouldIlluminate, syncScreenBrightness]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      void syncScreenBrightness(state === 'active' && shouldIlluminate);
      if (state !== 'active') {
        onAppInactiveRef.current?.();
      }
    });
    return () => subscription.remove();
  }, [shouldIlluminate, syncScreenBrightness]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      brightnessOpRef.current += 1;
      if (originalBrightnessRef.current !== null) {
        void Brightness.setBrightnessAsync(originalBrightnessRef.current).catch(() => {});
      }
    };
  }, []);

  return { screenLightError };
}
