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
  buildAllAnnotatedEntries,
  buildEffectiveReviewedMap,
  buildNasCleanupManifest,
  buildSynologyAlbumBrowseKeyParams,
  buildSynologyFilteredItemParams,
  buildSynologyFolderListParams,
  buildSynologyThumbnailUrl,
  canConfirmNasCleanup,
  clusterBurstAssets,
  computeAnnotatedTabCounts,
  computeLocalCommitMutations,
  computeMonthSlices,
  computeNearbyAssets,
  computePendingTabCounts,
  computeScopeCounts,
  createInitialDeckState,
  cullDeckReducer,
  cycleZoomLockMode,
  DEFAULT_FAVORITE_ALBUM,
  extractCommittedOneStarNasAssets,
  filterAssetsByScope,
  filterNasAssetsByRating,
  filterPendingByTab,
  formatAssetMetaLine,
  formatCompactSize,
  formatCompactUndoAction,
  formatDurationSec,
  formatLastActionLabel,
  formatNasStarLabel,
  getCapsuleMonogram,
  groupSynologyStemAssets,
  matchesAnnotatedReviewFilter,
  matchesPendingScopeFilter,
  mergePaginatedAssets,
  negotiateSynologyApiVersion,
  normalizePhotoStem,
  reconcileLocalPersistedReviewedIds,
  reconcileNasCleanupCandidates,
  reconcileReviewedIds,
  resolveAssetReviewBadge,
  resolveFaceInspectPillModel,
  resolveNasThumbConcurrency,
  runWithConcurrencyLimit,
  selectNasGridThumbSize,
  shouldFallbackFromSynologyRatingFilter,
  shouldFallbackSynologyRootFolderList,
  shouldOfferPostCommitCleanup,
  shouldRetrySynologyBrowseWithoutSort,
} from '../src/lib/photo-cull/cullEngine.ts';
import {
  buildCullScopeBookmarkKey,
  buildNasPendingServerKey,
  CAMERA_PRESETS_V1_KEY,
  deleteCameraPreset,
  hydratePhotoCullStorage,
  LEGACY_REVIEWED_V1_KEY,
  LOCAL_PENDING_V2_KEY,
  LOCAL_REVIEWED_V2_KEY,
  RECENT_NAS_SCOPES_V1_KEY,
  removeResumeBookmark,
  resolveResumeDeckIndex,
  RESUME_BOOKMARKS_V1_KEY,
  saveLocalPendingV2,
  saveLocalReviewedV2,
  savePhotoCullPrefsV1,
  saveRecentNasScopesV1,
  saveResumeBookmarksV1,
  saveSynoPendingV2,
  SYNO_PENDING_V2_KEY,
  togglePinCameraPreset,
  upsertCameraPreset,
  upsertRecentNasScope,
  upsertResumeBookmark,
  type StorageLike,
} from '../src/lib/photo-cull/cullPersistence.ts';
import {
  CARD_PAN_MIN_DISTANCE_PT,
  clampZoomPan,
  computeDoubleTapTransform,
  computeFittedImageSize,
  computeFocusPointTransform,
  computeMaxPanBounds,
  computePinchTransform,
  DOUBLE_TAP_MAX_DELAY_MS,
  EDGE_TAP_ZONE_RATIO,
  evaluateEdgeTapNavigation,
  isTapInEdgeZone,
  shouldFailDoubleTapOnTouchDown,
  SINGLE_EDGE_TAP_MAX_DISTANCE_PT,
  SINGLE_EDGE_TAP_MAX_DURATION_MS,
} from '../src/lib/photo-cull/zoomMath.ts';
import { loadDemoAssets, getDemoFaceDetectionResult } from '../src/lib/photo-cull/demoProvider.ts';
import { FaceDetectionLruQueue } from '../src/lib/photo-cull/faceDetectionQueue.ts';
import {
  FACE_INDEX_SCHEMA_VERSION,
  parseAndPrunePersistedFaceIndex,
  sanitizeFaceResultForPersistence,
} from '../src/lib/photo-cull/faceIndexPolicy.ts';
import {
  ANDROID_OPEN_PROB_BLINK_THRESHOLD,
  computeDeRotatedEyeAspectRatio,
  computeFaceFocusTransform,
  cycleFaceIndex,
  evaluateFaceBlinkSuspected,
  FACE_ZOOM_MAX_SCALE,
  FACE_ZOOM_MIN_SCALE,
  findMagneticFaceAtTap,
  flipVisionBottomLeftPointToTopLeft,
  flipVisionBottomLeftRectToTopLeft,
  IOS_EAR_BLINK_THRESHOLD,
  matchFaceAcrossFrames,
  normalizeAndSortDetectedFaces,
} from '../src/lib/photo-cull/faceZoomMath.ts';
import type { CullAsset, DetectedFace, QuickCapsule, SynologyRawItem } from '../src/lib/photo-cull/types.ts';
import {
  buildNasDeviceTrustKey,
  buildNasFolderBreadcrumbs,
  buildNasTrustKey,
  buildSecureSignInIosUrl,
  classifyNasNetworkError,
  classifySynologyLoginException,
  detectSuspiciousNasHost,
  encodeSynologyForm,
  evaluateAutoClipboardOtp,
  extractOtpFromClipboard,
  extractSynologyErrorReason,
  formatNasDiagnosticDetail,
  isSynologySessionExpiredCode,
  mapSynologyError,
  normalizeCertFingerprint,
  normalizeNasServerEndpoint,
  resolveDownloadEmptyStateMeta,
  sanitizeOtpCode,
  sanitizeTorrentFilename,
  SECURE_SIGNIN_IOS_BUNDLE_ID,
  SECURE_SIGNIN_IOS_SCHEME,
  SECURE_SIGNIN_IOS_URL,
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
  // 下滑跳过仅写入内存 sessionSkippedIds，绝不进入 reviewedIds
  assert.equal(s.reviewedIds.a4, undefined);
  assert.deepEqual(s.sessionSkippedIds, ['a4']);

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
  assert.deepEqual(s.sessionSkippedIds, []);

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
  let preReviewedState = createInitialDeckState([assets[0]], { a1: 'keep' });
  preReviewedState = cullDeckReducer(preReviewedState, {
    type: 'DECIDE_CURRENT',
    decision: 'favorite',
    now: 300,
  });
  assert.equal(preReviewedState.reviewedIds.a1, 'favorite');
  assert.equal(preReviewedState.pendingMutations.a1?.decision, 'favorite');
  preReviewedState = cullDeckReducer(preReviewedState, { type: 'UNDO' });
  assert.equal(preReviewedState.reviewedIds.a1, 'keep');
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
    keep: 0,
    favorite: 1,
    album: 1,
    star: 1,
    star_1: 0,
    star_2: 0,
    star_3: 0,
    star_4: 0,
    star_5: 1,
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
    keep: 0,
    favorite: 2,
    album: 1,
    star: 1,
    star_1: 0,
    star_2: 0,
    star_3: 0,
    star_4: 0,
    star_5: 1,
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

test('PhotoCull P0-①: 跨目录同词干 DSC00001.JPG/ARW 按 folderId 或 folderPath 严格隔离不误合并', () => {
  const rawByFolderId: SynologyRawItem[] = [
    {
      id: 101,
      filename: 'DSC00001.JPG',
      filesize: 8_000_000,
      time: 1767000100,
      type: 'photo',
      thumbnailUri: 'https://nas.local/m/101',
      previewUri: 'https://nas.local/xl/101',
      folderId: 10,
      folderPath: '/2026-01',
    },
    {
      id: 102,
      filename: 'DSC00001.ARW',
      filesize: 42_000_000,
      time: 1767000100,
      type: 'photo',
      thumbnailUri: 'https://nas.local/m/102',
      folderId: 10,
      folderPath: '/2026-01',
    },
    {
      id: 201,
      filename: 'DSC00001.JPG',
      filesize: 7_800_000,
      time: 1767000200,
      type: 'photo',
      thumbnailUri: 'https://nas.local/m/201',
      previewUri: 'https://nas.local/xl/201',
      folderId: 20,
      folderPath: '/2026-06',
    },
    {
      id: 202,
      filename: 'DSC00001.ARW',
      filesize: 41_200_000,
      time: 1767000200,
      type: 'photo',
      thumbnailUri: 'https://nas.local/m/202',
      folderId: 20,
      folderPath: '/2026-06',
    },
  ];

  const grouped = groupSynologyStemAssets(rawByFolderId, { space: 'personal' });
  assert.equal(grouped.length, 2);
  assert.equal(grouped[0].id, 'syno:personal:20:dsc00001:201');
  assert.deepEqual(grouped[0].synologyItemIds, [201, 202]);
  assert.equal(grouped[0].folderId, 20);
  assert.equal(grouped[0].thumbUri, 'https://nas.local/m/201');
  assert.equal(grouped[0].previewUri, 'https://nas.local/xl/201');

  assert.equal(grouped[1].id, 'syno:personal:10:dsc00001:101');
  assert.deepEqual(grouped[1].synologyItemIds, [101, 102]);
  assert.equal(grouped[1].folderId, 10);

  // 无 folderId 时退化使用 folderPath 隔离，仍不得跨目录合并
  const rawByPathOnly: SynologyRawItem[] = [
    {
      id: 301,
      filename: 'DSC00001.JPG',
      filesize: 5_000_000,
      time: 1767000300,
      type: 'photo',
      thumbnailUri: 'https://nas.local/m/301',
      folderPath: '/trip-a',
    },
    {
      id: 302,
      filename: 'DSC00001.JPG',
      filesize: 5_000_000,
      time: 1767000400,
      type: 'photo',
      thumbnailUri: 'https://nas.local/m/302',
      folderPath: '/trip-b',
    },
  ];
  const groupedByPath = groupSynologyStemAssets(rawByPathOnly, { space: 'shared' });
  assert.equal(groupedByPath.length, 2);
  assert.notEqual(groupedByPath[0].id, groupedByPath[1].id);
});

test('PhotoCull P0-②: 下滑仅本轮跳过（不进 reviewedIds，重进范围自然复现，复杂 Undo 链完整还原）', () => {
  const assets: CullAsset[] = [
    { id: 's1', source: 'local', mediaType: 'photo', filename: 's1.jpg', uri: '1', width: 100, height: 100, createdAt: 200, fileSize: 1000 },
    { id: 's2', source: 'local', mediaType: 'photo', filename: 's2.jpg', uri: '2', width: 100, height: 100, createdAt: 100, fileSize: 1000 },
  ];

  let deck = createInitialDeckState(assets);
  // 第 1 张下滑跳过
  deck = cullDeckReducer(deck, { type: 'DECIDE_CURRENT', decision: 'skip', now: 1 });
  assert.equal(deck.currentIndex, 1);
  assert.equal(deck.reviewedIds.s1, undefined);
  assert.equal(deck.pendingMutations.s1, undefined);
  assert.deepEqual(deck.sessionSkippedIds, ['s1']);

  // 回退到第 1 张改标 keep -> sessionSkippedIds 移除 s1；再 Undo 应恢复 sessionSkippedIds=['s1']
  deck = cullDeckReducer(deck, { type: 'STEP_RELATIVE', delta: -1 });
  assert.equal(deck.currentIndex, 0);
  deck = cullDeckReducer(deck, { type: 'DECIDE_CURRENT', decision: 'keep', now: 2 });
  assert.equal(deck.reviewedIds.s1, 'keep');
  assert.deepEqual(deck.sessionSkippedIds, []);

  deck = cullDeckReducer(deck, { type: 'UNDO' });
  assert.equal(deck.currentIndex, 0);
  assert.equal(deck.reviewedIds.s1, undefined);
  assert.deepEqual(deck.sessionSkippedIds, ['s1']);

  // 模拟用户离开当前范围并重新进入：reconcileLocalPersistedReviewedIds 不持久化跳过项，s1 重新出现
  const persisted = reconcileLocalPersistedReviewedIds({}, assets, deck.reviewedIds, deck.pendingMutations);
  assert.deepEqual(persisted, {});
  const reenteredPool = filterAssetsByScope(
    assets,
    'all',
    buildEffectiveReviewedMap(assets, persisted, deck.pendingMutations),
  );
  assert.deepEqual(reenteredPool.map((a) => a.id), ['s1', 's2']);
});

test('PhotoCull P0-③: 分源持久化 v2 迁移、serverKey 隔离与模拟杀后台重启零幽灵照片', async () => {
  const store = new Map<string, string>();
  const mockStorage: StorageLike = {
    async getItem(k) {
      return store.has(k) ? store.get(k)! : null;
    },
    async setItem(k, v) {
      store.set(k, v);
    },
    async removeItem(k) {
      store.delete(k);
    },
  };

  // 预置旧版混池 v1 数据（含本机 keep、历史误落盘 skip、混入的 syno: 伪进度与 demo- 条目）
  store.set(
    LEGACY_REVIEWED_V1_KEY,
    JSON.stringify({
      'local-kept-1': 'keep',
      'local-skipped-old': 'skip',
      'syno:dsc0001:1': 'trash',
      'demo-cam-1': 'favorite',
    }),
  );

  // 首次启动水合 + 历史 NasServerConfig 目录配置迁移为相机预设
  const boot1 = await hydratePhotoCullStorage(mockStorage, {
    scheme: 'https',
    host: '192.168.1.10',
    port: 5001,
    account: 'andy',
    photosSpace: 'shared',
    photosFolder: '/camera-inbox',
  });
  assert.equal(boot1.migratedFromV1, true);
  assert.equal(boot1.migratedLegacyPreset, true);
  assert.equal(store.has(LEGACY_REVIEWED_V1_KEY), false);
  // 仅保留合法本机记录，丢弃 syno:、demo- 与 skip
  assert.deepEqual(boot1.localReviewed, { 'local-kept-1': 'keep' });
  assert.equal(boot1.cameraPresets.length, 1);
  assert.equal(boot1.cameraPresets[0].folderPath, '/camera-inbox');
  assert.equal(boot1.cameraPresets[0].starOnlyGuard, true);
  assert.ok(store.has(CAMERA_PRESETS_V1_KEY));

  // 在本机与两台不同 NAS 账号下分别产生未提交草稿，模拟杀后台前即时落盘
  const localPool: CullAsset[] = [
    { id: 'local-kept-1', source: 'local', mediaType: 'photo', filename: '1.jpg', uri: '1', width: 10, height: 10, createdAt: 3, fileSize: 100 },
    { id: 'local-draft-trash', source: 'local', mediaType: 'photo', filename: '2.jpg', uri: '2', width: 10, height: 10, createdAt: 2, fileSize: 200 },
    { id: 'local-new-keep', source: 'local', mediaType: 'photo', filename: '3.jpg', uri: '3', width: 10, height: 10, createdAt: 1, fileSize: 300 },
  ];
  let localDeck = createInitialDeckState(
    filterAssetsByScope(localPool, 'all', boot1.localReviewed),
    boot1.localReviewed,
    boot1.localPending,
  );
  // local-draft-trash 左滑待删（未提交），local-new-keep 右滑保留
  localDeck = cullDeckReducer(localDeck, { type: 'DECIDE_CURRENT', decision: 'trash', now: 100 });
  localDeck = cullDeckReducer(localDeck, { type: 'DECIDE_CURRENT', decision: 'keep', now: 101 });

  const persistedLocalRev = reconcileLocalPersistedReviewedIds(
    boot1.localReviewed,
    localDeck.assets,
    localDeck.reviewedIds,
    localDeck.pendingMutations,
  );
  // 核心断言：未提交的 local-draft-trash 绝不写入 local_reviewed_v2，仅写入 local_pending_v2
  assert.deepEqual(persistedLocalRev, {
    'local-kept-1': 'keep',
    'local-new-keep': 'keep',
  });
  await saveLocalReviewedV2(mockStorage, persistedLocalRev);
  await saveLocalPendingV2(mockStorage, localDeck.pendingMutations);

  const serverA = buildNasPendingServerKey({
    scheme: 'https',
    host: '192.168.1.10',
    port: 5001,
    account: 'Andy',
    connectionMode: 'quickconnect',
    quickConnectId: 'My-NAS',
  });
  const serverB = buildNasPendingServerKey({
    scheme: 'https',
    host: '10.0.0.8',
    port: 5001,
    account: 'Other',
    connectionMode: 'direct',
  });
  assert.equal(serverA, 'qc:my-nas:andy');
  assert.equal(serverB, 'direct:10.0.0.8:5001:other');

  const synoAssetA: CullAsset = {
    id: 'syno:shared:10:dsc0001:501',
    source: 'synology',
    mediaType: 'photo',
    filename: 'DSC0001.JPG',
    uri: 'https://nas/501',
    width: 1600,
    height: 1067,
    createdAt: 500,
    fileSize: 50_000_000,
    synologyItemIds: [501, 502],
    rating: 0,
  };
  let nasDeck = createInitialDeckState([synoAssetA]);
  nasDeck = cullDeckReducer(nasDeck, { type: 'DECIDE_CURRENT', decision: 'keep', now: 200 });
  await saveSynoPendingV2(mockStorage, { [serverA]: nasDeck.pendingMutations });

  assert.ok(store.has(LOCAL_REVIEWED_V2_KEY));
  assert.ok(store.has(LOCAL_PENDING_V2_KEY));
  assert.ok(store.has(SYNO_PENDING_V2_KEY));

  // 模拟进程被杀后冷启动（Session 2）
  const boot2 = await hydratePhotoCullStorage(mockStorage);
  assert.equal(boot2.migratedFromV1, false);
  assert.equal(Object.keys(boot2.localPending).length, 1);
  assert.equal(boot2.localPending['local-draft-trash']?.decision, 'trash');
  assert.equal(boot2.synoPendingByServer[serverA]?.[synoAssetA.id]?.starRating, 3);
  assert.equal(boot2.synoPendingByServer[serverB], undefined);

  // 若用户在 Session 2 撤回 NAS 草稿，照片立即回到 Unreviewed（零幽灵照片）
  let restoredNasDeck = createInitialDeckState([synoAssetA], {}, boot2.synoPendingByServer[serverA]);
  restoredNasDeck = cullDeckReducer(restoredNasDeck, {
    type: 'RESCUE_PENDING',
    assetId: synoAssetA.id,
  });
  assert.equal(restoredNasDeck.pendingMutations[synoAssetA.id], undefined);
  assert.equal(restoredNasDeck.reviewedIds[synoAssetA.id], undefined);
  const effectiveAfterRescue = buildEffectiveReviewedMap(
    [synoAssetA],
    {},
    restoredNasDeck.pendingMutations,
  );
  assert.equal(effectiveAfterRescue[synoAssetA.id], undefined);
});

test('PhotoCull P0-④: NAS 方案 A 手势（左1★淘汰/右3★入库/上5★精选/胶囊4★优选）与非误导标签', () => {
  const mkNas = (idNum: number, rating = 0): CullAsset => ({
    id: `syno:shared:88:dsc000${idNum}:${idNum}`,
    source: 'synology',
    mediaType: 'photo',
    filename: `DSC000${idNum}.JPG`,
    uri: `https://nas/${idNum}`,
    width: 1600,
    height: 1067,
    createdAt: 1000 - idNum,
    fileSize: 45_000_000,
    synologyItemIds: [idNum, idNum + 100],
    rating,
  });

  const assets = [mkNas(1), mkNas(2), mkNas(3), mkNas(4), mkNas(5)];
  const cap4Star: QuickCapsule = {
    id: 'nas-4',
    label: '4★ 优选',
    icon: 'sparkles',
    actionKind: 'synology_star',
    starRating: 4,
    decision: 'favorite',
    accentColor: '#4DA3FF',
  };

  let s = createInitialDeckState(assets);
  // 左滑 -> 1★ 淘汰（非「待删」）
  s = cullDeckReducer(s, { type: 'DECIDE_CURRENT', decision: 'trash', now: 1 });
  assert.equal(s.pendingMutations[assets[0].id]?.starRating, 1);
  assert.equal(formatLastActionLabel(s.history.at(-1)!), '1★ 淘汰 · DSC0001.JPG');

  // 右滑 -> 3★ 入库（必须生成 PendingMutation 而非静默丢弃！）
  s = cullDeckReducer(s, { type: 'DECIDE_CURRENT', decision: 'keep', now: 2 });
  assert.equal(s.pendingMutations[assets[1].id]?.starRating, 3);
  assert.equal(formatLastActionLabel(s.history.at(-1)!), '3★ 入库 · DSC0002.JPG');

  // 上滑 -> 5★ 精选
  s = cullDeckReducer(s, { type: 'DECIDE_CURRENT', decision: 'favorite', now: 3 });
  assert.equal(s.pendingMutations[assets[2].id]?.starRating, 5);
  assert.equal(formatLastActionLabel(s.history.at(-1)!), '5★ 精选 · DSC0003.JPG');

  // 底栏快捷胶囊 -> 4★ 优选
  s = cullDeckReducer(s, { type: 'DECIDE_CURRENT', decision: 'favorite', capsule: cap4Star, now: 4 });
  assert.equal(s.pendingMutations[assets[3].id]?.starRating, 4);
  assert.equal(formatLastActionLabel(s.history.at(-1)!), '4★ 优选 · DSC0004.JPG');

  // 下滑 -> 仅本轮跳过（不生成星标变更）
  s = cullDeckReducer(s, { type: 'DECIDE_CURRENT', decision: 'skip', now: 5 });
  assert.equal(s.pendingMutations[assets[4].id], undefined);
  assert.deepEqual(s.sessionSkippedIds, [assets[4].id]);

  // Review 分类统计：1★/3★/4★/5★ 各 1 组，且 trash(本地待删) 为 0
  const counts = computePendingTabCounts(Object.values(s.pendingMutations));
  assert.equal(counts.all, 4);
  assert.equal(counts.trash, 0);
  assert.equal(counts.star, 4);
  assert.equal(counts.star_1, 1);
  assert.equal(counts.star_2, 0);
  assert.equal(counts.star_3, 1);
  assert.equal(counts.star_4, 1);
  assert.equal(counts.star_5, 1);
  assert.equal(formatNasStarLabel(1), '1★ 淘汰');
  assert.equal(formatNasStarLabel(2), '2★ 待定');
  assert.equal(formatNasStarLabel(3), '3★ 入库');
  assert.equal(formatNasStarLabel(4), '4★ 优选');
  assert.equal(formatNasStarLabel(5), '5★ 精选');

  // 撤回星标文案与服务端已标星资产识别
  s = cullDeckReducer(s, { type: 'RESCUE_PENDING', assetId: assets[0].id });
  assert.equal(formatLastActionLabel(s.history.at(-1)!), '已撤回星标 · DSC0001.JPG');

  const serverRatedAsset = mkNas(9, 3);
  const effectiveMap = buildEffectiveReviewedMap([mkNas(8, 0), serverRatedAsset], {}, {});
  assert.equal(effectiveMap[mkNas(8, 0).id], undefined);
  assert.equal(effectiveMap[serverRatedAsset.id], 'keep');
});

test('PhotoCull P1-①..④: 左右边缘单击无标记快速翻看热区、双击放大/拖拽仲裁与首尾边界安全', () => {
  assert.equal(EDGE_TAP_ZONE_RATIO, 0.26);
  const W = 400;

  // ① 热区划分：[0, 104) 左翻页，[104, 296] 中立安全区不翻页，(296, 400] 右翻页
  assert.deepEqual(
    evaluateEdgeTapNavigation({
      isTop: true,
      tapX: 0,
      viewportW: W,
      currentScale: 1,
      isPinching: false,
      panMode: 0,
      canStepPrev: true,
      canStepNext: true,
    }),
    { action: 'step', delta: -1, side: 'left' },
  );
  assert.deepEqual(
    evaluateEdgeTapNavigation({
      isTop: true,
      tapX: 103.9,
      viewportW: W,
      currentScale: 1,
      isPinching: false,
      panMode: 0,
      canStepPrev: true,
      canStepNext: true,
    }),
    { action: 'step', delta: -1, side: 'left' },
  );
  // 26% 与 74% 边界值均属于中立安全区，防单手握持或双击误切
  for (const safeX of [104, 200, 296]) {
    assert.deepEqual(
      evaluateEdgeTapNavigation({
        isTop: true,
        tapX: safeX,
        viewportW: W,
        currentScale: 1,
        isPinching: false,
        panMode: 0,
        canStepPrev: true,
        canStepNext: true,
      }),
      { action: 'ignore' },
    );
  }
  assert.deepEqual(
    evaluateEdgeTapNavigation({
      isTop: true,
      tapX: 296.1,
      viewportW: W,
      currentScale: 1,
      isPinching: false,
      panMode: 0,
      canStepPrev: true,
      canStepNext: true,
    }),
    { action: 'step', delta: 1, side: 'right' },
  );
  assert.deepEqual(
    evaluateEdgeTapNavigation({
      isTop: true,
      tapX: 400,
      viewportW: W,
      currentScale: 1,
      isPinching: false,
      panMode: 0,
      canStepPrev: true,
      canStepNext: true,
    }),
    { action: 'step', delta: 1, side: 'right' },
  );

  // ② & ③ 手动放大态支持全高贴边 0ms 切图；捏合态、拖拽态与底层卡严格禁用边缘单击切图
  const edgeDoubleTapZoom = computeDoubleTapTransform({
    currentScale: 1,
    targetZoomScale: 2.4,
    tapX: 36,
    tapY: 200,
    viewportW: W,
    viewportH: 520,
    imageW: 1200,
    imageH: 1600,
  });
  assert.equal(edgeDoubleTapZoom.scale, 2.4);
  assert.deepEqual(
    evaluateEdgeTapNavigation({
      isTop: true,
      tapX: 36,
      viewportW: W,
      currentScale: edgeDoubleTapZoom.scale,
      isPinching: false,
      panMode: 0,
      canStepPrev: true,
      canStepNext: true,
    }),
    { action: 'step', delta: -1, side: 'left' },
  );
  assert.deepEqual(
    evaluateEdgeTapNavigation({
      isTop: true,
      tapX: 380,
      viewportW: W,
      currentScale: 1,
      isPinching: true,
      panMode: 0,
      canStepPrev: true,
      canStepNext: true,
    }),
    { action: 'ignore' },
  );
  assert.deepEqual(
    evaluateEdgeTapNavigation({
      isTop: true,
      tapX: 380,
      viewportW: W,
      currentScale: 1,
      isPinching: false,
      panMode: 1,
      canStepPrev: true,
      canStepNext: true,
    }),
    { action: 'ignore' },
  );
  assert.deepEqual(
    evaluateEdgeTapNavigation({
      isTop: true,
      tapX: 380,
      viewportW: W,
      currentScale: 1,
      isPinching: false,
      panMode: 0,
      hadActiveDragOrPinch: true,
      canStepPrev: true,
      canStepNext: true,
    }),
    { action: 'ignore' },
  );
  assert.deepEqual(
    evaluateEdgeTapNavigation({
      isTop: false,
      tapX: 20,
      viewportW: W,
      currentScale: 1,
      isPinching: false,
      panMode: 0,
      canStepPrev: true,
      canStepNext: true,
    }),
    { action: 'ignore' },
  );

  // ④ 首尾边界反馈与纯浏览状态机不变性（零修改 pending / reviewed / sessionSkipped / history）
  assert.deepEqual(
    evaluateEdgeTapNavigation({
      isTop: true,
      tapX: 20,
      viewportW: W,
      currentScale: 1,
      isPinching: false,
      panMode: 0,
      canStepPrev: false,
      canStepNext: true,
    }),
    { action: 'boundary', side: 'left' },
  );
  assert.deepEqual(
    evaluateEdgeTapNavigation({
      isTop: true,
      tapX: 380,
      viewportW: W,
      currentScale: 1,
      isPinching: false,
      panMode: 0,
      canStepPrev: true,
      canStepNext: false,
    }),
    { action: 'boundary', side: 'right' },
  );

  const cards: CullAsset[] = [
    { id: 'c1', source: 'local', mediaType: 'photo', filename: 'c1.jpg', uri: '1', width: 10, height: 10, createdAt: 3, fileSize: 100 },
    { id: 'c2', source: 'local', mediaType: 'photo', filename: 'c2.jpg', uri: '2', width: 10, height: 10, createdAt: 2, fileSize: 100 },
    { id: 'c3', source: 'local', mediaType: 'photo', filename: 'c3.jpg', uri: '3', width: 10, height: 10, createdAt: 1, fileSize: 100 },
  ];
  let deck = createInitialDeckState(cards);
  deck = cullDeckReducer(deck, { type: 'DECIDE_CURRENT', decision: 'trash', now: 10 }); // c1 -> trash, idx=1 (c2)
  const snapshotReviewed = { ...deck.reviewedIds };
  const snapshotPending = { ...deck.pendingMutations };
  const snapshotSkipped = [...deck.sessionSkippedIds];
  const snapshotHistoryLen = deck.history.length;

  // 轻点右边缘切到 c3，再轻点右边缘（末张边界无越界），再连续轻点左边缘回到 c1（首张边界无越界）
  deck = cullDeckReducer(deck, { type: 'STEP_RELATIVE', delta: 1 });
  assert.equal(deck.currentIndex, 2);
  const atEnd = cullDeckReducer(deck, { type: 'STEP_RELATIVE', delta: 1 });
  assert.equal(atEnd, deck);
  deck = cullDeckReducer(deck, { type: 'STEP_RELATIVE', delta: -1 });
  deck = cullDeckReducer(deck, { type: 'STEP_RELATIVE', delta: -1 });
  assert.equal(deck.currentIndex, 0);
  const atStart = cullDeckReducer(deck, { type: 'STEP_RELATIVE', delta: -1 });
  assert.equal(atStart, deck);

  assert.deepEqual(deck.reviewedIds, snapshotReviewed);
  assert.deepEqual(deck.pendingMutations, snapshotPending);
  assert.deepEqual(deck.sessionSkippedIds, snapshotSkipped);
  assert.equal(deck.history.length, snapshotHistoryLen);
});

test('PhotoCull P2-①..④: 相机预设增删改置顶、NAS 状态筛选、>200 张连续分页 APPEND_ASSETS 与 sm/m/xl 缩略图分级 + Relay 并发限制', async () => {
  // ① & ② 相机评审预设新建、编辑、置顶排序与删除
  let presets = upsertCameraPreset(
    [],
    {
      name: '日常旅行导入',
      space: 'personal',
      folderPath: '2026/trip/',
      enableStemGrouping: true,
      defaultFilter: 'unrated',
      starOnlyGuard: true,
      pinned: false,
    },
    'p-trip',
  );
  presets = upsertCameraPreset(
    presets,
    {
      name: '微单收件箱',
      space: 'shared',
      folderPath: '/camera-inbox',
      enableStemGrouping: true,
      defaultFilter: 'unrated',
      starOnlyGuard: true,
      pinned: true,
    },
    'p-inbox',
  );
  assert.deepEqual(
    presets.map((p) => `${p.id}:${p.folderPath}:${p.pinned}`),
    ['p-inbox:/camera-inbox:true', 'p-trip:/2026/trip:false'],
  );

  // 取消置顶与编辑路径
  presets = togglePinCameraPreset(presets, 'p-inbox');
  presets = togglePinCameraPreset(presets, 'p-trip');
  assert.equal(presets[0].id, 'p-trip');
  presets = upsertCameraPreset(presets, {
    ...presets[1],
    folderPath: '/sony-a7m4',
  });
  assert.equal(presets.find((p) => p.id === 'p-inbox')?.folderPath, '/sony-a7m4');
  presets = deleteCameraPreset(presets, 'p-trip');
  assert.equal(presets.length, 1);

  // NAS 状态筛选器：0★ 未标星 / 全部 / 1★ 待清理
  const nasPool: CullAsset[] = [
    { id: 'syno:shared:1:a:1', source: 'synology', mediaType: 'photo', filename: 'a.jpg', uri: '1', width: 10, height: 10, createdAt: 400, fileSize: 100, rating: 0 },
    { id: 'syno:shared:1:b:2', source: 'synology', mediaType: 'photo', filename: 'b.jpg', uri: '2', width: 10, height: 10, createdAt: 300, fileSize: 100, rating: 0 },
    { id: 'syno:shared:1:c:3', source: 'synology', mediaType: 'photo', filename: 'c.jpg', uri: '3', width: 10, height: 10, createdAt: 200, fileSize: 100, rating: 1 },
    { id: 'syno:shared:1:d:4', source: 'synology', mediaType: 'photo', filename: 'd.jpg', uri: '4', width: 10, height: 10, createdAt: 100, fileSize: 100, rating: 5 },
  ];
  const pendingDrafts = {
    'syno:shared:1:b:2': {
      assetId: 'syno:shared:1:b:2',
      asset: nasPool[1],
      decision: 'trash' as const,
      starRating: 1,
      createdAt: 999,
    },
  };
  assert.deepEqual(
    filterNasAssetsByRating(nasPool, 'unrated', pendingDrafts).map((a) => a.id),
    ['syno:shared:1:a:1'],
  );
  assert.equal(filterNasAssetsByRating(nasPool, 'all', pendingDrafts).length, 4);
  assert.deepEqual(
    filterNasAssetsByRating(nasPool, 'one_star', pendingDrafts).map((a) => a.id),
    ['syno:shared:1:b:2', 'syno:shared:1:c:3'],
  );

  // ③ 突破 160/180 硬上限：连续 3 页（共 260 张媒体）分页合并与滑卡途中无损 APPEND_ASSETS
  const mkPage = (startIdx: number, count: number): CullAsset[] =>
    Array.from({ length: count }, (_, i) => {
      const seq = startIdx + i;
      return {
        id: `local-${seq}`,
        source: 'local',
        mediaType: 'photo',
        filename: `IMG_${seq}.HEIC`,
        uri: `ph://${seq}`,
        width: 1200,
        height: 1600,
        createdAt: 1_000_000 - seq * 5000,
        fileSize: 2_000_000,
      };
    });

  const page1 = mkPage(1, 100);
  const page2 = mkPage(101, 100);
  const page3 = mkPage(201, 60);
  let allLoaded = mergePaginatedAssets([], page1, { reclusterBursts: true });
  let liveDeck = createInitialDeckState(allLoaded);
  liveDeck = cullDeckReducer(liveDeck, { type: 'DECIDE_CURRENT', decision: 'keep', now: 1 });
  liveDeck = cullDeckReducer(liveDeck, { type: 'DECIDE_CURRENT', decision: 'skip', now: 2 });
  assert.equal(liveDeck.currentIndex, 2);

  // 翻页追加第 2 页、第 3 页（含重复 id 去重校验），不丢失 currentIndex、Undo 栈与本轮跳过记录
  allLoaded = mergePaginatedAssets(allLoaded, [...page1.slice(-3), ...page2], { reclusterBursts: true });
  liveDeck = cullDeckReducer(liveDeck, { type: 'APPEND_ASSETS', assets: [...page1.slice(-3), ...page2] });
  allLoaded = mergePaginatedAssets(allLoaded, page3, { reclusterBursts: true });
  liveDeck = cullDeckReducer(liveDeck, { type: 'APPEND_ASSETS', assets: page3 });

  assert.equal(allLoaded.length, 260);
  assert.equal(liveDeck.assets.length, 260);
  assert.equal(liveDeck.currentIndex, 2);
  assert.equal(liveDeck.history.length, 2);
  assert.deepEqual(liveDeck.sessionSkippedIds, ['local-2']);

  // ④ 缩略图分级（网格/胶片条使用 sm/m，主卡使用 xl）与 QuickConnect Relay 并发上限 <= 3
  assert.equal(selectNasGridThumbSize('relay'), 'sm');
  assert.equal(selectNasGridThumbSize('lan_smartdns'), 'm');
  assert.equal(selectNasGridThumbSize(undefined), 'm');
  assert.equal(resolveNasThumbConcurrency('relay'), 3);
  assert.equal(resolveNasThumbConcurrency('lan_ip'), 8);

  const relayGridUrl = buildSynologyThumbnailUrl({
    baseUrl: 'https://my-nas.cn4.quickconnect.cn:443',
    space: 'shared',
    itemId: 42,
    cacheKey: '42_1767',
    sid: 'sid123',
    size: selectNasGridThumbSize('relay'),
  });
  const mainPreviewUrl = buildSynologyThumbnailUrl({
    baseUrl: 'https://my-nas.cn4.quickconnect.cn:443',
    space: 'shared',
    itemId: 42,
    cacheKey: '42_1767',
    sid: 'sid123',
    size: 'xl',
  });
  assert.match(relayGridUrl, /size=sm/);
  assert.doesNotMatch(relayGridUrl, /size=xl/);
  assert.match(mainPreviewUrl, /size=xl/);
  assert.match(relayGridUrl, /api=SYNO\.FotoTeam\.Thumbnail/);

  // 验证并发限流器在 Relay (limit=3) 下峰值并发严格 <= 3 且保序返回
  let inFlight = 0;
  let peakInFlight = 0;
  const tasks = Array.from({ length: 14 }, (_, i) => i);
  const outputs = await runWithConcurrencyLimit(
    tasks,
    resolveNasThumbConcurrency('relay'),
    async (val) => {
      inFlight += 1;
      peakInFlight = Math.max(peakInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 4));
      inFlight -= 1;
      return val * 2;
    },
  );
  assert.equal(peakInFlight, 3);
  assert.deepEqual(
    outputs,
    tasks.map((x) => x * 2),
  );
});

test('PhotoCull P3-①..④: 阶段二 1★ 专门清理（starOnlyGuard 护栏、RAW/JPG/XML 副文件清单展开、回收站勾选门禁与失败保留重试）', () => {
  const rawItems: SynologyRawItem[] = [
    {
      id: 701,
      filename: 'DSC09001.JPG',
      filesize: 9_200_000,
      time: 1767100100,
      type: 'photo',
      thumbnailUri: 'https://nas.local/m/701',
      rating: 1,
      folderId: 55,
      folderPath: '/camera-inbox',
    },
    {
      id: 702,
      filename: 'DSC09001.ARW',
      filesize: 44_800_000,
      time: 1767100100,
      type: 'photo',
      thumbnailUri: 'https://nas.local/m/702',
      rating: 1,
      folderId: 55,
      folderPath: '/camera-inbox',
    },
    {
      id: 801,
      filename: 'C0088.MP4',
      filesize: 120_000_000,
      time: 1767100200,
      type: 'video',
      thumbnailUri: 'https://nas.local/m/801',
      rating: 1,
      folderId: 55,
      folderPath: '/camera-inbox',
    },
    {
      id: 802,
      filename: 'C0088M01.XML',
      filesize: 14_500,
      time: 1767100200,
      type: 'other',
      thumbnailUri: '',
      rating: 1,
      folderId: 55,
      folderPath: '/camera-inbox',
    },
    {
      id: 901,
      filename: 'DSC09005.JPG',
      filesize: 8_000_000,
      time: 1767100300,
      type: 'photo',
      thumbnailUri: 'https://nas.local/m/901',
      rating: 3, // 3★ 入库照片不得进入 1★ 清理池
      folderId: 55,
      folderPath: '/camera-inbox',
    },
  ];

  const grouped = groupSynologyStemAssets(rawItems, { space: 'shared' });
  assert.equal(grouped.length, 3);

  // 仅已提交 1★ 且无未同步草稿覆盖的条目才进入阶段二清理候选集
  const candidates = extractCommittedOneStarNasAssets(grouped, {});
  assert.equal(candidates.length, 2);

  // ① starOnlyGuard 护栏：相机预设默认隐藏直接删除入口，且禁止执行清理
  assert.equal(
    shouldOfferPostCommitCleanup({ committedOneStarCount: 2, starOnlyGuard: true }),
    false,
  );
  assert.equal(
    shouldOfferPostCommitCleanup({ committedOneStarCount: 2, starOnlyGuard: false }),
    true,
  );
  assert.equal(
    shouldOfferPostCommitCleanup({ committedOneStarCount: 0, starOnlyGuard: false }),
    false,
  );

  // ② 清理清单完整展开每组 RAW / JPG / MP4 / M01.XML 全部副文件、文件总数与精确总字节
  const manifest = buildNasCleanupManifest(candidates);
  assert.equal(manifest.groupCount, 2);
  assert.equal(manifest.totalFileCount, 4);
  assert.equal(manifest.totalBytes, 9_200_000 + 44_800_000 + 120_000_000 + 14_500);
  assert.deepEqual(
    manifest.groups.map((g) => g.files.map((f) => f.filename)),
    [
      ['C0088.MP4', 'C0088M01.XML'],
      ['DSC09001.JPG', 'DSC09001.ARW'],
    ],
  );
  assert.deepEqual(
    manifest.groups.map((g) => g.itemIds),
    [
      [801, 802],
      [701, 702],
    ],
  );

  // 支持部分勾选重算清单
  const partialManifest = buildNasCleanupManifest(candidates, {
    [candidates[1].id]: true,
  });
  assert.equal(partialManifest.groupCount, 1);
  assert.equal(partialManifest.totalFileCount, 2);
  assert.equal(partialManifest.totalBytes, 54_000_000);

  // ③ 未显式勾选 DSM 回收站风险确认、开启 starOnlyGuard、提交中或未选任何条目时，严格禁用确认按钮
  assert.equal(
    canConfirmNasCleanup({
      manifest,
      recycleBinAcknowledged: false,
      starOnlyGuard: false,
      busy: false,
    }),
    false,
  );
  assert.equal(
    canConfirmNasCleanup({
      manifest,
      recycleBinAcknowledged: true,
      starOnlyGuard: true,
      busy: false,
    }),
    false,
  );
  assert.equal(
    canConfirmNasCleanup({
      manifest,
      recycleBinAcknowledged: true,
      starOnlyGuard: false,
      busy: true,
    }),
    false,
  );
  assert.equal(
    canConfirmNasCleanup({
      manifest: buildNasCleanupManifest(candidates, {}),
      recycleBinAcknowledged: true,
      starOnlyGuard: false,
      busy: false,
    }),
    false,
  );
  assert.equal(
    canConfirmNasCleanup({
      manifest,
      recycleBinAcknowledged: true,
      starOnlyGuard: false,
      busy: false,
    }),
    true,
  );

  // ④ 部分删除成功 / 部分失败对账：移除已删组，保留失败组以便一键重试
  const reconciled = reconcileNasCleanupCandidates(candidates, [candidates[0].id]);
  assert.equal(reconciled.remainingCandidates.length, 1);
  assert.equal(reconciled.remainingCandidates[0].id, candidates[1].id);
  assert.deepEqual(
    reconciled.remainingCandidates[0].synologyFiles?.map((f) => f.filename),
    ['DSC09001.JPG', 'DSC09001.ARW'],
  );
});

test('Synology Photos: API 版本协商（避免 Browse.Item v1 触发 120）与 error.errors 细化映射', () => {
  const liveApiInfo = {
    'SYNO.FotoTeam.Browse.Item': { minVersion: 1, maxVersion: 7 },
    'SYNO.Foto.Browse.Item': { minVersion: 1, maxVersion: 7 },
    'SYNO.FotoTeam.Browse.Folder': { minVersion: 1, maxVersion: 2 },
    'SYNO.Foto.Browse.Album': { minVersion: 1, maxVersion: 5 },
  };
  assert.equal(
    negotiateSynologyApiVersion(liveApiInfo, 'SYNO.FotoTeam.Browse.Item', 4, 4),
    '4',
  );
  assert.equal(
    negotiateSynologyApiVersion(
      { 'SYNO.FotoTeam.Browse.Item': { minVersion: 1, maxVersion: 2 } },
      'SYNO.FotoTeam.Browse.Item',
      4,
      4,
    ),
    '2',
  );
  assert.equal(
    negotiateSynologyApiVersion(
      { 'SYNO.FotoTeam.Browse.Item': { minVersion: 1, maxVersion: 1 } },
      'SYNO.FotoTeam.Browse.Item',
      4,
      4,
    ),
    '1',
  );
  assert.equal(
    negotiateSynologyApiVersion(null, 'SYNO.FotoTeam.Browse.Item', 4, 4),
    '4',
  );
  assert.equal(
    negotiateSynologyApiVersion(liveApiInfo, 'SYNO.FotoTeam.Browse.Folder', 2, 1),
    '2',
  );

  // error.errors 提取与 120 / 114 / 160 / 642 映射
  assert.deepEqual(
    extractSynologyErrorReason({ name: 'additional', reason: 'condition' }),
    { name: 'additional', reason: 'condition', summary: 'additional: condition' },
  );
  assert.deepEqual(
    extractSynologyErrorReason([{ reason: 'id_folder required for non management user' }]),
    {
      name: undefined,
      reason: 'id_folder required for non management user',
      summary: 'id_folder required for non management user',
    },
  );
  assert.equal(extractSynologyErrorReason(undefined), null);

  assert.match(
    mapSynologyError(120, 'foto', { name: 'additional', reason: 'condition' }),
    /120: additional: condition/,
  );
  assert.match(
    mapSynologyError(120, 'foto', { reason: 'id_folder required for non management user' }),
    /目录树.*个人空间/,
  );
  assert.match(mapSynologyError(120, 'foto'), /120/);
  assert.match(mapSynologyError(114, 'foto'), /114/);
  assert.match(mapSynologyError(160, 'foto'), /160/);
  assert.match(mapSynologyError(642, 'foto'), /642/);
});

test('PhotoCull P4-①..④: 贴边 26% 0ms 快翻空间分治双击仲裁、拇指容差、回看已审角标与紧凑撤回摘要', () => {
  assert.equal(EDGE_TAP_ZONE_RATIO, 0.26);
  assert.equal(DOUBLE_TAP_MAX_DELAY_MS, 220);
  assert.equal(SINGLE_EDGE_TAP_MAX_DURATION_MS, 380);
  assert.equal(SINGLE_EDGE_TAP_MAX_DISTANCE_PT, 20);
  assert.equal(CARD_PAN_MIN_DISTANCE_PT, 14);

  const W = 400;
  assert.equal(isTapInEdgeZone(0, W), true);
  assert.equal(isTapInEdgeZone(103.9, W), true);
  assert.equal(isTapInEdgeZone(104, W), false);
  assert.equal(isTapInEdgeZone(296, W), false);
  assert.equal(isTapInEdgeZone(296.1, W), true);
  assert.equal(isTapInEdgeZone(400, W), true);

  // ① 1x 态贴边 26% 立即 fail 掉 doubleTap，确保 0ms 连点翻页不被劫持；中间 26%–74% 保留双击放大
  assert.equal(
    shouldFailDoubleTapOnTouchDown({
      isTop: true,
      tapX: 40,
      viewportW: W,
      currentScale: 1,
      isPinching: false,
      panMode: 0,
    }),
    true,
  );
  assert.equal(
    shouldFailDoubleTapOnTouchDown({
      isTop: true,
      tapX: 360,
      viewportW: W,
      currentScale: 1,
      isPinching: false,
      panMode: 0,
    }),
    true,
  );
  assert.equal(
    shouldFailDoubleTapOnTouchDown({
      isTop: true,
      tapX: 200,
      viewportW: W,
      currentScale: 1,
      isPinching: false,
      panMode: 0,
    }),
    false,
  );

  // ② 手动放大态与验脸放大态贴边 26% 均立即 fail 掉 doubleTap，确保 0ms 切图；中间 48% 安全区保留双击还原 1x
  assert.equal(
    shouldFailDoubleTapOnTouchDown({
      isTop: true,
      tapX: 40,
      viewportW: W,
      currentScale: 2.5,
      isPinching: false,
      panMode: 0,
      faceInspectActive: false,
      faceCount: 0,
    }),
    true,
  );
  assert.equal(
    shouldFailDoubleTapOnTouchDown({
      isTop: true,
      tapX: 200,
      viewportW: W,
      currentScale: 2.5,
      isPinching: false,
      panMode: 0,
      faceInspectActive: false,
      faceCount: 0,
    }),
    false,
  );
  assert.equal(
    shouldFailDoubleTapOnTouchDown({
      isTop: true,
      tapX: 40,
      viewportW: W,
      currentScale: 2.8,
      isPinching: false,
      panMode: 0,
      faceInspectActive: true,
      faceCount: 1,
    }),
    true,
  );
  assert.equal(
    shouldFailDoubleTapOnTouchDown({
      isTop: true,
      tapX: 200,
      viewportW: W,
      currentScale: 2.8,
      isPinching: false,
      panMode: 0,
      faceInspectActive: true,
      faceCount: 1,
    }),
    false,
  );

  // ③ 多人脸巡检放大态（N >= 2）：贴边 26% 再次 fail 掉 doubleTap，支持 0ms 切上一张/下一张脸；中间区双击退出还原 1x
  assert.equal(
    shouldFailDoubleTapOnTouchDown({
      isTop: true,
      tapX: 40,
      viewportW: W,
      currentScale: 3.1,
      isPinching: false,
      panMode: 0,
      faceInspectActive: true,
      faceCount: 3,
    }),
    true,
  );
  assert.equal(
    shouldFailDoubleTapOnTouchDown({
      isTop: true,
      tapX: 200,
      viewportW: W,
      currentScale: 3.1,
      isPinching: false,
      panMode: 0,
      faceInspectActive: true,
      faceCount: 3,
    }),
    false,
  );
  assert.deepEqual(
    evaluateEdgeTapNavigation({
      isTop: true,
      tapX: 40,
      viewportW: W,
      currentScale: 3.1,
      isPinching: false,
      panMode: 0,
      canStepPrev: false,
      canStepNext: false,
      faceInspectActive: true,
      faceCount: 3,
    }),
    { action: 'step_face', delta: -1, side: 'left' },
  );
  assert.deepEqual(
    evaluateEdgeTapNavigation({
      isTop: true,
      tapX: 360,
      viewportW: W,
      currentScale: 3.1,
      isPinching: false,
      panMode: 0,
      canStepPrev: false,
      canStepNext: false,
      faceInspectActive: true,
      faceCount: 3,
    }),
    { action: 'step_face', delta: 1, side: 'right' },
  );

  // ④ 回看已审角标（NAS 禁“待删”红线 + 本地状态 + 本轮跳过）与紧凑撤回动作文案
  const localAsset: CullAsset = {
    id: 'local-1',
    source: 'local',
    mediaType: 'photo',
    filename: 'IMG_1001.HEIC',
    uri: 'ph://1',
    width: 1200,
    height: 1600,
    createdAt: 1000,
    fileSize: 2_000_000,
  };
  const nasAsset: CullAsset = {
    id: 'syno:shared:10:dsc0001:101',
    source: 'synology',
    mediaType: 'photo',
    filename: 'DSC0001.JPG',
    uri: 'https://nas/101',
    width: 1600,
    height: 1067,
    createdAt: 1000,
    fileSize: 10_000_000,
    rating: 0,
  };

  assert.deepEqual(
    resolveAssetReviewBadge({
      asset: localAsset,
      pending: {
        assetId: localAsset.id,
        asset: localAsset,
        decision: 'trash',
        createdAt: 1,
      },
    }),
    { label: '已标待删', tone: 'danger' },
  );
  assert.deepEqual(
    resolveAssetReviewBadge({
      asset: localAsset,
      pending: {
        assetId: localAsset.id,
        asset: localAsset,
        decision: 'keep',
        targetAlbumName: '旅行记忆',
        createdAt: 1,
      },
    }),
    { label: '已归「旅行记忆」', tone: 'accent' },
  );
  assert.deepEqual(
    resolveAssetReviewBadge({
      asset: localAsset,
      isSessionSkipped: true,
    }),
    { label: '本轮已跳过', tone: 'accent' },
  );
  assert.deepEqual(
    resolveAssetReviewBadge({
      asset: nasAsset,
      pending: {
        assetId: nasAsset.id,
        asset: nasAsset,
        decision: 'trash',
        starRating: 1,
        createdAt: 1,
      },
    }),
    { label: '已标 1★ 淘汰', tone: 'danger' },
  );
  assert.deepEqual(
    resolveAssetReviewBadge({
      asset: nasAsset,
      pending: {
        assetId: nasAsset.id,
        asset: nasAsset,
        decision: 'keep',
        starRating: 3,
        createdAt: 1,
      },
    }),
    { label: '已标 3★ 入库', tone: 'success' },
  );
  assert.equal(resolveAssetReviewBadge({ asset: localAsset }), null);

  assert.equal(
    formatCompactUndoAction({
      kind: 'decide',
      source: 'synology',
      assetId: nasAsset.id,
      assetFilename: nasAsset.filename,
      prevIndex: 0,
      decision: 'trash',
      starRating: 1,
      capsuleLabel: '1★ 淘汰',
      prevPending: null,
      newPending: null,
    }),
    '1★ 淘汰',
  );
  assert.equal(
    formatCompactUndoAction({
      kind: 'rescue',
      source: 'local',
      assetId: localAsset.id,
      assetFilename: localAsset.filename,
      prevIndex: 0,
      prevPending: null,
      newPending: null,
    }),
    '已救回',
  );
});

test('PhotoCull P5a-①..④: Vision 坐标翻转、从左到右排序、自适应眼部聚焦、EAR 闭眼防误报与预检 LRU 队列', async () => {
  // ① 左下角 -> 左上角归一化翻转
  const flippedRect = flipVisionBottomLeftRectToTopLeft({
    x: 0.25,
    y: 0.6,
    width: 0.2,
    height: 0.25,
  });
  assert.ok(Math.abs(flippedRect.x - 0.25) < 1e-6);
  assert.ok(Math.abs(flippedRect.y - 0.15) < 1e-6);
  assert.ok(Math.abs(flippedRect.width - 0.2) < 1e-6);
  assert.ok(Math.abs(flippedRect.height - 0.25) < 1e-6);

  const flippedEye = flipVisionBottomLeftPointToTopLeft({ x: 0.42, y: 0.72 });
  assert.ok(Math.abs(flippedEye.x - 0.42) < 1e-6);
  assert.ok(Math.abs(flippedEye.y - 0.28) < 1e-6);

  // ② 噪点过滤（<0.05% 面积或短边 <28px）与严格从左到右排序（|Δx|<0.04 按 centerY 破平局）
  const sortedFaces = normalizeAndSortDetectedFaces(
    [
      // 远景路人噪点（面积 0.0004 < 0.0005 且短边 20px < 28px）
      {
        box: { x: 0.1, y: 0.1, width: 0.02, height: 0.02 },
        center: { x: 0.11, y: 0.11 },
        blinkSuspected: false,
        confidence: 0.9,
      },
      // 右侧人脸
      {
        box: { x: 0.72, y: 0.2, width: 0.16, height: 0.22 },
        center: { x: 0.8, y: 0.31 },
        blinkSuspected: false,
        confidence: 0.98,
      },
      // 中列下方人脸（ΔcenterX = 0.01 < 0.04，应排在同列上方人脸之后）
      {
        box: { x: 0.37, y: 0.52, width: 0.16, height: 0.22 },
        center: { x: 0.45, y: 0.63 },
        blinkSuspected: false,
        confidence: 0.98,
      },
      // 中列上方人脸
      {
        box: { x: 0.36, y: 0.15, width: 0.16, height: 0.22 },
        center: { x: 0.44, y: 0.26 },
        blinkSuspected: false,
        confidence: 0.99,
      },
      // 最左侧人脸
      {
        box: { x: 0.1, y: 0.22, width: 0.16, height: 0.22 },
        center: { x: 0.18, y: 0.33 },
        blinkSuspected: false,
        confidence: 0.99,
      },
    ],
    1000,
    1000,
  );
  assert.equal(sortedFaces.length, 4);
  assert.deepEqual(
    sortedFaces.map((f) => `${f.index}:${f.center.x}:${f.center.y}`),
    ['1:0.18:0.33', '2:0.44:0.26', '3:0.45:0.63', '4:0.8:0.31'],
  );

  // ②b 全身照小脸保留（853×1280，area ≈ 0.00099，shortSide ≈ 32.9px）与微小噪点拦截（area ≈ 0.0003，shortSide ≈ 16px）
  const portraitFaces = normalizeAndSortDetectedFaces(
    [
      {
        // 853 * 0.03857 ≈ 32.9px, 1280 * 0.0257 ≈ 32.9px, area ≈ 0.00099
        box: { x: 0.533, y: 0.413, width: 0.03857, height: 0.0257 },
        center: { x: 0.5523, y: 0.42585 },
        blinkSuspected: false,
        confidence: 0.72,
      },
      {
        // 853 * 0.01876 ≈ 16px, 1280 * 0.016 ≈ 20.5px, area ≈ 0.00030
        box: { x: 0.1, y: 0.1, width: 0.01876, height: 0.016 },
        center: { x: 0.109, y: 0.108 },
        blinkSuspected: false,
        confidence: 0.5,
      },
    ],
    853,
    1280,
  );
  assert.equal(portraitFaces.length, 1);
  assert.equal(portraitFaces[0]?.index, 1);
  assert.ok(Math.abs((portraitFaces[0]?.center.x ?? 0) - 0.5523) < 1e-4);

  // ③ 自适应眼部聚焦变换（[2.0x, 4.8x] 且经贴边钳制绝不露黑底）
  const edgeFace: DetectedFace = {
    index: 1,
    box: { x: 0.02, y: 0.03, width: 0.12, height: 0.16 },
    center: { x: 0.08, y: 0.11 },
    eyeCenter: { x: 0.08, y: 0.09 },
    blinkSuspected: false,
    confidence: 0.99,
  };
  const focusEdge = computeFaceFocusTransform({
    face: edgeFace,
    viewportW: 390,
    viewportH: 520,
    imageW: 1200,
    imageH: 1600,
  });
  assert.ok(focusEdge.scale >= FACE_ZOOM_MIN_SCALE && focusEdge.scale <= FACE_ZOOM_MAX_SCALE);
  const clampedEdge = clampZoomPan(
    focusEdge.panX,
    focusEdge.panY,
    focusEdge.scale,
    390,
    520,
    1200,
    1600,
  );
  assert.deepEqual({ panX: focusEdge.panX, panY: focusEdge.panY }, clampedEdge);

  // 居中人脸应精准对齐约 46% 视口高
  const centerFace: DetectedFace = {
    index: 1,
    box: { x: 0.4, y: 0.35, width: 0.2, height: 0.26 },
    center: { x: 0.5, y: 0.48 },
    eyeCenter: { x: 0.5, y: 0.5 },
    blinkSuspected: false,
    confidence: 0.99,
  };
  const focusCenter = computeFaceFocusTransform({
    face: centerFace,
    viewportW: 390,
    viewportH: 520,
    imageW: 1200,
    imageH: 1600,
  });
  assert.ok(Math.abs(focusCenter.panX) < 1e-6);
  assert.ok(Math.abs(focusCenter.panY - (0.46 - 0.5) * 520) < 1e-6);

  // ④ EAR 抗歪头旋转计算与闭眼防误报护栏
  // 歪头 30° 的睁眼多边形（宽 32px，高 9px -> EAR ≈ 0.28）
  const angle = Math.PI / 6;
  const rotPt = (x: number, y: number) => ({
    x: 100 + x * Math.cos(angle) - y * Math.sin(angle),
    y: 100 + x * Math.sin(angle) + y * Math.cos(angle),
  });
  const openEyePts = [
    rotPt(-16, 0),
    rotPt(-6, -4.5),
    rotPt(6, -4.5),
    rotPt(16, 0),
    rotPt(6, 4.5),
    rotPt(-6, 4.5),
  ];
  const openEar = computeDeRotatedEyeAspectRatio(openEyePts, angle);
  assert.ok(openEar && openEar.ear > 0.24 && Math.abs(openEar.widthPx - 32) < 0.5);

  const closedEyePts = [
    rotPt(-16, 0),
    rotPt(-6, -1.2),
    rotPt(6, -1.2),
    rotPt(16, 0),
    rotPt(6, 1.2),
    rotPt(-6, 1.2),
  ];
  const closedEar = computeDeRotatedEyeAspectRatio(closedEyePts, angle);
  assert.ok(closedEar && closedEar.ear < IOS_EAR_BLINK_THRESHOLD);

  assert.equal(
    evaluateFaceBlinkSuspected({
      faceShortSidePx: 90,
      yawDeg: 5,
      leftEyeOpenScore: closedEar!.ear,
      rightEyeOpenScore: openEar!.ear,
      threshold: IOS_EAR_BLINK_THRESHOLD,
    }),
    true,
  );
  // 过小人脸 (<42px) 与大角度侧脸 (>45°) 严格不报闭眼
  assert.equal(
    evaluateFaceBlinkSuspected({
      faceShortSidePx: 38,
      yawDeg: 0,
      leftEyeOpenScore: 0.05,
      rightEyeOpenScore: 0.05,
      threshold: IOS_EAR_BLINK_THRESHOLD,
    }),
    false,
  );
  assert.equal(
    evaluateFaceBlinkSuspected({
      faceShortSidePx: 120,
      yawDeg: 52,
      leftEyeOpenScore: 0.05,
      rightEyeOpenScore: 0.05,
      threshold: IOS_EAR_BLINK_THRESHOLD,
    }),
    false,
  );
  // 25° < |yaw| <= 45° 仅评估近端眼（近端左眼睁开，远端右眼被遮挡得分低 -> 不误报）
  assert.equal(
    evaluateFaceBlinkSuspected({
      faceShortSidePx: 120,
      yawDeg: 32,
      leftEyeOpenScore: 0.85,
      rightEyeOpenScore: 0.1,
      nearEye: 'left',
      threshold: ANDROID_OPEN_PROB_BLINK_THRESHOLD,
    }),
    false,
  );

  // ⑤ 1x 中间双击人脸磁吸 & 跨帧追脸匹配 & 循环切脸索引
  const demoAssets = loadDemoAssets();
  const groupAsset = demoAssets.find((a) => a.id === 'demo-group-1')!;
  const groupDetection = getDemoFaceDetectionResult(groupAsset);
  assert.equal(groupDetection.faces.length, 3);
  assert.deepEqual(
    groupDetection.faces.map((f) => f.index),
    [1, 2, 3],
  );
  assert.equal(groupDetection.faces[1].blinkSuspected, true);

  // 400x300 视口中点击中间偏上脸（center=(0.515, 0.335) -> tap~(206, 100)）应磁吸到 #2 人脸
  const magnetized = findMagneticFaceAtTap({
    faces: groupDetection.faces,
    tapX: 206,
    tapY: 100,
    viewportW: 400,
    viewportH: 300,
    imageW: 1600,
    imageH: 1200,
  });
  assert.equal(magnetized?.index, 2);
  // 点下方空白处 (206, 260) 未落入任何 1.6x 外扩框 -> null
  assert.equal(
    findMagneticFaceAtTap({
      faces: groupDetection.faces,
      tapX: 206,
      tapY: 260,
      viewportW: 400,
      viewportH: 300,
      imageW: 1600,
      imageH: 1200,
    }),
    null,
  );

  const matched = matchFaceAcrossFrames({ x: 0.77, y: 0.36, boxWidth: 0.16 }, groupDetection.faces);
  assert.equal(matched?.index, 3);
  assert.equal(cycleFaceIndex(0, 3, -1), 2);
  assert.equal(cycleFaceIndex(2, 3, 1), 0);

  // ⑥ 预检测后台队列：并发严格 <= 2、切卡取消未启动旧任务、LRU 命中 0ms
  const queue = new FaceDetectionLruQueue({ maxConcurrency: 2, maxCacheEntries: 4 });
  let running = 0;
  let peakRunning = 0;
  const startedIds: string[] = [];
  const mkJob = (assetId: string, priority: number, delayMs = 20) => ({
    assetId,
    priority,
    run: async () => {
      startedIds.push(assetId);
      running += 1;
      peakRunning = Math.max(peakRunning, running);
      await new Promise((r) => setTimeout(r, delayMs));
      running -= 1;
      return {
        assetId,
        imageWidth: 100,
        imageHeight: 100,
        faces: [],
        durationMs: delayMs,
      };
    },
  });

  // 窗口 1 排入 4 个任务（并发=2，前 2 个立即在飞，后 2 个在队列等待）
  queue.scheduleWindow([mkJob('a1', 0, 25), mkJob('a2', 1, 25), mkJob('stale-3', 2), mkJob('stale-4', 3)]);
  // 立即切卡，窗口 2 仅关心 b1（stale-3/stale-4 未启动应被取消）
  queue.scheduleWindow([mkJob('b1', 0, 10)]);
  await new Promise((r) => setTimeout(r, 80));

  assert.equal(peakRunning <= 2, true);
  assert.equal(startedIds.includes('stale-3'), false);
  assert.equal(startedIds.includes('stale-4'), false);
  assert.equal(queue.getCached('b1')?.assetId, 'b1');
});

test('PhotoCull P5b-①..④: 悬浮验脸胶囊三态与闭眼警示、多人巡检边缘切脸循环、追脸锁四态循环与跨帧追焦', () => {
  const demoAssets = loadDemoAssets();
  const groupAsset = demoAssets.find((a) => a.id === 'demo-group-1')!;
  const groupFaces = getDemoFaceDetectionResult(groupAsset).faces;
  const cam1Faces = getDemoFaceDetectionResult(demoAssets[0]).faces;
  const cam2Faces = getDemoFaceDetectionResult(demoAssets[1]).faces; // blinkSuspected = true

  // ① 0 人脸隐藏胶囊
  assert.deepEqual(
    resolveFaceInspectPillModel({ faces: [], inspectActive: false, activeFaceIndex: 0 }),
    {
      visible: false,
      mainLabel: '',
      hasBlinkWarning: false,
      showNextChevron: false,
      showCloseButton: false,
    },
  );

  // ② 1x 待检态：正常单人/闭眼单人/含闭眼多人
  assert.deepEqual(
    resolveFaceInspectPillModel({ faces: cam1Faces, inspectActive: false, activeFaceIndex: 0 }),
    {
      visible: true,
      mainLabel: '验脸',
      hasBlinkWarning: false,
      showNextChevron: false,
      showCloseButton: false,
    },
  );
  assert.deepEqual(
    resolveFaceInspectPillModel({ faces: cam2Faces, inspectActive: false, activeFaceIndex: 0 }),
    {
      visible: true,
      mainLabel: '疑似闭眼',
      hasBlinkWarning: true,
      showNextChevron: false,
      showCloseButton: false,
    },
  );
  assert.deepEqual(
    resolveFaceInspectPillModel({ faces: groupFaces, inspectActive: false, activeFaceIndex: 0 }),
    {
      visible: true,
      mainLabel: '3 · 疑似闭眼',
      hasBlinkWarning: true,
      showNextChevron: false,
      showCloseButton: false,
    },
  );

  // ③ 巡检放大态：多人从左到右逐脸切 + 闭眼脸显示「2/3 · 疑似闭眼」+ 左右边缘 26% 0ms 循环切脸
  assert.deepEqual(
    resolveFaceInspectPillModel({ faces: groupFaces, inspectActive: true, activeFaceIndex: 0 }),
    {
      visible: true,
      mainLabel: '1/3',
      hasBlinkWarning: false,
      showNextChevron: true,
      showCloseButton: true,
    },
  );
  const idxAfterRight = cycleFaceIndex(0, groupFaces.length, 1);
  assert.equal(idxAfterRight, 1);
  assert.deepEqual(
    resolveFaceInspectPillModel({
      faces: groupFaces,
      inspectActive: true,
      activeFaceIndex: idxAfterRight,
    }),
    {
      visible: true,
      mainLabel: '2/3 · 疑似闭眼',
      hasBlinkWarning: true,
      showNextChevron: true,
      showCloseButton: true,
    },
  );
  const idxWrapLeft = cycleFaceIndex(0, groupFaces.length, -1);
  assert.equal(idxWrapLeft, 2);

  // 多人脸巡检放大态下左右 26% 热区返回 step_face，退出至 1x 后自动恢复切上一张/下一张照片
  assert.deepEqual(
    evaluateEdgeTapNavigation({
      isTop: true,
      tapX: 370,
      viewportW: 400,
      currentScale: 2.9,
      isPinching: false,
      panMode: 0,
      canStepPrev: true,
      canStepNext: true,
      faceInspectActive: true,
      faceCount: groupFaces.length,
    }),
    { action: 'step_face', delta: 1, side: 'right' },
  );
  assert.deepEqual(
    evaluateEdgeTapNavigation({
      isTop: true,
      tapX: 370,
      viewportW: 400,
      currentScale: 1,
      isPinching: false,
      panMode: 0,
      canStepPrev: true,
      canStepNext: true,
      faceInspectActive: false,
      faceCount: groupFaces.length,
    }),
    { action: 'step', delta: 1, side: 'right' },
  );

  // ④ 顶栏 zoomLockPill 四态循环（关闭 -> 🙂 追脸锁 -> 2.4x -> 3.6x -> 关闭）与跨图追脸
  const step1 = cycleZoomLockMode('off', true);
  assert.equal(step1.mode, 'face_track');
  assert.equal(step1.label, '🙂 追脸锁');
  assert.equal(step1.zoomLocked, true);

  const step2 = cycleZoomLockMode(step1.mode, true);
  assert.equal(step2.mode, 'fixed_2_4');
  assert.equal(step2.zoomScale, 2.4);

  const step3 = cycleZoomLockMode(step2.mode, true);
  assert.equal(step3.mode, 'fixed_3_6');
  assert.equal(step3.zoomScale, 3.6);

  const step4 = cycleZoomLockMode(step3.mode, true);
  assert.equal(step4.mode, 'off');
  assert.equal(step4.zoomLocked, false);

  // 端侧检测不可用时自动跳过追脸锁直达 2.4x
  assert.equal(cycleZoomLockMode('off', false).mode, 'fixed_2_4');

  // 连拍跨帧追脸：上一张锁定中间人物 (x≈0.51, y≈0.32)，下一张合照中匹配到最接近人物 #2
  const trackedNext = matchFaceAcrossFrames({ x: 0.5, y: 0.33, boxWidth: 0.17 }, groupFaces);
  assert.equal(trackedNext?.index, 2);
});

test('NAS 相册参数互斥(防 120 报错)、sort_by 降级重试、根目录 id=0 兼容、混合空间缩略图路由与评分筛选', () => {
  // 1. album_id 与 passphrase 互斥：个人拥有者相册仅发 album_id；仅口令共享相册或显式回退时仅发 passphrase
  assert.deepEqual(
    buildSynologyAlbumBrowseKeyParams({ albumId: 18, albumPassphrase: 'shared_token' }),
    { album_id: '18' },
  );
  assert.deepEqual(
    buildSynologyAlbumBrowseKeyParams({
      albumId: 18,
      albumPassphrase: 'shared_token',
      preferPassphraseOnly: true,
    }),
    { passphrase: 'shared_token' },
  );
  assert.deepEqual(
    buildSynologyAlbumBrowseKeyParams({ albumPassphrase: 'shared_token' }),
    { passphrase: 'shared_token' },
  );
  assert.deepEqual(
    buildSynologyAlbumBrowseKeyParams({ albumId: 18 }),
    { album_id: '18' },
  );

  // 2. sort_by 降级重试判定：普通 120（如条件/共享相册拒绝 sort_by）允许降级；会话过期(105/106/107/119)与 additional/id_folder/both set 不降级
  assert.equal(
    shouldRetrySynologyBrowseWithoutSort({
      hasSortBy: true,
      errorCode: 120,
      errorName: 'sort_by',
      errorReason: 'unsupported',
    }),
    true,
  );
  assert.equal(
    shouldRetrySynologyBrowseWithoutSort({
      hasSortBy: true,
      errorCode: 119,
    }),
    false,
  );
  assert.equal(
    shouldRetrySynologyBrowseWithoutSort({
      hasSortBy: true,
      errorCode: 120,
      errorName: 'additional',
    }),
    false,
  );
  assert.equal(
    shouldRetrySynologyBrowseWithoutSort({
      hasSortBy: true,
      errorCode: 120,
      errorReason: 'id_folder required for non management user',
    }),
    false,
  );
  assert.equal(
    shouldRetrySynologyBrowseWithoutSort({
      hasSortBy: true,
      errorCode: 120,
      errorReason: 'album id and passphrase both set are not allowed.',
    }),
    false,
  );

  // 2.5 根目录 Browse.Folder 兼容：parentId=0 默认不传 id，空列表或失败时回退传 id='0'，会话过期不重试
  const rootParamsDefault = buildSynologyFolderListParams({
    api: 'SYNO.FotoTeam.Browse.Folder',
    version: '2',
    sid: 'SID_X',
    parentId: 0,
  });
  assert.equal('id' in rootParamsDefault, false);
  const rootParamsFallback = buildSynologyFolderListParams({
    api: 'SYNO.FotoTeam.Browse.Folder',
    version: '2',
    sid: 'SID_X',
    parentId: 0,
    forceRootIdZero: true,
  });
  assert.equal(rootParamsFallback.id, '0');
  assert.equal(
    shouldFallbackSynologyRootFolderList({ parentId: 0, success: true, listLength: 0 }),
    true,
  );
  assert.equal(
    shouldFallbackSynologyRootFolderList({
      parentId: 0,
      success: false,
      listLength: 0,
      errorCode: 119,
    }),
    false,
  );
  assert.equal(
    shouldFallbackSynologyRootFolderList({ parentId: 12, success: true, listLength: 0 }),
    false,
  );

  // 3. 个人空间相册混入共享空间照片（owner_user_id === 0）与自有照片（owner_user_id === 1026）
  const sharedThumb = buildSynologyThumbnailUrl({
    baseUrl: 'https://nas.example:5001',
    space: 'personal',
    itemId: 9001,
    cacheKey: '9001_1700000000',
    sid: 'SID_X',
    size: 'm',
    ownerUserId: 0,
    passphrase: 'shared_token',
  });
  assert.ok(sharedThumb.includes('api=SYNO.FotoTeam.Thumbnail'));
  assert.equal(sharedThumb.includes('passphrase='), false);

  const personalThumb = buildSynologyThumbnailUrl({
    baseUrl: 'https://nas.example:5001',
    space: 'personal',
    itemId: 9002,
    cacheKey: '9002_1700000001',
    sid: 'SID_X',
    size: 'm',
    ownerUserId: 1026,
    passphrase: 'shared_token',
  });
  assert.ok(personalThumb.includes('api=SYNO.Foto.Thumbnail'));
  assert.ok(personalThumb.includes('passphrase=shared_token'));

  const grouped = groupSynologyStemAssets(
    [
      {
        id: 9001,
        filename: 'IMG_0001.JPG',
        filesize: 1000,
        time: 1700000000,
        type: 'photo',
        thumbnailUri: sharedThumb,
        ownerUserId: 0,
        folderPath: '相册 · 小满',
      },
      {
        id: 9002,
        filename: 'IMG_0001.JPG',
        filesize: 2000,
        time: 1700000001,
        type: 'photo',
        thumbnailUri: personalThumb,
        ownerUserId: 1026,
        folderPath: '相册 · 小满',
      },
    ],
    { space: 'personal', enableStemGrouping: true },
  );
  assert.equal(grouped.length, 2);
  assert.ok(grouped.some((a) => a.id.startsWith('syno:shared:')));
  assert.ok(grouped.some((a) => a.id.startsWith('syno:personal:')));

  // 4. NAS filterNasAssetsByRating 对 screenshots / blindbox30 / nas_folder 主池计数一致性
  const pool: CullAsset[] = [
    ...grouped,
    {
      id: 'syno:personal:1:shot:9003',
      source: 'synology',
      mediaType: 'photo',
      filename: 'SCREENSHOT_1.PNG',
      uri: 'https://nas/9003',
      width: 1170,
      height: 2532,
      createdAt: 1700000002000,
      fileSize: 500,
      isScreenshot: true,
      rating: 0,
    },
  ];
  assert.equal(filterNasAssetsByRating(pool, 'unrated', {}, { scope: 'screenshots' }).length, 1);
  assert.equal(filterNasAssetsByRating(pool, 'unrated', {}, { scope: 'blindbox30', blindboxLimit: 2 }).length, 2);
  assert.equal(filterNasAssetsByRating(pool, 'unrated', {}, { scope: 'nas_folder' }).length, 3);
});

test('NAS 2FA Secure SignIn iOS URL Scheme 构造与跳出剪贴板快照自动 OTP 提交门禁', () => {
  // 1. iOS 直接通过独占 URL Scheme 拉起 com.synology.SecureSignIn（不再走快捷指令）
  assert.equal(SECURE_SIGNIN_IOS_BUNDLE_ID, 'com.synology.SecureSignIn');
  assert.equal(SECURE_SIGNIN_IOS_SCHEME, 'synology-securesignin');
  assert.equal(SECURE_SIGNIN_IOS_URL, 'synology-securesignin://');
  assert.equal(buildSecureSignInIosUrl(), 'synology-securesignin://');
  assert.equal(buildSecureSignInIosUrl().includes('shortcuts://'), false);

  // 2. 跳出前剪贴板已有旧 6 位码，切回时内容未变或数字相同 -> 绝不误触发自动提交
  assert.deepEqual(
    evaluateAutoClipboardOtp({
      baselineRaw: '123456',
      currentRaw: '123456',
    }),
    { otpCode: null, isNewOtp: false, shouldAutoSubmit: false },
  );
  assert.deepEqual(
    evaluateAutoClipboardOtp({
      baselineRaw: '123456',
      currentRaw: '验证码 123 456',
    }),
    { otpCode: '123456', isNewOtp: false, shouldAutoSubmit: false },
  );

  // 3. 跳出前是普通文本/空，切回后变成新复制的 6 位验证码（含空格/前缀）-> 自动识别并提交
  assert.deepEqual(
    evaluateAutoClipboardOtp({
      baselineRaw: '打开SecureSignIn',
      currentRaw: '648 841',
    }),
    { otpCode: '648841', isNewOtp: true, shouldAutoSubmit: true },
  );
  assert.deepEqual(
    evaluateAutoClipboardOtp({
      baselineRaw: null,
      currentRaw: '验证码：839201',
    }),
    { otpCode: '839201', isNewOtp: true, shouldAutoSubmit: true },
  );

  // 4. 已自动提交过的同一验证码或 authBusy 期间防重复重入
  assert.deepEqual(
    evaluateAutoClipboardOtp({
      baselineRaw: '',
      currentRaw: '839201',
      lastAutoSubmittedOtp: '839201',
    }),
    { otpCode: '839201', isNewOtp: false, shouldAutoSubmit: false },
  );
  assert.deepEqual(
    evaluateAutoClipboardOtp({
      baselineRaw: '',
      currentRaw: '839201',
      authBusy: true,
    }),
    { otpCode: '839201', isNewOtp: true, shouldAutoSubmit: false },
  );

  // 5. 剪贴板为 URL / magnet / 7 位数字不误触发
  assert.deepEqual(
    evaluateAutoClipboardOtp({
      baselineRaw: '',
      currentRaw: 'https://example.com/123456',
    }),
    { otpCode: null, isNewOtp: false, shouldAutoSubmit: false },
  );
  assert.deepEqual(
    evaluateAutoClipboardOtp({
      baselineRaw: '',
      currentRaw: '1234567',
    }),
    { otpCode: null, isNewOtp: false, shouldAutoSubmit: false },
  );
});

test('PhotoCull P6: 断点续审书签隔离/三级定位、最近范围置顶、lastSession 持久化、就地改星级与验脸追脸锁', async () => {
  // 1. scopeKey 严格按数据源 / 空间 / 目录 / 相册 / 预设 / 筛选 / 排序隔离
  const keyLocal = buildCullScopeBookmarkKey({
    source: 'local',
    scope: 'all',
    monthKey: null,
    sortOrder: 'newest',
  });
  const keyAlbumXiaoman = buildCullScopeBookmarkKey({
    source: 'synology',
    serverKey: 'qc:demo:andy',
    scope: 'nas_folder',
    nasSpace: 'personal',
    nasBrowseMode: 'album',
    nasAlbumId: 18,
    nasRatingFilter: 'unrated',
    sortOrder: 'newest',
  });
  const keyFolderTravel = buildCullScopeBookmarkKey({
    source: 'synology',
    serverKey: 'qc:demo:andy',
    scope: 'nas_folder',
    nasSpace: 'personal',
    nasBrowseMode: 'folder',
    nasFolderId: 42,
    nasFolderPath: '/2026/旅行/',
    nasRatingFilter: 'unrated',
    sortOrder: 'newest',
  });
  const keyPresetInbox = buildCullScopeBookmarkKey({
    source: 'synology',
    serverKey: 'qc:demo:andy',
    scope: 'nas_folder',
    nasSpace: 'shared',
    nasBrowseMode: 'folder',
    activePresetId: 'preset-a7m4',
    nasRatingFilter: 'unrated',
    sortOrder: 'newest',
  });
  assert.equal(keyLocal, 'local:all:all:newest');
  assert.notEqual(keyAlbumXiaoman, keyFolderTravel);
  assert.notEqual(keyFolderTravel, keyPresetInbox);
  assert.ok(keyFolderTravel.includes('folder:42:/2026/旅行:'));

  // 2. resolveResumeDeckIndex 三级定位：精确 ID -> newest/oldest 相邻顺延 -> 索引兜底
  const mkAsset = (id: string, createdAt: number): CullAsset => ({
    id,
    source: 'synology',
    mediaType: 'photo',
    filename: `${id}.JPG`,
    uri: `https://nas/${id}`,
    width: 1600,
    height: 1067,
    createdAt,
    fileSize: 1000,
    synologyItemIds: [Number(id.replace(/\D/g, '')) || 1],
    rating: 0,
  });
  const newestList = [mkAsset('a1', 500), mkAsset('a2', 400), mkAsset('a3', 300), mkAsset('a4', 200)];
  assert.equal(
    resolveResumeDeckIndex(
      newestList,
      {
        scopeKey: keyAlbumXiaoman,
        title: '小满',
        source: 'synology',
        anchorAssetId: 'a3',
        anchorCreatedAt: 300,
        currentIndex: 2,
        totalAtSave: 4,
        loadedOffset: 80,
        sessionSkippedIds: [],
        updatedAt: 100,
      },
      'newest',
    ),
    2,
  );
  // 若 a3(300) 已被提交过滤出未审池，按 newest 应顺延落在紧邻其后的 a4(200) -> index 2
  const afterCommitList = [mkAsset('a1', 500), mkAsset('a2', 400), mkAsset('a4', 200)];
  assert.equal(
    resolveResumeDeckIndex(
      afterCommitList,
      {
        scopeKey: keyAlbumXiaoman,
        title: '小满',
        source: 'synology',
        anchorAssetId: 'a3',
        anchorCreatedAt: 300,
        currentIndex: 2,
        totalAtSave: 4,
        loadedOffset: 80,
        sessionSkippedIds: [],
        updatedAt: 100,
      },
      'newest',
    ),
    2,
  );
  // 若全部时间戳已不可匹配，兜底钳制到最后一项
  assert.equal(
    resolveResumeDeckIndex(
      [mkAsset('x1', 900), mkAsset('x2', 800)],
      {
        scopeKey: keyAlbumXiaoman,
        title: '小满',
        source: 'synology',
        anchorAssetId: 'missing',
        anchorCreatedAt: 100,
        currentIndex: 10,
        totalAtSave: 12,
        loadedOffset: 80,
        sessionSkippedIds: [],
        updatedAt: 100,
      },
      'newest',
    ),
    1,
  );

  // 3. upsertResumeBookmark 容量淘汰 / removeResumeBookmark / upsertRecentNasScope / hydratePhotoCullStorage 往返
  let bookmarks: Record<string, ReturnType<typeof upsertResumeBookmark>[string]> = {};
  for (let i = 1; i <= 5; i += 1) {
    bookmarks = upsertResumeBookmark(
      bookmarks,
      {
        scopeKey: `k${i}`,
        title: `范围${i}`,
        source: 'synology',
        anchorAssetId: `a${i}`,
        anchorCreatedAt: i * 100,
        currentIndex: i,
        totalAtSave: 20,
        loadedOffset: 80,
        sessionSkippedIds: [`skip-${i}`],
        updatedAt: i * 10,
      },
      3,
    );
  }
  assert.deepEqual(Object.keys(bookmarks).sort(), ['k3', 'k4', 'k5']);
  bookmarks = removeResumeBookmark(bookmarks, 'k4');
  assert.deepEqual(Object.keys(bookmarks).sort(), ['k3', 'k5']);

  const recentScopes = upsertRecentNasScope(
    [
      {
        key: 'album:personal:18',
        label: '小满',
        space: 'personal',
        browseMode: 'album',
        album: { id: 18, name: '小满', itemCount: 55 },
        updatedAt: 10,
      },
    ],
    {
      key: 'folder:personal:/旅行',
      label: '旅行',
      space: 'personal',
      browseMode: 'folder',
      folder: { id: 7, path: '/旅行' },
      updatedAt: 20,
    },
  );
  assert.equal(recentScopes[0].key, 'folder:personal:/旅行');

  const backing = new Map<string, string>();
  const mockStorage: StorageLike = {
    getItem: async (k) => backing.get(k) ?? null,
    setItem: async (k, v) => {
      backing.set(k, v);
    },
    removeItem: async (k) => {
      backing.delete(k);
    },
  };
  await saveResumeBookmarksV1(mockStorage, bookmarks);
  await saveRecentNasScopesV1(mockStorage, recentScopes);
  await savePhotoCullPrefsV1(mockStorage, {
    gestureMode: 'four_way',
    sortOrder: 'newest',
    activePresetId: null,
    nasSpace: 'personal',
    lastSession: {
      source: 'synology',
      scope: 'nas_folder',
      monthKey: null,
      nasSpace: 'personal',
      nasBrowseMode: 'album',
      nasAlbum: { id: 18, name: '小满', itemCount: 55 },
      nasRatingFilter: 'unrated',
    },
  });
  assert.ok(backing.has(RESUME_BOOKMARKS_V1_KEY));
  assert.ok(backing.has(RECENT_NAS_SCOPES_V1_KEY));
  const hydratedP6 = await hydratePhotoCullStorage(mockStorage);
  assert.equal(hydratedP6.resumeBookmarks['k5']?.anchorAssetId, 'a5');
  assert.equal(hydratedP6.recentNasScopes.length, 2);
  assert.equal(hydratedP6.prefs.lastSession?.nasAlbum?.name, '小满');

  // 4. cullDeckReducer 新增动作：createInitialDeckState(initialIndex) / JUMP_TO_INDEX / UPDATE_PENDING_STAR + UNDO / REMOVE_DELETED_ASSETS
  const deckAssets = [mkAsset('d1', 4), mkAsset('d2', 3), mkAsset('d3', 2), mkAsset('d4', 1)];
  let s = createInitialDeckState(deckAssets, {}, {}, ['d1'], 2);
  assert.equal(s.currentIndex, 2);
  assert.deepEqual(s.sessionSkippedIds, ['d1']);

  s = cullDeckReducer(s, { type: 'DECIDE_CURRENT', decision: 'trash', now: 500 }); // d3 标 1★ 淘汰，index -> 3
  assert.equal(s.pendingMutations['d3']?.starRating, 1);

  s = cullDeckReducer(s, { type: 'UPDATE_PENDING_STAR', assetId: 'd3', starRating: 4, now: 501 });
  assert.equal(s.pendingMutations['d3']?.starRating, 4);
  assert.equal(s.pendingMutations['d3']?.decision, 'favorite');
  assert.equal(formatCompactUndoAction(s.history.at(-1)!), '改标 4★ 优选');
  assert.equal(formatLastActionLabel(s.history.at(-1)!), '改标 4★ 优选 · d3.JPG');

  // UNDO 必须准确将 d3 还原回原来的 1★ 淘汰
  s = cullDeckReducer(s, { type: 'UNDO' });
  assert.equal(s.pendingMutations['d3']?.starRating, 1);

  // JUMP_TO_INDEX 回到首张
  s = cullDeckReducer(s, { type: 'JUMP_TO_INDEX', index: 0 });
  assert.equal(s.currentIndex, 0);

  // REMOVE_DELETED_ASSETS 物理删除当前位置之前的项后自动前移补偿游标
  let shiftDeck = createInitialDeckState(deckAssets, {}, {}, [], 2); // 当前停在 d3 (index=2)
  shiftDeck = cullDeckReducer(shiftDeck, {
    type: 'REMOVE_DELETED_ASSETS',
    removedIds: ['d1'],
  });
  assert.equal(shiftDeck.assets[shiftDeck.currentIndex]?.id, 'd3');
  assert.equal(shiftDeck.currentIndex, 1);

  // 5. resolveFaceInspectPillModel 透出 faceTrackLocked 状态
  const demoFaces = getDemoFaceDetectionResult(loadDemoAssets()[0]).faces;
  assert.equal(
    resolveFaceInspectPillModel({
      faces: demoFaces,
      inspectActive: true,
      activeFaceIndex: 0,
      faceTrackLocked: true,
    }).faceTrackLocked,
    true,
  );
});

test('faceIndexPolicy rejects failed or zero-dimension results and discards stale v1 cache', () => {
  assert.equal(FACE_INDEX_SCHEMA_VERSION, 2);

  assert.equal(
    sanitizeFaceResultForPersistence(
      { assetId: 'syno:1', imageWidth: 0, imageHeight: 1280, faces: [], durationMs: 12, precision: 'full' },
      '1:853x1280:100',
      1000,
    ),
    null,
  );
  assert.equal(
    sanitizeFaceResultForPersistence(
      { assetId: 'syno:2', imageWidth: 853, imageHeight: 0, faces: [], durationMs: 12, precision: 'full' },
      '1:853x1280:100',
      1000,
    ),
    null,
  );
  assert.equal(
    sanitizeFaceResultForPersistence(
      {
        assetId: 'syno:3',
        imageWidth: 853,
        imageHeight: 1280,
        faces: [],
        durationMs: 12,
        precision: 'full',
        failed: true,
      },
      '1:853x1280:100',
      1000,
    ),
    null,
  );

  const staleV1Payload = JSON.stringify({
    version: 1,
    updatedAt: 1000,
    entries: {
      'syno:stale': {
        assetId: 'syno:stale',
        fingerprint: '1:853x1280:100',
        imageWidth: 853,
        imageHeight: 1280,
        faces: [],
        durationMs: 18,
        updatedAt: 1000,
      },
    },
  });
  assert.deepEqual(parseAndPrunePersistedFaceIndex(staleV1Payload, { nowMs: 2000 }), {
    entries: {},
    corrupt: true,
    prunedCount: 0,
  });
});

test('BUG-RATE-1: buildSynologyFilteredItemParams uses folder=[id], blocks album, and validates ratings', () => {
  // Timeline list_with_filter
  const timelineParams = buildSynologyFilteredItemParams({
    api: 'SYNO.Foto.Browse.Item',
    version: '2',
    sid: 'sid-1',
    mode: 'list',
    browseMode: 'timeline',
    ratingValues: [3, 1, 2, 1, 9, -1],
    sortOrder: 'oldest',
    offset: 40,
    limit: 200,
  });
  assert.deepEqual(timelineParams, {
    api: 'SYNO.Foto.Browse.Item',
    version: '2',
    method: 'list_with_filter',
    rating: '[1,2,3]',
    _sid: 'sid-1',
    offset: '40',
    limit: '200',
    additional: '["resolution","rating","thumbnail"]',
    sort_by: 'takentime',
    sort_direction: 'asc',
  });

  // Folder count_with_filter uses folder=[id] array (NOT folder_id)
  const folderCount = buildSynologyFilteredItemParams({
    api: 'SYNO.Foto.Browse.Item',
    version: '2',
    sid: 'sid-1',
    mode: 'count',
    browseMode: 'folder',
    folderId: 3807,
    ratingValues: [0],
  });
  assert.deepEqual(folderCount, {
    api: 'SYNO.Foto.Browse.Item',
    version: '2',
    method: 'count_with_filter',
    rating: '[0]',
    folder: '[3807]',
    _sid: 'sid-1',
  });
  assert.equal('folder_id' in folderCount!, false);

  // Album mode MUST strictly refuse list_with_filter / count_with_filter (P6 verified out-of-album leak)
  assert.equal(
    buildSynologyFilteredItemParams({
      api: 'SYNO.Foto.Browse.Item',
      version: '2',
      sid: 'sid-1',
      mode: 'list',
      browseMode: 'album',
      ratingValues: [1, 2, 3, 4, 5],
    }),
    null,
  );
  assert.equal(
    buildSynologyFilteredItemParams({
      api: 'SYNO.Foto.Browse.Item',
      version: '2',
      sid: 'sid-1',
      mode: 'count',
      browseMode: 'album',
      ratingValues: [1],
    }),
    null,
  );

  // Fallback error code helper
  assert.equal(shouldFallbackFromSynologyRatingFilter(103), true);
  assert.equal(shouldFallbackFromSynologyRatingFilter(104), true);
  assert.equal(shouldFallbackFromSynologyRatingFilter(120), true);
  assert.equal(shouldFallbackFromSynologyRatingFilter(105), false);
  assert.equal(shouldFallbackFromSynologyRatingFilter(119), false);
});

test('BUG-RATE-3 & BUG-RATE-4: star_2 split from star_3 and pendingMutations scoped per album/folder', () => {
  const makeSynoAsset = (id: number, rating: number, folderId?: number) => ({
    id: `syno:personal:${id}`,
    source: 'synology' as const,
    mediaType: 'photo' as const,
    filename: `IMG_${id}.JPG`,
    uri: `https://example.com/${id}.jpg`,
    width: 1000,
    height: 1000,
    createdAt: 1000 + id,
    fileSize: 1000,
    rating,
    folderId,
  });
  const a2 = makeSynoAsset(2, 2, 10);
  const a3 = makeSynoAsset(3, 3, 10);
  const pendingOtherAlbum = {
    assetId: 'syno:personal:90',
    asset: { ...makeSynoAsset(90, 0), uri: '' },
    decision: 'keep' as const,
    starRating: 4,
    createdAt: 9000,
    space: 'personal' as const,
    albumId: 99,
  };
  const pendingSameAlbum = {
    assetId: 'syno:personal:49',
    asset: { ...makeSynoAsset(49, 0), uri: '' },
    decision: 'favorite' as const,
    starRating: 5,
    createdAt: 9100,
    space: 'personal' as const,
    albumId: 49,
  };
  const legacyPendingNoScope = {
    assetId: 'syno:personal:77',
    asset: { ...makeSynoAsset(77, 0), uri: '' },
    decision: 'trash' as const,
    starRating: 1,
    createdAt: 9200,
  };

  const entries = buildAllAnnotatedEntries({
    source: 'synology',
    loadedAssets: [a2, a3],
    reviewedIds: {},
    pendingMutations: {
      [pendingOtherAlbum.assetId]: pendingOtherAlbum,
      [pendingSameAlbum.assetId]: pendingSameAlbum,
      [legacyPendingNoScope.assetId]: legacyPendingNoScope,
    },
    scopePendingFilter: (pending) =>
      matchesPendingScopeFilter(pending, {
        space: 'personal',
        browseMode: 'album',
        albumId: 49,
      }),
  });

  // Only loaded assets + matching albumId=49 draft appear (no cross-album or unscoped legacy leak)
  assert.deepEqual(
    entries.map((e) => e.assetId),
    ['syno:personal:49', 'syno:personal:3', 'syno:personal:2'],
  );
  const counts = computeAnnotatedTabCounts(entries);
  assert.equal(counts.star_2, 1);
  assert.equal(counts.star_3, 1);
  assert.equal(counts.star_5, 1);
  assert.equal(counts.star_4, 0);
  assert.equal(counts.star_1, 0);
  assert.equal(
    matchesAnnotatedReviewFilter(entries.find((e) => e.assetId === 'syno:personal:2')!, 'star_3'),
    false,
  );
  assert.equal(
    matchesAnnotatedReviewFilter(entries.find((e) => e.assetId === 'syno:personal:2')!, 'star_2'),
    true,
  );

  // Timeline of same space allows unscoped legacy draft
  assert.equal(
    matchesPendingScopeFilter(
      { ...legacyPendingNoScope, assetId: 'syno:personal:77' },
      { space: 'personal', browseMode: 'timeline' },
    ),
    true,
  );
  assert.equal(
    matchesPendingScopeFilter(
      { ...legacyPendingNoScope, assetId: 'syno:personal:77' },
      { space: 'shared', browseMode: 'timeline' },
    ),
    false,
  );
});

test('Synology FileStation error codes, shared login exception classifier, folder breadcrumbs, and download empty-state CTA', () => {
  assert.match(mapSynologyError(105, 'fs'), /File Station/);
  assert.match(mapSynologyError(408, 'fs'), /不存在/);
  assert.match(mapSynologyError(414, 'fs'), /已存在/);
  assert.match(mapSynologyError(418, 'fs'), /非法字符/);
  assert.match(mapSynologyError(1100, 'fs'), /创建群晖文件夹失败/);
  assert.match(mapSynologyError(1101, 'fs'), /层级过深/);
  assert.match(mapSynologyError(400, 'auth'), /账号或密码错误/);

  const makeNamedErr = (name: string, message: string, extra?: Record<string, unknown>) =>
    Object.assign(new Error(message), { name, ...extra });

  const untrusted = classifySynologyLoginException(
    makeNamedErr('SynologyTlsUntrustedError', '自签名证书待确认'),
    { connectionMode: 'direct', host: '192.168.1.10', account: 'alice', scheme: 'https' },
  );
  assert.equal(untrusted.kind, 'tls_untrusted');

  const otpReq = classifySynologyLoginException(
    makeNamedErr('SynologyTwoFactorRequiredError', '需要 6 位动态码'),
    { connectionMode: 'quickconnect', host: 'nas.quickconnect.cn', account: 'alice', scheme: 'https' },
  );
  assert.equal(otpReq.kind, 'two_factor_required');

  const otpBad = classifySynologyLoginException(
    makeNamedErr('SynologyOtpInvalidError', '动态码错误'),
    { connectionMode: 'direct', host: '192.168.1.10', account: 'alice', scheme: 'https' },
  );
  assert.equal(otpBad.kind, 'otp_invalid');

  const badCreds = classifySynologyLoginException(
    makeNamedErr('SynologyApiError', '账号或密码错误（400）', { code: 400 }),
    { connectionMode: 'direct', host: '192.168.1.10', account: 'alice', scheme: 'https' },
  );
  assert.equal(badCreds.kind, 'invalid_credentials');

  const netSuspicious = classifySynologyLoginException(
    makeNamedErr('SynologyNetworkError', '连接超时', {
      diagnosticDetail: '目标：https://alice:5001 · 诊断：TIMEOUT',
      canSwitchToHttp: true,
    }),
    { connectionMode: 'direct', host: 'alice', account: 'alice', scheme: 'https' },
  );
  assert.equal(netSuspicious.kind, 'network_or_other');
  if (netSuspicious.kind === 'network_or_other') {
    assert.match(netSuspicious.modalMessage, /与账号相同/);
    assert.equal(netSuspicious.bannerMessage, '连接超时');
    assert.equal(netSuspicious.canSwitchToHttp, true);
    assert.match(netSuspicious.diagnosticDetail ?? '', /TIMEOUT/);
  }

  const genericHttpsErr = classifySynologyLoginException(
    new Error('A TLS error caused the secure connection to fail'),
    { connectionMode: 'direct', host: '192.168.1.10', account: 'alice', scheme: 'https' },
  );
  assert.equal(genericHttpsErr.kind, 'network_or_other');
  if (genericHttpsErr.kind === 'network_or_other') {
    assert.equal(genericHttpsErr.canSwitchToHttp, true);
  }

  // Breadcrumbs navigation model
  const crumbs = buildNasFolderBreadcrumbs(['/video', '/video/movies']);
  assert.deepEqual(crumbs, [
    { label: '共享根目录', path: '', depth: 0 },
    { label: 'video', path: '/video', depth: 1 },
    { label: 'movies', path: '/video/movies', depth: 2 },
  ]);

  // Empty state CTA resolution
  const filteredEmpty = resolveDownloadEmptyStateMeta({
    mode: 'nas',
    connected: true,
    filter: 'seeding',
    filterLabel: '做种中',
    totalTaskCount: 4,
  });
  assert.equal(filteredEmpty.actionKind, 'reset_filter');
  assert.equal(filteredEmpty.actionLabel, '切回全部任务');

  const disconnectedEmpty = resolveDownloadEmptyStateMeta({
    mode: 'nas',
    connected: false,
    filter: 'all',
    totalTaskCount: 0,
  });
  assert.equal(disconnectedEmpty.actionKind, 'open_login');

  const connectedZeroTasks = resolveDownloadEmptyStateMeta({
    mode: 'nas',
    connected: true,
    filter: 'all',
    totalTaskCount: 0,
  });
  assert.equal(connectedZeroTasks.actionKind, 'open_add');
});
