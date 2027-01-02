import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeCullAnnotationBreakdown,
  formatDeckExitQueuePill,
  formatDeckTopPositionPill,
  formatPhotoUnitCount,
} from '../src/lib/photo-cull/cullProgressMetrics.ts';
import type { CullAsset, CullDecision, PendingMutation } from '../src/lib/photo-cull/types.ts';

function makeAsset(
  idNum: number,
  source: 'synology' | 'local' | 'demo',
  overrides: Partial<CullAsset> = {},
): CullAsset {
  return {
    id: `${source}:mock:${idNum}`,
    source,
    mediaType: 'photo',
    filename: `MOCK_${String(idNum).padStart(4, '0')}.JPG`,
    uri: `https://demo.invalid/preview/${idNum}`,
    thumbUri: `https://demo.invalid/thumb/${idNum}`,
    width: 4000,
    height: 3000,
    createdAt: 1700000000000 + idNum * 1000,
    fileSize: 1024 * 1024,
    rating: 0,
    ...overrides,
  };
}

test('formatPhotoUnitCount formats single and RAW+JPG multi-file counts', () => {
  assert.equal(formatPhotoUnitCount(42), '42 张照片');
  assert.equal(formatPhotoUnitCount(42, null), '42 张照片');
  assert.equal(formatPhotoUnitCount(42, 42), '42 张照片');
  assert.equal(formatPhotoUnitCount(42, 40), '42 张照片');
  assert.equal(formatPhotoUnitCount(42, 60), '42 张照片（含 60 个文件）');
});

test('NAS breakdown: star buckets, auto-sync cloud corner pill, and RAW+JPG grouping note', () => {
  const a1 = makeAsset(1, 'synology', {
    rating: 5,
    synologyFiles: [
      { id: 1, filename: 'MOCK_0001.JPG', filesize: 100 },
      { id: 101, filename: 'MOCK_0001.ARW', filesize: 200 },
    ],
  });
  const a2 = makeAsset(2, 'synology', { rating: 4 });
  const a3 = makeAsset(3, 'synology', { rating: 2 }); // maps to star2
  const a4 = makeAsset(4, 'synology', { rating: 1 });
  const a5 = makeAsset(5, 'synology', { rating: 0, synologyItemIds: [5, 505] });
  const a6 = makeAsset(6, 'synology', { rating: 0 });
  const loaded = [a1, a2, a3, a4, a5, a6];

  // Auto-synced state (no pendingMutations)
  const synced = computeCullAnnotationBreakdown({
    source: 'synology',
    loadedAssets: loaded,
    deckAssets: loaded,
    currentIndex: 4,
    windowStartOffset: 0,
    hasMoreAssets: false,
    reviewedIds: {},
    pendingMutations: {},
  });

  assert.equal(synced.loadedPhotoCount, 6);
  assert.equal(synced.loadedRawFileCount, 8);
  assert.equal(synced.multiFilePhotoCount, 2);
  assert.equal(synced.knownTotalPhotoCount, 6);
  assert.equal(synced.isKnownTotalApproximateByGrouping, false);
  assert.equal(synced.loadedAnnotatedCount, 4);
  assert.equal(synced.loadedUnannotatedCount, 2);
  assert.equal(synced.syncedOrPersistedAnnotatedCount, 4);
  assert.equal(synced.pendingDraftCount, 0);
  assert.equal(synced.deckTotalCount, 6);
  assert.equal(synced.deckAnnotatedCount, 4);
  assert.equal(synced.deckRemainingUnannotatedCount, 2);
  assert.deepEqual(synced.nasStars, { star5: 1, star4: 1, star3: 0, star2: 1, star1: 1 });
  assert.deepEqual(synced.localDecisions, { keep: 0, favorite: 0, trash: 0 });
  assert.equal(synced.loadedAnnotationRatio, 4 / 6);
  assert.equal(synced.labels.scopeScaleText, '共 6 张照片');
  assert.equal(synced.labels.multiFileNoteText, '含 2 张 RAW+JPG 同拍（关联 8 个文件）');
  assert.equal(synced.labels.annotationHeadlineText, '已标注 4 张 · 待标注 2 张');
  assert.equal(synced.labels.deckCornerPrimaryText, '已标 4');
  assert.equal(synced.labels.deckCornerSubText, '☁️ 已上云');
  assert.equal(synced.labels.scopeScaleText.includes('组'), false);
  assert.equal(synced.labels.annotationHeadlineText.includes('组'), false);

  // With pending mutations (one overriding a2, one new star=0 fallback to star3, one decision-only favorite)
  const pending: Record<string, PendingMutation> = {
    [a2.id]: { assetId: a2.id, asset: a2, decision: 'trash', starRating: 1, createdAt: 10 },
    [a5.id]: { assetId: a5.id, asset: a5, decision: 'keep', starRating: 0, createdAt: 20 },
    [a6.id]: { assetId: a6.id, asset: a6, decision: 'favorite', createdAt: 30 },
  };
  const withPending = computeCullAnnotationBreakdown({
    source: 'synology',
    loadedAssets: loaded,
    deckAssets: loaded,
    currentIndex: 5,
    windowStartOffset: 0,
    hasMoreAssets: false,
    reviewedIds: {},
    pendingMutations: pending,
  });

  assert.equal(withPending.loadedAnnotatedCount, 6);
  assert.equal(withPending.loadedUnannotatedCount, 0);
  assert.equal(withPending.syncedOrPersistedAnnotatedCount, 3); // a1, a3, a4 (a2 is pending)
  assert.equal(withPending.pendingDraftCount, 3);
  assert.deepEqual(withPending.nasStars, { star5: 2, star4: 0, star3: 1, star2: 1, star1: 2 });
  assert.equal(withPending.labels.deckCornerPrimaryText, '已标 6');
  assert.equal(withPending.labels.deckCornerSubText, '待上云 3 张');
});

test('NAS breakdown: unannotated deck corner pill and null multiFileNoteText when no RAW+JPG', () => {
  const assets = [makeAsset(1, 'synology'), makeAsset(2, 'synology')];
  const res = computeCullAnnotationBreakdown({
    source: 'synology',
    loadedAssets: assets,
    deckAssets: assets,
    currentIndex: 0,
    windowStartOffset: 0,
    hasMoreAssets: true,
    reviewedIds: {},
    pendingMutations: {},
  });

  assert.equal(res.multiFilePhotoCount, 0);
  assert.equal(res.knownTotalPhotoCount, null);
  assert.equal(res.isKnownTotalApproximateByGrouping, false);
  assert.equal(res.labels.multiFileNoteText, null);
  assert.equal(res.labels.scopeScaleText, '已载入 2+ 张照片');
  assert.equal(res.labels.annotationHeadlineText, '已标注 0 张 · 待标注 2+ 张');
  assert.equal(res.labels.deckCornerPrimaryText, '已标 0');
  assert.equal(res.labels.deckCornerSubText, '待审 2 张');
});

test('NAS breakdown: serverRawTotalCount approximation when grouped, exact when ungrouped, and knownTotalCount precedence', () => {
  const groupedAssets = [
    makeAsset(1, 'synology', {
      synologyFiles: [
        { id: 1, filename: 'A.JPG', filesize: 10 },
        { id: 2, filename: 'A.ARW', filesize: 20 },
      ],
    }),
    makeAsset(2, 'synology'),
  ];
  // loadedPhotoCount=2, loadedRawFileCount=3, serverRawTotalCount=300 => round(300 * 2/3) = 200
  const approx = computeCullAnnotationBreakdown({
    source: 'synology',
    loadedAssets: groupedAssets,
    deckAssets: groupedAssets,
    currentIndex: 0,
    windowStartOffset: 0,
    hasMoreAssets: true,
    serverRawTotalCount: 300,
    reviewedIds: {},
    pendingMutations: {},
  });
  assert.equal(approx.knownTotalPhotoCount, 200);
  assert.equal(approx.isKnownTotalApproximateByGrouping, true);
  assert.equal(approx.labels.scopeScaleText, '全范围约 200 张 · 已载入 2 张');

  // Windowed with approximate count
  const approxWindowed = computeCullAnnotationBreakdown({
    source: 'synology',
    loadedAssets: groupedAssets,
    deckAssets: groupedAssets,
    currentIndex: 0,
    windowStartOffset: 100,
    hasMoreAssets: true,
    serverRawTotalCount: 300,
    reviewedIds: {},
    pendingMutations: {},
  });
  assert.equal(
    approxWindowed.labels.scopeScaleText,
    '全范围约 200 张 · 当前窗口 2 张（#101 起）',
  );

  // serverRawTotalCount with no multi-file grouping is exact
  const plainAssets = [makeAsset(1, 'synology'), makeAsset(2, 'synology')];
  const exactServer = computeCullAnnotationBreakdown({
    source: 'synology',
    loadedAssets: plainAssets,
    deckAssets: plainAssets,
    currentIndex: 0,
    windowStartOffset: 0,
    hasMoreAssets: true,
    serverRawTotalCount: 150.9,
    reviewedIds: {},
    pendingMutations: {},
  });
  assert.equal(exactServer.knownTotalPhotoCount, 150);
  assert.equal(exactServer.isKnownTotalApproximateByGrouping, false);
  assert.equal(exactServer.labels.scopeScaleText, '全范围共 150 张 · 已载入 2 张');

  // Explicit knownTotalCount overrides serverRawTotalCount and disables approximate flag
  const explicitTotal = computeCullAnnotationBreakdown({
    source: 'synology',
    loadedAssets: groupedAssets,
    deckAssets: groupedAssets,
    currentIndex: 0,
    windowStartOffset: 0,
    hasMoreAssets: true,
    knownTotalCount: 240.8,
    serverRawTotalCount: 300,
    reviewedIds: {},
    pendingMutations: {},
  });
  assert.equal(explicitTotal.knownTotalPhotoCount, 240);
  assert.equal(explicitTotal.isKnownTotalApproximateByGrouping, false);
  assert.equal(explicitTotal.labels.scopeScaleText, '全范围共 240 张 · 已载入 2 张');
});

test('Local and Demo breakdown: decisions, skip excluded, pending targetAlbumName maps to favorite', () => {
  const l1 = makeAsset(1, 'local');
  const l2 = makeAsset(2, 'local');
  const l3 = makeAsset(3, 'local');
  const l4 = makeAsset(4, 'local');
  const l5 = makeAsset(5, 'local');
  const l6 = makeAsset(6, 'local');
  const loaded = [l1, l2, l3, l4, l5, l6];

  const reviewedIds: Record<string, CullDecision> = {
    [l1.id]: 'keep',
    [l2.id]: 'favorite',
    [l3.id]: 'trash',
    [l4.id]: 'skip',
  };
  const pending: Record<string, PendingMutation> = {
    [l5.id]: {
      assetId: l5.id,
      asset: l5,
      decision: 'keep',
      targetAlbumName: '精选旅行',
      createdAt: 100,
    },
  };

  const localRes = computeCullAnnotationBreakdown({
    source: 'local',
    loadedAssets: loaded,
    deckAssets: [l4, l5, l6], // deck contains a subset
    currentIndex: 0,
    windowStartOffset: 0,
    hasMoreAssets: false,
    reviewedIds,
    pendingMutations: pending,
  });

  assert.equal(localRes.loadedPhotoCount, 6);
  assert.equal(localRes.loadedAnnotatedCount, 4); // l1, l2, l3, l5 (skip l4 excluded)
  assert.equal(localRes.loadedUnannotatedCount, 2);
  assert.equal(localRes.syncedOrPersistedAnnotatedCount, 3); // l1, l2, l3
  assert.equal(localRes.pendingDraftCount, 1);
  assert.deepEqual(localRes.localDecisions, { keep: 1, favorite: 2, trash: 1 });
  assert.equal(localRes.deckTotalCount, 3);
  assert.equal(localRes.deckAnnotatedCount, 1); // l5 only
  assert.equal(localRes.deckRemainingUnannotatedCount, 2);
  assert.equal(localRes.labels.deckCornerPrimaryText, '已标 4');
  assert.equal(localRes.labels.deckCornerSubText, '待结算 1 张');

  // Demo source without pending mutations
  const d1 = makeAsset(1, 'demo');
  const d2 = makeAsset(2, 'demo');
  const demoRes = computeCullAnnotationBreakdown({
    source: 'demo',
    loadedAssets: [d1, d2],
    deckAssets: [d1, d2],
    currentIndex: 0,
    windowStartOffset: 0,
    hasMoreAssets: false,
    reviewedIds: { [d1.id]: 'keep' },
    pendingMutations: {},
  });
  assert.equal(demoRes.loadedAnnotatedCount, 1);
  assert.equal(demoRes.pendingDraftCount, 0);
  assert.equal(demoRes.labels.deckCornerPrimaryText, '已标 1');
  assert.equal(demoRes.labels.deckCornerSubText, '待审 1 张');
});

test('Empty loadedAssets safely returns zero ratio and valid Chinese labels', () => {
  const res = computeCullAnnotationBreakdown({
    source: 'synology',
    loadedAssets: [],
    deckAssets: [],
    currentIndex: 0,
    windowStartOffset: 0,
    hasMoreAssets: false,
    reviewedIds: {},
    pendingMutations: {},
  });
  assert.equal(res.loadedPhotoCount, 0);
  assert.equal(res.loadedAnnotationRatio, 0);
  assert.equal(res.knownTotalPhotoCount, 0);
  assert.equal(res.labels.scopeScaleText, '共 0 张照片');
  assert.equal(res.labels.multiFileNoteText, null);
  assert.equal(res.labels.annotationHeadlineText, '已标注 0 张 · 待标注 0 张');
  assert.equal(res.labels.deckCornerPrimaryText, '已标 0');
  assert.equal(res.labels.deckCornerSubText, '待审 0 张');
});

test('serverRawTotalCount approximation clamps to at least loadedPhotoCount', () => {
  const groupedAssets = [
    makeAsset(1, 'synology', {
      synologyFiles: [
        { id: 1, filename: 'A.JPG', filesize: 10 },
        { id: 2, filename: 'A.ARW', filesize: 20 },
      ],
    }),
    makeAsset(2, 'synology'),
  ];
  // serverRawTotalCount=2 * (2/3) = 1.33 -> clamped to loadedPhotoCount=2
  const res = computeCullAnnotationBreakdown({
    source: 'synology',
    loadedAssets: groupedAssets,
    deckAssets: groupedAssets,
    currentIndex: 0,
    windowStartOffset: 0,
    hasMoreAssets: true,
    serverRawTotalCount: 2,
    reviewedIds: {},
    pendingMutations: {},
  });
  assert.equal(res.knownTotalPhotoCount, 2);
  assert.equal(res.isKnownTotalApproximateByGrouping, true);
});

test('formatDeckTopPositionPill separates filtered subset position from global/window position', () => {
  assert.deepEqual(
    formatDeckTopPositionPill({
      currentIndex: 0,
      deckTotalCount: 0,
      filterActive: true,
      filterLabel: '仅未审',
    }),
    {
      positionText: '0 / 0',
      subLabel: '仅未审',
      accessibilityLabel: '当前位置 0 / 0，仅未审',
    },
  );

  // Filtered subset never mixes knownTotalCount into denominator
  const filtered = formatDeckTopPositionPill({
    currentIndex: 2,
    deckTotalCount: 7,
    windowStartOffset: 100,
    knownTotalCount: 500,
    hasMoreAssets: true,
    filterActive: true,
    filterLabel: '⚠ 初筛疑点',
  });
  assert.equal(filtered.positionText, '3 / 7');
  assert.equal(filtered.subLabel, '⚠ 初筛疑点');

  // Unfiltered sparse window with knownTotalCount
  const windowedKnown = formatDeckTopPositionPill({
    currentIndex: 4,
    deckTotalCount: 50,
    windowStartOffset: 200,
    knownTotalCount: 1200,
    hasMoreAssets: true,
  });
  assert.equal(windowedKnown.positionText, '205 / 1200');
  assert.equal(windowedKnown.subLabel, '窗口 50 张');

  // Unfiltered streaming pagination without knownTotalCount
  const streaming = formatDeckTopPositionPill({
    currentIndex: 9,
    deckTotalCount: 60,
    hasMoreAssets: true,
  });
  assert.equal(streaming.positionText, '10 / 60+');
  assert.equal(streaming.subLabel, null);
});

test('formatDeckExitQueuePill avoids trash icon on 0-trash local state and formats NAS cloud 4-states', () => {
  // Local 0-trash with archive items -> albums icon, never trash!
  const localArchiveOnly = formatDeckExitQueuePill({
    source: 'local',
    annotatedCount: 5,
    pendingDraftCount: 3,
    localTrashCount: 0,
    localArchiveCount: 3,
  });
  assert.equal(localArchiveOnly.iconRole, 'albums');
  assert.equal(localArchiveOnly.tone, 'accent');
  assert.equal(localArchiveOnly.primaryText, '待归档 3');
  assert.equal(localArchiveOnly.secondaryText, '0 待删');

  // Local 0-trash and 0-archive -> check icon, never trash!
  const localClean = formatDeckExitQueuePill({
    source: 'local',
    annotatedCount: 12,
    pendingDraftCount: 0,
    localTrashCount: 0,
    localArchiveCount: 0,
  });
  assert.equal(localClean.iconRole, 'check');
  assert.equal(localClean.tone, 'success');
  assert.equal(localClean.primaryText, '已审 12');

  // Local with staged trash -> warm trash staging icon
  const localWithTrash = formatDeckExitQueuePill({
    source: 'local',
    annotatedCount: 8,
    pendingDraftCount: 4,
    localTrashCount: 3,
    localArchiveCount: 1,
  });
  assert.equal(localWithTrash.iconRole, 'trash');
  assert.equal(localWithTrash.tone, 'warm');
  assert.equal(localWithTrash.badgeText, '待删 3 · 归档 1');

  // NAS 4 cloud sync states
  assert.equal(
    formatDeckExitQueuePill({
      source: 'synology',
      annotatedCount: 18,
      pendingDraftCount: 0,
      nasSyncState: 'idle',
    }).iconRole,
    'cloud_done',
  );
  assert.equal(
    formatDeckExitQueuePill({
      source: 'synology',
      annotatedCount: 18,
      pendingDraftCount: 4,
      nasSyncState: 'idle',
    }).secondaryText,
    '☁️ 待上云 4',
  );
  assert.equal(
    formatDeckExitQueuePill({
      source: 'synology',
      annotatedCount: 18,
      pendingDraftCount: 2,
      nasSyncState: 'syncing',
    }).iconRole,
    'cloud_sync',
  );
  assert.equal(
    formatDeckExitQueuePill({
      source: 'synology',
      annotatedCount: 18,
      pendingDraftCount: 2,
      nasSyncState: 'error',
    }).tone,
    'danger',
  );
});
