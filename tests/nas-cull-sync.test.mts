import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createInitialDeckState,
  cullDeckReducer,
} from '../src/lib/photo-cull/cullEngine.ts';
import {
  buildCompactCullContextBackup,
  deleteCameraPresetWithTombstone,
  hydratePhotoCullStorage,
  mergeHydratedWithCompactBackup,
  parseCompactCullContextBackup,
  resolveResumeDeckIndex,
  saveCameraPresetsV1,
  saveCameraPresetTombstonesV1,
  togglePinCameraPreset,
  upsertCameraPreset,
  type StorageLike,
} from '../src/lib/photo-cull/cullPersistence.ts';
import { DECK_LAYOUT_PRESETS } from '../src/lib/photo-cull/deckDisplayModel.ts';
import {
  MAX_SYNC_BOOKMARKS,
  MAX_SYNC_RECENT_SCOPES,
  MAX_SYNC_SESSION_SKIPPED_IDS,
  NAS_SYNC_DEVICES_DIR,
  SYNC_DEVICE_IDENTITY_KEY,
  buildLocalNasDeviceSyncShard,
  buildSyncablePendingNasRatings,
  mergeRemoteDeviceShards,
  parseNasDeviceSyncShard,
  resolveAutoJumpDecision,
  sanitizeSyncDeviceId,
  type NasDeviceSyncShard,
  type SyncableCameraPreset,
} from '../src/lib/photo-cull/nasCullSync.ts';
import type {
  CullAsset,
  CullResumeBookmark,
  CullSessionContext,
  PendingMutation,
  RecentNasScopeEntry,
} from '../src/lib/photo-cull/types.ts';

const SERVER_A = 'qc:demo-nas:alice';

function makeBookmark(overrides: Partial<CullResumeBookmark> = {}): CullResumeBookmark {
  return {
    scopeKey: 'syno:qc:demo-nas:alice:shared:album:7:unrated:nas_folder:all:newest',
    title: 'Shared Album 7',
    source: 'synology',
    anchorAssetId: 'syno:shared:1003',
    anchorCreatedAt: 1700000300,
    currentIndex: 2,
    totalAtSave: 100,
    loadedOffset: 40,
    sessionSkippedIds: ['skip-1', 'skip-2'],
    updatedAt: 1700005000,
    ...overrides,
  };
}

function makePreset(overrides: Partial<SyncableCameraPreset> = {}): SyncableCameraPreset {
  return {
    id: 'preset-a7',
    name: 'Sony A7',
    space: 'shared',
    folderPath: '/Camera/A7',
    enableStemGrouping: true,
    defaultFilter: 'unrated',
    starOnlyGuard: true,
    updatedAt: 1000,
    ...overrides,
  };
}

test('constants and deviceId sanitization match contract', () => {
  assert.equal(SYNC_DEVICE_IDENTITY_KEY, 'andy_sync_device_identity_v1');
  assert.equal(NAS_SYNC_DEVICES_DIR, '/home/.andyphonetool/sync/devices');
  assert.equal(sanitizeSyncDeviceId('iPhone 13 Pro Max / #1'), 'iPhone-13-Pro-Max-1');
  assert.equal(sanitizeSyncDeviceId('   '), 'device-unknown');
});

test('buildLocalNasDeviceSyncShard strips secrets/passphrase, filters local bookmarks, and enforces caps', () => {
  const skippedLong = Array.from({ length: MAX_SYNC_SESSION_SKIPPED_IDS + 120 }, (_, i) => `s-${i}`);
  const synoBookmarks: Record<string, CullResumeBookmark> = {};
  for (let i = 0; i < MAX_SYNC_BOOKMARKS + 6; i += 1) {
    const key = `syno:k:${i}`;
    synoBookmarks[key] = makeBookmark({
      scopeKey: key,
      updatedAt: 1000 + i,
      sessionSkippedIds: i === MAX_SYNC_BOOKMARKS + 5 ? skippedLong : ['x'],
    });
  }
  // Should be excluded because source !== 'synology'
  synoBookmarks['local:all:all:newest'] = makeBookmark({
    scopeKey: 'local:all:all:newest',
    source: 'local',
    updatedAt: 999999,
  });
  synoBookmarks['demo:all:all:newest'] = makeBookmark({
    scopeKey: 'demo:all:all:newest',
    source: 'demo',
    updatedAt: 999999,
  });

  const scopes: RecentNasScopeEntry[] = Array.from({ length: MAX_SYNC_RECENT_SCOPES + 3 }, (_, i) => ({
    key: `album-${i}`,
    label: `Encrypted #${i}`,
    space: 'shared',
    browseMode: 'album',
    folder: null,
    album: {
      id: 100 + i,
      name: `Album ${i}`,
      itemCount: 50,
      passphrase: `super-secret-pass-${i}`,
      shared: true,
    },
    updatedAt: 2000 + i,
  }));

  const lastSession = {
    source: 'synology',
    scope: 'nas_folder',
    nasSpace: 'shared',
    nasBrowseMode: 'album',
    nasFolder: null,
    nasAlbum: {
      id: 108,
      name: 'Locked',
      itemCount: 12,
      passphrase: 'top-secret-session-pass',
    },
    nasRatingFilter: 'unrated',
    activePresetId: null,
    // Inject forbidden fields to verify stripping
    _sid: 'SHOULD_NEVER_LEAK',
    url: 'https://demo.invalid?_sid=NOPE',
    synoPending: { foo: 'bar' },
  } as unknown as CullSessionContext;

  const shard = buildLocalNasDeviceSyncShard({
    deviceId: 'iPhone Test 01',
    deviceLabel: 'iPhone 13 Pro Max',
    serverKey: SERVER_A,
    updatedAt: 5000,
    bookmarks: synoBookmarks,
    cameraPresets: [makePreset()],
    recentNasScopes: scopes,
    lastNasSession: lastSession,
  });

  assert.equal(shard.schemaVersion, 1);
  assert.equal(shard.deviceId, 'iPhone-Test-01');
  assert.equal(shard.bookmarks.length, MAX_SYNC_BOOKMARKS);
  assert.ok(shard.bookmarks.every((b) => b.source === 'synology'));
  // Highest updatedAt kept first and sessionSkippedIds tail capped at 500
  const newestBookmark = shard.bookmarks[0];
  assert.equal(newestBookmark.scopeKey, `syno:k:${MAX_SYNC_BOOKMARKS + 5}`);
  assert.equal(newestBookmark.sessionSkippedIds.length, MAX_SYNC_SESSION_SKIPPED_IDS);
  assert.equal(newestBookmark.sessionSkippedIds[0], 's-120');
  assert.equal(
    newestBookmark.sessionSkippedIds[MAX_SYNC_SESSION_SKIPPED_IDS - 1],
    `s-${MAX_SYNC_SESSION_SKIPPED_IDS + 119}`,
  );

  // Recent scopes capped and passphrases stripped
  assert.equal(shard.recentNasScopes.length, MAX_SYNC_RECENT_SCOPES);
  const jsonText = JSON.stringify(shard);
  assert.equal(jsonText.includes('super-secret-pass'), false);
  assert.equal(jsonText.includes('top-secret-session-pass'), false);
  assert.equal(jsonText.includes('SHOULD_NEVER_LEAK'), false);
  assert.equal(jsonText.includes('synoPending'), false);
  assert.equal(jsonText.includes('demo.invalid'), false);
  assert.equal(shard.lastNasSession?.nasAlbum?.passphrase, undefined);
  assert.equal('passphrase' in (shard.lastNasSession?.nasAlbum ?? {}), false);
  assert.equal(parseNasDeviceSyncShard({ ...shard, schemaVersion: 2 }), null);
});

test('mergeRemoteDeviceShards preserves local album passphrase even when remote scope is newer', () => {
  const localScopes: RecentNasScopeEntry[] = [
    {
      key: 'shared:album:42',
      label: 'Private Album',
      space: 'shared',
      browseMode: 'album',
      folder: null,
      album: {
        id: 42,
        name: 'Private Album',
        itemCount: 80,
        passphrase: 'local-unlocked-passphrase',
      },
      updatedAt: 1000,
    },
  ];

  const remoteShard: NasDeviceSyncShard = buildLocalNasDeviceSyncShard({
    deviceId: 'ipad-1',
    deviceLabel: 'iPad Pro (11-inch)',
    serverKey: SERVER_A,
    updatedAt: 9000,
    bookmarks: [],
    cameraPresets: [],
    recentNasScopes: [
      {
        key: 'shared:album:42',
        label: 'Private Album (Renamed)',
        space: 'shared',
        browseMode: 'album',
        folder: null,
        album: {
          id: 42,
          name: 'Private Album (Renamed)',
          itemCount: 92,
        },
        updatedAt: 8000,
      },
      {
        key: 'shared:folder:/Camera/GR3',
        label: 'GR3',
        space: 'shared',
        browseMode: 'folder',
        folder: { path: '/Camera/GR3/' },
        album: null,
        updatedAt: 7000,
      },
    ],
  });

  const merged = mergeRemoteDeviceShards({
    serverKey: SERVER_A,
    localDeviceId: 'iphone-1',
    localBookmarks: {},
    localCameraPresets: [],
    localRecentNasScopes: localScopes,
    remoteShards: [remoteShard],
  });

  assert.equal(merged.changed.recentNasScopes, true);
  assert.equal(merged.recentNasScopes.length, 2);
  const albumScope = merged.recentNasScopes.find((s) => s.album?.id === 42);
  assert.ok(albumScope);
  assert.equal(albumScope.label, 'Private Album (Renamed)');
  assert.equal(albumScope.album?.itemCount, 92);
  assert.equal(albumScope.album?.passphrase, 'local-unlocked-passphrase');
  const folderScope = merged.recentNasScopes.find((s) => s.browseMode === 'folder');
  assert.equal(folderScope?.folder?.path, '/Camera/GR3');
});

test('mergeRemoteDeviceShards merges multi-device bookmarks by updatedAt and ignores wrong server or self', () => {
  const scopeShared = 'syno:qc:demo-nas:alice:shared:album:7:unrated:nas_folder:all:newest';
  const localOnlyScope = 'local:all:all:newest';
  const localBm = makeBookmark({ scopeKey: scopeShared, currentIndex: 1, updatedAt: 1000 });
  const localNonSyno = makeBookmark({
    scopeKey: localOnlyScope,
    source: 'local',
    currentIndex: 9,
    updatedAt: 500,
  });

  const selfShard = buildLocalNasDeviceSyncShard({
    deviceId: 'iphone-1',
    deviceLabel: 'Self iPhone',
    serverKey: SERVER_A,
    updatedAt: 99999,
    bookmarks: [makeBookmark({ scopeKey: scopeShared, currentIndex: 99, updatedAt: 99999 })],
    cameraPresets: [],
    recentNasScopes: [],
  });

  const otherServerShard = buildLocalNasDeviceSyncShard({
    deviceId: 'ipad-other',
    deviceLabel: 'Other Server iPad',
    serverKey: 'direct:other.example.test:5001:bob',
    updatedAt: 88888,
    bookmarks: [makeBookmark({ scopeKey: scopeShared, currentIndex: 88, updatedAt: 88888 })],
    cameraPresets: [],
    recentNasScopes: [],
  });

  const ipadOldShard = buildLocalNasDeviceSyncShard({
    deviceId: 'ipad-1',
    deviceLabel: 'iPad Old',
    serverKey: SERVER_A,
    updatedAt: 2000,
    bookmarks: [makeBookmark({ scopeKey: scopeShared, currentIndex: 4, updatedAt: 2000 })],
    cameraPresets: [],
    recentNasScopes: [],
  });

  const ipadNewShard = buildLocalNasDeviceSyncShard({
    deviceId: 'ipad-2',
    deviceLabel: 'iPad Pro',
    serverKey: SERVER_A,
    updatedAt: 5000,
    bookmarks: [makeBookmark({ scopeKey: scopeShared, currentIndex: 12, updatedAt: 5000 })],
    cameraPresets: [],
    recentNasScopes: [],
  });

  const merged = mergeRemoteDeviceShards({
    serverKey: SERVER_A,
    localDeviceId: 'iphone-1',
    localBookmarks: {
      [scopeShared]: localBm,
      [localOnlyScope]: localNonSyno,
    },
    localCameraPresets: [],
    localRecentNasScopes: [],
    remoteShards: [selfShard, otherServerShard, ipadOldShard, ipadNewShard],
  });

  assert.equal(merged.changed.bookmarks, true);
  assert.equal(merged.bookmarks[scopeShared].currentIndex, 12);
  assert.equal(merged.bookmarks[localOnlyScope].source, 'local');
  assert.equal(merged.bookmarks[localOnlyScope].currentIndex, 9);
  assert.equal(merged.latestRemoteBookmarksByScope[scopeShared].deviceId, 'ipad-2');
  assert.equal(merged.latestRemoteBookmarksByScope[scopeShared].deviceLabel, 'iPad Pro');
});

test('mergeRemoteDeviceShards applies LWW + tombstone rules for cameraPresets', () => {
  const localPresets: SyncableCameraPreset[] = [
    makePreset({ id: 'keep-local-only', name: 'Local Only', updatedAt: 100 }),
    makePreset({ id: 'edited-remote', name: 'Old Name', updatedAt: 1000 }),
    makePreset({ id: 'deleted-remote', name: 'Soon Gone', updatedAt: 1000 }),
    makePreset({ id: 'resurrected-local', name: 'Revived', updatedAt: 4000 }),
    makePreset({ id: 'local-newer', name: 'Local Wins', updatedAt: 5000 }),
  ];

  const remoteShard = buildLocalNasDeviceSyncShard({
    deviceId: 'ipad-1',
    deviceLabel: 'iPad Pro',
    serverKey: SERVER_A,
    updatedAt: 6000,
    bookmarks: [],
    cameraPresets: [
      makePreset({ id: 'edited-remote', name: 'New Name', updatedAt: 2500, pinned: true }),
      makePreset({ id: 'deleted-remote', name: 'Soon Gone', updatedAt: 1000, deletedAt: 2000 }),
      makePreset({ id: 'resurrected-local', name: 'Old Tombstone', updatedAt: 1000, deletedAt: 2000 }),
      makePreset({ id: 'local-newer', name: 'Remote Loses', updatedAt: 3000 }),
      makePreset({ id: 'added-remote', name: 'Remote Added', updatedAt: 2000 }),
    ],
    recentNasScopes: [],
  });

  const merged = mergeRemoteDeviceShards({
    serverKey: SERVER_A,
    localDeviceId: 'iphone-1',
    localBookmarks: {},
    localCameraPresets: localPresets,
    localRecentNasScopes: [],
    remoteShards: [remoteShard],
  });

  assert.equal(merged.changed.cameraPresets, true);
  const byId = new Map(merged.cameraPresets.map((p) => [p.id, p]));
  assert.equal(byId.get('keep-local-only')?.name, 'Local Only');
  assert.equal(byId.get('edited-remote')?.name, 'New Name');
  assert.equal(byId.get('edited-remote')?.pinned, true);
  assert.equal(byId.has('deleted-remote'), false);
  assert.equal(byId.get('resurrected-local')?.name, 'Revived');
  assert.equal(byId.get('local-newer')?.name, 'Local Wins');
  assert.equal(byId.get('added-remote')?.name, 'Remote Added');
  assert.equal(merged.cameraPresetTombstones.length, 1);
  assert.equal(merged.cameraPresetTombstones[0].id, 'deleted-remote');
  // Pinned preset sorted first
  assert.equal(merged.cameraPresets[0].id, 'edited-remote');
});

test('resolveAutoJumpDecision handles newer/older/equal, anchorAssetId vs anchorCreatedAt fallback, and matches resolveResumeDeckIndex', () => {
  const scopeKey = 'syno:qc:demo-nas:alice:shared:album:7:unrated:nas_folder:all:newest';
  const assets = [
    { id: 'syno:shared:1005', createdAt: 500 },
    { id: 'syno:shared:1004', createdAt: 400 },
    { id: 'syno:shared:1003', createdAt: 300 },
    { id: 'syno:shared:1002', createdAt: 200 },
    { id: 'syno:shared:1001', createdAt: 100 },
  ];

  // 1) Newer remote with exact anchorAssetId match -> auto-jump with previousIndex for undo
  const exactRemote = {
    bookmark: makeBookmark({
      scopeKey,
      anchorAssetId: 'syno:shared:1002',
      anchorCreatedAt: 200,
      currentIndex: 3,
      updatedAt: 5000,
    }),
    deviceId: 'ipad-1',
    deviceLabel: 'iPad Pro',
  };
  const exactJump = resolveAutoJumpDecision({
    scopeKey,
    assets,
    localBookmark: makeBookmark({ scopeKey, updatedAt: 2000 }),
    remoteCandidate: exactRemote,
    currentLocalIndex: 1,
  });
  assert.deepEqual(exactJump, {
    shouldAutoJump: true,
    targetIndex: 3,
    previousIndex: 1,
    deviceLabel: 'iPad Pro',
    remoteUpdatedAt: 5000,
  });
  assert.equal(
    exactJump.shouldAutoJump ? exactJump.targetIndex : -1,
    resolveResumeDeckIndex(assets, exactRemote.bookmark, 'newest'),
  );

  // 2) Missing anchorAssetId -> fallback to adjacent anchorCreatedAt (newest-first: <= 350 -> 1003 at index 2)
  const fallbackRemote = {
    bookmark: makeBookmark({
      scopeKey,
      anchorAssetId: 'syno:shared:9999',
      anchorCreatedAt: 350,
      currentIndex: 0,
      updatedAt: 6000,
    }),
    deviceId: 'ipad-1',
    deviceLabel: 'iPad Pro',
  };
  const fallbackJump = resolveAutoJumpDecision({
    scopeKey,
    assets,
    localBookmark: makeBookmark({ scopeKey, updatedAt: 2000 }),
    remoteCandidate: fallbackRemote,
    currentLocalIndex: 0,
    sortOrder: 'newest',
  });
  assert.deepEqual(fallbackJump, {
    shouldAutoJump: true,
    targetIndex: 2,
    previousIndex: 0,
    deviceLabel: 'iPad Pro',
    remoteUpdatedAt: 6000,
  });
  assert.equal(
    fallbackJump.shouldAutoJump ? fallbackJump.targetIndex : -1,
    resolveResumeDeckIndex(assets, fallbackRemote.bookmark, 'newest'),
  );

  // 3) Older or equal remote -> no jump
  assert.deepEqual(
    resolveAutoJumpDecision({
      scopeKey,
      assets,
      localBookmark: makeBookmark({ scopeKey, updatedAt: 5000 }),
      remoteCandidate: exactRemote,
      currentLocalIndex: 1,
    }),
    { shouldAutoJump: false },
  );
  assert.deepEqual(
    resolveAutoJumpDecision({
      scopeKey,
      assets,
      localBookmark: makeBookmark({ scopeKey, updatedAt: 8000 }),
      remoteCandidate: exactRemote,
      currentLocalIndex: 1,
    }),
    { shouldAutoJump: false },
  );

  // 4) Newer remote resolving to the same index -> no jump
  assert.deepEqual(
    resolveAutoJumpDecision({
      scopeKey,
      assets,
      localBookmark: makeBookmark({ scopeKey, updatedAt: 1000 }),
      remoteCandidate: exactRemote,
      currentLocalIndex: 3,
    }),
    { shouldAutoJump: false },
  );
});

test('0★ sessionSkippedIds cross-device union deduplicates and preserves skips across devices + hot deck merge', () => {
  const scopeKey = 'syno:qc:demo-nas:alice:shared:album:7:unrated:nas_folder:all:newest';

  // Case 1: Remote cursor is newer (T=5000 > T=2000), local skips must NOT be lost
  const localBm = makeBookmark({
    scopeKey,
    currentIndex: 3,
    sessionSkippedIds: ['syno:shared:1', 'syno:shared:2', 'syno:shared:3'],
    updatedAt: 2000,
  });
  const remoteShard = buildLocalNasDeviceSyncShard({
    deviceId: 'ipad-pro',
    deviceLabel: 'iPad Pro',
    serverKey: SERVER_A,
    updatedAt: 5000,
    bookmarks: [
      makeBookmark({
        scopeKey,
        currentIndex: 8,
        sessionSkippedIds: ['syno:shared:2', 'syno:shared:4', 'syno:shared:5'],
        updatedAt: 5000,
      }),
    ],
    cameraPresets: [],
    recentNasScopes: [],
  });

  const merged1 = mergeRemoteDeviceShards({
    serverKey: SERVER_A,
    localDeviceId: 'iphone-13',
    localBookmarks: { [scopeKey]: localBm },
    localCameraPresets: [],
    localRecentNasScopes: [],
    remoteShards: [remoteShard],
  });

  assert.equal(merged1.changed.bookmarks, true);
  assert.equal(merged1.bookmarks[scopeKey].currentIndex, 8);
  assert.deepEqual(merged1.bookmarks[scopeKey].sessionSkippedIds, [
    'syno:shared:1',
    'syno:shared:3',
    'syno:shared:2',
    'syno:shared:4',
    'syno:shared:5',
  ]);

  // Case 2: Local cursor is newer (T=9000 > T=5000), remote unique skips still enrich local bookmark
  const newerLocalBm = makeBookmark({
    scopeKey,
    currentIndex: 12,
    sessionSkippedIds: ['syno:shared:10'],
    updatedAt: 9000,
  });
  const merged2 = mergeRemoteDeviceShards({
    serverKey: SERVER_A,
    localDeviceId: 'iphone-13',
    localBookmarks: { [scopeKey]: newerLocalBm },
    localCameraPresets: [],
    localRecentNasScopes: [],
    remoteShards: [remoteShard],
  });
  assert.equal(merged2.changed.bookmarks, true);
  assert.equal(merged2.bookmarks[scopeKey].currentIndex, 12);
  assert.deepEqual(merged2.bookmarks[scopeKey].sessionSkippedIds, [
    'syno:shared:2',
    'syno:shared:4',
    'syno:shared:5',
    'syno:shared:10',
  ]);

  // Case 3: Active deck APPLY_REMOTE_SYNC_STATE merges skips without overriding already rated items
  const deckAssets: CullAsset[] = [1, 2, 3, 4, 5].map((n) => ({
    id: `syno:shared:${n}`,
    source: 'synology',
    mediaType: 'photo',
    filename: `IMG_${n}.JPG`,
    uri: `https://nas.example.test/${n}`,
    width: 100,
    height: 100,
    createdAt: n * 100,
    fileSize: 1024,
    synologyItemIds: [n],
    rating: 0,
  }));
  const initialDeck = createInitialDeckState(
    deckAssets,
    { 'syno:shared:4': 'favorite' },
    {},
    ['syno:shared:1'],
    0,
  );
  const syncedDeck = cullDeckReducer(initialDeck, {
    type: 'APPLY_REMOTE_SYNC_STATE',
    mergedSessionSkippedIds: merged1.bookmarks[scopeKey].sessionSkippedIds,
  });
  // syno:shared:4 already rated favorite locally, so excluded from sessionSkippedIds
  assert.deepEqual(syncedDeck.sessionSkippedIds, [
    'syno:shared:1',
    'syno:shared:3',
    'syno:shared:2',
    'syno:shared:5',
  ]);
});

test('pendingNasRatings strips _sid/passphrase URIs completely and resolves LWW + clearedAt tombstones', () => {
  const dirtyAsset: CullAsset = {
    id: 'syno:personal:8801',
    source: 'synology',
    mediaType: 'photo',
    filename: 'PRIVATE_FAMILY.JPG',
    uri: 'https://nas.example.test:5001/webapi/entry.cgi?_sid=TOP_SECRET_SID_TOKEN&passphrase=ALBUM_SECRET_PASSPHRASE',
    thumbUri: 'https://nas.example.test:5001/thumb?_sid=TOP_SECRET_SID_TOKEN&passphrase=ALBUM_SECRET_PASSPHRASE',
    previewUri: 'https://nas.example.test:5001/prev?_sid=TOP_SECRET_SID_TOKEN',
    width: 4000,
    height: 3000,
    createdAt: 1700000000,
    fileSize: 5_000_000,
    synologyItemIds: [8801, 8802],
    rating: 0,
  };
  const pendingMap: Record<string, PendingMutation> = {
    [dirtyAsset.id]: {
      assetId: dirtyAsset.id,
      asset: dirtyAsset,
      decision: 'favorite',
      starRating: 5,
      createdAt: 3000,
    },
    'syno:shared:9901': {
      assetId: 'syno:shared:9901',
      asset: {
        ...dirtyAsset,
        id: 'syno:shared:9901',
        synologyItemIds: [9901],
      },
      decision: 'trash',
      starRating: 1,
      createdAt: 2000,
    },
  };

  const extracted = buildSyncablePendingNasRatings(pendingMap);
  const shard = buildLocalNasDeviceSyncShard({
    deviceId: 'iphone-13',
    deviceLabel: 'Andy iPhone13',
    serverKey: SERVER_A,
    updatedAt: 4000,
    bookmarks: [],
    cameraPresets: [],
    recentNasScopes: [],
    pendingNasRatings: extracted,
  });

  const serialized = JSON.stringify(shard);
  assert.equal(serialized.includes('TOP_SECRET_SID_TOKEN'), false);
  assert.equal(serialized.includes('ALBUM_SECRET_PASSPHRASE'), false);
  assert.equal(serialized.includes('PRIVATE_FAMILY.JPG'), false);
  assert.equal(serialized.includes('nas.example.test'), false);
  assert.equal(shard.pendingNasRatings?.length, 2);
  assert.deepEqual(shard.pendingNasRatings?.[0], {
    assetId: 'syno:personal:8801',
    space: 'personal',
    itemIds: [8801, 8802],
    decision: 'favorite',
    rating: 5,
    updatedAt: 3000,
  });

  // Remote iPad already flushed syno:shared:9901 at T=3500 (tombstone clearedAt=3500)
  // and added a new offline 3-star draft syno:shared:9902 at T=3600
  const ipadShard = buildLocalNasDeviceSyncShard({
    deviceId: 'ipad-1',
    deviceLabel: 'changzuozhen的iPad',
    serverKey: SERVER_A,
    updatedAt: 4500,
    bookmarks: [],
    cameraPresets: [],
    recentNasScopes: [],
    pendingNasRatings: [
      {
        assetId: 'syno:shared:9901',
        space: 'shared',
        itemIds: [9901],
        decision: 'trash',
        rating: 1,
        updatedAt: 2000,
        clearedAt: 3500,
      },
      {
        assetId: 'syno:shared:9902',
        space: 'shared',
        itemIds: [9902],
        decision: 'keep',
        rating: 3,
        updatedAt: 3600,
      },
    ],
  });

  const merged = mergeRemoteDeviceShards({
    serverKey: SERVER_A,
    localDeviceId: 'iphone-13',
    localBookmarks: {},
    localCameraPresets: [],
    localRecentNasScopes: [],
    localPendingNasRatings: extracted,
    remoteShards: [ipadShard],
  });

  assert.equal(merged.changed.pendingNasRatings, true);
  assert.equal(merged.changed.pendingNasRatingTombstones, true);
  // 9901 cleared by remote tombstone, 8801 kept, 9902 added from remote
  assert.equal('syno:shared:9901' in merged.pendingNasRatings, false);
  assert.equal(merged.pendingNasRatingTombstones['syno:shared:9901']?.clearedAt, 3500);
  assert.equal(merged.pendingNasRatings['syno:personal:8801']?.rating, 5);
  assert.equal(merged.pendingNasRatings['syno:shared:9902']?.rating, 3);
});

test('cameraPresets persistence stamps updatedAt/deletedAt tombstones and prevents resurrection from remote or compact backup', async () => {
  const mem = new Map<string, string>();
  const storage: StorageLike = {
    async getItem(k) {
      return mem.get(k) ?? null;
    },
    async setItem(k, v) {
      mem.set(k, v);
    },
    async removeItem(k) {
      mem.delete(k);
    },
  };

  let presets = upsertCameraPreset(
    [],
    {
      name: 'GR3 Street',
      space: 'shared',
      folderPath: '/Camera/GR3',
      enableStemGrouping: true,
      defaultFilter: 'unrated',
      starOnlyGuard: true,
      pinned: false,
    },
    'preset-gr3',
    1000,
  );
  assert.equal(presets[0].updatedAt, 1000);

  presets = togglePinCameraPreset(presets, 'preset-gr3', 1500);
  assert.equal(presets[0].pinned, true);
  assert.equal(presets[0].updatedAt, 1500);

  // Build old Keychain compact backup before deleting
  const compactJson = buildCompactCullContextBackup({
    prefs: {
      gestureMode: 'four_way',
      sortOrder: 'newest',
      activePresetId: null,
      nasSpace: 'shared',
      autoSyncNasRatings: true,
    },
    recentNasScopes: [],
    resumeBookmarks: {},
    cameraPresets: presets,
  });

  // Delete preset locally -> generates tombstone with deletedAt=2000
  const deleted = deleteCameraPresetWithTombstone(presets, [], 'preset-gr3', 2000);
  assert.equal(deleted.presets.length, 0);
  assert.equal(deleted.tombstones.length, 1);
  assert.equal(deleted.tombstones[0].deletedAt, 2000);

  await saveCameraPresetsV1(storage, deleted.presets);
  await saveCameraPresetTombstonesV1(storage, deleted.tombstones);

  const hydrated = await hydratePhotoCullStorage(storage);
  assert.equal(hydrated.cameraPresets.length, 0);
  assert.equal(hydrated.cameraPresetTombstones?.length, 1);

  // Compact backup must NOT resurrect tombstoned preset
  const backup = parseCompactCullContextBackup(compactJson);
  const healed = mergeHydratedWithCompactBackup(hydrated, backup);
  assert.equal(healed.merged.cameraPresets.length, 0);

  // Stale remote shard with updatedAt=1500 must NOT resurrect deletedAt=2000 tombstone
  const staleRemote = buildLocalNasDeviceSyncShard({
    deviceId: 'ipad-1',
    deviceLabel: 'iPad',
    serverKey: SERVER_A,
    updatedAt: 2500,
    bookmarks: [],
    cameraPresets: [makePreset({ id: 'preset-gr3', updatedAt: 1500 })],
    recentNasScopes: [],
  });
  const merged = mergeRemoteDeviceShards({
    serverKey: SERVER_A,
    localDeviceId: 'iphone-1',
    localBookmarks: {},
    localCameraPresets: [
      ...hydrated.cameraPresets,
      ...(hydrated.cameraPresetTombstones ?? []),
    ],
    localRecentNasScopes: [],
    remoteShards: [staleRemote],
  });
  assert.equal(merged.cameraPresets.length, 0);
  assert.equal(merged.cameraPresetTombstones.length, 1);
  assert.equal(merged.cameraPresetTombstones[0].id, 'preset-gr3');
});

test('versioned preferences LWW syncs global/tool configs while isolating phone vs tablet DeckDisplayConfig slots', () => {
  const iphoneShard = buildLocalNasDeviceSyncShard({
    deviceId: 'andy-iphone13',
    deviceLabel: 'Andy iPhone13',
    formFactorSlot: 'phone',
    serverKey: SERVER_A,
    updatedAt: 9000,
    bookmarks: [],
    cameraPresets: [],
    recentNasScopes: [],
    preferences: {
      photoCullPrefs: {
        value: {
          gestureMode: 'phoom_up',
          sortOrder: 'oldest',
          activePresetId: null,
          nasSpace: 'personal',
          autoSyncNasRatings: true,
        },
        updatedAt: 9000,
      },
      capsules: {
        value: [
          {
            id: 'cap-travel',
            label: '旅行精选',
            icon: 'airplane',
            actionKind: 'album',
            targetAlbumName: '旅行精选',
            decision: 'keep',
            accentColor: '#38BDF8',
          },
        ],
        updatedAt: 9000,
      },
      toolHubPinnedIds: {
        value: ['photo-cull', 'net-speed'],
        updatedAt: 9000,
      },
      netSpeedOverlay: {
        value: {
          style: 'minimal',
          unitMode: 'bit',
          intervalMs: 500,
          idleFade: false,
          edgeSnap: true,
          mixAudio: true,
        },
        updatedAt: 9000,
      },
      deckDisplayByFormFactor: {
        phone: {
          value: DECK_LAYOUT_PRESETS.immersive,
          updatedAt: 9000,
        },
      },
    },
  });

  // 1) Merge on iPad (tablet slot with existing professional layout at T=8000):
  //    Global prefs update from iPhone (T=9000), but iPad's tablet DeckDisplayConfig stays untouched!
  const ipadMerged = mergeRemoteDeviceShards({
    serverKey: SERVER_A,
    localDeviceId: 'changzuozhen-ipad',
    localFormFactorSlot: 'tablet',
    localBookmarks: {},
    localCameraPresets: [],
    localRecentNasScopes: [],
    localPreferences: {
      toolHubPinnedIds: {
        value: ['device-info'],
        updatedAt: 5000,
      },
      deckDisplayByFormFactor: {
        tablet: {
          value: DECK_LAYOUT_PRESETS.professional,
          updatedAt: 8000,
        },
      },
    },
    remoteShards: [iphoneShard],
  });

  assert.equal(ipadMerged.changed.photoCullPrefs, true);
  assert.equal(ipadMerged.preferences.photoCullPrefs?.value.gestureMode, 'phoom_up');
  assert.equal(ipadMerged.changed.capsules, true);
  assert.equal(ipadMerged.preferences.capsules?.value[0].label, '旅行精选');
  assert.equal(ipadMerged.changed.toolHubPinnedIds, true);
  assert.deepEqual(ipadMerged.preferences.toolHubPinnedIds?.value, ['photo-cull', 'net-speed']);
  assert.equal(ipadMerged.changed.netSpeedOverlay, true);
  assert.equal(ipadMerged.preferences.netSpeedOverlay?.value.style, 'minimal');

  // Phone layout NEVER overwrites tablet slot!
  assert.equal(ipadMerged.changed.deckDisplayForLocalSlot, false);
  assert.equal(ipadMerged.changed.deckDisplaySlotsMeta, true);
  assert.equal(
    ipadMerged.preferences.deckDisplayByFormFactor?.tablet?.value.presetId,
    'professional',
  );
  assert.equal(
    ipadMerged.preferences.deckDisplayByFormFactor?.phone?.value.presetId,
    'immersive',
  );

  // 2) Merge on another phone (localFormFactorSlot: 'phone') -> phone slot DOES apply!
  const secondPhoneMerged = mergeRemoteDeviceShards({
    serverKey: SERVER_A,
    localDeviceId: 'iphone-backup',
    localFormFactorSlot: 'phone',
    localBookmarks: {},
    localCameraPresets: [],
    localRecentNasScopes: [],
    localPreferences: {
      deckDisplayByFormFactor: {
        phone: {
          value: DECK_LAYOUT_PRESETS.balanced,
          updatedAt: 1000,
        },
      },
    },
    remoteShards: [iphoneShard],
  });
  assert.equal(secondPhoneMerged.changed.deckDisplayForLocalSlot, true);
  assert.equal(
    secondPhoneMerged.preferences.deckDisplayByFormFactor?.phone?.value.presetId,
    'immersive',
  );
  assert.equal(
    secondPhoneMerged.preferences.deckDisplayByFormFactor?.phone?.value.hudChromeMode,
    'floating',
  );
  assert.equal(
    secondPhoneMerged.preferences.deckDisplayByFormFactor?.phone?.value.filmstripLandscapePolicy,
    'slack_auto',
  );
  assert.equal(
    secondPhoneMerged.preferences.deckDisplayByFormFactor?.phone?.value.showTopModeChip,
    false,
  );
  assert.equal(
    secondPhoneMerged.preferences.deckDisplayByFormFactor?.phone?.value.showUndoChip,
    false,
  );

  // 3) Legacy payload missing hudChromeMode & new fields defaults cleanly, while explicit 'docked' remains supported as 'custom'
  const {
    hudChromeMode: _omitProfHud,
    filmstripOrientation: _omitOri,
    filmstripLandscapePolicy: _omitPol,
    showProgressLine: _omitPl,
    showTopProgressChip: _omitTpc,
    showTopModeChip: _omitTmc,
    showZoomLockBadge: _omitZlb,
    showZoomMinimap: _omitZmm,
    showUndoChip: _omitUc,
    hudAutoFadeOnInteract: _omitFade,
    ...legacyProf
  } = DECK_LAYOUT_PRESETS.professional;
  const legacyParsed = parseNasDeviceSyncShard({
    schemaVersion: 1,
    deviceId: 'legacy-ipad',
    deviceLabel: 'Legacy iPad',
    serverKey: SERVER_A,
    updatedAt: 9500,
    bookmarks: [],
    cameraPresets: [],
    recentNasScopes: [],
    lastNasSession: null,
    preferences: {
      deckDisplayByFormFactor: {
        tablet: {
          value: legacyProf,
          updatedAt: 9500,
        },
      },
    },
  });
  const legacyTablet = legacyParsed?.preferences?.deckDisplayByFormFactor?.tablet?.value;
  assert.equal(legacyTablet?.hudChromeMode, 'floating');
  assert.equal(legacyTablet?.filmstripOrientation, 'auto');
  assert.equal(legacyTablet?.filmstripLandscapePolicy, 'always_vertical');
  assert.equal(legacyTablet?.showProgressLine, true);
  assert.equal(legacyTablet?.showTopProgressChip, true);
  assert.equal(legacyTablet?.showTopModeChip, true);
  assert.equal(legacyTablet?.showZoomLockBadge, true);
  assert.equal(legacyTablet?.showZoomMinimap, true);
  assert.equal(legacyTablet?.showUndoChip, true);
  assert.equal(legacyTablet?.hudAutoFadeOnInteract, true);
  assert.equal(legacyTablet?.presetId, 'professional');
  assert.equal(
    ipadMerged.preferences.deckDisplayByFormFactor?.tablet?.value.hudChromeMode,
    'floating',
  );
  assert.equal(
    ipadMerged.preferences.deckDisplayByFormFactor?.tablet?.value.stageWidthMode,
    'full',
  );
  assert.equal(
    ipadMerged.preferences.deckDisplayByFormFactor?.tablet?.value.floatOverlaysInStage,
    true,
  );
  assert.equal(
    ipadMerged.preferences.deckDisplayByFormFactor?.tablet?.value.presetId,
    'professional',
  );

  // Explicit legacy docked payload preserves docked mode and detects 'custom'
  const legacyDockedParsed = parseNasDeviceSyncShard({
    schemaVersion: 1,
    deviceId: 'legacy-docked-ipad',
    deviceLabel: 'Legacy Docked iPad',
    serverKey: SERVER_A,
    updatedAt: 9600,
    bookmarks: [],
    cameraPresets: [],
    recentNasScopes: [],
    lastNasSession: null,
    preferences: {
      deckDisplayByFormFactor: {
        tablet: {
          value: {
            ...DECK_LAYOUT_PRESETS.professional,
            hudChromeMode: 'docked',
            stageWidthMode: 'framed',
            floatOverlaysInStage: false,
          },
          updatedAt: 9600,
        },
      },
    },
  });
  const legacyDockedTablet =
    legacyDockedParsed?.preferences?.deckDisplayByFormFactor?.tablet?.value;
  assert.equal(legacyDockedTablet?.hudChromeMode, 'docked');
  assert.equal(legacyDockedTablet?.presetId, 'custom');
});

test('mergeRemoteDeviceShards prefers lastNasSessionUpdatedAt over shard.updatedAt and restores local album passphrase', () => {
  const albumSessionNew: CullSessionContext = {
    source: 'synology',
    scope: 'nas_folder',
    monthKey: null,
    nasSpace: 'personal',
    nasBrowseMode: 'album',
    nasFolder: null,
    nasAlbum: { id: 49, name: 'Mock Album A', itemCount: 120, shared: true },
    nasRatingFilter: 'unrated',
    activePresetId: null,
  };
  const albumSessionOld: CullSessionContext = {
    source: 'synology',
    scope: 'nas_folder',
    monthKey: null,
    nasSpace: 'personal',
    nasBrowseMode: 'album',
    nasFolder: null,
    nasAlbum: { id: 40, name: 'Mock Album B', itemCount: 500 },
    nasRatingFilter: 'all',
    activePresetId: null,
  };

  // Phone switched scope at 5000, pushed shard.updatedAt=5000
  const phoneShard = buildLocalNasDeviceSyncShard({
    deviceId: 'phone-a',
    deviceLabel: 'Phone A',
    formFactorSlot: 'phone',
    serverKey: SERVER_A,
    updatedAt: 5000,
    bookmarks: [],
    cameraPresets: [],
    recentNasScopes: [],
    lastNasSession: albumSessionNew,
    lastNasSessionUpdatedAt: 5000,
  });

  // Tablet last switched scope at 3000, but later pushed a bookmark at 9000 (shard.updatedAt=9000)
  const tabletShard = buildLocalNasDeviceSyncShard({
    deviceId: 'tablet-b',
    deviceLabel: 'Tablet B',
    formFactorSlot: 'tablet',
    serverKey: SERVER_A,
    updatedAt: 9000,
    bookmarks: [],
    cameraPresets: [],
    recentNasScopes: [],
    lastNasSession: albumSessionOld,
    lastNasSessionUpdatedAt: 3000,
  });

  const merged = mergeRemoteDeviceShards({
    serverKey: SERVER_A,
    localDeviceId: 'sim-c',
    localBookmarks: {},
    localCameraPresets: [],
    localRecentNasScopes: [
      {
        key: 'album:personal:49',
        label: 'Mock Album A',
        space: 'personal',
        browseMode: 'album',
        album: {
          id: 49,
          name: 'Mock Album A',
          itemCount: 120,
          shared: true,
          passphrase: 'mock-local-passphrase',
        },
        updatedAt: 1000,
      },
    ],
    remoteShards: [phoneShard, tabletShard],
  });

  assert.equal(merged.latestRemoteNasSession?.deviceId, 'phone-a');
  assert.equal(merged.latestRemoteNasSession?.updatedAt, 5000);
  assert.equal(merged.latestRemoteNasSession?.session.nasAlbum?.id, 49);
  assert.equal(
    merged.latestRemoteNasSession?.session.nasAlbum?.passphrase,
    'mock-local-passphrase',
  );
  // Ensure remote shard itself never leaked passphrase
  assert.equal(phoneShard.lastNasSession?.nasAlbum?.passphrase, undefined);

  // Legacy shard without lastNasSessionUpdatedAt falls back cleanly to shard.updatedAt
  const legacyShard = parseNasDeviceSyncShard({
    schemaVersion: 1,
    deviceId: 'legacy-d',
    deviceLabel: 'Legacy D',
    serverKey: SERVER_A,
    updatedAt: 6500,
    bookmarks: [],
    cameraPresets: [],
    recentNasScopes: [],
    lastNasSession: albumSessionOld,
  });
  assert.ok(legacyShard);
  const mergedLegacy = mergeRemoteDeviceShards({
    serverKey: SERVER_A,
    localDeviceId: 'sim-c',
    localBookmarks: {},
    localCameraPresets: [],
    localRecentNasScopes: [],
    remoteShards: [phoneShard, legacyShard],
  });
  assert.equal(mergedLegacy.latestRemoteNasSession?.deviceId, 'legacy-d');
  assert.equal(mergedLegacy.latestRemoteNasSession?.updatedAt, 6500);
});
