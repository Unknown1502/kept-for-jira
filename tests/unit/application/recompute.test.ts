import { describe, expect, it } from 'vitest';

import { recomputeCommitment } from '../../../src/application/recompute';
import type { RecomputeResult } from '../../../src/application/recompute';
import { repairNotifications } from '../../../src/application/notifications';
import { dailySweep, enqueueAffectedByIssues } from '../../../src/application/sweep';
import { facts, issue, unavailableIssue, version } from '../../helpers/builders';
import type { FakeWorld } from '../../helpers/fakes';
import {
  activeLinkedCommitment,
  deliveredFacts,
  freshFacts,
  onTrackFacts,
} from '../../helpers/scenario';

const req = (id: string, trigger = 'jira_event') => ({
  commitmentId: id,
  trigger,
  correlationId: `corr-${trigger}`,
});

async function run(world: FakeWorld, id: string, trigger = 'jira_event'): Promise<RecomputeResult> {
  const r = await recomputeCommitment(world.deps, req(id, trigger));
  if (!r.ok) throw new Error(`recompute failed: ${r.error.code}`);
  return r.value;
}

function slip(world: FakeWorld, release = '2027-02-12'): void {
  world.behaviour.facts = () =>
    freshFacts(world, [
      issue({ issueId: '10001', issueKey: 'PLAT-12', fixVersions: [version('4.2', release)] }),
    ]);
}

describe('acceptance scenario: delivery slip -> At risk -> exactly one @mention', () => {
  it('goes ON_TRACK, then a slipped release makes it AT_RISK with one owner notification', async () => {
    const { world, commitment } = await activeLinkedCommitment();

    const first = await run(world, commitment.id);
    expect(first.kind === 'EVALUATED' && first.outcome.newStatus).toBe('ON_TRACK');
    expect(world.sentNotifications).toHaveLength(0);

    world.clock.set('2026-12-12', '12:01:00');
    slip(world);
    const second = await run(world, commitment.id);
    expect(second.kind === 'EVALUATED' && second.outcome.newStatus).toBe('AT_RISK');
    expect(second.kind === 'EVALUATED' && second.outcome.slackDays).toBe(-12);

    expect(world.sentNotifications).toHaveLength(1);
    expect(world.sentNotifications[0]).toMatchObject({
      ownerAccountId: 'acct-owner-1',
      issueKey: 'PLAT-12',
      fromStatus: 'ON_TRACK',
      toStatus: 'AT_RISK',
      dueDate: '2027-01-31',
      forecastDate: '2027-02-12',
    });
    expect(world.commitments.get(commitment.id)?.riskStatus).toBe('AT_RISK');
    const change = world.audit.filter((a) => a.type === 'RISK_STATUS_CHANGED');
    expect(change).toHaveLength(2);
    expect(change.at(-1)?.afterJson).toContain('FORECAST_AFTER_DUE_DATE');
  });

  it('notification text carries no ARR or customer notes', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    await run(world, commitment.id);
    world.clock.set('2026-12-12', '12:01:00');
    slip(world);
    await run(world, commitment.id);
    const text = JSON.stringify(world.sentNotifications);
    expect(text).not.toContain('24000000');
    expect(text).not.toContain('Termination right');
  });

  it('processing the same event twice sends ONE notification and writes one evaluation', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    await run(world, commitment.id);
    world.clock.set('2026-12-12', '12:01:00');
    slip(world);
    await run(world, commitment.id, 'event-1');
    const evaluationsAfterFirst = world.evaluations.length;
    const replay = await run(world, commitment.id, 'event-1');
    expect(world.sentNotifications).toHaveLength(1);
    expect(world.evaluations).toHaveLength(evaluationsAfterFirst);
    expect(replay.kind === 'EVALUATED' && replay.outcome.statusChanged).toBe(false);
  });

  it('concurrent workers for one event: one notification, one status change', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    await run(world, commitment.id);
    world.clock.set('2026-12-12', '12:01:00');
    slip(world);
    const results = await Promise.all([
      recomputeCommitment(world.deps, req(commitment.id, 'a')),
      recomputeCommitment(world.deps, req(commitment.id, 'b')),
      recomputeCommitment(world.deps, req(commitment.id, 'c')),
    ]);
    expect(world.sentNotifications).toHaveLength(1);
    expect(
      world.audit.filter(
        (a) => a.type === 'RISK_STATUS_CHANGED' && (a.afterJson ?? '').includes('AT_RISK'),
      ),
    ).toHaveLength(1);
    expect(world.commitments.get(commitment.id)?.riskStatus).toBe('AT_RISK');
    // A loser may be told to retry later (IN_PROGRESS) but never double-sends.
    for (const r of results) {
      if (!r.ok) expect(['CONFLICT']).toContain(r.error.code);
    }
  });

  it('same-day flapping (AT_RISK -> ON_TRACK -> AT_RISK) does not re-notify', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    await run(world, commitment.id);
    slip(world);
    world.clock.set('2026-12-12', '12:01:00');
    await run(world, commitment.id);
    world.behaviour.facts = () => onTrackFacts(world);
    world.clock.set('2026-12-12', '12:02:00');
    await run(world, commitment.id);
    slip(world);
    world.clock.set('2026-12-12', '12:03:00');
    await run(world, commitment.id);
    // ADR 0009: the worsening is announced once; going back to ON_TRACK is announced as a recovery.
    expect(world.sentNotifications.map((n) => n.kind)).toEqual(['WORSENED', 'RECOVERED']);
  });

  it('an unchanged AT_RISK commitment is not re-notified on later recomputes or the next day', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    await run(world, commitment.id);
    slip(world);
    world.clock.set('2026-12-12', '12:01:00');
    await run(world, commitment.id);
    world.clock.set('2026-12-13', '12:00:00');
    slip(world);
    await run(world, commitment.id);
    expect(world.sentNotifications).toHaveLength(1);
  });
});

describe('failure handling: never a false healthy state, never a lost or doubled notification', () => {
  it('a Jira read that throws yields UNKNOWN (not ON_TRACK) and is logged', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    await run(world, commitment.id);
    world.behaviour.facts = () => {
      throw new Error('jira exploded');
    };
    world.clock.set('2026-12-12', '12:01:00');
    const r = await run(world, commitment.id);
    expect(r.kind === 'EVALUATED' && r.outcome.newStatus).toBe('UNKNOWN');
    expect(world.commitments.get(commitment.id)?.riskStatus).toBe('UNKNOWN');
    expect(world.logs.some((l) => l.event === 'recompute.facts_failed')).toBe(true);
    expect(world.sentNotifications).toHaveLength(0);
  });

  it('a deleted linked issue becomes UNKNOWN / PARTIAL_DATA', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    world.behaviour.facts = () =>
      facts([unavailableIssue('NOT_FOUND')], { fetchedAt: world.clock.now() });
    const r = await run(world, commitment.id);
    expect(r.kind === 'EVALUATED' && r.outcome.reasonCodes[0]).toBe('UNKNOWN_PARTIAL_DATA');
  });

  it('notification failure never blocks the commit; the repair then sends it exactly once (ADR 0009)', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    await run(world, commitment.id);
    slip(world);
    world.clock.set('2026-12-12', '12:01:00');
    world.behaviour.notifierFails = true;
    const result = await run(world, commitment.id);
    expect(result.kind === 'EVALUATED' && result.notification).toBe('FAILED');
    // the transition and its audit are committed even though the comment could not be posted
    expect(world.commitments.get(commitment.id)?.riskStatus).toBe('AT_RISK');
    expect(world.audit.filter((a) => a.type === 'RISK_STATUS_CHANGED')).toHaveLength(2);
    expect(world.sentNotifications).toHaveLength(0);

    world.behaviour.notifierFails = false;
    world.clock.set('2026-12-12', '12:10:00'); // lease expired
    expect(await repairNotifications(world.deps)).toEqual({
      delivered: 1,
      stillFailing: 0,
      abandoned: 0,
    });
    expect(world.sentNotifications).toHaveLength(1);
    // repeating the repair, or the recompute, sends nothing more
    await repairNotifications(world.deps);
    slip(world);
    world.clock.set('2026-12-12', '12:20:00');
    await run(world, commitment.id);
    expect(world.sentNotifications).toHaveLength(1);
  });

  it('a permanently failing notifier stops after the attempt limit, keeps the status, and is audited once', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    await run(world, commitment.id);
    world.behaviour.notifierFails = true;
    slip(world);
    world.clock.set('2026-12-12', '12:01:00');
    await run(world, commitment.id);
    for (let i = 0; i < 10; i += 1) {
      world.clock.set('2026-12-12', `${String(13 + i)}:00:00`); // spaced beyond the 5-minute lease
      await repairNotifications(world.deps);
    }
    const row = [...world.notifications.values()][0];
    expect(row?.attempts).toBe(5); // claim limit, then no more attempts
    expect(world.commitments.get(commitment.id)?.riskStatus).toBe('AT_RISK');
    expect(world.audit.filter((a) => a.type === 'NOTIFICATION_FAILED')).toHaveLength(1);
  });

  it('with no notification channel connected the status is still committed, and the gap is audited (never "sent")', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    await run(world, commitment.id);
    world.behaviour.notifierNotConnected = true;
    slip(world);
    world.clock.set('2026-12-12', '12:30:00');
    const r = await run(world, commitment.id);
    expect(r.kind === 'EVALUATED' && r.notification).toBe('NOT_CONNECTED');
    expect(world.commitments.get(commitment.id)?.riskStatus).toBe('AT_RISK');
    expect(world.sentNotifications).toHaveLength(0);
    const gap = world.audit.filter((a) => a.type === 'NOTIFICATION_FAILED');
    expect(gap).toHaveLength(1);
    expect(gap[0]?.afterJson).toContain('NOT_CONNECTED');

    // a replay neither re-records the gap nor claims anything was delivered
    await run(world, commitment.id);
    expect(world.audit.filter((a) => a.type === 'NOTIFICATION_FAILED')).toHaveLength(1);
  });

  it('a database failure surfaces as an error (not a swallowed success) and leaves status untouched', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    await run(world, commitment.id);
    slip(world);
    world.clock.set('2026-12-12', '12:01:00');
    world.behaviour.evaluationAppendFails = true;
    await expect(recomputeCommitment(world.deps, req(commitment.id))).rejects.toThrow(
      'TiDB timeout',
    );
    expect(world.commitments.get(commitment.id)?.riskStatus).toBe('ON_TRACK');
    world.behaviour.evaluationAppendFails = false;

    // The notification was already claimed and sent; the retry must not send a second one.
    world.clock.set('2026-12-12', '12:20:00');
    slip(world);
    await run(world, commitment.id);
    expect(world.sentNotifications).toHaveLength(1);
    expect(world.commitments.get(commitment.id)?.riskStatus).toBe('AT_RISK');
  });

  it('entity-property write failure does not fail the evaluation', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    world.behaviour.propertyWriteFails = true;
    const r = await run(world, commitment.id);
    expect(r.kind).toBe('EVALUATED');
    expect(world.logs.some((l) => l.event === 'issue_property.sync_failed')).toBe(true);
  });

  it('skips commitments that are not open and reports unknown ids', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    world.commitments.set(commitment.id, {
      ...world.commitments.get(commitment.id)!,
      lifecycleState: 'WAIVED',
    });
    expect(await run(world, commitment.id)).toEqual({ kind: 'SKIPPED', reason: 'NOT_OPEN' });
    const missing = await recomputeCommitment(
      world.deps,
      req('00000000-0000-4000-8000-00000000ffff'),
    );
    expect(missing.ok).toBe(false);
  });
});

describe('derived Jira entity property (kept-commitments)', () => {
  it('is written with count, earliest due date and worst status, and never contains ARR', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    slip(world);
    await run(world, commitment.id);
    expect(world.properties.get('10001')).toEqual({
      activeCount: 1,
      earliestDueDate: '2027-01-31',
      worstStatus: 'AT_RISK',
    });
    expect(JSON.stringify([...world.properties.values()])).not.toContain('24000000');
  });
});

describe('delivery detection and JSM acceptance request', () => {
  it('all primary work Done -> DELIVERED_PENDING_ACCEPTANCE and exactly one JSM request', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    await run(world, commitment.id);
    world.behaviour.facts = () => deliveredFacts(world);
    world.clock.set('2026-12-12', '12:01:00');
    const r = await run(world, commitment.id);
    expect(r.kind === 'EVALUATED' && r.lifecycleChanged).toBe(true);
    const stored = world.commitments.get(commitment.id);
    expect(stored?.lifecycleState).toBe('DELIVERED_PENDING_ACCEPTANCE');
    expect(stored?.riskStatus).toBe('DELIVERED');
    expect(world.gatewayCalls).toHaveLength(1);
    const acceptance = [...world.acceptances.values()][0];
    expect(acceptance).toMatchObject({
      state: 'REQUESTED',
      customerAccountId: 'acct-customer-1',
      deliveryCycle: 1,
    });
    expect(world.audit.map((a) => a.type)).toEqual(
      expect.arrayContaining(['DELIVERY_DETECTED', 'ACCEPTANCE_REQUESTED']),
    );
  });

  it('Jira Done alone never fulfils: lifecycle stays pending acceptance', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    world.behaviour.facts = () => deliveredFacts(world);
    for (let i = 1; i <= 3; i += 1) {
      world.clock.set('2026-12-12', `12:0${String(i)}:00`);
      await run(world, commitment.id);
    }
    expect(world.commitments.get(commitment.id)?.lifecycleState).toBe(
      'DELIVERED_PENDING_ACCEPTANCE',
    );
    expect(world.gatewayCalls).toHaveLength(1);
  });

  it('a request that provably never left (setup incomplete) is recorded, audited and retried once fixed, without duplicates', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    world.behaviour.facts = () => deliveredFacts(world);
    world.behaviour.preflightMissing = 'SERVICE_DESK';
    const failed = await recomputeCommitment(world.deps, req(commitment.id));
    expect(failed.ok).toBe(false);
    expect([...world.acceptances.values()][0]?.state).toBe('REQUEST_FAILED');
    expect(world.audit.some((a) => a.type === 'ACCEPTANCE_REQUEST_FAILED')).toBe(true);
    expect(world.gatewayCalls).toHaveLength(0);

    world.behaviour.preflightMissing = null;
    world.clock.set('2026-12-12', '12:05:00');
    const ok = await recomputeCommitment(world.deps, req(commitment.id));
    expect(ok.ok).toBe(true);
    expect(world.acceptances.size).toBe(1);
    expect([...world.acceptances.values()][0]?.state).toBe('REQUESTED');
    expect(world.gatewayCalls).toHaveLength(1);
  });

  // ADR 0023 / D7: this used to be a blind retry (REQUEST_FAILED, then another create on the next
  // recompute). An ambiguous failure may have created the request, so it is now never sent again.
  it('an ambiguous failure after the send is UNKNOWN and is never blindly re-sent by a later recompute', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    world.behaviour.facts = () => deliveredFacts(world);
    world.behaviour.gatewayFails = true;
    const first = await recomputeCommitment(world.deps, req(commitment.id));
    expect(first.ok).toBe(true);
    expect([...world.acceptances.values()][0]?.state).toBe('REQUEST_OUTCOME_UNKNOWN');
    expect(world.audit.some((a) => a.type === 'ACCEPTANCE_OUTCOME_UNKNOWN')).toBe(true);

    world.behaviour.gatewayFails = false;
    for (const time of ['12:05:00', '12:10:00', '12:20:00']) {
      world.clock.set('2026-12-12', time);
      await recomputeCommitment(world.deps, req(commitment.id));
    }
    expect(world.acceptances.size).toBe(1);
    expect(world.gatewayCalls).toHaveLength(1);
    expect([...world.acceptances.values()][0]?.state).toBe('REQUEST_OUTCOME_UNKNOWN');
  });

  it('delivery that is reopened before any request left is revoked back to ACTIVE', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    world.behaviour.facts = () => deliveredFacts(world);
    world.behaviour.preflightMissing = 'SERVICE_DESK';
    await recomputeCommitment(world.deps, req(commitment.id));
    expect([...world.acceptances.values()][0]?.state).toBe('REQUEST_FAILED');
    world.behaviour.preflightMissing = null;
    world.behaviour.facts = () => onTrackFacts(world);
    world.clock.set('2026-12-12', '12:06:00');
    await run(world, commitment.id);
    expect(world.commitments.get(commitment.id)?.lifecycleState).toBe('ACTIVE');
    expect(world.commitments.get(commitment.id)?.deliveryCycle).toBe(2);
  });
});

describe('daily sweep and event fan-out', () => {
  it('re-evaluates every open commitment, repairs a missed event, and is idempotent', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    await run(world, commitment.id);
    slip(world); // the Jira event for this slip was "missed"
    world.clock.set('2026-12-13', '03:00:00');
    const first = await dailySweep(world.deps, 'sweep-1');
    expect(first).toMatchObject({ examined: 1, evaluated: 1, statusChanges: 1, failures: 0 });
    expect(world.sentNotifications).toHaveLength(1);
    const second = await dailySweep(world.deps, 'sweep-2');
    expect(second.statusChanges).toBe(0);
    expect(world.sentNotifications).toHaveLength(1);
  });

  it('a time-based transition (due date passes) is caught without any Jira event', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    world.behaviour.facts = () =>
      freshFacts(world, [issue({ issueId: '10001', issueKey: 'PLAT-12', dueDate: '2027-01-20' })]);
    await run(world, commitment.id);
    world.clock.set('2027-02-01', '03:00:00');
    await dailySweep(world.deps, 'sweep-3');
    expect(world.commitments.get(commitment.id)?.riskStatus).toBe('BREACHED');
    expect(world.sentNotifications.at(-1)?.toStatus).toBe('BREACHED');
  });

  it('one failing commitment does not stop the sweep', async () => {
    const { world } = await activeLinkedCommitment();
    world.behaviour.evaluationAppendFails = true;
    slip(world);
    const summary = await dailySweep(world.deps, 'sweep-4');
    expect(summary.failures).toBe(1);
    expect(summary.examined).toBe(1);
  });

  it('issue events fan out to every linked commitment once (coalesced)', async () => {
    const { world } = await activeLinkedCommitment();
    world.queued.length = 0;
    const n = await enqueueAffectedByIssues(
      world.deps,
      ['10001', '10001', '99999'],
      'issue_updated',
    );
    expect(n).toBe(1);
    expect(world.queued).toHaveLength(1);
  });
});
