import {
  AFFORDANCE_SPEC_RULES,
  DesignTokens,
  Primitives,
  computeMinTouchHitSlop,
  computeRelativeLuminance,
  computeWcagContrastRatio,
  resolveTonePalette,
  type AffordanceSpecRule,
  type HitSlopInsets,
  type SemanticTone,
  type TonePalette,
} from './designTokens';

export {
  AFFORDANCE_SPEC_RULES,
  DesignTokens,
  Primitives,
  computeMinTouchHitSlop,
  computeRelativeLuminance,
  computeWcagContrastRatio,
  resolveTonePalette,
  type AffordanceSpecRule,
  type HitSlopInsets,
  type SemanticTone,
  type TonePalette,
};

/**
 * 兼容层：保持既有页面 `AppTheme` / `AppLayout` 导入零破坏，底层完全映射到三层 `DesignTokens`。
 */
export const AppTheme = {
  background: DesignTokens.surface.canvas,
  darkroom: DesignTokens.surface.darkroom,
  surface: DesignTokens.surface.card,
  surfaceRecessed: DesignTokens.surface.recessed,
  surfaceElevated: DesignTokens.surface.elevated,
  surfacePressed: DesignTokens.surface.pressed,
  border: DesignTokens.border.card,
  borderSubtle: DesignTokens.border.subtle,
  borderInteractive: DesignTokens.border.interactive,
  textPrimary: DesignTokens.text.primary,
  textSecondary: DesignTokens.text.secondary,
  textTertiary: DesignTokens.text.tertiary,
  textOnBright: DesignTokens.text.onBright,
  textOnDanger: DesignTokens.text.onDanger,
  accent: DesignTokens.text.accent,
  accentWarm: DesignTokens.text.warm,
  danger: DesignTokens.text.danger,
  stop: DesignTokens.interactive.stopBg,
  success: DesignTokens.text.success,
  overlayScrim: DesignTokens.surface.overlayScrim,
  overlayButton: DesignTokens.surface.overlayControl,
};

export const AppLayout = {
  screenPaddingX: DesignTokens.spacing.xl,
  sectionGap: DesignTokens.spacing.xxl,
  badgeRadius: DesignTokens.radius.sm,
  compactRadius: DesignTokens.radius.md,
  cardRadius: DesignTokens.radius.xl,
  toolCardRadius: DesignTokens.radius.xxl,
  buttonRadius: DesignTokens.radius.lg,
  pillRadius: DesignTokens.radius.pill,
  buttonHeight: 48,
  minTouchTarget: DesignTokens.interactive.minTouchTarget,
};
