# Synology Photos API 实测经验与避坑手册

> 基线环境：**DSM 7.2+ / Synology Photos `1.9.1-10928`**（个人库实测 56,999 项，共享空间空库验证）。
> 配套调试页：App 内「设置 → 诊断 → Synology API 调试台」（`/tools/synology-api-lab`，支持单接口只读实测与复制脱敏模板）及「NAS 同步与星级过滤验证」（`/tools/nas-sync-probe`，P1–P11 自动化回归报告）。
> 相关设计文档：[photo-cull-design.md](./photo-cull-design.md) · [photo-cull-sync-and-rating-todo.md](./photo-cull-sync-and-rating-todo.md)

---

## 1. 端点约定与会话规则

- 统一走 `/webapi/entry.cgi`（无 Cookie `_sid` 模式，复用 `src/lib/synology/nasKeychain.ts` 的 TLS Pinning 与单次静默重登）。
- 个人空间使用 `SYNO.Foto.*`，共享空间使用 `SYNO.FotoTeam.*`。
- **注意版本差异**：不同 DSM/Photos 套件的 `minVersion..maxVersion` 不同，调用前通过 `SYNO.API.Info.query` 协商；本项目已放弃旧版 DSM 兼容兜底，聚焦 `DSM 7.2+ / Photos 1.9+`。

### 已验证版本矩阵（`SYNO.API.Info`）

| API | 个人空间 (`SYNO.Foto.*`) | 共享空间 (`SYNO.FotoTeam.*`) | 备注 |
| --- | --- | --- | --- |
| `Browse.Item` | `1..7` | `1..7` | 主读写接口；`list_with_filter` / `count_with_filter` 实测 `v2` 精确可用 |
| `Browse.Folder` | `1..2` | `1..2` | 目录树下钻，根目录优先缺省 `id`，部分机型空列表回退 `id=0` |
| `Browse.Album` | `1..5` | — | 仅个人空间可用 |
| `Browse.ConditionAlbum` | `1..4` | **不存在** | 共享空间无此 API，不可用于双空间通用方案 |
| `Browse.Timeline` | `1..6` | `1..6` | 仅支持 `method=get`（传 `list` 报 `103`） |
| `Browse.SimilarItem` | `1..2` | `1..2` | 网页端时间线叠放视图使用 |
| `Browse.SimilarTimeline` | `1..2` | `1..2` | 网页端时间线叠放切片使用 |
| `Search.Filter` | `1..4` | `1..4` | `list` 耗时约 `1.9s`；按需用 `list_in_similar` (`v4`) |
| `Search.Search` | `1..7` | `1..7` | 关键词检索 `method=list_item` |
| `FileStation.List` | `1..2` | — | 需 `FileStation` 会话（同步分片与下载依赖） |

---

## 2. 已走通的只读 / 读写 API 契约与实测耗时

| 场景 | API / Method / Version | 关键参数 | 实测结论与耗时参考（56,999 项库） |
| --- | --- | --- | --- |
| 能力探测 | `SYNO.API.Info` · `query` (`v1`) | `query=<逗号分隔 API 名>` | 免登录，`~265ms` |
| 会话校验 / UID | `SYNO.Foto.UserInfo` · `get` (`v1`) | `_sid` | 区分会话过期与共享空间受限，获取 `user_id` |
| **全局/目录星级过滤计数** | `Browse.Item` · `count_with_filter` (`v2`) | `rating="[1]"`（支持 `[0]..[5]` 及组合），目录用 `folder="[id]"` | **0..5 互斥完备**：`0★=55821` (`859ms`)、`1★=100` (`186ms`)、`2★=46` (`191ms`)、`3★=922` (`198ms`)、`4★=66` (`225ms`)、`5★=44` (`194ms`)，求和严格等于 `56999` |
| **全局/目录星级过滤列表** | `Browse.Item` · `list_with_filter` (`v2`) | `rating="[1]"`、`offset`、`limit`、`sort_by=takentime`、`sort_direction=desc`、`additional=["resolution","rating","thumbnail"]`，目录用 `folder="[id]"` | **无叠放平铺单文件**，`1★` `~125ms`、`1–5★` `~142ms`、`0★` `~1172ms`；客户端建议再做一次 `rating` 断言护栏 |
| 常规分页浏览 / 副文件回查 | `Browse.Item` · `list` (`v2/v4`) | `folder_id=<id>`、`offset`、`limit=500`、`additional=["resolution","rating","thumbnail"]` | `limit=500` 单页 `~363ms`；相册 `#40`（`11,138` 项）23 页全扫 `8.24s`，`#49`（`363` 项）1 页 `189ms` |
| 批量详情 / 解开叠放 | `Browse.Item` · `get` (`v2`) | **`id="[123,456]"`（必须 JSON 数组）**、`additional=[...]` | 传标量 `id=123` 会返回空 `additional` |
| 条件相册列表 | `SYNO.Foto.Browse.ConditionAlbum` · `list` (`v4`) | `offset`、`limit`（**勿传 `additional=["condition"]`**） | `v4` 直接内联返回 `condition`（如 `rating` / `camera` / `folder_filter` / `keyword`） |
| 时间线日期切片 | `Browse.Timeline` · `get` (`v6`) | `_sid` | 返回 `{ section: [{ year, month, day, item_count }] }` |
| 网页端叠放视图 | `Browse.SimilarTimeline` (`v2`) / `SimilarItem` (`v2`) | `list` / `list_with_filter` | 返回代表项 + `similar: { id, count, item_id, top_pick }`；删除前必须用 `Browse.Item.get` 解开 |
| 筛选分面 | `Search.Filter` · `list` / `list_in_similar` (`v4`) | `list_in_similar` 传 `setting` JSON 按需开关 `rating/camera/geocoding` | `list` 返回 15 键（含 `rating` 值域 `[0..5]`），但耗时 `~1933ms` |
| 关键词检索 | `Search.Search` · `list_item` (`v7`) | `keyword`、`offset`、`limit`、`additional` | 返回结构与 `Browse.Item` 一致 |
| 写星标 | `Browse.Item` · `set` (`v1`) | `id="[...]"`、`rating=0..5` | 支持同目录同词干整组 ID 批量写入 |
| 删除原文件 | `Browse.Item` · `delete` (`v1`) | `id="[...]"` | 遇 `102/103` 可回退 `BackgroundTask.File`；无 App 级回收站，删除前须经高危确认 |

---

## 3. 已踩过的关键坑（必读）

1. **严禁对相册调用 `list_with_filter` / `count_with_filter`（P6 实锤）**
   - 传 `album_id` 时返回异常大池子（`count=126089`，远超个人库 `56999`，且混入相册外照片）。
   - 传 `album=[id]` 时数组被静默忽略，退化为个人全库（`1178`）。
   - **正确做法**：相册场景固定走 `Browse.Item.list(album_id, limit=500)` 分页扫描。
2. **`folder_id` 与 `folder=[id]` 不可混用**
   - `list` / `count` 用标量 `folder_id=123`；`list_with_filter` / `count_with_filter` 必须用 JSON 数组 `folder=[123]`。
3. **`Browse.Item.get` 必须传 JSON 数组 `id=[...]`**
   - 非数组形式会导致 `additional` 为空。
4. **`additional` 传 `"person"` 报错 `600`**
   - 人物筛选应先调 `Browse.Person`，再用 `Browse.Item.list(person_id=...)`。
5. **`album_id` 与 `passphrase` 严格互斥（报错 `120`）**
   - 拥有者相册仅传 `album_id`，无权限时再回退仅传 `passphrase`。
6. **共享空间无 `ConditionAlbum`**
   - 不要依赖条件相册实现个人+共享双空间统一查询。
7. **网页端 `1 星` 时间线使用 `SimilarItem` 默认叠放且无展开按钮**
   - 若直接按网页端叠放视图操作删除，可能误删非 `1★` 的相似照片。
   - **全局 `1★` 清理中心方案**：直接使用无叠放的 `Browse.Item.list_with_filter(rating=[1])`，再按 `folder_id` 回查同词干副文件（`.JPG`/`.ARW`/`.MP4`/`M01.XML`）并逐文件展示真实星级。
8. **无 App 级回收站 API，普通账号也无法探测回收站开关**
   - `SYNO.Core.Share` 的 `enable_recycle_bin` 需管理员权限（普通账号报 `105`）。因此 UI 必须保留「未启用 DSM 回收站则永久不可逆删除」的风险提示与显式勾选确认门禁。
9. **`Search.Filter.list` 耗时约 `1.9s`**
   - 避免放进首页或列表常规热路径；需要分面时优先 `list_in_similar` (`v4`) 并最小化 `setting`。
10. **非管理员在共享空间可能触发 `120 (id_folder required)`**
    - 若目标账号报此错，需先用 `SYNO.Foto.UserInfo.get` 区分「会话过期伪装 Guest」与「仅授权子目录」。
11. **`Browse.Folder.list` 返回的 `child.name` 可能已包含完整绝对路径**
    - 部分 DSM 7.2 / Photos 1.9 部署返回如 `/MobileBackup/iPhone/2024/02` 的绝对路径而非纯子目录名；若直接与父路径拼接会产生 `//MobileBackup//MobileBackup/...` 双前缀。
    - **正确做法**：统一经 `normalizeFolderJoinPath(parentPath, childName)`（位于 `src/lib/photo-cull/duplicateCleanupPlan.ts`）归一化，并在 `nasPhotosProvider.ts` 与 `nasDupAuditRunner.ts` 中复用。
12. **全局 `1★` 查询实测无叠放、与网页端 `SimilarItem` 差异显著**
    - `GlobalOneStarCenterModal` 真机实测 `SYNO.Foto.Browse.Item v2 list_with_filter(rating=[1])` 直接返回个人空间真实 `rating=1` 条目（无叠放平铺），可避免网页端 `SimilarItem` 叠放视图导致的漏看或误删。
13. **同分辨率大图微小体积差与 XL 预览分级**
    - 实测 44 MB 同分辨率 JPG 两侧出现 `~54 KB`（`0.12%`）微小体积差（疑为星标 / EXIF / XMP 元数据差异）；重复去重逻辑需区分微小元数据差（`<1%` 且 `<=256KB`）与实质修图差异，且预览大图需按需走 `size=xl` 而非复用 `sm/m` 缩略图。
14. **共享相册 `Browse.Item.list` 与 `SYNO.Foto.Thumbnail` 的 `passphrase` 策略不同**
    - `Browse.Item.list` 规定 `album_id` 与 `passphrase` 严格互斥（同传触发 120），但 `SYNO.Foto.Thumbnail` 不传 `album_id`；当共享相册包含其他成员（不同 `owner_user_id`）上传的照片时，即使列表用 `album_id` 请求成功，缩略图/预览图 URL 仍需携带 `passphrase`（并在回退链末尾保留无 `passphrase` 兜底候选）。
15. **视频串流候选（`Download` vs `Streaming`）、`unit_id` 回退与 `video_meta` 降级**
    - 播放视频时按路由择优：`lan`/`direct` 优先 `Download` → `Streaming`，`relay` 优先 `Streaming` → `Download`；缩略图/封面结合 `additional.thumbnail` 的 `sm`/`m`/`xl` 就绪状态，按 `unit_id` → `itemId` 组织回退链。
    - `Browse.Item.get` 请求 `video_meta` 提取时长时若遇 DSM `120`，需缓存并自动降级后续请求字段。
16. **跨用户共享相册他人个人空间隔离限制与管理员 `FileStation (/homes)` 跨库物理删除**
    - 共享相册中其他成员从各自个人空间上传的条目（`syno:personal:` 且 `owner_user_id > 0 && owner_user_id !== currentFotoUserId`），受 DSM 个人空间隔离保护，即使管理员账号调用 `SYNO.Foto.Browse.Item` `set`（标星）或 `delete`（删除）也会被服务端拒绝；相册列表可通过 `SYNO.Foto.Sharing.Misc`（`method=list_shared_with_me`）合并「与我共享」相册。
    - 管理员跨库物理清理通道：待删淘汰标记在前端分流保留本地/同步草稿（不发必败 `set` 请求），确认清理后改走管理员 `FileStation` 会话探测 `/homes/<user>/Photos`（遇 `403`/`407`/`408` 严格 fail closed），结合 `(ownerUserId, folderId)` 目录缓存与 `SYNO.FileStation.Search` 定位文件，并强制通过四重防误删门禁（仅限 `/homes/<user>/Photos/...` 且排除 `#recycle`/`@eaDir`/`#snapshot`/`.SYNOPPSDB`；文件名与字节大小 `>0` 精确相等；多副本 fail closed 跳过；同词干主副文件必须同用户同父目录）后调用 `SYNO.FileStation.Delete`（`recursive='false'`，支持同步 `delete` 与 `102/103/400` 回退异步 `start` + `status`）。

---

## 4. 开源交叉验证参考

- [zeichensatz/SynologyPhotosAPI](https://github.com/zeichensatz/SynologyPhotosAPI)（`SYNO.Foto.lib` 方法清单、`SYNO.FotoTeam.Browse.Item.list_with_filter.md`）
- [gord1128/SynologyPhotosManager](https://github.com/gord1128/SynologyPhotosManager)（`FotoService.swift`、`FotoModels.swift`、`spike/FINDINGS.md` — `SimilarItem v2`、`Search.Filter list_in_similar v4`、`additional` 字段实测、无回收站确认）
- [N4S4/synology-api](https://github.com/N4S4/synology-api)（`photos.py` — `Browse.Item.set`、`ConditionAlbum`、`Search.Search` 参考）
- [pmilano1/synology-dsm-api](https://github.com/pmilano1/synology-dsm-api)（`docs/api-reference/photos/items.md` — `Browse.Item.list` 基础参数参考）
