# 相册滑卡整理（光筛 / Photo Cull）· 交互与架构设计规格

> **状态**：P0–P3 已分阶段重构落地 · **唯一事实源**：本文档作为后续迭代与多端协同开发的统一交互与工程规格。
>
> 适用范围：`src/app/tools/photo-cull.tsx`、`src/lib/photo-cull/*`（含 `cullEngine.ts`、`cullPersistence.ts`、`nasPhotosProvider.ts`、`localMediaProvider.ts`、`zoomMath.ts`）、`src/components/photo-cull/*`（含 `SwipeDeckCard.tsx`、`CameraPresetModal.tsx`、`NasScopeBrowserModal.tsx`、`NasOneStarCleanupModal.tsx`）、`src/lib/synology/nasKeychain.ts`。

## 1. 文档定位与核心设计原则

本规格书解决「本机相册 + 群晖 Synology Photos 双模滑卡整理」的完整交互链路与状态机一致性问题，为后续重塑代码结构提供清晰边界。核心设计原则如下：

1. **连接与范围解耦**：NAS 连接与鉴权只负责建立可复用会话（与下载管理模块共享钥匙串），绝不在登录弹窗强制要求选择相册空间或文件夹。
2. **双源独立语义**：本机相册与群晖 NAS 拥有不同的底层存储、回收站机制与下游流转需求，严禁共用同一套混杂的持久化进度表和误导性文案。
3. **滑卡非破坏性 + 后置专门清理**：高频滑卡阶段在 NAS 模式仅写入可逆、可撤销的星标决策（`1★/3★/4★/5★`），真实文件删除统一收口到标记提交后的独立高危清理步骤。
4. **待提交草稿持久化，零幽灵照片**：任何尚未提交的暂存变更必须即时落盘，并与「已完成/已审」状态严格隔离，防止进程重启或杀后台后出现照片凭空消失且变更丢失。
5. **轻量无标记相邻对比**：在滑卡流程中提供左右边缘轻点快速翻看上一张/下一张的能力，纯粹切换视图不做标记，方便连拍挑图与微表情对比。
6. **分页加载与缩略图分级**：移除本地/NAS 硬截断上限，网格与胶片条使用小尺寸缩略图，主卡与放大使用高清图，兼顾局域网直连与 QuickConnect Relay 中继体验。

---

## 2. 已锁定产品决策（D1–D5）

| 编号 | 决策主题 | 最终定案 | 关键约束 |
| --- | --- | --- | --- |
| **D1** | **NAS 清理安全边界** | **方案 B + 标记后专门清理** | 滑卡左滑在 NAS 模式仅写 `1★ 淘汰`（非破坏性、可撤销、跨端同步）；真实删除收口至标记提交后的独立「`1★ 待清理` 专门清理流程」，需展开成组文件清单并经二次确认。相机评审预设默认开启「仅标星安全模式」，隐藏直接删除入口。 |
| **D2** | **NAS 默认手势语义** | **方案 A** | 左滑 = `1★ 淘汰`；右滑 = `3★ 入库`；上滑 = `5★ 精选`；底部快捷胶囊提供 `4★ 优选` 与直达 `1★/3★/4★/5★`；下滑 = 仅本轮跳过（不写库）。 |
| **D3** | **NAS 范围双场景拆分** | **全库/目录评审 + 相机评审预设** | 场景一：全库时间线、目录树下钻、相册（个人空间）及状态筛选（`0★ 未标星` / `全部` / `1★ 待清理`）；场景二：可配置的「相机评审预设」（如 `/camera-inbox`），一键进入并默认启用同词干成组与仅标星保护。 |
| **D4** | **下滑「跳过」语义** | **仅在当前这轮滑卡内跳过** | 仅写入内存 `sessionSkippedIds` 并推进当前索引，不落盘 `reviewedIds`，支持当前轮内立即 Undo，下次重新打开该范围时照片自然重现。 |
| **D5** | **左右边缘单击快速翻看** | **无标记纯浏览切图** | 轻点主卡片左侧/右侧边缘快速切到上一张/下一张，不修改 `pendingMutations` 与 `reviewedIds`，不写入历史标记；放大查看时自动禁用以防误切。 |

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
  L3["Layer 3 · 沉浸滑卡与对比台<br/>四向手势 / 快捷胶囊 / 边缘轻点无标记快翻 / 缩放与视口锁定 / 仅本轮跳过"]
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

### 4.2 Layer 1：连接与认证解耦

- **复用共享凭据**：完全复用 `src/lib/synology/nasKeychain.ts`，统一支持 QuickConnect 自动解析择优、直连（`nas.local` / `<NAS_HOST>` / `my-nas.example.com`）、自签名 HTTPS 证书 SHA-256 指纹固定（TOFU Pinning）、两段式 2FA 动态码、Keychain 可信设备 `device_id` 长期免码与剪贴板 6 位验证码自动识别填入。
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
| **左右边缘单击** | 上一张 / 下一张（无标记） | 上一张 / 下一张（无标记） | **上一张 / 下一张（无标记）** | **上一张 / 下一张（无标记）** |
| **卡片中间双击** | `2.4x` 对焦点放大 / 还原 | `2.4x` 对焦点放大 / 还原 | `2.4x` 对焦点放大 / 还原 | `2.4x` 对焦点放大 / 还原 |

> **文案强制红线**：在 NAS 滑卡及阶段一结算页中，左滑和 `1★` 的所有浮标、Toast、计数胶囊与按钮文案必须使用「**`1★ 淘汰`**」「**待同步星标**」，**严禁**出现「待删」「移入回收站」或「预计释放 xx MB」等误导性字样；只有进入 Layer 6 阶段二专门清理页时，才展示真实文件删除与预计释放空间。

#### 4.4.2 左右边缘单击快速翻看（无标记纯浏览）规格

为了方便用户快速左右对比相邻两张照片（如连拍眨眼、焦点微差），在 `src/components/photo-cull/SwipeDeckCard.tsx` 中新增边缘单击导航：

- **热区划分**（基于卡片视口宽度 `viewportW`）：
  - **左边缘区**：`0 <= tapX < viewportW * 0.24` → `onStepRelative(-1)`（上一张，无标记）
  - **中立安全区**：`viewportW * 0.24 <= tapX <= viewportW * 0.76` → 不翻页（仅保留双击缩放，防单手握持或双击看图误切）
  - **右边缘区**：`viewportW * 0.76 < tapX <= viewportW` → `onStepRelative(+1)`（下一张，无标记）
  - 热区仅覆盖主卡片图像区域，不含顶部导航栏、底部快捷胶囊与连拍胶片条。
- **手势冲突仲裁**：
  1. **放大态禁用**：仅当 `isTop && scaleSV.value <= 1.02 && !isPinching.value && panMode.value === 0` 时允许边缘单击翻页；放大查看细节时自动关闭，避免平移查看边缘细节后轻触误跳图。
  2. **双击优先**：定义 `singleEdgeTap = Gesture.Tap().enabled(isTop).numberOfTaps(1).maxDuration(250).maxDistance(12)`，并通过 `Gesture.Exclusive(doubleTap, singleEdgeTap)` 组合（再与 `pinchGesture`、`panGesture` 并行）。这样用户在边缘快速双击时优先触发焦点缩放，而不会先误翻一张。
  3. **拖拽抑制**：当 `panGesture`（`minDistance(8)`）进入拖拽模式后，单击手势自动失效。
- **视觉与触觉反馈**：
  - 切换成功：触发轻触觉 `Haptics.selectionAsync()`，并在对应侧边缘显示约 `160ms` 的半透明 `<` / `>` 微闪浮标提示方向；
  - 边界反馈：已在首张点左侧或末张点右侧时，不越界、不产生任何状态变更，仅给轻微弱化闪动或轻震反馈；
  - **不写状态**：绝不改动 `pendingMutations`、`reviewedIds`、`history` 或 `sessionSkippedIds`。
- **与视口锁定（`zoomLocked`）协同**：若用户主动开启了验焦视口锁定（`zoomLocked === true`），仍可通过顶部 `<` / `>` 按钮或连拍胶片条切图，并保持当前缩放倍率与视口偏移以便像素级对比两张照片合焦位置；未锁定态直接通过左右边缘轻点极速翻看。

#### 4.4.3 下滑「仅本轮跳过」语义

- `CullDeckState` 新增 `sessionSkippedIds: string[]`（纯内存字段，不落盘）。
- 执行 `DECIDE_CURRENT` 且 `decision === 'skip'` 时：
  - 不写入持久化 `reviewedIds`；
  - 不创建 `PendingMutation`；
  - 将当前 `asset.id` 记入 `sessionSkippedIds`，推入 `history`（支持立即点击 Undo 退回），并将 `currentIndex` 推进 `+1`。
- 用户离开当前范围并重新进入时，`sessionSkippedIds` 清空，之前跳过的照片自然重现等待决策。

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

`AsyncStorage` 存储键按数据源严格拆分，彻底告别旧版混池：

| 存储键名 | 持久化内容 | 说明 |
| --- | --- | --- |
| `andy_tool_photo_cull_local_reviewed_v2` | `Record<string, CullDecision>` | 仅保存**本机相册**已显式 `keep` 或已提交完成的记录 |
| `andy_tool_photo_cull_local_pending_v2` | `Record<string, PendingMutation>` | 本机待提交草稿，每次变更立即落盘（防杀后台丢失） |
| `andy_tool_photo_cull_syno_pending_v2` | `Record<serverKey, Record<string, PendingMutation>>` | 按服务器 + 账号键隔离保存 NAS 待提交星标草稿；**NAS 已审进度以服务端 `rating > 0` 为唯一事实源，不再落盘易漂移的本地 NAS `reviewedIds`** |
| `andy_tool_photo_cull_camera_presets_v1` | `CameraReviewPreset[]` | 用户自定义相机评审预设列表 |
| `andy_tool_photo_cull_capsules_v1` | `QuickCapsule[]` | 快捷标签/星标胶囊配置（沿用既有） |
| `andy_tool_photo_cull_prefs_v1` | `{ gestureMode, sortOrder, activePresetId }` | 交互偏好设置 |

**旧版 `v1` 迁移策略**：首次启动检测旧键 `andy_tool_photo_cull_reviewed_v1` 时，仅提取非 `syno:` 前缀的条目迁移至 `local_reviewed_v2`；丢弃旧版混入的 `syno:` 本地伪进度（直接由 NAS 服务端真实 `rating` 接管），避免旧版幽灵照片残留。

---

## 6. 两阶段提交与专门后置清理（Layer 5 & Layer 6）

### 6.1 阶段一：批量结算提交（Review Queue）

- **本机相册结算**：
  - 支持筛选：`全部` / `待删` / `精选` / `自定义相册`；
  - 支持 3 列暗房网格预览、单张大图复查、单张/批量救回（`RESCUE_PENDING` / `RESCUE_BATCH`）；
  - 提交顺序：先执行目标相册归档（`commitLocalFavoritesAndAlbums`），再一次性调用 `MediaLibrary.deleteAssetsAsync`（仅弹一次系统框移入「最近删除」）。
- **群晖 NAS 结算**：
  - 支持筛选：`全部` / `1★ 淘汰` / `3★ 入库` / `4★ 优选` / `5★ 精选`；
  - 按钮文案明确：「同步提交星标（N 组 · 不删除原文件）」；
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

个人空间统一使用 `SYNO.Foto.*`，共享空间统一使用 `SYNO.FotoTeam.*`（均通过 `/webapi/entry.cgi` + 无 Cookie `_sid` 模式调用，复用 `nasKeychain.ts` TLS Pinning 与自动重登）：

| 能力 | 个人 / 共享 API | 关键参数与说明 |
| --- | --- | --- |
| **目录树列表** | `Browse.Folder` (`v1`, `method=list`) | `id`（根为 `0`）、`offset`、`limit`；支持逐级下钻与面包屑 |
| **时间线 / 媒体列表** | `Browse.Item` (`v1`, `method=list`) | `folder_id`（可选，缺省配合筛选全库）、`offset`、`limit`、`sort_by`、`sort_direction`、`additional=["resolution","rating","thumbnail"]` |
| **时间线聚合** | `Browse.Timeline` (`v1`, `method=get`) | 支撑全库按年/月/日切片定位 |
| **个人相册列表** | `SYNO.Foto.Browse.Album` (`v1`, `method=list`) | 仅个人空间支持，用于按相册评审 |
| **缩略图拉取** | `Thumbnail` (`v2`, `method=get`) | `type=unit`、`mode=download`、`cache_key`；网格/胶片条传 `size=sm`/`m`，主卡与缩放传 `size=xl` |
| **星标写入（阶段一）** | `Browse.Item` (`v1`, `method=set`) | `id=[...]`（同词干整组 ID JSON 数组）、`rating=0\|1\|3\|4\|5` |
| **删除文件（阶段二）** | `Browse.Item` (`v1`, `method=delete`) / `BackgroundTask.File` | 仅在阶段二高危二次确认后调用，按整组 `synologyItemIds` 传递并核对返回结果 |

> 补充：实际可用版本以各台 DSM 的 `SYNO.API.Info` 返回为准，调用前保持兼容 DSM 7.2+ 常规 `v1/v2` 参数契约。

---

## 8. 分阶段实施路线图（P0–P3）与验收准则

后续新开会话按以下四个阶段循序推进；**每阶段完成后必须通过 `npm run verify`（`tsc --noEmit` + 全量单测）与真机实测，并及时提交中文 commit 推送至远端以便多机协同**：

| 阶段 | 核心目标 | 涉及主要文件 | 关键单测与验收准则 |
| --- | --- | --- | --- |
| **P0 · 地基重构** | 登录解耦（移除目录/空间输入）；分源持久化 `v2`（消灭幽灵照片）；`sessionSkippedIds` 仅本轮跳过；`folderId + stem` 分组修复；NAS 默认方案 A 手势与非误导文案 | `src/lib/photo-cull/types.ts`、`cullEngine.ts`、`nasPhotosProvider.ts`、`src/app/tools/photo-cull.tsx`、`tests/toolkit-logic.test.mts` | ① 不同目录同名 `DSC00001.JPG` 不误合并；<br>② 下滑跳过不进 `reviewedIds`，重进可复现，Undo 正常；<br>③ 模拟重启后未提交 `pending_v2` 完整恢复，无幽灵照片；<br>④ NAS 左滑显示 `1★ 淘汰`、右滑生成 `3★` 变更、上滑 `5★`、底栏 `4★` |
| **P1 · 对比手势** | 落地左右边缘单击无标记快速翻看（`0–24%` / `76–100%`）、`Gesture.Exclusive` 双击仲裁、轻触觉与微闪 `<` / `>` 提示、视口锁定协同 | `src/components/photo-cull/SwipeDeckCard.tsx`、`src/app/tools/photo-cull.tsx` | ① 轻点左右边缘切图不改 `pending`/`reviewed`/`history`；<br>② 边缘双击触发放大而非翻两张；<br>③ 放大态下边缘轻触不误切；<br>④ 首尾边界安全无越界 |
| **P2 · 双场景与性能** | NAS 场景一（空间切换 × 时间线/目录树/相册 × 状态筛选）、场景二（相机评审预设增删改与迁移）、游标分页移除 160/180 硬上限、`sm`/`m`/`xl` 缩略图分级与 Relay 并发限制 | `src/lib/photo-cull/nasPhotosProvider.ts`、`localMediaProvider.ts`、`src/app/tools/photo-cull.tsx`、新范围/预设弹窗组件 | ① 登录不填目录即可进入 NAS 整理台；<br>② 预设支持一键进目录且目录缺失不毁登录态；<br>③ 超过 200 张媒体可正常翻页加载；<br>④ 网格/胶片条请求 `sm`/`m` 而非 `xl` |
| **P3 · 专门清理** | 落地 Layer 6 阶段二「`1★ 待清理`」专门清理页：成组文件清单展开、精确总字节、DSM 回收站警示、显式勾选确认、`starOnlyGuard` 护栏与失败重试 | `src/lib/photo-cull/nasPhotosProvider.ts`、`src/app/tools/photo-cull.tsx`、清理确认弹窗组件 | ① 相机预设默认隐藏直接删除；<br>② 清理页完整列出每组 RAW/JPG/XML 副文件；<br>③ 未勾选回收站警示前禁用确认按钮；<br>④ 删除失败项保留可重试 |

### 多机协同与提交规范

- 每个 P0–P3 子阶段验收通过后，运行 `npm run verify` 并提交清晰的中文 Conventional Commit（如 `refactor(photo-cull): P0 分源持久化与跨目录分组修复`），及时推送远端分支以保持多台开发机同步。
- 若本机或他机同时更新原生模块（如 `modules/`），切换设备后按 `docs/setup.md` 与 `npm run tool` 执行对应构建。
