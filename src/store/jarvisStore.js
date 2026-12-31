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

  const dismissedAlertIds = new Set();

  const state = {
    mode: 'standby',
    scene: 'orb',
    theme: 'normal',
    subtitle: 'Hey Jarvis, give me a system briefing.',
    metric: 'ONLINE',
    sublabel: 'REAL PC TELEMETRY · STAND BY',
    briefingRunning: false,
    activeAlert: null,
    pendingAction: null,
    isSpeaking: false,
    isListening: false,
    audioLevel: 0,
    audioBands: new Float32Array(32),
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

  function computeDefaultsForScene(scene) {
    const t = state.telemetry;
    const c = t.compute || {};
    const svcs = Array.isArray(t.services) ? t.services : [];
    const ports = Array.isArray(t.ports) ? t.ports : [];
    const net = t.network || {};
    const alerts = Array.isArray(t.alerts) ? t.alerts : [];

    if (scene === 'orb') {
      const bat = typeof c.batteryPct === 'number' ? ` · BAT ${c.batteryPct}%` : '';
      return {
        metric: alerts.length ? `${alerts.length} ALERT${alerts.length > 1 ? 'S' : ''}` : 'ONLINE',
        sublabel: `${String(c.hostname || 'LOCAL-PC').toUpperCase()}${bat}`,
      };
    }
    if (scene === 'revenue') {
      const gpuPart = typeof c.gpuTemp === 'number' ? ` · GPU ${c.gpuTemp}°C` : '';
      return {
        metric: `CPU ${c.cpu ?? 0}%`,
        sublabel: `MEM ${c.mem ?? 0}%${gpuPart}`,
      };
    }
    if (scene === 'globe') {
      const lat = typeof net.latencyMs === 'number' ? `${net.latencyMs} ms` : net.online ? 'ONLINE' : 'OFFLINE';
      return {
        metric: lat,
        sublabel: `NET ${c.netMbps ?? 0} Mb/s · ${ports.length} PORTS`,
      };
    }
    if (scene === 'servers') {
      const online = svcs.filter((s) => s.status === 'online').length;
      return {
        metric: svcs.length ? `${online}/${svcs.length}` : 'PROBING',
        sublabel: 'LOCAL SERVICES ONLINE',
      };
    }
    if (scene === 'alert') {
      const current = state.activeAlert || alerts[0] || null;
      return {
        metric: current ? current.metric : 'NOMINAL',
        sublabel: current ? current.sublabel : 'NO ACTIVE ALERTS',
      };
    }
    return { metric: 'ONLINE', sublabel: 'ALL SUBSYSTEMS READY' };
  }

  function applyComputeFields(sample = {}) {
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
    if (typeof sample.memUsedGB === 'number' && Number.isFinite(sample.memUsedGB)) {
      compute.memUsedGB = sample.memUsedGB;
    }
    if (typeof sample.memTotalGB === 'number' && Number.isFinite(sample.memTotalGB)) {
      compute.memTotalGB = sample.memTotalGB;
    }
    if (sample.gpu === null || (typeof sample.gpu === 'number' && Number.isFinite(sample.gpu))) {
      compute.gpu = sample.gpu === null ? null : Math.max(0, Math.min(100, Math.round(sample.gpu)));
    }
    if (sample.gpuName !== undefined) compute.gpuName = sample.gpuName || null;
    if (sample.gpuTemp === null || (typeof sample.gpuTemp === 'number' && Number.isFinite(sample.gpuTemp))) {
      compute.gpuTemp = sample.gpuTemp;
    }
    if (sample.vramUsedMB !== undefined) compute.vramUsedMB = sample.vramUsedMB;
    if (sample.vramTotalMB !== undefined) compute.vramTotalMB = sample.vramTotalMB;
    if (sample.batteryPct !== undefined) compute.batteryPct = sample.batteryPct;
    if (sample.batteryPlugged !== undefined) compute.batteryPlugged = sample.batteryPlugged;
    if (typeof sample.netMbps === 'number' && Number.isFinite(sample.netMbps)) {
      compute.netMbps = Math.max(0, sample.netMbps);
      state.telemetry.network.netMbps = compute.netMbps;
    }
    if (typeof sample.netAdapter === 'string') {
      compute.netAdapter = sample.netAdapter;
      state.telemetry.network.adapter = sample.netAdapter;
    }
    if (typeof sample.cores === 'number' && Number.isFinite(sample.cores)) {
      compute.cores = sample.cores;
    }
    if (typeof sample.source === 'string') {
      compute.source = sample.source;
    }
    if (typeof sample.hostname === 'string' && sample.hostname) {
      compute.hostname = sample.hostname;
    }
    if (typeof sample.uptimeSec === 'number' && Number.isFinite(sample.uptimeSec)) {
      compute.uptimeSec = Math.max(0, Math.round(sample.uptimeSec));
    } else if (typeof sample.uptime === 'number' && Number.isFinite(sample.uptime)) {
      compute.uptimeSec = Math.max(0, Math.round(sample.uptime));
    }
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
      state.subtitle = 'Hey Jarvis, give me a system briefing.';
      state.briefingRunning = false;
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
        state.theme = nextScene === 'alert' && state.activeAlert ? 'alert' : nextScene === 'alert' ? 'alert' : 'normal';
      }

      const defaults = computeDefaultsForScene(nextScene);
      state.metric = typeof opts.metric === 'string' ? opts.metric : defaults.metric;
      state.sublabel = typeof opts.sublabel === 'string' ? opts.sublabel : defaults.sublabel;

      if (typeof opts.subtitle === 'string') {
        state.subtitle = opts.subtitle;
      }

      notify();
    },

    activateRealAlert(alert) {
      if (!alert) return;
      state.mode = 'active';
      state.scene = 'alert';
      state.theme = 'alert';
      state.activeAlert = alert;
      state.metric = alert.metric || 'ALERT';
      state.sublabel = alert.sublabel || alert.title || 'SYSTEM ALERT';
      state.subtitle = `${alert.title}. ${alert.detail || ''}`.trim();
      state.pendingAction = {
        id: 'inspect-alert',
        label: 'Inspect in Dev Agent',
        alert,
      };
      appendLog('ALERT', `${alert.title} (${alert.detail || ''})`, 'alert');
      notify();
    },

    dismissAlert() {
      if (state.activeAlert?.id) {
        dismissedAlertIds.add(state.activeAlert.id);
      }
      state.activeAlert = null;
      state.pendingAction = null;
      state.theme = 'normal';
      if (state.scene === 'alert') {
        state.scene = 'orb';
        const d = computeDefaultsForScene('orb');
        state.metric = d.metric;
        state.sublabel = d.sublabel;
      }
      state.subtitle = 'Alert dismissed. Monitoring continues in the background.';
      appendLog('ALERT', 'Operator dismissed active system alert', 'warn');
      notify();
    },

    addLog(tag, message, level = 'info') {
      appendLog(tag, message, level);
      notify();
    },

    updateCompute(sample = {}) {
      applyComputeFields(sample);
      notify();
    },

    updateWorkspaceTelemetry(payload = {}) {
      if (payload.compute) {
        applyComputeFields({ ...payload.compute, source: 'local-os' });
      }
      if (Array.isArray(payload.disks)) state.telemetry.disks = payload.disks;
      if (Array.isArray(payload.topApps)) state.telemetry.topApps = payload.topApps;
      if (Array.isArray(payload.ports)) state.telemetry.ports = payload.ports;
      if (Array.isArray(payload.services)) state.telemetry.services = payload.services;
      if (Array.isArray(payload.gitRepos)) state.telemetry.gitRepos = payload.gitRepos;
      if (payload.network && typeof payload.network === 'object') {
        state.telemetry.network = { ...state.telemetry.network, ...payload.network };
      }
      if (Array.isArray(payload.alerts)) {
        state.telemetry.alerts = payload.alerts;
        const activeHigh = payload.alerts.find(
          (a) => (a.severity === 'critical' || a.severity === 'high') && !dismissedAlertIds.has(a.id),
        );
        if (activeHigh && !state.activeAlert) {
          state.activeAlert = activeHigh;
          state.pendingAction = {
            id: 'inspect-alert',
            label: 'Inspect in Dev Agent',
            alert: activeHigh,
          };
          appendLog('ALERT', activeHigh.title, 'warn');
        } else if (!activeHigh && state.activeAlert && !payload.alerts.some((a) => a.id === state.activeAlert.id)) {
          state.activeAlert = null;
          state.pendingAction = null;
        }
      }
      notify();
    },

    setTasks(tasks) {
      state.telemetry.tasks = Array.isArray(tasks) ? tasks : [];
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
      if (!state.isSpeaking && !state.isListening) {
        state.audioLevel = 0;
        state.audioBands.fill(0);
      }
      notify();
    },

    setListening(flag) {
      state.isListening = Boolean(flag);
      if (!state.isSpeaking && !state.isListening) {
        state.audioLevel = 0;
        state.audioBands.fill(0);
      }
      notify();
    },

    setAudioLevel(level) {
      const num = Number(level);
      state.audioLevel = Number.isFinite(num) ? Math.max(0, Math.min(1, num)) : 0;
    },

    setAudioBands(bands) {
      const target = state.audioBands;
      if (!bands || typeof bands.length !== 'number') {
        target.fill(0);
        return;
      }
      const len = Math.min(target.length, bands.length);
      for (let i = 0; i < target.length; i++) {
        if (i < len) {
          const num = Number(bands[i]);
          target[i] = Number.isFinite(num) ? Math.max(0, Math.min(1, num)) : 0;
        } else {
          target[i] = 0;
        }
      }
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
