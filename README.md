# PoolDeck — Personal AI Command Center for Google AI, xAI Grok, Codex & Claude

[![Live Interactive Demo](https://img.shields.io/badge/Live_Demo-Launch_Now_(No_Sign--In)-2563EB?style=for-the-badge)](https://pooldeck.fulcrumstudios.dev/?demo=1)
[![Watch the explainer](https://img.shields.io/badge/Explainer_Video-1080p_MP4-10B981?style=for-the-badge)](https://github.com/fulcrumstudios/pooldeck/releases/latest/download/pooldeck-explainer-1080p.mp4)
[![Chrome Extension](https://img.shields.io/badge/Chrome_Extension-PoolDeck_v2.3_MV3_.zip-F59E0B?style=for-the-badge)](https://github.com/fulcrumstudios/pooldeck/releases/latest/download/pooldeck-extension-v2.zip)
[![License: MIT](https://img.shields.io/badge/License-MIT-64748B?style=for-the-badge)](LICENSE)

**Modern AI subscriptions split your compute across a dozen windows and pools.** How much of your **xAI Grok Ultra** shared weekly pool is open for **Grok Build**? When do your **Google Flow** credits reset? Should the next refactor run on **Grok 4.7**, **Antigravity**, **OpenAI Codex**, or **Claude Code**?

PoolDeck puts your balances, reset timers, and task routing on one 100% client-side, zero-backend dashboard — with a local 11-tool **MCP server** (`pooldeck-mcp`), 1-click CLI wiring for **Grok Build (`xai-org/grok-build`)**, **Antigravity**, **Claude Code**, **Cursor**, **Gemini CLI**, and **OpenAI Codex**, plus a strictly read-only **MV3 Chrome extension**.

[Try the demo without signing in](https://pooldeck.fulcrumstudios.dev/?demo=1) and type **make a trailer** or **code review with grok build**. To track your own balances, [choose your plan](https://pooldeck.fulcrumstudios.dev/) or toggle on your optional **xAI Grok**, **Codex**, and **Claude** pools in **Sync & Setup**.

---

## xAI Grok Ultra & Grok Build (`xai-org/grok-build`) Integration

PoolDeck treats **xAI Grok** (**Plus**, **Premium**, **Super**, and **Ultra**) as a first-class multi-lab pool alongside Google AI, OpenAI Codex, and Anthropic Claude:

- **Shared Weekly Pool (`xai-grok`):** Accurately models xAI’s single weekly shared usage pool across **Grok Build** (CLI/ACP), **Grok 4.7 / 4.6 / Composer 2.5**, Chat, Voice, Imagine, and Bot — with a dedicated single-ring `WK` gauge, direct weekly drain, and tier-scaled **API $ Value** estimates.
- **Native Grok Build MCP Wiring (`~/.grok/config.toml`):** Auto-detects `~/.grok` / `grok` on `PATH` and idempotently registers `[mcp_servers.pooldeck]` (or run one command):
  ```bash
  # One-line Grok Build CLI registration:
  grok mcp add pooldeck -- node /path/to/pooldeck/scripts/pooldeck-mcp.mjs

  # Or zero-clone setup with Turn-0 Grok Ultra session brief:
  node scripts/setup-session-awareness.mjs --grok ultra --clients grok
  ```
- **Opt-In Chrome Extension v2.3 Capture:** Enable `https://grok.com/*` in one click from the toolbar HUD (`optional_host_permissions`) to passively sync Grok weekly remaining `%` with zero backend and zero cookie/auth access.
- **Cross-Lab Task Routing & Next Moves:** `pooldeck_route_task`, `pooldeck_next_moves`, and the in-app **Feature Finder** automatically route coding, diff reviews, and tests to **Grok Build (`grok`)** whenever your other pools run hot.

---

## From a task to a tool

![Example dashboard recommending Google Flow for a trailer](docs/screenshots/trailer.png)

The demo uses sample data. Connect a supported source or log your own usage for recommendations based on your balances. Claim links open Google, where you complete the claim.

See the [release highlights](docs/launch.md) and [video project](video/README.md).

---

## Google AI tools and benefits

- **Antigravity · Gemini Models** — Dedicated 5h + weekly pool for Gemini 4 Neon / Carbon / Hydrogen & Orchestrator *(shared across Google One Family)*
- **Antigravity · Claude & GPT** — Independent 5h + weekly partner-model pool for Claude Opus/Sonnet 5.5 & GPT *(keeps you shipping when Gemini Models runs hot!)*
- **Gemini App & Web** — Separate 5h + weekly compute pool for 1M-context chat, Deep Research, Nano Banana 3, Canvas, Veo clips, and Live *(individual per family member)*
- **Google Flow Credits** (`flow.google.com`) — Monthly creative credits (`200` / `1,000` / `10,000` / `25,000`) for Veo 3.1 cinema, Nano Banana 3 Studio, Whisk & 4K upscaling (use-it-or-refresh on billing day)
- **Cloud / AI Studio Developer Credits** (`aistudio.google.com/billing`) — Monthly `$10` / `$40` / `$100` promotional credits that **stack for 12 months** (FIFO expiry) + **Prepay vs. Monthly Promo `402` Diagnostic**
- **Google Colab** — Track the compute units left for notebooks and GPU work.
- **Gemini CLI / Code Assist** — Daily UTC request allowance (`60` – `2,000 req/day`)
- **Jules** — Check the availability notice for this legacy pool before planning new work.
- **NotebookLM** — Separate compute & Audio Overview / Cinematic Video quota
- **Google One Cloud Storage** — `15 GB` to `30 TB` across Drive, Gmail & Photos
- **Bundled Perks** — YouTube Premium Lite/Family, Google Home Premium, Health Premium, Workspace AI, Project Mariner & Genie 4

---

## Key Features

### 1. API List-Price Value Mode & Credit Vault
- **One-Click Header Toggle (`API $ Value`):** Flip between clean `% / credits` mode and live **API-equivalent dollar value** across every PoolCard and **Credits & ROI**.
- **API estimates** use built-in comparison figures at full utilization. They do not represent cash savings, available credit or your Google bill.

### 2. Instant Task Router & Multi-Pool Optimization
- **Task search** suggests a tool using your saved balances. Try “generate game icons”, “write unit tests” or “make a trailer”.
- **Load-Balance Alerts & Prepay `402` Diagnostics:** Automatically surfaces cold/expiring pools (like unused monthly Google Flow credits) and warns if AI Studio Prepay `<= $0` would trigger HTTP `402`.

### 3. Live Sync Across Desktop, Browser, Coding Agents & Phone
- **Live Antigravity CLI Sync (`npm run agy-bridge` or Zero-Clone One-Liner):** Pulls exact 5h/weekly fractions & ISO reset times from the official `agy usage --json` CLI — plus zero-daemon paste and phone screenshot OCR sync.
- **Companion Chrome Extension v2.3 (MV3, `extension/`):** Strictly read-only extension that passively captures live balances whenever you visit **`flow.google.com`**, **`labs.google`**, **`aistudio.google.com`**, **`gemini.google.com`**, **`jules.google.com`**, or **`notebooklm.google.com`** — plus opt-in `optional_host_permissions` for **`claude.ai/settings/usage`**, **`chatgpt.com`**, and **`grok.com`** right from the toolbar HUD. Grab the prebuilt `.zip` from [GitHub Releases](https://github.com/fulcrumstudios/pooldeck/releases/latest) or see [`extension/STORE_LISTING.md`](extension/STORE_LISTING.md).
- **Optional coding tools** — Run `npm run setup-sessions` locally or connect the local bridge first, then use Sync & Setup to enable session briefs.
- **Phone transfer** — Scan a QR code for a one-time snapshot. Use private Google Drive app data for ongoing sync.
- **"Ask My Gemini" Missing-Data Auto-Fill Bridge:** Generates a strict anti-hallucination prompt for your personal Gemini (`@Gmail` receipts + optional Mariner) to fill unverified perks, renewal day, or past credit claims through a reviewable diff modal.

### 4. Dual-Engine AI Optimizer & Smart Credit Claim UX
- **Run on Gemini API *or* Your Antigravity Subscription:** Toggle between the Gemini API (AI Studio credits) or local sandboxed **`agy CLI`** (zero API key, zero AI Studio spend), with GitHub repo sync and project URL analysis.
- **Deterministic Claim Checkmarks & `.ics` Calendar Reminders:** Unclaimed monthly grants show a 1-click **Claim Credits on Google** link; once claimed, Pool Deck and Credits & ROI switch cleanly to **`✓ Claimed`** badges. Export recurring RFC 5545 `.ics` alerts for credit claims, pre-reset Flow sweeps, and 12-month tranche expiries.

### 5. Predictive Next Moves (with Expandable Project Briefs), Living Workflows & High-Effort Multi-Lab Council
- **Expandable Project Briefs & Open Decisions:** Every **Next Moves** card expands in one click to show **Where It Left Off** (active branch, recent commits, uncommitted WIP files), **Key Points**, and interactive **Decisions to Make** you can check off, annotate, and inject straight into the ready-to-run prompt.
- **Opt-In Multi-Provider Pools:** Keep PoolDeck 100% Google-only, or toggle on **OpenAI Codex (`GPT-6.3-Astra`)** (reading exact 5h & 7d `rate_limits` from local `~/.codex/sessions/`), **Claude Code (Anthropic Direct)** (reading local 7d `cost-state` activity strictly separated from subscription `%` and Google Antigravity 3P), and **xAI Grok (`Plus` / `Premium` / `Super` / `Ultra`)** — tracking the shared weekly pool across **Grok Build (`xai-org/grok-build`)**, Grok 4.7 chat, Voice, Imagine & Bot, with 1-click `[mcp_servers.pooldeck]` wiring into `~/.grok/config.toml` and opt-in `grok.com` extension capture.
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
