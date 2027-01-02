# 多会话并行协作规范与机制（`aptool slot`）

当多个 AI 会话、`/swarm` 多代理或人工分支同时推进 AndyPhoneTool 时，直接在主工作区切换分支、共享草稿或并发推送极易互相覆盖、污染构建或抢占真机安装。

本文定义 AndyPhoneTool 的五层并行协作架构：

1. **主仓只读锚点（Anchor）**：`<repo>` 常驻 clean `main`，仅用于只读调查、`aptool diag` 真机诊断与唯一 Release 打包出口。
2. **8 槽位热复用池**：`<repo>-worktrees/` 下维护默认上限 **8 个**热槽（`slot-1..slot-8`），通过 APFS CoW 克隆实现秒级依赖复用。
3. **`.git/aptool-collab/` 租约与文件重叠雷达**：记录每个槽位的意图与作用域（`scope`），实时比对各活跃槽位及主仓的改动重叠。
4. **`land.lock` CAS 单线落主线**：串行执行 `rebase`、隐私门禁、校验与 Fast-Forward 推 `main`，推完即归还 `IDLE`。
5. **`release.lock` 真机单队列合并搭车**：主仓统一对齐最新 `main` 后打包安装至所有在线真机，并通过 `last-release.json` 自动合并跳过已覆盖的提交。

---

## 整体架构

```mermaid
flowchart TD
  subgraph Control["协作控制面（git-common-dir/aptool-collab/）"]
    Leases["leases/slot-N.json\n（branch / intent / scope）"]
    Locks["locks/\n（pool / land / release）"]
    LastRel["last-release.json\n（headOid / 已覆盖设备）"]
  end

  subgraph Pool["8 槽位热复用池（&lt;repo&gt;-worktrees/）"]
    S1["slot-1\nYYYYMMDD-HHMMSS-slot-1-slot"]
    S2["slot-2\n..."]
    S8["slot-8\n（上限默认 8，可设 APTOOL_MAX_SLOTS）"]
  end

  subgraph Anchor["主仓只读锚点（&lt;repo&gt;）"]
    Main["常驻 clean main\n只读调查 / diag 诊断"]
    Ship["唯一 Release 构建与真机安装"]
  end

  Remote["origin/main\n（线性 Fast-Forward）"]

  S1 -->|"slot land（加 land.lock）"| Locks
  S2 -->|"slot land（排队等待）"| Locks
  Locks -->|"rebase + 隐私扫描 + verify + push"| Remote
  Leases -.->|"重叠雷达比对"| Pool
  Leases -.->|"含主仓未提交文件"| Main
  Remote -->|"slot ship（加 release.lock）\nmerge --ff-only"| Ship
  Ship -->|"命中 headOid + 设备集合则跳过"| LastRel
```

---

## 目录布局与环境变量

控制面存放在 `<git-common-dir>/aptool-collab/` 下（主仓与所有 worktree 共享同一份状态，不污染仓库工作区）：

| 路径 | 职责 |
|------|------|
| `<repo>/` | Anchor 主仓，常驻干净 `main` |
| `<repo>-worktrees/YYYYMMDD-HHMMSS-slot-<N>-slot` | 热槽目录（时间戳按 `Asia/Shanghai` 生成） |
| `<git-common-dir>/aptool-collab/leases/` | 活跃槽位租约 JSON（分支、意图、作用域） |
| `<git-common-dir>/aptool-collab/locks/` | 进程级互斥锁目录（含 `owner.json`） |
| `<git-common-dir>/aptool-collab/last-release.json` | 最近一次 Release 安装覆盖的 `headOid` 与设备列表 |

可选环境变量：

- `APTOOL_MAX_SLOTS`：覆盖默认槽位上限 `8`（合法范围 `1..32`）。
- `APTOOL_WORKTREES_DIR`：覆盖默认槽位池根目录 `<parent>/<repo>-worktrees`。

---

## 槽位三态（IDLE / BUSY / PARKED-DIRTY）

| 状态 | 判定条件 | 可否复用 / 归还 |
|------|----------|-----------------|
| `IDLE` | 工作区干净、无进行中的 Git 事务（无 `rebase-merge` / `rebase-apply` / `MERGE_HEAD` / `CHERRY_PICK_HEAD` / `BISECT_LOG` / `index.lock`）、无活跃租约，且处于 detached HEAD 或分支相对 `origin/main` 为 `ahead === 0` | `slot acquire` 优先复用 |
| `BUSY` | 工作区干净且无进行中的 Git 事务，但持有租约，或非 detached 分支相对 `origin/main` 为 `ahead > 0` | 受租约保护，不抢占；需先 `land` 或 `release` |
| `PARKED-DIRTY` | `git status --porcelain` 非空，或存在进行中的 Git 事务/锁文件 | **严格保护**：禁止抢占、禁止强制 `release` |

池中现有 worktree 总数（含历史非标准命名目录）达到 `maxSlots` 且无 `IDLE` 槽位时，`slot acquire` 直接 **fail closed** 拒绝继续开槽，避免磁盘与依赖膨胀。

---

## APFS CoW（`cp -cR`）零空间热克隆依赖原理

新分配或引导槽位时，`bootstrapSlotEnv` 自动完成环境对齐：

1. 按需同步本地未入库配置文件：`.env.local`、`scripts/npm-binary-mirrors.env`、`expo-env.d.ts`、`.expo/types`。
2. 计算主仓 `package-lock.json` 的 SHA-256，并与槽位内 `node_modules/.aptool-lock-sha256` 比对：
   - **命中**：直接跳过依赖复制，实现秒级复用。
   - **未命中**：在 macOS APFS 上优先使用 `cp -cR` 执行 Copy-on-Write 克隆（共享底层磁盘块，几乎零额外空间开销）；若文件系统不支持 CoW 则自动回退 `cp -R`。
3. 修正 `node_modules/@andyphonetool/aptool` 为指向 `../../packages/aptool` 的相对软链，避免误调用主仓的 CLI 源码或产物，并写入最新 `.aptool-lock-sha256`。
4. 若主仓存在 `packages/aptool/dist` 且槽位缺失，则一并复制，使新槽位立即可执行 `aptool`。

---

## 重叠雷达（Overlap Radar）排查规则

重叠雷达用于在并行编码前尽早暴露冲突风险：

- **声明 + 实时双源**：比对当前申请/更新的 `scope` 与其他活跃槽位的租约 `scope`、实时已修改文件（`collectLiveChangedFiles`），同时纳入**脏主仓（Anchor）的未提交文件**。
- **父子目录重叠判定**：规范化相对路径后，任意一方为空或 `.` 视为全仓重叠；否则满足 `a === b`、`a.startsWith(b + '/')` 或 `b.startsWith(a + '/')` 即判定为重叠。
- **分级处理**：
  - 默认模式：打印告警并继续分配，便于人工确认或调整切分。
  - `--strict-overlap`：一旦检测到重叠立即回滚并抛错阻断。
- **动态更新**：任务中途扩大修改范围时，运行 `aptool slot update --scope "<新范围>" --intent "<新意图>"` 更新租约。

---

## 并发互斥锁与死锁自愈

协作锁基于原子 `mkdir` + `owner.json`（记录 `pid`、`host`、`purpose`、`acquiredAt`）实现：

| 锁名 | 默认等待上限 | 用途 |
|------|--------------|------|
| `pool` | `30s` | 保护 `slot acquire` 选槽、编号分配与 `worktree add` |
| `land` | `300s` | 保护 `rebase`、终检、`push origin/main` 与归还 |
| `release` | `1800s` | 保护主仓 `ff-only`、Release 编译与多真机安装 |

若持有锁的 `owner.pid` 已不存活（`process.kill(pid, 0)` 返回 `ESRCH`）或超时且进程已退出，工具会自动清理陈旧锁目录并重试，避免会话异常中断导致永久死锁。释放锁前校验 `owner.pid === process.pid`，防止误删他人锁。

---

## 多账号 GitHub 凭据自动解析与隐私门禁

### 多账号凭据自动解析

在存在多个 GitHub 账号的环境下，`slot land` 会在推送阶段执行隔离式凭据解析：

1. 从目标 remote URL 提取仓库 owner（也可用 `--github-user <login>` 显式覆盖）。
2. 在子进程环境中清空现有的 `GH_TOKEN` / `GITHUB_TOKEN`。
3. 调用 `gh auth token --user <owner>` 获取匹配账号的凭据。
4. 凭据**仅注入本次 `git push` 子进程环境变量**，全程绝不落盘、绝不打印。

### 隐私门禁

`slot land` 在加锁前与 `rebase` 后均会执行 diff 隐私扫描：

- **违禁文件名拦截**：`.env.local`、`.env.*.local`、`*.local.md`、`*.local.mdc`、`CLAUDE.local.md`、`*.p12`、`*.p8`、`*.mobileprovision`、`*.jks`、`*.pem`。
- **新增行内容拦截**：动态读取当前系统用户名拦截本机 `/Users/<user>` 与 `/home/<user>` 绝对路径，以及 Apple 签名 Team ID 字段、PEM 私钥块头、GitHub PAT 前缀（classic / fine-grained）和会话 Cookie 字段等敏感标记（具体规则以 `packages/aptool/src/lib/collab/privacy.ts` 为准）。

> 编写文档或示例时，请统一使用 `<repo>`、`<repo>-worktrees/`、`<device-name>` 等占位符，禁止写入本机路径、真实设备名、UDID、局域网 IP、NAS 域名或 Token。

---

## `land.lock` 单线落主线与 `release.lock` 真机合并搭车

### `slot land`（CAS 单线落主线）

1. 校验目标必须为隔离槽位（严禁对主仓 Anchor 执行），且工作区干净、非 detached、当前分支非 `main`。
2. 执行首轮隐私门禁与 `npm run verify`（纯文档/调试场景按需加 `--skip-verify`）。
3. 获取 `land.lock`，`fetch` 远端 `main`；若 `merge-base !== origin/main`，自动 `rebase origin/main`（遇冲突立即 `rebase --abort`、释放锁并报错）。
4. 若发生过 `rebase`，强制重跑隐私门禁与 `npm run verify`。
5. 执行非强制推送 `git push <remote> HEAD:refs/heads/main` 并核验 `HEAD === origin/main`，确保主线始终线性无 merge commit。
6. 立即 `switch --detach <landedOid>`、`branch -d` 并删除租约，将槽位归还为 `IDLE`。
7. 若指定 `--ship` 且未指定 `--docs-only`，先释放 `land.lock`，再串行调用 `slot ship`。

### `slot ship`（真机单队列合并搭车）

1. 获取 `release.lock`，先执行 `restorePendingIconSessions` 确保无残留调试图标会话。
2. 校验主仓 Anchor 位于 `main` 且工作区完全干净（脏则 fail closed）。
3. 执行 `fetch` + `merge --ff-only origin/main`。
4. 枚举在线物理真机（iOS 真机经 `devicectl` 过滤 `physical`，Android 真机经 `adb devices` 过滤 `emulator-*`）。
5. 比对 `last-release.json`：若 `headOid === anchorHead` 且当前全部在线设备 UDID/serial 均已被覆盖，直接返回 `coalesced-skip`，避免重复构建。
6. 否则仅对首台在线 iOS 执行一次 Release 构建，复用最新生成的 `.app` 经 `devicectl device install app` 安装至其余在线 iOS（单台失败时自动回退重编）；若有在线 Android 则构建 Release APK 并逐台 `adb -s <serial> install -r`。
7. 确认主仓工作区干净且无遗留 icon journal 后，更新 `last-release.json`。

---

## 受管 Git Hooks（Anchor 防直改与槽内快检）

仓库通过 `scripts/git-hooks/` 维护受版本控制的 Git Hooks，并由三处入口幂等执行 `git config core.hooksPath scripts/git-hooks` 自动挂载（`scripts/setup.sh`、`package.json` 的 `prepare` 脚本，以及 `aptool` 协作目录初始化 `ensureCollabDirs`）：

| Hook | 主仓 Anchor 行为 | 隔离槽位（worktree）行为 |
|------|------------------|--------------------------|
| `scripts/git-hooks/pre-commit` | 硬拦截直接 `git commit`，打印 `slot acquire` → 槽内提交 → `slot land [--ship]` 引导（紧急逃生阀：`APTOOL_ALLOW_ANCHOR_COMMIT=1`） | 对 `git diff --cached` 执行违禁文件名与敏感内容快扫，并运行 `node scripts/check-arch-health.mjs`（四合一架构护栏） |
| `scripts/git-hooks/pre-push` | 硬拦截直接 `git push`（紧急逃生阀：`APTOOL_ALLOW_ANCHOR_PUSH=1`）；`slot ship` 的 `merge --ff-only` 与槽内 `slot land` 的推送不受影响 | 正常放行（`slot land` 会在 `land.lock` 内再跑一次隐私门禁与 `npm run verify`） |

---

## `/swarm` 槽内零重叠文件分片协议

- **Coordinator 先借唯一共享槽位**：启动 `/swarm` 前只执行一次 `slot acquire`，并在每个 worker 的 brief 中显式写明 `<slot-worktree-path>` 绝对路径作为唯一可写工作目录。
- **文件独占分片**：多个 worker 在同一槽位内按互不重叠的文件 / 目录分工（例如 Slice A 工程配置与 `src/lib/**`、Slice B `scripts/` 与 Hooks、Slice C `AGENTS.md` 与 `docs/`），严禁同时编辑同一文件。
- **禁止污染主仓与无节制开槽**：任何 worker 都不得修改主仓 Anchor（亦受 `pre-commit` / `pre-push` 拦截），也不得各自执行 `slot acquire` 或新建 worktree。
- **统一验证与单线收口**：全部 worker 汇报 `[done]` 后，由单一收口角色在槽内执行 `npm run verify`、显式按路径暂存提交并运行 `slot land [--ship | --docs-only]` 归还槽位。

---

## 大文件微步拆解 SOP（防 `65536` Output-Token 溢出）

对 `>800` 行存量文件进行重构或改造时，严禁单回合整文件重写或把上千行原文放进 `edit_file` 的 `Target`：

1. **新建文件限高**：所有新建源码文件（`src/`、`packages/aptool/src/`）硬上限 **`1,500` 行**，由 `scripts/check-arch-health.mjs` 棘轮自动守卫。
2. **先抽小模块**：使用 `write_file` 将纯逻辑、自定义 Hook 或子视图拆出为独立小模块（建议 **`<500` 行**），先单独确认 `npm run typecheck` 通过。
3. **后薄接线**：回到大宿主文件使用小步 `edit_file` 做薄接线（单次 `Target + Replacement ≤ 150` 行，单轮累计输出代码 `≤ 250` 行）。
4. **每微步独立校验**：每次微步修改后立即运行对应 `typecheck` / 目标单测，确认绿灯再继续，避免触发 `65536` output-token 编辑超时断链。

---

## 单 Session 日常 4 步标准命令

| 步骤 | 完整命令 | 快捷码 | 说明 |
|------|----------|--------|------|
| 1. 看全局 | `npm run tool -- slot status` | `ss` | 查看主仓、8 槽位三态、租约与活跃锁 |
| 2. 借槽位 | `npm run tool -- slot acquire --branch <type>/<topic> --intent "<简述>" --scope "<路径>"` | `sa` | 复用或创建隔离槽位并运行重叠雷达 |
| 3. 落主线 | `npm run tool -- slot land [--ship \| --docs-only]` | `sl` | 隐私门禁、单线 `rebase` + `verify` + Fast-Forward 推 `main` 并归还 `IDLE` |
| 4. 装真机 | `npm run tool -- slot ship` | `sp` | 主仓对齐最新 `main`，合并搭车打包安装到全部在线真机 |

> 使用 `npm run tool -- <快捷码>` 或全局 `aptool <快捷码>` 均可直接触发。

### 完整子命令与常用参数

| 命令 | 常用参数 | 说明 |
|------|----------|------|
| `slot status` | `--max-slots <n>` `--json` | 输出主仓、槽位池状态、租约与锁信息 |
| `slot acquire` | `-b, --branch <name>` `--intent <text>` `--scope <paths>` `--slot <slotId>` `--max-slots <n>` `--reopen` `--no-bootstrap` `--strict-overlap` `--offline` `--json` | 借用/复用槽位、引导环境并检测重叠 |
| `slot update` | `--slot <slotId>` `--intent <text>` `--scope <paths>` `--json` | 更新当前或指定槽位的租约意图与作用域 |
| `slot release` | `--slot <slotId>` `--delete-branch` `--offline` `--json` | 归还干净且无未推送提交的槽位为 `IDLE` |
| `slot land` | `--slot <slotId>` `--ship` `--docs-only` `--remote <name>` `--github-user <login>` `--skip-verify` `--skip-privacy-check` `--wait-timeout <ms>` `--icon-note <text>` `--json` | 单线落主线并归还槽位；可串联 `--ship` |
| `slot ship` | `--min-commit <oid>` `-y, --yes` `--icon-note <text>` `--dry-run` `--wait-timeout <ms>` `--json` | 在主仓执行合并搭车 Release 构建与多真机安装 |

交互模式下（无参数运行 `aptool` 或 `npm run tool`），首页亦提供 **并行协作槽位** 入口菜单。
