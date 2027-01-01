import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createInitialDeckState,
  cullDeckReducer,
  findNextFilteredIndex,
  getDeckQuickFilterLabel,
  matchesDeckQuickFilter,
  resolveBurstGroupRejectOthersIds,
  resolveCurrentAssetMark,
} from '../src/lib/photo-cull/cullEngine.ts';
import {
  DECK_LAYOUT_PRESETS,
  DECK_REJECT_VISUAL_MODE_LABELS,
  DEFAULT_DECK_DISPLAY_CONFIG,
  patchDeckDisplayConfig,
  sanitizeDeckDisplayConfig,
} from '../src/lib/photo-cull/deckDisplayModel.ts';
import { sanitizePreferencesBundleForSync } from '../src/lib/photo-cull/nasCullSync.ts';
import type { CullAsset, PendingMutation } from '../src/lib/photo-cull/types.ts';

function makeAsset(overrides: Partial<CullAsset> & { id: string }): CullAsset {
  return {
    source: 'local',
    mediaType: 'photo',
    filename: `${overrides.id}.JPG`,
    uri: `file:///photos/${overrides.id}.jpg`,
    width: 4000,
    height: 3000,
    createdAt: 1700000000000,
    fileSize: 4_000_000,
    ...overrides,
  };
}

function makePending(
  asset: CullAsset,
  overrides: Partial<PendingMutation> = {},
): PendingMutation {
  return {
    assetId: asset.id,
    asset,
    decision: 'keep',
    createdAt: 1700000001000,
    ...overrides,
  };
}

test('deckDisplayModel defaults rejectVisualMode to dim across presets and sanitizes legacy configs', () => {
  assert.deepEqual(DECK_REJECT_VISUAL_MODE_LABELS, {
    border: '红框',
    dim: '废片压暗',
    stamp: '斜角印章',
  });
  assert.equal(DEFAULT_DECK_DISPLAY_CONFIG.rejectVisualMode, 'dim');
  assert.equal(DECK_LAYOUT_PRESETS.balanced.rejectVisualMode, 'dim');
  assert.equal(DECK_LAYOUT_PRESETS.immersive.rejectVisualMode, 'dim');
  assert.equal(DECK_LAYOUT_PRESETS.professional.rejectVisualMode, 'dim');

  const legacyMissing = sanitizeDeckDisplayConfig({ imageFit: 'contain' });
  assert.equal(legacyMissing.rejectVisualMode, 'dim');
  assert.equal(legacyMissing.presetId, 'balanced');

  const invalidValue = sanitizeDeckDisplayConfig({ rejectVisualMode: 'glow' });
  assert.equal(invalidValue.rejectVisualMode, 'dim');

  const stampPatched = patchDeckDisplayConfig(DEFAULT_DECK_DISPLAY_CONFIG, {
    rejectVisualMode: 'stamp',
  });
  assert.equal(stampPatched.rejectVisualMode, 'stamp');
  assert.equal(stampPatched.presetId, 'custom');

  const restored = patchDeckDisplayConfig(stampPatched, { rejectVisualMode: 'dim' });
  assert.equal(restored.presetId, 'balanced');
});

test('getDeckQuickFilterLabel respects NAS Scheme A redline', () => {
  assert.equal(getDeckQuickFilterLabel('all', true), '全部');
  assert.equal(getDeckQuickFilterLabel('unreviewed', true), '未审');
  assert.equal(getDeckQuickFilterLabel('keep_plus', true), '3★+');
  assert.equal(getDeckQuickFilterLabel('rejected', true), '1★ 淘汰');
  assert.equal(getDeckQuickFilterLabel('rejected', true).includes('待删'), false);

  assert.equal(getDeckQuickFilterLabel('all', false), '全部');
  assert.equal(getDeckQuickFilterLabel('unreviewed', false), '未审');
  assert.equal(getDeckQuickFilterLabel('keep_plus', false), '保留+');
  assert.equal(getDeckQuickFilterLabel('rejected', false), '待删');
});

test('resolveCurrentAssetMark prioritizes pending > cloud > reviewed > sessionSkipped > none', () => {
  const nasAsset = makeAsset({ id: 'syno:shared:1:a:1', source: 'synology', rating: 5 });

  assert.deepEqual(
    resolveCurrentAssetMark({
      asset: nasAsset,
      pending: makePending(nasAsset, { decision: 'trash', starRating: 1 }),
      reviewedDecision: 'keep',
    }),
    { decision: 'trash', starRating: 1, isRejected: true, source: 'pending' },
  );

  // Explicit cloud unmark pending (starRating: 0)
  assert.deepEqual(
    resolveCurrentAssetMark({
      asset: nasAsset,
      pending: makePending(nasAsset, { decision: 'skip', starRating: 0 }),
    }),
    { decision: null, starRating: 0, isRejected: false, source: 'pending' },
  );

  // Cloud rating takes precedence over none
  assert.deepEqual(
    resolveCurrentAssetMark({ asset: nasAsset }),
    { decision: 'favorite', starRating: 5, isRejected: false, source: 'cloud' },
  );

  const nasRejected = makeAsset({ id: 'syno:shared:1:b:2', source: 'synology', rating: 1 });
  assert.deepEqual(
    resolveCurrentAssetMark({ asset: nasRejected }),
    { decision: 'trash', starRating: 1, isRejected: true, source: 'cloud' },
  );

  const localAsset = makeAsset({ id: 'local-1' });
  assert.deepEqual(
    resolveCurrentAssetMark({ asset: localAsset, reviewedDecision: 'trash' }),
    { decision: 'trash', starRating: null, isRejected: true, source: 'reviewed' },
  );
  assert.deepEqual(
    resolveCurrentAssetMark({ asset: localAsset, isSessionSkipped: true }),
    { decision: 'skip', starRating: null, isRejected: false, source: 'reviewed' },
  );
  assert.deepEqual(
    resolveCurrentAssetMark({ asset: localAsset }),
    { decision: null, starRating: null, isRejected: false, source: 'none' },
  );
});

test('matchesDeckQuickFilter and findNextFilteredIndex filter and wrap accurately', () => {
  const a0 = makeAsset({ id: 'a0' }); // unreviewed
  const a1 = makeAsset({ id: 'a1' }); // keep
  const a2 = makeAsset({ id: 'a2' }); // trash
  const a3 = makeAsset({ id: 'a3' }); // sessionSkipped
  const a4 = makeAsset({ id: 'a4', source: 'synology', rating: 5 }); // cloud favorite
  const assets = [a0, a1, a2, a3, a4];
  const reviewedIds = { a1: 'keep' as const, a2: 'trash' as const };
  const sessionSkippedIds = ['a3'];

  assert.equal(matchesDeckQuickFilter({ asset: a0, filterMode: 'unreviewed' }), true);
  assert.equal(
    matchesDeckQuickFilter({ asset: a3, isSessionSkipped: true, filterMode: 'unreviewed' }),
    true,
  );
  assert.equal(
    matchesDeckQuickFilter({ asset: a1, reviewedDecision: 'keep', filterMode: 'keep_plus' }),
    true,
  );
  assert.equal(matchesDeckQuickFilter({ asset: a4, filterMode: 'keep_plus' }), true);
  assert.equal(
    matchesDeckQuickFilter({ asset: a2, reviewedDecision: 'trash', filterMode: 'rejected' }),
    true,
  );
  assert.equal(matchesDeckQuickFilter({ asset: a4, filterMode: 'rejected' }), false);

  assert.equal(
    findNextFilteredIndex({
      assets,
      startIndex: 0,
      delta: 1,
      filterMode: 'rejected',
      reviewedIds,
      sessionSkippedIds,
    }),
    2,
  );
  assert.equal(
    findNextFilteredIndex({
      assets,
      startIndex: 3,
      delta: 1,
      filterMode: 'rejected',
      reviewedIds,
      sessionSkippedIds,
      wrap: false,
    }),
    -1,
  );
  assert.equal(
    findNextFilteredIndex({
      assets,
      startIndex: 3,
      delta: 1,
      filterMode: 'rejected',
      reviewedIds,
      sessionSkippedIds,
      wrap: true,
    }),
    2,
  );
  assert.equal(
    findNextFilteredIndex({
      assets,
      startIndex: 0,
      delta: -1,
      filterMode: 'keep_plus',
      reviewedIds,
      sessionSkippedIds,
      wrap: true,
    }),
    4,
  );
  assert.equal(
    findNextFilteredIndex({
      assets,
      startIndex: 2,
      delta: 0,
      filterMode: 'rejected',
      reviewedIds,
    }),
    2,
  );
  assert.equal(
    findNextFilteredIndex({
      assets: [],
      startIndex: 0,
      delta: 1,
      filterMode: 'all',
    }),
    -1,
  );
});

test('resolveBurstGroupRejectOthersIds returns siblings and unrejected subset', () => {
  const solo = makeAsset({ id: 'solo' });
  const b1 = makeAsset({ id: 'b1', burstGroupId: 'burst-1' });
  const b2 = makeAsset({ id: 'b2', burstGroupId: 'burst-1' });
  const b3 = makeAsset({ id: 'b3', burstGroupId: 'burst-1' });
  const b4 = makeAsset({ id: 'b4', burstGroupId: 'burst-1', source: 'synology', rating: 1 });
  const assets = [solo, b1, b2, b3, b4];

  assert.deepEqual(
    resolveBurstGroupRejectOthersIds({ assets, currentAsset: solo }),
    { totalInGroup: 0, otherIds: [], unrejectedOtherIds: [] },
  );

  assert.deepEqual(
    resolveBurstGroupRejectOthersIds({
      assets,
      currentAsset: b1,
      pendingMutations: {
        b2: makePending(b2, { decision: 'trash' }),
      },
      reviewedIds: {
        b3: 'keep',
      },
    }),
    {
      totalInGroup: 4,
      otherIds: ['b2', 'b3', 'b4'],
      unrejectedOtherIds: ['b3'],
    },
  );
});

test('UNMARK_ASSET clears local marks, writes 0-star pending for NAS cloud-rated assets, and supports UNDO', () => {
  const local = makeAsset({ id: 'local-1' });
  const nasCloud = makeAsset({ id: 'syno:shared:1:a:1', source: 'synology', rating: 3 });
  const nasDraft = makeAsset({ id: 'syno:shared:1:b:2', source: 'synology', rating: 0 });

  // 1) Local reviewed + pending
  let state = createInitialDeckState(
    [local, nasCloud, nasDraft],
    { 'local-1': 'trash' },
    { 'local-1': makePending(local, { decision: 'trash' }) },
    [],
    0,
  );
  state = cullDeckReducer(state, { type: 'UNMARK_ASSET', assetId: 'local-1' });
  assert.equal(state.reviewedIds['local-1'], undefined);
  assert.equal(state.pendingMutations['local-1'], undefined);
  state = cullDeckReducer(state, { type: 'UNDO' });
  assert.equal(state.reviewedIds['local-1'], 'trash');
  assert.equal(state.pendingMutations['local-1']?.decision, 'trash');

  // 2) Local sessionSkippedIds
  let skippedState = createInitialDeckState([local], {}, {}, ['local-1'], 0);
  skippedState = cullDeckReducer(skippedState, { type: 'UNMARK_ASSET', assetId: 'local-1' });
  assert.deepEqual(skippedState.sessionSkippedIds, []);
  skippedState = cullDeckReducer(skippedState, { type: 'UNDO' });
  assert.deepEqual(skippedState.sessionSkippedIds, ['local-1']);

  // 3) NAS cloud-rated asset sets starRating: 0 pending mutation
  let nasState = createInitialDeckState([nasCloud], {}, {}, [], 0);
  nasState = cullDeckReducer(nasState, {
    type: 'UNMARK_ASSET',
    assetId: nasCloud.id,
    isNasCloudRated: true,
    now: 999,
  });
  assert.equal(nasState.pendingMutations[nasCloud.id]?.starRating, 0);
  assert.equal(nasState.pendingMutations[nasCloud.id]?.decision, 'skip');
  assert.equal(nasState.pendingMutations[nasCloud.id]?.createdAt, 999);
  assert.equal(nasState.assets[0].rating, 0);
  nasState = cullDeckReducer(nasState, { type: 'UNDO' });
  assert.equal(nasState.pendingMutations[nasCloud.id], undefined);
  assert.equal(nasState.assets[0].rating, 3);

  // 4) NAS pending-only (not cloud-rated) clears pending without writing 0-star
  let draftState = createInitialDeckState(
    [nasDraft],
    { [nasDraft.id]: 'trash' },
    { [nasDraft.id]: makePending(nasDraft, { decision: 'trash', starRating: 1 }) },
    [],
    0,
  );
  draftState = cullDeckReducer(draftState, { type: 'UNMARK_ASSET', assetId: nasDraft.id });
  assert.equal(draftState.reviewedIds[nasDraft.id], undefined);
  assert.equal(draftState.pendingMutations[nasDraft.id], undefined);

  // 5) No-op when nothing to clear
  const cleanState = createInitialDeckState([local], {}, {}, [], 0);
  assert.equal(cullDeckReducer(cleanState, { type: 'UNMARK_ASSET', assetId: 'local-1' }), cleanState);
});

test('nasCullSync sanitizePreferencesBundleForSync preserves valid rejectVisualMode and defaults legacy payloads to dim', () => {
  const legacyBundle = sanitizePreferencesBundleForSync({
    deckDisplayByFormFactor: {
      phone: {
        updatedAt: 1000,
        value: { imageFit: 'contain' },
      },
    },
  });
  assert.equal(legacyBundle?.deckDisplayByFormFactor?.phone?.value.rejectVisualMode, 'dim');
  assert.equal(legacyBundle?.deckDisplayByFormFactor?.phone?.value.presetId, 'balanced');

  const stampBundle = sanitizePreferencesBundleForSync({
    deckDisplayByFormFactor: {
      tablet: {
        updatedAt: 2000,
        value: { ...DEFAULT_DECK_DISPLAY_CONFIG, rejectVisualMode: 'stamp' },
      },
    },
  });
  assert.equal(stampBundle?.deckDisplayByFormFactor?.tablet?.value.rejectVisualMode, 'stamp');
  assert.equal(stampBundle?.deckDisplayByFormFactor?.tablet?.value.presetId, 'custom');

  const invalidBundle = sanitizePreferencesBundleForSync({
    deckDisplayByFormFactor: {
      phone: {
        updatedAt: 3000,
        value: { ...DEFAULT_DECK_DISPLAY_CONFIG, rejectVisualMode: 'invalid' },
      },
    },
  });
  assert.equal(invalidBundle?.deckDisplayByFormFactor?.phone?.value.rejectVisualMode, 'dim');
  assert.equal(invalidBundle?.deckDisplayByFormFactor?.phone?.value.presetId, 'balanced');
});
