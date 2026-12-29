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
  computeLocalCommitMutations,
  computeMonthSlices,
  computeNearbyAssets,
  computePendingTabCounts,
  computeScopeCounts,
  createInitialDeckState,
  cullDeckReducer,
  DEFAULT_FAVORITE_ALBUM,
  filterAssetsByScope,
  filterPendingByTab,
  formatAssetMetaLine,
  formatCompactSize,
  formatDurationSec,
  formatLastActionLabel,
  getCapsuleMonogram,
  groupSynologyStemAssets,
  normalizePhotoStem,
  reconcileReviewedIds,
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
  buildNasDeviceTrustKey,
  buildNasTrustKey,
  classifyNasNetworkError,
  detectSuspiciousNasHost,
  encodeSynologyForm,
  extractOtpFromClipboard,
  formatNasDiagnosticDetail,
  isSynologySessionExpiredCode,
  mapSynologyError,
  normalizeCertFingerprint,
  normalizeNasServerEndpoint,
  sanitizeOtpCode,
  sanitizeTorrentFilename,
} from '../src/lib/synology/formEncoding.ts';
import {
  buildQuickConnectCandidates,
  extractQuickConnectTld,
  formatQuickConnectRouteLabel,
  looksLikeQuickConnectInput,
  normalizeQuickConnectId,
  parsePingpongResponse,
} from '../src/lib/synology/quickConnectLogic.ts';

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

test('PhotoCull: 单步/多步一键撤销、重选恢复原决策、末张撤销、救回撤销与 reviewedIds 对账', () => {
  const mk = (id: string, filename: string): CullAsset => ({
    id,
    source: 'local',
    mediaType: 'photo',
    filename,
    uri: `ph://${id}`,
    width: 1200,
    height: 1600,
    createdAt: 1000,
    fileSize: 2_000_000,
  });

  const assets: CullAsset[] = [
    mk('a1', 'IMG_001.HEIC'),
    mk('a2', 'IMG_002.HEIC'),
    mk('a3', 'IMG_003.HEIC'),
    mk('a4', 'IMG_004.HEIC'),
    mk('a5', 'IMG_005.HEIC'),
    mk('a6', 'DSC01001.JPG'),
  ];

  const albumCapsule: QuickCapsule = {
    id: 'cap-travel',
    label: '旅行记忆',
    icon: 'airplane',
    actionKind: 'album',
    targetAlbumName: '旅行记忆',
    decision: 'keep',
    accentColor: '#4DA3FF',
  };
  const starCapsule: QuickCapsule = {
    id: 'nas-5',
    label: '5★ 精选',
    icon: 'star',
    actionKind: 'synology_star',
    starRating: 5,
    decision: 'favorite',
    accentColor: '#FFB347',
  };

  let s = createInitialDeckState(assets);

  // 空历史撤销应安全无副作用
  assert.equal(cullDeckReducer(s, { type: 'UNDO' }), s);

  // 依次执行 trash / keep / favorite / skip / 相册胶囊 / 星标胶囊，滑到末张完成态
  s = cullDeckReducer(s, { type: 'DECIDE_CURRENT', decision: 'trash', now: 1 });
  assert.equal(formatLastActionLabel(s.history.at(-1)!), '待删 · IMG_001.HEIC');

  s = cullDeckReducer(s, { type: 'DECIDE_CURRENT', decision: 'keep', now: 2 });
  assert.equal(formatLastActionLabel(s.history.at(-1)!), '保留 · IMG_002.HEIC');

  s = cullDeckReducer(s, { type: 'DECIDE_CURRENT', decision: 'favorite', now: 3 });
  assert.equal(formatLastActionLabel(s.history.at(-1)!), '精选 · IMG_003.HEIC');

  s = cullDeckReducer(s, { type: 'DECIDE_CURRENT', decision: 'skip', now: 4 });
  assert.equal(formatLastActionLabel(s.history.at(-1)!), '跳过 · IMG_004.HEIC');

  s = cullDeckReducer(s, {
    type: 'DECIDE_CURRENT',
    decision: 'keep',
    capsule: albumCapsule,
    now: 5,
  });
  assert.equal(formatLastActionLabel(s.history.at(-1)!), '归入「旅行记忆」 · IMG_005.HEIC');
  assert.equal(
    formatLastActionLabel({ ...s.history.at(-1)!, assetFilename: '' }),
    '归入「旅行记忆」',
  );

  s = cullDeckReducer(s, {
    type: 'DECIDE_CURRENT',
    decision: 'favorite',
    capsule: starCapsule,
    now: 6,
  });
  assert.equal(formatLastActionLabel(s.history.at(-1)!), '5★ 精选 · DSC01001.JPG');
  assert.equal(s.currentIndex, assets.length); // 已到达「本切片已筛完」完成态
  assert.equal(s.history.length, 6);

  // 从末张完成态一键撤销：回到最后一张 a6 并清除其 reviewed/pending
  s = cullDeckReducer(s, { type: 'UNDO' });
  assert.equal(s.currentIndex, 5);
  assert.equal(s.reviewedIds.a6, undefined);
  assert.equal(s.pendingMutations.a6, undefined);

  // 连续多步撤销 a5(胶囊) -> a4(skip) -> a3(favorite) -> a2(keep) -> a1(trash)
  s = cullDeckReducer(s, { type: 'UNDO' });
  assert.equal(s.currentIndex, 4);
  assert.equal(s.reviewedIds.a5, undefined);
  assert.equal(s.pendingMutations.a5, undefined);

  s = cullDeckReducer(s, { type: 'UNDO' });
  assert.equal(s.currentIndex, 3);
  assert.equal(s.reviewedIds.a4, undefined);

  s = cullDeckReducer(s, { type: 'UNDO' });
  assert.equal(s.currentIndex, 2);
  assert.equal(s.reviewedIds.a3, undefined);
  assert.equal(s.pendingMutations.a3, undefined);

  s = cullDeckReducer(s, { type: 'UNDO' });
  assert.equal(s.currentIndex, 1);
  assert.equal(s.reviewedIds.a2, undefined);

  s = cullDeckReducer(s, { type: 'UNDO' });
  assert.equal(s.currentIndex, 0);
  assert.equal(s.reviewedIds.a1, undefined);
  assert.equal(s.pendingMutations.a1, undefined);
  assert.equal(s.history.length, 0);

  // 重选同一张照片：先标 trash -> 跳回改标 keep -> 撤销应精确恢复 prevDecision='trash' 与原 pendingMutation
  s = cullDeckReducer(s, { type: 'DECIDE_CURRENT', decision: 'trash', now: 100 });
  s = cullDeckReducer(s, { type: 'JUMP_TO_ASSET', assetId: 'a1' });
  s = cullDeckReducer(s, { type: 'DECIDE_CURRENT', decision: 'keep', now: 200 });
  assert.equal(s.reviewedIds.a1, 'keep');
  assert.equal(s.pendingMutations.a1, undefined);

  s = cullDeckReducer(s, { type: 'UNDO' });
  assert.equal(s.currentIndex, 0);
  assert.equal(s.reviewedIds.a1, 'trash');
  assert.equal(s.pendingMutations.a1?.decision, 'trash');
  assert.equal(s.pendingMutations.a1?.createdAt, 100);

  // 再撤销一次回到未审状态
  s = cullDeckReducer(s, { type: 'UNDO' });
  assert.equal(s.currentIndex, 0);
  assert.equal(s.reviewedIds.a1, undefined);
  assert.equal(s.pendingMutations.a1, undefined);

  // 对初始已审卡片（pre-reviewed）重选后撤销，应恢复原 decision 而非删除
  let preReviewedState = createInitialDeckState([assets[0]], { a1: 'skip' });
  preReviewedState = cullDeckReducer(preReviewedState, {
    type: 'DECIDE_CURRENT',
    decision: 'favorite',
    now: 300,
  });
  assert.equal(preReviewedState.reviewedIds.a1, 'favorite');
  assert.equal(preReviewedState.pendingMutations.a1?.decision, 'favorite');
  preReviewedState = cullDeckReducer(preReviewedState, { type: 'UNDO' });
  assert.equal(preReviewedState.reviewedIds.a1, 'skip');
  assert.equal(preReviewedState.pendingMutations.a1, undefined);

  // RESCUE_PENDING 记入 history 并支持一键撤销恢复 pendingMutations 与原 decision
  s = createInitialDeckState(assets);
  s = cullDeckReducer(s, { type: 'DECIDE_CURRENT', decision: 'trash', now: 400 });
  s = cullDeckReducer(s, {
    type: 'DECIDE_CURRENT',
    decision: 'keep',
    capsule: albumCapsule,
    now: 401,
  });
  const indexBeforeRescue = s.currentIndex; // 2
  // 救回不存在的 assetId 不应污染 history
  assert.equal(cullDeckReducer(s, { type: 'RESCUE_PENDING', assetId: 'missing' }), s);

  s = cullDeckReducer(s, { type: 'RESCUE_PENDING', assetId: 'a1' });
  assert.equal(s.pendingMutations.a1, undefined);
  assert.equal(s.reviewedIds.a1, 'keep');
  assert.equal(s.history.at(-1)?.kind, 'rescue');
  assert.equal(formatLastActionLabel(s.history.at(-1)!), '已救回 · IMG_001.HEIC');

  // 一键撤销救回：a1 回到待删队列，原 decision 恢复为 trash，且 currentIndex 保持不变
  s = cullDeckReducer(s, { type: 'UNDO' });
  assert.equal(s.currentIndex, indexBeforeRescue);
  assert.equal(s.reviewedIds.a1, 'trash');
  assert.equal(s.pendingMutations.a1?.decision, 'trash');
  assert.equal(s.pendingMutations.a1?.createdAt, 400);

  // 救回相册胶囊待结算项后再撤销，保留 targetAlbumName
  s = cullDeckReducer(s, { type: 'RESCUE_PENDING', assetId: 'a2' });
  assert.equal(s.pendingMutations.a2, undefined);
  s = cullDeckReducer(s, { type: 'UNDO' });
  assert.equal(s.pendingMutations.a2?.targetAlbumName, '旅行记忆');
  assert.equal(s.reviewedIds.a2, 'keep');

  // COMMIT_PENDING_SUCCESS 仅清理已提交资产的 history，保留未提交资产可撤销记录
  const afterCommit = cullDeckReducer(s, {
    type: 'COMMIT_PENDING_SUCCESS',
    committedIds: ['a1'],
  });
  assert.equal(afterCommit.pendingMutations.a1, undefined);
  assert.ok(afterCommit.pendingMutations.a2);
  assert.deepEqual(
    afterCommit.history.map((h) => h.assetId),
    ['a2'],
  );

  // reconcileReviewedIds：删除当前 deck 中已撤销的资产，同时保留其他切片/来源的已审记录
  const outerBefore = {
    'other-scope-1': 'keep' as const,
    'syno:stem:9': 'favorite' as const,
    a1: 'trash' as const,
    a2: 'keep' as const,
  };
  const reconciled = reconcileReviewedIds(outerBefore, [assets[0], assets[1]], {
    a2: 'favorite',
  });
  assert.deepEqual(reconciled, {
    'other-scope-1': 'keep',
    'syno:stem:9': 'favorite',
    a2: 'favorite',
  });
  // 不修改入参对象，且跨切片救回的决策变更也会同步到 outerReviewed
  assert.equal(outerBefore.a1, 'trash');
  const reconciledCrossScopeRescue = reconcileReviewedIds(
    { 'other-scope-1': 'trash', a1: 'trash' },
    [assets[0]],
    { 'other-scope-1': 'keep' },
  );
  assert.deepEqual(reconciledCrossScopeRescue, {
    'other-scope-1': 'keep',
  });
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

  // 清洗用户粘贴的完整 NAS URL / 带端口主机名 / IPv6 字面量
  assert.deepEqual(
    normalizeNasServerEndpoint('http://192.168.1.10:5000/', 'https', 5001),
    { scheme: 'http', host: '192.168.1.10', port: 5000 },
  );
  assert.deepEqual(
    normalizeNasServerEndpoint('https://nas.example.com/photo/', 'http', 5000),
    { scheme: 'https', host: 'nas.example.com', port: 5001 },
  );
  assert.deepEqual(
    normalizeNasServerEndpoint('192.168.1.10:5000', 'https', 5001),
    { scheme: 'https', host: '192.168.1.10', port: 5000 },
  );
  assert.deepEqual(
    normalizeNasServerEndpoint('nas.local', 'https', 5001),
    { scheme: 'https', host: 'nas.local', port: 5001 },
  );
  assert.deepEqual(
    normalizeNasServerEndpoint('https://[fd00::1]:5001/webapi', 'http', 5000),
    { scheme: 'https', host: '[fd00::1]', port: 5001 },
  );
});

test('Synology: 证书指纹标准化、疑似误填地址检测与网络错误分类', () => {
  assert.equal(normalizeCertFingerprint('ab:cd:ef 01'), 'AB:CD:EF:01');
  assert.equal(normalizeCertFingerprint('abcdef01'), 'AB:CD:EF:01');
  assert.equal(normalizeCertFingerprint(''), '');
  assert.equal(buildNasTrustKey('NAS.Local ', 5001), 'nas.local:5001');

  // 疑似误填为账号名或 QuickConnect ID
  assert.match(detectSuspiciousNasHost('alice', 'Alice') ?? '', /与账号相同/);
  assert.match(detectSuspiciousNasHost('myquickconnect', 'alice') ?? '', /QuickConnect/);
  // 合法主机或空串不警告
  assert.equal(detectSuspiciousNasHost('', 'alice'), null);
  assert.equal(detectSuspiciousNasHost('192.168.1.10', 'alice'), null);
  assert.equal(detectSuspiciousNasHost('nas.local', 'alice'), null);
  assert.equal(detectSuspiciousNasHost('[fd00::1]', 'alice'), null);
  assert.equal(detectSuspiciousNasHost('localhost', 'alice'), null);

  // 原生错误码与 Expo fetch 异常文本分类
  const untrusted = classifyNasNetworkError({ errorCode: 'TLS_UNTRUSTED', scheme: 'https' });
  assert.equal(untrusted.kind, 'tls_untrusted');
  assert.equal(untrusted.canTrustCert, true);
  assert.equal(untrusted.canSwitchToHttp, true);

  const rawTls = classifyNasNetworkError({
    errorMessage:
      'fetch failed: UnexpectedException: A TLS error caused the secure connection to fail. (at ExpoModulesCore/Promise.swift:56)',
    scheme: 'https',
  });
  assert.equal(rawTls.kind, 'tls_error');
  assert.equal(rawTls.canSwitchToHttp, true);

  assert.equal(
    classifyNasNetworkError({
      errorMessage: 'A server with the specified hostname could not be found.',
      scheme: 'https',
    }).kind,
    'dns_failed',
  );
  assert.equal(
    classifyNasNetworkError({ errorCode: 'CONNECTION_FAILED', scheme: 'http' }).kind,
    'connection_failed',
  );
  assert.equal(
    classifyNasNetworkError({ errorMessage: 'The request timed out.', scheme: 'https' }).kind,
    'timeout',
  );
  assert.equal(
    classifyNasNetworkError({
      errorMessage: 'The resource could not be loaded because the App Transport Security policy requires the use of a secure connection.',
      scheme: 'http',
    }).kind,
    'ats_blocked',
  );
});

test('Synology: 两段式 OTP 清洗、剪贴板提取、可信设备键、会话过期码与诊断详情', () => {
  assert.equal(buildNasDeviceTrustKey('NAS.Local ', 5001, ' Alice '), 'nas.local:5001:alice');
  assert.equal(isSynologySessionExpiredCode(105), true);
  assert.equal(isSynologySessionExpiredCode(106), true);
  assert.equal(isSynologySessionExpiredCode(107), true);
  assert.equal(isSynologySessionExpiredCode(119), true);
  assert.equal(isSynologySessionExpiredCode(400), false);
  assert.equal(isSynologySessionExpiredCode(403), false);
  assert.match(mapSynologyError(406, 'auth'), /406/);
  assert.match(mapSynologyError(407, 'auth'), /407/);

  assert.equal(sanitizeOtpCode('648 841-99'), '648841');
  assert.equal(extractOtpFromClipboard('648841'), '648841');
  assert.equal(extractOtpFromClipboard(' 648 841 '), '648841');
  assert.equal(extractOtpFromClipboard('648-841'), '648841');
  assert.equal(extractOtpFromClipboard('您的验证码：648841，30 秒内有效'), '648841');
  assert.equal(extractOtpFromClipboard('Verification code: 123 456'), '123456');

  // 过滤空串、超长数字、磁力链与 HTTP URL
  assert.equal(extractOtpFromClipboard(''), null);
  assert.equal(extractOtpFromClipboard('12345678'), null);
  assert.equal(extractOtpFromClipboard('magnet:?xt=urn:btih:123456ABCDEF'), null);
  assert.equal(extractOtpFromClipboard('https://example.com/item/648841'), null);
  assert.equal(extractOtpFromClipboard('a'.repeat(201)), null);

  assert.equal(
    formatNasDiagnosticDetail({
      endpointUrl: 'https://192.168.1.10:5001/webapi/entry.cgi',
      errorCode: 'TLS_ERROR',
      osErrorCode: -1200,
      transport: 'native',
    }),
    '目标：https://192.168.1.10:5001/webapi/entry.cgi · 诊断：TLS_ERROR (-1200) · 通道：原生TLS',
  );
  assert.equal(
    formatNasDiagnosticDetail({
      endpointUrl: 'http://nas.local:5000/webapi/entry.cgi',
      errorCode: 'TIMEOUT',
      transport: 'fetch',
    }),
    '目标：http://nas.local:5000/webapi/entry.cgi · 诊断：TIMEOUT · 通道：fetch',
  );
});

test('Synology QuickConnect: ID 清洗、候选地址优先级排序、pingpong 解析与线路标签', () => {
  assert.equal(normalizeQuickConnectId('my-nas'), 'my-nas');
  assert.equal(normalizeQuickConnectId('https://quickconnect.to/my-nas/'), 'my-nas');
  assert.equal(normalizeQuickConnectId('https://quickconnect.cn/my-nas'), 'my-nas');
  assert.equal(normalizeQuickConnectId('my-nas.quickconnect.cn'), 'my-nas');
  assert.equal(normalizeQuickConnectId('https://my-nas.cn4.quickconnect.cn:443'), 'my-nas');
  assert.equal(
    normalizeQuickConnectId('https://192-168-1-10.my-nas.direct.quickconnect.cn:5001'),
    'my-nas',
  );
  assert.equal(normalizeQuickConnectId('global.quickconnect.to'), '');
  assert.equal(normalizeQuickConnectId('bad id!'), '');

  assert.equal(looksLikeQuickConnectInput('my-nas'), true);
  assert.equal(looksLikeQuickConnectInput('https://quickconnect.cn/my-nas'), true);
  assert.equal(looksLikeQuickConnectInput('192.168.1.10'), false);
  assert.equal(looksLikeQuickConnectInput('nas.local'), false);
  assert.equal(looksLikeQuickConnectInput('localhost'), false);

  assert.equal(extractQuickConnectTld('cnc.quickconnect.cn'), 'quickconnect.cn');
  assert.equal(extractQuickConnectTld('global.quickconnect.to'), 'quickconnect.to');

  const candidates = buildQuickConnectCandidates(
    'my-nas',
    {
      errno: 0,
      env: { control_host: 'cnc.quickconnect.cn', relay_region: 'cn4' },
      server: {
        ddns: 'NULL',
        fqdn: 'NULL',
        external: { ip: '198.51.100.10' },
        interface: [
          { ip: '127.0.0.1' },
          { ip: '169.254.1.2' },
          { ip: '192.168.1.10' },
        ],
        pingpong_path: '/webman/pingpong.cgi?action=cors&quickconnect=true',
      },
      service: {
        port: 5001,
        ext_port: 0,
        relay_ip: '203.0.113.20',
        relay_dn: 'synr-cn4.MY-NAS.direct.quickconnect.cn',
        relay_port: 36844,
        tunnel_exists: true,
      },
      smartdns: {
        host: '',
        lan: ['192-168-1-10.MY-NAS.direct.quickconnect.cn'],
      },
    },
    null,
  );

  // 验证顺序：lan_smartdns -> lan_ip -> relay(region:443) -> relay(relay_dn:relay_port)，且排除 NULL/127/169.254/ext_port=0
  assert.deepEqual(
    candidates.map((c) => `${c.routeKind}:${c.scheme}://${c.host}:${c.port}`),
    [
      'lan_smartdns:https://192-168-1-10.MY-NAS.direct.quickconnect.cn:5001',
      'lan_ip:https://192.168.1.10:5001',
      'relay:https://my-nas.cn4.quickconnect.cn:443',
      'relay:https://synr-cn4.MY-NAS.direct.quickconnect.cn:36844',
    ],
  );

  assert.deepEqual(parsePingpongResponse('{"success":true,"ezid":"abc123"}'), {
    ok: true,
    ezid: 'abc123',
  });
  assert.equal(parsePingpongResponse('{"success":false}').ok, false);
  assert.equal(parsePingpongResponse('not-json').ok, false);

  assert.equal(formatQuickConnectRouteLabel('lan_smartdns'), '局域网直连 (HTTPS)');
  assert.equal(formatQuickConnectRouteLabel('lan_ip'), '局域网直连');
  assert.equal(formatQuickConnectRouteLabel('wan_direct'), '公网直连');
  assert.equal(formatQuickConnectRouteLabel('relay'), 'QuickConnect 中继');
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

test('PhotoCull: Phoom 交互增强（swipe-up 精选提交、月份切片/排序、Monogram、批量救回与复查筛选）', () => {
  const mk = (
    id: string,
    createdAt: number,
    overrides: Partial<CullAsset> = {},
  ): CullAsset => ({
    id,
    source: 'local',
    mediaType: 'photo',
    filename: `${id}.HEIC`,
    uri: `ph://${id}`,
    width: 4032,
    height: 3024,
    createdAt,
    fileSize: 3_400_000,
    fileSizeEstimated: true,
    ...overrides,
  });

  const decTs = Date.UTC(2026, 11, 15, 10, 30);
  const novTs = Date.UTC(2026, 10, 5, 8, 15);
  const assets: CullAsset[] = [
    mk('p1', decTs, { isScreenshot: true }),
    mk('p2', decTs - 1000, { mediaType: 'video', durationSec: 83, fileSize: 25_000_000 }),
    mk('p3', novTs, { burstGroupId: 'burst-1', burstIndex: 1, burstTotal: 2 }),
    mk('p4', novTs - 500, { burstGroupId: 'burst-1', burstIndex: 2, burstTotal: 2 }),
    mk('n1', novTs - 2000, { source: 'synology', fileSize: 40_000_000, fileSizeEstimated: false }),
  ];

  // 单次统计 Scope 数量，避免重复过滤或重排 blindbox30
  const counts = computeScopeCounts(assets, { p4: 'keep' }, 2);
  assert.deepEqual(counts, {
    all: 4,
    blindbox30: 2,
    screenshots: 1,
    videos: 1,
    bursts: 1,
    nas_folder: 1,
  });

  // 月份切片与最新/最早排序
  const months = computeMonthSlices(assets, { p4: 'keep' });
  assert.equal(months.length, 2);
  assert.equal(months[0].key, '2026-12');
  assert.equal(months[0].unreviewed, 2);
  assert.equal(months[1].key, '2026-11');
  assert.equal(months[1].total, 3);
  assert.equal(months[1].unreviewed, 2);

  const oldestFirst = filterAssetsByScope(assets, 'all', { p4: 'keep' }, { sortOrder: 'oldest' });
  assert.equal(oldestFirst[0].id, 'n1');
  assert.equal(oldestFirst[oldestFirst.length - 1].id, 'p1');

  const decOnly = filterAssetsByScope(assets, 'all', {}, { monthKey: '2026-12' });
  assert.deepEqual(
    decOnly.map((a) => a.id),
    ['p1', 'p2'],
  );

  // Monogram 标签与元数据格式化
  assert.equal(getCapsuleMonogram('旅行记忆'), '旅行');
  assert.equal(getCapsuleMonogram('光筛精选'), '精选');
  assert.equal(getCapsuleMonogram('Barcelona'), 'BAR');
  assert.equal(getCapsuleMonogram('5★ 精选'), '5★');
  assert.equal(formatDurationSec(83), '1:23');
  assert.equal(formatDurationSec(3725), '1:02:05');
  assert.equal(formatCompactSize(3_400_000, true), '~3.2 MB');
  assert.equal(formatCompactSize(40_000_000, false), '38.1 MB');
  const metaLine = formatAssetMetaLine(assets[1]);
  assert.match(metaLine, /4032×3024/);
  assert.match(metaLine, /1:23/);
  assert.match(metaLine, /~23\.8 MB/);

  // 邻近胶片条
  const nearby = computeNearbyAssets(assets, 2, 1);
  assert.deepEqual(
    nearby.map((x) => `${x.index}:${x.asset.id}`),
    ['1:p2', '2:p3', '3:p4'],
  );

  // 状态机：STEP_RELATIVE、SET_ZOOM_LOCK、RESCUE_BATCH 与 swipe-up favorite 提交修复
  let s = createInitialDeckState(assets);
  s = cullDeckReducer(s, { type: 'STEP_RELATIVE', delta: 1 });
  assert.equal(s.currentIndex, 1);
  s = cullDeckReducer(s, { type: 'STEP_RELATIVE', delta: -5 });
  assert.equal(s.currentIndex, 0);

  s = cullDeckReducer(s, { type: 'SET_ZOOM_LOCK', locked: true, scale: 3.5 });
  assert.equal(s.zoomLocked, true);
  assert.equal(s.zoomScale, 3.5);
  s = cullDeckReducer(s, { type: 'SET_ZOOM_LOCK', locked: false });
  assert.equal(s.zoomLocked, false);
  assert.equal(s.zoomScale, 1);

  // p1 -> trash, p2 -> swipe-up favorite (无 targetAlbumName!), p3 -> album capsule, p4 -> keep, n1 -> nas star
  s = cullDeckReducer(s, { type: 'DECIDE_CURRENT', decision: 'trash', now: 10 });
  s = cullDeckReducer(s, { type: 'DECIDE_CURRENT', decision: 'favorite', now: 20 });
  s = cullDeckReducer(s, {
    type: 'DECIDE_CURRENT',
    decision: 'keep',
    capsule: {
      id: 'c-travel',
      label: '旅行记忆',
      icon: 'airplane',
      actionKind: 'album',
      targetAlbumName: '旅行记忆',
      decision: 'keep',
      accentColor: '#4DA3FF',
    },
    now: 30,
  });
  s = cullDeckReducer(s, { type: 'DECIDE_CURRENT', decision: 'keep', now: 40 });
  s = cullDeckReducer(s, {
    type: 'DECIDE_CURRENT',
    decision: 'favorite',
    capsule: {
      id: 'nas-5',
      label: '5★ 精选',
      icon: 'star',
      actionKind: 'synology_star',
      starRating: 5,
      decision: 'favorite',
      accentColor: '#FFB347',
    },
    now: 50,
  });

  const pendingList = Object.values(s.pendingMutations);
  const tabCounts = computePendingTabCounts(pendingList);
  assert.deepEqual(tabCounts, {
    all: 4,
    trash: 1,
    favorite: 1,
    album: 1,
    star: 1,
  });
  // 确保默认精选胶囊（favorite + 光筛精选）仅计入「精选」而不与「相册」重复统计
  const favCapsulePending = {
    assetId: 'p-fav-cap',
    asset: assets[0],
    decision: 'favorite' as const,
    targetAlbumName: DEFAULT_FAVORITE_ALBUM,
    createdAt: 60,
  };
  assert.deepEqual(computePendingTabCounts([...pendingList, favCapsulePending]), {
    all: 5,
    trash: 1,
    favorite: 2,
    album: 1,
    star: 1,
  });
  assert.equal(filterPendingByTab(pendingList, 'favorite')[0]?.assetId, 'p2');
  assert.equal(filterPendingByTab(pendingList, 'star')[0]?.assetId, 'n1');

  // 关键 bug 修复验证：swipe-up favorite 必须归入 DEFAULT_FAVORITE_ALBUM（光筛精选）而非被静默丢弃
  const localCommit = computeLocalCommitMutations(pendingList);
  assert.deepEqual(localCommit.localTrashIds, ['p1']);
  assert.deepEqual(localCommit.localAlbums, [
    { assetId: 'p2', targetAlbumName: DEFAULT_FAVORITE_ALBUM },
    { assetId: 'p3', targetAlbumName: '旅行记忆' },
  ]);

  // 批量救回支持逐条 Undo
  s = cullDeckReducer(s, { type: 'RESCUE_BATCH', assetIds: ['p1', 'p2'] });
  assert.equal(s.pendingMutations.p1, undefined);
  assert.equal(s.pendingMutations.p2, undefined);
  assert.equal(s.reviewedIds.p1, 'keep');
  assert.equal(s.reviewedIds.p2, 'keep');
  s = cullDeckReducer(s, { type: 'UNDO' });
  assert.equal(s.pendingMutations.p2?.decision, 'favorite');
  assert.equal(s.reviewedIds.p2, 'favorite');
  assert.equal(s.pendingMutations.p1, undefined);
});
