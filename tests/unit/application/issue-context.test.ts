import { describe, expect, it } from 'vitest';

import { getIssueContext, simulateSlip } from '../../../src/application/issue-context';
import type { HostIssue } from '../../../src/application/issue-context';
import {
  activateCommitment,
  createCommitment,
  linkIssue,
  waiveCommitment,
} from '../../../src/application/ledger-service';
import type { CommitmentLink } from '../../../src/application/ports';
import type { LinkedIssueFact } from '../../../src/domain/forecast/forecast.types';
import { doneIssue, facts, issue, unavailableIssue, version } from '../../helpers/builders';
import { makeWorld } from '../../helpers/fakes';
import type { FakeWorld } from '../../helpers/fakes';
import { guardDeps, snapshot } from '../../helpers/readonly-deps';
import { EDITOR, VIEWER } from '../../helpers/scenario';

const PLAT12: HostIssue = { issueId: '10001', issueKey: 'PLAT-12' };
const PLAT20: HostIssue = { issueId: '10020', issueKey: 'PLAT-20' };

/** What "Jira" currently says, by issue key. Tests mutate it to simulate Jira changes. */
interface Jira {
  issues: Record<string, LinkedIssueFact | 'THROW'>;
}

async function create(
  world: FakeWorld,
  customer: string,
  due: string,
  arr: number,
  key: string,
): Promise<string> {
  const c = await createCommitment(world.deps, EDITOR, {
    customerName: customer,
    title: `${customer} promise`,
    dueDate: due,
    arr,
    ownerAccountId: 'acct-owner-1',
  });
  if (!c.ok) throw new Error(c.error.message);
  const a = await activateCommitment(world.deps, EDITOR, c.value.id, c.value.rowVersion);
  if (!a.ok) throw new Error(a.error.message);
  const l = await linkIssue(world.deps, EDITOR, c.value.id, key, 'PRIMARY');
  if (!l.ok) throw new Error(l.error.message);
  return c.value.id;
}

/** The seeded shape: C-101 + C-104 share PLAT-12; C-102 depends on PLAT-20. */
async function seeded() {
  const world = makeWorld();
  world.behaviour.resolvable.set('PLAT-12', { issueId: '10001', issueKey: 'PLAT-12' });
  world.behaviour.resolvable.set('PLAT-20', { issueId: '10020', issueKey: 'PLAT-20' });
  const jira: Jira = {
    issues: {
      'PLAT-12': issue({
        issueId: '10001',
        issueKey: 'PLAT-12',
        fixVersions: [version('4.2', '2027-01-15')],
      }),
      'PLAT-20': issue({
        issueId: '10020',
        issueKey: 'PLAT-20',
        fixVersions: [version('4.3', '2027-02-10')],
      }),
    },
  };
  (world.deps as { facts: unknown }).facts = {
    read: (links: readonly CommitmentLink[]) => {
      const list = links.map((l) => {
        const fact = jira.issues[l.issueKey];
        if (fact === 'THROW') throw new Error('jira down: secret-detail-777');
        if (fact === undefined) throw new Error(`no fixture for ${l.issueKey}`);
        return { ...fact, role: l.role };
      });
      return Promise.resolve(facts(list, { fetchedAt: world.clock.now() }));
    },
  };
  const c101 = await create(world, 'Acme Health', '2027-01-31', 24_000_000, 'PLAT-12');
  const c104 = await create(world, 'Globex Logistics', '2027-03-15', 18_000_000, 'PLAT-12');
  const c102 = await create(world, 'Globex Logistics', '2027-02-15', 0, 'PLAT-20');
  return { world, jira, c101, c104, c102 };
}

describe('getIssueContext: shared epic aggregation', () => {
  it('lists each promise separately, judged against its own date, least slack first', async () => {
    const { world, jira, c101, c104 } = await seeded();
    jira.issues['PLAT-12'] = issue({
      issueId: '10001',
      issueKey: 'PLAT-12',
      fixVersions: [version('4.2', '2027-02-12')],
    });
    const r = await getIssueContext(world.deps, EDITOR, PLAT12);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.commitments.map((c) => c.id)).toEqual([c101, c104]);
    const [acme, globex] = r.value.commitments;
    expect(acme).toMatchObject({
      customerName: 'Acme Health',
      dueDate: '2027-01-31',
      forecastDate: '2027-02-12',
      slackDays: -12,
      status: 'AT_RISK',
      role: 'PRIMARY',
    });
    expect(globex).toMatchObject({
      customerName: 'Globex Logistics',
      dueDate: '2027-03-15',
      forecastDate: '2027-02-12',
      slackDays: 31,
    });
    expect(['ON_TRACK', 'WATCH']).toContain(globex?.status);
    expect(globex?.status).toBe('ON_TRACK');
    expect(acme?.reference).toMatch(/^C-1\d{2}$/); // sequential per site since v013
    expect(r.value.hostIssue).toMatchObject({ state: 'OK', isDone: false });
  });

  it('shows the issue its own promises only: PLAT-20 sees C-102, not the PLAT-12 pair', async () => {
    const { world, c102 } = await seeded();
    const r = await getIssueContext(world.deps, EDITOR, PLAT20);
    expect(r.ok && r.value.commitments.map((c) => c.id)).toEqual([c102]);
  });

  it('an issue nothing depends on has an empty, explicit view', async () => {
    const { world } = await seeded();
    const r = await getIssueContext(world.deps, EDITOR, { issueId: '99999', issueKey: 'NONE-1' });
    expect(r.ok && r.value).toMatchObject({
      commitments: [],
      closedCount: 0,
      commitmentsTruncated: false,
    });
  });

  it('counts closed commitments without listing them', async () => {
    const { world, c101 } = await seeded();
    const current = world.commitments.get(c101);
    const w = await waiveCommitment(
      world.deps,
      EDITOR,
      c101,
      current?.rowVersion ?? 0,
      'Customer cancelled the scope',
    );
    expect(w.ok).toBe(true);
    const r = await getIssueContext(world.deps, EDITOR, PLAT12);
    expect(r.ok && r.value.commitments).toHaveLength(1);
    expect(r.ok && r.value.closedCount).toBe(1);
  });

  it('one commitment on its own issue is a list of one', async () => {
    const { world, c102 } = await seeded();
    const r = await getIssueContext(world.deps, EDITOR, PLAT20);
    expect(r.ok && r.value.commitments).toHaveLength(1);
    expect(r.ok && r.value.commitments[0]?.id).toBe(c102);
  });
});

describe('getIssueContext: missing, deleted, inaccessible and partial Jira data is never healthy', () => {
  it.each(['NOT_FOUND', 'PERMISSION_DENIED', 'FETCH_FAILED', 'RATE_LIMITED'] as const)(
    'issue unavailable (%s) => UNKNOWN with an unavailable-evidence flag',
    async (reason) => {
      const { world, jira } = await seeded();
      jira.issues['PLAT-12'] = {
        ...unavailableIssue(reason),
        issueId: '10001',
        issueKey: 'PLAT-12',
      };
      const r = await getIssueContext(world.deps, EDITOR, PLAT12);
      if (!r.ok) throw new Error('expected ok');
      for (const row of r.value.commitments) {
        expect(row.status).toBe('UNKNOWN');
        expect(row.evidence).toBe('UNAVAILABLE');
        expect(row.slackDays).toBeNull();
      }
      expect(r.value.hostIssue).toMatchObject({ state: 'UNAVAILABLE', reason });
    },
  );

  it('a thrown facts read is contained: UNKNOWN, and the error text is not logged', async () => {
    const { world, jira } = await seeded();
    jira.issues['PLAT-12'] = 'THROW';
    const r = await getIssueContext(world.deps, EDITOR, PLAT12);
    expect(r.ok && r.value.commitments.every((c) => c.status === 'UNKNOWN')).toBe(true);
    expect(JSON.stringify(world.logs)).not.toContain('secret-detail-777');
  });

  it('an issue with no dates is UNKNOWN (add dates), not on track', async () => {
    const { world, jira } = await seeded();
    jira.issues['PLAT-12'] = issue({ issueId: '10001', issueKey: 'PLAT-12' });
    const r = await getIssueContext(world.deps, EDITOR, PLAT12);
    expect(r.ok && r.value.commitments.every((c) => c.status === 'UNKNOWN')).toBe(true);
    expect(r.ok && r.value.commitments[0]?.nextAction).toBe('ADD_DATES_TO_LINKED_WORK');
  });

  it('truncated child data is flagged partial and surfaced on the host issue', async () => {
    const { world, jira } = await seeded();
    jira.issues['PLAT-12'] = issue({
      issueId: '10001',
      issueKey: 'PLAT-12',
      fixVersions: [version('4.2', '2027-01-15')],
      childrenTruncated: true,
      openChildCount: 500,
    });
    const r = await getIssueContext(world.deps, EDITOR, PLAT12);
    expect(r.ok && r.value.commitments.every((c) => c.evidence === 'PARTIAL')).toBe(true);
    expect(r.ok && r.value.hostIssue).toMatchObject({
      childrenTruncated: true,
      openChildCount: 500,
    });
  });

  it('a done host issue is reported as such', async () => {
    const { world, jira } = await seeded();
    jira.issues['PLAT-12'] = doneIssue('2026-12-11', { issueId: '10001', issueKey: 'PLAT-12' });
    const r = await getIssueContext(world.deps, EDITOR, PLAT12);
    expect(r.ok && r.value.hostIssue).toMatchObject({ state: 'OK', isDone: true });
    expect(r.ok && r.value.commitments.every((c) => c.status === 'DELIVERED')).toBe(true);
  });
});

describe('getIssueContext: ARR is editor-only and absent, not hidden', () => {
  it('editors see ARR per row, formatted in whole dollars, and no summed exposure', async () => {
    const { world, jira } = await seeded();
    jira.issues['PLAT-12'] = issue({
      issueId: '10001',
      issueKey: 'PLAT-12',
      fixVersions: [version('4.2', '2027-02-12')],
    });
    const r = await getIssueContext(world.deps, EDITOR, PLAT12);
    if (!r.ok) throw new Error(r.error.message);
    expect(r.value.commitments.map((c) => c.arr)).toEqual([24_000_000, 18_000_000]);
    expect(r.value.commitments.map((c) => c.arrText)).toEqual(['$240,000', '$180,000']);
    expect(Object.keys(r.value)).not.toContain('exposedArr');
    expect(JSON.stringify(r.value)).not.toMatch(/exposure|exposed/i);
  });

  it('non-editors get no ARR key anywhere in the payload', async () => {
    const { world, jira } = await seeded();
    jira.issues['PLAT-12'] = issue({
      issueId: '10001',
      issueKey: 'PLAT-12',
      fixVersions: [version('4.2', '2027-02-12')],
    });
    const r = await getIssueContext(world.deps, VIEWER, PLAT12);
    if (!r.ok) throw new Error('expected ok');
    const json = JSON.stringify(r.value);
    for (const banned of ['"arr"', 'arrText', 'exposedArr', '24000000', '18000000', '$240,000']) {
      expect(json).not.toContain(banned);
    }
    for (const row of r.value.commitments) expect(Object.keys(row)).not.toContain('arr');
    expect(Object.keys(r.value)).not.toContain('exposedArr');
    // status, dates and slack are still visible to them
    expect(r.value.commitments[0]).toMatchObject({ status: 'AT_RISK', slackDays: -12 });
  });

  it('a failing authorizer fails closed to the non-editor shape', async () => {
    const { world } = await seeded();
    world.deps.authorizer.isEditor = () => Promise.reject(new Error('jira down'));
    const r = await getIssueContext(world.deps, EDITOR, PLAT12);
    expect(JSON.stringify(r)).not.toContain('"arr"');
  });
});

describe('getIssueContext is read-only', () => {
  it('writes nothing: no store, audit, outbox, property, queue or notification', async () => {
    const { world, jira } = await seeded();
    jira.issues['PLAT-12'] = issue({
      issueId: '10001',
      issueKey: 'PLAT-12',
      fixVersions: [version('4.2', '2027-02-12')],
    });
    const before = snapshot(world);
    const g = guardDeps(world.deps);
    const r = await getIssueContext(g.deps, EDITOR, PLAT12);
    expect(r.ok).toBe(true);
    expect(g.violations).toEqual([]);
    expect(g.calls.length).toBeGreaterThan(0);
    expect(snapshot(world)).toBe(before);
  });
});

describe('simulateSlip', () => {
  const run = (w: FakeWorld, who: typeof EDITOR | typeof VIEWER, host: HostIssue, input: unknown) =>
    simulateSlip(w.deps, who, host, input);

  it('PLAT-12 +28 days (release 15 Jan -> 12 Feb): Acme At risk and 12 days late, Globex independently fine', async () => {
    const { world, c101, c104 } = await seeded();
    const r = await run(world, EDITOR, PLAT12, { delayDays: 28 });
    if (!r.ok) throw new Error(r.error.message);
    expect(r.value).toMatchObject({
      simulation: 'NOT_SAVED',
      issueKey: 'PLAT-12',
      delayDays: 28,
      currentDeliveryDate: '2027-01-15',
      hypotheticalDeliveryDate: '2027-02-12',
      worsenedCount: 1,
    });
    expect(r.value.affectedCommitmentIds).toEqual([c101, c104]);
    const [acme, globex] = r.value.commitments;
    expect(acme).toMatchObject({
      customerName: 'Acme Health',
      statusChanged: true,
      slackChangeDays: -28,
      before: { status: 'ON_TRACK', forecastDate: '2027-01-15', slackDays: 16 },
      after: {
        status: 'AT_RISK',
        forecastDate: '2027-02-12',
        slackDays: -12,
        nextAction: 'REVIEW_PLAN_OR_RENEGOTIATE',
      },
    });
    expect(acme?.after.reasonCodes).toContain('FORECAST_AFTER_DUE_DATE');
    expect(globex).toMatchObject({
      customerName: 'Globex Logistics',
      statusChanged: false,
      after: { status: 'ON_TRACK', slackDays: 31 },
    });
    // v2: the simulation reports per-promise changes only, never an ARR-at-risk total.
    expect(Object.keys(r.value)).not.toContain('exposure');
    expect(JSON.stringify(r.value)).not.toMatch(/exposure|exposed/i);
    expect(r.value.explanation).toContain('Acme Health');
  });

  it('accepts a target delivery date instead of a delay (same result)', async () => {
    const { world } = await seeded();
    const byDays = await run(world, EDITOR, PLAT12, { delayDays: 28 });
    const byDate = await run(world, EDITOR, PLAT12, { deliveryDate: '2027-02-12' });
    expect(byDate.ok && byDate.value).toEqual(byDays.ok && byDays.value);
  });

  it.each([0, 1, 14])('a %i-day slip is evaluated by the one engine', async (days) => {
    const { world } = await seeded();
    const r = await run(world, EDITOR, PLAT12, { delayDays: days });
    if (!r.ok) throw new Error(r.error.message);
    expect(r.value.delayDays).toBe(days);
    const acme = r.value.commitments[0];
    expect(acme?.after.slackDays).toBe(16 - days);
    if (days === 0) {
      expect(r.value.worsenedCount).toBe(0);
      expect(acme?.statusChanged).toBe(false);
    }
  });

  it('1 day moves nothing to a worse status; 14 days eats the margin to WATCH or worse for Acme', async () => {
    const { world } = await seeded();
    const one = await run(world, EDITOR, PLAT12, { delayDays: 1 });
    expect(one.ok && one.value.commitments[0]?.after.status).toBe('ON_TRACK');
    const fourteen = await run(world, EDITOR, PLAT12, { delayDays: 14 });
    expect(fourteen.ok && fourteen.value.commitments[0]?.after).toMatchObject({
      status: 'WATCH',
      slackDays: 2,
    });
  });

  it('PLAT-20 +14 days: C-102 (due 15 Feb, forecast 10 Feb) lands 9 days late, ledger untouched', async () => {
    const { world, c102 } = await seeded();
    const r = await run(world, EDITOR, PLAT20, { delayDays: 14 });
    if (!r.ok) throw new Error(r.error.message);
    expect(r.value.commitments[0]).toMatchObject({
      id: c102,
      before: { forecastDate: '2027-02-10', slackDays: 5 },
      after: { forecastDate: '2027-02-24', slackDays: -9, status: 'AT_RISK' },
    });
    expect(world.commitments.get(c102)?.riskStatus).not.toBe('AT_RISK');
  });

  it('after the contractual date has passed the same slip is BREACHED (engine decides)', async () => {
    const { world } = await seeded();
    world.clock.set('2027-02-16');
    const r = await run(world, EDITOR, PLAT20, { delayDays: 14 });
    expect(r.ok && r.value.commitments[0]?.after.status).toBe('BREACHED');
  });

  it('unavailable Jira data stays UNKNOWN before and after: a slip cannot create evidence', async () => {
    const { world, jira } = await seeded();
    jira.issues['PLAT-12'] = {
      ...unavailableIssue('FETCH_FAILED'),
      issueId: '10001',
      issueKey: 'PLAT-12',
    };
    const r = await run(world, EDITOR, PLAT12, { delayDays: 30 });
    if (!r.ok) throw new Error(r.error.message);
    expect(r.value.currentDeliveryDate).toBeNull();
    for (const c of r.value.commitments) {
      expect(c.before.status).toBe('UNKNOWN');
      expect(c.after.status).toBe('UNKNOWN');
      expect(c.statusChanged).toBe(false);
    }
    expect(r.value.explanation).toContain('carries no delivery dates');
  });

  it.each([
    [{}, 'delayDays'],
    [{ delayDays: 5, deliveryDate: '2027-02-12' }, 'delayDays'],
    [{ delayDays: -1 }, 'delayDays'],
    [{ delayDays: 366 }, 'delayDays'],
    [{ delayDays: 1.5 }, 'delayDays'],
    [{ delayDays: '14' }, 'delayDays'],
    [{ delayDays: Number.NaN }, 'delayDays'],
    [{ deliveryDate: 'tomorrow' }, 'deliveryDate'],
    [{ deliveryDate: '2027-02-30' }, 'deliveryDate'],
    [{ deliveryDate: 20270212 }, 'deliveryDate'],
    [{ deliveryDate: '2027-01-01' }, 'deliveryDate'], // earlier than the current delivery date
    [{ deliveryDate: '2029-01-01' }, 'deliveryDate'], // more than a year later
    [null, 'delayDays'],
    ['14', 'delayDays'],
  ])('invalid input %j is a validation error on %s and touches nothing', async (input, field) => {
    const { world } = await seeded();
    const before = snapshot(world);
    const r = await run(world, EDITOR, PLAT12, input);
    expect(!r.ok && r.error.code).toBe('VALIDATION_FAILED');
    expect(!r.ok && r.error.field).toBe(field);
    expect(snapshot(world)).toBe(before);
  });

  it('a target date needs dates to move from', async () => {
    const { world, jira } = await seeded();
    jira.issues['PLAT-12'] = issue({ issueId: '10001', issueKey: 'PLAT-12' });
    const r = await run(world, EDITOR, PLAT12, { deliveryDate: '2027-02-12' });
    expect(!r.ok && r.error.field).toBe('deliveryDate');
  });

  it('an issue nothing depends on: empty, explicit, valid', async () => {
    const { world } = await seeded();
    const r = await run(world, EDITOR, { issueId: '99999', issueKey: 'NONE-1' }, { delayDays: 7 });
    expect(r.ok && r.value.commitments).toEqual([]);
    expect(r.ok && r.value.explanation).toBe('No open customer commitment depends on NONE-1.');
  });

  it('repeating an identical simulation returns an equivalent result', async () => {
    const { world } = await seeded();
    const a = await run(world, EDITOR, PLAT12, { delayDays: 28 });
    const b = await run(world, EDITOR, PLAT12, { delayDays: 28 });
    expect(a).toEqual(b);
  });

  it('non-editors get no ARR key anywhere (not null, absent) but still see the impact', async () => {
    const { world } = await seeded();
    const r = await run(world, VIEWER, PLAT12, { delayDays: 28 });
    if (!r.ok) throw new Error(r.error.message);
    const json = JSON.stringify(r.value);
    for (const banned of ['"arr"', '"exposure"', '24000000', '18000000']) {
      expect(json).not.toContain(banned);
    }
    expect(Object.keys(r.value)).not.toContain('exposure');
    expect(r.value.commitments[0]?.after.status).toBe('AT_RISK');
  });

  it('a failing authorizer degrades to the non-editor shape', async () => {
    const { world } = await seeded();
    world.deps.authorizer.isEditor = () => Promise.reject(new Error('down'));
    const r = await run(world, EDITOR, PLAT12, { delayDays: 28 });
    expect(JSON.stringify(r)).not.toContain('"arr"');
    expect(JSON.stringify(r)).not.toContain('"exposure"');
  });
});

describe('simulateSlip has no side effects (mandatory)', () => {
  const inputs = [
    { delayDays: 28 },
    { delayDays: 0 },
    { deliveryDate: '2027-02-12' },
    { delayDays: -3 },
  ];

  it.each(inputs.map((i) => [JSON.stringify(i), i] as const))(
    'for %s: every write port is refused, nothing is stored, no id is minted',
    async (_label, input) => {
      const { world } = await seeded();
      const before = snapshot(world);
      const g = guardDeps(world.deps);
      await simulateSlip(g.deps, EDITOR, PLAT12, input);
      await simulateSlip(g.deps, VIEWER, PLAT12, input);
      expect(g.violations).toEqual([]);
      expect(snapshot(world)).toBe(before);
    },
  );

  it('explicitly: no commitment update, audit, outbox, property, Jira write, queue, notification or lifecycle change', async () => {
    const { world, c101 } = await seeded();
    const row = world.commitments.get(c101);
    const counts = () => [
      world.audit.length,
      world.pendingAudit.size,
      world.properties.size,
      world.queued.length,
      world.sentNotifications.length,
      world.gatewayCalls.length,
      world.evaluations.length,
    ];
    const before = counts();
    const g = guardDeps(world.deps);
    const r = await simulateSlip(g.deps, EDITOR, PLAT12, { delayDays: 60 });
    expect(r.ok).toBe(true);
    expect(
      g.calls.filter(
        (c) =>
          /^(commitments|audit|settings|notifications|acceptances|issueProperties|queue|notifier|acceptanceGateway|evaluations)\./.test(
            c,
          ) && !/\.(get|getById|list|listOpen|latest|listByCommitment)$/.test(c),
      ),
    ).toEqual([]);
    expect(world.commitments.get(c101)).toEqual(row);
    expect(counts()).toEqual(before);
  });

  it('the guard really trips on a write, so a future side effect fails these tests', async () => {
    const { world } = await seeded();
    const g = guardDeps(world.deps);
    expect(() => g.deps.commitments.setRiskStatus('x', 'UNKNOWN', 'AT_RISK')).toThrow(/read-only/);
    expect(() => g.deps.ids()).toThrow(/read-only/);
    expect(() =>
      g.deps.notifier.notifyOwner({} as Parameters<typeof g.deps.notifier.notifyOwner>[0]),
    ).toThrow(/read-only/);
    expect(g.violations).toEqual(['commitments.setRiskStatus', 'ids', 'notifier.notifyOwner']);
  });
});
