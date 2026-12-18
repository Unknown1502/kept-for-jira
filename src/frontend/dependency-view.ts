import type {
  DependencyIssueRow,
  DependencyVersionRow,
  DependencyView,
} from '../application/dependency-impact';

/**
 * Words and small filters for the Dependencies screen. The server decided who depends on what;
 * this only narrows its lists and says what could not be read.
 */

const plural = (n: number, one: string, many: string): string =>
  `${String(n)} ${n === 1 ? one : many}`;

export function promiseCountText(n: number): string {
  return plural(n, 'promise', 'promises');
}

/** "Shared only" keeps rows where two or more promises depend on the same thing. */
export function onlyShared<T extends { readonly shared: boolean }>(
  rows: readonly T[],
  sharedOnly: boolean,
): readonly T[] {
  return sharedOnly ? rows.filter((r) => r.shared) : rows;
}

export function issueStateText(r: DependencyIssueRow): string {
  switch (r.availability) {
    case 'OK':
      return r.jiraStatus ?? 'Status not reported';
    case 'UNAVAILABLE':
      return 'Jira did not return this issue';
    case 'NOT_CHECKED':
      return 'Not checked in Jira';
  }
}

export function versionStateText(v: DependencyVersionRow): string {
  return v.released ? 'Released in Jira' : 'Not released';
}

/** Everything the screen could not cover, so an incomplete table is never read as a complete one. */
export function coverageNotes(v: DependencyView): string[] {
  const c = v.coverage;
  const notes: string[] = [];
  if (!v.versions.available) {
    notes.push(
      `${v.versions.note ?? 'Unable to evaluate this area.'} Releases need Jira; the issue table below comes from the links Kept already holds.`,
    );
  }
  if (c.unreadableIssues > 0) {
    notes.push(
      `${plural(c.unreadableIssues, 'linked issue', 'linked issues')} could not be read from Jira, so their releases are unknown.`,
    );
  }
  if (c.skippedIssues > 0) {
    notes.push(
      `Releases were read for the ${String(c.checkedIssues + c.unreadableIssues)} most urgent of ${String(c.linkedIssues)} linked issues. ${plural(c.skippedIssues, 'issue was', 'issues were')} not checked.`,
    );
  }
  if (c.portfolioTruncated) {
    notes.push('More commitments exist than this view covers.');
  }
  if (c.rowsOmitted > 0) {
    notes.push(
      `${plural(c.rowsOmitted, 'row is', 'rows are')} not shown. Search to narrow the list.`,
    );
  }
  return notes;
}

export function summaryLine(v: DependencyView): string {
  const c = v.coverage;
  return `${plural(c.activeCommitments, 'active promise', 'active promises')} · ${plural(c.linkedIssues, 'linked Jira issue', 'linked Jira issues')}`;
}
