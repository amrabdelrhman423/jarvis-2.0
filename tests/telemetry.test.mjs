import test from 'node:test';
import assert from 'node:assert/strict';
import {
  aggregateProcesses,
  evaluateAlerts,
  parseDrivesData,
  parseGitPorcelain,
  parseListeningPorts,
  parseNvidiaSmiOutput,
} from '../server/telemetry.mjs';

test('parseNvidiaSmiOutput parses GPU metrics cleanly', () => {
  const gpu = parseNvidiaSmiOutput('NVIDIA GeForce RTX 3050 Laptop GPU, 14, 512, 4096, 61\n');
  assert.deepEqual(gpu, {
    name: 'NVIDIA GeForce RTX 3050 Laptop GPU',
    utilPct: 14,
    vramUsedMB: 512,
    vramTotalMB: 4096,
    tempC: 61,
  });
  assert.equal(parseNvidiaSmiOutput(''), null);
});

test('parseDrivesData, aggregateProcesses, parseListeningPorts, and parseGitPorcelain work accurately', () => {
  const drives = parseDrivesData([
    { Drive: 'C:\\', TotalGB: 321.1, FreeGB: 46.3, UsedPct: 86 },
    { Drive: 'D:\\', TotalGB: 146.5, FreeGB: 99.6, UsedPct: 32 },
  ]);
  assert.equal(drives.length, 2);
  assert.equal(drives[0].usedPct, 86);

  const procs = aggregateProcesses([
    { Name: 'chrome', MemMB: 300, CpuSec: 10 },
    { Name: 'chrome', MemMB: 250, CpuSec: 5 },
    { Name: 'Code', MemMB: 400, CpuSec: 8 },
  ]);
  assert.equal(procs[0].name, 'chrome');
  assert.equal(procs[0].memMB, 550);
  assert.equal(procs[0].count, 2);

  const ports = parseListeningPorts([
    { Port: 135, Pid: 100, ProcessName: 'svchost' },
    { Port: 8080, Pid: 200, ProcessName: 'node' },
    { Port: 11434, Pid: 300, ProcessName: 'ollama' },
    { Port: 8080, Pid: 200, ProcessName: 'node' },
  ]);
  assert.deepEqual(
    ports.map((p) => p.port),
    [8080, 11434],
  );

  const git = parseGitPorcelain('## main...origin/main\n M src/main.js\n?? new.txt\n');
  assert.deepEqual(git, { branch: 'main', dirtyCount: 2 });
});

test('evaluateAlerts flags high disk, RAM, GPU temp, dirty repos, and offline internet', () => {
  const alerts = evaluateAlerts({
    compute: { cpu: 92, mem: 88, memUsedGB: 14, memTotalGB: 16, gpuTemp: 84, gpuName: 'RTX 3050' },
    disks: [{ drive: 'C:\\', usedPct: 86, freeGB: 46.3, totalGB: 321.1 }],
    gitRepos: [{ name: 'jarvis-2.0', path: 'D:\\jarvis-2.0', dirtyCount: 3 }],
    services: [{ name: 'internet', status: 'failed' }],
  });
  const ids = alerts.map((a) => a.id);
  assert.ok(ids.includes('disk:c:\\'));
  assert.ok(ids.includes('compute:mem'));
  assert.ok(ids.includes('compute:cpu'));
  assert.ok(ids.includes('compute:gpu-temp'));
  assert.ok(ids.includes('git:dirty:1'));
  assert.ok(ids.includes('net:offline'));

  const clean = evaluateAlerts({
    compute: { cpu: 22, mem: 50, gpuTemp: 55 },
    disks: [{ drive: 'D:\\', usedPct: 32, freeGB: 99, totalGB: 146 }],
    gitRepos: [{ name: 'clean-repo', path: 'D:\\clean', dirtyCount: 0 }],
    services: [{ name: 'internet', status: 'online' }],
  });
  assert.equal(clean.length, 0);
});
