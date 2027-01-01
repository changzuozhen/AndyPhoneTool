import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

import {
  type DebugIconMetadata,
  type DebugIconPlatform,
  sha256Hex,
} from './metadata.js';
import {
  type RenderOutputKind,
  type RenderOutputSpec,
  renderDebugIcons,
} from './renderer.js';

const ANDROID_DENSITIES: ReadonlyArray<{ name: string; factor: number }> = [
  { name: 'mdpi', factor: 1 },
  { name: 'hdpi', factor: 1.5 },
  { name: 'xhdpi', factor: 2 },
  { name: 'xxhdpi', factor: 3 },
  { name: 'xxxhdpi', factor: 4 },
];

const GENERATED_ADAPTIVE_XML =
  '<?xml version="1.0" encoding="utf-8"?>\n' +
  '<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">\n' +
  '    <background android:drawable="@mipmap/aptool_debug_background"/>\n' +
  '    <foreground android:drawable="@mipmap/aptool_debug_foreground"/>\n' +
  '    <monochrome android:drawable="@mipmap/aptool_debug_monochrome"/>\n' +
  '</adaptive-icon>\n';

export type DebugIconTargetMode = 'auto' | 'alternate-debug' | 'primary';

export type PlanEntry = {
  /** Repo-relative POSIX path under ios/ or android/ */
  path: string;
  before: string | null;
  size?: number;
  kind?: RenderOutputKind;
  text?: string;
  delete?: boolean;
};

export type IconPlan = {
  schemaVersion: 1;
  repo: string;
  platform: DebugIconPlatform;
  targetMode?: 'alternate-debug' | 'primary';
  metadata: DebugIconMetadata;
  entries: PlanEntry[];
  planHash: string;
};

type JournalEntry = PlanEntry & {
  backup: string;
  rendered: string;
  after: string | null;
};

export type IconJournal = {
  schemaVersion: 1;
  repo: string;
  platform: DebugIconPlatform;
  session: string;
  appliedAt: string;
  metadata: DebugIconMetadata;
  entries: JournalEntry[];
  createdDirs: string[];
};

export type IconJournalStatus = {
  session: string;
  platform: DebugIconPlatform;
  appliedAt: string;
  variant: string;
  commitShort: string;
  branchLabel: string;
  entryCount: number;
  path: string;
};

export function journalRootDir(root: string): string {
  return join(root, '.aptool', 'icon-journal');
}

export function provenanceFilePath(root: string): string {
  return join(root, '.aptool', 'build-provenance.json');
}

export function writeBuildProvenanceFile(
  root: string,
  metadata: DebugIconMetadata,
): string {
  const filePath = provenanceFilePath(root);
  mkdirSync(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp`;
  writeFileSync(tmpPath, `${JSON.stringify(metadata, null, 2)}\n`, 'utf8');
  renameSync(tmpPath, filePath);
  return filePath;
}

function toPosixRelative(root: string, targetPath: string): string {
  return relative(root, targetPath).split(sep).join('/');
}

function digestFileOrNull(filePath: string): string | null {
  if (!existsSync(filePath)) return null;
  return sha256Hex(readFileSync(filePath));
}

function isGitIgnored(root: string, relPosix: string): boolean {
  const res = spawnSync('git', ['-C', root, 'check-ignore', '-q', '--', relPosix], {
    stdio: 'ignore',
  });
  return res.status === 0;
}

function isGitTracked(root: string, relPosix: string): boolean {
  try {
    const out = execFileSync('git', ['-C', root, 'ls-files', '--', relPosix], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return out.length > 0;
  } catch {
    return false;
  }
}

/**
 * Validate that a target file is strictly inside gitignored `ios/` or `android/`
 * with no traversal or symlink escapes.
 */
export function assertSafeNativeTarget(root: string, relPosix: string): string {
  const normalizedRoot = realpathSync(root);
  if (
    isAbsolute(relPosix) ||
    relPosix.includes('\\') ||
    relPosix.split('/').includes('..') ||
    (!relPosix.startsWith('ios/') && !relPosix.startsWith('android/'))
  ) {
    throw new Error(`UNSAFE_TARGET: ${relPosix}`);
  }

  const absPath = resolve(normalizedRoot, relPosix);
  if (!absPath.startsWith(normalizedRoot + sep)) {
    throw new Error(`ESCAPED_TARGET: ${relPosix}`);
  }

  // Check every existing segment inside root for symlinks
  let cursor = absPath;
  while (cursor !== normalizedRoot && cursor.startsWith(normalizedRoot + sep)) {
    if (existsSync(cursor)) {
      const lst = lstatSync(cursor);
      if (lst.isSymbolicLink()) {
        throw new Error(`SYMLINK_TARGET: ${relPosix}`);
      }
    }
    const parent = dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }

  if (existsSync(absPath) && !statSync(absPath).isFile()) {
    throw new Error(`NOT_REGULAR_FILE: ${relPosix}`);
  }

  if (!isGitIgnored(normalizedRoot, relPosix) || isGitTracked(normalizedRoot, relPosix)) {
    throw new Error(`TRACKED_OR_UNIGNORED: ${relPosix}`);
  }

  return absPath;
}

function addPlanEntry(
  root: string,
  entries: Map<string, PlanEntry>,
  absPath: string,
  spec: Omit<PlanEntry, 'path' | 'before'>,
): void {
  const relPosix = toPosixRelative(root, absPath);
  const safeAbs = assertSafeNativeTarget(root, relPosix);
  const entry: PlanEntry = {
    path: relPosix,
    before: digestFileOrNull(safeAbs),
    ...spec,
  };
  const existing = entries.get(relPosix);
  if (existing && JSON.stringify(existing) !== JSON.stringify(entry)) {
    throw new Error(`CONFLICTING_TARGET: ${relPosix}`);
  }
  entries.set(relPosix, entry);
}

function extractIconRefsFromManifest(xml: string): string[] {
  const refs = new Set<string>();
  const re = /android:(?:icon|roundIcon)\s*=\s*"([^"]+)"/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(xml)) !== null) {
    refs.add(match[1]!);
  }
  return [...refs].sort();
}

function collectAndroidPlanEntries(root: string, entries: Map<string, PlanEntry>): void {
  const srcRoot = join(root, 'android', 'app', 'src');
  const mainManifestPath = join(srcRoot, 'main', 'AndroidManifest.xml');
  if (!existsSync(mainManifestPath)) {
    throw new Error('MISSING_ANDROID_MANIFEST: android/app/src/main/AndroidManifest.xml');
  }

  const mainManifest = readFileSync(mainManifestPath, 'utf8');
  const refs = extractIconRefsFromManifest(mainManifest);
  if (refs.length === 0) {
    throw new Error('MISSING_LAUNCHER_ICON: no android:icon / android:roundIcon found');
  }

  // Ensure no other source set overrides launcher icon attributes
  for (const dirEntry of readdirSync(srcRoot, { withFileTypes: true })) {
    if (!dirEntry.isDirectory() || dirEntry.name === 'main') continue;
    const otherManifest = join(srcRoot, dirEntry.name, 'AndroidManifest.xml');
    if (!existsSync(otherManifest)) continue;
    const otherRefs = extractIconRefsFromManifest(readFileSync(otherManifest, 'utf8'));
    if (otherRefs.length > 0) {
      throw new Error(`SOURCE_SET_ICON_OVERRIDE: ${toPosixRelative(root, otherManifest)}`);
    }
  }

  const resDir = join(srcRoot, 'main', 'res');
  if (!existsSync(resDir)) {
    throw new Error('MISSING_ANDROID_RES: android/app/src/main/res');
  }

  let hasAdaptive = false;

  for (const ref of refs) {
    if (!/^@(mipmap|drawable)\/[a-z0-9_]+$/.test(ref)) {
      throw new Error(`UNSUPPORTED_ICON_REFERENCE: ${ref}`);
    }
    const [kind, stem] = ref.slice(1).split('/') as [string, string];
    const matches: string[] = [];

    for (const dirEntry of readdirSync(resDir, { withFileTypes: true })) {
      if (!dirEntry.isDirectory()) continue;
      if (dirEntry.name !== kind && !dirEntry.name.startsWith(`${kind}-`)) continue;
      const bucketDir = join(resDir, dirEntry.name);
      for (const fileEntry of readdirSync(bucketDir, { withFileTypes: true })) {
        if (!fileEntry.isFile()) continue;
        const dotIdx = fileEntry.name.lastIndexOf('.');
        if (dotIdx === -1) continue;
        if (fileEntry.name.slice(0, dotIdx) === stem) {
          matches.push(join(bucketDir, fileEntry.name));
        }
      }
    }

    if (matches.length === 0) {
      throw new Error(`MISSING_ICON_RESOURCE: ${ref}`);
    }

    for (const matchPath of matches.sort()) {
      const bucketName = dirname(matchPath).split(sep).pop() ?? '';
      if (matchPath.endsWith('.xml')) {
        const xmlText = readFileSync(matchPath, 'utf8');
        if (!xmlText.includes('<adaptive-icon')) {
          throw new Error(`UNSUPPORTED_ICON_XML: ${toPosixRelative(root, matchPath)}`);
        }
        hasAdaptive = true;
        addPlanEntry(root, entries, matchPath, { text: GENERATED_ADAPTIVE_XML });
      } else if (matchPath.endsWith('.png') || matchPath.endsWith('.webp')) {
        const densityName = bucketName.startsWith(`${kind}-`)
          ? bucketName.slice(kind.length + 1)
          : '';
        const density = ANDROID_DENSITIES.find((d) => d.name === densityName);
        if (!density) {
          throw new Error(`UNSUPPORTED_ICON_DENSITY: ${toPosixRelative(root, matchPath)}`);
        }
        const targetPng = matchPath.endsWith('.webp')
          ? matchPath.replace(/\.webp$/, '.png')
          : matchPath;
        if (matchPath.endsWith('.webp')) {
          if (existsSync(targetPng)) {
            throw new Error(`DUPLICATE_ANDROID_RESOURCE: ${toPosixRelative(root, targetPng)}`);
          }
          addPlanEntry(root, entries, matchPath, { delete: true });
        }
        addPlanEntry(root, entries, targetPng, {
          size: Math.round(48 * density.factor),
          kind: 'legacy',
        });
      } else {
        throw new Error(`UNSUPPORTED_ICON_FORMAT: ${toPosixRelative(root, matchPath)}`);
      }
    }
  }

  if (hasAdaptive) {
    const layers: Array<{ file: string; kind: RenderOutputKind }> = [
      { file: 'aptool_debug_background.png', kind: 'adaptive-background' },
      { file: 'aptool_debug_foreground.png', kind: 'adaptive-foreground' },
      { file: 'aptool_debug_monochrome.png', kind: 'adaptive-monochrome' },
    ];
    for (const density of ANDROID_DENSITIES) {
      const targetDir = join(resDir, `mipmap-${density.name}`);
      for (const layer of layers) {
        const targetPath = join(targetDir, layer.file);
        if (existsSync(targetPath)) {
          throw new Error(`UNKNOWN_OVERLAY: ${toPosixRelative(root, targetPath)}`);
        }
        addPlanEntry(root, entries, targetPath, {
          size: Math.round(108 * density.factor),
          kind: layer.kind,
        });
      }
    }
  }
}

function parseIosAppIconNames(pbxprojText: string): string[] {
  const names = new Set<string>();
  const re = /ASSETCATALOG_COMPILER_APPICON_NAME\s*=\s*"?([^";\s]+)"?\s*;/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(pbxprojText)) !== null) {
    names.add(match[1]!);
  }
  return [...names].sort();
}

function findSingleIosProject(root: string): {
  iosDir: string;
  projectName: string;
  pbxPath: string;
  pbxText: string;
} {
  const iosDir = join(root, 'ios');
  if (!existsSync(iosDir)) {
    throw new Error('MISSING_IOS_DIR: ios/');
  }
  const xcodeProjs = readdirSync(iosDir)
    .filter((name) => name.endsWith('.xcodeproj') && name !== 'Pods.xcodeproj')
    .sort();
  if (xcodeProjs.length !== 1) {
    throw new Error(`AMBIGUOUS_IOS_PROJECT: found ${xcodeProjs.length} .xcodeproj directories`);
  }
  const projectName = xcodeProjs[0]!.replace(/\.xcodeproj$/, '');
  const pbxPath = join(iosDir, xcodeProjs[0]!, 'project.pbxproj');
  if (!existsSync(pbxPath)) {
    throw new Error(`MISSING_IOS_PBXPROJ: ${toPosixRelative(root, pbxPath)}`);
  }
  return { iosDir, projectName, pbxPath, pbxText: readFileSync(pbxPath, 'utf8') };
}

function parseIosAlternateAppIconNames(pbxprojText: string): string[] {
  const names = new Set<string>();
  const re = /ASSETCATALOG_COMPILER_ALTERNATE_APPICON_NAMES\s*=\s*(?:"([^"]*)"|([^;\n]+))\s*;/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(pbxprojText)) !== null) {
    const raw = (match[1] ?? match[2] ?? '').trim();
    for (const token of raw.split(/\s+/)) {
      if (token) names.add(token);
    }
  }
  return [...names].sort();
}

export function hasMultiThemeAlternateDebugSlot(
  root: string,
  platform: DebugIconPlatform,
): boolean {
  const realRoot = realpathSync(root);
  if (platform === 'android') {
    return existsSync(
      join(realRoot, 'android', 'app', 'src', 'main', 'res', 'mipmap-anydpi-v26', 'ic_launcher_debug.xml'),
    );
  }
  try {
    const { iosDir, projectName, pbxText } = findSingleIosProject(realRoot);
    const alternateNames = parseIosAlternateAppIconNames(pbxText);
    if (!alternateNames.includes('AppIconDebug')) {
      return false;
    }
    return existsSync(
      join(iosDir, projectName, 'Images.xcassets', 'AppIconDebug.appiconset', 'Contents.json'),
    );
  } catch {
    return false;
  }
}

function collectAndroidAlternateDebugEntries(root: string, entries: Map<string, PlanEntry>): void {
  const resDir = join(root, 'android', 'app', 'src', 'main', 'res');
  if (!existsSync(resDir)) {
    throw new Error('MISSING_ANDROID_RES: android/app/src/main/res');
  }
  const layers: Array<{ file: string; kind: RenderOutputKind; baseSize: number }> = [
    { file: 'ic_launcher_debug.png', kind: 'legacy', baseSize: 48 },
    { file: 'ic_launcher_debug_background.png', kind: 'adaptive-background', baseSize: 108 },
    { file: 'ic_launcher_debug_foreground.png', kind: 'adaptive-foreground', baseSize: 108 },
    { file: 'ic_launcher_debug_monochrome.png', kind: 'adaptive-monochrome', baseSize: 108 },
  ];
  for (const density of ANDROID_DENSITIES) {
    const targetDir = join(resDir, `mipmap-${density.name}`);
    for (const layer of layers) {
      addPlanEntry(root, entries, join(targetDir, layer.file), {
        size: Math.round(layer.baseSize * density.factor),
        kind: layer.kind,
      });
    }
  }
}

function collectIosAppIconSetEntries(
  root: string,
  iosDir: string,
  projectName: string,
  iconName: string,
  entries: Map<string, PlanEntry>,
): void {
  const contentsPath = join(
    iosDir,
    projectName,
    'Images.xcassets',
    `${iconName}.appiconset`,
    'Contents.json',
  );
  if (!existsSync(contentsPath)) {
    throw new Error(`MISSING_IOS_APPICON_CATALOG: ${toPosixRelative(root, contentsPath)}`);
  }

  const catalog = JSON.parse(readFileSync(contentsPath, 'utf8')) as {
    images?: Array<{
      filename?: string;
      size?: string;
      scale?: string;
      appearances?: Array<{ value?: string }>;
    }>;
  };
  const images = catalog.images ?? [];
  const iconSetDir = dirname(contentsPath);

  for (const row of images) {
    if (!row.filename) continue;
    if (row.filename.includes('/') || !row.filename.endsWith('.png')) {
      throw new Error(`UNSUPPORTED_IOS_ICON_FILENAME: ${row.filename}`);
    }
    const dimParts = (row.size ?? '').split('x');
    if (dimParts.length !== 2 || dimParts[0] !== dimParts[1]) {
      throw new Error(`UNSUPPORTED_IOS_ICON_SIZE: ${row.size}`);
    }
    const baseSize = Number.parseFloat(dimParts[0]!);
    const scaleFactor = Number.parseFloat((row.scale ?? '1x').replace(/x$/, ''));
    const pixelSize = baseSize * scaleFactor;
    if (!Number.isInteger(pixelSize) || pixelSize < 16 || pixelSize > 2048) {
      throw new Error(`UNSUPPORTED_IOS_ICON_SIZE: ${row.size}@${row.scale ?? '1x'}`);
    }
    const isTinted = (row.appearances ?? []).some((a) => a.value === 'tinted');
    addPlanEntry(root, entries, join(iconSetDir, row.filename), {
      size: pixelSize,
      kind: isTinted ? 'adaptive-monochrome' : 'legacy',
    });
  }
}

function collectIosPlanEntries(
  root: string,
  entries: Map<string, PlanEntry>,
  targetMode: 'alternate-debug' | 'primary',
): void {
  const { iosDir, projectName, pbxText } = findSingleIosProject(root);

  if (targetMode === 'alternate-debug') {
    collectIosAppIconSetEntries(root, iosDir, projectName, 'AppIconDebug', entries);
    return;
  }

  const iconNames = parseIosAppIconNames(pbxText);
  if (iconNames.length !== 1) {
    throw new Error(`UNSUPPORTED_IOS_ICON_SELECTION: ${iconNames.join(', ') || 'none'}`);
  }
  const iconName = iconNames[0]!;

  // Support Icon Composer (.icon) single-image artwork if used in the future
  const composerRefMatch = new RegExp(
    `\\bpath\\s*=\\s*"?(${projectName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/[A-Za-z0-9_-]+\\.icon)"?\\s*;`,
  ).exec(pbxText);
  if (composerRefMatch) {
    const bundleDir = join(iosDir, composerRefMatch[1]!);
    const iconJsonPath = join(bundleDir, 'icon.json');
    if (existsSync(iconJsonPath)) {
      const parsed = JSON.parse(readFileSync(iconJsonPath, 'utf8')) as {
        groups?: Array<{ layers?: Array<{ 'image-name'?: string }> }>;
      };
      const imageName = parsed.groups?.[0]?.layers?.[0]?.['image-name'];
      if (imageName && /^[A-Za-z0-9_-]+\.png$/.test(imageName)) {
        const artworkPath = join(bundleDir, 'Assets', imageName);
        if (!existsSync(artworkPath)) {
          throw new Error(`MISSING_IOS_COMPOSER_ARTWORK: ${toPosixRelative(root, artworkPath)}`);
        }
        addPlanEntry(root, entries, artworkPath, { size: 1024, kind: 'legacy' });
        return;
      }
      throw new Error('UNSUPPORTED_IOS_COMPOSER_LAYERS');
    }
  }

  collectIosAppIconSetEntries(root, iosDir, projectName, iconName, entries);
}

export function planPlatformDebugIcon(
  root: string,
  platform: DebugIconPlatform,
  metadata: DebugIconMetadata,
  options?: { targetMode?: DebugIconTargetMode },
): IconPlan {
  const realRoot = realpathSync(root);
  const requestedMode: DebugIconTargetMode = options?.targetMode ?? 'auto';
  const resolvedMode: 'alternate-debug' | 'primary' =
    requestedMode === 'auto'
      ? hasMultiThemeAlternateDebugSlot(realRoot, platform)
        ? 'alternate-debug'
        : 'primary'
      : requestedMode;
  const entries = new Map<string, PlanEntry>();

  if (platform === 'android') {
    if (resolvedMode === 'alternate-debug') {
      collectAndroidAlternateDebugEntries(realRoot, entries);
    } else {
      collectAndroidPlanEntries(realRoot, entries);
    }
  } else {
    collectIosPlanEntries(realRoot, entries, resolvedMode);
  }

  if (entries.size === 0) {
    throw new Error(`NO_ICON_TARGETS: ${platform}`);
  }

  const orderedEntries = [...entries.values()].sort((a, b) =>
    a.path.localeCompare(b.path),
  );
  const payload = {
    schemaVersion: 1 as const,
    repo: realRoot,
    platform,
    targetMode: resolvedMode,
    metadata,
    entries: orderedEntries,
  };
  const planHash = sha256Hex(JSON.stringify(payload));
  return { ...payload, planHash };
}

function getCreatedDirs(root: string, relPaths: string[]): string[] {
  const created = new Set<string>();
  for (const rel of relPaths) {
    let cursor = dirname(join(root, rel));
    while (cursor !== root && cursor.startsWith(root + sep)) {
      if (!existsSync(cursor)) {
        created.add(toPosixRelative(root, cursor));
      }
      cursor = dirname(cursor);
    }
  }
  return [...created].sort((a, b) => a.split('/').length - b.split('/').length);
}

export function applyDebugIconPlan(
  plan: IconPlan,
  options?: { forceEngine?: 'swift' | 'fallback' },
): { sessionDir: string; journal: IconJournal } {
  const realRoot = realpathSync(plan.repo);
  const sessionId = `${plan.platform}-${Date.now()}-${randomBytes(3).toString('hex')}`;
  const sessionDir = join(journalRootDir(realRoot), sessionId);
  mkdirSync(sessionDir, { recursive: true });

  const renderOutputs: RenderOutputSpec[] = [];
  const journalEntries: JournalEntry[] = [];

  for (let i = 0; i < plan.entries.length; i += 1) {
    const entry = plan.entries[i]!;
    const absPath = assertSafeNativeTarget(realRoot, entry.path);
    const currentHash = digestFileOrNull(absPath);
    if (currentHash !== entry.before) {
      rmSync(sessionDir, { recursive: true, force: true });
      throw new Error(`SOURCE_DRIFT: ${entry.path}`);
    }

    const backup = `${i}.original`;
    const rendered = `${i}.rendered`;
    if (currentHash !== null) {
      copyFileSync(absPath, join(sessionDir, backup));
    }

    if (entry.size && entry.kind) {
      renderOutputs.push({
        path: join(sessionDir, rendered),
        size: entry.size,
        kind: entry.kind,
      });
    } else if (entry.text !== undefined) {
      writeFileSync(join(sessionDir, rendered), entry.text, 'utf8');
    }

    journalEntries.push({
      ...entry,
      backup,
      rendered,
      after: null,
    });
  }

  if (renderOutputs.length > 0) {
    try {
      renderDebugIcons(
        {
          variant: plan.metadata.variant,
          configuration: plan.metadata.configuration,
          dirty: plan.metadata.dirty,
          dirtyCount: plan.metadata.dirtyCount,
          noteHighlighted: plan.metadata.noteHighlighted,
          packageLabel: plan.metadata.packageLabel,
          bodyLines: plan.metadata.bodyLines,
          outputs: renderOutputs,
        },
        { cacheRoot: realRoot, forceEngine: options?.forceEngine },
      );
    } catch (error) {
      rmSync(sessionDir, { recursive: true, force: true });
      throw error;
    }
  }

  for (const row of journalEntries) {
    if (row.delete) {
      row.after = null;
    } else {
      row.after = sha256Hex(readFileSync(join(sessionDir, row.rendered)));
    }
  }

  const createdDirs = getCreatedDirs(
    realRoot,
    journalEntries.map((r) => r.path),
  );

  const journal: IconJournal = {
    schemaVersion: 1,
    repo: realRoot,
    platform: plan.platform,
    session: sessionId,
    appliedAt: new Date().toISOString(),
    metadata: plan.metadata,
    entries: journalEntries,
    createdDirs,
  };

  // Persist journal BEFORE mutating any native resource file so interrupted runs recover cleanly.
  const journalPath = join(sessionDir, 'journal.json');
  writeFileSync(journalPath, `${JSON.stringify(journal, null, 2)}\n`, 'utf8');

  try {
    for (const row of journalEntries) {
      const absPath = assertSafeNativeTarget(realRoot, row.path);
      const currentHash = digestFileOrNull(absPath);
      if (currentHash !== row.before) {
        throw new Error(`SOURCE_DRIFT: ${row.path}`);
      }
      mkdirSync(dirname(absPath), { recursive: true });
      if (row.delete) {
        unlinkSync(absPath);
      } else {
        const tmpPath = `${absPath}.aptool-tmp`;
        // Write fresh bytes so mtime advances monotonically for actool / Gradle.
        writeFileSync(tmpPath, readFileSync(join(sessionDir, row.rendered)));
        renameSync(tmpPath, absPath);
      }
    }
  } catch (error) {
    restoreIconSession(sessionDir, { force: true });
    throw error;
  }

  return { sessionDir, journal };
}

export function restoreIconSession(
  sessionDir: string,
  options?: { force?: boolean },
): { status: 'restored' | 'nothing-to-restore'; session: string } {
  const journalPath = join(sessionDir, 'journal.json');
  if (!existsSync(journalPath)) {
    return { status: 'nothing-to-restore', session: sessionDir };
  }

  const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as IconJournal;
  const realRoot = realpathSync(journal.repo);

  if (!options?.force) {
    for (const row of journal.entries) {
      const absPath = assertSafeNativeTarget(realRoot, row.path);
      const currentHash = digestFileOrNull(absPath);
      if (currentHash !== row.before && currentHash !== row.after) {
        throw new Error(`RESTORE_CONTENT_DRIFT: ${row.path}`);
      }
      if (row.before !== null) {
        const backupPath = join(sessionDir, row.backup);
        if (!existsSync(backupPath) || digestFileOrNull(backupPath) !== row.before) {
          throw new Error(`RESTORE_BACKUP_DRIFT: ${row.path}`);
        }
      }
    }
  }

  for (const row of [...journal.entries].reverse()) {
    const absPath = assertSafeNativeTarget(realRoot, row.path);
    const tmpPath = `${absPath}.aptool-tmp`;
    if (existsSync(tmpPath)) {
      rmSync(tmpPath, { force: true });
    }
    if (row.before === null) {
      rmSync(absPath, { force: true });
    } else {
      const backupPath = join(sessionDir, row.backup);
      if (existsSync(backupPath)) {
        mkdirSync(dirname(absPath), { recursive: true });
        // Write fresh bytes instead of preserving old mtime so native build tools re-read it.
        writeFileSync(tmpPath, readFileSync(backupPath));
        renameSync(tmpPath, absPath);
      }
    }
  }

  for (const relDir of [...journal.createdDirs].reverse()) {
    const absDir = join(realRoot, relDir);
    try {
      if (existsSync(absDir) && readdirSync(absDir).length === 0) {
        rmSync(absDir, { recursive: true });
      }
    } catch {
      // ignore non-empty directories
    }
  }

  rmSync(sessionDir, { recursive: true, force: true });
  return { status: 'restored', session: journal.session };
}

export function getIconJournalStatus(root: string): IconJournalStatus[] {
  const jRoot = journalRootDir(root);
  if (!existsSync(jRoot)) return [];

  const statuses: IconJournalStatus[] = [];
  for (const ent of readdirSync(jRoot, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    if (!ent.isDirectory()) continue;
    const sessionDir = join(jRoot, ent.name);
    const journalPath = join(sessionDir, 'journal.json');
    if (!existsSync(journalPath)) continue;
    try {
      const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as IconJournal;
      statuses.push({
        session: journal.session,
        platform: journal.platform,
        appliedAt: journal.appliedAt,
        variant: journal.metadata.variant,
        commitShort: journal.metadata.commitShort,
        branchLabel: journal.metadata.branchLabel,
        entryCount: journal.entries.length,
        path: sessionDir,
      });
    } catch {
      statuses.push({
        session: ent.name,
        platform: 'ios',
        appliedAt: 'corrupted',
        variant: 'unknown',
        commitShort: '?',
        branchLabel: '?',
        entryCount: 0,
        path: sessionDir,
      });
    }
  }
  return statuses;
}

export function restorePendingIconSessions(
  root: string,
  options?: { platform?: DebugIconPlatform | 'all'; force?: boolean },
): Array<{ status: 'restored' | 'nothing-to-restore'; session: string }> {
  const statuses = getIconJournalStatus(root);
  const results: Array<{ status: 'restored' | 'nothing-to-restore'; session: string }> = [];
  const targetPlatform = options?.platform ?? 'all';
  for (const s of statuses) {
    if (targetPlatform !== 'all' && s.platform !== targetPlatform) continue;
    results.push(restoreIconSession(s.path, { force: options?.force }));
  }
  return results;
}

/**
 * Apply diagnostic launcher icon for the duration of `fn`, restoring original
 * generated native resources on completion, failure, SIGINT, or SIGTERM.
 */
export async function withGuardedDebugIcon<T>(
  options: {
    root: string;
    platform: DebugIconPlatform;
    metadata: DebugIconMetadata;
    disabled?: boolean;
    targetMode?: DebugIconTargetMode;
  },
  fn: () => Promise<T>,
): Promise<T> {
  const envDisabled = process.env.APTOOL_NO_DEBUG_ICON?.trim() === '1';
  if (options.disabled || envDisabled) {
    return fn();
  }

  restorePendingIconSessions(options.root, { platform: options.platform });
  const plan = planPlatformDebugIcon(options.root, options.platform, options.metadata, {
    targetMode: options.targetMode,
  });
  if (plan.targetMode === 'alternate-debug') {
    const slotLabel = options.platform === 'ios' ? 'AppIconDebug' : 'ic_launcher_debug';
    console.log(
      `ℹ️  检测到多主题图标槽位：保留默认品牌主图标不被覆盖，调试图标仅写入 ${slotLabel}。`,
    );
  }
  const { sessionDir } = applyDebugIconPlan(plan);

  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    try {
      restoreIconSession(sessionDir);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`\n⚠️  恢复调试图标失败 (${sessionDir}): ${msg}`);
    }
  };

  const onSigInt = () => {
    cleanup();
    process.exit(130);
  };
  const onSigTerm = () => {
    cleanup();
    process.exit(143);
  };

  process.once('SIGINT', onSigInt);
  process.once('SIGTERM', onSigTerm);

  try {
    return await fn();
  } finally {
    process.removeListener('SIGINT', onSigInt);
    process.removeListener('SIGTERM', onSigTerm);
    cleanup();
  }
}
