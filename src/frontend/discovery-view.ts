import type { CandidateStatus, DiscoveryCandidate, DiscoveryInbox } from '../application/discovery';
import type { DiscoveryRules } from '../application/discovery-rules';
import { formatDate } from '../application/presentation/format';
import { parseDateOnly } from '../domain/shared/dates';
import { EMPTY_FORM } from './view-model';
import type { CommitmentFormState } from './view-model';

/** What the Discovery screen says and offers. Words and choices only; the server decides. */

export type CandidateFilter = 'OPEN' | 'TRACKED' | 'DECIDED' | 'ALL';

export const FILTERS: readonly { readonly value: CandidateFilter; readonly label: string }[] = [
  { value: 'OPEN', label: 'To review' },
  { value: 'TRACKED', label: 'Tracked' },
  { value: 'DECIDED', label: 'Rejected or dismissed' },
  { value: 'ALL', label: 'All' },
];

const IN_FILTER: Record<CandidateFilter, readonly CandidateStatus[]> = {
  OPEN: ['NEW', 'NEEDS_REVIEW', 'APPROVING'],
  TRACKED: ['APPROVED', 'ALREADY_TRACKED'],
  DECIDED: ['REJECTED', 'DISMISSED'],
  ALL: ['NEW', 'NEEDS_REVIEW', 'APPROVING', 'APPROVED', 'ALREADY_TRACKED', 'REJECTED', 'DISMISSED'],
};

export function filterCandidates(
  list: readonly DiscoveryCandidate[],
  filter: CandidateFilter,
): DiscoveryCandidate[] {
  return list.filter((c) => IN_FILTER[filter].includes(c.status));
}

export function filterCount(list: readonly DiscoveryCandidate[], filter: CandidateFilter): number {
  return filterCandidates(list, filter).length;
}

export interface StatusText {
  readonly text: string;
  readonly appearance: 'info' | 'warning' | 'success' | 'neutral';
}

export function statusText(status: CandidateStatus): StatusText {
  switch (status) {
    case 'NEW':
      return { text: 'Ready to review', appearance: 'info' };
    case 'NEEDS_REVIEW':
      return { text: 'Needs details', appearance: 'warning' };
    case 'APPROVING':
      return { text: 'Being approved', appearance: 'neutral' };
    case 'APPROVED':
      return { text: 'Approved', appearance: 'success' };
    case 'ALREADY_TRACKED':
      return { text: 'Already tracked', appearance: 'success' };
    case 'REJECTED':
      return { text: 'Rejected', appearance: 'neutral' };
    case 'DISMISSED':
      return { text: 'Dismissed', appearance: 'neutral' };
  }
}

/** What Jira does not say, in words. Kept never fills these in. */
export function missingText(c: DiscoveryCandidate): string | null {
  const parts: string[] = [];
  if (c.missing.includes('CUSTOMER')) parts.push('customer');
  if (c.missing.includes('CONTRACT_DATE')) {
    parts.push(c.contractDateUnreadable ? 'a readable contract date' : 'contract date');
  }
  if (parts.length === 0) return null;
  return `Jira has no ${parts.join(' or ')}: you enter ${parts.length === 1 ? 'it' : 'them'} when approving.`;
}

export const canApprove = (c: DiscoveryCandidate): boolean =>
  c.status === 'NEW' ||
  c.status === 'NEEDS_REVIEW' ||
  c.status === 'REJECTED' ||
  c.status === 'DISMISSED';

export const canDecline = (c: DiscoveryCandidate): boolean =>
  c.status === 'NEW' || c.status === 'NEEDS_REVIEW';

export const canReopen = (c: DiscoveryCandidate): boolean =>
  c.status === 'REJECTED' || c.status === 'DISMISSED';

/**
 * The commitment form, pre-filled only from what Jira holds in the mapped fields. The Jira due date
 * is never copied into the contract date, and nothing is guessed: a blank stays blank.
 */
export function prefillForm(c: DiscoveryCandidate): CommitmentFormState {
  return {
    ...EMPTY_FORM,
    customerName: c.customerReference ?? '',
    title: c.summary.slice(0, 200),
    dueDate: c.contractDate ?? '',
  };
}

/** A date-only string as the screen words it; anything unreadable is shown as Jira sent it. */
export function dateText(value: string | null): string | null {
  if (value === null) return null;
  const parsed = parseDateOnly(value.slice(0, 10));
  return parsed.ok ? formatDate(parsed.value) : value;
}

export const REJECT_REASON_MIN = 5;

export function rejectProblem(reason: string): string | null {
  const t = reason.trim();
  if (t.length < REJECT_REASON_MIN) return 'Say why this is not a customer commitment.';
  if (t.length > 500) return 'Use at most 500 characters.';
  return null;
}

export function inboxSummary(inbox: DiscoveryInbox): string {
  const open = filterCount(inbox.candidates, 'OPEN');
  const shown = inbox.candidates.length;
  const lead = `${String(open)} to review of ${String(shown)} matching Jira ${shown === 1 ? 'issue' : 'issues'}`;
  return inbox.more ? `${lead}. Jira has more; the most recently updated are shown.` : `${lead}.`;
}

// ---------------------------------------------------------------------------------------------
// Settings: the discovery rules form
// ---------------------------------------------------------------------------------------------

export interface RulesForm {
  readonly enabled: boolean;
  readonly label: string;
  readonly projectKeys: string;
  readonly issueTypes: string;
  readonly contractDateField: string;
  readonly customerField: string;
  readonly jql: string;
}

export function rulesForm(rules: DiscoveryRules | null): RulesForm {
  return {
    enabled: rules?.enabled ?? false,
    label: rules?.label ?? '',
    projectKeys: rules?.projectKeys.join(', ') ?? '',
    issueTypes: rules?.issueTypes.join(', ') ?? '',
    contractDateField: rules?.contractDateField ?? '',
    customerField: rules?.customerField ?? '',
    jql: rules?.jql ?? '',
  };
}

const items = (text: string): string[] =>
  text
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s !== '');

const blankToNull = (text: string): string | null => (text.trim() === '' ? null : text.trim());

/** The payload `updateSettings` validates. Project keys are upper-cased; nothing else is changed. */
export function rulesPayload(form: RulesForm): Record<string, unknown> {
  return {
    enabled: form.enabled,
    label: blankToNull(form.label),
    projectKeys: items(form.projectKeys).map((k) => k.toUpperCase()),
    issueTypes: items(form.issueTypes),
    contractDateField: blankToNull(form.contractDateField),
    customerField: blankToNull(form.customerField),
    jql: blankToNull(form.jql),
  };
}
