import { resolveAppName } from './computerUse.mjs';

const ARABIC_RE = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/;
const REPEATABLE_KINDS = new Set(['scroll', 'press_key', 'volume']);

function parseKeyCombo(comboRaw) {
  const parts = String(comboRaw || '')
    .toLowerCase()
    .split(/\s*\+\s*/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (!parts.length) return null;
  const key = parts[parts.length - 1];
  const modifiers = parts.slice(0, -1).map((m) => {
    if (m === 'command' || m === 'meta' || m === 'super') return 'cmd';
    if (m === 'control') return 'ctrl';
    if (m === 'option' || m === 'alt') return 'opt';
    return m;
  });
  return { key, modifiers };
}

export function parseInstantCommand(rawText, lastAction = null) {
  const raw = String(rawText || '').trim();
  if (!raw) return null;
  const clean = raw.replace(/[.!؟،]+$/g, '').trim();
  const lower = clean.toLowerCase();
  const isAr = ARABIC_RE.test(clean);

  // Explicit type / اكتب (can contain more words)
  const typeMatch = clean.match(/^(?:type|اكتب)\s+(.+)$/i);
  if (typeMatch && typeMatch[1].trim()) {
    return { kind: 'type', text: typeMatch[1].trim(), isAr };
  }

  // Emergency stop
  if (/^(stop|cancel|abort|halt|وقف|قف|توقف|خلاص وقف)$/i.test(lower)) {
    return { kind: 'stop', isAr };
  }

  // New chat / fresh conversation
  if (/^(new chat|start new chat|start a new chat|reset chat|clear chat|شات جديد|محادثة جديدة|محادثه جديده|افتح شات جديد|ابدأ شات جديد|ابدا شات جديد|ابدأ من جديد|ابدا من جديد|امسح الشات)$/i.test(lower)) {
    return { kind: 'new_chat', isAr };
  }

  // Repeat last repeatable action
  if (/^(again|a little more|more|repeat|تاني|كمان|شوية كمان|شويه كمان|كرر)$/i.test(lower)) {
    if (lastAction && REPEATABLE_KINDS.has(lastAction.kind)) {
      return { ...lastAction, isAr, repeated: true };
    }
    return null;
  }

  // Reject complex multi-step sentences
  if (/\b(and|then|after that|search for|find)\b/i.test(lower) || /\s(وبعدين|ثم|عشان|ابحث|دور)\s/.test(clean)) {
    return null;
  }

  const wordCount = clean.split(/\s+/).length;
  if (wordCount > 6) return null;

  // Scroll
  if (/^(scroll down|down|انزل|انزل تحت|نزل لتحت|اسكرول لتحت)$/i.test(lower)) {
    return { kind: 'scroll', deltaY: -6, isAr };
  }
  if (/^(scroll up|up|اطلع|اطلع فوق|طلع لفوق|اسكرول لفوق)$/i.test(lower)) {
    return { kind: 'scroll', deltaY: 6, isAr };
  }

  // Tabs
  if (/^(next tab|التاب الجاي|تاب اللي بعده|التاب اللي بعده)$/i.test(lower)) {
    return { kind: 'press_key', key: 'tab', modifiers: ['ctrl'], isAr, label: 'next tab' };
  }
  if (/^(previous tab|prev tab|التاب اللي قبله|تاب اللي قبله)$/i.test(lower)) {
    return { kind: 'press_key', key: 'tab', modifiers: ['ctrl', 'shift'], isAr, label: 'previous tab' };
  }
  if (/^(new tab|open new tab|تاب جديد|افتح تاب جديد|افتح تاب)$/i.test(lower)) {
    return { kind: 'press_key', key: 't', modifiers: ['cmd'], isAr, label: 'new tab' };
  }
  if (/^(close tab|اقفل التاب|اغلق التاب)$/i.test(lower)) {
    return { kind: 'press_key', key: 'w', modifiers: ['cmd'], isAr, label: 'close tab' };
  }

  // Zoom
  if (/^(zoom in|كبر الشاشة|كبر الشاشه|كبر|زووم ان)$/i.test(lower)) {
    return { kind: 'press_key', key: '=', modifiers: ['cmd'], isAr, label: 'zoom in' };
  }
  if (/^(zoom out|صغر الشاشة|صغر الشاشه|صغر|زووم اوت)$/i.test(lower)) {
    return { kind: 'press_key', key: '-', modifiers: ['cmd'], isAr, label: 'zoom out' };
  }
  if (/^(reset zoom|رجع الزووم)$/i.test(lower)) {
    return { kind: 'press_key', key: '0', modifiers: ['cmd'], isAr, label: 'reset zoom' };
  }

  // Browser navigation
  if (/^(go back|back|ارجع ورا|ارجع|لورا)$/i.test(lower)) {
    return { kind: 'press_key', key: '[', modifiers: ['cmd'], isAr, label: 'back' };
  }
  if (/^(go forward|forward|قدام|اطلع قدام)$/i.test(lower)) {
    return { kind: 'press_key', key: ']', modifiers: ['cmd'], isAr, label: 'forward' };
  }
  if (/^(refresh|reload|اعمل ريفريش|ريفريش|حدث الصفحة|حدث الصفحه)$/i.test(lower)) {
    return { kind: 'press_key', key: 'r', modifiers: ['cmd'], isAr, label: 'refresh' };
  }

  // Volume
  if (/^(volume up|louder|علي الصوت|اعلي الصوت|زود الصوت)$/i.test(lower)) {
    return { kind: 'volume', action: 'up', isAr };
  }
  if (/^(volume down|quieter|وطي الصوت|قلل الصوت)$/i.test(lower)) {
    return { kind: 'volume', action: 'down', isAr };
  }
  if (/^(mute|اكتم الصوت|كتم الصوت|اكتم)$/i.test(lower)) {
    return { kind: 'volume', action: 'mute', isAr };
  }
  if (/^(unmute|فك الكتم|شغل الصوت)$/i.test(lower)) {
    return { kind: 'volume', action: 'unmute', isAr };
  }

  // Explicit press key
  const pressMatch = clean.match(/^(?:press|اضغط)\s+(.+)$/i);
  if (pressMatch) {
    const combo = parseKeyCombo(pressMatch[1]);
    if (combo) {
      return { kind: 'press_key', key: combo.key, modifiers: combo.modifiers, isAr, label: pressMatch[1].trim() };
    }
  }

  // Open single app (1-3 words, no connectors, exclude TV requests)
  const openMatch = clean.match(/^(?:open|افتح)\s+(.+)$/i);
  if (openMatch) {
    const target = openMatch[1].trim();
    const isTvTarget = /\b(tv|television|smart\s*tv)\b/i.test(target) || /(تلفزيون|التلفزيون|تليفزيون|التليفزيون)/.test(target);
    const targetWords = target.split(/\s+/).length;
    if (!isTvTarget && targetWords >= 1 && targetWords <= 3 && !/\s(و|and|then)\s/i.test(target) && !/^https?:\/\//i.test(target)) {
      return { kind: 'open_app', app: resolveAppName(target), rawApp: target, isAr };
    }
  }

  return null;
}

export async function executeInstantCommand(parsed, executor = {}) {
  const isAr = Boolean(parsed?.isAr);

  if (parsed.kind === 'scroll') {
    const res = await executor.mouseScroll({ deltaY: parsed.deltaY });
    return {
      ok: Boolean(res?.ok),
      tool: 'computer_scroll',
      result: res,
      speech: res?.ok
        ? isAr
          ? parsed.deltaY < 0
            ? 'نزلت لتحت.'
            : 'طلعت لفوق.'
          : parsed.deltaY < 0
            ? 'Scrolled down.'
            : 'Scrolled up.'
        : res?.error || 'Scroll failed.',
    };
  }

  if (parsed.kind === 'press_key') {
    const res = await executor.pressKey({ key: parsed.key, modifiers: parsed.modifiers || [] });
    return {
      ok: Boolean(res?.ok),
      tool: 'computer_press_key',
      result: res,
      speech: res?.ok
        ? isAr
          ? `تم تنفيذ ${parsed.label || parsed.key}.`
          : `Done (${parsed.label || parsed.key}).`
        : res?.error || 'Key press failed.',
    };
  }

  if (parsed.kind === 'type') {
    const res = await executor.typeText({ text: parsed.text });
    return {
      ok: Boolean(res?.ok),
      tool: 'computer_type',
      result: res,
      speech: res?.ok
        ? isAr
          ? 'تمت الكتابة.'
          : 'Typed.'
        : res?.error || 'Typing failed.',
    };
  }

  if (parsed.kind === 'open_app') {
    const res = await executor.openApp(parsed.app);
    return {
      ok: Boolean(res?.ok),
      tool: 'open_app',
      result: res,
      speech: res?.ok
        ? isAr
          ? `فتحت ${parsed.app}.`
          : `Opened ${parsed.app}.`
        : res?.error || `Could not open ${parsed.app}.`,
    };
  }

  if (parsed.kind === 'volume') {
    const res = await executor.setSystemVolume(parsed.action);
    const mapAr = { up: 'علّيت الصوت.', down: 'وطّيت الصوت.', mute: 'كتمت الصوت.', unmute: 'فكّيت الكتم.' };
    const mapEn = { up: 'Volume up.', down: 'Volume down.', mute: 'Muted.', unmute: 'Unmuted.' };
    return {
      ok: Boolean(res?.ok),
      tool: 'system_volume',
      result: res,
      speech: res?.ok
        ? (isAr ? mapAr[parsed.action] : mapEn[parsed.action]) || 'Done.'
        : res?.error || 'Volume failed.',
    };
  }

  return { ok: false, tool: 'instant', result: null, speech: 'Unsupported instant command.' };
}
