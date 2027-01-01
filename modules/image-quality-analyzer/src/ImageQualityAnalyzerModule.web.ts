import { NativeModule, registerWebModule } from 'expo';

import type {
  AnalyzeQualityOptions,
  ImageQualityAnalyzerModuleEvents,
  QualityAnalysisResult,
} from './ImageQualityAnalyzer.types';

class ImageQualityAnalyzerModule extends NativeModule<ImageQualityAnalyzerModuleEvents> {
  isSupported(): boolean {
    return false;
  }

  isAestheticsSupported(): boolean {
    return false;
  }

  async analyzeQualityAsync(_options: AnalyzeQualityOptions): Promise<QualityAnalysisResult> {
    throw new Error('ImageQualityAnalyzer is not supported on web.');
  }

  async computeFileSha256Async(_fileUri: string): Promise<string> {
    throw new Error('SHA-256 native file hashing is not supported on web.');
  }

  async compileNimaModelAsync(_sourceUri: string, _destDirUri: string): Promise<string> {
    throw new Error('CoreML model compilation is not supported on web.');
  }

  invalidateNimaCache(): void {
    // no-op on web
  }
}

export default registerWebModule(ImageQualityAnalyzerModule, 'ImageQualityAnalyzer');
