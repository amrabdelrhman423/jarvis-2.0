import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createAgentService } from '../electron/agent/agentService.mjs';
import { getDefaultRoot } from '../electron/agent/workspace.mjs';
import { extractSpokenSummary, renderMarkdownSafe } from '../src/components/AgentConsole.js';

test('renderMarkdownSafe escapes HTML and formats code blocks, headings, lists, and inline code', () => {
  const md = [
    '## Status',
    '- **Node**: `v24.15.0`',
    '- <script>alert(1)</script>',
    '```bash',
    'cmd /c npm test',
    '```',
  ].join('\n');
  const html = renderMarkdownSafe(md);
  assert.equal(html.includes('<script>'), false);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /<h3 class="md-heading">Status<\/h3>/);
  assert.match(html, /<strong>Node<\/strong>/);
  assert.match(html, /<code class="md-inline-code">v24\.15\.0<\/code>/);
  assert.match(html, /data-copy-code="1"/);
  assert.match(html, /cmd \/c npm test/);
});

test('extractSpokenSummary handles Arabic sentences and question marks', () => {
  const ar = 'تم فحص المشروع بنجاح؟ كل الاختبارات نجحت! جملة ثالثة طويلة.';
  const summary = extractSpokenSummary(ar);
  assert.equal(summary, 'تم فحص المشروع بنجاح؟ كل الاختبارات نجحت!');
});

test('agentService maps ADK events, pauses for approval, and resumes with confirmation payload', async () => {
  const receivedEvents = [];
  const runnerInputs = [];

  const testRoot = getDefaultRoot();
  const testRepo = path.join(testRoot, 'jarvis-2.0');

  const fakeRunner = {
    async *runAsync({ newMessage }) {
      runnerInputs.push(newMessage);
      const part = newMessage.parts[0];
      if (part.text) {
        yield {
          author: 'jarvis_dev',
          content: {
            parts: [{ functionCall: { id: 'c1', name: 'git_status', args: { repoPath: testRepo } } }],
          },
        };
        yield {
          author: 'jarvis_dev',
          content: {
            parts: [{ functionResponse: { id: 'c1', name: 'git_status', response: { ok: true, stdout: '## main' } } }],
          },
        };
        yield {
          author: 'jarvis_dev',
          content: {
            parts: [
              {
                functionCall: {
                  id: 'adk-confirm-1',
                  name: 'adk_request_confirmation',
                  args: {
                    originalFunctionCall: {
                      id: 'c2',
                      name: 'run_terminal_command',
                      args: { command: 'npm test', cwd: testRepo },
                    },
                  },
                },
              },
            ],
          },
        };
      } else if (part.functionResponse?.name === 'adk_request_confirmation') {
        yield {
          author: 'jarvis_dev',
          content: {
            parts: [{ functionResponse: { id: 'c2', name: 'run_terminal_command', response: { exitCode: 0 } } }],
          },
        };
        yield {
          author: 'jarvis_dev',
          content: {
            parts: [{ text: 'All tests passed.' }],
          },
        };
      }
    },
  };

  const service = createAgentService({
    roots: [testRoot],
    onEvent: (ev) => receivedEvents.push(ev),
    runnerFactory: async () => ({ runner: fakeRunner, sessionId: 's1' }),
  });

  await service.send('Run git status and npm test');
  const approvalReq = receivedEvents.find((e) => e.type === 'approval_request');
  assert.ok(approvalReq, 'Expected approval_request event');
  assert.equal(approvalReq.id, 'adk-confirm-1');
  assert.equal(approvalReq.tool, 'run_terminal_command');
  assert.match(approvalReq.preview, process.platform === 'win32' ? /cmd \/c npm test/ : /npm test/);

  await service.respondApproval('adk-confirm-1', true);
  assert.equal(runnerInputs.length, 2);
  assert.deepEqual(runnerInputs[1].parts[0].functionResponse, {
    id: 'adk-confirm-1',
    name: 'adk_request_confirmation',
    response: { confirmed: true },
  });

  assert.ok(receivedEvents.some((e) => e.type === 'text' && e.text === 'All tests passed.'));
  assert.ok(receivedEvents.some((e) => e.type === 'done'));
});

test('agentService auto-denies pending approval on timeout and supports cancel', async () => {
  const receivedEvents = [];
  const runnerInputs = [];

  const testRoot = getDefaultRoot();
  const fakeRunner = {
    async *runAsync({ newMessage }) {
      runnerInputs.push(newMessage);
      if (newMessage.parts[0].text) {
        yield {
          author: 'jarvis_dev',
          content: {
            parts: [
              {
                functionCall: {
                  id: 'adk-timeout-1',
                  name: 'adk_request_confirmation',
                  args: {
                    originalFunctionCall: { id: 'c9', name: 'write_file', args: { path: path.join(testRoot, 'a.txt'), content: 'hi' } },
                  },
                },
              },
            ],
          },
        };
      } else {
        yield {
          author: 'jarvis_dev',
          content: { parts: [{ text: 'Denied by timeout.' }] },
        };
      }
    },
  };

  const service = createAgentService({
    roots: [testRoot],
    approvalTimeoutMs: 60,
    onEvent: (ev) => receivedEvents.push(ev),
    runnerFactory: async () => ({ runner: fakeRunner, sessionId: 's2' }),
  });

  await service.send('Write a file');
  await new Promise((r) => setTimeout(r, 150));

  assert.ok(
    receivedEvents.some((e) => e.type === 'approval_resolved' && e.id === 'adk-timeout-1' && e.approved === false),
    'Expected auto-deny approval_resolved event',
  );
  assert.equal(runnerInputs.length, 2);
  assert.equal(runnerInputs[1].parts[0].functionResponse.response.confirmed, false);

  const cancelRes = service.cancel();
  assert.equal(cancelRes.ok, true);
});
