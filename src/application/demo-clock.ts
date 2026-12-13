import { parseDateOnly } from '../domain/shared/dates';
import type { DateOnly } from '../domain/shared/dates';
import { err, ok } from '../domain/shared/result';
import type { Result } from '../domain/shared/result';
import { validationError } from '../domain/shared/domain-error';
import type { Deps } from './ports';
import { formatDate } from './presentation/format';

/**
 * The labelled demo clock (ADR 0011). One stored setting, a calendar date, that only SYNTHETIC
 * commitments are evaluated against. It never changes the real clock:
 *  - every event timestamp (audit `at`, evaluation `computedAt`, link `createdAt`, decisions) is
 *    always the real instant from `deps.clock.now()`;
 *  - a genuine commitment is always evaluated against the real calendar day;
 *  - a synthetic commitment is evaluated "as of" the demo date while the clock is set.
 * Empty or missing setting = off. An unreadable value fails closed to off (real time).
 */
export const DEMO_CLOCK_KEY = 'demo_clock_date';
/** The date the Northwind Analytics oracle is written for (research PDF, demo script). */
export const DEMO_REFERENCE_DATE = '2026-12-16';
export const DEMO_CLOCK_LABEL = 'DEMO CLOCK — SYNTHETIC DATA ONLY';

const EARLIEST = '2000-01-01';
const LATEST = '2100-12-31';

/** Validates an administrator's choice of demo date. `''` and `null` mean "turn the clock off". */
export function parseDemoDate(value: unknown): Result<DateOnly | null> {
  if (value === null || value === '') return ok(null);
  if (typeof value !== 'string') {
    return err(
      validationError('demoClockDate', 'Use a date such as 2026-12-16, or leave it blank.'),
    );
  }
  const parsed = parseDateOnly(value.trim());
  if (!parsed.ok || parsed.value < EARLIEST || parsed.value > LATEST) {
    return err(
      validationError('demoClockDate', 'Use a real date between 2000-01-01 and 2100-12-31.'),
    );
  }
  return ok(parsed.value);
}

/** The active demo date, or null when the clock is off (or the stored value is unusable). */
export async function readDemoClock(deps: Deps): Promise<DateOnly | null> {
  const raw = await deps.settings.get(DEMO_CLOCK_KEY);
  if (raw === null || raw === '') return null;
  const parsed = parseDemoDate(raw);
  if (!parsed.ok) {
    deps.logger.warn('demo_clock.unreadable', {});
    return null;
  }
  return parsed.value;
}

/** True when this record is evaluated on the demo clock. Genuine records never are. */
export function onDemoClock(commitment: { readonly isSynthetic: boolean }, demo: DateOnly | null) {
  return commitment.isSynthetic && demo !== null;
}

/** The calendar day a commitment is evaluated against: the demo date for synthetic records only. */
export function evaluationDay(
  deps: Deps,
  commitment: { readonly isSynthetic: boolean },
  demo: DateOnly | null,
): DateOnly {
  return onDemoClock(commitment, demo) ? (demo as DateOnly) : deps.clock.today();
}

/**
 * Suffix for an "evaluated on <real date>" label. The real date always comes first; the demo date
 * is named separately, so a synthetic "as of" date is never presented as when something happened.
 */
export function demoSuffix(realDay: DateOnly, demo: DateOnly | null, applies: boolean): string {
  if (!applies || demo === null) return '';
  return realDay === demo ? ' · demo clock' : ` · as of ${formatDate(demo)} on the demo clock`;
}
