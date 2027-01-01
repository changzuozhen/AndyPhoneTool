import assert from 'node:assert/strict';
import test from 'node:test';

import { groupSynologyStemAssets } from '../src/lib/photo-cull/cullEngine.ts';
import { planSlidingWindowPrefetch } from '../src/lib/photo-cull/slidingWindowPrefetch.ts';
import {
  buildBrowseItemAdditionalList,
  buildNasThumbnailFallbackChain,
  buildNasVideoStreamCandidates,
  buildVideoKeyframeCacheKey,
  computeVideoKeyframeSlots,
  formatShortVideoDuration,
  normalizeSynologyVideoDurationSec,
  parseNasThumbnailState,
  resolveNasVideoStreamCandidatesFromAsset,
  selectOrderedNasThumbSizes,
  shouldDowngradeVideoMetaOnError120,
} from '../src/lib/photo-cull/videoStreamHelper.ts';

test('parseNasThumbnailState extracts sm/m/xl, unit_id, and cache_key with safe fallback', () => {
  const state = parseNasThumbnailState(
    { sm: 'ready', m: 'converting', xl: 'broken', unit_id: 999, cache_key: 'ck_42' },
    '42_1700',
  );
  assert.deepEqual(state, {
    sm: 'ready',
    m: 'converting',
    xl: 'broken',
    unitId: 999,
    cacheKey: 'ck_42',
  });

  const fallback = parseNasThumbnailState(undefined, '42_1700');
  assert.deepEqual(fallback, { cacheKey: '42_1700' });
});

test('selectOrderedNasThumbSizes skips broken and converting, with graceful all-unusable fallback', () => {
  assert.deepEqual(
    selectOrderedNasThumbSizes({ xl: 'broken', m: 'converting', sm: 'ready' }, ['xl', 'm', 'sm']),
    ['sm'],
  );
  assert.deepEqual(
    selectOrderedNasThumbSizes({ xl: 'ready', m: 'ready', sm: 'ready' }, ['xl', 'm', 'sm']),
    ['xl', 'm', 'sm'],
  );
  assert.deepEqual(
    selectOrderedNasThumbSizes({ xl: 'converting', m: 'broken', sm: 'broken' }, ['xl', 'm', 'sm']),
    ['xl', 'm', 'sm'],
  );
  assert.deepEqual(selectOrderedNasThumbSizes(undefined, ['m', 'sm', 'xl']), ['m', 'sm', 'xl']);
});

test('buildNasThumbnailFallbackChain orders preview xl->m->sm and thumb sm/m->xl skipping unusable sizes', () => {
  const chainLan = buildNasThumbnailFallbackChain({
    baseUrl: 'https://nas.example.invalid:5001',
    space: 'personal',
    itemId: 101,
    cacheKey: 'ck_101',
    sid: 'test_sid',
    preferredThumbSize: 'm',
    thumbState: { sm: 'ready', m: 'ready', xl: 'broken', unitId: 501, cacheKey: 'ck_101' },
  });
  assert.ok(chainLan.previewUri.includes('size=m'));
  assert.equal(new URL(chainLan.previewUri).searchParams.get('id'), '501');
  assert.deepEqual(
    chainLan.previewFallbackUris.map((u) => new URL(u).searchParams.get('size')),
    ['sm', 'm'],
  );
  assert.equal(
    new URL(chainLan.previewFallbackUris[1]).searchParams.get('id'),
    '101',
  );
  assert.ok(chainLan.thumbUri.includes('size=m'));
  assert.equal(new URL(chainLan.thumbUri).searchParams.get('id'), '501');
  assert.deepEqual(
    chainLan.thumbFallbackUris.map((u) => new URL(u).searchParams.get('size')),
    ['sm', 'm'],
  );
  assert.deepEqual(chainLan.thumbReadyState, {
    sm: 'ready',
    m: 'ready',
    xl: 'broken',
    unitId: 501,
  });

  // shared space via ownerUserId === 0
  const chainShared = buildNasThumbnailFallbackChain({
    baseUrl: 'https://nas.example.invalid:5001',
    space: 'personal',
    ownerUserId: 0,
    itemId: 202,
    cacheKey: 'ck_202',
    sid: 'test_sid',
    preferredThumbSize: 'sm',
  });
  assert.ok(chainShared.thumbUri.includes('api=SYNO.FotoTeam.Thumbnail'));
  assert.ok(chainShared.thumbUri.includes('size=sm'));
  assert.deepEqual(
    chainShared.thumbFallbackUris.map((u) => new URL(u).searchParams.get('size')),
    ['m', 'xl'],
  );
  assert.ok(chainShared.previewUri.includes('size=xl'));
  assert.deepEqual(
    chainShared.previewFallbackUris.map((u) => new URL(u).searchParams.get('size')),
    ['m', 'sm'],
  );

  // personal album passphrase included only for SYNO.Foto.Thumbnail, with no-passphrase fallback appended
  const chainPass = buildNasThumbnailFallbackChain({
    baseUrl: 'https://nas.example.invalid:5001',
    space: 'personal',
    itemId: 303,
    cacheKey: 'ck_303',
    sid: 'test_sid',
    passphrase: 'secret_pass',
    preferredThumbSize: 'sm',
  });
  assert.equal(new URL(chainPass.thumbUri).searchParams.get('passphrase'), 'secret_pass');
  assert.equal(new URL(chainPass.previewUri).searchParams.get('passphrase'), 'secret_pass');
  const lastThumbFallback = chainPass.thumbFallbackUris[chainPass.thumbFallbackUris.length - 1];
  const lastPreviewFallback = chainPass.previewFallbackUris[chainPass.previewFallbackUris.length - 1];
  assert.equal(new URL(lastThumbFallback).searchParams.get('passphrase'), null);
  assert.equal(new URL(lastThumbFallback).searchParams.get('size'), 'sm');
  assert.equal(new URL(lastPreviewFallback).searchParams.get('passphrase'), null);
  assert.equal(new URL(lastPreviewFallback).searchParams.get('size'), 'xl');
});

test('normalizeSynologyVideoDurationSec converts ms integers and preserves float seconds safely', () => {
  assert.equal(normalizeSynologyVideoDurationSec(12345), 12.35);
  assert.equal(normalizeSynologyVideoDurationSec(15000), 15);
  assert.equal(normalizeSynologyVideoDurationSec(500), 0.5);
  assert.equal(normalizeSynologyVideoDurationSec('30000'), 30);
  assert.equal(normalizeSynologyVideoDurationSec(12.5), 12.5);
  assert.equal(normalizeSynologyVideoDurationSec(12, 's'), 12);
  assert.equal(normalizeSynologyVideoDurationSec(12, 'ms'), 0.01);
  assert.equal(normalizeSynologyVideoDurationSec(0), undefined);
  assert.equal(normalizeSynologyVideoDurationSec(-500), undefined);
  assert.equal(normalizeSynologyVideoDurationSec('not-a-number'), undefined);
  assert.equal(normalizeSynologyVideoDurationSec(undefined), undefined);
});

test('video_meta additional list and DSM 120 downgrade guards work cleanly', () => {
  assert.equal(
    buildBrowseItemAdditionalList('full_with_video'),
    '["resolution","rating","thumbnail","video_meta"]',
  );
  assert.equal(
    buildBrowseItemAdditionalList('standard'),
    '["resolution","rating","thumbnail"]',
  );
  assert.equal(
    buildBrowseItemAdditionalList('legacy_no_rating'),
    '["resolution","thumbnail"]',
  );

  assert.equal(shouldDowngradeVideoMetaOnError120(120, 'additional'), true);
  assert.equal(shouldDowngradeVideoMetaOnError120(120, undefined), true);
  assert.equal(shouldDowngradeVideoMetaOnError120(120, 'folder_id'), false);
  assert.equal(shouldDowngradeVideoMetaOnError120(105, 'additional'), false);
});

test('buildNasVideoStreamCandidates orders download vs streaming by route, space, and passphrase', () => {
  const lan = buildNasVideoStreamCandidates({
    baseUrl: 'https://nas.example.invalid:5001',
    sid: 'test_sid',
    space: 'personal',
    itemId: 777,
    resolvedRoute: 'lan',
    streamingAvailable: true,
    passphrase: 'demo_pass',
  });
  assert.deepEqual(
    lan.map((c) => c.kind),
    ['download', 'streaming'],
  );
  const lanDl = new URL(lan[0].url);
  assert.equal(lanDl.searchParams.get('api'), 'SYNO.Foto.Download');
  assert.equal(lanDl.searchParams.get('item_id'), '[777]');
  assert.equal(lanDl.searchParams.get('passphrase'), 'demo_pass');
  const lanStream = new URL(lan[1].url);
  assert.equal(lanStream.searchParams.get('api'), 'SYNO.Foto.Streaming');
  assert.equal(lanStream.searchParams.get('id'), '777');
  assert.equal(lanStream.searchParams.get('passphrase'), 'demo_pass');

  const relay = buildNasVideoStreamCandidates({
    baseUrl: 'https://nas.example.invalid:5001',
    sid: 'test_sid',
    space: 'personal',
    ownerUserId: 0,
    itemId: 888,
    resolvedRoute: 'relay',
    streamingAvailable: true,
    passphrase: 'ignored_for_shared',
  });
  assert.deepEqual(
    relay.map((c) => c.kind),
    ['streaming', 'download'],
  );
  const relayStream = new URL(relay[0].url);
  assert.equal(relayStream.searchParams.get('api'), 'SYNO.FotoTeam.Streaming');
  assert.equal(relayStream.searchParams.get('passphrase'), null);
  const relayDl = new URL(relay[1].url);
  assert.equal(relayDl.searchParams.get('api'), 'SYNO.FotoTeam.Download');
  assert.equal(relayDl.searchParams.get('passphrase'), null);

  // When Streaming API is absent, only Download is returned even on relay
  const relayNoStreaming = buildNasVideoStreamCandidates({
    baseUrl: 'https://nas.example.invalid:5001',
    sid: 'test_sid',
    space: 'shared',
    itemId: 888,
    resolvedRoute: 'relay',
    streamingAvailable: false,
  });
  assert.deepEqual(
    relayNoStreaming.map((c) => c.kind),
    ['download'],
  );
});

test('resolveNasVideoStreamCandidatesFromAsset extracts itemId/space and negotiates versions from apiInfo', () => {
  const candidates = resolveNasVideoStreamCandidatesFromAsset({
    cfg: {
      scheme: 'https',
      host: 'nas.example.invalid',
      port: 5001,
      resolvedRoute: 'relay',
    },
    sid: 'sid_val',
    asset: {
      id: 'syno:personal:12:clip:456',
      synologyItemIds: [456],
    },
    apiInfo: {
      'SYNO.Foto.Download': { minVersion: 1, maxVersion: 2 },
      'SYNO.Foto.Streaming': { minVersion: 1, maxVersion: 1 },
    },
  });
  assert.deepEqual(
    candidates.map((c) => c.kind),
    ['streaming', 'download'],
  );
  assert.equal(new URL(candidates[0].url).searchParams.get('version'), '1');
  assert.equal(new URL(candidates[1].url).searchParams.get('version'), '2');

  const noStreaming = resolveNasVideoStreamCandidatesFromAsset({
    cfg: { scheme: 'http', host: 'nas.example.invalid', port: 5000, resolvedRoute: 'relay' },
    sid: 'sid_val',
    asset: { id: 'syno:shared:0:clip:789' },
    apiInfo: {
      'SYNO.FotoTeam.Download': { minVersion: 1, maxVersion: 2 },
    },
  });
  assert.deepEqual(
    noStreaming.map((c) => c.kind),
    ['download'],
  );
  assert.equal(new URL(noStreaming[0].url).searchParams.get('api'), 'SYNO.FotoTeam.Download');
});

test('groupSynologyStemAssets propagates fallback chains, thumbReadyState, and durationSec', () => {
  const assets = groupSynologyStemAssets(
    [
      {
        id: 10,
        filename: 'CLIP_0001.MP4',
        filesize: 12000,
        time: 1700000000,
        type: 'video',
        thumbnailUri: 'https://nas.example.invalid/m',
        previewUri: 'https://nas.example.invalid/xl',
        thumbFallbackUris: ['https://nas.example.invalid/sm'],
        previewFallbackUris: ['https://nas.example.invalid/m', 'https://nas.example.invalid/sm'],
        thumbReadyState: { sm: 'ready', m: 'ready', xl: 'converting', unitId: 77 },
        durationSec: 18.5,
      },
    ],
    { space: 'personal' },
  );
  assert.equal(assets.length, 1);
  assert.equal(assets[0].mediaType, 'video');
  assert.equal(assets[0].durationSec, 18.5);
  assert.deepEqual(assets[0].thumbFallbackUris, ['https://nas.example.invalid/sm']);
  assert.deepEqual(assets[0].previewFallbackUris, [
    'https://nas.example.invalid/m',
    'https://nas.example.invalid/sm',
  ]);
  assert.deepEqual(assets[0].thumbReadyState, {
    sm: 'ready',
    m: 'ready',
    xl: 'converting',
    unitId: 77,
  });
});

test('slidingWindowPrefetch prioritizes immediate visible filmstrip thumbs (±4) ahead of outer thumbs and warm_disk', () => {
  const ids = Array.from({ length: 40 }, (_, i) => `a${i}`);
  const plan = planSlidingWindowPrefetch({
    assetIds: ids,
    currentIndex: 20,
    direction: 'forward',
    profile: 'lan',
  });

  const thumbImmediate = plan.tasks.filter(
    (t) => t.tier === 'thumb_strip' && Math.abs(t.index - 20) <= 4,
  );
  const thumbOuter = plan.tasks.filter(
    (t) => t.tier === 'thumb_strip' && Math.abs(t.index - 20) > 4,
  );
  const warmDisk = plan.tasks.filter((t) => t.tier === 'warm_disk');

  assert.ok(thumbImmediate.length > 0);
  assert.ok(thumbOuter.length > 0);
  assert.ok(warmDisk.length > 0);

  const maxImmediateThumbPrio = Math.max(...thumbImmediate.map((t) => t.priority));
  const minOuterThumbPrio = Math.min(...thumbOuter.map((t) => t.priority));
  const minWarmPrio = Math.min(...warmDisk.map((t) => t.priority));

  assert.ok(maxImmediateThumbPrio < minOuterThumbPrio);
  assert.ok(minOuterThumbPrio < minWarmPrio);
});

test('computeVideoKeyframeSlots picks bounded non-overlapping timestamps and formats labels', () => {
  const normal = computeVideoKeyframeSlots(30, { count: 4 });
  assert.equal(normal.length, 4);
  assert.equal(normal[0].timeSec, 0.5);
  assert.equal(normal[0].label, '0:00');
  assert.ok(normal[1].timeSec > normal[0].timeSec);
  assert.ok(normal[2].timeSec > normal[1].timeSec);
  assert.ok(normal[3].timeSec <= 29.8);
  assert.equal(normal[3].label, '0:27');

  const shortClip = computeVideoKeyframeSlots(0.9, { count: 4 });
  assert.equal(shortClip.length, 2);
  assert.ok(shortClip[0].timeSec < shortClip[1].timeSec);

  const microClip = computeVideoKeyframeSlots(0.4, { count: 4 });
  assert.equal(microClip.length, 1);

  const unknown = computeVideoKeyframeSlots(undefined, { count: 4 });
  assert.equal(unknown.length, 4);
  assert.equal(unknown[0].label, '首段');

  assert.equal(formatShortVideoDuration(0), '0:00');
  assert.equal(formatShortVideoDuration(75.9), '1:15');
  assert.equal(formatShortVideoDuration(3661), '1:01:01');
  assert.equal(formatShortVideoDuration(null), '--:--');

  assert.equal(buildVideoKeyframeCacheKey('syno:personal:1', 2, 1024), 'syno:personal:1_kf_2_1024');
  assert.equal(buildVideoKeyframeCacheKey('syno:personal:1', 0), 'syno:personal:1_kf_0');
});
