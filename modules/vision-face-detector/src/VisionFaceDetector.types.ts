import type { FaceDetectionResult } from '../../../src/lib/photo-cull/types';

export type VisionFaceDetectorModuleEvents = Record<string, never>;

export interface DetectFacesOptions {
  assetId: string;
  fileUri?: string;
  localIdentifier?: string;
  maxDimension?: number;
}

export type NativeFaceDetectionResponse = FaceDetectionResult;
