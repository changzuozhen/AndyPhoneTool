/**
 * Pure build-provenance parsing & formatting helpers shared by the app UI
 * and Node unit tests (zero React Native / Expo runtime imports).
 */

export type AppBuildProvenance = {
  schemaVersion: 1;
  appName: string;
  version: string;
  buildNumber: string | null;
  bundleId: string;
  androidPackage: string;
  platform: 'ios' | 'android';
  variant: 'debug' | 'release';
  configuration: 'D' | 'R';
  target: 'device' | 'simulator' | 'apk' | 'preview';
  packageLabel: {
    prefix: string;
    suffix: string;
  };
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
  headerLines: [string, string];
  bodyLines: [string, string, string, string, string];
  lines: [string, string, string, string, string, string, string];
  noteHighlighted: boolean;
  primaryIconIsDebug?: boolean;
};

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function sanitizeCandidate(raw: unknown): AppBuildProvenance | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (!isNonEmptyString(obj.commit) || !isNonEmptyString(obj.branch)) return null;

  const variant: 'debug' | 'release' = obj.variant === 'release' ? 'release' : 'debug';
  const configuration: 'D' | 'R' = variant === 'release' ? 'R' : 'D';
  const platform: 'ios' | 'android' = obj.platform === 'android' ? 'android' : 'ios';
  const target: AppBuildProvenance['target'] =
    obj.target === 'simulator' || obj.target === 'apk' || obj.target === 'preview'
      ? obj.target
      : 'device';

  const bundleId = isNonEmptyString(obj.bundleId)
    ? obj.bundleId.trim()
    : 'com.changzuozhen.AndyPhoneTool';
  const androidPackage = isNonEmptyString(obj.androidPackage)
    ? obj.androidPackage.trim()
    : 'com.changzuozhen.AndyPhoneTool';
  const pkgLabelRaw = obj.packageLabel as Record<string, unknown> | undefined;
  const fallbackSegments = bundleId.split('.');
  const prefix = isNonEmptyString(pkgLabelRaw?.prefix)
    ? pkgLabelRaw!.prefix.trim()
    : `${fallbackSegments.slice(0, 2).join('.')}.`;
  const suffix = isNonEmptyString(pkgLabelRaw?.suffix)
    ? pkgLabelRaw!.suffix.trim()
    : fallbackSegments.slice(2).join('.') || 'AndyPhoneTool';

  const dirtyCount = Math.max(0, Math.floor(asNumber(obj.dirtyCount, 0)));
  const dirty = Boolean(obj.dirty) || dirtyCount > 0;
  const commit = obj.commit.trim();
  const commitShort = isNonEmptyString(obj.commitShort)
    ? obj.commitShort.trim()
    : dirty
      ? `${commit.slice(0, 6)}+${Math.min(Math.max(1, dirtyCount), 99)}`
      : commit.slice(0, 7);
  const branch = obj.branch.trim();
  const branchLabel = isNonEmptyString(obj.branchLabel) ? obj.branchLabel.trim() : branch;
  const version = isNonEmptyString(obj.version) ? obj.version.trim() : '1.0.0';
  const builtAt = isNonEmptyString(obj.builtAt) ? obj.builtAt.trim() : '';
  const builtAtShort = isNonEmptyString(obj.builtAtShort) ? obj.builtAtShort.trim() : '—';

  const headerRaw = Array.isArray(obj.headerLines) ? obj.headerLines : [];
  const headerLines: [string, string] = [
    isNonEmptyString(headerRaw[0]) ? headerRaw[0].trim() : prefix.replace(/\.$/, ''),
    isNonEmptyString(headerRaw[1]) ? headerRaw[1].trim() : suffix,
  ];

  const bodyRaw = Array.isArray(obj.bodyLines) ? obj.bodyLines : [];
  const bodyLines: [string, string, string, string, string] = [
    isNonEmptyString(bodyRaw[0]) ? bodyRaw[0].trim() : `${variant === 'debug' ? '调' : '离'}·v${version}`,
    isNonEmptyString(bodyRaw[1])
      ? bodyRaw[1].trim()
      : variant === 'release'
        ? '离线JS·独立包'
        : 'Metro:8081',
    isNonEmptyString(bodyRaw[2]) ? bodyRaw[2].trim() : branchLabel,
    isNonEmptyString(bodyRaw[3]) ? bodyRaw[3].trim() : commitShort,
    isNonEmptyString(bodyRaw[4]) ? bodyRaw[4].trim() : builtAtShort,
  ];

  return {
    schemaVersion: 1,
    appName: isNonEmptyString(obj.appName) ? obj.appName.trim() : 'AndyPhoneTool',
    version,
    buildNumber: isNonEmptyString(obj.buildNumber) ? obj.buildNumber.trim() : null,
    bundleId,
    androidPackage,
    platform,
    variant,
    configuration,
    target,
    packageLabel: { prefix, suffix },
    branch,
    branchLabel,
    ahead: Math.max(0, Math.floor(asNumber(obj.ahead, 0))),
    behind: Math.max(0, Math.floor(asNumber(obj.behind, 0))),
    worktreeTag: isNonEmptyString(obj.worktreeTag) ? obj.worktreeTag.trim() : null,
    commit,
    commitShort,
    dirty,
    dirtyCount,
    metroEndpoint: isNonEmptyString(obj.metroEndpoint) ? obj.metroEndpoint.trim() : null,
    note: isNonEmptyString(obj.note) ? obj.note.trim() : null,
    builtAt,
    builtAtShort,
    headerLines,
    bodyLines,
    lines: [headerLines[0], headerLines[1], ...bodyLines],
    noteHighlighted: Boolean(obj.noteHighlighted) || isNonEmptyString(obj.note),
    ...(obj.primaryIconIsDebug === true ? { primaryIconIsDebug: true } : {}),
  };
}

/**
 * Parse build provenance preferring `EXPO_PUBLIC_APTOOL_BUILD_INFO` JSON env var,
 * falling back to `Constants.expoConfig.extra.buildProvenance`.
 */
export function parseBuildProvenance(
  rawExtra: unknown,
  rawEnvJson?: string | null,
): AppBuildProvenance | null {
  if (rawEnvJson && rawEnvJson.trim()) {
    try {
      const parsed = sanitizeCandidate(JSON.parse(rawEnvJson));
      if (parsed) return parsed;
    } catch {
      // ignore invalid JSON and fall back to extra
    }
  }
  return sanitizeCandidate(rawExtra);
}

/**
 * Compact home-screen badge label, e.g.:
 * `DEV · main@5b5c66a · 12/30 00:45` or `REL · main@5b5c66+2 · 12/30 00:45`.
 */
export function formatProvenanceHomeBadge(prov: AppBuildProvenance): string {
  const mode = prov.variant === 'release' ? 'REL' : 'DEV';
  const branch = prov.branch.length > 14 ? `${prov.branch.slice(0, 13)}…` : prov.branch;
  const sync =
    prov.ahead > 0 || prov.behind > 0
      ? ` ${prov.ahead > 0 ? `↑${prov.ahead}` : ''}${prov.behind > 0 ? `↓${prov.behind}` : ''}`
      : '';
  return `${mode} · ${branch}@${prov.commitShort}${sync} · ${prov.builtAtShort}`;
}

/**
 * Mask IPv4/IPv6 host inside a URL (such as `http://192.168.1.20:8081`).
 */
export function maskEndpointIp(
  endpoint: string | null | undefined,
  maskIp: (ip: string | null | undefined) => string,
): string {
  if (!endpoint) return '离线独立包（无 Metro 依赖）';
  const match = /^(https?:\/\/)(\[[^\]]+\]|[^:/]+)(:\d+)?(.*)$/.exec(endpoint.trim());
  if (!match) return maskIp(endpoint);
  const [, protocol, rawHost, port = '', rest = ''] = match;
  const unbracketed = rawHost!.startsWith('[') && rawHost!.endsWith(']')
    ? rawHost!.slice(1, -1)
    : rawHost!;
  const masked = maskIp(unbracketed);
  return `${protocol}${masked}${port}${rest}`;
}

export function formatProvenanceMarkdownSection(
  prov: AppBuildProvenance,
  maskSensitive: boolean,
  maskIp: (ip: string | null | undefined) => string,
): string[] {
  const metroText = prov.metroEndpoint
    ? maskSensitive
      ? maskEndpointIp(prov.metroEndpoint, maskIp)
      : prov.metroEndpoint
    : '离线独立包（无 Metro 依赖）';
  const syncText =
    prov.ahead === 0 && prov.behind === 0
      ? '与远端同步'
      : `领先 ↑${prov.ahead} / 落后 ↓${prov.behind}`;
  const dirtyText = prov.dirty ? `有未提交改动 (+${prov.dirtyCount})` : '干净工作区';

  return [
    `## 构建与包体溯源`,
    `- 构建类型：${prov.variant === 'release' ? 'Release（离线 JS Bundle）' : 'Debug（Metro 热更新）'} · ${prov.platform} (${prov.target})`,
    `- 应用标识：${prov.platform === 'ios' ? prov.bundleId : prov.androidPackage}`,
    `- 版本号：v${prov.version}${prov.buildNumber ? `#${prov.buildNumber}` : ''}`,
    `- Git 分支：${prov.branch}（${syncText}${prov.worktreeTag ? `，worktree ${prov.worktreeTag}` : ''}）`,
    `- Commit：${prov.commitShort}（${dirtyText}）`,
    `- Metro 端点：${metroText}`,
    `- 构建时间：${prov.builtAtShort}（${prov.builtAt || 'Asia/Shanghai'}）`,
    ...(prov.note ? [`- 自定义备注：${prov.note}`] : []),
    ``,
  ];
}
