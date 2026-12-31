import assert from 'node:assert/strict';
import test from 'node:test';
import {
  COMPACT_CULL_CONTEXT_BACKUP_V1_KEY,
  DEFAULT_PHOTO_CULL_PREFS,
  PREFS_V1_KEY,
  RESUME_BOOKMARKS_V1_KEY,
  buildCompactCullContextBackup,
  getUtf8ByteLength,
  hydratePhotoCullStorage,
  mergeHydratedWithCompactBackup,
  parseCompactCullContextBackup,
  resolvePostLoginNasScope,
  sanitizeResumeBookmarksMap,
  type StorageLike,
} from '../src/lib/photo-cull/cullPersistence.ts';
import type {
  CameraReviewPreset,
  CullResumeBookmark,
  PhotoCullPrefs,
  RecentNasScopeEntry,
} from '../src/lib/photo-cull/types.ts';

function createMemoryStorage(initial: Record<string, string> = {}): StorageLike {
  const store = new Map<string, string>(Object.entries(initial));
  return {
    async getItem(key: string) {
      return store.get(key) ?? null;
    },
    async setItem(key: string, value: string) {
      store.set(key, value);
    },
    async removeItem(key: string) {
      store.delete(key);
    },
  };
}

function makeBookmark(
  idx: number,
  overrides: Partial<CullResumeBookmark> = {},
): CullResumeBookmark {
  return {
    scopeKey: `syno:qc:demo.quickconnect.to:alice:shared:album:${idx}:unrated:nas_folder:all:newest`,
    title: `Mock Album #${idx}`,
    source: 'synology',
    anchorAssetId: `syno:shared:${1000 + idx}`,
    anchorCreatedAt: 1700000000 + idx * 60,
    currentIndex: idx,
    totalAtSave: 200,
    loadedOffset: 100 + idx * 10,
    windowStartOffset: 60 + idx * 5,
    rawAnchorOffset: 80 + idx * 6,
    knownTotalCount: 2500 + idx,
    sessionSkippedIds: ['skip-a', 'skip-b', 'skip-c'],
    updatedAt: 1700001000 + idx * 100,
    ...overrides,
  };
}

function makeScope(idx: number): RecentNasScopeEntry {
  return {
    key: `album:shared:${idx}`,
    label: `mock-album-${idx}-with-descriptive-label`,
    space: idx % 2 === 0 ? 'shared' : 'personal',
    browseMode: 'album',
    album: { id: 100 + idx, name: `mock-album-${idx}`, itemCount: 120 + idx },
    updatedAt: 1700002000 + idx * 100,
  };
}

function makePreset(idx: number, pinned = false): CameraReviewPreset {
  return {
    id: `preset-${idx}`,
    name: `Mock Camera Preset #${idx}`,
    space: idx % 2 === 0 ? 'shared' : 'personal',
    folderPath: `/camera/mock-folder-${idx}/raw`,
    enableStemGrouping: true,
    defaultFilter: 'unrated',
    starOnlyGuard: true,
    pinned,
  };
}

test('COMPACT_CULL_CONTEXT_BACKUP_V1_KEY 与默认 autoSyncNasRatings 偏好', async () => {
  assert.equal(COMPACT_CULL_CONTEXT_BACKUP_V1_KEY, 'andy_photo_cull_context_backup_v1');
  assert.equal(DEFAULT_PHOTO_CULL_PREFS.autoSyncNasRatings, true);

  const emptyHydrated = await hydratePhotoCullStorage(createMemoryStorage());
  assert.equal(emptyHydrated.prefs.autoSyncNasRatings, true);

  const disabledHydrated = await hydratePhotoCullStorage(
    createMemoryStorage({
      [PREFS_V1_KEY]: JSON.stringify({
        gestureMode: 'phoom_up',
        sortOrder: 'oldest',
        autoSyncNasRatings: false,
      }),
    }),
  );
  assert.equal(disabledHydrated.prefs.autoSyncNasRatings, false);
  assert.equal(disabledHydrated.prefs.gestureMode, 'phoom_up');
  assert.equal(disabledHydrated.prefs.sortOrder, 'oldest');
});

test('sanitizeResumeBookmarksMap 清洗并保留稀疏窗口游标字段', () => {
  const sanitized = sanitizeResumeBookmarksMap({
    valid: makeBookmark(1, {
      windowStartOffset: 120.8,
      rawAnchorOffset: 145.2,
      knownTotalCount: 9800.9,
    }),
    zeroValues: makeBookmark(2, {
      windowStartOffset: 0,
      rawAnchorOffset: 0,
      knownTotalCount: 0,
    }),
    invalidValues: {
      ...makeBookmark(3),
      windowStartOffset: -5,
      rawAnchorOffset: Number.NaN,
      knownTotalCount: '500',
    },
    infinityValues: {
      ...makeBookmark(4),
      windowStartOffset: Number.POSITIVE_INFINITY,
      rawAnchorOffset: -1,
      knownTotalCount: Number.NEGATIVE_INFINITY,
    },
  });

  assert.equal(sanitized.valid.windowStartOffset, 120);
  assert.equal(sanitized.valid.rawAnchorOffset, 145);
  assert.equal(sanitized.valid.knownTotalCount, 9800);

  assert.equal(sanitized.zeroValues.windowStartOffset, 0);
  assert.equal(sanitized.zeroValues.rawAnchorOffset, 0);
  assert.equal(sanitized.zeroValues.knownTotalCount, 0);

  assert.equal('windowStartOffset' in sanitized.invalidValues, false);
  assert.equal('rawAnchorOffset' in sanitized.invalidValues, false);
  assert.equal('knownTotalCount' in sanitized.invalidValues, false);

  assert.equal('windowStartOffset' in sanitized.infinityValues, false);
  assert.equal('rawAnchorOffset' in sanitized.infinityValues, false);
  assert.equal('knownTotalCount' in sanitized.infinityValues, false);
});

test('buildCompactCullContextBackup 限制字节 <= 1800 并优先保留 lastSession 与最新书签', () => {
  const prefs: PhotoCullPrefs = {
    gestureMode: 'phoom_up',
    sortOrder: 'oldest',
    activePresetId: 'preset-pinned',
    nasSpace: 'personal',
    autoSyncNasRatings: false,
    lastSession: {
      source: 'synology',
      scope: 'nas_folder',
      monthKey: '2026-08',
      nasSpace: 'personal',
      nasBrowseMode: 'album',
      nasAlbum: { id: 42, name: 'album #42', itemCount: 320 },
      nasRatingFilter: 'one_star',
      activePresetId: null,
    },
  };

  const bookmarks: Record<string, CullResumeBookmark> = {};
  for (let i = 1; i <= 12; i += 1) {
    const bm = makeBookmark(i, {
      title: `超长测试相册标题_第${i}期_${'A'.repeat(24)}`,
      sessionSkippedIds: ['s1', 's2', 's3', 's4'],
    });
    bookmarks[bm.scopeKey] = bm;
  }
  const scopes = Array.from({ length: 8 }, (_, idx) => makeScope(idx + 1));
  const presets = [
    makePreset(1, true),
    makePreset(2, false),
    makePreset(3, false),
    makePreset(4, false),
    makePreset(5, false),
  ];

  const raw = buildCompactCullContextBackup({
    prefs,
    recentNasScopes: scopes,
    resumeBookmarks: bookmarks,
    cameraPresets: presets,
  });

  const byteLen = getUtf8ByteLength(raw);
  assert.ok(byteLen <= 1800, `Expected <= 1800 bytes, got ${byteLen}`);

  const parsed = parseCompactCullContextBackup(raw);
  assert.ok(parsed);
  assert.equal(parsed.v, 1);
  assert.equal(parsed.prefs.lastSession?.source, 'synology');
  assert.equal(parsed.prefs.lastSession?.scope, 'nas_folder');
  assert.equal(parsed.prefs.lastSession?.monthKey, '2026-08');
  assert.equal(parsed.prefs.lastSession?.nasSpace, 'personal');
  assert.equal(parsed.prefs.lastSession?.nasBrowseMode, 'album');
  assert.equal(parsed.prefs.lastSession?.nasAlbum?.id, 42);
  assert.equal(parsed.prefs.lastSession?.nasAlbum?.name, 'album #42');
  assert.equal(parsed.prefs.lastSession?.nasAlbum?.itemCount, 320);
  assert.equal(parsed.prefs.lastSession?.nasRatingFilter, 'one_star');
  assert.equal(parsed.prefs.lastSession?.activePresetId, null);
  assert.equal(parsed.prefs.autoSyncNasRatings, false);
  assert.equal(parsed.prefs.sortOrder, 'oldest');
  assert.ok(parsed.recentNasScopes.length <= 4);
  assert.ok(parsed.cameraPresets.length <= 4);

  const parsedBookmarks = Object.values(parsed.resumeBookmarks);
  assert.ok(parsedBookmarks.length >= 1, '应至少保留最新 1 条书签');
  assert.ok(parsedBookmarks.length <= 6);
  const newestExpected = makeBookmark(12);
  assert.ok(parsed.resumeBookmarks[newestExpected.scopeKey], '应保留 updatedAt 最新的书签');
  for (const bm of parsedBookmarks) {
    assert.deepEqual(bm.sessionSkippedIds, []);
  }

  // 更严格 maxBytes 下仍能逐级裁减到 <= maxBytes 并保留 lastSession
  const tightRaw = buildCompactCullContextBackup({
    prefs,
    recentNasScopes: scopes,
    resumeBookmarks: bookmarks,
    cameraPresets: presets,
    maxBytes: 700,
  });
  assert.ok(getUtf8ByteLength(tightRaw) <= 700);
  const tightParsed = parseCompactCullContextBackup(tightRaw);
  assert.ok(tightParsed);
  assert.equal(tightParsed.prefs.lastSession?.source, 'synology');
  assert.equal(tightParsed.prefs.lastSession?.nasAlbum?.id, 42);
  assert.equal(tightParsed.prefs.lastSession?.monthKey, '2026-08');
  assert.equal(Object.keys(tightParsed.resumeBookmarks).length, 0);
  assert.equal(tightParsed.recentNasScopes.length, 0);
  assert.equal(tightParsed.cameraPresets.length, 0);
});

test('parseCompactCullContextBackup 拒绝无效 JSON 与错误版本号', () => {
  assert.equal(parseCompactCullContextBackup(null), null);
  assert.equal(parseCompactCullContextBackup(undefined), null);
  assert.equal(parseCompactCullContextBackup(''), null);
  assert.equal(parseCompactCullContextBackup('{broken'), null);
  assert.equal(parseCompactCullContextBackup(JSON.stringify({ v: 2 })), null);
});

test('mergeHydratedWithCompactBackup 在 AsyncStorage 清空后完整自愈并尊重更新时间戳', async () => {
  const backupBookmarkOlder = makeBookmark(1, {
    scopeKey: 's:a1',
    title: 'Album 1',
    updatedAt: 1000,
    currentIndex: 10,
  });
  const backupBookmarkNewer = makeBookmark(2, {
    scopeKey: 's:a2',
    title: 'Album 2',
    updatedAt: 5000,
    currentIndex: 25,
  });
  const backupBookmarkMissing = makeBookmark(3, {
    scopeKey: 's:a3',
    title: 'Album 3',
    updatedAt: 3000,
    currentIndex: 15,
  });

  const backupRaw = buildCompactCullContextBackup({
    prefs: {
      gestureMode: 'phoom_up',
      sortOrder: 'oldest',
      activePresetId: 'preset-1',
      nasSpace: 'personal',
      autoSyncNasRatings: false,
      lastSession: {
        source: 'synology',
        scope: 'nas_folder',
        monthKey: '2026-06',
        nasSpace: 'personal',
        nasBrowseMode: 'folder',
        nasFolder: { id: 9, path: '/photo/mock-camera' },
        nasAlbum: null,
        nasRatingFilter: 'all',
        activePresetId: 'preset-1',
      },
    },
    recentNasScopes: [makeScope(1), makeScope(2)],
    resumeBookmarks: {
      [backupBookmarkOlder.scopeKey]: backupBookmarkOlder,
      [backupBookmarkNewer.scopeKey]: backupBookmarkNewer,
      [backupBookmarkMissing.scopeKey]: backupBookmarkMissing,
    },
    cameraPresets: [makePreset(1, true), makePreset(2, false)],
    // 本用例专门验证 mergeHydratedWithCompactBackup 合并 3 条书签 + 2 个范围 + 2 个预设的完整语义
    maxBytes: 2400,
  });
  assert.ok(getUtf8ByteLength(backupRaw) <= 2400);
  const backup = parseCompactCullContextBackup(backupRaw);
  assert.ok(backup);

  // 场景 1: AsyncStorage 完全丢失
  const emptyHydrated = await hydratePhotoCullStorage(createMemoryStorage());
  const fullRestore = mergeHydratedWithCompactBackup(emptyHydrated, backup);
  assert.equal(fullRestore.restoredFromBackup, true);
  assert.equal(fullRestore.merged.prefs.gestureMode, 'phoom_up');
  assert.equal(fullRestore.merged.prefs.sortOrder, 'oldest');
  assert.equal(fullRestore.merged.prefs.activePresetId, 'preset-1');
  assert.equal(fullRestore.merged.prefs.nasSpace, 'personal');
  assert.equal(fullRestore.merged.prefs.autoSyncNasRatings, false);
  assert.equal(fullRestore.merged.prefs.lastSession?.nasFolder?.path, '/photo/mock-camera');
  assert.equal(fullRestore.merged.cameraPresets.length, 2);
  assert.equal(fullRestore.merged.recentNasScopes.length, 2);
  assert.equal(Object.keys(fullRestore.merged.resumeBookmarks).length, 3);

  // 场景 2: AsyncStorage 存在部分较新数据，保留较新书签的 sessionSkippedIds 并仅补全缺失/较旧项
  const localNewer = makeBookmark(1, {
    scopeKey: 's:a1',
    title: 'Album 1',
    updatedAt: 2000,
    currentIndex: 18,
    sessionSkippedIds: ['keep-me-skip'],
  });
  const localOlder = makeBookmark(2, {
    scopeKey: 's:a2',
    title: 'Album 2',
    updatedAt: 4000,
    currentIndex: 20,
    sessionSkippedIds: ['old-skip'],
  });
  const partialHydrated = await hydratePhotoCullStorage(
    createMemoryStorage({
      [PREFS_V1_KEY]: JSON.stringify({
        gestureMode: 'four_way',
        sortOrder: 'newest',
        lastSession: {
          source: 'synology',
          scope: 'nas_folder',
          nasSpace: 'shared',
          nasBrowseMode: 'timeline',
          nasRatingFilter: 'unrated',
        },
      }),
      [RESUME_BOOKMARKS_V1_KEY]: JSON.stringify({
        [localNewer.scopeKey]: localNewer,
        [localOlder.scopeKey]: localOlder,
      }),
    }),
  );
  const partialMerge = mergeHydratedWithCompactBackup(partialHydrated, backup);
  assert.equal(partialMerge.restoredFromBackup, true);
  // prefs.lastSession 已存在，不被备份覆盖
  assert.equal(partialMerge.merged.prefs.nasSpace, 'shared');
  assert.equal(partialMerge.merged.prefs.sortOrder, 'newest');
  // localNewer 更新时间更大，保留其 currentIndex 和 sessionSkippedIds
  assert.equal(partialMerge.merged.resumeBookmarks[localNewer.scopeKey].currentIndex, 18);
  assert.deepEqual(partialMerge.merged.resumeBookmarks[localNewer.scopeKey].sessionSkippedIds, [
    'keep-me-skip',
  ]);
  // backupBookmarkNewer 更新时间更大，覆盖 localOlder
  assert.equal(partialMerge.merged.resumeBookmarks[localOlder.scopeKey].currentIndex, 25);
  assert.deepEqual(partialMerge.merged.resumeBookmarks[localOlder.scopeKey].sessionSkippedIds, []);
  // 缺失书签被补回
  assert.equal(
    partialMerge.merged.resumeBookmarks[backupBookmarkMissing.scopeKey].currentIndex,
    15,
  );

  // 场景 3: 无备份时原样返回
  const noBackup = mergeHydratedWithCompactBackup(emptyHydrated, null);
  assert.equal(noBackup.restoredFromBackup, false);
  assert.equal(noBackup.merged, emptyHydrated);

  // 场景 4: 备份时间戳不比本地新且无缺失项时不标记 restoredFromBackup
  const equalBookmark = makeBookmark(1, {
    scopeKey: 's:a1',
    title: 'Album 1',
    updatedAt: backupBookmarkOlder.updatedAt,
    sessionSkippedIds: ['stay'],
  });
  const alreadyFresh = await hydratePhotoCullStorage(
    createMemoryStorage({
      [PREFS_V1_KEY]: JSON.stringify(backup.prefs),
      [RESUME_BOOKMARKS_V1_KEY]: JSON.stringify({
        [equalBookmark.scopeKey]: equalBookmark,
        [backupBookmarkNewer.scopeKey]: backupBookmarkNewer,
        [backupBookmarkMissing.scopeKey]: backupBookmarkMissing,
      }),
    }),
  );
  alreadyFresh.cameraPresets = [...backup.cameraPresets];
  alreadyFresh.recentNasScopes = [...backup.recentNasScopes];
  const noChange = mergeHydratedWithCompactBackup(alreadyFresh, backup);
  assert.equal(noChange.restoredFromBackup, false);
  assert.deepEqual(noChange.merged.resumeBookmarks[equalBookmark.scopeKey].sessionSkippedIds, [
    'stay',
  ]);
});

test('resolvePostLoginNasScope 在同服务器重登时保留当前相册/目录/筛选/月份/个人空间', () => {
  const serverKey = 'qc:demo.quickconnect.to:alice';
  const preset = makePreset(7, true);

  // 保留相册 + one_star + 月份 + 个人空间，并将 scope='all' 归一化为 'nas_folder'
  const albumResult = resolvePostLoginNasScope({
    prevServerKey: serverKey,
    nextServerKey: serverKey,
    currentContext: {
      nasSpace: 'personal',
      nasBrowseMode: 'album',
      nasAlbum: { id: 42, name: 'album #42', itemCount: 88 },
      nasRatingFilter: 'one_star',
      scope: 'all',
      monthKey: '2026-07',
    },
    cameraPresets: [preset],
  });
  assert.deepEqual(albumResult, {
    preserved: true,
    space: 'personal',
    browseMode: 'album',
    folder: null,
    album: { id: 42, name: 'album #42', itemCount: 88 },
    ratingFilter: 'one_star',
    activePreset: null,
    scope: 'nas_folder',
    monthKey: '2026-07',
  });

  // 保留目录
  const folderResult = resolvePostLoginNasScope({
    prevServerKey: 'direct:unconfigured:anonymous',
    nextServerKey: serverKey,
    currentContext: {
      nasSpace: 'shared',
      nasBrowseMode: 'folder',
      nasFolder: { id: 12, path: 'camera/mock/' },
      nasRatingFilter: 'unrated',
      scope: 'videos',
    },
  });
  assert.equal(folderResult.preserved, true);
  assert.equal(folderResult.browseMode, 'folder');
  assert.deepEqual(folderResult.folder, { id: 12, path: '/camera/mock' });
  assert.equal(folderResult.scope, 'videos');

  // 预设优先级对齐 space/browseMode/folderPath 并清空 album
  const presetResult = resolvePostLoginNasScope({
    prevServerKey: 'qc:demo.quickconnect.to:anonymous',
    nextServerKey: serverKey,
    currentContext: {
      nasSpace: 'shared',
      nasBrowseMode: 'album',
      nasAlbum: { id: 42, name: 'album #42', itemCount: 10 },
      nasRatingFilter: 'all',
      activePresetId: preset.id,
    },
    cameraPresets: [preset],
  });
  assert.equal(presetResult.preserved, true);
  assert.equal(presetResult.activePreset?.id, preset.id);
  assert.equal(presetResult.space, preset.space);
  assert.equal(presetResult.browseMode, 'folder');
  assert.deepEqual(presetResult.folder, { path: preset.folderPath });
  assert.equal(presetResult.album, null);
  assert.equal(presetResult.ratingFilter, 'all');
});

test('resolvePostLoginNasScope 冷启动无显式 currentContext 时从 savedLastSession 回退', () => {
  const serverKey = 'qc:demo.quickconnect.to:alice';
  const preset = makePreset(3, false);

  const fallbackResult = resolvePostLoginNasScope({
    prevServerKey: null,
    nextServerKey: serverKey,
    currentContext: {
      nasSpace: 'shared',
      nasBrowseMode: 'timeline',
      nasFolder: null,
      nasAlbum: null,
      nasRatingFilter: 'unrated',
      activePresetId: null,
      scope: 'nas_folder',
      monthKey: null,
    },
    savedLastSession: {
      source: 'synology',
      scope: 'nas_folder',
      monthKey: '2026-05',
      nasSpace: 'shared',
      nasBrowseMode: 'folder',
      nasFolder: { id: 5, path: '/old/path' },
      nasAlbum: null,
      nasRatingFilter: 'all',
      activePresetId: preset.id,
    },
    cameraPresets: [preset],
  });

  assert.equal(fallbackResult.preserved, true);
  assert.equal(fallbackResult.activePreset?.id, preset.id);
  assert.equal(fallbackResult.space, preset.space);
  assert.equal(fallbackResult.browseMode, 'folder');
  assert.deepEqual(fallbackResult.folder, { path: preset.folderPath });
  assert.equal(fallbackResult.ratingFilter, 'all');
  assert.equal(fallbackResult.monthKey, '2026-05');

  // 非 synology 的 savedLastSession 不应被误用
  const localIgnored = resolvePostLoginNasScope({
    prevServerKey: '',
    nextServerKey: serverKey,
    currentContext: {
      nasSpace: 'shared',
      nasBrowseMode: 'timeline',
      nasRatingFilter: 'unrated',
    },
    savedLastSession: {
      source: 'local',
      scope: 'screenshots',
      monthKey: '2026-04',
      nasSpace: 'personal',
      nasBrowseMode: 'album',
      nasAlbum: { id: 9, name: 'mock-album', itemCount: 2 },
      nasRatingFilter: 'all',
    },
  });
  assert.equal(localIgnored.preserved, true);
  assert.equal(localIgnored.space, 'shared');
  assert.equal(localIgnored.browseMode, 'timeline');
  assert.equal(localIgnored.album, null);
  assert.equal(localIgnored.scope, 'nas_folder');
  assert.equal(localIgnored.monthKey, null);
});

test('resolvePostLoginNasScope 切换不同已配置服务器或账号时干净重置', () => {
  const switched = resolvePostLoginNasScope({
    prevServerKey: 'qc:demo.quickconnect.to:alice',
    nextServerKey: 'qc:demo.quickconnect.to:bob',
    currentContext: {
      nasSpace: 'personal',
      nasBrowseMode: 'album',
      nasAlbum: { id: 42, name: 'album #42', itemCount: 55 },
      nasRatingFilter: 'one_star',
      activePresetId: 'preset-1',
      scope: 'videos',
      monthKey: '2026-09',
    },
    savedLastSession: {
      source: 'synology',
      scope: 'bursts',
      nasSpace: 'personal',
      nasBrowseMode: 'folder',
      nasFolder: { id: 3, path: '/private' },
      nasRatingFilter: 'all',
    },
    cameraPresets: [makePreset(1, true)],
  });

  assert.deepEqual(switched, {
    preserved: false,
    space: 'shared',
    browseMode: 'timeline',
    folder: null,
    album: null,
    ratingFilter: 'unrated',
    activePreset: null,
    scope: 'nas_folder',
    monthKey: null,
  });
});
