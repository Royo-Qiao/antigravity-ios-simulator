import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { SidecarApp, Response } from 'sidecar_sdk';

const execFileAsync = promisify(execFile);
const __dirname = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = resolve(__dirname, '..', '..');
const HELPER_BIN = join(PLUGIN_ROOT, 'bin', 'agy-sim-helper');
const BRIDGE_FILE = join(tmpdir(), 'agy-ios-sim-bridge.json');
const XCRUN = '/usr/bin/xcrun';

process.env.PATH = `/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:${process.env.PATH || ''}`;

// ---------------------------------------------------------------------------
// State & SSE event bus
// ---------------------------------------------------------------------------
let activeUdid = null;
const orientations = new Map(); // udid -> 1 (portrait) | 2 (upsideDown) | 3 (landscapeRight) | 4 (landscapeLeft)
const appearances = new Map();  // udid -> 'light' | 'dark'
let simWindowHidden = true;
let detachPrefConfigured = false;

async function suppressStandaloneSimulatorApp() {
  if (!simWindowHidden) return;
  if (!detachPrefConfigured) {
    detachPrefConfigured = true;
    execFileAsync('/usr/bin/defaults', ['write', 'com.apple.iphonesimulator', 'DetachOnAppQuit', '-bool', 'true']).catch(() => {});
  }
  await execFileAsync('/usr/bin/killall', ['-9', 'Simulator']).catch(() => {});
}
let activeBuildProc = null;
let logStreamProc = null;
let logStreamFilter = '';
let activeRecording = null; // { udid, proc, filePath, startedAt, maxTimer, exitPromise }

const sseClients = new Set();

function broadcastSSE(event, payload) {
  const msg = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(msg);
    } catch {
      sseClients.delete(res);
    }
  }
}

// ---------------------------------------------------------------------------
// Native Swift Helper Session Manager (one agy-sim-helper per booted UDID)
// ---------------------------------------------------------------------------
// session = { udid, port, proc, ws, latestFrame: Buffer|null, frameSeq: number, mjpegClients: Set<ServerResponse>, info: object|null, starting: Promise }
const sessions = new Map();

function findFreePort() {
  return new Promise((resolvePort, reject) => {
    const srv = createNetServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolvePort(port));
    });
    srv.on('error', reject);
  });
}

function parseJpegSize(buf) {
  if (!buf || buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) { i++; continue; }
    const marker = buf[i + 1];
    if (marker === 0xff) { i++; continue; }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
    const len = buf.readUInt16BE(i + 2);
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
    }
    if (len < 2) break;
    i += 2 + len;
  }
  return null;
}

function pushMjpegFrame(res, jpegBuf) {
  if (res.destroyed || res.writableEnded) return false;
  // Drop intermediate frame if socket buffer is backed up so live view never lags
  if (res.writableNeedDrain) return true;
  try {
    // Trailing `--frame\r\n` boundary forces Chromium/Electron's multipart parser
    // to flush and decode every frame immediately (0ms final-frame stall!).
    res.write(`Content-Type: image/jpeg\r\nContent-Length: ${jpegBuf.length}\r\n\r\n`);
    res.write(jpegBuf);
    res.write('\r\n--frame\r\n');
    return true;
  } catch {
    return false;
  }
}

async function ensureSession(udid) {
  if (!udid) throw new Error('No simulator UDID specified');
  let sess = sessions.get(udid);
  if (sess && sess.ready) return sess;
  if (sess && sess.starting) return sess.starting;

  const port = await findFreePort();
  sess = {
    udid,
    port,
    proc: null,
    ws: null,
    ready: false,
    latestFrame: null,
    frameDims: null,
    frameSeq: 0,
    fpsCount: 0,
    fpsLastTs: Date.now(),
    currentFps: 0,
    mjpegClients: new Set(),
    info: null,
    starting: null,
  };
  sessions.set(udid, sess);

  sess.starting = (async () => {
    if (!existsSync(HELPER_BIN)) {
      throw new Error(`Native helper missing at ${HELPER_BIN}`);
    }
    const proc = spawn(HELPER_BIN, [udid, '--host', '127.0.0.1', '--port', String(port)], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    sess.proc = proc;

    proc.on('exit', () => {
      const cur = sessions.get(udid);
      if (cur === sess) {
        sessions.delete(udid);
        for (const c of sess.mjpegClients) {
          try { c.end(); } catch {}
        }
        sess.mjpegClients.clear();
      }
    });

    // Wait for /ping
    let up = false;
    for (let i = 0; i < 40; i++) {
      try {
        const r = await fetch(`http://127.0.0.1:${port}/ping`);
        if (r.ok) { up = true; break; }
      } catch {}
      await new Promise((r) => setTimeout(r, 75));
    }
    if (!up) {
      try { proc.kill('SIGTERM'); } catch {}
      sessions.delete(udid);
      throw new Error(`Timed out starting agy-sim-helper for ${udid}`);
    }

    try {
      const infoRes = await fetch(`http://127.0.0.1:${port}/info.json`);
      if (infoRes.ok) sess.info = await infoRes.json();
    } catch {}

    // Prime initial frame immediately via /snapshot.jpg so first viewer gets <20ms paint
    try {
      const snapRes = await fetch(`http://127.0.0.1:${port}/snapshot.jpg?quality=0.8&maxDim=1320`);
      if (snapRes.ok) {
        const buf = Buffer.from(await snapRes.arrayBuffer());
        if (buf.length > 0) {
          sess.latestFrame = buf;
          sess.frameDims = parseJpegSize(buf);
          sess.frameSeq++;
        }
      }
    } catch {}

    suppressStandaloneSimulatorApp().catch(() => {});
    connectHelperWS(sess);
    sess.ready = true;
    sess.starting = null;
    return sess;
  })();

  return sess.starting;
}

function connectHelperWS(sess) {
  if (!sessions.has(sess.udid)) return;
  const wsUrl = `ws://127.0.0.1:${sess.port}/ws?format=mjpeg&fps=60&quality=0.78&maxDim=1320`;
  const ws = new WebSocket(wsUrl);
  ws.binaryType = 'arraybuffer';
  sess.ws = ws;

  ws.onmessage = (ev) => {
    if (typeof ev.data === 'string') return;
    const buf = Buffer.from(ev.data);
    if (buf.length < 4) return;
    sess.latestFrame = buf;
    if (!sess.frameDims || sess.frameSeq % 30 === 0) {
      sess.frameDims = parseJpegSize(buf) || sess.frameDims;
    }
    sess.frameSeq++;
    sess.fpsCount++;
    const now = Date.now();
    if (now - sess.fpsLastTs >= 1000) {
      sess.currentFps = Math.round((sess.fpsCount * 1000) / (now - sess.fpsLastTs));
      sess.fpsCount = 0;
      sess.fpsLastTs = now;
    }
    for (const res of sess.mjpegClients) {
      if (!pushMjpegFrame(res, buf)) {
        sess.mjpegClients.delete(res);
      }
    }
  };

  ws.onclose = () => {
    if (sessions.get(sess.udid) === sess && sess.proc && sess.proc.exitCode === null) {
      setTimeout(() => connectHelperWS(sess), 400);
    }
  };
  ws.onerror = () => {};
}

function destroySession(udid) {
  const sess = sessions.get(udid);
  if (!sess) return;
  sessions.delete(udid);
  try { sess.ws?.close(); } catch {}
  try { sess.proc?.kill('SIGTERM'); } catch {}
  for (const res of sess.mjpegClients) {
    try { res.end(); } catch {}
  }
  sess.mjpegClients.clear();
}

async function sendHID(udid, type, data) {
  const sess = await ensureSession(udid);
  if (sess.ws && sess.ws.readyState === WebSocket.OPEN) {
    sess.ws.send(JSON.stringify({ wsType: 'hid_input', type, data }));
    return { ok: true };
  }
  const res = await fetch(`http://127.0.0.1:${sess.port}/input`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type, data }),
  });
  return res.json();
}

// ---------------------------------------------------------------------------
// Simulator Discovery & Lifecycle (xcrun simctl)
// ---------------------------------------------------------------------------
async function listSimulators() {
  const [{ stdout: devOut }, { stdout: rtOut }] = await Promise.all([
    execFileAsync(XCRUN, ['simctl', 'list', 'devices', 'available', '-j'], { maxBuffer: 8 << 20 }),
    execFileAsync(XCRUN, ['simctl', 'list', 'runtimes', '-j'], { maxBuffer: 4 << 20 }).catch(() => ({ stdout: '{}' })),
  ]);
  const devJson = JSON.parse(devOut || '{}');
  const rtJson = JSON.parse(rtOut || '{}');
  const rtNames = new Map();
  for (const rt of rtJson.runtimes || []) {
    rtNames.set(rt.identifier, rt.name || rt.version || rt.identifier);
  }

  const list = [];
  for (const [runtimeId, arr] of Object.entries(devJson.devices || {})) {
    const runtimeLabel = rtNames.get(runtimeId) || runtimeId.replace(/^.*SimRuntime\./, '').replace(/-/g, ' ');
    if (/watchOS|tvOS|visionOS/i.test(runtimeLabel)) continue;
    for (const d of arr || []) {
      if (d.isAvailable === false) continue;
      const isPad = /iPad/i.test(d.name) || /iPad/i.test(d.deviceTypeIdentifier || '');
      list.push({
        udid: d.udid,
        name: d.name,
        state: d.state, // "Booted" | "Shutdown" | ...
        runtime: runtimeLabel,
        deviceTypeIdentifier: d.deviceTypeIdentifier || '',
        family: isPad ? 'iPad' : 'iPhone',
      });
    }
  }

  // Sort: Booted first, then newer runtime, then name
  list.sort((a, b) => {
    const ab = a.state === 'Booted' ? 0 : 1;
    const bb = b.state === 'Booted' ? 0 : 1;
    if (ab !== bb) return ab - bb;
    return b.runtime.localeCompare(a.runtime) || a.name.localeCompare(b.name);
  });

  if (!activeUdid || !list.some((d) => d.udid === activeUdid)) {
    const booted = list.find((d) => d.state === 'Booted');
    activeUdid = booted ? booted.udid : (list[0]?.udid || null);
  }
  return list;
}

async function detectOrientationFromAX(udid) {
  try {
    const sess = await ensureSession(udid);
    const r = await fetch(`http://127.0.0.1:${sess.port}/ax.json`);
    if (!r.ok) return orientations.get(udid) || 1;
    const tree = await r.json();
    const frame = tree?.[0]?.frame;
    if (frame && frame.width > 0 && frame.height > 0) {
      const cur = orientations.get(udid) || 1;
      const isLand = frame.width > frame.height;
      if (isLand && (cur === 1 || cur === 2)) {
        orientations.set(udid, 4); // default landscapeLeft
      } else if (!isLand && (cur === 3 || cur === 4)) {
        orientations.set(udid, 1);
      }
    }
  } catch {}
  return orientations.get(udid) || 1;
}

async function listInstalledUserApps(udid) {
  if (!udid) return [];
  try {
    const { stdout: plistOut } = await execFileAsync(XCRUN, ['simctl', 'listapps', udid], { maxBuffer: 8 << 20 });
    // Convert old-style ASCII plist output via plutil
    const apps = await new Promise((resolveApps) => {
      const p = spawn('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '-'], { stdio: ['pipe', 'pipe', 'ignore'] });
      let out = '';
      p.stdout.on('data', (c) => { out += c; });
      p.on('close', (code) => {
        if (code !== 0) return resolveApps([]);
        try {
          const obj = JSON.parse(out);
          const res = [];
          for (const [bundleId, meta] of Object.entries(obj || {})) {
            if (meta?.ApplicationType === 'User') {
              res.push({
                bundleId,
                name: meta.CFBundleDisplayName || meta.CFBundleName || bundleId,
                version: meta.CFBundleShortVersionString || '1.0',
                bundlePath: meta.Path || '',
              });
            }
          }
          resolveApps(res.sort((a, b) => a.name.localeCompare(b.name)));
        } catch {
          resolveApps([]);
        }
      });
      p.stdin.end(plistOut);
    });
    return apps;
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// Text / Unicode / CJK Typing Helper (ASCII HID + Clipboard Paste for Unicode)
// ---------------------------------------------------------------------------
const ASCII_TO_HID = (() => {
  const m = new Map();
  for (let c = 97; c <= 122; c++) m.set(String.fromCharCode(c), { usage: 4 + (c - 97), shift: false });
  for (let c = 65; c <= 90; c++) m.set(String.fromCharCode(c), { usage: 4 + (c - 65), shift: true });
  const nums = ['1','2','3','4','5','6','7','8','9','0'];
  const syms = ['!','@','#','$','%','^','&','*','(',')'];
  nums.forEach((ch, idx) => m.set(ch, { usage: 30 + idx, shift: false }));
  syms.forEach((ch, idx) => m.set(ch, { usage: 30 + idx, shift: true }));
  const pairs = [
    ['\n', 40, false], ['\t', 43, false], [' ', 44, false],
    ['-', 45, false], ['_', 45, true], ['=', 46, false], ['+', 46, true],
    ['[', 47, false], ['{', 47, true], [']', 48, false], ['}', 48, true],
    ['\\', 49, false], ['|', 49, true], [';', 51, false], [':', 51, true],
    ["'", 52, false], ['"', 52, true], ['`', 53, false], ['~', 53, true],
    [',', 54, false], ['<', 54, true], ['.', 55, false], ['>', 55, true],
    ['/', 56, false], ['?', 56, true],
  ];
  for (const [ch, usage, shift] of pairs) m.set(ch, { usage, shift });
  return m;
})();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function typeTextIntoSim(udid, text) {
  if (!text) return;
  const allAscii = [...text].every((ch) => ASCII_TO_HID.has(ch));
  if (allAscii && text.length <= 64) {
    for (const ch of text) {
      const k = ASCII_TO_HID.get(ch);
      if (k.shift) await sendHID(udid, 'key', { event: 'down', usage: 0xe1 });
      await sendHID(udid, 'key', { event: 'down', usage: k.usage });
      await sleep(16);
      await sendHID(udid, 'key', { event: 'up', usage: k.usage });
      if (k.shift) await sendHID(udid, 'key', { event: 'up', usage: 0xe1 });
      await sleep(14);
    }
    return { method: 'hid' };
  }
  // Unicode / Chinese / Emoji / long strings: copy to simulator pasteboard & trigger Cmd+V
  await new Promise((res, rej) => {
    const p = spawn(XCRUN, ['simctl', 'pbcopy', udid], { stdio: ['pipe', 'ignore', 'ignore'] });
    p.on('close', (code) => (code === 0 ? res() : rej(new Error('pbcopy failed'))));
    p.stdin.end(text, 'utf-8');
  });
  await sleep(40);
  // Left GUI (Cmd = 0xE3 = 227) + V (0x19 = 25)
  await sendHID(udid, 'key', { event: 'down', usage: 0xe3 });
  await sleep(20);
  await sendHID(udid, 'key', { event: 'down', usage: 25 });
  await sleep(35);
  await sendHID(udid, 'key', { event: 'up', usage: 25 });
  await sleep(15);
  await sendHID(udid, 'key', { event: 'up', usage: 0xe3 });
  return { method: 'paste' };
}

// ---------------------------------------------------------------------------
// Workspace Xcode Project Discovery & One-Click Build + Run
// ---------------------------------------------------------------------------
function uriToPath(uri) {
  if (!uri) return '';
  if (uri.startsWith('file://')) {
    try { return fileURLToPath(uri); } catch {}
  }
  return uri;
}

async function discoverXcodeProject(workspaceUris = []) {
  const dirs = workspaceUris.map(uriToPath).filter((p) => p && existsSync(p));
  for (const dir of dirs) {
    let entries = [];
    try { entries = readdirSync(dir); } catch { continue; }
    const xcws = entries.find((e) => e.endsWith('.xcworkspace') && !e.startsWith('.'));
    const xcp = entries.find((e) => e.endsWith('.xcodeproj'));
    const target = xcws || xcp;
    if (!target) continue;

    const fullPath = join(dir, target);
    const isWorkspace = target.endsWith('.xcworkspace');
    let schemes = [];
    try {
      const flag = isWorkspace ? '-workspace' : '-project';
      const { stdout } = await execFileAsync('/usr/bin/xcodebuild', [flag, fullPath, '-list', '-json'], {
        cwd: dir,
        timeout: 15000,
      });
      const parsed = JSON.parse(stdout || '{}');
      schemes = parsed?.project?.schemes || parsed?.workspace?.schemes || [];
    } catch {}

    const base = basename(target, extname(target));
    const preferredScheme = schemes.find((s) => s === base) || schemes.find((s) => !/Core|Tests|Broadcast|Extension/i.test(s)) || schemes[0] || base;
    return {
      workspaceDir: dir,
      projectPath: fullPath,
      isWorkspace,
      name: base,
      schemes,
      defaultScheme: preferredScheme,
    };
  }
  return null;
}

function runBuildAndLaunch({ workspaceDir, projectPath, isWorkspace, scheme, udid }) {
  if (activeBuildProc) {
    try { activeBuildProc.kill('SIGTERM'); } catch {}
  }
  const derivedData = join(workspaceDir, 'build', 'DerivedData');
  const flag = isWorkspace ? '-workspace' : '-project';
  const args = [
    flag, projectPath,
    '-scheme', scheme,
    '-configuration', 'Debug',
    '-destination', `platform=iOS Simulator,id=${udid}`,
    '-derivedDataPath', derivedData,
    'build',
  ];

  broadcastSSE('build_log', { phase: 'start', line: `xcodebuild ${flag} ${basename(projectPath)} -scheme ${scheme} ...`, done: false });

  const proc = spawn('/usr/bin/xcodebuild', args, { cwd: workspaceDir, stdio: ['ignore', 'pipe', 'pipe'] });
  activeBuildProc = proc;

  const handleChunk = (chunk) => {
    const lines = String(chunk).split('\n');
    for (const raw of lines) {
      const line = raw.trim();
      if (!line) continue;
      if (/^(CompileSwift|Ld |CodeSign |Validate |\*\* BUILD|error:|warning:.*error)/i.test(line)) {
        broadcastSSE('build_log', { phase: 'compile', line: line.slice(0, 180), done: false });
      }
    }
  };
  proc.stdout.on('data', handleChunk);
  proc.stderr.on('data', handleChunk);

  proc.on('close', async (code) => {
    if (activeBuildProc === proc) activeBuildProc = null;
    if (code !== 0) {
      broadcastSSE('build_log', { phase: 'error', line: `Build failed (exit ${code})`, done: true, ok: false });
      return;
    }
    try {
      const productsDir = join(derivedData, 'Build', 'Products', 'Debug-iphonesimulator');
      const apps = existsSync(productsDir) ? readdirSync(productsDir).filter((f) => f.endsWith('.app') && !f.includes('Runner')) : [];
      const appName = apps.find((a) => basename(a, '.app') === scheme) || apps[0];
      if (!appName) throw new Error(`No .app found in ${productsDir}`);
      const appPath = join(productsDir, appName);
      const infoPlist = join(appPath, 'Info.plist');
      const { stdout: bidOut } = await execFileAsync('/usr/bin/plutil', ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', infoPlist]);
      const bundleId = bidOut.trim();

      broadcastSSE('build_log', { phase: 'install', line: `Installing ${appName} (${bundleId})...`, done: false });
      await execFileAsync(XCRUN, ['simctl', 'terminate', udid, bundleId]).catch(() => {});
      await execFileAsync(XCRUN, ['simctl', 'install', udid, appPath]);
      const { stdout: launchOut } = await execFileAsync(XCRUN, ['simctl', 'launch', udid, bundleId]);
      suppressStandaloneSimulatorApp().catch(() => {});
      broadcastSSE('build_log', { phase: 'done', line: `Launched ${launchOut.trim()}`, done: true, ok: true, bundleId });
      broadcastSSE('ai_action', { kind: 'launch', label: `Launched ${scheme}` });
    } catch (err) {
      broadcastSSE('build_log', { phase: 'error', line: `Install/Launch error: ${err.message}`, done: true, ok: false });
    }
  });
}

// ---------------------------------------------------------------------------
// Live Simulator Log Stream (os_log)
// ---------------------------------------------------------------------------
function startLogTail(udid, processName = '') {
  stopLogTail();
  if (!udid) return;
  logStreamFilter = processName;
  const args = ['simctl', 'spawn', udid, 'log', 'stream', '--style', 'compact', '--level', 'default'];
  if (processName) {
    args.push('--predicate', `process CONTAINS[c] "${processName.replace(/"/g, '')}"`);
  }
  const proc = spawn(XCRUN, args, { stdio: ['ignore', 'pipe', 'ignore'] });
  logStreamProc = proc;
  let buf = '';
  proc.stdout.on('data', (chunk) => {
    buf += String(chunk);
    const lines = buf.split('\n');
    buf = lines.pop() || '';
    for (const line of lines.slice(-25)) {
      if (!line.trim() || line.startsWith('Filtering the log data')) continue;
      broadcastSSE('app_log', { line: line.slice(0, 400) });
    }
  });
  proc.on('close', () => {
    if (logStreamProc === proc) logStreamProc = null;
  });
}

function stopLogTail() {
  if (logStreamProc) {
    try { logStreamProc.kill('SIGTERM'); } catch {}
    logStreamProc = null;
  }
}

// ---------------------------------------------------------------------------
// Hardware H.264 Screen Video Recorder (xcrun simctl io recordVideo)
// ---------------------------------------------------------------------------
function resolveCaptureDir(convId) {
  const effectiveConv = convId || app.config.conversationId || '';
  const appData = process.env.ANTIGRAVITY_SIDECAR_APP_DATA_DIR || join(homedir(), '.gemini', 'antigravity');
  const dir = effectiveConv ? join(appData, 'brain', effectiveConv, 'scratch') : join(tmpdir(), 'agy-sim-shots');
  mkdirSync(dir, { recursive: true });
  return dir;
}

async function startVideoRecording(udid, convId = '') {
  if (activeRecording) {
    await stopVideoRecording().catch(() => {});
  }
  const dir = resolveCaptureDir(convId);
  const filePath = join(dir, `ios-sim-rec-${Date.now()}.mp4`);
  const proc = spawn(XCRUN, ['simctl', 'io', udid, 'recordVideo', '--codec=h264', '--force', filePath], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let startedResolved = false;
  let resolveStarted;
  let rejectStarted;
  const startedPromise = new Promise((res, rej) => {
    resolveStarted = res;
    rejectStarted = rej;
  });

  let stderrBuf = '';
  const onOutput = (chunk) => {
    const s = String(chunk);
    stderrBuf += s;
    if (!startedResolved && /Recording started/i.test(stderrBuf)) {
      startedResolved = true;
      resolveStarted();
    }
  };
  proc.stdout.on('data', onOutput);
  proc.stderr.on('data', onOutput);

  const exitPromise = new Promise((resolveExit) => {
    proc.on('close', (code) => {
      if (!startedResolved) {
        startedResolved = true;
        rejectStarted(new Error(stderrBuf.trim() || `recordVideo exited (${code})`));
      }
      resolveExit(code);
    });
    proc.on('error', (err) => {
      if (!startedResolved) {
        startedResolved = true;
        rejectStarted(err);
      }
      resolveExit(1);
    });
  });

  const startFallback = setTimeout(() => {
    if (!startedResolved && proc.exitCode === null) {
      startedResolved = true;
      resolveStarted();
    }
  }, 900);

  try {
    await startedPromise;
  } finally {
    clearTimeout(startFallback);
  }

  const startedAt = Date.now();
  const maxTimer = setTimeout(() => {
    stopVideoRecording({ auto: true }).catch(() => {});
  }, 120_000);

  activeRecording = { udid, proc, filePath, startedAt, maxTimer, exitPromise };
  return { ok: true, recording: true, startedAt, path: filePath };
}

async function stopVideoRecording({ auto = false } = {}) {
  const rec = activeRecording;
  if (!rec) throw new Error('No active screen recording');
  activeRecording = null;
  clearTimeout(rec.maxTimer);

  // CRITICAL: simctl io recordVideo requires SIGINT (not SIGTERM) to flush the MP4 moov trailer!
  if (rec.proc.exitCode === null) {
    try { rec.proc.kill('SIGINT'); } catch {}
  }
  await Promise.race([rec.exitPromise, sleep(6000)]);
  if (rec.proc.exitCode === null) {
    try { rec.proc.kill('SIGKILL'); } catch {}
  }

  const durationSec = Math.max(0.5, Number(((Date.now() - rec.startedAt) / 1000).toFixed(1)));
  let bytes = 0;
  try { bytes = statSync(rec.filePath).size; } catch {}
  if (!bytes) throw new Error('Recorded video file is empty');

  const result = { ok: true, recording: false, path: rec.filePath, bytes, durationSec, auto };
  if (auto) {
    broadcastSSE('record_stopped', result);
  }
  return result;
}

// ---------------------------------------------------------------------------
// SidecarApp HTTP Routes
// ---------------------------------------------------------------------------
const app = new SidecarApp();

app.page('/', () => readFileSync(join(__dirname, 'index.html'), 'utf-8'));
app.api('/styles.css', () => new Response(readFileSync(join(__dirname, 'styles.css'), 'utf-8'), { contentType: 'text/css; charset=utf-8' }), 'GET');
app.api('/app.js', () => new Response(readFileSync(join(__dirname, 'app.js'), 'utf-8'), { contentType: 'application/javascript; charset=utf-8' }), 'GET');

app.api('/api/state', async (data) => {
  const devices = await listSimulators();
  const viewUdid = (data && data.udid) ? data.udid : activeUdid;
  const current = devices.find((d) => d.udid === viewUdid) || null;
  let screenInfo = null;
  let apps = [];
  if (current && current.state === 'Booted') {
    try {
      const sess = await ensureSession(current.udid);
      screenInfo = {
        ...(sess.info || {}),
        frameDims: sess.frameDims,
        fps: sess.currentFps,
      };
      await detectOrientationFromAX(current.udid);
      apps = await listInstalledUserApps(current.udid);
    } catch {}
  } else if (current) {
    orientations.delete(current.udid);
  }
  return {
    activeUdid: viewUdid,
    orientation: orientations.get(viewUdid) || 1,
    appearance: appearances.get(viewUdid) || 'light',
    simWindowHidden,
    recording: activeRecording && activeRecording.udid === viewUdid
      ? { startedAt: activeRecording.startedAt }
      : null,
    devices,
    screenInfo,
    apps,
  };
}, 'GET');

app.api('/api/select', async (data) => {
  const udid = data.udid;
  if (!udid) throw new Error('Missing udid');
  const devices = await listSimulators();
  const target = devices.find((d) => d.udid === udid);
  if (!target) throw new Error(`Simulator ${udid} not found`);

  if (target.state !== 'Booted' && data.bootIfNeeded !== false) {
    await execFileAsync(XCRUN, ['simctl', 'boot', udid]).catch((e) => {
      if (!/Unable to boot device in current state: Booted/i.test(e.stderr || e.message)) throw e;
    });
  }
  activeUdid = udid;
  writeBridgeFile();

  const sess = await ensureSession(udid);
  const orientation = await detectOrientationFromAX(udid);
  const apps = await listInstalledUserApps(udid);
  broadcastSSE('device_changed', { udid, orientation, info: sess.info });
  return {
    ok: true,
    activeUdid,
    orientation,
    info: sess.info,
    apps,
  };
}, 'POST');

app.api('/api/device-power', async (data) => {
  const { udid = activeUdid, action } = data;
  if (!udid) throw new Error('No simulator selected');
  if (action === 'boot') {
    await execFileAsync(XCRUN, ['simctl', 'boot', udid]).catch(() => {});
    await ensureSession(udid);
  } else if (action === 'shutdown') {
    if (activeRecording?.udid === udid) await stopVideoRecording().catch(() => {});
    destroySession(udid);
    orientations.delete(udid);
    await execFileAsync(XCRUN, ['simctl', 'shutdown', udid]);
  } else if (action === 'reboot') {
    if (activeRecording?.udid === udid) await stopVideoRecording().catch(() => {});
    destroySession(udid);
    orientations.delete(udid);
    await execFileAsync(XCRUN, ['simctl', 'shutdown', udid]).catch(() => {});
    await sleep(500);
    await execFileAsync(XCRUN, ['simctl', 'boot', udid]);
    await ensureSession(udid);
  }
  const devices = await listSimulators();
  return { ok: true, devices, activeUdid };
}, 'POST');

app.api('/api/input', async (data) => {
  const udid = data.udid || activeUdid;
  if (!udid) throw new Error('No active simulator');
  if (data.type === 'type_text') {
    const res = await typeTextIntoSim(udid, String(data.text || ''));
    return { ok: true, ...res };
  }
  if (data.type === 'orientation') {
    const o = Number(data.data?.orientation) || 1;
    orientations.set(udid, o);
    await sendHID(udid, 'orientation', { orientation: o });
    broadcastSSE('device_changed', { udid, orientation: o });
    return { ok: true, orientation: o };
  }
  return sendHID(udid, data.type, data.data || {});
}, 'POST');

app.api('/api/ax', async (data) => {
  const udid = data.udid || activeUdid;
  if (!udid) throw new Error('No active simulator');
  const sess = await ensureSession(udid);
  const qs = data.x !== undefined && data.y !== undefined ? `?x=${encodeURIComponent(data.x)}&y=${encodeURIComponent(data.y)}` : '';
  const r = await fetch(`http://127.0.0.1:${sess.port}/ax.json${qs}`);
  const body = await r.text();
  return new Response(body, { contentType: 'application/json', status: r.status });
}, 'GET');

app.api('/api/frame.jpg', async (data) => {
  const udid = data.udid || activeUdid;
  if (!udid) return new Response('no simulator', { status: 404 });
  const sess = await ensureSession(udid);
  if (sess.latestFrame && data.fresh !== '1') {
    return new Response(sess.latestFrame, {
      contentType: 'image/jpeg',
      headers: { 'Cache-Control': 'no-store' },
    });
  }
  const r = await fetch(`http://127.0.0.1:${sess.port}/snapshot.jpg?quality=0.88`);
  if (!r.ok) return new Response('unavailable', { status: 503 });
  const buf = Buffer.from(await r.arrayBuffer());
  sess.latestFrame = buf;
  return new Response(buf, {
    contentType: 'image/jpeg',
    headers: { 'Cache-Control': 'no-store' },
  });
}, 'GET');

app.api('/api/bezel.png', async (data) => {
  const udid = data.udid || activeUdid;
  if (!udid) return new Response('no simulator', { status: 404 });
  const sess = await ensureSession(udid);
  const r = await fetch(`http://127.0.0.1:${sess.port}/bezel.png?buttons=${data.buttons ?? 'true'}`);
  if (!r.ok) return new Response('no bezel', { status: 404 });
  return new Response(Buffer.from(await r.arrayBuffer()), {
    contentType: 'image/png',
    headers: { 'Cache-Control': 'private, max-age=3600' },
  });
}, 'GET');

app.api('/api/chrome.json', async (data) => {
  const udid = data.udid || activeUdid;
  if (!udid) return new Response('{}', { status: 404 });
  const sess = await ensureSession(udid);
  const r = await fetch(`http://127.0.0.1:${sess.port}/chrome.json?prefix=${encodeURIComponent('/api')}`);
  if (!r.ok) return new Response('{}', { status: 404 });
  return new Response(await r.text(), { contentType: 'application/json' });
}, 'GET');

app.api('/api/simctl', async (data) => {
  const udid = data.udid || activeUdid;
  if (!udid) throw new Error('No active simulator');
  const { cmd } = data;

  if (cmd === 'appearance') {
    const mode = data.mode === 'dark' ? 'dark' : 'light';
    await execFileAsync(XCRUN, ['simctl', 'ui', udid, 'appearance', mode]);
    appearances.set(udid, mode);
    return { ok: true, appearance: mode };
  }
  if (cmd === 'status_bar') {
    if (data.mode === 'clear') {
      await execFileAsync(XCRUN, ['simctl', 'status_bar', udid, 'clear']);
    } else {
      await execFileAsync(XCRUN, [
        'simctl', 'status_bar', udid, 'override',
        '--time', '9:41',
        '--dataNetwork', 'wifi',
        '--wifiMode', 'active',
        '--wifiBars', '3',
        '--batteryState', 'charged',
        '--batteryLevel', '100',
      ]);
    }
    return { ok: true };
  }
  if (cmd === 'open_url') {
    await execFileAsync(XCRUN, ['simctl', 'openurl', udid, String(data.url || '')]);
    return { ok: true };
  }
  if (cmd === 'launch_app') {
    await execFileAsync(XCRUN, ['simctl', 'terminate', udid, data.bundleId]).catch(() => {});
    const { stdout } = await execFileAsync(XCRUN, ['simctl', 'launch', udid, data.bundleId]);
    return { ok: true, output: stdout.trim() };
  }
  if (cmd === 'terminate_app') {
    await execFileAsync(XCRUN, ['simctl', 'terminate', udid, data.bundleId]).catch(() => {});
    return { ok: true };
  }
  if (cmd === 'clipboard_get') {
    const { stdout } = await execFileAsync(XCRUN, ['simctl', 'pbpaste', udid]);
    return { ok: true, text: stdout };
  }
  if (cmd === 'clipboard_set') {
    await new Promise((res, rej) => {
      const p = spawn(XCRUN, ['simctl', 'pbcopy', udid], { stdio: ['pipe', 'ignore', 'ignore'] });
      p.on('close', (c) => (c === 0 ? res() : rej(new Error('pbcopy failed'))));
      p.stdin.end(String(data.text || ''), 'utf-8');
    });
    return { ok: true };
  }
  if (cmd === 'toggle_sim_window') {
    const hide = data.hide !== undefined ? Boolean(data.hide) : !simWindowHidden;
    simWindowHidden = hide;
    if (hide) {
      await suppressStandaloneSimulatorApp();
    } else {
      await execFileAsync('/usr/bin/open', ['-a', 'Simulator']).catch(() => {});
    }
    return { ok: true, simWindowHidden };
  }
  if (cmd === 'screenshot_save') {
    const sess = await ensureSession(udid);
    const r = await fetch(`http://127.0.0.1:${sess.port}/snapshot.jpg?quality=0.92&maxDim=0`);
    if (!r.ok) throw new Error('Snapshot failed');
    const buf = Buffer.from(await r.arrayBuffer());
    const dir = resolveCaptureDir(data.conversationId);
    const filePath = join(dir, `ios-sim-${Date.now()}.jpg`);
    writeFileSync(filePath, buf);
    const orient = orientations.get(udid) || 1;
    const deg = orient === 4 ? 90 : orient === 2 ? 180 : orient === 3 ? 270 : 0;
    if (deg > 0) {
      await execFileAsync('/usr/bin/sips', ['-r', String(deg), filePath]).catch(() => {});
    }
    return { ok: true, path: filePath, bytes: buf.length, rotatedDegrees: deg };
  }
  if (cmd === 'region_save') {
    const raw = String(data.dataUrl || '');
    const m = raw.match(/^data:image\/(png|jpeg);base64,(.+)$/);
    if (!m) throw new Error('Invalid image dataUrl');
    const ext = m[1] === 'jpeg' ? 'jpg' : 'png';
    const buf = Buffer.from(m[2], 'base64');
    const dir = resolveCaptureDir(data.conversationId);
    const filePath = join(dir, `ios-sim-lasso-${Date.now()}.${ext}`);
    writeFileSync(filePath, buf);
    return { ok: true, path: filePath, bytes: buf.length };
  }
  if (cmd === 'record_start') {
    return startVideoRecording(udid, data.conversationId || '');
  }
  if (cmd === 'record_stop') {
    return stopVideoRecording();
  }
  if (cmd === 'logs_start') {
    startLogTail(udid, data.filter || '');
    return { ok: true, filter: logStreamFilter };
  }
  if (cmd === 'logs_stop') {
    stopLogTail();
    return { ok: true };
  }
  throw new Error(`Unknown simctl command: ${cmd}`);
}, 'POST');

app.api('/api/discover-project', async (data) => {
  const proj = await discoverXcodeProject(Array.isArray(data.workspaceUris) ? data.workspaceUris : []);
  return { project: proj };
}, 'POST');

app.api('/api/build-run', async (data) => {
  const udid = data.udid || activeUdid;
  if (!udid) throw new Error('No active simulator');
  const proj = data.projectPath
    ? {
        workspaceDir: data.workspaceDir || dirname(data.projectPath),
        projectPath: data.projectPath,
        isWorkspace: data.projectPath.endsWith('.xcworkspace'),
        defaultScheme: data.scheme,
      }
    : await discoverXcodeProject(Array.isArray(data.workspaceUris) ? data.workspaceUris : []);
  if (!proj) throw new Error('No Xcode project (.xcodeproj / .xcworkspace) found in active workspace');

  runBuildAndLaunch({
    workspaceDir: proj.workspaceDir,
    projectPath: proj.projectPath,
    isWorkspace: proj.isWorkspace,
    scheme: data.scheme || proj.defaultScheme,
    udid,
  });
  return { ok: true, scheme: data.scheme || proj.defaultScheme };
}, 'POST');

// ---------------------------------------------------------------------------
// Streaming Routes (/api/stream.mjpeg & /api/events SSE) on SidecarApp Server
// ---------------------------------------------------------------------------
function handleStreamingRoutes(req, res) {
  const url = new URL(req.url, 'http://127.0.0.1');

  if (req.method === 'GET' && url.pathname.startsWith('/api/chrome-button/')) {
    const udid = url.searchParams.get('udid') || activeUdid;
    if (!udid) {
      res.writeHead(404);
      res.end('No active simulator');
      return true;
    }
    const btnPart = url.pathname.slice('/api/chrome-button/'.length);
    const pressed = url.searchParams.get('pressed') || 'false';
    ensureSession(udid)
      .then(async (sess) => {
        const r = await fetch(`http://127.0.0.1:${sess.port}/chrome-button/${btnPart}?pressed=${encodeURIComponent(pressed)}`);
        if (!r.ok) {
          res.writeHead(404);
          res.end('no button');
          return;
        }
        const buf = Buffer.from(await r.arrayBuffer());
        res.writeHead(200, {
          'Content-Type': 'image/png',
          'Cache-Control': 'private, max-age=3600',
        });
        res.end(buf);
      })
      .catch(() => {
        if (!res.headersSent) {
          res.writeHead(500);
          res.end('error');
        }
      });
    return true;
  }

  if (req.method === 'GET' && url.pathname === '/api/events') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(`event: ready\ndata: ${JSON.stringify({ activeUdid })}\n\n`);
    sseClients.add(res);
    const ping = setInterval(() => {
      try { res.write(': ping\n\n'); } catch { clearInterval(ping); sseClients.delete(res); }
    }, 15000);
    req.on('close', () => {
      clearInterval(ping);
      sseClients.delete(res);
    });
    return true;
  }

  if (req.method === 'GET' && url.pathname === '/api/stream.mjpeg') {
    const udid = url.searchParams.get('udid') || activeUdid;
    if (!udid) {
      res.writeHead(404);
      res.end('No active simulator');
      return true;
    }

    ensureSession(udid)
      .then(async (sess) => {
        if (res.destroyed) return;
        res.writeHead(200, {
          'Content-Type': 'multipart/x-mixed-replace; boundary=frame',
          'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
          'Pragma': 'no-cache',
          'Connection': 'keep-alive',
        });
        res.socket?.setNoDelay(true);
        res.write('--frame\r\n');
        sess.mjpegClients.add(res);

        // Immediately push cached frame or grab fresh snapshot so static screens render in <20ms!
        let initial = sess.latestFrame;
        if (!initial) {
          try {
            const snap = await fetch(`http://127.0.0.1:${sess.port}/snapshot.jpg?quality=0.8&maxDim=1320`);
            if (snap.ok) {
              initial = Buffer.from(await snap.arrayBuffer());
              sess.latestFrame = initial;
            }
          } catch {}
        }
        if (initial) {
          pushMjpegFrame(res, initial);
        }

        req.on('close', () => {
          sess.mjpegClients.delete(res);
        });
      })
      .catch((err) => {
        if (!res.headersSent) {
          res.writeHead(503, { 'Content-Type': 'text/plain' });
          res.end(err.message);
        }
      });
    return true;
  }

  return false;
}

// ---------------------------------------------------------------------------
// Local Loopback Bridge for MCP Server (Shared AI + Human Control & Ripples!)
// ---------------------------------------------------------------------------
let bridgePort = 0;

function writeBridgeFile() {
  if (!bridgePort) return;
  try {
    writeFileSync(BRIDGE_FILE, JSON.stringify({
      port: bridgePort,
      pid: process.pid,
      activeUdid,
      updatedAt: Date.now(),
    }));
  } catch {}
}

function startMcpBridge() {
  const srv = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    let body = '';
    for await (const chunk of req) body += chunk;
    const data = body ? JSON.parse(body) : {};

    try {
      if (url.pathname === '/status') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, activeUdid, orientation: orientations.get(activeUdid) || 1 }));
        return;
      }

      if (url.pathname === '/ai-event') {
        // Switch active device in sidebar if AI targets another simulator
        if (data.udid && data.udid !== activeUdid) {
          activeUdid = data.udid;
          ensureSession(activeUdid).catch(() => {});
          broadcastSSE('device_changed', { udid: activeUdid, orientation: orientations.get(activeUdid) || 1 });
        }
        broadcastSSE('ai_action', data);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      if (url.pathname === '/helper-session') {
        const udid = data.udid || activeUdid || (await listSimulators()).find((d) => d.state === 'Booted')?.udid;
        if (!udid) throw new Error('No booted simulator');
        const sess = await ensureSession(udid);
        if (!activeUdid) activeUdid = udid;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, udid, helperPort: sess.port, info: sess.info, orientation: orientations.get(udid) || 1 }));
        return;
      }

      if (url.pathname === '/type-text') {
        const udid = data.udid || activeUdid;
        const result = await typeTextIntoSim(udid, data.text);
        broadcastSSE('ai_action', { kind: 'type', text: data.text, label: `AI typed "${String(data.text).slice(0, 28)}"` });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, ...result }));
        return;
      }

      res.writeHead(404);
      res.end('not found');
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: err.message }));
    }
  });

  srv.listen(0, '127.0.0.1', () => {
    bridgePort = srv.address().port;
    writeBridgeFile();
  });
}

// ---------------------------------------------------------------------------
// Boot & Cleanup
// ---------------------------------------------------------------------------
const server = await app.run();
const [defaultHandler] = server.listeners('request');
server.removeAllListeners('request');
server.on('request', (req, res) => {
  if (handleStreamingRoutes(req, res)) return;
  defaultHandler(req, res);
});

startMcpBridge();

// Eagerly warm up currently booted simulator so opening the sidebar is instant
listSimulators()
  .then((devs) => {
    const booted = devs.find((d) => d.udid === activeUdid && d.state === 'Booted');
    if (booted) return ensureSession(booted.udid);
  })
  .catch(() => {});

function shutdownAll() {
  stopLogTail();
  if (activeRecording?.proc && activeRecording.proc.exitCode === null) {
    try { activeRecording.proc.kill('SIGINT'); } catch {}
  }
  for (const udid of [...sessions.keys()]) destroySession(udid);
  try { unlinkSync(BRIDGE_FILE); } catch {}
  process.exit(0);
}
process.on('SIGTERM', shutdownAll);
process.on('SIGINT', shutdownAll);
