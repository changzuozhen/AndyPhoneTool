import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildAllAnnotatedEntries,
  computeAnnotatedTabCounts,
  createInitialDeckState,
  cullDeckReducer,
  matchesAnnotatedReviewFilter,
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
