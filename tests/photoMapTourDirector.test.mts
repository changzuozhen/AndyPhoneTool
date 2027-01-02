import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildTripChapters,
  filterGraphForTripChaptersOnly,
} from '../src/lib/photo-map-tour/chapters.ts';
import { computeBoundingRegion } from '../src/lib/photo-map-tour/coords.ts';
import {
  DEMO_TOUR_PLACE_ANCHORS,
  loadDemoMapTourAssets,
} from '../src/lib/photo-map-tour/demoTourDataset.ts';
import {
  TIME_WINDOW_PRESETS_MS,
  buildCruiseDirectorSchedule,
  buildProjectedTrackPolylines,
  buildViewportLodMarkers,
  computeActiveSubTrackRadars,
  computeWaveformDensityBuckets,
  findCruiseElapsedForAsset,
  resolveLodZoomTier,
  sampleCruisePlaybackAt,
  stepTimeWindowWidth,
} from '../src/lib/photo-map-tour/director.ts';
import {
  composePlaceHierarchy,
  formatPlaybackClock,
  formatRichTourMoment,
  isRawFallbackNoise,
} from '../src/lib/photo-map-tour/placeTimeFormatter.ts';
import { buildPhotoMapTrackGraph } from '../src/lib/photo-map-tour/trackGraph.ts';
import type { PhotoMapBrowseMode, RawTourAssetInput } from '../src/lib/photo-map-tour/types.ts';

const MIN_MS = 60_000;
const HOUR_MS = 3_600_000;

test('五模式上下文连续性：single / window / album / tracks / cruise 共享 TrackGraph、焦点资产、时间窗阶梯与波形桶', () => {
  const graph = buildPhotoMapTrackGraph(loadDemoMapTourAssets());
  const totalSpanMs = graph.tMaxMs - graph.tMinMs;
  assert.equal(TIME_WINDOW_PRESETS_MS.length, 5);
  assert.equal(TIME_WINDOW_PRESETS_MS[0], 30 * MIN_MS);
  assert.equal(TIME_WINDOW_PRESETS_MS[4], Number.POSITIVE_INFINITY);

  // 从全程逐级 narrow 到 30m，再逐级 widen 回全程
  const w24h = stepTimeWindowWidth(totalSpanMs, 'narrow', totalSpanMs);
  assert.equal(w24h, 24 * HOUR_MS);
  const w6h = stepTimeWindowWidth(w24h, 'narrow', totalSpanMs);
  assert.equal(w6h, 6 * HOUR_MS);
  const w2h = stepTimeWindowWidth(w6h, 'narrow', totalSpanMs);
  assert.equal(w2h, 2 * HOUR_MS);
  const w30m = stepTimeWindowWidth(w2h, 'narrow', totalSpanMs);
  assert.equal(w30m, 30 * MIN_MS);
  assert.equal(stepTimeWindowWidth(w30m, 'narrow', totalSpanMs), 30 * MIN_MS);
  assert.equal(stepTimeWindowWidth(w24h, 'widen', totalSpanMs), totalSpanMs);

  // 选定北京故宫插值微单焦点，在五套模式下验证焦点与主轨连续保留
  const focusedPoint = graph.points.find((p) => p.coordSource === 'interpolated_bridge')!;
  assert.ok(focusedPoint);

  const modes: readonly PhotoMapBrowseMode[] = ['single', 'window', 'album', 'tracks', 'cruise'];
  for (const mode of modes) {
    const windowStartMs =
      mode === 'single'
        ? focusedPoint.effectiveTimeMs
        : mode === 'window'
          ? focusedPoint.effectiveTimeMs - HOUR_MS
          : graph.tMinMs;
    const windowEndMs =
      mode === 'single'
        ? focusedPoint.effectiveTimeMs
        : mode === 'window'
          ? focusedPoint.effectiveTimeMs + HOUR_MS
          : graph.tMaxMs;
    const spanMeters = mode === 'single' ? 1_200 : mode === 'window' ? 12_000 : 2_400_000;

    const markers = buildViewportLodMarkers(
      graph,
      {
        centerLat: focusedPoint.wgs84!.lat,
        centerLon: focusedPoint.wgs84!.lon,
        spanMeters,
      },
      {
        windowStartMs,
        windowEndMs,
        focusedAssetId: focusedPoint.assetId,
        highlightedLaneId: graph.primaryLaneId,
      },
    );
    assert.ok(markers.length >= 1, `mode ${mode} should render markers`);
    if (mode === 'single') {
      assert.equal(markers[0].assetId, focusedPoint.assetId);
    }
  }

  // 轨道独奏与主副高亮连续性
  const allLines = buildProjectedTrackPolylines(graph, { activeLaneId: 'A' });
  assert.ok(allLines.some((l) => l.laneId === 'A' && l.isPrimary && !l.isDimmed));
  assert.ok(allLines.some((l) => l.laneId === 'B' && !l.isPrimary && l.isDimmed));
  const soloBLines = buildProjectedTrackPolylines(graph, { soloLaneId: 'B' });
  assert.ok(soloBLines.length > 0 && soloBLines.every((l) => l.laneId === 'B' && l.isPrimary));

  // 波形密度桶总数严格等于有坐标点 + 无坐标点
  const buckets = computeWaveformDensityBuckets(graph, 36);
  assert.equal(buckets.length, 36);
  const sumValid = buckets.reduce((acc, b) => acc + b.count, 0);
  const sumMissing = buckets.reduce((acc, b) => acc + b.missingCount, 0);
  assert.equal(sumValid, graph.points.length);
  assert.equal(sumMissing, graph.missingPoints.length);
});

test('弹性巡游节奏：停留驻留封面轮播、>3h 夜间极快跳过（night_skip）、跨城飞行抬升（flight_hop pitchDeg: 48）', () => {
  const graph = buildPhotoMapTrackGraph(loadDemoMapTourAssets());
  const schedule = buildCruiseDirectorSchedule(graph);
  assert.ok(schedule.length >= 6);

  const stayDwells = schedule.filter((s) => s.kind === 'stay_dwell');
  const nightSkips = schedule.filter((s) => s.kind === 'night_skip');
  const flightHops = schedule.filter((s) => s.kind === 'flight_hop');

  assert.ok(stayDwells.length > 0, 'must include stay_dwell steps');
  assert.ok(nightSkips.length > 0, 'must compress >3h gaps into night_skip steps');
  assert.ok(flightHops.length > 0, 'must elevate flight_arc transitions into flight_hop steps');

  for (const hop of flightHops) {
    assert.equal(hop.pitchDeg, 48, 'flight_hop must set pitchDeg: 48');
    assert.ok(hop.spanMeters >= 140_000, 'flight_hop must lift camera span high above city level');
  }

  for (const skip of nightSkips) {
    assert.ok(
      skip.durationPlaybackMs <= 800 && skip.durationPlaybackMs < stayDwells[0].durationPlaybackMs,
      'night_skip must play back significantly faster than stay_dwell',
    );
  }

  // 验证停留多封面轮播采样与全程单调推进
  const multiCoverDwellIdx = schedule.findIndex(
    (s) => s.kind === 'stay_dwell' && s.focusAssetIds.length >= 2,
  );
  assert.ok(multiCoverDwellIdx >= 0);
  const dwellOffsetMs = schedule
    .slice(0, multiCoverDwellIdx)
    .reduce((acc, s) => acc + s.durationPlaybackMs, 0);
  const dwellStep = schedule[multiCoverDwellIdx];

  const earlySample = sampleCruisePlaybackAt(schedule, dwellOffsetMs + 50);
  const lateSample = sampleCruisePlaybackAt(
    schedule,
    dwellOffsetMs + dwellStep.durationPlaybackMs - 50,
  );
  assert.equal(earlySample.focusAssetId, dwellStep.focusAssetIds[0]);
  assert.equal(
    lateSample.focusAssetId,
    dwellStep.focusAssetIds[dwellStep.focusAssetIds.length - 1],
  );

  // 飞行弧中段镜头高度高于起落停留点
  const hopIdx = schedule.findIndex((s) => s.kind === 'flight_hop');
  const hopStartMs = schedule.slice(0, hopIdx).reduce((acc, s) => acc + s.durationPlaybackMs, 0);
  const midFlight = sampleCruisePlaybackAt(
    schedule,
    hopStartMs + schedule[hopIdx].durationPlaybackMs * 0.5,
  );
  assert.equal(midFlight.pitchDeg, 48);
  assert.ok(midFlight.spanMeters >= 140_000);

  const totalDuration = schedule.reduce((acc, s) => acc + s.durationPlaybackMs, 0);
  const endSample = sampleCruisePlaybackAt(schedule, totalDuration + 500);
  assert.equal(endSample.finished, true);
  assert.equal(endSample.progress, 1);
});

test('并发支线雷达激活条件：仅在分叉至汇合活跃区间弹出，且支持 Tab 主副轨互换', () => {
  const graph = buildPhotoMapTrackGraph(loadDemoMapTourAssets());
  const forkEv = graph.forkMergeEvents.find((e) => e.kind === 'fork')!;
  const mergeEv = graph.forkMergeEvents.find((e) => e.kind === 'merge')!;
  assert.ok(forkEv && mergeEv);

  // 分叉前（早晨酒店合流时段）与汇合后（晚餐重逢时段）均不弹出雷达
  const beforeFork = computeActiveSubTrackRadars(graph, forkEv.atMs - 2 * HOUR_MS, 'A');
  assert.equal(beforeFork.length, 0);

  const afterMerge = computeActiveSubTrackRadars(graph, mergeEv.atMs + 10 * MIN_MS, 'A');
  assert.equal(afterMerge.length, 0);

  // 并发区间中点：主线为 A 时雷达播报 B 线（颐和园，相距 ~38km）
  const midConcurrentMs = forkEv.atMs + 20 * MIN_MS;
  const radarOnA = computeActiveSubTrackRadars(graph, midConcurrentMs, 'A');
  assert.equal(radarOnA.length, 1);
  assert.equal(radarOnA[0].laneId, 'B');
  assert.ok(radarOnA[0].placeLabel.includes('颐和园'));
  assert.ok(
    radarOnA[0].distanceToPrimaryKm > 30 && radarOnA[0].distanceToPrimaryKm < 46,
    `expected ~38km distance, got ${radarOnA[0].distanceToPrimaryKm}km`,
  );

  // 单击雷达 / Tab 互换主副机位为 B 线后，原 A 线（环球影城）退入小窗
  const radarOnB = computeActiveSubTrackRadars(graph, midConcurrentMs, 'B');
  assert.equal(radarOnB.length, 1);
  assert.equal(radarOnB[0].laneId, 'A');
  assert.ok(radarOnB[0].placeLabel.includes('环球影城'));
});

test('大本营与远行篇章切分：识别杭州常驻大本营，折叠日常通勤仅保留北京/上海/东京远行篇章', () => {
  const graph = buildPhotoMapTrackGraph(loadDemoMapTourAssets());
  const { chapters, homeBaseCity } = buildTripChapters(graph);

  assert.equal(homeBaseCity, '杭州');
  assert.ok(chapters.some((c) => c.isHomeBaseCommute && c.distinctCities.includes('杭州')));

  const awayChapters = chapters.filter((c) => !c.isHomeBaseCommute);
  const awayTitles = awayChapters.map((c) => c.title);
  assert.ok(awayTitles.some((t) => t.includes('07月') && t.includes('北京')));
  assert.ok(awayTitles.some((t) => t.includes('09月') && t.includes('上海')));
  assert.ok(awayTitles.some((t) => t.includes('10月') && t.includes('东京')));

  const filtered = filterGraphForTripChaptersOnly(graph, chapters);
  assert.ok(filtered.stayNodes.length > 0 && filtered.stayNodes.length < graph.stayNodes.length);
  assert.ok(filtered.stayNodes.every((s) => !s.isHomeBase && s.cityLabel !== '杭州'));

  // 仅巡游远行篇章时间表不再包含杭州大本营驻留
  const awayCruise = buildCruiseDirectorSchedule(graph, {
    onlyTripChapters: true,
    chapters,
  });
  assert.ok(awayCruise.length > 0);
  assert.ok(awayCruise.every((step) => !step.label.includes('西湖') && !step.label.includes('西溪')));
});

test('三级缩放呼吸与 LOD 视口硬预算：默认 <= 48、极端传入上限绝不超过 60、支持隐藏推算点与叠卡缩略图', () => {
  assert.equal(resolveLodZoomTier(120_000), 'far_cluster');
  assert.equal(resolveLodZoomTier(35_000), 'mid_stack');
  assert.equal(resolveLodZoomTier(10_000), 'mid_stack');
  assert.equal(resolveLodZoomTier(3_500), 'mid_stack');
  assert.equal(resolveLodZoomTier(3_499), 'near_frame');

  // 构造 160 个独立街区点（间距 > 350m 使各自成独立 StayNode）检验三级视口预算硬上限
  const base = DEMO_TOUR_PLACE_ANCHORS.shBund;
  const denseInputs: RawTourAssetInput[] = [];
  for (let i = 0; i < 160; i += 1) {
    const row = Math.floor(i / 16);
    const col = i % 16;
    denseInputs.push({
      id: `dense-${i + 1}`,
      source: 'demo',
      mediaType: 'photo',
      filename: `DENSE_${i + 1}.JPG`,
      uri: `demo://dense/${i + 1}.JPG`,
      thumbUri: `demo://thumb/${i + 1}.JPG`,
      width: 4000,
      height: 3000,
      takenAtMs: Date.UTC(2026, 8, 1, 0, 0, 0) + i * 3 * MIN_MS,
      rating: i === 123 ? 5 : (i % 5) + 1,
      wgs84: {
        lat: base.lat + row * 0.004,
        lon: base.lon + col * 0.004,
      },
      placeLabel: `街角点位 ${i + 1}`,
      cityLabel: '上海',
    });
  }

  const denseGraph = buildPhotoMapTrackGraph(denseInputs);
  assert.equal(denseGraph.stayNodes.length, 160);
  const bounds = computeBoundingRegion(denseInputs.map((d) => d.wgs84!));

  // 默认预算 <= 48（近景、中景均严格受控，且焦点资产保底留存）
  const nearDefault = buildViewportLodMarkers(
    denseGraph,
    { centerLat: bounds.centerLat, centerLon: bounds.centerLon, spanMeters: 2_500, latDelta: 0.2, lonDelta: 0.2 },
    { focusedAssetId: 'dense-124' },
  );
  assert.ok(nearDefault.length <= 48, `default budget exceeded: ${nearDefault.length}`);
  assert.ok(nearDefault.some((m) => m.assetId === 'dense-124'), 'focused asset must survive LOD culling');

  // 即使调用方传入 maxMarkers: 500，硬上限绝不超过 60
  const nearCapped = buildViewportLodMarkers(
    denseGraph,
    { centerLat: bounds.centerLat, centerLon: bounds.centerLon, spanMeters: 2_500, latDelta: 0.2, lonDelta: 0.2 },
    { maxMarkers: 500 },
  );
  assert.equal(nearCapped.length, 60);

  const midCapped = buildViewportLodMarkers(
    denseGraph,
    { centerLat: bounds.centerLat, centerLon: bounds.centerLon, spanMeters: 18_000, latDelta: 0.2, lonDelta: 0.2 },
    { maxMarkers: 999 },
  );
  assert.equal(midCapped.length, 60);

  // mid_stack 最多收集 3 张 stackThumbUris，showInterpolated: false 可隐藏推算点
  const demoGraph = buildPhotoMapTrackGraph(loadDemoMapTourAssets());
  const palaceMid = buildViewportLodMarkers(demoGraph, {
    centerLat: DEMO_TOUR_PLACE_ANCHORS.bjForbiddenCity.lat,
    centerLon: DEMO_TOUR_PLACE_ANCHORS.bjForbiddenCity.lon,
    spanMeters: 8_000,
  });
  assert.ok(palaceMid.length > 0);
  for (const m of palaceMid) {
    assert.equal(m.tier, 'mid_stack');
    assert.ok((m.stackThumbUris?.length ?? 0) <= 3);
  }

  const nearWithInterp = buildViewportLodMarkers(
    demoGraph,
    {
      centerLat: DEMO_TOUR_PLACE_ANCHORS.bjForbiddenCity.lat,
      centerLon: DEMO_TOUR_PLACE_ANCHORS.bjForbiddenCity.lon,
      spanMeters: 800,
    },
    { showInterpolated: true },
  );
  const nearWithoutInterp = buildViewportLodMarkers(
    demoGraph,
    {
      centerLat: DEMO_TOUR_PLACE_ANCHORS.bjForbiddenCity.lat,
      centerLon: DEMO_TOUR_PLACE_ANCHORS.bjForbiddenCity.lon,
      spanMeters: 800,
    },
    { showInterpolated: false },
  );
  assert.ok(nearWithInterp.some((m) => m.isInterpolated));
  assert.ok(nearWithoutInterp.every((m) => !m.isInterpolated));
  assert.ok(nearWithoutInterp.length < nearWithInterp.length);
});

test('near_frame Z 序尾置、同址 20m 焦点封面胜出与 single 模式停留点收拢', () => {
  const base = DEMO_TOUR_PLACE_ANCHORS.shBund;
  const t0 = Date.UTC(2026, 8, 10, 1, 0, 0);

  // 1. Z 序尾置：即使 focusedAssetId 拍摄时间最早也排最后，hoveredAssetId 次之
  const spacedInputs: RawTourAssetInput[] = [
    {
      id: 'early',
      source: 'demo',
      mediaType: 'photo',
      filename: 'EARLY.JPG',
      uri: 'demo://early.JPG',
      width: 4000,
      height: 3000,
      takenAtMs: t0,
      wgs84: { lat: base.lat, lon: base.lon },
    },
    {
      id: 'mid',
      source: 'demo',
      mediaType: 'photo',
      filename: 'MID.JPG',
      uri: 'demo://mid.JPG',
      width: 4000,
      height: 3000,
      takenAtMs: t0 + 10 * MIN_MS,
      wgs84: { lat: base.lat + 0.005, lon: base.lon },
    },
    {
      id: 'late',
      source: 'demo',
      mediaType: 'photo',
      filename: 'LATE.JPG',
      uri: 'demo://late.JPG',
      width: 4000,
      height: 3000,
      takenAtMs: t0 + 20 * MIN_MS,
      wgs84: { lat: base.lat + 0.01, lon: base.lon },
    },
  ];
  const spacedGraph = buildPhotoMapTrackGraph(spacedInputs);
  const spacedRegion = { centerLat: base.lat + 0.005, centerLon: base.lon, spanMeters: 2_500, latDelta: 0.05, lonDelta: 0.05 };
  const zOrdered = buildViewportLodMarkers(spacedGraph, spacedRegion, {
    focusedAssetId: 'early',
    hoveredAssetId: 'mid',
  });
  assert.deepEqual(zOrdered.map((m) => m.assetId), ['late', 'mid', 'early']);

  // mid_stack 与 far_cluster 同样保证 focusedAssetId 排在最后一位
  const midZ = buildViewportLodMarkers(
    spacedGraph,
    { centerLat: base.lat + 0.005, centerLon: base.lon, spanMeters: 8_000, latDelta: 0.1, lonDelta: 0.1 },
    { focusedAssetId: 'early', hoveredAssetId: 'mid' },
  );
  assert.equal(midZ[midZ.length - 1].assetId, 'early');
  assert.equal(midZ[midZ.length - 2].assetId, 'mid');

  const demoGraph = buildPhotoMapTrackGraph(loadDemoMapTourAssets());
  const earliestDemo = [...demoGraph.points].sort((a, b) => a.effectiveTimeMs - b.effectiveTimeMs)[0];
  const farZ = buildViewportLodMarkers(
    demoGraph,
    { centerLat: earliestDemo.wgs84!.lat, centerLon: earliestDemo.wgs84!.lon, spanMeters: 3_000_000 },
    { focusedAssetId: earliestDemo.assetId },
  );
  assert.ok(farZ.length > 1);
  assert.equal(farZ[farZ.length - 1].assetId, earliestDemo.assetId);

  // 2. < 20m 同址多张照片在 near_frame 轮流切换 focusedAssetId 时始终由焦点胜出并累加 count
  const coLocatedInputs: RawTourAssetInput[] = [
    {
      id: 'col-low',
      source: 'demo',
      mediaType: 'photo',
      filename: 'COL_LOW.JPG',
      uri: 'demo://col-low.JPG',
      width: 4000,
      height: 3000,
      takenAtMs: t0,
      rating: 1,
      cameraModel: 'iPhone 16 Pro',
      wgs84: { lat: base.lat, lon: base.lon },
    },
    {
      id: 'col-mid',
      source: 'demo',
      mediaType: 'photo',
      filename: 'COL_MID.JPG',
      uri: 'demo://col-mid.JPG',
      width: 4000,
      height: 3000,
      takenAtMs: t0 + MIN_MS,
      rating: 3,
      cameraModel: 'SONY ILCE-7M4',
      wgs84: { lat: base.lat + 0.00004, lon: base.lon }, // ~4.4m
    },
    {
      id: 'col-high',
      source: 'demo',
      mediaType: 'photo',
      filename: 'COL_HIGH.JPG',
      uri: 'demo://col-high.JPG',
      width: 4000,
      height: 3000,
      takenAtMs: t0 + 2 * MIN_MS,
      rating: 5,
      cameraModel: 'FUJIFILM X-T5',
      wgs84: { lat: base.lat + 0.00008, lon: base.lon }, // ~8.9m
    },
    {
      id: 'col-far',
      source: 'demo',
      mediaType: 'photo',
      filename: 'COL_FAR.JPG',
      uri: 'demo://col-far.JPG',
      width: 4000,
      height: 3000,
      takenAtMs: t0 + 3 * MIN_MS,
      rating: 2,
      wgs84: { lat: base.lat + 0.0006, lon: base.lon }, // ~66.7m
    },
  ];
  const coGraph = buildPhotoMapTrackGraph(coLocatedInputs);
  const coRegion = { centerLat: base.lat, centerLon: base.lon, spanMeters: 1_200, latDelta: 0.02, lonDelta: 0.02 };

  for (const targetId of ['col-low', 'col-mid', 'col-high']) {
    const markers = buildViewportLodMarkers(coGraph, coRegion, {
      browseMode: 'cruise',
      focusedAssetId: targetId,
    });
    assert.equal(markers.length, 2, `focus ${targetId} should collapse 3 co-located points into 1`);
    assert.equal(markers[0].assetId, 'col-far');
    assert.equal(markers[0].count, 1);
    assert.equal(markers[1].assetId, targetId);
    assert.equal(markers[1].count, 3);
    assert.ok(markers[1].deviceCount >= 2);
  }

  // 3. browseMode: 'single' 将同停留点（含 >=20m 但在同一 StayNode 内）其余照片收拢到焦点卡 count，远点保留
  const singleInputs: RawTourAssetInput[] = [
    {
      id: 'sg-focus',
      source: 'demo',
      mediaType: 'photo',
      filename: 'SG_1.JPG',
      uri: 'demo://sg-1.JPG',
      width: 4000,
      height: 3000,
      takenAtMs: t0,
      rating: 2,
      wgs84: { lat: base.lat, lon: base.lon },
    },
    {
      id: 'sg-same-stay',
      source: 'demo',
      mediaType: 'photo',
      filename: 'SG_2.JPG',
      uri: 'demo://sg-2.JPG',
      width: 4000,
      height: 3000,
      takenAtMs: t0 + MIN_MS,
      rating: 5,
      wgs84: { lat: base.lat + 0.0008, lon: base.lon }, // ~89m，同停留点
    },
    {
      id: 'sg-near-40m',
      source: 'demo',
      mediaType: 'photo',
      filename: 'SG_3.JPG',
      uri: 'demo://sg-3.JPG',
      width: 4000,
      height: 3000,
      takenAtMs: t0 + 2 * MIN_MS,
      rating: 4,
      wgs84: { lat: base.lat + 0.0002, lon: base.lon }, // ~22m
    },
    {
      id: 'sg-other-stay',
      source: 'demo',
      mediaType: 'photo',
      filename: 'SG_4.JPG',
      uri: 'demo://sg-4.JPG',
      width: 4000,
      height: 3000,
      takenAtMs: t0 + 3 * MIN_MS,
      rating: 4,
      wgs84: { lat: base.lat + 0.005, lon: base.lon }, // ~556m，独立停留点
    },
  ];
  const singleGraph = buildPhotoMapTrackGraph(singleInputs);
  const singleMarkers = buildViewportLodMarkers(singleGraph, coRegion, {
    browseMode: 'single',
    focusedAssetId: 'sg-focus',
  });
  assert.equal(singleMarkers.length, 2);
  assert.equal(singleMarkers[0].assetId, 'sg-other-stay');
  assert.equal(singleMarkers[0].count, 1);
  assert.equal(singleMarkers[1].assetId, 'sg-focus');
  assert.equal(singleMarkers[1].count, 3);
});

test('时空叙事格式化、零 stay-ID 离线方位兜底与 findCruiseElapsedForAsset 精确往返定位', () => {
  const moment = formatRichTourMoment(Date.UTC(2026, 11, 28, 7, 42, 0)); // 15:42 CST 周一
  assert.equal(moment.periodLabel, '下午');
  assert.equal(moment.hm, '15:42');
  assert.ok(moment.fullNarrative.includes('2026-12-28') && moment.fullNarrative.includes('下午 15:42'));
  assert.equal(formatPlaybackClock(38_000), '00:38');
  assert.equal(formatPlaybackClock(3_912_000), '1:05:12');

  assert.equal(isRawFallbackNoise('stay-37'), true);
  assert.equal(isRawFallbackNoise('IMG_0421.HEIC'), true);
  assert.equal(isRawFallbackNoise('故宫博物院'), false);

  const hierarchy = composePlaceHierarchy({
    city: '北京市',
    district: '昌平区',
    street: '回龙观西大街',
    poi: '回龙观西大街',
  });
  assert.equal(hierarchy.city, '北京');
  assert.equal(hierarchy.shortPlace, '昌平区 · 回龙观西大街');
  assert.equal(hierarchy.fullPlace, '北京 · 昌平区 · 回龙观西大街');

  // 无任何 placeLabel/cityLabel 的本机相册坐标资产绝不能输出 stay-N 或文件名
  const t0 = Date.UTC(2026, 9, 1, 2, 15, 0);
  const unlabeledAssets: RawTourAssetInput[] = [
    {
      id: 'local-1',
      source: 'local',
      mediaType: 'photo',
      filename: 'IMG_1001.HEIC',
      uri: 'ph://local-1',
      width: 4032,
      height: 3024,
      takenAtMs: t0,
      wgs84: { lat: 39.9999, lon: 116.2755 }, // 北京西北方位公开景区
    },
    {
      id: 'local-2',
      source: 'local',
      mediaType: 'photo',
      filename: 'IMG_1002.HEIC',
      uri: 'ph://local-2',
      width: 4032,
      height: 3024,
      takenAtMs: t0 + 15 * MIN_MS,
      wgs84: { lat: 39.9999 + 0.0002, lon: 116.2755 + 0.0002 },
    },
    {
      id: 'local-3',
      source: 'local',
      mediaType: 'photo',
      filename: 'IMG_1003.HEIC',
      uri: 'ph://local-3',
      width: 4032,
      height: 3024,
      takenAtMs: t0 + 50 * MIN_MS,
      wgs84: { lat: 39.9142, lon: 116.4112 }, // 北京中心城区
    },
  ];
  const rawGraph = buildPhotoMapTrackGraph(unlabeledAssets);
  const rawSchedule = buildCruiseDirectorSchedule(rawGraph);
  assert.ok(rawSchedule.length >= 2);
  for (const step of rawSchedule) {
    assert.ok(!/stay-\d+/i.test(step.label), `step label leaked internal id: ${step.label}`);
    assert.ok(!/\.HEIC/i.test(step.label), `step label leaked filename: ${step.label}`);
  }
  assert.ok(rawSchedule.some((s) => s.label.includes('北京')));

  const rawMarkers = buildViewportLodMarkers(rawGraph, {
    centerLat: 39.9999,
    centerLon: 116.2755,
    spanMeters: 1_500,
  });
  for (const m of rawMarkers) {
    assert.ok(!/stay-\d+/i.test(m.title) && !/\.HEIC/i.test(m.title), `marker title leaked: ${m.title}`);
    assert.ok(m.subtitle && /\d{2}-\d{2}\s+周.\s+\d{2}:\d{2}/.test(m.subtitle), `expected card timestamp in subtitle, got: ${m.subtitle}`);
  }

  // findCruiseElapsedForAsset 往返精确匹配多封面驻留焦点
  const demoGraph = buildPhotoMapTrackGraph(loadDemoMapTourAssets());
  const demoSchedule = buildCruiseDirectorSchedule(demoGraph);
  const multiDwell = demoSchedule.find((s) => s.kind === 'stay_dwell' && s.focusAssetIds.length >= 2)!;
  const secondFocusId = multiDwell.focusAssetIds[1];
  const elapsed = findCruiseElapsedForAsset(demoSchedule, secondFocusId, multiDwell.anchorStayId);
  const sampled = sampleCruisePlaybackAt(demoSchedule, elapsed);
  assert.equal(sampled.focusAssetId, secondFocusId);
});
