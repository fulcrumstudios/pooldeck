import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildDemoUltraState, buildFreshState } from '../data/plans';
import { buildPoolDeckIcsCalendar } from './calendarExport';

describe('buildPoolDeckIcsCalendar', () => {
  it('generates valid RFC 5545 VCALENDAR with monthly claim, Flow sweep, and active tranche expiry events', () => {
    const now = new Date('2026-12-10T12:00:00Z');
    const state = buildDemoUltraState(now);
    const { icsContent, eventCount } = buildPoolDeckIcsCalendar(state, now);

    expect(icsContent).toContain('BEGIN:VCALENDAR');
    expect(icsContent).toContain('END:VCALENDAR');
    expect(icsContent).toContain('RRULE:FREQ=MONTHLY;BYMONTHDAY=18');
    expect(icsContent).toContain('Claim $100 Google AI Studio / Cloud Credit');
    expect(icsContent).toContain('Spend Expiring Google Flow Credits');
    expect(icsContent).toContain('Expiring Google Cloud Credit');
    expect(eventCount).toBeGreaterThanOrEqual(4);
  });
});

describe('the dates of the reminders', () => {
  afterEach(() => void vi.unstubAllEnvs());

  /** The first date and the day of the month of every repeating reminder. */
  const repeating = (ics: string) => [...ics.matchAll(/DTSTART;VALUE=DATE:(\d{8})\r\nRRULE:FREQ=MONTHLY;BYMONTHDAY=(\d+)/g)].map(([, first, day]) => ({ first, day: Number(day) }));

  it('start on a day that the repeat rule names, wherever the user lives', () => {
    for (const zone of ['Pacific/Honolulu', 'UTC', 'Asia/Tokyo', 'Pacific/Kiritimati']) {
      vi.stubEnv('TZ', zone);
      for (const billingDay of [1, 15, 26, 31]) {
        // In Pacific/Honolulu (UTC-10), this is still the evening before the first of the month.
        const now = new Date('2027-02-01T06:30:00Z');
        expect(now.getDate()).toBe(zone === 'Pacific/Honolulu' ? 31 : 1);
        const today = now.getFullYear() * 10_000 + (now.getMonth() + 1) * 100 + now.getDate();
        const reminders = repeating(buildPoolDeckIcsCalendar(buildFreshState('ai_ultra_20x', billingDay, true, now), now).icsContent);
        expect(reminders).toHaveLength(3);
        for (const { first, day } of reminders) {
          expect(Number(first.slice(6)), `${zone}, billing day ${billingDay}`).toBe(day);
          expect(Number(first)).toBeGreaterThanOrEqual(today);
        }
      }
    }
  });

  it('warn about credits before they expire, never in the past, and not about spent ones', () => {
    vi.stubEnv('TZ', 'UTC');
    const now = new Date('2026-12-22T12:00:00Z');
    const state = buildFreshState('ai_pro', 15, true, now);
    const grant = { ...state.creditTranches[0], grantMonth: '2026-01', grantedUsd: 10, spentUsd: 0, claimed: true };
    state.creditTranches = [
      { ...grant, id: 'soon', expiresAt: '2026-12-29T00:00:00.000Z' },
      { ...grant, id: 'later', expiresAt: '2027-03-20T00:00:00.000Z' },
      { ...grant, id: 'spent', spentUsd: 10, expiresAt: '2027-03-20T00:00:00.000Z' },
      { ...grant, id: 'gone', expiresAt: '2026-12-01T00:00:00.000Z' },
    ];
    const { icsContent } = buildPoolDeckIcsCalendar(state, now);
    const reminders = [...icsContent.matchAll(/UID:exp-(\w+)@pooldeck\r\n.*\r\nDTSTART;VALUE=DATE:(\d+)/g)].map(([, id, date]) => [id, date]);
    expect(reminders).toEqual([['soon', '20261222'], ['later', '20270306']]);
  });

  it('escapes commas, which would separate values in a calendar file', () => {
    const { icsContent } = buildPoolDeckIcsCalendar(buildFreshState('ai_ultra_20x', 15, true));
    expect(icsContent).toContain('Monthly 25\\,000 Flow credits');
  });
});
