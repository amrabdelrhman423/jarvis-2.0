import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildShortcutSignature,
  classifyGuiRisk,
  formatActionLabel,
  generateHumanPath,
  getActiveWindow,
  getJarvisCursorPos,
  listOpenWindows,
  mouseMove,
  normalizedToLogical,
  observeDesktop,
  resetJarvisCursorPos,
  resetLastObservedHash,
  resolveAppName,
  resolveWindowsAppTarget,
} from '../electron/agent/computerUse.mjs';
import { mapKeyToWinVk, shutdownWinInputHelper } from '../electron/agent/winInputHelper.mjs';
import { listComputerSkills, runComputerSkill } from '../electron/agent/computerSkills.mjs';
import { executeInstantCommand, parseInstantCommand } from '../electron/agent/instantCommands.mjs';
import { DEFAULT_AGENT_SETTINGS } from '../electron/configStore.mjs';
import { createDevTools, pruneOlderScreenshots } from '../electron/agent/tools.mjs';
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
  assert.deepEqual(parseInstantCommand('new tab', null, 'darwin')?.modifiers, ['cmd']);
  assert.deepEqual(parseInstantCommand('new tab', null, 'win32')?.modifiers, ['ctrl']);
  assert.deepEqual(parseInstantCommand('go back', null, 'win32'), {
    kind: 'press_key',
    key: 'left',
    modifiers: ['alt'],
    isAr: false,
    label: 'back',
  });
  assert.equal(parseInstantCommand('test your mouse')?.kind, 'demo_mouse');
  assert.equal(parseInstantCommand('جرب الماوس')?.kind, 'demo_mouse');
  assert.deepEqual(parseInstantCommand('enable camera gestures'), { kind: 'camera_gestures', enabled: true, isAr: false });
  assert.deepEqual(parseInstantCommand('اقفل الكاميرا'), { kind: 'camera_gestures', enabled: false, isAr: true });
  assert.equal(parseInstantCommand('next window')?.action, 'next_window');
  assert.equal(parseInstantCommand('previous window')?.action, 'prev_window');
  assert.equal(parseInstantCommand('الشاشة اللي بعدها')?.action, 'next_window');
  assert.equal(parseInstantCommand('النافذة السابقة')?.action, 'prev_window');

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

test('Windows targets, key mapping, and formatted action labels resolve cleanly', () => {
  assert.equal(resolveWindowsAppTarget('chrome'), 'chrome');
  assert.equal(resolveWindowsAppTarget('المفكرة'), 'notepad.exe');
  assert.equal(resolveWindowsAppTarget('حاسبة'), 'calc.exe');
  assert.equal(resolveWindowsAppTarget('الإعدادات'), 'ms-settings:');

  assert.deepEqual(mapKeyToWinVk('t', ['ctrl']), { mods: [0x11], vk: 84 });
  assert.deepEqual(mapKeyToWinVk('left', ['alt']), { mods: [0x12], vk: 0x25 });
  assert.deepEqual(mapKeyToWinVk('f5', []), { mods: [], vk: 0x74 });

  assert.deepEqual(formatActionLabel('click', 'Search bar'), {
    tag: 'JARVIS · CLICK',
    text: 'Search bar',
  });
});

test('computerSkills lists skills and runs demo_virtual_mouse, compose_text_in_app, and manage_window_layout with animated cursor events', async () => {
  const skills = listComputerSkills();
  assert.ok(skills.length >= 5);

  const cursorEvents = [];
  const demoRes = await runComputerSkill('demo_virtual_mouse', {}, {
    getScreenSize: async () => ({ width: 1000, height: 800 }),
    wait: async () => {},
    onCursorEvent: (ev) => cursorEvents.push(ev),
  });
  assert.equal(demoRes.ok, true);
  assert.ok(cursorEvents.some((e) => e.type === 'task_start'));
  assert.ok(cursorEvents.filter((e) => e.type === 'glide').length === 3);
  assert.ok(cursorEvents.some((e) => e.type === 'task_end' && /ready/i.test(e.text)));

  const calls = [];
  const composeRes = await runComputerSkill(
    'compose_text_in_app',
    { appName: 'Notepad', text: 'Hello Boss', pressEnter: true },
    {
      platform: 'win32',
      getScreenSize: async () => ({ width: 1920, height: 1080 }),
      wait: async () => {},
      focusWindow: async (q) => {
        calls.push(['focus', q]);
        return { ok: true };
      },
      mouseClick: async (opts) => {
        calls.push(['click', opts.targetDescription]);
        return { ok: true };
      },
      typeText: async (opts) => {
        calls.push(['type', opts.text, opts.pressEnter]);
        return { ok: true };
      },
      onCursorEvent: (ev) => cursorEvents.push(ev),
    },
  );
  assert.equal(composeRes.ok, true);
  assert.deepEqual(calls, [
    ['focus', 'Notepad'],
    ['click', 'Notepad editor'],
    ['type', 'Hello Boss', true],
  ]);

  const layoutCalls = [];
  const layoutRes = await runComputerSkill(
    'manage_window_layout',
    { layout: 'snap_left' },
    {
      platform: 'win32',
      pressKey: async (opts) => {
        layoutCalls.push(opts);
        return { ok: true };
      },
    },
  );
  assert.equal(layoutRes.ok, true);
  assert.deepEqual(layoutCalls[0], { key: 'left', modifiers: ['win'], onCursorEvent: null });
});

test('pruneOlderScreenshots strips stale inline images and computer_act_sequence enforces safety & burst steps', async () => {
  const contents = [
    {
      role: 'user',
      parts: [
        { text: 'old screenshot' },
        { inlineData: { mimeType: 'image/jpeg', data: 'OLD_BASE64_DATA' } },
      ],
    },
    { role: 'model', parts: [{ text: 'clicked search' }] },
  ];
  const pruned = pruneOlderScreenshots(contents);
  assert.equal(pruned, 1);
  assert.equal(contents[0].parts[1].inlineData, undefined);
  assert.match(contents[0].parts[1].text, /omitted/i);

  const cursorEvents = [];
  const tools = createDevTools({
    workspace: createWorkspaceGuard({ roots: [getDefaultRoot()] }),
    getComputerUseMode: () => 'drive',
    onCursorEvent: (ev) => cursorEvents.push(ev),
  });
  const seqTool = tools.find((t) => t.name === 'computer_act_sequence');
  assert.ok(seqTool, 'Expected computer_act_sequence tool');

  // Safe burst in Drive Mode needs no confirmation
  assert.equal(
    seqTool.requireConfirmation({ steps: [{ action: 'move', x: 500, y: 500 }, { action: 'wait', seconds: 0.1 }] }),
    false,
  );
  // Sensitive typing or risky shortcut inside a burst MUST trigger confirmation
  assert.equal(
    seqTool.requireConfirmation({ steps: [{ action: 'type', text: 'p@ss', sensitive: true }] }),
    true,
  );
  assert.equal(
    seqTool.requireConfirmation({ steps: [{ action: 'press_key', key: 'f4', modifiers: ['alt'] }] }),
    true,
  );

  // Execute a real non-destructive move + wait burst without observing
  const burstRes = await seqTool.execute({
    steps: [
      { action: 'move', x: 400, y: 400, targetDescription: 'test target' },
      { action: 'wait', seconds: 0.1, targetDescription: 'brief pause' },
    ],
    observeAfter: false,
  });
  assert.equal(burstRes.ok, true);
  assert.equal(burstRes.completedSteps, 2);
  assert.ok(cursorEvents.some((e) => e.type === 'glide' && /Step 1\/2/.test(e.text)));
});

if (process.platform === 'win32') {
  test('winInputHelper single-call observeDesktop captures grid screenshot, hash, and windows cleanly', async () => {
    try {
      resetLastObservedHash();
      const res = await listOpenWindows();
      assert.equal(res.ok, true);
      assert.ok(Array.isArray(res.windows));
      const active = await getActiveWindow();
      assert.equal(typeof active.ok, 'boolean');

      const obs1 = await observeDesktop({ maxWidth: 960, quality: 62, drawGrid: true });
      assert.equal(obs1.ok, true);
      assert.equal(obs1.hasGrid, true);
      assert.ok(obs1.base64.length > 1000);
      assert.ok(obs1.screenHash.length === 16);
      assert.equal(obs1.screenChanged, true);
    } finally {
      shutdownWinInputHelper();
    }
  });
}
