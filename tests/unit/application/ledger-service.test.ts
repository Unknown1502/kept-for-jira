import { describe, expect, it } from 'vitest';

import {
  activateCommitment,
  createCommitment,
  getCommitment,
  linkIssue,
  listCommitments,
  MIN_WAIVER_REASON,
  renegotiateCommitment,
  unlinkIssue,
  updateCommitment,
  waiveCommitment,
} from '../../../src/application/ledger-service';
import { makeWorld, patchCommitment } from '../../helpers/fakes';
import { activeLinkedCommitment, EDITOR, VIEWER } from '../../helpers/scenario';

const validInput = {
  customerName: 'Initech (demo)',
  title: 'Multi-currency invoicing',
  dueDate: '2027-03-01',
  arr: 9_500_000,
  ownerAccountId: 'acct-owner-1',
};

describe('authorization and ARR redaction (security boundary)', () => {
  it('rejects every write from a non-editor, server side', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    const v = commitment.rowVersion;
    const attempts = await Promise.all([
      createCommitment(world.deps, VIEWER, validInput),
      updateCommitment(world.deps, VIEWER, commitment.id, v, { title: 'x' }),
      activateCommitment(world.deps, VIEWER, commitment.id, v),
      waiveCommitment(world.deps, VIEWER, commitment.id, v, 'because'),
      renegotiateCommitment(world.deps, VIEWER, commitment.id, v, {
        newDueDate: '2027-04-01',
        reason: 'r',
      }),
      linkIssue(world.deps, VIEWER, commitment.id, 'PLAT-12', 'PRIMARY'),
      unlinkIssue(world.deps, VIEWER, commitment.id, '10001'),
    ]);
    for (const r of attempts) {
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error.code).toBe('FORBIDDEN');
    }
  });

  it('non-editors never receive ARR, description or contract reference: key absent, not null', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    const list = await listCommitments(world.deps, VIEWER, {});
    expect(list.ok).toBe(true);
    if (!list.ok) return;
    const serialised = JSON.stringify(list.value);
    expect(serialised).not.toContain('arr');
    expect(serialised).not.toContain('24000000');
    expect(serialised).not.toContain('MSA 4.2');
    expect(Object.keys(list.value)).toEqual(['items', 'total']);
    const item = list.value.items[0];
    expect(item).toBeDefined();
    expect(Object.prototype.hasOwnProperty.call(item, 'arr')).toBe(false);
    expect(item).toMatchObject({ id: commitment.id, title: 'Scheduled PDF reports' });

    const detail = await getCommitment(world.deps, VIEWER, commitment.id);
    expect(detail.ok).toBe(true);
    if (detail.ok) {
      expect(JSON.stringify(detail.value)).not.toContain('24000000');
      // audit payloads can contain ARR, so non-editors get only type/actor/time
      expect(detail.value.history.every((h) => !('afterJson' in h))).toBe(true);
    }
  });

  it('editors receive ARR per row but never a summed exposure total (v2 rule)', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    patchCommitment(world, commitment.id, { riskStatus: 'AT_RISK' });
    const list = await listCommitments(world.deps, EDITOR, {});
    if (!list.ok) throw new Error(list.error.message);
    expect(list.value.items[0]).toMatchObject({ arr: 24_000_000 });
    // Only the page and its count: no exposure, exposedArr or any other ARR aggregate.
    expect(Object.keys(list.value)).toEqual(['items', 'total']);
    expect(JSON.stringify(list.value)).not.toMatch(/exposure|exposed/i);
  });

  it('fails closed when the editor-group lookup itself fails', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    world.behaviour.editorCheckThrows = true;
    const r = await updateCommitment(world.deps, EDITOR, commitment.id, commitment.rowVersion, {
      title: 'x',
    });
    expect(r.ok).toBe(false);
    const list = await listCommitments(world.deps, EDITOR, {});
    expect(list.ok && 'arr' in (list.value.items[0] ?? {})).toBe(false);
    const logged = world.logs.find((l) => l.event === 'authz.editor_check_failed');
    expect(logged).toBeDefined();
    // ADR 0024: the failing account is not written to the log.
    expect(Object.keys(logged?.fields ?? {})).not.toContain('accountId');
    expect(JSON.stringify(logged)).not.toContain(EDITOR.accountId);
  });

  it('never logs ARR or free text', async () => {
    const { world } = await activeLinkedCommitment();
    expect(JSON.stringify(world.logs)).not.toContain('24000000');
    expect(JSON.stringify(world.logs)).not.toContain('Scheduled PDF reports');
  });
});

describe('create / update / concurrency', () => {
  it('creates a DRAFT with an audit event and defaults', async () => {
    const world = makeWorld();
    const r = await createCommitment(world.deps, EDITOR, validInput);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value).toMatchObject({
      lifecycleState: 'DRAFT',
      riskStatus: 'UNKNOWN',
      rowVersion: 1,
    });
    expect(world.audit.map((a) => a.type)).toEqual(['COMMITMENT_CREATED']);
  });

  it('rejects malformed input without throwing and without writing', async () => {
    const world = makeWorld();
    for (const bad of [
      null,
      'x',
      [],
      { ...validInput, dueDate: '2027-02-30' },
      { ...validInput, arr: -1 },
      { ...validInput, arr: 1.5 },
    ]) {
      const r = await createCommitment(world.deps, EDITOR, bad);
      expect(r.ok).toBe(false);
    }
    expect(world.commitments.size).toBe(0);
    expect(world.audit).toHaveLength(0);
  });

  it('a stale edit is a CONFLICT and changes nothing (optimistic concurrency)', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    const first = await updateCommitment(world.deps, EDITOR, commitment.id, commitment.rowVersion, {
      consequence: 'A',
    });
    expect(first.ok).toBe(true);
    const stale = await updateCommitment(world.deps, EDITOR, commitment.id, commitment.rowVersion, {
      consequence: 'B',
    });
    expect(stale.ok).toBe(false);
    if (!stale.ok) expect(stale.error.code).toBe('CONFLICT');
    expect(world.commitments.get(commitment.id)?.consequence).toBe('A');
  });

  it('two concurrent edits from the same version: exactly one wins', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    const results = await Promise.all([
      updateCommitment(world.deps, EDITOR, commitment.id, commitment.rowVersion, {
        consequence: 'A',
      }),
      updateCommitment(world.deps, EDITOR, commitment.id, commitment.rowVersion, {
        consequence: 'B',
      }),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
  });

  it('activation enqueues a recompute; a lost enqueue does not fail the save', async () => {
    const world = makeWorld();
    const created = await createCommitment(world.deps, EDITOR, validInput);
    if (!created.ok) throw new Error('fixture');
    world.behaviour.queueFails = true;
    const r = await activateCommitment(world.deps, EDITOR, created.value.id, 1);
    expect(r.ok).toBe(true);
    expect(world.logs.some((l) => l.event === 'recompute.enqueue_failed')).toBe(true);
  });
});

describe('renegotiation and waiver (history preserved)', () => {
  it('renegotiation records old and new date and the reason, and re-evaluates', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    world.queued.length = 0;
    const r = await renegotiateCommitment(
      world.deps,
      EDITOR,
      commitment.id,
      commitment.rowVersion,
      {
        newDueDate: '2027-03-15',
        reason: 'Customer agreed to a later date',
      },
    );
    expect(r.ok && r.value.dueDate).toBe('2027-03-15');
    const event = world.audit.find((a) => a.type === 'COMMITMENT_RENEGOTIATED');
    expect(event?.beforeJson).toContain('2027-01-31');
    expect(event?.afterJson).toContain('2027-03-15');
    expect(event?.afterJson).toContain('Customer agreed');
    expect(event?.actor).toBe(EDITOR.accountId);
    expect(world.queued.map((q) => q.reason)).toContain('edited');
  });

  it('renegotiation without a reason is rejected and nothing changes', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    const r = await renegotiateCommitment(
      world.deps,
      EDITOR,
      commitment.id,
      commitment.rowVersion,
      {
        newDueDate: '2027-03-15',
        reason: '  ',
      },
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('REASON_REQUIRED');
    expect(world.commitments.get(commitment.id)?.dueDate).toBe('2027-01-31');
  });

  it('waiving needs a reason, keeps the record, and is terminal', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    const noReason = await waiveCommitment(
      world.deps,
      EDITOR,
      commitment.id,
      commitment.rowVersion,
      '',
    );
    expect(noReason.ok).toBe(false);
    const waived = await waiveCommitment(
      world.deps,
      EDITOR,
      commitment.id,
      commitment.rowVersion,
      'Scope removed by customer',
    );
    expect(waived.ok && waived.value.lifecycleState).toBe('WAIVED');
    expect(world.commitments.has(commitment.id)).toBe(true);
    expect(
      world.audit.some(
        (a) => a.type === 'COMMITMENT_WAIVED' && (a.afterJson ?? '').includes('Scope removed'),
      ),
    ).toBe(true);
    const again = await updateCommitment(
      world.deps,
      EDITOR,
      commitment.id,
      waived.ok ? waived.value.rowVersion : 0,
      { title: 'x' },
    );
    expect(again.ok).toBe(false);
  });

  it('waiver reason boundary: 14 trimmed characters refused, 15 accepted, padding does not count', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    const attempt = (reason: unknown) =>
      waiveCommitment(world.deps, EDITOR, commitment.id, commitment.rowVersion, reason);
    const fourteen = 'a'.repeat(MIN_WAIVER_REASON - 1);
    for (const reason of [fourteen, `   ${fourteen}   `, `\t${fourteen}\n`, 15, null, undefined]) {
      const r = await attempt(reason);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error).toMatchObject({ code: 'VALIDATION_FAILED', field: 'reason' });
    }
    // Nothing was written by any refused attempt.
    expect(world.commitments.get(commitment.id)?.lifecycleState).toBe('ACTIVE');
    expect(world.audit.some((a) => a.type === 'COMMITMENT_WAIVED')).toBe(false);

    const accepted = await attempt('b'.repeat(MIN_WAIVER_REASON));
    expect(accepted.ok && accepted.value.lifecycleState).toBe('WAIVED');
  });
});

describe('links', () => {
  it('rejects malformed keys, unknown roles, inaccessible and missing issues', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    world.behaviour.resolvable.set('SEC-1', 'PERMISSION_DENIED');
    for (const [key, role] of [
      ['plat-12', 'PRIMARY'],
      ['PLAT-12', 'OWNER'],
      ['SEC-1', 'PRIMARY'],
      ['NOPE-9', 'PRIMARY'],
    ] as const) {
      const r = await linkIssue(world.deps, EDITOR, commitment.id, key, role);
      expect(r.ok).toBe(false);
    }
  });

  it('linking is idempotent and audited; unlinking is a soft, audited removal', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    const again = await linkIssue(world.deps, EDITOR, commitment.id, 'PLAT-12', 'PRIMARY');
    expect(again.ok).toBe(true);
    expect([...world.links.values()].filter((l) => l.removedAt === null)).toHaveLength(1);
    const removed = await unlinkIssue(world.deps, EDITOR, commitment.id, '10001');
    expect(removed.ok).toBe(true);
    expect(world.links.size).toBe(1);
    expect(world.audit.some((a) => a.type === 'LINK_REMOVED')).toBe(true);
    const twice = await unlinkIssue(world.deps, EDITOR, commitment.id, '10001');
    expect(twice.ok).toBe(false);
  });
});

describe('ledger views, filters and sorting', () => {
  it('presets select the expected lifecycle/risk slices', async () => {
    const { world } = await activeLinkedCommitment();
    const make = async (title: string, riskStatus: string, lifecycle: string) => {
      const c = await createCommitment(world.deps, EDITOR, { ...validInput, title });
      if (!c.ok) throw new Error('fixture');
      patchCommitment(world, c.value.id, {
        lifecycleState: lifecycle as never,
        riskStatus: riskStatus as never,
      });
    };
    await make('Risky', 'AT_RISK', 'ACTIVE');
    await make('Late', 'BREACHED', 'ACTIVE');
    await make('Done', 'DELIVERED', 'FULFILLED');
    await make('Mystery', 'UNKNOWN', 'ACTIVE');
    const titles = async (preset: string) => {
      const r = await listCommitments(world.deps, EDITOR, { preset });
      return r.ok ? r.value.items.map((i) => i.title).sort() : [];
    };
    expect(await titles('at-risk')).toEqual(['Risky']);
    expect(await titles('breached')).toEqual(['Late']);
    expect(await titles('fulfilled')).toEqual(['Done']);
    expect(await titles('unknown')).toEqual(['Mystery', 'Scheduled PDF reports']);
    expect((await titles('active')).length).toBe(4);
    expect((await titles('active')).includes('Done')).toBe(false);
    expect((await titles('all')).length).toBe(5);
    expect((await listCommitments(world.deps, EDITOR, { preset: 'nonsense' })).ok).toBe(false);
    // Inherited Object.prototype names are not views.
    for (const preset of ['constructor', 'toString', '__proto__', 42, { all: true }])
      expect((await listCommitments(world.deps, EDITOR, { preset })).ok).toBe(false);
    expect((await listCommitments(world.deps, EDITOR, { sortBy: 'arr' })).ok).toBe(false);
  });

  it('clamps page size and paginates', async () => {
    const world = makeWorld();
    for (let i = 0; i < 5; i += 1)
      await createCommitment(world.deps, EDITOR, { ...validInput, title: `T${String(i)}` });
    const page = await listCommitments(world.deps, EDITOR, {
      limit: 2,
      offset: 2,
      sortBy: 'updatedAt',
    });
    expect(page.ok && page.value.items).toHaveLength(2);
    expect(page.ok && page.value.total).toBe(5);
    const huge = await listCommitments(world.deps, EDITOR, { limit: 10_000 });
    expect(huge.ok && huge.value.items.length).toBe(5);
  });

  it('a breached, at-risk ledger still carries no exposure total for any filter', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    patchCommitment(world, commitment.id, { riskStatus: 'BREACHED' });
    for (const query of [{}, { includeSynthetic: false }, { preset: 'breached' }]) {
      const r = await listCommitments(world.deps, EDITOR, query);
      if (!r.ok) throw new Error(r.error.message);
      expect(Object.keys(r.value)).toEqual(['items', 'total']);
    }
  });
});
