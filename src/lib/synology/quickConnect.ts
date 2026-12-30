/**
 * Synology QuickConnect 实时解析器：
 * 1. 向 global.quickconnect.to / global.quickconnect.cn 查询 get_server_info，自动跟进区域 sites 重定向；
 * 2. 按 LAN SmartDNS / LAN IP → 公网直连 → Relay（按需 request_tunnel）分层并发探测 pingpong.cgi；
 * 3. 局域网 IP 探活复用 NasTlsClient 支持已固定自签名证书与 TOFU 退回。
 */
import NasTlsClient from 'nas-tls-client';
import { logNetEvent } from '@/lib/diagnostics/appLogger';
import {
  buildQuickConnectCandidates,
  normalizeQuickConnectId,
  parsePingpongResponse,
  type QuickConnectCandidate,
  type QuickConnectRouteKind,
  type QuickConnectServerInfoResponse,
} from './quickConnectLogic';

export interface QuickConnectResolvedEndpoint {
  quickConnectId: string;
  scheme: 'https' | 'http';
  host: string;
  port: number;
  routeKind: QuickConnectRouteKind;
  requiresCertTrust?: boolean;
}

export interface ResolveQuickConnectOptions {
  onProgress?: (stage: string) => void;
  getPinnedCert?: (host: string, port: number) => Promise<string | null>;
}

const BOOTSTRAP_HOSTS = ['global.quickconnect.to', 'global.quickconnect.cn'];

async function postJsonWithTimeout(
  url: string,
  payload: unknown,
  timeoutMs: number,
): Promise<QuickConnectServerInfoResponse[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`目录服 HTTP ${response.status}`);
    }
    const parsed = await response.json();
    return Array.isArray(parsed) ? (parsed as QuickConnectServerInfoResponse[]) : [];
  } finally {
    clearTimeout(timer);
  }
}

async function queryServerInfo(
  qcId: string,
): Promise<{
  httpsInfo: QuickConnectServerInfoResponse | null;
  httpInfo: QuickConnectServerInfoResponse | null;
  controlHost: string;
}> {
  const queue = [...BOOTSTRAP_HOSTS];
  const visited = new Set<string>();
  let lastError: string | null = null;
  let lastNotFound = false;

  const payload = [
    {
      version: 1,
      command: 'get_server_info',
      stop_when_error: false,
      stop_when_success: false,
      id: 'dsm_portal_https',
      serverID: qcId,
    },
    {
      version: 1,
      command: 'get_server_info',
      stop_when_error: false,
      stop_when_success: false,
      id: 'dsm_portal',
      serverID: qcId,
    },
  ];

  while (queue.length > 0 && visited.size < 6) {
    const host = queue.shift()!.trim().toLowerCase();
    if (!host || visited.has(host)) continue;
    visited.add(host);

    let items: QuickConnectServerInfoResponse[];
    try {
      items = await postJsonWithTimeout(`https://${host}/Serv.php`, payload, 8_000);
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      continue;
    }

    const httpsInfo = items[0] ?? null;
    const httpInfo = items[1] ?? null;

    if (httpsInfo?.errno === 0 || httpInfo?.errno === 0) {
      const controlHost =
        httpsInfo?.env?.control_host || httpInfo?.env?.control_host || host;
      return { httpsInfo, httpInfo, controlHost };
    }

    // 跟进区域目录服重定向（如 global.quickconnect.to -> cnc.quickconnect.cn）
    const nextSites = [
      ...(httpsInfo?.sites ?? []),
      ...(httpInfo?.sites ?? []),
    ];
    let pushedSite = false;
    for (const site of nextSites) {
      const clean = site.trim().toLowerCase();
      if (clean && !visited.has(clean)) {
        queue.unshift(clean);
        pushedSite = true;
      }
    }
    if (!pushedSite && (httpsInfo?.errno === 4 || httpInfo?.errno === 4)) {
      lastNotFound = true;
    }
  }

  if (lastNotFound) {
    throw new Error(`未找到 QuickConnect ID「${qcId}」，请确认拼写且已在 DSM 开启 QuickConnect`);
  }
  throw new Error(
    lastError
      ? `无法连接群晖 QuickConnect 目录服（${lastError}），请检查网络`
      : '无法解析 QuickConnect ID，请检查网络或改用直连 IP',
  );
}

async function requestRelayTunnel(
  controlHost: string,
  qcId: string,
): Promise<QuickConnectServerInfoResponse | null> {
  try {
    const items = await postJsonWithTimeout(
      `https://${controlHost}/Serv.php`,
      [
        {
          version: 1,
          command: 'request_tunnel',
          stop_when_error: false,
          stop_when_success: false,
          id: 'dsm_portal_https',
          serverID: qcId,
        },
      ],
      8_000,
    );
    const first = items[0] ?? null;
    return first && first.errno === 0 ? first : null;
  } catch {
    return null;
  }
}

type ProbeResult =
  | { kind: 'ok'; candidate: QuickConnectCandidate }
  | { kind: 'tls_untrusted'; candidate: QuickConnectCandidate }
  | { kind: 'fail' };

async function probeCandidate(
  candidate: QuickConnectCandidate,
  timeoutMs: number,
  getPinnedCert?: (host: string, port: number) => Promise<string | null>,
): Promise<ProbeResult> {
  const url = `${candidate.scheme}://${candidate.host}:${candidate.port}${candidate.pingpongPath}`;

  if (NasTlsClient.isSupported()) {
    const pinnedSha256 =
      candidate.scheme === 'https' && getPinnedCert
        ? await getPinnedCert(candidate.host, candidate.port)
        : null;
    const res = await NasTlsClient.getTextAsync({
      url,
      ...(pinnedSha256 ? { pinnedSha256 } : {}),
      timeoutMs,
    });
    if (res) {
      if (res.ok && parsePingpongResponse(res.bodyText).ok) {
        return { kind: 'ok', candidate };
      }
      if (res.tlsUntrusted) {
        return { kind: 'tls_untrusted', candidate };
      }
      return { kind: 'fail' };
    }
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      method: 'GET',
      signal: controller.signal,
    });
    if (!response.ok) return { kind: 'fail' };
    const text = await response.text();
    return parsePingpongResponse(text).ok
      ? { kind: 'ok', candidate }
      : { kind: 'fail' };
  } catch {
    return { kind: 'fail' };
  } finally {
    clearTimeout(timer);
  }
}

function pickPreferred(
  results: ProbeResult[],
  order: QuickConnectRouteKind[],
): { ok: QuickConnectCandidate | null; tlsUntrustedLan: QuickConnectCandidate | null } {
  let tlsUntrustedLan: QuickConnectCandidate | null = null;
  for (const r of results) {
    if (r.kind === 'tls_untrusted' && r.candidate.routeKind === 'lan_ip' && !tlsUntrustedLan) {
      tlsUntrustedLan = r.candidate;
    }
  }
  for (const route of order) {
    const hit = results.find((r) => r.kind === 'ok' && r.candidate.routeKind === route);
    if (hit && hit.kind === 'ok') {
      return { ok: hit.candidate, tlsUntrustedLan };
    }
  }
  const fallback = results.find((r) => r.kind === 'ok');
  return {
    ok: fallback && fallback.kind === 'ok' ? fallback.candidate : null,
    tlsUntrustedLan,
  };
}

export async function resolveQuickConnectEndpoint(
  rawQcId: string,
  options?: ResolveQuickConnectOptions,
): Promise<QuickConnectResolvedEndpoint> {
  const qcId = normalizeQuickConnectId(rawQcId);
  if (!qcId) {
    throw new Error('QuickConnect ID 格式无效，请仅输入字母、数字、连字符或下划线');
  }
  const startedAt = Date.now();
  const returnResolved = (res: QuickConnectResolvedEndpoint): QuickConnectResolvedEndpoint => {
    logNetEvent('nas.qc.resolve', `QuickConnect 解析命中 ${res.routeKind}`, {
      durationMs: Date.now() - startedAt,
      meta: {
        quickConnectId: qcId,
        routeKind: res.routeKind,
        scheme: res.scheme,
        port: res.port,
        requiresCertTrust: Boolean(res.requiresCertTrust),
      },
    });
    return res;
  };

  options?.onProgress?.('正在查询 QuickConnect 目录服务器...');
  let infoResult: Awaited<ReturnType<typeof queryServerInfo>>;
  try {
    infoResult = await queryServerInfo(qcId);
  } catch (err) {
    logNetEvent(
      'nas.qc.resolve_fail',
      `QuickConnect 目录查询失败：${err instanceof Error ? err.message : String(err)}`,
      {
        level: 'warn',
        durationMs: Date.now() - startedAt,
        meta: { quickConnectId: qcId },
      },
    );
    throw err;
  }
  const { httpsInfo, httpInfo, controlHost } = infoResult;
  const candidates = buildQuickConnectCandidates(qcId, httpsInfo, httpInfo);

  const primary = httpsInfo?.errno === 0 ? httpsInfo : httpInfo;
  if (primary?.server?.ds_state && primary.server.ds_state.toUpperCase() !== 'CONNECTED') {
    throw new Error(`群晖 NAS「${qcId}」当前似乎不在线（状态：${primary.server.ds_state}）`);
  }

  // Tier 1：局域网并发探活（SmartDNS HTTPS 优先，其次局域网 IP）
  const lanCandidates = candidates.filter(
    (c) => c.routeKind === 'lan_smartdns' || c.routeKind === 'lan_ip',
  );
  let tlsUntrustedLan: QuickConnectCandidate | null = null;
  if (lanCandidates.length > 0) {
    options?.onProgress?.('正在探测局域网直连线路...');
    const lanResults = await Promise.all(
      lanCandidates.map((c) => probeCandidate(c, 2_500, options?.getPinnedCert)),
    );
    const picked = pickPreferred(lanResults, ['lan_smartdns', 'lan_ip']);
    tlsUntrustedLan = picked.tlsUntrustedLan;
    if (picked.ok) {
      return returnResolved({
        quickConnectId: qcId,
        scheme: picked.ok.scheme,
        host: picked.ok.host,
        port: picked.ok.port,
        routeKind: picked.ok.routeKind,
      });
    }
  }

  // Tier 2：公网直连并发探活
  const wanCandidates = candidates.filter((c) => c.routeKind === 'wan_direct');
  if (wanCandidates.length > 0) {
    options?.onProgress?.('正在探测公网直连线路...');
    const wanResults = await Promise.all(
      wanCandidates.map((c) => probeCandidate(c, 3_500, options?.getPinnedCert)),
    );
    const picked = pickPreferred(wanResults, ['wan_direct']);
    if (picked.ok) {
      return returnResolved({
        quickConnectId: qcId,
        scheme: picked.ok.scheme,
        host: picked.ok.host,
        port: picked.ok.port,
        routeKind: 'wan_direct',
      });
    }
  }

  // Tier 3：QuickConnect 中继（先探测既有隧道，失败或不存在时 request_tunnel）
  const relayCandidates = candidates.filter((c) => c.routeKind === 'relay');
  if (relayCandidates.length > 0) {
    options?.onProgress?.('正在连接 QuickConnect 中继...');
    const relayResults = await Promise.all(
      relayCandidates.map((c) => probeCandidate(c, 5_000, options?.getPinnedCert)),
    );
    const picked = pickPreferred(relayResults, ['relay']);
    if (picked.ok) {
      return returnResolved({
        quickConnectId: qcId,
        scheme: picked.ok.scheme,
        host: picked.ok.host,
        port: picked.ok.port,
        routeKind: 'relay',
      });
    }
  }

  if (primary?.service?.tunnel_exists !== true || relayCandidates.length === 0) {
    options?.onProgress?.('正在申请 QuickConnect 中继隧道...');
    const tunnelInfo = await requestRelayTunnel(controlHost, qcId);
    if (tunnelInfo) {
      const mergedHttps = {
        ...(httpsInfo ?? {}),
        ...tunnelInfo,
        errno: 0,
        env: { ...(httpsInfo?.env ?? {}), ...(tunnelInfo.env ?? {}) },
        service: { ...(httpsInfo?.service ?? {}), ...(tunnelInfo.service ?? {}) },
      };
      const tunnelRelayCandidates = buildQuickConnectCandidates(qcId, mergedHttps, null).filter(
        (c) => c.routeKind === 'relay',
      );
      if (tunnelRelayCandidates.length > 0) {
        const tunnelResults = await Promise.all(
          tunnelRelayCandidates.map((c) => probeCandidate(c, 6_000, options?.getPinnedCert)),
        );
        const picked = pickPreferred(tunnelResults, ['relay']);
        if (picked.ok) {
          return returnResolved({
            quickConnectId: qcId,
            scheme: picked.ok.scheme,
            host: picked.ok.host,
            port: picked.ok.port,
            routeKind: 'relay',
          });
        }
      }
    }
  }

  // 若局域网 IP 可达但仅因未信任自签名证书被拒，交给登录阶段弹出证书指纹确认卡
  if (tlsUntrustedLan) {
    return returnResolved({
      quickConnectId: qcId,
      scheme: tlsUntrustedLan.scheme,
      host: tlsUntrustedLan.host,
      port: tlsUntrustedLan.port,
      routeKind: tlsUntrustedLan.routeKind,
      requiresCertTrust: true,
    });
  }

  logNetEvent('nas.qc.resolve_fail', `QuickConnect 全部线路探测失败 (${qcId})`, {
    level: 'warn',
    durationMs: Date.now() - startedAt,
    meta: { quickConnectId: qcId, candidateCount: candidates.length },
  });
  throw new Error(
    `未能通过 QuickConnect 连接到「${qcId}」，请确认 NAS 在线且已允许访问对应服务，或改用局域网 IP 直连`,
  );
}
