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
export const BOTTOM_DOCK_HEIGHT = 60;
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
  actionDockMode?: 'full' | 'icons_only' | 'hidden';
  showMetaFooter?: boolean;
  showExifHud?: boolean;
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
  const actionDockVisible = (input.actionDockMode ?? 'full') !== 'hidden';
  const showMetaFooter = input.showMetaFooter !== false;
  const showExifHud = Boolean(input.showExifHud);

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
    let dockedFilmstripMode: FilmstripLayoutMode = 'hidden';
    if (filmstripPref === 'always') {
      dockedFilmstripMode = 'horizontal_bar';
    } else if (filmstripPref === 'burst_only' && (isBurst || manuallyExpanded)) {
      dockedFilmstripMode = 'horizontal_bar';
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

  let filmstripMode: FilmstripLayoutMode;
  if (filmstripPref === 'hidden') {
    filmstripMode = 'hidden';
  } else if (dockPlacement === 'bottom_island') {
    if (
      slackY >= FILMSTRIP_BOTTOM_MIN_SLACK_Y &&
      (filmstripPref !== 'burst_only' || isBurst)
    ) {
      filmstripMode = 'horizontal_bar';
    } else if (isBurst || manuallyExpanded) {
      filmstripMode = 'horizontal_bar';
    } else if (filmstripPref === 'burst_only') {
      filmstripMode = 'hidden';
    } else {
      filmstripMode = 'collapsed_chip';
    }
  } else {
    if (
      slackX >= FILMSTRIP_LEFT_MIN_SLACK_X &&
      (filmstripPref !== 'burst_only' || isBurst)
    ) {
      filmstripMode = 'vertical_rail';
    } else if (isBurst || manuallyExpanded) {
      filmstripMode = 'vertical_rail';
    } else if (filmstripPref === 'burst_only') {
      filmstripMode = 'hidden';
    } else {
      filmstripMode = 'collapsed_chip';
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

  // 分体顶栏左右胶囊包围盒
  const headerTop = safeTop + TOP_HEADER_MARGIN_TOP;
  const headerBottom = headerTop + TOP_HEADER_HEIGHT;
  const leftCapW = Math.min(180, Math.max(110, usableW * 0.36));
  const rightCapW = Math.min(220, Math.max(120, usableW * 0.42));
  const topLeftRect: StageRect = {
    left: safeLeft + 12,
    top: headerTop,
    right: safeLeft + 12 + leftCapW,
    bottom: headerBottom,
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
    (rectsOverlap(photoRect, topLeftRect) || rectsOverlap(photoRect, topRightRect));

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
    const leftAvailableTop = headerBottom + 8;
    const leftBottomEdge = safeVH - safeBottom - EDGE_MARGIN;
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
        topExclusionH: Math.round(headerBottom + 4),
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
