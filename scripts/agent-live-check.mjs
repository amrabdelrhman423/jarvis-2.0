import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { loadDotEnv } from '../server/server.mjs';
import { createAgentService } from '../electron/agent/agentService.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const TMP_FILE = path.join(ROOT_DIR, 'tmp-agent-check.txt');

loadDotEnv(ROOT_DIR);

if (!process.env.GEMINI_API_KEY) {
  console.error('GEMINI_API_KEY not found in .env');
  process.exit(1);
}

const events = [];
const approvals = [];

const service = createAgentService({
  roots: ['D:\\'],
  model: process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite',
  onEvent: (ev) => {
    events.push(ev);
    if (ev.type === 'approval_request') {
      approvals.push(ev);
    }
  },
});

try {
  if (fs.existsSync(TMP_FILE)) fs.unlinkSync(TMP_FILE);

  // 1. Auto read-only tool call
  console.log('1) Asking agent for Node version...');
  await service.send('Use your tools to check what Node.js version is installed on this PC and tell me.');
  const sawReadOnlyTool = events.some(
    (e) => e.type === 'tool_call' && (e.name === 'detect_dev_environment' || e.name === 'run_terminal_command'),
  );
  const reply1 = events.filter((e) => e.type === 'text').map((e) => e.text).join('\n');
  console.log('   Reply 1:', reply1.slice(0, 200));
  assert.equal(sawReadOnlyTool, true, 'Expected an automatic read-only tool call');
  assert.match(reply1, /24\./, 'Expected Node 24 version in reply');

  // 2. Write file requiring explicit approval
  console.log('2) Asking agent to create temporary file (should pause for approval)...');
  await service.send(`Use write_file to create ${TMP_FILE} with the exact content "jarvis-adk-ok".`);
  assert.ok(approvals.length >= 1, 'Expected an approval_request before writing file');
  const writeReq = approvals.at(-1);
  assert.equal(writeReq.tool, 'write_file');
  assert.equal(fs.existsSync(TMP_FILE), false, 'File must NOT exist before approval');

  console.log('3) Approving write_file...');
  await service.respondApproval(writeReq.id, true);
  assert.equal(fs.existsSync(TMP_FILE), true, 'File should exist after approval');
  assert.match(fs.readFileSync(TMP_FILE, 'utf8'), /jarvis-adk-ok/);

  console.log('AGENT_LIVE_CHECK_OK');
} finally {
  if (fs.existsSync(TMP_FILE)) {
    fs.unlinkSync(TMP_FILE);
  }
}
