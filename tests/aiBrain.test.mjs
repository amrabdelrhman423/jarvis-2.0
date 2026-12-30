import test from 'node:test';
import assert from 'node:assert/strict';
import { askJarvis, buildSystemPrompt, DEFAULT_GEMINI_MODELS, parseJarvisResponse, runBuiltinEngine } from '../src/services/aiBrain.js';
import { createJarvisStore } from '../src/store/jarvisStore.js';

test('parseJarvisResponse parses raw JSON, fenced JSON, invalid scene, and plain text', () => {
  const raw = parseJarvisResponse('{"speech":"Revenue looks strong.","scene":"revenue","theme":"normal","highlightMetric":"₹4,82,310"}');
  assert.equal(raw.scene, 'revenue');
  assert.equal(raw.theme, 'normal');
  assert.equal(raw.highlightMetric, '₹4,82,310');

  const fenced = parseJarvisResponse('```json\n{"speech":"Deploy failed!","scene":"alert","theme":"alert","suggestedAction":"Roll back"}\n```');
  assert.equal(fenced.scene, 'alert');
  assert.equal(fenced.theme, 'alert');
  assert.equal(fenced.suggestedAction, 'Roll back');

  const badScene = parseJarvisResponse('{"speech":"Hello","scene":"laser_beam","theme":"purple"}');
  assert.equal(badScene.scene, 'orb');
  assert.equal(badScene.theme, 'normal');

  const plain = parseJarvisResponse('Everything is operating smoothly.');
  assert.equal(plain.scene, 'orb');
  assert.equal(plain.speech, 'Everything is operating smoothly.');
});

test('runBuiltinEngine matches real PC and developer intents', () => {
  const store = createJarvisStore();
  store.updateWorkspaceTelemetry({
    compute: { cpu: 27, mem: 58, gpu: 6, gpuTemp: 59, batteryPct: 92 },
    disks: [{ drive: 'C:\\', usedPct: 86, freeGB: 46.3, totalGB: 321.1 }],
    topApps: [{ name: 'chrome', memMB: 1200, count: 4 }],
    ports: [{ port: 8080, processName: 'node' }],
    services: [{ name: 'ollama-local', status: 'online', latencyMs: 12 }],
    gitRepos: [{ name: 'jarvis-2.0', path: 'D:\\jarvis-2.0', dirtyCount: 2 }],
    network: { latencyMs: 32, online: true, netMbps: 4.5 },
    alerts: [
      {
        id: 'disk:c:\\',
        severity: 'high',
        title: 'Drive C:\\ is 86% full',
        detail: '46.3 GB free',
        metric: '86% FULL',
        sublabel: 'DRIVE C:\\',
      },
    ],
  });
  store.setTasks([{ id: 't1', title: 'Review PR', time: '15:00', done: false }]);
  const baseState = store.getState();

  assert.equal(runBuiltinEngine('give me an update', baseState).command, 'briefing');
  assert.equal(runBuiltinEngine('how full is my C: disk', baseState).scene, 'alert');
  assert.equal(runBuiltinEngine('what apps are using RAM', baseState).scene, 'revenue');
  assert.equal(runBuiltinEngine('check git repos', baseState).scene, 'globe');
  assert.equal(runBuiltinEngine('check network ports', baseState).scene, 'globe');
  assert.equal(runBuiltinEngine('check CPU and GPU temp', baseState).scene, 'revenue');
  assert.equal(runBuiltinEngine('is ollama service running', baseState).scene, 'servers');
  assert.equal(runBuiltinEngine('what are my tasks today', baseState).scene, 'orb');
  assert.equal(runBuiltinEngine('go to standby', baseState).command, 'standby');
});

test('runBuiltinEngine supports Arabic queries and buildSystemPrompt includes bilingual rule', () => {
  const store = createJarvisStore();
  store.updateWorkspaceTelemetry({
    compute: { cpu: 33, mem: 61, batteryPct: 80 },
    disks: [{ drive: '/', usedPct: 50, freeGB: 200, totalGB: 400 }],
    services: [{ name: 'ollama-local', status: 'online', latencyMs: 10 }],
    gitRepos: [{ name: 'jarvis-2.0', path: '/Users/me/jarvis-2.0', dirtyCount: 1 }],
  });
  store.setTasks([{ id: 't1', title: 'اختبار المشروع', time: '16:00', done: false }]);
  const st = store.getState();

  const cpuReply = runBuiltinEngine('استهلاك المعالج والرام كام؟', st);
  assert.equal(cpuReply.scene, 'revenue');
  assert.match(cpuReply.speech, /المعالج/);

  const diskReply = runBuiltinEngine('المساحة الفاضية في الهارد', st);
  assert.equal(diskReply.scene, 'revenue');
  assert.match(diskReply.speech, /القرص/);

  const tasksReply = runBuiltinEngine('ايه مهام النهارده؟', st);
  assert.equal(tasksReply.scene, 'orb');
  assert.match(tasksReply.speech, /اختبار المشروع/);

  assert.equal(runBuiltinEngine('تقرير يا جارفيس', st).command, 'briefing');
  assert.equal(runBuiltinEngine('وضع استعداد', st).command, 'standby');

  const prompt = buildSystemPrompt(st);
  assert.match(prompt, /Arabic/i);
  assert.match(prompt, /same language/i);
});

test('askJarvis retries fallback Gemini model on HTTP 404', async () => {
  const store = createJarvisStore();
  const calledUrls = [];
  const fakeFetch = async (url) => {
    calledUrls.push(String(url));
    if (calledUrls.length === 1) {
      return new Response(JSON.stringify({ error: { message: 'Model not available' } }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(
      JSON.stringify({
        candidates: [
          {
            content: {
              parts: [{ text: '{"speech":"Gemini backup responded.","scene":"revenue","theme":"normal"}' }],
            },
          },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  };

  const reply = await askJarvis(
    'How is revenue?',
    store.getState(),
    { provider: 'gemini', geminiKey: 'test-key' },
    fakeFetch,
  );
  assert.equal(calledUrls.length, 2);
  assert.match(calledUrls[0], new RegExp(`/models/${DEFAULT_GEMINI_MODELS[0]}:generateContent`));
  assert.match(calledUrls[1], new RegExp(`/models/${DEFAULT_GEMINI_MODELS[1]}:generateContent`));
  assert.equal(reply.source, 'gemini');
  assert.equal(reply.model, DEFAULT_GEMINI_MODELS[1]);
  assert.equal(reply.scene, 'revenue');
  assert.equal(reply.speech, 'Gemini backup responded.');
});

test('askJarvis preserves proxy error message instead of masking with missing-key error', async () => {
  const store = createJarvisStore();
  const prevLocation = globalThis.location;
  Object.defineProperty(globalThis, 'location', {
    configurable: true,
    value: { protocol: 'http:' },
  });

  try {
    const fakeFetch = async (url) => {
      assert.equal(url, '/api/chat');
      return new Response(
        JSON.stringify({ ok: false, error: 'Gemini HTTP 404: Model retired' }),
        { status: 502, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const reply = await askJarvis(
      'How is revenue?',
      store.getState(),
      { provider: 'gemini', geminiKey: '' },
      fakeFetch,
    );
    assert.equal(reply.source, 'builtin-fallback');
    assert.equal(reply.fallbackReason, 'Gemini HTTP 404: Model retired');
  } finally {
    if (prevLocation === undefined) {
      delete globalThis.location;
    } else {
      Object.defineProperty(globalThis, 'location', {
        configurable: true,
        value: prevLocation,
      });
    }
  }
});
