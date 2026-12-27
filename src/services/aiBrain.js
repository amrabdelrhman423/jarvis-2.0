import { formatINR } from '../data/mockTelemetry.js';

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
    'You are Jarvis 2.0, a concise, calm British holographic AI dashboard assistant.',
    'Always respond ONLY with valid JSON matching this exact schema:',
    '{"speech":"1-2 short sentences","scene":"orb|revenue|globe|servers|alert","theme":"normal|alert","highlightMetric":"short KPI or null","sublabel":"short uppercase label or null","suggestedAction":"short action or null"}',
    `Current live telemetry JSON: ${JSON.stringify({
      revenue: t.revenue,
      visitors: t.visitors,
      compute: t.compute,
      services: t.services,
      schedule: t.schedule,
      pendingAction: state?.pendingAction || null,
    })}`,
  ].join('\n');
}

export function runBuiltinEngine(query, state) {
  const q = String(query || '').toLowerCase().trim();
  const telemetry = state?.telemetry || {};
  const revenue = telemetry.revenue || { today: 482310, deltaPct: 12, mrr: '₹18.4L' };
  const visitors = telemetry.visitors || { online: 1284, peakCity: 'Mumbai' };
  const compute = telemetry.compute || { cpu: 34, mem: 61, latencyMs: 42 };
  const services = telemetry.services || [];
  const schedule = telemetry.schedule || [];
  const hasPendingRollback = state?.pendingAction?.id === 'rollback';

  // Handle affirmative rollback confirmation when deploy alert is active
  if (
    hasPendingRollback &&
    /\b(roll\s?back|revert|yes|yep|sure|do it|fix it|confirm|restore)\b/.test(q)
  ) {
    return {
      speech: 'Rolling back build #842 to build #841 now. All 6 services are back online at 42 milliseconds.',
      scene: 'servers',
      theme: 'normal',
      highlightMetric: '42 ms',
      sublabel: 'ROLLBACK COMPLETE · BUILD #841',
      suggestedAction: null,
      command: 'rollback',
    };
  }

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
      speech: 'Good morning, boss. Launching your full holographic status briefing now.',
      scene: 'orb',
      theme: 'normal',
      highlightMetric: 'ONLINE',
      sublabel: 'BRIEFING SEQUENCE',
      suggestedAction: null,
      command: 'briefing',
    };
  }

  if (/\b(revenue|sales|money|income|mrr|earning|orders|profit|rupee)\b/.test(q)) {
    const formatted = formatINR(revenue.today);
    return {
      speech: `Revenue is ${formatted} today, up ${revenue.deltaPct} percent since midnight. Monthly recurring revenue sits at ${revenue.mrr}.`,
      scene: 'revenue',
      theme: 'normal',
      highlightMetric: formatted,
      sublabel: `+${revenue.deltaPct}% SINCE MIDNIGHT`,
      suggestedAction: null,
      command: null,
    };
  }

  if (/\b(visitor|traffic|online|users|people|mumbai|globe|map|region|world|city)\b/.test(q)) {
    const count = Number(visitors.online || 0).toLocaleString('en-US');
    return {
      speech: `${count} people are online right now. Most active traffic is coming from ${visitors.peakCity}.`,
      scene: 'globe',
      theme: 'normal',
      highlightMetric: count,
      sublabel: `VISITORS NOW · ${String(visitors.peakCity || 'MUMBAI').toUpperCase()} PEAK`,
      suggestedAction: null,
      command: null,
    };
  }

  if (/\b(deploy|fail|error|alert|warning|incident|outage|broken|rollback|build)\b/.test(q)) {
    const failed = services.find((s) => s.status === 'failed');
    if (failed) {
      return {
        speech: `Build #842 on ${failed.name} is currently in a failed state. Shall I roll it back to build #841?`,
        scene: 'alert',
        theme: 'alert',
        highlightMetric: 'FAILED',
        sublabel: 'DEPLOY-WORKER · BUILD #842',
        suggestedAction: 'Roll Back Deploy',
        command: null,
      };
    }
    return {
      speech: 'Simulating overnight deploy failure on deploy-worker. Build #842 exited with code 1 — shall I roll it back?',
      scene: 'alert',
      theme: 'alert',
      highlightMetric: 'FAILED',
      sublabel: 'DEPLOY-WORKER · BUILD #842',
      suggestedAction: 'Roll Back Deploy',
      command: 'triggerAlert',
    };
  }

  if (/\b(server|latency|cpu|ram|mem|memory|gpu|compute|health|service|cluster|ping)\b/.test(q)) {
    const healthyCount = services.filter((s) => s.status === 'online').length;
    const totalCount = services.length || 6;
    return {
      speech: `Servers are steady at ${compute.latencyMs} milliseconds. ${healthyCount} of ${totalCount} services are online with CPU at ${compute.cpu}% and memory at ${compute.mem}%.`,
      scene: 'servers',
      theme: 'normal',
      highlightMetric: `${compute.latencyMs} ms`,
      sublabel: `CPU ${compute.cpu}% · MEM ${compute.mem}%`,
      suggestedAction: null,
      command: null,
    };
  }

  if (/\b(schedule|calendar|today|meeting|next|agenda|standup|review)\b/.test(q)) {
    const nextItem = schedule.find((i) => i.status === 'NOW' || i.status === 'NEXT') || schedule[0];
    const detail = nextItem ? `Your next priority is ${nextItem.title} at ${nextItem.time}.` : 'Your calendar is clear today.';
    return {
      speech: detail,
      scene: 'orb',
      theme: 'normal',
      highlightMetric: nextItem ? nextItem.time : 'CLEAR',
      sublabel: nextItem ? nextItem.title.toUpperCase() : 'TODAY SCHEDULE',
      suggestedAction: null,
      command: null,
    };
  }

  return {
    speech: 'Standing by, boss. Try asking for an update, revenue, visitors, servers, schedule, or simulate a deploy alert.',
    scene: 'orb',
    theme: 'normal',
    highlightMetric: 'READY',
    sublabel: 'BUILT-IN ZERO-COST ENGINE',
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
