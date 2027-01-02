import assert from 'node:assert/strict';
import test from 'node:test';

import {
  findNextFilteredIndex,
  getDeckQuickFilterLabel,
  matchesDeckQuickFilter,
} from '../src/lib/photo-cull/cullEngine.ts';
import {
  DEMO_QUALITY_ANALYSIS_MAP,
  getDemoFaceDetectionResult,
  loadDemoAssets,
} from '../src/lib/photo-cull/demoProvider.ts';
import {
  QUALITY_ENGINE_VERSION,
  QUALITY_INDEX_DIR_NAME,
  QUALITY_INDEX_FILE_NAME,
  QUALITY_INDEX_MAX_BYTES,
  QUALITY_INDEX_MAX_ENTRIES,
  QUALITY_INDEX_SCHEMA_VERSION,
  QUALITY_INDEX_TTL_MS,
  QUALITY_SCAN_CHECKPOINT_KEY,
  buildAssetQualityFingerprint,
  parseAndPrunePersistedQualityIndex,
  sanitizeFalsePositiveAssetIds,
  sanitizeQualityResultForPersistence,
  sanitizeQualityScanCheckpoint,
  sanitizeQualityScanCheckpointMap,
  serializePersistedQualityIndex,
  summarizePersistedQualityIndex,
  type PersistedQualityIndexEntry,
  type QualityAnalysisResult,
} from '../src/lib/photo-cull/qualityIndexPolicy.ts';
import {
  QUALITY_AESTHETICS_LOW_THRESHOLD,
  QUALITY_BLUR_MILD_GLOBAL,
  QUALITY_BLUR_MILD_SUBJECT,
  QUALITY_BLUR_SEVERE_GLOBAL,
  QUALITY_BLUR_SEVERE_SUBJECT,
  QUALITY_BURST_SHARPNESS_RATIO,
  QUALITY_EXPOSURE_CLIP_HIGH_SEVERE,
  QUALITY_EXPOSURE_CLIP_LOW_SEVERE,
  QUALITY_NON_BURST_ADJACENT_WINDOW_MS,
  computeBurstGroupRankings,
  computeCompareAgreementRate,
  evaluateAssetQuality,
  getSuspectReasonLabel,
  resolveComparisonReference,
} from '../src/lib/photo-cull/qualityScoring.ts';
import type { CullAsset, DetectedFace, FaceDetectionResult } from '../src/lib/photo-cull/types.ts';

function makeAsset(overrides: Partial<CullAsset> = {}): CullAsset {
  return {
    id: 'local-1',
    source: 'local',
    mediaType: 'photo',
    filename: 'IMG_0001.JPG',
    uri: 'file:///IMG_0001.JPG',
    width: 4000,
    height: 3000,
    createdAt: 1_700_000_000_000,
    fileSize: 4_000_000,
    ...overrides,
  };
}

function makeQuality(overrides: Partial<QualityAnalysisResult> = {}): QualityAnalysisResult {
  return {
    assetId: 'local-1',
    globalSharpness: 160,
    regionSharpness: [],
    clipHigh: 0.02,
    clipLow: 0.02,
    meanLuma: 0.5,
    durationMs: 12,
    ...overrides,
  };
}

function makeFace(overrides: Partial<DetectedFace> = {}): DetectedFace {
  return {
    index: 1,
    box: { x: 0.3, y: 0.2, width: 0.25, height: 0.3 },
    center: { x: 0.425, y: 0.35 },
    eyeCenter: { x: 0.425, y: 0.31 },
    leftEyeOpenScore: 0.28,
    rightEyeOpenScore: 0.29,
    yawDeg: 0,
    rollDeg: 0,
    blinkSuspected: false,
    confidence: 0.99,
    ...overrides,
  };
}

function makeFaceResult(
  assetId: string,
  faces: DetectedFace[],
  precision: 'coarse' | 'full' = 'full',
): FaceDetectionResult {
  return {
    assetId,
    imageWidth: 4000,
    imageHeight: 3000,
    faces,
    durationMs: 10,
    precision,
  };
}

test('qualityIndexPolicy constants match Q1 contract', () => {
  assert.equal(QUALITY_INDEX_DIR_NAME, 'quality-index');
  assert.equal(QUALITY_INDEX_FILE_NAME, 'quality-index-v1.json');
  assert.equal(QUALITY_INDEX_MAX_ENTRIES, 20_000);
  assert.equal(QUALITY_INDEX_MAX_BYTES, 4 * 1024 * 1024);
  assert.equal(QUALITY_INDEX_TTL_MS, 60 * 24 * 60 * 60 * 1000);
  assert.equal(QUALITY_SCAN_CHECKPOINT_KEY, 'andy_tool_photo_cull_quality_scan_checkpoint_v1');
  assert.equal(QUALITY_ENGINE_VERSION, 1);
});

test('qualityIndexPolicy sanitizes sensitive fields and enforces numeric bounds', () => {
  assert.equal(
    buildAssetQualityFingerprint({ createdAt: 1700000000123.9, width: 4032.2, height: 3024.8, fileSize: 12345.6 }),
    '1700000000123:4032x3024:12345',
  );

  // Skip demo / empty / non-finite required fields
  assert.equal(sanitizeQualityResultForPersistence(makeQuality({ assetId: 'demo-1' })), null);
  assert.equal(sanitizeQualityResultForPersistence(makeQuality({ assetId: '  ' })), null);
  assert.equal(
    sanitizeQualityResultForPersistence(makeQuality({ globalSharpness: Number.NaN })),
    null,
  );

  const dirty = {
    ...makeQuality({
      assetId: 'syno:shared:99:stem:123',
      globalSharpness: 128.5,
      regionSharpness: [140, -5, Number.NaN, 120],
      clipHigh: 1.8,
      clipLow: -0.2,
      meanLuma: 0.45,
      aesthetics: { overall: 2.5, isUtility: false },
      nima: { technical: 11.2, aesthetic: -1, regionTechnical: [6.4, Number.POSITIVE_INFINITY] },
    }),
    filename: 'IMG_SECRET.JPG',
    uri: 'file:///private/var/mobile/secret.jpg',
    subtitle: '/Camera/PrivateTrip',
    albumName: 'FamilySecret',
    folderPath: '/volume1/photo/secret',
  } as unknown as QualityAnalysisResult;

  const entry = sanitizeQualityResultForPersistence(dirty, {
    fingerprint: '1700:4000x3000:100',
    nowMs: 50_000,
  });
  assert.ok(entry);
  assert.equal(entry.clipHigh, 1);
  assert.equal(entry.clipLow, 0);
  assert.deepEqual(entry.regionSharpness, [140, 0, 120]);
  assert.deepEqual(entry.aesthetics, { overall: 1, isUtility: false });
  assert.deepEqual(entry.nima, { technical: 10, aesthetic: 0, regionTechnical: [6.4] });
  assert.deepEqual(Object.keys(entry).sort(), [
    'aesthetics',
    'assetId',
    'clipHigh',
    'clipLow',
    'durationMs',
    'engineVersion',
    'fingerprint',
    'globalSharpness',
    'meanLuma',
    'nima',
    'regionSharpness',
    'updatedAt',
  ]);
  const raw = JSON.stringify(entry);
  for (const forbidden of ['IMG_SECRET', 'file:///', 'PrivateTrip', 'FamilySecret', 'volume1', 'folderPath', 'filename', 'uri']) {
    assert.equal(raw.includes(forbidden), false, `must not contain ${forbidden}`);
  }
});

test('qualityIndexPolicy handles corrupt JSON, TTL, engineVersion, maxEntries, maxBytes, and summary', () => {
  const nowMs = 100 * 24 * 60 * 60 * 1000;
  assert.deepEqual(parseAndPrunePersistedQualityIndex('{bad json', { nowMs }), {
    entries: {},
    corrupt: true,
    prunedCount: 0,
  });
  assert.deepEqual(
    parseAndPrunePersistedQualityIndex(
      JSON.stringify({ version: QUALITY_INDEX_SCHEMA_VERSION + 1, entries: {} }),
      { nowMs },
    ),
    { entries: {}, corrupt: true, prunedCount: 0 },
  );

  const eFreshLocal: PersistedQualityIndexEntry = {
    assetId: 'local-fresh',
    engineVersion: QUALITY_ENGINE_VERSION,
    globalSharpness: 120,
    regionSharpness: [150],
    clipHigh: 0.02,
    clipLow: 0.01,
    meanLuma: 0.5,
    durationMs: 10,
    updatedAt: nowMs - 1_000,
  };
  const eFreshSyno: PersistedQualityIndexEntry = {
    ...eFreshLocal,
    assetId: 'syno:shared:1:a:1',
    updatedAt: nowMs - 2_000,
  };
  const eExpired: PersistedQualityIndexEntry = {
    ...eFreshLocal,
    assetId: 'local-expired',
    updatedAt: nowMs - QUALITY_INDEX_TTL_MS - 1,
  };
  const eOldEngine: PersistedQualityIndexEntry = {
    ...eFreshLocal,
    assetId: 'local-old-engine',
    engineVersion: QUALITY_ENGINE_VERSION + 1,
    updatedAt: nowMs - 500,
  };

  const rawPayload = JSON.stringify({
    version: QUALITY_INDEX_SCHEMA_VERSION,
    engineVersion: QUALITY_ENGINE_VERSION,
    updatedAt: nowMs,
    entries: {
      [eFreshLocal.assetId]: eFreshLocal,
      [eFreshSyno.assetId]: eFreshSyno,
      [eExpired.assetId]: eExpired,
      [eOldEngine.assetId]: eOldEngine,
    },
  });

  const parsed = parseAndPrunePersistedQualityIndex(rawPayload, {
    nowMs,
    expectedEngineVersion: QUALITY_ENGINE_VERSION,
  });
  assert.equal(parsed.corrupt, false);
  assert.equal(parsed.prunedCount, 2);
  assert.deepEqual(Object.keys(parsed.entries).sort(), ['local-fresh', 'syno:shared:1:a:1']);

  const summary = summarizePersistedQualityIndex(rawPayload, rawPayload.length);
  assert.equal(summary.exists, true);
  assert.equal(summary.corrupt, false);
  assert.equal(summary.entryCount, 4);
  assert.equal(summary.localCount, 3);
  assert.equal(summary.synologyCount, 1);

  // maxEntries and maxBytes cap
  const many: Record<string, PersistedQualityIndexEntry> = {};
  for (let i = 0; i < 10; i += 1) {
    const id = `local-${i}`;
    many[id] = {
      ...eFreshLocal,
      assetId: id,
      updatedAt: nowMs - (10 - i) * 1000,
    };
  }
  const cappedEntries = serializePersistedQualityIndex(many, { nowMs, maxEntries: 3 });
  assert.deepEqual(Object.keys(cappedEntries.keptEntries).sort(), ['local-7', 'local-8', 'local-9']);

  const cappedBytes = serializePersistedQualityIndex(many, { nowMs, maxBytes: 550 });
  assert.ok(cappedBytes.byteLength <= 550);
  assert.ok(Object.keys(cappedBytes.keptEntries).length < 10);
});

test('qualityIndexPolicy sanitizes checkpoints and false positive asset IDs', () => {
  assert.equal(sanitizeQualityScanCheckpoint({ scopeKey: '', offset: 1, batchNumber: 1, engine: 'system', updatedAt: 1 }), null);
  const cp = sanitizeQualityScanCheckpoint({
    scopeKey: 'local:all',
    offset: 120.8,
    batchNumber: 2,
    engine: 'unknown' as 'system',
    totalKnown: 500,
    updatedAt: 12345,
  });
  assert.deepEqual(cp, {
    scopeKey: 'local:all',
    offset: 120,
    batchNumber: 2,
    engine: 'system',
    totalKnown: 500,
    updatedAt: 12345,
  });

  const cpMap = sanitizeQualityScanCheckpointMap({
    'local:all': cp,
    mismatch: { ...cp, scopeKey: 'other' },
  });
  assert.deepEqual(Object.keys(cpMap), ['local:all']);

  assert.deepEqual(
    sanitizeFalsePositiveAssetIds(['a1', ' demo-1 ', 'a1', '', 'syno:1:2', 123]),
    ['a1', 'syno:1:2'],
  );
});

test('getSuspectReasonLabel returns concise Chinese labels', () => {
  assert.equal(getSuspectReasonLabel('blur'), '失焦');
  assert.equal(getSuspectReasonLabel('blink'), '闭眼');
  assert.equal(getSuspectReasonLabel('exposure'), '曝光');
  assert.equal(getSuspectReasonLabel('burst_inferior'), '连拍次选');
  assert.equal(getSuspectReasonLabel('low_quality'), '低质量');
});

test('evaluateAssetQuality enforces blur thresholds and portrait bokeh subject-first protection', () => {
  const noFaceAsset = makeAsset({ id: 'no-face' });
  assert.equal(
    evaluateAssetQuality(noFaceAsset, makeQuality({ globalSharpness: QUALITY_BLUR_SEVERE_GLOBAL - 1 }), null).confidence,
    'high',
  );
  const mildNoFace = evaluateAssetQuality(
    noFaceAsset,
    makeQuality({ globalSharpness: QUALITY_BLUR_MILD_GLOBAL - 1 }),
    null,
  );
  assert.deepEqual(mildNoFace.reasons, ['blur']);
  assert.equal(mildNoFace.confidence, 'medium');
  assert.equal(
    evaluateAssetQuality(noFaceAsset, makeQuality({ globalSharpness: QUALITY_BLUR_MILD_GLOBAL + 20 }), null).confidence,
    null,
  );

  // Portrait shallow-DOF bokeh: blurry background but sharp face subject MUST NOT be flagged
  const portrait = makeAsset({ id: 'portrait' });
  const sharpFace = makeFaceResult('portrait', [makeFace({ blinkSuspected: false })], 'full');
  const bokehAssessment = evaluateAssetQuality(
    portrait,
    makeQuality({
      globalSharpness: QUALITY_BLUR_SEVERE_GLOBAL - 10,
      regionSharpness: [QUALITY_BLUR_MILD_SUBJECT + 40],
    }),
    sharpFace,
  );
  assert.deepEqual(bokehAssessment.reasons, []);
  assert.equal(bokehAssessment.confidence, null);

  // Both background and face severely blurred -> high confidence blur
  const bothBlur = evaluateAssetQuality(
    portrait,
    makeQuality({
      globalSharpness: QUALITY_BLUR_SEVERE_GLOBAL - 5,
      regionSharpness: [QUALITY_BLUR_SEVERE_SUBJECT - 5],
    }),
    sharpFace,
  );
  assert.deepEqual(bothBlur.reasons, ['blur']);
  assert.equal(bothBlur.confidence, 'high');

  // Sharp background but mildly soft face -> medium blur
  const softFace = evaluateAssetQuality(
    portrait,
    makeQuality({
      globalSharpness: QUALITY_BLUR_MILD_GLOBAL + 60,
      regionSharpness: [QUALITY_BLUR_MILD_SUBJECT - 10],
    }),
    sharpFace,
  );
  assert.deepEqual(softFace.reasons, ['blur']);
  assert.equal(softFace.confidence, 'medium');
});

test('evaluateAssetQuality handles blink precision, exposure extremes, and aesthetics', () => {
  const asset = makeAsset({ id: 'a-1' });
  const okQ = makeQuality({ assetId: 'a-1' });

  // All faces blinking in full precision -> high
  const allBlink = evaluateAssetQuality(
    asset,
    okQ,
    makeFaceResult('a-1', [makeFace({ blinkSuspected: true })], 'full'),
  );
  assert.deepEqual(allBlink.reasons, ['blink']);
  assert.equal(allBlink.confidence, 'high');

  // Partial blink -> medium
  const partBlink = evaluateAssetQuality(
    asset,
    okQ,
    makeFaceResult('a-1', [makeFace({ blinkSuspected: false }), makeFace({ index: 2, blinkSuspected: true })], 'full'),
  );
  assert.deepEqual(partBlink.reasons, ['blink']);
  assert.equal(partBlink.confidence, 'medium');

  // Coarse precision -> ignored for blink
  const coarseBlink = evaluateAssetQuality(
    asset,
    okQ,
    makeFaceResult('a-1', [makeFace({ blinkSuspected: true })], 'coarse'),
  );
  assert.deepEqual(coarseBlink.reasons, []);
  assert.equal(coarseBlink.confidence, null);

  // Overexposure > 60% -> high
  const overExp = evaluateAssetQuality(
    asset,
    makeQuality({ clipHigh: QUALITY_EXPOSURE_CLIP_HIGH_SEVERE + 0.05 }),
    null,
  );
  assert.deepEqual(overExp.reasons, ['exposure']);
  assert.equal(overExp.confidence, 'high');

  // Underexposure > 60% -> high
  const underExp = evaluateAssetQuality(
    asset,
    makeQuality({ clipLow: QUALITY_EXPOSURE_CLIP_LOW_SEVERE + 0.05 }),
    null,
  );
  assert.deepEqual(underExp.reasons, ['exposure']);
  assert.equal(underExp.confidence, 'high');

  // Low aesthetics / utility -> medium low_quality
  const lowAes = evaluateAssetQuality(
    asset,
    makeQuality({ aesthetics: { overall: QUALITY_AESTHETICS_LOW_THRESHOLD - 0.1, isUtility: false } }),
    null,
  );
  assert.deepEqual(lowAes.reasons, ['low_quality']);
  assert.equal(lowAes.confidence, 'medium');
});

test('computeBurstGroupRankings favors open-eye sharp frame and flags inferior frames', () => {
  const b1 = makeAsset({ id: 'b1', burstGroupId: 'g1', createdAt: 1000 });
  const b2 = makeAsset({ id: 'b2', burstGroupId: 'g1', createdAt: 1500 });
  const b3 = makeAsset({ id: 'b3', burstGroupId: 'g1', createdAt: 2000 });
  const assets = [b1, b2, b3];

  const qualityIndex: Record<string, QualityAnalysisResult> = {
    b1: makeQuality({ assetId: 'b1', globalSharpness: 180, regionSharpness: [200] }), // best open
    b2: makeQuality({ assetId: 'b2', globalSharpness: 180, regionSharpness: [205] }), // slightly sharper but BLINKING
    b3: makeQuality({
      assetId: 'b3',
      globalSharpness: 95,
      regionSharpness: [Math.floor(200 * QUALITY_BURST_SHARPNESS_RATIO) - 5],
    }), // open but < 0.55x sharpness
  };
  const faceIndex: Record<string, FaceDetectionResult> = {
    b1: makeFaceResult('b1', [makeFace({ blinkSuspected: false })], 'full'),
    b2: makeFaceResult('b2', [makeFace({ blinkSuspected: true })], 'full'),
    b3: makeFaceResult('b3', [makeFace({ blinkSuspected: false })], 'full'),
  };

  const rankings = computeBurstGroupRankings(assets, qualityIndex, faceIndex);
  const g1 = rankings.g1;
  assert.ok(g1);
  assert.equal(g1.bestAssetId, 'b1');

  const eval1 = evaluateAssetQuality(b1, qualityIndex.b1, faceIndex.b1, g1);
  assert.equal(eval1.reasons.includes('burst_inferior'), false);
  assert.equal(eval1.isBurstBest, true);

  const eval2 = evaluateAssetQuality(b2, qualityIndex.b2, faceIndex.b2, g1);
  assert.equal(eval2.reasons.includes('burst_inferior'), true);
  assert.equal(eval2.reasons.includes('blink'), true);
  assert.equal(eval2.confidence, 'high');

  const eval3 = evaluateAssetQuality(b3, qualityIndex.b3, faceIndex.b3, g1);
  assert.equal(eval3.reasons.includes('burst_inferior'), true);
  assert.equal(eval3.confidence, 'medium');
});

test('resolveComparisonReference covers burst, 10-min non-burst window, and no-reference cases', () => {
  const baseTs = 1_700_000_000_000;
  const b1 = makeAsset({ id: 'b1', burstGroupId: 'burst-a', createdAt: baseTs });
  const b2 = makeAsset({ id: 'b2', burstGroupId: 'burst-a', createdAt: baseTs + 500 });
  const b3 = makeAsset({ id: 'b3', burstGroupId: 'burst-a', createdAt: baseTs + 1000 });
  const soloBurst = makeAsset({ id: 'b-solo', burstGroupId: 'burst-solo', createdAt: baseTs + 2000 });

  const nPrev = makeAsset({ id: 'n-prev', createdAt: baseTs - 3 * 60_000 });
  const nMid = makeAsset({ id: 'n-mid', createdAt: baseTs });
  const nNext = makeAsset({ id: 'n-next', createdAt: baseTs + 4 * 60_000 });
  const nFar = makeAsset({
    id: 'n-far',
    createdAt: baseTs + 4 * 60_000 + QUALITY_NON_BURST_ADJACENT_WINDOW_MS + 60_000,
  });

  const qIndex: Record<string, QualityAnalysisResult> = {
    b1: makeQuality({ assetId: 'b1', regionSharpness: [90] }),
    b2: makeQuality({ assetId: 'b2', regionSharpness: [210] }),
    b3: makeQuality({ assetId: 'b3', regionSharpness: [150] }),
    'n-prev': makeQuality({ assetId: 'n-prev', globalSharpness: 110 }),
    'n-mid': makeQuality({ assetId: 'n-mid', globalSharpness: 50 }),
    'n-next': makeQuality({ assetId: 'n-next', globalSharpness: 200 }),
    'n-far': makeQuality({ assetId: 'n-far', globalSharpness: 220 }),
  };

  const assets = [b1, b2, b3, soloBurst, nPrev, nMid, nNext, nFar];

  // Burst reference picks highest-score non-self peer
  const burstRef = resolveComparisonReference(b1, assets, qIndex, {});
  assert.ok(burstRef);
  assert.equal(burstRef.mode, 'burst_best');
  assert.equal(burstRef.referenceAsset.id, 'b2');

  // When checking best itself, picks second best peer
  const burstBestSelfRef = resolveComparisonReference(b2, assets, qIndex, {});
  assert.ok(burstBestSelfRef);
  assert.equal(burstBestSelfRef.referenceAsset.id, 'b3');

  // Single-member burst returns null
  assert.equal(resolveComparisonReference(soloBurst, assets, qIndex, {}), null);

  // Non-burst picks higher-score neighbor within 10 minutes and exposes prev/next
  const adjRef = resolveComparisonReference(nMid, assets, qIndex, {});
  assert.ok(adjRef);
  assert.equal(adjRef.mode, 'adjacent_non_burst');
  assert.equal(adjRef.referenceAsset.id, 'n-next');
  assert.equal(adjRef.prevCandidate?.id, 'n-prev');
  assert.equal(adjRef.nextCandidate?.id, 'n-next');

  // Non-burst outside 10-minute window returns null
  assert.equal(resolveComparisonReference(nFar, assets, qIndex, {}), null);
});

test('resolveComparisonReference filters rejected/blurry suspects across ±10min window and sets referenceIsAlsoSuspect', () => {
  const baseTs = 1_700_000_000_000;
  const target = makeAsset({ id: 'target', createdAt: baseTs });
  const rejectedNear = makeAsset({ id: 'rej-near', createdAt: baseTs - 30_000 });
  const blurryNear = makeAsset({ id: 'blur-near', createdAt: baseTs + 30_000 });
  const mildSuspectSharper = makeAsset({ id: 'mild-sharp', createdAt: baseTs + 90_000 });
  const dismissedSuspect = makeAsset({ id: 'dismissed-near', createdAt: baseTs - 90_000 });
  const normalFarther = makeAsset({ id: 'normal-farther', createdAt: baseTs + 4 * 60_000 });

  const qIndex: Record<string, QualityAnalysisResult> = {
    target: makeQuality({ assetId: 'target', globalSharpness: 50 }),
    'rej-near': makeQuality({ assetId: 'rej-near', globalSharpness: 200 }),
    'blur-near': makeQuality({ assetId: 'blur-near', globalSharpness: 54 }), // <= 50 * 1.1 = 55 -> filtered!
    'mild-sharp': makeQuality({ assetId: 'mild-sharp', globalSharpness: 70 }), // > 55, still mild blur (< 80)
    'dismissed-near': makeQuality({ assetId: 'dismissed-near', globalSharpness: 52 }),
    'normal-farther': makeQuality({ assetId: 'normal-farther', globalSharpness: 180 }),
  };

  // 1) Normal neighbor farther in ±10m beats closer rejected & closer blurry suspect & >1.1x mild suspect
  const refWithNormal = resolveComparisonReference(
    target,
    [target, rejectedNear, blurryNear, mildSuspectSharper, normalFarther],
    qIndex,
    {},
    { rejectedAssetIds: new Set(['rej-near']) },
  );
  assert.ok(refWithNormal);
  assert.equal(refWithNormal.referenceAsset.id, 'normal-farther');
  assert.equal(refWithNormal.referenceIsAlsoSuspect, false);
  assert.deepEqual(
    refWithNormal.candidateAssets.map((c) => c.id),
    ['normal-farther', 'mild-sharp'],
  );

  // 2) Only >1.1x mild suspect survives -> fallback with referenceIsAlsoSuspect: true
  const refMildFallback = resolveComparisonReference(
    target,
    [target, rejectedNear, blurryNear, mildSuspectSharper],
    qIndex,
    {},
    { rejectedAssetIds: new Set(['rej-near']) },
  );
  assert.ok(refMildFallback);
  assert.equal(refMildFallback.referenceAsset.id, 'mild-sharp');
  assert.equal(refMildFallback.referenceIsAlsoSuspect, true);

  // 3) All neighbors rejected or <=1.1x blurry suspect -> returns null
  const refNone = resolveComparisonReference(
    target,
    [target, rejectedNear, blurryNear],
    qIndex,
    {},
    { rejectedAssetIds: new Set(['rej-near']) },
  );
  assert.equal(refNone, null);

  // 4) falsePositiveIds treats dismissed suspect as normal usable photo (not filtered by <=1.1x)
  const refWithDismissed = resolveComparisonReference(
    target,
    [target, blurryNear, dismissedSuspect, mildSuspectSharper],
    qIndex,
    {},
    {
      falsePositiveIds: new Set(['dismissed-near']),
      assessmentsById: {
        'blur-near': { assetId: 'blur-near', reasons: ['blur'], confidence: 'medium', summaryText: '失焦' },
        'mild-sharp': { assetId: 'mild-sharp', reasons: ['blur'], confidence: 'medium', summaryText: '失焦' },
        'dismissed-near': { assetId: 'dismissed-near', reasons: ['blur'], confidence: 'medium', summaryText: '失焦' },
      },
    },
  );
  assert.ok(refWithDismissed);
  assert.equal(refWithDismissed.referenceAsset.id, 'dismissed-near');
  assert.equal(refWithDismissed.referenceIsAlsoSuspect, false);
});

test('compare mode computes enginesAgree and computeCompareAgreementRate summarizes accurately', () => {
  const a1 = makeAsset({ id: 'c1' });
  const a2 = makeAsset({ id: 'c2' });
  const a3 = makeAsset({ id: 'c3' });
  const a4 = makeAsset({ id: 'c4' });

  // Both suspect
  const r1 = evaluateAssetQuality(
    a1,
    makeQuality({ globalSharpness: 20, nima: { technical: 2.5, aesthetic: 3.5 } }),
    null,
    null,
    'compare',
  );
  // Both healthy
  const r2 = evaluateAssetQuality(
    a2,
    makeQuality({ globalSharpness: 180, nima: { technical: 7.1, aesthetic: 6.8 } }),
    null,
    null,
    'compare',
  );
  // System suspect, NIMA healthy
  const r3 = evaluateAssetQuality(
    a3,
    makeQuality({ globalSharpness: 50, nima: { technical: 6.8, aesthetic: 6.5 } }),
    null,
    null,
    'compare',
  );
  // System healthy, NIMA missing -> not comparable
  const r4 = evaluateAssetQuality(
    a4,
    makeQuality({ globalSharpness: 180 }),
    null,
    null,
    'compare',
  );

  assert.equal(r1.enginesAgree, true);
  assert.equal(r2.enginesAgree, true);
  assert.equal(r3.enginesAgree, false);
  assert.equal(r4.enginesAgree, undefined);
  assert.ok(typeof r1.systemScore === 'number');
  assert.equal(r1.nimaScore, 2.5);

  const summary = computeCompareAgreementRate([r1, r2, r3, r4]);
  assert.deepEqual(summary, {
    comparableCount: 3,
    agreedCount: 2,
    disagreedCount: 1,
    systemOnlyCount: 1,
    nimaOnlyCount: 0,
    agreementRate: 0.67,
  });

  assert.equal(computeCompareAgreementRate([]).agreementRate, null);
});

test('cullEngine suspect quick filter is labeled and backward compatible', () => {
  assert.equal(getDeckQuickFilterLabel('suspect', true), '⚠ 疑点');
  assert.equal(getDeckQuickFilterLabel('suspect', false), '⚠ 疑点');

  const a0 = makeAsset({ id: 'a0' });
  const a1 = makeAsset({ id: 'a1' });
  const a2 = makeAsset({ id: 'a2' });
  const assets = [a0, a1, a2];

  // Omitted suspectAssetIds must safely return false
  assert.equal(matchesDeckQuickFilter({ asset: a1, filterMode: 'suspect' }), false);

  const suspectSet = new Set(['a1', 'a2']);
  assert.equal(matchesDeckQuickFilter({ asset: a0, filterMode: 'suspect', suspectAssetIds: suspectSet }), false);
  assert.equal(matchesDeckQuickFilter({ asset: a1, filterMode: 'suspect', suspectAssetIds: suspectSet }), true);

  assert.equal(
    findNextFilteredIndex({
      assets,
      startIndex: 0,
      delta: 1,
      filterMode: 'suspect',
      suspectAssetIds: suspectSet,
    }),
    1,
  );
  assert.equal(
    findNextFilteredIndex({
      assets,
      startIndex: 2,
      delta: 1,
      filterMode: 'suspect',
      suspectAssetIds: suspectSet,
      wrap: true,
    }),
    1,
  );
  assert.equal(
    findNextFilteredIndex({
      assets,
      startIndex: 0,
      delta: 1,
      filterMode: 'suspect',
    }),
    -1,
  );
});

test('DEMO_QUALITY_ANALYSIS_MAP aligns with demo assets and produces expected assessments', () => {
  const demoAssets = loadDemoAssets();
  const faceIndex: Record<string, FaceDetectionResult> = {};
  for (const asset of demoAssets) {
    faceIndex[asset.id] = getDemoFaceDetectionResult(asset);
  }
  const rankings = computeBurstGroupRankings(demoAssets, DEMO_QUALITY_ANALYSIS_MAP, faceIndex);
  const burst = rankings['burst-demo-1'];
  assert.ok(burst);
  assert.equal(burst.bestAssetId, 'demo-cam-3');

  const cam2 = demoAssets.find((a) => a.id === 'demo-cam-2')!;
  const cam2Eval = evaluateAssetQuality(cam2, DEMO_QUALITY_ANALYSIS_MAP['demo-cam-2'], faceIndex['demo-cam-2'], burst);
  assert.equal(cam2Eval.confidence, 'high');
  assert.ok(cam2Eval.reasons.includes('blink'));
  assert.ok(cam2Eval.reasons.includes('burst_inferior'));

  const cam3 = demoAssets.find((a) => a.id === 'demo-cam-3')!;
  const cam3Eval = evaluateAssetQuality(cam3, DEMO_QUALITY_ANALYSIS_MAP['demo-cam-3'], faceIndex['demo-cam-3'], burst);
  assert.equal(cam3Eval.confidence, null);
  assert.deepEqual(cam3Eval.reasons, []);

  const life = demoAssets.find((a) => a.id === 'demo-life-1')!;
  const lifeEval = evaluateAssetQuality(life, DEMO_QUALITY_ANALYSIS_MAP['demo-life-1'], faceIndex['demo-life-1']);
  assert.equal(lifeEval.confidence, 'high');
  assert.ok(lifeEval.reasons.includes('blur'));
  assert.ok(lifeEval.reasons.includes('exposure'));

  const std2x3 = demoAssets.find((a) => a.id === 'demo-std-2x3')!;
  const std2x3Eval = evaluateAssetQuality(std2x3, DEMO_QUALITY_ANALYSIS_MAP['demo-std-2x3'], faceIndex['demo-std-2x3']);
  assert.equal(std2x3Eval.confidence, null);
  assert.deepEqual(std2x3Eval.reasons, []);
});
