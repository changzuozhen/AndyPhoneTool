import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildNasCleanupManifest,
  groupSynologyStemAssets,
  normalizePhotoStem,
} from '../src/lib/photo-cull/cullEngine.ts';
import {
  buildGlobalOneStarEntries,
  buildGlobalOneStarFilterParams,
  classifySiblingRatingConflict,
  computeGlobalOneStarSelection,
  excludePendingOverriddenOneStar,
  expandOneStarGroupMembers,
  groupGlobalOneStarByFolder,
  matchStarOnlyGuardPreset,
  normalizeNasFolderPath,
} from '../src/lib/photo-cull/globalOneStarCleanupLogic.ts';
import type {
  CameraReviewPreset,
  CullAsset,
  PendingMutation,
  SynologyRawItem,
} from '../src/lib/photo-cull/types.ts';

function makeRaw(overrides: Partial<SynologyRawItem> & { id: number; filename: string }): SynologyRawItem {
  return {
    filesize: 1000,
    time: 1_700_000_000,
    type: 'photo',
    thumbnailUri: `https://nas.example/thumb/${overrides.id}`,
    folderId: 10,
    ownerUserId: 2,
    rating: 1,
    ...overrides,
  };
}

function makePreset(overrides: Partial<CameraReviewPreset> & { id: string; folderPath: string }): CameraReviewPreset {
  return {
    name: overrides.id,
    space: 'personal',
    enableStemGrouping: true,
    defaultFilter: 'unrated',
    starOnlyGuard: true,
    ...overrides,
  };
}

test('buildGlobalOneStarFilterParams targets Browse.Item list_with_filter / count_with_filter', () => {
  const listParams = buildGlobalOneStarFilterParams({
    space: 'personal',
    version: '2',
    sid: 'tok',
    mode: 'list',
    offset: 40,
    limit: 200,
  });
  assert.equal(listParams.api, 'SYNO.Foto.Browse.Item');
  assert.equal(listParams.method, 'list_with_filter');
  assert.equal(listParams.version, '2');
  assert.equal(listParams.rating, '[1]');
  assert.equal(listParams.offset, '40');
  assert.equal(listParams.limit, '200');
  assert.equal(listParams.additional, '["resolution","rating","thumbnail"]');
  assert.equal(listParams._sid, 'tok');

  const countParams = buildGlobalOneStarFilterParams({
    space: 'shared',
    version: '2',
    sid: 'tok',
    mode: 'count',
  });
  assert.equal(countParams.api, 'SYNO.FotoTeam.Browse.Item');
  assert.equal(countParams.method, 'count_with_filter');
  assert.equal(countParams.rating, '[1]');
});

test('classifySiblingRatingConflict distinguishes none, zero_star and high_star', () => {
  assert.equal(
    classifySiblingRatingConflict([{ id: 1, filename: 'A.JPG', filesize: 10, rating: 1 }]).conflict,
    'none',
  );
  assert.equal(
    classifySiblingRatingConflict([
      { id: 1, filename: 'A.JPG', filesize: 10, rating: 1 },
      { id: 2, filename: 'A.ARW', filesize: 20, rating: 1 },
    ]).conflict,
    'none',
  );
  const zeroRes = classifySiblingRatingConflict([
    { id: 1, filename: 'A.JPG', filesize: 10, rating: 1 },
    { id: 2, filename: 'A.ARW', filesize: 20, rating: 0 },
  ]);
  assert.equal(zeroRes.conflict, 'zero_star');
  assert.match(zeroRes.detail ?? '', /0★/);

  const highRes = classifySiblingRatingConflict([
    { id: 1, filename: 'A.JPG', filesize: 10, rating: 1 },
    { id: 2, filename: 'A.ARW', filesize: 20, rating: 0 },
    { id: 3, filename: 'A.HIF', filesize: 30, rating: 4 },
  ]);
  assert.equal(highRes.conflict, 'high_star');
  assert.match(highRes.detail ?? '', /4★/);

  const twoStarRes = classifySiblingRatingConflict([
    { id: 1, filename: 'A.JPG', filesize: 10, rating: 1 },
    { id: 2, filename: 'A.ARW', filesize: 20, rating: 2 },
  ]);
  assert.equal(twoStarRes.conflict, 'high_star');
  assert.match(twoStarRes.detail ?? '', /2★/);
});

test('matchStarOnlyGuardPreset matches exact and descendant paths respecting space and tombstones', () => {
  assert.equal(normalizeNasFolderPath('2025/trip///'), '/2025/trip');
  const presets: CameraReviewPreset[] = [
    makePreset({ id: 'p1', name: '索尼相机', space: 'personal', folderPath: '/Camera', starOnlyGuard: true }),
    makePreset({ id: 'p2', name: '无护栏子目录', space: 'personal', folderPath: '/Camera/Unprotected', starOnlyGuard: false }),
    makePreset({ id: 'p3', name: '已删除预设', space: 'personal', folderPath: '/Deleted', starOnlyGuard: true, deletedAt: 100 }),
    makePreset({ id: 'p4', name: '共享相机', space: 'shared', folderPath: '/SharedCam', starOnlyGuard: true }),
  ];

  assert.equal(matchStarOnlyGuardPreset('personal', '/Camera', presets), '索尼相机');
  assert.equal(matchStarOnlyGuardPreset('personal', '/Camera/2026/Kyoto', presets), '索尼相机');
  assert.equal(matchStarOnlyGuardPreset('personal', '/Camera2/foo', presets), null);
  assert.equal(matchStarOnlyGuardPreset('shared', '/Camera/2026', presets), null);
  assert.equal(matchStarOnlyGuardPreset('shared', '/SharedCam/A7M4', presets), '共享相机');
  assert.equal(matchStarOnlyGuardPreset('personal', '/Deleted/2026', presets), null);
});

test('expandOneStarGroupMembers merges same-folder siblings and preserves per-file ratings', () => {
  const seed = makeRaw({ id: 101, filename: 'DSC0001.JPG', filesize: 3_000_000, rating: 1 });
  const folderItems = [
    seed,
    makeRaw({ id: 102, filename: 'DSC0001.ARW', filesize: 30_000_000, rating: 0 }),
    makeRaw({ id: 103, filename: 'DSC0002.JPG', filesize: 2_000_000, rating: 5 }),
  ];
  const expanded = expandOneStarGroupMembers({
    seedItems: [seed],
    folderRawItems: folderItems,
    space: 'personal',
    folderPath: '/Camera/Trip',
    normalizeStem: normalizePhotoStem,
    groupAssets: groupSynologyStemAssets,
  });
  assert.equal(expanded.length, 1);
  assert.equal(expanded[0].synologyFiles?.length, 2);
  assert.equal(expanded[0].fileSize, 33_000_000);
  const byId = new Map((expanded[0].synologyFiles ?? []).map((f) => [f.id, f.rating]));
  assert.equal(byId.get(101), 1);
  assert.equal(byId.get(102), 0);
});

test('excludePendingOverriddenOneStar removes pending retagged assets and counts local 1-star drafts', () => {
  const assets: CullAsset[] = [
    {
      id: 'syno:personal:10:a:1',
      source: 'synology',
      mediaType: 'photo',
      filename: 'A.JPG',
      uri: '',
      width: 100,
      height: 100,
      createdAt: 1,
      fileSize: 100,
      synologyItemIds: [1],
      rating: 1,
    },
    {
      id: 'syno:personal:10:b:2',
      source: 'synology',
      mediaType: 'photo',
      filename: 'B.JPG',
      uri: '',
      width: 100,
      height: 100,
      createdAt: 2,
      fileSize: 100,
      synologyItemIds: [2],
      rating: 1,
    },
  ];
  const pending: Record<string, PendingMutation> = {
    'syno:personal:10:a:1': {
      assetId: 'syno:personal:10:a:1',
      asset: assets[0],
      decision: 'keep',
      starRating: 3,
      createdAt: 10,
    },
    'syno:personal:99:local:9': {
      assetId: 'syno:personal:99:local:9',
      asset: { ...assets[0], id: 'syno:personal:99:local:9', synologyItemIds: [9] },
      decision: 'trash',
      starRating: 1,
      createdAt: 11,
    },
  };
  const res = excludePendingOverriddenOneStar(assets, pending);
  assert.equal(res.eligibleAssets.length, 1);
  assert.equal(res.eligibleAssets[0].id, 'syno:personal:10:b:2');
  assert.equal(res.overriddenCount, 1);
  assert.equal(res.localOneStarDraftCount, 1);
});

test('groupGlobalOneStarByFolder & computeGlobalOneStarSelection honor starOnlyGuard and high_star defaults', () => {
  const presets: CameraReviewPreset[] = [
    makePreset({ id: 'p1', name: '保护目录', space: 'personal', folderPath: '/Protected', starOnlyGuard: true }),
  ];
  const normalAsset: CullAsset = {
    id: 'syno:personal:1:ok:1',
    source: 'synology',
    mediaType: 'photo',
    filename: 'OK.JPG',
    uri: '',
    folderId: 1,
    width: 100,
    height: 100,
    createdAt: 3,
    fileSize: 1000,
    synologyItemIds: [1, 2],
    synologyFiles: [
      { id: 1, filename: 'OK.JPG', filesize: 400, rating: 1 },
      { id: 2, filename: 'OK.ARW', filesize: 600, rating: 0 },
    ],
    rating: 1,
  };
  const protectedAsset: CullAsset = {
    ...normalAsset,
    id: 'syno:personal:2:prot:3',
    folderId: 2,
    createdAt: 2,
    synologyItemIds: [3],
    synologyFiles: [{ id: 3, filename: 'PROT.JPG', filesize: 500, rating: 1 }],
  };
  const highConflictAsset: CullAsset = {
    ...normalAsset,
    id: 'syno:shared:3:hi:4',
    folderId: 3,
    createdAt: 1,
    ownerUserId: 99,
    synologyItemIds: [4, 5],
    synologyFiles: [
      { id: 4, filename: 'HI.JPG', filesize: 500, rating: 1 },
      { id: 5, filename: 'HI.ARW', filesize: 700, rating: 4 },
    ],
  };

  const entries = buildGlobalOneStarEntries({
    assets: [normalAsset, protectedAsset, highConflictAsset],
    spaceByAssetId: new Map([
      [normalAsset.id, 'personal'],
      [protectedAsset.id, 'personal'],
      [highConflictAsset.id, 'shared'],
    ]),
    folderPathBySpaceAndId: new Map([
      ['personal:1', '/Normal'],
      ['personal:2', '/Protected/Raw'],
      ['shared:3', '/Family'],
    ]),
    expandedAssetIds: new Set([normalAsset.id, protectedAsset.id, highConflictAsset.id]),
    presets,
    currentUserId: 2,
  });

  const byId = new Map(entries.map((e) => [e.asset.id, e]));
  assert.equal(byId.get(normalAsset.id)?.siblingConflict, 'zero_star');
  assert.equal(byId.get(normalAsset.id)?.defaultSelected, true);
  assert.equal(byId.get(protectedAsset.id)?.protectedByPresetName, '保护目录');
  assert.equal(byId.get(protectedAsset.id)?.defaultSelected, false);
  assert.equal(byId.get(highConflictAsset.id)?.siblingConflict, 'high_star');
  assert.equal(byId.get(highConflictAsset.id)?.defaultSelected, false);
  assert.equal(byId.get(highConflictAsset.id)?.isOtherOwner, true);

  const grouped = groupGlobalOneStarByFolder(entries);
  assert.equal(grouped.length, 3);

  const selBlocked = computeGlobalOneStarSelection(
    entries,
    { [normalAsset.id]: true, [protectedAsset.id]: true, [highConflictAsset.id]: false },
    { includeProtectedPresets: false, buildManifest: buildNasCleanupManifest },
  );
  assert.equal(selBlocked.manifest.groupCount, 1);
  assert.deepEqual(selBlocked.selectableIds, [normalAsset.id]);
  assert.equal(selBlocked.protectedCount, 1);

  const selUnlocked = computeGlobalOneStarSelection(
    entries,
    { [normalAsset.id]: true, [protectedAsset.id]: true, [highConflictAsset.id]: true },
    { includeProtectedPresets: true, buildManifest: buildNasCleanupManifest },
  );
  assert.equal(selUnlocked.manifest.groupCount, 3);
  assert.equal(selUnlocked.manifest.groups.find((g) => g.assetId === highConflictAsset.id)?.siblingConflict, 'high_star');
});
