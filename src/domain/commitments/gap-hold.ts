import type { DeliveryFacts } from '../forecast/forecast.types';
import type { IsoInstant } from '../shared/dates';

/**
 * Has the work been delivered AGAIN since the customer reported a gap? (ADR 0022)
 *
 * After a gap report the commitment waits. An unchanged Jira Done is the delivery the customer
 * already rejected, so it proves nothing. The only evidence Kept accepts on its own is a primary
 * issue whose resolution moment is strictly later than the report: Jira clears the resolution when
 * work is reopened and stamps a new one when it is completed again. Everything else is false:
 *  - no resolution instant (Jira did not say; the calendar day is not enough to order two events);
 *  - an open or unreadable primary issue, or no primary issue at all;
 *  - Jira unavailable: an outage is not a delivery.
 * Pure: the caller supplies the facts it has just read and the instant of the gap report.
 */
export function isRedeliveryAfter(gapReportedAt: IsoInstant, facts: DeliveryFacts): boolean {
  if (facts.outcome !== 'AVAILABLE') return false;
  const gapMs = Date.parse(gapReportedAt);
  if (Number.isNaN(gapMs)) return false;

  const primaries = facts.issues.filter((issue) => issue.role === 'PRIMARY');
  if (primaries.length === 0) return false;

  let resolvedAfterGap = false;
  for (const issue of primaries) {
    if (issue.availability !== 'OK' || !issue.isDone) return false;
    if (issue.resolvedAt !== null && issue.resolvedAt !== undefined) {
      if (Date.parse(issue.resolvedAt) > gapMs) resolvedAfterGap = true;
    }
  }
  return resolvedAfterGap;
}
