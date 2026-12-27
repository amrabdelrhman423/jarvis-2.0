/**
 * Command risk classifier for the Jarvis ADK developer agent.
 *
 * Levels:
 * - 'blocked': Always refused; never executes.
 * - 'safe':    Read-only allowlist with no shell chaining, piping, or redirection.
 * - 'approve': Everything else; requires explicit user approval via ADK HITL.
 */

const BLOCKED_RULES = [
  { re: /\bformat(\.com|\.exe)?\s+[a-z]:/i, reason: 'Disk formatting is blocked' },
  { re: /\bdiskpart\b/i, reason: 'Disk partitioning is blocked' },
  { re: /\bbcdedit\b/i, reason: 'Boot configuration changes are blocked' },
  { re: /\bcipher\s+\/w\b/i, reason: 'Disk wiping is blocked' },
  { re: /\breg(\.exe)?\s+(delete|add)\b/i, reason: 'Windows Registry modification is blocked' },
  { re: /\b(shutdown(\.exe)?|restart-computer|stop-computer)\b/i, reason: 'System power control is blocked' },
  { re: /\bset-executionpolicy\b/i, reason: 'Changing PowerShell execution policy is blocked' },
  { re: /\btakeown\b/i, reason: 'Ownership takeover commands are blocked' },
  { re: /\bicacls\b[^\n]*\/grant[^\n]*everyone/i, reason: 'Broad ACL permission grants are blocked' },
  {
    re: /\b(iwr|invoke-webrequest|irm|invoke-restmethod|curl|wget)\b[^\n]*\|[^\n]*\b(iex|invoke-expression|sh|bash|powershell|pwsh|cmd)\b/i,
    reason: 'Piping remote downloads into a shell interpreter is blocked',
  },
  {
    re: /\brm\s+[^\n]*(-[a-z]*r[a-z]*f|-[a-z]*f[a-z]*r|-r\s+-f|-f\s+-r)[^\n]*(\s+\/(\s|\*|$)|\s+[a-z]:[\\/]?(\s|\*|$))/i,
    reason: 'Recursive deletion of a root directory is blocked',
  },
  {
    re: /\b(remove-item|ri|del|erase|rd|rmdir)\b[^\n]*(-recurse|\/s)[^\n]*(\s+["']?[a-z]:[\\/]?["']?(\s|$)|c:[\\/]windows\b|c:[\\/]program\s+files|%userprofile%|\$env:userprofile|\$home(\s|$))/i,
    reason: 'Recursive deletion of system or drive root paths is blocked',
  },
  {
    re: /\b(remove-item|del|rd|rmdir)\b[^\n]*c:[\\/]windows\b/i,
    reason: 'Deleting files inside C:\\Windows is blocked',
  },
  {
    re: /\bdiskutil\s+(eraseDisk|eraseVolume|zeroDisk|randomDisk|partitionDisk|apfs\s+deleteContainer)\b/i,
    reason: 'Disk formatting or erasure is blocked',
  },
  { re: /\b(reboot|halt|poweroff)\b/i, reason: 'System power control is blocked' },
  {
    re: /\bsudo\s+rm\s+[^\n]*(-[a-z]*r[a-z]*f|-[a-z]*f[a-z]*r)/i,
    reason: 'Recursive sudo deletion is blocked',
  },
  { re: /\bcsrutil\s+disable\b/i, reason: 'Disabling System Integrity Protection is blocked' },
  { re: /\bdd\s+[^\n]*\bof=\/dev\//i, reason: 'Raw disk block writes are blocked' },
];

// Any shell metacharacter that can chain, redirect, substitute, or pipe commands
const UNSAFE_SHELL_META = /[;&|><`\r\n]|\$\(/;

const SAFE_READONLY_PATTERNS = [
  // git read-only subcommands (excluding mutating flags on branch/tag)
  /^git\s+(status|log|diff|show|rev-parse|describe)(\s|$)/i,
  /^git\s+remote\s+-v\s*$/i,
  /^git\s+branch(\s+(-a|--all|-r|--remotes|-v|-vv|--list|--show-current))*\s*$/i,
  /^git\s+tag(\s+(-l|--list))*\s*$/i,

  // Language / toolchain version checks
  /^(node|npm|npx|python|python3|py|pip|pip3|java|javac|dart|flutter|go|dotnet|rustc|cargo|gcc|g\+\+|clang|swift|brew|zsh|bash|docker|wsl|ollama|gcloud|adb|git|code)\s+(-v|-V|--version|-version|version)\s*$/i,
  /^py\s+-0p?\s*$/i,

  // Read-only npm queries (with optional cmd /c prefix)
  /^(cmd\s+\/c\s+)?npm\s+(ls|list|outdated|view|info|config\s+list)(\s|$)/i,

  // Basic filesystem & identity inspection
  /^(dir|ls|pwd|whoami|hostname|ver|where|which)(\s|$)/i,
  /^get-(childitem|location|date|process|host)(\s|$)/i,

  // macOS & POSIX read-only diagnostics
  /^(sw_vers|uname)(\s+(-a|-m|-r|-s|-productVersion|-productName))*\s*$/i,
  /^brew\s+(--version|-v|list|outdated|info|config|doctor)(\s|$)/i,
  /^xcode-select\s+(-p|--print-path|-v|--version)\s*$/i,
  /^pmset\s+-g\s+batt\s*$/i,
  /^df\s+(-h|-k|-H)\s*$/i,
  /^lsof\s+-iTCP\s+-sTCP:LISTEN(\s+-nP|\s+-P|\s+-n)*\s*$/i,

  // Dev runtime status checks
  /^flutter\s+(doctor|devices|emulators)(\s|$)/i,
  /^docker\s+(ps|images|info|version|compose\s+ps)(\s|$)/i,
  /^adb\s+(devices|version)(\s|$)/i,
  /^ollama\s+(list|ps|--version)(\s|$)/i,
  /^wsl\s+(-l|--list)(\s+(-v|--verbose|--quiet|-q))*\s*$/i,
];

export function classifyCommand(command, _shell = 'powershell') {
  const raw = String(command || '').trim();
  if (!raw) {
    return { level: 'blocked', reason: 'Empty command' };
  }

  for (const rule of BLOCKED_RULES) {
    if (rule.re.test(raw)) {
      return { level: 'blocked', reason: rule.reason };
    }
  }

  if (UNSAFE_SHELL_META.test(raw)) {
    return {
      level: 'approve',
      reason: 'Contains shell chaining, piping, or redirection',
    };
  }

  for (const pattern of SAFE_READONLY_PATTERNS) {
    if (pattern.test(raw)) {
      return { level: 'safe', reason: 'Read-only command on allowlist' };
    }
  }

  return {
    level: 'approve',
    reason: 'Not on read-only allowlist — requires approval',
  };
}
