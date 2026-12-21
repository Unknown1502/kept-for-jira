import { describe, expect, it } from 'vitest';

import { decideAcceptance } from '../../../src/application/acceptance-service';
import { handleApiRequest } from '../../../src/application/api';
import { markReadyForReacceptance } from '../../../src/application/gap-hold';
import { reevaluateCommitment } from '../../../src/application/reevaluate';
import {
  at,
  auditCount,
  done,
  gapped,
  GAP_NOTE,
  REDONE_AT,
  REJECTED_DONE_AT,
  redeliver,
  rows,
  run,
} from '../../helpers/gap-scenario';
import {
  activeLinkedCommitment,
  ADMIN,
  CUSTOMER,
  EDITOR,
  onTrackFacts,
  VIEWER,
} from '../../helpers/scenario';

/**
 * J2 (ADR 0022): after a customer reports a gap the commitment is HELD until the work is really
 * delivered again. An unchanged Jira Done is the delivery the customer already rejected.
 */

describe('J2: a reported gap holds the commitment open', () => {
  it('keeps it ACTIVE, never FULFILLED, and does not ask the customer again straight away', async () => {
    const { world, id } = await gapped();
    // Run exactly what the queued "gap_reported" recompute would run, while Jira still says Done.
    at(world, '11:00:02');
    const r = await run(world, id);
    expect(r.ok).toBe(true);

    const stored = world.commitments.get(id);
    expect(stored).toMatchObject({ lifecycleState: 'ACTIVE', deliveryCycle: 2 });
    expect(world.gatewayCalls).toHaveLength(1);
    expect(rows(world).map((a) => [a.deliveryCycle, a.state])).toEqual([
      [1, 'GAP_REPORTED'],
      [2, 'AWAITING_REDELIVERY'],
    ]);
  });

  it('an unchanged Jira Done, however often it is re-read, never creates another request', async () => {
    const { world, id } = await gapped();
    for (let i = 1; i <= 4; i += 1) {
      at(world, `11:0${String(i)}:00`);
      await run(world, id);
    }
    expect(world.gatewayCalls).toHaveLength(1);
    expect(world.commitments.get(id)?.lifecycleState).toBe('ACTIVE');
    expect(auditCount(world, 'DELIVERY_DETECTED')).toBe(1);
    expect(auditCount(world, 'ACCEPTANCE_REQUESTED')).toBe(1);
    expect(rows(world)).toHaveLength(2);
  });

  it('a re-evaluation, by the engine or by an editor, does not clear the reported gap', async () => {
    const { world, id } = await gapped();
    at(world, '11:05:00');
    await run(world, id);
    const manual = await reevaluateCommitment(world.deps, EDITOR, id);
    expect(manual.ok).toBe(true);

    const cycleOne = rows(world)[0];
    expect(cycleOne).toMatchObject({
      deliveryCycle: 1,
      state: 'GAP_REPORTED',
      note: GAP_NOTE,
      decidedBy: CUSTOMER.accountId,
    });
    expect(rows(world)[1]?.state).toBe('AWAITING_REDELIVERY');
    expect(world.gatewayCalls).toHaveLength(1);
  });

  it('a Jira outage, or a Done with no newer resolution, is not a redelivery', async () => {
    const { world, id } = await gapped();
    world.behaviour.facts = () => {
      throw new Error('jira down');
    };
    at(world, '12:00:00');
    await run(world, id);
    // Jira is back, and still shows the delivery the customer rejected (or gives no instant).
    for (const resolvedAt of [REJECTED_DONE_AT, null]) {
      world.behaviour.facts = () => done(world, resolvedAt);
      at(world, '12:30:00');
      await run(world, id);
    }
    expect(world.gatewayCalls).toHaveLength(1);
    expect(rows(world)[1]?.state).toBe('AWAITING_REDELIVERY');
    expect(world.commitments.get(id)?.lifecycleState).toBe('ACTIVE');
    expect(auditCount(world, 'GAP_HOLD_RELEASED')).toBe(0);
  });

  it('a hold row lost to a crash is recreated, never replaced by a request', async () => {
    const { world, id } = await gapped();
    const held = rows(world)[1];
    expect(held).toBeDefined();
    if (held !== undefined) world.acceptances.delete(held.id);
    at(world, '11:10:00');
    await run(world, id);
    expect(rows(world).map((a) => a.state)).toEqual(['GAP_REPORTED', 'AWAITING_REDELIVERY']);
    expect(world.gatewayCalls).toHaveLength(1);
  });
});

describe('J2: genuine redelivery', () => {
  it('reopening and completing the work again starts a new cycle with exactly one new request', async () => {
    const { world, id, requestKey } = await gapped();
    world.behaviour.facts = () => onTrackFacts(world);
    at(world, '13:00:00');
    await run(world, id);
    // Reopened: still held, and nothing is asked yet.
    expect(world.gatewayCalls).toHaveLength(1);
    expect(rows(world)[1]?.state).toBe('AWAITING_REDELIVERY');

    world.behaviour.facts = () => done(world, REDONE_AT);
    at(world, '15:30:00');
    const r = await run(world, id);
    expect(r.ok).toBe(true);

    expect(world.commitments.get(id)).toMatchObject({
      lifecycleState: 'DELIVERED_PENDING_ACCEPTANCE',
      deliveryCycle: 2,
    });
    expect(world.gatewayCalls).toHaveLength(2);
    const [first, second] = rows(world);
    expect(first).toMatchObject({ deliveryCycle: 1, state: 'GAP_REPORTED' });
    expect(second).toMatchObject({ deliveryCycle: 2, state: 'REQUESTED' });
    expect(second?.jsmRequestKey).not.toBe(requestKey);

    const released = world.audit.filter((a) => a.type === 'GAP_HOLD_RELEASED');
    expect(released).toHaveLength(1);
    expect(released[0]?.actor).toBe('system:kept');
    expect(released[0]?.afterJson).toContain('REDELIVERY');
  });

  it('repeated and concurrent Jira events after the redelivery add no request and no audit event', async () => {
    const { world, id } = await gapped();
    await redeliver(world, id);
    await Promise.all([1, 2, 3, 4, 5].map(() => run(world, id)));
    for (let i = 1; i <= 3; i += 1) {
      at(world, `16:0${String(i)}:00`);
      await run(world, id);
    }
    expect(world.gatewayCalls).toHaveLength(2);
    expect(rows(world)).toHaveLength(2);
    expect(auditCount(world, 'GAP_HOLD_RELEASED')).toBe(1);
    expect(auditCount(world, 'DELIVERY_DETECTED')).toBe(2);
    expect(auditCount(world, 'ACCEPTANCE_REQUESTED')).toBe(2);
  });

  it('concurrent first events at the moment of redelivery release the hold exactly once', async () => {
    const { world, id } = await gapped();
    world.behaviour.facts = () => done(world, REDONE_AT);
    at(world, '15:30:00');
    await Promise.all([1, 2, 3, 4].map(() => run(world, id)));
    // The hold: one release, one audit event, one row for the new cycle, one delivery. (Parallel
    // first requests to JSM are a limit that predates the hold and is unchanged: see ADR 0022.)
    expect(auditCount(world, 'GAP_HOLD_RELEASED')).toBe(1);
    expect(auditCount(world, 'DELIVERY_DETECTED')).toBe(2);
    expect(rows(world).map((r) => [r.deliveryCycle, r.state])).toEqual([
      [1, 'GAP_REPORTED'],
      [2, 'REQUESTED'],
    ]);
    expect(world.commitments.get(id)?.lifecycleState).toBe('DELIVERED_PENDING_ACCEPTANCE');
  });

  it('the rejected request cannot fulfil the new cycle; only the new request does, and only its own cycle', async () => {
    const { world, id, requestKey } = await gapped();
    await redeliver(world, id);

    const stale = await decideAcceptance(world.deps, CUSTOMER, requestKey, 'CONFIRM', null);
    expect(!stale.ok && stale.error.code).toBe('CONFLICT');
    expect(world.commitments.get(id)?.lifecycleState).toBe('DELIVERED_PENDING_ACCEPTANCE');

    const newKey = rows(world)[1]?.jsmRequestKey ?? '';
    const accepted = await decideAcceptance(world.deps, CUSTOMER, newKey, 'CONFIRM', null);
    expect(accepted.ok).toBe(true);
    expect(world.commitments.get(id)?.lifecycleState).toBe('FULFILLED');
    expect(rows(world).map((a) => [a.deliveryCycle, a.state])).toEqual([
      [1, 'GAP_REPORTED'],
      [2, 'CONFIRMED'],
    ]);
  });

  it('keeps the gap report, with its note and actor, in the audit history for good', async () => {
    const { world, id } = await gapped();
    await redeliver(world, id);
    const newKey = rows(world)[1]?.jsmRequestKey ?? '';
    await decideAcceptance(world.deps, CUSTOMER, newKey, 'CONFIRM', null);

    const gaps = world.audit.filter((a) => a.type === 'GAP_REPORTED');
    expect(gaps).toHaveLength(1);
    expect(gaps[0]?.actor).toBe(CUSTOMER.accountId);
    expect(gaps[0]?.afterJson).toContain(GAP_NOTE);
    expect(rows(world)[0]?.note).toBe(GAP_NOTE);
    expect(world.audit.filter((a) => a.commitmentId === id).map((a) => a.type)).toEqual(
      expect.arrayContaining([
        'GAP_REPORTED',
        'GAP_HOLD_RELEASED',
        'ACCEPTANCE_REQUESTED',
        'CUSTOMER_CONFIRMED',
      ]),
    );
  });
});

describe('J2: an editor can release the hold, nobody else can', () => {
  const REASON = 'Fixed the export columns and verified with the customer on a call.';

  it('refuses viewers, customers and administrators who are not editors, and changes nothing', async () => {
    const { world, id } = await gapped();
    const before = world.audit.length;
    for (const who of [VIEWER, CUSTOMER, ADMIN]) {
      const r = await markReadyForReacceptance(world.deps, who, id, REASON);
      expect(!r.ok && r.error.code, who.accountId).toBe('FORBIDDEN');
    }
    expect(rows(world)[1]?.state).toBe('AWAITING_REDELIVERY');
    expect(world.audit).toHaveLength(before);
    at(world, '12:00:00');
    await run(world, id);
    expect(world.gatewayCalls).toHaveLength(1);
  });

  it('is not reachable from the portal panel or the issue panel, even for an editor account', async () => {
    const { world, id } = await gapped();
    world.editors.add(CUSTOMER.accountId);
    for (const module of ['PORTAL', 'ISSUE_PANEL']) {
      const r = await handleApiRequest(
        world.deps,
        { accountId: CUSTOMER.accountId, module },
        'markReadyForReacceptance',
        { id, reason: REASON },
        { issueId: '10001', issueKey: 'PLAT-12' },
        'KEPTJSMQA-3',
      );
      expect(r, module).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
    }
    expect(rows(world)[1]?.state).toBe('AWAITING_REDELIVERY');
  });

  it('needs a real reason', async () => {
    const { world, id } = await gapped();
    for (const reason of [undefined, null, 42, '', '   ', 'too short']) {
      const r = await markReadyForReacceptance(world.deps, EDITOR, id, reason);
      expect(!r.ok && r.error.code, String(reason)).toBe('VALIDATION_FAILED');
    }
    expect(rows(world)[1]?.state).toBe('AWAITING_REDELIVERY');
  });

  it('refuses a commitment that has no reported gap waiting', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    const r = await markReadyForReacceptance(world.deps, EDITOR, commitment.id, REASON);
    expect(!r.ok && r.error.code).toBe('CONFLICT');
    const missing = await markReadyForReacceptance(
      world.deps,
      EDITOR,
      '00000000-0000-4000-8000-00000000ffff',
      REASON,
    );
    expect(!missing.ok && missing.error.code).toBe('NOT_FOUND');
  });

  it('records the editor and the reason, then one request follows once Jira shows Done; a second click is a no-op', async () => {
    const { world, id } = await gapped();
    world.queued.length = 0;
    const released = await markReadyForReacceptance(world.deps, EDITOR, id, REASON);
    expect(released.ok).toBe(true);
    expect(rows(world)[1]?.state).toBe('PENDING_REQUEST');
    expect(world.queued.map((q) => q.reason)).toContain('gap_hold_released');

    const events = world.audit.filter((a) => a.type === 'GAP_HOLD_RELEASED');
    expect(events).toHaveLength(1);
    expect(events[0]?.actor).toBe(EDITOR.accountId);
    expect(events[0]?.afterJson).toContain(REASON);
    expect(events[0]?.afterJson).toContain('EDITOR');

    const again = await markReadyForReacceptance(world.deps, EDITOR, id, REASON);
    expect(!again.ok && again.error.code).toBe('CONFLICT');
    expect(auditCount(world, 'GAP_HOLD_RELEASED')).toBe(1);

    at(world, '12:00:00');
    await run(world, id);
    await run(world, id);
    expect(world.gatewayCalls).toHaveLength(2);
    expect(world.commitments.get(id)?.lifecycleState).toBe('DELIVERED_PENDING_ACCEPTANCE');
    expect(rows(world)[1]).toMatchObject({ deliveryCycle: 2, state: 'REQUESTED' });
  });

  it('does not fake a delivery: with the work still open, nothing is requested', async () => {
    const { world, id } = await gapped();
    world.behaviour.facts = () => onTrackFacts(world);
    await markReadyForReacceptance(world.deps, EDITOR, id, REASON);
    at(world, '12:00:00');
    await run(world, id);
    expect(world.gatewayCalls).toHaveLength(1);
    expect(world.commitments.get(id)?.lifecycleState).toBe('ACTIVE');
  });
});
