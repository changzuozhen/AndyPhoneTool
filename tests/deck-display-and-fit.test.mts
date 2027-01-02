import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildDeckCardCoverCandidates,
  hasEffectiveCardAnnotation,
  resolveDeckSkipStampLabel,
  SKIP_STAMP_KEEP_MARKED_LABEL,
  SKIP_STAMP_UNMARKED_LABEL,
} from '../src/components/photo-cull/deck-card/deckCardPureModel.ts';
import {
  applyDeckLayoutPreset,
  countVisibleHudComponents,
  DECK_DISPLAY_CONFIG_KEY,
  DECK_FILMSTRIP_LANDSCAPE_LABELS,
  DECK_FILMSTRIP_ORIENTATION_LABELS,
  DECK_HUD_CHROME_LABELS,
  DECK_LAYOUT_PRESETS,
  DEFAULT_DECK_DISPLAY_CONFIG,
  detectDeckLayoutPreset,
  formatDeckDisplaySummary,
  patchDeckDisplayConfig,
  resolveEffectiveImageFit,
  sanitizeDeckDisplayConfig,
} from '../src/lib/photo-cull/deckDisplayModel.ts';
import {
  computeFaceFocusTransform,
  findMagneticFaceAtTap,
} from '../src/lib/photo-cull/faceZoomMath.ts';
import type { DetectedFace } from '../src/lib/photo-cull/types.ts';
import {
  clampZoomPan,
  computeDoubleTapTransform,
  computeFittedImageSize,
  computeMaxPanBounds,
  computePinchTransform,
  extractNormalizedZoomAnchor,
  resolveManualAnchorTransform,
} from '../src/lib/photo-cull/zoomMath.ts';

function approxEqual(actual: number, expected: number, epsilon = 0.01, msg?: string): void {
  assert.ok(
    Math.abs(actual - expected) <= epsilon,
    `${msg ? `${msg}: ` : ''}expected ${actual} ≈ ${expected} (ε=${epsilon})`,
  );
}

test('DECK_DISPLAY_CONFIG_KEY, presets, and default config match contract', () => {
  assert.equal(DECK_DISPLAY_CONFIG_KEY, 'andyphonetool.photo_cull.deck_display_v1');
  assert.deepEqual(DEFAULT_DECK_DISPLAY_CONFIG, DECK_LAYOUT_PRESETS.balanced);

  assert.deepEqual(DECK_HUD_CHROME_LABELS, {
    floating: '自适应悬浮',
    docked: '传统分栏',
  });

  assert.deepEqual(DECK_FILMSTRIP_ORIENTATION_LABELS, {
    auto: '随方向自动',
    vertical: '固定纵向',
    horizontal: '固定横向',
  });

  assert.deepEqual(DECK_FILMSTRIP_LANDSCAPE_LABELS, {
    always_vertical: '常驻纵向表',
    slack_auto: '留白充足展开',
    collapsed: '默认折叠',
  });

  assert.deepEqual(DECK_LAYOUT_PRESETS.balanced, {
    presetId: 'balanced',
    hudChromeMode: 'floating',
    imageFit: 'contain',
    stageWidthMode: 'full',
    rejectVisualMode: 'dim',
    floatOverlaysInStage: true,
    topBarMode: 'compact',
    showExifHud: false,
    showMetaFooter: true,
    filmstripMode: 'always',
    filmstripOrientation: 'auto',
    filmstripLandscapePolicy: 'always_vertical',
    showProgressLine: true,
    showTopProgressChip: true,
    showTopModeChip: true,
    showZoomLockBadge: true,
    showZoomMinimap: true,
    showUndoChip: true,
    hudAutoFadeOnInteract: true,
    showFacePill: true,
    showCardBadges: true,
    actionDockMode: 'full',
    showResumeBanner: true,
    showCloudAutoJumpToast: true,
    localAlbumDockDefaultOpen: true,
  });

  assert.deepEqual(DECK_LAYOUT_PRESETS.immersive, {
    presetId: 'immersive',
    hudChromeMode: 'floating',
    imageFit: 'smart',
    stageWidthMode: 'full',
    rejectVisualMode: 'dim',
    floatOverlaysInStage: true,
    topBarMode: 'compact',
    showExifHud: false,
    showMetaFooter: false,
    filmstripMode: 'burst_only',
    filmstripOrientation: 'auto',
    filmstripLandscapePolicy: 'slack_auto',
    showProgressLine: true,
    showTopProgressChip: true,
    showTopModeChip: false,
    showZoomLockBadge: true,
    showZoomMinimap: true,
    showUndoChip: false,
    hudAutoFadeOnInteract: true,
    showFacePill: true,
    showCardBadges: false,
    actionDockMode: 'icons_only',
    showResumeBanner: false,
    showCloudAutoJumpToast: true,
    localAlbumDockDefaultOpen: false,
  });

  assert.deepEqual(DECK_LAYOUT_PRESETS.professional, {
    presetId: 'professional',
    hudChromeMode: 'floating',
    imageFit: 'contain',
    stageWidthMode: 'full',
    rejectVisualMode: 'dim',
    floatOverlaysInStage: true,
    topBarMode: 'full',
    showExifHud: true,
    showMetaFooter: true,
    filmstripMode: 'always',
    filmstripOrientation: 'auto',
    filmstripLandscapePolicy: 'always_vertical',
    showProgressLine: true,
    showTopProgressChip: true,
    showTopModeChip: true,
    showZoomLockBadge: true,
    showZoomMinimap: true,
    showUndoChip: true,
    hudAutoFadeOnInteract: true,
    showFacePill: true,
    showCardBadges: true,
    actionDockMode: 'full',
    showResumeBanner: true,
    showCloudAutoJumpToast: true,
    localAlbumDockDefaultOpen: true,
  });
});

test('sanitizeDeckDisplayConfig, detectDeckLayoutPreset, patchDeckDisplayConfig, applyDeckLayoutPreset, and formatDeckDisplaySummary', () => {
  assert.deepEqual(sanitizeDeckDisplayConfig(null), DEFAULT_DECK_DISPLAY_CONFIG);
  assert.deepEqual(sanitizeDeckDisplayConfig('corrupt'), DEFAULT_DECK_DISPLAY_CONFIG);
  assert.deepEqual(sanitizeDeckDisplayConfig([]), DEFAULT_DECK_DISPLAY_CONFIG);

  // Wrong presetId is auto-corrected from actual fields
  const autoBalanced = sanitizeDeckDisplayConfig({
    ...DECK_LAYOUT_PRESETS.balanced,
    presetId: 'immersive',
  });
  assert.equal(autoBalanced.presetId, 'balanced');

  // Invalid fields fall back safely and detect matching preset
  const partialInvalid = sanitizeDeckDisplayConfig({
    presetId: 'professional',
    hudChromeMode: 'overlay',
    imageFit: 'stretch',
    stageWidthMode: 'wide',
    floatOverlaysInStage: 'yes',
    topBarMode: 'mini',
    showExifHud: 1,
    showMetaFooter: 'true',
    filmstripMode: 'never',
    filmstripOrientation: 'diagonal',
    filmstripLandscapePolicy: 'floating',
    showProgressLine: 'yes',
    showTopProgressChip: 1,
    showTopModeChip: null,
    showZoomLockBadge: 'true',
    showZoomMinimap: 'yes',
    showUndoChip: 0,
    hudAutoFadeOnInteract: 'no',
    showFacePill: null,
    showCardBadges: undefined,
    actionDockMode: 'compact',
    showResumeBanner: 'no',
    showCloudAutoJumpToast: 0,
    localAlbumDockDefaultOpen: 'false',
  });
  assert.deepEqual(partialInvalid, DEFAULT_DECK_DISPLAY_CONFIG);

  // Legacy payloads missing hudChromeMode & new fields fall back to defaults
  const {
    hudChromeMode: _omitBalanced,
    filmstripOrientation: _omitOri,
    filmstripLandscapePolicy: _omitPol,
    showProgressLine: _omitPl,
    showTopProgressChip: _omitTpc,
    showTopModeChip: _omitTmc,
    showZoomLockBadge: _omitZlb,
    showZoomMinimap: _omitZmm,
    showUndoChip: _omitUc,
    hudAutoFadeOnInteract: _omitFade,
    ...legacyBalanced
  } = DECK_LAYOUT_PRESETS.balanced;
  const sanitizedLegacyBalanced = sanitizeDeckDisplayConfig(legacyBalanced);
  assert.equal(sanitizedLegacyBalanced.hudChromeMode, 'floating');
  assert.equal(sanitizedLegacyBalanced.filmstripOrientation, 'auto');
  assert.equal(sanitizedLegacyBalanced.filmstripLandscapePolicy, 'always_vertical');
  assert.equal(sanitizedLegacyBalanced.showProgressLine, true);
  assert.equal(sanitizedLegacyBalanced.showTopProgressChip, true);
  assert.equal(sanitizedLegacyBalanced.showTopModeChip, true);
  assert.equal(sanitizedLegacyBalanced.showZoomLockBadge, true);
  assert.equal(sanitizedLegacyBalanced.showZoomMinimap, true);
  assert.equal(sanitizedLegacyBalanced.showUndoChip, true);
  assert.equal(sanitizedLegacyBalanced.hudAutoFadeOnInteract, true);
  assert.equal(sanitizedLegacyBalanced.presetId, 'balanced');

  const {
    hudChromeMode: _omitProf,
    showZoomMinimap: _omitProfMinimap,
    ...legacyProfessional
  } = DECK_LAYOUT_PRESETS.professional;
  const sanitizedLegacyProf = sanitizeDeckDisplayConfig(legacyProfessional);
  assert.equal(sanitizedLegacyProf.hudChromeMode, 'floating');
  assert.equal(sanitizedLegacyProf.showZoomMinimap, true);
  assert.equal(sanitizedLegacyProf.presetId, 'professional');

  // Explicit legacy docked values remain supported as 'custom'
  const explicitDockedProf = sanitizeDeckDisplayConfig({
    ...DECK_LAYOUT_PRESETS.professional,
    hudChromeMode: 'docked',
    stageWidthMode: 'framed',
    floatOverlaysInStage: false,
  });
  assert.equal(explicitDockedProf.hudChromeMode, 'docked');
  assert.equal(explicitDockedProf.presetId, 'custom');

  // Explicit hudChromeMode values are preserved and influence preset detection
  const explicitDockedBalanced = patchDeckDisplayConfig(DECK_LAYOUT_PRESETS.balanced, {
    hudChromeMode: 'docked',
  });
  assert.equal(explicitDockedBalanced.hudChromeMode, 'docked');
  assert.equal(explicitDockedBalanced.presetId, 'custom');
  assert.equal(
    patchDeckDisplayConfig(explicitDockedProf, {
      hudChromeMode: 'floating',
      stageWidthMode: 'full',
      floatOverlaysInStage: true,
    }).presetId,
    'professional',
  );

  // Patching a preset transitions to custom; reverting transitions back
  const custom = patchDeckDisplayConfig(DECK_LAYOUT_PRESETS.balanced, {
    showExifHud: true,
  });
  assert.equal(custom.presetId, 'custom');
  assert.equal(custom.showExifHud, true);

  const reverted = patchDeckDisplayConfig(custom, { showExifHud: false });
  assert.equal(reverted.presetId, 'balanced');
  assert.equal(detectDeckLayoutPreset(reverted), 'balanced');

  // Applying named preset returns a copy matching that preset
  const prof = applyDeckLayoutPreset('professional');
  assert.deepEqual(prof, DECK_LAYOUT_PRESETS.professional);
  assert.notEqual(prof, DECK_LAYOUT_PRESETS.professional);

  const customFromImm = applyDeckLayoutPreset('custom', DECK_LAYOUT_PRESETS.immersive);
  assert.equal(customFromImm.presetId, 'custom');
  assert.equal(customFromImm.imageFit, 'smart');

  assert.equal(
    formatDeckDisplaySummary(DECK_LAYOUT_PRESETS.balanced),
    '均衡审片 · 贴边全宽 · 完整原图',
  );
  assert.equal(
    formatDeckDisplaySummary(DECK_LAYOUT_PRESETS.immersive),
    '沉浸看图 · 贴边全宽 · 智能铺满',
  );
  assert.equal(
    formatDeckDisplaySummary(DECK_LAYOUT_PRESETS.professional),
    '专业全显 · 贴边全宽 · 完整原图',
  );
  assert.equal(
    formatDeckDisplaySummary(custom),
    '自定义 · 贴边全宽 · 完整原图',
  );

  // countVisibleHudComponents tracks 15 items in local mode and 14 in NAS mode
  assert.deepEqual(countVisibleHudComponents(DECK_LAYOUT_PRESETS.balanced), {
    visible: 14,
    total: 15,
  });
  assert.deepEqual(
    countVisibleHudComponents(DECK_LAYOUT_PRESETS.balanced, { isNasMode: true }),
    { visible: 13, total: 14 },
  );
  assert.deepEqual(countVisibleHudComponents(DECK_LAYOUT_PRESETS.immersive), {
    visible: 8,
    total: 15,
  });
  assert.deepEqual(
    countVisibleHudComponents(DECK_LAYOUT_PRESETS.immersive, { isNasMode: true }),
    { visible: 8, total: 14 },
  );
  assert.deepEqual(countVisibleHudComponents(DECK_LAYOUT_PRESETS.professional), {
    visible: 15,
    total: 15,
  });
  assert.deepEqual(
    countVisibleHudComponents(DECK_LAYOUT_PRESETS.professional, { isNasMode: true }),
    { visible: 14, total: 14 },
  );
  assert.deepEqual(
    countVisibleHudComponents(
      patchDeckDisplayConfig(DECK_LAYOUT_PRESETS.balanced, {
        filmstripMode: 'hidden',
        actionDockMode: 'hidden',
        showProgressLine: false,
      }),
      { isNasMode: true },
    ),
    { visible: 10, total: 14 },
  );
});

test('resolveEffectiveImageFit handles contain, cover, smart, forceContain, and invalid dimensions', () => {
  // Explicit modes
  assert.equal(resolveEffectiveImageFit('contain', 3000, 2000, 1024, 768), 'contain');
  assert.equal(resolveEffectiveImageFit('cover', 3000, 2000, 768, 1024), 'cover');

  // forceContain overrides cover and smart
  assert.equal(
    resolveEffectiveImageFit('cover', 3000, 2000, 1024, 768, { forceContain: true }),
    'contain',
  );
  assert.equal(
    resolveEffectiveImageFit('smart', 3000, 2000, 1024, 768, { forceContain: true }),
    'contain',
  );

  // Zero / negative / non-finite dimensions fall back to contain
  assert.equal(resolveEffectiveImageFit('smart', 0, 2000, 1024, 768), 'contain');
  assert.equal(resolveEffectiveImageFit('smart', 3000, 0, 1024, 768), 'contain');
  assert.equal(resolveEffectiveImageFit('smart', 3000, 2000, 0, 768), 'contain');
  assert.equal(resolveEffectiveImageFit('smart', 3000, 2000, 1024, -1), 'contain');
  assert.equal(resolveEffectiveImageFit('smart', Number.NaN, 2000, 1024, 768), 'contain');

  // 3:2 landscape photo on iPad landscape (4:3): cropLoss = 1 - (4/3)/(3/2) = 1/9 ≈ 11.1% <= 18% -> cover
  assert.equal(resolveEffectiveImageFit('smart', 6000, 4000, 1024, 768), 'cover');
  // 3:2 landscape photo on iPad portrait (3:4): orientation mismatch -> contain
  assert.equal(resolveEffectiveImageFit('smart', 6000, 4000, 768, 1024), 'contain');

  // 2:3 portrait photo on iPad portrait (3:4): cropLoss = 1 - (2/3)/(3/4) = 1/9 ≈ 11.1% <= 18% -> cover
  assert.equal(resolveEffectiveImageFit('smart', 4000, 6000, 768, 1024), 'cover');
  // 2:3 portrait photo on iPad landscape (4:3): orientation mismatch -> contain
  assert.equal(resolveEffectiveImageFit('smart', 4000, 6000, 1024, 768), 'contain');

  // 16:9 landscape photo on iPad landscape (4:3): cropLoss = 1 - (4/3)/(16/9) = 25% > 18% -> contain
  assert.equal(resolveEffectiveImageFit('smart', 1920, 1080, 1024, 768), 'contain');
  // 16:9 portrait photo on 9:19.5 iPhone: cropLoss = 1 - (9/19.5)/(9/16) ≈ 17.95% <= 18% -> cover
  assert.equal(resolveEffectiveImageFit('smart', 1080, 1920, 390, 845), 'cover');
});

test('computeFittedImageSize and computeMaxPanBounds behave correctly for contain vs cover', () => {
  // 3:2 photo (6000x4000) in 4:3 viewport (800x600)
  const contain = computeFittedImageSize(800, 600, 6000, 4000, 'contain');
  approxEqual(contain.fitW, 800);
  approxEqual(contain.fitH, 533.33, 0.05);

  const defaultContain = computeFittedImageSize(800, 600, 6000, 4000);
  approxEqual(defaultContain.fitW, contain.fitW);
  approxEqual(defaultContain.fitH, contain.fitH);

  const cover = computeFittedImageSize(800, 600, 6000, 4000, 'cover');
  approxEqual(cover.fitW, 900);
  approxEqual(cover.fitH, 600);

  // At scale = 1.0: contain has 0 pan; cover has non-zero pan on cropped X axis!
  const containBounds1x = computeMaxPanBounds(1.0, 800, 600, 6000, 4000, 'contain');
  assert.deepEqual(containBounds1x, { maxPanX: 0, maxPanY: 0 });

  const coverBounds1x = computeMaxPanBounds(1.0, 800, 600, 6000, 4000, 'cover');
  approxEqual(coverBounds1x.maxPanX, 50, 0.01, 'cover X pan at 1x');
  approxEqual(coverBounds1x.maxPanY, 0, 0.01, 'cover Y pan at 1x');

  // Clamping at scale = 1.0 under cover allows sliding up to ±50 on X and clamps Y to 0
  const clampedCover1x = clampZoomPan(90, -20, 1.0, 800, 600, 6000, 4000, 'cover');
  approxEqual(clampedCover1x.panX, 50);
  approxEqual(clampedCover1x.panY, 0);

  // Portrait photo in portrait viewport with taller crop (2:3 in 3:4 -> crop on Y? No, 2/3 < 3/4 so cover fills width -> taller height -> crop on Y!)
  const coverPortrait = computeFittedImageSize(600, 800, 4000, 6000, 'cover');
  approxEqual(coverPortrait.fitW, 600);
  approxEqual(coverPortrait.fitH, 900);
  const coverPortraitBounds1x = computeMaxPanBounds(1.0, 600, 800, 4000, 6000, 'cover');
  approxEqual(coverPortraitBounds1x.maxPanX, 0);
  approxEqual(coverPortraitBounds1x.maxPanY, 50);

  // Rubber shrink below 1.0 returns 0 bounds even for cover
  assert.deepEqual(computeMaxPanBounds(0.9, 800, 600, 6000, 4000, 'cover'), {
    maxPanX: 0,
    maxPanY: 0,
  });

  // At 2x zoom under cover, both axes scale from cover fitSize
  const coverBounds2x = computeMaxPanBounds(2.0, 800, 600, 6000, 4000, 'cover');
  approxEqual(coverBounds2x.maxPanX, (900 * 2 - 800) / 2); // 500
  approxEqual(coverBounds2x.maxPanY, (600 * 2 - 600) / 2); // 300

  // Anchor round-trip & double-tap & pinch respect cover fitMode
  const dt = computeDoubleTapTransform({
    currentScale: 1.0,
    targetZoomScale: 2.0,
    tapX: 800,
    tapY: 300,
    viewportW: 800,
    viewportH: 600,
    imageW: 6000,
    imageH: 4000,
    fitMode: 'cover',
  });
  approxEqual(dt.scale, 2.0);
  approxEqual(dt.panX, -400);

  const anchor1x = extractNormalizedZoomAnchor({
    scale: 1.0,
    panX: -50,
    panY: 0,
    viewportW: 800,
    viewportH: 600,
    imageW: 6000,
    imageH: 4000,
    fitMode: 'cover',
  });
  approxEqual(anchor1x.scale, 1.0);
  approxEqual(anchor1x.focusX, 0.5 + 50 / 900, 0.001);

  const restored1x = resolveManualAnchorTransform({
    anchor: anchor1x,
    viewportW: 800,
    viewportH: 600,
    imageW: 6000,
    imageH: 4000,
    fitMode: 'cover',
  });
  approxEqual(restored1x.panX, -50, 0.5);

  const pinchCover1x = computePinchTransform({
    startScale: 1.0,
    startPanX: 40,
    startPanY: 0,
    startFocalX: 400,
    startFocalY: 300,
    currentFocalX: 400,
    currentFocalY: 300,
    gestureScale: 1.0,
    viewportW: 800,
    viewportH: 600,
    imageW: 6000,
    imageH: 4000,
    fitMode: 'cover',
  });
  approxEqual(pinchCover1x.panX, 40);
  approxEqual(pinchCover1x.panY, 0);
});

test('computeFaceFocusTransform and findMagneticFaceAtTap respect cover fitMode', () => {
  // 3:2 photo (6000x4000) in 4:3 viewport (800x600)
  // contain: fitW=800, fitH=533.33, offsetX=0, offsetY=33.33
  // cover:   fitW=900, fitH=600,    offsetX=-50, offsetY=0
  const leftEdgeFace: DetectedFace = {
    index: 1,
    box: { x: 0.05, y: 0.35, width: 0.1, height: 0.15 },
    center: { x: 0.1, y: 0.425 },
    eyeCenter: { x: 0.1, y: 0.4 },
    blinkSuspected: false,
    confidence: 0.98,
  };

  // Under cover, face center X in viewport px = -50 + 0.1 * 900 = 40
  // Under contain, face center X in viewport px = 0 + 0.1 * 800 = 80
  // Tap at x = 20, y = 255:
  //   cover normX = (20 - (-50)) / 900 = 0.0778 -> inside face [0.02, 0.18] (1.6x box)
  //   contain normX = 20 / 800 = 0.025 -> still inside or edge; let's check at x = 10
  //   cover normX = 60/900 = 0.0667 (inside [0.02, 0.18])
  //   contain normX = 10/800 = 0.0125 (outside [0.02, 0.18]!)
  const hitUnderCover = findMagneticFaceAtTap({
    faces: [leftEdgeFace],
    tapX: 10,
    tapY: 255,
    viewportW: 800,
    viewportH: 600,
    imageW: 6000,
    imageH: 4000,
    fitMode: 'cover',
  });
  assert.equal(hitUnderCover?.index, 1, 'should hit face under cover mapping');

  const missUnderContain = findMagneticFaceAtTap({
    faces: [leftEdgeFace],
    tapX: 10,
    tapY: 255,
    viewportW: 800,
    viewportH: 600,
    imageW: 6000,
    imageH: 4000,
    fitMode: 'contain',
  });
  assert.equal(missUnderContain, null, 'should miss face under contain mapping');

  // computeFaceFocusTransform computes different pan bounds & target under cover vs contain
  const focusCover = computeFaceFocusTransform({
    face: leftEdgeFace,
    viewportW: 800,
    viewportH: 600,
    imageW: 6000,
    imageH: 4000,
    fitMode: 'cover',
    overrideScale: 2.0,
  });
  const focusContain = computeFaceFocusTransform({
    face: leftEdgeFace,
    viewportW: 800,
    viewportH: 600,
    imageW: 6000,
    imageH: 4000,
    fitMode: 'contain',
    overrideScale: 2.0,
  });
  const coverBounds = computeMaxPanBounds(2.0, 800, 600, 6000, 4000, 'cover');
  const containBounds = computeMaxPanBounds(2.0, 800, 600, 6000, 4000, 'contain');

  approxEqual(focusCover.panX, coverBounds.maxPanX); // 500
  approxEqual(focusContain.panX, containBounds.maxPanX); // 400
  assert.ok(focusCover.panX > focusContain.panX);
});

test('buildDeckCardCoverCandidates deduplicates and preserves multi-tier fallback priority', () => {
  const candidates = buildDeckCardCoverCandidates({
    uri: ' file:///local/xl.jpg ',
    previewUri: 'file:///local/xl.jpg',
    previewFallbackUris: ['https://nas/xl-1', '  ', 'https://nas/xl-2'],
    thumbUri: 'https://nas/xl-2',
    thumbFallbackUris: ['https://nas/m-1', 'https://nas/sm-1', 'https://nas/m-1'],
  });

  assert.deepEqual(candidates, [
    'file:///local/xl.jpg',
    'https://nas/xl-1',
    'https://nas/xl-2',
    'https://nas/m-1',
    'https://nas/sm-1',
  ]);
});

test('hasEffectiveCardAnnotation and resolveDeckSkipStampLabel distinguish marked vs unmarked cards', () => {
  // Unmarked local & NAS 0-star cards show temporary skip copy
  assert.equal(hasEffectiveCardAnnotation({ reviewBadge: null, assetRating: undefined }), false);
  assert.equal(hasEffectiveCardAnnotation({ reviewBadge: null, assetRating: 0 }), false);
  assert.equal(
    resolveDeckSkipStampLabel({ reviewBadge: null, assetRating: 0 }),
    SKIP_STAMP_UNMARKED_LABEL,
  );
  assert.equal(SKIP_STAMP_UNMARKED_LABEL, '暂跳过 · 稍后回看');

  // Marked cards (kept / favorite / trash / NAS stars) show keep-marked copy
  for (const badge of [
    { label: '已保留', tone: 'success' },
    { label: '已精选', tone: 'warm' },
    { label: '已标待删', tone: 'danger' },
    { label: '1★ 淘汰', tone: 'danger' },
    { label: '3★ 入库', tone: 'success' },
    { label: '5★ 精选', tone: 'warm' },
  ]) {
    assert.equal(hasEffectiveCardAnnotation({ reviewBadge: badge }), true, badge.label);
    assert.equal(
      resolveDeckSkipStampLabel({ reviewBadge: badge }),
      SKIP_STAMP_KEEP_MARKED_LABEL,
    );
  }
  assert.equal(SKIP_STAMP_KEEP_MARKED_LABEL, '保持已标 · 下一张');

  // NAS server rating > 0 without session badge still counts as marked
  assert.equal(hasEffectiveCardAnnotation({ reviewBadge: null, assetRating: 4 }), true);
  assert.equal(
    resolveDeckSkipStampLabel({ reviewBadge: null, assetRating: 4 }),
    '保持已标 · 下一张',
  );

  // Explicit unmark / 0-star / skip badge labels are treated as unmarked even if stale rating > 0
  assert.equal(
    hasEffectiveCardAnnotation({
      reviewBadge: { label: '0★ 未标星', tone: 'neutral' },
      assetRating: 5,
    }),
    false,
  );
  assert.equal(
    resolveDeckSkipStampLabel({
      reviewBadge: { label: '本轮跳过', tone: 'accent' },
      assetRating: 0,
    }),
    '暂跳过 · 稍后回看',
  );

  // Explicit boolean prop override takes precedence
  assert.equal(
    resolveDeckSkipStampLabel({
      hasEffectiveMark: false,
      reviewBadge: { label: '3★ 入库', tone: 'success' },
      assetRating: 3,
    }),
    '暂跳过 · 稍后回看',
  );
  assert.equal(
    resolveDeckSkipStampLabel({
      hasEffectiveMark: true,
      reviewBadge: null,
      assetRating: 0,
    }),
    '保持已标 · 下一张',
  );
});
