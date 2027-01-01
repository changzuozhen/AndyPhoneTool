/**
 * Synology Photos API 调试页只读执行器：
 * 复用 nasKeychain（TLS Pinning + 无 Cookie _sid + 单次静默重登），所有结果强制脱敏后返回 UI。
 */
import {
  extractSynologyErrorReason,
  isSynologySessionExpiredCode,
} from '@/lib/synology/formEncoding';
import {
  buildNasBaseUrl,
  getStoredSid,
  postSynologyForm,
  trySilentRelogin,
  type NasServerConfig,
} from '@/lib/synology/nasKeychain';
import {
  buildLabRequestParams,
  sanitizeLabResponseForDisplay,
  type LabRequestOptions,
  type SynologyApiLabEndpoint,
} from './synologyApiLabCatalog';

export interface SynologyApiLabRunResult {
  endpointId: string;
  ok: boolean;
  durationMs: number;
  apiUsed: string;
  versionUsed: string;
  count: number | null;
  listLength: number | null;
  topKeys: string[];
  errorCode?: number;
  errorDetail?: string;
  sanitizedJson: string;
  ranAt: number;
}

export async function runSynologyApiLabEndpoint(
  cfg: NasServerConfig,
  endpoint: SynologyApiLabEndpoint,
  options: Omit<LabRequestOptions, 'sid'> = {},
): Promise<SynologyApiLabRunResult> {
  const startedAt = Date.now();
  const baseUrl = buildNasBaseUrl(cfg);

  let sid: string | undefined;
  if (endpoint.sessionScope !== 'none') {
    sid = (await getStoredSid(endpoint.sessionScope)) ?? undefined;
    if (!sid) {
      const relogin = await trySilentRelogin(cfg, endpoint.sessionScope);
      if (relogin.ok) {
        sid = relogin.sid;
      }
    }
    if (!sid) {
      return {
        endpointId: endpoint.id,
        ok: false,
        durationMs: Date.now() - startedAt,
        apiUsed: endpoint.apiPersonal,
        versionUsed: endpoint.version,
        count: null,
        listLength: null,
        topKeys: [],
        errorDetail: `缺少有效的 ${endpoint.sessionScope} 会话，请先登录对应服务`,
        sanitizedJson: '',
        ranAt: Date.now(),
      };
    }
  }

  const params = buildLabRequestParams(endpoint, { ...options, sid });
  const apiUsed = params.api;

  if (endpoint.id === 'item_get' && params.id === '[]') {
    return {
      endpointId: endpoint.id,
      ok: false,
      durationMs: Date.now() - startedAt,
      apiUsed,
      versionUsed: params.version,
      count: null,
      listLength: null,
      topKeys: [],
      errorDetail: '请输入至少一个正整数 item id（如 123,456）',
      sanitizedJson: '',
      ranAt: Date.now(),
    };
  }

  try {
    let resp = await postSynologyForm<Record<string, unknown>>(
      baseUrl,
      '/webapi/entry.cgi',
      params,
    );
    if (
      !resp.success &&
      endpoint.sessionScope !== 'none' &&
      isSynologySessionExpiredCode(resp.error?.code ?? -1)
    ) {
      const relogin = await trySilentRelogin(cfg, endpoint.sessionScope);
      if (relogin.ok) {
        resp = await postSynologyForm<Record<string, unknown>>(baseUrl, '/webapi/entry.cgi', {
          ...params,
          _sid: relogin.sid,
        });
      }
    }

    if (!resp.success) {
      const code = resp.error?.code;
      const reason = extractSynologyErrorReason(resp.error?.errors);
      return {
        endpointId: endpoint.id,
        ok: false,
        durationMs: Date.now() - startedAt,
        apiUsed,
        versionUsed: params.version,
        count: null,
        listLength: null,
        topKeys: [],
        errorCode: code,
        errorDetail: reason?.name
          ? `${reason.name}${reason.reason ? `: ${reason.reason}` : ''}`
          : code !== undefined
            ? `DSM code ${code}`
            : '请求失败',
        sanitizedJson: JSON.stringify(sanitizeLabResponseForDisplay(resp.error ?? {}), null, 2),
        ranAt: Date.now(),
      };
    }

    const data = resp.data ?? {};
    const topKeys = Object.keys(data);
    const countVal =
      typeof data.count === 'number' && Number.isFinite(data.count) ? data.count : null;
    const listLen = Array.isArray(data.list)
      ? data.list.length
      : Array.isArray(data.shares)
        ? data.shares.length
        : Array.isArray(data.files)
          ? data.files.length
          : Array.isArray(data.section)
            ? data.section.length
            : null;

    const sanitized = sanitizeLabResponseForDisplay(data);
    return {
      endpointId: endpoint.id,
      ok: true,
      durationMs: Date.now() - startedAt,
      apiUsed,
      versionUsed: params.version,
      count: countVal,
      listLength: listLen,
      topKeys,
      sanitizedJson: JSON.stringify(sanitized, null, 2),
      ranAt: Date.now(),
    };
  } catch (err) {
    return {
      endpointId: endpoint.id,
      ok: false,
      durationMs: Date.now() - startedAt,
      apiUsed,
      versionUsed: params.version,
      count: null,
      listLength: null,
      topKeys: [],
      errorDetail: err instanceof Error ? err.message : String(err),
      sanitizedJson: '',
      ranAt: Date.now(),
    };
  }
}
