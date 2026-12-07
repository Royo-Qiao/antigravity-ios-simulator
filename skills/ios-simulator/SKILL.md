---
name: ios-simulator
description: Open, stream, and interactively drive the iOS Simulator directly inside Antigravity's right-hand auxiliary sidebar pane. Use whenever the user asks to open the simulator in the sidebar ("在侧栏打开模拟器"), preview or test an iOS/iPadOS/SwiftUI app, inspect iOS accessibility UI elements, tap/swipe/type in an iOS app, or verify Xcode builds visually.
---

# Antigravity Sidebar iOS Simulator Skill

This plugin provides **both**:
1. **Interactive Sidebar Panel (`sidecar://ios-simulator/simulator/`)** — 60 FPS zero-copy `IOSurface` framebuffer stream in the right-hand Auxiliary Pane with shared human & AI touch control, `Option+Drag` two-finger pinch, trackpad scrolling, Chinese/Unicode input, live `os_log` console, one-click Xcode Build & Run, and a hoverable Accessibility UI Inspector.
2. **Native AI Control MCP (`ios-simulator`)** — tools (`ios_sim_*`) that drive the simulator directly via `CoreSimulator` / `SimulatorKit` (`IndigoHID`) without stealing the user's macOS mouse cursor, while animating live glowing AI touch ripples and swipe paths in the sidebar.

## Opening the Sidebar Panel

Whenever the user asks to open or view the iOS Simulator in the sidebar (or right after building and launching an iOS app), emit a clickable pill link using the `sidecar://` scheme:

```markdown
[iOS Simulator](sidecar://ios-simulator/simulator/)
```

> Only emit the `sidecar://` pill when the `ios-simulator` plugin and its sidecar are enabled. If the user hasn't enabled the plugin/sidecar yet, give them `[iOS Simulator](customization://ios-simulator)` so they can turn it on with one click.

## Recommended AI Closed-Loop Workflow

1. **Select & Boot**: Call `ios_sim_list_devices` / `ios_sim_select_device` to ensure the target iPhone or iPad simulator is booted and active in the sidebar.
2. **Build & Launch**: Build with `xcodebuild` (reusing `-derivedDataPath build/DerivedData`), install via `ios_sim_app_control` (`action: "install"`), and launch via `ios_sim_app_control` (`action: "launch"`).
3. **Inspect Before Tapping**: Prefer `ios_sim_describe_ui` + `ios_sim_tap` (by `label` or `identifier`) over blind coordinate guesses. Every tap and swipe you execute via `ios_sim_*` animates live in the user's sidebar panel.
4. **Visual Verification**: Call `ios_sim_screenshot` to capture an instant ~15ms zero-copy `IOSurface` snapshot and verify visual styling, layout, and dark/light mode (`ios_sim_app_control` with `action: "appearance"`).
