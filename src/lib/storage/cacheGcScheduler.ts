/**
 * 非阻塞、fail-open 的后台图片缓存 GC 调度器与活跃 URI/资产租约注册表。
 * - 所有前后台触发均为 single-flight + pending coalescing，绝不阻塞看图/验脸热路径；
 * - 优先调度原生 utility 队列 `NasTlsClient.pruneImageCachesBackgroundAsync`；
 * - 若运行在 Web 或尚未集成该原生方法的旧包，优雅退回至已注册的 JS fallback pruner。
 */
import NasTlsClient from 'nas-tls-client';
import { Platform } from 'react-native';

import { logActionEvent } from '@/lib/diagnostics/appLogger';
import {
  DEFAULT_STORAGE_CACHE_POLICY,
  clampImageCacheMb,
  computeImageCacheByteBudgets,
  createCacheLeaseRegistry,
} from './storagePolicy';

export interface NativeCacheGcOptions {
  softLimitBytes: number;
  targetBytes: number;
  softLimitFiles: number;
  targetFiles: number;
  orphanTmpMinAgeMs?: number;
  minDeleteAgeMs?: number;
  tlsOnly?: boolean;
  force?: boolean;
  protectedKeys?: string[];
  protectedUris?: string[];
  useBackgroundTask?: boolean;
}

export interface NativeCacheGcResult {
  ran: boolean;
  skipped: boolean;
  cancelled: boolean;
  reason?: string;
  scannedBytes: number;
  scannedFiles: number;
  deletedCount: number;
  freedBytes: number;
  remainingBytes: number;
  remainingFiles: number;
  deletedUris: string[];
  durationMs: number;
}

export interface CacheGcStatus {
  running: boolean;
  lastRunAt: number | null;
  lastReason: string | null;
  lastFreedBytes: number;
  lastDeletedCount: number;
  lastCancelled: boolean;
  lastRemainingBytes: number | null;
  lastRemainingFiles: number | null;
}

export interface ScheduleBackgroundCacheGcOptions {
  force?: boolean;
  tlsOnly?: boolean;
  minCooldownMs?: number;
  maxImageCacheMb?: number;
  protectedKeys?: string[];
  protectedUris?: string[];
  useBackgroundTask?: boolean;
  orphanTmpMinAgeMs?: number;
  minDeleteAgeMs?: number;
  onDeletedUris?: (uris: string[]) => void;
}

export interface CacheGcRuntimeAdapter {
  getQuotaMb?: () => number;
  fallbackPrune?: (options: NativeCacheGcOptions) => Promise<NativeCacheGcResult>;
  onDidDeleteUris?: (deletedCount: number) => void;
}

type NativePruneModuleShape = {
  pruneImageCachesBackgroundAsync?: (
    options: NativeCacheGcOptions,
  ) => Promise<NativeCacheGcResult | null>;
};

const DEFAULT_LEASE_TTL_MS = 30_000;
const DEFAULT_COOLDOWN_MS = 25_000;
const INTERACTION_FALLBACK_TIMEOUT_MS = 1_500;
const WRITE_THRESHOLD_COUNT = 40;
const WRITE_THRESHOLD_BYTES = 32 * 1024 * 1024;

const FOREGROUND_DEFERRED_REASONS = new Set<string>([
  'foreground_watermark',
  'foreground_idle',
  'write_threshold',
]);

const COOLDOWN_BYPASS_REASONS = new Set<string>(['app_background', 'policy_update']);

const leaseRegistry = createCacheLeaseRegistry(DEFAULT_LEASE_TTL_MS);

/**
 * 申请活跃图片/资产缓存租约（支持引用计数与 TTL 自动过期）。
 * 所有未过期的租约都会在每次后台 GC 时自动加入 `protectedKeys` / `protectedUris`。
 */
export function acquireCacheLease(key: string, ttlMs = DEFAULT_LEASE_TTL_MS): () => void {
  return leaseRegistry.acquire(key, ttlMs);
}

export function getActiveCacheLeaseKeys(): string[] {
  return leaseRegistry.getActiveKeys();
}

let status: CacheGcStatus = {
  running: false,
  lastRunAt: null,
  lastReason: null,
  lastFreedBytes: 0,
  lastDeletedCount: 0,
  lastCancelled: false,
  lastRemainingBytes: null,
  lastRemainingFiles: null,
};

const statusListeners = new Set<(snapshot: CacheGcStatus) => void>();

export function getCacheGcStatus(): CacheGcStatus {
  return { ...status };
}

export function subscribeCacheGcStatus(
  listener: (snapshot: CacheGcStatus) => void,
): () => void {
  statusListeners.add(listener);
  return () => {
    statusListeners.delete(listener);
  };
}

function updateStatus(patch: Partial<CacheGcStatus>): void {
  status = { ...status, ...patch };
  const snapshot = { ...status };
  for (const listener of statusListeners) {
    try {
      listener(snapshot);
    } catch {
      // 忽略单个订阅者异常
    }
  }
}

let runtimeAdapter: CacheGcRuntimeAdapter = {};

export function registerCacheGcRuntime(adapter: CacheGcRuntimeAdapter): void {
  runtimeAdapter = { ...runtimeAdapter, ...adapter };
}

interface PendingGcRequest {
  reason: string;
  force: boolean;
  tlsOnly: boolean;
  maxImageCacheMb?: number;
  protectedKeys: Set<string>;
  protectedUris: Set<string>;
  useBackgroundTask: boolean;
  orphanTmpMinAgeMs?: number;
  minDeleteAgeMs?: number;
  onDeletedUrisCallbacks: Set<(uris: string[]) => void>;
  waiters: Array<(result: NativeCacheGcResult | null) => void>;
}

let isRunning = false;
let isInteractionScheduled = false;
let lastAttemptAt = 0;
let pendingRequest: PendingGcRequest | null = null;
let writesSinceLastCheck = 0;
let bytesSinceLastCheck = 0;

function shouldBypassCooldown(reason: string, force: boolean): boolean {
  return force || COOLDOWN_BYPASS_REASONS.has(reason);
}

function shouldDeferAfterInteractions(reason: string): boolean {
  return FOREGROUND_DEFERRED_REASONS.has(reason);
}

function createEmptyResult(reason: string): NativeCacheGcResult {
  return {
    ran: false,
    skipped: true,
    cancelled: false,
    reason,
    scannedBytes: 0,
    scannedFiles: 0,
    deletedCount: 0,
    freedBytes: 0,
    remainingBytes: 0,
    remainingFiles: 0,
    deletedUris: [],
    durationMs: 0,
  };
}

function mergeRequest(
  target: PendingGcRequest,
  reason: string,
  options: ScheduleBackgroundCacheGcOptions | undefined,
  waiter?: (result: NativeCacheGcResult | null) => void,
): void {
  // 若任意合并请求要求非 tlsOnly，则升级为全 5 桶扫描与裁剪
  target.tlsOnly = target.tlsOnly && Boolean(options?.tlsOnly);
  target.force = target.force || Boolean(options?.force);
  if (COOLDOWN_BYPASS_REASONS.has(reason) || reason === 'manual') {
    target.reason = reason;
  }
  if (options?.maxImageCacheMb !== undefined) {
    target.maxImageCacheMb = options.maxImageCacheMb;
  }
  if (options?.useBackgroundTask !== undefined) {
    target.useBackgroundTask = target.useBackgroundTask || options.useBackgroundTask;
  }
  if (options?.orphanTmpMinAgeMs !== undefined) {
    target.orphanTmpMinAgeMs =
      target.orphanTmpMinAgeMs === undefined
        ? options.orphanTmpMinAgeMs
        : Math.min(target.orphanTmpMinAgeMs, options.orphanTmpMinAgeMs);
  }
  if (options?.minDeleteAgeMs !== undefined) {
    target.minDeleteAgeMs =
      target.minDeleteAgeMs === undefined
        ? options.minDeleteAgeMs
        : Math.min(target.minDeleteAgeMs, options.minDeleteAgeMs);
  }
  if (options?.protectedKeys) {
    for (const key of options.protectedKeys) {
      if (key) target.protectedKeys.add(key);
    }
  }
  if (options?.protectedUris) {
    for (const uri of options.protectedUris) {
      if (uri) target.protectedUris.add(uri);
    }
  }
  if (options?.onDeletedUris) {
    target.onDeletedUrisCallbacks.add(options.onDeletedUris);
  }
  if (waiter) {
    target.waiters.push(waiter);
  }
}

function createPendingRequest(
  reason: string,
  options: ScheduleBackgroundCacheGcOptions | undefined,
  waiter?: (result: NativeCacheGcResult | null) => void,
): PendingGcRequest {
  const req: PendingGcRequest = {
    reason,
    force: Boolean(options?.force),
    tlsOnly: Boolean(options?.tlsOnly),
    maxImageCacheMb: options?.maxImageCacheMb,
    protectedKeys: new Set<string>(),
    protectedUris: new Set<string>(),
    useBackgroundTask: options?.useBackgroundTask !== false,
    orphanTmpMinAgeMs: options?.orphanTmpMinAgeMs,
    minDeleteAgeMs: options?.minDeleteAgeMs,
    onDeletedUrisCallbacks: new Set<(uris: string[]) => void>(),
    waiters: [],
  };
  mergeRequest(req, reason, options, waiter);
  return req;
}

function buildNativeOptions(req: PendingGcRequest): NativeCacheGcOptions {
  const rawQuotaMb =
    req.maxImageCacheMb ??
    runtimeAdapter.getQuotaMb?.() ??
    DEFAULT_STORAGE_CACHE_POLICY.maxImageCacheMb;
  const budgets = computeImageCacheByteBudgets(clampImageCacheMb(rawQuotaMb));

  const protectedKeys = new Set<string>(req.protectedKeys);
  const protectedUris = new Set<string>(req.protectedUris);

  for (const leaseKey of getActiveCacheLeaseKeys()) {
    protectedKeys.add(leaseKey);
    if (leaseKey.startsWith('file://') || leaseKey.startsWith('/')) {
      protectedUris.add(leaseKey);
    }
  }

  const opts: NativeCacheGcOptions = {
    softLimitBytes: budgets.maxTotalBytes,
    targetBytes: budgets.targetPruneBytes,
    softLimitFiles: budgets.maxTotalFiles,
    targetFiles: Math.round(budgets.maxTotalFiles * 0.8),
    tlsOnly: req.tlsOnly,
    force: req.force,
    protectedKeys: [...protectedKeys],
    protectedUris: [...protectedUris],
    useBackgroundTask: req.useBackgroundTask,
  };
  if (req.orphanTmpMinAgeMs !== undefined) {
    opts.orphanTmpMinAgeMs = req.orphanTmpMinAgeMs;
  }
  if (req.minDeleteAgeMs !== undefined) {
    opts.minDeleteAgeMs = req.minDeleteAgeMs;
  }
  return opts;
}

function logGcOutcome(
  kind: 'done' | 'skip' | 'fail',
  reason: string,
  result: NativeCacheGcResult | null,
  fallbackDurationMs: number,
  errorName?: string,
): void {
  try {
    const meta: Record<string, unknown> = {
      reason,
      deletedCount: result?.deletedCount ?? 0,
      freedBytes: result?.freedBytes ?? 0,
      remainingBytes: result?.remainingBytes ?? null,
      remainingFiles: result?.remainingFiles ?? null,
      cancelled: result?.cancelled ?? false,
      durationMs: result?.durationMs ?? fallbackDurationMs,
    };
    if (kind === 'skip' && result?.reason) {
      meta.skipReason = result.reason;
    }
    if (errorName) {
      meta.errorName = errorName;
    }
    if (kind === 'done') {
      logActionEvent(
        'storage.gc.done',
        `后台缓存清理完成（${reason}）：删除 ${result?.deletedCount ?? 0} 个文件`,
        { durationMs: result?.durationMs ?? fallbackDurationMs, meta },
      );
    } else if (kind === 'skip') {
      logActionEvent(
        'storage.gc.skip',
        `后台缓存清理跳过（${reason}：${result?.reason ?? 'skipped'}）`,
        { durationMs: result?.durationMs ?? fallbackDurationMs, meta },
      );
    } else {
      logActionEvent(
        'storage.gc.fail',
        `后台缓存清理失败（${reason}）`,
        { level: 'warn', durationMs: fallbackDurationMs, meta },
      );
    }
  } catch {
    // 日志异常不得影响主流程
  }
}

function runAfterInteractionsWithFallback(task: () => void): void {
  if (isInteractionScheduled) return;
  isInteractionScheduled = true;

  let fired = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let idleId: number | null = null;

  type IdleCallbackHost = {
    requestIdleCallback?: (cb: () => void, options?: { timeout?: number }) => number;
    cancelIdleCallback?: (id: number) => void;
  };
  const idleHost = globalThis as unknown as IdleCallbackHost;

  const fire = (): void => {
    if (fired) return;
    fired = true;
    isInteractionScheduled = false;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (idleId !== null && typeof idleHost.cancelIdleCallback === 'function') {
      try {
        idleHost.cancelIdleCallback(idleId);
      } catch {
        // 忽略取消异常
      }
      idleId = null;
    }
    task();
  };

  timer = setTimeout(fire, INTERACTION_FALLBACK_TIMEOUT_MS);

  try {
    if (typeof idleHost.requestIdleCallback === 'function') {
      idleId = idleHost.requestIdleCallback(fire, {
        timeout: INTERACTION_FALLBACK_TIMEOUT_MS,
      });
    } else {
      // RN 0.88 已移除 InteractionManager；无 requestIdleCallback 时短延迟让出当前帧后调度原生后台队列
      if (timer) clearTimeout(timer);
      timer = setTimeout(fire, 350);
    }
  } catch {
    fire();
  }
}

function resolveWaiters(
  waiters: readonly ((result: NativeCacheGcResult | null) => void)[],
  result: NativeCacheGcResult | null,
): void {
  for (const waiter of waiters) {
    try {
      waiter(result);
    } catch {
      // 忽略单个等待者异常
    }
  }
}

async function executePendingQueue(): Promise<void> {
  if (isRunning || !pendingRequest) return;

  const req = pendingRequest;
  pendingRequest = null;
  isRunning = true;
  lastAttemptAt = Date.now();
  writesSinceLastCheck = 0;
  bytesSinceLastCheck = 0;

  updateStatus({ running: true });
  const startedAt = Date.now();
  let result: NativeCacheGcResult | null = null;

  try {
    if (Platform.OS === 'web') {
      result = createEmptyResult('web_unsupported');
      logGcOutcome('skip', req.reason, result, Date.now() - startedAt);
    } else {
      const nativeOptions = buildNativeOptions(req);
      const nativeClient = NasTlsClient as unknown as NativePruneModuleShape;

      if (typeof nativeClient?.pruneImageCachesBackgroundAsync === 'function') {
        result = await nativeClient.pruneImageCachesBackgroundAsync(nativeOptions);
      } else if (runtimeAdapter.fallbackPrune) {
        result = await runtimeAdapter.fallbackPrune(nativeOptions);
      } else {
        result = createEmptyResult('native_unavailable');
      }

      if (!result) {
        result = createEmptyResult('empty_result');
        logGcOutcome('skip', req.reason, result, Date.now() - startedAt);
      } else if (result.ran) {
        if (result.deletedCount > 0) {
          try {
            runtimeAdapter.onDidDeleteUris?.(result.deletedCount);
          } catch {
            // 忽略失效通知异常
          }
        }
        if (result.deletedUris.length > 0) {
          for (const cb of req.onDeletedUrisCallbacks) {
            try {
              cb(result.deletedUris);
            } catch {
              // 忽略业务回调异常
            }
          }
        }
        updateStatus({
          lastRunAt: Date.now(),
          lastReason: req.reason,
          lastFreedBytes: Math.max(0, result.freedBytes),
          lastDeletedCount: Math.max(0, result.deletedCount),
          lastCancelled: Boolean(result.cancelled),
          lastRemainingBytes: result.remainingBytes,
          lastRemainingFiles: result.remainingFiles,
        });
        logGcOutcome('done', req.reason, result, Date.now() - startedAt);
      } else {
        updateStatus({
          lastRunAt: result.reason === 'already_running' ? status.lastRunAt : Date.now(),
          lastReason: result.reason === 'already_running' ? status.lastReason : req.reason,
          lastCancelled: Boolean(result.cancelled),
        });
        logGcOutcome('skip', req.reason, result, Date.now() - startedAt);
      }
    }
  } catch (err) {
    result = null;
    const errorName = err instanceof Error ? err.name : 'UnknownError';
    logGcOutcome('fail', req.reason, null, Date.now() - startedAt, errorName);
  } finally {
    isRunning = false;
    updateStatus({ running: false });
    resolveWaiters(req.waiters, result);

    // 若执行期间有新请求合并进入队列，立即串行续跑（保持 single-flight）
    const nextPending = pendingRequest as PendingGcRequest | null;
    if (nextPending) {
      if (shouldDeferAfterInteractions(nextPending.reason) && !nextPending.force) {
        runAfterInteractionsWithFallback(() => {
          void executePendingQueue();
        });
      } else {
        void executePendingQueue();
      }
    }
  }
}

function enqueueGcRequest(
  reason: string,
  options: ScheduleBackgroundCacheGcOptions | undefined,
  waiter?: (result: NativeCacheGcResult | null) => void,
): void {
  const force = Boolean(options?.force);
  const bypassCooldown = shouldBypassCooldown(reason, force);
  const minCooldownMs = Math.max(0, options?.minCooldownMs ?? DEFAULT_COOLDOWN_MS);

  // 仅在空闲且未显式 bypass 时执行冷却节流；已有 waiter 的显式调用直接入队
  if (
    !waiter &&
    !isRunning &&
    !pendingRequest &&
    !bypassCooldown &&
    lastAttemptAt > 0 &&
    Date.now() - lastAttemptAt < minCooldownMs
  ) {
    return;
  }

  if (pendingRequest) {
    mergeRequest(pendingRequest, reason, options, waiter);
  } else {
    pendingRequest = createPendingRequest(reason, options, waiter);
  }

  if (isRunning) {
    return;
  }

  if (shouldDeferAfterInteractions(pendingRequest.reason) && !pendingRequest.force) {
    runAfterInteractionsWithFallback(() => {
      void executePendingQueue();
    });
  } else {
    void executePendingQueue();
  }
}

/**
 *  fire-and-forget 调度后台缓存 GC：永不抛错、永不阻塞调用方。
 */
export function scheduleBackgroundCacheGc(
  reason: string,
  options?: ScheduleBackgroundCacheGcOptions,
): void {
  try {
    enqueueGcRequest(reason, options);
  } catch {
    // fail-open
  }
}

/**
 * 可 await 的 single-flight 后台缓存 GC 入口（供 storage-center / 策略变更等显式场景使用）。
 * 永不抛错，失败返回 `null`。
 */
export function runBackgroundCacheGcNow(
  reason: string,
  options?: ScheduleBackgroundCacheGcOptions,
): Promise<NativeCacheGcResult | null> {
  return new Promise<NativeCacheGcResult | null>((resolve) => {
    try {
      enqueueGcRequest(reason, options, resolve);
    } catch {
      resolve(null);
    }
  });
}

/**
 * 缓存写入计数通知：每累计 40 次写入或 32 MB 近似写入量，自动触发一次非阻塞后台检查。
 */
export function notifyCacheWrite(approxBytes = 0): void {
  try {
    writesSinceLastCheck += 1;
    if (Number.isFinite(approxBytes) && approxBytes > 0) {
      bytesSinceLastCheck += approxBytes;
    }
    if (
      writesSinceLastCheck >= WRITE_THRESHOLD_COUNT ||
      bytesSinceLastCheck >= WRITE_THRESHOLD_BYTES
    ) {
      writesSinceLastCheck = 0;
      bytesSinceLastCheck = 0;
      scheduleBackgroundCacheGc('write_threshold');
    }
  } catch {
    // fail-open
  }
}
