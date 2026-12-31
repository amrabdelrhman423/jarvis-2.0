import { createJarvisStore } from './store/jarvisStore.js';
import { createHologramRenderer } from './hologram/HologramRenderer.js';
import { createHudRenderer } from './components/HudRenderer.js';
import { createAgentConsole, extractSpokenSummary } from './components/AgentConsole.js';
import { createSoundFx } from './services/soundFx.js';
import { createVoiceService } from './services/voiceService.js';
import { createClapDetector } from './services/clapDetector.js';
import { createCameraGestureService } from './services/cameraGestureService.js';
import { createBriefingController } from './services/briefingController.js';
import { askJarvis } from './services/aiBrain.js';

const STORAGE_KEY = 'jarvis2_ai_config_v1';
const desktop = typeof window !== 'undefined' && window.jarvisDesktop?.isDesktop ? window.jarvisDesktop : null;
const HOTKEY = desktop?.hotkey || 'Ctrl+Alt+J';
const PTT_HOTKEY = desktop?.pttHotkey || 'Ctrl+Alt+Space';

function loadSavedAiConfig() {
  if (desktop) {
    return {};
  }
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function persistAiConfig(config) {
  if (desktop?.saveAiConfig) {
    desktop.saveAiConfig(config).catch(() => {});
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      // Ignore storage cleanup errors
    }
    return;
  }
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
  } catch {
    // Ignore storage errors in private browsing
  }
}

const store = createJarvisStore({ aiConfig: loadSavedAiConfig() });
let hudView = desktop?.agent ? 'agent' : 'dashboard';
let agentSettingsCache = {
  roots: [],
  activeCwd: '',
  model: 'gemini-3.5-flash-lite',
  commandTimeoutSec: 60,
  speakReplies: true,
  voiceLanguage: 'auto',
  voicePreset: 'auto',
  perfMode: 'balanced',
  computerUseMode: 'drive',
  humanMouse: true,
  cameraGestures: false,
  cameraFistAction: 'close',
  cameraSwipeAction: 'windows',
  cameraShowRadar: true,
  cameraTwoHands: false,
  cameraFeel: 'smooth',
  cameraDeviceId: '',
  clapWake: true,
  clapSensitivity: 'medium',
  clapAutoCall: true,
  openAtLogin: false,
};
let agentConsole = null;
let clapDetector = null;
let cameraGestures = null;

function setHudView(nextView) {
  hudView = nextView === 'agent' && desktop?.agent ? 'agent' : 'dashboard';
  document.body.classList.toggle('is-agent-view', hudView === 'agent');
  document.querySelectorAll('[data-hud-view]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.hudView === hudView);
  });
  if (hudView === 'agent') {
    store.wake();
    setTimeout(() => document.getElementById('agent-input')?.focus(), 50);
  } else {
    pollWorkspaceTelemetry(false);
  }
}

function hydrateAgentSettingsModal(cfg) {
  const modelEl = document.getElementById('settings-agent-model');
  const inlineModelEl = document.getElementById('agent-model-inline');
  const rootsEl = document.getElementById('settings-agent-roots');
  const timeoutEl = document.getElementById('settings-agent-timeout');
  const speakEl = document.getElementById('settings-agent-speak');
  const voiceLangEl = document.getElementById('settings-voice-lang');
  const voicePresetEl = document.getElementById('settings-voice-preset');
  const perfModeEl = document.getElementById('settings-perf-mode');
  const compUseEl = document.getElementById('settings-computer-use');
  const humanMouseEl = document.getElementById('settings-human-mouse');
  const camGestEl = document.getElementById('settings-camera-gestures');
  const camRadarEl = document.getElementById('settings-camera-radar');
  const camTwoEl = document.getElementById('settings-camera-two-hands');
  const camFeelEl = document.getElementById('settings-camera-feel');
  const camFistEl = document.getElementById('settings-camera-fist');
  const camSwipeEl = document.getElementById('settings-camera-swipe');
  const camDevEl = document.getElementById('settings-camera-device');
  const clapWakeEl = document.getElementById('settings-clap-wake');
  const clapAutoEl = document.getElementById('settings-clap-autocall');
  const clapSensEl = document.getElementById('settings-clap-sensitivity');
  const loginEl = document.getElementById('settings-open-login');
  const cwdEl = document.getElementById('agent-cwd-display');
  const rootsSummaryEl = document.getElementById('agent-roots-summary');

  if (modelEl && cfg.model) modelEl.value = cfg.model;
  if (inlineModelEl && cfg.model) inlineModelEl.value = cfg.model;
  if (rootsEl && Array.isArray(cfg.roots)) rootsEl.value = cfg.roots.join('\n');
  if (timeoutEl && cfg.commandTimeoutSec) timeoutEl.value = String(cfg.commandTimeoutSec);
  if (speakEl && typeof cfg.speakReplies === 'boolean') speakEl.checked = cfg.speakReplies;
  if (voiceLangEl && cfg.voiceLanguage) voiceLangEl.value = cfg.voiceLanguage;
  if (voicePresetEl && cfg.voicePreset) voicePresetEl.value = cfg.voicePreset;
  if (perfModeEl && cfg.perfMode) perfModeEl.value = cfg.perfMode;
  if (compUseEl && cfg.computerUseMode) compUseEl.value = cfg.computerUseMode;
  if (humanMouseEl && typeof cfg.humanMouse === 'boolean') humanMouseEl.checked = cfg.humanMouse;
  if (camGestEl && typeof cfg.cameraGestures === 'boolean') camGestEl.checked = cfg.cameraGestures;
  if (camRadarEl && typeof cfg.cameraShowRadar === 'boolean') camRadarEl.checked = cfg.cameraShowRadar;
  if (camTwoEl && typeof cfg.cameraTwoHands === 'boolean') camTwoEl.checked = cfg.cameraTwoHands;
  if (camFeelEl && cfg.cameraFeel) camFeelEl.value = cfg.cameraFeel;
  if (camFistEl && cfg.cameraFistAction) camFistEl.value = cfg.cameraFistAction;
  if (camSwipeEl && cfg.cameraSwipeAction) camSwipeEl.value = cfg.cameraSwipeAction;
  if (camDevEl && typeof cfg.cameraDeviceId === 'string') camDevEl.value = cfg.cameraDeviceId;
  updateComputerUsePill(cfg.computerUseMode || 'drive');
  if (clapWakeEl && typeof cfg.clapWake === 'boolean') clapWakeEl.checked = cfg.clapWake;
  if (clapAutoEl && typeof cfg.clapAutoCall === 'boolean') clapAutoEl.checked = cfg.clapAutoCall;
  if (clapSensEl && cfg.clapSensitivity) clapSensEl.value = cfg.clapSensitivity;
  if (loginEl && typeof cfg.openAtLogin === 'boolean') loginEl.checked = cfg.openAtLogin;
  if (cwdEl) {
    const dir = cfg.activeCwd || cfg.roots?.[0] || '';
    cwdEl.textContent = dir || 'Select folder…';
    cwdEl.title = dir;
  }
  if (rootsSummaryEl && Array.isArray(cfg.roots)) {
    rootsSummaryEl.textContent = `Allowed: ${cfg.roots.join(', ')}`;
    rootsSummaryEl.title = cfg.roots.join('\n');
  }
}

function renderKeyStatus(status) {
  const geminiPill = document.getElementById('pill-gemini-key');
  const sttPill = document.getElementById('pill-stt-ready');
  if (geminiPill) {
    if (status?.hasGeminiKey) {
      geminiPill.textContent = 'AI Core ✓';
      geminiPill.className = 'key-pill is-ok';
      geminiPill.onclick = null;
    } else {
      geminiPill.textContent = 'Configure Key';
      geminiPill.className = 'key-pill is-warn';
      geminiPill.onclick = () => store.setSettingsOpen(true);
    }
  }
  if (sttPill) {
    if (status?.hasGroqKey || status?.hasGeminiKey) {
      sttPill.textContent = 'Voice Ready ✓';
      sttPill.className = 'key-pill is-ok';
    } else {
      sttPill.textContent = 'Voice Off';
      sttPill.className = 'key-pill is-warn';
    }
  }
}

function renderEnvPanel(env) {
  const badgesEl = document.getElementById('agent-env-badges');
  const issuesEl = document.getElementById('agent-env-issues');
  if (!env) return;

  if (badgesEl) {
    const badges = [];
    if (env.runtimes?.node) badges.push(`Node ${env.runtimes.node}`);
    if (env.runtimes?.python) badges.push(`Python ${env.runtimes.python}`);
    if (env.runtimes?.java) badges.push(`Java ${env.runtimes.java}`);
    if (env.runtimes?.dart) badges.push(`Dart ${env.runtimes.dart}`);
    if (env.runtimes?.flutter) badges.push('Flutter ✓');
    if (env.runtimes?.swift) badges.push(`Swift ${env.runtimes.swift}`);
    if (env.shell?.powershellVersion) {
      badges.push(`PS ${env.shell.powershellVersion.split('.').slice(0, 2).join('.')}`);
    }
    if (env.shell?.zshVersion) badges.push(`zsh ${env.shell.zshVersion}`);
    if (env.tools?.homebrew) badges.push('Homebrew ✓');
    if (env.tools?.xcodeCli) badges.push('Xcode CLI ✓');
    if (env.tools?.git) badges.push(`Git ${env.tools.git}`);
    if (env.tools?.docker) badges.push('Docker ✓');
    if (env.tools?.ollama) badges.push(`Ollama (${env.ollamaModels?.length || 0})`);
    if (env.tools?.vscode) badges.push('VS Code ✓');
    if (env.tools?.adb) badges.push('ADB ✓');

    badgesEl.innerHTML = badges
      .map((b) => `<span class="env-badge">${String(b).replace(/</g, '&lt;')}</span>`)
      .join('');
  }

  if (issuesEl) {
    const list = Array.isArray(env.issues) ? env.issues.slice(0, 3) : [];
    issuesEl.innerHTML = list
      .map((msg) => `<div class="env-issue-item">⚠ ${String(msg).replace(/</g, '&lt;')}</div>`)
      .join('');
  }
}

function syncAgentHoloReadout({ pill, state, metric, sublabel, subtitle }) {
  const pillEl = document.getElementById('agent-core-status');
  const metricEl = document.getElementById('agent-holo-metric');
  const subEl = document.getElementById('agent-holo-sublabel');
  const captionEl = document.getElementById('agent-holo-subtitle');
  if (pillEl && pill) pillEl.textContent = pill;
  if (pillEl && state) pillEl.dataset.state = state;
  if (metricEl && metric) metricEl.textContent = metric;
  if (subEl && sublabel) subEl.textContent = sublabel;
  if (captionEl && subtitle) captionEl.textContent = subtitle;
}

function syncAgentScenePills(activeScene) {
  document.querySelectorAll('[data-agent-scene]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.agentScene === activeScene);
  });
}

function syncVoiceUiState(voiceState) {
  const pttBtn = document.getElementById('agent-ptt-btn');
  const pttLabel = document.getElementById('agent-ptt-label');
  const orbCallBtn = document.getElementById('agent-orb-call-btn');
  const micBtn = document.getElementById('agent-mic-btn');

  const listening = voiceState === 'listening';
  const transcribing = voiceState === 'transcribing';

  [pttBtn, micBtn, orbCallBtn].forEach((el) => {
    if (!el) return;
    el.classList.toggle('is-listening', listening);
    el.classList.toggle('is-transcribing', transcribing);
  });

  if (pttLabel) {
    pttLabel.textContent = listening
      ? `Live Call · Click or ${PTT_HOTKEY} to Send`
      : transcribing
        ? 'Transcribing Voice…'
        : `Voice Call (${PTT_HOTKEY})`;
  }
  if (micBtn) {
    micBtn.textContent = listening ? '● Stop' : transcribing ? '…' : 'Mic';
  }

  if (listening) {
    store.setScene('orb', { theme: 'normal' });
    syncAgentScenePills('orb');
    syncAgentHoloReadout({
      pill: '● LIVE CALL · LISTENING',
      state: 'listening',
      metric: 'LISTENING',
      sublabel: 'SPEAK NOW · CLICK ORB TO SEND',
      subtitle: 'Listening to your voice…',
    });
  } else if (transcribing) {
    syncAgentHoloReadout({
      pill: '● TRANSCRIBING AUDIO',
      state: 'busy',
      metric: 'DECODING',
      sublabel: 'SPEECH TO INSTRUCTION',
      subtitle: 'Transcribing your voice instruction…',
    });
  }
}

const MIC_STORAGE_KEY = 'jarvis2_mic_id';

function getSavedMicId() {
  try {
    return localStorage.getItem(MIC_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

async function populateMicSelector() {
  const selectEl = document.getElementById('settings-mic-device');
  if (!selectEl || !voice?.listAudioInputs) return;
  const saved = getSavedMicId();
  const list = await voice.listAudioInputs();
  const opts = ['<option value="">Auto (Default + Fallback)</option>'];
  for (const dev of list) {
    const label = (dev.label || `Microphone (${dev.deviceId.slice(0, 6)})`)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
    const id = String(dev.deviceId).replace(/"/g, '&quot;');
    opts.push(`<option value="${id}"${dev.deviceId === saved ? ' selected' : ''}>${label}</option>`);
  }
  selectEl.innerHTML = opts.join('');
}

function triggerVoiceToggle({ autoStopOnSilence = false } = {}) {
  userInteractedSinceBoot = true;
  voice.toggleListening({
    preferredDeviceId: getSavedMicId(),
    autoStopOnSilence,
    onResult: (transcript) => handleQuery(transcript),
    onError: (msg) => {
      store.addLog('MIC', msg, 'warn');
      store.setSubtitle(msg);
      if (hudView === 'agent') {
        agentConsole?.handleEvent({ type: 'error', message: msg });
      }
    },
    onStateChange: syncVoiceUiState,
  });
}

function updateComputerUsePill(mode) {
  const pill = document.getElementById('pill-computer-use');
  if (!pill) return;
  const m = String(mode || 'confirm').toLowerCase();
  if (m === 'drive') {
    pill.textContent = 'Computer: Drive ⚡';
    pill.className = 'key-pill is-ok';
    pill.title = 'Drive Mode active — GUI & instant commands run automatically (click to switch)';
  } else if (m === 'off') {
    pill.textContent = 'Computer: Off';
    pill.className = 'key-pill';
    pill.title = 'Computer Use disabled — code & terminal only (click to switch)';
  } else {
    pill.textContent = 'Computer: Safe';
    pill.className = 'key-pill is-warn';
    pill.title = 'Safe Mode — asks confirmation before GUI clicks/typing (click to switch)';
  }
}

async function refreshMacPermissionsUi() {
  const row = document.getElementById('mac-perm-row');
  const screenBtn = document.getElementById('btn-perm-screen');
  const accessBtn = document.getElementById('btn-perm-access');
  if (!desktop?.computer?.getPermissions || !row) return;
  const perms = await desktop.computer.getPermissions().catch(() => null);
  if (!perms) return;
  if (perms.platform !== 'darwin') {
    row.style.display = 'none';
    return;
  }
  row.style.display = '';
  if (screenBtn) {
    const ok = perms.screen === 'granted';
    screenBtn.textContent = ok ? 'Screen Recording: OK ✓' : 'Grant Screen Recording';
    screenBtn.style.borderColor = ok ? 'var(--accent)' : '';
  }
  if (accessBtn) {
    const ok = Boolean(perms.accessibility);
    accessBtn.textContent = ok ? 'Accessibility: OK ✓' : 'Grant Accessibility';
    accessBtn.style.borderColor = ok ? 'var(--accent)' : '';
  }
}

function updateClapPill(status) {
  const pill = document.getElementById('pill-clap-wake');
  if (!pill) return;
  if (status === 'active') {
    pill.textContent = 'Clap Wake ✓';
    pill.className = 'key-pill is-ok';
    pill.title = 'Double-clap to wake Jarvis & start call (click to disable)';
  } else if (status === 'error') {
    pill.textContent = 'Clap Wake !';
    pill.className = 'key-pill is-warn';
    pill.title = 'Microphone busy or unavailable for clap wake (click to retry)';
  } else {
    pill.textContent = 'Clap Wake Off';
    pill.className = 'key-pill';
    pill.title = 'Click to enable double-clap wake';
  }
}

function syncClapDetector() {
  if (!clapDetector) return;
  if (agentSettingsCache.clapWake) {
    clapDetector.setSensitivity(agentSettingsCache.clapSensitivity || 'medium');
    clapDetector.start({ sensitivity: agentSettingsCache.clapSensitivity || 'medium' });
  } else {
    clapDetector.stop();
    updateClapPill('stopped');
  }
}

function updateCameraGesturePill(status, errMsg = '') {
  const pill = document.getElementById('pill-camera-gestures');
  if (!pill) return;
  if (status === 'active') {
    pill.textContent = 'Air Gestures ✓';
    pill.className = 'key-pill is-ok';
    pill.title = 'Camera Air Gestures active (click to turn off)';
  } else if (status === 'loading') {
    pill.textContent = 'Air Gestures…';
    pill.className = 'key-pill is-warn';
    pill.title = 'Starting local hand tracker…';
  } else if (status === 'error') {
    pill.textContent = 'Air Gestures !';
    pill.className = 'key-pill is-warn';
    pill.title = errMsg || 'Camera unavailable or permission denied (click to retry)';
  } else {
    pill.textContent = 'Air Gestures Off';
    pill.className = 'key-pill';
    pill.title = 'Click to enable Camera Air Gestures (pinch to move, fist to close, palm to open)';
  }
}

async function populateCameraSelector() {
  const selectEl = document.getElementById('settings-camera-device');
  if (!selectEl || !cameraGestures?.listVideoInputs) return;
  const saved = agentSettingsCache.cameraDeviceId || '';
  const list = await cameraGestures.listVideoInputs();
  const opts = ['<option value="">Auto (Default Camera)</option>'];
  for (const dev of list) {
    const label = (dev.label || `Camera (${dev.deviceId.slice(0, 6)})`)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
    const id = String(dev.deviceId).replace(/"/g, '&quot;');
    opts.push(`<option value="${id}"${dev.deviceId === saved ? ' selected' : ''}>${label}</option>`);
  }
  selectEl.innerHTML = opts.join('');
}

function syncCameraGestures() {
  if (!cameraGestures) return;
  if (agentSettingsCache.cameraGestures) {
    cameraGestures.start({ deviceId: agentSettingsCache.cameraDeviceId || '' });
  } else {
    cameraGestures.stop();
    updateCameraGesturePill('stopped');
  }
}

if (desktop) {
  document.body.classList.add('is-desktop');

  // Apply platform-aware hotkey & OS labels
  const dragLabelEl = document.querySelector('.desktop-drag-label');
  if (dragLabelEl) dragLabelEl.textContent = `JARVIS 2.0 · ${HOTKEY.toUpperCase()}`;
  const pttLabelEl = document.getElementById('agent-ptt-label');
  if (pttLabelEl) pttLabelEl.textContent = `Voice Call (${PTT_HOTKEY})`;
  const orbCallEl = document.getElementById('agent-orb-call-btn');
  if (orbCallEl) orbCallEl.title = `Click orb to start/stop voice instruction (${PTT_HOTKEY})`;
  const agentMicEl = document.getElementById('agent-mic-btn');
  if (agentMicEl) agentMicEl.title = `Record voice instruction (${PTT_HOTKEY})`;
  const agentInputElInit = document.getElementById('agent-input');
  if (agentInputElInit) agentInputElInit.placeholder = `Give Jarvis a dev instruction… (Enter to send, ${PTT_HOTKEY} for mic)`;
  const holoSubEl = document.getElementById('agent-holo-subtitle');
  if (holoSubEl) holoSubEl.textContent = `Standing by. Press the orb or ${PTT_HOTKEY} to speak.`;
  const hudMicEl = document.getElementById('mic-btn');
  if (hudMicEl) hudMicEl.title = `Voice input (${PTT_HOTKEY})`;
  const loginLabelEl = document.getElementById('settings-open-login-label');
  if (loginLabelEl) {
    loginLabelEl.textContent = desktop.isMac
      ? 'Start Jarvis with macOS (minimized to menu bar)'
      : 'Start Jarvis with Windows (minimized to tray)';
  }
  const toggleKeyEl = document.getElementById('shortcuts-toggle-key');
  const pttKeyEl = document.getElementById('shortcuts-ptt-key');
  const killKeyEl = document.getElementById('shortcuts-kill-key');
  if (toggleKeyEl) toggleKeyEl.textContent = HOTKEY;
  if (pttKeyEl) pttKeyEl.textContent = PTT_HOTKEY;
  if (killKeyEl) killKeyEl.textContent = desktop.killHotkey || (desktop.isMac ? 'Cmd+Opt+K' : 'Ctrl+Alt+K');
  const rootsPlaceholderEl = document.getElementById('settings-agent-roots');
  if (rootsPlaceholderEl) {
    rootsPlaceholderEl.placeholder = desktop.isMac ? '/Users/you/Projects' : 'D:\\';
  }
  desktop
    .loadAiConfig()
    .then((cfg) => {
      if (cfg && typeof cfg === 'object') {
        store.setAiConfig(cfg);
        if (cfg.agent) {
          agentSettingsCache = { ...agentSettingsCache, ...cfg.agent };
          hydrateAgentSettingsModal(agentSettingsCache);
          voice?.setLanguage?.(agentSettingsCache.voiceLanguage || 'auto');
          voice?.setVoicePreset?.(agentSettingsCache.voicePreset || 'auto');
          hologram?.setPerformanceMode?.(agentSettingsCache.perfMode || 'balanced');
        }
      }
    })
    .catch(() => {});

  const updateMaxGlyphs = (isMax) => {
    document.querySelectorAll('[data-win-action="maximize"]').forEach((btn) => {
      btn.textContent = isMax ? '❐' : '□';
      btn.title = isMax ? 'Restore' : 'Maximize';
    });
  };

  desktop.isMaximized?.().then(updateMaxGlyphs).catch(() => {});
  desktop.onMaximizedChange?.(updateMaxGlyphs);

  document.querySelectorAll('[data-win-action]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const action = btn.dataset.winAction;
      if (action === 'minimize') desktop.minimize?.();
      else if (action === 'maximize') desktop.toggleMaximize?.();
      else if (action === 'close') desktop.close?.();
    });
  });

  document.querySelectorAll('[data-hud-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      setHudView(btn.dataset.hudView);
    });
  });

  setHudView('agent');
}
const sfx = createSoundFx(store);
const voice = createVoiceService(store);
const briefing = createBriefingController({ store, voice, sfx });

if (desktop?.agent) {
  agentConsole = createAgentConsole({
    feedEl: document.getElementById('agent-feed'),
    statusEl: document.getElementById('agent-status-badge'),
    coreStatusEl: null,
    stopBtnEl: document.getElementById('agent-stop-btn'),
    resetBtnEl: document.getElementById('agent-reset-btn'),
    onApprove: (id, approved) => {
      desktop.agent.approve(id, approved).catch(() => {});
      store.addLog('AGENT', `${approved ? 'Approved' : 'Denied'} pending action`, approved ? 'ok' : 'warn');
    },
    onCancel: () => {
      desktop.agent.cancel().catch(() => {});
    },
    onReset: () => {
      desktop.agent.reset().catch(() => {});
    },
    onQuickPrompt: (promptText) => {
      handleQuery(promptText);
    },
  });

  const refreshStatus = () => {
    desktop.agent
      .getStatus?.()
      .then((status) => {
        if (!status) return;
        agentSettingsCache = { ...agentSettingsCache, ...status };
        hydrateAgentSettingsModal(agentSettingsCache);
        renderKeyStatus(status);
      })
      .catch(() => {});
  };

  const refreshEnv = (force = false) => {
    const badgesEl = document.getElementById('agent-env-badges');
    if (force && badgesEl) {
      badgesEl.innerHTML = '<span class="env-badge">Probing…</span>';
    }
    desktop.agent
      .getEnvironment({ force })
      .then((env) => {
        if (env) {
          renderEnvPanel(env);
          if (env.summary) store.addLog('ENV_PROBE', env.summary, 'ok');
        }
      })
      .catch(() => {});
  };

  refreshStatus();
  refreshEnv(false);

  const refreshSessionsUi = async (hydrateActive = false) => {
    const sel = document.getElementById('agent-session-select');
    if (!desktop.agent.listSessions) return;
    try {
      const sessions = await desktop.agent.listSessions();
      if (sel && Array.isArray(sessions)) {
        sel.innerHTML = sessions
          .map((s) => {
            const label = String(s.title || 'New Chat')
              .replace(/&/g, '&amp;')
              .replace(/</g, '&lt;')
              .replace(/>/g, '&gt;');
            const id = String(s.id || '').replace(/"/g, '&quot;');
            return `<option value="${id}"${s.active ? ' selected' : ''}>${label}</option>`;
          })
          .join('');
      }
      if (hydrateActive && desktop.agent.getActiveMessages) {
        const msgs = await desktop.agent.getActiveMessages();
        agentConsole?.hydrateHistory(msgs);
      }
    } catch {
      // ignore session UI errors
    }
  };

  refreshSessionsUi(true);

  document.getElementById('agent-session-select')?.addEventListener('change', async (e) => {
    const targetId = e.target.value;
    if (!targetId || !desktop.agent.selectSession) return;
    const res = await desktop.agent.selectSession(targetId).catch(() => null);
    if (res?.ok && res.session) {
      agentConsole?.hydrateHistory(res.session.messages || []);
      await refreshSessionsUi(false);
    }
  });

  let clapFlashTimer = null;
  clapDetector = createClapDetector({
    store,
    getPreferredDeviceId: () => getSavedMicId(),
    onStatusChange: updateClapPill,
    onClap: () => {
      const pill = document.getElementById('pill-clap-wake');
      if (pill && clapDetector?.isRunning?.()) {
        pill.textContent = 'Clap 1/2…';
        pill.className = 'key-pill is-ok';
        if (clapFlashTimer) clearTimeout(clapFlashTimer);
        clapFlashTimer = setTimeout(() => {
          clapFlashTimer = null;
          if (clapDetector?.isRunning?.()) updateClapPill('active');
        }, 900);
      }
    },
    onDoubleClap: () => {
      if (clapFlashTimer) {
        clearTimeout(clapFlashTimer);
        clapFlashTimer = null;
      }
      clapDetector.pause(3500);
      desktop.wakeWindow?.().catch(() => {});
      setHudView('agent');
      store.wake();
      sfx.playWake();
      store.addLog('CLAP_WAKE', 'Double-clap detected — waking Jarvis', 'ok');
      syncAgentHoloReadout({
        pill: '● DOUBLE-CLAP DETECTED',
        state: 'listening',
        metric: 'WAKE',
        sublabel: agentSettingsCache.clapAutoCall ? 'STARTING VOICE CALL…' : 'STANDING BY',
        subtitle: agentSettingsCache.clapAutoCall ? 'Opening voice call…' : 'Jarvis is ready.',
      });
      if (agentSettingsCache.clapAutoCall && !store.getState().isListening) {
        setTimeout(() => {
          if (!store.getState().isListening) {
            triggerVoiceToggle({ autoStopOnSilence: true });
          }
        }, 380);
      }
    },
  });

  cameraGestures = createCameraGestureService({
    desktop,
    sfx,
    store,
    getConfig: () => agentSettingsCache,
    onStatusChange: (status, errMsg) => {
      updateCameraGesturePill(status, errMsg);
      if (status === 'error' && errMsg) {
        store.addLog('AIR_GESTURE', errMsg, 'warn');
      }
    },
  });

  desktop.agent
    .getSettings()
    .then((cfg) => {
      if (cfg) {
        agentSettingsCache = { ...agentSettingsCache, ...cfg };
        hydrateAgentSettingsModal(agentSettingsCache);
        voice.setLanguage(agentSettingsCache.voiceLanguage || 'auto');
        voice.setVoicePreset(agentSettingsCache.voicePreset || 'auto');
        hologram.setPerformanceMode(agentSettingsCache.perfMode || 'balanced');
      }
      syncClapDetector();
      syncCameraGestures();
    })
    .catch(() => {
      syncClapDetector();
      syncCameraGestures();
    });

  desktop.getAutoStart?.()
    .then((info) => {
      if (info && typeof info.openAtLogin === 'boolean') {
        agentSettingsCache.openAtLogin = info.openAtLogin;
        hydrateAgentSettingsModal(agentSettingsCache);
      }
    })
    .catch(() => {});

  document.getElementById('pill-clap-wake')?.addEventListener('click', async () => {
    const nextEnabled = !agentSettingsCache.clapWake;
    agentSettingsCache.clapWake = nextEnabled;
    const saved = await desktop.agent.setSettings({ clapWake: nextEnabled }).catch(() => null);
    if (saved) agentSettingsCache = { ...agentSettingsCache, ...saved };
    syncClapDetector();
    hydrateAgentSettingsModal(agentSettingsCache);
    store.addLog('CLAP_WAKE', nextEnabled ? 'Double-clap wake enabled' : 'Double-clap wake disabled', 'info');
  });

  document.getElementById('pill-computer-use')?.addEventListener('click', async () => {
    const order = ['confirm', 'drive', 'off'];
    const curIdx = order.indexOf(agentSettingsCache.computerUseMode || 'confirm');
    const nextMode = order[(curIdx + 1) % order.length];
    agentSettingsCache.computerUseMode = nextMode;
    updateComputerUsePill(nextMode);
    const saved = await desktop.agent.setSettings({ computerUseMode: nextMode }).catch(() => null);
    if (saved) agentSettingsCache = { ...agentSettingsCache, ...saved };
    hydrateAgentSettingsModal(agentSettingsCache);
    store.addLog('COMPUTER_USE', `Switched mode to ${nextMode.toUpperCase()}`, 'ok');
  });

  document.getElementById('pill-camera-gestures')?.addEventListener('click', async () => {
    const nextEnabled = !agentSettingsCache.cameraGestures;
    agentSettingsCache.cameraGestures = nextEnabled;
    const saved = await desktop.agent.setSettings({ cameraGestures: nextEnabled }).catch(() => null);
    if (saved) agentSettingsCache = { ...agentSettingsCache, ...saved };
    hydrateAgentSettingsModal(agentSettingsCache);
    syncCameraGestures();
    store.addLog('AIR_GESTURE', nextEnabled ? 'Camera Air Gestures enabled' : 'Camera Air Gestures disabled', 'info');
  });

  document.getElementById('btn-show-gesture-guide')?.addEventListener('click', () => {
    cameraGestures?.showGuide?.(7000);
    store.addLog('AIR_GESTURE', 'Displayed on-screen Air Gestures guide', 'info');
  });

  document.getElementById('btn-perm-screen')?.addEventListener('click', () => {
    desktop.computer?.openPermission?.('screen').catch(() => {});
  });
  document.getElementById('btn-perm-access')?.addEventListener('click', () => {
    desktop.computer?.openPermission?.('accessibility').catch(() => {});
  });
  document.getElementById('btn-perm-refresh')?.addEventListener('click', () => {
    refreshMacPermissionsUi().catch(() => {});
  });
  document.getElementById('btn-test-virtual-mouse')?.addEventListener('click', async () => {
    const btn = document.getElementById('btn-test-virtual-mouse');
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Moving…';
    }
    try {
      await desktop.computer?.demoMouse?.();
      store.addLog('MOUSE_DEMO', 'Animated Jarvis virtual mouse demo completed', 'ok');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = 'Test Jarvis Mouse';
      }
    }
  });

  desktop.onKillSwitch?.(() => {
    voice.cancelSpeech();
    store.addLog('KILL_SWITCH', `Emergency stop triggered (${desktop.killHotkey || 'Cmd+Opt+K'})`, 'warn');
    agentConsole?.handleEvent({ type: 'cancelled', message: 'Emergency Kill Switch triggered — all actions stopped.' });
  });

  document.getElementById('agent-ptt-btn')?.addEventListener('click', () => triggerVoiceToggle());
  document.getElementById('agent-orb-call-btn')?.addEventListener('click', triggerVoiceToggle);
  document.getElementById('agent-mic-btn')?.addEventListener('click', triggerVoiceToggle);
  document.getElementById('agent-env-refresh-btn')?.addEventListener('click', () => refreshEnv(true));

  document.getElementById('agent-expand-btn')?.addEventListener('click', () => {
    document.body.classList.toggle('is-chat-expanded');
  });

  document.getElementById('agent-scene-pills')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-agent-scene]');
    if (!btn) return;
    const scene = btn.dataset.agentScene;
    store.setScene(scene, { theme: scene === 'alert' ? 'alert' : 'normal' });
    syncAgentScenePills(scene);
    sfx.playSceneSwitch();
  });

  document.getElementById('agent-pick-folder-btn')?.addEventListener('click', async () => {
    const res = await desktop.agent.pickFolder?.();
    if (res && !res.canceled && res.settings) {
      agentSettingsCache = { ...agentSettingsCache, ...res.settings };
      hydrateAgentSettingsModal(agentSettingsCache);
      store.addLog('WORKSPACE', `Active folder: ${res.path}`, 'ok');
    }
  });

  document.getElementById('agent-open-vscode-btn')?.addEventListener('click', () => {
    const dir = agentSettingsCache.activeCwd || agentSettingsCache.roots?.[0] || '.';
    handleQuery(`Open ${dir} in VS Code.`);
  });

  document.getElementById('agent-git-status-btn')?.addEventListener('click', () => {
    handleQuery('Check git status in the active project folder.');
  });

  document.getElementById('agent-model-inline')?.addEventListener('change', async (e) => {
    const nextModel = e.target.value;
    const saved = await desktop.agent.setSettings({ model: nextModel }).catch(() => null);
    if (saved) {
      agentSettingsCache = { ...agentSettingsCache, ...saved };
      hydrateAgentSettingsModal(agentSettingsCache);
      store.addLog('AGENT_MODEL', `Switched to ${nextModel}`, 'ok');
    }
  });

  const agentInputEl = document.getElementById('agent-input');
  const autoSizeInput = () => {
    if (!agentInputEl) return;
    agentInputEl.style.height = 'auto';
    agentInputEl.style.height = `${Math.min(140, Math.max(40, agentInputEl.scrollHeight))}px`;
  };
  agentInputEl?.addEventListener('input', autoSizeInput);
  agentInputEl?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      document.getElementById('agent-composer-form')?.requestSubmit();
    }
  });

  document.getElementById('agent-composer-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!agentInputEl) return;
    const text = agentInputEl.value;
    agentInputEl.value = '';
    autoSizeInput();
    handleQuery(text);
  });

  desktop.agent.onEvent((ev) => {
    if (!ev) return;
    if (ev.type === 'hud_scene') {
      const targetScene = ev.scene || 'orb';
      store.setScene(targetScene, {
        metric: ev.metric || undefined,
        subtitle: ev.subtitle || undefined,
      });
      syncAgentScenePills(targetScene);
      syncAgentHoloReadout({
        metric: ev.metric || targetScene.toUpperCase(),
        subtitle: ev.subtitle || undefined,
      });
      sfx.playSceneSwitch();
      return;
    }

    agentConsole.handleEvent(ev);

    if (ev.type === 'tool_call') {
      const scene = ev.name === 'run_terminal_command' ? 'servers' : 'orb';
      store.setScene(scene, {
        theme: 'normal',
        metric: ev.name === 'run_terminal_command' ? 'EXEC' : 'TOOL',
        sublabel: String(ev.name || 'TOOL').toUpperCase(),
      });
      syncAgentScenePills(scene);
      syncAgentHoloReadout({
        pill: `● EXECUTING · ${String(ev.name || 'TOOL').toUpperCase()}`,
        state: 'busy',
        metric: ev.name === 'run_terminal_command' ? 'EXEC' : 'TOOL',
        sublabel: String(ev.name || 'TOOL').toUpperCase(),
        subtitle: `Running ${ev.name}…`,
      });
      store.addLog('ACTION', ev.name, 'info');
    } else if (ev.type === 'approval_request') {
      store.setScene('alert', {
        theme: 'alert',
        metric: 'APPROVE?',
        sublabel: String(ev.tool || 'ACTION').toUpperCase(),
        subtitle: `Approval needed: ${ev.summary || ev.tool}`,
      });
      syncAgentScenePills('alert');
      syncAgentHoloReadout({
        pill: '⚠ APPROVAL REQUIRED',
        state: 'busy',
        metric: 'APPROVE?',
        sublabel: String(ev.tool || 'ACTION').toUpperCase(),
        subtitle: `Confirm: ${ev.summary || ev.tool}`,
      });
      sfx.playAlert();
      store.addLog('APPROVAL', ev.summary || ev.tool, 'warn');
    } else if (ev.type === 'approval_resolved') {
      const scene = ev.approved ? 'servers' : 'orb';
      store.setScene(scene, {
        theme: 'normal',
        metric: ev.approved ? 'RUNNING' : 'DENIED',
        sublabel: ev.approved ? 'USER APPROVED' : 'USER DENIED',
      });
      syncAgentScenePills(scene);
      syncAgentHoloReadout({
        pill: ev.approved ? '● APPROVED · EXECUTING' : '● ACTION DENIED',
        state: ev.approved ? 'busy' : 'ready',
        metric: ev.approved ? 'RUNNING' : 'DENIED',
        sublabel: ev.approved ? 'USER APPROVED' : 'USER DENIED',
      });
    } else if (ev.type === 'text') {
      const summary = extractSpokenSummary(ev.text);
      const modeLabel = agentSettingsCache.model === 'gemini-3-flash-preview' ? 'DEEP MODE' : 'FAST MODE';
      store.setScene('orb', {
        theme: 'normal',
        metric: 'READY',
        sublabel: 'JARVIS ASSISTANT',
        subtitle: summary || ev.text.slice(0, 180),
      });
      syncAgentScenePills('orb');
      syncAgentHoloReadout({
        pill: '● NEURAL CORE READY',
        state: 'ready',
        metric: 'ONLINE',
        sublabel: `JARVIS · ${modeLabel}`,
        subtitle: summary || ev.text.slice(0, 180),
      });
      sfx.playSceneSwitch();
      if (agentSettingsCache.speakReplies && summary) {
        voice.speak(summary);
      }
    } else if (ev.type === 'error') {
      store.setScene('alert', {
        theme: 'alert',
        metric: 'ERROR',
        sublabel: 'AGENT ERROR',
        subtitle: ev.message || 'Agent error',
      });
      syncAgentScenePills('alert');
      syncAgentHoloReadout({
        pill: '⚠ AGENT ERROR',
        state: 'busy',
        metric: 'ERROR',
        sublabel: 'CHECK DETAILS IN CONSOLE',
        subtitle: ev.message || 'Agent error',
      });
      sfx.playAlert();
      store.addLog('ASSISTANT', ev.message || 'Assistant error', 'alert');
    } else if (ev.type === 'tasks_changed') {
      loadTasks();
    } else if (ev.type === 'camera_gestures_toggle') {
      agentSettingsCache.cameraGestures = Boolean(ev.enabled);
      hydrateAgentSettingsModal(agentSettingsCache);
      syncCameraGestures();
    } else if (ev.type === 'sessions_changed') {
      refreshSessionsUi(false);
    } else if (ev.type === 'reset') {
      store.setScene('orb', { theme: 'normal' });
      syncAgentScenePills('orb');
      syncAgentHoloReadout({
        pill: '● NEURAL CORE READY',
        state: 'ready',
        metric: 'ONLINE',
        sublabel: 'JARVIS ASSISTANT · CLICK ORB TO TALK',
        subtitle: `New session ready. Press the orb or ${PTT_HOTKEY} to speak.`,
      });
    }
  });

  desktop.onVoiceToggle?.(() => {
    setHudView('agent');
    triggerVoiceToggle();
  });

  // Expose status refresh for settings save
  window.__JARVIS_REFRESH_STATUS__ = refreshStatus;
}

const canvas = document.getElementById('hologram-canvas');
const hologram = createHologramRenderer(canvas, store);
const hud = createHudRenderer(store);

hologram.start();

let hasRunStartup = false;
let userInteractedSinceBoot = false;

async function runStartupSequence() {
  if (hasRunStartup) return;
  hasRunStartup = true;
  if (typeof document !== 'undefined' && document.hidden) return;

  // 1. Trigger holographic reactor ignition + staggered panel reveal + chime
  if (typeof document !== 'undefined' && document.body) {
    document.body.classList.add('is-booting');
    setTimeout(() => {
      document.body?.classList.remove('is-booting');
    }, 1750);
  }
  hologram.triggerBoot?.();
  sfx.playBootUp?.();

  if (hudView !== 'agent') return;

  const isArabic = agentSettingsCache.voiceLanguage === 'ar';
  const greetingText = isArabic
    ? 'أهلاً يا ريس، مرحباً بك. جميع الأنظمة جاهزة.'
    : 'Hello Boss, welcome back. All systems are online and ready.';

  syncAgentHoloReadout({
    pill: '● INITIALIZING NEURAL CORE',
    state: 'busy',
    metric: 'BOOTING',
    sublabel: 'CALIBRATING HOLOGRAM MATRIX',
    subtitle: isArabic ? 'جارٍ تشغيل الأنظمة…' : 'Initializing systems…',
  });

  await new Promise((resolve) => setTimeout(resolve, 520));
  if (userInteractedSinceBoot) return;

  syncAgentHoloReadout({
    pill: isArabic ? '● أهلاً يا ريس' : '● WELCOME, BOSS',
    state: 'ready',
    metric: 'HELLO BOSS',
    sublabel: 'ALL SYSTEMS ONLINE',
    subtitle: greetingText,
  });

  const canSpeak =
    store.getState().voiceEnabled && agentSettingsCache.speakReplies !== false;
  if (canSpeak && !userInteractedSinceBoot) {
    await voice.speak(greetingText);
  } else {
    await new Promise((resolve) => setTimeout(resolve, 3200));
  }

  if (!userInteractedSinceBoot && !store.getState().isListening) {
    const modeLabel = agentSettingsCache.model === 'gemini-3-flash-preview' ? 'DEEP MODE' : 'FAST MODE';
    syncAgentHoloReadout({
      pill: '● NEURAL CORE READY',
      state: 'ready',
      metric: 'ONLINE',
      sublabel: `JARVIS · ${modeLabel}`,
      subtitle: `Standing by. Press the orb or ${PTT_HOTKEY} to speak.`,
    });
  }
}

if (desktop?.agent?.getSettings) {
  let started = false;
  const startOnce = () => {
    if (started) return;
    started = true;
    runStartupSequence().catch(() => {});
  };
  const fallbackTimer = setTimeout(startOnce, 900);
  desktop.agent
    .getSettings()
    .then((cfg) => {
      if (cfg) {
        agentSettingsCache = { ...agentSettingsCache, ...cfg };
        voice?.setLanguage?.(agentSettingsCache.voiceLanguage || 'auto');
        voice?.setVoicePreset?.(agentSettingsCache.voicePreset || 'auto');
        hologram?.setPerformanceMode?.(agentSettingsCache.perfMode || 'balanced');
      }
    })
    .catch(() => {})
    .finally(() => {
      clearTimeout(fallbackTimer);
      startOnce();
    });
} else {
  setTimeout(() => runStartupSequence().catch(() => {}), 250);
}

async function handleQuery(rawText) {
  const query = String(rawText || '').trim();
  if (!query) return;
  userInteractedSinceBoot = true;

  briefing.cancel();
  store.wake();
  store.addLog('USER', query, 'info');

  if (hudView === 'agent' && desktop?.agent) {
    agentConsole?.addUserMessage(query);
    store.setScene('orb', {
      theme: 'normal',
      metric: 'THINKING',
      sublabel: 'JARVIS ASSISTANT',
      subtitle: query,
    });
    syncAgentScenePills('orb');
    syncAgentHoloReadout({
      pill: '● NEURAL PROCESSING',
      state: 'busy',
      metric: 'THINKING',
      sublabel: 'ANALYZING INSTRUCTION',
      subtitle: query,
    });
    const res = await desktop.agent.send(query);
    if (res && res.ok === false && res.error) {
      agentConsole?.handleEvent({ type: 'error', message: res.error });
    }
    return;
  }

  const st = store.getState();
  const reply = await askJarvis(query, st, st.aiConfig);

  if (reply.fallbackReason) {
    store.addLog('AI_FALLBACK', `${reply.fallbackReason} — used built-in`, 'warn');
  }

  if (reply.command === 'briefing') {
    briefing.start();
    return;
  }

  if (reply.command === 'standby') {
    voice.cancelSpeech();
    store.standby();
    return;
  }

  if (reply.command === 'triggerAlert') {
    const topAlert = store.getState().telemetry.alerts?.[0];
    if (topAlert) store.activateRealAlert(topAlert);
    else store.setScene('alert', { theme: 'alert', subtitle: reply.speech });
    sfx.playAlert();
    voice.speak(reply.speech);
    return;
  }

  store.setScene(reply.scene, {
    theme: reply.theme,
    metric: reply.highlightMetric || undefined,
    sublabel: reply.sublabel || undefined,
    subtitle: reply.speech,
  });

  if (reply.suggestedAction && reply.scene === 'alert') {
    const topAlert = store.getState().telemetry.alerts?.[0];
    if (topAlert) store.activateRealAlert(topAlert);
    sfx.playAlert();
  } else {
    sfx.playSceneSwitch();
  }

  store.addLog('JARVIS', `[${reply.scene.toUpperCase()}] ${reply.source || 'engine'}`, 'ok');
  voice.speak(reply.speech);
}

// Live clock
const clockEl = document.getElementById('live-clock');
function updateClock() {
  if (!clockEl || (typeof document !== 'undefined' && document.hidden)) return;
  const now = new Date();
  clockEl.textContent = now.toTimeString().slice(0, 8);
}
updateClock();
setInterval(updateClock, 1000);

// Poll real local Node server OS telemetry; gracefully pause when unfocused during Air Gestures
async function pollMetrics() {
  if (typeof document !== 'undefined') {
    if (document.hidden) return;
    if (cameraGestures?.isRunning?.() && typeof document.hasFocus === 'function' && !document.hasFocus()) return;
  }
  const isHttp = /^https?:$/.test(window.location.protocol);
  if (isHttp) {
    try {
      const res = await fetch('/api/metrics', { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        store.updateCompute({
          ...data,
          uptimeSec: data.uptime,
          source: 'local-os',
        });
        const cpuBar = document.getElementById('agent-cpu-bar');
        const memBar = document.getElementById('agent-mem-bar');
        const cpuPct = document.getElementById('agent-cpu-pct');
        const memPct = document.getElementById('agent-mem-pct');
        const pcHost = document.getElementById('agent-pc-host');
        if (cpuBar) cpuBar.style.width = `${data.cpu}%`;
        if (memBar) memBar.style.width = `${data.mem}%`;
        if (cpuPct) cpuPct.textContent = `${data.cpu}%`;
        if (memPct) memPct.textContent = `${data.mem}%`;
        if (pcHost && data.hostname) pcHost.textContent = data.hostname;
        return;
      }
    } catch {
      // Static/offline mode below
    }
  }
  store.updateCompute({ source: 'offline' });
}

async function pollWorkspaceTelemetry(force = false) {
  if (!/^https?:$/.test(window.location.protocol)) return;
  if (!force && typeof document !== 'undefined') {
    if (document.hidden || hudView === 'agent') return;
    if (cameraGestures?.isRunning?.() && typeof document.hasFocus === 'function' && !document.hasFocus()) return;
  }
  try {
    const res = await fetch(`/api/workspace-telemetry${force ? '?force=1' : ''}`, { cache: 'no-store' });
    if (res.ok) {
      const data = await res.json();
      store.updateWorkspaceTelemetry(data);
    }
  } catch {
    // Offline fallback
  }
}

async function loadTasks() {
  if (!/^https?:$/.test(window.location.protocol)) return;
  try {
    const res = await fetch('/api/tasks', { cache: 'no-store' });
    if (res.ok) {
      const data = await res.json();
      if (data.ok && Array.isArray(data.tasks)) {
        store.setTasks(data.tasks);
      }
    }
  } catch {
    // Ignore offline
  }
}

function sendToDevAgent(promptText) {
  const clean = String(promptText || '').trim();
  if (!clean) return;
  if (desktop?.agent) {
    setHudView('agent');
    handleQuery(clean);
  } else {
    handleQuery(clean);
  }
}

pollMetrics();
setInterval(pollMetrics, 4000);
if (hudView !== 'agent') pollWorkspaceTelemetry(false);
setInterval(() => pollWorkspaceTelemetry(false), 20000);
loadTasks();

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      updateClock();
      pollMetrics();
      if (hudView !== 'agent') pollWorkspaceTelemetry(false);
    }
  });
}
window.addEventListener('focus', () => {
  updateClock();
  pollMetrics();
});

// Event Bindings
document.getElementById('standby-orb-trigger')?.addEventListener('click', () => {
  briefing.start();
});

document.getElementById('play-briefing-btn')?.addEventListener('click', () => {
  if (briefing.isRunning()) {
    briefing.cancel();
    store.addLog('BRIEFING', 'Sequence paused by operator', 'info');
  } else {
    briefing.start();
  }
});

document.getElementById('mode-toggle-btn')?.addEventListener('click', () => {
  briefing.cancel();
  if (store.getState().mode === 'active') {
    store.standby();
  } else {
    store.wake();
    sfx.playWake();
  }
});

document.getElementById('scene-pills')?.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-scene]');
  if (!btn) return;
  briefing.cancel();
  const scene = btn.dataset.scene;
  if (scene === 'alert') {
    const topAlert = store.getState().activeAlert || store.getState().telemetry.alerts?.[0];
    if (topAlert) {
      store.activateRealAlert(topAlert);
      sfx.playAlert();
    } else {
      store.setScene('alert', {
        theme: 'normal',
        metric: 'NOMINAL',
        sublabel: 'NO ACTIVE ALERTS',
        subtitle: 'All monitored PC checks look healthy right now.',
      });
      sfx.playSceneSwitch();
    }
  } else {
    store.setScene(scene, { theme: 'normal' });
    sfx.playSceneSwitch();
  }
});

document.getElementById('inspect-alert-btn')?.addEventListener('click', () => {
  const alert = store.getState().activeAlert || store.getState().telemetry.alerts?.[0];
  if (alert?.agentPrompt) {
    briefing.cancel();
    sendToDevAgent(alert.agentPrompt);
  }
});

document.getElementById('dismiss-alert-btn')?.addEventListener('click', () => {
  briefing.cancel();
  store.dismissAlert();
  sfx.playSceneSwitch();
});

document.getElementById('hud-refresh-btn')?.addEventListener('click', () => {
  store.addLog('TELEMETRY', 'Manual workspace refresh triggered', 'info');
  pollWorkspaceTelemetry(true);
});

document.getElementById('disks-list')?.addEventListener('click', (e) => {
  const row = e.target.closest('[data-inspect-disk]');
  if (!row) return;
  const drive = row.dataset.inspectDisk;
  const pct = row.dataset.diskPct;
  const free = row.dataset.diskFree;
  sendToDevAgent(
    `Drive ${drive} is ${pct}% full (${free} GB free). Inspect what is taking up space (temp files, build caches, large folders) and suggest safe cleanup options.`,
  );
});

document.getElementById('top-apps-list')?.addEventListener('click', (e) => {
  const row = e.target.closest('[data-inspect-app]');
  if (!row) return;
  const name = row.dataset.inspectApp;
  const mem = row.dataset.appMem;
  sendToDevAgent(`Process "${name}" is using ${mem} MB of RAM. Check its details and tell me if it is safe to leave running or close.`);
});

document.getElementById('ports-list')?.addEventListener('click', (e) => {
  const chip = e.target.closest('[data-inspect-port]');
  if (!chip) return;
  const port = chip.dataset.inspectPort;
  const proc = chip.dataset.portProc;
  sendToDevAgent(`Check what is listening on local port ${port} (process: ${proc}) and whether it looks like an active dev server.`);
});

document.getElementById('git-repos-list')?.addEventListener('click', async (e) => {
  const codeBtn = e.target.closest('[data-repo-code]');
  if (codeBtn) {
    const repoPath = codeBtn.dataset.repoCode;
    if (desktop?.agent?.openInVsCode) {
      const res = await desktop.agent.openInVsCode(repoPath).catch(() => null);
      if (res?.ok) {
        store.addLog('VSCODE', `Opened ${repoPath}`, 'ok');
        return;
      }
    }
    sendToDevAgent(`Open ${repoPath} in VS Code.`);
    return;
  }

  const agentBtn = e.target.closest('[data-repo-agent]');
  if (agentBtn) {
    const repoPath = agentBtn.dataset.repoAgent;
    if (desktop?.agent?.setActiveCwd) {
      const res = await desktop.agent.setActiveCwd(repoPath).catch(() => null);
      if (res?.ok && res.settings) {
        agentSettingsCache = { ...agentSettingsCache, ...res.settings };
        hydrateAgentSettingsModal(agentSettingsCache);
      }
    }
    setHudView('agent');
    store.addLog('WORKSPACE', `Active folder: ${repoPath}`, 'ok');
  }
});

document.getElementById('task-add-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = document.getElementById('task-add-input');
  const title = input?.value?.trim();
  if (!title) return;
  input.value = '';
  try {
    const res = await fetch('/api/tasks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title }),
    });
    const data = await res.json();
    if (data.ok && Array.isArray(data.tasks)) {
      store.setTasks(data.tasks);
      store.addLog('TASK', `Added: ${title}`, 'ok');
    }
  } catch {
    store.addLog('TASK', 'Failed to save task', 'warn');
  }
});

document.getElementById('tasks-list')?.addEventListener('click', async (e) => {
  const delBtn = e.target.closest('[data-task-delete]');
  if (delBtn) {
    const id = delBtn.dataset.taskDelete;
    const res = await fetch(`/api/tasks/${encodeURIComponent(id)}`, { method: 'DELETE' }).catch(() => null);
    const data = await res?.json().catch(() => null);
    if (data?.ok && Array.isArray(data.tasks)) {
      store.setTasks(data.tasks);
    }
    return;
  }
  const chk = e.target.closest('[data-task-toggle]');
  if (chk) {
    const id = chk.dataset.taskToggle;
    const res = await fetch(`/api/tasks/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ done: chk.checked }),
    }).catch(() => null);
    const data = await res?.json().catch(() => null);
    if (data?.ok && Array.isArray(data.tasks)) {
      store.setTasks(data.tasks);
    }
  }
});

document.getElementById('voice-toggle')?.addEventListener('click', () => {
  const next = !store.getState().voiceEnabled;
  store.setVoiceEnabled(next);
  if (!next) voice.cancelSpeech();
});

document.getElementById('sfx-toggle')?.addEventListener('click', () => {
  store.setSfxEnabled(!store.getState().sfxEnabled);
});

document.getElementById('command-form')?.addEventListener('submit', (e) => {
  e.preventDefault();
  const input = document.getElementById('command-input');
  if (!input) return;
  const text = input.value;
  input.value = '';
  handleQuery(text);
});

document.getElementById('mic-btn')?.addEventListener('click', () => {
  voice.toggleListening({
    onResult: (transcript) => handleQuery(transcript),
    onError: (msg) => {
      store.addLog('MIC', msg, 'warn');
      store.setSubtitle(msg);
    },
  });
});

// Settings modal tabs & bindings
function setSettingsTab(tabName) {
  const target = String(tabName || 'ai');
  document.querySelectorAll('.settings-tab-btn').forEach((btn) => {
    const active = btn.dataset.settingsTab === target;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', active ? 'true' : 'false');
  });
  document.querySelectorAll('.settings-tab-panel').forEach((panel) => {
    panel.classList.toggle('is-active', panel.dataset.settingsPanel === target);
  });
  if (target === 'computer' && desktop?.agent) {
    refreshMacPermissionsUi().catch(() => {});
    populateCameraSelector().catch(() => {});
  }
}

document.querySelector('.settings-tabs')?.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-settings-tab]');
  if (!btn) return;
  setSettingsTab(btn.dataset.settingsTab);
});

window.addEventListener('focus', () => {
  if (store.getState().settingsOpen && desktop?.agent) {
    refreshMacPermissionsUi().catch(() => {});
  }
});

document.getElementById('settings-btn')?.addEventListener('click', () => {
  if (desktop?.agent) {
    hydrateAgentSettingsModal(agentSettingsCache);
    populateMicSelector().catch(() => {});
    populateCameraSelector().catch(() => {});
    refreshMacPermissionsUi().catch(() => {});
  }
  store.setSettingsOpen(true);
});
document.getElementById('settings-close-btn')?.addEventListener('click', () => {
  store.setSettingsOpen(false);
});
document.getElementById('settings-cancel-btn')?.addEventListener('click', () => {
  store.setSettingsOpen(false);
});
document.getElementById('settings-test-voice-btn')?.addEventListener('click', async () => {
  const btn = document.getElementById('settings-test-voice-btn');
  const preset = document.getElementById('settings-voice-preset')?.value || 'auto';
  const lang = document.getElementById('settings-voice-lang')?.value || 'auto';
  const useEnglish = preset === 'ryan' || (lang === 'en' && preset !== 'shakir' && preset !== 'salma' && preset !== 'hamed');
  const sample = useEnglish
    ? 'Hello! I am Jarvis, all systems are online and ready.'
    : 'أهلاً بيك يا بطل! أنا جارفيس، جاهز أشتغل معاك النهارده.';
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Playing…';
  }
  try {
    await voice.speak(sample, { lang, voicePreset: preset, ignoreVoiceToggle: true });
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = 'Test Voice 🔊';
    }
  }
});
document.getElementById('settings-modal')?.addEventListener('click', (e) => {
  if (e.target.id === 'settings-modal') {
    store.setSettingsOpen(false);
  }
});
document.getElementById('settings-form')?.addEventListener('submit', (e) => {
  e.preventDefault();
  const nextConfig = {
    provider: document.getElementById('settings-provider')?.value || 'builtin',
    geminiKey: document.getElementById('settings-gemini-key')?.value?.trim() || '',
    groqKey: document.getElementById('settings-groq-key')?.value?.trim() || '',
    ollamaUrl: document.getElementById('settings-ollama-url')?.value?.trim() || 'http://localhost:11434',
    ollamaModel: document.getElementById('settings-ollama-model')?.value?.trim() || 'qwen2.5:7b',
  };
  store.setAiConfig(nextConfig);
  persistAiConfig(nextConfig);

  if (desktop?.agent) {
    const micEl = document.getElementById('settings-mic-device');
    if (micEl) {
      try {
        localStorage.setItem(MIC_STORAGE_KEY, micEl.value || '');
      } catch {
        // ignore storage errors
      }
    }
    const rootsRaw = document.getElementById('settings-agent-roots')?.value || '';
    const roots = rootsRaw
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    const agentPatch = {
      model: document.getElementById('settings-agent-model')?.value || 'gemini-3.5-flash-lite',
      roots: roots.length ? roots : agentSettingsCache.roots,
      commandTimeoutSec: Number(document.getElementById('settings-agent-timeout')?.value) || 60,
      speakReplies: Boolean(document.getElementById('settings-agent-speak')?.checked),
      voiceLanguage: document.getElementById('settings-voice-lang')?.value || 'auto',
      voicePreset: document.getElementById('settings-voice-preset')?.value || 'auto',
      perfMode: document.getElementById('settings-perf-mode')?.value || 'balanced',
      computerUseMode: document.getElementById('settings-computer-use')?.value || 'drive',
      humanMouse: Boolean(document.getElementById('settings-human-mouse')?.checked),
      cameraGestures: Boolean(document.getElementById('settings-camera-gestures')?.checked),
      cameraShowRadar: Boolean(document.getElementById('settings-camera-radar')?.checked),
      cameraTwoHands: Boolean(document.getElementById('settings-camera-two-hands')?.checked),
      cameraFeel: document.getElementById('settings-camera-feel')?.value || 'smooth',
      cameraFistAction: document.getElementById('settings-camera-fist')?.value || 'close',
      cameraSwipeAction: document.getElementById('settings-camera-swipe')?.value || 'windows',
      cameraDeviceId: document.getElementById('settings-camera-device')?.value || '',
      clapWake: Boolean(document.getElementById('settings-clap-wake')?.checked),
      clapAutoCall: Boolean(document.getElementById('settings-clap-autocall')?.checked),
      clapSensitivity: document.getElementById('settings-clap-sensitivity')?.value || 'medium',
      openAtLogin: Boolean(document.getElementById('settings-open-login')?.checked),
    };
    voice.setLanguage(agentPatch.voiceLanguage);
    voice.setVoicePreset(agentPatch.voicePreset);
    hologram.setPerformanceMode(agentPatch.perfMode);
    desktop.setAutoStart?.(agentPatch.openAtLogin).catch(() => {});
    desktop.agent
      .setSettings(agentPatch)
      .then((saved) => {
        const prevCamId = agentSettingsCache.cameraDeviceId || '';
        if (saved) {
          agentSettingsCache = { ...agentSettingsCache, ...saved };
          hydrateAgentSettingsModal(agentSettingsCache);
        }
        syncClapDetector();
        if (prevCamId !== (agentSettingsCache.cameraDeviceId || '') && cameraGestures?.isRunning?.()) {
          cameraGestures.stop();
        }
        cameraGestures?.setTwoHands?.(Boolean(agentSettingsCache.cameraTwoHands));
        cameraGestures?.setFeel?.(agentSettingsCache.cameraFeel || 'smooth');
        syncCameraGestures();
        if (micEl) {
          clapDetector?.stop();
          syncClapDetector();
        }
        window.__JARVIS_REFRESH_STATUS__?.();
      })
      .catch(() => {});
  }

  store.setSettingsOpen(false);
  store.addLog('AI_CFG', `Switched engine to ${nextConfig.provider}`, 'ok');
});

// Keyboard shortcuts: Double-Esc kill switch; Esc closes modal / cancels briefing; 1-5 switches scenes when not typing
let lastEscAt = 0;
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    const now = Date.now();
    if (desktop?.agent && now - lastEscAt <= 1000) {
      lastEscAt = 0;
      desktop.agent.cancel?.().catch(() => {});
      voice.cancelSpeech();
      store.addLog('KILL_SWITCH', 'Double-Esc emergency stop triggered', 'warn');
      agentConsole?.handleEvent({ type: 'cancelled', message: 'Double-Esc Kill Switch — stopped immediately.' });
      return;
    }
    lastEscAt = now;
    if (store.getState().settingsOpen) {
      store.setSettingsOpen(false);
    } else if (briefing.isRunning()) {
      briefing.cancel();
    }
    return;
  }
  const tag = document.activeElement?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
  const sceneMap = { 1: 'orb', 2: 'revenue', 3: 'globe', 4: 'servers', 5: 'alert' };
  if (sceneMap[e.key]) {
    briefing.cancel();
    if (sceneMap[e.key] === 'alert') {
      const topAlert = store.getState().activeAlert || store.getState().telemetry.alerts?.[0];
      if (topAlert) {
        store.activateRealAlert(topAlert);
        sfx.playAlert();
      } else {
        store.setScene('alert', { theme: 'normal' });
        sfx.playSceneSwitch();
      }
    } else {
      store.setScene(sceneMap[e.key]);
      sfx.playSceneSwitch();
    }
  }
});

// Expose cleanup / debug handle
window.__JARVIS__ = { store, briefing, hologram, hud, handleQuery };
