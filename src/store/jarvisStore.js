import { cloneTelemetry } from '../data/mockTelemetry.js';

const MAX_LOGS = 40;
const VALID_SCENES = new Set(['orb', 'revenue', 'globe', 'servers', 'alert']);

function nowTimeString() {
  const d = new Date();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

export function createJarvisStore(initialOverrides = {}) {
  const telemetry = initialOverrides.telemetry
    ? cloneTelemetry(initialOverrides.telemetry)
    : cloneTelemetry();

  const state = {
    mode: 'standby',
    scene: 'orb',
    theme: 'normal',
    subtitle: 'Hey Jarvis, give me an update.',
    metric: 'ONLINE',
    sublabel: 'STANDBY · CLICK CORE OR SPEAK',
    briefingRunning: false,
    pendingAction: null,
    isSpeaking: false,
    isListening: false,
    audioLevel: 0,
    voiceEnabled: true,
    sfxEnabled: true,
    settingsOpen: false,
    aiConfig: {
      provider: 'builtin',
      geminiKey: '',
      groqKey: '',
      ollamaUrl: 'http://localhost:11434',
      ollamaModel: 'qwen2.5:7b',
      ...(initialOverrides.aiConfig || {}),
    },
    telemetry,
  };

  Object.keys(initialOverrides).forEach((key) => {
    if (key !== 'telemetry' && key !== 'aiConfig') {
      state[key] = initialOverrides[key];
    }
  });

  const listeners = new Set();

  function notify() {
    for (const listener of listeners) {
      listener(state);
    }
  }

  function appendLog(tag, message, level = 'info') {
    const entry = {
      time: nowTimeString(),
      tag: String(tag || 'SYS').toUpperCase(),
      message: String(message || ''),
      level,
    };
    const next = [...state.telemetry.logs, entry];
    state.telemetry.logs = next.length > MAX_LOGS ? next.slice(next.length - MAX_LOGS) : next;
  }

  function setServiceStatus(serviceName, status, latencyMs) {
    state.telemetry.services = state.telemetry.services.map((svc) => {
      if (svc.name !== serviceName) return svc;
      return {
        ...svc,
        status,
        latencyMs: typeof latencyMs === 'number' ? latencyMs : svc.latencyMs,
      };
    });
  }

  return {
    getState() {
      return state;
    },

    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },

    wake() {
      if (state.mode !== 'active') {
        state.mode = 'active';
        appendLog('HUD_CORE', 'Active holographic dashboard engaged', 'ok');
      }
      notify();
    },

    standby() {
      state.mode = 'standby';
      state.scene = 'orb';
      state.theme = 'normal';
      state.metric = 'ONLINE';
      state.sublabel = 'STANDBY · CLICK CORE OR SPEAK';
      state.subtitle = 'Hey Jarvis, give me an update.';
      state.briefingRunning = false;
      state.pendingAction = null;
      appendLog('HUD_CORE', 'Entered low-power standby mode', 'info');
      notify();
    },

    setScene(scene, opts = {}) {
      const nextScene = VALID_SCENES.has(scene) ? scene : 'orb';
      state.mode = 'active';
      state.scene = nextScene;

      if (opts.theme === 'alert' || opts.theme === 'normal') {
        state.theme = opts.theme;
      } else {
        state.theme = nextScene === 'alert' ? 'alert' : 'normal';
      }

      if (typeof opts.metric === 'string') {
        state.metric = opts.metric;
      } else if (nextScene === 'orb') {
        state.metric = 'ONLINE';
      } else if (nextScene === 'revenue') {
        state.metric = '₹4,82,310';
      } else if (nextScene === 'globe') {
        state.metric = state.telemetry.visitors.online.toLocaleString('en-US');
      } else if (nextScene === 'servers') {
        state.metric = `${state.telemetry.compute.latencyMs} ms`;
      } else if (nextScene === 'alert') {
        state.metric = 'FAILED';
      }

      if (typeof opts.sublabel === 'string') {
        state.sublabel = opts.sublabel;
      } else if (nextScene === 'orb') {
        state.sublabel = 'ALL SUBSYSTEMS READY';
      } else if (nextScene === 'revenue') {
        state.sublabel = `+${state.telemetry.revenue.deltaPct}% SINCE MIDNIGHT`;
      } else if (nextScene === 'globe') {
        state.sublabel = `VISITORS NOW · ${state.telemetry.visitors.peakCity.toUpperCase()} PEAK`;
      } else if (nextScene === 'servers') {
        state.sublabel = 'CLUSTER LATENCY · STEADY';
      } else if (nextScene === 'alert') {
        state.sublabel = 'DEPLOY-WORKER · BUILD #842';
      }

      if (typeof opts.subtitle === 'string') {
        state.subtitle = opts.subtitle;
      }

      notify();
    },

    triggerDeployFailure(customSubtitle) {
      state.mode = 'active';
      state.scene = 'alert';
      state.theme = 'alert';
      state.metric = 'FAILED';
      state.sublabel = 'DEPLOY-WORKER · BUILD #842';
      state.subtitle =
        typeof customSubtitle === 'string'
          ? customSubtitle
          : 'But one deploy failed overnight. Shall I roll it back?';
      state.pendingAction = { id: 'rollback', label: 'Roll Back Deploy' };
      setServiceStatus('deploy-worker', 'failed', 412);
      appendLog('DEPLOY', 'Build #842 failed on deploy-worker (exit 1)', 'alert');
      notify();
    },

    executeRollback() {
      state.mode = 'active';
      state.theme = 'normal';
      state.scene = 'servers';
      state.metric = '42 ms';
      state.sublabel = 'ROLLBACK COMPLETE · BUILD #841';
      state.subtitle = 'Rollback complete. All 6 services are healthy and steady at 42 milliseconds.';
      state.pendingAction = null;
      state.telemetry.compute.latencyMs = 42;
      setServiceStatus('deploy-worker', 'online', 49);
      appendLog('ROLLBACK', 'Restored build #841 on deploy-worker — healthy', 'ok');
      notify();
    },

    dismissAlert() {
      state.pendingAction = null;
      state.theme = 'normal';
      if (state.scene === 'alert') {
        state.scene = 'orb';
        state.metric = 'ONLINE';
        state.sublabel = 'ALERT ACKNOWLEDGED';
      }
      state.subtitle = 'Alert dismissed. Monitoring deploy-worker in the background.';
      appendLog('ALERT', 'Operator acknowledged failed deploy alert', 'warn');
      notify();
    },

    addLog(tag, message, level = 'info') {
      appendLog(tag, message, level);
      notify();
    },

    updateCompute(sample = {}) {
      const compute = state.telemetry.compute;
      if (typeof sample.cpu === 'number' && Number.isFinite(sample.cpu)) {
        const cpu = Math.max(1, Math.min(100, Math.round(sample.cpu)));
        compute.cpu = cpu;
        compute.cpuHistory = [...compute.cpuHistory.slice(-11), cpu];
      }
      if (typeof sample.mem === 'number' && Number.isFinite(sample.mem)) {
        const mem = Math.max(1, Math.min(100, Math.round(sample.mem)));
        compute.mem = mem;
        compute.memHistory = [...compute.memHistory.slice(-11), mem];
      }
      if (typeof sample.gpu === 'number' && Number.isFinite(sample.gpu)) {
        compute.gpu = Math.max(1, Math.min(100, Math.round(sample.gpu)));
      }
      if (typeof sample.netMbps === 'number' && Number.isFinite(sample.netMbps)) {
        compute.netMbps = Math.max(1, Math.round(sample.netMbps));
      }
      if (typeof sample.latencyMs === 'number' && Number.isFinite(sample.latencyMs)) {
        compute.latencyMs = Math.max(1, Math.round(sample.latencyMs));
      }
      if (typeof sample.source === 'string') {
        compute.source = sample.source;
      }
      if (typeof sample.hostname === 'string' && sample.hostname) {
        compute.hostname = sample.hostname;
      }
      if (typeof sample.uptimeSec === 'number' && Number.isFinite(sample.uptimeSec)) {
        compute.uptimeSec = Math.max(0, Math.round(sample.uptimeSec));
      }
      notify();
    },

    setSubtitle(text) {
      state.subtitle = String(text ?? '');
      notify();
    },

    setBriefingRunning(flag) {
      state.briefingRunning = Boolean(flag);
      notify();
    },

    setSpeaking(flag) {
      state.isSpeaking = Boolean(flag);
      if (!state.isSpeaking) {
        state.audioLevel = 0;
      }
      notify();
    },

    setListening(flag) {
      state.isListening = Boolean(flag);
      notify();
    },

    setAudioLevel(level) {
      const num = Number(level);
      state.audioLevel = Number.isFinite(num) ? Math.max(0, Math.min(1, num)) : 0;
      // Intentionally do not spam full DOM rerenders on every animation frame;
      // HologramRenderer reads audioLevel directly at 60fps.
    },

    setVoiceEnabled(flag) {
      state.voiceEnabled = Boolean(flag);
      notify();
    },

    setSfxEnabled(flag) {
      state.sfxEnabled = Boolean(flag);
      notify();
    },

    setSettingsOpen(flag) {
      state.settingsOpen = Boolean(flag);
      notify();
    },

    setAiConfig(patch = {}) {
      state.aiConfig = { ...state.aiConfig, ...patch };
      notify();
    },
  };
}
