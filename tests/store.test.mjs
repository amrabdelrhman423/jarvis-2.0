import test from 'node:test';
import assert from 'node:assert/strict';
import { createJarvisStore } from '../src/store/jarvisStore.js';

test('store initializes in standby and transitions cleanly to active and back', () => {
  const store = createJarvisStore();
  let calls = 0;
  const unsub = store.subscribe(() => { calls += 1; });

  assert.equal(store.getState().mode, 'standby');
  assert.equal(store.getState().theme, 'normal');

  store.wake();
  assert.equal(store.getState().mode, 'active');
  assert.ok(calls >= 1);

  store.standby();
  assert.equal(store.getState().mode, 'standby');
  assert.equal(store.getState().scene, 'orb');

  unsub();
  const prevCalls = calls;
  store.wake();
  assert.equal(calls, prevCalls);
});

test('triggerDeployFailure sets amber theme, marks deploy-worker failed, and sets pending rollback', () => {
  const store = createJarvisStore();
  store.triggerDeployFailure();
  const st = store.getState();

  assert.equal(st.mode, 'active');
  assert.equal(st.scene, 'alert');
  assert.equal(st.theme, 'alert');
  assert.equal(st.metric, 'FAILED');
  assert.equal(st.pendingAction?.id, 'rollback');
  const worker = st.telemetry.services.find((s) => s.name === 'deploy-worker');
  assert.equal(worker.status, 'failed');
  assert.equal(st.telemetry.logs.at(-1).level, 'alert');
});

test('executeRollback restores emerald theme, online service, and clears pending action', () => {
  const store = createJarvisStore();
  store.triggerDeployFailure();
  store.executeRollback();
  const st = store.getState();

  assert.equal(st.theme, 'normal');
  assert.equal(st.scene, 'servers');
  assert.equal(st.pendingAction, null);
  const worker = st.telemetry.services.find((s) => s.name === 'deploy-worker');
  assert.equal(worker.status, 'online');
  assert.equal(st.telemetry.logs.at(-1).tag, 'ROLLBACK');
});

test('addLog caps ring buffer at 40 entries', () => {
  const store = createJarvisStore();
  for (let i = 0; i < 60; i++) {
    store.addLog('TEST', `entry ${i}`, 'info');
  }
  const logs = store.getState().telemetry.logs;
  assert.equal(logs.length, 40);
  assert.equal(logs.at(-1).message, 'entry 59');
});
