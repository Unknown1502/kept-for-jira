import { describe, expect, it } from 'vitest';

import { ERASED_ACCOUNT_ID } from '../../../../src/domain/privacy/personal-data';
import {
  SqlAccountRegistry,
  SqlPersonalDataStore,
} from '../../../../src/infrastructure/forge-sql/personal-data-store';
import { instant } from '../../../helpers/builders';
import { createSqliteHarness } from '../../../helpers/sqlite-executor';
import type { SqliteHarness } from '../../../helpers/sqlite-executor';

const A = '5be24ad8b1653240376955d2';
const B = '712020:0a4b1c2d-3e4f-5a6b-7c8d-9e0f1a2b3c4d';
const C = '5be24ba3f91c106033269289';
/** Shares C as a prefix: erasing C must leave it alone. */
const C_LONGER = `${C}0`;
const X = '557058:11111111-2222-4333-8444-555555555555';
const CONTACT_KEY = 'contact:0e8f1c2a-3b4d-4e5f-8a6b-7c8d9e0f1a2b';

const C1 = '00000000-0000-4000-8000-000000000001';
const C2 = '00000000-0000-4000-8000-000000000002';

function seed(h: SqliteHarness): void {
  const outbox = JSON.stringify({
    id: '00000000-0000-4000-8000-0000000000aa',
    commitmentId: C1,
    type: 'COMMITMENT_UPDATED',
    actor: A,
    at: '2026-01-06T00:00:00.000Z',
    beforeJson: JSON.stringify({ ownerAccountId: C }),
    afterJson: JSON.stringify({ ownerAccountId: C_LONGER }),
    correlationId: 'corr-1',
  });
  const commitment = `INSERT INTO commitment (id, customer_name, customer_key, title, due_date,
    owner_account_id, lifecycle_state, created_at, created_by, updated_at, updated_by, pending_audit)
    VALUES (?, 'Acme', 'name:acme', 'SSO', '2026-12-31', ?, 'ACTIVE', ?, ?, ?, ?, ?)`;
  h.raw(commitment, [C1, C, '2026-01-05 10:00:00.000', B, '2026-02-01 00:00:00.000', A, outbox]);
  h.raw(commitment, [C2, X, '2026-03-01 00:00:00.000', X, '2026-03-01 00:00:00.000', X, null]);

  h.raw(
    `INSERT INTO commitment_link (commitment_id, issue_id, issue_key, role, created_at, created_by,
     removed_at, removed_by) VALUES (?, '10001', 'KQ-1', 'DELIVERY', ?, ?, ?, ?)`,
    [C1, '2026-01-04 00:00:00.000', C, '2026-01-10 00:00:00.000', B],
  );
  h.raw(
    `INSERT INTO acceptance (id, commitment_id, delivery_cycle, customer_account_id, state,
     decided_by, decided_at, created_at, updated_at) VALUES (?, ?, 1, ?, 'ACCEPTED', ?, ?, ?, ?)`,
    [
      '00000000-0000-4000-8000-0000000000b1',
      C1,
      C,
      C,
      '2026-01-09 00:00:00.000',
      '2026-01-08 00:00:00.000',
      '2026-01-09 00:00:00.000',
    ],
  );
  const audit = `INSERT INTO audit_event (id, commitment_id, type, actor, at, before_json, after_json,
    correlation_id) VALUES (?, ?, ?, ?, ?, ?, ?, 'corr')`;
  h.raw(audit, [
    '00000000-0000-4000-8000-0000000000c1',
    C1,
    'COMMITMENT_UPDATED',
    C,
    '2026-01-01 00:00:00.000',
    JSON.stringify({ ownerAccountId: B, note: `mentions ${C} in free text` }),
    JSON.stringify({ ownerAccountId: C }),
  ]);
  h.raw(audit, [
    '00000000-0000-4000-8000-0000000000c2',
    C1,
    'ACCEPTANCE_RECONCILED',
    'system:kept',
    '2026-01-11 00:00:00.000',
    null,
    JSON.stringify({ reporterAccountId: C_LONGER }),
  ]);
  const setting = `INSERT INTO settings (setting_key, setting_value, updated_at, updated_by)
    VALUES (?, ?, ?, ?)`;
  h.raw(setting, [CONTACT_KEY, C, '2026-01-03 00:00:00.000', A]);
  h.raw(setting, [
    'discovery:10002',
    JSON.stringify({ state: 'APPROVED', by: C }),
    '2026-01-12 00:00:00.000',
    A,
  ]);
  h.raw(setting, ['editor_group', 'kept-editors', '2026-01-02 00:00:00.000', C]);
  h.raw(
    `INSERT INTO notification_dedupe (commitment_id, from_status, to_status, on_date, delivery_state,
     created_at, updated_at, payload) VALUES (?, 'ON_TRACK', 'AT_RISK', '2026-01-13', 'DELIVERED', ?, ?, ?)`,
    [
      C1,
      '2026-01-13 00:00:00.000',
      '2026-01-13 00:00:00.000',
      JSON.stringify({ ownerAccountId: C, title: 'SSO' }),
    ],
  );
}

/** Every stored value as text, for "the id appears nowhere" checks. */
function dump(h: SqliteHarness): string {
  return [
    'commitment',
    'commitment_link',
    'acceptance',
    'audit_event',
    'settings',
    'notification_dedupe',
  ]
    .map((t) => JSON.stringify(h.raw(`SELECT * FROM ${t}`)))
    .join('\n');
}

/** C as a whole value (not as the prefix of C_LONGER), quoted or escaped-quoted. */
const C_AS_VALUE = new RegExp(String.raw`\\*"${C}\\*"`);

describe('SqlPersonalDataStore.scan (covers: R1)', () => {
  it('finds every stored account id with the oldest time a row referencing it was written', async () => {
    const h = createSqliteHarness();
    seed(h);
    const found = await new SqlPersonalDataStore(h.executor).scan();
    const byId = new Map(found.map((f) => [f.accountId, f.firstSeenAt]));

    expect([...byId.keys()].sort()).toEqual([A, B, C, C_LONGER, X].sort());
    expect(byId.get(C)).toBe(instant('2026-01-01T00:00:00Z'));
    expect(byId.get(B)).toBe(instant('2026-01-01T00:00:00Z'));
    expect(byId.get(A)).toBe(instant('2026-01-03T00:00:00Z'));
    expect(byId.get(C_LONGER)).toBe(instant('2026-01-05T10:00:00Z'));
    expect(byId.get(X)).toBe(instant('2026-03-01T00:00:00Z'));
    expect(found).toHaveLength(5);
  });

  it('finds nothing in an empty installation', async () => {
    const h = createSqliteHarness();
    expect(await new SqlPersonalDataStore(h.executor).scan()).toEqual([]);
  });
});

describe('Settings-change audit history (covers: R1, R3)', () => {
  /** P was mapped as a portal contact, then re-mapped; P now survives only in audit history. */
  const P = '557058:99999999-8888-4777-8666-555555555555';
  function seedContactHistory(h: SqliteHarness): void {
    const diff = JSON.stringify({ changes: { [CONTACT_KEY]: P } });
    h.raw(
      `INSERT INTO audit_event (id, commitment_id, type, actor, at, before_json, after_json, correlation_id)
       VALUES (?, NULL, 'SETTINGS_CHANGED', ?, ?, ?, ?, 'corr')`,
      [
        '00000000-0000-4000-8000-0000000000d1',
        A,
        '2026-02-01 00:00:00.000',
        JSON.stringify({ editorGroup: 'kept-editors' }),
        diff,
      ],
    );
    // The Settings outbox keeps the same diff as JSON inside a string while a change is finalising.
    h.raw(
      `INSERT INTO settings (setting_key, setting_value, updated_at, updated_by) VALUES (?, ?, ?, ?)`,
      [
        '_pending_audit',
        JSON.stringify({
          id: '00000000-0000-4000-8000-0000000000d2',
          type: 'SETTINGS_CHANGED',
          actor: A,
          afterJson: diff,
        }),
        '2026-02-02 00:00:00.000',
        A,
      ],
    );
  }

  it('registers an account that only an earlier contact change still references', async () => {
    const h = createSqliteHarness();
    seedContactHistory(h);
    const found = await new SqlPersonalDataStore(h.executor).scan();
    const byId = new Map(found.map((f) => [f.accountId, f.firstSeenAt]));
    expect(byId.get(P)).toBe(instant('2026-02-01T00:00:00Z'));
  });

  it('erases that account from the audit history and the settings outbox', async () => {
    const h = createSqliteHarness();
    seedContactHistory(h);
    const store = new SqlPersonalDataStore(h.executor);
    expect(JSON.stringify(h.raw('SELECT * FROM audit_event'))).toContain(P);

    await store.erase(P);

    const left = [h.raw('SELECT * FROM audit_event'), h.raw('SELECT * FROM settings')];
    expect(JSON.stringify(left)).not.toContain(P);
    expect(JSON.stringify(left)).toContain(ERASED_ACCOUNT_ID);
    const audit = h.raw('SELECT after_json FROM audit_event')[0] as { after_json: string };
    expect(JSON.parse(audit.after_json)).toEqual({ changes: { [CONTACT_KEY]: ERASED_ACCOUNT_ID } });
    expect((await store.scan()).map((f) => f.accountId)).not.toContain(P);
  });
});

describe('SqlPersonalDataStore.erase (covers: R3)', () => {
  it('replaces the account id with the tombstone in every location and nothing else', async () => {
    const h = createSqliteHarness();
    seed(h);
    const before = dump(h);
    expect(before).toMatch(C_AS_VALUE);

    const changed = await new SqlPersonalDataStore(h.executor).erase(C);

    const after = dump(h);
    expect(after).not.toMatch(C_AS_VALUE);
    expect(changed).toBeGreaterThanOrEqual(10);
    // Other accounts, the longer id that shares C as a prefix, and free text are untouched.
    for (const other of [A, B, X, C_LONGER]) expect(after).toContain(other);
    expect(after).toContain(`mentions ${C} in free text`);
    expect(after).toContain(ERASED_ACCOUNT_ID);

    // The contact mapping is deleted, not tombstoned; other settings stay.
    expect(h.raw('SELECT setting_key FROM settings WHERE setting_key = ?', [CONTACT_KEY])).toEqual(
      [],
    );
    expect(h.raw("SELECT updated_by FROM settings WHERE setting_key = 'editor_group'")).toEqual([
      { updated_by: ERASED_ACCOUNT_ID },
    ]);

    // The commitment owner is the tombstone, and the row version moved so a stale save cannot
    // write the old id back.
    const row = h.raw(
      'SELECT owner_account_id, row_version, pending_audit FROM commitment WHERE id = ?',
      [C1],
    )[0] as { owner_account_id: string; row_version: number; pending_audit: string };
    expect(row.owner_account_id).toBe(ERASED_ACCOUNT_ID);
    expect(row.row_version).toBeGreaterThan(1);
    // The outbox stays valid JSON and keeps its id prefix (ADR 0006 settles by that prefix).
    const outbox = JSON.parse(row.pending_audit) as { id: string; beforeJson: string };
    expect(outbox.id).toBe('00000000-0000-4000-8000-0000000000aa');
    expect(JSON.parse(outbox.beforeJson)).toEqual({ ownerAccountId: ERASED_ACCOUNT_ID });
    expect(
      h.raw('SELECT row_version FROM commitment WHERE id = ?', [C2])[0] as { row_version: number },
    ).toEqual({ row_version: 1 });
  });

  it('is idempotent: a second erase changes nothing', async () => {
    const h = createSqliteHarness();
    seed(h);
    const store = new SqlPersonalDataStore(h.executor);
    await store.erase(C);
    const once = dump(h);
    await store.erase(C);
    expect(dump(h)).toBe(once);
  });

  it.each(['system:kept', ERASED_ACCOUNT_ID, 'unknown', '', '%', 'a_b'])(
    'refuses to erase %j',
    async (id) => {
      const h = createSqliteHarness();
      seed(h);
      const before = dump(h);
      await expect(new SqlPersonalDataStore(h.executor).erase(id)).rejects.toThrow();
      expect(dump(h)).toBe(before);
    },
  );
});

describe('SqlAccountRegistry (covers: R1, R2, R4)', () => {
  it('adds new accounts, keeps an existing entry unchanged, marks, restarts and removes', async () => {
    const h = createSqliteHarness();
    const registry = new SqlAccountRegistry(h.executor);
    const t1 = instant('2026-01-01T00:00:00Z');
    const t2 = instant('2026-06-01T00:00:00Z');
    const now = instant('2026-12-22T12:00:00Z');

    await registry.add([{ accountId: A, firstSeenAt: t1 }]);
    await registry.add([
      { accountId: A, firstSeenAt: t2 },
      { accountId: B, firstSeenAt: t2 },
    ]);
    expect(sorted(await registry.list())).toEqual([
      { accountId: A, storedSince: t1, lastReportedAt: null },
      { accountId: B, storedSince: t2, lastReportedAt: null },
    ]);

    await registry.markReported([A, B], now);
    await registry.restart(B, now);
    await registry.remove([A]);
    expect(await registry.list()).toEqual([
      { accountId: B, storedSince: now, lastReportedAt: now },
    ]);
  });

  it('treats empty batches as no-ops', async () => {
    const h = createSqliteHarness();
    const registry = new SqlAccountRegistry(h.executor);
    await registry.add([]);
    await registry.markReported([], instant('2026-12-22T12:00:00Z'));
    await registry.remove([]);
    expect(h.statements).toEqual([]);
  });
});

function sorted<T extends { accountId: string }>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) => a.accountId.localeCompare(b.accountId));
}
