# Design Tokens 与组件规范

> 本文档对应代码事实源 `src/constants/designTokens.ts`、`src/constants/theme.ts`、`src/components/ui/` 与预览页 `src/app/tools/design-system.tsx`（基线提交：`8de9c8d`，2027-01 补充更新）。
> `design/AndyPhoneTool.pen` 与 `design/REQUIREMENTS.md` 继续维护 Pencil 画板与早期设计需求；运行时视觉与交互以本文档和源码 Token 为准。

## 1. 背景与目标

在 `8de9c8d` 之前，项目各页面在快速迭代中积累了三类典型视觉与交互一致性问题：

1. **只读标签与可点击胶囊混淆（Affordance 冲突）**：纯展示信息（如设备形态、数量统计、状态角标）与可点击的筛选/操作胶囊共用 `borderRadius: 999`、高饱和底色与强描边，用户容易误点；部分可点击行/文字又缺少箭头、复制图标或底色区分，导致看不出可操作。
2. **硬编码色值与前景对比度分裂**：各工具页散落独立 hex / rgba 色值，亮色实心主按钮（蓝/琥珀/绿）的前景字色不统一，存在白字发虚与对比度不足问题。
3. **缺少统一的 `pressed` / `hitSlop` / 无障碍约定**：小尺寸胶囊与图标按钮在真机单手操作时触控热区不足 `44×44pt`，按压反馈（透明度/缩放/触感）与 `accessibilityRole` / `accessibilityState` 覆盖不一致。

目标：建立零 React Native / Expo 运行时依赖（可供 App 与 `node --test` 共用）的三层 Design Tokens 与标准 UI 原语，让「可点击」与「只读」在几何轮廓、表面深度、动作符号与触控反馈四个维度上天然分离。

---

## 2. 三层 Token 架构

| 层级 | 模块 / 导出 | 职责 |
| :--- | :--- | :--- |
| **Layer 1** | `Primitives`（`src/constants/designTokens.ts`） | 原子色板与透明度阶梯：`neutral`（`950`–`0`）、`blue`、`amber`、`green`、`red`（含 `solid` / `softBg` / `activeBg` / `ghostBg` / `border` / `subtleBorder`，`red` 另含 `deepStop`） |
| **Layer 2** | `DesignTokens`（`src/constants/designTokens.ts`） | 语义化分层：`surface`、`text`、`border`、`interactive`、`readOnly`、`radius`、`spacing`、`typography`；配套纯函数 `resolveTonePalette`、`computeMinTouchHitSlop`、`computeRelativeLuminance`、`computeWcagContrastRatio` 与常量 `AFFORDANCE_SPEC_RULES` |
| **兼容层** | `AppTheme` / `AppLayout`（`src/constants/theme.ts`） | 保持既有页面导入零破坏，底层 100% 映射自 `DesignTokens`，并 re-export `Primitives`、`DesignTokens` 与全部工具函数及类型 |

### 2.1 五级暗色表面阶梯（Surface Depth Ladder）

| 表面层 | Token 路径 | 色值 | 语义与用途 |
| :--- | :--- | :--- | :--- |
| **darkroom** | `DesignTokens.surface.darkroom` | `#090D14` | 暗房极深底、全屏相机舞台、亮色实心按钮高对比前景字 |
| **canvas** | `DesignTokens.surface.canvas` | `#0F1117` | App 标准页面画布背景（`AppTheme.background`） |
| **recessed** | `DesignTokens.surface.recessed` | `#14171F` | 内嵌下沉式只读遥测槽 / 指标砖块 / 代码块底 |
| **card** | `DesignTokens.surface.card` | `#1A1D26` | 标准静态分组容器卡片表面（`AppTheme.surface`） |
| **elevated** | `DesignTokens.surface.elevated` | `#242936` | 凸起可点击次级控件 / 浮层底色（配合 `border.interactive: #3D465A`） |

> 补充状态色：`surface.pressed` 为 `#202531`（列表行/卡片按压态底色），`border.card` 为 `#2E3340`（静态容器边框/分割线），`border.subtle` 为 `rgba(255, 255, 255, 0.07)`；遮罩层为 `surface.overlayScrim`（`rgba(9, 13, 20, 0.88)`）与 `surface.overlayControl`（`rgba(9, 13, 20, 0.56)`）。

### 2.2 语义色板与 WCAG 对比度约定

以下对比度由 `computeWcagContrastRatio()`（WCAG 2.1）实算校验，其中 `accent` / `warm` / `success` 三项亮色主按钮已由 `tests/design-tokens.test.mts` 强制锁定 `>= 7:1`（AAA）：

| 语义色相（`SemanticTone`） | 实心色（`solid`） | 按钮前景（`onSolid`） | 实算对比度 | 主要语义用途 |
| :--- | :--- | :--- | :--- | :--- |
| `accent` | `#4DA3FF` | `#090D14`（`text.onBright`） | **7.41:1**（AAA） | 主操作、强调、优选（4★） |
| `warm` | `#FFB347` | `#090D14`（`text.onBright`） | **10.92:1**（AAA） | 琥珀主操作、精选（5★）、相册标签、待处理提醒 |
| `success` | `#4ADE80` | `#090D14`（`text.onBright`） | **11.17:1**（AAA） | 在线、完成、入库（3★）、L1 安全可清 |
| `stop`（停止变体） | `#8B3A3A`（`red.deepStop`） | `#FFFFFF`（`text.onDanger`） | **7.6:1**（AAA） | 停止运行态（如网速悬浮窗停止按钮） |
| `danger` | `#FF6B6B` | `#FFFFFF`（`text.onDanger`） | **2.78:1** | 淘汰（1★）、高危确认（见第 6 节演进项） |
| `neutral` | `#9CA3AF` | `#090D14` | — | 默认/未选中/系统托管只读信息 |

### 2.3 圆角归属语法（`DesignTokens.radius`）

| Token | 数值 | 归属角色 | 典型用途 |
| :--- | :--- | :--- | :--- |
| `radius.xs` | `5` | **只读专属** | 缩略图微角标、快捷键/计数槽 |
| `radius.sm` | `6` | **只读专属** | 只读状态徽章 `InfoBadge` / Tag（严禁用 `999` 强框胶囊承载只读信息） |
| `radius.md` | `10` | **交互 / 紧凑层** | 紧凑按钮、输入框、分段滑块子项、`TelemetryTile` |
| `radius.lg` | `12` | **交互层** | 标准 `ActionButton` / `InteractiveRow` |
| `radius.xl` | `14` | **容器层** | 标准信息卡片（`AppLayout.cardRadius`） |
| `radius.xxl` | `16` | **容器层** | 首页 `ToolCard` / 模态弹窗（`AppLayout.toolCardRadius`） |
| `radius.pill` | `999` | **交互独占** | 可点击胶囊 `FilterPill` / `ActionChip` |

### 2.4 间距与排版尺度（摘要）

- `DesignTokens.spacing`：`xxs: 4` / `xs: 6` / `sm: 8` / `md: 12` / `lg: 16` / `xl: 20` / `xxl: 24`。
- `DesignTokens.typography`：`heroMetric`（24/800）、`pageTitle`（18/800）、`sectionTitle`（16/700）、`body`（14/400）、`bodyStrong`（14/600）、`control`（13/700）、`caption`（12/500）、`badge`（11/600）、`micro`（10/700）。

---

## 3. 五条 Affordance 视觉铁律

对应 `src/constants/designTokens.ts` 顶部规范与 `AFFORDANCE_SPEC_RULES`：

1. **形状语法（Shape Grammar）**：`radius.pill (999)` 与 `radius.lg (12)` 专属于可交互控件（`FilterPill` / `ActionChip` / `ActionButton`）；`radius.xs (5)` 与 `radius.sm (6)` 专属于只读标签与角标（`InfoBadge` / Tag），禁止用 `999` 强框胶囊承载纯展示信息。
2. **表面凹凸层级（Surface & Elevation）**：可交互次级控件采用凸起层 `surface.elevated (#242936)` + 亮一档描边 `interactive.secondaryBorder (#3D465A)`（或高对比实心填充）；纯只读遥测槽/指标砖块采用内嵌下沉层 `surface.recessed (#14171F)` + 弱分割线 `readOnly.hairlineBorder`（或 9% 幽灵底平贴）。
3. **动作符号（Signifiers）**：导航行必带 `chevron-forward`，点击复制行必带 `copy-outline`，外链必带 `open-outline`；只读状态使用 `6px` 语义圆点或 `tabular-nums` 等宽读数，禁用误导性加号（如 `add-circle-outline`）或虚线插槽框。
4. **触控反馈与热区（Feedback & Hit Target）**：所有交互控件最小有效热区 `44×44pt`（视觉小胶囊通过 `computeMinTouchHitSlop()` 自动对称补足 `hitSlop`），100% 具备 `pressed` 反馈（`pressedOpacity: 0.82` / `pressedScale: 0.98`）与原生 `Haptics`；只读元素使用静态 `View` / `pointerEvents="none"`。
5. **前景对比度（Contrast）**：亮色实心主按钮（`accent` / `warm` / `success`）统一采用深墨色前景 `#090D14`（`WCAG AAA > 7:1`）；红危实心按钮（`destructive` / `stop`）统一采用纯白前景 `#FFFFFF`。

---

## 4. `src/components/ui/` 9 个标准原语一览

统一从 `@/components/ui`（`src/components/ui/index.ts`）导入（共 9 个标准原语：交互族 5 个 + 只读与条件交互族 3 个 + 跨平台液态玻璃原语 `LiquidGlassSurface` / `LiquidGlassContainer` 1 个，详见第 7 节）：

### 交互族（5 个）

| 组件 | 职责 | 关键 Props | 关键视觉/热区约束 |
| :--- | :--- | :--- | :--- |
| `ActionButton` | 通用主/次/危险操作按钮 | `label`、`onPress`、`variant`（`primary` / `warm` / `secondary` / `outline` / `warmOutline` / `destructive` / `destructiveSoft` / `stop` / `ghost`）、`size`（`sm` / `md` / `lg`）、`icon`、`trailingIcon`、`loading`、`disabled`、`fullWidth`、`haptic`、`showHitTargetDebug` | `sm: 34pt` / `md: 42pt` / `lg: 48pt`；`sm`/`md` 自动补足 `44pt` `hitSlop`；`accessibilityRole="button"` |
| `ActionChip` | 胶囊型瞬时动作按钮（非选中切换） | `label`、`onPress`、`icon`、`trailingIcon`、`tone`、`size`（`sm` / `md`）、`loading`、`disabled`、`showHitTargetDebug` | `radius.pill (999)` + 描边；`sm: 30pt` / `md: 34pt` 自动补足 `44pt` `hitSlop` |
| `FilterPill` | 可切换选中态的筛选/切换胶囊 | `label`、`selected`、`onPress`、`count`、`icon`、`dotColor`、`tone`、`size`（`sm` / `md`）、`disabled`、`showHitTargetDebug` | `radius.pill (999)`，`accessibilityRole="tab"` + `selected` 状态；自动补足 `44pt` `hitSlop` |
| `SegmentedControl` | 互斥分段滑块（内嵌轨道 + 激活项） | `options`（`{ value, label, count?, icon? }[]`）、`value`、`onChange`、`tone`、`size`（`sm` / `md`） | `tablist` / `tab` 语义；`sm: 32pt` / `md: 36pt` 自动补足 `44pt` `hitSlop` |
| `InteractiveRow` | 可点击列表行（导航/复制/外链） | `title`、`subtitle`、`valueText`、`icon`、`tone`、`trailing`（`chevron` / `copy` / `external` / `none`，默认 `chevron`）、`onPress`、`disabled`、`bordered`、`monoValue` | 强制右侧动作符号区分于静态信息行；`pressed` 切换底色 + `Haptics` |

### 只读与条件交互族（3 个）

| 组件 | 职责 | 关键 Props | 关键视觉约束 |
| :--- | :--- | :--- | :--- |
| `InfoBadge` | 纯信息只读徽章 / 状态标 | `label`、`tone`、`dot`、`icon`、`size`（`xs` / `sm`）、`mono` | `pointerEvents="none"`，`radius.xs (5)` / `radius.sm (6)` + `ghostBg` 幽灵底 + `subtleBorder` |
| `TelemetryTile` | 遥测/状态指标砖块（默认只读，可选交互） | `label`、`value`、`subtitle`、`tone`、`icon`、`dot`、`ratio`、`onPress`、`actionHintLabel` | 无 `onPress` 时用下沉底 `surface.recessed (#14171F)`；传入 `onPress` 自动升级为凸起层并渲染 `chevron-forward` |
| `NoticeBanner` | 提示横幅（默认只读，可选行动 CTA） | `message`、`title`、`tone`（不含 `neutral`）、`icon`、`onPress`、`actionLabel` | 传入 `onPress` 时右侧强制渲染带 `chevron-forward` 的 CTA 胶囊，杜绝与只读提示框混用 |

### 兼容封装

- **`PrimaryButton`**（`src/components/PrimaryButton.tsx`）：既有全宽主按钮兼容封装，保留 `label`、`onPress`、`disabled`、`loading`、`variant`（`primary` / `warm` / `stop` / `destructive`），底层直接委托 `<ActionButton size="lg" fullWidth />`。

---

## 5. 独立 Design Token 规范与组件预览页

**路由**：`/tools/design-system`（`src/app/tools/design-system.tsx`，已在 `src/app/_layout.tsx` 注册为无头 `Stack.Screen`）

### 当前全部 3 个入口

| # | 入口位置 | 文件 | 触发方式 / 关键词 |
| :--- | :--- | :--- | :--- |
| 1 | **全局设置页** | `src/app/settings.tsx` | `外观、图标与开机图` 分区中 `AppIconSettingsCard` 下方的 `InteractiveRow`：「Design Tokens 与组件规范预览」 |
| 2 | **首页搜索直达横幅** | `src/app/(tabs)/index.tsx` + `src/lib/settings/settingsModel.ts` | 搜索以下任一关键词触发 `matchesDesignSystemQuickJumpQuery`：`design`、`token`、`tokens`、`affordance`、`组件规范`、`设计规范`、`设计语言`、`色板`、`调色板`、`组件预览`、`视觉规范` |
| 3 | **全局悬浮调试抽屉** | `src/components/diagnostics/FloatingDebugOverlay.tsx` | `QUICK_ROUTES` 列表直接包含 `'/tools/design-system'` |

### 5 大分区与 `44pt` 热区透视标尺

页面顶部提供 `FilterPill` 分区切换与 **`44×44pt 最小触控热区透视标尺`** 开关（`Switch` 及顶栏 `ActionChip` 双向联动）。开启后会在所有支持 `showHitTargetDebug` 的紧凑胶囊与按钮外围绘制琥珀色虚线框，直观验证 `computeMinTouchHitSlop()` 的补足范围：

1. **交互 vs 只读对比（Do & Don't）**：展示 `AFFORDANCE_SPEC_RULES` 四维对照表，以及 3 组实机对照场景（`FilterPill` vs `InfoBadge`、`TelemetryTile` 下沉只读 vs 凸起可点、`NoticeBanner` 只读 vs 可点行动横幅）。
2. **色彩与表面阶梯**：五级暗色表面深度列表 + 4 组语义主色卡（含 `computeWcagContrastRatio` 实时对比度与 AA/AAA 标注），轻点任意色块即可复制 Token 引用路径。
3. **圆角与排版标尺**：可视化展示 `radius.xs`–`radius.pill` 的轮廓归属（交互专属 / 只读专属 / 容器层）。
4. **交互控件沙盒**：通过 `SegmentedControl` 切换「常规可点 / Loading 态 / Disabled 禁用」，实时联调 `ActionButton`（变体 × 尺寸）、`SegmentedControl`、`FilterPill` 与 `InteractiveRow`（路由跳转与点击复制）。
5. **只读徽章与星标**：集中验收五色 `InfoBadge` 及相册整理领域星标/同步状态角标（`☁️ 1★ 淘汰`、`☁️ 3★ 入库`、`☁️ 4★ 优选`、`☁️ 5★ 精选`、`待同步 · 5★`、`本机 · 待删`、`归入「家庭日常」`）。

---

## 6. 本次 `8de9c8d` 全站改造进度与后续演进

### 6.1 `8de9c8d` 已落地页面与组件清单

| 文件 | 主要改造内容 |
| :--- | :--- |
| `src/constants/designTokens.ts` | 新建三层 Token、语义色板解析、`computeMinTouchHitSlop`、`computeWcagContrastRatio` 与 `AFFORDANCE_SPEC_RULES` |
| `src/constants/theme.ts` | 收口为 `DesignTokens` 的 `AppTheme` / `AppLayout` 兼容映射并 re-export 全部工具函数 |
| `src/components/ui/*.ts(x)` | 新建 8 个标准 UI 原语及 `index.ts`、`uiTypes.ts` |
| `src/components/PrimaryButton.tsx` | 重构为 `ActionButton`（`size="lg" fullWidth`）兼容封装 |
| `src/app/tools/design-system.tsx` + `src/app/_layout.tsx` | 上线 `/tools/design-system` 五分区预览页与 `44pt` 热区透视标尺，注册 Stack 路由 |
| `src/app/(tabs)/index.tsx` + `src/lib/settings/settingsModel.ts` | 首页只读徽章改用 `radius.sm` + 幽灵底、扩展卡片去除虚线框与误导性加号、补充 `pressed`/`hitSlop`/`accessibilityRole` 及设计规范搜索直达横幅 |
| `src/app/settings.tsx` | 在 `外观、图标与开机图` 分区接入 `InteractiveRow` 直达入口；筛选胶囊补充 `hitSlop` 与无障碍状态 |
| `src/components/ToolCard.tsx` | 只读状态/平台标签统一改用 `DesignTokens.radius.sm` 与 `readOnly.badge*Bg` / `hairlineBorder` |
| `src/components/diagnostics/FloatingDebugOverlay.tsx` | `QUICK_ROUTES` 接入 `'/tools/design-system'`；补齐按钮 `pressed`、`hitSlop` 与 `tab`/`button` 无障碍语义 |
| `src/components/device-info/LiveFpsViews.tsx` | 遥测槽切换至 `surface.recessed` / `recessedBorder`，可点击项补齐 `chevron-forward` / `copy-outline` 与 `pressed` 缩放反馈 |
| `src/app/tools/device-info.tsx` | 工具胶囊/筛选 pill/报告按钮补齐 `hitSlop`、`pressed`、`text.onBright` 前景与 `copy-outline` 指示，只读槽切至 `surface.recessed` |
| `src/app/tools/camera-flash.tsx` | 只读标签切至 `radius.sm` 与 `readOnly.badge*Bg`，操作按钮/内链补齐 `hitSlop`、`pressed` 与 `chevron-forward` |
| `src/app/tools/nas-download.tsx` | 顶栏按钮、操作 chip 与卡片次级按钮统一补齐 `hitSlop` 与 `pressed` 反馈 |
| `src/app/tools/net-speed.tsx` | 只读角标切至 `radius.sm` 与 `readOnly.badgeNeutralBg`，主按钮前景与加载指示器切至 `text.onBright`，分段/重置按钮补齐 `hitSlop`、`pressed` 与 `accessibilityRole` |
| `src/app/tools/storage-center.tsx` | 全量状态/分级徽章统一迁移至 `radius.sm` + `readOnly.badge*Bg` + `hairlineBorder`，补齐 `hitSlop`、`pressed` 与 `tab`/`button` 无障碍语义 |
| `src/app/tools/photo-cull.tsx`、`CullAuditStageModal.tsx`、`DeckProgressGridModal.tsx`、`NasOneStarCleanupModal.tsx` | 上线已标照片快速核对舞台（复用 `InfoBadge`），主视图接入 `SegmentedControl`，统一 `radius.sm`/`surface.recessed` 与 `hitSlop`/`pressed` |
| `tests/design-tokens.test.mts` | 单测强校验形状语法隔离、亮色主按钮 WCAG `>= 7:1`、`computeMinTouchHitSlop`、`resolveTonePalette` 与搜索直达关键词 |

### 6.2 后续迭代规范与可演进事项

1. **新页面与改动默认约束**：新增或改动控件优先直接复用 `@/components/ui/` 的 8 个原语；若因布局限制需自定义样式，必须引用 `DesignTokens`（严禁裸写 `borderRadius: 999` 给只读元素，严禁遗漏 `pressed`、`hitSlop` 与 `accessibilityRole`）。
2. **存量页面渐进迁入**：`src/app/` 与各工具页中仍有大量直接使用 `StyleSheet` + `DesignTokens` 的存量控件（目前 `@/components/ui` 仅在 `design-system.tsx`、`settings.tsx`、`photo-cull.tsx`、`CullAuditStageModal.tsx` 4 处直接导入），后续改动触及对应模块时可顺手替换为标准原语。
3. **预览页常驻入口（可选）**：如后续需要更显眼的日常访问路径，可在 `src/constants/tools.ts` 中将 `/tools/design-system` 注册并提至首页「兴趣实验室」常驻卡片位。
4. **清理模板遗留文件与旧按钮（✅ 已完成）**：早期 Expo 模板遗留的 9 个零引用文件（`src/constants/Colors.ts`、`src/components/{EditScreenInfo,ExternalLink,StyledText,Themed}.tsx`、`src/components/useColorScheme{,.web}.ts`、`src/components/useClientOnlyValue{,.web}.ts`）以及旧封装 `src/components/PrimaryButton.tsx`（全仓已 100% 迁移至 `ActionButton`）合计 **10 个历史遗留文件**已于 2027-01 重构中安全移除。
5. **实心 `danger` 按钮对比度优化（可选）**：当前 `#FFFFFF` on `#FF6B6B` 实算对比度为 `2.78:1`，如需满足严格 WCAG AA（`>= 4.5:1`），可在保留浅底红框变体（`destructiveSoft`）的同时评估加深 `destructiveBg` 或改用深墨色前景并纳入 `tests/design-tokens.test.mts`。

---

## 7. 原生 Liquid Glass 与跨平台降级规范

为支撑全屏沉浸画布（如 `/tools/photo-cull` 主审片台与 `CullAuditStageModal` 核对舞台）上的低遮挡悬浮 HUD，项目引入 `expo-glass-effect`（`~58.0.6`），并在 `src/components/ui/LiquidGlassSurface.tsx` 中统一封装跨平台原语（通过 `@/components/ui` 导出 `LiquidGlassSurface`、`LiquidGlassContainer`、`isNativeLiquidGlassSupported`、`LiquidGlassSurfaceProps` 与 `LiquidGlassContainerProps`）。

### 7.1 `regular` vs `clear` 光学切档

悬浮层是否与照片画面交叠由纯函数几何预算引擎 `computeAdaptiveStageLayout` 判定，并通过 `resolveHudGlassStyle(overlapsPhoto)` 映射为两档玻璃光学材质：

| 档位 | 触发条件（`overlapsPhoto`） | `glassEffectStyle` | 默认 `tintColor` | 降级背景色 | 适用场景 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **黑边档** | `false`（纯暗房留白内） | `'regular'` | `rgba(12, 15, 22, 0.36)` | `rgba(14, 17, 24, 0.86)` | 悬浮层完全位于黑边区域，呈现沉稳暗房质感 |
| **叠图高透档** | `true`（与 `photoRect` 交叠） | `'clear'` | `rgba(10, 12, 18, 0.24)` | `rgba(12, 15, 22, 0.66)` | 悬浮层浮在照片像素上方，提升背景透出与折射感 |

关键参数约定：

- **`animateStyle`**：开启后向 `GlassView` 传入 `{ style, animate: true, animationDuration: 0.18 }`，令切档过渡柔和无跳变。
- **`borderRadius`**（默认 `18`）：必须直接施加在原生 `GlassView` / 降级 `View` 节点上，确保 iOS `cornerConfiguration` 正确裁剪折射边缘。
- **`colorScheme`**（默认 `'dark'`）：与全站暗色主题保持一致；原生层统一保留 `StyleSheet.hairlineWidth` 的 `rgba(255, 255, 255, 0.14)` 描边。
- **`LiquidGlassContainer`**：传入 `spacing` 将相邻玻璃胶囊编组为可融合的液态玻璃组；降级态自动退回普通 `View`。

### 7.2 `GlassView.swift` 初始挂载陷阱（务必遵守）

> **`expo-glass-effect` 的原生 `GlassView.swift` 要求组件初始挂载时有效 `opacity > 0.02` 才会安装 `UIGlassEffect`。**

- **严禁**以 `opacity: 0` 初始挂载 `<LiquidGlassSurface />` 或 `<LiquidGlassContainer />`（否则后续把透明度动画到 `1` 时也无法出现原生玻璃折射层）。
- 所有淡入/淡出、缩放/拖拽 `120ms` 退避及纯净看图显隐动画，**必须施加在已挂载完成的外层 Reanimated `Animated.View` 容器上**，且初始 `opacity` 保持为 `1`；隐藏态配合 `pointerEvents="none"` 避免拦截底层手势。

### 7.3 无障碍「减少透明度」与跨平台降级策略

1. **运行时能力检测**：`isNativeLiquidGlassSupported()` 仅在 `Platform.OS === 'ios'` 下通过 `try / catch` 安全调用 `isGlassEffectAPIAvailable() && isLiquidGlassAvailable()`，兼容旧原生包、Android、Web 与 `node --test`。
2. **iOS 无障碍联动**：组件内部监听 `AccessibilityInfo.isReduceTransparencyEnabled()` 与 `reduceTransparencyChanged` 事件（仅 iOS 订阅，卸载时自动 `remove()`）；开启「减少透明度」后立即切换至不透明高对比暗色降级层，`LiquidGlassContainer` 同步退回普通 `View`。
3. **跨平台视觉兜底**：Android、Web 及低版本 iOS 统一渲染高通透暗色玻璃层（`backgroundColor` 按上表两档取值 + `1px` `rgba(255, 255, 255, 0.14)` 描边），保持与原生 iOS 26+ 一致的空间层级与文本对比度。
4. **预览验收入口**：`/tools/design-system` 已新增 **`Liquid Glass`** 分区，实时展示运行时原生支持状态徽章、挂载陷阱提醒、`regular` 黑边档、`clear` 叠图高透档与降级视觉对照。
