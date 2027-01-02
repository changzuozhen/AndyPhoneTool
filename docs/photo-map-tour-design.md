# 相册时空巡游（航图沙盘 / Photo Map Tour）· 产品、交互与架构设计规格

> **状态**：设计规格定稿待审阅 · **唯一事实源（SSOT）**：本文档作为后续 `/swarm` 新开会话与多端协同实现的统一产品、交互与工程规格。
>
> **适用范围（规划路径）**：`src/app/tools/photo-map-tour.tsx`、`src/constants/tools.ts`、`src/constants/storageKeys.ts`、`src/lib/storage/storagePolicy.ts`、`src/lib/photo-map-tour/*`、`src/components/photo-map-tour/*`、`modules/photo-map-stage/*`、`tests/photo-map-tour*.test.mts`。

---

## 1. 文档定位、一句话愿景与设计原则

### 1.1 一句话愿景

把「按时间顺序翻相册 / 做减法筛片」升级为**「让照片带着我环游世界」**的航图沙盘剧场：将带时空线索的照片与视频按绝对时间铺展到暗色原生航图沙盘上，让路线流动、缩放聚散、并发分叉、自动巡游，沉浸式重走每一段旅程。

### 1.2 与 `photo-cull`（相册滑卡整理）的边界与协同

| 维度 | `photo-cull`（相册滑卡整理） | `photo-map-tour`（相册时空巡游） |
| --- | --- | --- |
| **核心使命** | 高频做减法：四向滑卡淘汰、验脸查闭眼、RAW+JPG 成组标星与清理 | 沉浸式回看：地图航迹、多线并发分合、时间窗流动、弹性巡游剧场 |
| **入口定位** | 首页 `影像与 NAS`（`media-nas`）一级工具 | 首页 `影像与 NAS`（`media-nas`）独立一级工具（`/tools/photo-map-tour`） |
| **上下文互通** | 顶部入口支持「开启时空巡游」，直带当前来源、NAS 相册/目录、预设与星级门槛跳入 | 点击照片大卡支持「去审片台定位该张」，并共享 NAS 会话、预设、星标过滤与本地缓存体系 |
| **写入边界** | 可写本机相册删除、NAS 星标与清理 | **全程只读原片与服务端资产**，仅维护本机私有沙盒时空索引与虚拟时差配置 |

### 1.3 六条核心设计原则

1. **时空真实优先（瞬移即多线并发）**：相册中出现超出常规移动速度的跨地跳变，是**一等语义事件**而非视觉瑕疵。绝不把交替出现的异地照片硬连成跨城闪电假折线，而是切分为多活跃轨头分合图（Split-Merge Track Graph）。
2. **渐进点亮不阻塞**：万张级 NAS 相册与全库无需等待全量 EXIF/GPS 扫描完成才开画；按时间桶分层抽样优先点亮城市版图与骨架航线，后台批扫流式补齐并落盘本机索引，二次进入秒开。
3. **端侧无损反哺（绝不污染原片）**：手机轨迹插值反哺无 GPS 微单照片、按机身型号设定的巡游虚拟时差，全部在端侧索引计算，绝不改写本机系统相册或 NAS 原文件。
4. **120Hz 视口 LOD 预算**：无论数据集是 300 张还是 50,000 张，根据当前地图视口 `region` 与活跃时间窗动态执行停留点聚类与折线抽稀，同屏原生照片浮标严格预算在 `30~60` 枚以内。
5. **合规底图与境内外自动纠偏**：本机索引永久保存原始 `WGS-84` 坐标事实；渲染投影层纯本地判断中国境内外边界，境内适配 `GCJ-02` 合规底图自动纠偏，境外保持 `WGS-84`，杜绝偏转落水与二次偏移。
6. **私有行踪零泄漏**：时空索引仅存本机私有缓存并纳入统一存储治理，支持一键清空；日志、`aptool diag` 与仓库代码严禁出现真实坐标、用户名路径或会话令牌。

---

## 2. 已锁定核心决策表（D1–D8）

| 编号 | 决策主题 | 最终定案 | 关键约束与交互边界 |
| --- | --- | --- | --- |
| **D1** | **入口形态** | **首页独立一级工具 + 审片台上下文直达** | 在 `src/constants/tools.ts` 的 `media-nas` 分类新增 `/tools/photo-map-tour`；支持独立选源（本机 / 群晖 / 演示沙盒），也接收 `photo-cull` 传入的当前范围上下文并支持双向回跳。 |
| **D2** | **视觉气质** | **暗色航图沙盘感** | 全屏静音暗色底图为主角（可一键切卫星地形混合）；地面漫游流光实线 + 跨城地球大圆虚线航弧 + 三级缩放呼吸的照片圆角叠卡浮标 + 四角 `LiquidGlassSurface` 悬浮玻璃驾驶舱。 |
| **D3** | **多线并发模型** | **多活跃轨头分合图（Split-Merge）** | 非简单相邻超速切断，而是维护多活跃轨头归流：支持「同行合流 → 异地分叉（Fork）→ 晚间重逢汇合（Merge）」，并严格区分「长静默期单线跨城飞行」与「短间隔交替多线并发」。 |
| **D4** | **并发镜头交互** | **主线跟随 + 右上角支线雷达小窗** | 巡游与轨迹播放时镜头稳锁主线；并发时段右上角滑出支线小窗（色标、地名、实时支线缩略图、距主线距离），**单击一键 `flyTo` 互换主/副机位**，长按可「回到分叉点重走该支线」。 |
| **D5** | **微单无 GPS 反哺** | **默认开启手机轨迹时间插值 + 按机型虚拟时差** | 纯端侧计算；被推算落点的照片相框采用**柔和虚线描边 + `⏱ 轨迹推算` 微标**（顶栏可一键关闭/隐藏推算点）；配套按 `camera.model` 调节时差（如跨国忘改相机时钟）。 |
| **D6** | **首发平台与纯原生 SDK** | **Apple 三端先行 + 自研 `modules/photo-map-stage`** | 先推进 **iPhone / iPad / Apple Silicon Mac（Designed for iPad）**，Swift 封装系统原生 `MapKit`（`MKMapView`，iOS 16.4+）；TS 层保留跨端组件契约与非 Apple 安全降级占位，Android 原生 3D SDK 留二期接入。 |
| **D7** | **坐标系纠偏** | **存储原始 WGS-84 + 投影前境内转 GCJ-02** | 索引层只存标准 WGS-84；仅当渲染目标为中国境内且底图为 GCJ-02 体系时，在投送给原生层前执行纯本地 `WGS-84 → GCJ-02` 纠偏。 |
| **D8** | **隐私与存储治理** | **本机缓存盘点 + 零日志坐标** | 落盘 `Paths.cache/geo-timeline-index/geo-timeline-index-v1.json`，配置键登记于 `src/constants/storageKeys.ts` 并接入 `/tools/storage-center` 与页内一键清除；日志与快照严格零坐标、零文件名、零口令。 |

---

## 3. 三大标杆场景全链路设计

### 3.1 场景一：全家多手机共享旅行相册（并发分合流）

> **痛点**：同一旅行相册里混入爸爸、妈妈与自己的多部手机（群晖共享空间含不同 `owner_user_id`）及无 EXIF 的聊天转发截图。早上酒店一起出发，下午分头逛颐和园与环球影城（相距约 `35 km` 交替拍照），晚上餐厅汇合。

- **同行合流（Co-Travel Merge）**：当多台设备在相近时间窗内处于同一空间半径（默认 `<= 300 m`）时，自动归并为同一条主航线与共享停留点，气泡角标提示 `3 台设备同框`，避免在一条街上画出三条重叠杂线。
- **异地分叉（Concurrency Fork）**：当新照片相对主线尾部速度超过地面常规阈值（如数分钟跳变 `35 km`），且原主线在相近时段仍有后续照片产出时，从最后一个共同停留点切出分叉事件，生成独立配色支线 B/C。
- **重逢汇合（Reunion Merge）**：晚间多路坐标再次收敛至同一停留半径并持续共同移动时，支线自动平滑汇合回主线。
- **主线跟随与支线雷达小窗**：巡游经过分叉点时，沙盘同时向两个方向生长彩色航迹，但镜头稳稳跟随主线 A；右上角滑出支线小窗实时播报 `B 线 · 颐和园 · 距主线 35 km` 与最新抓拍缩略图，单击小窗即可飞跃接管 B 线视角。
- **微信/截图等无 GPS 噪声**：不参与轨迹连线，在底部时间轴以「无位置胶片刻度」保留计数与点看能力，避免把真实行程折断。

### 3.2 场景二：微单 + 手机混合长途旅行（无 GPS 反哺与时差校准）

> **痛点**：主力大片出自无内置 GPS 的微单（如 `SONY ILCE-7M4`），只有随身手机有连续轨迹；且跨时区旅行常忘记调整微单机身时间，导致微单照片整体比手机偏移整小时。

- **同词干归一**：复用现有 `groupStem` 逻辑，同目录下同词干 `.ARW + .JPG` 合并为单时空锚点，不重复打点与连线。
- **按机型虚拟时差校准拨盘**：自动汇总当前相册出现的 `camera.model` 列表（区分手机与微单）。用户可对特定微单机身设定虚拟偏移（快捷 `±1h ~ ±14h` 时区按钮 + `±15m` 精细微调 + 自动异常提示「检测到与手机轨迹存在整小时错位，是否试算偏移」），毫秒级重排内存时间轴，不动任何原文件。
- **默认开启手机轨迹时间插值**：以手机有坐标点为锚，在相邻锚点时间窗口内为无 GPS 微单照片推算虚拟落点；沙盘上微单大片以**虚线描边相框 + `⏱ 轨迹推算` 角标**诚实区分原生坐标点，顶栏提供一键隐藏推算点的开关。
- **封面选优策略**：单个停留簇内汇聚几十张手机抓拍与微单精修时，浮标封面严格按 `5★ → 4★ → 3★ → 高像素微单横图 → 时间中位帧` 选优，保证沙盘上最显眼的一定是高光大片。

### 3.3 场景三：跨年全库回顾（万张级数据流式点亮与大本营折叠）

> **痛点**：个人库一年高达数万张（如 Synology Photos 个人库 `50,000+` 项），首扫耗时久且 `85%` 照片集中于日常通勤城市，导致跨年巡游在常驻地原地打转。

- **精华快筛入口**：进入时默认显式提供 **「仅 3★+ 精选 / 全部照片」** 双档开关；万张库切换为 `3★+` 后常缩减至数百至两千张，直接提升全库巡游叙事密度。
- **分层抽样渐进点亮**：
  1. 先按日期切片（如群晖 `Browse.Timeline` 或本机时间分段）做均匀抽样，**前 `2~3 秒`**优先请求代表帧坐标，迅速点亮全年去过的城市版图与骨架航线；
  2. 后台按批量 `Browse.Item.get`（每批 `100` ID）与控制并发持续补全剩余条目并落盘本机时空索引，顶部进度环实时反馈点亮比例；
  3. 二次进入同一范围命中本机索引，**`< 300 ms` 瞬时恢复全量沙盘**。
- **常驻大本营（Home Base）与远行篇章（Trip Chapters）**：纯本地统计各城市停留天数与跨度，将占比最高且频次稳定的常驻城市标记为「大本营」；每次离开大本营跨城/跨省出行自动切分为独立远行篇章（如 `03月 · 杭州`、`07月 · 伊犁环线`、`10月 · 川西`）。支持开启**「仅巡游远行篇章」**，一键折叠日常同城零碎点，让镜头从大本营起飞串联全年每一次远方归来。

---

## 4. 时空领域模型与核心算法规格

> **模块边界**：`src/lib/photo-map-tour/*` 严格保持**纯 TypeScript、零 React Native / Expo 运行时导入**，确保可直接在 `node --test` 中以毫秒级单测验证全部核心算法。

### 4.1 数据处理流水线

```mermaid
flowchart LR
  Raw["原始资产与本地时空索引"] --> Stem["同词干归一与机型识别"]
  Stem --> TzShift["按机型虚拟时差校准"]
  TzShift --> Interp["手机轨迹时间插值 (默认开启)"]
  Interp --> Stay["停留点吸附 (StayNode)"]
  Stay --> Graph["多活跃轨头分合图 (TrackGraph)"]
  Graph --> Chapter["大本营与远行篇章切分"]
  Chapter --> LOD["视口 LOD 预算与巡游导演时间表"]
```

### 4.2 核心领域数据结构

| 实体 | 关键字段与语义 |
| --- | --- |
| `GeoTourPoint` | `assetId`、`takenAtMs`（绝对时间戳）、`effectiveTimeMs`（叠加虚拟时差后）、`cameraModel`、`ownerUserId`、`rating`、`coordSource`（`'exif'` \| `'interpolated_bridge'` \| `'interpolated_snap'` \| `'missing'`）、`wgs84?: { lat, lon, alt? }`、`placeLabel?`、`laneId`、`stayNodeId` |
| `StayNode` | `id`、`laneId`、`centerWgs84`、`radiusMeters`、`startMs`、`endMs`、`pointIds`、`coverAssetId`（按星标与微单优先级选优）、`deviceCount`、`placeLabel`、`isHomeBase` |
| `TrackSegment` | `id`、`laneId`、`fromStayId`、`toStayId`、`kind`（`'ground'` \| `'flight_arc'`）、`distanceKm`、`durationMs`、`speedKmh`、`waypoints` |
| `TrackLane` | `id`（`A` / `B` / `C`...）、`colorToken`、`label`、`startMs`、`endMs`、`stayNodeIds`、`segmentIds`、`isPrimaryCandidate` |
| `ForkMergeEvent` | `id`、`kind`（`'fork'` \| `'merge'`）、`atMs`、`anchorStayId`、`fromLaneId`、`toLaneId`、`gapDistanceKm` |
| `TripChapter` | `id`、`title`（如 `07月 · 伊犁环线`）、`startMs`、`endMs`、`isHomeBaseCommute`、`pointCount`、`distinctCities` |
| `MapTourStrategyConfig` | 可配置产品策略集：地面速度上限、跨城飞行判定阈值、并发交错时间窗、停留吸附半径与时长、插值时间窗上限、大本营判定阈值 |

### 4.3 核心算法判定逻辑

#### A. 手机轨迹时间插值（默认开启）

对 `coordSource === 'missing'` 的照片（优先针对非截图的相机/微单照片，或用户开启「全部无位置照片参与推算」），按 `effectiveTimeMs` 寻找最近的前序有坐标锚点 `P_prev` 与后继有坐标锚点 `P_next`：

1. **双侧桥接插值（`interpolated_bridge`）**：若 `P_prev` 与 `P_next` 均存在，且总间隔 `Δt = t2 - t1 <= maxInterpBridgeMs`（默认 `45 min`）、两点距离 `<= maxInterpDistanceKm`（默认 `60 km`），按时间占比 `` `α = (t - t1) / (t2 - t1)` `` 执行球面线性插值（`slerp`）落点。
2. **单侧近邻吸附（`interpolated_snap`）**：若仅一侧存在锚点且时间差 `<= maxInterpSnapMs`（默认 `15 min`），吸附至该锚点坐标。
3. **宁缺毋滥（`missing`）**：超出时间/距离上限（如跨城长途静默期或关机数小时），保留 `missing` 进入时间轴「无位置胶片刻度」，不臆造落点。

#### B. 停留点吸附（Stay-Point Clustering）

按时间顺序扫描有效点：当连续点相对锚心距离 `<= stayRadiusMeters`（默认 `220 m`）时并入同一 `StayNode`，吸收同一景点半小时内的连拍与室内 GPS 漂移抖动；超距且停留切换时开启新停留点。

#### C. 多活跃轨头分合图（Split-Merge Track Graph）

算法同时维护活跃轨头集合 `ActiveHeads`：

```mermaid
flowchart TD
  Next["读取下一组同刻停留点 S_next"] --> Match{"存在活跃轨头 H 满足 v = Δd / Δt <= 地面速度上限?"}
  Match -->|"唯一匹配或最近同行"| MergeCheck{"多个轨头此刻均收敛到 <= 300m 同一商圈?"}
  MergeCheck -->|"是"| DoMerge["合并归入主轨并记录 Merge 事件"]
  MergeCheck -->|"否"| Append["续接至匹配轨头 H（生成 ground 实线）"]
  Match -->|"均超速"| FlightCheck{"是否仅单轨活跃且静默期 >= 60min 且后续不回跳?"}
  FlightCheck -->|"是"| FlightArc["单线跨城飞跃：同轨续接并生成 flight_arc 大圆虚线弧"]
  FlightCheck -->|"否"| Fork["并发分叉：从最近共同停留点 Fork 新支线轨头"]
```

- **标准策略参数（`DEFAULT_MAP_TOUR_STRATEGY`）**：
  - 地面常规速度上限：`160 km/h`（兼容高铁慢拍前序/高速行车，高于此速进入飞行/并发判定）；
  - 单线跨城飞行阈值：位移 `>= 180 km` 且静默间隔 `>= 60 min`，且后续 `2h` 内未回跳原轨 `<= 50 km` 范围；
  - 同行合流半径：`<= 300 m`；
  - 停留吸附半径：`<= 220 m`（超时切段间隔 `>= 4h`）。

#### D. 6 类标准回归测试夹具（`tests/photo-map-tour*.test.mts` 强制覆盖）

1. **同城高频连拍**：同一景区 30 分钟连拍 80 张（含 `±40 m` GPS 漂移）→ 严格吸附为 `1` 个停留点、零毛线团。
2. **跨城当日往返 / 单人飞行**：早上海高铁/飞机赴外地、静默 2 小时后连续出片且不回跳 → 归入单轨并生成 `flight_arc` 大圆弧线。
3. **两地短间隔交替并发**：北京与杭州照片每 5 分钟交替出现 → 稳定归流为 A/B 两条完整连续支线，绝不切碎成单点。
4. **早合午分晚合（全家旅行）**：早上同酒店出发 → 午间分叉双线游玩 → 晚间餐厅汇合 → 精确产出 `1 fork + 1 merge` 且共行段零重复杂线。
5. **微单无 GPS 插值与时区错位**：微单偏移 `+8h` 时未开启校准不误插；应用 `-8h` 机身校准后自动命中双侧手机锚点产出 `interpolated_bridge`。
6. **无坐标空洞与境外坐标边界**：夹杂截图与无 GPS 照片不断裂轨迹、正确计入 `missing`；境内 `WGS-84 → GCJ-02` 偏转有效且境外坐标原样透传。

---

## 5. 五套浏览模式与航图沙盘驾驶舱交互规格

### 5.1 全屏航图沙盘驾驶舱布局

```mermaid
flowchart TB
  subgraph Viewport["全屏航图沙盘视口 (100% 铺满)"]
    TopBar["左上玻璃胶囊: 返回 + 范围选择 + 全部/3星精选 + 推算点开关 + 扫描进度环"]
    TopRight["右上控制区: 2D/3D 倾角 & 底图切换 + 并发时段滑出【支线雷达小窗】"]
    MapCanvas["中央原生 MapKit 沙盘: 暗色静音航图 / 流光地面轨迹 / 大圆航弧 / 三级缩放叠卡浮标"]
    BottomDock["底部悬浮玻璃驾驶舱: 五模式切换胶囊 + 双泳道时间轴/远行篇章锚点 + 可折叠胶片条"]
  end
```

### 5.2 五套浏览模式统一契约

五套模式**不是五个独立页面**，而是同一套 `TrackGraph` 与时间窗上下文 `[windowStartMs, windowEndMs]` 上的五种观看距离，切换时保留当前选中照片、主线轨道与缩放上下文：

| 模式 ID | 名称 | 时间窗行为 | 地图镜头与浮标规则 | 典型使用心智 |
| --- | --- | --- | --- | --- |
| `single` | **单张锚定** | 锁定当前焦点点 `t` | 镜头平滑聚焦该点（跨城时先拉升后俯冲 `flyTo`），同停留点其余照片收拢为角标计数；底部展开胶片条快速微调。 | 「这张大片究竟是在哪条街拍的？」 |
| `window` | **多张流动（时间窗）** | 可拖拽的双端滑窗（如 `2h / 半天 / 1天`） | 仅呈现窗口内的轨迹与照片浮标；拖动时间窗滑块时，老点渐隐、新点顺航线冒出，双指缩放与窗口同步触发平滑聚散。 | 「看看这一天下午我们都去了哪几个角落。」 |
| `album` | **整册足迹** | 全量 `[tMin, tMax]` | 全局视角按三级缩放呼吸（国家/城市大簇 → 景点叠卡 → 单张相框），点击任意城市簇直接缩放到该时空子集并激活过滤。 | 「这一整年/这本相册一共覆盖了哪些版图？」 |
| `tracks` | **轨迹查看** | 全量或按远行篇章分段 | 突出主/支线分色航迹、方向箭羽、`flight_arc` 大圆弧线与分叉/汇合锚点；底部时间轴自动展开**多轨并发泳道**，可单独勾选高亮某条线。 | 「到底有几条线在跑、哪里分头哪里汇合？」 |
| `cruise` | **时间轴巡游** | 动态推进游标 | **导演弹性叙事引擎**接管镜头自动重走全程，可随时暂停、调速（`0.5x / 1x / 2x / 4x`）或双指/单指接管地图瞬间让权暂停。 | 「放着音乐或静静重走一遍整个旅程。」 |

### 5.3 三级缩放呼吸与「巡游导演」弹性节奏

- **照片浮标三级呼吸**：
  1. **远景尺度（省级/跨城）**：聚合为带精选缩略图圆角底卡 + 城市名 + 张数气泡的大簇（`StayCluster`）；
  2. **中景尺度（城区/景区）**：自动裂变为错位微倾的 `2~3` 张**拍立得叠卡**（推算点带虚线描边与 `⏱` 徽章）；
  3. **近景尺度（街道/点位）**：展开为带拍摄时刻与星标的独立精致小卡，点按弹出悬浮高清预览卡（含 EXIF/相机机型/位置与「去审片台定位该张」按钮）。
- **巡游导演弹性节奏（禁止均速机械推进）**：
  - **停留点驻留**：到达精彩停留点时放慢推进，依次轮播浮出该点高星级精选封面卡；
  - **睡眠/夜间空白压缩**：凌晨或长时间无拍摄窗口自动以极快进度条滑过，标注「夜间静默跳过」；
  - **跨城飞行拉高**：遇 `flight_arc` 时镜头自动抬升高度并沿大圆弧线滑行飞跃至目的城市再俯冲落位；
  - **手势优雅让权**：用户一旦单指拖动或双指缩放地图，`MKMapView` 立即上报 `onUserGestureInterrupt`，自动暂停巡游并保留「从此处继续巡游」悬浮按钮，绝不跟用户抢镜头。

### 5.4 并发「支线雷达小窗」交互细节

- 仅当游标或时间窗落入 `ForkMergeEvent` 活跃并发区间时，右上角以弹簧动效滑出 `SubTrackRadarCard`（不超过 `168×96pt`，不遮挡主画布）；
- 展示内容：支线色点 + 轨名（如 `B 线`）、当前活跃地名（如 `颐和园`）、最新抓拍缩略图、与主线的实时直线距离（如 `距主线 35 km`）；
- **单击**：平滑互换主/副机位（主线变为 B 线并 `flyTo` 过去，原 A 线退入小窗）；
- **长按 / 菜单**：弹出「回到分叉时刻重走该支线」或「在轨迹模式同览全部并发线」。

### 5.5 Apple 三端响应式与 Mac 宽屏「航图剪辑台」+ 左手单手流体快捷键

#### A. 三端自适应空间架构

- **iPhone（`compact`）**：全屏沙盘 + 顶部精简双胶囊 + 底部单手拇指玻璃驾驶舱（模式切换 + 紧凑双泳道 + 折叠式胶片条）+ 右上紧凑支线雷达卡。
- **Mac 桌面宽屏「三区悬浮航图工作台」（`formFactor === 'mac'` 或宽屏 `width >= 1180px`，iPad 横屏宽幅同享）**：
  - **底层 100% 铺满暗色航图 + 原生视口中心自动补偿**：地图铺满整窗底层保证毛玻璃通透感，同时将左/右/底悬浮舱实时占位同步至原生 `MKMapView.directionalLayoutMargins`，使 `flyTo` 与轨迹包络始终精准居中于**未被面板遮挡的可见沙盘几何中心**。
  - **右侧常驻可收折「光影检视与并发监看舱」（`360~400px`，按 `F` 显隐）**：
    - *上半区 · 常驻高清主画框*：巡游或漫游时实时同步展示当前焦点高清成片、单行暗房曝光条（焦段/光圈/快门/ISO/光影时段/星标）与「去审片台定位」按钮，无需弹窗遮挡航图；
    - *中区 · 并发双画框实时同屏*：进入并发区间时直接并排展示「主线 vs 支线同刻照片 + 相距里程」，取代手机端微卡，`Tab` 键瞬间互换主副机位；
    - *下半区 · 停留簇缩略图矩阵（双向 Hover 脉冲联动）*：指针悬停缩略图时，沙盘对应坐标点亮同色呼吸光圈脉冲；指针悬停沙盘照片浮标时，右侧主画框**零点击即时预览**大图。
  - **左侧按需抽屉「远行篇章与轨道导航栏」（`232px`，按 `H` 显隐）**：树状罗列跨年「远行篇章 / Day 1..N / 轨道 A·B·C 独奏开关与机身时差快调」，单击直飞目标时空。
  - **底部宽幅「磁性波形时间轴」（Magnetic Skimming Bar）**：叠加**拍摄密度波形柱** + **多轨彩色并发泳道**；支持类似 Final Cut Pro 的**指针悬停掠过预演（Hover Skimming）**，以及触控板**双指横向顺滑搓动推进、双指捏合无级缩放时间刻度**。
  - **一键纯净沙盘态（Zen Mode）**：按反引号 `` ` `` 或 `Z` 一键收拢四周面板，100% 纯享暗色航图与流动轨迹。

#### B. Mac 左手单手黄金热区键位表（Left-Hand Flight-Deck Keymap）

> 设计哲学：右手可全程搭在触控板/鼠标（或纯左手靠坐盲操），左手自然放在 `WASD` 主键区零跨度完成「时间前后流动 × 时间窗宽窄缩放 × 并发切机位」，同时兼容方向键 `←/→/↑/↓` 与 `[/]` 双别名。

| 按键（含别名） | 触发手势 | 核心功能与流体手感 |
| --- | --- | --- |
| `A` / `D`（兼容 `←` / `→`） | 单击或**长按** | **时间轴向后 / 向前流动**：单张态切上/下一张；时间窗态沿航线平滑推窗（**长按连发流体滑行、松手阻尼停靠**）；`Shift + A/D` 按停留点或篇章大步快跳 |
| `W` / `S`（兼容 `↑` / `↓`、`]` / `[`） | 单击或**长按** | **时间窗视野 收窄聚焦 / 展宽俯瞰**：在 `单张 ↔ 30m ↔ 2h ↔ 半天 ↔ 1天 ↔ 全程` 间无级呼吸并联动地图缩放，与 `A/D` 组成单手二维漫游 |
| `Space` | 大拇指单击 | 时间轴巡游 **播放 / 暂停** |
| `Q` / `E` | 单击 | 巡游态 **降速 / 升速**（`0.5x ↔ 1x ↔ 2x ↔ 4x`）；非巡游态跳至 **上一处 / 下一处停留点** |
| `Tab` / `Shift + Tab` | 小指单击 | 并发时段 **一键 `flyTo` 互换主/副支线机位** / **跳回分叉时刻重走该支线** |
| `F` / `Shift + F` | 食指单击 | 展开/收起右侧**高清大图检视舱** / 切换全屏原图灯箱 |
| `C` | 单击 | 切换 **2D 垂直航图 ↔ 45° 3D 地形倾角** |
| `R` | 单击 | **镜头归位并重新锁回主线**（触控板自由拖远探索后一键飞回焦点） |
| `G` | 单击 | 一键切换 **`全部照片 ↔ 仅 3★+ 精选`** |
| `1` ~ `5` | 单击 | 瞬切五套模式（`1 单张` · `2 时间窗` · `3 整册` · `4 轨迹` · `5 巡游`） |
| `` ` ``（或 `Z`） / `H` / `?` | 单击 | **纯净沙盘 Zen Mode** / 展开左侧篇章栏 / 呼出键位速查浮层 |

---

## 6. 渐进式数据获取、持久化时空索引与隐私存储治理

### 6.1 三大数据源获取契约

1. **群晖 NAS（Synology Photos，严格遵守 P6 实测铁律）**：
   - 范围列表（相册 / 目录 / 时间线）继续走 `nasPhotosProvider.ts` 既有的 `Browse.Item.list`（**相册严禁调 `list_with_filter`**）；
   - 新增批量时空补全器 `fetchSynologyGeoBatch`：调用 `SYNO.Foto(Team).Browse.Item` `method=get`，`id` 传 **每批最多 `100` 个数字 ID 的 JSON 数组**，`additional=["gps","address","exif"]`（复用 `synologyMetadataStrategy.ts` 的 DSM `120` 降级能力缓存与互斥 `passphrase` 回退策略）；
   - 并发限流遵循路线感知：`lan/direct` 并发 `4~6` 批，`relay` 降为 `2` 批，确保不挤占主屏缩略图通道；
   - 大相册 / 全年库优先利用 `Browse.Timeline`（`v6`）按天切片做分层代表帧抽样，实现 `2~3 秒` 首屏出图。
2. **本机相册（Expo SDK 58 `expo-media-library`）**：
   - 依赖既有的 `isAccessMediaLocationEnabled: true` 权限声明，通过 `new MediaLibrary.Asset(id)` 受控并发池（`concurrency = 8`）批量读取 `getLocation()` 与轻量化 EXIF（拍摄机身型号与时区偏移），与资产列表分片渐进合流。
3. **演示沙盒（`demo`）**：
   - 复用 `demoProvider.ts` 扩展一套「零真实个人坐标」的公开景区合成旅行集（包含：杭州/上海双人并发分叉汇合、无 GPS 微单反哺、跨城飞行弧线、无坐标截图空洞），保证不连 NAS 也能开箱完整体验五套模式与巡游特效。

### 6.2 本地时空索引存储契约（`geoIndexStore.ts`）

- **落盘位置**：`Paths.cache/geo-timeline-index/geo-timeline-index-v1.json`（参照 `qualityIndexStore.ts` / `faceIndexStore.ts` 架构：1,500ms 防抖 + `.tmp` 原子替换写入 + Web 端自动降级内存）。
- **单条目脱敏结构（仅存时空事实，不存缩略图 URL/口令/目录明文）**：
  - `id`（即 `assetId`）、`t`（`takenAtMs`）、`lat` / `lon`（原始 `WGS-84`，无坐标可省）、`alt?`、`place?`（城市/地标短名）、`cam?`（规范化相机型号）、`tz?`（原始 EXIF 时区偏移）、`fp?`（资产体积+修改时间轻量指纹用于失效校验）、`u`（`updatedAt`）。
- **配额与生命周期**：上限 `60,000` 条 / `12 MB` / `90 天` LRU 淘汰。
- **纳入受管存储治理（SSOT）**：
  - 在 `src/constants/storageKeys.ts` 的 `ASYNC_STORAGE_KEYS` 正式登记：`GEO_TOUR_PREFS_V1`、`GEO_CAMERA_TZ_OFFSETS_V1`、`GEO_TOUR_SCAN_CHECKPOINT_V1`；
  - 在 `src/lib/storage/storagePolicy.ts` 中将 `geo-timeline-index` 注册为第 `9` 类独立受管缓存桶，支持在 `/tools/storage-center` 查看占用条数/体积并一键清理，同时在巡游页右上设置弹窗提供「清空本机时空索引与时差缓存」按钮。

---

## 7. Apple 三端纯原生地图模块 `modules/photo-map-stage` 架构契约

### 7.1 模块职责与目录结构

```text
modules/photo-map-stage/
├── expo-module.config.json
├── index.ts                              # TS 统一接口与非 Apple 安全 Fallback
├── ios/
│   ├── PhotoMapStage.podspec
│   ├── PhotoMapStageModule.swift         # Expo View 定义、Props 桥接与 Imperative 命令
│   ├── PhotoMapStageView.swift           # MKMapView 宿主、手势中断监听、相机飞跃控制
│   ├── PhotoMapRenderers.swift           # MKPolyline / MKGeodesicPolyline 航迹与脉冲渲染器
│   └── PhotoMarkerAnnotationView.swift   # 照片圆角叠卡 / 城市大簇 / 虚线推算点原生视图与复用池
└── src/
    └── PhotoMapStage.types.ts            # TS <-> Swift 强类型 Props / Event 契约
```

### 7.2 Swift `MapKit` 核心能力规格（iOS 16.4+ / iPadOS / Apple Silicon Mac）

- **静音暗色航图与地形切换**：使用 `MKStandardMapConfiguration(elevationStyle: .realistic, emphasisStyle: .muted)` 并按 `preferredUserInterfaceStyle = .dark` 强制暗色沙盘基调，按需切换 `MKHybridMapConfiguration`（卫星地形混合）；过滤冗余商业 POI（仅保留地标、交通枢纽与自然地理名称）。
- **双轨双态渲染器**：
  - `ground` 地面路段：使用 `MKPolyline` + 轨道专属高对比度配色（主线高亮实线 + 柔光描边，非当前聚焦并发支线降低不透明度作为背景参照）；
  - `flight_arc` 跨城飞行：使用 `MKGeodesicPolyline` 绘制遵循地球曲率的大圆虚线航弧，弧线中点渲染轻量里程/航线角标。
- **原生照片叠卡 `MKAnnotationView`**：
  - 复用 `reuseIdentifier` 池，直接通过本地文件 URI（`file://`）或缓存图片异步解码渲染为圆角拍立得叠卡（远景聚合气泡显示数量与精选缩略图，推算点用 `CAShapeLayer` 虚线描边 + 徽章角标）；
  - 严格消费 TS 层 `viewportLOD` 预计算好的活跃节点列表（`<= 60` 个），避免原生侧重复运行阻塞主线程的大规模聚类。
- **3D 航拍相机、视口补偿与手势中断**：
  - 支持 `setCameraTarget({ lat, lon, spanMeters, pitchDeg, headingDeg, durationMs })` 驱动 `MKMapCamera` 平滑俯仰飞跃；
  - **视口几何中心动态补偿（`safeViewportInsets` → `MKMapView.directionalLayoutMargins`）**：Mac/iPad 左、右、底悬浮玻璃舱展开或收折时实时同步边距，确保所有 `setRegion` / `MKMapCamera` 动画自动对准未被面板遮挡的可见沙盘中心；
  - 通过 `MKMapViewDelegate.regionWillChangeAnimated` 识别手势拖曳/捏合，立即派发 `onUserGestureInterrupt` 通知 JS 导演暂停巡游，并在 `regionDidChangeAnimated` 回传最新 `region` 触发新一轮视口 LOD 重算。
- **Mac / iPad 妙控键盘原生 HID 直通与指针悬停（`UIResponder` + `UIHoverGestureRecognizer`）**：
  - 鉴于 `Apple Silicon · Designed for iPad` 原生容器下 Web DOM 的 `window.addEventListener('keydown')` 不会触发，在 `PhotoMapStageView` 原生实现 `canBecomeFirstResponder` 与 `pressesBegan` / `pressesEnded`，精准上报 `keyDown` / `keyUp`（支撑按住 `A/D` 连续流体推进、松手阻尼停靠，且在任何文本输入控件获焦时自动礼让）；
  - 挂载 `UIHoverGestureRecognizer` 上报浮标悬停事件 `onMarkerHoverChange`，实现指针掠过沙盘照片浮标时右侧高清画框的零点击即时联动（Web 降级层同步保留 `keydown` / `keyup` 监听）。
- **跨端兼容保护**：Android 与 Web 端由 `modules/photo-map-stage/index.ts` 导出统一组件契约，未接入二期原生 Android SDK 前展示清晰的功能占位提示并确保全站构建、TS 校验与 Mac/iOS 原生打包 100% 通过。

---

## 8. 可观测性、`aptool diag` 调试桥接与自动化验证矩阵

### 8.1 调试快照与隐私红线

- 在 `src/constants/debugBridgeContract.ts` 与 `DebugRegistry` 注册 `photo-map-tour` 页面快照与动作（仅限只读指标与重置动作）：
  - **允许上报字段**：`source`、`browseMode`、`onlyThreeStarPlus`、`interpolationEnabled`、`totalAssets`、`resolvedExifCount`、`interpolatedCount`、`missingCount`、`stayNodeCount`、`trackLaneCount`、`forkMergeCount`、`lodRenderedCount`、`indexHitRate`、`lastScanMs`。
  - **绝对禁止上报字段**：任何 `lat` / `lon`、详细地址字符串、文件名、NAS IP / 域名、相册口令或 `_sid=[REDACTED]`。

### 8.2 验证矩阵

1. **纯逻辑与协议单测（`node --test tests/*.test.mts`）**：
   - `photoMapTourCoords.test.mts`：WGS-84 ↔ GCJ-02 境内外边界转换、球面距离/速度、地球大圆插值点；
   - `photoMapTourEngine.test.mts`：6 类核心回归夹具（同城连拍吸附、单人飞行弧线、短间隔双线并发、早合午分晚合、微单无 GPS 插值 + 时区偏移校准、无坐标空洞）；
   - `photoMapTourDirector.test.mts`：五模式上下文连续性、弹性巡游时间表、并发小窗激活条件、大本营与远行篇章切分、LOD 视口预算上限校验；
   - `photoMapTourSync.test.mts`：群晖 `Browse.Item.get` 100-ID 分批参数构造、DSM `120` 降级与并发限流、`geoIndexStore` 策略序列化/配额裁剪。
2. **全仓工程门禁**：`npm run verify`（含 `tsc --noEmit`、`tsconfig.test.json`、`check:arch` 行数上限与架构护栏、`node --test`）。
3. **Apple 三端真机与 Mac 验收**：
   - iPhone（竖屏 `compact`）、iPad（`medium` / `expanded`）、Apple Silicon Mac（`npm run mac` 窗口拖拽与键盘快捷键）；
   - 使用 `demo` 沙盒、本机相册与真实 Synology Photos 个人/共享空间实测（配合 `npm run tool -- diag snapshot` 核验帧率、索引命中与零坐标泄漏）。

---

## 9. 分阶段里程碑（M1–M3）与单槽位 `/swarm` 并行分片蓝图

### 9.1 分阶段里程碑（M1 → M3）

| 里程碑 | 交付内容 | 可验收闭环 |
| --- | --- | --- |
| **M1 · 底座与核心三模式闭环** | `modules/photo-map-stage`（Apple `MapKit` 基础沙盘 + 航迹/弧线/照片浮标）、`src/lib/photo-map-tour/*` 核心时空引擎与 `geoIndexStore`、独立工具入口 `/tools/photo-map-tour`、单张/整册/轨迹三模式 + `demo` 与本机/NAS 批量坐标拉取 | 打开演示沙盒与真实相册，可按时间渐进点亮地图、区分并发线与飞行弧、流畅缩放三模式切换 |
| **M2 · 多线雷达小窗与微单反哺闭环** | 多张流动时间窗模式、右上角并发「支线雷达小窗」与一键 `flyTo` 切机位、默认开启的微单轨迹时间插值 + 虚线角标、按机身型号虚拟时差校准拨盘、与 `photo-cull` 双向上下文跳转 | 全家共享相册分叉点弹小窗秒切视角；微单无 GPS 照片调好时差后无缝上地图 |
| **M3 · 巡游导演剧场与跨年回顾收口** | `cruise` 弹性叙事自动巡游（停留慢放/睡眠快进/跨城飞跃/手势让权）、跨年常驻大本营与远行篇章折叠、Mac/iPad 键盘快捷键、`storage-center` 存储治理集成与全量真机验收 | 万张跨年库 3 秒点亮版图、一键「仅巡游远行篇章」沉浸看完年度旅程 |

### 9.2 单槽位 `/swarm` 零冲突并行协作蓝图

遵循 `docs/multi-session-collab.md` 单槽位协议：由 **Coordinator（协调者）** 在开工前统一执行一次 `npm run tool -- slot acquire` 借出单个工作槽位，所有 worker 在该槽位内按**零重叠文件分片**并行推进（严禁触碰主仓 Anchor、严禁二次开槽、严禁并发修改同一文件）。

#### 模型分层与授权边界

- **协调者 / 复杂原生与核心架构（保持用户主会话选定模型，不降档也不跨供应商切换）**：负责主仓范围统筹、Swift `MapKit` 原生模块开发、复杂分合流算法 review、`photo-cull` 入口接线与最终 `npm run verify` + `slot land --ship`。
- **轻量明确分片（派发 `Helium` 轻量模型，如 `gemini-4-helium-high` / `gemini-4-helium-medium`，仅在用户明确授权的同类模型池内调度，严禁未经授权跨供应商切至 Claude / GPT）**：

| Worker 角色 | 建议模型档位 | 独占文件分片（零重叠） | 核心职责 |
| --- | --- | --- | --- |
| `geo-math-worker` | `Helium` 轻量模型 | `src/lib/photo-map-tour/coords.ts`、`src/lib/photo-map-tour/interpolation.ts`、`tests/photo-map-tourCoords.test.mts` | WGS-84/GCJ-02 境内纠偏、球面距离/速度、球面线性插值纯函数与单测 |
| `geo-demo-worker` | `Helium` 轻量模型 | `src/lib/photo-map-tour/demoTourDataset.ts`、`src/lib/photo-map-tour/geoIndexPolicy.ts`、`tests/photo-map-tourSync.test.mts` | 零真坐标合成旅行沙盒（含并发分叉+微单缺GPS+飞行弧）、索引序列化裁剪策略与单测 |
| `storage-reg-worker` | `Helium` 轻量模型 | `src/constants/tools.ts`、`src/constants/storageKeys.ts`、`src/lib/storage/storagePolicy.ts` | 注册首页一级工具入口、登记持久化键 SSOT 与存储治理第 9 桶（待核心类型就绪后接） |
| `native-core-lead` | 主力模型（非轻量化） | `modules/photo-map-stage/**`、`src/lib/photo-map-tour/trackGraph.ts`、`src/lib/photo-map-tour/director.ts`、`src/app/tools/photo-map-tour.tsx`、`src/components/photo-map-tour/**` | 原生 `MapKit` 视图模块、分合图核心状态机、导演引擎、沙盘驾驶舱 UI 与端到端合入验收 |

> **收口纪律**：每个新增源码文件严格遵守 `< 1,500` 行红线（拆分纯模型与子组件维持 `< 500` 行）；全部分片完成后由 Coordinator 在同一槽位内运行 `npm run verify`，确认绿灯与隐私扫描通过后再执行 `npm run tool -- slot land --ship`。
