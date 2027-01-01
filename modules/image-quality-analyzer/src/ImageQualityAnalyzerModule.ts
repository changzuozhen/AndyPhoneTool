import { NativeModule, requireOptionalNativeModule } from 'expo';

import type {
  AnalyzeQualityOptions,
  ImageQualityAnalyzerModuleEvents,
  QualityAnalysisResult,
} from './ImageQualityAnalyzer.types';

declare class NativeImageQualityAnalyzerModule extends NativeModule<ImageQualityAnalyzerModuleEvents> {
  isSupported(): boolean;
  isAestheticsSupported(): boolean;
  analyzeQualityAsync(options: AnalyzeQualityOptions): Promise<QualityAnalysisResult>;
}

const nativeModule = requireOptionalNativeModule<NativeImageQualityAnalyzerModule>(
  'ImageQualityAnalyzer',
);

function normalizeFiniteNumber(value: unknown, fallback = 0): number {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function clamp01(value: unknown): number {
  const num = normalizeFiniteNumber(value, 0);
  if (num <= 0) return 0;
  if (num >= 1) return 1;
  return num;
}

const safeImageQualityAnalyzer = {
  isSupported(): boolean {
    if (!nativeModule || typeof nativeModule.isSupported !== 'function') {
      return false;
    }
    try {
      return nativeModule.isSupported();
    } catch {
      return false;
    }
  },

  isAestheticsSupported(): boolean {
    if (!nativeModule || typeof nativeModule.isAestheticsSupported !== 'function') {
      return false;
    }
    try {
      return nativeModule.isAestheticsSupported();
    } catch {
      return false;
    }
  },

  async analyzeQualityAsync(options: AnalyzeQualityOptions): Promise<QualityAnalysisResult> {
    if (!nativeModule || typeof nativeModule.analyzeQualityAsync !== 'function') {
      throw new Error('ImageQualityAnalyzer native module is not available on this platform.');
    }

    const raw = await nativeModule.analyzeQualityAsync(options);
    if (!raw || typeof raw !== 'object') {
      throw new Error('ImageQualityAnalyzer returned an invalid result.');
    }

    const regionSharpness = Array.isArray(raw.regionSharpness)
      ? raw.regionSharpness.map((v) => Math.max(0, normalizeFiniteNumber(v, 0)))
      : [];

    const result: QualityAnalysisResult = {
      assetId: typeof raw.assetId === 'string' && raw.assetId ? raw.assetId : options.assetId,
      globalSharpness: Math.max(0, normalizeFiniteNumber(raw.globalSharpness, 0)),
      regionSharpness,
      clipHigh: clamp01(raw.clipHigh),
      clipLow: clamp01(raw.clipLow),
      meanLuma: clamp01(raw.meanLuma),
      durationMs: Math.max(0, Math.round(normalizeFiniteNumber(raw.durationMs, 0))),
    };

    if (raw.aesthetics && typeof raw.aesthetics === 'object') {
      const overall = normalizeFiniteNumber(raw.aesthetics.overall, Number.NaN);
      if (Number.isFinite(overall)) {
        result.aesthetics = {
          overall,
          isUtility: Boolean(raw.aesthetics.isUtility),
        };
      }
    }

    if (raw.nima && typeof raw.nima === 'object') {
      const technical = normalizeFiniteNumber(raw.nima.technical, Number.NaN);
      const aesthetic = normalizeFiniteNumber(raw.nima.aesthetic, Number.NaN);
      if (Number.isFinite(technical) && Number.isFinite(aesthetic)) {
        result.nima = {
          technical,
          aesthetic,
          regionTechnical: Array.isArray(raw.nima.regionTechnical)
            ? raw.nima.regionTechnical.map((v) => normalizeFiniteNumber(v, 0))
            : undefined,
        };
      }
    }

    return result;
  },
};

export default safeImageQualityAnalyzer;
