# Jarvis 2.0 — Zero-Billing 3D Holographic HUD

A **100% free (no credit card, no billing, zero npm dependencies)** futuristic sci-fi HUD dashboard inspired by the Jarvis 2.0 demo. Built with pure ES Modules, HTML/CSS, a custom high-DPI 3D Canvas hologram engine, Web Speech voice I/O, Web Audio synthesized sound effects, and an optional zero-dependency Node.js server for live OS metrics and free AI proxy routing.

![Stack](https://img.shields.io/badge/billing-%240%20free-00ff88?style=flat-square)

## Features

- **Standby → Active HUD transition:** Starts as a glowing emerald reactor core on a subtle engineering grid, then smoothly expands into a 3-column HUD with 6 live panels (**System Log**, **Services**, **Compute**, **Revenue Today**, **Visitors Now + World Map**, **Today's Schedule**).
- **5 interactive 3D hologram scenes** rendered on a custom high-DPI Canvas engine with mouse hover/drag parallax:
  1. **Orb** — Glowing atomic sphere with 3 tilted gyroscopic rings & audio-reactive pulse.
  2. **Revenue** — 12 rising extruded 3D bars with glowing caps & trend line (`₹4,82,310`, `+12%`).
  3. **Globe** — Rotating dotted 3D Earth with pulsing **Mumbai** hotspot & animated great-circle traffic arcs (`1,284` live visitors).
  4. **Servers** — Undulating 18×18 topographic latency wave mesh + scanning beam + server pillars (`42 ms`).
  5. **Alert** — Smooth emerald → **amber/gold** theme transition with hazard rings, `FAILED` badge, failed `deploy-worker` row, and interactive **Roll Back Deploy** confirmation flow.
- **Choreographed 5-step briefing:** Click the Standby core or **▶ Play Briefing** to watch the full greeting → revenue → visitors → servers → deploy alert sequence with synced subtitles, optional TTS voice, and subtle synthesized SFX.
- **Zero-cost AI engines:**
  - **Built-in Instant Engine** (default, works 100% offline with zero setup)
  - **Google Gemini Free Tier** (no billing required — get a free key at Google AI Studio)
  - **Groq Free Tier** (no billing required — free Llama models)
  - **Ollama Local** (100% offline & unlimited on your machine)
- **Live local OS telemetry:** When started via `npm start`, the **Compute** panel reads your real CPU %, memory %, hostname, and uptime from Node's built-in `os` module. When hosted statically (e.g., GitHub Pages), it seamlessly falls back to live simulation.

## Quick Start (Local)

Requires Node.js 20+ (no `npm install` needed for browser mode):

```bash
git clone https://github.com/amrabdelrhman423/jarvis-2.0.git
cd jarvis-2.0
npm start
```

Open `http://localhost:4173` in Chrome or Edge (recommended for free Web Speech voice input/output).

## Desktop App (Windows & macOS)

Run Jarvis 2.0 as a native frameless desktop app with a system tray / menu bar icon, global summon hotkey, loopback-only local server (`127.0.0.1`), offline double-clap wake, and OS-encrypted API key storage (`safeStorage`):

```bash
npm install
npm run desktop
```

Build installers into `dist/`:

- **Windows** (`.exe` NSIS + portable):
  ```bash
  npm run build:win
  ```
  *(Or `npm run build:win:dir` to create an unpacked `dist/win-unpacked/Jarvis 2.0.exe` folder.)*
- **macOS** (Apple Silicon `arm64` & Intel `x64` `.dmg` + `.zip`):
  ```bash
  npm run build:mac
  ```
  *macOS builds must run on macOS. You can also download ready-built `.dmg` and `.zip` artifacts from **GitHub Actions → Build macOS DMG** (`.github/workflows/build-mac.yml`) after pushing to `main` or triggering it manually.*
  *Note: Because CI builds are unsigned, on first launch macOS Gatekeeper may ask for confirmation — **Right-click `Jarvis 2.0.app` → Open** (or approve in **System Settings → Privacy & Security**), and allow Microphone access when prompted.*

- **Global Hotkey:** Press `Ctrl+Alt+J` (Windows) / `Cmd+Opt+J` (macOS) anywhere to show/focus or hide Jarvis.
- **Push-to-Talk Voice Hotkey:** Press `Ctrl+Alt+Space` (Windows) / `Cmd+Opt+Space` (macOS) to wake Jarvis and start/stop recording your instruction.
- **System Tray / Menu Bar:** Clicking `×` minimizes Jarvis to the tray / menu bar; right-click the icon to **Quit Jarvis**. Clicking the macOS Dock icon restores the window.
- **Desktop Voice Input:** Electron uses `MediaRecorder` + `/api/transcribe` (Groq Whisper `whisper-large-v3-turbo`, with automatic fallback to Gemini inline audio transcription if only `GEMINI_API_KEY` is configured). Click **Mic** once to record and again to transcribe (auto-stops after 12s).
- **Allowed Project Folders:** Defaults to `D:\` on Windows and your home folder (`~`) on macOS/Linux (configurable in **Settings**).

## Developer Agent (Google ADK)

The desktop app includes a built-in **Google ADK (`@google/adk`)** developer agent running inside the Electron main process (IPC-only, never exposed over HTTP). Switch between **Dashboard** and **Agent** in the bottom command bar (Agent is the default in desktop mode).

- **Capabilities:** Inspects installed languages/SDKs and shell/terminal configuration, runs PowerShell/cmd/WSL commands, reads/searches/edits project files, runs `git status/diff/log/commit`, detects project types (`package.json`, `pubspec.yaml`, Python, Java, Docker), opens folders/files in VS Code, and drives the 3D hologram.
- **Safety & Approvals:**
  - Read-only actions (environment detection, `git status`, `read_file`, safe allowlisted commands) run automatically.
  - Modifying commands (`npm install`, `npm test`, `git commit`, file writes/edits) pause and show an **Approve / Deny** card with the exact command or diff preview (auto-denied after 5 minutes).
  - Destructive system commands (`format`, `diskpart`, `reg delete`, recursive deletes on system/drive roots, `iwr | iex`, etc.) are always blocked.
  - File access is restricted to your allowed folders (default `D:\`, editable in **AI Settings → ADK Developer Agent**), and secret files (`.env*`, `*.pem`, `*.key`, `id_rsa*`, credential JSONs) are blocked.
- **Terminal CLI (no UI):** Run the exact same agent in your terminal with `[y/N]` prompts:
  ```bash
  npm run agent
  ```
- **Example instructions (voice or text):**
  - *"What programming languages and versions are installed, and which shell am I using?"*
  - *"In D:\jarvis-2.0 run the tests and tell me what failed."*
  - *"Show git status for D:\jarvis-2.0 and commit with message 'add agent'."*
  - *"Open D:\my-flutter-app in VS Code and run flutter doctor."*

## Run Tests

```bash
npm test
```

Uses Node's built-in test runner (`node --test tests/*.test.mjs`).

## Free GitHub Pages Deployment (No Build Step)

Because this app uses pure ES Modules with zero build step:

1. Open your repository **Settings → Pages**.
2. Under **Build and deployment**, select **Deploy from a branch**.
3. Choose branch `main` and folder `/ (root)`, then click **Save**.
4. Your live Jarvis 2.0 HUD is served for free at `https://<your-username>.github.io/jarvis-2.0/`.

## Optional Free AI Configuration

Copy `.env.example` to `.env` if you want to keep keys safely on your local Node server:

```bash
cp .env.example .env
```

Or click **AI Settings** inside the HUD to switch between:
- **Built-in Instant Engine** (offline, `$0`)
- **Gemini Free Tier** (`GEMINI_API_KEY`)
- **Groq Free Tier** (`GROQ_API_KEY`)
- **Ollama Local** (`ollama pull qwen2.5:7b`, URL `http://localhost:11434`)

## Keyboard Shortcuts

- `1`–`5`: Switch directly to **Orb**, **Revenue**, **Globe**, **Servers**, or **Alert** hologram scene (when not typing in an input)
- `Esc`: Close AI Settings modal or stop active briefing sequence

## Roadmap & Full Zero-Billing Plan

See [docs/jarvis-2.0-free-plan.md](./docs/jarvis-2.0-free-plan.md) for the complete architecture, free stack comparison, and Phase 1–6 roadmap.
