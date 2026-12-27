import { createJarvisStore } from './store/jarvisStore.js';
import { createHologramRenderer } from './hologram/HologramRenderer.js';
import { createHudRenderer } from './components/HudRenderer.js';
import { createAgentConsole, extractSpokenSummary } from './components/AgentConsole.js';
import { createSoundFx } from './services/soundFx.js';
import { createVoiceService } from './services/voiceService.js';
import { createBriefingController } from './services/briefingController.js';
import { askJarvis } from './services/aiBrain.js';

const STORAGE_KEY = 'jarvis2_ai_config_v1';
const desktop = typeof window !== 'undefined' && window.jarvisDesktop?.isDesktop ? window.jarvisDesktop : null;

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
  roots: ['D:\\'],
  activeCwd: 'D:\\jarvis-2.0',
  model: 'gemini-3.5-flash-lite',
  commandTimeoutSec: 60,
  speakReplies: true,
};
let agentConsole = null;

function setHudView(nextView) {
  hudView = nextView === 'agent' && desktop?.agent ? 'agent' : 'dashboard';
  document.body.classList.toggle('is-agent-view', hudView === 'agent');
  document.querySelectorAll('[data-hud-view]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.hudView === hudView);
  });
  if (hudView === 'agent') {
    store.wake();
    setTimeout(() => document.getElementById('agent-input')?.focus(), 50);
  }
}

function hydrateAgentSettingsModal(cfg) {
  const modelEl = document.getElementById('settings-agent-model');
  const inlineModelEl = document.getElementById('agent-model-inline');
  const rootsEl = document.getElementById('settings-agent-roots');
  const timeoutEl = document.getElementById('settings-agent-timeout');
  const speakEl = document.getElementById('settings-agent-speak');
  const cwdEl = document.getElementById('agent-cwd-display');
  const rootsSummaryEl = document.getElementById('agent-roots-summary');

  if (modelEl && cfg.model) modelEl.value = cfg.model;
  if (inlineModelEl && cfg.model) inlineModelEl.value = cfg.model;
  if (rootsEl && Array.isArray(cfg.roots)) rootsEl.value = cfg.roots.join('\n');
  if (timeoutEl && cfg.commandTimeoutSec) timeoutEl.value = String(cfg.commandTimeoutSec);
  if (speakEl && typeof cfg.speakReplies === 'boolean') speakEl.checked = cfg.speakReplies;
  if (cwdEl) {
    const dir = cfg.activeCwd || cfg.roots?.[0] || 'D:\\';
    cwdEl.textContent = dir;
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
      geminiPill.textContent = 'Gemini Key ✓';
      geminiPill.className = 'key-pill is-ok';
      geminiPill.onclick = null;
    } else {
      geminiPill.textContent = 'Add Gemini Key';
      geminiPill.className = 'key-pill is-warn';
      geminiPill.onclick = () => store.setSettingsOpen(true);
    }
  }
  if (sttPill) {
    if (status?.hasGroqKey) {
      sttPill.textContent = 'STT: Groq Whisper ✓';
      sttPill.className = 'key-pill is-ok';
    } else if (status?.hasGeminiKey) {
      sttPill.textContent = 'STT: Gemini Audio ✓';
      sttPill.className = 'key-pill is-ok';
    } else {
      sttPill.textContent = 'STT: Needs Key';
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
    if (env.shell?.powershellVersion) {
      badges.push(`PS ${env.shell.powershellVersion.split('.').slice(0, 2).join('.')}`);
    }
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
      ? 'Live Call · Click or Ctrl+Alt+Space to Send'
      : transcribing
        ? 'Transcribing Voice…'
        : 'Voice Call (Ctrl+Alt+Space)';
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

function triggerVoiceToggle() {
  voice.toggleListening({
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

if (desktop) {
  document.body.classList.add('is-desktop');
  desktop
    .loadAiConfig()
    .then((cfg) => {
      if (cfg && typeof cfg === 'object') {
        store.setAiConfig(cfg);
        if (cfg.agent) {
          agentSettingsCache = { ...agentSettingsCache, ...cfg.agent };
          hydrateAgentSettingsModal(agentSettingsCache);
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

  document.getElementById('agent-ptt-btn')?.addEventListener('click', triggerVoiceToggle);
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
    const dir = agentSettingsCache.activeCwd || agentSettingsCache.roots?.[0] || 'D:\\';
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
      store.addLog('ADK_TOOL', ev.name, 'info');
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
      store.setScene('orb', {
        theme: 'normal',
        metric: 'READY',
        sublabel: 'ADK DEVELOPER AGENT',
        subtitle: summary || ev.text.slice(0, 180),
      });
      syncAgentScenePills('orb');
      syncAgentHoloReadout({
        pill: '● NEURAL CORE READY',
        state: 'ready',
        metric: 'ONLINE',
        sublabel: `ADK · ${String(agentSettingsCache.model || 'GEMINI').toUpperCase()}`,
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
      store.addLog('ADK_ERR', ev.message || 'Agent error', 'alert');
    } else if (ev.type === 'reset') {
      store.setScene('orb', { theme: 'normal' });
      syncAgentScenePills('orb');
      syncAgentHoloReadout({
        pill: '● NEURAL CORE READY',
        state: 'ready',
        metric: 'ONLINE',
        sublabel: 'ADK DEVELOPER AGENT · CLICK ORB TO TALK',
        subtitle: 'New session ready. Press the orb or Ctrl+Alt+Space to speak.',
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

async function handleQuery(rawText) {
  const query = String(rawText || '').trim();
  if (!query) return;

  briefing.cancel();
  store.wake();
  store.addLog('USER', query, 'info');

  if (hudView === 'agent' && desktop?.agent) {
    agentConsole?.addUserMessage(query);
    store.setScene('orb', {
      theme: 'normal',
      metric: 'THINKING',
      sublabel: 'ADK DEVELOPER AGENT',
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

  if (reply.command === 'rollback') {
    store.executeRollback();
    sfx.playRollbackSuccess();
    voice.speak(store.getState().subtitle);
    return;
  }

  if (reply.command === 'triggerAlert') {
    store.triggerDeployFailure(reply.speech);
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
    store.triggerDeployFailure(reply.speech);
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
  if (!clockEl) return;
  const now = new Date();
  clockEl.textContent = now.toTimeString().slice(0, 8);
}
updateClock();
setInterval(updateClock, 1000);

// Poll optional local Node server OS telemetry; gracefully simulate when hosted statically
let simTick = 0;
async function pollMetrics() {
  const isHttp = /^https?:$/.test(window.location.protocol);
  if (isHttp) {
    try {
      const res = await fetch('/api/metrics', { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        store.updateCompute({
          cpu: data.cpu,
          mem: data.mem,
          hostname: data.hostname,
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
      // Static mode fallback below
    }
  }
  simTick += 1;
  const cpu = 32 + Math.sin(simTick * 0.65) * 9 + Math.cos(simTick * 0.27) * 5;
  const mem = 60 + Math.sin(simTick * 0.31) * 3;
  const gpu = 27 + Math.abs(Math.sin(simTick * 0.5)) * 11;
  store.updateCompute({ cpu, mem, gpu, source: 'simulated' });
}
pollMetrics();
setInterval(pollMetrics, 2500);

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
    store.triggerDeployFailure();
    sfx.playAlert();
  } else {
    store.setScene(scene, {
      theme: 'normal',
      subtitle:
        scene === 'orb'
          ? 'All core subsystems nominal and standing by.'
          : scene === 'revenue'
            ? 'Revenue is ₹4,82,310 today, up 12 percent since midnight.'
            : scene === 'globe'
              ? '1,284 people are online. Most active traffic is in Mumbai.'
              : 'Servers are steady, averaging 42 milliseconds.',
    });
    sfx.playSceneSwitch();
  }
});

document.getElementById('rollback-btn')?.addEventListener('click', () => {
  briefing.cancel();
  store.executeRollback();
  sfx.playRollbackSuccess();
  voice.speak(store.getState().subtitle);
});

document.getElementById('dismiss-alert-btn')?.addEventListener('click', () => {
  briefing.cancel();
  store.dismissAlert();
  sfx.playSceneSwitch();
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

// Settings modal bindings
document.getElementById('settings-btn')?.addEventListener('click', () => {
  if (desktop?.agent) {
    hydrateAgentSettingsModal(agentSettingsCache);
  }
  store.setSettingsOpen(true);
});
document.getElementById('settings-close-btn')?.addEventListener('click', () => {
  store.setSettingsOpen(false);
});
document.getElementById('settings-cancel-btn')?.addEventListener('click', () => {
  store.setSettingsOpen(false);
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
    const rootsRaw = document.getElementById('settings-agent-roots')?.value || '';
    const roots = rootsRaw
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    const agentPatch = {
      model: document.getElementById('settings-agent-model')?.value || 'gemini-3.5-flash-lite',
      roots: roots.length ? roots : ['D:\\'],
      commandTimeoutSec: Number(document.getElementById('settings-agent-timeout')?.value) || 60,
      speakReplies: Boolean(document.getElementById('settings-agent-speak')?.checked),
    };
    desktop.agent
      .setSettings(agentPatch)
      .then((saved) => {
        if (saved) {
          agentSettingsCache = { ...agentSettingsCache, ...saved };
          hydrateAgentSettingsModal(agentSettingsCache);
        }
        window.__JARVIS_REFRESH_STATUS__?.();
      })
      .catch(() => {});
  }

  store.setSettingsOpen(false);
  store.addLog('AI_CFG', `Switched engine to ${nextConfig.provider}`, 'ok');
});

// Keyboard shortcuts: Esc closes modal / cancels briefing; 1-5 switches scenes when not typing
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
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
      store.triggerDeployFailure();
      sfx.playAlert();
    } else {
      store.setScene(sceneMap[e.key]);
      sfx.playSceneSwitch();
    }
  }
});

// Expose cleanup / debug handle
window.__JARVIS__ = { store, briefing, hologram, hud, handleQuery };
