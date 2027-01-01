/**
 * 智能初筛后台扫描运行时控制器（docs/photo-cull-design.md §16.6）。
 * - 严格手动触发：创建 runner 后仅在调用 `start()` / `resume()` 时执行，绝不自动启动；
 * - 支持 `demo`（mock）、`local`（`localIdentifier` 直析不落盘）、`synology`（分批拉 `xl` 预览图走 `nas-tls-cache`）；
 * - 尊重 `ImageQualityAnalyzer.isSupported()`（Web/不支持静默结束不报错）与 `isAestheticsSupported()`；
 * - 按批落盘 `recordPersistedQualityResult` 并更新 AsyncStorage 断点，支持暂停/取消/进程被杀后续扫；
 * - 隐私红线：严禁在日志中记录文件路径、URI、文件名、URL、`_sid` 或 `passphrase`。
 */
import ImageQualityAnalyzer, {
  type AnalyzeQualityOptions,
  type QualityEngineFlag,
} from 'image-quality-analyzer';

import { logActionEvent, logLifecycleEvent } from '@/lib/diagnostics/appLogger';
import {
  acquireCacheLease,
  scheduleBackgroundCacheGc,
} from '@/lib/storage/cacheGcScheduler';
import type { NasServerConfig } from '@/lib/synology/nasKeychain';
import { getDemoQualityAnalysisResult } from './demoProvider';
import { resolveNasVisionCacheUri } from './nasPhotosProvider';
import {
  resolveQualityEngineFlagsForScan,
} from './nimaModelPolicy';
import { inspectNimaModelsStatus } from './nimaModelStore';
import {
  QUALITY_ENGINE_VERSION,
  buildAssetQualityFingerprint,
  type QualityAnalysisResult,
  type QualityScanEngine,
} from './qualityIndexPolicy';
import {
  clearQualityScanCheckpoint,
  ensureQualityIndexHydrated,
  flushPersistedQualityIndexSync,
  getPersistedQualityEntry,
  recordPersistedQualityResult,
  saveQualityScanCheckpoint,
} from './qualityIndexStore';
import {
  QUALITY_SCAN_BATCH_SIZES,
  QUALITY_SCAN_MAX_DIMENSION,
  buildSubjectQualityRegions,
  computeResumeOffset,
  computeScanConcurrency,
  createIdleQualityScanProgress,
  estimateNasScanBytes,
  estimateScanEtaMs,
  planQualityScanBatches,
  type QualityScanBatchPlan,
  type QualityScanBatchSize,
  type QualityScanProgress,
  type QualityScanStatus,
} from './qualityScanPlan';
import type { CullAsset, FaceDetectionResult, PhotoSourceKind } from './types';

export {
  DEFAULT_NAS_XL_PREVIEW_BYTES,
  QUALITY_SCAN_BATCH_SIZES,
  QUALITY_SCAN_FOCUS_BOX_SIZE,
  QUALITY_SCAN_MAX_DIMENSION,
  QUALITY_SCAN_MAX_REGIONS,
  QUALITY_SCAN_SUBJECT_EXPAND_FACTOR,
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
  type QualityScanBatchPlan,
  type QualityScanBatchSize,
  type QualityScanProgress,
  type QualityScanStatus,
} from './qualityScanPlan';

const YIELD_CHECK_INTERVAL_MS = 120;
const YIELD_MAX_WAIT_CYCLES = 10;

export interface QualityScanRunnerOptions {
  scopeKey: string;
  assets: readonly CullAsset[];
  source: PhotoSourceKind;
  engine: QualityScanEngine;
  batchSize: QualityScanBatchSize;
  keepPreviewCached: boolean;
  /** 仅 NAS 源扫描时需要 */
  nasCfg?: NasServerConfig | null;
  /** 续扫起始 offset（默认 0） */
  startOffset?: number;
  /** 已完成的批号基准（用于续扫持久化） */
  initialBatchNumber?: number;
  /** 是否跳过索引中已有且指纹匹配的照片（默认 true） */
  skipCached?: boolean;
  /** 显式覆盖 NIMA 模型是否就绪（未传入且引擎含 nima/compare 时会自动读取沙盒状态） */
  nimaModelReady?: boolean;
  /** 当前卡片高优检测占用时返回 true，后台扫描会让出并发 */
  shouldYieldToCurrentCard?: () => boolean;
  /** 可选人脸检测结果提供器，用于提取主体区域（1.3x 外扩 clamp） */
  getFaceResult?: (asset: CullAsset) => FaceDetectionResult | undefined;
  /** 实时进度回调 */
  onProgress?: (progress: QualityScanProgress) => void;
  /** 每批新增分析结果回调 */
  onBatchResults?: (results: readonly QualityAnalysisResult[]) => void;
  /** 测试/覆盖注入：替代原生 analyzeQualityAsync */
  analyzeOverride?: (
    options: AnalyzeQualityOptions,
    asset: CullAsset,
  ) => Promise<QualityAnalysisResult | null>;
  /** 测试/覆盖注入：替代 NAS 预览图下载 */
  downloadPreviewOverride?: (asset: CullAsset) => Promise<string | null>;
}

export interface QualityScanRunner {
  start: () => Promise<QualityScanProgress>;
  pause: () => void;
  resume: () => Promise<QualityScanProgress>;
  cancel: () => void;
  getProgress: () => QualityScanProgress;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function resolveNativeEngineFlags(
  aestheticsSupported: boolean,
  engine: QualityScanEngine,
  nimaModelReady: boolean,
): QualityEngineFlag[] {
  return resolveQualityEngineFlagsForScan({
    engine,
    aestheticsSupported,
    nimaModelReady,
  });
}

function buildSanitizedErrorSummary(err: unknown): string {
  if (err instanceof Error) {
    const raw = err.message.trim();
    // 剔除可能包含的路径或查询参数片段
    if (/https?:\/\/|file:\/\/|\/[A-Za-z0-9._-]+\/|_sid=|passphrase=/i.test(raw)) {
      return '分析或下载异常，请检查网络与权限后重试';
    }
    return raw.slice(0, 120) || '扫描失败';
  }
  return '扫描失败';
}

export function createQualityScanRunner(options: QualityScanRunnerOptions): QualityScanRunner {
  const {
    scopeKey,
    assets,
    source,
    engine,
    batchSize,
    keepPreviewCached,
    nasCfg,
    skipCached = true,
    shouldYieldToCurrentCard,
    getFaceResult,
    onProgress,
    onBatchResults,
    analyzeOverride,
    downloadPreviewOverride,
  } = options;

  const totalCount = assets.length;
  const routeKind = source === 'synology' ? nasCfg?.resolvedRoute : undefined;
  const concurrency = computeScanConcurrency(source, routeKind);
  const totalEstimatedBytes =
    source === 'synology'
      ? estimateNasScanBytes(Math.max(0, totalCount - computeResumeOffset(totalCount, options.startOffset)))
      : 0;

  let currentOffset = computeResumeOffset(totalCount, options.startOffset);
  let baseBatchNumber = Math.max(0, Math.floor(options.initialBatchNumber ?? 0));
  let scannedCount = currentOffset;
  let failedCount = 0;
  let skippedCacheCount = 0;
  let batchIndex = 0;
  let totalBatches = planQualityScanBatches(totalCount, currentOffset, batchSize).length;
  let pauseRequested = false;
  let cancelRequested = false;
  let runningPromise: Promise<QualityScanProgress> | null = null;
  let accumulatedElapsedMs = 0;
  let processedInRun = 0;

  let progress: QualityScanProgress = {
    ...createIdleQualityScanProgress(totalCount, totalEstimatedBytes, currentOffset),
    totalBatches,
  };

  const emitProgress = (patch: Partial<QualityScanProgress>) => {
    progress = {
      ...progress,
      ...patch,
    };
    onProgress?.({ ...progress });
  };

  const waitIfYielding = async (): Promise<void> => {
    if (!shouldYieldToCurrentCard) return;
    let cycles = 0;
    while (
      cycles < YIELD_MAX_WAIT_CYCLES &&
      !pauseRequested &&
      !cancelRequested &&
      shouldYieldToCurrentCard()
    ) {
      cycles += 1;
      await sleep(YIELD_CHECK_INTERVAL_MS);
    }
  };

  const analyzeSingleAsset = async (
    asset: CullAsset,
    engineFlags: QualityEngineFlag[],
  ): Promise<{ result: QualityAnalysisResult | null; fromCache: boolean }> => {
    // 非静态图片（视频）不进入图像质量分析，安全跳过计入已处理进度
    if (asset.mediaType !== 'photo') {
      return { result: null, fromCache: false };
    }

    const fingerprint = buildAssetQualityFingerprint(asset);

    if (source === 'demo') {
      const demoResult = getDemoQualityAnalysisResult(asset);
      await sleep(0);
      return { result: demoResult, fromCache: false };
    }

    if (skipCached) {
      const cached = getPersistedQualityEntry(asset.id, fingerprint, QUALITY_ENGINE_VERSION);
      if (cached) {
        return { result: cached, fromCache: true };
      }
    }

    const faceResult = getFaceResult?.(asset);
    const regions = buildSubjectQualityRegions(faceResult, asset.focusPoint);

    const analyzeOptions: AnalyzeQualityOptions = {
      assetId: asset.id,
      maxDimension: QUALITY_SCAN_MAX_DIMENSION,
      ...(regions.length > 0 ? { regions } : {}),
      engines: engineFlags,
    };

    if (source === 'local') {
      analyzeOptions.localIdentifier = asset.id;
      const result = analyzeOverride
        ? await analyzeOverride(analyzeOptions, asset)
        : await ImageQualityAnalyzer.analyzeQualityAsync(analyzeOptions);
      if (result) {
        recordPersistedQualityResult(result, fingerprint, QUALITY_ENGINE_VERSION);
      }
      return { result, fromCache: false };
    }

    // source === 'synology'
    const previewUrl = asset.previewUri ?? asset.thumbUri;
    if (!previewUrl && !downloadPreviewOverride) {
      return { result: null, fromCache: false };
    }

    const cacheKey = `${asset.id}_preview`;
    let localFileUri: string | null = null;
    if (downloadPreviewOverride) {
      localFileUri = await downloadPreviewOverride(asset);
    } else {
      if (!nasCfg) {
        throw new Error('缺少 NAS 连接配置，无法下载预览图');
      }
      localFileUri = await resolveNasVisionCacheUri(nasCfg, previewUrl!, cacheKey, {
        assetId: asset.id,
        ownerUserId: asset.ownerUserId,
        folderId: asset.folderId,
        mediaType: asset.mediaType,
        routeKind: nasCfg.resolvedRoute,
      });
    }

    if (!localFileUri) {
      return { result: null, fromCache: false };
    }

    const releaseUriLease = acquireCacheLease(localFileUri, 30_000);
    const releaseIdLease = acquireCacheLease(asset.id, 30_000);
    try {
      analyzeOptions.fileUri = localFileUri;
      const result = analyzeOverride
        ? await analyzeOverride(analyzeOptions, asset)
        : await ImageQualityAnalyzer.analyzeQualityAsync(analyzeOptions);
      if (result) {
        recordPersistedQualityResult(result, fingerprint, QUALITY_ENGINE_VERSION);
      }
      return { result, fromCache: false };
    } finally {
      releaseUriLease();
      releaseIdLease();
    }
  };

  const executeRun = async (): Promise<QualityScanProgress> => {
    pauseRequested = false;
    cancelRequested = false;

    const remainingTotal = Math.max(0, totalCount - currentOffset);
    const remainingBytes =
      source === 'synology' ? estimateNasScanBytes(remainingTotal) : 0;

    if (totalCount === 0 || currentOffset >= totalCount) {
      if (source !== 'demo' && totalCount > 0) {
        await clearQualityScanCheckpoint(scopeKey);
      }
      emitProgress({
        status: 'completed',
        scannedCount: totalCount,
        totalCount,
        currentOffset: totalCount,
        etaMs: 0,
        estimatedBytes: 0,
        errorMessage: undefined,
      });
      return { ...progress };
    }

    // 尊重原生模块能力：Web 或未集成原生模块时静默结束，不抛错
    const nativeSupported =
      source === 'demo' || Boolean(analyzeOverride) || ImageQualityAnalyzer.isSupported();
    if (!nativeSupported) {
      logLifecycleEvent(
        'quality_scan_unsupported',
        `当前平台不支持端侧图像质量分析，已静默跳过（source=${source}）`,
      );
      emitProgress({
        status: 'completed',
        scannedCount: currentOffset,
        totalCount,
        currentOffset,
        etaMs: 0,
        estimatedBytes: remainingBytes,
        unsupported: true,
        errorMessage: undefined,
      });
      return { ...progress };
    }

    const aestheticsSupported =
      source === 'demo'
        ? false
        : Boolean(analyzeOverride)
          ? false
          : ImageQualityAnalyzer.isAestheticsSupported();
    let nimaModelReady = false;
    if (source !== 'demo') {
      if (typeof options.nimaModelReady === 'boolean') {
        nimaModelReady = options.nimaModelReady;
      } else if (engine === 'nima' || engine === 'compare') {
        const nimaStatus = await inspectNimaModelsStatus().catch(() => null);
        nimaModelReady = Boolean(nimaStatus?.ready);
      }
    }
    const engineFlags = resolveNativeEngineFlags(aestheticsSupported, engine, nimaModelReady);

    if (source !== 'demo') {
      await ensureQualityIndexHydrated();
    }

    const batches = planQualityScanBatches(totalCount, currentOffset, batchSize);
    totalBatches = batches.length;

    const runStartedAt = Date.now();
    emitProgress({
      status: 'running',
      scannedCount,
      totalCount,
      currentOffset,
      batchIndex: 0,
      totalBatches,
      etaMs: null,
      estimatedBytes: remainingBytes,
      errorMessage: undefined,
      unsupported: false,
      nimaModelReady,
      failedCount,
      skippedCacheCount,
    });

    logActionEvent('cull.quality.scan_start', '开始智能初筛扫描', {
      meta: {
        source,
        engine,
        nimaModelReady,
        batchSize: String(batchSize),
        concurrency,
        routeKind: routeKind ?? 'none',
        totalCount,
        startOffset: currentOffset,
        batchCount: totalBatches,
        keepPreviewCached,
      },
    });

    try {
      for (let bIdx = 0; bIdx < batches.length; bIdx += 1) {
        if (pauseRequested || cancelRequested) break;

        const batch: QualityScanBatchPlan = batches[bIdx];
        batchIndex = bIdx;
        const batchResults: QualityAnalysisResult[] = [];
        const batchAssets = assets.slice(batch.offset, batch.endOffset);
        const completedFlags = new Array<boolean>(batchAssets.length).fill(false);
        let cursor = 0;

        const advanceSafeOffset = () => {
          let nextLocal = 0;
          while (nextLocal < completedFlags.length && completedFlags[nextLocal]) {
            nextLocal += 1;
          }
          const candidateOffset = batch.offset + nextLocal;
          if (candidateOffset > currentOffset) {
            currentOffset = candidateOffset;
          }
        };

        const worker = async () => {
          while (!pauseRequested && !cancelRequested) {
            const idx = cursor;
            cursor += 1;
            if (idx >= batchAssets.length) break;

            await waitIfYielding();
            if (pauseRequested || cancelRequested) break;

            const asset = batchAssets[idx];
            try {
              const { result, fromCache } = await analyzeSingleAsset(asset, engineFlags);
              if (fromCache) {
                skippedCacheCount += 1;
              }
              if (result) {
                batchResults.push(result);
              }
            } catch (err) {
              failedCount += 1;
              if (failedCount <= 3) {
                logLifecycleEvent(
                  'quality_scan_item_failed',
                  `单张质量分析失败（source=${source}, reason=${buildSanitizedErrorSummary(err)}）`,
                );
              }
            } finally {
              completedFlags[idx] = true;
              scannedCount = Math.min(totalCount, scannedCount + 1);
              processedInRun += 1;
              advanceSafeOffset();

              const totalElapsed = accumulatedElapsedMs + (Date.now() - runStartedAt);
              const etaMs = estimateScanEtaMs(processedInRun, totalCount - (scannedCount - processedInRun), totalElapsed);
              const nextEstimatedBytes =
                source === 'synology'
                  ? estimateNasScanBytes(Math.max(0, totalCount - currentOffset))
                  : 0;
              emitProgress({
                scannedCount,
                currentOffset,
                batchIndex: bIdx,
                totalBatches,
                etaMs,
                estimatedBytes: nextEstimatedBytes,
                failedCount,
                skippedCacheCount,
              });
            }
          }
        };

        const workers: Promise<void>[] = [];
        const workerCount = Math.min(concurrency, Math.max(1, batchAssets.length));
        for (let w = 0; w < workerCount; w += 1) {
          workers.push(worker());
        }
        await Promise.all(workers);

        // 按批落盘质量索引与回调增量结果
        if (batchResults.length > 0) {
          onBatchResults?.(batchResults);
        }
        if (source !== 'demo') {
          flushPersistedQualityIndexSync();
        }

        // 关闭「保留预览图」时提示后台 LRU 回收（非阻塞）
        if (source === 'synology' && !keepPreviewCached) {
          scheduleBackgroundCacheGc('foreground_idle', { tlsOnly: true });
        }

        const nextBatchNumber = baseBatchNumber + bIdx + 1;
        if (pauseRequested) {
          accumulatedElapsedMs += Date.now() - runStartedAt;
          if (source !== 'demo') {
            await saveQualityScanCheckpoint({
              scopeKey,
              offset: currentOffset,
              batchNumber: nextBatchNumber,
              engine,
              totalKnown: totalCount,
              updatedAt: Date.now(),
            });
          }
          emitProgress({
            status: 'paused',
            currentOffset,
            scannedCount: Math.max(scannedCount, currentOffset),
            etaMs: null,
          });
          logActionEvent('cull.quality.scan_paused', '智能初筛扫描已暂停', {
            meta: {
              source,
              engine,
              offset: currentOffset,
              totalCount,
              batchNumber: nextBatchNumber,
            },
          });
          return { ...progress };
        }

        if (cancelRequested) {
          accumulatedElapsedMs += Date.now() - runStartedAt;
          if (source !== 'demo') {
            await saveQualityScanCheckpoint({
              scopeKey,
              offset: currentOffset,
              batchNumber: nextBatchNumber,
              engine,
              totalKnown: totalCount,
              updatedAt: Date.now(),
            });
          }
          emitProgress({
            status: 'idle',
            currentOffset,
            scannedCount: currentOffset,
            etaMs: null,
          });
          return { ...progress };
        }

        // 批间更新断点，支持进程被杀后精确续扫
        if (source !== 'demo' && currentOffset < totalCount) {
          await saveQualityScanCheckpoint({
            scopeKey,
            offset: currentOffset,
            batchNumber: nextBatchNumber,
            engine,
            totalKnown: totalCount,
            updatedAt: Date.now(),
          });
        }
      }

      accumulatedElapsedMs += Date.now() - runStartedAt;
      if (source !== 'demo') {
        flushPersistedQualityIndexSync();
        await clearQualityScanCheckpoint(scopeKey);
      }
      baseBatchNumber += batches.length;

      emitProgress({
        status: 'completed',
        scannedCount: totalCount,
        totalCount,
        currentOffset: totalCount,
        batchIndex: Math.max(0, totalBatches - 1),
        totalBatches,
        etaMs: 0,
        estimatedBytes: 0,
        failedCount,
        skippedCacheCount,
      });

      logActionEvent('cull.quality.scan_done', '智能初筛扫描完成', {
        durationMs: accumulatedElapsedMs,
        meta: {
          source,
          engine,
          totalCount,
          failedCount,
          skippedCacheCount,
          keepPreviewCached,
        },
      });

      return { ...progress };
    } catch (err) {
      accumulatedElapsedMs += Date.now() - runStartedAt;
      const msg = buildSanitizedErrorSummary(err);
      if (source !== 'demo') {
        flushPersistedQualityIndexSync();
        await saveQualityScanCheckpoint({
          scopeKey,
          offset: currentOffset,
          batchNumber: baseBatchNumber + batchIndex,
          engine,
          totalKnown: totalCount,
          updatedAt: Date.now(),
        });
      }
      emitProgress({
        status: 'error',
        currentOffset,
        etaMs: null,
        errorMessage: msg,
      });
      return { ...progress };
    }
  };

  const launch = async (): Promise<QualityScanProgress> => {
    if (runningPromise) return runningPromise;
    runningPromise = executeRun().finally(() => {
      runningPromise = null;
    });
    return runningPromise;
  };

  return {
    start: launch,
    pause: () => {
      if (progress.status === 'running') {
        pauseRequested = true;
      }
    },
    resume: async () => {
      if (runningPromise) return runningPromise;
      return launch();
    },
    cancel: () => {
      cancelRequested = true;
      pauseRequested = false;
    },
    getProgress: () => ({ ...progress }),
  };
}

export async function runQualityScan(
  options: QualityScanRunnerOptions,
): Promise<QualityScanProgress> {
  const runner = createQualityScanRunner(options);
  return runner.start();
}
