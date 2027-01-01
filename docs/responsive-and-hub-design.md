# 平板 / Mac 屏幕适配与可扩展工具 Hub 设计

本文档沉淀 `AndyPhoneTool` 面向 **iPhone / iPad / Android 手机与平板 / Apple Silicon Mac / Web** 的响应式布局契约、原生能力降级矩阵以及新个人项目接入规范。

## 1. 断点与运行形态模型

核心纯逻辑位于 `src/lib/responsive/layoutMath.ts`（零 React / React Native 依赖，可由 Node 单测直引），运行时 Hook 位于 `src/lib/responsive/useResponsiveLayout.ts`。

| 断点 | 窗口宽度 | 首页网格列数 | 仪表盘列数 | 光筛复查网格 | 主内容最大宽度 | 弹弓画布模式 |
| --- | --- | --- | --- | --- | --- | --- |
| `compact` | `< 680 px` | `1`（列表卡片） | `1` | `3` | 全宽 | 隐藏桌面悬浮窗 / 禁用 `resize` |
| `medium` | `680–1023 px` | `2`（网格卡片） | `2` | `5` | `920 px` | 自适应双栏/上下布局 |
| `expanded` | `>= 1024 px` | `3`（网格卡片） | `2`（信息卡）/ 4（概览） | `6` | `1200 px` | 完整桌面双栏与悬浮观察窗 |

运行形态（`RuntimeFormFactor`）分为 `phone`、`tablet`、`mac`、`web`：
- iOS 原生模块 `device-telemetry` 新增上报 `isIosAppOnMac`、`isMacCatalyst` 与 `userInterfaceIdiom`；
- Android 依据 `Device.getDeviceTypeAsync()` 与最小边 `>= 600 px` 识别平板；
- Web / 桌面浏览器直接标记为 `web`。

## 2. Mac 运行路径

1. **原生 Mac（Apple Silicon · Designed for iPad）**
   - `npm run mac` 或 `aptool am` / `aptool dev run-mac [--release] [--skip-launch]`；
   - `xcodebuild` 使用目标 `platform=macOS,arch=arm64,variant=Designed for [iPad,iPhone]`，复用全部 4 个 Swift 本地 Expo 模块。
2. **Expo Web（全平台桌面浏览器）**
   - `npm run web` 或 `npx expo export --platform web`；
   - 支持所有纯 JS/Web 工具与弹弓弹道实验室（通过 `<iframe srcDoc>` 运行同一离线页面与桥接协议）。

## 3. 各工具大屏适配与降级策略

| 工具 | 平板 / Mac 布局策略 | 硬件 / 平台降级保护 |
| --- | --- | --- |
| **首页工具 Hub** | Hero 左右两栏（品牌 + 搜索栏）、分类胶囊、常用/最近直达、2–3 列精准像素宽度网格；右上角常驻 `设置` 胶囊（窄屏与标题同行、宽屏位于搜索栏右侧）维持隐藏底部 TabBar 的单屏 Hub 形态 | Web 端支持 `⌘K` / `Ctrl+K` / `/` 聚焦搜索、`Esc` 清空；搜索关键词命中设置项时浮现直达横幅 |
| **弹弓弹道实验室** | 顶栏 `maxWidth="full"`，主体离线视图铺满窗口，≥1200 px 激活双栏与悬浮观察窗 | 预处理展开 `light-dark()` 为双主题 CSS 变量；原生端 `postMessage` 桥接 JSON 导入/导出 |
| **手电筒相机** | 宽屏底部控制栏限宽 `520 px` 居中悬浮圆角 | `mac` 形态自动优先前置补光镜，避免强开无硬件后置闪光灯 |
| **设备信息中心** | `maxWidth={1080}`，顶部概览 `expanded` 断点等宽 4 列横排（`flex: 1, flexBasis: 0` 防溢出）、信息卡片居中限宽 | 运动传感器先调 `isAvailableAsync()`，无硬件时温和降级静默 |
| **网速悬浮窗** | `dashboardColumns >= 2` 时切换 `maxWidth={1120}` 双列仪表盘（左栏实时速率/波形/延迟，右栏浮窗控制与偏好），窄屏维持单栏 | `mac` / `web` 不支持系统悬浮窗时显示提示，保留页内波形与延迟诊断；iOS 区分 `en0` Wi-Fi 与 `en1+` USB-C 以太网 |
| **相册滑卡整理** | 滑卡主舞台随宽屏/横屏放宽至 `680 / 820 px`（`SwipeDeckCard` 同步消费 `photoStageMaxWidth`）；准备页、复查页顶栏/标签/底栏与悬浮恢复条统一 `ResponsiveContainer` 对齐；进度总览网格响应式 `4 / 6 / 8` 列（绑定 `key` 防崩）；底部弹窗宽屏限宽 `640 px` 圆角悬浮 | Web 端支持 `← / → / ↑ / ↓` 与 `Z` 撤销键盘快捷键 |
| **NAS 下载管理** | `maxWidth={1080}`，宽屏任务列表基于 `onLayout` 精确像素宽度双列网格、全部弹窗（含目录选择）限宽 `modalMaxWidth` | `synology-securesignin://` 拉起不可用时回退内置输入框与剪贴板 OTP 自动识别 |
| **本地存储与缓存治理中心（`/tools/storage-center`）** | `maxWidth={1080}`，顶部 KPI 概览卡片在 `expanded` 断点等宽 4 列单行横排（`flexWrap: 'nowrap'`, `flex: 1, flexBasis: 0`），其余断点 2 列流式排布 | Web 端跳过原生沙盒文件系统遍历与清理动作，保留视图结构与策略说明 |
| **全局设置中心（`/settings`）** | `maxWidth={960}` 居中单栏卡片流，自定义输入弹窗限宽 `420 px`；不占用 `TOOLS` 卡片位，维持首页单屏 Hub | Web 端跳过 Keychain / 原生专属项读取，危险操作自动回退页内确认弹窗 |
| **悬浮调试胶囊** | 窗口尺寸变更时经 `resolvePillPointFromRatio` 自动钳制贴边 | 抽屉宽屏限宽 `680 px` 居中展示；顶栏含 `全局设置` 快捷入口 |

## 4. 两步接入新个人项目

`AndyPhoneTool` 的工具索引已从静态占位列表升级为声明式注册表（`src/constants/tools.ts` + `src/lib/tools/toolIndex.ts`），后续迁入新的独立工具或有趣项目只需：

1. **在 `src/constants/tools.ts` 的 `TOOLS` 中追加一项**：指定 `category`（如 `'labs'`）、`kind: 'personal-project'`、`icon`、`accentColor`、`platforms`、`tags`、`keywords` 与可选 `badge` / `sourceRepo`。
2. **新增路由页面 `src/app/tools/<id>.tsx` 并在 `src/app/_layout.tsx` 注册 `<Stack.Screen>`**。

首页搜索、分类计数、置顶收藏、最近使用与多列响应式网格会自动生效，无需再手动维护 `ICON_MAP` 或布局模板。
