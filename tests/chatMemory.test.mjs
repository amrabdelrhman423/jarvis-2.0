import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createChatMemoryStore } from '../electron/agent/chatMemory.mjs';

test('chatMemory persists sessions, switches history, and reuses empty new chat', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-mem-'));
  const filePath = path.join(tmpDir, 'chat-memory.json');

  try {
    const store = createChatMemoryStore(filePath);
    const first = store.getActiveSession();
    assert.equal(first.messages.length, 0);

    // Calling startNewSession while empty reuses the current session
    const reused = store.startNewSession();
    assert.equal(reused.id, first.id);

    store.appendMessage('user', 'Hello Jarvis, my name is Amr');
    store.appendMessage('assistant', 'Hello Amr! How can I help?');
    assert.equal(store.getActiveSession().title, 'Hello Jarvis, my name is Amr');

    // Now startNewSession archives the first chat and creates a fresh one
    const second = store.startNewSession();
    assert.notEqual(second.id, first.id);
    assert.equal(second.messages.length, 0);

    store.appendMessage('user', 'Second chat question');
    const sessions = store.listSessions();
    assert.equal(sessions.length, 2);

    // Reload from disk and verify persistence
    const reloaded = createChatMemoryStore(filePath);
    assert.equal(reloaded.getActiveSession().id, second.id);
    assert.equal(reloaded.getActiveSession().messages[0].text, 'Second chat question');

    const switched = reloaded.selectSession(first.id);
    assert.ok(switched);
    assert.equal(switched.messages.length, 2);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('chatMemory stores deduplicated long-term facts and builds prompt context', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-facts-'));
  const filePath = path.join(tmpDir, 'chat-memory.json');

  try {
    const store = createChatMemoryStore(filePath);
    const f1 = store.addFact('User prefers Egyptian Arabic replies', 'preference');
    const f2 = store.addFact('user prefers egyptian arabic replies', 'preference');
    assert.equal(f1.id, f2.id);
    assert.equal(store.listFacts().length, 1);

    store.appendMessage('user', 'What is my language preference?');
    store.appendMessage('assistant', 'Egyptian Arabic.');

    const ctx = store.buildMemoryContext({ maxMessages: 6 });
    assert.match(ctx, /Long-term memory/);
    assert.match(ctx, /Egyptian Arabic/);
    assert.match(ctx, /Recent conversation history/);
    assert.match(ctx, /What is my language preference\?/);

    const rm = store.removeFact('egyptian arabic');
    assert.equal(rm.removed, true);
    assert.equal(store.listFacts().length, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
