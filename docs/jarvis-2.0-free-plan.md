# Jarvis 2.0 — 100% Free (No Billing) Build Plan

A complete, zero-cost blueprint for building a futuristic **Jarvis 2.0** voice-driven holographic HUD dashboard — with **no credit card and no paid APIs required**.

---

## 1. What We Are Building

Inspired by the Jarvis 2.0 demo, the app features:

- **Two-state HUD layout:**
  - **Standby mode:** Dark obsidian grid with a pulsing emerald-green circular core, subtitle line, and bottom prompt bar.
  - **Active HUD mode:** Full dashboard panels smoothly expand around the central 3D hologram.
- **Side panels:**
  - **Left:** `System Log` (live event feed), `Services` (status & latency), `Compute` (CPU/GPU/RAM sparklines).
  - **Right:** `Revenue Today` (KPI + `%` change), `Visitors Now` (live counter + world map), `Today` (schedule/events).
- **Central 3D holographic projector** with 5 smooth visual modes:
  1. **Core Orb / Atom** — idle & greeting state with orbiting particle rings.
  2. **3D Bar Chart** — revenue & KPI breakdown rising over the circular projector pad.
  3. **3D Holographic Globe** — rotating dot/wireframe globe with active hotspot pins & arcs.
  4. **3D Server Waveform** — animated latency wave/mesh (`42 ms`).
  5. **Alert State** — entire HUD shifts from emerald green to amber/gold with a `FAILED` badge and rollback confirmation prompt.
- **Voice & AI loop:** Speak or type a question → AI fetches data → Jarvis speaks back with synced subtitles while the 3D hologram morphs to match the topic.

---

## 2. Architecture Overview

```mermaid
flowchart LR
    U["User (Voice or Text)"] --> STT["Speech-to-Text (Web Speech API or Whisper)"]
    STT --> LLM["AI Brain (Gemini Free Tier / Groq / Ollama)"]
    LLM --> TOOLS["Free Data Connectors (Local Stats, GitHub, Calendar, Mock)"]
    TOOLS --> LLM
    LLM --> DIR["Structured Reply (speech + scene + theme)"]
    DIR --> TTS["Text-to-Speech (Web Speech / Kokoro / Piper)"]
    DIR --> HUD["React HUD + Three.js 3D Hologram"]
    TTS --> AUDIO["Web Audio Analyser (Orb Pulse)"]
    AUDIO --> HUD
```

---

## 3. Zero-Billing Tech Stack (Two Free Paths)

Choose **Path A** if you want the fastest setup in any browser, or **Path B** if you want a 100% offline desktop Jarvis with zero rate limits.

| Layer | Path A: Browser + Free Cloud AI (Easiest) | Path B: 100% Local & Offline (No Limits) |
|---|---|---|
| **Frontend UI** | React + Vite + Tailwind CSS + Framer Motion | Same (+ **Tauri** or **Electron** wrapper) |
| **3D Hologram** | Three.js (`@react-three/fiber`, `@react-three/drei`, `@react-three/postprocessing`) | Same |
| **AI Brain (LLM)** | **Google AI Studio** (Gemini free tier) or **Groq** free tier — no credit card required | **Ollama** running locally (`qwen2.5`, `llama3.2`, or `gemma3`) |
| **Speech-to-Text** | Browser **Web Speech API** (`SpeechRecognition` in Chrome/Edge) | Local `faster-whisper` or in-browser **Transformers.js** (Whisper) |
| **Text-to-Speech** | Browser `speechSynthesis` (UK English Male voice) or **Kokoro.js** in-browser | **Kokoro TTS** or **Piper TTS** (fast local neural British voice on CPU) |
| **Live Data** | Free APIs: GitHub, Google Calendar, Open-Meteo, Vercel Hobby, PostHog free tier | Same + real PC CPU/GPU/RAM via `psutil` (Python) or `systeminformation` (Node) |
| **Hosting** | Localhost, **GitHub Pages**, **Cloudflare Pages**, or **Vercel Hobby** (\$0) | Runs locally on your machine (\$0) |

> [!TIP]
> You can start with **Path A** (zero heavy downloads) and swap in **Ollama** or **Kokoro TTS** later without changing your HUD or 3D code.

---

## 4. Recommended Project Structure

```text
jarvis-2.0/
├── src/
│   ├── components/
│   │   ├── TopStatusBar.tsx        # Clock, network, active mode indicators
│   │   ├── LeftPanels.tsx          # System Log, Services, Compute charts
│   │   ├── RightPanels.tsx         # Revenue, Visitors map, Today's schedule
│   │   ├── CommandBar.tsx          # Text input, mic button, quick actions
│   │   └── SubtitleBar.tsx         # Synced Jarvis captions & action buttons
│   ├── hologram/
│   │   ├── HologramCanvas.tsx      # Three.js Canvas + Bloom + Camera rig
│   │   ├── ProjectorBase.tsx       # Glowing circular rings & scan grid
│   │   ├── CoreOrbScene.tsx        # Mode 1: Atomic rings + audio-reactive sphere
│   │   ├── RevenueBarsScene.tsx    # Mode 2: 3D rising bars
│   │   ├── GlobeScene.tsx          # Mode 3: Rotating 3D Earth + hotspot arcs
│   │   ├── ServerWaveScene.tsx     # Mode 4: Latency wave mesh
│   │   └── AlertScene.tsx          # Mode 5: Amber warning core + FAILED badge
│   ├── services/
│   │   ├── aiClient.ts             # Gemini / Groq / Ollama client with JSON schema
│   │   ├── voiceInput.ts           # Web Speech API (STT)
│   │   ├── voiceOutput.ts          # SpeechSynthesis / Kokoro TTS + AnalyserNode
│   │   └── dataProviders.ts        # Mock data -> real free APIs
│   ├── store/
│   │   └── useJarvisStore.ts       # Zustand store (mode, theme, transcript, data)
│   └── App.tsx
├── server/                         # Optional lightweight local Node/Python API
│   └── index.js                    # Proxies API keys & reads local CPU/RAM
└── package.json
```

---

## 5. Step-by-Step Build Plan

### Phase 1 — Project Setup & Sci-Fi HUD Shell (Day 1)
**Goal:** Get the full green/amber HUD shell and Standby ↔ Active transitions working.

1. Scaffold the project:
   ```bash
   npm create vite@latest jarvis-2.0 -- --template react-ts
   cd jarvis-2.0
   npm install tailwindcss framer-motion lucide-react zustand
   npm install three @types/three @react-three/fiber @react-three/drei @react-three/postprocessing postprocessing
   ```
2. Define CSS variables for two dynamic themes:
   - `normal`: Emerald glow (`#00ff88`, `#042f2e`, dark grid background `#030d0a`).
   - `alert`: Amber/gold glow (`#f59e0b`, `#451a03`) for failed deploys or warnings.
3. Build the **Standby** screen (center glowing placeholder + subtitle + prompt bar) and animate the side panels sliding in when switching to **Active** mode.
4. Populate the 6 side panels (**System Log**, **Services**, **Compute**, **Revenue**, **Visitors**, **Today**) with structured mock JSON so every widget renders cleanly.

**Milestone:** Clicking "Wake Jarvis" smoothly expands the full sci-fi dashboard and toggles between green and amber themes.

---

### Phase 2 — 3D Holographic Core & 5 Scene Modes (Days 2–3)
**Goal:** Build the signature 3D hologram in the center of the HUD.

1. Create `HologramCanvas.tsx` with transparent background, subtle auto-orbit camera, and `Bloom` post-processing for neon hologram glow.
2. Build `ProjectorBase.tsx` — concentric glowing rings, tick marks, and radial grid that stay anchored beneath every visualization.
3. Implement the 5 switchable hologram scenes:
   - **`orb`**: Pulsing glowing core + 3 tilted orbiting rings + particle dust.
   - **`revenue`**: 3D extruded/glowing bars animated upward with floating metric label.
   - **`globe`**: Dotted sphere with latitude/longitude rings + glowing hotspot marker & arc.
   - **`servers`**: Undulating 3D wireframe/point wave driven by latency (`42 ms`).
   - **`alert`**: Rings turn amber, pulse faster, and display a `FAILED` status readout.
4. Add smooth scale/opacity transitions when switching between scenes.

**Milestone:** Clicking test buttons switches the hologram cleanly across all 5 modes with glowing bloom.

---

### Phase 3 — Choreographed Briefing & Interactive Prompt Bar (Day 4)
**Goal:** Recreate the full Jarvis 2.0 update sequence end-to-end.

1. Wire the bottom command bar (`"Ask about revenue, visitors, servers..."`) and a `"Give me an update"` trigger.
2. Create a sequenced briefing controller that steps through:
   - Greeting (`orb`) → Revenue (`revenue`) → Visitors (`globe`) → Servers (`servers`) → Deploy Alert (`alert`, switching theme to amber + showing `[Roll Back]` / `[Ignore]` action buttons).
3. Sync typed/animated subtitles under the hologram with each step.

**Milestone:** The full ~17-second demo sequence plays interactively on command, and clicking **Roll Back** logs the action and returns the HUD to green.

---

### Phase 4 — Free Voice Input, Voice Output & Audio Reactivity (Days 5–6)
**Goal:** Make Jarvis listen, speak, and visually pulse with sound — at \$0 cost.

1. **Voice Input (STT):** Hook the mic button to `window.SpeechRecognition` (or `webkitSpeechRecognition`) so you can say *"Hey Jarvis, give me an update"*.
2. **Voice Output (TTS):**
   - Quick start: `window.speechSynthesis` selecting a UK English male voice (`en-GB`) with slightly lowered pitch (`0.9`) and steady rate (`1.0`).
   - Higher-quality free upgrade: Run **Kokoro.js** (in-browser WebGPU/WASM) or local **Piper TTS** for a crisp, natural Jarvis voice.
3. **Orb Audio Reactivity:** Feed TTS audio (or simulated speech envelope when using `speechSynthesis`) into `useJarvisStore` so the 3D orb rings expand and glow in rhythm with Jarvis's voice.
4. Add optional lightweight Web Audio synthesized sound effects (soft boot hum, chime on scene switch, alert beep on deploy failure — no audio files needed).

**Milestone:** You can speak a command into your mic and hear Jarvis reply while the hologram pulses and changes scenes.

---

### Phase 5 — Free AI Brain with Scene-Control Schema (Days 7–8)
**Goal:** Replace scripted replies with a real free LLM that controls the HUD automatically.

1. Pick one free LLM backend:
   - **Option 1 (Cloud Free Tier, no credit card):** Create a free API key in **Google AI Studio** (Gemini) or **Groq**. Keep the key in a tiny local Node/Express proxy (`server/index.js`) so it is never exposed in frontend code.
   - **Option 2 (100% Local, unlimited):** Install **Ollama**, run `ollama pull qwen2.5:7b` (or `llama3.2`), and call `http://localhost:11434/api/chat`.
2. Instruct the model to always return structured JSON like this:

```json
{
  "speech": "Servers are steady at 42 milliseconds, with all 6 services healthy.",
  "scene": "servers",
  "theme": "normal",
  "highlightMetric": "42 ms",
  "suggestedAction": null
}
```

3. Parse the response on the frontend:
   - Speak `speech` via TTS and display it in the subtitle bar.
   - Switch the 3D hologram to `scene` (`orb` | `revenue` | `globe` | `servers` | `alert`).
   - Switch HUD colors to `theme` (`normal` | `alert`).
   - If `suggestedAction` is present (e.g., `"Rollback failed deploy"`), show a confirmation button before running anything.

**Milestone:** You can ask Jarvis *any* natural question about your dashboard and it answers accurately while switching the right 3D hologram.

---

### Phase 6 — Real Free Data Sources & Optional Desktop App (Week 2)
**Goal:** Turn the prototype into your real personal command center.

Swap mock panels one by one using free APIs:
- **Compute / System Log:** Local Node script using `systeminformation` (or Python `psutil`) for real CPU, RAM, disk, and uptime.
- **Services / Deploys:** **GitHub API** (free) to watch repo Actions/deployments, or **Vercel Hobby API**.
- **Today's Schedule:** **Google Calendar API** (free for personal use).
- **Visitors / Analytics:** **PostHog** free tier, **Cloudflare Web Analytics**, or **Umami**.
- **Weather / Briefings:** **Open-Meteo API** (completely free, no API key required).
- **Desktop packaging (optional):** Wrap with **Tauri** (`npm install @tauri-apps/cli`) to get a lightweight native window with global hotkeys (e.g., `Ctrl+Space` to summon Jarvis).

> [!IMPORTANT]
> Always require an explicit confirmation click or voice confirmation before executing any write/destructive action (like rolling back a deploy or modifying files).

---

## 6. Free-Tier Gotchas to Keep in Mind

- **Browser STT support:** `SpeechRecognition` works best in Chrome/Edge; if you use Firefox or Safari, fall back to text input or local Whisper.
- **Cloud free-tier rate limits:** Gemini and Groq free tiers are plenty for personal voice commands, but avoid polling them on timers — only call the LLM when you actually ask Jarvis a question (use regular API calls for live panel refreshes).
- **Keep API keys out of Git:** Store free API keys in `.env` (added to `.gitignore`) and call them through your local `server/` proxy if deploying publicly.

---

## 7. Build Checklist

- [ ] **Phase 1:** Dark sci-fi HUD shell, 6 panels, Standby ↔ Active transition, green/amber theme
- [ ] **Phase 2:** Three.js hologram canvas + projector base + 5 3D scenes with bloom
- [ ] **Phase 3:** Prompt bar + choreographed update briefing + rollback confirmation UI
- [ ] **Phase 4:** Free voice input (STT), voice output (TTS), and orb audio reactivity
- [ ] **Phase 5:** Free LLM connected (Gemini / Groq / Ollama) driving speech + 3D scenes
- [ ] **Phase 6:** Real free data connectors + optional Tauri desktop packaging
