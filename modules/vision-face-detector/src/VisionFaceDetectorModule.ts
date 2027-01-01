import { NativeModule, requireOptionalNativeModule } from 'expo';

import { normalizeAndSortDetectedFaces } from '../../../src/lib/photo-cull/faceZoomMath';
import type {
  DetectFacesOptions,
  NativeFaceDetectionResponse,
  VisionFaceDetectorModuleEvents,
} from './VisionFaceDetector.types';

declare class NativeVisionFaceDetectorModule extends NativeModule<VisionFaceDetectorModuleEvents> {
  isSupported(): boolean;
  detectFacesAsync(options: DetectFacesOptions): Promise<NativeFaceDetectionResponse>;
}

const nativeModule = requireOptionalNativeModule<NativeVisionFaceDetectorModule>(
  'VisionFaceDetector',
);

const safeVisionFaceDetector = {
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

  async detectFacesAsync(
    options: DetectFacesOptions,
  ): Promise<NativeFaceDetectionResponse | null> {
    if (!nativeModule || typeof nativeModule.detectFacesAsync !== 'function') {
      return null;
    }
    try {
      const raw = await nativeModule.detectFacesAsync(options);
      if (!raw || !Array.isArray(raw.faces)) {
        return null;
      }
      const imageWidth = Number(raw.imageWidth) || 0;
      const imageHeight = Number(raw.imageHeight) || 0;
      return {
        assetId: raw.assetId || options.assetId,
        imageWidth,
        imageHeight,
        faces: normalizeAndSortDetectedFaces(raw.faces, imageWidth, imageHeight),
        durationMs: Number(raw.durationMs) || 0,
        precision: raw.precision,
        failed: raw.failed === true ? true : undefined,
      };
    } catch {
      return null;
    }
  },
};

export default safeVisionFaceDetector;
