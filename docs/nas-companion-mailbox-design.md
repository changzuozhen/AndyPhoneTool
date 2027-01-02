# NAS 伴生套件单向索引仓与认证加密信箱架构设计

> **状态**：**v1.1 实施定稿**（已锁定 D1–D5 技术选型、8 项底层边界修补与 Phase 0..3 实施路线，唯一事实源 SSOT）。  
> **关联文档**：[nas-companion-implementation-todo.md](./nas-companion-implementation-todo.md) · [synology-photos-api-reference.md](./synology-photos-api-reference.md) · [photo-map-tour-design.md](./photo-map-tour-design.md) · [photo-cull-design.md](./photo-cull-design.md) · [floating-debug-bridge-design.md](./floating-debug-bridge-design.md)

---

## 1. 文档定位与核心路线裁决

### 1.1 为什么需要 NAS 伴生套件

`AndyPhoneTool` 现有的 NAS 能力（相册滑卡审片、时空巡游、重复清理与下载管理）全部建立在群晖官方 WebAPI 与 QuickConnect 4 层解析器之上，已在真实 `56,999` 项个人库中实测暴露以下结构性瓶颈（详见 [synology-photos-api-reference.md](./synology-photos-api-reference.md)）：

1. **相册星级过滤能力缺失**：`SYNO.Foto.Browse.Item` (`v2`) 的 `list_with_filter` / `count_with_filter` 传入 `album_id` 会异常膨胀至 `126,089` 项并混入相册外照片，客户端只能对相册做 `limit=500` 全量分页扫描（如 `#40` 相册 `11,138` 项需 23 页 / `8.24s`）。
2. **万张库时空巡游扫描慢**：全库 `56,999` 张照片的 EXIF / GPS 元数据只能按百张批量拉取（[photo-map-tour-design.md](./photo-map-tour-design.md)），外网 Relay 模式下并发受限、首屏完整拉取耗时。
3. **无服务端内容哈希去重**：实测 `44 MB` 同分辨率 JPG 会因星标/XMP 元数据出现 `~54 KB`（`0.12%`）微小体积差，纯靠文件大小与尺寸分组无法从数学上区分「像素完全相同的重复副本」与「修图/裁剪版本」。
4. **无应用级回收站**：普通账号调用 `SYNO.Core.Share` 探测回收站开关会报 `105` 权限不足，直接调用 `Browse.Item.delete` 在未开 DSM 回收站时不可逆。
5. **端侧 AI 验脸与画质初筛耗电**：端侧分析需先下载预览图至手机缓存，大批量筛片时手机发热与耗电明显。

### 1.2 核心路线裁决：首期采用「纯 FileStation 单向索引仓 + `APTBOX01` 双向签名加密信箱」

综合考虑移动端日常体验（不抢占 iOS / Android 系统唯一 VPN 槽位）、零域名 / 零 VPS 运维成本、DSM 系统升级韧性与最小攻击面，首期放弃依赖高耦合 Nginx 反代、外部 Tunnel 或 VPN 的路线，确立以下架构：

1. **外网零新增 HTTP 监听端口**：首期**不在 DSM Nginx 挂载任何自定义 HTTP 子路径**，彻底不耦合 DSM 版本升级可能改写 Nginx 配置的风险。客户端 100% 复用现有的 4 层 QuickConnect 解析器（[quickConnect.ts](../src/lib/synology/quickConnect.ts)）、原生证书固定层（[NasTlsClientModule.ts](../modules/nas-tls-client/src/NasTlsClientModule.ts)）与官方 `SYNO.FileStation` 通道。
2. **异步预计算 + 静态分片下发**：NAS 伴生套件在本地后台预计算压缩索引包与查重报告并写入独立 SSD 上的只读输出仓（`outbox/`），手机端经 QuickConnect / 直连一次性拉取高压缩 `.apbox` 分片（1.2–1.8 MB 即可覆盖 5.7 万张时空索引），将高频互动留在端侧内存中完成。
3. **可演进扩展位**：未来若确需毫秒级实时动态检索，可在保持本信箱底座作为降级保底（Fallback）的前提下，再按 DSM 7.2+ `conf/resource` `web-config` 规范叠加只读 HTTP 子路径快路径。

### 1.3 与社区主流免端口方案的横向对比结论

| 方案路线 | 移动端兼容性 | 零配置与外部依赖 | DSM 升级稳定性 | 安全暴露面 | 结论 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Tailscale / ZeroTier SPK** | **硬伤**：抢占 iOS/Android 单一活跃 VPN 槽位，与日常代理/办公 VPN 互斥 | 需双端装端与账号组网 | 中（大版本偶发路由重配） | 极低 | 不作首选 |
| **Cloudflare Tunnel / FRP** | 高（标准 HTTPS） | 需自有域名托管或自购运维 VPS | 高（Docker 隔离） | 低~中 | 运维依赖偏重 |
| **借道 DSM Nginx 子路径 RPC** | 高（复用 QuickConnect） | 零外部资产 | 中（受 DSM 大版本 `web-config` 兼容约束） | 中（Relay 终结 TLS 且绕过防火墙） | 留作二期可选快路径 |
| **纯 FileStation 单向索引仓 + 加密信箱（本设计）** | **极高**（零额外 App、不占 VPN） | **极高**（100% 复用现有 QC + 官方 API） | **极高**（仅依赖标准文件系统与官方 FileStation） | **极低**（外网零新增 HTTP 接口，载荷端到端加密） | **首期锁定方案** |

### 1.4 已锁定核心技术选型（D1–D5）

| 决策项 | 锁定方案 | 关键工程依据与边界约束 |
| :--- | :--- | :--- |
| **D1 · SPK 后端语言与打包** | **Rust 单静态二进制**（`x86_64/aarch64-unknown-linux-musl` + `cargo-zigbuild`）+ **`packages/aptool` 纯 TS `ustar` `.spk` 打包器** | 免 Docker / 免 `spksrc`；静态融合官方 C `sqlite3.c`（`sqlite3_SoftHeapLimit64(16 MiB)` + `mmap_size=0`）与 `libzstd`，理论峰值 `RSS ~32 MiB << 96 MiB`；1:1 OS 线程可稳定挂载 `seccomp-bpf`。 |
| **D2 · 端侧原生模块与传输** | **新建独立模块 `modules/nas-mailbox-crypto/`**（单文件 `< 450` 行），不继续堆叠 `1,033` 行的 `modules/lan-handoff/` | `modules/nas-tls-client` 先拆出 `NasTlsFileDownloader` 子文件新增流式限长 `16 MiB` 的 `downloadToFileAsync`（修复 `getTextAsync` UTF-8 解码损坏 `.apbox` 二进制密文的问题），并在 `fileStationClient.ts` 封装二进制收发接口。 |
| **D3 · 硬件密钥与限窗 Zstd** | **硬件不可导出根密钥信封包裹** + **双端内嵌 Meta 官方单文件 `zstddeclib.c`** | iOS Secure Enclave `P-256 ECIES`（`ThisDeviceOnly` Keychain）/ Android `AndroidKeyStore` StrongBox·TEE `AES-256-GCM` 包裹 32B `Ed25519`/`X25519` 种子（运算瞬时解封即 `zeroize`）；压缩与解压双端对称锁死 `WindowLog = 20`（`1 MiB`）。 |
| **D4 · 套件安全隔离形态** | **单 SPK**：父进程 `watchdog` + 子进程 `worker` **`seccomp-bpf` 自锁** + 管理员 `Package.Control` 硬停机兜底 | 淘汰双微套件双 UID 方案（避免非 root 下异 UID 丧失对失控 `worker` 的本地 `SIGKILL` 强杀权）；`worker` 启动即禁 `kill`/`tkill`/`tgkill`/`ptrace`/`execve`/`socket`，经匿名管道接收派生子密钥。 |
| **D5 · 桌面首次配对 UI** | **纯静态 `ui/index.html`**（`< 8 KB` 原生 HTML/JS + 内联 SVG 二维码）+ `.admin-pair/` 管理员专属 ACL + 双屏 6 位 SAS 人工确认 | 零前端构建链、零常驻端口、零自定义 Nginx `web-config`；同源调用 `SYNO.FileStation` 时自动提取 `SynoToken` 并注入 `X-SYNO-TOKEN` 请求头防 CSRF，彻底绕开 `authenticate.cgi` 权限差异坑。 |

---

## 2. 三大业务场景前瞻设计与工程边界闭环

### 2.1 场景一：时空巡游 5.7 万张增量 GPS/EXIF 索引 + 相册星级协同

1. **全库 GPS / EXIF 增量索引（完美闭环）**：
   - 拍摄时间、机身型号（`camera.model`）与原始 `WGS-84` 坐标均内嵌于原图文件头。伴生套件仅凭照片源目录**只读（`ro`）ACL**，在 NAS 本地磁盘扫描每个文件前 `64 KiB` 即可完成提取（若遇到顶层 `APP1 (Exif)` 长度超过 `64 KiB` 且 `<= 256 KiB` 的大 XMP 照片，仅对该文件执行一次有界偏移 `pread` 补读）。
   - `outbox/geo-index` 每条记录输出**双接合关联键**：精确目录路径键 `(space, relDirPath, filename)` 与免目录 RPC 快速键 `(space, filename_lower, filesize, takenSec)`，使不直接访问 `synofoto` 数据库的索引包可与端侧 `SynologyRawItem` 在内存中 `O(1)` 接合。
   - 5.7 万张照片的时空字段打包并经 Zstandard 压缩后仅约 **`1.2–1.8 MB`**（增量分片仅数 KB），即便外网走 QuickConnect Relay 也可在 `~1s` 内拉取完毕，彻底替代分 570 批轮询 `Browse.Item.get`。
2. **虚拟相册（`album_id`）星级协同（绕开数据库与格式隔离边界 + NAS 重封装中转）**：
   - **已核实平台边界**：① Synology Photos 对 `JPG/PNG/CR2` 会将星标写入内嵌元数据，但对 **iPhone `HEIC`、微单 `ARW/CR3` 及 `MP4/MOV` 视频**，星标与普通/条件相册成员关系**仅存于 `synofoto` 私有 PostgreSQL 数据库**；② DSM 7 强制第三方套件以低权限 `run-as: package`（`sc-andyphonetool`）运行，无法直连 `synofoto` Unix Socket；③ 为避免在 NAS 套件目录保存高危主账号密码，且 DSM 默认会话源 IP 绑定会拦截 `127.0.0.1` 跨源代用客户端会话，**套件绝不代存用户主账号凭据**。
   - **收敛方案**：① 全库与物理文件夹按星级过滤继续走实测仅 `125–225ms` 的官方 `list_with_filter`；② 虚拟相册星级同步采用**「端侧稀疏缓存投递 → NAS 验签重封装发布」**：任一已配对设备扫描某相册后，将**稀疏非零星级（`1★–5★`）紧凑二进制载荷** `[u32_le item_id, u8 rating]`（`5 B`/条，`2,500` 项仅 `~12.5 KiB < 16 KiB` `inbox/` 上限；超特大相册支持分片合并）作为 `OP_PUBLISH_ALBUM_CACHE` 投递至 `inbox/`；**NAS `watchdog`/`worker` 验签解封写入 SSD SQLite 后，再用包含全体已授权设备 `recipients[]` 的 `DEK` 重新签名封装，原子发布至只读 `outbox/album-ratings-<albumId>.apbox`**，供其他端（如另一台手机/iPad）安全共享（亦可选由用户单独建一个仅相册只读的受限子账号供本地回环同步）。

### 2.2 场景二：原图双层 BLAKE3 查重 + 30 天事务型软删除隔离区

1. **「整文件 + 顶层压缩图像流」双指纹查重（攻克 `54 KB` 元数据差）**：
   - 套件在 NAS 本地磁盘 `<15ms` 内对照片同步计算两级指纹：
     - `file_blake3`：整文件字节哈希，精准命中完全相同拷贝；
     - `payload_blake3`：严禁直接暴力搜索 `0xFFDA`..`0xFFD9`（避免误中 EXIF 内嵌小图或漏算渐进式多段 `SOS`）；必须从文件头 `SOI`（`0xFFD8`）起严格按顶层段长度链跳过 `APP0..APP15` 与 `COM`，将 **`DQT + SOF* + DHT + DRI` 表头段与主图全部顶层 `SOS` 熵编码扫描流（跳过 `0xFF00` 字节填充与 `RST0..RST7` 直至主图顶层 `EOI`）** 纳入 BLAKE3，零全图解码即可在数学上 **100% 区分「像素完全一致但星标/XMP 被改写」与「真实裁剪/调色修图」**。
2. **30 天事务型两阶段无损软删除隔离区（Staging Quarantine）**：
   - **位置隔离**：隔离区严禁建在 `/Photos` 目录树下（否则会被 Photos 重新索引回时间线），必须置于独立非索引目录（例如同卷独立隐藏共享目录 `/volume1/apt-quarantine/` 或小批量写入 SSD 隔离区）。
   - **两阶段幂等还原事务**：移出 `/Photos` 后 `synofoto` 会删除原条目记录；若日后恢复移回，Photos 会异步分配新 `item_id`，导致 `HEIC/ARW/MP4` 星标归零及虚拟相册归属丢失。因此移入隔离区前强制按同词干整组打包（`RAW+JPG` / `HEIC+MOV` 一起移动）并保存加密清单 `quarantine-manifest.apbox`（含 `{ originalPath, groupStem, payloadBlake3, rating, normalAlbumIds }`）。30 天内点击恢复时采用**两阶段幂等状态机**：客户端先执行 `FileStation.CopyMove` 移回原路径并落盘本地 `protected_drafts` 待回填任务（受 `NAS_QUARANTINE_INDEX_V1` 保护，中途退后台亦可续跑），指数退避轮询 `Browse.Item.list(folder_id)` 按 `(filename, filesize)` 捕获新 `item_id` 后自动补调 `Browse.Item.set` 回填星标与普通相册。

### 2.3 场景三：NAS 闲时画质与闭眼预计算混合分工

- **NAS 端承担确定性指标与轻量初筛**：按 **`<dir>/@eaDir/<PhotoFileName>/SYNOPHOTO_THUMB_XL.jpg` → `SYNOPHOTO:THUMB_XL.jpg` → `SYNOPHOTO_THUMB_M.jpg`** 三级回退探测群晖已生成的缩略图（无需解码原图，单张约 `8–15ms`），严格对齐 [ImageQualityAnalyzerModule.swift](../modules/image-quality-analyzer/ios/ImageQualityAnalyzerModule.swift) 的 **Rec.601 整数矩阵 `[77, 150, 29] >> 8`** 与 **`1px` 内缩 Laplacian 核**计算全局清晰度方差及高光/暗部溢出比例（`>=250` / `<=5`），并可选运行轻量 ONNX 模型生成「疑似糊片/疑似闭眼候选队列」。*权限前提与降级*：授照片目录 `ro` ACL 时须勾选「应用到本文件夹、子文件夹及文件」；若探查首目录 `@eaDir` 遇 `EACCES`，则在 `outbox/status.apbox` 置位诊断码 `EADIR_ACL_MISSING` 提示一步授权修复，不影响主索引。
- **手机端保留高精神经网络复核**：iOS 18+ 原生 `VNCalculateImageAestheticsScoresRequest` 美学评分与 `Vision` 人脸特征点保留在端侧 ANE 按需对候选组精算，既省去 95% 后台拉图耗电，又不牺牲苹果原生评测水准。

---

## 3. 独立 SSD 全承载 + 机械盘（HDD）零打扰物理拓扑

### 3.1 必须部署在「独立 SSD 存储空间」，严禁依赖「SSD 读写缓存」

- **SSD 读写缓存（SSD Cache）会阻止机械盘休眠**：群晖官方明确将启用 SSD 缓存列为阻止 HDD 休眠的因素（Resource Monitor 持续采集缓存指标且存在后台脏页回刷 HDD 循环），同时高频 SQLite WAL 与信箱小随机写会成倍放大 TBW 损耗。
- **独立 SSD 存储空间（如 `/volume2`）物理彻底隔离**：将伴生套件与信箱共享目录建在独立 SSD 卷，零回刷放大、支持 TRIM，日常一切读取、写入、控制操作完全不触及机械盘主卷 `/volume1`。

### 3.2 物理路径映射与 `md0` / `md1` 全盘镜像避坑表

DSM 系统根分区 `md0`（`/`，含 `/var/log/`）与交换分区 `md1`（Swap）是**跨越机箱内全部内置硬盘（包含所有机械盘）的 RAID 1 镜像**。因此必须执行以下物理路径隔离：

```mermaid
flowchart TB
  subgraph SSD["独立 SSD 存储空间 (/volume2) —— 99% 日常交互仅命中这里"]
    AppStore["/volume2/@appstore/andyphonetool/\n(只读静态二进制与签名清单)"]
    AppData["/volume2/@appdata/andyphonetool/\n(0700 keys/0600私钥 + SQLite WAL + 私有 logs/)"]
    AppTemp["/volume2/@apptemp/andyphonetool/\n(Zstd 压缩与流式哈希暂存)"]
    Box["/volume2/andyphonetool-box/\n(inbox/ 手机写·套件读 | outbox/ 套件写·手机只读)"]
  end

  subgraph RAM["内核内存态 (零磁盘 I/O)"]
    DiskStats["/proc/diskstats\n(每 60s 观察 HDD 扇区增量, 零 IOCTL)"]
  end

  subgraph HDD["机械盘存储空间 (/volume1) —— 常态保持停转休眠"]
    Photos["/volume1/photo 或 /volume1/homes/<user>/Photos\n(sc-andyphonetool 仅 ro 只读 ACL)"]
    Quarantine["/volume1/apt-quarantine/\n(同卷独立非索引目录, 仅用户主动清理时移动)"]
  end

  subgraph Trap["禁区：全盘 RAID1 镜像 (md0 / md1)"]
    VarLog["/var/log/ (md0) —— 严禁写入!"]
    TmpSwap["/tmp 大缓冲挤爆 RAM -> md1 Swap —— 严禁!"]
  end

  DiskStats -.->|"仅当外部已唤醒 HDD 或命中维护窗口"| Photos
  AppData --- AppTemp
  AppData --- Box
```

| 逻辑角色 | 正确物理路径 | 防唤醒硬约束 |
| :--- | :--- | :--- |
| **套件程序与私钥/索引库** | `/volume2/@appstore/`、`/volume2/@appdata/andyphonetool/{keys,db}/` | 安装时显式选 SSD 卷；SQLite 启用 `WAL` + `synchronous=NORMAL` + `temp_store=MEMORY`（`16 MiB` 上限）。 |
| **套件运行日志** | **`/volume2/@appdata/andyphonetool/logs/`**（SSD） | **严禁写 `/var/log/` 或调用 `syslog`**：写一行日志即经 `md0` 唤醒全机所有 HDD。改为内存缓冲攒满 `64 KiB` 或 `60s` 批刷至 SSD 私有目录。 |
| **流式暂存区** | **`/volume2/@apptemp/andyphonetool/`**（SSD） | **严禁向 `/tmp`（`tmpfs`）写大临时文件**，并限制进程常驻内存 **`RSS <= 96 MiB`**，避免挤占物理内存触发 **`md1` Swap** 唤醒 HDD。 |
| **双向加密信箱共享目录** | **`/volume2/andyphonetool-box/{inbox,outbox}/`**（SSD） | **严禁放在 `/home/<user>`（`homes` 常驻机械盘 `/volume1`）**，否则手机轮询信箱即唤醒机械盘。必须在 SSD 卷单独建共享文件夹。 |
| **照片原图数据源** | `/volume1/photo` 或 `/volume1/homes/<user>/Photos`（HDD） | 严禁对 `/volume1/homes` 顶层授权，仅按个人子目录授 **`ro` 只读 ACL**；严禁挂全局递归 `inotify` 或定时 `stat()` 轮询。 |

- **误装机械盘卷防呆检测**：套件启动与管理页通过 `/sys/block/<dev>/queue/rotational` 检测 `@appdata` 与信箱共享目录所在物理设备；若发现 `rotational == 1`（误装在机械盘上），立即在桌面端与手机端显著弹出黄色告警，并自动关闭后台自动轮询、退回纯手动触发模式，引导迁移至独立 SSD 卷。

### 3.3 基于 `/proc/diskstats` 的五态免唤醒被动搭车状态机

通过读取内核内存态虚拟文件 `/proc/diskstats`（纯读 RAM 计数器，不下发任何硬件 ATA/SCSI 命令或 IOCTL，绝不唤醒休眠硬盘；严禁轮询 `smartctl`），按以下五态执行增量索引：

1. **`State 0: SSD_ONLY_SLEEP_GUARD`**（常态 `>99%`）：每 `60s` 读 `/proc/diskstats` 检查 `/volume1` 数据阵列（如 `md2`）读写扇区增量 $\Delta S_{\text{data}}$；为 `0` 则绝对不碰 `/volume1`，所有请求 100% 落在 SSD。
2. **`State 1: PIGGYBACK_DEBOUNCE`**：检测到外部业务（如手机自动备份或电脑 SMB 访问）已唤醒 `md2`（$\Delta S_{\text{data}} > 0$），或命中预设低峰维护窗口 / 收到手动强制同步指令时，先礼貌避让 `15s` 确认无重度前台 I/O 争抢。
3. **`State 2: ACTIVE_INCREMENTAL_SCAN`**（`nice 19` + `ionice -c 3` + **单次硬时间上限 `<= 90s`**）：按目录 `mtime` 剪枝扫描新增文件头、`payload_blake3` 与 `@eaDir` 缩略图；**到达 `90s` 无论是否扫完立即保存断点游标至 SSD SQLite 并关闭全部 HDD 文件句柄**，绝不拖延休眠。
4. **`State 3: SSD_PACK_AND_PUBLISH`**：纯在 SSD `/volume2` 生成 Zstd 分片并原子封装 `APTBOX01` 发布到 `outbox/`。
5. **`State 4: COOLDOWN_LOCKOUT`（防自激冷却锁）**：进入瞬间重置本地 `baseline_stats`（扣除自身刚才扫描产生的读扇区数），并锁定 **`25 min`（大于常见 DSM 休眠计时器）** 静默冷却，彻底根除「把自己上一轮读盘误判为外部唤醒」的死循环。

---

## 4. MIT 开源白盒威胁模型、`APTBOX01` 信封与权限收敛体系

### 4.1 柯克霍夫原则下的白盒安全基线

`AndyPhoneTool` 为 GitHub `PUBLIC` MIT 开源仓库。在假设攻击者完整掌握源码、目录路径、二进制信封格式与超时窗口的白盒前提下：
- **控制权依然安全**：全仓源码零硬编码密钥；`Ed25519` 签名私钥与 `X25519` 协商私钥仅在运行期由系统 CSPRNG 现场生成于手机硬件 Keychain/Keystore 及 NAS SSD `0600` 目录（属主 `sc-andyphonetool`）。即便攻击者窃取日常普通账号会话，伪造合法 `Ed25519` 控制指令的概率仍 $< 2^{-128}$。
- **必须从「明文双签名」升级为「双向签名 + 载荷端到端加密」**：签名只防篡改、不防偷看。代码开源后攻击者 100% 知晓 `outbox/geo-index*.apbox` 位置与格式；若遇普通账号会话泄露、家用电脑 SMB 中毒或经过非零知识加密的 QuickConnect Relay，明文索引将直接泄漏 5.7 万张照片的家庭住址与 GPS 行踪。因此必须由配对期密钥对全部信箱载荷做 `AES-256-GCM` 认证加密。

### 4.2 首次绑定信任锚与密钥派生

1. **安装默认 `LOCKED_UNPAIRED`**：套件刚装好时拒绝一切来自 FileStation 或外部的设备注册，堵死「第一台设备抢注」时间窗漏洞。
2. **局域网在场扫码绑定（静态 `ui/index.html` + `.admin-pair/`）**：管理员通过 2FA 登录 DSM 桌面打开 `ui/index.html` 管理页（自动从同源上下文提取 `SynoToken` 并附带 `X-SYNO-TOKEN` 头调用官方 `SYNO.FileStation` 读写管理员专属 ACL 目录 `.admin-pair/`，普通账号零权限），触发 `watchdog` 临时开启 `90s` 单次消费 `aph2://` 局域网 TCP 端口。手机扫码交换双端 `Ed25519` + `X25519` 公钥并核验官方离线发布签名 `release-manifest.sig`（防开源重打包投毒），随后**双端屏幕同显由 `HKDF` 派生的 6 位校验码（SAS）**，仅当管理员在 DSM 桌面端点击确认两屏一致后才将设备公钥落盘至 `0600` 授权设备表并焊死配对态。
3. **方向隔离密钥派生（`HKDF-SHA256`）**：由共享秘密 $Z = \text{X25519}(sk_{\text{self}}^{\text{dh}}, pk_{\text{peer}}^{\text{dh}})$（提取后立即 `zeroize(Z)`）结合绑定了双方公钥指纹与当前 `auth_epoch` 的上下文 `ctx`，分别派生严格隔离方向的 **`K_d2s`（上行 `inbox` 专用）** 与 **`K_s2d`（下行 `outbox` 专用）**；多设备场景下 `outbox` 大索引采用单次随机 `DEK` 加密主体，头部 `recipients[]`（上限 8 台）分别用各设备 `K_s2d` 封装 `DEK`。一旦触发 `bump_auth_epoch`，全部旧派生密钥瞬间失效。

### 4.3 `APTBOX01` 二进制信封与白盒解析器五步防 DoS 铁律

```text
+-------------------------------------------------------------------------------+
| [1] 定长公开前导头 Fixed Header (72B, 零 JSON 解析即可校验边界)               |
|  magic("APTBOX01") | protocol_version(u16=1) | min_compat(u16=1)              |
|  channel_dir(0x01 INBOX | 0x02 OUTBOX) | compression(0x00 NONE | 0x01 ZSTD)   |
|  ext_header_len(<=2048) | auth_epoch(u64) | seq(u64) | issued_ms | expires_ms |
|  uncompressed_len(u32) | ciphertext_len(u32) | sender_key_fp(16B)             |
+-------------------------------------------------------------------------------+
| [2] 受限扩展头 Ext Header (纳入 AEAD AAD)                                      |
|  artifact_kind | spk_build_fp(16B) | recipients[] (outbox <= 8 台, inbox 为空) |
+-------------------------------------------------------------------------------+
| [3] AES-256-GCM 密文区 (12B IV || Ciphertext || 16B Tag, AAD = [1] || [2])     |
|  解密后明文: inner_sig_ed25519(64B, 绑定收发双端上下文) || sha256(32B) || Payload |
+-------------------------------------------------------------------------------+
| [4] 尾部外层守门签名 Outer Gatekeeper Signature (64B)                           |
|  outer_sig_ed25519 = Ed25519.Sign(sk_sender, "APT-OUTER-V1" || [1] || [2] || [3]) |
+-------------------------------------------------------------------------------+
```

双端解析器必须严格按以下顺序执行（**绝不允许先解压或先 JSON 解析再验签**）：
1. **`O_NOFOLLOW` + `fstat` 体积硬熔断**：拒绝符号链接；`inbox/` 硬上限 `<= 16 KiB`，`outbox/` 单分片硬上限 `<= 16 MiB`。
2. **定长头防降级 / 防重放校验与多端独立窗口**：严禁回退明文或低版本；校验 `channel_dir` 匹配当前目录、`auth_epoch == current_epoch`、`inbox/` 有效期 `<= 120s` 且发送方指纹在白名单内。客户端向 `inbox/` 投递控制包须使用 `req-<deviceFp8>-<epoch>-<seq>-<rand6>.apbox`（`overwrite=false`），NAS 按**每台设备指纹 `sender_key_fp` 独立维护单调 `last_seq` 与 `32` 位滑动防重放窗口**，避免多设备并发冲突。
3. **外层 `outer_sig_ed25519` 先验签**：未持配对私钥签名的恶意构造文件在毫秒级被静默丢弃，根本触达不到解密器与解压器。
4. **`AES-256-GCM` 解密 + 内层签名复核 + 全缓冲 `zeroize`**：解密后复核 `inner_sig_ed25519` 与接收方绑定上下文，释放时强制清零明文与临时密钥缓冲。
5. **双向对称限窗流式压缩/解压防炸弹**：`inbox/` 物理禁用压缩（`0x00`）；`outbox/` **NAS 压缩端显式设定 `WindowLog(20)` 与双端解压器 `ZSTD_d_windowLogMax = 20`（最大 `1 MiB` 历史窗口）对称锁死**，按 `64 KiB` 流式读出并校验膨胀比 `<= 20`、精确匹配 `uncompressed_len` 与 `SHA-256`。

### 4.4 远程重启、熔断与重鉴权的四大权限漏洞封堵矩阵

| 潜在权限漏洞 | 风险成因 | 架构封堵措施 |
| :--- | :--- | :--- |
| **1. 共享目录双向可写导致伪造回执与篡改索引** | 若 `outbox` 对手机日常账号也是 `rw`，账号泄露或 SMB 中毒后攻击者可伪造 `ctl-ack.json` 欺骗关停状态或篡改查重列表 | **单向目录 ACL 拆分**：`inbox/` 日常账号 `rw`、套件只读取并立即原子移走；**`outbox/` 日常账号仅 `ro` 只读**、仅 `sc-andyphonetool` 可写，且全部输出带 NAS `Ed25519` 签名。 |
| **2. 恶意抢删堵塞 `inbox/` 令关停指令发不进去** | 攻击者死循环清空 `inbox/` 阻断控制指令 | **租约自动休眠**：服务激活默认带租期（如 `24h`），到期未收到合法签名续租指令即自动退回 `disarmed` 休眠态。 |
| **3. 同套件进程共享同一 Linux UID 相互强杀与内存失控** | DSM 7 下单个 SPK 的 `watchdog` 与 `worker` 同属 `sc-andyphonetool`；若 `worker` 出现 RCE 漏洞，理论上可反杀同 UID 的 `watchdog` 或挤爆内存触发 `md1` Swap | **单 SPK `seccomp-bpf` + `watchdog` 硬熔断**：① `worker` 启动即挂载 `seccomp-bpf` 封杀 `kill`/`tkill`/`tgkill`/`ptrace`/`execve`/`socket`（对未列出的高版本系统调用探测统一返回 `SECCOMP_RET_ERRNO(ENOSYS)`，确保 `musl` 在 DSM `Linux 4.4.302+` 与 `5.10.x` 间无缝回退）；② `worker` 自设 `setrlimit(RLIMIT_DATA, 88 MiB)`，且未设限 `watchdog` 每 `5s` 读 `/proc/<pid>/statm` 超 `96 MiB` 或 `90s` 超时直接 `SIGKILL`；③ 保留 `SYNO.Core.Package.Control` 一次性管理员 2FA 硬停机闸门（`root` 层）。 |
| **4. 家庭多成员 `homes` 越权访问** | 宽泛授予 `/volume1/homes` `ro` 会暴露其他家庭成员目录 | **最小子目录 ACL**：严禁授权 `homes` 根目录，仅在 File Station 精确对 `/volume1/homes/<user>/Photos` 授权 `ro`。 |

---

## 5. 本仓开源隐私门禁与日志脱敏上线前置清单

正式合入代码前，需按以下清单同步补齐本仓防线（均已在只读审计中定位）：

1. **`scripts/check-arch-health.mjs`、`packages/aptool/src/lib/collab/privacy.ts` 与 `scripts/git-hooks/pre-commit`**：
   - 将扫描范围从 `modules/**/*.{ts,tsx}` 扩展至原生代码 `modules/**/*.{swift,kt,gradle}` 及未来 SPK 源码目录；
   - 违禁入库后缀补齐 `*.key`、`*.keystore`、`*.spk`、`*.apbox`、`*.sig`（除标准测试向量外）；
   - 在 `check-arch-health.mjs` 补齐会话标识赋值拦截，并新增静态正则拦截非占位符 `aph1://`/`aph2://` 活码载荷、硬编码密钥字面量、真实 RFC1918 IP 与真实 `*.quickconnect.*`/`*.synology.me` 域名，同时强制校验 SPK `conf/privilege` 的 `"run-as": "package"` 与禁止向 `/var/log/` 写日志；
   - 完善 `LICENSE` 本项目作者版权行。
2. **`src/lib/diagnostics/logFormat.ts` 与 `src/constants/storageKeys.ts`**：
   - `logFormat.ts` 敏感键补齐 `signature`/`sig`/`privkey`/`pubkey`/`shared_secret`/`dek`/`pairing_salt`/`qr_payload`/`spk_token`/`sas_code`，`redactUrlAndTextSecrets` 增加清洗 `aph1://`/`aph2://` URI，`maskLogIpOrHost` 对 `*.quickconnect.*` 与 `*.synology.me` 主机段执行掩码脱敏；
   - `storageKeys.ts`（含 `storageKeyClassifiers.ts`、`storageTypes.ts`、`storagePolicy.ts`）统一登记 `ASYNC_STORAGE_KEYS.NAS_MAILBOX_CONFIG_V1`、`ASYNC_STORAGE_KEYS.NAS_QUARANTINE_INDEX_V1`（`protected_drafts`）、`KEYCHAIN_SLOT_KEYS.NAS_MAILBOX_TRUST_ANCHOR_V1` 及可安全清理的 `nas_mailbox_cache` 沙盒桶（设备私钥由 `modules/nas-mailbox-crypto` 独占存入 `ThisDeviceOnly` 硬件包裹项，不入 JS 可读槽）。

---

## 6. 分阶段实施路线与 Spike 0 验收基线

1. **Phase 0（前置安全基建）**：先将第 5 节的静态隐私门禁、日志脱敏补丁与 `storageKeys.ts` 键槽作为独立 PR 合入，确保后续所有 Rust/Swift/Kotlin/C 代码在门禁下演进。
2. **Spike 0（100 张样本全链路底座闭环验收）**：搭建 Rust `apt-nasd` 最小骨架 + `packages/aptool` `ustar` `.spk` 打包器 + `modules/nas-mailbox-crypto` + `NasTlsClient.downloadToFileAsync`，在真机与真 NAS 上完成 10 项 Go/No-Go 实测：
   - **S1–S2（安装与单向 ACL）**：确认安装至 SSD `/volume2` 软链完整、`inbox/` 可传、`outbox/` 与 `.admin-pair/` 对日常普通账号只读/拒访、`Photos` 仅 `ro`；
   - **S3–S5（零唤醒真休眠与 `RSS <= 96 MiB`）**：**关闭**会写 `md0` 的 DSM 7 `syno_hibernation_debug` 调试日志，手机连续 `60` 分钟每 3 分钟轮询 SSD `outbox/` + 发 `ping`，验证 `/proc/diskstats` 机械盘阵列 `ΔS == 0` 且物理休眠灯正常；验证外部唤醒后 `90s` 硬切断点、`25 min` 防自激冷却锁及 `worker` 峰值 `VmRSS <= 48 MiB`、`VmSwap == 0`、`/var/log` 零写入；
   - **S6–S10（配对、防 DoS、`payload_blake3` 与带外控制）**：验证 `90s` `aph2://` + 6 位 SAS 确认与篡改拦截；注入软链接/`17 KiB` 超限/伪造外层签名/重放/Zstd 窗口炸弹五类恶意包毫秒熔断；验证 `44 MB` JPG 经群晖改星标引起 `~54 KB` 体积变化后 `payload_blake3` 100% 恒等；`seccomp-bpf` 在 `4.4`/`5.10` 内核自检拦截；外网蜂窝 Relay 下执行 `restart_worker` / `bump_auth_epoch` / `disarm`。
3. **Phase 1 → Phase 3 业务逐级交付**：
   - **Phase 1**：5.7 万张增量 GPS/EXIF 时空索引仓（`~1s` 直通 `photo-map-tour`）+ 虚拟相册稀疏星级 `OP_PUBLISH_ALBUM_CACHE` 加密中转共享包；
   - **Phase 2**：双层 BLAKE3 原图精准查重报告 + 30 天两阶段事务型软删除隔离区；
   - **Phase 3**：`@eaDir` 闲时清晰度/曝光预计算（严格对齐 `ImageQualityAnalyzer` 口径）与轻量闭眼候选队列。
