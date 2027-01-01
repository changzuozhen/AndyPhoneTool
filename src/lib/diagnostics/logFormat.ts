export type LogChannel = 'net' | 'action' | 'nav' | 'lifecycle' | 'error';
export type LogLevel = 'info' | 'warn' | 'error';

export interface AppLogEntry {
  seq: number;
  ts: number;
  iso: string;
  channel: LogChannel;
  level: LogLevel;
  event: string;
  message: string;
  durationMs?: number;
  repeatCount?: number;
  meta?: Record<string, unknown>;
}

export interface LogEntryInput {
  channel: LogChannel;
  level?: LogLevel;
  event: string;
  message: string;
  durationMs?: number;
  meta?: Record<string, unknown>;
  ts?: number;
}

const SENSITIVE_KEY_EXACT = new Set([
  'passwd',
  'password',
  '_sid',
  'sid',
  'otp',
  'otp_code',
  'device_id',
  'did',
  'passphrase',
  'synotoken',
  'authorization',
  'cookie',
  'set-cookie',
  'secret',
  'token',
  'access_token',
  'refresh_token',
]);

const SENSITIVE_KEY_SUBSTRINGS = [
  'passwd',
  'password',
  'secret',
  'passphrase',
  'otp_code',
  'synotoken',
  'authorization',
  'cookie',
];

const SAFE_SYNOLOGY_PARAM_KEYS = new Set([
  'api',
  'version',
  'method',
  'session',
  'format',
  'offset',
  'limit',
  'sort_by',
  'sort_direction',
  'folder_id',
  'folder',
  'album_id',
  'id',
  'additional',
  'rating',
  'time',
  'item_type',
  'favorite',
  'person',
  'person_policy',
  'general_tag',
  'general_tag_policy',
  'force_complete',
  'filetype',
  'type',
  'create_list',
  'enable_device_token',
  'query',
  'mode',
  'size',
]);

const MAX_STRING_LEN = 400;

export function isSensitiveLogKey(rawKey: string): boolean {
  const lower = rawKey.trim().toLowerCase();
  if (!lower) return false;
  if (SENSITIVE_KEY_EXACT.has(lower)) return true;
  if (lower.endsWith('_sid') || lower.endsWith('_token') || lower.endsWith('_secret')) {
    return true;
  }
  return SENSITIVE_KEY_SUBSTRINGS.some((sub) => lower.includes(sub));
}

export function maskAccountOrIdentifier(raw?: string | null): string {
  if (!raw) return '—';
  const trimmed = raw.trim();
  if (!trimmed) return '—';
  if (trimmed.length <= 2) return `${trimmed[0]}***`;
  if (trimmed.length <= 5) return `${trimmed[0]}***${trimmed[trimmed.length - 1]}`;
  return `${trimmed.slice(0, 2)}***${trimmed.slice(-2)}`;
}

export function maskLogIpOrHost(raw?: string | null): string {
  if (!raw) return '—';
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '—') return trimmed || '—';
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(trimmed);
  if (ipv4Match) {
    return `${ipv4Match[1]}.${ipv4Match[2]}.*.*`;
  }
  if (trimmed.includes(':')) {
    const clean = trimmed.split('%')[0];
    const parts = clean.split(':').filter((part) => part.length > 0);
    if (parts.length >= 2) return `${parts[0]}:${parts[1]}:*:*`;
    if (parts.length === 1) return `${parts[0]}:*:*`;
    return '*:*:*';
  }
  return trimmed;
}

export function summarizeUriForLog(rawUri?: string | null, maskHost = true): string {
  if (!rawUri) return '';
  const trimmed = rawUri.trim();
  if (!trimmed) return '';
  if (/^magnet:/i.test(trimmed)) {
    return `magnet:?[REDACTED len=${trimmed.length}]`;
  }
  try {
    const parsed = new URL(trimmed);
    const host = maskHost ? maskLogIpOrHost(parsed.hostname) : parsed.hostname;
    return `${parsed.protocol}//${host}${parsed.port ? `:${parsed.port}` : ''}${parsed.pathname} [len=${trimmed.length}]`;
  } catch {
    return `[URI len=${trimmed.length}]`;
  }
}

function maskIpv4InText(text: string): string {
  return text.replace(
    /\b(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\b/g,
    (_m, a: string, b: string) => `${a}.${b}.*.*`,
  );
}

export function redactUrlAndTextSecrets(text: string, maskHost = true): string {
  let out = text;
  // 清洗表单串 / URL query 参数（? / & / 边界）中的敏感凭据与会话令牌
  out = out.replace(
    /(^|[?&\s"',{(\[])((?:_sid|sid|passwd|password|otp_code|otp|device_id|did|passphrase|SynoToken|synoToken|token|access_token|refresh_token)\s*[=:]\s*)([^&\s"',;)}\]]+)/gi,
    '$1$2[REDACTED]',
  );
  // 清洗 JSON 键值对形式的敏感字段
  out = out.replace(
    /("(?:_sid|sid|passwd|password|otp_code|otp|device_id|did|passphrase|SynoToken|token)"\s*:\s*")([^"]*)(")/gi,
    '$1[REDACTED]$3',
  );
  // 清洗磁力链明细
  out = out.replace(/magnet:\?[^\s"'<>]+/gi, 'magnet:?[REDACTED]');
  if (maskHost) {
    out = maskIpv4InText(out);
  }
  if (out.length > MAX_STRING_LEN) {
    return `${out.slice(0, MAX_STRING_LEN)}…[len=${out.length}]`;
  }
  return out;
}

function redactValue(
  value: unknown,
  keyHint: string,
  depth: number,
  maskHost: boolean,
): unknown {
  if (value === null || value === undefined) return value;
  if (isSensitiveLogKey(keyHint)) {
    return '[REDACTED]';
  }
  const lowerKey = keyHint.toLowerCase();
  if (typeof value === 'string') {
    if (lowerKey === 'account' || lowerKey === 'quickconnectid' || lowerKey === 'qcid') {
      return maskHost ? maskAccountOrIdentifier(value) : value;
    }
    if (lowerKey === 'host' || lowerKey === 'ip' || lowerKey === 'ipaddress') {
      return maskHost ? maskLogIpOrHost(value) : value;
    }
    if (lowerKey === 'uri' || lowerKey === 'url' || lowerKey === 'endpointurl') {
      if (/^https?:/i.test(value) || /^magnet:/i.test(value)) {
        return redactUrlAndTextSecrets(value, maskHost);
      }
    }
    return redactUrlAndTextSecrets(value, maskHost);
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (depth >= 4) {
    return '[TRUNCATED]';
  }
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((item) => redactValue(item, '', depth + 1, maskHost));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v === undefined) continue;
      out[k] = redactValue(v, k, depth + 1, maskHost);
    }
    return out;
  }
  return String(value);
}

export function redactLogMeta(
  meta?: Record<string, unknown>,
  options: { maskHost?: boolean } = {},
): Record<string, unknown> | undefined {
  if (!meta) return undefined;
  const maskHost = options.maskHost ?? true;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(meta)) {
    if (v === undefined) continue;
    out[k] = redactValue(v, k, 1, maskHost);
  }
  return out;
}

/**
 * 提取群晖请求的安全诊断参数视图：
 * 绝不记录密码、_sid、OTP、device_id、passphrase、magnet 全文等敏感信息，仅保留布尔存在性与安全控制键。
 */
export function sanitizeSynologyParamsForLog(
  params: Record<string, string> | [string, string][],
): Record<string, unknown> {
  const entries: [string, string][] = Array.isArray(params) ? params : Object.entries(params);
  const safe: Record<string, unknown> = {};
  let hasSid = false;
  let hasPassword = false;
  let hasOtpCode = false;
  let hasDeviceId = false;
  let hasPassphrase = false;
  let uriSummary: string | undefined;

  for (const [rawKey, rawVal] of entries) {
    const key = rawKey.trim();
    const lower = key.toLowerCase();
    const hasVal = typeof rawVal === 'string' && rawVal.length > 0;

    if (lower === '_sid' || lower === 'sid') {
      if (hasVal) hasSid = true;
      continue;
    }
    if (lower === 'passwd' || lower === 'password') {
      if (hasVal) hasPassword = true;
      continue;
    }
    if (lower === 'otp_code' || lower === 'otp') {
      if (hasVal) hasOtpCode = true;
      continue;
    }
    if (lower === 'device_id' || lower === 'did') {
      if (hasVal) hasDeviceId = true;
      continue;
    }
    if (lower === 'passphrase') {
      if (hasVal) hasPassphrase = true;
      continue;
    }
    if (lower === 'uri') {
      if (hasVal) uriSummary = summarizeUriForLog(rawVal, true);
      continue;
    }
    if (lower === 'account') {
      if (hasVal) safe.account = maskAccountOrIdentifier(rawVal);
      continue;
    }
    if (lower === 'destination') {
      if (hasVal) safe.hasDestination = true;
      continue;
    }
    if (SAFE_SYNOLOGY_PARAM_KEYS.has(lower)) {
      if (lower === 'id' && rawVal.length > 120) {
        safe.id = `[len=${rawVal.length}]`;
      } else {
        safe[key] = rawVal;
      }
    }
  }

  if (hasSid) safe.hasSid = true;
  if (hasPassword) safe.hasPassword = true;
  if (hasOtpCode) safe.hasOtpCode = true;
  if (hasDeviceId) safe.hasDeviceId = true;
  if (hasPassphrase) safe.hasPassphrase = true;
  if (uriSummary) safe.uriSummary = uriSummary;
  return safe;
}

export function formatIsoLocalOrUtc(ts: number): string {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return new Date(0).toISOString();
  return d.toISOString();
}

export class LogRingBuffer {
  private readonly capacity: number;
  private readonly dedupeWindowMs: number;
  private items: AppLogEntry[] = [];
  private seq = 0;
  private errorCount = 0;
  private warnCount = 0;

  constructor(capacity = 600, dedupeWindowMs = 3000) {
    this.capacity = Math.max(10, Math.floor(capacity));
    this.dedupeWindowMs = Math.max(0, dedupeWindowMs);
  }

  append(input: LogEntryInput, options: { maskHost?: boolean } = {}): {
    entry: AppLogEntry;
    folded: boolean;
  } {
    const ts = typeof input.ts === 'number' && Number.isFinite(input.ts) ? input.ts : Date.now();
    const level: LogLevel = input.level ?? 'info';
    const message = redactUrlAndTextSecrets(input.message, options.maskHost ?? true);
    const meta = redactLogMeta(input.meta, options);

    const last = this.items[this.items.length - 1];
    if (
      last &&
      this.dedupeWindowMs > 0 &&
      ts - last.ts >= 0 &&
      ts - last.ts <= this.dedupeWindowMs &&
      last.channel === input.channel &&
      last.level === level &&
      last.event === input.event &&
      last.message === message &&
      JSON.stringify(last.meta ?? null) === JSON.stringify(meta ?? null)
    ) {
      const updated: AppLogEntry = {
        ...last,
        ts,
        iso: formatIsoLocalOrUtc(ts),
        repeatCount: (last.repeatCount ?? 1) + 1,
        durationMs: input.durationMs ?? last.durationMs,
      };
      this.items[this.items.length - 1] = updated;
      return { entry: updated, folded: true };
    }

    this.seq += 1;
    const entry: AppLogEntry = {
      seq: this.seq,
      ts,
      iso: formatIsoLocalOrUtc(ts),
      channel: input.channel,
      level,
      event: input.event,
      message,
      ...(input.durationMs !== undefined ? { durationMs: Math.round(input.durationMs) } : {}),
      ...(meta && Object.keys(meta).length > 0 ? { meta } : {}),
    };

    this.items.push(entry);
    if (entry.level === 'error') this.errorCount += 1;
    else if (entry.level === 'warn') this.warnCount += 1;
    if (this.items.length > this.capacity) {
      const removed = this.items.splice(0, this.items.length - this.capacity);
      for (const old of removed) {
        if (old.level === 'error') this.errorCount = Math.max(0, this.errorCount - 1);
        else if (old.level === 'warn') this.warnCount = Math.max(0, this.warnCount - 1);
      }
    }
    return { entry, folded: false };
  }

  getAll(): AppLogEntry[] {
    return [...this.items];
  }

  getStats(): { total: number; errorCount: number; warnCount: number } {
    return {
      total: this.items.length,
      errorCount: this.errorCount,
      warnCount: this.warnCount,
    };
  }

  clear(): void {
    this.items = [];
    this.errorCount = 0;
    this.warnCount = 0;
  }

  size(): number {
    return this.items.length;
  }
}

export function parseJsonlEntries(rawText: string): AppLogEntry[] {
  if (!rawText.trim()) return [];
  const entries: AppLogEntry[] = [];
  for (const line of rawText.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed) as Partial<AppLogEntry>;
      if (
        typeof parsed.ts === 'number' &&
        typeof parsed.event === 'string' &&
        typeof parsed.message === 'string'
      ) {
        entries.push(parsed as AppLogEntry);
      }
    } catch {
      // 跳过截断或损坏的单行，避免影响其余日志解析
    }
  }
  return entries;
}

export function mergeAndDedupeLogEntries(
  diskEntries: readonly AppLogEntry[],
  memoryEntries: readonly AppLogEntry[],
): AppLogEntry[] {
  const seen = new Set<string>();
  const merged: AppLogEntry[] = [];

  for (const item of [...diskEntries, ...memoryEntries]) {
    const key = `${item.ts}:${item.seq}:${item.event}:${item.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(item);
  }

  return merged.sort((a, b) => (a.ts !== b.ts ? a.ts - b.ts : a.seq - b.seq));
}

function formatShortEntryLine(entry: AppLogEntry): string {
  const timePart = entry.iso.slice(11, 23);
  const repeatPart = entry.repeatCount && entry.repeatCount > 1 ? ` ×${entry.repeatCount}` : '';
  const durPart = entry.durationMs !== undefined ? ` (${entry.durationMs}ms)` : '';
  const metaPart = entry.meta ? ` ${JSON.stringify(entry.meta)}` : '';
  return `[${timePart}] [${entry.level.toUpperCase()}/${entry.channel}] ${entry.event}: ${entry.message}${durPart}${repeatPart}${metaPart}`;
}

export function buildRecentLogClipboardSummary(params: {
  headerMarkdown: string;
  entries: readonly AppLogEntry[];
  maxEntries?: number;
}): string {
  const maxEntries = Math.max(10, params.maxEntries ?? 60);
  const recentErrors = params.entries
    .filter((e) => e.level === 'error' || e.level === 'warn')
    .slice(-15);
  const recentTail = params.entries.slice(-maxEntries);

  const lines: string[] = [
    params.headerMarkdown.trim(),
    '',
    `## 最近异常与告警 (${recentErrors.length})`,
  ];
  if (recentErrors.length === 0) {
    lines.push('- 暂无异常或告警记录');
  } else {
    for (const err of recentErrors) {
      lines.push(`- ${formatShortEntryLine(err)}`);
    }
  }

  lines.push('', `## 最近运行轨迹 (${recentTail.length} / 总 ${params.entries.length} 条)`);
  if (recentTail.length === 0) {
    lines.push('- 暂无运行轨迹记录');
  } else {
    for (const item of recentTail) {
      lines.push(`- ${formatShortEntryLine(item)}`);
    }
  }
  return lines.join('\n');
}

export function buildDiagnosticLogFileContent(params: {
  headerMarkdown: string;
  entries: readonly AppLogEntry[];
}): string {
  const recentErrors = params.entries
    .filter((e) => e.level === 'error' || e.level === 'warn')
    .slice(-20);

  const sections: string[] = [
    params.headerMarkdown.trim(),
    '',
    `## 置顶异常与告警 (${recentErrors.length})`,
  ];
  if (recentErrors.length === 0) {
    sections.push('- 暂无异常或告警记录');
  } else {
    for (const err of recentErrors) {
      sections.push(`- ${formatShortEntryLine(err)}`);
    }
  }

  sections.push('', `## 全量脱敏运行日志 (JSONL, 共 ${params.entries.length} 条)`);
  for (const item of params.entries) {
    sections.push(JSON.stringify(item));
  }
  return `${sections.join('\n')}\n`;
}
