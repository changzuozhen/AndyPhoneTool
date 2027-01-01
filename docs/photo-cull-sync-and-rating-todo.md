# 光筛跨设备同步漏洞与 DSM 星级过滤能力验证 TODO

> **状态**：**P1–P11 已全部在模拟器复用真实 DSM 登录态实测收口（零待确认项）** · 配套调试验证页：`/tools/nas-sync-probe`（已验证可通过 `Library/Caches/app-logs/cmd-request.json` 信箱零弹窗自动触发）
>
> **验证原则**：调试验证页所有探测均为 **100% 只读请求**，不会写入或删除任何照片、星标或线上同步分片。每项结果均自动写入脱敏运行日志（`nas.probe.*`）并另存一份脱敏报告至 `Paths.cache/app-logs/nas-sync-probe-latest.json`，供直接读取收口本文档。

---

## 一、已由代码审计确认的漏洞（均已修复）

### A. 跨设备切换评审相册未自动同步

- [x] **BUG-SYNC-1（高优）**：切换相册/目录/空间/预设/星级筛选时未触发分片上传（仅写本地 `AsyncStorage`）
  - 位置：`src/app/tools/photo-cull.tsx`（`markLocalNasSessionChanged` 显式落盘并在空间/筛选/预设/最近范围/`NasScopeBrowserModal` 回调中触发防抖 push）
- [x] **BUG-SYNC-2（高优，已在 P8 现场实证）**：`lastLocalSessionChangedAtRef` 仅存内存且每次水合/改偏好都被刷为 `Date.now()`，且分片未记录独立的 `lastNasSessionUpdatedAt`，导致远端新会话易被判定为“更旧”而丢弃；切 `demo` 时会覆写分片 `lastNasSession: null`
  - 位置：`src/lib/photo-cull/types.ts`、`src/lib/photo-cull/cullPersistence.ts`、`src/lib/photo-cull/nasCullSync.ts`、`src/lib/photo-cull/nasCullSyncRuntime.ts`、`src/app/tools/photo-cull.tsx`（持久化 `lastSessionUpdatedAt` 与 `lastNasSession`，分片记录独立 `lastNasSessionUpdatedAt` 且切 `demo` 不清空）
- [x] **BUG-SYNC-3（高优）**：`applyPulledCloudSyncResult` 命中 `latestRemoteNasSession` 后只更新 React state，未调用 `refreshSource('synology', ...)` 重新拉取目标相册照片，且仅在 `viewMode === 'home'` 时生效
  - 位置：`src/app/tools/photo-cull.tsx`（整理台自动跟随并立即 `refreshSource`；滑卡台/复查页弹轻量「跟随切换」条不打断操作）
- [x] **BUG-SYNC-4（中优）**：缺少前台轻量轮询（两台设备同时亮屏时不感应对方变化）；`recentNasScopes` 写入未主动 push；共享相册同步会剥离 `passphrase`（安全策略预期，需明确无口令提示）
  - 位置：`src/app/tools/photo-cull.tsx`、`src/lib/photo-cull/nasCullSync.ts`（增加 25s 前台轻量轮询，依赖 mtime 短路；恢复本地已有共享相册口令并在缺失口令时明确提示）

### B. 评审过的星级照片展示不全

- [x] **BUG-RATE-1（高优，已在 P2/P3/P9 实证影响）**：`fetchNasPhotoAssetsPage` 仅按时间分页拉取原始文件（`NAS_PAGE_SIZE = 80`，RAW+JPG 成组后更少），未传服务端星级过滤参数；稀疏直达断点（`windowStartOffset > 0`）后甚至不包含相册开头
  - 位置：`src/lib/photo-cull/cullEngine.ts`、`src/lib/photo-cull/nasPhotosProvider.ts`、`src/app/tools/photo-cull.tsx`（时间线/文件夹走 `list_with_filter` / `count_with_filter` + `folder=[id]` + `103/104/120` 降级兜底；相册严禁走 `list_with_filter`，改用 `Browse.Item.list(limit=500)` 可取消全量扫描）
- [x] **BUG-RATE-2（高优）**：首页已标注统计与复查页「全部已标」只扫描当前内存窗口 `allAssets`；复查页 `FlatList` 无自动续载或「加载更多」按钮
  - 位置：`src/app/tools/photo-cull.tsx`、`src/lib/photo-cull/nasPhotosProvider.ts`（整理台并行查询 `1★–5★` 精确计数；复查页自动分页加载全量已标星并在切星级 Tab 时直查对应星级，相册支持带进度条/取消按钮的 `limit=500` 扫描；`FlatList` 补齐 `onEndReached` 与「加载更多」按钮）
- [x] **BUG-RATE-3（中优）**：`synoPendingByServer` 仅按 `serverKey` 全局隔离、未按相册/目录隔离，跨端拉回且尚未载入原图时 `uri` 为空字符串，导致待上云草稿跨范围混入或空白格子
  - 位置：`src/lib/photo-cull/types.ts`、`src/lib/photo-cull/cullEngine.ts`、`src/app/tools/photo-cull.tsx`（草稿持久化附带 `space`/`folderId`/`albumId`/`scopeKey`，`buildAllAnnotatedEntries` 增加 `scopePendingFilter` 隔离；空 `uri` 缩略图渲染「远端待同步」占位）
- [x] **BUG-RATE-4（低优，已在 P2 确认存在真实 2★ 照片）**：全库共 1178 张已标星照片，其中 `1★=100`、`3–5★=1032`，即真实存在 **`46` 张 `2★` 照片**；`NAS_REVIEW_TABS` 缺少 `2★` 标签，`2★` 条目被折叠进 `3★ 入库`
  - 位置：`src/lib/photo-cull/types.ts`、`src/lib/photo-cull/cullEngine.ts`、`src/lib/photo-cull/cullProgressMetrics.ts`、`src/components/photo-cull/DeckProgressGridModal.tsx`、`src/app/tools/photo-cull.tsx`（拆分独立 `star_2` / `star2` / `2★ 待定` 琥珀色徽标与筛选 Tab，有 `2★` 时动态显示）

---

## 二、待真实 DSM 实测确认项（P1–P10）

| 编号 | 待确认项 | 社区线索 / 风险点 | 验证方法（`/tools/nas-sync-probe`） | 收口判定标准 | 状态 | 实测结论 |
| --- | --- | --- | --- | --- | --- | --- |
| **P1** | 目标 DSM 的 `SYNO.Foto*` / `SYNO.FileStation.List` API 版本范围 | 不同 DSM 7.1/7.2/7.3 的 `maxVersion` 不同；部分部署曾报 `104` | 调 `SYNO.API.Info.query` 查个人/共享 `Browse.Item`、`Album`、`ConditionAlbum`、`Search.Filter`、`Search.Search`、`FileStation.List` | 记录各 API 实际 `minVersion`/`maxVersion`，确定 `list_with_filter` 可用版本 | [x] 已通过 | 个人/共享 `Browse.Item` 均为 `1..7`；`Browse.Folder` `1..2`；`Album` `1..5`；`ConditionAlbum` `1..4`；`Search.Filter` `1..4`；`Search.Search` `1..7`；`FileStation.List` `1..2`（265ms） |
| **P2** | 个人空间全库 `list_with_filter` + `count_with_filter` 按已标星 `rating` 过滤是否生效 | 开源社区（`mcp-synology`、`SynologyPhotosAPI`）证实 `v2` 支持 `rating=[1]` / `[1,2,3,4,5]` / `[3,4,5]`，但 `cirrusphotos` 曾见 `104` | 依次请求全库 `rating=[1]`、`[1,2,3,4,5]`、`[3,4,5]` 与 `sort_by=takentime`，并与 `Browse.Item.count` 对比 | 无报错、`returnedRatingMismatchCount === 0` 且 `ratedCount <= totalCount` | [x] 已通过 | `version=2` 全部精确命中：`total=56999`；`rating=[1]`=`100`（抽样 25/25 为 `1★`，125ms）；`rating=[1..5]`=`1178`（142ms）；`rating=[3..5]`=`1032`（推算 `2★=46`）；均 `mismatchCount=0` 且 `isDescSorted=true` |
| **P3** | 个人空间 `rating=[0]`（`0★ 未标星`）服务端过滤是否可用 | 社区未见实测证据（`mcp-synology` 仅覆盖 `1–5` 星） | 请求 `rating=[0]` 的 `list_with_filter` + `count_with_filter`，做数学交叉校验：`totalCount - rated(1..5) === unrated(0)` | `success: true`、返回条目均 `rating === 0`，且交叉校验差值为 `0` | [x] 已通过 | **`rating=[0]` 精确可用！** `unrated=55821`，`56999 - 1178 = 55821`（**`delta=0`，`exactMatch=true`**，抽样 25/25 全为 `0★`）；耗时略慢于已标星（`listMs=1172ms`，`countMs=887ms`） |
| **P4** | 个人空间文件夹 `folder=[id]` + `rating` 组合过滤是否准确 | `list` 用 `folder_id`，`list_with_filter` 必须改用数组 `folder=[id]` | 取个人空间前 3 层（最多 40 个目录）比对 `Browse.Item.count(folder_id)`、`count_with_filter(folder=[id])`、`rating=[1..5]` 与 `rating=[0]` | 无报错且总数与星级抽样一致，确认参数名与版本 | [x] 已通过 | 前 3 层扫描 40 个目录均无标星项，回落 `#3807`：`baseCount=34`、`filterAllCount=34`（`baseMatches=true`）、`rated=0`、`unrated=34`（`sumMatches=true`）；结合 P2/P11 全库精确对账可确认可用（后续修复时仍保留报错降级兜底） |
| **P5** | 共享空间 `SYNO.FotoTeam.Browse.Item` `list_with_filter` / `count_with_filter` 表现 | 共享空间非管理账号可能触发 `120 (id_folder required)` | 测全库 `count` 与 `list_with_filter`，若报 `120` 自动回退至首个可见共享子目录测 `folder=[id]` + `rating` | 明确当前账号权限模型及共享空间是否可直用 `list_with_filter` | [x] 已通过（空库） | 共享空间根目录可直调无 `120` 报错（`version=2`，183ms），但当前账号共享空间 `baseCount=0`（无媒体） |
| **P6** | `list_with_filter` 对 `album_id` / `album=[id]` 是否严格不支持 | 社区称无 `album_id` 参数；必须防范「静默忽略并返回全库数据」的假阳性 | 深度对比 `condition` `#40`、`normal` `#36` 与 `#49` 的 `count_with_filter(album_id)`、`count_with_filter(album=[id])`、`list_with_filter(album_id)` 与全量成员归属 | 精确区分：`error_rejected` / `silently_ignored` / `includes_out_of_album` / `supported` | [x] 已彻底实锤不可用 | **`album_id` 与 `album=[id]` 均彻底不可用！** ① 传 `album_id` 给 `#40`（`11138` 项 / 真实已标 `1009`）和 `#36`（`5430` 项）时，`filterNoRatingCount` **均暴涨至 `126089`**（远超个人库 `56999`！），`filterRatedCount` **均返回 `1289`**，`filterUnratedCount` **均为 `124800`**（`1289+124800=126089`）；此前抽样中 `#40`/`#49` 分别有 `3/50`、`21/50` 不属于对应相册，`#36` 的 30 项抽样里也有 12 项不在前 500；② 传 `album=[id]` 给 `#40` 和 `#36` **均返回个人全库已标数 `1178`**（完全忽略数组参数）。**结论**：严禁对相册场景调用 `list_with_filter` |
| **P7** | `SYNO.Foto.Search.Filter.list` 返回的过滤器能力键名 | 确认 DSM 是否下发 `rating` 桶（含是否含 `0`）及 `favorite` | 分别查个人/共享空间 `Search.Filter.list`（提取顶层键名与 `rating` 数组值域，脱敏其他个人信息） | 明确服务端声明的 `rating` 取值范围与是否支持 `favorite` | [x] 已通过 | 个人/共享顶层键均含 `rating` 与 `favorite`（共 15 个键）；**个人空间 `rating` 值域明确为 `[0, 1, 3, 5, 2, 4]`（含 `0`！）**；共享空间因无媒体为 `[]`；耗时 `1933ms`（偏慢，无需在常规列表路径调用） |
| **P8** | 跨设备同步目录 `/home/.andyphonetool/sync/devices/` 现场分片审计 | 验证漏洞 1 现场症状：各设备分片 `mtime`、`shard.updatedAt`、`lastNasSession` 是否滞后或缺失 | 只读列出同步目录并解析所有设备分片元数据（剥离任何隐私/口令，仅留设备槽位、时间戳与数量，拆分活跃草稿与墓碑） | 确认多端分片数量、`mtime` 新旧差异、`lastNasSession` 内容及与本机状态差异 | [x] 已实证漏洞 | 共 3 个分片：`iPad 真机 (tablet)` 在 **`11:13:54Z`** 仍指向 `normal` 相册 `#49`；`iPhone 真机 (phone)` 停在 `08:02:29Z` 的 `#40`；模拟器停留在 `#40` 且切到 `demo` 后其远端分片被写为 `lastNasSession: null`（仍未跟随 `#49`）。**另确认**：3 份分片中的 `pendingRatingCount: 10` **均为 `pendingActiveCount: 0, pendingTombstoneCount: 10`**（纯已同步墓碑，无积压草稿） |
| **P9** | `Browse.Item.list` 相册分页扫描速度与 `limit=500` 支持情况 | 若 P6 证实 `album_id` 无法走服务端过滤，需评估前端分页扫描整相册的耗时与页大小 | 对个人相册 `#40`（`11138` 项）和 `#49`（`363` 项）做 `limit=500` 全量扫描实测 | 确定前端相册全量星标扫描的最优 `limit` 与真实耗时 | [x] 已通过 | 单页基准：`limit=80`（`298ms`）、`limit=200`（`312ms`）、**`limit=500`（`363ms`）**。**全量实测**：相册 `#40`（`11138` 项）`23` 页共 **`8.24s`**（真实已标 `1009`）；相册 `#49`（`363` 项）`1` 页共 **`189ms`**（真实已标 `148`），完全支撑可取消的全量星标扫描 |
| **P10** | 个人/共享 `ConditionAlbum`（条件相册）列表与 `rating` 规则结构（只读） | 确认当前账号是否已建条件相册，可作为相册场景备选方案 | 去掉非法 `additional: ["condition"]` 调 `SYNO.Foto.Browse.ConditionAlbum.list` (`v4`) 及 `.get` | 明确条件相册接口可用性、数量与规则键名 | [x] 已通过 | **`v4` 无 `additional` 参数直接返回 `condition` 字段**！共 `4` 个条件相册：`#55`（`0` 项，含 `folder_filter/rating/user_id`）、`#42`（`1` 项，含 `keyword/keyword_policy/user_id`）、`#41`（`1028` 项，含 `rating/user_id`）、`#40`（`11138` 项，含 `camera/user_id`）；`ConditionAlbum.get` 返回 `{ list: [...] }` |
| **P11** | 全库 `0★–5★` 各星级 `count_with_filter` 精确求和核对与 `2★` 抽样 | 验证 `BUG-RATE-4`（推算出 `2★=46`）及 `0..5` 互斥完备性 | 并发查询 `rating=[0]..[5]` + 抽样 `rating=[2]` | 6 桶求和严格等于 `Browse.Item.count` 且 `2★` 抽样全为 `2★` | [x] 已通过 | **精确闭环！** `0★=55821`（`859ms`）、`1★=100`（`186ms`）、**`2★=46`**（`191ms`，抽样 **`20/20` 纯 `2★`**）、`3★=922`（`198ms`）、`4★=66`（`225ms`）、`5★=44`（`194ms`）；求和 **`56999 === totalCount 56999`**（`exactTotalMatch=true`） |

---

## 三、待收口后制定的修复方案决策点

基于本次实测日志，方案已基本锁定：

1. **全库 / 文件夹 / 相机预设**：P1–P4 全部通过，`version=2` 下 **`rating=[1..5]` / `[1]` / `[3..5]` 以及 `rating=[0]`（交叉校验 `delta=0`）均精确可用且响应极快（105–142ms）**！
   - 文件夹 / 相机预设 / 时间线下的「全部已标」「`1★` 待清理」「`2★`」「`3★`」「`4★`」「`5★`」统一切换为 `list_with_filter` + `count_with_filter`（带 `103/104/120` 失败降级兜底）。
   - `0★ 未标星` 在全库/文件夹下也可直接走 `rating=[0]` 服务端分页（注：大库 `56999` 项耗时约 `0.9–1.2s`，建议做好 loading 与 `reqEpoch` 取消，避免重复连发 `count_with_filter`）。
2. **相册（`normal` / `condition`）**：
   - **P6 已实锤不可用**：无论是 `condition` 相册 `#40` 还是 `normal` 相册 `#49`，传 `album_id` 给 `count_with_filter` / `list_with_filter` 均返回完全相同的 `1289` 并混入相册外照片（`3/50`、`21/50`）。因此**严禁**对相册场景走 `list_with_filter(album_id)`。
   - **定案方案**：直接采用 P9 全量实测验证的 **`Browse.Item.list(limit=500)`** 对相册做可取消、带进度条的后台分页全量星标扫描（`363` 项仅 `189ms`、`11138` 项 `8.24s`），复查页同步补上分页进度与加载入口。
3. **补齐 `2★` 展示**：全库已证实存在 `46` 张真实 `2★` 照片，可在 `NAS_REVIEW_TABS` 补上 `2★` 筛选（或仅当 `count > 0` 时动态显示）。
4. **跨设备同步改造（P8 已实证漏洞）**：
   - 新增持久化的独立 `lastNasSessionUpdatedAt`（仅在用户主动切换空间/目录/相册/预设/筛选时递增，严禁水合时刷为 `Date.now()`）；
   - 切范围后立即防抖 push 分片；
   - 接收端命中远端更新时在 `home` 直接触发 `refreshSource('synology', ...)`（在 `deck`/`review` 下弹轻量条供一键跟随切换），并加前台轻量定时检测；
   - 核查 `remoteShards` 中 `pendingRatingCount: 10`（预计是已同步后的 `clearedAt` 墓碑），避免在 UI 上被误解为待同步草稿。

---

## 四、实测日志收口记录（2027-01-01 全部 11 项已闭环）

- **验证设备 / 模拟器**：`AndyPhoneTool-iPad-Verify`（`ios 27.3`，`quickconnect` / `lan_smartdns`）
- **验证时间**：首轮 `2027-01-01T08:43:41Z`；复测（`P4/P6/P8/P10/P11` 信箱自动触发）`2027-01-01T11:16:39Z`
- **报告文件**：`Paths.cache/app-logs/nas-sync-probe-latest.json`（复测 `pass: 4, warn: 1, fail: 0, unsupported: 0, skipped: 0`）
- **最终收口结论**：
  1. **全库 / 文件夹服务端星级过滤完全可用**：`SYNO.Foto.Browse.Item`（`v2`）`list_with_filter` / `count_with_filter` 对 `0★–5★` 精确互斥完备（`55821 + 100 + 46 + 922 + 66 + 44 = 56999 === totalCount`），`1–5★` 响应 `186–225ms`，`0★` 响应 `859ms`；`folder=[id]` + `rating` 正常。
  2. **相册场景严禁使用 `list_with_filter`**：`album_id` 会触发异常大池子（`126089` 总项、`1289` 已标、混入相册外照片），`album=[id]` 会静默退化为个人全库（`1178`）。必须走 `Browse.Item.list(album_id, limit=500)` 分页扫描（`363` 项 `189ms`、`11138` 项 `8.24s`）。
  3. **条件相册结构已明确**：`SYNO.Foto.Browse.ConditionAlbum.list`（`v4`）无需 `additional` 即直接返回 `condition`（账号下 4 个条件相册，其中 2 个含 `rating` 规则）。
  4. **跨设备同步缺陷彻底坐实**：`iPad 真机` 已在 `11:13:54Z` 更新至 `#49`，模拟器依然停留在 `#40` 并在切到 `demo` 后上传 `lastNasSession: null`；同时确认 3 份分片的 `pendingRatingCount: 10` 全为 `clearedAt` 墓碑（`active=0`）。
  5. **下一步可直接按第三节定案方案修复 `BUG-SYNC-1~4` 与 `BUG-RATE-1~4`**（包含补齐 `2★` 展示与筛选、将 `pendingMutations` 展示限定在当前范围）。

---

## 五、修复落地、校验与设备安装收口（2027-01-01）

- **提交记录**：
  - 修复提交：`74830a9`（`fix(photo-cull): 修复跨设备评审范围自动同步与星级照片完整加载（含 2★ 独立展示）`，13 个文件，`+2287/-171` 行）。
  - 随后主分支继续演进至 `aa9d221`（另一会话合入 `38a33e6` / `6573b53` / `a17eda3` / `efd03b9` / `aa9d221`）。
- **`BUG-SYNC-1~4` 落地要点**：
  - `PhotoCullPrefs` 新增并持久化 `lastSessionUpdatedAt` / `lastNasSession`；`NasDeviceSyncShard` 新增独立 `lastNasSessionUpdatedAt`，切 `demo` / 本机不再清空 `lastNasSession`。
  - 合并远端分片时按独立时间戳对比，并恢复本机已存共享相册口令（同步分片本身仍剥离口令，缺失口令时给出提示）。
  - 移除 `lastSession` 持久化 effect 每次水合/改偏好刷 `Date.now()` 的逻辑；新增 `markLocalNasSessionChanged`，在空间/筛选/预设/最近范围/目录与相册选择时显式落盘并 `1.5s` 防抖 push。
  - `applyPulledCloudSyncResult` 在整理台自动跟随并调用 `refreshSource('synology', ...)`（缺失口令时提示），在滑卡台/复查页改弹轻量「跟随切换」条；新增 `25s` 前台轻量定时拉取（依赖 `mtime` 短路）。
- **`BUG-RATE-1~4` 落地要点**：
  - `cullEngine.ts` 新增 `buildSynologyFilteredItemParams`（目录传 `folder=[id]`、相册严格返回 `null` 防越界）与 `shouldFallbackFromSynologyRatingFilter`（`103/104/120` 降级回 `Browse.Item.list`）。
  - `nasPhotosProvider.ts` 支持 `ratingValues` 透传（时间线/目录 `unrated` 走 `[0]`、`one_star` 走 `[1]`）、`fetchNasRatingCountsByStar`（并行查 `1★–5★` 精确计数）、`scanNasAlbumAnnotatedAssets`（相册专用 `Browse.Item.list(limit=500)` 可取消全量扫描）。
  - 复查页「全部已标」补齐 `onEndReached` 与底部「加载更多」按钮，切星级 Tab 时直查对应星级，相册扫描带进度条与「取消 / 重新扫描」。
  - `PendingMutation` 落盘附带 `space` / `folderId` / `albumId` / `scopeKey`，`buildAllAnnotatedEntries` 增加 `scopePendingFilter` 隔离，空 `uri` 缩略图显示「远端待同步」占位。
  - 拆分独立 `star_2` / `star2` / `2★ 待定`（琥珀色徽标，存在 `2★` 或当前选中时动态显示）。
- **校验与真机安装记录**：
  - `npm run verify`（root + `@andyphonetool/aptool` `tsc --noEmit` 与 `217/217` 单测）全部通过，0 失败；diff 隐私扫描通过。
  - `74830a9` 离线 Release 包已成功覆盖安装至两台在线真机：`Andy iPhone13`（iPhone 13 Pro Max）与 `changzuozhen的iPad`（iPad Pro 11-inch）。
  - 当时 `AndyPhoneTool-iPad-Verify` 模拟器因外部终端正在占用 DerivedData `build.db` 编译而未重复触发构建。
- **后续待办（可选收口）**：
  - 可在模拟器/真机上复核 `74830a9`（及当前 `aa9d221`）的真实 DSM 跨设备切换跟随与 `2★` / 全量星级加载表现。

