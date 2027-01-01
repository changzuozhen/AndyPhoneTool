#!/usr/bin/env bash
set -euo pipefail

# 模拟器审片台 UI 矩阵自动化视觉验证脚本（零仓库污染，严禁操作真机 UDID）。
# 默认目标：iPad Pro 11-inch (M5) 模拟器；可通过 --device 指定其他模拟器 UDID（如 iPhone 18 Pro）。

DEFAULT_DEVICE_UDID="5B98F4C5-A872-4B6A-941C-FF9BC0E17B82"
DEFAULT_OUT_DIR="/tmp/andyphonetool-ui-verify"
DEFAULT_BUNDLE_ID="com.changzuozhen.AndyPhoneTool.dev"

DEVICE_UDID="${DEFAULT_DEVICE_UDID}"
OUT_DIR="${DEFAULT_OUT_DIR}"
APP_PATH=""
BUNDLE_ID="${DEFAULT_BUNDLE_ID}"
SKIP_BUILD=0

usage() {
  cat <<'EOF'
用法:
  ./scripts/verify-ui-matrix.sh [选项]

选项:
  --device <UDID>       指定 iOS 模拟器 UDID（默认: iPad Pro 11-inch (M5)）
                        例如 iPhone 18 Pro: 6543A1B9-7497-4C8C-914C-2082BCCE9D53
  --app <path>          待安装的 simulator .app 路径（执行 xcrun simctl install）
  --out <dir>           截图输出目录（默认: /tmp/andyphonetool-ui-verify，严禁写入仓库）
  --bundle-id <id>      目标应用 Bundle ID（默认: com.changzuozhen.AndyPhoneTool.dev）
  --skip-build          跳过构建提示，直接使用已安装应用
  -h, --help            显示帮助信息
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --device)
      DEVICE_UDID="${2:-}"
      shift 2
      ;;
    --app)
      APP_PATH="${2:-}"
      shift 2
      ;;
    --out)
      OUT_DIR="${2:-}"
      shift 2
      ;;
    --bundle-id)
      BUNDLE_ID="${2:-}"
      shift 2
      ;;
    --skip-build)
      SKIP_BUILD=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "未知参数: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

# 硬安全门禁：严禁操作真机 UDID
if [[ "${DEVICE_UDID}" == 00008110-* || "${DEVICE_UDID}" == 00008027-* ]]; then
  echo "安全拦截: 禁止对真机 UDID (${DEVICE_UDID}) 执行自动化矩阵脚本！" >&2
  exit 1
fi

if [[ -z "${DEVICE_UDID}" ]]; then
  echo "错误: --device 不能为空" >&2
  exit 1
fi

# 防止截图误写入当前仓库目录
SCRIPT_REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
mkdir -p "${OUT_DIR}"
ABS_OUT_DIR="$(cd "${OUT_DIR}" && pwd)"
if [[ "${ABS_OUT_DIR}" == "${SCRIPT_REPO_ROOT}"* ]]; then
  echo "安全拦截: 输出目录 (${ABS_OUT_DIR}) 不得位于仓库内部，请使用 /tmp/... 等临时目录。" >&2
  exit 1
fi

if ! command -v xcrun >/dev/null 2>&1; then
  echo "错误: 未找到 xcrun，请在 macOS Xcode 环境下运行。" >&2
  exit 1
fi

# 检查目标模拟器是否存在于 simctl 列表
if ! xcrun simctl list devices | grep -q "${DEVICE_UDID}"; then
  echo "错误: 未在 xcrun simctl list devices 中找到模拟器 UDID: ${DEVICE_UDID}" >&2
  exit 1
fi

echo "==> 启动/检查目标模拟器: ${DEVICE_UDID}"
xcrun simctl boot "${DEVICE_UDID}" >/dev/null 2>&1 || true
xcrun simctl bootstatus "${DEVICE_UDID}" -b

if [[ -n "${APP_PATH}" ]]; then
  if [[ ! -d "${APP_PATH}" ]]; then
    echo "错误: --app 路径不存在或不是目录: ${APP_PATH}" >&2
    exit 1
  fi
  echo "==> 安装 simulator .app: ${APP_PATH}"
  xcrun simctl install "${DEVICE_UDID}" "${APP_PATH}"
else
  if [[ "${SKIP_BUILD}" -eq 0 ]]; then
    echo "提示: 未传入 --app，将尝试直接拉起已安装的 ${BUNDLE_ID}（如需重装请先构建 simulator .app 并传入 --app <path>）。"
  fi
fi

echo "==> 拉起应用: ${BUNDLE_ID}"
if ! xcrun simctl launch "${DEVICE_UDID}" "${BUNDLE_ID}" >/dev/null 2>&1; then
  echo "警告: 无法直接拉起 ${BUNDLE_ID}，请确认模拟器已安装该包或传入 --app <path>。" >&2
fi
sleep 2

APP_DATA_CONTAINER=""
for _ in $(seq 1 15); do
  APP_DATA_CONTAINER="$(xcrun simctl get_app_container "${DEVICE_UDID}" "${BUNDLE_ID}" data 2>/dev/null || true)"
  if [[ -n "${APP_DATA_CONTAINER}" && -d "${APP_DATA_CONTAINER}" ]]; then
    break
  fi
  sleep 0.3
done

if [[ -z "${APP_DATA_CONTAINER}" || ! -d "${APP_DATA_CONTAINER}" ]]; then
  echo "错误: 无法获取模拟器应用数据目录 (${BUNDLE_ID})" >&2
  exit 1
fi

APP_LOGS_DIR="${APP_DATA_CONTAINER}/Library/Caches/app-logs"
mkdir -p "${APP_LOGS_DIR}"

CMD_SEQ=0
# 通过模拟器沙盒 Library/Caches/app-logs/cmd-request.json 信箱投递控制指令（零 simctl openurl，避免 iPadOS 27 系统弹窗）
open_debug_action() {
  local action="$1"
  local args_json="{}"
  if [[ $# -ge 2 && -n "${2}" ]]; then
    args_json="$2"
  fi
  CMD_SEQ=$((CMD_SEQ + 1))
  local req_id="matrix-$(date +%s)-${CMD_SEQ}"
  local req_tmp="${APP_LOGS_DIR}/.cmd-request.json.tmp.$$"
  local req_file="${APP_LOGS_DIR}/cmd-request.json"
  local res_file="${APP_LOGS_DIR}/cmd-result.json"
  echo "  -> mailbox: ${action} ${args_json}"
  python3 - "$req_id" "$action" "$args_json" "$req_tmp" <<'PY'
import json, sys, datetime
req_id, action, raw_args, out_path = sys.argv[1:5]
args = json.loads(raw_args) if raw_args else {}
payload = {
    "id": req_id,
    "action": action,
    "args": args,
    "createdAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
}
with open(out_path, "w", encoding="utf-8") as f:
    json.dump(payload, f, ensure_ascii=False, indent=2)
PY
  mv -f "${req_tmp}" "${req_file}"

  local matched=0
  for _ in $(seq 1 50); do
    if [[ -f "${res_file}" ]]; then
      if python3 - "$res_file" "$req_id" <<'PY'
import json, sys
try:
    with open(sys.argv[1], "r", encoding="utf-8") as f:
        data = json.load(f)
    sys.exit(0 if data.get("id") == sys.argv[2] else 1)
except Exception:
    sys.exit(1)
PY
      then
        matched=1
        break
      fi
    fi
    sleep 0.1
  done

  if [[ "${matched}" -ne 1 ]]; then
    echo "     警告: 等待 cmd-result.json 超时 (${action})，继续后续步骤。" >&2
  fi
}

# 容错尝试旋转 Simulator 窗口方向（无辅助功能权限时仅提示，不中断）
rotate_simulator() {
  local direction="$1" # left | right
  if ! command -v osascript >/dev/null 2>&1; then
    echo "  -> 跳过旋转 (${direction})：未检测到 osascript"
    return 0
  fi
  local key_code="123" # Left arrow
  if [[ "${direction}" == "right" ]]; then
    key_code="124" # Right arrow
  fi
  open -a Simulator >/dev/null 2>&1 || true
  osascript >/dev/null 2>&1 <<OSA || echo "  -> 提示: Simulator 旋转 (${direction}) 未生效（可检查辅助功能权限），已继续截图。"
tell application "Simulator" to activate
delay 0.3
tell application "System Events"
  key code ${key_code} using {command down}
end tell
OSA
  sleep 1
}

CAPTURED=()
capture_shot() {
  local name="$1"
  local wait_sec="${2:-1.2}"
  sleep "${wait_sec}"
  local out_file="${ABS_OUT_DIR}/${name}"
  echo "  -> screenshot: ${out_file}"
  xcrun simctl io "${DEVICE_UDID}" screenshot "${out_file}"
  CAPTURED+=("${out_file}")
}

echo "==> 进入审片台演示沙盒"
open_debug_action "nav.goto" '{"path":"/tools/photo-cull"}'
sleep 1.2
open_debug_action "photo_cull.enter_demo" '{"assetIndex":0}'
sleep 1.0

echo "==> 采集 UI 矩阵截图"
# 01: 均衡模式 · 横屏
rotate_simulator "left"
open_debug_action "photo_cull.set_display" '{"presetId":"balanced","imageFit":"contain","showZoomMinimap":false}'
open_debug_action "photo_cull.set_inspect" '{"mode":"reset"}'
capture_shot "01-balanced-landscape.png" 1.2

# 02: 均衡模式 · 竖屏
rotate_simulator "right"
open_debug_action "photo_cull.set_display" '{"presetId":"balanced","imageFit":"contain","showZoomMinimap":false}'
capture_shot "02-balanced-portrait.png" 1.2

# 03: 专业全显（默认已升级为自适应悬浮 + Liquid Glass）
open_debug_action "photo_cull.set_display" '{"presetId":"professional"}'
capture_shot "03-professional-floating.png" 1.0

# 04: 传统停靠分栏（docked）
open_debug_action "photo_cull.set_display" '{"presetId":"balanced","hudChromeMode":"docked","imageFit":"contain"}'
capture_shot "04-docked-legacy.png" 1.0

# 05: Cover 填充 + 定位小地图
open_debug_action "photo_cull.set_display" '{"presetId":"balanced","imageFit":"cover","showZoomMinimap":true}'
capture_shot "05-cover-minimap.png" 1.0

# 06: 单人脸巡检（demo-std-2x3, assetIndex=8）
open_debug_action "photo_cull.enter_demo" '{"assetIndex":8}'
open_debug_action "photo_cull.set_display" '{"presetId":"balanced","imageFit":"contain","showZoomMinimap":true}'
open_debug_action "photo_cull.set_inspect" '{"mode":"face","faceIndex":0}'
capture_shot "06-single-face-inspect.png" 1.2

# 07: 多人脸合照巡检（demo-group-1, assetIndex=3）
open_debug_action "photo_cull.enter_demo" '{"assetIndex":3}'
open_debug_action "photo_cull.set_display" '{"presetId":"balanced","imageFit":"contain","showZoomMinimap":true}'
open_debug_action "photo_cull.set_inspect" '{"mode":"face","faceIndex":0}'
capture_shot "07-multi-face-inspect.png" 1.2

echo ""
echo "==> 已生成全部 UI 矩阵截图（${#CAPTURED[@]} 张）："
for path in "${CAPTURED[@]}"; do
  echo "  ${path}"
done
