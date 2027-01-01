# Expo HAS CHANGED

Read the exact versioned docs at https://docs.expo.dev/versions/v58.0.0/ before writing any code.

# Git 远端同步、隐私门禁与即时推送规范（AndyPhoneTool）

1. **改代码前必查远端并及时 Rebase**：每次在本仓修改代码前，先 `git fetch origin` 检查远端分支（如 `origin/main`）进展；若本地落后于远端，先及时 `git rebase` 对齐最新远端分支再开始编码，避免累积冲突。
2. **提交前必做校验与隐私安全扫描**：改动完成后提交前，必须先通过 `npm run verify` 并逐文件审查 `git status` 与 `git diff`；严禁将 `.env*.local`、真实账号/密码/Token/`_sid`/`passphrase`/OTP、Apple `DEVELOPMENT_TEAM`、真实私有局域网 IP / NAS 域名 / QuickConnect ID、本机绝对路径（如 `/Users/...`）或个人住址精确 GPS 坐标提交到公开仓库。
3. **确认无隐私风险后第一时间 Push**：显式按文件 `git add`（禁止 `git add -A`）并完成中文语义化 commit；只要确认无隐私/敏感信息泄漏，**第一时间 `git push` 推送到远端**（多账号环境显式使用 `changzuozhen` GitHub 凭据），推送后核对 `origin/main...HEAD` 为 `0 0`。
4. **改完推送后及时打 Release 包安装更新到所有已连接真机**：凡涉及 App 端功能、界面或原生/业务逻辑的改动，在通过校验并完成 git push 后，主动检测电脑当前连接的**全部在线真机**（iOS 手机、iPad 平板及已连接的 Android 真机；若存在本机 gitignored 的 `.agents/rules/*.local.md` 设备偏好则按其授权目标执行，避免误装模拟器或未授权设备），及时构建最新离线 Release 包并逐台安装覆盖（同一平台的多个已连接 iOS 设备可复用同源码签名 universal `.app` 逐台安装，并在汇报中列明每台设备结果），构建后确认工作区干净且调试图标已恢复；若仅修改纯文档/规则，或真机暂未连接/锁屏不可达，则按需完成本机编译校验并提示连接后安装。
5. **排查真机截图或 Bug 时先拉取实时日志与状态快照**：在已连接真机上诊断用户截图、异常现象或性能问题时，先通过 `npm run tool -- diag pull`、`snapshot`（或 `tail`）拉取实时日志与状态快照（参见 `docs/floating-debug-bridge-design.md`），以真实 `routeKind`、错误码、事件时间线和快照字段为准再下结论，避免仅凭静态代码猜测。
