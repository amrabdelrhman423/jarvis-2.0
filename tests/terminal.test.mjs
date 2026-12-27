import test from 'node:test';
import assert from 'node:assert/strict';
import { capOutput, rewriteNpmForPowerShell, runCommand } from '../electron/agent/terminal.mjs';

test('rewriteNpmForPowerShell wraps npm and npx with cmd /c', () => {
  assert.equal(rewriteNpmForPowerShell('npm test'), 'cmd /c npm test');
  assert.equal(rewriteNpmForPowerShell('npx tsc --noEmit'), 'cmd /c npx tsc --noEmit');
  assert.equal(rewriteNpmForPowerShell('git status'), 'git status');
});

test('capOutput truncates outputs larger than maxBytes while preserving head and tail', () => {
  const big = 'A'.repeat(15000) + 'MIDDLE' + 'Z'.repeat(15000);
  const capped = capOutput(big, 20 * 1024);
  assert.match(capped, /truncated \d+ bytes/);
  assert.ok(capped.startsWith('AAAA'));
  assert.ok(capped.endsWith('ZZZZ'));
});

test('runCommand executes node snippet and kills long-running processes on timeout', async () => {
  const testShell = process.platform === 'win32' ? 'cmd' : 'sh';
  const okRes = await runCommand({
    command: 'node -e "console.log(42)"',
    shell: testShell,
    timeoutSec: 10,
  });
  assert.equal(okRes.exitCode, 0);
  assert.equal(okRes.timedOut, false);
  assert.equal(okRes.stdout.trim(), '42');

  const slowRes = await runCommand({
    command: 'node -e "setTimeout(() => {}, 10000)"',
    shell: testShell,
    timeoutSec: 1,
  });
  assert.equal(slowRes.timedOut, true);
});
