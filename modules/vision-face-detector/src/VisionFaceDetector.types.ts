import type { FaceDetectionResult } from '../../../src/lib/photo-cull/types';

export type VisionFaceDetectorModuleEvents = Record<string, never>;

export interface DetectFacesOptions {
  assetId: string;
  fileUri?: string;
  localIdentifier?: string;
  maxDimension?: number;
  fastBoxesOnly?: boolean;
}

export type NativeFaceDetectionResponse = FaceDetectionResult;
