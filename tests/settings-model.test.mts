import assert from 'node:assert/strict';
import test from 'node:test';

import {
  MAX_CUSTOM_QUOTA_MB,
  MIN_CUSTOM_QUOTA_MB,
  PIN_EXIF_HUD_STORAGE_KEY,
  STORAGE_QUOTA_PRESET_OPTIONS,
  buildMaskedNasStatusSummary,
  computeQuotaUsageTone,
  formatStorageQuotaMbLabel,
  matchesSettingsQuickJumpQuery,
  mergePhotoCullPrefsPatch,
  parseCustomQuotaMbInput,
} from '../src/lib/settings/settingsModel.ts';
import {
  IMAGE_CACHE_PRESETS_MB,
  MAX_IMAGE_CACHE_MB,
  MIN_IMAGE_CACHE_MB,
} from '../src/lib/storage/storagePolicy.ts';
import type { PhotoCullPrefs } from '../src/lib/photo-cull/types.ts';

const MB = 1024 * 1024;

test('PIN_EXIF_HUD_STORAGE_KEY, custom quota bounds, and STORAGE_QUOTA_PRESET_OPTIONS align 1:1 with storagePolicy', () => {
  assert.equal(PIN_EXIF_HUD_STORAGE_KEY, 'andyphonetool.photo_cull.pin_exif_hud.v1');
  assert.equal(MIN_CUSTOM_QUOTA_MB, MIN_IMAGE_CACHE_MB);
  assert.equal(MAX_CUSTOM_QUOTA_MB, MAX_IMAGE_CACHE_MB);
  assert.equal(MIN_CUSTOM_QUOTA_MB, 32);
  assert.equal(MAX_CUSTOM_QUOTA_MB, 8192);
  assert.deepEqual(
    STORAGE_QUOTA_PRESET_OPTIONS.map((o) => o.mb),
    [...IMAGE_CACHE_PRESETS_MB],
  );
  const recommended = STORAGE_QUOTA_PRESET_OPTIONS.filter((o) => o.recommended);
  assert.equal(recommended.length, 1);
  assert.equal(recommended[0].mb, 512);
  assert.equal(recommended[0].tag, '默认推荐');
  assert.deepEqual(STORAGE_QUOTA_PRESET_OPTIONS, [
    { mb: 128, label: '128 MB', tag: '省空间' },
    { mb: 256, label: '256 MB', tag: '均衡' },
    { mb: 512, label: '512 MB', tag: '默认推荐', recommended: true },
    { mb: 1024, label: '1 GB', tag: '大相册' },
    { mb: 2048, label: '2 GB', tag: '连拍极速' },
    { mb: 4096, label: '4 GB', tag: '初筛推荐' },
    { mb: 8192, label: '8 GB', tag: '超大库' },
  ]);
});

test('formatStorageQuotaMbLabel formats GB multiples and MB values', () => {
  assert.equal(formatStorageQuotaMbLabel(128), '128 MB');
  assert.equal(formatStorageQuotaMbLabel(512), '512 MB');
  assert.equal(formatStorageQuotaMbLabel(1024), '1 GB');
  assert.equal(formatStorageQuotaMbLabel(2048), '2 GB');
  assert.equal(formatStorageQuotaMbLabel(1536), '1536 MB');
  assert.equal(formatStorageQuotaMbLabel(32), '32 MB');
  assert.equal(formatStorageQuotaMbLabel(Number.NaN), '0 MB');
});

test('parseCustomQuotaMbInput validates integer input and clamps to [32, 8192]', () => {
  assert.deepEqual(parseCustomQuotaMbInput('512'), {
    ok: true,
    mb: 512,
    wasClamped: false,
  });
  assert.deepEqual(parseCustomQuotaMbInput('  1024  '), {
    ok: true,
    mb: 1024,
    wasClamped: false,
  });
  assert.deepEqual(parseCustomQuotaMbInput('16'), {
    ok: true,
    mb: 32,
    wasClamped: true,
  });
  assert.deepEqual(parseCustomQuotaMbInput('4096'), {
    ok: true,
    mb: 4096,
    wasClamped: false,
  });
  assert.deepEqual(parseCustomQuotaMbInput('8192'), {
    ok: true,
    mb: 8192,
    wasClamped: false,
  });
  assert.deepEqual(parseCustomQuotaMbInput('10240'), {
    ok: true,
    mb: 8192,
    wasClamped: true,
  });
  assert.deepEqual(parseCustomQuotaMbInput('32'), {
    ok: true,
    mb: 32,
    wasClamped: false,
  });
  assert.deepEqual(parseCustomQuotaMbInput('2048'), {
    ok: true,
    mb: 2048,
    wasClamped: false,
  });

  for (const invalid of ['', '   ', '0', '-50', '128.5', 'abc', '512MB', '1e3']) {
    assert.deepEqual(
      parseCustomQuotaMbInput(invalid),
      { ok: false, error: '请输入有效整数（32–8192 MB）' },
      `expected invalid for ${JSON.stringify(invalid)}`,
    );
  }
});

test('computeQuotaUsageTone handles thresholds and zero-safe division', () => {
  assert.deepEqual(computeQuotaUsageTone(100 * MB, 0), {
    ratio: 0,
    percentText: '0%',
    tone: 'normal',
  });
  assert.deepEqual(computeQuotaUsageTone(-10, 512), {
    ratio: 0,
    percentText: '0%',
    tone: 'normal',
  });

  const normal = computeQuotaUsageTone(256 * MB, 512);
  assert.equal(normal.ratio, 0.5);
  assert.equal(normal.percentText, '50%');
  assert.equal(normal.tone, 'normal');

  const warnExactLow = computeQuotaUsageTone(0.8 * 512 * MB, 512);
  assert.equal(warnExactLow.tone, 'warn');
  assert.equal(warnExactLow.percentText, '80%');

  const warnExactHigh = computeQuotaUsageTone(512 * MB, 512);
  assert.equal(warnExactHigh.tone, 'warn');
  assert.equal(warnExactHigh.percentText, '100%');

  const danger = computeQuotaUsageTone(640 * MB, 512);
  assert.equal(danger.tone, 'danger');
  assert.equal(danger.percentText, '125%');
});

test('buildMaskedNasStatusSummary masks account and never emits sensitive fields', () => {
  const qc = buildMaskedNasStatusSummary({
    connectionMode: 'quickconnect',
    scheme: 'https',
    hasHost: false,
    hasQuickConnectId: true,
    account: 'andy',
    resolvedRoute: 'lan_ip',
    hasSavedPassword: true,
    fotoLoggedIn: true,
    downloadStationLoggedIn: false,
    deviceTrusted: true,
    pinnedCertCount: 2,
  });
  assert.equal(qc.configured, true);
  assert.equal(qc.modeLabel, 'QuickConnect · HTTPS（局域网直连）');
  assert.equal(qc.maskedAccount, 'a***y');
  assert.equal(qc.activeSessionCount, 1);
  assert.equal(qc.fotoStatusLabel, '已登录');
  assert.equal(qc.downloadStationStatusLabel, '未登录');
  assert.equal(qc.deviceTrustLabel, '已信任（免 2FA）');
  assert.equal(qc.certStatusLabel, '已固定 2 张');

  // Verify raw/unknown resolvedRoute is never echoed
  const directWithBadRoute = buildMaskedNasStatusSummary({
    connectionMode: 'quickconnect',
    scheme: 'http',
    hasHost: false,
    hasQuickConnectId: true,
    account: 'synthetic-long-user',
    resolvedRoute: '203.0.113.42:5001',
    hasSavedPassword: false,
    fotoLoggedIn: true,
    downloadStationLoggedIn: true,
    deviceTrusted: false,
    pinnedCertCount: 0,
  });
  assert.equal(directWithBadRoute.activeSessionCount, 2);
  assert.equal(directWithBadRoute.modeLabel.includes('203.0.113.42'), false);
  assert.equal(directWithBadRoute.modeLabel.includes('5001'), false);
  assert.equal(directWithBadRoute.maskedAccount.includes('synthetic-long-user'), false);
  assert.equal(directWithBadRoute.deviceTrustLabel, '未信任');
  assert.equal(directWithBadRoute.certStatusLabel, '未固定证书');

  // Direct configured depends on hasHost, not hasQuickConnectId
  const directUnconfigured = buildMaskedNasStatusSummary({
    connectionMode: 'direct',
    scheme: 'https',
    hasHost: false,
    hasQuickConnectId: true,
    account: '',
    hasSavedPassword: false,
    fotoLoggedIn: false,
    downloadStationLoggedIn: false,
    deviceTrusted: false,
    pinnedCertCount: 0,
  });
  assert.equal(directUnconfigured.configured, false);
  assert.equal(directUnconfigured.maskedAccount, '—');
  assert.equal(directUnconfigured.activeSessionCount, 0);
});

test('mergePhotoCullPrefsPatch strictly preserves lastSession and activePresetId', () => {
  const existing: PhotoCullPrefs = {
    gestureMode: 'four_way',
    sortOrder: 'newest',
    autoSyncNasRatings: true,
    nasSpace: 'shared',
    activePresetId: 'preset-camera-1',
    lastSession: {
      source: 'synology',
      scope: 'nas_folder',
      monthKey: '2026-10',
      nasSpace: 'shared',
      nasBrowseMode: 'folder',
      nasFolder: { id: 42, path: '/mock/2026' },
      nasAlbum: null,
      nasRatingFilter: 'unrated',
      activePresetId: 'preset-camera-1',
    },
  };

  const merged = mergePhotoCullPrefsPatch(existing, {
    gestureMode: 'phoom_up',
    sortOrder: 'oldest',
    autoSyncNasRatings: false,
    nasSpace: 'personal',
  });

  assert.equal(merged.gestureMode, 'phoom_up');
  assert.equal(merged.sortOrder, 'oldest');
  assert.equal(merged.autoSyncNasRatings, false);
  assert.equal(merged.nasSpace, 'personal');
  assert.equal(merged.activePresetId, 'preset-camera-1');
  assert.deepEqual(merged.lastSession, existing.lastSession);

  // Invalid runtime patch values are ignored
  const mergedInvalid = mergePhotoCullPrefsPatch(existing, {
    gestureMode: 'invalid' as PhotoCullPrefs['gestureMode'],
    sortOrder: 'random' as PhotoCullPrefs['sortOrder'],
    autoSyncNasRatings: 'yes' as unknown as boolean,
    nasSpace: 'vault' as PhotoCullPrefs['nasSpace'],
    ...({
      lastSession: null,
      activePresetId: 'hijacked',
    } as Record<string, unknown>),
  });
  assert.equal(mergedInvalid.gestureMode, 'four_way');
  assert.equal(mergedInvalid.sortOrder, 'newest');
  assert.equal(mergedInvalid.autoSyncNasRatings, true);
  assert.equal(mergedInvalid.nasSpace, 'shared');
  assert.equal(mergedInvalid.activePresetId, 'preset-camera-1');
  assert.deepEqual(mergedInvalid.lastSession, existing.lastSession);
});

test('matchesSettingsQuickJumpQuery matches case-insensitive settings keywords including 2FA, NAS, HUD, NIMA, and handoff', () => {
  for (const hit of [
    '设置',
    '全局设置',
    '打开设置',
    '配额',
    '限额',
    '缓存',
    '缓存限额',
    '2FA',
    '2fa',
    'NAS',
    'nas',
    '扫码',
    '接续',
    'HUD',
    'hud',
    '穿透',
    '日志',
    'NIMA',
    'nima',
    '初筛',
    '时间基准',
    'settings',
    'SETTINGS',
    'setting',
    'Quota',
    'preferences',
    'prefs',
  ]) {
    assert.equal(
      matchesSettingsQuickJumpQuery(hit),
      true,
      `expected match for ${hit}`,
    );
  }

  for (const miss of ['', '   ', '弹弓', '手电筒', 'ssh', 'storage']) {
    assert.equal(
      matchesSettingsQuickJumpQuery(miss),
      false,
      `expected no match for ${miss}`,
    );
  }
});
