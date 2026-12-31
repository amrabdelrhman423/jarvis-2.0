import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DEFAULT_GEMINI_MODELS, parseJarvisResponse } from '../src/services/aiBrain.js';
import { getFastMetrics, getWorkspaceTelemetry } from './telemetry.mjs';
import { createTaskStore } from './taskStore.mjs';
import { synthesizeNeuralSpeech } from './tts.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

let runtimeOptions = {
  taskFilePath: path.join(ROOT_DIR, '.jarvis-tasks.json'),
  getWorkspaceRoots: () => [process.platform === 'win32' ? 'D:\\' : os.homedir()],
};

export function setRuntimeOptions(opts = {}) {
  if (typeof opts.taskFilePath === 'string' && opts.taskFilePath.trim()) {
    runtimeOptions.taskFilePath = opts.taskFilePath.trim();
  }
  if (typeof opts.getWorkspaceRoots === 'function') {
    runtimeOptions.getWorkspaceRoots = opts.getWorkspaceRoots;
  }
}

export function getTaskStore() {
  return createTaskStore(runtimeOptions.taskFilePath);
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.md': 'text/markdown; charset=utf-8',
  '.wasm': 'application/wasm',
  '.task': 'application/octet-stream',
};

export function loadDotEnv(baseDir = ROOT_DIR) {
  const envPath = path.join(baseDir, '.env');
  if (!fs.existsSync(envPath)) return;
  try {
    const content = fs.readFileSync(envPath, 'utf8');
    content.split(/\r?\n/).forEach((line) => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) return;
      const eq = trimmed.indexOf('=');
      if (eq === -1) return;
      const key = trimmed.slice(0, eq).trim();
      const val = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
      if (key && val && !process.env[key]) {
        process.env[key] = val;
      }
    });
  } catch {
    // Ignore .env parse errors
  }
}

function sendJson(res, statusCode, data) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(data));
}

function readBodyJson(req, limitBytes = 256 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limitBytes) {
        reject(new Error('Request payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

async function handleChatProxy(req, res) {
  let body;
  try {
    body = await readBodyJson(req);
  } catch (err) {
    sendJson(res, 400, { ok: false, error: `Invalid JSON body: ${err.message}` });
    return;
  }

  const provider = String(body.provider || 'builtin').toLowerCase();
  const query = String(body.query || '').trim();
  const systemPrompt = String(body.systemPrompt || 'You are Jarvis 2.0. Return valid JSON.');

  if (!query) {
    sendJson(res, 400, { ok: false, error: 'Missing query' });
    return;
  }

  try {
    let raw = '';
    let usedModel = null;

    if (provider === 'gemini') {
      const apiKey = body.geminiKey || process.env.GEMINI_API_KEY || '';
      if (!apiKey) {
        sendJson(res, 400, { ok: false, error: 'GEMINI_API_KEY is not configured' });
        return;
      }

      const preferred = body.geminiModel || process.env.GEMINI_MODEL || '';
      const candidates = [...new Set([preferred, ...DEFAULT_GEMINI_MODELS].map((m) => String(m || '').trim().replace(/^models\//, '')).filter(Boolean))];
      let lastErr = null;

      for (let i = 0; i < candidates.length; i++) {
        const model = candidates[i];
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
        const upstream = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: `${systemPrompt}\n\nUser: ${query}` }] }],
            generationConfig: { temperature: 0.4, responseMimeType: 'application/json' },
          }),
        });
        if (upstream.ok) {
          const data = await upstream.json();
          raw = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
          usedModel = model;
          lastErr = null;
          break;
        }
        let detail = '';
        try {
          const errData = await upstream.json();
          detail = errData?.error?.message || '';
        } catch {
          // ignore non-JSON error bodies
        }
        lastErr = new Error(`Gemini HTTP ${upstream.status}${detail ? `: ${detail}` : ''}`);
        const retryable = (upstream.status === 404 || upstream.status === 503) && i < candidates.length - 1;
        if (!retryable) {
          throw lastErr;
        }
      }

      if (lastErr) {
        throw lastErr;
      }
    } else if (provider === 'groq') {
      const apiKey = body.groqKey || process.env.GROQ_API_KEY || '';
      if (!apiKey) {
        sendJson(res, 400, { ok: false, error: 'GROQ_API_KEY is not configured' });
        return;
      }
      const upstream = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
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
      if (!upstream.ok) {
        throw new Error(`Groq HTTP ${upstream.status}`);
      }
      const data = await upstream.json();
      raw = data?.choices?.[0]?.message?.content || '';
    } else if (provider === 'ollama') {
      const ollamaUrl = String(body.ollamaUrl || process.env.OLLAMA_URL || 'http://localhost:11434').replace(/\/$/, '');
      const model = String(body.ollamaModel || process.env.OLLAMA_MODEL || 'qwen2.5:7b');
      const upstream = await fetch(`${ollamaUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          stream: false,
          format: 'json',
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: query },
          ],
        }),
      });
      if (!upstream.ok) {
        throw new Error(`Ollama HTTP ${upstream.status}`);
      }
      const data = await upstream.json();
      raw = data?.message?.content || '';
    } else {
      sendJson(res, 400, { ok: false, error: `Unsupported provider: ${provider}` });
      return;
    }

    const parsed = parseJarvisResponse(raw);
    sendJson(res, 200, { ok: true, model: usedModel, raw, parsed });
  } catch (err) {
    sendJson(res, 502, { ok: false, error: err instanceof Error ? err.message : String(err) });
  }
}

async function handleTranscribe(req, res) {
  let body;
  try {
    body = await readBodyJson(req, 4 * 1024 * 1024);
  } catch (err) {
    sendJson(res, 400, { ok: false, error: `Invalid JSON body: ${err.message}` });
    return;
  }

  const groqKey = body.groqKey || process.env.GROQ_API_KEY || '';
  const geminiKey = body.geminiKey || process.env.GEMINI_API_KEY || '';
  if (!groqKey && !geminiKey) {
    sendJson(res, 400, {
      ok: false,
      error: 'GROQ_API_KEY or GEMINI_API_KEY is required for desktop voice transcription (configure in AI Settings or .env).',
    });
    return;
  }

  const audioBase64 = typeof body.audioBase64 === 'string' ? body.audioBase64.trim() : '';
  if (!audioBase64) {
    sendJson(res, 400, { ok: false, error: 'Missing audio data' });
    return;
  }

  const mimeType = typeof body.mimeType === 'string' && body.mimeType.trim() ? body.mimeType.trim() : 'audio/webm';
  const cleanMime = mimeType.split(';')[0].trim() || 'audio/webm';
  const ext = cleanMime.includes('ogg') ? 'ogg' : cleanMime.includes('mp4') ? 'mp4' : cleanMime.includes('wav') ? 'wav' : 'webm';
  const rawLang = typeof body.language === 'string' ? body.language.trim().toLowerCase() : 'auto';
  const reqLang = rawLang === 'ar' || rawLang === 'en' ? rawLang : 'auto';

  try {
    const buffer = Buffer.from(audioBase64, 'base64');
    if (!buffer.length) {
      sendJson(res, 400, { ok: false, error: 'Missing audio data' });
      return;
    }

    let groqError = null;
    if (groqKey) {
      try {
        const formData = new FormData();
        formData.append('file', new Blob([buffer], { type: mimeType }), `speech.${ext}`);
        formData.append('model', 'whisper-large-v3-turbo');
        if (reqLang === 'ar' || reqLang === 'en') {
          formData.append('language', reqLang);
        }

        const upstream = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${groqKey}`,
          },
          body: formData,
        });

        if (!upstream.ok) {
          throw new Error(`Groq Whisper HTTP ${upstream.status}`);
        }

        const data = await upstream.json();
        sendJson(res, 200, { ok: true, provider: 'groq', text: data?.text || '' });
        return;
      } catch (err) {
        groqError = err instanceof Error ? err : new Error(String(err));
        if (!geminiKey) {
          throw groqError;
        }
      }
    }

    // Fallback: transcribe via Gemini inline audio
    const preferred = process.env.GEMINI_MODEL || '';
    const candidates = [...new Set([preferred, ...DEFAULT_GEMINI_MODELS].map((m) => String(m || '').trim().replace(/^models\//, '')).filter(Boolean))];
    const promptText =
      reqLang === 'ar'
        ? 'Transcribe this Arabic audio verbatim in Arabic. Return only the spoken words with no commentary.'
        : reqLang === 'en'
          ? 'Transcribe this English audio verbatim in English. Return only the spoken words with no commentary.'
          : 'Transcribe this audio verbatim in the original spoken language (Arabic or English). Return only the spoken words with no commentary.';
    let lastErr = null;
    for (let i = 0; i < candidates.length; i++) {
      const model = candidates[i];
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(geminiKey)}`;
      const upstream = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [
            {
              role: 'user',
              parts: [
                { text: promptText },
                { inlineData: { mimeType: cleanMime, data: audioBase64 } },
              ],
            },
          ],
          generationConfig: { temperature: 0 },
        }),
      });
      if (upstream.ok) {
        const data = await upstream.json();
        const text = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
        const payload = { ok: true, provider: 'gemini', model, text: text.trim() };
        if (groqError) payload.fallbackFrom = 'groq';
        sendJson(res, 200, payload);
        return;
      }
      lastErr = new Error(`Gemini Transcribe HTTP ${upstream.status}`);
      const retryable = (upstream.status === 404 || upstream.status === 503) && i < candidates.length - 1;
      if (!retryable) throw lastErr;
    }
    throw lastErr || groqError || new Error('Gemini transcription failed');
  } catch (err) {
    sendJson(res, 502, { ok: false, error: err instanceof Error ? err.message : String(err) });
  }
}

function serveStaticFile(reqUrl, res, method = 'GET') {
  let rawPath;
  try {
    rawPath = decodeURIComponent(String(reqUrl || '/').split('?')[0]);
  } catch {
    res.writeHead(400);
    res.end('Bad Request');
    return;
  }

  // Block dot-files (.env, .git) and traversal segments (..) before URL normalization
  const rawSegments = rawPath.split('/').filter(Boolean);
  if (rawSegments.some((s) => s === '..' || s.startsWith('.'))) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  const pathname = rawPath;

  let baseDir = ROOT_DIR;
  let relativePath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  if (pathname.startsWith('/vendor/vision/')) {
    baseDir = path.join(ROOT_DIR, 'node_modules', '@mediapipe', 'tasks-vision');
    relativePath = pathname.slice('/vendor/vision/'.length);
  }
  const resolved = path.resolve(baseDir, relativePath);

  if (!resolved.startsWith(baseDir + path.sep) && resolved !== baseDir) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  fs.stat(resolved, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }
    const ext = path.extname(resolved).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': stat.size,
    });
    if (method === 'HEAD') {
      res.end();
      return;
    }
    fs.createReadStream(resolved).pipe(res);
  });
}

async function handleTasksRoute(req, res, method, pathname) {
  const store = getTaskStore();
  const taskIdMatch = pathname.match(/^\/api\/tasks\/([^/]+)$/);
  const taskId = taskIdMatch ? decodeURIComponent(taskIdMatch[1]) : null;

  if (method === 'GET' && pathname === '/api/tasks') {
    sendJson(res, 200, { ok: true, tasks: store.listTasks() });
    return;
  }

  if (method === 'POST' && pathname === '/api/tasks') {
    try {
      const body = await readBodyJson(req);
      const { task, tasks } = store.addTask({ title: body.title, time: body.time });
      sendJson(res, 201, { ok: true, task, tasks });
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) });
    }
    return;
  }

  if (method === 'PATCH' && taskId) {
    try {
      const body = await readBodyJson(req);
      const done = typeof body.done === 'boolean' ? body.done : undefined;
      const result = store.toggleTask(taskId, done);
      if (!result.found) {
        sendJson(res, 404, { ok: false, error: 'Task not found' });
        return;
      }
      sendJson(res, 200, { ok: true, task: result.task, tasks: result.tasks });
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) });
    }
    return;
  }

  if (method === 'DELETE' && taskId) {
    const result = store.deleteTask(taskId);
    if (!result.removed) {
      sendJson(res, 404, { ok: false, error: 'Task not found' });
      return;
    }
    sendJson(res, 200, { ok: true, tasks: result.tasks });
    return;
  }

  sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
}

async function handleTts(req, res) {
  let body;
  try {
    body = await readBodyJson(req);
  } catch (err) {
    sendJson(res, 400, { ok: false, error: `Invalid JSON body: ${err.message}` });
    return;
  }

  const text = typeof body.text === 'string' ? body.text.trim() : '';
  if (!text) {
    sendJson(res, 400, { ok: false, error: 'Missing text' });
    return;
  }

  const voicePreset = typeof body.voicePreset === 'string' ? body.voicePreset.trim() : 'auto';
  const language = typeof body.language === 'string' ? body.language.trim() : 'auto';

  try {
    const result = await synthesizeNeuralSpeech({ text, voicePreset, language });
    res.writeHead(200, {
      'Content-Type': result.contentType,
      'Content-Length': result.audio.length,
      'Cache-Control': 'no-store',
      'X-Jarvis-Voice': result.voice,
    });
    res.end(result.audio);
  } catch (err) {
    sendJson(res, 502, { ok: false, error: err instanceof Error ? err.message : String(err) });
  }
}

export function createAppServer() {
  return http.createServer((req, res) => {
    const method = req.method || 'GET';
    const rawUrl = req.url || '/';
    let parsedUrl;
    try {
      parsedUrl = new URL(rawUrl, 'http://localhost');
    } catch {
      res.writeHead(400);
      res.end('Bad Request');
      return;
    }
    const pathname = parsedUrl.pathname;

    if (method === 'GET' && pathname === '/api/metrics') {
      getFastMetrics()
        .then((metrics) => sendJson(res, 200, metrics))
        .catch((err) => sendJson(res, 500, { ok: false, error: String(err?.message || err) }));
      return;
    }

    if (method === 'GET' && pathname === '/api/workspace-telemetry') {
      const force = parsedUrl.searchParams.get('force') === '1';
      const roots = runtimeOptions.getWorkspaceRoots?.() || ['D:\\'];
      getWorkspaceTelemetry({ roots, force })
        .then((data) => sendJson(res, 200, data))
        .catch((err) => sendJson(res, 500, { ok: false, error: String(err?.message || err) }));
      return;
    }

    if (pathname === '/api/tasks' || pathname.startsWith('/api/tasks/')) {
      handleTasksRoute(req, res, method, pathname);
      return;
    }

    if (method === 'POST' && pathname === '/api/chat') {
      handleChatProxy(req, res);
      return;
    }

    if (method === 'POST' && pathname === '/api/transcribe') {
      handleTranscribe(req, res);
      return;
    }

    if (method === 'POST' && pathname === '/api/tts') {
      handleTts(req, res);
      return;
    }

    if (method === 'GET' || method === 'HEAD') {
      serveStaticFile(rawUrl, res, method);
      return;
    }

    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Method Not Allowed');
  });
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  loadDotEnv();
  const port = Number(process.env.PORT) || 4173;
  const host = process.env.HOST || '127.0.0.1';
  const server = createAppServer();
  server.listen(port, host, () => {
    console.log(`Jarvis 2.0 HUD running at http://${host}:${port}`);
  });
}
