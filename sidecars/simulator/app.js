(() => {
  const sc = window.sidecar || {
    conversationId: '',
    fetch: (url, opts) => fetch(url, opts),
    getWorkspaceUris: async () => [],
    onWorkspaceChange: () => () => {},
    agent: { sendMessage: async () => {} },
    ui: {
      setTabTitle: () => {},
      addArtifactComment: () => {},
      removeArtifactComment: () => {},
      onArtifactCommentRemoved: () => () => {},
    },
  };

  const rawSearch = window.__ANTIGRAVITY_SIDECAR_SEARCH__ || window.location.search || '';
  const searchParams = new URLSearchParams(rawSearch && !rawSearch.startsWith('?') ? `?${rawSearch}` : rawSearch);
  const isSnapshotPreview = searchParams.get('snapshot') === '1';
  const forcedTheme = searchParams.get('theme');
  const demoState = searchParams.get('demo') || '';
  const forcedUdid = searchParams.get('udid') || '';
  const sidecarConversationId = (() => {
    if (window.sidecar && typeof window.sidecar.conversationId === 'string' && window.sidecar.conversationId) {
      return window.sidecar.conversationId;
    }
    const inj = window.__ANTIGRAVITY_SIDECAR_CONFIG__;
    if (inj && typeof inj.conversationId === 'string') return inj.conversationId;
    return searchParams.get('conversationId') || '';
  })();

  const sidecarToken = (() => {
    const inj = window.__ANTIGRAVITY_SIDECAR_CONFIG__;
    if (inj && typeof inj.token === 'string') return inj.token;
    return searchParams.get('token') || '';
  })();

  function withToken(url) {
    if (!sidecarToken) return url;
    const sep = url.includes('?') ? '&' : '?';
    return `${url}${sep}token=${encodeURIComponent(sidecarToken)}`;
  }

  function parseApiError(raw) {
    try {
      const obj = JSON.parse(raw);
      if (obj && typeof obj.error === 'string') return obj.error;
    } catch {}
    return raw || 'Request failed';
  }

  async function apiGet(path) {
    const res = await sc.fetch(path, { method: 'GET' });
    if (!res.ok) throw new Error(parseApiError(await res.text()));
    return res.json();
  }

  async function apiPost(path, body = {}) {
    const res = await sc.fetch(path, {
      method: 'POST',
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(parseApiError(await res.text()));
    return res.json();
  }

  // ---------------------------------------------------------------------------
  // Host Theme Sync (Antigravity preload.js + Standalone Default)
  // ---------------------------------------------------------------------------
  function syncThemeFromHost() {
    if (forcedTheme === 'light' || forcedTheme === 'dark') {
      document.documentElement.dataset.theme = forcedTheme;
      return;
    }
    const bg = getComputedStyle(document.documentElement).getPropertyValue('--background').trim();
    if (!bg) {
      if (!document.documentElement.dataset.theme) {
        document.documentElement.dataset.theme = 'dark';
      }
      return;
    }
    const probe = document.createElement('div');
    probe.style.color = bg;
    document.body.appendChild(probe);
    const rgb = getComputedStyle(probe).color.match(/\d+/g);
    probe.remove();
    if (rgb && rgb.length >= 3) {
      const lum = (0.299 * Number(rgb[0]) + 0.587 * Number(rgb[1]) + 0.114 * Number(rgb[2])) / 255;
      document.documentElement.dataset.theme = lum > 0.55 ? 'light' : 'dark';
    }
  }
  window.addEventListener('message', (ev) => {
    if (ev.data && (ev.data.type === 'theme-change' || ev.data.theme)) {
      setTimeout(syncThemeFromHost, 10);
    }
  });

  // ---------------------------------------------------------------------------
  // State
  // ---------------------------------------------------------------------------
  const state = {
    activeUdid: null,
    devices: [],
    apps: [],
    orientation: 1, // 1=portrait, 2=upsideDown, 3=landscapeRight(-90), 4=landscapeLeft(+90)
    appearance: 'light',
    simWindowHidden: false,
    frameless: false,
    chrome: null,
    chromeUdid: null,
    nativeW: 1640,
    nativeH: 2360,
    fps: 0,
    inspectMode: false,
    cmdHeld: false,
    building: false,
    aiActive: false,
    recording: false,
    recordStartedAt: 0,
    pendingCapture: null, // { id, kind, badge, path, baseMessage, selection }
    inputMode: 'text', // 'text' | 'url'
    axItems: [],
    axRootFrame: { width: 820, height: 1180 },
    selectedAx: null,
    workspaceUris: [],
    project: null,
    logsOpen: false,
  };

  const $ = (id) => document.getElementById(id);
  const el = {
    stage: $('stage'),
    horizonCapsule: $('horizon-capsule'),
    deviceTrigger: $('device-trigger'),
    deviceGlyph: $('device-glyph'),
    deviceName: $('device-name'),
    statusDot: $('status-dot'),
    statusWord: $('status-word'),
    btnBezelMode: $('btn-bezel-mode'),
    btnBuild: $('btn-build'),
    iconPlay: $('icon-play'),
    buildRing: $('build-ring'),
    whisperBanner: $('whisper-banner'),
    whisperText: $('whisper-text'),
    deviceSheet: $('device-sheet'),
    appsSection: $('apps-section'),
    appsList: $('apps-list'),
    bootedSection: $('booted-section'),
    bootedList: $('booted-list'),
    availableSection: $('available-section'),
    availableList: $('available-list'),
    emptyState: $('empty-state'),
    emptyTitle: $('empty-title'),
    btnBootNow: $('btn-boot-now'),
    scaler: $('device-scaler'),
    ambientImg: $('ambient-img'),
    rotator: $('device-rotator'),
    chassis: $('hardware-chassis'),
    hwUnder: $('hw-buttons-under'),
    hwOver: $('hw-buttons-over'),
    bezelImg: $('bezel-img'),
    surface: $('screen-surface'),
    streamImg: $('stream-img'),
    shutterFlash: $('shutter-flash'),
    btnCornerRotate: $('btn-corner-rotate'),
    pinchSvg: $('pinch-svg'),
    pinchAxis: $('pinch-axis'),
    finger1: $('finger-1'),
    finger2: $('finger-2'),
    aiSvg: $('ai-svg'),
    aiLayer: $('ai-layer'),
    aiBreadcrumbs: $('ai-breadcrumbs'),
    axLayer: $('ax-layer'),
    lassoBox: $('lasso-box'),
    lassoBadge: $('lasso-badge'),
    axHoverTag: $('ax-hover-tag'),
    axCard: $('ax-card'),
    axRole: $('ax-role'),
    axFrame: $('ax-frame'),
    axTitle: $('ax-title'),
    axId: $('ax-id'),
    axClose: $('ax-close'),
    axTapBtn: $('ax-tap-btn'),
    axCopyBtn: $('ax-copy-btn'),
    axAskBtn: $('ax-ask-btn'),
    logDrawer: $('log-drawer'),
    logFilter: $('log-filter'),
    logClear: $('log-clear'),
    logClose: $('log-close'),
    logOutput: $('log-output'),
    logIndicator: $('log-indicator'),
    magneticDock: $('magnetic-dock'),
    btnHome: $('btn-home'),
    btnRotate: $('btn-rotate'),
    btnInspect: $('btn-inspect'),
    btnType: $('btn-type'),
    btnRecord: $('btn-record'),
    btnShotAi: $('btn-shot-ai'),
    btnMore: $('btn-more'),
    moreMenu: $('more-menu'),
    menuLogs: $('menu-logs'),
    menuSimWin: $('menu-sim-win'),
    inputModeBtn: $('input-mode-btn'),
    typeInput: $('type-input'),
    typeSend: $('type-send'),
    typeClose: $('type-close'),
    captureBadge: $('capture-badge'),
    capturePrompt: $('capture-prompt'),
    captureSend: $('capture-send'),
    captureClose: $('capture-close'),
  };

  // ---------------------------------------------------------------------------
  // Telemetry & Horizon Spectral Aura
  // ---------------------------------------------------------------------------
  let whisperTimer = null;
  let aiPulseTimer = null;
  let recordTickTimer = null;

  function formatDurationClock(ms) {
    const totalSec = Math.max(0, Math.floor(ms / 1000));
    const m = String(Math.floor(totalSec / 60)).padStart(2, '0');
    const s = String(totalSec % 60).padStart(2, '0');
    return `${m}:${s}`;
  }

  function syncHorizonAura() {
    if (state.recording) {
      el.horizonCapsule.dataset.state = 'recording';
    } else if (state.building) {
      el.horizonCapsule.dataset.state = 'building';
    } else if (state.aiActive) {
      el.horizonCapsule.dataset.state = 'ai';
    } else if (state.inspectMode || state.cmdHeld) {
      el.horizonCapsule.dataset.state = 'lens';
    } else {
      el.horizonCapsule.dataset.state = 'idle';
    }
    el.btnInspect.classList.toggle('active', state.inspectMode || state.cmdHeld);
    el.btnRecord.classList.toggle('recording', state.recording);
    el.btnRecord.dataset.tip = state.recording ? 'Stop & Stage to Chat' : 'Record Video → Chat';
    el.surface.classList.toggle('lasso-armed', state.inspectMode || state.cmdHeld);
  }

  function whisper(text, { kind = 'info', ms = 2400 } = {}) {
    clearTimeout(whisperTimer);
    if (!text) {
      el.whisperBanner.classList.add('hidden');
      return;
    }
    el.whisperBanner.className = `whisper-banner ${kind === 'error' ? 'error' : kind === 'ai' ? 'ai' : ''}`;
    el.whisperText.textContent = text;
    if (ms > 0) {
      whisperTimer = setTimeout(() => el.whisperBanner.classList.add('hidden'), ms);
    }
  }

  function flashAiTelemetry(label) {
    clearTimeout(aiPulseTimer);
    state.aiActive = true;
    syncHorizonAura();
    el.statusDot.className = 'status-dot ai';
    el.statusWord.className = 'status-word ai';
    el.statusWord.textContent = 'AI';
    if (label) whisper(label, { kind: 'ai', ms: 2100 });
    aiPulseTimer = setTimeout(() => {
      state.aiActive = false;
      syncHorizonAura();
      updateStatusBadge();
    }, 1900);
  }

  function updateStatusBadge() {
    const cur = state.devices.find((d) => d.udid === state.activeUdid);
    const booted = cur?.state === 'Booted';
    if (state.recording) {
      el.statusDot.className = 'status-dot recording';
      el.statusWord.className = 'status-word recording';
      el.statusWord.textContent = `REC ${formatDurationClock(Date.now() - state.recordStartedAt)}`;
    } else if (!state.aiActive) {
      el.statusDot.className = `status-dot ${booted ? 'online' : 'offline'}`;
      el.statusWord.className = `status-word ${booted ? '' : 'offline'}`;
      el.statusWord.textContent = booted ? 'LIVE' : 'OFF';
    }

    // Sync hardware silhouette (iPhone vs iPad) + orientation rotation
    const isPhone = cur?.family === 'iPhone';
    el.deviceGlyph.innerHTML = isPhone
      ? '<rect x="4.25" y="1.75" width="7.5" height="12.5" rx="2"/><line x1="7" y1="3.4" x2="9" y2="3.4"/>'
      : '<rect x="2.75" y="1.75" width="10.5" height="12.5" rx="2.1"/><line x1="6.75" y1="12.15" x2="9.25" y2="12.15"/>';
    const isLand = state.orientation === 3 || state.orientation === 4;
    el.deviceGlyph.classList.toggle('landscape', isLand);
  }

  function setRecordingUi(recording, startedAt = Date.now()) {
    clearInterval(recordTickTimer);
    state.recording = recording;
    state.recordStartedAt = recording ? startedAt : 0;
    syncHorizonAura();
    updateStatusBadge();
    if (recording && !isSnapshotPreview) {
      recordTickTimer = setInterval(updateStatusBadge, 500);
    }
  }

  function fireShutterFlash() {
    el.shutterFlash.classList.remove('fire');
    void el.shutterFlash.offsetWidth;
    el.shutterFlash.classList.add('fire');
  }

  // ---------------------------------------------------------------------------
  // Apple DeviceKit Hardware Chrome & Layout Sizing
  // ---------------------------------------------------------------------------
  function orientationAngle(o) {
    if (o === 4) return 90;
    if (o === 2) return 180;
    if (o === 3) return -90;
    return 0;
  }

  async function loadDeviceChrome(udid) {
    if (!udid || state.chromeUdid === udid) return;
    state.chromeUdid = udid;
    state.chrome = null;
    el.hwUnder.innerHTML = '';
    el.hwOver.innerHTML = '';
    el.bezelImg.classList.add('hidden');

    try {
      const c = await apiGet(`/api/chrome.json?udid=${encodeURIComponent(udid)}`);
      if (c && c.totalWidth > 0 && c.screenWidth > 0) {
        state.chrome = c;
        renderPhysicalButtons(udid, c);
        await new Promise((resolve) => {
          el.bezelImg.onload = () => {
            if (!state.frameless) el.bezelImg.classList.remove('hidden');
            layoutSimulator();
            resolve();
          };
          el.bezelImg.onerror = resolve;
          el.bezelImg.src = withToken(`/api/bezel.png?udid=${encodeURIComponent(udid)}&buttons=false`);
        });
      }
    } catch {
      state.chrome = null;
    }
    layoutSimulator();
  }

  function mapChromeButtonToHid(name) {
    const n = String(name || '').toLowerCase();
    if (n.includes('power') || n.includes('lock') || n.includes('sleep')) return 'lock';
    if (n.includes('volume') && (n.includes('up') || n.includes('+'))) return 'volume_up';
    if (n.includes('volume') && (n.includes('down') || n.includes('-'))) return 'volume_down';
    if (n.includes('home')) return 'home';
    if (n.includes('action') || n.includes('side')) return 'side_button';
    if (n.includes('siri')) return 'siri';
    return null;
  }

  function renderPhysicalButtons(udid, chrome) {
    el.hwUnder.innerHTML = '';
    el.hwOver.innerHTML = '';
    for (const b of chrome.buttons || []) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'hw-edge-btn';
      btn.title = b.label || b.name;
      btn.style.left = `${b.x}px`;
      btn.style.top = `${b.y}px`;
      btn.style.width = `${b.width}px`;
      btn.style.height = `${b.height}px`;

      const restSrc = withToken(`/api/chrome-button/${encodeURIComponent(b.name)}.png?udid=${encodeURIComponent(udid)}&pressed=false`);
      const downSrc = withToken(`/api/chrome-button/${encodeURIComponent(b.name)}.png?udid=${encodeURIComponent(udid)}&pressed=true`);
      const img = document.createElement('img');
      img.src = restSrc;
      btn.appendChild(img);

      const dx = (b.rolloverOffset?.x ?? 0) - (b.normalOffset?.x ?? 0);
      const dy = (b.rolloverOffset?.y ?? 0) - (b.normalOffset?.y ?? 0);

      btn.onpointerenter = () => {
        btn.style.transform = `translate(${dx * 0.5}px, ${dy * 0.5}px)`;
      };
      btn.onpointerleave = () => {
        img.src = restSrc;
        btn.style.transform = 'translate(0, 0)';
      };
      btn.onpointerdown = (e) => {
        e.stopPropagation();
        img.src = downSrc;
        btn.style.transform = `translate(${-dx * 0.45}px, ${-dy * 0.45}px)`;
        const hidBtn = mapChromeButtonToHid(b.name);
        if (hidBtn) {
          apiPost('/api/input', { type: 'button', data: { button: hidBtn } }).catch(() => {});
        } else {
          whisper(`${b.label || b.name}`, { ms: 1100 });
        }
      };
      btn.onpointerup = () => {
        img.src = restSrc;
        btn.style.transform = 'translate(0, 0)';
      };

      (b.onTop ? el.hwOver : el.hwUnder).appendChild(btn);
    }
  }

  function layoutSimulator() {
    const rect = el.stage.getBoundingClientRect();
    if (rect.width < 40 || rect.height < 40) return;

    const availW = Math.max(100, rect.width - 52);
    const availH = Math.max(120, rect.height - 138);

    const hasKit = Boolean(state.chrome && !state.frameless);
    el.chassis.classList.toggle('devicekit-mode', hasKit);
    el.chassis.classList.toggle('synthetic-bezel', !hasKit && !state.frameless);
    el.chassis.classList.toggle('frameless-mode', state.frameless);
    el.bezelImg.classList.toggle('hidden', !hasKit);
    el.hwUnder.classList.toggle('hidden', !hasKit);
    el.hwOver.classList.toggle('hidden', !hasKit);

    let unrotW;
    let unrotH;

    if (hasKit) {
      const c = state.chrome;
      unrotW = c.totalWidth;
      unrotH = c.totalHeight;
      el.chassis.style.width = `${c.totalWidth}px`;
      el.chassis.style.height = `${c.totalHeight}px`;

      el.bezelImg.style.left = `${c.chromeX}px`;
      el.bezelImg.style.top = `${c.chromeY}px`;
      el.bezelImg.style.width = `${c.chromeWidth}px`;
      el.bezelImg.style.height = `${c.chromeHeight}px`;

      el.surface.style.left = `${c.screenX}px`;
      el.surface.style.top = `${c.screenY}px`;
      el.surface.style.width = `${c.screenWidth}px`;
      el.surface.style.height = `${c.screenHeight}px`;
      el.surface.style.borderRadius = `${c.cornerRadius || 15}px`;
    } else {
      const baseW = 520;
      const aspect = state.nativeH && state.nativeW ? state.nativeH / state.nativeW : 2360 / 1640;
      const baseH = Math.round(baseW * aspect);
      const pad = state.frameless ? 0 : 26;
      el.chassis.style.width = '';
      el.chassis.style.height = '';
      el.surface.style.left = '';
      el.surface.style.top = '';
      el.surface.style.width = `${baseW}px`;
      el.surface.style.height = `${baseH}px`;
      el.surface.style.borderRadius = '';
      unrotW = baseW + pad;
      unrotH = baseH + pad;
    }

    const isLand = state.orientation === 3 || state.orientation === 4;
    const visualW = isLand ? unrotH : unrotW;
    const visualH = isLand ? unrotW : unrotH;
    const scale = Math.min(availW / visualW, availH / visualH, 1.15);

    el.scaler.style.width = `${Math.round(visualW * scale)}px`;
    el.scaler.style.height = `${Math.round(visualH * scale)}px`;
    el.rotator.style.transform = `translate(-50%, -50%) scale(${scale.toFixed(4)}) rotate(${orientationAngle(state.orientation)}deg)`;
    updateStatusBadge();
  }

  new ResizeObserver(layoutSimulator).observe(el.stage);

  // ---------------------------------------------------------------------------
  // Spatial Device & Installed App Matrix Sheet
  // ---------------------------------------------------------------------------
  function escapeHtml(s) {
    return String(s || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function renderDeviceSheet() {
    const cur = state.devices.find((d) => d.udid === state.activeUdid);
    el.deviceName.textContent = cur ? cur.name : 'No Simulator';
    updateStatusBadge();

    const isBooted = cur?.state === 'Booted';
    el.emptyState.classList.toggle('hidden', Boolean(isBooted));
    el.scaler.classList.toggle('hidden', !isBooted);
    if (cur) {
      sc.ui?.setTabTitle?.(cur.name);
      if (!isBooted) el.emptyTitle.textContent = `${cur.name} · Standby`;
    }

    // Installed Apps (Click to Launch + Hover Stop Button)
    el.appsList.innerHTML = '';
    const userApps = state.apps.filter((a) => !a.bundleId.includes('xctrunner'));
    el.appsSection.classList.toggle('hidden', !isBooted || userApps.length === 0);
    for (const app of userApps) {
      const wrap = document.createElement('div');
      wrap.className = 'sheet-row-wrap';

      const launchBtn = document.createElement('button');
      launchBtn.type = 'button';
      launchBtn.className = 'sheet-row';
      const monogram = (app.name || 'A').trim().charAt(0).toUpperCase();
      launchBtn.innerHTML = `
        <span class="row-left">
          <span class="row-monogram">${escapeHtml(monogram)}</span>
          <span class="row-title">${escapeHtml(app.name)}</span>
        </span>
        <span class="row-meta">${escapeHtml(app.version)}</span>
      `;
      launchBtn.onclick = async () => {
        closePopovers();
        whisper(`Launching ${app.name}…`, { ms: 0 });
        try {
          await apiPost('/api/simctl', { cmd: 'launch_app', bundleId: app.bundleId });
          whisper(`${app.name} active`, { ms: 1600 });
        } catch (err) {
          whisper(err.message, { kind: 'error', ms: 3500 });
        }
      };

      const killBtn = document.createElement('button');
      killBtn.type = 'button';
      killBtn.className = 'row-kill-btn';
      killBtn.title = `Terminate ${app.name}`;
      killBtn.innerHTML = '<svg viewBox="0 0 12 12" width="10" height="10" fill="currentColor"><rect x="2.5" y="2.5" width="7" height="7" rx="1.5"/></svg>';
      killBtn.onclick = async (e) => {
        e.stopPropagation();
        await apiPost('/api/simctl', { cmd: 'terminate_app', bundleId: app.bundleId }).catch(() => {});
        whisper(`Stopped ${app.name}`, { ms: 1400 });
      };

      wrap.appendChild(launchBtn);
      wrap.appendChild(killBtn);
      el.appsList.appendChild(wrap);
    }

    const booted = state.devices.filter((d) => d.state === 'Booted');
    const available = state.devices.filter((d) => d.state !== 'Booted');

    const fillDevices = (section, container, list, isOnline) => {
      container.innerHTML = '';
      section.classList.toggle('hidden', list.length === 0);
      for (const d of list) {
        const wrap = document.createElement('div');
        wrap.className = `sheet-row-wrap ${d.udid === state.activeUdid ? 'current' : ''}`;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'sheet-row';
        btn.innerHTML = `
          <span class="row-left">
            <span class="row-dot ${isOnline ? 'booted' : ''}"></span>
            <span class="row-title">${escapeHtml(d.name)}</span>
          </span>
          <span class="row-meta">${escapeHtml(d.runtime.replace(/^iOS\s*/i, ''))}</span>
        `;
        btn.onclick = () => {
          closePopovers();
          selectDevice(d.udid, true);
        };
        wrap.appendChild(btn);
        container.appendChild(wrap);
      }
    };

    fillDevices(el.bootedSection, el.bootedList, booted, true);
    fillDevices(el.availableSection, el.availableList, available, false);
  }

  // ---------------------------------------------------------------------------
  // Live 60 FPS Stream + Static Snapshot Preview + Ambient Backlight
  // ---------------------------------------------------------------------------
  let frameFallbackTimer = null;
  let frameFallbackRunning = false;

  function stopFrameFallback() {
    clearTimeout(frameFallbackTimer);
    frameFallbackRunning = false;
  }

  function syncAmbientSrc(src) {
    if (!src) return;
    el.ambientImg.src = src;
    el.ambientImg.classList.remove('hidden');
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
              syncAmbientSrc(url);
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
      if (isSnapshotPreview) break;
      await new Promise((r) => setTimeout(r, 80));
    }
    if (prevUrl && !isSnapshotPreview) URL.revokeObjectURL(prevUrl);
  }

  function connectStream(udid) {
    if (!udid) return;
    stopFrameFallback();

    if (isSnapshotPreview) {
      const snapUrl = withToken(`/api/frame.jpg?udid=${encodeURIComponent(udid)}&fresh=1&t=${Date.now()}`);
      el.streamImg.onload = () => {
        el.streamImg.classList.remove('hidden');
        syncAmbientSrc(snapUrl);
        if (el.streamImg.naturalWidth > 0 && el.streamImg.naturalHeight > 0) {
          state.nativeW = el.streamImg.naturalWidth;
          state.nativeH = el.streamImg.naturalHeight;
          layoutSimulator();
        }
      };
      el.streamImg.src = snapUrl;
      return;
    }

    let gotFrame = false;
    const streamUrl = withToken(`/api/stream.mjpeg?udid=${encodeURIComponent(udid)}&t=${Date.now()}`);
    el.streamImg.onload = () => {
      gotFrame = true;
      clearTimeout(frameFallbackTimer);
      el.streamImg.classList.remove('hidden');
      syncAmbientSrc(withToken(`/api/frame.jpg?udid=${encodeURIComponent(udid)}&t=${Date.now()}`));
      if (el.streamImg.naturalWidth > 0 && el.streamImg.naturalHeight > 0) {
        state.nativeW = el.streamImg.naturalWidth;
        state.nativeH = el.streamImg.naturalHeight;
        layoutSimulator();
      }
    };
    el.streamImg.onerror = () => {
      if (!gotFrame && state.activeUdid === udid) runFrameFallbackLoop(udid);
    };
    el.streamImg.src = streamUrl;
    frameFallbackTimer = setTimeout(() => {
      if (!gotFrame && state.activeUdid === udid) runFrameFallbackLoop(udid);
    }, 1200);
  }

  async function refreshState() {
    const stateUrl = forcedUdid ? `/api/state?udid=${encodeURIComponent(forcedUdid)}` : '/api/state';
    const data = await apiGet(stateUrl);
    const prevUdid = state.activeUdid;
    state.activeUdid = data.activeUdid;
    state.devices = data.devices || [];
    state.apps = data.apps || [];
    state.orientation = data.orientation || 1;
    state.appearance = data.appearance || 'light';
    state.simWindowHidden = Boolean(data.simWindowHidden);
    state.fps = data.screenInfo?.fps || 0;
    if (data.recording?.startedAt && !state.recording) {
      setRecordingUi(true, data.recording.startedAt);
    } else if (!data.recording && state.recording && !demoState) {
      setRecordingUi(false);
    }
    el.menuSimWin.querySelector('span').textContent = state.simWindowHidden
      ? 'Show Simulator.app'
      : 'Hide Simulator.app';

    if (data.screenInfo?.pixelWidth && data.screenInfo?.pixelHeight) {
      state.nativeW = data.screenInfo.pixelWidth;
      state.nativeH = data.screenInfo.pixelHeight;
    }

    renderDeviceSheet();

    const cur = state.devices.find((d) => d.udid === state.activeUdid);
    if (cur?.state === 'Booted') {
      await loadDeviceChrome(cur.udid);
      if (prevUdid !== cur.udid || el.streamImg.classList.contains('hidden')) {
        connectStream(cur.udid);
      }
    } else {
      layoutSimulator();
    }
  }

  async function selectDevice(udid, bootIfNeeded = true) {
    if (!udid) return;
    el.statusDot.className = 'status-dot booting';
    el.statusWord.className = 'status-word booting';
    el.statusWord.textContent = 'BOOT';
    try {
      const res = await apiPost('/api/select', { udid, bootIfNeeded });
      state.activeUdid = res.activeUdid;
      state.orientation = res.orientation || 1;
      state.chromeUdid = null;
      await refreshState();
      connectStream(state.activeUdid);
      whisper('');
    } catch (err) {
      whisper(err.message, { kind: 'error', ms: 4000 });
      updateStatusBadge();
    }
  }

  el.btnBootNow.onclick = () => selectDevice(state.activeUdid, true);

  // ---------------------------------------------------------------------------
  // Coordinate Geometry, Touch, Option-Pinch, Wheel & Spatial Lasso-to-Chat!
  // ---------------------------------------------------------------------------
  let activePointerId = null;
  let isAltPinch = false;
  let isLassoGesture = false;
  let lassoStart = null;
  let lassoStartClient = null;
  let activeEdge = 0;
  let lastMoveSent = 0;

  function clientToNormalized(clientX, clientY) {
    const r = el.surface.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    const dx = clientX - cx;
    const dy = clientY - cy;

    const rad = (-orientationAngle(state.orientation) * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const ux = dx * cos - dy * sin;
    const uy = dx * sin + dy * cos;

    const isLand = state.orientation === 3 || state.orientation === 4;
    const unrotW = el.surface.offsetWidth || 520;
    const unrotH = el.surface.offsetHeight || 740;
    const scale = isLand ? r.width / unrotH : r.width / unrotW;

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
      el.pinchSvg.classList.add('hidden');
      return;
    }
    el.finger1.style.left = `${(p1.x * 100).toFixed(2)}%`;
    el.finger1.style.top = `${(p1.y * 100).toFixed(2)}%`;
    el.finger1.classList.remove('hidden');
    if (p2) {
      el.finger2.style.left = `${(p2.x * 100).toFixed(2)}%`;
      el.finger2.style.top = `${(p2.y * 100).toFixed(2)}%`;
      el.finger2.classList.remove('hidden');
      el.pinchAxis.setAttribute('x1', String(p1.x * 1000));
      el.pinchAxis.setAttribute('y1', String(p1.y * 1000));
      el.pinchAxis.setAttribute('x2', String(p2.x * 1000));
      el.pinchAxis.setAttribute('y2', String(p2.y * 1000));
      el.pinchSvg.classList.remove('hidden');
    } else {
      el.finger2.classList.add('hidden');
      el.pinchSvg.classList.add('hidden');
    }
  }

  // Upright Canvas Crop from Physical Normalized Rect [0..1]
  function cropPhysicalRectToDataUrl(rectPct, padPct = 0) {
    const img = el.streamImg;
    if (!img || !img.naturalWidth || !img.naturalHeight) return null;
    const W = img.naturalWidth;
    const H = img.naturalHeight;

    const left = Math.max(0, rectPct.left - padPct);
    const top = Math.max(0, rectPct.top - padPct);
    const right = Math.min(1, rectPct.left + rectPct.width + padPct);
    const bottom = Math.min(1, rectPct.top + rectPct.height + padPct);

    const sx = Math.round(left * W);
    const sy = Math.round(top * H);
    const sw = Math.max(12, Math.round((right - left) * W));
    const sh = Math.max(12, Math.round((bottom - top) * H));

    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    const o = state.orientation;

    if (o === 4) {
      canvas.width = sh;
      canvas.height = sw;
      ctx.translate(sh, 0);
      ctx.rotate(Math.PI / 2);
    } else if (o === 3) {
      canvas.width = sh;
      canvas.height = sw;
      ctx.translate(0, sw);
      ctx.rotate(-Math.PI / 2);
    } else if (o === 2) {
      canvas.width = sw;
      canvas.height = sh;
      ctx.translate(sw, sh);
      ctx.rotate(Math.PI);
    } else {
      canvas.width = sw;
      canvas.height = sh;
    }

    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
    return canvas.toDataURL('image/png');
  }

  async function commitSpatialLasso(rectPct) {
    fireShutterFlash();
    try {
      // Ensure fresh AX tree so overlapping SwiftUI elements are included
      if (!state.axItems.length) {
        await fetchAxTree();
      }
      const hits = state.axItems
        .filter((entry) => {
          const b = entry.pct;
          const cx = b.left + b.width / 2;
          const cy = b.top + b.height / 2;
          const insideCenter =
            cx >= rectPct.left &&
            cx <= rectPct.left + rectPct.width &&
            cy >= rectPct.top &&
            cy <= rectPct.top + rectPct.height;
          if (insideCenter) return true;
          const ix = Math.max(0, Math.min(b.left + b.width, rectPct.left + rectPct.width) - Math.max(b.left, rectPct.left));
          const iy = Math.max(0, Math.min(b.top + b.height, rectPct.top + rectPct.height) - Math.max(b.top, rectPct.top));
          const overlap = (ix * iy) / Math.max(0.0001, b.width * b.height);
          return overlap >= 0.45;
        })
        .sort((a, b) => a.item.frame.width * a.item.frame.height - b.item.frame.width * b.item.frame.height)
        .slice(0, 6);

      const dataUrl = cropPhysicalRectToDataUrl(rectPct, 0.008);
      let savedPath = '';
      if (dataUrl) {
        const res = await apiPost('/api/simctl', { cmd: 'region_save', dataUrl, conversationId: sidecarConversationId });
        savedPath = res.path || '';
      }

      const rw = state.axRootFrame.width || 820;
      const rh = state.axRootFrame.height || 1180;
      const summaryNodes = hits
        .map(({ item }) => {
          const role = (item.role || 'View').replace(/^AX/, '');
          const lbl = item.label || item.title || item.value || '';
          const id = item.identifier ? ` #${item.identifier}` : '';
          const f = item.frame;
          return `${role}${lbl ? ` "${lbl.slice(0, 36)}"` : ''}${id} (${Math.round(f.x)},${Math.round(f.y)} ${Math.round(f.width)}×${Math.round(f.height)}pt)`;
        })
        .join('; ');

      const approxW = Math.round(rectPct.width * rw);
      const approxH = Math.round(rectPct.height * rh);
      const parts = [
        `[iOS Simulator Region Selection (${approxW}×${approxH}pt)]`,
        savedPath ? `crop: ${savedPath}` : '',
        summaryNodes ? `elements: ${summaryNodes}` : '',
      ].filter(Boolean);

      stageCaptureToChat({
        kind: 'lasso',
        badge: `LASSO ${approxW}×${approxH}`,
        path: savedPath,
        baseMessage: parts.join(' — '),
        selection: summaryNodes || `${approxW}×${approxH}pt`,
        whisperLabel: `Region + ${hits.length} view${hits.length === 1 ? '' : 's'} staged → Chat`,
      });
    } catch (err) {
      whisper(err.message, { kind: 'error', ms: 3200 });
    }
  }

  el.surface.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    closePopovers();
    el.stage.focus();

    // Spatial Lasso Trigger: Cmd+Drag anywhere OR Drag inside Spatial Lens mode
    if (e.metaKey || state.inspectMode) {
      e.preventDefault();
      el.surface.setPointerCapture(e.pointerId);
      activePointerId = e.pointerId;
      isLassoGesture = true;
      lassoStart = clientToNormalized(e.clientX, e.clientY);
      lassoStartClient = { x: e.clientX, y: e.clientY };
      el.lassoBox.classList.add('hidden');
      return;
    }

    e.preventDefault();
    el.surface.setPointerCapture(e.pointerId);
    activePointerId = e.pointerId;
    isLassoGesture = false;

    const p = clientToNormalized(e.clientX, e.clientY);
    isAltPinch = e.altKey;

    if (isAltPinch) {
      const m = { x: 1 - p.x, y: 1 - p.y };
      showFingers(p, m);
      apiPost('/api/input', { type: 'pinch', data: { phase: 'begin', x1: p.x, y1: p.y, x2: m.x, y2: m.y } }).catch(() => {});
    } else {
      activeEdge = 0;
      const o = state.orientation;
      if (o === 4) {
        if (p.x >= 0.94) activeEdge = 4;
        else if (p.x <= 0.04) activeEdge = 1;
      } else if (o === 3) {
        if (p.x <= 0.06) activeEdge = 1;
        else if (p.x >= 0.96) activeEdge = 4;
      } else if (o === 2) {
        if (p.y <= 0.06) activeEdge = 2;
        else if (p.y >= 0.96) activeEdge = 3;
      } else {
        if (p.y >= 0.94) activeEdge = 3;
        else if (p.y <= 0.03) activeEdge = 2;
      }
      showFingers(p);
      apiPost('/api/input', {
        type: 'touch',
        data: { phase: 'begin', x: p.x, y: p.y, ...(activeEdge ? { edge: activeEdge } : {}) },
      }).catch(() => {});
    }
  });

  el.surface.addEventListener('pointermove', (e) => {
    if (isLassoGesture && activePointerId === e.pointerId && lassoStart) {
      const dist = Math.hypot(e.clientX - lassoStartClient.x, e.clientY - lassoStartClient.y);
      if (dist < 8) return;
      const cur = clientToNormalized(e.clientX, e.clientY);
      const left = Math.min(lassoStart.x, cur.x);
      const top = Math.min(lassoStart.y, cur.y);
      const width = Math.abs(cur.x - lassoStart.x);
      const height = Math.abs(cur.y - lassoStart.y);

      el.lassoBox.style.left = `${(left * 100).toFixed(2)}%`;
      el.lassoBox.style.top = `${(top * 100).toFixed(2)}%`;
      el.lassoBox.style.width = `${(width * 100).toFixed(2)}%`;
      el.lassoBox.style.height = `${(height * 100).toFixed(2)}%`;

      const rw = state.axRootFrame.width || 820;
      const rh = state.axRootFrame.height || 1180;
      const isLand = state.orientation === 3 || state.orientation === 4;
      const ptW = Math.round((isLand ? height : width) * rw);
      const ptH = Math.round((isLand ? width : height) * rh);
      el.lassoBadge.textContent = `${ptW} × ${ptH} pt`;
      el.lassoBadge.style.transform = `rotate(${-orientationAngle(state.orientation)}deg)`;
      el.lassoBox.classList.remove('hidden');
      el.axHoverTag.classList.add('hidden');
      return;
    }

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

    if (isLassoGesture && lassoStart) {
      const dist = Math.hypot(e.clientX - lassoStartClient.x, e.clientY - lassoStartClient.y);
      const cur = clientToNormalized(e.clientX, e.clientY);
      const rectPct = {
        left: Math.min(lassoStart.x, cur.x),
        top: Math.min(lassoStart.y, cur.y),
        width: Math.abs(cur.x - lassoStart.x),
        height: Math.abs(cur.y - lassoStart.y),
      };
      el.lassoBox.classList.add('hidden');
      activePointerId = null;
      isLassoGesture = false;
      lassoStart = null;

      if (dist >= 14 && rectPct.width > 0.015 && rectPct.height > 0.015) {
        commitSpatialLasso(rectPct);
      } else if (state.inspectMode) {
        // Click without drag inside Spatial Lens: select smallest AX node at click point
        pickAxAtNormalizedPoint(cur);
      }
      return;
    }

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

  let wheelBusy = false;
  el.surface.addEventListener(
    'wheel',
    async (e) => {
      if (state.inspectMode || wheelBusy) return;
      e.preventDefault();
      wheelBusy = true;
      const start = clientToNormalized(e.clientX, e.clientY);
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
      setTimeout(() => {
        wheelBusy = false;
      }, 70);
    },
    { passive: false },
  );

  // ---------------------------------------------------------------------------
  // Hardware Keyboard + Global Cmd Shortcuts + Inline Morphed Input Dock
  // ---------------------------------------------------------------------------
  const CODE_TO_HID = {
    Backspace: 42, Tab: 43, Enter: 40, Escape: 41, Space: 44,
    Minus: 45, Equal: 46, BracketLeft: 47, BracketRight: 48, Backslash: 49,
    Semicolon: 51, Quote: 52, Backquote: 53, Comma: 54, Period: 55, Slash: 56,
    ArrowRight: 79, ArrowLeft: 80, ArrowDown: 81, ArrowUp: 82, Delete: 76,
  };
  for (let i = 0; i < 26; i++) CODE_TO_HID[`Key${String.fromCharCode(65 + i)}`] = 4 + i;
  ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'].forEach((d, idx) => {
    CODE_TO_HID[`Digit${d}`] = 30 + idx;
  });

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Meta' && !state.cmdHeld) {
      state.cmdHeld = true;
      syncHorizonAura();
    }
    if (e.metaKey && !e.shiftKey && e.code === 'KeyL') {
      e.preventDefault();
      toggleLogs();
      return;
    }
    if (e.metaKey && !e.shiftKey && e.code === 'KeyU') {
      e.preventDefault();
      openInlineInput('url');
      return;
    }
    if (e.metaKey && !e.shiftKey && e.code === 'KeyK') {
      e.preventDefault();
      openInlineInput('text');
      return;
    }
    if (e.key === 'Escape') {
      if (el.magneticDock.dataset.mode === 'input') {
        closeInlineInput();
      } else if (el.magneticDock.dataset.mode === 'capture') {
        closeCaptureComposer();
      } else if (state.inspectMode) {
        toggleSpatialLens(false);
      }
      closePopovers();
    }
  });

  window.addEventListener('keyup', (e) => {
    if (e.key === 'Meta' && state.cmdHeld) {
      state.cmdHeld = false;
      syncHorizonAura();
    }
  });
  window.addEventListener('blur', () => {
    if (state.cmdHeld) {
      state.cmdHeld = false;
      syncHorizonAura();
    }
  });

  el.stage.addEventListener('keydown', (e) => {
    if (document.activeElement !== el.stage) return;
    if (e.metaKey && e.shiftKey && e.code === 'KeyH') {
      e.preventDefault();
      apiPost('/api/input', { type: 'button', data: { button: 'home' } }).catch(() => {});
      return;
    }
    if (e.metaKey || e.ctrlKey) return;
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
      whisper('Pasted to simulator');
    }
  });

  function syncInputModeUi() {
    const isUrl = state.inputMode === 'url';
    el.inputModeBtn.textContent = isUrl ? 'URL' : 'Aa';
    el.inputModeBtn.classList.toggle('url-mode', isUrl);
    el.typeInput.placeholder = isUrl
      ? 'Open URL or deep link (https://, myapp://)…'
      : 'Type text, 中文, or Emoji…';
  }

  function openInlineInput(mode = 'text') {
    closePopovers();
    state.inputMode = mode;
    syncInputModeUi();
    if (mode === 'url' && !el.typeInput.value) {
      el.typeInput.value = 'https://';
    } else if (mode === 'text' && el.typeInput.value === 'https://') {
      el.typeInput.value = '';
    }
    el.magneticDock.dataset.mode = 'input';
    setTimeout(() => {
      el.typeInput.focus();
      if (mode === 'url') el.typeInput.select();
    }, 20);
  }

  function closeInlineInput() {
    el.magneticDock.dataset.mode = 'resting';
    el.typeInput.value = '';
    el.stage.focus();
  }

  el.inputModeBtn.onclick = (e) => {
    e.stopPropagation();
    state.inputMode = state.inputMode === 'text' ? 'url' : 'text';
    syncInputModeUi();
    el.typeInput.focus();
  };

  async function submitInlineInput() {
    const val = el.typeInput.value.trim();
    if (!val) {
      closeInlineInput();
      return;
    }
    el.typeInput.value = '';
    if (state.inputMode === 'url') {
      closeInlineInput();
      await apiPost('/api/simctl', { cmd: 'open_url', url: val });
      whisper(`Opened ${val}`);
    } else {
      await apiPost('/api/input', { type: 'type_text', text: val });
      whisper('Sent text to simulator', { ms: 1400 });
    }
  }

  el.typeSend.onclick = submitInlineInput;
  el.typeClose.onclick = closeInlineInput;
  el.typeInput.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') {
      e.preventDefault();
      closeInlineInput();
    } else if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      submitInlineInput();
    }
  });

  // ---------------------------------------------------------------------------
  // Aerospace Spatial AI Lens (X-Ray Accessibility Wireframes)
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

  function logicalRectToPhysicalPct(frame, rootFrame) {
    const rw = rootFrame.width || 820;
    const rh = rootFrame.height || 1180;
    const nx = frame.x / rw;
    const ny = frame.y / rh;
    const nw = frame.width / rw;
    const nh = frame.height / rh;

    if (state.orientation === 4) return { left: ny, top: 1 - nx - nw, width: nh, height: nw };
    if (state.orientation === 3) return { left: 1 - ny - nh, top: nx, width: nh, height: nw };
    if (state.orientation === 2) return { left: 1 - nx - nw, top: 1 - ny - nh, width: nw, height: nh };
    return { left: nx, top: ny, width: nw, height: nh };
  }

  async function fetchAxTree() {
    const axUrl = state.activeUdid ? `/api/ax?udid=${encodeURIComponent(state.activeUdid)}` : '/api/ax';
    const tree = await apiGet(axUrl);
    const rootFrame = tree?.[0]?.frame || { width: 820, height: 1180 };
    state.axRootFrame = rootFrame;
    const flat = flattenAx(tree).sort((a, b) => b.frame.width * b.frame.height - a.frame.width * a.frame.height);
    state.axItems = flat.map((item) => ({
      item,
      pct: logicalRectToPhysicalPct(item.frame, rootFrame),
    }));
    return state.axItems;
  }

  async function loadAxOverlay() {
    el.axLayer.innerHTML = '';
    el.axHoverTag.classList.add('hidden');
    try {
      const entries = await fetchAxTree();
      for (const entry of entries) {
        const { item, pct } = entry;
        const box = document.createElement('div');
        box.className = 'ax-box';
        box.dataset.axIndex = String(entries.indexOf(entry));
        box.style.left = `${(pct.left * 100).toFixed(2)}%`;
        box.style.top = `${(pct.top * 100).toFixed(2)}%`;
        box.style.width = `${(pct.width * 100).toFixed(2)}%`;
        box.style.height = `${(pct.height * 100).toFixed(2)}%`;

        box.onpointerenter = (e) => {
          if (isLassoGesture) return;
          const lbl = item.label || item.title || item.identifier || '';
          el.axHoverTag.textContent = `${(item.role || 'View').replace(/^AX/, '')}${lbl ? ` · ${lbl.slice(0, 28)}` : ''} · ${Math.round(item.frame.width)}×${Math.round(item.frame.height)}`;
          el.axHoverTag.style.left = `${Math.min(window.innerWidth - 205, e.clientX + 12)}px`;
          el.axHoverTag.style.top = `${Math.max(8, e.clientY - 28)}px`;
          el.axHoverTag.classList.remove('hidden');
        };
        box.onpointerleave = () => el.axHoverTag.classList.add('hidden');
        entry.dom = box;
        el.axLayer.appendChild(box);
      }
    } catch (err) {
      whisper(err.message, { kind: 'error' });
    }
  }

  function pickAxAtNormalizedPoint(p) {
    if (!state.axItems.length) return;
    const hits = state.axItems.filter(({ pct }) => (
      p.x >= pct.left &&
      p.x <= pct.left + pct.width &&
      p.y >= pct.top &&
      p.y <= pct.top + pct.height
    ));
    if (!hits.length) return;
    // Smallest area element wins
    const winner = hits[hits.length - 1];
    el.axLayer.querySelectorAll('.ax-box.selected').forEach((b) => b.classList.remove('selected'));
    winner.dom?.classList.add('selected');
    selectAxNode(winner.item, winner.pct);
  }

  function selectAxNode(item, pct) {
    state.selectedAx = { item, pct };
    el.axRole.textContent = (item.role || 'Element').replace(/^AX/, '');
    const f = item.frame;
    el.axFrame.textContent = `${Math.round(f.x)},${Math.round(f.y)} · ${Math.round(f.width)}×${Math.round(f.height)}pt`;
    el.axTitle.textContent = item.label || item.title || item.value || 'Unlabeled View';
    el.axId.textContent = item.identifier ? `#${item.identifier}` : '';
    el.axId.classList.toggle('hidden', !item.identifier);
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
    setTimeout(() => {
      if (state.inspectMode) loadAxOverlay();
    }, 360);
  };
  el.axCopyBtn.onclick = () => {
    if (!state.selectedAx) return;
    const { item } = state.selectedAx;
    navigator.clipboard?.writeText(
      JSON.stringify(
        {
          role: item.role,
          label: item.label,
          identifier: item.identifier,
          frame: item.frame,
        },
        null,
        2,
      ),
    );
    whisper('Copied element JSON');
  };
  el.axAskBtn.onclick = async () => {
    if (!state.selectedAx) return;
    fireShutterFlash();
    const { item, pct } = state.selectedAx;
    let savedPath = '';
    try {
      const dataUrl = cropPhysicalRectToDataUrl(pct, 0.018);
      if (dataUrl) {
        const saved = await apiPost('/api/simctl', { cmd: 'region_save', dataUrl, conversationId: sidecarConversationId });
        savedPath = saved.path || '';
      }
    } catch {}
    const cropPart = savedPath ? ` — crop: ${savedPath}` : '';
    const msg = `[iOS Simulator Element] role=${item.role}, label=${JSON.stringify(item.label)}, id=${JSON.stringify(item.identifier)}, frame=(${Math.round(item.frame.x)}, ${Math.round(item.frame.y)}, ${Math.round(item.frame.width)}x${Math.round(item.frame.height)}pt)${cropPart}`;
    el.axCard.classList.add('hidden');
    stageCaptureToChat({
      kind: 'lasso',
      badge: (item.role || 'VIEW').replace(/^AX/, '').toUpperCase().slice(0, 10),
      path: savedPath,
      baseMessage: msg,
      selection: `${item.role} ${item.label || item.identifier || ''}`.trim(),
      whisperLabel: 'Element staged → Chat',
    });
  };

  function toggleSpatialLens(force) {
    state.inspectMode = typeof force === 'boolean' ? force : !state.inspectMode;
    syncHorizonAura();
    el.axLayer.classList.toggle('hidden', !state.inspectMode);
    el.axHoverTag.classList.add('hidden');
    if (state.inspectMode) {
      loadAxOverlay();
      whisper('Spatial Lens · Click view or drag lasso → Chat', { kind: 'ai', ms: 2500 });
    } else {
      el.axCard.classList.add('hidden');
    }
  }

  // ---------------------------------------------------------------------------
  // Dock, Horizon & Studio Actions
  // ---------------------------------------------------------------------------
  const ROTATION_ORDER = [1, 4, 2, 3];
  let rotateAnimTimer = null;
  function stepRotation(delta) {
    const idx = ROTATION_ORDER.indexOf(state.orientation);
    const next = ROTATION_ORDER[((idx < 0 ? 0 : idx) + delta + 4) % 4];
    state.orientation = next;
    el.rotator.classList.add('rotating');
    clearTimeout(rotateAnimTimer);
    rotateAnimTimer = setTimeout(() => el.rotator.classList.remove('rotating'), 230);
    layoutSimulator();
    apiPost('/api/input', { type: 'orientation', data: { orientation: next } }).catch(() => {});
    if (state.inspectMode) setTimeout(loadAxOverlay, 340);
  }

  // Trigger on pointerdown (0ms mouse-down response instead of ~90ms mouse-up lag)
  el.btnCornerRotate.onpointerdown = (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    stepRotation(e.shiftKey ? -1 : 1);
  };
  el.btnCornerRotate.oncontextmenu = (e) => {
    e.preventDefault();
    stepRotation(-1);
  };
  el.btnRotate.onpointerdown = (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    stepRotation(e.shiftKey ? -1 : 1);
  };

  let lastHomeDown = 0;
  el.btnHome.onpointerdown = (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const now = performance.now();
    const isDouble = now - lastHomeDown < 280;
    lastHomeDown = now;
    apiPost('/api/input', { type: 'button', data: { button: isDouble ? 'app_switcher' : 'home' } }).catch(() => {});
  };

  // ---------------------------------------------------------------------------
  // Stage & Send Capture (Video / Snapshot / Spatial Lasso) -> Main Chat
  // ---------------------------------------------------------------------------
  function stageCaptureToChat({ kind, badge, path, baseMessage, selection = '', immediate = false, whisperLabel = '' }) {
    const curDev = state.devices.find((d) => d.udid === state.activeUdid);
    const devTitle = curDev ? curDev.name : 'iOS Simulator';

    if (path) {
      navigator.clipboard?.writeText(path).catch(() => {});
    }

    if (immediate) {
      sc.agent.sendMessage(baseMessage).catch(() => {});
      whisper(whisperLabel || 'Sent to Chat', { kind: 'ai' });
      return;
    }

    // Remove previous unsent staged comment if replacing with a fresh capture
    if (state.pendingCapture?.id) {
      try { sc.ui?.removeArtifactComment?.(state.pendingCapture.id); } catch {}
    }

    const id = `ios-sim-${Date.now()}`;
    state.pendingCapture = { id, kind, badge, path, baseMessage, selection };

    // 1. Stage pending attachment chip directly into Antigravity's main chat composer
    if (path) {
      try {
        sc.ui?.addArtifactComment?.({
          id,
          uri: `file://${path}`,
          comment: baseMessage,
          selection: selection || `${devTitle} (${badge})`,
          pageTitle: `${devTitle} · ${badge}`,
          sidecarViewLink: 'sidecar://ios-simulator/simulator/',
          ...(sidecarConversationId ? { fallbackConversationId: sidecarConversationId } : {}),
        });
      } catch {}
    }

    // 2. Morph bottom dock inline so developer can type bug prompt & press Enter (or type in left main chat)
    el.captureBadge.textContent = badge;
    el.captureBadge.className = `capture-badge ${kind === 'video' ? 'video' : kind === 'lasso' ? 'lasso' : ''}`;
    el.capturePrompt.value = '';
    el.magneticDock.dataset.mode = 'capture';
    whisper(whisperLabel || 'Staged to Chat · Type prompt or press Enter', { kind: 'ai', ms: 3000 });
    setTimeout(() => el.capturePrompt.focus(), 20);
  }

  function closeCaptureComposer() {
    el.magneticDock.dataset.mode = 'resting';
    el.capturePrompt.value = '';
    el.stage.focus();
  }

  async function submitCaptureComposer() {
    const cap = state.pendingCapture;
    if (!cap) {
      closeCaptureComposer();
      return;
    }
    const prompt = el.capturePrompt.value.trim();
    state.pendingCapture = null;
    try { sc.ui?.removeArtifactComment?.(cap.id); } catch {}
    closeCaptureComposer();

    const msg = prompt ? `${cap.baseMessage}\n\n${prompt}` : cap.baseMessage;
    try {
      await sc.agent.sendMessage(msg);
      whisper('Sent to Main Chat', { kind: 'ai' });
    } catch (err) {
      whisper(err.message, { kind: 'error' });
    }
  }

  el.captureSend.onclick = submitCaptureComposer;
  el.captureClose.onclick = closeCaptureComposer;
  el.capturePrompt.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') {
      e.preventDefault();
      closeCaptureComposer();
    } else if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      submitCaptureComposer();
    }
  });

  // Auto-collapse inline capture bar when user sends or removes the staged chip from Main Chat
  sc.ui?.onArtifactCommentRemoved?.((removedId) => {
    if (state.pendingCapture && state.pendingCapture.id === removedId) {
      state.pendingCapture = null;
      if (el.magneticDock.dataset.mode === 'capture') {
        closeCaptureComposer();
      }
    }
  });

  el.btnRecord.onclick = async (e) => {
    e.stopPropagation();
    closePopovers();
    if (!state.recording) {
      try {
        const res = await apiPost('/api/simctl', {
          cmd: 'record_start',
          conversationId: sidecarConversationId,
        });
        setRecordingUi(true, res.startedAt || Date.now());
        whisper('Recording video… Click ■ to finish', { ms: 2200 });
      } catch (err) {
        setRecordingUi(false);
        whisper(err.message, { kind: 'error', ms: 3800 });
      }
    } else {
      el.btnRecord.disabled = true;
      whisper('Finalizing MP4 video…', { ms: 0 });
      try {
        const res = await apiPost('/api/simctl', { cmd: 'record_stop' });
        setRecordingUi(false);
        const durLabel = `${res.durationSec || 1}s`;
        stageCaptureToChat({
          kind: 'video',
          badge: `VIDEO ${durLabel}`,
          path: res.path,
          baseMessage: `[iOS Simulator Bug Recording (${durLabel} H.264 MP4)]: ${res.path}`,
          selection: `Screen recording (${durLabel})`,
          immediate: e.shiftKey,
          whisperLabel: `Recorded ${durLabel} MP4 → Staged to Chat`,
        });
      } catch (err) {
        setRecordingUi(false);
        whisper(err.message, { kind: 'error', ms: 3800 });
      } finally {
        el.btnRecord.disabled = false;
      }
    }
  };

  el.btnShotAi.onclick = async (e) => {
    fireShutterFlash();
    try {
      const res = await apiPost('/api/simctl', { cmd: 'screenshot_save', conversationId: sidecarConversationId });
      stageCaptureToChat({
        kind: 'frame',
        badge: 'FRAME',
        path: res.path,
        baseMessage: `[iOS Simulator Snapshot]: ${res.path}`,
        selection: 'Full-frame simulator snapshot',
        immediate: e.shiftKey,
        whisperLabel: 'Frame staged → Chat',
      });
    } catch (err) {
      whisper(err.message, { kind: 'error' });
    }
  };

  async function toggleAppearance() {
    const next = state.appearance === 'dark' ? 'light' : 'dark';
    state.appearance = next;
    await apiPost('/api/simctl', { cmd: 'appearance', mode: next });
    whisper(`iOS Appearance → ${next}`);
  }

  el.btnType.onclick = (e) => {
    e.stopPropagation();
    openInlineInput('text');
  };

  el.btnInspect.onclick = (e) => {
    e.stopPropagation();
    toggleSpatialLens();
  };

  el.btnBezelMode.onclick = () => {
    state.frameless = !state.frameless;
    el.btnBezelMode.classList.toggle('active', state.frameless);
    layoutSimulator();
  };

  async function toggleLogs(force) {
    state.logsOpen = typeof force === 'boolean' ? force : !state.logsOpen;
    el.logIndicator.classList.toggle('hidden', !state.logsOpen);
    el.logDrawer.classList.toggle('hidden', !state.logsOpen);
    el.menuLogs.querySelector('span').textContent = state.logsOpen
      ? 'Hide os_log Console'
      : 'Live os_log Console';
    if (state.logsOpen) {
      if (!el.logFilter.value && state.project?.defaultScheme) {
        el.logFilter.value = state.project.defaultScheme;
      }
      await apiPost('/api/simctl', { cmd: 'logs_start', filter: el.logFilter.value });
    } else {
      await apiPost('/api/simctl', { cmd: 'logs_stop' });
    }
  }

  el.logFilter.onchange = () => {
    if (state.logsOpen) apiPost('/api/simctl', { cmd: 'logs_start', filter: el.logFilter.value });
  };
  el.logClear.onclick = () => {
    el.logOutput.textContent = '';
  };
  el.logClose.onclick = () => toggleLogs(false);

  // Popovers
  function closePopovers() {
    el.deviceSheet.classList.add('hidden');
    el.deviceTrigger.setAttribute('aria-expanded', 'false');
    el.moreMenu.classList.add('hidden');
    el.btnMore.classList.remove('active', 'menu-open');
  }

  el.deviceTrigger.onclick = (e) => {
    e.stopPropagation();
    const opening = el.deviceSheet.classList.contains('hidden');
    closePopovers();
    if (opening) {
      el.deviceSheet.classList.remove('hidden');
      el.deviceTrigger.setAttribute('aria-expanded', 'true');
    }
  };

  el.btnMore.onclick = (e) => {
    e.stopPropagation();
    const opening = el.moreMenu.classList.contains('hidden');
    closePopovers();
    if (opening) {
      el.moreMenu.classList.remove('hidden');
      el.btnMore.classList.add('active', 'menu-open');
    }
  };

  el.deviceSheet.onclick = (e) => e.stopPropagation();
  el.moreMenu.onclick = async (e) => {
    e.stopPropagation();
    const btn = e.target.closest('button[data-cmd]');
    if (!btn) return;
    const cmd = btn.dataset.cmd;
    closePopovers();

    if (cmd === 'toggle-logs') {
      await toggleLogs();
    } else if (cmd === 'open-url') {
      openInlineInput('url');
    } else if (cmd === 'app-switcher') {
      await apiPost('/api/input', { type: 'button', data: { button: 'app_switcher' } });
    } else if (cmd === 'lock-btn') {
      await apiPost('/api/input', { type: 'button', data: { button: 'lock' } });
    } else if (cmd === 'toggle-appearance') {
      await toggleAppearance();
    } else if (cmd === 'clean-status') {
      await apiPost('/api/simctl', { cmd: 'status_bar', mode: 'clean' });
      whisper('Status bar → 9:41');
    } else if (cmd === 'clear-status') {
      await apiPost('/api/simctl', { cmd: 'status_bar', mode: 'clear' });
    } else if (cmd === 'toggle-sim-win') {
      const r = await apiPost('/api/simctl', { cmd: 'toggle_sim_window' });
      state.simWindowHidden = r.simWindowHidden;
      el.menuSimWin.querySelector('span').textContent = state.simWindowHidden
        ? 'Show Simulator.app'
        : 'Hide Simulator.app';
    } else if (cmd === 'reboot-sim') {
      whisper('Rebooting…', { ms: 0 });
      await apiPost('/api/device-power', { action: 'reboot' });
      state.chromeUdid = null;
      await refreshState();
      whisper('');
    } else if (cmd === 'shutdown-sim') {
      await apiPost('/api/device-power', { action: 'shutdown' });
      await refreshState();
    }
  };

  window.addEventListener('click', closePopovers);

  // ---------------------------------------------------------------------------
  // Workspace Xcode Build & Run
  // ---------------------------------------------------------------------------
  async function syncWorkspace(uris) {
    state.workspaceUris = uris || [];
    try {
      const { project } = await apiPost('/api/discover-project', { workspaceUris: state.workspaceUris });
      state.project = project;
      if (project?.defaultScheme) {
        el.btnBuild.dataset.tip = `Build & Run ${project.defaultScheme}`;
      }
    } catch {}
  }

  function setBuildingUi(building) {
    state.building = building;
    syncHorizonAura();
    el.btnBuild.disabled = building;
    el.iconPlay.classList.toggle('hidden', building);
    el.buildRing.classList.toggle('hidden', !building);
  }

  el.btnBuild.onclick = async (e) => {
    e.stopPropagation();
    setBuildingUi(true);
    whisper(`Building ${state.project?.defaultScheme || 'scheme'}…`, { ms: 0 });
    try {
      await apiPost('/api/build-run', {
        workspaceUris: state.workspaceUris,
        projectPath: state.project?.projectPath,
        scheme: state.project?.defaultScheme,
        udid: state.activeUdid,
      });
    } catch (err) {
      setBuildingUi(false);
      whisper(err.message, { kind: 'error', ms: 4500 });
    }
  };

  // ---------------------------------------------------------------------------
  // Live SSE Telemetry (AI Spectral Co-Presence, Ghost Breadcrumbs, Build & Logs)
  // ---------------------------------------------------------------------------
  function showAiAction(ev) {
    flashAiTelemetry(ev.label || '');
    if (typeof ev.x === 'number' && typeof ev.y === 'number') {
      const dot = document.createElement('div');
      dot.className = 'ai-ripple';
      dot.style.left = `${(ev.x * 100).toFixed(2)}%`;
      dot.style.top = `${(ev.y * 100).toFixed(2)}%`;
      el.aiLayer.appendChild(dot);
      setTimeout(() => dot.remove(), 920);

      // Ghost Breadcrumb pin for shared human-AI spatial memory
      const pin = document.createElement('div');
      pin.className = 'ai-ghost-pin';
      pin.style.left = `${(ev.x * 100).toFixed(2)}%`;
      pin.style.top = `${(ev.y * 100).toFixed(2)}%`;
      pin.title = ev.label || `AI ${ev.kind || 'touch'}`;
      el.aiBreadcrumbs.appendChild(pin);
      setTimeout(() => pin.remove(), 5700);
    }
    if (ev.kind === 'swipe' && typeof ev.x2 === 'number' && typeof ev.y2 === 'number') {
      const ns = 'http://www.w3.org/2000/svg';
      const line = document.createElementNS(ns, 'line');
      line.setAttribute('x1', String(ev.x * 1000));
      line.setAttribute('y1', String(ev.y * 1000));
      line.setAttribute('x2', String(ev.x2 * 1000));
      line.setAttribute('y2', String(ev.y2 * 1000));
      line.setAttribute('stroke', '#c4b5fd');
      line.setAttribute('stroke-width', '6');
      line.setAttribute('stroke-linecap', 'round');
      el.aiSvg.appendChild(line);
      setTimeout(() => line.remove(), 900);
    }
  }

  function connectEvents() {
    if (isSnapshotPreview) return;
    const es = new EventSource(withToken('/api/events'));
    es.addEventListener('ai_action', (e) => {
      try {
        showAiAction(JSON.parse(e.data));
      } catch {}
    });
    es.addEventListener('device_changed', (e) => {
      try {
        const d = JSON.parse(e.data);
        if (d.udid && d.udid !== state.activeUdid) {
          refreshState();
        } else if (d.orientation && d.orientation !== state.orientation) {
          state.orientation = d.orientation;
          layoutSimulator();
        }
      } catch {}
    });
    es.addEventListener('build_log', (e) => {
      try {
        const d = JSON.parse(e.data);
        if (d.done) {
          setBuildingUi(false);
          whisper(d.line, { kind: d.ok ? 'info' : 'error', ms: d.ok ? 2400 : 5500 });
          if (d.ok) refreshState();
        } else {
          whisper(d.line, { ms: 0 });
        }
      } catch {}
    });
    es.addEventListener('record_stopped', (e) => {
      try {
        const d = JSON.parse(e.data);
        setRecordingUi(false);
        if (d.path) {
          const durLabel = `${d.durationSec || 120}s`;
          stageCaptureToChat({
            kind: 'video',
            badge: `VIDEO ${durLabel}`,
            path: d.path,
            baseMessage: `[iOS Simulator Bug Recording (${durLabel} H.264 MP4)]: ${d.path}`,
            selection: `Screen recording (${durLabel})`,
            whisperLabel: `Auto-saved ${durLabel} MP4 → Staged to Chat`,
          });
        }
      } catch {}
    });
    es.addEventListener('app_log', (e) => {
      try {
        const { line } = JSON.parse(e.data);
        el.logOutput.textContent += `${line}\n`;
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
      syncThemeFromHost();
      connectEvents();
      await refreshState();

      if (demoState === 'lens') {
        toggleSpatialLens(true);
      } else if (demoState === 'input') {
        openInlineInput('text');
      } else if (demoState === 'recording') {
        setRecordingUi(true, Date.now() - 4200);
      } else if (demoState === 'capture') {
        stageCaptureToChat({
          kind: 'video',
          badge: 'VIDEO 4.2s',
          path: '',
          baseMessage: '[iOS Simulator Bug Recording]',
        });
      } else if (demoState === 'matrix') {
        el.deviceSheet.classList.remove('hidden');
        el.deviceTrigger.setAttribute('aria-expanded', 'true');
      }

      sc.onWorkspaceChange((uris) => syncWorkspace(uris));
      const initialUris = await sc.getWorkspaceUris().catch(() => []);
      if (initialUris.length) syncWorkspace(initialUris);
    } catch (err) {
      whisper(`Init: ${err?.message || err}`, { kind: 'error', ms: 6000 });
    }
  })();
})();
