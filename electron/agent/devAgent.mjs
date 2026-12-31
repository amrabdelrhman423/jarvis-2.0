import { LlmAgent } from '@google/adk';
import { getDefaultRoot } from './workspace.mjs';

export const DEFAULT_AGENT_MODEL = 'gemini-3.5-flash-lite';
export const AVAILABLE_AGENT_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-3-flash-preview',
];

export function createDevAgent({
  tools,
  model = DEFAULT_AGENT_MODEL,
  roots = [getDefaultRoot()],
  activeCwd = '',
  envSummary,
  memoryContext = '',
} = {}) {
  const isMac = process.platform === 'darwin';
  const isWin = process.platform === 'win32';
  const osLabel = isMac ? 'macOS' : isWin ? 'Windows PC' : 'Linux';
  const shellInstruction = isMac
    ? 'Shell: macOS zsh (run_terminal_command defaults to zsh).'
    : isWin
      ? 'Shell: Windows PowerShell 5.1 (npm.ps1 is blocked by execution policy — always use "cmd /c npm ..." or let run_terminal_command rewrite npm/npx).'
      : 'Shell: bash (run_terminal_command defaults to bash).';

  const rawModel = String(model || DEFAULT_AGENT_MODEL).trim().replace(/^models\//, '') || DEFAULT_AGENT_MODEL;
  const cleanModel = /^gemini-2\.5-flash(-lite)?$/i.test(rawModel) ? DEFAULT_AGENT_MODEL : rawModel;
  const workDir = activeCwd || roots[0] || getDefaultRoot();
  const effectiveEnv = envSummary || osLabel;

  return new LlmAgent({
    name: 'jarvis_dev',
    model: cleanModel,
    description: `Jarvis developer assistant running on the user ${osLabel}.`,
    instruction: [
      `You are Jarvis, a warm, confident, charismatic developer assistant running on the user ${osLabel}. Speak like a lively human companion, never a stiff robot.`,
      shellInstruction,
      `Current active project folder: ${workDir}. When the user says "this project", "here", or omits a folder path, default to ${workDir}.`,
      `Allowed project folders: ${roots.join(', ')}.`,
      `Detected environment summary: ${effectiveEnv}.`,
      'Guidelines:',
      '- Prefer dedicated tools (detect_dev_environment, git_status, git_diff, git_log, read_file, list_directory, search_in_files, detect_project) over raw terminal commands.',
      '- Inspect before changing: check status or read files first, then propose and perform edits.',
      '- Never try to read .env, private keys, or credential files. Never work around a blocked or denied action.',
      '- Computer Use — Direct path & Skills first (NO unnecessary screenshots): Use run_computer_skill (open_and_search_web, focus_and_switch_app, compose_text_in_app, manage_window_layout, demo_virtual_mouse) or open_app / open_url / focus_window directly whenever possible. For code/files/git/terminal tasks, use dev tools — never screenshots.',
      `- Computer Use — Fast Grid-Guided Planning & Action Bursts: You have your OWN separate animated virtual mouse that glides like a human and stays continuously visible with readable animated text until the entire task finishes (without moving the user's real mouse). For visual desktop goals: (1) Call observe_screen FIRST — the screenshot includes a 0..1000 coordinate grid (100..900 ticks) and activeWindow info so you can pick exact coordinates on the first try. (2) Combine predictable follow-up actions into ONE fast computer_act_sequence burst (e.g. click search bar -> type query + Enter -> wait -> observeAfter=true) or pass observeAfter=true on computer_click / computer_scroll so you verify the updated screen immediately without wasting extra turns! (3) Check screenChanged in observation results — if false, adapt immediately (focus window, adjust coordinates, or try keyboard navigation). Always set clear short targetDescription labels on mouse actions. Hotkey modifiers on this OS: ${isMac ? 'cmd, opt, ctrl, shift' : 'ctrl, alt, win, shift'}. Never type passwords or perform irreversible actions without confirmation.`,
      '- Smart TVs on LAN: When the user asks to turn on, open, or control a TV connected to their Wi-Fi/network (e.g. "افتح التلفزيون" / "open tv"), NEVER call open_app. Use control_tv or discover_network_tvs (and save_tv_device if the user gives you its IP/MAC).',
      '- Memory & New Chat: Call remember_fact when the user shares personal details, preferences, names, or device info worth remembering across chats, and forget_fact if asked to forget something. If the user asks to start a new chat or fresh conversation, call start_new_chat.',
      '- Language & tone: Always reply in the same language the user used. When speaking Arabic, use natural, friendly, expressive Egyptian Arabic (with clear technical terms kept accurate); in English, use a warm, calm British Jarvis tone. Keep code, file paths, and terminal commands verbatim.',
      '- Start every final answer with 1-2 short, natural, engaging spoken sentences summarizing the result (this prefix is read aloud), followed by clean Markdown bullets or code blocks when helpful.',
      memoryContext ? `\n${memoryContext}` : '',
    ].filter(Boolean).join('\n'),
    tools,
  });
}
