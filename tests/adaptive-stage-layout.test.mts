import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BOTTOM_DOCK_HEIGHT,
  BOTTOM_ISLAND_MAX_WIDTH,
  computeAdaptiveStageLayout,
  computeZoomMinimapPlacement,
  DOCK_RIGHT_RAIL_MIN_WIDTH,
  DOCK_RIGHT_RAIL_RATIO,
  FILMSTRIP_BOTTOM_MIN_SLACK_Y,
  FILMSTRIP_LEFT_MIN_SLACK_X,
  LOCAL_ALBUM_DOCK_HEIGHT,
  META_BOTTOM_FULL_MIN_SLACK_Y,
  META_LEFT_FULL_MIN_SLACK_X,
  resolveHudGlassStyle,
  RIGHT_RAIL_WIDTH,
  TOP_HEADER_HEIGHT,
  TOP_QUICK_FILTER_ROW_HEIGHT,
  ZOOM_MINIMAP_TRIGGER_SCALE,
} from '../src/lib/photo-cull/adaptiveStageLayout.ts';
import {
  evaluateEdgeTapNavigation,
  isTapInCenterSafeZone,
  isTapInExclusionZone,
  shouldFailDoubleTapOnTouchDown,
} from '../src/lib/photo-cull/zoomMath.ts';

const DEVICES = [
  { name: 'iPhone 13 portrait', w: 390, h: 844, expectedDock: 'bottom_island', insets: { top: 47, bottom: 34, left: 0, right: 0 } },
  { name: 'iPhone 13 landscape', w: 844, h: 390, expectedDock: 'right_rail', insets: { top: 0, bottom: 21, left: 47, right: 47 } },
  { name: 'iPad portrait', w: 834, h: 1194, expectedDock: 'bottom_island', insets: { top: 24, bottom: 20, left: 0, right: 0 } },
  { name: 'iPad landscape', w: 1194, h: 834, expectedDock: 'right_rail', insets: { top: 24, bottom: 20, left: 0, right: 0 } },
  { name: 'iPad 1:1 split', w: 600, h: 600, expectedDock: 'bottom_island', insets: { top: 0, bottom: 0, left: 0, right: 0 } },
  { name: 'Foldable portrait', w: 720, h: 800, expectedDock: 'bottom_island', insets: { top: 24, bottom: 16, left: 0, right: 0 } },
  { name: 'Foldable landscape', w: 880, h: 720, expectedDock: 'right_rail', insets: { top: 16, bottom: 16, left: 0, right: 0 } },
  { name: 'Mac wide window', w: 1440, h: 900, expectedDock: 'right_rail', insets: { top: 0, bottom: 0, left: 0, right: 0 } },
] as const;

const ASPECTS = [
  { name: '3:2', w: 6000, h: 4000 },
  { name: '2:3', w: 4000, h: 6000 },
  { name: '3:4', w: 3000, h: 4000 },
  { name: '9:16', w: 2160, h: 3840 },
  { name: '1:1', w: 3000, h: 3000 },
  { name: '21:9', w: 6300, h: 2700 },
  { name: '1:3 long screenshot', w: 1080, h: 3240 },
] as const;

test('exported constants match adaptive stage layout contract', () => {
  assert.equal(DOCK_RIGHT_RAIL_RATIO, 1.08);
  assert.equal(DOCK_RIGHT_RAIL_MIN_WIDTH, 560);
  assert.equal(BOTTOM_ISLAND_MAX_WIDTH, 520);
  assert.equal(RIGHT_RAIL_WIDTH, 56);
  assert.equal(TOP_HEADER_HEIGHT, 44);
  assert.equal(BOTTOM_DOCK_HEIGHT, 60);
  assert.equal(FILMSTRIP_BOTTOM_MIN_SLACK_Y, 132);
  assert.equal(FILMSTRIP_LEFT_MIN_SLACK_X, 96);
  assert.equal(META_BOTTOM_FULL_MIN_SLACK_Y, 164);
  assert.equal(META_LEFT_FULL_MIN_SLACK_X, 140);
  assert.equal(resolveHudGlassStyle(false), 'regular');
  assert.equal(resolveHudGlassStyle(true), 'clear');
});

test('Rule 1 muscle-memory invariant: dockPlacement never flips when switching photo aspect ratios', () => {
  for (const device of DEVICES) {
    for (const aspect of ASPECTS) {
      const layout = computeAdaptiveStageLayout({
        viewportW: device.w,
        viewportH: device.h,
        insets: device.insets,
        photoW: aspect.w,
        photoH: aspect.h,
        showExifHud: true,
      });

      assert.equal(
        layout.dockPlacement,
        device.expectedDock,
        `${device.name} with ${aspect.name} should keep dockPlacement=${device.expectedDock}`,
      );
      assert.equal(layout.topBarSplit, true);
      assert.equal(layout.slackTop, layout.slackY);
      assert.equal(layout.slackBottom, layout.slackY);
      assert.equal(layout.slackLeft, layout.slackX);
      assert.equal(layout.slackRight, layout.slackX);

      if (device.expectedDock === 'right_rail') {
        assert.equal(layout.dockWidth, RIGHT_RAIL_WIDTH);
        assert.equal(layout.overlapsPhoto.bottomDock, false);
        assert.ok(layout.exclusions.rightExclusionW > 0);
      } else {
        const expectedW = Math.max(
          240,
          Math.min(BOTTOM_ISLAND_MAX_WIDTH, device.w - device.insets.left - device.insets.right - 24),
        );
        assert.equal(layout.dockWidth, expectedW);
        assert.equal(layout.overlapsPhoto.rightRail, false);
        assert.equal(layout.exclusions.rightExclusionW, 0);
      }

      // photoRect invariants
      assert.ok(Math.abs(layout.photoRect.width - layout.fitW) < 1e-6);
      assert.ok(Math.abs(layout.photoRect.height - layout.fitH) < 1e-6);
      assert.ok(Math.abs(layout.photoRect.right - layout.photoRect.left - layout.fitW) < 1e-6);
      assert.ok(Math.abs(layout.photoRect.bottom - layout.photoRect.top - layout.fitH) < 1e-6);
    }
  }

  // Narrow landscape (< 560pt) stays bottom_island even when W > H * 1.08
  const narrowLandscape = computeAdaptiveStageLayout({
    viewportW: 520,
    viewportH: 400,
    photoW: 6000,
    photoH: 4000,
  });
  assert.equal(narrowLandscape.dockPlacement, 'bottom_island');
});

test('Rule 2 emerging layouts match iPad portrait/landscape, iPhone, 1:1 split, and wide window', () => {
  // iPad portrait + 2:3 portrait photo -> slackY ≈ 0 -> filmstrip & meta collapse
  const iPadPortraitPhoto = computeAdaptiveStageLayout({
    viewportW: 834,
    viewportH: 1194,
    insets: { top: 24, bottom: 20 },
    photoW: 4000,
    photoH: 6000,
    showExifHud: true,
  });
  assert.equal(iPadPortraitPhoto.dockPlacement, 'bottom_island');
  assert.equal(iPadPortraitPhoto.slackY, 0);
  assert.equal(iPadPortraitPhoto.filmstripMode, 'collapsed_chip');
  assert.equal(iPadPortraitPhoto.filmstripCollapsed, true);
  assert.equal(iPadPortraitPhoto.metaMode, 'compact_chip');
  assert.equal(iPadPortraitPhoto.metaCollapsed, true);
  assert.equal(iPadPortraitPhoto.showExifInBottom, false);
  assert.equal(iPadPortraitPhoto.overlapsPhoto.topHeader, true);
  assert.equal(iPadPortraitPhoto.overlapsPhoto.bottomDock, true);
  assert.equal(resolveHudGlassStyle(iPadPortraitPhoto.overlapsPhoto.bottomDock), 'clear');

  // iPad portrait + 3:2 landscape photo -> large slackY -> expanded horizontal bar + full meta + EXIF with 0 overlap
  const iPadLandscapePhoto = computeAdaptiveStageLayout({
    viewportW: 834,
    viewportH: 1194,
    insets: { top: 24, bottom: 20 },
    photoW: 6000,
    photoH: 4000,
    showExifHud: true,
  });
  assert.equal(iPadLandscapePhoto.dockPlacement, 'bottom_island');
  assert.ok(iPadLandscapePhoto.slackY >= META_BOTTOM_FULL_MIN_SLACK_Y);
  assert.equal(iPadLandscapePhoto.filmstripMode, 'horizontal_bar');
  assert.equal(iPadLandscapePhoto.filmstripCollapsed, false);
  assert.equal(iPadLandscapePhoto.metaMode, 'full');
  assert.equal(iPadLandscapePhoto.metaCollapsed, false);
  assert.equal(iPadLandscapePhoto.showExifInBottom, true);
  assert.equal(iPadLandscapePhoto.showExifInLeftRail, false);
  assert.equal(iPadLandscapePhoto.overlapsPhoto.topHeader, false);
  assert.equal(iPadLandscapePhoto.overlapsPhoto.bottomDock, false);
  assert.equal(iPadLandscapePhoto.overlapsPhoto.filmstrip, false);
  assert.equal(iPadLandscapePhoto.overlapsPhoto.metaFooter, false);
  assert.equal(resolveHudGlassStyle(iPadLandscapePhoto.overlapsPhoto.bottomDock), 'regular');

  // iPad landscape + 2:3 portrait photo -> right_rail + left slackX ≈ 319 -> vertical filmstrip + left card + EXIF, 0 overlap
  const iPadLandPortraitPhoto = computeAdaptiveStageLayout({
    viewportW: 1194,
    viewportH: 834,
    insets: { top: 24, bottom: 20 },
    photoW: 4000,
    photoH: 6000,
    showExifHud: true,
  });
  assert.equal(iPadLandPortraitPhoto.dockPlacement, 'right_rail');
  assert.ok(iPadLandPortraitPhoto.slackX >= META_LEFT_FULL_MIN_SLACK_X);
  assert.equal(iPadLandPortraitPhoto.filmstripMode, 'vertical_rail');
  assert.equal(iPadLandPortraitPhoto.metaMode, 'left_card');
  assert.equal(iPadLandPortraitPhoto.showExifInLeftRail, true);
  assert.equal(iPadLandPortraitPhoto.showExifInBottom, false);
  assert.equal(iPadLandPortraitPhoto.overlapsPhoto.topHeader, false);
  assert.equal(iPadLandPortraitPhoto.overlapsPhoto.rightRail, false);
  assert.equal(iPadLandPortraitPhoto.overlapsPhoto.filmstrip, false);
  assert.equal(iPadLandPortraitPhoto.overlapsPhoto.metaFooter, false);
  assert.ok(iPadLandPortraitPhoto.exclusions.leftExclusionW > 0);
  assert.ok(iPadLandPortraitPhoto.exclusions.rightExclusionW > 0);

  // iPad landscape + 3:2 landscape photo -> right_rail + slackX = 0
  // default filmstripLandscapePolicy='always_vertical' keeps vertical_rail visible with overlapsPhoto.filmstrip=true
  const iPadLandLandscapePhoto = computeAdaptiveStageLayout({
    viewportW: 1194,
    viewportH: 834,
    insets: { top: 24, bottom: 20 },
    photoW: 6000,
    photoH: 4000,
    showExifHud: true,
  });
  assert.equal(iPadLandLandscapePhoto.dockPlacement, 'right_rail');
  assert.equal(iPadLandLandscapePhoto.slackX, 0);
  assert.equal(iPadLandLandscapePhoto.filmstripMode, 'vertical_rail');
  assert.equal(iPadLandLandscapePhoto.filmstripCollapsed, false);
  assert.equal(iPadLandLandscapePhoto.metaMode, 'compact_chip');
  assert.equal(iPadLandLandscapePhoto.showExifInLeftRail, false);
  assert.equal(iPadLandLandscapePhoto.overlapsPhoto.rightRail, true);
  assert.equal(iPadLandLandscapePhoto.overlapsPhoto.filmstrip, true);
  assert.equal(iPadLandLandscapePhoto.overlapsPhoto.metaFooter, true);
  assert.ok(iPadLandLandscapePhoto.exclusions.leftExclusionW >= 68 + 14);
  assert.equal(resolveHudGlassStyle(iPadLandLandscapePhoto.overlapsPhoto.filmstrip), 'clear');

  // iPad 1:1 split + 1:1 photo -> bottom_island + collapsed chip
  const splitSquare = computeAdaptiveStageLayout({
    viewportW: 600,
    viewportH: 600,
    photoW: 3000,
    photoH: 3000,
  });
  assert.equal(splitSquare.dockPlacement, 'bottom_island');
  assert.equal(splitSquare.slackX, 0);
  assert.equal(splitSquare.slackY, 0);
  assert.equal(splitSquare.filmstripMode, 'collapsed_chip');
  assert.equal(splitSquare.metaMode, 'compact_chip');

  // Exact bottom threshold alignment with zero insets (no overlap at exact slack thresholds)
  const bottomAtFilmstripThreshold = computeAdaptiveStageLayout({
    viewportW: 600,
    viewportH: 600,
    photoW: 600,
    photoH: 600 - 2 * FILMSTRIP_BOTTOM_MIN_SLACK_Y,
  });
  assert.equal(bottomAtFilmstripThreshold.slackY, FILMSTRIP_BOTTOM_MIN_SLACK_Y);
  assert.equal(bottomAtFilmstripThreshold.filmstripMode, 'horizontal_bar');
  assert.equal(bottomAtFilmstripThreshold.overlapsPhoto.filmstrip, false);

  const bottomAtMetaThreshold = computeAdaptiveStageLayout({
    viewportW: 600,
    viewportH: 600,
    photoW: 600,
    photoH: 600 - 2 * META_BOTTOM_FULL_MIN_SLACK_Y,
  });
  assert.equal(bottomAtMetaThreshold.slackY, META_BOTTOM_FULL_MIN_SLACK_Y);
  assert.equal(bottomAtMetaThreshold.metaMode, 'full');
  assert.equal(bottomAtMetaThreshold.overlapsPhoto.metaFooter, false);

  const leftAtFilmstripThreshold = computeAdaptiveStageLayout({
    viewportW: 1000,
    viewportH: 600,
    photoW: 1000 - 2 * FILMSTRIP_LEFT_MIN_SLACK_X,
    photoH: 600,
  });
  assert.equal(leftAtFilmstripThreshold.slackX, FILMSTRIP_LEFT_MIN_SLACK_X);
  assert.equal(leftAtFilmstripThreshold.filmstripMode, 'vertical_rail');
  assert.equal(leftAtFilmstripThreshold.overlapsPhoto.filmstrip, false);

  const leftAtMetaThreshold = computeAdaptiveStageLayout({
    viewportW: 1000,
    viewportH: 600,
    photoW: 1000 - 2 * META_LEFT_FULL_MIN_SLACK_X,
    photoH: 600,
  });
  assert.equal(leftAtMetaThreshold.slackX, META_LEFT_FULL_MIN_SLACK_X);
  assert.equal(leftAtMetaThreshold.metaMode, 'left_card');
  assert.equal(leftAtMetaThreshold.overlapsPhoto.metaFooter, false);
});

test('isBurst, filmstripManuallyExpanded, filmstripMode preferences, and showMetaFooter=false', () => {
  // Compact bottom photo: burst forces horizontal_bar to float
  const burstBottom = computeAdaptiveStageLayout({
    viewportW: 834,
    viewportH: 1194,
    photoW: 4000,
    photoH: 6000,
    isBurst: true,
    filmstripMode: 'burst_only',
  });
  assert.equal(burstBottom.filmstripMode, 'horizontal_bar');
  assert.equal(burstBottom.filmstripCollapsed, false);
  assert.equal(burstBottom.overlapsPhoto.filmstrip, true);

  // Non-burst with burst_only hides completely
  const nonBurstOnly = computeAdaptiveStageLayout({
    viewportW: 834,
    viewportH: 1194,
    photoW: 6000,
    photoH: 4000,
    isBurst: false,
    filmstripMode: 'burst_only',
  });
  assert.equal(nonBurstOnly.filmstripMode, 'hidden');

  // Manually expanded forces horizontal_bar on bottom_island and vertical_rail on right_rail
  const manualBottom = computeAdaptiveStageLayout({
    viewportW: 834,
    viewportH: 1194,
    photoW: 4000,
    photoH: 6000,
    filmstripManuallyExpanded: true,
  });
  assert.equal(manualBottom.filmstripMode, 'horizontal_bar');

  const manualRightRail = computeAdaptiveStageLayout({
    viewportW: 1194,
    viewportH: 834,
    photoW: 6000,
    photoH: 4000,
    filmstripManuallyExpanded: true,
  });
  assert.equal(manualRightRail.filmstripMode, 'vertical_rail');

  // Hidden preference always hides even for bursts or manual expand
  const hiddenPref = computeAdaptiveStageLayout({
    viewportW: 834,
    viewportH: 1194,
    photoW: 6000,
    photoH: 4000,
    isBurst: true,
    filmstripManuallyExpanded: true,
    filmstripMode: 'hidden',
    showMetaFooter: false,
  });
  assert.equal(hiddenPref.filmstripMode, 'hidden');
  assert.equal(hiddenPref.metaMode, 'hidden');
  assert.equal(hiddenPref.overlapsPhoto.filmstrip, false);
  assert.equal(hiddenPref.overlapsPhoto.metaFooter, false);
});

test('hudVisible=false, hudChromeMode=docked, fitMode=cover, and invalid dimensions', () => {
  // hudVisible: false zeros exclusions while keeping geometric overlap info stable
  const hudHidden = computeAdaptiveStageLayout({
    viewportW: 834,
    viewportH: 1194,
    photoW: 4000,
    photoH: 6000,
    hudVisible: false,
  });
  assert.deepEqual(hudHidden.exclusions, {
    topExclusionH: 0,
    bottomExclusionH: 0,
    leftExclusionW: 0,
    rightExclusionW: 0,
  });
  assert.equal(hudHidden.overlapsPhoto.bottomDock, true);

  // hudChromeMode: 'docked' keeps topBarSplit=false, overlapsPhoto all false, exclusions all 0
  const docked = computeAdaptiveStageLayout({
    viewportW: 1194,
    viewportH: 834,
    photoW: 4000,
    photoH: 6000,
    hudChromeMode: 'docked',
  });
  assert.equal(docked.dockPlacement, 'right_rail');
  assert.equal(docked.topBarSplit, false);
  assert.ok(docked.slackX > 0);
  assert.ok(docked.fitW > 0 && docked.fitH > 0);
  assert.deepEqual(docked.overlapsPhoto, {
    topHeader: false,
    bottomDock: false,
    rightRail: false,
    filmstrip: false,
    metaFooter: false,
  });
  assert.deepEqual(docked.exclusions, {
    topExclusionH: 0,
    bottomExclusionH: 0,
    leftExclusionW: 0,
    rightExclusionW: 0,
  });

  // fitMode: 'cover' fills viewport with slack=0 so floating HUD overlaps photo
  const cover = computeAdaptiveStageLayout({
    viewportW: 834,
    viewportH: 1194,
    photoW: 6000,
    photoH: 4000,
    fitMode: 'cover',
    showExifHud: true,
  });
  assert.equal(cover.slackX, 0);
  assert.equal(cover.slackY, 0);
  assert.equal(cover.filmstripMode, 'collapsed_chip');
  assert.equal(cover.metaMode, 'compact_chip');
  assert.equal(cover.overlapsPhoto.topHeader, true);
  assert.equal(cover.overlapsPhoto.bottomDock, true);

  // Invalid / zero / non-finite photo dimensions safely fall back to viewport size with slack=0
  const zeroPhoto = computeAdaptiveStageLayout({
    viewportW: 390,
    viewportH: 844,
    photoW: 0,
    photoH: Number.NaN,
  });
  assert.equal(zeroPhoto.fitW, 390);
  assert.equal(zeroPhoto.fitH, 844);
  assert.equal(zeroPhoto.slackX, 0);
  assert.equal(zeroPhoto.slackY, 0);
  assert.equal(Number.isFinite(zeroPhoto.dockWidth), true);

  const nonFiniteViewport = computeAdaptiveStageLayout({
    viewportW: Number.NaN,
    viewportH: -100,
    insets: { top: Number.NaN, left: -12 },
    photoW: 4000,
    photoH: 3000,
  });
  assert.equal(nonFiniteViewport.fitW, 0);
  assert.equal(nonFiniteViewport.fitH, 0);
  assert.equal(nonFiniteViewport.slackX, 0);
  assert.equal(nonFiniteViewport.slackY, 0);
});

test('zoomMath dynamic exclusion boxes and isTapInCenterSafeZone', () => {
  // Center safe zone [26%, 74%]
  assert.equal(isTapInCenterSafeZone(103.9, 400), false);
  assert.equal(isTapInCenterSafeZone(104, 400), true);
  assert.equal(isTapInCenterSafeZone(200, 400), true);
  assert.equal(isTapInCenterSafeZone(296, 400), true);
  assert.equal(isTapInCenterSafeZone(296.1, 400), false);
  assert.equal(isTapInCenterSafeZone(200, 0), false);
  assert.equal(isTapInCenterSafeZone(Number.NaN, 400), false);

  // isTapInExclusionZone
  assert.equal(
    isTapInExclusionZone({
      tapX: 50,
      tapY: 300,
      viewportW: 1000,
      viewportH: 700,
      leftExclusionW: 84,
      rightExclusionW: 72,
      topExclusionH: 60,
      bottomExclusionH: 48,
    }),
    true,
  );
  assert.equal(
    isTapInExclusionZone({
      tapX: 950,
      tapY: 300,
      viewportW: 1000,
      viewportH: 700,
      rightExclusionW: 72,
    }),
    true,
  );
  assert.equal(
    isTapInExclusionZone({
      tapX: 500,
      tapY: 20,
      viewportW: 1000,
      viewportH: 700,
      topExclusionH: 60,
    }),
    true,
  );
  assert.equal(
    isTapInExclusionZone({
      tapX: 500,
      tapY: 680,
      viewportW: 1000,
      viewportH: 700,
      bottomExclusionH: 48,
    }),
    true,
  );
  assert.equal(
    isTapInExclusionZone({
      tapX: 120,
      tapY: 300,
      viewportW: 1000,
      viewportH: 700,
      leftExclusionW: 84,
      rightExclusionW: 72,
      topExclusionH: 60,
      bottomExclusionH: 48,
    }),
    false,
  );

  // Right rail + left filmstrip exclusions block edge tap & double-tap fail-fast
  const layout = computeAdaptiveStageLayout({
    viewportW: 1194,
    viewportH: 834,
    insets: { top: 24, bottom: 20 },
    photoW: 4000,
    photoH: 6000,
  });

  // Inside right rail
  assert.equal(
    shouldFailDoubleTapOnTouchDown({
      isTop: true,
      tapX: 1160,
      tapY: 400,
      viewportW: 1194,
      viewportH: 834,
      currentScale: 1,
      isPinching: false,
      panMode: 0,
      ...layout.exclusions,
    }),
    false,
  );
  assert.deepEqual(
    evaluateEdgeTapNavigation({
      isTop: true,
      tapX: 1160,
      tapY: 400,
      viewportW: 1194,
      viewportH: 834,
      currentScale: 1,
      isPinching: false,
      panMode: 0,
      canStepPrev: true,
      canStepNext: true,
      ...layout.exclusions,
    }),
    { action: 'ignore' },
  );

  // Inside left vertical filmstrip rail
  assert.deepEqual(
    evaluateEdgeTapNavigation({
      isTop: true,
      tapX: 40,
      tapY: 400,
      viewportW: 1194,
      viewportH: 834,
      currentScale: 1,
      isPinching: false,
      panMode: 0,
      canStepPrev: true,
      canStepNext: true,
      ...layout.exclusions,
    }),
    { action: 'ignore' },
  );

  // Inside open left edge zone (outside leftExclusionW, inside 26%) -> still steps prev!
  assert.equal(
    shouldFailDoubleTapOnTouchDown({
      isTop: true,
      tapX: 220,
      tapY: 400,
      viewportW: 1194,
      viewportH: 834,
      currentScale: 1,
      isPinching: false,
      panMode: 0,
      ...layout.exclusions,
    }),
    true,
  );
  assert.deepEqual(
    evaluateEdgeTapNavigation({
      isTop: true,
      tapX: 220,
      tapY: 400,
      viewportW: 1194,
      viewportH: 834,
      currentScale: 1,
      isPinching: false,
      panMode: 0,
      canStepPrev: true,
      canStepNext: true,
      ...layout.exclusions,
    }),
    { action: 'step', delta: -1, side: 'left' },
  );

  // Inside open right edge zone (inside >74% and outside right rail) -> still steps next!
  assert.deepEqual(
    evaluateEdgeTapNavigation({
      isTop: true,
      tapX: 1000,
      tapY: 400,
      viewportW: 1194,
      viewportH: 834,
      currentScale: 1,
      isPinching: false,
      panMode: 0,
      canStepPrev: true,
      canStepNext: true,
      ...layout.exclusions,
    }),
    { action: 'step', delta: 1, side: 'right' },
  );

  // Top exclusion blocks top-edge taps even in 26% horizontal zone
  assert.deepEqual(
    evaluateEdgeTapNavigation({
      isTop: true,
      tapX: 220,
      tapY: 30,
      viewportW: 1194,
      viewportH: 834,
      currentScale: 1,
      isPinching: false,
      panMode: 0,
      canStepPrev: true,
      canStepNext: true,
      ...layout.exclusions,
    }),
    { action: 'ignore' },
  );

  // Without exclusions, legacy behavior is 100% preserved
  assert.deepEqual(
    evaluateEdgeTapNavigation({
      isTop: true,
      tapX: 1160,
      tapY: 400,
      viewportW: 1194,
      viewportH: 834,
      currentScale: 1,
      isPinching: false,
      panMode: 0,
      canStepPrev: true,
      canStepNext: true,
    }),
    { action: 'step', delta: 1, side: 'right' },
  );
});

test('filmstripLandscapePolicy, filmstripOrientation, docked orientation, and minimal top header chips', () => {
  // 1) filmstripLandscapePolicy 3 states on landscape full-bleed photo (slackX = 0)
  const alwaysVert = computeAdaptiveStageLayout({
    viewportW: 1194,
    viewportH: 834,
    insets: { top: 24, bottom: 20, left: 0, right: 0 },
    photoW: 6000,
    photoH: 4000,
    filmstripMode: 'always',
    filmstripOrientation: 'auto',
    filmstripLandscapePolicy: 'always_vertical',
  });
  assert.equal(alwaysVert.filmstripMode, 'vertical_rail');
  assert.equal(alwaysVert.overlapsPhoto.filmstrip, true);
  assert.ok(alwaysVert.exclusions.leftExclusionW >= 68 + 14);
  assert.deepEqual(
    evaluateEdgeTapNavigation({
      isTop: true,
      tapX: 40,
      tapY: 400,
      viewportW: 1194,
      viewportH: 834,
      currentScale: 1,
      isPinching: false,
      panMode: 0,
      canStepPrev: true,
      canStepNext: true,
      ...alwaysVert.exclusions,
    }),
    { action: 'ignore' },
  );

  const slackAutoTight = computeAdaptiveStageLayout({
    viewportW: 1194,
    viewportH: 834,
    insets: { top: 24, bottom: 20 },
    photoW: 6000,
    photoH: 4000,
    filmstripMode: 'always',
    filmstripLandscapePolicy: 'slack_auto',
  });
  assert.equal(slackAutoTight.filmstripMode, 'collapsed_chip');
  assert.equal(slackAutoTight.filmstripCollapsed, true);

  const slackAutoRoomy = computeAdaptiveStageLayout({
    viewportW: 1194,
    viewportH: 834,
    insets: { top: 24, bottom: 20 },
    photoW: 4000,
    photoH: 6000,
    filmstripMode: 'always',
    filmstripLandscapePolicy: 'slack_auto',
  });
  assert.equal(slackAutoRoomy.filmstripMode, 'vertical_rail');
  assert.equal(slackAutoRoomy.overlapsPhoto.filmstrip, false);

  const policyCollapsed = computeAdaptiveStageLayout({
    viewportW: 1194,
    viewportH: 834,
    insets: { top: 24, bottom: 20 },
    photoW: 4000,
    photoH: 6000,
    filmstripMode: 'always',
    filmstripLandscapePolicy: 'collapsed',
  });
  assert.equal(policyCollapsed.filmstripMode, 'collapsed_chip');

  // 2) Forced vertical orientation on portrait bottom_island
  const portraitForcedVertical = computeAdaptiveStageLayout({
    viewportW: 390,
    viewportH: 844,
    insets: { top: 47, bottom: 34, left: 0, right: 0 },
    photoW: 4000,
    photoH: 6000,
    filmstripMode: 'always',
    filmstripOrientation: 'vertical',
  });
  assert.equal(portraitForcedVertical.dockPlacement, 'bottom_island');
  assert.equal(portraitForcedVertical.filmstripMode, 'vertical_rail');
  assert.equal(portraitForcedVertical.overlapsPhoto.filmstrip, true);
  assert.ok(portraitForcedVertical.exclusions.leftExclusionW >= 68 + 14);

  const portraitBurstOnlyForcedVertical = computeAdaptiveStageLayout({
    viewportW: 390,
    viewportH: 844,
    photoW: 4000,
    photoH: 6000,
    filmstripMode: 'burst_only',
    filmstripOrientation: 'vertical',
    isBurst: false,
  });
  assert.equal(portraitBurstOnlyForcedVertical.filmstripMode, 'hidden');

  // 3) Forced horizontal orientation on landscape right_rail
  const landscapeForcedHorizontal = computeAdaptiveStageLayout({
    viewportW: 1194,
    viewportH: 834,
    insets: { top: 24, bottom: 20 },
    photoW: 6000,
    photoH: 4000,
    filmstripMode: 'always',
    filmstripOrientation: 'horizontal',
  });
  assert.equal(landscapeForcedHorizontal.dockPlacement, 'right_rail');
  assert.equal(landscapeForcedHorizontal.filmstripMode, 'horizontal_bar');
  assert.equal(landscapeForcedHorizontal.overlapsPhoto.filmstrip, true);
  assert.ok(landscapeForcedHorizontal.exclusions.bottomExclusionH > 0);

  // 4) Docked mode respects filmstripOrientation
  const dockedVertical = computeAdaptiveStageLayout({
    viewportW: 1194,
    viewportH: 834,
    photoW: 6000,
    photoH: 4000,
    hudChromeMode: 'docked',
    filmstripMode: 'always',
    filmstripOrientation: 'vertical',
  });
  assert.equal(dockedVertical.filmstripMode, 'vertical_rail');

  const dockedAuto = computeAdaptiveStageLayout({
    viewportW: 1194,
    viewportH: 834,
    photoW: 6000,
    photoH: 4000,
    hudChromeMode: 'docked',
    filmstripMode: 'always',
    filmstripOrientation: 'auto',
  });
  assert.equal(dockedAuto.filmstripMode, 'horizontal_bar');

  // 5) Hiding all top status chips narrows top header overlap box while keeping left back capsule
  const noTopChipsNarrowPhoto = computeAdaptiveStageLayout({
    viewportW: 1194,
    viewportH: 834,
    insets: { top: 24, bottom: 20 },
    photoW: 900,
    photoH: 834,
    showTopProgressChip: false,
    showTopModeChip: false,
    showZoomLockBadge: false,
  });
  // photo spans x=[147, 1047]: wide default left capsule (192) overlaps, minimal (<=108) does NOT!
  const withTopChipsSamePhoto = computeAdaptiveStageLayout({
    viewportW: 1194,
    viewportH: 834,
    insets: { top: 24, bottom: 20 },
    photoW: 900,
    photoH: 834,
    showTopProgressChip: true,
    showTopModeChip: true,
    showZoomLockBadge: true,
  });
  assert.equal(withTopChipsSamePhoto.overlapsPhoto.topHeader, true);
  assert.equal(noTopChipsNarrowPhoto.overlapsPhoto.topHeader, false);
  assert.ok(noTopChipsNarrowPhoto.exclusions.topExclusionH > 0);
});

test('computeZoomMinimapPlacement: visibility triggers, sizing, and invalid dimensions guard', () => {
  assert.equal(ZOOM_MINIMAP_TRIGGER_SCALE, 1.08);

  // 1x contain -> hidden
  const contain1x = computeZoomMinimapPlacement({
    viewportW: 390,
    viewportH: 844,
    insets: { top: 47, bottom: 34 },
    photoW: 6000,
    photoH: 4000,
    fitMode: 'contain',
    zoomScale: 1,
    dockPlacement: 'bottom_island',
    filmstripMode: 'horizontal_bar',
  });
  assert.equal(contain1x.visible, false);

  // Just at threshold 1.08 contain -> hidden
  const atThreshold = computeZoomMinimapPlacement({
    viewportW: 390,
    viewportH: 844,
    photoW: 6000,
    photoH: 4000,
    fitMode: 'contain',
    zoomScale: 1.08,
    dockPlacement: 'bottom_island',
    filmstripMode: 'horizontal_bar',
  });
  assert.equal(atThreshold.visible, false);

  // 1x cover -> visible
  const cover1x = computeZoomMinimapPlacement({
    viewportW: 390,
    viewportH: 844,
    insets: { top: 47, bottom: 34 },
    photoW: 6000,
    photoH: 4000,
    fitMode: 'cover',
    zoomScale: 1,
    dockPlacement: 'bottom_island',
    filmstripMode: 'collapsed_chip',
  });
  assert.equal(cover1x.visible, true);
  assert.equal(cover1x.width, 84);
  assert.equal(cover1x.height, 56);
  assert.equal(cover1x.inSlackArea, false);

  // zoom > 1.08 contain -> visible
  const zoomed = computeZoomMinimapPlacement({
    viewportW: 1194,
    viewportH: 834,
    insets: { top: 24, bottom: 20 },
    photoW: 6000,
    photoH: 4000,
    fitMode: 'contain',
    zoomScale: 1.5,
    dockPlacement: 'right_rail',
    filmstripMode: 'vertical_rail',
  });
  assert.equal(zoomed.visible, true);
  assert.equal(zoomed.width, 104);
  assert.equal(zoomed.height, 69);

  // Extreme aspect ratio (1:3 long screenshot) enforces short edge >= 32pt
  const longShot = computeZoomMinimapPlacement({
    viewportW: 390,
    viewportH: 844,
    photoW: 1080,
    photoH: 3240,
    fitMode: 'contain',
    zoomScale: 2,
    dockPlacement: 'bottom_island',
    filmstripMode: 'hidden',
  });
  assert.equal(longShot.visible, true);
  assert.ok(longShot.width >= 32);
  assert.equal(longShot.height, 84);

  // Custom maxEdgePt respected within viewport cap
  const customSize = computeZoomMinimapPlacement({
    viewportW: 1194,
    viewportH: 834,
    photoW: 4000,
    photoH: 4000,
    fitMode: 'contain',
    zoomScale: 2,
    dockPlacement: 'right_rail',
    filmstripMode: 'hidden',
    maxEdgePt: 120,
  });
  assert.equal(customSize.width, 120);
  assert.equal(customSize.height, 120);

  // Invalid dimensions safely return visible: false
  for (const bad of [
    { viewportW: 0, viewportH: 844, photoW: 4000, photoH: 3000 },
    { viewportW: 390, viewportH: -1, photoW: 4000, photoH: 3000 },
    { viewportW: 390, viewportH: 844, photoW: 0, photoH: 3000 },
    { viewportW: 390, viewportH: 844, photoW: 4000, photoH: Number.NaN },
  ]) {
    const res = computeZoomMinimapPlacement({
      ...bad,
      fitMode: 'cover',
      zoomScale: 2,
      dockPlacement: 'bottom_island',
      filmstripMode: 'hidden',
      previousCorner: 'bottom_left',
    });
    assert.equal(res.visible, false);
    assert.equal(res.corner, 'bottom_left');
    assert.equal(res.width, 0);
    assert.equal(res.height, 0);
  }
});

test('computeZoomMinimapPlacement: focus-opposite corner, slack bonus, hard HUD avoidance, and hysteresis', () => {
  // 1) Focus-opposite corner selection on cover (no slack bias)
  const focusTopLeft = computeZoomMinimapPlacement({
    viewportW: 834,
    viewportH: 1194,
    insets: { top: 24, bottom: 20 },
    photoW: 4000,
    photoH: 6000,
    fitMode: 'cover',
    zoomScale: 2,
    focusX: 0.15,
    focusY: 0.2,
    hudVisible: false,
    dockPlacement: 'bottom_island',
    filmstripMode: 'hidden',
  });
  assert.equal(focusTopLeft.corner, 'bottom_right');

  const focusBottomRight = computeZoomMinimapPlacement({
    viewportW: 834,
    viewportH: 1194,
    insets: { top: 24, bottom: 20 },
    photoW: 4000,
    photoH: 6000,
    fitMode: 'cover',
    zoomScale: 2,
    focusX: 0.85,
    focusY: 0.85,
    hudVisible: false,
    dockPlacement: 'bottom_island',
    filmstripMode: 'hidden',
  });
  assert.equal(focusBottomRight.corner, 'top_left');

  // 2) Natural slack bonus on contain: landscape 3:2 on portrait iPad leaves huge top/bottom black bars
  const containSlack = computeZoomMinimapPlacement({
    viewportW: 834,
    viewportH: 1194,
    insets: { top: 24, bottom: 20 },
    photoW: 6000,
    photoH: 4000,
    fitMode: 'contain',
    zoomScale: 2,
    focusX: 0.2,
    focusY: 0.5,
    hudVisible: true,
    dockPlacement: 'bottom_island',
    filmstripMode: 'horizontal_bar',
    metaMode: 'full',
  });
  assert.equal(containSlack.inSlackArea, true);
  assert.equal(containSlack.overlapsHud, false);
  assert.ok(containSlack.corner === 'top_right' || containSlack.corner === 'bottom_right');

  // 3) Hard avoidance of right_rail and left vertical_rail
  const iPadLand = computeZoomMinimapPlacement({
    viewportW: 1194,
    viewportH: 834,
    insets: { top: 24, bottom: 20, left: 0, right: 0 },
    photoW: 6000,
    photoH: 4000,
    fitMode: 'contain',
    zoomScale: 2,
    focusX: 0.2,
    focusY: 0.8,
    hudVisible: true,
    dockPlacement: 'right_rail',
    filmstripMode: 'vertical_rail',
    metaMode: 'left_card',
  });
  assert.equal(iPadLand.overlapsHud, false);
  assert.ok(iPadLand.frame.right <= 1194 - (RIGHT_RAIL_WIDTH + 16));
  assert.equal(iPadLand.corner, 'top_right');

  const avoidVerticalRail = computeZoomMinimapPlacement({
    viewportW: 1194,
    viewportH: 834,
    insets: { top: 24, bottom: 20, left: 0, right: 0 },
    photoW: 6000,
    photoH: 4000,
    fitMode: 'contain',
    zoomScale: 2,
    focusX: 0.85,
    focusY: 0.85,
    hudVisible: true,
    dockPlacement: 'right_rail',
    filmstripMode: 'vertical_rail',
    metaMode: 'left_card',
  });
  assert.equal(avoidVerticalRail.corner, 'top_left');
  assert.equal(avoidVerticalRail.overlapsHud, false);
  assert.ok(avoidVerticalRail.frame.left >= 68 + 16);

  // 4) hasFacePill avoids bottom_right even when focus is top_left
  const withFacePill = computeZoomMinimapPlacement({
    viewportW: 834,
    viewportH: 1194,
    insets: { top: 24, bottom: 20 },
    photoW: 4000,
    photoH: 6000,
    fitMode: 'cover',
    zoomScale: 2,
    focusX: 0.15,
    focusY: 0.2,
    hudVisible: true,
    dockPlacement: 'bottom_island',
    filmstripMode: 'collapsed_chip',
    metaMode: 'compact_chip',
    hasFacePill: true,
  });
  assert.notEqual(withFacePill.corner, 'bottom_right');
  assert.equal(withFacePill.overlapsHud, false);

  // 5) hasResetZoomPill reserves top clearance when hudVisible=false
  const withResetPill = computeZoomMinimapPlacement({
    viewportW: 390,
    viewportH: 844,
    insets: { top: 47, bottom: 34 },
    photoW: 4000,
    photoH: 6000,
    fitMode: 'cover',
    zoomScale: 2,
    focusX: 0.2,
    focusY: 0.85,
    hudVisible: false,
    hasResetZoomPill: true,
    dockPlacement: 'bottom_island',
    filmstripMode: 'hidden',
  });
  assert.equal(withResetPill.corner, 'top_right');
  assert.ok(withResetPill.frame.top >= 47 + 52);

  // 6) Hysteresis keeps previousCorner when score diff < 0.15 and no HUD collision
  const keptByHysteresis = computeZoomMinimapPlacement({
    viewportW: 834,
    viewportH: 1194,
    insets: { top: 24, bottom: 20 },
    photoW: 4000,
    photoH: 6000,
    fitMode: 'cover',
    zoomScale: 2,
    focusX: 0.51,
    focusY: 0.51,
    hudVisible: false,
    dockPlacement: 'bottom_island',
    filmstripMode: 'hidden',
    previousCorner: 'bottom_right',
  });
  assert.equal(keptByHysteresis.corner, 'bottom_right');

  // Hysteresis yields immediately when previousCorner hits a hard HUD collision (e.g. face pill appears)
  const escapedCollision = computeZoomMinimapPlacement({
    viewportW: 834,
    viewportH: 1194,
    insets: { top: 24, bottom: 20 },
    photoW: 4000,
    photoH: 6000,
    fitMode: 'cover',
    zoomScale: 2,
    focusX: 0.15,
    focusY: 0.2,
    hudVisible: true,
    dockPlacement: 'bottom_island',
    filmstripMode: 'collapsed_chip',
    hasFacePill: true,
    previousCorner: 'bottom_right',
  });
  assert.notEqual(escapedCollision.corner, 'bottom_right');
  assert.equal(escapedCollision.overlapsHud, false);
});

test('hasTopQuickFilterRow and hasLocalAlbumDock expand exclusions and shift minimap away from secondary bars (#9 P0-4)', () => {
  assert.equal(TOP_QUICK_FILTER_ROW_HEIGHT, 34);
  assert.equal(LOCAL_ALBUM_DOCK_HEIGHT, 76);

  const baseStage = computeAdaptiveStageLayout({
    viewportW: 390,
    viewportH: 844,
    insets: { top: 47, bottom: 34 },
    photoW: 4000,
    photoH: 6000,
  });
  const expandedStage = computeAdaptiveStageLayout({
    viewportW: 390,
    viewportH: 844,
    insets: { top: 47, bottom: 34 },
    photoW: 4000,
    photoH: 6000,
    hasTopQuickFilterRow: true,
    hasLocalAlbumDock: true,
  });

  assert.equal(
    expandedStage.exclusions.topExclusionH - baseStage.exclusions.topExclusionH,
    TOP_QUICK_FILTER_ROW_HEIGHT,
  );
  assert.equal(
    expandedStage.exclusions.bottomExclusionH - baseStage.exclusions.bottomExclusionH,
    LOCAL_ALBUM_DOCK_HEIGHT + 6,
  );

  // Minimap top_left shifts down below the secondary quick filter bar while top_right stays high
  const minimapTopLeftBase = computeZoomMinimapPlacement({
    viewportW: 834,
    viewportH: 1194,
    insets: { top: 24, bottom: 20 },
    photoW: 4000,
    photoH: 6000,
    fitMode: 'cover',
    zoomScale: 2.2,
    focusX: 0.9,
    focusY: 0.9,
    hudVisible: true,
    dockPlacement: 'bottom_island',
    filmstripMode: 'hidden',
  });
  const minimapTopLeftWithRow = computeZoomMinimapPlacement({
    viewportW: 834,
    viewportH: 1194,
    insets: { top: 24, bottom: 20 },
    photoW: 4000,
    photoH: 6000,
    fitMode: 'cover',
    zoomScale: 2.2,
    focusX: 0.9,
    focusY: 0.9,
    hudVisible: true,
    hasTopQuickFilterRow: true,
    dockPlacement: 'bottom_island',
    filmstripMode: 'hidden',
  });
  assert.equal(minimapTopLeftBase.corner, 'top_left');
  assert.equal(minimapTopLeftWithRow.corner, 'top_left');
  assert.equal(minimapTopLeftWithRow.overlapsHud, false);
  assert.equal(
    minimapTopLeftWithRow.frame.top - minimapTopLeftBase.frame.top,
    TOP_QUICK_FILTER_ROW_HEIGHT,
  );

  // Minimap bottom corner shifts up above the open Local Album Dock
  const minimapBottomBase = computeZoomMinimapPlacement({
    viewportW: 834,
    viewportH: 1194,
    insets: { top: 24, bottom: 20 },
    photoW: 4000,
    photoH: 6000,
    fitMode: 'cover',
    zoomScale: 2.2,
    focusX: 0.1,
    focusY: 0.1,
    hudVisible: true,
    dockPlacement: 'bottom_island',
    filmstripMode: 'hidden',
  });
  const minimapBottomWithAlbumDock = computeZoomMinimapPlacement({
    viewportW: 834,
    viewportH: 1194,
    insets: { top: 24, bottom: 20 },
    photoW: 4000,
    photoH: 6000,
    fitMode: 'cover',
    zoomScale: 2.2,
    focusX: 0.1,
    focusY: 0.1,
    hudVisible: true,
    hasLocalAlbumDock: true,
    dockPlacement: 'bottom_island',
    filmstripMode: 'hidden',
  });
  assert.equal(minimapBottomBase.corner, 'bottom_right');
  assert.equal(minimapBottomWithAlbumDock.corner, 'bottom_right');
  assert.equal(minimapBottomWithAlbumDock.overlapsHud, false);
  assert.equal(
    minimapBottomBase.frame.bottom - minimapBottomWithAlbumDock.frame.bottom,
    LOCAL_ALBUM_DOCK_HEIGHT + 6,
  );
});
