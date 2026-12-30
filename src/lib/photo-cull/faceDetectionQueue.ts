/**
 * 端侧人脸预检测并发调度器与 LRU 内存缓存（无 RN 运行时依赖，供 App 与 node --test 共用）：
 * - 最大并发严格限制为 2；
 * - 切卡更新检测窗口时自动丢弃尚未开始的过期低优请求；
 * - 命中 LRU 缓存时 0ms 同步返回。
 */
import type { FaceDetectionResult } from './types';

export interface FaceDetectionWindowTarget {
  assetId: string;
  priority: number;
  run: () => Promise<FaceDetectionResult | null>;
}

interface PendingJob {
  assetId: string;
  priority: number;
  epoch: number;
  run: () => Promise<FaceDetectionResult | null>;
  onResult?: (result: FaceDetectionResult) => void;
}

export class FaceDetectionLruQueue {
  private readonly maxCacheEntries: number;
  private readonly maxConcurrency: number;
  private readonly cache = new Map<string, FaceDetectionResult>();
  private readonly inFlightIds = new Set<string>();
  private readonly waitersByAssetId = new Map<
    string,
    ((result: FaceDetectionResult) => void)[]
  >();
  private pendingJobs: PendingJob[] = [];
  private activeCount = 0;
  private epoch = 0;

  constructor(options: { maxCacheEntries?: number; maxConcurrency?: number } = {}) {
    this.maxCacheEntries = Math.max(8, options.maxCacheEntries ?? 128);
    this.maxConcurrency = Math.max(1, Math.min(4, options.maxConcurrency ?? 2));
  }

  getCached(assetId: string): FaceDetectionResult | null {
    const hit = this.cache.get(assetId);
    if (!hit) return null;
    // 刷新 LRU 顺序
    this.cache.delete(assetId);
    this.cache.set(assetId, hit);
    return hit;
  }

  setCached(result: FaceDetectionResult): void {
    if (this.cache.has(result.assetId)) {
      this.cache.delete(result.assetId);
    }
    this.cache.set(result.assetId, result);
    while (this.cache.size > this.maxCacheEntries) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey === undefined) break;
      this.cache.delete(oldestKey);
    }
  }

  getCacheSize(): number {
    return this.cache.size;
  }

  clear(): void {
    this.epoch += 1;
    this.pendingJobs = [];
    this.waitersByAssetId.clear();
    this.cache.clear();
  }

  /**
   * 登记最新窗口目标（如 currentIndex 与 currentIndex + 1）：
   * - 清空队列中所有未启动的旧窗口任务（自动取消过期低优请求）；
   * - 对未命中缓存且未在飞的任务按 priority 升序排队。
   */
  scheduleWindow(
    targets: readonly FaceDetectionWindowTarget[],
    onResult?: (result: FaceDetectionResult) => void,
  ): void {
    this.epoch += 1;
    const currentEpoch = this.epoch;
    this.pendingJobs = [];

    const ordered = [...targets].sort((a, b) => a.priority - b.priority);
    for (const target of ordered) {
      const cached = this.getCached(target.assetId);
      if (cached) {
        onResult?.(cached);
        continue;
      }
      if (this.inFlightIds.has(target.assetId)) {
        if (onResult) {
          const list = this.waitersByAssetId.get(target.assetId) ?? [];
          list.push(onResult);
          this.waitersByAssetId.set(target.assetId, list);
        }
        continue;
      }
      if (this.pendingJobs.some((j) => j.assetId === target.assetId)) {
        continue;
      }
      this.pendingJobs.push({
        assetId: target.assetId,
        priority: target.priority,
        epoch: currentEpoch,
        run: target.run,
        onResult,
      });
    }

    this.pump();
  }

  private pump(): void {
    while (this.activeCount < this.maxConcurrency && this.pendingJobs.length > 0) {
      const job = this.pendingJobs.shift();
      if (!job) break;
      if (job.epoch !== this.epoch) continue;
      if (this.cache.has(job.assetId) || this.inFlightIds.has(job.assetId)) {
        continue;
      }

      this.activeCount += 1;
      this.inFlightIds.add(job.assetId);
      void (async () => {
        try {
          const res = await job.run();
          if (res) {
            this.setCached(res);
            job.onResult?.(res);
            const waiters = this.waitersByAssetId.get(job.assetId);
            if (waiters) {
              for (const cb of waiters) cb(res);
            }
          }
        } catch {
          // 检测失败静默降级，不阻断滑卡主流程
        } finally {
          this.inFlightIds.delete(job.assetId);
          this.waitersByAssetId.delete(job.assetId);
          this.activeCount = Math.max(0, this.activeCount - 1);
          this.pump();
        }
      })();
    }
  }
}
