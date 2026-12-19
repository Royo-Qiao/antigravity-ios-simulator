#!/usr/bin/env node
/**
 * Zero-dependency MCP Server (stdio JSON-RPC 2.0) for Antigravity iOS Simulator Plugin.
 * Bridges to the running Sidecar (`/tmp/agy-ios-sim-bridge.json`) when open so every AI
 * tap, swipe, and keystroke animates live in the Antigravity sidebar, and falls back
 * seamlessly to its own `agy-sim-helper` daemon when the sidebar is closed.
 */

import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const __dirname = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = resolve(__dirname, '..');
const HELPER_BIN = join(PLUGIN_ROOT, 'bin', 'agy-sim-helper');
const BRIDGE_FILE = join(tmpdir(), 'agy-ios-sim-bridge.json');
const XCRUN = '/usr/bin/xcrun';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Fallback standalone helper sessions if sidecar isn't currently running
const localHelpers = new Map(); // udid -> { port, proc }
let fallbackActiveUdid = null;

function findFreePort() {
  return new Promise((res, rej) => {
    const s = createNetServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => res(port));
    });
    s.on('error', rej);
  });
}

async function getSidecarBridge() {
  if (!existsSync(BRIDGE_FILE)) return null;
  try {
    const info = JSON.parse(readFileSync(BRIDGE_FILE, 'utf-8'));
    const r = await fetch(`http://127.0.0.1:${info.port}/status`, { signal: AbortSignal.timeout(600) });
    if (r.ok) {
      const st = await r.json();
      return { port: info.port, activeUdid: st.activeUdid, orientation: st.orientation || 1 };
    }
  } catch {}
  return null;
}

async function notifySidebar(bridge, payload) {
  if (!bridge) return;
  try {
    await fetch(`http://127.0.0.1:${bridge.port}/ai-event`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  } catch {}
}

async function listDevices() {
  const [{ stdout: devOut }, { stdout: rtOut }] = await Promise.all([
    execFileAsync(XCRUN, ['simctl', 'list', 'devices', 'available', '-j'], { maxBuffer: 8 << 20 }),
    execFileAsync(XCRUN, ['simctl', 'list', 'runtimes', '-j'], { maxBuffer: 4 << 20 }).catch(() => ({ stdout: '{}' })),
  ]);
  const devJson = JSON.parse(devOut || '{}');
  const rtJson = JSON.parse(rtOut || '{}');
  const rtMap = new Map((rtJson.runtimes || []).map((r) => [r.identifier, r.name || r.version]));

  const out = [];
  for (const [rtId, list] of Object.entries(devJson.devices || {})) {
    const runtime = rtMap.get(rtId) || rtId.replace(/^.*SimRuntime\./, '').replace(/-/g, ' ');
    if (/watchOS|tvOS|visionOS/i.test(runtime)) continue;
    for (const d of list || []) {
      if (d.isAvailable === false) continue;
      out.push({ udid: d.udid, name: d.name, state: d.state, runtime });
    }
  }
  out.sort((a, b) => (a.state === 'Booted' ? 0 : 1) - (b.state === 'Booted' ? 0 : 1));
  return out;
}

async function resolveUdid(requested) {
  const bridge = await getSidecarBridge();
  const devs = await listDevices();
  if (requested) {
    const exact = devs.find((d) => d.udid.toLowerCase() === requested.toLowerCase());
    if (exact) return { udid: exact.udid, device: exact, bridge };
    const byName = devs.find((d) => d.name.toLowerCase().includes(requested.toLowerCase()));
    if (byName) return { udid: byName.udid, device: byName, bridge };
    throw new Error(`No simulator matching "${requested}"`);
  }
  const preferred = bridge?.activeUdid || fallbackActiveUdid;
  if (preferred) {
    const match = devs.find((d) => d.udid === preferred);
    if (match) return { udid: match.udid, device: match, bridge };
  }
  const booted = devs.find((d) => d.state === 'Booted');
  if (booted) return { udid: booted.udid, device: booted, bridge };
  if (devs[0]) return { udid: devs[0].udid, device: devs[0], bridge };
  throw new Error('No available iOS simulators found');
}

async function ensureHelper(udid) {
  const devs = await listDevices();
  const dev = devs.find((d) => d.udid === udid);
  if (dev && dev.state !== 'Booted') {
    await execFileAsync(XCRUN, ['simctl', 'boot', udid]).catch(() => {});
    await sleep(800);
  }
  const bridge = await getSidecarBridge();
  if (bridge) {
    try {
      const r = await fetch(`http://127.0.0.1:${bridge.port}/helper-session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ udid }),
      });
      if (r.ok) {
        const j = await r.json();
        if (j.helperPort) return { port: j.helperPort, bridge, orientation: j.orientation || 1 };
      }
    } catch {}
  }

  let local = localHelpers.get(udid);
  if (local) {
    try {
      const r = await fetch(`http://127.0.0.1:${local.port}/ping`);
      if (r.ok) return { port: local.port, bridge, orientation: 1 };
    } catch {
      localHelpers.delete(udid);
    }
  }

  const port = await findFreePort();
  const proc = spawn(HELPER_BIN, [udid, '--host', '127.0.0.1', '--port', String(port)], {
    stdio: ['ignore', 'ignore', 'ignore'],
  });
  for (let i = 0; i < 35; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/ping`);
      if (r.ok) {
        localHelpers.set(udid, { port, proc });
        return { port, bridge, orientation: 1 };
      }
    } catch {}
    await sleep(80);
  }
  try { proc.kill('SIGTERM'); } catch {}
  throw new Error(`Failed to start agy-sim-helper for ${udid}`);
}

// Convert logical point (x, y) in active rootFrame to physical normalized (0..1, 0..1)
function logicalPointToPhysical(x, y, rootW, rootH, orientation) {
  const nx = Math.max(0, Math.min(1, x / rootW));
  const ny = Math.max(0, Math.min(1, y / rootH));
  if (orientation === 4) return { x: ny, y: 1 - nx };       // landscapeLeft
  if (orientation === 3) return { x: 1 - ny, y: nx };       // landscapeRight
  if (orientation === 2) return { x: 1 - nx, y: 1 - ny };   // upsideDown
  return { x: nx, y: ny };                                  // portrait
}

async function fetchAxWithMeta(helperPort, fallbackOrientation = 1) {
  const r = await fetch(`http://127.0.0.1:${helperPort}/ax.json`);
  if (!r.ok) throw new Error(`Accessibility fetch failed (${r.status})`);
  const tree = await r.json();
  const rootFrame = tree?.[0]?.frame || { width: 820, height: 1180 };
  let orientation = fallbackOrientation;
  if (rootFrame.width > rootFrame.height && (orientation === 1 || orientation === 2)) orientation = 4;
  if (rootFrame.width < rootFrame.height && (orientation === 3 || orientation === 4)) orientation = 1;
  return { tree, rootFrame, orientation };
}

function compactAxList(nodes, list = []) {
  for (const n of nodes || []) {
    const hasIdentity = n.label || n.title || n.identifier || n.value || /Button|TextField|Switch|Slider|Link|Cell|Tab/i.test(n.role || '');
    if (hasIdentity && n.frame && n.frame.width > 1 && n.frame.height > 1 && n.role !== 'AXApplication') {
      list.push({
        ref: list.length + 1,
        role: n.role,
        label: n.label || n.title || null,
        id: n.identifier || null,
        value: n.value || null,
        enabled: n.enabled !== false,
        frame: {
          x: Math.round(n.frame.x),
          y: Math.round(n.frame.y),
          w: Math.round(n.frame.width),
          h: Math.round(n.frame.height),
        },
      });
    }
    if (Array.isArray(n.children)) compactAxList(n.children, list);
  }
  return list;
}

async function postHID(port, type, data) {
  const r = await fetch(`http://127.0.0.1:${port}/input`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type, data }),
  });
  if (!r.ok) throw new Error(await r.text());
}

// ---------------------------------------------------------------------------
// MCP Tool Definitions
// ---------------------------------------------------------------------------
const TOOLS = [
  {
    name: 'ios_sim_list_devices',
    description: 'List available iPhone and iPad simulators on this Mac (Booted devices first) and show which simulator is active in the Antigravity sidebar.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'ios_sim_select_device',
    description: 'Boot (if needed) and select an iOS simulator by UDID or device name substring, automatically switching the Antigravity sidebar iOS Simulator view to it.',
    inputSchema: {
      type: 'object',
      properties: {
        device: { type: 'string', description: 'Simulator UDID or name substring (e.g. "Ink Familiar" or "iPad Air")' },
      },
      required: ['device'],
    },
  },
  {
    name: 'ios_sim_describe_ui',
    description: 'Read the live accessibility UI hierarchy of the running iOS Simulator app (roles, labels, identifiers, values, and logical point frames), or hit-test a specific (x, y) point.',
    inputSchema: {
      type: 'object',
      properties: {
        device: { type: 'string', description: 'Optional UDID or name; defaults to active sidebar simulator.' },
        x: { type: 'number', description: 'Optional logical X point for single-element hit test.' },
        y: { type: 'number', description: 'Optional logical Y point for single-element hit test.' },
      },
    },
  },
  {
    name: 'ios_sim_tap',
    description: 'Tap an element on the iOS Simulator by accessibility label, accessibilityIdentifier, or logical (x, y) coordinates. Supports double-tap and long-press, and animates a live AI touch ripple in the sidebar.',
    inputSchema: {
      type: 'object',
      properties: {
        device: { type: 'string' },
        label: { type: 'string', description: 'Exact or substring match on element accessibility label/title.' },
        identifier: { type: 'string', description: 'Accessibility identifier to tap.' },
        x: { type: 'number', description: 'Logical X coordinate in points (if not tapping by label/identifier).' },
        y: { type: 'number', description: 'Logical Y coordinate in points (if not tapping by label/identifier).' },
        count: { type: 'number', description: 'Number of taps (1 = single tap, 2 = double tap). Default 1.' },
        holdSeconds: { type: 'number', description: 'Optional hold duration in seconds for long-press.' },
      },
    },
  },
  {
    name: 'ios_sim_swipe',
    description: 'Perform a smooth touch swipe or drag on the iOS Simulator between two logical points or using a directional preset (up/down/left/right). Animates the swipe path live in the sidebar.',
    inputSchema: {
      type: 'object',
      properties: {
        device: { type: 'string' },
        direction: { type: 'string', enum: ['up', 'down', 'left', 'right'], description: 'Preset scroll direction (e.g. "up" scrolls content down).' },
        startX: { type: 'number' },
        startY: { type: 'number' },
        endX: { type: 'number' },
        endY: { type: 'number' },
        durationMs: { type: 'number', description: 'Swipe duration in ms (default 260).' },
      },
    },
  },
  {
    name: 'ios_sim_type_text',
    description: 'Type ASCII, Chinese/CJK, Emoji, or multi-line text into the currently focused text field on the iOS Simulator.',
    inputSchema: {
      type: 'object',
      properties: {
        device: { type: 'string' },
        text: { type: 'string', description: 'Text to enter into the focused field.' },
        pressEnter: { type: 'boolean', description: 'Press Return/Enter after typing.' },
      },
      required: ['text'],
    },
  },
  {
    name: 'ios_sim_press_button',
    description: 'Press a hardware button (home, app_switcher, lock, siri, side_button) or rotate the simulator orientation (portrait, landscape_left, landscape_right, upside_down).',
    inputSchema: {
      type: 'object',
      properties: {
        device: { type: 'string' },
        button: { type: 'string', enum: ['home', 'app_switcher', 'lock', 'siri', 'side_button'] },
        orientation: { type: 'string', enum: ['portrait', 'landscape_left', 'landscape_right', 'upside_down'] },
      },
    },
  },
  {
    name: 'ios_sim_screenshot',
    description: 'Capture an instant zero-copy framebuffer screenshot of the iOS Simulator, save it to disk, and return the image visually.',
    inputSchema: {
      type: 'object',
      properties: {
        device: { type: 'string' },
        outputPath: { type: 'string', description: 'Optional absolute file path (.jpg) to save the screenshot.' },
        maxDim: { type: 'number', description: 'Optional max pixel dimension (default 1400; 0 for full native resolution).' },
      },
    },
  },
  {
    name: 'ios_sim_app_control',
    description: 'Launch, terminate, or install an app, open a deep-link URL, toggle light/dark appearance, or read recent os_log output from the iOS Simulator.',
    inputSchema: {
      type: 'object',
      properties: {
        device: { type: 'string' },
        action: { type: 'string', enum: ['launch', 'terminate', 'install', 'open_url', 'appearance', 'logs'], required: true },
        bundleId: { type: 'string', description: 'App bundle ID for launch/terminate (e.g. com.apple.Preferences).' },
        appPath: { type: 'string', description: 'Path to .app bundle for install.' },
        url: { type: 'string', description: 'URL or custom scheme for open_url.' },
        appearance: { type: 'string', enum: ['light', 'dark'] },
        processFilter: { type: 'string', description: 'Optional process name filter when action="logs".' },
      },
      required: ['action'],
    },
  },
];

// ---------------------------------------------------------------------------
// Tool Execution
// ---------------------------------------------------------------------------
async function callTool(name, args = {}) {
  if (name === 'ios_sim_list_devices') {
    const [devices, bridge] = await Promise.all([listDevices(), getSidecarBridge()]);
    return {
      content: [{
        type: 'text',
        text: JSON.stringify({
          sidebarConnected: Boolean(bridge),
          activeSidebarUdid: bridge?.activeUdid || fallbackActiveUdid,
          devices,
        }, null, 2),
      }],
    };
  }

  if (name === 'ios_sim_select_device') {
    const { udid, device, bridge } = await resolveUdid(args.device);
    fallbackActiveUdid = udid;
    await ensureHelper(udid);
    await notifySidebar(bridge, { udid, kind: 'select', label: `AI attached ${device.name}` });
    return {
      content: [{ type: 'text', text: `Selected and booted ${device.name} (${udid}, ${device.runtime})` }],
    };
  }

  if (name === 'ios_sim_describe_ui') {
    const { udid, device } = await resolveUdid(args.device);
    const { port, orientation } = await ensureHelper(udid);
    if (typeof args.x === 'number' && typeof args.y === 'number') {
      const r = await fetch(`http://127.0.0.1:${port}/ax.json?x=${args.x}&y=${args.y}`);
      return { content: [{ type: 'text', text: await r.text() }] };
    }
    const { tree, rootFrame, orientation: detOrient } = await fetchAxWithMeta(port, orientation);
    const elements = compactAxList(tree);
    return {
      content: [{
        type: 'text',
        text: JSON.stringify({
          device: device.name,
          udid,
          screenPoints: { width: Math.round(rootFrame.width), height: Math.round(rootFrame.height) },
          orientation: detOrient,
          elementCount: elements.length,
          elements,
        }, null, 2),
      }],
    };
  }

  if (name === 'ios_sim_tap') {
    const { udid } = await resolveUdid(args.device);
    const { port, bridge, orientation } = await ensureHelper(udid);
    const { tree, rootFrame, orientation: detOrient } = await fetchAxWithMeta(port, orientation);

    let targetX = args.x;
    let targetY = args.y;
    let desc = '';

    if (args.identifier || args.label) {
      const elements = compactAxList(tree);
      const match = elements.find((e) =>
        (args.identifier && e.id === args.identifier) ||
        (args.label && e.label && (e.label === args.label || e.label.toLowerCase().includes(args.label.toLowerCase())))
      );
      if (!match) {
        throw new Error(`Element not found on screen (${args.identifier || args.label}). Call ios_sim_describe_ui to inspect visible elements.`);
      }
      targetX = match.frame.x + match.frame.w / 2;
      targetY = match.frame.y + match.frame.h / 2;
      desc = match.label || match.id || match.role;
    } else if (typeof targetX !== 'number' || typeof targetY !== 'number') {
      throw new Error('Provide either label, identifier, or numeric x and y coordinates.');
    } else {
      desc = `(${Math.round(targetX)}, ${Math.round(targetY)})`;
    }

    const phys = logicalPointToPhysical(targetX, targetY, rootFrame.width, rootFrame.height, detOrient);
    const taps = Math.max(1, Math.min(3, Number(args.count) || 1));
    const holdMs = Math.max(25, Math.round((Number(args.holdSeconds) || 0.03) * 1000));

    await notifySidebar(bridge, { udid, kind: 'tap', x: phys.x, y: phys.y, label: `AI tapped ${desc}` });

    for (let i = 0; i < taps; i++) {
      await postHID(port, 'touch', { phase: 'begin', x: phys.x, y: phys.y });
      await sleep(holdMs);
      await postHID(port, 'touch', { phase: 'end', x: phys.x, y: phys.y });
      if (i + 1 < taps) await sleep(90);
    }

    return {
      content: [{ type: 'text', text: `Tapped ${desc} at logical (${Math.round(targetX)}, ${Math.round(targetY)})` }],
    };
  }

  if (name === 'ios_sim_swipe') {
    const { udid } = await resolveUdid(args.device);
    const { port, bridge, orientation } = await ensureHelper(udid);
    const { rootFrame, orientation: detOrient } = await fetchAxWithMeta(port, orientation);
    const W = rootFrame.width;
    const H = rootFrame.height;

    let sx = args.startX, sy = args.startY, ex = args.endX, ey = args.endY;
    if (args.direction) {
      const cx = W / 2, cy = H / 2;
      if (args.direction === 'up')    { sx = cx; sy = H * 0.72; ex = cx; ey = H * 0.28; }
      if (args.direction === 'down')  { sx = cx; sy = H * 0.28; ex = cx; ey = H * 0.72; }
      if (args.direction === 'left')  { sx = W * 0.76; sy = cy; ex = W * 0.24; ey = cy; }
      if (args.direction === 'right') { sx = W * 0.24; sy = cy; ex = W * 0.76; ey = cy; }
    }
    if ([sx, sy, ex, ey].some((v) => typeof v !== 'number')) {
      throw new Error('Provide direction ("up"|"down"|"left"|"right") or startX/startY/endX/endY.');
    }

    const p1 = logicalPointToPhysical(sx, sy, W, H, detOrient);
    const p2 = logicalPointToPhysical(ex, ey, W, H, detOrient);
    await notifySidebar(bridge, {
      udid,
      kind: 'swipe',
      x: p1.x, y: p1.y, x2: p2.x, y2: p2.y,
      label: `AI swiped ${args.direction || `(${Math.round(sx)},${Math.round(sy)}) → (${Math.round(ex)},${Math.round(ey)})`}`,
    });

    const steps = 10;
    const dur = Math.max(80, Number(args.durationMs) || 260);
    await postHID(port, 'touch', { phase: 'begin', x: p1.x, y: p1.y });
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      await sleep(Math.round(dur / steps));
      await postHID(port, 'touch', {
        phase: 'move',
        x: p1.x + (p2.x - p1.x) * t,
        y: p1.y + (p2.y - p1.y) * t,
      });
    }
    await postHID(port, 'touch', { phase: 'end', x: p2.x, y: p2.y });

    return {
      content: [{ type: 'text', text: `Swiped from (${Math.round(sx)}, ${Math.round(sy)}) to (${Math.round(ex)}, ${Math.round(ey)})` }],
    };
  }

  if (name === 'ios_sim_type_text') {
    const { udid } = await resolveUdid(args.device);
    const { port, bridge } = await ensureHelper(udid);
    if (bridge) {
      await fetch(`http://127.0.0.1:${bridge.port}/type-text`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ udid, text: args.text }),
      });
    } else {
      await new Promise((res, rej) => {
        const p = spawn(XCRUN, ['simctl', 'pbcopy', udid], { stdio: ['pipe', 'ignore', 'ignore'] });
        p.on('close', (c) => (c === 0 ? res() : rej(new Error('pbcopy failed'))));
        p.stdin.end(String(args.text), 'utf-8');
      });
      await sleep(40);
      await postHID(port, 'key', { event: 'down', usage: 0xe3 });
      await postHID(port, 'key', { event: 'down', usage: 25 });
      await sleep(30);
      await postHID(port, 'key', { event: 'up', usage: 25 });
      await postHID(port, 'key', { event: 'up', usage: 0xe3 });
    }
    if (args.pressEnter) {
      await sleep(35);
      await postHID(port, 'key', { event: 'down', usage: 40 });
      await sleep(20);
      await postHID(port, 'key', { event: 'up', usage: 40 });
    }
    return { content: [{ type: 'text', text: `Typed "${args.text}"${args.pressEnter ? ' + Return' : ''}` }] };
  }

  if (name === 'ios_sim_press_button') {
    const { udid } = await resolveUdid(args.device);
    const { port, bridge } = await ensureHelper(udid);
    if (args.button) {
      await postHID(port, 'button', { button: args.button });
      await notifySidebar(bridge, { udid, kind: 'button', label: `AI pressed ${args.button}` });
    }
    if (args.orientation) {
      const map = { portrait: 1, upside_down: 2, landscape_right: 3, landscape_left: 4 };
      const code = map[args.orientation] || 1;
      await postHID(port, 'orientation', { orientation: code });
      await notifySidebar(bridge, { udid, kind: 'rotate', label: `AI rotated to ${args.orientation}` });
    }
    return { content: [{ type: 'text', text: `Executed ${args.button || ''} ${args.orientation || ''}`.trim() }] };
  }

  if (name === 'ios_sim_screenshot') {
    const { udid, device } = await resolveUdid(args.device);
    const { port, orientation } = await ensureHelper(udid);
    const maxDim = args.maxDim !== undefined ? Number(args.maxDim) : 1400;
    const r = await fetch(`http://127.0.0.1:${port}/snapshot.jpg?quality=0.86&maxDim=${maxDim}`);
    if (!r.ok) throw new Error('Snapshot failed');
    let buf = Buffer.from(await r.arrayBuffer());

    const outDir = join(tmpdir(), 'agy-sim-shots');
    mkdirSync(outDir, { recursive: true });
    const outPath = args.outputPath || join(outDir, `sim-${Date.now()}.jpg`);
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, buf);

    const deg = orientation === 4 ? 90 : orientation === 2 ? 180 : orientation === 3 ? 270 : 0;
    if (deg > 0) {
      await execFileAsync('/usr/bin/sips', ['-r', String(deg), outPath]).catch(() => {});
      try { buf = readFileSync(outPath); } catch {}
    }

    return {
      content: [
        { type: 'text', text: `Captured ${device.name} (${udid}) screenshot -> ${outPath} (${buf.length} bytes)` },
        { type: 'image', data: buf.toString('base64'), mimeType: 'image/jpeg' },
      ],
    };
  }

  if (name === 'ios_sim_app_control') {
    const { udid } = await resolveUdid(args.device);
    const bridge = await getSidecarBridge();
    const { action } = args;

    if (action === 'launch') {
      await execFileAsync(XCRUN, ['simctl', 'terminate', udid, args.bundleId]).catch(() => {});
      const { stdout } = await execFileAsync(XCRUN, ['simctl', 'launch', udid, args.bundleId]);
      await notifySidebar(bridge, { udid, kind: 'launch', label: `AI launched ${args.bundleId}` });
      return { content: [{ type: 'text', text: stdout.trim() }] };
    }
    if (action === 'terminate') {
      await execFileAsync(XCRUN, ['simctl', 'terminate', udid, args.bundleId]).catch(() => {});
      return { content: [{ type: 'text', text: `Terminated ${args.bundleId}` }] };
    }
    if (action === 'install') {
      await execFileAsync(XCRUN, ['simctl', 'install', udid, args.appPath]);
      return { content: [{ type: 'text', text: `Installed ${args.appPath}` }] };
    }
    if (action === 'open_url') {
      await execFileAsync(XCRUN, ['simctl', 'openurl', udid, args.url]);
      return { content: [{ type: 'text', text: `Opened ${args.url}` }] };
    }
    if (action === 'appearance') {
      const mode = args.appearance === 'dark' ? 'dark' : 'light';
      await execFileAsync(XCRUN, ['simctl', 'ui', udid, 'appearance', mode]);
      return { content: [{ type: 'text', text: `Set appearance to ${mode}` }] };
    }
    if (action === 'logs') {
      const cmdArgs = ['simctl', 'spawn', udid, 'log', 'show', '--style', 'compact', '--last', '30s'];
      if (args.processFilter) {
        cmdArgs.push('--predicate', `process CONTAINS[c] "${args.processFilter.replace(/"/g, '')}"`);
      }
      const { stdout } = await execFileAsync(XCRUN, cmdArgs, { maxBuffer: 8 << 20 });
      const tail = stdout.split('\n').slice(-80).join('\n');
      return { content: [{ type: 'text', text: tail || '(no matching log lines in last 30s)' }] };
    }
  }

  throw new Error(`Unknown tool: ${name}`);
}

// ---------------------------------------------------------------------------
// Stdio JSON-RPC 2.0 Transport (supports both NDJSON & Content-Length framing)
// ---------------------------------------------------------------------------
let useContentLength = false;

function sendRpc(obj) {
  const json = JSON.stringify(obj);
  if (useContentLength) {
    const len = Buffer.byteLength(json, 'utf-8');
    process.stdout.write(`Content-Length: ${len}\r\n\r\n${json}`);
  } else {
    process.stdout.write(`${json}\n`);
  }
}

async function handleMessage(msg) {
  if (!msg || typeof msg !== 'object') return;
  const { id, method, params } = msg;

  if (method === 'initialize') {
    sendRpc({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: params?.protocolVersion || '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'ios-simulator', version: '1.0.0' },
      },
    });
    return;
  }

  if (method === 'notifications/initialized' || id === undefined) {
    return;
  }

  if (method === 'ping') {
    sendRpc({ jsonrpc: '2.0', id, result: {} });
    return;
  }

  if (method === 'tools/list') {
    sendRpc({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
    return;
  }

  if (method === 'tools/call') {
    try {
      const result = await callTool(params?.name, params?.arguments || {});
      sendRpc({ jsonrpc: '2.0', id, result });
    } catch (err) {
      sendRpc({
        jsonrpc: '2.0',
        id,
        result: {
          isError: true,
          content: [{ type: 'text', text: `Error: ${err.message}` }],
        },
      });
    }
    return;
  }

  sendRpc({
    jsonrpc: '2.0',
    id,
    error: { code: -32601, message: `Method not found: ${method}` },
  });
}

let rawBuf = Buffer.alloc(0);
process.stdin.on('data', (chunk) => {
  rawBuf = Buffer.concat([rawBuf, chunk]);
  while (rawBuf.length > 0) {
    const strPreview = rawBuf.subarray(0, Math.min(rawBuf.length, 64)).toString('utf-8');
    if (/^Content-Length:/i.test(strPreview)) {
      useContentLength = true;
      const sepIdx = rawBuf.indexOf('\r\n\r\n');
      if (sepIdx === -1) break;
      const header = rawBuf.subarray(0, sepIdx).toString('utf-8');
      const m = header.match(/Content-Length:\s*(\d+)/i);
      const len = m ? parseInt(m[1], 10) : 0;
      if (rawBuf.length < sepIdx + 4 + len) break;
      const bodyStr = rawBuf.subarray(sepIdx + 4, sepIdx + 4 + len).toString('utf-8');
      rawBuf = rawBuf.subarray(sepIdx + 4 + len);
      try { handleMessage(JSON.parse(bodyStr)); } catch {}
    } else {
      const nlIdx = rawBuf.indexOf(0x0a);
      if (nlIdx === -1) break;
      const line = rawBuf.subarray(0, nlIdx).toString('utf-8').trim();
      rawBuf = rawBuf.subarray(nlIdx + 1);
      if (!line) continue;
      try { handleMessage(JSON.parse(line)); } catch {}
    }
  }
});

function cleanup() {
  for (const { proc } of localHelpers.values()) {
    try { proc.kill('SIGTERM'); } catch {}
  }
  process.exit(0);
}
process.on('SIGTERM', cleanup);
process.on('SIGINT', cleanup);
process.stdin.on('end', cleanup);
