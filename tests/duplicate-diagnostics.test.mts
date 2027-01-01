import assert from 'node:assert/strict';
import test from 'node:test';

import { redactLogMeta } from '../src/lib/diagnostics/logFormat.ts';
import {
  analyzeNasPageRawDuplicates,
  analyzePoolCrossPageDuplicates,
  analyzeReviewListDuplicates,
  stripCopySuffix,
} from '../src/lib/photo-cull/duplicateDiagnostics.ts';
import type { CullAsset, SynologyRawItem } from '../src/lib/photo-cull/types.ts';

function makeRawItem(overrides: Partial<SynologyRawItem> = {}): SynologyRawItem {
  return {
    id: 108722,
    filename: 'DSC00013.JPG',
    filesize: 21915238,
    time: 1708020540,
    type: 'photo',
    thumbnailUri: 'https://nas.local/thumb?id=108722&_sid=secret',
    width: 9504,
    height: 6336,
    rating: 0,
    folderId: 12,
    ownerUserId: 1026,
    ...overrides,
  };
}

function makeSynoAsset(overrides: Partial<CullAsset> = {}): CullAsset {
  return {
    id: 'syno:personal:12:dsc00013:108722',
    source: 'synology',
    mediaType: 'photo',
    filename: 'DSC00013.JPG',
    uri: 'https://nas.local/preview?id=108722&_sid=secret',
    folderId: 12,
    width: 9504,
    height: 6336,
    createdAt: 1708020540 * 1000,
    fileSize: 21915238,
    groupStem: 'DSC00013',
    synologyItemIds: [108722],
    rating: 0,
    subtitle: '相册 · ILCE-7RM5',
    ...overrides,
  };
}

test('stripCopySuffix strips copy suffixes while keeping normal camera names intact', () => {
  assert.deepEqual(stripCopySuffix('DSC00013 (1)'), {
    baseStem: 'dsc00013',
    hadCopySuffix: true,
  });
  assert.deepEqual(stripCopySuffix('DSC00013_1'), {
    baseStem: 'dsc00013',
    hadCopySuffix: true,
  });
  assert.deepEqual(stripCopySuffix('IMG_1234-2'), {
    baseStem: 'img_1234',
    hadCopySuffix: true,
  });
  assert.deepEqual(stripCopySuffix('DSC00013 副本'), {
    baseStem: 'dsc00013',
    hadCopySuffix: true,
  });
  assert.deepEqual(stripCopySuffix('DSC00013 copy 2'), {
    baseStem: 'dsc00013',
    hadCopySuffix: true,
  });
  assert.deepEqual(stripCopySuffix('DSC00013'), {
    baseStem: 'dsc00013',
    hadCopySuffix: false,
  });
  assert.deepEqual(stripCopySuffix('IMG_20240216'), {
    baseStem: 'img_20240216',
    hadCopySuffix: false,
  });
  assert.deepEqual(stripCopySuffix('cat_1'), {
    baseStem: 'cat_1',
    hadCopySuffix: false,
  });
});

test('analyzeNasPageRawDuplicates flags cross-folder exact duplicates and avoids leaking URI secrets', () => {
  const rawItems: SynologyRawItem[] = [
    makeRawItem({ id: 108722, folderId: 12 }),
    makeRawItem({ id: 108455, folderId: 45 }),
    makeRawItem({ id: 108454, filename: 'DSC00014.JPG', time: 1708020545, folderId: 45 }),
  ];
  const cacheKeys = new Map<number, string>([
    [108722, '108722_1708020540'],
    [108455, '108455_1708020540'],
  ]);
  const res = analyzeNasPageRawDuplicates(rawItems, [makeSynoAsset(), makeSynoAsset({ id: 'syno:personal:45:dsc00013:108455', folderId: 45, synologyItemIds: [108455] })], {
    space: 'personal',
    browseMode: 'album',
    offset: 0,
    limit: 80,
    albumId: 40,
    albumName: 'ILCE-7RM5',
    sortOrder: 'oldest',
    enableStemGrouping: true,
    cacheKeyById: cacheKeys,
    rawItemKeys: ['id', 'filename', 'filesize', 'time', 'folder_id', 'additional'],
    rawAdditionalKeys: ['resolution', 'rating', 'thumbnail'],
  });

  assert.equal(res.hasAnomalies, true);
  assert.equal(res.meta.exactDupGroups, 1);
  assert.equal(res.meta.exactDupExtraItems, 1);
  assert.equal(res.meta.uniqueFolderCount, 2);
  assert.equal(res.meta.sameFolderStemGroups, 0);
  const sample = (res.meta.exactDupSamples as string[])[0];
  assert.match(sample, /#108722\/f12/);
  assert.match(sample, /#108455\/f45/);
  assert.match(sample, /ck=108722_1708020540/);

  const redacted = redactLogMeta(res.meta, { maskHost: true });
  const json = JSON.stringify(redacted);
  assert.ok(!json.includes('TRUNCATED'), 'diagnostic meta must stay within redact depth limit');
  assert.ok(!json.includes('secret'), 'diagnostic meta must never include thumbnail URI or _sid');
});

test('analyzeNasPageRawDuplicates distinguishes diff-size RAW+JPG and copy suffix duplicates', () => {
  const rawItems: SynologyRawItem[] = [
    makeRawItem({ id: 201, filename: 'DSC00020.JPG', filesize: 10000000, folderId: 8 }),
    makeRawItem({ id: 202, filename: 'DSC00020.ARW', filesize: 65000000, folderId: 8 }),
    makeRawItem({ id: 301, filename: 'DSC00021.JPG', filesize: 12000000, time: 1708020600, folderId: 8 }),
    makeRawItem({ id: 302, filename: 'DSC00021 (1).JPG', filesize: 12000000, time: 1708020600, folderId: 8 }),
  ];

  const res = analyzeNasPageRawDuplicates(rawItems, [], {
    space: 'personal',
    browseMode: 'album',
    offset: 80,
    limit: 80,
    enableStemGrouping: true,
  });

  assert.equal(res.hasAnomalies, true);
  assert.equal(res.meta.sameTimeStemDiffSizeGroups, 1);
  assert.equal(res.meta.exactDupGroups, 1);
  assert.equal(res.meta.sameFolderStemGroups, 1);
  assert.equal(res.meta.rawItemKeys, undefined, 'offset > 0 omits schema keys to save log space');
});

test('analyzePoolCrossPageDuplicates detects cross-page RAW+JPG split, overlapping itemIds, and renamed duplicates', () => {
  const assets: CullAsset[] = [
    makeSynoAsset({
      id: 'syno:personal:12:dsc00013:108722',
      filename: 'DSC00013.JPG',
      folderId: 12,
      synologyItemIds: [108722],
    }),
    makeSynoAsset({
      id: 'syno:personal:12:dsc00013:108723',
      filename: 'DSC00013.ARW',
      fileSize: 65000000,
      folderId: 12,
      synologyItemIds: [108723],
    }),
    makeSynoAsset({
      id: 'syno:personal:45:dsc00013:108455',
      filename: 'RENAMED_COPY.JPG',
      folderId: 45,
      synologyItemIds: [108455, 108722],
    }),
  ];

  const res = analyzePoolCrossPageDuplicates(assets, {
    phase: 'load_more',
    source: 'synology',
    offset: 80,
    incomingCount: 2,
    addedDeckCount: 2,
    hasMore: true,
    albumId: 40,
    ratingFilter: 'unrated',
  });

  assert.equal(res.hasAnomalies, true);
  assert.equal(res.meta.crossPageStemSplitGroups, 1);
  assert.equal(res.meta.overlapItemIdGroups, 1);
  assert.equal(res.meta.sameTimeSizeResGroups, 1);
  assert.equal(res.meta.exactDupGroups, 0);
  const redacted = redactLogMeta(res.meta, { maskHost: true });
  assert.ok(!JSON.stringify(redacted).includes('TRUNCATED'));
});

test('analyzeReviewListDuplicates reports clean state when no duplicates exist', () => {
  const res = analyzeReviewListDuplicates(
    [
      {
        assetId: 'syno:personal:12:dsc00001:1',
        asset: makeSynoAsset({ id: 'syno:personal:12:dsc00001:1', filename: 'DSC00001.JPG', createdAt: 1000000, synologyItemIds: [1] }),
      },
      {
        assetId: 'syno:personal:12:dsc00002:2',
        asset: makeSynoAsset({ id: 'syno:personal:12:dsc00002:2', filename: 'DSC00002.JPG', createdAt: 2000000, synologyItemIds: [2] }),
      },
    ],
    {
      source: 'synology',
      sourceMode: 'annotated',
      tab: 'all',
    },
  );

  assert.equal(res.hasAnomalies, false);
  assert.equal(res.meta.exactDupGroups, 0);
  assert.equal(res.meta.totalEntries, 2);
});
