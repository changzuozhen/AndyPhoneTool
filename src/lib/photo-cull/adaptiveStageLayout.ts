/**
 * 相册滑卡整理（/tools/photo-cull）纯函数自适应空间规则引擎。
 * 零 React / React Native / Expo 依赖，核心函数均标注 `'worklet';` 以兼容 Reanimated UI 线程与 `node --test`。
 *
 * 三条正交法则：
 * 1. 肌肉记忆锚点法则：仅依据视口比例与宽度决定主控坞位置（bottom_island / right_rail），绝不随单张照片横竖跳变。
 * 2. 天然留白预算法则：依据 contain/cover 后四边留白 slackX / slackY 决定次级组件展开、折叠微胶囊或隐藏。
 * 3. 光学交叠与热区排除法则：基于 photoRect 与 HUD 组件包围盒计算 overlapsPhoto（驱动 Liquid Glass regular/clear 切档）及动态边缘热区排除框 exclusions。
 */

export const DOCK_RIGHT_RAIL_RATIO = 1.08;
export const DOCK_RIGHT_RAIL_MIN_WIDTH = 560;
export const BOTTOM_ISLAND_MAX_WIDTH = 520;
export const RIGHT_RAIL_WIDTH = 56;
export const TOP_HEADER_HEIGHT = 44;
export const TOP_QUICK_FILTER_ROW_HEIGHT = 34;
export const BOTTOM_DOCK_HEIGHT = 60;
export const LOCAL_ALBUM_DOCK_HEIGHT = 76;
export const FILMSTRIP_BOTTOM_MIN_SLACK_Y = 132;
export const FILMSTRIP_LEFT_MIN_SLACK_X = 96;
export const META_BOTTOM_FULL_MIN_SLACK_Y = 164;
export const META_LEFT_FULL_MIN_SLACK_X = 140;

const HORIZONTAL_FILMSTRIP_HEIGHT = 58;
const VERTICAL_FILMSTRIP_WIDTH = 68;
const COMPACT_CHIP_HEIGHT = 28;
const META_FULL_HEIGHT = 26;
const META_EXIF_EXTRA_HEIGHT = 24;
const LEFT_META_CARD_WIDTH = 124;
const LEFT_META_CARD_HEIGHT = 96;
const STACK_GAP = 6;
const EDGE_MARGIN = 6;
const TOP_HEADER_MARGIN_TOP = 8;

export type DockPlacement = 'bottom_island' | 'right_rail';

export type FilmstripLayoutMode =
  | 'hidden'
  | 'horizontal_bar'
  | 'vertical_rail'
  | 'collapsed_chip';

export type MetaFooterLayoutMode = 'hidden' | 'full' | 'compact_chip' | 'left_card';

export interface AdaptiveInsets {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export interface AdaptiveStageInput {
  viewportW: number;
  viewportH: number;
  insets?: Partial<AdaptiveInsets>;
  photoW: number;
  photoH: number;
  isBurst?: boolean;
  filmstripManuallyExpanded?: boolean;
  hudVisible?: boolean;
  filmstripMode?: 'always' | 'burst_only' | 'hidden';
  filmstripOrientation?: 'auto' | 'vertical' | 'horizontal';
  filmstripLandscapePolicy?: 'always_vertical' | 'slack_auto' | 'collapsed';
  actionDockMode?: 'full' | 'icons_only' | 'hidden';
  showProgressLine?: boolean;
  showTopProgressChip?: boolean;
  showTopModeChip?: boolean;
  showZoomLockBadge?: boolean;
  showUndoChip?: boolean;
  showMetaFooter?: boolean;
  showExifHud?: boolean;
  hasTopQuickFilterRow?: boolean;
  hasLocalAlbumDock?: boolean;
  fitMode?: 'contain' | 'cover';
  hudChromeMode?: 'floating' | 'docked';
}

export interface AdaptiveHudOverlaps {
  topHeader: boolean;
  bottomDock: boolean;
  rightRail: boolean;
  filmstrip: boolean;
  metaFooter: boolean;
}

export interface AdaptiveEdgeTapExclusions {
  topExclusionH: number;
  bottomExclusionH: number;
  leftExclusionW: number;
  rightExclusionW: number;
}

export interface StageRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface AdaptiveStageLayout {
  dockPlacement: DockPlacement;
  fitW: number;
  fitH: number;
  photoRect: StageRect & { width: number; height: number };
  slackX: number;
  slackY: number;
  slackTop: number;
  slackBottom: number;
  slackLeft: number;
  slackRight: number;
  dockWidth: number;
  filmstripMode: FilmstripLayoutMode;
  filmstripCollapsed: boolean;
  metaMode: MetaFooterLayoutMode;
  metaCollapsed: boolean;
  showExifInLeftRail: boolean;
  showExifInBottom: boolean;
  topBarSplit: boolean;
  overlapsPhoto: AdaptiveHudOverlaps;
  exclusions: AdaptiveEdgeTapExclusions;
}

function sanitizePositive(value: number): number {
  'worklet';
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function sanitizeInset(value?: number): number {
  'worklet';
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

function rectsOverlap(a: StageRect, b: StageRect): boolean {
  'worklet';
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

/**
 * 根据组件是否与照片像素发生交叠，自动切换原生 Liquid Glass 光学档位：
 * - `false`（停留在纯黑边留白内）：`'regular'` 沉稳暗房质感
 * - `true`（浮在照片画面上方）：`'clear'` 高透媒体档
 */
export function resolveHudGlassStyle(overlapsPhoto: boolean): 'regular' | 'clear' {
  'worklet';
  return overlapsPhoto ? 'clear' : 'regular';
}

/**
 * 计算当前视口与照片组合下的统一自适应舞台布局。
 */
export function computeAdaptiveStageLayout(
  input: AdaptiveStageInput,
): AdaptiveStageLayout {
  'worklet';
  const safeVW = sanitizePositive(input.viewportW);
  const safeVH = sanitizePositive(input.viewportH);
  const safeTop = sanitizeInset(input.insets?.top);
  const safeBottom = sanitizeInset(input.insets?.bottom);
  const safeLeft = sanitizeInset(input.insets?.left);
  const safeRight = sanitizeInset(input.insets?.right);
  const safePhotoW = sanitizePositive(input.photoW);
  const safePhotoH = sanitizePositive(input.photoH);

  const fitMode = input.fitMode ?? 'contain';
  const hudChromeMode = input.hudChromeMode ?? 'floating';
  const hudVisible = input.hudVisible !== false;
  const isBurst = Boolean(input.isBurst);
  const manuallyExpanded = Boolean(input.filmstripManuallyExpanded);
  const filmstripPref = input.filmstripMode ?? 'always';
  const filmstripOrientation = input.filmstripOrientation ?? 'auto';
  const filmstripLandscapePolicy = input.filmstripLandscapePolicy ?? 'always_vertical';
  const actionDockVisible = (input.actionDockMode ?? 'full') !== 'hidden';
  const showTopProgressChip = input.showTopProgressChip !== false;
  const showTopModeChip = input.showTopModeChip !== false;
  const showZoomLockBadge = input.showZoomLockBadge !== false;
  const showMetaFooter = input.showMetaFooter !== false;
  const showExifHud = Boolean(input.showExifHud);
  const hasTopQuickFilterRow = Boolean(input.hasTopQuickFilterRow);
  const hasLocalAlbumDock = Boolean(input.hasLocalAlbumDock);

  // 法则 1：肌肉记忆锚点法则（仅看视口尺寸与比例，绝不看单张照片横竖）
  const dockPlacement: DockPlacement =
    safeVW > safeVH * DOCK_RIGHT_RAIL_RATIO && safeVW >= DOCK_RIGHT_RAIL_MIN_WIDTH
      ? 'right_rail'
      : 'bottom_island';

  const dockWidth =
    dockPlacement === 'right_rail'
      ? RIGHT_RAIL_WIDTH
      : Math.max(240, Math.min(BOTTOM_ISLAND_MAX_WIDTH, safeVW - safeLeft - safeRight - 24));

  // 计算 fit 后尺寸、photoRect 与四边留白 slackX / slackY
  let fitW = safeVW;
  let fitH = safeVH;
  let slackX = 0;
  let slackY = 0;

  if (safeVW > 0 && safeVH > 0 && safePhotoW > 0 && safePhotoH > 0) {
    const sx = safeVW / safePhotoW;
    const sy = safeVH / safePhotoH;
    const factor = fitMode === 'cover' ? Math.max(sx, sy) : Math.min(sx, sy);
    fitW = safePhotoW * factor;
    fitH = safePhotoH * factor;
    if (fitMode === 'cover') {
      slackX = 0;
      slackY = 0;
    } else {
      slackX = Math.max(0, (safeVW - fitW) / 2);
      slackY = Math.max(0, (safeVH - fitH) / 2);
    }
  }

  const photoLeft = (safeVW - fitW) / 2;
  const photoTop = (safeVH - fitH) / 2;
  const photoRect = {
    left: photoLeft,
    top: photoTop,
    right: photoLeft + fitW,
    bottom: photoTop + fitH,
    width: fitW,
    height: fitH,
  };

  // 传统独立分栏模式（docked）
  if (hudChromeMode === 'docked') {
    const dockedOrient: FilmstripLayoutMode =
      filmstripOrientation === 'vertical' ? 'vertical_rail' : 'horizontal_bar';
    let dockedFilmstripMode: FilmstripLayoutMode = 'hidden';
    if (filmstripPref === 'always') {
      dockedFilmstripMode = dockedOrient;
    } else if (filmstripPref === 'burst_only' && (isBurst || manuallyExpanded)) {
      dockedFilmstripMode = dockedOrient;
    }

    return {
      dockPlacement,
      fitW,
      fitH,
      photoRect,
      slackX,
      slackY,
      slackTop: slackY,
      slackBottom: slackY,
      slackLeft: slackX,
      slackRight: slackX,
      dockWidth,
      filmstripMode: dockedFilmstripMode,
      filmstripCollapsed: false,
      metaMode: showMetaFooter ? 'full' : 'hidden',
      metaCollapsed: false,
      showExifInLeftRail: false,
      showExifInBottom: showExifHud,
      topBarSplit: false,
      overlapsPhoto: {
        topHeader: false,
        bottomDock: false,
        rightRail: false,
        filmstrip: false,
        metaFooter: false,
      },
      exclusions: {
        topExclusionH: 0,
        bottomExclusionH: 0,
        leftExclusionW: 0,
        rightExclusionW: 0,
      },
    };
  }

  // 法则 2：天然留白预算分配法则（floating）
  const topBarSplit = true;

  const resolvedOrientation: 'horizontal' | 'vertical' =
    filmstripOrientation === 'vertical'
      ? 'vertical'
      : filmstripOrientation === 'horizontal'
        ? 'horizontal'
        : dockPlacement === 'right_rail'
          ? 'vertical'
          : 'horizontal';

  let filmstripMode: FilmstripLayoutMode;
  if (filmstripPref === 'hidden') {
    filmstripMode = 'hidden';
  } else if (resolvedOrientation === 'vertical' && dockPlacement === 'right_rail') {
    if (isBurst || manuallyExpanded) {
      filmstripMode = 'vertical_rail';
    } else if (filmstripPref === 'burst_only') {
      filmstripMode = 'hidden';
    } else if (filmstripLandscapePolicy === 'always_vertical') {
      filmstripMode = 'vertical_rail';
    } else if (filmstripLandscapePolicy === 'collapsed') {
      filmstripMode = 'collapsed_chip';
    } else {
      filmstripMode =
        slackX >= FILMSTRIP_LEFT_MIN_SLACK_X ? 'vertical_rail' : 'collapsed_chip';
    }
  } else if (resolvedOrientation === 'vertical' && dockPlacement === 'bottom_island') {
    if (isBurst || manuallyExpanded || filmstripPref === 'always') {
      filmstripMode = 'vertical_rail';
    } else {
      filmstripMode = 'hidden';
    }
  } else {
    if (isBurst || manuallyExpanded) {
      filmstripMode = 'horizontal_bar';
    } else if (filmstripPref === 'burst_only') {
      filmstripMode = 'hidden';
    } else if (dockPlacement === 'bottom_island') {
      filmstripMode =
        slackY >= FILMSTRIP_BOTTOM_MIN_SLACK_Y ? 'horizontal_bar' : 'collapsed_chip';
    } else {
      filmstripMode = 'horizontal_bar';
    }
  }

  const filmstripCollapsed = filmstripMode === 'collapsed_chip';

  let metaMode: MetaFooterLayoutMode;
  if (!showMetaFooter) {
    metaMode = 'hidden';
  } else if (dockPlacement === 'bottom_island') {
    metaMode = slackY >= META_BOTTOM_FULL_MIN_SLACK_Y ? 'full' : 'compact_chip';
  } else {
    metaMode = slackX >= META_LEFT_FULL_MIN_SLACK_X ? 'left_card' : 'compact_chip';
  }

  const metaCollapsed = metaMode === 'compact_chip';
  const showExifInLeftRail =
    showExifHud && dockPlacement === 'right_rail' && slackX >= META_LEFT_FULL_MIN_SLACK_X;
  const showExifInBottom =
    showExifHud && dockPlacement === 'bottom_island' && slackY >= META_BOTTOM_FULL_MIN_SLACK_Y;

  // 法则 3：组件几何交叠 overlapsPhoto 与动态边缘热区排除框 exclusions
  const usableW = Math.max(0, safeVW - safeLeft - safeRight);

  // 分体顶栏左右胶囊包围盒（含可选顶栏次行快捷筛选条）
  const headerTop = safeTop + TOP_HEADER_MARGIN_TOP;
  const headerBottom = headerTop + TOP_HEADER_HEIGHT;
  const topLeftEffectiveBottom =
    headerBottom + (hasTopQuickFilterRow ? TOP_QUICK_FILTER_ROW_HEIGHT : 0);
  const hasTopStatusChips = showTopProgressChip || showTopModeChip || showZoomLockBadge;
  const leftCapW = hasTopStatusChips
    ? Math.min(180, Math.max(110, usableW * 0.36))
    : Math.min(96, Math.max(64, usableW * 0.22));
  const rightCapW = hasTopStatusChips
    ? Math.min(220, Math.max(120, usableW * 0.42))
    : Math.min(56, Math.max(44, usableW * 0.14));
  const topLeftRect: StageRect = {
    left: safeLeft + 12,
    top: headerTop,
    right:
      safeLeft +
      12 +
      (hasTopQuickFilterRow
        ? Math.min(Math.max(0, usableW - 24), Math.max(leftCapW, 220))
        : leftCapW),
    bottom: topLeftEffectiveBottom,
  };
  const topRightRect: StageRect = {
    left: safeVW - safeRight - 12 - rightCapW,
    top: headerTop,
    right: safeVW - safeRight - 12,
    bottom: headerBottom,
  };
  const overlapsTopHeader =
    safeVW > 0 &&
    safeVH > 0 &&
    (rectsOverlap(photoRect, topLeftRect) ||
      (hasTopStatusChips && rectsOverlap(photoRect, topRightRect)));

  let overlapsBottomDock = false;
  let overlapsRightRail = false;
  let overlapsFilmstrip = false;
  let overlapsMetaFooter = false;

  let bottomStackTop = safeVH;
  let leftStackRight = 0;

  if (dockPlacement === 'bottom_island') {
    const dockLeft = safeLeft + (usableW - dockWidth) / 2;
    const dockRight = dockLeft + dockWidth;
    let cursorBottom = safeVH - safeBottom - EDGE_MARGIN;

    if (actionDockVisible) {
      const dockTop = cursorBottom - BOTTOM_DOCK_HEIGHT;
      const bottomDockRect: StageRect = {
        left: dockLeft,
        top: dockTop,
        right: dockRight,
        bottom: cursorBottom,
      };
      overlapsBottomDock = rectsOverlap(photoRect, bottomDockRect);
      bottomStackTop = Math.min(bottomStackTop, dockTop);
      cursorBottom = dockTop - STACK_GAP;
    }

    if (hasLocalAlbumDock) {
      const albumDockTop = cursorBottom - LOCAL_ALBUM_DOCK_HEIGHT;
      const albumDockRect: StageRect = {
        left: dockLeft,
        top: albumDockTop,
        right: dockRight,
        bottom: cursorBottom,
      };
      overlapsBottomDock = overlapsBottomDock || rectsOverlap(photoRect, albumDockRect);
      bottomStackTop = Math.min(bottomStackTop, albumDockTop);
      cursorBottom = albumDockTop - STACK_GAP;
    }

    // 紧凑态时胶片微胶囊与元数据短微签共用同一行
    const hasCompactRow =
      filmstripMode === 'collapsed_chip' || metaMode === 'compact_chip';

    if (filmstripMode === 'horizontal_bar') {
      const stripW = Math.min(dockWidth, Math.max(220, usableW - 24));
      const stripLeft = safeLeft + (usableW - stripW) / 2;
      const stripTop = cursorBottom - HORIZONTAL_FILMSTRIP_HEIGHT;
      const stripRect: StageRect = {
        left: stripLeft,
        top: stripTop,
        right: stripLeft + stripW,
        bottom: cursorBottom,
      };
      overlapsFilmstrip = rectsOverlap(photoRect, stripRect);
      bottomStackTop = Math.min(bottomStackTop, stripTop);
      cursorBottom = stripTop - STACK_GAP;
    } else if (filmstripMode === 'vertical_rail') {
      const leftEdgeX = safeLeft + 10;
      const leftAvailableTop = topLeftEffectiveBottom + 8;
      const maxRailSpace = Math.max(120, cursorBottom - leftAvailableTop);
      const vRailH = Math.min(420, maxRailSpace);
      const vRailTop = leftAvailableTop + Math.max(0, (maxRailSpace - vRailH) / 2);
      const vRailRect: StageRect = {
        left: leftEdgeX,
        top: vRailTop,
        right: leftEdgeX + VERTICAL_FILMSTRIP_WIDTH,
        bottom: vRailTop + vRailH,
      };
      overlapsFilmstrip = rectsOverlap(photoRect, vRailRect);
      leftStackRight = Math.max(leftStackRight, vRailRect.right);
    }

    if (metaMode === 'full') {
      const metaH = META_FULL_HEIGHT + (showExifInBottom ? META_EXIF_EXTRA_HEIGHT : 0);
      const metaTop = cursorBottom - metaH;
      const metaRect: StageRect = {
        left: dockLeft,
        top: metaTop,
        right: dockRight,
        bottom: cursorBottom,
      };
      overlapsMetaFooter = rectsOverlap(photoRect, metaRect);
      bottomStackTop = Math.min(bottomStackTop, metaTop);
      cursorBottom = metaTop - STACK_GAP;
    }

    if (hasCompactRow) {
      const rowTop = cursorBottom - COMPACT_CHIP_HEIGHT;
      const rowWidth = Math.min(dockWidth, usableW - 24);
      const rowLeft = safeLeft + (usableW - rowWidth) / 2;
      const rowRect: StageRect = {
        left: rowLeft,
        top: rowTop,
        right: rowLeft + rowWidth,
        bottom: cursorBottom,
      };
      if (filmstripMode === 'collapsed_chip') {
        overlapsFilmstrip = rectsOverlap(photoRect, rowRect);
      }
      if (metaMode === 'compact_chip') {
        overlapsMetaFooter = rectsOverlap(photoRect, rowRect);
      }
      bottomStackTop = Math.min(bottomStackTop, rowTop);
    }
  } else {
    // right_rail 布局
    if (actionDockVisible) {
      const railRight = safeVW - safeRight - EDGE_MARGIN - 2;
      const railLeft = railRight - RIGHT_RAIL_WIDTH;
      const railAvailableH = Math.max(0, safeVH - safeTop - safeBottom - 120);
      const railH = Math.min(340, Math.max(220, railAvailableH));
      const railTop = safeTop + Math.max(0, (safeVH - safeTop - safeBottom - railH) / 2);
      const rightRailRect: StageRect = {
        left: railLeft,
        top: railTop,
        right: railRight,
        bottom: railTop + railH,
      };
      overlapsRightRail = rectsOverlap(photoRect, rightRailRect);
    }

    const leftEdgeX = safeLeft + 10;
    const leftAvailableTop = topLeftEffectiveBottom + 8;
    let leftBottomEdge = safeVH - safeBottom - EDGE_MARGIN;
    if (hasLocalAlbumDock) {
      const albumRight =
        safeVW - safeRight - (actionDockVisible ? RIGHT_RAIL_WIDTH + 16 : 12);
      const albumTop = leftBottomEdge - LOCAL_ALBUM_DOCK_HEIGHT;
      const albumRect: StageRect = {
        left: leftEdgeX,
        top: albumTop,
        right: Math.max(leftEdgeX + 180, albumRight),
        bottom: leftBottomEdge,
      };
      overlapsBottomDock = overlapsBottomDock || rectsOverlap(photoRect, albumRect);
      bottomStackTop = Math.min(bottomStackTop, albumTop);
      leftBottomEdge = albumTop - STACK_GAP;
    }
    let leftCompactCursorBottom = leftBottomEdge;

    // 左侧垂直胶片列
    if (filmstripMode === 'vertical_rail') {
      const maxRailSpace = Math.max(
        120,
        leftBottomEdge - leftAvailableTop - (metaMode === 'left_card' ? LEFT_META_CARD_HEIGHT + 8 : 0),
      );
      const vRailH = Math.min(420, maxRailSpace);
      const vRailTop =
        leftAvailableTop + Math.max(0, (maxRailSpace - vRailH) / 2);
      const vRailRect: StageRect = {
        left: leftEdgeX,
        top: vRailTop,
        right: leftEdgeX + VERTICAL_FILMSTRIP_WIDTH,
        bottom: vRailTop + vRailH,
      };
      overlapsFilmstrip = rectsOverlap(photoRect, vRailRect);
      leftStackRight = Math.max(leftStackRight, vRailRect.right);
    } else if (filmstripMode === 'horizontal_bar') {
      const availWForStrip = Math.max(
        180,
        usableW - (actionDockVisible ? RIGHT_RAIL_WIDTH + 24 : 24),
      );
      const stripW = Math.min(BOTTOM_ISLAND_MAX_WIDTH, availWForStrip);
      const stripLeft =
        safeLeft +
        (usableW - (actionDockVisible ? RIGHT_RAIL_WIDTH + 16 : 0) - stripW) / 2;
      const stripTop = leftCompactCursorBottom - HORIZONTAL_FILMSTRIP_HEIGHT;
      const stripRect: StageRect = {
        left: stripLeft,
        top: stripTop,
        right: stripLeft + stripW,
        bottom: leftCompactCursorBottom,
      };
      overlapsFilmstrip = rectsOverlap(photoRect, stripRect);
      bottomStackTop = Math.min(bottomStackTop, stripTop);
      leftCompactCursorBottom = stripTop - STACK_GAP;
    }

    // 左侧参数微卡
    if (metaMode === 'left_card') {
      const cardH = LEFT_META_CARD_HEIGHT + (showExifInLeftRail ? 28 : 0);
      const cardTop = Math.max(leftAvailableTop, leftBottomEdge - cardH);
      const cardRect: StageRect = {
        left: leftEdgeX,
        top: cardTop,
        right: leftEdgeX + LEFT_META_CARD_WIDTH,
        bottom: cardTop + cardH,
      };
      overlapsMetaFooter = rectsOverlap(photoRect, cardRect);
      leftStackRight = Math.max(leftStackRight, cardRect.right);
    }

    // 左下紧凑微胶囊（当左侧留白不足以展开垂直列/参数卡时）
    if (filmstripMode === 'collapsed_chip') {
      const chipTop = leftCompactCursorBottom - COMPACT_CHIP_HEIGHT;
      const chipRect: StageRect = {
        left: leftEdgeX,
        top: chipTop,
        right: leftEdgeX + 128,
        bottom: leftCompactCursorBottom,
      };
      overlapsFilmstrip = rectsOverlap(photoRect, chipRect);
      bottomStackTop = Math.min(bottomStackTop, chipTop);
      leftCompactCursorBottom = chipTop - STACK_GAP;
    }

    if (metaMode === 'compact_chip') {
      const chipTop = leftCompactCursorBottom - COMPACT_CHIP_HEIGHT;
      const chipRect: StageRect = {
        left: leftEdgeX,
        top: chipTop,
        right: leftEdgeX + 148,
        bottom: leftCompactCursorBottom,
      };
      overlapsMetaFooter = rectsOverlap(photoRect, chipRect);
      bottomStackTop = Math.min(bottomStackTop, chipTop);
    }
  }

  const exclusions: AdaptiveEdgeTapExclusions = hudVisible
    ? {
        topExclusionH: Math.round(topLeftEffectiveBottom + 4),
        bottomExclusionH:
          bottomStackTop < safeVH ? Math.round(safeVH - bottomStackTop + 4) : 0,
        leftExclusionW: leftStackRight > 0 ? Math.round(leftStackRight + 6) : 0,
        rightExclusionW:
          dockPlacement === 'right_rail' && actionDockVisible
            ? Math.round(safeRight + RIGHT_RAIL_WIDTH + 16)
            : 0,
      }
    : {
        topExclusionH: 0,
        bottomExclusionH: 0,
        leftExclusionW: 0,
        rightExclusionW: 0,
      };

  return {
    dockPlacement,
    fitW,
    fitH,
    photoRect,
    slackX,
    slackY,
    slackTop: slackY,
    slackBottom: slackY,
    slackLeft: slackX,
    slackRight: slackX,
    dockWidth,
    filmstripMode,
    filmstripCollapsed,
    metaMode,
    metaCollapsed,
    showExifInLeftRail,
    showExifInBottom,
    topBarSplit,
    overlapsPhoto: {
      topHeader: overlapsTopHeader,
      bottomDock: overlapsBottomDock,
      rightRail: overlapsRightRail,
      filmstrip: overlapsFilmstrip,
      metaFooter: overlapsMetaFooter,
    },
    exclusions,
  };
}

export type ZoomMinimapCorner = 'top_left' | 'top_right' | 'bottom_left' | 'bottom_right';

export const ZOOM_MINIMAP_TRIGGER_SCALE = 1.08;
const ZOOM_MINIMAP_EDGE_GAP = 12;
const ZOOM_MINIMAP_HUD_GAP = 8;
const ZOOM_MINIMAP_MIN_SHORT_EDGE = 32;
const ZOOM_MINIMAP_HARD_COLLISION_PENALTY = -100;
const ZOOM_MINIMAP_SLACK_BONUS = 2.0;
const ZOOM_MINIMAP_FOCUS_DISTANCE_WEIGHT = 2.0;
const ZOOM_MINIMAP_HYSTERESIS_MARGIN = 0.15;
const ZOOM_MINIMAP_FACE_PILL_WIDTH = 116;
const ZOOM_MINIMAP_FACE_PILL_HEIGHT = 34;

const ZOOM_MINIMAP_CANDIDATE_CORNERS: readonly ZoomMinimapCorner[] = [
  'top_left',
  'top_right',
  'bottom_left',
  'bottom_right',
];

export interface ZoomMinimapPlacementInput {
  viewportW: number;
  viewportH: number;
  insets?: Partial<AdaptiveInsets>;
  photoW: number;
  photoH: number;
  fitMode: 'contain' | 'cover';
  zoomScale: number;
  focusX?: number;
  focusY?: number;
  hudVisible?: boolean;
  dockPlacement: DockPlacement;
  filmstripMode: FilmstripLayoutMode;
  metaMode?: MetaFooterLayoutMode;
  hasFacePill?: boolean;
  hasResetZoomPill?: boolean;
  hasTopQuickFilterRow?: boolean;
  hasLocalAlbumDock?: boolean;
  previousCorner?: ZoomMinimapCorner | null;
  maxEdgePt?: number;
}

export interface ZoomMinimapPlacement {
  visible: boolean;
  corner: ZoomMinimapCorner;
  width: number;
  height: number;
  frame: StageRect;
  overlapsHud: boolean;
  inSlackArea: boolean;
}

function clampUnit(value: number | undefined, fallback: number): number {
  'worklet';
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(1, Math.max(0, value));
}

/**
 * 纯函数计算放大/铺满预览小地图（Minimap）的显隐、尺寸与自动避让角点。
 *
 * 评分顺序：
 * 1. 构建安全边距与各角点候选框（避开顶栏/重置胶囊、底岛、右轨、纵向胶片表）。
 * 2. 硬碰撞惩罚：与任一活跃 HUD 包围盒（含右下角人脸胶囊、左下参数卡等）相交记 -100。
 * 3. 天然留白加分：候选框中心落在 `contain` 天然黑边内记 +2.0。
 * 4. 焦点反向选角：叠加归一化中心到关注点 `(focusX, focusY)` 的欧氏距离 `dist * 2.0`。
 * 5. 滞后防抖：`previousCorner` 无硬碰撞且分差 `< 0.15` 时保留原角点不跳变。
 */
export function computeZoomMinimapPlacement(
  input: ZoomMinimapPlacementInput,
): ZoomMinimapPlacement {
  'worklet';
  const safeVW = sanitizePositive(input.viewportW);
  const safeVH = sanitizePositive(input.viewportH);
  const safePhotoW = sanitizePositive(input.photoW);
  const safePhotoH = sanitizePositive(input.photoH);
  const fallbackCorner: ZoomMinimapCorner = input.previousCorner ?? 'top_right';

  if (safeVW <= 0 || safeVH <= 0 || safePhotoW <= 0 || safePhotoH <= 0) {
    return {
      visible: false,
      corner: fallbackCorner,
      width: 0,
      height: 0,
      frame: { left: 0, top: 0, right: 0, bottom: 0 },
      overlapsHud: false,
      inSlackArea: false,
    };
  }

  const safeZoom = Number.isFinite(input.zoomScale) ? input.zoomScale : 1;
  const visible = input.fitMode === 'cover' || safeZoom > ZOOM_MINIMAP_TRIGGER_SCALE;
  if (!visible) {
    return {
      visible: false,
      corner: fallbackCorner,
      width: 0,
      height: 0,
      frame: { left: 0, top: 0, right: 0, bottom: 0 },
      overlapsHud: false,
      inSlackArea: false,
    };
  }

  const safeTop = sanitizeInset(input.insets?.top);
  const safeBottom = sanitizeInset(input.insets?.bottom);
  const safeLeft = sanitizeInset(input.insets?.left);
  const safeRight = sanitizeInset(input.insets?.right);
  const hudVisible = input.hudVisible !== false;
  const metaMode: MetaFooterLayoutMode = input.metaMode ?? 'hidden';
  const hasFacePill = Boolean(input.hasFacePill);
  const hasResetZoomPill = Boolean(input.hasResetZoomPill);
  const hasTopQuickFilterRow = Boolean(input.hasTopQuickFilterRow);
  const hasLocalAlbumDock = Boolean(input.hasLocalAlbumDock);

  // 等比缩放尺寸计算，保证短边 ≥ 32pt 且不越界
  const requestedMaxEdge =
    typeof input.maxEdgePt === 'number' && Number.isFinite(input.maxEdgePt) && input.maxEdgePt > 0
      ? input.maxEdgePt
      : safeVW >= 600
        ? 104
        : 84;
  const maxEdge = Math.min(requestedMaxEdge, Math.max(48, Math.min(safeVW, safeVH) * 0.24));
  const ratio = safePhotoW / safePhotoH;
  let width: number;
  let height: number;
  if (ratio >= 1) {
    width = maxEdge;
    height = Math.max(ZOOM_MINIMAP_MIN_SHORT_EDGE, maxEdge / ratio);
  } else {
    height = maxEdge;
    width = Math.max(ZOOM_MINIMAP_MIN_SHORT_EDGE, maxEdge * ratio);
  }
  const availW = Math.max(0, safeVW - safeLeft - safeRight - ZOOM_MINIMAP_EDGE_GAP * 2);
  const availH = Math.max(0, safeVH - safeTop - safeBottom - ZOOM_MINIMAP_EDGE_GAP * 2);
  width = Math.round(Math.min(width, Math.max(Math.min(safeVW, ZOOM_MINIMAP_MIN_SHORT_EDGE), availW)));
  height = Math.round(Math.min(height, Math.max(Math.min(safeVH, ZOOM_MINIMAP_MIN_SHORT_EDGE), availH)));
  if (width > safeVW) width = safeVW;
  if (height > safeVH) height = safeVH;

  // 当前 fit 模式下的 photoRect（用于天然留白判断）
  const sx = safeVW / safePhotoW;
  const sy = safeVH / safePhotoH;
  const factor = input.fitMode === 'cover' ? Math.max(sx, sy) : Math.min(sx, sy);
  const fitW = safePhotoW * factor;
  const fitH = safePhotoH * factor;
  const photoRect: StageRect = {
    left: (safeVW - fitW) / 2,
    top: (safeVH - fitH) / 2,
    right: (safeVW + fitW) / 2,
    bottom: (safeVH + fitH) / 2,
  };

  // 构建活跃 HUD 包围盒集合（用于硬碰撞惩罚）
  const obstacles: StageRect[] = [];
  const headerBottom = safeTop + TOP_HEADER_MARGIN_TOP + TOP_HEADER_HEIGHT;
  const topLeftHudBottom =
    headerBottom + (hasTopQuickFilterRow ? TOP_QUICK_FILTER_ROW_HEIGHT : 0);
  if (hudVisible) {
    obstacles.push({
      left: safeLeft,
      top: safeTop,
      right: safeVW - safeRight,
      bottom: headerBottom,
    });
    if (hasTopQuickFilterRow) {
      obstacles.push({
        left: safeLeft,
        top: headerBottom,
        right: Math.min(safeVW - safeRight, safeLeft + Math.max(240, safeVW * 0.62)),
        bottom: topLeftHudBottom,
      });
    }
  } else if (hasResetZoomPill) {
    obstacles.push({
      left: safeLeft + ZOOM_MINIMAP_EDGE_GAP,
      top: safeTop + TOP_HEADER_MARGIN_TOP,
      right: safeVW - safeRight - ZOOM_MINIMAP_EDGE_GAP,
      bottom: safeTop + 44,
    });
  }

  let bottomReservedH = safeBottom + ZOOM_MINIMAP_EDGE_GAP;
  let bottomDockTop = safeVH - safeBottom - EDGE_MARGIN;
  if (hudVisible) {
    if (input.dockPlacement === 'bottom_island') {
      let cursorBottom = safeVH - safeBottom - EDGE_MARGIN;
      const dockTop = cursorBottom - BOTTOM_DOCK_HEIGHT;
      obstacles.push({
        left: safeLeft + ZOOM_MINIMAP_EDGE_GAP,
        top: dockTop,
        right: safeVW - safeRight - ZOOM_MINIMAP_EDGE_GAP,
        bottom: cursorBottom,
      });
      cursorBottom = dockTop - STACK_GAP;

      if (hasLocalAlbumDock) {
        const albumTop = cursorBottom - LOCAL_ALBUM_DOCK_HEIGHT;
        obstacles.push({
          left: safeLeft + ZOOM_MINIMAP_EDGE_GAP,
          top: albumTop,
          right: safeVW - safeRight - ZOOM_MINIMAP_EDGE_GAP,
          bottom: cursorBottom,
        });
        cursorBottom = albumTop - STACK_GAP;
      }

      if (input.filmstripMode === 'horizontal_bar') {
        const stripTop = cursorBottom - HORIZONTAL_FILMSTRIP_HEIGHT;
        obstacles.push({
          left: safeLeft + ZOOM_MINIMAP_EDGE_GAP,
          top: stripTop,
          right: safeVW - safeRight - ZOOM_MINIMAP_EDGE_GAP,
          bottom: cursorBottom,
        });
        cursorBottom = stripTop - STACK_GAP;
      }

      if (metaMode === 'full') {
        const metaTop = cursorBottom - META_FULL_HEIGHT;
        obstacles.push({
          left: safeLeft + ZOOM_MINIMAP_EDGE_GAP,
          top: metaTop,
          right: safeVW - safeRight - ZOOM_MINIMAP_EDGE_GAP,
          bottom: cursorBottom,
        });
        cursorBottom = metaTop - STACK_GAP;
      }

      if (input.filmstripMode === 'collapsed_chip' || metaMode === 'compact_chip') {
        const chipTop = cursorBottom - COMPACT_CHIP_HEIGHT;
        obstacles.push({
          left: safeLeft + ZOOM_MINIMAP_EDGE_GAP,
          top: chipTop,
          right: safeVW - safeRight - ZOOM_MINIMAP_EDGE_GAP,
          bottom: cursorBottom,
        });
        cursorBottom = chipTop - STACK_GAP;
      }

      bottomDockTop = cursorBottom;
      bottomReservedH = safeVH - cursorBottom + ZOOM_MINIMAP_HUD_GAP - STACK_GAP;
    } else {
      // right_rail
      const railRight = safeVW - safeRight - EDGE_MARGIN - 2;
      const railLeft = railRight - RIGHT_RAIL_WIDTH;
      const railAvailableH = Math.max(0, safeVH - safeTop - safeBottom - 120);
      const railH = Math.min(340, Math.max(220, railAvailableH));
      const railTop = safeTop + Math.max(0, (safeVH - safeTop - safeBottom - railH) / 2);
      obstacles.push({
        left: railLeft,
        top: railTop,
        right: railRight,
        bottom: railTop + railH,
      });

      const leftEdgeX = safeLeft + 10;
      let leftBottomEdge = safeVH - safeBottom - EDGE_MARGIN;
      if (hasLocalAlbumDock) {
        const albumTop = leftBottomEdge - LOCAL_ALBUM_DOCK_HEIGHT;
        obstacles.push({
          left: leftEdgeX,
          top: albumTop,
          right: safeVW - safeRight - RIGHT_RAIL_WIDTH - 16,
          bottom: leftBottomEdge,
        });
        bottomDockTop = albumTop - STACK_GAP;
        bottomReservedH = safeVH - albumTop + ZOOM_MINIMAP_HUD_GAP;
        leftBottomEdge = albumTop - STACK_GAP;
      }
      let leftCursorBottom = leftBottomEdge;

      if (input.filmstripMode === 'horizontal_bar') {
        const stripTop = leftCursorBottom - HORIZONTAL_FILMSTRIP_HEIGHT;
        obstacles.push({
          left: leftEdgeX,
          top: stripTop,
          right: safeVW - safeRight - RIGHT_RAIL_WIDTH - 16,
          bottom: leftCursorBottom,
        });
        bottomDockTop = stripTop - STACK_GAP;
        bottomReservedH = safeVH - stripTop + ZOOM_MINIMAP_HUD_GAP;
        leftCursorBottom = stripTop - STACK_GAP;
      }

      if (metaMode === 'left_card') {
        const cardTop = Math.max(topLeftHudBottom + 8, leftBottomEdge - LEFT_META_CARD_HEIGHT);
        obstacles.push({
          left: leftEdgeX,
          top: cardTop,
          right: leftEdgeX + LEFT_META_CARD_WIDTH,
          bottom: leftBottomEdge,
        });
      }

      if (input.filmstripMode === 'collapsed_chip') {
        const chipTop = leftCursorBottom - COMPACT_CHIP_HEIGHT;
        obstacles.push({
          left: leftEdgeX,
          top: chipTop,
          right: leftEdgeX + 128,
          bottom: leftCursorBottom,
        });
        leftCursorBottom = chipTop - STACK_GAP;
      }

      if (metaMode === 'compact_chip') {
        const chipTop = leftCursorBottom - COMPACT_CHIP_HEIGHT;
        obstacles.push({
          left: leftEdgeX,
          top: chipTop,
          right: leftEdgeX + 148,
          bottom: leftCursorBottom,
        });
      }
    }

    if (input.filmstripMode === 'vertical_rail') {
      const leftEdgeX = safeLeft + 10;
      const leftAvailableTop = topLeftHudBottom + 8;
      const leftBottomEdge =
        safeVH -
        safeBottom -
        EDGE_MARGIN -
        (hasLocalAlbumDock ? LOCAL_ALBUM_DOCK_HEIGHT + STACK_GAP : 0);
      const maxRailSpace = Math.max(
        120,
        leftBottomEdge - leftAvailableTop - (metaMode === 'left_card' ? LEFT_META_CARD_HEIGHT + 8 : 0),
      );
      const vRailH = Math.min(420, maxRailSpace);
      const vRailTop = leftAvailableTop + Math.max(0, (maxRailSpace - vRailH) / 2);
      obstacles.push({
        left: leftEdgeX,
        top: vRailTop,
        right: leftEdgeX + VERTICAL_FILMSTRIP_WIDTH,
        bottom: vRailTop + vRailH,
      });
    }
  }

  const rightAnchorLimit =
    hudVisible && input.dockPlacement === 'right_rail'
      ? safeVW - safeRight - RIGHT_RAIL_WIDTH - 16
      : safeVW - safeRight - ZOOM_MINIMAP_EDGE_GAP;

  if (hasFacePill) {
    const pillBottom = hudVisible
      ? Math.max(safeTop + ZOOM_MINIMAP_FACE_PILL_HEIGHT, bottomDockTop - ZOOM_MINIMAP_HUD_GAP)
      : safeVH - safeBottom - ZOOM_MINIMAP_EDGE_GAP;
    obstacles.push({
      left: Math.max(safeLeft, rightAnchorLimit - ZOOM_MINIMAP_FACE_PILL_WIDTH),
      top: pillBottom - ZOOM_MINIMAP_FACE_PILL_HEIGHT,
      right: rightAnchorLimit,
      bottom: pillBottom,
    });
  }

  // 计算四个角点的候选放置框
  const topY = safeTop + (hudVisible ? 56 : hasResetZoomPill ? 52 : ZOOM_MINIMAP_EDGE_GAP);
  const topLeftY =
    hudVisible && hasTopQuickFilterRow ? topY + TOP_QUICK_FILTER_ROW_HEIGHT : topY;
  const bottomY = Math.max(topY, safeVH - bottomReservedH - height);
  const leftX =
    hudVisible && input.filmstripMode === 'vertical_rail'
      ? safeLeft + VERTICAL_FILMSTRIP_WIDTH + 16
      : safeLeft + ZOOM_MINIMAP_EDGE_GAP;
  const rightX = Math.max(leftX, rightAnchorLimit - width);

  const fx = clampUnit(input.focusX, 0.5);
  const fy = clampUnit(input.focusY, 0.5);

  interface MinimapCandidate {
    corner: ZoomMinimapCorner;
    frame: StageRect;
    overlapsHud: boolean;
    inSlackArea: boolean;
    score: number;
  }

  const candidates: MinimapCandidate[] = [];
  for (let i = 0; i < ZOOM_MINIMAP_CANDIDATE_CORNERS.length; i += 1) {
    const corner = ZOOM_MINIMAP_CANDIDATE_CORNERS[i];
    const isLeft = corner === 'top_left' || corner === 'bottom_left';
    const isTop = corner === 'top_left' || corner === 'top_right';
    const left = Math.round(isLeft ? leftX : rightX);
    const candidateTopY = corner === 'top_left' ? topLeftY : topY;
    const candidateBottomY = Math.max(candidateTopY, bottomY);
    const top = Math.round(isTop ? candidateTopY : candidateBottomY);
    const frame: StageRect = {
      left,
      top,
      right: left + width,
      bottom: top + height,
    };

    let overlapsHud = false;
    for (let j = 0; j < obstacles.length; j += 1) {
      if (rectsOverlap(frame, obstacles[j])) {
        overlapsHud = true;
        break;
      }
    }

    const cx = (frame.left + frame.right) / 2;
    const cy = (frame.top + frame.bottom) / 2;
    const inSlackArea =
      input.fitMode === 'contain' &&
      (cx < photoRect.left || cx > photoRect.right || cy < photoRect.top || cy > photoRect.bottom);

    const ncx = cx / safeVW;
    const ncy = cy / safeVH;
    const dist = Math.hypot(ncx - fx, ncy - fy);
    const score =
      (overlapsHud ? ZOOM_MINIMAP_HARD_COLLISION_PENALTY : 0) +
      (inSlackArea ? ZOOM_MINIMAP_SLACK_BONUS : 0) +
      dist * ZOOM_MINIMAP_FOCUS_DISTANCE_WEIGHT;

    candidates.push({ corner, frame, overlapsHud, inSlackArea, score });
  }

  let best = candidates[0];
  for (let i = 1; i < candidates.length; i += 1) {
    if (candidates[i].score > best.score) {
      best = candidates[i];
    }
  }

  let chosen = best;
  if (input.previousCorner) {
    for (let i = 0; i < candidates.length; i += 1) {
      const prev = candidates[i];
      if (
        prev.corner === input.previousCorner &&
        !prev.overlapsHud &&
        best.score - prev.score < ZOOM_MINIMAP_HYSTERESIS_MARGIN
      ) {
        chosen = prev;
        break;
      }
    }
  }

  return {
    visible: true,
    corner: chosen.corner,
    width,
    height,
    frame: chosen.frame,
    overlapsHud: chosen.overlapsHud,
    inSlackArea: chosen.inSlackArea,
  };
}
