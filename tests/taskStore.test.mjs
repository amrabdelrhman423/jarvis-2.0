import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createTaskStore } from '../server/taskStore.mjs';

test('taskStore supports add, toggle, delete, persistence, and corrupt JSON recovery', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-tasks-'));
  const filePath = path.join(tmpDir, 'tasks.json');

  try {
    const store = createTaskStore(filePath);
    assert.deepEqual(store.listTasks(), []);

    const added = store.addTask({ title: 'Finish Flutter login screen', time: '16:00' });
    assert.equal(added.tasks.length, 1);
    assert.equal(added.task.done, false);

    // Reload from disk to verify persistence
    const reloaded = createTaskStore(filePath);
    assert.equal(reloaded.listTasks().length, 1);

    const toggled = reloaded.toggleTask(added.task.id);
    assert.equal(toggled.found, true);
    assert.equal(toggled.task.done, true);

    const deleted = reloaded.deleteTask(added.task.id);
    assert.equal(deleted.removed, true);
    assert.deepEqual(reloaded.listTasks(), []);

    // Corrupt JSON gracefully returns []
    fs.writeFileSync(filePath, '{bad json', 'utf8');
    assert.deepEqual(reloaded.listTasks(), []);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
