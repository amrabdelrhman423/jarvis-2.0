import {
  app,
  BrowserWindow,
  dialog,
  globalShortcut,
  Tray,
  Menu,
  ipcMain,
  nativeImage,
  safeStorage,
  screen,
  session,
  shell,
  systemPreferences,
} from 'electron';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAppServer, loadDotEnv, setRuntimeOptions } from '../server/server.mjs';
import { DEFAULT_AGENT_SETTINGS, loadDesktopAiConfig, saveDesktopAiConfig } from './configStore.mjs';
import { createAgentService } from './agent/agentService.mjs';
import { createWorkspaceGuard, getDefaultRoot } from './agent/workspace.mjs';
import { grabActiveWindow, mouseClick, mouseScroll, moveWindowFast, moveWindowTo, performWindowAction, setDisplayMetrics } from './agent/computerUse.mjs';
import { runComputerSkill } from './agent/computerSkills.mjs';
import { shutdownWinInputHelper, warmUpWinInputHelper } from './agent/winInputHelper.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const ICON_PATH = path.join(__dirname, 'icon.png');
const IS_MAC = process.platform === 'darwin';
const HOTKEY_LABEL = IS_MAC ? 'Cmd+Opt+J' : 'Ctrl+Alt+J';
const GLOBAL_HOTKEY = 'CommandOrControl+Alt+J';
const PTT_HOTKEY = 'CommandOrControl+Alt+Space';
const KILL_HOTKEY = 'CommandOrControl+Alt+K';

const isSmokeTest = process.argv.includes('--smoke-test');
const startHidden = process.argv.includes('--hidden');

// Keep Web Audio capture & timers running reliably while window is hidden in tray
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');

let mainWindow = null;
let overlayWindow = null;
let server = null;
let tray = null;
let agentService = null;
let isQuitting = false;
let hiddenForComputerUse = false;
let overlayTaskActive = false;

function sendCursorOverlay(cmd) {
  if (!overlayWindow || overlayWindow.isDestroyed()) return;
  try {
    overlayWindow.webContents.send('overlay:cmd', cmd);
  } catch {
    // ignore overlay errors
  }
}

function setOverlayVisible(visible) {
  if (!overlayWindow || overlayWindow.isDestroyed()) return;
  try {
    if (typeof overlayWindow.setOpacity === 'function') {
      overlayWindow.setOpacity(visible ? 1 : 0);
    }
  } catch {
    // ignore opacity errors
  }
}

function syncPrimaryDisplayMetrics() {
  try {
    const primary = screen.getPrimaryDisplay();
    if (!primary?.bounds) return;
    setDisplayMetrics({
      width: primary.bounds.width,
      height: primary.bounds.height,
      scaleFactor: primary.scaleFactor || 1,
    });
    if (overlayWindow && !overlayWindow.isDestroyed()) {
      overlayWindow.setBounds(primary.bounds);
    }
  } catch {
    // ignore display query errors
  }
}

function createCursorOverlay() {
  if (isSmokeTest) return;
  const primary = screen.getPrimaryDisplay();
  const bounds = primary.bounds;
  setDisplayMetrics({
    width: bounds.width,
    height: bounds.height,
    scaleFactor: primary.scaleFactor || 1,
  });
  overlayWindow = new BrowserWindow({
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    transparent: true,
    frame: false,
    hasShadow: false,
    focusable: false,
    resizable: false,
    movable: false,
    skipTaskbar: true,
    type: IS_MAC ? 'panel' : 'toolbar',
    show: true,
    webPreferences: {
      preload: path.join(__dirname, 'preloadOverlay.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  overlayWindow.setIgnoreMouseEvents(true, { forward: true });
  overlayWindow.setAlwaysOnTop(true, 'screen-saver');
  if (typeof overlayWindow.setVisibleOnAllWorkspaces === 'function') {
    overlayWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  }
  overlayWindow.loadFile(path.join(__dirname, 'cursorOverlay.html'));
  overlayWindow.on('closed', () => {
    overlayWindow = null;
  });
}

async function hideForComputerUse() {
  overlayTaskActive = true;
  sendCursorOverlay({ type: 'task_start', label: 'JARVIS · ACTIVE', text: 'Working on your task…' });
  if (hiddenForComputerUse || !mainWindow || mainWindow.isDestroyed() || !mainWindow.isVisible()) return;
  hiddenForComputerUse = true;
  mainWindow.hide();
  if (IS_MAC) {
    // Yield foreground focus to the previous visible app while keeping the Jarvis cursor overlay visible
    await new Promise((resolve) => {
      execFile(
        'osascript',
        [
          '-e',
          'tell application "System Events" to set frontmost of first process whose visible is true and name is not "Jarvis 2.0" and name is not "Electron" to true',
        ],
        { timeout: 1500 },
        () => resolve(),
      );
    });
  }
  await new Promise((r) => setTimeout(r, IS_MAC ? 150 : 90));
}

function restoreAfterComputerUse({ summaryText = '', immediateHide = false } = {}) {
  const wasActive = overlayTaskActive || hiddenForComputerUse;
  overlayTaskActive = false;
  if (wasActive) {
    if (immediateHide) {
      sendCursorOverlay({ type: 'hide' });
    } else {
      sendCursorOverlay({
        type: 'task_end',
        label: 'JARVIS · DONE',
        text: summaryText || 'Task complete ✓',
        holdMs: 3200,
      });
    }
  }
  if (!hiddenForComputerUse) return;
  hiddenForComputerUse = false;
  if (IS_MAC && typeof app.show === 'function') {
    app.show();
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
}

function getConfigPath() {
  return path.join(app.getPath('userData'), 'ai-config.json');
}

function getEncryptFn() {
  if (safeStorage.isEncryptionAvailable()) {
    return (plainText) => safeStorage.encryptString(plainText).toString('base64');
  }
  return null;
}

function getDecryptFn() {
  if (safeStorage.isEncryptionAvailable()) {
    return (base64Value) => safeStorage.decryptString(Buffer.from(base64Value, 'base64'));
  }
  return null;
}

function loadAppIcon() {
  try {
    const img = nativeImage.createFromPath(ICON_PATH);
    return img.isEmpty() ? undefined : img;
  } catch {
    return undefined;
  }
}

function toggleWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isVisible() && mainWindow.isFocused()) {
    mainWindow.hide();
  } else {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
}

async function startLocalServer() {
  server = createAppServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });
  const addr = server.address();
  return `http://127.0.0.1:${addr.port}`;
}

function createWindow(url) {
  const icon = loadAppIcon();
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 1024,
    minHeight: 680,
    frame: false,
    show: false,
    backgroundColor: '#020a07',
    title: 'Jarvis 2.0',
    icon,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url: targetUrl }) => {
    if (/^https?:/i.test(targetUrl)) {
      shell.openExternal(targetUrl);
    }
    return { action: 'deny' };
  });

  mainWindow.on('show', () => {
    hiddenForComputerUse = false;
  });

  mainWindow.on('maximize', () => {
    mainWindow?.webContents.send('win:maximized-changed', true);
  });

  mainWindow.on('unmaximize', () => {
    mainWindow?.webContents.send('win:maximized-changed', false);
  });

  mainWindow.on('close', (event) => {
    if (!isQuitting && !isSmokeTest) {
      event.preventDefault();
      mainWindow.hide();
    }
  });

  if (!isSmokeTest && !startHidden) {
    mainWindow.once('ready-to-show', () => {
      mainWindow?.show();
    });
  }

  mainWindow.loadURL(url);
}

function createTray() {
  const baseIcon = loadAppIcon();
  if (!baseIcon) return;
  const iconSize = IS_MAC ? 18 : 16;
  const trayIcon = baseIcon.resize({ width: iconSize, height: iconSize });
  tray = new Tray(trayIcon);
  tray.setToolTip(`Jarvis 2.0 HUD (${HOTKEY_LABEL})`);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      {
        label: 'Show / Hide Jarvis',
        click: () => toggleWindow(),
      },
      { type: 'separator' },
      {
        label: 'Quit Jarvis',
        click: () => {
          isQuitting = true;
          app.quit();
        },
      },
    ]),
  );
  tray.on('click', () => toggleWindow());
}

function registerIpcHandlers() {
  ipcMain.on('win:minimize', () => {
    mainWindow?.minimize();
  });

  ipcMain.on('win:toggle-maximize', () => {
    if (!mainWindow) return;
    if (mainWindow.isMaximized()) {
      mainWindow.unmaximize();
    } else {
      mainWindow.maximize();
    }
  });

  ipcMain.on('win:close', () => {
    mainWindow?.hide();
  });

  ipcMain.handle('win:is-maximized', () => Boolean(mainWindow?.isMaximized()));

  ipcMain.handle('app:wake', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return { ok: false };
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    if (typeof mainWindow.moveTop === 'function') mainWindow.moveTop();
    if (IS_MAC) {
      try {
        app.focus({ steal: true });
      } catch {
        // ignore focus errors
      }
      mainWindow.focus();
    } else {
      // Hold alwaysOnTop briefly so Windows reliably brings the hidden window to the front
      mainWindow.setAlwaysOnTop(true, 'screen-saver');
      mainWindow.focus();
      setTimeout(() => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.setAlwaysOnTop(false);
        }
      }, 180);
    }
    return { ok: true };
  });

  ipcMain.handle('app:get-autostart', () => {
    try {
      const settings = app.getLoginItemSettings();
      return { openAtLogin: Boolean(settings.openAtLogin), isPackaged: app.isPackaged };
    } catch {
      return { openAtLogin: false, isPackaged: app.isPackaged };
    }
  });

  ipcMain.handle('app:set-autostart', (_event, enabled) => {
    const flag = Boolean(enabled);
    try {
      app.setLoginItemSettings({
        openAtLogin: flag,
        openAsHidden: flag,
        args: flag ? ['--hidden'] : [],
      });
    } catch {
      // Ignore login item errors in unsigned dev shells
    }
    const existing = loadDesktopAiConfig(getConfigPath(), getDecryptFn());
    const nextAgent = { ...(existing.agent || DEFAULT_AGENT_SETTINGS), openAtLogin: flag };
    saveDesktopAiConfig(getConfigPath(), { ...existing, agent: nextAgent }, getEncryptFn());
    return { ok: true, openAtLogin: flag };
  });

  ipcMain.handle('config:load', () => loadDesktopAiConfig(getConfigPath(), getDecryptFn()));

  ipcMain.handle('config:save', async (_event, config) => {
    const existing = loadDesktopAiConfig(getConfigPath(), getDecryptFn());
    const merged = { ...existing, ...(config || {}) };
    saveDesktopAiConfig(getConfigPath(), merged, getEncryptFn());
    let keyChanged = false;
    if (typeof merged.geminiKey === 'string' && merged.geminiKey !== process.env.GEMINI_API_KEY) {
      if (merged.geminiKey) process.env.GEMINI_API_KEY = merged.geminiKey;
      else delete process.env.GEMINI_API_KEY;
      keyChanged = true;
    }
    if (typeof merged.groqKey === 'string' && merged.groqKey !== process.env.GROQ_API_KEY) {
      if (merged.groqKey) process.env.GROQ_API_KEY = merged.groqKey;
      else delete process.env.GROQ_API_KEY;
    }
    if (keyChanged && agentService) {
      await agentService.reset();
    }
    return { ok: true };
  });

  ipcMain.handle('agent:status', () => {
    if (!agentService) {
      return {
        hasGeminiKey: Boolean(process.env.GEMINI_API_KEY),
        hasGroqKey: Boolean(process.env.GROQ_API_KEY),
        ...DEFAULT_AGENT_SETTINGS,
      };
    }
    return agentService.getStatus();
  });

  ipcMain.handle('agent:pick-folder', async () => {
    if (!mainWindow || mainWindow.isDestroyed()) return { canceled: true };
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Select Active Project Folder',
      defaultPath: agentService?.getSettings().activeCwd || getDefaultRoot(),
      properties: ['openDirectory'],
    });
    if (result.canceled || !result.filePaths?.length) {
      return { canceled: true };
    }
    const chosen = result.filePaths[0];
    if (agentService) {
      const updated = await agentService.updateSettings({ activeCwd: chosen });
      const existing = loadDesktopAiConfig(getConfigPath(), getDecryptFn());
      saveDesktopAiConfig(getConfigPath(), { ...existing, agent: updated }, getEncryptFn());
      return { canceled: false, path: chosen, settings: updated };
    }
    return { canceled: false, path: chosen };
  });

  ipcMain.handle('agent:set-active-cwd', async (_event, dir) => {
    if (!agentService || typeof dir !== 'string' || !dir.trim()) {
      return { ok: false, error: 'Invalid folder path' };
    }
    const updated = await agentService.updateSettings({ activeCwd: dir.trim() });
    const existing = loadDesktopAiConfig(getConfigPath(), getDecryptFn());
    saveDesktopAiConfig(getConfigPath(), { ...existing, agent: updated }, getEncryptFn());
    return { ok: true, settings: updated };
  });

  ipcMain.handle('agent:open-vscode', (_event, dir) => {
    if (typeof dir !== 'string' || !dir.trim()) {
      return { ok: false, error: 'Invalid folder path' };
    }
    try {
      const roots = agentService?.getSettings().roots || [getDefaultRoot()];
      const guard = createWorkspaceGuard({ roots });
      const resolved = guard.resolveInside(dir.trim(), { allowSecret: true });
      let child;
      if (process.platform === 'win32') {
        child = spawn('cmd.exe', ['/d', '/s', '/c', 'code', resolved], {
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
        });
      } else if (IS_MAC) {
        const hasCodeCli = fs.existsSync('/usr/local/bin/code') || fs.existsSync('/opt/homebrew/bin/code');
        child = hasCodeCli
          ? spawn('code', [resolved], { detached: true, stdio: 'ignore' })
          : spawn('open', ['-a', 'Visual Studio Code', resolved], { detached: true, stdio: 'ignore' });
      } else {
        child = spawn('code', [resolved], { detached: true, stdio: 'ignore' });
      }
      child.unref();
      return { ok: true, path: resolved };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle('agent:send', (_event, text) => {
    if (!agentService) return { ok: false, error: 'Agent service not initialized' };
    return agentService.send(text);
  });

  ipcMain.handle('agent:approve', (_event, payload) => {
    if (!agentService) return { ok: false, error: 'Agent service not initialized' };
    return agentService.respondApproval(payload?.id, Boolean(payload?.approved));
  });

  ipcMain.handle('agent:cancel', () => {
    if (!agentService) return { ok: false };
    return agentService.cancel();
  });

  ipcMain.handle('agent:reset', () => {
    if (!agentService) return { ok: false };
    return agentService.reset();
  });

  ipcMain.handle('agent:sessions:list', () => {
    if (!agentService) return [];
    return agentService.listSessions();
  });

  ipcMain.handle('agent:sessions:active', () => {
    if (!agentService) return [];
    return agentService.getActiveMessages();
  });

  ipcMain.handle('agent:sessions:select', (_event, id) => {
    if (!agentService) return { ok: false };
    return agentService.selectSession(id);
  });

  ipcMain.handle('agent:env', (_event, opts) => {
    if (!agentService) return null;
    return agentService.getEnvironment(opts);
  });

  ipcMain.handle('agent:settings:get', () => {
    if (!agentService) return { ...DEFAULT_AGENT_SETTINGS };
    return agentService.getSettings();
  });

  ipcMain.handle('agent:settings:set', async (_event, patch) => {
    if (!agentService) return { ...DEFAULT_AGENT_SETTINGS };
    const updated = await agentService.updateSettings(patch);
    const existing = loadDesktopAiConfig(getConfigPath(), getDecryptFn());
    saveDesktopAiConfig(getConfigPath(), { ...existing, agent: updated }, getEncryptFn());
    return updated;
  });

  ipcMain.handle('computer:permissions', () => {
    if (!IS_MAC) {
      return { platform: process.platform, screen: 'granted', accessibility: true };
    }
    let screen = 'unknown';
    let accessibility = false;
    try {
      screen = systemPreferences.getMediaAccessStatus('screen');
    } catch {
      // ignore
    }
    try {
      accessibility = Boolean(systemPreferences.isTrustedAccessibilityClient(false));
    } catch {
      // ignore
    }
    return { platform: 'darwin', screen, accessibility };
  });

  ipcMain.handle('computer:open-permission', async (_event, kind) => {
    if (!IS_MAC) return { ok: false };
    const url =
      kind === 'screen'
        ? 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture'
        : 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility';
    if (kind === 'accessibility') {
      try {
        systemPreferences.isTrustedAccessibilityClient(true);
      } catch {
        // ignore
      }
    }
    await shell.openExternal(url);
    return { ok: true };
  });

  ipcMain.handle('computer:demo-mouse', async () => {
    return await runComputerSkill('demo_virtual_mouse', {}, { onCursorEvent: sendCursorOverlay });
  });

  let lastFastMove = { hwnd: '', x: -99999, y: -99999, ts: 0 };

  ipcMain.handle('gesture:window-grab', async () => {
    lastFastMove = { hwnd: '', x: -99999, y: -99999, ts: 0 };
    return await grabActiveWindow();
  });

  ipcMain.handle('gesture:window-move', async (_event, payload) => {
    return await moveWindowTo(payload || {});
  });

  ipcMain.on('gesture:window-move-fast', (_event, payload) => {
    if (!payload || !payload.hwnd) return;
    const x = Math.round(Number(payload.x) || 0);
    const y = Math.round(Number(payload.y) || 0);
    const now = Date.now();
    if (
      payload.hwnd === lastFastMove.hwnd &&
      Math.abs(x - lastFastMove.x) < 2 &&
      Math.abs(y - lastFastMove.y) < 2
    ) {
      return;
    }
    if (now - lastFastMove.ts < 12 && payload.hwnd === lastFastMove.hwnd) return;
    lastFastMove = { hwnd: payload.hwnd, x, y, ts: now };
    moveWindowFast({ hwnd: payload.hwnd, x, y, width: payload.width || 0, height: payload.height || 0 });
  });

  ipcMain.handle('gesture:window-action', async (_event, payload) => {
    return await performWindowAction(payload?.action, { hwnd: payload?.hwnd || '' });
  });

  ipcMain.handle('gesture:air-scroll', async (_event, payload) => {
    return await mouseScroll({ deltaY: payload?.deltaY ?? -4, human: false });
  });

  ipcMain.handle('gesture:air-click', async (_event, payload) => {
    const primary = screen.getPrimaryDisplay();
    const b = primary?.bounds || { x: 0, y: 0, width: 1920, height: 1080 };
    setDisplayMetrics({ width: b.width, height: b.height, scaleFactor: primary?.scaleFactor || 1 });
    let tx = Math.round(Number(payload?.x) || 0);
    let ty = Math.round(Number(payload?.y) || 0);
    if (typeof payload?.normX === 'number' && typeof payload?.normY === 'number') {
      tx = Math.round(b.x + Math.max(0, Math.min(1, payload.normX)) * b.width);
      ty = Math.round(b.y + Math.max(0, Math.min(1, payload.normY)) * b.height);
    }
    tx = Math.max(b.x + 2, Math.min(b.x + b.width - 2, tx));
    ty = Math.max(b.y + 2, Math.min(b.y + b.height - 2, ty));
    return await mouseClick({
      x: tx,
      y: ty,
      button: payload?.button === 'right' ? 'right' : 'left',
      doubleClick: Boolean(payload?.doubleClick),
      human: false,
      restoreCursor: false,
    });
  });

  ipcMain.on('gesture:overlay', (_event, cmd) => {
    sendCursorOverlay(cmd);
  });

  ipcMain.handle('gesture:camera-permission', async () => {
    warmUpWinInputHelper();
    if (IS_MAC && typeof systemPreferences?.askForMediaAccess === 'function') {
      const granted = await systemPreferences.askForMediaAccess('camera').catch(() => false);
      return granted
        ? { ok: true }
        : { ok: false, error: 'Camera permission denied in macOS System Settings.' };
    }
    return { ok: true };
  });
}

async function runSmokeTest() {
  const timeout = setTimeout(() => {
    console.error('ELECTRON_SMOKE_TIMEOUT');
    try {
      server?.close();
    } catch {
      // ignore
    }
    app.exit(1);
  }, 25000);

  try {
    await new Promise((resolve, reject) => {
      mainWindow.webContents.once('did-finish-load', resolve);
      mainWindow.webContents.once('did-fail-load', (_e, code, desc) => reject(new Error(`Load failed ${code}: ${desc}`)));
    });

    const result = await mainWindow.webContents.executeJavaScript(`
      (async () => {
        const hasBridge = Boolean(window.jarvisDesktop && window.jarvisDesktop.isDesktop);
        const hasAgent = Boolean(window.jarvisDesktop && window.jarvisDesktop.agent);
        const res = await fetch('/api/metrics');
        const metrics = await res.json();
        const env = hasAgent ? await window.jarvisDesktop.agent.getEnvironment() : null;
        return {
          hasBridge,
          hasAgent,
          status: res.status,
          cpuType: typeof metrics.cpu,
          memType: typeof metrics.mem,
          nodeVersion: env?.runtimes?.node || null,
        };
      })()
    `);

    clearTimeout(timeout);
    if (
      result?.hasBridge &&
      result?.hasAgent &&
      result?.status === 200 &&
      result?.cpuType === 'number' &&
      result?.memType === 'number' &&
      /^v\d+/.test(String(result?.nodeVersion || ''))
    ) {
      console.log('ELECTRON_SMOKE_OK', result.nodeVersion);
      server?.close();
      app.exit(0);
    } else {
      console.error('ELECTRON_SMOKE_FAILED', JSON.stringify(result));
      server?.close();
      app.exit(1);
    }
  } catch (err) {
    clearTimeout(timeout);
    console.error('ELECTRON_SMOKE_ERROR', err instanceof Error ? err.message : String(err));
    try {
      server?.close();
    } catch {
      // ignore
    }
    app.exit(1);
  }
}

const hasLock = isSmokeTest ? true : app.requestSingleInstanceLock();
if (!hasLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });

  app.whenReady().then(async () => {
    loadDotEnv(app.getPath('userData'));
    const exeDir = path.dirname(app.getPath('exe'));
    loadDotEnv(exeDir);
    if (IS_MAC && app.isPackaged) {
      // Allow placing .env beside Jarvis 2.0.app on macOS
      loadDotEnv(path.resolve(exeDir, '..', '..', '..'));
    }
    loadDotEnv(ROOT_DIR);

    if (IS_MAC && !isSmokeTest && typeof systemPreferences?.askForMediaAccess === 'function') {
      systemPreferences.askForMediaAccess('microphone').catch(() => {});
    }

    const savedCfg = loadDesktopAiConfig(getConfigPath(), getDecryptFn());
    if (savedCfg.geminiKey && !process.env.GEMINI_API_KEY) {
      process.env.GEMINI_API_KEY = savedCfg.geminiKey;
    }
    if (savedCfg.groqKey && !process.env.GROQ_API_KEY) {
      process.env.GROQ_API_KEY = savedCfg.groqKey;
    }

    const agentCfg = savedCfg.agent || DEFAULT_AGENT_SETTINGS;
    const taskFilePath = path.join(app.getPath('userData'), 'tasks.json');
    setRuntimeOptions({
      taskFilePath,
      getWorkspaceRoots: () => agentService?.getSettings().roots || agentCfg.roots || [getDefaultRoot()],
    });
    agentService = createAgentService({
      roots: agentCfg.roots,
      activeCwd: agentCfg.activeCwd,
      model: agentCfg.model,
      commandTimeoutSec: agentCfg.commandTimeoutSec,
      speakReplies: agentCfg.speakReplies,
      voiceLanguage: agentCfg.voiceLanguage,
      voicePreset: agentCfg.voicePreset,
      perfMode: agentCfg.perfMode,
      computerUseMode: agentCfg.computerUseMode,
      humanMouse: agentCfg.humanMouse,
      cameraGestures: agentCfg.cameraGestures,
      cameraFistAction: agentCfg.cameraFistAction,
      cameraSwipeAction: agentCfg.cameraSwipeAction,
      cameraShowRadar: agentCfg.cameraShowRadar,
      cameraTwoHands: agentCfg.cameraTwoHands,
      cameraFeel: agentCfg.cameraFeel,
      cameraDeviceId: agentCfg.cameraDeviceId,
      clapWake: agentCfg.clapWake,
      clapSensitivity: agentCfg.clapSensitivity,
      clapAutoCall: agentCfg.clapAutoCall,
      openAtLogin: agentCfg.openAtLogin,
      auditLogPath: path.join(app.getPath('userData'), 'agent-audit.log'),
      taskFilePath,
      chatMemoryPath: path.join(app.getPath('userData'), 'chat-memory.json'),
      tvStorePath: path.join(app.getPath('userData'), 'tv-devices.json'),
      onTasksChanged: () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('agent:event', { type: 'tasks_changed' });
        }
      },
      onEvent: (ev) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('agent:event', ev);
        }
      },
      onHudScene: (payload) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('agent:event', { type: 'hud_scene', ...payload });
        }
      },
      openFolderFn: (folderPath) => shell.openPath(folderPath),
      openUrlFn: (targetUrl) => shell.openExternal(targetUrl),
      hideForComputerUse,
      restoreAfterComputerUse,
      onCursorEvent: sendCursorOverlay,
      setOverlayVisible,
    });

    const ALLOWED_PERMISSIONS = new Set(['media', 'audioCapture', 'videoCapture', 'camera', 'speaker-selection']);
    session.defaultSession.setPermissionCheckHandler((_wc, permission) => {
      return ALLOWED_PERMISSIONS.has(permission);
    });
    session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
      callback(ALLOWED_PERMISSIONS.has(permission));
    });

    registerIpcHandlers();
    const url = await startLocalServer();
    createWindow(url);
    createCursorOverlay();
    try {
      screen.on('display-metrics-changed', syncPrimaryDisplayMetrics);
      screen.on('display-added', syncPrimaryDisplayMetrics);
      screen.on('display-removed', syncPrimaryDisplayMetrics);
    } catch {
      // ignore screen listener errors
    }

    if (isSmokeTest) {
      await runSmokeTest();
      return;
    }

    // Pre-warm Windows Win32 input helper so first click/scroll/screenshot is instant
    setTimeout(() => warmUpWinInputHelper(), 1200);

    createTray();
    try {
      globalShortcut.register(GLOBAL_HOTKEY, toggleWindow);
    } catch {
      // Ignore global shortcut registration conflicts
    }
    try {
      globalShortcut.register(PTT_HOTKEY, () => {
        if (!mainWindow || mainWindow.isDestroyed()) return;
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
        mainWindow.webContents.send('voice:toggle');
      });
    } catch {
      // Ignore push-to-talk hotkey registration conflicts
    }
    try {
      globalShortcut.register(KILL_HOTKEY, () => {
        agentService?.cancel?.();
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('agent:killed');
        }
      });
    } catch {
      // Ignore kill switch hotkey registration conflicts
    }
  });

  app.on('activate', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });

  app.on('window-all-closed', () => {
    if (isSmokeTest) {
      app.quit();
    }
  });

  app.on('before-quit', () => {
    isQuitting = true;
  });

  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
    shutdownWinInputHelper();
    if (overlayWindow && !overlayWindow.isDestroyed()) {
      overlayWindow.destroy();
      overlayWindow = null;
    }
    if (tray) {
      tray.destroy();
      tray = null;
    }
    if (server) {
      server.close();
      server = null;
    }
  });
}
