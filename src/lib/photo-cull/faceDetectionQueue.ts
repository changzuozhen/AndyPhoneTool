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
  run: (emitStage?: (partial: FaceDetectionResult) => void) => Promise<FaceDetectionResult | null>;
}

export interface FaceDetectionWindowOffset {
  offset: number;
  priority: number;
}

const FORWARD_WINDOW_OFFSETS: readonly FaceDetectionWindowOffset[] = [
  { offset: 0, priority: 0 },
  { offset: 1, priority: 1 },
  { offset: 2, priority: 2 },
  { offset: 3, priority: 3 },
  { offset: 4, priority: 4 },
  { offset: -1, priority: 5 },
  { offset: -2, priority: 6 },
];

const BACKWARD_WINDOW_OFFSETS: readonly FaceDetectionWindowOffset[] = [
  { offset: 0, priority: 0 },
  { offset: -1, priority: 1 },
  { offset: -2, priority: 2 },
  { offset: -3, priority: 3 },
  { offset: -4, priority: 4 },
  { offset: 1, priority: 5 },
  { offset: 2, priority: 6 },
];

export function planFaceDetectionWindowOffsets(
  direction: 'forward' | 'backward',
): readonly FaceDetectionWindowOffset[] {
  return direction === 'backward' ? BACKWARD_WINDOW_OFFSETS : FORWARD_WINDOW_OFFSETS;
}

interface PendingJob {
  assetId: string;
  priority: number;
  epoch: number;
  run: (emitStage?: (partial: FaceDetectionResult) => void) => Promise<FaceDetectionResult | null>;
  onResult?: (result: FaceDetectionResult) => void;
}

export class FaceDetectionLruQueue {
  private readonly maxCacheEntries: number;
  private readonly maxConcurrency: number;
  private readonly cache = new Map<string, FaceDetectionResult>();
  private readonly inFlightIds = new Set<string>();
  private readonly inFlightTokens = new Map<string, object>();
  private readonly waitersByAssetId = new Map<
    string,
    ((result: FaceDetectionResult) => void)[]
  >();
  private readonly stateListeners = new Set<() => void>();
  private pendingJobs: PendingJob[] = [];
  private activeCount = 0;
  private epoch = 0;

  constructor(options: { maxCacheEntries?: number; maxConcurrency?: number } = {}) {
    this.maxCacheEntries = Math.max(8, options.maxCacheEntries ?? 512);
    this.maxConcurrency = Math.max(1, Math.min(4, options.maxConcurrency ?? 2));
  }

  subscribeState(listener: () => void): () => void {
    this.stateListeners.add(listener);
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  private notifyStateListeners(): void {
    for (const listener of this.stateListeners) {
      try {
        listener();
      } catch {
        // 忽略订阅者异常，保证调度主链路不受影响
      }
    }
  }

  isAssetActiveOrPending(assetId: string): boolean {
    if (this.inFlightIds.has(assetId)) return true;
    return this.pendingJobs.some((job) => job.assetId === assetId);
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
    const existing = this.cache.get(result.assetId);
    // 防止粗检测结果意外覆盖已有的完整检测结果
    if (existing && existing.precision !== 'coarse' && result.precision === 'coarse') {
      return;
    }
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

  removeByPrefix(prefix: string): void {
    if (!prefix) return;
    let changed = false;

    for (const key of [...this.cache.keys()]) {
      if (key.startsWith(prefix)) {
        this.cache.delete(key);
        changed = true;
      }
    }

    const prevPendingLen = this.pendingJobs.length;
    this.pendingJobs = this.pendingJobs.filter((job) => !job.assetId.startsWith(prefix));
    if (this.pendingJobs.length !== prevPendingLen) {
      changed = true;
    }

    for (const key of [...this.waitersByAssetId.keys()]) {
      if (key.startsWith(prefix)) {
        this.waitersByAssetId.delete(key);
        changed = true;
      }
    }

    for (const key of [...this.inFlightTokens.keys()]) {
      if (key.startsWith(prefix)) {
        this.inFlightTokens.delete(key);
        changed = true;
      }
    }

    if (changed) {
      this.notifyStateListeners();
    }
  }

  clear(): void {
    this.epoch += 1;
    this.pendingJobs = [];
    this.waitersByAssetId.clear();
    this.inFlightTokens.clear();
    this.cache.clear();
    this.notifyStateListeners();
  }

  /**
   * 登记最新窗口目标（如 currentIndex 与前后预热窗口）：
   * - 清空队列中所有未启动的旧窗口任务（自动取消过期低优请求）；
   * - 对完整结果命中缓存时 0ms 同步返回；粗检测命中时先立即回调，仍排队升级为 full；
   * - 对未完成 full 的任务按 priority 升序排队。
   */
  scheduleWindow(
    targets: readonly FaceDetectionWindowTarget[],
    onResult?: (result: FaceDetectionResult) => void,
  ): void {
    this.epoch += 1;
    const currentEpoch = this.epoch;
    const hadPending = this.pendingJobs.length > 0;
    this.pendingJobs = [];

    const ordered = [...targets].sort((a, b) => a.priority - b.priority);
    for (const target of ordered) {
      const cached = this.getCached(target.assetId);
      if (cached) {
        onResult?.(cached);
        if (cached.precision !== 'coarse') {
          continue;
        }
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

    if (hadPending || this.pendingJobs.length > 0) {
      this.notifyStateListeners();
    }
    this.pump();
  }

  private pump(): void {
    while (this.activeCount < this.maxConcurrency && this.pendingJobs.length > 0) {
      const job = this.pendingJobs.shift();
      if (!job) break;
      if (job.epoch !== this.epoch) continue;
      const existingCached = this.cache.get(job.assetId);
      if ((existingCached && existingCached.precision !== 'coarse') || this.inFlightIds.has(job.assetId)) {
        continue;
      }

      const runToken = {};
      this.activeCount += 1;
      this.inFlightIds.add(job.assetId);
      this.inFlightTokens.set(job.assetId, runToken);
      this.notifyStateListeners();

      const emitStage = (partial: FaceDetectionResult): void => {
        if (this.inFlightTokens.get(job.assetId) !== runToken) return;
        if (partial.precision === 'coarse' && !this.cache.get(job.assetId)) {
          this.setCached(partial);
          job.onResult?.(partial);
          const waiters = this.waitersByAssetId.get(job.assetId);
          if (waiters) {
            for (const cb of [...waiters]) cb(partial);
          }
          this.notifyStateListeners();
        }
      };

      void (async () => {
        try {
          const res = await job.run(emitStage);
          if (res && this.inFlightTokens.get(job.assetId) === runToken) {
            const before = this.cache.get(job.assetId);
            const shouldSkipDowngrade =
              before !== undefined &&
              before.precision !== 'coarse' &&
              res.precision === 'coarse';
            if (!shouldSkipDowngrade) {
              this.setCached(res);
              job.onResult?.(res);
              const waiters = this.waitersByAssetId.get(job.assetId);
              if (waiters) {
                for (const cb of [...waiters]) cb(res);
              }
            }
          }
        } catch {
          // 检测失败静默降级，不阻断滑卡主流程
        } finally {
          const isCurrentRun = this.inFlightTokens.get(job.assetId) === runToken;
          if (isCurrentRun) {
            this.inFlightTokens.delete(job.assetId);
            this.inFlightIds.delete(job.assetId);
            this.waitersByAssetId.delete(job.assetId);
          } else {
            this.inFlightIds.delete(job.assetId);
          }
          this.activeCount = Math.max(0, this.activeCount - 1);
          this.notifyStateListeners();
          this.pump();
        }
      })();
    }
  }
}
