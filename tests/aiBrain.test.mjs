import test from 'node:test';
import assert from 'node:assert/strict';
import { parseJarvisResponse, runBuiltinEngine } from '../src/services/aiBrain.js';
import { createJarvisStore } from '../src/store/jarvisStore.js';

test('parseJarvisResponse parses raw JSON, fenced JSON, invalid scene, and plain text', () => {
  const raw = parseJarvisResponse('{"speech":"Revenue looks strong.","scene":"revenue","theme":"normal","highlightMetric":"₹4,82,310"}');
  assert.equal(raw.scene, 'revenue');
  assert.equal(raw.theme, 'normal');
  assert.equal(raw.highlightMetric, '₹4,82,310');

  const fenced = parseJarvisResponse('```json\n{"speech":"Deploy failed!","scene":"alert","theme":"alert","suggestedAction":"Roll back"}\n```');
  assert.equal(fenced.scene, 'alert');
  assert.equal(fenced.theme, 'alert');
  assert.equal(fenced.suggestedAction, 'Roll back');

  const badScene = parseJarvisResponse('{"speech":"Hello","scene":"laser_beam","theme":"purple"}');
  assert.equal(badScene.scene, 'orb');
  assert.equal(badScene.theme, 'normal');

  const plain = parseJarvisResponse('Everything is operating smoothly.');
  assert.equal(plain.scene, 'orb');
  assert.equal(plain.speech, 'Everything is operating smoothly.');
});

test('runBuiltinEngine matches intents and respects pending rollback alert', () => {
  const store = createJarvisStore();
  const baseState = store.getState();

  assert.equal(runBuiltinEngine('give me an update', baseState).command, 'briefing');
  assert.equal(runBuiltinEngine('how is revenue today', baseState).scene, 'revenue');
  assert.equal(runBuiltinEngine('show me visitors on the globe', baseState).scene, 'globe');
  assert.equal(runBuiltinEngine('check server latency and CPU', baseState).scene, 'servers');
  assert.equal(runBuiltinEngine('what is on my schedule today', baseState).scene, 'orb');
  assert.equal(runBuiltinEngine('go to standby', baseState).command, 'standby');

  const alertReply = runBuiltinEngine('simulate a deploy failure', baseState);
  assert.equal(alertReply.scene, 'alert');
  assert.equal(alertReply.command, 'triggerAlert');

  store.triggerDeployFailure();
  const rollbackReply = runBuiltinEngine('yes roll it back', store.getState());
  assert.equal(rollbackReply.command, 'rollback');
  assert.equal(rollbackReply.scene, 'servers');
});
