import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import App from './App';
import { buildDemoUltraState } from './data/plans';
import { useDashboardStore } from './store/useDashboardStore';
import { buildZeroLoginSnapshotUrl } from './utils/syncLink';

describe('PoolDeck App integration', () => {
  beforeEach(() => {
    useDashboardStore.getState().resetAllData();
  });

  it('shows first-launch onboarding modal and enters Ultra 20x demo workspace on click', () => {
    render(<App />);
    expect(screen.getByText('Choose Your Google AI Plan')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Explore Sample Ultra 20x Demo/i }));

    expect(screen.queryByText('Choose Your Google AI Plan')).not.toBeInTheDocument();
    expect(screen.getByText('Cycle Radar')).toBeInTheDocument();
    expect(screen.getByText('Gemini App & Web')).toBeInTheDocument();
    expect(screen.getByText('Antigravity · Gemini Models')).toBeInTheDocument();
    expect(screen.getByText('Antigravity · Claude & GPT')).toBeInTheDocument();
    expect(screen.getByText('Google Flow Credits')).toBeInTheDocument();
    expect(screen.getByText(/Sample Demo Data Active/i)).toBeInTheDocument();
  });

  it('navigates across Credits & ROI, Perks & Family, Google Hub, and tests Sample CSV import', async () => {
    useDashboardStore.getState().loadDemoProfile();
    render(<App />);

    fireEvent.click(screen.getByRole('button', { name: /Credits & ROI/i }));
    expect(await screen.findByText(/Cloud & AI Studio Credit Vault/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Perks & Family/i }));
    expect(await screen.findByText(/Google One Family Sharing Map/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Google Hub/i }));
    expect(await screen.findByText(/Official Google AI Hub/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Integrations & Data/i }));
    fireEvent.click(await screen.findByRole('button', { name: /Test With Sample CSV/i }));
    expect(screen.getByText(/Parsed 5 rows/i)).toBeInTheDocument();
  });

  it('shows Nano Banana 3 multi-pool routing in the Feature Finder on Pool Deck', () => {
    useDashboardStore.getState().loadDemoProfile();
    render(<App />);

    const finderInput = screen.getByLabelText(/Ask which pool to use for a task or search a model/i);
    fireEvent.change(finderInput, { target: { value: 'Nano Banana 3' } });

    expect(screen.getByText(/Draws from 3 pools/i)).toBeInTheDocument();
    expect(screen.getByText(/Gemini App, Google Pics, Docs & Slides/i)).toBeInTheDocument();
    expect(screen.getByText(/Google Flow Creative Studio/i)).toBeInTheDocument();
    expect(screen.getByText(/68% left \(5h\)/i)).toBeInTheDocument();
    expect(screen.getByText(/16,550 \/ 25,000 credits left/i)).toBeInTheDocument();
    expect(screen.getAllByText(/Used by: Nano Banana 3/i)).toHaveLength(3);

    // Filter deck to only matching pools
    fireEvent.click(screen.getByRole('button', { name: /Filter Deck \(3\)/i }));
    expect(screen.queryByText('Jules Coding Agent')).not.toBeInTheDocument();
    expect(screen.getByText('Google Flow Credits')).toBeInTheDocument();
  });

  it('supports 1-click Undo on quick-action toast notifications', () => {
    useDashboardStore.getState().loadDemoProfile();
    render(<App />);

    // Open Flow Credits Adjust drawer to access quick-log presets
    const flowCard = document.getElementById('pool-card-google-flow')!;
    const adjustBtn = Array.from(flowCard.querySelectorAll('button')).find((b) =>
      /Adjust/i.test(b.textContent ?? '')
    )!;
    fireEvent.click(adjustBtn);

    fireEvent.click(screen.getByRole('button', { name: /Veo HQ \(-100\)/i }));
    expect(useDashboardStore.getState().pools['google-flow'].used).toBe(8550);

    fireEvent.click(screen.getByRole('button', { name: /Undo/i }));
    expect(useDashboardStore.getState().pools['google-flow'].used).toBe(8450);
  });

  it('auto-populates OAuth Client ID and GCP Project ID from URL hash and cleans hash', () => {
    useDashboardStore.getState().loadDemoProfile();
    window.history.replaceState(
      null,
      '',
      '#oauth_client_id=test-client.apps.googleusercontent.com&gcp_project_id=my-test-project'
    );
    render(<App />);

    const next = useDashboardStore.getState();
    expect(next.googleLiveSync.oauthClientId).toBe('test-client.apps.googleusercontent.com');
    expect(next.googleLiveSync.gcpProjectId).toBe('my-test-project');
    expect(window.location.hash).toBe('');
  });

  async function openWithSnapshotLink(remotePrimaryPct: number) {
    const remote = buildDemoUltraState(new Date('2026-12-10T10:00:00Z'));
    remote.pools['antigravity'].primaryRemainingPct = remotePrimaryPct;
    const url = await buildZeroLoginSnapshotUrl('http://localhost/', remote);
    window.history.replaceState(null, '', `#snapshot=${url.split('#snapshot=')[1]}`);
    render(<App />);
    return screen.findByRole('dialog', { name: /Import PoolDeck snapshot/i });
  }

  function seedLocalUser() {
    useDashboardStore.getState().loadDemoProfile();
    useDashboardStore.getState().updatePoolPercent('antigravity', 64, 70);
    useDashboardStore.getState().updateAdvisorConfig({ rememberApiKeyLocally: true, savedApiKey: 'AIza-LOCAL-ONLY' });
    useDashboardStore.getState().updateGoogleLiveSyncConfig({ oauthClientId: 'mine.apps.googleusercontent.com' });
  }

  it('asks for confirmation before applying a #snapshot= link and never overwrites state on load', async () => {
    seedLocalUser();
    await openWithSnapshotLink(12);

    expect(window.location.hash).toBe('');
    expect(useDashboardStore.getState().pools['antigravity'].primaryRemainingPct).toBe(64);

    fireEvent.click(screen.getByRole('button', { name: /Keep My Dashboard/i }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(useDashboardStore.getState().pools['antigravity'].primaryRemainingPct).toBe(64);
  });

  it('imports a confirmed #snapshot= link while preserving local API keys & OAuth config', async () => {
    seedLocalUser();
    await openWithSnapshotLink(12);

    fireEvent.click(screen.getByRole('button', { name: /Import Snapshot/i }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    const next = useDashboardStore.getState();
    expect(next.pools['antigravity'].primaryRemainingPct).toBe(12);
    expect(next.advisorConfig.savedApiKey).toBe('AIza-LOCAL-ONLY');
    expect(next.advisorConfig.rememberApiKeyLocally).toBe(true);
    expect(next.googleLiveSync.oauthClientId).toBe('mine.apps.googleusercontent.com');
  });

  it('shows Load-Balance Banner on Pool Deck and runs Sample Structured Optimizer Report + Chat handoff', async () => {
    useDashboardStore.getState().loadDemoProfile();
    render(<App />);

    // Load-Balance Banner appears on Pool Deck for imbalanced demo state
    expect(screen.getByRole('button', { name: /Open Optimizer/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Open Optimizer/i }));

    expect(await screen.findByText(/Subscription Load-Balance Monitor/i)).toBeInTheDocument();
    expect(screen.getByText(/Top Offload Moves/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /GitHub Repos/i }));
    fireEvent.click(screen.getByRole('button', { name: /Load sample repos/i }));
    expect(screen.getAllByText('tactics-autobattler').length).toBeGreaterThanOrEqual(1);

    fireEvent.click(screen.getByRole('button', { name: /Inspect Context/i }));
    expect(screen.getByText(/Live System Context Sent to Gemini/i)).toBeInTheDocument();

    // Generate structured sample report & toggle a weekly action item
    fireEvent.click(screen.getByRole('button', { name: /Preview Sample Report/i }));
    expect(screen.getByText(/Recommended Pool Shifts \(From → To\)/i)).toBeInTheDocument();
    expect(screen.getByText(/Balanced Multi-Pool Workflow Pipeline/i)).toBeInTheDocument();
    expect(screen.getByText(/0 \/ 4 done/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Queue 3 test\/docs cleanup tasks/i }));
    expect(screen.getByText(/1 \/ 4 done/i)).toBeInTheDocument();

    // Handoff into Coach Chat sub-tab
    fireEvent.click(screen.getByRole('button', { name: /Discuss in Chat/i }));
    expect(screen.getByText(/PoolDeck Workflow Coach/i)).toBeInTheDocument();
  });

  it('lets user click a Cold pool in the Heatmap to ask project ideas and shows clear non-strikethrough Perk verification states', async () => {
    useDashboardStore.getState().loadDemoProfile();
    render(<App />);

    // 1-click Claim Credits link on Cycle Radar points to aistudio.google.com/billing
    const claimLink = screen.getByRole('link', { name: /Claim \$100 on Google/i });
    expect(claimLink).toHaveAttribute('href', 'https://aistudio.google.com/billing');

    // Open Optimizer and click the Cold Jules pool in the Heatmap
    fireEvent.click(screen.getByRole('button', { name: /Open Optimizer/i }));
    fireEvent.click(await screen.findByRole('button', { name: /Jules\s+cold/i }));
    expect(screen.getByText(/Put Jules Coding Agent to Work on Your Projects/i)).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole('button', {
        name: /What could I use Jules for on one of my projects\?/i,
      })
    );
    expect(screen.getByText(/PoolDeck Workflow Coach/i)).toBeInTheDocument();
    const promptBox = screen.getByLabelText(
      /Ask Gemini Advisor about your pools and GitHub workflow/i
    ) as HTMLTextAreaElement;
    expect(promptBox.value).toContain('Jules Coding Agent');

    // Perks view shows explicit Status Unknown vs Confirmed by You + auto-verifies via CSV import
    fireEvent.click(screen.getByRole('button', { name: /Perks & Family/i }));
    expect(await screen.findByText(/Why most perks show/i)).toBeInTheDocument();
    expect(screen.getAllByText(/Status Unknown \(No Google API\)/i).length).toBeGreaterThan(0);

    // Import Sample GCP Billing CSV -> auto-verifies monthly Cloud credit perk
    fireEvent.click(screen.getByRole('button', { name: /Integrations & Data/i }));
    fireEvent.click(await screen.findByRole('button', { name: /Test With Sample CSV/i }));
    fireEvent.click(screen.getByRole('button', { name: /Apply AI SKUs Gross/i }));

    fireEvent.click(screen.getByRole('button', { name: /Perks & Family/i }));
    expect(await screen.findByText(/Verified via GCP Billing CSV/i)).toBeInTheDocument();
  });

  it('keeps PoolCard faces deterministic without bare 1-click Reset/Full buttons and guards destructive resets with 2-step confirmation', async () => {
    useDashboardStore.getState().loadDemoProfile();
    render(<App />);

    // No bare Reset or Full buttons directly on card faces
    expect(screen.queryByRole('button', { name: /^Reset$/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Full$/i })).not.toBeInTheDocument();
    // Deterministic auto-reset cadence & Drive Verified status shown instead
    expect(screen.getByText(/Auto-resets day 18/i)).toBeInTheDocument();
    expect(screen.getByText(/Live Verified \(Drive API\)/i)).toBeInTheDocument();

    // Clicking Refresh on Google Flow Credits checks timers non-destructively (does NOT wipe used credits!)
    // and honestly notes it is a manual consumer pool instead of pretending Google API synced
    fireEvent.click(screen.getByRole('button', { name: /Refresh Google Flow Credits/i }));
    expect(useDashboardStore.getState().pools['google-flow'].used).toBe(8450);
    expect(screen.getByText(/Checked Flow Credits timer/i)).toBeInTheDocument();

    // Top-bar Refresh checks timers honestly without falsely claiming unsynced pools are live-updated
    fireEvent.click(screen.getByRole('button', { name: /Refresh all pools/i }));
    expect(await screen.findByText(/Checked auto-reset timers/i)).toBeInTheDocument();

    // Pasting official `agy usage` output in Integrations & Data live-verifies both Antigravity pools
    fireEvent.click(screen.getByRole('button', { name: /Integrations & Data/i }));
    fireEvent.click(await screen.findByRole('button', { name: /2\. Paste `agy usage`/i }));
    const agyPasteBox = screen.getByLabelText(/Paste output of agy usage/i);
    fireEvent.change(agyPasteBox, {
      target: {
        value:
          'Gemini Models\tWeekly Limit Remaining\t71%\t2026-12-15T00:46:50Z\nGemini Models\tFive Hour Limit Remaining\t78%\t2026-12-10T05:35:11Z\nClaude and GPT models\tWeekly Limit Remaining\t100%\t\nClaude and GPT models\tFive Hour Limit Remaining\t100%\t',
      },
    });
    fireEvent.click(screen.getByRole('button', { name: /Apply Exact Antigravity Quota/i }));
    expect(useDashboardStore.getState().pools['antigravity'].weeklyRemainingPct).toBe(71);
    expect(useDashboardStore.getState().pools['antigravity'].primaryRemainingPct).toBe(78);
    expect(useDashboardStore.getState().pools['antigravity'].verifiedSource).toBe('agy_cli_paste');
    expect(useDashboardStore.getState().pools['antigravity-partner'].weeklyRemainingPct).toBe(100);
    expect(useDashboardStore.getState().isDemoData).toBe(false);

    // Return to Pool Deck and verify Live Verified (agy CLI) deterministic state & 2-step recalibration
    fireEvent.click(screen.getByRole('button', { name: /Pool Deck/i }));
    expect(screen.getAllByText(/Live Verified \(agy CLI\)/i).length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByText(/Sample Demo Data Active/i)).not.toBeInTheDocument();

    // Manual recalibration tucked safely inside settings drawer with 2-step confirm
    fireEvent.click(screen.getByRole('button', { name: /Customize Google Flow Credits/i }));
    fireEvent.click(screen.getByRole('button', { name: /Recalibrate Local Counter/i }));
    expect(screen.getByText(/Reset local Flow Credits counter to full/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Confirm Reset/i }));
    expect(useDashboardStore.getState().pools['google-flow'].used).toBe(0);

    // Reset All Data requires 2-step confirmation
    fireEvent.click(screen.getByRole('button', { name: /Integrations & Data/i }));
    fireEvent.click(await screen.findByRole('button', { name: /Reset All Data/i }));
    expect(screen.getByText(/Wipe local data\?/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Cancel$/i }));
    expect(useDashboardStore.getState().selectedTier).toBe('ai_ultra_20x');
  });

  it('switches AI Advisor engine to Antigravity CLI and supports attaching project links in Coach Chat', async () => {
    useDashboardStore.getState().loadDemoProfile();
    render(<App />);

    fireEvent.click(screen.getByRole('button', { name: /AI Optimizer/i }));
    // Switch engine to Antigravity (agy CLI)
    fireEvent.click(await screen.findByRole('radio', { name: /Antigravity \(agy CLI\)/i }));
    expect(screen.getByLabelText(/Select Antigravity CLI model/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Run with Antigravity/i })).toBeInTheDocument();

    // Open Coach Chat and attach a public web project link
    fireEvent.click(screen.getByRole('tab', { name: /Coach Chat/i }));
    expect(screen.getByRole('button', { name: /Ask Antigravity/i })).toBeInTheDocument();

    const linkBox = screen.getByLabelText(/Drop or paste a project link to analyze/i);
    fireEvent.change(linkBox, { target: { value: 'https://fulcrumstudios.itch.io/tactics-arena' } });
    fireEvent.click(screen.getByRole('button', { name: /Attach Link/i }));

    expect(
      await screen.findByRole('link', { name: /fulcrumstudios\.itch\.io\/tactics-arena/i })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', {
        name: /Ask how my unused pools can improve this project/i,
      })
    ).toBeInTheDocument();

    // Verify link is included in Inspect Context
    fireEvent.click(screen.getByRole('button', { name: /Inspect Context/i }));
    expect(screen.getByText(/Dropped \/ Attached Project Links/i)).toBeInTheDocument();
  });

  it('routes natural-language tasks in the search bar, opens PC/Phone Sync Modal, and displays Burn-Rate & Calendar export', async () => {
    useDashboardStore.getState().loadDemoProfile();
    render(<App />);

    // Task Router inside search bar recommends Google Flow Credits for game icons without hiding pool cards
    const finderInput = screen.getByLabelText(/Ask which pool to use for a task or search a model/i);
    fireEvent.change(finderInput, { target: { value: 'generate game icons' } });
    expect(screen.getByText(/Best Pool Right Now/i)).toBeInTheDocument();
    expect(screen.getByText(/Use Google Flow Credits/i)).toBeInTheDocument();
    expect(screen.getByText('Antigravity · Gemini Models')).toBeInTheDocument();

    // Top-bar Sign In / Phone opens PhoneSyncModal with both Drive Sync & Instant QR tabs
    fireEvent.click(screen.getByRole('button', { name: /Sync PC and Phone/i }));
    expect(await screen.findByText(/Sync PC & Phone/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Google Drive Sync/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Instant QR \(No Login\)/i }));
    expect(screen.getByText(/Scan to Copy This Dashboard Straight to Your Phone/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Close sync modal/i }));

    // AI Optimizer shows Burn-Rate Pace + SVG Sparkline
    fireEvent.click(screen.getByRole('button', { name: /AI Optimizer/i }));
    expect(await screen.findByLabelText(/Antigravity weekly remaining percentage trend sparkline/i)).toBeInTheDocument();

    // Credits & ROI shows Calendar Reminders (.ics) button
    fireEvent.click(screen.getByRole('button', { name: /Credits & ROI/i }));
    expect(await screen.findByRole('button', { name: /Reminders \(\.ics\)/i })).toBeInTheDocument();
  });

  it('supports v2.0 Subscription Verdict, Live Recipe Mode, MCP/Extension cards, and Ask My Gemini diff import', async () => {
    useDashboardStore.getState().loadDemoProfile();
    render(<App />);

    // 1. Credits & ROI renders 30-Day Subscription Verdict + Share Card buttons
    fireEvent.click(screen.getByRole('button', { name: /Credits & ROI/i }));
    expect(await screen.findByText(/Am I Overpaying\?/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Share Card \(PNG\)/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Copy Summary/i })).toBeInTheDocument();

    // 2. AI Optimizer renders Live Multi-Pool Workflow Launchers & persists step checkoff
    fireEvent.click(screen.getByRole('button', { name: /AI Optimizer/i }));
    expect(await screen.findByText(/Live Multi-Pool Workflow Launchers/i)).toBeInTheDocument();
    const step1Toggle = screen.getByRole('button', { name: /Mark step 1/i });
    fireEvent.click(step1Toggle);
    expect(screen.getByText(/1 \/ 4 steps done/i)).toBeInTheDocument();

    // 3. Integrations & Data shows Ask My Gemini, Companion Chrome Extension, and pooldeck-mcp cards
    fireEvent.click(screen.getByRole('button', { name: /Integrations & Data/i }));
    expect(await screen.findByText(/Ask My Gemini \(Auto-Fill Missing Data\)/i)).toBeInTheDocument();
    expect(screen.getByText(/Companion Chrome Extension \(MV3\)/i)).toBeInTheDocument();
    expect(screen.getByText(/Local MCP Server/i)).toBeInTheDocument();

    // 4. Ask My Gemini modal loads sample JSON reply, previews diff, and applies verified updates
    fireEvent.click(screen.getByRole('button', { name: /Open Gap-Filler Prompt/i }));
    expect(await screen.findByText(/Ask My Gemini to Fill Missing Data/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Try Sample Reply/i }));
    const applyBtn = await screen.findByRole('button', { name: /Apply \d+ Verified Update/i });
    fireEvent.click(applyBtn);
    expect(useDashboardStore.getState().pools['google-flow'].verifiedSource).toBe(
      'gemini_self_audit'
    );
  });

  it('supports v2.5 Prepay vs Promo 402 Diagnostic, Sunset Radar, Family Seat Tracker, and Auto-Router Skill tab', async () => {
    useDashboardStore.getState().loadDemoProfile();
    render(<App />);

    // 1. Credits & ROI shows Prepay vs Monthly Promo Diagnostic & 402 Troubleshooter
    fireEvent.click(screen.getByRole('button', { name: /Credits & ROI/i }));
    expect(await screen.findByText(/Prepay vs\. Monthly Promo Credit Diagnostic/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /402 Troubleshooter/i }));
    expect(screen.getByText(/How to Fix HTTP 402 While Monthly Promo Credits Are Active/i)).toBeInTheDocument();

    // 2. Perks & Family shows interactive Family Seat Value Tracker
    fireEvent.click(screen.getByRole('button', { name: /Perks & Family/i }));
    expect(await screen.findByText(/Family Seat Value Tracker/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Set 3 of 6 family seats filled/i }));
    expect(screen.getByText('3 / 6')).toBeInTheDocument();

    // 3. Google Hub displays Plan Change & Sunset Radar (Jules Dec 31 wind-down) with dismiss/restore
    fireEvent.click(screen.getByRole('button', { name: /Google Hub/i }));
    expect(await screen.findByText(/Plan Change & Sunset Radar/i)).toBeInTheDocument();
    expect(screen.getByText(/Jules Coding Agent winds down Dec 31, 2026/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Dismiss Jules Coding Agent/i }));
    expect(screen.getByRole('button', { name: /Restore 1 dismissed/i })).toBeInTheDocument();

    // 4. Integrations & Data shows Download .zip and Auto-Router Skill tab
    fireEvent.click(screen.getByRole('button', { name: /Integrations & Data/i }));
    expect(await screen.findByRole('link', { name: /Download \.zip/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Auto-Router Skill/i }));
    expect(screen.getAllByText(/pooldeck-router\/SKILL\.md/i).length).toBeGreaterThanOrEqual(1);
  });

  it('supports v2.6 Before You Run Workload Simulator and 30-Day Multi-Pool History Chart with Markdown Digest', async () => {
    useDashboardStore.getState().loadDemoProfile();
    render(<App />);

    // 1. AI Optimizer renders Before You Run Workload Cost Simulator & responds to preset/quality changes
    fireEvent.click(screen.getByRole('button', { name: /AI Optimizer/i }));
    expect(
      await screen.findByLabelText(/Before You Run Workload Cost Simulator/i)
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: /Batch API/i }));
    expect(screen.getByText(/Gemini Batch API/i)).toBeInTheDocument();

    // 2. Credits & ROI renders 30-Day Multi-Pool Burn & Credit History Chart + Markdown Digest actions
    fireEvent.click(screen.getByRole('button', { name: /Credits & ROI/i }));
    expect(
      await screen.findByLabelText(/30-Day Multi-Pool History and Monthly Digest/i)
    ).toBeInTheDocument();
    expect(screen.getByRole('img', { name: /Multi-pool utilization history chart/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^7D$/i }));
    expect(screen.getByRole('button', { name: /Copy Digest \(\.md\)/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Export \.md/i })).toBeInTheDocument();
  });

  it('supports v2.7 API $ Value Mode toggle, SemiAnalysis showcase, and claimed-credit checkmarks', async () => {
    useDashboardStore.getState().loadDemoProfile();
    render(<App />);

    // 1. Toggle API $ Value Mode on from top header -> PoolCards show inline API list-price value strips
    const valueToggle = screen.getByRole('button', {
      name: /Toggle API list-price dollar value mode/i,
    });
    expect(valueToggle).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(valueToggle);
    expect(valueToggle).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText(/\$6,260\/mo/i)).toBeInTheDocument();

    // 2. Credits & ROI displays SemiAnalysis-benchmarked API Value Showcase + interactive tier comparison
    fireEvent.click(screen.getByRole('button', { name: /Credits & ROI/i }));
    expect(
      await screen.findByLabelText(/What Your Subscription Buys at API List Prices/i)
    ).toBeInTheDocument();
    expect(screen.getByText(/77\.9x Value Ceiling/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: /AI Pro \(\$20\)/i }));
    expect(screen.getByText(/What \$19\.99\/mo Actually Buys at API List Prices/i)).toBeInTheDocument();

    // 3. Claiming the current month Cloud credit replaces the "Claim Credits on Google" CTA with a checkmark
    expect(screen.getByRole('link', { name: /Claim Credits on Google/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Mark \d{4}-\d{2} Claimed/i }));
    expect(screen.queryByRole('link', { name: /Claim Credits on Google/i })).not.toBeInTheDocument();
    expect(screen.getByText(/\d{4}-\d{2} Claimed/i)).toBeInTheDocument();

    // 4. Pool Deck Cloud Card & Perks & Family both show checkmark state instead of redundant Claim Credits live link
    fireEvent.click(screen.getByRole('button', { name: /Pool Deck/i }));
    expect(screen.queryByRole('link', { name: /^Claim Credits$/i })).not.toBeInTheDocument();
    expect(screen.getByText(/^Claimed$/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Perks & Family/i }));
    expect(await screen.findByText(/\$100\/mo Credits Claimed/i)).toBeInTheDocument();
  });

  it('supports v4.0 PoolDeck Multi-Provider Subscriptions, Expandable Card Briefs & Adaptive Meta Coach Council', async () => {
    useDashboardStore.getState().loadDemoProfile();
    render(<App />);

    // 1. Header brand is PoolDeck and Pool Deck shows compact 1-line Next Moves opportunity strip
    expect(screen.getByRole('heading', { name: /^PoolDeck$/i })).toBeInTheDocument();
    expect(screen.getByText(/Open Prompt Cards →/i)).toBeInTheDocument();

    // 2. Enable OpenAI Codex & Claude Code in Integrations & Data -> Connected Subscriptions
    fireEvent.click(screen.getByRole('button', { name: /Integrations & Data/i }));
    expect(
      await screen.findByLabelText(/Connected Multi-Provider Subscriptions/i)
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('switch', { name: /Enable OpenAI Codex pool/i }));
    fireEvent.click(screen.getByRole('switch', { name: /Enable Claude Code direct pool/i }));
    expect(useDashboardStore.getState().externalSubscriptions?.codexEnabled).toBe(true);
    expect(useDashboardStore.getState().externalSubscriptions?.claudeEnabled).toBe(true);

    // 3. Navigate to Next Moves -> renders top 3 grounded prompt cards with Expandable Brief & Decisions
    fireEvent.click(screen.getByRole('button', { name: /Next Moves/i }));
    expect(
      await screen.findByLabelText(/PoolDeck Predictive Next Moves/i)
    ).toBeInTheDocument();

    const expandBtns = screen.getAllByRole('button', { name: /Expand Where Left Off & Decisions/i });
    expect(expandBtns.length).toBeGreaterThanOrEqual(3);
    fireEvent.click(expandBtns[0]);
    expect(screen.getByText(/Where It Left Off/i)).toBeInTheDocument();
    expect(screen.getByText(/Key Decisions to Make/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Inject into Prompt/i }));

    const copyBtns = screen.getAllByRole('button', { name: /Copy Prompt/i });
    expect(copyBtns.length).toBeGreaterThanOrEqual(3);
    fireEvent.click(copyBtns[0]);
    expect(useDashboardStore.getState().promptOutcomes?.length).toBeGreaterThanOrEqual(1);

    // 4. Open Meta Coach & Council -> inspect High-Effort seats, Living Workflows & Emerging Tool Radar
    fireEvent.click(screen.getByRole('button', { name: /Meta Coach & Council/i }));
    expect(
      screen.getByLabelText(/PoolDeck Adaptive Meta Coach & Multi-Lab Workflow Council/i)
    ).toBeInTheDocument();
    expect(screen.getAllByText(/Gemini 4 Neon High/i).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/GPT-6\.3-Astra/i).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/Claude Opus 5\.5/i).length).toBeGreaterThanOrEqual(1);

    // Switch to Living Workflows and Emerging Tool Radar tabs
    fireEvent.click(screen.getByRole('button', { name: /Living Workflows/i }));
    expect(screen.getByText(/Cross-Lab Feature Ship & Verification/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Emerging Tool Radar/i }));
    expect(screen.getByText(/Genie 4 Interactive World/i)).toBeInTheDocument();
  });
});
