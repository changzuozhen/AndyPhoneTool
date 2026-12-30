# AndyPhoneTool 全局运行日志采集与诊断导出方案

> 状态：已落地（P1–P3 全链路日志采集、脱敏门禁、设备信息中心与报错条导出） · 适用基线：Expo SDK 57 (`expo-file-system` `File`/`Directory`/`Paths`) + React Native 0.86

## 1. 现状盘点与对问题排查的实际影响

### 1.1 当前诊断能力现状

目前全应用**尚无运行时事件流日志采集与文件导出能力**，仅有以下局部静态诊断入口：

1. **设备信息中心静态快照（[deviceDiagnostics.ts](file:///Users/changzuozhen/dev/github/AndyPhoneTool/src/lib/device-info/deviceDiagnostics.ts) / [device-info.tsx](file:///Users/changzuozhen/dev/github/AndyPhoneTool/src/app/tools/device-info.tsx)）**：
   通过 `buildDiagnosticMarkdownReport()` + `getRuntimeBuildProvenance()` 一次性采集硬件型号、内存/磁盘、热状态、脱敏 IP、构建溯源指纹等静态指标并复制 Markdown 文本到剪贴板，**不包含任何运行过程事件**。
2. **网络单步报错行摘要（[formEncoding.ts](file:///Users/changzuozhen/dev/github/AndyPhoneTool/src/lib/synology/formEncoding.ts) / [nasKeychain.ts](file:///Users/changzuozhen/dev/github/AndyPhoneTool/src/lib/synology/nasKeychain.ts)）**：
   仅在 `SynologyNetworkError` 等部分异常发生时保留当前这一条请求的单行摘要（且不留存历史轨迹，切换范围或切页即丢失）。

### 1.2 对真机排查的实际影响（结合真实线上 Case）

在独立侧载 Release 包脱离 Metro 控制台后，缺少全局结构化运行日志对问题定位有明显影响：

- **案例 A（NAS 相册参数互斥与混合空间路由）**：截图只能看见最终一句红色提示（例如 DSM 错误码 `120`），无法得知报错前 App 实际向 `/webapi/entry.cgi` 发送了哪几个参数键名、协商到的 `SYNO.Foto.*` API 版本、是否触发过 `sort_by` 降级或 `passphrase`/`album_id` 回退。
- **案例 B（QuickConnect 中继连接与静默重登抖动）**：`resolveQuickConnectConfig()` 与 `tryReconnectQuickConnect()` 会依次探测 LAN IP、WAN 与 QuickConnect Relay，跨公网切换时还伴随 `trySilentRelogin()` 与自签证书指纹校验。没有时间轴日志就无法区分「LAN 超时多久才切到 Relay」「2FA 设备令牌何时被拒」还是「请求成功返回但被竞态覆盖」。
- **案例 C（跨范围异步竞态与页面回退状态错位）**：从首页切换空间/目录树/相册、进入滑卡台再退出、触发端侧 `VisionFaceDetector` 验脸队列或后台挂起恢复时，故障往往是**报错前 30 秒内页面跳转、用户操作与慢网络回包交叉作用的结果**。

因此，规划一套轻量化、零卡顿、默认严格脱敏且支持**错误现场一键导出**的运行日志体系非常必要。

---

## 2. 总体架构与三大采集通道

设计一套统一日志内核 `src/lib/diagnostics/appLogger.ts`（纯 TS 核心格式化与环形缓冲可被 `node --test` 单测，RN 存储/分享桥接薄封装），所有事件统一输出规范化 `AppLogEntry`（JSON Lines / `.jsonl`）：

```ts
export type LogChannel = 'net' | 'action' | 'nav' | 'lifecycle' | 'error';
export type LogLevel = 'info' | 'warn' | 'error';

export interface AppLogEntry {
  seq: number;                // 单次启动内单调递增序号
  ts: number;                 // Unix 毫秒时间戳
  iso: string;                // 本地时区可读时间或 UTC ISO
  channel: LogChannel;
  level: LogLevel;
  event: string;              // 固定短事件名，如 'nas.api.request' / 'cull.scope.switch'
  message: string;            // 简明中文摘要
  durationMs?: number;        // 网络或原生推理耗时
  meta?: Record<string, unknown>; // 已强制脱敏的结构化上下文字段
}
```

### 2.1 通道一：网络请求日志（`net`）

不额外劫持全局 `fetch` 污染第三方库，而是精准收口到现有群晖统一传输网关与关键外部请求点（[nasKeychain.ts](file:///Users/changzuozhen/dev/github/AndyPhoneTool/src/lib/synology/nasKeychain.ts)）：

1. **`postSynologyForm` / `uploadSynologyMultipart`**：
   - 记录 `reqId`、`api`（如 `SYNO.Foto.Browse.Item`、`SYNO.DownloadStation2.Task`）、`version`、`method`、`resolvedRoute`（`lan` / `wan` / `relay` / `direct`）、`transport`（`native` / `fetch`）、HTTP 状态码、`durationMs`、`success`、DSM `error.code` 与 `error.errors` 原始明细、**脱敏后的参数键清单与安全枚举值**（例如 `space`、`browseMode`、`offset`、`limit`、`hasPassphrase: boolean`、`hasSid: boolean`，绝不记录值本身）。
2. **`resolveQuickConnectConfig` / `tryReconnectQuickConnect` / `trySilentRelogin`**：
   - 记录每条探测路径的结果（命中 LAN / 切入 Relay / 超时失败）、是否触发自签证书校验或静默重登，以及结果原因（`two_factor_required` / `ok`）。
3. **高频媒体请求降噪红线（`downloadSynologyThumbToCache` / `downloadNasImageToCacheForVision`）**：
   - **默认成功不刷单条日志**，仅记录失败项（`statusCode`、耗时、目标 `size`），另以每 30 张或切出页面时汇总一条聚合统计（如成功数、失败数、平均/P95 耗时），防止海量缩略图把环形缓冲区冲垮。

### 2.2 通道二：用户操作与业务状态迁移日志（`action`）

围绕关键状态机与跨屏动作埋点，不侵入高频渲染帧：

- **NAS 相册整理（[photo-cull.tsx](file:///Users/changzuozhen/dev/github/AndyPhoneTool/src/app/tools/photo-cull.tsx)）**：
  - 数据源切换（`本机` / `NAS` / `演示`）、空间切换（`共享空间` / `个人空间`）、目录树选中（路径深度与 `folderId`）、个人相册选中（相册 ID、是否条件相册、是否携带 `passphrase` 布尔标记）、状态筛选器切换（`0★` / `全部` / `1★`）、相机预设激活。
  - `refreshSource` 开始与完成事件：记录 `reqEpoch` 代次、是否因过期代次被丢弃（`stale_epoch_dropped`）、加载耗时、返回 `rawCount` 与 `groupedCount`。
  - 结算动作：批量提交星标写入成功/失败组数、1★ 淘汰二次确认清理成功/失败组数与释放字节数。
  - 端侧验脸队列异常与超时（`VisionFaceDetector.detectFacesAsync` 错误码及单卡首检耗时）。
- **NAS 下载管理（[nas-download.tsx](file:///Users/changzuozhen/dev/github/AndyPhoneTool/src/app/tools/nas-download.tsx)）**：
  - 登录/2FA/可信设备注册流程关键节点；新建下载任务（`magnet` 类型前缀 / `.torrent` 文件名清洗结果 / 接口返回码）、暂停/继续/删除操作与轮询异常。
- **120fps 滑卡性能红线**：
  - Reanimated UI 线程 worklet（跟手拖拽、`SwipeDeckCard` 缩放位移）**零日志**；单卡左右滑动判片不在每次滑动都落盘 IO，仅在内存维护计数器，退出滑卡台或发起提交时记一条摘要日志。

### 2.3 通道三：页面路由与生命周期日志（`nav` / `lifecycle` / `error`）

在根布局 [src/app/_layout.tsx](file:///Users/changzuozhen/dev/github/AndyPhoneTool/src/app/_layout.tsx) 挂载轻量化监听器组件 `<AppDiagnosticsObserver />`：

1. **页面与路由变更（`nav`）**：
   - 基于 `expo-router` 的 `usePathname()` + `useSegments()` 监听路由切换，记录 `fromPath -> toPath` 与停留时长（`dwellMs`）。
   - 子页内大模态框/工作台视图切换（如相册整理的 `home -> deck -> review`、`NasScopeBrowserModal`、`NasModal` 登录弹窗、2FA OTP 步骤）按 `action`/`nav` 记录状态迁移。
2. **前后台切换（`lifecycle`）**：
   - 监听 `AppState.addEventListener('change', ...)`，记录 `active <-> background/inactive`，便于排查从后台切回前台后 QuickConnect/DSM Session 106/119 过期问题。
3. **全局未捕获 JS 异常（`error`）**：
   - 在启动初始化时包一层 `ErrorUtils.getGlobalHandler()` / `setGlobalHandler()`，在崩溃抛出前将最后一条异常名称、脱敏 message 与精简堆栈同步触发立即落盘后再透传原 handler。

---

## 3. 存储与零卡顿性能预算

### 3.1 内存环形缓冲区 + 双文件滚动落盘

1. **内存环形缓冲区（In-Memory Ring Buffer）**：
   - 默认保留最近 **`600` 条** `AppLogEntry`（估算约 `180 KB ~ 300 KB` 内存），支持随时 O(1) 追加与 UI 秒级筛选。
2. **磁盘持久化（Expo SDK 57 OOP API）**：
   - 使用 `expo-file-system` v57 标准类（`Paths.cache`、`Directory`、`File`），**不使用旧版已废弃的 `FileSystem.documentDirectory` / `writeAsStringAsync`**：
     - 日志目录：`new Directory(Paths.cache, 'app-logs')`
     - 双文件滚动：`logs-current.jsonl`（活跃写入，上限 **`512 KB`**）与 `logs-prev.jsonl`（超限后轮转替换），总磁盘占用恒定 **`<= 1 MB`**，系统存储紧张时 `Paths.cache` 也可被 iOS/Android 安全回收。
3. **节流批量刷盘（Zero-Jank Flush）**：
   - 普通 `info` 日志进入内存待刷队列后，通过 `1000 ms` 定时器合并批量追加写入磁盘；
   - `error` 级或前后台切换至 `background` 时**立即触发一次同步/高优刷盘**，确保闪退或强杀前最后一批报错不丢失；
   - 同 `event + errorCode` 在 `3 秒` 内连续重复触发（例如列表并发失败）自动折叠计数（`repeatCount`），避免日志洪泛。

---

## 4. 隐私与凭据脱敏硬红线（Redaction Gate）

所有日志在**进入内存缓冲区的瞬间**（写入前）必须经由纯函数脱敏器 `redactLogMeta()` 处理，并复用已有 `maskIpAddress()`（[deviceDiagnostics.ts](file:///Users/changzuozhen/dev/github/AndyPhoneTool/src/lib/device-info/deviceDiagnostics.ts)）与 `maskEndpointIp()`（[buildProvenance.ts](file:///Users/changzuozhen/dev/github/AndyPhoneTool/src/lib/build-provenance/buildProvenance.ts)）：

| 字段类别 | 脱敏规则 | 说明 |
|---|---|---|
| 登录凭据与令牌 | `passwd`、`password`、`_sid`、`sid`、`otp_code`、`device_id`、`SynoToken`、`Authorization`、`Cookie` | 整值替换为 `[REDACTED]`，绝不进入内存日志与磁盘文件 |
| 分享密钥 / 路径隐私 | `passphrase`、`magnet` / `torrent` 全链路 URI | 仅保留布尔存在性（`hasPassphrase: true`）或协议头 + 长度校验（如 `magnet:?... [len=84]`） |
| 账号与主机地址 | `host`、LAN/WAN IP、QuickConnect ID、`account` | 默认模式下 IP 经 `maskIpAddress()` 脱敏为 `192.168.*.*`，QuickConnect ID 截断保留首尾（如 `ch***en`）；导出面板提供一次性明确勾选「包含完整局域网域名/IP（仅本机自查）」开关 |
| 相册路径/相册名 | 文件夹名/相册名 | 保留用于定位目录与相册问题（用户在设备面板可一键清空所有本地日志） |

---

## 5. 导出交互设计与入口矩阵

### 5.1 导出诊断包内容结构

导出的诊断文件建议生成结构化包（例如 `AndyPhoneTool-diag-YYYYMMDD-HHmmss.txt` 或 `.jsonl`）：

1. **头部摘要区块（Markdown）**：直接复用 `buildDiagnosticMarkdownReport()` 输出机型、系统版本、构建溯源（commit / buildTime / 分支）、网络类型与热状态；
2. **错误高亮置顶区**：自动抽取最近 `20` 条 `level === 'error' | 'warn'` 记录，方便打开文件第一眼看到根因；
3. **全量脱敏时间线（JSONL）**：按时间顺序输出最近 `logs-prev.jsonl` + `logs-current.jsonl` 中的全部事件（含 `net` / `action` / `nav` / `lifecycle`）。

### 5.2 两处核心导出入口

1. **主入口 — 设备信息中心（[device-info.tsx](file:///Users/changzuozhen/dev/github/AndyPhoneTool/src/app/tools/device-info.tsx)）**：
   - 在顶部诊断卡中并列提供：
     - 「导出运行诊断包」：将合成后的诊断文件写入 `Paths.cache`，调用 React Native 原生 `Share.share({ url, message, title })`（iOS 弹出系统分享菜单支持 AirDrop / 隔空投送至 Mac / 微信 / 飞书 / 存储到“文件”；Android 支持文件分享）。
     - 「复制最近异常摘要」：通过 `expo-clipboard` 一键复制最近 50 条关键路径与报错摘要。
     - 「运行日志预览与清空」：内置轻量列表支持按 `全部 / 网络 / 操作 / 页面 / 仅错误` 筛选查看及一键清空。
2. **现场快捷入口 — 报错横幅就地导出（[photo-cull.tsx](file:///Users/changzuozhen/dev/github/AndyPhoneTool/src/app/tools/photo-cull.tsx) / [nas-download.tsx](file:///Users/changzuozhen/dev/github/AndyPhoneTool/src/app/tools/nas-download.tsx)）**：
   - 当页内红色 `dangerBanner` 或 NAS 登录错误框出现时，在「重试」按钮旁提供轻胶囊按钮 `导出日志`——用户报错瞬间**无需退出当前页面找设置**，1 次点击即可把刚刚触发失败前的网络参数、页面路由与动作轨迹分享给开发者。

---

## 6. 分阶段实施路线与验收计划

| 阶段 | 交付内容 | 核心文件 | 验收标准 |
|---|---|---|---|
| **P1：日志内核 + 网络/导航自动采集** | 1. 新增纯 TS `src/lib/diagnostics/logFormat.ts`（脱敏器、事件模型、摘要格式化，无 RN 依赖）；<br>2. 新增 `src/lib/diagnostics/appLogger.ts`（内存环形缓冲 + `expo-file-system` v57 双文件轮转落盘）；<br>3. 接入 `_layout.tsx` 路由/前后台/全局异常监听，接入 `nasKeychain.ts` 网关与 QC 解析埋点 | `logFormat.ts`<br>`appLogger.ts`<br>`src/app/_layout.tsx`<br>`nasKeychain.ts` | `npm run verify` 单测全覆盖脱敏门禁与轮转上限；操作后可在缓存目录生成可读 JSONL，且零出现明文 `_sid`/`passwd` |
| **P2：业务动作埋点 + 双入口一键导出** | 1. 接入 `photo-cull.tsx` 与 `nas-download.tsx` 范围切换、Epoch 竞态丢失、写回/清理统计与验脸异常埋点；<br>2. 在 `device-info.tsx` 增加「导出运行诊断包」系统分享；<br>3. 在红色报错横幅新增「导出日志」现场快捷按钮 | `photo-cull.tsx`<br>`nas-download.tsx`<br>`device-info.tsx` | 真机 Release 包触发 NAS 请求或切换范围后，从 `device-info` 或报错条直接 AirDrop 导出文件，完整包含 `nav -> action -> net` 上下文 |
| **P3：内置轻量日志查看器** | 在 `device-info.tsx` 增设日志筛选抽屉（`全部 / 网络 / 操作 / 页面 / 仅错误` + 关键词搜索 + 一键清空） | `src/components/diagnostics/LogViewerModal.tsx`<br>`device-info.tsx` | 真机可直接查看最近 600 条结构化事件并清空重置 |
