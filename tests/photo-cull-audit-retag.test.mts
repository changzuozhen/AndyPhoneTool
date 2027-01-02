import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildAllAnnotatedEntries,
  buildDeckCompletionSummaryModel,
  computeAnnotatedTabCounts,
  countTopUndoBatchSize,
  createInitialDeckState,
  cullDeckReducer,
  findNextFilteredIndex,
  formatCompactUndoAction,
  formatLastActionLabel,
  matchesAnnotatedReviewFilter,
  matchesDeckQuickFilter,
  resolvePostDecisionFilteredIndex,
} from '../src/lib/photo-cull/cullEngine.ts';
import type { CullAsset } from '../src/lib/photo-cull/types.ts';

function makeAsset(overrides: Partial<CullAsset> & { id: string }): CullAsset {
  return {
    source: 'synology',
    mediaType: 'photo',
    filename: `${overrides.id}.JPG`,
    uri: `https://nas.example/${overrides.id}.jpg`,
    width: 4000,
    height: 3000,
    createdAt: 1700000000000,
    fileSize: 4_000_000,
    rating: 0,
    ...overrides,
  };
}

test('buildAllAnnotatedEntries includes cloud-synced NAS stars and local keep decisions', () => {
  const synoSynced = makeAsset({ id: 'syno:shared:1:a:1', rating: 5, createdAt: 300 });
  const synoOneStar = makeAsset({ id: 'syno:shared:1:b:2', rating: 1, createdAt: 200 });
  const synoUnrated = makeAsset({ id: 'syno:shared:1:c:3', rating: 0, createdAt: 100 });

  const entries = buildAllAnnotatedEntries({
    source: 'synology',
    loadedAssets: [synoSynced, synoOneStar, synoUnrated],
    reviewedIds: {},
    pendingMutations: {},
  });
  assert.equal(entries.length, 2);
  assert.equal(entries[0].assetId, synoSynced.id);
  assert.equal(entries[0].isCloudSynced, true);
  assert.equal(entries[0].starRating, 5);
  assert.equal(entries[1].assetId, synoOneStar.id);
  assert.equal(entries[1].starRating, 1);

  const counts = computeAnnotatedTabCounts(entries);
  assert.equal(counts.all, 2);
  assert.equal(counts.star_5, 1);
  assert.equal(counts.star_1, 1);
  assert.equal(matchesAnnotatedReviewFilter(entries[0], 'star_5'), true);
  assert.equal(matchesAnnotatedReviewFilter(entries[1], 'star_1'), true);
});

test('RETAG_ASSET supports NAS cloud-synced retag to 3-star and revert to 0-star with UNDO', () => {
  const syncedOneStar = makeAsset({ id: 'syno:shared:1:one:1', rating: 1 });
  const initial = createInitialDeckState([syncedOneStar], {}, {}, []);

  // 已上云 1★ 一键救回为 3★ 入库
  const rescued = cullDeckReducer(initial, {
    type: 'RETAG_ASSET',
    assetId: syncedOneStar.id,
    asset: syncedOneStar,
    target: { kind: 'nas_star', starRating: 3 },
    now: 5000,
  });
  assert.equal(rescued.pendingMutations[syncedOneStar.id]?.starRating, 3);
  assert.equal(rescued.reviewedIds[syncedOneStar.id], 'keep');
  assert.equal(rescued.history.length, 1);

  // 一键撤回至 0★ 未标星
  const cleared = cullDeckReducer(rescued, {
    type: 'RETAG_ASSET',
    assetId: syncedOneStar.id,
    asset: syncedOneStar,
    target: { kind: 'nas_star', starRating: 0 },
    now: 6000,
  });
  assert.equal(cleared.pendingMutations[syncedOneStar.id]?.starRating, 0);
  assert.equal(cleared.reviewedIds[syncedOneStar.id], undefined);
  assert.equal(cleared.assets[0].rating, 0);

  // 撤销回上一步 3★
  const undone = cullDeckReducer(cleared, { type: 'UNDO' });
  assert.equal(undone.pendingMutations[syncedOneStar.id]?.starRating, 3);
  assert.equal(undone.reviewedIds[syncedOneStar.id], 'keep');
});

test('RETAG_ASSET supports local keep <-> trash <-> favorite <-> unreviewed transitions', () => {
  const localAsset = makeAsset({ id: 'local-1', source: 'local', rating: undefined });
  const initial = createInitialDeckState([localAsset], { 'local-1': 'keep' }, {}, []);

  const toTrash = cullDeckReducer(initial, {
    type: 'RETAG_ASSET',
    assetId: 'local-1',
    asset: localAsset,
    target: { kind: 'local_decision', decision: 'trash' },
    now: 1000,
  });
  assert.equal(toTrash.reviewedIds['local-1'], 'trash');
  assert.equal(toTrash.pendingMutations['local-1']?.decision, 'trash');

  const toUnreviewed = cullDeckReducer(toTrash, {
    type: 'RETAG_ASSET',
    assetId: 'local-1',
    asset: localAsset,
    target: { kind: 'local_decision', decision: 'unreviewed' },
    now: 2000,
  });
  assert.equal(toUnreviewed.reviewedIds['local-1'], undefined);
  assert.equal(toUnreviewed.pendingMutations['local-1'], undefined);
});

test('DECIDE_CURRENT skip preserves existing active mark on local and NAS cards (#9 P0-3)', () => {
  const local1 = makeAsset({ id: 'local-marked', source: 'local', rating: undefined });
  const local2 = makeAsset({ id: 'local-next', source: 'local', rating: undefined });
  const initialLocal = createInitialDeckState(
    [local1, local2],
    { 'local-marked': 'favorite' },
    {
      'local-marked': {
        assetId: 'local-marked',
        asset: local1,
        decision: 'favorite',
        targetAlbumName: '精选集',
        createdAt: 100,
      },
    },
    [],
  );

  const afterSkipLocal = cullDeckReducer(initialLocal, {
    type: 'DECIDE_CURRENT',
    decision: 'skip',
    now: 500,
  });
  assert.equal(afterSkipLocal.currentIndex, 1);
  assert.equal(afterSkipLocal.reviewedIds['local-marked'], 'favorite');
  assert.equal(afterSkipLocal.pendingMutations['local-marked']?.decision, 'favorite');
  assert.equal(afterSkipLocal.pendingMutations['local-marked']?.targetAlbumName, '精选集');
  assert.equal(afterSkipLocal.sessionSkippedIds.includes('local-marked'), false);
  assert.equal(
    afterSkipLocal.history[afterSkipLocal.history.length - 1]?.capsuleLabel,
    '保持已标 · 跳过',
  );

  const undoneLocal = cullDeckReducer(afterSkipLocal, { type: 'UNDO' });
  assert.equal(undoneLocal.currentIndex, 0);
  assert.equal(undoneLocal.reviewedIds['local-marked'], 'favorite');
  assert.equal(undoneLocal.pendingMutations['local-marked']?.decision, 'favorite');

  // Unmarked card skip still records sessionSkippedIds
  const afterSkipUnmarked = cullDeckReducer(afterSkipLocal, {
    type: 'DECIDE_CURRENT',
    decision: 'skip',
    now: 600,
  });
  assert.equal(afterSkipUnmarked.sessionSkippedIds.includes('local-next'), true);
});

test('RETAG_BATCH and batchId support atomic single-step UNDO and accurate undo copy (#9 P0-6)', () => {
  const a1 = makeAsset({ id: 'b-1', source: 'local', rating: undefined });
  const a2 = makeAsset({ id: 'b-2', source: 'local', rating: undefined });
  const a3 = makeAsset({ id: 'b-3', source: 'local', rating: undefined });
  const initial = createInitialDeckState([a1, a2, a3], {}, {}, []);

  // Local single retag copy must never say "未标星"
  const singleLocalTrash = cullDeckReducer(initial, {
    type: 'RETAG_ASSET',
    assetId: 'b-1',
    asset: a1,
    target: { kind: 'local_decision', decision: 'trash' },
    now: 1000,
  });
  const topTrash = singleLocalTrash.history[singleLocalTrash.history.length - 1];
  assert.equal(formatCompactUndoAction(topTrash), '改标 待删');
  assert.equal(formatLastActionLabel(topTrash), '改标 待删 · b-1.JPG');
  assert.equal(formatCompactUndoAction(topTrash).includes('未标星'), false);

  const singleLocalAlbum = cullDeckReducer(singleLocalTrash, {
    type: 'RETAG_ASSET',
    assetId: 'b-1',
    asset: a1,
    target: { kind: 'local_decision', decision: 'favorite', targetAlbumName: '宝宝成长' },
    now: 1100,
  });
  const topAlbum = singleLocalAlbum.history[singleLocalAlbum.history.length - 1];
  assert.equal(formatCompactUndoAction(topAlbum), '改标 归入「宝宝成长」');

  // Batch burst keep-best-reject-others via RETAG_BATCH unwinds in ONE UNDO!
  const afterBatch = cullDeckReducer(initial, {
    type: 'RETAG_BATCH',
    batchId: 'burst:g1:1200',
    advanceToIndex: 3,
    now: 1200,
    items: [
      {
        assetId: 'b-1',
        asset: a1,
        target: { kind: 'local_decision', decision: 'keep' },
      },
      {
        assetId: 'b-2',
        asset: a2,
        target: { kind: 'local_decision', decision: 'trash' },
      },
      {
        assetId: 'b-3',
        asset: a3,
        target: { kind: 'local_decision', decision: 'trash' },
      },
    ],
  });
  assert.equal(afterBatch.currentIndex, 3);
  assert.equal(afterBatch.history.length, 3);
  const topBatchSize = countTopUndoBatchSize(afterBatch.history);
  const topBatchEntry = afterBatch.history[afterBatch.history.length - 1];
  assert.equal(topBatchSize, 3);
  assert.equal(formatCompactUndoAction(topBatchEntry, topBatchSize), '改标 待删 (3张)');
  assert.equal(formatLastActionLabel(topBatchEntry, topBatchSize), '改标 待删 · 批量 3 张');
  assert.equal(afterBatch.reviewedIds['b-1'], 'keep');
  assert.equal(afterBatch.reviewedIds['b-2'], 'trash');
  assert.equal(afterBatch.reviewedIds['b-3'], 'trash');

  const undoneOnce = cullDeckReducer(afterBatch, { type: 'UNDO' });
  assert.equal(undoneOnce.history.length, 0);
  assert.equal(undoneOnce.currentIndex, 0);
  assert.deepEqual(undoneOnce.reviewedIds, {});
  assert.deepEqual(undoneOnce.pendingMutations, {});
});

test('falsePositiveIds filtering, resolvePostDecisionFilteredIndex, and buildDeckCompletionSummaryModel', () => {
  const s1 = makeAsset({ id: 's-1', rating: 0 });
  const s2 = makeAsset({ id: 's-2', rating: 0 });
  const s3 = makeAsset({ id: 's-3', rating: 3 });
  const suspectIds = new Set(['s-1', 's-2']);
  const fpIds = new Set(['s-1']);

  // s-1 is flagged false positive -> excluded from suspect quick filter
  assert.equal(
    matchesDeckQuickFilter({
      filterMode: 'suspect',
      asset: s1,
      pending: null,
      suspectAssetIds: suspectIds,
      falsePositiveIds: fpIds,
    }),
    false,
  );
  assert.equal(
    matchesDeckQuickFilter({
      filterMode: 'suspect',
      asset: s2,
      pending: null,
      suspectAssetIds: suspectIds,
      falsePositiveIds: fpIds,
    }),
    true,
  );
  assert.equal(
    findNextFilteredIndex({
      assets: [s1, s2, s3],
      startIndex: 0,
      delta: 1,
      filterMode: 'suspect',
      pendingMutations: {},
      reviewedIds: {},
      suspectAssetIds: suspectIds,
      falsePositiveIds: fpIds,
    }),
    1,
  );

  // resolvePostDecisionFilteredIndex jumps to next unreviewed asset when current card gets marked
  const resolved = resolvePostDecisionFilteredIndex({
    assets: [s1, s2, s3],
    decidedIndex: 0,
    predictedIndex: 1,
    filterMode: 'unreviewed',
    pendingMutations: {
      's-1': { assetId: 's-1', asset: s1, decision: 'keep', starRating: 3, createdAt: 10 },
    },
    reviewedIds: { 's-1': 'keep', 's-3': 'keep' },
    sessionSkippedIds: [],
  });
  assert.deepEqual(resolved, { targetIndex: 1, wrapped: false, exhausted: false });

  // Completion summary model: empty scope vs Local trash audit vs NAS pending sync
  const emptySummary = buildDeckCompletionSummaryModel({
    source: 'synology',
    deckAssets: [],
    loadedAssets: [],
    pendingMutations: {},
    reviewedIds: {},
    sessionSkippedIds: [],
  });
  assert.equal(emptySummary.isOriginallyEmptyScope, true);
  assert.equal(emptySummary.actions[0]?.id, 'back_home');

  const l1 = makeAsset({ id: 'l-1', source: 'local', rating: undefined });
  const l2 = makeAsset({ id: 'l-2', source: 'local', rating: undefined });
  const localDoneWithTrash = buildDeckCompletionSummaryModel({
    source: 'local',
    deckAssets: [l1, l2],
    loadedAssets: [l1, l2],
    pendingMutations: {
      'l-1': { assetId: 'l-1', asset: l1, decision: 'trash', createdAt: 10 },
    },
    reviewedIds: { 'l-1': 'trash', 'l-2': 'keep' },
    sessionSkippedIds: [],
    trashBytes: 8_500_000,
  });
  assert.equal(localDoneWithTrash.isOriginallyEmptyScope, false);
  assert.equal(localDoneWithTrash.actions[0]?.id, 'audit_trash_or_one_star');
  assert.equal(localDoneWithTrash.actions[0]?.primary, true);
  assert.match(localDoneWithTrash.subtitle, /最近删除/);
});
