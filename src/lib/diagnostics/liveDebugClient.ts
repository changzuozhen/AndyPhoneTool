import { type AppLogEntry } from './logFormat';
import { subscribeNewLogEntry } from './appLogger';

export interface LiveDebugCommandPayload {
  id: string;
  action: string;
  args?: Record<string, unknown>;
}

export interface LiveDebugCommandResult {
  id: string;
  action: string;
  ok: boolean;
  result?: unknown;
  error?: string;
  elapsedMs?: number;
  finishedAt: string;
}

export interface LiveDebugBridgeState {
  status: 'disconnected' | 'connecting' | 'connected' | 'error';
  serverUrl: string | null;
  lastHeartbeatAt: number | null;
  lastError: string | null;
  sentEventsCount: number;
  executedCommandsCount: number;
}

export interface ConnectLiveDebugOptions {
  token?: string;
  getInitialPayload?: () => unknown;
  onCommand?: (cmd: LiveDebugCommandPayload) => Promise<{
    ok: boolean;
    result?: unknown;
    error?: string;
    elapsedMs?: number;
  }>;
}

let bridgeState: LiveDebugBridgeState = {
  status: 'disconnected',
  serverUrl: null,
  lastHeartbeatAt: null,
  lastError: null,
  sentEventsCount: 0,
  executedCommandsCount: 0,
};

const bridgeListeners = new Set<() => void>();
let activeSessionToken = 0;
let activeServerUrl: string | null = null;
let activeAuthToken: string | undefined;
let activeAbortController: AbortController | null = null;
let unsubNewLog: (() => void) | null = null;
let pendingLogQueue: AppLogEntry[] = [];
let flushQueueTimer: ReturnType<typeof setTimeout> | null = null;
let activeOnCommand: ConnectLiveDebugOptions['onCommand'];

function updateBridgeState(patch: Partial<LiveDebugBridgeState>): void {
  bridgeState = { ...bridgeState, ...patch };
  for (const fn of bridgeListeners) {
    try {
      fn();
    } catch {
      // 忽略异常
    }
  }
}

export function getLiveDebugBridgeState(): LiveDebugBridgeState {
  return { ...bridgeState };
}

export function subscribeLiveDebugBridge(listener: () => void): () => void {
  bridgeListeners.add(listener);
  return () => {
    bridgeListeners.delete(listener);
  };
}

function buildHeaders(token?: string): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (token) {
    headers['x-diag-token'] = token;
  }
  return headers;
}

async function postJson(
  url: string,
  payload: unknown,
  token?: string,
  timeoutMs = 5_000
): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: buildHeaders(token),
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    return res.ok;
  } catch (err) {
    updateBridgeState({
      lastError: err instanceof Error ? err.message : String(err),
    });
    return false;
  } finally {
    clearTimeout(timer);
  }
}

async function flushPendingEvents(sessionToken: number): Promise<void> {
  if (flushQueueTimer) {
    clearTimeout(flushQueueTimer);
    flushQueueTimer = null;
  }
  if (sessionToken !== activeSessionToken || !activeServerUrl || pendingLogQueue.length === 0) {
    return;
  }
  const batch = pendingLogQueue.splice(0, 50);
  const ok = await postJson(
    `${activeServerUrl}/events`,
    { type: 'logs', entries: batch, sentAt: new Date().toISOString() },
    activeAuthToken
  );
  if (sessionToken !== activeSessionToken) return;
  if (ok) {
    updateBridgeState({
      status: 'connected',
      lastHeartbeatAt: Date.now(),
      lastError: null,
      sentEventsCount: bridgeState.sentEventsCount + batch.length,
    });
  } else {
    // 放回队列头避免丢失（最多保留 200 条）
    pendingLogQueue = [...batch, ...pendingLogQueue].slice(-200);
    updateBridgeState({ status: 'error' });
  }
}

function scheduleQueueFlush(sessionToken: number): void {
  if (flushQueueTimer) return;
  flushQueueTimer = setTimeout(() => {
    void flushPendingEvents(sessionToken);
  }, 250);
}

async function runPollLoop(sessionToken: number): Promise<void> {
  let consecutiveFailures = 0;
  while (sessionToken === activeSessionToken && activeServerUrl) {
    const serverUrl = activeServerUrl;
    const token = activeAuthToken;
    const controller = new AbortController();
    activeAbortController = controller;
    const timeoutId = setTimeout(() => controller.abort(), 22_000);
    try {
      const res = await fetch(`${serverUrl}/next-command`, {
        method: 'GET',
        headers: buildHeaders(token),
        signal: controller.signal,
      });
      clearTimeout(timeoutId);
      if (sessionToken !== activeSessionToken) break;

      if (res.status === 204) {
        consecutiveFailures = 0;
        updateBridgeState({
          status: 'connected',
          lastHeartbeatAt: Date.now(),
          lastError: null,
        });
        continue;
      }

      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }

      consecutiveFailures = 0;
      const body = (await res.json()) as { command?: LiveDebugCommandPayload | null };
      updateBridgeState({
        status: 'connected',
        lastHeartbeatAt: Date.now(),
        lastError: null,
      });

      if (body?.command && body.command.action && activeOnCommand) {
        const cmd = body.command;
        const execOutcome = await activeOnCommand(cmd);
        const reply: LiveDebugCommandResult = {
          id: cmd.id,
          action: cmd.action,
          ok: execOutcome.ok,
          ...(execOutcome.result !== undefined ? { result: execOutcome.result } : {}),
          ...(execOutcome.error ? { error: execOutcome.error } : {}),
          ...(execOutcome.elapsedMs !== undefined ? { elapsedMs: execOutcome.elapsedMs } : {}),
          finishedAt: new Date().toISOString(),
        };
        await postJson(`${serverUrl}/command-result`, reply, token);
        if (sessionToken === activeSessionToken) {
          updateBridgeState({
            executedCommandsCount: bridgeState.executedCommandsCount + 1,
          });
        }
      }
    } catch (err) {
      clearTimeout(timeoutId);
      if (sessionToken !== activeSessionToken) break;
      consecutiveFailures += 1;
      const msg = err instanceof Error ? err.message : String(err);
      updateBridgeState({
        status: 'error',
        lastError: msg.includes('Aborted') ? '等待指令超时，重试中' : msg,
      });
      const backoffMs = Math.min(8_000, 1_000 * consecutiveFailures);
      await new Promise((resolve) => setTimeout(resolve, backoffMs));
    }
  }
}

export async function connectLiveDebugServer(
  rawServerUrl: string,
  options?: ConnectLiveDebugOptions
): Promise<LiveDebugBridgeState> {
  const cleanUrl = rawServerUrl.trim().replace(/\/+$/, '');
  if (!/^https?:\/\/.+/i.test(cleanUrl)) {
    updateBridgeState({
      status: 'error',
      lastError: 'Live Server 地址必须以 http:// 或 https:// 开头',
    });
    return getLiveDebugBridgeState();
  }

  disconnectLiveDebugServer();

  activeSessionToken += 1;
  const sessionToken = activeSessionToken;
  activeServerUrl = cleanUrl;
  activeAuthToken = options?.token;
  activeOnCommand = options?.onCommand;
  pendingLogQueue = [];

  updateBridgeState({
    status: 'connecting',
    serverUrl: cleanUrl,
    lastError: null,
    sentEventsCount: 0,
    executedCommandsCount: 0,
  });

  unsubNewLog = subscribeNewLogEntry((entry) => {
    if (sessionToken !== activeSessionToken) return;
    pendingLogQueue.push(entry);
    if (pendingLogQueue.length > 200) {
      pendingLogQueue = pendingLogQueue.slice(-200);
    }
    scheduleQueueFlush(sessionToken);
  });

  const helloPayload = options?.getInitialPayload ? options.getInitialPayload() : {};
  const helloOk = await postJson(
    `${cleanUrl}/events`,
    { type: 'hello', payload: helloPayload, sentAt: new Date().toISOString() },
    options?.token
  );
  if (sessionToken !== activeSessionToken) {
    return getLiveDebugBridgeState();
  }

  updateBridgeState({
    status: helloOk ? 'connected' : 'error',
    lastHeartbeatAt: helloOk ? Date.now() : bridgeState.lastHeartbeatAt,
    lastError: helloOk ? null : bridgeState.lastError ?? '无法连接 Live Debug Server',
  });

  void runPollLoop(sessionToken);
  return getLiveDebugBridgeState();
}

export async function pushLiveDebugSnapshot(payload: unknown): Promise<boolean> {
  if (!activeServerUrl || bridgeState.status === 'disconnected') {
    return false;
  }
  const ok = await postJson(
    `${activeServerUrl}/events`,
    { type: 'snapshot', payload, sentAt: new Date().toISOString() },
    activeAuthToken
  );
  if (ok) {
    updateBridgeState({
      status: 'connected',
      lastHeartbeatAt: Date.now(),
      lastError: null,
    });
  }
  return ok;
}

export function disconnectLiveDebugServer(reason?: string): LiveDebugBridgeState {
  activeSessionToken += 1;
  activeServerUrl = null;
  activeAuthToken = undefined;
  activeOnCommand = undefined;
  pendingLogQueue = [];
  if (flushQueueTimer) {
    clearTimeout(flushQueueTimer);
    flushQueueTimer = null;
  }
  if (unsubNewLog) {
    unsubNewLog();
    unsubNewLog = null;
  }
  if (activeAbortController) {
    try {
      activeAbortController.abort();
    } catch {
      // 忽略
    }
    activeAbortController = null;
  }
  updateBridgeState({
    status: 'disconnected',
    serverUrl: null,
    lastError: reason ?? null,
  });
  return getLiveDebugBridgeState();
}
