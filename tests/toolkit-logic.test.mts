import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildDiagnosticMarkdownReport,
  computeTiltAndCompass,
  estimateBatteryPowerWatts,
  formatThermalState,
  maskIpAddress,
} from '../src/lib/device-info/deviceDiagnostics.ts';
import {
  appendSpeedHistory,
  computeJitterMs,
  computeSparklineSeries,
  evaluateLatencyGrade,
  formatSpeedByUnit,
  formatTrafficTotal,
} from '../src/lib/net-speed/speedMetrics.ts';
import {
  clusterBurstAssets,
  createInitialDeckState,
  cullDeckReducer,
  filterAssetsByScope,
  groupSynologyStemAssets,
  normalizePhotoStem,
} from '../src/lib/photo-cull/cullEngine.ts';
import {
  clampZoomPan,
  computeDoubleTapTransform,
  computeFittedImageSize,
  computeFocusPointTransform,
  computeMaxPanBounds,
  computePinchTransform,
} from '../src/lib/photo-cull/zoomMath.ts';
import type { CullAsset, QuickCapsule, SynologyRawItem } from '../src/lib/photo-cull/types.ts';
import {
  encodeSynologyForm,
  mapSynologyError,
  sanitizeTorrentFilename,
} from '../src/lib/synology/formEncoding.ts';

test('PhotoCull: 同词干合并 ARW+JPG 与 MP4+M01.XML 正确成组', () => {
  assert.equal(normalizePhotoStem('C0012M01.XML').stem, 'c0012');
  const raw: SynologyRawItem[] = [
    {
      id: 1,
      filename: 'DSC01001.JPG',
      filesize: 7_500_000,
      time: 1766900000,
      type: 'photo',
      thumbnailUri: 'https://nas.example.com/1',
      focusPoint: { x: 0.4, y: 0.35 },
    },
    {
      id: 2,
      filename: 'DSC01001.ARW',
      filesize: 41_000_000,
      time: 1766900000,
      type: 'photo',
      thumbnailUri: 'https://nas.example.com/2',
    },
    {
      id: 3,
      filename: 'C0009.MP4',
      filesize: 95_000_000,
      time: 1766900200,
      type: 'video',
      thumbnailUri: 'https://nas.example.com/3',
    },
    {
      id: 4,
      filename: 'C0009M01.XML',
      filesize: 11_000,
      time: 1766900200,
      type: 'other',
      thumbnailUri: '',
    },
  ];
  const grouped = groupSynologyStemAssets(raw);
  assert.equal(grouped.length, 2);
  assert.deepEqual(grouped[0].sidecarBadges, ['MP4+XML']);
  assert.deepEqual(grouped[0].synologyItemIds, [3, 4]);
  assert.deepEqual(grouped[1].sidecarBadges, ['RAW+JPG']);
  assert.equal(grouped[1].fileSize, 48_500_000);
});

test('PhotoCull: 3 秒内连拍聚类与 Scope 切片过滤', () => {
  const mk = (id: string, createdAt: number, isScreenshot = false): CullAsset => ({
    id,
    source: 'local',
    mediaType: 'photo',
    filename: `${id}.HEIC`,
    uri: `ph://${id}`,
    width: 1200,
    height: 1600,
    createdAt,
    fileSize: 2_000_000,
    isScreenshot,
  });
  const clustered = clusterBurstAssets([mk('a1', 10_000), mk('a2', 11_500), mk('s1', 50_000, true)]);
  assert.equal(clustered[0].burstGroupId, 'burst-1');
  assert.equal(clustered[1].burstTotal, 2);
  assert.equal(clustered[2].burstGroupId, undefined);

  const burstsOnly = filterAssetsByScope(clustered, 'bursts', { a1: 'keep' });
  assert.equal(burstsOnly.length, 1);
  assert.equal(burstsOnly[0].id, 'a2');
});

test('PhotoCull: Phoom 四向滑卡 + 胶囊归档 + Undo + 结算救回状态机', () => {
  const assets: CullAsset[] = [
    { id: 'p1', source: 'local', mediaType: 'photo', filename: 'p1.jpg', uri: '1', width: 10, height: 10, createdAt: 1, fileSize: 100 },
    { id: 'p2', source: 'local', mediaType: 'photo', filename: 'p2.jpg', uri: '2', width: 10, height: 10, createdAt: 2, fileSize: 200 },
  ];
  const cap: QuickCapsule = {
    id: 'c1',
    label: '旅行记忆',
    icon: 'airplane',
    actionKind: 'album',
    targetAlbumName: '旅行记忆',
    decision: 'keep',
    accentColor: '#4DA3FF',
  };
  let s = createInitialDeckState(assets);
  s = cullDeckReducer(s, { type: 'DECIDE_CURRENT', decision: 'trash', now: 10 });
  s = cullDeckReducer(s, { type: 'DECIDE_CURRENT', decision: 'keep', capsule: cap, now: 20 });
  assert.equal(s.pendingMutations.p2?.targetAlbumName, '旅行记忆');

  s = cullDeckReducer(s, { type: 'UNDO' });
  assert.equal(s.currentIndex, 1);
  assert.equal(s.pendingMutations.p2, undefined);

  s = cullDeckReducer(s, { type: 'RESCUE_PENDING', assetId: 'p1' });
  assert.equal(s.pendingMutations.p1, undefined);
  assert.equal(s.reviewedIds.p1, 'keep');
});

test('Synology: RFC 3986 magnet 编码、文件名 ASCII 清洗与错误码映射', () => {
  const encoded = encodeSynologyForm({
    uri: 'magnet:?xt=urn:btih:ABC&dn=Test!(1)=2',
  });
  assert.equal(
    encoded,
    'uri=magnet%3A%3Fxt%3Durn%3Abtih%3AABC%26dn%3DTest%21%281%29%3D2',
  );
  assert.equal(sanitizeTorrentFilename('中文"种子\n名称'), 'upload.torrent');
  assert.equal(sanitizeTorrentFilename('ubuntu-26.04'), 'ubuntu-26.04.torrent');
  assert.match(mapSynologyError(403, 'auth'), /2FA/);
  assert.match(mapSynologyError(105, 'ds'), /Download Station/);
});

test('NetSpeed: byte/bit 单位换算、60 点波形归一化与延迟抖动评级', () => {
  assert.equal(formatSpeedByUnit(1_572_864, 'byte').text, '1.5 MB/s');
  assert.equal(formatSpeedByUnit(125_000, 'bit').text, '1.0 Mbps');
  assert.equal(formatTrafficTotal(5 * 1024 * 1024), '5.0 MB');

  let history = [] as ReturnType<typeof appendSpeedHistory>;
  for (let i = 0; i < 65; i += 1) {
    history = appendSpeedHistory(
      history,
      { timestamp: i, downloadBps: 512, uploadBps: 256 },
      60,
    );
  }
  assert.equal(history.length, 60);

  const idleSeries = computeSparklineSeries(history);
  assert.equal(idleSeries.isIdle, true);
  assert.equal(idleSeries.maxScaleBps, 16 * 1024);

  const activeSeries = computeSparklineSeries([
    ...history.slice(-3),
    { timestamp: 99, downloadBps: 2_097_152, uploadBps: 524_288 },
  ]);
  assert.equal(activeSeries.isIdle, false);
  assert.equal(activeSeries.downloadRatios[3], 1);
  assert.equal(activeSeries.uploadRatios[3], 0.25);

  assert.equal(computeJitterMs([30, 50, 40]), 15);
  assert.equal(evaluateLatencyGrade(35, 10).grade, 'excellent');
  assert.equal(evaluateLatencyGrade(null).grade, 'offline');
});

test('DeviceInfo: 水平仪倾角/罗盘方位角、电源功率估算、IP 脱敏与诊断报告', () => {
  const flatTilt = computeTiltAndCompass({ x: 0, y: 0, z: 1 }, { x: 0, y: 40, z: 0 });
  assert.equal(flatTilt.isLevel, true);
  assert.equal(flatTilt.headingDeg, 0);
  assert.equal(flatTilt.cardinal, '北');

  const eastTilt = computeTiltAndCompass({ x: 0, y: 0, z: 1 }, { x: 35, y: 0, z: 0 });
  assert.equal(eastTilt.headingDeg, 90);
  assert.equal(eastTilt.cardinal, '东');

  // 同时兼容 μA 与 mA 量级的电流读数
  assert.equal(estimateBatteryPowerWatts(4200, 2_500_000), 10.5);
  assert.equal(estimateBatteryPowerWatts(4000, -1500), 6);
  assert.equal(formatThermalState('serious').tone, 'danger');

  assert.equal(maskIpAddress('198.51.100.18'), '198.51.*.*');
  assert.equal(maskIpAddress('2001:db8:85a3::8a2e:370:7334'), '2001:db8:*:*');

  const maskedReport = buildDiagnosticMarkdownReport(
    {
      brand: 'Apple',
      modelName: 'iPhone',
      osLabel: 'iOS 26.0',
      arch: 'arm64',
      uptimeLabel: '01:20',
      batteryPercent: 86,
      batteryStateLabel: '充电中',
      lowPowerMode: false,
      networkType: 'WIFI',
      isConnected: true,
      isInternetReachable: true,
      ipAddress: '203.0.113.7',
      liveFps: 120,
      telemetry: {
        platform: 'ios',
        timestamp: 1,
        thermalState: 'nominal',
        interfaces: [
          {
            name: 'en0',
            kind: 'wifi',
            ipv4: '203.0.113.7',
            mtu: 1500,
            up: true,
          },
        ],
      },
    },
    true,
  );
  assert.match(maskedReport, /203\.0\.\*\.\*/);
  assert.doesNotMatch(maskedReport, /203\.0\.113\.7/);
});

test('PhotoCull: 图片双指捏合焦点不漂移、双击坐标放大与边界平移钳制', () => {
  // 16:9 横图放入 360x480 竖向视口：fitW=360, fitH=202.5
  const landscapeFit = computeFittedImageSize(360, 480, 1600, 900);
  assert.equal(landscapeFit.fitW, 360);
  assert.equal(Math.round(landscapeFit.fitH * 10) / 10, 202.5);

  // 1.5x 时水平可拖动 (360*1.5-360)/2=90，垂直 fitH*1.5=303.75 < 480 => maxPanY=0
  const bounds15 = computeMaxPanBounds(1.5, 360, 480, 1600, 900);
  assert.equal(bounds15.maxPanX, 90);
  assert.equal(bounds15.maxPanY, 0);

  // 3:4 竖图完全撑满 360x480；1x 时不可拖出黑边，4x 时边界钳制
  const portraitBounds1 = computeMaxPanBounds(1, 360, 480, 1200, 1600);
  assert.deepEqual(portraitBounds1, { maxPanX: 0, maxPanY: 0 });
  const clamped = clampZoomPan(999, -999, 3, 360, 480, 1200, 1600);
  assert.deepEqual(clamped, { panX: 360, panY: -480 });

  // 双指捏合以 (90, 120) 为焦点从 1x 放大到 2.5x，并带 slight finger shift -> (105, 130)
  // 原图片点相对中心 (-90, -120) 放大后在当前屏幕应精准落在新焦点 (105-180=-75, 130-240=-110) 处
  const pinch = computePinchTransform({
    startScale: 1,
    startPanX: 0,
    startPanY: 0,
    startFocalX: 90,
    startFocalY: 120,
    currentFocalX: 105,
    currentFocalY: 130,
    gestureScale: 2.5,
    viewportW: 360,
    viewportH: 480,
    imageW: 1200,
    imageH: 1600,
  });
  assert.equal(pinch.scale, 2.5);
  assert.equal(pinch.panX, -75 - 2.5 * (90 - 180)); // 150
  assert.equal(pinch.panY, -110 - 2.5 * (120 - 240)); // 190

  // 双击左上方区域应把放大中心拉向点击处并受边界钳制；已放大时再次双击复位为 1x
  const zoomedIn = computeDoubleTapTransform({
    currentScale: 1,
    targetZoomScale: 2.5,
    tapX: 90,
    tapY: 120,
    viewportW: 360,
    viewportH: 480,
    imageW: 1200,
    imageH: 1600,
  });
  assert.equal(zoomedIn.scale, 2.5);
  assert.equal(zoomedIn.panX, 135);
  assert.equal(zoomedIn.panY, 180);

  const resetOut = computeDoubleTapTransform({
    currentScale: zoomedIn.scale,
    targetZoomScale: 2.5,
    tapX: 90,
    tapY: 120,
    viewportW: 360,
    viewportH: 480,
    imageW: 1200,
    imageH: 1600,
  });
  assert.deepEqual(resetOut, { scale: 1, panX: 0, panY: 0 });

  // 对焦点锁定变换也应受可见图片边界钳制
  const focusLocked = computeFocusPointTransform({
    targetZoomScale: 2.5,
    focusX: 0.1,
    focusY: 0.1,
    viewportW: 360,
    viewportH: 480,
    imageW: 1200,
    imageH: 1600,
  });
  assert.equal(focusLocked.scale, 2.5);
  assert.ok(Math.abs(focusLocked.panX) <= 270);
  assert.ok(Math.abs(focusLocked.panY) <= 360);
});
