import assert from 'node:assert/strict';
import test from 'node:test';

import {
  analyzeFullAlbumDuplicates,
  evaluateAlbumListWithFilterMembership,
  type AuditRawItem,
} from '../src/lib/photo-cull/duplicateAuditLogic.ts';

function makeItem(overrides: Partial<AuditRawItem> = {}): AuditRawItem {
  return {
    id: 1,
    filename: 'DSC00013.JPG',
    filesize: 21910850,
    time: 1708020571,
    type: 'photo',
    folderId: 3007,
    ownerUserId: 1,
    width: 9504,
    height: 6336,
    rating: 0,
    cacheKey: '108455_1708000881',
    ...overrides,
  };
}

test('analyzeFullAlbumDuplicates aggregates folder pairs, wasted bytes, rating conflicts, and diff-size copies', () => {
  const folderPaths = new Map<string, string>([
    ['3007', '/Sony/2024-02-A'],
    ['3008', '/Sony/2024-02-B'],
    ['3729', '/Sony/2024-04'],
    ['3750', '/Sony/2024-04-Edited'],
  ]);

  const items: AuditRawItem[] = [
    makeItem({ id: 108455, folderId: 3007, rating: 0 }),
    makeItem({ id: 108722, folderId: 3008, rating: 5, cacheKey: '108722_1709390666' }),
    makeItem({ id: 200, filename: 'RENAMED.JPG', folderId: 3008, time: 1708020571, filesize: 21910850 }),
    makeItem({
      id: 158033,
      filename: 'DSC00585.JPG',
      folderId: 3729,
      time: 1712343627,
      filesize: 8181054,
      width: 6240,
      height: 4160,
      rating: 5,
    }),
    makeItem({
      id: 160562,
      filename: 'DSC00585.JPG',
      folderId: 3750,
      time: 1712343627,
      filesize: 7827109,
      width: 6240,
      height: 4160,
      rating: 5,
    }),
    makeItem({
      id: 301,
      filename: 'DSC00099.JPG',
      folderId: 3729,
      time: 1712343999,
      filesize: 9000000,
    }),
    makeItem({
      id: 302,
      filename: 'DSC00099.ARW',
      folderId: 3729,
      time: 1712343999,
      filesize: 65000000,
    }),
  ];

  const audit = analyzeFullAlbumDuplicates(items, folderPaths);

  assert.equal(audit.totalItems, 7);
  assert.equal(audit.uniqueItemIds, 7);
  assert.equal(audit.exactRatedCount, 3);
  assert.equal(audit.exactDupGroups, 1);
  assert.equal(audit.exactDupExtraItems, 1);
  assert.equal(audit.exactDupWastedBytes, 21910850);
  assert.equal(audit.exactDupRatingConflictGroups, 1);
  assert.equal(audit.renamedExactDupGroups, 1);
  assert.equal(audit.sameTimeStemDiffSizeGroups, 2);
  assert.equal(audit.sameTimeStemDiffSizeRawPlusJpgGroups, 1);
  assert.equal(audit.sameTimeStemDiffSizeSameExtGroups, 1);
  assert.equal(audit.sameFolderStemRawPlusJpgGroups, 1);

  const pair3007 = audit.folderPairStats.find((p) => p.pairKey === '3007<->3008');
  assert.ok(pair3007);
  assert.equal(pair3007.folderAPath, '/Sony/2024-02-A');
  assert.equal(pair3007.folderBPath, '/Sony/2024-02-B');
  assert.equal(pair3007.exactGroups, 1);
  assert.equal(pair3007.ratingConflictGroups, 1);
});

test('evaluateAlbumListWithFilterMembership distinguishes silently ignored vs includes out-of-album vs album_scoped', () => {
  const albumIds = new Set([1, 2, 3]);

  const ignored = evaluateAlbumListWithFilterMembership({
    albumId: 49,
    albumType: 'normal',
    albumItemCount: 363,
    albumItemIdSet: albumIds,
    albumExactRatedCount: 2,
    globalRatedCount: 1178,
    filterCountWithAlbumId: 1178,
    sampleItems: [makeItem({ id: 99, rating: 3, folderId: 10 }), makeItem({ id: 1, rating: 5, folderId: 20 })],
  });
  assert.equal(ignored.verdict, 'silently_ignored_global');
  assert.equal(ignored.sampleOutOfAlbumCount, 1);

  const scoped = evaluateAlbumListWithFilterMembership({
    albumId: 40,
    albumType: 'condition',
    albumItemCount: 3,
    albumItemIdSet: albumIds,
    albumExactRatedCount: 2,
    globalRatedCount: 1178,
    filterCountWithAlbumId: 2,
    sampleItems: [makeItem({ id: 1, rating: 5 }), makeItem({ id: 2, rating: 3 })],
  });
  assert.equal(scoped.verdict, 'album_scoped');

  const extra = evaluateAlbumListWithFilterMembership({
    albumId: 40,
    albumType: 'condition',
    albumItemCount: 11138,
    albumItemIdSet: albumIds,
    albumExactRatedCount: 2,
    globalRatedCount: 1178,
    filterCountWithAlbumId: 1289,
    sampleItems: [makeItem({ id: 1, rating: 5 }), makeItem({ id: 999, rating: 3 })],
  });
  assert.equal(extra.verdict, 'includes_out_of_album');
  assert.deepEqual(extra.sampleOutOfAlbumIds, [999]);
});
