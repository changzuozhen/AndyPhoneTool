import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildGestureGuideContentModel,
  resolveInitialGuideTab,
} from '../src/lib/photo-cull/gestureGuideModel.ts';
import {
  clampZoomPan,
  computeFittedImageSize,
  evaluateEdgeTapNavigation,
  evaluateManualZoomCarryOver,
  extractNormalizedZoomAnchor,
  MAX_ZOOM,
  MIN_ZOOM,
  resolveManualAnchorTransform,
  shouldFailDoubleTapOnTouchDown,
  type ComparableAssetMeta,
} from '../src/lib/photo-cull/zoomMath.ts';

function mkAsset(overrides: Partial<ComparableAssetMeta> = {}): ComparableAssetMeta {
  return {
    id: 'mock-asset-1',
    mediaType: 'photo',
    width: 4000,
    height: 3000,
    fileSize: 4_000_000,
    createdAt: 1_700_000_000_000,
    ...overrides,
  };
}

test('shouldFailDoubleTapOnTouchDown fails on 26% edges in 1x, face inspect, and manual zoom while preserving center 48%', () => {
  const W = 400;
  const scales = [1, 1.02, 2.0, 2.5, 4.2];
  const faceStates = [
    { faceInspectActive: false, faceCount: 0 },
    { faceInspectActive: true, faceCount: 0 },
    { faceInspectActive: true, faceCount: 1 },
    { faceInspectActive: true, faceCount: 3 },
  ];

  for (const currentScale of scales) {
    for (const faceState of faceStates) {
      for (const edgeX of [0, 20, 103.9, 296.1, 380, 400]) {
        assert.equal(
          shouldFailDoubleTapOnTouchDown({
            isTop: true,
            tapX: edgeX,
            viewportW: W,
            currentScale,
            isPinching: false,
            panMode: 0,
            ...faceState,
          }),
          true,
          `expected edge fail at x=${edgeX}, scale=${currentScale}, face=${JSON.stringify(faceState)}`,
        );
      }

      for (const centerX of [104, 200, 296]) {
        assert.equal(
          shouldFailDoubleTapOnTouchDown({
            isTop: true,
            tapX: centerX,
            viewportW: W,
            currentScale,
            isPinching: false,
            panMode: 0,
            ...faceState,
          }),
          false,
          `expected center preserve at x=${centerX}, scale=${currentScale}, face=${JSON.stringify(faceState)}`,
        );
      }
    }
  }

  // Guard conditions stay false even on edge
  assert.equal(
    shouldFailDoubleTapOnTouchDown({
      isTop: false,
      tapX: 20,
      viewportW: W,
      currentScale: 2.5,
      isPinching: false,
      panMode: 0,
    }),
    false,
  );
  assert.equal(
    shouldFailDoubleTapOnTouchDown({
      isTop: true,
      tapX: 20,
      viewportW: W,
      currentScale: 2.5,
      isPinching: true,
      panMode: 0,
    }),
    false,
  );
  assert.equal(
    shouldFailDoubleTapOnTouchDown({
      isTop: true,
      tapX: 20,
      viewportW: W,
      currentScale: 2.5,
      isPinching: false,
      panMode: 1,
    }),
    false,
  );
  assert.equal(
    shouldFailDoubleTapOnTouchDown({
      isTop: true,
      tapX: 20,
      viewportW: 0,
      currentScale: 2.5,
      isPinching: false,
      panMode: 0,
    }),
    false,
  );
});

test('evaluateEdgeTapNavigation steps full-height edges under manual zoom and preserves multi-face upper/lower split', () => {
  const W = 400;
  const H = 800;

  for (const tapY of [60, 399, 400, 740]) {
    assert.deepEqual(
      evaluateEdgeTapNavigation({
        isTop: true,
        tapX: 30,
        tapY,
        viewportW: W,
        viewportH: H,
        currentScale: 2.8,
        isPinching: false,
        panMode: 0,
        canStepPrev: true,
        canStepNext: true,
        faceInspectActive: false,
        faceCount: 0,
      }),
      { action: 'step', delta: -1, side: 'left' },
    );
    assert.deepEqual(
      evaluateEdgeTapNavigation({
        isTop: true,
        tapX: 370,
        tapY,
        viewportW: W,
        viewportH: H,
        currentScale: 2.8,
        isPinching: false,
        panMode: 0,
        canStepPrev: false,
        canStepNext: false,
        faceInspectActive: false,
        faceCount: 0,
      }),
      { action: 'boundary', side: 'right' },
    );
  }

  // Boundary on left
  assert.deepEqual(
    evaluateEdgeTapNavigation({
      isTop: true,
      tapX: 30,
      tapY: 200,
      viewportW: W,
      viewportH: H,
      currentScale: 3.2,
      isPinching: false,
      panMode: 0,
      canStepPrev: false,
      canStepNext: true,
    }),
    { action: 'boundary', side: 'left' },
  );

  // Center zone remains ignored
  assert.deepEqual(
    evaluateEdgeTapNavigation({
      isTop: true,
      tapX: 200,
      tapY: 200,
      viewportW: W,
      viewportH: H,
      currentScale: 3.2,
      isPinching: false,
      panMode: 0,
      canStepPrev: true,
      canStepNext: true,
    }),
    { action: 'ignore' },
  );

  // Multi-face inspect split remains intact
  assert.deepEqual(
    evaluateEdgeTapNavigation({
      isTop: true,
      tapX: 30,
      tapY: 200,
      viewportW: W,
      viewportH: H,
      currentScale: 3.0,
      isPinching: false,
      panMode: 0,
      canStepPrev: true,
      canStepNext: true,
      faceInspectActive: true,
      faceCount: 2,
    }),
    { action: 'step_face', delta: -1, side: 'left' },
  );
  assert.deepEqual(
    evaluateEdgeTapNavigation({
      isTop: true,
      tapX: 370,
      tapY: 600,
      viewportW: W,
      viewportH: H,
      currentScale: 3.0,
      isPinching: false,
      panMode: 0,
      canStepPrev: true,
      canStepNext: true,
      faceInspectActive: true,
      faceCount: 2,
    }),
    { action: 'step', delta: 1, side: 'right' },
  );
});

test('extractNormalizedZoomAnchor and resolveManualAnchorTransform preserve focus across resize and resolution changes', () => {
  // Near 1x resets to centered MIN_ZOOM
  assert.deepEqual(
    extractNormalizedZoomAnchor({
      scale: 1.02,
      panX: 80,
      panY: -40,
      viewportW: 390,
      viewportH: 520,
      imageW: 4000,
      imageH: 3000,
    }),
    { scale: MIN_ZOOM, focusX: 0.5, focusY: 0.5 },
  );

  // Clamps scale to MAX_ZOOM and focus to [0, 1]
  const clampedExtreme = extractNormalizedZoomAnchor({
    scale: 9,
    panX: 99999,
    panY: -99999,
    viewportW: 390,
    viewportH: 520,
    imageW: 4000,
    imageH: 3000,
  });
  assert.equal(clampedExtreme.scale, MAX_ZOOM);
  assert.equal(clampedExtreme.focusX, 0);
  assert.equal(clampedExtreme.focusY, 1);

  // Exact round-trip on same viewport & image
  const srcViewport = { w: 390, h: 520 };
  const srcImage = { w: 4000, h: 3000 };
  const targetScale = 2.6;
  const originalPan = { x: 112, y: -48 };
  const anchor = extractNormalizedZoomAnchor({
    scale: targetScale,
    panX: originalPan.x,
    panY: originalPan.y,
    viewportW: srcViewport.w,
    viewportH: srcViewport.h,
    imageW: srcImage.w,
    imageH: srcImage.h,
  });

  const roundTrip = resolveManualAnchorTransform({
    anchor,
    viewportW: srcViewport.w,
    viewportH: srcViewport.h,
    imageW: srcImage.w,
    imageH: srcImage.h,
  });
  assert.ok(Math.abs(roundTrip.scale - targetScale) < 1e-9);
  assert.ok(Math.abs(roundTrip.panX - originalPan.x) < 1e-6);
  assert.ok(Math.abs(roundTrip.panY - originalPan.y) < 1e-6);

  // Same normalized focus preserved when image resolution & viewport size change (same aspect ratio)
  const dstViewport = { w: 780, h: 1040 };
  const dstImage = { w: 6000, h: 4500 };
  const resized = resolveManualAnchorTransform({
    anchor,
    viewportW: dstViewport.w,
    viewportH: dstViewport.h,
    imageW: dstImage.w,
    imageH: dstImage.h,
  });
  const dstFit = computeFittedImageSize(dstViewport.w, dstViewport.h, dstImage.w, dstImage.h);
  const reExtracted = extractNormalizedZoomAnchor({
    scale: resized.scale,
    panX: resized.panX,
    panY: resized.panY,
    viewportW: dstViewport.w,
    viewportH: dstViewport.h,
    imageW: dstImage.w,
    imageH: dstImage.h,
  });
  assert.ok(dstFit.fitW > 0 && dstFit.fitH > 0);
  assert.ok(Math.abs(reExtracted.focusX - anchor.focusX) < 1e-6);
  assert.ok(Math.abs(reExtracted.focusY - anchor.focusY) < 1e-6);

  // overrideScale respected and pan clamped within image bounds
  const overridden = resolveManualAnchorTransform({
    anchor,
    viewportW: dstViewport.w,
    viewportH: dstViewport.h,
    imageW: dstImage.w,
    imageH: dstImage.h,
    overrideScale: 3.4,
  });
  assert.equal(overridden.scale, 3.4);
  const clampedCheck = clampZoomPan(
    overridden.panX,
    overridden.panY,
    overridden.scale,
    dstViewport.w,
    dstViewport.h,
    dstImage.w,
    dstImage.h,
  );
  assert.deepEqual(
    { panX: overridden.panX, panY: overridden.panY },
    clampedCheck,
  );
});

test('evaluateManualZoomCarryOver covers all reasons and time-windowed filesize thresholds', () => {
  const baseSrc = mkAsset({
    id: 'src-1',
    width: 4000,
    height: 3000,
    fileSize: 4_000_000,
    createdAt: 1_700_000_000_000,
  });
  const baseAnchor = {
    scale: 2.4,
    focusX: 0.42,
    focusY: 0.38,
    sourceAsset: baseSrc,
  };

  // not_zoomed
  assert.deepEqual(
    evaluateManualZoomCarryOver({ anchor: null, nextAsset: mkAsset() }),
    { shouldCarryOver: false, reason: 'not_zoomed' },
  );
  assert.deepEqual(
    evaluateManualZoomCarryOver({ anchor: { ...baseAnchor, scale: 1.05 }, nextAsset: mkAsset() }),
    { shouldCarryOver: false, reason: 'not_zoomed' },
  );
  assert.deepEqual(
    evaluateManualZoomCarryOver({ anchor: baseAnchor, nextAsset: null }),
    { shouldCarryOver: false, reason: 'not_zoomed' },
  );

  // explicit_lock overrides video/orientation/size mismatches
  assert.deepEqual(
    evaluateManualZoomCarryOver({
      anchor: baseAnchor,
      nextAsset: mkAsset({ id: 'vid-1', mediaType: 'video', width: 1080, height: 1920, fileSize: 80_000_000 }),
      zoomLocked: true,
    }),
    { shouldCarryOver: true, reason: 'explicit_lock' },
  );

  // video_asset (either next or source)
  assert.deepEqual(
    evaluateManualZoomCarryOver({
      anchor: baseAnchor,
      nextAsset: mkAsset({ id: 'vid-2', mediaType: 'video' }),
    }),
    { shouldCarryOver: false, reason: 'video_asset' },
  );
  assert.deepEqual(
    evaluateManualZoomCarryOver({
      anchor: { ...baseAnchor, sourceAsset: mkAsset({ id: 'vid-src', mediaType: 'video' }) },
      nextAsset: mkAsset({ id: 'photo-next', mediaType: 'photo' }),
    }),
    { shouldCarryOver: false, reason: 'video_asset' },
  );

  // Missing sourceAsset defaults to carry over
  assert.deepEqual(
    evaluateManualZoomCarryOver({
      anchor: { scale: 2.2, focusX: 0.3, focusY: 0.4 },
      nextAsset: mkAsset({ id: 'photo-2' }),
    }),
    { shouldCarryOver: true, reason: 'similar_size_and_frame' },
  );

  // same_burst overrides orientation/size divergence
  assert.deepEqual(
    evaluateManualZoomCarryOver({
      anchor: {
        ...baseAnchor,
        sourceAsset: mkAsset({ id: 'b-1', burstGroupId: 'burst-42', fileSize: 2_000_000 }),
      },
      nextAsset: mkAsset({ id: 'b-2', burstGroupId: 'burst-42', fileSize: 9_000_000, width: 3000, height: 4000 }),
    }),
    { shouldCarryOver: true, reason: 'same_burst' },
  );

  // orientation_mismatch
  assert.deepEqual(
    evaluateManualZoomCarryOver({
      anchor: baseAnchor,
      nextAsset: mkAsset({ id: 'portrait-1', width: 3000, height: 4000 }),
    }),
    { shouldCarryOver: false, reason: 'orientation_mismatch' },
  );

  // aspect_mismatch (same orientation, log ratio > 0.2)
  assert.deepEqual(
    evaluateManualZoomCarryOver({
      anchor: baseAnchor,
      nextAsset: mkAsset({ id: 'pano-1', width: 6000, height: 3000 }),
    }),
    { shouldCarryOver: false, reason: 'aspect_mismatch' },
  );

  // filesize_diverged with dtMs <= 90_000 (allowed up to 2.35x)
  assert.deepEqual(
    evaluateManualZoomCarryOver({
      anchor: baseAnchor,
      nextAsset: mkAsset({
        id: 'near-ok',
        fileSize: 9_200_000, // 2.30x <= 2.35x
        createdAt: baseSrc.createdAt + 60_000,
      }),
    }),
    { shouldCarryOver: true, reason: 'similar_size_and_frame' },
  );
  assert.deepEqual(
    evaluateManualZoomCarryOver({
      anchor: baseAnchor,
      nextAsset: mkAsset({
        id: 'near-fail',
        fileSize: 9_600_000, // 2.40x > 2.35x
        createdAt: baseSrc.createdAt + 60_000,
      }),
    }),
    { shouldCarryOver: false, reason: 'filesize_diverged' },
  );

  // filesize_diverged with dtMs > 90_000 or missing createdAt (allowed up to 1.8x)
  assert.deepEqual(
    evaluateManualZoomCarryOver({
      anchor: baseAnchor,
      nextAsset: mkAsset({
        id: 'far-ok',
        fileSize: 7_000_000, // 1.75x <= 1.8x
        createdAt: baseSrc.createdAt + 120_000,
      }),
    }),
    { shouldCarryOver: true, reason: 'similar_size_and_frame' },
  );
  assert.deepEqual(
    evaluateManualZoomCarryOver({
      anchor: baseAnchor,
      nextAsset: mkAsset({
        id: 'far-fail',
        fileSize: 7_400_000, // 1.85x > 1.8x
        createdAt: baseSrc.createdAt + 120_000,
      }),
    }),
    { shouldCarryOver: false, reason: 'filesize_diverged' },
  );
  assert.deepEqual(
    evaluateManualZoomCarryOver({
      anchor: baseAnchor,
      nextAsset: mkAsset({
        id: 'no-time-fail',
        fileSize: 7_400_000, // 1.85x > 1.8x
        createdAt: 0,
      }),
    }),
    { shouldCarryOver: false, reason: 'filesize_diverged' },
  );
});

test('gestureGuideModel supports manual_zoom tab selection and Chinese copy', () => {
  assert.equal(resolveInitialGuideTab(true, true), 'face_inspect');
  assert.equal(resolveInitialGuideTab(false, true), 'manual_zoom');
  assert.equal(resolveInitialGuideTab(false, false), 'deck_1x');

  const modelNas = buildGestureGuideContentModel({
    tab: 'manual_zoom',
    gestureMode: 'four_way',
    isNasMode: true,
  });
  assert.equal(modelNas.activeTab, 'manual_zoom');
  assert.equal(modelNas.edgeRatioPercent, 26);
  assert.equal(modelNas.centerRatioPercent, 48);
  assert.equal(modelNas.splitYPercent, 50);
  assert.equal(
    modelNas.headline,
    '手动放大同位对比：整边贴边 0ms 切前后张',
  );
  assert.match(modelNas.summary, /26%/);
  assert.match(modelNas.summary, /自动还原 1x/);
  assert.deepEqual(modelNas.edgeZones, [
    {
      id: 'full_left',
      title: '上一张',
      subtitle: '整边贴边 · 同位保持',
      tone: 'photo',
    },
    {
      id: 'full_right',
      title: '下一张',
      subtitle: '整边贴边 · 同位保持',
      tone: 'photo',
    },
  ]);
  assert.equal(modelNas.centerTips.length, 3);
  assert.ok(modelNas.centerTips.some((t) => t.title.includes('48%')));
  assert.ok(modelNas.centerTips.some((t) => t.title.includes('相似体积')));
  assert.ok(modelNas.centerTips.some((t) => t.title.includes('同位锁')));
  assert.ok(modelNas.centerTips.some((t) => t.detail.includes('1★')));

  const modelLocal = buildGestureGuideContentModel({
    tab: 'manual_zoom',
    gestureMode: 'phoom_up',
    isNasMode: false,
  });
  assert.ok(modelLocal.centerTips.some((t) => t.detail.includes('待删')));
});
