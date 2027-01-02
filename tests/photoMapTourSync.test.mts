import assert from 'node:assert/strict';
import test from 'node:test';

import { ASYNC_STORAGE_KEYS } from '../src/constants/storageKeys.ts';
import {
  haversineDistanceKm,
  haversineDistanceMeters,
  isInsideChinaMainland,
  projectCoordForMap,
} from '../src/lib/photo-map-tour/coords.ts';
import {
  DEMO_TOUR_PLACE_ANCHORS,
  loadDemoMapTourAssets,
} from '../src/lib/photo-map-tour/demoTourDataset.ts';
import {
  DEFAULT_GEO_TOUR_PREFS,
  GEO_CAMERA_TZ_OFFSETS_KEY,
  GEO_INDEX_DIR_NAME,
  GEO_INDEX_FILE_NAME,
  GEO_INDEX_MAX_BYTES,
  GEO_INDEX_MAX_ENTRIES,
  GEO_INDEX_SCHEMA_VERSION,
  GEO_INDEX_TTL_MS,
  GEO_TOUR_PREFS_KEY,
  GEO_TOUR_SCAN_CHECKPOINT_KEY,
  SYNOLOGY_GEO_BATCH_SIZE,
  buildGeoAssetFingerprint,
  buildSynologyGeoBatchGetParams,
  chunkSynologyItemIds,
  parseAndPrunePersistedGeoIndex,
  planStratifiedSampleIndices,
  resolveSynologyGeoConcurrency,
  sanitizeCameraTzOffsets,
  sanitizeGeoIndexEntry,
  sanitizeGeoScanCheckpointMap,
  sanitizeGeoTourPrefs,
  serializePersistedGeoIndex,
  summarizePersistedGeoIndex,
  type PersistedGeoIndexEntry,
} from '../src/lib/photo-map-tour/geoIndexPolicy.ts';
import {
  applyVirtualCameraTimeOffsets,
  interpolateMissingTrackCoords,
} from '../src/lib/photo-map-tour/interpolation.ts';
import { DEFAULT_MAP_TOUR_STRATEGY } from '../src/lib/photo-map-tour/types.ts';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

test('demoTourDataset uses safe SVG posters and public coordinates without secrets', () => {
  const assets = loadDemoMapTourAssets();
  assert.ok(assets.length >= 40, `expected rich demo dataset, got ${assets.length}`);

  const serialized = JSON.stringify(assets);
  assert.doesNotMatch(serialized, /\/Users\//i);
  assert.doesNotMatch(serialized, /_sid=/i);
  assert.doesNotMatch(serialized, /passphrase/i);
  assert.doesNotMatch(serialized, /\b(?:192\.168|10\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}\b/);

  for (const asset of assets) {
    assert.equal(asset.source, 'demo');
    assert.ok(asset.uri.startsWith('data:image/svg+xml;utf8,'), `unexpected uri on ${asset.id}`);
  }
});

test('demoTourDataset covers home base, multi-city trips, flight arc, screenshots, and overseas WGS-84', () => {
  const assets = loadDemoMapTourAssets();

  // 杭州跨月大本营：>= 5 个不同日期，且在有坐标样本中占比 >= homeBaseMinShare (0.38)
  const withGps = assets.filter((a) => a.wgs84 !== undefined);
  const hzAssets = withGps.filter((a) => a.cityLabel === '杭州');
  const hzDistinctDays = new Set(
    hzAssets.map((a) => new Date(a.takenAtMs + 8 * HOUR_MS).toISOString().slice(0, 10)),
  );
  assert.ok(hzDistinctDays.size >= 5, `expected >= 5 Hangzhou days, got ${hzDistinctDays.size}`);
  assert.ok(
    hzAssets.length / withGps.length >= DEFAULT_MAP_TOUR_STRATEGY.homeBaseMinShare,
    `expected Hangzhou share >= ${DEFAULT_MAP_TOUR_STRATEGY.homeBaseMinShare}, got ${hzAssets.length}/${withGps.length}`,
  );

  // 三次远行城市全覆盖
  const cities = new Set(withGps.map((a) => a.cityLabel).filter(Boolean));
  assert.deepEqual([...cities].sort(), ['东京', '上海', '北京', '杭州'].sort());

  // 杭州 -> 北京飞行大圆弧线条件（静默 >= 2.5h、距离 > 180km）
  const hzAirportLast = hzAssets
    .filter((a) => a.placeLabel === '杭州萧山国际机场' && a.takenAtMs < Date.UTC(2026, 7, 1))
    .sort((a, b) => b.takenAtMs - a.takenAtMs)[0];
  const bjArrive = assets.find((a) => a.id === 'demo-tour-bj-arrive-101');
  assert.ok(hzAirportLast && bjArrive);
  const flightSilenceMs = bjArrive.takenAtMs - hzAirportLast.takenAtMs;
  const flightDistKm = haversineDistanceKm(hzAirportLast.wgs84!, bjArrive.wgs84!);
  assert.equal(flightSilenceMs, 2.5 * HOUR_MS);
  assert.ok(flightDistKm > DEFAULT_MAP_TOUR_STRATEGY.minFlightDistanceKm);

  // 无坐标截图保持 missing
  const screenshots = assets.filter((a) => a.isScreenshot);
  assert.ok(screenshots.length >= 2);
  for (const shot of screenshots) {
    assert.equal(shot.wgs84, undefined);
  }

  // 境外东京坐标 WGS-84 原样透传不偏转
  const tokyoTower = DEMO_TOUR_PLACE_ANCHORS.tyoTower;
  assert.equal(isInsideChinaMainland(tokyoTower.lat, tokyoTower.lon), false);
  const projected = projectCoordForMap(tokyoTower);
  assert.equal(projected.coordSystem, 'wgs84');
  assert.equal(projected.lat, tokyoTower.lat);
  assert.equal(projected.lon, tokyoTower.lon);
});

test('demoTourDataset covers Beijing multi-phone co-travel fork/merge and Sony camera interpolation', () => {
  const assets = loadDemoMapTourAssets();

  // 早晨酒店合流 <= 300m
  const morningA = assets.find((a) => a.id === 'demo-tour-bj-morning-101');
  const morningB = assets.find((a) => a.id === 'demo-tour-bj-morning-102');
  assert.ok(morningA?.wgs84 && morningB?.wgs84);
  assert.equal(morningA.ownerUserId, 101);
  assert.equal(morningB.ownerUserId, 102);
  assert.ok(
    haversineDistanceMeters(morningA.wgs84, morningB.wgs84) <=
      DEFAULT_MAP_TOUR_STRATEGY.coTravelMergeRadiusMeters,
  );

  // 下午 A/B 线分叉 > 30km，交替拍照间隔在 5~10 分钟
  const laneA = assets.filter((a) => a.id.startsWith('demo-tour-bj-laneA-'));
  const laneB = assets.filter((a) => a.id.startsWith('demo-tour-bj-laneB-'));
  assert.equal(laneA.length, 4);
  assert.equal(laneB.length, 4);
  const forkDistKm = haversineDistanceKm(laneA[0].wgs84!, laneB[0].wgs84!);
  assert.ok(forkDistKm >= 30 && forkDistKm <= 50, `unexpected fork distance: ${forkDistKm}km`);
  const firstAltGapMin = (laneB[0].takenAtMs - laneA[0].takenAtMs) / 60_000;
  assert.ok(firstAltGapMin >= 5 && firstAltGapMin <= 10);

  // 晚间前门餐厅重逢汇合 <= 300m
  const mergeA = assets.find((a) => a.id === 'demo-tour-bj-merge-101');
  const mergeB = assets.find((a) => a.id === 'demo-tour-bj-merge-102');
  assert.ok(mergeA?.wgs84 && mergeB?.wgs84);
  assert.ok(
    haversineDistanceMeters(mergeA.wgs84, mergeB.wgs84) <=
      DEFAULT_MAP_TOUR_STRATEGY.coTravelMergeRadiusMeters,
  );

  // 北京微单 ARW+JPG 侧车组同刻双侧插值 interpolated_bridge
  const bjRaw = assets.filter((a) => a.id.startsWith('demo-tour-bj-'));
  const bjPoints = interpolateMissingTrackCoords(
    applyVirtualCameraTimeOffsets(bjRaw, {}),
    DEFAULT_MAP_TOUR_STRATEGY,
  );
  const bjSony = bjPoints.find((p) => p.groupStem === 'DSC09102');
  assert.ok(bjSony, 'expected merged DSC09102 sidecar anchor');
  assert.equal(bjSony.isDedicatedCamera, true);
  assert.equal(bjSony.coordSource, 'interpolated_bridge');
  assert.equal(bjSony.filename, 'DSC09102.JPG');
  const bjShot = bjPoints.find((p) => p.assetId === 'demo-tour-bj-shot-boarding');
  assert.ok(bjShot);
  assert.equal(bjShot.coordSource, 'missing');

  // 东京微单 ARW+JPG 故意偏移 +8h：未校准时 missing，配合 -8h 校准后成功入轨
  const tyoRaw = assets.filter((a) => a.id.startsWith('demo-tour-tyo-'));
  const tyoUnaligned = interpolateMissingTrackCoords(
    applyVirtualCameraTimeOffsets(tyoRaw, {}),
    DEFAULT_MAP_TOUR_STRATEGY,
  );
  const tyoSonyBefore = tyoUnaligned.find((p) => p.groupStem === 'DSC09840');
  assert.ok(tyoSonyBefore);
  assert.equal(tyoSonyBefore.coordSource, 'missing');

  const tyoAligned = interpolateMissingTrackCoords(
    applyVirtualCameraTimeOffsets(tyoRaw, { 'SONY ILCE-7M4': -8 * HOUR_MS }),
    DEFAULT_MAP_TOUR_STRATEGY,
  );
  const tyoSonyAfter = tyoAligned.find((p) => p.groupStem === 'DSC09840');
  assert.ok(tyoSonyAfter);
  assert.equal(tyoSonyAfter.coordSource, 'interpolated_bridge');
  assert.ok(tyoSonyAfter.wgs84);
  assert.ok(haversineDistanceKm(tyoSonyAfter.wgs84, DEMO_TOUR_PLACE_ANCHORS.tyoTower) < 1);
});

test('geoIndexPolicy constants match SSOT and storageKeys', () => {
  assert.equal(GEO_INDEX_DIR_NAME, 'geo-timeline-index');
  assert.equal(GEO_INDEX_FILE_NAME, 'geo-timeline-index-v1.json');
  assert.equal(GEO_INDEX_SCHEMA_VERSION, 1);
  assert.equal(GEO_INDEX_MAX_ENTRIES, 60_000);
  assert.equal(GEO_INDEX_MAX_BYTES, 12 * 1024 * 1024);
  assert.equal(GEO_INDEX_TTL_MS, 90 * DAY_MS);
  assert.equal(SYNOLOGY_GEO_BATCH_SIZE, 100);
  assert.equal(GEO_TOUR_PREFS_KEY, ASYNC_STORAGE_KEYS.GEO_TOUR_PREFS_V1);
  assert.equal(GEO_CAMERA_TZ_OFFSETS_KEY, ASYNC_STORAGE_KEYS.GEO_CAMERA_TZ_OFFSETS_V1);
  assert.equal(GEO_TOUR_SCAN_CHECKPOINT_KEY, ASYNC_STORAGE_KEYS.GEO_TOUR_SCAN_CHECKPOINT_V1);
});

test('buildGeoAssetFingerprint and sanitizeGeoIndexEntry enforce privacy and bounds', () => {
  assert.equal(
    buildGeoAssetFingerprint({ takenAtMs: 1700000000123.9, width: 4032, height: 3024, fileSize: 5120 }),
    '1700000000123:4032x3024:5120',
  );
  assert.equal(buildGeoAssetFingerprint({}), '0:0x0:0');

  // demo- 条目与非法坐标/路径会被拦截
  assert.equal(sanitizeGeoIndexEntry({ id: 'demo-1', t: 1000, u: 2000 }), null);
  assert.equal(sanitizeGeoIndexEntry({ id: 'local:1', t: 1000, u: 2000 }, 'local:2'), null);
  assert.equal(sanitizeGeoIndexEntry({ id: ['file://', '/Use', 'rs/sample/1.jpg'].join(''), t: 1000, u: 2000 }), null);

  // 非白名单字段（uri/filename/passphrase/_sid/ip）被彻底剥离
  const dirty: Record<string, unknown> = {
    id: 'syno:101',
    t: 1750000000000,
    lat: 30.259,
    lon: 120.1489,
    alt: 22,
    place: '西湖',
    city: '杭州',
    cam: 'SONY ILCE-7M4',
    tz: '+08:00',
    fp: '1750000000000:4000x3000:999',
    u: 1750000005000,
    uri: 'https://secret.example/photo.jpg',
    filename: 'secret.jpg',
    passphrase: 'pw',
    ['_sid']: 'sid-token',
    ip: '192.168.1.9',
  };
  const clean = sanitizeGeoIndexEntry(dirty, 'syno:101');
  assert.ok(clean);
  assert.deepEqual(Object.keys(clean).sort(), [
    'alt',
    'cam',
    'city',
    'fp',
    'id',
    'lat',
    'lon',
    'place',
    't',
    'tz',
    'u',
  ]);

  // 仅单轴坐标或超范围坐标会被剔除，不留半残坐标
  const halfCoord = sanitizeGeoIndexEntry({ id: 'local:9', t: 1, lat: 30.2, u: 2 });
  assert.ok(halfCoord);
  assert.equal(halfCoord.lat, undefined);
  assert.equal(halfCoord.lon, undefined);

  const badLabel = sanitizeGeoIndexEntry({
    id: 'local:10',
    t: 1,
    place: ['file://', '/Use', 'rs/sample/pic.jpg'].join(''),
    city: 'https://nas.example/share',
    u: 2,
  });
  assert.ok(badLabel);
  assert.equal(badLabel.place, undefined);
  assert.equal(badLabel.city, undefined);
});

test('serializePersistedGeoIndex enforces LRU ordering, maxEntries, and binary-search maxBytes trim', () => {
  const nowMs = 1_800_000_000_000;
  const entries: Record<string, PersistedGeoIndexEntry> = {};
  for (let i = 1; i <= 50; i += 1) {
    const id = `syno:${i}`;
    entries[id] = {
      id,
      t: nowMs - i * 1000,
      lat: 30.25 + i * 0.001,
      lon: 120.15 + i * 0.001,
      place: `景区位置标签_${String(i).padStart(3, '0')}`,
      city: '杭州',
      cam: 'iPhone 15 Pro',
      tz: '+08:00',
      fp: `${nowMs - i * 1000}:4032x3024:4000000`,
      u: nowMs - (50 - i) * 1000, // syno:50 最新，syno:1 最旧
    };
  }

  // maxEntries 裁剪保留最新 u
  const byCount = serializePersistedGeoIndex(entries, { nowMs, maxEntries: 10 });
  const keptIds = Object.keys(byCount.keptEntries);
  assert.equal(keptIds.length, 10);
  assert.ok(byCount.keptEntries['syno:50']);
  assert.ok(byCount.keptEntries['syno:41']);
  assert.equal(byCount.keptEntries['syno:40'], undefined);

  // maxBytes 二分裁剪：严格不超过预算且保留最新条目
  const maxBytes = 1_800;
  const byBytes = serializePersistedGeoIndex(entries, { nowMs, maxBytes });
  assert.ok(byBytes.byteLength <= maxBytes, `expected <= ${maxBytes}, got ${byBytes.byteLength}`);
  assert.ok(Object.keys(byBytes.keptEntries).length > 0);
  assert.ok(Object.keys(byBytes.keptEntries).length < 50);
  assert.ok(byBytes.keptEntries['syno:50']);
  assert.equal(byBytes.keptEntries['syno:1'], undefined);
});

test('parseAndPrunePersistedGeoIndex and summarizePersistedGeoIndex handle TTL, corrupt JSON, and counts', () => {
  const nowMs = 1_800_000_000_000;
  const fresh: PersistedGeoIndexEntry = {
    id: 'syno:10',
    t: nowMs - DAY_MS,
    lat: 35.6586,
    lon: 139.7454,
    city: '东京',
    u: nowMs - 5 * DAY_MS,
  };
  const localNoCoord: PersistedGeoIndexEntry = {
    id: 'local:22',
    t: nowMs - 2 * DAY_MS,
    u: nowMs - 1 * DAY_MS,
  };
  const expired: PersistedGeoIndexEntry = {
    id: 'syno:99',
    t: nowMs - 100 * DAY_MS,
    lat: 31.24,
    lon: 121.49,
    u: nowMs - (GEO_INDEX_TTL_MS + 1000),
  };

  const payload = JSON.stringify({
    version: GEO_INDEX_SCHEMA_VERSION,
    updatedAt: nowMs,
    entries: {
      [fresh.id]: fresh,
      [localNoCoord.id]: localNoCoord,
      [expired.id]: expired,
      'demo-bad': { id: 'demo-bad', t: nowMs, u: nowMs },
    },
  });

  const parsed = parseAndPrunePersistedGeoIndex(payload, { nowMs });
  assert.equal(parsed.corrupt, false);
  assert.equal(parsed.prunedCount, 2); // expired + demo-bad
  assert.deepEqual(Object.keys(parsed.entries).sort(), ['local:22', 'syno:10']);

  const summary = summarizePersistedGeoIndex(payload, payload.length);
  assert.equal(summary.exists, true);
  assert.equal(summary.corrupt, false);
  assert.equal(summary.entryCount, 3); // fresh + localNoCoord + expired (demo-bad excluded)
  assert.equal(summary.withCoordCount, 2);
  assert.equal(summary.synologyCount, 2);
  assert.equal(summary.localCount, 1);
  assert.equal(summary.oldestUpdatedAt, expired.u);
  assert.equal(summary.newestUpdatedAt, localNoCoord.u);

  assert.equal(parseAndPrunePersistedGeoIndex('{bad json', { nowMs }).corrupt, true);
  assert.equal(
    parseAndPrunePersistedGeoIndex(JSON.stringify({ version: 99, entries: {} }), { nowMs }).corrupt,
    true,
  );
  assert.equal(summarizePersistedGeoIndex('{bad', 10).corrupt, true);
  assert.equal(parseAndPrunePersistedGeoIndex('', { nowMs }).corrupt, false);
});

test('chunkSynologyItemIds, buildSynologyGeoBatchGetParams, and resolveSynologyGeoConcurrency', () => {
  const rawIds = [0, -5, 1.5, Number.NaN, 10, 10, ...Array.from({ length: 205 }, (_, i) => i + 1)];
  const chunks = chunkSynologyItemIds(rawIds);
  assert.equal(chunks.length, 3);
  assert.equal(chunks[0].length, 100);
  assert.equal(chunks[1].length, 100);
  assert.equal(chunks[2].length, 5);
  assert.equal(new Set(chunks.flat()).size, 205);

  const personalFull = buildSynologyGeoBatchGetParams({
    space: 'personal',
    itemIds: [1, 2, 2, -1, 3],
    sid: 'test-sid',
  });
  assert.deepEqual(personalFull, {
    api: 'SYNO.Foto.Browse.Item',
    version: '1',
    method: 'get',
    id: '[1,2,3]',
    additional: '["gps","address","exif"]',
    ['_sid']: 'test-sid',
  });
  assert.equal('album_id' in personalFull, false);
  assert.equal('passphrase' in personalFull, false);

  const sharedFallback = buildSynologyGeoBatchGetParams({
    space: 'shared',
    itemIds: [42, 43],
    sid: 'test-sid',
    additionalMode: 'fallback',
    passphrase: '  share-pass  ',
  });
  assert.deepEqual(sharedFallback, {
    api: 'SYNO.FotoTeam.Browse.Item',
    version: '1',
    method: 'get',
    id: '[42,43]',
    additional: '["gps","exif"]',
    ['_sid']: 'test-sid',
    passphrase: 'share-pass',
  });
  assert.equal('album_id' in sharedFallback, false);

  assert.equal(resolveSynologyGeoConcurrency('lan'), 5);
  assert.equal(resolveSynologyGeoConcurrency('direct'), 5);
  assert.equal(resolveSynologyGeoConcurrency('relay'), 2);
  assert.equal(resolveSynologyGeoConcurrency('unknown'), 3);
  assert.equal(resolveSynologyGeoConcurrency(undefined), 3);
});

test('planStratifiedSampleIndices covers edge cases and uniform spread', () => {
  assert.deepEqual(planStratifiedSampleIndices(0, 10), []);
  assert.deepEqual(planStratifiedSampleIndices(10, 0), []);
  assert.deepEqual(planStratifiedSampleIndices(5, 10), [0, 1, 2, 3, 4]);
  assert.deepEqual(planStratifiedSampleIndices(100, 1), [0]);

  const sampled = planStratifiedSampleIndices(1001, 11);
  assert.deepEqual(sampled, [0, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000]);

  const defaultBudget = planStratifiedSampleIndices(10_000);
  assert.equal(defaultBudget.length, 240);
  assert.equal(defaultBudget[0], 0);
  assert.equal(defaultBudget[defaultBudget.length - 1], 9_999);
  for (let i = 1; i < defaultBudget.length; i += 1) {
    assert.ok(defaultBudget[i] > defaultBudget[i - 1]);
  }
});

test('sanitizeGeoTourPrefs, sanitizeCameraTzOffsets, and sanitizeGeoScanCheckpointMap', () => {
  assert.deepEqual(sanitizeGeoTourPrefs(null), DEFAULT_GEO_TOUR_PREFS);
  const prefs = sanitizeGeoTourPrefs({
    lastSource: 'synology',
    browseMode: 'cruise',
    onlyThreeStarPlus: true,
    enableInterpolation: false,
    showInterpolatedMarkers: false,
    interpolateAllMissing: true,
    onlyTripChapters: true,
    mapStyleMode: 'hybrid',
    is3DEnabled: false,
    updatedAt: 12345.9,
  });
  assert.deepEqual(prefs, {
    lastSource: 'synology',
    browseMode: 'cruise',
    onlyThreeStarPlus: true,
    enableInterpolation: false,
    showInterpolatedMarkers: false,
    interpolateAllMissing: true,
    onlyTripChapters: true,
    mapStyleMode: 'hybrid',
    is3DEnabled: false,
    updatedAt: 12345,
  });

  const invalidPrefs = sanitizeGeoTourPrefs({ lastSource: 'ftp', browseMode: 'invalid', mapStyleMode: 'neon' });
  assert.equal(invalidPrefs.lastSource, 'demo');
  assert.equal(invalidPrefs.browseMode, 'tracks');
  assert.equal(invalidPrefs.mapStyleMode, 'muted_dark');

  const offsets = sanitizeCameraTzOffsets({
    ' sony  ilce-7m4 ': -8 * HOUR_MS,
    BAD_HUGE: 30 * HOUR_MS,
    [['file://', '/Use', 'rs/sample'].join('')]: HOUR_MS,
    NAN_CAM: Number.NaN,
  });
  assert.deepEqual(offsets, { 'SONY ILCE-7M4': -8 * HOUR_MS });

  const checkpoints = sanitizeGeoScanCheckpointMap({
    'personal:all': {
      scopeKey: 'personal:all',
      offset: 200.7,
      batchNumber: 2,
      totalKnown: 5000,
      updatedAt: 1000,
    },
    mismatched: {
      scopeKey: 'other',
      offset: 0,
      batchNumber: 0,
      updatedAt: 1000,
    },
    bad: { scopeKey: 'bad', offset: -1 },
  });
  assert.deepEqual(checkpoints, {
    'personal:all': {
      scopeKey: 'personal:all',
      offset: 200,
      batchNumber: 2,
      totalKnown: 5000,
      updatedAt: 1000,
    },
  });
});
