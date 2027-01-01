/**
 * 跨设备扫码接续错误分类与脱敏工具（pure TypeScript，零 React / RN / Expo 依赖）：
 * - 将底层 TCP / errno / 解密错误映射为友好的中文提示与重试策略；
 * - 隐藏原始局域网 IPv4:port，避免在界面上暴露内网地址。
 */

export type HandoffReceiveErrorKind =
  | 'local_network_or_route'
  | 'connection_refused'
  | 'timeout'
  | 'session_gone'
  | 'unknown';

export interface HandoffReceiveErrorInfo {
  kind: HandoffReceiveErrorKind;
  title: string;
  description: string;
  technicalDetail: string;
  canRetry: boolean;
  autoRetryOnForeground: boolean;
  suggestOfflinePin: boolean;
}

const IPV4_WITH_OPTIONAL_PORT_RE =
  /\b(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?::\d{1,5})?\b/g;

const ERRNO_RE = /\berrno\s*=\s*(\d+)\b/i;

const SESSION_GONE_PATTERNS = [
  /consumed/i,
  /expired/i,
  /已消费/,
  /已过期/,
  /invalid/i,
  /\btoken\b/i,
  /decrypt/i,
  /解密/,
  /格式/,
  /prefix/i,
  /base64url/i,
  /unsupported.*protocol/i,
  /not valid utf-?8/i,
  /truncated/i,
  /missing candidate/i,
  /no valid candidate/i,
];

const LOCAL_NETWORK_OR_ROUTE_PATTERNS = [
  /\berrno\s*=\s*(?:65|51|1)\b/i,
  /\bEHOSTUNREACH\b/i,
  /\bENETUNREACH\b/i,
  /\bEPERM\b/i,
  /no route to host/i,
  /operation not permitted/i,
  /network is unreachable/i,
];

const CONNECTION_REFUSED_PATTERNS = [
  /\berrno\s*=\s*61\b/i,
  /\bECONNREFUSED\b/i,
  /connection refused/i,
];

const TIMEOUT_PATTERNS = [
  /timed\s*out/i,
  /timeout/i,
  /\berrno\s*=\s*60\b/i,
  /\bETIMEDOUT\b/i,
];

function extractRawErrorMessage(rawError: unknown): string {
  if (rawError instanceof Error) {
    return rawError.message.trim();
  }
  if (typeof rawError === 'string') {
    return rawError.trim();
  }
  if (
    typeof rawError === 'object' &&
    rawError !== null &&
    'message' in rawError &&
    typeof (rawError as { message?: unknown }).message === 'string'
  ) {
    return (rawError as { message: string }).message.trim();
  }
  if (rawError == null) {
    return '';
  }
  return String(rawError).trim();
}

/**
 * 将错误文本中的 IPv4（及可选端口）替换为占位文本，避免 UI 直接展示局域网地址。
 */
export function maskLanEndpoints(text: string): string {
  if (!text) return '';
  return text.replace(IPV4_WITH_OPTIONAL_PORT_RE, '<局域网地址>');
}

function truncateDetail(text: string, maxLen = 140): string {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, maxLen - 1)}…`;
}

export function classifyHandoffReceiveError(rawError: unknown): HandoffReceiveErrorInfo {
  const raw = extractRawErrorMessage(rawError);
  const errnoMatch = raw.match(ERRNO_RE);
  const errnoCode = errnoMatch?.[1];

  if (raw && SESSION_GONE_PATTERNS.some((re) => re.test(raw))) {
    return {
      kind: 'session_gone',
      title: '二维码已失效或无法解析',
      description: '发送端的一次性会话可能已过期或已被其他设备接收，请让发送端刷新二维码后重新扫码。',
      technicalDetail: raw ? truncateDetail(maskLanEndpoints(raw)) : '会话失效或格式异常',
      canRetry: false,
      autoRetryOnForeground: false,
      suggestOfflinePin: false,
    };
  }

  if (raw && LOCAL_NETWORK_OR_ROUTE_PATTERNS.some((re) => re.test(raw))) {
    return {
      kind: 'local_network_or_route',
      title: '未连上发送设备',
      description:
        '如果刚才点击了「允许」本地网络权限，直接点「重试连接」即可沿用刚才扫到的二维码（返回应用时也会自动重试一次）。否则请确认两台设备在同一 Wi-Fi 下，且发送端仍停留在二维码页面。',
      technicalDetail: errnoCode
        ? `本地网络或路由未就绪（errno=${errnoCode}）`
        : '本地网络或路由未就绪',
      canRetry: true,
      autoRetryOnForeground: true,
      suggestOfflinePin: true,
    };
  }

  if (raw && CONNECTION_REFUSED_PATTERNS.some((re) => re.test(raw))) {
    return {
      kind: 'connection_refused',
      title: '发送端未响应连接',
      description:
        '连接被拒绝，可能是发送端的二维码页面已关闭或刷新。请确认发送端仍停留在二维码页面后重试，或重新扫码。',
      technicalDetail: errnoCode ? `连接被拒绝（errno=${errnoCode}）` : '连接被拒绝',
      canRetry: true,
      autoRetryOnForeground: false,
      suggestOfflinePin: true,
    };
  }

  if (raw && TIMEOUT_PATTERNS.some((re) => re.test(raw))) {
    return {
      kind: 'timeout',
      title: '连接发送设备超时',
      description:
        '等待发送设备响应超时，请确认两台设备连接同一 Wi-Fi 且发送端仍停留在二维码页面后重试，或改用「离线口令单码」跨网传递。',
      technicalDetail: errnoCode ? `连接超时（errno=${errnoCode}）` : '连接超时',
      canRetry: true,
      autoRetryOnForeground: false,
      suggestOfflinePin: true,
    };
  }

  const masked = maskLanEndpoints(raw);
  return {
    kind: 'unknown',
    title: '接续未完成',
    description: '局域网接收失败，可直接重试连接，或确认两台设备处于同一 Wi-Fi 后重新扫码。',
    technicalDetail: masked ? truncateDetail(masked) : '未知接收错误',
    canRetry: true,
    autoRetryOnForeground: false,
    suggestOfflinePin: true,
  };
}
