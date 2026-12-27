import test from 'node:test';
import assert from 'node:assert/strict';
import { createJarvisStore } from '../src/store/jarvisStore.js';
import { createBriefingController } from '../src/services/briefingController.js';

test('briefing completes 5 live steps and activates real alert when present', async () => {
  const store = createJarvisStore({ voiceEnabled: false });
  store.updateWorkspaceTelemetry({
    compute: { cpu: 31, mem: 64, gpu: 8, gpuTemp: 60, batteryPct: 95, hostname: 'DEV-LAPTOP' },
    disks: [{ drive: 'C:\\', usedPct: 88, freeGB: 39, totalGB: 320 }],
    alerts: [
      {
        id: 'disk:c:\\',
        severity: 'high',
        title: 'Drive C:\\ is 88% full',
        detail: '39 GB free',
        metric: '88% FULL',
        sublabel: 'DRIVE C:\\ · 39 GB FREE',
        agentPrompt: 'Check C:\\',
      },
    ],
  });

  const visitedScenes = [];
  store.subscribe((s) => {
    if (visitedScenes.at(-1) !== s.scene) visitedScenes.push(s.scene);
  });

  const controller = createBriefingController({
    store,
    voice: null,
    sfx: null,
    waitFn: async () => {},
  });

  const finished = await controller.start();
  assert.equal(finished, true);
  assert.deepEqual(visitedScenes, ['orb', 'revenue', 'globe', 'servers', 'alert']);
  assert.equal(store.getState().theme, 'alert');
  assert.equal(store.getState().activeAlert?.id, 'disk:c:\\');
  assert.equal(store.getState().briefingRunning, false);
});

test('briefing cancellation prevents subsequent steps from mutating state', async () => {
  const store = createJarvisStore({ voiceEnabled: false });
  let stepCount = 0;
  let controller;

  controller = createBriefingController({
    store,
    voice: null,
    sfx: null,
    waitFn: async () => {
      stepCount += 1;
      if (stepCount === 2) {
        controller.cancel();
      }
    },
  });

  const finished = await controller.start();
  assert.equal(finished, false);
  assert.equal(stepCount, 2);
  assert.equal(store.getState().scene, 'revenue');
  assert.equal(store.getState().theme, 'normal');
  assert.equal(store.getState().briefingRunning, false);
});
