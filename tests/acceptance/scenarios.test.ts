/**
 * The six "scenarios beyond the happy path" from the research PDF, section 15 (pages 42-43).
 * They drive the real use cases (ledger, recompute, acceptance, seeder) against in-memory ports,
 * so they prove the product LOGIC. They do not prove Jira/JSM behaviour: that needs a real site
 * (see docs/ACCEPTANCE_SCENARIOS.md, "on-site" column = BLOCKED).
 */
import { describe, expect, it } from 'vitest';

import { decideAcceptance } from '../../src/application/acceptance-service';
import {
  activateCommitment,
  createCommitment,
  getCommitment,
  linkIssue,
  listCommitments,
  renegotiateCommitment,
} from '../../src/application/ledger-service';
import { recomputeCommitment } from '../../src/application/recompute';
import { seedDemoScenario } from '../../src/application/seed';
import { deterministicUuid } from '../../src/domain/shared/ids';
import { facts, issue, version } from '../helpers/builders';
import { makeWorld } from '../helpers/fakes';
import type { FakeWorld } from '../helpers/fakes';
import { ADMIN, CUSTOMER, deliveredFacts, EDITOR, VIEWER } from '../helpers/scenario';

const seedId = (ref: string) => deterministicUuid(`kept-demo-seed:v1:${ref}`);

async function recompute(world: FakeWorld, id: string, trigger = 'test') {
  const r = await recomputeCommitment(world.deps, {
    commitmentId: id,
    trigger,
    correlationId: `c-${trigger}`,
  });
  if (!r.ok) throw new Error(`recompute: ${r.error.code}`);
  return r.value;
}

describe('S1 Unplanned promise: no linked work, due within 90 days', () => {
  it('is flagged UNPLANNED and the owner is nudged exactly once', async () => {
    const world = makeWorld();
    await seedDemoScenario(world.deps, ADMIN, 'acct-owner-1');
    world.behaviour.facts = () => facts([], { fetchedAt: world.clock.now() });
    const id = seedId('C-103'); // Initech, due 2027-03-01 (79 days from 2026-12-12)

    await recompute(world, id, 'first');
    await recompute(world, id, 'second');

    expect(world.commitments.get(id)?.riskStatus).toBe('UNPLANNED');
    expect(world.sentNotifications).toHaveLength(1);
    expect(world.sentNotifications[0]).toMatchObject({
      toStatus: 'UNPLANNED',
      issueKey: null,
      ownerAccountId: 'acct-owner-1',
      nextAction: 'LINK_WORK_OR_RENEGOTIATE',
    });
  });
});

describe('S2 Breach and renegotiation', () => {
  it('passes its date undelivered -> BREACHED; renegotiating keeps the original date in the audit trail', async () => {
    const world = makeWorld();
    world.behaviour.resolvable.set('PLAT-31', { issueId: '31', issueKey: 'PLAT-31' });
    const created = await createCommitment(world.deps, EDITOR, {
      customerName: 'Umbrella Retail (demo)',
      title: 'Custom report branding',
      dueDate: '2026-12-10',
      arr: 6_000_000,
      ownerAccountId: 'acct-owner-1',
    });
    if (!created.ok) throw new Error('fixture');
    const id = created.value.id;
    await activateCommitment(world.deps, EDITOR, id, 1);
    await linkIssue(world.deps, EDITOR, id, 'PLAT-31', 'PRIMARY');
    world.behaviour.facts = () =>
      facts([issue({ issueId: '31', issueKey: 'PLAT-31', dueDate: '2026-12-20' })], {
        fetchedAt: world.clock.now(),
      });

    await recompute(world, id);
    expect(world.commitments.get(id)?.riskStatus).toBe('BREACHED');
    expect(world.sentNotifications.at(-1)?.toStatus).toBe('BREACHED');

    const current = world.commitments.get(id)!;
    const renegotiated = await renegotiateCommitment(world.deps, EDITOR, id, current.rowVersion, {
      newDueDate: '2027-01-15',
      reason: 'Customer accepted a new date in writing',
    });
    expect(renegotiated.ok).toBe(true);

    world.clock.set('2026-12-12', '12:30:00');
    await recompute(world, id, 'after-renegotiation');
    expect(world.commitments.get(id)?.riskStatus).toBe('ON_TRACK');

    const detail = await getCommitment(world.deps, EDITOR, id);
    const renegotiation = detail.ok
      ? detail.value.history.find((h) => h.type === 'COMMITMENT_RENEGOTIATED')
      : undefined;
    expect(renegotiation?.beforeJson).toContain('2026-12-10'); // the original promise survives
    expect(renegotiation?.afterJson).toContain('2027-01-15');
    expect(renegotiation?.afterJson).toContain('Customer accepted');
  });
});

describe('S3 Customer rejects acceptance ("Report a gap")', () => {
  it('returns to ACTIVE with the explanation recorded and a re-evaluation queued', async () => {
    const world = makeWorld();
    world.behaviour.resolvable.set('PLAT-20', { issueId: '20', issueKey: 'PLAT-20' });
    const created = await createCommitment(world.deps, EDITOR, {
      customerName: 'Globex Logistics (demo)',
      title: 'Bulk CSV import',
      dueDate: '2027-02-15',
      arr: 0,
      ownerAccountId: 'acct-owner-1',
    });
    if (!created.ok) throw new Error('fixture');
    const id = created.value.id;
    await activateCommitment(world.deps, EDITOR, id, 1);
    await linkIssue(world.deps, EDITOR, id, 'PLAT-20', 'PRIMARY');
    world.behaviour.facts = () => deliveredFacts(world);
    await recompute(world, id);
    const requestKey = [...world.acceptances.values()][0]?.jsmRequestKey ?? '';

    const gap = await decideAcceptance(
      world.deps,
      CUSTOMER,
      requestKey,
      'REPORT_GAP',
      'Manifests with more than 500 rows fail',
    );
    expect(gap.ok).toBe(true);
    expect(world.commitments.get(id)?.lifecycleState).toBe('ACTIVE');
    const detail = await getCommitment(world.deps, EDITOR, id);
    const entry = detail.ok
      ? detail.value.history.find((h) => h.type === 'GAP_REPORTED')
      : undefined;
    expect(entry?.afterJson).toContain('more than 500 rows');
    expect(world.queued.some((q) => q.reason === 'gap_reported')).toBe(true);
  });
});

describe('S4 Shared epic, different dates', () => {
  it('one slip breaks only the customer whose date it crosses; the issue property ranks the worst', async () => {
    const world = makeWorld();
    world.behaviour.resolvable.set('PLAT-12', { issueId: '10001', issueKey: 'PLAT-12' });
    const make = async (customerName: string, dueDate: string) => {
      const c = await createCommitment(world.deps, EDITOR, {
        customerName,
        title: 'Scheduled PDF reports',
        dueDate,
        arr: 10_000_000,
        ownerAccountId: 'acct-owner-1',
      });
      if (!c.ok) throw new Error('fixture');
      await activateCommitment(world.deps, EDITOR, c.value.id, 1);
      await linkIssue(world.deps, EDITOR, c.value.id, 'PLAT-12', 'PRIMARY');
      return c.value.id;
    };
    const acme = await make('Acme Health (demo)', '2027-01-31');
    const globex = await make('Globex Logistics (demo)', '2027-03-15');
    const release = (date: string) => () =>
      facts(
        [issue({ issueId: '10001', issueKey: 'PLAT-12', fixVersions: [version('4.2', date)] })],
        {
          fetchedAt: world.clock.now(),
        },
      );

    world.behaviour.facts = release('2027-01-15');
    await recompute(world, acme);
    await recompute(world, globex);
    expect(world.commitments.get(acme)?.riskStatus).toBe('ON_TRACK');

    world.clock.set('2026-12-12', '12:05:00');
    world.behaviour.facts = release('2027-02-12'); // slips past Acme's date, not Globex's
    await recompute(world, acme);
    await recompute(world, globex);

    expect(world.commitments.get(acme)?.riskStatus).toBe('AT_RISK');
    expect(world.commitments.get(globex)?.riskStatus).toBe('ON_TRACK');
    expect(world.sentNotifications).toHaveLength(1);
    expect(world.properties.get('10001')).toEqual({
      activeCount: 2,
      earliestDueDate: '2027-01-31',
      worstStatus: 'AT_RISK',
    });
  });
});

describe('S5 Duplicate events', () => {
  it('two update events for the same change cause one status change and one notification', async () => {
    const world = makeWorld();
    world.behaviour.resolvable.set('PLAT-12', { issueId: '10001', issueKey: 'PLAT-12' });
    const c = await createCommitment(world.deps, EDITOR, {
      customerName: 'Acme Health (demo)',
      title: 'Scheduled PDF reports',
      dueDate: '2027-01-31',
      arr: 24_000_000,
      ownerAccountId: 'acct-owner-1',
    });
    if (!c.ok) throw new Error('fixture');
    await activateCommitment(world.deps, EDITOR, c.value.id, 1);
    await linkIssue(world.deps, EDITOR, c.value.id, 'PLAT-12', 'PRIMARY');
    const f = (d: string) => () =>
      facts([issue({ issueId: '10001', issueKey: 'PLAT-12', fixVersions: [version('4.2', d)] })], {
        fetchedAt: world.clock.now(),
      });
    world.behaviour.facts = f('2027-01-15');
    await recompute(world, c.value.id);

    world.clock.set('2026-12-12', '12:05:00');
    world.behaviour.facts = f('2027-02-12');
    await Promise.all(
      [recompute(world, c.value.id, 'event-a'), recompute(world, c.value.id, 'event-a')].map((p) =>
        p.catch(() => null),
      ),
    );
    await recompute(world, c.value.id, 'event-a');

    expect(world.sentNotifications).toHaveLength(1);
    expect(
      world.audit.filter(
        (a) => a.type === 'RISK_STATUS_CHANGED' && (a.afterJson ?? '').includes('AT_RISK'),
      ),
    ).toHaveLength(1);
  });
});

describe('S6 Restricted ARR', () => {
  it('a viewer outside the editors group sees status and dates; ARR is absent from the payload', async () => {
    const world = makeWorld();
    await seedDemoScenario(world.deps, ADMIN, 'acct-owner-1');
    const asViewer = await listCommitments(world.deps, VIEWER, {});
    const asEditor = await listCommitments(world.deps, EDITOR, {});
    if (!asViewer.ok || !asEditor.ok) throw new Error('list failed');

    expect(asViewer.value.items).toHaveLength(5);
    expect(asViewer.value.items[0]).toMatchObject({ riskStatus: 'UNKNOWN' });
    expect(asViewer.value.items.every((i) => typeof i.dueDate === 'string')).toBe(true);
    const wire = JSON.stringify(asViewer.value);
    for (const arr of ['24000000', '18000000', '9500000', '6000000'])
      expect(wire).not.toContain(arr);
    expect(Object.keys(asViewer.value)).toEqual(['items', 'total']);
    expect(Object.keys(asEditor.value)).toEqual(['items', 'total']);
    expect(JSON.stringify(asEditor.value)).toContain('24000000');

    const detail = await getCommitment(world.deps, VIEWER, seedId('C-101'));
    expect(detail.ok && JSON.stringify(detail.value)).not.toContain('24000000');
  });
});
