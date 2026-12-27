import test from 'node:test';
import assert from 'node:assert/strict';
import { askJarvis, DEFAULT_GEMINI_MODELS, parseJarvisResponse, runBuiltinEngine } from '../src/services/aiBrain.js';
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

test('runBuiltinEngine matches intents and respects pending rollback alert', () => {
  const store = createJarvisStore();
  const baseState = store.getState();

  assert.equal(runBuiltinEngine('give me an update', baseState).command, 'briefing');
  assert.equal(runBuiltinEngine('how is revenue today', baseState).scene, 'revenue');
  assert.equal(runBuiltinEngine('show me visitors on the globe', baseState).scene, 'globe');
  assert.equal(runBuiltinEngine('check server latency and CPU', baseState).scene, 'servers');
  assert.equal(runBuiltinEngine('what is on my schedule today', baseState).scene, 'orb');
  assert.equal(runBuiltinEngine('go to standby', baseState).command, 'standby');

  const alertReply = runBuiltinEngine('simulate a deploy failure', baseState);
  assert.equal(alertReply.scene, 'alert');
  assert.equal(alertReply.command, 'triggerAlert');

  store.triggerDeployFailure();
  const rollbackReply = runBuiltinEngine('yes roll it back', store.getState());
  assert.equal(rollbackReply.command, 'rollback');
  assert.equal(rollbackReply.scene, 'servers');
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
