import assert from 'node:assert/strict';
import test from 'node:test';

import { planFrameThenMoveCamera } from '../src/lib/photo-map-tour/cameraChoreography.ts';
import {
  computeBearingDeg,
  computeBoundingRegion,
  computeGroundSpeedKmh,
  gcj02ToWgs84,
  haversineDistanceKm,
  haversineDistanceMeters,
  isInsideChinaMainland,
  projectCoordForMap,
  sampleGreatCircleArc,
  slerpWgs84,
  wgs84ToGcj02,
} from '../src/lib/photo-map-tour/coords.ts';
import {
  applyVirtualCameraTimeOffsets,
  detectCameraHourShiftHint,
  interpolateMissingTrackCoords,
  isDedicatedCameraModel,
  normalizeCameraModelName,
} from '../src/lib/photo-map-tour/interpolation.ts';
import {
  DEFAULT_MAP_TOUR_STRATEGY,
  type RawTourAssetInput,
} from '../src/lib/photo-map-tour/types.ts';

// 公开地标测试坐标（WGS-84）
const HANGZHOU_WEST_LAKE = { lat: 30.259, lon: 120.1489 };
const SHANGHAI_BUND = { lat: 31.24, lon: 121.49 };
const BEIJING_SUMMER_PALACE = { lat: 39.9999, lon: 116.2755 };
const CHENGDU_CENTER = { lat: 30.5728, lon: 104.0668 };
const URUMQI_CENTER = { lat: 43.8256, lon: 87.6168 };
const HARBIN_CENTER = { lat: 45.8038, lon: 126.5349 };
const SANYA_BAY = { lat: 18.2528, lon: 109.5119 };
const SHENZHEN_CENTER = { lat: 22.5431, lon: 114.0579 };
const LHASA_CENTER = { lat: 29.6525, lon: 91.1322 };
const TOKYO_TOWER = { lat: 35.6586, lon: 139.7454 };
const PARIS_EIFFEL = { lat: 48.8584, lon: 2.2945 };
const NEW_YORK_CENTRAL = { lat: 40.7128, lon: -74.006 };
const SEOUL_CITY_HALL = { lat: 37.5665, lon: 126.978 };
const TAIPEI_101 = { lat: 25.033, lon: 121.5654 };
const HANOI_CENTER = { lat: 21.0278, lon: 105.8342 };
const ULAANBAATAR_CENTER = { lat: 47.8864, lon: 106.9057 };
const VLADIVOSTOK_CENTER = { lat: 43.1155, lon: 131.8855 };
const EAST_CHINA_SEA = { lat: 30.0, lon: 128.0 };

const BASE_TIME_MS = Date.UTC(2026, 4, 1, 2, 0, 0); // 2026-05-01 10:00 CST
const MIN_MS = 60_000;
const HOUR_MS = 3_600_000;

function makeAsset(overrides: Partial<RawTourAssetInput> & { id: string }): RawTourAssetInput {
  return {
    source: 'demo',
    mediaType: 'photo',
    filename: `${overrides.id}.JPG`,
    uri: `demo://${overrides.id}.JPG`,
    width: 4000,
    height: 3000,
    takenAtMs: BASE_TIME_MS,
    ...overrides,
  };
}

test('isInsideChinaMainland distinguishes mainland cities from overseas and open sea', () => {
  const insidePoints = [
    ['Hangzhou West Lake', HANGZHOU_WEST_LAKE],
    ['Shanghai Bund', SHANGHAI_BUND],
    ['Beijing Summer Palace', BEIJING_SUMMER_PALACE],
    ['Chengdu', CHENGDU_CENTER],
    ['Urumqi', URUMQI_CENTER],
    ['Harbin', HARBIN_CENTER],
    ['Sanya', SANYA_BAY],
    ['Shenzhen', SHENZHEN_CENTER],
    ['Lhasa', LHASA_CENTER],
    ['Qingdao', { lat: 36.0671, lon: 120.3826 }],
    ['Xiamen', { lat: 24.4798, lon: 118.0894 }],
  ] as const;

  for (const [name, coord] of insidePoints) {
    assert.equal(isInsideChinaMainland(coord.lat, coord.lon), true, `${name} should be inside`);
  }

  const outsidePoints = [
    ['Tokyo Tower', TOKYO_TOWER],
    ['Paris Eiffel Tower', PARIS_EIFFEL],
    ['New York', NEW_YORK_CENTRAL],
    ['Seoul', SEOUL_CITY_HALL],
    ['Taipei 101', TAIPEI_101],
    ['Hanoi', HANOI_CENTER],
    ['Ulaanbaatar', ULAANBAATAR_CENTER],
    ['Vladivostok', VLADIVOSTOK_CENTER],
    ['East China Sea', EAST_CHINA_SEA],
    ['South China Sea', { lat: 15.0, lon: 115.0 }],
    ['New Delhi', { lat: 28.6139, lon: 77.209 }],
    ['NaN', { lat: Number.NaN, lon: 120.0 }],
  ] as const;

  for (const [name, coord] of outsidePoints) {
    assert.equal(isInsideChinaMainland(coord.lat, coord.lon), false, `${name} should be outside`);
  }
});

test('WGS-84 <-> GCJ-02 shifts mainland accurately and passes through overseas unchanged', () => {
  const withAlt = { ...HANGZHOU_WEST_LAKE, alt: 18.5 };
  const gcj = wgs84ToGcj02(withAlt);
  const shiftMeters = haversineDistanceMeters(withAlt, gcj);
  assert.ok(shiftMeters > 200 && shiftMeters < 900, `unexpected GCJ shift: ${shiftMeters}m`);
  assert.equal(gcj.alt, 18.5);

  const restored = gcj02ToWgs84(gcj);
  const roundtripErrMeters = haversineDistanceMeters(withAlt, restored);
  assert.ok(roundtripErrMeters < 0.05, `roundtrip error too large: ${roundtripErrMeters}m`);
  assert.equal(restored.alt, 18.5);

  const tokyoGcj = wgs84ToGcj02(TOKYO_TOWER);
  assert.deepEqual(tokyoGcj, TOKYO_TOWER);
  const tokyoBack = gcj02ToWgs84(tokyoGcj);
  assert.deepEqual(tokyoBack, TOKYO_TOWER);

  const projCn = projectCoordForMap(SHANGHAI_BUND, 'gcj02_auto');
  assert.equal(projCn.coordSystem, 'gcj02');
  assert.ok(haversineDistanceMeters(SHANGHAI_BUND, projCn) > 100);

  const projCnRaw = projectCoordForMap(SHANGHAI_BUND, 'wgs84');
  assert.equal(projCnRaw.coordSystem, 'wgs84');
  assert.equal(projCnRaw.lat, SHANGHAI_BUND.lat);
  assert.equal(projCnRaw.lon, SHANGHAI_BUND.lon);

  const projTokyo = projectCoordForMap(TOKYO_TOWER, 'gcj02_auto');
  assert.equal(projTokyo.coordSystem, 'wgs84');
  assert.equal(projTokyo.lat, TOKYO_TOWER.lat);
  assert.equal(projTokyo.lon, TOKYO_TOWER.lon);
});

test('spherical distance, speed, bearing, slerp, arc sampling and bounding region', () => {
  const hzToShKm = haversineDistanceKm(HANGZHOU_WEST_LAKE, SHANGHAI_BUND);
  assert.ok(hzToShKm > 160 && hzToShKm < 175, `Hangzhou-Shanghai distance: ${hzToShKm}km`);
  assert.equal(haversineDistanceMeters(HANGZHOU_WEST_LAKE, HANGZHOU_WEST_LAKE), 0);

  const speed = computeGroundSpeedKmh(HANGZHOU_WEST_LAKE, SHANGHAI_BUND, HOUR_MS);
  assert.ok(Math.abs(speed - hzToShKm) < 0.001);
  assert.equal(computeGroundSpeedKmh(HANGZHOU_WEST_LAKE, HANGZHOU_WEST_LAKE, 0), 0);
  assert.equal(
    computeGroundSpeedKmh(HANGZHOU_WEST_LAKE, SHANGHAI_BUND, 0),
    Number.POSITIVE_INFINITY,
  );
  assert.equal(computeGroundSpeedKmh(HANGZHOU_WEST_LAKE, SHANGHAI_BUND, -1000), 0);

  const northBearing = computeBearingDeg({ lat: 30, lon: 120 }, { lat: 31, lon: 120 });
  assert.ok(northBearing < 0.01 || northBearing > 359.99);
  const eastBearing = computeBearingDeg({ lat: 0, lon: 120 }, { lat: 0, lon: 121 });
  assert.ok(Math.abs(eastBearing - 90) < 0.01);

  const mid = slerpWgs84(
    { ...HANGZHOU_WEST_LAKE, alt: 10 },
    { ...SHANGHAI_BUND, alt: 50 },
    0.5,
  );
  assert.equal(mid.alt, 30);
  const d1 = haversineDistanceMeters(HANGZHOU_WEST_LAKE, mid);
  const d2 = haversineDistanceMeters(mid, SHANGHAI_BUND);
  assert.ok(Math.abs(d1 - d2) < 1, `slerp midpoint asymmetry: ${Math.abs(d1 - d2)}m`);

  const arc = sampleGreatCircleArc(BEIJING_SUMMER_PALACE, TOKYO_TOWER, 16);
  assert.equal(arc.length, 17);
  assert.ok(haversineDistanceMeters(arc[0], BEIJING_SUMMER_PALACE) < 0.01);
  assert.ok(haversineDistanceMeters(arc[16], TOKYO_TOWER) < 0.01);
  const linearMidLat = (BEIJING_SUMMER_PALACE.lat + TOKYO_TOWER.lat) / 2;
  assert.ok(arc[8].lat > linearMidLat, 'great circle arc in northern hemisphere curves north');

  const emptyBounds = computeBoundingRegion([]);
  assert.ok(emptyBounds.spanMeters > 1_000_000);
  const singleBounds = computeBoundingRegion([HANGZHOU_WEST_LAKE]);
  assert.equal(singleBounds.centerLat, HANGZHOU_WEST_LAKE.lat);
  assert.equal(singleBounds.spanMeters, 1_200);

  const multiBounds = computeBoundingRegion([HANGZHOU_WEST_LAKE, SHANGHAI_BUND]);
  assert.ok(multiBounds.spanMeters > hzToShKm * 1000);

  const datelineBounds = computeBoundingRegion([
    { lat: 35, lon: 179 },
    { lat: 35, lon: -179 },
  ]);
  assert.ok(datelineBounds.lonDelta !== undefined && datelineBounds.lonDelta < 10);
  assert.ok(Math.abs(datelineBounds.centerLon) >= 179);
});

test('camera normalization and dedicated camera recognition', () => {
  assert.equal(normalizeCameraModelName('  sony  ilce-7m4 '), 'SONY ILCE-7M4');
  assert.equal(normalizeCameraModelName('   '), undefined);
  assert.equal(normalizeCameraModelName(undefined), undefined);

  const dedicated = [
    'SONY ILCE-7M4',
    'Canon EOS R5',
    'NIKON Z8',
    'FUJIFILM X-T5',
    'Panasonic LUMIX S5M2',
    'LEICA Q3',
    'Hasselblad X2D',
    'RICOH GR IIIx',
    'OLYMPUS E-M1',
    'OM-1 Mark II',
  ];
  for (const model of dedicated) {
    assert.equal(isDedicatedCameraModel(model), true, `${model} should be dedicated camera`);
  }

  assert.equal(isDedicatedCameraModel('iPhone 16 Pro'), false);
  assert.equal(isDedicatedCameraModel('Xiaomi 15 Ultra'), false);
  assert.equal(isDedicatedCameraModel('Telegram GramCam'), false);
  assert.equal(isDedicatedCameraModel('iPhone 16 Pro', true), true);
});

test('applyVirtualCameraTimeOffsets deduplicates RAW+JPG stems and applies offsets stably', () => {
  const inputs: RawTourAssetInput[] = [
    makeAsset({
      id: 'raw-1',
      filename: 'DSC01001.ARW',
      groupStem: 'DSC01001',
      folderId: 42,
      cameraModel: 'sony ilce-7m4',
      rating: 4,
      takenAtMs: BASE_TIME_MS + 8 * HOUR_MS + 20 * MIN_MS,
      wgs84: undefined,
    }),
    makeAsset({
      id: 'jpg-1',
      filename: 'DSC01001.JPG',
      groupStem: 'DSC01001',
      folderId: 42,
      cameraModel: 'SONY ILCE-7M4',
      rating: 2,
      previewUri: 'demo://DSC01001_preview.JPG',
      takenAtMs: BASE_TIME_MS + 8 * HOUR_MS + 20 * MIN_MS,
      wgs84: HANGZHOU_WEST_LAKE,
    }),
    makeAsset({
      id: 'other-folder',
      filename: 'DSC01001.JPG',
      groupStem: 'DSC01001',
      folderId: 99,
      cameraModel: 'iPhone 16 Pro',
      takenAtMs: BASE_TIME_MS + 5 * MIN_MS,
      wgs84: SHANGHAI_BUND,
    }),
  ];

  const points = applyVirtualCameraTimeOffsets(inputs, {
    'sony ilce-7m4': -8 * HOUR_MS,
  });

  assert.equal(points.length, 2, 'same folder+stem merges while different folder stays separate');
  assert.equal(points[0].assetId, 'other-folder');
  assert.equal(points[1].assetId, 'jpg-1', 'prefers item with GPS');
  assert.equal(points[1].rating, 4, 'keeps max rating from merged sidecar');
  assert.equal(points[1].isDedicatedCamera, true);
  assert.equal(points[1].effectiveTimeMs, BASE_TIME_MS + 20 * MIN_MS);
  assert.equal(points[1].coordSource, 'exif');
  assert.equal(points[1].isMissingCoord, false);
});

test('interpolateMissingTrackCoords handles bridge, snap, gap, screenshots and toggle flags', () => {
  const inputs: RawTourAssetInput[] = [
    makeAsset({
      id: 'phone-start',
      cameraModel: 'iPhone 16 Pro',
      takenAtMs: BASE_TIME_MS,
      wgs84: HANGZHOU_WEST_LAKE,
      placeLabel: '杭州西湖',
      cityLabel: '杭州',
    }),
    makeAsset({
      id: 'cam-bridge',
      cameraModel: 'SONY ILCE-7M4',
      takenAtMs: BASE_TIME_MS + 10 * MIN_MS,
    }),
    makeAsset({
      id: 'shot-ignore',
      cameraModel: 'iPhone 16 Pro',
      isScreenshot: true,
      takenAtMs: BASE_TIME_MS + 12 * MIN_MS,
    }),
    makeAsset({
      id: 'phone-mid',
      cameraModel: 'iPhone 16 Pro',
      takenAtMs: BASE_TIME_MS + 20 * MIN_MS,
      wgs84: { lat: 30.289, lon: 120.1789 },
      placeLabel: '武林广场',
      cityLabel: '杭州',
    }),
    makeAsset({
      id: 'cam-snap',
      cameraModel: 'FUJIFILM X-T5',
      takenAtMs: BASE_TIME_MS + 30 * MIN_MS, // 距 phone-mid 10min <= 15min 吸附
    }),
    makeAsset({
      id: 'cam-gap',
      cameraModel: 'SONY ILCE-7M4',
      takenAtMs: BASE_TIME_MS + 3 * HOUR_MS, // 超出桥接与吸附窗口
    }),
    makeAsset({
      id: 'unknown-missing',
      cameraModel: 'ChatApp Export',
      takenAtMs: BASE_TIME_MS + 15 * MIN_MS,
    }),
  ];

  const base = applyVirtualCameraTimeOffsets(inputs, {});
  const result = interpolateMissingTrackCoords(base, DEFAULT_MAP_TOUR_STRATEGY);
  const byId = new Map(result.map((p) => [p.assetId, p]));

  const bridge = byId.get('cam-bridge')!;
  assert.equal(bridge.coordSource, 'interpolated_bridge');
  assert.equal(bridge.isMissingCoord, false);
  assert.ok(bridge.wgs84 !== undefined);
  assert.ok(Math.abs(bridge.wgs84.lat - 30.274) < 0.001);

  assert.equal(byId.get('shot-ignore')!.coordSource, 'missing');
  assert.equal(byId.get('cam-snap')!.coordSource, 'interpolated_snap');
  assert.equal(byId.get('cam-snap')!.isMissingCoord, false);
  assert.equal(byId.get('cam-gap')!.coordSource, 'missing');
  assert.equal(byId.get('cam-gap')!.isMissingCoord, true);
  assert.equal(byId.get('unknown-missing')!.coordSource, 'missing');

  const interpAll = interpolateMissingTrackCoords(base, {
    ...DEFAULT_MAP_TOUR_STRATEGY,
    interpolateAllMissing: true,
  });
  const allById = new Map(interpAll.map((p) => [p.assetId, p]));
  assert.equal(allById.get('unknown-missing')!.coordSource, 'interpolated_bridge');
  assert.equal(allById.get('shot-ignore')!.coordSource, 'missing');

  const disabled = interpolateMissingTrackCoords(base, {
    ...DEFAULT_MAP_TOUR_STRATEGY,
    enableInterpolation: false,
  });
  assert.equal(disabled.find((p) => p.assetId === 'cam-bridge')!.coordSource, 'missing');
});

test('detectCameraHourShiftHint detects +8h and -8h clock misconfigurations', () => {
  const phoneAnchors: RawTourAssetInput[] = [
    makeAsset({
      id: 'p1',
      cameraModel: 'iPhone 16 Pro',
      takenAtMs: BASE_TIME_MS,
      wgs84: HANGZHOU_WEST_LAKE,
    }),
    makeAsset({
      id: 'p2',
      cameraModel: 'iPhone 16 Pro',
      takenAtMs: BASE_TIME_MS + 30 * MIN_MS,
      wgs84: { lat: 30.265, lon: 120.155 },
    }),
    makeAsset({
      id: 'p3',
      cameraModel: 'iPhone 16 Pro',
      takenAtMs: BASE_TIME_MS + 60 * MIN_MS,
      wgs84: { lat: 30.272, lon: 120.162 },
    }),
  ];

  // 微单机身时钟快了 +8h → 建议偏移 -8h
  const fastCamera: RawTourAssetInput[] = [
    makeAsset({
      id: 's1',
      cameraModel: 'SONY ILCE-7M4',
      takenAtMs: BASE_TIME_MS + 8 * HOUR_MS + 10 * MIN_MS,
    }),
    makeAsset({
      id: 's2',
      cameraModel: 'SONY ILCE-7M4',
      takenAtMs: BASE_TIME_MS + 8 * HOUR_MS + 20 * MIN_MS,
    }),
    makeAsset({
      id: 's3',
      cameraModel: 'SONY ILCE-7M4',
      takenAtMs: BASE_TIME_MS + 8 * HOUR_MS + 45 * MIN_MS,
    }),
  ];

  // 另一台微单时钟慢了 -8h → 建议偏移 +8h
  const slowCamera: RawTourAssetInput[] = [
    makeAsset({
      id: 'f1',
      cameraModel: 'FUJIFILM X-T5',
      takenAtMs: BASE_TIME_MS - 8 * HOUR_MS + 15 * MIN_MS,
    }),
    makeAsset({
      id: 'f2',
      cameraModel: 'FUJIFILM X-T5',
      takenAtMs: BASE_TIME_MS - 8 * HOUR_MS + 40 * MIN_MS,
    }),
  ];

  const hints = detectCameraHourShiftHint([...phoneAnchors, ...fastCamera, ...slowCamera]);
  const sonyHint = hints.find((h) => h.cameraModel === 'SONY ILCE-7M4');
  assert.ok(sonyHint, 'should detect SONY hour shift');
  assert.equal(sonyHint.suggestedOffsetHours, -8);
  assert.equal(sonyHint.baselineHitCount, 0);
  assert.equal(sonyHint.shiftedHitCount, 3);

  const fujiHint = hints.find((h) => h.cameraModel === 'FUJIFILM X-T5');
  assert.ok(fujiHint, 'should detect FUJIFILM hour shift');
  assert.equal(fujiHint.suggestedOffsetHours, 8);
  assert.equal(fujiHint.baselineHitCount, 0);
  assert.equal(fujiHint.shiftedHitCount, 2);

  // 已经校准的机身不应再弹出建议
  const calibrated = detectCameraHourShiftHint([
    ...phoneAnchors,
    makeAsset({
      id: 'ok1',
      cameraModel: 'SONY ILCE-7M4',
      takenAtMs: BASE_TIME_MS + 10 * MIN_MS,
    }),
    makeAsset({
      id: 'ok2',
      cameraModel: 'SONY ILCE-7M4',
      takenAtMs: BASE_TIME_MS + 45 * MIN_MS,
    }),
  ]);
  assert.equal(calibrated.length, 0);
});

test('planFrameThenMoveCamera handles in-viewport direct move, two-stage framing, arc lift and speed scaling', () => {
  // 1. 屏内近点：单段直飞，无拉远框入阶段
  const nearTarget = { lat: 30.261, lon: 120.151 };
  const direct = planFrameThenMoveCamera({
    currentCenter: HANGZHOU_WEST_LAKE,
    currentSpanMeters: 4_000,
    toCoord: nearTarget,
    targetSpanMeters: 1_500,
    targetPitchDeg: 35,
    targetHeadingDeg: 45,
  });
  assert.equal(direct.framingStage, null);
  assert.deepEqual(direct.moveStage, {
    lat: nearTarget.lat,
    lon: nearTarget.lon,
    spanMeters: 1_500,
    pitchDeg: 35,
    headingDeg: 45,
    durationMs: 380,
  });

  // 2. 屏外跨城：先拉远框住 [anchor -> toCoord] 并压平俯仰 <= 22°，再落位到目标
  const twoStage = planFrameThenMoveCamera({
    currentCenter: HANGZHOU_WEST_LAKE,
    currentSpanMeters: 10_000,
    fromCoord: HANGZHOU_WEST_LAKE,
    toCoord: SHANGHAI_BUND,
    targetSpanMeters: 12_000,
    targetPitchDeg: 45,
    targetHeadingDeg: 30,
  });
  assert.ok(twoStage.framingStage !== null);
  const hzShMeters = haversineDistanceMeters(HANGZHOU_WEST_LAKE, SHANGHAI_BUND);
  assert.ok(twoStage.framingStage.spanMeters > hzShMeters * 1.6);
  assert.equal(twoStage.framingStage.pitchDeg, 22);
  assert.equal(twoStage.framingStage.headingDeg, 30);
  assert.ok(twoStage.framingStage.holdMs !== undefined && twoStage.framingStage.holdMs >= 35);
  assert.ok(twoStage.framingStage.lat > HANGZHOU_WEST_LAKE.lat && twoStage.framingStage.lat < SHANGHAI_BUND.lat);
  assert.equal(twoStage.moveStage.lat, SHANGHAI_BUND.lat);
  assert.equal(twoStage.moveStage.lon, SHANGHAI_BUND.lon);
  assert.equal(twoStage.moveStage.spanMeters, 12_000);
  assert.equal(twoStage.moveStage.pitchDeg, 45);

  // fromCoord 距 currentCenter 过远时退回 currentCenter 作为锚点
  const fallbackAnchor = planFrameThenMoveCamera({
    currentCenter: HANGZHOU_WEST_LAKE,
    currentSpanMeters: 10_000,
    fromCoord: BEIJING_SUMMER_PALACE,
    toCoord: SHANGHAI_BUND,
    targetSpanMeters: 12_000,
  });
  assert.ok(fallbackAnchor.framingStage !== null);
  assert.equal(fallbackAnchor.framingStage.lat, twoStage.framingStage.lat);
  assert.equal(fallbackAnchor.framingStage.lon, twoStage.framingStage.lon);

  // 3. 屏内但指定跨城航弧最低高度时，强制触发拉远阶段
  const arcLift = planFrameThenMoveCamera({
    currentCenter: HANGZHOU_WEST_LAKE,
    currentSpanMeters: 4_000,
    toCoord: nearTarget,
    targetSpanMeters: 2_000,
    minFramingSpanMeters: 180_000,
  });
  assert.ok(arcLift.framingStage !== null);
  assert.ok(arcLift.framingStage.spanMeters >= 180_000);

  // 4. 倍速缩放与时长夹紧
  const fastTwoStage = planFrameThenMoveCamera({
    currentCenter: HANGZHOU_WEST_LAKE,
    currentSpanMeters: 10_000,
    fromCoord: HANGZHOU_WEST_LAKE,
    toCoord: SHANGHAI_BUND,
    targetSpanMeters: 12_000,
    speedMultiplier: 2,
  });
  const ultraFastDirect = planFrameThenMoveCamera({
    currentCenter: HANGZHOU_WEST_LAKE,
    currentSpanMeters: 4_000,
    toCoord: nearTarget,
    targetSpanMeters: 1_500,
    speedMultiplier: 10,
  });
  const slowDirect = planFrameThenMoveCamera({
    currentCenter: HANGZHOU_WEST_LAKE,
    currentSpanMeters: 4_000,
    toCoord: nearTarget,
    targetSpanMeters: 1_500,
    speedMultiplier: 0.1,
  });
  assert.ok(fastTwoStage.framingStage !== null);
  assert.ok(fastTwoStage.framingStage.durationMs < twoStage.framingStage.durationMs);
  assert.ok(fastTwoStage.framingStage.holdMs! < twoStage.framingStage.holdMs!);
  assert.ok(fastTwoStage.moveStage.durationMs < twoStage.moveStage.durationMs);
  assert.equal(ultraFastDirect.moveStage.durationMs, 140);
  assert.equal(slowDirect.moveStage.durationMs, 680);
});
