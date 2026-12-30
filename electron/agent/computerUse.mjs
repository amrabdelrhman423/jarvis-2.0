import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';

export const APP_ALIASES = {
  chrome: 'Google Chrome',
  'google chrome': 'Google Chrome',
  كروم: 'Google Chrome',
  safari: 'Safari',
  سفاري: 'Safari',
  vscode: 'Visual Studio Code',
  'vs code': 'Visual Studio Code',
  code: 'Visual Studio Code',
  calculator: 'Calculator',
  calc: 'Calculator',
  'الآلة الحاسبة': 'Calculator',
  'الاله الحاسبه': 'Calculator',
  حاسبة: 'Calculator',
  حاسبه: 'Calculator',
  notes: 'Notes',
  الملاحظات: 'Notes',
  ملاحظات: 'Notes',
  finder: 'Finder',
  فايندر: 'Finder',
  terminal: 'Terminal',
  ترمينال: 'Terminal',
  settings: 'System Settings',
  'system settings': 'System Settings',
  الإعدادات: 'System Settings',
  الاعدادات: 'System Settings',
  اعدادات: 'System Settings',
  whatsapp: 'WhatsApp',
  واتساب: 'WhatsApp',
  spotify: 'Spotify',
  سبوتيفاي: 'Spotify',
  slack: 'Slack',
  سلاك: 'Slack',
  messages: 'Messages',
  الرسائل: 'Messages',
  رسائل: 'Messages',
};

const RISKY_COMBOS = new Set([
  'cmd+q',
  'cmd+backspace',
  'cmd+delete',
  'cmd+shift+backspace',
  'cmd+shift+delete',
  'cmd+opt+escape',
  'cmd+opt+esc',
  'cmd+alt+escape',
  'cmd+alt+esc',
  'ctrl+alt+delete',
  'ctrl+alt+del',
  'alt+f4',
  'cmd+enter',
  'cmd+return',
  'ctrl+enter',
  'ctrl+return',
]);

const MOD_MAP_APPLESCRIPT = {
  cmd: 'command down',
  command: 'command down',
  meta: 'command down',
  super: 'command down',
  ctrl: 'control down',
  control: 'control down',
  opt: 'option down',
  option: 'option down',
  alt: 'option down',
  shift: 'shift down',
};

const KEY_CODE_MAP_MAC = {
  enter: 36,
  return: 36,
  tab: 48,
  space: 49,
  backspace: 51,
  delete: 51,
  escape: 53,
  esc: 53,
  left: 123,
  right: 124,
  down: 125,
  up: 126,
  home: 115,
  end: 119,
  pageup: 116,
  pagedown: 121,
  f1: 122,
  f2: 120,
  f3: 99,
  f4: 118,
  f5: 96,
  f6: 97,
  f7: 98,
  f8: 100,
  f9: 101,
  f10: 109,
  f11: 103,
  f12: 111,
};

let cachedScreenSize = { value: null, at: 0 };
const SCREEN_SIZE_TTL_MS = 30000;
let jarvisPos = { x: 720, y: 450 };

export function getJarvisCursorPos() {
  return { ...jarvisPos };
}

export function resetJarvisCursorPos(pos = { x: 720, y: 450 }) {
  jarvisPos = { x: Math.round(Number(pos?.x) || 720), y: Math.round(Number(pos?.y) || 450) };
  return getJarvisCursorPos();
}

function totalPathMs(points = []) {
  return Math.max(80, Math.round(points.reduce((sum, p) => sum + (p.delaySec || 0.015) * 1000, 0)));
}

async function atomicClickRestore({ x, y, button = 'left', doubleClick = false } = {}) {
  const px = Math.round(Number(x) || 0);
  const py = Math.round(Number(y) || 0);
  const isRight = String(button || 'left').toLowerCase() === 'right';
  const downType = isRight ? '$.kCGEventRightMouseDown' : '$.kCGEventLeftMouseDown';
  const upType = isRight ? '$.kCGEventRightMouseUp' : '$.kCGEventLeftMouseUp';
  const btnConst = isRight ? '$.kCGMouseButtonRight' : '$.kCGMouseButtonLeft';
  const jxa = [
    'ObjC.import("CoreGraphics");',
    'const saved = $.CGEventGetLocation($.CGEventCreate(null));',
    `const pt = $.CGPointMake(${px}, ${py});`,
    'const move = $.CGEventCreateMouseEvent(null, $.kCGEventMouseMoved, pt, $.kCGMouseButtonLeft);',
    '$.CGEventPost($.kCGHIDEventTap, move);',
    'delay(0.018);',
    'const click = (state) => {',
    `  const d = $.CGEventCreateMouseEvent(null, ${downType}, pt, ${btnConst});`,
    '  $.CGEventSetIntegerValueField(d, $.kCGMouseEventClickState, state);',
    '  $.CGEventPost($.kCGHIDEventTap, d);',
    '  delay(0.032);',
    `  const u = $.CGEventCreateMouseEvent(null, ${upType}, pt, ${btnConst});`,
    '  $.CGEventSetIntegerValueField(u, $.kCGMouseEventClickState, state);',
    '  $.CGEventPost($.kCGHIDEventTap, u);',
    '};',
    'click(1);',
    doubleClick ? 'delay(0.065); click(2);' : '',
    'delay(0.015);',
    'const restore = $.CGEventCreateMouseEvent(null, $.kCGEventMouseMoved, saved, $.kCGMouseButtonLeft);',
    '$.CGEventPost($.kCGHIDEventTap, restore);',
    `JSON.stringify({ ok: true, virtualMouse: true, x: ${px}, y: ${py}, button: "${isRight ? 'right' : 'left'}", doubleClick: ${Boolean(doubleClick)} });`,
  ].join('\n');
  const res = await runExec('osascript', ['-l', 'JavaScript', '-e', jxa]);
  return parseJxaJson(res, 'Virtual click failed. Check macOS Accessibility permission.');
}

async function atomicScrollRestore({ deltaY = -5, deltaX = 0, x = null, y = null } = {}) {
  const dy = Math.round(Number(deltaY) || 0);
  const dx = Math.round(Number(deltaX) || 0);
  const hasPt = typeof x === 'number' && typeof y === 'number';
  const jxa = [
    'ObjC.import("CoreGraphics");',
    'const saved = $.CGEventGetLocation($.CGEventCreate(null));',
    hasPt
      ? `const pt = $.CGPointMake(${Math.round(x)}, ${Math.round(y)}); const m = $.CGEventCreateMouseEvent(null, $.kCGEventMouseMoved, pt, $.kCGMouseButtonLeft); $.CGEventPost($.kCGHIDEventTap, m); delay(0.018);`
      : '',
    `const totalY = ${dy}; const totalX = ${dx};`,
    'const weights = [0.26, 0.24, 0.19, 0.15, 0.10, 0.06];',
    'let sentY = 0; let sentX = 0;',
    'for (let i = 0; i < weights.length; i++) {',
    '  const sy = i === weights.length - 1 ? totalY - sentY : Math.round(totalY * weights[i]);',
    '  const sx = i === weights.length - 1 ? totalX - sentX : Math.round(totalX * weights[i]);',
    '  sentY += sy; sentX += sx;',
    '  if (sy !== 0 || sx !== 0) {',
    '    const ev = $.CGEventCreateScrollWheelEvent(null, 0, 2, sy, sx);',
    '    $.CGEventPost($.kCGHIDEventTap, ev);',
    '  }',
    '  delay(0.02);',
    '}',
    hasPt
      ? 'delay(0.012); const restore = $.CGEventCreateMouseEvent(null, $.kCGEventMouseMoved, saved, $.kCGMouseButtonLeft); $.CGEventPost($.kCGHIDEventTap, restore);'
      : '',
    `JSON.stringify({ ok: true, virtualMouse: true, deltaY: ${dy}, deltaX: ${dx} });`,
  ].join('\n');
  const res = await runExec('osascript', ['-l', 'JavaScript', '-e', jxa]);
  return parseJxaJson(res, 'Virtual scroll failed. Check macOS Accessibility permission.');
}

function runExec(bin, args, { timeoutMs = 8000, input = null } = {}) {
  return new Promise((resolve) => {
    try {
      const child = execFile(
        bin,
        args,
        { timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
        (err, stdout, stderr) => {
          resolve({
            ok: !err,
            stdout: String(stdout || '').trim(),
            stderr: String(stderr || '').trim(),
            error: err ? String(err.message || err) : null,
          });
        },
      );
      if (input !== null && child.stdin) {
        child.stdin.write(input);
        child.stdin.end();
      }
    } catch (err) {
      resolve({ ok: false, stdout: '', stderr: String(err?.message || err), error: String(err?.message || err) });
    }
  });
}

function normalizeModifier(mod) {
  const m = String(mod || '').toLowerCase().trim();
  if (m === 'command' || m === 'meta' || m === 'super') return 'cmd';
  if (m === 'control') return 'ctrl';
  if (m === 'option' || m === 'alt') return 'opt';
  return m;
}

export function resolveAppName(name) {
  const raw = String(name || '').trim();
  if (!raw) return '';
  const lower = raw.toLowerCase();
  if (APP_ALIASES[lower]) return APP_ALIASES[lower];
  if (APP_ALIASES[raw]) return APP_ALIASES[raw];
  return raw;
}

export function normalizedToLogical(xNorm, yNorm, { width = 1440, height = 900 } = {}) {
  const w = Math.max(1, Math.round(Number(width) || 1440));
  const h = Math.max(1, Math.round(Number(height) || 900));
  const nx = Math.max(0, Math.min(1000, Number(xNorm) || 0));
  const ny = Math.max(0, Math.min(1000, Number(yNorm) || 0));
  const x = Math.max(0, Math.min(w - 1, Math.round((nx / 1000) * w)));
  const y = Math.max(0, Math.min(h - 1, Math.round((ny / 1000) * h)));
  return { x, y };
}

export function buildShortcutSignature(key, modifiers = []) {
  const k = String(key || '').toLowerCase().trim();
  const order = ['cmd', 'ctrl', 'opt', 'shift'];
  const mods = [...new Set((Array.isArray(modifiers) ? modifiers : []).map(normalizeModifier).filter(Boolean))];
  mods.sort((a, b) => {
    const ia = order.indexOf(a);
    const ib = order.indexOf(b);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  });
  return [...mods, k].filter(Boolean).join('+');
}

export function classifyGuiRisk(toolName, args = {}, mode = 'confirm') {
  const effectiveMode = String(mode || 'confirm').toLowerCase().trim();
  if (effectiveMode === 'off') {
    return { level: 'blocked', reason: 'Computer Use is turned off' };
  }

  if (toolName === 'observe_screen' || toolName === 'list_open_windows') {
    return { level: 'safe', reason: 'Read-only screen inspection' };
  }

  if (toolName === 'computer_press_key') {
    const sig = buildShortcutSignature(args?.key, args?.modifiers);
    const altSig = sig.replace(/\bopt\b/g, 'alt');
    if (RISKY_COMBOS.has(sig) || RISKY_COMBOS.has(altSig)) {
      return { level: 'approve', reason: `Potentially irreversible shortcut (${sig}) requires confirmation` };
    }
  }

  if (toolName === 'computer_type' && args?.sensitive) {
    return { level: 'approve', reason: 'Typing sensitive text requires confirmation' };
  }

  if (effectiveMode === 'drive') {
    return { level: 'safe', reason: 'Drive Mode active' };
  }

  return { level: 'approve', reason: 'Safe Mode requires approval for GUI actions' };
}

export async function getScreenSize({ force = false } = {}) {
  const now = Date.now();
  if (!force && cachedScreenSize.value && now - cachedScreenSize.at < SCREEN_SIZE_TTL_MS) {
    return cachedScreenSize.value;
  }

  let size = { width: 1440, height: 900 };
  if (process.platform === 'darwin') {
    const res = await runExec('osascript', [
      '-l',
      'JavaScript',
      '-e',
      'ObjC.import("AppKit"); const s = $.NSScreen.mainScreen.frame.size; JSON.stringify({ width: Math.round(s.width), height: Math.round(s.height) });',
    ]);
    if (res.ok && res.stdout) {
      try {
        const parsed = JSON.parse(res.stdout);
        if (parsed.width > 0 && parsed.height > 0) {
          size = { width: parsed.width, height: parsed.height };
        }
      } catch {
        // Keep fallback
      }
    }
  } else if (process.platform === 'win32') {
    const res = await runExec('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      'Add-Type -AssemblyName System.Windows.Forms; $b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds; "$($b.Width)x$($b.Height)"',
    ]);
    const match = res.stdout.match(/(\d+)x(\d+)/);
    if (match) {
      size = { width: Number(match[1]), height: Number(match[2]) };
    }
  }

  cachedScreenSize = { value: size, at: now };
  return size;
}

export async function captureScreen({ maxWidth = 1280, quality = 72 } = {}) {
  const size = await getScreenSize();
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const tmpPng = path.join(os.tmpdir(), `jarvis-screen-${stamp}.png`);
  const tmpJpg = path.join(os.tmpdir(), `jarvis-screen-${stamp}.jpg`);

  try {
    if (process.platform === 'darwin') {
      const cap = await runExec('screencapture', ['-x', '-t', 'png', tmpPng], { timeoutMs: 8000 });
      if (!cap.ok || !fs.existsSync(tmpPng)) {
        return {
          ok: false,
          error:
            'Could not capture screen. On macOS, open System Settings -> Privacy & Security -> Screen Recording and enable Jarvis/Electron/Terminal.',
          detail: cap.stderr || cap.error || '',
        };
      }
      const conv = await runExec(
        'sips',
        ['-Z', String(maxWidth), '-s', 'format', 'jpeg', '-s', 'formatOptions', String(quality), tmpPng, '--out', tmpJpg],
        { timeoutMs: 8000 },
      );
      const outFile = conv.ok && fs.existsSync(tmpJpg) ? tmpJpg : tmpPng;
      const mimeType = outFile === tmpJpg ? 'image/jpeg' : 'image/png';
      const buf = fs.readFileSync(outFile);
      return {
        ok: true,
        base64: buf.toString('base64'),
        mimeType,
        width: size.width,
        height: size.height,
        bytes: buf.length,
      };
    }

    if (process.platform === 'win32') {
      const psScript = [
        'Add-Type -AssemblyName System.Windows.Forms,System.Drawing;',
        '$b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds;',
        '$bmp=New-Object System.Drawing.Bitmap $b.Width,$b.Height;',
        '$g=[System.Drawing.Graphics]::FromImage($bmp);',
        '$g.CopyFromScreen($b.Location,[System.Drawing.Point]::Empty,$b.Size);',
        `$bmp.Save('${tmpJpg.replace(/'/g, "''")}',[System.Drawing.Imaging.ImageFormat]::Jpeg);`,
        '$g.Dispose();$bmp.Dispose();',
      ].join(' ');
      const cap = await runExec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], { timeoutMs: 10000 });
      if (!cap.ok || !fs.existsSync(tmpJpg)) {
        return { ok: false, error: 'Failed to capture screen on Windows.', detail: cap.stderr || cap.error || '' };
      }
      const buf = fs.readFileSync(tmpJpg);
      return {
        ok: true,
        base64: buf.toString('base64'),
        mimeType: 'image/jpeg',
        width: size.width,
        height: size.height,
        bytes: buf.length,
      };
    }

    return { ok: false, error: `Screen capture is not implemented for ${process.platform}` };
  } finally {
    try {
      if (fs.existsSync(tmpPng)) fs.unlinkSync(tmpPng);
    } catch {
      // ignore
    }
    try {
      if (fs.existsSync(tmpJpg)) fs.unlinkSync(tmpJpg);
    } catch {
      // ignore
    }
  }
}

export function generateHumanPath(from, to, { seed } = {}) {
  const x0 = Number(from?.x) || 0;
  const y0 = Number(from?.y) || 0;
  const x1 = Number(to?.x) || 0;
  const y1 = Number(to?.y) || 0;
  const dx = x1 - x0;
  const dy = y1 - y0;
  const dist = Math.hypot(dx, dy);

  if (dist < 3) {
    return [{ x: Math.round(x1), y: Math.round(y1), delaySec: 0.015 }];
  }

  // Deterministic pseudo-random helper when seed is provided
  let s = typeof seed === 'number' ? seed : Math.floor(Math.random() * 100000);
  const rand = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0xffffffff;
  };

  const clampVal = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const durationSec = clampVal(0.16 + Math.sqrt(dist) * 0.012, 0.18, 0.56);
  const steps = clampVal(Math.round(durationSec * 65), 12, 42);
  const stepDelay = durationSec / steps;

  // Unit perpendicular vector for a gentle natural arc
  const nx = -dy / dist;
  const ny = dx / dist;
  const sign = rand() < 0.5 ? -1 : 1;
  const arcMag = clampVal(dist * 0.11, 8, 65) * sign;

  const c1x = x0 + dx * 0.28 + nx * arcMag * 0.85;
  const c1y = y0 + dy * 0.28 + ny * arcMag * 0.85;
  const c2x = x0 + dx * 0.72 + nx * arcMag * 0.55;
  const c2y = y0 + dy * 0.72 + ny * arcMag * 0.55;

  const points = [];
  for (let i = 1; i <= steps; i++) {
    const u = i / steps;
    // Minimum-jerk easing: smooth start, fastest middle, soft landing
    const t = u * u * u * (10 + u * (-15 + 6 * u));
    const mt = 1 - t;
    let px = mt * mt * mt * x0 + 3 * mt * mt * t * c1x + 3 * mt * t * t * c2x + t * t * t * x1;
    let py = mt * mt * mt * y0 + 3 * mt * mt * t * c1y + 3 * mt * t * t * c2y + t * t * t * y1;

    // Subtle damped hand micro-jitter (zero at endpoints)
    if (i < steps) {
      const env = Math.sin(Math.PI * u);
      px += (rand() - 0.5) * 2.4 * env;
      py += (rand() - 0.5) * 2.4 * env;
    } else {
      px = x1;
      py = y1;
    }
    points.push({ x: Math.round(px), y: Math.round(py), delaySec: stepDelay });
  }
  return points;
}

function buildJxaHumanMoveHelper() {
  return [
    'ObjC.import("CoreGraphics");',
    'function getCursor() {',
    '  const ev = $.CGEventCreate(null);',
    '  const pt = $.CGEventGetLocation(ev);',
    '  return { x: pt.x, y: pt.y };',
    '}',
    'function postMove(x, y, drag) {',
    '  const pt = $.CGPointMake(x, y);',
    '  const kind = drag ? $.kCGEventLeftMouseDragged : $.kCGEventMouseMoved;',
    '  const m = $.CGEventCreateMouseEvent(null, kind, pt, $.kCGMouseButtonLeft);',
    '  $.CGEventPost($.kCGHIDEventTap, m);',
    '}',
    'function humanGlide(tx, ty, drag, human) {',
    '  if (!human) { postMove(tx, ty, drag); return { ok: true, x: tx, y: ty }; }',
    '  const start = getCursor();',
    '  const dx = tx - start.x; const dy = ty - start.y;',
    '  const dist = Math.hypot(dx, dy);',
    '  if (dist < 3) { postMove(tx, ty, drag); return { ok: true, x: tx, y: ty }; }',
    '  const clampV = (v, lo, hi) => Math.max(lo, Math.min(hi, v));',
    '  const dur = clampV(0.16 + Math.sqrt(dist) * 0.012, 0.18, 0.56);',
    '  const steps = clampV(Math.round(dur * 65), 12, 42);',
    '  const stepDelay = dur / steps;',
    '  const nx = -dy / dist; const ny = dx / dist;',
    '  const sign = Math.random() < 0.5 ? -1 : 1;',
    '  const arc = clampV(dist * 0.11, 8, 65) * sign;',
    '  const c1x = start.x + dx * 0.28 + nx * arc * 0.85;',
    '  const c1y = start.y + dy * 0.28 + ny * arc * 0.85;',
    '  const c2x = start.x + dx * 0.72 + nx * arc * 0.55;',
    '  const c2y = start.y + dy * 0.72 + ny * arc * 0.55;',
    '  let lastX = start.x; let lastY = start.y;',
    '  for (let i = 1; i <= steps; i++) {',
    '    const cur = getCursor();',
    '    if (Math.hypot(cur.x - lastX, cur.y - lastY) > 48) {',
    '      return { ok: false, interrupted: true, error: "User moved the mouse — paused automatically." };',
    '    }',
    '    const u = i / steps;',
    '    const t = u * u * u * (10 + u * (-15 + 6 * u));',
    '    const mt = 1 - t;',
    '    let px = mt * mt * mt * start.x + 3 * mt * mt * t * c1x + 3 * mt * t * t * c2x + t * t * t * tx;',
    '    let py = mt * mt * mt * start.y + 3 * mt * mt * t * c1y + 3 * mt * t * t * c2y + t * t * t * ty;',
    '    if (i < steps) {',
    '      const env = Math.sin(Math.PI * u);',
    '      px += (Math.random() - 0.5) * 2.2 * env;',
    '      py += (Math.random() - 0.5) * 2.2 * env;',
    '    } else {',
    '      px = tx; py = ty;',
    '    }',
    '    lastX = Math.round(px); lastY = Math.round(py);',
    '    postMove(lastX, lastY, drag);',
    '    delay(stepDelay);',
    '  }',
    '  return { ok: true, x: Math.round(tx), y: Math.round(ty) };',
    '}',
  ].join('\n');
}

function parseJxaJson(res, fallbackErr) {
  if (!res.ok) {
    return { ok: false, error: res.stderr || fallbackErr };
  }
  try {
    return JSON.parse(res.stdout);
  } catch {
    return { ok: true };
  }
}

export async function mouseMove({ x, y, human = true, onCursorEvent = null } = {}) {
  const px = Math.round(Number(x) || 0);
  const py = Math.round(Number(y) || 0);

  if (human !== false && typeof onCursorEvent === 'function') {
    const from = getJarvisCursorPos();
    const points = generateHumanPath(from, { x: px, y: py });
    onCursorEvent({ type: 'glide', from, to: { x: px, y: py }, points, label: 'JARVIS · HOVERING' });
    await new Promise((r) => setTimeout(r, totalPathMs(points)));
    jarvisPos = { x: px, y: py };
    return { ok: true, virtualMouse: true, x: px, y: py };
  }

  if (process.platform === 'darwin') {
    const jxa = [
      buildJxaHumanMoveHelper(),
      `const r = humanGlide(${px}, ${py}, false, ${human !== false});`,
      'JSON.stringify(r);',
    ].join('\n');
    const res = await runExec('osascript', ['-l', 'JavaScript', '-e', jxa]);
    return parseJxaJson(res, 'Mouse move failed. Check macOS Accessibility permission.');
  }

  return { ok: false, error: `mouseMove is not implemented for ${process.platform}` };
}

export async function mouseClick({ x, y, button = 'left', doubleClick = false, human = true, onCursorEvent = null } = {}) {
  const px = Math.round(Number(x) || 0);
  const py = Math.round(Number(y) || 0);
  const isRight = String(button || 'left').toLowerCase() === 'right';

  if (process.platform === 'darwin' && human !== false && typeof onCursorEvent === 'function') {
    const from = getJarvisCursorPos();
    const points = generateHumanPath(from, { x: px, y: py });
    const label = doubleClick ? 'JARVIS · 2× CLICK' : isRight ? 'JARVIS · RIGHT CLICK' : 'JARVIS · CLICKING';
    onCursorEvent({
      type: 'glide',
      from,
      to: { x: px, y: py },
      points,
      label,
      color: isRight ? '#f59e0b' : '#00ff88',
    });
    await new Promise((r) => setTimeout(r, totalPathMs(points)));
    jarvisPos = { x: px, y: py };
    onCursorEvent({ type: 'click', x: px, y: py, button: isRight ? 'right' : 'left', doubleClick: Boolean(doubleClick) });
    return await atomicClickRestore({ x: px, y: py, button, doubleClick });
  }

  if (process.platform === 'darwin') {
    const downType = isRight ? '$.kCGEventRightMouseDown' : '$.kCGEventLeftMouseDown';
    const upType = isRight ? '$.kCGEventRightMouseUp' : '$.kCGEventLeftMouseUp';
    const btnConst = isRight ? '$.kCGMouseButtonRight' : '$.kCGMouseButtonLeft';
    const jxa = [
      buildJxaHumanMoveHelper(),
      `const g = humanGlide(${px}, ${py}, false, ${human !== false});`,
      'if (!g.ok) { JSON.stringify(g); } else {',
      `  const pt = $.CGPointMake(${px}, ${py});`,
      '  delay(0.045);',
      '  const click = (state) => {',
      `    const d = $.CGEventCreateMouseEvent(null, ${downType}, pt, ${btnConst});`,
      '    $.CGEventSetIntegerValueField(d, $.kCGMouseEventClickState, state);',
      '    $.CGEventPost($.kCGHIDEventTap, d);',
      '    delay(0.055);',
      `    const u = $.CGEventCreateMouseEvent(null, ${upType}, pt, ${btnConst});`,
      '    $.CGEventSetIntegerValueField(u, $.kCGMouseEventClickState, state);',
      '    $.CGEventPost($.kCGHIDEventTap, u);',
      '  };',
      '  click(1);',
      doubleClick ? '  delay(0.085); click(2);' : '',
      `  JSON.stringify({ ok: true, x: ${px}, y: ${py}, button: "${isRight ? 'right' : 'left'}", doubleClick: ${Boolean(doubleClick)} });`,
      '}',
    ].join('\n');
    const res = await runExec('osascript', ['-l', 'JavaScript', '-e', jxa]);
    return parseJxaJson(res, 'Click failed. Check macOS Accessibility permission.');
  }

  return { ok: false, error: `mouseClick is not implemented for ${process.platform}` };
}

export async function mouseDrag({ fromX, fromY, toX, toY, human = true, onCursorEvent = null } = {}) {
  const x0 = Math.round(Number(fromX) || 0);
  const y0 = Math.round(Number(fromY) || 0);
  const x1 = Math.round(Number(toX) || 0);
  const y1 = Math.round(Number(toY) || 0);

  if (process.platform === 'darwin' && human !== false && typeof onCursorEvent === 'function') {
    const cur = getJarvisCursorPos();
    const leadPts = generateHumanPath(cur, { x: x0, y: y0 });
    onCursorEvent({ type: 'glide', from: cur, to: { x: x0, y: y0 }, points: leadPts, label: 'JARVIS · GRABBING' });
    await new Promise((r) => setTimeout(r, totalPathMs(leadPts)));
    const dragPts = generateHumanPath({ x: x0, y: y0 }, { x: x1, y: y1 });
    onCursorEvent({ type: 'glide', from: { x: x0, y: y0 }, to: { x: x1, y: y1 }, points: dragPts, label: 'JARVIS · DRAGGING' });
    jarvisPos = { x: x1, y: y1 };
    const jxa = [
      buildJxaHumanMoveHelper(),
      'const saved = getCursor();',
      `const start = $.CGPointMake(${x0}, ${y0});`,
      'postMove(start.x, start.y, false);',
      'delay(0.025);',
      'const down = $.CGEventCreateMouseEvent(null, $.kCGEventLeftMouseDown, start, $.kCGMouseButtonLeft);',
      '$.CGEventPost($.kCGHIDEventTap, down);',
      'delay(0.03);',
      `const g2 = humanGlide(${x1}, ${y1}, true, true);`,
      `const endPt = g2.ok ? $.CGPointMake(${x1}, ${y1}) : $.CGPointMake(getCursor().x, getCursor().y);`,
      'delay(0.03);',
      'const up = $.CGEventCreateMouseEvent(null, $.kCGEventLeftMouseUp, endPt, $.kCGMouseButtonLeft);',
      '$.CGEventPost($.kCGHIDEventTap, up);',
      'delay(0.015); postMove(saved.x, saved.y, false);',
      `JSON.stringify(g2.ok ? { ok: true, virtualMouse: true, fromX: ${x0}, fromY: ${y0}, toX: ${x1}, toY: ${y1} } : g2);`,
    ].join('\n');
    const res = await runExec('osascript', ['-l', 'JavaScript', '-e', jxa]);
    return parseJxaJson(res, 'Drag failed. Check macOS Accessibility permission.');
  }

  if (process.platform === 'darwin') {
    const jxa = [
      buildJxaHumanMoveHelper(),
      `const g1 = humanGlide(${x0}, ${y0}, false, ${human !== false});`,
      'if (!g1.ok) { JSON.stringify(g1); } else {',
      `  const start = $.CGPointMake(${x0}, ${y0});`,
      '  delay(0.05);',
      '  const down = $.CGEventCreateMouseEvent(null, $.kCGEventLeftMouseDown, start, $.kCGMouseButtonLeft);',
      '  $.CGEventPost($.kCGHIDEventTap, down);',
      '  delay(0.045);',
      `  const g2 = humanGlide(${x1}, ${y1}, true, ${human !== false});`,
      `  const endPt = g2.ok ? $.CGPointMake(${x1}, ${y1}) : $.CGPointMake(getCursor().x, getCursor().y);`,
      '  delay(0.04);',
      '  const up = $.CGEventCreateMouseEvent(null, $.kCGEventLeftMouseUp, endPt, $.kCGMouseButtonLeft);',
      '  $.CGEventPost($.kCGHIDEventTap, up);',
      `  JSON.stringify(g2.ok ? { ok: true, fromX: ${x0}, fromY: ${y0}, toX: ${x1}, toY: ${y1} } : g2);`,
      '}',
    ].join('\n');
    const res = await runExec('osascript', ['-l', 'JavaScript', '-e', jxa]);
    return parseJxaJson(res, 'Drag failed. Check macOS Accessibility permission.');
  }

  return { ok: false, error: `mouseDrag is not implemented for ${process.platform}` };
}

export async function mouseScroll({ deltaY = -5, deltaX = 0, x = null, y = null, human = true, onCursorEvent = null } = {}) {
  const dy = Math.round(Number(deltaY) || 0);
  const dx = Math.round(Number(deltaX) || 0);

  if (process.platform === 'darwin' && human !== false && typeof onCursorEvent === 'function') {
    const hasPt = typeof x === 'number' && typeof y === 'number';
    const tx = hasPt ? Math.round(x) : jarvisPos.x;
    const ty = hasPt ? Math.round(y) : jarvisPos.y;
    if (hasPt) {
      const from = getJarvisCursorPos();
      const points = generateHumanPath(from, { x: tx, y: ty });
      onCursorEvent({ type: 'glide', from, to: { x: tx, y: ty }, points, label: 'JARVIS · SCROLLING' });
      await new Promise((r) => setTimeout(r, totalPathMs(points)));
      jarvisPos = { x: tx, y: ty };
    }
    const dir = dy < 0 ? 'down' : dy > 0 ? 'up' : dx < 0 ? 'right' : 'left';
    onCursorEvent({ type: 'scroll', x: tx, y: ty, direction: dir });
    return await atomicScrollRestore({ deltaY: dy, deltaX: dx, x: hasPt ? tx : null, y: hasPt ? ty : null });
  }

  if (process.platform === 'darwin') {
    const hasPt = typeof x === 'number' && typeof y === 'number';
    const moveCode = hasPt
      ? `const g = humanGlide(${Math.round(x)}, ${Math.round(y)}, false, ${human !== false}); if (!g.ok) { JSON.stringify(g); } else {`
      : '';
    const closeBrace = hasPt ? '}' : '';
    const scrollCode = human !== false
      ? [
          `const totalY = ${dy}; const totalX = ${dx};`,
          'const chunks = 6;',
          'let sentY = 0; let sentX = 0;',
          'const weights = [0.24, 0.22, 0.18, 0.15, 0.12, 0.09];',
          'for (let i = 0; i < chunks; i++) {',
          '  const stepY = i === chunks - 1 ? totalY - sentY : Math.round(totalY * weights[i]);',
          '  const stepX = i === chunks - 1 ? totalX - sentX : Math.round(totalX * weights[i]);',
          '  sentY += stepY; sentX += stepX;',
          '  if (stepY !== 0 || stepX !== 0) {',
          '    const ev = $.CGEventCreateScrollWheelEvent(null, 0, 2, stepY, stepX);',
          '    $.CGEventPost($.kCGHIDEventTap, ev);',
          '  }',
          '  delay(0.024);',
          '}',
          `JSON.stringify({ ok: true, deltaY: ${dy}, deltaX: ${dx} });`,
        ].join('\n')
      : [
          `const ev = $.CGEventCreateScrollWheelEvent(null, 0, 2, ${dy}, ${dx});`,
          '$.CGEventPost($.kCGHIDEventTap, ev);',
          `JSON.stringify({ ok: true, deltaY: ${dy}, deltaX: ${dx} });`,
        ].join('\n');

    const jxa = [buildJxaHumanMoveHelper(), moveCode, scrollCode, closeBrace].join('\n');
    const res = await runExec('osascript', ['-l', 'JavaScript', '-e', jxa]);
    return parseJxaJson(res, 'Scroll failed. Check macOS Accessibility permission.');
  }

  return { ok: false, error: `mouseScroll is not implemented for ${process.platform}` };
}

export async function typeText({ text, pressEnter = false } = {}) {
  const value = String(text ?? '');
  if (!value) return { ok: false, error: 'Empty text' };

  if (process.platform === 'darwin') {
    const prevClipRes = await runExec('pbpaste', [], { timeoutMs: 2000 });
    const prevClip = prevClipRes.ok ? prevClipRes.stdout : null;
    try {
      const copied = await runExec('pbcopy', [], { timeoutMs: 2000, input: value });
      if (!copied.ok) {
        return { ok: false, error: 'Failed to copy text to clipboard for typing.' };
      }
      const script = [
        'tell application "System Events"',
        '  keystroke "v" using command down',
        pressEnter ? '  delay 0.08\n  key code 36' : '',
        'end tell',
      ]
        .filter(Boolean)
        .join('\n');
      const res = await runExec('osascript', ['-e', script], { timeoutMs: 5000 });
      await new Promise((r) => setTimeout(r, 120));
      return res.ok
        ? { ok: true, length: value.length, pressEnter: Boolean(pressEnter) }
        : { ok: false, error: res.stderr || 'Typing failed. Check macOS Accessibility permission.' };
    } finally {
      if (prevClip !== null) {
        await runExec('pbcopy', [], { timeoutMs: 2000, input: prevClip }).catch(() => {});
      }
    }
  }

  return { ok: false, error: `typeText is not implemented for ${process.platform}` };
}

export async function pressKey({ key, modifiers = [] } = {}) {
  const rawKey = String(key || '').trim();
  if (!rawKey) return { ok: false, error: 'Missing key' };

  if (process.platform === 'darwin') {
    const lowerKey = rawKey.toLowerCase();
    const mappedMods = [...new Set((Array.isArray(modifiers) ? modifiers : []).map((m) => MOD_MAP_APPLESCRIPT[String(m || '').toLowerCase().trim()]).filter(Boolean))];
    const usingClause = mappedMods.length ? ` using {${mappedMods.join(', ')}}` : '';
    const keyCode = KEY_CODE_MAP_MAC[lowerKey];
    let actionLine;
    if (typeof keyCode === 'number') {
      actionLine = `key code ${keyCode}${usingClause}`;
    } else {
      const escaped = rawKey.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
      actionLine = `keystroke "${escaped}"${usingClause}`;
    }
    const script = `tell application "System Events" to ${actionLine}`;
    const res = await runExec('osascript', ['-e', script], { timeoutMs: 5000 });
    return res.ok
      ? { ok: true, key: rawKey, modifiers: Array.isArray(modifiers) ? modifiers : [] }
      : { ok: false, error: res.stderr || 'Key press failed. Check macOS Accessibility permission.' };
  }

  return { ok: false, error: `pressKey is not implemented for ${process.platform}` };
}

export async function openApp(appName) {
  const resolved = resolveAppName(appName);
  if (!resolved) return { ok: false, error: 'Missing app name' };

  if (process.platform === 'darwin') {
    const res = await runExec('open', ['-a', resolved], { timeoutMs: 6000 });
    if (res.ok) {
      await new Promise((r) => setTimeout(r, 350));
      return { ok: true, app: resolved };
    }
    return { ok: false, error: res.stderr || `Could not open app: ${resolved}` };
  }

  if (process.platform === 'win32') {
    const child = spawn('cmd.exe', ['/d', '/s', '/c', 'start', '', resolved], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();
    return { ok: true, app: resolved };
  }

  return { ok: false, error: `openApp is not implemented for ${process.platform}` };
}

export async function listOpenWindows() {
  if (process.platform === 'darwin') {
    const script = [
      'tell application "System Events"',
      '  set out to {}',
      '  repeat with p in (every process whose visible is true)',
      '    try',
      '      set appName to name of p',
      '      set wTitle to ""',
      '      if (count of windows of p) > 0 then set wTitle to name of window 1 of p',
      '      set end of out to appName & "|||" & wTitle',
      '    end try',
      '  end repeat',
      '  set AppleScript\'s text item delimiters to "\\n"',
      '  return out as text',
      'end tell',
    ].join('\n');
    const res = await runExec('osascript', ['-e', script], { timeoutMs: 5000 });
    if (!res.ok) {
      return { ok: false, windows: [], error: res.stderr || 'Could not list windows. Check Accessibility permission.' };
    }
    const windows = res.stdout
      .split(/\r?\n/)
      .filter(Boolean)
      .slice(0, 20)
      .map((line) => {
        const [app, title = ''] = line.split('|||');
        return { app: app.trim(), title: title.trim() };
      });
    return { ok: true, windows };
  }

  return { ok: false, windows: [], error: `listOpenWindows is not implemented for ${process.platform}` };
}

export async function setSystemVolume(action) {
  const act = String(action || '').toLowerCase().trim();
  if (process.platform !== 'darwin') {
    return { ok: false, error: `setSystemVolume is not implemented for ${process.platform}` };
  }

  let script;
  if (act === 'mute') {
    script = 'set volume output muted true';
  } else if (act === 'unmute') {
    script = 'set volume output muted false';
  } else if (act === 'up') {
    script = 'set volume output volume ((output volume of (get volume settings)) + 12)';
  } else if (act === 'down') {
    script = 'set volume output volume ((output volume of (get volume settings)) - 12)';
  } else {
    return { ok: false, error: `Unknown volume action: ${action}` };
  }

  const res = await runExec('osascript', ['-e', script], { timeoutMs: 4000 });
  return res.ok ? { ok: true, action: act } : { ok: false, error: res.stderr || 'Volume change failed' };
}
