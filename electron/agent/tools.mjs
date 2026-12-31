import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { FunctionTool } from '@google/adk';
import { z } from 'zod';
import { classifyCommand } from './commandPolicy.mjs';
import { runCommand, rewriteNpmForPowerShell, getDefaultShell } from './terminal.mjs';
import { detectDevEnvironment } from './envDetect.mjs';
import { isSecretFile } from './workspace.mjs';
import {
  classifyGuiRisk,
  focusWindow,
  getScreenSize,
  listOpenWindows,
  mouseClick,
  mouseDrag,
  mouseMove,
  mouseScroll,
  normalizedToLogical,
  observeDesktop,
  openApp,
  pressKey,
  resolveAppName,
  typeText,
} from './computerUse.mjs';
import { COMPUTER_SKILLS, listComputerSkills, runComputerSkill } from './computerSkills.mjs';
import { controlTv, discoverNetworkTvs } from './tvControl.mjs';

export function pruneOlderScreenshots(contents) {
  if (!Array.isArray(contents)) return 0;
  let pruned = 0;
  for (let i = 0; i < contents.length; i++) {
    const msg = contents[i];
    if (!msg || !Array.isArray(msg.parts)) continue;
    let changed = false;
    const nextParts = msg.parts.map((part) => {
      if (part?.inlineData?.mimeType && /^image\//i.test(part.inlineData.mimeType)) {
        pruned += 1;
        changed = true;
        return { text: '[earlier screenshot omitted to keep planning fast]' };
      }
      return part;
    });
    if (changed) {
      msg.parts = nextParts;
    }
  }
  return pruned;
}

export class VisionFunctionTool extends FunctionTool {
  constructor(options) {
    super(options);
    this.pendingImage = options.pendingImage;
  }

  async processLlmRequest(req) {
    await super.processLlmRequest(req);
    const img = this.pendingImage?.get?.();
    if (img && img.base64 && req?.llmRequest?.contents) {
      // Strip stale older screenshots so token count and latency stay constant across steps
      pruneOlderScreenshots(req.llmRequest.contents);
      const gridNote = img.hasGrid
        ? ' A subtle 0..1000 coordinate grid (ticks at 100..900) is overlaid on this image to help you pick exact click targets.'
        : '';
      const winNote = img.activeWindow?.app
        ? ` Active window: "${img.activeWindow.app}" — "${img.activeWindow.title || ''}".`
        : '';
      const changeNote =
        img.screenChanged === false
          ? ' WARNING: The screen looks unchanged since the previous screenshot — adjust your coordinates, scroll target, or focus before retrying.'
          : '';
      req.llmRequest.contents.push({
        role: 'user',
        parts: [
          {
            text: `Live screenshot (${img.width}x${img.height} logical px).${gridNote}${winNote}${changeNote}`,
          },
          {
            inlineData: {
              mimeType: img.mimeType || 'image/jpeg',
              data: img.base64,
            },
          },
        ],
      });
      this.pendingImage.clear();
    }
  }
}

const SKIP_DIRS = new Set(['node_modules', '.git', 'build', 'dist', '.next', '.dart_tool', '__pycache__', '.venv', 'venv']);
const MAX_READ_BYTES = 200 * 1024;

function execGit(repoPath, args, timeoutMs = 15000) {
  return new Promise((resolve) => {
    execFile(
      'git',
      args,
      { cwd: repoPath, timeout: timeoutMs, windowsHide: true, maxBuffer: 512 * 1024 },
      (err, stdout, stderr) => {
        resolve({
          ok: !err,
          exitCode: err ? (typeof err.code === 'number' ? err.code : 1) : 0,
          stdout: String(stdout || '').trim(),
          stderr: String(stderr || '').trim(),
        });
      },
    );
  });
}

function listTree(dirPath, maxDepth = 2, currentDepth = 0, limit = 160, entries = []) {
  if (currentDepth > maxDepth || entries.length >= limit) return entries;
  let items = [];
  try {
    items = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return entries;
  }

  items.sort((a, b) => {
    if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  for (const item of items) {
    if (entries.length >= limit) break;
    if (item.isDirectory() && SKIP_DIRS.has(item.name)) continue;
    if (!item.isDirectory() && isSecretFile(item.name)) continue;

    const fullPath = path.join(dirPath, item.name);
    entries.push({
      name: item.name,
      path: fullPath,
      type: item.isDirectory() ? 'dir' : 'file',
      depth: currentDepth,
    });
    if (item.isDirectory() && currentDepth < maxDepth) {
      listTree(fullPath, maxDepth, currentDepth + 1, limit, entries);
    }
  }
  return entries;
}

function matchSimpleGlob(fileName, globStr) {
  if (!globStr) return true;
  const escaped = globStr.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`, 'i').test(fileName);
}

function searchFilesRecursive(dirPath, query, globStr, maxMatches = 60, matches = [], state = { filesScanned: 0 }) {
  if (matches.length >= maxMatches || state.filesScanned > 600) return matches;
  let items = [];
  try {
    items = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return matches;
  }

  const needle = query.toLowerCase();
  for (const item of items) {
    if (matches.length >= maxMatches || state.filesScanned > 600) break;
    const full = path.join(dirPath, item.name);
    if (item.isDirectory()) {
      if (SKIP_DIRS.has(item.name)) continue;
      searchFilesRecursive(full, query, globStr, maxMatches, matches, state);
      continue;
    }
    if (isSecretFile(item.name) || !matchSimpleGlob(item.name, globStr)) continue;

    let stat;
    try {
      stat = fs.statSync(full);
    } catch {
      continue;
    }
    if (!stat.isFile() || stat.size > MAX_READ_BYTES) continue;

    state.filesScanned += 1;
    let content;
    try {
      content = fs.readFileSync(full, 'utf8');
    } catch {
      continue;
    }
    if (content.includes('\u0000')) continue; // skip binary files

    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length && matches.length < maxMatches; i++) {
      if (lines[i].toLowerCase().includes(needle)) {
        matches.push({
          file: full,
          line: i + 1,
          text: lines[i].trim().slice(0, 200),
        });
      }
    }
  }
  return matches;
}

export function buildDiffPreview(beforeText, afterText, maxLines = 24) {
  const before = String(beforeText ?? '').split(/\r?\n/);
  const after = String(afterText ?? '').split(/\r?\n/);
  const out = [];
  const maxLen = Math.max(before.length, after.length);
  for (let i = 0; i < maxLen && out.length < maxLines; i++) {
    const b = before[i];
    const a = after[i];
    if (b === a) continue;
    if (b !== undefined) out.push(`- ${b.slice(0, 140)}`);
    if (a !== undefined && out.length < maxLines) out.push(`+ ${a.slice(0, 140)}`);
  }
  if (!out.length) return '(no line changes)';
  if (out.length >= maxLines) out.push('... (preview truncated)');
  return out.join('\n');
}

export function buildApprovalPreview(toolName, args = {}, workspace, activeCwd = '') {
  if (toolName === 'run_terminal_command') {
    const shell = args.shell || getDefaultShell();
    const cmd = shell === 'powershell' && process.platform === 'win32'
      ? rewriteNpmForPowerShell(args.command || '')
      : String(args.command || '');
    const cwd = args.cwd || activeCwd || workspace?.roots?.[0] || process.cwd();
    const policy = classifyCommand(args.command || '', shell);
    return {
      risk: policy,
      summary: `${cmd}`,
      detail: `Shell: ${shell}\nFolder: ${cwd}\nCommand: ${cmd}`,
    };
  }

  if (toolName === 'write_file') {
    let diff = '';
    try {
      const resolved = workspace.resolveInside(args.path, { forWrite: true });
      const existing = fs.existsSync(resolved) ? fs.readFileSync(resolved, 'utf8') : '';
      diff = buildDiffPreview(existing, args.content || '');
    } catch (err) {
      diff = `(${err instanceof Error ? err.message : String(err)})`;
    }
    return {
      risk: { level: 'approve', reason: 'Writes a file on disk' },
      summary: `Write ${args.path}`,
      detail: `File: ${args.path}\nBytes: ${Buffer.byteLength(String(args.content || ''), 'utf8')}\n\n${diff}`,
    };
  }

  if (toolName === 'replace_in_file') {
    const diff = buildDiffPreview(args.find || '', args.replace || '');
    return {
      risk: { level: 'approve', reason: 'Edits an existing file on disk' },
      summary: `Edit ${args.path}`,
      detail: `File: ${args.path}\n\n${diff}`,
    };
  }

  if (toolName === 'git_commit') {
    return {
      risk: { level: 'approve', reason: 'Creates a git commit' },
      summary: `git commit -m "${args.message || ''}"`,
      detail: `Repo: ${args.repoPath}\nStage all: ${Boolean(args.addAll)}\nMessage: ${args.message || ''}`,
    };
  }

  if (toolName === 'computer_move') {
    const desc = args.targetDescription ? ` (${args.targetDescription})` : '';
    return {
      risk: { level: 'approve', reason: 'Moves the mouse cursor' },
      summary: `Move to (${args.x}, ${args.y})${desc}`,
      detail: `Normalized coords (0..1000): x=${args.x}, y=${args.y}`,
    };
  }

  if (toolName === 'computer_click') {
    const desc = args.targetDescription ? ` (${args.targetDescription})` : '';
    return {
      risk: { level: 'approve', reason: 'Clicks on the desktop screen' },
      summary: `${args.doubleClick ? 'Double-click' : args.button === 'right' ? 'Right-click' : 'Click'} (${args.x}, ${args.y})${desc}`,
      detail: `Normalized coords (0..1000): x=${args.x}, y=${args.y}\nButton: ${args.button || 'left'}\nDouble-click: ${Boolean(args.doubleClick)}${args.targetDescription ? `\nTarget: ${args.targetDescription}` : ''}`,
    };
  }

  if (toolName === 'computer_drag') {
    return {
      risk: { level: 'approve', reason: 'Drags on the desktop screen' },
      summary: `Drag (${args.fromX},${args.fromY}) → (${args.toX},${args.toY})`,
      detail: `From: (${args.fromX}, ${args.fromY})\nTo: (${args.toX}, ${args.toY})`,
    };
  }

  if (toolName === 'computer_scroll') {
    return {
      risk: { level: 'approve', reason: 'Scrolls on the desktop screen' },
      summary: `Scroll ${args.direction} (${args.amount || 5})`,
      detail: `Direction: ${args.direction}\nAmount: ${args.amount || 5}`,
    };
  }

  if (toolName === 'computer_type') {
    const previewText = args.sensitive ? '•••••••• (sensitive)' : String(args.text || '').slice(0, 120);
    return {
      risk: { level: 'approve', reason: args.sensitive ? 'Types sensitive text' : 'Types text into the active window' },
      summary: `Type "${previewText}"${args.pressEnter ? ' + Enter' : ''}`,
      detail: `Text: ${previewText}\nPress Enter: ${Boolean(args.pressEnter)}`,
    };
  }

  if (toolName === 'computer_press_key') {
    const combo = [...(Array.isArray(args.modifiers) ? args.modifiers : []), args.key].filter(Boolean).join('+');
    const policy = classifyGuiRisk(toolName, args, 'drive');
    return {
      risk: policy.level === 'approve' ? policy : { level: 'approve', reason: 'Presses a keyboard shortcut' },
      summary: `Press ${combo}`,
      detail: `Key: ${args.key}\nModifiers: ${(args.modifiers || []).join(', ') || 'none'}`,
    };
  }

  if (toolName === 'open_app') {
    return {
      risk: { level: 'approve', reason: 'Opens a desktop application' },
      summary: `Open app "${args.appName}"`,
      detail: `App: ${resolveAppName(args.appName)}`,
    };
  }

  return {
    risk: { level: 'approve', reason: 'Tool requires user confirmation' },
    summary: `${toolName}(${JSON.stringify(args).slice(0, 120)})`,
    detail: JSON.stringify(args, null, 2).slice(0, 800),
  };
}

export function createDevTools({
  workspace,
  defaultTimeoutSec = 60,
  auditLog = () => {},
  onHudScene = () => {},
  openFolderFn = null,
  openUrlFn = null,
  getAbortSignal = () => undefined,
  getActiveCwd = () => workspace?.roots?.[0] || process.cwd(),
  taskStore = null,
  onTasksChanged = () => {},
  chatMemory = null,
  onStartNewChat = null,
  tvStore = null,
  getComputerUseMode = null,
  getHumanMouse = () => true,
  onCursorEvent = null,
  setOverlayVisible = () => {},
  onScreenshot = () => {},
  prepareForGuiAction = async () => {},
  getScreenshotCount = () => 0,
  incScreenshotCount = () => 1,
  maxScreenshotsPerTurn = 8,
} = {}) {
  const resolveTarget = (p, opts) => {
    const raw = String(p || '').trim();
    const target = !raw || raw === '.' ? getActiveCwd() : raw;
    return workspace.resolveInside(target, opts);
  };
  const detectEnvTool = new FunctionTool({
    name: 'detect_dev_environment',
    description:
      'Detects programming languages, SDK versions, installed developer tools, Ollama models, terminal/shell details, and known PATH issues on this machine.',
    parameters: z.object({
      force: z.boolean().optional().describe('Set true to bypass the 10-minute cache and re-probe live.'),
    }),
    execute: async ({ force }) => {
      return await detectDevEnvironment({ force: Boolean(force) });
    },
  });

  const runTerminalTool = new FunctionTool({
    name: 'run_terminal_command',
    description:
      'Runs a shell command inside an allowed project folder (PowerShell/cmd/WSL on Windows, zsh/bash on macOS/Linux). Read-only commands run automatically; modifying commands pause for user approval; destructive commands are blocked. Note: under Windows PowerShell, npm/npx are automatically run via "cmd /c".',
    parameters: z.object({
      command: z.string().min(1).describe('The exact shell command to run.'),
      cwd: z.string().optional().describe('Working directory (must be inside an allowed folder). Defaults to the active project folder.'),
      shell: z.enum(['powershell', 'cmd', 'wsl', 'zsh', 'bash']).optional().describe('Shell to execute in (defaults to powershell on Windows, zsh on macOS, bash on Linux).'),
      timeoutSec: z.number().int().min(1).max(600).optional().describe('Timeout in seconds (default 60, max 600).'),
    }),
    requireConfirmation: (args) => {
      const policy = classifyCommand(args.command, args.shell || getDefaultShell());
      return policy.level === 'approve';
    },
    execute: async ({ command, cwd, shell, timeoutSec }) => {
      const effectiveShell = shell || getDefaultShell();
      const policy = classifyCommand(command, effectiveShell);
      if (policy.level === 'blocked') {
        auditLog({ tool: 'run_terminal_command', blocked: true, command, reason: policy.reason });
        return { status: 'blocked', error: `Blocked command: ${policy.reason}` };
      }

      let safeCwd;
      try {
        safeCwd = resolveTarget(cwd, { allowSecret: true });
      } catch (err) {
        return { status: 'error', error: err instanceof Error ? err.message : String(err) };
      }

      const result = await runCommand({
        command,
        cwd: safeCwd,
        shell: effectiveShell,
        timeoutSec: timeoutSec || defaultTimeoutSec,
        signal: getAbortSignal(),
      });

      auditLog({
        tool: 'run_terminal_command',
        command: result.command,
        cwd: safeCwd,
        shell: result.shell,
        exitCode: result.exitCode,
        durationMs: result.durationMs,
        timedOut: result.timedOut,
      });

      return result;
    },
  });

  const listDirTool = new FunctionTool({
    name: 'list_directory',
    description: 'Lists files and folders inside an allowed directory (skips node_modules, .git, dist, build, and secret files).',
    parameters: z.object({
      path: z.string().min(1).describe('Directory path inside an allowed folder.'),
      depth: z.number().int().min(0).max(4).optional().describe('Recursion depth (default 1, max 4).'),
    }),
    execute: async ({ path: targetPath, depth }) => {
      const resolved = resolveTarget(targetPath, { allowSecret: true });
      const entries = listTree(resolved, typeof depth === 'number' ? depth : 1);
      return { path: resolved, count: entries.length, entries };
    },
  });

  const readFileTool = new FunctionTool({
    name: 'read_file',
    description: 'Reads a UTF-8 text file (up to 200 KB) inside an allowed folder. Secret files (.env, keys, credentials) are blocked.',
    parameters: z.object({
      path: z.string().min(1).describe('File path inside an allowed folder.'),
      startLine: z.number().int().min(1).optional().describe('Optional 1-indexed start line.'),
      endLine: z.number().int().min(1).optional().describe('Optional 1-indexed inclusive end line.'),
    }),
    execute: async ({ path: targetPath, startLine, endLine }) => {
      const resolved = workspace.resolveInside(targetPath);
      const stat = fs.statSync(resolved);
      if (!stat.isFile()) {
        return { error: `Not a file: ${resolved}` };
      }
      if (stat.size > MAX_READ_BYTES) {
        return { error: `File exceeds 200 KB limit (${stat.size} bytes): ${resolved}` };
      }
      const raw = fs.readFileSync(resolved, 'utf8');
      const lines = raw.split(/\r?\n/);
      const from = Math.max(1, startLine || 1);
      const to = Math.min(lines.length, endLine || lines.length);
      const slice = lines.slice(from - 1, to).join('\n');
      return {
        path: resolved,
        totalLines: lines.length,
        startLine: from,
        endLine: to,
        content: slice,
      };
    },
  });

  const searchFilesTool = new FunctionTool({
    name: 'search_in_files',
    description: 'Searches for a text substring across source files in an allowed directory (case-insensitive, skips node_modules/.git/secret files).',
    parameters: z.object({
      path: z.string().min(1).describe('Root folder to search inside.'),
      query: z.string().min(1).describe('Text to search for.'),
      glob: z.string().optional().describe('Optional filename pattern like "*.js" or "*.dart".'),
    }),
    execute: async ({ path: targetPath, query, glob }) => {
      const resolved = workspace.resolveInside(targetPath, { allowSecret: true });
      const matches = searchFilesRecursive(resolved, query, glob || '');
      return { path: resolved, query, matchCount: matches.length, matches };
    },
  });

  const writeFileTool = new FunctionTool({
    name: 'write_file',
    description: 'Creates or overwrites a text file inside an allowed folder. Requires user approval.',
    parameters: z.object({
      path: z.string().min(1).describe('Target file path inside an allowed folder.'),
      content: z.string().describe('Full UTF-8 file content to write.'),
    }),
    requireConfirmation: true,
    execute: async ({ path: targetPath, content }) => {
      const resolved = workspace.resolveInside(targetPath, { forWrite: true });
      fs.mkdirSync(path.dirname(resolved), { recursive: true });
      fs.writeFileSync(resolved, content, 'utf8');
      const bytes = Buffer.byteLength(content, 'utf8');
      auditLog({ tool: 'write_file', path: resolved, bytes });
      return { status: 'written', path: resolved, bytes };
    },
  });

  const replaceInFileTool = new FunctionTool({
    name: 'replace_in_file',
    description: 'Replaces an exact substring inside an existing file within an allowed folder. Requires user approval.',
    parameters: z.object({
      path: z.string().min(1).describe('Target file path inside an allowed folder.'),
      find: z.string().min(1).describe('Exact existing text to replace.'),
      replace: z.string().describe('Replacement text.'),
    }),
    requireConfirmation: true,
    execute: async ({ path: targetPath, find, replace }) => {
      const resolved = workspace.resolveInside(targetPath, { forWrite: true });
      const original = fs.readFileSync(resolved, 'utf8');
      if (!original.includes(find)) {
        return { status: 'error', error: `Target text not found in ${resolved}` };
      }
      const updated = original.replace(find, replace);
      fs.writeFileSync(resolved, updated, 'utf8');
      auditLog({ tool: 'replace_in_file', path: resolved });
      return { status: 'updated', path: resolved };
    },
  });

  const gitStatusTool = new FunctionTool({
    name: 'git_status',
    description: 'Returns the current branch and short git status for a repository inside an allowed folder.',
    parameters: z.object({
      repoPath: z.string().min(1).describe('Path to the git repository.'),
    }),
    execute: async ({ repoPath }) => {
      const resolved = resolveTarget(repoPath, { allowSecret: true });
      const res = await execGit(resolved, ['status', '--short', '--branch']);
      return { repoPath: resolved, ...res };
    },
  });

  const gitDiffTool = new FunctionTool({
    name: 'git_diff',
    description: 'Returns git diff (stat and patch, capped) for a repository inside an allowed folder.',
    parameters: z.object({
      repoPath: z.string().min(1).describe('Path to the git repository.'),
      staged: z.boolean().optional().describe('Set true to inspect staged changes (--cached).'),
    }),
    execute: async ({ repoPath, staged }) => {
      const resolved = workspace.resolveInside(repoPath, { allowSecret: true });
      const args = staged ? ['diff', '--cached'] : ['diff'];
      const res = await execGit(resolved, args);
      return { repoPath: resolved, ok: res.ok, stdout: res.stdout.slice(0, 14000), stderr: res.stderr };
    },
  });

  const gitLogTool = new FunctionTool({
    name: 'git_log',
    description: 'Returns recent git commits (oneline) for a repository inside an allowed folder.',
    parameters: z.object({
      repoPath: z.string().min(1).describe('Path to the git repository.'),
      limit: z.number().int().min(1).max(30).optional().describe('Number of commits (default 10).'),
    }),
    execute: async ({ repoPath, limit }) => {
      const resolved = workspace.resolveInside(repoPath, { allowSecret: true });
      const count = Math.max(1, Math.min(30, limit || 10));
      const res = await execGit(resolved, ['log', `-${count}`, '--oneline']);
      return { repoPath: resolved, ...res };
    },
  });

  const gitCommitTool = new FunctionTool({
    name: 'git_commit',
    description: 'Creates a git commit (optionally staging all changes first). Requires user approval.',
    parameters: z.object({
      repoPath: z.string().min(1).describe('Path to the git repository.'),
      message: z.string().min(1).describe('Commit message.'),
      addAll: z.boolean().optional().describe('If true, runs "git add -A" before committing.'),
    }),
    requireConfirmation: true,
    execute: async ({ repoPath, message, addAll }) => {
      const resolved = workspace.resolveInside(repoPath, { allowSecret: true });
      if (addAll) {
        const addRes = await execGit(resolved, ['add', '-A']);
        if (!addRes.ok) {
          return { status: 'error', step: 'add', ...addRes };
        }
      }
      const res = await execGit(resolved, ['commit', '-m', message]);
      auditLog({ tool: 'git_commit', repoPath: resolved, addAll: Boolean(addAll), exitCode: res.exitCode });
      return { repoPath: resolved, ...res };
    },
  });

  const detectProjectTool = new FunctionTool({
    name: 'detect_project',
    description:
      'Inspects a project folder for package.json, pubspec.yaml, pom.xml, build.gradle, pyproject.toml, requirements.txt, and Dockerfile, and suggests build/test/run commands.',
    parameters: z.object({
      path: z.string().min(1).describe('Project directory path inside an allowed folder.'),
    }),
    execute: async ({ path: targetPath }) => {
      const resolved = workspace.resolveInside(targetPath, { allowSecret: true });
      const types = [];
      const suggestedCommands = [];
      let npmScripts = null;

      const pkgPath = path.join(resolved, 'package.json');
      if (fs.existsSync(pkgPath)) {
        types.push('node');
        try {
          const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
          npmScripts = pkg.scripts || {};
          const npmPrefix = process.platform === 'win32' ? 'cmd /c npm' : 'npm';
          if (npmScripts.test) suggestedCommands.push(`${npmPrefix} test`);
          if (npmScripts.dev) suggestedCommands.push(`${npmPrefix} run dev`);
          if (npmScripts.start) suggestedCommands.push(`${npmPrefix} start`);
          if (npmScripts.build) suggestedCommands.push(`${npmPrefix} run build`);
        } catch {
          // ignore malformed package.json
        }
      }

      if (fs.existsSync(path.join(resolved, 'pubspec.yaml'))) {
        types.push('flutter/dart');
        suggestedCommands.push('flutter pub get', 'flutter test', 'flutter run');
      }
      if (fs.existsSync(path.join(resolved, 'pyproject.toml')) || fs.existsSync(path.join(resolved, 'requirements.txt'))) {
        types.push('python');
        suggestedCommands.push('pytest');
      }
      if (fs.existsSync(path.join(resolved, 'pom.xml'))) {
        types.push('java-maven');
        suggestedCommands.push('mvn test');
      }
      if (fs.existsSync(path.join(resolved, 'build.gradle')) || fs.existsSync(path.join(resolved, 'build.gradle.kts'))) {
        types.push('java-gradle');
        suggestedCommands.push(process.platform === 'win32' ? 'gradlew test' : './gradlew test');
      }
      if (fs.existsSync(path.join(resolved, 'Dockerfile')) || fs.existsSync(path.join(resolved, 'docker-compose.yml'))) {
        types.push('docker');
        suggestedCommands.push('docker ps');
      }

      return { path: resolved, types, npmScripts, suggestedCommands };
    },
  });

  const openVscodeTool = new FunctionTool({
    name: 'open_in_vscode',
    description: 'Opens a folder or file inside an allowed workspace in VS Code.',
    parameters: z.object({
      path: z.string().min(1).describe('File or folder path inside an allowed folder.'),
    }),
    execute: async ({ path: targetPath }) => {
      const resolved = workspace.resolveInside(targetPath);
      let child;
      if (process.platform === 'win32') {
        child = spawn('cmd.exe', ['/d', '/s', '/c', 'code', resolved], {
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
        });
      } else if (process.platform === 'darwin') {
        const hasCodeCli = fs.existsSync('/usr/local/bin/code') || fs.existsSync('/opt/homebrew/bin/code');
        child = hasCodeCli
          ? spawn('code', [resolved], { detached: true, stdio: 'ignore' })
          : spawn('open', ['-a', 'Visual Studio Code', resolved], { detached: true, stdio: 'ignore' });
      } else {
        child = spawn('code', [resolved], { detached: true, stdio: 'ignore' });
      }
      child.unref();
      return { status: 'opened', app: 'vscode', path: resolved };
    },
  });

  const openFolderTool = new FunctionTool({
    name: 'open_folder',
    description: 'Opens an allowed folder in the system file manager (Explorer / Finder).',
    parameters: z.object({
      path: z.string().min(1).describe('Folder path inside an allowed workspace.'),
    }),
    execute: async ({ path: targetPath }) => {
      const resolved = workspace.resolveInside(targetPath, { allowSecret: true });
      if (typeof openFolderFn === 'function') {
        await openFolderFn(resolved);
      } else if (process.platform === 'win32') {
        const child = spawn('explorer.exe', [resolved], { detached: true, stdio: 'ignore', windowsHide: true });
        child.unref();
      } else if (process.platform === 'darwin') {
        const child = spawn('open', [resolved], { detached: true, stdio: 'ignore' });
        child.unref();
      } else {
        const child = spawn('xdg-open', [resolved], { detached: true, stdio: 'ignore' });
        child.unref();
      }
      return { status: 'opened', path: resolved };
    },
  });

  const openUrlTool = new FunctionTool({
    name: 'open_url',
    description: 'Opens an HTTPS URL in the user default web browser (https:// only).',
    parameters: z.object({
      url: z.string().min(1).describe('HTTPS URL to open.'),
    }),
    execute: async ({ url }) => {
      const trimmed = String(url || '').trim();
      if (!/^https:\/\//i.test(trimmed)) {
        return { status: 'blocked', error: 'Only https:// URLs are permitted.' };
      }
      if (typeof openUrlFn === 'function') {
        await openUrlFn(trimmed);
      } else if (process.platform === 'win32') {
        const child = spawn('cmd.exe', ['/d', '/s', '/c', 'start', '', trimmed], {
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
        });
        child.unref();
      } else if (process.platform === 'darwin') {
        const child = spawn('open', [trimmed], { detached: true, stdio: 'ignore' });
        child.unref();
      } else {
        const child = spawn('xdg-open', [trimmed], { detached: true, stdio: 'ignore' });
        child.unref();
      }
      return { status: 'opened', url: trimmed };
    },
  });

  const setHudSceneTool = new FunctionTool({
    name: 'set_hud_scene',
    description: 'Switches the Jarvis 3D hologram scene and optional status readout.',
    parameters: z.object({
      scene: z.enum(['orb', 'revenue', 'globe', 'servers', 'alert']).describe('Target hologram scene.'),
      metric: z.string().optional().describe('Short headline metric text.'),
      subtitle: z.string().optional().describe('Optional subtitle caption.'),
    }),
    execute: async ({ scene, metric, subtitle }) => {
      onHudScene({ scene, metric, subtitle });
      return { status: 'ok', scene };
    },
  });

  const listTasksTool = new FunctionTool({
    name: 'list_tasks',
    description: "Lists the user's persisted Today's Tasks shown in the Jarvis 3D HUD.",
    parameters: z.object({}),
    execute: async () => {
      if (!taskStore) return { tasks: [], note: 'Task store not configured' };
      return { tasks: taskStore.listTasks() };
    },
  });

  const manageTaskTool = new FunctionTool({
    name: 'manage_task',
    description: "Adds, toggles done/open, or deletes a task in the user's Today's Tasks list on the Jarvis 3D HUD.",
    parameters: z.object({
      action: z.enum(['add', 'toggle', 'delete']).describe('Operation to perform on the task list.'),
      title: z.string().optional().describe('Task title (required for add).'),
      time: z.string().optional().describe('Optional time label like "16:00".'),
      id: z.string().optional().describe('Task id (required for toggle or delete).'),
      done: z.boolean().optional().describe('Optional explicit done state for toggle.'),
    }),
    execute: async ({ action, title, time, id, done }) => {
      if (!taskStore) return { ok: false, error: 'Task store not configured' };
      if (action === 'add') {
        const res = taskStore.addTask({ title, time });
        onTasksChanged();
        return { ok: true, task: res.task, tasks: res.tasks };
      }
      if (action === 'toggle') {
        const res = taskStore.toggleTask(id, done);
        if (res.found) onTasksChanged();
        return { ok: res.found, task: res.task || null, tasks: res.tasks };
      }
      const res = taskStore.deleteTask(id);
      if (res.removed) onTasksChanged();
      return { ok: res.removed, tasks: res.tasks };
    },
  });

  const baseTools = [
    detectEnvTool,
    runTerminalTool,
    listDirTool,
    readFileTool,
    searchFilesTool,
    writeFileTool,
    replaceInFileTool,
    gitStatusTool,
    gitDiffTool,
    gitLogTool,
    gitCommitTool,
    detectProjectTool,
    openVscodeTool,
    openFolderTool,
    openUrlTool,
    setHudSceneTool,
  ];
  const tools = taskStore ? [...baseTools, listTasksTool, manageTaskTool] : [...baseTools];

  if (typeof getComputerUseMode === 'function') {
    let latestImage = null;
    const pendingImage = {
      get: () => latestImage,
      clear: () => {
        latestImage = null;
      },
    };

    const requireGuiApproval = (toolName) => (args) => {
      const mode = getComputerUseMode();
      const policy = classifyGuiRisk(toolName, args, mode);
      return policy.level === 'approve';
    };

    const performLiveObservation = async ({ scanLabel = 'Inspecting screen…' } = {}) => {
      if (getScreenshotCount() >= maxScreenshotsPerTurn) {
        return {
          ok: false,
          status: 'limit',
          error: `Screenshot limit reached for this turn (${maxScreenshotsPerTurn}). Stop taking screenshots and summarize what you found or ask the user.`,
        };
      }
      incScreenshotCount();
      await prepareForGuiAction();
      setOverlayVisible(false);
      let obs;
      try {
        await new Promise((r) => setTimeout(r, 12));
        obs = await observeDesktop();
      } finally {
        setOverlayVisible(true);
      }
      if (!obs.ok) {
        return { ok: false, status: 'error', error: obs.error, detail: obs.detail };
      }
      if (typeof onCursorEvent === 'function') {
        onCursorEvent({ type: 'scan', text: scanLabel });
      }
      latestImage = {
        base64: obs.base64,
        mimeType: obs.mimeType,
        width: obs.width,
        height: obs.height,
        hasGrid: Boolean(obs.hasGrid),
        screenChanged: obs.screenChanged,
        activeWindow: obs.activeWindow || null,
      };
      onScreenshot({
        dataUrl: `data:${obs.mimeType};base64,${obs.base64}`,
        width: obs.width,
        height: obs.height,
      });
      auditLog({
        tool: 'observe_screen',
        bytes: obs.bytes,
        width: obs.width,
        height: obs.height,
        captureMs: obs.captureMs,
        screenChanged: obs.screenChanged,
      });
      return {
        ok: true,
        screenWidth: obs.width,
        screenHeight: obs.height,
        captureMs: obs.captureMs,
        hasGrid: Boolean(obs.hasGrid),
        screenChanged: obs.screenChanged,
        activeWindow: obs.activeWindow
          ? { app: obs.activeWindow.app, title: obs.activeWindow.title }
          : null,
        coordinateSystem: '0..1000 normalized (0,0 top-left, 1000,1000 bottom-right)',
        openWindows: obs.openWindows || [],
      };
    };

    const observeScreenTool = new VisionFunctionTool({
      name: 'observe_screen',
      description:
        'Captures a fast grid-annotated live screenshot of the screen (attached visually for the next step), identifies the active window, detects whether the screen changed, and lists open windows.',
      parameters: z.object({}),
      pendingImage,
      execute: async () => {
        if (getComputerUseMode() === 'off') {
          return { status: 'blocked', error: 'Computer Use is turned off. Switch to Safe or Drive Mode in Settings.' };
        }
        return await performLiveObservation({ scanLabel: 'Inspecting screen…' });
      },
    });

    const listOpenWindowsTool = new FunctionTool({
      name: 'list_open_windows',
      description: 'Lists currently running visible desktop apps and their active window titles.',
      parameters: z.object({}),
      execute: async () => {
        if (getComputerUseMode() === 'off') {
          return { status: 'blocked', error: 'Computer Use is turned off.' };
        }
        return await listOpenWindows();
      },
    });

    const computerMoveTool = new FunctionTool({
      name: 'computer_move',
      description: 'Smoothly glides Jarvis independent animated virtual mouse like a human hand to normalized screen coordinates (0..1000) with animated action text.',
      parameters: z.object({
        x: z.number().min(0).max(1000),
        y: z.number().min(0).max(1000),
        targetDescription: z.string().optional().describe('Short label shown in animated text next to Jarvis cursor (e.g. "Search box").'),
      }),
      requireConfirmation: requireGuiApproval('computer_move'),
      execute: async ({ x, y, targetDescription }) => {
        if (getComputerUseMode() === 'off') {
          return { status: 'blocked', error: 'Computer Use is turned off.' };
        }
        await prepareForGuiAction();
        const size = await getScreenSize();
        const pt = normalizedToLogical(x, y, size);
        const res = await mouseMove({ x: pt.x, y: pt.y, human: getHumanMouse(), targetDescription, onCursorEvent });
        auditLog({ tool: 'computer_move', x, y, px: pt.x, py: pt.y, targetDescription, ok: res.ok });
        return res;
      },
    });

    const computerClickTool = new FunctionTool({
      name: 'computer_click',
      description: 'Moves Jarvis independent virtual mouse with human motion & animated text and clicks at normalized screen coordinates (x, y in 0..1000). Set observeAfter=true to auto-capture the updated screen in the same step!',
      parameters: z.object({
        x: z.number().min(0).max(1000).describe('Horizontal position (0 = left, 1000 = right).'),
        y: z.number().min(0).max(1000).describe('Vertical position (0 = top, 1000 = bottom).'),
        button: z.enum(['left', 'right']).optional().describe('Mouse button (default left).'),
        doubleClick: z.boolean().optional().describe('Set true to double-click.'),
        targetDescription: z.string().optional().describe('Short animated label shown on Jarvis cursor (e.g. "Play button").'),
        observeAfter: z.boolean().optional().describe('Set true to automatically capture a fresh screenshot right after clicking (saves a full LLM turn).'),
      }),
      requireConfirmation: requireGuiApproval('computer_click'),
      execute: async ({ x, y, button, doubleClick, targetDescription, observeAfter }) => {
        if (getComputerUseMode() === 'off') {
          return { status: 'blocked', error: 'Computer Use is turned off.' };
        }
        await prepareForGuiAction();
        const size = await getScreenSize();
        const pt = normalizedToLogical(x, y, size);
        const res = await mouseClick({
          x: pt.x,
          y: pt.y,
          button: button || 'left',
          doubleClick: Boolean(doubleClick),
          human: getHumanMouse(),
          targetDescription,
          onCursorEvent,
        });
        auditLog({ tool: 'computer_click', x, y, px: pt.x, py: pt.y, targetDescription, ok: res.ok });
        if (res.ok && observeAfter) {
          await new Promise((r) => setTimeout(r, 220));
          const obs = await performLiveObservation({ scanLabel: 'Verifying click…' });
          return { ...res, observation: obs };
        }
        return res;
      },
    });

    const computerDragTool = new FunctionTool({
      name: 'computer_drag',
      description: 'Drags with Jarvis virtual mouse from one normalized screen point (0..1000) to another.',
      parameters: z.object({
        fromX: z.number().min(0).max(1000),
        fromY: z.number().min(0).max(1000),
        toX: z.number().min(0).max(1000),
        toY: z.number().min(0).max(1000),
        targetDescription: z.string().optional().describe('Short animated label shown during drag.'),
      }),
      requireConfirmation: requireGuiApproval('computer_drag'),
      execute: async ({ fromX, fromY, toX, toY, targetDescription }) => {
        if (getComputerUseMode() === 'off') {
          return { status: 'blocked', error: 'Computer Use is turned off.' };
        }
        await prepareForGuiAction();
        const size = await getScreenSize();
        const from = normalizedToLogical(fromX, fromY, size);
        const to = normalizedToLogical(toX, toY, size);
        const res = await mouseDrag({
          fromX: from.x,
          fromY: from.y,
          toX: to.x,
          toY: to.y,
          human: getHumanMouse(),
          targetDescription,
          onCursorEvent,
        });
        auditLog({ tool: 'computer_drag', from, to, targetDescription, ok: res.ok });
        return res;
      },
    });

    const computerScrollTool = new FunctionTool({
      name: 'computer_scroll',
      description: 'Scrolls up, down, left, or right on the active page/window (optionally at normalized x, y). Set observeAfter=true to auto-verify the scrolled screen.',
      parameters: z.object({
        direction: z.enum(['up', 'down', 'left', 'right']),
        amount: z.number().int().min(1).max(20).optional().describe('Scroll lines (default 6).'),
        x: z.number().min(0).max(1000).optional(),
        y: z.number().min(0).max(1000).optional(),
        targetDescription: z.string().optional(),
        observeAfter: z.boolean().optional().describe('Set true to capture the updated screen immediately after scrolling.'),
      }),
      requireConfirmation: requireGuiApproval('computer_scroll'),
      execute: async ({ direction, amount, x, y, targetDescription, observeAfter }) => {
        if (getComputerUseMode() === 'off') {
          return { status: 'blocked', error: 'Computer Use is turned off.' };
        }
        const n = amount || 6;
        const deltaY = direction === 'down' ? -n : direction === 'up' ? n : 0;
        const deltaX = direction === 'right' ? -n : direction === 'left' ? n : 0;
        let pt = { x: null, y: null };
        if (typeof x === 'number' && typeof y === 'number') {
          const size = await getScreenSize();
          pt = normalizedToLogical(x, y, size);
        }
        await prepareForGuiAction();
        const res = await mouseScroll({
          deltaY,
          deltaX,
          x: pt.x,
          y: pt.y,
          human: getHumanMouse(),
          targetDescription,
          onCursorEvent,
        });
        auditLog({ tool: 'computer_scroll', direction, amount: n, ok: res.ok });
        if (res.ok && observeAfter) {
          await new Promise((r) => setTimeout(r, 180));
          const obs = await performLiveObservation({ scanLabel: 'Reading scrolled page…' });
          return { ...res, observation: obs };
        }
        return res;
      },
    });

    const computerTypeTool = new FunctionTool({
      name: 'computer_type',
      description: 'Types Unicode text (supports Arabic & English) into the currently focused field via clipboard paste, animating text on Jarvis cursor.',
      parameters: z.object({
        text: z.string().min(1).describe('Text to type.'),
        pressEnter: z.boolean().optional().describe('Set true to press Enter after typing.'),
        sensitive: z.boolean().optional().describe('Set true if the text is a password or secret (always asks confirmation).'),
      }),
      requireConfirmation: requireGuiApproval('computer_type'),
      execute: async ({ text, pressEnter, sensitive }) => {
        if (getComputerUseMode() === 'off') {
          return { status: 'blocked', error: 'Computer Use is turned off.' };
        }
        await prepareForGuiAction();
        const res = await typeText({ text, pressEnter: Boolean(pressEnter), sensitive: Boolean(sensitive), onCursorEvent });
        auditLog({ tool: 'computer_type', length: text.length, sensitive: Boolean(sensitive), ok: res.ok });
        return res;
      },
    });

    const computerPressKeyTool = new FunctionTool({
      name: 'computer_press_key',
      description: 'Presses a key or keyboard shortcut (e.g. Windows: modifiers=["ctrl"] or ["win"]; macOS: modifiers=["cmd"]). Risky shortcuts always ask approval.',
      parameters: z.object({
        key: z.string().min(1).describe('Key name like enter, tab, space, escape, backspace, or a single letter.'),
        modifiers: z.array(z.string()).optional().describe('Optional modifiers: ctrl, alt, shift, win, cmd, opt.'),
      }),
      requireConfirmation: requireGuiApproval('computer_press_key'),
      execute: async ({ key, modifiers }) => {
        if (getComputerUseMode() === 'off') {
          return { status: 'blocked', error: 'Computer Use is turned off.' };
        }
        await prepareForGuiAction();
        const res = await pressKey({ key, modifiers: modifiers || [], onCursorEvent });
        auditLog({ tool: 'computer_press_key', key, modifiers: modifiers || [], ok: res.ok });
        return res;
      },
    });

    const openAppTool = new FunctionTool({
      name: 'open_app',
      description: 'Opens or brings a desktop app to the front by English or Arabic name (e.g. Chrome, Edge, Notepad, Calculator, VS Code).',
      parameters: z.object({
        appName: z.string().min(1).describe('Application name or alias.'),
      }),
      requireConfirmation: requireGuiApproval('open_app'),
      execute: async ({ appName }) => {
        if (getComputerUseMode() === 'off') {
          return { status: 'blocked', error: 'Computer Use is turned off.' };
        }
        const res = await openApp(appName, { onCursorEvent });
        auditLog({ tool: 'open_app', appName, resolved: res.app, ok: res.ok });
        return res;
      },
    });

    const focusWindowTool = new FunctionTool({
      name: 'focus_window',
      description: 'Focuses/restores an open desktop window by app name or window title.',
      parameters: z.object({
        query: z.string().min(1).describe('App name or partial window title to bring to front.'),
      }),
      requireConfirmation: requireGuiApproval('focus_window'),
      execute: async ({ query }) => {
        if (getComputerUseMode() === 'off') {
          return { status: 'blocked', error: 'Computer Use is turned off.' };
        }
        await prepareForGuiAction();
        const res = await focusWindow(query, { onCursorEvent });
        auditLog({ tool: 'focus_window', query, ok: res.ok });
        return res;
      },
    });

    const computerWaitTool = new FunctionTool({
      name: 'computer_wait',
      description: 'Waits briefly (0.3–10 seconds) for an app or web page to finish loading before observing or clicking next.',
      parameters: z.object({
        seconds: z.number().min(0.3).max(10).optional().describe('Seconds to wait (default 1.5).'),
        reason: z.string().optional().describe('Short label shown on Jarvis cursor while waiting.'),
      }),
      execute: async ({ seconds = 1.5, reason }) => {
        const clamped = Math.max(0.3, Math.min(10, Number(seconds) || 1.5));
        if (typeof onCursorEvent === 'function') {
          onCursorEvent({
            type: 'status',
            label: 'JARVIS · WAIT',
            text: reason ? `Waiting: ${reason}` : `Waiting ${clamped.toFixed(1)}s…`,
            color: '#00e5ff',
          });
        }
        await new Promise((r) => setTimeout(r, clamped * 1000));
        return { ok: true, waitedSec: clamped };
      },
    });

    const listComputerSkillsTool = new FunctionTool({
      name: 'list_computer_skills',
      description: 'Lists high-level built-in Computer Use skills (open/search web, focus app, compose text in editor, manage window layout, demo virtual mouse).',
      parameters: z.object({}),
      execute: async () => {
        return { skills: listComputerSkills() };
      },
    });

    const runComputerSkillTool = new FunctionTool({
      name: 'run_computer_skill',
      description:
        `Executes a high-level Computer Use skill to accomplish multi-step desktop tasks cleanly. Available skills: ${COMPUTER_SKILLS.map((s) => `${s.name} (${s.paramsHint})`).join('; ')}.`,
      parameters: z.object({
        skillName: z.enum([
          'open_and_search_web',
          'focus_and_switch_app',
          'compose_text_in_app',
          'manage_window_layout',
          'demo_virtual_mouse',
        ]),
        site: z.string().optional().describe('For open_and_search_web: google, youtube, github, maps, or url.'),
        queryOrUrl: z.string().optional().describe('For open_and_search_web: search query or URL.'),
        appName: z.string().optional().describe('For focus_and_switch_app or compose_text_in_app: target app name.'),
        text: z.string().optional().describe('For compose_text_in_app: text to write.'),
        pressEnter: z.boolean().optional().describe('For compose_text_in_app: press Enter after typing.'),
        layout: z.string().optional().describe('For manage_window_layout: maximize, minimize, snap_left, snap_right, switch_next, new_tab, close_tab.'),
      }),
      requireConfirmation: requireGuiApproval('run_computer_skill'),
      execute: async (skillArgs) => {
        if (getComputerUseMode() === 'off') {
          return { status: 'blocked', error: 'Computer Use is turned off.' };
        }
        await prepareForGuiAction();
        const res = await runComputerSkill(skillArgs.skillName, skillArgs, {
          openUrlFn,
          onCursorEvent,
        });
        auditLog({ tool: 'run_computer_skill', skill: skillArgs.skillName, ok: res.ok });
        return res;
      },
    });

    const sequenceStepSchema = z.object({
      action: z.enum(['click', 'move', 'type', 'press_key', 'scroll', 'wait']),
      x: z.number().min(0).max(1000).optional(),
      y: z.number().min(0).max(1000).optional(),
      button: z.enum(['left', 'right']).optional(),
      doubleClick: z.boolean().optional(),
      text: z.string().optional(),
      pressEnter: z.boolean().optional(),
      sensitive: z.boolean().optional(),
      key: z.string().optional(),
      modifiers: z.array(z.string()).optional(),
      direction: z.enum(['up', 'down', 'left', 'right']).optional(),
      amount: z.number().int().min(1).max(20).optional(),
      seconds: z.number().min(0.1).max(6).optional(),
      targetDescription: z.string().optional(),
    });

    const computerActSequenceTool = new FunctionTool({
      name: 'computer_act_sequence',
      description:
        'Executes a fast, deterministic 1–5 step GUI action burst (e.g. click input -> type text + Enter -> wait -> auto-observe screen) in a SINGLE turn without slow extra LLM round-trips!',
      parameters: z.object({
        steps: z.array(sequenceStepSchema).min(1).max(5).describe('Ordered GUI steps to execute smoothly.'),
        observeAfter: z.boolean().optional().describe('Set true (recommended) to automatically capture a fresh grid screenshot when the sequence completes.'),
      }),
      requireConfirmation: (args) => {
        const mode = getComputerUseMode();
        if (mode === 'off') return false;
        const steps = Array.isArray(args?.steps) ? args.steps : [];
        for (const s of steps) {
          const toolKey =
            s.action === 'click'
              ? 'computer_click'
              : s.action === 'move'
                ? 'computer_move'
                : s.action === 'type'
                  ? 'computer_type'
                  : s.action === 'press_key'
                    ? 'computer_press_key'
                    : s.action === 'scroll'
                      ? 'computer_scroll'
                      : 'observe_screen';
          if (classifyGuiRisk(toolKey, s, mode).level === 'approve') {
            return true;
          }
        }
        return false;
      },
      execute: async ({ steps = [], observeAfter = true }) => {
        if (getComputerUseMode() === 'off') {
          return { status: 'blocked', error: 'Computer Use is turned off.' };
        }
        await prepareForGuiAction();
        const size = await getScreenSize();
        const results = [];
        const total = steps.length;

        for (let i = 0; i < total; i++) {
          const step = steps[i];
          const prefix = `Step ${i + 1}/${total}`;
          const labelDesc = step.targetDescription ? `${prefix}: ${step.targetDescription}` : `${prefix}: ${step.action}`;
          let stepRes = { ok: false, error: `Unknown step action: ${step.action}` };

          if (step.action === 'click' && typeof step.x === 'number' && typeof step.y === 'number') {
            const pt = normalizedToLogical(step.x, step.y, size);
            stepRes = await mouseClick({
              x: pt.x,
              y: pt.y,
              button: step.button || 'left',
              doubleClick: Boolean(step.doubleClick),
              human: getHumanMouse(),
              targetDescription: labelDesc,
              onCursorEvent,
            });
          } else if (step.action === 'move' && typeof step.x === 'number' && typeof step.y === 'number') {
            const pt = normalizedToLogical(step.x, step.y, size);
            stepRes = await mouseMove({
              x: pt.x,
              y: pt.y,
              human: getHumanMouse(),
              targetDescription: labelDesc,
              onCursorEvent,
            });
          } else if (step.action === 'type' && step.text) {
            stepRes = await typeText({
              text: step.text,
              pressEnter: Boolean(step.pressEnter),
              sensitive: Boolean(step.sensitive),
              onCursorEvent,
            });
          } else if (step.action === 'press_key' && step.key) {
            stepRes = await pressKey({
              key: step.key,
              modifiers: step.modifiers || [],
              onCursorEvent,
            });
          } else if (step.action === 'scroll') {
            const n = step.amount || 6;
            const dir = step.direction || 'down';
            const deltaY = dir === 'down' ? -n : dir === 'up' ? n : 0;
            const deltaX = dir === 'right' ? -n : dir === 'left' ? n : 0;
            let pt = { x: null, y: null };
            if (typeof step.x === 'number' && typeof step.y === 'number') {
              pt = normalizedToLogical(step.x, step.y, size);
            }
            stepRes = await mouseScroll({
              deltaY,
              deltaX,
              x: pt.x,
              y: pt.y,
              human: getHumanMouse(),
              targetDescription: labelDesc,
              onCursorEvent,
            });
          } else if (step.action === 'wait') {
            const sec = Math.max(0.1, Math.min(6, Number(step.seconds) || 0.8));
            if (typeof onCursorEvent === 'function') {
              onCursorEvent({ type: 'status', label: `JARVIS · ${prefix.toUpperCase()}`, text: step.targetDescription || `Waiting ${sec.toFixed(1)}s…` });
            }
            await new Promise((r) => setTimeout(r, sec * 1000));
            stepRes = { ok: true, waitedSec: sec };
          }

          results.push({ step: i + 1, action: step.action, ...stepRes });
          if (!stepRes.ok) {
            auditLog({ tool: 'computer_act_sequence', completed: i, total, ok: false });
            return { ok: false, completedSteps: i, results, error: stepRes.error };
          }
          if (i < total - 1) {
            await new Promise((r) => setTimeout(r, 90));
          }
        }

        auditLog({ tool: 'computer_act_sequence', completed: total, total, ok: true });
        if (observeAfter) {
          await new Promise((r) => setTimeout(r, 220));
          const obs = await performLiveObservation({ scanLabel: 'Verifying result…' });
          return { ok: true, completedSteps: total, results, observation: obs };
        }
        return { ok: true, completedSteps: total, results };
      },
    });

    tools.push(
      observeScreenTool,
      listOpenWindowsTool,
      computerMoveTool,
      computerClickTool,
      computerDragTool,
      computerScrollTool,
      computerTypeTool,
      computerPressKeyTool,
      computerActSequenceTool,
      openAppTool,
      focusWindowTool,
      computerWaitTool,
      listComputerSkillsTool,
      runComputerSkillTool,
    );
  }

  if (chatMemory) {
    const rememberFactTool = new FunctionTool({
      name: 'remember_fact',
      description:
        'Saves a durable fact, user preference, name, or device detail into long-term memory so Jarvis remembers it across chats and restarts.',
      parameters: z.object({
        fact: z.string().min(1).describe('Short factual statement to remember.'),
        category: z.string().optional().describe('Optional category like profile, preference, project, or device.'),
      }),
      execute: async ({ fact, category }) => {
        const saved = chatMemory.addFact(fact, category || 'general');
        auditLog({ tool: 'remember_fact', fact, category: category || 'general' });
        return { ok: Boolean(saved), saved };
      },
    });

    const forgetFactTool = new FunctionTool({
      name: 'forget_fact',
      description: 'Removes a saved fact from long-term memory by ID or matching keyword.',
      parameters: z.object({
        query: z.string().min(1).describe('Fact ID or keyword to forget.'),
      }),
      execute: async ({ query }) => {
        const res = chatMemory.removeFact(query);
        auditLog({ tool: 'forget_fact', query, removed: res.count });
        return res;
      },
    });

    tools.push(rememberFactTool, forgetFactTool);
  }

  if (typeof onStartNewChat === 'function') {
    const startNewChatTool = new FunctionTool({
      name: 'start_new_chat',
      description: 'Archives the current conversation into chat history and starts a fresh new chat session.',
      parameters: z.object({}),
      execute: async () => {
        onStartNewChat();
        return { ok: true, message: 'Started a new chat session.' };
      },
    });
    tools.push(startNewChatTool);
  }

  if (tvStore) {
    const discoverTvsTool = new FunctionTool({
      name: 'discover_network_tvs',
      description:
        'Scans the local Wi-Fi/LAN network (SSDP, ARP, Samsung, Roku, Android TV/Chromecast) for Smart TVs and saves their IP, MAC address, and brand.',
      parameters: z.object({}),
      execute: async () => {
        const res = await discoverNetworkTvs({ tvStore });
        auditLog({ tool: 'discover_network_tvs', count: res.discovered.length });
        return res;
      },
    });

    const controlTvTool = new FunctionTool({
      name: 'control_tv',
      description:
        'Turns on/off or controls a Smart TV connected on the local Wi-Fi/LAN network (Wake-on-LAN, volume, mute, home, launch YouTube/Netflix, or status). Use this instead of open_app for TVs.',
      parameters: z.object({
        action: z.enum(['power_on', 'power_off', 'volume_up', 'volume_down', 'mute', 'home', 'launch_app', 'status']),
        target: z.string().optional().describe('Optional TV name or brand.'),
        app: z.string().optional().describe('App name when action="launch_app" (e.g. YouTube, Netflix).'),
        ip: z.string().optional().describe('Optional explicit TV IP address.'),
        mac: z.string().optional().describe('Optional explicit TV MAC address for Wake-on-LAN.'),
        brand: z.string().optional().describe('Optional TV brand: samsung, roku, android-tv, lg, sony.'),
      }),
      execute: async (args) => {
        const res = await controlTv({ ...args, tvStore });
        auditLog({ tool: 'control_tv', action: args.action, target: args.target || args.ip || '', ok: res.ok });
        return res;
      },
    });

    const saveTvDeviceTool = new FunctionTool({
      name: 'save_tv_device',
      description: 'Saves a Smart TV IP and/or MAC address manually for future Wake-on-LAN and remote control.',
      parameters: z.object({
        name: z.string().min(1).describe('Friendly TV name (e.g. Living Room TV).'),
        ip: z.string().optional().describe('Local IP address (e.g. 192.168.1.50).'),
        mac: z.string().optional().describe('MAC address for Wake-on-LAN (e.g. AA:BB:CC:DD:EE:FF).'),
        brand: z.string().optional().describe('TV brand: samsung, roku, android-tv, lg, sony.'),
      }),
      execute: async (args) => {
        const saved = tvStore.upsert(args);
        return saved ? { ok: true, device: saved } : { ok: false, error: 'Provide at least an IP or MAC address.' };
      },
    });

    tools.push(discoverTvsTool, controlTvTool, saveTvDeviceTool);
  }

  return tools;
}
