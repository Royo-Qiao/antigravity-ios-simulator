# Antigravity iOS Simulator

**Interactive live iOS & iPadOS Simulator directly inside Google Antigravity's right-hand sidebar (Auxiliary Pane) — featuring a Zero-G Optical Workbench UI, authentic Apple `DeviceKit` hardware bezels, one-click Bug Video Recording & `⌘ + Drag` Spatial Lasso-to-Chat, 60 FPS zero-copy streaming, shared human & AI touch co-presence, one-click Xcode Build & Run, and a zero-dependency MCP Server.**

[![CI](https://github.com/Royo-Qiao/antigravity-ios-simulator/actions/workflows/ci.yml/badge.svg)](https://github.com/Royo-Qiao/antigravity-ios-simulator/actions/workflows/ci.yml)
[![Platform: macOS Apple Silicon](https://img.shields.io/badge/macOS-Apple%20Silicon-000000?logo=apple)](https://github.com/Royo-Qiao/antigravity-ios-simulator)
[![Antigravity Plugin](https://img.shields.io/badge/Google%20Antigravity-Sidecar%20%2B%20MCP-0A84FF)](https://github.com/Royo-Qiao/antigravity-ios-simulator)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-30D158)](./LICENSE)

> **中文简介**：为 **Google Antigravity** 打造的原生右侧栏可交互 **iOS / iPadOS 模拟器插件（Sidecar + MCP + Skill）**。独创 **Zero-G 光学工作台 UI**：原生 Apple `DeviceKit` 硬件边框与物理按键、**一键录制 60FPS H.264 Bug 视频 / 快门截图 / `⌘ + 拖拽` 空间套索直传主对话**（附带需求让 Agent 直接读视频/改代码）、形态自适应磁吸底栏（内联展开中文/Emoji/URL 输入）、AI 触控光谱波纹与空间轨迹记忆，以及一键编译运行 Xcode 工程。

---

## Preview

![Antigravity iOS Simulator Zero-G sidebar UI showing Horizon Capsule, authentic Apple DeviceKit hardware bezel, Morphing Magnetic Dock, and Spatial AI Lens X-Ray wireframes](./assets/preview.png)

---

## Why This Exists

Claude Desktop shipped an interactive iOS Simulator side pane, while Google Antigravity's plugin ecosystem had **no interactive iOS Simulator Sidecar**. This plugin brings a native-feeling, full closed-loop iOS/iPadOS development workflow directly into Antigravity's Auxiliary Pane.

| Feature | **Antigravity iOS Simulator** | Codex `serve-sim` | Claude Desktop iOS Pane |
| :--- | :---: | :---: | :---: |
| Live 60 FPS zero-copy `IOSurface` stream | ✅ `<20ms` first paint | ✅ | ✅ |
| Authentic Apple `DeviceKit` bezel + tactile edge buttons | ✅ + Pure Glass Slab toggle | ✅ | ❌ |
| Adaptive Dark & Light IDE theme (`Google Sans Flex`) | ✅ Syncs with Antigravity | ❌ Dark only | ✅ |
| **`⏺` Bug Video Recording → Main Chat** | ✅ H.264 MP4 staged to Chat | CLI only | ❌ |
| **`⌘ + Drag` Spatial Lasso → Cropped Image + AX to Chat** | ✅ Region crop + SwiftUI nodes | ❌ | ❌ |
| **Spatial AI Lens (Live SwiftUI X-Ray Blueprints)** | ✅ Click or Lasso → Send to Chat | Basic inspect | ❌ |
| Shared Human & AI co-presence + Ghost Breadcrumbs | ✅ Spectral aura + touch memory | ❌ | ✅ |
| Inline Morphing Dock (Chinese / CJK / Emoji / Deep Link) | ✅ Zero-popup inline morph | ❌ | ❌ |
| One-click workspace Xcode Build & Run (`▶`) | ✅ Spectral build ring | ❌ | Via prompt |
| Works over Remote Control / SSH (`plugin://` proxy) | ✅ | Browser URL | ❌ Local only |

---

## Quick Install (macOS Apple Silicon + Xcode)

Install the prebuilt release in one command:

```bash
curl -fsSL https://raw.githubusercontent.com/Royo-Qiao/antigravity-ios-simulator/main/install.sh | bash
```

Or clone and compile the native Swift daemon (`native/`) locally from source:

```bash
git clone https://github.com/Royo-Qiao/antigravity-ios-simulator.git
cd antigravity-ios-simulator
./install.sh --from-source
```

Antigravity automatically discovers plugins placed in `~/.gemini/config/plugins/ios-simulator/`. No restart required — just ask Antigravity:

> **"Open the iOS Simulator in the sidebar"** / **「在侧栏打开 iOS 模拟器」**

---

## Example: Closed-Loop AI UI Inspection & Tap

When Antigravity drives your app via the bundled `ios-simulator` MCP server, it reads the live SwiftUI/UIKit accessibility tree and taps elements by semantic `label` or `identifier` (while animating a live purple touch ripple in your sidebar):

```json
// 1. Agent calls ios_sim_describe_ui
{
  "device": "iPad Pro 11-inch (M5)",
  "screenPoints": { "width": 834, "height": 1210 },
  "orientation": 1,
  "elementCount": 24,
  "elements": [
    {
      "ref": 1,
      "role": "AXButton",
      "label": "General",
      "id": "com.apple.settings.general",
      "enabled": true,
      "frame": { "x": 18, "y": 296, "w": 268, "h": 44 }
    }
  ]
}
```

```json
// 2. Agent calls ios_sim_tap({ "label": "General" }) -> expected output:
"Tapped General at logical (152, 318)"
```

---

## Features

### 1. 60 FPS Zero-Copy Framebuffer Streaming
- Captures frames directly from `CoreSimulator`'s `com.apple.framebuffer.display` `IOSurface` via our native Swift daemon (`native/` → `agy-sim-helper`).
- **Instant `<20ms` first paint** even on completely static screens, with **0% idle CPU** when pixels don't change and zero-backlog frame coalescing when animating at 60 FPS.

### 2. Full Gesture, Trackpad, Keyboard & CJK Input
- **Tap, Drag, Long-Press, Edge Swipes**: Automatic bottom Home-indicator & top Notification/Control Center edge detection.
- **`Option + Drag`**: Two-finger pinch-to-zoom with dual mirrored finger indicators.
- **Trackpad Two-Finger Scroll**: Smoothly converted into natural touch scroll gestures.
- **Direct Mac Keyboard + `⌨` Chinese/Emoji Input Drawer**: Hardware USB HID key forwarding for ASCII + instant pasteboard injection for Chinese, Japanese, Korean, and Emoji.
- **Portrait & Landscape Auto-Fit**: Smooth 90° rotation with exact touch & accessibility coordinate projection for both iPhone and iPad.

### 3. Shared AI + Human Control (MCP Server)
Bundles a zero-dependency stdio MCP server (`ios-simulator`) with 9 tools:

| MCP Tool | Purpose |
| :--- | :--- |
| `ios_sim_list_devices` | List available iPhone/iPad simulators & active sidebar device |
| `ios_sim_select_device` | Boot (if needed) and switch the sidebar to a simulator by UDID or name |
| `ios_sim_describe_ui` | Read live SwiftUI/UIKit accessibility hierarchy (`role`, `label`, `id`, `frame`) or hit-test `(x, y)` |
| `ios_sim_tap` | Tap by accessibility `label`, `identifier`, or `(x, y)` (supports double-tap & long-press) |
| `ios_sim_swipe` | Directional (`up`/`down`/`left`/`right`) or custom-coordinate smooth swipe |
| `ios_sim_type_text` | Enter ASCII, Chinese/CJK, or Emoji into the focused field (with optional Return) |
| `ios_sim_press_button` | Press `home`, `app_switcher`, `lock`, `siri`, `side_button`, or rotate orientation |
| `ios_sim_screenshot` | Instant ~15ms zero-copy `IOSurface` snapshot returned inline as an image + file path |
| `ios_sim_app_control` | `launch`, `terminate`, `install`, `open_url`, `appearance` (`light`/`dark`), `logs` (`os_log`) |

### 4. Signature Zero-G Optical Workbench & Spatial AI Co-Pilot
- **The Horizon Capsule**: Unified top floating glass instrument combining device/runtime matrix switching, 1-click app launch/terminate, Apple `DeviceKit` Bezel vs. Pure Glass Slab toggle, and one-click Xcode workspace **Build & Run (`▶`)** with a 4-tone Antigravity spectral progress ring.
- **`⌘ + Drag` Spatial Lasso → Chat**: Hold `⌘` anytime (or activate the center **Spatial Lens Jewel `✦`**) and drag across any broken UI region on the live simulator — crops the upright Retina sub-image, extracts overlapping SwiftUI/UIKit accessibility nodes, and sends both directly into your Antigravity chat in one wordless gesture.
- **Bug Video Recording & Frame → Main Chat (`⏺` / `📸`)**: Click **Record** to capture hardware-accelerated H.264 `.mp4` screen video while reproducing an interaction bug; click again to finalize and stage the video (or full-frame snapshot) directly into your Antigravity main conversation composer so you can describe your fix and let the Agent inspect the video multimodal-natively.
- **The Morphing Magnetic Dock**: Symmetric 3-chamber glass dock (`Home · Rotate · Input  [ ✦ Spatial Lens ]  Record · Frame · Studio`) that **morphs inline** into either a Chinese/CJK/Emoji/Deep-Link input bar or a Capture-to-Chat prompt bar without covering the device display.
- **Studio Drawer & Live `os_log` HUD**: One-click `9:41` clean status bar override, live process-filtered `os_log` stream (`⌘L`), deep-link launcher (`⌘U`), and standalone `Simulator.app` window hider.

---

## Architecture & Security Transparency

[![M8ven Listed](https://img.shields.io/badge/M8ven-Listed-blue)](https://m8ven.ai/mcp/royo-qiao-antigravity-ios-simulator-wsftj9)

```mermaid
flowchart LR
  UI["Antigravity Auxiliary Pane<br/>(plugin:// Sidecar Web UI)"] <-->|"MJPEG 60 FPS + SSE + REST"| Sidecar["sidecars/simulator/main.mjs<br/>(SidecarApp + Multiplexer)"]
  MCP["mcp/server.mjs<br/>(9 ios_sim_* Tools)"] <-->|"127.0.0.1 Ephemeral Bridge<br/>(AI Ripples & Shared Session)"| Sidecar
  Sidecar <-->|"127.0.0.1 WebSocket + HTTP"| Helper["native/ -> agy-sim-helper<br/>(Inspectable Swift 6 Source)"]
  Helper -->|"IOSurface + IndigoHID + AXP"| Sim["macOS CoreSimulator<br/>(iPhone / iPad Simulator)"]
```

- **Local Files Written**: Installs exclusively into `~/.gemini/config/plugins/ios-simulator/`. Writes an ephemeral IPC discovery file at `$TMPDIR/agy-ios-sim-bridge.json` (cleaned up on exit) and saves user-requested screenshots under `<appDataDir>/brain/<conversation-id>/scratch/` or `$TMPDIR/agy-sim-shots/`. Does **not** modify `~/.gemini/config/config.json` or any Antigravity client files.
- **Network & Ports**: All helper, bridge, and Sidecar sockets bind strictly to loopback (`127.0.0.1`) on ephemeral ports; zero external network calls or telemetry.

---

## Requirements

- **macOS 14+** on **Apple Silicon** (`arm64`)
- **Xcode** with iOS Simulator runtimes installed (`xcrun simctl`)
- **Node.js 20+**
- **Google Antigravity** (Desktop App)

---

## Contributing & Feedback

Found a bug, Xcode runtime quirk, or have a feature idea on the roadmap? Please open an [Issue](https://github.com/Royo-Qiao/antigravity-ios-simulator/issues), start a discussion, or submit a Pull Request! See [CONTRIBUTING.md](./CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md) for local build instructions and guidelines.

---

## Credits & License

Licensed under the [Apache License 2.0](./LICENSE).  
The native Swift capture/HID/AX daemon (`native/`, compiled to `agy-sim-helper`) is derived from [cscoderr/simpod](https://github.com/cscoderr/simpod) (Apache-2.0) with enhancements for instant first-frame delivery, frame coalescing, stateless HTTP snapshot/input endpoints, and landscape accessibility projection. See [NOTICE](./NOTICE).
