# PoolDeck — Personal AI Command Center

[![Live Interactive Demo](https://img.shields.io/badge/Live_Demo-Launch_Now_(No_Sign--In)-2563EB?style=for-the-badge)](https://pooldeck.fulcrumstudios.dev/?demo=1)
[![Watch 110s Video](https://img.shields.io/badge/Explainer_Video-110s_1080p_MP4-10B981?style=for-the-badge)](https://github.com/fulcrumstudios/pooldeck/releases/latest/download/pooldeck-explainer-1080p.mp4)
[![Chrome Extension](https://img.shields.io/badge/Chrome_Extension-PoolDeck_v2.2_MV3_.zip-F59E0B?style=for-the-badge)](https://github.com/fulcrumstudios/pooldeck/releases/latest/download/pooldeck-extension-v2.zip)
[![License: MIT](https://img.shields.io/badge/License-MIT-64748B?style=for-the-badge)](LICENSE)

> **Steer every AI subscription you pay for — Google AI (up to `$15,579/mo` / `77.9x` API value across 11 pools), optional OpenAI Codex (`GPT-6.3-Astra`), and Anthropic Claude (`Opus 5.5`) — with expandable project prompt cards and an adaptive high-effort multi-lab workflow coach. 100% client-side and privacy-first.**

**PoolDeck** is a personal multi-lab command center that live-tracks rolling 5-hour, weekly, daily, monthly, and 12-month FIFO quotas, reads across your projects to surface **Next Moves** with expandable **Where It Left Off & Open Decisions** briefs, and convenes high-effort models from every subscription you own to research emerging tools and continuously evolve your living workflows.

**[Launch Interactive Demo (`?demo=1`, Zero Sign-In)](https://pooldeck.fulcrumstudios.dev/?demo=1)** · **[Open Your Own Workspace](https://pooldeck.fulcrumstudios.dev/)** · **[Chrome Web Store Submission Pack](extension/STORE_LISTING.md)**

---

## Visual Tour

### Pool Deck with Live **API `$` Value Mode**
Toggle **`API $ Value`** in the header to overlay live API-list-price burn & open headroom right onto every pool card, alongside exact 5h/weekly timers and **`✓ Claimed`** credit verification states.

![PoolDeck Pool Deck with API Value Mode enabled](docs/screenshots/01-pool-deck-api-value.png)

### "What Your Subscription Actually Buys" (SemiAnalysis-Benchmarked API Value)
Anchored to SemiAnalysis's 2026 API-list-price benchmark (**`$10,436/mo` / `52.2x`** for Google AI Ultra 20x Gemini 4 Neon compute alone, cleanly split with zero double-counting) plus separate Antigravity Claude/GPT, Google Flow Veo/Nano Banana, `$100/mo` 12-month Cloud API credits, 30 TB Drive storage, Gemini CLI, Jules, NotebookLM, and ecosystem perks. Compare **AI Plus**, **AI Pro**, **Ultra 5x**, and **Ultra 20x** interactively in one click.

![PoolDeck API List-Price Value Breakdown](docs/screenshots/02-api-value-showcase.png)

| "Before You Run" Workload Cost Simulator | 30-Day Multi-Pool History & Markdown Digest |
| :---: | :---: |
| ![Before You Run Workload Cost Simulator](docs/screenshots/03-workload-simulator.png) | ![Multi-Pool Burn and Credit History Chart](docs/screenshots/04-history-chart-claimed.png) |
| *Compare Flow credits, your 12-month Cloud promo stack (Prepay `402`-aware), and 5h/daily pools before running Veo, Nano Banana 3, Batch API, TTS/Lyria, or coding sprints.* | *Zero-dependency responsive SVG chart (`7D` / `30D` / `All`) with hover inspection and 1-click Markdown digest copy/download.* |

---

## All 11 Google AI Pools Tracked in One Place

- **Antigravity · Gemini Models** — Dedicated 5h + weekly pool for Gemini 4 Neon / Carbon / Hydrogen & Orchestrator *(shared across Google One Family)*
- **Antigravity · Claude & GPT** — Independent 5h + weekly partner-model pool for Claude Opus/Sonnet 5.5 & GPT *(keeps you shipping when Gemini Models runs hot!)*
- **Gemini App & Web** — Separate 5h + weekly compute pool for 1M-context chat, Deep Research, Nano Banana 3, Canvas, Veo clips, and Live *(individual per family member)*
- **Google Flow Credits** (`flow.google.com`) — Monthly creative credits (`200` / `1,000` / `10,000` / `25,000`) for Veo 3.1 cinema, Nano Banana 3 Studio, Whisk & 4K upscaling (use-it-or-refresh on billing day)
- **Cloud / AI Studio Developer Credits** (`aistudio.google.com/billing`) — Monthly `$10` / `$40` / `$100` promotional credits that **stack for 12 months** (FIFO expiry) + **Prepay vs. Monthly Promo `402` Diagnostic**
- **Top-Up AI Credits** — Pay-as-you-go Google One overflow credits (no periodic wipe)
- **Gemini CLI / Code Assist** — Daily UTC request allowance (`60` – `2,000 req/day`)
- **Jules Coding Agent** — Rolling 24h task quota + concurrent slots *(with built-in Plan Sunset Radar flagging the Dec 31, 2026 wind-down)*
- **NotebookLM** — Separate compute & Audio Overview / Cinematic Video quota
- **Google One Cloud Storage** — `15 GB` to `30 TB` across Drive, Gmail & Photos
- **Bundled Perks & Family Seats** — YouTube Premium Lite/Family, Google Home Premium, Health Premium, Workspace AI, Project Mariner & Genie 4, plus an interactive 6-seat Family Value Tracker

---

## Key Features

### 1. API List-Price Value Mode & 30-Day Subscription Verdict
- **One-Click Header Toggle (`API $ Value`):** Flip between clean `% / credits` mode and live **API-equivalent dollar value** across every PoolCard, the sidebar summary, and **Credits & ROI**.
- **"What Your Plan Buys" Interactive Breakdown:** Visualize both your **total included monthly ceiling** (e.g., `$15,579/mo · 77.9x` on Ultra 20x) and your **live realized API burn pace** vs. untapped headroom.
- **"Am I Overpaying?" Verdict + `1200×630` PNG Share Card:** Client-side HTML5 `<canvas>` social card (zero PII, zero API keys) highlighting your tier fit, coverage, and API value ceiling.

### 2. "Before You Run" Workload Cost Simulator & Instant Task Router
- **Cost & Pool Simulator (AI Optimizer):** Pick from 6 workload presets (*Veo 3.1 Clips*, *Nano Banana 3 Images*, *Batch Gemini 4 API*, *TTS + Lyria Music*, *Multi-File Coding Sprint*, *Deep Research*), adjust batch size & Standard/HQ quality, and see live **Before → After** balances across your actual pools — including automatic warnings if AI Studio Prepay `<= $0` would trigger HTTP `402`.
- **Natural-Language Task Router:** Type any task right into the Pool Deck search bar (*"generate game icons"*, *"write unit tests"*, *"make a trailer"*) to get an instant `#1` pool recommendation ranked by live headroom & reset urgency.
- **Live Multi-Pool Workflow Launchers ("Recipe Mode"):** 5 interactive pipelines that auto-reroute around hot or depleted pools with repo-aware copy-ready prompts.

### 3. Live Sync Across Desktop, Browser, Coding Agents & Phone
- **Live Antigravity CLI Sync (`npm run agy-bridge` or Zero-Clone One-Liner):** Pulls exact 5h/weekly fractions & ISO reset times from the official `agy usage --json` CLI — plus zero-daemon paste and phone screenshot OCR sync.
- **Companion Chrome Extension v2.2 (MV3, `extension/`):** Strictly read-only extension that passively captures live balances whenever you visit **`flow.google.com`**, **`labs.google`**, **`aistudio.google.com`**, **`gemini.google.com`**, **`jules.google.com`**, or **`notebooklm.google.com`** — plus opt-in `optional_host_permissions` for **`claude.ai/settings/usage`** and **`chatgpt.com`** right from the toolbar HUD. Grab the prebuilt `.zip` from [GitHub Releases](https://github.com/fulcrumstudios/pooldeck/releases/latest) or see [`extension/STORE_LISTING.md`](extension/STORE_LISTING.md).
- **One-Click Session Awareness (`npm run setup-sessions` / 1-Click UI Button + `pooldeck-mcp`):** Automatically teaches every new **Antigravity**, **Claude Code**, **Cursor**, **Gemini CLI**, and **OpenAI Codex** session about the better tools already included in your active plan at Turn 0 via a fast (~15ms, ~100-token) `SessionStart` capability brief hook (`scripts/session-brief-hook.mjs`), MCP `initialize.instructions` + `pooldeck://session-brief`, and PoolDeck's **11 MCP tools** + 3 cooperating skills (`pooldeck-router`, `pooldeck-prompt-agent`, `pooldeck-prompt-meta`) — plus a shareable Antigravity plugin bundle in [`plugin/`](plugin/). Atomic config merging with `.bak-pooldeck` backups and 1-click disconnect.
- **1-Tap Google Drive `appDataFolder` Sync + Zero-Login Phone QR + PWA:** Sync PC ↔ Phone via Google's private non-sensitive `drive.appdata` scope (production-verified, zero backend database, API keys always stripped, see [`privacy.html`](public/privacy.html)) or transfer a compressed snapshot instantly via camera QR (`#snapshot=...`).
- **"Ask My Gemini" Missing-Data Auto-Fill Bridge:** Generates a strict anti-hallucination prompt for your personal Gemini (`@Gmail` receipts + optional Mariner) to fill unverified perks, renewal day, or past credit claims through a reviewable diff modal.

### 4. Dual-Engine AI Optimizer & Smart Credit Claim UX
- **Run on Gemini API *or* Your Antigravity Subscription:** Toggle between the Gemini API (AI Studio credits) or local sandboxed **`agy CLI`** (zero API key, zero AI Studio spend), with GitHub repo sync and project URL analysis.
- **Deterministic Claim Checkmarks & `.ics` Calendar Reminders:** Unclaimed monthly grants show a 1-click **Claim Credits on Google** link; once claimed, Pool Deck, Credits & ROI, and Perks & Family switch cleanly to **`✓ Claimed`** badges. Export recurring RFC 5545 `.ics` alerts for credit claims, pre-reset Flow sweeps, and 12-month tranche expiries.

### 5. Predictive Next Moves (with Expandable Project Briefs), Living Workflows & High-Effort Multi-Lab Council
- **Expandable Project Briefs & Open Decisions:** Every **Next Moves** card expands in one click to show **Where It Left Off** (active branch, recent commits, uncommitted WIP files), **Key Points**, and interactive **Decisions to Make** you can check off, annotate, and inject straight into the ready-to-run prompt.
- **Opt-In Multi-Provider Pools:** Keep PoolDeck 100% Google-only, or toggle on **OpenAI Codex (`GPT-6.3-Astra`)** (reading exact 5h & 7d `rate_limits` from local `~/.codex/sessions/`) and **Claude Code (Anthropic Direct)** (reading local 7d `cost-state` activity strictly separated from subscription `%` and Google Antigravity 3P).
- **Adaptive Research & Workflow Architect Meta Coach (`pooldeck-prompt-meta`):** Convenes high-effort models across every subscription you own (**Gemini 4 Neon High**, **GPT-6.3-Astra**, and **Claude Opus 5.5** via Google 3P first → Claude Pro fallback) on demand with per-lab quota previews, tracks newly released models/CLIs/MCP patterns in a live **Emerging Tool Radar**, and continuously updates versioned **Living Workflows** + bounded `±10%` prompt weights with **1-click rollback**.

---

## Local Development & Optional Antigravity Bridge

```bash
npm install
npm run dev
```

To enable **1-click live Antigravity `Refresh`** and **Antigravity-powered AI Advisor chat** (works with both `localhost` and `https://pooldeck.fulcrumstudios.dev/`):

```bash
# From a cloned repo:
npm run agy-bridge

# Or without cloning (macOS / Linux). The setup downloads PoolDeck's scripts and connects the AI tools it finds
# (run it again with --uninstall to disconnect them):
curl -fsSL https://raw.githubusercontent.com/fulcrumstudios/pooldeck/main/scripts/setup-session-awareness.mjs -o /tmp/setup-session-awareness.mjs && node /tmp/setup-session-awareness.mjs
node ~/.pooldeck/runtime/scripts/agy-bridge.mjs
```

```powershell
# Or without cloning (Windows PowerShell):
irm https://raw.githubusercontent.com/fulcrumstudios/pooldeck/main/scripts/setup-session-awareness.mjs -OutFile "$env:TEMP\setup-session-awareness.mjs"; node "$env:TEMP\setup-session-awareness.mjs"
node "$HOME\.pooldeck\runtime\scripts\agy-bridge.mjs"
```

> **Bridge Security Note:** `scripts/agy-bridge.mjs` binds strictly to loopback (`127.0.0.1:47321`), enforces an explicit origin allowlist (`https://pooldeck.fulcrumstudios.dev` and `http://localhost:*`), allows only fixed safe model names, and runs `agy --print --sandbox --disable-slash-commands` inside `os.tmpdir()`.

Run checks, tests, extension build & local MCP server:

```bash
npm run typecheck
npm run test:run
npm run build
npm run build:extension
npm run pooldeck-mcp
npm run setup-sessions
```

---

## Privacy Guarantee

- **Zero hosted backend** — static assets served from Cloudflare.
- **100% browser-local storage** (`localStorage`), with OAuth access tokens & GitHub PATs kept in session memory only.
- **Zero analytics, cookies, or third-party tracking.** See [`public/privacy.html`](public/privacy.html).

---

## Updating Google AI Plan Specs

All default tier specifications, API list-price benchmarks, and official links live in two strongly-typed files:

- [`src/data/plans.ts`](src/data/plans.ts) — Plan tiers, pricing, pool caps, quick-log presets, bundled perks, and official links.
- [`src/utils/apiValueEstimator.ts`](src/utils/apiValueEstimator.ts) — Per-tier API list-price benchmarks & SemiAnalysis anchor math.

PRs to keep tier defaults up to date are welcome!

---

## License

MIT — see [`LICENSE`](LICENSE).
