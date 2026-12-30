import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildShortcutSignature,
  classifyGuiRisk,
  generateHumanPath,
  getJarvisCursorPos,
  mouseMove,
  normalizedToLogical,
  resetJarvisCursorPos,
  resolveAppName,
} from '../electron/agent/computerUse.mjs';
import { executeInstantCommand, parseInstantCommand } from '../electron/agent/instantCommands.mjs';
import { DEFAULT_AGENT_SETTINGS } from '../electron/configStore.mjs';
import { createDevTools } from '../electron/agent/tools.mjs';
import { createWorkspaceGuard, getDefaultRoot } from '../electron/agent/workspace.mjs';

test('normalizedToLogical maps 0..1000 coordinates and clamps out-of-range values', () => {
  assert.deepEqual(normalizedToLogical(0, 0, { width: 1440, height: 900 }), { x: 0, y: 0 });
  assert.deepEqual(normalizedToLogical(500, 500, { width: 1440, height: 900 }), { x: 720, y: 450 });
  assert.deepEqual(normalizedToLogical(1000, 1000, { width: 1440, height: 900 }), { x: 1439, y: 899 });
  assert.deepEqual(normalizedToLogical(-50, 1500, { width: 1440, height: 900 }), { x: 0, y: 899 });
});

test('resolveAppName handles English and Arabic app aliases', () => {
  assert.equal(resolveAppName('chrome'), 'Google Chrome');
  assert.equal(resolveAppName('VS Code'), 'Visual Studio Code');
  assert.equal(resolveAppName('سفاري'), 'Safari');
  assert.equal(resolveAppName('حاسبة'), 'Calculator');
  assert.equal(resolveAppName('الآلة الحاسبة'), 'Calculator');
  assert.equal(resolveAppName('الملاحظات'), 'Notes');
  assert.equal(resolveAppName('CustomApp'), 'CustomApp');
});

test('classifyGuiRisk enforces off, confirm, and drive guardrails including risky shortcuts', () => {
  assert.equal(classifyGuiRisk('observe_screen', {}, 'off').level, 'blocked');
  assert.equal(classifyGuiRisk('computer_click', { x: 10, y: 10 }, 'off').level, 'blocked');

  assert.equal(classifyGuiRisk('observe_screen', {}, 'confirm').level, 'safe');
  assert.equal(classifyGuiRisk('list_open_windows', {}, 'confirm').level, 'safe');
  assert.equal(classifyGuiRisk('computer_click', { x: 500, y: 500 }, 'confirm').level, 'approve');
  assert.equal(classifyGuiRisk('open_app', { appName: 'Safari' }, 'confirm').level, 'approve');

  assert.equal(classifyGuiRisk('computer_click', { x: 500, y: 500 }, 'drive').level, 'safe');
  assert.equal(classifyGuiRisk('computer_type', { text: 'hello' }, 'drive').level, 'safe');
  assert.equal(classifyGuiRisk('computer_type', { text: 'secret', sensitive: true }, 'drive').level, 'approve');

  // Irreversible/risky shortcuts MUST still require approval in Drive Mode
  assert.equal(buildShortcutSignature('Q', ['command']), 'cmd+q');
  assert.equal(classifyGuiRisk('computer_press_key', { key: 'q', modifiers: ['cmd'] }, 'drive').level, 'approve');
  assert.equal(classifyGuiRisk('computer_press_key', { key: 'backspace', modifiers: ['cmd', 'shift'] }, 'drive').level, 'approve');
  assert.equal(classifyGuiRisk('computer_press_key', { key: 'enter', modifiers: ['cmd'] }, 'drive').level, 'approve');
  assert.equal(classifyGuiRisk('computer_press_key', { key: 't', modifiers: ['cmd'] }, 'drive').level, 'safe');
});

test('parseInstantCommand handles English & Arabic instant commands and rejects multi-step prompts', () => {
  assert.equal(parseInstantCommand('stop')?.kind, 'stop');
  assert.equal(parseInstantCommand('وقف')?.kind, 'stop');

  assert.equal(parseInstantCommand('scroll down')?.deltaY, -6);
  assert.equal(parseInstantCommand('انزل تحت')?.deltaY, -6);
  assert.equal(parseInstantCommand('اطلع فوق')?.deltaY, 6);

  assert.equal(parseInstantCommand('next tab')?.key, 'tab');
  assert.equal(parseInstantCommand('التاب الجاي')?.key, 'tab');
  assert.deepEqual(parseInstantCommand('new tab')?.modifiers, ['cmd']);

  assert.equal(parseInstantCommand('volume up')?.action, 'up');
  assert.equal(parseInstantCommand('علي الصوت')?.action, 'up');
  assert.equal(parseInstantCommand('اكتم الصوت')?.action, 'mute');

  assert.equal(parseInstantCommand('open Safari')?.app, 'Safari');
  assert.equal(parseInstantCommand('افتح سفاري')?.app, 'Safari');
  assert.equal(parseInstantCommand('افتح حاسبة')?.app, 'Calculator');

  assert.equal(parseInstantCommand('type hello world')?.text, 'hello world');
  assert.equal(parseInstantCommand('اكتب سلام عليكم')?.text, 'سلام عليكم');

  const scrollCmd = parseInstantCommand('scroll down');
  assert.equal(parseInstantCommand('again', scrollCmd)?.deltaY, -6);
  assert.equal(parseInstantCommand('تاني', scrollCmd)?.deltaY, -6);
  assert.equal(parseInstantCommand('again', null), null);

  // Multi-step prompts must fall through to Gemini
  assert.equal(parseInstantCommand('open Safari and search for weather'), null);
  assert.equal(parseInstantCommand('افتح سفاري وابحث عن الطقس'), null);
});

test('executeInstantCommand invokes matching executor and returns bilingual speech', async () => {
  const called = [];
  const res = await executeInstantCommand(parseInstantCommand('افتح سفاري'), {
    openApp: async (app) => {
      called.push(app);
      return { ok: true, app };
    },
  });
  assert.equal(res.ok, true);
  assert.deepEqual(called, ['Safari']);
  assert.match(res.speech, /Safari/);
});

test('DEFAULT_AGENT_SETTINGS defaults to drive mode and observe_screen enforces screenshot cap', async () => {
  assert.equal(DEFAULT_AGENT_SETTINGS.computerUseMode, 'drive');

  let count = 0;
  let prepareCalls = 0;
  const tools = createDevTools({
    workspace: createWorkspaceGuard({ roots: [getDefaultRoot()] }),
    getComputerUseMode: () => 'drive',
    prepareForGuiAction: async () => {
      prepareCalls += 1;
    },
    getScreenshotCount: () => count,
    incScreenshotCount: () => {
      count += 1;
      return count;
    },
    maxScreenshotsPerTurn: 2,
  });

  const observe = tools.find((t) => t.name === 'observe_screen');
  assert.ok(observe, 'Expected observe_screen tool');

  // At limit, observe_screen must stop cleanly without capturing or hiding
  count = 2;
  const capped = await observe.execute({});
  assert.equal(capped.ok, false);
  assert.equal(capped.status, 'limit');
  assert.equal(prepareCalls, 0);
});

test('generateHumanPath creates a smooth curved minimum-jerk trajectory and humanMouse defaults on', () => {
  assert.equal(DEFAULT_AGENT_SETTINGS.humanMouse, true);

  // Tiny hop returns a single endpoint step
  const tiny = generateHumanPath({ x: 100, y: 100 }, { x: 101, y: 101 });
  assert.equal(tiny.length, 1);
  assert.equal(tiny[0].x, 101);
  assert.equal(tiny[0].y, 101);

  // Horizontal glide should curve smoothly off the straight line and peak speed near the middle
  const path = generateHumanPath({ x: 100, y: 300 }, { x: 700, y: 300 }, { seed: 42 });
  assert.ok(path.length >= 12 && path.length <= 42);
  assert.equal(path[path.length - 1].x, 700);
  assert.equal(path[path.length - 1].y, 300);

  const maxArcOffset = Math.max(...path.map((p) => Math.abs(p.y - 300)));
  assert.ok(maxArcOffset > 4, `Expected natural curved arc, got max offset ${maxArcOffset}`);

  const midIdx = Math.floor(path.length / 2);
  const startStep = Math.hypot(path[1].x - path[0].x, path[1].y - path[0].y);
  const midStep = Math.hypot(path[midIdx].x - path[midIdx - 1].x, path[midIdx].y - path[midIdx - 1].y);
  assert.ok(midStep > startStep, 'Expected faster speed in the middle (minimum-jerk easing)');
});

test('virtual Jarvis mouse emits animated glide events without moving the real cursor', async () => {
  resetJarvisCursorPos({ x: 100, y: 100 });
  const events = [];
  const res = await mouseMove({
    x: 420,
    y: 260,
    human: true,
    onCursorEvent: (ev) => events.push(ev),
  });
  assert.equal(res.ok, true);
  assert.equal(res.virtualMouse, true);
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'glide');
  assert.ok(Array.isArray(events[0].points) && events[0].points.length >= 12);
  assert.deepEqual(getJarvisCursorPos(), { x: 420, y: 260 });
});
