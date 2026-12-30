import { NativeModule, registerWebModule } from 'expo';

import type {
  DetectFacesOptions,
  NativeFaceDetectionResponse,
  VisionFaceDetectorModuleEvents,
} from './VisionFaceDetector.types';

class VisionFaceDetectorModule extends NativeModule<VisionFaceDetectorModuleEvents> {
  isSupported(): boolean {
    return false;
  }

  async detectFacesAsync(
    _options: DetectFacesOptions,
  ): Promise<NativeFaceDetectionResponse | null> {
    return null;
  }
}

export default registerWebModule(VisionFaceDetectorModule, 'VisionFaceDetector');
