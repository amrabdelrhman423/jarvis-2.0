import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function getDefaultRoot(platform = process.platform) {
  return platform === 'win32' ? 'D:\\' : os.homedir();
}

export const DEFAULT_ROOT = getDefaultRoot();

const SECRET_FILE_PATTERNS = [
  /^\.env(\..+)?$/i,
  /\.pem$/i,
  /\.key$/i,
  /\.pfx$/i,
  /\.p12$/i,
  /^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i,
  /credentials.*\.json$/i,
  /service[-_]?account.*\.json$/i,
  /\.npmrc$/i,
  /\.pypirc$/i,
  /\.netrc$/i,
];

export function isSecretFile(targetPath) {
  const base = path.basename(String(targetPath || ''));
  if (!base) return false;
  return SECRET_FILE_PATTERNS.some((re) => re.test(base));
}

function normalizeForCompare(p) {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function realpathOrParent(absPath) {
  const pending = [];
  let current = path.resolve(absPath);

  while (true) {
    try {
      const real = fs.realpathSync.native(current);
      return pending.length ? path.join(real, ...pending.reverse()) : real;
    } catch (err) {
      if (err && err.code !== 'ENOENT' && err.code !== 'ENOTDIR') {
        throw err;
      }
      const parent = path.dirname(current);
      if (parent === current) {
        return absPath;
      }
      pending.push(path.basename(current));
      current = parent;
    }
  }
}

function isInsideRoot(targetPath, rootPath) {
  const target = normalizeForCompare(targetPath);
  const root = normalizeForCompare(rootPath);
  if (target === root) return true;
  const rootWithSep = root.endsWith(path.sep) ? root : root + path.sep;
  return target.startsWith(rootWithSep);
}

export function normalizeRoots(roots) {
  const defaultRoot = getDefaultRoot();
  const input = Array.isArray(roots) && roots.length ? roots : [defaultRoot];
  const normalized = [];
  const seen = new Set();

  for (const raw of input) {
    const trimmed = String(raw || '').trim();
    if (!trimmed) continue;
    let resolved = path.resolve(trimmed);
    try {
      resolved = fs.realpathSync.native(resolved);
    } catch {
      // Root may not exist yet; keep path.resolve result
    }
    const key = normalizeForCompare(resolved);
    if (!seen.has(key)) {
      seen.add(key);
      normalized.push(resolved);
    }
  }

  return normalized.length ? normalized : [path.resolve(defaultRoot)];
}

export function createWorkspaceGuard({ roots = [getDefaultRoot()] } = {}) {
  const safeRoots = normalizeRoots(roots);

  function resolveInside(inputPath, { forWrite = false, allowSecret = false } = {}) {
    const raw = String(inputPath || '').trim();
    if (!raw) {
      throw new Error('Path is required');
    }

    const baseDir = safeRoots[0];
    const abs = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(baseDir, raw);
    const real = realpathOrParent(abs);

    if (!safeRoots.some((root) => isInsideRoot(real, root))) {
      throw new Error(`Path outside allowed folders: ${abs}`);
    }

    if (!allowSecret && isSecretFile(real)) {
      throw new Error(`Access to secret files is blocked: ${path.basename(real)}`);
    }

    if (forWrite && !allowSecret && isSecretFile(abs)) {
      throw new Error(`Access to secret files is blocked: ${path.basename(abs)}`);
    }

    return real;
  }

  return {
    roots: safeRoots,
    resolveInside,
    isInside(p) {
      try {
        resolveInside(p, { allowSecret: true });
        return true;
      } catch {
        return false;
      }
    },
  };
}
