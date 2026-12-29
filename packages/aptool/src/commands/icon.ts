import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { confirm, isCancel, select } from '@clack/prompts';

import {
  applyDebugIconPlan,
  collectDebugIconMetadata,
  type DebugIconMetadata,
  type DebugIconPlatform,
  type DebugIconTarget,
  type DebugIconVariant,
  getIconJournalStatus,
  planPlatformDebugIcon,
  renderDebugIcons,
  restorePendingIconSessions,
  writeBuildProvenanceFile,
} from '../lib/debug-icon/index.js';
import { getMetroEnvForIosTarget } from '../lib/ios-devices.js';
import { findProjectRoot } from '../lib/project.js';

export type IconPreviewOptions = {
  platform?: DebugIconPlatform;
  variant?: DebugIconVariant;
  target?: DebugIconTarget;
  out?: string;
  note?: string;
  metroHost?: string;
  metroPort?: number;
  maskIp?: boolean;
};

export type IconApplyOptions = {
  platform?: DebugIconPlatform | 'all';
  variant?: DebugIconVariant;
  target?: DebugIconTarget;
  note?: string;
  metroHost?: string;
  metroPort?: number;
  maskIp?: boolean;
};

export type IconRestoreOptions = {
  platform?: DebugIconPlatform | 'all';
  force?: boolean;
};

function printMetadataSummary(metadata: DebugIconMetadata): void {
  const badge =
    metadata.variant === 'debug' ? 'DEBUG (红 D 角标)' : 'RELEASE (绿 R 角标)';
  console.log(`\n🎨 诊断图标文案 [${badge}]`);
  metadata.lines.forEach((line, index) => {
    const label = index < 2 ? `H${index + 1}` : `L${index - 1}`;
    console.log(`   ${label}: ${line}`);
  });
  console.log(
    `   状态: ${metadata.dirty ? `dirty (+${metadata.dirtyCount})` : 'clean'} · ↑${metadata.ahead} ↓${metadata.behind}`,
  );
  if (metadata.metroEndpoint) {
    console.log(`   Metro: ${metadata.metroEndpoint}`);
  }
}

function defaultMetroHost(variant: DebugIconVariant, metroHost?: string): string | null {
  if (variant === 'release') return null;
  if (metroHost?.trim()) return metroHost.trim();
  return getMetroEnvForIosTarget(false).REACT_NATIVE_PACKAGER_HOSTNAME ?? null;
}

export async function iconPreview(options?: IconPreviewOptions): Promise<void> {
  const root = findProjectRoot();
  const platform: DebugIconPlatform = options?.platform ?? 'ios';
  const variant: DebugIconVariant = options?.variant ?? 'debug';
  const target: DebugIconTarget = options?.target ?? 'device';
  const outDir = options?.out
    ? resolve(root, options.out)
    : join(root, '.aptool', 'icon-preview');

  mkdirSync(outDir, { recursive: true });

  const metadata = collectDebugIconMetadata({
    root,
    platform,
    variant,
    target,
    metroHost: defaultMetroHost(variant, options?.metroHost),
    metroPort: options?.metroPort ?? 8081,
    note: options?.note,
    maskIp: options?.maskIp,
  });

  const outputs = [
    { path: join(outDir, 'ios-1024.png'), size: 1024, kind: 'legacy' as const },
    { path: join(outDir, 'ios-home-180.png'), size: 180, kind: 'legacy' as const },
    { path: join(outDir, 'ios-home-60.png'), size: 60, kind: 'legacy' as const },
    {
      path: join(outDir, 'android-adaptive-bg-432.png'),
      size: 432,
      kind: 'adaptive-background' as const,
    },
    {
      path: join(outDir, 'android-adaptive-fg-432.png'),
      size: 432,
      kind: 'adaptive-foreground' as const,
    },
    {
      path: join(outDir, 'android-monochrome-432.png'),
      size: 432,
      kind: 'adaptive-monochrome' as const,
    },
    {
      path: join(outDir, 'android-legacy-192.png'),
      size: 192,
      kind: 'legacy' as const,
    },
  ];

  const result = renderDebugIcons(
    {
      variant: metadata.variant,
      configuration: metadata.configuration,
      dirty: metadata.dirty,
      dirtyCount: metadata.dirtyCount,
      noteHighlighted: metadata.noteHighlighted,
      packageLabel: metadata.packageLabel,
      bodyLines: metadata.bodyLines,
      outputs,
    },
    { cacheRoot: root },
  );

  const metaPath = join(outDir, 'metadata.json');
  writeFileSync(metaPath, `${JSON.stringify(metadata, null, 2)}\n`, 'utf8');

  printMetadataSummary(metadata);
  console.log(`\n✅ 已用 ${result.engine} 引擎生成 ${result.outputs.length} 张预览图:`);
  for (const outPath of result.outputs) {
    console.log(`   - ${outPath}`);
  }
  console.log(`   - ${metaPath}`);
}

export async function iconApply(options?: IconApplyOptions): Promise<void> {
  const root = findProjectRoot();
  const requested = options?.platform ?? 'all';
  const variant: DebugIconVariant = options?.variant ?? 'debug';
  const target: DebugIconTarget = options?.target ?? 'device';

  const targets: DebugIconPlatform[] =
    requested === 'all'
      ? (['ios', 'android'] as DebugIconPlatform[]).filter((p) => existsSync(join(root, p)))
      : [requested];

  if (targets.length === 0) {
    throw new Error('未找到 ios/ 或 android/ 目录，请先运行 npx expo prebuild 或 aptool dev run-*');
  }

  let latestMeta: DebugIconMetadata | null = null;
  for (const platform of targets) {
    if (!existsSync(join(root, platform))) {
      throw new Error(`未找到 ${platform}/ 目录，请先运行 npx expo prebuild --platform ${platform}`);
    }
    restorePendingIconSessions(root, { platform });
    const metadata = collectDebugIconMetadata({
      root,
      platform,
      variant,
      target,
      metroHost: defaultMetroHost(variant, options?.metroHost),
      metroPort: options?.metroPort ?? 8081,
      note: options?.note,
      maskIp: options?.maskIp,
    });
    const plan = planPlatformDebugIcon(root, platform, metadata);
    const { journal } = applyDebugIconPlan(plan);
    latestMeta = metadata;
    console.log(
      `✅ 已注入 ${platform} 调试图标 (${journal.entries.length} 个资源, session: ${journal.session})`,
    );
  }

  if (latestMeta) {
    const provPath = writeBuildProvenanceFile(root, latestMeta);
    printMetadataSummary(latestMeta);
    console.log(`\n📄 已同步构建溯源: ${provPath}`);
    console.log('ℹ️  可直接用 Xcode / Android Studio 编译运行；完成后运行 aptool icon restore 恢复原图标。');
  }
}

export async function iconRestore(options?: IconRestoreOptions): Promise<void> {
  const root = findProjectRoot();
  const results = restorePendingIconSessions(root, {
    platform: options?.platform ?? 'all',
    force: options?.force,
  });

  if (results.length === 0) {
    console.log('ℹ️  当前没有待恢复的调试图标会话。');
    return;
  }

  for (const res of results) {
    console.log(`✅ 已恢复调试图标 (${res.session})`);
  }
}

export function iconStatus(): void {
  const root = findProjectRoot();
  const metadata = collectDebugIconMetadata({
    root,
    platform: 'ios',
    variant: 'debug',
    target: 'device',
    metroHost: defaultMetroHost('debug'),
    metroPort: 8081,
  });

  printMetadataSummary(metadata);
  const active = getIconJournalStatus(root);
  if (active.length === 0) {
    console.log('\n📂 原生工程图标状态: 原始状态（无活跃 journal）');
    return;
  }

  console.log(`\n📂 原生工程图标状态: 存在 ${active.length} 个已注入调试图标会话`);
  for (const item of active) {
    console.log(
      `   - [${item.platform}] ${item.session} · ${item.variant} · ${item.branchLabel}@${item.commitShort} (${item.entryCount} 个文件)`,
    );
  }
}

export async function promptIconMenu(): Promise<void> {
  const action = await select({
    message: '调试图标与构建溯源',
    options: [
      { value: 'preview-debug', label: '生成 Debug 预览图', hint: 'aptool icon preview --variant debug' },
      { value: 'preview-release', label: '生成 Release 预览图', hint: 'aptool icon preview --variant release' },
      { value: 'apply-debug', label: '注入原生工程图标（Xcode / AS 调试用）', hint: 'aptool icon apply --variant debug' },
      { value: 'restore', label: '恢复原生工程原始图标', hint: 'aptool icon restore' },
      { value: 'status', label: '查看当前溯源信息与图标状态', hint: 'aptool icon status' },
      { value: 'back', label: '‹ 返回' },
    ],
  });

  if (isCancel(action) || action === 'back') return;

  switch (action) {
    case 'preview-debug':
      await iconPreview({ variant: 'debug' });
      break;
    case 'preview-release':
      await iconPreview({ variant: 'release', out: '.aptool/icon-preview-release' });
      break;
    case 'apply-debug': {
      const ok = await confirm({
        message: '将调试图标注入本地 gitignored ios/ 与 android/ 目录？',
      });
      if (!isCancel(ok) && ok) {
        await iconApply({ platform: 'all', variant: 'debug' });
      }
      break;
    }
    case 'restore':
      await iconRestore();
      break;
    case 'status':
      iconStatus();
      break;
  }
}
