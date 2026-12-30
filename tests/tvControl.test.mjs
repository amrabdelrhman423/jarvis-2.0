import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildWakeOnLanPacket,
  createTvStore,
  normalizeMac,
  parseArpTable,
  parseSsdpResponse,
} from '../electron/agent/tvControl.mjs';
import { parseInstantCommand } from '../electron/agent/instantCommands.mjs';

test('normalizeMac and buildWakeOnLanPacket handle macOS short octets and generate 102-byte magic packet', () => {
  assert.equal(normalizeMac('a:b:c:1:2:3'), '0A:0B:0C:01:02:03');
  assert.equal(normalizeMac('aa-bb-cc-dd-ee-ff'), 'AA:BB:CC:DD:EE:FF');
  assert.equal(normalizeMac('00:00:00:00:00:00'), null);
  assert.equal(normalizeMac('invalid'), null);

  const pkt = buildWakeOnLanPacket('AA:BB:CC:DD:EE:FF');
  assert.equal(pkt.length, 102);
  assert.equal(pkt.subarray(0, 6).equals(Buffer.alloc(6, 0xff)), true);
  assert.equal(pkt.subarray(6, 12).equals(Buffer.from([0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff])), true);
  assert.equal(pkt.subarray(96, 102).equals(Buffer.from([0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff])), true);
});

test('parseArpTable and parseSsdpResponse extract TV IP/MAC and SSDP metadata', () => {
  const arpSample = [
    '? (192.168.1.1) at 10:20:30:40:50:60 on en0 ifscope [ethernet]',
    '? (192.168.1.50) at a:b:c:1:2:3 on en0 ifscope [ethernet]',
    '192.168.1.77   11-22-33-44-55-66   dynamic',
  ].join('\n');
  const map = parseArpTable(arpSample);
  assert.equal(map.get('192.168.1.50'), '0A:0B:0C:01:02:03');
  assert.equal(map.get('192.168.1.77'), '11:22:33:44:55:66');

  const ssdpSample = [
    'HTTP/1.1 200 OK',
    'LOCATION: http://192.168.1.50:8001/desc.xml',
    'SERVER: Samsung/1.0 UPnP/1.0',
    'ST: urn:dial-multiscreen-org:service:dial:1',
  ].join('\r\n');
  const parsed = parseSsdpResponse(ssdpSample, { address: '192.168.1.50' });
  assert.equal(parsed.ip, '192.168.1.50');
  assert.equal(parsed.location, 'http://192.168.1.50:8001/desc.xml');
  assert.match(parsed.server, /Samsung/);
});

test('createTvStore persists TVs and supports finding by name or brand', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-tv-'));
  const filePath = path.join(tmpDir, 'tv-devices.json');

  try {
    const store = createTvStore(filePath);
    store.upsert({ name: 'Living Room TV', brand: 'samsung', ip: '192.168.1.50', mac: 'aa:bb:cc:11:22:33' });
    const reloaded = createTvStore(filePath);
    assert.equal(reloaded.list().length, 1);
    assert.equal(reloaded.find('samsung')?.ip, '192.168.1.50');
    assert.equal(reloaded.find('living')?.mac, 'AA:BB:CC:11:22:33');
    assert.equal(reloaded.remove('living'), true);
    assert.equal(reloaded.list().length, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('instant commands support new_chat and never route TV requests to open_app', () => {
  assert.equal(parseInstantCommand('new chat')?.kind, 'new_chat');
  assert.equal(parseInstantCommand('شات جديد')?.kind, 'new_chat');
  assert.equal(parseInstantCommand('افتح شات جديد')?.kind, 'new_chat');
  assert.equal(parseInstantCommand('محادثة جديدة')?.kind, 'new_chat');

  // TV commands must NOT be treated as macOS desktop apps
  assert.equal(parseInstantCommand('open tv'), null);
  assert.equal(parseInstantCommand('افتح التلفزيون'), null);
  assert.equal(parseInstantCommand('open smart tv'), null);
});
