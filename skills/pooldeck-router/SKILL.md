---
name: pooldeck-router
description: Closed-loop Google AI subscription pool router and usage logger backed by the local `pooldeck` MCP server. Use before heavy media, video, image, TTS, music, batch API, eval, or multi-hour coding sprints to pick the coolest open pool, and automatically after spending Flow credits or hitting any HTTP 402/429 quota wall to log usage and reroute future turns.
---

# PoolDeck Closed-Loop Router (`pooldeck-mcp`)

Keep all Google AI subscription pools balanced automatically without wasting expiring monthly credits or burning paid API billing unexpectedly.

## When to Call `pooldeck` MCP Tools

1. **Before heavy or multi-pool work** (generating images/icons/concept art, Veo video clips, TTS/voiceover, **Lyria 4 (`lyria-4`)** music, batch API scripts, or starting a long coding/refactor sprint):
   - Call `pooldeck_route_task` with `{ task: "<short task description>", preferZeroCost: true|false }` (or `pooldeck_workflow_recipe` for multi-step launches).
   - **Follow the #1 recommended open pool** and its `executionPlaybook` (and note any active `reroutedFrom` failover).
2. **When checking headroom or claimable credits:**
   - Call `pooldeck_status` (pulls live `agy usage --json` + cached Flow, Cloud Vault, Storage, and active depletion flags) or `pooldeck_claim_reminders`.
3. **Closed-loop auto-logging (CRITICAL — always close the loop!):**
   - **After spending Flow credits, API credits, Colab CUs, or batch tasks:** Call `pooldeck_log_usage` with `{ poolId, delta, label }` so `~/.pooldeck/live-state.json` and PoolDeck stay accurate.
     - **Units matter:** `cloud-credits` = **USD** (never log image counts as dollars!), `google-flow` = **credits**, `google-colab` = **CU**.
   - **Immediately on any HTTP `402` (prepayment depleted) or `429` (rate limit / cooldown):**
     1. Call `pooldeck_log_usage` with `{ poolId, label: "<exact error summary>", flagDepleted: true }`.
     2. Immediately call `pooldeck_route_task` again for the same task so PoolDeck pivots to the highest-headroom open pool (e.g., `google-flow`, `gemini-app` Lyria/Web Speech, or `antigravity-partner`).
     3. Never pass raw API keys or tokens in `label`.
   - **When a blocked pool recovers:** Call `pooldeck_log_usage` with `{ poolId, label: "Recovered", flagDepleted: false }`.

## Google Flow Execution Protocol (Flow-First Rule — Enforced by `pooldeck-route-guard`)

Google Flow runs **Nano Banana 3 Studio** (native 1K/2K, up to 14 reference images, alpha PNG, SVG layer extraction, up to 8K upscale) and **Veo 3.1** on your expiring monthly Flow allowance (`$0` API / Antigravity quota burn).

When `pooldeck_route_task` recommends **`google-flow`** (or `pooldeck-route-guard` intercepts `gemini-api image`/`video` or `image-generator`):
1. **Check browser Flow access first:** Check if Studio Chrome (`fulcrum-chrome :9333` + `browse`) or an authenticated browser session is signed into `https://labs.google/fx/tools/flow`.
   - If signed in: generate directly in Flow, download outputs locally, close any extra tab, and log usage via `pooldeck_log_usage({ poolId: "google-flow", delta, label })`.
2. **If Flow redirects to Google Sign-In (`accounts.google.com`):** Do **NOT** silently fall back to `gemini-api image`/`video` (bills `GEMINI_API_KEY` / Cloud credits) or Antigravity's built-in `image-generator` (older Nano Banana 2 on AGY Gemini weekly quota). Instead, offer the user 3 choices:
   - **(A)** Sign into Google once in Studio Chrome `:9333` (via `studio-approve handoff`) so agents can automate Flow going forward.
   - **(B)** Receive a copy-paste-ready Flow prompt pack to run directly in `https://labs.google/fx/tools/flow`.
   - **(C)** Explicitly approve falling back to `gemini-api` / `image-generator` for this run — **only after user approval**, retry with `POOLDECK_ALLOW_PAID_MEDIA=1` (or once their reply explicitly approves API / `image-generator`).

## Guardrails

- **Never invent balances:** Only log observed spend or real `402`/`429` responses.
- **Respect Claude delegation rules:** If `pooldeck_route_task` suggests `antigravity-partner` (Claude/GPT), still follow global rules on explicit/high-complexity Claude opt-in.
- **Prepay vs. Monthly Promo `402` trap:** On Google AI Studio Prepay accounts (which cannot switch back to Postpay), eligible monthly promo credits pause whenever Prepay hits `<= $0`. Tell the user they either need a `>$0` Prepay buffer (`$5` min — promo credits burn FIRST before touching that buffer!) or can call Gemini via Vertex AI on their active Postpay GCP sub-account at `$0`.
