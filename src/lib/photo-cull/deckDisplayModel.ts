/**
 * 相册滑卡整理（/tools/photo-cull）画布与界面显示配置纯模型。
 * 约束：零 React / React Native / Expo 依赖，零相对运行时导入，供 App 运行时与 `node --test` 共用。
 */

export const DECK_DISPLAY_CONFIG_KEY = 'andyphonetool.photo_cull.deck_display_v1';

export type DeckImageFitMode = 'contain' | 'cover' | 'smart';
export type ResolvedImageFit = 'contain' | 'cover';
export type DeckStageWidthMode = 'full' | 'framed';
export type DeckTopBarMode = 'compact' | 'full';
export type DeckFilmstripMode = 'always' | 'burst_only' | 'hidden';
export type DeckActionDockMode = 'full' | 'icons_only' | 'hidden';
export type DeckHudChromeMode = 'floating' | 'docked';
export type DeckLayoutPresetId = 'immersive' | 'balanced' | 'professional' | 'custom';

export interface DeckDisplayConfig {
  presetId: DeckLayoutPresetId;
  hudChromeMode: DeckHudChromeMode;
  imageFit: DeckImageFitMode;
  stageWidthMode: DeckStageWidthMode;
  floatOverlaysInStage: boolean;
  topBarMode: DeckTopBarMode;
  showExifHud: boolean;
  showMetaFooter: boolean;
  filmstripMode: DeckFilmstripMode;
  showFacePill: boolean;
  showCardBadges: boolean;
  actionDockMode: DeckActionDockMode;
  showResumeBanner: boolean;
  showCloudAutoJumpToast: boolean;
  localAlbumDockDefaultOpen: boolean;
}

export type NamedDeckLayoutPresetId = Exclude<DeckLayoutPresetId, 'custom'>;

export const DECK_LAYOUT_PRESET_LABELS: Readonly<Record<DeckLayoutPresetId, string>> = {
  balanced: '均衡审片',
  immersive: '沉浸看图',
  professional: '专业全显',
  custom: '自定义',
};

export const DECK_IMAGE_FIT_LABELS: Readonly<Record<DeckImageFitMode, string>> = {
  contain: '完整原图',
  cover: '铺满裁切',
  smart: '智能铺满',
};

export const DECK_STAGE_WIDTH_LABELS: Readonly<Record<DeckStageWidthMode, string>> = {
  full: '贴边全宽',
  framed: '卡片留边',
};

export const DECK_HUD_CHROME_LABELS: Readonly<Record<DeckHudChromeMode, string>> = {
  floating: '自适应悬浮',
  docked: '传统分栏',
};

export const DECK_LAYOUT_PRESETS: Readonly<Record<NamedDeckLayoutPresetId, DeckDisplayConfig>> = {
  balanced: {
    presetId: 'balanced',
    hudChromeMode: 'floating',
    imageFit: 'contain',
    stageWidthMode: 'full',
    floatOverlaysInStage: true,
    topBarMode: 'compact',
    showExifHud: false,
    showMetaFooter: true,
    filmstripMode: 'always',
    showFacePill: true,
    showCardBadges: true,
    actionDockMode: 'full',
    showResumeBanner: true,
    showCloudAutoJumpToast: true,
    localAlbumDockDefaultOpen: true,
  },
  immersive: {
    presetId: 'immersive',
    hudChromeMode: 'floating',
    imageFit: 'smart',
    stageWidthMode: 'full',
    floatOverlaysInStage: true,
    topBarMode: 'compact',
    showExifHud: false,
    showMetaFooter: false,
    filmstripMode: 'burst_only',
    showFacePill: true,
    showCardBadges: false,
    actionDockMode: 'icons_only',
    showResumeBanner: false,
    showCloudAutoJumpToast: true,
    localAlbumDockDefaultOpen: false,
  },
  professional: {
    presetId: 'professional',
    hudChromeMode: 'docked',
    imageFit: 'contain',
    stageWidthMode: 'framed',
    floatOverlaysInStage: false,
    topBarMode: 'full',
    showExifHud: true,
    showMetaFooter: true,
    filmstripMode: 'always',
    showFacePill: true,
    showCardBadges: true,
    actionDockMode: 'full',
    showResumeBanner: true,
    showCloudAutoJumpToast: true,
    localAlbumDockDefaultOpen: true,
  },
};

export const DEFAULT_DECK_DISPLAY_CONFIG: DeckDisplayConfig = DECK_LAYOUT_PRESETS.balanced;

const PRESET_CHECK_ORDER: readonly NamedDeckLayoutPresetId[] = [
  'balanced',
  'immersive',
  'professional',
];

function isValidImageFit(value: unknown): value is DeckImageFitMode {
  return value === 'contain' || value === 'cover' || value === 'smart';
}

function isValidStageWidthMode(value: unknown): value is DeckStageWidthMode {
  return value === 'full' || value === 'framed';
}

function isValidTopBarMode(value: unknown): value is DeckTopBarMode {
  return value === 'compact' || value === 'full';
}

function isValidFilmstripMode(value: unknown): value is DeckFilmstripMode {
  return value === 'always' || value === 'burst_only' || value === 'hidden';
}

function isValidActionDockMode(value: unknown): value is DeckActionDockMode {
  return value === 'full' || value === 'icons_only' || value === 'hidden';
}

function isValidHudChromeMode(value: unknown): value is DeckHudChromeMode {
  return value === 'floating' || value === 'docked';
}

function matchesPresetFields(
  cfg: Omit<DeckDisplayConfig, 'presetId'>,
  preset: DeckDisplayConfig,
): boolean {
  return (
    cfg.hudChromeMode === preset.hudChromeMode &&
    cfg.imageFit === preset.imageFit &&
    cfg.stageWidthMode === preset.stageWidthMode &&
    cfg.floatOverlaysInStage === preset.floatOverlaysInStage &&
    cfg.topBarMode === preset.topBarMode &&
    cfg.showExifHud === preset.showExifHud &&
    cfg.showMetaFooter === preset.showMetaFooter &&
    cfg.filmstripMode === preset.filmstripMode &&
    cfg.showFacePill === preset.showFacePill &&
    cfg.showCardBadges === preset.showCardBadges &&
    cfg.actionDockMode === preset.actionDockMode &&
    cfg.showResumeBanner === preset.showResumeBanner &&
    cfg.showCloudAutoJumpToast === preset.showCloudAutoJumpToast &&
    cfg.localAlbumDockDefaultOpen === preset.localAlbumDockDefaultOpen
  );
}

/**
 * 根据除 `presetId` 外的全部显示字段自动识别对应的内置预设；不匹配则返回 `'custom'`。
 */
export function detectDeckLayoutPreset(
  cfg: Omit<DeckDisplayConfig, 'presetId'> | DeckDisplayConfig,
): DeckLayoutPresetId {
  for (const presetId of PRESET_CHECK_ORDER) {
    if (matchesPresetFields(cfg, DECK_LAYOUT_PRESETS[presetId])) {
      return presetId;
    }
  }
  return 'custom';
}

/**
 * 应用内置布局预设；传入 `'custom'` 时保留当前配置并标记为 `'custom'`。
 */
export function applyDeckLayoutPreset(
  presetId: DeckLayoutPresetId,
  current?: DeckDisplayConfig,
): DeckDisplayConfig {
  if (presetId === 'balanced' || presetId === 'immersive' || presetId === 'professional') {
    return { ...DECK_LAYOUT_PRESETS[presetId] };
  }
  return {
    ...(current ?? DEFAULT_DECK_DISPLAY_CONFIG),
    presetId: 'custom',
  };
}

/**
 * 清洗外部反序列化配置，缺失或非法字段回退默认值，并自动重新推导 `presetId`。
 */
export function sanitizeDeckDisplayConfig(raw: unknown): DeckDisplayConfig {
  const defaults = DEFAULT_DECK_DISPLAY_CONFIG;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...defaults };
  }
  const obj = raw as Record<string, unknown>;
  const fields: Omit<DeckDisplayConfig, 'presetId'> = {
    hudChromeMode: isValidHudChromeMode(obj.hudChromeMode)
      ? obj.hudChromeMode
      : defaults.hudChromeMode,
    imageFit: isValidImageFit(obj.imageFit) ? obj.imageFit : defaults.imageFit,
    stageWidthMode: isValidStageWidthMode(obj.stageWidthMode)
      ? obj.stageWidthMode
      : defaults.stageWidthMode,
    floatOverlaysInStage:
      typeof obj.floatOverlaysInStage === 'boolean'
        ? obj.floatOverlaysInStage
        : defaults.floatOverlaysInStage,
    topBarMode: isValidTopBarMode(obj.topBarMode) ? obj.topBarMode : defaults.topBarMode,
    showExifHud:
      typeof obj.showExifHud === 'boolean' ? obj.showExifHud : defaults.showExifHud,
    showMetaFooter:
      typeof obj.showMetaFooter === 'boolean' ? obj.showMetaFooter : defaults.showMetaFooter,
    filmstripMode: isValidFilmstripMode(obj.filmstripMode)
      ? obj.filmstripMode
      : defaults.filmstripMode,
    showFacePill:
      typeof obj.showFacePill === 'boolean' ? obj.showFacePill : defaults.showFacePill,
    showCardBadges:
      typeof obj.showCardBadges === 'boolean' ? obj.showCardBadges : defaults.showCardBadges,
    actionDockMode: isValidActionDockMode(obj.actionDockMode)
      ? obj.actionDockMode
      : defaults.actionDockMode,
    showResumeBanner:
      typeof obj.showResumeBanner === 'boolean'
        ? obj.showResumeBanner
        : defaults.showResumeBanner,
    showCloudAutoJumpToast:
      typeof obj.showCloudAutoJumpToast === 'boolean'
        ? obj.showCloudAutoJumpToast
        : defaults.showCloudAutoJumpToast,
    localAlbumDockDefaultOpen:
      typeof obj.localAlbumDockDefaultOpen === 'boolean'
        ? obj.localAlbumDockDefaultOpen
        : defaults.localAlbumDockDefaultOpen,
  };
  return {
    presetId: detectDeckLayoutPreset(fields),
    ...fields,
  };
}

/**
 * 在现有配置上应用局部补丁，并自动重算 `presetId`。
 */
export function patchDeckDisplayConfig(
  current: DeckDisplayConfig,
  patch: Partial<DeckDisplayConfig>,
): DeckDisplayConfig {
  return sanitizeDeckDisplayConfig({
    ...current,
    ...patch,
  });
}

/**
 * 生成用于设置入口或状态条的精简中文摘要（如："均衡审片 · 贴边全宽 · 完整原图"）。
 */
export function formatDeckDisplaySummary(cfg: DeckDisplayConfig): string {
  const safe = sanitizeDeckDisplayConfig(cfg);
  return [
    DECK_LAYOUT_PRESET_LABELS[safe.presetId],
    DECK_STAGE_WIDTH_LABELS[safe.stageWidthMode],
    DECK_IMAGE_FIT_LABELS[safe.imageFit],
  ].join(' · ');
}

/**
 * 根据图片与视口尺寸解析当前实际生效的适配模式（`'contain'` 或 `'cover'`）。
 * - `options?.forceContain` 为真时强制返回 `'contain'`（例如视频、对比/验脸等场景）。
 * - `'smart'` 仅在同向且按 `cover` 裁切损失比例 `<= 18%` 时采用 `'cover'`，否则回退 `'contain'`。
 */
export function resolveEffectiveImageFit(
  mode: DeckImageFitMode,
  photoWidth: number,
  photoHeight: number,
  viewportWidth: number,
  viewportHeight: number,
  options?: { forceContain?: boolean },
): ResolvedImageFit {
  'worklet';
  if (options?.forceContain) {
    return 'contain';
  }
  if (mode === 'contain' || mode === 'cover') {
    return mode;
  }
  if (
    !Number.isFinite(photoWidth) ||
    !Number.isFinite(photoHeight) ||
    !Number.isFinite(viewportWidth) ||
    !Number.isFinite(viewportHeight) ||
    photoWidth <= 0 ||
    photoHeight <= 0 ||
    viewportWidth <= 0 ||
    viewportHeight <= 0
  ) {
    return 'contain';
  }
  const photoRatio = photoWidth / photoHeight;
  const vpRatio = viewportWidth / viewportHeight;
  const sameOrientation =
    (photoRatio >= 1 && vpRatio >= 1) || (photoRatio < 1 && vpRatio < 1);
  if (!sameOrientation) {
    return 'contain';
  }
  const cropLoss = 1 - Math.min(photoRatio / vpRatio, vpRatio / photoRatio);
  return cropLoss <= 0.18 ? 'cover' : 'contain';
}
