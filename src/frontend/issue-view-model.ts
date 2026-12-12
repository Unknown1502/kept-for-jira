/**
 * Pure presentation helpers for the Jira issue panel. No business rules live here: slack, status
 * and ranking arrive from the server (which uses the one forecast engine); these functions only
 * turn them into words, so "unknown" can never read as "fine".
 */

/** Signed slack as a sentence. Positive = early, zero = on the day, negative = late. */
export function slackLabel(slackDays: number | null): string {
  if (slackDays === null) return 'Unknown (no forecast)';
  if (slackDays === 0) return 'On the contractual date (0 days to spare)';
  const n = Math.abs(slackDays);
  const unit = n === 1 ? 'day' : 'days';
  return slackDays < 0 ? `${String(n)} ${unit} late` : `${String(n)} ${unit} to spare`;
}

export function delayLabel(days: number): string {
  return `+${String(days)} ${days === 1 ? 'day' : 'days'}`;
}

export const SIMULATION_BANNER = 'SIMULATION — NOT SAVED';

/** "On track → At risk" or "No status change". Both ends are always named. */
export function statusChangeLabel(
  before: string,
  after: string,
  name: (s: string) => string,
): string {
  return before === after
    ? `No status change (${name(after)})`
    : `${name(before)} → ${name(after)}`;
}

/** Slack change in words: "3 days less room", "no change", "unknown". */
export function slackChangeLabel(change: number | null): string {
  if (change === null) return 'Slack change unknown';
  if (change === 0) return 'No change in slack';
  const n = Math.abs(change);
  return `${String(n)} ${n === 1 ? 'day' : 'days'} ${change < 0 ? 'less' : 'more'} room`;
}

export const MAX_SLIDER_DAYS = 90;

/** The slider gives integers; clamp defensively so a bad event can never produce an invalid request. */
export function clampDelay(value: unknown): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : 0;
  return Math.min(Math.max(n, 0), MAX_SLIDER_DAYS);
}

export type HostIssueBanner =
  { readonly kind: 'none' } | { readonly kind: 'warning'; readonly message: string };

export function hostIssueBanner(state: {
  state: string;
  reason: string | null;
  childrenTruncated: boolean;
}): HostIssueBanner {
  if (state.state === 'UNAVAILABLE') {
    return {
      kind: 'warning',
      message:
        'Jira data for this issue could not be read, so the statuses below are Unknown rather than healthy. ' +
        (state.reason === null ? '' : `Reason: ${state.reason.toLowerCase().replace(/_/g, ' ')}.`),
    };
  }
  if (state.childrenTruncated) {
    return {
      kind: 'warning',
      message:
        'This issue has more open child issues than Kept reads at once; forecasts use the dates it could read.',
    };
  }
  return { kind: 'none' };
}
