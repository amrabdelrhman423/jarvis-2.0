import os from 'node:os';
import test from 'node:test';
import assert from 'node:assert/strict';
import { getDefaultRoot } from '../electron/agent/workspace.mjs';
import { getDefaultShell } from '../electron/agent/terminal.mjs';
import { classifyCommand } from '../electron/agent/commandPolicy.mjs';
import { parseHomebrewVersion, parsePythonVersion, parseZshVersion } from '../electron/agent/envDetect.mjs';
import {
  parseMacDfOutput,
  parseMacGpuInfo,
  parseMacLsofPorts,
  parseMacNetstatBytes,
  parseMacPmsetBattery,
  parseMacPsOutput,
} from '../server/telemetry.mjs';

test('platform defaults resolve correctly for macOS, Windows, and Linux', () => {
  assert.equal(getDefaultRoot('win32'), 'D:\\');
  assert.equal(getDefaultRoot('darwin'), os.homedir());
  assert.equal(getDefaultRoot('linux'), os.homedir());

  assert.equal(getDefaultShell('win32'), 'powershell');
  assert.equal(getDefaultShell('darwin'), 'zsh');
  assert.equal(getDefaultShell('linux'), 'bash');
});

test('macOS envDetect parsers extract Python, zsh, and Homebrew versions', () => {
  assert.equal(parsePythonVersion('Python 3.12.7\n'), '3.12.7');
  assert.equal(parseZshVersion('zsh 5.9 (arm64-apple-darwin24.0)\n'), '5.9');
  assert.equal(parseHomebrewVersion('Homebrew 4.4.12\n'), '4.4.12');
  assert.equal(parsePythonVersion('not found'), null);
});

test('macOS commandPolicy allows safe diagnostics and blocks destructive commands', () => {
  for (const cmd of [
    'sw_vers',
    'sw_vers -productVersion',
    'uname -a',
    'brew list',
    'brew --version',
    'xcode-select -p',
    'pmset -g batt',
    'df -h',
    'lsof -iTCP -sTCP:LISTEN -nP',
    'python3 --version',
    'swift --version',
    'zsh --version',
  ]) {
    assert.equal(classifyCommand(cmd, 'zsh').level, 'safe', `Expected safe for: ${cmd}`);
  }

  for (const cmd of [
    'diskutil eraseDisk JHFS+ Untitled /dev/disk2',
    'sudo rm -rf /tmp/foo',
    'csrutil disable',
    'dd if=/dev/zero of=/dev/disk0 bs=1m',
    'reboot',
  ]) {
    assert.equal(classifyCommand(cmd, 'zsh').level, 'blocked', `Expected blocked for: ${cmd}`);
  }
});

test('parseMacDfOutput keeps root and external Volumes including names with spaces', () => {
  const sample = [
    'Filesystem     1024-blocks      Used Available Capacity iused     ifree %iused  Mounted on',
    '/dev/disk3s1s1   482797652   10240000 320000000     4%  400000 3200000000    0%   /',
    'devfs                  200        200         0   100%     690          0  100%   /dev',
    '/dev/disk3s6     482797652    2048000 320000000     1%       2 3200000000    0%   /System/Volumes/VM',
    '/dev/disk4s1     976762584  781410067 195352517    80%  123456 1953525170    0%   /Volumes/My SSD',
  ].join('\n');

  const disks = parseMacDfOutput(sample);
  assert.equal(disks.length, 2);
  assert.equal(disks[0].drive, '/');
  assert.equal(disks[0].usedPct, 4);
  assert.equal(disks[1].drive, '/Volumes/My SSD');
  assert.equal(disks[1].usedPct, 80);
  assert.ok(disks[1].totalGB > 900);
});

test('parseMacPsOutput converts KB RSS to MB and aggregates app names', () => {
  const sample = [
    '   RSS %CPU COMM',
    '409600  4.2 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '204800  1.5 /Applications/Google Chrome.app/Contents/Frameworks/Helper',
    '307200  2.0 /opt/homebrew/bin/node',
  ].join('\n');

  const procs = parseMacPsOutput(sample, 5);
  assert.equal(procs[0].name, 'Google Chrome.app');
  assert.equal(procs[0].memMB, 600);
  assert.equal(procs[0].count, 2);
  assert.equal(procs[1].name, 'node');
  assert.equal(procs[1].memMB, 300);
});

test('parseMacLsofPorts parses IPv4, IPv6, and wildcard listeners', () => {
  const sample = [
    'COMMAND   PID USER   FD   TYPE DEVICE SIZE/OFF NODE NAME',
    'node     1234  dev   22u  IPv6  0xabc      0t0  TCP *:3000 (LISTEN)',
    'Python   2345  dev    5u  IPv4  0xdef      0t0  TCP 127.0.0.1:8000 (LISTEN)',
    'ollama   3456  dev    9u  IPv6  0x111      0t0  TCP [::1]:11434 (LISTEN)',
    'mDNSResp  123 root   10u  IPv4  0x222      0t0  TCP *:5353 (LISTEN)',
    'node     1234  dev   23u  IPv4  0x333      0t0  TCP 127.0.0.1:3000 (LISTEN)',
  ].join('\n');

  const ports = parseMacLsofPorts(sample, 10);
  assert.deepEqual(
    ports.map((p) => p.port),
    [3000, 5353, 8000, 11434],
  );
});

test('parseMacPmsetBattery, parseMacNetstatBytes, and parseMacGpuInfo parse macOS hardware stats', () => {
  assert.deepEqual(
    parseMacPmsetBattery("Now drawing from 'AC Power'\n -InternalBattery-0 (id=123)\t84%; charging; 0:42 remaining present: true\n"),
    { pct: 84, pluggedIn: true },
  );
  assert.deepEqual(
    parseMacPmsetBattery("Now drawing from 'Battery Power'\n -InternalBattery-0 (id=123)\t51%; discharging; 3:10 remaining present: true\n"),
    { pct: 51, pluggedIn: false },
  );
  assert.equal(parseMacPmsetBattery("Now drawing from 'AC Power'\n"), null);

  const netSample = [
    'Name  Mtu   Network       Address            Ipkts Ierrs     Ibytes    Opkts Oerrs     Obytes  Coll',
    'lo0   16384 <Link#1>                         10000     0    5000000    10000     0    5000000     0',
    'en0   1500  <Link#6>    aa:bb:cc:dd:ee:ff    90000     0   80000000    40000     0   20000000     0',
    'utun0 1500  <Link#12>                            0     0          0        0     0          0     0',
  ].join('\n');
  assert.deepEqual(parseMacNetstatBytes(netSample), { adapter: 'en0', bytes: 100000000 });

  const netSampleNoMac = [
    'Name  Mtu   Network       Ipkts Ierrs     Ibytes    Opkts Oerrs     Obytes  Coll',
    'en1   1500  <Link#7>      50000     0   60000000    20000     0   15000000     0',
  ].join('\n');
  assert.deepEqual(parseMacNetstatBytes(netSampleNoMac), { adapter: 'en1', bytes: 75000000 });

  const gpuSample = [
    'Graphics/Displays:',
    '    Apple M3 Pro:',
    '      Chipset Model: Apple M3 Pro',
    '      Type: GPU',
    '      Total Number of Cores: 18',
  ].join('\n');
  assert.deepEqual(parseMacGpuInfo(gpuSample), {
    name: 'Apple M3 Pro (18c)',
    utilPct: null,
    vramUsedMB: null,
    vramTotalMB: null,
    tempC: null,
  });
});
