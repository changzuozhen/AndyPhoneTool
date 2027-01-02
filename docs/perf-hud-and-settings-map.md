# 应用内性能 HUD（`PerfHudOverlay`）与脑图式设置中心重构总结

本文档汇总本轮关于 **双端原生透传 `PerfHudOverlay`**、**设置/网速路由环路修复**、**异常发光波形与仅异常显形模式** 以及 **`settings.tsx` 脑图式总览 + 6 大独立子路由页重构** 的已交付进展、校验状态与设计边界。

---

## 1. Commit 脉络

### `7e85e22` — 新增双端原生透传 `PerfHudOverlay`（`modules/perf-hud-overlay`）

新增独立的应用内原生透传性能悬浮窗模块 `modules/perf-hud-overlay`（TS 导出名 `PerfHudOverlay`），用于在不遮挡底层手势与业务交互的前提下，实时监控应用渲染帧率、内存与网络状态：

- **iOS 原生实现**：基于 `PassThroughWindow` 挂载透传悬浮层，使用 `CADisplayLink` 采集帧率与掉帧，结合 `task_threads`、`phys_footprint`、`os_proc_available_memory` 与 `getifaddrs` 采集 CPU / 内存 / 剩余可用内存 / 网卡字节速率。
- **Android 原生实现**：挂载于 `Activity.window.decorView`，使用 `Choreographer` 与 `FrameMetrics` 采集帧率与渲染耗时，结合 `Process.getElapsedCpuTime` 与 `TrafficStats` 采集 CPU 与网络速率。
- **可配置体系**：支持 **3 种形态**、**4 套主题**、**4 套预设** 与 **9 项指标** 的自由组合配置。

### `e732227` — 修复 `settings` 与 `/tools/net-speed` 路由环路与浮球遮挡

通过 iPad 实时日志与状态快照排查定位：

- **根因**：`settings`（原 `presentation: 'modal'`）与 `/tools/net-speed` 相互执行 `router.push`，造成路由栈环路嵌套并遮挡全局 `DBG` 调试浮球。
- **修复**：移除 `modal` 展示模式，统一改为 `router.navigate` 导航；同步补充 `perfHud.update` 诊断日志与页面底部直接开启按钮，便于真机即时验证与回溯。

### `7c62fde` — 异常发光心电图、仅异常显形模式与脑图式设置中心重构

- **异常可视化与诊断日志**：
  - 异常单项胶囊高亮显示；
  - 异常指标正下方渲染 **24 点发光折线心电图**（iOS `CAShapeLayer` / Android `Canvas Path`）；
  - 新增 `onlyShowOnAlert`「仅异常显形」模式（正常时隐藏，触发阈值异常时自动现身）；
  - 引入 **2 周期滞回** 与 **10s 节流** 的 `onPerfAnomaly` 回调，将异常事件写入 `perfHud.anomaly` 诊断日志，避免临界抖动刷屏。
- **审片台快捷入口**：`DeckDisplaySheet` 快捷工具栏接入性能 HUD 的 **开关 / 穿透 / 仅异常 / 预设快切**。
- **`settings.tsx` 一步到位重构（3540 行 → 539 行）**：拆分为「脑图式中心辐射总览 + 搜索 + 6 大独立子路由页」：
  - `account`
  - `cull`
  - `storage`
  - `monitor`
  - `appearance`
  - `diagnostics`

---

## 2. 校验与真机状态

- **静态与单元测试**：历史提交 `7c62fde` 时 `npm run verify` 为 `256/256`；2027-01 重构前基线为 `289/289`；对齐 `origin/main`（`ffbcd42`，含 Q7 与 `aptool` 8 槽位协作）并完成三视角重构收口后，全量已达 **`44` 个测试文件 / `330/330` 用例通过**（`tsc --noEmit` 零错误）。
- **设置中心后续体验打磨（2027-01）**：
  - `SettingsMindMap.tsx` 去掉「辐射导图」术语改为「6 大设置分类总览」，节点并存状态徽章与 `chevron-forward` 下钻箭头；
  - `settings/monitor.tsx` 增加三类监控生效边界对照卡与 `InfoBadge` 范围标签（「应用内性能 HUD」= `App 内跨页浮层`、「系统网速悬浮窗」= `切回桌面 / 跨 App 小窗`、「页内高开销采样」= `仅设备信息中心页内生效`）；
  - `settingsMapModel.ts` 补齐 `NIMA / 美学 / 初筛 / 质量评分 / 时间基准 / 纪念日 / 月龄 / 周岁 / 已淘汰视觉` 检索词。
- **iOS 真机安装**：离线 Release 包已成功安装至两台在线真机：
  - `iPhone 13 Pro Max`
  - `iPad Pro 11-inch`
- **Android 待办**：当前工程 Android Gradle 仍为旧模板 `9.3.1`（Expo 58 需 `9.4.1`），待刷新 `prebuild:android` 后完成 Kotlin 编译验证。

---

## 3. 指标边界与设计原则

1. **无可靠 GPU% 公开 API**：iOS / Android 公开 API 均无法提供可靠的全局或进程级 GPU% 数值，因此统一采用 **FPS + 掉帧 + 最差帧 / Render 耗时** 作为渲染瓶颈与掉帧隐患的代理指标。
2. **默认关闭、零后台开销**：`PerfHudOverlay` 默认保持关闭状态，不挂载采样定时器或窗口监听，保证日常使用时零额外 CPU / 内存 / 电量开销。
