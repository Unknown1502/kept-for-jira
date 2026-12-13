/**
 * The real application use cases running on the real SQL repositories (over SQLite, see
 * tests/helpers/sqlite-executor.ts for what that does and does not prove). Jira-facing ports stay
 * fakes: those adapters belong to Slice 3.
 */
import { describe, expect, it } from 'vitest';

import { getAuditHistory } from '../../../../src/application/audit-history';
import { loadDemoData, resetDemoData } from '../../../../src/application/demo-environment';
import {
  activateCommitment,
  createCommitment,
  getCommitment,
  linkIssue,
  listCommitments,
  renegotiateCommitment,
  updateCommitment,
  waiveCommitment,
} from '../../../../src/application/ledger-service';
import { demoCommitmentId, seedDemoScenario } from '../../../../src/application/seed';
import {
  getSettings,
  settlePendingSettings,
  updateSettings,
} from '../../../../src/application/settings-service';
import { flushPendingAudits } from '../../../../src/application/support';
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
import { ADMIN, EDITOR, VIEWER } from '../../../helpers/scenario';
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
    const seeded = await seedDemoScenario(world.deps, ADMIN, 'acct-owner-1');
    expect(seeded.ok).toBe(true);
    const list = await listCommitments(world.deps, VIEWER, { limit: 100 });
    expect(list.ok && list.value.items.length).toBeGreaterThan(0);
    const text = JSON.stringify(list);
    expect(text).not.toMatch(/"arr"/);
    expect(list.ok && Object.keys(list.value)).toEqual(['items', 'total']);
    const first = list.ok ? list.value.items[0] : undefined;
    const detail = await getCommitment(world.deps, VIEWER, first?.id ?? '');
    expect(JSON.stringify(detail)).not.toMatch(/arr|Beforejson|beforeJson|afterJson/);

    const asEditor = await listCommitments(world.deps, EDITOR, { limit: 100 });
    // Editors get per-row ARR from SQL too, but never a summed exposure total.
    expect(JSON.stringify(asEditor)).toMatch(/"arr":\d+/);
    expect(asEditor.ok && Object.keys(asEditor.value)).toEqual(['items', 'total']);
  });

  it('seeding twice creates each demo row once', async () => {
    const { world, h } = sqlWorld();
    await seedDemoScenario(world.deps, ADMIN, 'acct-owner-1');
    const second = await seedDemoScenario(world.deps, ADMIN, 'acct-owner-1');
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

describe('redo-log audits on SQL (ADR 0007)', () => {
  it('a link write that fails after the event is stored is redone by the repair: one link row, one event', async () => {
    const { world, h } = sqlWorld();
    world.behaviour.resolvable.set('PLAT-12', { issueId: '10001', issueKey: 'PLAT-12' });
    const created = await createCommitment(world.deps, EDITOR, input);
    if (!created.ok) throw new Error('fixture');
    const realLinks = world.deps.links;
    let failing = true;
    (world.deps as { links: typeof realLinks }).links = {
      ...realLinks,
      add: (l) => (failing ? Promise.reject(new Error('tidb timeout')) : realLinks.add(l)),
      remove: (c, i, by, at) => realLinks.remove(c, i, by, at),
      listActive: (c) => realLinks.listActive(c),
      commitmentIdsForIssue: (i) => realLinks.commitmentIdsForIssue(i),
    };
    await expect(
      linkIssue(world.deps, EDITOR, created.value.id, 'PLAT-12', 'PRIMARY'),
    ).rejects.toThrow();
    expect(h.raw('SELECT COUNT(*) AS n FROM commitment_link')[0]).toEqual({ n: 0 });
    expect(h.raw("SELECT COUNT(*) AS n FROM audit_event WHERE type = 'LINK_ADDED'")[0]).toEqual({
      n: 0,
    });
    expect(
      h.raw('SELECT COUNT(*) AS n FROM commitment WHERE pending_audit IS NOT NULL')[0],
    ).toEqual({ n: 1 });

    failing = false;
    expect(await flushPendingAudits(world.deps)).toEqual({ settled: 1, failed: 0 });
    expect(await flushPendingAudits(world.deps)).toEqual({ settled: 0, failed: 0 });
    expect(h.raw('SELECT COUNT(*) AS n FROM commitment_link WHERE removed_at IS NULL')[0]).toEqual({
      n: 1,
    });
    expect(h.raw("SELECT COUNT(*) AS n FROM audit_event WHERE type = 'LINK_ADDED'")[0]).toEqual({
      n: 1,
    });
  });

  it('settings: slot claimed first, redone on repair, audited once, nothing left behind', async () => {
    const { world, h } = sqlWorld();
    const realSettings = world.deps.settings;
    let failing = true;
    (world.deps as { settings: typeof realSettings }).settings = {
      ...realSettings,
      get: (k) => realSettings.get(k),
      set: (k, v, a, t) =>
        failing ? Promise.reject(new Error('tidb timeout')) : realSettings.set(k, v, a, t),
      claimPendingAudit: (e) => realSettings.claimPendingAudit(e),
      getPendingAudit: () => realSettings.getPendingAudit(),
      clearPendingAudit: (id) => realSettings.clearPendingAudit(id),
    };
    const r = await updateSettings(world.deps, { accountId: 'acct-admin-1' }, { currency: 'EUR' });
    expect(r.ok).toBe(false);
    expect(
      h.raw("SELECT COUNT(*) AS n FROM settings WHERE setting_key = '_pending_audit'")[0],
    ).toEqual({ n: 1 });

    failing = false;
    expect(await settlePendingSettings(world.deps)).toBe(true);
    expect(await settlePendingSettings(world.deps)).toBe(true);
    expect(
      h.raw("SELECT setting_value AS v FROM settings WHERE setting_key = 'currency'")[0],
    ).toEqual({ v: 'EUR' });
    expect(
      h.raw("SELECT COUNT(*) AS n FROM audit_event WHERE type = 'SETTINGS_CHANGED'")[0],
    ).toEqual({ n: 1 });
    expect(
      h.raw("SELECT COUNT(*) AS n FROM settings WHERE setting_key = '_pending_audit'")[0],
    ).toEqual({ n: 0 });
  });

  it('the settings slot admits one claimant and clears only its own event', async () => {
    const { world } = sqlWorld();
    const repo = world.deps.settings;
    const ev = (id: string) => ({
      id: id as never,
      commitmentId: null,
      type: 'SETTINGS_CHANGED' as const,
      actor: 'acct-admin-1',
      at: '2027-01-01T00:00:00.000Z' as never,
      beforeJson: null,
      afterJson: '{"changes":{}}',
      correlationId: 'c',
    });
    const a = '11111111-1111-4111-8111-111111111111';
    const b = '22222222-2222-4222-8222-222222222222';
    expect(await repo.claimPendingAudit(ev(a))).toBe(true);
    expect(await repo.claimPendingAudit(ev(b))).toBe(false);
    await repo.clearPendingAudit(b);
    expect((await repo.getPendingAudit())?.id).toBe(a);
    await repo.clearPendingAudit(a);
    expect(await repo.getPendingAudit()).toBeNull();
  });
});

describe('demo environment on SQL repositories (P0-3, ADR 0011)', () => {
  const count = (h: ReturnType<typeof createSqliteHarness>, where: string): unknown =>
    h.raw(`SELECT COUNT(*) AS n FROM commitment WHERE ${where}`)[0];

  function demoSqlWorld() {
    const sw = sqlWorld();
    for (const [key, id] of [
      ['PLAT-12', '10001'],
      ['PLAT-20', '10020'],
      ['PLAT-31', '10031'],
    ] as const) {
      sw.world.behaviour.resolvable.set(key, { issueId: id, issueKey: key });
    }
    return sw;
  }

  it('deleteSynthetic never removes a genuine row, nor one with an unsettled change', async () => {
    const { world, h } = demoSqlWorld();
    const repo = new SqlCommitmentRepository(h.executor);
    const real = await createCommitment(world.deps, EDITOR, input);
    if (!real.ok) throw new Error(real.error.message);
    expect(await repo.deleteSynthetic(real.value.id)).toBe(false);
    expect(count(h, 'is_synthetic = 0')).toEqual({ n: 1 });

    await seedDemoScenario(world.deps, ADMIN, 'acct-owner-1');
    const id = demoCommitmentId('C-102');
    h.raw("UPDATE commitment SET pending_audit = '{}' WHERE id = ?", [id]);
    expect(await repo.deleteSynthetic(id)).toBe(false);
    h.raw('UPDATE commitment SET pending_audit = NULL WHERE id = ?', [id]);
    expect(await repo.deleteSynthetic(id)).toBe(true);
    expect(await repo.getById(id)).toBeNull();
  });

  it('listByReference returns every row holding a reference', async () => {
    const { world, h } = demoSqlWorld();
    await seedDemoScenario(world.deps, ADMIN, 'acct-owner-1');
    const repo = new SqlCommitmentRepository(h.executor);
    const rows = await repo.listByReference('C-104');
    expect(rows.map((c) => c.id)).toEqual([demoCommitmentId('C-104')]);
    expect(await repo.listByReference('C-999')).toEqual([]);
  });

  it('load x3, reset, reload: five rows, then none, then five under new ids; genuine row kept', async () => {
    const { world, h } = demoSqlWorld();
    for (let i = 0; i < 3; i += 1) expect((await loadDemoData(world.deps, ADMIN)).ok).toBe(true);
    expect(count(h, 'is_synthetic = 1')).toEqual({ n: 5 });
    expect(h.raw('SELECT COUNT(*) AS n FROM commitment_link WHERE removed_at IS NULL')[0]).toEqual({
      n: 4,
    });
    const real = await createCommitment(world.deps, EDITOR, input);
    if (!real.ok) throw new Error(real.error.message);
    expect(real.value.reference).toBe('C-106');

    const reset = await resetDemoData(world.deps, ADMIN, { confirm: true });
    expect(reset.ok && reset.value.outcome).toBe('RESET');
    expect(count(h, 'is_synthetic = 1')).toEqual({ n: 0 });
    expect(count(h, 'is_synthetic = 0')).toEqual({ n: 1 });
    expect(
      h.raw("SELECT COUNT(*) AS n FROM audit_event WHERE type = 'DEMO_RECORD_REMOVED'")[0],
    ).toEqual({ n: 5 });

    expect((await loadDemoData(world.deps, ADMIN)).ok).toBe(true);
    expect(count(h, 'is_synthetic = 1')).toEqual({ n: 5 });
    expect(h.raw('SELECT id FROM commitment WHERE reference = ?', ['C-101'])).toEqual([
      { id: demoCommitmentId('C-101', 1) },
    ]);
  });

  it('the demo clock date is stored in SQL and read back by a new repository instance', async () => {
    const { world, h } = demoSqlWorld();
    await updateSettings(world.deps, ADMIN, { demoClockDate: '2026-12-16' });
    const fresh = { ...world.deps, settings: new SqlSettingsRepository(h.executor) };
    const r = await getSettings(fresh, ADMIN);
    expect(r.ok && r.value.demoClockDate).toBe('2026-12-16');
  });
});
