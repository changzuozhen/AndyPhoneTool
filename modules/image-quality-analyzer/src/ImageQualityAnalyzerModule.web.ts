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
}

export default registerWebModule(ImageQualityAnalyzerModule, 'ImageQualityAnalyzer');
