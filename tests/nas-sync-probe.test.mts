import assert from 'node:assert/strict';
import test from 'node:test';

import {
  countProbeStatuses,
  evaluateAlbumFilterCompatibility,
  evaluateUnratedCrossCheck,
  formatProbeReportMarkdown,
  sanitizeShortDeviceTag,
  summarizeRatingDistribution,
  type NasSyncProbeReport,
} from '../src/lib/diagnostics/nasSyncProbeLogic.ts';

test('evaluateUnratedCrossCheck passes only when math matches and all sampled ratings are 0', () => {
  const ok = evaluateUnratedCrossCheck({
    totalCount: 100,
    ratedCount: 25,
    unratedCount: 75,
    returnedRatings: [0, 0, 0],
  });
  assert.equal(ok.exactMatch, true);
  assert.equal(ok.delta, 0);

  const mismatchCount = evaluateUnratedCrossCheck({
    totalCount: 100,
    ratedCount: 25,
    unratedCount: 70,
    returnedRatings: [0, 0],
  });
  assert.equal(mismatchCount.exactMatch, false);
  assert.equal(mismatchCount.delta, -5);

  const leakyItem = evaluateUnratedCrossCheck({
    totalCount: 100,
    ratedCount: 25,
    unratedCount: 75,
    returnedRatings: [0, 3],
  });
  assert.equal(leakyItem.exactMatch, false);
  assert.equal(leakyItem.allReturnedItemsZero, false);
});

test('evaluateAlbumFilterCompatibility distinguishes rejection, silent ignore, and real scoping', () => {
  const rejected = evaluateAlbumFilterCompatibility({
    albumItemCount: 30,
    globalRatedCount: 200,
    success: false,
    albumProbeCount: null,
    sampleItemCount: 0,
    errorCode: 120,
  });
  assert.equal(rejected.verdict, 'error_rejected');
  assert.equal(rejected.errorCode, 120);

  const ignoredLargerThanAlbum = evaluateAlbumFilterCompatibility({
    albumItemCount: 30,
    globalRatedCount: 200,
    success: true,
    albumProbeCount: 200,
    sampleItemCount: 15,
  });
  assert.equal(ignoredLargerThanAlbum.verdict, 'silently_ignored_global');

  const scoped = evaluateAlbumFilterCompatibility({
    albumItemCount: 80,
    globalRatedCount: 200,
    success: true,
    albumProbeCount: 12,
    sampleItemCount: 12,
  });
  assert.equal(scoped.verdict, 'scoped_or_supported');
});

test('summarizeRatingDistribution computes buckets and mismatch count', () => {
  const dist = summarizeRatingDistribution([0, 1, 2, 3, 4, 5, 5, 9]);
  assert.equal(dist.total, 8);
  assert.deepEqual(dist.byStar, {
    '0': 1,
    '1': 1,
    '2': 1,
    '3': 1,
    '4': 1,
    '5': 2,
    other: 1,
  });
  assert.equal(dist.mismatchAgainst([1, 2, 3, 4, 5]), 2);
  assert.equal(dist.mismatchAgainst([0]), 7);
});

test('formatProbeReportMarkdown renders summary and counts without crashing', () => {
  const steps: NasSyncProbeReport['steps'] = [
    {
      id: 'P1_api_info',
      title: 'API 版本能力协商',
      status: 'pass',
      summary: 'Personal Browse.Item maxV=7',
      durationMs: 42,
      details: { browseMax: 7 },
    },
    {
      id: 'P6_album_filter_compat',
      title: '相册 album_id 过滤兼容性',
      status: 'unsupported',
      summary: 'error_rejected',
      durationMs: 31,
      errorCode: 120,
      errorDetail: 'invalid parameter',
      details: {},
    },
  ];
  const report: NasSyncProbeReport = {
    schemaVersion: 1,
    generatedAtIso: '2027-01-01T08:00:00.000Z',
    generatedAtTs: 1798790400000,
    platform: 'ios 27.3',
    deviceModel: 'iPad Pro',
    nasConfigured: true,
    hasFotoSession: true,
    connectionMode: 'direct',
    resolvedRoute: 'lan',
    options: { includeSharedSpace: true, includeAlbumLimit500: true },
    steps,
    summaryCounts: countProbeStatuses(steps),
  };
  const md = formatProbeReportMarkdown(report);
  assert.match(md, /通过 1/);
  assert.match(md, /不支持 1/);
  assert.match(md, /P1_api_info/);
  assert.match(md, /errorCode|错误码/);
  assert.equal(sanitizeShortDeviceTag('iPhone 13 Pro Max'), 'iPho…Max');
});
