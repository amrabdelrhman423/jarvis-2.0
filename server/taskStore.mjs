import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export function createTaskStore(filePath) {
  function readAll() {
    try {
      if (!filePath || !fs.existsSync(filePath)) return [];
      const raw = fs.readFileSync(filePath, 'utf8');
      if (!raw.trim()) return [];
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed
        .filter((item) => item && typeof item === 'object' && typeof item.title === 'string')
        .map((item) => ({
          id: String(item.id || crypto.randomUUID()),
          title: item.title.trim(),
          time: typeof item.time === 'string' ? item.time.trim() : '',
          done: Boolean(item.done),
          createdAt: item.createdAt || new Date().toISOString(),
        }))
        .filter((item) => item.title.length > 0);
    } catch {
      return [];
    }
  }

  function writeAll(tasks) {
    if (!filePath) return;
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(tasks, null, 2), 'utf8');
  }

  return {
    filePath,

    listTasks() {
      return readAll();
    },

    addTask({ title, time = '' } = {}) {
      const cleanTitle = String(title || '').trim();
      if (!cleanTitle) {
        throw new Error('Task title is required');
      }
      const cleanTime = String(time || '').trim().slice(0, 16);
      const tasks = readAll();
      const entry = {
        id: crypto.randomUUID().slice(0, 8),
        title: cleanTitle.slice(0, 140),
        time: cleanTime,
        done: false,
        createdAt: new Date().toISOString(),
      };
      tasks.push(entry);
      writeAll(tasks);
      return { task: entry, tasks };
    },

    toggleTask(id, forceDone) {
      const targetId = String(id || '').trim();
      const tasks = readAll();
      const found = tasks.find((t) => t.id === targetId);
      if (!found) {
        return { found: false, tasks };
      }
      found.done = typeof forceDone === 'boolean' ? forceDone : !found.done;
      writeAll(tasks);
      return { found: true, task: found, tasks };
    },

    deleteTask(id) {
      const targetId = String(id || '').trim();
      const tasks = readAll();
      const next = tasks.filter((t) => t.id !== targetId);
      const removed = next.length !== tasks.length;
      if (removed) {
        writeAll(next);
      }
      return { removed, tasks: next };
    },
  };
}
