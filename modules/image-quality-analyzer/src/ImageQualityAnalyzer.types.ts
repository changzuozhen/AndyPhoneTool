export type ImageQualityAnalyzerModuleEvents = Record<string, never>;

export type QualityEngineFlag = 'system' | 'aesthetics' | 'nima';

/** 归一化左上角原点区域 [0, 1] */
export interface QualityRegion {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface QualityAestheticsScore {
  overall: number;
  isUtility: boolean;
}

export interface QualityNimaScore {
  technical: number;
  aesthetic: number;
  regionTechnical?: number[];
}

export interface AnalyzeQualityOptions {
  assetId: string;
  fileUri?: string;
  localIdentifier?: string;
  /** 分析长边尺寸上限，默认 1024 */
  maxDimension?: number;
  /** 归一化左上原点区域（人脸框或对焦点） */
  regions?: QualityRegion[];
  engines: QualityEngineFlag[];
}

export interface QualityAnalysisResult {
  assetId: string;
  /** 灰度图 Laplacian 方差（固定 1024 长边） */
  globalSharpness: number;
  /** 与 regions 一一对应的主体清晰度（裁切缩放至长边 256px） */
  regionSharpness: number[];
  /** 高光溢出比例（luma >= 250/255），范围 0..1 */
  clipHigh: number;
  /** 阴影欠曝比例（luma <= 5/255），范围 0..1 */
  clipLow: number;
  /** 平均亮度，范围 0..1 */
  meanLuma: number;
  /** 仅 iOS 18+ 且 engines 包含 'aesthetics' 时返回 */
  aesthetics?: QualityAestheticsScore;
  /** 预留：Q6 接入 NIMA 后返回 */
  nima?: QualityNimaScore;
  durationMs: number;
}
