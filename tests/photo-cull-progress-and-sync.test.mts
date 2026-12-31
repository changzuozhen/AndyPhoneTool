import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createInitialDeckState,
  cullDeckReducer,
} from '../src/lib/photo-cull/cullEngine.ts';
import {
  buildProgressGridItemsAndRows,
  buildProgressQuickJumpSegments,
  computeDirectSeekWindowOffset,
  estimateBookmarkRawAnchorOffset,
  formatDeckProgressDisplay,
  resolveTargetJumpRequest,
} from '../src/lib/photo-cull/progressGridModel.ts';
import type { CullAsset, PendingMutation } from '../src/lib/photo-cull/types.ts';

function makeSynoAsset(idNum: number, overrides: Partial<CullAsset> = {}): CullAsset {
  return {
    id: `syno:shared:42:mock_${idNum}:${idNum}`,
    source: 'synology',
    mediaType: 'photo',
    filename: `MOCK_${String(idNum).padStart(4, '0')}.JPG`,
    uri: `https://demo.invalid/preview/${idNum}`,
    thumbUri: `https://demo.invalid/thumb/${idNum}`,
    width: 4000,
    height: 3000,
    createdAt: 1700000000000 + idNum * 1000,
    fileSize: 1024 * 1024,
    rating: 0,
    synologyItemIds: [idNum],
    ...overrides,
  };
}

test('DECIDE_CURRENT + MARK_MUTATIONS_CLOUD_SYNCED updates rating in-place, preserves history, and UNDO restores prevAssetRating', () => {
  const assets = [makeSynoAsset(1, { rating: 0 }), makeSynoAsset(2, { rating: 0 }), makeSynoAsset(3, { rating: 0 })];
  let state = createInitialDeckState(assets);

  state = cullDeckReducer(state, {
    type: 'DECIDE_CURRENT',
    decision: 'favorite',
    now: 1000,
  });
  assert.equal(state.currentIndex, 1);
  assert.equal(state.assets.length, 3);
  assert.equal(state.history.length, 1);
  assert.equal(state.history[0].prevAssetRating, 0);
  assert.equal(state.pendingMutations[assets[0].id]?.starRating, 5);
  assert.equal(state.assets[0].rating, 0);

  // Cloud sync finishes for asset 1 with matching starRating & mutationCreatedAt.
  state = cullDeckReducer(state, {
    type: 'MARK_MUTATIONS_CLOUD_SYNCED',
    syncedItems: [
      {
        assetId: assets[0].id,
        starRating: 5,
        mutationCreatedAt: 1000,
      },
    ],
  });
  // Length, order, currentIndex, reviewedIds, and history MUST stay intact.
  assert.equal(state.assets.length, 3);
  assert.deepEqual(
    state.assets.map((a) => a.id),
    assets.map((a) => a.id),
  );
  assert.equal(state.currentIndex, 1);
  assert.equal(state.reviewedIds[assets[0].id], 'favorite');
  assert.equal(state.history.length, 1);
  assert.equal(state.pendingMutations[assets[0].id], undefined);
  assert.equal(state.assets[0].rating, 5);

  // Redundant sync with same rating returns the exact state reference.
  const unchanged = cullDeckReducer(state, {
    type: 'MARK_MUTATIONS_CLOUD_SYNCED',
    syncedItems: [
      {
        assetId: assets[0].id,
        starRating: 5,
        mutationCreatedAt: 1000,
      },
    ],
  });
  assert.equal(unchanged, state);

  // Undo immediately after cloud sync restores index, reviewedIds, pendingMutations, and prevAssetRating.
  const undone = cullDeckReducer(state, { type: 'UNDO' });
  assert.equal(undone.currentIndex, 0);
  assert.equal(undone.reviewedIds[assets[0].id], undefined);
  assert.equal(undone.pendingMutations[assets[0].id], undefined);
  assert.equal(undone.assets[0].rating, 0);
  assert.equal(undone.history.length, 0);
});

test('MARK_MUTATIONS_CLOUD_SYNCED guards newer pending mutations and handles undefined prevAssetRating', () => {
  const a1 = makeSynoAsset(10, { rating: undefined });
  const a2 = makeSynoAsset(11, { rating: 0 });
  let state = createInitialDeckState([a1, a2]);

  // Decide a1 -> 3★ at t=100, then jump back and re-decide 1★ at t=200.
  state = cullDeckReducer(state, { type: 'DECIDE_CURRENT', decision: 'keep', now: 100 });
  state = cullDeckReducer(state, { type: 'JUMP_TO_INDEX', index: 0 });
  state = cullDeckReducer(state, { type: 'DECIDE_CURRENT', decision: 'trash', now: 200 });
  assert.equal(state.pendingMutations[a1.id]?.starRating, 1);
  assert.equal(state.pendingMutations[a1.id]?.createdAt, 200);

  // Stale cloud ack for t=100 (3★) must NOT clear newer pending or overwrite rating.
  const afterStale = cullDeckReducer(state, {
    type: 'MARK_MUTATIONS_CLOUD_SYNCED',
    syncedItems: [{ assetId: a1.id, starRating: 3, mutationCreatedAt: 100 }],
  });
  assert.equal(afterStale, state);
  assert.equal(afterStale.pendingMutations[a1.id]?.starRating, 1);

  // Same starRating but older timestamp also must NOT clear newer pending.
  const afterOlderSameStar = cullDeckReducer(state, {
    type: 'MARK_MUTATIONS_CLOUD_SYNCED',
    syncedItems: [{ assetId: a1.id, starRating: 1, mutationCreatedAt: 150 }],
  });
  assert.equal(afterOlderSameStar, state);

  // Matching newer timestamp clears pending and sets rating=1.
  const afterFresh = cullDeckReducer(state, {
    type: 'MARK_MUTATIONS_CLOUD_SYNCED',
    syncedItems: [{ assetId: a1.id, starRating: 1, mutationCreatedAt: 200 }],
  });
  assert.equal(afterFresh.pendingMutations[a1.id], undefined);
  assert.equal(afterFresh.assets[0].rating, 1);

  // Also test UPDATE_PENDING_STAR & RESCUE_PENDING capture prevAssetRating and undo cleanly.
  let s2 = createInitialDeckState([a1, a2]);
  s2 = cullDeckReducer(s2, { type: 'DECIDE_CURRENT', decision: 'keep', now: 500 });
  s2 = cullDeckReducer(s2, { type: 'UPDATE_PENDING_STAR', assetId: a1.id, starRating: 5, now: 600 });
  assert.equal(s2.history[1].prevAssetRating, undefined);
  s2 = cullDeckReducer(s2, { type: 'RESCUE_PENDING', assetId: a1.id });
  assert.equal(s2.history[2].kind, 'rescue');
  assert.equal(s2.history[2].prevAssetRating, undefined);

  // Undo back through rescue -> retag -> decide.
  s2 = cullDeckReducer(s2, { type: 'UNDO' });
  assert.equal(s2.pendingMutations[a1.id]?.starRating, 5);
  s2 = cullDeckReducer(s2, { type: 'UNDO' });
  assert.equal(s2.pendingMutations[a1.id]?.starRating, 3);
  s2 = cullDeckReducer(s2, { type: 'UNDO' });
  assert.equal(s2.currentIndex, 0);
  assert.equal(s2.assets[0].rating, undefined);
});

test('MARK_MUTATIONS_CLOUD_SYNCED updates rating even when pending was already absent', () => {
  const a1 = makeSynoAsset(21, { rating: 0 });
  const state = createInitialDeckState([a1]);
  const updated = cullDeckReducer(state, {
    type: 'MARK_MUTATIONS_CLOUD_SYNCED',
    syncedItems: [{ assetId: a1.id, starRating: 4, mutationCreatedAt: 300 }],
  });
  assert.equal(updated.assets[0].rating, 4);
  assert.equal(updated.currentIndex, 0);
  assert.equal(updated.history.length, 0);
});

test('DECIDE_CURRENT skip captures prevAssetRating and UNDO restores sessionSkippedIds', () => {
  const a1 = makeSynoAsset(31, { rating: 3 });
  let state = createInitialDeckState([a1]);
  state = cullDeckReducer(state, { type: 'DECIDE_CURRENT', decision: 'skip' });
  assert.equal(state.history[0].prevAssetRating, 3);
  assert.deepEqual(state.sessionSkippedIds, [a1.id]);

  const undone = cullDeckReducer(state, { type: 'UNDO' });
  assert.equal(undone.currentIndex, 0);
  assert.deepEqual(undone.sessionSkippedIds, []);
  assert.equal(undone.assets[0].rating, 3);
});

test('PREPEND_ASSETS deduplicates and shifts currentIndex to keep active card stable', () => {
  const a3 = makeSynoAsset(3);
  const a4 = makeSynoAsset(4);
  const state = createInitialDeckState([a3, a4], {}, {}, [], 1);
  assert.equal(state.assets[state.currentIndex].id, a4.id);

  // All duplicates -> returns exact same state reference.
  const noop = cullDeckReducer(state, { type: 'PREPEND_ASSETS', assets: [a3, a4] });
  assert.equal(noop, state);

  // Mix of duplicate + fresh + internal duplicate.
  const a1 = makeSynoAsset(1);
  const a2 = makeSynoAsset(2);
  const next = cullDeckReducer(state, {
    type: 'PREPEND_ASSETS',
    assets: [a1, a2, a2, a3],
  });
  assert.deepEqual(
    next.assets.map((a) => a.id),
    [a1.id, a2.id, a3.id, a4.id],
  );
  assert.equal(next.currentIndex, 3);
  assert.equal(next.assets[next.currentIndex].id, a4.id);
});

test('estimateBookmarkRawAnchorOffset prioritizes rawAnchorOffset, then windowStartOffset, then ratio', () => {
  assert.equal(
    estimateBookmarkRawAnchorOffset({
      currentIndex: 5,
      totalAtSave: 100,
      loadedOffset: 200,
      windowStartOffset: 500,
      rawAnchorOffset: 742.9,
    }),
    742,
  );
  assert.equal(
    estimateBookmarkRawAnchorOffset({
      currentIndex: 12,
      totalAtSave: 100,
      loadedOffset: 200,
      windowStartOffset: 300,
    }),
    312,
  );
  assert.equal(
    estimateBookmarkRawAnchorOffset({
      currentIndex: 25,
      totalAtSave: 100,
      loadedOffset: 400,
    }),
    100,
  );
  assert.equal(
    estimateBookmarkRawAnchorOffset({
      currentIndex: 7,
      totalAtSave: 0,
      loadedOffset: 0,
    }),
    7,
  );
});

test('computeDirectSeekWindowOffset chooses full start vs aligned sparse seek', () => {
  assert.deepEqual(
    computeDirectSeekWindowOffset({ targetRawOffset: 50, pageSize: 100 }),
    { shouldSparseSeek: false, startOffset: 0, pagesToFetch: 1 },
  );
  assert.deepEqual(
    computeDirectSeekWindowOffset({ targetRawOffset: 199, pageSize: 100 }),
    { shouldSparseSeek: false, startOffset: 0, pagesToFetch: 1 },
  );
  assert.deepEqual(
    computeDirectSeekWindowOffset({ targetRawOffset: 200, pageSize: 100 }),
    { shouldSparseSeek: true, startOffset: 100, pagesToFetch: 2 },
  );
  assert.deepEqual(
    computeDirectSeekWindowOffset({ targetRawOffset: 530, pageSize: 100 }),
    { shouldSparseSeek: true, startOffset: 400, pagesToFetch: 2 },
  );
  assert.deepEqual(
    computeDirectSeekWindowOffset({ targetRawOffset: 90, pageSize: 80, thresholdOffset: 80 }),
    { shouldSparseSeek: true, startOffset: 0, pagesToFetch: 2 },
  );
});

test('formatDeckProgressDisplay formats offset=0, sparse window, empty, and knownTotalCount cases', () => {
  const empty = formatDeckProgressDisplay({
    currentIndex: 0,
    deckCount: 0,
    windowStartOffset: 0,
    hasMoreAssets: false,
  });
  assert.equal(empty.chipLabel, '0/0');
  assert.equal(empty.detailLabel, '暂无可审照片');
  assert.equal(empty.progressRatio, 0);
  assert.equal(empty.currentGlobalNumber, 0);

  const head = formatDeckProgressDisplay({
    currentIndex: 4,
    deckCount: 60,
    windowStartOffset: 0,
    hasMoreAssets: true,
    knownTotalCount: 300,
  });
  assert.equal(head.chipLabel, '5/60+');
  assert.equal(head.detailLabel, '第 5 / 60（全库约 300） 张');
  assert.equal(head.currentGlobalNumber, 5);
  assert.equal(head.progressRatio, 5 / 300);

  const headWithAnnotated = formatDeckProgressDisplay({
    currentIndex: 4,
    deckCount: 60,
    windowStartOffset: 0,
    hasMoreAssets: true,
    knownTotalCount: 300,
    annotatedCount: 12,
  });
  assert.equal(headWithAnnotated.detailLabel, '第 5 / 60（全库约 300） 张 · 已标注 12 张');

  const sparse = formatDeckProgressDisplay({
    currentIndex: 9,
    deckCount: 120,
    windowStartOffset: 400,
    hasMoreAssets: true,
    knownTotalCount: 1000,
  });
  assert.equal(sparse.chipLabel, '#410/1000');
  assert.equal(sparse.detailLabel, '第 410 张（当前分段自 #401 起，共 120 张 / 总计约 1000）');
  assert.equal(sparse.currentGlobalNumber, 410);
  assert.equal(sparse.progressRatio, 410 / 1000);

  const sparseWithAnnotated = formatDeckProgressDisplay({
    currentIndex: 9,
    deckCount: 120,
    windowStartOffset: 400,
    hasMoreAssets: true,
    knownTotalCount: 1000,
    annotatedCount: 25.9,
  });
  assert.equal(
    sparseWithAnnotated.detailLabel,
    '第 410 张（当前分段自 #401 起，共 120 张 / 总计约 1000） · 已标注 25 张',
  );

  const sparseUnknownTotal = formatDeckProgressDisplay({
    currentIndex: 0,
    deckCount: 50,
    windowStartOffset: 200,
    hasMoreAssets: true,
  });
  assert.equal(sparseUnknownTotal.chipLabel, '#201+');
  assert.equal(sparseUnknownTotal.detailLabel, '第 201 张（当前分段自 #201 起，共 50 张+）');

  const emptyWithAnnotated = formatDeckProgressDisplay({
    currentIndex: 0,
    deckCount: 0,
    windowStartOffset: 0,
    hasMoreAssets: false,
    annotatedCount: 5,
  });
  assert.equal(emptyWithAnnotated.detailLabel, '暂无可审照片');
});

test('buildProgressGridItemsAndRows computes badges, filters, counts, rows, and activeRowIndex', () => {
  const assets = [
    makeSynoAsset(1, { rating: 0 }), // unreviewed
    makeSynoAsset(2, { rating: 5, burstTotal: 3 }), // cloud synced + burst
    makeSynoAsset(3, {
      rating: 0,
      synologyFiles: [
        { id: 3, filename: 'MOCK_0003.JPG', filesize: 100 },
        { id: 30, filename: 'MOCK_0003.ARW', filesize: 200 },
      ],
    }), // pending + group
    makeSynoAsset(4, { rating: 0 }), // reviewed via reviewedIds
    makeSynoAsset(5, { rating: 0 }), // unreviewed, current
  ];
  const pending: Record<string, PendingMutation> = {
    [assets[2].id]: {
      assetId: assets[2].id,
      asset: assets[2],
      decision: 'trash',
      starRating: 1,
      createdAt: 100,
    },
  };

  const allRes = buildProgressGridItemsAndRows({
    assets,
    currentIndex: 4,
    windowStartOffset: 100,
    reviewedIds: { [assets[3].id]: 'keep' },
    pendingMutations: pending,
    filter: 'all',
    numColumns: 2,
  });
  assert.deepEqual(allRes.counts, {
    all: 5,
    unreviewed: 2,
    reviewed: 3,
    burst_or_group: 2,
  });
  assert.equal(allRes.rows.length, 3);
  assert.equal(allRes.activeRowIndex, 2);
  assert.equal(allRes.items[0].globalNumber, 101);
  assert.equal(allRes.items[1].isCloudSynced, true);
  assert.equal(allRes.items[1].groupBadgeText, '连拍3');
  assert.equal(allRes.items[2].isPendingSync, true);
  assert.equal(allRes.items[2].effectiveStarRating, 1);
  assert.equal(allRes.items[2].groupBadgeText, '同组2');
  assert.equal(allRes.items[4].isCurrent, true);

  // When current item is filtered out, activeRowIndex falls back to closest row.
  const groupRes = buildProgressGridItemsAndRows({
    assets,
    currentIndex: 4,
    windowStartOffset: 0,
    reviewedIds: { [assets[3].id]: 'keep' },
    pendingMutations: pending,
    filter: 'burst_or_group',
    numColumns: 1,
  });
  assert.equal(groupRes.items.length, 2);
  assert.equal(groupRes.activeRowIndex, 1); // asset index 2 is closer to 4 than asset index 1
});

test('buildProgressQuickJumpSegments and resolveTargetJumpRequest handle window hits and sparse seeks', () => {
  const small = buildProgressQuickJumpSegments({
    deckCount: 20,
    windowStartOffset: 0,
    nextPageOffset: 20,
    hasMoreAssets: false,
  });
  assert.equal(small.length, 1);
  assert.equal(small[0].id, 'start');
  assert.equal(small[0].inLoadedWindow, true);
  assert.equal(small[0].targetDeckIndex, 0);

  const large = buildProgressQuickJumpSegments({
    deckCount: 100,
    windowStartOffset: 200,
    nextPageOffset: 300,
    hasMoreAssets: true,
    knownTotalCount: 1000,
  });
  assert.deepEqual(
    large.map((s) => s.id),
    ['start', 'pct_20', 'pct_40', 'pct_60', 'pct_80', 'end'],
  );
  assert.equal(large[0].inLoadedWindow, false);
  assert.equal(large[1].targetGlobalNumber, 200);
  assert.equal(large[1].inLoadedWindow, false);
  assert.equal(large[2].targetGlobalNumber, 400);
  assert.equal(large[2].inLoadedWindow, false);
  assert.equal(large[5].targetGlobalNumber, 1000);
  assert.equal(large[5].targetRawOffset, 999);

  // In-window check at windowStartOffset=200, deckCount=100 -> global #201..#300
  assert.deepEqual(
    resolveTargetJumpRequest({
      requestedOneBasedNumber: 250,
      deckCount: 100,
      windowStartOffset: 200,
      nextPageOffset: 300,
      knownTotalCount: 1000,
    }),
    { mode: 'in_window', deckIndex: 49 },
  );
  assert.deepEqual(
    resolveTargetJumpRequest({
      requestedOneBasedNumber: 5000,
      deckCount: 100,
      windowStartOffset: 200,
      nextPageOffset: 300,
      knownTotalCount: 1000,
    }),
    { mode: 'sparse_seek', targetRawOffset: 999 },
  );
  assert.deepEqual(
    resolveTargetJumpRequest({
      requestedOneBasedNumber: 0,
      deckCount: 100,
      windowStartOffset: 200,
      nextPageOffset: 300,
      knownTotalCount: 1000,
    }),
    { mode: 'sparse_seek', targetRawOffset: 0 },
  );
});
