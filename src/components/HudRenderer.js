import { formatINR } from '../data/mockTelemetry.js';

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildSparklinePoints(values, width = 240, height = 34) {
  const arr = Array.isArray(values) && values.length ? values : [0, 0];
  const min = Math.min(...arr, 0);
  const max = Math.max(...arr, 100);
  const range = Math.max(1, max - min);
  return arr
    .map((val, idx) => {
      const x = arr.length === 1 ? 0 : (idx / (arr.length - 1)) * width;
      const y = height - 4 - ((val - min) / range) * (height - 8);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
}

function renderUptime(seconds) {
  const s = Math.max(0, Math.floor(seconds || 0));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${d}d ${h}h ${m}m`;
}

function providerLabel(provider) {
  if (provider === 'gemini') return 'Gemini Free';
  if (provider === 'groq') return 'Groq Free';
  if (provider === 'ollama') return 'Ollama Local';
  return 'Built-in $0';
}

export function createHudRenderer(store) {
  const appEl = document.getElementById('app');
  const statusChipEl = document.getElementById('system-status-chip');
  const logsEl = document.getElementById('system-logs-list');
  const servicesEl = document.getElementById('services-list');
  const servicesBadgeEl = document.getElementById('services-badge');
  const cpuValEl = document.getElementById('cpu-val');
  const memValEl = document.getElementById('mem-val');
  const computeSourceEl = document.getElementById('compute-source');
  const computeUptimeEl = document.getElementById('compute-uptime');
  const computeSparkEl = document.getElementById('compute-sparkline');
  const revHeroEl = document.getElementById('revenue-hero');
  const revDeltaEl = document.getElementById('revenue-delta');
  const revMrrEl = document.getElementById('revenue-mrr');
  const revOrdersEl = document.getElementById('revenue-orders');
  const revTicketEl = document.getElementById('revenue-ticket');
  const revSparkEl = document.getElementById('revenue-sparkline');
  const visBadgeEl = document.getElementById('visitors-badge');
  const visRegionsEl = document.getElementById('visitors-regions');
  const scheduleEl = document.getElementById('schedule-list');
  const metricEl = document.getElementById('metric-value');
  const sublabelEl = document.getElementById('metric-sublabel');
  const subtitleEl = document.getElementById('subtitle-text');
  const actionBarEl = document.getElementById('action-bar');
  const scenePillsEl = document.getElementById('scene-pills');
  const providerPillEl = document.getElementById('provider-pill');
  const voiceToggleEl = document.getElementById('voice-toggle');
  const sfxToggleEl = document.getElementById('sfx-toggle');
  const micBtnEl = document.getElementById('mic-btn');
  const briefingBtnEl = document.getElementById('play-briefing-btn');
  const modeToggleEl = document.getElementById('mode-toggle-btn');
  const settingsModalEl = document.getElementById('settings-modal');
  const settingsProviderEl = document.getElementById('settings-provider');
  const settingsGeminiEl = document.getElementById('settings-gemini-key');
  const settingsGroqEl = document.getElementById('settings-groq-key');
  const settingsOllamaUrlEl = document.getElementById('settings-ollama-url');
  const settingsOllamaModelEl = document.getElementById('settings-ollama-model');
  const geminiGroupEl = document.getElementById('field-gemini');
  const groqGroupEl = document.getElementById('field-groq');
  const ollamaUrlGroupEl = document.getElementById('field-ollama-url');
  const ollamaModelGroupEl = document.getElementById('field-ollama-model');

  let wasModalOpen = false;

  function syncSettingsVisibility(provider) {
    if (geminiGroupEl) geminiGroupEl.style.display = provider === 'gemini' ? 'flex' : 'none';
    if (groqGroupEl) groqGroupEl.style.display = provider === 'groq' ? 'flex' : 'none';
    if (ollamaUrlGroupEl) ollamaUrlGroupEl.style.display = provider === 'ollama' ? 'flex' : 'none';
    if (ollamaModelGroupEl) ollamaModelGroupEl.style.display = provider === 'ollama' ? 'flex' : 'none';
  }

  function render(state) {
    const t = state.telemetry;
    if (appEl) {
      appEl.dataset.mode = state.mode;
      appEl.dataset.theme = state.theme;
      appEl.dataset.scene = state.scene;
    }

    if (statusChipEl) {
      statusChipEl.textContent = state.theme === 'alert' ? 'ALERT · DEPLOY FAILED' : 'SYSTEM NOMINAL';
    }

    if (metricEl) metricEl.textContent = state.metric;
    if (sublabelEl) sublabelEl.textContent = state.sublabel;
    if (subtitleEl) subtitleEl.textContent = state.subtitle;

    if (actionBarEl) {
      actionBarEl.classList.toggle('is-visible', Boolean(state.pendingAction));
    }

    if (scenePillsEl) {
      const pills = scenePillsEl.querySelectorAll('[data-scene]');
      pills.forEach((btn) => {
        btn.classList.toggle('is-active', btn.dataset.scene === state.scene);
      });
    }

    if (providerPillEl) providerPillEl.textContent = providerLabel(state.aiConfig.provider);
    if (voiceToggleEl) {
      voiceToggleEl.textContent = state.voiceEnabled ? 'Voice On' : 'Voice Off';
      voiceToggleEl.classList.toggle('is-active', state.voiceEnabled);
    }
    if (sfxToggleEl) {
      sfxToggleEl.textContent = state.sfxEnabled ? 'SFX On' : 'SFX Off';
      sfxToggleEl.classList.toggle('is-active', state.sfxEnabled);
    }
    if (micBtnEl) {
      micBtnEl.classList.toggle('is-listening', state.isListening);
      micBtnEl.textContent = state.isListening ? 'Listening…' : 'Mic';
    }
    if (briefingBtnEl) {
      briefingBtnEl.textContent = state.briefingRunning ? '■ Stop Briefing' : '▶ Play Briefing';
    }
    if (modeToggleEl) {
      modeToggleEl.textContent = state.mode === 'active' ? 'Standby' : 'Wake HUD';
    }

    // Logs
    if (logsEl) {
      logsEl.innerHTML = t.logs
        .slice(-10)
        .reverse()
        .map((entry) => {
          const cls = entry.level === 'alert' ? 'is-alert' : entry.level === 'warn' ? 'is-warn' : '';
          return `<div class="log-row ${cls}">
            <span class="log-time">${escapeHtml(entry.time)}</span>
            <span class="log-tag">${escapeHtml(entry.tag)}</span>
            <span class="log-msg" title="${escapeHtml(entry.message)}">${escapeHtml(entry.message)}</span>
          </div>`;
        })
        .join('');
    }

    // Services
    if (servicesEl) {
      const healthyCount = t.services.filter((s) => s.status === 'online').length;
      if (servicesBadgeEl) {
        servicesBadgeEl.textContent = `${healthyCount}/${t.services.length} ONLINE`;
      }
      servicesEl.innerHTML = t.services
        .map((svc) => {
          const failed = svc.status === 'failed';
          const barPct = failed ? 100 : Math.min(100, Math.max(12, Math.round((svc.latencyMs / 65) * 100)));
          return `<div class="service-row ${failed ? 'is-failed' : ''}">
            <span class="svc-dot"></span>
            <span class="svc-name">${escapeHtml(svc.name)}</span>
            <span class="svc-bar"><span class="svc-bar-fill" style="display:block;width:${barPct}%"></span></span>
            <span class="svc-ms">${failed ? 'FAIL' : `${svc.latencyMs}ms`}</span>
          </div>`;
        })
        .join('');
    }

    // Compute
    if (cpuValEl) cpuValEl.textContent = `${t.compute.cpu}%`;
    if (memValEl) memValEl.textContent = `${t.compute.mem}%`;
    if (computeSourceEl) {
      computeSourceEl.textContent =
        t.compute.source === 'local-os'
          ? `LIVE OS · ${t.compute.hostname || 'local'}`
          : `SIM · GPU ${t.compute.gpu}%`;
    }
    if (computeUptimeEl) computeUptimeEl.textContent = `UP ${renderUptime(t.compute.uptimeSec)}`;
    if (computeSparkEl) {
      const cpuPts = buildSparklinePoints(t.compute.cpuHistory);
      const memPts = buildSparklinePoints(t.compute.memHistory);
      computeSparkEl.innerHTML = `
        <polyline fill="none" stroke="var(--accent-bright)" stroke-opacity="0.38" stroke-width="1.4" points="${memPts}"></polyline>
        <polyline fill="none" stroke="var(--accent)" stroke-width="2" points="${cpuPts}"></polyline>
      `;
    }

    // Revenue
    if (revHeroEl) revHeroEl.textContent = formatINR(t.revenue.today);
    if (revDeltaEl) revDeltaEl.textContent = `+${t.revenue.deltaPct}%`;
    if (revMrrEl) revMrrEl.textContent = t.revenue.mrr;
    if (revOrdersEl) revOrdersEl.textContent = t.revenue.orders.toLocaleString('en-US');
    if (revTicketEl) revTicketEl.textContent = t.revenue.avgTicket;
    if (revSparkEl) {
      const revPts = buildSparklinePoints(t.revenue.hourlyBars);
      revSparkEl.innerHTML = `<polyline fill="none" stroke="var(--accent)" stroke-width="2" points="${revPts}"></polyline>`;
    }

    // Visitors
    if (visBadgeEl) visBadgeEl.textContent = `${t.visitors.online.toLocaleString('en-US')} LIVE`;
    if (visRegionsEl) {
      visRegionsEl.innerHTML = t.visitors.regions
        .map(
          (r) => `<div class="region-row">
            <span class="region-name">${escapeHtml(r.name)}</span>
            <span class="region-track"><span class="region-fill" style="display:block;width:${r.pct}%"></span></span>
            <span class="region-pct">${r.pct}%</span>
          </div>`,
        )
        .join('');
    }

    // Schedule
    if (scheduleEl) {
      scheduleEl.innerHTML = t.schedule
        .map((item) => {
          const cls =
            item.status === 'NOW' ? 'is-now' : item.status === 'DONE' ? 'is-done' : '';
          return `<div class="schedule-row ${cls}">
            <span class="sched-time">${escapeHtml(item.time)}</span>
            <span class="sched-title">${escapeHtml(item.title)}</span>
            <span class="sched-status">${escapeHtml(item.status)}</span>
          </div>`;
        })
        .join('');
    }

    // Settings Modal
    if (settingsModalEl) {
      settingsModalEl.classList.toggle('is-open', state.settingsOpen);
      if (state.settingsOpen && !wasModalOpen) {
        if (settingsProviderEl) settingsProviderEl.value = state.aiConfig.provider;
        if (settingsGeminiEl) settingsGeminiEl.value = state.aiConfig.geminiKey || '';
        if (settingsGroqEl) settingsGroqEl.value = state.aiConfig.groqKey || '';
        if (settingsOllamaUrlEl) settingsOllamaUrlEl.value = state.aiConfig.ollamaUrl || 'http://localhost:11434';
        if (settingsOllamaModelEl) settingsOllamaModelEl.value = state.aiConfig.ollamaModel || 'qwen2.5:7b';
        syncSettingsVisibility(state.aiConfig.provider);
      }
      wasModalOpen = state.settingsOpen;
    }
  }

  if (settingsProviderEl) {
    settingsProviderEl.addEventListener('change', () => {
      syncSettingsVisibility(settingsProviderEl.value);
    });
  }

  const unsubscribe = store.subscribe(render);
  render(store.getState());

  return {
    destroy: unsubscribe,
  };
}
