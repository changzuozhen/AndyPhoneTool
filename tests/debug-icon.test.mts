import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  formatProvenanceHomeBadge,
  parseBuildProvenance,
} from '../src/lib/build-provenance/buildProvenance.ts';
import { buildDiagnosticMarkdownReport } from '../src/lib/device-info/deviceDiagnostics.ts';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      specifier.endsWith('.js') &&
      (specifier.startsWith('./') || specifier.startsWith('../')) &&
      context.parentURL?.includes('/packages/aptool/src/')
    ) {
      const candidate = new URL(specifier.replace(/\.js$/, '.ts'), context.parentURL);
      if (existsSync(fileURLToPath(candidate))) {
        return { url: candidate.href, shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  },
});

const debugIcon = await import('../packages/aptool/src/lib/debug-icon/index.ts');

const {
  applyDebugIconPlan,
  collectDebugIconMetadata,
  displayWidth,
  formatBranchLabel,
  formatCommitLabel,
  formatMetroLine,
  formatShanghaiTime,
  getIconJournalStatus,
  planPlatformDebugIcon,
  renderDebugIcons,
  restoreIconSession,
  restorePendingIconSessions,
  shortLabel,
  splitPackageLabel,
} = debugIcon;

const PNG_MAGIC = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function readPngHeader(filePath: string): { width: number; height: number; colorType: number } {
  const data = readFileSync(filePath);
  assert.deepEqual(data.subarray(0, 8), PNG_MAGIC, `Invalid PNG signature: ${filePath}`);
  return {
    width: data.readUInt32BE(16),
    height: data.readUInt32BE(20),
    colorType: data[25]!,
  };
}

function initFixtureRepo(): string {
  const root = mkdtempSync(join(tmpdir(), 'aptool-icon-fixture-'));
  writeFileSync(join(root, '.gitignore'), '/ios\n/android\n.aptool/\n', 'utf8');
  writeFileSync(
    join(root, 'package.json'),
    JSON.stringify({ name: 'andyphonetool', version: '1.2.3' }),
    'utf8',
  );
  writeFileSync(
    join(root, 'app.json'),
    JSON.stringify({
      expo: {
        name: 'AndyPhoneTool',
        version: '1.2.3',
        ios: { bundleIdentifier: 'com.changzuozhen.AndyPhoneTool' },
        android: { package: 'com.changzuozhen.AndyPhoneTool' },
      },
    }),
    'utf8',
  );
  mkdirSync(join(root, 'src/assets/images'), { recursive: true });
  writeFileSync(join(root, 'src/assets/images/icon.png'), Buffer.from('tracked-brand-icon'));

  execFileSync('git', ['-C', root, 'init', '-q']);
  execFileSync('git', ['-C', root, 'add', '.gitignore', 'package.json', 'app.json', 'src/assets/images/icon.png']);
  execFileSync('git', [
    '-C',
    root,
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '-qm',
    'init',
  ]);
  execFileSync('git', ['-C', root, 'branch', '-M', 'feat/photo-cull-badge']);

  // Create gitignored iOS fixture
  const iosIconSet = join(root, 'ios/AndyPhoneTool/Images.xcassets/AppIcon.appiconset');
  mkdirSync(iosIconSet, { recursive: true });
  mkdirSync(join(root, 'ios/AndyPhoneTool.xcodeproj'), { recursive: true });
  writeFileSync(
    join(root, 'ios/AndyPhoneTool.xcodeproj/project.pbxproj'),
    'ASSETCATALOG_COMPILER_APPICON_NAME = AppIcon;\n',
    'utf8',
  );
  writeFileSync(
    join(iosIconSet, 'Contents.json'),
    JSON.stringify({
      images: [
        { filename: 'App-Icon-1024x1024@1x.png', idiom: 'universal', platform: 'ios', size: '1024x1024' },
      ],
      info: { version: 1, author: 'expo' },
    }),
    'utf8',
  );
  writeFileSync(join(iosIconSet, 'App-Icon-1024x1024@1x.png'), Buffer.from('original-ios-icon'));

  // Create gitignored Android fixture with adaptive XML and .webp legacy icons
  const androidMain = join(root, 'android/app/src/main');
  mkdirSync(join(androidMain, 'res/mipmap-anydpi-v26'), { recursive: true });
  mkdirSync(join(androidMain, 'res/mipmap-mdpi'), { recursive: true });
  writeFileSync(
    join(androidMain, 'AndroidManifest.xml'),
    '<manifest xmlns:android="http://schemas.android.com/apk/res/android"><application android:icon="@mipmap/ic_launcher" android:roundIcon="@mipmap/ic_launcher_round"/></manifest>',
    'utf8',
  );
  writeFileSync(
    join(androidMain, 'res/mipmap-anydpi-v26/ic_launcher.xml'),
    '<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android"><background android:drawable="@mipmap/ic_launcher_background"/><foreground android:drawable="@mipmap/ic_launcher_foreground"/><monochrome android:drawable="@mipmap/ic_launcher_monochrome"/></adaptive-icon>\n',
    'utf8',
  );
  writeFileSync(join(androidMain, 'res/mipmap-mdpi/ic_launcher.webp'), Buffer.from('original-webp'));
  writeFileSync(join(androidMain, 'res/mipmap-mdpi/ic_launcher_round.webp'), Buffer.from('original-round-webp'));

  return root;
}

test('DebugIcon metadata: 包名分行、宽度截断、分支同步与 Commit/时间格式', () => {
  assert.deepEqual(splitPackageLabel('com.changzuozhen.AndyPhoneTool.dev'), {
    prefix: 'com.changzuozhen.',
    suffix: 'AndyPhoneTool.dev',
  });
  assert.deepEqual(splitPackageLabel('com.changzuozhen.AndyPhoneTool'), {
    prefix: 'com.changzuozhen.',
    suffix: 'AndyPhoneTool',
  });
  const longPkg = splitPackageLabel('com.superlongdevelopercompany.VeryLongAppIdentifierName.beta');
  assert.ok(displayWidth(longPkg.prefix.replace(/\.$/, '')) <= 18);
  assert.ok(longPkg.prefix.includes('~'));
  assert.ok(longPkg.suffix.includes('~'));

  assert.equal(displayWidth('调·真机'), 7);
  assert.ok(displayWidth(shortLabel('非常长的中文调试备注文本需要截断', 15)) <= 15);
  assert.ok(shortLabel('非常长的中文调试备注文本需要截断', 15).includes('~'));

  assert.equal(
    formatBranchLabel({ branch: 'feat/photo-cull', ahead: 2, behind: 1 }),
    'photo-cull ↑2↓1',
  );
  assert.equal(
    formatBranchLabel({ branch: 'main', worktreeTag: 'wabc', ahead: 0, behind: 0 }),
    'wabc·main',
  );

  assert.equal(formatCommitLabel('5b5c66a9999', 0), '5b5c66a');
  assert.equal(formatCommitLabel('5b5c66a9999', 3), '5b5c66+3');
  assert.equal(formatCommitLabel('5b5c66a9999', 150), '5b5c66+99');

  assert.deepEqual(formatMetroLine({ variant: 'release', metroHost: '192.168.1.20', metroPort: 8081 }), {
    line: '离线JS·独立包',
    endpoint: null,
  });
  assert.deepEqual(formatMetroLine({ variant: 'debug', metroHost: '192.168.31.42', metroPort: 8081 }), {
    line: 'M:192.168.31.42',
    endpoint: 'http://192.168.31.42:8081',
  });
  assert.deepEqual(formatMetroLine({ variant: 'debug', metroHost: '192.168.31.42', metroPort: 8081, maskIp: true }), {
    line: 'M:192.168.*.*',
    endpoint: 'http://192.168.31.42:8081',
  });
  assert.deepEqual(formatMetroLine({ variant: 'debug', metroHost: '192.168.31.42', metroPort: 8082 }), {
    line: 'M:192.168.31.42:8082'.length <= 18 ? 'M:192.168.31.42:8082' : 'M:31.42:8082',
    endpoint: 'http://192.168.31.42:8082',
  });

  const fixed = formatShanghaiTime(new Date('2026-12-29T16:45:12Z'));
  assert.equal(fixed.iso, '2026-12-30T00:45:12+08:00');
  assert.equal(fixed.short, '12/30 00:45');
});

test('DebugIcon renderers: fallback 与 macOS Swift 双引擎生成合规 RGB/RGBA PNG', () => {
  const work = mkdtempSync(join(tmpdir(), 'aptool-icon-render-test-'));
  try {
    const engines: Array<'fallback' | 'swift'> =
      process.platform === 'darwin' ? ['fallback', 'swift'] : ['fallback'];

    for (const engine of engines) {
      const legacyPath = join(work, `${engine}-ios.png`);
      const bgPath = join(work, `${engine}-bg.png`);
      const fgPath = join(work, `${engine}-fg.png`);
      const monoPath = join(work, `${engine}-mono.png`);

      const res = renderDebugIcons(
        {
          variant: 'debug',
          configuration: 'D',
          dirty: true,
          dirtyCount: 2,
          noteHighlighted: false,
          packageLabel: { prefix: 'com.changzuozhen.', suffix: 'AndyPhoneTool.dev' },
          bodyLines: ['调·真机·v1.0.0#1', 'M:192.168.31.42', 'main ↑1', '5b5c66+2', '12/30 00:45'],
          outputs: [
            { path: legacyPath, size: 1024, kind: 'legacy' },
            { path: bgPath, size: 432, kind: 'adaptive-background' },
            { path: fgPath, size: 432, kind: 'adaptive-foreground' },
            { path: monoPath, size: 432, kind: 'adaptive-monochrome' },
          ],
        },
        { cacheRoot: work, forceEngine: engine },
      );

      assert.equal(res.engine, engine);
      assert.deepEqual(readPngHeader(legacyPath), { width: 1024, height: 1024, colorType: 2 });
      assert.deepEqual(readPngHeader(bgPath), { width: 432, height: 432, colorType: 2 });
      assert.deepEqual(readPngHeader(fgPath), { width: 432, height: 432, colorType: 6 });
      assert.deepEqual(readPngHeader(monoPath), { width: 432, height: 432, colorType: 6 });
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('DebugIcon Swift safe area: Debug 红 D 角标严守中心圆、Release 绿 R 无红且单色可区分', { skip: process.platform !== 'darwin' }, () => {
  const work = mkdtempSync(join(tmpdir(), 'aptool-icon-pixel-test-'));
  try {
    const debugFg = join(work, 'debug-fg.png');
    const debugMono = join(work, 'debug-mono.png');
    const releaseFg = join(work, 'release-fg.png');
    const releaseMono = join(work, 'release-mono.png');

    renderDebugIcons(
      {
        variant: 'debug',
        configuration: 'D',
        dirty: false,
        dirtyCount: 0,
        noteHighlighted: false,
        packageLabel: { prefix: 'com.changzuozhen.', suffix: 'AndyPhoneTool.dev' },
        bodyLines: ['调·真机·v1.0.0', 'M:192.168.31.42', 'main', '5b5c66a', '12/30 00:45'],
        outputs: [
          { path: debugFg, size: 432, kind: 'adaptive-foreground' },
          { path: debugMono, size: 432, kind: 'adaptive-monochrome' },
        ],
      },
      { cacheRoot: work, forceEngine: 'swift' },
    );

    renderDebugIcons(
      {
        variant: 'release',
        configuration: 'R',
        dirty: false,
        dirtyCount: 0,
        noteHighlighted: false,
        packageLabel: { prefix: 'com.changzuozhen.', suffix: 'AndyPhoneTool' },
        bodyLines: ['离·真机·v1.0.0', '离线JS·独立包', 'main', '5b5c66a', '12/30 00:45'],
        outputs: [
          { path: releaseFg, size: 432, kind: 'adaptive-foreground' },
          { path: releaseMono, size: 432, kind: 'adaptive-monochrome' },
        ],
      },
      { cacheRoot: work, forceEngine: 'swift' },
    );

    const probeSwift = join(work, 'probe.swift');
    writeFileSync(
      probeSwift,
      String.raw`import AppKit
func probe(_ path: String) -> [String: Int] {
    let bm = NSBitmapImageRep(data: try! Data(contentsOf: URL(fileURLWithPath: path)))!
    let side = Double(bm.pixelsWide) * (66.0 / 108.0)
    let left = (Double(bm.pixelsWide) - side) / 2.0
    var red = 0, redOutside = 0, greenBadge = 0, monoBadge = 0
    for y in 0..<bm.pixelsHigh {
        for x in 0..<bm.pixelsWide {
            let c = bm.colorAt(x: x, y: y)!.usingColorSpace(.deviceRGB)!
            let nx = (Double(x) + 0.5 - left) / side
            let ny = (Double(bm.pixelsHigh - y) - 0.5 - left) / side
            if c.alphaComponent > 0.5 && c.redComponent > 0.7 && c.greenComponent < 0.3 && c.blueComponent < 0.3 {
                red += 1
                if hypot(nx - 0.5, ny - 0.5) > 0.5 { redOutside += 1 }
            }
            if nx > 0.74 && nx < 0.89 && ny > 0.21 && ny < 0.355 {
                if c.alphaComponent > 0.5 && c.greenComponent > 0.45 && c.redComponent < 0.2 {
                    greenBadge += 1
                }
                if c.alphaComponent > 0.5 {
                    monoBadge += 1
                }
            }
        }
    }
    return ["red": red, "redOutside": redOutside, "greenBadge": greenBadge, "monoBadge": monoBadge]
}
let out = CommandLine.arguments.dropFirst().map(probe)
print(String(data: try! JSONSerialization.data(withJSONObject: out), encoding: .utf8)!)
`,
      'utf8',
    );
    const rawJson = execFileSync(
      'xcrun',
      ['swift', probeSwift, debugFg, releaseFg, debugMono, releaseMono],
      { encoding: 'utf8' },
    );
    const [dFg, rFg, dMono, rMono] = JSON.parse(rawJson) as Array<{
      red: number;
      redOutside: number;
      greenBadge: number;
      monoBadge: number;
    }>;

    assert.ok(dFg!.red > 50, 'Debug adaptive foreground must draw red D badge');
    assert.equal(dFg!.redOutside, 0, 'Debug red badge must stay strictly inside 66/108 safe circle');
    assert.equal(rFg!.red, 0, 'Release icon must not contain red Debug badge pixels');
    assert.ok(rFg!.greenBadge > 50, 'Release icon must draw emerald R badge');
    assert.ok(
      Math.abs(rMono!.monoBadge - dMono!.monoBadge) > 100,
      'Monochrome Debug ring vs Release cutout square must have distinct alpha footprints',
    );
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('DebugIcon overlay: 临时 Git 仓库 plan -> apply -> restore 闭环、防 tracked 与崩溃恢复', () => {
  const root = initFixtureRepo();
  try {
    const metadata = collectDebugIconMetadata({
      root,
      platform: 'android',
      variant: 'debug',
      target: 'device',
      metroHost: '192.168.31.42',
      metroPort: 8081,
      now: new Date('2026-12-29T16:45:12Z'),
      gitStateOverride: {
        branch: 'feat/photo-cull-badge',
        commit: '5b5c66a1234567890',
        dirtyCount: 2,
        ahead: 1,
        behind: 0,
        worktreeTag: null,
      },
    });

    // Android plan -> apply -> verify no .webp/.png duplicate + clean git status
    const androidPlan = planPlatformDebugIcon(root, 'android', metadata);
    const { sessionDir: androidSession } = applyDebugIconPlan(androidPlan, { forceEngine: 'fallback' });

    const mdpiDir = join(root, 'android/app/src/main/res/mipmap-mdpi');
    assert.equal(existsSync(join(mdpiDir, 'ic_launcher.webp')), false);
    assert.equal(existsSync(join(mdpiDir, 'ic_launcher.png')), true);
    assert.equal(existsSync(join(mdpiDir, 'ic_launcher_round.webp')), false);
    assert.equal(existsSync(join(mdpiDir, 'ic_launcher_round.png')), true);
    assert.equal(existsSync(join(mdpiDir, 'aptool_debug_background.png')), true);
    assert.equal(existsSync(join(mdpiDir, 'aptool_debug_foreground.png')), true);
    assert.equal(existsSync(join(mdpiDir, 'aptool_debug_monochrome.png')), true);
    assert.deepEqual(readPngHeader(join(mdpiDir, 'aptool_debug_foreground.png')), {
      width: 108,
      height: 108,
      colorType: 6,
    });
    assert.equal(
      execFileSync('git', ['-C', root, 'status', '--porcelain'], { encoding: 'utf8' }).trim(),
      '',
    );

    // iOS plan -> apply
    const iosMeta = collectDebugIconMetadata({
      root,
      platform: 'ios',
      variant: 'release',
      target: 'device',
      now: new Date('2026-12-29T16:45:12Z'),
    });
    const iosPlan = planPlatformDebugIcon(root, 'ios', iosMeta);
    applyDebugIconPlan(iosPlan, { forceEngine: 'fallback' });
    const iosPngPath = join(root, 'ios/AndyPhoneTool/Images.xcassets/AppIcon.appiconset/App-Icon-1024x1024@1x.png');
    assert.deepEqual(readPngHeader(iosPngPath), { width: 1024, height: 1024, colorType: 2 });

    assert.equal(getIconJournalStatus(root).length, 2);

    // Restore Android explicitly, then simulate crash recovery for remaining iOS session
    restoreIconSession(androidSession);
    assert.equal(existsSync(join(mdpiDir, 'ic_launcher.webp')), true);
    assert.equal(readFileSync(join(mdpiDir, 'ic_launcher.webp'), 'utf8'), 'original-webp');
    assert.equal(existsSync(join(mdpiDir, 'ic_launcher.png')), false);
    assert.equal(existsSync(join(mdpiDir, 'aptool_debug_foreground.png')), false);

    const recovered = restorePendingIconSessions(root);
    assert.equal(recovered.length, 1);
    assert.equal(recovered[0]!.status, 'restored');
    assert.equal(readFileSync(iosPngPath, 'utf8'), 'original-ios-icon');
    assert.equal(getIconJournalStatus(root).length, 0);

    // Fail-closed guard: refuse tracked asset paths
    assert.throws(
      () => debugIcon.assertSafeNativeTarget(root, 'src/assets/images/icon.png'),
      /UNSAFE_TARGET/,
    );
    assert.throws(
      () => debugIcon.assertSafeNativeTarget(root, 'ios/../../etc/passwd'),
      /UNSAFE_TARGET/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('BuildProvenance: App 内解析、首页胶囊文案与诊断报告 IP 脱敏', () => {
  const raw = {
    schemaVersion: 1,
    appName: 'AndyPhoneTool',
    version: '1.0.0',
    buildNumber: '1',
    bundleId: 'com.changzuozhen.AndyPhoneTool.dev',
    androidPackage: 'com.changzuozhen.AndyPhoneTool',
    platform: 'ios',
    variant: 'debug',
    configuration: 'D',
    target: 'device',
    packageLabel: { prefix: 'com.changzuozhen.', suffix: 'AndyPhoneTool.dev' },
    branch: 'main',
    branchLabel: 'main ↑1',
    ahead: 1,
    behind: 0,
    worktreeTag: null,
    commit: '5b5c66a1234',
    commitShort: '5b5c66+2',
    dirty: true,
    dirtyCount: 2,
    metroEndpoint: 'http://192.168.31.42:8081',
    note: null,
    builtAt: '2026-12-30T00:45:00+08:00',
    builtAtShort: '12/30 00:45',
    headerLines: ['com.changzuozhen', 'AndyPhoneTool.dev'],
    bodyLines: ['调·真机·v1.0.0#1', 'M:192.168.31.42', 'main ↑1', '5b5c66+2', '12/30 00:45'],
    lines: ['com.changzuozhen', 'AndyPhoneTool.dev', '调·真机·v1.0.0#1', 'M:192.168.31.42', 'main ↑1', '5b5c66+2', '12/30 00:45'],
    noteHighlighted: false,
  };

  const parsed = parseBuildProvenance(raw, null);
  assert.ok(parsed);
  assert.equal(formatProvenanceHomeBadge(parsed), 'DEV · main@5b5c66+2 ↑1 · 12/30 00:45');

  const envOverride = parseBuildProvenance(raw, JSON.stringify({ ...raw, variant: 'release', metroEndpoint: null }));
  assert.equal(envOverride?.variant, 'release');

  const maskedReport = buildDiagnosticMarkdownReport(
    {
      brand: 'Apple',
      modelName: 'iPhone',
      osLabel: 'iOS 27',
      arch: 'arm64',
      uptimeLabel: '01:00',
      batteryPercent: 80,
      batteryStateLabel: '使用电池中',
      lowPowerMode: false,
      networkType: 'WIFI',
      isConnected: true,
      isInternetReachable: true,
      ipAddress: '192.168.31.10',
      liveFps: 120,
      telemetry: null,
      buildProvenance: parsed,
    },
    true,
  );
  assert.match(maskedReport, /## 构建与包体溯源/);
  assert.match(maskedReport, /http:\/\/192\.168\.\*\.\*:8081/);
  assert.doesNotMatch(maskedReport, /192\.168\.31\.42/);

  const plainReport = buildDiagnosticMarkdownReport(
    {
      brand: 'Apple',
      modelName: 'iPhone',
      osLabel: 'iOS 27',
      arch: 'arm64',
      uptimeLabel: '01:00',
      batteryPercent: 80,
      batteryStateLabel: '使用电池中',
      lowPowerMode: false,
      networkType: 'WIFI',
      isConnected: true,
      isInternetReachable: true,
      ipAddress: '192.168.31.10',
      liveFps: 120,
      telemetry: null,
      buildProvenance: parsed,
    },
    false,
  );
  assert.match(plainReport, /http:\/\/192\.168\.31\.42:8081/);
});

test('DebugIcon multi-theme isolation: auto targets AppIconDebug / ic_launcher_debug without clobbering brand primary icons', () => {
  const root = initFixtureRepo();
  try {
    // Enable iOS multi-theme alternate slots (including AppIconDial + AppIconDebug)
    const pbxPath = join(root, 'ios/AndyPhoneTool.xcodeproj/project.pbxproj');
    writeFileSync(
      pbxPath,
      [
        'ASSETCATALOG_COMPILER_APPICON_NAME = AppIcon;',
        'ASSETCATALOG_COMPILER_INCLUDE_ALL_APPICON_ASSETS = YES;',
        'ASSETCATALOG_COMPILER_ALTERNATE_APPICON_NAMES = "AppIconDial AppIconPrism AppIconMultitool AppIconDeck AppIconDebug";',
        '',
      ].join('\n'),
      'utf8',
    );
    const iosDebugSet = join(root, 'ios/AndyPhoneTool/Images.xcassets/AppIconDebug.appiconset');
    const iosDialSet = join(root, 'ios/AndyPhoneTool/Images.xcassets/AppIconDial.appiconset');
    mkdirSync(iosDebugSet, { recursive: true });
    mkdirSync(iosDialSet, { recursive: true });
    const contentsJson = JSON.stringify({
      images: [{ filename: 'App-Icon-1024x1024@1x.png', idiom: 'universal', platform: 'ios', size: '1024x1024' }],
    });
    writeFileSync(join(iosDebugSet, 'Contents.json'), contentsJson, 'utf8');
    writeFileSync(join(iosDebugSet, 'App-Icon-1024x1024@1x.png'), Buffer.from('orig-debug'));
    writeFileSync(join(iosDialSet, 'Contents.json'), contentsJson, 'utf8');
    writeFileSync(join(iosDialSet, 'App-Icon-1024x1024@1x.png'), Buffer.from('orig-dial'));

    // Enable Android multi-theme debug slot
    const androidXmlDir = join(root, 'android/app/src/main/res/mipmap-anydpi-v26');
    mkdirSync(androidXmlDir, { recursive: true });
    writeFileSync(join(androidXmlDir, 'ic_launcher_debug.xml'), '<adaptive-icon/>', 'utf8');

    const meta = collectDebugIconMetadata({
      root,
      platform: 'ios',
      variant: 'debug',
      target: 'device',
      metroHost: '192.168.1.20',
      metroPort: 8081,
      gitStateOverride: {
        branch: 'main',
        commit: '1234567890abcdef1234567890abcdef12345678',
        dirtyCount: 0,
        ahead: 0,
        behind: 0,
        worktreeTag: null,
      },
    });

    assert.equal(debugIcon.hasMultiThemeAlternateDebugSlot(root, 'ios'), true);
    assert.equal(debugIcon.hasMultiThemeAlternateDebugSlot(root, 'android'), true);

    const iosAutoPlan = planPlatformDebugIcon(root, 'ios', meta);
    assert.equal(iosAutoPlan.targetMode, 'alternate-debug');
    assert.deepEqual(
      iosAutoPlan.entries.map((e) => e.path),
      ['ios/AndyPhoneTool/Images.xcassets/AppIconDebug.appiconset/App-Icon-1024x1024@1x.png'],
    );

    const iosPrimaryPlan = planPlatformDebugIcon(root, 'ios', meta, { targetMode: 'primary' });
    assert.equal(iosPrimaryPlan.targetMode, 'primary');
    assert.ok(
      iosPrimaryPlan.entries.every((e) => e.path.includes('/AppIcon.appiconset/')),
      'explicit primary mode must only target AppIcon.appiconset',
    );

    const androidAutoPlan = planPlatformDebugIcon(root, 'android', {
      ...meta,
      platform: 'android',
    });
    assert.equal(androidAutoPlan.targetMode, 'alternate-debug');
    assert.equal(androidAutoPlan.entries.length, 20);
    assert.ok(
      androidAutoPlan.entries.every((e) => e.path.includes('ic_launcher_debug')),
      'Android auto mode must only target ic_launcher_debug* resources',
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
