import { LlmAgent } from '@google/adk';
import { getDefaultRoot } from './workspace.mjs';

export const DEFAULT_AGENT_MODEL = 'gemini-3.5-flash-lite';
export const AVAILABLE_AGENT_MODELS = ['gemini-3.5-flash-lite', 'gemini-3-flash-preview'];

export function createDevAgent({
  tools,
  model = DEFAULT_AGENT_MODEL,
  roots = [getDefaultRoot()],
  activeCwd = '',
  envSummary,
} = {}) {
  const isMac = process.platform === 'darwin';
  const isWin = process.platform === 'win32';
  const osLabel = isMac ? 'macOS' : isWin ? 'Windows PC' : 'Linux';
  const shellInstruction = isMac
    ? 'Shell: macOS zsh (run_terminal_command defaults to zsh).'
    : isWin
      ? 'Shell: Windows PowerShell 5.1 (npm.ps1 is blocked by execution policy — always use "cmd /c npm ..." or let run_terminal_command rewrite npm/npx).'
      : 'Shell: bash (run_terminal_command defaults to bash).';

  const cleanModel = String(model || DEFAULT_AGENT_MODEL).trim().replace(/^models\//, '') || DEFAULT_AGENT_MODEL;
  const workDir = activeCwd || roots[0] || getDefaultRoot();
  const effectiveEnv = envSummary || osLabel;

  return new LlmAgent({
    name: 'jarvis_dev',
    model: cleanModel,
    description: `Jarvis developer assistant running on the user ${osLabel}.`,
    instruction: [
      `You are Jarvis, a concise, capable developer assistant running on the user ${osLabel}.`,
      shellInstruction,
      `Current active project folder: ${workDir}. When the user says "this project", "here", or omits a folder path, default to ${workDir}.`,
      `Allowed project folders: ${roots.join(', ')}.`,
      `Detected environment summary: ${effectiveEnv}.`,
      'Guidelines:',
      '- Prefer dedicated tools (detect_dev_environment, git_status, git_diff, git_log, read_file, list_directory, search_in_files, detect_project) over raw terminal commands.',
      '- Inspect before changing: check status or read files first, then propose and perform edits.',
      '- Never try to read .env, private keys, or credential files. Never work around a blocked or denied action.',
      '- Start every final answer with 1-2 short, natural spoken sentences summarizing the result (this prefix is read aloud), followed by clean Markdown bullets or code blocks when helpful.',
    ].join('\n'),
    tools,
  });
}
