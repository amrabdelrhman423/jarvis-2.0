import fs from 'node:fs';
import path from 'node:path';
import { InMemoryRunner } from '@google/adk';
import { createWorkspaceGuard, getDefaultRoot } from './workspace.mjs';
import { createDevTools, buildApprovalPreview } from './tools.mjs';
import { createDevAgent, DEFAULT_AGENT_MODEL } from './devAgent.mjs';
import { detectDevEnvironment } from './envDetect.mjs';
import { createTaskStore } from '../../server/taskStore.mjs';

const APP_NAME = 'jarvis_dev_agent';
const USER_ID = 'local_dev';
const DEFAULT_APPROVAL_TIMEOUT_MS = 5 * 60 * 1000;

export function createAgentService({
  roots = [getDefaultRoot()],
  activeCwd = '',
  model = DEFAULT_AGENT_MODEL,
  commandTimeoutSec = 60,
  speakReplies = true,
  clapWake = true,
  clapSensitivity = 'medium',
  clapAutoCall = true,
  openAtLogin = false,
  auditLogPath = null,
  taskFilePath = null,
  onTasksChanged = () => {},
  approvalTimeoutMs = DEFAULT_APPROVAL_TIMEOUT_MS,
  onEvent = () => {},
  onHudScene = () => {},
  openFolderFn = null,
  openUrlFn = null,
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
    });

    const agent = createDevAgent({
      tools,
      model: settings.model,
      roots: workspace.roots,
      activeCwd: settings.activeCwd,
      envSummary,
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
            }
          } else if (typeof part.text === 'string' && part.text.trim()) {
            onEvent({
              type: 'text',
              author: ev.author || 'jarvis_dev',
              text: part.text.trim(),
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
    if (activeAbortController) {
      activeAbortController.abort();
      return { ok: true, cancelled: true };
    }
    return { ok: true, cancelled: false };
  }

  async function reset() {
    cancel();
    runner = null;
    sessionId = null;
    onEvent({ type: 'reset' });
    return { ok: true };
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
