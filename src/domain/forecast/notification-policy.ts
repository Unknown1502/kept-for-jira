import type { EvaluationStatus, UnknownReason } from './forecast.types';

/**
 * Which status transitions are announced to the owner (ADR 0009). Pure and total.
 *
 *  WORSENED    -> AT_RISK, BREACHED or UNPLANNED, from any other status
 *  UNVERIFIED  -> UNKNOWN, from a known status, but ONLY when the cause needs a human
 *                 (permission lost, no usable dates, no linked work). Transient Jira trouble
 *                 (fetch failed, rate limited, stale, partial, malformed) never notifies: an
 *                 outage must not page every owner, and the status heals by itself.
 *  RECOVERED   -> ON_TRACK, WATCH or DELIVERED, from AT_RISK, BREACHED or UNPLANNED
 *  (none)      -> everything else, including ON_TRACK -> WATCH, UNKNOWN -> anything and a
 *                 repeated evaluation with no transition.
 */
export type NotificationKind = 'WORSENED' | 'UNVERIFIED' | 'RECOVERED';

const WORSENED: readonly EvaluationStatus[] = ['AT_RISK', 'BREACHED', 'UNPLANNED'];
const RECOVERED: readonly EvaluationStatus[] = ['ON_TRACK', 'WATCH', 'DELIVERED'];
const HUMAN_ACTION_UNKNOWN: readonly UnknownReason[] = [
  'PERMISSION_DENIED',
  'INSUFFICIENT_EVIDENCE',
  'NO_LINKED_WORK',
];

export function notificationKind(
  from: EvaluationStatus,
  to: EvaluationStatus,
  unknownReason: UnknownReason | null,
): NotificationKind | null {
  if (from === to) return null;
  if (WORSENED.includes(to)) return 'WORSENED';
  if (to === 'UNKNOWN') {
    return from !== 'UNKNOWN' &&
      unknownReason !== null &&
      HUMAN_ACTION_UNKNOWN.includes(unknownReason)
      ? 'UNVERIFIED'
      : null;
  }
  if (RECOVERED.includes(to) && WORSENED.includes(from)) return 'RECOVERED';
  return null;
}
