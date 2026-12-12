/**
 * Migrations v012 (arr_recorded) and v013 (reference) on the SQLite harness: an install that
 * already holds rows is upgraded in place, and the repositories read old and new rows correctly.
 * SQLite stands in for TiDB here (see sqlite-executor.ts); the IF NOT EXISTS idempotency of the
 * real statements is covered statically in migrations.test.ts.
 */
import { describe, expect, it } from 'vitest';

import { createAuditEvent } from '../../../../src/domain/audit/audit-event';
import type { AuditEvent } from '../../../../src/domain/audit/audit-event';
import type { Commitment } from '../../../../src/domain/commitments/commitment.entity';
import { deterministicUuid } from '../../../../src/domain/shared/ids';
import { SqlCommitmentRepository } from '../../../../src/infrastructure/forge-sql/commitment-repository';
import {
  SqlEvaluationRepository,
  SqlSettingsRepository,
} from '../../../../src/infrastructure/forge-sql/ledger-repositories';
import { MIGRATIONS } from '../../../../src/infrastructure/forge-sql/migrations/definitions';
import type { StoredEvaluation } from '../../../../src/application/ports';
import { allocateReference, REFERENCE_COUNTER_KEY } from '../../../../src/application/references';
import { dateOnly, instant } from '../../../helpers/builders';
import { commitmentIn } from '../../../helpers/commitments';
import { makeWorld } from '../../../helpers/fakes';
import { createSqliteHarness } from '../../../helpers/sqlite-executor';

const V011 = MIGRATIONS.findIndex((m) => m.name === 'v012_add_commitment_arr_recorded');
const LEGACY_ID = deterministicUuid('legacy-row');

function audit(seed: string, commitmentId: string): AuditEvent {
  const e = createAuditEvent({
    id: deterministicUuid(seed),
    commitmentId,
    type: 'COMMITMENT_UPDATED',
    actor: 'acct-editor-1',
    at: instant('2026-12-12T10:00:00.000Z'),
    before: {},
    after: {},
    correlationId: 'corr',
  });
  if (!e.ok) throw new Error('fixture');
  return e.value;
}

/** A database at v011 holding one row written by the previous release, then upgraded. */
function upgradedFromV011() {
  const h = createSqliteHarness(MIGRATIONS.slice(0, V011));
  h.raw(
    `INSERT INTO commitment (id, customer_org_id, customer_name, customer_key, title, description,
       due_date, grace_days, arr_cents, consequence, owner_account_id, lifecycle_state, risk_status,
       source_ref, is_synthetic, delivery_cycle, row_version, activated_at, created_at, created_by,
       updated_at, updated_by)
     VALUES (?, NULL, 'Acme Health', 'name:acme health', 'Scheduled PDF reports', NULL,
       '2027-01-31', 0, 24000000, NULL, 'acct-owner-1', 'ACTIVE', 'ON_TRACK', NULL, 0, 1, 3,
       '2026-12-01 09:00:00.000', '2026-12-01 09:00:00.000', 'acct-editor-1',
       '2026-12-01 09:00:00.000', 'acct-editor-1')`,
    [LEGACY_ID],
  );
  for (const m of MIGRATIONS.slice(V011)) h.migrate(m);
  return { h, repo: new SqlCommitmentRepository(h.executor) };
}

describe('upgrade from v011 (rows written by the previous release)', () => {
  it('adds the two nullable columns and leaves the existing row untouched', () => {
    const { h } = upgradedFromV011();
    const cols = h.raw('PRAGMA table_info(commitment)').map((c) => [c['name'], c['notnull']]);
    expect(cols).toContainEqual(['arr_recorded', 0]);
    expect(cols).toContainEqual(['reference', 0]);
    expect(h.raw('SELECT arr_recorded, reference, arr_cents FROM commitment')).toEqual([
      { arr_recorded: null, reference: null, arr_cents: 24000000 },
    ]);
  });

  it('a pre-v012 row reads its ARR as recorded (NULL flag), with no reference', async () => {
    const { repo } = upgradedFromV011();
    const c = await repo.getById(LEGACY_ID);
    expect(c).toMatchObject({ arr: 24_000_000, reference: null, rowVersion: 3 });
  });

  it('a legacy row gets its reference on first update, and keeps it afterwards', async () => {
    const { repo } = upgradedFromV011();
    const c = (await repo.getById(LEGACY_ID)) as Commitment;
    const first = await repo.update(
      { ...c, reference: 'C-150', rowVersion: 4 },
      3,
      audit('u1', c.id),
    );
    expect(first).toBe('OK');
    await repo.settlePendingAudit(c.id, deterministicUuid('u1'));
    expect((await repo.getById(c.id))?.reference).toBe('C-150');
    // A later write cannot renumber it.
    await repo.update({ ...c, reference: 'C-999', rowVersion: 5 }, 4, audit('u2', c.id));
    expect((await repo.getById(c.id))?.reference).toBe('C-150');
  });
});

describe('nullable ARR (v012): not recorded is distinct from zero', () => {
  it('stores null as arr_recorded = 0 and reads it back as null, never 0', async () => {
    const h = createSqliteHarness();
    const repo = new SqlCommitmentRepository(h.executor);
    const missing = { ...commitmentIn('ACTIVE'), id: deterministicUuid('m'), arr: null };
    const zero = {
      ...commitmentIn('ACTIVE'),
      id: deterministicUuid('z'),
      arr: 0 as Commitment['arr'],
    };
    await repo.insert(missing, audit('a-m', missing.id));
    await repo.insert(zero, audit('a-z', zero.id));
    expect(
      h.raw('SELECT id, arr_cents, arr_recorded FROM commitment ORDER BY arr_recorded'),
    ).toEqual([
      { id: missing.id, arr_cents: 0, arr_recorded: 0 },
      { id: zero.id, arr_cents: 0, arr_recorded: 1 },
    ]);
    expect((await repo.getById(missing.id))?.arr).toBeNull();
    expect((await repo.getById(zero.id))?.arr).toBe(0);
  });

  it('clearing and re-recording ARR through update round-trips', async () => {
    const h = createSqliteHarness();
    const repo = new SqlCommitmentRepository(h.executor);
    const c = { ...commitmentIn('ACTIVE'), id: deterministicUuid('r') };
    await repo.insert(c, audit('a-r', c.id));
    await repo.settlePendingAudit(c.id, deterministicUuid('a-r'));
    expect(await repo.update({ ...c, arr: null, rowVersion: 2 }, 1, audit('u1', c.id))).toBe('OK');
    await repo.settlePendingAudit(c.id, deterministicUuid('u1'));
    expect((await repo.getById(c.id))?.arr).toBeNull();
    expect(
      await repo.update(
        { ...c, arr: 5_000_000 as Commitment['arr'], rowVersion: 3 },
        2,
        audit('u2', c.id),
      ),
    ).toBe('OK');
    expect((await repo.getById(c.id))?.arr).toBe(5_000_000);
  });
});

describe('settings.compareAndSet on SQL', () => {
  const at = instant('2026-12-16T09:00:00.000Z');

  it('creates from nothing exactly once, then only swaps from the expected value', async () => {
    const repo = new SqlSettingsRepository(createSqliteHarness().executor);
    expect(await repo.compareAndSet('k', null, '102', 'acct-1', at)).toBe(true);
    // A second "create from nothing" loses: the key already exists.
    expect(await repo.compareAndSet('k', null, '102', 'acct-2', at)).toBe(false);
    expect(await repo.compareAndSet('k', '101', '103', 'acct-2', at)).toBe(false);
    expect(await repo.get('k')).toBe('102');
    expect(await repo.compareAndSet('k', '102', '103', 'acct-2', at)).toBe(true);
    expect(await repo.get('k')).toBe('103');
  });

  it('allocates sequential, unique references through the real SQL statements', async () => {
    const h = createSqliteHarness();
    const deps = { ...makeWorld().deps, settings: new SqlSettingsRepository(h.executor) };
    const refs = await Promise.all(
      Array.from({ length: 5 }, () => allocateReference(deps, 'acct-editor-1')),
    );
    expect([...refs].sort()).toEqual(['C-101', 'C-102', 'C-103', 'C-104', 'C-105']);
    expect(
      h.raw('SELECT setting_value FROM settings WHERE setting_key = ?', [REFERENCE_COUNTER_KEY]),
    ).toEqual([{ setting_value: '106' }]);
  });
});

describe('evaluations.history on SQL', () => {
  const CID = deterministicUuid('history-commitment');
  function ev(seed: string, at: string, forecast: string, cid = CID): StoredEvaluation {
    return {
      id: deterministicUuid(seed),
      commitmentId: cid,
      computedAt: instant(at),
      forecastP50: null,
      forecastP85: null,
      forecastDate: dateOnly(forecast),
      slackDays: 1,
      status: 'ON_TRACK',
      method: 'EXPLICIT',
      inputsHash: 'b'.repeat(64),
      errorCode: null,
      errorDetail: null,
      snapshotJson: '{}',
    };
  }

  it('returns the newest first, limited, for one commitment only, ties broken by id', async () => {
    const repo = new SqlEvaluationRepository(createSqliteHarness().executor);
    await repo.append(ev('h1', '2026-12-01T09:00:00.000Z', '2027-01-10'));
    await repo.append(ev('h3', '2026-12-03T09:00:00.000Z', '2027-01-30'));
    await repo.append(ev('h2', '2026-12-02T09:00:00.000Z', '2027-01-20'));
    await repo.append(
      ev('other', '2026-12-04T09:00:00.000Z', '2027-02-01', deterministicUuid('x')),
    );
    const tieA = ev('tie-a', '2026-12-05T09:00:00.000Z', '2027-02-10');
    const tieB = ev('tie-b', '2026-12-05T09:00:00.000Z', '2027-02-11');
    await repo.append(tieA);
    await repo.append(tieB);

    const all = await repo.history(CID, 10);
    expect(all.map((e) => e.computedAt)).toEqual([
      '2026-12-05T09:00:00.000Z',
      '2026-12-05T09:00:00.000Z',
      '2026-12-03T09:00:00.000Z',
      '2026-12-02T09:00:00.000Z',
      '2026-12-01T09:00:00.000Z',
    ]);
    const [first, second] = all;
    expect([first?.id, second?.id]).toEqual([tieA.id, tieB.id].sort((a, b) => b.localeCompare(a)));
    expect((await repo.history(CID, 2)).map((e) => e.forecastDate)).toHaveLength(2);
    expect(await repo.history(deterministicUuid('nobody'), 5)).toEqual([]);
  });

  it('clamps the limit to 1..100', async () => {
    const h = createSqliteHarness();
    const repo = new SqlEvaluationRepository(h.executor);
    for (let i = 0; i < 3; i += 1)
      await repo.append(
        ev(`c${String(i)}`, `2026-12-0${String(i + 1)}T09:00:00.000Z`, '2027-01-10'),
      );
    expect(await repo.history(CID, 0)).toHaveLength(1);
    expect(await repo.history(CID, -5)).toHaveLength(1);
    expect(await repo.history(CID, 2.9)).toHaveLength(2);
    await repo.history(CID, 10_000);
    expect(h.statements.at(-1)?.sql).toMatch(/LIMIT 100$/);
  });
});
