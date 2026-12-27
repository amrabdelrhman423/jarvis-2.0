#!/usr/bin/env node
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadDotEnv } from '../server/server.mjs';
import { createAgentService } from '../electron/agent/agentService.mjs';
import { getDefaultRoot } from '../electron/agent/workspace.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

loadDotEnv(ROOT_DIR);

if (!process.env.GEMINI_API_KEY) {
  console.error('Missing GEMINI_API_KEY in .env or environment.');
  process.exit(1);
}

const rl = readline.createInterface({ input, output });
const pendingQueue = [];

const service = createAgentService({
  roots: [process.env.JARVIS_AGENT_ROOT || getDefaultRoot()],
  model: process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite',
  onEvent: (ev) => {
    if (ev.type === 'tool_call') {
      console.log(`\n[tool] ${ev.name} ${JSON.stringify(ev.args || {})}`);
    } else if (ev.type === 'tool_result') {
      const preview = JSON.stringify(ev.result ?? '').slice(0, 300);
      console.log(`[result] ${ev.name}: ${preview}`);
    } else if (ev.type === 'approval_request') {
      pendingQueue.push(ev);
    } else if (ev.type === 'text') {
      console.log(`\nJarvis: ${ev.text}\n`);
    } else if (ev.type === 'error') {
      console.error(`\n[error] ${ev.message}\n`);
    }
  },
});

console.log('Jarvis 2.0 ADK Developer Agent CLI (type "exit" to quit, "/reset" for new chat)\n');
const env = await service.getEnvironment();
console.log(`Environment: ${env.summary}`);
if (env.issues?.length) {
  console.log(`Notes: ${env.issues.join(' | ')}`);
}
console.log('');

async function drainApprovals() {
  while (pendingQueue.length > 0) {
    const req = pendingQueue.shift();
    console.log(`\n⚠ Jarvis wants to run (${req.risk?.reason || 'approval needed'}):`);
    console.log(
      String(req.preview || req.summary || '')
        .split('\n')
        .map((l) => `  ${l}`)
        .join('\n'),
    );
    const ans = (await rl.question('  Approve? [y/N] ')).trim().toLowerCase();
    const approved = ans === 'y' || ans === 'yes';
    await service.respondApproval(req.id, approved);
  }
}

try {
  while (true) {
    const line = (await rl.question('you> ')).trim();
    if (!line) continue;
    if (line === 'exit' || line === 'quit') break;
    if (line === '/reset') {
      await service.reset();
      console.log('Session reset.\n');
      continue;
    }
    await service.send(line);
    await drainApprovals();
  }
} finally {
  rl.close();
}
