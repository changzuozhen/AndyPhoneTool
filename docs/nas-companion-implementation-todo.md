# NAS 伴生套件跨设备续工实施清单与模块工程蓝图

> **状态**：待新开发机衔接执行（配合 [nas-companion-mailbox-design.md](./nas-companion-mailbox-design.md) **v1.2 实施定稿**——已锁定 D1–D6，其中 **D6 选定方案 A：单共享目录 + 三子目录单向 Windows ACL + 页面实时探针**，并全面引入多卷自适应拓扑引擎）。  
> **协作规范**：所有代码或文档修改必须先通过 `npm run tool -- slot acquire` 借用隔离槽位，遵循 [AGENTS.md](../AGENTS.md) 大文件微步拆解铁律与 [multi-session-collab.md](./multi-session-collab.md) 并行规范。  
> **开源隐私声明**：本文档严格按公开开源仓库标准编写，全文仅使用 `<ssd-vol>`、`<hdd-vol>`、`<mailbox-share>`、`<admin_pair_dir>`、`<user>`、`<dev>` 等通用占位符；个人 NAS 实测拓扑与离线签名私钥仅留存仓库外本地私有环境，不纳入本仓。

---

## Stage 0：新开发机环境预检与 NAS DSM 前置清零（免改业务代码）

### 0.1 新开发机本机基建准备

- [ ] **同步仓库与依赖**：在新开发机执行 `git fetch origin && git pull --ff-only` 与 `npm run setup`（对齐 Node `>=22.13.0` 依赖、`aptool` 与受管 Git Hooks），再跑 `npm run verify` 确认基线绿灯。
- [ ] **核查真机与 Android 原生构建环境**：
  - 执行 `xcrun devicectl list devices`（筛选 `physical` 真机）与 `adb devices -l`；
  - 核对 Android SDK 下已安装 `ndk` 与 `cmake`（供编译双端共用的 C99 限窗解压核 `zstddeclib.c`；本仓 `modules/nas-mailbox-crypto/` 将成为首个 C/CMake/JNI 模块，缺 `cmake` 会直接阻断 Android 构建）。
- [ ] **安装 Rust + Zig 交叉编译链（经用户授权后在用户级环境配置，严禁污染仓库）**：
  - 通过 Homebrew 安装 `rustup` 与 `zig`；
  - 若处于国内网络环境，在用户目录 `~/.cargo/config.toml` 配置 `rsproxy.cn` 稀疏索引镜像；
  - 安装 target `x86_64-unknown-linux-musl`、`aarch64-unknown-linux-musl` 与 `cargo-zigbuild`；
  - 在 `/tmp` 临时目录用最小 Rust 测试工程跑通双架构纯静态 ELF 编译冒烟（`file` 确认 `statically linked`），验证后删除 `/tmp` 临时目录。
- [ ] **初始化离线 `.spk` 发布签名根密钥（仓库外保存）**：
  - 在仓库外 `~/.andyphonetool-signing/`（目录 `0700`、私钥 `0600`）生成离线 `Ed25519` 根密钥对 `spk-release.key` / `spk-release.pub`；
  - 仅将 32B 只读公钥以 `release-signing.pub` 形式纳入客户端源码用于离线验签，严禁私钥进仓或入日志。

### 0.2 NAS / DSM 管理员前置核验（桌面内置 Browser 或用户手动核对）

> **操作提醒**：若通过内置 Browser 登录 DSM，须由用户在当前桌面窗口自行完成管理员与 2FA 登录（密码与动态码全程不进对话上下文）。

- [ ] **核实群晖机型与系统内核代际**：在 DSM「控制面板 → 信息中心」记录 CPU 架构（`x86_64` vs `aarch64`）、物理内存容量与 DSM 精确版本（对应决定 `seccomp-bpf` 在 `Linux 4.4.302+` 与 `5.10.x` 的 `ENOSYS` 回退行为）。
- [ ] **核实独立 SSD 存储空间与休眠策略**：
  - 在「存储管理器」确认存在**独立 SSD 存储空间**（记为 `<ssd-vol>`，区别于仅挂载在机械盘卷前的 SSD 缓存）；
  - 若目标 HDD 卷（`<hdd-vol>`）挂有只读或读写 SSD 缓存，一并记录至仓库外本地私有台账以备 S3 实测对照；
  - 在「控制面板 → 硬件与电源 → 硬盘休眠」记录当前机械盘休眠计时器（供自适应冷却锁 `max(25 min, hibernation_timer + 5 min)` 使用），并确认执行 S3 验收前关闭「启用硬盘休眠日志」（该日志写入 `md0` 会持续唤醒全机 HDD）。
- [ ] **规划照片源路径与自定义配套共享目录 `<mailbox-share>`**：
  - 在仓库外本地台账记录个人空间（`/<hdd-vol>/homes/<user>/Photos`）、共享空间（`/<hdd-vol>/photo`）或独立 SSD 照片源的实际路径；**硬性红线**：严禁授权 `homes` 顶层目录，个人空间必须精确对 `/<hdd-vol>/homes/<user>/Photos` 授只读 `ro` ACL；
  - 按 D6 方案 A，信箱共享目录 `<mailbox-share>`（默认 `andyphonetool-box`，支持安装期自定义名称）由 Spike 0 的 `install_uifile` + `conf/resource` `data-share` 在安装期自动创建或绑定，无须提前手工建目录；若预建，务必确认其物理位置位于 `<ssd-vol>`、关闭回收站且不启用加密。

### 0.3 开源仓库与仓库外本地私有目录分界

| 归属位置 | 允许存放内容 | 严禁存放内容 |
| :--- | :--- | :--- |
| **本开源仓**（GitHub `PUBLIC` / MIT） | 通用架构设计、`.spk` 安装向导与源代码、标准测试夹具、32B 只读离线验签公钥 `release-signing.pub`、占位符路径（`<ssd-vol>` / `<hdd-vol>` / `<mailbox-share>` / `<user>`）。 | 任何真实局域网 IP、真实 QuickConnect ID/域名、实际物理卷编号、个人机型拓扑、私钥/Token/密码、本机绝对个人路径。 |
| **仓库外本地私有目录 / 环境**（不入仓） | 本机工具链实测记录、个人 NAS 硬件与多卷拓扑、Stage 0 前置清零台账、Spike 0 真机实测原始回执与离线签名私钥文件。 | 将明文私钥、密码、Token、2FA、设备序列号或 MAC 地址写入任何文档或日志。 |

---

## Phase 0：全仓开源隐私门禁、日志脱敏与存储 SSOT 精确补丁（独立首笔 Slot 合入）

> **硬顺序**：在任何 Rust、原生密钥库或 `.spk` 打包代码进入仓库之前，先把以下审计修补作为独立 Slot 校验、单测全绿并合入 `main`。

### 0.1 静态隐私与架构门禁三件套 + `LICENSE`

- [ ] **升级 [check-arch-health.mjs](../scripts/check-arch-health.mjs)**（当前 `454` 行）：
  - **扫描范围扩展**：`extraScanTargets` 覆盖原生实现 `modules/**/*.{swift,kt,c,cpp,h,gradle,podspec}` 与伴生套件目录 `nas-spk/**/*.{rs,toml,json,sh,html,cgi}`；
  - **原生文件行数临时棘轮**：将 `modules/nas-tls-client/ios/NasTlsClientModule.swift` 列入临时棘轮封顶 **`1587`**（避免阻塞 Phase 0 合入；待 Spike 0 拆出 `NasTlsFileDownloader.swift` 将主文件降至 `<1,500` 行后移出棘轮）；
  - **违禁入库后缀**：同步补齐 `.key`、`.keystore`、`.spk`、`.apbox`、`.sig`（仅显式豁免约定测试夹具路径），且**严禁禁用 `.pub`**（以允许 32B 只读离线验签公钥 `release-signing.pub` 入仓）；
  - **RFC1918 私网 IP 与群晖域名分层拦截**：
    - 全仓存量扫采用精确白名单豁免（豁免 `global.quickconnect.{to,cn}`、`cnc.quickconnect.cn`、裸域后缀、`my-nas`/`demo` 占位前缀及已核实的存量单测/UI 示例路径，如 `quickConnect.ts`、`quickConnectLogic.ts`、`formEncoding.ts`、`NasConnectionLoginModal.tsx`、`nima-model-policy.test.mts`、`toolkit-logic.test.mts` 等），确保不破坏既有 RFC1918 拦截单测；
    - 新增行与 `nas-spk/**` 严格拦截（仅豁免 `127.0.0.1`、`0.0.0.0` 与 RFC 5737 示例网段 `192.0.2.0/24`、`198.51.100.0/24`、`203.0.113.0/24`）；
  - **活码、自匹配防护与 `nas-spk/` 条件断言**：
    - 补齐 `nas-session-sid` 检测（对齐下述边界修复）；
    - `aph[12]://` 活码正则限定为 `aph[12]://[A-Za-z0-9+/=_-]{16,}`，不误伤裸前缀及 `<...>` 占位符；
    - 新增正则关键字统一采用动态字符串拼接（如 `['quick', 'connect'].join('')`），防止扫描脚本与设计文档自匹配；
    - 仅当 `nas-spk/` 存在时（`fs.existsSync` 条件触发），强制断言 `nas-spk/conf/privilege` 的 `defaults["run-as"] === "package"`（严禁 `"root"`），并拦截 `nas-spk/**` 内任何 `/var/log`、`syslog` 或 `smartctl` 调用；
  - **性能预算**：扩扫原生文件后实测确认 `tests/arch-health.test.mts` 全量耗时断言仍保持 **`<500ms`**。
- [ ] **升级 [privacy.ts](../packages/aptool/src/lib/collab/privacy.ts)（`213` 行）与 [pre-commit](../scripts/git-hooks/pre-commit)（`92` 行）**：
  - 修复现有 `\b_sid` 因下划线 `_` 属于 `\w` 导致漏检 `foo_sid=` 形式的边界缺陷（改为 `(?:^|[^A-Za-z0-9])(?:[A-Za-z0-9]*_)?sid=` 或等价精准边界）；
  - 同步补齐违禁后缀（`.key/.keystore/.spk/.apbox/.sig`，**不禁用 `.pub`**）与新增行严拦规则（RFC1918/群晖域/活码载荷）。
- [ ] **完善 [LICENSE](../LICENSE)**（`21` 行）：保留 Expo 原版权行，增补本项目作者版权行。

### 0.2 运行时日志脱敏（[logFormat.ts](../src/lib/diagnostics/logFormat.ts)，`514` 行）

- [ ] **`SENSITIVE_KEY_EXACT` 精确键名补齐**：新增 `sig`、`signature`、`outer_sig`、`inner_sig`、`privkey`、`pubkey`、`dek`、`k_d2s`、`k_s2d`、`pairing_salt`、`qr_payload`、`sas_code`（`spk_token` 与 `shared_secret` 已被既有后缀规则命中）。
  - **避坑红线**：**严禁**将 `sig` 或 `dek` 放入 `SENSITIVE_KEY_SUBSTRINGS`，避免误伤 `signal`、`design`、`assign`、`significant`、`signed` 等正常业务日志键。
- [ ] **URI 与文本清洗**：在 `summarizeUriForLog` 与 `redactUrlAndTextSecrets` 处理 `magnet:` 的同一处特判 `/^aph[12]:\/\//i` 并清洗为 `aph[12]://[REDACTED]`（修复 `new URL('aph2://...')` 会将加密载荷作为 `hostname` 原文泄露的缺陷）。
- [ ] **群晖多级子域掩码脱敏**：在 `maskLogIpOrHost` 新增群晖域名识别（`*.direct.quickconnect.*`、`*.quickconnect.to` / `.cn`、`*.synology.me`、`*.diskstation.me`、`*.dscloud.biz`），对敏感 IP/中继前缀及 `<qcid>` ID 段调用 `maskAccountOrIdentifier` 脱敏（保留顶级后缀用于排障）。

### 0.3 存储 SSOT 五文件完整联动与单测更新

| 文件（当前行数） | 精确改动点与微步编辑要求 |
| :--- | :--- |
| [storageKeys.ts](../src/constants/storageKeys.ts)（`136`） | `ASYNC_STORAGE_KEYS` 新增 `NAS_MAILBOX_CONFIG_V1`（存 `mailbox_share_name` 等非敏感配置）、`NAS_QUARANTINE_INDEX_V1`；`KEYCHAIN_SLOT_KEYS` 与 `KEYCHAIN_AUDIT_SLOT_DEFINITIONS` 新增 `NAS_MAILBOX_TRUST_ANCHOR_V1`（`maxRecommendedBytes: 2048, isBackupMirror: false`；设备私钥由原生模块独占保存在 `ThisDeviceOnly` 硬件包裹项中，不入 JS 槽）。 |
| [storageKeyClassifiers.ts](../src/lib/storage/storageKeyClassifiers.ts)（`658`） | 在编译期穷尽表 `KNOWN_ASYNC_KEY_CLASSIFIERS` 补齐两键：`NAS_QUARANTINE_INDEX_V1` 归 `protected_drafts`、`canClearInL3: false`；`NAS_MAILBOX_CONFIG_V1` 强脱敏、`canClearInL3: false`。 |
| [storageTypes.ts](../src/lib/storage/storageTypes.ts)（`214`） | `SandboxBucketId` 新增 `nas_mailbox_cache`。 |
| [storagePolicy.ts](../src/lib/storage/storagePolicy.ts)（**`1,142`，`>800` 行需微步编辑**） | `createEmptyBucketReports()` 增 `nas_mailbox_cache`（`L1_safe`）；`classifySandboxTopEntry()` 在 `location === 'cache' && lower === 'nas-mailbox'` 返回 `'nas_mailbox_cache'`；可将棘轮上限从 `1820` 适度下调防反弹。 |
| **[storageInspector.ts](../src/lib/storage/storageInspector.ts)（`1,281`，`>800` 行需微步编辑）** | 同步更新 `PROTECTED_KEYS_NEVER_DELETE`、`reclaimableL1Bytes` 与 `executeL1Cleanup`，确保 L1 清理能正确统计并回收 `nas-mailbox` 缓存且绝不误删 `NAS_QUARANTINE_INDEX_V1` 与 `NAS_MAILBOX_CONFIG_V1`。 |
| [storage-policy-and-health.test.mts](../tests/storage-policy-and-health.test.mts) | 更新硬编码计数断言（AsyncStorage **`32 → 34`**、Keychain **`8 → 9`**），并补充新键保护策略与 `nas_mailbox_cache` L1 清理单测。 |

- [ ] 跑通 `npm run verify`（含 `tests/arch-health.test.mts` `<500ms` 与 `storage-policy-and-health.test.mts`）后执行 `slot land`。

---

## Spike 0：100 张样本最小垂直切片与模块工程蓝图

### 1. `packages/aptool` 纯 TS 确定性 `.spk` 打包器接入

- [ ] **新建打包实现与命令入口**：
  - `packages/aptool/src/lib/spk/`：实现纯 TS POSIX `ustar` 归档生成器 + `node:crypto` Ed25519 离线签名（规避 macOS BSD `tar` 注入 `._*` AppleDouble 与 `PaxHeader`），调用仓库外 `~/.andyphonetool-signing/spk-release.key` 生成 `release-manifest.sig`；
  - `packages/aptool/src/commands/spk.ts`：封装 `.spk` 构建、验签与校验命令；
  - 在 [cli.ts](../packages/aptool/src/cli.ts) 注册 `spk` 子命令组，并在 [registry.ts](../packages/aptool/src/config/registry.ts) 登记命令元数据（遵循 ESM 相对导入 `.js` 扩展名约定）。
- [ ] **封包内容与 D6 声明式安装向导**：
  - 封装 `INFO`、`conf/privilege`（`"run-as": "package"`）、`conf/resource`、`WIZARD_UIFILES/install_uifile`、`scripts/*`、`PACKAGE_ICON*.PNG`、`ui/index.html` 与 `package.tgz`；
  - `WIZARD_UIFILES/install_uifile` 字段契约：
    - `wizard_mailbox_share`（默认 `andyphonetool-box`，支持新建或绑定已有共享文件夹，禁空格与斜杠）；
    - `wizard_admin_pair_dir`（可选高级项，默认 `.admin-pair`，兼容无点前缀自定义名如 `admin-pair`）；
    - `wizard_photo_share_ro`（可选，仅允许绑定顶级共享照片库授 `ro`；**严禁提供或授权 `homes` 顶层目录**）；
  - `conf/resource` 使用 `data-share` 自动创建或绑定 `{{wizard_mailbox_share}}`、授予 `rw: ["sc-andyphonetool"]` 并显式声明 **`"once": true`**（卸载/升级不删用户数据，且避免重启套件覆盖管理员微调的 ACL）。

### 2. `nas-spk/` Rust 单静态二进制（`apt-nasd`）、多卷自适应引擎与桌面探针页

- [ ] **`postinst` 幂等初始化**：读取向导环境变量并写入 `<ssd-vol>/@appdata/andyphonetool/config.json`（`0600`），通过 `/var/packages/andyphonetool/shares/<mailbox-share>` 软链幂等创建 `inbox/`、`outbox/` 与 `<admin_pair_dir>/`（默认 `.admin-pair/`），同时校验挂载点（严禁向 `/var/log/` 写日志）。
- [ ] **`st_dev` / `rotational` 零硬编码多卷拓扑溯源**：
  - 启动与配置变更时对 `<mailbox-share>`、`@appdata` 及每个已登记照片源执行 `stat()` 获取 `st_dev` → 解析 `/sys/dev/block/<major>:<minor>` → 递归遍历 `/sys/block/<dev>/slaves/*` 至底层物理盘 → 读取 `/sys/block/<disk>/queue/rotational`（纯内存 sysfs 读取，零磁盘 I/O、零唤醒）；
  - 构建脱敏拓扑摘要 `{ sourceId, rotational, 调度态, 扇区增量 }` 写入 `outbox/status.apbox`（不泄露底层序列号）。
- [ ] **SSD / HDD 分卷差异化调度与自适应冷却锁**：
  - **SSD 照片源（`rotational == 0`）**：走 SSD 直扫轻量通道，跳过 `/proc/diskstats` HDD 休眠排队，按目录 `mtime` 剪枝轻量增量扫描（复用 `nice 19`、单次时间片与全局 `RSS <= 96 MiB`）；
  - **HDD 照片源（`rotational == 1`）**：按物理阵列独立挂接五态被动搭车机（`SSD_ONLY_SLEEP_GUARD` → `PIGGYBACK_DEBOUNCE` → `ACTIVE_INCREMENTAL_SCAN` → `SSD_PACK_AND_PUBLISH` → `COOLDOWN_LOCKOUT`），执行 `nice 19` + `ionice -c 3` + 单次硬超时 `<= 90s`（到达即落断点游标并关全部 HDD 文件句柄）；
  - **自适应防自激冷却锁**：`cooldown = max(25 min, hibernation_timer + 5 min)`（管理员在 `ui/index.html` 填写 DSM 硬盘休眠计时器，进入 `COOLDOWN_LOCKOUT` 瞬间扣除自身扫描读扇区数重置基准）。
- [ ] **休眠与介质显式观测告警（只读提示，套件绝不修改 DSM 系统设置）**：
  - `MAILBOX_ON_HDD`：若 `<mailbox-share>` 任一物理成员盘 `rotational == 1`，立即在 `ui/index.html` 与签名 `outbox/status.apbox` 置黄牌告警、自动关闭后台自动轮询退回手动模式，并指引管理员将共享文件夹位置迁至独立 SSD 存储空间（`<ssd-vol>`）；
  - `HIBERNATION_DEBUG_REMINDER`：提醒管理员在排查休眠或执行 S3 前确认关闭写入 `md0` 的「启用硬盘休眠日志」；
  - **HDD 卷 SSD 缓存观测**：检测到目标 HDD 卷挂有缓存层时提示执行 S3 60 分钟轮询实测验证物理停转（读写缓存标强告警，只读缓存标中性实测提示）。
- [ ] **`watchdog` / `worker` 隔离骨架与 Spike 0 样本采集**：
  - `watchdog` 父进程（常驻 `~3–6 MiB`）：管理 `<ssd-vol>/@appdata/andyphonetool/{keys,db,logs}`（`0700` / `0600`）、`inotify` 监听 `inbox/` 与 `<admin_pair_dir>/`、`90s` 一次性局域网 TCP 配对 + 双屏 **6 位 SAS** 确认、按设备指纹 `sender_key_fp` 独立维护 `last_seq` + 32 位滑动防重放窗口、每 `5s` 读 `/proc/<pid>/statm`（超 `96 MiB` 或超时 `90s` 强制 `SIGKILL`）；
  - `worker` 子进程：启动即自设 `setrlimit(RLIMIT_DATA, 88 MiB)` 并挂载 `seccomp-bpf`（封杀 `kill`/`tkill`/`tgkill`/`ptrace`/`execve`/`socket`，未列入高版本系统调用统一返 `SECCOMP_RET_ERRNO(ENOSYS)`）；使用 `rusqlite` `bundled`（`sqlite3_SoftHeapLimit64(16 MiB)` + `mmap_size=0`）、`zstd-safe`（双向锁死 `WindowLog = 20`）；Spike 0 限扫最多 `100` 张样本并将 `VmRSS`、`VmSwap`、`rotational`、`/proc/diskstats` 扇区计数写入签名 `outbox/status.apbox`。
- [ ] **`ui/index.html`（`< 8 KB` 原生 HTML/JS + 内联 SVG QR，零构建链）与三子目录单向 ACL 实时探针（绿灯门禁）**：
  - 同源提取 `SynoToken` 并附带 `X-SYNO-TOKEN` 调用 `SYNO.FileStation` 读写 `<admin_pair_dir>/`，展示设备列表、状态/告警看板、硬盘休眠计时器配置、`90s` 配对二维码、SAS 确认与一键 `Disarm`；
  - 实时探针联合呈现红/绿灯校验：`信箱介质为独立 SSD`、`inbox/ 可写且已关回收站`、`outbox/ 普通账号只读（可填测试账号名验证）`、`.admin-pair/ 普通账号不可见`、`照片源目录仅 ro（若含 @eaDir 则一并探测）`；存在安全红灯（如 `outbox/` 对普通账号仍可写）时阻止完成配对；
  - `aph2://` 配对载荷与首次签发的 `outbox/status.apbox` 动态下发 `mailbox_share_name`、`admin_pair_dir_name`（仅诊断）与 `package_dest_is_ssd`，手机端写入 `NAS_MAILBOX_CONFIG_V1` 后全程零硬编码拼接 `/<mailbox_share_name>/{inbox,outbox}`。

### 3. 扩展 `modules/nas-tls-client/` 与 `fileStationClient.ts` 二进制流式通道

- [ ] **iOS 拆分 [NasTlsClientModule.swift](../modules/nas-tls-client/ios/NasTlsClientModule.swift)（当前 `1,587` 行）**：
  - 抽离独立 `NasTlsFileDownloader.swift`（目标 **`<450` 行**），承载 `downloadToCacheAsync` 与新增 `downloadToFileAsync`，将主文件降至 `<1,500` 行后**移出 Phase 0 临时棘轮**（可选顺带拆出 `NasCacheGc.swift` 降至 `<1,200` 行）；
  - **真流式关键修正**：现有 `downloadToCacheAsync` 使用 `session.dataTask` 将整包缓冲进内存 `Data` 再写盘，并非真流式；新 `NasTlsFileDownloader.swift` **必须改用流式 `URLSessionDataDelegate`**（或 `session.bytes(for:)`）边读边写 `.tmp`，一旦超过 `maxBytes`（`16 MiB`）立即 `task.cancel()` 并删除 `.tmp`；
  - 共享辅助符号从 `private` 改为 `internal`：`makeEphemeralSession`、`buildErrorDict`、`resolveLocalFileURL`、`sanitizeDiagnosticSnippet`、`looksLikePoisonedBody`、`isPoisonedImageContentType`、`fileStartsWithPoisonedBytes`、`cacheHitLruTouchSec`；直接复用既有的 `internal` `NasServerTrustDelegate`。
- [ ] **Android 拆分 [NasTlsClientModule.kt](../modules/nas-tls-client/android/src/main/java/expo/modules/nastlsclient/NasTlsClientModule.kt)（当前 `1,070` 行）**：
  - 抽离独立 `NasTlsFileDownloader.kt`（目标 **`<350` 行**），承载 `handleDownloadToCache` 与新增 `handleDownloadToFile`，复用既有 `16 KiB` 分块流式 `.tmp` + `renameTo` 模式并加 `maxBytes` 硬熔断；
  - 将 `RejectedCert`、`TrustPinningContext`、`buildErrorResult`、指纹归一化函数与毒体/脱敏辅助函数改为 `internal`。
- [ ] **跨端统一契约修补**：
  - `downloadToFileAsync({ url, destFileUri, maxBytes, pinnedSha256, timeoutMs })` 遇 `HTTP 200 && size < 4 KiB` 的 JSON 响应时，**不走图片毒体吞没逻辑**，回传经 `sanitizeDiagnosticSnippet` 脱敏的 `apiErrorText`，供 JS 层识别 FileStation 业务错误码 `105/106/107/119/408` 触发 `withFileStationRetry`；
  - 严格校验 `destFileUri` 位于 App 沙盒缓存目录内并拒绝符号链接；写入 `Paths.cache/nas-mailbox/`，与 `nas-tls-cache` 物理隔离；
  - `NasTlsClient.types.ts`、`NasTlsClientModule.ts` 与 `NasTlsClientModule.web.ts` 同步导出 `downloadToFileAsync`（Web 返 `null` / `UNSUPPORTED`）。
- [ ] **扩展 [fileStationClient.ts](../src/lib/synology/fileStationClient.ts)（当前 `507` 行）**：
  - 新增 `downloadNasBinaryToFile`、`uploadNasBinaryFromFile`（**不走** `uploadNasJsonFile` 的 `.json` 强改后缀与 `overwrite: 'true'`，保留 `.apbox` 原文件名、`mimeType: 'application/octet-stream'`、`overwrite: 'false'`，`inbox/` `<= 16 KiB` 可安全复用现有 `uploadMultipartAsync`）与 `moveNasFilesAtomically`。

### 4. 新建独立原生模块 `modules/nas-mailbox-crypto/`（单文件严格 `<450` 行）

- [ ] **共用 C99 解码核**：`csrc/{zstddeclib.c,aptbox_zstd_stream.h,aptbox_zstd_stream.c}`，双端锁死 `ZSTD_d_windowLogMax = 20`（`1 MiB` 历史窗口）、`64 KiB` 流式读出与膨胀比 `<= 20` 校验。
- [ ] **iOS 实现与 `.podspec` 接入**（`NasMailboxCryptoModule.swift`、`DeviceIdentityKeychain.swift`、`AptBoxEnvelopeCodec.swift`、`NasPairingHandshake.swift`）：
  - 新 `NasMailboxCrypto.podspec` 必须显式包含 `csrc/*.{c,h}`（现有 podspec glob 不含 `.c`）；
  - 因 `static_framework = true` + `DEFINES_MODULE => YES` **严禁使用 `SWIFT_OBJC_BRIDGING_HEADER`**，须通过 `module.modulemap` / umbrella header（或极简 ObjC wrapper）向 Swift 暴露 C 函数；
  - SEP `P-256 ECIES` 包裹 `32B` `Ed25519`/`X25519` 种子存 `ThisDeviceOnly` Keychain + `CryptoKit` 瞬时运算并 `zeroize`。
- [ ] **Android 实现与 CMake/JNI 接入**（`NasMailboxCryptoModule.kt`、`DeviceIdentityKeyStore.kt`、`AptBoxEnvelopeCodec.kt`、`NasPairingHandshake.kt` + 极简 JNI）：
  - 本仓首个 C/CMake/JNI 模块：`android/build.gradle` 配置 `externalNativeBuild.cmake`（`-std=c99 -O2`）与 `CMakeLists.txt` 引用 `csrc/`；
  - 合并清单 `minSdk 24` 下 `AndroidKeyStore` 的 `setIsStrongBoxBacked(true)` 仅 API 28+ 且视机型支持，**必须捕获异常优雅回退 TEE**，并由 C99 原生层完成密码学与 Zstd 流式处理（免 JVM 密钥残影与大数组拷贝）。
- [ ] **TypeScript 路径映射**：在根 [tsconfig.json](../tsconfig.json) 的 `compilerOptions.paths` 补登 `nas-mailbox-crypto`。
- [ ] **`APTBOX01` 五步防 DoS 状态机**：`O_NOFOLLOW` + `fstat` 上限 → 72B 定长头校验 → 尾部 `outer_sig_ed25519` 先验签 → `AES-256-GCM` 解密与 `inner_sig` 复核 + `zeroize` → 限窗流式解压。

### 5. 完成 Spike 0 真机 + 真 NAS 验收（S1–S11）

| 编号 | 验收项 | 关键判定条件 |
| :--- | :--- | :--- |
| **S1** | 自定义安装向导与 SSD 落盘核验 | 安装期可选定 `<ssd-vol>` 与默认共享名（`data-share` 自动创建/绑定）；`st_dev` → `rotational` 准确识别 SSD/HDD（模拟/检查 HDD 落盘时 `MAILBOX_ON_HDD` 告警路径生效）。 |
| **S2** | 方案 A 单向 Windows ACL 与探针 | `inbox/` 普通账号可传且已关回收站、`outbox/` 只读、`<admin_pair_dir>/` 普通账号拒访、`Photos` 精确子目录 `ro`；`ui/index.html` 探针与实际结果 100% 一致。 |
| **S3** | 跨卷零唤醒真休眠（含缓存与日志前提） | 确认关闭 DSM 硬盘休眠日志后，手机连续 `60 min` 每 `3 min` 轮询 `<ssd-vol>` `outbox/` + 发 `ping`，验证 `/proc/diskstats` 下 HDD 阵列 `ΔS == 0` 且物理停转（如目标 HDD 卷挂有 SSD 缓存一并实测记录）；SSD 照片源可免排队轻量扫描。 |
| **S4** | 外部唤醒被动搭车与防自激冷却锁 | 外部唤醒 HDD 后 `90s` 硬切断点并落游标；进入 `max(25 min, hibernation_timer + 5 min)` 自适应冷却锁且不自激重入。 |
| **S5** | 内存封顶与系统分区零写入 | `worker` 峰值 `VmRSS <= 48 MiB`（硬上限 `96 MiB`）、`VmSwap == 0`、`/var/log` 与 `syslog` 零写入。 |
| **S6** | `90s` `aph2://` 配对与双屏 6 位 SAS | 仅 `ui/index.html` 管理员探针绿灯后可发起；篡改公钥/SAS 立即拒绝绑定。 |
| **S7** | 五类恶意信封毫秒熔断 | 软链接、`17 KiB` 超限包、伪造 `outer_sig_ed25519`、过期/重放 `seq`、超 `WindowLog=20` Zstd 炸弹全部在触达业务层前被拒绝。 |
| **S8** | 双层指纹抗 `~54 KB` 标星改写 | 同一 `44 MB` JPG 改星标引起体积变化后，`payload_blake3` 100% 恒等。 |
| **S9** | `seccomp-bpf` 内核兼容与禁杀自检 | `worker` 启动自检在目标 DSM 内核上正确拦截 `kill`/`tkill`/`tgkill`/`ptrace`/`execve`/`socket`，未列入高版本系统调用统一返回 `ENOSYS`。 |
| **S10** | 外网蜂窝 Relay 带外控制闭环 | 蜂窝网络经 QuickConnect Relay 执行 `restart_worker`、`bump_auth_epoch` 与 `disarm` 并收到签名回执。 |
| **S11** | **非默认自定义共享名全链路联动（新增）** | 以非默认共享名（如 `custom-apt-box`）全新安装或绑定测试，验证 `install_uifile` → `data-share` → `postinst` → `aph2://` 下发 `mailbox_share_name` → 手机端零硬编码正常收发信箱包，且卸载重装不误删数据。 |

---

## Phase 1 → Phase 3：三大业务能力逐级交付

- [ ] **Phase 1（时空巡游秒开 + 相册稀疏星级共享）**：
  - NAS 套件按各源卷介质通道（SSD 轻量直扫 / HDD 五态被动搭车）增量扫描全量照片前 `64 KiB`（对超 `64 KiB` 未闭合 `APP1` 做单次 `<= 256 KiB` 偏移 `pread`），输出带双关联键 `(space, relDirPath, filename)` + `(space, filename_lower, filesize, takenSec)` 的 `outbox/geo-index-*.apbox`；手机端经动态 `<mailbox-share>` 拉取对接 `photo-map-tour` 实现 `~1s` 直通加载；
  - 端侧扫描虚拟相册后将非零星级稀疏二进制 `[u32_le item_id, u8 rating]`（5B/条）通过 `OP_PUBLISH_ALBUM_CACHE` 投递 `inbox/`，由 NAS 验签落库后重封装全设备 `recipients[]` 发布至 `outbox/album-ratings-<albumId>.apbox`。
- [ ] **Phase 2（双层 BLAKE3 查重 + 按卷同卷 30 天无损隔离区）**：
  - NAS 套件按 JPEG `SOI` 顶层段链跳过 `APP0..APP15` / `COM`，对 `DQT + SOF* + DHT + DRI` 与主图顶层 `SOS` 扫描流计算 `payload_blake3`，结合 `file_blake3` 输出精准去重簇至 `outbox/`；
  - **按卷同卷非索引隔离区映射**：多卷环境下在配置表中按源卷分别映射同卷独立非索引隔离目录（例如 `<vol>/apt-quarantine/`，涵盖 `<hdd-vol>` 与 `<ssd-vol>`，严禁位于任何 Photos 索引树内），确保客户端 `FileStation.CopyMove` 始终执行同卷原子重命名（零跨卷复制、零唤醒额外磁盘）；
  - 端侧实现 `RAW+JPG` / `HEIC+MOV` 同词干成组迁移 + `protected_drafts` 两阶段幂等恢复事务（`NAS_QUARANTINE_INDEX_V1`，移回原路径后退避轮询新 `item_id` 自动回填星标与虚拟相册）。
- [ ] **Phase 3（`@eaDir` 闲时画质与闭眼初筛）**：
  - NAS 套件按 `SYNOPHOTO_THUMB_XL.jpg` → `SYNOPHOTO:THUMB_XL.jpg` → `SYNOPHOTO_THUMB_M.jpg` 三级回退（遇 `EACCES` 置位 `EADIR_ACL_MISSING` 诊断码），严格对齐 `ImageQualityAnalyzer` Rec.601 `[77, 150, 29] >> 8` 与 `1px` 内缩 Laplacian 核预计算清晰度/曝光指标及可选轻量 ONNX 闭眼候选队列，供审片台免拉图直接重点复核。
