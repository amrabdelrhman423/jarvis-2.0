import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseJarvisResponse } from '../src/services/aiBrain.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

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
};

function loadDotEnv() {
  const envPath = path.join(ROOT_DIR, '.env');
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
      if (key && !(key in process.env)) {
        process.env[key] = val;
      }
    });
  } catch {
    // Ignore .env parse errors
  }
}

function getCpuSnapshot() {
  const cpus = os.cpus();
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    idle += cpu.times.idle;
    total += cpu.times.user + cpu.times.nice + cpu.times.sys + cpu.times.idle + cpu.times.irq;
  }
  return { idle, total };
}

let prevCpu = getCpuSnapshot();

function readMetrics() {
  const cur = getCpuSnapshot();
  const totalDiff = cur.total - prevCpu.total;
  const idleDiff = cur.idle - prevCpu.idle;
  prevCpu = cur;
  const cpuPct = totalDiff > 0 ? Math.round(((totalDiff - idleDiff) / totalDiff) * 100) : 12;
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const memPct = totalMem > 0 ? Math.round(((totalMem - freeMem) / totalMem) * 100) : 0;

  return {
    cpu: Math.max(1, Math.min(100, cpuPct)),
    mem: Math.max(1, Math.min(100, memPct)),
    uptime: Math.floor(os.uptime()),
    hostname: os.hostname(),
    platform: `${os.platform()}/${os.arch()}`,
    cores: os.cpus().length,
  };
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

    if (provider === 'gemini') {
      const apiKey = body.geminiKey || process.env.GEMINI_API_KEY || '';
      if (!apiKey) {
        sendJson(res, 400, { ok: false, error: 'GEMINI_API_KEY is not configured' });
        return;
      }
      const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`;
      const upstream = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: `${systemPrompt}\n\nUser: ${query}` }] }],
          generationConfig: { temperature: 0.4, responseMimeType: 'application/json' },
        }),
      });
      if (!upstream.ok) {
        throw new Error(`Gemini HTTP ${upstream.status}`);
      }
      const data = await upstream.json();
      raw = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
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
    sendJson(res, 200, { ok: true, raw, parsed });
  } catch (err) {
    sendJson(res, 502, { ok: false, error: err instanceof Error ? err.message : String(err) });
  }
}

function serveStaticFile(reqUrl, res) {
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

  const relativePath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const resolved = path.resolve(ROOT_DIR, relativePath);

  if (!resolved.startsWith(ROOT_DIR + path.sep) && resolved !== ROOT_DIR) {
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
    res.writeHead(200, { 'Content-Type': contentType });
    fs.createReadStream(resolved).pipe(res);
  });
}

export function createAppServer() {
  return http.createServer((req, res) => {
    const method = req.method || 'GET';
    const rawUrl = req.url || '/';
    let pathname = '/';
    try {
      pathname = new URL(rawUrl, 'http://localhost').pathname;
    } catch {
      res.writeHead(400);
      res.end('Bad Request');
      return;
    }

    if (method === 'GET' && pathname === '/api/metrics') {
      sendJson(res, 200, readMetrics());
      return;
    }

    if (method === 'POST' && pathname === '/api/chat') {
      handleChatProxy(req, res);
      return;
    }

    if (method === 'GET' || method === 'HEAD') {
      serveStaticFile(rawUrl, res);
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
  const server = createAppServer();
  server.listen(port, () => {
    console.log(`Jarvis 2.0 HUD running at http://localhost:${port}`);
  });
}
