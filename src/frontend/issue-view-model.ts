/**
 * Pure presentation helpers for the Jira issue panel. No business rules live here: slack, status
 * and ranking arrive from the server (which uses the one forecast engine); these functions only
 * turn them into words, so "unknown" can never read as "fine".
 */
import type { SimulationResult } from '../application/issue-context';
import { formatDate } from '../application/presentation/format';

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

// ---------------------------------------------------------------------------------------------
// Five rows, then "Show more"
// ---------------------------------------------------------------------------------------------

/** The panel is a narrow surface: the five least-slack promises first, the rest on request. */
export const ISSUE_ROW_LIMIT = 5;
export const SHOW_MORE = 'Show more';
export const SHOW_LESS = 'Show fewer';

export function visibleRows<T>(
  rows: readonly T[],
  expanded: boolean,
  limit = ISSUE_ROW_LIMIT,
): readonly T[] {
  return expanded ? rows : rows.slice(0, limit);
}

export function hiddenCount(total: number, expanded: boolean, limit = ISSUE_ROW_LIMIT): number {
  return expanded ? 0 : Math.max(0, total - limit);
}

export function moreHint(hidden: number): string {
  return hidden === 1
    ? '1 more customer promise is hidden.'
    : `${String(hidden)} more customer promises are hidden.`;
}

export function panelHeading(count: number, issueKey: string): string {
  if (count === 0) return `No open customer commitment depends on ${issueKey}`;
  return count === 1
    ? `1 customer commitment depends on ${issueKey}`
    : `${String(count)} customer commitments depend on ${issueKey}`;
}

/** Date label for a nullable forecast or delivery date. */
export function dateLabel(date: string | null, none = 'No forecast'): string {
  return date === null ? none : formatDate(date as Parameters<typeof formatDate>[0]);
}

// ---------------------------------------------------------------------------------------------
// What-if result as text (read out by a polite live region)
// ---------------------------------------------------------------------------------------------

/**
 * The whole what-if result as plain sentences. It starts with "Simulation, not saved." so a
 * screen-reader user hears that nothing changed before hearing any numbers. ARR is deliberately
 * never part of it: a live region is read to everyone in the room, and the visible table already
 * carries ARR for the editors who may see it.
 */
export function simulationAnnouncement(r: SimulationResult): string {
  const parts = ['Simulation, not saved.', `Delay ${delayLabel(r.delayDays)} on ${r.issueKey}.`];
  parts.push(
    r.currentDeliveryDate === null || r.hypotheticalDeliveryDate === null
      ? `The delivery date of ${r.issueKey} is not known, so no date can be moved.`
      : `Delivery moves from ${formatDate(r.currentDeliveryDate)} to ${formatDate(r.hypotheticalDeliveryDate)}.`,
  );
  const n = r.commitments.length;
  if (n === 0) {
    parts.push(`No customer commitment depends on ${r.issueKey}.`);
    return parts.join(' ');
  }
  parts.push(
    r.worsenedCount === 0
      ? 'No commitment gets worse.'
      : `${String(r.worsenedCount)} of ${String(n)} ${n === 1 ? 'commitment' : 'commitments'} gets worse.`,
  );
  for (const c of r.commitments) parts.push(c.summary);
  return parts.join(' ');
}

// ---------------------------------------------------------------------------------------------
// Opening a commitment in the Kept page from the panel
// ---------------------------------------------------------------------------------------------

/** The `jira:globalPage` module key in manifest.yml; a test keeps the two in step. */
export const LEDGER_MODULE_KEY = 'kept-ledger-page';

/** Bridge navigation target for one commitment on the Kept page (path semantics: see ADR 0012). */
export function openCommitmentTarget(id: string): {
  readonly target: 'module';
  readonly moduleKey: string;
  readonly path: string;
} {
  return { target: 'module', moduleKey: LEDGER_MODULE_KEY, path: `/commitments/${id}` };
}

export const OPEN_FAILED =
  'Kept could not open the commitment from here. Open the Kept page from the Apps menu.';

/** The next action in plain words (the server sends a code, not text). */
export function nextActionText(action: string): string {
  const map: Readonly<Record<string, string>> = {
    NONE: 'Nothing needed',
    MONITOR: 'Keep an eye on it',
    REVIEW_PLAN_OR_RENEGOTIATE: 'Review the plan or renegotiate the date',
    LINK_WORK_OR_RENEGOTIATE: 'Link delivery work or renegotiate',
    RESOLVE_BREACH: 'Resolve the breach with the customer',
    REQUEST_CUSTOMER_ACCEPTANCE: 'Request customer acceptance',
    RESTORE_JIRA_ACCESS_OR_LINK: 'Restore Jira access or fix the link',
    ADD_DATES_TO_LINKED_WORK: 'Add dates to the linked work',
  };
  return map[action] ?? 'Review';
}

/** A partial or missing read is said out loud: it is never a confirmed healthy status. */
export function evidenceNote(evidence: 'COMPLETE' | 'PARTIAL' | 'UNAVAILABLE'): string | null {
  if (evidence === 'COMPLETE') return null;
  return evidence === 'PARTIAL'
    ? 'Some linked work could not be read. This is not a confirmed healthy status.'
    : 'Linked work could not be read. This is not a confirmed healthy status.';
}
