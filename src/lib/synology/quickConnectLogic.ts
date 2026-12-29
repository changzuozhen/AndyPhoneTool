/**
 * Synology QuickConnect 纯协议辅助逻辑（无 RN / Expo 运行时依赖，供单测直接调用）：
 * - QuickConnect ID 清洗与形态识别；
 * - 全球/区域目录服响应解析与严格优先级候选地址生成（SmartDNS 局域网 → 局域网 IP → 公网直连 → 中继）；
 * - pingpong.cgi 探活响应校验与线路中文标签映射。
 */

export type QuickConnectRouteKind = 'lan_smartdns' | 'lan_ip' | 'wan_direct' | 'relay';

export interface QuickConnectNetworkInterface {
  ip?: string;
  mask?: string;
  name?: string;
}

export interface QuickConnectServerInfoResponse {
  version?: number;
  command?: string;
  errno?: number;
  suberrno?: number;
  errinfo?: string;
  sites?: string[];
  env?: {
    control_host?: string;
    relay_region?: string;
  };
  server?: {
    ddns?: string;
    fqdn?: string;
    ds_state?: string;
    external?: {
      ip?: string;
      ipv6?: string;
    };
    interface?: QuickConnectNetworkInterface[];
    pingpong_path?: string;
    serverID?: string;
  };
  service?: {
    port?: number;
    ext_port?: number;
    relay_ip?: string;
    relay_dn?: string;
    relay_port?: number;
    https_ip?: string;
    https_port?: number;
    tunnel_exists?: boolean;
  };
  smartdns?: {
    host?: string;
    lan?: string[];
    lanv6?: string[];
    hole_punch?: string;
  };
}

export interface QuickConnectCandidate {
  scheme: 'https' | 'http';
  host: string;
  port: number;
  routeKind: QuickConnectRouteKind;
  pingpongPath: string;
}

const DEFAULT_PINGPONG_PATH = '/webman/pingpong.cgi?action=cors&quickconnect=true';
const QC_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,62}$/;

function isUsableHost(value?: string | null): value is string {
  if (!value) return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  const upper = trimmed.toUpperCase();
  return upper !== 'NULL' && upper !== 'NONE' && trimmed !== '0.0.0.0';
}

function isUsableLanIpv4(ip?: string | null): ip is string {
  if (!isUsableHost(ip)) return false;
  const trimmed = ip.trim();
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(trimmed)) return false;
  if (trimmed.startsWith('127.') || trimmed.startsWith('169.254.') || trimmed === '0.0.0.0') {
    return false;
  }
  return true;
}

function isUsablePort(port?: number | null): port is number {
  return typeof port === 'number' && Number.isInteger(port) && port >= 1 && port <= 65535;
}

function normalizePingpongPath(rawPath?: string | null): string {
  if (!rawPath || !rawPath.trim()) return DEFAULT_PINGPONG_PATH;
  const trimmed = rawPath.trim();
  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
}

/**
 * 提取并校验 QuickConnect ID，兼容纯 ID 与多种常见粘贴形式：
 * - `my-nas`
 * - `https://quickconnect.to/my-nas`
 * - `https://quickconnect.cn/my-nas/`
 * - `https://my-nas.quickconnect.cn`
 * - `https://my-nas.cn4.quickconnect.cn:443`
 * - `https://192-168-1-10.my-nas.direct.quickconnect.cn:5001`
 */
export function normalizeQuickConnectId(raw: string): string {
  let text = raw.trim();
  if (!text) return '';

  // 先处理 URL 形式
  if (/^https?:\/\//i.test(text)) {
    try {
      const parsed = new URL(text);
      const hostname = parsed.hostname.toLowerCase();
      if (hostname === 'quickconnect.to' || hostname === 'quickconnect.cn') {
        const seg = parsed.pathname.split('/').find(Boolean) ?? '';
        return QC_ID_PATTERN.test(seg) ? seg : '';
      }
      text = hostname;
    } catch {
      return '';
    }
  } else {
    // 剥离可能的端口或路径（如 quickconnect.to/my-nas 或 my-nas.quickconnect.cn:443）
    const slashIdx = text.indexOf('/');
    const beforeSlash = slashIdx !== -1 ? text.slice(0, slashIdx) : text;
    const afterSlash = slashIdx !== -1 ? text.slice(slashIdx + 1) : '';
    const hostNoPort = beforeSlash.split(':', 1)[0]?.trim() ?? '';
    const lowerHost = hostNoPort.toLowerCase();
    if (lowerHost === 'quickconnect.to' || lowerHost === 'quickconnect.cn') {
      const seg = afterSlash.split(/[/?#]/, 1)[0]?.trim() ?? '';
      return QC_ID_PATTERN.test(seg) ? seg : '';
    }
    text = hostNoPort;
  }

  // 解析 *.direct.quickconnect.(cn|to) 与 *.quickconnect.(cn|to)
  const lower = text.toLowerCase();
  const directMatch = lower.match(/^.+\.([a-z0-9][a-z0-9_-]{0,62})\.direct\.quickconnect\.(?:cn|to)$/);
  if (directMatch) {
    const id = directMatch[1];
    return QC_ID_PATTERN.test(id) ? id : '';
  }

  const qcDomainMatch = lower.match(/^([a-z0-9][a-z0-9_-]{0,62})(?:\.[a-z0-9-]+)?\.quickconnect\.(?:cn|to)$/);
  if (qcDomainMatch) {
    const candidate = qcDomainMatch[1];
    if (candidate === 'global' || candidate === 'www' || candidate === 'cnc') {
      return '';
    }
    return QC_ID_PATTERN.test(candidate) ? candidate : '';
  }

  return QC_ID_PATTERN.test(text) ? text : '';
}

/**
 * 判断用户输入是否像 QuickConnect ID 或 QuickConnect URL，用于在直连模式提供一键切换提示。
 */
export function looksLikeQuickConnectInput(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();
  if (lower.includes('quickconnect.to') || lower.includes('quickconnect.cn')) {
    return Boolean(normalizeQuickConnectId(trimmed));
  }
  if (trimmed.includes('.') || trimmed.includes(':') || lower === 'localhost') {
    return false;
  }
  return Boolean(normalizeQuickConnectId(trimmed));
}

export function extractQuickConnectTld(controlHost?: string | null): 'quickconnect.cn' | 'quickconnect.to' {
  const lower = (controlHost ?? '').trim().toLowerCase();
  return lower.endsWith('.quickconnect.cn') || lower === 'quickconnect.cn'
    ? 'quickconnect.cn'
    : 'quickconnect.to';
}

/**
 * 基于目录服返回的 dsm_portal_https / dsm_portal 信息构建按优先级排序且去重的探测候选列表：
 * 1. lan_smartdns（携带正规 Let's Encrypt 泛域名证书，局域网高速直连）
 * 2. lan_ip（路由器拦截 DNS Rebind 时回退直连局域网 IP）
 * 3. wan_direct（公网 fqdn / ddns / smartdns.host / external.ip:ext_port）
 * 4. relay（优先 <id>.<relay_region>.<qcDomain>:443，其次 <relay_dn>:<relay_port>，最后 relay_ip）
 */
export function buildQuickConnectCandidates(
  qcId: string,
  httpsInfo: QuickConnectServerInfoResponse | null,
  httpInfo: QuickConnectServerInfoResponse | null,
): QuickConnectCandidate[] {
  const out: QuickConnectCandidate[] = [];
  const seen = new Set<string>();
  const primary = httpsInfo ?? httpInfo;
  const pingpongPath = normalizePingpongPath(primary?.server?.pingpong_path);

  const push = (
    scheme: 'https' | 'http',
    host: string,
    port: number,
    routeKind: QuickConnectRouteKind,
  ) => {
    const cleanHost = host.trim();
    if (!isUsableHost(cleanHost) || !isUsablePort(port)) return;
    const key = `${scheme}://${cleanHost.toLowerCase()}:${port}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ scheme, host: cleanHost, port, routeKind, pingpongPath });
  };

  // 1. 局域网 SmartDNS HTTPS（优选）
  if (httpsInfo && httpsInfo.errno === 0) {
    const httpsPort = isUsablePort(httpsInfo.service?.port) ? httpsInfo.service.port : 5001;
    for (const lanHost of httpsInfo.smartdns?.lan ?? []) {
      if (isUsableHost(lanHost)) {
        push('https', lanHost, httpsPort, 'lan_smartdns');
      }
    }
  }

  // 2. 局域网 IPv4 兜底（先 HTTPS 后 HTTP）
  if (httpsInfo && httpsInfo.errno === 0) {
    const httpsPort = isUsablePort(httpsInfo.service?.port) ? httpsInfo.service.port : 5001;
    for (const iface of httpsInfo.server?.interface ?? []) {
      if (isUsableLanIpv4(iface.ip)) {
        push('https', iface.ip, httpsPort, 'lan_ip');
      }
    }
  }
  if (httpInfo && httpInfo.errno === 0) {
    const httpPort = isUsablePort(httpInfo.service?.port) ? httpInfo.service.port : 5000;
    for (const iface of httpInfo.server?.interface ?? []) {
      if (isUsableLanIpv4(iface.ip)) {
        push('http', iface.ip, httpPort, 'lan_ip');
      }
    }
  }

  // 3. 公网直连（fqdn / ddns / smartdns.host / external.ip:ext_port）
  const appendWan = (info: QuickConnectServerInfoResponse | null, scheme: 'https' | 'http') => {
    if (!info || info.errno !== 0) return;
    const extPort = info.service?.ext_port ?? 0;
    const basePort = isUsablePort(extPort)
      ? extPort
      : isUsablePort(info.service?.port)
        ? info.service.port
        : scheme === 'https'
          ? 5001
          : 5000;

    for (const host of [info.server?.fqdn, info.server?.ddns, info.smartdns?.host]) {
      if (isUsableHost(host)) {
        push(scheme, host, basePort, 'wan_direct');
      }
    }
    if (isUsablePort(extPort) && isUsableHost(info.server?.external?.ip)) {
      push(scheme, info.server.external.ip, extPort, 'wan_direct');
    }
  };
  appendWan(httpsInfo, 'https');
  appendWan(httpInfo, 'http');

  // 4. Relay 中继：切勿将 relay_dn 拼 443（证书域名不匹配），优先 <id>.<relay_region>.<tld>:443
  const relaySource = httpsInfo && httpsInfo.errno === 0 ? httpsInfo : httpInfo;
  if (relaySource && relaySource.errno === 0) {
    const region = relaySource.env?.relay_region?.trim().toLowerCase();
    const tld = extractQuickConnectTld(relaySource.env?.control_host);
    const cleanId = normalizeQuickConnectId(qcId).toLowerCase();
    if (region && cleanId) {
      push('https', `${cleanId}.${region}.${tld}`, 443, 'relay');
    }
    const relayDn = relaySource.service?.relay_dn?.trim();
    const relayPort = relaySource.service?.relay_port;
    const relayIp = relaySource.service?.relay_ip?.trim();
    if (isUsableHost(relayDn) && isUsablePort(relayPort)) {
      push('https', relayDn, relayPort, 'relay');
    } else if (isUsableHost(relayIp) && isUsablePort(relayPort)) {
      push('https', relayIp, relayPort, 'relay');
    }
  }

  return out;
}

export function parsePingpongResponse(bodyText: string): { ok: boolean; ezid?: string } {
  if (!bodyText || !bodyText.trim()) return { ok: false };
  try {
    const parsed = JSON.parse(bodyText) as { success?: boolean; ezid?: string };
    return {
      ok: parsed?.success === true,
      ezid: typeof parsed?.ezid === 'string' && parsed.ezid.trim() ? parsed.ezid.trim() : undefined,
    };
  } catch {
    return { ok: false };
  }
}

export function formatQuickConnectRouteLabel(route?: QuickConnectRouteKind): string {
  switch (route) {
    case 'lan_smartdns':
      return '局域网直连 (HTTPS)';
    case 'lan_ip':
      return '局域网直连';
    case 'wan_direct':
      return '公网直连';
    case 'relay':
      return 'QuickConnect 中继';
    default:
      return 'QuickConnect';
  }
}
