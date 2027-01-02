import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const { normalizeLowercaseUrlTypes } = require('../plugins/withLowercaseUrlSchemes.js') as {
  normalizeLowercaseUrlTypes: (urlTypes: unknown) => unknown;
};

import {
  DEBUG_APP_LOGS_DIR_NAME,
  DEBUG_BRIDGE_SCHEMA_VERSION,
  DEBUG_CONTROL_HOST as CONTRACT_CONTROL_HOST,
  DEBUG_CONTROL_SCHEME as CONTRACT_CONTROL_SCHEME,
  DEBUG_CONTROL_URL_PREFIX as CONTRACT_CONTROL_URL_PREFIX,
  DEBUG_KNOWN_LOG_FILENAMES,
  DEBUG_LIVE_ENDPOINTS,
  DEBUG_LIVE_TOKEN_HEADER,
  DEBUG_LOG_FILES,
  DEBUG_MAILBOX_FILENAMES,
  buildDebugControlUrl as buildContractDebugControlUrl,
} from '../src/constants/debugBridgeContract.ts';
import {
  DEBUG_CONTROL_HOST,
  DEBUG_CONTROL_SCHEME,
  DEBUG_CONTROL_URL_PREFIX,
  consumeSynologyFaultBeforeRequest,
  createDebugRegistry,
  getSynologyFaultState,
  isDebugControlUrl,
  parseDebugControlUrl,
  resetSynologyFaultState,
  setSynologyFaultState,
} from '../src/lib/diagnostics/debugRegistryLogic.ts';
import {
  computeDiagDiff,
  findMarkEntry,
  mergeDiagLogs,
  parseDiagJsonl,
} from '../packages/aptool/src/lib/diag/parser.ts';
import {
  clampPillPosition,
  resolvePillPointFromRatio,
  snapPillToHorizontalEdge,
} from '../src/lib/diagnostics/floatingPillMath.ts';
import { redactLogMeta } from '../src/lib/diagnostics/logFormat.ts';

test('DebugRegistry: 支持快照/动作注册注销、异常隔离与敏感字段统一脱敏', async () => {
  const registry = createDebugRegistry({
    sanitize: (value) => redactLogMeta(value as Record<string, unknown> | undefined),
  });

  const disposeApp = registry.registerSnapshotProvider('app', () => ({
    pathname: '/tools/photo-cull',
    password: 'TopSecretPassword',
    _sid: 'SID_SHOULD_NOT_LEAK',
    account: 'changzuozhen',
  }));
  const disposeBad = registry.registerSnapshotProvider('broken', () => {
    throw new Error('模拟快照读取失败');
  });

  const snap = registry.collectSnapshots();
  assert.equal((snap.app as Record<string, unknown>).pathname, '/tools/photo-cull');
  assert.equal((snap.app as Record<string, unknown>).password, '[REDACTED]');
  assert.equal((snap.app as Record<string, unknown>)._sid, '[REDACTED]');
  assert.equal((snap.broken as Record<string, unknown>)._error, '模拟快照读取失败');

  disposeBad();
  assert.deepEqual(registry.listSnapshotKeys(), ['app']);

  const disposeAct = registry.registerAction({
    name: 'test.echo',
    label: '回显测试',
    group: 'logs',
    run: (args) => ({ received: args?.val ?? null, token: 'SECRET_TOKEN_XYZ' }),
  });

  assert.equal(registry.listActions().length, 1);
  const okRes = await registry.executeAction('test.echo', { val: 42 });
  assert.equal(okRes.ok, true);
  if (okRes.ok) {
    const out = okRes.result as Record<string, unknown>;
    assert.equal(out.received, 42);
    assert.equal(out.token, '[REDACTED]');
  }

  const missingRes = await registry.executeAction('non.existent');
  assert.equal(missingRes.ok, false);

  disposeAct();
  disposeApp();
  assert.equal(registry.listActions().length, 0);
  assert.equal(registry.listSnapshotKeys().length, 0);
});

test('Synology 故障注入: 默认跳过 Auth 且单次消费后自动重置', () => {
  resetSynologyFaultState();
  assert.equal(getSynologyFaultState(), null);

  setSynologyFaultState({ errorCode: 119, latencyMs: 1500, remainingCount: 1 });
  assert.ok(getSynologyFaultState());

  // 默认 excludeAuthLogin=true，登录请求不会被故障拦截
  assert.equal(consumeSynologyFaultBeforeRequest('SYNO.API.Auth'), null);
  assert.ok(getSynologyFaultState());

  // 下一次业务请求消费故障后自动清零
  const consumed = consumeSynologyFaultBeforeRequest('SYNO.Foto.Browse.Item');
  assert.deepEqual(consumed, { injectedErrorCode: 119, extraLatencyMs: 1500 });
  assert.equal(getSynologyFaultState(), null);
  assert.equal(consumeSynologyFaultBeforeRequest('SYNO.Foto.Browse.Item'), null);

  // apiMatch 定向过滤测试
  setSynologyFaultState({ errorCode: 120, apiMatch: 'DownloadStation', remainingCount: 1 });
  assert.equal(consumeSynologyFaultBeforeRequest('SYNO.Foto.Browse.Item'), null);
  const dlConsumed = consumeSynologyFaultBeforeRequest('SYNO.DownloadStation.Task');
  assert.deepEqual(dlConsumed, { injectedErrorCode: 120, extraLatencyMs: 0 });
  assert.equal(getSynologyFaultState(), null);
});

test('Debug Control URL: 精确识别与安全解析 debug-ctl 深链', () => {
  assert.equal(isDebugControlUrl('magnet:?xt=urn:btih:123'), false);
  assert.equal(isDebugControlUrl('andyphonetool://other/path'), false);
  assert.equal(isDebugControlUrl('andyphonetool://debug-ctl?action=logs.mark'), true);
  assert.equal(isDebugControlUrl('/debug-ctl?mailbox=1&id=abc'), true);

  const parsed = parseDebugControlUrl(
    'andyphonetool://debug-ctl?id=req-1&action=logs.mark&args=%7B%22label%22%3A%22before-test%22%7D&mailbox=0'
  );
  assert.deepEqual(parsed, {
    rawUrl:
      'andyphonetool://debug-ctl?id=req-1&action=logs.mark&args=%7B%22label%22%3A%22before-test%22%7D&mailbox=0',
    id: 'req-1',
    action: 'logs.mark',
    args: { label: 'before-test' },
    mailbox: false,
  });

  const malformed = parseDebugControlUrl(
    'andyphonetool://debug-ctl?id=req-2&mailbox=1&args=not-json&server=http%3A%2F%2F192.168.1.2%3A9876&token=tok1'
  );
  assert.deepEqual(malformed, {
    rawUrl:
      'andyphonetool://debug-ctl?id=req-2&mailbox=1&args=not-json&server=http%3A%2F%2F192.168.1.2%3A9876&token=tok1',
    id: 'req-2',
    args: { _rawArgs: 'not-json' },
    mailbox: true,
    serverUrl: 'http://192.168.1.2:9876',
    token: 'tok1',
  });
});

test('FloatingPillMath: 位置钳制、左右贴边吸附与光筛滑卡底部安全区避让', () => {
  const bounds = {
    width: 390,
    height: 844,
    topInset: 47,
    bottomInset: 34,
    pillWidth: 78,
    pillHeight: 32,
    edgeMargin: 10,
  };

  // 超界拖放应被钳制到安全区
  const clamped = clampPillPosition(-40, 999, bounds);
  assert.deepEqual(clamped, { x: 10, y: 844 - 34 - 32 - 28 });

  // 偏左侧释放吸附左边
  const leftSnap = snapPillToHorizontalEdge(120, 300, bounds);
  assert.equal(leftSnap.edge, 'left');
  assert.equal(leftSnap.x, 10);
  assert.equal(leftSnap.y, 300);

  // 偏右侧且在 /tools/photo-cull 时避让底部 190px 滑卡动作栏
  const cullSnap = snapPillToHorizontalEdge(320, 760, bounds, '/tools/photo-cull');
  assert.equal(cullSnap.edge, 'right');
  assert.equal(cullSnap.x, 390 - 10 - 78);
  assert.equal(cullSnap.y, 844 - 34 - 32 - 190);

  // 比例还原一致
  const restored = resolvePillPointFromRatio('right', 0.25, bounds);
  assert.equal(restored.edge, 'right');
  assert.equal(restored.x, 390 - 10 - 78);
  assert.ok(restored.y >= 47 + 56);

  // /tools/nas-sync-probe 右侧默认避让「打开设置」按钮所在带宽（minY + 140 .. minY + 320）
  const ipadBounds = {
    width: 834,
    height: 1210,
    topInset: 24,
    bottomInset: 20,
    pillWidth: 78,
    pillHeight: 32,
    edgeMargin: 10,
  };
  const nasRightLegacyRatio = resolvePillPointFromRatio('right', 0.22, ipadBounds, '/tools/nas-sync-probe');
  assert.equal(nasRightLegacyRatio.edge, 'right');
  assert.ok(nasRightLegacyRatio.y > 24 + 56 + 320);

  const nasRightDefaultRatio = resolvePillPointFromRatio('right', 0.82, ipadBounds, '/tools/nas-sync-probe');
  assert.equal(nasRightDefaultRatio.edge, 'right');
  assert.ok(nasRightDefaultRatio.y > 24 + 56 + 320);
});

test('aptool diag parser: JSONL 去重合并、mark 锚点查找、通道异常汇总与快照差异分析', () => {
  const prevJsonl = [
    JSON.stringify({ seq: 1, ts: 1000, iso: '2026-12-30T00:00:01.000Z', channel: 'nav', level: 'info', event: 'nav.route_change', message: '进入首页' }),
    '{"broken": ',
    JSON.stringify({ seq: 2, ts: 2000, iso: '2026-12-30T00:00:02.000Z', channel: 'action', level: 'info', event: 'debug.mark', message: '调试锚点: before-cull', meta: { label: 'before-cull' } }),
  ].join('\n');

  const currentJsonl = [
    // 重复行应被去重
    JSON.stringify({ seq: 2, ts: 2000, iso: '2026-12-30T00:00:02.000Z', channel: 'action', level: 'info', event: 'debug.mark', message: '调试锚点: before-cull', meta: { label: 'before-cull' } }),
    JSON.stringify({ seq: 3, ts: 3000, iso: '2026-12-30T00:00:03.000Z', channel: 'net', level: 'warn', event: 'nas.api.request', message: '失败 119' }),
    JSON.stringify({ seq: 4, ts: 4000, iso: '2026-12-30T00:00:04.000Z', channel: 'error', level: 'error', event: 'photo_cull.load_failed', message: '加载异常' }),
  ].join('\n');

  assert.equal(parseDiagJsonl(prevJsonl).length, 2);
  const merged = mergeDiagLogs(prevJsonl, currentJsonl);
  assert.equal(merged.length, 4);
  assert.equal(findMarkEntry(merged, 'before-cull')?.seq, 2);

  const diff = computeDiagDiff({
    entries: merged,
    sinceMark: 'before-cull',
    baselineSnapshot: { snapshots: { app: { pathname: '/' }, photoCull: { viewMode: 'home' } } },
    currentSnapshot: { snapshots: { app: { pathname: '/' }, photoCull: { viewMode: 'deck' } } },
  });

  assert.equal(diff.anchorFound, true);
  assert.equal(diff.anchorLabel, 'before-cull');
  assert.equal(diff.addedCount, 2);
  assert.deepEqual(diff.countsByChannel, { net: 1, error: 1 });
  assert.equal(diff.errors.length, 1);
  assert.equal(diff.warnings.length, 1);
  assert.equal(diff.netFailures.length, 1);
  assert.deepEqual(diff.changedSnapshotKeys, ['photoCull']);
});

test('withLowercaseUrlSchemes: 将 CFBundleURLSchemes 统一归一化为小写并去重', () => {
  const input = [
    {
      CFBundleURLSchemes: [
        'andyphonetool',
        'magnet',
        'com.changzuozhen.AndyPhoneTool.dev',
        'com.changzuozhen.andyphonetool.dev',
        '  AndyPhoneTool  ',
      ],
    },
    { CFBundleURLRole: 'Viewer' },
  ];
  assert.deepEqual(normalizeLowercaseUrlTypes(input), [
    {
      CFBundleURLSchemes: [
        'andyphonetool',
        'magnet',
        'com.changzuozhen.andyphonetool.dev',
      ],
    },
    { CFBundleURLRole: 'Viewer' },
  ]);
});

test('debugBridgeContract: App 契约、debugRegistryLogic、debugBridgeRuntime 与 aptool transport 协议常量严格一致', () => {
  assert.equal(DEBUG_BRIDGE_SCHEMA_VERSION, 1);
  assert.equal(DEBUG_CONTROL_SCHEME, CONTRACT_CONTROL_SCHEME);
  assert.equal(DEBUG_CONTROL_HOST, CONTRACT_CONTROL_HOST);
  assert.equal(DEBUG_CONTROL_URL_PREFIX, CONTRACT_CONTROL_URL_PREFIX);

  assert.deepEqual(DEBUG_MAILBOX_FILENAMES, {
    snapshot: 'state-snapshot.json',
    request: 'cmd-request.json',
    result: 'cmd-result.json',
  });
  assert.deepEqual(DEBUG_KNOWN_LOG_FILENAMES, [
    'logs-current.jsonl',
    'logs-prev.jsonl',
    'state-snapshot.json',
    'cmd-result.json',
    'cmd-request.json',
  ]);

  const builtUrl = buildContractDebugControlUrl({
    id: 'req-42',
    action: 'logs.mark',
    args: { label: 'wave1-check' },
    mailbox: true,
  });
  assert.equal(isDebugControlUrl(builtUrl), true);
  assert.deepEqual(parseDebugControlUrl(builtUrl), {
    rawUrl: builtUrl,
    id: 'req-42',
    action: 'logs.mark',
    args: { label: 'wave1-check' },
    mailbox: true,
  });

  // 确认 debugBridgeRuntime 直接消费 SSOT 契约模块
  const runtimeSrc = readFileSync(
    new URL('../src/lib/diagnostics/debugBridgeRuntime.ts', import.meta.url),
    'utf8'
  );
  assert.match(runtimeSrc, /from '@\/constants\/debugBridgeContract'/);
  assert.ok(runtimeSrc.includes('DEBUG_MAILBOX_FILENAMES.snapshot'));
  assert.ok(runtimeSrc.includes('DEBUG_MAILBOX_FILENAMES.request'));
  assert.ok(runtimeSrc.includes('DEBUG_MAILBOX_FILENAMES.result'));

  // 确认 aptool transport 直接消费 SSOT 契约模块且无人工硬编码镜像残留
  const transportSrc = readFileSync(
    new URL('../packages/aptool/src/lib/diag/transport.ts', import.meta.url),
    'utf8'
  );
  assert.match(
    transportSrc,
    /from '\.\.\/\.\.\/\.\.\/\.\.\/\.\.\/src\/constants\/debugBridgeContract\.ts'/,
  );
  const expectedRefs = [
    'appLogsDirName: DEBUG_APP_LOGS_DIR_NAME',
    'controlScheme: DEBUG_CONTROL_SCHEME',
    'controlHost: DEBUG_CONTROL_HOST',
    'controlUrlPrefix: DEBUG_CONTROL_URL_PREFIX',
    'liveTokenHeader: DEBUG_LIVE_TOKEN_HEADER',
    'logFiles: DEBUG_LOG_FILES',
    'liveEndpoints: DEBUG_LIVE_ENDPOINTS',
  ];
  for (const ref of expectedRefs) {
    assert.ok(
      transportSrc.includes(ref),
      `aptool transport DEBUG_BRIDGE_CONTRACT 应直接绑定 SSOT: ${ref}`
    );
  }
  assert.equal(DEBUG_APP_LOGS_DIR_NAME, 'app-logs');
  assert.equal(DEBUG_LIVE_TOKEN_HEADER, 'x-diag-token');
  assert.equal(DEBUG_LOG_FILES.stateSnapshot, 'state-snapshot.json');
  assert.equal(DEBUG_LIVE_ENDPOINTS.events, '/events');
});
