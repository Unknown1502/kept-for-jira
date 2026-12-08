import { validationError } from './domain-error';
import { err, ok } from './result';
import type { Result } from './result';

/**
 * TIME POLICY (see docs/FORECAST_MODEL.md):
 *  - Contractual dates, Jira due dates and release dates are *date-only* values (no time, no zone).
 *  - Event timestamps are UTC instants.
 *  - An instant becomes a date-only value only through `toDateOnlyInZone`, using the installation's
 *    configured IANA time zone. "Today" is derived the same way, once, by the caller.
 *  - All arithmetic on date-only values is pure calendar arithmetic (via epoch days), so it is immune
 *    to daylight-saving transitions.
 */

declare const dateOnlyBrand: unique symbol;
declare const instantBrand: unique symbol;

/** `YYYY-MM-DD`, a real calendar date. */
export type DateOnly = string & { readonly [dateOnlyBrand]: true };
/** Normalised UTC instant, `YYYY-MM-DDTHH:mm:ss.sssZ`. */
export type IsoInstant = string & { readonly [instantBrand]: true };

const MS_PER_DAY = 86_400_000;
const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const INSTANT_RE =
  /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:?\d{2})$/;

function asDateOnly(value: string): DateOnly {
  return value as DateOnly;
}

function asInstant(value: string): IsoInstant {
  return value as IsoInstant;
}

export function parseDateOnly(input: string): Result<DateOnly> {
  const match = DATE_ONLY_RE.exec(input);
  if (!match) {
    return err(validationError('date', 'Expected a date in YYYY-MM-DD format.'));
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1000) {
    return err(validationError('date', 'Year is out of the supported range.'));
  }
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return err(validationError('date', 'Not a real calendar date.'));
  }
  return ok(asDateOnly(input));
}

function toEpochDay(date: DateOnly): number {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return Date.UTC(y, m - 1, d) / MS_PER_DAY;
}

function fromEpochDay(epochDay: number): DateOnly {
  return asDateOnly(new Date(epochDay * MS_PER_DAY).toISOString().slice(0, 10));
}

/** Pure calendar arithmetic. `days` must be an integer: anything else is a programmer error. */
export function addDays(date: DateOnly, days: number): DateOnly {
  if (!Number.isInteger(days)) {
    throw new RangeError('addDays requires an integer number of days.');
  }
  return fromEpochDay(toEpochDay(date) + days);
}

/** Whole days from `from` to `to` (positive when `to` is later). */
export function daysBetween(from: DateOnly, to: DateOnly): number {
  return toEpochDay(to) - toEpochDay(from);
}

export function compareDateOnly(a: DateOnly, b: DateOnly): -1 | 0 | 1 {
  if (a === b) return 0;
  return a < b ? -1 : 1; // ISO dates sort lexicographically
}

export function maxDateOnly(dates: readonly DateOnly[]): DateOnly | null {
  let best: DateOnly | null = null;
  for (const d of dates) {
    if (best === null || compareDateOnly(d, best) === 1) best = d;
  }
  return best;
}

/**
 * Parses an ISO-8601 instant that carries an explicit offset. Accepts the `+0530` form Jira's REST
 * API emits as well as `+05:30` and `Z`. Instants without an offset are rejected: guessing a zone
 * is exactly how deadlines move by a day.
 */
export function parseInstant(input: string): Result<IsoInstant> {
  const match = INSTANT_RE.exec(input);
  if (!match) {
    return err(
      validationError('instant', 'Expected an ISO-8601 timestamp with an explicit offset.'),
    );
  }
  const [, datePart, hh, mm, ss, fraction, rawOffset] = match as unknown as [
    string,
    string,
    string,
    string,
    string,
    string | undefined,
    string,
  ];
  if (!parseDateOnly(datePart).ok || Number(hh) > 23 || Number(mm) > 59 || Number(ss) > 59) {
    return err(validationError('instant', 'Not a real timestamp.'));
  }
  let offset = rawOffset;
  if (offset !== 'Z') {
    const digits = offset.slice(1).replace(':', '');
    if (Number(digits.slice(0, 2)) > 23 || Number(digits.slice(2)) > 59) {
      return err(validationError('instant', 'Offset is out of range.'));
    }
    offset = `${offset.slice(0, 1)}${digits.slice(0, 2)}:${digits.slice(2)}`;
  }
  const millis = (fraction ?? '').padEnd(3, '0').slice(0, 3) || '000';
  const ms = Date.parse(`${datePart}T${hh}:${mm}:${ss}.${millis}${offset}`);
  if (Number.isNaN(ms)) {
    return err(validationError('instant', 'Not a real timestamp.'));
  }
  return ok(asInstant(new Date(ms).toISOString()));
}

export function isValidTimeZone(timeZone: string): boolean {
  if (timeZone.length === 0) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
}

/** The calendar day an instant falls on in `timeZone`. Never falls back to UTC silently. */
export function toDateOnlyInZone(instant: IsoInstant, timeZone: string): Result<DateOnly> {
  if (!isValidTimeZone(timeZone)) {
    return err(validationError('timeZone', 'Unknown IANA time zone.'));
  }
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(instant));
  const pick = (type: string): string => parts.find((p) => p.type === type)?.value ?? '';
  return parseDateOnly(`${pick('year')}-${pick('month')}-${pick('day')}`);
}
