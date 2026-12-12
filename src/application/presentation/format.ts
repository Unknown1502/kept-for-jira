import type { EvaluationStatus } from '../../domain/forecast/forecast.types';
import { daysBetween } from '../../domain/shared/dates';
import type { DateOnly } from '../../domain/shared/dates';
import { currencyExponent } from '../../domain/shared/money';

/**
 * Kept's content rules from the System and handoff board, as code so every surface says the
 * same thing: dates as "Jan 31, 2027" with a no-break space between month and day, negative
 * numbers with the minus sign (U+2212), whole US dollars, and one slack vocabulary.
 */
export const NBSP = ' ';
export const MINUS = '−';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function parts(date: DateOnly): { y: number; m: number; d: number } {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return { y, m, d };
}

/** "Jan 31, 2027" (month and day joined by a no-break space so a date never splits). */
export function formatDate(date: DateOnly): string {
  const { y, m, d } = parts(date);
  return `${MONTHS[m - 1] ?? '?'}${NBSP}${String(d)}, ${String(y)}`;
}

/** "Jan 31", for places where space is short. */
export function formatShortDate(date: DateOnly): string {
  const { m, d } = parts(date);
  return `${MONTHS[m - 1] ?? '?'}${NBSP}${String(d)}`;
}

export function monthLabel(year: number, month: number, withYear: boolean): string {
  const name = MONTHS[month - 1] ?? '?';
  return withYear ? `${name} ${String(year)}` : name;
}

function plural(n: number, unit: string): string {
  return `${String(n)} ${unit}${n === 1 ? '' : 's'}`;
}

/** "+16 days", "−12 days" (U+2212), "0 days". */
export function signedDays(n: number): string {
  if (n === 0) return '0 days';
  return n > 0 ? `+${plural(n, 'day')}` : `${MINUS}${plural(-n, 'day')}`;
}

/** "in 46 days", "6 days ago", "today". */
export function relativeDays(date: DateOnly, today: DateOnly): string {
  const n = daysBetween(today, date);
  if (n === 0) return 'today';
  return n > 0 ? `in ${plural(n, 'day')}` : `${plural(-n, 'day')} ago`;
}

/**
 * Whole units of the installation currency ("$240,000"). Minor units are scaled by the currency's
 * own exponent (JPY 0, USD 2, KWD 3), never by a fixed 100.
 */
export function formatMoney(minorUnits: number, currency = 'USD'): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency,
    maximumFractionDigits: 0,
    minimumFractionDigits: 0,
  }).format(Math.round(minorUnits / 10 ** currencyExponent(currency)));
}

export type Tone = 'success' | 'warning' | 'danger' | 'neutral' | 'subtle';

export interface SlackText {
  /** The figure: "+16 days", "−12 days", "6 days past due", "No slack". */
  readonly figure: string;
  /** The same fact in words: "16 days to spare", "12 days late". */
  readonly words: string;
  readonly tone: Tone;
}

/**
 * The slack wording table from the handoff board. Slack = contract date − forecast date, whole
 * days, from the engine; this function only words it.
 */
export function slackText(input: {
  readonly status: EvaluationStatus;
  readonly slackDays: number | null;
  readonly dueDate: DateOnly;
  readonly today: DateOnly;
  readonly riskMarginDays: number;
  readonly unknownDetail?: string | null;
}): SlackText {
  const { status, slackDays } = input;
  if (status === 'BREACHED') {
    const late = Math.max(0, daysBetween(input.dueDate, input.today));
    return {
      figure: `${plural(late, 'day')} past due`,
      words: 'Contract date passed, not delivered',
      tone: 'danger',
    };
  }
  if (status === 'UNPLANNED') {
    return { figure: 'No slack', words: 'No forecast without linked work', tone: 'subtle' };
  }
  if (status === 'UNKNOWN' || slackDays === null) {
    const reason =
      input.unknownDetail === null || input.unknownDetail === undefined
        ? ''
        : `: ${input.unknownDetail}`;
    return { figure: 'No slack', words: `Forecast unavailable${reason}`, tone: 'subtle' };
  }
  if (status === 'DELIVERED') {
    if (slackDays === 0)
      return { figure: '0 days', words: 'Delivered on the date', tone: 'success' };
    return slackDays > 0
      ? {
          figure: signedDays(slackDays),
          words: `Delivered ${plural(slackDays, 'day')} before the date`,
          tone: 'success',
        }
      : {
          figure: signedDays(slackDays),
          words: `Delivered ${plural(-slackDays, 'day')} after the date`,
          tone: 'warning',
        };
  }
  if (slackDays < 0) {
    return {
      figure: signedDays(slackDays),
      words: `${plural(-slackDays, 'day')} late`,
      tone: 'warning',
    };
  }
  if (slackDays === 0) {
    return { figure: '0 days', words: 'On the promised date', tone: 'neutral' };
  }
  if (slackDays < input.riskMarginDays) {
    return {
      figure: signedDays(slackDays),
      words: `${plural(slackDays, 'day')} to spare, under the ${String(input.riskMarginDays)}-day margin`,
      tone: 'neutral',
    };
  }
  return {
    figure: signedDays(slackDays),
    words: `${plural(slackDays, 'day')} to spare`,
    tone: 'success',
  };
}

/** Plural helper exported for sentences ("2 active customer commitments"). */
export function count(n: number, singular: string, pluralWord = `${singular}s`): string {
  return `${String(n)} ${n === 1 ? singular : pluralWord}`;
}
