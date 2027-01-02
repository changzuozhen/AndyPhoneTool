import assert from 'node:assert/strict';
import test from 'node:test';

import { haversineDistanceMeters, projectCoordForMap } from '../src/lib/photo-map-tour/coords.ts';
import {
  DEMO_TOUR_PLACE_ANCHORS,
  loadDemoMapTourAssets,
} from '../src/lib/photo-map-tour/demoTourDataset.ts';
import {
  buildProjectedTrackPolylines,
  buildViewportLodMarkers,
} from '../src/lib/photo-map-tour/director.ts';
import { detectCameraHourShiftHint } from '../src/lib/photo-map-tour/interpolation.ts';
import {
  TRACK_LANE_PALETTE,
  buildPhotoMapTrackGraph,
} from '../src/lib/photo-map-tour/trackGraph.ts';
import type { RawTourAssetInput, Wgs84Coord } from '../src/lib/photo-map-tour/types.ts';

const MIN_MS = 60_000;
const HOUR_MS = 3_600_000;
const BASE_MS = Date.UTC(2026, 6, 12, 0, 0, 0); // 2026-07-12 08:00 CST

function makeInput(
  overrides: Partial<RawTourAssetInput> & { id: string; takenAtMs: number },
): RawTourAssetInput {
  return {
    source: 'demo',
    mediaType: 'photo',
    filename: `${overrides.id}.JPG`,
    uri: `demo://${overrides.id}.JPG`,
    thumbUri: `demo://thumb/${overrides.id}.JPG`,
    width: 4032,
    height: 3024,
    rating: 3,
    ...overrides,
  };
}

function offsetMeters(base: Wgs84Coord, northMeters: number, eastMeters: number): Wgs84Coord {
  const dLat = northMeters / 111_320;
  const cosLat = Math.cos((base.lat * Math.PI) / 180);
  const dLon = eastMeters / (111_320 * cosLat);
  return {
    lat: Number((base.lat + dLat).toFixed(6)),
    lon: Number((base.lon + dLon).toFixed(6)),
  };
}

test('Fixture 1 (§4.3.D-1): 同城景区 30 分钟 80 张连拍（±40m 漂移）严格吸附为 1 个停留点且封面按星标与微单优先级选优', () => {
  const center = DEMO_TOUR_PLACE_ANCHORS.hzWestLake;
  const inputs: RawTourAssetInput[] = [];

  for (let i = 0; i < 80; i += 1) {
    const angle = (i / 80) * Math.PI * 6;
    const driftNorth = Math.sin(angle) * 38;
    const driftEast = Math.cos(angle) * 38;
    const isHeroFiveStar = i === 57;
    inputs.push(
      makeInput({
        id: `burst-${i + 1}`,
        takenAtMs: BASE_MS + Math.floor((i * 30 * MIN_MS) / 80),
        wgs84: offsetMeters(center, driftNorth, driftEast),
        cameraModel: isHeroFiveStar ? 'SONY ILCE-7M4' : 'iPhone 15 Pro',
        width: isHeroFiveStar ? 7008 : 4032,
        height: isHeroFiveStar ? 4672 : 3024,
        rating: isHeroFiveStar ? 5 : i % 10 === 0 ? 4 : 2,
        placeLabel: '杭州西湖景区',
        cityLabel: '杭州',
      }),
    );
  }

  const graph = buildPhotoMapTrackGraph(inputs);
  assert.equal(graph.stayNodes.length, 1, '80 burst photos within ±40m must merge into 1 StayNode');
  assert.equal(graph.segments.length, 0, 'single stay node must have 0 hairball segments');
  assert.equal(graph.lanes.length, 1);
  assert.equal(graph.primaryLaneId, 'A');
  assert.equal(graph.lanes[0].colorToken, TRACK_LANE_PALETTE[0]);
  assert.equal(graph.stayNodes[0].pointIds.length, 80);
  assert.equal(graph.stayNodes[0].coverAssetId, 'burst-58', '5-star Sony landscape shot wins cover');
  assert.ok(graph.stayNodes[0].radiusMeters <= 60);

  // 无高星时微单横图优先于普通手机照
  const unratedInputs: RawTourAssetInput[] = [
    makeInput({
      id: 'phone-1',
      takenAtMs: BASE_MS,
      wgs84: center,
      cameraModel: 'iPhone 15 Pro',
      rating: 0,
    }),
    makeInput({
      id: 'sony-land',
      takenAtMs: BASE_MS + 2 * MIN_MS,
      wgs84: offsetMeters(center, 15, 10),
      cameraModel: 'SONY ILCE-7M4',
      width: 7008,
      height: 4672,
      rating: 0,
    }),
    makeInput({
      id: 'phone-2',
      takenAtMs: BASE_MS + 4 * MIN_MS,
      wgs84: offsetMeters(center, -10, 12),
      cameraModel: 'iPhone 15 Pro',
      rating: 0,
    }),
  ];
  const unratedGraph = buildPhotoMapTrackGraph(unratedInputs);
  assert.equal(unratedGraph.stayNodes[0].coverAssetId, 'sony-land');
});

test('Fixture 2 (§4.3.D-2): 单人跨城静默 >= 2 小时且后续不回跳 → 归入单轨并生成 flight_arc 大圆弧线（含当日往返）', () => {
  const sh = DEMO_TOUR_PLACE_ANCHORS.shBund;
  const bj = DEMO_TOUR_PLACE_ANCHORS.bjSummerPalace;

  const inputs: RawTourAssetInput[] = [
    makeInput({ id: 'sh-1', takenAtMs: BASE_MS, wgs84: sh, cityLabel: '上海' }),
    makeInput({
      id: 'sh-2',
      takenAtMs: BASE_MS + 20 * MIN_MS,
      wgs84: offsetMeters(sh, 80, 60),
      cityLabel: '上海',
    }),
    // 静默 2.5 小时后落地北京连续出片且 2h 内不回跳上海
    makeInput({
      id: 'bj-1',
      takenAtMs: BASE_MS + 20 * MIN_MS + 2.5 * HOUR_MS,
      wgs84: bj,
      cityLabel: '北京',
    }),
    makeInput({
      id: 'bj-2',
      takenAtMs: BASE_MS + 3.2 * HOUR_MS,
      wgs84: offsetMeters(bj, 110, -50),
      cityLabel: '北京',
    }),
    makeInput({
      id: 'bj-3',
      takenAtMs: BASE_MS + 6.0 * HOUR_MS,
      wgs84: offsetMeters(bj, 900, 400),
      cityLabel: '北京',
    }),
    // 晚间静默 2.5 小时飞回上海
    makeInput({
      id: 'sh-return',
      takenAtMs: BASE_MS + 8.5 * HOUR_MS,
      wgs84: sh,
      cityLabel: '上海',
    }),
  ];

  const graph = buildPhotoMapTrackGraph(inputs);
  assert.equal(graph.lanes.length, 1, 'single traveler flight must remain on 1 lane');
  assert.equal(graph.forkMergeEvents.length, 0);

  const flightSegments = graph.segments.filter((s) => s.kind === 'flight_arc');
  assert.equal(flightSegments.length, 2, 'outbound and return flights both emit flight_arc');
  assert.equal(flightSegments[0].waypoints.length, 25, '24-step great-circle arc has 25 waypoints');
  assert.ok(flightSegments[0].distanceKm > 1_000);
});

test('Fixture 3 (§4.3.D-3): 北京与杭州照片每 5 分钟交替出现 → 稳定归流为 A/B 两条完整连续支线，零闪电折线', () => {
  const bj = DEMO_TOUR_PLACE_ANCHORS.bjForbiddenCity;
  const hz = DEMO_TOUR_PLACE_ANCHORS.hzWestLake;
  const inputs: RawTourAssetInput[] = [];

  for (let step = 0; step < 10; step += 1) {
    // 每步沿各自城市缓慢步行 350m，推进各自轨迹
    inputs.push(
      makeInput({
        id: `bj-${step + 1}`,
        takenAtMs: BASE_MS + step * 10 * MIN_MS,
        wgs84: offsetMeters(bj, step * 350, 0),
        cityLabel: '北京',
        ownerUserId: 101,
      }),
      makeInput({
        id: `hz-${step + 1}`,
        takenAtMs: BASE_MS + (step * 10 + 5) * MIN_MS,
        wgs84: offsetMeters(hz, 0, step * 350),
        cityLabel: '杭州',
        ownerUserId: 102,
      }),
    );
  }

  const graph = buildPhotoMapTrackGraph(inputs);
  assert.equal(graph.lanes.length, 2, 'must stably route into exact A and B lanes');
  assert.equal(graph.forkMergeEvents.filter((e) => e.kind === 'fork').length, 1);

  const laneAPoints = graph.points.filter((p) => p.laneId === 'A');
  const laneBPoints = graph.points.filter((p) => p.laneId === 'B');
  assert.equal(laneAPoints.length, 10);
  assert.equal(laneBPoints.length, 10);
  assert.ok(laneAPoints.every((p) => p.cityLabel === '北京'));
  assert.ok(laneBPoints.every((p) => p.cityLabel === '杭州'));

  // 严禁出现任何跨城假连线
  for (const seg of graph.segments) {
    assert.ok(seg.distanceKm < 5, `unexpected cross-city lightning segment: ${seg.distanceKm}km`);
  }
});

test('Fixture 4 (§4.3.D-4): 早合午分晚合（全家旅行）→ 精确产出 1 fork + 1 merge 且共行段零重复杂线', () => {
  const hotel = DEMO_TOUR_PLACE_ANCHORS.bjWangfujingHotel;
  const palace = DEMO_TOUR_PLACE_ANCHORS.bjForbiddenCity;
  const universal = DEMO_TOUR_PLACE_ANCHORS.bjUniversalResort;
  const summerPalace = DEMO_TOUR_PLACE_ANCHORS.bjSummerPalace;
  const dinner = DEMO_TOUR_PLACE_ANCHORS.bjQianmenRestaurant;

  const inputs: RawTourAssetInput[] = [
    // 早晨酒店共同出发（相距 < 80m <= 300m）
    makeInput({
      id: 'morn-101',
      takenAtMs: BASE_MS + 0 * MIN_MS,
      wgs84: hotel,
      ownerUserId: 101,
      cameraModel: 'iPhone 15 Pro',
      placeLabel: '王府井酒店',
    }),
    makeInput({
      id: 'morn-102',
      takenAtMs: BASE_MS + 3 * MIN_MS,
      wgs84: offsetMeters(hotel, 45, -35),
      ownerUserId: 102,
      cameraModel: 'iPhone 14',
      placeLabel: '王府井酒店',
    }),
    // 上午共同游览故宫（<= 300m 合流）
    makeInput({
      id: 'am-101',
      takenAtMs: BASE_MS + 50 * MIN_MS,
      wgs84: palace,
      ownerUserId: 101,
      cameraModel: 'iPhone 15 Pro',
      placeLabel: '故宫',
    }),
    makeInput({
      id: 'am-102',
      takenAtMs: BASE_MS + 54 * MIN_MS,
      wgs84: offsetMeters(palace, -60, 50),
      ownerUserId: 102,
      cameraModel: 'iPhone 14',
      placeLabel: '故宫',
    }),
    // 午后分叉：A 线环球影城 vs B 线颐和园（相距 ~38km 交替出片）
    makeInput({
      id: 'pm-a1',
      takenAtMs: BASE_MS + 3 * HOUR_MS,
      wgs84: universal,
      ownerUserId: 101,
      cameraModel: 'iPhone 15 Pro',
      placeLabel: '环球影城',
    }),
    makeInput({
      id: 'pm-b1',
      takenAtMs: BASE_MS + 3 * HOUR_MS + 6 * MIN_MS,
      wgs84: summerPalace,
      ownerUserId: 102,
      cameraModel: 'iPhone 14',
      placeLabel: '颐和园',
    }),
    makeInput({
      id: 'pm-a2',
      takenAtMs: BASE_MS + 3 * HOUR_MS + 18 * MIN_MS,
      wgs84: offsetMeters(universal, 120, 80),
      ownerUserId: 101,
      cameraModel: 'iPhone 15 Pro',
      placeLabel: '环球影城',
    }),
    makeInput({
      id: 'pm-b2',
      takenAtMs: BASE_MS + 3 * HOUR_MS + 25 * MIN_MS,
      wgs84: offsetMeters(summerPalace, -90, 110),
      ownerUserId: 102,
      cameraModel: 'iPhone 14',
      placeLabel: '颐和园',
    }),
    // 晚间前门餐厅重逢汇合（<= 300m）
    makeInput({
      id: 'eve-101',
      takenAtMs: BASE_MS + 7 * HOUR_MS,
      wgs84: dinner,
      ownerUserId: 101,
      cameraModel: 'iPhone 15 Pro',
      placeLabel: '前门餐厅',
    }),
    makeInput({
      id: 'eve-102',
      takenAtMs: BASE_MS + 7 * HOUR_MS + 2 * MIN_MS,
      wgs84: offsetMeters(dinner, 30, 25),
      ownerUserId: 102,
      cameraModel: 'iPhone 14',
      placeLabel: '前门餐厅',
    }),
    // 晚餐后共同回王府井酒店（单主线无重叠杂线）
    makeInput({
      id: 'night-101',
      takenAtMs: BASE_MS + 8.5 * HOUR_MS,
      wgs84: hotel,
      ownerUserId: 101,
      cameraModel: 'iPhone 15 Pro',
      placeLabel: '王府井酒店',
    }),
    makeInput({
      id: 'night-102',
      takenAtMs: BASE_MS + 8.5 * HOUR_MS + 2 * MIN_MS,
      wgs84: offsetMeters(hotel, 20, -15),
      ownerUserId: 102,
      cameraModel: 'iPhone 14',
      placeLabel: '王府井酒店',
    }),
  ];

  const graph = buildPhotoMapTrackGraph(inputs);
  assert.equal(graph.lanes.length, 2);
  assert.equal(graph.primaryLaneId, 'A');

  const forks = graph.forkMergeEvents.filter((e) => e.kind === 'fork');
  const merges = graph.forkMergeEvents.filter((e) => e.kind === 'merge');
  assert.equal(forks.length, 1, 'must emit exact 1 fork');
  assert.equal(merges.length, 1, 'must emit exact 1 merge');
  assert.equal(forks[0].fromLaneId, 'A');
  assert.equal(forks[0].toLaneId, 'B');
  assert.equal(merges[0].fromLaneId, 'B');
  assert.equal(merges[0].toLaneId, 'A');

  const hotelStay = graph.stayNodes[0];
  assert.equal(hotelStay.deviceCount, 2);
  assert.deepEqual(hotelStay.ownerIds, [101, 102]);

  // 早晨与晚间共行段仅属于主线 A，支线 B 仅含分叉出与汇合入两段
  const laneBSegments = graph.segments.filter((s) => s.laneId === 'B');
  assert.equal(laneBSegments.length, 2);
});

test('Fixture 5 (§4.3.D-5): 微单无 GPS 插值与 +8h/-8h 时区错位校准 + RAW+JPG 归一 + 3★ 快筛保留推算大片', () => {
  const start = DEMO_TOUR_PLACE_ANCHORS.hzWestLake;
  const end = offsetMeters(start, 1_200, 900);

  const inputs: RawTourAssetInput[] = [
    makeInput({
      id: 'phone-prev',
      takenAtMs: BASE_MS,
      wgs84: start,
      cameraModel: 'iPhone 15 Pro',
      rating: 1, // 低星手机轨迹锚点
    }),
    makeInput({
      id: 'phone-next',
      takenAtMs: BASE_MS + 30 * MIN_MS,
      wgs84: end,
      cameraModel: 'iPhone 15 Pro',
      rating: 2,
    }),
    // SONY 微单时钟快 +8h（ARW + JPG 同词干侧车）
    makeInput({
      id: 'sony-arw',
      filename: 'DSC00123.ARW',
      groupStem: 'DSC00123',
      folderId: 10,
      takenAtMs: BASE_MS + 8 * HOUR_MS + 15 * MIN_MS,
      cameraModel: 'SONY ILCE-7M4',
      rating: 5,
    }),
    makeInput({
      id: 'sony-jpg',
      filename: 'DSC00123.JPG',
      groupStem: 'DSC00123',
      folderId: 10,
      takenAtMs: BASE_MS + 8 * HOUR_MS + 15 * MIN_MS,
      cameraModel: 'SONY ILCE-7M4',
      rating: 4,
    }),
    // FUJIFILM 微单时钟慢 -8h
    makeInput({
      id: 'fuji-1',
      filename: 'DSCF0888.JPG',
      takenAtMs: BASE_MS - 8 * HOUR_MS + 10 * MIN_MS,
      cameraModel: 'FUJIFILM X-T5',
      rating: 5,
    }),
  ];

  // 未校准前：两台微单均超出时间窗，严禁误插，进入 missingPoints
  const uncalibrated = buildPhotoMapTrackGraph(inputs);
  assert.equal(uncalibrated.stats.interpolatedCount, 0);
  assert.equal(uncalibrated.missingPoints.length, 2);

  // 自动整小时错位试算同时检出 -8h 与 +8h 建议
  const hints = detectCameraHourShiftHint(inputs);
  assert.equal(hints.find((h) => h.cameraModel === 'SONY ILCE-7M4')?.suggestedOffsetHours, -8);
  assert.equal(hints.find((h) => h.cameraModel === 'FUJIFILM X-T5')?.suggestedOffsetHours, 8);

  const offsets = {
    'SONY ILCE-7M4': -8 * HOUR_MS,
    'FUJIFILM X-T5': 8 * HOUR_MS,
  };
  const calibrated = buildPhotoMapTrackGraph(inputs, { cameraOffsets: offsets });
  assert.equal(calibrated.missingPoints.length, 0);
  assert.equal(calibrated.stats.interpolatedCount, 2);
  for (const pt of calibrated.points.filter((p) => p.isDedicatedCamera)) {
    assert.equal(pt.coordSource, 'interpolated_bridge');
  }

  // 开启 onlyThreeStarPlus 时，5★ 微单大片依然能借未达 3★ 的手机锚点保留插值坐标
  const threeStarOnly = buildPhotoMapTrackGraph(inputs, {
    cameraOffsets: offsets,
    onlyThreeStarPlus: true,
  });
  assert.equal(threeStarOnly.points.length, 2);
  assert.ok(threeStarOnly.points.every((p) => p.rating >= 5 && p.coordSource === 'interpolated_bridge'));
});

test('Fixture 6 (§4.3.D-6): 无坐标截图/空洞不断裂轨迹 + 境内 GCJ-02 纠偏与境外东京 WGS-84 原样透传', () => {
  const hz = DEMO_TOUR_PLACE_ANCHORS.hzWestLake;
  const tokyo = DEMO_TOUR_PLACE_ANCHORS.tyoTower;

  const inputs: RawTourAssetInput[] = [
    makeInput({ id: 'hz-1', takenAtMs: BASE_MS, wgs84: hz, cityLabel: '杭州' }),
    makeInput({
      id: 'shot-1',
      takenAtMs: BASE_MS + 10 * MIN_MS,
      isScreenshot: true,
      cameraModel: 'SONY ILCE-7M4', // 即使伪造微单机型，截图也严禁参与插值
    }),
    makeInput({
      id: 'hz-2',
      takenAtMs: BASE_MS + 25 * MIN_MS,
      wgs84: offsetMeters(hz, 600, 500),
      cityLabel: '杭州',
    }),
    makeInput({
      id: 'void-phone',
      takenAtMs: BASE_MS + 12 * MIN_MS,
      cameraModel: 'iPhone 15 Pro', // 普通无 GPS 转发图默认不插值
    }),
    // 飞往境外东京塔
    makeInput({
      id: 'tyo-1',
      takenAtMs: BASE_MS + 5 * HOUR_MS,
      wgs84: tokyo,
      cityLabel: '东京',
      placeLabel: '东京塔',
    }),
  ];

  const graph = buildPhotoMapTrackGraph(inputs);
  assert.equal(graph.missingPoints.length, 2);
  assert.equal(graph.points.length, 3);
  assert.equal(graph.lanes.length, 1, 'screenshots and missing holes must not break single track');
  assert.equal(graph.segments.length, 2);

  const polylines = buildProjectedTrackPolylines(graph, { coordMode: 'gcj02_auto' });
  const hzGround = polylines[0];
  assert.equal(hzGround.coords[0].coordSystem, 'gcj02');
  assert.ok(haversineDistanceMeters(hz, hzGround.coords[0]) > 200);

  const flightToTokyo = polylines[1];
  const tokyoEnd = flightToTokyo.coords[flightToTokyo.coords.length - 1];
  assert.equal(tokyoEnd.coordSystem, 'wgs84');
  assert.equal(tokyoEnd.lat, tokyo.lat);
  assert.equal(tokyoEnd.lon, tokyo.lon);

  const tokyoMarkers = buildViewportLodMarkers(
    graph,
    { centerLat: tokyo.lat, centerLon: tokyo.lon, spanMeters: 1_500 },
    { coordMode: 'gcj02_auto' },
  );
  assert.equal(tokyoMarkers.length, 1);
  assert.deepEqual(tokyoMarkers[0].coord, projectCoordForMap(tokyo, 'wgs84'));
});

test('Demo Dataset Integration: loadDemoMapTourAssets 端到端产出大本营、飞行弧、1 fork + 1 merge、微单插值与东京边界', () => {
  const demoAssets = loadDemoMapTourAssets();
  const graph = buildPhotoMapTrackGraph(demoAssets);

  assert.equal(graph.lanes.length, 2);
  assert.equal(graph.primaryLaneId, 'A');
  assert.equal(graph.forkMergeEvents.filter((e) => e.kind === 'fork').length, 1);
  assert.equal(graph.forkMergeEvents.filter((e) => e.kind === 'merge').length, 1);
  assert.ok(graph.segments.some((s) => s.kind === 'flight_arc'));
  assert.ok(graph.points.some((p) => p.coordSource === 'interpolated_bridge'));
  assert.ok(graph.missingPoints.some((p) => p.isScreenshot));
  assert.ok(graph.stayNodes.some((s) => s.isHomeBase && s.cityLabel === '杭州'));
});

test('Regression: single-device 2-second burst with 260m-650m GPS jitter never spawns false fork lanes', () => {
  const base = 1_760_600_000_000;
  const inputs: RawTourAssetInput[] = [
    makeInput({
      id: 'local-1',
      takenAtMs: base,
      wgs84: { lat: 30.259, lon: 120.1489 },
      cameraModel: 'iPad Pro',
      placeLabel: '西湖断桥',
    }),
    makeInput({
      id: 'local-2',
      takenAtMs: base + 2_000,
      wgs84: { lat: 30.2618, lon: 120.1516 },
      cameraModel: 'iPad Pro',
      placeLabel: '北山街',
    }),
    makeInput({
      id: 'local-3',
      takenAtMs: base + 4_000,
      wgs84: { lat: 30.2582, lon: 120.1462 },
      cameraModel: 'iPad Pro',
      placeLabel: '白堤',
    }),
    makeInput({
      id: 'local-4',
      takenAtMs: base + 6_000,
      wgs84: { lat: 30.2625, lon: 120.1538 },
      cameraModel: 'iPad Pro',
      placeLabel: '平湖秋月',
    }),
  ];

  const graph = buildPhotoMapTrackGraph(inputs);
  assert.equal(graph.lanes.length, 1);
  assert.equal(graph.forkMergeEvents.length, 0);
  assert.equal(graph.primaryLaneId, 'A');
});
