import { describe, expect, it } from 'vitest';

import { getAuditHistory } from '../../../src/application/audit-history';
import {
  createCommitment,
  getCommitment,
  updateCommitment,
} from '../../../src/application/ledger-service';
import { dailySweep } from '../../../src/application/sweep';
import { flushPendingAudits } from '../../../src/application/support';
import { makeWorld } from '../../helpers/fakes';
import { activeLinkedCommitment, EDITOR, VIEWER } from '../../helpers/scenario';

const input = {
  customerName: 'Initech (demo)',
  title: 'Multi-currency invoicing',
  dueDate: '2027-03-01',
  arr: 9_500_000,
  ownerAccountId: 'acct-owner-1',
};

describe('audit outbox: a change and its audit event cannot silently diverge (ADR 0006)', () => {
  it('stores the change and exactly one audit event, and leaves the outbox empty', async () => {
    const world = makeWorld();
    const r = await createCommitment(world.deps, EDITOR, input);
    expect(r.ok).toBe(true);
    expect(world.audit.map((a) => a.type)).toEqual(['COMMITMENT_CREATED']);
    expect(world.pendingAudit.size).toBe(0);
  });

  it('an audit-table outage after the commit leaves the event pending, loudly, and still visible', async () => {
    const world = makeWorld();
    world.behaviour.auditAppendFails = true;
    const r = await createCommitment(world.deps, EDITOR, input);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(world.commitments.size).toBe(1);
    expect(world.audit).toHaveLength(0);
    expect(world.pendingAudit.size).toBe(1);
    expect(world.logs.some((l) => l.level === 'error' && l.event === 'audit.settle_deferred')).toBe(
      true,
    );

    // The committed change is visible in history before the audit copy exists.
    const detail = await getCommitment(world.deps, EDITOR, r.value.id);
    expect(detail.ok && detail.value.history.map((h) => h.type)).toEqual(['COMMITMENT_CREATED']);
  });

  it('the daily sweep settles stranded events once, and a second run adds nothing', async () => {
    const world = makeWorld();
    world.behaviour.auditAppendFails = true;
    await createCommitment(world.deps, EDITOR, input);
    world.behaviour.auditAppendFails = false;

    const first = await flushPendingAudits(world.deps);
    expect(first).toEqual({ settled: 1, failed: 0 });
    expect(world.audit).toHaveLength(1);
    expect(world.pendingAudit.size).toBe(0);

    const second = await flushPendingAudits(world.deps);
    expect(second).toEqual({ settled: 0, failed: 0 });
    expect(world.audit).toHaveLength(1);

    const sweep = await dailySweep(world.deps, 'corr-1');
    expect(sweep.auditsUnsettled).toBe(0);
  });

  it('keeps reporting a still-failing flush instead of hiding it', async () => {
    const world = makeWorld();
    world.behaviour.auditAppendFails = true;
    await createCommitment(world.deps, EDITOR, input);
    const sweep = await dailySweep(world.deps, 'corr-2');
    expect(sweep.auditsUnsettled).toBe(1);
    expect(world.pendingAudit.size).toBe(1);
  });

  it('the next mutation settles the earlier event first, then applies and audits itself', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    world.behaviour.auditAppendFails = true;
    const first = await updateCommitment(world.deps, EDITOR, commitment.id, commitment.rowVersion, {
      consequence: 'A',
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(world.pendingAudit.size).toBe(1);

    world.behaviour.auditAppendFails = false;
    const second = await updateCommitment(
      world.deps,
      EDITOR,
      commitment.id,
      first.value.rowVersion,
      {
        consequence: 'B',
      },
    );
    expect(second.ok).toBe(true);
    const types = world.audit.filter((a) => a.commitmentId === commitment.id).map((a) => a.type);
    expect(types.filter((t) => t === 'COMMITMENT_UPDATED')).toHaveLength(2);
    expect(world.pendingAudit.size).toBe(0);
  });

  it('refuses a mutation (CONFLICT) while an earlier event cannot be settled; nothing is half-applied', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    world.behaviour.auditAppendFails = true;
    const first = await updateCommitment(world.deps, EDITOR, commitment.id, commitment.rowVersion, {
      consequence: 'A',
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const second = await updateCommitment(
      world.deps,
      EDITOR,
      commitment.id,
      first.value.rowVersion,
      {
        consequence: 'B',
      },
    );
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.error.code).toBe('CONFLICT');
    expect(world.commitments.get(commitment.id)?.consequence).toBe('A');
  });

  it('a lost compare-and-set writes no audit event and leaves no pending event', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    const before = world.audit.length;
    const results = await Promise.all([
      updateCommitment(world.deps, EDITOR, commitment.id, commitment.rowVersion, {
        consequence: 'A',
      }),
      updateCommitment(world.deps, EDITOR, commitment.id, commitment.rowVersion, {
        consequence: 'B',
      }),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(world.audit.length - before).toBe(1);
    expect(world.pendingAudit.size).toBe(0);
  });

  it('a validation failure leaves neither a change nor an audit event', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    const before = world.audit.length;
    const r = await updateCommitment(world.deps, EDITOR, commitment.id, commitment.rowVersion, {
      dueDate: 'not-a-date',
    });
    expect(r.ok).toBe(false);
    expect(world.audit).toHaveLength(before);
    expect(world.pendingAudit.size).toBe(0);
  });

  it('a retried settle does not duplicate the logical event', async () => {
    const world = makeWorld();
    world.behaviour.settleFails = true;
    await createCommitment(world.deps, EDITOR, input);
    // audit row was written, but clearing the outbox failed: a retry must not add another row
    expect(world.audit).toHaveLength(1);
    expect(world.pendingAudit.size).toBe(1);
    world.behaviour.settleFails = false;
    await flushPendingAudits(world.deps);
    await flushPendingAudits(world.deps);
    expect(world.audit).toHaveLength(1);
    expect(world.pendingAudit.size).toBe(0);
  });

  it('never logs ARR or free text when settling is deferred', async () => {
    const world = makeWorld();
    world.behaviour.auditAppendFails = true;
    await createCommitment(world.deps, EDITOR, input);
    const logged = JSON.stringify(world.logs);
    expect(logged).not.toContain('9500000');
    expect(logged).not.toContain('Multi-currency');
  });
});

describe('audit history read model', () => {
  it('editors get payloads; everyone else gets type, actor and time only (also for pending events)', async () => {
    const world = makeWorld();
    world.behaviour.auditAppendFails = true;
    const created = await createCommitment(world.deps, EDITOR, input);
    if (!created.ok) throw new Error('fixture');

    const editorView = await getAuditHistory(world.deps, EDITOR, created.value.id);
    expect(editorView.ok && editorView.value[0]?.afterJson).toContain('9500000');

    const viewerView = await getAuditHistory(world.deps, VIEWER, created.value.id);
    expect(viewerView.ok).toBe(true);
    if (!viewerView.ok) return;
    expect(JSON.stringify(viewerView.value)).not.toContain('9500000');
    expect(Object.keys(viewerView.value[0] ?? {}).sort()).toEqual(['actor', 'at', 'type']);
  });

  it('treats a failed editor lookup as non-editor (no payloads)', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    world.behaviour.editorCheckThrows = true;
    const r = await getAuditHistory(world.deps, EDITOR, commitment.id);
    expect(r.ok && JSON.stringify(r.value)).not.toContain('24000000');
  });

  it('is NOT_FOUND for an unknown commitment and clamps the limit', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    const missing = await getAuditHistory(
      world.deps,
      EDITOR,
      '00000000-0000-4000-8000-0000000000ff',
    );
    expect(!missing.ok && missing.error.code).toBe('NOT_FOUND');
    const one = await getAuditHistory(world.deps, EDITOR, commitment.id, 1);
    expect(one.ok && one.value).toHaveLength(1);
  });
});
