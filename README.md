# Antigravity iOS Simulator

**Interactive live iOS & iPadOS Simulator directly inside Google Antigravity's right-hand sidebar (Auxiliary Pane) — with 60 FPS zero-copy streaming, shared human & AI touch control, live Accessibility UI Inspector, one-click Xcode Build & Run, and a zero-dependency MCP Server.**

[![CI](https://github.com/Royo-Qiao/antigravity-ios-simulator/actions/workflows/ci.yml/badge.svg)](https://github.com/Royo-Qiao/antigravity-ios-simulator/actions/workflows/ci.yml)
[![Platform: macOS Apple Silicon](https://img.shields.io/badge/macOS-Apple%20Silicon-000000?logo=apple)](https://github.com/Royo-Qiao/antigravity-ios-simulator)
[![Antigravity Plugin](https://img.shields.io/badge/Google%20Antigravity-Sidecar%20%2B%20MCP-0A84FF)](https://github.com/Royo-Qiao/antigravity-ios-simulator)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-30D158)](./LICENSE)

> **中文简介**：为 **Google Antigravity** 打造的原生右侧栏可交互 **iOS / iPadOS 模拟器插件（Sidecar + MCP + Skill）**。对标并超越 Claude Desktop 侧栏模拟器：60 FPS 零拷贝实时画面、人机共享操控 + AI 触控波纹可视化、实时 SwiftUI/UIKit 无障碍树检查器、一键增量编译运行 Xcode 工程、支持中文/Emoji 输入及远程会话访问。

---

## Preview

![Antigravity iOS Simulator sidebar showing live 60 FPS iPadOS Settings stream, purple AI touch ripple, and hoverable SwiftUI Accessibility UI Inspector](./assets/preview.png)

---

## Why This Exists

Claude Desktop shipped an interactive iOS Simulator side pane, while Google Antigravity's plugin ecosystem had **no interactive iOS Simulator Sidecar**. This plugin brings a native-feeling, full closed-loop iOS/iPadOS development workflow directly into Antigravity's Auxiliary Pane.

| Feature | **Antigravity iOS Simulator** | Claude Desktop iOS Pane | Standalone `Simulator.app` |
| :--- | :---: | :---: | :---: |
| Live 60 FPS interactive sidebar stream | ✅ Zero-copy `IOSurface` | ✅ | ❌ Separate window |
| Background `IndigoHID` input (never steals mouse) | ✅ | ✅ | ❌ Needs focus |
| Shared Human & AI control with live touch ripples | ✅ Glowing ripples & swipe arrows | ✅ | ❌ |
| Works over Remote Control / SSH sessions | ✅ Proxied via `plugin://` | ❌ Local only | ❌ |
| Live Accessibility UI Inspector (`🔍` + Send to AI) | ✅ Click any view → Ask AI | ❌ | ❌ |
| One-click workspace Xcode Build & Run (`▶ Run`) | ✅ Auto-detects scheme | Via prompt | Via Xcode |
| Chinese / CJK / Emoji input bar (`⌨`) | ✅ Built-in | ❌ | Manual paste |
| Live `os_log` console drawer (`›_`) | ✅ Filtered by process | ❌ | ❌ |
| Hide standalone `Simulator.app` window | ✅ One-click toggle | ✅ | ❌ |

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

### 4. Built-in Developer Tools
- **`🔍` Live UI Inspector**: Hover over any element to inspect its accessibility role, label, identifier, and frame — click **`💬 Send to AI`** to quote that exact element into your conversation.
- **`▶ Run` Workspace Build & Launch**: Reads Antigravity's active workspace (`window.sidecar.getWorkspaceUris()`), detects `.xcodeproj`/`.xcworkspace`, builds incrementally, installs, and launches.
- **`🚀 Apps` Quick Launcher**: Lists user-installed apps on the simulator for 1-click relaunch.
- **`📸` Screenshot → AI**, **`◐` Light/Dark Mode**, **`📶` 9:41 Clean Status Bar**, **`🔗` Deep Link Launcher**, **`›_` Live `os_log` Console**, and **`🙈` Hide `Simulator.app` Window**.

---

## Architecture & Security Transparency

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
