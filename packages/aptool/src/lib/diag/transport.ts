import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

import { collectDebugIconMetadata } from '../debug-icon/index.js';
import {
  getMetroEnvForIosTarget,
  listIosSimulators,
  listPhysicalIosDevices,
  resolveIosSimulatorTarget,
} from '../ios-devices.js';
import { findProjectRoot, loadEnvLocal } from '../project.js';
import {
  type DiagCmdResult,
  type DiagLogEntry,
  type DiagStateSnapshot,
  mergeDiagLogs,
} from './parser.js';

export type DiagPlatform = 'ios' | 'android';

export interface DiagTargetOptions {
  platform?: DiagPlatform;
  device?: string;
  bundleId?: string;
}

export interface ResolvedDiagTarget {
  platform: DiagPlatform;
  deviceId: string;
  deviceName: string;
  primaryAppId: string;
  fallbackAppIds: string[];
  isSimulator?: boolean;
  adbPath?: string;
}

export interface PulledDiagBundle {
  target: ResolvedDiagTarget;
  resolvedAppId: string;
  files: string[];
  entries: DiagLogEntry[];
  snapshot: DiagStateSnapshot | null;
  cmdResult: DiagCmdResult | null;
}

export interface SendCommandResult {
  target: ResolvedDiagTarget;
  resolvedAppId: string;
  ok: boolean;
  timedOut: boolean;
  wakeError?: string;
  cmdResult: DiagCmdResult | null;
  snapshot: DiagStateSnapshot | null;
  entries: DiagLogEntry[];
}

/**
 * 诊断桥接协议常量镜像（SSOT: src/constants/debugBridgeContract.ts）。
 * 因 packages/aptool/tsconfig.json 限制 rootDir="src"，此处集中维护单一镜像，
 * 并由 tests/diagnostics-bridge.test.mts 强制校验与 SSOT 一致。
 */
export const DEBUG_BRIDGE_CONTRACT = {
  appLogsDirName: 'app-logs',
  controlScheme: 'andyphonetool',
  controlHost: 'debug-ctl',
  controlUrlPrefix: 'andyphonetool://debug-ctl',
  liveTokenHeader: 'x-diag-token',
  logFiles: {
    currentLog: 'logs-current.jsonl',
    prevLog: 'logs-prev.jsonl',
    stateSnapshot: 'state-snapshot.json',
    cmdResult: 'cmd-result.json',
    cmdRequest: 'cmd-request.json',
  },
  liveEndpoints: {
    events: '/events',
    nextCommand: '/next-command',
    commandResult: '/command-result',
  },
} as const;

export function buildDebugControlUrl(params: {
  id?: string;
  action?: string;
  args?: Record<string, unknown>;
  mailbox?: boolean;
  serverUrl?: string;
  token?: string;
}): string {
  const parts: string[] = [];
  if (params.id) parts.push(`id=${encodeURIComponent(params.id)}`);
  if (params.action) parts.push(`action=${encodeURIComponent(params.action)}`);
  if (params.args) parts.push(`args=${encodeURIComponent(JSON.stringify(params.args))}`);
  if (params.mailbox) parts.push('mailbox=1');
  if (params.serverUrl) parts.push(`server=${encodeURIComponent(params.serverUrl)}`);
  if (params.token) parts.push(`token=${encodeURIComponent(params.token)}`);
  return parts.length > 0
    ? `${DEBUG_BRIDGE_CONTRACT.controlUrlPrefix}?${parts.join('&')}`
    : DEBUG_BRIDGE_CONTRACT.controlUrlPrefix;
}

const KNOWN_LOG_FILES = [
  DEBUG_BRIDGE_CONTRACT.logFiles.currentLog,
  DEBUG_BRIDGE_CONTRACT.logFiles.prevLog,
  DEBUG_BRIDGE_CONTRACT.logFiles.stateSnapshot,
  DEBUG_BRIDGE_CONTRACT.logFiles.cmdResult,
  DEBUG_BRIDGE_CONTRACT.logFiles.cmdRequest,
] as const;

export function resolveAdbBinary(): string {
  const envHomes = [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT].filter(
    (v): v is string => Boolean(v && v.trim())
  );
  const candidates = [
    ...envHomes.map((h) => join(h, 'platform-tools', 'adb')),
    join(homedir(), 'Library/Android/sdk/platform-tools/adb'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return 'adb';
}

function listConnectedAdbDevices(adbPath: string): Array<{ serial: string; model: string }> {
  try {
    const out = execFileSync(adbPath, ['devices', '-l'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const devices: Array<{ serial: string; model: string }> = [];
    for (const line of out.split('\n').slice(1)) {
      const trimmed = line.trim();
      if (!trimmed || !/\bdevice\b/.test(trimmed)) continue;
      const parts = trimmed.split(/\s+/);
      const serial = parts[0];
      if (!serial) continue;
      const modelMatch = trimmed.match(/model:([^\s]+)/);
      devices.push({ serial, model: modelMatch?.[1] ?? serial });
    }
    return devices;
  } catch {
    return [];
  }
}

export function resolveDiagDeviceTarget(options?: DiagTargetOptions): ResolvedDiagTarget {
  const root = findProjectRoot();
  const envLocal = loadEnvLocal(root);

  const iosMeta = collectDebugIconMetadata({ root, platform: 'ios', variant: 'release' });
  const androidMeta = collectDebugIconMetadata({ root, platform: 'android', variant: 'release' });

  const iosPrimaryId =
    options?.bundleId?.trim() ||
    process.env.EXPO_IOS_BUNDLE_IDENTIFIER?.trim() ||
    envLocal.EXPO_IOS_BUNDLE_IDENTIFIER?.trim() ||
    iosMeta.bundleId ||
    'com.changzuozhen.AndyPhoneTool';
  const iosFallbacks = Array.from(
    new Set([
      iosPrimaryId,
      iosMeta.bundleId,
      'com.changzuozhen.AndyPhoneTool.dev',
      'com.changzuozhen.AndyPhoneTool',
    ].filter(Boolean))
  ).filter((id) => id !== iosPrimaryId);

  const androidPrimaryId =
    options?.bundleId?.trim() ||
    process.env.EXPO_ANDROID_PACKAGE?.trim() ||
    envLocal.EXPO_ANDROID_PACKAGE?.trim() ||
    androidMeta.androidPackage ||
    'com.changzuozhen.AndyPhoneTool';

  const forcePlatform = options?.platform;
  const query = options?.device?.trim().toLowerCase();

  if (forcePlatform !== 'android') {
    const iosDevices = listPhysicalIosDevices();
    const matchedIos = query
      ? iosDevices.find(
          (d) =>
            d.name.toLowerCase() === query ||
            d.udid.toLowerCase() === query ||
            d.name.toLowerCase().includes(query)
        )
      : iosDevices[0];

    if (matchedIos) {
      return {
        platform: 'ios',
        deviceId: matchedIos.udid,
        deviceName: matchedIos.name,
        primaryAppId: iosPrimaryId,
        fallbackAppIds: iosFallbacks,
      };
    }

    if (query) {
      const matchedSim = resolveIosSimulatorTarget(options?.device);
      if (matchedSim) {
        return {
          platform: 'ios',
          deviceId: matchedSim.udid,
          deviceName: matchedSim.name,
          primaryAppId: iosPrimaryId,
          fallbackAppIds: iosFallbacks,
          isSimulator: true,
        };
      }
    }

    if (forcePlatform === 'ios') {
      const bootedSim = !query
        ? listIosSimulators().find((s) => s.state === 'Booted')
        : undefined;
      if (bootedSim) {
        return {
          platform: 'ios',
          deviceId: bootedSim.udid,
          deviceName: bootedSim.name,
          primaryAppId: iosPrimaryId,
          fallbackAppIds: iosFallbacks,
          isSimulator: true,
        };
      }
      if (query && iosDevices.length > 0) {
        throw new Error(
          `未找到匹配的 iOS 设备 "${options?.device}"，已连接真机：${iosDevices.map((d) => `${d.name} (${d.udid})`).join(', ')}`
        );
      }
      throw new Error('未检测到已连接的物理 iOS 设备或已启动的 iOS 模拟器');
    }
  }

  const adbPath = resolveAdbBinary();
  const adbDevices = listConnectedAdbDevices(adbPath);
  const matchedAdb = query
    ? adbDevices.find(
        (d) =>
          d.serial.toLowerCase() === query ||
          d.model.toLowerCase().includes(query) ||
          d.serial.toLowerCase().includes(query)
      )
    : adbDevices[0];

  if (matchedAdb) {
    return {
      platform: 'android',
      deviceId: matchedAdb.serial,
      deviceName: matchedAdb.model,
      primaryAppId: androidPrimaryId,
      fallbackAppIds: ['com.changzuozhen.AndyPhoneTool'],
      adbPath,
    };
  }

  if (forcePlatform !== 'android' && !query) {
    const bootedSim = listIosSimulators().find((s) => s.state === 'Booted');
    if (bootedSim) {
      return {
        platform: 'ios',
        deviceId: bootedSim.udid,
        deviceName: bootedSim.name,
        primaryAppId: iosPrimaryId,
        fallbackAppIds: iosFallbacks,
        isSimulator: true,
      };
    }
  }

  throw new Error('未检测到在线的物理 iOS/Android 设备或已启动的 iOS 模拟器');
}

function findExtractedAppLogsRoot(baseDir: string): string {
  const dirName = DEBUG_BRIDGE_CONTRACT.appLogsDirName;
  const candidates = [
    join(baseDir, dirName),
    join(baseDir, 'Library', 'Caches', dirName),
    baseDir,
  ];
  for (const dir of candidates) {
    if (!existsSync(dir)) continue;
    for (const file of KNOWN_LOG_FILES) {
      if (existsSync(join(dir, file))) {
        return dir;
      }
    }
  }
  return existsSync(join(baseDir, dirName)) ? join(baseDir, dirName) : baseDir;
}

function readJsonIfExists<T>(filePath: string): T | null {
  if (!existsSync(filePath)) return null;
  try {
    return JSON.parse(readFileSync(filePath, 'utf8')) as T;
  } catch {
    return null;
  }
}

function resolveSimulatorAppLogsDir(options: {
  udid: string;
  appIds: string[];
  create?: boolean;
}): { resolvedAppId: string; logsDir: string } | null {
  for (const appId of options.appIds) {
    try {
      const container = execFileSync(
        'xcrun',
        ['simctl', 'get_app_container', options.udid, appId, 'data'],
        { stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8', timeout: 8_000 }
      ).trim();
      if (!container) continue;
      const logsDir = join(container, 'Library', 'Caches', DEBUG_BRIDGE_CONTRACT.appLogsDirName);
      if (options.create) {
        mkdirSync(logsDir, { recursive: true });
        return { resolvedAppId: appId, logsDir };
      }
      if (existsSync(logsDir)) {
        return { resolvedAppId: appId, logsDir };
      }
    } catch {
      // 尝试下一个备选 Bundle ID
    }
  }
  return null;
}

export function pullAppLogsFromDevice(options: {
  target: ResolvedDiagTarget;
  destDir?: string;
}): PulledDiagBundle {
  const { target } = options;
  const tempDir = mkdtempSync(join(tmpdir(), 'aptool-diag-pull-'));
  const appIds = [target.primaryAppId, ...target.fallbackAppIds];

  let resolvedAppId = target.primaryAppId;
  let lastError: unknown = null;
  let pullSucceeded = false;
  let directExtractedDir: string | null = null;

  try {
    if (target.platform === 'ios' && target.isSimulator) {
      const simLogs = resolveSimulatorAppLogsDir({
        udid: target.deviceId,
        appIds,
      });
      if (simLogs) {
        resolvedAppId = simLogs.resolvedAppId;
        directExtractedDir = simLogs.logsDir;
        pullSucceeded = true;
      }
    } else if (target.platform === 'ios') {
      for (const appId of appIds) {
        try {
          execFileSync(
            'xcrun',
            [
              'devicectl',
              'device',
              'copy',
              'from',
              '--device',
              target.deviceId,
              '--domain-type',
              'appDataContainer',
              '--domain-identifier',
              appId,
              '--source',
              `Library/Caches/${DEBUG_BRIDGE_CONTRACT.appLogsDirName}`,
              '--destination',
              tempDir,
              '--quiet',
            ],
            { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' }
          );
          resolvedAppId = appId;
          pullSucceeded = true;
          break;
        } catch (err) {
          lastError = err;
        }
      }
    } else {
      const adb = target.adbPath ?? resolveAdbBinary();
      for (const appId of appIds) {
        try {
          execFileSync(
            adb,
            ['-s', target.deviceId, 'pull', `/sdcard/Android/data/${appId}/cache/${DEBUG_BRIDGE_CONTRACT.appLogsDirName}`, tempDir],
            { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' }
          );
          resolvedAppId = appId;
          pullSucceeded = true;
          break;
        } catch (err) {
          lastError = err;
        }
      }
    }

    if (!pullSucceeded) {
      const msg = lastError instanceof Error ? lastError.message : String(lastError ?? '未知拉取错误');
      throw new Error(
        `无法从设备 ${target.deviceName} (${resolvedAppId}) 拉取 app-logs（App 可能尚未运行过日志模块）：${msg}`
      );
    }

    const extractedDir = directExtractedDir ?? findExtractedAppLogsRoot(tempDir);
    const copiedFiles: string[] = [];
    if (options.destDir) {
      mkdirSync(options.destDir, { recursive: true });
    }

    const readTextFromExtracted = (filename: string): string => {
      const src = join(extractedDir, filename);
      if (!existsSync(src)) return '';
      if (options.destDir) {
        const dst = join(options.destDir, filename);
        copyFileSync(src, dst);
        copiedFiles.push(dst);
      } else {
        copiedFiles.push(filename);
      }
      return readFileSync(src, 'utf8');
    };

    const prevText = readTextFromExtracted(DEBUG_BRIDGE_CONTRACT.logFiles.prevLog);
    const curText = readTextFromExtracted(DEBUG_BRIDGE_CONTRACT.logFiles.currentLog);
    readTextFromExtracted(DEBUG_BRIDGE_CONTRACT.logFiles.stateSnapshot);
    readTextFromExtracted(DEBUG_BRIDGE_CONTRACT.logFiles.cmdResult);
    readTextFromExtracted(DEBUG_BRIDGE_CONTRACT.logFiles.cmdRequest);

    const snapshot = readJsonIfExists<DiagStateSnapshot>(
      join(extractedDir, DEBUG_BRIDGE_CONTRACT.logFiles.stateSnapshot)
    );
    const cmdResult = readJsonIfExists<DiagCmdResult>(
      join(extractedDir, DEBUG_BRIDGE_CONTRACT.logFiles.cmdResult)
    );
    const entries = mergeDiagLogs(prevText, curText);

    return {
      target,
      resolvedAppId,
      files: copiedFiles,
      entries,
      snapshot,
      cmdResult,
    };
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

export function pushDebugControlWake(options: {
  target: ResolvedDiagTarget;
  appId: string;
  controlUrl: string;
}): { ok: boolean; error?: string } {
  const { target, appId, controlUrl } = options;
  try {
    if (target.platform === 'ios' && target.isSimulator) {
      // 模拟器禁止使用 simctl openurl（iPadOS 27 会触发系统确认弹窗），改用 simctl launch + cmd-request.json 信箱轮询
      execFileSync('xcrun', ['simctl', 'launch', target.deviceId, appId], {
        stdio: ['ignore', 'pipe', 'pipe'],
        encoding: 'utf8',
        timeout: 15_000,
      });
      return { ok: true };
    }

    if (target.platform === 'ios') {
      execFileSync(
        'xcrun',
        [
          'devicectl',
          'device',
          'process',
          'launch',
          '--device',
          target.deviceId,
          '--payload-url',
          controlUrl,
          appId,
        ],
        { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', timeout: 15_000 }
      );
      return { ok: true };
    }

    const adb = target.adbPath ?? resolveAdbBinary();
    execFileSync(
      adb,
      ['-s', target.deviceId, 'shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', controlUrl, appId],
      { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', timeout: 15_000 }
    );
    return { ok: true };
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err);
    const lockHint =
      /locked|passcode|BSActionError|FBSOpenApplication|Cannot launch/i.test(raw)
        ? '设备可能处于锁屏状态，请解锁屏幕后重试，或使用 aptool diag pull 离线拉取日志。'
        : raw;
    return { ok: false, error: lockHint };
  }
}

function pushFileToAppLogs(options: {
  target: ResolvedDiagTarget;
  appId: string;
  localFilePath: string;
  remoteFilename: string;
}): void {
  const { target, appId, localFilePath, remoteFilename } = options;
  if (target.platform === 'ios' && target.isSimulator) {
    const resolved = resolveSimulatorAppLogsDir({
      udid: target.deviceId,
      appIds: [appId, target.primaryAppId, ...target.fallbackAppIds],
      create: true,
    });
    if (!resolved) {
      throw new Error(`未在模拟器 ${target.deviceName} 中找到已安装的 ${appId} 数据容器`);
    }
    const tmpDest = join(resolved.logsDir, `.${remoteFilename}.tmp-${process.pid}`);
    const finalDest = join(resolved.logsDir, remoteFilename);
    copyFileSync(localFilePath, tmpDest);
    renameSync(tmpDest, finalDest);
    return;
  }

  if (target.platform === 'ios') {
    try {
      execFileSync(
        'xcrun',
        [
          'devicectl',
          'device',
          'copy',
          'to',
          '--device',
          target.deviceId,
          '--domain-type',
          'appDataContainer',
          '--domain-identifier',
          appId,
          '--source',
          localFilePath,
          '--destination',
          `Library/Caches/${DEBUG_BRIDGE_CONTRACT.appLogsDirName}/${remoteFilename}`,
          '--quiet',
        ],
        { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' }
      );
    } catch {
      execFileSync(
        'xcrun',
        [
          'devicectl',
          'device',
          'copy',
          'to',
          '--device',
          target.deviceId,
          '--domain-type',
          'appDataContainer',
          '--domain-identifier',
          appId,
          '--source',
          localFilePath,
          '--destination',
          `Library/Caches/${DEBUG_BRIDGE_CONTRACT.appLogsDirName}`,
          '--quiet',
        ],
        { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' }
      );
    }
    return;
  }

  const adb = target.adbPath ?? resolveAdbBinary();
  execFileSync(
    adb,
    [
      '-s',
      target.deviceId,
      'push',
      localFilePath,
      `/sdcard/Android/data/${appId}/cache/${DEBUG_BRIDGE_CONTRACT.appLogsDirName}/${remoteFilename}`,
    ],
    { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' }
  );
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function sendDiagCommandViaL1(options: {
  target: ResolvedDiagTarget;
  action: string;
  args?: Record<string, unknown>;
  timeoutMs?: number;
}): Promise<SendCommandResult> {
  const { target, action, args } = options;
  const timeoutMs = options.timeoutMs ?? 8_000;
  const reqId = `cli-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

  // 确认可用 App ID（先尝试拉取一次或用 primaryAppId）
  let resolvedAppId = target.primaryAppId;
  try {
    const initial = pullAppLogsFromDevice({ target });
    resolvedAppId = initial.resolvedAppId;
  } catch {
    // 若尚无 app-logs，先用 primaryAppId 唤起后再次拉取
  }

  const tempDir = mkdtempSync(join(tmpdir(), 'aptool-diag-cmd-'));
  try {
    const reqPath = join(tempDir, DEBUG_BRIDGE_CONTRACT.logFiles.cmdRequest);
    writeFileSync(
      reqPath,
      JSON.stringify(
        {
          id: reqId,
          action,
          ...(args ? { args } : {}),
          createdAt: new Date().toISOString(),
        },
        null,
        2
      ),
      'utf8'
    );

    try {
      pushFileToAppLogs({
        target,
        appId: resolvedAppId,
        localFilePath: reqPath,
        remoteFilename: DEBUG_BRIDGE_CONTRACT.logFiles.cmdRequest,
      });
    } catch {
      // 如果 app-logs 目录尚未存在，仍可通过 URL 参数直传 action & args
    }

    const controlUrl = buildDebugControlUrl({
      id: reqId,
      action,
      args,
      mailbox: true,
    });

    const wake = pushDebugControlWake({
      target,
      appId: resolvedAppId,
      controlUrl,
    });

    if (!wake.ok) {
      return {
        target,
        resolvedAppId,
        ok: false,
        timedOut: false,
        wakeError: wake.error,
        cmdResult: null,
        snapshot: null,
        entries: [],
      };
    }

    const deadline = Date.now() + timeoutMs;
    const pollIntervalMs = target.isSimulator ? 250 : 650;
    while (Date.now() < deadline) {
      await sleepMs(pollIntervalMs);
      try {
        const pulled = pullAppLogsFromDevice({ target });
        resolvedAppId = pulled.resolvedAppId;
        if (pulled.cmdResult && pulled.cmdResult.id === reqId) {
          return {
            target,
            resolvedAppId,
            ok: pulled.cmdResult.ok,
            timedOut: false,
            cmdResult: pulled.cmdResult,
            snapshot: pulled.snapshot,
            entries: pulled.entries,
          };
        }
      } catch {
        // 等待 App 创建并回写结果
      }
    }

    return {
      target,
      resolvedAppId,
      ok: false,
      timedOut: true,
      wakeError: `等待设备回写 ${DEBUG_BRIDGE_CONTRACT.logFiles.cmdResult} 超时（请确认 App 在前台已打开或未锁屏）`,
      cmdResult: null,
      snapshot: null,
      entries: [],
    };
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

export interface LiveServerOptions {
  target: ResolvedDiagTarget;
  port?: number;
  onLogEntries: (entries: DiagLogEntry[]) => void;
  onSnapshot?: (snapshot: DiagStateSnapshot) => void;
  onStatus?: (message: string) => void;
}

export async function startLiveDiagBridge(options: LiveServerOptions): Promise<{
  close: () => Promise<void>;
  serverUrl: string | null;
  mode: 'l2-live' | 'l1-poll';
}> {
  const token = Math.random().toString(36).slice(2, 10);
  const lanIp = getMetroEnvForIosTarget(Boolean(options.target.isSimulator)).REACT_NATIVE_PACKAGER_HOSTNAME;
  let connected = false;
  let stopped = false;

  const readJsonBody = async (req: IncomingMessage): Promise<unknown> => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const text = Buffer.concat(chunks).toString('utf8');
    return text ? JSON.parse(text) : {};
  };

  let pendingResolvers: Array<(cmd: { id: string; action: string; args?: Record<string, unknown> } | null) => void> = [];
  const commandQueue: Array<{ id: string; action: string; args?: Record<string, unknown> }> = [];

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const reqToken = req.headers[DEBUG_BRIDGE_CONTRACT.liveTokenHeader];
    if (reqToken !== token) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'unauthorized' }));
      return;
    }

    const urlPath = (req.url ?? '/').split('?')[0];
    if (req.method === 'POST' && urlPath === DEBUG_BRIDGE_CONTRACT.liveEndpoints.events) {
      try {
        const body = (await readJsonBody(req)) as {
          type?: string;
          entries?: DiagLogEntry[];
          payload?: { snapshot?: DiagStateSnapshot; recentEntries?: DiagLogEntry[] } | DiagStateSnapshot;
        };
        if (!connected) {
          connected = true;
          options.onStatus?.('L2 Live Bridge 已握手建连，正在实时接收日志');
        }
        if (body.type === 'hello' && body.payload && typeof body.payload === 'object') {
          const hello = body.payload as {
            snapshot?: DiagStateSnapshot;
            recentEntries?: DiagLogEntry[];
          };
          if (hello.snapshot && options.onSnapshot) options.onSnapshot(hello.snapshot);
          if (Array.isArray(hello.recentEntries) && hello.recentEntries.length > 0) {
            options.onLogEntries(hello.recentEntries);
          }
        } else if (body.type === 'logs' && Array.isArray(body.entries)) {
          options.onLogEntries(body.entries);
        } else if (body.type === 'snapshot' && body.payload && options.onSnapshot) {
          options.onSnapshot(body.payload as DiagStateSnapshot);
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
      }
      return;
    }

    if (req.method === 'GET' && urlPath === DEBUG_BRIDGE_CONTRACT.liveEndpoints.nextCommand) {
      if (commandQueue.length > 0) {
        const nextCmd = commandQueue.shift()!;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ command: nextCmd }));
        return;
      }
      const cmd = await new Promise<{ id: string; action: string; args?: Record<string, unknown> } | null>(
        (resolve) => {
          const timer = setTimeout(() => {
            pendingResolvers = pendingResolvers.filter((r) => r !== resolve);
            resolve(null);
          }, 15_000);
          pendingResolvers.push((item) => {
            clearTimeout(timer);
            resolve(item);
          });
        }
      );
      if (!cmd) {
        res.writeHead(204);
        res.end();
      } else {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ command: cmd }));
      }
      return;
    }

    if (req.method === 'POST' && urlPath === DEBUG_BRIDGE_CONTRACT.liveEndpoints.commandResult) {
      await readJsonBody(req);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    res.writeHead(404);
    res.end();
  });

  if (lanIp) {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(options.port ?? 0, '0.0.0.0', () => resolve());
    });
    const addr = server.address();
    const boundPort = typeof addr === 'object' && addr ? addr.port : (options.port ?? 0);
    const serverUrl = `http://${lanIp}:${boundPort}`;

    const wakeUrl = buildDebugControlUrl({
      action: 'bridge.connect',
      serverUrl,
      token,
    });
    options.onStatus?.(`启动 L2 Live Server (${serverUrl})，正在唤醒设备连接...`);
    if (options.target.isSimulator) {
      const tempDir = mkdtempSync(join(tmpdir(), 'aptool-diag-live-'));
      try {
        const reqPath = join(tempDir, DEBUG_BRIDGE_CONTRACT.logFiles.cmdRequest);
        writeFileSync(
          reqPath,
          JSON.stringify(
            {
              id: `live-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              action: 'bridge.connect',
              args: { serverUrl, token },
              createdAt: new Date().toISOString(),
            },
            null,
            2
          ),
          'utf8'
        );
        pushFileToAppLogs({
          target: options.target,
          appId: options.target.primaryAppId,
          localFilePath: reqPath,
          remoteFilename: DEBUG_BRIDGE_CONTRACT.logFiles.cmdRequest,
        });
      } catch {
        // 忽略前置写入异常
      } finally {
        rmSync(tempDir, { recursive: true, force: true });
      }
    }
    const wake = pushDebugControlWake({
      target: options.target,
      appId: options.target.primaryAppId,
      controlUrl: wakeUrl,
    });

    if (wake.ok) {
      const waitDeadline = Date.now() + 6_000;
      while (!connected && Date.now() < waitDeadline && !stopped) {
        await sleepMs(250);
      }
    } else {
      options.onStatus?.(`L2 自动唤醒未就绪（${wake.error}），自动切换至 L1 物理轮询`);
    }

    if (connected) {
      return {
        mode: 'l2-live',
        serverUrl,
        close: async () => {
          stopped = true;
          for (const resolve of pendingResolvers) resolve(null);
          pendingResolvers = [];
          await new Promise<void>((resolve) => server.close(() => resolve()));
        },
      };
    }

    options.onStatus?.('6 秒内未收到 L2 设备握手，降级为 L1 物理轮询模式（2s 间隔）');
  } else {
    options.onStatus?.('未检测到局域网 IPv4，直接使用 L1 物理轮询模式（2s 间隔）');
  }

  // L1 轮询降级循环
  let lastSeenSeq = -1;
  let lastSeenTs = 0;
  let polling = false;
  const pollOnce = () => {
    if (stopped || polling) return;
    polling = true;
    try {
      const pulled = pullAppLogsFromDevice({ target: options.target });
      const fresh = pulled.entries.filter(
        (e) => e.ts > lastSeenTs || (e.ts === lastSeenTs && e.seq > lastSeenSeq)
      );
      if (fresh.length > 0) {
        const last = fresh[fresh.length - 1];
        lastSeenTs = last.ts;
        lastSeenSeq = last.seq;
        options.onLogEntries(fresh);
      }
      if (pulled.snapshot && options.onSnapshot) {
        options.onSnapshot(pulled.snapshot);
      }
    } catch {
      // 单次拉取失败时保留轮询
    } finally {
      polling = false;
    }
  };

  pollOnce();
  const timer = setInterval(pollOnce, 2_000);

  return {
    mode: 'l1-poll',
    serverUrl: null,
    close: async () => {
      stopped = true;
      clearInterval(timer);
      for (const resolve of pendingResolvers) resolve(null);
      pendingResolvers = [];
      if (server.listening) {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    },
  };
}
