import { resolveAppName } from './computerUse.mjs';

const ARABIC_RE = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/;
const REPEATABLE_KINDS = new Set(['scroll', 'press_key', 'volume', 'window_action']);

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

export function parseInstantCommand(rawText, lastAction = null, platform = process.platform) {
  const raw = String(rawText || '').trim();
  if (!raw) return null;
  const clean = raw.replace(/[.!؟،]+$/g, '').trim();
  const lower = clean.toLowerCase();
  const isAr = ARABIC_RE.test(clean);
  const primaryMod = platform === 'darwin' ? 'cmd' : 'ctrl';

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

  // Demo / test Jarvis virtual mouse
  if (/^(test mouse|test your mouse|demo mouse|show your mouse|show mouse|جرب الماوس|وريني الماوس|اعمل تيست للماوس)$/i.test(lower)) {
    return { kind: 'demo_mouse', isAr };
  }

  // Toggle Camera Air Gestures
  if (/^(enable camera gestures|start camera gestures|turn on camera gestures|enable air gestures|start air gestures|شغل التحكم بالكاميرا|شغل الكاميرا|افتح التحكم بالكاميرا)$/i.test(lower)) {
    return { kind: 'camera_gestures', enabled: true, isAr };
  }
  if (/^(disable camera gestures|stop camera gestures|turn off camera gestures|disable air gestures|stop air gestures|اقفل التحكم بالكاميرا|اقفل الكاميرا|وقف الكاميرا|وقف التحكم بالكاميرا)$/i.test(lower)) {
    return { kind: 'camera_gestures', enabled: false, isAr };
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

  // Window-to-window switching
  if (/^(next window|switch window|change window|other window|النافذة التالية|النافذه التاليه|الشاشة اللي بعدها|الشاشه اللي بعدها|بدل النافذة|بدل النافذه|غير النافذة|غير النافذه)$/i.test(lower)) {
    return { kind: 'window_action', action: 'next_window', isAr, label: 'next window' };
  }
  if (/^(previous window|prev window|last window|النافذة السابقة|النافذه السابقه|الشاشة اللي قبلها|الشاشه اللي قبلها|ارجع للنافذة اللي قبلها)$/i.test(lower)) {
    return { kind: 'window_action', action: 'prev_window', isAr, label: 'previous window' };
  }

  // Tabs
  if (/^(next tab|التاب الجاي|تاب اللي بعده|التاب اللي بعده)$/i.test(lower)) {
    return { kind: 'press_key', key: 'tab', modifiers: ['ctrl'], isAr, label: 'next tab' };
  }
  if (/^(previous tab|prev tab|التاب اللي قبله|تاب اللي قبله)$/i.test(lower)) {
    return { kind: 'press_key', key: 'tab', modifiers: ['ctrl', 'shift'], isAr, label: 'previous tab' };
  }
  if (/^(new tab|open new tab|تاب جديد|افتح تاب جديد|افتح تاب)$/i.test(lower)) {
    return { kind: 'press_key', key: 't', modifiers: [primaryMod], isAr, label: 'new tab' };
  }
  if (/^(close tab|اقفل التاب|اغلق التاب)$/i.test(lower)) {
    return { kind: 'press_key', key: 'w', modifiers: [primaryMod], isAr, label: 'close tab' };
  }

  // Zoom
  if (/^(zoom in|كبر الشاشة|كبر الشاشه|كبر|زووم ان)$/i.test(lower)) {
    return { kind: 'press_key', key: '=', modifiers: [primaryMod], isAr, label: 'zoom in' };
  }
  if (/^(zoom out|صغر الشاشة|صغر الشاشه|صغر|زووم اوت)$/i.test(lower)) {
    return { kind: 'press_key', key: '-', modifiers: [primaryMod], isAr, label: 'zoom out' };
  }
  if (/^(reset zoom|رجع الزووم)$/i.test(lower)) {
    return { kind: 'press_key', key: '0', modifiers: [primaryMod], isAr, label: 'reset zoom' };
  }

  // Browser navigation
  if (/^(go back|back|ارجع ورا|ارجع|لورا)$/i.test(lower)) {
    return platform === 'darwin'
      ? { kind: 'press_key', key: '[', modifiers: ['cmd'], isAr, label: 'back' }
      : { kind: 'press_key', key: 'left', modifiers: ['alt'], isAr, label: 'back' };
  }
  if (/^(go forward|forward|قدام|اطلع قدام)$/i.test(lower)) {
    return platform === 'darwin'
      ? { kind: 'press_key', key: ']', modifiers: ['cmd'], isAr, label: 'forward' }
      : { kind: 'press_key', key: 'right', modifiers: ['alt'], isAr, label: 'forward' };
  }
  if (/^(refresh|reload|اعمل ريفريش|ريفريش|حدث الصفحة|حدث الصفحه)$/i.test(lower)) {
    return { kind: 'press_key', key: 'r', modifiers: [primaryMod], isAr, label: 'refresh' };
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

  if (parsed.kind === 'demo_mouse') {
    const res = typeof executor.demoMouse === 'function' ? await executor.demoMouse() : { ok: false };
    return {
      ok: Boolean(res?.ok),
      tool: 'demo_virtual_mouse',
      result: res,
      speech: res?.ok
        ? isAr
          ? 'ده الماوس بتاعي يا ريس! بيتحرك بنعومة من غير ما يلمس الماوس بتاعك.'
          : 'There you go Boss — that is my own animated virtual mouse moving independently.'
        : res?.error || 'Could not run mouse demo.',
    };
  }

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

  if (parsed.kind === 'window_action') {
    const res =
      typeof executor.windowAction === 'function'
        ? await executor.windowAction(parsed.action)
        : { ok: false, error: 'Window switching unavailable.' };
    const appTitle = res?.app || res?.title || '';
    return {
      ok: Boolean(res?.ok),
      tool: 'focus_window',
      result: res,
      speech: res?.ok
        ? isAr
          ? appTitle
            ? `نقلت على ${appTitle}.`
            : 'بدلت النافذة.'
          : appTitle
            ? `Switched to ${appTitle}.`
            : 'Switched window.'
        : res?.error || 'Could not switch window.',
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
