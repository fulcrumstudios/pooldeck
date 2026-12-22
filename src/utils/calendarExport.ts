import { PLAN_TIERS } from '../data/plans';
import type { DashboardState } from '../types/dashboard';
import { computeCreditSummary } from './creditLedger';
import { downloadTextFile } from './importers';
import { computeNextBillingReset } from './resetTimers';

const pad = (n: number) => String(n).padStart(2, '0');
/** Reminders are whole days on the user's own calendar, so they go by the local date. */
const icsDate = (d: Date): string => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
const icsText = (text: string): string => text.replace(/[\\;,]/g, (c) => `\\${c}`);
const daysBefore = (d: Date, days: number): Date => new Date(d.getFullYear(), d.getMonth(), d.getDate() - days);

type CalendarState = Pick<DashboardState, 'selectedTier' | 'billingDayOfMonth' | 'creditTranches'>;

export function buildPoolDeckIcsCalendar(state: CalendarState, now: Date = new Date()): { icsContent: string; eventCount: number } {
  const spec = PLAN_TIERS[state.selectedTier];
  const events: string[] = [];
  const addEvent = (uid: string, date: Date, summary: string, description: string, rule?: string) =>
    events.push(
      [
        'BEGIN:VEVENT',
        `UID:${uid}@pooldeck`,
        `DTSTAMP:${now.toISOString().replace(/[-:]|\.\d+/g, '')}`,
        `DTSTART;VALUE=DATE:${icsDate(date)}`,
        ...(rule ? [`RRULE:${rule}`] : []),
        `SUMMARY:${icsText(summary)}`,
        `DESCRIPTION:${icsText(description)}`,
        'END:VEVENT',
      ].join('\r\n')
    );
  /** Repeats on a day every month has. The first date has to match the rule, or calendars show it as an extra event. */
  const addMonthly = (uid: string, dayOfMonth: number, summary: string, description: string) => {
    const day = Math.min(28, dayOfMonth);
    const first = new Date(now.getFullYear(), now.getMonth() + (day < now.getDate() ? 1 : 0), day);
    addEvent(uid, first, summary, description, `FREQ=MONTHLY;BYMONTHDAY=${day}`);
  };

  if (spec.cloudMonthlyCreditUsd > 0) {
    addMonthly('claim-cloud', state.billingDayOfMonth + 3, `Claim $${spec.cloudMonthlyCreditUsd} Google AI Studio / Cloud Credit`, 'Claim monthly grant so it stacks for 12 months FIFO.');
  }
  if (spec.flowMonthlyCredits > 0) {
    const sweepDay = daysBefore(computeNextBillingReset(state.billingDayOfMonth, now), 3).getDate();
    addMonthly('sweep-flow', sweepDay, 'Spend Expiring Google Flow Credits', `Monthly ${spec.flowMonthlyCredits.toLocaleString()} Flow credits reset in 3 days.`);
  }
  for (const t of computeCreditSummary(state.creditTranches, now).sortedTranches) {
    const left = t.grantedUsd - t.spentUsd;
    const expiresAt = new Date(t.expiresAt);
    if (!t.claimed || left <= 0 || expiresAt <= now) continue;
    // Two weeks ahead, or today for credits that expire sooner than that.
    const remindAt = new Date(Math.max(now.getTime(), daysBefore(expiresAt, 14).getTime()));
    addEvent(`exp-${t.id}`, remindAt, `Expiring Google Cloud Credit ($${left.toFixed(0)})`, `Tranche ${t.grantMonth} expires ${t.expiresAt.slice(0, 10)}.`);
  }
  addMonthly('monthly-review', state.billingDayOfMonth, `PoolDeck Monthly ${spec.shortName} Billing Reset`, 'Review subscription ROI and usage balance.');

  const icsContent = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//PoolDeck//Reset Calendar//EN', ...events, 'END:VCALENDAR', ''].join('\r\n');
  return { icsContent, eventCount: events.length };
}

/** Saves the reminders as a calendar file and returns how many there are. */
export function downloadReminders(state: CalendarState): number {
  const { icsContent, eventCount } = buildPoolDeckIcsCalendar(state);
  downloadTextFile('pooldeck-reminders.ics', icsContent, 'text/calendar;charset=utf-8');
  return eventCount;
}
