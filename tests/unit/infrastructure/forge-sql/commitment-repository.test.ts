import { describe, expect, it } from 'vitest';

import { PersistenceError } from '../../../../src/application/errors';
import type { PageRequest } from '../../../../src/application/ports';
import { createAuditEvent } from '../../../../src/domain/audit/audit-event';
import type { AuditEvent } from '../../../../src/domain/audit/audit-event';
import type { Commitment } from '../../../../src/domain/commitments/commitment.entity';
import { deterministicUuid } from '../../../../src/domain/shared/ids';
import { SqlCommitmentRepository } from '../../../../src/infrastructure/forge-sql/commitment-repository';
import type { SqlExecutor } from '../../../../src/infrastructure/forge-sql/sql-executor';
import { instant } from '../../../helpers/builders';
import { commitmentIn } from '../../../helpers/commitments';
import { createSqliteHarness } from '../../../helpers/sqlite-executor';

function audit(seed: string, commitmentId: string): AuditEvent {
  const e = createAuditEvent({
    id: deterministicUuid(seed),
    commitmentId,
    type: 'COMMITMENT_UPDATED',
    actor: 'acct-editor-1',
    at: instant('2026-12-12T10:00:00.000Z'),
    before: { n: 1 },
    after: { n: 2 },
    correlationId: 'corr',
  });
  if (!e.ok) throw new Error('fixture');
  return e.value;
}

function make(n: number, patch: Partial<Commitment> = {}): Commitment {
  const base = commitmentIn('ACTIVE');
  const id = deterministicUuid(`c${String(n)}`);
  return { ...base, id, ...patch };
}

const PAGE: PageRequest = { limit: 50, offset: 0, sortBy: 'dueDate', direction: 'asc' };

async function repoWith(...commitments: Commitment[]) {
  const h = createSqliteHarness();
  const repo = new SqlCommitmentRepository(h.executor);
  for (const c of commitments) await repo.insert(c, audit(`a-${c.id}`, c.id));
  return { h, repo };
}

describe('insert / getById', () => {
  it('round-trips every field, including ARR as a BIGINT string and instants', async () => {
    const c = make(1, {
      arr: 9_007_199_254_740_991 as Commitment['arr'],
      activatedAt: instant('2026-05-01T09:00:00.000Z'),
    });
    const { repo } = await repoWith(c);
    expect(await repo.getById(c.id)).toEqual(c);
  });

  it('returns null for an unknown id', async () => {
    const { repo } = await repoWith();
    expect(await repo.getById(deterministicUuid('nope'))).toBeNull();
  });

  it('stores the audit event with the row in the same statement (no row without its event)', async () => {
    const c = make(1);
    const { h, repo } = await repoWith(c);
    const inserts = h.statements.filter((s) => s.sql.includes('INSERT INTO commitment'));
    expect(inserts).toHaveLength(1);
    expect((await repo.getPendingAudit(c.id))?.id).toBe(deterministicUuid(`a-${c.id}`));
  });

  it('a duplicate id is a DUPLICATE error, never silent success', async () => {
    const c = make(1);
    const { repo } = await repoWith(c);
    await expect(repo.insert(c, audit('x', c.id))).rejects.toMatchObject({ code: 'DUPLICATE' });
  });

  it('binds every value: hostile text cannot alter the statement', async () => {
    const hostile = "x'); DROP TABLE commitment; --";
    const c = make(1, { title: hostile, customerName: hostile });
    const { h, repo } = await repoWith(c);
    expect((await repo.getById(c.id))?.title).toBe(hostile);
    for (const s of h.statements) expect(s.sql).not.toContain('DROP TABLE commitment');
    expect(h.raw('SELECT COUNT(*) AS n FROM commitment')[0]).toEqual({ n: 1 });
  });

  it('a corrupt stored row fails loudly with table/column only (no value leaked)', async () => {
    const c = make(1);
    const { h, repo } = await repoWith(c);
    h.raw("UPDATE commitment SET lifecycle_state = 'BOGUS 24000000' WHERE id = ?", [c.id]);
    const error = await repo.getById(c.id).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PersistenceError);
    expect(
      JSON.stringify([(error as PersistenceError).message, (error as PersistenceError).context]),
    ).not.toContain('BOGUS');
  });
});

describe('update (compare-and-set + outbox)', () => {
  it('writes the change and the new audit event only when the version matches and nothing is pending', async () => {
    const c = make(1);
    const { repo } = await repoWith(c);
    await repo.settlePendingAudit(c.id, deterministicUuid(`a-${c.id}`));
    const next = { ...c, title: 'Renamed', rowVersion: 2 };
    const ev = audit('u1', c.id);
    expect(await repo.update(next, 1, ev)).toBe('OK');
    expect((await repo.getById(c.id))?.title).toBe('Renamed');
    expect((await repo.getPendingAudit(c.id))?.id).toBe(ev.id);
  });

  it('reports AUDIT_PENDING and changes nothing while an earlier event is unsettled', async () => {
    const c = make(1);
    const { repo } = await repoWith(c);
    const result = await repo.update({ ...c, title: 'X', rowVersion: 2 }, 1, audit('u1', c.id));
    expect(result).toBe('AUDIT_PENDING');
    expect((await repo.getById(c.id))?.title).toBe(c.title);
  });

  it('reports CONFLICT for a stale version and NOT_FOUND for a missing row', async () => {
    const c = make(1);
    const { repo } = await repoWith(c);
    await repo.settlePendingAudit(c.id, deterministicUuid(`a-${c.id}`));
    expect(await repo.update({ ...c, rowVersion: 6 }, 5, audit('u1', c.id))).toBe('CONFLICT');
    const ghost = make(99);
    expect(await repo.update({ ...ghost, rowVersion: 2 }, 1, audit('u2', ghost.id))).toBe(
      'NOT_FOUND',
    );
  });

  it('a writer holding an OLDER version loses even after the earlier change is fully settled', async () => {
    const c = make(1);
    const { repo } = await repoWith(c);
    await repo.settlePendingAudit(c.id, deterministicUuid(`a-${c.id}`));
    expect(await repo.update({ ...c, title: 'First', rowVersion: 2 }, 1, audit('u1', c.id))).toBe(
      'OK',
    );
    await repo.settlePendingAudit(c.id, deterministicUuid('u1'));
    // second writer still believes the row is at version 1
    expect(await repo.update({ ...c, title: 'Stale', rowVersion: 2 }, 1, audit('u2', c.id))).toBe(
      'CONFLICT',
    );
    expect((await repo.getById(c.id))?.title).toBe('First');
  });

  it('exactly one of two concurrent writers wins', async () => {
    const c = make(1);
    const { repo } = await repoWith(c);
    await repo.settlePendingAudit(c.id, deterministicUuid(`a-${c.id}`));
    const results = await Promise.all([
      repo.update({ ...c, title: 'A', rowVersion: 2 }, 1, audit('ua', c.id)),
      repo.update({ ...c, title: 'B', rowVersion: 2 }, 1, audit('ub', c.id)),
    ]);
    expect([...results].sort()).toEqual(['CONFLICT', 'OK']);
  });

  it('does not overwrite a concurrent evaluation result, unless the delivery cycle moved', async () => {
    const c = make(1, { riskStatus: 'UNKNOWN' });
    const { repo } = await repoWith(c);
    await repo.settlePendingAudit(c.id, deterministicUuid(`a-${c.id}`));
    expect(await repo.setRiskStatus(c.id, 'UNKNOWN', 'AT_RISK')).toBe('OK');

    // stale copy still says UNKNOWN; the same delivery cycle must not clobber AT_RISK
    expect(await repo.update({ ...c, title: 'T', rowVersion: 2 }, 1, audit('u1', c.id))).toBe('OK');
    expect((await repo.getById(c.id))?.riskStatus).toBe('AT_RISK');

    await repo.settlePendingAudit(c.id, deterministicUuid('u1'));
    const cycled = {
      ...c,
      rowVersion: 3,
      deliveryCycle: c.deliveryCycle + 1,
      riskStatus: 'UNKNOWN' as const,
    };
    expect(await repo.update(cycled, 2, audit('u2', c.id))).toBe('OK');
    expect((await repo.getById(c.id))?.riskStatus).toBe('UNKNOWN');
  });
});

describe('setRiskStatus', () => {
  it('is a compare-and-set on the cached status', async () => {
    const c = make(1, { riskStatus: 'UNKNOWN' });
    const { repo } = await repoWith(c);
    expect(await repo.setRiskStatus(c.id, 'UNKNOWN', 'WATCH')).toBe('OK');
    expect(await repo.setRiskStatus(c.id, 'UNKNOWN', 'AT_RISK')).toBe('CONFLICT');
    expect(await repo.setRiskStatus(deterministicUuid('ghost'), 'UNKNOWN', 'WATCH')).toBe(
      'NOT_FOUND',
    );
  });

  it('treats "0 changed rows, value already equal" as success (changed-rows drivers)', async () => {
    const c = make(1, { riskStatus: 'WATCH' });
    const { h } = await repoWith(c);
    const changedOnly: SqlExecutor = {
      query: (s, p) => h.executor.query(s, p),
      execute: async (s, p) => {
        const r = await h.executor.execute(s, p);
        return {
          affectedRows: s.startsWith('UPDATE commitment SET risk_status') ? 0 : r.affectedRows,
        };
      },
    };
    expect(
      await new SqlCommitmentRepository(changedOnly).setRiskStatus(c.id, 'WATCH', 'WATCH'),
    ).toBe('OK');
  });
});

describe('outbox settle / list', () => {
  it('clears only the event it copied, never a newer one', async () => {
    const c = make(1);
    const { repo } = await repoWith(c);
    const first = deterministicUuid(`a-${c.id}`);
    await repo.settlePendingAudit(c.id, first);
    await repo.update({ ...c, title: 'N', rowVersion: 2 }, 1, audit('u1', c.id));
    await repo.settlePendingAudit(c.id, first); // stale settle for the older event
    expect((await repo.getPendingAudit(c.id))?.id).toBe(deterministicUuid('u1'));
    await repo.settlePendingAudit(c.id, deterministicUuid('u1'));
    expect(await repo.getPendingAudit(c.id)).toBeNull();
  });

  it('rejects a non-uuid audit id before it reaches SQL', async () => {
    const { repo } = await repoWith();
    await expect(repo.settlePendingAudit('x', "%' OR 1=1 --")).rejects.toBeInstanceOf(
      PersistenceError,
    );
  });

  it('lists pending events oldest first with a limit', async () => {
    const a = make(1, { updatedAt: instant('2026-12-01T00:00:00.000Z') });
    const b = make(2, { updatedAt: instant('2026-12-02T00:00:00.000Z') });
    const { repo } = await repoWith(b, a);
    const all = await repo.listPendingAudits(10);
    expect(all.map((p) => p.commitmentId)).toEqual([a.id, b.id]);
    expect(await repo.listPendingAudits(1)).toHaveLength(1);
  });

  it('fails on a corrupt outbox value instead of dropping it', async () => {
    const c = make(1);
    const { h, repo } = await repoWith(c);
    h.raw("UPDATE commitment SET pending_audit = 'garbage' WHERE id = ?", [c.id]);
    await expect(repo.getPendingAudit(c.id)).rejects.toMatchObject({ code: 'CORRUPT_ROW' });
    await expect(repo.listPendingAudits(5)).rejects.toMatchObject({ code: 'CORRUPT_ROW' });
  });
});

describe('list: filtering, ordering, pagination', () => {
  const set = [
    make(1, {
      customerName: 'Beta',
      dueDate: '2027-02-01' as Commitment['dueDate'],
      riskStatus: 'ON_TRACK',
    }),
    make(2, {
      customerName: 'Alpha',
      dueDate: '2027-01-01' as Commitment['dueDate'],
      riskStatus: 'BREACHED',
    }),
    make(3, {
      customerName: 'Gamma',
      dueDate: '2027-01-01' as Commitment['dueDate'],
      riskStatus: 'AT_RISK',
      lifecycleState: 'DRAFT',
    }),
    make(4, {
      customerName: 'Delta',
      dueDate: '2027-03-01' as Commitment['dueDate'],
      riskStatus: 'UNKNOWN',
      isSynthetic: true,
    }),
  ];

  it('orders by due date with a stable id tie-break, both directions', async () => {
    const { repo } = await repoWith(...set);
    const asc = await repo.list({}, PAGE);
    const again = await repo.list({}, PAGE);
    expect(asc.items.map((c) => c.id)).toEqual(again.items.map((c) => c.id));
    expect(asc.items.map((c) => c.dueDate)).toEqual([
      '2027-01-01',
      '2027-01-01',
      '2027-02-01',
      '2027-03-01',
    ]);
    const tied = asc.items.slice(0, 2).map((c) => c.id);
    expect(tied).toEqual([...tied].sort());
    const desc = await repo.list({}, { ...PAGE, direction: 'desc' });
    expect(desc.items[0]?.dueDate).toBe('2027-03-01');
  });

  it('sorts by severity, name and update time', async () => {
    const { repo } = await repoWith(...set);
    const risk = await repo.list({}, { ...PAGE, sortBy: 'riskStatus' });
    expect(risk.items.map((c) => c.riskStatus)).toEqual([
      'BREACHED',
      'AT_RISK',
      'UNKNOWN',
      'ON_TRACK',
    ]);
    const name = await repo.list({}, { ...PAGE, sortBy: 'customerName' });
    expect(name.items.map((c) => c.customerName)).toEqual(['Alpha', 'Beta', 'Delta', 'Gamma']);
    expect((await repo.list({}, { ...PAGE, sortBy: 'updatedAt' })).items).toHaveLength(4);
  });

  it('filters by lifecycle, risk, owner, customer, due window and synthetic flag', async () => {
    const { repo } = await repoWith(...set);
    expect((await repo.list({ lifecycle: ['DRAFT'] }, PAGE)).items.map((c) => c.id)).toEqual([
      set[2]?.id,
    ]);
    expect((await repo.list({ riskStatus: ['BREACHED', 'AT_RISK'] }, PAGE)).total).toBe(2);
    expect((await repo.list({ ownerAccountId: 'acct-owner-1' }, PAGE)).total).toBe(4);
    expect((await repo.list({ ownerAccountId: 'someone-else' }, PAGE)).total).toBe(0);
    expect(
      (await repo.list({ dueFrom: '2027-02-01' as never, dueTo: '2027-02-28' as never }, PAGE))
        .total,
    ).toBe(1);
    expect((await repo.list({ includeSynthetic: false }, PAGE)).total).toBe(3);
    expect((await repo.list({ customerKey: set[0]?.customerKey ?? '' }, PAGE)).total).toBe(4);
  });

  it('an empty filter list matches nothing, rather than everything', async () => {
    const { repo } = await repoWith(...set);
    expect(await repo.list({ lifecycle: [] }, PAGE)).toEqual({ items: [], total: 0 });
  });

  it('pages without overlap or gaps and reports the unpaged total', async () => {
    const { repo } = await repoWith(...set);
    const p1 = await repo.list({}, { ...PAGE, limit: 3 });
    const p2 = await repo.list({}, { ...PAGE, limit: 3, offset: 3 });
    expect(p1.total).toBe(4);
    expect([...p1.items, ...p2.items].map((c) => c.id).sort()).toEqual(set.map((c) => c.id).sort());
    expect(p2.items).toHaveLength(1);
  });

  it('rejects non-integer paging and clamps oversize limits', async () => {
    const { repo, h } = await repoWith(...set);
    await expect(repo.list({}, { ...PAGE, limit: 1.5 })).rejects.toBeInstanceOf(PersistenceError);
    await repo.list({}, { ...PAGE, limit: 99_999 });
    expect(h.statements.some((s) => s.sql.includes('LIMIT 200 OFFSET 0'))).toBe(true);
  });

  it('never interpolates filter values into the SQL text', async () => {
    const { repo, h } = await repoWith(...set);
    await repo.list(
      { ownerAccountId: "o'; DROP TABLE commitment;--", lifecycle: ['ACTIVE'] },
      PAGE,
    );
    for (const s of h.statements) expect(s.sql).not.toContain('DROP TABLE');
  });

  it('listOpen is keyset-paginated over open states only', async () => {
    const { repo } = await repoWith(...set);
    const first = await repo.listOpen(null, 2);
    expect(first).toHaveLength(2);
    const rest = await repo.listOpen(first[1]?.id ?? null, 10);
    expect(rest.every((c) => c.lifecycleState === 'ACTIVE')).toBe(true);
    expect(first.length + rest.length).toBe(3); // the DRAFT is excluded
  });
});
