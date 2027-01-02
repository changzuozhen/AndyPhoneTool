/**
 * 智能初筛扫描纯函数规划层（零 RN/expo 运行时依赖、零相对运行时导入，供 App 与 node --test 共用）。
 * 覆盖批大小规划、并发策略、流量估算、ETA 计算、断点 offset 校验与人脸主体区域 1.3x 外扩 clamp。
 */
import type { FaceDetectionResult, NormalizedRect, PhotoSourceKind } from './types';

export const QUALITY_SCAN_BATCH_SIZES = [100, 200, 500, 'all'] as const;

export type QualityScanBatchSize = (typeof QUALITY_SCAN_BATCH_SIZES)[number];

/** 单张 NAS `xl` 预览图估算体积（约 1.2 MB），供 `relay` 流量提示使用 */
export const DEFAULT_NAS_XL_PREVIEW_BYTES = 1_200_000;

/** 主体清晰度分析区域相对于人脸框的外扩系数（docs/photo-cull-design.md §16.3） */
export const QUALITY_SCAN_SUBJECT_EXPAND_FACTOR = 1.3;

/** 统一分析长边尺寸上限（px），保证跨分辨率 Laplacian 方差可比 */
export const QUALITY_SCAN_MAX_DIMENSION = 1024;

/** 单张照片默认送入原生分析的最大主体区域数 */
export const QUALITY_SCAN_MAX_REGIONS = 4;

/** 无可用人脸框时，围绕对焦点构造的归一化基础边长 */
export const QUALITY_SCAN_FOCUS_BOX_SIZE = 0.24;

export type QualityScanStatus = 'idle' | 'running' | 'paused' | 'completed' | 'error';

export interface QualityScanBatchPlan {
  batchIndex: number;
  offset: number;
  count: number;
  endOffset: number;
}

export interface QualityScanProgress {
  status: QualityScanStatus;
  scannedCount: number;
  totalCount: number;
  currentOffset: number;
  batchIndex: number;
  totalBatches: number;
  etaMs: number | null;
  estimatedBytes: number;
  errorMessage?: string;
  unsupported?: boolean;
  nimaModelReady?: boolean;
  failedCount?: number;
  skippedCacheCount?: number;
}

export function createIdleQualityScanProgress(
  totalCount = 0,
  estimatedBytes = 0,
  currentOffset = 0,
): QualityScanProgress {
  const safeTotal = Math.max(0, Math.floor(Number.isFinite(totalCount) ? totalCount : 0));
  const safeOffset = Math.min(
    safeTotal,
    Math.max(0, Math.floor(Number.isFinite(currentOffset) ? currentOffset : 0)),
  );
  return {
    status: 'idle',
    scannedCount: safeOffset,
    totalCount: safeTotal,
    currentOffset: safeOffset,
    batchIndex: 0,
    totalBatches: 0,
    etaMs: null,
    estimatedBytes: Math.max(0, Math.round(Number.isFinite(estimatedBytes) ? estimatedBytes : 0)),
  };
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

/**
 * 估算 NAS 分批拉取 `xl` 预览图所需流量字节数。
 */
export function estimateNasScanBytes(
  count: number,
  avgPreviewBytes: number = DEFAULT_NAS_XL_PREVIEW_BYTES,
): number {
  if (!Number.isFinite(count) || !Number.isFinite(avgPreviewBytes)) return 0;
  const safeCount = Math.max(0, Math.floor(count));
  const safeAvg = Math.max(0, avgPreviewBytes);
  if (safeCount === 0 || safeAvg === 0) return 0;
  return Math.round(safeCount * safeAvg);
}

/**
 * 按来源与网络路由决定扫描并发度：
 * - 本机 / demo：`2`
 * - NAS `lan` / `lan_smartdns` / `lan_ip` / `wan_direct` / `direct` / 未知：`2`
 * - NAS `relay`：`1`
 */
export function computeScanConcurrency(
  source: PhotoSourceKind,
  routeKind?: string,
): 1 | 2 {
  if (source !== 'synology') {
    return 2;
  }
  if (routeKind === 'relay') {
    return 1;
  }
  return 2;
}

/**
 * 校验并钳制断点续扫起始 offset 至 `[0, totalCount]`。
 */
export function computeResumeOffset(
  totalCount: number,
  checkpointOffset: number | null | undefined,
): number {
  if (!Number.isFinite(totalCount) || totalCount <= 0) return 0;
  const safeTotal = Math.floor(totalCount);
  if (typeof checkpointOffset !== 'number' || !Number.isFinite(checkpointOffset)) return 0;
  const safeOffset = Math.floor(checkpointOffset);
  if (safeOffset <= 0) return 0;
  if (safeOffset >= safeTotal) return safeTotal;
  return safeOffset;
}

/**
 * 判断给定断点 offset 是否可继续续扫（`0 < offset < totalCount`）。
 */
export function isQualityScanCheckpointResumable(
  checkpointOffset: number | null | undefined,
  totalCount: number,
): boolean {
  if (!Number.isFinite(totalCount) || totalCount <= 0) return false;
  if (typeof checkpointOffset !== 'number' || !Number.isFinite(checkpointOffset)) return false;
  const safeTotal = Math.floor(totalCount);
  const safeOffset = Math.floor(checkpointOffset);
  return safeOffset > 0 && safeOffset < safeTotal;
}

/**
 * 生成从 `startOffset` 开始的扫描批次计划，兼容任意扩展 `totalCount`（如 200 / 500 / 全相册数千张）。
 */
export function planQualityScanBatches(
  totalCount: number,
  startOffset: number,
  batchSize: QualityScanBatchSize,
): QualityScanBatchPlan[] {
  if (!Number.isFinite(totalCount) || totalCount <= 0) {
    return [];
  }
  const safeTotal = Math.floor(totalCount);
  const safeStart = computeResumeOffset(safeTotal, startOffset);
  const remaining = safeTotal - safeStart;
  if (remaining <= 0) {
    return [];
  }

  if (batchSize === 'all') {
    return [
      {
        batchIndex: 0,
        offset: safeStart,
        count: remaining,
        endOffset: safeTotal,
      },
    ];
  }

  const chunkSize =
    typeof batchSize === 'number' && Number.isFinite(batchSize) && batchSize > 0
      ? Math.max(1, Math.floor(batchSize))
      : 100;
  const batches: QualityScanBatchPlan[] = [];
  let offset = safeStart;
  let batchIndex = 0;

  while (offset < safeTotal) {
    const count = Math.min(chunkSize, safeTotal - offset);
    batches.push({
      batchIndex,
      offset,
      count,
      endOffset: offset + count,
    });
    offset += count;
    batchIndex += 1;
  }

  return batches;
}

/**
 * 根据已处理张数、总张数与累计耗时估算剩余时间（毫秒）。
 */
export function estimateScanEtaMs(
  processedCount: number,
  totalCount: number,
  elapsedMs: number,
): number | null {
  if (!Number.isFinite(totalCount) || totalCount <= 0) return null;
  if (!Number.isFinite(processedCount) || processedCount < 0) return null;
  if (processedCount >= totalCount) return 0;
  if (processedCount === 0) return null;
  if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) return null;

  const remaining = totalCount - processedCount;
  const msPerItem = elapsedMs / processedCount;
  const eta = Math.round(remaining * msPerItem);
  return Number.isFinite(eta) && eta >= 0 ? eta : null;
}

/**
 * 将归一化左上原点矩形按中心外扩 `factor` 倍（默认 `1.3x`）并严格 clamp 至 `[0, 1]`。
 */
export function expandQualityRegion(
  rect: NormalizedRect,
  factor: number = QUALITY_SCAN_SUBJECT_EXPAND_FACTOR,
): NormalizedRect | null {
  if (
    !Number.isFinite(rect.x) ||
    !Number.isFinite(rect.y) ||
    !Number.isFinite(rect.width) ||
    !Number.isFinite(rect.height) ||
    !Number.isFinite(factor) ||
    factor <= 0
  ) {
    return null;
  }
  if (rect.width <= 0 || rect.height <= 0) {
    return null;
  }

  const centerX = rect.x + rect.width / 2;
  const centerY = rect.y + rect.height / 2;
  const halfW = (rect.width * factor) / 2;
  const halfH = (rect.height * factor) / 2;

  const x1 = clamp01(centerX - halfW);
  const y1 = clamp01(centerY - halfH);
  const x2 = clamp01(centerX + halfW);
  const y2 = clamp01(centerY + halfH);

  const width = round4(x2 - x1);
  const height = round4(y2 - y1);
  if (width <= 0 || height <= 0) {
    return null;
  }

  return {
    x: round4(x1),
    y: round4(y1),
    width,
    height,
  };
}

/**
 * 从人脸检测结果（按面积降序优先主体）或对焦点提取最多 `maxRegions` 个 1.3x 外扩分析区域。
 */
export function buildSubjectQualityRegions(
  faceResult: FaceDetectionResult | null | undefined,
  focusPoint?: { x: number; y: number } | null,
  maxRegions: number = QUALITY_SCAN_MAX_REGIONS,
): NormalizedRect[] {
  const safeMax = Math.max(0, Math.floor(maxRegions));
  if (safeMax === 0) return [];

  if (faceResult && !faceResult.failed && faceResult.faces.length > 0) {
    const sorted = [...faceResult.faces].sort(
      (a, b) => b.box.width * b.box.height - a.box.width * a.box.height,
    );
    const regions: NormalizedRect[] = [];
    for (const face of sorted) {
      if (regions.length >= safeMax) break;
      const expanded = expandQualityRegion(face.box, QUALITY_SCAN_SUBJECT_EXPAND_FACTOR);
      if (expanded) regions.push(expanded);
    }
    if (regions.length > 0) return regions;
  }

  if (
    focusPoint &&
    Number.isFinite(focusPoint.x) &&
    Number.isFinite(focusPoint.y)
  ) {
    const half = QUALITY_SCAN_FOCUS_BOX_SIZE / 2;
    const baseBox: NormalizedRect = {
      x: focusPoint.x - half,
      y: focusPoint.y - half,
      width: QUALITY_SCAN_FOCUS_BOX_SIZE,
      height: QUALITY_SCAN_FOCUS_BOX_SIZE,
    };
    const expanded = expandQualityRegion(baseBox, QUALITY_SCAN_SUBJECT_EXPAND_FACTOR);
    if (expanded) return [expanded];
  }

  return [];
}

/**
 * 格式化预计剩余时间短文案。
 */
export function formatQualityScanEta(etaMs: number | null): string {
  if (etaMs === null || !Number.isFinite(etaMs)) return '计算中…';
  if (etaMs <= 0) return '即将完成';
  const totalSec = Math.max(1, Math.ceil(etaMs / 1000));
  if (totalSec < 60) return `约 ${totalSec} 秒`;
  const totalMin = Math.ceil(totalSec / 60);
  if (totalMin < 60) return `约 ${totalMin} 分钟`;
  const hours = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  return mins > 0 ? `约 ${hours} 小时 ${mins} 分钟` : `约 ${hours} 小时`;
}

/**
 * 轻量字节格式化（供流量估算提示使用，不依赖 storagePolicy）。
 */
export function formatQualityScanBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(kb >= 100 ? 0 : 1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(mb >= 100 ? 0 : 1)} MB`;
  const gb = mb / 1024;
  return `${gb.toFixed(gb >= 10 ? 1 : 2)} GB`;
}
