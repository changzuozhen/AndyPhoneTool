import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildPreviewFocusMargins,
  canSwitchCameraOrCaptureMode,
  clampFocusPoint,
  classifyCaptureError,
  computeNextAutofocusTrigger,
  computeNextPinchZoom,
  FOCUS_EDGE_PADDING,
  formatCaptureSuccessLabel,
  formatFocusStatusLabel,
  formatRecordingDuration,
  formatZoomBadgeLabel,
  getDefaultCenterFocusPoint,
  isZoomModified,
  resolveMicrophoneRecordingPolicy,
} from '../src/lib/camera-flash/cameraHelpers.ts';
import { saveCaptureToLibraryWithAdapter } from '../src/lib/camera-flash/mediaLibrarySaver.ts';

test('CameraFlash: 录像计时 MM:SS 格式化处理负数、小数、整分与超过 60 分钟', () => {
  assert.equal(formatRecordingDuration(0), '00:00');
  assert.equal(formatRecordingDuration(-8), '00:00');
  assert.equal(formatRecordingDuration(Number.NaN), '00:00');
  assert.equal(formatRecordingDuration(5.9), '00:05');
  assert.equal(formatRecordingDuration(60), '01:00');
  assert.equal(formatRecordingDuration(125), '02:05');
  assert.equal(formatRecordingDuration(3661), '61:01');
});

test('CameraFlash: 点按对焦坐标钳制在安全取景框内并计算归一化坐标', () => {
  const bounds = { width: 400, height: 800 };
  const margins = buildPreviewFocusMargins(false, 90, 260);
  assert.deepEqual(margins, {
    top: 102,
    bottom: 272,
    left: FOCUS_EDGE_PADDING,
    right: FOCUS_EDGE_PADDING,
  });

  // 左上角越界应钳制到 (left=44, top=102)
  const topLeft = clampFocusPoint(5, 10, bounds, margins);
  assert.ok(topLeft);
  assert.equal(topLeft.x, 44);
  assert.equal(topLeft.y, 102);
  assert.equal(topLeft.normalizedX, 0.11);
  assert.equal(topLeft.normalizedY, 0.1275);

  // 右下角被底部面板遮挡区域应钳制到 (400-44=356, 800-272=528)
  const bottomRight = clampFocusPoint(398, 790, bounds, margins);
  assert.ok(bottomRight);
  assert.equal(bottomRight.x, 356);
  assert.equal(bottomRight.y, 528);
  assert.equal(bottomRight.normalizedX, 0.89);
  assert.equal(bottomRight.normalizedY, 0.66);

  // 化妆镜补光框内预览已独立裁切，四周采用均匀边距
  const mirrorMargins = buildPreviewFocusMargins(true, 90, 260);
  assert.deepEqual(mirrorMargins, {
    top: FOCUS_EDGE_PADDING,
    bottom: FOCUS_EDGE_PADDING,
    left: FOCUS_EDGE_PADDING,
    right: FOCUS_EDGE_PADDING,
  });

  // 当边距总和超出尺寸时回退居中且不崩溃
  const tiny = clampFocusPoint(10, 10, { width: 50, height: 60 }, {
    top: 40,
    bottom: 40,
    left: 40,
    right: 40,
  });
  assert.deepEqual(tiny, { x: 25, y: 30, normalizedX: 0.5, normalizedY: 0.5 });

  // 非法尺寸或 NaN 返回 null
  assert.equal(clampFocusPoint(100, 100, { width: 0, height: 500 }), null);
  assert.equal(clampFocusPoint(Number.NaN, 100, bounds), null);

  // 默认中心对焦点落在可用取景区域中点
  const center = getDefaultCenterFocusPoint(bounds, margins);
  assert.ok(center);
  assert.equal(center.x, 200);
  assert.equal(center.y, 315); // 102 + (800 - 102 - 272) / 2 = 315
});

test('CameraFlash: 自动对焦脉冲状态转换保证连续点击仍可重触发原生对焦', () => {
  assert.deepEqual(computeNextAutofocusTrigger('off'), {
    immediate: 'on',
    needsRetriggerDelay: false,
  });
  assert.deepEqual(computeNextAutofocusTrigger('on'), {
    immediate: 'off',
    needsRetriggerDelay: true,
  });
  assert.equal(formatFocusStatusLabel('auto'), '自动对焦');
  assert.equal(formatFocusStatusLabel('focusing'), '正在对焦…');
  assert.equal(formatFocusStatusLabel('locked'), '已对焦');
});

test('CameraFlash: 录像麦克风权限与静音策略矩阵', () => {
  // 1. 已授权且未手动静音 -> 有声录像
  assert.deepEqual(
    resolveMicrophoneRecordingPolicy({ granted: true, canAskAgain: true }, false),
    {
      mute: false,
      shouldRequestPermission: false,
      needsSettingsRedirect: false,
      audioState: 'enabled',
      statusNote: null,
    },
  );

  // 2. 已授权但用户主动静音 -> 手动静音
  const userMuted = resolveMicrophoneRecordingPolicy(
    { granted: true, canAskAgain: true },
    true,
  );
  assert.equal(userMuted.mute, true);
  assert.equal(userMuted.audioState, 'muted_by_user');
  assert.equal(userMuted.needsSettingsRedirect, false);

  // 3. 尚未询问 -> 静音兜底并标记可请求权限
  const undetermined = resolveMicrophoneRecordingPolicy(
    { granted: false, canAskAgain: true },
    false,
  );
  assert.equal(undetermined.mute, true);
  assert.equal(undetermined.shouldRequestPermission, true);
  assert.equal(undetermined.needsSettingsRedirect, false);

  // 4. 永久拒绝 -> 静音兜底并提示跳转系统设置
  const deniedForever = resolveMicrophoneRecordingPolicy(
    { granted: false, canAskAgain: false },
    false,
  );
  assert.equal(deniedForever.mute, true);
  assert.equal(deniedForever.shouldRequestPermission, false);
  assert.equal(deniedForever.needsSettingsRedirect, true);
});

test('CameraFlash: 录像/拍照期间禁止切换镜头或拍摄模式，缩放与反馈文案准确', () => {
  assert.equal(
    canSwitchCameraOrCaptureMode({ isRecording: false, isCapturingPhoto: false }),
    true,
  );
  assert.equal(
    canSwitchCameraOrCaptureMode({ isRecording: true, isCapturingPhoto: false }),
    false,
  );
  assert.equal(
    canSwitchCameraOrCaptureMode({ isRecording: false, isCapturingPhoto: true }),
    false,
  );

  assert.equal(computeNextPinchZoom(0, 1), 0);
  assert.equal(computeNextPinchZoom(0.95, 4), 1);
  assert.equal(computeNextPinchZoom(0.05, 0.1), 0);

  assert.equal(formatCaptureSuccessLabel('photo'), '照片已保存到系统相册');
  assert.equal(
    formatCaptureSuccessLabel('video', 14, false),
    '视频已保存到相册 (00:14)',
  );
  assert.equal(
    formatCaptureSuccessLabel('video', 75, true),
    '静音视频已保存到相册 (01:15)',
  );

  assert.match(
    classifyCaptureError(new Error('Simulator not supported'), '录像失败'),
    /模拟器/,
  );
  assert.match(
    classifyCaptureError(new Error('Missing RECORD_AUDIO permission'), '录像失败'),
    /权限/,
  );
  assert.equal(classifyCaptureError(null, '拍照失败'), '拍照失败');
});

test('CameraFlash: 变焦胶囊文案在默认态显示 1.0×，缩放后提示点击复位', () => {
  assert.equal(isZoomModified(0), false);
  assert.equal(isZoomModified(-0.2), false);
  assert.equal(isZoomModified(Number.NaN), false);
  assert.equal(isZoomModified(0.004), false);
  assert.equal(isZoomModified(0.01), true);
  assert.equal(isZoomModified(0.45), true);
  assert.equal(isZoomModified(1), true);

  assert.equal(formatZoomBadgeLabel(0), '1.0×');
  assert.equal(formatZoomBadgeLabel(-0.5), '1.0×');
  assert.equal(formatZoomBadgeLabel(Number.POSITIVE_INFINITY), '1.0×');
  assert.equal(formatZoomBadgeLabel(0.004), '1.0×');
  assert.equal(formatZoomBadgeLabel(0.01), '+1% · 点此复位');
  assert.equal(formatZoomBadgeLabel(0.35), '+35% · 点此复位');
  assert.equal(formatZoomBadgeLabel(1.5), '+100% · 点此复位');
});

test('CameraFlash: 相册保存适配器完整覆盖 Web/已授权/二次请求/拒绝/异常分支', async () => {
  // 1. Web 端直接返回不支持
  let called = false;
  const webRes = await saveCaptureToLibraryWithAdapter('file:///a.jpg', {
    platformOs: 'web',
    getPermissionsAsync: async () => {
      called = true;
      return { granted: true, canAskAgain: true };
    },
    requestPermissionsAsync: async () => ({ granted: true, canAskAgain: true }),
    createAsset: async () => ({ id: 'should-not-happen' }),
    classifyError: classifyCaptureError,
  });
  assert.equal(webRes.ok, false);
  if (!webRes.ok) {
    assert.equal(webRes.reason, 'web_unsupported');
  }
  assert.equal(called, false);

  // 2. 已有写入权限 -> 直接保存，不再重复弹请求
  let requestCount = 0;
  let createdUri = '';
  const grantedRes = await saveCaptureToLibraryWithAdapter('file:///photo1.jpg', {
    platformOs: 'ios',
    getPermissionsAsync: async () => ({ granted: true, canAskAgain: true }),
    requestPermissionsAsync: async () => {
      requestCount += 1;
      return { granted: true, canAskAgain: true };
    },
    createAsset: async (uri) => {
      createdUri = uri;
      return { id: 'asset-001' };
    },
    classifyError: classifyCaptureError,
  });
  assert.deepEqual(grantedRes, { ok: true, assetId: 'asset-001' });
  assert.equal(requestCount, 0);
  assert.equal(createdUri, 'file:///photo1.jpg');

  // 3. 未授权且可再次请求 -> 用户同意后保存成功
  requestCount = 0;
  const requestedOkRes = await saveCaptureToLibraryWithAdapter('file:///video1.mp4', {
    platformOs: 'android',
    getPermissionsAsync: async () => ({ granted: false, canAskAgain: true }),
    requestPermissionsAsync: async () => {
      requestCount += 1;
      return { granted: true, canAskAgain: true };
    },
    createAsset: async () => ({ id: 'asset-002' }),
    classifyError: classifyCaptureError,
  });
  assert.deepEqual(requestedOkRes, { ok: true, assetId: 'asset-002' });
  assert.equal(requestCount, 1);

  // 4. 未授权且可再次请求 -> 用户拒绝，返回可重试提示
  const requestedDeniedRes = await saveCaptureToLibraryWithAdapter('file:///photo2.jpg', {
    platformOs: 'ios',
    getPermissionsAsync: async () => ({ granted: false, canAskAgain: true }),
    requestPermissionsAsync: async () => ({ granted: false, canAskAgain: true }),
    createAsset: async () => ({ id: 'nope' }),
    classifyError: classifyCaptureError,
  });
  assert.equal(requestedDeniedRes.ok, false);
  if (!requestedDeniedRes.ok) {
    assert.equal(requestedDeniedRes.reason, 'permission_denied');
    assert.equal(requestedDeniedRes.canAskAgain, true);
    assert.match(requestedDeniedRes.message, /重试并允许/);
  }

  // 5. 永久拒绝 -> 不再调用 requestPermissionsAsync，提示前往系统设置
  requestCount = 0;
  const foreverDeniedRes = await saveCaptureToLibraryWithAdapter('file:///photo3.jpg', {
    platformOs: 'ios',
    getPermissionsAsync: async () => ({ granted: false, canAskAgain: false }),
    requestPermissionsAsync: async () => {
      requestCount += 1;
      return { granted: true, canAskAgain: true };
    },
    createAsset: async () => ({ id: 'nope' }),
    classifyError: classifyCaptureError,
  });
  assert.equal(requestCount, 0);
  assert.equal(foreverDeniedRes.ok, false);
  if (!foreverDeniedRes.ok) {
    assert.equal(foreverDeniedRes.reason, 'permission_denied');
    assert.equal(foreverDeniedRes.canAskAgain, false);
    assert.match(foreverDeniedRes.message, /系统设置/);
  }

  // 6. 保存过程抛错 -> 经 classifyError 转为可读提示
  const errorRes = await saveCaptureToLibraryWithAdapter('file:///photo4.jpg', {
    platformOs: 'ios',
    getPermissionsAsync: async () => ({ granted: true, canAskAgain: true }),
    requestPermissionsAsync: async () => ({ granted: true, canAskAgain: true }),
    createAsset: async () => {
      throw new Error('Asset permission denied');
    },
    classifyError: classifyCaptureError,
  });
  assert.equal(errorRes.ok, false);
  if (!errorRes.ok) {
    assert.equal(errorRes.reason, 'error');
    assert.match(errorRes.message, /权限/);
  }
});
