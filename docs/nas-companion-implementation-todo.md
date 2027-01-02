# NAS 伴生套件跨设备续工实施清单与模块工程蓝图

> **状态**：待新开发机衔接执行（配合 [nas-companion-mailbox-design.md](./nas-companion-mailbox-design.md) v1.1 实施定稿使用）。  
> **协作规范**：所有代码或文档修改必须先通过 `npm run tool -- slot acquire` 借用隔离槽位，遵循 [AGENTS.md](../AGENTS.md) 大文件微步拆解铁律与 [multi-session-collab.md](./multi-session-collab.md) 并行规范。

---

## Stage 0：新开发机环境预检与 NAS DSM 前置清零（免改业务代码）

### 0.1 新开发机本机基建准备

- [ ] **同步仓库与依赖**：在新开发机执行 `git fetch origin && git pull --ff-only` 与 `npm run setup`（对齐 Node `>=22.13.0` 依赖、`aptool` 与受管 Git Hooks），再跑 `npm run verify` 确认基线绿灯。
- [ ] **核查真机与 Android 原生构建环境**：
  - 执行 `xcrun devicectl list devices`（筛选 `physical` 真机）与 `adb devices -l`；
  - 核对 Android SDK 下已安装 `ndk` 与 `cmake`（供编译双端共用的 C99 限窗解压核 `zstddeclib.c`）。
- [ ] **安装 Rust + Zig 交叉编译链（经用户授权后在用户级环境配置，严禁污染仓库）**：
  - 通过 Homebrew 安装 `rustup` 与 `zig`；
  - 若处于国内网络环境，在用户目录 `~/.cargo/config.toml` 配置 `rsproxy.cn` 稀疏索引镜像；
  - 安装 target `x86_64-unknown-linux-musl`、`aarch64-unknown-linux-musl` 与 `cargo-zigbuild`；
  - 在 `/tmp` 临时目录用最小 Rust 测试工程跑通双架构纯静态 ELF 编译冒烟（`file` 确认 `statically linked`），验证后删除 `/tmp` 临时目录。
- [ ] **初始化离线 `.spk` 发布签名根密钥（仓库外保存）**：
  - 在仓库外 `~/.andyphonetool-signing/`（目录 `0700`、私钥 `0600`）生成离线 `Ed25519` 根密钥对 `spk-release.key` / `spk-release.pub`；
  - 仅将 32B 只读公钥纳入客户端源码用于配对验签，严禁私钥进仓或入日志。

### 0.2 NAS / DSM 管理员前置核验（Antigravity 窗口内置 Browser 或用户手动核对）

> **操作提醒**：若通过 Antigravity 内置 Browser 登录 DSM，须由用户在当前已打开的桌面窗口发起并展开内置浏览器面板完成管理员与 2FA 登录（密码与动态码全程不进对话上下文）。

- [ ] **核实群晖机型与系统内核代际**：在 DSM「控制面板 → 信息中心」记录具体机型、CPU 架构（`x86_64` vs `aarch64`）、物理内存容量与 DSM 精确版本（对应决定 `seccomp-bpf` 在 `Linux 4.4.302+` 与 `5.10.x` 的 `ENOSYS` 回退行为）。
- [ ] **核实独立 SSD 存储空间与休眠策略**：
  - 在「存储管理器」确认存在**独立 SSD 存储空间**（如 `/volume2`，而非仅挂载于机械盘卷前的 DSM SSD 读写缓存）；
  - 在「控制面板 → 硬件与电源 → 硬盘休眠」记录当前机械盘休眠计时器（供后续 `25 min` 防自激冷却锁及 S3 60 分钟真休眠对照）。
- [ ] **核实照片路径并在独立 SSD 卷预建信箱目录**：
  - 记录个人空间（`/volume1/homes/<user>/Photos`）与/或共享空间（`/volume1/photo`）实际路径；
  - 在独立 SSD 卷创建共享文件夹 `andyphonetool-box` 及其子目录 `inbox/`、`outbox/`、`.admin-pair/`（待 Spike 0 装包生成 `sc-andyphonetool` 内部账号后，再分别授予单向 SynoACL 与照片目录递归只读 `ro` ACL）。

---

## Phase 0：全仓开源隐私门禁、日志脱敏与存储键槽前置补丁（独立首笔 Slot 合入）

> **硬顺序**：在任何 Rust、原生密钥库或 `.spk` 打包代码进入仓库之前，先把以下防线作为独立 Slot 校验并合入 `main`。

- [ ] **扩展三处静态隐私与架构门禁**（[check-arch-health.mjs](../scripts/check-arch-health.mjs)、[privacy.ts](../packages/aptool/src/lib/collab/privacy.ts)、[pre-commit](../scripts/git-hooks/pre-commit)）：
  - 扫描范围从 `modules/**/*.{ts,tsx}` 扩展至原生实现 `modules/**/*.{swift,kt,c,cpp,h,gradle,podspec}` 与伴生套件目录 `nas-spk/**/*.{rs,toml,json,sh,html,cgi}`；
  - 违禁入库文件名补齐 `.key`、`.keystore`、`.spk`、`.apbox`、`.sig`（仅显式豁免标准测试夹具与 32B 只读离线验签公钥 `release-signing.pub`）；
  - 对齐 `check-arch-health.mjs` 的会话标识赋值拦截，并新增静态规则拦截：非占位符 `aph1://` / `aph2://` 活码载荷（`"aph2://<ticket>"` 占位豁免）、高熵私钥/共享秘密字面量、真实 RFC1918 私网 IP（豁免 `127.0.0.1`、`0.0.0.0` 与 RFC 5737 示例网段）及真实 `*.quickconnect.*` / `*.synology.me` 域名；
  - 新增 SPK 架构不变量断言：强制检查 `nas-spk/conf/privilege` 的 `defaults["run-as"] === "package"`（严禁 `"root"`），并拦截 `nas-spk/**` 中任何 `/var/log`、`syslog` 或 `smartctl` 调用；
  - 完善根目录 [LICENSE](../LICENSE) 的本项目作者版权行。
- [ ] **升级运行时日志脱敏**（[logFormat.ts](../src/lib/diagnostics/logFormat.ts)）：
  - 敏感键名补齐 `sig`、`signature`、`outer_sig`、`inner_sig`、`privkey`、`pubkey`、`shared_secret`、`dek`、`k_d2s`、`k_s2d`、`pairing_salt`、`qr_payload`、`spk_token`、`sas_code`；
  - `summarizeUriForLog` 与 `redactUrlAndTextSecrets` 增加清洗正文中的 `aph1://` / `aph2://` URI；
  - `maskLogIpOrHost` 新增对 `*.quickconnect.to` / `.cn`、`*.synology.me`、`*.diskstation.me`、`*.dscloud.biz` 主机前缀调用 `maskAccountOrIdentifier` 掩码脱敏。
- [ ] **登记统一存储键槽与分类策略**（[storageKeys.ts](../src/constants/storageKeys.ts)、[storageKeyClassifiers.ts](../src/lib/storage/storageKeyClassifiers.ts)、[storageTypes.ts](../src/lib/storage/storageTypes.ts)、[storagePolicy.ts](../src/lib/storage/storagePolicy.ts)）：
  - `ASYNC_STORAGE_KEYS` 新增 `NAS_MAILBOX_CONFIG_V1` 与 `NAS_QUARANTINE_INDEX_V1`（`protected_drafts`，`canClearInL3: false`）；
  - `KEYCHAIN_SLOT_KEYS` 新增 `NAS_MAILBOX_TRUST_ANCHOR_V1`（存 NAS 公钥、`spk_build_fp`、`auth_epoch` 与单调 `last_seq`，约 `360 B << 2048 B`；设备私钥由原生模块独占保存在 `ThisDeviceOnly` 硬件包裹项中，不入 JS 槽）；
  - `SandboxBucketId` 新增 `nas_mailbox_cache`（对应 `Paths.cache/nas-mailbox/`，归类 `L1_safe`）；
  - 补齐单测并通过 `npm run verify` 后 `slot land`。

---

## Spike 0：100 张样本最小垂直切片与模块工程蓝图

### 模块拆分与文件体积预算（严格遵循 `AGENTS.md` 单文件 `< 1,500` 行及微步拆解）

- [ ] **1. `packages/aptool` 纯 TS `.spk` 确定性打包器**：
  - 新增 POSIX `ustar` 归档生成器，封装 `INFO`、`conf/privilege`、`conf/resource`、`scripts/*`、`PACKAGE_ICON*.PNG`、`ui/index.html` 与 `package.tgz`（规避 macOS BSD `tar` 注入 `._*` AppleDouble 与 `PaxHeader`）；
  - 集成调用本机 `~/.andyphonetool-signing/spk-release.key` 对二进制生成 `release-manifest.sig`。
- [ ] **2. `nas-spk/` Rust 单静态二进制骨架（`apt-nasd`）与极简桌面配对页**：
  - `watchdog` 父进程（常驻 `~3–6 MiB`）：管理 SSD `/volume2/@appdata/andyphonetool/{keys,db,logs}`（`0700` / `0600`）、`inotify` 监听 `inbox/` 与 `.admin-pair/`、90s 一次性局域网 TCP 配对 + 双屏 **6 位 SAS** 确认、按设备指纹 `sender_key_fp` 独立维护 `last_seq` + 32 位滑动防重放窗口、每 `5s` 读 `/proc/<pid>/statm`（超 `96 MiB` 或超时 `90s` 强制 `SIGKILL`）；
  - `worker` 子进程：启动即自设 `setrlimit(RLIMIT_DATA, 88 MiB)` 并挂载 `seccomp-bpf`（封杀 `kill`/`tkill`/`tgkill`/`ptrace`/`execve`/`socket`，未列入高版本系统调用探测统一返 `SECCOMP_RET_ERRNO(ENOSYS)`）；使用 `rusqlite` `bundled`（`sqlite3_SoftHeapLimit64(16 MiB)` + `mmap_size=0`）、`zstd-safe`（双向锁死 `WindowLog = 20`）、`/proc/diskstats` 五态机；Spike 0 限扫最多 `100` 张样本并将 `VmRSS`、`VmSwap`、`rotational`、`/proc/diskstats` 扇区计数写入签名 `outbox/status.apbox` 供免 SSH 核验；
  - `ui/index.html`（`< 8 KB` 原生 HTML/JS + 内联 SVG QR，零构建链）：同源提取 `SynoToken` 并附带 `X-SYNO-TOKEN` 头通过 `SYNO.FileStation` 读写 `.admin-pair/`，展示设备列表、状态看板、`90s` 配对二维码、SAS 确认与一键 `Disarm`。
- [ ] **3. 扩展 `modules/nas-tls-client/` 与 `fileStationClient.ts` 二进制流式通道**：
  - 先从 `1,587` 行的 [NasTlsClientModule.swift](../modules/nas-tls-client/ios/NasTlsClientModule.swift) 拆出独立 `NasTlsFileDownloader.swift`（Android 同步在 `NasTlsClientModule.kt` 拆出独立下载器），再薄接线导出 `downloadToFileAsync({ url, destFileUri, maxBytes, pinnedSha256, timeoutMs })`（写入 `.tmp` 防截断，超 `16 MiB` 即断连，`< 4 KiB` JSON 响应提取 `apiErrorText`）；
  - 在 [fileStationClient.ts](../src/lib/synology/fileStationClient.ts) 新增 `downloadNasBinaryToFile`、`uploadNasBinaryFromFile`（`inbox/` 强制 `overwrite: false` 且文件名 `req-<deviceFp8>-<epoch>-<seq>-<rand6>.apbox`）与 `moveNasFilesAtomically`。
- [ ] **4. 新建独立原生模块 `modules/nas-mailbox-crypto/`（每个原生文件严格 `< 450` 行）**：
  - 共用 C99 解码核 `csrc/zstddeclib.c` + `aptbox_zstd_stream.{h,c}`（锁死 `ZSTD_d_windowLogMax = 20`、`64 KiB` 流式读出与膨胀比 `<= 20` 校验）；
  - iOS（`NasMailboxCryptoModule.swift`、`DeviceIdentityKeychain.swift`、`AptBoxEnvelopeCodec.swift`、`NasPairingHandshake.swift`）：SEP `P-256 ECIES` 包裹 `32B` `Ed25519`/`X25519` 种子存 `ThisDeviceOnly` Keychain + `CryptoKit` 瞬时运算并 `zeroize`；
  - Android（`NasMailboxCryptoModule.kt`、`DeviceIdentityKeyStore.kt`、`AptBoxEnvelopeCodec.kt`、`NasPairingHandshake.kt` + 极简 JNI）：`AndroidKeyStore` StrongBox/TEE `AES-256-GCM` 包裹种子 + C99 密码学与 Zstd 原生流式处理（免 JVM 密钥残影与大数组拷贝）；
  - 完整实现 `APTBOX01` 五步防 DoS 状态机（`O_NOFOLLOW` + `fstat` 上限 → 72B 定长头校验 → 尾部 `outer_sig_ed25519` 先验签 → `AES-256-GCM` 解密与 `inner_sig` 复核 + `zeroize` → 限窗流式解压）。
- [ ] **5. 完成 Spike 0 真机 + 真 NAS 10 项验收（S1–S10）**：
  - 逐项核验 [nas-companion-mailbox-design.md](./nas-companion-mailbox-design.md) 第 6 节定义的 **S1–S10** 全部通过（重点确认 S3 关闭 `syno_hibernation_debug` 连续 60 分钟轮询 SSD 信箱下 `/proc/diskstats` 机械盘 `ΔS == 0` 真休眠，以及 S7 五类恶意载荷拦截、S8 `payload_blake3` 抗 `~54 KB` 标星改写、S10 蜂窝外网 Relay 下 `restart_worker` / `bump_auth_epoch` / `disarm` 闭环）。

---

## Phase 1 → Phase 3：三大业务能力逐级交付

- [ ] **Phase 1（时空巡游秒开 + 相册稀疏星级共享）**：
  - NAS 套件全量增量扫描 5.7 万张照片前 `64 KiB`（对超 `64 KiB` 未闭合 `APP1` 做单次 `<= 256 KiB` 偏移 `pread`），输出带双关联键 `(space, relDirPath, filename)` + `(space, filename_lower, filesize, takenSec)` 的 `outbox/geo-index-*.apbox`；对接 `photo-map-tour` 实现 `~1s` 直通加载；
  - 端侧扫描虚拟相册后将非零星级稀疏二进制 `[u32_le item_id, u8 rating]`（5B/条）通过 `OP_PUBLISH_ALBUM_CACHE` 投递 `inbox/`，由 NAS 验签落库后重封装全设备 `recipients[]` 发布至 `outbox/album-ratings-<albumId>.apbox`。
- [ ] **Phase 2（双层 BLAKE3 查重 + 30 天无损隔离区）**：
  - NAS 套件按 JPEG `SOI` 顶层段链跳过 `APP0..APP15` / `COM`，对 `DQT + SOF* + DHT + DRI` 与主图顶层 `SOS` 扫描流计算 `payload_blake3`，结合 `file_blake3` 输出精准去重簇至 `outbox/`；
  - 端侧实现独立非索引隔离目录迁移（`RAW+JPG` / `HEIC+MOV` 同词干成组 `CopyMove`）+ `protected_drafts` 两阶段幂等恢复事务（移回原路径后退避轮询新 `item_id` 自动回填星标与虚拟相册）。
- [ ] **Phase 3（`@eaDir` 闲时画质与闭眼初筛）**：
  - NAS 套件按 `SYNOPHOTO_THUMB_XL.jpg` → `SYNOPHOTO:THUMB_XL.jpg` → `SYNOPHOTO_THUMB_M.jpg` 三级回退（遇 `EACCES` 置位 `EADIR_ACL_MISSING` 诊断码），严格对齐 `ImageQualityAnalyzer` Rec.601 `[77, 150, 29] >> 8` 与 `1px` 内缩 Laplacian 核预计算清晰度/曝光指标及可选轻量 ONNX 闭眼候选队列，供审片台免拉图直接重点复核。
