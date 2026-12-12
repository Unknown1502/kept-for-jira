import { describe, expect, it } from 'vitest';

import {
  count,
  formatDate,
  formatMoney,
  formatShortDate,
  MINUS,
  monthLabel,
  NBSP,
  relativeDays,
  signedDays,
  slackText,
} from '../../../src/application/presentation/format';
import { dateOnly } from '../../helpers/builders';

const TODAY = dateOnly('2026-12-16');

describe('dates (content rules: "Jan 31, 2027", never split between month and day)', () => {
  it('formats long and short dates with a no-break space after the month', () => {
    expect(NBSP).toBe(' ');
    expect(formatDate(dateOnly('2027-01-31'))).toBe('Jan 31, 2027');
    expect(formatDate(dateOnly('2026-12-01'))).toBe('Dec 1, 2026');
    expect(formatShortDate(dateOnly('2027-02-12'))).toBe('Feb 12');
    // No ISO dates and no leading zero on the day.
    expect(formatDate(dateOnly('2027-03-05'))).not.toMatch(/2027-03|05/);
  });

  it('month labels carry the year only when asked', () => {
    expect(monthLabel(2027, 1, true)).toBe('Jan 2027');
    expect(monthLabel(2027, 12, false)).toBe('Dec');
  });

  it('relative days: today, future and past, singular and plural', () => {
    expect(relativeDays(TODAY, TODAY)).toBe('today');
    expect(relativeDays(dateOnly('2026-12-17'), TODAY)).toBe('in 1 day');
    expect(relativeDays(dateOnly('2027-01-31'), TODAY)).toBe('in 46 days');
    expect(relativeDays(dateOnly('2026-12-15'), TODAY)).toBe('1 day ago');
    expect(relativeDays(dateOnly('2026-12-10'), TODAY)).toBe('6 days ago');
  });
});

describe('signed numbers use U+2212 for negatives', () => {
  it('signs days with + and the real minus sign, never a hyphen', () => {
    expect(MINUS).toBe('−');
    expect(signedDays(16)).toBe('+16 days');
    expect(signedDays(1)).toBe('+1 day');
    expect(signedDays(0)).toBe('0 days');
    expect(signedDays(-12)).toBe('−12 days');
    expect(signedDays(-1)).toBe('−1 day');
    expect(signedDays(-12)).not.toContain('-');
  });
});

describe('money: whole units of the installation currency', () => {
  it('shows whole US dollars and rounds cents half up', () => {
    expect(formatMoney(24_000_000)).toBe('$240,000');
    expect(formatMoney(24_000_000, 'USD')).toBe('$240,000');
    expect(formatMoney(24_000_049, 'USD')).toBe('$240,000');
    expect(formatMoney(24_000_050, 'USD')).toBe('$240,001');
    expect(formatMoney(0, 'USD')).toBe('$0');
  });

  it('respects the currency exponent: JPY has no minor unit, KWD has three', () => {
    // 240,000 yen is stored as 240000 minor units (the yen is its own minor unit).
    expect(formatMoney(240_000, 'JPY')).toBe('¥240,000');
    // 1,000 dinar is stored as 1,000,000 fils.
    expect(formatMoney(1_000_000, 'KWD')).toBe('KWD 1,000');
    expect(formatMoney(24_000_000, 'EUR')).toBe('€240,000');
  });
});

describe('slack wording table', () => {
  const base = {
    dueDate: dateOnly('2027-01-31'),
    today: TODAY,
    riskMarginDays: 7,
  } as const;

  it('on track with room to spare', () => {
    expect(slackText({ ...base, status: 'ON_TRACK', slackDays: 16 })).toEqual({
      figure: '+16 days',
      words: '16 days to spare',
      tone: 'success',
    });
  });

  it('inside the risk margin is neutral and names the margin', () => {
    expect(slackText({ ...base, status: 'WATCH', slackDays: 5 })).toEqual({
      figure: '+5 days',
      words: '5 days to spare, under the 7-day margin',
      tone: 'neutral',
    });
    // The margin is the configured one, not a constant.
    expect(slackText({ ...base, status: 'WATCH', slackDays: 5, riskMarginDays: 10 }).words).toBe(
      '5 days to spare, under the 10-day margin',
    );
    // Exactly at the margin is no longer "under" it.
    expect(slackText({ ...base, status: 'ON_TRACK', slackDays: 7 }).tone).toBe('success');
  });

  it('zero and negative slack', () => {
    expect(slackText({ ...base, status: 'WATCH', slackDays: 0 })).toEqual({
      figure: '0 days',
      words: 'On the promised date',
      tone: 'neutral',
    });
    expect(slackText({ ...base, status: 'AT_RISK', slackDays: -12 })).toEqual({
      figure: '−12 days',
      words: '12 days late',
      tone: 'warning',
    });
    expect(slackText({ ...base, status: 'AT_RISK', slackDays: -1 }).words).toBe('1 day late');
  });

  it('breached counts days past the contract date from today, never negative', () => {
    const past = { ...base, dueDate: dateOnly('2026-12-10') };
    expect(slackText({ ...past, status: 'BREACHED', slackDays: null })).toEqual({
      figure: '6 days past due',
      words: 'Contract date passed, not delivered',
      tone: 'danger',
    });
    expect(
      slackText({ ...past, dueDate: dateOnly('2026-12-15'), status: 'BREACHED', slackDays: -3 })
        .figure,
    ).toBe('1 day past due');
    // A stale BREACHED on a future date never shows a negative count.
    expect(slackText({ ...base, status: 'BREACHED', slackDays: null }).figure).toBe(
      '0 days past due',
    );
  });

  it('unplanned and unknown never show a number, and unknown is never healthy', () => {
    expect(slackText({ ...base, status: 'UNPLANNED', slackDays: null })).toEqual({
      figure: 'No slack',
      words: 'No forecast without linked work',
      tone: 'subtle',
    });
    expect(slackText({ ...base, status: 'UNKNOWN', slackDays: 40 })).toEqual({
      figure: 'No slack',
      words: 'Forecast unavailable',
      tone: 'subtle',
    });
    expect(
      slackText({ ...base, status: 'UNKNOWN', slackDays: null, unknownDetail: 'Jira timed out' })
        .words,
    ).toBe('Forecast unavailable: Jira timed out');
    // Missing slack on an otherwise "healthy" status is treated as unknown, not as zero.
    expect(slackText({ ...base, status: 'ON_TRACK', slackDays: null }).figure).toBe('No slack');
  });

  it('delivered early or late', () => {
    expect(slackText({ ...base, status: 'DELIVERED', slackDays: 61 })).toEqual({
      figure: '+61 days',
      words: 'Delivered 61 days before the date',
      tone: 'success',
    });
    expect(slackText({ ...base, status: 'DELIVERED', slackDays: 0 })).toEqual({
      figure: '0 days',
      words: 'Delivered on the date',
      tone: 'success',
    });
    expect(slackText({ ...base, status: 'DELIVERED', slackDays: -1 })).toEqual({
      figure: '−1 day',
      words: 'Delivered 1 day after the date',
      tone: 'warning',
    });
  });
});

describe('count', () => {
  it('agrees in number', () => {
    expect(count(1, 'commitment')).toBe('1 commitment');
    expect(count(0, 'commitment')).toBe('0 commitments');
    expect(count(2, 'person', 'people')).toBe('2 people');
  });
});
