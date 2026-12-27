export const VALID_SCENES = ['orb', 'revenue', 'globe', 'servers', 'alert'];
export const DEFAULT_GEMINI_MODELS = ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-3-flash-preview'];

function normalizeScene(scene) {
  const clean = String(scene || '').toLowerCase().trim();
  return VALID_SCENES.includes(clean) ? clean : 'orb';
}

function normalizeTheme(theme, scene) {
  if (String(theme || '').toLowerCase().trim() === 'alert') return 'alert';
  if (scene === 'alert') return 'alert';
  return 'normal';
}

export function parseJarvisResponse(rawText) {
  const text = typeof rawText === 'string' ? rawText.trim() : '';
  if (!text) {
    return {
      speech: 'Standing by. Ask me about revenue, visitors, servers, or deploys.',
      scene: 'orb',
      theme: 'normal',
      highlightMetric: null,
      sublabel: null,
      suggestedAction: null,
    };
  }

  let candidate = text;
  const fencedMatch = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fencedMatch && fencedMatch[1]) {
    candidate = fencedMatch[1].trim();
  } else {
    const firstBrace = text.indexOf('{');
    const lastBrace = text.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      candidate = text.slice(firstBrace, lastBrace + 1);
    }
  }

  try {
    const parsed = JSON.parse(candidate);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const scene = normalizeScene(parsed.scene);
      const theme = normalizeTheme(parsed.theme, scene);
      const speech =
        typeof parsed.speech === 'string' && parsed.speech.trim()
          ? parsed.speech.trim()
          : typeof parsed.message === 'string' && parsed.message.trim()
            ? parsed.message.trim()
            : 'Understood, boss.';
      return {
        speech,
        scene,
        theme,
        highlightMetric:
          typeof parsed.highlightMetric === 'string' && parsed.highlightMetric.trim()
            ? parsed.highlightMetric.trim()
            : null,
        sublabel:
          typeof parsed.sublabel === 'string' && parsed.sublabel.trim()
            ? parsed.sublabel.trim()
            : null,
        suggestedAction:
          typeof parsed.suggestedAction === 'string' && parsed.suggestedAction.trim()
            ? parsed.suggestedAction.trim()
            : null,
      };
    }
  } catch {
    // Plain text fallback below
  }

  return {
    speech: text,
    scene: 'orb',
    theme: 'normal',
    highlightMetric: null,
    sublabel: null,
    suggestedAction: null,
  };
}

export function buildSystemPrompt(state) {
  const t = state?.telemetry || {};
  return [
    'You are Jarvis 2.0, a concise, calm holographic PC & developer assistant.',
    'Always respond ONLY with valid JSON matching this exact schema:',
    '{"speech":"1-2 short sentences","scene":"orb|revenue|globe|servers|alert","theme":"normal|alert","highlightMetric":"short KPI or null","sublabel":"short uppercase label or null","suggestedAction":"short action or null"}',
    'Scene meanings: orb=PC overview/tasks, revenue=CPU/RAM/GPU compute charts, globe=network/ports/git, servers=local services, alert=system warnings.',
    `Current live PC telemetry JSON: ${JSON.stringify({
      compute: t.compute,
      disks: t.disks,
      topApps: (t.topApps || []).slice(0, 5),
      ports: (t.ports || []).slice(0, 8),
      services: t.services,
      gitRepos: t.gitRepos,
      tasks: (t.tasks || []).slice(0, 8),
      alerts: t.alerts,
      network: t.network,
    })}`,
  ].join('\n');
}

export function runBuiltinEngine(query, state) {
  const q = String(query || '').toLowerCase().trim();
  const telemetry = state?.telemetry || {};
  const compute = telemetry.compute || { cpu: 0, mem: 0 };
  const disks = telemetry.disks || [];
  const topApps = telemetry.topApps || [];
  const ports = telemetry.ports || [];
  const services = telemetry.services || [];
  const gitRepos = telemetry.gitRepos || [];
  const tasks = telemetry.tasks || [];
  const alerts = telemetry.alerts || [];
  const network = telemetry.network || {};

  if (/\b(standby|sleep|minimize|close hud|hide panels|good night|reset)\b/.test(q)) {
    return {
      speech: 'Returning to standby. Say Hey Jarvis whenever you need me.',
      scene: 'orb',
      theme: 'normal',
      highlightMetric: 'ONLINE',
      sublabel: 'STANDBY MODE',
      suggestedAction: null,
      command: 'standby',
    };
  }

  if (/\b(briefing|update|status report|morning|summary|overview|wake|hey jarvis|hello|hi)\b/.test(q)) {
    return {
      speech: 'Launching your live PC and developer briefing now.',
      scene: 'orb',
      theme: 'normal',
      highlightMetric: 'ONLINE',
      sublabel: 'LIVE BRIEFING',
      suggestedAction: null,
      command: 'briefing',
    };
  }

  if (/\b(disk|drive|storage|space|free|full|ssd|c:|d:)\b/.test(q)) {
    const primary = disks.find((d) => /^C:/i.test(d.drive)) || disks[0];
    if (primary) {
      const warn = primary.usedPct >= 85;
      return {
        speech: `Drive ${primary.drive} is ${primary.usedPct} percent full with ${primary.freeGB} gigabytes free out of ${primary.totalGB}.`,
        scene: warn ? 'alert' : 'revenue',
        theme: warn ? 'alert' : 'normal',
        highlightMetric: `${primary.usedPct}% USED`,
        sublabel: `DRIVE ${primary.drive} · ${primary.freeGB} GB FREE`,
        suggestedAction: warn ? 'Inspect in Dev Agent' : null,
        command: null,
      };
    }
    return {
      speech: 'Storage telemetry is still loading.',
      scene: 'orb',
      theme: 'normal',
      highlightMetric: 'PROBING',
      sublabel: 'STORAGE',
      suggestedAction: null,
      command: null,
    };
  }

  if (/\b(app|apps|process|processes|program|chrome|memory hog|using ram)\b/.test(q)) {
    const top = topApps.slice(0, 3).map((a) => `${a.name} (${a.memMB} MB)`).join(', ');
    return {
      speech: top ? `Top memory apps are ${top}.` : 'Process telemetry is still loading.',
      scene: 'revenue',
      theme: 'normal',
      highlightMetric: topApps[0] ? `${topApps[0].memMB} MB` : 'PROBING',
      sublabel: topApps[0] ? `TOP APP · ${topApps[0].name.toUpperCase()}` : 'TOP PROCESSES',
      suggestedAction: null,
      command: null,
    };
  }

  if (/\b(git|repo|repos|project|projects|branch|uncommitted|dirty|commit)\b/.test(q)) {
    const dirty = gitRepos.filter((r) => r.dirtyCount > 0);
    return {
      speech: gitRepos.length
        ? `Tracking ${gitRepos.length} git repositories. ${dirty.length} ${dirty.length === 1 ? 'has' : 'have'} uncommitted changes.`
        : 'No git repositories found in your allowed folders yet.',
      scene: 'globe',
      theme: 'normal',
      highlightMetric: `${gitRepos.length} REPOS`,
      sublabel: `${dirty.length} WITH CHANGES`,
      suggestedAction: null,
      command: null,
    };
  }

  if (/\b(port|ports|network|net|internet|wifi|ping|latency|listening)\b/.test(q)) {
    const lat = typeof network.latencyMs === 'number' ? `${network.latencyMs} ms` : network.online ? 'ONLINE' : 'OFFLINE';
    const samplePorts = ports.slice(0, 4).map((p) => `:${p.port}`).join(', ');
    return {
      speech: `Internet latency is ${lat} with ${ports.length} active listening ports${samplePorts ? ` including ${samplePorts}` : ''}.`,
      scene: 'globe',
      theme: network.online === false ? 'alert' : 'normal',
      highlightMetric: lat,
      sublabel: `NET ${compute.netMbps ?? 0} Mb/s · ${ports.length} PORTS`,
      suggestedAction: null,
      command: null,
    };
  }

  if (/\b(alert|alerts|warning|error|issue|problem|health|fail)\b/.test(q)) {
    const topAlert = alerts[0];
    if (topAlert) {
      return {
        speech: `${topAlert.title}. ${topAlert.detail}. You can inspect it in Dev Agent.`,
        scene: 'alert',
        theme: 'alert',
        highlightMetric: topAlert.metric,
        sublabel: topAlert.sublabel,
        suggestedAction: 'Inspect in Dev Agent',
        command: null,
      };
    }
    return {
      speech: 'All monitored systems are healthy with no active alerts.',
      scene: 'orb',
      theme: 'normal',
      highlightMetric: 'HEALTHY',
      sublabel: 'NO ACTIVE ALERTS',
      suggestedAction: null,
      command: null,
    };
  }

  if (/\b(cpu|ram|mem|memory|gpu|battery|compute|temp|temperature|hardware|pc)\b/.test(q)) {
    const gpuStr = typeof compute.gpu === 'number' ? `, GPU at ${compute.gpu}% (${compute.gpuTemp ?? '?'}°C)` : '';
    const batStr = typeof compute.batteryPct === 'number' ? `, battery ${compute.batteryPct}%` : '';
    return {
      speech: `CPU is at ${compute.cpu}% and memory is at ${compute.mem}%${gpuStr}${batStr}.`,
      scene: 'revenue',
      theme: 'normal',
      highlightMetric: `CPU ${compute.cpu}%`,
      sublabel: `MEM ${compute.mem}%${typeof compute.gpuTemp === 'number' ? ` · GPU ${compute.gpuTemp}°C` : ''}`,
      suggestedAction: null,
      command: null,
    };
  }

  if (/\b(service|services|ollama|docker|server|servers|local)\b/.test(q)) {
    const online = services.filter((s) => s.status === 'online').length;
    return {
      speech: services.length
        ? `${online} of ${services.length} local services are online.`
        : 'Local services status is still loading.',
      scene: 'servers',
      theme: 'normal',
      highlightMetric: services.length ? `${online}/${services.length}` : 'PROBING',
      sublabel: 'LOCAL SERVICES ONLINE',
      suggestedAction: null,
      command: null,
    };
  }

  if (/\b(task|tasks|todo|schedule|today|agenda|reminder)\b/.test(q)) {
    const open = tasks.filter((t) => !t.done);
    const next = open[0];
    return {
      speech: next
        ? `You have ${open.length} open task${open.length > 1 ? 's' : ''}. Next up is ${next.title}${next.time ? ` at ${next.time}` : ''}.`
        : 'Your task list is clear for today.',
      scene: 'orb',
      theme: 'normal',
      highlightMetric: `${open.length} OPEN`,
      sublabel: next ? next.title.toUpperCase().slice(0, 24) : 'TASKS CLEAR',
      suggestedAction: null,
      command: null,
    };
  }

  return {
    speech: 'Standing by. Ask about CPU, GPU, drives, top apps, ports, git repos, local services, tasks, or alerts.',
    scene: 'orb',
    theme: 'normal',
    highlightMetric: 'READY',
    sublabel: 'REAL PC TELEMETRY ENGINE',
    suggestedAction: null,
    command: null,
  };
}

async function callProxyChat(query, state, aiConfig, fetchImpl) {
  const res = await fetchImpl('/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      query,
      provider: aiConfig.provider,
      systemPrompt: buildSystemPrompt(state),
      geminiKey: aiConfig.geminiKey || '',
      groqKey: aiConfig.groqKey || '',
      ollamaUrl: aiConfig.ollamaUrl || 'http://localhost:11434',
      ollamaModel: aiConfig.ollamaModel || 'qwen2.5:7b',
    }),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    let errMsg = `Proxy error ${res.status}: ${errText || res.statusText}`;
    let fromProxy = false;
    try {
      const errJson = JSON.parse(errText);
      if (errJson && errJson.ok === false && typeof errJson.error === 'string') {
        errMsg = errJson.error;
        fromProxy = true;
      }
    } catch {
      // Non-JSON response means proxy endpoint is likely unavailable (e.g. static host)
    }
    const err = new Error(errMsg);
    if (fromProxy) err.fromProxy = true;
    throw err;
  }
  const data = await res.json();
  if (data && data.parsed) {
    return { ...data.parsed, command: null, source: aiConfig.provider };
  }
  return { ...parseJarvisResponse(data?.raw || ''), command: null, source: aiConfig.provider };
}

async function callDirectProvider(query, state, aiConfig, fetchImpl) {
  const systemPrompt = buildSystemPrompt(state);
  if (aiConfig.provider === 'gemini') {
    if (!aiConfig.geminiKey) throw new Error('Gemini free API key is missing');
    const preferred = String(aiConfig.geminiModel || '').trim().replace(/^models\//, '');
    const candidates = [...new Set([preferred, ...DEFAULT_GEMINI_MODELS].map((m) => String(m || '').trim().replace(/^models\//, '')).filter(Boolean))];
    let lastErr = null;

    for (let i = 0; i < candidates.length; i++) {
      const model = candidates[i];
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(aiConfig.geminiKey)}`;
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: `${systemPrompt}\n\nUser: ${query}` }] }],
          generationConfig: { temperature: 0.4, responseMimeType: 'application/json' },
        }),
      });
      if (res.ok) {
        const data = await res.json();
        const raw = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
        return { ...parseJarvisResponse(raw), command: null, source: 'gemini', model };
      }
      let detail = '';
      try {
        const errData = await res.json();
        detail = errData?.error?.message || '';
      } catch {
        // ignore non-JSON error bodies
      }
      lastErr = new Error(`Gemini HTTP ${res.status}${detail ? `: ${detail}` : ''}`);
      const retryable = (res.status === 404 || res.status === 503) && i < candidates.length - 1;
      if (!retryable) {
        throw lastErr;
      }
    }

    throw lastErr || new Error('Gemini request failed');
  }

  if (aiConfig.provider === 'groq') {
    if (!aiConfig.groqKey) throw new Error('Groq free API key is missing');
    const res = await fetchImpl('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${aiConfig.groqKey}`,
      },
      body: JSON.stringify({
        model: 'llama-3.3-70b-versatile',
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: query },
        ],
        temperature: 0.4,
      }),
    });
    if (!res.ok) throw new Error(`Groq HTTP ${res.status}`);
    const data = await res.json();
    const raw = data?.choices?.[0]?.message?.content || '';
    return { ...parseJarvisResponse(raw), command: null, source: 'groq' };
  }

  if (aiConfig.provider === 'ollama') {
    const baseUrl = String(aiConfig.ollamaUrl || 'http://localhost:11434').replace(/\/$/, '');
    const res = await fetchImpl(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: aiConfig.ollamaModel || 'qwen2.5:7b',
        stream: false,
        format: 'json',
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: query },
        ],
      }),
    });
    if (!res.ok) throw new Error(`Ollama HTTP ${res.status}`);
    const data = await res.json();
    const raw = data?.message?.content || '';
    return { ...parseJarvisResponse(raw), command: null, source: 'ollama' };
  }

  throw new Error(`Unsupported provider: ${aiConfig.provider}`);
}

export async function askJarvis(query, state, aiConfig = {}, fetchImpl = globalThis.fetch) {
  const provider = aiConfig?.provider || 'builtin';
  if (provider === 'builtin' || typeof fetchImpl !== 'function') {
    return { ...runBuiltinEngine(query, state), source: 'builtin' };
  }

  // Prefer the local Node proxy when running via server/server.mjs
  const isHttpOrigin =
    typeof globalThis.location !== 'undefined' &&
    /^https?:$/.test(globalThis.location.protocol);

  if (isHttpOrigin) {
    try {
      return await callProxyChat(query, state, aiConfig, fetchImpl);
    } catch (err) {
      if (err && err.fromProxy) {
        const fallback = runBuiltinEngine(query, state);
        return {
          ...fallback,
          source: 'builtin-fallback',
          fallbackReason: err instanceof Error ? err.message : String(err),
        };
      }
      // Fall through to direct browser fetch (useful for static hosting / direct Ollama)
    }
  }

  try {
    return await callDirectProvider(query, state, aiConfig, fetchImpl);
  } catch (err) {
    const fallback = runBuiltinEngine(query, state);
    return {
      ...fallback,
      source: 'builtin-fallback',
      fallbackReason: err instanceof Error ? err.message : String(err),
    };
  }
}
