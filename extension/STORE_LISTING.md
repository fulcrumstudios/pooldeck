# PoolDeck Live Companion — Chrome Web Store Submission Pack (v2.2.1)

Everything needed to publish `extension/pooldeck-extension-v2.zip` to the Chrome Web Store Developer Dashboard in ~3 minutes.

---

## 1. Upload Package
Build locally or grab the prebuilt release zip from GitHub Releases:
```bash
npm run build:extension
# Produces: extension/pooldeck-extension-v2.zip (Manifest V3, version 2.2.1)
```
Or download directly:
`https://github.com/fulcrumstudios/pooldeck/releases/latest/download/pooldeck-extension-v2.zip`

## 2. Store Listing Copy
- **Name:** `PoolDeck Live Companion`
- **Short Description (<= 132 chars):**
  `Read-only live usage observer & toolbar HUD for PoolDeck — syncs Google AI surfaces plus optional Claude.ai & ChatGPT/Codex quotas.`
- **Category:** `Productivity` (or `Developer Tools`)
- **Language:** `English`
- **Homepage URL:** `https://pooldeck.fulcrumstudios.dev/?demo=1`
- **Support URL:** `https://github.com/fulcrumstudios/pooldeck/issues`
- **Privacy Policy URL:** `https://pooldeck.fulcrumstudios.dev/privacy.html`

### Detailed Description
```text
PoolDeck Live Companion is a 100% client-side, read-only helper extension for the open-source PoolDeck Google AI Plan Dashboard.

What it does:
• Passively reads visible usage counters when you visit Google Flow (flow.google.com & labs.google), AI Studio Billing (aistudio.google.com), Gemini App (gemini.google.com), Jules (jules.google & jules.google.com), and NotebookLM (notebooklm.google.com).
• Detects monthly developer promo credits, Prepay vs. Postpay balance health, Flow credit balances, and daily session limits automatically.
• Syncs observed balances directly into your open PoolDeck tab via same-origin window.postMessage — zero backend servers, zero external network requests.
• Displays a sleek dark toolbar mini-HUD and a live badge with your lowest 5-hour quota so you always know which Google AI pool has the most headroom (and API-equivalent value) before generating videos, icons, or code.

Strict Privacy Guarantee:
• Zero external servers, zero telemetry, zero analytics.
• Zero access to browser cookies, passwords, API keys, or OAuth credentials.
• Strictly read-only DOM text pattern matching on supported Google AI surfaces.
• 100% open source (MIT License): https://github.com/fulcrumstudios/pooldeck
```

## 3. Store Graphics & Screenshots (Exact `1280×800` Ready!)
Upload these ready-made zero-PII screenshots from the repo (`docs/screenshots/`):
1. `docs/screenshots/01-pool-deck-api-value.png` — Pool Deck overview with live gauges & API list-price value badges
2. `docs/screenshots/02-api-value-showcase.png` — "What Your Subscription Buys at API List Prices" (up to $15,579/mo · 78x)
3. `docs/screenshots/03-workload-simulator.png` — "Before You Run" Workload Cost Simulator across Flow, Cloud Promo $, and 5h pools
4. `docs/screenshots/04-history-chart-claimed.png` — Multi-Pool 30-Day History Chart & Verified Claimed Credit Vault
- **Store Icon (`128×128`):** `extension/dist/icons/icon-128.png` (made by `npm run build:extension`)

## 4. Single Purpose & Permission Justifications (Privacy Tab)
- **Single Purpose Statement:**
  `Passively read visible Google AI subscription quota and billing credit counters on supported Google AI surfaces and display/sync them locally into the PoolDeck dashboard and toolbar popup.`
- **`storage` permission justification:**
  `Stores the user's latest locally observed pool counts and non-sensitive dashboard summary inside chrome.storage.local so the toolbar popup and badge remain responsive offline.`
- **`alarms` permission justification:**
  `Refreshes the extension toolbar badge percentage and its color once per minute inside the Manifest V3 service worker.`
- **`scripting` + `optional_host_permissions` (`https://claude.ai/*`, `https://chatgpt.com/*`) justification:**
  `Strict opt-in only (not requested at install time). If a user explicitly enables Claude.ai or ChatGPT/Codex tracking from the toolbar popup, chrome.permissions.request grants read-only access and chrome.scripting.registerContentScripts attaches the local usage observer solely to capture 5-hour/weekly percentage counters. Revocable in one click.`
- **Host permissions justification (`flow.google.com`, `labs.google`, `aistudio.google.com`, `gemini.google.com`, `jules.google`, `jules.google.com`, `notebooklm.google.com`, `pooldeck.fulcrumstudios.dev`, `localhost`, `127.0.0.1`):**
  `Content scripts run strictly read-only text pattern matching on supported Google AI quota and billing pages and relay numeric balances locally via window.postMessage to the user's open PoolDeck dashboard tab. No data ever leaves the browser.`
- **Remote Code Declaration:** `No, I am not using remote code.` (All JavaScript is locally bundled inside the `.zip`.)
- **Data Usage Certification:**
  - Does NOT collect, transmit, or sell any user data to external servers.
  - Check all three Google compliance boxes (data stays strictly within local browser storage for single-purpose display).

## 5. Reviewer Testing Notes (Paste in "Notes for Review Team")
```text
No login credentials are required to verify the extension's local architecture:
1. Open https://pooldeck.fulcrumstudios.dev/?demo=1 — PoolDeck loads immediately in interactive Demo Mode (zero sign-in required) and handshakes with pooldeck-bridge.js.
2. Click the PoolDeck toolbar icon to inspect the live dark mini-HUD populated from chrome.storage.local.
3. Visiting any supported Google AI surface (flow.google.com, aistudio.google.com/billing, gemini.google.com, jules.google.com, notebooklm.google.com) triggers read-only DOM text parsing inside content-observer.js without making any network requests or reading cookies/tokens.
```
