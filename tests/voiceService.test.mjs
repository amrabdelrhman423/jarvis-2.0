import test from 'node:test';
import assert from 'node:assert/strict';
import { detectTextLanguage, orderAudioInputs, selectBestVoice } from '../src/services/voiceService.js';

test('orderAudioInputs prioritizes preferred device, default, built-in mic array, then Bluetooth headsets', () => {
  const devices = [
    { kind: 'audiooutput', deviceId: 'out-1', label: 'Speakers' },
    { kind: 'audioinput', deviceId: 'bt-1', label: 'Headset (Redmi Buds 6 Play) (Bluetooth)' },
    { kind: 'audioinput', deviceId: 'comm', label: 'Communications - Headset (Redmi Buds 6 Play) (Bluetooth)' },
    { kind: 'audioinput', deviceId: 'arr-1', label: 'Microphone Array (Intel Smart Sound Technology)' },
    { kind: 'audioinput', deviceId: 'default', label: 'Default - Headset (Redmi Buds 6 Play)' },
    { kind: 'audioinput', deviceId: 'bt-1', label: 'Duplicate BT' },
  ];

  const autoOrder = orderAudioInputs(devices, '');
  assert.deepEqual(
    autoOrder.map((d) => d.deviceId),
    ['default', 'arr-1', 'bt-1', 'comm'],
  );

  const preferredOrder = orderAudioInputs(devices, 'bt-1');
  assert.deepEqual(
    preferredOrder.map((d) => d.deviceId),
    ['bt-1', 'default', 'arr-1', 'comm'],
  );
});

test('detectTextLanguage and selectBestVoice handle Arabic, English, and overrides', () => {
  assert.equal(detectTextLanguage('أهلا يا جارفيس'), 'ar');
  assert.equal(detectTextLanguage('Hello Jarvis'), 'en');
  assert.equal(detectTextLanguage('CPU is 20%'), 'en');

  const voices = [
    { name: 'Samantha', lang: 'en-US' },
    { name: 'Daniel', lang: 'en-GB' },
    { name: 'Maged', lang: 'ar-SA' },
    { name: 'Zayd', lang: 'ar-EG' },
  ];

  assert.equal(selectBestVoice(voices, 'تمام يا فندم، كله شغال.', 'auto')?.name, 'Maged');
  assert.equal(selectBestVoice(voices, 'All systems are nominal.', 'auto')?.name, 'Daniel');
  assert.equal(selectBestVoice(voices, 'All systems are nominal.', 'ar')?.name, 'Maged');
  assert.equal(selectBestVoice(voices, 'أهلا يا جارفيس', 'en')?.name, 'Daniel');
});
