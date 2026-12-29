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
  getDefaultCenterFocusPoint,
  resolveMicrophoneRecordingPolicy,
} from '../src/lib/camera-flash/cameraHelpers.ts';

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
