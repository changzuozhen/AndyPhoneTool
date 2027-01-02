# aptool CLI 使用指南

`aptool` 是 AndyPhoneTool 的 Node/TypeScript 开发 CLI，设计规格见 [`aptool-design.md`](aptool-design.md)。

## 快速开始

新机器推荐：

```bash
npm run setup            # 一键：镜像 + 依赖 + 构建
npm run setup -- --zsh   # 可选：全局 aptool
source ~/.zshrc
```

手动步骤：

```bash
# 构建 CLI（首次或源码变更后）
npm run aptool:build

# 交互模式（无参数）
npm run tool

# 直接执行
npm run tool -- dev run-android
npm run tool -- adr            # 快捷码
npm run package:local          # 交互选择平台及 debug/release

# 全局使用（可选）
npm run tool -- shell install
source ~/.zshrc
aptool adr
```

详见 [setup.md](setup.md)。

## 命令一览

| 命令 | 说明 |
|------|------|
| `dev start` | Metro 开发服务 |
| `dev android` / `dev ios` | Expo Go 预览 |
| `dev run-android` / `dev run-ios` | Dev Build 真机调试 |
| `build android debug\|release` | 本地 APK 构建（自动注入调试图标） |
| `build ios debug\|release` | iOS 构建（需 Xcode，自动注入调试图标） |
| `icon preview\|apply\|restore\|status` | 调试 App Icon 预览图生成、原生工程注入与恢复 |
| `diag pull\|snapshot\|mark\|diff\|actions\|exec\|tail` | 真机零点击日志拉取、状态快照与远程调试指令桥接 |
| `slot status\|acquire\|update\|release\|land\|ship` | 多会话 8 槽位并行开发、重叠雷达、单线落主线与真机合并搭车 |
| `package` | 交互选择平台及 debug/release 后构建 |
| `env setup-cn` | 国内镜像配置 |
| `shell install\|uninstall\|status` | zsh 集成 |
| `help` / `list` | 帮助 |
| `repeat` / `rr` | 重复上一次命令（含设备参数） |

## 项目内快捷码

| 快捷码 | 等价命令 |
|--------|----------|
| `d` | `dev start` |
| `adr` | `dev run-android` |
| `ai` | `dev run-ios` |
| `bbd` | `build android debug` |
| `bar` | `build android release` |
| `bir` | `build ios release` |
| `ic` | `icon preview` |
| `dg` | `diag pull` |
| `dgs` | `diag snapshot` |
| `dgt` | `diag tail` |
| `ss` | `slot status` |
| `sa` | `slot acquire` |
| `sl` | `slot land` |
| `sp` | `slot ship` |
| `pkg` | `package` |
| `rr` | `repeat` |

快捷码由 CLI 内部展开，**不写入 zshrc**。

## 扩展新命令

1. 在 `packages/aptool/src/config/registry.ts` 添加元数据
2. 在 `packages/aptool/src/commands/` 实现 handler
3. 在 `packages/aptool/src/cli.ts` 注册子命令
4. 可选：在 `config/shortcuts.ts` 添加快捷码
5. `npm run aptool:build` 重新构建

## 交互模式

仅无参数时触发：

```bash
aptool
# 或
npm run tool
```

每步展示全局配置（项目路径、Node、native 目录、镜像源），菜单项附带等价完整命令。

若存在上一次执行记录，首页会显示 **↻ 重复上一次**（等价 `aptool rr`）。记录保存在项目根 `.aptool/last-run.json`，iOS 命令会记住 `--device` UDID。

```bash
aptool rr              # 重复上一次完整命令
aptool repeat          # 同上
```

### iOS Dev Build 与真机

`aptool dev run-ios` / `aptool ai` **默认优先安装到已连接的 iPhone**（通过 `xcrun devicectl` 检测）。

```bash
aptool dev run-ios                    # 自动选真机（如 Andy iPhone13）
aptool dev run-ios --device "Andy iPhone13"
aptool dev run-ios --simulator        # 强制模拟器
```

若红屏 **"No script URL"**：等待 Metro 日志出现 Bundled 后按 **⌘R** 重载 App，或重新运行命令。相机/闪光灯需真机。

**模拟器**会自动使用 `127.0.0.1:8081`；**真机**使用 Mac 局域网 IP，请保持同一 Wi‑Fi。

`aptool` 针对 iOS 模拟器已做以下防弹窗处理（见 `649f76b` / `38a33e6`）：
- `listPhysicalIosDevices()` 会过滤 `hardwareProperties.reality === 'physical'`，避免已启动模拟器被误判为真机而走 `devicectl --payload-url`；模拟器查询改由 `listIosSimulators()` / `resolveIosSimulatorTarget()` 负责。
- `aptool build ios release --simulator` 改走 `npx expo run:ios --configuration Release --no-bundler --device generic --output <tempDir>` + `xcrun simctl install` + `xcrun simctl launch`，避开 `expo run:ios` 无条件触发的 `simctl openurl`（`__expo_url`）。
- `devRunIos` 与 `buildIos`（Debug/Release）面向模拟器时自动调用 `approveSimulatorUrlSchemes()` 预授权 `andyphonetool`、`magnet` 与原样/小写 `bundleId`；配合已在 `app.json` 注册的 `plugins/withLowercaseUrlSchemes.js` 将 `CFBundleURLSchemes` 归一化为小写并去重，确保直跑 `npx expo run:ios` 亦可在 iPadOS 27.3 零弹窗启动。

### iOS 真机签名（常见报错）

若出现 `No code signing certificates are available`：

1. 用 Xcode 打开 `ios/AndyPhoneTool.xcworkspace`（先执行一次 `npx expo prebuild --platform ios` 生成 `ios/`）
2. 选中 Target → **Signing & Capabilities** → 勾选 **Automatically manage signing**
3. 选择你的 **Team**（个人 Apple ID 即可免费开发签名）
4. iPhone 上信任开发者证书：**设置 → 通用 → VPN与设备管理**
5. 再运行 `aptool ai` 或 `aptool rr`

### 长任务体验

构建类命令会自动**清屏**并修改**终端标题**，按顺序直通 stdio 展示步骤日志，避免 spinner 吞掉底层报错信息。

### 真机诊断桥接（`aptool diag`）

Release 包无需打开 Metro 即可通过物理连接（L1 信箱）或局域网实时流（L2 Live Bridge）拉取日志、快照与触发已注册远程动作，完整协议见 [`floating-debug-bridge-design.md`](floating-debug-bridge-design.md)：

```bash
aptool diag pull                                       # 拉取 logs-*.jsonl 与 state-snapshot.json
aptool diag actions                                    # 列出设备端已注册的可调用 Debug Actions
aptool diag exec diag.snapshot                         # 立即触发全量快照采集并落盘 state-snapshot.json
aptool diag exec storage.inspect                       # 扫描沙盒目录、AsyncStorage、Keychain 与一致性问题
aptool diag exec settings.summary                      # 读取脱敏后的缓存配额、NAS 会话与各模块偏好摘要
aptool diag tail --live                                # 启动本地 HTTP+SSE 实时双向调试流
```

面向 iOS 模拟器时，`diag` 传输层自动识别模拟器目标并直接原子读写容器 `Library/Caches/app-logs/`，通过 `xcrun simctl launch` 唤醒、`cmd-request.json` / `cmd-result.json` 信箱通信（App 在模拟器前台每 `350ms` 轮询消费，真机无轮询开销）；`diag tail --live` 同步写 `bridge.connect` 信箱并使用 `127.0.0.1`，全程无需 `simctl openurl`。

### 内置调试 App Icon（构建溯源）

`aptool` 在 `dev run-android`、`dev run-ios`、`build android`、`build ios` 执行时会自动向 **gitignored** 的 `ios/` 与 `android/` 临时注入包含 7 行构建诊断信息的桌面图标（构建结束、失败或 `Ctrl+C` 时自动恢复原始图标，绝不改动 `src/assets/images/` 源资源），并通过 `.aptool/build-provenance.json` + `./plugins/withBuildProvenance.js` 同步给 App 首页胶囊与「设备信息中心 → 构建溯源」卡片：

| 行 | 含义 | 示例 |
|----|------|------|
| H1 | 包名 Namespace（顶部色带） | `com.changzuozhen` |
| H2 | 应用标识与后缀（区分 `.dev` 与正式包） | `AndyPhoneTool.dev` |
| L1 | 构建模式 · 目标载体 · 版本号 | `调·真机·v1.0.0#1` / `离·APK·v1.0.0` |
| L2 | Metro 地址 / 离线 JS / 自定义备注 | `M:192.168.31.42` / `离线JS·独立包` |
| L3 | Git 分支（含 worktree 与 `↑ahead` / `↓behind`） | `main ↑1` / `photo-cull` |
| L4 | 短 Commit SHA + 未提交文件数（右侧 `D`/`R` 角标） | `5b5c66a` / `5b5c66+2` |
| L5 | 北京时间构建时间戳（`Asia/Shanghai`） | `12/30 00:45` |

视觉编码：
- **Debug**：深海蓝黑底 + 电光蓝顶部色带 + 右下鲜红圆形 `D` 角标。
- **Release**：深墨绿黑底 + 翡翠绿顶部色带 + 右下翠绿圆角方标 `R`。
- **Dirty（工作区有未提交改动）**：琥珀色警示顶栏/安全圆描边 + Commit 行琥珀高亮。
- macOS 优先使用 `xcrun swiftc` 编译缓存 AppKit/CoreGraphics 渲染器，其他平台自动降级为内置纯 Node PNG 渲染器。

常用命令与选项：

```bash
aptool icon preview                                    # 生成预览图至 .aptool/icon-preview/
aptool ic                                              # 等价于 icon preview
aptool icon preview --variant release --note "测相册"  # 预览 Release + 自定义第 2 行备注
aptool icon apply --platform all --variant debug       # 注入给 Xcode / Android Studio 直接编译
aptool icon status                                     # 查看当前溯源文案与 journal 状态
aptool icon restore                                    # 恢复原生工程原始图标
aptool dev run-ios --no-debug-icon                     # 单次跳过调试图标注入
aptool dev run-ios --icon-note "修键盘"                # 构建时覆盖第 2 行备注
```

可选环境变量：
- `APTOOL_NO_DEBUG_ICON=1`：关闭构建期调试图标注入
- `APTOOL_ICON_NOTE`：覆盖第 2 行备注文案（最长 15 列）
- `APTOOL_ICON_BRANCH_LABEL`：覆盖第 3 行分支标签
- `APTOOL_ICON_MASK_IP=1`：图标上脱敏 Metro IPv4 后两段（如 `M:192.168.*.*`）
- `APTOOL_ICON_RENDERER=fallback`：强制使用内置纯 Node PNG 渲染器

### 多会话并行协作（`aptool slot`）

多个会话或 `/swarm` 并行开发时，主仓 `<repo>` 保持常驻 clean `main`，所有改动通过 `<repo>-worktrees/` 下默认上限 **8 个**热槽（`slot-1..slot-8`）隔离执行，完整架构、三态判定、重叠雷达与锁机制见 [`multi-session-collab.md`](multi-session-collab.md)：

```bash
aptool slot status                                                                 # 快捷码: ss
aptool slot acquire -b feat/topic --intent "简述任务" --scope "src/foo,docs/bar"   # 快捷码: sa
aptool slot update --intent "补充说明" --scope "src/foo,src/baz"
aptool slot release --slot slot-1                                                  # 归还干净且无未推送提交的槽位
aptool slot land --ship                                                            # 快捷码: sl（可加 --docs-only）
aptool slot ship                                                                   # 快捷码: sp（合并搭车装全部在线真机）
```

无参数进入交互模式时，首页亦提供 **并行协作槽位** 菜单入口（位于 `diag` 之后、`env` 之前）。
