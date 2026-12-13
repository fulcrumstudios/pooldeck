import { useState } from 'react';
import {
  AlertTriangle,
  CalendarPlus,
  ChevronDown,
  ChevronUp,
  Clock,
  ExternalLink,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import { GOOGLE_CLAIM_CREDITS_URL } from '../data/plans';
import type { CreditTranche, PoolState } from '../types/dashboard';
import { computeCreditSummary } from '../utils/creditLedger';
import { formatCountdown, getPoolResetInfo } from '../utils/resetTimers';
import { useNow } from '../hooks/useNow';
import { ACCENT_STYLES } from './ui/AccentStyles';

interface CycleRadarProps {
  pools: PoolState[];
  billingDayOfMonth: number;
  creditTranches: CreditTranche[];
  /** Fixed clock override (tests/snapshots). Omit to use the radar's own 1-second live clock. */
  now?: Date;
  onSelectPool?: (poolId: string) => void;
  onOpenCredits?: () => void;
  onExportCalendar?: () => void;
}

interface RadarItem {
  id: string;
  label: string;
  sublabel: string;
  msRemaining: number;
  badge: string;
  urgent: boolean;
  tone: 'blue' | 'emerald' | 'amber' | 'violet' | 'rose';
  onClick?: () => void;
}

export function CycleRadar({
  pools,
  billingDayOfMonth,
  creditTranches,
  now: nowOverride,
  onSelectPool,
  onOpenCredits,
  onExportCalendar,
}: CycleRadarProps) {
  const liveNow = useNow(1000);
  const now = nowOverride ?? liveNow;
  const [expanded, setExpanded] = useState(false);
  const items: RadarItem[] = [];

  for (const pool of pools) {
    if (!pool.visible) continue;
    const info = getPoolResetInfo(pool, billingDayOfMonth, now);

    if (info.primaryResetAt) {
      const ms = info.primaryResetAt.getTime() - now.getTime();
      const urgent =
        (pool.metering === 'dual_percent' && pool.primaryRemainingPct <= 35) ||
        (pool.metering === 'numeric_credits' &&
          pool.limit > 0 &&
          pool.used / pool.limit >= 0.8) ||
        (pool.cadence === 'monthly_billing' && ms < 4 * 24 * 3600 * 1000 && pool.limit - pool.used > 0);

      items.push({
        id: `${pool.id}-primary`,
        label: pool.shortName,
        sublabel: info.primaryLabel,
        msRemaining: ms,
        badge: formatCountdown(ms, true),
        urgent,
        tone: pool.accent,
        onClick: onSelectPool ? () => onSelectPool(pool.id) : undefined,
      });
    } else if (pool.cadence === 'rolling_5h_weekly' && info.secondaryResetAt) {
      const ms = info.secondaryResetAt.getTime() - now.getTime();
      items.push({
        id: `${pool.id}-weekly`,
        label: pool.shortName,
        sublabel: '5h ready · weekly cap',
        msRemaining: ms,
        badge: formatCountdown(ms, true),
        urgent: pool.weeklyRemainingPct <= 30,
        tone: pool.accent,
        onClick: onSelectPool ? () => onSelectPool(pool.id) : undefined,
      });
    }
  }

  const vault = computeCreditSummary(creditTranches, now);
  const soonestExpiring = vault.trancheViews.find(
    (t) => t.status === 'expiring_soon' || t.status === 'active'
  );
  if (soonestExpiring) {
    const ms = Date.parse(soonestExpiring.expiresAt) - now.getTime();
    items.push({
      id: 'credit-expiry',
      label: `Cloud $${soonestExpiring.remainingUsd.toFixed(0)}`,
      sublabel: `${soonestExpiring.grantMonth} grant expiry`,
      msRemaining: ms,
      badge: `${Math.max(0, soonestExpiring.daysUntilExpiry)}d`,
      urgent: soonestExpiring.status === 'expiring_soon',
      tone: soonestExpiring.status === 'expiring_soon' ? 'rose' : 'emerald',
      onClick: onOpenCredits,
    });
  }

  items.sort((a, b) => a.msRemaining - b.msRemaining);

  return (
    <section className="surface-card rounded-2xl px-4 py-2.5 space-y-3">
      {/* Slim 1-Line Default Ticker */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <div className="inline-flex items-center gap-1.5 text-xs font-bold text-ink shrink-0">
            <RefreshCw className="h-3.5 w-3.5 text-blue-500" />
            <span>Cycle Radar</span>
          </div>

          <div className="hidden sm:flex flex-wrap items-center gap-1.5">
            {items.slice(0, 3).map((item) => {
              const tone = ACCENT_STYLES[item.tone];
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={item.onClick}
                  className={`inline-flex items-center gap-1.5 rounded-lg surface-elevated border border-hairline px-2 py-0.5 text-[11px] hover:border-strong transition cursor-pointer ${
                    item.urgent ? 'ring-1 ring-amber-500/45' : ''
                  }`}
                >
                  <span className="text-ink-secondary">{item.label}</span>
                  <span className={`font-mono-tabular font-bold ${tone.ringText}`}>
                    {item.badge}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {vault.unclaimedUsd > 0 && (
            <a
              href={GOOGLE_CLAIM_CREDITS_URL}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-emerald-500 transition"
            >
              <Sparkles className="h-3 w-3" />
              Claim ${vault.unclaimedUsd.toFixed(0)} on Google
              <ExternalLink className="h-2.5 w-2.5" />
            </a>
          )}
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            aria-expanded={expanded}
            className="inline-flex items-center gap-1 rounded-lg surface-elevated border border-hairline px-2.5 py-1 text-[11px] font-semibold text-ink-secondary hover:text-ink cursor-pointer"
          >
            {expanded ? 'Hide timeline' : `All resets (${Math.min(6, items.length)})`}
            {expanded ? (
              <ChevronUp className="h-3 w-3" />
            ) : (
              <ChevronDown className="h-3 w-3" />
            )}
          </button>
        </div>
      </div>

      {/* Expandable Full 6-Card Grid */}
      {expanded && (
        <div className="space-y-2.5 pt-2 border-t border-hairline">
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
            {items.slice(0, 6).map((item) => {
              const tone = ACCENT_STYLES[item.tone];
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={item.onClick}
                  className={`group text-left rounded-xl p-2.5 surface-elevated transition ${tone.borderGlow} ${
                    item.urgent ? 'ring-1 ring-amber-500/45' : ''
                  } cursor-pointer`}
                >
                  <div className="flex items-center justify-between gap-1 mb-0.5">
                    <span className="truncate text-xs font-semibold text-ink">
                      {item.label}
                    </span>
                    {item.urgent ? (
                      <AlertTriangle className="h-3 w-3 shrink-0 text-amber-500" />
                    ) : (
                      <Clock className="h-3 w-3 shrink-0 text-ink-muted group-hover:text-ink transition" />
                    )}
                  </div>
                  <div className={`font-mono-tabular text-sm font-bold ${tone.ringText}`}>
                    {item.badge}
                  </div>
                  <div className="truncate text-[10px] text-ink-muted mt-0.5">
                    {item.sublabel}
                  </div>
                </button>
              );
            })}
          </div>
          {onExportCalendar && (
            <div className="flex justify-end">
              <button
                type="button"
                onClick={onExportCalendar}
                className="inline-flex items-center gap-1.5 rounded-lg border border-hairline surface-elevated px-2.5 py-1 text-[11px] font-semibold text-blue-500 hover:border-blue-500/40 cursor-pointer"
              >
                <CalendarPlus className="h-3.5 w-3.5" />
                Add Credit &amp; Reset Reminders to Calendar (.ics)
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
