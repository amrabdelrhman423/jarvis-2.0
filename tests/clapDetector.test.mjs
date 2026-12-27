import test from 'node:test';
import assert from 'node:assert/strict';
import { createClapClassifier, pickBackgroundMic } from '../src/services/clapDetector.js';

test('pickBackgroundMic chooses built-in non-Bluetooth microphone over Bluetooth headsets', () => {
  const devices = [
    { kind: 'audioinput', deviceId: 'default', label: 'Default - Headset (Redmi Buds 6 Play)' },
    { kind: 'audioinput', deviceId: 'comm', label: 'Communications - Headset (Redmi Buds 6 Play)' },
    { kind: 'audioinput', deviceId: 'bt-1', label: 'Headset (Redmi Buds 6 Play) (Bluetooth)' },
    { kind: 'audioinput', deviceId: 'arr-1', label: 'Microphone Array (Intel Smart Sound Technology)' },
  ];
  assert.equal(pickBackgroundMic(devices), 'arr-1');

  const onlyBt = [
    { kind: 'audioinput', deviceId: 'bt-1', label: 'Headset (Redmi Buds 6 Play) (Bluetooth)' },
  ];
  assert.equal(pickBackgroundMic(onlyBt), '');
});

test('createClapClassifier detects double-clap, ignores single claps and low-freq thumps, and enforces cooldown', () => {
  let singleCount = 0;
  let doubleCount = 0;

  const clf = createClapClassifier({
    sensitivity: 'medium',
    onClap: () => {
      singleCount += 1;
    },
    onDoubleClap: () => {
      doubleCount += 1;
    },
  });

  // Warm ambient floor
  for (let t = 0; t < 300; t += 25) {
    assert.equal(clf.processFrame({ rms: 0.015, highRatio: 0.5, now: t }), 'none');
  }

  // Low-frequency desk thump (high rms, low spectral ratio) must be ignored
  assert.equal(clf.processFrame({ rms: 0.35, highRatio: 0.25, now: 350 }), 'none');
  assert.equal(singleCount, 0);

  // Single clap at t=500 -> quiet until t=1500 (expires double window)
  assert.equal(clf.processFrame({ rms: 0.32, highRatio: 1.4, now: 500 }), 'clap');
  for (let t = 525; t <= 1500; t += 25) {
    assert.equal(clf.processFrame({ rms: 0.015, highRatio: 0.5, now: t }), 'none');
  }
  assert.equal(doubleCount, 0);

  // Valid double clap: t=1600 and t=1920 (gap = 320 ms)
  assert.equal(clf.processFrame({ rms: 0.34, highRatio: 1.5, now: 1600 }), 'clap');
  // Ringing echo inside 130 ms lockout should be ignored
  assert.equal(clf.processFrame({ rms: 0.28, highRatio: 1.5, now: 1650 }), 'none');
  // Quiet trough before second clap
  assert.equal(clf.processFrame({ rms: 0.02, highRatio: 0.5, now: 1850 }), 'none');
  // Second clap triggers double!
  assert.equal(clf.processFrame({ rms: 0.36, highRatio: 1.6, now: 1920 }), 'double');
  assert.equal(doubleCount, 1);

  // During 2200 ms cooldown, further claps are ignored
  assert.equal(clf.processFrame({ rms: 0.02, highRatio: 0.5, now: 2200 }), 'none');
  assert.equal(clf.processFrame({ rms: 0.4, highRatio: 1.6, now: 2300 }), 'none');
  assert.equal(clf.processFrame({ rms: 0.02, highRatio: 0.5, now: 2500 }), 'none');
  assert.equal(clf.processFrame({ rms: 0.4, highRatio: 1.6, now: 2600 }), 'none');
  assert.equal(doubleCount, 1);
});
