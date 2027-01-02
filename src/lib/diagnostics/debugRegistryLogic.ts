/**
 * 全局调试注册表与控制协议解析逻辑（零外部运行时依赖，便于 Node 单测直接加载）。
 */

export type DebugActionArgs = Record<string, unknown>;

export interface DebugActionDefinition {
  name: string;
  label: string;
  description?: string;
  group?: 'logs' | 'cache' | 'nav' | 'fault' | 'bridge' | 'page' | string;
  dangerous?: boolean;
  run: (args?: DebugActionArgs) => Promise<unknown> | unknown;
}

export interface DebugActionSummary {
  name: string;
  label: string;
  description?: string;
  group: string;
  dangerous: boolean;
}

export type DebugSnapshotProvider = {
  id: string;
  label?: string;
  getSnapshot: () => unknown;
};

export type DebugActionResult =
  | { ok: true; action: string; result: unknown; elapsedMs: number }
  | { ok: false; action: string; error: string; elapsedMs: number };

export interface DebugRegistryOptions {
  sanitize?: (value: unknown) => unknown;
}

export interface DebugRegistry {
  registerSnapshotProvider: (id: string, getSnapshot: () => unknown, label?: string) => () => void;
  registerAction: (def: DebugActionDefinition) => () => void;
  registerActions: (defs: DebugActionDefinition[]) => () => void;
  listActions: () => DebugActionSummary[];
  listSnapshotKeys: () => string[];
  collectSnapshots: () => Record<string, unknown>;
  executeAction: (name: string, args?: DebugActionArgs) => Promise<DebugActionResult>;
  subscribe: (listener: () => void) => () => void;
}

export function createDebugRegistry(options?: DebugRegistryOptions): DebugRegistry {
  const snapshots = new Map<string, DebugSnapshotProvider>();
  const actions = new Map<string, DebugActionDefinition>();
  const listeners = new Set<() => void>();
  const sanitize = options?.sanitize ?? ((v: unknown) => v);

  const notify = () => {
    for (const listener of listeners) {
      try {
        listener();
      } catch {
        // 忽略订阅者异常
      }
    }
  };

  const registerSnapshotProvider = (
    id: string,
    getSnapshot: () => unknown,
    label?: string
  ): (() => void) => {
    const cleanId = id.trim();
    if (!cleanId) {
      return () => {};
    }
    const provider: DebugSnapshotProvider = { id: cleanId, label, getSnapshot };
    snapshots.set(cleanId, provider);
    notify();
    return () => {
      if (snapshots.get(cleanId) === provider) {
        snapshots.delete(cleanId);
        notify();
      }
    };
  };

  const registerAction = (def: DebugActionDefinition): (() => void) => {
    const cleanName = def.name.trim();
    if (!cleanName) {
      return () => {};
    }
    const stored: DebugActionDefinition = { ...def, name: cleanName };
    actions.set(cleanName, stored);
    notify();
    return () => {
      if (actions.get(cleanName) === stored) {
        actions.delete(cleanName);
        notify();
      }
    };
  };

  const registerActions = (defs: DebugActionDefinition[]): (() => void) => {
    const disposers = defs.map((def) => registerAction(def));
    return () => {
      for (const dispose of disposers) {
        dispose();
      }
    };
  };

  const listActions = (): DebugActionSummary[] => {
    return Array.from(actions.values())
      .map((item) => ({
        name: item.name,
        label: item.label,
        ...(item.description ? { description: item.description } : {}),
        group: item.group ?? 'page',
        dangerous: Boolean(item.dangerous),
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  };

  const listSnapshotKeys = (): string[] => {
    return Array.from(snapshots.keys()).sort();
  };

  const collectSnapshots = (): Record<string, unknown> => {
    const output: Record<string, unknown> = {};
    for (const [key, provider] of snapshots.entries()) {
      try {
        output[key] = sanitize(provider.getSnapshot());
      } catch (err) {
        output[key] = {
          _error: err instanceof Error ? err.message : String(err),
        };
      }
    }
    return output;
  };

  const executeAction = async (
    name: string,
    args?: DebugActionArgs
  ): Promise<DebugActionResult> => {
    const start = Date.now();
    const target = actions.get(name.trim());
    if (!target) {
      return {
        ok: false,
        action: name,
        error: `未知调试动作: ${name}`,
        elapsedMs: Date.now() - start,
      };
    }
    try {
      const result = await target.run(args);
      return {
        ok: true,
        action: target.name,
        result: sanitize(result ?? { done: true }),
        elapsedMs: Date.now() - start,
      };
    } catch (err) {
      return {
        ok: false,
        action: target.name,
        error: err instanceof Error ? err.message : String(err),
        elapsedMs: Date.now() - start,
      };
    }
  };

  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  return {
    registerSnapshotProvider,
    registerAction,
    registerActions,
    listActions,
    listSnapshotKeys,
    collectSnapshots,
    executeAction,
    subscribe,
  };
}

// ---------- 单次 Synology 故障注入状态 ----------

export interface SynologyFaultConfig {
  errorCode: number | null;
  latencyMs: number | null;
  apiMatch: string | null;
  excludeAuthLogin: boolean;
  remainingCount: number;
  setAt: number;
}

export interface ConsumedSynologyFault {
  injectedErrorCode?: number;
  extraLatencyMs: number;
}

let activeSynologyFault: SynologyFaultConfig | null = null;
const faultListeners = new Set<() => void>();

function notifyFaultListeners(): void {
  for (const fn of faultListeners) {
    try {
      fn();
    } catch {
      // 忽略异常
    }
  }
}

export function subscribeSynologyFault(listener: () => void): () => void {
  faultListeners.add(listener);
  return () => {
    faultListeners.delete(listener);
  };
}

export function getSynologyFaultState(): SynologyFaultConfig | null {
  return activeSynologyFault ? { ...activeSynologyFault } : null;
}

export function setSynologyFaultState(
  input: Partial<Omit<SynologyFaultConfig, 'setAt'>>
): SynologyFaultConfig {
  const count =
    typeof input.remainingCount === 'number' && Number.isFinite(input.remainingCount)
      ? Math.max(1, Math.floor(input.remainingCount))
      : 1;
  activeSynologyFault = {
    errorCode:
      typeof input.errorCode === 'number' && Number.isFinite(input.errorCode)
        ? Math.floor(input.errorCode)
        : null,
    latencyMs:
      typeof input.latencyMs === 'number' && Number.isFinite(input.latencyMs) && input.latencyMs > 0
        ? Math.floor(input.latencyMs)
        : null,
    apiMatch: typeof input.apiMatch === 'string' && input.apiMatch.trim() ? input.apiMatch.trim() : null,
    excludeAuthLogin: input.excludeAuthLogin !== false,
    remainingCount: count,
    setAt: Date.now(),
  };
  notifyFaultListeners();
  return { ...activeSynologyFault };
}

export function resetSynologyFaultState(): void {
  if (!activeSynologyFault) return;
  activeSynologyFault = null;
  notifyFaultListeners();
}

export function consumeSynologyFaultBeforeRequest(apiName: string): ConsumedSynologyFault | null {
  if (!activeSynologyFault) return null;
  const cleanApi = apiName.trim();
  if (activeSynologyFault.excludeAuthLogin && cleanApi === 'SYNO.API.Auth') {
    return null;
  }
  if (activeSynologyFault.apiMatch && !cleanApi.includes(activeSynologyFault.apiMatch)) {
    return null;
  }

  const result: ConsumedSynologyFault = {
    extraLatencyMs: activeSynologyFault.latencyMs ?? 0,
    ...(typeof activeSynologyFault.errorCode === 'number'
      ? { injectedErrorCode: activeSynologyFault.errorCode }
      : {}),
  };

  const nextRemaining = activeSynologyFault.remainingCount - 1;
  if (nextRemaining <= 0) {
    activeSynologyFault = null;
  } else {
    activeSynologyFault = {
      ...activeSynologyFault,
      remainingCount: nextRemaining,
    };
  }
  notifyFaultListeners();
  return result;
}

// ---------- URL 控制协议解析 ----------
// SSOT: src/constants/debugBridgeContract.ts
// 因根 tsconfig.json 未开启 allowImportingTsExtensions 且本文件由 Node --test 原生 strip-types 直载，
// 此处保留同值常量镜像，并由 tests/diagnostics-bridge.test.mts 强制校验与 SSOT 逐字一致。

export const DEBUG_CONTROL_SCHEME = 'andyphonetool';
export const DEBUG_CONTROL_HOST = 'debug-ctl';
export const DEBUG_CONTROL_URL_PREFIX = `${DEBUG_CONTROL_SCHEME}://${DEBUG_CONTROL_HOST}`;

export interface ParsedDebugControlUrl {
  rawUrl: string;
  id?: string;
  action?: string;
  args?: DebugActionArgs;
  mailbox: boolean;
  serverUrl?: string;
  token?: string;
}

export function isDebugControlUrl(rawUrl: string | null | undefined): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim().toLowerCase();
  return (
    trimmed.startsWith(`${DEBUG_CONTROL_SCHEME}://${DEBUG_CONTROL_HOST}`) ||
    trimmed.startsWith(`/${DEBUG_CONTROL_HOST}`) ||
    trimmed.startsWith(`${DEBUG_CONTROL_HOST}?`) ||
    trimmed === DEBUG_CONTROL_HOST
  );
}

function parseQueryString(query: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!query) return out;
  for (const part of query.split('&')) {
    if (!part) continue;
    const eqIdx = part.indexOf('=');
    const rawKey = eqIdx >= 0 ? part.slice(0, eqIdx) : part;
    const rawVal = eqIdx >= 0 ? part.slice(eqIdx + 1) : '';
    try {
      const k = decodeURIComponent(rawKey.replace(/\+/g, ' '));
      const v = decodeURIComponent(rawVal.replace(/\+/g, ' '));
      if (k) out[k] = v;
    } catch {
      // 忽略无效 percent-encoding
    }
  }
  return out;
}

export function parseDebugControlUrl(rawUrl: string): ParsedDebugControlUrl | null {
  if (!isDebugControlUrl(rawUrl)) return null;
  const qIdx = rawUrl.indexOf('?');
  const query = qIdx >= 0 ? rawUrl.slice(qIdx + 1) : '';
  const params = parseQueryString(query);

  let parsedArgs: DebugActionArgs | undefined;
  if (params.args) {
    try {
      const candidate = JSON.parse(params.args) as unknown;
      if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
        parsedArgs = candidate as DebugActionArgs;
      }
    } catch {
      parsedArgs = { _rawArgs: params.args };
    }
  }

  return {
    rawUrl,
    ...(params.id ? { id: params.id } : {}),
    ...(params.action ? { action: params.action } : {}),
    ...(parsedArgs ? { args: parsedArgs } : {}),
    mailbox: params.mailbox === '1' || params.mailbox === 'true',
    ...(params.server ? { serverUrl: params.server } : {}),
    ...(params.token ? { token: params.token } : {}),
  };
}
