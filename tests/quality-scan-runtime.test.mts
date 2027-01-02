import assert from 'node:assert/strict';
import test from 'node:test';

import {
  DEFAULT_NAS_XL_PREVIEW_BYTES,
  QUALITY_SCAN_BATCH_SIZES,
  buildSubjectQualityRegions,
  computeResumeOffset,
  computeScanConcurrency,
  createIdleQualityScanProgress,
  estimateNasScanBytes,
  estimateScanEtaMs,
  expandQualityRegion,
  formatQualityScanBytes,
  formatQualityScanEta,
  isQualityScanCheckpointResumable,
  planQualityScanBatches,
} from '../src/lib/photo-cull/qualityScanPlan.ts';

test('批大小枚举与 planQualityScanBatches 规划准确', () => {
  assert.deepEqual(QUALITY_SCAN_BATCH_SIZES, [100, 200, 500, 'all']);

  assert.deepEqual(planQualityScanBatches(250, 0, 100), [
    { batchIndex: 0, offset: 0, count: 100, endOffset: 100 },
    { batchIndex: 1, offset: 100, count: 100, endOffset: 200 },
    { batchIndex: 2, offset: 200, count: 50, endOffset: 250 },
  ]);

  assert.deepEqual(planQualityScanBatches(250, 0, 'all'), [
    { batchIndex: 0, offset: 0, count: 250, endOffset: 250 },
  ]);

  assert.deepEqual(planQualityScanBatches(1000, 350, 200), [
    { batchIndex: 0, offset: 350, count: 200, endOffset: 550 },
    { batchIndex: 1, offset: 550, count: 200, endOffset: 750 },
    { batchIndex: 2, offset: 750, count: 200, endOffset: 950 },
    { batchIndex: 3, offset: 950, count: 50, endOffset: 1000 },
  ]);

  assert.deepEqual(planQualityScanBatches(0, 0, 100), []);
  assert.deepEqual(planQualityScanBatches(100, 100, 100), []);
  assert.deepEqual(planQualityScanBatches(100, 180, 100), []);
});

test('断点续扫 offset 校验与可续扫判断', () => {
  assert.equal(computeResumeOffset(500, undefined), 0);
  assert.equal(computeResumeOffset(500, -10), 0);
  assert.equal(computeResumeOffset(500, 240.9), 240);
  assert.equal(computeResumeOffset(500, 900), 500);
  assert.equal(computeResumeOffset(0, 10), 0);

  assert.equal(isQualityScanCheckpointResumable(0, 500), false);
  assert.equal(isQualityScanCheckpointResumable(250, 500), true);
  assert.equal(isQualityScanCheckpointResumable(500, 500), false);
  assert.equal(isQualityScanCheckpointResumable(100, 0), false);
  assert.equal(isQualityScanCheckpointResumable(null, 500), false);
});

test('并发策略：本机 2 / NAS lan/direct 2 / NAS relay 1', () => {
  assert.equal(computeScanConcurrency('local'), 2);
  assert.equal(computeScanConcurrency('demo'), 2);
  assert.equal(computeScanConcurrency('synology', 'lan_smartdns'), 2);
  assert.equal(computeScanConcurrency('synology', 'lan_ip'), 2);
  assert.equal(computeScanConcurrency('synology', 'wan_direct'), 2);
  assert.equal(computeScanConcurrency('synology', 'lan'), 2);
  assert.equal(computeScanConcurrency('synology', 'direct'), 2);
  assert.equal(computeScanConcurrency('synology', undefined), 2);
  assert.equal(computeScanConcurrency('synology', 'relay'), 1);
});

test('NAS 流量估算与字节格式化', () => {
  assert.equal(estimateNasScanBytes(0), 0);
  assert.equal(estimateNasScanBytes(-5), 0);
  assert.equal(estimateNasScanBytes(100), 100 * DEFAULT_NAS_XL_PREVIEW_BYTES);
  assert.equal(estimateNasScanBytes(200, 500_000), 100_000_000);
  assert.equal(estimateNasScanBytes(10, Number.NaN), 0);

  assert.equal(formatQualityScanBytes(0), '0 B');
  assert.equal(formatQualityScanBytes(512), '512 B');
  assert.equal(formatQualityScanBytes(1024 * 1024 * 120), '120 MB');
  assert.equal(formatQualityScanBytes(1024 * 1024 * 1024 * 1.5), '1.50 GB');
});

test('ETA 计算与文案格式化边界', () => {
  assert.equal(estimateScanEtaMs(0, 100, 5000), null);
  assert.equal(estimateScanEtaMs(10, 100, 0), null);
  assert.equal(estimateScanEtaMs(100, 100, 5000), 0);
  assert.equal(estimateScanEtaMs(120, 100, 5000), 0);
  assert.equal(estimateScanEtaMs(25, 100, 10_000), 30_000);
  assert.equal(estimateScanEtaMs(50, 0, 10_000), null);

  assert.equal(formatQualityScanEta(null), '计算中…');
  assert.equal(formatQualityScanEta(0), '即将完成');
  assert.equal(formatQualityScanEta(12_400), '约 13 秒');
  assert.equal(formatQualityScanEta(125_000), '约 3 分钟');
  assert.equal(formatQualityScanEta(3_900_000), '约 1 小时 5 分钟');
});

test('人脸框 1.3x 外扩并严格 clamp 至 [0, 1]', () => {
  // 居中人脸：0.4..0.6 (w=0.2, h=0.2) 外扩 1.3x -> w=0.26, h=0.26 (0.37..0.63)
  const centered = expandQualityRegion({ x: 0.4, y: 0.4, width: 0.2, height: 0.2 });
  assert.deepEqual(centered, { x: 0.37, y: 0.37, width: 0.26, height: 0.26 });

  // 贴边人脸：左上角 (0, 0, 0.2, 0.2) 外扩后负边界必须 clamp 到 0
  const topLeft = expandQualityRegion({ x: 0, y: 0, width: 0.2, height: 0.2 });
  assert.ok(topLeft);
  assert.equal(topLeft.x, 0);
  assert.equal(topLeft.y, 0);
  assert.equal(topLeft.width, 0.23);
  assert.equal(topLeft.height, 0.23);

  // 右下角越界框 clamp 到 1
  const bottomRight = expandQualityRegion({ x: 0.85, y: 0.9, width: 0.2, height: 0.2 });
  assert.ok(bottomRight);
  assert.ok(bottomRight.x >= 0 && bottomRight.x + bottomRight.width <= 1);
  assert.ok(bottomRight.y >= 0 && bottomRight.y + bottomRight.height <= 1);

  // 无效尺寸返回 null
  assert.equal(expandQualityRegion({ x: 0.2, y: 0.2, width: 0, height: 0.2 }), null);
  assert.equal(expandQualityRegion({ x: 0.2, y: 0.2, width: 0.2, height: 0.2 }, 0), null);

  // buildSubjectQualityRegions 按人脸面积降序取主体，且跳过 failed 结果
  const regions = buildSubjectQualityRegions({
    assetId: 'a1',
    imageWidth: 1000,
    imageHeight: 1000,
    durationMs: 5,
    faces: [
      {
        index: 1,
        box: { x: 0.1, y: 0.1, width: 0.1, height: 0.1 },
        center: { x: 0.15, y: 0.15 },
        blinkSuspected: false,
        confidence: 0.9,
      },
      {
        index: 2,
        box: { x: 0.4, y: 0.3, width: 0.2, height: 0.2 },
        center: { x: 0.5, y: 0.4 },
        blinkSuspected: false,
        confidence: 0.95,
      },
    ],
  });
  assert.equal(regions.length, 2);
  assert.deepEqual(regions[0], { x: 0.37, y: 0.27, width: 0.26, height: 0.26 });

  const failedFallback = buildSubjectQualityRegions(
    { assetId: 'a2', imageWidth: 1000, imageHeight: 1000, durationMs: 1, faces: [], failed: true },
    { x: 0.5, y: 0.5 },
  );
  assert.equal(failedFallback.length, 1);
  assert.ok(failedFallback[0].width > 0.24 && failedFallback[0].width <= 1);
});

test('qualityScanPlan 兼容任意扩展 totalCount（如 5422 / 12000）与全相册规划', () => {
  const batches5422 = planQualityScanBatches(5422, 0, 500);
  assert.equal(batches5422.length, 11);
  assert.deepEqual(batches5422[0], { batchIndex: 0, offset: 0, count: 500, endOffset: 500 });
  assert.deepEqual(batches5422[10], { batchIndex: 10, offset: 5000, count: 422, endOffset: 5422 });

  const resumedBatches = planQualityScanBatches(5422, 2715, 200);
  assert.equal(resumedBatches[0].offset, 2715);
  assert.equal(resumedBatches[resumedBatches.length - 1].endOffset, 5422);
  assert.equal(
    resumedBatches.reduce((sum, b) => sum + b.count, 0),
    5422 - 2715,
  );

  const allSingle = planQualityScanBatches(12_000, 0, 'all');
  assert.deepEqual(allSingle, [{ batchIndex: 0, offset: 0, count: 12_000, endOffset: 12_000 }]);

  assert.equal(computeResumeOffset(5422, 2715), 2715);
  assert.equal(isQualityScanCheckpointResumable(2715, 5422), true);
  assert.equal(estimateNasScanBytes(5422), 5422 * DEFAULT_NAS_XL_PREVIEW_BYTES);

  const idle = createIdleQualityScanProgress(5422, estimateNasScanBytes(5422 - 2715), 2715);
  assert.equal(idle.totalCount, 5422);
  assert.equal(idle.currentOffset, 2715);
  assert.equal(idle.scannedCount, 2715);
});
