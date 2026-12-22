import { describe, expect, it } from 'vitest';

import { contactSettingKey } from '../../../../src/application/acceptance-config';
import {
  ERASED_ACCOUNT_ID,
  REPORT_CYCLE_DAYS,
  REPORT_EARLY_MARGIN_HOURS,
  accountIdsInJson,
  dueForReport,
  isErasedAccount,
  isReportableAccountId,
  newRegistrations,
} from '../../../../src/domain/privacy/personal-data';
import { instant } from '../../../helpers/builders';

const A = '5be24ad8b1653240376955d2';
const B = '712020:0a4b1c2d-3e4f-5a6b-7c8d-9e0f1a2b3c4d';

describe('isReportableAccountId (covers: R1)', () => {
  it.each([A, B, 'qm:9e1d6b2f-1c3a-4e5b-8d7f-0a1b2c3d4e5f:5b6c7d8e-9f0a-4b1c-8d2e-3f4a5b6c7d8e'])(
    'accepts the Atlassian account id %s',
    (id) => {
      expect(isReportableAccountId(id)).toBe(true);
    },
  );

  it.each([
    ['a system actor', 'system:kept'],
    ['the csv dry-run actor', 'system:csv-import'],
    // Found live on the development site (2026-12-22): automation records are written as `system`.
    ['the automation-record actor', 'system'],
    ['the tombstone', ERASED_ACCOUNT_ID],
    ['the unknown account', 'unknown'],
    ['an empty string', ''],
    ['an underscore (not in the account id alphabet)', 'a_b'],
    ['a wildcard', 'abc%'],
    ['a quote', 'ab"c'],
    ['too long', 'a'.repeat(129)],
    ['a number', 42],
    ['null', null],
  ])('rejects %s', (_label, value) => {
    expect(isReportableAccountId(value)).toBe(false);
  });

  it('recognises only the tombstone as erased', () => {
    expect(isErasedAccount(ERASED_ACCOUNT_ID)).toBe(true);
    expect(isErasedAccount(A)).toBe(false);
  });
});

describe('accountIdsInJson (covers: R1)', () => {
  it('collects values under account-bearing keys at any depth', () => {
    const json = JSON.stringify({
      ownerAccountId: A,
      nested: [{ removedBy: B }, { decidedBy: A }],
      createdBy: B,
      updatedBy: A,
      customerAccountId: B,
      reporterAccountId: A,
      by: B,
      actor: A,
    });
    expect(accountIdsInJson(json).sort()).toEqual([A, B].sort());
  });

  it('reads JSON nested as a string, as the audit outbox stores it', () => {
    const inner = JSON.stringify({ ownerAccountId: B });
    const outer = JSON.stringify({ id: 'x', actor: A, beforeJson: inner, afterJson: null });
    expect(accountIdsInJson(outer).sort()).toEqual([A, B].sort());
  });

  it('does not read JSON typed into a free-text value, so a note cannot plant account IDs', () => {
    const json = JSON.stringify({
      actor: A,
      note: '{"actor":"planted-id-0001","ownerAccountId":"planted-id-0002"}',
      reason: '[{"by":"planted-id-0003"}]',
    });
    expect(accountIdsInJson(json)).toEqual([A]);
  });

  it('reads JSON-in-a-string one level deep only, which is all that erasure can rewrite', () => {
    const deeper = JSON.stringify({ afterJson: JSON.stringify({ actor: B }) });
    expect(accountIdsInJson(JSON.stringify({ actor: A, afterJson: deeper }))).toEqual([A]);
  });

  it('collects the account behind a customer-contact setting key (a Settings change audit)', () => {
    const key = contactSettingKey('acme');
    const after = JSON.stringify({ changes: { [key]: A, editor_group: 'kept-editors' } });
    expect(accountIdsInJson(after)).toEqual([A]);
    // The Settings outbox holds the same diff as JSON inside a string.
    const outbox = JSON.stringify({ id: 'x', actor: B, afterJson: after });
    expect(accountIdsInJson(outbox).sort()).toEqual([A, B].sort());
  });

  it('ignores a cleared contact and keys that only look like a contact key', () => {
    const key = contactSettingKey('acme');
    const json = JSON.stringify({
      changes: {
        [key]: '',
        'contacts:0e8f1c2a-3b4d-4e5f-8a6b-7c8d9e0f1a2b': A,
        'contact:short': B,
        [`${key}x`]: A,
      },
    });
    expect(accountIdsInJson(json)).toEqual([]);
  });

  it('ignores other keys, system actors, the tombstone and non-account values', () => {
    const json = JSON.stringify({
      title: A,
      customerName: B,
      sortBy: 'dueDate',
      actor: 'system:kept',
      updatedBy: ERASED_ACCOUNT_ID,
      ownerAccountId: 'not valid!',
    });
    expect(accountIdsInJson(json)).toEqual([]);
  });

  it('returns nothing for null, plain strings and broken JSON', () => {
    expect(accountIdsInJson(null)).toEqual([]);
    expect(accountIdsInJson('not json')).toEqual([]);
    expect(accountIdsInJson('{"ownerAccountId":')).toEqual([]);
  });
});

describe('newRegistrations (covers: R1)', () => {
  it('registers only accounts not yet registered, and lists registered accounts no longer stored', () => {
    const plan = newRegistrations(
      [
        { accountId: A, firstSeenAt: instant('2026-01-01T00:00:00Z') },
        { accountId: B, firstSeenAt: instant('2026-02-01T00:00:00Z') },
      ],
      [
        {
          accountId: A,
          storedSince: instant('2026-03-01T00:00:00Z'),
          lastReportedAt: null,
        },
        { accountId: 'gone-1', storedSince: instant('2026-01-01T00:00:00Z'), lastReportedAt: null },
      ],
    );
    expect(plan.add).toEqual([{ accountId: B, firstSeenAt: instant('2026-02-01T00:00:00Z') }]);
    expect(plan.drop).toEqual(['gone-1']);
  });
});

describe('dueForReport (covers: R2)', () => {
  const now = instant('2026-12-22T12:00:00Z');
  const entry = (accountId: string, lastReportedAt: string | null) => ({
    accountId,
    storedSince: instant('2026-01-01T00:00:00Z'),
    lastReportedAt: lastReportedAt === null ? null : instant(lastReportedAt),
  });

  it('uses the Atlassian default cycle of 7 days', () => {
    expect(REPORT_CYCLE_DAYS).toBe(7);
  });

  it('sends never-reported accounts and accounts reported a full cycle ago, never much sooner', () => {
    expect(REPORT_EARLY_MARGIN_HOURS).toBe(6);
    const due = dueForReport(
      [
        entry('recent', '2026-12-19T12:00:00Z'),
        entry('never', null),
        entry('exactly-a-cycle', '2026-12-15T12:00:00Z'),
        entry('a-day-short', '2026-12-16T12:00:00Z'),
      ],
      now,
      10,
    );
    expect(due.map((d) => d.accountId)).toEqual(['never', 'exactly-a-cycle']);
  });

  it('allows a small margin so a daily trigger that fires early still keeps a 7-day cycle', () => {
    // Day 7's run starts a little earlier in the day than day 0's: still due, not pushed to day 8.
    const due = dueForReport(
      [
        entry('early-by-5h', '2026-12-15T17:00:00Z'),
        entry('early-by-exactly-the-margin', '2026-12-15T18:00:00Z'),
        entry('early-by-more-than-the-margin', '2026-12-15T18:00:01Z'),
      ],
      now,
      10,
    );
    expect(due.map((d) => d.accountId)).toEqual(['early-by-5h', 'early-by-exactly-the-margin']);
  });

  it('caps one run and serves the longest-waiting accounts first', () => {
    const due = dueForReport(
      [
        entry('old', '2026-11-01T00:00:00Z'),
        entry('older', '2026-10-01T00:00:00Z'),
        entry('n', null),
      ],
      now,
      2,
    );
    expect(due.map((d) => d.accountId)).toEqual(['n', 'older']);
  });
});
