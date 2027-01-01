# 光筛跨设备同步漏洞与 DSM 星级过滤能力验证 TODO

> **状态**：待实测收口（配套调试验证页：`/tools/nas-sync-probe`，入口位于「设置 → 调试诊断 → NAS 同步与星级过滤验证」或悬浮调试台快捷路由）
>
> **验证原则**：调试验证页所有探测均为 **100% 只读请求**，不会写入或删除任何照片、星标或线上同步分片。每项结果均自动写入脱敏运行日志（`nas.probe.*`）并另存一份脱敏报告至 `Paths.cache/app-logs/nas-sync-probe-latest.json`，供直接读取收口本文档。

---

## 一、已由代码审计确认的漏洞（待后续修复）

### A. 跨设备切换评审相册未自动同步

- [ ] **BUG-SYNC-1（高优）**：切换相册/目录/空间/预设/星级筛选时未触发分片上传（仅写本地 `AsyncStorage`）
  - 位置：`src/app/tools/photo-cull.tsx`（`lastSession` 持久化 `useEffect`、空间/筛选/预设切换、`NasScopeBrowserModal` 回调、`handleSelectRecentNasScope`）
- [ ] **BUG-SYNC-2（高优）**：`lastLocalSessionChangedAtRef` 仅存内存且每次水合/改偏好都被刷为 `Date.now()`，且分片未记录独立的 `lastNasSessionUpdatedAt`，导致远端新会话易被判定为“更旧”而丢弃
  - 位置：`src/app/tools/photo-cull.tsx`、`src/lib/photo-cull/nasCullSync.ts`（`latestRemoteNasSession` 目前复用 `shard.updatedAt`）
- [ ] **BUG-SYNC-3（高优）**：`applyPulledCloudSyncResult` 命中 `latestRemoteNasSession` 后只更新 React state，未调用 `refreshSource('synology', ...)` 重新拉取目标相册照片，且仅在 `viewMode === 'home'` 时生效
  - 位置：`src/app/tools/photo-cull.tsx`
- [ ] **BUG-SYNC-4（中优）**：缺少前台轻量轮询（两台设备同时亮屏时不感应对方变化）；`recentNasScopes` 写入未主动 push；共享相册同步会剥离 `passphrase`（安全策略预期，需明确无口令提示）

### B. 评审过的星级照片展示不全

- [ ] **BUG-RATE-1（高优）**：`fetchNasPhotoAssetsPage` 仅按时间分页拉取原始文件（`NAS_PAGE_SIZE = 80`，RAW+JPG 成组后更少），未传服务端星级过滤参数；稀疏直达断点（`windowStartOffset > 0`）后甚至不包含相册开头
  - 位置：`src/lib/photo-cull/nasPhotosProvider.ts`、`src/app/tools/photo-cull.tsx`
- [ ] **BUG-RATE-2（高优）**：首页已标注统计与复查页「全部已标」只扫描当前内存窗口 `allAssets`；复查页 `FlatList` 无自动续载或「加载更多」按钮
  - 位置：`src/app/tools/photo-cull.tsx`、`src/lib/photo-cull/cullEngine.ts`、`src/lib/photo-cull/cullProgressMetrics.ts`
- [ ] **BUG-RATE-3（中优）**：`synoPendingByServer` 仅按 `serverKey` 全局隔离、未按相册/目录隔离，跨端拉回且尚未载入原图时 `uri` 为空字符串，导致待上云草稿跨范围混入或空白格子
  - 位置：`src/lib/photo-cull/cullPersistence.ts`、`src/app/tools/photo-cull.tsx`、`src/lib/photo-cull/cullEngine.ts`
- [ ] **BUG-RATE-4（低优）**：`NAS_REVIEW_TABS` 缺少 `2★` 标签，`2★` 条目被折叠进 `3★ 入库`
  - 位置：`src/app/tools/photo-cull.tsx`、`src/lib/photo-cull/cullEngine.ts`

---

## 二、待真实 DSM 实测确认项（P1–P10）

| 编号 | 待确认项 | 社区线索 / 风险点 | 验证方法（`/tools/nas-sync-probe`） | 收口判定标准 | 状态 | 实测结论 |
| --- | --- | --- | --- | --- | --- | --- |
| **P1** | 目标 DSM 的 `SYNO.Foto*` / `SYNO.FileStation.List` API 版本范围 | 不同 DSM 7.1/7.2/7.3 的 `maxVersion` 不同；部分部署曾报 `104` | 调 `SYNO.API.Info.query` 查个人/共享 `Browse.Item`、`Album`、`ConditionAlbum`、`Search.Filter`、`Search.Search`、`FileStation.List` | 记录各 API 实际 `minVersion`/`maxVersion`，确定 `list_with_filter` 可用版本 | [ ] 待验证 | — |
| **P2** | 个人空间全库 `list_with_filter` + `count_with_filter` 按已标星 `rating` 过滤是否生效 | 开源社区（`mcp-synology`、`SynologyPhotosAPI`）证实 `v2` 支持 `rating=[1]` / `[1,2,3,4,5]` / `[3,4,5]`，但 `cirrusphotos` 曾见 `104` | 依次请求全库 `rating=[1]`、`[1,2,3,4,5]`、`[3,4,5]` 与 `sort_by=takentime`，并与 `Browse.Item.count` 对比 | 无报错、`returnedRatingMismatchCount === 0` 且 `ratedCount <= totalCount` | [ ] 待验证 | — |
| **P3** | 个人空间 `rating=[0]`（`0★ 未标星`）服务端过滤是否可用 | 社区未见实测证据（`mcp-synology` 仅覆盖 `1–5` 星） | 请求 `rating=[0]` 的 `list_with_filter` + `count_with_filter`，做数学交叉校验：`totalCount - rated(1..5) === unrated(0)` | `success: true`、返回条目均 `rating === 0`，且交叉校验差值为 `0` | [ ] 待验证 | — |
| **P4** | 个人空间文件夹 `folder=[id]` + `rating` 组合过滤是否准确 | `list` 用 `folder_id`，`list_with_filter` 必须改用数组 `folder=[id]` | 取个人空间首个含文件子目录，对比 `Browse.Item.count(folder_id)`、`count_with_filter(folder=[id])`、`rating=[1..5]` 与 `rating=[0]` | 无报错且总数与星级抽样一致，确认参数名与版本 | [ ] 待验证 | — |
| **P5** | 共享空间 `SYNO.FotoTeam.Browse.Item` `list_with_filter` / `count_with_filter` 表现 | 共享空间非管理账号可能触发 `120 (id_folder required)` | 测全库 `count` 与 `list_with_filter`，若报 `120` 自动回退至首个可见共享子目录测 `folder=[id]` + `rating` | 明确当前账号权限模型及共享空间是否可直用 `list_with_filter` | [ ] 待验证 | — |
| **P6** | `list_with_filter` 对 `album_id` 是否严格不支持（拒报错 vs 静默忽略） | 社区称无 `album_id` 参数；必须防范「静默忽略并返回全库数据」的假阳性 | 取首个个人普通相册，带 `album_id` + `rating=[1..5]` 调 `count_with_filter` 与 `list_with_filter`，对比 `album.itemCount` 与全库总数 | 精确区分：`error_rejected`（报错拒绝）/ `silently_ignored`（返回全库数）/ `supported`（真实生效） | [ ] 待验证 | — |
| **P7** | `SYNO.Foto.Search.Filter.list` 返回的过滤器能力键名 | 确认 DSM 是否下发 `rating` 桶（含是否含 `0`）及 `favorite` | 分别查个人/共享空间 `Search.Filter.list`（提取顶层键名与 `rating` 数组值域，脱敏其他个人信息） | 明确服务端声明的 `rating` 取值范围与是否支持 `favorite` | [ ] 待验证 | — |
| **P8** | 跨设备同步目录 `/home/.andyphonetool/sync/devices/` 现场分片审计 | 验证漏洞 1 现场症状：各设备分片 `mtime`、`shard.updatedAt`、`lastNasSession` 是否滞后或缺失 | 只读列出同步目录并解析所有设备分片元数据（剥离任何隐私/口令，仅留设备槽位、时间戳与数量） | 确认多端分片数量、`mtime` 新旧差异、`lastNasSession` 内容及与本机状态差异 | [ ] 待验证 | — |
| **P9** | `Browse.Item.list` 相册分页扫描速度与 `limit=500` 支持情况 | 若 P6 证实 `album_id` 无法走服务端过滤，需评估前端分页扫描整相册的耗时与页大小 | 对首个个人相册分别测试 `limit=80` / `limit=200` / `limit=500` 单页耗时与实际返回条数 | 确定前端相册全量星标扫描的最优 `limit` 与预计耗时 | [ ] 待验证 | — |
| **P10** | 个人/共享 `ConditionAlbum`（条件相册）列表与 `rating` 规则结构（只读） | 确认当前账号是否已建条件相册，可作为相册场景备选方案 | 调 `SYNO.Foto.Browse.ConditionAlbum.list` 读取数量与是否包含 `rating` 类条件（脱敏名称） | 明确条件相册接口可用性与字段结构 | [ ] 待验证 | — |

---

## 三、待收口后制定的修复方案决策点

拿到模拟器实测日志后，按以下规则直接锁定改造方案：

1. **若 P2 + P4（及 P5）通过**：文件夹 / 相机预设 / 时间线下的「全部已标」「1★ 待清理」及各星级筛选统一切换为 `list_with_filter` + `count_with_filter`（失败码 `103/104/120` 自动降级本地扫描）。
2. **若 P3（`rating=[0]`）通过且交叉校验为 0**：`0★ 未标星` 也直接走服务端分页过滤，彻底消除“扫了 80 张全已标还要连翻多页”的空窗。
3. **若 P6 证实 `album_id` 不支持 `list_with_filter`**：普通相册视图按 P9 实测的最佳 `limit`（如 `200` 或 `500`）实现可取消、带进度条的后台分页全量星标扫描，复查页同步补上分页进度与加载入口。
4. **跨设备同步改造（独立于 DSM API）**：直接修复 BUG-SYNC-1 ~ 4（新增持久化 `lastSessionUpdatedAt`、切范围即防抖推送、接收端命中更新时按页面状态自动 `refreshSource` 或弹窗一键跟随切换、加轻量前台轮询）。

---

## 四、实测日志收口记录（验证后回填）

- **验证设备 / 模拟器**：待填写
- **验证时间**：待填写
- **报告文件**：`Paths.cache/app-logs/nas-sync-probe-latest.json`
- **关键结论汇总**：待填写
