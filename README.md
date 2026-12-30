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
  - 底部常驻快捷相册/星标胶囊栏（支持自定义新建胶囊）、3 秒连拍胶片条对比、双击 `2.4x` 对焦点放大与视口锁定
  - 支持本机系统相册（一次性确认移入「最近删除」）、Synology Photos（`RAW+JPG` / `MP4+XML` 同词干成组审片标星）与离线演示沙盒
  - 完整交互与架构设计规格见 [`docs/photo-cull-design.md`](docs/photo-cull-design.md)
- **NAS 下载管理（Synology Download Station）**：
  - 实时总速率仪表盘、任务状态筛选、暂停/继续/移除
  - 支持剪贴板 `magnet:`/URL、本地 `.torrent` 上传、NAS 共享目录浏览与 `magnet://` 深链直调
  - 与相册模块共享原生钥匙串凭据存储与 2FA 动态码登录

## 技术栈

- Expo SDK 58 + Expo Router + React Native 0.88
- TypeScript
- `expo-camera` / `expo-brightness`（相机、闪光灯、屏幕补光与缩放）
- `expo-battery` / `expo-device` / `expo-network` / `expo-sensors`（设备参数与传感器）
- `expo-media-library` / `expo-image` / `expo-haptics`（相册读取、批量管理与手势反馈）
- `expo-secure-store` / `expo-document-picker` / `expo-clipboard`（钥匙串凭据与种子上传）
- `react-native-gesture-handler` / `react-native-reanimated`（四向滑卡与捏合缩放）
- `modules/net-speed-overlay`（Swift PiP / Kotlin 原生悬浮窗模块）
- `modules/device-telemetry`（Swift Mach/Darwin / Kotlin 硬件、散热、电池与网卡遥测模块）
- `aptool` CLI（开发/构建快捷入口，内置 7 行调试 App Icon 溯源生成器）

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
```

详见 [`docs/aptool-cli.md`](docs/aptool-cli.md)。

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
packages/aptool/        # 开发 CLI（Node/TS）
scripts/
  setup.sh              # 新机器一键配置
  setup-china-env.sh    # 国内镜像配置
docs/
  setup.md              # 新机器配置指南
  aptool-cli.md         # aptool 使用说明
  photo-cull-design.md  # 相册滑卡整理交互与架构设计规格
```

## 扩展新工具 / 个人项目（2 步）

1. 在 `src/constants/tools.ts` 的 `TOOLS` 数组中注册元信息（`category`、`kind`、`icon`、`accentColor`、`tags`、`keywords`、`platforms` 等）
2. 在 `src/app/tools/` 下新增页面，并在 `src/app/_layout.tsx` 的 Stack 中注册路由

首页搜索、分类筛选、置顶收藏、最近使用与多列响应式网格会自动生效。

## License

MIT
