/**
 * Migrations v014 to v018 (ADR 0023) on the SQLite harness: an install that already holds acceptance
 * rows is upgraded in place, old-style statements keep working, and the marker index behaves. SQLite
 * stands in for TiDB (see sqlite-executor.ts); the `IF NOT EXISTS` idempotency of the real statements
 * is asserted statically in migrations.test.ts.
 */
import { describe, expect, it } from 'vitest';

import type { Acceptance } from '../../../../src/application/ports';
import { deterministicUuid } from '../../../../src/domain/shared/ids';
import { SqlAcceptanceRepository } from '../../../../src/infrastructure/forge-sql/ledger-repositories';
import { MIGRATIONS } from '../../../../src/infrastructure/forge-sql/migrations/definitions';
import { instant } from '../../../helpers/builders';
import { createSqliteHarness } from '../../../helpers/sqlite-executor';

const V014 = MIGRATIONS.findIndex((m) => m.name === 'v014_add_acceptance_claim_token');
const NOW = instant('2026-12-19T10:00:00.000Z');

function legacy(n: number, over: Partial<Acceptance> = {}): Acceptance {
  return {
    id: deterministicUuid(`legacy-${String(n)}`),
    commitmentId: deterministicUuid(`commitment-${String(n)}`),
    deliveryCycle: 1,
    jsmRequestKey: null,
    jsmRequestId: null,
    customerAccountId: null,
    state: 'PENDING_REQUEST',
    decidedBy: null,
    decidedAt: null,
    note: null,
    lastErrorCode: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
  };
}

/** A database at v013 holding rows written by the previous release, then upgraded. */
async function upgraded() {
  const h = createSqliteHarness(MIGRATIONS.slice(0, V014));
  const before = new SqlAcceptanceRepository(h.executor);
  const rows = [
    legacy(1, { state: 'REQUESTED', jsmRequestKey: 'SUP-1', jsmRequestId: '1001' }),
    legacy(2, { state: 'CONFIRMED', jsmRequestKey: 'SUP-2', jsmRequestId: '1002' }),
    legacy(3, { state: 'AWAITING_REDELIVERY', deliveryCycle: 2 }),
    legacy(4),
  ];
  for (const r of rows) await before.createIfAbsent(r);
  for (const m of MIGRATIONS.slice(V014)) h.migrate(m);
  return { h, repo: new SqlAcceptanceRepository(h.executor), rows };
}

describe('upgrading an install that already holds acceptance rows (v013 to v018)', () => {
  it('keeps every row and gives the new columns their neutral values', async () => {
    const { h, repo, rows } = await upgraded();
    for (const r of rows)
      expect(await repo.getByCommitmentCycle(r.commitmentId, r.deliveryCycle)).toEqual(r);
    for (const row of h.raw(
      'SELECT claim_token, claim_expires_at, attempt_count, request_marker FROM acceptance',
    )) {
      expect(row).toEqual({
        claim_token: null,
        claim_expires_at: null,
        attempt_count: 0,
        request_marker: null,
      });
    }
  });

  it('old-style statements (explicit column lists) still work against the new schema', async () => {
    const { h, repo } = await upgraded();
    await repo.createIfAbsent(legacy(5));
    h.raw(
      `INSERT INTO acceptance (id, commitment_id, delivery_cycle, state, created_at, updated_at)
       VALUES (?, ?, 1, 'PENDING_REQUEST', '2026-12-19 10:00:00.000', '2026-12-19 10:00:00.000')`,
      [deterministicUuid('raw-1'), deterministicUuid('raw-commitment')],
    );
    const raw = h.raw('SELECT attempt_count, request_marker FROM acceptance WHERE id = ?', [
      deterministicUuid('raw-1'),
    ]);
    expect(raw[0]).toEqual({ attempt_count: 0, request_marker: null });
    const legacyRow = legacy(1, {
      state: 'REQUESTED',
      jsmRequestKey: 'SUP-1',
      jsmRequestId: '1001',
    });
    expect(
      await repo.update({ ...legacyRow, state: 'CONFIRMED', decidedBy: 'acct-1' }, 'REQUESTED'),
    ).toBe('OK');
  });

  it('claims an upgraded PENDING_REQUEST row and leaves held and decided rows alone', async () => {
    const { repo, rows } = await upgraded();
    const pending = rows[3];
    const held = rows[2];
    if (pending === undefined || held === undefined) throw new Error('fixture');
    expect(
      await repo.claim({
        id: pending.id,
        token: '11111111-1111-4111-8111-111111111111',
        marker: 'AAAAAAAAAAAA',
        at: NOW,
        leaseUntil: instant('2026-12-19T10:01:30.000Z'),
      }),
    ).toBe('CLAIMED');
    expect(
      await repo.claim({
        id: held.id,
        token: '22222222-2222-4222-8222-222222222222',
        marker: 'BBBBBBBBBBBB',
        at: NOW,
        leaseUntil: instant('2026-12-19T10:01:30.000Z'),
      }),
    ).toBe('LOST');
  });

  it('the marker index allows many rows without a marker and refuses a repeated one (v018)', async () => {
    const { h } = await upgraded();
    expect(h.raw('SELECT COUNT(*) AS n FROM acceptance WHERE request_marker IS NULL')[0]).toEqual({
      n: 4,
    });
    h.raw("UPDATE acceptance SET request_marker = 'AAAAAAAAAAAA' WHERE id = ?", [
      deterministicUuid('legacy-1'),
    ]);
    expect(() =>
      h.raw("UPDATE acceptance SET request_marker = 'AAAAAAAAAAAA' WHERE id = ?", [
        deterministicUuid('legacy-2'),
      ]),
    ).toThrow(/UNIQUE/i);
  });

  it('the index statement can run twice (CREATE UNIQUE INDEX IF NOT EXISTS)', async () => {
    const { h } = await upgraded();
    const index = MIGRATIONS.find((m) => m.name.startsWith('v018_'));
    if (index === undefined) throw new Error('fixture');
    expect(() => {
      h.migrate(index);
      h.migrate(index);
    }).not.toThrow();
  });
});
