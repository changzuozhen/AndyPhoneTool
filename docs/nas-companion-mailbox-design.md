# NAS 伴生套件单向索引仓与认证加密信箱架构设计

> **状态**：**v1.2 实施定稿**（已锁定 D1–D6 技术选型、D6 方案 A 自定义安装向导与单共享三子目录 ACL 探针、零硬编码多卷自适应拓扑、8+ 项边界修补及 S1–S11 验收标准，唯一事实源 SSOT）。  
> **隐私声明**：本文档按公开开源仓库标准编写，零真实局域网 IP、零真实 QuickConnect 域名/ID、零真实物理卷编号、零个人机型与本机绝对路径，统一使用 `<ssd-vol>`、`<hdd-vol>`、`<mailbox-share>`、`<user>` 等占位符。  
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

### 1.4 已锁定核心技术选型（D1–D6）

| 决策项 | 锁定方案 | 关键工程依据与边界约束 |
| :--- | :--- | :--- |
| **D1 · SPK 后端语言与打包** | **Rust 单静态二进制**（`x86_64/aarch64-unknown-linux-musl` + `cargo-zigbuild`）+ **`packages/aptool` 纯 TS `ustar` `.spk` 打包器** | 免 Docker / 免 `spksrc`；静态融合官方 C `sqlite3.c`（`sqlite3_soft_heap_limit64(16 MiB)` + `mmap_size=0`）与 `libzstd`，理论峰值 `RSS ~32 MiB << 96 MiB`；1:1 OS 线程可稳定挂载 `seccomp-bpf`。打包器同步封装 `WIZARD_UIFILES/install_uifile`、`conf/resource`（`data-share`）、`scripts/*`、`PACKAGE_ICON*.PNG`、`ui/index.html` 与 `node:crypto` Ed25519 离线签名清单。 |
| **D2 · 端侧原生模块与传输** | **新建独立模块 `modules/nas-mailbox-crypto/`**（单文件 `< 450` 行），不继续堆叠 `1,033` 行的 `modules/lan-handoff/` | `modules/nas-tls-client` 拆出 `NasTlsFileDownloader` 子文件新增真流式限长 `16 MiB` 的 `downloadToFileAsync`：iOS 须改用 `URLSessionDataDelegate`（或 `session.bytes(for:)`）边读边写 `.tmp`（修复 `downloadToCacheAsync` 整包内存缓冲及 `getTextAsync` UTF-8 损坏二进制问题），Android 复用 `16 KiB` 分块流式 `.tmp` + `renameTo`；遇 `HTTP 200` 且 `< 4 KiB` 的 JSON 响应透传经脱敏的 `apiErrorText`（不走图片毒体吞没）供业务层重试；`fileStationClient.ts` 新增 `downloadNasBinaryToFile` / `uploadNasBinaryFromFile`（保留 `.apbox` 原后缀、`application/octet-stream`、`overwrite: false`）/ `moveNasFilesAtomically`。 |
| **D3 · 硬件密钥与限窗 Zstd** | **硬件不可导出根密钥信封包裹** + **双端内嵌 Meta 官方单文件 `zstddeclib.c`** | iOS Secure Enclave `P-256 ECIES`（`ThisDeviceOnly` Keychain）/ Android `AndroidKeyStore` StrongBox·TEE `AES-256-GCM`（兼容 `minSdk 24`，StrongBox 异常自动回退 TEE）包裹 32B `Ed25519`/`X25519` 种子（运算瞬时解封即 `zeroize`）；压缩与解压双端对称锁死 `WindowLog = 20`（`1 MiB`）。 |
| **D4 · 套件安全隔离形态** | **单 SPK**：父进程 `watchdog` + 子进程 `worker` **`seccomp-bpf` 自锁** + 管理员 `Package.Control` 硬停机兜底 | 淘汰双微套件双 UID 方案（避免非 root 下异 UID 丧失对失控 `worker` 的本地 `SIGKILL` 强杀权）；`worker` 启动即禁 `kill`/`tkill`/`tgkill`/`ptrace`/`execve`/`socket`，经匿名管道接收派生子密钥。 |
| **D5 · 桌面首次配对 UI** | **纯静态 `ui/index.html`**（`< 8 KB` 原生 HTML/JS + 内联 SVG 二维码）+ 管理员专属配对目录（默认 `.admin-pair/`）+ 双屏 6 位 SAS 人工确认 | 零前端构建链、零常驻端口、零自定义 Nginx `web-config`；同源调用 `SYNO.FileStation` 时自动提取 `SynoToken` 并注入 `X-SYNO-TOKEN` 请求头防 CSRF，彻底绕开 `authenticate.cgi` 权限差异坑。 |
| **D6 · 自定义安装与配套共享目录绑定（方案 A）** | **声明式安装向导 `WIZARD_UIFILES/install_uifile` + `conf/resource` `data-share` + 单共享三子目录单向 Windows ACL + 页面实时探针** | 开源方案不假设固定共享目录已存在：安装期支持新建或绑定自定义 `<mailbox-share>`（默认 `andyphonetool-box`），`once: true` 且卸载不删数据；`ui/index.html` 实时探针绿灯后才开放配对，并经 `aph2://` 动态下发 `mailbox_share_name`（落盘 `NAS_MAILBOX_CONFIG_V1`），移动端零硬编码。 |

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
2. **30 天事务型两阶段无损软删除隔离区（按卷同卷非索引映射）**：
   - **按卷同卷隔离（零跨盘慢拷贝）**：隔离区严禁建在任何 `/Photos` 索引树下（否则会被 Photos 重新索引回时间线）。跨卷场景下，若将不同存储空间的照片统一移往单一卷，会触发耗时的跨盘拷贝并唤醒额外磁盘；因此配置表按源卷分别映射同卷独立非索引隔离目录（例如 `<vol>/apt-quarantine/`，`<hdd-vol>/apt-quarantine/` 对应 HDD 照片源、`<ssd-vol>/apt-quarantine/` 对应 SSD 照片源），确保客户端 `FileStation.CopyMove` 始终执行同卷原子重命名，零跨卷 I/O。
   - **两阶段幂等还原事务**：移出 `/Photos` 后 `synofoto` 会删除原条目记录；若日后恢复移回，Photos 会异步分配新 `item_id`，导致 `HEIC/ARW/MP4` 星标归零及虚拟相册归属丢失。因此移入隔离区前强制按同词干整组打包（`RAW+JPG` / `HEIC+MOV` 一起移动）并保存加密清单 `quarantine-manifest.apbox`（含 `{ originalPath, groupStem, payloadBlake3, rating, normalAlbumIds }`）。30 天内点击恢复时采用**两阶段幂等状态机**：客户端先执行 `FileStation.CopyMove` 移回原路径并落盘本地 `protected_drafts` 待回填任务（受 `NAS_QUARANTINE_INDEX_V1` 保护，对各卷完全通用，中途退后台亦可续跑），指数退避轮询 `Browse.Item.list(folder_id)` 按 `(filename, filesize)` 捕获新 `item_id` 后自动补调 `Browse.Item.set` 回填星标与普通相册。

### 2.3 场景三：NAS 闲时画质与闭眼预计算混合分工

- **NAS 端承担确定性指标与轻量初筛**：按 **`<dir>/@eaDir/<PhotoFileName>/SYNOPHOTO_THUMB_XL.jpg` → `SYNOPHOTO:THUMB_XL.jpg` → `SYNOPHOTO_THUMB_M.jpg`** 三级回退探测群晖已生成的缩略图（无需解码原图，单张约 `8–15ms`），严格对齐 [ImageQualityAnalyzerModule.swift](../modules/image-quality-analyzer/ios/ImageQualityAnalyzerModule.swift) 的 **Rec.601 整数矩阵 `[77, 150, 29] >> 8`** 与 **`1px` 内缩 Laplacian 核**计算全局清晰度方差及高光/暗部溢出比例（`>=250` / `<=5`），并可选运行轻量 ONNX 模型生成「疑似糊片/疑似闭眼候选队列」。*权限前提与降级*：授照片目录 `ro` ACL 时须勾选「应用到本文件夹、子文件夹及文件」；若探查首目录 `@eaDir` 遇 `EACCES`，则在 `outbox/status.apbox` 置位诊断码 `EADIR_ACL_MISSING` 提示一步授权修复，不影响主索引。
- **手机端保留高精神经网络复核**：iOS 18+ 原生 `VNCalculateImageAestheticsScoresRequest` 美学评分与 `Vision` 人脸特征点保留在端侧 ANE 按需对候选组精算，既省去 95% 后台拉图耗电，又不牺牲苹果原生评测水准。

---

## 3. 零硬编码多卷自适应拓扑引擎与机械盘（HDD）零打扰守卫

### 3.1 独立 SSD 全承载与多卷通用物理拓扑

- **必须部署在「独立 SSD 存储空间」，严禁依赖「SSD 读写缓存」**：群晖官方将启用 SSD 缓存列为阻止 HDD 休眠的因素（Resource Monitor 持续采集缓存指标且存在后台脏页回刷 HDD 循环），同时高频 SQLite WAL 与信箱小随机写会成倍放大 TBW 损耗。将伴生套件与 `<mailbox-share>` 建在独立 SSD 卷 `<ssd-vol>`，可与机械盘卷 `<hdd-vol>` 物理彻底隔离。
- **零硬编码多卷架构**：设计文档与套件代码中**严禁写死任何固定卷号或固定阵列设备名**；全部角色均通过 `<ssd-vol>`、`<hdd-vol>` 与 `<mailbox-share>` 抽象寻址，并在运行期动态解析底层介质。

```mermaid
flowchart TB
  subgraph SSD["独立 SSD 卷 (<ssd-vol>) —— 99% 日常交互仅命中这里"]
    AppStore["<ssd-vol>/@appstore/andyphonetool/\n(只读静态二进制与签名清单)"]
    AppData["<ssd-vol>/@appdata/andyphonetool/\n(0700 keys / 0600 私钥 / SQLite WAL / logs/)"]
    AppTemp["<ssd-vol>/@apptemp/andyphonetool/\n(Zstd 压缩与流式哈希暂存)"]
    Box["<ssd-vol>/<mailbox-share>/\n(inbox/ | outbox/ | .admin-pair/)"]
    SsdPhoto["可选 SSD 照片源 (rotational == 0)\n轻量直扫通道, 跳过 HDD 休眠队列"]
  end

  subgraph RAM["内核内存态 (零磁盘 I/O)"]
    Sysfs["/sys/dev/block + queue/rotational\n(启动与配置变更时动态溯源拓扑)"]
    DiskStats["/proc/diskstats\n(每 60s 观测各 HDD 阵列扇区增量)"]
  end

  subgraph HDD["机械盘卷 (<hdd-vol>) —— 常态保持停转休眠"]
    HddPhoto["<hdd-vol>/homes/<user>/Photos 等\n(rotational == 1, 仅精确子目录 ro ACL)"]
    Quarantine["<hdd-vol>/apt-quarantine/\n(按卷同卷独立非索引隔离区)"]
  end

  subgraph Trap["禁区：全盘 RAID1 系统镜像 (md0 / md1)"]
    VarLog["/var/log/ 与 syslog —— 严禁写入"]
    TmpSwap["/tmp 大缓冲挤爆 RAM -> Swap —— 严禁"]
  end

  Sysfs -.->|"识别介质与所属物理阵列"| SsdPhoto
  Sysfs -.->|"识别介质与所属物理阵列"| HddPhoto
  DiskStats -.->|"按阵列独立五态被动搭车"| HddPhoto
  AppData --- AppTemp
  AppData --- Box
```

| 逻辑角色 | 正确物理路径 | 防唤醒硬约束 |
| :--- | :--- | :--- |
| **套件程序与私钥/索引库** | `<ssd-vol>/@appstore/andyphonetool/`、`<ssd-vol>/@appdata/andyphonetool/{keys,db}/` | 安装时显式选 SSD 卷；SQLite 启用 `WAL` + `synchronous=NORMAL` + `temp_store=MEMORY`（`16 MiB` 上限）。 |
| **套件运行日志** | **`<ssd-vol>/@appdata/andyphonetool/logs/`**（SSD） | **严禁写 `/var/log/` 或调用 `syslog`**：写一行日志即经 `md0` 唤醒全机所有 HDD。改为内存缓冲攒满 `64 KiB` 或 `60s` 批刷至 SSD 私有目录。 |
| **流式暂存区** | **`<ssd-vol>/@apptemp/andyphonetool/`**（SSD） | **严禁向 `/tmp`（`tmpfs`）写大临时文件**，并限制进程常驻内存 **`RSS <= 96 MiB`**，避免挤占物理内存触发 **`md1` Swap** 唤醒 HDD。 |
| **双向加密信箱共享目录** | **`<ssd-vol>/<mailbox-share>/{inbox,outbox,<admin_pair_dir>}/`**（SSD） | **严禁放在 `/home/<user>`（`homes` 常驻机械盘 `<hdd-vol>`）**，否则手机轮询信箱即唤醒机械盘。必须在 SSD 卷单独建共享文件夹。 |
| **照片原图数据源** | `<hdd-vol>/photo` 或 `<hdd-vol>/homes/<user>/Photos`（亦支持 SSD 照片源） | 严禁对 `<hdd-vol>/homes` 顶层授权，仅按个人子目录授 **`ro` 只读 ACL**；严禁挂全局递归 `inotify` 或定时 `stat()` 轮询。 |

### 3.2 运行期 `st_dev` 自动拓扑溯源与多卷落盘防呆

套件启动、配置变更及打开 `ui/index.html` 时，必须对 `<mailbox-share>`、`@appdata` 及每一个已登记照片源目录执行**纯内存 sysfs 拓扑溯源**（零硬盘 I/O、零唤醒）：

1. 对目标目录执行 `stat()` 获取 `st_dev`（`major:minor`）；
2. 解析 `/sys/dev/block/<major>:<minor>`，若为 `md` / `dm` / LVM 复合设备则递归遍历 `/sys/block/<dev>/slaves/*` 直至全部底层物理磁盘；
3. 读取每个底层物理磁盘的 `/sys/block/<disk>/queue/rotational`；
4. 构建运行期拓扑表 `{ sourceId, mountPoint, blockDeviceName, physicalDisks[], rotational }`，仅将脱敏摘要（`sourceId`、`rotational`、调度态与扇区增量，不泄露无必要的底层序列号）输出至 `outbox/status.apbox`。

- **多卷落盘防呆告警（`MAILBOX_ON_HDD`）**：在多存储空间 NAS 上，DSM `data-share` 创建新共享目录时可能未跟随 `SYNOPKG_PKGDEST_VOL` 而落盘在默认卷（可能是机械盘）。若探测到 `<mailbox-share>` 或 `@appdata` 任一底层物理成员盘 `rotational == 1`，立即在 `ui/index.html` 与签名 `outbox/status.apbox` 置位 **`MAILBOX_ON_HDD`** 黄牌告警，自动关闭后台自动轮询、退回纯手动触发模式，并给出精确操作指引：「控制面板 → 共享文件夹 → 编辑 `<mailbox-share>` → 所在位置切换至独立 SSD 存储空间（`<ssd-vol>`）」。

### 3.3 分卷差异化调度、自适应冷却锁与休眠干扰观测

| 照片源介质 | 调度策略 | 资源上限 | 典型场景 |
| :--- | :--- | :--- | :--- |
| **SSD 照片源（`rotational == 0`）** | **SSD 直扫轻量通道**：跳过 `/proc/diskstats` HDD 休眠排队，按目录 `mtime` 剪枝执行轻量增量扫描 | 复用单线程 `nice 19`、单次时间片与全局 `RSS <= 96 MiB` 上限 | 独立置于 SSD 卷的共享相册/小型照片库 |
| **HDD 照片源（`rotational == 1`）** | **按物理阵列独立挂接五态被动搭车机**（通过纯读 RAM 的 `/proc/diskstats` 监测该阵列扇区增量 $\Delta S_{\text{data}}$，零 IOCTL、严禁轮询 `smartctl`） | `nice 19` + `ionice -c 3` + 单次硬超时 `<= 90s`（到达即落断点游标并关全部 HDD 文件句柄） | 常驻多盘位 SHR/RAID 机械盘阵列的个人 `homes/Photos` 大库 |

HDD 照片源的五态被动搭车状态机（每个物理阵列独立维护状态与基准）：
1. **`State 0: SSD_ONLY_SLEEP_GUARD`**（常态 `>99%`）：每 `60s` 读 `/proc/diskstats` 检查对应 HDD 阵列读写扇区增量 $\Delta S_{\text{data}}$；为 `0` 则绝对不碰 `<hdd-vol>`，所有请求 100% 落在 SSD。
2. **`State 1: PIGGYBACK_DEBOUNCE`**：检测到外部业务已唤醒目标阵列（$\Delta S_{\text{data}} > 0$），或命中预设低峰维护窗口 / 收到手动强制同步指令时，先礼貌避让 `15s` 确认无重度前台 I/O 争抢。
3. **`State 2: ACTIVE_INCREMENTAL_SCAN`**（`nice 19` + `ionice -c 3` + **单次硬时间上限 `<= 90s`**）：按目录 `mtime` 剪枝扫描新增文件头、`payload_blake3` 与 `@eaDir` 缩略图；**到达 `90s` 无论是否扫完立即保存断点游标至 SSD SQLite 并关闭全部 HDD 文件句柄**，绝不拖延休眠。
4. **`State 3: SSD_PACK_AND_PUBLISH`**：纯在 SSD `<ssd-vol>` 生成 Zstd 分片并原子封装 `APTBOX01` 发布到 `outbox/`。
5. **`State 4: COOLDOWN_LOCKOUT`（自适应防自激冷却锁）**：进入瞬间重置本地 `baseline_stats`（扣除自身刚才扫描产生的读扇区数），并按以下公式锁定静默冷却，彻底根除「把自己上一轮读盘误判为外部唤醒」的死循环：

$$\text{cooldown} = \max(25\text{ min},\ \text{configured\_hibernation\_timer} + 5\text{ min})$$

管理员可在 `ui/index.html` 填入 DSM 设置的硬盘休眠计时器（默认 `20 min`，对应冷却锁 `25 min`；若设置为 `30 min`，冷却锁自动升至 `35 min`）。

- **休眠干扰只读观测提示**（绝不擅自修改 DSM 系统设置）：
  1. **`HIBERNATION_DEBUG_REMINDER`**：在 `outbox/status.apbox` 与 `ui/index.html` 提示管理员于排查休眠或执行 S3 验收前，确认关闭 DSM「控制面板 → 硬件与电源 → 硬盘休眠 → 启用硬盘休眠日志」（该调试日志写入全盘 RAID1 `md0` 会持续唤醒全机 HDD）。
  2. **HDD 卷挂载 SSD 缓存提示**：检测到目标 HDD 存储空间存在缓存层时，区分**读写缓存（强告警）**与**只读缓存（中性实测提示）**，建议通过 S3 连续 `60 min` 轮询实测验证物理停转表现。

---

## 4. MIT 开源白盒威胁模型、`APTBOX01` 信封与权限收敛体系

### 4.1 柯克霍夫原则下的白盒安全基线

`AndyPhoneTool` 为 GitHub `PUBLIC` MIT 开源仓库。在假设攻击者完整掌握源码、目录路径、二进制信封格式与超时窗口的白盒前提下：
- **控制权依然安全**：全仓源码零硬编码密钥；`Ed25519` 签名私钥与 `X25519` 协商私钥仅在运行期由系统 CSPRNG 现场生成于手机硬件 Keychain/Keystore 及 NAS SSD `0600` 目录（属主 `sc-andyphonetool`）。即便攻击者窃取日常普通账号会话，伪造合法 `Ed25519` 控制指令的概率仍 $< 2^{-128}$。
- **必须从「明文双签名」升级为「双向签名 + 载荷端到端加密」**：签名只防篡改、不防偷看。代码开源后攻击者 100% 知晓 `outbox/geo-index*.apbox` 位置与格式；若遇普通账号会话泄露、家用电脑 SMB 中毒或经过非零知识加密的 QuickConnect Relay，明文索引将直接泄漏 5.7 万张照片的家庭住址与 GPS 行踪。因此必须由配对期密钥对全部信箱载荷做 `AES-256-GCM` 认证加密。

### 4.2 D6 自定义安装绑定、方案 A 单向 ACL 探针与首次信任锚

#### （1）声明式安装向导 `WIZARD_UIFILES/install_uifile` 与 `conf/resource` `data-share`

套件在 DSM 套件中心安装期支持自定义创建或绑定配套共享文件夹，安装流程为：`SYNOPKG_PKGDEST_VOL` 选择 `<ssd-vol>` → `install_uifile` 输入参数 → `conf/resource` `data-share` 自动创建或绑定并赋权 → `postinst` 幂等补齐子目录 → `ui/index.html` 拓扑与 ACL 探针绿灯门禁 → 局域网 `90s` `aph2://` 配对。

| 向导字段变量 | 默认值 | 校验与安全约束 |
| :--- | :--- | :--- |
| `wizard_mailbox_share` | `andyphonetool-box` | 必填；DSM 合法共享文件夹名（禁空格与斜杠），支持**新建**或**绑定已存在**共享文件夹。 |
| `wizard_admin_pair_dir` | `.admin-pair` | 可选高级项；默认 `.admin-pair`（兼容 DSM 7.4.1 File Station 原生支持），亦可自定义不含点前缀目录名（如 `admin-pair`）。 |
| `wizard_photo_share_ro` | `""`（留空不自动绑） | 可选；仅允许绑定顶级**共享照片库**并授 `ro`。**硬性红线**：严禁在向导中提供或授权 `homes` 顶层目录，个人空间须由管理员在 File Station 精确对 `<hdd-vol>/homes/<user>/Photos` 授只读 ACL。 |

```json
{
  "data-share": {
    "shares": [
      {
        "name": "{{wizard_mailbox_share}}",
        "permission": {
          "rw": ["sc-andyphonetool"]
        },
        "once": true
      }
    ]
  }
}
```

- **`once: true` 与安全卸载**：仅首次安装启动时确保共享目录存在并赋权，避免后续重启覆盖管理员微调的 ACL；DSM `data-share` 的 `Release()` 不会删除共享文件夹，**卸载或升级绝不误删用户数据或隔离清单**。
- **`postinst` 幂等初始化**：将向导配置写入 `<ssd-vol>/@appdata/andyphonetool/config.json`（`0600`），通过 `/var/packages/andyphonetool/shares/<mailbox-share>` 软链幂等创建 `inbox/`、`outbox/` 与 `<admin_pair_dir>/`，并校验挂载点（严禁向 `/var/log/` 写日志）。

#### （2）方案 A：单共享目录 + 三子目录单向 Windows ACL 权限矩阵与实时探针

相比双独立共享目录方案，**方案 A** 保持 NAS 共享列表整洁且语义内聚，并通过 `ui/index.html` 实时探针消除人工配置遗漏风险：

| 目录 | `sc-andyphonetool`（套件内部账号） | 手机日常普通账号 | DSM 管理员（2FA） | 用途与防篡改说明 |
| :--- | :---: | :---: | :---: | :--- |
| `<ssd-vol>/<mailbox-share>/`（顶级） | `rw`（`data-share` 自动赋） | **遍历/仅读（不继承写权限）** | `rw` | 关闭回收站、不启用加密；避免 `inbox/` 短生命周期信封堆积回收站。 |
| `.../<mailbox-share>/inbox/` | `rw`（读并原子移走） | **`rw`（仅新增文件，禁删/覆盖他人最佳）** | `rw` | 手机上行加密控制指令与稀疏相册星级包（`<= 16 KiB`，`overwrite: false`）。 |
| `.../<mailbox-share>/outbox/` | `rw`（原子发布） | **`ro`（只读）** | `rw` | 套件下行签名加密索引、查重簇、状态包（`<= 16 MiB`），日常账号泄露也无法伪造回执。 |
| `.../<mailbox-share>/<admin_pair_dir>/`（默认 `.admin-pair/`） | `rw`（读管理员指令并写配对状态） | **`na`（禁止访问）** | `rw` | 管理员桌面端 `ui/index.html` 同源调用 `SYNO.FileStation`（带 `X-SYNO-TOKEN`）发起 `90s` 配对。 |

**`ui/index.html` 实时权限探针（配对前置绿灯门禁）**：联合同源 `SYNO.FileStation` 与 `outbox/status.apbox` 校验 `信箱介质为独立 SSD`、`inbox/ 可写且已关回收站`、`outbox/ 普通账号只读（支持输入测试账号验证）`、`<admin_pair_dir>/ 普通账号不可见` 与 `照片源仅 ro（含 @eaDir 探测）`；**存在明确安全红灯时阻止完成配对**，引导按提示修正 SynoACL。

#### （3）`LOCKED_UNPAIRED`、SAS 配对、密钥派生与移动端零硬编码寻址

1. **安装默认 `LOCKED_UNPAIRED`**：套件刚装好时拒绝一切来自 FileStation 或外部的设备注册，堵死「第一台设备抢注」时间窗漏洞。
2. **局域网在场扫码绑定（静态 `ui/index.html` + `<admin_pair_dir>/`）**：管理员通过 2FA 登录 DSM 桌面打开 `ui/index.html`（全部探针绿灯后自动从同源上下文提取 `SynoToken` 并附带 `X-SYNO-TOKEN` 头调用 `SYNO.FileStation`），触发 `watchdog` 临时开启 `90s` 单次消费 `aph2://` 局域网 TCP 端口。手机扫码交换双端 `Ed25519` + `X25519` 公钥并核验官方离线发布签名 `release-manifest.sig`（防开源重打包投毒），随后**双端屏幕同显由 `HKDF` 派生的 6 位校验码（SAS）**，仅当管理员在 DSM 桌面端点击确认两屏一致后才将设备公钥落盘至 `0600` 授权设备表并焊死配对态。
3. **动态共享名下发与零硬编码寻址**：`aph2://` 配对握手载荷与 NAS 首次签发的 `outbox/status.apbox` 显式携带 `mailbox_share_name`（及诊断字段 `admin_pair_dir_name`、`package_dest_is_ssd`）。手机端配对成功后将 `mailbox_share_name` 持久化至 `ASYNC_STORAGE_KEYS.NAS_MAILBOX_CONFIG_V1`（非敏感结构配置；设备私钥仍由原生模块独占保存在硬件包裹 `ThisDeviceOnly` 项中），后续所有 `SYNO.FileStation` 读写均动态拼接 `/<mailbox_share_name>/{inbox,outbox}`，零硬编码路径。
4. **方向隔离密钥派生（`HKDF-SHA256`）**：由共享秘密 $Z = \text{X25519}(sk_{\text{self}}^{\text{dh}}, pk_{\text{peer}}^{\text{dh}})$（提取后立即 `zeroize(Z)`）结合绑定了双方公钥指纹与当前 `auth_epoch` 的上下文 `ctx`，分别派生严格隔离方向的 **`K_d2s`（上行 `inbox` 专用）** 与 **`K_s2d`（下行 `outbox` 专用）**；多设备场景下 `outbox` 大索引采用单次随机 `DEK` 加密主体，头部 `recipients[]`（上限 8 台）分别用各设备 `K_s2d` 封装 `DEK`。一旦触发 `bump_auth_epoch`，全部旧派生密钥瞬间失效。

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
| **4. 家庭多成员 `homes` 越权访问** | 宽泛授予 `<hdd-vol>/homes` `ro` 会暴露其他家庭成员目录 | **最小子目录 ACL**：严禁授权 `homes` 根目录，仅在 File Station 精确对 `<hdd-vol>/homes/<user>/Photos` 授权 `ro`。 |

---

## 5. Phase 0 开源隐私门禁、日志脱敏与存储 SSOT 修补规格

正式合入业务代码前，必须按以下经过只读审计校准的精确规格补齐本仓防线：

### 5.1 静态隐私与架构门禁三件套 + `LICENSE`

1. **`scripts/check-arch-health.mjs`**：
   - **扫描范围扩展**：`extraScanTargets` 覆盖 `modules/**/*.{swift,kt,c,cpp,h,gradle,podspec}` 与 `nas-spk/**/*.{rs,toml,json,sh,html,cgi}`。
   - **违禁文件名与扫描跳过**：同步补充 `.key`、`.keystore`、`.spk`、`.apbox`、`.sig`（仅豁免约定测试夹具路径）；**严禁禁用 `.pub`**，以允许 32B 只读离线验签公钥 `release-signing.pub` 入仓。
   - **原生文件临时行数棘轮**：`modules/nas-tls-client/ios/NasTlsClientModule.swift` 当前 `1587` 行（超 `1500` 全局上限），在 Phase 0 列入临时棘轮封顶 **`1587`**，待 Spike 0 拆出 `NasTlsFileDownloader.swift` 后降至 `<1,500` 并移出棘轮。
   - **RFC1918 私网 IP 与群晖域名分层拦截**：
     - 全仓存量扫描采用精确白名单豁免（豁免 `global.quickconnect.{to,cn}`、`cnc.quickconnect.cn`、`quickconnect.{to,cn}` 裸域、`my-nas`/`demo` 占位前缀及既有单测/UI 示例路径，避免破坏 `nima-model-policy.test.mts` 等现有断言）；
     - **新增行（`privacy.ts` / `pre-commit`）与 `nas-spk/**`** 实施严格拦截（仅豁免 `127.0.0.1`、`0.0.0.0` 及 RFC 5737 示例网段 `192.0.2.0/24`、`198.51.100.0/24`、`203.0.113.0/24`）。
   - **活码、自匹配防护与 SPK 条件断言**：
     - 补齐 `nas-session-sid`（修正 `_sid` 边界，见下条）；
     - `aph[12]://` 活码正则限定为 `aph[12]://[A-Za-z0-9+/=_-]{16,}`，不误伤裸前缀及 `<...>` 占位符；
     - 新正则关键字统一使用动态字符串拼接（如 `['quick', 'connect'].join('')`），防止扫描脚本与设计文档自匹配；
     - **`nas-spk/` 存在时**（`fs.existsSync` 条件触发）强制断言 `nas-spk/conf/privilege` 的 `defaults["run-as"] === "package"`（严禁 `"root"`），并拦截 `nas-spk/**` 内任何 `/var/log`、`syslog` 或 `smartctl` 调用。
   - **性能预算**：扩扫原生文件后须保持 `tests/arch-health.test.mts` 的全仓扫描 **`<500ms`** 断言。
2. **`packages/aptool/src/lib/collab/privacy.ts` 与 `scripts/git-hooks/pre-commit`**：
   - 修复现有 `\b_sid` 因下划线 `_` 属 `\w` 导致漏检 `foo_sid=` 形式的边界缺陷（改为 `(?:^|[^A-Za-z0-9])(?:[A-Za-z0-9]*_)?sid=` 或等价精准边界）；
   - 同步补齐 `.key` / `.keystore` / `.spk` / `.apbox` / `.sig` 违禁后缀（严禁禁 `.pub`）与新增行严拦规则。
3. **`LICENSE`**：保留 Expo 原版权行，增补本项目作者版权行。

### 5.2 运行时日志脱敏（`src/lib/diagnostics/logFormat.ts`）

- **`SENSITIVE_KEY_EXACT` 精确键名补充**：`sig`、`signature`、`outer_sig`、`inner_sig`、`privkey`、`pubkey`、`dek`、`k_d2s`、`k_s2d`、`pairing_salt`、`qr_payload`、`sas_code`（`spk_token` 与 `shared_secret` 已被既有后缀规则命中）。**严禁将 `sig` 或 `dek` 放入 `SENSITIVE_KEY_SUBSTRINGS`**，防止误伤 `signal`、`design`、`assign`、`significant`、`signed` 等正常业务键。
- **`aph[12]://` URI 清洗**：`summarizeUriForLog` 与 `redactUrlAndTextSecrets` 在处理 `magnet:` 的同一处特判 `/^aph[12]:\/\//i` 并清洗为 `aph[12]://[REDACTED]`（修复 `new URL('aph2://...')` 会将加密载荷作为 `hostname` 原文泄露的缺陷）。
- **群晖多级子域脱敏**：`maskLogIpOrHost` 识别 `*.direct.quickconnect.*`、`*.quickconnect.to` / `.cn`、`*.synology.me`、`*.diskstation.me`、`*.dscloud.biz`，对敏感 IP/中继前缀及 `<qcid>` ID 段调用 `maskAccountOrIdentifier` 掩码脱敏（保留顶级后缀用于排障）。

### 5.3 存储 SSOT 五文件完整联动与单测更新

| 文件 | 精确改动点与耦合说明 |
| :--- | :--- |
| `src/constants/storageKeys.ts` | `ASYNC_STORAGE_KEYS` 新增 `NAS_MAILBOX_CONFIG_V1`（存 `mailbox_share_name` 等非敏感配置）、`NAS_QUARANTINE_INDEX_V1`；`KEYCHAIN_SLOT_KEYS` 与 `KEYCHAIN_AUDIT_SLOT_DEFINITIONS` 新增 `NAS_MAILBOX_TRUST_ANCHOR_V1`（`maxRecommendedBytes: 2048, isBackupMirror: false`；设备私钥由 `modules/nas-mailbox-crypto` 独占存 `ThisDeviceOnly` 硬件包裹项，不入 JS 可读槽）。 |
| `src/lib/storage/storageKeyClassifiers.ts` | 在编译期穷尽表 `KNOWN_ASYNC_KEY_CLASSIFIERS` 补齐两键：`NAS_QUARANTINE_INDEX_V1` 归 `protected_drafts`、`canClearInL3: false`；`NAS_MAILBOX_CONFIG_V1` 强脱敏、`canClearInL3: false`。 |
| `src/lib/storage/storageTypes.ts` | `SandboxBucketId` 新增 `nas_mailbox_cache`。 |
| `src/lib/storage/storagePolicy.ts` | `createEmptyBucketReports()` 增 `nas_mailbox_cache`（`L1_safe`）；`classifySandboxTopEntry()` 在 `location === 'cache' && lower === 'nas-mailbox'` 返回 `'nas_mailbox_cache'`；同步控制行数不反弹。 |
| **`src/lib/storage/storageInspector.ts`** | 同步更新 `PROTECTED_KEYS_NEVER_DELETE`、`reclaimableL1Bytes` 与 `executeL1Cleanup`，确保 L1 清理能统计并回收 `nas-mailbox` 缓存且绝不误删 `NAS_QUARANTINE_INDEX_V1` 与 `NAS_MAILBOX_CONFIG_V1`。 |
| `tests/storage-policy-and-health.test.mts` | 更新硬编码计数断言（AsyncStorage `32 -> 34`、Keychain `8 -> 9`），并补充新键保护策略与 `nas_mailbox_cache` L1 清理单测。 |

---

## 6. 分阶段实施路线、S1–S11 验收基线与开源数据分界

### 6.1 分阶段实施顺序

1. **Phase 0（前置安全基建）**：先将第 5 节的静态隐私门禁、日志脱敏补丁与存储 SSOT 五文件联动作为独立 PR 合入，确保后续所有 Rust/Swift/Kotlin/C 代码在门禁下演进。
2. **Spike 0（100 张样本全链路底座闭环验收）**：搭建 Rust `apt-nasd` 最小骨架 + `packages/aptool` `ustar` `.spk` 打包器 + `modules/nas-mailbox-crypto` + `NasTlsClient.downloadToFileAsync`，在真机与真 NAS 上逐项跑通下表 **S1–S11** Go/No-Go 实测。
3. **Phase 1 → Phase 3 业务逐级交付**：
   - **Phase 1**：5.7 万张增量 GPS/EXIF 时空索引仓（`~1s` 直通 `photo-map-tour`；SSD 照片源走直扫轻量通道）+ 虚拟相册稀疏星级 `OP_PUBLISH_ALBUM_CACHE` 加密中转共享包；
   - **Phase 2**：双层 BLAKE3 原图精准查重报告 + 30 天按卷同卷两阶段事务型软删除隔离区；
   - **Phase 3**：`@eaDir` 闲时清晰度/曝光预计算（严格对齐 `ImageQualityAnalyzer` 口径）与轻量闭眼候选队列。

### 6.2 Spike 0 Go/No-Go 验收标准（S1–S11）

| 编号 | 验收项 | 关键判定条件 |
| :--- | :--- | :--- |
| **S1** | 自定义安装向导与 SSD 落盘核验 | 安装期可选定 `<ssd-vol>` 与默认共享名（`data-share` 自动创建/绑定）；`st_dev` → `/sys/block/*/queue/rotational` 准确识别 SSD/HDD（人工模拟或核验 `MAILBOX_ON_HDD` 告警路径生效）。 |
| **S2** | 方案 A 单向 Windows ACL 与探针 | `inbox/` 普通账号可传且已关回收站、`outbox/` 只读、`<admin_pair_dir>/` 普通账号拒访、`Photos` 精确子目录 `ro`；`ui/index.html` 实时探针绿灯/红灯判定与实际权限 100% 一致。 |
| **S3** | 跨卷零唤醒真休眠（含缓存与日志前提） | 确认关闭 DSM 硬盘休眠日志（消除 `HIBERNATION_DEBUG_REMINDER`）后，手机连续 `60 min` 每 `3 min` 轮询 `<ssd-vol>` `outbox/` + 发 `ping`，验证 `/proc/diskstats` 下 HDD 阵列 `ΔS == 0` 且物理停转（如目标 HDD 卷挂有 SSD 缓存须一并实测记录）；SSD 照片源可免排队轻量直扫。 |
| **S4** | 外部唤醒被动搭车与防自激冷却锁 | 外部唤醒 HDD 后 `90s` 硬切断点并落断点游标；进入 `max(25 min, configured_hibernation_timer + 5 min)` 自适应冷却锁且不自激重入。 |
| **S5** | 内存封顶与系统分区零写入 | `worker` 峰值 `VmRSS <= 48 MiB`（硬上限 `96 MiB`）、`VmSwap == 0`、`/var/log` 与 `syslog` 零写入。 |
| **S6** | `90s` `aph2://` 配对与双屏 6 位 SAS | 仅 `ui/index.html` 管理员探针绿灯后可发起；篡改公钥或 SAS 立即拒绝绑定。 |
| **S7** | 五类恶意信封毫秒熔断 | 软链接、`17 KiB` 超限包、伪造 `outer_sig_ed25519`、过期/重放 `seq`、超 `WindowLog=20` Zstd 炸弹全部在触达业务层前被拒绝。 |
| **S8** | 双层指纹抗 `~54 KB` 标星改写 | 同一 `44 MB` JPG 改星标引起体积变化后，`payload_blake3` 100% 恒等。 |
| **S9** | `seccomp-bpf` 内核兼容与禁杀自检 | `worker` 启动自检在目标 DSM 内核上正确拦截 `kill`/`tkill`/`tgkill`/`ptrace`/`execve`/`socket`，未列入的高版本系统调用统一返回 `ENOSYS`。 |
| **S10** | 外网蜂窝 Relay 带外控制闭环 | 蜂窝网络经 QuickConnect Relay 执行 `restart_worker`、`bump_auth_epoch` 与 `disarm` 并收到签名回执。 |
| **S11** | **非默认自定义共享名全链路联动** | 以非默认共享名（如 `custom-apt-box`）全新安装或绑定，验证 `install_uifile` → `data-share` → `postinst` → `aph2://` 动态下发 `mailbox_share_name` → 手机端零硬编码正常收发信箱包，且卸载重装不误删数据。 |

### 6.3 开源仓库与仓库外本地私有数据分界

| 归属位置 | 允许存放内容 | 严禁存放内容 |
| :--- | :--- | :--- |
| **本开源仓 `AndyPhoneTool`**（GitHub `PUBLIC` / MIT） | 通用架构设计、`.spk` 安装向导与源代码、测试夹具、32B 只读离线验签公钥 `release-signing.pub`、占位符路径（`<ssd-vol>` / `<hdd-vol>` / `<mailbox-share>`）。 | 任何真实局域网 IP、QuickConnect ID/域名、实际卷编号、个人机型配置、私钥/Token/密码、本机绝对个人路径。 |
| **仓库外本地私有目录 / 环境**（不入仓） | 本机工具链实测记录、个人 NAS 硬件/多卷拓扑、Phase/Spike 真机实测原始回执与离线签名私钥文件。 | 将明文私钥、密码、Token、2FA、设备序列号或 MAC 地址写入任何文档或日志。 |
