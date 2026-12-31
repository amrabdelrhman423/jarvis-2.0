import fs from 'node:fs';
import path from 'node:path';
import { InMemoryRunner } from '@google/adk';
import { createWorkspaceGuard, getDefaultRoot } from './workspace.mjs';
import { createDevTools, buildApprovalPreview } from './tools.mjs';
import { createDevAgent, DEFAULT_AGENT_MODEL } from './devAgent.mjs';
import { detectDevEnvironment } from './envDetect.mjs';
import { createTaskStore } from '../../server/taskStore.mjs';
import { classifyGuiRisk, mouseScroll, openApp, performWindowAction, pressKey, resetLastObservedHash, setSystemVolume, typeText } from './computerUse.mjs';
import { runComputerSkill } from './computerSkills.mjs';
import { executeInstantCommand, parseInstantCommand } from './instantCommands.mjs';
import { createChatMemoryStore } from './chatMemory.mjs';
import { createTvStore } from './tvControl.mjs';

const APP_NAME = 'jarvis_dev_agent';
const USER_ID = 'local_dev';
const DEFAULT_APPROVAL_TIMEOUT_MS = 5 * 60 * 1000;

const GUI_TOOLS = new Set([
  'observe_screen',
  'computer_move',
  'computer_click',
  'computer_drag',
  'computer_scroll',
  'computer_type',
  'computer_press_key',
  'computer_act_sequence',
  'open_app',
  'focus_window',
  'computer_wait',
  'run_computer_skill',
]);

export function createAgentService({
  roots = [getDefaultRoot()],
  activeCwd = '',
  model = DEFAULT_AGENT_MODEL,
  commandTimeoutSec = 60,
  speakReplies = true,
  voiceLanguage = 'auto',
  voicePreset = 'auto',
  perfMode = 'balanced',
  computerUseMode = 'drive',
  humanMouse = true,
  cameraGestures = false,
  cameraFistAction = 'close',
  cameraSwipeAction = 'windows',
  cameraShowRadar = true,
  cameraTwoHands = false,
  cameraFeel = 'smooth',
  cameraDeviceId = '',
  clapWake = true,
  clapSensitivity = 'medium',
  clapAutoCall = true,
  openAtLogin = false,
  auditLogPath = null,
  taskFilePath = null,
  chatMemoryPath = null,
  tvStorePath = null,
  onTasksChanged = () => {},
  approvalTimeoutMs = DEFAULT_APPROVAL_TIMEOUT_MS,
  onEvent = () => {},
  onHudScene = () => {},
  openFolderFn = null,
  openUrlFn = null,
  hideForComputerUse = async () => {},
  restoreAfterComputerUse = () => {},
  onCursorEvent = null,
  setOverlayVisible = () => {},
  runnerFactory = null, // Injectable for unit tests
} = {}) {
  const initialRoots = Array.isArray(roots) && roots.length ? roots : [getDefaultRoot()];
  let workspace = createWorkspaceGuard({ roots: initialRoots });

  function pickDefaultCwd(preferred, ws) {
    if (preferred && fs.existsSync(preferred) && ws.isInside(preferred)) {
      return preferred;
    }
    const cwdCandidate = process.cwd();
    if (cwdCandidate && fs.existsSync(cwdCandidate) && ws.isInside(cwdCandidate)) {
      return cwdCandidate;
    }
    return ws.roots[0];
  }

  let settings = {
    roots: [...workspace.roots],
    activeCwd: pickDefaultCwd(activeCwd, workspace),
    model: model || DEFAULT_AGENT_MODEL,
    commandTimeoutSec: Number(commandTimeoutSec) || 60,
    speakReplies: speakReplies !== false,
    voiceLanguage: ['auto', 'ar', 'en'].includes(String(voiceLanguage || '').toLowerCase())
      ? String(voiceLanguage).toLowerCase()
      : 'auto',
    voicePreset: ['auto', 'shakir', 'salma', 'andrew', 'hamed', 'ryan', 'system'].includes(String(voicePreset || '').toLowerCase())
      ? String(voicePreset).toLowerCase()
      : 'auto',
    perfMode: ['eco', 'balanced', 'high'].includes(String(perfMode || '').toLowerCase())
      ? String(perfMode).toLowerCase()
      : 'balanced',
    computerUseMode: ['off', 'confirm', 'drive'].includes(String(computerUseMode || '').toLowerCase())
      ? String(computerUseMode).toLowerCase()
      : 'drive',
    humanMouse: humanMouse !== false,
    cameraGestures: Boolean(cameraGestures),
    cameraFistAction: ['close', 'minimize'].includes(String(cameraFistAction || '').toLowerCase())
      ? String(cameraFistAction).toLowerCase()
      : 'close',
    cameraSwipeAction: ['windows', 'desktops'].includes(String(cameraSwipeAction || '').toLowerCase())
      ? String(cameraSwipeAction).toLowerCase()
      : 'windows',
    cameraShowRadar: cameraShowRadar !== false,
    cameraTwoHands: Boolean(cameraTwoHands),
    cameraFeel: ['smooth', 'fast', 'relaxed'].includes(String(cameraFeel || '').toLowerCase())
      ? String(cameraFeel).toLowerCase()
      : 'smooth',
    cameraDeviceId: typeof cameraDeviceId === 'string' ? cameraDeviceId.trim() : '',
    clapWake: clapWake !== false,
    clapSensitivity: ['low', 'medium', 'high'].includes(String(clapSensitivity || '').toLowerCase())
      ? String(clapSensitivity).toLowerCase()
      : 'medium',
    clapAutoCall: clapAutoCall !== false,
    openAtLogin: Boolean(openAtLogin),
  };

  let runner = null;
  let sessionId = null;
  let envSummary =
    process.platform === 'darwin'
      ? 'macOS (probing...)'
      : process.platform === 'win32'
        ? 'Windows PC (probing...)'
        : 'Linux PC (probing...)';
  let activeAbortController = null;
  let isBusy = false;
  let lastInstantAction = null;
  let turnScreenshotCount = 0;
  let pendingNewChat = false;
  const chatMemory = chatMemoryPath ? createChatMemoryStore(chatMemoryPath) : null;
  const tvStore = tvStorePath ? createTvStore(tvStorePath) : null;
  const messageQueue = [];
  const pendingApprovals = new Map(); // confirmCallId -> { timer, originalCall }

  function writeAudit(entry) {
    if (!auditLogPath) return;
    try {
      fs.mkdirSync(path.dirname(auditLogPath), { recursive: true });
      const line = JSON.stringify({ ts: new Date().toISOString(), ...entry }) + '\n';
      fs.appendFileSync(auditLogPath, line, 'utf8');
    } catch {
      // Never fail agent execution due to audit log write issues
    }
  }

  function clearPendingApprovals(reason = 'reset') {
    for (const [id, entry] of pendingApprovals.entries()) {
      clearTimeout(entry.timer);
      pendingApprovals.delete(id);
      if (reason === 'timeout') {
        onEvent({ type: 'approval_resolved', id, approved: false, reason: 'Timed out (auto-denied)' });
      }
    }
  }

  async function ensureRunner() {
    if (runner && sessionId) return;
    workspace = createWorkspaceGuard({ roots: settings.roots });

    if (typeof runnerFactory === 'function') {
      const built = await runnerFactory({ settings, workspace });
      runner = built.runner;
      sessionId = built.sessionId || 'test-session';
      return;
    }

    try {
      const env = await detectDevEnvironment();
      envSummary = env.summary || envSummary;
    } catch {
      // Keep default envSummary
    }

    const taskStore = taskFilePath ? createTaskStore(taskFilePath) : null;
    const tools = createDevTools({
      workspace,
      defaultTimeoutSec: settings.commandTimeoutSec,
      auditLog: writeAudit,
      onHudScene,
      openFolderFn,
      openUrlFn,
      getAbortSignal: () => activeAbortController?.signal,
      getActiveCwd: () => settings.activeCwd || workspace.roots[0],
      taskStore,
      onTasksChanged,
      chatMemory,
      onStartNewChat: () => {
        pendingNewChat = true;
      },
      tvStore,
      getComputerUseMode: () => settings.computerUseMode,
      getHumanMouse: () => settings.humanMouse,
      onCursorEvent,
      setOverlayVisible,
      onScreenshot: (payload) => onEvent({ type: 'screenshot', ...payload }),
      prepareForGuiAction: hideForComputerUse,
      getScreenshotCount: () => turnScreenshotCount,
      incScreenshotCount: () => {
        turnScreenshotCount += 1;
        return turnScreenshotCount;
      },
    });

    const agent = createDevAgent({
      tools,
      model: settings.model,
      roots: workspace.roots,
      activeCwd: settings.activeCwd,
      envSummary,
      memoryContext: chatMemory?.buildMemoryContext() || '',
    });

    runner = new InMemoryRunner({ agent, appName: APP_NAME });
    const session = await runner.sessionService.createSession({
      appName: APP_NAME,
      userId: USER_ID,
    });
    sessionId = session.id;
  }

  function registerPendingApproval(confirmCallId, originalCall) {
    if (pendingApprovals.has(confirmCallId)) {
      clearTimeout(pendingApprovals.get(confirmCallId).timer);
    }
    const timer = setTimeout(() => {
      if (!pendingApprovals.has(confirmCallId)) return;
      pendingApprovals.delete(confirmCallId);
      onEvent({
        type: 'approval_resolved',
        id: confirmCallId,
        approved: false,
        reason: 'Timed out after 5 minutes (auto-denied)',
      });
      // Resume runner with confirmed: false so the session stays consistent
      respondApproval(confirmCallId, false, { fromTimeout: true }).catch(() => {});
    }, approvalTimeoutMs);
    if (typeof timer.unref === 'function') timer.unref();

    pendingApprovals.set(confirmCallId, { timer, originalCall });
  }

  async function consumeStream(newMessage) {
    isBusy = true;
    activeAbortController = new AbortController();
    let pausedForApproval = false;
    let usedGuiInTurn = false;
    let lastSummaryLine = '';

    try {
      await ensureRunner();
      const events = runner.runAsync({
        userId: USER_ID,
        sessionId,
        newMessage,
        abortSignal: activeAbortController.signal,
      });

      for await (const ev of events) {
        if (ev?.errorMessage) {
          onEvent({ type: 'error', message: String(ev.errorMessage) });
        }
        const parts = ev?.content?.parts || [];
        for (const part of parts) {
          if (part.functionCall) {
            const fc = part.functionCall;
            if (fc.name === 'adk_request_confirmation') {
              pausedForApproval = true;
              const orig = fc.args?.originalFunctionCall || { name: 'unknown', args: {} };
              const preview = buildApprovalPreview(orig.name, orig.args || {}, workspace, settings.activeCwd);
              registerPendingApproval(fc.id, orig);
              if (usedGuiInTurn) restoreAfterComputerUse({ immediateHide: true });
              onEvent({
                type: 'approval_request',
                id: fc.id,
                tool: orig.name,
                args: orig.args || {},
                risk: preview.risk,
                summary: preview.summary,
                preview: preview.detail,
              });
            } else {
              if (GUI_TOOLS.has(fc.name)) {
                usedGuiInTurn = true;
              }
              onEvent({
                type: 'tool_call',
                id: fc.id || '',
                name: fc.name,
                args: fc.args || {},
              });
            }
          } else if (part.functionResponse) {
            const fr = part.functionResponse;
            if (fr.name !== 'adk_request_confirmation') {
              onEvent({
                type: 'tool_result',
                id: fr.id || '',
                name: fr.name,
                result: fr.response,
              });
              // Keep Jarvis's cursor alive and informative while the model plans the next step
              if (GUI_TOOLS.has(fr.name) && typeof onCursorEvent === 'function') {
                onCursorEvent({
                  type: 'thinking',
                  label: 'JARVIS · THINKING',
                  text: fr.name === 'observe_screen' ? 'Analyzing what I see…' : 'Planning next step…',
                });
              }
            }
          } else if (typeof part.text === 'string' && part.text.trim()) {
            const assistantText = part.text.trim();
            lastSummaryLine = assistantText.split(/[\r\n.!?]/)[0].trim().slice(0, 48);
            if (chatMemory) {
              chatMemory.appendMessage('assistant', assistantText);
              onEvent({ type: 'sessions_changed' });
            }
            onEvent({
              type: 'text',
              author: ev.author || 'jarvis_dev',
              text: assistantText,
            });
          }
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (activeAbortController?.signal.aborted || /abort/i.test(msg)) {
        onEvent({ type: 'cancelled', message: 'Turn cancelled by user.' });
      } else {
        onEvent({ type: 'error', message: msg });
      }
    } finally {
      activeAbortController = null;
      isBusy = false;
      if (!pausedForApproval) {
        if (usedGuiInTurn) {
          restoreAfterComputerUse({ summaryText: lastSummaryLine || 'Task complete ✓' });
        }
        if (pendingNewChat) {
          pendingNewChat = false;
          startNewChat({ notifyReset: false });
        }
        onEvent({ type: 'done' });
        flushQueue();
      }
    }
  }

  function flushQueue() {
    if (isBusy || pendingApprovals.size > 0) return;
    const next = messageQueue.shift();
    if (next) {
      consumeStream({ role: 'user', parts: [{ text: next.text }] }).then(next.resolve, next.reject);
    }
  }

  function send(text) {
    const clean = String(text || '').trim();
    if (!clean) return Promise.resolve({ ok: false, error: 'Empty instruction' });
    turnScreenshotCount = 0;
    resetLastObservedHash();

    const instant = parseInstantCommand(clean, lastInstantAction);
    if (instant?.kind === 'stop') {
      cancel();
      onEvent({ type: 'text', text: instant.isAr ? 'وقّفت كل حاجة فورًا.' : 'Stopped immediately.' });
      onEvent({ type: 'done' });
      return Promise.resolve({ ok: true, instant: true, stopped: true });
    }

    if (instant?.kind === 'new_chat') {
      startNewChat({ notifyReset: true });
      const msg = instant.isAr ? 'فتحت لك شات جديد! أقدر أساعدك في إيه؟' : 'Started a fresh chat! How can I help?';
      onEvent({ type: 'text', text: msg });
      onEvent({ type: 'done' });
      return Promise.resolve({ ok: true, instant: true, newChat: true });
    }

    if (instant?.kind === 'camera_gestures') {
      settings.cameraGestures = Boolean(instant.enabled);
      onEvent({ type: 'camera_gestures_toggle', enabled: settings.cameraGestures });
      const msg = instant.isAr
        ? settings.cameraGestures
          ? 'شغّلت التحكم بالشاشات بالكاميرا يا ريس! حرّك إيدك قدام الكاميرا.'
          : 'قفلت التحكم بالكاميرا.'
        : settings.cameraGestures
          ? 'Air Gestures camera control is now active, Boss.'
          : 'Air Gestures camera control turned off.';
      onEvent({ type: 'text', text: msg });
      onEvent({ type: 'done' });
      return Promise.resolve({ ok: true, instant: true, cameraGestures: settings.cameraGestures });
    }

    if (
      instant &&
      !isBusy &&
      pendingApprovals.size === 0 &&
      settings.computerUseMode !== 'off' &&
      (settings.computerUseMode === 'drive' ||
        instant.kind === 'volume' ||
        instant.kind === 'open_app' ||
        instant.kind === 'window_action' ||
        instant.kind === 'demo_mouse')
    ) {
      const toolForRisk =
        instant.kind === 'demo_mouse'
          ? 'computer_move'
          : instant.kind === 'window_action'
            ? 'focus_window'
            : instant.kind === 'scroll'
              ? 'computer_scroll'
              : instant.kind === 'press_key'
                ? 'computer_press_key'
                : instant.kind === 'type'
                  ? 'computer_type'
                  : instant.kind === 'open_app'
                    ? 'open_app'
                    : 'system_volume';
      const risk =
        toolForRisk === 'system_volume' || instant.kind === 'demo_mouse' || instant.kind === 'window_action'
          ? { level: 'safe' }
          : classifyGuiRisk(toolForRisk, instant, settings.computerUseMode);

      if (risk.level === 'safe' || (instant.kind === 'open_app' && settings.computerUseMode !== 'off')) {
        const callId = `instant-${Date.now()}`;
        onEvent({ type: 'tool_call', id: callId, name: toolForRisk, args: instant });
        const needsHide = ['scroll', 'press_key', 'type'].includes(instant.kind);
        if (typeof onCursorEvent === 'function' && instant.kind !== 'volume') {
          onCursorEvent({ type: 'task_start', label: 'JARVIS · ACTIVE', text: 'Working…' });
        }
        return (needsHide ? hideForComputerUse() : Promise.resolve())
          .then(() =>
            executeInstantCommand(instant, {
              demoMouse: () => runComputerSkill('demo_virtual_mouse', {}, { onCursorEvent }),
              windowAction: async (act) => {
                const r = await performWindowAction(act);
                if (r?.ok && Array.isArray(r.windows) && r.windows.length && typeof onCursorEvent === 'function') {
                  onCursorEvent({
                    type: 'gesture_switcher',
                    windows: r.windows,
                    activeIndex: typeof r.activeIndex === 'number' ? r.activeIndex : 0,
                    dir: act === 'prev_window' ? 'left' : 'right',
                    rect: r.rect || null,
                  });
                }
                return r;
              },
              mouseScroll: (opts) => mouseScroll({ ...opts, human: settings.humanMouse, onCursorEvent }),
              pressKey: (opts) => pressKey({ ...opts, onCursorEvent }),
              typeText: (opts) => typeText({ ...opts, onCursorEvent }),
              openApp: (name) => openApp(name, { onCursorEvent }),
              setSystemVolume,
            }),
          )
          .then((res) => {
            if (res.ok && ['scroll', 'press_key', 'volume', 'window_action'].includes(instant.kind)) {
              lastInstantAction = instant;
            }
            if (needsHide || instant.kind === 'open_app') {
              restoreAfterComputerUse({ summaryText: res.speech || 'Done ✓' });
            } else if (instant.kind === 'demo_mouse' && typeof onCursorEvent === 'function') {
              onCursorEvent({ type: 'task_end', text: 'Virtual mouse ready ✓', holdMs: 3200 });
            }
            onEvent({ type: 'tool_result', id: callId, name: res.tool, result: res.result });
            onEvent({ type: 'text', text: res.speech });
            onEvent({ type: 'done' });
            return { ok: res.ok, instant: true };
          });
      }
    }

    if (!runnerFactory && !process.env.GEMINI_API_KEY) {
      const msg = 'GEMINI_API_KEY is not configured. Open Settings (or .env) and add your Gemini API key.';
      onEvent({ type: 'error', message: msg });
      onEvent({ type: 'done' });
      return Promise.resolve({ ok: false, error: msg });
    }

    if (isBusy || pendingApprovals.size > 0) {
      return new Promise((resolve, reject) => {
        messageQueue.push({ text: clean, resolve: () => resolve({ ok: true, queued: true }), reject });
        onEvent({ type: 'queued', text: clean });
      });
    }

    if (chatMemory) {
      chatMemory.appendMessage('user', clean);
      onEvent({ type: 'sessions_changed' });
    }

    return consumeStream({ role: 'user', parts: [{ text: clean }] }).then(() => ({ ok: true }));
  }

  async function respondApproval(confirmCallId, approved, { fromTimeout = false } = {}) {
    const entry = pendingApprovals.get(confirmCallId);
    if (entry) {
      clearTimeout(entry.timer);
      pendingApprovals.delete(confirmCallId);
    } else if (!fromTimeout) {
      return { ok: false, error: 'No pending approval with that ID' };
    }

    if (!fromTimeout) {
      onEvent({
        type: 'approval_resolved',
        id: confirmCallId,
        approved: Boolean(approved),
      });
    }

    await consumeStream({
      role: 'user',
      parts: [
        {
          functionResponse: {
            id: confirmCallId,
            name: 'adk_request_confirmation',
            response: { confirmed: Boolean(approved) },
          },
        },
      ],
    });
    return { ok: true, approved: Boolean(approved) };
  }

  function cancel() {
    messageQueue.length = 0;
    clearPendingApprovals('cancel');
    restoreAfterComputerUse({ immediateHide: true });
    if (activeAbortController) {
      activeAbortController.abort();
      return { ok: true, cancelled: true };
    }
    return { ok: true, cancelled: false };
  }

  function startNewChat({ notifyReset = true } = {}) {
    cancel();
    runner = null;
    sessionId = null;
    turnScreenshotCount = 0;
    const session = chatMemory ? chatMemory.startNewSession() : null;
    if (notifyReset) {
      onEvent({ type: 'reset', session });
    }
    onEvent({ type: 'sessions_changed' });
    return { ok: true, session };
  }

  async function reset() {
    return startNewChat({ notifyReset: true });
  }

  function listSessions() {
    return chatMemory ? chatMemory.listSessions() : [];
  }

  function getActiveMessages() {
    return chatMemory ? chatMemory.getActiveSession()?.messages || [] : [];
  }

  function selectSession(id) {
    if (!chatMemory) return { ok: false, error: 'Chat memory not enabled' };
    const found = chatMemory.selectSession(id);
    if (!found) return { ok: false, error: 'Chat session not found' };
    cancel();
    runner = null;
    sessionId = null;
    onEvent({ type: 'sessions_changed' });
    return { ok: true, session: found };
  }

  function listFacts() {
    return chatMemory ? chatMemory.listFacts() : [];
  }

  function removeFact(idOrQuery) {
    return chatMemory ? chatMemory.removeFact(idOrQuery) : { removed: false, count: 0 };
  }

  function getSettings() {
    return {
      ...settings,
      roots: [...settings.roots],
    };
  }

  async function updateSettings(patch = {}) {
    const next = { ...settings };
    if (Array.isArray(patch.roots)) {
      const cleaned = patch.roots.map((r) => String(r || '').trim()).filter(Boolean);
      if (cleaned.length) next.roots = cleaned;
    }
    if (typeof patch.activeCwd === 'string' && patch.activeCwd.trim()) {
      const dir = path.resolve(patch.activeCwd.trim());
      next.activeCwd = dir;
      // Ensure chosen working folder is inside allowed roots
      const tempGuard = createWorkspaceGuard({ roots: next.roots });
      if (!tempGuard.isInside(dir)) {
        next.roots = [...next.roots, dir];
      }
    }
    if (typeof patch.model === 'string' && patch.model.trim()) {
      next.model = patch.model.trim().replace(/^models\//, '');
    }
    if (typeof patch.commandTimeoutSec === 'number' && Number.isFinite(patch.commandTimeoutSec)) {
      next.commandTimeoutSec = Math.max(5, Math.min(600, Math.round(patch.commandTimeoutSec)));
    }
    if (typeof patch.speakReplies === 'boolean') {
      next.speakReplies = patch.speakReplies;
    }
    if (['auto', 'ar', 'en'].includes(String(patch.voiceLanguage || '').toLowerCase())) {
      next.voiceLanguage = String(patch.voiceLanguage).toLowerCase();
    }
    if (['auto', 'shakir', 'salma', 'andrew', 'hamed', 'ryan', 'system'].includes(String(patch.voicePreset || '').toLowerCase())) {
      next.voicePreset = String(patch.voicePreset).toLowerCase();
    }
    if (['eco', 'balanced', 'high'].includes(String(patch.perfMode || '').toLowerCase())) {
      next.perfMode = String(patch.perfMode).toLowerCase();
    }
    if (['off', 'confirm', 'drive'].includes(String(patch.computerUseMode || '').toLowerCase())) {
      next.computerUseMode = String(patch.computerUseMode).toLowerCase();
    }
    if (typeof patch.humanMouse === 'boolean') {
      next.humanMouse = patch.humanMouse;
    }
    if (typeof patch.cameraGestures === 'boolean') {
      next.cameraGestures = patch.cameraGestures;
    }
    if (['close', 'minimize'].includes(String(patch.cameraFistAction || '').toLowerCase())) {
      next.cameraFistAction = String(patch.cameraFistAction).toLowerCase();
    }
    if (['windows', 'desktops'].includes(String(patch.cameraSwipeAction || '').toLowerCase())) {
      next.cameraSwipeAction = String(patch.cameraSwipeAction).toLowerCase();
    }
    if (typeof patch.cameraShowRadar === 'boolean') {
      next.cameraShowRadar = patch.cameraShowRadar;
    }
    if (typeof patch.cameraTwoHands === 'boolean') {
      next.cameraTwoHands = patch.cameraTwoHands;
    }
    if (['smooth', 'fast', 'relaxed'].includes(String(patch.cameraFeel || '').toLowerCase())) {
      next.cameraFeel = String(patch.cameraFeel).toLowerCase();
    }
    if (typeof patch.cameraDeviceId === 'string') {
      next.cameraDeviceId = patch.cameraDeviceId.trim();
    }
    const existing =
      next.model !== settings.model ||
      next.activeCwd !== settings.activeCwd ||
      next.commandTimeoutSec !== settings.commandTimeoutSec ||
      JSON.stringify(next.roots) !== JSON.stringify(settings.roots);
    if (typeof patch.clapWake === 'boolean') next.clapWake = patch.clapWake;
    if (['low', 'medium', 'high'].includes(String(patch.clapSensitivity || '').toLowerCase())) {
      next.clapSensitivity = String(patch.clapSensitivity).toLowerCase();
    }
    if (typeof patch.clapAutoCall === 'boolean') next.clapAutoCall = patch.clapAutoCall;
    if (typeof patch.openAtLogin === 'boolean') next.openAtLogin = patch.openAtLogin;
    const needsRebuild = existing;
    workspace = createWorkspaceGuard({ roots: next.roots });
    next.roots = [...workspace.roots];
    next.activeCwd = pickDefaultCwd(next.activeCwd, workspace);
    settings = next;
    if (needsRebuild) {
      runner = null;
      sessionId = null;
    }
    return getSettings();
  }

  return {
    send,
    respondApproval,
    cancel,
    reset,
    startNewChat,
    listSessions,
    getActiveMessages,
    selectSession,
    listFacts,
    removeFact,
    getSettings,
    updateSettings,
    getStatus: () => ({
      hasGeminiKey: Boolean(process.env.GEMINI_API_KEY),
      hasGroqKey: Boolean(process.env.GROQ_API_KEY),
      ...getSettings(),
    }),
    getEnvironment: (opts) => detectDevEnvironment(opts),
    isBusy: () => isBusy,
    getPendingApprovalIds: () => [...pendingApprovals.keys()],
  };
}
