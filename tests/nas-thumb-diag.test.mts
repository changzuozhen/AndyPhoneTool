import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildNasImageFailureMeta,
  compactThumbReadyState,
  createNasImageLogDeduper,
  extractSanitizedThumbDiagFromUrl,
  sanitizeDiagnosticErrorText,
} from '../src/lib/photo-cull/nasThumbDiag.ts';

test('extractSanitizedThumbDiagFromUrl extracts safe metadata without leaking secrets or host', () => {
  const url =
    'https://private-nas.example.invalid:5001/webapi/entry.cgi?api=SYNO.Foto.Thumbnail&version=2&method=get&id=196305&type=unit&size=xl&cache_key=196305_123&passphrase=TOP_SECRET&_sid=SECRET_SID';
  const diag = extractSanitizedThumbDiagFromUrl(url);
  assert.deepEqual(diag, {
    isLocalFile: false,
    isHttp: true,
    api: 'SYNO.Foto.Thumbnail',
    itemId: 196305,
    size: 'xl',
    type: 'unit',
    hasPassphrase: true,
    hasSid: true,
    hasCacheKey: true,
  });

  const serialized = JSON.stringify(diag);
  assert.ok(!serialized.includes('TOP_SECRET'));
  assert.ok(!serialized.includes('SECRET_SID'));
  assert.ok(!serialized.includes('private-nas.example.invalid'));

  const noPassUrl =
    'https://private-nas.example.invalid:5001/webapi/entry.cgi?api=SYNO.Foto.Thumbnail&id=195704&size=m&_sid=SID123';
  const diagNoPass = extractSanitizedThumbDiagFromUrl(noPassUrl);
  assert.equal(diagNoPass.hasPassphrase, false);
  assert.equal(diagNoPass.hasSid, true);
  assert.equal(diagNoPass.itemId, 195704);
  assert.equal(diagNoPass.size, 'm');

  assert.deepEqual(extractSanitizedThumbDiagFromUrl('file:///var/mobile/cache/abc.img'), {
    isLocalFile: true,
  });
});

test('sanitizeDiagnosticErrorText redacts URLs and sensitive query params', () => {
  const raw =
    'Failed loading https://10-0-0-1.nas.example:5001/webapi/entry.cgi?_sid=abc123&passphrase=xyz789&id=42 (HTTP 403)';
  const out = sanitizeDiagnosticErrorText(raw);
  assert.ok(out);
  assert.ok(!out.includes('10-0-0-1.nas.example'));
  assert.ok(!out.includes('abc123'));
  assert.ok(!out.includes('xyz789'));
  assert.ok(out.includes('HTTP 403'));
  assert.ok(out.includes('[REDACTED]'));
});

test('buildNasImageFailureMeta combines URL summary and extra fields safely', () => {
  const meta = buildNasImageFailureMeta({
    url: 'https://nas.example.invalid:5001/webapi/entry.cgi?api=SYNO.Foto.Thumbnail&id=196305&size=m&type=unit&_sid=SID_VAL',
    extra: {
      surface: 'grid',
      assetId: 'syno:personal:4301:img_2942:196305',
      globalNumber: 19,
      ownerUserId: 3,
      folderId: 4301,
      mediaType: 'photo',
      thumbReadyState: compactThumbReadyState({ sm: 'ready', m: 'ready', xl: 'broken', unitId: 196305 }),
      error: 'Unable to download image status 403',
    },
  });
  assert.equal(meta.surface, 'grid');
  assert.equal(meta.itemId, 196305);
  assert.equal(meta.ownerUserId, 3);
  assert.equal(meta.folderId, 4301);
  assert.equal(meta.hasPassphrase, false);
  assert.equal(meta.hasSid, true);
  assert.equal(meta.thumbReadyState, 'sm=ready,m=ready,xl=broken,unit=196305');
  assert.ok(!JSON.stringify(meta).includes('SID_VAL'));
});

test('createNasImageLogDeduper suppresses duplicate keys within TTL', () => {
  const deduper = createNasImageLogDeduper(10_000, 2);
  assert.equal(deduper.shouldLog('k1', 1000), true);
  assert.equal(deduper.shouldLog('k1', 5000), false);
  assert.equal(deduper.shouldLog('k1', 12000), true);
  assert.equal(deduper.shouldLog('k2', 12000), true);
  assert.equal(deduper.shouldLog('k3', 12000), true);
  // k1 was evicted after inserting k3 (maxEntries=2)
  assert.equal(deduper.shouldLog('k1', 12001), true);
});
