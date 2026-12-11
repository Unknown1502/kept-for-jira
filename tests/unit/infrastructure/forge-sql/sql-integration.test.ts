/**
 * The real application use cases running on the real SQL repositories (over SQLite, see
 * tests/helpers/sqlite-executor.ts for what that does and does not prove). Jira-facing ports stay
 * fakes: those adapters belong to Slice 3.
 */
import { describe, expect, it } from 'vitest';

import { getAuditHistory } from '../../../../src/application/audit-history';
import {
  activateCommitment,
  createCommitment,
  getCommitment,
  listCommitments,
  renegotiateCommitment,
  updateCommitment,
  waiveCommitment,
} from '../../../../src/application/ledger-service';
import { seedDemoScenario } from '../../../../src/application/seed';
import { dailySweep } from '../../../../src/application/sweep';
import {
  SqlAcceptanceRepository,
  SqlAuditRepository,
  SqlEvaluationRepository,
  SqlLinkRepository,
  SqlNotificationLedger,
  SqlSettingsRepository,
} from '../../../../src/infrastructure/forge-sql/ledger-repositories';
import { SqlCommitmentRepository } from '../../../../src/infrastructure/forge-sql/commitment-repository';
import { makeWorld } from '../../../helpers/fakes';
import type { FakeWorld } from '../../../helpers/fakes';
import { EDITOR, VIEWER } from '../../../helpers/scenario';
import { createSqliteHarness } from '../../../helpers/sqlite-executor';

function sqlWorld(): { world: FakeWorld; h: ReturnType<typeof createSqliteHarness> } {
  const world = makeWorld();
  const h = createSqliteHarness();
  Object.assign(world.deps, {
    commitments: new SqlCommitmentRepository(h.executor),
    links: new SqlLinkRepository(h.executor),
    evaluations: new SqlEvaluationRepository(h.executor),
    audit: new SqlAuditRepository(h.executor),
    notifications: new SqlNotificationLedger(h.executor),
    acceptances: new SqlAcceptanceRepository(h.executor),
    settings: new SqlSettingsRepository(h.executor),
  });
  return { world, h };
}

const input = {
  customerName: 'Acme Health (demo)',
  title: 'Scheduled PDF reports',
  dueDate: '2027-01-31',
  arr: 24_000_000,
  ownerAccountId: 'acct-owner-1',
  consequence: 'Termination right if late',
  sourceRef: 'MSA 4.2',
};

describe('ledger use cases on SQL repositories', () => {
  it('create -> activate -> renegotiate -> waive leaves one audit row per change, in order, none pending', async () => {
    const { world, h } = sqlWorld();
    const created = await createCommitment(world.deps, EDITOR, input);
    if (!created.ok) throw new Error(created.error.message);
    const active = await activateCommitment(
      world.deps,
      EDITOR,
      created.value.id,
      created.value.rowVersion,
    );
    if (!active.ok) throw new Error(active.error.message);
    const moved = await renegotiateCommitment(
      world.deps,
      EDITOR,
      created.value.id,
      active.value.rowVersion,
      {
        newDueDate: '2027-03-31',
        reason: 'Scope change agreed with the customer',
      },
    );
    if (!moved.ok) throw new Error(moved.error.message);
    const waived = await waiveCommitment(
      world.deps,
      EDITOR,
      created.value.id,
      moved.value.rowVersion,
      'Customer cancelled',
    );
    expect(waived.ok).toBe(true);

    const rows = h.raw('SELECT type FROM audit_event ORDER BY at, rowid');
    expect(rows.map((r) => r['type'])).toEqual([
      'COMMITMENT_CREATED',
      'COMMITMENT_ACTIVATED',
      'COMMITMENT_RENEGOTIATED',
      'COMMITMENT_WAIVED',
    ]);
    expect(
      h.raw('SELECT COUNT(*) AS n FROM commitment WHERE pending_audit IS NOT NULL')[0],
    ).toEqual({ n: 0 });

    const history = await getAuditHistory(world.deps, EDITOR, created.value.id);
    const reneg = history.ok
      ? history.value.find((e) => e.type === 'COMMITMENT_RENEGOTIATED')
      : undefined;
    expect(reneg?.beforeJson).toContain('2027-01-31'); // original promise preserved
    expect(reneg?.afterJson).toContain('2027-03-31');
  });

  it('a stale concurrent edit is a CONFLICT and writes no audit event', async () => {
    const { world, h } = sqlWorld();
    const created = await createCommitment(world.deps, EDITOR, input);
    if (!created.ok) throw new Error('fixture');
    const [a, b] = await Promise.all([
      updateCommitment(world.deps, EDITOR, created.value.id, 1, { consequence: 'A' }),
      updateCommitment(world.deps, EDITOR, created.value.id, 1, { consequence: 'B' }),
    ]);
    expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1);
    expect(
      h.raw("SELECT COUNT(*) AS n FROM audit_event WHERE type = 'COMMITMENT_UPDATED'")[0],
    ).toEqual({ n: 1 });
  });

  it('an audit-table failure leaves the event in the outbox, visible in history, and the sweep repairs it', async () => {
    const { world, h } = sqlWorld();
    world.behaviour.auditAppendFails = true;
    const real = world.deps.audit;
    // simulate the audit write failing while the commitment write succeeds
    (world.deps as { audit: typeof real }).audit = {
      append: () => Promise.reject(new Error('tidb timeout')),
      listByCommitment: (id, n) => real.listByCommitment(id, n),
    };
    const created = await createCommitment(world.deps, EDITOR, input);
    if (!created.ok) throw new Error('fixture');
    expect(h.raw('SELECT COUNT(*) AS n FROM audit_event')[0]).toEqual({ n: 0 });
    expect(
      h.raw('SELECT COUNT(*) AS n FROM commitment WHERE pending_audit IS NOT NULL')[0],
    ).toEqual({ n: 1 });
    const visible = await getCommitment(world.deps, EDITOR, created.value.id);
    expect(visible.ok && visible.value.history.map((e) => e.type)).toEqual(['COMMITMENT_CREATED']);

    (world.deps as { audit: typeof real }).audit = real;
    const sweep = await dailySweep(world.deps, 'corr');
    expect(sweep.auditsSettled).toBe(1);
    expect(h.raw('SELECT COUNT(*) AS n FROM audit_event')[0]).toEqual({ n: 1 });
    expect(
      h.raw('SELECT COUNT(*) AS n FROM commitment WHERE pending_audit IS NOT NULL')[0],
    ).toEqual({ n: 0 });
  });

  it('non-editors never receive ARR from SQL-backed reads', async () => {
    const { world } = sqlWorld();
    const seeded = await seedDemoScenario(world.deps, EDITOR, 'acct-owner-1');
    expect(seeded.ok).toBe(true);
    const list = await listCommitments(world.deps, VIEWER, { limit: 100 });
    expect(list.ok && list.value.items.length).toBeGreaterThan(0);
    const text = JSON.stringify(list);
    expect(text).not.toMatch(/"arr"/);
    expect(list.ok && list.value.exposure).toBeUndefined();
    const first = list.ok ? list.value.items[0] : undefined;
    const detail = await getCommitment(world.deps, VIEWER, first?.id ?? '');
    expect(JSON.stringify(detail)).not.toMatch(/arr|Beforejson|beforeJson|afterJson/);

    const asEditor = await listCommitments(world.deps, EDITOR, { limit: 100 });
    expect(asEditor.ok && asEditor.value.exposure).toBeDefined();
  });

  it('seeding twice creates each demo row once', async () => {
    const { world, h } = sqlWorld();
    await seedDemoScenario(world.deps, EDITOR, 'acct-owner-1');
    const second = await seedDemoScenario(world.deps, EDITOR, 'acct-owner-1');
    expect(second.ok && second.value.created).toHaveLength(0);
    expect(h.raw('SELECT COUNT(*) AS n FROM commitment')[0]).toEqual({ n: 5 });
    expect(h.raw('SELECT COUNT(*) AS n FROM commitment WHERE is_synthetic = 1')[0]).toEqual({
      n: 5,
    });
  });

  it('every statement the use cases issue is parameterised (no ARR or free text in SQL text)', async () => {
    const { world, h } = sqlWorld();
    await createCommitment(world.deps, EDITOR, { ...input, title: "Quote ' and 24000000 test" });
    for (const s of h.statements) {
      expect(s.sql).not.toContain('24000000');
      expect(s.sql).not.toContain('Quote');
    }
  });
});
