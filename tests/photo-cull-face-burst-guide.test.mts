import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildCullKeyboardShortcutsModel,
  buildGestureGuideContentModel,
  hasSeenDeckGestureGuide,
  hasSeenFaceInspectGuide,
  markDeckGestureGuideSeen,
  markFaceInspectGuideSeen,
  PHOTO_CULL_DECK_GUIDE_SEEN_V1_KEY,
  PHOTO_CULL_FACE_GUIDE_SEEN_V1_KEY,
  resolveInitialGuideTab,
  shouldAutoShowFaceInspectGuide,
  type MinimalKeyValueStorage,
} from '../src/lib/photo-cull/gestureGuideModel.ts';
import {
  evaluateEdgeTapNavigation,
  FACE_INSPECT_EDGE_SPLIT_Y_RATIO,
  resolveFaceInspectEdgeBand,
  shouldFailDoubleTapOnTouchDown,
} from '../src/lib/photo-cull/zoomMath.ts';

function createMemoryStorage(initial?: Record<string, string>): MinimalKeyValueStorage {
  const map = new Map<string, string>(Object.entries(initial ?? {}));
  return {
    async getItem(key: string) {
      return map.has(key) ? (map.get(key) ?? null) : null;
    },
    async setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

test('resolveFaceInspectEdgeBand splits upper and lower bands at 50% with safe fallback', () => {
  assert.equal(FACE_INSPECT_EDGE_SPLIT_Y_RATIO, 0.5);
  assert.equal(resolveFaceInspectEdgeBand(undefined, 800), 'upper');
  assert.equal(resolveFaceInspectEdgeBand(300, undefined), 'upper');
  assert.equal(resolveFaceInspectEdgeBand(300, 0), 'upper');
  assert.equal(resolveFaceInspectEdgeBand(300, -100), 'upper');
  assert.equal(resolveFaceInspectEdgeBand(Number.NaN, 800), 'upper');
  assert.equal(resolveFaceInspectEdgeBand(0, 800), 'upper');
  assert.equal(resolveFaceInspectEdgeBand(399.9, 800), 'upper');
  assert.equal(resolveFaceInspectEdgeBand(400, 800), 'lower');
  assert.equal(resolveFaceInspectEdgeBand(650, 800), 'lower');
});

test('single-face inspect uses full-height edges for 0ms photo stepping and preserves center double-tap', () => {
  const W = 400;
  const H = 800;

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
      tapX: 360,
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
  // Non-face-inspect 2.5x manual zoom also fails doubleTap on edges for 0ms photo stepping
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
  // Face inspect with faceCount 0 also fails doubleTap on edges for 0ms photo stepping
  assert.equal(
    shouldFailDoubleTapOnTouchDown({
      isTop: true,
      tapX: 40,
      viewportW: W,
      currentScale: 2.5,
      isPinching: false,
      panMode: 0,
      faceInspectActive: true,
      faceCount: 0,
    }),
    true,
  );
  // Pinching / non-top / active pan still preserve normal double-tap arbitration
  assert.equal(
    shouldFailDoubleTapOnTouchDown({
      isTop: true,
      tapX: 40,
      viewportW: W,
      currentScale: 2.5,
      isPinching: true,
      panMode: 0,
      faceInspectActive: true,
      faceCount: 0,
    }),
    false,
  );

  // Upper half & lower half both step photo when faceCount <= 1
  for (const tapY of [120, 400, 680]) {
    assert.deepEqual(
      evaluateEdgeTapNavigation({
        isTop: true,
        tapX: 40,
        tapY,
        viewportW: W,
        viewportH: H,
        currentScale: 2.8,
        isPinching: false,
        panMode: 0,
        canStepPrev: true,
        canStepNext: true,
        faceInspectActive: true,
        faceCount: 1,
      }),
      { action: 'step', delta: -1, side: 'left' },
    );
    assert.deepEqual(
      evaluateEdgeTapNavigation({
        isTop: true,
        tapX: 360,
        tapY,
        viewportW: W,
        viewportH: H,
        currentScale: 2.8,
        isPinching: false,
        panMode: 0,
        canStepPrev: false,
        canStepNext: false,
        faceInspectActive: true,
        faceCount: 1,
      }),
      { action: 'boundary', side: 'right' },
    );
  }

  // faceCount = 0 while faceInspectActive also steps photo across both bands
  assert.deepEqual(
    evaluateEdgeTapNavigation({
      isTop: true,
      tapX: 360,
      tapY: 100,
      viewportW: W,
      viewportH: H,
      currentScale: 2.8,
      isPinching: false,
      panMode: 0,
      canStepPrev: true,
      canStepNext: true,
      faceInspectActive: true,
      faceCount: 0,
    }),
    { action: 'step', delta: 1, side: 'right' },
  );

  // Center zone ignored even in face inspect mode
  assert.deepEqual(
    evaluateEdgeTapNavigation({
      isTop: true,
      tapX: 200,
      tapY: 200,
      viewportW: W,
      viewportH: H,
      currentScale: 2.8,
      isPinching: false,
      panMode: 0,
      canStepPrev: true,
      canStepNext: true,
      faceInspectActive: true,
      faceCount: 1,
    }),
    { action: 'ignore' },
  );
});

test('multi-face inspect splits upper-half step_face vs lower-half photo step and boundary', () => {
  const W = 400;
  const H = 800;

  // Upper half -> step_face regardless of canStepPrev / canStepNext
  assert.deepEqual(
    evaluateEdgeTapNavigation({
      isTop: true,
      tapX: 40,
      tapY: 160,
      viewportW: W,
      viewportH: H,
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
      tapY: 399,
      viewportW: W,
      viewportH: H,
      currentScale: 3.1,
      isPinching: false,
      panMode: 0,
      canStepPrev: false,
      canStepNext: false,
      faceInspectActive: true,
      faceCount: 2,
    }),
    { action: 'step_face', delta: 1, side: 'right' },
  );

  // Missing tapY/viewportH defaults to upper -> step_face
  assert.deepEqual(
    evaluateEdgeTapNavigation({
      isTop: true,
      tapX: 40,
      viewportW: W,
      currentScale: 3.1,
      isPinching: false,
      panMode: 0,
      canStepPrev: true,
      canStepNext: true,
      faceInspectActive: true,
      faceCount: 2,
    }),
    { action: 'step_face', delta: -1, side: 'left' },
  );

  // Lower half -> step photo or boundary
  assert.deepEqual(
    evaluateEdgeTapNavigation({
      isTop: true,
      tapX: 40,
      tapY: 400,
      viewportW: W,
      viewportH: H,
      currentScale: 3.1,
      isPinching: false,
      panMode: 0,
      canStepPrev: true,
      canStepNext: false,
      faceInspectActive: true,
      faceCount: 3,
    }),
    { action: 'step', delta: -1, side: 'left' },
  );
  assert.deepEqual(
    evaluateEdgeTapNavigation({
      isTop: true,
      tapX: 40,
      tapY: 640,
      viewportW: W,
      viewportH: H,
      currentScale: 3.1,
      isPinching: false,
      panMode: 0,
      canStepPrev: false,
      canStepNext: true,
      faceInspectActive: true,
      faceCount: 3,
    }),
    { action: 'boundary', side: 'left' },
  );
  assert.deepEqual(
    evaluateEdgeTapNavigation({
      isTop: true,
      tapX: 360,
      tapY: 700,
      viewportW: W,
      viewportH: H,
      currentScale: 3.1,
      isPinching: false,
      panMode: 0,
      canStepPrev: true,
      canStepNext: true,
      faceInspectActive: true,
      faceCount: 3,
    }),
    { action: 'step', delta: 1, side: 'right' },
  );
  assert.deepEqual(
    evaluateEdgeTapNavigation({
      isTop: true,
      tapX: 360,
      tapY: 700,
      viewportW: W,
      viewportH: H,
      currentScale: 3.1,
      isPinching: false,
      panMode: 0,
      canStepPrev: true,
      canStepNext: false,
      faceInspectActive: true,
      faceCount: 3,
    }),
    { action: 'boundary', side: 'right' },
  );

  // Manual zoom without faceInspectActive supports full-height 0ms photo stepping on edges
  assert.deepEqual(
    evaluateEdgeTapNavigation({
      isTop: true,
      tapX: 360,
      tapY: 700,
      viewportW: W,
      viewportH: H,
      currentScale: 2.5,
      isPinching: false,
      panMode: 0,
      canStepPrev: true,
      canStepNext: true,
      faceInspectActive: false,
      faceCount: 3,
    }),
    { action: 'step', delta: 1, side: 'right' },
  );
});

test('gestureGuideModel builds mode-aware Chinese guide copy and layout ratios', () => {
  assert.equal(resolveInitialGuideTab(true), 'face_inspect');
  assert.equal(resolveInitialGuideTab(false, true), 'manual_zoom');
  assert.equal(resolveInitialGuideTab(false), 'deck_1x');

  const multiFace = buildGestureGuideContentModel({
    tab: 'face_inspect',
    gestureMode: 'four_way',
    isNasMode: true,
    faceCount: 3,
  });
  assert.equal(multiFace.activeTab, 'face_inspect');
  assert.equal(multiFace.edgeRatioPercent, 26);
  assert.equal(multiFace.centerRatioPercent, 48);
  assert.equal(multiFace.splitYPercent, 50);
  assert.deepEqual(
    multiFace.edgeZones.map((z) => ({ id: z.id, tone: z.tone })),
    [
      { id: 'upper_left', tone: 'face' },
      { id: 'upper_right', tone: 'face' },
      { id: 'lower_left', tone: 'photo' },
      { id: 'lower_right', tone: 'photo' },
    ],
  );
  assert.match(multiFace.summary, /上半/);
  assert.match(multiFace.summary, /下半/);
  assert.ok(multiFace.centerTips.some((t) => t.title.includes('追脸锁')));
  assert.ok(multiFace.centerTips.some((t) => t.detail.includes('1★')));

  const singleFace = buildGestureGuideContentModel({
    tab: 'face_inspect',
    gestureMode: 'phoom_up',
    isNasMode: false,
    faceCount: 1,
  });
  assert.equal(singleFace.edgeZones.length, 4);
  assert.ok(singleFace.edgeZones.every((z) => z.tone === 'photo'));
  assert.match(singleFace.headline, /单人脸/);
  assert.match(singleFace.summary, /追脸锁/);
  assert.ok(singleFace.centerTips.some((t) => t.detail.includes('待删')));

  const deckFourWayLocal = buildGestureGuideContentModel({
    tab: 'deck_1x',
    gestureMode: 'four_way',
    isNasMode: false,
  });
  assert.equal(deckFourWayLocal.activeTab, 'deck_1x');
  assert.deepEqual(
    deckFourWayLocal.edgeZones.map((z) => z.id),
    ['full_left', 'full_right'],
  );
  assert.match(deckFourWayLocal.summary, /四向/);
  assert.match(deckFourWayLocal.summary, /待删暂存池/);
  assert.match(deckFourWayLocal.summary, /最近删除/);
  assert.match(deckFourWayLocal.summary, /保留/);
  assert.match(deckFourWayLocal.summary, /精选/);

  const deckFourWayNas = buildGestureGuideContentModel({
    tab: 'deck_1x',
    gestureMode: 'four_way',
    isNasMode: true,
  });
  assert.match(deckFourWayNas.summary, /1★ 淘汰/);
  assert.match(deckFourWayNas.summary, /3★ 入库/);
  assert.match(deckFourWayNas.summary, /4★ 优选/);
  assert.match(deckFourWayNas.summary, /5★ 精选/);
  assert.match(deckFourWayNas.summary, /绝不直接物理删除原片/);

  const deckPhoomNas = buildGestureGuideContentModel({
    tab: 'deck_1x',
    gestureMode: 'phoom_up',
    isNasMode: true,
  });
  assert.match(deckPhoomNas.summary, /Phoom/);
  assert.match(deckPhoomNas.summary, /1★ 淘汰/);
  assert.ok(deckPhoomNas.centerTips.some((t) => t.title.includes('追脸锁')));
});

test('buildCullKeyboardShortcutsModel adapts to gestureMode, isNasMode, and scope', async () => {
  const deckFourWayNas = buildCullKeyboardShortcutsModel({
    gestureMode: 'four_way',
    isNasMode: true,
    scope: 'deck',
  });
  assert.equal(deckFourWayNas.scope, 'deck');
  assert.ok(deckFourWayNas.items.some((i) => i.keys === '←' && i.action.includes('1★ 淘汰')));
  assert.ok(deckFourWayNas.items.some((i) => i.keys === '→' && i.action.includes('3★ 入库')));
  assert.ok(deckFourWayNas.items.some((i) => i.keys === '↑' && i.action.includes('5★ 精选')));
  assert.ok(deckFourWayNas.items.some((i) => i.keys === 'Z'));
  assert.ok(deckFourWayNas.items.some((i) => i.keys === '?'));

  const deckPhoomLocal = buildCullKeyboardShortcutsModel({
    gestureMode: 'phoom_up',
    isNasMode: false,
    scope: 'deck',
  });
  assert.ok(deckPhoomLocal.items.some((i) => i.keys === '↑' && i.action.includes('待删暂存池')));
  assert.ok(deckPhoomLocal.items.some((i) => i.keys === '← / →'));

  const auditNas = buildCullKeyboardShortcutsModel({
    gestureMode: 'four_way',
    isNasMode: true,
    scope: 'audit',
  });
  assert.equal(auditNas.scope, 'audit');
  assert.ok(auditNas.items.some((i) => i.keys === '4' && i.action.includes('4★ 优选')));
  assert.ok(auditNas.items.some((i) => i.keys === '0' && i.action.includes('0★')));

  const auditLocal = buildCullKeyboardShortcutsModel({
    gestureMode: 'four_way',
    isNasMode: false,
    scope: 'audit',
  });
  assert.equal(auditLocal.items.some((i) => i.keys === '4'), false);
  assert.ok(auditLocal.items.some((i) => i.keys === '0' && i.action.includes('未审')));

  const compareLocal = buildCullKeyboardShortcutsModel({
    gestureMode: 'four_way',
    isNasMode: false,
    scope: 'compare',
  });
  assert.equal(compareLocal.scope, 'compare');
  assert.ok(compareLocal.items.some((i) => i.keys === 'Shift + ← / →'));
  assert.ok(compareLocal.items.some((i) => i.keys === 'F' && i.action.includes('误报')));

  const deckGuideStorage = createMemoryStorage();
  assert.equal(await hasSeenDeckGestureGuide(deckGuideStorage), false);
  await markDeckGestureGuideSeen(deckGuideStorage);
  assert.equal(await deckGuideStorage.getItem(PHOTO_CULL_DECK_GUIDE_SEEN_V1_KEY), '1');
  assert.equal(await hasSeenDeckGestureGuide(deckGuideStorage), true);
});

test('gestureGuideModel persistence and auto-show transitions', async () => {
  const storage = createMemoryStorage();
  assert.equal(await hasSeenFaceInspectGuide(storage), false);

  await markFaceInspectGuideSeen(storage);
  assert.equal(await storage.getItem(PHOTO_CULL_FACE_GUIDE_SEEN_V1_KEY), '1');
  assert.equal(await hasSeenFaceInspectGuide(storage), true);

  const legacyTrueStorage = createMemoryStorage({
    [PHOTO_CULL_FACE_GUIDE_SEEN_V1_KEY]: 'true',
  });
  assert.equal(await hasSeenFaceInspectGuide(legacyTrueStorage), true);

  const throwingStorage: MinimalKeyValueStorage = {
    async getItem() {
      throw new Error('read failed');
    },
    async setItem() {
      throw new Error('write failed');
    },
  };
  assert.equal(await hasSeenFaceInspectGuide(throwingStorage), false);
  await assert.doesNotReject(() => markFaceInspectGuideSeen(throwingStorage));

  assert.equal(
    shouldAutoShowFaceInspectGuide({
      faceInspectActive: true,
      wasFaceInspectActive: false,
      hasSeenGuide: false,
      guideHydrated: true,
    }),
    true,
  );
  assert.equal(
    shouldAutoShowFaceInspectGuide({
      faceInspectActive: true,
      wasFaceInspectActive: false,
      hasSeenGuide: false,
      guideHydrated: false,
    }),
    false,
  );
  assert.equal(
    shouldAutoShowFaceInspectGuide({
      faceInspectActive: true,
      wasFaceInspectActive: false,
      hasSeenGuide: true,
      guideHydrated: true,
    }),
    false,
  );
  assert.equal(
    shouldAutoShowFaceInspectGuide({
      faceInspectActive: true,
      wasFaceInspectActive: true,
      hasSeenGuide: false,
      guideHydrated: true,
    }),
    false,
  );
  assert.equal(
    shouldAutoShowFaceInspectGuide({
      faceInspectActive: false,
      wasFaceInspectActive: false,
      hasSeenGuide: false,
      guideHydrated: true,
    }),
    false,
  );
});

test('single-face inspect with confirmSingleFaceUpper hints on upper edge tap and steps on lower edge', () => {
  const W = 400;
  const H = 800;

  assert.deepEqual(
    evaluateEdgeTapNavigation({
      isTop: true,
      tapX: 40,
      tapY: 200,
      viewportW: W,
      viewportH: H,
      currentScale: 3.2,
      isPinching: false,
      panMode: 0,
      canStepPrev: true,
      canStepNext: true,
      faceInspectActive: true,
      faceCount: 1,
      confirmSingleFaceUpper: true,
    }),
    { action: 'single_face_hint', delta: -1, side: 'left' },
  );

  assert.deepEqual(
    evaluateEdgeTapNavigation({
      isTop: true,
      tapX: 360,
      tapY: 180,
      viewportW: W,
      viewportH: H,
      currentScale: 3.2,
      isPinching: false,
      panMode: 0,
      canStepPrev: true,
      canStepNext: true,
      faceInspectActive: true,
      faceCount: 1,
      confirmSingleFaceUpper: true,
    }),
    { action: 'single_face_hint', delta: 1, side: 'right' },
  );

  // Lower band still steps photo immediately even when confirmSingleFaceUpper is enabled
  assert.deepEqual(
    evaluateEdgeTapNavigation({
      isTop: true,
      tapX: 360,
      tapY: 600,
      viewportW: W,
      viewportH: H,
      currentScale: 3.2,
      isPinching: false,
      panMode: 0,
      canStepPrev: true,
      canStepNext: true,
      faceInspectActive: true,
      faceCount: 1,
      confirmSingleFaceUpper: true,
    }),
    { action: 'step', delta: 1, side: 'right' },
  );

  // Multi-face inspect upper band still steps faces normally
  assert.deepEqual(
    evaluateEdgeTapNavigation({
      isTop: true,
      tapX: 360,
      tapY: 200,
      viewportW: W,
      viewportH: H,
      currentScale: 3.2,
      isPinching: false,
      panMode: 0,
      canStepPrev: true,
      canStepNext: true,
      faceInspectActive: true,
      faceCount: 2,
      confirmSingleFaceUpper: true,
    }),
    { action: 'step_face', delta: 1, side: 'right' },
  );
});

test('floating FaceInspectFloatingPill stays outside floatingHudLayer and guards same-card refresh', async () => {
  const { readFileSync } = await import('node:fs');
  const source = readFileSync(new URL('../src/app/tools/photo-cull.tsx', import.meta.url), 'utf8');

  const hudOpenIdx = source.indexOf('styles.floatingHudLayer, hudAnimatedStyle');
  const hudCloseIdx = source.indexOf('          </Animated.View>\n\n          {/* 验脸悬浮胶囊', hudOpenIdx);
  assert.ok(hudOpenIdx > 0, 'floatingHudLayer block should exist');
  assert.ok(hudCloseIdx > hudOpenIdx, 'floatingHudLayer should close before floating FaceInspectFloatingPill');

  const hudInner = source.slice(hudOpenIdx, hudCloseIdx);
  assert.equal(
    hudInner.includes('<FaceInspectFloatingPill'),
    false,
    'floating FaceInspectFloatingPill must not be nested inside floatingHudLayer (would fade out on zoom > 1.05x)',
  );

  const minimapIdx = source.indexOf('styles.floatingMinimapWrap', hudCloseIdx);
  assert.ok(minimapIdx > hudCloseIdx, 'floatingMinimapWrap should follow after HUD layer');
  const betweenHudAndMinimap = source.slice(hudCloseIdx, minimapIdx);
  assert.ok(
    betweenHudAndMinimap.includes('<FaceInspectFloatingPill'),
    'floating FaceInspectFloatingPill should be mounted as a sibling outside floatingHudLayer',
  );
  assert.ok(
    betweenHudAndMinimap.includes('faceInspectState.active || hudVisible || hudEvading'),
    'floating FaceInspectFloatingPill must stay visible while inspecting or zooming',
  );
  assert.ok(
    source.includes('prevFaceInspectAssetIdRef.current !== currentDeckAssetId'),
    'face inspect reset effect should distinguish card changes from same-card detection refreshes',
  );
});
