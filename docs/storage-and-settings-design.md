# 本地存储治理中心与全局设置中心设计

本文档记录 `AndyPhoneTool` 中 **本地存储与缓存治理中心（`/tools/storage-center`）** 与 **全局设置中心（`/settings`）** 的架构分层、契约类型、配额策略、同源同步机制、远程调试命令及隐私脱敏边界。所有模块路径、类型名、常量与行为均以仓库当前源码为准。

---

## 1. 本地存储与缓存治理中心（`/tools/storage-center`）

### 1.1 模块职责分工

| 模块路径 | 运行约束 | 核心职责 |
| --- | --- | --- |
| `src/lib/storage/storageTypes.ts` | 纯 TS，零 RN / `expo-*` 依赖 | 定义 `ImageCachePresetMb`、`StorageCachePolicyPrefs`、`SandboxBucketId`、`CleanupTierId`、`AsyncStorageKeyReport`、`KeychainSlotReport`、`StorageFindingCode`、`LocalStorageSnapshot`、`TieredCleanupPlan`、`StorageCleanupReceipt` 等共用契约类型 |
| `src/lib/storage/storagePolicy.ts` | 纯 TS，零 RN / `expo-*` 依赖（仅 `import type`） | 提供配额夹逼与预算拆分（`clampImageCacheMb`、`computeImageCacheByteBudgets`）、防双重落盘判定（`resolveImageViewCachePolicy`、`resolvePrefetchActionForLocalFile`）、沙盒顶层分类（`classifySandboxTopEntry`）、`AsyncStorage` 分类与脱敏摘要（`classifyAsyncStorageEntry`）、LRU 裁剪规划（`planDiskCachePruning`）、11 项健康诊断（`evaluateStorageHealthFindings`）与分级清理计划（`buildTieredCleanupPlans`） |
| `src/lib/storage/cacheGcScheduler.ts` | RN / Expo 运行时 | 非阻塞、fail-open 的后台图片缓存 GC 调度器（`scheduleBackgroundCacheGc`、`runBackgroundCacheGcNow`、`notifyCacheWrite`、`getCacheGcStatus`、`subscribeCacheGcStatus`）与活跃 URI/资产租约注册表（`acquireCacheLease`、`getActiveCacheLeaseKeys`），支持 single-flight 与合并请求并向 `logActionEvent` 上报 `storage.gc.*` 指标 |
| `src/lib/storage/storageInspector.ts` | RN / Expo 运行时 | 持久化与订阅缓存策略（`loadStorageCachePolicy`、`saveStorageCachePolicy`、`subscribeStorageCachePolicy`）；全量扫描沙盒（`Paths.cache`、Android 外部缓存 `NasTlsClient.getExternalCacheDirUri()`、`Paths.document`，最大深度 `6`）、`AsyncStorage` 与 8 个 `SecureStore` 槽位（`inspectLocalStorageSnapshot`）；执行双写镜像对齐（`reconcileStorageKeychainMirrors`）；执行 `prune_quota` / `face_cache_only` / `L1` / `L2` / `L3` 分级清理（`executeStorageCleanup`） |
| `src/app/tools/storage-center.tsx` | Modal 页面路由 | 呈现总览 KPI 与空间分布条、图片缓存配额切换（含自定义 MB 与后台自动裁剪开关）、异常健康发现卡片与一键修复、分层明细 Tab（沙盒分桶 / `AsyncStorage` / `Keychain`）及 L1–L3 分级清理交互；顶部 `ScreenHeader` 右侧提供跳转 `/settings` 与重新扫描快捷按钮 |

> **跨端兼容与安全边界**：`src/lib/storage/storageTypes.ts` 与 `src/lib/storage/storagePolicy.ts` 保持零运行时依赖，供 App 与 `node --test` 直接共用。`Web` 预览模式下不扫描原生沙盒目录，不持久化 `SecureStore` 钥匙串。

---

### 1.2 八大 `SandboxBucketId` 存储分桶与防双重落盘契约

`classifySandboxTopEntry(location, entryName, isDirectory)` 将 `cache` 与 `document` 根目录下顶层条目映射至 8 个 `SandboxBucketId` 分桶：

| `SandboxBucketId` | 显示名称 | `cleanability` | 典型目录 / 文件匹配规则 |
| --- | --- | --- | --- |
| `image_cache_tls` | NAS 加密图片缓存 | `L1_safe` | `nas-tls-cache` |
| `image_cache_engine` | 图片引擎磁盘缓存 | `L1_safe` | `com.hackemist.sdimagecache`、`image_manager_disk_cache`、`expoimage`、`com.bumptech.glide`、`sdimagecache*`（仅 `cache` 根目录） |
| `face_detect_cache` | 端侧验脸特征索引 | `L1_safe` | `cache` 根目录下的 `face-detect-cache`（默认上限 `1572864 B` / `1.5 MB`，命中后切图 `0ms` 免重算） |
| `temp_exports_picker` | 临时导出与选择器缓存 | `L1_safe` | `diag-exports`、`slingshot-exports`、`documentpicker`、`imagepicker`、`inbox`、`tmp`、`temp`、`exports` 及散落 `.tmp` / `.part` 文件 |
| `diag_logs` | 诊断日志与调试快照 | `L2_diag` | `app-logs`、`logs`（含 `state-snapshot.json`、`cmd-request.json`、`cmd-result.json` 调试桥接文件） |
| `system_runtime_cache` | 系统运行时缓存 | `readonly_system` | `com.apple.*`、`org.reactjs.*`、`io.expo.*`、`expo-*`、`fscacheddata`、`webkit`、`httpstorages`、`httpcache`、`okhttp`、`nsurlsessiond`、`splashboard`、`snapshots`、`code_cache`、`oat`、`rctasynclocalstorage_v1`、`cache.db*`、`profileinstalled`、`com.changzuozhen.andyphonetool*`、`com.andyphonetool*`、`*.sqlite*` |
| `app_documents` | 应用文档目录 | `inspect_manual` | `document` 根目录下未命中上述优先规则的所有条目 |
| `unknown_files` | 未归类沙盒残留 | `inspect_manual` | `cache` 根目录下未命中已知白名单的其余条目 |

#### 防双重落盘契约（Anti-Double-Disk-Cache）

为了防止已通过 `NasTlsClient` 自签名 HTTPS 通道落盘的图片再次被 `expo-image` / `SDImageCache` 拷贝为重复 `.img` 文件，统一由 `src/lib/storage/storagePolicy.ts` 中的两个纯函数约束：

1. **`resolveImageViewCachePolicy(uri)`**：
   - 当 `uri` 以 `file://` 开头且包含 `/nas-tls-cache/` 时，返回 `'memory'`，只允许进入内存缓存；
   - 其余 URI 返回 `'memory-disk'`。
2. **`resolvePrefetchActionForLocalFile(requestedPolicy)`**：
   - 调用方仅要求 `'disk'` 时返回 `'skip_already_on_disk'`，跳过重复落盘；
   - 调用方要求 `'memory-disk'` 时返回 `'memory_only'`，仅预热内存缓存。

扫描期间，位于 `image_cache_engine` 分桶内的 `.img` 文件会被标记为 `isDuplicateLocalImg`，`.tmp` / `.part` 文件会被标记为 `isOrphanTmp`；`planDiskCachePruning` 会先淘汰超时孤儿 `.tmp`（默认超过 `10 min`，`DEFAULT_ORPHAN_TMP_MAX_AGE_MS`）与未受保护的重复 `.img`，再按 `modifiedAt` 升序执行 LRU 淘汰至 `targetBytes`（上限的 `80%`）和 `maxFiles` 以内。

---

### 1.3 18 项受审计 `AsyncStorage` 键与 8 个 `Keychain` 槽位

#### 受审计 `AsyncStorage` 键清单（18 项）

`classifyAsyncStorageEntry(key, rawValue)` 对所有键执行 UTF-8 字节统计、JSON 结构健康检查与脱敏摘要生成（绝不在 `summaryText` 中输出主机名、IP、QuickConnect ID、账号、相册名、路径或原始值）：

| # | Key | 模块标签 | 分类 | L3 可清理 | 说明与脱敏摘要 |
| --- | --- | --- | --- | --- | --- |
| 1 | `andy_tool_photo_cull_local_pending_v2` | 相册整理 | `protected_drafts` | 否 | 本机待结算变更条数（L1–L3 强制保护） |
| 2 | `andy_tool_photo_cull_syno_pending_v2` | 相册整理 | `protected_drafts` | 否 | NAS 会话源数与待上云星标草稿条数（L1–L3 强制保护） |
| 3 | `andy_tool_photo_cull_local_reviewed_v2` | 相册整理 | `cull_history` | 是 | 本机相册已审记录条数（v2） |
| 4 | `andy_tool_photo_cull_reviewed_v1` | 相册整理 | `cull_history` | 是 | 旧版已审历史记录条数（v1） |
| 5 | `andy_tool_photo_cull_resume_bookmarks_v1` | 相册整理 | `cull_history` | 是 | 续审断点书签条数 |
| 6 | `andy_tool_photo_cull_recent_nas_scopes_v1` | 相册整理 | `cull_history` | 是 | 最近浏览 NAS 范围条数（已脱敏） |
| 7 | `andy_tool_photo_cull_prefs_v1` | 相册整理 | `preferences_config` | 否 | 手势模式、排序、自动上云开关与是否含 `lastSession` |
| 8 | `andy_tool_photo_cull_camera_presets_v1` | 相册整理 | `preferences_config` | 否 | 相机机型筛选预设数量 |
| 9 | `andy_tool_photo_cull_capsules_v1` | 相册整理 | `preferences_config` | 否 | 快捷筛选胶囊数量 |
| 10 | `andyphonetool.photo_cull.pin_exif_hud.v1` | 相册整理 | `preferences_config` | 否 | EXIF 悬浮信息常驻开关（仅接受 `'1'` / `'0'` / `null`） |
| 11 | `andyphonetool.photo_cull.face_guide_seen.v1` | 相册整理 | `preferences_config` | 否 | 追脸手势引导已读标记（仅接受 `'1'` / `'0'` / `null`） |
| 12 | `andy_nas_server_config_v1` | NAS 连接 | `preferences_config` | 否 | 连接模式、协议、空间与账号是否已配置（L1–L3 强制保护） |
| 13 | `andyphonetool:debug-pill:v1` | 系统调试 | `preferences_config` | 否 | 调试悬浮球开关与配置项数量 |
| 14 | `andyphonetool:tool-hub-prefs:v1` | 首页与网速 | `preferences_config` | 否 | 工具首页布局与置顶偏好项数量 |
| 15 | `andy_net_speed_overlay_prefs_v1` | 首页与网速 | `preferences_config` | 否 | 网速悬浮窗显示配置项数量 |
| 16 | `andy_tool_storage_cache_policy_v1` | 本地存储 | `preferences_config` | 否 | 图片缓存上限（MB）与后台自动裁剪开关（L1–L3 强制保护） |
| 17 | `andy_sync_device_identity_v1` | 相册整理 | `preferences_config` | 否 | 跨设备同步本机标识（随机 `deviceId` 与型号标签，不含敏感凭据） |
| 18 | `andyphonetool.photo_cull.deck_display_v1` | 相册整理 | `preferences_config` | 否 | 本机审片显示与布局配置（预设、图片填充、画布宽度、黑边浮标叠入与工具栏显隐项，L1–L3 强制保护） |

> 未命中上述 18 项清单的其余键归入 `unknown_residue`（未归类键值残留），仅展示字节数与 JSON 健康状态，支持在 `L3` 中按需勾选清理。

#### `Keychain` 槽位审计（8 项）

`src/lib/storage/storageInspector.ts` 中 `KEYCHAIN_AUDIT_SLOTS` 审计 8 个 `expo-secure-store` 槽位，均设定 `maxRecommendedBytes: 2048`（2 KB 建议上限）：

| # | `slotKey` | 标题 | `isBackupMirror` | 镜像一致性检查 |
| --- | --- | --- | --- | --- |
| 1 | `andy_nas_password_v1` | NAS 登录密码 | 否 | `not_applicable` |
| 2 | `andy_nas_foto_sid_v1` | Photos 会话令牌 | 否 | `not_applicable` |
| 3 | `andy_nas_ds_sid_v1` | DownloadStation 会话令牌 | 否 | `not_applicable` |
| 4 | `andy_nas_fs_sid_v1` | FileStation 会话令牌 | 否 | `not_applicable` |
| 5 | `andy_nas_trusted_certs_v1` | HTTPS 固定证书指纹 | 否 | `not_applicable` |
| 6 | `andy_nas_device_tokens_v1` | 2FA 可信设备令牌 | 否 | `not_applicable` |
| 7 | `andy_nas_server_config_backup_v1` | NAS 连接配置镜像备份 | 是 | `evaluateNasMirrorStatus`（比对规范化后的 `scheme`/`host`/`port`/`account`/`connectionMode`/`quickConnectId` 签名） |
| 8 | `andy_photo_cull_context_backup_v1` | 相册整理上下文紧凑备份 | 是 | `evaluateCullContextMirrorStatus`（比对主存储 `lastSession` 与书签/范围/预设和紧凑备份的同步状态） |

- **2 KB 预警阈值**：`KEYCHAIN_BACKUP_WARN_THRESHOLD_BYTES = 1800`。当 `slot.present` 为真且 `slot.bytes >= Math.min(1800, Math.round(slot.maxRecommendedBytes * 0.9))`（对 `2048 B` 槽位即 `>= 1800 B`）时，触发 `KEYCHAIN_SLOT_NEAR_2KB` 告警，提示单条值逼近系统 Keychain/SecureStore 约 `2 KB` 上限。
- **双写自愈与对齐（`reconcileStorageKeychainMirrors`）**：
  1. NAS 连接配置：读取主存储 `andy_nas_server_config_v1` 与镜像 `andy_nas_server_config_backup_v1`，调用 `loadNasConfig()` 触发 `resolveSelfHealingNasConfig`；若此前状态非 `synced` 或任意一侧为空但配置非空，则经 `saveNasConfig(cfg)` 补齐双写。
  2. 相册整理上下文：读取 `hydratePhotoCullStorage(AsyncStorage)` 与 `COMPACT_CULL_CONTEXT_BACKUP_V1_KEY`（`andy_photo_cull_context_backup_v1`），调用 `mergeHydratedWithCompactBackup`；若从镜像恢复，则回写主 `AsyncStorage`（偏好、相机预设、最近范围、续审书签），并在存在上下文时以 `SecureStore.AFTER_FIRST_UNLOCK` 重新生成紧凑 JSON 写入镜像。

---

### 1.4 11 项 `StorageFindingCode` 健康诊断与分级清理

#### 11 项健康诊断规则

`evaluateStorageHealthFindings` 按 `danger` -> `warn` -> `info` 排序输出问题，同时收集 `verifiedContracts` 记录通过项：

| `StorageFindingCode` | 级别 | 触发条件 | 推荐修复动作（`recommendedAction`） |
| --- | --- | --- | --- |
| `IMAGE_CACHE_OVER_LIMIT` | `danger` | 图片缓存总字节 `> maxTotalBytes` | `prune_quota`（裁剪至上限 80%） |
| `IMAGE_CACHE_NEAR_LIMIT` | `warn` | 图片缓存总字节 `>= targetPruneBytes`（上限 80%）且未超限 | `prune_quota`（提前裁剪缓存） |
| `IMAGE_CACHE_ORPHAN_OR_DUPLICATE` | `warn` | 图片缓存桶存在孤儿 `.tmp` 或重复 `.img` | `prune_quota`（清理异常与重复缓存） |
| `FACE_CACHE_CORRUPT_OR_OVERSIZED` | `warn` | 验脸索引损坏、有残留 `.tmp` 或超出 `maxBytes`（默认 `1572864 B`） | `clear_face_cache`（重建验脸索引缓存） |
| `UNSYNCED_CULL_DRAFTS` | `warn` | `unsyncedDraftCount > 0` | `open_photo_cull`（前往相册整理同步） |
| `KEYCHAIN_BACKUP_DRIFT` | `warn` | 镜像槽位处于 `missing_mirror` 或 `primary_missing` | `reconcile_backups`（一键对齐双写备份） |
| `KEYCHAIN_SLOT_NEAR_2KB` | `warn` | 任一槽位字节数 `>= 1800 B`（对 `2048 B` 建议上限） | 无（提示控制单槽位体积） |
| `TEMP_EXPORT_ACCUMULATION` | `info` / `warn` | `temp_exports_picker` `>= 10 MB` 或 `>= 20` 个文件；`>= 30 MB` 升为 `warn` | `clean_l1`（执行 L1 安全清理） |
| `ASYNC_STORAGE_CORRUPT_JSON` | `danger` | 任一 `AsyncStorage` 键 `parseHealthy === false` | 无（避免盲目清空，暴露模块与键名） |
| `UNKNOWN_STORAGE_RESIDUE` | `info` | `unknown_files` 非空或存在 `unknown_residue` 键值 | 无（引导人工核查或 L3 按需清理） |
| `DEVICE_DISK_LOW` | `warn` / `danger` | 设备可用空间 `< 3 GB` 或占比 `< 10%` 为 `warn`；`< 1 GB` 或占比 `< 5%` 为 `danger` | `apply_compact_64mb`（切换 64 MB 紧凑配额） |

#### 分级清理与硬锁定保护（`CleanupTierId`）

| 清理档位 | 风险等级 / 确认 | 清理范围 | 保留 / 硬锁定范围 |
| --- | --- | --- | --- |
| `prune_quota` | 安全 / 无需确认 | 孤儿 `.tmp`、重复 `.img`、超额最旧图片缓存（LRU 至上限 `80%`），并维护过期/超限验脸索引及清理验脸桶残留 `.tmp` | 热缓存、配额内验脸索引、诊断日志、已审历史与全部核心数据 |
| `face_cache_only` | 安全 / 无需确认 | 原子清空内存与磁盘 `face-detect-cache` 索引 | 全部图片缓存、日志、草稿与配置 |
| `L1` | 安全 / 无需确认 | `nas-tls-cache`、`expo-image` 内存与磁盘缓存（含引擎目录兜底）、`face-detect-cache`、临时导出目录及 `cache` 顶层散落 `.tmp`/`.part` | 诊断日志、调试快照、已审历史与全部核心数据 |
| `L2` | 中度 / 需确认 | `L1` 全部内容 + `app-logs` 运行日志 + 调试桥接文件（`state-snapshot.json`、`cmd-request.json`、`cmd-result.json`） | 已审历史、续审断点与全部核心数据 |
| `L3` | 破坏性 / 需确认且须勾选至少一项 | `L2` 全部内容 + 按 `L3CleanupSelection` 可选清空：本机已审历史（v1/v2）、续审断点与最近 NAS 范围（同步清空 Keychain 紧凑备份对应字段但保留偏好与相机预设）、未归类键值残留 | 始终硬锁定保护 `PROTECTED_KEYS_NEVER_DELETE` 集合 |

**硬锁定集合 `PROTECTED_KEYS_NEVER_DELETE`**（`executeStorageCleanup` 二次防线，L1–L3 均不可删除）：
- `andy_tool_photo_cull_local_pending_v2`（本机未同步审片草稿）
- `andy_tool_photo_cull_syno_pending_v2`（NAS 未上云星标草稿）
- `andy_nas_server_config_v1`（NAS 服务器连接配置）
- `andy_tool_photo_cull_prefs_v1`（相册整理偏好与 `lastSession` 上下文）
- `andy_tool_storage_cache_policy_v1`（当前存储缓存配额策略）

---

### 1.5 原生后台 Utility 队列 LRU GC、活跃租约与非阻塞触发矩阵

为避免大容量看图/审片场景下在前台触发全盘同步扫删卡顿或误删 Vision 正在读取的图片，图片缓存回收统一由原生模块 `modules/nas-tls-client` 与 `src/lib/storage/cacheGcScheduler.ts` 协作执行：

1. **原生后台 Utility 队列与系统后台保活（`pruneImageCachesBackgroundAsync`）**
   - **iOS**：在独立的串行 utility 队列 `com.andyphonetool.nas.cachegc`（`qos: .utility`）执行；当 `useBackgroundTask !== false` 时，通过 `UIApplication.shared.beginBackgroundTask(withName: "AndyPhoneTool.CacheGC")` 申请系统后台时间窗口（主线程安全配对 `endBackgroundTask` 并保证仅调用一次），到期回调原子置位 `cancelled = true` 安全中止循环。
   - **Android**：在独立单线程执行器（`Process.THREAD_PRIORITY_BACKGROUND`、`Thread.MIN_PRIORITY`）执行，以 `AtomicBoolean` 守卫 single-flight；若已有回收任务在跑，立即返回 `skipped: true, reason: 'already_running'`（合并重试由 JS 调度器负责）。
   - **真 LRU 访问续期**：`downloadToCacheAsync` 命中已有 `.img` 缓存（`size > 0`）且修改时间早于 `300s` 时，节流 best-effort 更新 `mtime` 至当前时间，不阻塞读取。
   - **统一 5 桶与扫描深度 `6`**：`storagePolicy.ts`、`storageInspector.ts`、`imageCacheManager.ts` 与原生两端统一覆盖 `nas-tls-cache`、`com.hackemist.SDImageCache`、`image_manager_disk_cache`、`ExpoImage`、`com.bumptech.glide` 五个目录，`IMAGE_CACHE_MAX_SCAN_DEPTH = 6`。
   - **优雅降级**：Web 端或尚未包含 `pruneImageCachesBackgroundAsync` 的旧包自动退回至注册的 JS fallback pruner，不抛错、不崩溃。

2. **删除优先级与 `maxTotalFiles` 缩放**
   - 先删除 `nas-tls-cache` 中超过 `orphanTmpMinAgeMs`（原生默认 `5 min`）且未受保护的孤儿 `.tmp`/`.part`；
   - 仅当 `force`、总字节 `> softLimitBytes` 或文件数 `> softLimitFiles` 时，跳过受保护文件与 `minDeleteAgeMs`（默认 `60s`）内新写入文件，按 `mtime` 从旧到新 LRU 回收至 `targetBytes`（`80%`）与 `targetFiles`（`80%`）以内；
   - `computeImageCacheByteBudgets` 将文件上限缩放为 `Math.max(1200, Math.round(clampedMb * 3))`（如 `32 MB -> 1200`、`512 MB -> 1536`、`2048 MB -> 6144`），避免单图双文件（缩略图 + 预览图）在大相册场景下过早抖动裁剪。

3. **活跃 URI/资产租约保护（Active Vision Lease Registry）**
   - `createCacheLeaseRegistry`（`storagePolicy.ts`）与 `acquireCacheLease(key, ttlMs = 30_000)`（`cacheGcScheduler.ts`）实现纯内存引用计数 + 安全 TTL 自动过期；
   - 每次后台 GC 自动将全部未过期租约注入 `protectedKeys` / `protectedUris`；
   - `src/app/tools/photo-cull.tsx` 的 `runAssetFaceDetection` 在调用 `VisionFaceDetector.detectFacesAsync`（含粗检缩略图与高清图）前申请 `localFileUri` 与 `asset.id` 双租约，并在 `finally` 中成对释放，杜绝验脸前文件被后台 GC 删除。

4. **fail-open 非阻塞触发矩阵与遥测事件**

   | 触发原因（`reason`） | 入口 | 行为与冷却策略 |
   | --- | --- | --- |
   | `write_threshold` | `notifyCacheWrite(approxBytes)`（`imageCacheManager.ts`） | 每累计 `40` 次写入或 `32 MB` 写入量触发；前台经 `requestIdleCallback`（`350 ms` 降级让帧）延后调度 |
   | `foreground_watermark` | `maybePruneDiskCache`（`imageCacheManager.ts`） | 全 5 桶非阻塞检查；受 `25_000 ms` 冷却节流保护 |
   | `foreground_idle` | `src/app/tools/photo-cull.tsx` | 退出 `deck -> home` 或进入 `review` 视图时异步回收重度审片缓存 |
   | `policy_update` | `src/app/settings.tsx`、`src/app/tools/storage-center.tsx` | 调整配额或开启后台自动裁剪时 fire-and-forget 调度（`useBackgroundTask: true`），绕过冷却，保存提示即时返回 |
   | `app_background` | `src/app/_layout.tsx` | `AppState === 'background'` 且 `autoEnforceOnBackground` 为真时触发（`useBackgroundTask: true`），绕过冷却 |
   | `manual` | `src/app/tools/storage-center.tsx` | 显式「仅裁剪超额/异常缓存」按钮调用 `runBackgroundCacheGcNow('manual', { force: true })`，完成后刷新统计 |

   - **UI 非阻塞状态**：`storage-center.tsx` 订阅 `subscribeCacheGcStatus`，运行中展示「后台清理中…」，字节或文件临时超限时展示「超额 · 待后台回收」（明确提示正常使用不受影响），并在 `running` 由 `true -> false` 时静默刷新快照；同时在总览卡片与配额卡片并列展示 `totalFiles / maxTotalFiles`。
   - **日志事件**：每次执行通过 `logActionEvent` 上报 `storage.gc.done`、`storage.gc.skip` 或 `storage.gc.fail`，仅含脱敏计数与耗时（`reason`、`deletedCount`、`freedBytes`、`remainingBytes`、`remainingFiles`、`cancelled`、`durationMs`），不含任何本机路径、IP、域名或图片 URL。

---

## 2. 全局设置中心（`/settings`）与图片缓存五档限额

> **架构演进说明**：`src/app/settings.tsx` 已从单文件（3540 行）重构为「脑图式中心辐射总览 + 搜索 + 6 大独立子路由页（`account` / `cull` / `storage` / `monitor` / `appearance` / `diagnostics`）」（539 行），并同步移除了 `modal` 展示模式以避免与 `/tools/net-speed` 相互 `router.push` 产生路由环路。详见 [perf-hud-and-settings-map.md](./perf-hud-and-settings-map.md)。

### 2.1 模块职责分工

| 模块路径 | 运行约束 | 核心职责 |
| --- | --- | --- |
| `src/lib/settings/settingsModel.ts` | 纯 TS，零 RN / `expo-*` 依赖（仅 `import type`） | 定义五档预设 `STORAGE_QUOTA_PRESET_OPTIONS`、自定义输入校验 `parseCustomQuotaMbInput`、使用率状态档位 `computeQuotaUsageTone`、NAS 强脱敏摘要 `buildMaskedNasStatusSummary`、相册偏好安全合并 `mergePhotoCullPrefsPatch` 与首页快捷搜索匹配 `matchesSettingsQuickJumpQuery` |
| `src/lib/settings/settingsSync.ts` | RN / Expo 运行时 | 维护全局设置中心与相册整理页的偏好同步总线（`loadGlobalPhotoCullUiPrefs`、`patchGlobalPhotoCullPrefs`、`loadDeckDisplayConfig`、`saveDeckDisplayConfig`、`subscribeDeckDisplayConfig`、`setGlobalPinnedExifHud`、`resetGlobalPhotoCullGestureGuide`、`subscribeGlobalPhotoCullUiPrefs`），修改偏好时同步更新 `COMPACT_CULL_CONTEXT_BACKUP_V1_KEY`（严格保留书签、最近范围、相机预设与 `lastSession`），并保证 `showExifHud` 与 `pin_exif_hud` 双向同源同步 |
| `src/app/settings.tsx` | Modal 页面路由 | 顶部横向分类筛选胶囊（全部 / 存储限额 / 群晖 NAS / 相册整理 / 网速浮窗 / 调试诊断 / 工作台）与 6 大设置分区；订阅 5 条跨页面状态总线并处理 Web/Native 双态确认弹窗 |

---

### 2.2 入口 UX 架构

全局设置中心采用**不破坏沉浸式无 TabBar 工作台**的入口布局：

- **保持隐藏 TabBar 与工具总数不变**：`src/app/(tabs)/_layout.tsx` 保持 `tabBarStyle: { display: 'none' }` 未改动；`src/constants/tools.ts` 中 `TOOLS` 工具总数保持 `7` 个（`camera-flash`、`photo-cull`、`nas-download`、`device-info`、`net-speed`、`storage-center`、`slingshot-lab`），设置页作为独立 Modal 路由（`src/app/_layout.tsx` 注册 `name="settings"`）挂载，不占工具卡片槽位。
- **首页 Hero 常驻 `设置` 胶囊**（`src/app/(tabs)/index.tsx`）：
  - 窄屏（`!layout.isWide`）：位于标题行右侧 `settingsPill`；
  - 宽屏（`layout.isWide`）：位于搜索栏右侧 `settingsPillWide`。
- **首页搜索快捷直达横幅**（`src/app/(tabs)/index.tsx`）：当搜索词命中 `matchesSettingsQuickJumpQuery`（关键词：`设置`、`全局设置`、`配额`、`限额`、`缓存`、`settings`、`setting`、`quota`、`preferences`、`prefs`）时，在结果顶部渲染「前往全局设置中心」横幅。
- **子工具 `ScreenHeader` 右侧设置快捷图标**：
  - `src/app/tools/device-info.tsx`
  - `src/app/tools/nas-download.tsx`
  - `src/app/tools/net-speed.tsx`
  - `src/app/tools/photo-cull.tsx`
  - `src/app/tools/storage-center.tsx`
- **全局悬浮调试抽屉直达**：`src/components/diagnostics/FloatingDebugOverlay.tsx` 抽屉头部提供「全局设置」按钮，点击后关闭抽屉并跳转 `/settings`。

---

### 2.3 图片缓存五档限额与治理中心职责切分

#### 五档预设与默认策略

- **默认值**：`DEFAULT_STORAGE_CACHE_POLICY.maxImageCacheMb = 512`，`autoEnforceOnBackground = true`（`src/lib/storage/storagePolicy.ts`）。
- **五档预设**（`IMAGE_CACHE_PRESETS_MB` 与 `STORAGE_QUOTA_PRESET_OPTIONS`）：

| 预设值 | 显示标签 | 定位标签 | 预算拆分规则（`computeImageCacheByteBudgets`） |
| --- | --- | --- | --- |
| `128` | `128 MB` | 省空间 | `targetPruneBytes = 80%`、`iosExpoImageMaxDiskBytes = 45%`、`tlsCacheSoftMaxBytes = 55%`、`maxTotalFiles = Math.max(1200, Math.round(clampedMb * 3))` |
| `256` | `256 MB` | 均衡 | 同上（按比例实时计算） |
| `512` | `512 MB` | 默认推荐 | 同上（默认推荐档位） |
| `1024` | `1 GB` | 大相册 | 同上 |
| `2048` | `2 GB` | 连拍极速 | 同上 |

- **自定义 MB 输入**：允许 `32–2048 MB`（`MIN_IMAGE_CACHE_MB = 32`、`MAX_IMAGE_CACHE_MB = 2048`），`parseCustomQuotaMbInput` 校验纯正整数并将越界值夹逼修正并提示 `wasClamped`。
- **下调限额后台非阻塞回收**：在 `/settings`（`applyQuotaMb`）或 `/tools/storage-center`（`handleApplyQuotaMb`）应用新限额后立即保存并确认，同时 fire-and-forget 调用 `scheduleBackgroundCacheGc('policy_update', { useBackgroundTask: true })` 在后台低优先级队列回收超额部分；`/tools/storage-center` 的显式手动裁剪按钮通过 `runBackgroundCacheGcNow('manual', { force: true })` 执行并刷新快照。
- **切入后台自动裁剪开关**：`src/app/_layout.tsx` 监听 `AppState` 变化；进入 `background` 时检查 `getCachedStorageCachePolicy().autoEnforceOnBackground`，为 `true` 时 fire-and-forget 调用 `scheduleBackgroundCacheGc('app_background', { useBackgroundTask: true })`。
- **使用率状态档位**（`computeQuotaUsageTone`）：`< 80%` 为 `normal`，`80%–100%` 为 `warn`，`> 100%` 为 `danger`。

#### `/settings` 与 `/tools/storage-center` 的职责边界

| 维度 | 全局设置中心（`/settings`） | 本地存储治理中心（`/tools/storage-center`） |
| --- | --- | --- |
| 定位 | 高频开关与五档图片缓存配额入口（秒开轻量测量 `measureQuickImageCacheUsage`） | 全量审计、异常诊断与深度清理工作台（全盘沙盒/键值/钥匙串扫描 `inspectLocalStorageSnapshot`） |
| 缓存配额 | 支持五档预设、自定义 `32–2048 MB`、后台自动裁剪开关、下调即时裁剪与「立即按限额裁剪缓存」 | 共享同一策略源与即时裁剪逻辑，并支持在设备空间告急时一键应用 `64 MB` 紧凑配额（`apply_compact_64mb`） |
| 审计与清理 | 不展开 8 分桶 / 18 键 / 8 槽位明细，不提供 L2/L3 破坏性清理，底部直跳 `/tools/storage-center` | 提供 8 分桶、18 键、8 槽位透明视图、11 项健康发现、双写镜像对齐与 L1–L3 分级清理 |

---

### 2.4 六大领域双向同源同步矩阵

所有跨页面配置均通过**单一持久化源 + 内存 Pub/Sub 订阅总线**实时同步：

| 领域 | 持久化源 / 密钥 | 订阅与同步总线 | 关联页面 / 模块 | 关键行为与约束 |
| --- | --- | --- | --- | --- |
| **1. 存储配额** | `andy_tool_storage_cache_policy_v1` | `subscribeStorageCachePolicy`（`src/lib/storage/storageInspector.ts`） | `/settings`、`/tools/storage-center`、`device-info`、`photo-cull`、`src/app/_layout.tsx` | 变更即更新内存配额与 iOS `Image.configureCache` 磁盘上限（`configureCullImageCaches`） |
| **2. 群晖 NAS 共享凭据与双会话** | `andy_nas_server_config_v1` + 5 个凭据/镜像 Keychain 槽位 | `subscribeNasAuthChanges`（`src/lib/synology/nasKeychain.ts`） | `/settings`、`nas-download`、`photo-cull` | `logoutAllSynologySessions` 顺序注销 `Foto` 与 `DownloadStation` 会话令牌并清理图片缓存（可选 `clearDeviceTrust` 清除免 2FA 设备信任，保留服务器配置与已保存密码）；`clearAllPinnedCertFingerprints` 清除已固定的 HTTPS 证书指纹 |
| **3. 相册整理默认偏好与审片布局** | `andy_tool_photo_cull_prefs_v1`、`andyphonetool.photo_cull.deck_display_v1`、`andyphonetool.photo_cull.pin_exif_hud.v1`、`andyphonetool.photo_cull.face_guide_seen.v1` + `andy_photo_cull_context_backup_v1` | `subscribeGlobalPhotoCullUiPrefs` / `subscribeDeckDisplayConfig`（`src/lib/settings/settingsSync.ts`） | `/settings`、`photo-cull` | 通过 `mergePhotoCullPrefsPatch` 安全合并 `gestureMode` / `sortOrder` / `autoSyncNasRatings` / `nasSpace`，**严格保留 `existing.lastSession` 与 `existing.activePresetId`**；同步刷新 Keychain 紧凑备份；`deck_display_v1` 为本机显示布局配置（默认折叠二级菜单），`saveDeckDisplayConfig` 与 `setGlobalPinnedExifHud` 双向同步 `showExifHud` / `pin_exif_hud`；支持重置追脸手势引导 |
| **4. 网速悬浮窗** | `andy_net_speed_overlay_prefs_v1` | `subscribeOverlayPrefs`（`src/lib/netSpeedOverlay.ts`） | `/settings`、`net-speed` | `updateOverlayPrefs` 在悬浮窗运行中实时调用 `NetSpeedOverlay.updateConfig(patch)` 热更新形态（`sparkline`/`compact`/`minimal`）、单位（`byte`/`bit`）、采样周期（`500`/`1000`/`2000 ms`）等 |
| **5. 调试悬浮球与脱敏日志** | `andyphonetool:debug-pill:v1` | `useFloatingDebugPreferences` / `updateFloatingDebugPreferences` / `requestOpenFloatingDebugDrawer`（`src/lib/diagnostics/debugPreferences.ts`） | `/settings`、`FloatingDebugOverlay` | 控制悬浮球显示与贴边侧（`left`/`right`）、一键唤醒调试抽屉、复制脱敏诊断报告（`copyDiagnosticReportToClipboard`）或导出运行日志（`exportDiagnosticLogFile`） |
| **6. 工具工作台与构建溯源** | `andyphonetool:tool-hub-prefs:v1` + 只读构建信息 | `subscribeToolHubPreferences`（`src/lib/tools/toolPreferences.ts`） | `/settings`、`src/app/(tabs)/index.tsx` | 支持清空最近使用（`clearRecentToolIds`）、重置置顶（`clearPinnedToolIds`）并即时回映首页；展示 `getRuntimeBuildProvenance()` 的 `variant`、`commitShort`、`builtAt`、`branchLabel` 与版本/构建号 |

#### `相册整理` 可折叠二级菜单：`审片显示与布局`

为了在不拉长全局设置页主视图的前提下提供完整的审片画布定制能力，`/settings` 的 `相册整理` 分区内嵌入了默认折叠的 `审片显示与布局` 子卡片（`deck_display_v1`，经 `settingsSync.ts` 的 `loadDeckDisplayConfig` / `saveDeckDisplayConfig` / `subscribeDeckDisplayConfig` 与审片台 `DeckDisplaySheet` 实时双向同步）：

- **收起态（默认）**：仅显示精简摘要（`formatDeckDisplaySummary`）、`展开细项` / `收起细项` 切换按钮与三枚预设胶囊（`沉浸看图` / `均衡审片` / `专业全显`；偏离内置预设时显示 `自定义` 角标）。
- **展开态细项**：
  - **三档图片填充（`imageFit`）**：`完整原图`（`contain`）、`铺满裁切`（`cover`）、`同向自动`（`smart`，仅在同向且按 `cover` 裁切损失 `<= 18%` 时自动铺满，追脸验焦等场景强制回退 `contain`）。
  - **画布宽度（`stageWidthMode`）**：`贴边全宽`（`full`）或 `居中画框`（`framed`）。
  - **黑边浮标叠入（`floatOverlaysInStage`）**：控制留边看图时是否将操作浮标半透明叠入画布黑边区域，以释放更大画面空间。
  - **工具栏与信息层开关**：顶栏精简度（`精简` / `完整`）、邻近胶片条（`始终` / `仅连拍` / `隐藏`）、底部操作栏（`完整图文` / `紧凑图标` / `纯手势`），以及文件信息行、人脸闭眼浮标、画布角标、接续横幅、跨端同步提示与默认展开相册快捷坞开关；`showExifHud` 直接复用分区内既有「常驻顶部 EXIF 参数条」开关，避免重复控件。

---

### 2.5 远程调试桥接命令与隐私脱敏规则

#### 已注册存储与设置桥接命令（`src/lib/diagnostics/debugBridgeRuntime.ts`）

> **说明**：清理指令按安全等级拆分注册，未合并为单一 `storage.clean` 命令，以便远程调试侧显式区分风险级别。

| 命令名 | 分组 | `dangerous` | 行为与返回值 |
| --- | --- | --- | --- |
| `settings.summary` | `storage` | 否 | 只读返回脱敏后的 `storagePolicy`、`nasSummary`（经 `buildMaskedNasStatusSummary` 生成）、`photoCullUiPrefs`、`overlayPrefs`、`debugPillPrefs`、`toolHubCounts` |
| `storage.inspect` | `storage` | 否 | 执行 `inspectLocalStorageSnapshot()`，返回完整脱敏 `LocalStorageSnapshot` 并记录 `debug.storage.inspect` 事件 |
| `storage.enforce_quota` | `storage` | 否 | 执行 `enforceImageCacheQuota()`，按配额清理孤立临时文件、重复图缓存并 LRU 裁剪 |
| `storage.clean_l1` | `storage` | 否 | 执行 `executeStorageCleanup({ tier: 'L1' })`，返回 `StorageCleanupReceipt` |
| `storage.clean_l2` | `storage` | **是** | 执行 `executeStorageCleanup({ tier: 'L2' })`，清理 L1 缓存及运行日志与桥接快照 |
| `storage.clear_face_cache` | `cache` | 否 | 执行 `executeStorageCleanup({ tier: 'face_cache_only' })`，原子清空端侧验脸索引 |

此外，`appDebugRegistry` 注册了只读快照源 `'storage'`，每次采集均导出 `policy`、`quickCacheUsage` 与 `faceCache` 摘要。

#### 强隐私与脱敏规则

1. **NAS 状态强脱敏（`buildMaskedNasStatusSummary`）**：
   - 仅返回布尔状态与语义标签（`configured`、`modeLabel`、`activeSessionCount`、`fotoStatusLabel`、`downloadStationStatusLabel`、`deviceTrustLabel`、`certStatusLabel`）；
   - `resolvedRoute` 仅映射为安全枚举文案（`lan_smartdns` -> `局域网 SmartDNS`、`lan_ip` -> `局域网直连`、`wan_direct` -> `公网直连`、`relay` -> `中继穿透`）；
   - 账号经 `maskAccountForDisplay` 掩码（长度 `<= 2` 为 `X***`，`<= 5` 为 `X***Y`，更长为 `XX***YY`）；
   - **绝不输出**原始 IP、主机名、端口、QuickConnect ID、密码、`_sid` 或 OTP。
2. **键值审计脱敏（`classifyAsyncStorageEntry`）**：所有 `summaryText` 仅汇总枚举模式、布尔开关与条数/字节数，不回显原始配置值。
3. **桥接载荷脱敏（`sanitizeBridgeValue`）**：`appDebugRegistry` 统一通过 `redactLogMeta` 清洗所有快照与动作返回值。
4. **日志与快照零凭据**：`storageInspector.ts` 仅读取 `SecureStore` 值存在性与 UTF-8 字节长度（除镜像一致性比对在内存中完成外），绝不将明文写入快照、回执或日志。

---

## 3. 跨设备扫码同步（`/settings` 与 `photo-cull` 共享）

为了在多台设备（如 iPhone 与 iPad，含跨 iOS / Android）间零中转同步 NAS 配置、相机审片预设、NAS 续审书签与全局/浮窗偏好，全局设置页顶部提供「跨设备扫码同步」卡片（在「全部」「群晖 NAS」「工作台」筛选下可见），包含「分享配置到新设备」与「扫码接收配置」两个入口。

### 3.1 模块分工

| 模块路径 | 运行约束 | 核心职责 |
| --- | --- | --- |
| `modules/lan-handoff` | 本地 Expo 原生模块（iOS Swift / Android Kotlin） | 实现 L2 局域网免密直传（TCP 一次性密文通道）与 L1 离线口令单码加解密；两端协议与密文格式字节级互通 |
| `src/lib/handoff/qrEncoder.ts` | 纯 TS，零 RN / 外部依赖 | 标准 ISO/IEC 18004 QR 编码器（UTF-8 Byte 模式、ECC `L`/`M`、版本 `1..20` 自动选型、GF(256) RS 纠错、BCH 格式/版本校验与 8 掩码惩罚优选） |
| `src/lib/handoff/handoffBundle.ts` | 纯 TS，零 RN / Expo 依赖 | 定义 `DeviceHandoffBundleV1` 协议；提供脱敏打包（`buildSanitizedHandoffBundle`）与幂等合并（`mergeImportedHandoffBundle`） |
| `src/lib/handoff/handoffRuntime.ts` | RN / Expo 运行时 | 采集并持久化本机配置，调用 `exportNasCredentialsForHandoff` / `importNasCredentialsFromHandoff`，同步刷新 `netSpeedOverlay` / `toolPreferences` / `pin_exif_hud` 等订阅总线 |
| `src/components/handoff/QrCodeMatrix.tsx` | RN 组件 | 固定 4 模块白底静区与整数像素边长，按行游程合并深色模块绘制高对比度二维码（零 WebView） |
| `src/components/handoff/DeviceHandoffModal.tsx` | RN Modal（响应式 `maxWidth: 620`） | 双 Tab 交互（「分享配置到新设备」/「扫码接续此设备」），自动销毁监听会话并集成 `expo-camera` 防抖扫码 |

### 3.2 双层传输与加密契约

- **L2 局域网免密直传（推荐，`aph2://`）**：
  - 发送端生成随机 32B 对称密钥 `k` 与 16B 会话令牌 `t`，使用 `AES-256-GCM`（`AAD = UTF-8(t)`，格式 `[12B iv][ciphertext][16B tag]`）加密 JSON 数据包；
  - 仅绑定一次性随机端口 TCP 服务并枚举非 VPN 私有 IPv4 候选地址，二维码仅承载连接元数据 `{ v: 2, ips, p, t, k }`；
  - 服务端对接收令牌执行恒定时间比对（未命中不消费会话，防止局域网扫描 DoS），命中后原子标记 `consumed`、下发带 4B 大端长度前缀的密文并立即销毁内存密钥与套接字；
  - 弹窗关闭、切 Tab 或 App 退入后台时自动调用 `stopHandoffSessionAsync()`，默认 TTL 到期自动销毁并支持一键刷新。
- **L1 离线口令单码（跨网兜底，`aph1://`）**：
  - 启用 `compactMode: true`（省略 `sessionSkippedIds`、仅携带最新 2 条 NAS 书签并按优先级裁减辅助列表以控制在单码容量内）；
  - 使用 6 位随机一次性数字口令经 `PBKDF2-HMAC-SHA256`（100,000 次迭代，随机 16B `salt`）派生 32B 密钥，以 `AES-256-GCM`（`AAD = "aph1"`）加密为 `aph1://<base64url([16B salt][12B iv][ciphertext][16B tag])>`；接收端扫码后在弹窗内输入 6 位口令解密应用。

### 3.3 安全边界与独立二次确认

1. **两项敏感凭据默认关闭且分别弹窗二次确认**：
   - **「包含 NAS 登录密码与 2FA 免验令牌」**：默认 `false`；开启时独立弹出 `Alert.alert` 二次确认，仅在确认后才携带 `password` 与当前服务器/账号的 `deviceToken`。
   - **「包含加密相册访问口令」**：默认 `false`；开启时独立弹出 `Alert.alert` 二次确认，仅在确认后才携带 `lastSession.nasAlbum.passphrase` 与 `recentNasScopes[].album.passphrase`。
2. **永不导出 `_sid` 或本机相册 ID**：发送端严格过滤掉 `source !== 'synology'` 的书签，且从不导出任何 DSM `_sid` 会话令牌。接收端拿到可选 `password`/`deviceToken` 后通过 `importNasCredentialsFromHandoff` 独立签发本设备新会话（若 DSM 仍要求 2FA 动态码，则安全降级并提示用户补充 OTP）。
3. **无损合并保护本地状态**：接收端合并时保留所有本机相册（`local`）书签，按 `updatedAt` LWW 合并 `synology` 书签，`toolHub.pinnedIds` 取并集（上限 24），且当导入的 `recentNasScopes` 或 `lastSession.nasAlbum` 不含口令时严格保留本地已解锁的 `album.passphrase`。
4. **导入后即时刷新**：`settings.tsx` 的 `onImportApplied` 回调立即触发 `refreshAll()` 刷新 NAS 状态、相册偏好、网速浮窗及存储摘要，无需重开设置页。

---

## 4. Design Tokens 规范与组件预览入口（`/tools/design-system`）

- **三层语义规范与预览路由**：`src/constants/designTokens.ts`（零 RN / Expo 依赖，经 `src/constants/theme.ts` 统一导出）定义了 `Primitives`、`DesignTokens` 与可交互 vs 只读五大视觉暗示铁律（形状语法、表面凹凸层级、动作符号、最小 `44×44pt` 触控热区、前景对比度）。独立预览页 `src/app/tools/design-system.tsx` 已在 `src/app/_layout.tsx` 注册为 `name="tools/design-system"`（不占 `TOOLS` 工具卡片槽位）并纳入 `FloatingDebugOverlay.tsx` 的 `QUICK_ROUTES`，提供 `全部总览` + 5 大内容分区切换（`交互 vs 只读对比`、`色彩与表面阶梯`、`圆角与排版标尺`、`交互控件沙盒`、`只读徽章与星标`）。
- **全局设置页入口**（`src/app/settings.tsx`）：在 `appearance`（「外观、图标与开机图」）分区挂载 `InteractiveRow`，标题为「`Design Tokens 与组件规范预览`」，副标题为「`查看调色板、可交互 vs 只读视觉规范及组件实时沙盒`」，图标 `color-palette-outline`，点击跳转 `/tools/design-system`。
- **首页搜索直达机制**（`src/lib/settings/settingsModel.ts` + `src/app/(tabs)/index.tsx`）：`matchesDesignSystemQuickJumpQuery(query)` 对输入执行 `trim().toLowerCase()` 子串匹配，关键词集合为：`design`、`token`、`tokens`、`affordance`、`组件规范`、`设计规范`、`设计语言`、`色板`、`调色板`、`组件预览`、`视觉规范`。命中后首页在搜索结果顶部渲染「`Design Tokens 与组件规范预览`」直达横幅，点击跳转 `/tools/design-system`。

---

## 5. 2027-01 三视角重构升级同步

- **存储键单一事实源（`src/constants/storageKeys.ts`）**：全站所有 `AsyncStorage` 键（Wave 1 收敛 **28** 项，Wave 2 纳管 `PHOTO_CULL_DECK_GUIDE_SEEN_V1_KEY` 后扩至 **29** 项）与 **8 个 `Keychain` 槽位**收拢至零依赖注册表，并由 `storagePolicy.ts` 通过 `Record<KnownAsyncStorageKey, ...>` 编译期穷尽表消除漏登误判；新增 `src/lib/storage/secureStoreHelper.ts` 统一 `AFTER_FIRST_UNLOCK` 读写与 Web 降级；此前漏登的 8 个活跃键（时间锚点、初筛断点/误报白名单/引擎偏好、Perf HUD 配置、同步偏好元数据与 2 个同步墓碑）已全部纳入 `canClearInL3: false` 保护，杜绝 L3 误删。
- **配额范围全端统一与空间余量预警**：`settingsModel.ts` 彻底修复原 `MAX_CUSTOM_QUOTA_MB = 2048` 截断 Bug，改用 `typeof MIN_IMAGE_CACHE_MB (32)` / `typeof MAX_IMAGE_CACHE_MB (8192)` 类型锁对齐 **7 档**预设（`128 MB–8 GB`）；`settings/storage.tsx` 与 `tools/storage-center.tsx` 均在设置 `≥ 4096 MB` 时统一触发 `evaluateImageCachePresetSpaceWarning`（剩余空间 `< 所选上限 + 2 GB` 时确认预警）。
- **`storage-center.tsx` 拆解与自解释升级（`3,145 → 980` 行）**：抽离纯视图模型 `src/lib/storage/storageDashboardModel.ts` 与 `src/components/storage/` 三组标准原语组件（`StorageQuotaAndOverviewCards`、`StorageCleanupCards`、`StorageTransparencyLists`）；L1/L2/L3 补齐人话命名与「清理后体感」提示，L3 复选框去除内部键名黑话，健康自检技术依据改为默认折叠。
- **脑图式 6 大子设置页与跨设备扫码接续体验优化**：
  - `SettingsMindMap.tsx` 标题去黑话为「6 大设置分类总览」，节点并存状态徽章与 `chevron-forward` 下钻箭头；
  - `settings/monitor.tsx` 明确标注「应用内性能 HUD」「系统网速悬浮窗」「设备信息页内高开销采样」三层生效范围徽章；
  - `DeviceHandoffModal.tsx` 修复相机权限 `canAskAgain === false` 死胡同（切为 `Linking.openSettings()`），清理界面裸露的 `aph2:// / aph1://` 前缀与内网 IP，导入完成提供对称快捷出口（返回当前页 / 去审片 / 去下载）；
  - 完整三视角总结见 [`three-perspective-refactor-summary.md`](three-perspective-refactor-summary.md)。
