import { describe, expect, it } from 'vitest';

import { isRedeliveryAfter } from '../../../../src/domain/commitments/gap-hold';
import { doneIssue, facts, instant, issue, unavailableIssue } from '../../../helpers/builders';

const GAP = instant('2026-12-19T08:37:05.000Z');
const BEFORE = '2026-12-19T08:35:09.000Z';
const AFTER = '2026-12-19T09:10:00.000Z';

const done = (resolvedAt: string | null, role: 'PRIMARY' | 'SUPPORTING' = 'PRIMARY') =>
  doneIssue('2026-12-19', { role, resolvedAt });

describe('isRedeliveryAfter: has the work really been delivered again since the customer reported a gap?', () => {
  it('is true when a primary issue was resolved after the gap report', () => {
    expect(isRedeliveryAfter(GAP, facts([done(AFTER)]))).toBe(true);
  });

  it('is false for the unchanged Done the customer already rejected', () => {
    expect(isRedeliveryAfter(GAP, facts([done(BEFORE)]))).toBe(false);
  });

  it('is false when the resolution is exactly at the gap instant (strictly later is required)', () => {
    expect(isRedeliveryAfter(GAP, facts([done('2026-12-19T08:37:05.000Z')]))).toBe(false);
  });

  it('is false when Jira gave no resolution instant, never guessed from the day', () => {
    expect(isRedeliveryAfter(GAP, facts([done(null)]))).toBe(false);
    expect(isRedeliveryAfter(GAP, facts([doneIssue('2026-12-20')]))).toBe(false);
  });

  it('is true when only one of several primary issues was redone, and all are Done', () => {
    expect(isRedeliveryAfter(GAP, facts([done(BEFORE), done(AFTER)]))).toBe(true);
  });

  it('is false while any primary issue is still open, even if another was resolved later', () => {
    expect(isRedeliveryAfter(GAP, facts([done(AFTER), issue()]))).toBe(false);
  });

  it('ignores supporting issues: they never carry the promise', () => {
    expect(isRedeliveryAfter(GAP, facts([done(BEFORE), done(AFTER, 'SUPPORTING')]))).toBe(false);
  });

  it('is false when a primary issue could not be read', () => {
    expect(isRedeliveryAfter(GAP, facts([done(AFTER), unavailableIssue('FETCH_FAILED')]))).toBe(
      false,
    );
  });

  it('is false when there is no primary issue at all', () => {
    expect(isRedeliveryAfter(GAP, facts([]))).toBe(false);
    expect(isRedeliveryAfter(GAP, facts([done(AFTER, 'SUPPORTING')]))).toBe(false);
  });

  it('is false when Jira itself is unavailable: an outage is never a redelivery', () => {
    expect(
      isRedeliveryAfter(GAP, {
        outcome: 'UNAVAILABLE',
        fetchedAt: instant('2026-12-19T09:11:00.000Z'),
        reason: 'FETCH_FAILED',
        detail: 'Jira delivery facts could not be read.',
      }),
    ).toBe(false);
  });
});
