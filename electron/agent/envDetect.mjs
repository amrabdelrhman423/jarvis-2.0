import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';

const CACHE_TTL_MS = 10 * 60 * 1000;
let cachedEnv = null;
let cachedAt = 0;

function runProbe(bin, args, timeoutMs = 8000) {
  return new Promise((resolve) => {
    try {
      execFile(
        bin,
        args,
        {
          timeout: timeoutMs,
          windowsHide: true,
          maxBuffer: 512 * 1024,
        },
        (err, stdout, stderr) => {
          const out = String(stdout || '').replace(/\u0000/g, '').trim();
          const errOut = String(stderr || '').replace(/\u0000/g, '').trim();
          resolve({
            ok: !err,
            stdout: out,
            stderr: errOut,
            combined: [out, errOut].filter(Boolean).join('\n').trim(),
          });
        },
      );
    } catch (err) {
      resolve({ ok: false, stdout: '', stderr: String(err?.message || err), combined: '' });
    }
  });
}

export function parseNodeVersion(text) {
  const m = String(text || '').match(/v?(\d+\.\d+\.\d+)/);
  return m ? `v${m[1]}` : null;
}

export function parseJavaVersion(text) {
  const m = String(text || '').match(/version\s+"([^"]+)"/i) || String(text || '').match(/openjdk\s+(\d[\w.+_-]*)/i);
  return m ? m[1] : null;
}

export function parseDartVersion(text) {
  const m = String(text || '').match(/Dart SDK version:\s*([^\s(]+)/i);
  return m ? m[1] : null;
}

export function parsePythonVersion(text) {
  const m = String(text || '').match(/Python\s+(\d+\.\d+\.\d+)/i);
  return m ? m[1] : null;
}

export function parseZshVersion(text) {
  const m = String(text || '').match(/zsh\s+([^\s(]+)/i);
  return m ? m[1] : null;
}

export function parseHomebrewVersion(text) {
  const m = String(text || '').match(/Homebrew\s+([^\s]+)/i);
  return m ? m[1] : null;
}

export function parsePyLauncherOutput(text) {
  const entries = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = line.match(/^\s*-V:([^\s*]+)\s*(\*)?\s+(.+?)\s*$/);
    if (m) {
      entries.push({
        version: m[1].trim(),
        isDefault: Boolean(m[2]),
        path: m[3].trim(),
      });
    }
  }
  return entries;
}

export function parseOllamaList(text) {
  const lines = String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length <= 1) return [];
  return lines
    .slice(1)
    .map((line) => {
      const parts = line.split(/\s{2,}/);
      return parts[0] || '';
    })
    .filter(Boolean);
}

export function detectPythonIssues({ pyEntries = [], pythonOnPath = '', localPythons = [], pathExistsFn = fs.existsSync } = {}) {
  const issues = [];
  for (const entry of pyEntries) {
    if (entry.path && !pathExistsFn(entry.path)) {
      issues.push(`py launcher points to missing Python ${entry.version} at ${entry.path}`);
    }
  }
  if (/WindowsApps\\python\.exe$/i.test(String(pythonOnPath || ''))) {
    issues.push('python on PATH resolves to the Microsoft Store stub (WindowsApps\\python.exe)');
  }
  if (localPythons.length && issues.length) {
    issues.push(`Working Python available at ${localPythons[0].path} (${localPythons[0].version})`);
  }
  return issues;
}

async function findLocalAppDataPythons() {
  const results = [];
  const base = process.env.LOCALAPPDATA
    ? path.join(process.env.LOCALAPPDATA, 'Programs', 'Python')
    : '';
  if (!base || !fs.existsSync(base)) return results;

  let dirs = [];
  try {
    dirs = fs.readdirSync(base, { withFileTypes: true }).filter((d) => d.isDirectory());
  } catch {
    return results;
  }

  for (const dir of dirs) {
    const exe = path.join(base, dir.name, 'python.exe');
    if (fs.existsSync(exe)) {
      const probe = await runProbe(exe, ['--version'], 5000);
      const m = probe.combined.match(/Python\s+(\d+\.\d+\.\d+)/i);
      results.push({
        version: m ? m[1] : dir.name,
        path: exe,
      });
    }
  }
  return results;
}

async function whereFirst(cmd) {
  const res = await runProbe('where.exe', [cmd], 4000);
  if (!res.ok || !res.stdout) return '';
  return res.stdout.split(/\r?\n/)[0].trim();
}

async function whichFirst(cmd) {
  const res = await runProbe('which', [cmd], 4000);
  if (!res.ok || !res.stdout) return '';
  return res.stdout.split(/\r?\n/)[0].trim();
}

async function detectPosixEnvironment() {
  const isMac = process.platform === 'darwin';
  const [
    zshRes,
    bashRes,
    swVersRes,
    nodeRes,
    npmRes,
    pyRes,
    pythonWhere,
    javaRes,
    dartRes,
    flutterWhere,
    gitRes,
    dockerRes,
    ollamaVerRes,
    ollamaListRes,
    codeWhere,
    adbWhere,
    gcloudWhere,
    brewWhere,
    brewVerRes,
    xcodeRes,
    goRes,
    dotnetRes,
    rustRes,
    clangRes,
    swiftRes,
  ] = await Promise.all([
    runProbe('zsh', ['--version'], 4000),
    runProbe('bash', ['--version'], 4000),
    isMac ? runProbe('sw_vers', ['-productVersion'], 4000) : Promise.resolve({ ok: false, stdout: '' }),
    runProbe('node', ['-v'], 4000),
    runProbe('npm', ['--version'], 6000),
    runProbe('python3', ['--version'], 4000),
    whichFirst('python3'),
    runProbe('java', ['-version'], 6000),
    runProbe('dart', ['--version'], 6000),
    whichFirst('flutter'),
    runProbe('git', ['--version'], 4000),
    runProbe('docker', ['--version'], 5000),
    runProbe('ollama', ['--version'], 5000),
    runProbe('ollama', ['list'], 5000),
    whichFirst('code'),
    whichFirst('adb'),
    whichFirst('gcloud'),
    whichFirst('brew'),
    runProbe('brew', ['--version'], 5000),
    isMac ? runProbe('xcode-select', ['-p'], 4000) : Promise.resolve({ ok: false, stdout: '' }),
    runProbe('go', ['version'], 3000),
    runProbe('dotnet', ['--version'], 3000),
    runProbe('rustc', ['--version'], 3000),
    runProbe('clang', ['--version'], 3000),
    isMac ? runProbe('swift', ['--version'], 4000) : Promise.resolve({ ok: false, stdout: '' }),
  ]);

  const zshVersion = parseZshVersion(zshRes.combined);
  const bashMatch = String(bashRes.combined || '').match(/version\s+([^\s(]+)/i);
  const bashVersion = bashMatch ? bashMatch[1] : null;
  const macosVersion = isMac && swVersRes.ok && swVersRes.stdout ? swVersRes.stdout.trim() : null;
  const pyVersion = parsePythonVersion(pyRes.combined);
  const swiftMatch = String(swiftRes.combined || '').match(/Swift version\s+([^\s(]+)/i);

  const runtimes = {
    node: parseNodeVersion(nodeRes.combined),
    npm: npmRes.ok ? npmRes.stdout.split(/\r?\n/)[0].trim() : null,
    python: pyVersion,
    pythonPath: pyVersion ? pythonWhere || null : null,
    java: parseJavaVersion(javaRes.combined),
    dart: parseDartVersion(dartRes.combined),
    flutter: flutterWhere ? path.dirname(path.dirname(flutterWhere)) : null,
    go: goRes.ok ? goRes.stdout.split(/\r?\n/)[0].trim() : null,
    dotnet: dotnetRes.ok ? dotnetRes.stdout.split(/\r?\n/)[0].trim() : null,
    rust: rustRes.ok ? rustRes.stdout.split(/\r?\n/)[0].trim() : null,
    gcc: clangRes.ok ? clangRes.stdout.split(/\r?\n/)[0].trim() : null,
    swift: swiftMatch ? swiftMatch[1] : null,
  };

  const gitMatch = gitRes.combined.match(/git version\s+([^\s]+)/i);
  const dockerMatch = dockerRes.combined.match(/Docker version\s+([^,\s]+)/i);
  const ollamaMatch = ollamaVerRes.combined.match(/version is\s+([^\s]+)/i);
  const hasMacVsCodeApp = isMac && fs.existsSync('/Applications/Visual Studio Code.app');

  const tools = {
    git: gitMatch ? gitMatch[1] : null,
    docker: dockerMatch ? dockerMatch[1] : null,
    ollama: ollamaMatch ? ollamaMatch[1] : null,
    vscode: Boolean(codeWhere || hasMacVsCodeApp),
    adb: Boolean(adbWhere),
    gcloud: Boolean(gcloudWhere),
    homebrew: parseHomebrewVersion(brewVerRes.combined) || (brewWhere ? 'installed' : null),
    xcodeCli: isMac ? Boolean(xcodeRes.ok && xcodeRes.stdout) : false,
  };

  const ollamaModels = ollamaListRes.ok ? parseOllamaList(ollamaListRes.stdout) : [];

  const shell = {
    defaultShell: isMac ? 'zsh' : 'bash',
    zshVersion,
    bashVersion,
    macosVersion,
    cmdAvailable: false,
    wslDistros: [],
  };

  const issues = [];
  if (isMac && !tools.xcodeCli) {
    issues.push('Xcode Command Line Tools not detected (run "xcode-select --install" for git/clang)');
  }

  const summaryParts = [];
  if (runtimes.node) summaryParts.push(`Node ${runtimes.node}`);
  if (runtimes.python) summaryParts.push(`Py ${runtimes.python}`);
  if (runtimes.java) summaryParts.push(`Java ${runtimes.java}`);
  if (runtimes.dart) summaryParts.push(`Dart ${runtimes.dart}`);
  if (runtimes.swift) summaryParts.push(`Swift ${runtimes.swift}`);
  if (isMac && zshVersion) summaryParts.push(`zsh ${zshVersion}`);
  else if (bashVersion) summaryParts.push(`bash ${bashVersion}`);
  if (macosVersion) summaryParts.push(`macOS ${macosVersion}`);

  return {
    os: {
      platform: os.platform(),
      release: os.release(),
      arch: os.arch(),
      hostname: os.hostname(),
    },
    shell,
    runtimes,
    tools,
    ollamaModels,
    issues,
    summary: summaryParts.join(' · ') || `${os.platform()}/${os.arch()}`,
    detectedAt: new Date().toISOString(),
  };
}

export async function detectDevEnvironment({ force = false } = {}) {
  const now = Date.now();
  if (!force && cachedEnv && now - cachedAt < CACHE_TTL_MS) {
    return cachedEnv;
  }

  if (process.platform !== 'win32') {
    cachedEnv = await detectPosixEnvironment();
    cachedAt = now;
    return cachedEnv;
  }

  const [
    psVer,
    psPolicy,
    nodeRes,
    npmRes,
    pyRes,
    pythonWhere,
    localPythons,
    javaRes,
    dartRes,
    flutterWhere,
    gitRes,
    dockerRes,
    wslRes,
    ollamaVerRes,
    ollamaListRes,
    codeWhere,
    adbWhere,
    gcloudWhere,
    goRes,
    dotnetRes,
    rustRes,
    gccRes,
  ] = await Promise.all([
    runProbe('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '$PSVersionTable.PSVersion.ToString()'], 5000),
    runProbe('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Get-ExecutionPolicy'], 5000),
    runProbe('node', ['-v'], 4000),
    runProbe('cmd.exe', ['/d', '/s', '/c', 'npm --version'], 6000),
    runProbe('py', ['-0p'], 4000),
    whereFirst('python'),
    findLocalAppDataPythons(),
    runProbe('cmd.exe', ['/d', '/s', '/c', 'java -version 2>&1'], 6000),
    runProbe('cmd.exe', ['/d', '/s', '/c', 'dart --version 2>&1'], 6000),
    whereFirst('flutter'),
    runProbe('git', ['--version'], 4000),
    runProbe('cmd.exe', ['/d', '/s', '/c', 'docker --version 2>&1'], 5000),
    runProbe('cmd.exe', ['/d', '/s', '/c', 'wsl -l -q 2>&1'], 5000),
    runProbe('cmd.exe', ['/d', '/s', '/c', 'ollama --version 2>&1'], 5000),
    runProbe('cmd.exe', ['/d', '/s', '/c', 'ollama list 2>&1'], 5000),
    whereFirst('code'),
    whereFirst('adb'),
    whereFirst('gcloud'),
    runProbe('go', ['version'], 3000),
    runProbe('dotnet', ['--version'], 3000),
    runProbe('rustc', ['--version'], 3000),
    runProbe('gcc', ['--version'], 3000),
  ]);

  const pyEntries = parsePyLauncherOutput(pyRes.combined);
  const issues = detectPythonIssues({
    pyEntries,
    pythonOnPath: pythonWhere,
    localPythons,
  });

  const policy = psPolicy.stdout || 'Unknown';
  if (/restricted|undefined/i.test(policy)) {
    issues.push(`PowerShell execution policy is ${policy} (npm.ps1 blocked; use "cmd /c npm ...")`);
  }

  const runtimes = {
    node: parseNodeVersion(nodeRes.combined),
    npm: npmRes.ok ? npmRes.stdout.split(/\r?\n/)[0].trim() : null,
    python: localPythons[0]?.version || null,
    pythonPath: localPythons[0]?.path || null,
    java: parseJavaVersion(javaRes.combined),
    dart: parseDartVersion(dartRes.combined),
    flutter: flutterWhere ? path.dirname(path.dirname(flutterWhere)) : null,
    go: goRes.ok ? goRes.stdout.split(/\r?\n/)[0].trim() : null,
    dotnet: dotnetRes.ok ? dotnetRes.stdout.split(/\r?\n/)[0].trim() : null,
    rust: rustRes.ok ? rustRes.stdout.split(/\r?\n/)[0].trim() : null,
    gcc: gccRes.ok ? gccRes.stdout.split(/\r?\n/)[0].trim() : null,
  };

  const gitMatch = gitRes.combined.match(/git version\s+([^\s]+)/i);
  const dockerMatch = dockerRes.combined.match(/Docker version\s+([^,\s]+)/i);
  const ollamaMatch = ollamaVerRes.combined.match(/version is\s+([^\s]+)/i);

  const tools = {
    git: gitMatch ? gitMatch[1] : null,
    docker: dockerMatch ? dockerMatch[1] : null,
    ollama: ollamaMatch ? ollamaMatch[1] : null,
    vscode: Boolean(codeWhere),
    adb: Boolean(adbWhere),
    gcloud: Boolean(gcloudWhere),
  };

  const wslDistros = wslRes.ok
    ? wslRes.stdout
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter((s) => s && !/windows subsystem/i.test(s))
    : [];

  const ollamaModels = ollamaListRes.ok ? parseOllamaList(ollamaListRes.stdout) : [];

  const shell = {
    defaultShell: 'PowerShell',
    powershellVersion: psVer.stdout || null,
    executionPolicy: policy,
    cmdAvailable: true,
    wslDistros,
  };

  const summaryParts = [];
  if (runtimes.node) summaryParts.push(`Node ${runtimes.node}`);
  if (runtimes.python) summaryParts.push(`Py ${runtimes.python}`);
  if (runtimes.java) summaryParts.push(`Java ${runtimes.java}`);
  if (runtimes.dart) summaryParts.push(`Dart ${runtimes.dart}`);
  if (shell.powershellVersion) summaryParts.push(`PS ${shell.powershellVersion.split('.').slice(0, 2).join('.')}`);

  cachedEnv = {
    os: {
      platform: os.platform(),
      release: os.release(),
      arch: os.arch(),
      hostname: os.hostname(),
    },
    shell,
    runtimes,
    tools,
    ollamaModels,
    issues,
    summary: summaryParts.join(' · ') || `${os.platform()}/${os.arch()}`,
    detectedAt: new Date().toISOString(),
  };
  cachedAt = now;
  return cachedEnv;
}
