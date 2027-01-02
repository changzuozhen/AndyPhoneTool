import assert from 'node:assert/strict';
import test from 'node:test';

import type { QualityAssessment } from '../src/lib/photo-cull/qualityScoring.ts';
import {
  buildNormalizedSuspectEntries,
  buildQualityScanScopeSummary,
  classifySuspectResolution,
  planSafeBurstKeepBest,
  resolveScanTargetWindow,
  resolveSuspectStepNavigation,
  sortAssetsForUnifiedTimeline,
} from '../src/lib/photo-cull/suspectQueueModel.ts';
import type {
  CullAsset,
  CullDecision,
  PendingMutation,
} from '../src/lib/photo-cull/types.ts';

function makeAsset(overrides: Partial<CullAsset> = {}): CullAsset {
  return {
    id: 'syno:shared:1:a:1',
    source: 'synology',
    mediaType: 'photo',
    filename: 'IMG_0001.JPG',
    uri: 'https://example.invalid/1.jpg',
    width: 4000,
    height: 3000,
    createdAt: new Date(2026, 4, 17, 14, 22, 8).getTime(),
    fileSize: 4_000_000,
    rating: 0,
    ...overrides,
  };
}

function makeAssessment(
  assetId: string,
  confidence: 'high' | 'medium' | null = 'high',
  reasons: QualityAssessment['reasons'] = ['blur'],
): QualityAssessment {
  return {
    assetId,
    reasons: confidence ? reasons : [],
    confidence,
    summaryText: confidence ? '失焦' : '正常',
  };
}

function makePending(
  asset: CullAsset,
  decision: CullDecision,
  starRating?: number,
): PendingMutation {
  return {
    assetId: asset.id,
    asset,
    decision,
    ...(starRating !== undefined ? { starRating } : {}),
    createdAt: 1_700_000_000_000,
  };
}

test('resolveScanTargetWindow handles window, forward_200, forward_500, and album_all', () => {
  const win = resolveScanTargetWindow({
    rangeMode: 'window',
    windowStartOffset: 2640,
    windowCount: 160,
    deckCurrentIndex: 75,
    albumTotalCount: 5422,
  });
  assert.equal(win.startOffset, 2640);
  assert.equal(win.targetCount, 160);
  assert.equal(win.isExtendedFetch, false);
  assert.equal(win.plannedRangeLabel, '当前滑窗 #2641–#2800（160 / 共 5,422 张）');

  const fwd200 = resolveScanTargetWindow({
    rangeMode: 'forward_200',
    windowStartOffset: 2640,
    windowCount: 160,
    deckCurrentIndex: 75,
    albumTotalCount: 5422,
  });
  assert.equal(fwd200.startOffset, 2715);
  assert.equal(fwd200.targetCount, 200);
  assert.equal(fwd200.isExtendedFetch, true);
  assert.equal(fwd200.plannedRangeLabel, '往后扫 #2716–#2915（200 / 共 5,422 张）');

  const fwd500Tail = resolveScanTargetWindow({
    rangeMode: 'forward_500',
    windowStartOffset: 5000,
    windowCount: 160,
    deckCurrentIndex: 122,
    albumTotalCount: 5422,
  });
  assert.equal(fwd500Tail.startOffset, 5122);
  assert.equal(fwd500Tail.targetCount, 300);
  assert.equal(fwd500Tail.isExtendedFetch, true);

  const fwdUnknownTotal = resolveScanTargetWindow({
    rangeMode: 'forward_500',
    windowStartOffset: 100,
    windowCount: 160,
    deckCurrentIndex: 10,
    albumTotalCount: null,
  });
  assert.equal(fwdUnknownTotal.startOffset, 110);
  assert.equal(fwdUnknownTotal.targetCount, 500);
  assert.equal(fwdUnknownTotal.isExtendedFetch, true);

  const allAlbum = resolveScanTargetWindow({
    rangeMode: 'album_all',
    windowStartOffset: 2640,
    windowCount: 160,
    deckCurrentIndex: 75,
    albumTotalCount: 5422,
  });
  assert.equal(allAlbum.startOffset, 0);
  assert.equal(allAlbum.targetCount, 5422);
  assert.equal(allAlbum.isExtendedFetch, true);
  assert.equal(allAlbum.plannedRangeLabel, '全相册 #1–#5422（共 5,422 张）');

  const singleWindowNoExtension = resolveScanTargetWindow({
    rangeMode: 'album_all',
    windowStartOffset: 0,
    windowCount: 80,
    deckCurrentIndex: 0,
    albumTotalCount: 80,
  });
  assert.equal(singleWindowNoExtension.isExtendedFetch, false);
});

test('buildQualityScanScopeSummary formats active/short labels and scannedRange overrides', () => {
  const windowSummary = buildQualityScanScopeSummary({
    rangeMode: 'window',
    windowStartOffset: 2640,
    windowCount: 160,
    deckCurrentIndex: 10,
    albumTotalCount: 5422,
  });
  assert.equal(windowSummary.currentGlobalOffset, 2650);
  assert.equal(windowSummary.hasExtendedOptions, true);
  assert.equal(windowSummary.activeRangeLabel, '当前滑窗 #2641–#2800（160 / 共 5,422 张）');
  assert.equal(windowSummary.shortRangeLabel, '#2641–#2800 / 5,422');

  const scannedSummary = buildQualityScanScopeSummary({
    rangeMode: 'forward_500',
    windowStartOffset: 2640,
    windowCount: 160,
    deckCurrentIndex: 75,
    albumTotalCount: 5422,
    scannedRange: {
      startGlobalNumber: 2716,
      endGlobalNumber: 3215,
      count: 500,
    },
  });
  assert.equal(scannedSummary.activeRangeLabel, '已扫 #2716–#3215（500 / 共 5,422 张）');
  assert.equal(scannedSummary.shortRangeLabel, '#2716–#3215 / 5,422');

  const compactSummary = buildQualityScanScopeSummary({
    rangeMode: 'window',
    windowStartOffset: 0,
    windowCount: 160,
    deckCurrentIndex: 0,
    albumTotalCount: null,
  });
  assert.equal(compactSummary.hasExtendedOptions, false);
  assert.equal(compactSummary.shortRangeLabel, '共 160 张');
});

test('classifySuspectResolution enforces mutually exclusive 4 states', () => {
  assert.deepEqual(
    classifySuspectResolution({
      isNasMode: true,
      isFalsePositive: true,
      isRejected: true,
      decision: 'keep',
      starRating: 5,
    }),
    { status: 'rejected', statusLabel: '1★ 淘汰' },
  );

  assert.deepEqual(
    classifySuspectResolution({
      isNasMode: false,
      isFalsePositive: false,
      isRejected: true,
      decision: 'trash',
      starRating: null,
    }),
    { status: 'rejected', statusLabel: '待删' },
  );

  assert.deepEqual(
    classifySuspectResolution({
      isNasMode: true,
      isFalsePositive: true,
      isRejected: false,
      decision: 'keep',
      starRating: 3,
    }),
    { status: 'dismissed', statusLabel: '已排除' },
  );

  assert.deepEqual(
    classifySuspectResolution({
      isNasMode: true,
      isFalsePositive: false,
      isRejected: false,
      decision: 'favorite',
      starRating: 4,
    }),
    { status: 'kept', statusLabel: '4★ 保留' },
  );

  assert.deepEqual(
    classifySuspectResolution({
      isNasMode: false,
      isFalsePositive: false,
      isRejected: false,
      decision: 'keep',
      starRating: null,
    }),
    { status: 'kept', statusLabel: '已留' },
  );

  assert.deepEqual(
    classifySuspectResolution({
      isNasMode: true,
      isFalsePositive: false,
      isRejected: false,
      decision: 'skip',
      starRating: 0,
    }),
    { status: 'pending', statusLabel: null },
  );
});

test('sortAssetsForUnifiedTimeline and buildNormalizedSuspectEntries keep single ascending capture timeline', () => {
  const ts1 = new Date(2026, 4, 17, 14, 20, 1).getTime();
  const ts2 = new Date(2026, 4, 17, 14, 22, 8).getTime();
  const ts3 = new Date(2026, 4, 17, 14, 25, 0).getTime();

  const aMed = makeAsset({ id: 'a-med', createdAt: ts1, rating: 0 });
  const aHigh = makeAsset({ id: 'a-high', createdAt: ts2, rating: 0 });
  const aTieB = makeAsset({ id: 'a-tie-b', createdAt: ts2, rating: 4 });
  const aNormal = makeAsset({ id: 'a-normal', createdAt: ts2, rating: 0 });
  const aRejected = makeAsset({ id: 'a-rej', createdAt: ts3, rating: 1 });

  const globalNumberById = {
    'a-med': 2710,
    'a-high': 2716,
    'a-tie-b': 2717,
    'a-rej': 2720,
  };

  const rawInput = [aRejected, aTieB, aHigh, aMed];
  const sorted = sortAssetsForUnifiedTimeline(rawInput, globalNumberById);
  assert.deepEqual(
    sorted.map((a) => a.id),
    ['a-med', 'a-high', 'a-tie-b', 'a-rej'],
  );
  // Input array must not be mutated
  assert.equal(rawInput[0].id, 'a-rej');

  const entries = buildNormalizedSuspectEntries({
    assets: [aRejected, aTieB, aNormal, aHigh, aMed],
    assessmentsById: {
      'a-med': makeAssessment('a-med', 'medium', ['exposure']),
      'a-high': makeAssessment('a-high', 'high', ['blur']),
      'a-tie-b': makeAssessment('a-tie-b', 'high', ['blink']),
      'a-normal': makeAssessment('a-normal', null, []),
      'a-rej': makeAssessment('a-rej', 'medium', ['low_quality']),
    },
    isNasMode: true,
    falsePositiveIds: new Set(['a-med']),
    pendingMutations: {},
    reviewedIds: {},
    globalNumberById,
  });

  // Strictly unified timeline (medium -> high -> high -> medium), NOT grouped by confidence!
  assert.deepEqual(
    entries.map((e) => e.asset.id),
    ['a-med', 'a-high', 'a-tie-b', 'a-rej'],
  );
  assert.equal(entries[0].status, 'dismissed');
  assert.equal(entries[0].statusLabel, '已排除');
  assert.equal(entries[1].status, 'pending');
  assert.equal(entries[1].statusLabel, null);
  assert.equal(entries[1].captureTimeLabel, '05-17 14:22:08');
  assert.equal(entries[1].positionLabel, '#2716 · 05-17 14:22');
  assert.equal(entries[2].status, 'kept');
  assert.equal(entries[2].statusLabel, '4★ 保留');
  assert.equal(entries[3].status, 'rejected');
  assert.equal(entries[3].statusLabel, '1★ 淘汰');

  // Missing globalNumberById falls back to full timestamp positionLabel
  const noNumEntries = buildNormalizedSuspectEntries({
    assets: [aHigh],
    assessmentsById: { 'a-high': makeAssessment('a-high', 'high') },
    isNasMode: false,
    falsePositiveIds: new Set(),
    pendingMutations: {},
    reviewedIds: {},
  });
  assert.equal(noNumEntries[0].globalNumber, null);
  assert.equal(noNumEntries[0].positionLabel, '05-17 14:22:08');
});

test('resolveSuspectStepNavigation handles prev/next/after_decision without silent 1/N wrap', () => {
  const ordered = ['s1', 's2', 's3', 's4'];

  // prev at start -> at_start, no wrap
  assert.deepEqual(
    resolveSuspectStepNavigation({
      orderedSuspectIds: ordered,
      currentSuspectId: 's1',
      mode: 'prev',
      pendingIdSet: new Set(ordered),
    }),
    { nextAssetId: null, boundary: 'at_start', wrappedToRemainingPending: false },
  );

  // prev in middle -> previous item
  assert.deepEqual(
    resolveSuspectStepNavigation({
      orderedSuspectIds: ordered,
      currentSuspectId: 's3',
      mode: 'prev',
      pendingIdSet: new Set(ordered),
    }),
    { nextAssetId: 's2', boundary: 'none', wrappedToRemainingPending: false },
  );

  // next at tail when earlier pending remains -> jumps to first remaining pending with wrappedToRemainingPending=true
  assert.deepEqual(
    resolveSuspectStepNavigation({
      orderedSuspectIds: ordered,
      currentSuspectId: 's4',
      mode: 'next',
      pendingIdSet: new Set(['s2', 's4']),
    }),
    { nextAssetId: 's2', boundary: 'none', wrappedToRemainingPending: true },
  );

  // next at tail when NO earlier pending remains -> all_resolved (never silently wraps to s1!)
  assert.deepEqual(
    resolveSuspectStepNavigation({
      orderedSuspectIds: ordered,
      currentSuspectId: 's4',
      mode: 'next',
      pendingIdSet: new Set(['s4']),
    }),
    { nextAssetId: null, boundary: 'all_resolved', wrappedToRemainingPending: false },
  );

  // next on empty list -> at_end
  assert.deepEqual(
    resolveSuspectStepNavigation({
      orderedSuspectIds: [],
      currentSuspectId: null,
      mode: 'next',
      pendingIdSet: new Set(),
    }),
    { nextAssetId: null, boundary: 'at_end', wrappedToRemainingPending: false },
  );

  // after_decision: picks forward pending first, then earlier pending, then all_resolved
  assert.deepEqual(
    resolveSuspectStepNavigation({
      orderedSuspectIds: ordered,
      currentSuspectId: 's2',
      mode: 'after_decision',
      pendingIdSet: new Set(['s1', 's2', 's4']),
    }),
    { nextAssetId: 's4', boundary: 'none', wrappedToRemainingPending: false },
  );

  assert.deepEqual(
    resolveSuspectStepNavigation({
      orderedSuspectIds: ordered,
      currentSuspectId: 's3',
      mode: 'after_decision',
      pendingIdSet: new Set(['s1', 's3']),
    }),
    { nextAssetId: 's1', boundary: 'none', wrappedToRemainingPending: true },
  );

  assert.deepEqual(
    resolveSuspectStepNavigation({
      orderedSuspectIds: ordered,
      currentSuspectId: 's3',
      mode: 'after_decision',
      pendingIdSet: new Set(['s3']),
    }),
    { nextAssetId: null, boundary: 'all_resolved', wrappedToRemainingPending: false },
  );
});

test('planSafeBurstKeepBest protects >=3★/keep/favorite best frame and skips protected/dismissed/rejected peers', () => {
  const best4Star = makeAsset({ id: 'b-best', rating: 4 });
  const best2Star = makeAsset({ id: 'b-best-2', rating: 2 });
  const best0Star = makeAsset({ id: 'b-best-0', rating: 0 });
  const peer5Star = makeAsset({ id: 'p-5star', rating: 5 });
  const peer2Star = makeAsset({ id: 'p-2star', rating: 2 });
  const peerDismissed = makeAsset({ id: 'p-dismissed', rating: 0 });
  const peerRejected = makeAsset({ id: 'p-rejected', rating: 1 });
  const peerUnrated = makeAsset({ id: 'p-unrated', rating: 0 });

  const assetsById = new Map<string, CullAsset>([
    [best4Star.id, best4Star],
    [best2Star.id, best2Star],
    [best0Star.id, best0Star],
    [peer5Star.id, peer5Star],
    [peer2Star.id, peer2Star],
    [peerDismissed.id, peerDismissed],
    [peerRejected.id, peerRejected],
    [peerUnrated.id, peerUnrated],
  ]);

  const planNas4StarBest = planSafeBurstKeepBest({
    bestAssetId: best4Star.id,
    rankedAssetIds: [
      best4Star.id,
      peer5Star.id,
      peer2Star.id,
      peerDismissed.id,
      peerRejected.id,
      peerUnrated.id,
    ],
    assetsById,
    isNasMode: true,
    falsePositiveIds: new Set([peerDismissed.id]),
    pendingMutations: {},
    reviewedIds: {},
  });
  assert.deepEqual(planNas4StarBest, {
    keepAssetId: best4Star.id,
    shouldWriteKeepMark: false,
    rejectAssetIds: [peerUnrated.id],
    protectedCount: 2,
  });

  // 2★ best upgrades to 3★ (shouldWriteKeepMark = true)
  const planNas2StarBest = planSafeBurstKeepBest({
    bestAssetId: best2Star.id,
    rankedAssetIds: [best2Star.id, peerUnrated.id],
    assetsById,
    isNasMode: true,
    falsePositiveIds: new Set(),
    pendingMutations: {},
    reviewedIds: {},
  });
  assert.equal(planNas2StarBest.shouldWriteKeepMark, true);
  assert.deepEqual(planNas2StarBest.rejectAssetIds, [peerUnrated.id]);

  // Pending 3★ on best0Star -> shouldWriteKeepMark = false
  const planPendingKeep = planSafeBurstKeepBest({
    bestAssetId: best0Star.id,
    rankedAssetIds: [best0Star.id, peerUnrated.id],
    assetsById,
    isNasMode: true,
    falsePositiveIds: new Set(),
    pendingMutations: {
      [best0Star.id]: makePending(best0Star, 'keep', 3),
    },
    reviewedIds: {},
  });
  assert.equal(planPendingKeep.shouldWriteKeepMark, false);

  // Local mode: reviewed keep/favorite protects both best and peers
  const localBest = makeAsset({ id: 'l-best', source: 'local', rating: undefined });
  const localFavPeer = makeAsset({ id: 'l-fav', source: 'local', rating: undefined });
  const localPlainPeer = makeAsset({ id: 'l-plain', source: 'local', rating: undefined });
  const localMap = new Map<string, CullAsset>([
    [localBest.id, localBest],
    [localFavPeer.id, localFavPeer],
    [localPlainPeer.id, localPlainPeer],
  ]);
  const localPlan = planSafeBurstKeepBest({
    bestAssetId: localBest.id,
    rankedAssetIds: [localBest.id, localFavPeer.id, localPlainPeer.id],
    assetsById: localMap,
    isNasMode: false,
    falsePositiveIds: new Set(),
    pendingMutations: {},
    reviewedIds: {
      [localBest.id]: 'keep',
      [localFavPeer.id]: 'favorite',
    },
  });
  assert.deepEqual(localPlan, {
    keepAssetId: localBest.id,
    shouldWriteKeepMark: false,
    rejectAssetIds: [localPlainPeer.id],
    protectedCount: 1,
  });
});
