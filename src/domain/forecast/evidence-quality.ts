import { daysBetween } from '../shared/dates';
import type { DateOnly } from '../shared/dates';
import type { LinkRole } from './forecast.types';

/**
 * EVIDENCE QUALITY: whether the Jira work behind a promise is complete and current. It is a
 * separate question from RISK ("is the promise forecast to be missed?") and never feeds the
 * forecast: a promise can be on track with weak evidence, or at risk with strong evidence.
 * Pure: facts in, findings out. Nothing here knows about money, customers or the engine.
 */

/** An open issue with no update for this many calendar days is stale evidence. */
export const STALE_AFTER_DAYS = 14;

export type EvidenceFlagKind = 'UNASSIGNED' | 'NO_FIX_VERSION' | 'STALE' | 'RESOLVED_UNRELEASED';

export interface EvidenceVersion {
  readonly id: string;
  readonly name: string;
  readonly released: boolean;
}

/** One linked issue as Jira reports it for this purpose. Failures are kept apart, never merged. */
export type IssueEvidence =
  | {
      readonly read: 'OK';
      readonly issueId: string;
      readonly issueKey: string;
      readonly role: LinkRole;
      /** Jira has an assignee for the issue. */
      readonly assigned: boolean;
      /** Status category Done, or a resolution date is set. */
      readonly isResolved: boolean;
      /** Calendar day of Jira's `updated`; null when Jira did not return a usable timestamp. */
      readonly updatedOn: DateOnly | null;
      readonly fixVersions: readonly EvidenceVersion[];
    }
  | {
      /** Jira refused or does not know the issue (permission or not found). */
      readonly read: 'NOT_ACCESSIBLE';
      readonly issueId: string;
      readonly issueKey: string;
      readonly role: LinkRole;
    }
  | {
      /** The read failed (network, throttling, malformed answer). */
      readonly read: 'FAILED';
      readonly issueId: string;
      readonly issueKey: string;
      readonly role: LinkRole;
    };

export interface EvidenceFlag {
  readonly kind: EvidenceFlagKind;
  readonly issueId: string;
  readonly issueKey: string;
  readonly role: LinkRole;
  /** Short name: "No assignee". */
  readonly title: string;
  /** The condition, in one sentence. */
  readonly detail: string;
  /** The actual evidence value: "18 days since the last update". */
  readonly value: string;
  /** Jira's last update day, when known (not a forecast input). */
  readonly lastUpdated: DateOnly | null;
  /** Why the condition matters to a customer promise. */
  readonly why: string;
}

export interface UnverifiedCheck {
  readonly issueKey: string;
  readonly role: LinkRole;
  /** `ALL` when the whole issue could not be read, otherwise the one check that could not run. */
  readonly check: 'ALL' | EvidenceFlagKind;
  readonly reason: 'NOT_ACCESSIBLE' | 'FAILED' | 'NOT_RETURNED';
}

export type EvidenceHeadline = 'HEALTHY' | 'FLAGGED' | 'UNVERIFIED' | 'NO_EVIDENCE';

export interface EvidenceQuality {
  readonly headline: EvidenceHeadline;
  readonly flags: readonly EvidenceFlag[];
  /** Checks that could not run. Never counted as healthy. */
  readonly unverified: readonly UnverifiedCheck[];
  readonly totalIssues: number;
  /** Issues Jira actually answered for. */
  readonly checkedIssues: number;
}

const ORDER: Readonly<Record<EvidenceFlagKind, number>> = {
  UNASSIGNED: 0,
  NO_FIX_VERSION: 1,
  STALE: 2,
  RESOLVED_UNRELEASED: 3,
};

const plural = (n: number, word: string): string => `${String(n)} ${word}${n === 1 ? '' : 's'}`;

function flagsFor(
  e: Extract<IssueEvidence, { read: 'OK' }>,
  today: DateOnly,
): { flags: EvidenceFlag[]; unverified: UnverifiedCheck[] } {
  const base = { issueId: e.issueId, issueKey: e.issueKey, role: e.role, lastUpdated: e.updatedOn };
  const flags: EvidenceFlag[] = [];
  const unverified: UnverifiedCheck[] = [];

  if (e.isResolved) {
    // Finished work needs no owner, version or fresh edits; the only question is whether it shipped.
    const unreleased = e.fixVersions.filter((v) => !v.released);
    if (unreleased.length > 0) {
      const names = unreleased.map((v) => v.name).join(', ');
      flags.push({
        ...base,
        kind: 'RESOLVED_UNRELEASED',
        title: 'Resolved but unreleased',
        detail: 'The work is resolved in Jira, but its fix version has not been released.',
        value: `Resolved; ${unreleased.length === 1 ? 'version' : 'versions'} ${names} ${unreleased.length === 1 ? 'is' : 'are'} not released`,
        why: 'Resolved is not delivered to the customer. The promise is only kept once the release ships.',
      });
    }
    return { flags, unverified };
  }

  if (!e.assigned) {
    flags.push({
      ...base,
      kind: 'UNASSIGNED',
      title: 'No assignee',
      detail: 'Delivery work has no assigned owner.',
      value: 'Unassigned',
      why: 'Nobody is accountable for finishing this work, so the forecast has no one behind it.',
    });
  }
  if (e.fixVersions.length === 0) {
    flags.push({
      ...base,
      kind: 'NO_FIX_VERSION',
      title: 'No fix version',
      detail: 'The work is not planned into any release.',
      value: 'No fix version',
      why: 'Without a release date Kept cannot forecast this work from planned dates.',
    });
  }
  if (e.updatedOn === null) {
    unverified.push({
      issueKey: e.issueKey,
      role: e.role,
      check: 'STALE',
      reason: 'NOT_RETURNED',
    });
  } else {
    const age = daysBetween(e.updatedOn, today);
    if (age >= STALE_AFTER_DAYS) {
      flags.push({
        ...base,
        kind: 'STALE',
        title: 'Stale evidence',
        detail: `The Jira issue has not changed in ${plural(age, 'day')}.`,
        value: `${plural(age, 'day')} since the last update`,
        why: 'Work that has not moved may not be getting done, so its dates may no longer be true.',
      });
    }
  }
  return { flags, unverified };
}

/**
 * Judges the linked issues of ONE promise. An issue listed twice counts once. Anything Jira did
 * not answer is reported as unverified, so a gap in the evidence can never read as a healthy one.
 */
export function assessEvidence(issues: readonly IssueEvidence[], today: DateOnly): EvidenceQuality {
  const unique = new Map<string, IssueEvidence>();
  for (const issue of issues) if (!unique.has(issue.issueId)) unique.set(issue.issueId, issue);
  const list = [...unique.values()].sort((a, b) => a.issueKey.localeCompare(b.issueKey));

  const flags: EvidenceFlag[] = [];
  const unverified: UnverifiedCheck[] = [];
  let checked = 0;
  for (const issue of list) {
    if (issue.read === 'OK') {
      checked += 1;
      const r = flagsFor(issue, today);
      flags.push(...r.flags);
      unverified.push(...r.unverified);
    } else {
      unverified.push({
        issueKey: issue.issueKey,
        role: issue.role,
        check: 'ALL',
        reason: issue.read,
      });
    }
  }
  flags.sort((a, b) => a.issueKey.localeCompare(b.issueKey) || ORDER[a.kind] - ORDER[b.kind]);

  const headline: EvidenceHeadline =
    list.length === 0
      ? 'NO_EVIDENCE'
      : flags.length > 0
        ? 'FLAGGED'
        : unverified.length > 0
          ? 'UNVERIFIED'
          : 'HEALTHY';
  return { headline, flags, unverified, totalIssues: list.length, checkedIssues: checked };
}
