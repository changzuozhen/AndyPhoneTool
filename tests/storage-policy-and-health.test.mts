import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  ALL_KNOWN_ASYNC_STORAGE_KEYS,
  ALL_KNOWN_KEYCHAIN_SLOT_KEYS,
  ASYNC_STORAGE_KEYS,
  KEYCHAIN_AUDIT_SLOT_DEFINITIONS,
  KEYCHAIN_SLOT_KEYS,
} from '../src/constants/storageKeys.ts';
import {
  L3_CLEANUP_OPTION_SPECS,
  buildStorageDashboardViewModel,
  formatStoragePresetLabel,
  resolveBucketCleanabilityBadge,
  resolveCleanupTierImpactText,
  resolveFindingSeverityMeta,
  resolveKeychainMirrorBadge,
} from '../src/lib/storage/storageDashboardModel.ts';
import {
  DEFAULT_STORAGE_CACHE_POLICY,
  IMAGE_CACHE_BUCKET_DIR_NAMES,
  IMAGE_CACHE_ENGINE_DIR_NAMES,
  IMAGE_CACHE_MAX_SCAN_DEPTH,
  IMAGE_CACHE_PRESETS_MB,
  MAX_IMAGE_CACHE_FILES,
  MAX_IMAGE_CACHE_MB,
  MIN_IMAGE_CACHE_MB,
  STORAGE_CACHE_POLICY_KEY,
  buildTieredCleanupPlans,
  clampImageCacheMb,
  classifyAsyncStorageEntry,
  classifySandboxTopEntry,
  computeImageCacheByteBudgets,
  createCacheLeaseRegistry,
  createEmptyBucketReports,
  evaluateImageCachePresetSpaceWarning,
  evaluateStorageHealthFindings,
  formatBytesHuman,
  planDiskCachePruning,
  resolveImageViewCachePolicy,
  resolvePrefetchActionForLocalFile,
  sanitizeStorageCachePolicy,
} from '../src/lib/storage/storagePolicy.ts';
import type {
  KeychainSlotReport,
  LocalStorageSnapshot,
  ScannedFileSummary,
} from '../src/lib/storage/storageTypes.ts';

const MB = 1024 * 1024;
const GB = 1024 * 1024 * 1024;

test('quota clamping, sanitization, and byte budget derivation', () => {
  assert.equal(STORAGE_CACHE_POLICY_KEY, 'andy_tool_storage_cache_policy_v1');
  assert.deepEqual([...IMAGE_CACHE_PRESETS_MB], [128, 256, 512, 1024, 2048, 4096, 8192]);
  assert.equal(MAX_IMAGE_CACHE_MB, 8192);
  assert.equal(DEFAULT_STORAGE_CACHE_POLICY.maxImageCacheMb, 512);

  assert.equal(clampImageCacheMb(8), MIN_IMAGE_CACHE_MB);
  assert.equal(clampImageCacheMb(99999), MAX_IMAGE_CACHE_MB);
  assert.equal(clampImageCacheMb(127.6), 128);
  assert.equal(clampImageCacheMb(Number.NaN), DEFAULT_STORAGE_CACHE_POLICY.maxImageCacheMb);
  assert.equal(clampImageCacheMb('512'), DEFAULT_STORAGE_CACHE_POLICY.maxImageCacheMb);

  const sanitized = sanitizeStorageCachePolicy({
    maxImageCacheMb: 4096,
    autoEnforceOnBackground: false,
    updatedAt: 1700000000.4,
  });
  assert.deepEqual(sanitized, {
    maxImageCacheMb: 4096,
    autoEnforceOnBackground: false,
    updatedAt: 1700000000,
  });

  const clampedOver = sanitizeStorageCachePolicy({
    maxImageCacheMb: 16384,
    autoEnforceOnBackground: true,
    updatedAt: 1700000000,
  });
  assert.equal(clampedOver.maxImageCacheMb, 8192);

  const fallback = sanitizeStorageCachePolicy('corrupt');
  assert.deepEqual(fallback, DEFAULT_STORAGE_CACHE_POLICY);

  const budget512 = computeImageCacheByteBudgets(512);
  assert.equal(budget512.maxTotalBytes, 512 * MB);
  assert.equal(budget512.targetPruneBytes, Math.round(0.8 * 512 * MB));
  assert.equal(budget512.iosExpoImageMaxDiskBytes, Math.round(0.45 * 512 * MB));
  assert.equal(budget512.tlsCacheSoftMaxBytes, Math.round(0.55 * 512 * MB));
  assert.equal(budget512.maxTotalFiles, 1536);

  const budget32 = computeImageCacheByteBudgets(1);
  assert.equal(budget32.maxTotalBytes, 32 * MB);
  assert.equal(budget32.maxTotalFiles, 1200);

  const budget4096 = computeImageCacheByteBudgets(4096);
  assert.equal(budget4096.maxTotalBytes, 4 * GB);
  assert.equal(budget4096.targetPruneBytes, Math.round(0.8 * 4 * GB));
  assert.equal(budget4096.iosExpoImageMaxDiskBytes, Math.round(0.45 * 4 * GB));
  assert.equal(budget4096.tlsCacheSoftMaxBytes, Math.round(0.55 * 4 * GB));
  assert.equal(budget4096.maxTotalFiles, 12288);

  const budget8192 = computeImageCacheByteBudgets(99999);
  assert.equal(budget8192.maxTotalBytes, 8 * GB);
  assert.equal(Number.isSafeInteger(budget8192.maxTotalBytes), true);
  assert.equal(budget8192.targetPruneBytes, Math.round(0.8 * 8 * GB));
  assert.equal(budget8192.iosExpoImageMaxDiskBytes, Math.round(0.45 * 8 * GB));
  assert.equal(budget8192.tlsCacheSoftMaxBytes, Math.round(0.55 * 8 * GB));
  assert.equal(budget8192.maxTotalFiles, MAX_IMAGE_CACHE_FILES);
  assert.equal(budget8192.maxTotalFiles, 24576);
});

test('evaluateImageCachePresetSpaceWarning enforces 2 GB headroom for >= 4 GB presets', () => {
  // Below 4 GB never warns even when device space is tiny
  assert.equal(evaluateImageCachePresetSpaceWarning(2048, 512 * MB), null);
  assert.equal(evaluateImageCachePresetSpaceWarning(512, 0), null);

  // Unknown or invalid free space skips warning
  assert.equal(evaluateImageCachePresetSpaceWarning(4096, null), null);
  assert.equal(evaluateImageCachePresetSpaceWarning(8192, null), null);
  assert.equal(evaluateImageCachePresetSpaceWarning(8192, Number.NaN), null);
  assert.equal(evaluateImageCachePresetSpaceWarning(8192, -1), null);

  // 4 GB requires >= 6 GB available
  assert.equal(evaluateImageCachePresetSpaceWarning(4096, 6 * GB), null);
  const warn4g = evaluateImageCachePresetSpaceWarning(4096, 6 * GB - 1);
  assert.ok(warn4g);
  assert.equal(warn4g.presetMb, 4096);
  assert.equal(warn4g.recommendedMb, 2048);
  assert.equal(warn4g.requiredBytes, 6 * GB);
  assert.match(warn4g.message, /4 GB/);
  assert.match(warn4g.message, /2 GB/);

  // 8 GB requires >= 10 GB available
  assert.equal(evaluateImageCachePresetSpaceWarning(8192, 10 * GB), null);
  const warn8g = evaluateImageCachePresetSpaceWarning(8192, 10 * GB - 1);
  assert.ok(warn8g);
  assert.equal(warn8g.presetMb, 8192);
  assert.equal(warn8g.recommendedMb, 4096);
  assert.equal(warn8g.requiredBytes, 10 * GB);
  assert.match(warn8g.message, /8 GB/);
  assert.match(warn8g.message, /4 GB/);

  // Non-preset large value (>= 4096) recommends largest preset strictly below it
  const warn5000 = evaluateImageCachePresetSpaceWarning(5000, 3 * GB);
  assert.ok(warn5000);
  assert.equal(warn5000.recommendedMb, 4096);
});

test('unified 5-bucket image cache constants and scan depth stay aligned across policy, inspector, and cache manager', () => {
  assert.deepEqual([...IMAGE_CACHE_BUCKET_DIR_NAMES], [
    'nas-tls-cache',
    'com.hackemist.SDImageCache',
    'image_manager_disk_cache',
    'ExpoImage',
    'com.bumptech.glide',
  ]);
  assert.deepEqual([...IMAGE_CACHE_ENGINE_DIR_NAMES], [
    'com.hackemist.SDImageCache',
    'image_manager_disk_cache',
    'ExpoImage',
    'com.bumptech.glide',
  ]);
  assert.equal(IMAGE_CACHE_MAX_SCAN_DEPTH, 6);

  for (const dirName of IMAGE_CACHE_ENGINE_DIR_NAMES) {
    assert.equal(classifySandboxTopEntry('cache', dirName, true), 'image_cache_engine');
  }
  assert.equal(classifySandboxTopEntry('cache', 'nas-tls-cache', true), 'image_cache_tls');

  const inspectorSource = readFileSync(
    new URL('../src/lib/storage/storageInspector.ts', import.meta.url),
    'utf8',
  );
  const managerSource = readFileSync(
    new URL('../src/lib/photo-cull/imageCacheManager.ts', import.meta.url),
    'utf8',
  );
  assert.match(inspectorSource, /IMAGE_CACHE_ENGINE_DIR_NAMES/);
  assert.match(inspectorSource, /IMAGE_CACHE_MAX_SCAN_DEPTH/);
  assert.match(managerSource, /IMAGE_CACHE_ENGINE_DIR_NAMES/);
  assert.match(managerSource, /IMAGE_CACHE_MAX_SCAN_DEPTH/);
  assert.match(managerSource, /scheduleBackgroundCacheGc\('foreground_watermark'/);
  assert.match(managerSource, /tlsOnly:\s*false/);
});

test('planDiskCachePruning includes ExpoImage and com.bumptech.glide buckets alongside nas-tls-cache and SDImageCache', () => {
  const nowMs = 1_700_000_000_000;
  const files: ScannedFileSummary[] = [
    {
      uri: 'file:///cache/ExpoImage/old-expo.webp',
      name: 'old-expo.webp',
      relativePath: 'cache/ExpoImage/old-expo.webp',
      bucketId: 'image_cache_engine',
      sizeBytes: 5 * MB,
      modifiedAt: nowMs - 100 * 60 * 1000,
      isOrphanTmp: false,
      isDuplicateLocalImg: false,
    },
    {
      uri: 'file:///cache/com.bumptech.glide/old-glide.0',
      name: 'old-glide.0',
      relativePath: 'cache/com.bumptech.glide/old-glide.0',
      bucketId: 'image_cache_engine',
      sizeBytes: 5 * MB,
      modifiedAt: nowMs - 90 * 60 * 1000,
      isOrphanTmp: false,
      isDuplicateLocalImg: false,
    },
    {
      uri: 'file:///cache/com.hackemist.SDImageCache/mid-sd.jpg',
      name: 'mid-sd.jpg',
      relativePath: 'cache/com.hackemist.SDImageCache/mid-sd.jpg',
      bucketId: 'image_cache_engine',
      sizeBytes: 5 * MB,
      modifiedAt: nowMs - 50 * 60 * 1000,
      isOrphanTmp: false,
      isDuplicateLocalImg: false,
    },
    {
      uri: 'file:///cache/nas-tls-cache/new-tls.jpg',
      name: 'new-tls.jpg',
      relativePath: 'cache/nas-tls-cache/new-tls.jpg',
      bucketId: 'image_cache_tls',
      sizeBytes: 5 * MB,
      modifiedAt: nowMs - 10_000,
      isOrphanTmp: false,
      isDuplicateLocalImg: false,
    },
  ];

  // 20 MB total, max 12 MB, target 10 MB => evicts ExpoImage (5 MB) + Glide (5 MB) => 10 MB remaining
  const plan = planDiskCachePruning({
    files,
    maxBytes: 12 * MB,
    targetBytes: 10 * MB,
    maxFiles: 20,
    nowMs,
  });

  assert.deepEqual(plan.toDeleteUris, [
    'file:///cache/ExpoImage/old-expo.webp',
    'file:///cache/com.bumptech.glide/old-glide.0',
  ]);
  assert.equal(plan.projectedRemainingBytes, 10 * MB);
  assert.equal(plan.projectedRemainingFiles, 2);
});

test('createCacheLeaseRegistry supports ref-counted leases, idempotent release, and TTL expiry protection', () => {
  const registry = createCacheLeaseRegistry(30_000);
  const t0 = 1_700_000_000_000;
  const activeUri = 'file:///cache/nas-tls-cache/active.jpg';
  const expiredUri = 'file:///cache/nas-tls-cache/expired.jpg';

  const releaseA = registry.acquire(activeUri, 30_000, t0);
  const releaseB = registry.acquire(activeUri, 45_000, t0);
  registry.acquire(expiredUri, 5_000, t0);

  // At t0 + 1_000 both URIs are live
  assert.equal(registry.hasActiveKey(activeUri, t0 + 1_000), true);
  assert.equal(registry.hasActiveKey(expiredUri, t0 + 1_000), true);
  assert.equal(registry.size(t0 + 1_000), 2);

  // Double-releasing lease A must not drop lease B
  releaseA();
  releaseA();
  assert.equal(registry.hasActiveKey(activeUri, t0 + 2_000), true);

  // At t0 + 10_000 expiredUri self-expires while activeUri stays protected
  assert.deepEqual(registry.getActiveKeys(t0 + 10_000), [activeUri]);

  // Verify expiredUri can be pruned while activeUri remains protected
  const plan = planDiskCachePruning({
    files: [
      {
        uri: activeUri,
        name: 'active.jpg',
        relativePath: 'cache/nas-tls-cache/active.jpg',
        bucketId: 'image_cache_tls',
        sizeBytes: 6 * MB,
        modifiedAt: t0 - 120_000,
        isOrphanTmp: false,
        isDuplicateLocalImg: false,
      },
      {
        uri: expiredUri,
        name: 'expired.jpg',
        relativePath: 'cache/nas-tls-cache/expired.jpg',
        bucketId: 'image_cache_tls',
        sizeBytes: 6 * MB,
        modifiedAt: t0 - 60_000,
        isOrphanTmp: false,
        isDuplicateLocalImg: false,
      },
    ],
    maxBytes: 8 * MB,
    targetBytes: 6 * MB,
    maxFiles: 10,
    protectedFileUris: registry.getActiveKeys(t0 + 10_000),
    nowMs: t0 + 10_000,
  });
  assert.deepEqual(plan.toDeleteUris, [expiredUri]);
  assert.equal(plan.skippedProtectedCount, 1);

  // Releasing lease B removes activeUri immediately
  releaseB();
  assert.deepEqual(registry.getActiveKeys(t0 + 10_000), []);
});

test('anti-double-caching helpers for nas-tls-cache URIs and prefetch', () => {
  assert.equal(
    resolveImageViewCachePolicy('file:///var/mock/Cache/nas-tls-cache/abc123.jpg'),
    'memory',
  );
  assert.equal(
    resolveImageViewCachePolicy('FILE:///sandbox/nas-tls-cache/item.webp'),
    'memory',
  );
  assert.equal(
    resolveImageViewCachePolicy('https://demo.invalid/thumb/1.jpg'),
    'memory-disk',
  );
  assert.equal(resolveImageViewCachePolicy('ph://local-asset-id'), 'memory-disk');
  assert.equal(resolveImageViewCachePolicy(null), 'memory-disk');
  assert.equal(resolveImageViewCachePolicy(undefined), 'memory-disk');

  assert.equal(resolvePrefetchActionForLocalFile('disk'), 'skip_already_on_disk');
  assert.equal(resolvePrefetchActionForLocalFile('memory-disk'), 'memory_only');
});

test('classifySandboxTopEntry routes known directories and isolates unknown residue', () => {
  assert.equal(classifySandboxTopEntry('cache', 'nas-tls-cache', true), 'image_cache_tls');
  assert.equal(
    classifySandboxTopEntry('cache', 'face-detect-cache', true),
    'face_detect_cache',
  );
  assert.equal(
    classifySandboxTopEntry('cache', 'geo-timeline-index', true),
    'geo_timeline_index',
  );
  assert.equal(
    classifySandboxTopEntry('cache', 'com.hackemist.SDImageCache', true),
    'image_cache_engine',
  );
  assert.equal(
    classifySandboxTopEntry('cache', 'image_manager_disk_cache', true),
    'image_cache_engine',
  );
  assert.equal(classifySandboxTopEntry('cache', 'diag-exports', true), 'temp_exports_picker');
  assert.equal(
    classifySandboxTopEntry('cache', 'slingshot-exports', true),
    'temp_exports_picker',
  );
  assert.equal(classifySandboxTopEntry('cache', 'DocumentPicker', true), 'temp_exports_picker');
  assert.equal(classifySandboxTopEntry('cache', 'leftover.tmp', false), 'temp_exports_picker');
  assert.equal(classifySandboxTopEntry('cache', 'app-logs', true), 'diag_logs');
  assert.equal(classifySandboxTopEntry('document', 'app-logs', true), 'diag_logs');
  assert.equal(
    classifySandboxTopEntry('cache', 'com.apple.dyld', true),
    'system_runtime_cache',
  );
  assert.equal(classifySandboxTopEntry('cache', 'fsCachedData', true), 'system_runtime_cache');
  assert.equal(
    classifySandboxTopEntry('cache', 'RCTAsyncLocalStorage_V1', true),
    'system_runtime_cache',
  );
  assert.equal(classifySandboxTopEntry('document', 'user-data', true), 'app_documents');
  assert.equal(classifySandboxTopEntry('cache', 'mystery-cache-folder', true), 'unknown_files');
});

test('classifyAsyncStorageEntry handles all 16 known keys, redacts sensitive fields, and flags corrupt JSON', () => {
  const localPending = classifyAsyncStorageEntry(
    'andy_tool_photo_cull_local_pending_v2',
    JSON.stringify({ 'a1': { action: 'trash' }, 'a2': { action: 'favorite' } }),
  );
  assert.equal(localPending.category, 'protected_drafts');
  assert.equal(localPending.canClearInL3, false);
  assert.equal(localPending.itemCount, 2);
  assert.equal(localPending.parseHealthy, true);
  assert.ok(localPending.protectedReason);

  const synoPending = classifyAsyncStorageEntry(
    'andy_tool_photo_cull_syno_pending_v2',
    JSON.stringify({
      'qc:mock-qc-id:mock-account': { '100': { targetRating: 1 }, '101': { targetRating: 5 } },
    }),
  );
  assert.equal(synoPending.category, 'protected_drafts');
  assert.equal(synoPending.canClearInL3, false);
  assert.equal(synoPending.itemCount, 2);
  assert.equal(synoPending.summaryText.includes('mock-qc-id'), false);
  assert.equal(synoPending.summaryText.includes('mock-account'), false);

  const nasCfg = classifyAsyncStorageEntry(
    'andy_nas_server_config_v1',
    JSON.stringify({
      connectionMode: 'quickconnect',
      scheme: 'https',
      host: '203.0.113.42',
      port: 5001,
      quickConnectId: 'synthetic-qc-token',
      account: 'synthetic-user-name',
      photosSpace: 'shared',
      photosFolder: '/secret-mock-album/2026',
    }),
  );
  assert.equal(nasCfg.moduleLabel, 'NAS 连接');
  assert.equal(nasCfg.canClearInL3, false);
  assert.equal(nasCfg.parseHealthy, true);
  for (const forbidden of [
    '203.0.113.42',
    '5001',
    'synthetic-qc-token',
    'synthetic-user-name',
    'secret-mock-album',
  ]) {
    assert.equal(
      nasCfg.summaryText.includes(forbidden),
      false,
      `summaryText must redact ${forbidden}: ${nasCfg.summaryText}`,
    );
  }

  const prefs = classifyAsyncStorageEntry(
    'andy_tool_photo_cull_prefs_v1',
    JSON.stringify({
      gestureMode: 'phoom_up',
      sortOrder: 'newest',
      autoSyncNasRatings: true,
      lastSession: {
        source: 'synology',
        albumTitle: 'mock-private-album-title',
        account: 'mock-acct',
      },
    }),
  );
  assert.equal(prefs.canClearInL3, false);
  assert.equal(prefs.summaryText.includes('mock-private-album-title'), false);
  assert.equal(prefs.summaryText.includes('mock-acct'), false);

  const clearableL3Keys = [
    'andy_tool_photo_cull_local_reviewed_v2',
    'andy_tool_photo_cull_reviewed_v1',
    'andy_tool_photo_cull_resume_bookmarks_v1',
    'andy_tool_photo_cull_recent_nas_scopes_v1',
  ];
  for (const key of clearableL3Keys) {
    const report = classifyAsyncStorageEntry(
      key,
      key.includes('scopes')
        ? JSON.stringify([{ label: 'mock-album-name', host: '198.51.100.8' }])
        : JSON.stringify({ k1: 'v1' }),
    );
    assert.equal(report.category, 'cull_history');
    assert.equal(report.canClearInL3, true);
    assert.equal(report.summaryText.includes('mock-album-name'), false);
    assert.equal(report.summaryText.includes('198.51.100.8'), false);
  }

  const flagReport = classifyAsyncStorageEntry(
    'andyphonetool.photo_cull.pin_exif_hud.v1',
    '1',
  );
  assert.equal(flagReport.parseHealthy, true);
  assert.equal(flagReport.canClearInL3, false);

  const deckDisplayReport = classifyAsyncStorageEntry(
    'andyphonetool.photo_cull.deck_display_v1',
    JSON.stringify({
      presetId: 'immersive',
      stageWidthMode: 'full',
      imageFit: 'smart',
    }),
  );
  assert.equal(deckDisplayReport.moduleLabel, '相册整理');
  assert.equal(deckDisplayReport.category, 'preferences_config');
  assert.equal(deckDisplayReport.parseHealthy, true);
  assert.equal(deckDisplayReport.canClearInL3, false);
  assert.equal(deckDisplayReport.itemCount, 3);
  assert.match(deckDisplayReport.summaryText, /沉浸看图.*贴边全宽.*智能铺满/);

  const deckDisplayCorrupt = classifyAsyncStorageEntry(
    'andyphonetool.photo_cull.deck_display_v1',
    '{bad-json',
  );
  assert.equal(deckDisplayCorrupt.parseHealthy, false);
  assert.equal(deckDisplayCorrupt.canClearInL3, false);

  const guideFlag = classifyAsyncStorageEntry(
    'andyphonetool.photo_cull.face_guide_seen.v1',
    '0',
  );
  assert.equal(guideFlag.parseHealthy, true);

  const cameraPresets = classifyAsyncStorageEntry(
    'andy_tool_photo_cull_camera_presets_v1',
    JSON.stringify([{ id: 'p1' }]),
  );
  assert.equal(cameraPresets.itemCount, 1);

  const capsules = classifyAsyncStorageEntry(
    'andy_tool_photo_cull_capsules_v1',
    JSON.stringify([{ id: 'c1' }, { id: 'c2' }]),
  );
  assert.equal(capsules.itemCount, 2);

  const debugPill = classifyAsyncStorageEntry(
    'andyphonetool:debug-pill:v1',
    JSON.stringify({ enabled: true }),
  );
  assert.equal(debugPill.moduleLabel, '系统调试');

  const hubPrefs = classifyAsyncStorageEntry(
    'andyphonetool:tool-hub-prefs:v1',
    JSON.stringify({ pinned: ['photo-cull'] }),
  );
  assert.equal(hubPrefs.moduleLabel, '首页与网速');

  const netSpeed = classifyAsyncStorageEntry(
    'andy_net_speed_overlay_prefs_v1',
    JSON.stringify({ visible: false }),
  );
  assert.equal(netSpeed.moduleLabel, '首页与网速');

  const storagePolicy = classifyAsyncStorageEntry(
    STORAGE_CACHE_POLICY_KEY,
    JSON.stringify({ maxImageCacheMb: 128, autoEnforceOnBackground: true }),
  );
  assert.equal(storagePolicy.moduleLabel, '本地存储');
  assert.match(storagePolicy.summaryText, /128 MB/);

  const corrupt = classifyAsyncStorageEntry(
    'andy_tool_photo_cull_local_reviewed_v2',
    '{bad json',
  );
  assert.equal(corrupt.parseHealthy, false);
  assert.equal(corrupt.itemCount, null);

  const unknown = classifyAsyncStorageEntry('legacy_unused_key_xyz', 'secret-raw-token');
  assert.equal(unknown.category, 'unknown_residue');
  assert.equal(unknown.moduleLabel, '未归类残留');
  assert.equal(unknown.canClearInL3, true);
  assert.equal(unknown.summaryText.includes('secret-raw-token'), false);

  const syncIdentity = classifyAsyncStorageEntry(
    'andy_sync_device_identity_v1',
    JSON.stringify({
      deviceId: 'iphone-secret-id-123',
      deviceLabel: 'My Personal iPhone',
      createdAt: 1700000000000,
    }),
  );
  assert.equal(syncIdentity.moduleLabel, '相册整理');
  assert.equal(syncIdentity.canClearInL3, false);
  assert.equal(syncIdentity.parseHealthy, true);
  assert.equal(syncIdentity.summaryText.includes('iphone-secret-id-123'), false);
  assert.equal(syncIdentity.summaryText.includes('My Personal iPhone'), false);

  const syncIdentityCorrupt = classifyAsyncStorageEntry(
    'andy_sync_device_identity_v1',
    '{not-json',
  );
  assert.equal(syncIdentityCorrupt.parseHealthy, false);
  assert.equal(syncIdentityCorrupt.canClearInL3, false);

  const inspectorSource = readFileSync(
    new URL('../src/lib/storage/storageInspector.ts', import.meta.url),
    'utf8',
  );
  assert.match(inspectorSource, /KEYCHAIN_AUDIT_SLOT_DEFINITIONS/);
  assert.equal(ALL_KNOWN_KEYCHAIN_SLOT_KEYS.length, 8);
  assert.equal(KEYCHAIN_AUDIT_SLOT_DEFINITIONS.length, 8);
  assert.ok(ALL_KNOWN_KEYCHAIN_SLOT_KEYS.includes(KEYCHAIN_SLOT_KEYS.NAS_FS_SID));
  assert.equal(KEYCHAIN_SLOT_KEYS.NAS_FS_SID, 'andy_nas_fs_sid_v1');
});

test('all 32 registered AsyncStorage keys classify exhaustively without unknown_residue and L3 protects user anchors/whitelists/tombstones/geo-tour', () => {
  assert.equal(ALL_KNOWN_ASYNC_STORAGE_KEYS.length, 32);

  const samplePayloads: Record<string, string> = {
    [ASYNC_STORAGE_KEYS.SYNO_PENDING_TOMBSTONES_V1]: JSON.stringify({
      'qc:private-qc:private-user': { '42': 1700000000000 },
    }),
    [ASYNC_STORAGE_KEYS.CAMERA_PRESET_TOMBSTONES_V1]: JSON.stringify([
      { id: 'preset-secret', deletedAt: 1700000000000 },
    ]),
    [ASYNC_STORAGE_KEYS.TIME_ANCHOR_CONFIG_V1]: JSON.stringify({
      displayMode: 'anchor_age',
      anchors: [{ id: 'a1', label: 'PrivateBabyName', timestampMs: 1700000000000 }],
    }),
    [ASYNC_STORAGE_KEYS.QUALITY_SCAN_CHECKPOINT]: JSON.stringify({
      'syno:shared:/SecretFolder': { nextOffset: 400 },
    }),
    [ASYNC_STORAGE_KEYS.QUALITY_FALSE_POSITIVE]: JSON.stringify(['syno:shared:123', 'local:456']),
    [ASYNC_STORAGE_KEYS.QUALITY_ENGINE_PREF]: 'nima',
    [ASYNC_STORAGE_KEYS.SYNC_PREFS_META_V1]: JSON.stringify({
      deckDisplay: 1700000000000,
      photoCullPrefs: 1700000001000,
    }),
    [ASYNC_STORAGE_KEYS.PERF_HUD_PREFS]: JSON.stringify({
      enabled: true,
      layout: 'cull_strip',
    }),
    [ASYNC_STORAGE_KEYS.PIN_EXIF_HUD]: '1',
    [ASYNC_STORAGE_KEYS.PHOTO_CULL_FACE_GUIDE_SEEN_V1]: '1',
    [ASYNC_STORAGE_KEYS.PHOTO_CULL_DECK_GUIDE_SEEN_V1]: '1',
    [ASYNC_STORAGE_KEYS.GEO_TOUR_PREFS_V1]: JSON.stringify({
      defaultSpeed: 2,
      favoriteAlbumPath: '/SecretTripFolder/2026',
    }),
    [ASYNC_STORAGE_KEYS.GEO_CAMERA_TZ_OFFSETS_V1]: JSON.stringify({
      'SONY ILCE-7C2 SN999': 60,
      'FUJIFILM X-T5 Private': -480,
    }),
    [ASYNC_STORAGE_KEYS.GEO_TOUR_SCAN_CHECKPOINT_V1]: JSON.stringify({
      'syno:shared:/SecretGeoFolder': { cursor: 200 },
    }),
  };

  const reports = ALL_KNOWN_ASYNC_STORAGE_KEYS.map((key) => {
    const raw = samplePayloads[key] ?? JSON.stringify({ sampleKey: 'private-secret-value' });
    return classifyAsyncStorageEntry(key, raw);
  });

  for (const report of reports) {
    assert.notEqual(
      report.category,
      'unknown_residue',
      `Active key ${report.key} must NEVER fall into unknown_residue`,
    );
    assert.equal(report.parseHealthy, true, `Active key ${report.key} should parse healthy`);
    for (const secret of [
      'private-qc',
      'private-user',
      'PrivateBabyName',
      'SecretFolder',
      'SecretTripFolder',
      'SecretGeoFolder',
      'ILCE-7C2',
      'SN999',
      'FUJIFILM X-T5 Private',
      'private-secret-value',
    ]) {
      assert.equal(
        report.summaryText.includes(secret),
        false,
        `Summary for ${report.key} leaked ${secret}: ${report.summaryText}`,
      );
    }
  }

  const protectedNewKeys = [
    ASYNC_STORAGE_KEYS.SYNO_PENDING_TOMBSTONES_V1,
    ASYNC_STORAGE_KEYS.CAMERA_PRESET_TOMBSTONES_V1,
    ASYNC_STORAGE_KEYS.TIME_ANCHOR_CONFIG_V1,
    ASYNC_STORAGE_KEYS.QUALITY_SCAN_CHECKPOINT,
    ASYNC_STORAGE_KEYS.QUALITY_FALSE_POSITIVE,
    ASYNC_STORAGE_KEYS.QUALITY_ENGINE_PREF,
    ASYNC_STORAGE_KEYS.SYNC_PREFS_META_V1,
    ASYNC_STORAGE_KEYS.PERF_HUD_PREFS,
    ASYNC_STORAGE_KEYS.PHOTO_CULL_DECK_GUIDE_SEEN_V1,
    ASYNC_STORAGE_KEYS.GEO_TOUR_PREFS_V1,
    ASYNC_STORAGE_KEYS.GEO_CAMERA_TZ_OFFSETS_V1,
    ASYNC_STORAGE_KEYS.GEO_TOUR_SCAN_CHECKPOINT_V1,
  ];
  for (const key of protectedNewKeys) {
    const found = reports.find((r) => r.key === key);
    assert.ok(found, `Missing report for ${key}`);
    assert.equal(found.canClearInL3, false, `${key} must be protected from L3 deletion`);
  }
  for (const geoKey of [
    ASYNC_STORAGE_KEYS.GEO_TOUR_PREFS_V1,
    ASYNC_STORAGE_KEYS.GEO_CAMERA_TZ_OFFSETS_V1,
    ASYNC_STORAGE_KEYS.GEO_TOUR_SCAN_CHECKPOINT_V1,
  ]) {
    const found = reports.find((r) => r.key === geoKey);
    assert.ok(found);
    assert.equal(found.moduleLabel, '时空巡游');
    assert.equal(found.category, 'preferences_config');
  }

  // Verify domain modules import storage keys from SSOT instead of duplicating raw string literals
  const ssotConsumers = [
    '../src/lib/synology/nasKeychain.ts',
    '../src/lib/photo-cull/cullPersistence.ts',
    '../src/lib/photo-cull/gestureGuideModel.ts',
    '../src/lib/diagnostics/perfHudModel.ts',
    '../src/lib/photo-cull/timeAnchorModel.ts',
    '../src/lib/photo-cull/qualityIndexPolicy.ts',
    '../src/lib/photo-cull/nimaModelPolicy.ts',
    '../src/lib/photo-cull/nasCullSync.ts',
    '../src/lib/storage/storageKeyClassifiers.ts',
  ];
  for (const relPath of ssotConsumers) {
    const src = readFileSync(new URL(relPath, import.meta.url), 'utf8');
    assert.match(src, /storageKeys/, `${relPath} should reference storageKeys SSOT`);
  }

  // Verify L3 with ONLY clearUnknownAsyncKeys=true touches ONLY genuine unknown residue
  const genuineUnknown = classifyAsyncStorageEntry('obsolete_v0_experiment_key', '{"x":1}');
  assert.equal(genuineUnknown.category, 'unknown_residue');

  const buckets = createEmptyBucketReports();
  const snapshot: LocalStorageSnapshot = {
    capturedAt: 1,
    scanDurationMs: 5,
    platform: 'ios',
    deviceTotalBytes: 128 * GB,
    deviceAvailableBytes: 64 * GB,
    policy: DEFAULT_STORAGE_CACHE_POLICY,
    totalAppSandboxBytes: 10 * MB,
    totalImageCacheBytes: 8 * MB,
    totalImageCacheFiles: 20,
    reclaimableL1Bytes: 8 * MB,
    reclaimableL2Bytes: 9 * MB,
    reclaimableL3Bytes: 9 * MB + genuineUnknown.bytes,
    unsyncedDraftCount: 0,
    unsyncedDraftBytes: 0,
    faceCacheSummary: {
      exists: false,
      fileBytes: 0,
      entryCount: 0,
      maxEntries: 2000,
      maxBytes: 1572864,
      localCount: 0,
      synologyCount: 0,
      corrupt: false,
      oldestUpdatedAt: null,
      newestUpdatedAt: null,
    },
    buckets,
    asyncStorageTotalBytes:
      reports.reduce((acc, r) => acc + r.bytes, 0) + genuineUnknown.bytes,
    asyncStorageKeys: [...reports, genuineUnknown],
    keychainTotalBytes: 0,
    keychainSlots: [],
    findings: [],
    verifiedContracts: [],
  };

  const plans = buildTieredCleanupPlans(snapshot, {
    clearLocalReviewedHistory: false,
    clearResumeBookmarksAndRecentScopes: false,
    clearUnknownAsyncKeys: true,
  });
  const l3Plan = plans.find((p) => p.tier === 'L3');
  assert.ok(l3Plan);
  assert.equal(l3Plan.estimatedFreedBytes, 9 * MB + genuineUnknown.bytes);
  assert.ok(l3Plan.impactSummary && l3Plan.impactSummary.length > 10);

  // Dashboard ViewModel & self-explanatory L3 option specs verification
  buckets.geo_timeline_index.bytes = 2 * MB;
  const budgets = computeImageCacheByteBudgets(snapshot.policy.maxImageCacheMb);
  const vm = buildStorageDashboardViewModel({
    snapshot,
    budgets,
    allPlans: plans,
  });
  assert.equal(vm.tieredPlans.length, 3);
  assert.equal(vm.quotaTone, 'accent');
  assert.equal(vm.isOverPolicy, false);
  assert.equal(vm.geoIndexBytes, 2 * MB);
  assert.equal(vm.distributionTotal, 2 * MB + snapshot.asyncStorageTotalBytes);
  assert.equal(formatStoragePresetLabel(512), '512 MB');
  assert.equal(formatStoragePresetLabel(4096), '4 GB');
  assert.equal(resolveFindingSeverityMeta('danger').tone, 'danger');
  assert.equal(resolveBucketCleanabilityBadge('L1_safe').tone, 'success');
  assert.equal(resolveKeychainMirrorBadge('synced').tone, 'success');
  assert.match(resolveCleanupTierImpactText('L1'), /不影响/);

  for (const opt of L3_CLEANUP_OPTION_SPECS) {
    assert.doesNotMatch(opt.subtitle, /local_reviewed_v2|unknown_residue|AsyncStorage/);
  }
});

test('planDiskCachePruning removes orphan .tmp and duplicate .img first, preserves protected URIs, and LRU-evicts to targetBytes', () => {
  const nowMs = 1_700_000_000_000;
  const files: ScannedFileSummary[] = [
    {
      uri: 'file:///cache/nas-tls-cache/stale.tmp',
      name: 'stale.tmp',
      relativePath: 'nas-tls-cache/stale.tmp',
      bucketId: 'image_cache_tls',
      sizeBytes: 2 * MB,
      modifiedAt: nowMs - 20 * 60 * 1000,
      isOrphanTmp: true,
      isDuplicateLocalImg: false,
    },
    {
      uri: 'file:///cache/nas-tls-cache/fresh.tmp',
      name: 'fresh.tmp',
      relativePath: 'nas-tls-cache/fresh.tmp',
      bucketId: 'image_cache_tls',
      sizeBytes: 1 * MB,
      modifiedAt: nowMs - 2 * 60 * 1000,
      isOrphanTmp: true,
      isDuplicateLocalImg: false,
    },
    {
      uri: 'file:///cache/SDImageCache/dup.img',
      name: 'dup.img',
      relativePath: 'SDImageCache/dup.img',
      bucketId: 'image_cache_engine',
      sizeBytes: 3 * MB,
      modifiedAt: nowMs - 1000,
      isOrphanTmp: false,
      isDuplicateLocalImg: true,
    },
    {
      uri: 'file:///cache/nas-tls-cache/protected-oldest.jpg',
      name: 'protected-oldest.jpg',
      relativePath: 'nas-tls-cache/protected-oldest.jpg',
      bucketId: 'image_cache_tls',
      sizeBytes: 4 * MB,
      modifiedAt: nowMs - 90 * 60 * 1000,
      isOrphanTmp: false,
      isDuplicateLocalImg: false,
    },
    {
      uri: 'file:///cache/nas-tls-cache/old-a.jpg',
      name: 'old-a.jpg',
      relativePath: 'nas-tls-cache/old-a.jpg',
      bucketId: 'image_cache_tls',
      sizeBytes: 4 * MB,
      modifiedAt: nowMs - 80 * 60 * 1000,
      isOrphanTmp: false,
      isDuplicateLocalImg: false,
    },
    {
      uri: 'file:///cache/nas-tls-cache/mid-b.jpg',
      name: 'mid-b.jpg',
      relativePath: 'nas-tls-cache/mid-b.jpg',
      bucketId: 'image_cache_tls',
      sizeBytes: 4 * MB,
      modifiedAt: nowMs - 40 * 60 * 1000,
      isOrphanTmp: false,
      isDuplicateLocalImg: false,
    },
    {
      uri: 'file:///cache/nas-tls-cache/newest-c.jpg',
      name: 'newest-c.jpg',
      relativePath: 'nas-tls-cache/newest-c.jpg',
      bucketId: 'image_cache_tls',
      sizeBytes: 4 * MB,
      modifiedAt: nowMs - 10_000,
      isOrphanTmp: false,
      isDuplicateLocalImg: false,
    },
  ];

  // After removing stale.tmp (2MB) + dup.img (3MB), 17MB remain (1+4+4+4+4).
  // maxBytes = 12MB, targetBytes = 10MB => evict old-a (4MB) + mid-b (4MB) => 9MB remaining.
  const plan = planDiskCachePruning({
    files,
    maxBytes: 12 * MB,
    targetBytes: 10 * MB,
    maxFiles: 20,
    protectedFileUris: ['file:///cache/nas-tls-cache/protected-oldest.jpg'],
    nowMs,
  });

  assert.equal(plan.deletedOrphanTmpCount, 1);
  assert.equal(plan.deletedDuplicateImgCount, 1);
  assert.equal(plan.deletedLruCount, 2);
  assert.equal(plan.skippedProtectedCount, 1);
  assert.equal(plan.projectedRemainingBytes, 9 * MB);
  assert.equal(plan.projectedRemainingFiles, 3);
  assert.deepEqual(plan.toDeleteUris, [
    'file:///cache/nas-tls-cache/stale.tmp',
    'file:///cache/SDImageCache/dup.img',
    'file:///cache/nas-tls-cache/old-a.jpg',
    'file:///cache/nas-tls-cache/mid-b.jpg',
  ]);
  assert.equal(
    plan.toDeleteUris.includes('file:///cache/nas-tls-cache/protected-oldest.jpg'),
    false,
  );
  assert.equal(
    plan.toDeleteUris.includes('file:///cache/nas-tls-cache/fresh.tmp'),
    false,
  );
});

test('evaluateStorageHealthFindings and buildTieredCleanupPlans expose all critical risks and honest L1/L2/L3 estimates', () => {
  const buckets = createEmptyBucketReports();
  buckets.image_cache_tls.bytes = 180 * MB;
  buckets.image_cache_tls.fileCount = 120;
  buckets.image_cache_tls.orphanTmpCount = 2;
  buckets.image_cache_tls.orphanTmpBytes = 4 * MB;

  buckets.image_cache_engine.bytes = 120 * MB;
  buckets.image_cache_engine.fileCount = 90;
  buckets.image_cache_engine.duplicateImgCount = 15;
  buckets.image_cache_engine.duplicateImgBytes = 18 * MB;

  buckets.temp_exports_picker.bytes = 35 * MB;
  buckets.temp_exports_picker.fileCount = 12;

  buckets.diag_logs.bytes = 8 * MB;
  buckets.diag_logs.fileCount = 4;

  buckets.unknown_files.bytes = 512 * 1024;
  buckets.unknown_files.fileCount = 1;

  const asyncStorageKeys = [
    classifyAsyncStorageEntry(
      'andy_tool_photo_cull_syno_pending_v2',
      JSON.stringify({ 'qc:mock:u': { '1': { targetRating: 5 } } }),
    ),
    classifyAsyncStorageEntry(
      'andy_tool_photo_cull_local_reviewed_v2',
      JSON.stringify({ a: 'keep', b: 'keep', c: 'trash' }),
    ),
    classifyAsyncStorageEntry(
      'andy_tool_photo_cull_resume_bookmarks_v1',
      JSON.stringify({ s1: { idx: 50 } }),
    ),
    classifyAsyncStorageEntry('mystery_legacy_key', 'raw-unused'),
    classifyAsyncStorageEntry('andy_tool_photo_cull_camera_presets_v1', '{broken'),
  ];

  const keychainSlots: KeychainSlotReport[] = [
    {
      slotKey: 'andy_nas_server_config_backup_v1',
      title: 'NAS 配置镜像备份',
      present: false,
      bytes: 0,
      maxRecommendedBytes: 2048,
      isBackupMirror: true,
      mirrorSyncStatus: 'missing_mirror',
      summaryText: '缺失镜像',
    },
    {
      slotKey: 'andy_photo_cull_context_backup_v1',
      title: '相册上下文紧凑备份',
      present: true,
      bytes: 1920,
      maxRecommendedBytes: 2048,
      isBackupMirror: true,
      mirrorSyncStatus: 'synced',
      summaryText: '接近 2KB 上限',
    },
  ];

  const evalResult = evaluateStorageHealthFindings({
    deviceTotalBytes: 64 * GB,
    deviceAvailableBytes: 800 * MB,
    policy: { maxImageCacheMb: 256, autoEnforceOnBackground: true, updatedAt: 1 },
    totalImageCacheBytes: 300 * MB,
    totalImageCacheFiles: 210,
    unsyncedDraftCount: 1,
    unsyncedDraftBytes: 120,
    faceCacheSummary: {
      exists: true,
      fileBytes: 64 * 1024,
      entryCount: 42,
      maxEntries: 2000,
      maxBytes: 1572864,
      localCount: 12,
      synologyCount: 30,
      corrupt: false,
      oldestUpdatedAt: 1000,
      newestUpdatedAt: 2000,
    },
    buckets,
    asyncStorageKeys,
    keychainSlots,
  });

  const codes = new Set(evalResult.findings.map((f) => f.code));
  assert.ok(codes.has('IMAGE_CACHE_OVER_LIMIT'));
  assert.ok(codes.has('IMAGE_CACHE_ORPHAN_OR_DUPLICATE'));
  assert.ok(codes.has('UNSYNCED_CULL_DRAFTS'));
  assert.ok(codes.has('KEYCHAIN_BACKUP_DRIFT'));
  assert.ok(codes.has('KEYCHAIN_SLOT_NEAR_2KB'));
  assert.ok(codes.has('TEMP_EXPORT_ACCUMULATION'));
  assert.ok(codes.has('ASYNC_STORAGE_CORRUPT_JSON'));
  assert.ok(codes.has('UNKNOWN_STORAGE_RESIDUE'));
  assert.ok(codes.has('DEVICE_DISK_LOW'));
  assert.equal(evalResult.findings[0].severity, 'danger');

  const snapshot: LocalStorageSnapshot = {
    capturedAt: 1,
    scanDurationMs: 12,
    platform: 'ios',
    deviceTotalBytes: 64 * GB,
    deviceAvailableBytes: 800 * MB,
    policy: { maxImageCacheMb: 256, autoEnforceOnBackground: true, updatedAt: 1 },
    totalAppSandboxBytes: 343 * MB + 512 * 1024,
    totalImageCacheBytes: 300 * MB,
    totalImageCacheFiles: 210,
    reclaimableL1Bytes: 335 * MB,
    reclaimableL2Bytes: 343 * MB,
    reclaimableL3Bytes: 343 * MB + 200,
    unsyncedDraftCount: 1,
    unsyncedDraftBytes: 120,
    faceCacheSummary: {
      exists: true,
      fileBytes: 64 * 1024,
      entryCount: 42,
      maxEntries: 2000,
      maxBytes: 1572864,
      localCount: 12,
      synologyCount: 30,
      corrupt: false,
      oldestUpdatedAt: 1000,
      newestUpdatedAt: 2000,
    },
    buckets,
    asyncStorageTotalBytes: 500,
    asyncStorageKeys,
    keychainTotalBytes: 1920,
    keychainSlots,
    findings: evalResult.findings,
    verifiedContracts: evalResult.verifiedContracts,
  };

  const reviewedBytes = asyncStorageKeys[1].bytes;
  const bookmarkBytes = asyncStorageKeys[2].bytes;
  const unknownBytes = asyncStorageKeys[3].bytes;

  const plans = buildTieredCleanupPlans(snapshot, {
    clearLocalReviewedHistory: true,
    clearResumeBookmarksAndRecentScopes: false,
    clearUnknownAsyncKeys: true,
  });
  assert.deepEqual(
    plans.map((p) => p.tier),
    ['prune_quota', 'L1', 'L2', 'L3'],
  );

  const [prunePlan, l1Plan, l2Plan, l3Plan] = plans;
  assert.equal(prunePlan.requiresConfirmation, false);
  assert.ok(prunePlan.estimatedFreedBytes > 0);
  assert.equal(l1Plan.estimatedFreedBytes, 335 * MB);
  assert.equal(l1Plan.requiresConfirmation, false);
  assert.equal(l2Plan.estimatedFreedBytes, 343 * MB);
  assert.equal(l2Plan.requiresConfirmation, true);
  assert.equal(l3Plan.estimatedFreedBytes, 343 * MB + reviewedBytes + unknownBytes);
  assert.ok(l3Plan.estimatedFreedBytes < 343 * MB + reviewedBytes + bookmarkBytes + unknownBytes);
  assert.ok(l3Plan.blockedNote?.includes('1 条待结算/待上云草稿'));
  assert.ok(
    prunePlan.willPreserveLabels.includes('端侧验脸特征索引（配额内保留免重算）'),
  );
  assert.ok(l1Plan.willClearLabels.includes('端侧验脸特征索引缓存'));

  assert.equal(formatBytesHuman(0), '0 B');
  assert.equal(formatBytesHuman(512), '512 B');
  assert.equal(formatBytesHuman(2048), '2.0 KB');
  assert.equal(formatBytesHuman(128 * MB), '128 MB');
  assert.equal(formatBytesHuman(1.5 * GB), '1.50 GB');
});

test('evaluateStorageHealthFindings covers IMAGE_CACHE_NEAR_LIMIT and healthy verifiedContracts', () => {
  const buckets = createEmptyBucketReports();
  buckets.image_cache_tls.bytes = 210 * MB; // 82% of 256MB -> NEAR_LIMIT
  buckets.image_cache_tls.fileCount = 80;

  const nearResult = evaluateStorageHealthFindings({
    deviceTotalBytes: 128 * GB,
    deviceAvailableBytes: 40 * GB,
    policy: { maxImageCacheMb: 256, autoEnforceOnBackground: true, updatedAt: 1 },
    totalImageCacheBytes: 210 * MB,
    totalImageCacheFiles: 80,
    unsyncedDraftCount: 0,
    unsyncedDraftBytes: 0,
    buckets,
    asyncStorageKeys: [
      classifyAsyncStorageEntry(STORAGE_CACHE_POLICY_KEY, JSON.stringify({ maxImageCacheMb: 256 })),
    ],
    keychainSlots: [
      {
        slotKey: 'andy_nas_server_config_backup_v1',
        title: 'NAS 配置镜像备份',
        present: true,
        bytes: 320,
        maxRecommendedBytes: 2048,
        isBackupMirror: true,
        mirrorSyncStatus: 'synced',
        summaryText: '已对齐',
      },
    ],
  });

  assert.deepEqual(
    nearResult.findings.map((f) => f.code),
    ['IMAGE_CACHE_NEAR_LIMIT'],
  );
  assert.equal(nearResult.findings[0].severity, 'warn');
  assert.equal(nearResult.findings[0].recommendedAction, 'prune_quota');
  assert.ok(nearResult.verifiedContracts.length >= 7);
  assert.ok(nearResult.verifiedContracts.includes('端侧验脸特征索引结构健康且容量受控'));
});

test('evaluateStorageHealthFindings flags FACE_CACHE_CORRUPT_OR_OVERSIZED on corrupt, orphan .tmp, or oversized index', () => {
  const baseInput = {
    deviceTotalBytes: 128 * GB,
    deviceAvailableBytes: 40 * GB,
    policy: { maxImageCacheMb: 256, autoEnforceOnBackground: true, updatedAt: 1 },
    totalImageCacheBytes: 10 * MB,
    totalImageCacheFiles: 20,
    unsyncedDraftCount: 0,
    unsyncedDraftBytes: 0,
    asyncStorageKeys: [],
    keychainSlots: [],
  };

  // Case 1: corrupt summary
  const corruptBuckets = createEmptyBucketReports();
  const corruptResult = evaluateStorageHealthFindings({
    ...baseInput,
    buckets: corruptBuckets,
    faceCacheSummary: {
      exists: true,
      fileBytes: 1024,
      entryCount: 0,
      maxEntries: 2000,
      maxBytes: 1572864,
      localCount: 0,
      synologyCount: 0,
      corrupt: true,
      oldestUpdatedAt: null,
      newestUpdatedAt: null,
    },
  });
  const corruptFinding = corruptResult.findings.find(
    (f) => f.code === 'FACE_CACHE_CORRUPT_OR_OVERSIZED',
  );
  assert.ok(corruptFinding);
  assert.equal(corruptFinding.severity, 'warn');
  assert.equal(corruptFinding.recommendedAction, 'clear_face_cache');
  assert.equal(corruptFinding.recommendedActionLabel, '重建验脸索引缓存');

  // Case 2: orphan .tmp inside face_detect_cache bucket
  const orphanBuckets = createEmptyBucketReports();
  orphanBuckets.face_detect_cache.bytes = 4096;
  orphanBuckets.face_detect_cache.fileCount = 2;
  orphanBuckets.face_detect_cache.orphanTmpCount = 1;
  orphanBuckets.face_detect_cache.orphanTmpBytes = 2048;
  const orphanResult = evaluateStorageHealthFindings({
    ...baseInput,
    buckets: orphanBuckets,
  });
  assert.ok(
    orphanResult.findings.some((f) => f.code === 'FACE_CACHE_CORRUPT_OR_OVERSIZED'),
  );

  // Case 3: oversized fileBytes
  const oversizedBuckets = createEmptyBucketReports();
  const oversizedResult = evaluateStorageHealthFindings({
    ...baseInput,
    buckets: oversizedBuckets,
    faceCacheSummary: {
      exists: true,
      fileBytes: 2 * MB,
      entryCount: 2000,
      maxEntries: 2000,
      maxBytes: 1572864,
      localCount: 1000,
      synologyCount: 1000,
      corrupt: false,
      oldestUpdatedAt: 1000,
      newestUpdatedAt: 2000,
    },
  });
  assert.ok(
    oversizedResult.findings.some((f) => f.code === 'FACE_CACHE_CORRUPT_OR_OVERSIZED'),
  );

  // Case 4: healthy verifiedContract
  const healthyBuckets = createEmptyBucketReports();
  healthyBuckets.face_detect_cache.bytes = 32 * 1024;
  healthyBuckets.face_detect_cache.fileCount = 1;
  const healthyResult = evaluateStorageHealthFindings({
    ...baseInput,
    buckets: healthyBuckets,
    faceCacheSummary: {
      exists: true,
      fileBytes: 32 * 1024,
      entryCount: 25,
      maxEntries: 2000,
      maxBytes: 1572864,
      localCount: 10,
      synologyCount: 15,
      corrupt: false,
      oldestUpdatedAt: 1000,
      newestUpdatedAt: 2000,
    },
  });
  assert.equal(
    healthyResult.findings.some((f) => f.code === 'FACE_CACHE_CORRUPT_OR_OVERSIZED'),
    false,
  );
  assert.ok(
    healthyResult.verifiedContracts.includes('端侧验脸特征索引结构健康且容量受控'),
  );
});
