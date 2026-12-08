const sc = window.sidecar || {
  fetch: (url, opts) => fetch(url, opts),
  getWorkspaceUris: async () => [],
  onWorkspaceChange: () => () => {},
  agent: { sendMessage: async () => {} },
  ui: { setTabTitle: () => {} },
};

// Extract sidecar auth token if present for <img src="/api/stream.mjpeg"> & EventSource
const sidecarToken = (() => {
  const inj = window.__ANTIGRAVITY_SIDECAR_CONFIG__;
  if (inj && typeof inj.token === 'string') return inj.token;
  const raw = window.__ANTIGRAVITY_SIDECAR_SEARCH__ || window.location.search || '';
  const q = raw && !raw.startsWith('?') ? `?${raw}` : raw;
  return new URLSearchParams(q).get('token') || '';
})();

function withToken(url) {
  if (!sidecarToken) return url;
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}token=${encodeURIComponent(sidecarToken)}`;
}

async function apiGet(path) {
  const res = await sc.fetch(path, { method: 'GET' });
  if (!res.ok) throw new Error(await res.text());
  return res.json();
}

async function apiPost(path, body = {}) {
  const res = await sc.fetch(path, {
    method: 'POST',
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(await res.text());
  return res.json();
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
const state = {
  activeUdid: null,
  devices: [],
  apps: [],
  orientation: 1, // 1=portrait, 2=upsideDown, 3=landscapeRight(-90deg), 4=landscapeLeft(+90deg)
  appearance: 'light',
  simWindowHidden: false,
  frameless: false,
  nativeW: 1640,
  nativeH: 2360,
  inspectMode: false,
  axNodes: [],
  selectedAx: null,
  workspaceUris: [],
  project: null,
  logsOpen: false,
};

// DOM Elements
const el = {
  statusDot: document.getElementById('status-dot'),
  deviceSelect: document.getElementById('device-select'),
  btnApps: document.getElementById('btn-apps'),
  appsLabel: document.getElementById('apps-label'),
  appsMenu: document.getElementById('apps-menu'),
  btnBuild: document.getElementById('btn-build'),
  buildLabel: document.getElementById('build-label'),
  banner: document.getElementById('banner'),
  bannerSpinner: document.getElementById('banner-spinner'),
  bannerText: document.getElementById('banner-text'),
  bannerClose: document.getElementById('banner-close'),
  stage: document.getElementById('stage'),
  emptyState: document.getElementById('empty-state'),
  emptyTitle: document.getElementById('empty-title'),
  emptySub: document.getElementById('empty-sub'),
  btnBootNow: document.getElementById('btn-boot-now'),
  scaler: document.getElementById('device-scaler'),
  rotator: document.getElementById('device-rotator'),
  bezel: document.getElementById('device-bezel'),
  surface: document.getElementById('screen-surface'),
  streamImg: document.getElementById('stream-img'),
  finger1: document.getElementById('finger-1'),
  finger2: document.getElementById('finger-2'),
  aiSvg: document.getElementById('ai-svg'),
  aiLayer: document.getElementById('ai-layer'),
  aiToast: document.getElementById('ai-toast'),
  aiToastText: document.getElementById('ai-toast-text'),
  axLayer: document.getElementById('ax-layer'),
  axCard: document.getElementById('ax-card'),
  axRole: document.getElementById('ax-role'),
  axFrame: document.getElementById('ax-frame'),
  axTitle: document.getElementById('ax-title'),
  axId: document.getElementById('ax-id'),
  axClose: document.getElementById('ax-close'),
  axTapBtn: document.getElementById('ax-tap-btn'),
  axCopyBtn: document.getElementById('ax-copy-btn'),
  axAskBtn: document.getElementById('ax-ask-btn'),
  typeDrawer: document.getElementById('type-drawer'),
  typeInput: document.getElementById('type-input'),
  typeSend: document.getElementById('type-send'),
  typeEnter: document.getElementById('type-enter'),
  logDrawer: document.getElementById('log-drawer'),
  logFilter: document.getElementById('log-filter'),
  logClear: document.getElementById('log-clear'),
  logOutput: document.getElementById('log-output'),
  btnHome: document.getElementById('btn-home'),
  btnSwitcher: document.getElementById('btn-switcher'),
  btnRotL: document.getElementById('btn-rotate-left'),
  btnRotR: document.getElementById('btn-rotate-right'),
  btnInspect: document.getElementById('btn-inspect'),
  btnType: document.getElementById('btn-type'),
  btnShotAi: document.getElementById('btn-shot-ai'),
  btnTheme: document.getElementById('btn-theme'),
  btnLogs: document.getElementById('btn-logs'),
  btnMore: document.getElementById('btn-more'),
  moreMenu: document.getElementById('more-menu'),
  menuSimWin: document.getElementById('menu-sim-win'),
};

// ---------------------------------------------------------------------------
// Layout & Auto-Fit Sizing (handles Portrait & Landscape cleanly!)
// ---------------------------------------------------------------------------
function orientationAngle(o) {
  if (o === 4) return 90;   // landscapeLeft
  if (o === 2) return 180;  // upsideDown
  if (o === 3) return -90;  // landscapeRight
  return 0;                 // portrait
}

function layoutSimulator() {
  const rect = el.stage.getBoundingClientRect();
  if (rect.width < 40 || rect.height < 40) return;

  const pad = 20;
  const availW = Math.max(80, rect.width - pad);
  const availH = Math.max(80, rect.height - pad);

  const bezelPad = state.frameless ? 0 : 24;
  // Base portrait screen dimensions (normalized to base width 500px)
  const baseW = 500;
  const aspect = (state.nativeH && state.nativeW) ? (state.nativeH / state.nativeW) : (2360 / 1640);
  const baseH = Math.round(baseW * aspect);

  el.surface.style.width = `${baseW}px`;
  el.surface.style.height = `${baseH}px`;
  el.bezel.classList.toggle('frameless', state.frameless);

  const totalUnrotatedW = baseW + bezelPad;
  const totalUnrotatedH = baseH + bezelPad;

  const isLandscape = state.orientation === 3 || state.orientation === 4;
  const visualW = isLandscape ? totalUnrotatedH : totalUnrotatedW;
  const visualH = isLandscape ? totalUnrotatedW : totalUnrotatedH;

  const scale = Math.min(availW / visualW, availH / visualH, 1.35);
  el.scaler.style.transform = `scale(${scale.toFixed(4)})`;
  el.rotator.style.transform = `rotate(${orientationAngle(state.orientation)}deg)`;
}

new ResizeObserver(layoutSimulator).observe(el.stage);

// ---------------------------------------------------------------------------
// Banner Helper
// ---------------------------------------------------------------------------
let bannerTimer = null;
function showBanner(text, { spinning = false, kind = 'info', autoHideMs = 0 } = {}) {
  clearTimeout(bannerTimer);
  el.banner.classList.remove('hidden', 'error', 'ok');
  if (kind === 'error') el.banner.classList.add('error');
  if (kind === 'ok') el.banner.classList.add('ok');
  el.bannerSpinner.classList.toggle('hidden', !spinning);
  el.bannerText.textContent = text;
  if (autoHideMs > 0) {
    bannerTimer = setTimeout(() => el.banner.classList.add('hidden'), autoHideMs);
  }
}
el.bannerClose.onclick = () => el.banner.classList.add('hidden');

// ---------------------------------------------------------------------------
// Device Picker & Stream Connection
// ---------------------------------------------------------------------------
function renderDeviceSelect() {
  const prev = state.activeUdid;
  el.deviceSelect.innerHTML = '';
  const booted = state.devices.filter((d) => d.state === 'Booted');
  const shutdown = state.devices.filter((d) => d.state !== 'Booted');

  const addGroup = (label, items) => {
    if (!items.length) return;
    const grp = document.createElement('optgroup');
    grp.label = label;
    for (const d of items) {
      const opt = document.createElement('option');
      opt.value = d.udid;
      const badge = d.state === 'Booted' ? '●' : '○';
      opt.textContent = `${badge} ${d.name} (${d.runtime})`;
      if (d.udid === prev) opt.selected = true;
      grp.appendChild(opt);
    }
    el.deviceSelect.appendChild(grp);
  };

  addGroup('Running (Booted)', booted);
  addGroup('Available Simulators', shutdown);

  const cur = state.devices.find((d) => d.udid === state.activeUdid);
  const isBooted = cur?.state === 'Booted';
  el.statusDot.className = `status-dot ${isBooted ? 'online' : 'offline'}`;
  el.emptyState.classList.toggle('hidden', Boolean(isBooted));
  el.scaler.classList.toggle('hidden', !isBooted);
  if (cur) {
    sc.ui?.setTabTitle?.(`iOS · ${cur.name}`);
    if (!isBooted) {
      el.emptyTitle.textContent = `${cur.name} is Powered Off`;
    }
  }
}

function renderAppsMenu() {
  el.appsMenu.innerHTML = '';
  if (!state.apps.length) {
    const empty = document.createElement('div');
    empty.style.padding = '8px 10px';
    empty.style.color = 'var(--muted)';
    empty.textContent = 'No user apps installed yet';
    el.appsMenu.appendChild(empty);
    return;
  }
  for (const app of state.apps) {
    const btn = document.createElement('button');
    btn.innerHTML = `<span>🚀 ${app.name}</span><span class="app-meta">v${app.version}</span>`;
    btn.title = `Launch ${app.bundleId}`;
    btn.onclick = async () => {
      el.appsMenu.classList.add('hidden');
      showBanner(`Launching ${app.name}…`, { spinning: true });
      try {
        await apiPost('/api/simctl', { cmd: 'launch_app', bundleId: app.bundleId });
        showBanner(`Launched ${app.name}`, { kind: 'ok', autoHideMs: 2200 });
      } catch (e) {
        showBanner(`Launch failed: ${e.message}`, { kind: 'error', autoHideMs: 4000 });
      }
    };
    el.appsMenu.appendChild(btn);
  }
}

let frameFallbackTimer = null;
let frameFallbackRunning = false;

function stopFrameFallback() {
  clearTimeout(frameFallbackTimer);
  frameFallbackRunning = false;
}

async function runFrameFallbackLoop(udid) {
  if (frameFallbackRunning) return;
  frameFallbackRunning = true;
  let prevUrl = null;
  while (frameFallbackRunning && state.activeUdid === udid) {
    try {
      const res = await sc.fetch(`/api/frame.jpg?udid=${encodeURIComponent(udid)}&t=${Date.now()}`, { method: 'GET' });
      if (res.ok) {
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        await new Promise((resolve) => {
          el.streamImg.onload = () => {
            el.streamImg.classList.remove('hidden');
            if (el.streamImg.naturalWidth > 0 && el.streamImg.naturalHeight > 0) {
              state.nativeW = el.streamImg.naturalWidth;
              state.nativeH = el.streamImg.naturalHeight;
              layoutSimulator();
            }
            resolve();
          };
          el.streamImg.onerror = resolve;
          el.streamImg.src = url;
        });
        if (prevUrl) URL.revokeObjectURL(prevUrl);
        prevUrl = url;
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 80));
  }
  if (prevUrl) URL.revokeObjectURL(prevUrl);
}

function connectStream(udid) {
  if (!udid) return;
  stopFrameFallback();
  let gotFrame = false;
  el.streamImg.onload = () => {
    gotFrame = true;
    clearTimeout(frameFallbackTimer);
    el.streamImg.classList.remove('hidden');
    if (el.streamImg.naturalWidth > 0 && el.streamImg.naturalHeight > 0) {
      // Physical IOSurface buffer is portrait (width < height on iPhone/iPad)
      state.nativeW = el.streamImg.naturalWidth;
      state.nativeH = el.streamImg.naturalHeight;
      layoutSimulator();
    }
  };
  el.streamImg.onerror = () => {
    if (!gotFrame && state.activeUdid === udid) {
      runFrameFallbackLoop(udid);
    }
  };
  el.streamImg.src = withToken(`/api/stream.mjpeg?udid=${encodeURIComponent(udid)}&t=${Date.now()}`);
  frameFallbackTimer = setTimeout(() => {
    if (!gotFrame && state.activeUdid === udid) {
      runFrameFallbackLoop(udid);
    }
  }, 1200);
}

async function refreshState() {
  const data = await apiGet('/api/state');
  state.activeUdid = data.activeUdid;
  state.devices = data.devices || [];
  state.apps = data.apps || [];
  state.orientation = data.orientation || 1;
  state.appearance = data.appearance || 'light';
  state.simWindowHidden = Boolean(data.simWindowHidden);
  el.menuSimWin.textContent = state.simWindowHidden
    ? '👁 Show macOS Simulator.app Window'
    : '🙈 Hide macOS Simulator.app Window';
  if (data.screenInfo?.pixelWidth && data.screenInfo?.pixelHeight) {
    state.nativeW = data.screenInfo.pixelWidth;
    state.nativeH = data.screenInfo.pixelHeight;
  }
  renderDeviceSelect();
  renderAppsMenu();
  layoutSimulator();

  const cur = state.devices.find((d) => d.udid === state.activeUdid);
  if (cur?.state === 'Booted') {
    connectStream(cur.udid);
  }
}

async function selectDevice(udid, bootIfNeeded = true) {
  if (!udid) return;
  el.statusDot.className = 'status-dot booting';
  showBanner('Connecting & booting simulator…', { spinning: true });
  try {
    const res = await apiPost('/api/select', { udid, bootIfNeeded });
    state.activeUdid = res.activeUdid;
    state.orientation = res.orientation || 1;
    state.apps = res.apps || [];
    if (res.info?.pixelWidth && res.info?.pixelHeight) {
      state.nativeW = res.info.pixelWidth;
      state.nativeH = res.info.pixelHeight;
    }
    await refreshState();
    el.banner.classList.add('hidden');
  } catch (err) {
    showBanner(`Error: ${err.message}`, { kind: 'error', autoHideMs: 5000 });
  }
}

el.deviceSelect.onchange = () => selectDevice(el.deviceSelect.value, true);
el.btnBootNow.onclick = () => selectDevice(state.activeUdid || el.deviceSelect.value, true);

// ---------------------------------------------------------------------------
// Direct Touch, Swipe, Edge-Gesture, Alt+Pinch, and Trackpad Scroll Engine
// ---------------------------------------------------------------------------
let activePointerId = null;
let isAltPinch = false;
let activeEdge = 0;
let lastMoveSent = 0;

// Convert pointer clientX/clientY to physical unrotated (0..1, 0..1) on el.surface!
// Using inverse DOMQuad / offset math via a corner probe works accurately under ANY CSS scale + rotation!
function clientToNormalized(clientX, clientY) {
  const r = el.surface.getBoundingClientRect();
  // Walk offset from center of rotated rect, then unrotate by -angle and unscale!
  const cx = r.left + r.width / 2;
  const cy = r.top + r.height / 2;
  const dx = clientX - cx;
  const dy = clientY - cy;

  const rad = (-orientationAngle(state.orientation) * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const ux = dx * cos - dy * sin;
  const uy = dx * sin + dy * cos;

  // Determine current scale from bounding box
  const isLand = state.orientation === 3 || state.orientation === 4;
  const unrotW = el.surface.offsetWidth || 500;
  const unrotH = el.surface.offsetHeight || 720;
  const scale = isLand ? (r.width / unrotH) : (r.width / unrotW);

  const localX = ux / scale + unrotW / 2;
  const localY = uy / scale + unrotH / 2;
  return {
    x: Math.max(0, Math.min(1, localX / unrotW)),
    y: Math.max(0, Math.min(1, localY / unrotH)),
  };
}

function showFingers(p1, p2 = null) {
  if (!p1) {
    el.finger1.classList.add('hidden');
    el.finger2.classList.add('hidden');
    return;
  }
  el.finger1.style.left = `${(p1.x * 100).toFixed(2)}%`;
  el.finger1.style.top = `${(p1.y * 100).toFixed(2)}%`;
  el.finger1.classList.remove('hidden');
  if (p2) {
    el.finger2.style.left = `${(p2.x * 100).toFixed(2)}%`;
    el.finger2.style.top = `${(p2.y * 100).toFixed(2)}%`;
    el.finger2.classList.remove('hidden');
  } else {
    el.finger2.classList.add('hidden');
  }
}

el.surface.addEventListener('pointerdown', (e) => {
  if (state.inspectMode || e.button !== 0) return;
  el.stage.focus();
  e.preventDefault();
  el.surface.setPointerCapture(e.pointerId);
  activePointerId = e.pointerId;

  const p = clientToNormalized(e.clientX, e.clientY);
  isAltPinch = e.altKey;

  if (isAltPinch) {
    const m = { x: 1 - p.x, y: 1 - p.y };
    showFingers(p, m);
    apiPost('/api/input', { type: 'pinch', data: { phase: 'begin', x1: p.x, y1: p.y, x2: m.x, y2: m.y } }).catch(() => {});
  } else {
    activeEdge = 0;
    if (p.y >= 0.96) activeEdge = 3;      // bottom home indicator
    else if (p.y <= 0.03) activeEdge = 2; // top notification/control center
    showFingers(p);
    apiPost('/api/input', {
      type: 'touch',
      data: { phase: 'begin', x: p.x, y: p.y, ...(activeEdge ? { edge: activeEdge } : {}) },
    }).catch(() => {});
  }
});

el.surface.addEventListener('pointermove', (e) => {
  if (state.inspectMode) return;
  if (activePointerId === null) {
    if (e.altKey) {
      const p = clientToNormalized(e.clientX, e.clientY);
      showFingers(p, { x: 1 - p.x, y: 1 - p.y });
    } else {
      showFingers(null);
    }
    return;
  }
  if (e.pointerId !== activePointerId) return;
  const p = clientToNormalized(e.clientX, e.clientY);
  const now = performance.now();
  if (isAltPinch) {
    const m = { x: 1 - p.x, y: 1 - p.y };
    showFingers(p, m);
    if (now - lastMoveSent >= 14) {
      lastMoveSent = now;
      apiPost('/api/input', { type: 'pinch', data: { phase: 'move', x1: p.x, y1: p.y, x2: m.x, y2: m.y } }).catch(() => {});
    }
  } else {
    showFingers(p);
    if (now - lastMoveSent >= 14) {
      lastMoveSent = now;
      apiPost('/api/input', {
        type: 'touch',
        data: { phase: 'move', x: p.x, y: p.y, ...(activeEdge ? { edge: activeEdge } : {}) },
      }).catch(() => {});
    }
  }
});

function finishPointer(e) {
  if (activePointerId === null || e.pointerId !== activePointerId) return;
  const p = clientToNormalized(e.clientX, e.clientY);
  if (isAltPinch) {
    const m = { x: 1 - p.x, y: 1 - p.y };
    apiPost('/api/input', { type: 'pinch', data: { phase: 'end', x1: p.x, y1: p.y, x2: m.x, y2: m.y } }).catch(() => {});
  } else {
    apiPost('/api/input', {
      type: 'touch',
      data: { phase: 'end', x: p.x, y: p.y, ...(activeEdge ? { edge: activeEdge } : {}) },
    }).catch(() => {});
  }
  activePointerId = null;
  isAltPinch = false;
  activeEdge = 0;
  showFingers(null);
}

el.surface.addEventListener('pointerup', finishPointer);
el.surface.addEventListener('pointercancel', finishPointer);
el.surface.addEventListener('pointerleave', () => {
  if (activePointerId === null) showFingers(null);
});

// Trackpad two-finger wheel scroll -> smooth touch swipe on simulator
let wheelBusy = false;
el.surface.addEventListener('wheel', async (e) => {
  if (state.inspectMode || wheelBusy) return;
  e.preventDefault();
  wheelBusy = true;
  const start = clientToNormalized(e.clientX, e.clientY);
  // Compute visual screen displacement opposite to wheel delta (natural scroll)
  const rect = el.surface.getBoundingClientRect();
  const endClientX = e.clientX - Math.max(-180, Math.min(180, e.deltaX * 1.3));
  const endClientY = e.clientY - Math.max(-220, Math.min(220, e.deltaY * 1.3));
  const end = clientToNormalized(endClientX, endClientY);

  try {
    await apiPost('/api/input', { type: 'touch', data: { phase: 'begin', x: start.x, y: start.y } });
    const steps = 4;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      await apiPost('/api/input', {
        type: 'touch',
        data: { phase: 'move', x: start.x + (end.x - start.x) * t, y: start.y + (end.y - start.y) * t },
      });
    }
    await apiPost('/api/input', { type: 'touch', data: { phase: 'end', x: end.x, y: end.y } });
  } catch {}
  setTimeout(() => { wheelBusy = false; }, 70);
}, { passive: false });

// ---------------------------------------------------------------------------
// Direct Hardware Keyboard Forwarding + Paste Support
// ---------------------------------------------------------------------------
const CODE_TO_HID = {
  Backspace: 42, Tab: 43, Enter: 40, Escape: 41, Space: 44,
  Minus: 45, Equal: 46, BracketLeft: 47, BracketRight: 48, Backslash: 49,
  Semicolon: 51, Quote: 52, Backquote: 53, Comma: 54, Period: 55, Slash: 56,
  ArrowRight: 79, ArrowLeft: 80, ArrowDown: 81, ArrowUp: 82, Delete: 76,
};
for (let i = 0; i < 26; i++) CODE_TO_HID[`Key${String.fromCharCode(65 + i)}`] = 4 + i;
['1','2','3','4','5','6','7','8','9','0'].forEach((d, idx) => { CODE_TO_HID[`Digit${d}`] = 30 + idx; });

el.stage.addEventListener('keydown', (e) => {
  if (document.activeElement !== el.stage) return;
  if (e.metaKey || e.ctrlKey) return; // allow Cmd+V paste event & host shortcuts
  const usage = CODE_TO_HID[e.code];
  if (!usage) return;
  e.preventDefault();
  if (e.shiftKey) apiPost('/api/input', { type: 'key', data: { event: 'down', usage: 0xe1 } }).catch(() => {});
  apiPost('/api/input', { type: 'key', data: { event: 'down', usage } }).catch(() => {});
});

el.stage.addEventListener('keyup', (e) => {
  if (document.activeElement !== el.stage) return;
  const usage = CODE_TO_HID[e.code];
  if (!usage) return;
  e.preventDefault();
  apiPost('/api/input', { type: 'key', data: { event: 'up', usage } }).catch(() => {});
  if (e.shiftKey) apiPost('/api/input', { type: 'key', data: { event: 'up', usage: 0xe1 } }).catch(() => {});
});

window.addEventListener('paste', (e) => {
  if (document.activeElement !== el.stage) return;
  const text = e.clipboardData?.getData('text');
  if (text) {
    e.preventDefault();
    apiPost('/api/input', { type: 'type_text', text }).catch(() => {});
    showBanner(`Pasted "${text.slice(0, 24)}" into simulator`, { kind: 'ok', autoHideMs: 1800 });
  }
});

// Text / Chinese input drawer
async function sendDrawerText() {
  const text = el.typeInput.value;
  if (!text) return;
  el.typeInput.value = '';
  await apiPost('/api/input', { type: 'type_text', text });
}
el.typeSend.onclick = sendDrawerText;
el.typeInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.isComposing) {
    e.preventDefault();
    sendDrawerText();
  }
});
el.typeEnter.onclick = async () => {
  await apiPost('/api/input', { type: 'key', data: { event: 'down', usage: 40 } });
  await apiPost('/api/input', { type: 'key', data: { event: 'up', usage: 40 } });
};

// ---------------------------------------------------------------------------
// Live Accessibility UI Inspector (Hover Wireframes + "Send to AI")
// ---------------------------------------------------------------------------
function flattenAx(nodes, out = [], depth = 0) {
  for (const n of nodes || []) {
    if (n.frame && n.frame.width > 2 && n.frame.height > 2 && n.role !== 'AXApplication') {
      out.push({ ...n, depth });
    }
    if (Array.isArray(n.children) && n.children.length) {
      flattenAx(n.children, out, depth + 1);
    }
  }
  return out;
}

// Convert logical point coords (in current orientation) to physical unrotated (0..1, 0..1)
function logicalRectToPhysicalPct(frame, rootFrame) {
  const rw = rootFrame.width || 820;
  const rh = rootFrame.height || 1180;
  const nx = frame.x / rw;
  const ny = frame.y / rh;
  const nw = frame.width / rw;
  const nh = frame.height / rh;

  if (state.orientation === 4) {
    // rotated +90deg clockwise visually: top-left visual (nx, ny) -> physical (ny, 1 - nx - nw)
    return { left: ny, top: 1 - nx - nw, width: nh, height: nw };
  }
  if (state.orientation === 3) {
    // rotated -90deg visually: visual (nx, ny) -> physical (1 - ny - nh, nx)
    return { left: 1 - ny - nh, top: nx, width: nh, height: nw };
  }
  if (state.orientation === 2) {
    return { left: 1 - nx - nw, top: 1 - ny - nh, width: nw, height: nh };
  }
  return { left: nx, top: ny, width: nw, height: nh };
}

async function loadAxOverlay() {
  el.axLayer.innerHTML = '';
  try {
    const tree = await apiGet('/api/ax');
    const rootFrame = tree?.[0]?.frame || { width: 820, height: 1180 };
    const items = flattenAx(tree).sort((a, b) => (b.frame.width * b.frame.height) - (a.frame.width * a.frame.height));
    state.axNodes = items;

    for (const item of items) {
      const box = document.createElement('div');
      box.className = 'ax-box';
      const pct = logicalRectToPhysicalPct(item.frame, rootFrame);
      box.style.left = `${(pct.left * 100).toFixed(2)}%`;
      box.style.top = `${(pct.top * 100).toFixed(2)}%`;
      box.style.width = `${(pct.width * 100).toFixed(2)}%`;
      box.style.height = `${(pct.height * 100).toFixed(2)}%`;
      box.title = `${item.role || 'Element'}: ${item.label || item.title || item.identifier || ''}`;
      box.onclick = (e) => {
        e.stopPropagation();
        el.axLayer.querySelectorAll('.ax-box.selected').forEach((b) => b.classList.remove('selected'));
        box.classList.add('selected');
        selectAxNode(item, pct);
      };
      el.axLayer.appendChild(box);
    }
  } catch (err) {
    showBanner(`Inspector failed: ${err.message}`, { kind: 'error', autoHideMs: 3000 });
  }
}

function selectAxNode(item, pct) {
  state.selectedAx = { item, pct };
  el.axRole.textContent = item.role || 'AXElement';
  const f = item.frame;
  el.axFrame.textContent = `(${Math.round(f.x)}, ${Math.round(f.y)}) · ${Math.round(f.width)}×${Math.round(f.height)}pt`;
  el.axTitle.textContent = item.label || item.title || item.value || '(unlabeled)';
  el.axId.textContent = item.identifier ? `#${item.identifier}` : 'no accessibilityIdentifier';
  el.axCard.classList.remove('hidden');
}

el.axClose.onclick = () => el.axCard.classList.add('hidden');
el.axTapBtn.onclick = async () => {
  if (!state.selectedAx) return;
  const { pct } = state.selectedAx;
  const cx = pct.left + pct.width / 2;
  const cy = pct.top + pct.height / 2;
  await apiPost('/api/input', { type: 'touch', data: { phase: 'begin', x: cx, y: cy } });
  await apiPost('/api/input', { type: 'touch', data: { phase: 'end', x: cx, y: cy } });
  setTimeout(() => { if (state.inspectMode) loadAxOverlay(); }, 350);
};
el.axCopyBtn.onclick = () => {
  if (!state.selectedAx) return;
  const { item } = state.selectedAx;
  navigator.clipboard?.writeText(JSON.stringify({
    role: item.role,
    label: item.label,
    identifier: item.identifier,
    frame: item.frame,
  }, null, 2));
  showBanner('Copied element JSON to clipboard', { kind: 'ok', autoHideMs: 1800 });
};
el.axAskBtn.onclick = async () => {
  if (!state.selectedAx) return;
  const { item } = state.selectedAx;
  const msg = `[iOS Simulator UI Element] role=${item.role}, label=${JSON.stringify(item.label)}, id=${JSON.stringify(item.identifier)}, frame=(${Math.round(item.frame.x)}, ${Math.round(item.frame.y)}, ${Math.round(item.frame.width)}x${Math.round(item.frame.height)}pt) — 请帮我检查或修改这个元素：`;
  try {
    await sc.agent.sendMessage(msg);
    showBanner('Sent element context to AI chat', { kind: 'ok', autoHideMs: 2200 });
  } catch (err) {
    navigator.clipboard?.writeText(msg);
    showBanner('Copied prompt to clipboard', { kind: 'info', autoHideMs: 2500 });
  }
};

// ---------------------------------------------------------------------------
// Dock & Toolbar Controls
// ---------------------------------------------------------------------------
let lastHomeClick = 0;
el.btnHome.onclick = () => {
  const now = Date.now();
  const isDouble = now - lastHomeClick < 320;
  lastHomeClick = now;
  apiPost('/api/input', { type: 'button', data: { button: isDouble ? 'app_switcher' : 'home' } });
};
el.btnSwitcher.onclick = () => apiPost('/api/input', { type: 'button', data: { button: 'app_switcher' } });

const ROTATION_ORDER = [1, 4, 2, 3]; // portrait -> landscapeLeft(+90) -> upsideDown(180) -> landscapeRight(-90)
function stepRotation(delta) {
  const idx = ROTATION_ORDER.indexOf(state.orientation);
  const next = ROTATION_ORDER[((idx < 0 ? 0 : idx) + delta + 4) % 4];
  state.orientation = next;
  layoutSimulator();
  apiPost('/api/input', { type: 'orientation', data: { orientation: next } });
  if (state.inspectMode) setTimeout(loadAxOverlay, 550);
}
el.btnRotR.onclick = () => stepRotation(1);
el.btnRotL.onclick = () => stepRotation(-1);

el.btnInspect.onclick = () => {
  state.inspectMode = !state.inspectMode;
  el.btnInspect.classList.toggle('active', state.inspectMode);
  el.axLayer.classList.toggle('hidden', !state.inspectMode);
  if (state.inspectMode) loadAxOverlay();
  else el.axCard.classList.add('hidden');
};

el.btnType.onclick = () => {
  const open = el.typeDrawer.classList.toggle('hidden');
  el.btnType.classList.toggle('active', !open);
  if (!open) el.typeInput.focus();
};

el.btnShotAi.onclick = async () => {
  showBanner('Capturing full-res simulator screenshot…', { spinning: true });
  try {
    const res = await apiPost('/api/simctl', { cmd: 'screenshot_save' });
    const msg = `我刚从侧栏 iOS 模拟器截了一张图：${res.path} ，请查看当前画面。`;
    await sc.agent.sendMessage(msg);
    showBanner('Screenshot sent to AI conversation!', { kind: 'ok', autoHideMs: 2500 });
  } catch (err) {
    showBanner(`Screenshot error: ${err.message}`, { kind: 'error', autoHideMs: 3500 });
  }
};

el.btnTheme.onclick = async () => {
  const next = state.appearance === 'dark' ? 'light' : 'dark';
  state.appearance = next;
  await apiPost('/api/simctl', { cmd: 'appearance', mode: next });
};

el.btnLogs.onclick = async () => {
  state.logsOpen = !state.logsOpen;
  el.btnLogs.classList.toggle('active', state.logsOpen);
  el.logDrawer.classList.toggle('hidden', !state.logsOpen);
  if (state.logsOpen) {
    const defaultFilter = state.project?.defaultScheme || '';
    if (!el.logFilter.value && defaultFilter) el.logFilter.value = defaultFilter;
    await apiPost('/api/simctl', { cmd: 'logs_start', filter: el.logFilter.value });
  } else {
    await apiPost('/api/simctl', { cmd: 'logs_stop' });
  }
};
el.logFilter.onchange = () => {
  if (state.logsOpen) apiPost('/api/simctl', { cmd: 'logs_start', filter: el.logFilter.value });
};
el.logClear.onclick = () => { el.logOutput.textContent = ''; };

// Popovers
el.btnApps.onclick = (e) => {
  e.stopPropagation();
  el.moreMenu.classList.add('hidden');
  el.appsMenu.classList.toggle('hidden');
};
el.btnMore.onclick = (e) => {
  e.stopPropagation();
  el.appsMenu.classList.add('hidden');
  el.moreMenu.classList.toggle('hidden');
};
window.addEventListener('click', () => {
  el.appsMenu.classList.add('hidden');
  el.moreMenu.classList.add('hidden');
});

el.moreMenu.addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-cmd]');
  if (!btn) return;
  const cmd = btn.dataset.cmd;
  el.moreMenu.classList.add('hidden');

  if (cmd === 'toggle-sim-win') {
    const r = await apiPost('/api/simctl', { cmd: 'toggle_sim_window' });
    state.simWindowHidden = r.simWindowHidden;
    el.menuSimWin.textContent = state.simWindowHidden
      ? '👁 Show macOS Simulator.app Window'
      : '🙈 Hide macOS Simulator.app Window';
  } else if (cmd === 'toggle-bezel') {
    state.frameless = !state.frameless;
    layoutSimulator();
  } else if (cmd === 'clean-status') {
    await apiPost('/api/simctl', { cmd: 'status_bar', mode: 'clean' });
  } else if (cmd === 'clear-status') {
    await apiPost('/api/simctl', { cmd: 'status_bar', mode: 'clear' });
  } else if (cmd === 'open-url') {
    const url = prompt('Enter Deep Link or HTTPS URL to open in Simulator:', 'https://');
    if (url) await apiPost('/api/simctl', { cmd: 'open_url', url });
  } else if (cmd === 'lock-btn') {
    await apiPost('/api/input', { type: 'button', data: { button: 'lock' } });
  } else if (cmd === 'reboot-sim') {
    showBanner('Rebooting simulator…', { spinning: true });
    await apiPost('/api/device-power', { action: 'reboot' });
    await refreshState();
    el.banner.classList.add('hidden');
  } else if (cmd === 'shutdown-sim') {
    await apiPost('/api/device-power', { action: 'shutdown' });
    await refreshState();
  }
});

// ---------------------------------------------------------------------------
// Workspace Xcode Discovery & One-Click Build & Run
// ---------------------------------------------------------------------------
async function syncWorkspace(uris) {
  state.workspaceUris = uris || [];
  try {
    const { project } = await apiPost('/api/discover-project', { workspaceUris: state.workspaceUris });
    state.project = project;
    if (project?.defaultScheme) {
      el.buildLabel.textContent = `Run ${project.defaultScheme}`;
    } else {
      el.buildLabel.textContent = 'Run';
    }
  } catch {}
}

el.btnBuild.onclick = async () => {
  el.btnBuild.disabled = true;
  showBanner(`Building ${state.project?.defaultScheme || 'project'}…`, { spinning: true });
  try {
    await apiPost('/api/build-run', {
      workspaceUris: state.workspaceUris,
      projectPath: state.project?.projectPath,
      scheme: state.project?.defaultScheme,
      udid: state.activeUdid,
    });
  } catch (err) {
    el.btnBuild.disabled = false;
    showBanner(`Build failed: ${err.message}`, { kind: 'error', autoHideMs: 5000 });
  }
};

// ---------------------------------------------------------------------------
// Live SSE Telemetry (Shared AI Touch Ripples, Swipes, Build & Console Logs)
// ---------------------------------------------------------------------------
let aiToastTimer = null;
function showAiAction(ev) {
  if (ev.label) {
    clearTimeout(aiToastTimer);
    el.aiToastText.textContent = ev.label;
    el.aiToast.classList.remove('hidden');
    aiToastTimer = setTimeout(() => el.aiToast.classList.add('hidden'), 2200);
  }
  if (typeof ev.x === 'number' && typeof ev.y === 'number') {
    const dot = document.createElement('div');
    dot.className = 'ai-ripple';
    dot.style.left = `${(ev.x * 100).toFixed(2)}%`;
    dot.style.top = `${(ev.y * 100).toFixed(2)}%`;
    el.aiLayer.appendChild(dot);
    setTimeout(() => dot.remove(), 900);
  }
  if (ev.kind === 'swipe' && typeof ev.x2 === 'number' && typeof ev.y2 === 'number') {
    const ns = 'http://www.w3.org/2000/svg';
    const line = document.createElementNS(ns, 'line');
    line.setAttribute('x1', String(ev.x * 1000));
    line.setAttribute('y1', String(ev.y * 1000));
    line.setAttribute('x2', String(ev.x2 * 1000));
    line.setAttribute('y2', String(ev.y2 * 1000));
    line.setAttribute('stroke', '#d98aff');
    line.setAttribute('stroke-width', '8');
    line.setAttribute('stroke-linecap', 'round');
    el.aiSvg.appendChild(line);
    setTimeout(() => line.remove(), 850);
  }
}

function connectEvents() {
  const es = new EventSource(withToken('/api/events'));
  es.addEventListener('ai_action', (e) => {
    try { showAiAction(JSON.parse(e.data)); } catch {}
  });
  es.addEventListener('device_changed', (e) => {
    try {
      const d = JSON.parse(e.data);
      if (d.udid && d.udid !== state.activeUdid) {
        refreshState();
      } else if (d.orientation) {
        state.orientation = d.orientation;
        layoutSimulator();
      }
    } catch {}
  });
  es.addEventListener('build_log', (e) => {
    try {
      const d = JSON.parse(e.data);
      if (d.done) {
        el.btnBuild.disabled = false;
        showBanner(d.line, { kind: d.ok ? 'ok' : 'error', autoHideMs: d.ok ? 3000 : 7000 });
        if (d.ok) refreshState();
      } else {
        showBanner(d.line, { spinning: true });
      }
    } catch {}
  });
  es.addEventListener('app_log', (e) => {
    try {
      const { line } = JSON.parse(e.data);
      el.logOutput.textContent += line + '\n';
      if (el.logOutput.textContent.length > 32000) {
        el.logOutput.textContent = el.logOutput.textContent.slice(-24000);
      }
      el.logOutput.scrollTop = el.logOutput.scrollHeight;
    } catch {}
  });
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
(async function init() {
  try {
    connectEvents();
    await refreshState();
    sc.onWorkspaceChange((uris) => syncWorkspace(uris));
    const initialUris = await sc.getWorkspaceUris().catch(() => []);
    if (initialUris.length) syncWorkspace(initialUris);
  } catch (err) {
    showBanner(`Init error: ${err?.message || err}`, { kind: 'error' });
  }
})();
