import fs from 'node:fs';
import path from 'node:path';

const MAX_SESSIONS = 25;
const MAX_MESSAGES_PER_SESSION = 60;
const MAX_FACTS = 40;

function makeId(prefix = 'id') {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function makeEmptySession() {
  const now = new Date().toISOString();
  return {
    id: makeId('chat'),
    title: 'New Chat',
    createdAt: now,
    updatedAt: now,
    messages: [],
  };
}

function makeTitle(text) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return 'New Chat';
  return clean.length > 48 ? `${clean.slice(0, 48).trim()}…` : clean;
}

export function createChatMemoryStore(filePath) {
  function readState() {
    try {
      if (!filePath || !fs.existsSync(filePath)) {
        const s = makeEmptySession();
        const initial = { activeSessionId: s.id, sessions: [s], facts: [] };
        writeState(initial);
        return initial;
      }
      const raw = fs.readFileSync(filePath, 'utf8');
      if (!raw.trim()) {
        const s = makeEmptySession();
        const initial = { activeSessionId: s.id, sessions: [s], facts: [] };
        writeState(initial);
        return initial;
      }
      const parsed = JSON.parse(raw);
      const sessions = Array.isArray(parsed?.sessions)
        ? parsed.sessions.filter((s) => s && typeof s.id === 'string' && Array.isArray(s.messages))
        : [];
      const facts = Array.isArray(parsed?.facts)
        ? parsed.facts.filter((f) => f && typeof f.fact === 'string' && f.fact.trim())
        : [];
      if (!sessions.length) {
        const s = makeEmptySession();
        sessions.push(s);
      }
      const activeExists = sessions.some((s) => s.id === parsed?.activeSessionId);
      const activeSessionId = activeExists ? parsed.activeSessionId : sessions[0].id;
      return { activeSessionId, sessions, facts };
    } catch {
      const s = makeEmptySession();
      return { activeSessionId: s.id, sessions: [s], facts: [] };
    }
  }

  function writeState(state) {
    if (!filePath) return;
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      const trimmedSessions = state.sessions
        .slice()
        .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
        .slice(0, MAX_SESSIONS);
      if (!trimmedSessions.some((s) => s.id === state.activeSessionId) && trimmedSessions[0]) {
        state.activeSessionId = trimmedSessions[0].id;
      }
      const payload = {
        activeSessionId: state.activeSessionId,
        sessions: trimmedSessions,
        facts: state.facts.slice(-MAX_FACTS),
      };
      const tmpPath = `${filePath}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf8');
      fs.renameSync(tmpPath, filePath);
    } catch {
      // Never crash agent execution on memory persistence error
    }
  }

  function getActiveSession() {
    const state = readState();
    const session = state.sessions.find((s) => s.id === state.activeSessionId) || state.sessions[0];
    return session;
  }

  function listSessions() {
    const state = readState();
    return state.sessions
      .slice()
      .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
      .map((s) => ({
        id: s.id,
        title: s.title || 'New Chat',
        messageCount: s.messages.length,
        updatedAt: s.updatedAt || s.createdAt,
        active: s.id === state.activeSessionId,
      }));
  }

  function startNewSession() {
    const state = readState();
    const current = state.sessions.find((s) => s.id === state.activeSessionId);
    if (current && current.messages.length === 0) {
      return current;
    }
    const fresh = makeEmptySession();
    state.sessions.unshift(fresh);
    state.activeSessionId = fresh.id;
    writeState(state);
    return fresh;
  }

  function selectSession(id) {
    const targetId = String(id || '').trim();
    if (!targetId) return null;
    const state = readState();
    const found = state.sessions.find((s) => s.id === targetId);
    if (!found) return null;
    state.activeSessionId = found.id;
    writeState(state);
    return found;
  }

  function appendMessage(role, text) {
    const cleanRole = role === 'assistant' ? 'assistant' : 'user';
    const cleanText = String(text || '').trim();
    if (!cleanText) return null;

    const state = readState();
    let current = state.sessions.find((s) => s.id === state.activeSessionId);
    if (!current) {
      current = makeEmptySession();
      state.sessions.unshift(current);
      state.activeSessionId = current.id;
    }
    const msg = {
      role: cleanRole,
      text: cleanText.slice(0, 4000),
      ts: new Date().toISOString(),
    };
    current.messages.push(msg);
    if (current.messages.length > MAX_MESSAGES_PER_SESSION) {
      current.messages = current.messages.slice(-MAX_MESSAGES_PER_SESSION);
    }
    if (cleanRole === 'user' && (!current.title || current.title === 'New Chat')) {
      current.title = makeTitle(cleanText);
    }
    current.updatedAt = msg.ts;
    writeState(state);
    return msg;
  }

  function listFacts() {
    return readState().facts;
  }

  function addFact(fact, category = 'general') {
    const cleanFact = String(fact || '').replace(/\s+/g, ' ').trim();
    if (!cleanFact) return null;
    const cleanCat = String(category || 'general').trim().slice(0, 32) || 'general';

    const state = readState();
    const lower = cleanFact.toLowerCase();
    const existing = state.facts.find((f) => String(f.fact || '').toLowerCase() === lower);
    if (existing) {
      return existing;
    }
    const entry = {
      id: makeId('fact'),
      fact: cleanFact.slice(0, 280),
      category: cleanCat,
      createdAt: new Date().toISOString(),
    };
    state.facts.push(entry);
    if (state.facts.length > MAX_FACTS) {
      state.facts = state.facts.slice(-MAX_FACTS);
    }
    writeState(state);
    return entry;
  }

  function removeFact(idOrQuery) {
    const q = String(idOrQuery || '').trim().toLowerCase();
    if (!q) return { removed: false, count: 0 };
    const state = readState();
    const before = state.facts.length;
    state.facts = state.facts.filter(
      (f) => String(f.id || '').toLowerCase() !== q && !String(f.fact || '').toLowerCase().includes(q),
    );
    const removedCount = before - state.facts.length;
    if (removedCount > 0) writeState(state);
    return { removed: removedCount > 0, count: removedCount };
  }

  function buildMemoryContext({ maxMessages = 12 } = {}) {
    const state = readState();
    const parts = [];

    if (state.facts.length) {
      const factLines = state.facts.slice(-20).map((f) => `- [${f.category || 'general'}] ${f.fact}`);
      parts.push(`Long-term memory about the user:\n${factLines.join('\n')}`);
    }

    const current = state.sessions.find((s) => s.id === state.activeSessionId);
    if (current && current.messages.length) {
      const recent = current.messages.slice(-maxMessages).map((m) => {
        const who = m.role === 'assistant' ? 'Jarvis' : 'User';
        const snippet = String(m.text || '').replace(/\s+/g, ' ').trim().slice(0, 320);
        return `${who}: ${snippet}`;
      });
      parts.push(`Recent conversation history in current chat:\n${recent.join('\n')}`);
    }

    return parts.join('\n\n');
  }

  return {
    getActiveSession,
    listSessions,
    startNewSession,
    selectSession,
    appendMessage,
    listFacts,
    addFact,
    removeFact,
    buildMemoryContext,
  };
}
