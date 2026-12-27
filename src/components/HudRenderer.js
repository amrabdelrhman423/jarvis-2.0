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
  if (provider === 'gemini') return 'Cloud AI';
  if (provider === 'groq') return 'Cloud AI';
  if (provider === 'ollama') return 'Local AI';
  return 'Built-in';
}

export function createHudRenderer(store) {
  const appEl = document.getElementById('app');
  const statusChipEl = document.getElementById('system-status-chip');
  const logsEl = document.getElementById('system-logs-list');
  const servicesEl = document.getElementById('services-list');
  const servicesBadgeEl = document.getElementById('services-badge');
  const portsListEl = document.getElementById('ports-list');
  const cpuValEl = document.getElementById('cpu-val');
  const memValEl = document.getElementById('mem-val');
  const memGbEl = document.getElementById('mem-gb-meta');
  const gpuValEl = document.getElementById('gpu-val');
  const batValEl = document.getElementById('bat-val');
  const netValEl = document.getElementById('compute-net');
  const computeSourceEl = document.getElementById('compute-source');
  const computeUptimeEl = document.getElementById('compute-uptime');
  const computeSparkEl = document.getElementById('compute-sparkline');
  const disksListEl = document.getElementById('disks-list');
  const disksBadgeEl = document.getElementById('disks-badge');
  const topAppsEl = document.getElementById('top-apps-list');
  const reposBadgeEl = document.getElementById('git-repos-badge');
  const reposListEl = document.getElementById('git-repos-list');
  const tasksBadgeEl = document.getElementById('tasks-badge');
  const tasksListEl = document.getElementById('tasks-list');
  const metricEl = document.getElementById('metric-value');
  const sublabelEl = document.getElementById('metric-sublabel');
  const subtitleEl = document.getElementById('subtitle-text');
  const actionBarEl = document.getElementById('action-bar');
  const inspectBtnEl = document.getElementById('inspect-alert-btn');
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
    const c = t.compute || {};
    const disks = Array.isArray(t.disks) ? t.disks : [];
    const topApps = Array.isArray(t.topApps) ? t.topApps : [];
    const ports = Array.isArray(t.ports) ? t.ports : [];
    const services = Array.isArray(t.services) ? t.services : [];
    const gitRepos = Array.isArray(t.gitRepos) ? t.gitRepos : [];
    const tasks = Array.isArray(t.tasks) ? t.tasks : [];
    const alerts = Array.isArray(t.alerts) ? t.alerts : [];

    if (appEl) {
      appEl.dataset.mode = state.mode;
      appEl.dataset.theme = state.theme;
      appEl.dataset.scene = state.scene;
    }

    if (statusChipEl) {
      if (state.theme === 'alert' && state.activeAlert) {
        statusChipEl.textContent = `ALERT · ${String(state.activeAlert.metric || 'CHECK').toUpperCase()}`;
      } else if (alerts.length > 0) {
        statusChipEl.textContent = `${alerts.length} REAL ALERT${alerts.length > 1 ? 'S' : ''}`;
      } else {
        statusChipEl.textContent = 'SYSTEM NOMINAL';
      }
    }

    if (metricEl) metricEl.textContent = state.metric;
    if (sublabelEl) sublabelEl.textContent = state.sublabel;
    if (subtitleEl) subtitleEl.textContent = state.subtitle;

    if (actionBarEl) {
      actionBarEl.classList.toggle('is-visible', Boolean(state.pendingAction && state.activeAlert));
    }
    if (inspectBtnEl && state.activeAlert) {
      inspectBtnEl.title = state.activeAlert.title || 'Inspect in Dev Agent';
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

    // 1. Activity Log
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

    // 2. Real Local Services & Dev Ports
    if (servicesEl) {
      const onlineCount = services.filter((s) => s.status === 'online').length;
      if (servicesBadgeEl) {
        servicesBadgeEl.textContent = services.length ? `${onlineCount}/${services.length} ONLINE` : 'PROBING';
      }
      servicesEl.innerHTML = services.length
        ? services
            .map((svc) => {
              const isDown = svc.status !== 'online';
              const isFail = svc.status === 'failed';
              const barPct = isDown ? 100 : Math.min(100, Math.max(12, Math.round(((svc.latencyMs || 5) / 65) * 100)));
              const labelRight = isFail ? 'FAIL' : isDown ? 'OFF' : svc.detail || `${svc.latencyMs}ms`;
              return `<div class="service-row ${isFail ? 'is-failed' : isDown ? 'is-offline' : ''}" title="${escapeHtml(svc.detail || svc.status)}">
                <span class="svc-dot"></span>
                <span class="svc-name">${escapeHtml(svc.name)}</span>
                <span class="svc-bar"><span class="svc-bar-fill" style="display:block;width:${barPct}%"></span></span>
                <span class="svc-ms">${escapeHtml(labelRight)}</span>
              </div>`;
            })
            .join('')
        : '<div class="hud-empty">Scanning local services…</div>';
    }

    if (portsListEl) {
      portsListEl.innerHTML = ports.length
        ? ports
            .map(
              (p) =>
                `<button type="button" class="port-chip" data-inspect-port="${p.port}" data-port-proc="${escapeHtml(p.processName)}" title="Click to inspect :${p.port} (${escapeHtml(p.processName)}) in Dev Agent">:${p.port}</button>`,
            )
            .join('')
        : '<span class="hud-empty-inline">No dev ports detected</span>';
    }

    // 3. Compute & Hardware
    if (cpuValEl) cpuValEl.textContent = `${c.cpu ?? 0}%`;
    if (memValEl) memValEl.textContent = `${c.mem ?? 0}%`;
    if (memGbEl) {
      memGbEl.textContent = c.memTotalGB ? `${c.memUsedGB}/${c.memTotalGB} GB` : '';
    }
    if (gpuValEl) {
      gpuValEl.textContent =
        typeof c.gpu === 'number'
          ? `${c.gpu}%${typeof c.gpuTemp === 'number' ? ` · ${c.gpuTemp}°C` : ''}`
          : 'N/A';
      gpuValEl.title = c.gpuName ? `${c.gpuName} (${c.vramUsedMB || 0}/${c.vramTotalMB || 0} MB)` : 'No discrete GPU detected';
    }
    if (batValEl) {
      batValEl.textContent =
        typeof c.batteryPct === 'number'
          ? `${c.batteryPct}%${c.batteryPlugged ? ' ⚡' : ''}`
          : 'AC';
    }
    if (computeSourceEl) {
      computeSourceEl.textContent =
        c.source === 'local-os'
          ? `${c.hostname || 'LOCAL-PC'}${c.cores ? ` · ${c.cores}C` : ''}`
          : 'OFFLINE / STATIC';
    }
    if (netValEl) {
      netValEl.textContent = `NET ${c.netMbps ?? 0} Mb/s`;
    }
    if (computeUptimeEl) computeUptimeEl.textContent = `UP ${renderUptime(c.uptimeSec)}`;
    if (computeSparkEl) {
      const cpuPts = buildSparklinePoints(c.cpuHistory);
      const memPts = buildSparklinePoints(c.memHistory);
      computeSparkEl.innerHTML = `
        <polyline fill="none" stroke="var(--accent-bright)" stroke-opacity="0.38" stroke-width="1.4" points="${memPts}"></polyline>
        <polyline fill="none" stroke="var(--accent)" stroke-width="2" points="${cpuPts}"></polyline>
      `;
    }

    // 4. Storage & Top Apps
    if (disksBadgeEl) {
      disksBadgeEl.textContent = disks.length ? `${disks.length} DRIVES` : 'SCANNING';
    }
    if (disksListEl) {
      disksListEl.innerHTML = disks.length
        ? disks
            .map((d) => {
              const warn = d.usedPct >= 85;
              return `<button type="button" class="disk-row ${warn ? 'is-warn' : ''}" data-inspect-disk="${escapeHtml(d.drive)}" data-disk-pct="${d.usedPct}" data-disk-free="${d.freeGB}" title="Click to inspect ${escapeHtml(d.drive)} disk usage in Dev Agent">
                <span class="disk-name">${escapeHtml(d.drive)}</span>
                <span class="disk-track"><span class="disk-fill" style="width:${d.usedPct}%"></span></span>
                <span class="disk-meta">${d.usedPct}% · ${d.freeGB}G</span>
              </button>`;
            })
            .join('')
        : '<div class="hud-empty">Reading local drives…</div>';
    }

    if (topAppsEl) {
      topAppsEl.innerHTML = topApps.length
        ? topApps
            .slice(0, 5)
            .map(
              (app) => `<button type="button" class="app-row" data-inspect-app="${escapeHtml(app.name)}" data-app-mem="${app.memMB}" title="Click to inspect ${escapeHtml(app.name)} in Dev Agent">
                <span class="app-name">${escapeHtml(app.name)}${app.count > 1 ? ` <small>(${app.count})</small>` : ''}</span>
                <span class="app-mem">${app.memMB} MB</span>
              </button>`,
            )
            .join('')
        : '<div class="hud-empty">Loading top processes…</div>';
    }

    // 5. Real Git Projects
    if (reposBadgeEl) {
      const dirty = gitRepos.filter((r) => r.dirtyCount > 0).length;
      reposBadgeEl.textContent = gitRepos.length ? `${gitRepos.length} REPOS${dirty ? ` · ${dirty} MOD` : ''}` : 'SCANNING';
    }
    if (reposListEl) {
      reposListEl.innerHTML = gitRepos.length
        ? gitRepos
            .map((r) => {
              const dirty = r.dirtyCount > 0;
              return `<div class="repo-row ${dirty ? 'is-dirty' : ''}">
                <div class="repo-main">
                  <span class="repo-name" title="${escapeHtml(r.path)}">${escapeHtml(r.name)}</span>
                  <span class="repo-sub">${escapeHtml(r.branch)} · <span class="${dirty ? 'repo-dirty-txt' : 'repo-clean-txt'}">${dirty ? `${r.dirtyCount} mod` : 'clean'}</span>${r.lastCommit ? ` · ${escapeHtml(r.lastCommit)}` : ''}</span>
                </div>
                <div class="repo-actions">
                  <button type="button" class="repo-btn" data-repo-code="${escapeHtml(r.path)}" title="Open in VS Code">Code</button>
                  <button type="button" class="repo-btn repo-btn-agent" data-repo-agent="${escapeHtml(r.path)}" title="Set active folder in Dev Agent">Agent</button>
                </div>
              </div>`;
            })
            .join('')
        : '<div class="hud-empty">No git repos found in allowed folders.</div>';
    }

    // 6. Editable Today's Tasks
    if (tasksBadgeEl) {
      const open = tasks.filter((x) => !x.done).length;
      tasksBadgeEl.textContent = `${open} OPEN`;
    }
    if (tasksListEl) {
      tasksListEl.innerHTML = tasks.length
        ? tasks
            .map(
              (item) => `<div class="task-row ${item.done ? 'is-done' : ''}">
                <input type="checkbox" class="task-check" data-task-toggle="${escapeHtml(item.id)}" ${item.done ? 'checked' : ''} aria-label="Toggle task" />
                <span class="task-title">${escapeHtml(item.title)}</span>
                ${item.time ? `<span class="task-time">${escapeHtml(item.time)}</span>` : ''}
                <button type="button" class="task-del" data-task-delete="${escapeHtml(item.id)}" title="Delete task">×</button>
              </div>`,
            )
            .join('')
        : '<div class="hud-empty">No tasks yet. Add one above or ask Jarvis by voice.</div>';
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
