import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkspaceGuard, isSecretFile } from '../electron/agent/workspace.mjs';

test('workspaceGuard enforces allowed folders, blocks traversal and secret files', () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-ws-'));
  const allowedDir = path.join(tmpBase, 'allowed');
  const outsideDir = path.join(tmpBase, 'outside');
  fs.mkdirSync(allowedDir, { recursive: true });
  fs.mkdirSync(outsideDir, { recursive: true });

  const goodFile = path.join(allowedDir, 'index.js');
  const outsideFile = path.join(outsideDir, 'secret.txt');
  fs.writeFileSync(goodFile, 'console.log(1);', 'utf8');
  fs.writeFileSync(outsideFile, 'outside', 'utf8');

  const guard = createWorkspaceGuard({ roots: [allowedDir] });

  try {
    assert.equal(
      guard.resolveInside(goodFile).toLowerCase(),
      fs.realpathSync.native(goodFile).toLowerCase(),
    );

    assert.throws(() => guard.resolveInside(outsideFile), /outside allowed folders/i);
    assert.throws(() => guard.resolveInside(path.join(allowedDir, '..', 'outside', 'secret.txt')), /outside allowed folders/i);

    for (const secretName of ['.env', '.env.local', 'id_rsa', 'server.pem', 'private.key', 'google-credentials.json']) {
      assert.equal(isSecretFile(secretName), true, `Expected secret: ${secretName}`);
      assert.throws(() => guard.resolveInside(path.join(allowedDir, secretName)), /secret files is blocked/i);
    }

    // Junction/symlink escape test
    const linkDir = path.join(allowedDir, 'escape-link');
    let linked = false;
    try {
      fs.symlinkSync(outsideDir, linkDir, process.platform === 'win32' ? 'junction' : 'dir');
      linked = true;
    } catch (err) {
      if (err?.code !== 'EPERM') throw err;
    }
    if (linked) {
      try {
        assert.throws(() => guard.resolveInside(path.join(linkDir, 'secret.txt')), /outside allowed folders/i);
      } finally {
        if (fs.existsSync(linkDir)) {
          fs.rmSync(linkDir, { recursive: true, force: true });
        }
      }
    }
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});
