# Expo HAS CHANGED

Read the exact versioned docs at https://docs.expo.dev/versions/v58.0.0/ before writing any code.

# Git 远端同步、隐私门禁与即时推送规范（AndyPhoneTool）

1. **改代码前必查远端并及时 Rebase**：每次在本仓修改代码前，先 `git fetch origin` 检查远端分支（如 `origin/main`）进展；若本地落后于远端，先及时 `git rebase` 对齐最新远端分支再开始编码，避免累积冲突。
2. **提交前必做校验与隐私安全扫描**：改动完成后提交前，必须先通过 `npm run verify` 并逐文件审查 `git status` 与 `git diff`；严禁将 `.env*.local`、真实账号/密码/Token/`_sid`/`passphrase`/OTP、Apple `DEVELOPMENT_TEAM`、真实私有局域网 IP / NAS 域名 / QuickConnect ID、本机绝对路径（如 `/Users/...`）或个人住址精确 GPS 坐标提交到公开仓库。
3. **确认无隐私风险后第一时间 Push**：显式按文件 `git add`（禁止 `git add -A`）并完成中文语义化 commit；只要确认无隐私/敏感信息泄漏，**第一时间 `git push` 推送到远端**（多账号环境显式使用 `changzuozhen` GitHub 凭据），推送后核对 `origin/main...HEAD` 为 `0 0`。
