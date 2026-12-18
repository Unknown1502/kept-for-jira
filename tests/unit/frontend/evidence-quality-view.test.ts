import { describe, expect, it } from 'vitest';

import { assessEvidence } from '../../../src/domain/forecast/evidence-quality';
import type { IssueEvidence } from '../../../src/domain/forecast/evidence-quality';
import {
  RISK_SEPARATION_NOTE,
  headlineOf,
  unverifiedText,
} from '../../../src/frontend/evidence-quality-view';
import { dateOnly } from '../../helpers/builders';

const TODAY = dateOnly('2027-03-01');
const open = (
  over: Partial<Extract<IssueEvidence, { read: 'OK' }>> = {},
  n = 1,
): IssueEvidence => ({
  read: 'OK',
  issueId: String(n),
  issueKey: `PLAT-${String(n)}`,
  role: 'PRIMARY',
  assigned: true,
  isResolved: false,
  updatedOn: dateOnly('2027-02-27'),
  fixVersions: [{ id: '10', name: '4.2', released: false }],
  ...over,
});
const bad = (read: 'FAILED' | 'NOT_ACCESSIBLE', n: number): IssueEvidence => ({
  read,
  issueId: String(n),
  issueKey: `PLAT-${String(n)}`,
  role: 'SUPPORTING',
});

describe('evidence quality wording', () => {
  it('healthy says how many issues were checked, and only then', () => {
    const h = headlineOf(assessEvidence([open({}, 1), open({}, 2)], TODAY));
    expect(h.label).toBe('Evidence looks healthy');
    expect(h.sentence).toBe('All 2 linked issues passed the four checks.');
    expect(h.tone).toBe('ok');
  });

  it('flagged counts flags and the issues they sit on', () => {
    const h = headlineOf(
      assessEvidence([open({ assigned: false, fixVersions: [] }, 1), open({}, 2)], TODAY),
    );
    expect(h.label).toBe('2 evidence flags');
    expect(h.sentence).toBe('2 flags on 1 of 2 issues checked.');
    expect(h.tone).toBe('attention');
  });

  it('a single flag is singular', () => {
    const h = headlineOf(assessEvidence([open({ assigned: false }, 1)], TODAY));
    expect(h.label).toBe('1 evidence flag');
    expect(h.sentence).toBe('1 flag on 1 of 1 issue checked.');
  });

  it('flags plus unreadable work says both, and is still attention', () => {
    const h = headlineOf(assessEvidence([open({ assigned: false }, 1), bad('FAILED', 2)], TODAY));
    expect(h.sentence).toBe('1 flag on 1 of 1 issue checked. 1 issue could not be checked.');
  });

  it('unverified never reads as healthy and says that unknown is not healthy', () => {
    const h = headlineOf(assessEvidence([bad('NOT_ACCESSIBLE', 1)], TODAY));
    expect(h.label).toBe('Evidence could not be verified');
    expect(h.sentence).toContain('0 of 1 issue could be checked');
    expect(h.sentence).toContain('not the same as healthy');
    expect(h.tone).toBe('unknown');
  });

  it('no linked work is its own state', () => {
    const h = headlineOf(assessEvidence([], TODAY));
    expect(h.label).toBe('No Jira work linked');
    expect(h.tone).toBe('unknown');
  });

  it('explains each reason a check could not run, in plain words', () => {
    expect(
      unverifiedText({ issueKey: 'A-1', role: 'PRIMARY', check: 'ALL', reason: 'NOT_ACCESSIBLE' }),
    ).toBe('A-1: Kept has no access to this issue, so none of its evidence was checked.');
    expect(
      unverifiedText({ issueKey: 'A-1', role: 'PRIMARY', check: 'ALL', reason: 'FAILED' }),
    ).toBe('A-1: Jira did not answer, so none of its evidence was checked.');
    expect(
      unverifiedText({ issueKey: 'A-1', role: 'PRIMARY', check: 'STALE', reason: 'NOT_RETURNED' }),
    ).toBe('A-1: Jira did not return its last update, so staleness is unknown.');
  });

  it('states that evidence quality is separate from the risk status', () => {
    expect(RISK_SEPARATION_NOTE).toContain('does not change');
    expect(RISK_SEPARATION_NOTE).toContain('risk');
  });
});
