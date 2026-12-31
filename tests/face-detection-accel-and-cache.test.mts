import assert from 'node:assert/strict';
import test from 'node:test';

import { resolveFaceInspectPillModel } from '../src/lib/photo-cull/cullEngine.ts';
import {
  FaceDetectionLruQueue,
  planFaceDetectionWindowOffsets,
} from '../src/lib/photo-cull/faceDetectionQueue.ts';
import {
  buildAssetFaceFingerprint,
  FACE_INDEX_MAX_BYTES,
  FACE_INDEX_MAX_ENTRIES,
  FACE_INDEX_SCHEMA_VERSION,
  FACE_INDEX_TTL_MS,
  parseAndPrunePersistedFaceIndex,
  sanitizeFaceResultForPersistence,
  serializePersistedFaceIndex,
  summarizePersistedFaceIndex,
  type PersistedFaceIndexEntry,
} from '../src/lib/photo-cull/faceIndexPolicy.ts';
import type { DetectedFace, FaceDetectionResult } from '../src/lib/photo-cull/types.ts';

function makeFace(overrides: Partial<DetectedFace> = {}): DetectedFace {
  return {
    index: 0,
    box: { x: 0.2, y: 0.15, width: 0.3, height: 0.35 },
    center: { x: 0.35, y: 0.325 },
    eyeCenter: { x: 0.35, y: 0.28 },
    leftEyeOpenScore: 0.92,
    rightEyeOpenScore: 0.88,
    yawDeg: 4.5,
    rollDeg: -2.1,
    blinkSuspected: false,
    confidence: 0.97,
    ...overrides,
  };
}

function makeResult(overrides: Partial<FaceDetectionResult> = {}): FaceDetectionResult {
  return {
    assetId: 'local-asset-1',
    imageWidth: 4000,
    imageHeight: 3000,
    faces: [makeFace()],
    durationMs: 28,
    precision: 'full',
    ...overrides,
  };
}

test('faceIndexPolicy builds deterministic numeric fingerprints', () => {
  assert.equal(
    buildAssetFaceFingerprint({
      createdAt: 1700000000123.9,
      width: 4032.7,
      height: 3024.2,
      fileSize: 3456789.5,
    }),
    '1700000000123:4032x3024:3456789',
  );
  assert.equal(buildAssetFaceFingerprint({}), '0:0x0:0');
  assert.equal(
    buildAssetFaceFingerprint({ createdAt: Number.NaN, width: -1, height: Number.POSITIVE_INFINITY, fileSize: 0 }),
    '0:-1x0:0',
  );
});

test('sanitizeFaceResultForPersistence skips coarse/demo/empty and strips sensitive fields', () => {
  assert.equal(
    sanitizeFaceResultForPersistence(makeResult({ precision: 'coarse' }), '1:2x3:4', 1000),
    null,
  );
  assert.equal(
    sanitizeFaceResultForPersistence(makeResult({ assetId: 'demo-1' }), '1:2x3:4', 1000),
    null,
  );
  assert.equal(
    sanitizeFaceResultForPersistence(makeResult({ assetId: '   ' }), '1:2x3:4', 1000),
    null,
  );

  const dirtyResult = {
    ...makeResult({ assetId: 'syno:shared:12:stem:99' }),
    filename: 'IMG_0001.JPG',
    uri: 'file:///private/var/mobile/photo.jpg',
    subtitle: '/Camera/FamilyTrip',
    albumName: 'SecretAlbum',
    faces: [
      {
        ...makeFace(),
        name: 'Alice',
        uri: 'https://nas.example.local/thumb',
        filename: 'secret.jpg',
        box: { x: 0.1, y: 0.2, width: 0.3, height: 0.4, extra: 'nope' },
        center: { x: 0.25, y: 0.4, label: 'center-label' },
        eyeCenter: { x: 0.25, y: 0.35, note: 'eye-note' },
      },
    ],
  } as unknown as FaceDetectionResult;

  const entry = sanitizeFaceResultForPersistence(dirtyResult, '1700:4000x3000:512', 99999);
  assert.ok(entry);
  assert.deepEqual(Object.keys(entry).sort(), [
    'assetId',
    'durationMs',
    'faces',
    'fingerprint',
    'imageHeight',
    'imageWidth',
    'updatedAt',
  ]);
  const serialized = JSON.stringify(entry);
  assert.equal(serialized.includes('IMG_0001'), false);
  assert.equal(serialized.includes('file:///'), false);
  assert.equal(serialized.includes('FamilyTrip'), false);
  assert.equal(serialized.includes('SecretAlbum'), false);
  assert.equal(serialized.includes('Alice'), false);
  assert.equal(serialized.includes('nas.example'), false);
  assert.equal(serialized.includes('extra'), false);
  assert.equal(serialized.includes('center-label'), false);
  assert.equal(serialized.includes('eye-note'), false);
});

test('parseAndPrunePersistedFaceIndex handles empty, corrupt, TTL, maxEntries, and maxBytes', () => {
  const nowMs = 10_000_000_000;

  assert.deepEqual(parseAndPrunePersistedFaceIndex(null, { nowMs }), {
    entries: {},
    corrupt: false,
    prunedCount: 0,
  });
  assert.deepEqual(parseAndPrunePersistedFaceIndex('   ', { nowMs }), {
    entries: {},
    corrupt: false,
    prunedCount: 0,
  });
  assert.deepEqual(parseAndPrunePersistedFaceIndex('{broken json', { nowMs }), {
    entries: {},
    corrupt: true,
    prunedCount: 0,
  });
  assert.deepEqual(
    parseAndPrunePersistedFaceIndex(JSON.stringify({ version: 999, entries: {} }), { nowMs }),
    { entries: {}, corrupt: true, prunedCount: 0 },
  );

  const fresh = sanitizeFaceResultForPersistence(makeResult({ assetId: 'local-fresh' }), '1:1x1:1', nowMs - 1000)!;
  const newer = sanitizeFaceResultForPersistence(makeResult({ assetId: 'syno:shared:1:a:2' }), '2:1x1:1', nowMs - 100)!;
  const expired = sanitizeFaceResultForPersistence(
    makeResult({ assetId: 'local-expired' }),
    '3:1x1:1',
    nowMs - FACE_INDEX_TTL_MS - 1,
  )!;
  const demoEntry = { ...fresh, assetId: 'demo-sneaky' };

  const rawPayload = JSON.stringify({
    version: FACE_INDEX_SCHEMA_VERSION,
    updatedAt: nowMs,
    entries: {
      'local-fresh': { ...fresh, filename: 'should-be-stripped.jpg' },
      'syno:shared:1:a:2': newer,
      'local-expired': expired,
      'demo-sneaky': demoEntry,
    },
  });

  const parsed = parseAndPrunePersistedFaceIndex(rawPayload, {
    nowMs,
    maxEntries: 1,
    ttlMs: FACE_INDEX_TTL_MS,
  });
  assert.equal(parsed.corrupt, false);
  assert.deepEqual(Object.keys(parsed.entries), ['syno:shared:1:a:2']);
  assert.equal(parsed.prunedCount, 3);

  const parsedStrip = parseAndPrunePersistedFaceIndex(rawPayload, {
    nowMs,
    maxEntries: 10,
    ttlMs: FACE_INDEX_TTL_MS,
  });
  assert.equal(JSON.stringify(parsedStrip.entries).includes('should-be-stripped'), false);

  // maxBytes shrinking drops oldest entries cleanly
  const many: Record<string, PersistedFaceIndexEntry> = {};
  for (let i = 0; i < 20; i += 1) {
    const id = `local-item-${String(i).padStart(2, '0')}`;
    many[id] = sanitizeFaceResultForPersistence(makeResult({ assetId: id }), `${i}:10x10:10`, nowMs + i * 10)!;
  }
  const serialized = serializePersistedFaceIndex(many, {
    nowMs,
    maxEntries: 20,
    maxBytes: 1200,
  });
  assert.ok(serialized.byteLength <= 1200);
  const keptIds = Object.keys(serialized.keptEntries);
  assert.ok(keptIds.length > 0 && keptIds.length < 20);
  // Newest entry must be retained
  assert.ok(keptIds.includes('local-item-19'));
  assert.equal(keptIds.includes('local-item-00'), false);
});

test('summarizePersistedFaceIndex reports local vs synology counts, bounds, and corruption', () => {
  const empty = summarizePersistedFaceIndex(null, 0);
  assert.equal(empty.exists, false);
  assert.equal(empty.corrupt, false);
  assert.equal(empty.maxEntries, FACE_INDEX_MAX_ENTRIES);
  assert.equal(empty.maxBytes, FACE_INDEX_MAX_BYTES);

  const corrupt = summarizePersistedFaceIndex('not-json', 42);
  assert.equal(corrupt.exists, true);
  assert.equal(corrupt.corrupt, true);
  assert.equal(corrupt.fileBytes, 42);

  const raw = JSON.stringify({
    version: FACE_INDEX_SCHEMA_VERSION,
    updatedAt: 5000,
    entries: {
      'local-1': sanitizeFaceResultForPersistence(makeResult({ assetId: 'local-1' }), '1:1x1:1', 1000),
      'local-2': sanitizeFaceResultForPersistence(makeResult({ assetId: 'local-2' }), '2:1x1:1', 3000),
      'syno:shared:5:img:10': sanitizeFaceResultForPersistence(makeResult({ assetId: 'syno:shared:5:img:10' }), '3:1x1:1', 2000),
    },
  });
  const summary = summarizePersistedFaceIndex(raw, 789);
  assert.equal(summary.exists, true);
  assert.equal(summary.corrupt, false);
  assert.equal(summary.fileBytes, 789);
  assert.equal(summary.entryCount, 3);
  assert.equal(summary.localCount, 2);
  assert.equal(summary.synologyCount, 1);
  assert.equal(summary.oldestUpdatedAt, 1000);
  assert.equal(summary.newestUpdatedAt, 3000);
});

test('planFaceDetectionWindowOffsets returns exact forward and backward priority windows', () => {
  assert.deepEqual(planFaceDetectionWindowOffsets('forward'), [
    { offset: 0, priority: 0 },
    { offset: 1, priority: 1 },
    { offset: 2, priority: 2 },
    { offset: 3, priority: 3 },
    { offset: 4, priority: 4 },
    { offset: -1, priority: 5 },
    { offset: -2, priority: 6 },
  ]);
  assert.deepEqual(planFaceDetectionWindowOffsets('backward'), [
    { offset: 0, priority: 0 },
    { offset: -1, priority: 1 },
    { offset: -2, priority: 2 },
    { offset: -3, priority: 3 },
    { offset: -4, priority: 4 },
    { offset: 1, priority: 5 },
    { offset: 2, priority: 6 },
  ]);
});

test('FaceDetectionLruQueue upgrades coarse stage to full without dropping waiters', async () => {
  const queue = new FaceDetectionLruQueue({ maxConcurrency: 1 });
  let resolveFull!: (value: FaceDetectionResult | null) => void;
  let runCount = 0;

  const events: string[] = [];
  const unsubscribe = queue.subscribeState(() => {
    events.push(`tick:${queue.isAssetActiveOrPending('syno:1') ? 'active' : 'idle'}`);
  });

  const firstResults: (FaceDetectionResult['precision'] | undefined)[] = [];
  const waiterResults: (FaceDetectionResult['precision'] | undefined)[] = [];

  queue.scheduleWindow(
    [
      {
        assetId: 'syno:1',
        priority: 0,
        run: (emitStage) => {
          runCount += 1;
          emitStage?.(makeResult({ assetId: 'syno:1', precision: 'coarse', durationMs: 11 }));
          return new Promise<FaceDetectionResult | null>((resolve) => {
            resolveFull = resolve;
          });
        },
      },
    ],
    (res) => firstResults.push(res.precision),
  );

  assert.equal(queue.isAssetActiveOrPending('syno:1'), true);
  assert.deepEqual(firstResults, ['coarse']);

  // Second scheduleWindow while inFlight must immediately deliver cached coarse AND register waiter for full
  queue.scheduleWindow(
    [
      {
        assetId: 'syno:1',
        priority: 0,
        run: async () => makeResult({ assetId: 'syno:1', precision: 'full' }),
      },
    ],
    (res) => waiterResults.push(res.precision),
  );

  assert.equal(runCount, 1);
  assert.deepEqual(waiterResults, ['coarse']);

  resolveFull(makeResult({ assetId: 'syno:1', precision: 'full', durationMs: 42 }));
  await new Promise((r) => setTimeout(r, 10));

  assert.deepEqual(firstResults, ['coarse', 'full']);
  assert.deepEqual(waiterResults, ['coarse', 'full']);
  assert.equal(queue.getCached('syno:1')?.precision, 'full');
  assert.equal(queue.isAssetActiveOrPending('syno:1'), false);
  assert.ok(events.includes('tick:active'));
  assert.ok(events.includes('tick:idle'));

  unsubscribe();
});

test('FaceDetectionLruQueue retries upgrade when only coarse is cached and supports removeByPrefix', async () => {
  const queue = new FaceDetectionLruQueue({ maxConcurrency: 2 });
  queue.setCached(makeResult({ assetId: 'syno:2', precision: 'coarse' }));
  queue.setCached(makeResult({ assetId: 'local:2', precision: 'full' }));

  // Full must not be downgraded by coarse
  queue.setCached(makeResult({ assetId: 'local:2', precision: 'coarse' }));
  assert.equal(queue.getCached('local:2')?.precision, 'full');

  const seen: string[] = [];
  let upgraded = false;
  queue.scheduleWindow(
    [
      {
        assetId: 'syno:2',
        priority: 0,
        run: async () => {
          upgraded = true;
          return makeResult({ assetId: 'syno:2', precision: 'full' });
        },
      },
    ],
    (res) => seen.push(`${res.assetId}:${res.precision}`),
  );

  await new Promise((r) => setTimeout(r, 10));
  assert.equal(upgraded, true);
  assert.deepEqual(seen, ['syno:2:coarse', 'syno:2:full']);

  queue.removeByPrefix('syno:');
  assert.equal(queue.getCached('syno:2'), null);
  assert.equal(queue.getCached('local:2')?.precision, 'full');
});

test('resolveFaceInspectPillModel supports pendingLatch, detecting, coarseOnly, and legacy states', () => {
  assert.deepEqual(
    resolveFaceInspectPillModel({
      faces: [],
      inspectActive: false,
      activeFaceIndex: 0,
      pendingLatch: true,
    }),
    {
      visible: true,
      mainLabel: '即将聚焦…',
      hasBlinkWarning: false,
      showNextChevron: false,
      showCloseButton: true,
      isDetecting: true,
      isPendingLatch: true,
    },
  );

  assert.deepEqual(
    resolveFaceInspectPillModel({
      faces: [],
      inspectActive: false,
      activeFaceIndex: 0,
      detecting: true,
    }),
    {
      visible: true,
      mainLabel: '识脸中…',
      hasBlinkWarning: false,
      showNextChevron: false,
      showCloseButton: false,
      isDetecting: true,
      isPendingLatch: false,
    },
  );

  assert.deepEqual(
    resolveFaceInspectPillModel({
      faces: [],
      inspectActive: true,
      activeFaceIndex: 0,
      detecting: true,
      faceTrackLocked: true,
    }),
    {
      visible: true,
      mainLabel: '识脸中…',
      hasBlinkWarning: false,
      showNextChevron: false,
      showCloseButton: true,
      isDetecting: true,
      isPendingLatch: false,
      faceTrackLocked: true,
    },
  );

  assert.deepEqual(
    resolveFaceInspectPillModel({
      faces: [],
      inspectActive: false,
      activeFaceIndex: 0,
    }),
    {
      visible: false,
      mainLabel: '',
      hasBlinkWarning: false,
      showNextChevron: false,
      showCloseButton: false,
    },
  );

  assert.deepEqual(
    resolveFaceInspectPillModel({
      faces: [makeFace()],
      inspectActive: false,
      activeFaceIndex: 0,
      coarseOnly: true,
    }),
    {
      visible: true,
      mainLabel: '验脸',
      hasBlinkWarning: false,
      showNextChevron: false,
      showCloseButton: false,
      isCoarse: true,
    },
  );
});
