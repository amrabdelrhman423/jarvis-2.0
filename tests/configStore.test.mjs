import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadDesktopAiConfig, saveDesktopAiConfig } from '../electron/configStore.mjs';

test('desktop configStore encrypts secret keys on disk and round-trips cleanly', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-cfg-'));
  const filePath = path.join(tmpDir, 'ai-config.json');

  const encrypt = (text) => Buffer.from(`enc:${text}`, 'utf8').toString('base64');
  const decrypt = (b64) => {
    const raw = Buffer.from(b64, 'base64').toString('utf8');
    if (!raw.startsWith('enc:')) throw new Error('Invalid cipher');
    return raw.slice(4);
  };

  try {
    assert.deepEqual(loadDesktopAiConfig(filePath, decrypt), {});

    saveDesktopAiConfig(
      filePath,
      {
        provider: 'groq',
        geminiKey: 'AIzaSecret123',
        groqKey: 'gsk_Secret456',
        ollamaUrl: 'http://localhost:11434',
        ollamaModel: 'qwen2.5:7b',
      },
      encrypt,
    );

    const diskRaw = fs.readFileSync(filePath, 'utf8');
    assert.equal(diskRaw.includes('AIzaSecret123'), false);
    assert.equal(diskRaw.includes('gsk_Secret456'), false);
    const diskJson = JSON.parse(diskRaw);
    assert.equal(diskJson.provider, 'groq');
    assert.equal(diskJson.ollamaUrl, 'http://localhost:11434');
    assert.equal(diskJson.geminiKey.encrypted, true);
    assert.equal(diskJson.groqKey.encrypted, true);

    const loaded = loadDesktopAiConfig(filePath, decrypt);
    assert.deepEqual(loaded, {
      provider: 'groq',
      geminiKey: 'AIzaSecret123',
      groqKey: 'gsk_Secret456',
      ollamaUrl: 'http://localhost:11434',
      ollamaModel: 'qwen2.5:7b',
    });

    // Corrupt JSON gracefully returns empty object
    fs.writeFileSync(filePath, '{not valid json', 'utf8');
    assert.deepEqual(loadDesktopAiConfig(filePath, decrypt), {});
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
