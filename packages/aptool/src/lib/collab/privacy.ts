import { execFileSync } from 'node:child_process';
import { userInfo } from 'node:os';
import { basename } from 'node:path';

import { hasGitRef, tryRunGit } from './paths.js';

export type PrivacyViolation = {
  rule: string;
  file: string;
  line?: number;
  detail: string;
};

export type PrivacyScanResult = {
  ok: boolean;
  baseRef: string;
  filesChecked: string[];
  violations: PrivacyViolation[];
};

const FORBIDDEN_BASENAMES = new Set(['.env.local', 'claude.local.md']);

function isForbiddenFilename(relPath: string): boolean {
  const base = basename(relPath).toLowerCase();
  if (FORBIDDEN_BASENAMES.has(base)) return true;
  if (/^\.env\.[^/]+\.local$/i.test(base)) return true;
  if (base.endsWith('.local.md') || base.endsWith('.local.mdc')) return true;
  if (/\.(p12|p8|mobileprovision|jks|pem)$/i.test(base)) return true;
  return false;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

type ContentRule = {
  rule: string;
  regex: RegExp;
  describe: () => string;
};

function buildContentRules(): ContentRule[] {
  const rules: ContentRule[] = [];
  const username = userInfo().username?.trim();
  if (username) {
    const userRegex = new RegExp(`(?:\\/Users\\/|\\/home\\/)${escapeRegExp(username)}(?=\\/|$|\\b)`);
    rules.push({
      rule: 'local-home-path',
      regex: userRegex,
      describe: () => `检测到本机用户绝对路径 (${username})`,
    });
  }

  // Generic host user directory guard (allows placeholders like /Users/... or /Users/<user> and relative paths like src/features/home/index.ts)
  const usersPrefix = ['Users', 'home'].join('|');
  const genericHomeRegex = new RegExp(
    `(?<![A-Za-z0-9._-])\\/(?:${usersPrefix})\\/(?!(?:\\.\\.\\.|<[^>]+>|username|yourname|user|example|Photos|Drive)(?:\\/|$|\\b))[A-Za-z0-9][A-Za-z0-9._-]{1,}(?=\\/|$|\\b)`,
  );
  rules.push({
    rule: 'generic-home-path',
    regex: genericHomeRegex,
    describe: () => '检测到疑似真实宿主用户目录绝对路径（请改用 <repo> 或 /Users/<user> 占位符）',
  });

  // Construct rule tokens dynamically so this scanner source does not self-trigger
  const devTeamKey = ['DEVELOPMENT', 'TEAM'].join('_');
  const devTeamRegex = new RegExp(`\\b${devTeamKey}\\s*[:=]\\s*['"]?[A-Za-z0-9_-]{2,}`);
  rules.push({
    rule: 'apple-development-team',
    regex: devTeamRegex,
    describe: () => `检测到 ${devTeamKey} 配置值`,
  });

  const privKeyPhrase = ['PRIVATE', 'KEY'].join(' ');
  const privKeyRegex = new RegExp(`BEGIN\\s+(?:[A-Z0-9]+\\s+)*${privKeyPhrase}`);
  rules.push({
    rule: 'private-key',
    regex: privKeyRegex,
    describe: () => `检测到 ${privKeyPhrase} 私钥块`,
  });

  const ghpPrefix = 'ghp' + '_';
  const ghpRegex = new RegExp(`\\b${ghpPrefix}[A-Za-z0-9_]{6,}`);
  rules.push({
    rule: 'github-classic-token',
    regex: ghpRegex,
    describe: () => `检测到 ${ghpPrefix} Token`,
  });

  const ghPatPrefix = 'github_pat' + '_';
  const ghPatRegex = new RegExp(`\\b${ghPatPrefix}[A-Za-z0-9_]{6,}`);
  rules.push({
    rule: 'github-fine-grained-token',
    regex: ghPatRegex,
    describe: () => `检测到 ${ghPatPrefix} Token`,
  });

  const sidKey = '_' + 'sid';
  const sidRegex = new RegExp(`\\b${sidKey}\\s*[:=]\\s*['"]?(?!\\[REDACTED\\]|<redacted>)[A-Za-z0-9._-]{3,}`);
  rules.push({
    rule: 'nas-session-sid',
    regex: sidRegex,
    describe: () => `检测到 ${sidKey} 会话凭据值`,
  });

  return rules;
}

function resolveDiffBase(slotPath: string, baseRef: string): string {
  const effectiveRef = hasGitRef(slotPath, baseRef)
    ? baseRef
    : baseRef !== 'main' && hasGitRef(slotPath, 'main')
      ? 'main'
      : 'HEAD';

  if (!hasGitRef(slotPath, 'HEAD')) {
    return effectiveRef;
  }
  return tryRunGit(slotPath, ['merge-base', 'HEAD', effectiveRef])?.trim() ?? effectiveRef;
}

export function scanDiffForPrivacyViolations(
  slotPath: string,
  baseRef = 'origin/main',
): PrivacyScanResult {
  const diffBase = resolveDiffBase(slotPath, baseRef);
  const violations: PrivacyViolation[] = [];
  const filesChecked = new Set<string>();

  const nameStatus = execFileSync(
    'git',
    ['-C', slotPath, 'diff', '--name-status', diffBase, 'HEAD'],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  );

  for (const line of nameStatus.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split('\t');
    const status = parts[0] ?? '';
    const relPath = parts[parts.length - 1] ?? '';
    if (!relPath || status.startsWith('D')) continue;
    filesChecked.add(relPath);
    if (isForbiddenFilename(relPath)) {
      violations.push({
        rule: 'forbidden-filename',
        file: relPath,
        detail: `禁止提交敏感文件: ${relPath}`,
      });
    }
  }

  // Also flag untracked forbidden files if working tree is scanned pre-commit
  const untracked = tryRunGit(slotPath, ['ls-files', '--others', '--exclude-standard']) ?? '';
  for (const line of untracked.split(/\r?\n/)) {
    const relPath = line.trim();
    if (!relPath) continue;
    filesChecked.add(relPath);
    if (isForbiddenFilename(relPath)) {
      violations.push({
        rule: 'forbidden-filename',
        file: relPath,
        detail: `禁止提交敏感文件: ${relPath}`,
      });
    }
  }

  const contentRules = buildContentRules();
  const unifiedDiff = execFileSync(
    'git',
    ['-C', slotPath, 'diff', '-U0', diffBase, 'HEAD'],
    { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] },
  );

  let currentFile = '';
  let currentNewLine = 0;

  for (const line of unifiedDiff.split(/\r?\n/)) {
    if (line.startsWith('+++ ')) {
      const target = line.slice(4).trim();
      currentFile = target === '/dev/null' ? '' : target.replace(/^b\//, '');
      if (currentFile) filesChecked.add(currentFile);
      continue;
    }
    if (line.startsWith('@@ ')) {
      const match = line.match(/\+(\d+)(?:,\d+)?/);
      currentNewLine = match ? Number(match[1]) : 1;
      continue;
    }
    if (!line.startsWith('+') || line.startsWith('+++')) continue;
    if (!currentFile) continue;

    const addedText = line.slice(1);
    for (const rule of contentRules) {
      if (rule.regex.test(addedText)) {
        violations.push({
          rule: rule.rule,
          file: currentFile,
          line: currentNewLine,
          detail: rule.describe(),
        });
      }
    }
    currentNewLine += 1;
  }

  return {
    ok: violations.length === 0,
    baseRef,
    filesChecked: Array.from(filesChecked).sort((a, b) => a.localeCompare(b)),
    violations,
  };
}
