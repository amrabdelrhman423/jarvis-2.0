import dgram from 'node:dgram';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';

const TV_KEYWORDS_RE = /(tv|television|smart\s*tv|bravia|tizen|webos|samsung|roku|lg|chromecast|android\s*tv|google\s*tv|fire\s*tv|sony|tcl|hisense|shield|dial|media|cast)/i;

function runExec(bin, args, timeoutMs = 4000) {
  return new Promise((resolve) => {
    try {
      execFile(bin, args, { timeout: timeoutMs, windowsHide: true }, (err, stdout, stderr) => {
        resolve({
          ok: !err,
          stdout: String(stdout || '').trim(),
          stderr: String(stderr || '').trim(),
        });
      });
    } catch (err) {
      resolve({ ok: false, stdout: '', stderr: String(err?.message || err) });
    }
  });
}

export function normalizeMac(raw) {
  const cleaned = String(raw || '').trim();
  if (!cleaned) return null;
  const parts = cleaned.split(/[:-]/);
  if (parts.length !== 6) return null;
  const octets = [];
  for (const part of parts) {
    if (!/^[0-9a-f]{1,2}$/i.test(part)) return null;
    octets.push(part.padStart(2, '0').toUpperCase());
  }
  const normalized = octets.join(':');
  if (normalized === '00:00:00:00:00:00' || normalized === 'FF:FF:FF:FF:FF:FF') return null;
  return normalized;
}

export function buildWakeOnLanPacket(mac) {
  const normalized = normalizeMac(mac);
  if (!normalized) {
    throw new Error(`Invalid MAC address: ${mac}`);
  }
  const macBytes = Buffer.from(normalized.split(':').map((h) => Number.parseInt(h, 16)));
  const packet = Buffer.alloc(6 + 16 * 6, 0xff);
  for (let i = 0; i < 16; i++) {
    macBytes.copy(packet, 6 + i * 6);
  }
  return packet;
}

export function parseArpTable(stdout) {
  const map = new Map();
  const lines = String(stdout || '').split(/\r?\n/);
  for (const line of lines) {
    // macOS / BSD format: ? (192.168.1.50) at a:b:c:1:2:3 on en0 ...
    const macMatch = line.match(/\((\d{1,3}(?:\.\d{1,3}){3})\)\s+at\s+([0-9a-fA-F:]{11,17})/);
    if (macMatch) {
      const mac = normalizeMac(macMatch[2]);
      if (mac) map.set(macMatch[1], mac);
      continue;
    }
    // Windows format: 192.168.1.50   aa-bb-cc-dd-ee-ff   dynamic
    const winMatch = line.match(/^\s*(\d{1,3}(?:\.\d{1,3}){3})\s+([0-9a-fA-F-]{17})\s+/);
    if (winMatch) {
      const mac = normalizeMac(winMatch[2]);
      if (mac) map.set(winMatch[1], mac);
    }
  }
  return map;
}

export function parseSsdpResponse(raw, rinfo = {}) {
  const text = String(raw || '');
  const headers = {};
  for (const line of text.split(/\r?\n/)) {
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    const val = line.slice(idx + 1).trim();
    if (key) headers[key] = val;
  }
  return {
    ip: rinfo.address || '',
    location: headers.location || '',
    server: headers.server || '',
    st: headers.st || '',
    usn: headers.usn || '',
  };
}

function getBroadcastAddresses() {
  const targets = new Set(['255.255.255.255']);
  const ifaces = os.networkInterfaces();
  for (const list of Object.values(ifaces)) {
    for (const info of list || []) {
      if (info.family !== 'IPv4' || info.internal || !info.address || !info.netmask) continue;
      const ipParts = info.address.split('.').map(Number);
      const maskParts = info.netmask.split('.').map(Number);
      if (ipParts.length === 4 && maskParts.length === 4) {
        const bcast = ipParts.map((p, i) => (p | (~maskParts[i] & 255))).join('.');
        targets.add(bcast);
      }
    }
  }
  return [...targets];
}

export async function sendWakeOnLan(mac) {
  const normalized = normalizeMac(mac);
  if (!normalized) {
    return { ok: false, error: `Invalid MAC address: ${mac}` };
  }
  const packet = buildWakeOnLanPacket(normalized);
  const broadcasts = getBroadcastAddresses();

  await new Promise((resolve, reject) => {
    const sock = dgram.createSocket('udp4');
    sock.on('error', (err) => {
      try {
        sock.close();
      } catch {
        // ignore
      }
      reject(err);
    });
    sock.bind(() => {
      try {
        sock.setBroadcast(true);
      } catch {
        // ignore
      }
      let round = 0;
      const sendBurst = () => {
        for (const addr of broadcasts) {
          sock.send(packet, 0, packet.length, 9, addr, () => {});
          sock.send(packet, 0, packet.length, 7, addr, () => {});
        }
        round += 1;
        if (round < 3) {
          setTimeout(sendBurst, 80);
        } else {
          setTimeout(() => {
            try {
              sock.close();
            } catch {
              // ignore
            }
            resolve();
          }, 50);
        }
      };
      sendBurst();
    });
  });

  return { ok: true, mac: normalized, broadcasts };
}

export function createTvStore(filePath) {
  function readAll() {
    try {
      if (!filePath || !fs.existsSync(filePath)) return [];
      const raw = fs.readFileSync(filePath, 'utf8');
      if (!raw.trim()) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed?.devices) ? parsed.devices : [];
    } catch {
      return [];
    }
  }

  function writeAll(devices) {
    if (!filePath) return;
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      const tmp = `${filePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ devices }, null, 2), 'utf8');
      fs.renameSync(tmp, filePath);
    } catch {
      // ignore write errors
    }
  }

  function list() {
    return readAll();
  }

  function upsert(device = {}) {
    const ip = String(device.ip || '').trim();
    const mac = normalizeMac(device.mac);
    const name = String(device.name || '').trim() || `Smart TV (${ip || mac || 'LAN'})`;
    const brand = String(device.brand || '').trim().toLowerCase() || 'unknown';
    if (!ip && !mac) return null;

    const devices = readAll();
    const idx = devices.findIndex(
      (d) =>
        (mac && normalizeMac(d.mac) === mac) ||
        (ip && d.ip === ip) ||
        (device.id && d.id === device.id),
    );
    const entry = {
      id: idx >= 0 ? devices[idx].id : `tv-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
      name,
      brand: brand !== 'unknown' ? brand : (idx >= 0 ? devices[idx].brand : 'unknown'),
      ip: ip || (idx >= 0 ? devices[idx].ip : ''),
      mac: mac || (idx >= 0 ? devices[idx].mac : ''),
      port: Number(device.port) || (idx >= 0 ? devices[idx].port : 0),
      protocol: String(device.protocol || (idx >= 0 ? devices[idx].protocol : '')).trim(),
      lastSeen: new Date().toISOString(),
    };
    if (idx >= 0) devices[idx] = entry;
    else devices.push(entry);
    writeAll(devices);
    return entry;
  }

  function find(query = '') {
    const devices = readAll();
    if (!devices.length) return null;
    const q = String(query || '').trim().toLowerCase();
    if (!q) return devices[0];
    return (
      devices.find((d) => String(d.id || '').toLowerCase() === q) ||
      devices.find((d) => String(d.ip || '').toLowerCase() === q) ||
      devices.find((d) => String(d.name || '').toLowerCase().includes(q)) ||
      devices.find((d) => String(d.brand || '').toLowerCase().includes(q)) ||
      null
    );
  }

  function remove(idOrName) {
    const q = String(idOrName || '').trim().toLowerCase();
    if (!q) return false;
    const devices = readAll();
    const next = devices.filter(
      (d) => String(d.id || '').toLowerCase() !== q && !String(d.name || '').toLowerCase().includes(q),
    );
    if (next.length === devices.length) return false;
    writeAll(next);
    return true;
  }

  return { list, upsert, find, remove };
}

async function fetchWithTimeout(url, opts = {}, timeoutMs = 1500) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    return await fetch(url, { ...opts, signal: ac.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function probeHost(ip, arpMap, ssdpInfo = null) {
  const macFromArp = arpMap.get(ip) || '';
  let name = '';
  let brand = '';
  let protocol = '';
  let port = 0;
  let mac = macFromArp;

  // 1. Check Samsung Tizen TV API (:8001)
  try {
    const res = await fetchWithTimeout(`http://${ip}:8001/api/v2/`, {}, 1200);
    if (res.ok) {
      const data = await res.json();
      const dev = data?.device || {};
      name = dev.name || data.name || 'Samsung TV';
      brand = 'samsung';
      protocol = 'samsung-ws';
      port = 8001;
      mac = normalizeMac(dev.wifiMac) || mac;
      return { name, brand, ip, mac, port, protocol };
    }
  } catch {
    // not samsung
  }

  // 2. Check Roku ECP (:8060)
  try {
    const res = await fetchWithTimeout(`http://${ip}:8060/query/device-info`, {}, 1200);
    if (res.ok) {
      const xml = await res.text();
      const fn = xml.match(/<user-device-name>([^<]+)<\/user-device-name>/i)?.[1]
        || xml.match(/<friendly-device-name>([^<]+)<\/friendly-device-name>/i)?.[1]
        || 'Roku TV';
      const wifiMac = xml.match(/<wifi-mac>([^<]+)<\/wifi-mac>/i)?.[1];
      return {
        name: fn.trim(),
        brand: 'roku',
        ip,
        mac: normalizeMac(wifiMac) || mac,
        port: 8060,
        protocol: 'roku-ecp',
      };
    }
  } catch {
    // not roku
  }

  // 3. Check Chromecast / Android TV / Google TV (:8008)
  try {
    const res = await fetchWithTimeout(`http://${ip}:8008/setup/eureka_info`, {}, 1200);
    if (res.ok) {
      const data = await res.json();
      return {
        name: data.name || 'Android TV',
        brand: 'android-tv',
        ip,
        mac: normalizeMac(data.mac_address) || mac,
        port: 8008,
        protocol: 'dial',
      };
    }
  } catch {
    // not chromecast/android tv
  }

  // 4. Inspect SSDP LOCATION XML if available
  if (ssdpInfo?.location) {
    try {
      const res = await fetchWithTimeout(ssdpInfo.location, {}, 1500);
      if (res.ok) {
        const xml = await res.text();
        const friendly = xml.match(/<friendlyName>([^<]+)<\/friendlyName>/i)?.[1]?.trim() || '';
        const manufacturer = xml.match(/<manufacturer>([^<]+)<\/manufacturer>/i)?.[1]?.trim() || '';
        const combined = `${friendly} ${manufacturer} ${ssdpInfo.server} ${ssdpInfo.st}`;
        if (TV_KEYWORDS_RE.test(combined)) {
          const lower = combined.toLowerCase();
          brand = lower.includes('samsung')
            ? 'samsung'
            : lower.includes('lg')
              ? 'lg'
              : lower.includes('sony')
                ? 'sony'
                : lower.includes('roku')
                  ? 'roku'
                  : 'smart-tv';
          return {
            name: friendly || manufacturer || `Smart TV (${ip})`,
            brand,
            ip,
            mac,
            port: 0,
            protocol: 'ssdp',
          };
        }
      }
    } catch {
      // ignore xml fetch failures
    }
  }

  return null;
}

export async function discoverNetworkTvs({ tvStore = null, timeoutMs = 2800 } = {}) {
  const responses = new Map(); // ip -> ssdpInfo

  await new Promise((resolve) => {
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    const searchTargets = [
      'ssdp:all',
      'urn:dial-multiscreen-org:service:dial:1',
      'roku:ecp',
    ];

    sock.on('message', (msg, rinfo) => {
      if (!rinfo?.address) return;
      const parsed = parseSsdpResponse(msg.toString('utf8'), rinfo);
      const prev = responses.get(rinfo.address);
      if (!prev || (!prev.location && parsed.location)) {
        responses.set(rinfo.address, parsed);
      }
    });

    sock.on('error', () => {});

    sock.bind(() => {
      for (const st of searchTargets) {
        const query = [
          'M-SEARCH * HTTP/1.1',
          'HOST: 239.255.255.250:1900',
          'MAN: "ssdp:discover"',
          'MX: 2',
          `ST: ${st}`,
          '',
          '',
        ].join('\r\n');
        const buf = Buffer.from(query);
        sock.send(buf, 0, buf.length, 1900, '239.255.255.250', () => {});
      }
      setTimeout(() => {
        try {
          sock.close();
        } catch {
          // ignore
        }
        resolve();
      }, timeoutMs);
    });
  });

  const arpRes = await runExec('arp', ['-a'], 3000);
  const arpMap = parseArpTable(arpRes.stdout);

  const candidateIps = [...responses.keys()];
  const probed = await Promise.all(
    candidateIps.map((ip) => probeHost(ip, arpMap, responses.get(ip))),
  );

  const discovered = probed.filter(Boolean);
  if (tvStore) {
    for (const tv of discovered) {
      tvStore.upsert(tv);
    }
  }

  return {
    ok: true,
    scannedHosts: candidateIps.length,
    discovered,
    saved: tvStore ? tvStore.list() : discovered,
  };
}

async function sendSamsungKey(ip, keyCode, timeoutMs = 4000) {
  if (typeof WebSocket === 'undefined') {
    return { ok: false, error: 'WebSocket is unavailable in this runtime.' };
  }
  const appName = Buffer.from('Jarvis').toString('base64');
  const url = `ws://${ip}:8001/api/v2/channels/samsung.remote.control?name=${appName}`;
  return await new Promise((resolve) => {
    let done = false;
    const finish = (res) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        ws.close();
      } catch {
        // ignore
      }
      resolve(res);
    };
    const timer = setTimeout(() => finish({ ok: false, error: 'Samsung TV connection timed out (accept the prompt on the TV if shown).' }), timeoutMs);
    let ws;
    try {
      ws = new WebSocket(url);
    } catch (err) {
      finish({ ok: false, error: err instanceof Error ? err.message : String(err) });
      return;
    }
    ws.addEventListener('open', () => {
      setTimeout(() => {
        try {
          ws.send(JSON.stringify({
            method: 'ms.remote.control',
            params: {
              Cmd: 'Click',
              DataOfCmd: keyCode,
              Option: 'false',
              TypeOfRemote: 'SendRemoteKey',
            },
          }));
          setTimeout(() => finish({ ok: true, key: keyCode }), 250);
        } catch (err) {
          finish({ ok: false, error: err instanceof Error ? err.message : String(err) });
        }
      }, 300);
    });
    ws.addEventListener('error', () => finish({ ok: false, error: 'Could not connect to Samsung TV remote WebSocket.' }));
  });
}

const ROKU_KEYS = {
  power_on: 'PowerOn',
  power_off: 'PowerOff',
  volume_up: 'VolumeUp',
  volume_down: 'VolumeDown',
  mute: 'VolumeMute',
  home: 'Home',
};

const SAMSUNG_KEYS = {
  power_off: 'KEY_POWER',
  volume_up: 'KEY_VOLUP',
  volume_down: 'KEY_VOLDOWN',
  mute: 'KEY_MUTE',
  home: 'KEY_HOME',
};

const ADB_KEYS = {
  power_on: '224',
  power_off: '223',
  volume_up: '24',
  volume_down: '25',
  mute: '164',
  home: '3',
};

export async function controlTv({
  action,
  target = '',
  app = '',
  ip = '',
  mac = '',
  brand = '',
  tvStore = null,
} = {}) {
  const act = String(action || 'power_on').toLowerCase().trim();
  let device = null;

  if (ip || mac) {
    device = { name: target || `Smart TV (${ip || mac})`, ip, mac: normalizeMac(mac) || '', brand: String(brand || '').toLowerCase() };
  } else if (tvStore) {
    device = tvStore.find(target);
  }

  if (!device && tvStore) {
    await discoverNetworkTvs({ tvStore });
    device = tvStore.find(target);
  }

  if (!device) {
    return {
      ok: false,
      needsSetup: true,
      error:
        'No Smart TV found on this Wi-Fi/LAN right now. Make sure the TV is on the same network (turn it on once so Jarvis can discover & save its MAC address, or tell Jarvis its IP and MAC address).',
    };
  }

  if (act === 'status') {
    let online = false;
    if (device.ip && (device.port || device.brand === 'samsung' || device.brand === 'roku' || device.brand === 'android-tv')) {
      const probePort = device.port || (device.brand === 'roku' ? 8060 : device.brand === 'samsung' ? 8001 : 8008);
      const res = await fetchWithTimeout(`http://${device.ip}:${probePort}/`, {}, 1200).catch(() => null);
      online = Boolean(res);
    }
    return { ok: true, device, online };
  }

  if (act === 'power_on') {
    const steps = [];
    if (device.mac) {
      const wol = await sendWakeOnLan(device.mac);
      steps.push({ step: 'wake_on_lan', ...wol });
    }
    if (device.ip && device.brand === 'roku') {
      const res = await fetchWithTimeout(`http://${device.ip}:8060/keypress/PowerOn`, { method: 'POST' }, 2000).catch(() => null);
      steps.push({ step: 'roku_power_on', ok: Boolean(res?.ok) });
    } else if (device.ip && device.brand === 'android-tv') {
      const adb = await runExec('adb', ['shell', 'input', 'keyevent', ADB_KEYS.power_on], 2500);
      if (adb.ok) steps.push({ step: 'adb_power_on', ok: true });
    }
    if (!steps.length) {
      return {
        ok: false,
        needsSetup: true,
        device,
        error: `Found "${device.name}" (${device.ip}) without a MAC address. Please provide its MAC address or keep it on the same network so Jarvis can send Wake-on-LAN.`,
      };
    }
    return {
      ok: steps.some((s) => s.ok),
      device,
      action: act,
      steps,
      message: device.mac ? `Sent Wake-on-LAN packet to ${device.name} (${device.mac}).` : `Sent power-on signal to ${device.name}.`,
    };
  }

  if (act === 'launch_app') {
    const targetApp = String(app || 'YouTube').trim();
    if (!device.ip) return { ok: false, error: 'TV IP address is missing.' };
    if (device.brand === 'roku') {
      const appId = /netflix/i.test(targetApp) ? '12' : /youtube/i.test(targetApp) ? '837' : '';
      if (!appId) return { ok: false, error: `Unsupported Roku app shortcut: ${targetApp}` };
      const res = await fetchWithTimeout(`http://${device.ip}:8060/launch/${appId}`, { method: 'POST' }, 2500).catch(() => null);
      return { ok: Boolean(res?.ok), device, action: act, app: targetApp };
    }
    if (device.brand === 'samsung') {
      const res = await fetchWithTimeout(`http://${device.ip}:8001/ws/apps/${encodeURIComponent(targetApp)}`, { method: 'POST' }, 2500).catch(() => null);
      return { ok: Boolean(res?.ok), device, action: act, app: targetApp };
    }
    const dialRes = await fetchWithTimeout(`http://${device.ip}:8008/apps/${encodeURIComponent(targetApp)}`, { method: 'POST' }, 2500).catch(() => null);
    return { ok: Boolean(dialRes?.ok), device, action: act, app: targetApp };
  }

  if (device.brand === 'roku' && ROKU_KEYS[act] && device.ip) {
    const res = await fetchWithTimeout(`http://${device.ip}:8060/keypress/${ROKU_KEYS[act]}`, { method: 'POST' }, 2000).catch(() => null);
    return { ok: Boolean(res?.ok), device, action: act };
  }

  if (device.brand === 'samsung' && SAMSUNG_KEYS[act] && device.ip) {
    const res = await sendSamsungKey(device.ip, SAMSUNG_KEYS[act]);
    return { ...res, device, action: act };
  }

  if (device.brand === 'android-tv' && ADB_KEYS[act]) {
    const res = await runExec('adb', ['shell', 'input', 'keyevent', ADB_KEYS[act]], 2500);
    return { ok: res.ok, device, action: act, error: res.ok ? undefined : 'ADB is not connected to this Android TV.' };
  }

  return {
    ok: false,
    device,
    action: act,
    error: `Action "${act}" is not yet supported for ${device.brand || 'this TV'} (${device.ip}). Wake-on-LAN (power_on) requires a MAC address.`,
  };
}
