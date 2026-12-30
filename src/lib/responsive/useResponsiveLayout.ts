import DeviceTelemetry from 'device-telemetry';
import * as Device from 'expo-device';
import { useEffect, useMemo, useState } from 'react';
import { Platform, useWindowDimensions } from 'react-native';

import {
  computeResponsiveMetrics,
  resolveRuntimeFormFactor,
  type ResponsiveMetrics,
} from './layoutMath';

type CachedRuntimeHints = {
  deviceType: 'phone' | 'tablet' | 'desktop' | 'unknown';
  isIosAppOnMac: boolean;
  isMacCatalyst: boolean;
  loaded: boolean;
};

let cachedHints: CachedRuntimeHints | null = null;
let inflightPromise: Promise<CachedRuntimeHints> | null = null;

function mapExpoDeviceType(
  raw: Device.DeviceType | null | undefined,
): CachedRuntimeHints['deviceType'] {
  switch (raw) {
    case Device.DeviceType.PHONE:
      return 'phone';
    case Device.DeviceType.TABLET:
      return 'tablet';
    case Device.DeviceType.DESKTOP:
      return 'desktop';
    default:
      return 'unknown';
  }
}

function loadRuntimeHintsOnce(): Promise<CachedRuntimeHints> {
  if (cachedHints) return Promise.resolve(cachedHints);
  if (inflightPromise) return inflightPromise;

  inflightPromise = (async () => {
    let deviceType: CachedRuntimeHints['deviceType'] = 'unknown';
    let isIosAppOnMac = false;
    let isMacCatalyst = false;

    try {
      const resolved = await Device.getDeviceTypeAsync();
      deviceType = mapExpoDeviceType(resolved);
    } catch {
      deviceType = mapExpoDeviceType(Device.deviceType);
    }

    if (Platform.OS === 'ios') {
      try {
        const snapshot = (await DeviceTelemetry.getSnapshotAsync()) as {
          isIosAppOnMac?: boolean;
          isMacCatalyst?: boolean;
        } | null;
        if (snapshot?.isIosAppOnMac) isIosAppOnMac = true;
        if (snapshot?.isMacCatalyst) isMacCatalyst = true;
      } catch {
        // 忽略旧原生包未包含字段的情况
      }
    }

    cachedHints = { deviceType, isIosAppOnMac, isMacCatalyst, loaded: true };
    return cachedHints;
  })();

  return inflightPromise;
}

export function useResponsiveLayout(): ResponsiveMetrics {
  const { width, height } = useWindowDimensions();
  const [hints, setHints] = useState<CachedRuntimeHints>(
    () =>
      cachedHints ?? {
        deviceType: mapExpoDeviceType(Device.deviceType),
        isIosAppOnMac: false,
        isMacCatalyst: false,
        loaded: false,
      },
  );

  useEffect(() => {
    if (Platform.OS === 'web' || cachedHints?.loaded) return;
    let active = true;
    void loadRuntimeHintsOnce().then((resolved) => {
      if (active) setHints(resolved);
    });
    return () => {
      active = false;
    };
  }, []);

  return useMemo(() => {
    const isPad =
      Platform.OS === 'ios' ? Boolean((Platform as { isPad?: boolean }).isPad) : false;
    const formFactor = resolveRuntimeFormFactor({
      platformOS: Platform.OS,
      isPad,
      isIosAppOnMac: hints.isIosAppOnMac,
      isMacCatalyst: hints.isMacCatalyst,
      deviceType: hints.deviceType,
      width,
      height,
    });
    return computeResponsiveMetrics({ width, height, formFactor });
  }, [width, height, hints.deviceType, hints.isIosAppOnMac, hints.isMacCatalyst]);
}
