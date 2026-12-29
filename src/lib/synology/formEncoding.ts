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
