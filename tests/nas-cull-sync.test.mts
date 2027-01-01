import assert from 'node:assert/strict';
import test from 'node:test';

import { resolveResumeDeckIndex } from '../src/lib/photo-cull/cullPersistence.ts';
import {
  MAX_SYNC_BOOKMARKS,
  MAX_SYNC_RECENT_SCOPES,
  MAX_SYNC_SESSION_SKIPPED_IDS,
  NAS_SYNC_DEVICES_DIR,
  SYNC_DEVICE_IDENTITY_KEY,
  buildLocalNasDeviceSyncShard,
  mergeRemoteDeviceShards,
  parseNasDeviceSyncShard,
  resolveAutoJumpDecision,
  sanitizeSyncDeviceId,
  type NasDeviceSyncShard,
  type SyncableCameraPreset,
} from '../src/lib/photo-cull/nasCullSync.ts';
import type {
  CullResumeBookmark,
  CullSessionContext,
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
