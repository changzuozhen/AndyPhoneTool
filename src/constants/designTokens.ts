/**
 * AndyPhoneTool 统一三层语义化 Design Tokens（零 React Native / Expo 运行时依赖，供 App 与 node --test 共用）。
 *
 * 视觉可交互暗示（Affordance）五大铁律：
 * 1. 形状语法（Shape Grammar）：
 *    - `radius.pill (999)` 与 `radius.lg (12)` 专属于可交互控件（FilterPill / ActionChip / ActionButton）；
 *    - `radius.xs (5)` 与 `radius.sm (6)` 专属于只读标签与角标（InfoBadge / TelemetryTag），严禁用 999 强框胶囊承载纯展示信息。
 * 2. 表面凹凸层级（Surface & Elevation）：
 *    - 可交互次级控件采用凸起层 `surface.elevated (#242936)` + 亮一档描边 `interactive.secondaryBorder (#3D465A)`；
 *    - 纯只读遥测槽/指标砖块采用内嵌下沉层 `surface.recessed (#14171F)` + 弱分割线 `readOnly.hairlineBorder`。
 * 3. 动作符号（Signifiers）：
 *    - 导航行必有 `chevron-forward`，点击复制行必有 `copy-outline`，外链必有 `open-outline`；
 *    - 只读状态使用 `6px` 语义圆点或 `tabular-nums` 等宽读数，禁用误导性加号或虚线插槽框。
 * 4. 触控反馈与热区（Feedback & Hit Target）：
 *    - 所有交互控件最小有效热区 `44×44pt`（视觉小胶囊通过 `computeMinTouchHitSlop` 自动补足），且 100% 具备 `pressed` 反馈。
 * 5. 前景对比度（Contrast）：
 *    - 亮色实心主按钮（`accent` / `accentWarm` / `success`）统一采用深墨色前景 `#090D14`（WCAG AAA > 8.5:1）；
 *    - 红危实心按钮（`danger` / `stop`）统一采用纯白前景 `#FFFFFF`。
 */

export type SemanticTone = 'neutral' | 'accent' | 'warm' | 'success' | 'danger';

export interface HitSlopInsets {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/**
 * Layer 1: Primitive Palette & Scales（原子色板与尺度）
 */
export const Primitives = {
  neutral: {
    950: '#090D14', // 暗房极深底 / 亮色主按钮高对比前景字
    900: '#0F1117', // App 标准画布背景
    850: '#14171F', // 内嵌下沉式只读指标槽 / 代码块底
    800: '#1A1D26', // 标准静态容器卡片 Surface
    750: '#202531', // 列表行 / 卡片 Pressed 态底色
    700: '#242936', // 凸起可点击控件 / 浮层底色
    600: '#2E3340', // 静态容器边框 / 分割线
    500: '#3D465A', // 可点击控件默认描边（比静态边框亮一档暗示可点）
    400: '#6B7280', // 三级辅助字 / 单位 / 弱化图标
    300: '#9CA3AF', // 次级说明正文
    100: '#F5F5F7', // 主标题与正文
    0: '#FFFFFF',
  },
  blue: {
    solid: '#4DA3FF',
    softBg: 'rgba(77, 163, 255, 0.14)',
    activeBg: 'rgba(77, 163, 255, 0.18)',
    ghostBg: 'rgba(77, 163, 255, 0.09)',
    border: 'rgba(77, 163, 255, 0.42)',
    subtleBorder: 'rgba(77, 163, 255, 0.22)',
  },
  amber: {
    solid: '#FFB347',
    softBg: 'rgba(255, 179, 71, 0.14)',
    activeBg: 'rgba(255, 179, 71, 0.20)',
    ghostBg: 'rgba(255, 179, 71, 0.09)',
    border: 'rgba(255, 179, 71, 0.44)',
    subtleBorder: 'rgba(255, 179, 71, 0.24)',
  },
  green: {
    solid: '#4ADE80',
    softBg: 'rgba(74, 222, 128, 0.14)',
    activeBg: 'rgba(74, 222, 128, 0.18)',
    ghostBg: 'rgba(74, 222, 128, 0.09)',
    border: 'rgba(74, 222, 128, 0.40)',
    subtleBorder: 'rgba(74, 222, 128, 0.22)',
  },
  red: {
    solid: '#FF6B6B',
    deepStop: '#8B3A3A',
    softBg: 'rgba(255, 107, 107, 0.14)',
    activeBg: 'rgba(255, 107, 107, 0.20)',
    ghostBg: 'rgba(255, 107, 107, 0.09)',
    border: 'rgba(255, 107, 107, 0.45)',
    subtleBorder: 'rgba(255, 107, 107, 0.24)',
  },
} as const;

/**
 * Layer 2: Semantic Design Tokens（语义化设计 Token）
 */
export const DesignTokens = {
  surface: {
    canvas: Primitives.neutral[900],
    darkroom: Primitives.neutral[950],
    card: Primitives.neutral[800],
    recessed: Primitives.neutral[850],
    elevated: Primitives.neutral[700],
    pressed: Primitives.neutral[750],
    overlayScrim: 'rgba(9, 13, 20, 0.88)',
    overlayControl: 'rgba(9, 13, 20, 0.56)',
  },
  text: {
    primary: Primitives.neutral[100],
    secondary: Primitives.neutral[300],
    tertiary: Primitives.neutral[400],
    accent: Primitives.blue.solid,
    warm: Primitives.amber.solid,
    success: Primitives.green.solid,
    danger: Primitives.red.solid,
    onBright: Primitives.neutral[950],
    onDanger: Primitives.neutral[0],
  },
  border: {
    subtle: 'rgba(255, 255, 255, 0.07)',
    card: Primitives.neutral[600],
    interactive: Primitives.neutral[500],
    focus: Primitives.blue.solid,
  },
  interactive: {
    primaryBg: Primitives.blue.solid,
    primaryFg: Primitives.neutral[950],
    warmPrimaryBg: Primitives.amber.solid,
    warmPrimaryFg: Primitives.neutral[950],
    successPrimaryBg: Primitives.green.solid,
    successPrimaryFg: Primitives.neutral[950],
    secondaryBg: Primitives.neutral[700],
    secondaryBorder: Primitives.neutral[500],
    secondaryFg: Primitives.neutral[100],
    outlineAccentBg: Primitives.blue.softBg,
    outlineAccentBorder: Primitives.blue.border,
    outlineAccentFg: Primitives.blue.solid,
    outlineWarmBg: Primitives.amber.softBg,
    outlineWarmBorder: Primitives.amber.border,
    outlineWarmFg: Primitives.amber.solid,
    destructiveBg: Primitives.red.solid,
    destructiveFg: Primitives.neutral[0],
    stopBg: Primitives.red.deepStop,
    stopFg: Primitives.neutral[0],
    destructiveSoftBg: Primitives.red.softBg,
    destructiveSoftBorder: Primitives.red.border,
    destructiveSoftFg: Primitives.red.solid,
    pillIdleBg: '#1E2330',
    pillIdleBorder: '#353E50',
    pillIdleFg: Primitives.neutral[300],
    pillActiveBg: Primitives.blue.activeBg,
    pillActiveBorder: Primitives.blue.solid,
    pillActiveFg: Primitives.blue.solid,
    segmentTrackBg: Primitives.neutral[850],
    segmentTrackBorder: Primitives.neutral[600],
    segmentThumbBg: Primitives.neutral[700],
    segmentThumbActiveBorder: Primitives.blue.border,
    rowPressedBg: Primitives.neutral[750],
    pressedOpacity: 0.82,
    pressedScale: 0.98,
    disabledOpacity: 0.42,
    minTouchTarget: 44,
  },
  readOnly: {
    badgeNeutralBg: 'rgba(156, 163, 175, 0.11)',
    badgeNeutralFg: Primitives.neutral[300],
    badgeAccentBg: Primitives.blue.ghostBg,
    badgeAccentFg: Primitives.blue.solid,
    badgeWarmBg: Primitives.amber.ghostBg,
    badgeWarmFg: Primitives.amber.solid,
    badgeSuccessBg: Primitives.green.ghostBg,
    badgeSuccessFg: Primitives.green.solid,
    badgeDangerBg: Primitives.red.ghostBg,
    badgeDangerFg: Primitives.red.solid,
    hairlineBorder: 'rgba(255, 255, 255, 0.07)',
    recessedBg: Primitives.neutral[850],
    recessedBorder: 'rgba(255, 255, 255, 0.06)',
  },
  radius: {
    xs: 5, // 只读微角标（缩略图角标、快捷键标）
    sm: 6, // 只读状态徽章 InfoBadge / Tag（Read-only 专属）
    md: 10, // 紧凑按钮 / 输入框 / 分段滑块子项
    lg: 12, // 标准操作按钮（ActionButton）
    xl: 14, // 标准信息卡片（Card）
    xxl: 16, // 首页 ToolCard / 模态弹窗
    pill: 999, // 交互胶囊独占（FilterPill / ActionChip）
  },
  spacing: {
    xxs: 4,
    xs: 6,
    sm: 8,
    md: 12,
    lg: 16,
    xl: 20,
    xxl: 24,
  },
  typography: {
    heroMetric: { fontSize: 24, fontWeight: '800' as const, lineHeight: 30 },
    pageTitle: { fontSize: 18, fontWeight: '800' as const, lineHeight: 24 },
    sectionTitle: { fontSize: 16, fontWeight: '700' as const, lineHeight: 22 },
    body: { fontSize: 14, fontWeight: '400' as const, lineHeight: 20 },
    bodyStrong: { fontSize: 14, fontWeight: '600' as const, lineHeight: 20 },
    control: { fontSize: 13, fontWeight: '700' as const, lineHeight: 18 },
    caption: { fontSize: 12, fontWeight: '500' as const, lineHeight: 17 },
    badge: { fontSize: 11, fontWeight: '600' as const, lineHeight: 15 },
    micro: { fontSize: 10, fontWeight: '700' as const, lineHeight: 13 },
  },
} as const;

export interface TonePalette {
  solid: string;
  onSolid: string;
  softBg: string;
  activeBg: string;
  ghostBg: string;
  border: string;
  subtleBorder: string;
  text: string;
}

/**
 * 按语义色相解析完整交互与只读配色表
 */
export function resolveTonePalette(tone: SemanticTone): TonePalette {
  switch (tone) {
    case 'accent':
      return {
        solid: Primitives.blue.solid,
        onSolid: DesignTokens.text.onBright,
        softBg: Primitives.blue.softBg,
        activeBg: Primitives.blue.activeBg,
        ghostBg: Primitives.blue.ghostBg,
        border: Primitives.blue.border,
        subtleBorder: Primitives.blue.subtleBorder,
        text: Primitives.blue.solid,
      };
    case 'warm':
      return {
        solid: Primitives.amber.solid,
        onSolid: DesignTokens.text.onBright,
        softBg: Primitives.amber.softBg,
        activeBg: Primitives.amber.activeBg,
        ghostBg: Primitives.amber.ghostBg,
        border: Primitives.amber.border,
        subtleBorder: Primitives.amber.subtleBorder,
        text: Primitives.amber.solid,
      };
    case 'success':
      return {
        solid: Primitives.green.solid,
        onSolid: DesignTokens.text.onBright,
        softBg: Primitives.green.softBg,
        activeBg: Primitives.green.activeBg,
        ghostBg: Primitives.green.ghostBg,
        border: Primitives.green.border,
        subtleBorder: Primitives.green.subtleBorder,
        text: Primitives.green.solid,
      };
    case 'danger':
      return {
        solid: Primitives.red.solid,
        onSolid: DesignTokens.text.onDanger,
        softBg: Primitives.red.softBg,
        activeBg: Primitives.red.activeBg,
        ghostBg: Primitives.red.ghostBg,
        border: Primitives.red.border,
        subtleBorder: Primitives.red.subtleBorder,
        text: Primitives.red.solid,
      };
    default:
      return {
        solid: Primitives.neutral[300],
        onSolid: DesignTokens.text.onBright,
        softBg: 'rgba(156, 163, 175, 0.14)',
        activeBg: 'rgba(156, 163, 175, 0.22)',
        ghostBg: DesignTokens.readOnly.badgeNeutralBg,
        border: Primitives.neutral[500],
        subtleBorder: 'rgba(255, 255, 255, 0.08)',
        text: Primitives.neutral[300],
      };
  }
}

/**
 * 为视觉尺寸小于 44pt 的紧凑交互控件自动计算对称补足 hitSlop，确保真机单手触控热区 >= 44×44pt。
 */
export function computeMinTouchHitSlop(
  visualHeight: number,
  visualWidth: number = DesignTokens.interactive.minTouchTarget,
  minTarget: number = DesignTokens.interactive.minTouchTarget,
): HitSlopInsets | undefined {
  const safeH = Number.isFinite(visualHeight) ? Math.max(0, visualHeight) : 0;
  const safeW = Number.isFinite(visualWidth) ? Math.max(0, visualWidth) : 0;
  const vPad = Math.max(0, Math.ceil((minTarget - safeH) / 2));
  const hPad = Math.max(0, Math.ceil((minTarget - safeW) / 2));
  if (vPad === 0 && hPad === 0) return undefined;
  return {
    top: vPad,
    bottom: vPad,
    left: hPad,
    right: hPad,
  };
}

/**
 * 计算 HEX 颜色的 WCAG 2.1 相对亮度与对比度（供 Design Token 规范页与单测强校验）。
 */
function parseHexRgb(hex: string): [number, number, number] | null {
  const clean = hex.trim().replace(/^#/, '');
  if (clean.length === 3) {
    const r = Number.parseInt(clean[0] + clean[0], 16);
    const g = Number.parseInt(clean[1] + clean[1], 16);
    const b = Number.parseInt(clean[2] + clean[2], 16);
    if ([r, g, b].some(Number.isNaN)) return null;
    return [r, g, b];
  }
  if (clean.length !== 6) return null;
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  if ([r, g, b].some(Number.isNaN)) return null;
  return [r, g, b];
}

export function computeRelativeLuminance(hex: string): number {
  const rgb = parseHexRgb(hex);
  if (!rgb) return 0;
  const [r, g, b] = rgb.map((channel) => {
    const s = channel / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function computeWcagContrastRatio(fgHex: string, bgHex: string): number {
  const l1 = computeRelativeLuminance(fgHex);
  const l2 = computeRelativeLuminance(bgHex);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return Number(((lighter + 0.05) / (darker + 0.05)).toFixed(2));
}

export interface AffordanceSpecRule {
  id: string;
  dimension: string;
  interactiveRule: string;
  readOnlyRule: string;
}

export const AFFORDANCE_SPEC_RULES: readonly AffordanceSpecRule[] = [
  {
    id: 'shape',
    dimension: '几何轮廓',
    interactiveRule: '胶囊 radius.pill (999) 与按钮圆角 radius.md/lg (10–12) 专属于可点控件',
    readOnlyRule: '小方标 radius.xs/sm (5–6) 专属于只读 InfoBadge / Tag，禁用 999 强框胶囊',
  },
  {
    id: 'elevation',
    dimension: '表面凹凸',
    interactiveRule: '凸起层 elevated (#242936) + 亮一档描边 (#3D465A) 或高对比实心填充',
    readOnlyRule: '下沉槽 recessed (#14171F) 或 9% 幽灵底 + 极弱分割线，视觉静默平贴',
  },
  {
    id: 'signifier',
    dimension: '动作符号',
    interactiveRule: '必带显式动词暗示：跳转 ›、复制 ⧉、展开 ⌄、外链 ↗ 或开关高亮态',
    readOnlyRule: '仅用 6px 状态圆点 ● 或 tabular-nums 读数，严禁使用加号或虚线待点框',
  },
  {
    id: 'feedback',
    dimension: '触控与热区',
    interactiveRule: '100% 具备 pressed 缩放/透明度反馈 + Haptics + >= 44×44pt 触控热区',
    readOnlyRule: '纯静态 View / pointerEvents="none"，不响应触摸高亮',
  },
];
