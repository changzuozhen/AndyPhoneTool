# 审片台 UI 分层 Mock 与自闭环验收说明

本文说明 AndyPhoneTool 审片台（Photo Cull）的 **L1–L4 分层 Mock 与自动化视觉验收体系**，确保改动在零相册权限、零外网依赖、零仓库污染的前提下可快速复现与审查。

## 分层体系（L1–L4）

| 层级 | 目的 | 载体 |
| --- | --- | --- |
| **L1 纯逻辑单测** | 校验滑卡状态机、缩放钳制、人脸排序、显示配置持久化等确定性数学与状态逻辑 | `node --test tests/*.test.mts` |
| **L2 离线确定性样片** | 覆盖标准画幅、超长截图、单人脸/多人脸闭眼与 3s 连拍簇，SVG data URI 零网络秒开 | `src/lib/photo-cull/demoProvider.ts` |
| **L3 运行时调试控制桥** | 通过 `appDebugRegistry` 注册的调试动作与深链控制页面状态，无需手工点击 | `andyphonetool://debug-ctl?action=...&args=...` |
| **L4 模拟器截图矩阵** | 在指定 iOS 模拟器上自动切换显示预设、方向与人脸巡检并输出 PNG 至临时目录 | `scripts/verify-ui-matrix.sh` |

## `demoProvider.ts` 标准样本索引表

现有样本 ID 与前 7 项顺序保持完全兼容，新增 4 个标准画幅测试样片追加在末尾：

| 索引 | Asset ID | 画幅 / 尺寸 | 关键特性 | 人脸 Mock |
| ---: | --- | --- | --- | --- |
| `0` | `demo-cam-1` | `3:4` (`1200×1600`) | 连拍簇 `burst-demo-1` #1/3 | 1 张（睁眼） |
| `1` | `demo-cam-2` | `3:4` (`1200×1600`) | 连拍簇 `burst-demo-1` #2/3 | 1 张（`blinkSuspected: true`） |
| `2` | `demo-cam-3` | `3:4` (`1200×1600`) | 连拍簇 `burst-demo-1` #3/3 | 1 张（睁眼） |
| `3` | `demo-group-1` | `4:3` (`1600×1200`) | 三人合照（乱序输入按 X 重排） | 3 张（中间脸 `blinkSuspected: true`） |
| `4` | `demo-shot-1` | `1179×2556` | `isScreenshot: true` 临时截图 | 0 张 |
| `5` | `demo-video-1` | `16:9` (`1920×1080`) | `mediaType: 'video'` MP4+XML | 0 张 |
| `6` | `demo-life-1` | `4:3` (`4032×3024`) | 实况照片示例 | 0 张 |
| `7` | `demo-std-3x2` | `3:2` (`1500×1000`) | 标准横图比例测试 | 0 张 |
| `8` | `demo-std-2x3` | `2:3` (`1000×1500`) | 标准竖图单人脸（验收单脸巡检与小地图） | 1 张（睁眼） |
| `9` | `demo-std-21x9` | `21:9` (`2100×900`) | 超宽电影画幅（验收 fit/cover 对照） | 0 张 |
| `10` | `demo-std-1x3-shot` | `1:3` (`900×2700`) | `isScreenshot: true` 手机超长截图 | 0 张 |

代码内同步导出 `DEMO_ASSET_INDEX` 常量，方便测试或调试逻辑按语义引用索引。

## `appDebugRegistry` 审片台调试动作与信箱调用示例

深链协议定义见 `src/lib/diagnostics/debugRegistryLogic.ts`（`andyphonetool://debug-ctl?action=<name>&args=<URL-encoded JSON>`）。**在 iOS 模拟器上推荐通过 `aptool diag exec` 或 `Library/Caches/app-logs/cmd-request.json` 信箱投递**，避免 `xcrun simctl openurl` 在 iPadOS 27 下触发系统确认弹窗。矩阵脚本使用以下 4 个动作：

1. `nav.goto` — 跳转到指定 Expo Router 路径（如 `/tools/photo-cull`）。
2. `photo_cull.enter_demo` — 进入离线演示沙盒并直跳指定样本 `assetIndex`。
3. `photo_cull.set_display` — 切换审片台显示预设 `presetId` 或局部 `Partial<DeckDisplayConfig>`（如 `imageFit`、`hudChromeMode`、`showZoomMinimap`）。
4. `photo_cull.set_inspect` — 通过 `mode: 'reset' | 'face' | 'zoom'` 控制退出缩放、定位人脸 `faceIndex` 或指定倍率焦点。
5. `photo_cull.get_layout_probe` — 返回当前 `viewportW/H`、`insets`、`dockPlacement`、`filmstripMode`、`minimapCorner`、`topOverlayMinY`、`statusBarCollision` 等真实布局探针 JSON。

调用示例（零 `simctl openurl`，零弹窗）：

```bash
# 跳转到审片台
npm run tool -- diag exec nav.goto --device <SIMULATOR_UDID> \
  --args '{"path":"/tools/photo-cull"}'

# 进入演示沙盒并跳到 2:3 单人脸竖图 (assetIndex=8)
npm run tool -- diag exec photo_cull.enter_demo --device <SIMULATOR_UDID> \
  --args '{"assetIndex":8}'

# 切换为专业全显（自适应悬浮 + Liquid Glass）
npm run tool -- diag exec photo_cull.set_display --device <SIMULATOR_UDID> \
  --args '{"presetId":"professional"}'

# 开启验脸巡检并定位第 1 张脸
npm run tool -- diag exec photo_cull.set_inspect --device <SIMULATOR_UDID> \
  --args '{"mode":"face","faceIndex":0}'
```

## `scripts/verify-ui-matrix.sh` 用法

脚本默认输出目录为 `/tmp/andyphonetool-ui-verify`，并内置路径拦截：**绝不将截图写入仓库内部**；同时内置真机 UDID 拦截（拒绝 `00008110-*` / `00008027-*`）。

```bash
# 默认目标 iPad Pro 11-inch (M5) 模拟器（复用已安装应用）
./scripts/verify-ui-matrix.sh --skip-build

# 指定新构建的 simulator .app 安装并出图
./scripts/verify-ui-matrix.sh --app /tmp/build/AndyPhoneTool.app

# 指定 iPhone 18 Pro 模拟器与自定义临时输出目录
./scripts/verify-ui-matrix.sh \
  --device 6543A1B9-7497-4C8C-914C-2082BCCE9D53 \
  --out /tmp/andyphonetool-ui-verify-iphone \
  --skip-build
```

运行完成后会生成并打印以下 7 张截图路径：

1. `01-balanced-landscape.png`
2. `02-balanced-portrait.png`
3. `03-professional-floating.png`
4. `04-docked-legacy.png`
5. `05-cover-minimap.png`
6. `06-single-face-inspect.png`
7. `07-multi-face-inspect.png`

## 常见排查：iPadOS 27 URL 确认弹窗与 `DBG` 浮球避让

- **URL 确认弹窗（`在“AndyPhoneTool”中打开？`）**：iPadOS 27.3 模拟器下 `xcrun simctl openurl` 会触发跨 `terminate` / `launch` 残留的 SpringBoard `AlertItems` 弹窗，且 `lsd` 对 `com.apple.launchservices.schemeapproval.plist` 查表大小写敏感。已通过两项修复根治：
  - `649f76b`：`verify-ui-matrix.sh` 与 `aptool diag` 改走 `Library/Caches/app-logs/cmd-request.json` 信箱通道与 `simctl launch`；`build ios release --simulator` 改走 `--device generic` + `simctl install/launch`；`ios-devices.ts` 过滤 `reality === 'physical'` 避免模拟器误判真机。
  - `38a33e6`：`plugins/withLowercaseUrlSchemes.js` 将 `CFBundleURLSchemes` 归一化为小写并去重，`dev.ts` 的 `approveSimulatorUrlSchemes()` 预授权 `andyphonetool`、`magnet` 及原样/小写 `bundleId`。
  - 验证结果：直跑 `npx expo run:ios --configuration Release --no-bundler --device <SIMULATOR_UDID>` 与 `verify-ui-matrix.sh` 7 张截图均全程零弹窗。
- **`DBG` 浮球遮挡按钮**：默认 `yRatio` 已调至 `0.82`（`src/lib/diagnostics/debugPreferences.ts`），且在 `/tools/nas-sync-probe` 右侧自动避让「打开设置」所在带宽 `minY + 140 .. minY + 320`（`src/lib/diagnostics/floatingPillMath.ts`）。
