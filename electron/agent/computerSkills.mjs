import {
  focusWindow,
  getScreenSize,
  mouseClick,
  mouseMove,
  openApp,
  pressKey,
  typeText,
} from './computerUse.mjs';

export const COMPUTER_SKILLS = [
  {
    name: 'open_and_search_web',
    description:
      'Opens a website or searches Google, YouTube, GitHub, or Maps directly in the browser with animated virtual-mouse narration.',
    paramsHint: 'site ("google" | "youtube" | "github" | "maps" | "url"), queryOrUrl (string)',
  },
  {
    name: 'focus_and_switch_app',
    description:
      'Brings an already-open desktop window/app to the foreground by name or window title, or launches it if not open yet.',
    paramsHint: 'appName (string)',
  },
  {
    name: 'compose_text_in_app',
    description:
      'Opens or focuses a note/editor app (e.g. Notepad, Notes, VS Code), moves Jarvis cursor into the editing area, and writes text with animated cursor typing.',
    paramsHint: 'appName (optional string), text (string), pressEnter (optional boolean)',
  },
  {
    name: 'manage_window_layout',
    description:
      'Arranges or switches desktop windows and browser tabs ("maximize", "minimize", "snap_left", "snap_right", "switch_next", "new_tab", "close_tab").',
    paramsHint: 'layout ("maximize" | "minimize" | "snap_left" | "snap_right" | "switch_next" | "new_tab" | "close_tab")',
  },
  {
    name: 'demo_virtual_mouse',
    description:
      'Showcases Jarvis independent human-like virtual mouse gliding smoothly across the screen with live animated cursor text, without touching the user mouse.',
    paramsHint: 'none',
  },
];

export function listComputerSkills() {
  return COMPUTER_SKILLS.map((s) => ({ ...s }));
}

function buildSearchUrl(site = 'google', queryOrUrl = '') {
  const s = String(site || 'google').toLowerCase().trim();
  const q = String(queryOrUrl || '').trim();
  if (/^https?:\/\//i.test(q)) return q;
  if (s === 'url' && q) {
    return /^https?:\/\//i.test(q) ? q : `https://${q}`;
  }
  const encoded = encodeURIComponent(q);
  if (s === 'youtube') return q ? `https://www.youtube.com/results?search_query=${encoded}` : 'https://www.youtube.com';
  if (s === 'github') return q ? `https://github.com/search?q=${encoded}` : 'https://github.com';
  if (s === 'maps') return q ? `https://www.google.com/maps/search/${encoded}` : 'https://maps.google.com';
  return q ? `https://www.google.com/search?q=${encoded}` : 'https://www.google.com';
}

export async function runComputerSkill(skillName, args = {}, deps = {}) {
  const name = String(skillName || '').trim();
  const platform = deps.platform || process.platform;
  const onCursorEvent = typeof deps.onCursorEvent === 'function' ? deps.onCursorEvent : null;
  const exec = {
    openUrlFn: deps.openUrlFn,
    openApp: deps.openApp || openApp,
    focusWindow: deps.focusWindow || focusWindow,
    mouseMove: deps.mouseMove || mouseMove,
    mouseClick: deps.mouseClick || mouseClick,
    typeText: deps.typeText || typeText,
    pressKey: deps.pressKey || pressKey,
    getScreenSize: deps.getScreenSize || getScreenSize,
    wait: deps.wait || ((ms) => new Promise((r) => setTimeout(r, ms))),
  };

  if (name === 'demo_virtual_mouse') {
    const size = await exec.getScreenSize();
    const w = size?.width || 1440;
    const h = size?.height || 900;
    if (onCursorEvent) {
      onCursorEvent({ type: 'task_start', label: 'JARVIS · DEMO', text: 'Starting Jarvis virtual mouse…' });
    }
    await exec.mouseMove({
      x: Math.round(w * 0.25),
      y: Math.round(h * 0.34),
      human: true,
      targetDescription: 'top-left workspace',
      onCursorEvent,
    });
    await exec.wait(850);
    await exec.mouseMove({
      x: Math.round(w * 0.72),
      y: Math.round(h * 0.42),
      human: true,
      targetDescription: 'your mouse stays untouched!',
      onCursorEvent,
    });
    await exec.wait(950);
    await exec.mouseMove({
      x: Math.round(w * 0.5),
      y: Math.round(h * 0.62),
      human: true,
      targetDescription: 'ready for your goals ✓',
      onCursorEvent,
    });
    if (onCursorEvent) {
      onCursorEvent({ type: 'task_end', text: 'Virtual mouse ready ✓', holdMs: 3200 });
    }
    return { ok: true, skill: name, virtualMouse: true, message: 'Demonstrated Jarvis independent virtual mouse.' };
  }

  if (name === 'open_and_search_web') {
    const url = buildSearchUrl(args.site, args.queryOrUrl || args.query || args.url);
    if (onCursorEvent) {
      onCursorEvent({
        type: 'status',
        label: 'JARVIS · SKILL',
        text: `Opening ${args.site || 'web'}: ${String(args.queryOrUrl || args.query || url).slice(0, 36)}`,
        color: '#00e5ff',
      });
    }
    if (typeof exec.openUrlFn === 'function') {
      await exec.openUrlFn(url);
      return { ok: true, skill: name, url };
    }
    return { ok: false, skill: name, error: 'URL opener unavailable' };
  }

  if (name === 'focus_and_switch_app') {
    const targetApp = String(args.appName || args.app || '').trim();
    if (!targetApp) return { ok: false, skill: name, error: 'appName is required' };
    const focused = await exec.focusWindow(targetApp, { onCursorEvent });
    if (focused?.ok) {
      return { ok: true, skill: name, action: 'focused', ...focused };
    }
    const opened = await exec.openApp(targetApp, { onCursorEvent });
    return { ok: Boolean(opened?.ok), skill: name, action: 'launched', ...opened };
  }

  if (name === 'compose_text_in_app') {
    const appName = String(args.appName || (platform === 'darwin' ? 'Notes' : 'Notepad')).trim();
    const text = String(args.text ?? '');
    if (!text) return { ok: false, skill: name, error: 'text is required' };

    const focusRes = await exec.focusWindow(appName, { onCursorEvent });
    if (!focusRes?.ok) {
      await exec.openApp(appName, { onCursorEvent });
      await exec.wait(650);
    } else {
      await exec.wait(220);
    }

    const size = await exec.getScreenSize();
    await exec.mouseClick({
      x: Math.round((size?.width || 1440) * 0.5),
      y: Math.round((size?.height || 900) * 0.5),
      button: 'left',
      human: true,
      targetDescription: `${appName} editor`,
      onCursorEvent,
    });
    await exec.wait(150);

    const typed = await exec.typeText({
      text,
      pressEnter: Boolean(args.pressEnter),
      sensitive: Boolean(args.sensitive),
      onCursorEvent,
    });
    if (onCursorEvent && typed?.ok) {
      onCursorEvent({ type: 'done', text: `Composed in ${appName} ✓` });
    }
    return { ok: Boolean(typed?.ok), skill: name, appName, typed };
  }

  if (name === 'manage_window_layout') {
    const layout = String(args.layout || '').toLowerCase().trim();
    const isMac = platform === 'darwin';
    let key;
    let modifiers;
    if (layout === 'maximize') {
      key = isMac ? 'f' : 'up';
      modifiers = isMac ? ['cmd', 'ctrl'] : ['win'];
    } else if (layout === 'minimize') {
      key = isMac ? 'm' : 'down';
      modifiers = isMac ? ['cmd'] : ['win'];
    } else if (layout === 'snap_left') {
      key = 'left';
      modifiers = isMac ? ['ctrl', 'opt'] : ['win'];
    } else if (layout === 'snap_right') {
      key = 'right';
      modifiers = isMac ? ['ctrl', 'opt'] : ['win'];
    } else if (layout === 'switch_next') {
      key = 'tab';
      modifiers = isMac ? ['cmd'] : ['alt'];
    } else if (layout === 'new_tab') {
      key = 't';
      modifiers = isMac ? ['cmd'] : ['ctrl'];
    } else if (layout === 'close_tab') {
      key = 'w';
      modifiers = isMac ? ['cmd'] : ['ctrl'];
    } else {
      return { ok: false, skill: name, error: `Unknown layout: ${layout}` };
    }

    if (onCursorEvent) {
      onCursorEvent({
        type: 'status',
        label: 'JARVIS · WINDOW',
        text: `Layout: ${layout.replace('_', ' ')}`,
        color: '#00e5ff',
      });
    }
    const res = await exec.pressKey({ key, modifiers, onCursorEvent });
    return { ok: Boolean(res?.ok), skill: name, layout, ...res };
  }

  return { ok: false, skill: name, error: `Unknown computer skill: ${name}` };
}
