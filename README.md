# AndyPhoneTool

跨端个人快捷工具箱与项目 Hub，基于 [Expo](https://expo.dev) 构建，支持 iOS / iPad / Android / Apple Silicon Mac 与 Web 预览。

## 新机器快速开始

```bash
git clone https://github.com/changzuozhen/AndyPhoneTool.git
cd AndyPhoneTool
nvm install && nvm use          # 可选，推荐 Node 22
npm run setup                   # 一键配置：镜像 + 依赖 + aptool
npm run setup -- --zsh          # 可选：全局 aptool 命令
source ~/.zshrc                 # 注入 zsh 后执行

npm run tool                    # 交互式开发菜单
npm run ios                     # 启动 iOS 调试
npm run mac                     # Apple Silicon Mac（Designed for iPad）原生构建并启动
npm run web                     # Web / 桌面浏览器预览
```

完整配置说明见 **[`docs/setup.md`](docs/setup.md)**。
平板与 Mac 适配规范见 **[`docs/responsive-and-hub-design.md`](docs/responsive-and-hub-design.md)**。

## 功能

- **可扩展工具导航首页（Hub）**：
  - 声明式多维工具注册表（随手工具 / 影像与 NAS / 系统与网络 / 兴趣实验室）
  - 实时多词搜索（Web 端支持 `⌘K` / `Ctrl+K` / `/` 聚焦，`Esc` 清空）、分类计数胶囊、置顶收藏与最近使用持久化
  - 响应式自适应布局：手机单列列表、平板 2 列网格、Mac/宽屏 3 列网格与居中限宽容器
- **弹弓弹道实验室**（迁自 [`slingshot-aim-lab`](https://github.com/changzuozhen/slingshot-aim-lab)）：
  - 100% 离线内嵌完整模拟器：RK4 外弹道、眼位视差、横/竖握、双平面 `Z−P` / `A−T`、A/B 对比、三维响应面与双正交切面、最大射距与 54 条术语表
  - 预处理展开 `light-dark()` 为双主题 CSS 变量实现秒切深/浅色不重载；原生端通过 `postMessage` 桥接 Schema v4 JSON 配置导入/导出
  - 同步脚本：`node scripts/sync-slingshot-lab.mjs [--source <path>]`
- **手电筒相机**：
  - 进入即开启后置摄像头与闪光灯
  - 提供明确的手电筒开关，避免设备亮度档位差异造成误导
  - 前置化妆镜模式：屏幕白色边框补光并临时提升亮度，关灯后自动全屏预览
  - 系统连续自动对焦 + 中心对焦框指示
  - 双指捏合缩放，实时显示缩放比例
- **设备信息中心**：
  - 基于本地 Expo 原生模块 `device-telemetry` 采集 Mach VM / `ActivityManager` 内存拆解、存储空间、最高刷新率、`requestAnimationFrame` 实时 FPS、散热状态（Thermal State）与电池温压功率
  - 完整多网卡与 VPN 隧道状态表，支持轻点复制任意行、IP 隐私脱敏与一键复制 Markdown 诊断报告
  - 修复传感器实验室为完整三轴读数，新增 2D 电子水平仪靶心气泡盘、电子罗盘方位角及气压/环境光检测
- **网速悬浮窗**：
  - 基于本地 Expo 原生模块 `net-speed-overlay` 在其他应用上方显示实时上/下行网速
  - Android 端支持过滤 `TRANSPORT_VPN` 防虚拟网卡双重计数、Canvas 双色实时波形、松手贴边磁吸、双击循环切换形态与闲时半透明降噪
  - iOS 端采用宽幅自适应画中画（PiP）视频帧渲染与 `AVAudioSession` 音频混音共存；页内常驻 60 点波形看板与多节点延迟抖动诊断
- **相册滑卡整理（Phoom 风格）**：
  - 四向滑卡筛片（左滑入待删暂存池免中途弹窗、右滑保留、上滑精选、下滑跳过）+ 多步 Undo 撤销
  - 底部常驻快捷相册/星标胶囊栏（支持自定义新建胶囊）、3 秒连拍胶片条对比与统一审片进度标注统计口径（全范围总数与分项展示）
  - 端侧快速验脸（`modules/vision-face-detector`）与持久化特征索引缓存（`face-detect-cache`，命中后切图免重算）；支持双击 `2.4x` 对焦点放大、手动放大态贴边 `0ms` 切图与跨照片智能同位对比，以及拍摄参数 / GPS 位置浮层（EXIF/GPS Overlay）
  - 滑动窗口预加载与默认 `512 MB` **7 档**图片缓存限额（`128 MB–8 GB`，防双重落盘，支持后台自动 LRU 裁剪）、全屏缩略图进度定位跳转、登录筛选上下文保留与微批自动上云
  - 支持本机系统相册（一次性确认移入「最近删除」）、Synology Photos（`RAW+JPG` / `MP4+XML` 同词干成组审片标星，配合 `modules/nas-tls-client` 加密直连与钥匙串双写三级自愈）与离线演示沙盒
  - 完整交互与架构设计规格见 [`docs/photo-cull-design.md`](docs/photo-cull-design.md)
- **NAS 下载管理（Synology Download Station）**：
  - 实时总速率仪表盘、任务状态筛选、暂停/继续/移除
  - 支持剪贴板 `magnet:`/URL、本地 `.torrent` 上传、NAS 共享目录浏览与 `magnet://` 深链直调
  - 与相册模块共享原生钥匙串凭据存储、双写自愈备份、2FA 动态码登录与 `Secure SignIn` 直拉
- **本地存储与缓存治理中心（`/tools/storage-center`）**：
  - 全量透视 **8 类**沙盒存储桶、**29 项**受管 `AsyncStorage` 键值（经 `src/constants/storageKeys.ts` 单一事实源穷尽分类，保护未同步草稿、时间锚点、误报白名单、Perf HUD 配置与多端同步墓碑）与 **8 个** `Keychain` 槽位（含容量阈值告警与双写镜像对账）
  - 防双重磁盘缓存校验、11 类存储健康自检异常暴露（技术证据可折叠查看），以及采用人话说明与「清理后体感」提示的分级清理（配额裁剪 / 验脸索引 / `L1`–`L3`）
  - 完整设计与安全锁规格见 [`docs/storage-and-settings-design.md`](docs/storage-and-settings-design.md)
- **全局设置中心（`/settings`）与 6 大独立子设置域**：
  - 采用「6 大设置分类总览 + 实时关键词检索 + 6 个独立子路由页」架构，保留隐藏底部 TabBar 的单屏 Hub 形态：
    - `/settings/account`（账号与安全：群晖共享凭据、2FA、证书信任）
    - `/settings/cull`（相册与审片：手势模式、画布与已淘汰视觉、NIMA 模型与时间基准）
    - `/settings/storage`（存储与缓存：**7 档**图片缓存上限 `128 MB / 256 MB / 512 MB 默认 / 1 GB / 2 GB / 4 GB / 8 GB` 及自定义 `32–8192 MB`，`≥ 4 GB` 自动触发 2 GB 设备空间余量预警）
    - `/settings/monitor`（监控与浮窗：统一标明「应用内性能 HUD」「系统网速悬浮窗」「设备信息页内高开销采样」三层生效边界）
    - `/settings/appearance`（外观与工作台：主题图标切换、工作台偏好与 Design Tokens 入口）
    - `/settings/diagnostics`（诊断与系统：悬浮调试胶囊、构建溯源与日志导出）
  - 内置**跨设备扫码接续**（`modules/lan-handoff` + `DeviceHandoffModal`）：支持 L2 局域网免密直传（`AES-256-GCM`）与 L1 离线口令单码，脱敏隐藏内网 IP、权限永久拒绝提供系统设置跳转闭环
  - 完整设计见 [`docs/storage-and-settings-design.md`](docs/storage-and-settings-design.md) 与 [`docs/perf-hud-and-settings-map.md`](docs/perf-hud-and-settings-map.md)
- **Design Tokens 与组件规范预览页（`/tools/design-system`）**：
  - 建立三层语义 Token（`Primitives` / `DesignTokens` / `AppTheme` & `AppLayout` 兼容层）与 `src/components/ui/` **9 个**标准原语（含 `LiquidGlassSurface` / `LiquidGlassContainer` 原生液态玻璃与降级封装），明确区分可点击控件与只读徽章并内置 `44×44pt` 热区透视标尺
  - 可从全局设置 `外观与工作台`、首页搜索（`design` / `token` / `组件规范` / `调色板` 等）或悬浮调试抽屉 `QUICK_ROUTES` 进入
  - 完整规范与改造清单见 [`docs/design-system-and-tokens.md`](docs/design-system-and-tokens.md)
- **内置诊断与验证实验室路由（`/tools/nas-sync-probe`、`/tools/synology-api-lab`）**：
  - 未占用默认首页 7 个日常工具槽位，可通过首页关键词搜索直达或在开启全局调试胶囊后从「调试与规范实验室」折叠分区进入
  - `nas-sync-probe` 用于跨设备审片同步与星级过滤实机探针验证；`synology-api-lab` 用于 Synology API 参数与响应调试
- **应用内原生性能 HUD（`modules/perf-hud-overlay`）**：
  - 双端原生透传悬浮层（iOS `PassThroughWindow` / Android `decorView`），支持 3 种形态、4 套主题、4 套预设、9 项指标、异常发光折线心电图与「仅异常显形」模式，默认关闭、零后台开销
  - 详见 [`docs/perf-hud-and-settings-map.md`](docs/perf-hud-and-settings-map.md)
- **全局悬浮调试台与 `aptool diag` 零人工真机桥接**：
  - 可贴边拖拽悬浮调试胶囊与四页签控制台（日志 / 状态 / 动作 / 桥接），统一由全局 `DebugRegistry` 与共享协议契约 `src/constants/debugBridgeContract.ts` 驱动状态快照与远程调试动作
  - 支持 L1 物理连接零点击信箱（iOS `devicectl` / Android `adb`，Release 可用）与 L2 可选局域网实时流（`aptool diag tail --live`），全程严格脱敏
  - 架构与协议见 [`docs/floating-debug-bridge-design.md`](docs/floating-debug-bridge-design.md) 与 [`docs/app-log-export-design.md`](docs/app-log-export-design.md)

## 技术栈

- Expo SDK 58 + Expo Router + React Native 0.88
- TypeScript
- `expo-camera` / `expo-brightness`（相机、闪光灯、屏幕补光与缩放）
- `expo-battery` / `expo-device` / `expo-network` / `expo-sensors`（设备参数与传感器）
- `expo-media-library` / `expo-image` / `expo-haptics`（相册读取、批量管理与手势反馈）
- `expo-secure-store` / `expo-document-picker` / `expo-clipboard`（钥匙串凭据与种子上传）
- `react-native-gesture-handler` / `react-native-reanimated`（四向滑卡与捏合缩放）
- `modules/app-icon-switcher`（应用图标主题动态切换原生模块，iOS Alternate Icons / Android Activity Alias）
- `modules/device-telemetry`（Swift Mach/Darwin / Kotlin 硬件、散热、电池与网卡遥测模块）
- `modules/image-quality-analyzer`（端侧画质/清晰度/曝光分析与 iOS 18 美学评分原生模块）
- `modules/lan-handoff`（跨设备扫码接续局域网 `AES-256-GCM` 直传与离线口令加解密原生模块）
- `modules/nas-tls-client`（Synology 自签证书 TLS 校验与直连图片落盘传输模块）
- `modules/net-speed-overlay`（Swift PiP / Kotlin 原生悬浮窗模块）
- `modules/perf-hud-overlay`（双端原生透传应用内性能 HUD 与异常发光波形模块）
- `modules/vision-face-detector`（端侧人脸与闭眼特征检测原生模块，配合持久化索引加速连拍追脸）
- `aptool` CLI（开发/构建快捷入口，内置 7 行调试 App Icon 溯源生成器与 `diag` 零人工真机桥接）

## 设计

需求明细与设计 Token 见 [`design/REQUIREMENTS.md`](design/REQUIREMENTS.md)。  
使用 [Pencil](https://pencil.dev) 维护 `design/AndyPhoneTool.pen` 设计稿（需在 Pencil 中打开该文件后，Agent 可通过 MCP 协作）。

## 开发

### aptool 调试工具

| 调用方式 | 示例 |
|----------|------|
| 交互菜单 | `npm run tool` |
| 项目内直调 | `npm run tool -- dev ios` |
| 全局（需 setup --zsh） | `aptool` / `aptool adr` |

常用命令：

```bash
npm run tool -- dev start        # Metro 开发服务
npm run tool -- dev ios          # iOS Expo Go
npm run tool -- adr              # Android Dev Build（相机完整）
npm run tool -- ai               # iOS Dev Build 真机调试
npm run package:local            # 选择平台及 debug/release 后构建
npm run tool -- env setup-cn     # 修复国内镜像配置
npm run tool -- shell status     # 检查 zsh 注入状态
npm run tool -- ss               # 查看 8 槽位并行协作状态（slot status）
npm run tool -- sa -b feat/foo --intent "任务简述" --scope "src/foo"  # 借槽位（slot acquire）
npm run tool -- sl --ship        # 隐私门禁 + 单线落主线并归还（slot land）
npm run tool -- sp               # 主仓合并搭车安装全部在线真机（slot ship）
```

详见 [`docs/aptool-cli.md`](docs/aptool-cli.md) 与多会话并行协作指南 [`docs/multi-session-collab.md`](docs/multi-session-collab.md)。

### 代码校验与架构门禁

```bash
npm run verify      # 完整校验：typecheck（含 tsconfig.test.json）+ check:arch + 全量单测
npm run typecheck   # 主仓 + 全部 tests/*.test.mts + @andyphonetool/aptool 类型检查
npm run check:arch  # 四合一零依赖架构护栏（行数棘轮 / 存储键 SSOT / BFS 可达性 / 静态隐私）
npm test            # Node 原生 TS 单测（root "type": "module"，零模块告警）
npm run aptool:build
```

仓库内置受管 Git Hooks（`scripts/git-hooks/pre-commit` 与 `pre-push`），在执行 `npm run setup`、`npm install`（`prepare`）或 `aptool slot` 初始化时会自动挂载 `core.hooksPath`：
- 在主仓 Anchor 直接 `git commit` / `git push` 会被拦截并引导使用 `aptool slot` 隔离槽位流程（紧急逃生阀：`APTOOL_ALLOW_ANCHOR_COMMIT=1` / `APTOOL_ALLOW_ANCHOR_PUSH=1`）。
- 在隔离槽位内提交会自动对暂存区执行隐私快扫与 `scripts/check-arch-health.mjs` 架构门禁校验。

### 国内网络

项目已配置 [npmmirror](https://npmmirror.com) 镜像，详见 [`docs/development-china.md`](docs/development-china.md)。

```bash
npm run setup:cn    # 仅刷新镜像配置（不必重装依赖）
```

### 通用命令

```bash
npm start           # 启动 Metro
npm run ios         # iOS 调试
npm run android     # Android 调试
npm run mac         # Apple Silicon Mac（Designed for iPad）原生构建并启动（亦可用 aptool am）
npm run web         # Web / 桌面浏览器预览
```

> 相机闪光灯与物理运动传感器需在真机测试；Mac 与平板会自动切换前置预览、动态网格列数与传感器降级提示。

## 开屏图重新生成

```bash
node scripts/generate-splash-assets.mjs
```

使用 macOS CoreGraphics + `sips` 渲染与品牌蓝图 “A” 徽标一致的深空开屏图（严格居中于 Android 12+ 圆形安全区），并同步输出 `src/assets/images/splash-icon.png`、iOS `SplashScreenLogo.imageset` 与 Android `drawable-*/splashscreen_logo.png`。

## 项目结构

```
src/
  app/                  # Expo Router 路由
  components/           # UI 组件
  constants/            # 主题、工具注册表
  assets/               # 图片、字体
modules/
  app-icon-switcher/          # 应用图标主题动态切换原生模块
  device-telemetry/           # 硬件、散热、电池与网卡原生遥测模块
  image-quality-analyzer/     # 端侧画质分析与 iOS 18 美学评分原生模块
  lan-handoff/                # 跨设备扫码接续局域网直传与加解密原生模块
  nas-tls-client/             # NAS 自签 TLS 校验与加密图片缓存模块
  net-speed-overlay/          # 网速悬浮窗原生模块（iOS PiP / Android 悬浮窗）
  perf-hud-overlay/           # 双端原生透传应用内性能 HUD 模块
  vision-face-detector/       # 端侧人脸检测原生模块
packages/aptool/              # 开发 CLI（Node/TS，含 diag 真机桥接）
scripts/
  setup.sh                    # 新机器一键配置
  setup-china-env.sh          # 国内镜像配置
docs/
  setup.md                              # 新机器配置指南
  development-china.md                  # 国内镜像与网络配置
  aptool-cli.md                         # aptool 使用与 diag 桥接示例
  aptool-design.md                      # aptool CLI 设计规格
  multi-session-collab.md               # 多会话 8 槽位并行协作规范与机制
  photo-cull-design.md                  # 相册滑卡整理交互与架构设计规格
  photo-cull-sync-and-rating-todo.md    # 跨设备同步漏洞与星级过滤实测验证
  photo-map-tour-design.md              # 相册时空巡游（航图沙盘）产品与架构规格
  synology-photos-api-reference.md      # Synology Photos API 实测与避坑手册
  nas-companion-mailbox-design.md       # NAS 伴生套件单向索引仓与认证加密信箱架构设计
  nas-companion-implementation-todo.md  # NAS 伴生套件跨设备续工实施清单与模块拆分蓝图
  net-speed-overlay-plan.md             # 网速悬浮窗设计与实现方案
  perf-hud-and-settings-map.md          # 原生性能 HUD 与脑图式设置中心总结
  responsive-and-hub-design.md          # 平板 / Mac 适配与可扩展工具 Hub 设计
  app-log-export-design.md              # 全局运行日志采集与诊断导出方案
  floating-debug-bridge-design.md       # 全局悬浮调试台与 aptool diag 桥接设计
  storage-and-settings-design.md        # 本地存储治理中心与全局设置中心设计
  design-system-and-tokens.md           # 三层 Design Tokens、Affordance 规范与 UI 原语
  ui-self-verify.md                     # 审片台 UI 分层 Mock 与自闭环验收说明
  three-perspective-refactor-summary.md # 三视角审视与架构体验重构总结
```

## 扩展新工具 / 个人项目（2 步）

1. 在 `src/constants/tools.ts` 的 `TOOLS` 数组中注册元信息（`category`、`kind`、`icon`、`accentColor`、`tags`、`keywords`、`platforms` 等）
2. 在 `src/app/tools/` 下新增页面，并在 `src/app/_layout.tsx` 的 Stack 中注册路由

首页搜索、分类筛选、置顶收藏、最近使用与多列响应式网格会自动生效。

## License

MIT
