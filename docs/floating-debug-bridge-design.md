# 全局悬浮调试台与电脑↔手机零人工诊断桥接设计（DebugRegistry + `aptool diag`）

本文档描述 AndyPhoneTool 内置悬浮调试控制台（`FloatingDebugOverlay`）与电脑端零人工直连 CLI（`aptool diag`）的架构、通道与脱敏边界。

## 1. 目标与核心原则

1. **单点承载、可扩展注册表（`DebugRegistry`）**：
   - 各业务页面与基础设施模块不再各自复制“导出日志 / 复制诊断 / 清缓存”按钮，而是向全局 `appDebugRegistry` 注册：
     - **State Snapshot Providers**：结构化状态快照（内置 `app`、`nas`、`storage`，以及页面按需注册的 `photoCull`、`nasDownload` 等），导出前统一经过 `redactLogMeta` 脱敏。
     - **Debug Actions**：可就地触发、也可通过桥接远程调用的调试动作（如打点 `logs.mark`、清空日志 `logs.clear`、刷新快照 `diag.snapshot`、清 NAS 图片/API 缓存、存储扫描与分级清理、只读设置摘要、导航跳转 `nav.goto`、单次故障注入 `fault.*`、开关 L2 实时桥接 `bridge.*`）。
   - **FloatingDebugOverlay 快捷入口**：抽屉顶栏常驻 `全局设置` 快捷按钮（关闭抽屉并直达 `/settings`），动作页快捷路由栏包含 `/tools/storage-center` 等常用页面，方便真机调试时快速核对缓存配额与全局偏好。
2. **Release 包零人工直连优先（L1 / L2 双通道）**：
   - **L1（物理连接零点击通道，Release 默认可用）**：
     - **iOS**：通过 `xcrun devicectl device info files` / `copy from` / `copy to` 读写 App 沙盒 `Library/Caches/app-logs/`，并用 `xcrun devicectl device process launch --payload-url "andyphonetool://debug-ctl?..."` 唤醒或投递命令信箱。
     - **Android**：`appLogger` 优先将 `app-logs/` 落盘在应用专属外部缓存目录 `externalCacheDir`（无需额外存储权限，Release 包下 `adb pull` / `adb push` 可直读直写），并通过 `adb shell am start -a android.intent.action.VIEW -d "andyphonetool://debug-ctl?..."` 投递命令信箱。
   - **L2（实时双向流，可选）**：
     - 电脑端 `aptool diag tail --live` 在局域网启动临时 HTTP 服务；手机端经 `bridge.connect`（或命令行信箱唤醒连接）后主动上报新增日志行与快照至 `/events`，并长轮询 `/next-command` 回传 `/command-result`。断连自动退避重连，失败时可无缝退回 L1。
3. **安全与脱敏红线**：
   - 严禁记录、暴露或导出 `password`、`otp_code`、`passphrase`、`_sid`、`device_id`、`cookie`、`authorization`、`token` 等凭据原文；所有日志与状态快照统一由 `redactLogMeta` 与 `redactUrlAndTextSecrets` 净化。
   - 故障注入（如 `fault.inject_119`、`fault.inject_120`）强制采用 **单次消费即重置（single-shot）**，避免污染后续正常请求。

## 2. 沙盒与缓存目录布局（`app-logs/`）

手机端 `getAppLogsDirectory()` 统一定位到：
- iOS：`Library/Caches/app-logs/`（`Paths.cache` + `app-logs`）
- Android：`externalCacheDir/app-logs/`（若不可用回退到内部 `Paths.cache/app-logs/`）

目录内固定文件协议（单一事实源：`src/constants/debugBridgeContract.ts`，`debugBridgeRuntime.ts` 直接引用，`debugRegistryLogic.ts` 与 `packages/aptool/src/lib/diag/transport.ts` 由 `tests/diagnostics-bridge.test.mts` 强制校验逐字一致）：
- `logs-current.jsonl` / `logs-prev.jsonl`：滚动结构化事件流（单文件上限 512 KB）。
- `state-snapshot.json`：最新聚合快照（包含 `capturedAt`、`provenance`、`stats`、`snapshots`、`registeredActions`）。
- `cmd-request.json`：电脑端通过 L1 写入的单条指令载荷 `{ id, action, args?, createdAt }`。
- `cmd-result.json`：手机端执行完成后回写的响应 `{ id, action, ok, result?, error?, finishedAt }`。

## 3. URL 控制协议与路由免疫

控制 URL 格式：
`andyphonetool://debug-ctl?action=<action>&id=<reqId>&args=<json>&mailbox=<0|1>`

- 在 `src/app/+native-intent.tsx` 中通过 `redirectSystemPath({ path, initial })` 拦截 `debug-ctl`：
  - App 已打开（`initial === false`）返回 `null`，保持当前页面栈不被打断；
  - 冷启动（`initial === true`）回退到 `'/'`。
- `src/app/_layout.tsx` 的 `Linking` 监听同时在冷/热启动处理 `isDebugControlUrl(url)` 并交由 `handleIncomingDebugControlUrl(url)` 执行动作或读取 `cmd-request.json` 写回 `cmd-result.json`。

### 3.1 iOS 模拟器免弹窗信箱通道（`649f76b`）

iPadOS 27.3 模拟器下，`xcrun simctl openurl` 会触发 SpringBoard `AlertItems` 队列弹窗 `在“AndyPhoneTool”中打开？ [取消] [打开]`（且跨 `terminate` / `launch` 残留）。因此模拟器通道已改为纯信箱读写：

- **客户端消费**：`src/lib/diagnostics/debugBridgeRuntime.ts` 与 `src/app/_layout.tsx` 抽出 `consumeMailboxRequestFile()`，读取后原子删除 `cmd-request.json` 并回写 `cmd-result.json`。仅在模拟器（`Device.isDevice === false`）且 `AppState === 'active'` 时以 `350ms` 周期轮询信箱（启动/回前台时也会立即消费一次）；真机无周期轮询开销。
- **CLI 与脚本投递**：`packages/aptool/src/lib/diag/transport.ts` 对 iOS 模拟器直接原子读写容器 `Library/Caches/app-logs/`，改用 `xcrun simctl launch` 唤醒，`startLiveDiagBridge` 同步写入 `bridge.connect` 信箱并使用 `127.0.0.1`。`scripts/verify-ui-matrix.sh` 已移除全部 `simctl openurl`，统一改为原子写 `cmd-request.json` 并等待 `cmd-result.json`。
- **真机过滤与默认避让**：`packages/aptool/src/lib/ios-devices.ts` 的 `listPhysicalIosDevices()` 已过滤 `hardwareProperties.reality === 'physical'`，避免已启动模拟器被误判为真机后走 `devicectl --payload-url`；同时新增 `listIosSimulators()`、`resolveIosSimulatorTarget()`。`DBG` 浮球默认 `yRatio` 调为 `0.82`（`debugPreferences.ts`），并在 `/tools/nas-sync-probe` 右侧避让「打开设置」所在带宽 `minY + 140 .. minY + 320`（`floatingPillMath.ts`）。

### 3.2 URL Scheme 小写归一化与预授权（`38a33e6`）

直跑 `npx expo run:ios` 仍弹窗的深层原因在于：`@expo/config-plugins` 的 `withScheme` 会将混合大小写的 `ios.bundleIdentifier` 写入 `CFBundleURLSchemes`，而 `@expo/cli` 的 `simctl.js` 用 `new URL(url).protocol` 转小写写入 `com.apple.launchservices.schemeapproval.plist`，iPadOS 27.3 `lsd` 查表大小写敏感导致未命中审批键。

- **插件归一化**：新增 `plugins/withLowercaseUrlSchemes.js`（已在 `app.json` 注册），将 `CFBundleURLTypes[*].CFBundleURLSchemes` 统一归一化为小写并去重（保持 `CFBundleIdentifier` 原样）。
- **模拟器预授权**：`packages/aptool/src/commands/dev.ts` 新增 `approveSimulatorUrlSchemes()`，在 `devRunIos` 与 `buildIos`（Debug/Release）面向模拟器时通过 `xcrun simctl spawn <udid> defaults write com.apple.launchservices.schemeapproval ...` 预授权 `andyphonetool`、`magnet` 以及原样/小写 `bundleId`。

## 4. `aptool diag` 命令集

> **排查规范**：`AGENTS.md` 第 5 条已明确要求，在已连接真机上排查截图、异常或性能问题时，先通过 `npm run tool -- diag pull` / `snapshot`（或 `tail`）拉取实时日志与状态快照，以真实 `routeKind`、错误码和事件时间线为准再下结论。

- `aptool diag pull`：拉取设备端 `logs-current.jsonl` / `logs-prev.jsonl` / `state-snapshot.json` 到 `.aptool/diag/<timestamp>/`。
- `aptool diag snapshot`：触发远端或读取最新状态快照。
- `aptool diag mark <label>`：写入锚点标记（通过邮箱 RPC 或 `debug-ctl` URL）。
- `aptool diag diff [--since-mark <label>]`：按时间点、锚点或两次拉取差异聚合新增日志、报错数与快照变化。
- `aptool diag actions`：列出设备端已注册可调用 Debug Actions。
- `aptool diag exec <action> [--args <json>]`：触发远端调试动作并等待 `cmd-result.json`。
- `aptool diag tail [--live] [--channel ...]`：持续拉取（L1 轮询）或启动本地 HTTP+SSE 桥接（L2 实时）输出结构化事件流。

### 内置存储治理与全局设置远程动作（`storage` 分组）

除日志、缓存、故障注入与桥接控制动作外，`src/lib/diagnostics/debugBridgeRuntime.ts` 另注册了以下存储与设置相关动作，供抽屉 `动作` 页与 `aptool diag exec` 远程调用：

| 动作名 | 说明 | 副作用与脱敏边界 |
| --- | --- | --- |
| `storage.inspect` | 调用 `inspectLocalStorageSnapshot()` 执行沙盒目录、AsyncStorage、Keychain 与一致性全量扫描 | 只读；返回值经 `redactLogMeta` 脱敏，不含主机名/账号/凭据原文 |
| `storage.enforce_quota` | 调用 `enforceImageCacheQuota()` 清理超时孤儿临时文件、重复图缓存并按 LRU 裁剪至配额目标 | 写操作；保留受保护文件 |
| `storage.clear_face_cache` | 调用 `executeStorageCleanup({ tier: 'face_cache_only' })` 清空端侧验脸持久化索引与内存缓存队列 | 写操作；不影响照片与草稿 |
| `storage.clean_l1` | 执行 `L1` 安全缓存清理（清理图片磁盘/内存缓存与临时导出目录） | 写操作；保留草稿、配置与诊断日志 |
| `storage.clean_l2` | 执行 `L2` 缓存与日志清理（在 `L1` 基础上清空本地运行诊断日志与快照） | 高危写操作（`dangerous: true`）；仍强制保护未同步草稿与核心配置 |
| `settings.summary` | 只读汇总存储配额策略、脱敏 NAS 状态（`buildMaskedNasStatusSummary`）、相册默认偏好、网速悬浮窗与调试胶囊偏好及首页置顶/最近计数 | 只读；严禁返回密码、`_sid`、IP/域名或 QuickConnect ID 原文 |

同时，`storage` 快照提供器会在 `state-snapshot.json` 中轻量上报当前 `policy`（缓存配额策略）、`quickCacheUsage` 与 `faceCache` 汇总，配合 `diag.snapshot` 无需全量扫盘即可观察配额水位。
