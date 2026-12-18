import { describe, expect, it } from 'vitest';

import { STALE_AFTER_DAYS, assessEvidence } from '../../../src/domain/forecast/evidence-quality';
import type { IssueEvidence } from '../../../src/domain/forecast/evidence-quality';
import { dateOnly } from '../../helpers/builders';

const TODAY = dateOnly('2027-03-01');

function open(over: Partial<Extract<IssueEvidence, { read: 'OK' }>> = {}): IssueEvidence {
  return {
    read: 'OK',
    issueId: '1001',
    issueKey: 'PLAT-1',
    role: 'PRIMARY',
    assigned: true,
    isResolved: false,
    updatedOn: dateOnly('2027-02-27'),
    fixVersions: [{ id: '10', name: '4.2', released: false }],
    ...over,
  };
}
const kinds = (list: IssueEvidence[]): string[] =>
  assessEvidence(list, TODAY).flags.map((f) => `${f.issueKey}:${f.kind}`);

describe('the four evidence flags', () => {
  it('a healthy open issue raises nothing and the headline is HEALTHY', () => {
    const q = assessEvidence([open()], TODAY);
    expect(q.flags).toEqual([]);
    expect(q.unverified).toEqual([]);
    expect(q.headline).toBe('HEALTHY');
  });

  it('flags an unassigned open issue with the real value', () => {
    const q = assessEvidence([open({ assigned: false })], TODAY);
    expect(q.flags).toHaveLength(1);
    expect(q.flags[0]).toMatchObject({
      kind: 'UNASSIGNED',
      issueKey: 'PLAT-1',
      title: 'No assignee',
      value: 'Unassigned',
    });
    expect(q.headline).toBe('FLAGGED');
  });

  it('flags open work with no fix version', () => {
    expect(kinds([open({ fixVersions: [] })])).toEqual(['PLAT-1:NO_FIX_VERSION']);
  });

  it(`is stale at exactly ${String(STALE_AFTER_DAYS)} days since the last update, not at ${String(STALE_AFTER_DAYS - 1)}`, () => {
    expect(STALE_AFTER_DAYS).toBe(14);
    expect(kinds([open({ updatedOn: dateOnly('2027-02-15') })])).toEqual(['PLAT-1:STALE']);
    expect(kinds([open({ updatedOn: dateOnly('2027-02-16') })])).toEqual([]);
  });

  it('words the stale flag with the actual number of days and the last update date', () => {
    const q = assessEvidence([open({ updatedOn: dateOnly('2027-02-11') })], TODAY);
    expect(q.flags[0]).toMatchObject({
      kind: 'STALE',
      value: '18 days since the last update',
      lastUpdated: '2027-02-11',
    });
  });

  it('flags resolved work whose fix version is still unreleased, naming the version', () => {
    const q = assessEvidence([open({ isResolved: true })], TODAY);
    expect(q.flags).toHaveLength(1);
    expect(q.flags[0]).toMatchObject({
      kind: 'RESOLVED_UNRELEASED',
      value: 'Resolved; version 4.2 is not released',
    });
  });

  it('does not flag resolved work whose fix versions are all released', () => {
    const released = [{ id: '10', name: '4.2', released: true }];
    expect(kinds([open({ isResolved: true, fixVersions: released })])).toEqual([]);
  });

  it('flags resolved work when any one of its fix versions is unreleased', () => {
    const mixed = [
      { id: '10', name: '4.1', released: true },
      { id: '11', name: '4.2', released: false },
    ];
    const q = assessEvidence([open({ isResolved: true, fixVersions: mixed })], TODAY);
    expect(q.flags.map((f) => f.kind)).toEqual(['RESOLVED_UNRELEASED']);
    expect(q.flags[0]?.value).toContain('4.2');
    expect(q.flags[0]?.value).not.toContain('4.1');
  });

  it('does not expect an assignee, a version or fresh edits from work that is already resolved', () => {
    const done = open({
      isResolved: true,
      assigned: false,
      fixVersions: [],
      updatedOn: dateOnly('2026-01-01'),
    });
    expect(kinds([done])).toEqual([]);
    expect(assessEvidence([done], TODAY).headline).toBe('HEALTHY');
  });

  it('can raise several flags on one issue, in a stable order', () => {
    const q = assessEvidence(
      [open({ assigned: false, fixVersions: [], updatedOn: dateOnly('2027-01-01') })],
      TODAY,
    );
    expect(q.flags.map((f) => f.kind)).toEqual(['UNASSIGNED', 'NO_FIX_VERSION', 'STALE']);
  });

  it('every flag says why it matters and links back to its issue', () => {
    const q = assessEvidence(
      [open({ assigned: false, fixVersions: [], updatedOn: dateOnly('2027-01-01') })],
      TODAY,
    );
    for (const f of q.flags) {
      expect(f.why.length).toBeGreaterThan(20);
      expect(f.detail.length).toBeGreaterThan(10);
      expect(f.issueKey).toBe('PLAT-1');
    }
  });
});

describe('what is not known is never healthy', () => {
  it('an issue Kept cannot access is unverified, not healthy', () => {
    const q = assessEvidence(
      [{ read: 'NOT_ACCESSIBLE', issueId: '2', issueKey: 'SEC-9', role: 'PRIMARY' }],
      TODAY,
    );
    expect(q.headline).toBe('UNVERIFIED');
    expect(q.unverified).toEqual([
      { issueKey: 'SEC-9', role: 'PRIMARY', check: 'ALL', reason: 'NOT_ACCESSIBLE' },
    ]);
    expect(q.flags).toEqual([]);
  });

  it('a failed read is reported as failed, a different thing from not accessible', () => {
    const q = assessEvidence(
      [{ read: 'FAILED', issueId: '2', issueKey: 'SEC-9', role: 'SUPPORTING' }],
      TODAY,
    );
    expect(q.unverified[0]?.reason).toBe('FAILED');
    expect(q.headline).toBe('UNVERIFIED');
  });

  it('a missing update timestamp is not treated as stale and is not treated as fresh', () => {
    const q = assessEvidence([open({ updatedOn: null })], TODAY);
    expect(q.flags).toEqual([]);
    expect(q.unverified).toEqual([
      { issueKey: 'PLAT-1', role: 'PRIMARY', check: 'STALE', reason: 'NOT_RETURNED' },
    ]);
    expect(q.headline).toBe('UNVERIFIED');
  });

  it('real flags still show when another issue could not be read', () => {
    const q = assessEvidence(
      [
        open({ assigned: false }),
        { read: 'FAILED', issueId: '3', issueKey: 'PLAT-3', role: 'SUPPORTING' },
      ],
      TODAY,
    );
    expect(q.headline).toBe('FLAGGED');
    expect(q.flags).toHaveLength(1);
    expect(q.unverified).toHaveLength(1);
  });

  it('no linked work at all is its own state, never healthy', () => {
    const q = assessEvidence([], TODAY);
    expect(q.headline).toBe('NO_EVIDENCE');
    expect(q.totalIssues).toBe(0);
  });

  it('counts how many issues were actually checked', () => {
    const q = assessEvidence(
      [open(), { read: 'FAILED', issueId: '3', issueKey: 'PLAT-3', role: 'SUPPORTING' }],
      TODAY,
    );
    expect(q.totalIssues).toBe(2);
    expect(q.checkedIssues).toBe(1);
  });
});

describe('aggregation', () => {
  it('counts an issue once even if it is listed twice', () => {
    const q = assessEvidence([open({ assigned: false }), open({ assigned: false })], TODAY);
    expect(q.flags).toHaveLength(1);
    expect(q.totalIssues).toBe(1);
  });

  it('keeps flags tied to the right issue and orders them by issue key', () => {
    const q = assessEvidence(
      [
        open({ issueId: '2', issueKey: 'PLAT-2', fixVersions: [] }),
        open({ issueId: '1', issueKey: 'PLAT-1', assigned: false }),
      ],
      TODAY,
    );
    expect(q.flags.map((f) => `${f.issueKey}:${f.kind}`)).toEqual([
      'PLAT-1:UNASSIGNED',
      'PLAT-2:NO_FIX_VERSION',
    ]);
  });

  it('does not change its input', () => {
    const input = [open({ assigned: false })];
    const before = JSON.stringify(input);
    assessEvidence(input, TODAY);
    expect(JSON.stringify(input)).toBe(before);
  });

  it('is deterministic for the same input', () => {
    const input = [open({ assigned: false, fixVersions: [] })];
    expect(assessEvidence(input, TODAY)).toEqual(assessEvidence(input, TODAY));
  });

  it('carries no commercial data: the result has no ARR or money field', () => {
    const text = JSON.stringify(assessEvidence([open({ assigned: false })], TODAY)).toLowerCase();
    expect(text).not.toContain('arr');
    expect(text).not.toContain('cents');
  });
});
