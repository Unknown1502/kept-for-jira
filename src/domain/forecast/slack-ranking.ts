import type { DateOnly } from '../shared/dates';

export interface SlackRankable {
  readonly id: string;
  readonly dueDate: DateOnly;
  /**
   * Signed days between the forecast delivery date and the contractual date, exactly as produced by
   * `evaluateCommitment` (`dueDate - forecastDate`): positive = forecast before the promise, zero =
   * on the day, negative = forecast after it. `null` = no forecast could be established.
   */
  readonly slackDays: number | null;
}

/**
 * Orders promises that share work by urgency. Total and deterministic:
 *  1. known negative slack (already forecast late), most negative first;
 *  2. UNKNOWN slack: an unverified promise is never ranked as safe, so it sits above any known
 *     non-negative slack;
 *  3. known slack of zero or more, smallest first;
 * ties broken by contractual date (earlier first), then id. Does not recompute slack.
 */
export function rankBySlack<T>(items: readonly T[], key: (item: T) => SlackRankable): T[] {
  const group = (s: number | null): 0 | 1 | 2 => (s === null ? 1 : s < 0 ? 0 : 2);
  return [...items].sort((left, right) => {
    const a = key(left);
    const b = key(right);
    const ga = group(a.slackDays);
    const gb = group(b.slackDays);
    if (ga !== gb) return ga - gb;
    if (a.slackDays !== null && b.slackDays !== null && a.slackDays !== b.slackDays) {
      return a.slackDays - b.slackDays;
    }
    return a.dueDate.localeCompare(b.dueDate) || a.id.localeCompare(b.id);
  });
}
