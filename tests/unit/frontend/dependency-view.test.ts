import { describe, expect, it } from 'vitest';

import type {
  DependencyIssueRow,
  DependencyView,
} from '../../../src/application/dependency-impact';
import {
  coverageNotes,
  issueStateText,
  onlyShared,
  promiseCountText,
  summaryLine,
} from '../../../src/frontend/dependency-view';

const coverage = {
  activeCommitments: 4,
  linkedIssues: 3,
  checkedIssues: 3,
  unreadableIssues: 0,
  skippedIssues: 0,
  portfolioTruncated: false,
  rowsOmitted: 0,
};

const view = (over: Partial<DependencyView['coverage']> = {}, available = true): DependencyView =>
  ({
    generatedOn: '2026-12-12',
    search: '',
    byIssue: [],
    byVersion: [],
    withoutVersion: [],
    unlinked: [],
    versions: available
      ? { available: true, note: null }
      : { available: false, note: 'Unable to evaluate this area.' },
    coverage: { ...coverage, ...over },
  }) as unknown as DependencyView;

describe('dependency view words', () => {
  it('counts promises in the singular and plural', () => {
    expect(promiseCountText(1)).toBe('1 promise');
    expect(promiseCountText(2)).toBe('2 promises');
  });

  it('reports no notes for a complete read', () => {
    expect(coverageNotes(view())).toEqual([]);
  });

  it('never shows a Jira outage as an empty release table', () => {
    const notes = coverageNotes(view({}, false));
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain('Unable to evaluate this area.');
  });

  it('says what was unreadable, skipped, truncated and omitted', () => {
    const notes = coverageNotes(
      view({ unreadableIssues: 2, skippedIssues: 5, portfolioTruncated: true, rowsOmitted: 7 }),
    );
    expect(notes).toHaveLength(4);
    expect(notes.join(' ')).toContain('2 linked issues could not be read');
    expect(notes.join(' ')).toContain('5 issues were not checked');
    expect(notes.join(' ')).toContain('More commitments exist');
    expect(notes.join(' ')).toContain('7 rows are not shown');
  });

  it('words each issue state without calling an unchecked issue healthy', () => {
    const row = (availability: DependencyIssueRow['availability'], jiraStatus: string | null) =>
      ({ availability, jiraStatus }) as DependencyIssueRow;
    expect(issueStateText(row('OK', 'In Progress'))).toBe('In Progress');
    expect(issueStateText(row('OK', null))).toBe('Status not reported');
    expect(issueStateText(row('UNAVAILABLE', null))).toBe('Jira did not return this issue');
    expect(issueStateText(row('NOT_CHECKED', null))).toBe('Not checked in Jira');
  });

  it('filters to shared rows only on request, keeping order', () => {
    const rows = [
      { id: 'a', shared: false },
      { id: 'b', shared: true },
      { id: 'c', shared: true },
    ];
    expect(onlyShared(rows, false)).toHaveLength(3);
    expect(onlyShared(rows, true).map((r) => r.id)).toEqual(['b', 'c']);
  });

  it('summarises the counts', () => {
    expect(summaryLine(view())).toBe('4 active promises · 3 linked Jira issues');
  });
});
