# 三视角审视与架构体验重构总结

本文档汇总基于 **架构师（Architect）**、**交互设计师（Interaction Designer）** 与 **审片专职人员（Photo-Cull Specialist）** 三大独立视角的全面审视诊断、根因分析、已落地重构举措与后续可维护性规范。起始基线提交：`6f26e6a`（`289/289` 单测），中途无缝变基对齐远端 `origin/main`（`ffbcd42`，含 Q7 统一疑点队列/4 档初筛范围/整批原子撤销与 `aptool` 8 槽位多会话协作），最终全仓通过 **`44` 个测试文件 / `330/330` 用例** 与零错误 `tsc --noEmit`。

---

## 1. 架构师视角（模块解耦、SSOT 与零退化拆解）

### 1.1 核心诊断
1. **上帝组件（God Component）与重渲染放大**：7 个巨石文件承载了绝大部分状态机、副作用与样式表，单文件行数均在 `2,300–17,500` 行区间；局部输入或轮询更新会触发整棵组件树重建。
2. **跨模块契约散落引发真实误删风险**：持久化键名散落于十余个模块，早期 `storagePolicy.ts` 漏登记了 **8 个线上活跃 `AsyncStorage` 键**，导致它们被归类为 `unknown_residue`，既造成健康误报，又可能在用户勾选 L3 清理残留键时误删时间锚点、废片误报白名单、Perf HUD 配置与多端同步墓碑。
3. **跨页面孪生复刻**：`photo-cull.tsx` 与 `nas-download.tsx` 各自维护了一套群晖登录 / QuickConnect / 2FA 剪贴板识别 / 自签证书信任状态机与弹窗 JSX（约 `1,900` 行重复代码）。
4. **模板死代码与跨包硬编码**：9 个早期 Expo 模板文件零业务引用；`aptool diag` 桥接协议的信箱文件名与深链前缀散落在 App 与 CLI 多处硬编码。

### 1.2 已落地举措
- **建立单一事实源（SSOT）契约层**：
  - **`src/constants/storageKeys.ts`**：集中导出全部受管 `AsyncStorage` 键（Wave 1 收敛 **28** 项，Wave 2 纳管 `PHOTO_CULL_DECK_GUIDE_SEEN_V1_KEY` 后扩至 **29** 项）、**8 个 `Keychain` 槽位**与 `KnownAsyncStorageKey` / `KnownKeychainSlotKey` 联合类型；`src/lib/storage/storagePolicy.ts` 使用 `Record<KnownAsyncStorageKey, ...>` 编译期穷尽表消除漏登，新增 `src/lib/storage/secureStoreHelper.ts` 统一 `AFTER_FIRST_UNLOCK` 写入与 Web 降级；8 个此前漏登键全部受到 `canClearInL3: false` 与双保险白名单保护。
  - **`src/constants/debugBridgeContract.ts`**：零 RN/外部依赖，统一管理 `DEBUG_BRIDGE_SCHEMA_VERSION`、信箱文件名（`state-snapshot.json` / `cmd-request.json` / `cmd-result.json`）、`andyphonetool://debug-ctl` 深链前缀与 `buildDebugControlUrl`、L2 HTTP 头与端点；`debugBridgeRuntime.ts` 直接消费 SSOT，`debugRegistryLogic.ts` 与 `packages/aptool/src/lib/diag/transport.ts` 由 `tests/diagnostics-bridge.test.mts` 强制校验逐字一致。
- **抽离共享群晖登录基础设施**：
  - 修改 `src/lib/synology/formEncoding.ts` 与 `fileStationClient.ts`，补齐 `'fs'`（FileStation）错误域映射与 `classifySynologyLoginException` / `buildNasFolderBreadcrumbs` / `resolveDownloadEmptyStateMeta`。
  - 新建参数化控制器 `src/lib/synology/useSynologyAuthController.ts`（同时支持 `'DownloadStation' | 'Foto'`）与共享弹窗 `src/components/synology/NasConnectionLoginModal.tsx`（通过 `accessoryIdPrefix` 保证每个 `TextInput` 与 `KeyboardDoneAccessory` 严格 1:1 唯一对应，退出会话默认 `clearDeviceTrust = false`）。
- **巨石文件模块化拆解（全部 7 大目标已收口落地）**：

| 模块 | 重构前 | 重构后 | 变化 | 拆解产物 |
| --- | ---: | ---: | ---: | --- |
| `src/lib/photo-cull/cullEngine.ts` | 2,761 行 | **14 行** | -99.5% | `export *` 兼容门面 + 5 个纯领域模块（`cullGroupingAndFilter`、`synologyPhotosProtocol`、`cullDeckReducer`、`cullReviewModel`、`cullStageViewModel`） |
| `src/components/photo-cull/NasDuplicateCleanupModal.tsx` | 3,468 行 | **872 行** | -74.9% | `duplicate-cleanup/` 10 个子模块（纯模型、缩略图、关键帧队列、预览/对比/确认/完成舞台、列表卡与样式表） |
| `src/components/photo-cull/SwipeDeckCard.tsx` | 3,231 行 | **1,070 行** | -66.9% | `deck-card/` 6 个子模块（纯模型、封面降级 Hook、视口同步 Hook、缩放手势 Hook、视觉浮层与样式表） |
| `src/app/tools/storage-center.tsx` | 3,145 行 | **980 行** | -68.8% | `storageDashboardModel.ts` + `src/components/storage/` 3 组卡片与透明化列表组件（接入 `src/components/ui/` 原语） |
| `src/app/tools/nas-download.tsx` | 2,743 行 | **899 行** | -67.2% | 共享 `useSynologyAuthController` + `NasConnectionLoginModal` + `src/components/nas-download/` 3 个子组件 |
| `src/app/tools/camera-flash.tsx` | 2,377 行 | **886 行** | -62.7% | `mediaLibrarySaver.ts`、`useMirrorScreenBrightness.ts`、`useCameraFocusAndZoom.ts` + `src/components/camera-flash/` 6 个子模块 |
| `src/app/tools/photo-cull.tsx` | 18,356 行（`ffbcd42` 基线） | **13,596 行** | **-25.9%**（净减 4,760 行） | 抽离 9 个子模块（`styles/*`、`usePhotoCullReviewScanner.ts`、`PhotoCullHomeView.tsx`、`PhotoCullReviewView.tsx`、`DeckCompletionSummaryCard.tsx`）并接入共享 `useSynologyAuthController` + `NasConnectionLoginModal` |

- **清理遗留死代码与收敛旧按钮（合计移除 10 个历史遗留文件）**：
  - 安全删除 9 个零外部引用的 Expo 模板遗留文件：`src/constants/Colors.ts`、`src/components/{EditScreenInfo,ExternalLink,StyledText,Themed}.tsx`、`src/components/useColorScheme{,.web}.ts`、`src/components/useClientOnlyValue{,.web}.ts`。
  - 全仓 `PrimaryButton` 调用已 100% 迁移至 `@/components/ui` 的 `ActionButton`，确认 `src/` 与 `tests/` 零业务引用后物理移除 `src/components/PrimaryButton.tsx`。

---

## 2. 交互设计师视角（易用性与全站自解释性）

### 2.1 核心痛点
1. **配额与设置自相矛盾**：`settings/storage.tsx` 界面标明 `32–8192 MB` 且提供 `4 GB / 8 GB` 快捷档，但底层 `settingsModel.ts` 硬编码 `MAX_CUSTOM_QUOTA_MB = 2048` 造成静默截断；同时 `storage-center.tsx` 遗漏 `>= 4 GB` 空间余量预警。
2. **术语晦涩与状态误导**：存储治理页 L1/L2/L3 与技术键名直接暴露给用户；NAS 下载页默认落入逼真假数据 Demo 且删除任务无二次确认；跨设备扫码接续裸露 `aph2:// / aph1://` 与内网 IP；三套性能/浮窗监控生效边界混淆。
3. **操作死胡同与发现断层**：扫码接续相机权限被永久拒绝后无跳转系统设置出口；`net-speed` iOS 开启 PiP 后前台缺乏即时引导、Android 权限拒绝未绑 `openAppSettings()`；`camera-flash` 默认变焦显示 `0%` 且空相册槽位假死、模态页丢失调试胶囊；首页搜索命中设置项时仍同时弹出「未找到匹配的工具」空卡。

### 2.2 已落地举措
- **统一配额契约与空间余量预警**：`settingsModel.ts` 以 `typeof MIN_IMAGE_CACHE_MB (32)` / `typeof MAX_IMAGE_CACHE_MB (8192)` 类型锁对齐 `storagePolicy.ts`，补齐 7 档预设（`128 MB–8 GB`）；`settings/storage.tsx` 与 `storage-center.tsx` 统一接入 `evaluateImageCachePresetSpaceWarning`（剩余空间 `< 所选上限 + 2 GB` 时预警确认）。
- **本地存储治理去黑话**：`storageDashboardModel.ts` 与 `src/components/storage/` 全面改用人话指标（「无损可释放空间」等），L1/L2/L3 卡片增设「清理后体感」提示条，L3 复选框去除内部键名黑话，健康自检技术证据改为默认折叠的「查看检测依据与技术细节」。
- **跨设备扫码接续权限闭环与隐私脱敏**（`DeviceHandoffModal.tsx`）：`canAskAgain === false` 时切换为「打开系统设置」（`Linking.openSettings()`）；协议术语改为「局域网直传码 / 离线口令接续码」；发送端隐藏裸露内网 IP 改为脱敏就绪提示；导入完成后提供「完成并返回当前页」主按钮 + 对称快捷出口（「前往相册整理」「前往 NAS 下载」）。
- **NAS 下载页防误导与防误删**（`nas-download.tsx` + `NasFolderPickerModal.tsx`）：默认进入真实连接欢迎引导；切入离线演示模式时常驻琥珀色 `NoticeBanner`；移除任务增加二次确认并注明「群晖 NAS 磁盘中已下载的文件会完整保留」；退出登录默认不清除 2FA 设备信任；目录选择器支持 `← 上一级` 与可点击面包屑回退。
- **设置总览与三层监控边界**（`SettingsMindMap.tsx`、`settings/monitor.tsx`、`settings/cull.tsx`）：导图标题改为「6 大设置分类总览」，节点同时保留状态徽章与 `chevron-forward`；监控页明确标注「应用内性能 HUD」「系统网速悬浮窗」「设备信息页内高开销采样」三层生效范围徽章；`settings/cull.tsx` 补齐「已淘汰视觉」三档切换与 `DeckDisplaySheet` 1:1 对齐。
- **首页工作台与工具页细节统一**：
  - `src/constants/tools.ts` 覆盖全部 **10 个** `/tools/*` 路由（7 个日常 `TOOLS` + 3 个 `DIAGNOSTIC_TOOLS`：`design-system` / `nas-sync-probe` / `synology-api-lab`），色值对齐 `Primitives`；首页消除命中设置/诊断时的矛盾空卡，移除底部裸露源码路径文案，手机列表态展示前 3 个紧凑 `tags`，Web 动态区分 `⌘K` / `Ctrl+K` 并支持一键清空最近使用。
  - `ScreenHeader.tsx` 导出 `safeNavigateBack()`（无历史栈自动兜底回首页）与可选 `dismissVariant?: 'back' | 'close'`。
  - `device-info`（`LiveFpsViews.tsx`）将误导跳转的右箭头改为原地开关徽章，页头统一提示一次复制交互；`net-speed` 修正 iOS 画中画描述并加激活提示横幅、Android 接通 `openAppSettings()`、未测速前展示待测节点预览；`camera-flash` 变焦徽章改为 `1.0×` 点击复位、左下角空态改可点「去审片」、主/权限页补挂 `<FloatingDebugOverlay hostScope="modal-screen" />`。

---

## 3. 审片专职人员视角（安全感、高频效率与零死锁闭环）

### 3.1 核心痛点
1. **双模式语义与误标风险**：本机（待删暂存池）与 Synology NAS（标星微批上云不删原片）文案未完全统一；回看已标照片下滑跳过可能擦除原标记；本机改标撤销文案误显示 `未标星`；后台微批同步失败缺乏补偿机制。
2. **弹窗互斥与热区遮挡**：iOS 双 `<Modal>` 同帧切换存在吞弹窗/死锁隐患（如重复清理跳阶段二 `1★` 清理、首页 `1★` 核对跳转）；竖屏顶栏次行快筛条与本机相册归档坞需精确计入布局与小地图避让高度。
3. **键盘盲审与完结态闭环缺失**：缺少统一的多舞台（主舞台 / 连续核对 / 初筛对比）快捷键速查与穿透阻断；连拍优选缺乏单步原子批量撤销；筛选范围审完后缺行动闭环。

### 3.2 已落地举措（Wave 1 与 Wave 2 宿主全量接线均已完成）
- **手势安全语义与词表统一**（`gestureGuideModel.ts`）：NAS 固定为 **`1★ 淘汰 / 3★ 入库 / 4★ 优选 / 5★ 精选`**（微批上云、绝不直接物理删原片）；本机固定为 **`左滑移入待删暂存池（结算二次确认才移入系统「最近删除」） / 右滑保留 / 上滑精选 / 下滑暂跳过`**。`DeckExitConfirmSheet` 显式拆解本机待删暂存与归档张数、优雅呈现同步归零态。
- **数据安全状态机**（`cullDeckReducer.ts`、`cullReviewModel.ts`）：
  - 下滑 `skip` 遇已有有效标记照片时保留原标记与草稿、仅推进游标，并联动 `SwipeDeckCard` 动态显示 `保持已标 · 下一张`；
  - `HistoryEntry` 支持可选 `batchId?: string` 与 `RETAG_BATCH` 原子动作，批量改标与连拍优选一键淘汰均可单步原子 `UNDO`；
  - 修复本机改标撤销文案误显示 `未标星` 的 Bug，严格区分本机语义与 NAS 星级语义。
- **无歧义进度指标与几何避让**（`cullProgressMetrics.ts`、`adaptiveStageLayout.ts`）：
  - 新增 `formatDeckTopPositionPill`（隔离筛选子集与全范围口径）与 `formatDeckExitQueuePill`（本机 0 待删杜绝垃圾桶恐吓，NAS 分离同步四态）；
  - `AdaptiveStageInput` 与 `ZoomMinimapPlacementInput` 新增 `hasTopQuickFilterRow`（`+34pt`）与 `hasLocalAlbumDock`（`+76pt`）精确避让计算。
- **iOS 单 Modal `150ms` 互斥流转**（`NasDuplicateCleanupModal.tsx`）：封装 `scheduleAfterModalClose`（先关闭当前 Modal，延迟 `150ms` 再打开下一阶段弹窗），消除同帧切换吞弹窗。
- **全舞台快捷键与初筛体验打磨**：
  - `CullGestureGuideOverlay` 修正幽灵顶栏 `?` 文案，与 `DeckDisplaySheet` 统一内嵌三舞台快捷键速查表；
  - `QualityScanSheet` 去除 `Q6` 工程代号，提供直达 `/settings/cull` 下载/配置 NIMA 的入口并显式区分「已载入可扫 / 全范围总张数」；
  - `CompareReviewStage` 支持标记误报自动推进、补齐 `5★ 精选` 与 `定位主舞台`；`CompareReviewStage` 与 `CullAuditStageModal` 均挂载捕获级 Web/外接键盘快捷键（`stopImmediatePropagation()` 阻断主舞台透传）；
  - `FaceInspectFloatingPill` 区分主胶囊居中对焦与右侧 `1x` 退出按钮；`cullStageViewModel` 提供全快筛回绕寻址与完结态战果闭环纯模型 `buildDeckCompletionSummaryModel`。

---

## 4. 校验基线与后续规范

- **最终验证结果**：`npm run verify` 全绿（主仓 `tsc --noEmit` + `@andyphonetool/aptool` `tsc --noEmit` 零错误；**`44` 个测试文件 / `330/330` 用例全部通过**，含 Q7 统一疑点队列/帮助文案与 `aptool` 8 槽位多会话协作单测）；`npm run aptool:build` 通过；严格隐私安全扫描确认零 `.env*.local`、零 `/Users/...` 本机路径、零 `DEVELOPMENT_TEAM` 与零真实凭据/IP 泄漏。
- **跨包构建边界提示**：因根 `tsconfig.json` 暂未启用 `allowImportingTsExtensions`，且 `packages/aptool/tsconfig.json` 限制 `rootDir: "src"`，被 `node --test` 直载的纯函数模块与 `aptool` CLI 暂时保留由单测强制对齐的轻量镜像常量；后续如需进一步消除镜像，可评估统一根 `tsconfig.json` 扩展名策略或抽取独立共享 workspace 包。
- **后续演进方向**：按需继续拆分 `photo-cull.tsx` 内主滑卡台剩余逻辑（`usePhotoCullFaceInspect` / `usePhotoCullCloudSync` / `PhotoCullDeckStageView`），并在推送 `origin/main` 后完成双真机（`iPhone 13 Pro Max` / `iPad Pro 11-inch`）离线 Release 包安装与 `aptool diag snapshot` 实机回归核对。
