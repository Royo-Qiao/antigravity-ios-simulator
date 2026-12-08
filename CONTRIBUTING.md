# Contributing to Antigravity iOS Simulator

Contributions, bug reports, and feature requests are welcome!

## Development Setup

1. Clone the repository on an Apple Silicon Mac with Xcode installed:
   ```bash
   git clone https://github.com/Royo-Qiao/antigravity-ios-simulator.git
   cd antigravity-ios-simulator
   ```
2. Build the native Swift daemon (`agy-sim-helper`) from source and install into `~/.gemini/config/plugins/ios-simulator/`:
   ```bash
   ./install.sh --from-source
   ```
3. Run syntax and manifest checks before opening a Pull Request:
   ```bash
   node --check sidecars/simulator/main.mjs
   node --check sidecars/simulator/app.js
   node --check mcp/server.mjs
   ```

## Architecture Overview

- `native/`: Swift 6 daemon (`CoreSimulator` `IOSurface` framebuffer capture, `SimulatorKit` `IndigoHID` input injection, `AccessibilityPlatformTranslation` live AX tree).
- `sidecars/simulator/`: Antigravity Auxiliary Pane Web UI + Node.js stream multiplexer (`SidecarApp`).
- `mcp/server.mjs`: Zero-dependency stdio JSON-RPC 2.0 MCP server (`ios_sim_*` tools).
- `skills/ios-simulator/SKILL.md`: Progressive-disclosure agent instructions.

## License

By contributing, you agree that your contributions will be licensed under the [Apache License 2.0](./LICENSE). Retain upstream notices in [NOTICE](./NOTICE).
