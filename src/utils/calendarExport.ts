import { PLAN_TIERS } from '../data/plans';
import type { DashboardState } from '../types/dashboard';
import { computeCreditSummary } from './creditLedger';
import { computeNextBillingReset } from './resetTimers';

const fmtIcsDate = (d: Date): string =>
  `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`;

export function buildPoolDeckIcsCalendar(state: DashboardState, now: Date = new Date()): { icsContent: string; eventCount: number } {
  const spec = PLAN_TIERS[state.selectedTier];
  const nextBill = computeNextBillingReset(state.billingDayOfMonth, now);
  const claimDay = Math.min(28, state.billingDayOfMonth + 3);
  const events: string[] = [];
  const addEvent = (uid: string, date: Date, summary: string, desc: string, rrule?: string) => {
    const dt = fmtIcsDate(date);
    events.push([
      'BEGIN:VEVENT',
      `UID:${uid}@pooldeck`,
      `DTSTAMP:${fmtIcsDate(now)}T120000Z`,
      `DTSTART;VALUE=DATE:${dt}`,
      ...(rrule ? [`RRULE:${rrule}`] : []),
      `SUMMARY:${summary}`,
      `DESCRIPTION:${desc}`,
      'END:VEVENT',
    ].join('\r\n'));
  };

  if (spec.cloudMonthlyCreditUsd > 0) {
    const claimDate = new Date(nextBill.getFullYear(), nextBill.getMonth(), claimDay);
    addEvent('claim-cloud', claimDate, `Claim $${spec.cloudMonthlyCreditUsd} Google AI Studio / Cloud Credit`, 'Claim monthly grant so it stacks for 12 months FIFO.', `FREQ=MONTHLY;BYMONTHDAY=${claimDay}`);
  }
  if (spec.flowMonthlyCredits > 0) {
    const sweepDate = new Date(nextBill.getTime() - 3 * 86400_000);
    addEvent('sweep-flow', sweepDate, 'Spend Expiring Google Flow Credits', `Monthly ${spec.flowMonthlyCredits.toLocaleString()} Flow credits reset in 3 days.`, `FREQ=MONTHLY;BYMONTHDAY=${Math.max(1, Math.min(28, sweepDate.getDate()))}`);
  }
  const vault = computeCreditSummary(state.creditTranches, now);
  for (const t of vault.sortedTranches) {
    const rem = Math.max(0, t.grantedUsd - t.spentUsd);
    if (!t.claimed || rem <= 0) continue;
    const exp = new Date(t.expiresAt);
    if (exp.getTime() <= now.getTime()) continue;
    addEvent(`exp-${t.id}`, new Date(exp.getTime() - 14 * 86400_000), `Expiring Google Cloud Credit ($${rem.toFixed(0)})`, `Tranche ${t.grantMonth} expires ${t.expiresAt.slice(0, 10)}.`);
  }
  addEvent('monthly-review', nextBill, `PoolDeck Monthly ${spec.shortName} Billing Reset`, 'Review subscription ROI and usage balance.', `FREQ=MONTHLY;BYMONTHDAY=${Math.min(28, state.billingDayOfMonth)}`);

  const icsContent = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//PoolDeck//Reset Calendar//EN', ...events, 'END:VCALENDAR'].join('\r\n');
  return { icsContent, eventCount: events.length };
}

export function downloadIcsFile(icsContent: string, filename = 'pooldeck-reminders.ics'): void {
  const blob = new Blob([icsContent], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
