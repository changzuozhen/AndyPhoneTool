/**
 * NIMA 模型清单、安全校验与引擎切换纯策略层（零 RN/expo 运行时依赖，供 App 与 node --test 共用）。
 *
 * 严格约束（docs/photo-cull-design.md §16.3 / Q6）：
 * - 模型权重（`.mlmodel` / `.mlmodelc` / `.tflite`）绝不打进安装包、绝不提交进仓库；
 * - 不预置未经验证的 CDN 直链或伪造 SHA-256；仅在 manifest 或用户同时提供合法 HTTPS URL
 *   与 64 位 SHA-256 摘要时才允许执行直连下载，否则引导本地文件导入或自定义镜像地址；
 * - 校验 URL 时强制 `https://` 且拒绝私网 / 回环 / 链路本地 / 保留地址与内嵌凭据。
 */
import type { QualityEngineFlag } from 'image-quality-analyzer';

// @ts-ignore TS5097 (node --test ESM requires .ts specifier while tsconfig omits allowImportingTsExtensions)
import { ASYNC_STORAGE_KEYS } from '../../constants/storageKeys.ts';
import type { QualityEngineMode } from './qualityScoring';

export const QUALITY_ENGINE_PREF_KEY = ASYNC_STORAGE_KEYS.QUALITY_ENGINE_PREF;
export const NIMA_MODELS_DIR_NAME = 'nima-models';
export const NIMA_MODELS_META_FILE_NAME = 'manifest.json';

export const NIMA_MODEL_LICENSE_NOTICE = [
  'NIMA 模型开源许可声明（Apache-2.0）',
  '模型来源：idealo / image-quality-assessment（NIMA，MobileNet backbone）',
  '仓库地址：https://github.com/idealo/image-quality-assessment',
  '许可协议：Apache License 2.0（https://www.apache.org/licenses/LICENSE-2.0）',
  '分发说明：本应用不内置任何 NIMA 模型权重，亦不向代码仓库提交模型文件；',
  '仅在你主动启用时通过 HTTPS 按需下载或本地导入至 App 沙盒（nima-models/），',
  '并通过 SHA-256 校验完整性，可随时在设置或存储中心一键删除。',
].join('\n');

export type NimaModelKind = 'technical' | 'aesthetic';
export type NimaModelPlatform = 'ios' | 'android';

export interface NimaModelSpec {
  kind: NimaModelKind;
  platform: NimaModelPlatform;
  /** 沙盒内模型文件名（下载/导入原始文件；iOS 编译后目录名见 compiledDirName） */
  filename: string;
  /** iOS CoreML 编译后的 `.mlmodelc` 目录名 */
  compiledDirName?: string;
  /** 界面展示名 */
  label: string;
  /** 预期文件字节数（0 表示未知/依自定义转换版本而定） */
  expectedSizeBytes: number;
  /** 期望 SHA-256（小写 64 位十六进制）；空串表示未预置可验证摘要 */
  sha256: string;
  /** 直连 HTTPS 下载地址；空串表示未预置可验证镜像地址 */
  downloadUrl: string;
  /** 模型清单版本号 */
  version: string;
}

export interface NimaModelManifestMeta {
  sourceRepo: string;
  author: string;
  backbone: string;
  license: 'Apache-2.0';
  licenseUrl: string;
  specs: Readonly<Record<NimaModelPlatform, Readonly<Record<NimaModelKind, NimaModelSpec>>>>;
}

/**
 * 预置模型登记表。
 * 为避免伪造不可用的 SHA-256 或假成功下载，在有真实托管 CDN 与可核验摘要之前，
 * `downloadUrl` 与 `sha256` 均留空，由用户在设置页填入自建 HTTPS 镜像 + SHA-256 或本地导入。
 */
export const NIMA_MODEL_REGISTRY: Readonly<
  Record<NimaModelPlatform, Readonly<Record<NimaModelKind, NimaModelSpec>>>
> = {
  ios: {
    technical: {
      kind: 'technical',
      platform: 'ios',
      filename: 'nima_technical.mlmodel',
      compiledDirName: 'nima_technical.mlmodelc',
      label: 'NIMA 技术清晰度（CoreML）',
      expectedSizeBytes: 0,
      sha256: '',
      downloadUrl: '',
      version: 'idealo-mobilenet-v1',
    },
    aesthetic: {
      kind: 'aesthetic',
      platform: 'ios',
      filename: 'nima_aesthetic.mlmodel',
      compiledDirName: 'nima_aesthetic.mlmodelc',
      label: 'NIMA 美学评分（CoreML）',
      expectedSizeBytes: 0,
      sha256: '',
      downloadUrl: '',
      version: 'idealo-mobilenet-v1',
    },
  },
  android: {
    technical: {
      kind: 'technical',
      platform: 'android',
      filename: 'nima_technical.tflite',
      label: 'NIMA 技术清晰度（LiteRT / TFLite）',
      expectedSizeBytes: 0,
      sha256: '',
      downloadUrl: '',
      version: 'idealo-mobilenet-v1',
    },
    aesthetic: {
      kind: 'aesthetic',
      platform: 'android',
      filename: 'nima_aesthetic.tflite',
      label: 'NIMA 美学评分（LiteRT / TFLite）',
      expectedSizeBytes: 0,
      sha256: '',
      downloadUrl: '',
      version: 'idealo-mobilenet-v1',
    },
  },
};

export const NIMA_MODEL_MANIFEST: NimaModelManifestMeta = {
  sourceRepo: 'https://github.com/idealo/image-quality-assessment',
  author: 'idealo',
  backbone: 'MobileNet',
  license: 'Apache-2.0',
  licenseUrl: 'https://www.apache.org/licenses/LICENSE-2.0',
  specs: NIMA_MODEL_REGISTRY,
};

export interface NimaModelFileStatus {
  kind: NimaModelKind;
  present: boolean;
  compiled: boolean;
  sizeBytes: number;
  sha256?: string;
  source?: 'download' | 'import' | 'unknown';
  updatedAt?: number;
}

export interface NimaModelsStatus {
  platformSupported: boolean;
  directoryExists: boolean;
  technical: NimaModelFileStatus;
  aesthetic: NimaModelFileStatus;
  totalBytes: number;
  ready: boolean;
}

export type NimaUrlValidationResult =
  | { ok: true; url: string }
  | { ok: false; error: string };

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/**
 * 规整智能初筛引擎偏好，非法值一律安全回退到 `'system'`。
 */
export function sanitizeQualityEngineMode(raw: unknown): QualityEngineMode {
  if (raw === 'nima' || raw === 'compare' || raw === 'system') {
    return raw;
  }
  return 'system';
}

/**
 * 规整 64 位十六进制 SHA-256 字符串（大小写不敏感）；非法则返回 `null`。
 */
export function normalizeSha256Hex(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().toLowerCase();
  if (!SHA256_HEX_RE.test(trimmed)) return null;
  return trimmed;
}

/**
 * 校验两个 SHA-256 十六进制摘要是否一致（大小写不敏感 + 固定长度异或比较）。
 */
export function verifySha256Match(actualHex: string, expectedHex: string): boolean {
  const actual = normalizeSha256Hex(actualHex);
  const expected = normalizeSha256Hex(expectedHex);
  if (!actual || !expected) return false;
  let diff = 0;
  for (let i = 0; i < 64; i += 1) {
    diff |= actual.charCodeAt(i) ^ expected.charCodeAt(i);
  }
  return diff === 0;
}

function isDisallowedIpv4(host: string): boolean {
  const match = IPV4_RE.exec(host);
  if (!match) return false;
  const a = Number(match[1]);
  const b = Number(match[2]);
  const c = Number(match[3]);
  const d = Number(match[4]);
  if (a > 255 || b > 255 || c > 255 || d > 255) return true;

  if (a === 0) return true; // 0.0.0.0/8 unspecified
  if (a === 10) return true; // 10.0.0.0/8 private
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 private
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 private
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 IETF protocol assignments
  if (a >= 224) return true; // multicast / reserved
  return false;
}

function parseHexMappedIpv4(tail: string): string | null {
  const parts = tail.split(':');
  if (parts.length !== 2) return null;
  if (!/^[0-9a-f]{1,4}$/.test(parts[0]) || !/^[0-9a-f]{1,4}$/.test(parts[1])) {
    return null;
  }
  const hi = parseInt(parts[0], 16);
  const lo = parseInt(parts[1], 16);
  const a = (hi >> 8) & 0xff;
  const b = hi & 0xff;
  const c = (lo >> 8) & 0xff;
  const d = lo & 0xff;
  return `${a}.${b}.${c}.${d}`;
}

function isDisallowedIpv6(rawHost: string): boolean {
  if (!rawHost.includes(':')) return false;
  const host = rawHost.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === '::' || host === '::1') return true;
  if (host.startsWith('::ffff:')) {
    const mapped = host.slice('::ffff:'.length);
    if (isDisallowedIpv4(mapped)) return true;
    const dotted = parseHexMappedIpv4(mapped);
    if (dotted && isDisallowedIpv4(dotted)) return true;
  }
  const firstGroup = host.split(':', 1)[0] ?? '';
  if (/^[0-9a-f]{1,4}$/.test(firstGroup)) {
    const first = parseInt(firstGroup, 16);
    if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
    if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((first & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  }
  return false;
}

/**
 * 校验 NIMA 模型下载地址：仅允许公网 `https://` URL，禁止内嵌凭据、localhost、局域网/私网/链路本地地址。
 */
export function validateNimaModelDownloadUrl(rawUrl: string): NimaUrlValidationResult {
  if (typeof rawUrl !== 'string') {
    return { ok: false, error: '请输入有效的 HTTPS 模型下载地址' };
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { ok: false, error: '下载地址不能为空' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: '下载地址格式不正确' };
  }

  if (parsed.protocol !== 'https:') {
    return { ok: false, error: '仅允许使用 HTTPS 协议下载模型' };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, error: '下载地址不得包含账号或密码信息' };
  }

  const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (!host) {
    return { ok: false, error: '下载地址缺少有效主机名' };
  }

  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.home.arpa') ||
    host.endsWith('.lan')
  ) {
    return { ok: false, error: '不允许从 localhost 或内网域名下载模型' };
  }

  if (isDisallowedIpv4(host) || isDisallowedIpv6(host)) {
    return { ok: false, error: '不允许从私网、回环或保留 IP 地址下载模型' };
  }

  return { ok: true, url: parsed.toString() };
}

/**
 * 判断成对的 NIMA 模型（technical + aesthetic）是否均已就绪。
 */
export function isNimaModelPairReady(
  state:
    | {
        technical?: { present?: boolean } | null;
        aesthetic?: { present?: boolean } | null;
      }
    | null
    | undefined,
): boolean {
  return Boolean(state?.technical?.present && state?.aesthetic?.present);
}

/**
 * 获取指定平台与类型的 NIMA 模型清单项。
 */
export function getNimaModelSpec(
  platform: NimaModelPlatform,
  kind: NimaModelKind,
): NimaModelSpec {
  return NIMA_MODEL_REGISTRY[platform][kind];
}

/**
 * 判断某模型清单项是否已配置有效直连 HTTPS 地址与 64 位 SHA-256。
 */
export function hasConfiguredNimaDownload(spec: NimaModelSpec): boolean {
  return (
    validateNimaModelDownloadUrl(spec.downloadUrl).ok &&
    normalizeSha256Hex(spec.sha256) !== null
  );
}

/**
 * 根据用户所选模式与模型就绪状态判断是否向原生模块传入 `'nima'` flag。
 */
export function shouldEnableNimaEngineForMode(
  engine: QualityEngineMode,
  nimaModelReady: boolean,
): boolean {
  return Boolean(nimaModelReady && (engine === 'nima' || engine === 'compare'));
}

/**
 * 解析传给原生 `analyzeQualityAsync` 的 `engines` 数组：
 * 仅当模型就绪且模式为 `'nima' | 'compare'` 时才包含 `'nima'`。
 */
export function resolveQualityEngineFlagsForScan(options: {
  engine: QualityEngineMode;
  aestheticsSupported: boolean;
  nimaModelReady: boolean;
}): QualityEngineFlag[] {
  const flags: QualityEngineFlag[] = ['system'];
  if (options.aestheticsSupported) {
    flags.push('aesthetics');
  }
  if (shouldEnableNimaEngineForMode(options.engine, options.nimaModelReady)) {
    flags.push('nima');
  }
  return flags;
}

/**
 * 脱敏展示 SHA-256（如 `abcd1234…ef567890`）。
 */
export function formatShortSha256(hex: string | undefined): string {
  const normalized = normalizeSha256Hex(hex);
  if (!normalized) return '—';
  return `${normalized.slice(0, 8)}…${normalized.slice(-8)}`;
}

/**
 * 生成空的不可用状态（Web 端或异常回退）。
 */
export function createEmptyNimaModelsStatus(platformSupported: boolean): NimaModelsStatus {
  return {
    platformSupported,
    directoryExists: false,
    technical: { kind: 'technical', present: false, compiled: false, sizeBytes: 0 },
    aesthetic: { kind: 'aesthetic', present: false, compiled: false, sizeBytes: 0 },
    totalBytes: 0,
    ready: false,
  };
}
