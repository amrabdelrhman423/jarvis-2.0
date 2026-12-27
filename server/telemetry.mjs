import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';

const GPU_TTL_MS = 5000;
const BATTERY_TTL_MS = 30000;
const WORKSPACE_TTL_MS = 15000;

let prevCpu = getCpuSnapshot();
let prevNet = null; // { bytes, ts, adapter }
let cachedGpu = { value: null, at: 0 };
let cachedBattery = { value: null, at: 0 };
let cachedWorkspace = { value: null, at: 0, rootsKey: '' };
let netProbeInFlight = false;
let lastNetMbps = 0;
let lastNetAdapter = '';

function getCpuSnapshot() {
  const cpus = os.cpus();
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    idle += cpu.times.idle;
    total += cpu.times.user + cpu.times.nice + cpu.times.sys + cpu.times.idle + cpu.times.irq;
  }
  return { idle, total };
}

function runExec(bin, args, { timeoutMs = 6000, cwd } = {}) {
  return new Promise((resolve) => {
    try {
      execFile(
        bin,
        args,
        { cwd, timeout: timeoutMs, windowsHide: true, maxBuffer: 1024 * 1024 },
        (err, stdout, stderr) => {
          resolve({
            ok: !err,
            stdout: String(stdout || '').replace(/\u0000/g, '').trim(),
            stderr: String(stderr || '').replace(/\u0000/g, '').trim(),
          });
        },
      );
    } catch (err) {
      resolve({ ok: false, stdout: '', stderr: String(err?.message || err) });
    }
  });
}

function runPowerShellJson(script, timeoutMs = 7000) {
  return runExec(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', script],
    { timeoutMs },
  ).then((res) => {
    if (!res.ok || !res.stdout) return null;
    try {
      return JSON.parse(res.stdout);
    } catch {
      return null;
    }
  });
}

function toArray(val) {
  if (Array.isArray(val)) return val;
  if (val && typeof val === 'object') return [val];
  return [];
}

// --- Pure parsers (exported for unit tests) ---

export function parseNvidiaSmiOutput(raw) {
  const line = String(raw || '').split(/\r?\n/).map((s) => s.trim()).find(Boolean);
  if (!line) return null;
  const parts = line.split(',').map((s) => s.trim());
  if (parts.length < 5) return null;
  const utilPct = Number(parts[1]);
  const vramUsedMB = Number(parts[2]);
  const vramTotalMB = Number(parts[3]);
  const tempC = Number(parts[4]);
  if (!Number.isFinite(utilPct)) return null;
  return {
    name: parts[0],
    utilPct: Math.max(0, Math.min(100, Math.round(utilPct))),
    vramUsedMB: Number.isFinite(vramUsedMB) ? Math.round(vramUsedMB) : 0,
    vramTotalMB: Number.isFinite(vramTotalMB) ? Math.round(vramTotalMB) : 0,
    tempC: Number.isFinite(tempC) ? Math.round(tempC) : null,
  };
}

export function parseDrivesData(raw) {
  return toArray(raw)
    .map((d) => ({
      drive: String(d.Drive || d.drive || '').trim(),
      totalGB: Number(d.TotalGB ?? d.totalGB) || 0,
      freeGB: Number(d.FreeGB ?? d.freeGB) || 0,
      usedPct: Math.max(0, Math.min(100, Math.round(Number(d.UsedPct ?? d.usedPct) || 0))),
    }))
    .filter((d) => d.drive && d.totalGB > 0);
}

export function aggregateProcesses(raw, limit = 6) {
  const byName = new Map();
  for (const p of toArray(raw)) {
    const name = String(p.Name || p.name || '').trim();
    if (!name || /^idle$/i.test(name)) continue;
    const memMB = Math.max(0, Number(p.MemMB ?? p.memMB) || 0);
    const cpuSec = Math.max(0, Number(p.CpuSec ?? p.cpuSec) || 0);
    const prev = byName.get(name) || { name, memMB: 0, cpuSec: 0, count: 0 };
    prev.memMB += memMB;
    prev.cpuSec += cpuSec;
    prev.count += 1;
    byName.set(name, prev);
  }
  return [...byName.values()]
    .map((item) => ({
      name: item.name,
      memMB: Math.round(item.memMB),
      cpuSec: Math.round(item.cpuSec * 10) / 10,
      count: item.count,
    }))
    .sort((a, b) => b.memMB - a.memMB)
    .slice(0, limit);
}

export function parseListeningPorts(raw, limit = 10) {
  const seen = new Set();
  const out = [];
  for (const row of toArray(raw)) {
    const port = Number(row.Port ?? row.LocalPort ?? row.port);
    if (!Number.isInteger(port)) continue;
    // Focus on developer/service ports (80, 443, and 1024-49151)
    const interesting = port === 80 || port === 443 || (port >= 1024 && port <= 49151);
    if (!interesting || seen.has(port)) continue;
    seen.add(port);
    out.push({
      port,
      pid: Number(row.Pid ?? row.OwningProcess ?? row.pid) || 0,
      processName: String(row.ProcessName ?? row.processName ?? 'unknown').trim() || 'unknown',
    });
  }
  out.sort((a, b) => a.port - b.port);
  return out.slice(0, limit);
}

export function parseGitPorcelain(stdout) {
  const lines = String(stdout || '').split(/\r?\n/).filter((l) => l.trim().length > 0);
  let branch = 'unknown';
  let dirtyCount = 0;
  for (const line of lines) {
    if (line.startsWith('## ')) {
      const rest = line.slice(3).trim();
      branch = rest.split('...')[0].split(' ')[0] || 'HEAD';
    } else {
      dirtyCount += 1;
    }
  }
  return { branch, dirtyCount };
}

export function evaluateAlerts({ compute = {}, disks = [], gitRepos = [], services = [] } = {}) {
  const alerts = [];

  for (const d of disks) {
    if (d.usedPct >= 85) {
      alerts.push({
        id: `disk:${d.drive.toLowerCase()}`,
        severity: d.usedPct >= 92 ? 'critical' : 'high',
        title: `Drive ${d.drive} is ${d.usedPct}% full`,
        detail: `${d.freeGB} GB free of ${d.totalGB} GB`,
        metric: `${d.usedPct}% FULL`,
        sublabel: `DRIVE ${d.drive} · ${d.freeGB} GB FREE`,
        agentPrompt: `Drive ${d.drive} is ${d.usedPct}% full (${d.freeGB} GB free). Inspect what is taking up the most space (temp files, build caches, large folders) and suggest safe cleanup steps.`,
      });
    }
  }

  if (typeof compute.mem === 'number' && compute.mem >= 85) {
    alerts.push({
      id: 'compute:mem',
      severity: compute.mem >= 93 ? 'critical' : 'high',
      title: `High memory usage (${compute.mem}%)`,
      detail: compute.memUsedGB && compute.memTotalGB ? `${compute.memUsedGB} / ${compute.memTotalGB} GB used` : 'RAM pressure detected',
      metric: `RAM ${compute.mem}%`,
      sublabel: 'HIGH MEMORY LOAD',
      agentPrompt: `My PC RAM usage is ${compute.mem}%. Inspect the top memory-using processes and tell me which apps are consuming the most memory and can safely be closed.`,
    });
  }

  if (typeof compute.cpu === 'number' && compute.cpu >= 90) {
    alerts.push({
      id: 'compute:cpu',
      severity: 'high',
      title: `High CPU load (${compute.cpu}%)`,
      detail: 'Sustained high processor usage',
      metric: `CPU ${compute.cpu}%`,
      sublabel: 'HIGH CPU LOAD',
      agentPrompt: `My PC CPU usage is ${compute.cpu}%. Check which processes are using the most CPU right now.`,
    });
  }

  if (typeof compute.gpuTemp === 'number' && compute.gpuTemp >= 82) {
    alerts.push({
      id: 'compute:gpu-temp',
      severity: 'warn',
      title: `GPU temperature high (${compute.gpuTemp}°C)`,
      detail: compute.gpuName || 'Discrete GPU',
      metric: `${compute.gpuTemp}°C`,
      sublabel: 'GPU THERMAL WARNING',
      agentPrompt: `My GPU temperature is ${compute.gpuTemp}°C. Check which processes are currently using the GPU.`,
    });
  }

  const dirtyRepos = gitRepos.filter((r) => r.dirtyCount > 0);
  if (dirtyRepos.length > 0) {
    const names = dirtyRepos.slice(0, 3).map((r) => `${r.name} (${r.dirtyCount})`).join(', ');
    alerts.push({
      id: `git:dirty:${dirtyRepos.length}`,
      severity: 'info',
      title: `${dirtyRepos.length} Git repo${dirtyRepos.length > 1 ? 's' : ''} with uncommitted changes`,
      detail: names,
      metric: `${dirtyRepos.length} DIRTY`,
      sublabel: 'UNCOMMITTED GIT CHANGES',
      agentPrompt: `Review uncommitted git changes across my modified project(s): ${dirtyRepos.map((r) => r.path).join(', ')}.`,
    });
  }

  const internet = services.find((s) => s.name === 'internet');
  if (internet && internet.status === 'failed') {
    alerts.push({
      id: 'net:offline',
      severity: 'high',
      title: 'Internet connectivity check failed',
      detail: 'Unable to reach 1.1.1.1:443',
      metric: 'OFFLINE',
      sublabel: 'NETWORK LINK DOWN',
      agentPrompt: 'My internet connectivity check failed. Diagnose network adapters and DNS status on this Windows PC.',
    });
  }

  return alerts;
}

// --- Live OS Probes ---

async function probeGpu() {
  const now = Date.now();
  if (now - cachedGpu.at < GPU_TTL_MS) return cachedGpu.value;
  const res = await runExec(
    'nvidia-smi',
    ['--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu', '--format=csv,noheader,nounits'],
    { timeoutMs: 3000 },
  );
  const parsed = res.ok ? parseNvidiaSmiOutput(res.stdout) : null;
  cachedGpu = { value: parsed, at: now };
  return parsed;
}

async function probeBattery() {
  const now = Date.now();
  if (now - cachedBattery.at < BATTERY_TTL_MS) return cachedBattery.value;
  const data = await runPowerShellJson(
    'Get-CimInstance Win32_Battery -ErrorAction SilentlyContinue | Select-Object -First 1 EstimatedChargeRemaining, BatteryStatus | ConvertTo-Json -Compress',
    4000,
  );
  let parsed = null;
  if (data && typeof data.EstimatedChargeRemaining === 'number') {
    parsed = {
      pct: Math.max(0, Math.min(100, Math.round(data.EstimatedChargeRemaining))),
      pluggedIn: data.BatteryStatus === 2 || data.BatteryStatus === 6 || data.BatteryStatus === 7,
    };
  }
  cachedBattery = { value: parsed, at: now };
  return parsed;
}

function refreshNetThroughputAsync() {
  if (netProbeInFlight) return;
  netProbeInFlight = true;
  runPowerShellJson(
    'Get-NetAdapterStatistics -ErrorAction SilentlyContinue | Where-Object { $_.ReceivedBytes -gt 0 -and $_.Name -notmatch "vEthernet|Loopback" } | Select-Object -First 1 Name, ReceivedBytes, SentBytes | ConvertTo-Json -Compress',
    3500,
  )
    .then((row) => {
      if (!row) return;
      const bytes = (Number(row.ReceivedBytes) || 0) + (Number(row.SentBytes) || 0);
      const adapter = String(row.Name || '');
      const now = Date.now();
      if (prevNet && prevNet.adapter === adapter && now > prevNet.ts) {
        const deltaBytes = Math.max(0, bytes - prevNet.bytes);
        const deltaSec = (now - prevNet.ts) / 1000;
        const mbps = (deltaBytes * 8) / (deltaSec * 1_000_000);
        lastNetMbps = Math.round(mbps * 10) / 10;
      }
      lastNetAdapter = adapter;
      prevNet = { bytes, ts: now, adapter };
    })
    .catch(() => {})
    .finally(() => {
      netProbeInFlight = false;
    });
}

function measureTcpLatency(host, port, timeoutMs = 2000) {
  return new Promise((resolve) => {
    const start = Date.now();
    const sock = new net.Socket();
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      try {
        sock.destroy();
      } catch {
        // ignore
      }
      resolve({ ok, latencyMs: ok ? Math.max(1, Date.now() - start) : 0 });
    };
    sock.setTimeout(timeoutMs);
    sock.once('connect', () => finish(true));
    sock.once('timeout', () => finish(false));
    sock.once('error', () => finish(false));
    try {
      sock.connect(port, host);
    } catch {
      finish(false);
    }
  });
}

async function probeOllamaService() {
  const start = Date.now();
  const baseUrl = String(process.env.OLLAMA_URL || 'http://127.0.0.1:11434').replace(/\/$/, '');
  try {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 1500);
    const res = await fetch(`${baseUrl}/api/tags`, { signal: ac.signal });
    clearTimeout(timer);
    if (res.ok) {
      const data = await res.json().catch(() => ({}));
      const count = Array.isArray(data.models) ? data.models.length : 0;
      return {
        name: 'ollama-local',
        status: 'online',
        latencyMs: Math.max(1, Date.now() - start),
        detail: `${count} models`,
      };
    }
  } catch {
    // offline
  }
  return { name: 'ollama-local', status: 'offline', latencyMs: 0, detail: 'stopped' };
}

async function probeDockerService() {
  const start = Date.now();
  const res = await runExec('cmd.exe', ['/d', '/s', '/c', 'docker ps --format "{{.Names}}" 2>nul'], { timeoutMs: 3000 });
  if (res.ok) {
    const containers = res.stdout ? res.stdout.split(/\r?\n/).filter(Boolean).length : 0;
    return {
      name: 'docker-engine',
      status: 'online',
      latencyMs: Math.max(1, Date.now() - start),
      detail: `${containers} running`,
    };
  }
  return { name: 'docker-engine', status: 'offline', latencyMs: 0, detail: 'stopped' };
}

async function scanGitRepos(roots = ['D:\\']) {
  const repoDirs = [];
  const seen = new Set();

  for (const root of roots) {
    const absRoot = path.resolve(String(root || 'D:\\'));
    if (!fs.existsSync(absRoot)) continue;

    // Check if root itself is a git repo
    if (fs.existsSync(path.join(absRoot, '.git'))) {
      const key = absRoot.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        repoDirs.push(absRoot);
      }
    }

    let children = [];
    try {
      children = fs.readdirSync(absRoot, { withFileTypes: true }).filter((d) => d.isDirectory());
    } catch {
      continue;
    }

    for (const child of children) {
      if (repoDirs.length >= 10) break;
      if (child.name.startsWith('.') || child.name === 'node_modules' || child.name === '$RECYCLE.BIN') continue;
      const full = path.join(absRoot, child.name);
      if (fs.existsSync(path.join(full, '.git'))) {
        const key = full.toLowerCase();
        if (!seen.has(key)) {
          seen.add(key);
          repoDirs.push(full);
        }
      }
    }
  }

  const repos = await Promise.all(
    repoDirs.map(async (repoPath) => {
      const [statusRes, logRes] = await Promise.all([
        runExec('git', ['status', '--short', '--branch'], { cwd: repoPath, timeoutMs: 4000 }),
        runExec('git', ['log', '-1', '--format=%cr'], { cwd: repoPath, timeoutMs: 4000 }),
      ]);
      const parsed = parseGitPorcelain(statusRes.stdout);
      return {
        name: path.basename(repoPath),
        path: repoPath,
        branch: parsed.branch,
        dirtyCount: parsed.dirtyCount,
        lastCommit: logRes.ok && logRes.stdout ? logRes.stdout : '',
      };
    }),
  );

  repos.sort((a, b) => {
    if ((b.dirtyCount > 0) !== (a.dirtyCount > 0)) return b.dirtyCount > 0 ? 1 : -1;
    return a.name.localeCompare(b.name);
  });
  return repos;
}

export async function getFastMetrics() {
  const cur = getCpuSnapshot();
  const totalDiff = cur.total - prevCpu.total;
  const idleDiff = cur.idle - prevCpu.idle;
  prevCpu = cur;
  const cpuPct = totalDiff > 0 ? Math.round(((totalDiff - idleDiff) / totalDiff) * 100) : 8;

  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const usedMem = Math.max(0, totalMem - freeMem);
  const memPct = totalMem > 0 ? Math.round((usedMem / totalMem) * 100) : 0;

  refreshNetThroughputAsync();
  const [gpu, battery] = await Promise.all([probeGpu(), probeBattery()]);

  return {
    cpu: Math.max(1, Math.min(100, cpuPct)),
    mem: Math.max(1, Math.min(100, memPct)),
    memUsedGB: Math.round((usedMem / 1024 ** 3) * 10) / 10,
    memTotalGB: Math.round((totalMem / 1024 ** 3) * 10) / 10,
    uptime: Math.floor(os.uptime()),
    hostname: os.hostname(),
    platform: `${os.platform()}/${os.arch()}`,
    cores: os.cpus().length,
    gpu: gpu ? gpu.utilPct : null,
    gpuName: gpu ? gpu.name : null,
    gpuTemp: gpu ? gpu.tempC : null,
    vramUsedMB: gpu ? gpu.vramUsedMB : null,
    vramTotalMB: gpu ? gpu.vramTotalMB : null,
    batteryPct: battery ? battery.pct : null,
    batteryPlugged: battery ? battery.pluggedIn : null,
    netMbps: lastNetMbps,
    netAdapter: lastNetAdapter,
  };
}

export async function getWorkspaceTelemetry({ roots = ['D:\\'], force = false } = {}) {
  const rootsList = Array.isArray(roots) && roots.length ? roots : ['D:\\'];
  const rootsKey = rootsList.join('|').toLowerCase();
  const now = Date.now();

  if (!force && cachedWorkspace.value && cachedWorkspace.rootsKey === rootsKey && now - cachedWorkspace.at < WORKSPACE_TTL_MS) {
    return cachedWorkspace.value;
  }

  const [fast, disksRaw, procsRaw, portsRaw, ollamaSvc, dockerSvc, netPing, gitRepos] = await Promise.all([
    getFastMetrics(),
    runPowerShellJson(
      '[System.IO.DriveInfo]::GetDrives() | Where-Object { $_.IsReady } | ForEach-Object { [PSCustomObject]@{ Drive=$_.Name; TotalGB=[math]::Round($_.TotalSize/1GB,1); FreeGB=[math]::Round($_.AvailableFreeSpace/1GB,1); UsedPct=[math]::Round((($_.TotalSize-$_.AvailableFreeSpace)/$_.TotalSize)*100) } } | ConvertTo-Json -Compress',
      5000,
    ),
    runPowerShellJson(
      'Get-Process | Sort-Object WorkingSet64 -Descending | Select-Object -First 40 Name, @{N="MemMB";E={[math]::Round($_.WorkingSet64/1MB)}}, @{N="CpuSec";E={[math]::Round($_.CPU,1)}} | ConvertTo-Json -Compress',
      6000,
    ),
    runPowerShellJson(
      '$pm = @{}; Get-Process | ForEach-Object { $pm[[string]$_.Id] = $_.Name }; Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Select-Object -Unique LocalPort, OwningProcess | ForEach-Object { [PSCustomObject]@{ Port=$_.LocalPort; Pid=$_.OwningProcess; ProcessName=$pm[[string]$_.OwningProcess] } } | ConvertTo-Json -Compress',
      6000,
    ),
    probeOllamaService(),
    probeDockerService(),
    measureTcpLatency('1.1.1.1', 443, 2000),
    scanGitRepos(rootsList),
  ]);

  const disks = parseDrivesData(disksRaw);
  const topApps = aggregateProcesses(procsRaw, 6);
  const ports = parseListeningPorts(portsRaw, 10);

  const services = [
    { name: 'jarvis-core', status: 'online', latencyMs: 2, detail: 'loopback' },
    {
      name: 'internet',
      status: netPing.ok ? 'online' : 'failed',
      latencyMs: netPing.latencyMs,
      detail: netPing.ok ? `${netPing.latencyMs}ms` : 'offline',
    },
    ollamaSvc,
    dockerSvc,
    {
      name: 'ai-cloud',
      status: process.env.GEMINI_API_KEY ? 'online' : 'offline',
      latencyMs: process.env.GEMINI_API_KEY ? 12 : 0,
      detail: process.env.GEMINI_API_KEY ? 'ready' : 'not set',
    },
    {
      name: 'voice-engine',
      status: process.env.GROQ_API_KEY || process.env.GEMINI_API_KEY ? 'online' : 'offline',
      latencyMs: process.env.GROQ_API_KEY || process.env.GEMINI_API_KEY ? 14 : 0,
      detail: process.env.GROQ_API_KEY || process.env.GEMINI_API_KEY ? 'ready' : 'not set',
    },
  ];

  const alerts = evaluateAlerts({ compute: fast, disks, gitRepos, services });

  const payload = {
    compute: fast,
    disks,
    topApps,
    ports,
    services,
    gitRepos,
    network: {
      latencyMs: netPing.ok ? netPing.latencyMs : null,
      online: netPing.ok,
      netMbps: fast.netMbps,
      adapter: fast.netAdapter,
    },
    alerts,
    collectedAt: new Date().toISOString(),
  };

  cachedWorkspace = { value: payload, at: Date.now(), rootsKey };
  return payload;
}
