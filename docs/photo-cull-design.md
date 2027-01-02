# 相册滑卡整理（光筛 / Photo Cull）· 交互与架构设计规格

> **状态**：P0–P11 已分阶段全部落地（Expo SDK 58 / React Native 0.88） · **唯一事实源**：本文档作为后续迭代与多端协同开发的统一交互与工程规格。
>
> 适用范围：`src/app/tools/photo-cull.tsx`、`src/app/settings/cull.tsx`、`src/lib/photo-cull/*`（含 `cullEngine.ts`、`cullPersistence.ts`、`cullProgressMetrics.ts`、`nasCullSync.ts`、`nasPhotosProvider.ts`、`localMediaProvider.ts`、`zoomMath.ts`、`faceZoomMath.ts`、`gestureGuideModel.ts`、`photoMetadata.ts`、`photoMetadataFetcher.ts`、`slidingWindowPrefetch.ts`、`imageCacheManager.ts`、`progressGridModel.ts`、`faceIndexPolicy.ts`、`faceIndexStore.ts`、`faceDetectionQueue.ts`、`timeAnchorModel.ts`）、`src/lib/settings/timeAnchorStorage.ts`、`src/components/photo-cull/*`（含 `SwipeDeckCard.tsx`、`DeckExitConfirmSheet.tsx`、`AssetPreviewModal.tsx`、`FaceInspectFloatingPill.tsx`、`CameraPresetModal.tsx`、`NasScopeBrowserModal.tsx`、`NasOneStarCleanupModal.tsx`、`CullGestureGuideOverlay.tsx`、`PhotoInfoOverlay.tsx`、`DeckProgressGridModal.tsx`、`DeckDisplaySheet.tsx`、`TimeAnchorBadge.tsx`、`TimeAnchorModal.tsx`、`WheelDateTimePicker.tsx`）、`src/components/NasLoginStatusCards.tsx`、`src/lib/synology/nasKeychain.ts`、`src/lib/synology/secureSignInLauncher.ts`、`src/lib/storage/storagePolicy.ts`、`modules/vision-face-detector`。

## 1. 文档定位与核心设计原则

本规格书解决「本机相册 + 群晖 Synology Photos 双模滑卡整理」的完整交互链路与状态机一致性问题，为后续重塑代码结构提供清晰边界。核心设计原则如下：

1. **连接与范围解耦**：NAS 连接与鉴权只负责建立可复用会话（与下载管理模块共享钥匙串），绝不在登录弹窗强制要求选择相册空间或文件夹。
2. **双源独立语义**：本机相册与群晖 NAS 拥有不同的底层存储、回收站机制与下游流转需求，严禁共用同一套混杂的持久化进度表和误导性文案。
3. **滑卡非破坏性 + 后置专门清理**：高频滑卡阶段在 NAS 模式仅写入可逆、可撤销的星标决策（`1★/3★/4★/5★`），真实文件删除统一收口到标记提交后的独立高危清理步骤。
4. **待提交草稿持久化，零幽灵照片**：任何尚未提交的暂存变更必须即时落盘，并与「已完成/已审」状态严格隔离，防止进程重启或杀后台后出现照片凭空消失且变更丢失。
5. **轻量无标记相邻对比**：在滑卡流程中提供左右边缘轻点快速翻看上一张/下一张的能力，纯粹切换视图不做标记，方便连拍挑图与微表情对比。
6. **分页加载与缩略图分级**：移除本地/NAS 硬截断上限，网格与胶片条使用小尺寸缩略图，主卡与放大使用高清图，兼顾局域网直连与 QuickConnect Relay 中继体验。
7. **端侧智能验脸与跨图追焦**：基于系统原生端侧视觉引擎（iOS Vision ANE / Android ML Kit）对本机与 NAS 缓存预览图统一提取人脸框、双眼中心与眼部开合度，提供右下角悬浮验脸胶囊、按从左到右顺序零延迟切脸、疑似闭眼柔和预警及连拍跨图追脸，对齐 Web 端专业审片效率。

---

## 2. 已锁定产品决策（D1–D6）

| 编号 | 决策主题 | 最终定案 | 关键约束 |
| --- | --- | --- | --- |
| **D1** | **NAS 清理安全边界** | **方案 B + 标记后专门清理** | 滑卡左滑在 NAS 模式仅写 `1★ 淘汰`（非破坏性、可撤销、跨端同步）；真实删除收口至标记提交后的独立「`1★ 待清理` 专门清理流程」，需展开成组文件清单并经二次确认。相机评审预设默认开启「仅标星安全模式」，隐藏直接删除入口。 |
| **D2** | **NAS 默认手势语义** | **方案 A** | 左滑 = `1★ 淘汰`；右滑 = `3★ 入库`；上滑 = `5★ 精选`；底部快捷胶囊提供 `4★ 优选` 与直达 `1★/3★/4★/5★`；下滑 = 仅本轮跳过（不写库）。 |
| **D3** | **NAS 范围双场景拆分** | **全库/目录评审 + 相机评审预设** | 场景一：全库时间线、目录树下钻、相册（个人空间）及状态筛选（`0★ 未标星` / `全部` / `1★ 待清理`）；场景二：可配置的「相机评审预设」（如 `/camera-inbox`），一键进入并默认启用同词干成组与仅标星保护。 |
| **D4** | **下滑「跳过」语义** | **仅在当前这轮滑卡内跳过** | 仅写入内存 `sessionSkippedIds` 并推进当前索引，不落盘 `reviewedIds`，支持当前轮内立即 Undo，下次重新打开该范围时照片自然重现。 |
| **D5** | **左右边缘单击快速翻看** | **无标记纯浏览切图（全缩放态可用）** | `1x` 未放大态下舞台左右贴边 `26%` 全高单击 `0ms` 瞬时翻页；**手动放大态（`scale > 1.05`，非验脸巡检）不再禁用边缘翻页**，同样支持左右贴边 `26%` 全高 `0ms` 切图，并通过 `evaluateManualZoomCarryOver` 在相邻照片尺寸/画幅/体积相近（或同连拍/已锁同位）时延续归一化视口位置（`智能同位 / 已锁同位 \| Nx · 还原`），规格差异过大时自动还原 `1x` 并轻提示；边缘区在 `onTouchesDown` 主动 fail 双击，支持高频连点且绝不误放大/误退出；`1x` 双击放大与已放大态双击还原仅限中间 `48%` 安全区。 |
| **D6** | **端侧智能验脸与闭眼巡检** | **端侧两阶段检测 + 从左到右巡检 + 多脸上下分治切脸/切图 + 右下角悬浮胶囊 + 闭眼提示** | ① 多人合照严格按画面从左到右（`centerX` 升序）巡检，对齐双眼中心并自适应 `[2.0x, 4.8x]` 倍率；② 多人脸巡检态（`N >= 2`）下左右贴边 `26%` 按垂直 `50%` 上下分治：**上半 `50%`** `0ms` 切上一张脸/下一张脸，**下半 `50%`** `0ms` 切上一张/下一张照片并保持追焦；**单人脸巡检态（`N === 1`）** 全高贴边均直接切图并保持追焦；顶栏 `?` 打开三页签 `CullGestureGuideOverlay`（`🙂 验脸连拍模式` / `🔍 缩放同位对比` / `🖐️ 1x 滑卡快筛`）；③ 画布右下角内侧悬浮胶囊挂载于卡片 `GestureDetector` 上层兄弟容器防穿透误触；④ 基于眼部开合度（EAR / 睁眼概率）展示非破坏性「疑似闭眼」提示。 |

---

## 3. 现状代码审计与六大逻辑断层

针对当前代码基线（`src/app/tools/photo-cull.tsx`、`src/lib/photo-cull/cullEngine.ts`、`src/lib/photo-cull/nasPhotosProvider.ts`、`src/lib/photo-cull/types.ts`、`src/lib/synology/nasKeychain.ts`、`src/components/photo-cull/SwipeDeckCard.tsx`），梳理出以下必须在本轮重构中修复的断层：

| # | 断层现象 | 当前代码位置 | 后果与风险 |
| --- | --- | --- | --- |
| **1** | **登录强绑定目录选择** | `photo-cull.tsx` 登录弹窗、`nasKeychain.ts` (`photosSpace` / `photosFolder`) | 用户只想先连上 NAS 却被迫填写空间与路径；路径不存在时直接导致登录流程失败；与下载管理模块重复配置同一台 NAS。 |
| **2** | **`pendingMutations` 未持久化且多源混池（幽灵照片 Bug）** | `photo-cull.tsx` (`REVIEWED_KEY` 仅存 `reviewedIds`；`pendingMutations` 仅在 React state) | 提交前 App 被系统回收，会导致照片永远停留在 `reviewedIds` 中被隐藏，而对应的待删/待标星队列已丢失；本地、群晖与演示数据共用一张 `reviewedIds` 表互相污染。 |
| **3** | **NAS 动作语义与进度源断裂** | `cullEngine.ts` (`DECISION_LABELS` / `cullDeckReducer`)、`photo-cull.tsx` 结算文案 | 左滑 `trash` 实际只写 `1★`，UI 却显示「待删」与「预计清理 xx MB」（实际 0 字节被删）；右滑 `keep` 未生成标星变更，导致 NAS 端仍停留在 `0★`；本地 `reviewedIds` 忽略服务端真实 `rating > 0`，跨端进度脱节。 |
| **4** | **下滑 `skip` 被永久隐藏** | `cullEngine.ts` (`DECIDE_CURRENT` 将 `'skip'` 写入 `reviewedIds`) | 暂时犹豫想跳过的照片被永久过滤，除非手动清空全部进度记录。 |
| **5** | **跨目录同词干碰撞 Bug** | `cullEngine.ts` (`groupSynologyStemAssets` 仅用 `parsed.stem` 作键) | 一旦开放全库/跨月份浏览，不同目录因相机编号回绕出现的同名文件（如两张 `DSC00001.JPG`）会被误合并为同一组，引发跨目录误标星与误删灾难。 |
| **6** | **硬编码数量上限与全量 `xl` 缩略图** | `localMediaProvider.ts` (180)、`nasPhotosProvider.ts` (160 & `size: 'xl'`) | 无分页/游标导致月份切片和目录只覆盖最新 160–180 项；缩略图网格与胶片条全部拉取 `xl` 大图，在 QuickConnect Relay 中继下明显卡顿耗流量。 |

---

## 4. 端到端 6 层交互链路与架构规格

### 4.1 总体交互流程图

```mermaid
flowchart TB
  L1["Layer 1 · 共享 NAS 连接与认证<br/>(QuickConnect / 直连 + 证书 Pinning + 2FA + device_id)<br/>无空间/目录字段"]
  L2A["Layer 2a · 本机相册整理台<br/>全部 / 盲盒30 / 截图 / 视频 / 连拍 / 月份"]
  L2B["Layer 2b · NAS 全库与目录评审<br/>空间切换 × 时间线/目录树/相册 × 状态筛选"]
  L2C["Layer 2c · NAS 相机评审预设<br/>可配置收件箱 (如 /camera-inbox)<br/>默认同词干成组 + 仅标星护栏"]
  L3["Layer 3 · 沉浸滑卡与对比台<br/>四向手势 / 快捷胶囊 / 边缘轻点快翻 / 端侧验脸巡检与闭眼提示 / 仅本轮跳过"]
  L4["Layer 4 · 分源持久化状态机<br/>local_reviewed_v2 + local_pending_v2<br/>syno_pending_v2 (服务端 rating 为进度事实源)"]
  L5["Layer 5 · 阶段一批量结算提交<br/>本机: 相册归档 + 单次移入最近删除<br/>NAS: 整组写回 1★/3★/4★/5★ 星标"]
  L6["Layer 6 · 阶段二专门后置清理 (可选)<br/>1★ 待清理独立审查 + 成组文件清单<br/>DSM 回收站警示 + 高危二次确认"]

  L1 --> L2B
  L1 --> L2C
  L2A --> L3
  L2B --> L3
  L2C --> L3
  L3 --> L4
  L4 --> L5
  L5 -->|"本批含 1★ 且未启用仅标星护栏"| L6
  L2B -->|"筛选 1★ 待清理"| L6
```

### 4.2 Layer 1：连接与认证解耦、会话自愈与 2FA 闭环

- **复用共享凭据与可见会话状态条**：完全复用 `src/lib/synology/nasKeychain.ts`，统一支持 QuickConnect 自动解析择优、直连（`nas.local` / `<NAS_HOST>` / `my-nas.example.com`）、自签名 HTTPS 证书 SHA-256 指纹固定（TOFU Pinning）、两段式 2FA 动态码与 Keychain 可信设备 `device_id` 长期免码。页内挂载可见 `NasSessionStatusBar`（`src/components/NasLoginStatusCards.tsx`），清晰展示当前连接状态并提供**一键退出登录 + 同步清理缓存**入口。
- **Secure SignIn 直拉与剪贴板 OTP 自动登录**：通过 `src/lib/synology/secureSignInLauncher.ts` 直拉 Synology Secure SignIn（iOS 直接调用 `synology-securesignin://` 不做 `canOpenURL` 前置阻断；Android 按包名 `com.synology.securesignin` 拉起）。跳出前记录剪贴板基线快照，`AppState` 切回 `active` 时经 `evaluateAutoClipboardOtp` 识别新增 6 位数字验证码，自动填入并提交登录。
- **双写 Keychain 备份与三级自愈恢复**：连接配置主存于 `andy_nas_server_config_v1` 并双写备份至 Keychain（`CONFIG_SECRET_BACKUP_KEY = 'andy_nas_server_config_backup_v1'`）；启动或重装后经 `resolveSelfHealingNasConfig` 按 `primary` → `keychain_backup` → `device_tokens` → `default` 三级自愈恢复配置并回填缺失槽位，防止重装丢失登录态与账号 ID。
- **个人相册互斥参数与共享目录根回退（DSM `120` 修复）**：`buildSynologyAlbumBrowseKeyParams`（`src/lib/photo-cull/cullEngine.ts`）确保 `album_id` 与 `passphrase` 严格互斥（个人/拥有者相册默认仅传 `album_id`，仅在非会话过期失败且存在口令时回退单独传 `passphrase`）。共享空间根浏览若遇 DSM `120`（`id_folder required for non management user`），先区分会话过期与受限账号，再通过 `listNasPhotoFolders` 读取顶层授权子目录回退进入（无可用子目录时抛出 `NasSharedSpaceRestrictedError`）。
- **范围切换竞态保护**：通过 `requestEpochRef` 递增 epoch 拦截所有过期的异步列表、计数、缩略图与元数据响应；切换范围或请求报错时立即重置候选池，防止旧范围数据串池残留。
- **剥离目录配置**：登录弹窗**彻底移除**「相册空间（个人/共享）」与「相册目录路径」输入框；连接认证成功后直接进入 NAS 整理台（不再自动强制请求某一个硬编码目录）。
- **历史配置迁移**：若旧版本 `NasServerConfig` 中已保存过 `photosSpace` 与 `photosFolder`，首次升级时仅读取一次并自动生成一条可编辑的默认「相机评审预设」，之后登录链路不再读写这两个字段。

### 4.3 Layer 2：双源范围选择与 NAS 双场景

#### 4.3.1 本机相册（Local）

- 保留并完善现有卡片分类：全部未整理、30 张随机盲盒、截图、视频、3 秒连拍组、按月份切片、时间排序（最新优先 / 最早优先）。
- **分页加载**：通过 `MediaLibrary.getAssetsAsync` 的 `after` 游标增量翻页（默认每页 100 条），彻底移除 180 条硬截断上限。

#### 4.3.2 NAS 场景一：全库与特定目录/相册评审

- **顶部空间切换**：个人空间（`SYNO.Foto.*`） / 共享空间（`SYNO.FotoTeam.*`）。
- **三级浏览视图**：
  1. **全库时间线**：按时间倒序/正序分页浏览全空间媒体（兼容 `Browse.Timeline` / `Browse.Item`）。
  2. **文件夹目录树**：基于 `Browse.Folder` 从根目录（`id=0`）逐级下钻选择任意目录，显示面包屑路径与子目录列表。
  3. **相册视图**（仅个人空间）：基于 `Browse.Album` 列出普通相册与条件相册。
- **状态筛选器**（唯一进度事实源为 NAS 服务端 `rating`）：
  - `0★ 未标星`（**默认**，对应待评审队列）
  - `全部`（复查已标星照片或重新调整星级）
  - `1★ 待清理`（直达已标记淘汰的条目，支持衔接阶段二专门清理）
- **分页与缩略图分级**：
  - 使用 `offset` + `limit`（建议每页 `60–100` 项）动态加载更多，彻底移除 160 硬截断。
  - **缩略图分级**：列表网格与连拍胶片条使用 `size=sm` 或 `m`；当前主卡与双击/捏合放大态使用 `size=xl`。当 `resolvedRoute === 'relay'`（QuickConnect 中继模式）时，限制缩略图并发下载数（如 ≤ 3）并优先缓存已加载图。

#### 4.3.3 NAS 场景二：相机评审预设配置

为高频相机导入审片场景提供一键直达的可配置预设卡片，支持新建、编辑、删除与置顶：

```ts
export interface CameraReviewPreset {
  id: string;
  name: string;                 // 例如："微单收件箱"
  space: 'shared' | 'personal'; // 个人或共享空间
  folderPath: string;           // 例如："/camera-inbox"
  enableStemGrouping: boolean;  // 默认 true（合并 RAW+JPG / MP4+M01.XML）
  defaultFilter: 'unrated' | 'all' | 'one_star'; // 默认 'unrated' (0★)
  starOnlyGuard: boolean;       // 默认 true：仅写星标，不显示直接删除按钮
}
```

- 预设进入后若目录存在且有未标星组，直接进入沉浸滑卡台；若目录不存在，提示「未找到目录，点击编辑预设或浏览目录树重选」，不影响 NAS 登录态。
- `starOnlyGuard === true` 时，页面明确显示安全提示：「相机预设 · 仅标星安全模式（不会直接删除原文件）」。

### 4.4 Layer 3：沉浸滑卡与全手势规范

#### 4.4.1 双源 × 双模式手势语义矩阵

默认模式为 `four_way`（四向快筛），保留可选 `phoom_up`（上滑淘汰）模式：

| 交互动作 | 本机相册 (`four_way`) | 本机相册 (`phoom_up`) | 群晖 NAS (`four_way` · **方案 A**) | 群晖 NAS (`phoom_up`) |
| --- | --- | --- | --- | --- |
| **左滑** | 待删（暂存池） | 浏览上一张（无标记） | **`1★ 淘汰`（仅标星）** | 浏览上一张（无标记） |
| **右滑** | 保留 | 浏览下一张（无标记） | **`3★ 入库`（仅标星）** | 浏览下一张（无标记） |
| **上滑** | 精选（入默认精选相册） | 待删（暂存池） | **`5★ 精选`（仅标星）** | **`1★ 淘汰`（仅标星）** |
| **下滑** | 仅本轮跳过（无标记） | 仅本轮跳过（无标记） | **仅本轮跳过（无标记）** | **仅本轮跳过（无标记）** |
| **底部快捷胶囊** | 自定义目标相册 / 精选 | 自定义目标相册 / 精选 | **`4★ 优选`** 与直达 `1★/3★/4★/5★` | **`3★/4★/5★` 与 `1★`** |
| **屏幕两侧边缘单击**（左/右贴边 26%） | `1x` 未放大态与**手动放大态（`scale > 1.05`）**全高 `0ms` 切**上一张 / 下一张照片**（手动放大按规格相似度延续同位）；**多人脸巡检态（`N >= 2`）**上半 `50%` `0ms` 切**上一张脸 / 下一张脸**、下半 `50%` 切**上一张 / 下一张照片**并保持追焦；**单人脸巡检态（`N === 1`）**全高切图并保持追焦 | `1x` 未放大态与**手动放大态（`scale > 1.05`）**全高 `0ms` 切**上一张 / 下一张照片**（手动放大按规格相似度延续同位）；**多人脸巡检态（`N >= 2`）**上半 `50%` `0ms` 切**上一张脸 / 下一张脸**、下半 `50%` 切**上一张 / 下一张照片**并保持追焦；**单人脸巡检态（`N === 1`）**全高切图并保持追焦 | **`1x` / 手动放大态全高 `0ms` 切照片；多人脸巡检态上半 `50%` 切脸、下半 `50%` 切照片并保持追焦；单人脸巡检态全高切图（无标记）** | **`1x` / 手动放大态全高 `0ms` 切照片；多人脸巡检态上半 `50%` 切脸、下半 `50%` 切照片并保持追焦；单人脸巡检态全高切图（无标记）** |
| **双击缩放 / 还原** | 仅**中间安全区（26%–74%）**双击有效：未放大态 `2.5x` 对焦点放大（落在人脸感应框内自动磁吸进入验脸）；已放大态（含手动放大与验脸巡检）双击中间安全区一键还原 `1x` | 仅**中间安全区（26%–74%）**双击有效：未放大态 `2.5x` 对焦点放大（落在人脸感应框内自动磁吸进入验脸）；已放大态（含手动放大与验脸巡检）双击中间安全区一键还原 `1x` | 仅**中间安全区（26%–74%）**双击有效：未放大态 `2.5x` 对焦点放大（落在人脸感应框内自动磁吸进入验脸）；已放大态（含手动放大与验脸巡检）双击中间安全区一键还原 `1x` | 仅**中间安全区（26%–74%）**双击有效：未放大态 `2.5x` 对焦点放大（落在人脸感应框内自动磁吸进入验脸）；已放大态（含手动放大与验脸巡检）双击中间安全区一键还原 `1x` |

> **文案强制红线**：在 NAS 滑卡及阶段一结算页中，左滑和 `1★` 的所有浮标、Toast、计数胶囊与按钮文案必须使用「**`1★ 淘汰`**」「**待同步星标**」，**严禁**出现「待删」「移入回收站」或「预计释放 xx MB」等误导性字样；只有进入 Layer 6 阶段二专门清理页时，才展示真实文件删除与预计释放空间。

#### 4.4.2 左右边缘单击快速翻看（无标记纯浏览）规格

为了方便用户快速左右对比相邻两张照片（如连拍眨眼、焦点微差），在 `src/components/photo-cull/SwipeDeckCard.tsx` 与 `src/lib/photo-cull/zoomMath.ts` 中实现并升级边缘单击导航：

- **真机实测复盘（为何 P1 初版体感失效/难触发）**：
  1. 原全宽 `Gesture.Exclusive(doubleTap, singleEdgeTap)` 使每次边缘单击都要等待 `doubleTap` 超时，且用户在边缘连点两下翻看时会被 `doubleTap` 劫持为 `2.5x` 放大，随后因 `scale > 1.02` 锁死所有后续边缘翻页；
  2. `deckStage` 存在 `marginHorizontal: 10`，使屏幕物理最外侧 `10pt` 贴边区成为点击死区；
  3. `singleEdgeTap` 的 `maxDuration(250)` / `maxDistance(12)` 过严，且并行 `panGesture.minDistance(8)` 会在拇指轻微滚动时抢先识别拖拽从而吞掉点击；
  4. `key={currentAsset.id}` 切换卸载重挂载会影响高频连点时的连续识别；
  5. 在第 1 张照片向左点击时，`0.32` 透明度的纯箭头微闪常被拇指遮挡，缺乏明确的边界反馈。
- **贴边热区划分**（基于全宽触控舞台 `stageW`）：
  - `deckStage` 改为水平全宽贴边（`marginHorizontal: 0`，视觉卡片通过内边距保持圆角，但触控舞台直通屏幕左右物理边缘 `0 ~ stageW`），消除物理屏幕最外侧点击死区；
  - **左边缘区**：`0 <= tapX < stageW * 0.26` → `onStepRelative(-1)`（上一张，无标记）；
  - **中立安全区**：`stageW * 0.26 <= tapX <= stageW * 0.74` → 不翻页（承载未放大态双击对焦放大，防单手握持或双击看图误切）；
  - **右边缘区**：`stageW * 0.74 < tapX <= stageW` → `onStepRelative(+1)`（下一张，无标记）；
  - 热区仅覆盖主卡片舞台区域，不含顶部导航栏、状态底栏、连拍胶片条与底部快捷胶囊。
- **按缩放态空间分治仲裁（全缩放态 `0ms` 零延迟连翻 + 手动放大同位对比）**：
  1. **全缩放态边缘双击让位**：`shouldFailDoubleTapOnTouchDown` 只要 `isTop`、视口有效、非捏合且 `panMode === 0`，在 **1x、验脸巡检态与手动放大态** 下检测到触点位于左右 `26%` 贴边热区时，均在 `onTouchesDown` 立即主动 `fail()` 双击手势，让 `singleEdgeTap` 抬手 **`0ms` 无延迟触发**，支持高频连点且绝不误放大或误退出；中间 `26%–74%` 安全区始终保留双击放大（`1x`）/ 还原 `1x`（已放大）。
  2. **手动放大态（`scale > 1.05`，非验脸巡检）**：**不再禁用边缘翻页**——左右贴边 `26%` 全高均支持 `0ms` 切上/下一张照片；通过 `extractNormalizedZoomAnchor` + `evaluateManualZoomCarryOver` + `resolveManualAnchorTransform`（`src/lib/photo-cull/zoomMath.ts`）评估是否继承当前归一化视口位置：
     - **自动继承**：显式锁（`explicit_lock`）、同连拍组（`same_burst`）或前后照片均为静态图且方向/画幅/文件体积相近（`similar_size_and_frame`：90s 内体积比 `<= 2.35`，否则 `<= 1.8`，`|ln(r1/r2)| <= 0.2`），顶部轻胶囊展示 **`智能同位 / 已锁同位 | Nx · 还原`**（点击切换智能同位与强制锁定，点击倍率还原 `1x`）；
     - **自动还原**：切换至视频或方向/画幅/体积差异过大（`video_asset` / `orientation_mismatch` / `aspect_mismatch` / `filesize_diverged`）时，自动平滑还原 `1x` 并显示轻量提示 `前后照片规格差异较大，已自动还原 1x`。
  3. **验脸巡检放大态（`faceInspectActive === true`）**：
     - **多人脸（`N >= 2`）**：左右贴边 `26%` 按 `FACE_INSPECT_EDGE_SPLIT_Y_RATIO = 0.5`（`resolveFaceInspectEdgeBand`）垂直分治——**上半 `50%`** `0ms` 切上一张脸 / 下一张脸（`step_face`），**下半 `50%`** `0ms` 切上一张 / 下一张照片并保持追焦（`step` / `boundary`）；
     - **单人脸（`N === 1`）**：全高左右 `26%` 贴边均直接切上/下一张照片并保持追焦；
     - 在中间 `26%–74%` 安全区双击或点右下角悬浮胶囊 `×` 随时一键退出巡检还原 `1x`。
  4. **三页签交互引导蒙层（`CullGestureGuideOverlay`）**：顶栏 `?` 按钮随时呼出三页签 `CullGestureGuideOverlay`（`src/components/photo-cull/CullGestureGuideOverlay.tsx`、`src/lib/photo-cull/gestureGuideModel.ts`），包含 **`🙂 验脸连拍模式`**、**`🔍 缩放同位对比`**、**`🖐️ 1x 滑卡快筛`** 三个可视化热区蓝图页签（按 `26% / 48% / 26%` 与 `50% / 50%` 真实比例绘制），首次进入验脸模式时按 `PHOTO_CULL_FACE_GUIDE_SEEN_V1_KEY`（`andyphonetool.photo_cull.face_guide_seen.v1`）自动弹出一次。
  5. **拇指友好容差与拖拽防抢跑**：`singleEdgeTap` 放宽至 `maxDuration(380)`、`maxDistance(20)`；`panGesture` 启动阈值由 `minDistance(8)` 调优至 `minDistance(14)`，兼容大屏单手够屏幕两侧时 `8–14pt` 的拇指腹自然滚动而不误杀点击，超过 `14pt` 再进入四向滑卡或细节平移。
  6. **跨卡连点不断流**：舞台预挂载 `prevAsset` / `currentAsset` / `nextAsset`（或由持久舞台手势层承载边缘轻点），确保快速向前/向后连续点击不会因卡片重挂载丢失第 2、3 次触控。
- **视觉、首尾边界与回看暂存状态反馈**：
  - **切换成功**：触发轻触觉 `Haptics.selectionAsync()`，并在对应侧偏中上位置（避开下端拇指遮挡）显示约 `220ms` 的高对比 `<` / `>` 微闪浮标提示方向；
  - **边界明确提示**：已在第 1 张点左侧或最后 1 张点右侧时，不越界、不产生任何状态变更，显示轻量边界提示胶囊（`已是第 1 张` / `已是最后 1 张`）并给轻触觉反馈；
  - **回看已审角标**：回翻到本轮已有暂存决策（位于 `pendingMutations` / `reviewedIds` / `sessionSkippedIds`）的照片时，在卡片顶部角标区展示当前暂存状态（如 `已标 3★ 入库`、`已标 1★ 淘汰`、`已标待删`、`本轮已跳过`），方便核对并支持直接重滑改判；
  - **不写状态**：纯浏览翻页绝不改动 `pendingMutations`、`reviewedIds`、`history` 或 `sessionSkippedIds`。
- **与视口锁定（`zoomLocked`）及智能同位协同**：无论是否开启视口锁定，均可通过左右贴边 `26%` 单击、顶部 `<` / `>` 按钮或连拍胶片条切图；开启锁定（`已锁同位` / `explicit_lock`）时跨场景强制保持当前缩放倍率与归一化焦点，未锁定（`智能同位`）时仅对同连拍或规格相近照片延续焦点位置（差异较大自动还原 `1x`）。

#### 4.4.3 下滑「仅本轮跳过」语义

- `CullDeckState` 新增 `sessionSkippedIds: string[]`（纯内存字段，不落盘）。
- 执行 `DECIDE_CURRENT` 且 `decision === 'skip'` 时：
  - 不写入持久化 `reviewedIds`；
  - 不创建 `PendingMutation`；
  - 将当前 `asset.id` 记入 `sessionSkippedIds`，推入 `history`（支持立即点击 Undo 退回），并将 `currentIndex` 推进 `+1`。
- 用户离开当前范围并重新进入时，`sessionSkippedIds` 清空，之前跳过的照片自然重现等待决策。

#### 4.4.4 撤回提示按钮放大与防误触隔离规范

- **现状痛点复盘**：
  1. 原 `slimUndoToast` 仅 `paddingVertical: 3` + `fontSize: 11`，渲染高度约 `21pt`（不足 iOS HIG `44pt` 最小触控标准的一半），极难点中；
  2. 该提示条直接夹在 `QuickTagDock`（相册/星标快捷胶囊）与 `phoomToolbar`（四向动作底栏）两排「点击即打标飞卡」的高危热区正中间（上下间距仅 `4pt`），稍有点偏就会把**当前正在看的照片**误标飞走，严重干扰主工作流；
  3. 该条仅在 `lastHistoryEntry` 存在时按条件插入，导致第 1 张照片滑完后卡片舞台高度突然跳变，破坏视觉与手势定位连续性。
- **优化布局与防误触隔离规格**：
  1. **移出飞卡按钮夹缝，融合为固定高度画布状态底栏（`StageFooterBar`）**：
     - 彻底移除 `bottomDeckBar` 中夹在 `QuickTagDock` 与 `phoomToolbar` 之间的窄条 `slimUndoToast`；
     - 将画布正下方的单行 `metaStrip` 升级为固定高度 **`42pt`** 的左右分栏 `StageFooterBar`（始终占位，`history` 从 `0 -> 1` 时照片画布**零高度跳动**，且总纵向占用较原 `metaStrip + slimUndoToast` 两行合计反而减少约 `8pt`）：
       - **左侧元数据区**（`flex: 1`，纯展示不可点）：紧凑展示当前序号与文件信息（如 `3/48 · DSC01234` + 文件大小/时间，`history` 为空时自然延展）；
       - **右侧大号撤回胶囊（`undoPromptPill`）**（`history.length > 0` 时显示）：采用高辨识度琥珀金描边胶囊，展示 `↩` 图标 + 上一步动作摘要 + 加粗 `撤回` CTA（例如 `↩ 1★淘汰 · 撤回`，新动作产生时带 `160ms` 轻量弹入微动提示已更新）。
  2. **`>= 46pt` 触控热区 + 四周惰性防误触隔离带（不干扰主工作流）**：
     - 胶囊本体视觉高度 **`36–38pt`**、最小宽度 **`>= 148pt`**，配合 `hitSlop={{ top: 5, bottom: 5, left: 8, right: 8 }}`，有效触控高度达 **`46–48pt`**（较原 `21pt` 扩大逾 2.2 倍）；
     - **四周零破坏性邻居**：上方位于 `deckStage` 画布之外并留出 `6pt` 惰性安全间距（绝不遮挡照片主体、不抢占四向滑卡手势，即便点偏越过 `hitSlop` 向上也落入惰性背景，不会误触发画布右边缘翻页）；下方与 `BurstFilmstrip`（顶部为纯文本标题行）或 `QuickTagDock` 之间保留 `>= 6–8pt` 惰性间距；左侧为不可点元数据文本；右侧直达屏幕安全边距。往任何方向轻微点偏均**零误标、零飞卡**。
  3. **底栏常驻「撤销」入口同步扩容**：
     - `phoomToolbar` 内的 `toolItem` 统一提升至 `minHeight: 44pt`、`minWidth: 42pt` 并配置适当 `hitSlop`，保留带步数角标的常驻 `撤销` 按钮作为底部肌肉记忆双入口。

#### 4.4.5 端侧智能验脸、快速切脸巡检与闭眼提示规范（对标 Web 审片）

为在移动端对齐 Web 端人像审片效率（合照逐脸扫视眨眼/对焦、连拍同人物追脸对比），在 P5 引入端侧视觉检测与巡检交互：

- **端侧引擎、两阶段 `fastBoxesOnly` 加速与持久化特征索引（`modules/vision-face-detector` / `faceDetectionQueue.ts` / `faceIndexPolicy.ts` / `faceIndexStore.ts`）**：
  - **iOS**：直接调用系统内置 `Vision.framework`（`iOS >= 16.4` 零包体积增量，走 Apple Neural Engine）；支持两阶段加速——首阶段传入 `fastBoxesOnly: true` 调用 `VNDetectFaceRectanglesRequest`（长边钳制 `<= 640px`）快速返回 `precision: 'coarse'` 人脸框聚焦（典型耗时 `<15ms`），后台再以 `VNDetectFaceLandmarksRequest`（长边 `<= 1280px`）升级为 `precision: 'full'` 眼部特征点与闭眼评分（防粗结果覆盖完整结果）；同时支持 `file://` 与本机相册 `PHAsset` `localIdentifier`，无需下载原图；
  - **Android**：使用 Google ML Kit Face Detection（同步支持 `fastBoxesOnly` 两阶段模式与 `leftEyeOpenProbability` / `rightEyeOpenProbability` 闭眼分类）；
  - **降级与沙盒**：Web 或原生模块不可用时 `isSupported() === false` 静默隐藏验脸胶囊；`demoProvider` 内置单人、多人合照及含闭眼样本的 mock 人脸数据供单测与 UI 验证；
  - **并发预检测队列（`FaceDetectionLruQueue`）**：按翻页方向规划预检窗口（`planFaceDetectionWindowOffsets`：正向 `0, +1..+4, -1..-2`，反向镜像），最大并发 `2`、内存 LRU `512` 条，切卡自动取消尚未开始的过期低优请求；
  - **持久化特征索引缓存（`faceIndexStore.ts` / `faceIndexPolicy.ts`）**：原生端落盘至 `Paths.cache/face-detect-cache/face-index-v1.json`（上限 `FACE_INDEX_MAX_ENTRIES = 2000` 条、`FACE_INDEX_MAX_BYTES = 1.5 MB`、`FACE_INDEX_TTL_MS = 30 天`），采用 `1,500ms` 防抖 + `.tmp` 原子替换写入；仅保存 `assetId`、`fingerprint`、图片宽高、归一化人脸框/眼部数值评分与时间戳，**严禁落盘 `filename`、`uri`、`subtitle`、相册名或目录路径**（且跳过 `coarse` 与 `demo-` 条目）；命中后切图 `0ms` 复用。
- **噪点过滤、从左到右排序与自适应眼部放大（`src/lib/photo-cull/faceZoomMath.ts`）**：
  - 过滤远景路人噪点（人脸框占画面面积 `< 0.15%` 或检测图像素短边 `< 28px`）；
  - **从左到右排序（已锁定 D6）**：严格按归一化人脸框中心横坐标 `centerX` 升序排列 `1..N`（当 `|ΔcenterX| < 0.04` 上下叠站时按 `centerY` 从上到下破平局）；
  - **双眼锚点与自适应倍率（`computeFaceFocusTransform`）**：优先以左右眼特征点中心为焦点（无特征点时回退 `[centerX, box.y + 0.38 * box.height]`），对齐视口中心偏上黄金视觉位（约 `46%` 视口高）；动态计算倍率使人脸占视口短边约 `38%–45%` 并夹紧在 `[2.0x, 4.8x]`，随后经 `clampZoomPan` 贴边防露黑底。
- **疑似闭眼提示与防误报护栏（已锁定 D6）**：
  - **判定方法**：iOS 按 `-roll` 旋转校正左右眼多边形特征点后计算眼部纵横比 `EAR = eyeHeight / eyeWidth`；Android 读取 ML Kit 左右眼睁眼概率 `openProb`；
  - **防误报护栏**：仅当检测图中人脸短边 `>= 42px` 且非大角度侧脸（`|yaw| <= 45°`；其中 `25° < |yaw| <= 45°` 仅评估朝向镜头一侧的近端眼）时参与判定；若有效眼低于开合阈值（如 `EAR < 0.145` 或 `openProb < 0.32`，抽为可配置纯函数常量）则标记 `blinkSuspected = true`；
  - **非破坏性原则**：仅作为视觉提醒角标辅助人工快速复核，绝不自动更改星标或移入待删。
- **画布右下角内侧悬浮胶囊与全链路交互（已锁定 D6）**：
  1. **防穿透悬浮挂载**：`FaceInspectFloatingPill` 挂载在 `deckStage` 内 **`SwipeDeckCard` `<GestureDetector>` 上方的兄弟层**（外层 `pointerEvents="box-none"`，胶囊定位约 `right: 18, bottom: 12`，视觉高 `36–38pt` + `hitSlop: 6` 有效触控高 `>= 48pt`），确保点击胶囊由原生上层视图直接消费，**绝不穿透触发卡片右边缘 `26%` 翻页手势**；当卡片正在拖拽（`|dragX| > 18 || |dragY| > 18`）时自动淡出不遮挡画面；
  2. **胶囊三态展示**：
     - `faces.length === 0`：隐藏胶囊，保持纯粹暗房；
     - `1x` 待检态（`N >= 1`）：显示 `[🙂 验脸]`（单人）或 `[🙂 验脸 N]`（多人）；若任一人脸 `blinkSuspected` 为真，高亮暖色警示点并显示 **`[🙂 N · 疑似闭眼]`**（单人为 **`[🙂 疑似闭眼]`**）；首次检出时可在对应人脸闪现 `~400ms` 极细四角 L 形微标后淡出，不常驻画框挡五官；
     - 巡检放大态（`faceInspectActive === true`）：点击胶囊聚焦第 `1` 张脸（最左侧），胶囊展开为 **`[🙂 1/N ▸ | ×]`**（当前脸若疑似闭眼则显示 **`[🙂 1/N · 疑似闭眼 ▸ | ×]`**）：继续点主区按 `1 -> 2 -> ... -> N -> 1` 循环切脸（单人脸 `N = 1` 再点直接还原 `1x`），点右侧 `[×]`（`minWidth: 32pt` 独立热区）或中间区域双击随时一键还原 `1x`；
  3. **巡检态左右边缘上下分治快切与 `heldFaceAnchor` 防甩动追焦**：
     - 当 `faceInspectActive === true && faces.length >= 2` 时，左右贴边 `26%` 按垂直 `50%` 分治：**上半 `50%`** `0ms` 瞬时切换上一张脸 / 下一张脸（首尾循环），**下半 `50%`** `0ms` 切换上一张 / 下一张照片并保持追焦；当 `N === 1` 时全高贴边均直接切照片；
     - `SwipeDeckCard` 接收 `heldFaceAnchor`（来自 `trackedFaceAnchorRef`）：连拍切图瞬间新照片尚未检出人脸时，保持在上一帧人物归一化锚点位置避免画面来回甩回 `1x`（whiplash）；待 `coarse`/`full` 检测到达后再微幅平滑贴合至目标眼部（微平移时长 `140ms`，常规聚焦 `190ms`）。
     - 退出至 `1x` 后左右边缘恢复全高切照片（手动放大态亦支持全高 `26%` 边缘切图与智能同位延续）。
  4. **`1x` 中间双击智能磁吸 & 顶栏「🙂 追脸锁」& 放大态直接判片**：
     - `1x` 态在中间 `26%–74%` 双击时，若触点落在某张人脸 `1.6x` 外扩感应框内，自动进入该脸巡检放大态；否则保持原触点 `2.5x` 放大；
     - 顶栏 `zoomLockPill` 循环升级为 `关闭 -> 🙂 追脸锁 -> 2.4x -> 3.6x -> 关闭`（检出人脸后同步回填运行时主焦点，开启 `🙂 追脸锁` 切下一张连拍时通过 `matchFaceAcrossFrames` 自动追踪空间位置最接近的人物眼部并自适应放大）；
     - 巡检放大态下，底部 `QuickTagDock` 与 `phoomToolbar` 全程可直接点击完成星标/相册/淘汰飞卡，无需先退回 `1x`。

#### 4.4.6 暗房 EXIF / GPS 拍摄参数浮层与常驻 HUD（`PhotoInfoOverlay` / `PinnedExifHudStrip`）

- **即时基线 + 异步补全架构**（`src/lib/photo-cull/photoMetadata.ts`、`src/lib/photo-cull/photoMetadataFetcher.ts`）：
  - 切卡即用 `buildInstantAssetMetadata` 渲染文件名、格式徽章（含 `RAW+JPG` 识别）、分辨率/画幅/体积基线；
  - 后台异步补全并写入 `PhotoMetadataLruCache(128)`（`src/lib/photo-cull/photoMetadata.ts`）：本机端走 Expo SDK 58 `expo-media-library` OOP `new Asset(id).getExif()` / `getLocation()`；NAS 端走 `SYNO.Foto(Team).Browse.Item method=get`（请求 `exif`/`gps`/`address`/`video_meta`/`orientation`，遇 DSM `120` 自动剥离互斥 `passphrase` 或降级至 `["resolution","exif","gps"]`）；`demo` 模式提供拟真样片元数据。
- **暗房视觉与交互**（`src/components/photo-cull/PhotoInfoOverlay.tsx`）：
  - `PhotoInfoOverlay` 展示 4 格等宽曝光 HUD（焦段/等效焦段与分类、光圈、快门、ISO/EV）、闪光/测光/白平衡/色彩空间标签、光影时段（黄金时刻/蓝调时刻/日间/夜间）与慢快门/高感诊断提示、机身/镜头、带时区拍摄时间、GPS 十进制度/度分秒/海拔（支持一键复制坐标及跳转 Apple Maps / Android `geo:` / Web 地图），以及 `RAW+JPG` 同组侧车文件清单；
  - `PinnedExifHudStrip` 为可常驻单行极简暗房参数条（`compactHudLine`），开关状态持久化于 `PIN_EXIF_HUD_V1_KEY`（`andyphonetool.photo_cull.pin_exif_hud.v1`），点击打开完整浮层。

#### 4.4.7 滑动窗口预加载与防双倍磁盘缓存治理（`slidingWindowPrefetch` / `imageCacheManager`）

- **方向感知分级滑动窗口**（`src/lib/photo-cull/slidingWindowPrefetch.ts`）：
  - `planSlidingWindowPrefetch` 依据翻页方向（`inferStepDirection`）与网络画像规划三层任务（`hot_memory` 主预览 `memory-disk`、`thumb_strip` 缩略条 `disk`、`warm_disk` 前瞻远端预览 `disk`）并按 `${assetId}:${variant}` 去重：
    - `lan`：并发 `4`，`hot [-1,+3]` / `warm [+4,+8]` / `thumb [-5,+10]` / 保护窗口 `[-8,+16]`；
    - `relay`：并发 `2`，`hot [-1,+2]` / `warm [+3,+4]` / `thumb [-3,+5]` / 保护窗口 `[-5,+8]`；
    - `local`：并发 `3`，`hot [-1,+3]` / 保护窗口 `[-6,+10]`；
  - 接近窗口尾部（剩余 `<= 12` 项）时通过 `shouldLoadNextPage` 触发续拉，并回收超出保护窗口且非 pinned 的已解析缓存键（默认保留上限 `72`）。
- **防双倍磁盘缓存与五档动态配额**（`src/lib/photo-cull/imageCacheManager.ts`、`src/lib/storage/storagePolicy.ts`）：
  - `resolveImageViewCachePolicy` 强制将已落盘的 `file://.../nas-tls-cache/` 图片设为 `expo-image` `cachePolicy="memory"`，避免 `SDImageCache` / Glide 在磁盘再复制一份 `.img`；`resolvePrefetchActionForLocalFile` 对仅要求 `disk` 的本地文件直接跳过预取；
  - 配额统一由 `DEFAULT_STORAGE_CACHE_POLICY.maxImageCacheMb = 512` 驱动（`IMAGE_CACHE_PRESETS_MB = [128, 256, 512, 1024, 2048]` MB），与全局设置中心和本地存储治理中心同源同步；按 `computeImageCacheByteBudgets` 分配 `45%` 给 `expo-image` 磁盘上限、`55%` 给 `nas-tls-cache` 软上限、超限时按 LRU 裁剪至 `80%` 安全线，并清理超时孤儿 `.tmp` 与历史重复 `.img`。

#### 4.4.8 时间基准（Time Anchor）与相对月龄透出、滚轮选择器及底栏修复

- **自然月龄计算模型（`016763d`）**：`src/lib/photo-cull/timeAnchorModel.ts`（单测 `tests/time-anchor-model.test.mts`）按自然日历月（含月末日期 clamp，避免 `days / 30` 漂移）计算拍摄时刻相对时间基准的差值：
  - 里程碑识别：出生前倒计、出生当天（第 1 天）、满月、百天、半岁、周岁 / N 岁；
  - 满 1 年展示制式 `TimeAnchorOverYearMode`：`years_months_days`（岁 · 月 · 天）与 `total_months_days`（总月 · 天 · 时）；
  - 徽章显示模式 `TimeAnchorDisplayMode`：`compact`（自然月/天/时）与 `cumulative`（累计天数），支持点击徽章即时切换。
- **纯本机隐私存储与预设绑定（`016763d`）**：`src/lib/settings/timeAnchorStorage.ts` 将时间基准配置仅存于本机 `AsyncStorage` 键 `andy_tool_photo_cull_time_anchor_v1` 并通过内存 Pub/Sub 实时同步跨页面状态；默认空列表，仓库内零个人姓名、真实生日或隐私数据。`CameraReviewPreset`（`src/lib/photo-cull/types.ts`）新增可选字段 `timeAnchorId`，在 `cullPersistence.ts` 与 `nasCullSync.ts` 中持久化与同步清洗。
- **多位置透出与管理入口（`016763d` / `efa04ab`）**：
  - `TimeAnchorBadge.tsx` 覆盖两类固定位置：**位置 A**（底栏元数据行首、紧凑 chip 及停靠态 `StageFooterBar`）与 **位置 B**（横屏 `left_card`）；
  - `PhotoInfoOverlay.tsx` 提供 L2 相对月龄读数并支持以当前照片拍摄时间自动预填新增基准；
  - `DeckDisplaySheet.tsx`（第 3 节下方）支持本场次时间基准覆盖、满 1 年格式切换及就地新增/编辑（保存后立即启用覆盖）；
  - `CameraPresetModal.tsx` 支持「`+ 新建基准`」并通过延迟弹窗切换避免 iOS 双 `Modal` 冲突；
  - `src/app/settings/cull.tsx` 新增时间基准管理卡片，统一经 `TimeAnchorModal.tsx` 增删改。
- **滚轮日期时间选择器与暗房对比度/底栏修复（`2794cb5`）**：
  - 新增零原生依赖的 `WheelDateTimePicker.tsx`：5 列联动暗房滚轮（年/月/日/时/分），支持闰年与月末天数 clamp、`snapToInterval` 吸附、`expo-haptics` 触感反馈、快捷「此刻」按钮及 `onLayout` 初始位置落点同步，并替换 `TimeAnchorModal.tsx` 内原输入方式；
  - `TimeAnchorBadge.tsx` 强化高亮照片背景下的暗房对比度底板与边框（常规态 `rgba(18, 15, 10, 0.88)` / `#FFCB70`、出生前 `rgba(14, 18, 26, 0.90)` / `#8FC4FF`、里程碑 `rgba(34, 24, 10, 0.92)`）；
  - 修复 `src/app/tools/photo-cull.tsx` 底部操作坞 Flex 塌陷问题：`toolItemSlot` / `toolItem` 改为 `flexGrow: 0, flexShrink: 1, minWidth: 34`，移除 `toolbarLeft` 的 `overflow: 'hidden'`，将 `fourStarToolItem` `paddingHorizontal` 增至 `4`，并为 `floatingBottomIslandGlass` / `floatingIslandToolbar` 补齐 `width: '100%'`。

#### 4.4.9 拖拽标记提示强化与放弃回弹提速（`c6ca66f`）

- **拖拽方向反馈与高对比浮标强化（`src/components/photo-cull/SwipeDeckCard.tsx`）**：
  - 新增 UI 线程 `dragFeedbackOverlay`（`borderWidth: 3` + 方向半透明染色，绿/红/琥珀/蓝，兼容 `isBorderless` 圆角归零；`phoom_up` 左右浏览不染色）；
  - 四方向浮标升级为高对比实心语义胶囊（`paddingHorizontal: 18`、`paddingVertical: 10`、`borderWidth: 2`、`borderColor: rgba(255,255,255,0.48)`、阴影 / `elevation: 10`、图标 `23`、字号 `19 / 900`）：`keep` / `fav` / `skip` 采用语义底色 + `#090D14` 深字，四向 `trash` 采用 `#DC2626` + `#FFFFFF` 白字，`phoomTrash` 保持 `accentWarm` 暖色；左右浏览浮标同步加厚阴影并将图标增至 `20`；
  - 提前显影起点至 `STAMP_REVEAL_START_PX = 12`（`opacity` 插值 `[12, 0.4 * T, 0.85 * T] -> [0, 0.82, 1]`），增加阈值锁定 `scale` 弹出（`0.84 -> 1.0 -> 1.08`），并按 `absX >= absY` / `absY > absX` 做主轴互斥显示（与 `onEnd` 判定一致）；旋转角度移入动画 `transform` 数组以避免 Reanimated 样式冲突；静态 `reviewBadge` / `showStampEffect` / `showDimEffects` 不受影响。
- **放弃标记回弹提速（`src/components/photo-cull/SwipeDeckCard.tsx`）**：
  - 抽离共享常量 `DRAG_REBOUND_SPRING_CONFIG = { damping: 38, stiffness: 520, mass: 1 }`，覆盖全部 5 处回弹位置（共 20 处 `withSpring`，涵盖 `pinchGesture.onStart`、`panGesture.onUpdate` 多指中止、`panGesture.onEnd` 非单指/缩放保护、`isPhoomUp` 左右浏览回弹及未达阈值取消回弹），保证 `translateX` / `translateY` 与 `dragX` / `dragY`（及底栏按钮联动动画）严格同步；
  - 物理特性：ζ≈0.833、过冲 `<1%`、2% 收敛时间约 `211ms`（旧参数 `damping: 18, stiffness: 220` ≈ `444ms`，`phoom_up` 浏览 `20/240` ≈ `400ms`），回弹更干脆利落。
- **验证与真机交付**：
  - `npm run verify` 通过（TypeScript 校验 + `261 pass / 0 fail`）；
  - 已推送 `c6ca66f` 至 `origin/main` 并完成离线 Release 包构建与在线真机覆盖安装：iPhone 13 Pro Max（`100%` 安装完成，锁屏跳过自动启动）与 iPad Pro 11-inch（复用同源码签名通用 `.app` 安装成功）；模拟器与离线设备未触碰，无活跃图标 journal。

---

## 5. 数据模型、分组契约与分源持久化（Layer 4）

### 5.1 跨目录同词干分组修复（阻断碰撞 Bug）

- `SynologyRawItem` 新增字段 `folderId?: number`。
- `groupSynologyStemAssets(items, options)` 分组键强制包含目录维度：
  - 若 `item.folderId !== undefined`：分组键 = `${item.folderId}:${parsed.stem}`；
  - 若无 `folderId`（兼容单测/历史调用）：分组键 = `${item.folderPath ?? ''}:${parsed.stem}`。
- 资产唯一 ID 升级为：`syno:${space}:${folderId ?? 'path'}:${stemKey}:${primary.id}`。
- **验收断言**：两张不同目录下均名为 `DSC00001.JPG`（及其各自 `.ARW`）的文件，必须各自独立成组，绝对禁止跨目录合并。

### 5.2 分级缩略图字段扩展

`CullAsset` 新增可选字段（向下兼容既有 `uri`）：

```ts
export interface CullAsset {
  // ...既有字段保持不变
  folderId?: number;
  thumbUri?: string;    // 网格 / 胶片条专用（NAS: size=sm/m）
  previewUri?: string;  // 主卡 / 缩放专用（NAS: size=xl）
}
```

### 5.3 状态流转与分源持久化（v1 → v2）

```mermaid
stateDiagram-v2
  [*] --> Unreviewed: 加载范围 (NAS 以 rating==0 为未审)
  Unreviewed --> SessionSkipped: 下滑跳过 (仅内存, 不落盘)
  SessionSkipped --> Unreviewed: 撤销或重进范围
  Unreviewed --> PendingDraft: 左/右/上滑或快捷胶囊 (即时落盘 pending_v2)
  PendingDraft --> Unreviewed: 撤销 / Review 网格救回
  PendingDraft --> CommittedStar: 阶段一提交写回成功 (移除 pending_v2)
  CommittedStar --> Cleaned: 阶段二专门清理成功 (二次确认 delete)
  PendingDraft --> PendingDraft: 部分失败保留原条目等待重试
```

- **统一照片口径（`张`）与全范围总数**：通过 `computeCullAnnotationBreakdown`（`src/lib/photo-cull/cullProgressMetrics.ts`）与 `formatPhotoUnitCount` 统一滑卡台、进度网格与退场抽屉的统计单位为「**张**」（RAW+JPG 同组计为 1 张照片并在辅助文案标注关联文件数）；NAS 范围加载时配合 `Browse.Item method=count` 获取全范围总数，避免仅以已加载页数误导整体进度，同时输出 `1★/3★/4★/5★` 与本机 `留/选/删` 分项计数。
- **全屏缩略图进度定位（`DeckProgressGridModal`）**：点击顶栏进度胶囊打开 4 列虚拟化暗房缩略图网格（`src/components/photo-cull/DeckProgressGridModal.tsx`、`src/lib/photo-cull/progressGridModel.ts`），支持「全部 / 未标注 / 已标注 / 连拍/RAW同拍」筛选、`首张 / 20% / 40% / 60% / 80% / 末尾` 快捷跳转与精确输入张数定位；跨百张跳转时经 `computeDirectSeekWindowOffset` 执行稀疏分段直跳（`shouldSparseSeek`），并支持一键返回跳转前位置与可见行缩略图节流按需解析。

`AsyncStorage` 与 Keychain 存储键按数据源严格拆分，彻底告别旧版混池：

| 存储键名 | 存储介质 | 持久化内容 | 说明 |
| --- | --- | --- | --- |
| `andy_tool_photo_cull_local_reviewed_v2` | `AsyncStorage` | `Record<string, CullDecision>` | 仅保存**本机相册**已显式 `keep` 或已提交完成的记录 |
| `andy_tool_photo_cull_local_pending_v2` | `AsyncStorage` | `Record<string, PendingMutation>` | 本机待提交草稿，每次变更立即落盘（防杀后台丢失） |
| `andy_tool_photo_cull_syno_pending_v2` | `AsyncStorage` | `Record<serverKey, Record<string, PendingMutation>>` | 按服务器 + 账号键隔离保存 NAS 待提交星标草稿；**NAS 已审进度以服务端 `rating > 0` 为唯一事实源，不再落盘易漂移的本地 NAS `reviewedIds`** |
| `andy_tool_photo_cull_camera_presets_v1` | `AsyncStorage` | `CameraReviewPreset[]` | 用户自定义相机评审预设列表 |
| `andy_tool_photo_cull_capsules_v1` | `AsyncStorage` | `QuickCapsule[]` | 快捷标签/星标胶囊配置（沿用既有） |
| `andy_tool_photo_cull_prefs_v1` | `AsyncStorage` | `PhotoCullPrefs`（含 `gestureMode`、`sortOrder`、`nasSpace`、`autoSyncNasRatings`、`lastSession`） | 交互偏好与上次会话筛选上下文 |
| `andy_tool_photo_cull_resume_bookmarks_v1` | `AsyncStorage` | `Record<string, CullResumeBookmark>` | 按范围隔离的断点续审书签（含 `windowStartOffset` / `rawAnchorOffset` / `knownTotalCount`） |
| `andy_tool_photo_cull_recent_nas_scopes_v1` | `AsyncStorage` | `RecentNasScopeEntry[]` | 最近访问的 NAS 目录/相册快速入口（上限 `6` 条） |
| `andy_photo_cull_context_backup_v1` | Keychain (`SecureStore`) | `CompactCullContextBackupPayload`（`<= 1800B`） | 紧凑型整理上下文备份（重装后优先保留 `lastSession` 与最新断点书签，超长自动按序裁减） |
| `andy_nas_server_config_v1` / `andy_nas_server_config_backup_v1` | `AsyncStorage` + Keychain | `NasServerConfig` | NAS 连接配置主存与 Keychain 双写备份（供 `resolveSelfHealingNasConfig` 三级自愈） |
| `andyphonetool.photo_cull.face_guide_seen.v1` | `AsyncStorage` | `'1'` | 验脸与手势引导蒙层已读标记 |
| `andyphonetool.photo_cull.pin_exif_hud.v1` | `AsyncStorage` | `'1' \| '0'` | 常驻单行 `PinnedExifHudStrip` 显示偏好 |
| `andy_tool_photo_cull_time_anchor_v1` | `AsyncStorage` | `TimeAnchorConfig` | 时间基准（相对月龄）列表与显示偏好；纯本机存储，默认空列表，不同步个人日期至仓库或云端 |
| `andy_tool_storage_cache_policy_v1` | `AsyncStorage` | `StorageCachePolicyPrefs` | 全局五档图片缓存配额策略（默认 `512 MB`） |
| `face-detect-cache/face-index-v1.json` | `Paths.cache` | `PersistedFaceIndexPayload` | 端侧人脸特征索引缓存（上限 `2000` 条 / `1.5 MB` / `30 天`，纯数值无隐私字段） |

**旧版 `v1` 迁移策略**：首次启动检测旧键 `andy_tool_photo_cull_reviewed_v1` 时，仅提取非 `syno:` 前缀的条目迁移至 `local_reviewed_v2`；丢弃旧版混入的 `syno:` 本地伪进度（直接由 NAS 服务端真实 `rating` 接管），避免旧版幽灵照片残留。

### 5.4 端侧人脸检测数据结构契约（Layer 3 / P5）

所有坐标均采用**归一化左上角原点 `[0, 1]`**，与既有 `FocusPoint` 及 `computeFittedImageSize` 完全一致：**iOS Swift 层必须在返回前统一将 Vision 左下角原点 `y` 翻转为左上角原点 `1 - y - h` / `1 - eyeY`**，严禁将左下角原点透传到业务层。

```ts
export interface DetectedFace {
  index: number;                // 从左到右（centerX 升序）1-based 序号
  box: { x: number; y: number; width: number; height: number }; // 左上角归一化 [0, 1]
  center: { x: number; y: number };                             // 归一化 [0, 1]
  eyeCenter?: { x: number; y: number };                         // 双眼连线中点 [0, 1]
  leftEyeOpenScore?: number;    // iOS: EAR (约 0.0~0.5); Android: 睁眼概率 (0.0~1.0)
  rightEyeOpenScore?: number;
  yawDeg?: number;
  rollDeg?: number;
  blinkSuspected: boolean;      // 仅非破坏性提醒；大侧脸/过小人脸默认 false 防误报
  confidence: number;
}

export interface FaceDetectionResult {
  assetId: string;
  imageWidth: number;
  imageHeight: number;
  faces: DetectedFace[];        // 已过滤极小噪点并按从左到右排好序
  durationMs: number;
  precision?: 'coarse' | 'full'; // coarse: fastBoxesOnly 首阶段矩形框；full: 完整眼部特征与闭眼评分
}
```

---

## 6. 两阶段提交与专门后置清理（Layer 5 & Layer 6）

### 6.1 阶段一：批量结算提交（Review Queue）

- **本机相册结算**：
  - 支持筛选：`全部` / `待删` / `精选` / `自定义相册`；
  - 支持 3 列暗房网格预览、单张大图复查、单张/批量救回（`RESCUE_PENDING` / `RESCUE_BATCH`）；
  - 提交顺序：先执行目标相册归档（`commitLocalFavoritesAndAlbums`），再一次性调用 `MediaLibrary.deleteAssetsAsync`（仅弹一次系统框移入「最近删除」）。
- **群晖 NAS 结算与后台微批自动上云（`autoSyncNasRatings`）**：
  - 支持筛选：`全部` / `1★ 淘汰` / `3★ 入库` / `4★ 优选` / `5★ 精选`；
  - 按钮文案明确：「同步提交星标（N 组 · 不删除原文件）」；
  - **默认开启微批自动上云**（`autoSyncNasRatings = true`）：待同步草稿达到 **`>= 5` 组**时立即触发 `flushNasPendingCloudSync('batch')`；**`1–4` 组**时按 **`1200ms` 防抖**触发 `flushNasPendingCloudSync('debounce')`；`AppState` 离开 `active`（切后台/锁屏）前自动上云剩余草稿；`DeckProgressGridModal` 顶栏同步展示轻量云状态胶囊（同步中 / 待重试 / 待同步 / 自动同步已关 / `☁️ 已上云`）；
  - 按每组 `synologyItemIds`（整组联动同词干 `.ARW` / `.JPG` / `.MP4` / `M01.XML`）调用 `SYNO.Foto(Team).Browse.Item method=set rating=...`；
  - **容错与续传**：单组失败不影响其他组；仅从 `syno_pending_v2` 移除成功项，失败项保留并提供「一键重试失败项」；若遇到 DSM 会话过期错误（`105/106/107/119`），自动通过 `nasKeychain` 静默重登后继续重试。

### 6.2 阶段二：专门后置清理（D1 方案 B 落地）

- **两大入口**：
  1. **标记完成页承接**：当阶段一星标提交完成、本批包含 `1★` 项、且当前会话**未开启** `starOnlyGuard` 时，展示次级引导按钮「前往清理 `1★` 淘汰照片（N 组）」。
  2. **全库/目录评审筛选**：在 NAS 场景一中将状态筛选切至 `1★ 待清理`，勾选全部或部分条目进入专门清理页。
- **相机评审预设护栏**：
  - 若 `preset.starOnlyGuard === true`（默认值），阶段一完成后仅显示「已完成星标标记，等待下游归档流程处理」，不显示删除按钮。用户可在编辑预设时显式关闭该护栏。
- **高危二次确认机制**：
  1. 强制展示待删清单摘要：**组数 + 展开后的实际文件总数 + 精确总字节大小**（明确列出同词干连带的 `.ARW`/`.HIF`/`.MP4`/`M01.XML` 文件名）；
  2. 醒目安全警示：
     > Synology Photos 删除接口仅在对应共享文件夹或 `home` **已启用 DSM 回收站**时才会将文件移入回收站；若未启用回收站，删除操作将**不可逆且永久清除原文件**。
  3. 要求用户显式勾选「我已确认文件清单与 DSM 回收站状态」后，「确认清理」按钮才可点击；
  4. 执行结果回执：清晰反馈成功组数、释放空间与失败组详情（支持保留失败组重试）。

---

## 7. Synology Photos API 接口契约

> 完整实测版本矩阵、耗时基准、避坑清单（含 `album_id` 越界与 `folder=[id]` 规则）与开源参考见：[synology-photos-api-reference.md](./synology-photos-api-reference.md) 及 App 内调试页 `/tools/synology-api-lab`、`/tools/nas-sync-probe`。

个人空间统一使用 `SYNO.Foto.*`，共享空间统一使用 `SYNO.FotoTeam.*`（均通过 `/webapi/entry.cgi` + 无 Cookie `_sid` 模式调用，复用 `nasKeychain.ts` TLS Pinning 与自动重登）：

| 能力 | 个人 / 共享 API | 关键参数与说明 |
| --- | --- | --- |
| **目录树列表** | `Browse.Folder` (`v1`, `method=list`) | `id`（根为 `0`）、`offset`、`limit`；支持逐级下钻与面包屑 |
| **时间线 / 媒体列表** | `Browse.Item` (`v1`, `method=list`) | `folder_id`（可选，缺省配合筛选全库）、`album_id` 与 `passphrase` 严格互斥（由 `buildSynologyAlbumBrowseKeyParams` 控制防 `120`）、`offset`、`limit`、`sort_by`、`sort_direction`、`additional=["resolution","rating","thumbnail"]` |
| **范围总数统计** | `Browse.Item` (`v1`, `method=count`) | 与 `method=list` 共享目录/相册互斥参数，返回全范围原始文件总数支撑 `computeCullAnnotationBreakdown` 与进度百分比 |
| **单条富元数据** | `Browse.Item` (`v1`, `method=get`) | `id=[primaryId]`、`additional=["resolution","rating","exif","gps","address","video_meta","orientation"]`（DSM `120` 时剥离互斥 `passphrase` 或降级至 `["resolution","exif","gps"]`） |
| **时间线聚合** | `Browse.Timeline` (`v1`, `method=get`) | 支撑全库按年/月/日切片定位 |
| **个人相册列表** | `SYNO.Foto.Browse.Album` (`v1`, `method=list`) | 仅个人空间支持，用于按相册评审 |
| **缩略图拉取** | `Thumbnail` (`v2`, `method=get`) | `type=unit`、`mode=download`、`cache_key`；网格/胶片条传 `size=sm`/`m`，主卡与缩放传 `size=xl` |
| **星标写入（阶段一）** | `Browse.Item` (`v1`, `method=set`) | `id=[...]`（同词干整组 ID JSON 数组）、`rating=0\|1\|3\|4\|5` |
| **删除文件（阶段二）** | `Browse.Item` (`v1`, `method=delete`) / `BackgroundTask.File` | 仅在阶段二高危二次确认后调用，按整组 `synologyItemIds` 传递并核对返回结果 |

> 补充：实际可用版本以各台 DSM 的 `SYNO.API.Info` 返回为准，调用前保持兼容 DSM 7.2+ 常规 `v1/v2` 参数契约。

---

## 8. 分阶段实施路线图（P0–P11）与验收准则

各阶段均按模块边界分步推进并已通过 `npm run verify`（`tsc --noEmit` + 全量单测）与真机实测验收；后续迭代继续遵循中文 Conventional Commit 并及时推送远端分支以便多机协同：

| 阶段 | 核心目标 | 涉及主要文件 | 关键单测与验收准则 |
| --- | --- | --- | --- |
| **P0 · 地基重构** | 登录解耦（移除目录/空间输入）；分源持久化 `v2`（消灭幽灵照片）；`sessionSkippedIds` 仅本轮跳过；`folderId + stem` 分组修复；NAS 默认方案 A 手势与非误导文案 | `src/lib/photo-cull/types.ts`、`cullEngine.ts`、`nasPhotosProvider.ts`、`src/app/tools/photo-cull.tsx`、`tests/toolkit-logic.test.mts` | ① 不同目录同名 `DSC00001.JPG` 不误合并；<br>② 下滑跳过不进 `reviewedIds`，重进可复现，Undo 正常；<br>③ 模拟重启后未提交 `pending_v2` 完整恢复，无幽灵照片；<br>④ NAS 左滑显示 `1★ 淘汰`、右滑生成 `3★` 变更、上滑 `5★`、底栏 `4★` |
| **P1 · 对比手势** | 落地左右边缘单击无标记快速翻看（`0–24%` / `76–100%`）、`Gesture.Exclusive` 双击仲裁、轻触觉与微闪 `<` / `>` 提示、视口锁定协同 | `src/components/photo-cull/SwipeDeckCard.tsx`、`src/app/tools/photo-cull.tsx` | ① 轻点左右边缘切图不改 `pending`/`reviewed`/`history`；<br>② 边缘双击触发放大而非翻两张；<br>③ 放大态下边缘轻触不误切；<br>④ 首尾边界安全无越界 |
| **P2 · 双场景与性能** | NAS 场景一（空间切换 × 时间线/目录树/相册 × 状态筛选）、场景二（相机评审预设增删改与迁移）、游标分页移除 160/180 硬上限、`sm`/`m`/`xl` 缩略图分级与 Relay 并发限制 | `src/lib/photo-cull/nasPhotosProvider.ts`、`localMediaProvider.ts`、`src/app/tools/photo-cull.tsx`、新范围/预设弹窗组件 | ① 登录不填目录即可进入 NAS 整理台；<br>② 预设支持一键进目录且目录缺失不毁登录态；<br>③ 超过 200 张媒体可正常翻页加载；<br>④ 网格/胶片条请求 `sm`/`m` 而非 `xl` |
| **P3 · 专门清理** | 落地 Layer 6 阶段二「`1★ 待清理`」专门清理页：成组文件清单展开、精确总字节、DSM 回收站警示、显式勾选确认、`starOnlyGuard` 护栏与失败重试 | `src/lib/photo-cull/nasPhotosProvider.ts`、`src/app/tools/photo-cull.tsx`、清理确认弹窗组件 | ① 相机预设默认隐藏直接删除；<br>② 清理页完整列出每组 RAW/JPG/XML 副文件；<br>③ 未勾选回收站警示前禁用确认按钮；<br>④ 删除失败项保留可重试 |
| **P4 · 实机触控与撤回体验打磨** | 升级贴边 `26%` 左右 `0ms` 瞬时快翻（`1x` 边缘双击不劫持、放宽拇指容差与 `minDistance(14)`、边界提示与已审暂存角标）；将撤回提示移出飞卡夹缝并融合进固定 `42pt` `StageFooterBar` 右侧大热区胶囊（`46–48pt` 触控高） | `src/lib/photo-cull/zoomMath.ts`、`src/components/photo-cull/SwipeDeckCard.tsx`、`src/app/tools/photo-cull.tsx`、`tests/toolkit-logic.test.mts` | ① `1x` 态左右贴边 `0–26%` / `74–100%` 连点可无延迟连翻多张且绝不误放大，中间 `26–74%` 双击正常 `2.5x` 放大，放大态全屏双击还原 `1x`；<br>② 首尾边界与回看已审照片有明确提示/角标；<br>③ `undoPromptPill` 有效触控高 `>= 46pt` 且上下四周点偏不误触胶囊/画布/底栏；<br>④ 新增与滑卡开始时不出现画布高度跳动 |
| **P5a · 端侧人脸与闭眼检测模块** | 新增本地 Expo 模块 `modules/vision-face-detector`（iOS `Vision.framework` 双眼+EAR+左下角坐标翻转 + `PHAsset`/缓存图支持；Android ML Kit + demo 沙盒 mock）与 `faceZoomMath.ts` 纯函数库 | `modules/vision-face-detector/*`、`src/lib/photo-cull/faceZoomMath.ts`、`src/lib/photo-cull/demoProvider.ts`、`tests/toolkit-logic.test.mts` | ① Swift 层返回左上角 `[0,1]` 坐标且 `centerX` 严格从左到右排序；<br>② 自适应倍率 `[2.0x, 4.8x]` + 双眼锚点经 `clampZoomPan` 不露黑底；<br>③ 闭眼 EAR/概率及大侧脸/小脸防误报单测全绿；<br>④ iOS 真机原生构建通过且单张检测耗时 `<= 25ms` |
| **P5b · 智能验脸巡检与跨图追脸交互** | 接入右下角悬浮 `[🙂 验脸]` 胶囊（防穿透兄弟层）、多人巡检态左右贴边 `26%` `0ms` 切脸、`1x` 中间双击磁吸、顶栏 `🙂 追脸锁` 跨帧匹配与放大态直接判片 | `src/components/photo-cull/SwipeDeckCard.tsx`、`src/app/tools/photo-cull.tsx`、`src/lib/photo-cull/zoomMath.ts` | ① 多人照点击右下角胶囊从最左人脸起逐个巡检，点两侧边缘切上一张/下一张脸，点 `×` 或中间双击回 `1x` 后恢复切照片；<br>② 含闭眼人脸正确展示「疑似闭眼」警示且不自动淘汰；<br>③ 点击右下角悬浮胶囊不穿透触发右边缘切图；<br>④ 开启 `🙂 追脸锁` 切卡自动追焦同行主角脸部 |
| **P6a · 断点续审与退场同步闭环** | 持久化 `lastSession` 与按范围隔离的断点续审书签（`anchorAssetId` + 时间戳顺延兜底 + 跨页深自动续拉 + `sessionSkippedIds` 保留）；首页「最近审过」快切与底部 `StickyResumeBar`（一键续审 + 一键同步）；退滑卡台有草稿弹出底部 `DeckExitConfirmSheet`；`Deck ↔ Review` 原路返回且提交完原地变身 `▶ 继续评审` | `src/lib/photo-cull/types.ts`、`cullPersistence.ts`、`cullEngine.ts`、`src/components/photo-cull/DeckExitConfirmSheet.tsx`、`src/app/tools/photo-cull.tsx`、`tests/toolkit-logic.test.mts` | ① 评到一半退滑卡台或退出工具页再进，自动恢复原数据源/空间/目录/相册并定位至上次断点；<br>② 有未同步草稿退出滑卡台触发底部轻抽屉，支持「立即同步并退出」「同步并继续审」「暂存退出」「取消」；<br>③ 从复查页提交完毕后原地直接点 `▶ 继续评审` 返回牌桌，不丢游标 |
| **P6b · 全链路拇指可达主控舱** | NAS 滑卡底栏去重整合为单层高可达主控舱（左下 `⌄ 暂离` + `4★优选` 突出 + 长按 `待标星` 同步）；顶栏精简为进度胶囊并带续审 `回首张` 条；右下角 `[🙂 验脸]` 就近接入 `[🔒 追脸]` 开关；保留底部 Phoom 进度缩略图胶片条常驻展示并直观显示 `1★/3★/4★/5★` 进度角标；复查大图底部就地改判 `1★/3★/4★/5★` | `src/components/photo-cull/FaceInspectFloatingPill.tsx`、`BurstFilmstrip.tsx`、`AssetPreviewModal.tsx`、`src/app/tools/photo-cull.tsx`、`tests/toolkit-logic.test.mts` | ① NAS 底栏不再重复堆叠两排星标与撤回；<br>② 底部 Phoom 进度缩略图条常驻直观反馈已标星/待删/跳过进度；<br>③ 单手拇指在屏幕下半区可完成暂离、4★优选、追脸锁开关与复查大图就地改星级 |
| **P7 · 范围竞态修复、可见会话与登录态自愈**（`4c728c6` / `2939853` / `b5c732a` / `9ba6385`） | 修复个人相册 `album_id` 与 `passphrase` DSM `120` 参数互斥并补共享空间顶层目录回退；`requestEpochRef` 竞态隔离与报错清池；外显 `NasSessionStatusBar` 退出清缓存；`synology-securesignin://` 直拉与 `AppState` 剪贴板 6 位 OTP 自动登录；双写 Keychain 连接备份与 `resolveSelfHealingNasConfig` 三级自愈恢复 | `src/lib/photo-cull/nasPhotosProvider.ts`、`cullEngine.ts`、`src/components/NasLoginStatusCards.tsx`、`src/lib/synology/nasKeychain.ts`、`formEncoding.ts`、`secureSignInLauncher.ts`、`tests/nas-persistence-recovery.test.mts` | ① 个人相册浏览不触发 DSM `120` 参数互斥；<br>② 快速切换范围不串池、失败即时清空旧候选池；<br>③ 从 Secure SignIn 切回前台自动填入并提交新增 6 位 OTP；<br>④ 模拟丢失 `AsyncStorage` 后可经 Keychain 备份无损恢复配置 |
| **P8 · 验脸上下分治、引导浮层、EXIF 与滑动预取**（`e62cb96`） | 多人脸巡检态左右 `26%` 按垂直 `50%` 上下分治（上切脸 / 下切图保持追焦，单脸全边切图）；新增三页签 `CullGestureGuideOverlay` 引导蒙层；落地暗房 `PhotoInfoOverlay` + `PinnedExifHudStrip` + `PhotoMetadataLruCache(128)`；新增 `slidingWindowPrefetch` 方向感知分级预加载与 `imageCacheManager` | `src/lib/photo-cull/gestureGuideModel.ts`、`photoMetadata.ts`、`photoMetadataFetcher.ts`、`slidingWindowPrefetch.ts`、`imageCacheManager.ts`、`src/components/photo-cull/CullGestureGuideOverlay.tsx`、`PhotoInfoOverlay.tsx`、`tests/photo-cull-face-burst-guide.test.mts`、`photo-cull-metadata.test.mts`、`photo-cull-sliding-window.test.mts` | ① 多人照上半区 `0ms` 切脸、下半区 `0ms` 切图并保持追焦；<br>② `?` 随时呼出三页签蓝图浮层且首次验脸自动展示一次；<br>③ EXIF/GPS 面板支持基线秒开、慢快门/高感诊断与地图跳转；<br>④ `lan`/`relay`/`local` 按对应并发与保护窗口预取回收 |
| **P9 · 上下文保留、微批自动上云与全屏进度定位**（`77b296e`） | 保留登录筛选上下文并双写 Keychain 紧凑备份（`COMPACT_CULL_CONTEXT_BACKUP_V1_KEY`，`<= 1800B`）；默认开启 `autoSyncNasRatings` 微批自动上云（`>=5` 立即 / `1–4` `1200ms` 防抖 / 退后台触发）；新增 `DeckProgressGridModal` 4 列缩略图进度定位与 `computeDirectSeekWindowOffset` 跨百张稀疏直跳 | `src/lib/photo-cull/cullPersistence.ts`、`progressGridModel.ts`、`src/components/photo-cull/DeckProgressGridModal.tsx`、`src/app/tools/photo-cull.tsx`、`tests/photo-cull-progress-and-sync.test.mts` | ① Keychain 备份严格控制在 `<= 1800` UTF-8 字节；<br>② 连续标星满 5 组立即上云、不足 5 组 1.2s 防抖自动同步且退后台补发；<br>③ 进度网格支持筛选、百分比直跳与跨百稀疏分段加载并可一键回原点 |
| **P10 · 存储治理、防双倍缓存与验脸两阶段加速**（`11a943a` / `8912eca`） | `resolveImageViewCachePolicy` 消除 `nas-tls-cache` 双倍磁盘 `.img` 复制并联动本地存储治理中心；`VisionFaceDetector` 新增 `fastBoxesOnly` 两阶段加速（`<15ms` 矩形框先聚焦 + 后台特征点升级）；升级 `FaceDetectionLruQueue`（并发 `2` / LRU `512`）与 `face-detect-cache/face-index-v1.json` 持久化特征索引（`2000` 条 / `1.5 MB` / `30` 天，零隐私字段） | `src/lib/storage/storagePolicy.ts`、`src/lib/photo-cull/imageCacheManager.ts`、`faceIndexPolicy.ts`、`faceIndexStore.ts`、`faceDetectionQueue.ts`、`modules/vision-face-detector/*`、`tests/storage-policy-and-health.test.mts`、`face-detection-accel-and-cache.test.mts` | ① `file://.../nas-tls-cache/` 仅走 `expo-image` 内存缓存；<br>② `coarse` 结果不覆盖 `full` 且不落盘；<br>③ `face-index-v1.json` 严禁含 `filename`/`uri`/路径，且受条数/体积/TTL 约束；<br>④ 切图命中索引 `0ms` 复用无需重算 |
| **P11 · 统一标注口径、手动放大同位对比与全局五档缓存**（`f5a47be` / `61e876c` / `da2fabe`） | `computeCullAnnotationBreakdown` + `Browse.Item method=count` 统一全入口 `张` 统计口径与全范围总数；手动放大态（`scale > 1.05`）支持贴边 `26%` 全高 `0ms` 切图与 `evaluateManualZoomCarryOver`（`智能同位 / 已锁同位 \| Nx · 还原`）跨图对比；接入全局设置中心与 `IMAGE_CACHE_PRESETS_MB` 五档限额（默认 `512 MB`）全模块同源同步 | `src/lib/photo-cull/cullProgressMetrics.ts`、`zoomMath.ts`、`gestureGuideModel.ts`、`src/components/photo-cull/SwipeDeckCard.tsx`、`DeckProgressGridModal.tsx`、`src/lib/storage/storagePolicy.ts`、`tests/photo-cull-progress-metrics.test.mts`、`photo-cull-manual-zoom-compare.test.mts` | ① 滑卡台、进度网格与退场抽屉统一按「张」计（RAW+JPG 同拍计 1 张）并展示分项标注；<br>② 手动放大态边缘 `26%` `0ms` 切图，相近照片自动同位保持、差异过大自动还原 `1x` 并轻提示；<br>③ 图片缓存五档预设 `[128, 256, 512, 1024, 2048]` MB（默认 `512 MB`）与设置中心/存储中心实时同源同步 |

### 多机协同与提交规范

- 每个 P0–P11 子阶段验收通过后，运行 `npm run verify` 并提交清晰的中文 Conventional Commit，及时推送远端分支以保持多台开发机同步。
- 若本机或他机同时更新原生模块（如 `modules/`），切换设备后按 `docs/setup.md` 与 `npm run tool` 执行对应构建。

---

## 9. 跨设备扫码接续与 NAS 云端分片同步（P12）

在 `SYNO.Foto` / `SYNO.FotoTeam` 审片会话之外，新增独立的 `SYNO.FileStation` 会话与每设备分片文件，实现 iPhone ↔ iPad 间的无冲突续审与零手动输入初始化：

- **独立 FileStation 会话与凭据边界**：`src/lib/synology/nasKeychain.ts` 将 `SynologySessionName` 扩展为 `'DownloadStation' | 'Foto' | 'FileStation'`（会话键 `andy_nas_fs_sid_v1`），复用共享密码与可信设备 `device_id` 按需惰性登录，遇 `105/106/107/119` 自动静默续期并重试一次。`src/lib/synology/fileStationClient.ts` 通过 `NasTlsClient.getTextAsync` + `uploadSynologyMultipart`（`application/json`）读写同步 JSON，**严禁**走 `downloadToCacheAsync` 图片缓存或打印原始正文。
- **每设备独立 JSON 分片**：同步路径为 `/home/.andyphonetool/sync/devices/<deviceId>.json`（设备身份持久化于 `andy_sync_device_identity_v1`，受存储治理保护不参与 L3 清理）。分片仅含 `schemaVersion: 1`、`bookmarks`（仅 `source === 'synology'`，上限 24 条，`sessionSkippedIds` 尾截 500）、`cameraPresets`（按 `id` 结合 `updatedAt` / `deletedAt` tombstone LWW 合并）、`recentNasScopes`（去重保留 6 条，合并时**保留本机已解锁相册 `passphrase`**）与脱敏后的 `lastNasSession`；严禁包含 `passphrase`、`synoPending`、URL 或 `_sid`。
- **拉取/推送时机与内存 `mtime` 缓存**：`src/lib/photo-cull/nasCullSyncRuntime.ts` 维护按 `${serverKey}::${fileName}` 隔离的 `mtime` 缓存，仅下载变更分片。`src/app/tools/photo-cull.tsx` 在初始水合完成、回前台（≥8s 节流）及进入 NAS 滑卡台时静默拉取；在滑卡书签变更（6s 防抖）、退出 `deck -> home`、预设增删改置顶及退后台时异步推送（离线或 `105/402` 权限不足静默跳过不阻断手势）。
- **自动跳转最新进度 + 一键撤回**：若远端同 `scopeKey` 分片的 `updatedAt` 新于本机对比基准且解析位置不同（`resolveAutoJumpDecision` 复用 `resolveResumeDeckIndex` 三级游标解析），自动跳转至 `targetIndex` 并在滑卡台顶部弹出 10s 可关闭浮条（`已自动同步至 <设备名> 最新进度（第 X / Y 张）` + **`撤回原位置`** 按钮）。
- **跨端扫码接续入口**：整理台数据源切换条下方提供 `跨端扫码同步` 与 `扫码接续` 快捷入口，拉起 `<DeviceHandoffModal />` 完成局域网免密直传（L2 `AES-256-GCM`）或离线 6 位口令单码（L1 `PBKDF2`），接收端独立签发新 `_sid` 并即时刷新本机预设、范围与云端分片。

---

## 10. 画布显示与布局定制（`DeckDisplayConfig` / `DeckDisplaySheet`）

为兼顾沉浸看图与专业审片，滑卡台支持通过纯模型 `src/lib/photo-cull/deckDisplayModel.ts` 与轻量抽屉 `src/components/photo-cull/DeckDisplaySheet.tsx` 实时定制画布填充、宽度、浮层与工具栏密度，配置持久化于 `AsyncStorage` 键 **`andyphonetool.photo_cull.deck_display_v1`**（并与 `andyphonetool.photo_cull.pin_exif_hud.v1` 保持 `showExifHud` 双向镜像同步）：

- **三档图片填充模式（`imageFit`）**：
  - `contain`（**完整原图**，默认）：保留全画幅比例不裁切；
  - `cover`（**铺满裁切**）：铺满画布并居中裁切溢出边缘；
  - `smart`（**同向自动**）：仅当图片与画布同向（横对横 / 竖对竖）且 `cover` 裁切损失 `≤ 18%` 时自动铺满，否则回退 `contain`。
  - 进入「追脸验焦」巡检态时自动强制回退 `contain`，确保五官与眼部框定位准确。
- **两档画布宽度（`stageWidthMode`）**：
  - `full`（**贴边全宽**，默认）：移除宽屏 `maxWidth` 限制，`stageSideInset = 0` 且卡片无边框直角贴边，最大化可视面积；
  - `framed`（**卡片留边**）：保持宽屏居中 `photoStageMaxWidth` 与 `10pt` 左右留边圆角画框。
- **黑边半透明悬浮 HUD（`floatOverlaysInStage`，默认 `true`）**：
  - 接续横幅（`showResumeBanner`）、跨端自动跳转提示（`showCloudAutoJumpToast`）与常驻 EXIF 参数条（`showExifHud`）改为半透明深色胶囊（`rgba(11, 13, 18, 0.74–0.78)`）绝对定位叠入 `deckStage` 上/下黑边，零额外纵向高度挤压；同步透传 `topOverlayInset` / `bottomOverlayInset` 给 `SwipeDeckCard` 并自动上移 `FaceInspectFloatingPill`（`bottom: 46`），确保与 EXIF 参数条互不遮挡。
  - 关闭后回退为画布外上下堆叠布局（兼容传统视图）。
- **精简顶栏与工具栏密度**：
  - **顶栏（`topBarMode`）**：默认 `compact`，仅保留返回、标题、进度胶囊与新增 **`options-outline`「显示与布局」按钮**（原 `?` 手势说明已收纳至抽屉内）；`modeChip`、未锁定的 `zoomLockPill` 与健康 `cloudSyncPill` 下沉至抽屉，但**同步中/待重试/待上云**及**已锁定倍率/追脸锁**仍自动浮现于顶栏避免隐藏关键状态。
  - **胶片条（`filmstripMode`）**：支持 `always`（始终，默认）/ `burst_only`（仅连拍）/ `hidden`（隐藏）。
  - **底部操作栏（`actionDockMode`）**：支持 `full`（完整图文，默认）/ `icons_only`（紧凑图标，隐藏图标下文字保留无障碍标签）/ `hidden`（纯手势，右下角保留轻量 `已标 N` 浮标用于 1 键打开退出或同步抽屉）。
  - **信息开关与兜底**：`showFacePill` 控制人脸闭眼胶囊，`showCardBadges` 控制画布角标，`showMetaFooter` 控制底部文件信息行（隐藏时若存在历史动作，左下角保留轻量 `撤回` 浮标确保撤销始终可达），`localAlbumDockDefaultOpen` 控制本机相册快捷坞默认展开态。
- **三大内置预设**（修改任一细项自动重算为 `custom`）：

| 预设 | `imageFit` | `stageWidthMode` | `floatOverlaysInStage` | `topBarMode` | `showExifHud` | `showMetaFooter` | `filmstripMode` | `actionDockMode` |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **均衡审片（`balanced`，默认）** | `contain` | `full` | `true` | `compact` | `false` | `true` | `always` | `full` |
| **沉浸看图（`immersive`）** | `smart` | `full` | `true` | `compact` | `false` | `false` | `burst_only` | `icons_only` |
| **专业全显（`professional`）** | `contain` | `framed` | `false` | `full` | `true` | `true` | `always` | `full` |

- **实时预览抽屉（`<DeckDisplaySheet />`）**：采用较轻半透明遮罩（`rgba(0,0,0,0.35)`），调整任一选项时背后画布即时响应；iPad 宽屏以底部居中浮动圆角卡片展示（`maxWidth: 520`）。从抽屉内打开手势说明时会先收起本抽屉再弹出 `CullGestureGuideOverlay`，避免 iOS 双 Modal 冲突。

---

## 11. 已标注照片快速核对与一键纠错闭环（`RETAG_ASSET` / `CullAuditStageModal`）

为解决 NAS 自动上云后复查页出现「空窗」以及已标注照片难以批量扫视纠错的痛点，在 `src/lib/photo-cull/cullEngine.ts`、`src/components/photo-cull/CullAuditStageModal.tsx` 与复查/进度/清理弹窗之间建立了完整的核对与一键改标闭环（基线 commit `8de9c8d`）。

### 11.1 已标注数据合并与筛选纯函数（`src/lib/photo-cull/cullEngine.ts`）

- **复查页数据源模式（`reviewSourceMode`）**：`src/app/tools/photo-cull.tsx` 提供 `'annotated' | 'pending'` 两种模式，**默认值为 `'annotated'`**；顶部分段控件在「`全部已标`」与「`待同步`（NAS）/ `待提交`（本机）」间切换，确保已上云星标与本地未提交草稿同页可查。
- **核心纯函数与类型**：
  - `AnnotatedReviewEntry`：统一描述已标注照片（`assetId`、`asset`、`decision`、`starRating?`、`targetAlbumName?`、`isPendingSync`、`isCloudSynced`、`updatedAt`）。
  - `buildAllAnnotatedEntries`：合并已加载资产中 NAS 已上云星标（`rating > 0`）、本机/演示已审记录（`reviewedIds` 中非 `'skip'`）及全部 `pendingMutations` 草稿，按 `updatedAt` 降序排列；NAS 模式下若 `pendingMutations` 中存在 `starRating === 0`（撤回星标）则从已标注集合排除，避免已撤回条目滞留列表。
  - `matchesAnnotatedReviewFilter`：覆盖 `all`、`star_1`（`1`）、`star_3`（兼容 `2` 或 `3`）、`star_4`（`4`）、`star_5`（`>= 5`）、`star`（`> 0`）、`trash`、`keep`、`album`（排除默认 `光筛精选`）、`favorite` 筛选口径。
  - `computeAnnotatedTabCounts`：按上述口径实时汇总各筛选 Tab 数量。

### 11.2 幂等改标状态机（`RETAG_ASSET`）

- `cullDeckReducer` 新增 `RETAG_ASSET` action（`{ assetId, asset, target, now? }`），支持在不离开当前筛选视图的情况下对任意资产幂等改标，并完整记录 `history`（`prevIndex`、`prevDecision`、`prevAssetRating`、`prevPending`、`newPending`）以支持 `UNDO` 回退：
  - **NAS 星标分支（`kind: 'nas_star'`，`starRating: 0 | 1 | 3 | 4 | 5`）**：
    - 设为 `0` 时：从 `reviewedIds` 删除，将 `state.assets` 中对应项 `rating` 置为 `0`，并写入 `{ decision: 'skip', starRating: 0 }` 的 `pendingMutations` 待同步回云端。
    - 设为 `1 / 3 / 4 / 5` 时：经 `mapNasRatingToDecision` 映射决策并写入/更新 `reviewedIds` 与 `pendingMutations`（文案保持 `1★ 淘汰` / `3★ 入库` / `4★ 优选` / `5★ 精选`）。
  - **本机/演示分支（`kind: 'local_decision'`，`decision: 'keep' | 'trash' | 'favorite' | 'unreviewed'`，可选 `targetAlbumName`）**：
    - 设为 `'unreviewed'` 时：移除 `reviewedIds` 与 `pendingMutations`，记入 `kind: 'rescue'` 历史。
    - 设为 `'trash' | 'favorite'` 或指定 `targetAlbumName` 时：更新 `reviewedIds` 并创建/覆盖 `pendingMutations`；纯 `'keep'`（无自定义相册）仅写入 `reviewedIds` 并清除旧 pending 草稿。
- `src/app/tools/photo-cull.tsx` 的 `handleRetagAsset` 在派发 `RETAG_ASSET` 后，同步维护 NAS `allAssets` 的 `rating` 与 `postCommitOneStarAssets` 待清理候选池（改标为 `1★` 加入或更新，改出 `1★` 立即移除），并上报脱敏事件 `cull.audit.retag`。

### 11.3 沉浸式连续核对舞台（`src/components/photo-cull/CullAuditStageModal.tsx`）

- **会话快照防漂移**：弹窗打开时锁定 `sessionEntries` 快照并维护 `localOverrides` 本地即时回显，避免改标使当前照片移出原筛选条件后触发数组下标漂移、吞掉紧邻照片。
- **手势与交互**：
  - 左右轻滑或点击左右边缘热区在当前筛选列表内连续切图；支持双指 `1x–5x` 捏合缩放、双击 `2.5x` 放大/复位；未放大态下滑关闭并回调 `onClose(lastAssetId)`。
  - **默认开启自动推进**：顶栏开关 `autoAdvance` **默认 `true`**（展示「`⚡ 自动下一张`」），改标后约 `180ms` 自动切至下一张；点击可切换为「`留在本张`」。
  - **底部一键改标栏**：NAS 模式提供 `0★ 撤回`（短标 `0★撤`）、`1★ 淘汰`（`1★删`）、`3★ 入库`（`3★留`）、`4★ 优选`（`4★优`）、`5★ 精选`（`5★选`）；本机/演示模式提供 `撤回未审`、`待删`、`保留`、`精选`。
  - **底栏辅助操作**：提供「上一张 / 下一张」按钮、参数浮层入口 `onOpenInfo`；当 `onUndo` 存在且 `undoCount > 0` 时展示「`撤销`」，否则在传入 `onJumpToDeck` 时展示「`去主舞台`」跳转回牌桌并定位该张照片。
- **Props 契约（`CullAuditStageModalProps`）**：`visible`、`source`、`filterLabel`、`entries`、`initialAssetId`、`undoCount?`、`mapAssetUri`、`onRetag`、`onUndo?`、`onOpenInfo?`、`onJumpToDeck?`、`onClose`。

### 11.4 全链路联动入口

| 入口组件 | 新增 Prop / 入口 | 行为说明 |
| --- | --- | --- |
| `src/components/photo-cull/DeckProgressGridModal.tsx` | `onOpenAnnotatedReview?: () => void` | 当 `onOpenAnnotatedReview` 存在且 `breakdown.loadedAnnotatedCount > 0` 时渲染「`核对已标 (N)`」按钮；点击关闭进度网格并切至复查页（`reviewSourceMode = 'annotated'`、`reviewTab = 'all'`） |
| `src/app/tools/photo-cull.tsx`（复查页） | 「`逐张核对`」按钮 / 网格点选 | 展示当前筛选列表总数并在任意非多选态下直接拉起 `CullAuditStageModal`（`setAuditStageState({ open: true, initialAssetId })`） |
| `src/components/photo-cull/NasOneStarCleanupModal.tsx` | `onPreviewAsset?: (asset: CullAsset) => void` | 点击候选卡片缩略图触发 `onPreviewAsset?.(cand)`，拉起 `CullAuditStageModal` 大图核对 |
| `src/components/photo-cull/NasOneStarCleanupModal.tsx` | `onRescueThreeStar?: (asset: CullAsset) => void` | 仅在 `!starOnlyGuard` 且传入回调时显示「`救回3★`」按钮；点击调用 `handleRetagAsset` 改标为 `3★ 入库` 并立即将该组移出待清理池 |

---

## 12. 统一几何预算驱动的自适应空间规则引擎（v3）

v3 将主审片台（`src/app/tools/photo-cull.tsx`）与连续核对舞台（`src/components/photo-cull/CullAuditStageModal.tsx`）统一收口至零 React / RN / Expo 依赖的纯函数空间规则引擎 `src/lib/photo-cull/adaptiveStageLayout.ts`（核心函数均标注 `'worklet';`）与跨平台原生玻璃封装 `src/components/ui/LiquidGlassSurface.tsx`（详见 `docs/design-system-and-tokens.md` 第 7 节）。

### 12.1 三条正交法则

1. **法则 1 · 肌肉记忆锚点法则**：主控坞位置（`dockPlacement`）**仅依据视口宽高与比例决定，绝不随单张照片横竖跳变**。满足 `viewportW > viewportH * 1.08 && viewportW >= 560` 时固定为右侧垂直拇指轨 `'right_rail'`（宽度 `56pt`）；其余竖屏、方屏或窄分屏固定为底部居中悬浮岛 `'bottom_island'`（限宽 `520pt`，`Math.max(240, Math.min(520, viewportW - safeLeft - safeRight - 24))`）。
2. **法则 2 · 天然留白预算法则**：基于 `contain` / `cover` 实算照片包围盒 `photoRect` 与四边留白 `slackX` / `slackY`（异常/0 宽高稳妥退回视口大小且 `slack = 0`），按留白预算决定次级组件形态：
   - **胶片条 `filmstripMode`**：`'hidden' | 'horizontal_bar' | 'vertical_rail' | 'collapsed_chip'`；留白不足且非连拍、未手动展开时折叠为 `28pt` 微胶囊；连拍（`isBurst`）或手动展开时浮现紧凑条并支持收起。
   - **元数据 `metaMode`**：`'hidden' | 'full' | 'compact_chip' | 'left_card'`；`bottom_island` 态按 `slackY >= 164` 展开完整行或折叠短微签，`right_rail` 态按 `slackX >= 140` 展开左侧参数卡或折叠微签。
   - **EXIF 参数联动**：`showExifInLeftRail`（`right_rail` 且 `slackX >= 140`）与 `showExifInBottom`（`bottom_island` 且 `slackY >= 164`）。
3. **法则 3 · 光学交叠与动态热区排除法则**：基于 `photoRect` 与各悬浮组件实际包围盒（含安全区 `insets`）逐项计算 `overlapsPhoto`（`topHeader` / `bottomDock` / `rightRail` / `filmstrip` / `metaFooter`），经 `resolveHudGlassStyle(overlapsPhoto)` 自动切档 `'regular'`（无交叠黑边档）或 `'clear'`（叠图高透档）；同时输出 `exclusions`（`topExclusionH` / `bottomExclusionH` / `leftExclusionW` / `rightExclusionW`），当 `hudVisible === false` 时排除框全置 `0` 而几何 `overlapsPhoto` 保持稳定，避免切档闪烁。

### 12.2 `adaptiveStageLayout.ts` 阈值与常量表

| 常量 | 数值 | 作用 |
| --- | ---: | --- |
| `DOCK_RIGHT_RAIL_RATIO` | `1.08` | 触发右侧竖轨 `'right_rail'` 的视口宽高比下限 |
| `DOCK_RIGHT_RAIL_MIN_WIDTH` | `560` | 触发右侧竖轨的最小视口宽度（pt） |
| `BOTTOM_ISLAND_MAX_WIDTH` | `520` | 底部悬浮操作岛最大宽度（pt） |
| `RIGHT_RAIL_WIDTH` | `56` | 右侧垂直操作轨固定宽度（pt） |
| `TOP_HEADER_HEIGHT` | `44` | 分体玻璃顶栏胶囊计算高度（pt） |
| `BOTTOM_DOCK_HEIGHT` | `60` | 底部操作岛计算高度（pt） |
| `FILMSTRIP_BOTTOM_MIN_SLACK_Y` | `132` | 底岛态自动展开横向胶片条的最小纵向留白（pt） |
| `FILMSTRIP_LEFT_MIN_SLACK_X` | `96` | 右轨态自动展开垂直胶片列的最小横向留白（pt） |
| `META_BOTTOM_FULL_MIN_SLACK_Y` | `164` | 底岛态展开完整元数据行 / EXIF 的最小纵向留白（pt） |
| `META_LEFT_FULL_MIN_SLACK_X` | `140` | 右轨态展开左侧参数卡 / EXIF 的最小横向留白（pt） |

### 12.3 双轴 `BurstFilmstrip`

`src/components/photo-cull/BurstFilmstrip.tsx` 在保持既有 props 100% 向后兼容的前提下新增双轴与嵌入能力：

- `orientation?: 'horizontal' | 'vertical'`（默认 `'horizontal'`）：竖轨宽屏态切换为左侧垂直 `ScrollView` 缩略图列（`gap: 6`，邻近 `40×40` / 连拍 `44×44`），配合 `maxHeight` 限制高度；
- `collapsed?: boolean`：渲染 `28pt` 微胶囊（`胶片 X/Y ▾`，连拍态琥珀高亮 `连拍 X/Y ▾`），点击触发 `onToggleExpand?.()`；
- `showCollapseAction?: boolean`：空间紧张但用户手动展开时保留轻量 `收起 ▴` 按钮；
- `glass?: boolean`：透明无黑底模式，自然嵌入外部 `<LiquidGlassSurface />`；
- `hideHeader?: boolean`：可选隐藏顶部标题行（`showCollapseAction && onToggleExpand` 仍保留收起入口）。

### 12.4 热区动态排除、缩放退避与纯净看图

- **`src/lib/photo-cull/zoomMath.ts`**（向后兼容扩展）：
  - 新增 `isTapInCenterSafeZone(tapX, viewportW)`（判定中间 `[26%, 74%]` 安全区）；
  - 新增 `isTapInExclusionZone({ tapX, tapY?, viewportW, viewportH?, topExclusionH?, bottomExclusionH?, leftExclusionW?, rightExclusionW? })`；
  - `shouldFailDoubleTapOnTouchDown` 与 `evaluateEdgeTapNavigation` 新增可选排除框参数：触点命中悬浮 HUD 排除框时分别返回 `false` / `{ action: 'ignore' }`，杜绝误翻图与误放大。
- **`src/components/photo-cull/SwipeDeckCard.tsx`**（新增可选 props）：
  - `zoomSV?: SharedValue<number>`：通过 `useAnimatedReaction` 在 UI 线程镜像主卡 `scaleSV.value`（仅 `isTop` 写入）；
  - `edgeTapExclusions`：同步至 4 个共享值并在 `doubleTap.onTouchesDown` / `singleEdgeTap.onEnd` 内执行排除判定；
  - `onCenterTap?: () => void`：`1x` 非拖拽/非捏合态单击中间 `[26%, 74%]` 安全区时切换纯净看图显隐。
- **120ms 自动淡出退避**：当 `zoomSV > 1.05` 或发生拖拽/捏合时，通过 UI 线程 `useAnimatedReaction` + `withTiming(..., { duration: 120 })` 淡出**外层** `Animated.View` 容器并置 `pointerEvents="none"`，避免遮挡细节且规避 `GlassView.swift` 初始挂载 `opacity: 0` 陷阱。

### 12.5 续审胶囊自动退场

- 悬浮态下的「已接续第 N 张」提示改为居中紧凑玻璃胶囊；
- 游标相对触发位置**移动 1 张**或显示满 **`4.5s`（`4500ms`）**后自动退场（同时支持手动点击提前关闭），减少常驻遮挡。

### 12.6 `hudChromeMode` 切换与配置同步

- `DeckDisplayConfig`（`src/lib/photo-cull/deckDisplayModel.ts`）新增 `hudChromeMode: 'floating' | 'docked'`，展示文案常量 `DECK_HUD_CHROME_LABELS`：`{ floating: '自适应悬浮', docked: '传统分栏' }`。
- 内置预设：`balanced`、`immersive` → `'floating'`；`professional` → `'docked'`；旧版持久化数据缺失该字段时统一回退 `'floating'`。
- `src/lib/photo-cull/nasCullSync.ts` 的 `DEFAULT_SYNC_DECK_DISPLAY`、预设模板与 `sanitizeDeckDisplayForSync` 已同步该字段。
- 用户可在 `DeckDisplaySheet`（「画布显示」→「界面形态」）与 `src/app/settings.tsx`（「显示与布局」展开细项 →「界面形态」）中实时切换。

### 12.7 `CullAuditStageModal` 同构全屏设计

`src/components/photo-cull/CullAuditStageModal.tsx` 与主审片台保持同构架构（现有必填与可选 props 签名 100% 不变）：

- **全屏暗房画布**：移除顶/底留边内边距，手势舞台铺满整个视口；
- **分体玻璃顶栏**：左上胶囊承载关闭与范围标题，右上胶囊组（`LiquidGlassContainer`）承载进度计次与「自动下一张 / 留本张」开关；
- **法则 1 锚点改标坞**：横宽屏（`right_rail`）在右侧渲染 `56pt` 垂直玻璃操作轨（上下翻页 + 一键改标）并在左下角放置紧凑信息/撤销/主舞台胶囊；竖/方屏（`bottom_island`）在底部居中渲染限宽 `520pt` 玻璃操作岛；各表面均按 `stageLayout.overlapsPhoto` 自动切换 `'regular' | 'clear'`；
- **同构手势与退避**：使用 `isTapInExclusionZone` / `isTapInEdgeZone` / `isTapInCenterSafeZone` 处理边缘 `0ms` 翻图与中央单击切换 HUD，缩放/拖拽期间外层 HUD 容器按 `120ms` 自动淡出退避。

---

## 13. v4：暗房纵向胶片表、全量组件显隐矩阵与实时布局蓝图

v4 针对横屏审片时横图留白不足导致胶片表被隐藏、组件显隐粒度偏粗以及设置抽屉缺少所见即所得反馈的问题，完成几何策略、`BurstFilmstrip`、配置模型与交互蓝图四项协同升级。

### 13.1 横屏纵向胶片表默认常驻与方向策略

- **`filmstripLandscapePolicy`（三态）**：横屏 `right_rail` 态下默认改为 **`'always_vertical'`（常驻纵向表）**，即使横图导致左右留白 `slackX < 96` 仍保持左侧纵向胶片表常驻，并如实计算 `overlapsPhoto.filmstrip` 驱动玻璃透明档切换；其余两态为 `'slack_auto'`（留白充足展开，不足折叠为微胶囊）与 `'collapsed'`（默认折叠）。
- **`filmstripOrientation`（三态）**：支持 `'auto'`（随方向自动：横屏纵向 / 竖屏横向）、`'vertical'`（固定纵向，保护 `leftExclusionW`）与 `'horizontal'`（固定横向，保护 `bottomExclusionH` 并避开右侧拇指轨）。
- **排除热区与顶栏收窄**：`adaptiveStageLayout.ts` 在 `vertical_rail` 时按 `safeLeft + 10 + VERTICAL_FILMSTRIP_WIDTH + 6`（`safeLeft + 84`）计算 `leftExclusionW`；`docked` 模式亦尊重 `filmstripOrientation === 'vertical'`；当 `showTopProgressChip`、`showTopModeChip`、`showZoomLockBadge` 全关时收窄顶栏交叠盒并保留左上最小返回胶囊 `topExclusionH`。

### 13.2 `BurstFilmstrip` 暗房升级与一键收折覆盖态

- **双轴窗口容量**：非连拍邻近胶片窗口扩展为**纵向 25 帧**（半径 12、`54×50` 槽位）与**横向 15 帧**（半径 7），覆盖连续快筛与连拍比对上下文。
- **自动居中平滑滚动**：挂载或换向/重展开首帧无动画直达当前帧防跳跃，切图时通过 `requestAnimationFrame` + `scrollTo` 平滑将激活帧居中。
- **片门琥珀指示条与微进度线**：新增 `showFrameIndicator`（默认 `true`），在当前激活帧绘制琥珀金片门指示条；并配微进度线直观反映当前批次进度比例。
- **一键收折覆盖态**：主审片台以三态 `filmstripUserOverride: 'auto' | 'expanded' | 'collapsed'` 接管用户临时收折（切换布局策略或离开牌桌时自动重置 `'auto'`）。收折后纵向模式以精致侧边拉手贴附左缘并释放 `leftExclusionW`，让左缘立刻恢复 `0ms` 边缘翻页；点击拉手随时展开。

### 13.3 `DeckDisplayConfig` 8 个新字段与双端同步

`src/lib/photo-cull/deckDisplayModel.ts` 向后兼容新增以下 8 个字段（旧存档缺失字段统一回退默认值），并同步更新三大内置预设（`balanced` / `immersive` / `professional`）、`matchesPresetFields` 与 `sanitizeDeckDisplayConfig`：

| 字段 | 类型 | 默认值（`balanced`） | 预设差异与说明 |
| --- | --- | --- | --- |
| `filmstripOrientation` | `'auto' \| 'vertical' \| 'horizontal'` | `'auto'` | 控制胶片表排列方向 |
| `filmstripLandscapePolicy` | `'always_vertical' \| 'slack_auto' \| 'collapsed'` | `'always_vertical'` | `immersive` 为 `'slack_auto'`；控制横屏展开策略 |
| `showProgressLine` | `boolean` | `true` | 顶部极细进度线显隐 |
| `showTopProgressChip` | `boolean` | `true` | 右上计次胶囊显隐（点击打开进度网格） |
| `showTopModeChip` | `boolean` | `true` | `immersive` 为 `false`；左上胶囊内手势模式微签显隐 |
| `showZoomLockBadge` | `boolean` | `true` | 右上缩放/追脸锁徽章显隐 |
| `showUndoChip` | `boolean` | `true` | `immersive` 为 `false`；悬浮撤回微签显隐 |
| `hudAutoFadeOnInteract` | `boolean` | `true` | 控制缩放/拖拽时是否自动淡出 HUD（关闭后保持常显，轻点中央仍可手动隐藏） |

- **可见计数**：新增纯函数 `countVisibleHudComponents(cfg, { isNasMode })`（本地模式 14 项 / NAS 模式不含本机相册快捷坞共 13 项），预设计数为 `balanced` 13/14、`immersive` 7/14、`professional` 14/14。
- **跨端同步**：`src/lib/photo-cull/nasCullSync.ts` 已同步扩充 `DEFAULT_SYNC_DECK_DISPLAY`、`DECK_PRESET_TEMPLATES`、`sanitizeDeckDisplayForSync` 与模板匹配逻辑，保证多设备间新字段无损同步与旧分片兼容回退。

### 13.4 交互式 `DeckHudBlueprintPreview` 实时蓝图预览台

- **组件与定位**：新建 `src/components/photo-cull/DeckHudBlueprintPreview.tsx`（导出 `DeckHudBlueprintPreview` 与 `DeckHudBlueprintPreviewProps`），纯 `View` / `StyleSheet` 绘制抽象山影天光构图与取景十字线（零图片/SVG 依赖，全部色值引用 `AppTheme` / `DesignTokens` / `Primitives`）。
- **双向实时预览**：顶栏提供 `[ 竖屏 | 横屏 ]` 切换胶囊与 `已显 X/Y 项` 徽章，实时映射 `hudChromeMode`、`stageWidthMode`、`imageFit`、`topBarMode`、`filmstripOrientation`、`filmstripLandscapePolicy` 与 `hudAutoFadeOnInteract`。
- **点按直控显隐**：12 个真实 HUD 模块（顶部进度线、左上范围/模式小签、右上计次胶囊、右上锁徽章、续审浮条、纵/横胶片表、画布角标、人脸闭眼浮标、EXIF 参数微条、文件信息条、撤回微签、主控坞）均映射为可点击轮廓，带 `Haptics.selectionAsync()` 触觉与底部即时状态回显（胶片表循环 `always → burst_only → hidden`，主控坞循环 `full → icons_only → hidden`）。
- **统一入口**：`DeckDisplaySheet` 与 `src/app/settings.tsx`（「审片显示与布局」卡预设行下方，`compact` 模式，折叠态亦直接可见可点）均已嵌入同一预览台；两处细项统一按「画布与形态 / 胶片表与导航 / 信息与状态浮标 / 操作与交互坞」4 大分组呈现，且两处 EXIF 参数条开关保持实时双向同步。

---

## 14. v5：定位小地图 `ZoomMinimap`、专业全显悬浮化与 L3 验收钩子

### 14.1 定位小地图 `ZoomMinimap` 与自动选角算法

- **触发条件与异常保护**：`src/lib/photo-cull/adaptiveStageLayout.ts` 新增零依赖纯函数 `computeZoomMinimapPlacement`（标注 `'worklet';`）及常量 `ZOOM_MINIMAP_TRIGGER_SCALE = 1.08`。仅当 `cover || zoomScale > 1.08` 时显示（异常或零宽高输入安全返回 `visible: false`）；按原图比例缩放至短边 `>= 32pt` 且不越界。
- **UI 线程视口矩形与交互**：小地图内叠加与主图缩放/平移实时联动的视口矩形，支持**拖拽瞬移**定位与**双击还原** `1x`。
- **四步自动选角算法**：
  1. **硬避让 HUD**：对四角候选位检测与活跃 HUD 包围盒（顶栏/重置胶囊、底岛/横向胶片/元数据/紧凑微胶囊、右轨、纵向胶片表、左下参数卡、右下人脸胶囊）的碰撞，碰撞给予重罚分（`-100`）；
  2. **优先黑边留白**：`contain` 模式下优先停靠天然留白区（`+2.0`）；
  3. **焦点反向**：远离当前视口关注点避免遮挡主体（`dist * 2.0`）；
  4. **滞后防抖（hysteresis）**：无碰撞切换时分差 `< 0.15` 保持原角，抑制边缘微小平移引起的抖动。

### 14.2 `showZoomMinimap` 开关与双端同步

- `DeckDisplayConfig`（`src/lib/photo-cull/deckDisplayModel.ts`）新增向后兼容布尔字段 `showZoomMinimap`（默认 `true`，三套内置预设均为 `true`，旧存档/旧同步 JSON 缺省回退 `true`）。
- `countVisibleHudComponents` 同步计入该项，更新后统计口径为**本地 15 项 / NAS 14 项**。
- `src/lib/photo-cull/nasCullSync.ts` 已同步更新 `matchesPresetFields`、`sanitizeDeckDisplayConfig` 与 `sanitizeDeckDisplayForSync` 模板匹配逻辑。

### 14.3 `professional`（「专业全显」）预设悬浮化

- `DECK_LAYOUT_PRESETS.professional` 与 `DECK_PRESET_TEMPLATES.professional` 默认切换为 **`hudChromeMode: 'floating'`**、**`stageWidthMode: 'full'`**、**`floatOverlaysInStage: true`**，与其他预设共享统一悬浮舞台体验。
- 仍完整保留 `'docked'`（「传统分栏」）选项，供用户在 `DeckDisplaySheet` 或设置页手动切回传统分栏布局。

### 14.4 L1–L4 自闭环验收体系与 L3 验收钩子

- 新增验收规范文档 [docs/ui-self-verify.md](ui-self-verify.md)，说明 L1–L4 分层 Mock 与自闭环验收体系、`demoProvider.ts` 标准画幅样本索引（`0..10`）、`appDebugRegistry` 调试动作及 `andyphonetool://debug-ctl?action=...&args=...` 深链用法。
- 配套自动化截图脚本 `scripts/verify-ui-matrix.sh` 可在 iOS 模拟器上按序截取 `01-balanced-landscape.png` ~ `07-multi-face-inspect.png` 矩阵，并内置真机 UDID 拦截与输出目录安全门禁。

---

## 15. 重复照片诊断、全相册审计与偏好标 1★ 去重工作台

针对 Synology Photos 评审过程中出现的重复照片现象，按「诊断日志采样 → 只读全量审计 → 安全去重工作台」三阶段闭环落地（对应 commit `626713c`、`166c97b`、`e2eac27`）。

### 15.1 重复照片诊断日志（`626713c`）

- **纯函数分析器与单测**：新增 `src/lib/photo-cull/duplicateDiagnostics.ts`（`stripCopySuffix`、`analyzeNasPageRawDuplicates`、`analyzePoolCrossPageDuplicates`、`analyzeReviewListDuplicates`）与 `tests/duplicate-diagnostics.test.mts`，只做只读诊断采样，不改变分组、标星或删除语义。
- **采集埋点**：
  - `src/lib/photo-cull/nasPhotosProvider.ts`：`cull.nas.page_diag`（单页原始条目与分组后结果诊断）；
  - `src/app/tools/photo-cull.tsx`：`cull.refresh.start` / `cull.refresh.done`、`cull.pool.dup_diag`（跨页池分析）、`cull.review.dup_diag`（复查列表分析）、`cull.deck.decide` / `cull.deck.step` / `cull.deck.undo`。
- **日志体积与脱敏约束**：所有样本均格式化为紧凑单行字符串（`MAX_SAMPLE_LINE_LEN = 320`），避免触发 `src/lib/diagnostics/logFormat.ts` 中 `redactLogMeta` 的 `depth >= 4` 截断或 `MAX_STRING_LEN = 400` 字符串上限；严禁记录 URI、`_sid`、`passphrase`、账号或主机地址。

### 15.2 全相册只读重复审计（`166c97b`）

- **实现与入口**：新增 `src/lib/photo-cull/duplicateAuditLogic.ts`（`analyzeFullAlbumDuplicates`、`evaluateAlbumListWithFilterMembership`）、`src/lib/diagnostics/nasDupAuditRunner.ts`（`runNasDuplicateAndP6Audit`、`loadLastNasDupAuditReport`）及单测 `tests/duplicate-audit.test.mts`；挂载于 `src/app/tools/nas-sync-probe.tsx`（支持深链参数 `?autorun=dup-audit` 触发只读扫描并落盘报告）。
- **脱敏实测结论**：
  - 某条件相册（`11,138` 项，`limit=500`、23 页全量扫描约 `8.24s`）确认为跨目录真实文件重复，涉及 3 组目录对、共 **65 组精确重复（约 `2.00 GB`）**，另检出 2 组大小差异项；并非分页或 RAW+JPG 拆分 bug。
  - 某普通相册（`363` 项）实测为 **0 重复**。
  - 同步确认 `P6`（`count_with_filter` / `list_with_filter` 传 `album_id` 会混入相册外条目）与 `P10`（`ConditionAlbum.list` 不传 `additional: ["condition"]` 可正常返回）。

### 15.3 重复扫描与偏好标 1★ 清理工作台（`e2eac27`）

- **核心模块与入口**：
  - 纯函数规划引擎：`src/lib/photo-cull/duplicateCleanupPlan.ts` + `tests/duplicate-cleanup-plan.test.mts`；
  - 扫描与标星运行时：`src/lib/photo-cull/duplicateScanRuntime.ts`（`runNasDuplicateScan`、`formatDuplicateScanScopeLabel`；相册范围固定走 `Browse.Item.list(limit=500)` 避开 `P6` 越界）；
  - 独立工作台弹窗：`src/components/photo-cull/NasDuplicateCleanupModal.tsx`；
  - 主页入口：在 `src/app/tools/photo-cull.tsx` 的「全局 1★ 清理中心」卡片下方新增「重复照片扫描与去重建议」入口卡片。
- **三类重复归类与排除规则**：
  - 支持 `exact`（同空间、同拍摄秒、同分辨率、同字节且同归一化词干）、`renamed_exact`（文件名不同但字节相同）与 `diff_size_same_ext`（同秒同名但大小或分辨率不同，如修图/重导出副本）；
  - **严格排除 RAW+JPG**（不同扩展名且不同字节的同拍配对绝不进入重复清理池）。
- **目录角色启发式与目录对建议**：`classifyFolderRole` 识别 `camera`（相机目录）、`mobile_iphone`（如 `/MobileBackup/iPhone/...`）、`mobile_ipad`（如 `/MobileBackup/iPad/...`）、`mobile_other`（通用 `/MobileBackup`）与 `regular`（常规目录），并按目录对生成 `FolderPairSuggestion` 与一键偏好策略（`applyAllPairSuggestions`、`applyPreferredRoleCleanup`、`applyKeepRoleProtection`）。
- **三条安全护栏**：
  1. **星级冲突保护（语义排序 `2★–5★ > 0★ 未标注 > 1★ 淘汰`）**：通过 `getEffectiveRatingRank` 比较保留侧与待清理侧——批量将待清理侧标为 `1★` 后对比保留侧 `0★` 属正常状态，**不会**误触发冲突或掉入 `needsManual`；仅当待清理侧语义优先级高于保留侧（如清理侧 `2★–5★` 高于保留侧，或保留侧已标 `1★` 而清理侧仍为 `0★`）时才强制转人工保护；
  2. **差异副本强制人工确认**：`diff_size_same_ext` 始终进入 `needsManual`，通过 `buildGroupDiffTags` 展示不同目录、扩展名大小写、副本后缀、大小差、分辨率差异、写入时间差与星级差异标签；
  3. **最少保留 1 份 + 目录保护**：单组人工覆盖强制至少保留 1 份副本，支持 `protectedFolderIds` 保护目录跳过及相机预设 `starOnlyGuard`（`isStarOnlyGuard`）护栏。
- **两阶段安全流程与无嵌套 Modal 交接**：工作台在单一原生 `Modal` 内按 `main` / `confirm_mark` / `done` / `preview` 状态切换，执行阶段**仅将多余副本标为 `1★ 淘汰`**（不直接删除原文件）；跳转时先 `onClose()` 关闭自身，再调用 `onProceedToStageTwoCleanup` 交接至 `NasOneStarCleanupModal`（或经 `onOpenGlobalOneStarCenter` 进入全局清理中心）二次确认删除，避免 iOS 嵌套 Modal 叠放异常。
- **目录绝对路径拼接修复**：新增 `normalizeFolderJoinPath(parentPath, childName)` 归一化 Synology `Browse.Folder.list` 返回的 `child.name`（部分 DSM 7.2 / Photos 1.9 部署已返回完整绝对路径，直接拼接会产生 `//MobileBackup//MobileBackup/...` 双前缀），并已复用于 `src/lib/photo-cull/nasPhotosProvider.ts` 与 `src/lib/diagnostics/nasDupAuditRunner.ts`。

### 15.4 全局 1★ 清理中心、Synology API 调试台与去重体验收口（`2d16d8b` / `a17eda3` / `efd03b9` / `aa9d221`）

- **全局 1★ 清理中心与只读 API 调试台（`2d16d8b`）**：
  - 新增 `src/components/photo-cull/GlobalOneStarCenterModal.tsx`、`src/lib/photo-cull/globalOneStarCleanupLogic.ts` 及 `fetchGlobalOneStarRawItems` 等能力（单原生 `Modal` 切换视图）。`starOnlyGuard` 在全局页改为默认跳过全选并支持显式解锁，同时放开救回 `3★`；同词干副文件星级冲突区分 `0★`（橙色可勾）与 `2★–5★`（红色默认不勾）。
  - 新增只读「Synology API 调试台」（`/tools/synology-api-lab`，挂载于「设置 → 诊断」），内置 17 个已验证接口与 9 条避坑清单，配套实测文档见 [synology-photos-api-reference.md](./synology-photos-api-reference.md)。
- **语义星级比较与冲突判定修正（`a17eda3`）**：
  - 结合 `getEffectiveRatingRank`（`2★–5★ > 0★ 未标注 > 1★ 淘汰`）与 `hasMeaningfulRatingConflict`，确保 `{0,1}` 不再误报冲突：清理侧 `1★` vs 保留侧 `0★` 留在 `autoMatched`，反之保留侧 `1★` vs 清理侧 `0★` 强制转人工保护；人工组默认保留优先 `0★` 而非 `1★`。
- **无精确重复组反馈与顶栏转圈优化（`efd03b9`）**：
  - 无精确重复组时，「全部采用建议 / 优先清理 iPad 备份」置灰并保留点击提示与警告触觉反馈，顶部展示一键跳去「待人工核对」的 `NoticeBanner`。
  - `GlobalOneStarCenterModal` 主查询返回后立刻停掉右上角转圈，后台路径 BFS 改用轻量进度条。
- **待人工核对直达清理与 XL 高清预览（`aa9d221`）**：
  - `NasDuplicateCleanupModal`「待人工核对」自动识别一侧已标 `1★` 淘汰且无高危冲突的组，置顶一键「去清理」直达阶段二确认，并增设 `待决策 / 已标 1★ / 全部` 筛选胶囊、`<1%` 且 `<=256KB` 元数据级体积差提示、清晰操作说明与按钮态文案。
  - 重复清理与全局 `1★` 清理中心大图预览均按需拉取 `size=xl` 高清图，缩略图仅作加载占位。
- **真机安装记录**：`aa9d221` 离线 Release 包已成功构建并覆盖安装到 `changzuozhen的iPad` 与 `Andy iPhone13`（Android 无在线真机，模拟器未安装）。

### 15.5 共享相册缩略图 passphrase 漏传修复与全链路脱敏诊断日志（`5f50c18` / `91669e5`）

- **真机排查证据（已脱敏）**：在 iPad 真机运行 `aa9d221` 审片「小满」共享相册（`albumId=36`、`albumShared=true`、`hasPassphrase=true`）时，大量非本人上传的照片黑屏/占位失败；`prefetchStats` 为 `enqueued=936 / completed=43 / failed=829`，`nas.vision.batch_stats` 连续多批 `成功 0，失败 30`；对照日志可见 `SYNO.Foto.Browse.Item.list` 仅传 `album_id` 成功（未触发 passphrase fallback），而 `SYNO.Foto.Browse.Item.get`（EXIF）带 `passphrase` 返回 200 成功。
- **根因**：`nasPhotosProvider.ts` 原先仅在 `!hasValidAlbumId || usedPassphraseFallback` 时给 `SYNO.Foto.Thumbnail` 附带 `passphrase`，导致共享相册混有多成员目录（多个 `owner_user_id`）时，非当前用户照片取缩略图缺 `passphrase` 失败。
- **修复（`5f50c18`）**：
  - `src/lib/photo-cull/nasPhotosProvider.ts`：`fetchNasPhotoAssetsPage` 与 `fetchNasAlbumRatedItems` 在 `browseMode === 'album'` 且存在 `albumPassphrase` 时统一携带 `effectiveThumbPassphrase`（`Browse.Item` 列表请求的 `album_id` / `passphrase` 互斥规则不变）。
  - `src/lib/photo-cull/videoStreamHelper.ts`：`buildNasThumbnailFallbackChain` 对携带 `passphrase` 的 `SYNO.Foto.Thumbnail` 在回退链末尾追加无 `passphrase` 兜底候选，兼顾极端 DSM 差异。
- **脱敏诊断日志补齐（`5f50c18`）**：
  - 新增纯函数模块 `src/lib/photo-cull/nasThumbDiag.ts` 与单测 `tests/nas-thumb-diag.test.mts`（安全提取 `api`/`itemId`/`size`/`type`/`hasPassphrase`/`hasSid`/`hasCacheKey`/`isLocalFile`，脱敏并截断错误文本，严禁输出 `_sid`/`passphrase` 原文/host/IP/完整 URL）。
  - `src/lib/synology/nasKeychain.ts` + `src/lib/diagnostics/appLogger.ts`：`nas.vision.fail` / `nas.thumb.fail` 新增 `status`/`contentType`/`errorMessage`/`routeKind`/`api`/`itemId`/`size`/`hasPassphrase`/`ownerUserId`/`folderId`/`assetId`（配合 `91669e5` 原生模块透出 `HTTP_<status>` 与毒缓存拦截）。
  - `SwipeDeckCard.tsx`、`DeckProgressGridModal.tsx`、`BurstFilmstrip.tsx`、`AssetPreviewModal.tsx` 补齐带 30s/400 键去重的 `nas.image.fail`（覆盖直连 `expo-image` 失败场景）。
  - `src/lib/photo-cull/duplicateDiagnostics.ts`：`cull.nas.page_diag` 补充 `ownerCounts` 与 `thumbPassphraseEnabled`。
- **验证与安装记录**：`npm run verify`（TypeScript + 233/233 单测）通过，已推送 `origin/main`（`5f50c18`）；已构建最新离线 iOS Release 包并覆盖安装到两台在线真机（iPhone 与 iPad，无在线 Android 真机），iPhone 自动拉起时因锁屏跳过、解锁即用，工作区与 `icon status` 收尾干净。

### 15.6 视频封面回退、毒缓存防御、loopback Range 串流与方案 B 内联交互（`91669e5` / `c42be95`）

继 `5f50c18` 补齐共享相册缩略图 `passphrase` 与脱敏诊断日志后，`91669e5` 与 `c42be95` 进一步收口视频封面可靠性、高速串流播放与内联视频滑卡手势体验：

- **视频封面可靠性与毒缓存防御（`91669e5`）**：
  - `downloadToCacheAsync` 拦截 JSON / HTML / 文本及以 `{` / `[` 开头的 HTTP 200 毒缓存响应（抛 `INVALID_CONTENT_TYPE`），并自动清理历史遗留的毒缓存 `.img` 文件；失败错误透出 `HTTP_<status>`、`contentType` 与脱敏片段。
  - 基于 `additional.thumbnail` 的 `sm`/`m`/`xl` 就绪状态与 `unit_id` → `itemId` 回退链解析封面候选；提取 `video_meta` 时长并在遇 DSM `120` 时自动降级缓存。
  - `slidingWindowPrefetch` 提升当前可见 `±4` 胶片缩略图优先级；暗房占位配合 iOS `AVAssetImageGenerator` 懒抽帧补齐缺失视频封面。
- **高速 loopback Range 串流播放（`91669e5`）**：
  - 集成 `expo-video@~58.0.14` 与原生 `NasLoopbackStreamProxy.swift`：仅监听 `127.0.0.1` 临时端口，使用 24 字节不透明 Token（绝不暴露 `_sid`），支持 `GET`/`HEAD` 与 `Range`/`If-Range` 分段串流、`NasServerTrustDelegate` TLS 证书固定、512 KB/128 KB 背压及客户端断连立即取消上游请求。
  - 按连接路由动态排列候选：`lan` / `direct` 优先 `Download` → `Streaming`；`relay` 优先 `Streaming` → `Download`。
- **方案 B 内联视频极简交互（`c42be95`）**：
  - `DeckVideoPlayer` 内联渲染于卡片 `GestureDetector` 内部（`pointerEvents="none"`、`nativeControls={false}`），避免原生控件劫持滑卡手势；播放、暂停、结束全程保持四向滑卡可用。
  - 外部挂载 `DeckVideoInlineControls`：安全区避让顶栏（位于状态栏与相册标题下方）、位于胶片条/操作坞上方的紧凑底部进度条胶囊、中央轻点切换播放/暂停/重播，以及一键全屏打开系统原生播放器控件。
- **验证与安装记录**：`npm run verify`（233/233 单测）通过，已推送 `origin/main`（`91669e5`、`c42be95`）；iOS Release 构建 0 错误并覆盖安装至两台在线真机（`Andy iPhone13`、`changzuozhen的iPad`）。

### 15.7 悬浮验脸胶囊防退避隐藏与同卡刷新保护（`2cfb980`）

- **现象**：悬浮 HUD 模式下（`hudAutoFadeOnInteract` 默认开启），先点右下角「验脸」后，「追脸」开关一闪而过消失、无法点击。
- **双层根因（录屏逐帧 + 真机日志）**：
  - 主因（录屏确认）：点「验脸 2」后胶囊确实切换为 `1/2 ▶ | 追脸 | ×`，但验脸放大触发 `zoomSV > 1.05` → `hudEvading = true` → `floatingHudLayer` 在 120 ms 内淡出到 `opacity: 0` 并置 `pointerEvents: 'none'`。原悬浮版 `<FaceInspectFloatingPill />` 嵌套在 `floatingHudLayer` 内，导致整颗胶囊随顶底栏一起淡出禁用（`ZoomMinimap` 与倍率重置胶囊在该层之外所以仍可见）。
  - 叠加隐患（日志 + 代码确认）：原 `photo-cull.tsx` 的切卡重置 `useEffect` 将 `currentAssetFaces` 与 `isCurrentDetecting` 放入依赖，同卡上粗检→精检更新或检测队列结束（如早期包 `aa9d221` 上共享相册缺 `passphrase` 引发 `141` 条 `nas.vision.fail (HTTP_ERROR)`）时，若 `zoomLockMode !== 'face_track' && !preserveFaceInspectAcrossStepRef.current` 会无条件把 `faceInspectState.active` 清回 `false`。
- **修复要点（`2cfb980`）**：
  - `src/app/tools/photo-cull.tsx`：将悬浮版 `<FaceInspectFloatingPill />` 移出 `floatingHudLayer`，挂载为同级独立层 `floatingFacePillLayer`（`zIndex: 34`，位于 `floatingHudLayer: 30` 与 `floatingMinimapWrap: 35` 之间），在 `faceInspectState.active || hudVisible || hudEvading` 时保持可见可点（拖拽卡片时仍由胶囊自身平滑淡出）。
  - `src/app/tools/photo-cull.tsx`：新增 `prevFaceInspectAssetIdRef`，区分切卡与同卡人脸结果刷新；同卡更新时保留已手动开启的验脸态（有脸仅 clamp `faceIndex`，仅在 `!isCurrentDetecting && currentAssetFaces.length === 0` 时退出）。
  - 补充轻量动作埋点：`cull.face.inspect`、`cull.face.track_toggle`、`cull.face.exit`（仅含索引、人脸数、精度、来源与目标模式，无敏感信息）。
  - `tests/photo-cull-face-burst-guide.test.mts`：新增回归测试，断言悬浮胶囊位于 `floatingHudLayer` 之外且保留同卡刷新保护逻辑。
- **验证与安装记录**：
  - `npm run verify`（`tsc --noEmit` + `@andyphonetool/aptool` 类型检查 + `241/241` 单测）通过，已推送 `origin/main`（`2cfb980`）。
  - 基于 `2cfb980` 构建离线 iOS Release 包并覆盖安装至两台在线真机（iPad 与 iPhone 均安装成功；iPhone 自动拉起时因锁屏跳过、解锁即用）。
  - 早期 iPad 包（`aa9d221`）出现的共享相册 `nas.vision.fail (HTTP_ERROR)` 在 `5f50c18` 补齐缩略图 `passphrase` 后，于后续真机包（`c42be95`）日志快照确认已清零（`prefetchStats.failedCount = 0`）。

### 15.8 三档已淘汰视觉、快筛、重按撤标、连拍其余淘汰与胶囊修复（`ee97fd0`）

- **三档已淘汰视觉与设置/云端同步兼容**：
  - `src/lib/photo-cull/deckDisplayModel.ts` 与 `src/lib/photo-cull/nasCullSync.ts` 新增 `DeckRejectVisualMode = 'border' | 'dim' | 'stamp'` 及文案 `DECK_REJECT_VISUAL_MODE_LABELS`（`红框` / `废片压暗` / `斜角印章`）；`DeckDisplayConfig` 新增 `rejectVisualMode`（三套内置预设默认均为 `'dim'`，旧版存档与云端分片缺省/非法值均安全回退 `'dim'`）。
  - `src/components/photo-cull/DeckDisplaySheet.tsx`「画布与形态」分组新增「已淘汰视觉」3 档切换行（hint 严格区分 NAS `1★ 淘汰` 与本地 `待删`）；主舞台全部 6 处 `SwipeDeckCard`（floating/docked × prev/next/current）均已接入。
- **主卡视觉区分、按住看原图、`撤标` 与滑出节奏（`SwipeDeckCard.tsx`）**：
  - `border`（A）：`3.5pt` `#EF4444` 完整红框 + 实底 `#DC2626` 状态标（`reviewBadge.label` 原样渲染：NAS `1★ 淘汰` / 本地 `待删`）；`dim`（B，默认）：在 A 档叠加轻压暗遮罩、微红底色与 3 层无叠角内晕；`stamp`（C）：在 B 档叠加四角取景括号与 `-18°` 低不透明度斜角印章。
  - `isTop` 已淘汰卡片在 `dim`/`stamp` 模式下提供「按住看原图」胶囊（按住临时隐去压暗/红晕/印章，保留红框）与独立「`撤标`」胶囊；非淘汰角标提高暗色衬底不透明度以增强亮图可读性。
  - 滑出节奏区分：`trash` 缩至 `0.92`、压暗至 `0.35` 并在四向模式下下沉 `48pt`；`keep`/`favorite` 保持明亮上滑，`skip` 轻微下移。
- **底栏选中态高亮与重按撤标（`cullEngine.ts` + `photo-cull.tsx`）**：
  - 新增纯函数 `resolveCurrentAssetMark`（优先级 `pending` > `cloud` > `reviewed` > `sessionSkipped` > `none`；`pending.starRating === 0` 视为未标星待同步）驱动底栏 3 套布局（悬浮底岛、悬浮右轨、传统底栏）的选中态高亮与 `accessibilityState={{ selected }}`；`1★ 淘汰`/`待删` 采用实底红高亮与白字图标。
  - 新增 reducer 动作 `UNMARK_ASSET`：轻点已激活按钮或卡面「`撤标`」即可清除 `reviewedIds` / `sessionSkippedIds` / `pendingMutations`；对已上云标星的 NAS 资产写入 `{ decision: 'skip', starRating: 0 }` pending（已核查 `nasCullSync.ts` 可按活跃待同步草稿处理，不被当作 tombstone），并支持 `UNDO` 完整恢复旧星标与状态。
- **快筛开关与连拍组「其余淘汰」**：
  - `cullEngine.ts` 新增 `DeckQuickFilterMode`（`'all' | 'unreviewed' | 'keep_plus' | 'rejected'`）、`getDeckQuickFilterLabel`（NAS：`全部`/`未审`/`3★+`/`1★ 淘汰`；本地：`全部`/`未审`/`保留+`/`待删`）、`matchesDeckQuickFilter`、`findNextFilteredIndex` 与 `resolveBurstGroupRejectOthersIds`。
  - 主审片台新增快筛胶囊与无匹配时的「`看全部`」一键复位提示；`unreviewed`/`rejected` 模式下决策后自动跳至下一张匹配项。
  - `src/components/photo-cull/BurstFilmstrip.tsx` 与 `src/components/photo-cull/DeckProgressGridModal.tsx` 强化已淘汰缩略图预告（暗红遮罩、红斜线、`#EF4444` 2px 边框/底条与实底角标）；胶片条新增「`其余 N 标 1★`」（NAS）/「`其余 N 待删`」（本地）按钮，经 `Alert.alert` 二次确认后批量派发可撤销 `RETAG_ASSET`。
- **底栏重叠与顶栏进度胶囊对比度修复（`photo-cull.tsx`）**：
  - 移除底部 `toolItem` 刚性 `minWidth: 42`，改为弹性缩宽（`minWidth: 0` + `maxWidth: 64` + `adjustsFontSizeToFit`），收紧 `floatingLiveTrashPill` 与工具栏内边距，解决窄屏下 `floatingLiveTrashPill` 与 `5★精选` 重叠问题。
  - 右上进度胶囊新增 `floatingProgressPillGlass` 深色高对比衬底与 `flexShrink: 0`，收紧左上胶囊 `maxWidth: '42%'`，避免亮图下文字发灰或右侧被裁切。
- **验证与安装记录**：
  - 新增 `tests/photo-cull-reject-visual-and-filter.test.mts`（覆盖 `rejectVisualMode` 默认/清洗/同步、`getDeckQuickFilterLabel` 文案红线、`resolveCurrentAssetMark`、`matchesDeckQuickFilter`、`findNextFilteredIndex`、`resolveBurstGroupRejectOthersIds` 与 `UNMARK_ASSET` / `UNDO`），并同步更新 `tests/deck-display-and-fit.test.mts` 预设断言；`npm run verify`（TypeScript + `240/240` 单测）通过。
  - 已推送 `origin/main`（`ee97fd0`）；基于 `ee97fd0` 构建离线 iOS Release 包（0 error）并覆盖安装至两台在线真机（iPhone 与 iPad 均安装成功；iPhone 自动拉起时因锁屏跳过、解锁即用；无在线 Android 真机）。

---

## 16. 智能初筛、疑点队列与对比复核台（Q1–Q6 已合入，Q7 交互重构收口）

> 目标：把「逐张滑卡」改成「机器初筛 → 人工复核」。先用端侧模型批量找出失焦、闭眼、曝光异常、连拍次选等疑点，再直接跳到疑点照片和参照照片对比，快速淘汰明显废片。**所有检测结果只是提示，不自动改星标、不直接删除**，最终仍走现有两阶段提交（§6）。

### 16.1 已锁定决策（Q-D1 – Q-D6，2027-01-02 对齐）

| 编号 | 决策 |
| --- | --- |
| Q-D1 | 本机相册与 NAS 都支持。NAS 按批扫描（可暂停、断点续扫）；图片缓存上限放开到 `8 GB` |
| Q-D2 | 手动触发：点「开始初筛」后显示进度，可中断、可续扫；不在进入范围时自动扫 |
| Q-D3 | 默认用系统能力；另外引入图像质量模型（NIMA），在设置里切换，并提供「双引擎对比」模式评估效果 |
| Q-D4 | 对比参照：有连拍就和连拍组内最佳比；非连拍就和时间相邻的非连拍照片比 |
| Q-D5 | 高置信疑点允许在网格里批量确认（默认全选、可点掉误判），中置信进入对比复核台 |
| Q-D6 | iPad 主力用，左右分屏并联动缩放；手机也要支持，但不做分屏，改用「按住看参照 / 轻点切换」 |

### 16.2 总体流程

```mermaid
flowchart LR
  A["选定范围"] --> B["初筛面板<br/>选引擎 / 批大小 / 开始"]
  B --> C["后台扫描<br/>本机逐张 / NAS 分批"]
  C --> D["质量索引<br/>纯数值落盘"]
  D --> E["打分纯函数<br/>原因 + 置信度 + 参照"]
  E --> F["疑点总览"]
  F -->|高置信| G["网格批量确认"]
  F -->|中置信| H["对比复核台"]
  G --> I["RETAG_ASSET 标 1★ / 待删<br/>可撤销"]
  H --> I
  I --> J["现有两阶段提交"]
```

### 16.3 检测信号与引擎

扫描统一在固定分析尺寸上进行（长边 `1024px`），保证清晰度分数在不同分辨率之间可比。

| 信号 | `system` 引擎（默认） | `nima` 引擎（可选） | 说明 |
| --- | --- | --- | --- |
| 清晰度（整图） | 灰度图 Laplacian 方差（清晰度指标，越低越糊） | NIMA technical 分（1–10） | — |
| 清晰度（主体） | 对人脸框（外扩 `1.3x`）或对焦点区域单独裁切，缩到 `256px` 后计算 Laplacian 方差 | 同区域再跑一次 technical | **以主体为准**，避免把背景虚化的人像误判为失焦 |
| 闭眼 | 复用 §4.4.5 的 `blinkSuspected`（iOS Vision EAR / Android ML Kit） | 同左 | 需要 `precision: 'full'` |
| 曝光 | 亮度直方图两端溢出比例 `clipHigh` / `clipLow`，以及平均亮度 | 同左 | — |
| 整体质量 | iOS 18+ `CalculateImageAestheticsScoresRequest`：`overallScore`（-1…1）、`isUtility`（截图/票据类） | NIMA aesthetic 分 | Android 没有系统美学分，这一项缺省 |

- **引擎设置项 `qualityEngine`**：`'system' | 'nima' | 'compare'`。选 `compare` 时两套引擎都跑，卡片角标同时显示两个分数（如 `系统 0.21 · NIMA 3.4`），疑点总览里显示两引擎结论的一致率，方便对比效果。
- **NIMA 模型分发**：采用 Apache-2.0 的 idealo NIMA（MobileNet backbone）technical 与 aesthetic 两个模型；iOS 用 CoreML，Android 用 LiteRT（TFLite）。**不打进安装包、不提交到仓库**：首次在设置里启用时按需下载到 App 沙盒并校验 SHA-256，可在存储中心删除。需在 About 或 License 页附上许可声明。
- **原生模块**：新建 `modules/image-quality-analyzer`，与 `vision-face-detector` 同构，输入同样支持 `fileUri` 与本机 `localIdentifier`：

```ts
export interface AnalyzeQualityOptions {
  assetId: string;
  fileUri?: string;
  localIdentifier?: string;
  maxDimension?: number;                 // 默认 1024
  regions?: { x: number; y: number; width: number; height: number }[]; // 归一化左上原点，人脸框或对焦点
  engines: ('system' | 'aesthetics' | 'nima')[];
}

export interface QualityAnalysisResult {
  assetId: string;
  globalSharpness: number;               // Laplacian 方差，固定 1024 长边
  regionSharpness: number[];             // 与 regions 一一对应
  clipHigh: number;                      // 0..1
  clipLow: number;                       // 0..1
  meanLuma: number;                      // 0..1
  aesthetics?: { overall: number; isUtility: boolean }; // 仅 iOS 18+
  nima?: { technical: number; aesthetic: number; regionTechnical?: number[] };
  durationMs: number;
}
```

### 16.4 质量索引（`qualityIndexStore.ts`）

- 落盘到 `Paths.cache/quality-index/quality-index-v1.json`，按范围分片，`1,500ms` 防抖 + `.tmp` 原子替换（沿用 `faceIndexStore` 写法）。
- 上限 `20000` 条 / `4 MB` / `60 天` TTL；每条只存 `assetId`、`fingerprint`（用于失效判断）、引擎版本、上面的数值字段和时间戳。**严禁落盘 `filename`、`uri`、相册名、目录路径**。
- 扫描断点 `andy_tool_photo_cull_quality_scan_checkpoint_v1`（`AsyncStorage`）：按范围记录已扫到的 offset、批次号、引擎，支持续扫。

### 16.5 打分与参照选择（纯函数 `qualityScoring.ts`）

- **疑点原因** `SuspectReason = 'blur' | 'blink' | 'exposure' | 'burst_inferior' | 'low_quality'`，一张照片可以有多个原因。
- **置信度**：
  - `high`：整图和主体清晰度都低于严重阈值（没有人脸时只看整图）；或所有有效人脸在 `full` 精度下都判定闭眼；或溢出比例 `> 60%`（几乎全白或全黑）。
  - `medium`：只命中单项轻度阈值；或属于连拍次选（组内主体清晰度 `< 0.55 ×` 组内最佳，或最佳睁眼而本张闭眼）。
  - 其余不提示。
- **连拍组内相对排名**：组内综合分 = 主体清晰度归一化 + 睁眼加权 + 曝光扣分，算出 `bestInGroup`。**组内相对比较优先于绝对阈值**。
- **参照选择** `resolveComparisonReference(asset, assets, qualityIndex, faceIndex, options)`（Q7 升级防糊片与淘汰过滤）：
  - 有 `burstGroupId`：取组内综合分最高且不是自己的那张。
  - 非连拍：收集拍摄时间 `±10 分钟` 内所有非连拍 photo 邻居（不再局限于紧邻左右各 1 张），显式剔除 `rejectedAssetIds` 中的已淘汰项；并判断候选邻居是否命中疑点（优先读 `options.assessmentsById`，未传则用 `evaluateAssetQuality` 评估，`falsePositiveIds` 中已排除项视为正常可用照片）。
  - **防糊片参照硬规则**：若当前 `asset` 与候选邻居均有清晰度指标，且某邻居本身为未排除的疑点并满足 `subjectSharpness <= assetSubjectSharpness * 1.1`，则将该糊片从自动参照候选中剔除。
  - **候选优先级**：1) 非疑点 / 已排除疑点的正常清晰邻居（按综合质量分与时间接近度择优） > 2) 虽有轻度疑点但清晰度 `> 1.1x` 当前图的邻居（标记 `referenceIsAlsoSuspect: true`，复核台显示琥珀色提醒「⚠ 相邻参照同样偏糊」）。
  - **找不到参照**：若 `±10 分钟` 内邻居全被过滤，返回 `null`，复核台区分场景显示「相邻照片同样偏糊，无更清晰参照」（存在其他邻居但均偏糊/已淘汰）或「无可对比照片」（无相邻照片）。
- **统一疑点时间序队列与安全连拍计划**（`suspectQueueModel.ts`，零 React / RN / Expo 依赖）：
  - 互斥四态 `SuspectResolutionStatus = 'pending' | 'rejected' | 'dismissed' | 'kept'`；统一按 `createdAt` 升序排列（`sortAssetsForUnifiedTimeline`，与胶片条左旧右新同向，同时间戳按全局序号和 `id` 稳定兜底），严禁将高置信与需对比拆段拼接。
  - `resolveSuspectStepNavigation` 支持 `'prev' | 'next' | 'after_decision'`，首张置灰不回卷，队尾绝不静默回卷 `1/N`（区分 `'at_start'` / `'at_end'` / `'all_resolved'` 与 `wrappedToRemainingPending`）。
  - `planSafeBurstKeepBest` 在最佳图已有 `≥3★` 或 `keep`/`favorite` 时跳过重复写入（保护高星不降级），批量淘汰自动跳过已排除、`≥2★` 保留及已淘汰照片。
- 所有阈值抽成常量，并配单测覆盖。

### 16.6 扫描运行时（`qualityScanRuntime.ts`）

- **本机**：直接用 `localIdentifier` 交给原生分析，不额外落盘图片；并发 `2`。
- **NAS 分批**：批大小可选 `100 / 200 / 500 / 全部`；每批先拉 `xl` 预览图（走 `nas-tls-cache`），分析完写入索引，批与批之间可以暂停；进程被杀后按断点续扫。网络画像为 `relay` 时并发降为 `1`，并提示流量估算。
- **保留预览图开关**：开启后扫描下载的预览图留在缓存里，之后复核秒开（这就是需要 `8 GB` 缓存的原因）；关闭则分析完按 LRU 正常回收。
- 扫描期间可以继续正常审片；扫描任务和验脸队列共享并发预算，当前卡片的检测优先。

### 16.7 缓存上限放开到 8 GB（`storagePolicy.ts`）

- `IMAGE_CACHE_PRESETS_MB` 增加 `4096`、`8192`；`MAX_IMAGE_CACHE_MB` 从 `2048` 提到 `8192`。
- 设为 `≥ 4 GB` 时先检查设备剩余空间：剩余 `< 所选上限 + 2 GB` 时给出警告，并建议降一档。
- `computeImageCacheByteBudgets` 的 `maxTotalFiles` 等派生值同步校验大配额下的表现（单测覆盖 8 GB 档）。

### 16.8 交互规格（Q7 疑点确认重构收口）

> Q7 收口聚焦解决四类高频痛点：
> 1. **统一拍摄时间序 + 待确认/已处理分离 + 双向导航与胶片条同向**，彻底消灭跨场景跳转与队尾静默回卷 `1/N`；
> 2. **参照算法过滤更糊/已淘汰相邻废片**，避免拿更糊照片充当对比参照；
> 3. **初筛 4 档显式作用域（当前滑窗 / 往后 200 张 / 往后 500 张 / 全相册）与全域 `#起止序号` 回显**，避免把局部窗口误认为全相册；
> 4. **合并「留 / 误报」为无损「没问题（排除疑点）」保留原星标**，连拍保护高星不降级，补齐整批原子撤销与未上云草稿星标回滚。

1. **初筛面板 `QualityScanSheet`**：入口是顶栏 `⚠ 初筛` 胶囊。
   - **4 档显式作用域**：统计概览内横幅回显精确 `#起止序号` 与总张数（如「当前滑窗 #2641–#2800（160 / 共 5,422 张）」），并提供 `当前滑窗 / 往后 200 张 / 往后 500 张 / 全相册` 4 档切换；扩展范围在后台分页拉取元数据与全局序号映射，不撑爆滑卡台窗口。
   - 面板内同时提供引擎选择（跟随设置，可临时覆盖）、NAS 批大小、保留预览图开关；`开始 / 暂停 / 续扫` 三态，实时进度和预计剩余时间。
   - 扫描结束后主按钮区分状态：`pendingSuspectCount > 0` 显示「查看待确认疑点（N）」，全部已处理时显示「查看疑点总览（N 已处理）」。顶栏胶囊仅统计 `status === 'pending'` 的待确认数量。
2. **疑点总览 `SuspectTriageModal`**：
   - 顶栏下方显示精确 `#起止序号` 作用域、待确认计数（为 0 时绿标 `0 待审`）及支持整批原子撤销标签的撤销按钮。
   - **待确认 / 已处理分离**：增加一级状态筛选条 `待确认 (N)`（默认） | `已处理 (M)` | `全部 (K)`；二级原因 Tab（`全部 · 失焦 · 闭眼 · 连拍次选 · 曝光 · 低质量`）与双引擎一致率标记保持不变。
   - **统一拍摄时间序**：彻底取消将高置信与需对比反序/拆段拼接的做法，全部按拍摄时间升序排列，与对比复核台胶片条同向。
   - **点击与勾选解耦 + 高星保护**：轻点任意缩略图主体统一进入对比复核台；高置信 `pending` 卡片右上角提供独立 `34x34` 复选框热区管理批量勾选，且切换原因 Tab 或从复核台返回时不重置勾选状态。可勾选集合严格排除已保留（`≥2★`）、已淘汰与已排除照片，防止误伤高星。
   - **整批原子撤销**：批量标 `1★`（NAS）/ 移入待删（本机）封装为单个撤销批次，底部文案明确作用域且支持一键整批撤销（含未上云草稿星标回滚）。
3. **对比复核台 `CompareReviewStage`**：
   - **iPad（宽 `≥ 700pt`）**：左右分屏，左边疑点、右边参照（标注「右图 · 参照（不受操作影响）」），缩放和平移联动；默认直接放大到人脸或对焦区域（复用 `computeFaceFocusTransform` 和追脸锁）。若自动参照仍命中轻度疑点（但清晰度 `> 1.1x`），右窗格显示琥珀色提示「⚠ 相邻参照同样偏糊」；若所有相邻照片都被过滤且 `filmstripAssets.length > 1`，空态提示「相邻照片同样偏糊，无更清晰参照」。
   - **手机**：单张全屏显示疑点照片。**按住画面看参照，松开回来**；轻点角标 `A/B` 固定切换。
   - 下方胶片条与 `orderedSuspectIds` 严格按拍摄时间升序 100% 同向；图例与角标统一将原「误报」改为「已排除」（琥珀标）。点疑点切换左图，点普通照片切换右图参照。
   - **操作栏收敛与双向不回卷导航**：
     - `◂ 上一个`：沿时间序回看上一张，首张置灰不回卷；
     - `左图标 1★ 淘汰`（本机 `左图移入待删`）：决策后按 `'after_decision'` 自动跳下一张待确认项，并自动清除目标的已排除标记；
     - `没问题（排除疑点）`：合并原分裂的「留 + 误报」为单一无损操作，写入本机 `falsePositiveIds` 且**保持原有星标不变**（`0★` 仍为 `0★`，`3★/4★/5★` 原样保留）；若此前误标淘汰则撤回淘汰标记，再次点击「已排除（恢复待审）」可恢复；
     - 连拍安全按钮（`planSafeBurstKeepBest`）：`仅留最佳 1 张，其余 N 张标 1★`（本机待删），保护高星最佳图不降级且跳过高星/已排除成员，封装为单个原子撤销批次；
     - `参照 X/Y ◀ ▶`：仅切换右侧参照图；
     - `下一个 ▸`：到达队尾绝不静默回卷 `1/N`；若全部已处理则 Toast 提示复核完成并返回总览，若前面仍有剩余待确认项则显式 Toast 提示并跳转至该项。
   - 角标显示原因、分数与全局位置（`#全局序号 · MM-DD HH:mm`），如 `失焦 · 主体 0.21（组内最佳 0.78）`。
4. **和主审片台衔接**：`DeckQuickFilterMode` 增加 `'suspect'`（文案 `⚠ 疑点`）；卡片、胶囊与快筛统计仅计入 `status === 'pending'` 的待确认疑点。
5. **未上云草稿撤销修复**：`handleUndo` 补齐对未上云 NAS 草稿（`wasAlreadyCloudSynced === false`）的 `allAssets` / `reviewNasAnnotated` / `postCommitOneStarAssets` 回滚，按 `prevPending?.starRating ?? prevAssetRating ?? 0` 准确还原。

### 16.9 分阶段实施（每阶段都要过 `npm run verify`、推送并安装到已连接真机）

| 阶段 | 状态与提交 | 内容 | 验收 |
| --- | --- | --- | --- |
| Q1 | ✅ 已合入并装机（`ef6496a`、`b8f4e30`） | 纯函数与存储：`qualityScoring.ts`、`qualityIndexPolicy.ts`、`qualityIndexStore.ts`、快筛 `'suspect'`；缓存放开到 `8 GB` 并加剩余空间检查（`storagePolicy.ts`、`storage.tsx`） | `npm run verify`（274/274 单测全绿）覆盖阈值、连拍排名、参照选择、脱敏索引与 8 GB 配额；已装入 `Andy iPhone13` 与 `changzuozhen的iPad` |
| Q2 | ✅ 已合入并装机（`77f9fc7`、`75783ed`、`e6d4062`） | `image-quality-analyzer` 原生模块（iOS Accelerate + iOS 18 美学分、Android Kotlin、TS 契约与 Web 降级），`demoProvider` mock；跨端 Laplacian 锁定 `0..255` 量纲 | Swift `swiftc` 类型检查与 Accelerate 数学自测通过；iOS Release 构建 0 error 链接 `libImageQualityAnalyzer.a`，已装入 `Andy iPhone13` 与 `changzuozhen的iPad` |
| Q3 | ✅ 已合入（`c780784`、`42f17c8`） | `qualityScanPlan.ts`、`qualityScanRuntime.ts`（本机并发 2 / NAS 分批与 `relay` 降并发 1 + 断点续扫）、`QualityScanSheet.tsx` 及 `photo-cull.tsx` 挂载 | `tests/quality-scan-runtime.test.mts` 与 `npm run verify`（282/282）通过；真机 1000 张与 NAS 杀进程续扫待用户实机核验 |
| Q4 | ✅ 已合入（`42f17c8`） | `SuspectTriageModal.tsx`（原因 Tab、compare 一致率分组、高置信默认全选批量 `RETAG_ASSET` 可撤销） | `npm run verify`（282/282）通过；待真机手势与撤销核验 |
| Q5 | ✅ 已合入（`42f17c8`） | `CompareReviewStage.tsx`（iPad `≥ 700pt` 分屏联动缩放 + 默认追脸放大；手机按住看参照 / A/B 切换；胶片条标红/绿；误报标记） | `npm run verify`（282/282）通过；待 iPad 横/竖屏与手机真机验收 |
| Q6 | ✅ 已合入（`f0edaa2`） | NIMA（idealo, Apache-2.0）按需下载/导入与 SHA-256 校验（不入仓）、CoreML / 可选 LiteRT 推理路径、`qualityEngine` 设置项（`settings/cull.tsx`）、存储页清理入口（`settings/storage.tsx`）与 `compare` 双引擎双向同步 | `npm run verify`（288/288）与 `swiftc -typecheck` 通过；模型未就绪时自动回退 `'system'` |
| Q7 | 🚧 收口合入中（本批次） | 疑点确认交互重构：`suspectQueueModel.ts`（4 档作用域、互斥四态、统一时间序、无回卷双向导航、连拍高星保护）、`qualityScoring.ts`（`resolveComparisonReference` 过滤已淘汰与更糊邻居）、`QualityScanSheet` / `SuspectTriageModal` / `CompareReviewStage` 改造、`qualityHelpModel.ts` 帮助文案与 `photo-cull.tsx` 全链路接线（整批原子撤销、未上云草稿星标回滚、无损「没问题（排除疑点）」） | 需过全仓 `npm run verify`（含 `suspect-queue-model` 与 `quality-help-model` 单测）、推送 `origin/main` 并安装至 `Andy iPhone13` 与 `changzuozhen的iPad` 实机核验 |

---

## 相关实测与收口文档

- 跨设备评审范围自动同步与星级照片完整加载（含 `2★` 独立展示）的实测结论、修复要点与设备安装记录，见 [photo-cull-sync-and-rating-todo.md](photo-cull-sync-and-rating-todo.md)（对应提交 `74830a9`）。
- 三视角全面审视与重构总结见 [three-perspective-refactor-summary.md](three-perspective-refactor-summary.md)。

---

## 17. 2027-01 三视角重构与架构解耦同步

### 17.1 纯引擎与巨石舞台组件拆分
- **`src/lib/photo-cull/cullEngine.ts`（`2,761 → 14` 行）**：保留 `export *` 兼容门面，拆分为 5 个高内聚纯领域模块：
  - `cullGroupingAndFilter.ts`（RAW+JPG 同词干成组、连拍聚类、排序、星标映射）
  - `synologyPhotosProtocol.ts`（Synology Photos API 版本协商、互斥参数、缩略图分级与并发限制）
  - `cullDeckReducer.ts`（核心审片状态机）
  - `cullReviewModel.ts`（复核统计、撤销文案与 1★ 清理清单）
  - `cullStageViewModel.ts`（快筛寻址、追脸胶囊与 Deck 完结态战果汇总 `buildDeckCompletionSummaryModel`）
- **`NasDuplicateCleanupModal.tsx`（`3,468 → 872` 行）**：拆出 `src/components/photo-cull/duplicate-cleanup/` 10 个子模块，并将跳转阶段二 `1★` 清理与全局一星中心统一接入 `scheduleAfterModalClose`（先关闭当前弹窗，延迟 `150ms` 再打开下一弹窗，避免 iOS 同帧双 `<Modal>` 吞弹窗）。
- **`SwipeDeckCard.tsx`（`3,231 → 1,070` 行）**：拆出 `src/components/photo-cull/deck-card/` 6 个子模块，新增可选 `hasEffectiveMark?: boolean`，动态切换下滑跳过浮标文案（`保持已标 · 下一张` vs `暂跳过 · 稍后回看`）。
- **宿主 `photo-cull.tsx` 拆解与全量 P0/P1 接线（基于 `ffbcd42`，含 Q7 统一疑点队列 / 4 档初筛范围 / 原子撤销）**：从 **`18,356 行 → 13,596 行`（净减 `4,760` 行 / `-25.9%`）**，拆出 9 个子模块（`styles/*`、`usePhotoCullReviewScanner.ts`、`PhotoCullHomeView.tsx`、`PhotoCullReviewView.tsx`、`DeckCompletionSummaryCard.tsx`），接入共享 `useSynologyAuthController`（`sessionName: 'Foto'`）+ `NasConnectionLoginModal`，并物理移除全仓零引用的 `src/components/PrimaryButton.tsx`。

### 17.2 审片专职 P0/P1 规则与交互升级
- **跳过不抹标 + 批量原子撤销**：`cullDeckReducer.ts` 在回看已有效标注照片时，`skip` 保留原标记并推进游标；`HistoryEntry` 支持可选 `batchId?: string` 与 `RETAG_BATCH` 单步原子回滚；`cullReviewModel.ts` 修复本机改标撤销误显 `未标星` 的问题。
- **双模式安全语义归一**：`gestureGuideModel.ts` 统一 NAS（`1★ 淘汰 / 3★ 入库 / 4★ 优选 / 5★ 精选`，微批上云不删原片）与本机（待删暂存池二次确认移入系统「最近删除」）；`DeckExitConfirmSheet` 显式拆分本机待删与归档数，优雅处理同步归零态。
- **进度与几何避让精确化**：`cullProgressMetrics.ts` 新增 `formatDeckTopPositionPill` / `formatDeckExitQueuePill`（隔离筛选子集与全范围统计、本机 0 待删不挂垃圾桶）；`adaptiveStageLayout.ts` 新增可选 `hasTopQuickFilterRow`（`+34pt`）与 `hasLocalAlbumDock`（`+76pt`）同步修正 `ZoomMinimap` 避让高度。
- **全舞台键盘盲审与初筛闭环**：`CullGestureGuideOverlay` / `DeckDisplaySheet` 统一嵌入三舞台快捷键速查表并修正幽灵顶栏 `?` 文案；`QualityScanSheet` 移除 `Q6` 工程代号，提供直达 `/settings/cull` 配置 NIMA 的入口并区分已载入可扫与全范围总张数；`CompareReviewStage` 与 `CullAuditStageModal` 均补齐捕获级快捷键（阻断底层主舞台透传）。
- **审片显示与设置对齐**：`settings/cull.tsx` 补齐「已淘汰视觉」（红框 / 废片压暗 / 斜角印章）三档切换，与 `DeckDisplaySheet` 1:1 保持同步。
