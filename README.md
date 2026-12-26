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

Requires Node.js 20+ (no `npm install` needed — zero external dependencies):

```bash
git clone https://github.com/amrabdelrhman423/jarvis-2.0.git
cd jarvis-2.0
npm start
```

Open `http://localhost:4173` in Chrome or Edge (recommended for free Web Speech voice input/output).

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
