import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export type DebugIconVariant = 'debug' | 'release';
export type DebugIconPlatform = 'ios' | 'android';
export type DebugIconTarget = 'device' | 'simulator' | 'apk' | 'preview';

export type PackageLabel = {
  /** Namespace prefix ending with `.`, e.g. `com.changzuozhen.` */
  prefix: string;
  /** Remaining identity suffix, e.g. `AndyPhoneTool.dev` or `AndyPhoneTool` */
  suffix: string;
};

export type DebugIconMetadata = {
  schemaVersion: 1;
  appName: string;
  version: string;
  buildNumber: string | null;
  bundleId: string;
  androidPackage: string;
  platform: DebugIconPlatform;
  variant: DebugIconVariant;
  configuration: 'D' | 'R';
  target: DebugIconTarget;
  packageLabel: PackageLabel;
  branch: string;
  branchLabel: string;
  ahead: number;
  behind: number;
  worktreeTag: string | null;
  commit: string;
  commitShort: string;
  dirty: boolean;
  dirtyCount: number;
  metroEndpoint: string | null;
  note: string | null;
  builtAt: string;
  builtAtShort: string;
  /** 2-line header for the colored top band */
  headerLines: [string, string];
  /** 5-line diagnostic body below the header band */
  bodyLines: [string, string, string, string, string];
  /** Combined 7 lines for CLI inspection and previews */
  lines: [string, string, string, string, string, string, string];
  /** Highlight flag for the custom note / line 2 */
  noteHighlighted: boolean;
  /** True only when the primary home-screen icon slot itself was overwritten with debug provenance */
  primaryIconIsDebug?: boolean;
};

export type CollectMetadataOptions = {
  root: string;
  platform: DebugIconPlatform;
  variant: DebugIconVariant;
  target?: DebugIconTarget;
  metroHost?: string | null;
  metroPort?: number | null;
  note?: string | null;
  maskIp?: boolean;
  branchLabelOverride?: string | null;
  bundleIdOverride?: string | null;
  now?: Date;
  /** Optional injected git state (used by deterministic tests) */
  gitStateOverride?: Partial<GitSnapshot>;
};

export type GitSnapshot = {
  branch: string;
  commit: string;
  dirtyCount: number;
  ahead: number;
  behind: number;
  worktreeTag: string | null;
};

const SHANGHAI_TZ = 'Asia/Shanghai';
const DEFAULT_METRO_PORT = 8081;
const BRANCH_PREFIX_RE = /^(feat|feature|fix|bugfix|chore|local|test|refactor|perf)\//;

export function sha256Hex(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

function isWideCodePoint(codePoint: number): boolean {
  return (
    (codePoint >= 0x1100 && codePoint <= 0x115f) ||
    codePoint === 0x2329 ||
    codePoint === 0x232a ||
    (codePoint >= 0x2e80 && codePoint <= 0x303e) ||
    (codePoint >= 0x3040 && codePoint <= 0x33ff) ||
    (codePoint >= 0x3400 && codePoint <= 0x4dbf) ||
    (codePoint >= 0x4e00 && codePoint <= 0x9fff) ||
    (codePoint >= 0xa000 && codePoint <= 0xa4cf) ||
    (codePoint >= 0xac00 && codePoint <= 0xd7a3) ||
    (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
    (codePoint >= 0xfe10 && codePoint <= 0xfe19) ||
    (codePoint >= 0xfe30 && codePoint <= 0xfe6f) ||
    (codePoint >= 0xff00 && codePoint <= 0xff60) ||
    (codePoint >= 0xffe0 && codePoint <= 0xffe6) ||
    (codePoint >= 0x20000 && codePoint <= 0x2fffd) ||
    (codePoint >= 0x30000 && codePoint <= 0x3fffd)
  );
}

/**
 * Compute terminal/icon visual column width (CJK full-width = 2, ASCII = 1).
 */
export function displayWidth(value: string): number {
  let total = 0;
  for (const ch of value) {
    const cp = ch.codePointAt(0) ?? 0;
    total += isWideCodePoint(cp) ? 2 : 1;
  }
  return total;
}

/**
 * Deterministically shorten a label to fit within `maxWidth` visual columns,
 * appending `~` + 2-char SHA256 digest when truncated.
 */
export function shortLabel(value: string, maxWidth: number): string {
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!cleaned) {
    throw new Error('INVALID_LABEL: label cannot be empty');
  }
  if (displayWidth(cleaned) <= maxWidth) {
    return cleaned;
  }
  const suffix = `~${sha256Hex(cleaned).slice(0, 2)}`;
  const suffixWidth = displayWidth(suffix);
  let out = '';
  let used = 0;
  for (const ch of cleaned) {
    const w = displayWidth(ch);
    if (used + w + suffixWidth > maxWidth) break;
    out += ch;
    used += w;
  }
  return `${out}${suffix}`;
}

/**
 * Split a reverse-DNS bundle/package ID into 2 readable header lines.
 * Preserves `com.changzuozhen` on line 1 and `AndyPhoneTool.dev` on line 2
 * without prematurely hashing common developer namespaces.
 */
export function splitPackageLabel(packageId: string): PackageLabel {
  const cleaned = packageId.trim();
  const segments = cleaned.split('.');
  if (segments.length < 2 || segments.some((s) => !s)) {
    throw new Error(`INVALID_PACKAGE_ID: ${packageId}`);
  }
  const namespace = segments.slice(0, 2).join('.');
  const identity = segments.slice(2).join('.') || segments[segments.length - 1]!;
  if (segments.length === 2) {
    return {
      prefix: `${shortLabel(segments[0]!, 18)}.`,
      suffix: shortLabel(segments[1]!, 18),
    };
  }
  return {
    prefix: `${shortLabel(namespace, 18)}.`,
    suffix: shortLabel(identity, 18),
  };
}

export function formatShanghaiTime(now: Date = new Date()): {
  iso: string;
  short: string;
} {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: SHANGHAI_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const parts = Object.fromEntries(
    formatter.formatToParts(now).map((p) => [p.type, p.value]),
  );
  const year = parts.year ?? '1970';
  const month = parts.month ?? '01';
  const day = parts.day ?? '01';
  const hour = parts.hour ?? '00';
  const minute = parts.minute ?? '00';
  const second = parts.second ?? '00';
  return {
    iso: `${year}-${month}-${day}T${hour}:${minute}:${second}+08:00`,
    short: `${month}/${day} ${hour}:${minute}`,
  };
}

export function maskIpv4Host(host: string): string {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host.trim());
  if (!match) return host;
  return `${match[1]}.${match[2]}.*.*`;
}

export function formatMetroLine(options: {
  variant: DebugIconVariant;
  metroHost?: string | null;
  metroPort?: number | null;
  maskIp?: boolean;
  worktreeTag?: string | null;
}): { line: string; endpoint: string | null } {
  const port = options.metroPort ?? DEFAULT_METRO_PORT;
  if (options.variant === 'release') {
    const line = options.worktreeTag
      ? `离线JS·${options.worktreeTag}`
      : '离线JS·独立包';
    return { line, endpoint: null };
  }

  const rawHost = options.metroHost?.trim() || '';
  if (!rawHost) {
    const line = `Metro:${port}`;
    return { line, endpoint: null };
  }

  const endpoint = `http://${rawHost}:${port}`;
  const displayHost = options.maskIp ? maskIpv4Host(rawHost) : rawHost;
  const candidate =
    port === DEFAULT_METRO_PORT ? `M:${displayHost}` : `M:${displayHost}:${port}`;

  if (displayWidth(candidate) <= 18) {
    return { line: candidate, endpoint };
  }
  const compactHost = displayHost.includes('.')
    ? displayHost.split('.').slice(-2).join('.')
    : shortLabel(displayHost, 10);
  const compact =
    port === DEFAULT_METRO_PORT ? `M:${compactHost}` : `M:${compactHost}:${port}`;
  return { line: shortLabel(compact, 18), endpoint };
}

export function formatBranchLabel(options: {
  branch: string;
  ahead?: number;
  behind?: number;
  worktreeTag?: string | null;
  override?: string | null;
}): string {
  const rawBase = options.override?.trim()
    ? options.override.trim()
    : options.branch.replace(BRANCH_PREFIX_RE, '');

  const syncParts: string[] = [];
  if ((options.ahead ?? 0) > 0) syncParts.push(`↑${Math.min(options.ahead!, 99)}`);
  if ((options.behind ?? 0) > 0) syncParts.push(`↓${Math.min(options.behind!, 99)}`);
  const syncSuffix = syncParts.length > 0 ? ` ${syncParts.join('')}` : '';
  const wtPrefix = options.worktreeTag ? `${options.worktreeTag}·` : '';

  const maxTotal = 16;
  const reserved = displayWidth(wtPrefix) + displayWidth(syncSuffix);
  const baseLimit = Math.max(4, maxTotal - reserved);
  return `${wtPrefix}${shortLabel(rawBase || 'HEAD', baseLimit)}${syncSuffix}`;
}

export function formatCommitLabel(commit: string, dirtyCount: number): string {
  const cleanSha = commit.trim() || '0000000';
  if (dirtyCount <= 0) {
    return cleanSha.slice(0, 7);
  }
  const count = Math.min(dirtyCount, 99);
  return `${cleanSha.slice(0, 6)}+${count}`;
}

function readGit(root: string, args: string[]): string | null {
  try {
    return execFileSync('git', ['-C', root, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null;
  }
}

export function collectGitSnapshot(root: string): GitSnapshot {
  const commit = readGit(root, ['rev-parse', 'HEAD']) ?? '0000000';
  const rawBranch = readGit(root, ['rev-parse', '--abbrev-ref', 'HEAD']) ?? 'detached';
  const branch = rawBranch === 'HEAD' ? 'detached' : rawBranch;

  const porcelain = readGit(root, ['status', '--porcelain=v1', '--untracked-files=normal']);
  const dirtyCount = porcelain
    ? porcelain.split('\n').filter((line) => line.trim().length > 0).length
    : 0;

  let ahead = 0;
  let behind = 0;
  const revList = readGit(root, ['rev-list', '--left-right', '--count', '@{upstream}...HEAD']);
  if (revList) {
    const parts = revList.split(/\s+/);
    if (parts.length === 2) {
      behind = Number.parseInt(parts[0]!, 10) || 0;
      ahead = Number.parseInt(parts[1]!, 10) || 0;
    }
  }

  let worktreeTag: string | null = null;
  const gitDir = readGit(root, ['rev-parse', '--absolute-git-dir']);
  const commonDir = readGit(root, ['rev-parse', '--git-common-dir']);
  if (gitDir && commonDir) {
    const normalizedCommon = commonDir.startsWith('/')
      ? commonDir
      : join(root, commonDir);
    if (gitDir !== normalizedCommon) {
      worktreeTag = `w${sha256Hex(root).slice(0, 3)}`;
    }
  }

  return { branch, commit, dirtyCount, ahead, behind, worktreeTag };
}

function readEnvLocalValue(root: string, key: string): string | null {
  const envPath = join(root, '.env.local');
  if (!existsSync(envPath)) return null;
  try {
    for (const line of readFileSync(envPath, 'utf8').split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const idx = trimmed.indexOf('=');
      if (idx === -1) continue;
      if (trimmed.slice(0, idx).trim() === key) {
        return trimmed.slice(idx + 1).trim() || null;
      }
    }
  } catch {
    return null;
  }
  return null;
}

function readAppIdentityFromRepo(root: string): {
  appName: string;
  version: string;
  buildNumber: string | null;
  iosBundleId: string;
  androidPackage: string;
} {
  let appName = 'AndyPhoneTool';
  let version = '0.0.0';
  let buildNumber: string | null = null;
  let iosBundleId = 'com.changzuozhen.AndyPhoneTool';
  let androidPackage = 'com.changzuozhen.AndyPhoneTool';

  const pkgPath = join(root, 'package.json');
  if (existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as {
        name?: string;
        version?: string;
      };
      if (pkg.version) version = pkg.version;
    } catch {
      // keep default
    }
  }

  const appJsonPath = join(root, 'app.json');
  if (existsSync(appJsonPath)) {
    try {
      const appJson = JSON.parse(readFileSync(appJsonPath, 'utf8')) as {
        expo?: {
          name?: string;
          version?: string;
          ios?: { bundleIdentifier?: string; buildNumber?: string };
          android?: { package?: string; versionCode?: number };
        };
      };
      const expo = appJson.expo;
      if (expo?.name) appName = expo.name;
      if (expo?.version) version = expo.version;
      if (expo?.ios?.bundleIdentifier) iosBundleId = expo.ios.bundleIdentifier;
      if (expo?.android?.package) androidPackage = expo.android.package;
      if (expo?.ios?.buildNumber) buildNumber = String(expo.ios.buildNumber);
      else if (expo?.android?.versionCode != null) buildNumber = String(expo.android.versionCode);
    } catch {
      // keep defaults
    }
  }

  const envBundleId =
    process.env.EXPO_IOS_BUNDLE_IDENTIFIER?.trim() ||
    readEnvLocalValue(root, 'EXPO_IOS_BUNDLE_IDENTIFIER');
  if (envBundleId) {
    iosBundleId = envBundleId;
  }

  const envBuildNumber =
    process.env.EXPO_PUBLIC_BUILD_NUMBER?.trim() ||
    process.env.EXPO_BUILD_NUMBER?.trim() ||
    null;
  if (envBuildNumber) {
    buildNumber = envBuildNumber;
  }

  return { appName, version, buildNumber, iosBundleId, androidPackage };
}

export function resolveBundleId(
  root: string,
  platform: DebugIconPlatform,
  override?: string | null,
): string {
  if (override?.trim()) return override.trim();
  const identity = readAppIdentityFromRepo(root);
  return platform === 'ios' ? identity.iosBundleId : identity.androidPackage;
}

function targetLabel(target: DebugIconTarget): string {
  switch (target) {
    case 'simulator':
      return '模拟';
    case 'apk':
      return 'APK';
    case 'preview':
      return '预览';
    case 'device':
    default:
      return '真机';
  }
}

export function collectDebugIconMetadata(
  options: CollectMetadataOptions,
): DebugIconMetadata {
  const identity = readAppIdentityFromRepo(options.root);
  const gitBase = collectGitSnapshot(options.root);
  const git: GitSnapshot = {
    ...gitBase,
    ...options.gitStateOverride,
  };

  const bundleId = options.bundleIdOverride?.trim()
    ? options.bundleIdOverride.trim()
    : options.platform === 'ios'
      ? identity.iosBundleId
      : identity.androidPackage;
  const packageLabel = splitPackageLabel(bundleId);

  const configuration: 'D' | 'R' = options.variant === 'debug' ? 'D' : 'R';
  const target: DebugIconTarget = options.target ?? 'device';
  const time = formatShanghaiTime(options.now ?? new Date());

  const maskIp =
    options.maskIp ?? (process.env.APTOOL_ICON_MASK_IP?.trim() === '1');
  const noteRaw =
    options.note !== undefined
      ? options.note
      : (process.env.APTOOL_ICON_NOTE ?? null);
  const cleanedNote = noteRaw?.trim() ? shortLabel(noteRaw.trim(), 15) : null;

  const branchOverride =
    options.branchLabelOverride !== undefined
      ? options.branchLabelOverride
      : (process.env.APTOOL_ICON_BRANCH_LABEL ?? null);

  const modeWord = options.variant === 'debug' ? '调' : '离';
  const buildSuffix = identity.buildNumber ? `#${identity.buildNumber}` : '';
  const bodyLine1 = shortLabel(
    `${modeWord}·${targetLabel(target)}·v${identity.version}${buildSuffix}`,
    18,
  );

  const metro = formatMetroLine({
    variant: options.variant,
    metroHost: options.metroHost,
    metroPort: options.metroPort,
    maskIp,
    worktreeTag: git.worktreeTag,
  });
  const bodyLine2 = cleanedNote ?? metro.line;
  const bodyLine3 = formatBranchLabel({
    branch: git.branch,
    ahead: git.ahead,
    behind: git.behind,
    worktreeTag: git.worktreeTag,
    override: branchOverride,
  });
  const bodyLine4 = formatCommitLabel(git.commit, git.dirtyCount);
  const bodyLine5 = time.short;

  const headerLine1 = packageLabel.prefix.replace(/\.$/, '');
  const headerLine2 = packageLabel.suffix;

  const headerLines: [string, string] = [headerLine1, headerLine2];
  const bodyLines: [string, string, string, string, string] = [
    bodyLine1,
    bodyLine2,
    bodyLine3,
    bodyLine4,
    bodyLine5,
  ];

  return {
    schemaVersion: 1,
    appName: identity.appName,
    version: identity.version,
    buildNumber: identity.buildNumber,
    bundleId,
    androidPackage: identity.androidPackage,
    platform: options.platform,
    variant: options.variant,
    configuration,
    target,
    packageLabel,
    branch: git.branch,
    branchLabel: bodyLine3,
    ahead: git.ahead,
    behind: git.behind,
    worktreeTag: git.worktreeTag,
    commit: git.commit,
    commitShort: bodyLine4,
    dirty: git.dirtyCount > 0,
    dirtyCount: git.dirtyCount,
    metroEndpoint: metro.endpoint,
    note: cleanedNote,
    builtAt: time.iso,
    builtAtShort: time.short,
    headerLines,
    bodyLines,
    lines: [
      headerLine1,
      headerLine2,
      bodyLine1,
      bodyLine2,
      bodyLine3,
      bodyLine4,
      bodyLine5,
    ],
    noteHighlighted: cleanedNote !== null,
  };
}
