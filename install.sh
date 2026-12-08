#!/usr/bin/env bash
set -euo pipefail

REPO="Royo-Qiao/antigravity-ios-simulator"
VERSION="${AGY_IOS_SIM_VERSION:-v1.0.0}"
TARGET_DIR="${HOME}/.gemini/config/plugins/ios-simulator"
FROM_SOURCE=0
for arg in "$@"; do
  [[ "$arg" == "--from-source" ]] && FROM_SOURCE=1
done

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "Error: antigravity-ios-simulator requires macOS with Xcode & iOS Simulator." >&2
  exit 1
fi

NODE_BIN="$(command -v node || true)"
if [[ -z "$NODE_BIN" ]]; then
  for p in /opt/homebrew/bin/node /usr/local/bin/node; do
    [[ -x "$p" ]] && NODE_BIN="$p" && break
  done
fi
if [[ -z "$NODE_BIN" ]]; then
  echo "Error: Node.js (>= 20) is required. Install with: brew install node" >&2
  exit 1
fi

echo "==> Installing Antigravity iOS Simulator plugin to ${TARGET_DIR}..."
mkdir -p "${TARGET_DIR}/bin" "${TARGET_DIR}/assets" "${TARGET_DIR}/sidecars/simulator" "${TARGET_DIR}/mcp" "${TARGET_DIR}/skills/ios-simulator"

SCRIPT_DIR=""
if [[ -n "${BASH_SOURCE[0]:-}" && -f "${BASH_SOURCE[0]}" ]]; then
  SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
fi

if [[ -n "$SCRIPT_DIR" && -f "${SCRIPT_DIR}/plugin.json" ]]; then
  SRC_DIR="$SCRIPT_DIR"
else
  TMP_DIR="$(mktemp -d)"
  trap 'rm -rf "$TMP_DIR"' EXIT
  echo "==> Downloading plugin files from GitHub (${REPO})..."
  curl -fsSL "https://github.com/${REPO}/archive/refs/heads/main.tar.gz" | tar -xz -C "$TMP_DIR"
  SRC_DIR="$(find "$TMP_DIR" -maxdepth 1 -mindepth 1 -type d | head -n 1)"
fi

cp "${SRC_DIR}/plugin.json" "${TARGET_DIR}/plugin.json"
cp "${SRC_DIR}/README.md" "${TARGET_DIR}/README.md"
cp "${SRC_DIR}/LICENSE" "${TARGET_DIR}/LICENSE"
cp "${SRC_DIR}/NOTICE" "${TARGET_DIR}/NOTICE"
cp "${SRC_DIR}/assets/logo.svg" "${TARGET_DIR}/assets/logo.svg"
cp "${SRC_DIR}/sidecars/simulator/"* "${TARGET_DIR}/sidecars/simulator/"
cp "${SRC_DIR}/mcp/server.mjs" "${TARGET_DIR}/mcp/server.mjs"
cp "${SRC_DIR}/skills/ios-simulator/SKILL.md" "${TARGET_DIR}/skills/ios-simulator/SKILL.md"
chmod +x "${TARGET_DIR}/mcp/server.mjs"

# Generate portable mcp_config.json using the local Node.js & HOME path
cat > "${TARGET_DIR}/mcp_config.json" <<EOF
{
  "mcpServers": {
    "ios-simulator": {
      "command": "${NODE_BIN}",
      "args": [
        "${TARGET_DIR}/mcp/server.mjs"
      ]
    }
  }
}
EOF

# Build from local Swift source (--from-source) or download prebuilt Apple Silicon release binary
if [[ "$FROM_SOURCE" == "1" ]]; then
  echo "==> Building native Swift helper (agy-sim-helper) from source..."
  (cd "${SRC_DIR}/native" && swift build -c release)
  cp "${SRC_DIR}/native/.build/release/agy-sim-helper" "${TARGET_DIR}/bin/agy-sim-helper"
  chmod +x "${TARGET_DIR}/bin/agy-sim-helper"
  codesign --force --sign - "${TARGET_DIR}/bin/agy-sim-helper" >/dev/null 2>&1 || true
else
  HELPER_TAR_URL="https://github.com/${REPO}/releases/download/${VERSION}/agy-sim-helper-darwin-arm64.tar.gz"
  echo "==> Downloading native helper (${VERSION})..."
  if curl -fsSL "$HELPER_TAR_URL" | tar -xz -C "${TARGET_DIR}/bin"; then
    chmod +x "${TARGET_DIR}/bin/agy-sim-helper"
    xattr -dr com.apple.quarantine "${TARGET_DIR}/bin/agy-sim-helper" 2>/dev/null || true
    codesign --force --sign - "${TARGET_DIR}/bin/agy-sim-helper" >/dev/null 2>&1 || true
  else
    echo "==> Release download unavailable; falling back to building from Swift source..."
    (cd "${SRC_DIR}/native" && swift build -c release)
    cp "${SRC_DIR}/native/.build/release/agy-sim-helper" "${TARGET_DIR}/bin/agy-sim-helper"
    chmod +x "${TARGET_DIR}/bin/agy-sim-helper"
    codesign --force --sign - "${TARGET_DIR}/bin/agy-sim-helper" >/dev/null 2>&1 || true
  fi
fi

echo ""
echo "✅ Installed Antigravity iOS Simulator plugin!"
echo "   Location : ${TARGET_DIR}"
echo "   Node.js  : ${NODE_BIN}"
echo "   Next step: Open Antigravity and ask: \"Open the iOS Simulator in the sidebar\""
echo "              (or toggle it in Customizations > Plugins > iOS Simulator)."
