import assert from 'node:assert/strict';
import test from 'node:test';

import {
  computeResponsiveMetrics,
  getFormFactorBadgeLabel,
  resolveBreakpoint,
  resolveRuntimeFormFactor,
} from '../src/lib/responsive/layoutMath.ts';
import { Primitives } from '../src/constants/designTokens.ts';
import {
  ALL_REGISTERED_TOOLS,
  DIAGNOSTIC_TOOLS,
  TOOL_CATEGORIES,
  TOOLS,
  type ToolCategoryId,
  type ToolRoute,
} from '../src/constants/tools.ts';
import {
  computeToolCompatibilityNote,
  filterAndSortTools,
  filterDiagnosticTools,
  recordRecentToolId,
  resolveRecentTools,
  resolveWebSearchShortcutHint,
  shouldShowHomeEmptyToolsCard,
  togglePinnedToolId,
} from '../src/lib/tools/toolIndex.ts';

test('layoutMath: 断点、形态、网格列数与徽标覆盖典型视口', () => {
  // iPhone 竖屏 390x844
  assert.equal(resolveBreakpoint(390), 'compact');
  const phoneForm = resolveRuntimeFormFactor({
    platformOS: 'ios',
    isPad: false,
    width: 390,
    height: 844,
  });
  assert.equal(phoneForm, 'phone');
  const phoneMetrics = computeResponsiveMetrics({
    width: 390,
    height: 844,
    formFactor: phoneForm,
  });
  assert.equal(phoneMetrics.isCompact, true);
  assert.equal(phoneMetrics.isWide, false);
  assert.equal(phoneMetrics.homeGridColumns, 1);
  assert.equal(phoneMetrics.dashboardColumns, 1);
  assert.equal(phoneMetrics.photoReviewColumns, 3);
  assert.equal(getFormFactorBadgeLabel(phoneForm, phoneMetrics.breakpoint), '移动端');

  // iPad 竖屏 820x1180
  assert.equal(resolveBreakpoint(820), 'medium');
  const ipadForm = resolveRuntimeFormFactor({
    platformOS: 'ios',
    isPad: true,
    width: 820,
    height: 1180,
  });
  assert.equal(ipadForm, 'tablet');
  const ipadPortrait = computeResponsiveMetrics({
    width: 820,
    height: 1180,
    formFactor: ipadForm,
  });
  assert.equal(ipadPortrait.isMedium, true);
  assert.equal(ipadPortrait.isWide, true);
  assert.equal(ipadPortrait.isLandscape, false);
  assert.equal(ipadPortrait.homeGridColumns, 2);
  assert.equal(ipadPortrait.dashboardColumns, 2);
  assert.equal(ipadPortrait.photoReviewColumns, 5);
  assert.equal(ipadPortrait.contentMaxWidth, 820);
  assert.equal(ipadPortrait.photoStageMaxWidth, 680);
  assert.equal(
    getFormFactorBadgeLabel(ipadForm, ipadPortrait.breakpoint),
    '平板 · 分屏适配',
  );

  // iPad 横屏 1180x820
  assert.equal(resolveBreakpoint(1180), 'expanded');
  const ipadLandscape = computeResponsiveMetrics({
    width: 1180,
    height: 820,
    formFactor: ipadForm,
  });
  assert.equal(ipadLandscape.isExpanded, true);
  assert.equal(ipadLandscape.isLandscape, true);
  assert.equal(ipadLandscape.homeGridColumns, 3);
  assert.equal(ipadLandscape.photoReviewColumns, 6);
  assert.equal(ipadLandscape.contentMaxWidth, 1180);
  assert.equal(ipadLandscape.photoStageMaxWidth, 820);
  assert.equal(
    getFormFactorBadgeLabel(ipadForm, ipadLandscape.breakpoint),
    '平板 · 宽屏适配',
  );

  // iPad Pro 11" 竖屏 834x1194
  const ipad11Portrait = computeResponsiveMetrics({
    width: 834,
    height: 1194,
    formFactor: ipadForm,
  });
  assert.equal(ipad11Portrait.breakpoint, 'medium');
  assert.equal(ipad11Portrait.isLandscape, false);
  assert.equal(ipad11Portrait.dashboardColumns, 2);
  assert.equal(ipad11Portrait.photoStageMaxWidth, 680);
  assert.equal(ipad11Portrait.modalMaxWidth, 560);

  // iPad Pro 11" 横屏 1194x834
  const ipad11Landscape = computeResponsiveMetrics({
    width: 1194,
    height: 834,
    formFactor: ipadForm,
  });
  assert.equal(ipad11Landscape.breakpoint, 'expanded');
  assert.equal(ipad11Landscape.isLandscape, true);
  assert.equal(ipad11Landscape.dashboardColumns, 2);
  assert.equal(ipad11Landscape.photoStageMaxWidth, 820);
  assert.equal(ipad11Landscape.contentMaxWidth, 1194);
  assert.equal(ipad11Landscape.modalMaxWidth, 560);

  // iPad Split View 窄分屏 400x1194
  const ipadSplitCompact = computeResponsiveMetrics({
    width: 400,
    height: 1194,
    formFactor: ipadForm,
  });
  assert.equal(ipadSplitCompact.breakpoint, 'compact');
  assert.equal(ipadSplitCompact.isCompact, true);
  assert.equal(ipadSplitCompact.isWide, false);
  assert.equal(ipadSplitCompact.dashboardColumns, 1);
  assert.equal(ipadSplitCompact.homeGridColumns, 1);
  assert.equal(ipadSplitCompact.photoStageMaxWidth, 400);

  // Mac 桌面窗口 1440x900
  const macForm = resolveRuntimeFormFactor({
    platformOS: 'ios',
    isIosAppOnMac: true,
    width: 1440,
    height: 900,
  });
  assert.equal(macForm, 'mac');
  const macMetrics = computeResponsiveMetrics({
    width: 1440,
    height: 900,
    formFactor: macForm,
  });
  assert.equal(macMetrics.isExpanded, true);
  assert.equal(macMetrics.homeGridColumns, 3);
  assert.equal(macMetrics.contentMaxWidth, 1200);
  assert.equal(macMetrics.modalMaxWidth, 560);
  assert.equal(
    getFormFactorBadgeLabel(macForm, macMetrics.breakpoint),
    'Mac · 桌面适配',
  );

  // Android 平板（minDim >= 600）
  const androidTabletForm = resolveRuntimeFormFactor({
    platformOS: 'android',
    width: 1280,
    height: 800,
  });
  assert.equal(androidTabletForm, 'tablet');

  // Android 手机横屏（minDim < 600）
  const androidPhoneLandscape = resolveRuntimeFormFactor({
    platformOS: 'android',
    width: 844,
    height: 390,
  });
  assert.equal(androidPhoneLandscape, 'phone');
  assert.equal(
    getFormFactorBadgeLabel(androidPhoneLandscape, 'medium'),
    '折叠屏 · 宽屏适配',
  );

  // Web 窄屏与桌面
  const webForm = resolveRuntimeFormFactor({
    platformOS: 'web',
    width: 1440,
    height: 900,
  });
  assert.equal(webForm, 'web');
  assert.equal(getFormFactorBadgeLabel(webForm, 'compact'), 'Web · 窄屏视图');
  assert.equal(getFormFactorBadgeLabel(webForm, 'expanded'), 'Web · 桌面视图');
});

test('tools 注册表: 唯一 ID、包含 slingshot-lab、无 coming-soon 且分类合法', () => {
  assert.equal(TOOLS.length, 8);
  const validCategoryIds = new Set<ToolCategoryId>(
    TOOL_CATEGORIES.map((category) => category.id),
  );
  assert.deepEqual([...validCategoryIds], [
    'utilities',
    'media-nas',
    'diagnostics',
    'labs',
  ]);

  const seenIds = new Set<string>();
  for (const tool of TOOLS) {
    assert.ok(tool.id.length > 0);
    assert.equal(seenIds.has(tool.id), false, `重复工具 ID: ${tool.id}`);
    seenIds.add(tool.id);
    assert.equal(tool.available, true);
    assert.notEqual(tool.id, 'coming-soon');
    assert.ok(
      validCategoryIds.has(tool.category),
      `非法分类 ${tool.category} (${tool.id})`,
    );
    assert.ok(tool.tags.length > 0);
    assert.ok(tool.platforms.length > 0);
    assert.ok(tool.accentColor.startsWith('#'));
  }

  const slingshot = TOOLS.find((tool) => tool.id === 'slingshot-lab');
  assert.ok(slingshot);
  assert.equal(slingshot.category, 'labs');
  assert.equal(slingshot.kind, 'personal-project');
  assert.equal(slingshot.route, '/tools/slingshot-lab');
  assert.equal(slingshot.badge, '物理模拟');
  assert.equal(slingshot.sourceRepo, 'slingshot-aim-lab');
  assert.deepEqual(slingshot.platforms, ['ios', 'ipad', 'android', 'mac', 'web']);
});

test('toolIndex: 多词分词搜索、分类筛选与分类计数', () => {
  const allResult = filterAndSortTools(TOOLS, {});
  assert.equal(allResult.totalAvailableCount, 8);
  assert.equal(allResult.hasActiveFilter, false);
  assert.deepEqual(allResult.categoryCounts, {
    all: 8,
    utilities: 1,
    'media-nas': 3,
    diagnostics: 3,
    labs: 1,
  });

  // 空格分词跨字段不区分大小写匹配（关键词 + 来源仓名 + 标签）
  const multiToken = filterAndSortTools(TOOLS, {
    query: '  SLINGSHOT  rk4  弹道 ',
  });
  assert.equal(multiToken.hasActiveFilter, true);
  assert.deepEqual(
    multiToken.items.map((t) => t.id),
    ['slingshot-lab'],
  );

  // sourceRepo 匹配
  const repoSearch = filterAndSortTools(TOOLS, { query: 'slingshot-aim-lab' });
  assert.deepEqual(
    repoSearch.items.map((t) => t.id),
    ['slingshot-lab'],
  );

  // 按分类筛选，categoryCounts 仍基于全部可用工具
  const mediaNas = filterAndSortTools(TOOLS, { category: 'media-nas' });
  assert.equal(mediaNas.hasActiveFilter, true);
  assert.deepEqual(
    mediaNas.items.map((t) => t.id),
    ['photo-cull', 'photo-map-tour', 'nas-download'],
  );
  assert.equal(mediaNas.categoryCounts.all, 8);
  assert.equal(mediaNas.categoryCounts['media-nas'], 3);

  // 无匹配结果
  const empty = filterAndSortTools(TOOLS, { query: 'definitely-nonexistent-xyz' });
  assert.equal(empty.items.length, 0);
  assert.equal(empty.categoryCounts.all, 8);
});

test('toolIndex: 置顶排序、最近使用去重截断与纯转换函数', () => {
  const pinnedResult = filterAndSortTools(TOOLS, {
    pinnedIds: ['slingshot-lab', 'net-speed', 'missing-id'],
    recentIds: ['nas-download', 'slingshot-lab', 'nas-download', 'camera-flash'],
  });
  assert.deepEqual(
    pinnedResult.items.map((t) => t.id),
    [
      'slingshot-lab',
      'net-speed',
      'camera-flash',
      'photo-cull',
      'photo-map-tour',
      'nas-download',
      'device-info',
      'storage-center',
    ],
  );
  assert.deepEqual(
    pinnedResult.pinnedItems.map((t) => t.id),
    ['slingshot-lab', 'net-speed'],
  );
  assert.deepEqual(
    pinnedResult.recentItems.map((t) => t.id),
    ['nas-download', 'slingshot-lab', 'camera-flash'],
  );

  // resolveRecentTools 限流与去重
  const limited = resolveRecentTools(
    TOOLS,
    ['device-info', 'device-info', 'bad-id', 'photo-cull', 'net-speed'],
    2,
  );
  assert.deepEqual(
    limited.map((t) => t.id),
    ['device-info', 'photo-cull'],
  );

  // togglePinnedToolId
  assert.deepEqual(togglePinnedToolId([], 'camera-flash'), ['camera-flash']);
  assert.deepEqual(togglePinnedToolId(['camera-flash'], 'net-speed'), [
    'camera-flash',
    'net-speed',
  ]);
  assert.deepEqual(
    togglePinnedToolId(['camera-flash', 'net-speed'], 'camera-flash'),
    ['net-speed'],
  );

  // recordRecentToolId
  assert.deepEqual(recordRecentToolId(['a', 'b', 'c'], 'b', 6), ['b', 'a', 'c']);
  assert.deepEqual(recordRecentToolId(['a', 'b', 'c', 'd'], 'e', 3), [
    'e',
    'a',
    'b',
  ]);
  assert.deepEqual(recordRecentToolId(['a', 'b'], 'c', 0), []);
});

test('toolIndex: 跨端运行形态适配提示', () => {
  const camera = TOOLS.find((t) => t.id === 'camera-flash')!;
  const nas = TOOLS.find((t) => t.id === 'nas-download')!;
  const slingshot = TOOLS.find((t) => t.id === 'slingshot-lab')!;

  assert.deepEqual(computeToolCompatibilityNote(camera, 'mac'), {
    label: '移动端最佳',
    tone: 'mobile-first',
  });
  assert.deepEqual(computeToolCompatibilityNote(camera, 'web'), {
    label: '移动端最佳',
    tone: 'mobile-first',
  });
  assert.deepEqual(computeToolCompatibilityNote(camera, 'phone'), {
    label: '全功能适配',
    tone: 'ideal',
  });
  assert.deepEqual(computeToolCompatibilityNote(camera, 'tablet'), {
    label: '兼容运行',
    tone: 'compatible',
  });

  assert.deepEqual(computeToolCompatibilityNote(nas, 'mac'), {
    label: '全功能适配',
    tone: 'ideal',
  });
  assert.deepEqual(computeToolCompatibilityNote(nas, 'web'), {
    label: '兼容运行',
    tone: 'compatible',
  });

  assert.deepEqual(computeToolCompatibilityNote(slingshot, 'mac'), {
    label: '大屏完整体验',
    tone: 'ideal',
  });
  assert.deepEqual(computeToolCompatibilityNote(slingshot, 'tablet'), {
    label: '大屏完整体验',
    tone: 'ideal',
  });
  assert.deepEqual(computeToolCompatibilityNote(slingshot, 'web'), {
    label: '大屏完整体验',
    tone: 'ideal',
  });
  assert.deepEqual(computeToolCompatibilityNote(slingshot, 'phone'), {
    label: '全功能适配',
    tone: 'ideal',
  });
});

test('tools 全路由分级契约: 覆盖全部 11 个路由、DIAGNOSTIC_TOOLS 分离且色值对齐 Primitives', () => {
  assert.equal(TOOLS.length, 8);
  assert.equal(DIAGNOSTIC_TOOLS.length, 3);
  assert.equal(ALL_REGISTERED_TOOLS.length, 11);

  const allowedPrimitiveColors = new Set<string>([
    Primitives.amber.solid,
    Primitives.blue.solid,
    Primitives.green.solid,
    Primitives.red.solid,
  ]);

  for (const cat of TOOL_CATEGORIES) {
    assert.equal(
      allowedPrimitiveColors.has(cat.accentColor),
      true,
      `分类 ${cat.id} 色值 ${cat.accentColor} 未对齐 Primitives`,
    );
  }

  const expectedAllRoutes: ToolRoute[] = [
    '/tools/camera-flash',
    '/tools/photo-cull',
    '/tools/photo-map-tour',
    '/tools/nas-download',
    '/tools/device-info',
    '/tools/net-speed',
    '/tools/storage-center',
    '/tools/slingshot-lab',
    '/tools/design-system',
    '/tools/nas-sync-probe',
    '/tools/synology-api-lab',
  ];
  assert.deepEqual(
    ALL_REGISTERED_TOOLS.map((t) => t.route),
    expectedAllRoutes,
  );

  for (const tool of TOOLS) {
    assert.equal(tool.visibility, 'primary');
    assert.equal(
      allowedPrimitiveColors.has(tool.accentColor),
      true,
      `工具 ${tool.id} 色值 ${tool.accentColor} 未对齐 Primitives`,
    );
  }
  for (const tool of DIAGNOSTIC_TOOLS) {
    assert.equal(tool.visibility, 'diagnostic');
    assert.equal(
      allowedPrimitiveColors.has(tool.accentColor),
      true,
      `诊断工具 ${tool.id} 色值 ${tool.accentColor} 未对齐 Primitives`,
    );
  }
});

test('filterDiagnosticTools、Web 快捷键提示与空状态互斥判定', () => {
  // 默认日常浏览（无搜索词且未开启调试胶囊）不展示诊断工具
  const hiddenDefault = filterDiagnosticTools(DIAGNOSTIC_TOOLS, {
    query: '',
    category: 'all',
    debugEnabled: false,
  });
  assert.equal(hiddenDefault.items.length, 0);
  assert.equal(hiddenDefault.visibleBySearch, false);
  assert.equal(hiddenDefault.visibleByDebug, false);

  // 开启调试胶囊时返回折叠列表（按分类过滤）
  const debugAll = filterDiagnosticTools(DIAGNOSTIC_TOOLS, {
    query: '',
    category: 'all',
    debugEnabled: true,
  });
  assert.equal(debugAll.items.length, 3);
  assert.equal(debugAll.visibleByDebug, true);
  assert.equal(debugAll.visibleBySearch, false);

  const debugUtilities = filterDiagnosticTools(DIAGNOSTIC_TOOLS, {
    query: '',
    category: 'utilities',
    debugEnabled: true,
  });
  assert.equal(debugUtilities.items.length, 0);
  assert.equal(debugUtilities.visibleByDebug, false);

  // 即使未开启调试胶囊，关键词检索也能直达内置规范/探针/API 调试台
  const searchDesign = filterDiagnosticTools(DIAGNOSTIC_TOOLS, {
    query: 'Design Tokens',
    debugEnabled: false,
  });
  assert.deepEqual(
    searchDesign.items.map((t) => t.id),
    ['design-system'],
  );
  assert.equal(searchDesign.visibleBySearch, true);

  const searchApi = filterDiagnosticTools(DIAGNOSTIC_TOOLS, {
    query: 'API 避坑',
    debugEnabled: false,
  });
  assert.deepEqual(
    searchApi.items.map((t) => t.id),
    ['synology-api-lab'],
  );

  // Web 平台快捷键角标自适应
  assert.equal(resolveWebSearchShortcutHint('MacIntel').badge, '⌘K');
  assert.equal(resolveWebSearchShortcutHint('iPhone').badge, '⌘K');
  assert.equal(resolveWebSearchShortcutHint('Win32').badge, 'Ctrl+K');
  assert.equal(resolveWebSearchShortcutHint('Linux x86_64').badge, 'Ctrl+K');
  assert.match(resolveWebSearchShortcutHint('Win32').placeholderHint, /Esc/);

  // 首页空结果卡片互斥判定：命中设置或诊断入口时绝不展示矛盾的空状态卡
  assert.equal(
    shouldShowHomeEmptyToolsCard({
      primaryMatchCount: 0,
      diagnosticMatchCount: 1,
      hasSettingsQuickJump: false,
    }),
    false,
  );
  assert.equal(
    shouldShowHomeEmptyToolsCard({
      primaryMatchCount: 0,
      diagnosticMatchCount: 0,
      hasSettingsQuickJump: true,
    }),
    false,
  );
  assert.equal(
    shouldShowHomeEmptyToolsCard({
      primaryMatchCount: 0,
      diagnosticMatchCount: 0,
      hasSettingsQuickJump: false,
    }),
    true,
  );
});
