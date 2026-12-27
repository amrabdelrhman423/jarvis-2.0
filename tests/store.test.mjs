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

test('updateWorkspaceTelemetry detects real high alert and dismissAlert suppresses re-trigger', () => {
  const store = createJarvisStore();
  const diskAlert = {
    id: 'disk:c:\\',
    severity: 'high',
    title: 'Drive C:\\ is 86% full',
    detail: '46.3 GB free of 321.1 GB',
    metric: '86% FULL',
    sublabel: 'DRIVE C:\\ · 46.3 GB FREE',
    agentPrompt: 'Analyze C:\\ disk usage',
  };

  store.updateWorkspaceTelemetry({
    compute: { cpu: 24, mem: 62, gpu: 5, gpuTemp: 58, batteryPct: 100 },
    disks: [{ drive: 'C:\\', usedPct: 86, freeGB: 46.3, totalGB: 321.1 }],
    alerts: [diskAlert],
  });

  assert.equal(store.getState().activeAlert?.id, 'disk:c:\\');
  assert.equal(store.getState().pendingAction?.id, 'inspect-alert');

  store.activateRealAlert(diskAlert);
  assert.equal(store.getState().theme, 'alert');
  assert.equal(store.getState().scene, 'alert');
  assert.equal(store.getState().metric, '86% FULL');

  store.dismissAlert();
  assert.equal(store.getState().theme, 'normal');
  assert.equal(store.getState().activeAlert, null);
  assert.equal(store.getState().pendingAction, null);

  // Subsequent poll with same dismissed alert should NOT re-activate it
  store.updateWorkspaceTelemetry({ alerts: [diskAlert] });
  assert.equal(store.getState().activeAlert, null);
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
