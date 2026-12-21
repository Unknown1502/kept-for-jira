import type { EvaluationStatus } from './forecast.types';

/**
 * Which status transitions are announced to the owner as a Jira comment (ADR 0009, narrowed by
 * ADR 0021). Pure and total.
 *
 *  WORSENED   -> AT_RISK, BREACHED or UNPLANNED, from any other status
 *  RECOVERED  -> ON_TRACK, WATCH or DELIVERED, from AT_RISK, BREACHED or UNPLANNED
 *  (none)     -> everything else, including every change TO Unknown (whatever the reason),
 *                ON_TRACK -> WATCH, UNKNOWN -> anything but a recovery, and a repeated
 *                evaluation with no transition.
 *
 * Unknown is "Kept cannot tell", not news about the promise: the ledger, the Protection Center and
 * the detail page already say so and what to do. A Jira comment for it is unsolicited, and it is
 * usually caused by the very edit the person just made to the issue.
 */
export type NotificationKind = 'WORSENED' | 'RECOVERED';

const WORSENED: readonly EvaluationStatus[] = ['AT_RISK', 'BREACHED', 'UNPLANNED'];
const RECOVERED: readonly EvaluationStatus[] = ['ON_TRACK', 'WATCH', 'DELIVERED'];

export function notificationKind(
  from: EvaluationStatus,
  to: EvaluationStatus,
): NotificationKind | null {
  if (from === to) return null;
  if (WORSENED.includes(to)) return 'WORSENED';
  if (RECOVERED.includes(to) && WORSENED.includes(from)) return 'RECOVERED';
  return null;
}
