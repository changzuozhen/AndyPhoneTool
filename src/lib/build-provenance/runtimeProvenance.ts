import Constants from 'expo-constants';

import {
  type AppBuildProvenance,
  parseBuildProvenance,
} from './buildProvenance';

/**
 * Runtime reader backed by `expo-constants` and `EXPO_PUBLIC_APTOOL_BUILD_INFO`.
 */
export function getRuntimeBuildProvenance(): AppBuildProvenance | null {
  const extra = Constants.expoConfig?.extra as
    | { buildProvenance?: unknown }
    | undefined;
  const envJson = process.env.EXPO_PUBLIC_APTOOL_BUILD_INFO ?? null;
  return parseBuildProvenance(extra?.buildProvenance, envJson);
}
