import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createAppServer, setRuntimeOptions } from '../server/server.mjs';
import { cleanSpeechText, pickNeuralVoice } from '../server/tts.mjs';

function rawGetStatus(port, pathStr) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: pathStr }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
  });
}

test('server serves index.html, /api/metrics JSON, and blocks path traversal', async () => {
  const server = createAppServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const homeRes = await fetch(`${baseUrl}/`);
    assert.equal(homeRes.status, 200);
    assert.match(homeRes.headers.get('content-type') || '', /text\/html/i);
    const html = await homeRes.text();
    assert.match(html, /Jarvis 2\.0/);

    const metricsRes = await fetch(`${baseUrl}/api/metrics`);
    assert.equal(metricsRes.status, 200);
    assert.match(metricsRes.headers.get('content-type') || '', /application\/json/i);
    const metrics = await metricsRes.json();
    assert.equal(typeof metrics.cpu, 'number');
    assert.equal(typeof metrics.mem, 'number');
    assert.equal(typeof metrics.uptime, 'number');

    const dotStatus = await rawGetStatus(port, '/.env');
    assert.equal(dotStatus, 403);

    const traversalStatus = await rawGetStatus(port, '/%2e%2e/package.json');
    assert.ok(traversalStatus === 403 || traversalStatus === 404);

    // Local offline hand-tracking assets must be served with correct MIME types and block traversal
    const wasmHead = await fetch(`${baseUrl}/vendor/vision/wasm/vision_wasm_internal.wasm`, { method: 'HEAD' });
    assert.equal(wasmHead.status, 200);
    assert.match(wasmHead.headers.get('content-type') || '', /application\/wasm/i);

    const modelHead = await fetch(`${baseUrl}/assets/models/hand_landmarker.task`, { method: 'HEAD' });
    assert.equal(modelHead.status, 200);

    const vendorTraversal = await rawGetStatus(port, '/vendor/vision/%2e%2e/package.json');
    assert.equal(vendorTraversal, 403);

    // HEAD / should return 200 with Content-Length and empty body
    const headResult = await new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, path: '/', method: 'HEAD' }, (res) => {
        let bodyLen = 0;
        res.on('data', (chunk) => {
          bodyLen += chunk.length;
        });
        res.on('end', () => resolve({
          status: res.statusCode,
          contentLength: Number(res.headers['content-length']),
          bodyLen,
        }));
      });
      req.on('error', reject);
      req.end();
    });
    assert.equal(headResult.status, 200);
    assert.ok(headResult.contentLength > 0);
    assert.equal(headResult.bodyLen, 0);

    // POST /api/transcribe should reject missing Groq key or audio
    const noKeyRes = await fetch(`${baseUrl}/api/transcribe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ audioBase64: 'AAAA', mimeType: 'audio/webm' }),
    });
    assert.equal(noKeyRes.status, 400);
    const noKeyBody = await noKeyRes.json();
    assert.equal(noKeyBody.ok, false);
    assert.match(noKeyBody.error, /GROQ_API_KEY/i);

    const noAudioRes = await fetch(`${baseUrl}/api/transcribe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ groqKey: 'gsk_test_only', mimeType: 'audio/webm' }),
    });
    assert.equal(noAudioRes.status, 400);
    const noAudioBody = await noAudioRes.json();
    assert.equal(noAudioBody.ok, false);
    assert.match(noAudioBody.error, /audio/i);

    const noTtsTextRes = await fetch(`${baseUrl}/api/tts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: '   ' }),
    });
    assert.equal(noTtsTextRes.status, 400);
    const noTtsTextBody = await noTtsTextRes.json();
    assert.equal(noTtsTextBody.ok, false);
    assert.match(noTtsTextBody.error, /text/i);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('server supports /api/tasks CRUD lifecycle', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-srv-tasks-'));
  setRuntimeOptions({ taskFilePath: path.join(tmpDir, 'tasks.json') });

  const server = createAppServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const emptyRes = await fetch(`${baseUrl}/api/tasks`);
    assert.equal(emptyRes.status, 200);
    const emptyBody = await emptyRes.json();
    assert.deepEqual(emptyBody.tasks, []);

    const addRes = await fetch(`${baseUrl}/api/tasks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Clean C drive caches', time: '17:00' }),
    });
    assert.equal(addRes.status, 201);
    const added = await addRes.json();
    assert.equal(added.tasks.length, 1);

    const id = added.task.id;
    const patchRes = await fetch(`${baseUrl}/api/tasks/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ done: true }),
    });
    assert.equal(patchRes.status, 200);
    const patched = await patchRes.json();
    assert.equal(patched.task.done, true);

    const delRes = await fetch(`${baseUrl}/api/tasks/${id}`, { method: 'DELETE' });
    assert.equal(delRes.status, 200);
    const deleted = await delRes.json();
    assert.equal(deleted.tasks.length, 0);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('tts helpers select natural Arabic/English voices and clean markdown text', () => {
  assert.equal(pickNeuralVoice({ text: 'أهلاً بيك يا بطل', voicePreset: 'auto' }), 'ar-EG-ShakirNeural');
  assert.equal(pickNeuralVoice({ text: 'Hello Jarvis', voicePreset: 'auto' }), 'en-GB-RyanNeural');
  assert.equal(pickNeuralVoice({ text: 'Hello', voicePreset: 'salma' }), 'ar-EG-SalmaNeural');
  assert.equal(pickNeuralVoice({ text: 'Hello', voicePreset: 'system' }), null);

  assert.equal(
    cleanSpeechText('**تمام!** ```js\nconst x = 1;\n``` جرب `npm test`.'),
    'تمام! جرب npm test.',
  );
});
