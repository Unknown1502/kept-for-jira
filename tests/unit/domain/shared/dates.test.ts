import { describe, expect, it } from 'vitest';

import {
  addDays,
  compareDateOnly,
  daysBetween,
  isValidTimeZone,
  maxDateOnly,
  parseDateOnly,
  parseInstant,
  toDateOnlyInZone,
} from '../../../../src/domain/shared/dates';
import { dateOnly, instant } from '../../../helpers/builders';

describe('parseDateOnly', () => {
  it('accepts a real calendar date', () => {
    const r = parseDateOnly('2026-02-28');
    expect(r.ok && r.value).toBe('2026-02-28');
  });

  it('accepts a leap day only in a leap year', () => {
    expect(parseDateOnly('2028-02-29').ok).toBe(true);
    expect(parseDateOnly('2026-02-29').ok).toBe(false);
  });

  it.each(['2026-13-01', '2026-00-10', '2026-04-31', '26-04-01', '2026-4-1', '', ' 2026-04-01'])(
    'rejects malformed or impossible date %j',
    (input) => {
      expect(parseDateOnly(input).ok).toBe(false);
    },
  );

  it('rejects a timestamp where a date-only value is required', () => {
    expect(parseDateOnly('2026-04-01T00:00:00Z').ok).toBe(false);
  });
});

describe('date-only arithmetic', () => {
  it('adds days across month and year boundaries', () => {
    expect(addDays(dateOnly('2026-12-30'), 3)).toBe('2027-01-02');
    expect(addDays(dateOnly('2028-02-28'), 1)).toBe('2028-02-29');
    expect(addDays(dateOnly('2026-03-01'), -1)).toBe('2026-02-28');
  });

  it('computes whole-day differences as to minus from', () => {
    expect(daysBetween(dateOnly('2026-01-01'), dateOnly('2026-01-31'))).toBe(30);
    expect(daysBetween(dateOnly('2026-01-31'), dateOnly('2026-01-01'))).toBe(-30);
    expect(daysBetween(dateOnly('2026-05-05'), dateOnly('2026-05-05'))).toBe(0);
  });

  it('is unaffected by daylight-saving transitions (pure calendar arithmetic)', () => {
    // US spring-forward (2026-03-08) and fall-back (2026-11-01) days are still exactly 1 day apart.
    expect(daysBetween(dateOnly('2026-03-07'), dateOnly('2026-03-09'))).toBe(2);
    expect(daysBetween(dateOnly('2026-10-31'), dateOnly('2026-11-02'))).toBe(2);
  });

  it('compares and takes the max', () => {
    expect(compareDateOnly(dateOnly('2026-01-01'), dateOnly('2026-01-02'))).toBe(-1);
    expect(compareDateOnly(dateOnly('2026-01-02'), dateOnly('2026-01-02'))).toBe(0);
    expect(compareDateOnly(dateOnly('2026-02-01'), dateOnly('2026-01-02'))).toBe(1);
    expect(
      maxDateOnly([dateOnly('2026-01-01'), dateOnly('2026-03-01'), dateOnly('2026-02-01')]),
    ).toBe('2026-03-01');
    expect(maxDateOnly([])).toBeNull();
  });
});

describe('parseInstant', () => {
  it('normalises Z, +hh:mm and Jira-style +hhmm offsets to a UTC instant', () => {
    expect(parseInstant('2026-12-01T10:15:30Z')).toEqual({
      ok: true,
      value: '2026-12-01T10:15:30.000Z',
    });
    expect(parseInstant('2026-12-01T10:15:30.123+02:00')).toEqual({
      ok: true,
      value: '2026-12-01T08:15:30.123Z',
    });
    // Jira REST returns offsets without a colon.
    expect(parseInstant('2026-12-01T10:15:30.123+0530')).toEqual({
      ok: true,
      value: '2026-12-01T04:45:30.123Z',
    });
  });

  it.each(['2026-12-01', '2026-12-01T10:15:30', 'not a date', '', '2026-13-01T00:00:00Z'])(
    'rejects %j (no offset, date-only, or invalid)',
    (input) => {
      expect(parseInstant(input).ok).toBe(false);
    },
  );
});

describe('time zone policy: date-only values are derived in the install time zone', () => {
  it('validates IANA zone names', () => {
    expect(isValidTimeZone('UTC')).toBe(true);
    expect(isValidTimeZone('America/New_York')).toBe(true);
    expect(isValidTimeZone('Mars/Olympus_Mons')).toBe(false);
    expect(isValidTimeZone('')).toBe(false);
  });

  it('maps the same instant to different calendar days depending on the zone', () => {
    const i = instant('2026-06-15T23:30:00Z');
    expect(toDateOnlyInZone(i, 'UTC')).toEqual({ ok: true, value: '2026-06-15' });
    expect(toDateOnlyInZone(i, 'Asia/Kolkata')).toEqual({ ok: true, value: '2026-06-16' }); // +05:30
    expect(toDateOnlyInZone(i, 'Pacific/Auckland')).toEqual({ ok: true, value: '2026-06-16' }); // +12
    expect(toDateOnlyInZone(i, 'America/Los_Angeles')).toEqual({ ok: true, value: '2026-06-15' });
  });

  it('handles the US spring-forward boundary (2026-03-08, 02:00 local jumps to 03:00)', () => {
    // 04:59:59Z is still EST (UTC-5): 23:59:59 on 03-07. 05:00:00Z is 00:00 on 03-08 EST.
    expect(toDateOnlyInZone(instant('2026-03-08T04:59:59Z'), 'America/New_York')).toEqual({
      ok: true,
      value: '2026-03-07',
    });
    expect(toDateOnlyInZone(instant('2026-03-08T05:00:00Z'), 'America/New_York')).toEqual({
      ok: true,
      value: '2026-03-08',
    });
    // After the jump the offset is UTC-4, so 03:59:59Z on 03-09 is still 23:59:59 on 03-08.
    expect(toDateOnlyInZone(instant('2026-03-09T03:59:59Z'), 'America/New_York')).toEqual({
      ok: true,
      value: '2026-03-08',
    });
    expect(toDateOnlyInZone(instant('2026-03-09T04:00:00Z'), 'America/New_York')).toEqual({
      ok: true,
      value: '2026-03-09',
    });
  });

  it('handles the US fall-back boundary (2026-11-01, 02:00 local repeats 01:00)', () => {
    // Before fall-back offset is UTC-4: 03:59:59Z on 11-01 is 23:59:59 on 10-31.
    expect(toDateOnlyInZone(instant('2026-11-01T03:59:59Z'), 'America/New_York')).toEqual({
      ok: true,
      value: '2026-10-31',
    });
    expect(toDateOnlyInZone(instant('2026-11-01T04:00:00Z'), 'America/New_York')).toEqual({
      ok: true,
      value: '2026-11-01',
    });
    // After fall-back offset is UTC-5: 04:59:59Z on 11-02 is 23:59:59 on 11-01.
    expect(toDateOnlyInZone(instant('2026-11-02T04:59:59Z'), 'America/New_York')).toEqual({
      ok: true,
      value: '2026-11-01',
    });
    expect(toDateOnlyInZone(instant('2026-11-02T05:00:00Z'), 'America/New_York')).toEqual({
      ok: true,
      value: '2026-11-02',
    });
  });

  it('rejects an unknown zone instead of silently falling back to UTC', () => {
    expect(toDateOnlyInZone(instant('2026-06-15T12:00:00Z'), 'Not/AZone').ok).toBe(false);
  });
});
