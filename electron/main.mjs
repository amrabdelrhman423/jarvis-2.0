import { app, BrowserWindow, dialog, globalShortcut, Tray, Menu, ipcMain, nativeImage, safeStorage, session, shell } from 'electron';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAppServer, loadDotEnv, setRuntimeOptions } from '../server/server.mjs';
import { DEFAULT_AGENT_SETTINGS, loadDesktopAiConfig, saveDesktopAiConfig } from './configStore.mjs';
import { createAgentService } from './agent/agentService.mjs';
import { createWorkspaceGuard } from './agent/workspace.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const ICON_PATH = path.join(__dirname, 'icon.png');
const GLOBAL_HOTKEY = 'CommandOrControl+Alt+J';
const PTT_HOTKEY = 'CommandOrControl+Alt+Space';

const isSmokeTest = process.argv.includes('--smoke-test');

let mainWindow = null;
let server = null;
let tray = null;
let agentService = null;
let isQuitting = false;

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
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url: targetUrl }) => {
    if (/^https?:/i.test(targetUrl)) {
      shell.openExternal(targetUrl);
    }
    return { action: 'deny' };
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

  if (!isSmokeTest) {
    mainWindow.once('ready-to-show', () => {
      mainWindow?.show();
    });
  }

  mainWindow.loadURL(url);
}

function createTray() {
  const baseIcon = loadAppIcon();
  if (!baseIcon) return;
  const trayIcon = baseIcon.resize({ width: 16, height: 16 });
  tray = new Tray(trayIcon);
  tray.setToolTip('Jarvis 2.0 HUD (Ctrl+Alt+J)');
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

  ipcMain.handle('config:load', () => loadDesktopAiConfig(getConfigPath(), getDecryptFn()));

  ipcMain.handle('config:save', async (_event, config) => {
    const existing = loadDesktopAiConfig(getConfigPath(), getDecryptFn());
    const merged = { ...existing, ...(config || {}) };
    saveDesktopAiConfig(getConfigPath(), merged, getEncryptFn());
    let keyChanged = false;
    if (merged.geminiKey && merged.geminiKey !== process.env.GEMINI_API_KEY) {
      process.env.GEMINI_API_KEY = merged.geminiKey;
      keyChanged = true;
    }
    if (merged.groqKey && merged.groqKey !== process.env.GROQ_API_KEY) {
      process.env.GROQ_API_KEY = merged.groqKey;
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
      defaultPath: agentService?.getSettings().activeCwd || 'D:\\',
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
      const roots = agentService?.getSettings().roots || ['D:\\'];
      const guard = createWorkspaceGuard({ roots });
      const resolved = guard.resolveInside(dir.trim(), { allowSecret: true });
      const child = spawn('cmd.exe', ['/d', '/s', '/c', 'code', resolved], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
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
    loadDotEnv(path.dirname(app.getPath('exe')));
    loadDotEnv(ROOT_DIR);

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
      getWorkspaceRoots: () => agentService?.getSettings().roots || agentCfg.roots || ['D:\\'],
    });
    agentService = createAgentService({
      roots: agentCfg.roots,
      activeCwd: agentCfg.activeCwd,
      model: agentCfg.model,
      commandTimeoutSec: agentCfg.commandTimeoutSec,
      speakReplies: agentCfg.speakReplies,
      auditLogPath: path.join(app.getPath('userData'), 'agent-audit.log'),
      taskFilePath,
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
    });

    session.defaultSession.setPermissionCheckHandler((_wc, permission) => {
      return permission === 'media' || permission === 'audioCapture' || permission === 'speaker-selection';
    });
    session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
      callback(permission === 'media' || permission === 'audioCapture' || permission === 'speaker-selection');
    });

    registerIpcHandlers();
    const url = await startLocalServer();
    createWindow(url);

    if (isSmokeTest) {
      await runSmokeTest();
      return;
    }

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
