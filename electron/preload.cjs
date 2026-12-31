const { contextBridge, ipcRenderer } = require('electron');

const isMac = process.platform === 'darwin';

contextBridge.exposeInMainWorld('jarvisDesktop', {
  isDesktop: true,
  platform: process.platform,
  isMac,
  hotkey: isMac ? 'Cmd+Opt+J' : 'Ctrl+Alt+J',
  pttHotkey: isMac ? 'Cmd+Opt+Space' : 'Ctrl+Alt+Space',
  killHotkey: isMac ? 'Cmd+Opt+K' : 'Ctrl+Alt+K',
  minimize: () => ipcRenderer.send('win:minimize'),
  toggleMaximize: () => ipcRenderer.send('win:toggle-maximize'),
  close: () => ipcRenderer.send('win:close'),
  isMaximized: () => ipcRenderer.invoke('win:is-maximized'),
  wakeWindow: () => ipcRenderer.invoke('app:wake'),
  getAutoStart: () => ipcRenderer.invoke('app:get-autostart'),
  setAutoStart: (enabled) => ipcRenderer.invoke('app:set-autostart', enabled),
  onMaximizedChange: (cb) => {
    if (typeof cb !== 'function') return () => {};
    const handler = (_event, value) => cb(Boolean(value));
    ipcRenderer.on('win:maximized-changed', handler);
    return () => ipcRenderer.removeListener('win:maximized-changed', handler);
  },
  onVoiceToggle: (cb) => {
    if (typeof cb !== 'function') return () => {};
    const handler = () => cb();
    ipcRenderer.on('voice:toggle', handler);
    return () => ipcRenderer.removeListener('voice:toggle', handler);
  },
  onKillSwitch: (cb) => {
    if (typeof cb !== 'function') return () => {};
    const handler = () => cb();
    ipcRenderer.on('agent:killed', handler);
    return () => ipcRenderer.removeListener('agent:killed', handler);
  },
  computer: {
    getPermissions: () => ipcRenderer.invoke('computer:permissions'),
    openPermission: (kind) => ipcRenderer.invoke('computer:open-permission', kind),
    demoMouse: () => ipcRenderer.invoke('computer:demo-mouse'),
  },
  gesture: {
    grabWindow: () => ipcRenderer.invoke('gesture:window-grab'),
    moveWindow: (payload) => ipcRenderer.invoke('gesture:window-move', payload),
    moveWindowFast: (payload) => ipcRenderer.send('gesture:window-move-fast', payload),
    windowAction: (payload) => ipcRenderer.invoke('gesture:window-action', payload),
    airScroll: (payload) => ipcRenderer.invoke('gesture:air-scroll', payload),
    airClick: (payload) => ipcRenderer.invoke('gesture:air-click', payload),
    sendOverlay: (cmd) => ipcRenderer.send('gesture:overlay', cmd),
    requestCameraPermission: () => ipcRenderer.invoke('gesture:camera-permission'),
  },
  loadAiConfig: () => ipcRenderer.invoke('config:load'),
  saveAiConfig: (cfg) => ipcRenderer.invoke('config:save', cfg),
  agent: {
    send: (text) => ipcRenderer.invoke('agent:send', text),
    approve: (id, approved) => ipcRenderer.invoke('agent:approve', { id, approved }),
    cancel: () => ipcRenderer.invoke('agent:cancel'),
    reset: () => ipcRenderer.invoke('agent:reset'),
    listSessions: () => ipcRenderer.invoke('agent:sessions:list'),
    getActiveMessages: () => ipcRenderer.invoke('agent:sessions:active'),
    selectSession: (id) => ipcRenderer.invoke('agent:sessions:select', id),
    getEnvironment: (opts) => ipcRenderer.invoke('agent:env', opts),
    getStatus: () => ipcRenderer.invoke('agent:status'),
    pickFolder: () => ipcRenderer.invoke('agent:pick-folder'),
    setActiveCwd: (dir) => ipcRenderer.invoke('agent:set-active-cwd', dir),
    openInVsCode: (dir) => ipcRenderer.invoke('agent:open-vscode', dir),
    getSettings: () => ipcRenderer.invoke('agent:settings:get'),
    setSettings: (patch) => ipcRenderer.invoke('agent:settings:set', patch),
    onEvent: (cb) => {
      if (typeof cb !== 'function') return () => {};
      const handler = (_event, payload) => cb(payload);
      ipcRenderer.on('agent:event', handler);
      return () => ipcRenderer.removeListener('agent:event', handler);
    },
  },
});
