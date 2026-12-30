/**
 * Agent Console renderer for Jarvis 2.0 ADK developer agent (desktop workspace).
 * Renders formatted Markdown responses with code Copy buttons, quick prompt chips,
 * collapsible tool execution cards, and click/keyboard approval cards.
 */

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatInlineMarkdown(escapedLine) {
  return escapedLine
    .replace(/`([^`]+)`/g, '<code class="md-inline-code">$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*]+)\*(?!\*)/g, '$1<em>$2</em>');
}

export function renderMarkdownSafe(text) {
  const raw = String(text ?? '');
  if (!raw.trim()) return '';

  // Split by fenced code blocks first so code is preserved verbatim
  const segments = [];
  const fenceRe = /```([a-zA-Z0-9_-]*)\r?\n([\s\S]*?)```/g;
  let lastIdx = 0;
  let match;
  while ((match = fenceRe.exec(raw)) !== null) {
    if (match.index > lastIdx) {
      segments.push({ type: 'text', value: raw.slice(lastIdx, match.index) });
    }
    segments.push({ type: 'code', lang: match[1] || 'text', value: match[2] });
    lastIdx = fenceRe.lastIndex;
  }
  if (lastIdx < raw.length) {
    segments.push({ type: 'text', value: raw.slice(lastIdx) });
  }

  return segments
    .map((seg) => {
      if (seg.type === 'code') {
        const codeEscaped = escapeHtml(seg.value.replace(/\n$/, ''));
        const langEscaped = escapeHtml(seg.lang);
        return `<div class="md-code-block">
          <div class="md-code-bar">
            <span class="md-code-lang">${langEscaped}</span>
            <button type="button" class="md-copy-btn" data-copy-code="1">Copy</button>
          </div>
          <pre><code>${codeEscaped}</code></pre>
        </div>`;
      }

      const lines = escapeHtml(seg.value).split(/\r?\n/);
      const html = [];
      let inUl = false;
      let inOl = false;

      const closeLists = () => {
        if (inUl) {
          html.push('</ul>');
          inUl = false;
        }
        if (inOl) {
          html.push('</ol>');
          inOl = false;
        }
      };

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) {
          closeLists();
          continue;
        }
        const hMatch = trimmed.match(/^(#{1,3})\s+(.+)$/);
        if (hMatch) {
          closeLists();
          const level = Math.min(4, hMatch[1].length + 1);
          html.push(`<h${level} class="md-heading">${formatInlineMarkdown(hMatch[2])}</h${level}>`);
          continue;
        }
        const ulMatch = trimmed.match(/^[-*•]\s+(.+)$/);
        if (ulMatch) {
          if (inOl) {
            html.push('</ol>');
            inOl = false;
          }
          if (!inUl) {
            html.push('<ul class="md-list">');
            inUl = true;
          }
          html.push(`<li>${formatInlineMarkdown(ulMatch[1])}</li>`);
          continue;
        }
        const olMatch = trimmed.match(/^\d+\.\s+(.+)$/);
        if (olMatch) {
          if (inUl) {
            html.push('</ul>');
            inUl = false;
          }
          if (!inOl) {
            html.push('<ol class="md-list">');
            inOl = true;
          }
          html.push(`<li>${formatInlineMarkdown(olMatch[1])}</li>`);
          continue;
        }
        closeLists();
        html.push(`<p class="md-para">${formatInlineMarkdown(trimmed)}</p>`);
      }

      closeLists();
      return html.join('');
    })
    .join('');
}

function summarizeResult(result) {
  if (result == null) return '';
  if (typeof result === 'string') return result.slice(0, 1600);
  if (typeof result === 'object' && ('stdout' in result || 'stderr' in result)) {
    const lines = [];
    if (typeof result.exitCode === 'number') lines.push(`exitCode: ${result.exitCode}`);
    if (result.stdout) lines.push(String(result.stdout).slice(0, 1600));
    if (result.stderr) lines.push(`[stderr]\n${String(result.stderr).slice(0, 800)}`);
    return lines.join('\n').trim();
  }
  try {
    return JSON.stringify(result, null, 2).slice(0, 1800);
  } catch {
    return String(result).slice(0, 1400);
  }
}

export function extractSpokenSummary(text) {
  const clean = String(text || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/[#*_>-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return '';
  const sentences = clean.match(/[^.!?؟؛]+[.!?؟؛]?/g) || [clean];
  return sentences
    .slice(0, 2)
    .map((s) => s.trim())
    .filter(Boolean)
    .join(' ')
    .slice(0, 240);
}

const QUICK_PROMPTS = [
  {
    label: 'Observe Screen',
    prompt: 'Take a screenshot of my screen and tell me what is currently open.',
  },
  {
    label: 'Open Windows',
    prompt: 'List my currently open apps and windows.',
  },
  {
    label: 'PC Languages & Shell',
    prompt: 'What programming languages, SDK versions, and terminal shell are installed on my PC? Note any PATH issues.',
  },
  {
    label: 'Git Status',
    prompt: 'Check git status and the last 5 commits in the active project folder.',
  },
  {
    label: 'Inspect Project',
    prompt: 'Inspect the active project folder structure, detected stack, and available build/test scripts.',
  },
  {
    label: 'Run Project Tests',
    prompt: 'Detect the test command for the active project folder and run the tests.',
  },
  {
    label: 'Docker & Ollama',
    prompt: 'Check running Docker containers and list installed Ollama models.',
  },
];

export function createAgentConsole({
  feedEl,
  statusEl,
  coreStatusEl,
  stopBtnEl,
  resetBtnEl,
  onApprove,
  onCancel,
  onReset,
  onQuickPrompt,
}) {
  const items = [];
  const toolMap = new Map();
  const approvalMap = new Map();
  let busy = false;
  let statusText = 'READY';

  function syncStatus(label, isBusyFlag) {
    statusText = label;
    busy = isBusyFlag;
    if (statusEl) {
      statusEl.textContent = label;
      statusEl.classList.toggle('is-busy', isBusyFlag);
    }
    if (coreStatusEl) {
      coreStatusEl.textContent = label;
      coreStatusEl.dataset.state = isBusyFlag ? 'busy' : 'ready';
    }
    if (stopBtnEl) {
      stopBtnEl.disabled = !isBusyFlag;
    }
  }

  function render() {
    if (!feedEl) return;

    if (!items.length) {
      const chips = QUICK_PROMPTS.map(
        (q, idx) => `<button type="button" class="quick-chip" data-quick-idx="${idx}">${escapeHtml(q.label)}</button>`,
      ).join('');
      const pttHotkey =
        (typeof window !== 'undefined' && window.jarvisDesktop?.pttHotkey) || 'Ctrl+Alt+Space';
      feedEl.innerHTML = `<div class="agent-welcome">
        <div class="agent-welcome-badge">JARVIS · NEURAL ASSISTANT</div>
        <h2 class="agent-welcome-title">How can I help with your code today?</h2>
        <p class="agent-welcome-sub">
          Type an instruction below or press <kbd>${escapeHtml(pttHotkey)}</kbd> to talk. Read-only checks run automatically; commands that change files or run builds ask for your approval first.
        </p>
        <div class="quick-chips">${chips}</div>
      </div>`;
    } else {
      feedEl.innerHTML = items
        .map((item) => {
          if (item.kind === 'user') {
            return `<div class="agent-msg agent-msg-user">
              <div class="agent-msg-role">YOU</div>
              <div class="agent-msg-body" dir="auto">${escapeHtml(item.text)}</div>
            </div>`;
          }
          if (item.kind === 'assistant') {
            return `<div class="agent-msg agent-msg-bot">
              <div class="agent-msg-role">JARVIS</div>
              <div class="agent-msg-md" dir="auto">${renderMarkdownSafe(item.text)}</div>
            </div>`;
          }
          if (item.kind === 'tool') {
            const blocked = item.result && item.result.status === 'blocked';
            const cls = blocked ? 'is-blocked' : item.done ? 'is-done' : 'is-running';
            const badge = blocked ? 'BLOCKED' : item.done ? 'DONE' : 'RUNNING…';
            const argsPreview = escapeHtml(JSON.stringify(item.args || {}));
            const outPreview = item.done ? escapeHtml(summarizeResult(item.result)) : '';
            return `<details class="agent-tool-card ${cls}" ${blocked ? 'open' : ''}>
              <summary class="agent-tool-head">
                <span class="agent-tool-name"><span class="tool-dot"></span>${escapeHtml(item.name)}</span>
                <span class="agent-tool-badge">${badge}</span>
              </summary>
              <div class="agent-tool-args">Args: <code>${argsPreview}</code></div>
              ${outPreview ? `<pre class="agent-tool-out">${outPreview}</pre>` : ''}
            </details>`;
          }
          if (item.kind === 'approval') {
            const stateCls =
              item.status === 'approved'
                ? 'is-approved'
                : item.status === 'denied'
                  ? 'is-denied'
                  : 'is-pending';
            const statusLabel =
              item.status === 'approved'
                ? 'APPROVED'
                : item.status === 'denied'
                  ? item.reason || 'DENIED'
                  : 'APPROVAL REQUIRED';
            return `<div class="agent-approval-card ${stateCls}" data-approval-card="${escapeHtml(item.id)}" tabindex="0">
              <div class="agent-approval-head">
                <span class="agent-approval-tool">⚠ ${escapeHtml(item.tool)}</span>
                <span class="agent-approval-badge">${escapeHtml(statusLabel)}</span>
              </div>
              <div class="agent-approval-reason">${escapeHtml(item.risk?.reason || 'Requires explicit approval')}</div>
              <pre class="agent-approval-preview">${escapeHtml(item.preview || item.summary || '')}</pre>
              ${
                item.status === 'pending'
                  ? `<div class="agent-approval-actions">
                      <button type="button" class="btn-approve" data-approve-id="${escapeHtml(item.id)}" data-decision="approve">Approve (Enter)</button>
                      <button type="button" class="btn-deny" data-approve-id="${escapeHtml(item.id)}" data-decision="deny">Deny (Esc)</button>
                    </div>`
                  : ''
              }
            </div>`;
          }
          if (item.kind === 'screenshot') {
            return `<details class="agent-screenshot-card">
              <summary class="agent-screenshot-head">
                <span>🖥 Screen Capture (${escapeHtml(item.width)}×${escapeHtml(item.height)})</span>
                <span class="agent-tool-badge">VISION</span>
              </summary>
              <img class="agent-screenshot-img" src="${escapeHtml(item.dataUrl)}" alt="Captured screen preview" />
            </details>`;
          }
          if (item.kind === 'notice') {
            return `<div class="agent-notice ${item.level === 'error' ? 'is-error' : ''}">${escapeHtml(item.text)}</div>`;
          }
          return '';
        })
        .join('');
    }

    feedEl.scrollTop = feedEl.scrollHeight;
  }

  feedEl?.addEventListener('click', (e) => {
    const quickBtn = e.target.closest('[data-quick-idx]');
    if (quickBtn) {
      const idx = Number(quickBtn.dataset.quickIdx);
      const entry = QUICK_PROMPTS[idx];
      if (entry && onQuickPrompt) onQuickPrompt(entry.prompt);
      return;
    }

    const copyBtn = e.target.closest('[data-copy-code]');
    if (copyBtn) {
      const codeEl = copyBtn.closest('.md-code-block')?.querySelector('pre code');
      if (codeEl && navigator.clipboard?.writeText) {
        navigator.clipboard
          .writeText(codeEl.textContent || '')
          .then(() => {
            copyBtn.textContent = 'Copied!';
            setTimeout(() => {
              copyBtn.textContent = 'Copy';
            }, 1400);
          })
          .catch(() => {});
      }
      return;
    }

    const btn = e.target.closest('[data-approve-id]');
    if (!btn) return;
    const id = btn.dataset.approveId;
    const approved = btn.dataset.decision === 'approve';
    if (onApprove) onApprove(id, approved);
  });

  feedEl?.addEventListener('keydown', (e) => {
    const card = e.target.closest('[data-approval-card].is-pending');
    if (!card) return;
    const id = card.dataset.approvalCard;
    if (e.key === 'Enter') {
      e.preventDefault();
      if (onApprove) onApprove(id, true);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      if (onApprove) onApprove(id, false);
    }
  });

  stopBtnEl?.addEventListener('click', () => {
    if (onCancel) onCancel();
  });

  resetBtnEl?.addEventListener('click', () => {
    if (onReset) onReset();
  });

  syncStatus('READY', false);
  render();

  return {
    addUserMessage(text) {
      syncStatus('THINKING…', true);
      items.push({ kind: 'user', text });
      render();
    },

    setStatus(label, isBusyFlag) {
      syncStatus(label, isBusyFlag);
    },

    hydrateHistory(messages = []) {
      items.length = 0;
      toolMap.clear();
      approvalMap.clear();
      for (const msg of Array.isArray(messages) ? messages : []) {
        if (!msg || !msg.text) continue;
        items.push({
          kind: msg.role === 'assistant' ? 'assistant' : 'user',
          text: String(msg.text),
        });
      }
      syncStatus('READY', false);
      render();
    },

    handleEvent(ev) {
      if (!ev || typeof ev !== 'object') return;

      if (ev.type === 'tool_call') {
        syncStatus(`RUNNING ${String(ev.name || 'TOOL').toUpperCase()}`, true);
        const idx =
          items.push({
            kind: 'tool',
            id: ev.id,
            name: ev.name,
            args: ev.args,
            done: false,
            result: null,
          }) - 1;
        if (ev.id) toolMap.set(ev.id, idx);
        render();
        return;
      }

      if (ev.type === 'tool_result') {
        const idx = ev.id ? toolMap.get(ev.id) : undefined;
        if (typeof idx === 'number' && items[idx]) {
          items[idx].done = true;
          items[idx].result = ev.result;
        } else {
          items.push({
            kind: 'tool',
            id: ev.id || '',
            name: ev.name,
            args: {},
            done: true,
            result: ev.result,
          });
        }
        syncStatus('THINKING…', true);
        render();
        return;
      }

      if (ev.type === 'approval_request') {
        syncStatus('APPROVAL NEEDED', true);
        const idx =
          items.push({
            kind: 'approval',
            id: ev.id,
            tool: ev.tool,
            args: ev.args,
            risk: ev.risk,
            summary: ev.summary,
            preview: ev.preview,
            status: 'pending',
            reason: '',
          }) - 1;
        approvalMap.set(ev.id, idx);
        render();
        const card = feedEl?.querySelector(`[data-approval-card="${CSS.escape(ev.id)}"]`);
        card?.focus();
        return;
      }

      if (ev.type === 'approval_resolved') {
        const idx = approvalMap.get(ev.id);
        if (typeof idx === 'number' && items[idx]) {
          items[idx].status = ev.approved ? 'approved' : 'denied';
          items[idx].reason = ev.reason || '';
        }
        syncStatus(ev.approved ? 'EXECUTING…' : 'THINKING…', true);
        render();
        return;
      }

      if (ev.type === 'text') {
        items.push({ kind: 'assistant', text: ev.text });
        render();
        return;
      }

      if (ev.type === 'screenshot' && ev.dataUrl) {
        items.push({
          kind: 'screenshot',
          dataUrl: ev.dataUrl,
          width: ev.width || 0,
          height: ev.height || 0,
        });
        render();
        return;
      }

      if (ev.type === 'queued') {
        items.push({ kind: 'notice', level: 'info', text: `Queued: ${ev.text}` });
        render();
        return;
      }

      if (ev.type === 'cancelled') {
        syncStatus('CANCELLED', false);
        items.push({ kind: 'notice', level: 'info', text: ev.message || 'Cancelled.' });
        render();
        return;
      }

      if (ev.type === 'error') {
        items.push({ kind: 'notice', level: 'error', text: `Agent error: ${ev.message || 'Unknown error'}` });
        syncStatus('ERROR', false);
        render();
        return;
      }

      if (ev.type === 'done') {
        if (statusText !== 'ERROR' && statusText !== 'CANCELLED') {
          syncStatus('READY', false);
        } else {
          busy = false;
          if (stopBtnEl) stopBtnEl.disabled = true;
        }
        render();
        return;
      }

      if (ev.type === 'reset') {
        syncStatus('READY', false);
        items.length = 0;
        toolMap.clear();
        approvalMap.clear();
        render();
      }
    },
  };
}
