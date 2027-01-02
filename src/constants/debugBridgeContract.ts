/**
 * 全局悬浮调试台与 `aptool diag` 零人工桥接共享协议契约（零外部运行时依赖）。
 *
 * 作为 App 运行时、`packages/aptool` CLI 与 Node 单测之间的单一事实源（SSOT）：
 * - 统一管理诊断日志与信箱文件名
 * - 统一管理 `andyphonetool://debug-ctl` 深链协议常量与构造器
 * - 统一管理 L2 Live Bridge HTTP 头与端点路径
 */

export const DEBUG_BRIDGE_SCHEMA_VERSION = 1;

export const DEBUG_CONTROL_SCHEME = 'andyphonetool';
export const DEBUG_CONTROL_HOST = 'debug-ctl';
export const DEBUG_CONTROL_URL_PREFIX = `${DEBUG_CONTROL_SCHEME}://${DEBUG_CONTROL_HOST}`;

export const DEBUG_APP_LOGS_DIR_NAME = 'app-logs';
export const DEBUG_LIVE_TOKEN_HEADER = 'x-diag-token';

export const DEBUG_LOG_FILES = {
  currentLog: 'logs-current.jsonl',
  prevLog: 'logs-prev.jsonl',
  stateSnapshot: 'state-snapshot.json',
  cmdResult: 'cmd-result.json',
  cmdRequest: 'cmd-request.json',
} as const;

export const DEBUG_MAILBOX_FILENAMES = {
  snapshot: DEBUG_LOG_FILES.stateSnapshot,
  request: DEBUG_LOG_FILES.cmdRequest,
  result: DEBUG_LOG_FILES.cmdResult,
} as const;

export const DEBUG_KNOWN_LOG_FILENAMES = [
  DEBUG_LOG_FILES.currentLog,
  DEBUG_LOG_FILES.prevLog,
  DEBUG_LOG_FILES.stateSnapshot,
  DEBUG_LOG_FILES.cmdResult,
  DEBUG_LOG_FILES.cmdRequest,
] as const;

export const DEBUG_LIVE_ENDPOINTS = {
  events: '/events',
  nextCommand: '/next-command',
  commandResult: '/command-result',
} as const;

export const DEBUG_PHOTO_MAP_TOUR_SNAPSHOT_KEY = 'photoMapTour' as const;
export const DEBUG_PHOTO_MAP_TOUR_RESET_ACTION = 'photoMapTour.resetView' as const;

/**
 * `photoMapTour` 调试快照唯一允许输出的 14 个脱敏数字/布尔/枚举指标字段。
 * 严禁输出任何 lat/lon 坐标、地名、文件名、NAS IP/域名、口令或 _sid。
 */
export const DEBUG_PHOTO_MAP_TOUR_SNAPSHOT_FIELDS = [
  'source',
  'browseMode',
  'onlyThreeStarPlus',
  'interpolationEnabled',
  'totalAssets',
  'resolvedExifCount',
  'interpolatedCount',
  'missingCount',
  'stayNodeCount',
  'trackLaneCount',
  'forkMergeCount',
  'lodRenderedCount',
  'indexHitRate',
  'lastScanMs',
] as const;

export const DEBUG_PHOTO_MAP_TOUR_FORBIDDEN_FIELDS = [
  'lat',
  'lon',
  'wgs84',
  'gcj02',
  'placeLabel',
  'cityLabel',
  'filename',
  'uri',
  'host',
  'passphrase',
  '_sid',
] as const;

export interface DebugControlUrlParams {
  id?: string;
  action?: string;
  args?: Record<string, unknown>;
  mailbox?: boolean;
  serverUrl?: string;
  token?: string;
}

export function buildDebugControlUrl(params: DebugControlUrlParams): string {
  const parts: string[] = [];
  if (params.id) parts.push(`id=${encodeURIComponent(params.id)}`);
  if (params.action) parts.push(`action=${encodeURIComponent(params.action)}`);
  if (params.args) parts.push(`args=${encodeURIComponent(JSON.stringify(params.args))}`);
  if (params.mailbox) parts.push('mailbox=1');
  if (params.serverUrl) parts.push(`server=${encodeURIComponent(params.serverUrl)}`);
  if (params.token) parts.push(`token=${encodeURIComponent(params.token)}`);
  return parts.length > 0
    ? `${DEBUG_CONTROL_URL_PREFIX}?${parts.join('&')}`
    : DEBUG_CONTROL_URL_PREFIX;
}
