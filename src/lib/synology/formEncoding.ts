/**
 * Synology Web API 表单编码、文件名清洗与错误码映射（纯 TS，无 RN 运行时依赖）。
 */

/**
 * 严格 RFC 3986 非保留字符集表单编码（A-Za-z0-9-._~），
 * 防止 magnet 链接或密码中的 `&`、`=`、`+`、`*`、`!` 破坏表单边界。
 */
export function encodeSynologyForm(params: Record<string, string>): string {
  const encodeToken = (input: string) =>
    encodeURIComponent(input).replace(
      /[!'()*]/g,
      (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
    );
  return Object.entries(params)
    .map(([k, v]) => `${encodeToken(k)}=${encodeToken(v)}`)
    .join('&');
}

/**
 * 清洗 .torrent 上传文件名，剥离非 ASCII 与引号/换行符，防止 DSM 7 DS2 接口返回 101。
 */
export function sanitizeTorrentFilename(filename: string): string {
  const normalized = filename.normalize('NFKD').replace(/[^\x20-\x7E]/g, '');
  const cleaned = normalized.replace(/["\\\r\n]/g, '').trim();
  if (!cleaned) return 'upload.torrent';
  return cleaned.toLowerCase().endsWith('.torrent') ? cleaned : `${cleaned}.torrent`;
}

export function mapSynologyError(code: number, scope: 'auth' | 'ds' | 'foto' = 'auth'): string {
  switch (code) {
    case 101:
      return '请求参数无效（错误码 101）';
    case 105:
      return scope === 'ds'
        ? '当前账号缺少 Download Station 使用权限或会话失效（105）'
        : '会话无权限或已失效（105）';
    case 106:
    case 107:
    case 119:
      return `登录会话已过期（错误码 ${code}），请重新验证`;
    case 400:
      return '账号或密码错误（400）';
    case 401:
      return '该账号已被禁用（401）';
    case 402:
      return '权限不足（402）';
    case 403:
      return '需要 6 位双重验证（2FA）动态码（403）';
    case 404:
      return '双重验证动态码错误或已过期（404）';
    default:
      return `群晖接口返回异常（错误码 ${code}）`;
  }
}

export interface NormalizedNasEndpoint {
  scheme: 'https' | 'http';
  host: string;
  port: number;
}

/**
 * 清洗用户输入的 NAS 地址：容忍粘贴完整 URL（如 `http://192.168.1.10:5000/` 或 `nas.local:5001/photo`），
 * 自动提取协议、主机名（含方括号 IPv6）与有效端口，避免拼出双重协议或重复端口。
 */
export function normalizeNasServerEndpoint(
  rawHost: string,
  fallbackScheme: 'https' | 'http',
  fallbackPort: number,
): NormalizedNasEndpoint {
  let scheme: 'https' | 'http' = fallbackScheme;
  let port =
    Number.isInteger(fallbackPort) && fallbackPort >= 1 && fallbackPort <= 65535
      ? fallbackPort
      : fallbackScheme === 'https'
        ? 5001
        : 5000;

  let text = rawHost.trim();
  const schemeMatch = text.match(/^(https?):\/\//i);
  let schemeOverridden = false;
  if (schemeMatch) {
    const parsedScheme = schemeMatch[1].toLowerCase() === 'http' ? 'http' : 'https';
    schemeOverridden = parsedScheme !== scheme;
    scheme = parsedScheme;
    text = text.slice(schemeMatch[0].length);
  }

  // 去掉误粘贴的路径、查询串、锚点与末尾斜杠
  text = text.split(/[/?#]/, 1)[0]?.trim() ?? '';

  // 去掉误粘贴的 userinfo（如 user@nas.local）
  const atIdx = text.lastIndexOf('@');
  if (atIdx !== -1) {
    text = text.slice(atIdx + 1).trim();
  }

  if (!text) {
    return { scheme, host: '', port };
  }

  let hasExplicitPort = false;

  // 支持 IPv6 字面量：[fd00::1] 或 [fd00::1]:5001
  if (text.startsWith('[')) {
    const closeIdx = text.indexOf(']');
    if (closeIdx !== -1) {
      const ipv6Host = text.slice(0, closeIdx + 1);
      const rest = text.slice(closeIdx + 1);
      const portMatch = rest.match(/^:(\d+)$/);
      if (portMatch) {
        const parsed = Number(portMatch[1]);
        if (parsed >= 1 && parsed <= 65535) {
          port = parsed;
          hasExplicitPort = true;
        }
      }
      if (!hasExplicitPort && schemeOverridden && (port === 5000 || port === 5001)) {
        port = scheme === 'https' ? 5001 : 5000;
      }
      return { scheme, host: ipv6Host, port };
    }
  }

  // 普通主机名或 IPv4，提取末尾 :port（单个冒号才视为端口，避免破坏未加方括号的 IPv6）
  const firstColon = text.indexOf(':');
  const lastColon = text.lastIndexOf(':');
  if (firstColon !== -1 && firstColon === lastColon) {
    const maybePort = text.slice(lastColon + 1);
    const maybeHost = text.slice(0, lastColon).trim();
    if (/^\d+$/.test(maybePort) && maybeHost) {
      const parsed = Number(maybePort);
      if (parsed >= 1 && parsed <= 65535) {
        port = parsed;
        hasExplicitPort = true;
      }
      text = maybeHost;
    }
  }

  if (!hasExplicitPort && schemeOverridden && (port === 5000 || port === 5001)) {
    port = scheme === 'https' ? 5001 : 5000;
  }

  return { scheme, host: text, port };
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val >= 10 || idx === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
}

export function formatSpeedBps(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '0 KB/s';
  return `${formatBytes(bytesPerSec)}/s`;
}

export function formatEta(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '--';
  if (seconds < 60) return `${Math.round(seconds)}秒`;
  const mins = Math.floor(seconds / 60);
  if (mins < 60) return `${mins}分`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hrs < 24) return `${hrs}小时${remMins > 0 ? `${remMins}分` : ''}`;
  const days = Math.floor(hrs / 24);
  return `${days}天${hrs % 24}时`;
}
