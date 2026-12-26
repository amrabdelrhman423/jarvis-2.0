import test from 'node:test';
import assert from 'node:assert/strict';
import { createJarvisStore } from '../src/store/jarvisStore.js';
import { createBriefingController } from '../src/services/briefingController.js';

test('briefing completes all 5 steps and ends in amber deploy alert state', async () => {
  const store = createJarvisStore({ voiceEnabled: false });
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
  assert.equal(store.getState().pendingAction?.id, 'rollback');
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
