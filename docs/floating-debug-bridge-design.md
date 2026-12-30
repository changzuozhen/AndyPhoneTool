# 全局悬浮调试台与电脑↔手机零人工诊断桥接设计（DebugRegistry + `aptool diag`）

本文档描述 AndyPhoneTool 内置悬浮调试控制台（`FloatingDebugOverlay`）与电脑端零人工直连 CLI（`aptool diag`）的架构、通道与脱敏边界。

## 1. 目标与核心原则

1. **单点承载、可扩展注册表（`DebugRegistry`）**：
   - 各业务页面与基础设施模块不再各自复制“导出日志 / 复制诊断 / 清缓存”按钮，而是向全局 `appDebugRegistry` 注册：
     - **State Snapshot Providers**：结构化状态快照（如 `app`、`nas`、`photoCull`、`nasDownload`），导出前统一经过 `redactLogMeta` 脱敏。
     - **Debug Actions**：可就地触发、也可通过桥接远程调用的调试动作（如打点 `logs.mark`、刷新快照 `diag.snapshot`、清 NAS 图片/API 缓存、导航跳转 `nav.goto`、单次故障注入 `fault.*`、开关 L2 实时桥接 `bridge.*`）。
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

目录内固定文件协议：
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

## 4. `aptool diag` 命令集

- `aptool diag pull`：拉取设备端 `logs-current.jsonl` / `logs-prev.jsonl` / `state-snapshot.json` 到 `.aptool/diag/<timestamp>/`。
- `aptool diag snapshot`：触发远端或读取最新状态快照。
- `aptool diag mark <label>`：写入锚点标记（通过邮箱 RPC 或 `debug-ctl` URL）。
- `aptool diag diff [--since-mark <label>]`：按时间点、锚点或两次拉取差异聚合新增日志、报错数与快照变化。
- `aptool diag actions`：列出设备端已注册可调用 Debug Actions。
- `aptool diag exec <action> [--args <json>]`：触发远端调试动作并等待 `cmd-result.json`。
- `aptool diag tail [--live] [--channel ...]`：持续拉取（L1 轮询）或启动本地 HTTP+SSE 桥接（L2 实时）输出结构化事件流。
