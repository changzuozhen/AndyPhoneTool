/**
 * Expo Config Plugin：
 * 从 `.aptool/build-provenance.json` 读取当前构建溯源快照（若不存在则只读采集轻量 Git 信息），
 * 并写入 `config.extra.buildProvenance`，避免 xcodebuild 清洗进程环境变量后丢失构建信息。
 */
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

function readGit(root, args) {
  try {
    return execFileSync('git', ['-C', root, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null;
  }
}

function formatShanghaiNow() {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const parts = Object.fromEntries(
    formatter.formatToParts(new Date()).map((p) => [p.type, p.value]),
  );
  const year = parts.year || '1970';
  const month = parts.month || '01';
  const day = parts.day || '01';
  const hour = parts.hour || '00';
  const minute = parts.minute || '00';
  const second = parts.second || '00';
  return {
    iso: `${year}-${month}-${day}T${hour}:${minute}:${second}+08:00`,
    short: `${month}/${day} ${hour}:${minute}`,
  };
}

function buildFallbackProvenance(root, config) {
  const commit = readGit(root, ['rev-parse', 'HEAD']);
  if (!commit) return null;
  const rawBranch = readGit(root, ['rev-parse', '--abbrev-ref', 'HEAD']) || 'detached';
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
      behind = Number.parseInt(parts[0], 10) || 0;
      ahead = Number.parseInt(parts[1], 10) || 0;
    }
  }

  const time = formatShanghaiNow();
  const appName = config.name || 'AndyPhoneTool';
  const version = config.version || '1.0.0';
  const bundleId =
    (process.env.EXPO_IOS_BUNDLE_IDENTIFIER || '').trim() ||
    config.ios?.bundleIdentifier ||
    'com.changzuozhen.AndyPhoneTool';
  const androidPackage =
    config.android?.package || 'com.changzuozhen.AndyPhoneTool';
  const commitShort =
    dirtyCount > 0
      ? `${commit.slice(0, 6)}+${Math.min(dirtyCount, 99)}`
      : commit.slice(0, 7);
  const segments = bundleId.split('.');
  const headerLine1 = segments.slice(0, 2).join('.');
  const headerLine2 = segments.slice(2).join('.') || appName;
  const syncParts = [];
  if (ahead > 0) syncParts.push(`↑${Math.min(ahead, 99)}`);
  if (behind > 0) syncParts.push(`↓${Math.min(behind, 99)}`);
  const branchLabel = `${branch.replace(/^(feat|feature|fix|bugfix|chore|local|test|refactor|perf)\//, '')}${
    syncParts.length ? ` ${syncParts.join('')}` : ''
  }`;
  const bodyLines = [
    `调·预览·v${version}`,
    'Metro:8081',
    branchLabel,
    commitShort,
    time.short,
  ];

  return {
    schemaVersion: 1,
    appName,
    version,
    buildNumber: null,
    bundleId,
    androidPackage,
    platform: 'ios',
    variant: 'debug',
    configuration: 'D',
    target: 'preview',
    packageLabel: {
      prefix: `${headerLine1}.`,
      suffix: headerLine2,
    },
    branch,
    branchLabel,
    ahead,
    behind,
    worktreeTag: null,
    commit,
    commitShort,
    dirty: dirtyCount > 0,
    dirtyCount,
    metroEndpoint: null,
    note: null,
    builtAt: time.iso,
    builtAtShort: time.short,
    headerLines: [headerLine1, headerLine2],
    bodyLines,
    lines: [headerLine1, headerLine2, ...bodyLines],
    noteHighlighted: false,
  };
}

module.exports = function withBuildProvenance(config) {
  const projectRoot = (config._internal && config._internal.projectRoot) || process.cwd();
  const provPath = path.join(projectRoot, '.aptool', 'build-provenance.json');
  let provenance = null;

  if (fs.existsSync(provPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(provPath, 'utf8'));
      if (parsed && typeof parsed === 'object' && parsed.commit && parsed.branch) {
        provenance = parsed;
      }
    } catch {
      provenance = null;
    }
  }

  if (!provenance) {
    provenance = buildFallbackProvenance(projectRoot, config);
  }

  if (provenance) {
    // Strip null values because Expo's public config serializer converts null to {}.
    const compact = Object.fromEntries(
      Object.entries(provenance).filter(([, value]) => value !== null && value !== undefined),
    );
    config.extra = {
      ...(config.extra || {}),
      buildProvenance: compact,
    };
  }

  return config;
};
