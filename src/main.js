import { createJarvisStore } from './store/jarvisStore.js';
import { createHologramRenderer } from './hologram/HologramRenderer.js';
import { createHudRenderer } from './components/HudRenderer.js';
import { createSoundFx } from './services/soundFx.js';
import { createVoiceService } from './services/voiceService.js';
import { createBriefingController } from './services/briefingController.js';
import { askJarvis } from './services/aiBrain.js';

const STORAGE_KEY = 'jarvis2_ai_config_v1';

function loadSavedAiConfig() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function persistAiConfig(config) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
  } catch {
    // Ignore storage errors in private browsing
  }
}

const store = createJarvisStore({ aiConfig: loadSavedAiConfig() });
const sfx = createSoundFx(store);
const voice = createVoiceService(store);
const briefing = createBriefingController({ store, voice, sfx });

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
  if (store.getState().isListening) {
    voice.stopListening();
    return;
  }
  voice.startListening({
    onResult: (transcript) => handleQuery(transcript),
    onError: (msg) => {
      store.addLog('MIC', msg, 'warn');
      store.setSubtitle(msg);
    },
  });
});

// Settings modal bindings
document.getElementById('settings-btn')?.addEventListener('click', () => {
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
