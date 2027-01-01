import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildLabRequestParams,
  formatLabSnippet,
  sanitizeLabResponseForDisplay,
  SYNOLOGY_API_LAB_ENDPOINTS,
  SYNOLOGY_API_PITFALLS,
} from '../src/lib/diagnostics/synologyApiLabCatalog.ts';

test('catalog covers verified Synology Photos APIs and critical pitfalls', () => {
  const ids = new Set(SYNOLOGY_API_LAB_ENDPOINTS.map((e) => e.id));
  for (const required of [
    'api_info',
    'user_info',
    'count_with_filter',
    'list_with_filter',
    'folder_list',
    'item_count',
    'item_list',
    'item_get',
    'album_list',
    'condition_album_list',
    'timeline_get',
    'similar_timeline_get',
    'similar_item_list',
    'search_filter_list',
    'search_filter_similar',
    'search_list_item',
    'filestation_list_share',
  ]) {
    assert.ok(ids.has(required), `missing endpoint ${required}`);
  }
  assert.ok(SYNOLOGY_API_PITFALLS.some((p) => p.id === 'album_filter_broken'));
  assert.ok(SYNOLOGY_API_PITFALLS.some((p) => p.id === 'no_recycle_bin_api'));
});

test('buildLabRequestParams switches space and encodes folder/id arrays cleanly', () => {
  const filterEp = SYNOLOGY_API_LAB_ENDPOINTS.find((e) => e.id === 'list_with_filter')!;
  const p = buildLabRequestParams(filterEp, {
    space: 'shared',
    ratingJson: '[1]',
    folderId: '42',
    sid: 'secret-sid',
  });
  assert.equal(p.api, 'SYNO.FotoTeam.Browse.Item');
  assert.equal(p.method, 'list_with_filter');
  assert.equal(p.folder, '[42]');
  assert.equal(p.folder_id, undefined);
  assert.equal(p.rating, '[1]');

  const getEp = SYNOLOGY_API_LAB_ENDPOINTS.find((e) => e.id === 'item_get')!;
  const g = buildLabRequestParams(getEp, { itemIdsRaw: '10, 20 30' });
  assert.equal(g.id, '[10,20,30]');

  const fsEp = SYNOLOGY_API_LAB_ENDPOINTS.find((e) => e.id === 'filestation_list_share')!;
  const f = buildLabRequestParams(fsEp, { folderPath: '/photo' });
  assert.equal(f.method, 'list');
  assert.equal(f.folder_path, '/photo');
});

test('sanitizeLabResponseForDisplay and formatLabSnippet strip sensitive values', () => {
  const sanitized = sanitizeLabResponseForDisplay({
    _sid: 'abc123',
    passphrase: 'secret',
    sharing_link: 'https://example.com/share',
    filename: 'DSC00042.ARW',
    path: '/photo/private',
    name: 'My Album',
    api: 'SYNO.Foto.Browse.Item',
    rating: 1,
    gps: { latitude: 35.123, longitude: 139.456 },
    items: [1, 2, 3, 4, 5, 6, 7],
  }) as Record<string, unknown>;

  assert.equal(sanitized._sid, '<redacted>');
  assert.equal(sanitized.passphrase, '<redacted>');
  assert.equal(sanitized.sharing_link, '<redacted>');
  assert.equal(sanitized.filename, '<file.ARW>');
  assert.equal(sanitized.path, '<redacted-path>');
  assert.equal(sanitized.name, '<str:8>');
  assert.equal(sanitized.rating, 1);
  assert.deepEqual(sanitized.gps, { latitude: '<coord>', longitude: '<coord>' });
  assert.equal((sanitized.items as unknown[]).length, 6);

  const ep = SYNOLOGY_API_LAB_ENDPOINTS.find((e) => e.id === 'list_with_filter')!;
  const snippet = formatLabSnippet(ep, { space: 'personal', ratingJson: '[1]' });
  assert.ok(snippet.includes('<BASE_URL>'));
  assert.ok(snippet.includes('<SID>'));
});
