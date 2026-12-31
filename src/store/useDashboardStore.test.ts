import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useDashboardStore } from './useDashboardStore';

describe('useDashboardStore', () => {
  beforeEach(() => {
    useDashboardStore.getState().resetAllData();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('switches tiers while updating pool caps and preserving storage when requested', () => {
    const store = useDashboardStore.getState();
    store.updatePoolNumeric('google-one-storage', 850);
    store.selectTier('ai_ultra_20x', {
      preserveUsage: true,
      completeOnboarding: true,
      billingDayOfMonth: 20,
      familySharingEnabled: true,
    });

    const next = useDashboardStore.getState();
    expect(next.selectedTier).toBe('ai_ultra_20x');
    expect(next.onboarded).toBe(true);
    expect(next.billingDayOfMonth).toBe(20);
    expect(next.pools['google-flow'].limit).toBe(25000);
    expect(next.pools['google-one-storage'].used).toBe(850);
    expect(next.pools['google-one-storage'].limit).toBe(30720);
  });

  it('logs quick actions across dual-percent and numeric pools and starts rolling timers', () => {
    const store = useDashboardStore.getState();
    store.selectTier('ai_pro', { preserveUsage: false, completeOnboarding: true });

    store.logQuickAction('gemini-app', 25, 'Deep Research (-25%)');
    store.logQuickAction('google-flow', 100, 'Veo HQ (-100)');
    store.logQuickAction('jules', 5, '+5 Tasks');

    const next = useDashboardStore.getState();
    expect(next.pools['gemini-app'].primaryRemainingPct).toBe(75);
    expect(next.pools['gemini-app'].windowStartedAt).not.toBeNull();
    expect(next.pools['google-flow'].used).toBe(100);
    expect(next.pools['jules'].used).toBe(5);
    expect(next.pools['jules'].windowStartedAt).not.toBeNull();
    expect(next.usageLogs).toHaveLength(3);
  });

  it('claims monthly cloud credits and deducts FIFO spend cleanly', () => {
    const store = useDashboardStore.getState();
    store.selectTier('ai_ultra_5x', { preserveUsage: false, completeOnboarding: true });
    store.claimMonthlyCloudCredit();

    const afterClaim = useDashboardStore.getState();
    expect(afterClaim.creditTranches.some((t) => t.claimed && t.grantedUsd === 40)).toBe(true);

    const res = afterClaim.logCloudSpend(12.5, 'Gemini API eval');
    expect(res.appliedFromCreditsUsd).toBe(12.5);
    expect(res.outOfPocketUsd).toBe(0);
  });

  it('applies Google Drive storage quota sync accurately', () => {
    useDashboardStore.getState().applyDriveQuotaSync({
      limitGb: 5120,
      usedGb: 1420.5,
      driveGb: 900,
      trashGb: 12,
      otherGb: 520.5,
      email: 'user@gmail.com',
    });

    const next = useDashboardStore.getState();
    expect(next.pools['google-one-storage'].used).toBe(1420.5);
    expect(next.driveSyncConfig.connectedEmail).toBe('user@gmail.com');
  });

  it('syncs exact remaining rolling timer and restores snapshots cleanly', () => {
    const store = useDashboardStore.getState();
    store.selectTier('ai_pro', { preserveUsage: false, completeOnboarding: true });
    const before = { ...useDashboardStore.getState().pools['gemini-app'] };

    store.syncPoolRemainingTimer('gemini-app', 2, 30);
    const afterSync = useDashboardStore.getState().pools['gemini-app'];
    expect(afterSync.windowStartedAt).not.toBeNull();
    const expectedResetMs = Date.parse(afterSync.windowStartedAt!) + 5 * 3600 * 1000;
    const minsLeft = Math.round((expectedResetMs - Date.now()) / 60_000);
    expect(minsLeft).toBeGreaterThanOrEqual(149);
    expect(minsLeft).toBeLessThanOrEqual(151);

    store.restorePoolSnapshot('gemini-app', before);
    expect(useDashboardStore.getState().pools['gemini-app'].windowStartedAt).toBeNull();
  });

  it('scales storage breakdown proportionally when slider adjusted manually', () => {
    useDashboardStore.getState().loadDemoProfile();
    useDashboardStore.getState().updatePoolNumeric('google-one-storage', 14840);
    const bd = useDashboardStore.getState().pools['google-one-storage'].storageBreakdownGb!;
    const sum = bd.drive + bd.photos + bd.gmail;
    expect(Math.round(sum)).toBe(14840);
  });

  it('resets recurring monthly perks and creates new month unclaimed tranche on calendar rollover', () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-05T12:00:00Z') });
    const store = useDashboardStore.getState();
    store.selectTier('ai_pro', { preserveUsage: false, completeOnboarding: true });
    store.claimMonthlyCloudCredit();
    expect(useDashboardStore.getState().perks.find((p) => p.id === 'perk-claim-cloud')?.completed).toBe(true);

    // Advance calendar into a future month (2027-02)
    useDashboardStore.getState().runAutoResets(new Date('2027-02-05T12:00:00Z'));
    const next = useDashboardStore.getState();
    expect(next.perks.find((p) => p.id === 'perk-claim-cloud')?.completed).toBe(false);
    expect(next.creditTranches.some((t) => t.grantMonth === '2027-02' && !t.claimed)).toBe(true);
  });

  it('saves, toggles checklist items on, and deletes structured optimization reports', () => {
    const store = useDashboardStore.getState();
    store.saveOptimizationReport({
      id: 'rep-1',
      presetId: 'load_balance',
      presetTitle: 'Auto Load-Balance',
      generatedAt: new Date().toISOString(),
      model: 'gemini-4-hydrogen',
      headlineDiagnosis: 'Antigravity hot',
      balanceSummary: 'Shift to Jules',
      rebalanceMoves: [],
      splitWorkflow: [],
      weeklyActionPlan: [
        { id: 'a1', text: 'Run Jules PR', targetPool: 'Jules', completed: false },
      ],
    });

    expect(useDashboardStore.getState().savedOptimizationReports).toHaveLength(1);
    useDashboardStore.getState().toggleReportActionItem('rep-1', 'a1');
    expect(
      useDashboardStore.getState().savedOptimizationReports[0].weeklyActionPlan[0].completed
    ).toBe(true);

    useDashboardStore.getState().deleteOptimizationReport('rep-1');
    expect(useDashboardStore.getState().savedOptimizationReports).toHaveLength(0);
  });

  it('migrates legacy v1 backups cleanly on import and clears verifiedSource on manual quick logs', () => {
    const store = useDashboardStore.getState();
    const legacy = {
      schemaVersion: 1,
      onboarded: true,
      theme: 'dark' as const,
      selectedTier: 'ai_ultra_20x' as const,
      billingCycle: 'monthly' as const,
      billingDayOfMonth: 18,
      familySharingEnabled: false,
      familyMemberCount: 1,
      customMonthlyPriceUsd: null,
      pools: {
        antigravity: {
          ...store.pools['antigravity'],
          primaryRemainingPct: 80,
          weeklyRemainingPct: 75,
          verifiedSource: 'agy_cli_live' as const,
        },
      },
      poolOrder: ['gemini-app', 'antigravity', 'google-flow'],
      creditTranches: [],
      usageLogs: [],
      perks: [],
      hubLastChecked: {},
      driveSyncConfig: { oauthClientId: '', lastSyncedAt: null, connectedEmail: null },
    };

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    store.importBackupState(legacy as any);
    const upgraded = useDashboardStore.getState();
    expect(upgraded.schemaVersion).toBe(9);
    expect(upgraded.pools['antigravity-partner']).toBeDefined();
    expect(upgraded.poolOrder).toContain('antigravity-partner');
    expect(upgraded.pools['openai-codex']).toBeDefined();
    expect(upgraded.pools['claude-code']).toBeDefined();
    expect(upgraded.poolOrder).toContain('openai-codex');
    expect(upgraded.poolOrder).toContain('claude-code');
    expect(upgraded.agySyncConfig.bridgeUrl).toBe('http://127.0.0.1:47321');
    expect(upgraded.advisorConfig.engine).toBe('gemini_api');

    // Manual quick log clears live verifiedSource so badges remain truthful
    upgraded.logQuickAction('antigravity', 10, 'Agent Task (-10%)');
    expect(useDashboardStore.getState().pools['antigravity'].verifiedSource).toBeNull();
  });

  it('defensively backfills openai-codex and claude-code pools when toggled on from a partial v6 state', () => {
    const store = useDashboardStore.getState();
    const partialPools = { ...store.pools };
    delete partialPools['openai-codex'];
    delete partialPools['claude-code'];
    const partialOrder = store.poolOrder.filter(
      (id) => id !== 'openai-codex' && id !== 'claude-code'
    );

    useDashboardStore.setState({
      pools: partialPools,
      poolOrder: partialOrder,
      externalSubscriptions: {
        codexEnabled: false,
        codexTier: 'plus',
        claudeEnabled: false,
        claudeTier: 'pro',
        grokEnabled: false,
        grokTier: 'plus',
      },
    });

    useDashboardStore.getState().setExternalSubscriptions({
      codexEnabled: true,
      claudeEnabled: true,
    });

    const after = useDashboardStore.getState();
    expect(after.pools['openai-codex']?.visible).toBe(true);
    expect(after.pools['claude-code']?.visible).toBe(true);
    expect(after.poolOrder).toContain('openai-codex');
    expect(after.poolOrder).toContain('claude-code');
  });

  it('tracks xAI Grok as a weekly-only shared pool and drains weekly headroom directly', () => {
    useDashboardStore.getState().setExternalSubscriptions({ grokEnabled: true, grokTier: 'ultra' });
    const enabled = useDashboardStore.getState();
    expect(enabled.pools['xai-grok']?.visible).toBe(true);
    expect(enabled.pools['xai-grok']?.cadence).toBe('weekly_only');
    expect(enabled.externalSubscriptions.grokTier).toBe('ultra');

    useDashboardStore.getState().logQuickAction('xai-grok', 15, '-15% heavy');
    const drained = useDashboardStore.getState().pools['xai-grok'];
    expect(drained.primaryRemainingPct).toBe(85);
    expect(drained.weeklyRemainingPct).toBe(85);

    const applied = useDashboardStore.getState().applyExtensionTelemetrySync({
      version: '2.2.1',
      sentAt: new Date(Date.now() + 60_000).toISOString(),
      observations: [
        {
          poolId: 'xai-grok',
          capturedAt: new Date(Date.now() + 60_000).toISOString(),
          surfaceHost: 'grok.com',
          confidence: 'high',
          primaryRemainingPct: 72,
          weeklyRemainingPct: 72,
          summary: 'Grok: 72% wk left',
        },
      ],
    });
    expect(applied).toBe(1);
    expect(useDashboardStore.getState().pools['xai-grok'].weeklyRemainingPct).toBe(72);
  });

  it('applies extension v2.2 claude-code 5h and weekly % captures and auto-enables Claude subscription', () => {
    useDashboardStore.getState().setExternalSubscriptions({ claudeEnabled: false });
    const applied = useDashboardStore.getState().applyExtensionTelemetrySync({
      version: '2.2.0',
      sentAt: new Date().toISOString(),
      observations: [
        {
          poolId: 'claude-code',
          capturedAt: new Date().toISOString(),
          surfaceHost: 'claude.ai',
          confidence: 'high',
          primaryRemainingPct: 62,
          weeklyRemainingPct: 78,
          summary: 'Claude.ai: 62% 5h left · 78% wk left',
        },
      ],
    });
    expect(applied).toBe(1);
    const s = useDashboardStore.getState();
    expect(s.externalSubscriptions?.claudeEnabled).toBe(true);
    expect(s.pools['claude-code']?.visible).toBe(true);
    expect(s.pools['claude-code']?.primaryRemainingPct).toBe(62);
    expect(s.pools['claude-code']?.weeklyRemainingPct).toBe(78);
    expect(s.pools['claude-code']?.verifiedSource).toBe('extension_live');
  });
});
