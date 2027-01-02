#!/usr/bin/env node
/**
 * AndyPhoneTool 零依赖极速静态架构与隐私门禁（<300ms）：
 * 1. 巨石文件膨胀防线：全局新文件硬上限 1,500 行 + 已瘦身/存量超大文件单调向下棘轮上限；
 * 2. 存储键绕过 SSOT 防线：除 `src/constants/storageKeys.ts` 外禁止直传字面量或局部硬编码 `andy_*` / `andyphonetool[.:]*` 键名；
 * 3. 孤儿死代码与 `TS5097` 防线：从 `src/app/**` 出发做完整依赖图 BFS 可达性校验，并拦截 `@ts-ignore TS5097` 回潮；
 * 4. 静态隐私红线与 AI 规则 SSOT 防线：拦截真实 `/Users/<user>` 宿主路径、违禁敏感入库文件、密钥/TeamID，以及 `CLAUDE.md` / `.cursor/rules/*.mdc` 漂移。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const DEFAULT_ROOT = path.resolve(path.dirname(__filename), '..');

export const SOFT_WARN_LINES = 1200;
export const DEFAULT_HARD_MAX_LINES = 1500;

/**
 * 单调向下棘轮上限（只准随拆解下调或移除，严禁上调反弹）：
 * - 已瘦身核心模块锁死在重构后基线附近；
 * - 存量 >1,500 行遗留模块封顶，禁止继续膨胀。
 */
export const RATCHET_LINE_CEILINGS = Object.freeze({
  // 已完成瘦身的核心模块（严防回弹）
  'src/app/tools/storage-center.tsx': 1050,
  'src/app/tools/nas-download.tsx': 980,
  'src/app/tools/camera-flash.tsx': 980,
  'src/components/photo-cull/NasDuplicateCleanupModal.tsx': 960,
  'src/components/photo-cull/SwipeDeckCard.tsx': 1150,
  'src/app/tools/photo-cull.tsx': 13650,

  // 存量 >1,500 行遗留白名单（封顶棘轮，拆解后逐步下调直至移出）
  'src/components/photo-cull/CompareReviewStage.tsx': 2650,
  'src/components/photo-cull/DeckHudBlueprintPreview.tsx': 2020,
  'src/app/tools/device-info.tsx': 2020,
  'src/app/settings/cull.tsx': 1880,
  'src/components/photo-cull/DeckProgressGridModal.tsx': 1880,
  'src/lib/photo-cull/nasPhotosProvider.ts': 1870,
  'src/lib/storage/storagePolicy.ts': 1820,
  'src/components/handoff/DeviceHandoffModal.tsx': 1780,
  'src/lib/diagnostics/nasSyncProbeRunner.ts': 1720,
  'src/components/photo-cull/DeckDisplaySheet.tsx': 1660,
  'src/lib/photo-cull/nasCullSync.ts': 1640,
  'src/components/photo-cull/GlobalOneStarCenterModal.tsx': 1620,
  'src/components/photo-cull/DeckVideoPlayer.tsx': 1620,
  'src/components/photo-cull/CullAuditStageModal.tsx': 1560,
  'src/lib/synology/nasKeychain.ts': 1560,
});

const IGNORED_DIR_NAMES = new Set([
  'node_modules',
  'dist',
  'build',
  'web-build',
  'ios',
  'android',
  '.git',
  '.expo',
  '.aptool',
  '.kotlin',
  '.gradle',
  '.cxx',
  '.idea',
  '.claude',
  '.workbuddy',
  '.codebuddy',
]);

function isLocalIgnoredFilename(relPosixPath) {
  const base = path.posix.basename(relPosixPath).toLowerCase();
  if (base === '.env.local' || base === 'claude.local.md' || base === '.ds_store') return true;
  if (/^\.env\.[^/]+\.local$/i.test(base)) return true;
  if (base.endsWith('.local.md') || base.endsWith('.local.mdc')) return true;
  if (/\.(p12|p8|mobileprovision|jks|pem)$/i.test(base)) return true;
  if (relPosixPath === 'scripts/npm-binary-mirrors.env' || relPosixPath === 'expo-env.d.ts') {
    return true;
  }
  return false;
}

function isForbiddenTrackedFilename(relPosixPath) {
  const base = path.posix.basename(relPosixPath).toLowerCase();
  if (base === '.env.local' || base === 'claude.local.md') return true;
  if (/^\.env\.[^/]+\.local$/i.test(base)) return true;
  if (base.endsWith('.local.md') || base.endsWith('.local.mdc')) return true;
  if (/\.(p12|p8|mobileprovision|jks|pem)$/i.test(base)) return true;
  return false;
}

function toPosix(p) {
  return p.split(path.sep).join('/');
}

function walkFiles(rootDir, relDir, exts, out = []) {
  const absDir = path.join(rootDir, relDir);
  if (!fs.existsSync(absDir)) return out;
  for (const ent of fs.readdirSync(absDir, { withFileTypes: true })) {
    if (IGNORED_DIR_NAMES.has(ent.name)) continue;
    const childRel = relDir ? path.posix.join(toPosix(relDir), ent.name) : ent.name;
    if (ent.isDirectory()) {
      walkFiles(rootDir, childRel, exts, out);
    } else if (ent.isFile()) {
      if (isLocalIgnoredFilename(childRel)) continue;
      if (!exts || exts.some((ext) => ent.name.endsWith(ext))) {
        out.push(childRel);
      }
    }
  }
  return out;
}

function countLines(content) {
  if (content.length === 0) return 0;
  const parts = content.split(/\r?\n/);
  return content.endsWith('\n') ? parts.length - 1 : parts.length;
}

function buildDynamicPrivacyRules() {
  const usersPrefix = ['Users', 'home'].join('|');
  const genericHomeRegex = new RegExp(
    `(?<![A-Za-z0-9._-])\\/(?:${usersPrefix})\\/(?!(?:\\.\\.\\.|<[^>]+>|username|yourname|user|example|Photos|Drive)(?:\\/|$|\\b))[A-Za-z0-9][A-Za-z0-9._-]{1,}(?=\\/|$|\\b)`,
  );
  const devTeamKey = ['DEVELOPMENT', 'TEAM'].join('_');
  const devTeamRegex = new RegExp(
    `\\b${devTeamKey}\\s*[:=]\\s*(?:['"][A-Za-z0-9_-]{4,}['"]|[A-Z0-9]{10}\\b)`,
  );
  const privKeyPhrase = ['PRIVATE', 'KEY'].join(' ');
  const privKeyRegex = new RegExp(`BEGIN\\s+(?:[A-Z0-9]+\\s+)*${privKeyPhrase}`);
  const ghpPrefix = 'ghp' + '_';
  const ghpRegex = new RegExp(`\\b${ghpPrefix}[A-Za-z0-9_]{8,}`);
  const ghPatPrefix = 'github_pat' + '_';
  const ghPatRegex = new RegExp(`\\b${ghPatPrefix}[A-Za-z0-9_]{8,}`);

  return [
    {
      rule: 'host-user-path',
      regex: genericHomeRegex,
      message: '检测到真实宿主用户绝对路径（请改用 <repo> 或 /Users/<user> 占位符）',
    },
    {
      rule: 'apple-development-team',
      regex: devTeamRegex,
      message: `检测到硬编码 ${devTeamKey} 值`,
    },
    {
      rule: 'private-key',
      regex: privKeyRegex,
      message: `检测到 ${privKeyPhrase} 私钥头`,
    },
    {
      rule: 'github-classic-token',
      regex: ghpRegex,
      message: `检测到 ${ghpPrefix} 凭据`,
    },
    {
      rule: 'github-fine-grained-token',
      regex: ghPatRegex,
      message: `检测到 ${ghPatPrefix} 凭据`,
    },
  ];
}

function listGitTrackedOrStagedFiles(rootDir, stagedOnly) {
  try {
    const args = stagedOnly
      ? ['-C', rootDir, 'diff', '--cached', '--name-only', '--diff-filter=ACMR']
      : ['-C', rootDir, 'ls-files', '--cached'];
    const raw = execFileSync('git', args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return raw
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
  } catch {
    return null;
  }
}

export function runArchHealthCheck(options = {}) {
  const startMs = performance.now();
  const rootDir = path.resolve(options.rootDir ?? DEFAULT_ROOT);
  const stagedOnly = Boolean(options.stagedOnly);
  const ceilings = options.ratchetCeilings ?? RATCHET_LINE_CEILINGS;
  const hardMaxLines = options.defaultHardMaxLines ?? DEFAULT_HARD_MAX_LINES;
  const softWarnLines = options.softWarnLines ?? SOFT_WARN_LINES;

  const errors = [];
  const warnings = [];

  const fileCache = new Map();
  const readCached = (relPath) => {
    if (!fileCache.has(relPath)) {
      fileCache.set(relPath, fs.readFileSync(path.join(rootDir, relPath), 'utf8'));
    }
    return fileCache.get(relPath);
  };

  // ── 0. Git 已追踪/已暂存违禁文件名检查 ──
  const gitFiles = listGitTrackedOrStagedFiles(rootDir, stagedOnly);
  if (gitFiles) {
    for (const relPath of gitFiles) {
      if (isForbiddenTrackedFilename(relPath)) {
        errors.push({
          rule: 'forbidden-tracked-file',
          file: relPath,
          message: `严禁将本地敏感/私有规则文件纳入 Git 版本控制: ${relPath}`,
        });
      }
    }
  }

  const srcTsFiles = walkFiles(rootDir, 'src', ['.ts', '.tsx']);
  const moduleTsFiles = walkFiles(rootDir, 'modules', ['.ts', '.tsx']);
  const aptoolTsFiles = walkFiles(rootDir, 'packages/aptool/src', ['.ts']);
  const codeLineCheckFiles = [...srcTsFiles, ...moduleTsFiles, ...aptoolTsFiles];

  // ── 1. 巨石文件膨胀防线（全局硬上限 + 单调向下棘轮基线） ──
  for (const relPath of codeLineCheckFiles) {
    const lineCount = countLines(readCached(relPath));
    const ratchetCeiling = Object.prototype.hasOwnProperty.call(ceilings, relPath)
      ? ceilings[relPath]
      : undefined;
    const effectiveHardLimit = ratchetCeiling ?? hardMaxLines;

    if (lineCount > effectiveHardLimit) {
      errors.push({
        rule: ratchetCeiling !== undefined ? 'ratchet-ceiling-exceeded' : 'max-file-lines-exceeded',
        file: relPath,
        message:
          ratchetCeiling !== undefined
            ? `文件行数 (${lineCount}) 突破棘轮防反弹上限 (${ratchetCeiling})，请先拆分子模块/纯模型`
            : `文件行数 (${lineCount}) 超过全局单文件硬上限 (${hardMaxLines})，请拆分为高内聚子模块`,
      });
    } else if (ratchetCeiling === undefined && lineCount > softWarnLines) {
      warnings.push({
        rule: 'large-file-soft-warn',
        file: relPath,
        message: `文件达 ${lineCount} 行（软告警阈值 ${softWarnLines} 行），建议控制增量并适时拆分`,
      });
    }
  }

  // ── 2. 存储键 SSOT 防线 & TS5097 回潮防线 ──
  const directStorageCallRe =
    /\b(?:AsyncStorage|SecureStore)\.(?:getItem|setItem|removeItem|mergeItem|getItemAsync|setItemAsync|deleteItemAsync)\s*\(\s*['"`]/;
  const storageKeyLiteralRe =
    /['"`](?:andy_(?:tool|nas|sync|photo_cull|net_speed)_|andyphonetool[.:](?!\/\/))[A-Za-z0-9_.:-]+['"`]/;
  const ts5097Tag = 'TS' + '5097';
  const tsIgnore5097Re = new RegExp(`@ts-(?:ignore|expect-error)[^\\n]*${ts5097Tag}`);

  for (const relPath of srcTsFiles) {
    const content = readCached(relPath);
    const lines = content.split(/\r?\n/);
    const isStorageSsot = relPath === 'src/constants/storageKeys.ts';

    for (let idx = 0; idx < lines.length; idx += 1) {
      const line = lines[idx];
      const trimmed = line.trim();

      if (tsIgnore5097Re.test(line)) {
        errors.push({
          rule: 'ts5097-suppression-banned',
          file: relPath,
          line: idx + 1,
          message: `根 tsconfig 已开启 allowImportingTsExtensions，禁止残留 ${ts5097Tag} @ts-ignore`,
        });
      }

      if (isStorageSsot || trimmed.startsWith('//') || trimmed.startsWith('*')) {
        continue;
      }

      if (directStorageCallRe.test(line)) {
        errors.push({
          rule: 'storage-direct-literal',
          file: relPath,
          line: idx + 1,
          message:
            '禁止向 AsyncStorage / SecureStore 直接传字符串字面量，请统一在 src/constants/storageKeys.ts 登记并引用',
        });
      } else if (storageKeyLiteralRe.test(line)) {
        errors.push({
          rule: 'storage-key-bypass-ssot',
          file: relPath,
          line: idx + 1,
          message:
            '禁止在 src/constants/storageKeys.ts 之外硬编码持久化键名字面量，请引用 ASYNC_STORAGE_KEYS / KEYCHAIN_SLOT_KEYS',
        });
      }
    }
  }

  // ── 3. 从 src/app/** 出发的完整依赖图 BFS 可达性死代码检测 ──
  const appEntryFiles = srcTsFiles.filter((f) => f.startsWith('src/app/'));
  if (appEntryFiles.length > 0) {
    const baseToFiles = new Map();
    for (const relPath of srcTsFiles) {
      const base = relPath.replace(/(?:\.(?:web|ios|android|native))?\.tsx?$/, '');
      if (!baseToFiles.has(base)) baseToFiles.set(base, []);
      baseToFiles.get(base).push(relPath);
    }

    const importFromRe = /\b(?:from|import)\s+['"]([^'"]+)['"]/g;
    const dynImportRe = /\b(?:import|require)\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
    const adjacency = new Map();

    for (const relPath of srcTsFiles) {
      const content = readCached(relPath);
      const neighbors = [];
      for (const re of [importFromRe, dynImportRe]) {
        re.lastIndex = 0;
        let match;
        while ((match = re.exec(content)) !== null) {
          const spec = match[1];
          let resolved = null;
          if (spec.startsWith('@/')) {
            resolved = path.posix.normalize(`src/${spec.slice(2)}`);
          } else if (spec.startsWith('.')) {
            resolved = path.posix.normalize(`${path.posix.dirname(relPath)}/${spec}`);
          }
          if (!resolved) continue;
          const stripped = resolved.replace(
            /(?:\.(?:web|ios|android|native))?\.(?:tsx?|mts|js|jsx)$/,
            '',
          );
          for (const candidate of [stripped, `${stripped}/index`]) {
            const matched = baseToFiles.get(candidate);
            if (matched) neighbors.push(...matched);
          }
        }
      }
      adjacency.set(relPath, neighbors);
    }

    const visited = new Set(appEntryFiles);
    const queue = [...appEntryFiles];
    while (queue.length > 0) {
      const current = queue.shift();
      for (const next of adjacency.get(current) ?? []) {
        if (!visited.has(next)) {
          visited.add(next);
          queue.push(next);
        }
      }
    }

    for (const relPath of srcTsFiles) {
      if (relPath.startsWith('src/components/') && !visited.has(relPath)) {
        errors.push({
          rule: 'orphan-component',
          file: relPath,
          message: '检测到从 src/app/** 不可达的孤儿组件/死文件，请完成接线或及时清理',
        });
      }
    }
  }

  // ── 4. 全仓受管文件静态隐私扫描 + AI 规则单一事实源校验 ──
  const privacyRules = buildDynamicPrivacyRules();
  const extraScanTargets = [
    ...walkFiles(rootDir, 'tests', ['.mts', '.ts']),
    ...walkFiles(rootDir, 'plugins', ['.js', '.cjs', '.json']),
    ...walkFiles(rootDir, 'scripts', ['.mjs', '.js', '.sh']),
    ...walkFiles(rootDir, 'docs', ['.md']),
    ...walkFiles(rootDir, '.cursor/rules', ['.mdc']),
    ...['AGENTS.md', 'CLAUDE.md', 'README.md', 'app.json', 'package.json', 'tsconfig.json', 'tsconfig.test.json'].filter(
      (f) => fs.existsSync(path.join(rootDir, f)),
    ),
  ];

  const allPrivacyTargets = Array.from(new Set([...codeLineCheckFiles, ...extraScanTargets]));
  for (const relPath of allPrivacyTargets) {
    const content = readCached(relPath);
    const lines = content.split(/\r?\n/);
    for (let idx = 0; idx < lines.length; idx += 1) {
      const line = lines[idx];
      for (const pRule of privacyRules) {
        if (pRule.regex.test(line)) {
          errors.push({
            rule: pRule.rule,
            file: relPath,
            line: idx + 1,
            message: pRule.message,
          });
        }
      }
    }
  }

  // AI 规则单一事实源防漂移：CLAUDE.md 与 .cursor/rules/*.mdc 只能作为指向 AGENTS.md 的薄指针
  const claudeMdPath = path.join(rootDir, 'CLAUDE.md');
  if (fs.existsSync(claudeMdPath)) {
    const claudeContent = readCached('CLAUDE.md');
    if (!claudeContent.includes('AGENTS.md') || countLines(claudeContent) > 10) {
      errors.push({
        rule: 'ai-rules-ssot-drift',
        file: 'CLAUDE.md',
        message: 'CLAUDE.md 必须保持为引用 @AGENTS.md 的薄指针（<= 10 行），禁止维护独立规则副本',
      });
    }
  }

  const cursorRules = walkFiles(rootDir, '.cursor/rules', ['.mdc']);
  for (const ruleRel of cursorRules) {
    const content = readCached(ruleRel);
    const linesCount = countLines(content);
    if (!content.includes('AGENTS.md') || linesCount > 35) {
      errors.push({
        rule: 'ai-rules-ssot-drift',
        file: ruleRel,
        message: `${ruleRel} 必须指向 AGENTS.md 唯一事实源且保持 <= 35 行薄指针（当前 ${linesCount} 行）`,
      });
    }
  }

  const durationMs = Number((performance.now() - startMs).toFixed(1));
  return {
    ok: errors.length === 0,
    durationMs,
    filesScanned: allPrivacyTargets.length,
    errors,
    warnings,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const stagedOnly = process.argv.includes('--staged');
  const quietWarnings = process.argv.includes('--quiet-warnings');
  const result = runArchHealthCheck({ stagedOnly });

  if (!quietWarnings && result.warnings.length > 0) {
    for (const w of result.warnings) {
      console.warn(`[arch:warn] ${w.file}${w.line ? `:${w.line}` : ''} (${w.rule}) ${w.message}`);
    }
  }

  if (!result.ok) {
    console.error(
      `\n[arch:fail] 架构与隐私门禁检出 ${result.errors.length} 项违规（耗时 ${result.durationMs}ms）：`,
    );
    for (const err of result.errors) {
      console.error(`  ✖ ${err.file}${err.line ? `:${err.line}` : ''} [${err.rule}] ${err.message}`);
    }
    process.exit(1);
  }

  console.log(
    `[arch:ok] 架构与隐私健康检查通过（${result.filesScanned} 个文件，${result.durationMs}ms）`,
  );
}
