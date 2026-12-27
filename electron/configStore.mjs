import fs from 'node:fs';
import path from 'node:path';
import { getDefaultRoot } from './agent/workspace.mjs';

const SECRET_KEYS = ['geminiKey', 'groqKey'];
const PLAIN_KEYS = ['provider', 'ollamaUrl', 'ollamaModel'];

export const DEFAULT_AGENT_SETTINGS = {
  roots: [getDefaultRoot()],
  activeCwd: '',
  model: 'gemini-3.5-flash-lite',
  commandTimeoutSec: 60,
  speakReplies: true,
  clapWake: true,
  clapSensitivity: 'medium',
  clapAutoCall: true,
  openAtLogin: false,
};

function normalizeAgentSettings(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_AGENT_SETTINGS, roots: [...DEFAULT_AGENT_SETTINGS.roots] };
  }
  const roots = Array.isArray(raw.roots)
    ? raw.roots.map((r) => String(r || '').trim()).filter(Boolean)
    : [];
  const activeCwd = typeof raw.activeCwd === 'string' ? raw.activeCwd.trim() : '';
  const model = typeof raw.model === 'string' && raw.model.trim()
    ? raw.model.trim().replace(/^models\//, '')
    : DEFAULT_AGENT_SETTINGS.model;
  const timeoutNum = Number(raw.commandTimeoutSec);
  const commandTimeoutSec = Number.isFinite(timeoutNum)
    ? Math.max(5, Math.min(600, Math.round(timeoutNum)))
    : DEFAULT_AGENT_SETTINGS.commandTimeoutSec;
  const speakReplies = typeof raw.speakReplies === 'boolean' ? raw.speakReplies : DEFAULT_AGENT_SETTINGS.speakReplies;
  const clapWake = typeof raw.clapWake === 'boolean' ? raw.clapWake : DEFAULT_AGENT_SETTINGS.clapWake;
  const clapSensitivity = ['low', 'medium', 'high'].includes(String(raw.clapSensitivity || '').toLowerCase())
    ? String(raw.clapSensitivity).toLowerCase()
    : DEFAULT_AGENT_SETTINGS.clapSensitivity;
  const clapAutoCall = typeof raw.clapAutoCall === 'boolean' ? raw.clapAutoCall : DEFAULT_AGENT_SETTINGS.clapAutoCall;
  const openAtLogin = typeof raw.openAtLogin === 'boolean' ? raw.openAtLogin : DEFAULT_AGENT_SETTINGS.openAtLogin;

  return {
    roots: roots.length ? roots : [...DEFAULT_AGENT_SETTINGS.roots],
    activeCwd,
    model,
    commandTimeoutSec,
    speakReplies,
    clapWake,
    clapSensitivity,
    clapAutoCall,
    openAtLogin,
  };
}

export function loadDesktopAiConfig(filePath, decryptFn = null) {
  try {
    if (!fs.existsSync(filePath)) return {};
    const raw = fs.readFileSync(filePath, 'utf8');
    if (!raw.trim()) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};

    const result = {};
    for (const key of PLAIN_KEYS) {
      if (typeof parsed[key] === 'string') {
        result[key] = parsed[key];
      }
    }

    for (const key of SECRET_KEYS) {
      const entry = parsed[key];
      if (!entry) continue;
      if (typeof entry === 'string') {
        result[key] = entry;
      } else if (entry && typeof entry === 'object' && entry.encrypted && typeof entry.value === 'string') {
        if (typeof decryptFn === 'function') {
          try {
            result[key] = decryptFn(entry.value);
          } catch {
            result[key] = '';
          }
        }
      }
    }

    if (parsed.agent && typeof parsed.agent === 'object') {
      result.agent = normalizeAgentSettings(parsed.agent);
    }

    return result;
  } catch {
    return {};
  }
}

export function saveDesktopAiConfig(filePath, config = {}, encryptFn = null) {
  const safeConfig = config && typeof config === 'object' ? config : {};
  const payload = {};

  for (const key of PLAIN_KEYS) {
    if (typeof safeConfig[key] === 'string') {
      payload[key] = safeConfig[key];
    }
  }

  for (const key of SECRET_KEYS) {
    const val = typeof safeConfig[key] === 'string' ? safeConfig[key] : '';
    if (!val) {
      payload[key] = '';
      continue;
    }
    if (typeof encryptFn === 'function') {
      payload[key] = {
        encrypted: true,
        value: encryptFn(val),
      };
    } else {
      payload[key] = val;
    }
  }

  if (safeConfig.agent && typeof safeConfig.agent === 'object') {
    payload.agent = normalizeAgentSettings(safeConfig.agent);
  }

  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(payload, null, 2), 'utf8');
  return payload;
}
