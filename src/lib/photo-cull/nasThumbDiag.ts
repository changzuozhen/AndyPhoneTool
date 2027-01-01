/**
 * NAS 缩略图 / 预览图加载诊断纯函数（零 React / RN / Expo 运行时依赖）：
 * - 从 URL 安全提取 api / itemId / size / type / hasPassphrase / hasSid / hasCacheKey / isLocalFile；
 * - 严禁输出 _sid、passphrase 原文、主机域名、IP 或完整 URL；
 * - 供 native downloadToCacheAsync 日志与 expo-image onError 日志共用。
 */

export interface NasThumbUrlDiag {
  isLocalFile: boolean;
  isHttp?: boolean;
  api?: string;
  itemId?: number;
  size?: string;
  type?: string;
  hasPassphrase?: boolean;
  hasSid?: boolean;
  hasCacheKey?: boolean;
}

export interface NasThumbDiagExtraMeta {
  assetId?: string;
  ownerUserId?: number;
  folderId?: number;
  globalNumber?: number;
  mediaType?: string;
  surface?: 'deck' | 'grid' | 'filmstrip' | 'preview';
  thumbReadyState?: string;
  cachePolicy?: string;
  candidateIdx?: number;
  candidateCount?: number;
  error?: string;
  status?: number;
  contentType?: string;
  errorMessage?: string;
  routeKind?: string;
}

const MAX_ERROR_LEN = 180;
const SENSITIVE_QUERY_RE = /([?&](?:_sid|sid|passphrase|password|passwd|token|otp_code)=)[^&\s"'<>)]+/gi;
const RAW_URL_RE = /https?:\/\/[^\s"'<>)]+/gi;

/**
 * 脱敏并截断错误文本（剔除 URL 主机地址与 _sid/passphrase 等敏感查询参数）。
 */
export function sanitizeDiagnosticErrorText(
  raw: unknown,
  maxLen = MAX_ERROR_LEN,
): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  const text = (typeof raw === 'string' ? raw : raw instanceof Error ? raw.message : String(raw))
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return undefined;
  const masked = text
    .replace(SENSITIVE_QUERY_RE, '$1[REDACTED]')
    .replace(RAW_URL_RE, (matched) => {
      const qIdx = matched.indexOf('?');
      if (qIdx < 0) return '[URL]';
      return `[URL]?${matched.slice(qIdx + 1).replace(SENSITIVE_QUERY_RE, '$1[REDACTED]')}`;
    });
  if (masked.length <= maxLen) return masked;
  return `${masked.slice(0, Math.max(1, maxLen - 1))}…`;
}

/**
 * 从图片 URL 提取脱敏诊断摘要（严禁保留 host / path / _sid / passphrase 原文）。
 */
export function extractSanitizedThumbDiagFromUrl(rawUrl?: string | null): NasThumbUrlDiag {
  const url = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!url) {
    return { isLocalFile: false };
  }
  const lower = url.toLowerCase();
  if (
    lower.startsWith('file://') ||
    lower.startsWith('ph://') ||
    lower.startsWith('assets-library://') ||
    lower.startsWith('content://') ||
    url.startsWith('/')
  ) {
    return { isLocalFile: true };
  }
  if (!lower.startsWith('http://') && !lower.startsWith('https://')) {
    return { isLocalFile: false };
  }

  const out: NasThumbUrlDiag = {
    isLocalFile: false,
    isHttp: true,
  };
  const qIdx = url.indexOf('?');
  if (qIdx < 0) return out;
  const query = url.slice(qIdx + 1).split('#')[0] ?? '';
  if (!query) return out;

  for (const part of query.split('&')) {
    if (!part) continue;
    const eqIdx = part.indexOf('=');
    const rawKey = eqIdx >= 0 ? part.slice(0, eqIdx) : part;
    const rawVal = eqIdx >= 0 ? part.slice(eqIdx + 1) : '';
    let key = rawKey;
    let val = rawVal;
    try {
      key = decodeURIComponent(rawKey);
      val = decodeURIComponent(rawVal);
    } catch {
      // 忽略异常编码片段
    }
    const lk = key.toLowerCase();
    if (lk === 'api' && val) {
      out.api = val;
    } else if (lk === 'id' && val) {
      const parsedId = Number(val);
      if (Number.isFinite(parsedId) && parsedId > 0) {
        out.itemId = Math.floor(parsedId);
      }
    } else if (lk === 'size' && val) {
      out.size = val;
    } else if (lk === 'type' && val) {
      out.type = val;
    } else if (lk === 'passphrase') {
      out.hasPassphrase = val.trim().length > 0;
    } else if (lk === '_sid' || lk === 'sid') {
      out.hasSid = val.trim().length > 0;
    } else if (lk === 'cache_key') {
      out.hasCacheKey = val.trim().length > 0;
    }
  }
  if (out.hasPassphrase === undefined) {
    out.hasPassphrase = false;
  }
  return out;
}

export function compactThumbReadyState(
  state?: { sm?: string; m?: string; xl?: string; unitId?: number } | null,
): string | undefined {
  if (!state) return undefined;
  const parts: string[] = [];
  if (state.sm) parts.push(`sm=${state.sm}`);
  if (state.m) parts.push(`m=${state.m}`);
  if (state.xl) parts.push(`xl=${state.xl}`);
  if (typeof state.unitId === 'number' && Number.isFinite(state.unitId)) {
    parts.push(`unit=${Math.floor(state.unitId)}`);
  }
  return parts.length > 0 ? parts.join(',') : undefined;
}

export function buildNasImageFailureMeta(input: {
  url?: string | null;
  extra?: NasThumbDiagExtraMeta;
}): Record<string, unknown> {
  const urlDiag = extractSanitizedThumbDiagFromUrl(input.url);
  const extra = input.extra ?? {};
  const meta: Record<string, unknown> = {};

  if (extra.surface) meta.surface = extra.surface;
  if (extra.assetId) meta.assetId = extra.assetId;
  if (typeof extra.globalNumber === 'number') meta.globalNumber = extra.globalNumber;
  if (typeof urlDiag.itemId === 'number') meta.itemId = urlDiag.itemId;
  if (typeof extra.ownerUserId === 'number') meta.ownerUserId = extra.ownerUserId;
  if (typeof extra.folderId === 'number') meta.folderId = extra.folderId;
  if (extra.mediaType) meta.mediaType = extra.mediaType;
  if (urlDiag.api) meta.api = urlDiag.api;
  if (urlDiag.size) meta.size = urlDiag.size;
  if (urlDiag.type) meta.type = urlDiag.type;
  meta.isLocalFile = urlDiag.isLocalFile;
  if (urlDiag.hasPassphrase !== undefined) meta.hasPassphrase = urlDiag.hasPassphrase;
  if (urlDiag.hasSid !== undefined) meta.hasSid = urlDiag.hasSid;
  if (urlDiag.hasCacheKey !== undefined) meta.hasCacheKey = urlDiag.hasCacheKey;
  if (extra.thumbReadyState) meta.thumbReadyState = extra.thumbReadyState;
  if (extra.cachePolicy) meta.cachePolicy = extra.cachePolicy;
  if (typeof extra.candidateIdx === 'number') meta.candidateIdx = extra.candidateIdx;
  if (typeof extra.candidateCount === 'number') meta.candidateCount = extra.candidateCount;
  if (typeof extra.status === 'number') meta.status = extra.status;
  if (extra.contentType) meta.contentType = extra.contentType;
  if (extra.routeKind) meta.routeKind = extra.routeKind;

  const cleanErr = sanitizeDiagnosticErrorText(extra.errorMessage ?? extra.error);
  if (cleanErr) meta.error = cleanErr;

  return meta;
}

export interface NasImageLogDeduper {
  shouldLog: (key: string, nowMs?: number) => boolean;
  reset: () => void;
}

export function createNasImageLogDeduper(
  ttlMs = 30_000,
  maxEntries = 400,
): NasImageLogDeduper {
  const seenAt = new Map<string, number>();
  return {
    shouldLog(key: string, nowMs = Date.now()): boolean {
      const prev = seenAt.get(key);
      if (prev !== undefined && nowMs - prev < ttlMs) {
        return false;
      }
      if (seenAt.has(key)) {
        seenAt.delete(key);
      } else if (seenAt.size >= maxEntries) {
        const oldestKey = seenAt.keys().next().value;
        if (oldestKey !== undefined) {
          seenAt.delete(oldestKey);
        }
      }
      seenAt.set(key, nowMs);
      return true;
    },
    reset(): void {
      seenAt.clear();
    },
  };
}
