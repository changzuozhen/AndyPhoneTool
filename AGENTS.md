# Expo HAS CHANGED

Read the exact versioned docs at https://docs.expo.dev/versions/v58.0.0/ before writing any code.

# Git 远端同步、隐私门禁与即时推送规范（AndyPhoneTool）

本文是全仓 AI 客户端（Claude Code / Cursor / Codex / Antigravity）的**唯一权威规则源（SSOT）**；`CLAUDE.md` 与 `.cursor/rules/*.mdc` 仅作薄指针引用，禁止另行复制规则正文。

1. **改代码前必查远端并及时 Rebase**：每次在本仓修改代码前，先 `git fetch origin` 检查远端分支（如 `origin/main`）进展；若本地落后于远端，先及时 `git rebase` 对齐最新远端分支再开始编码，避免累积冲突。
2. **提交前必做校验、暂存卫生与隐私安全扫描**：改动完成后提交前，必须先通过 `npm run verify`（含 `typecheck` + `tsconfig.test.json` + `check:arch` 四合一架构护栏 + 全量单测）并逐文件审查 `git status` 与 `git diff`；严禁暂存原生构建产物（`modules/**/android/build/`、`modules/**/android/.gradle/`、`modules/**/ios/build/`、`/android`、`/ios`）、IDE 噪音（`.idea/`、`*.iml`、`*.xcuserstate`、`**/xcuserdata/`）、`.env*.local`、密钥/证书/Provisioning Profile、真实账号/密码/Token/`_sid`/`passphrase`/OTP、Apple `DEVELOPMENT_TEAM`、真实私有局域网 IP / NAS 域名 / QuickConnect ID、本机绝对路径（如 `/Users/<user>/...`）或个人住址精确 GPS 坐标；若无关改动（如 prebuild 改动的 `app.json` 字段）出现则排除，若新构建产物频繁未追踪则先加入 `.gitignore`。
3. **确认无隐私风险后第一时间 Push**：显式按文件 `git add`（禁止 `git add -A`）并完成中文语义化 commit；只要确认无隐私/敏感信息泄漏，**第一时间 `git push` 推送到远端**（多账号环境显式使用 `changzuozhen` GitHub 凭据），推送后核对 `origin/main...HEAD` 为 `0 0`。
4. **改完推送后及时打 Release 包安装更新到所有已连接真机**：凡涉及 App 端功能、界面或原生/业务逻辑的改动，在通过校验并完成 git push 后，主动检测电脑当前连接的**全部在线真机**（iOS 手机、iPad 平板及已连接的 Android 真机；若存在本机 gitignored 的 `.agents/rules/*.local.md` 或 `.cursor/rules/*.local.mdc` 设备偏好则按其授权目标执行，避免误装模拟器或未授权设备），及时构建最新离线 Release 包并逐台安装覆盖（同一平台的多个已连接 iOS 设备可复用同源码签名 universal `.app` 逐台安装，并在汇报中列明每台设备结果），构建后确认工作区干净且调试图标已恢复；若仅修改纯文档/规则，或真机暂未连接/锁屏不可达，则按需完成本机编译校验并提示连接后安装。
5. **排查真机截图或 Bug 时先拉取实时日志与状态快照**：在已连接真机上诊断用户截图、异常现象或性能问题时，先通过 `npm run tool -- diag pull`、`snapshot`（或 `tail`）拉取实时日志与状态快照（参见 `docs/floating-debug-bridge-design.md`），以真实 `routeKind`、错误码、事件时间线和快照字段为准再下结论，避免仅凭静态代码猜测。
6. **多会话与 `/swarm` 并行协作槽位规范**：完整机制见 `docs/multi-session-collab.md`。
   - **主工作区（Anchor）保持只读锚点**：常驻 clean `main`，仅用于只读调查、`aptool diag` 诊断与唯一真机 Release 打包，严禁在主仓直接编辑业务代码或充当 `/swarm` 合并草稿区。仓库受管 Git Hooks（`scripts/git-hooks/pre-commit` 与 `pre-push`，通过 `core.hooksPath` 挂载）会在 Anchor 直接 `commit` / `push` 时硬拦截并引导走 `aptool slot`。
   - **改动前先借隔离槽位**：凡需改动仓库文件或启动 `/swarm` 多代理，先跑 `npm run tool -- slot acquire --branch <type>/<topic> --intent "<简述>" --scope "<目录或文件>"` 从 `<repo>-worktrees/`（默认上限 **8 个**热槽 `slot-1..slot-8`）借用隔离槽位并核查重叠雷达。
   - **`/swarm` 单槽独占分片协议**：一个 `/swarm` 由 Coordinator 先借 **1 个**共享槽位，在每个 worker brief 中明确给出 `<slot-worktree-path>` 绝对路径与**零重叠的文件独占分片**；各 worker 严禁触碰主仓 Anchor、严禁私自二次 `slot acquire`、严禁并发编辑同一文件。
   - **完成后单线落主线并合并装真机**：全部 worker 完成后由单一收口角色在槽内跑 `npm run verify`、显式提交并经 `npm run tool -- slot land [--ship | --docs-only]` 完成隐私扫描、`land.lock` 保护下自动 `rebase origin/main` + 重跑 `npm run verify` + 单线 Fast-Forward 推 `main` 并立即归还 `IDLE` 槽位；涉及 App 改动经 `slot ship`（`release.lock` 合并搭车）在主仓一次构建安装到所有在线真机。
7. **文件体积红线与大文件微步编辑防 `65536` Output-Token 溢出规范**：
   - **新建文件硬上限**：任何新建源码文件（`src/`、`packages/aptool/src/`）硬上限 **`1,500` 行**；既有超限文件由 `scripts/check-arch-health.mjs` 行数棘轮锁定，只降不升。
   - **大文件（`>800` 行）微步拆解铁律**：必须遵循「**先 `write_file` 拆出 `<500` 行独立纯模型 / Hook / 子组件并通过 `tsc`，再用小步 `edit_file` 薄接线**」。
   - **单步输出预算**：单次 `edit_file` 的 `Target + Replacement` 严格控制在 **`≤ 150` 行**，单轮累计输出代码 **`≤ 250` 行**；严禁对 `>500` 行文件 `Overwrite` 全量重写，严禁把上千行原文塞进 `edit_file` 的 `Target`，严禁单回合内联吐出数百行代码，避免触发 `65536` output-token 编辑超时断链。
   - **每步校验**：每完成一个微步立即运行对应 `typecheck` / 单测，确认绿灯再推进下一步。
