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
  voiceLanguage: 'auto',
  voicePreset: 'auto',
  perfMode: 'balanced',
  computerUseMode: 'drive',
  humanMouse: true,
  cameraGestures: false,
  cameraFistAction: 'close',
  cameraSwipeAction: 'windows',
  cameraShowRadar: true,
  cameraTwoHands: false,
  cameraFeel: 'smooth',
  cameraDeviceId: '',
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
  const rawModel = typeof raw.model === 'string' && raw.model.trim()
    ? raw.model.trim().replace(/^models\//, '')
    : DEFAULT_AGENT_SETTINGS.model;
  const model = /^gemini-2\.5-flash(-lite)?$/i.test(rawModel) ? DEFAULT_AGENT_SETTINGS.model : rawModel;
  const timeoutNum = Number(raw.commandTimeoutSec);
  const commandTimeoutSec = Number.isFinite(timeoutNum)
    ? Math.max(5, Math.min(600, Math.round(timeoutNum)))
    : DEFAULT_AGENT_SETTINGS.commandTimeoutSec;
  const speakReplies = typeof raw.speakReplies === 'boolean' ? raw.speakReplies : DEFAULT_AGENT_SETTINGS.speakReplies;
  const voiceLanguage = ['auto', 'ar', 'en'].includes(String(raw.voiceLanguage || '').toLowerCase())
    ? String(raw.voiceLanguage).toLowerCase()
    : DEFAULT_AGENT_SETTINGS.voiceLanguage;
  const voicePreset = ['auto', 'shakir', 'salma', 'andrew', 'hamed', 'ryan', 'system'].includes(String(raw.voicePreset || '').toLowerCase())
    ? String(raw.voicePreset).toLowerCase()
    : DEFAULT_AGENT_SETTINGS.voicePreset;
  const perfMode = ['eco', 'balanced', 'high'].includes(String(raw.perfMode || '').toLowerCase())
    ? String(raw.perfMode).toLowerCase()
    : DEFAULT_AGENT_SETTINGS.perfMode;
  const computerUseMode = ['off', 'confirm', 'drive'].includes(String(raw.computerUseMode || '').toLowerCase())
    ? String(raw.computerUseMode).toLowerCase()
    : DEFAULT_AGENT_SETTINGS.computerUseMode;
  const humanMouse = typeof raw.humanMouse === 'boolean' ? raw.humanMouse : DEFAULT_AGENT_SETTINGS.humanMouse;
  const cameraGestures = typeof raw.cameraGestures === 'boolean' ? raw.cameraGestures : DEFAULT_AGENT_SETTINGS.cameraGestures;
  const cameraFistAction = ['close', 'minimize'].includes(String(raw.cameraFistAction || '').toLowerCase())
    ? String(raw.cameraFistAction).toLowerCase()
    : DEFAULT_AGENT_SETTINGS.cameraFistAction;
  const cameraSwipeAction = ['windows', 'desktops'].includes(String(raw.cameraSwipeAction || '').toLowerCase())
    ? String(raw.cameraSwipeAction).toLowerCase()
    : DEFAULT_AGENT_SETTINGS.cameraSwipeAction;
  const cameraShowRadar = typeof raw.cameraShowRadar === 'boolean' ? raw.cameraShowRadar : DEFAULT_AGENT_SETTINGS.cameraShowRadar;
  const cameraTwoHands = typeof raw.cameraTwoHands === 'boolean' ? raw.cameraTwoHands : DEFAULT_AGENT_SETTINGS.cameraTwoHands;
  const cameraFeel = ['smooth', 'fast', 'relaxed'].includes(String(raw.cameraFeel || '').toLowerCase())
    ? String(raw.cameraFeel).toLowerCase()
    : DEFAULT_AGENT_SETTINGS.cameraFeel;
  const cameraDeviceId = typeof raw.cameraDeviceId === 'string' ? raw.cameraDeviceId.trim() : '';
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
    voiceLanguage,
    voicePreset,
    perfMode,
    computerUseMode,
    humanMouse,
    cameraGestures,
    cameraFistAction,
    cameraSwipeAction,
    cameraShowRadar,
    cameraTwoHands,
    cameraFeel,
    cameraDeviceId,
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
