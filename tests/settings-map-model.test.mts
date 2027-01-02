import assert from 'node:assert/strict';
import test from 'node:test';

import {
  SETTINGS_DOMAIN_NODES,
  SETTINGS_QUICK_SEARCH_TAGS,
  getSettingsDomainById,
  getSettingsDomainsBySide,
  matchSettingsDomains,
  type SettingsDomainId,
} from '../src/lib/settings/settingsMapModel.ts';

test('defines exactly 6 unique settings domains with valid routes and balanced sides', () => {
  assert.equal(SETTINGS_DOMAIN_NODES.length, 6);

  const ids = SETTINGS_DOMAIN_NODES.map((node) => node.id);
  const expectedIds: SettingsDomainId[] = [
    'account',
    'cull',
    'storage',
    'monitor',
    'appearance',
    'diagnostics',
  ];
  assert.deepEqual(ids, expectedIds);

  const routes = new Set(SETTINGS_DOMAIN_NODES.map((node) => node.route));
  assert.equal(routes.size, 6);
  for (const node of SETTINGS_DOMAIN_NODES) {
    assert.ok(node.route.startsWith('/settings/'), `invalid route: ${node.route}`);
    assert.ok(node.title.length > 0);
    assert.ok(node.subtitle.length > 0);
    assert.ok(node.iconName.length > 0);
    assert.ok(node.keywords.length > 0);
  }

  assert.equal(getSettingsDomainsBySide('left').length, 3);
  assert.equal(getSettingsDomainsBySide('right').length, 3);
  assert.equal(getSettingsDomainById('monitor')?.route, '/settings/monitor');
});

test('empty search returns all 6 domains with isFiltered=false', () => {
  const res = matchSettingsDomains('   ');
  assert.equal(res.isFiltered, false);
  assert.equal(res.matches.length, 6);
  assert.deepEqual(
    res.matchedIds,
    SETTINGS_DOMAIN_NODES.map((n) => n.id),
  );
});

test('search matches required Chinese and English keywords accurately', () => {
  const cases: Array<{ query: string; expectedDomain: SettingsDomainId }> = [
    { query: '穿透', expectedDomain: 'monitor' },
    { query: '掉帧', expectedDomain: 'monitor' },
    { query: '2FA', expectedDomain: 'account' },
    { query: '2fa', expectedDomain: 'account' },
    { query: '缓存', expectedDomain: 'storage' },
    { query: '图标', expectedDomain: 'appearance' },
    { query: 'EXIF', expectedDomain: 'cull' },
    { query: 'exif', expectedDomain: 'cull' },
    { query: 'NIMA', expectedDomain: 'cull' },
    { query: 'nima', expectedDomain: 'cull' },
    { query: '美学', expectedDomain: 'cull' },
    { query: '初筛', expectedDomain: 'cull' },
    { query: '质量评分', expectedDomain: 'cull' },
    { query: '时间基准', expectedDomain: 'cull' },
    { query: '纪念日', expectedDomain: 'cull' },
    { query: '月龄', expectedDomain: 'cull' },
    { query: '周岁', expectedDomain: 'cull' },
    { query: '淘汰视觉', expectedDomain: 'cull' },
    { query: '日志', expectedDomain: 'diagnostics' },
    { query: '扫码', expectedDomain: 'account' },
  ];

  for (const { query, expectedDomain } of cases) {
    const res = matchSettingsDomains(query);
    assert.equal(res.isFiltered, true, `expected filtered for ${query}`);
    assert.ok(
      res.matchedIds.includes(expectedDomain),
      `expected "${query}" to match ${expectedDomain}, got ${JSON.stringify(res.matchedIds)}`,
    );
    assert.equal(
      res.matches[0]?.domain.id,
      expectedDomain,
      `expected "${query}" top match to be ${expectedDomain}, got ${res.matches[0]?.domain.id}`,
    );
  }
});

test('quick search tags all match at least one domain', () => {
  for (const tag of SETTINGS_QUICK_SEARCH_TAGS) {
    const res = matchSettingsDomains(tag);
    assert.ok(res.matches.length >= 1, `quick tag "${tag}" should match at least 1 domain`);
  }
});

test('multi-token AND search and non-matching query behave as expected', () => {
  const multi = matchSettingsDomains('HUD 穿透');
  assert.equal(multi.isFiltered, true);
  assert.deepEqual(multi.matchedIds, ['monitor']);

  const miss = matchSettingsDomains('不存在的神秘设置项xyz999');
  assert.equal(miss.isFiltered, true);
  assert.equal(miss.matches.length, 0);
  assert.deepEqual(miss.matchedIds, []);
});
