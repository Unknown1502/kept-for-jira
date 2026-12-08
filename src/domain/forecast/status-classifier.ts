import { addDays, compareDateOnly, daysBetween } from '../shared/dates';
import type { DateOnly } from '../shared/dates';
import type { EvaluationStatus, UnknownReason } from './forecast.types';

export interface ClassifierInput {
  readonly dueDate: DateOnly;
  readonly graceDays: number;
  readonly today: DateOnly;
  /** At least one PRIMARY link exists (delivery work is planned). */
  readonly hasPrimaryLinks: boolean;
  /** Every primary link is done. */
  readonly delivered: boolean;
  /** Conservative forecast for the open work, or null when none could be produced. */
  readonly forecastDate: DateOnly | null;
  readonly riskMarginDays: number;
  readonly unplannedWindowDays: number;
}

export interface Classification {
  readonly status: EvaluationStatus;
  readonly unknownReason: UnknownReason | null;
}

const known = (status: EvaluationStatus): Classification => ({ status, unknownReason: null });
const unknown = (reason: UnknownReason): Classification => ({
  status: 'UNKNOWN',
  unknownReason: reason,
});

/**
 * The single status ladder. Order is the product's risk semantics, highest priority first:
 *
 *  1. DELIVERED   - every primary issue is done (lifecycle stays pending customer acceptance).
 *  2. BREACHED    - today is strictly after due date + grace and the work is not delivered.
 *  3. no work     - UNPLANNED when due within the window; otherwise UNKNOWN (never green).
 *  4. no forecast - UNKNOWN: there is nothing to base a verdict on.
 *  5. AT_RISK     - forecast lands after the due date (slack < 0).
 *  6. WATCH       - slack below the risk margin.
 *  7. ON_TRACK    - slack at or above the margin.
 *
 * Deviation from the brief, recorded in ADR 0003: BREACHED outranks UNPLANNED, so an overdue promise
 * that never had work linked is reported as the breach it is and counts toward ARR exposure.
 * UNKNOWN is returned wherever evidence is missing; ON_TRACK requires a real forecast.
 */
export function classifyStatus(input: ClassifierInput): Classification {
  if (input.delivered) return known('DELIVERED');

  const lastSafeDay = addDays(input.dueDate, input.graceDays);
  if (compareDateOnly(input.today, lastSafeDay) === 1) return known('BREACHED');

  if (!input.hasPrimaryLinks) {
    const daysUntilDue = daysBetween(input.today, input.dueDate);
    return daysUntilDue <= input.unplannedWindowDays
      ? known('UNPLANNED')
      : unknown('NO_LINKED_WORK');
  }

  if (input.forecastDate === null) return unknown('INSUFFICIENT_EVIDENCE');

  const slackDays = daysBetween(input.forecastDate, input.dueDate);
  if (slackDays < 0) return known('AT_RISK');
  if (slackDays < input.riskMarginDays) return known('WATCH');
  return known('ON_TRACK');
}
