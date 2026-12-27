import { spawn } from 'node:child_process';

export const DEFAULT_TIMEOUT_SEC = 60;
export const MAX_TIMEOUT_SEC = 600;
export const MAX_OUTPUT_BYTES = 20 * 1024;

export function getDefaultShell(platform = process.platform) {
  if (platform === 'win32') return 'powershell';
  if (platform === 'darwin') return 'zsh';
  return 'bash';
}

export function rewriteNpmForPowerShell(command) {
  const trimmed = String(command || '').trim();
  if (/^(npm|npx)(\s|$)/i.test(trimmed)) {
    return `cmd /c ${trimmed}`;
  }
  return trimmed;
}

export function capOutput(text, maxBytes = MAX_OUTPUT_BYTES) {
  const str = String(text ?? '');
  const buf = Buffer.from(str, 'utf8');
  if (buf.length <= maxBytes) return str;

  const omitted = buf.length - maxBytes;
  const headBytes = Math.floor(maxBytes * 0.6);
  const tailBytes = maxBytes - headBytes;
  const head = buf.subarray(0, headBytes).toString('utf8');
  const tail = buf.subarray(buf.length - tailBytes).toString('utf8');
  return `${head}\n... [truncated ${omitted} bytes] ...\n${tail}`;
}

function killProcessTree(child) {
  if (!child || !child.pid) return;
  if (process.platform === 'win32') {
    try {
      const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      });
      killer.unref();
    } catch {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
    }
  } else {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
    }
  }
}

export function runCommand({
  command,
  cwd,
  shell = getDefaultShell(),
  timeoutSec = DEFAULT_TIMEOUT_SEC,
  maxOutputBytes = MAX_OUTPUT_BYTES,
  signal,
} = {}) {
  const rawCommand = String(command || '').trim();
  const requestedShell = String(shell || '').toLowerCase();
  const validShells = ['powershell', 'cmd', 'wsl', 'zsh', 'bash', 'sh'];
  const normalizedShell = validShells.includes(requestedShell) ? requestedShell : getDefaultShell();
  const clampedTimeoutMs =
    Math.max(1, Math.min(MAX_TIMEOUT_SEC, Number(timeoutSec) || DEFAULT_TIMEOUT_SEC)) * 1000;

  const effectiveCommand =
    normalizedShell === 'powershell' && process.platform === 'win32'
      ? rewriteNpmForPowerShell(rawCommand)
      : rawCommand;

  let bin;
  let args;
  let windowsVerbatimArguments = false;
  if (normalizedShell === 'cmd') {
    bin = 'cmd.exe';
    args = ['/d', '/s', '/c', `"${effectiveCommand}"`];
    windowsVerbatimArguments = true;
  } else if (normalizedShell === 'wsl') {
    bin = 'wsl.exe';
    args = ['-e', 'bash', '-lc', effectiveCommand];
  } else if (normalizedShell === 'zsh') {
    bin = 'zsh';
    args = ['-lc', effectiveCommand];
  } else if (normalizedShell === 'bash') {
    bin = 'bash';
    args = ['-lc', effectiveCommand];
  } else if (normalizedShell === 'sh') {
    bin = 'sh';
    args = ['-c', effectiveCommand];
  } else {
    bin = 'powershell.exe';
    args = ['-NoProfile', '-NonInteractive', '-Command', effectiveCommand];
  }

  return new Promise((resolve) => {
    const startMs = Date.now();
    let timedOut = false;
    let aborted = false;
    let settled = false;
    const stdoutChunks = [];
    const stderrChunks = [];
    // Collect up to 4x cap in memory so head+tail truncation still sees the tail
    const collectLimit = Math.max(maxOutputBytes * 4, 128 * 1024);
    let stdoutLen = 0;
    let stderrLen = 0;

    const child = spawn(bin, args, {
      cwd: cwd || process.cwd(),
      detached: process.platform !== 'win32',
      windowsHide: true,
      windowsVerbatimArguments,
      env: { ...process.env },
    });

    const finish = (exitCode) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      const stdoutRaw = Buffer.concat(stdoutChunks).toString('utf8');
      const stderrRaw = Buffer.concat(stderrChunks).toString('utf8');
      resolve({
        command: effectiveCommand,
        cwd: cwd || process.cwd(),
        shell: normalizedShell,
        exitCode: typeof exitCode === 'number' ? exitCode : -1,
        stdout: capOutput(stdoutRaw, maxOutputBytes),
        stderr: capOutput(stderrRaw, maxOutputBytes),
        durationMs: Date.now() - startMs,
        timedOut,
        aborted,
      });
    };

    const onAbort = () => {
      aborted = true;
      killProcessTree(child);
      setTimeout(() => finish(-1), 400);
    };

    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }

    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child);
      setTimeout(() => finish(-1), 400);
    }, clampedTimeoutMs);

    child.stdout?.on('data', (chunk) => {
      if (stdoutLen < collectLimit) {
        stdoutChunks.push(chunk);
        stdoutLen += chunk.length;
      } else {
        // Keep sliding tail if huge stream
        stdoutChunks.push(chunk);
        if (stdoutChunks.length > 64) {
          stdoutChunks.splice(16, 16);
        }
      }
    });

    child.stderr?.on('data', (chunk) => {
      if (stderrLen < collectLimit) {
        stderrChunks.push(chunk);
        stderrLen += chunk.length;
      }
    });

    child.on('error', (err) => {
      stderrChunks.push(Buffer.from(String(err?.message || err), 'utf8'));
      finish(-1);
    });

    child.on('close', (code) => {
      finish(code);
    });
  });
}
