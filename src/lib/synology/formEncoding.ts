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

export interface SynologyErrorReasonDetail {
  name?: string;
  reason?: string;
  summary: string;
}

export function extractSynologyErrorReason(errors?: unknown): SynologyErrorReasonDetail | null {
  if (!errors) return null;
  let item: Record<string, unknown> | null = null;
  if (Array.isArray(errors)) {
    const first = errors.find((entry) => entry && typeof entry === 'object' && !Array.isArray(entry));
    if (first && typeof first === 'object') {
      item = first as Record<string, unknown>;
    }
  } else if (typeof errors === 'object') {
    item = errors as Record<string, unknown>;
  }
  if (!item) return null;

  const name = typeof item.name === 'string' && item.name.trim() ? item.name.trim() : undefined;
  const reason =
    typeof item.reason === 'string' && item.reason.trim() ? item.reason.trim() : undefined;
  if (!name && !reason) return null;
  const summary = name && reason ? `${name}: ${reason}` : reason || name || '';
  return { name, reason, summary };
}

export type SynologyErrorScope = 'auth' | 'ds' | 'foto' | 'fs';

export function mapSynologyError(
  code: number,
  scope: SynologyErrorScope = 'auth',
  errors?: unknown,
): string {
  switch (code) {
    case 101:
      return '请求参数无效（错误码 101）';
    case 105:
      if (scope === 'ds') {
        return '当前账号缺少 Download Station 使用权限或会话失效（105）';
      }
      if (scope === 'fs') {
        return '当前账号缺少 File Station 使用权限或会话失效（105）';
      }
      return '会话无权限或已失效（105）';
    case 106:
    case 107:
    case 119:
      return `登录会话已过期（错误码 ${code}），请重新验证`;
    case 114:
      return '请求缺少必要参数（错误码 114）';
    case 120: {
      const detail = extractSynologyErrorReason(errors);
      if (detail?.reason && detail.reason.toLowerCase().includes('id_folder required')) {
        return '当前账号在共享空间需指定具体目录，请从「目录树」选择授权文件夹或切换至「个人空间」（120）';
      }
      if (detail?.summary) {
        return `群晖接口参数校验未通过（120: ${detail.summary}）`;
      }
      return '群晖接口参数无效或当前空间未开放此操作（错误码 120）';
    }
    case 160:
      return '当前账号缺少 Synology Photos 应用访问权限（160）';
    case 642:
      return '目标相册目录不存在或无访问权限（642）';
    case 400:
      return scope === 'fs'
        ? 'File Station 文件操作参数无效（400）'
        : '账号或密码错误（400）';
    case 401:
      return scope === 'fs'
        ? 'File Station 未知文件操作错误（401）'
        : '该账号已被禁用（401）';
    case 402:
      return scope === 'fs'
        ? '群晖文件服务暂不可用或系统繁忙（402）'
        : '权限不足（402）';
    case 403:
      return scope === 'fs'
        ? '当前账号无权读写该群晖目录（403）'
        : '需要 6 位双重验证（2FA）动态码（403）';
    case 404:
      return scope === 'fs'
        ? '无效的群晖文件或目录任务 ID（404）'
        : '双重验证动态码错误或已过期（404）';
    case 406:
      return '该账号已强制要求双重验证（2FA），请先在 DSM 网页端完成绑定（406）';
    case 407:
      return scope === 'fs'
        ? '当前文件操作不被允许（407）'
        : '当前设备 IP 因多次失败已被群晖临时封锁，请在 DSM 控制面板解除后重试（407）';
    case 408:
      return '目标文件或文件夹不存在（408）';
    case 409:
      return '群晖不支持的文件系统操作（409）';
    case 414:
      return '目标文件或文件夹已存在（414）';
    case 418:
      return '文件或目录名称/路径包含非法字符（418）';
    case 1100:
      return '创建群晖文件夹失败，请检查父目录权限与磁盘空间（1100）';
    case 1101:
      return '群晖目录层级过深，超出创建限制（1101）';
    case 1805:
      return '目标文件已存在且未开启覆盖（1805）';
    default:
      return `群晖接口返回异常（错误码 ${code}）`;
  }
}

export function isSynologySessionExpiredCode(code: number): boolean {
  return code === 105 || code === 106 || code === 107 || code === 119;
}

export function buildNasDeviceTrustKey(host: string, port: number, account: string): string {
  return `${host.trim().toLowerCase()}:${port}:${account.trim().toLowerCase()}`;
}

export function hasConfiguredNasTarget(
  cfg:
    | {
        host?: string | null;
        connectionMode?: string | null;
        quickConnectId?: string | null;
      }
    | null
    | undefined,
): boolean {
  if (!cfg) return false;
  if (cfg.host?.trim()) return true;
  return cfg.connectionMode === 'quickconnect' && Boolean(cfg.quickConnectId?.trim());
}

export interface ParsedDeviceTrustIdentity {
  connectionMode: 'direct' | 'quickconnect';
  quickConnectId: string;
  host: string;
  port: number;
  scheme: 'https' | 'http';
  account: string;
}

/**
 * 解析 DEVICE_TOKENS_KEY 中保存的设备信任键：
 * - `qc:<quickConnectId>:0:<account>` -> QuickConnect 模式（host 留空待重新解析）
 * - `<host>:<port>:<account>`（从右向左解析，兼容 IPv6 `[::1]:5001:acc`）-> 直连模式
 */
export function parseNasDeviceTrustKey(trustKey: string): ParsedDeviceTrustIdentity | null {
  const raw = trustKey.trim();
  if (!raw) return null;

  if (raw.toLowerCase().startsWith('qc:')) {
    const rest = raw.slice(3);
    const markerIdx = rest.indexOf(':0:');
    if (markerIdx <= 0) return null;
    const quickConnectId = rest.slice(0, markerIdx).trim();
    const account = rest.slice(markerIdx + 3).trim();
    if (!quickConnectId || !account) return null;
    return {
      connectionMode: 'quickconnect',
      quickConnectId,
      host: '',
      port: 5001,
      scheme: 'https',
      account,
    };
  }

  const lastColon = raw.lastIndexOf(':');
  if (lastColon <= 0) return null;
  const account = raw.slice(lastColon + 1).trim();
  const hostAndPort = raw.slice(0, lastColon);
  const portColon = hostAndPort.lastIndexOf(':');
  if (portColon <= 0) return null;
  const host = hostAndPort.slice(0, portColon).trim();
  const portText = hostAndPort.slice(portColon + 1).trim();
  if (!host || !account || !/^\d+$/.test(portText)) return null;
  const port = Number(portText);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;

  return {
    connectionMode: 'direct',
    quickConnectId: '',
    host,
    port,
    scheme: port === 5000 ? 'http' : 'https',
    account,
  };
}

export interface SelfHealingConfigCandidate {
  scheme: 'https' | 'http';
  host: string;
  port: number;
  account: string;
  connectionMode: 'direct' | 'quickconnect';
  quickConnectId: string;
  resolvedRoute?: string;
  photosSpace?: 'shared' | 'personal';
  photosFolder?: string;
}

function stripLegacySelfHealingFields(
  cfg: SelfHealingConfigCandidate,
): SelfHealingConfigCandidate {
  const { photosSpace: _legacySpace, photosFolder: _legacyFolder, ...clean } = cfg;
  return clean;
}

function parseSelfHealingConfigCandidate(
  raw: string | null | undefined,
  defaultConfig: SelfHealingConfigCandidate,
): SelfHealingConfigCandidate | null {
  if (!raw || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const merged = {
      ...defaultConfig,
      ...(parsed as Partial<SelfHealingConfigCandidate>),
    };
    const host = typeof merged.host === 'string' ? merged.host : '';
    const quickConnectId =
      typeof merged.quickConnectId === 'string' ? merged.quickConnectId : '';
    const account = typeof merged.account === 'string' ? merged.account : '';
    if (!host.trim() && !quickConnectId.trim() && !account.trim()) {
      return null;
    }
    const scheme: 'https' | 'http' = merged.scheme === 'http' ? 'http' : 'https';
    const port =
      typeof merged.port === 'number' &&
      Number.isInteger(merged.port) &&
      merged.port >= 1 &&
      merged.port <= 65535
        ? merged.port
        : defaultConfig.port;
    const connectionMode: 'direct' | 'quickconnect' =
      merged.connectionMode === 'quickconnect' ? 'quickconnect' : 'direct';
    return {
      ...merged,
      scheme,
      host,
      port,
      account,
      connectionMode,
      quickConnectId,
    };
  } catch {
    return null;
  }
}

/**
 * 三级自愈解析 NAS 连接配置：
 * 1. primaryRaw（AsyncStorage）有效则优先使用，并按需回填 Keychain 备份；
 * 2. backupSecretRaw（Keychain 备份）在主存储丢失或为空时恢复，并标记回填主存储；
 * 3. deviceTokensRaw（旧版钥匙串设备信任键）作为最终兜底，取最后一个有效键恢复并双写回填。
 */
export function resolveSelfHealingNasConfig(params: {
  primaryRaw: string | null;
  backupSecretRaw: string | null;
  deviceTokensRaw: string | null;
  defaultConfig: SelfHealingConfigCandidate;
}): {
  config: SelfHealingConfigCandidate;
  source: 'primary' | 'keychain_backup' | 'device_tokens' | 'default';
  shouldHealPrimary: boolean;
  shouldHealBackup: boolean;
} {
  const primary = parseSelfHealingConfigCandidate(params.primaryRaw, params.defaultConfig);
  if (primary) {
    const serializedClean = JSON.stringify(stripLegacySelfHealingFields(primary));
    return {
      config: primary,
      source: 'primary',
      shouldHealPrimary: false,
      shouldHealBackup: params.backupSecretRaw !== serializedClean,
    };
  }

  const backup = parseSelfHealingConfigCandidate(params.backupSecretRaw, params.defaultConfig);
  if (backup) {
    return {
      config: backup,
      source: 'keychain_backup',
      shouldHealPrimary: true,
      shouldHealBackup: false,
    };
  }

  if (params.deviceTokensRaw && params.deviceTokensRaw.trim()) {
    try {
      const parsedTokens = JSON.parse(params.deviceTokensRaw);
      if (parsedTokens && typeof parsedTokens === 'object' && !Array.isArray(parsedTokens)) {
        const keys = Object.keys(parsedTokens as Record<string, unknown>);
        let lastIdentity: ParsedDeviceTrustIdentity | null = null;
        for (const key of keys) {
          const identity = parseNasDeviceTrustKey(key);
          if (identity) {
            lastIdentity = identity;
          }
        }
        if (lastIdentity) {
          return {
            config: {
              ...stripLegacySelfHealingFields(params.defaultConfig),
              scheme: lastIdentity.scheme,
              host: lastIdentity.host,
              port: lastIdentity.port,
              account: lastIdentity.account,
              connectionMode: lastIdentity.connectionMode,
              quickConnectId: lastIdentity.quickConnectId,
            },
            source: 'device_tokens',
            shouldHealPrimary: true,
            shouldHealBackup: true,
          };
        }
      }
    } catch {
      // 忽略损坏的 device_tokens JSON，继续回退到默认配置
    }
  }

  return {
    config: params.defaultConfig,
    source: 'default',
    shouldHealPrimary: false,
    shouldHealBackup: false,
  };
}

export function sanitizeOtpCode(raw: string): string {
  return raw.replace(/\D/g, '').slice(0, 6);
}

export const SECURE_SIGNIN_ANDROID_PACKAGE = 'com.synology.securesignin';
export const SECURE_SIGNIN_IOS_BUNDLE_ID = 'com.synology.SecureSignIn';
export const SECURE_SIGNIN_IOS_SCHEME = 'synology-securesignin';
export const SECURE_SIGNIN_IOS_URL = 'synology-securesignin://';

export function buildSecureSignInIosUrl(): string {
  return SECURE_SIGNIN_IOS_URL;
}

/**
 * 剪贴板快照比对：仅识别跳出验证器后新增的 6 位 OTP 验证码，
 * 避免跳出前剪贴板残留的旧 6 位数字在切回前台时误触发自动登录。
 */
export function evaluateAutoClipboardOtp(params: {
  baselineRaw: string | null;
  currentRaw: string | null;
  lastAutoSubmittedOtp?: string | null;
  authBusy?: boolean;
}): {
  otpCode: string | null;
  isNewOtp: boolean;
  shouldAutoSubmit: boolean;
} {
  const currentText = (params.currentRaw ?? '').trim();
  const baselineText = (params.baselineRaw ?? '').trim();
  if (!currentText || currentText === baselineText) {
    return { otpCode: null, isNewOtp: false, shouldAutoSubmit: false };
  }
  const otpCode = extractOtpFromClipboard(currentText);
  if (!otpCode) {
    return { otpCode: null, isNewOtp: false, shouldAutoSubmit: false };
  }
  const baselineOtp = extractOtpFromClipboard(baselineText);
  if (baselineOtp && baselineOtp === otpCode) {
    return { otpCode, isNewOtp: false, shouldAutoSubmit: false };
  }
  if (params.lastAutoSubmittedOtp && params.lastAutoSubmittedOtp === otpCode) {
    return { otpCode, isNewOtp: false, shouldAutoSubmit: false };
  }
  return {
    otpCode,
    isNewOtp: true,
    shouldAutoSubmit: !params.authBusy,
  };
}

/**
 * 从剪贴板文本中智能提取 6 位动态验证码（兼容 `648 841`、`648-841`、`验证码：648841`），
 * 自动过滤磁力链、URL、超长文本以及 7 位以上连续数字串。
 */
export function extractOtpFromClipboard(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 200) return null;
  const lower = trimmed.toLowerCase();
  if (lower.includes('magnet:') || lower.includes('http://') || lower.includes('https://')) {
    return null;
  }

  const compact = trimmed.replace(/[\s-]+/g, '');
  if (/^\d{6}$/.test(compact)) {
    return compact;
  }

  const splitMatch = trimmed.match(/(?:^|[^\d])(\d{3})[\s-](\d{3})(?:$|[^\d])/);
  if (splitMatch) {
    return `${splitMatch[1]}${splitMatch[2]}`;
  }

  const sixDigitMatch = trimmed.match(/(?:^|[^\d])(\d{6})(?:$|[^\d])/);
  if (sixDigitMatch) {
    return sixDigitMatch[1];
  }

  return null;
}

export interface NasDiagnosticDetailInput {
  endpointUrl?: string;
  errorCode?: string;
  osErrorCode?: number;
  transport?: 'native' | 'fetch';
  rawMessage?: string;
}

/**
 * 生成单行脱敏网络诊断信息（不含账号密码、SID 或令牌），便于真机快速定位连接问题。
 */
export function formatNasDiagnosticDetail(info: NasDiagnosticDetailInput): string {
  const parts: string[] = [];
  if (info.endpointUrl) {
    parts.push(`目标：${info.endpointUrl}`);
  }
  const code = (info.errorCode ?? '').trim();
  const hasOsCode = typeof info.osErrorCode === 'number' && Number.isFinite(info.osErrorCode);
  if (code || hasOsCode) {
    const codeText = code && hasOsCode ? `${code} (${info.osErrorCode})` : code || String(info.osErrorCode);
    parts.push(`诊断：${codeText}`);
  }
  if (info.transport) {
    parts.push(`通道：${info.transport === 'native' ? '原生TLS' : 'fetch'}`);
  }
  return parts.join(' · ');
}

export interface NormalizedNasEndpoint {
  scheme: 'https' | 'http';
  host: string;
  port: number;
}

export function normalizeCertFingerprint(fp?: string | null): string {
  if (!fp) return '';
  const compact = fp.replace(/[^a-fA-F0-9]/g, '').toUpperCase();
  if (!compact) return fp.trim().toUpperCase();
  if (compact.length % 2 === 0 && compact.length >= 2) {
    return compact.match(/.{2}/g)?.join(':') ?? compact;
  }
  return fp.trim().toUpperCase();
}

export function buildNasTrustKey(host: string, port: number): string {
  return `${host.trim().toLowerCase()}:${port}`;
}

/**
 * 识别明显误填为 DSM 账号或 QuickConnect ID 的地址，给出非阻断提示。
 */
export function detectSuspiciousNasHost(host: string, account?: string): string | null {
  const normalized = normalizeNasServerEndpoint(host, 'https', 5001).host.trim();
  if (!normalized) return null;
  if (
    normalized.includes('.') ||
    normalized.includes(':') ||
    normalized.toLowerCase() === 'localhost'
  ) {
    return null;
  }
  const cleanAccount = (account ?? '').trim();
  if (cleanAccount && normalized.toLowerCase() === cleanAccount.toLowerCase()) {
    return '当前 NAS 地址与账号相同，请确认填写的是局域网 IP（如 192.168.1.10）或域名（如 nas.local），而非 DSM 账号或 QuickConnect ID';
  }
  return '该地址不含 IP 或域名后缀，暂不支持 QuickConnect ID，请填写局域网 IP（如 192.168.1.10）或域名（如 nas.local）';
}

export type NasNetworkErrorKind =
  | 'tls_untrusted'
  | 'tls_error'
  | 'dns_failed'
  | 'connection_failed'
  | 'timeout'
  | 'ats_blocked'
  | 'network_error';

export interface NasNetworkErrorClassification {
  kind: NasNetworkErrorKind;
  message: string;
  canTrustCert: boolean;
  canSwitchToHttp: boolean;
}

export interface NasNetworkErrorInput {
  errorCode?: string | null;
  errorMessage?: string | null;
  scheme?: 'https' | 'http';
}

export function classifyNasNetworkError(
  input: NasNetworkErrorInput,
): NasNetworkErrorClassification {
  const code = (input.errorCode ?? '').trim().toUpperCase();
  const raw = (input.errorMessage ?? '').trim();
  const lower = raw.toLowerCase();
  const isHttps = input.scheme !== 'http';

  if (code === 'TLS_UNTRUSTED') {
    return {
      kind: 'tls_untrusted',
      message: '检测到群晖自签名或域名不匹配的 HTTPS 证书，请核对 SHA-256 指纹后选择信任或改用 HTTP（5000）',
      canTrustCert: true,
      canSwitchToHttp: isHttps,
    };
  }

  if (
    code === 'TLS_ERROR' ||
    lower.includes('tls error') ||
    lower.includes('secure connection to fail') ||
    lower.includes('ssl') ||
    lower.includes('certificate')
  ) {
    return {
      kind: 'tls_error',
      message: isHttps
        ? 'HTTPS 安全连接失败（常见于群晖自签名证书或端口未启用 HTTPS），可核对证书或切换 HTTP（5000）重试'
        : '安全连接失败，请检查 NAS 地址、协议与端口配置',
      canTrustCert: false,
      canSwitchToHttp: isHttps,
    };
  }

  if (
    code === 'DNS_FAILED' ||
    lower.includes('could not be found') ||
    lower.includes('cannot find host') ||
    lower.includes('unknown host') ||
    lower.includes('dns')
  ) {
    return {
      kind: 'dns_failed',
      message: '无法解析 NAS 地址，请填写局域网 IP（如 192.168.1.10）或可解析域名（如 nas.local），并确认已连接同一 Wi-Fi',
      canTrustCert: false,
      canSwitchToHttp: false,
    };
  }

  if (
    code === 'TIMEOUT' ||
    lower.includes('timed out') ||
    lower.includes('timeout')
  ) {
    return {
      kind: 'timeout',
      message: '连接群晖 NAS 超时，请确认设备与 NAS 处于同一局域网且端口正确',
      canTrustCert: false,
      canSwitchToHttp: isHttps,
    };
  }

  if (
    code === 'ATS_BLOCKED' ||
    lower.includes('app transport security')
  ) {
    return {
      kind: 'ats_blocked',
      message: '系统安全策略阻止了当前明文 HTTP 连接，请使用局域网 IP 或切换为 HTTPS',
      canTrustCert: false,
      canSwitchToHttp: false,
    };
  }

  if (
    code === 'CONNECTION_FAILED' ||
    lower.includes('could not connect') ||
    lower.includes('connection lost') ||
    lower.includes('network request failed') ||
    lower.includes('not connected to the internet') ||
    lower.includes('econnrefused')
  ) {
    return {
      kind: 'connection_failed',
      message: '无法连接到群晖 NAS，请检查 IP、端口（HTTPS 默认 5001 / HTTP 默认 5000）及局域网权限',
      canTrustCert: false,
      canSwitchToHttp: isHttps,
    };
  }

  return {
    kind: 'network_error',
    message: raw ? `网络请求失败：${raw}` : '网络请求失败，请检查 NAS 地址、协议与端口',
    canTrustCert: false,
    canSwitchToHttp: isHttps,
  };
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

export type ClassifiedSynologyLoginOutcome =
  | {
      kind: 'tls_untrusted';
      nextStep: 'credentials';
      modalMessage: string;
      bannerMessage: string;
    }
  | {
      kind: 'two_factor_required';
      nextStep: 'otp';
      modalMessage: string;
      bannerMessage: string;
    }
  | {
      kind: 'otp_invalid';
      nextStep: 'otp';
      modalMessage: string;
      bannerMessage: string;
    }
  | {
      kind: 'invalid_credentials';
      nextStep: 'credentials';
      modalMessage: string;
      bannerMessage: string;
    }
  | {
      kind: 'network_or_other';
      modalMessage: string;
      bannerMessage: string;
      diagnosticDetail: string | null;
      canSwitchToHttp: boolean;
    };

/**
 * 统一解析群晖登录异常（供相册整理与下载管理器登录控制器共用，零 RN 依赖）。
 */
export function classifySynologyLoginException(
  err: unknown,
  ctx: {
    connectionMode: 'direct' | 'quickconnect';
    host: string;
    account: string;
    scheme: 'https' | 'http';
  },
): ClassifiedSynologyLoginOutcome {
  const errObj =
    err && typeof err === 'object' ? (err as Record<string, unknown>) : null;
  const errName = typeof errObj?.name === 'string' ? errObj.name : '';
  const rawMessage =
    err instanceof Error
      ? err.message
      : typeof errObj?.message === 'string'
        ? errObj.message
        : String(err);

  if (errName === 'SynologyTlsUntrustedError') {
    return {
      kind: 'tls_untrusted',
      nextStep: 'credentials',
      modalMessage: rawMessage,
      bannerMessage: rawMessage,
    };
  }

  if (errName === 'SynologyTwoFactorRequiredError') {
    return {
      kind: 'two_factor_required',
      nextStep: 'otp',
      modalMessage: rawMessage,
      bannerMessage: rawMessage,
    };
  }

  if (errName === 'SynologyOtpInvalidError') {
    return {
      kind: 'otp_invalid',
      nextStep: 'otp',
      modalMessage: rawMessage,
      bannerMessage: rawMessage,
    };
  }

  if (errName === 'SynologyApiError' && errObj?.code === 400) {
    return {
      kind: 'invalid_credentials',
      nextStep: 'credentials',
      modalMessage: rawMessage,
      bannerMessage: rawMessage,
    };
  }

  if (errName === 'SynologyNetworkError') {
    const hostPrefix =
      ctx.connectionMode === 'direct'
        ? detectSuspiciousNasHost(ctx.host, ctx.account)
        : null;
    const modalMessage = hostPrefix ? `${hostPrefix}\n\n${rawMessage}` : rawMessage;
    const diagnosticDetail =
      typeof errObj?.diagnosticDetail === 'string' && errObj.diagnosticDetail.trim()
        ? errObj.diagnosticDetail
        : null;
    const canSwitchToHttp =
      ctx.connectionMode === 'direct' && Boolean(errObj?.canSwitchToHttp);
    return {
      kind: 'network_or_other',
      modalMessage,
      bannerMessage: rawMessage,
      diagnosticDetail,
      canSwitchToHttp,
    };
  }

  return {
    kind: 'network_or_other',
    modalMessage: rawMessage,
    bannerMessage: rawMessage,
    diagnosticDetail: null,
    canSwitchToHttp:
      ctx.connectionMode === 'direct' &&
      ctx.scheme === 'https' &&
      classifyNasNetworkError({ errorMessage: rawMessage, scheme: ctx.scheme })
        .canSwitchToHttp,
  };
}

export interface NasFolderBreadcrumbItem {
  label: string;
  path: string;
  depth: number;
}

/**
 * 根据目录栈构造可点击回退的面包屑序列（depth=0 为共享文件夹根目录）。
 */
export function buildNasFolderBreadcrumbs(
  folderStack: readonly string[],
): NasFolderBreadcrumbItem[] {
  const crumbs: NasFolderBreadcrumbItem[] = [
    { label: '共享根目录', path: '', depth: 0 },
  ];
  for (let i = 0; i < folderStack.length; i += 1) {
    const rawPath = folderStack[i] ?? '';
    const segments = rawPath.split('/').filter(Boolean);
    const leaf = segments[segments.length - 1] ?? rawPath;
    crumbs.push({
      label: leaf || `目录 ${i + 1}`,
      path: rawPath,
      depth: i + 1,
    });
  }
  return crumbs;
}

export type DownloadEmptyStateActionKind =
  | 'reset_filter'
  | 'open_login'
  | 'open_add';

export interface DownloadEmptyStateMeta {
  title: string;
  subtitle: string;
  actionKind: DownloadEmptyStateActionKind;
  actionLabel: string;
}

/**
 * 根据当前模式、登录态与筛选器，解析 NAS 下载列表为空时的自解释提示与一键下一步动作。
 */
export function resolveDownloadEmptyStateMeta(params: {
  mode: 'nas' | 'demo';
  connected: boolean;
  filter: string;
  filterLabel?: string;
  totalTaskCount: number;
}): DownloadEmptyStateMeta {
  if (params.filter !== 'all' && params.totalTaskCount > 0) {
    const label = params.filterLabel || params.filter;
    return {
      title: `当前无「${label}」状态的任务`,
      subtitle: `全部队列中共有 ${params.totalTaskCount} 项任务，可切回查看完整列表`,
      actionKind: 'reset_filter',
      actionLabel: '切回全部任务',
    };
  }

  if (params.mode === 'nas' && !params.connected) {
    return {
      title: '尚未连接群晖 Download Station',
      subtitle: '连接后即可查看实时下载/做种速率，并远程投递磁力链或 .torrent 种子文件',
      actionKind: 'open_login',
      actionLabel: '连接群晖 NAS',
    };
  }

  return {
    title: params.mode === 'demo' ? '演示队列已清空' : 'Download Station 当前暂无下载任务',
    subtitle:
      params.mode === 'demo'
        ? '可新建模拟任务体验流程，或切换至「群晖 NAS 实连」管理真实下载'
        : '支持粘贴磁力链 / HTTP 直链，或上传本地 .torrent 种子文件到指定 NAS 共享目录',
    actionKind: 'open_add',
    actionLabel: '新建下载任务',
  };
}
