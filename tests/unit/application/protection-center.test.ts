import { describe, expect, it } from 'vitest';

import {
  activateCommitment,
  createCommitment,
  linkIssue,
} from '../../../src/application/ledger-service';
import { handleApiRequest } from '../../../src/application/api';
import type { Acceptance, StoredEvaluation } from '../../../src/application/ports';
import {
  getProtectionCenter,
  MAX_EVIDENCE_ISSUES,
  UNABLE,
} from '../../../src/application/protection-center';
import type { ProtectionCenterView } from '../../../src/application/protection-center';
import type { IssueEvidence } from '../../../src/domain/forecast/evidence-quality';
import type { EvaluationStatus } from '../../../src/domain/forecast/forecast.types';
import { dateOnly, instant } from '../../helpers/builders';
import type { FakeWorld } from '../../helpers/fakes';
import { activeLinkedCommitment, ADMIN, EDITOR, VIEWER } from '../../helpers/scenario';

const ok = (over: Partial<Extract<IssueEvidence, { read: 'OK' }>> = {}): IssueEvidence => ({
  read: 'OK',
  issueId: '10001',
  issueKey: 'PLAT-12',
  role: 'PRIMARY',
  assigned: true,
  isResolved: false,
  updatedOn: dateOnly('2026-12-10'),
  fixVersions: [{ id: '1', name: '4.2', released: false }],
  ...over,
});

async function load(
  world: FakeWorld,
  caller: { readonly accountId: string } = VIEWER,
): Promise<ProtectionCenterView> {
  const r = await getProtectionCenter(world.deps, caller);
  if (!r.ok) throw new Error(r.error.message);
  return r.value;
}

const area = (v: ProtectionCenterView, key: string) => v.coverage.find((c) => c.key === key);
const cats = (v: ProtectionCenterView) => v.actions.map((a) => a.category);

/** A second promise that shares the first one's Jira issue. */
async function secondOnSameIssue(world: FakeWorld, customer = 'Globex'): Promise<string> {
  const created = await createCommitment(world.deps, EDITOR, {
    customerName: customer,
    title: 'Shared engine work',
    dueDate: '2027-02-28',
    ownerAccountId: 'acct-owner-2',
    consequence: 'Credit',
    sourceRef: 'MSA 9',
  });
  if (!created.ok) throw new Error(created.error.message);
  const activated = await activateCommitment(
    world.deps,
    EDITOR,
    created.value.id,
    created.value.rowVersion,
  );
  if (!activated.ok) throw new Error(activated.error.message);
  const linked = await linkIssue(world.deps, EDITOR, created.value.id, 'PLAT-12', 'PRIMARY');
  if (!linked.ok) throw new Error(linked.error.message);
  return created.value.id;
}

describe('getProtectionCenter: evidence from real stored and Jira facts', () => {
  it('raises one unowned-work action for an issue shared by two promises and lists both', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    const otherId = await secondOnSameIssue(world);
    world.behaviour.evidence = [ok({ assigned: false })];
    const v = await load(world);
    const unowned = v.actions.filter((a) => a.category === 'UNOWNED_WORK');
    expect(unowned).toHaveLength(1);
    expect(unowned[0]?.promises.map((p) => p.id).sort()).toEqual([commitment.id, otherId].sort());
    expect(unowned[0]?.issueKeys).toEqual(['PLAT-12']);
    expect([...(unowned[0]?.owners ?? [])].sort()).toEqual(['acct-owner-1', 'acct-owner-2']);
  });

  it('reads Jira once per distinct issue, not once per promise', async () => {
    const { world } = await activeLinkedCommitment();
    await secondOnSameIssue(world);
    world.behaviour.evidence = [ok()];
    const reads: number[] = [];
    const reader = world.deps.evidence;
    const original = reader.read.bind(reader);
    reader.read = (links) => {
      reads.push(links.length);
      return original(links);
    };
    await load(world);
    expect(reads).toEqual([1]);
  });

  it('weak evidence is a separate action from the missing owner', async () => {
    const { world } = await activeLinkedCommitment();
    world.behaviour.evidence = [ok({ assigned: false, fixVersions: [] })];
    const v = await load(world);
    expect(cats(v)).toContain('UNOWNED_WORK');
    expect(cats(v)).toContain('WEAK_EVIDENCE');
    const weak = v.actions.find((a) => a.category === 'WEAK_EVIDENCE');
    expect(weak?.explanation).toContain('No fix version');
    expect(weak?.explanation).not.toContain('Unassigned');
  });

  it('a Jira outage is reported as an area that could not be evaluated, not as no problems', async () => {
    const { world } = await activeLinkedCommitment();
    world.behaviour.evidence = 'THROW';
    const v = await load(world);
    expect(area(v, 'JIRA_EVIDENCE')?.state).toBe('UNAVAILABLE');
    expect(area(v, 'JIRA_EVIDENCE')?.note).toBe(UNABLE);
    expect(cats(v)).not.toContain('UNOWNED_WORK');
    expect(world.logs.some((l) => l.event === 'protection.evidence_read_failed')).toBe(true);
  });

  it('issues Jira refuses to answer for are counted as not verified, never as healthy', async () => {
    const { world } = await activeLinkedCommitment();
    world.behaviour.evidence = [
      { read: 'NOT_ACCESSIBLE', issueId: '10001', issueKey: 'PLAT-12', role: 'PRIMARY' },
    ];
    const v = await load(world);
    expect(area(v, 'JIRA_EVIDENCE')?.state).toBe('UNAVAILABLE');
  });

  it('a healthy answer is reported as evaluated with the real count', async () => {
    const { world } = await activeLinkedCommitment();
    world.behaviour.evidence = [ok()];
    const v = await load(world);
    expect(area(v, 'JIRA_EVIDENCE')).toMatchObject({ state: 'EVALUATED' });
    expect(area(v, 'JIRA_EVIDENCE')?.note).toContain('1 of 1 linked issue checked');
  });

  it('checks at most MAX_EVIDENCE_ISSUES issues and says how many it skipped', async () => {
    const { world } = await activeLinkedCommitment();
    // The fixture already holds PLAT-12, so there are `extra + 1` distinct issues in all.
    const extra = MAX_EVIDENCE_ISSUES + 5;
    for (let i = 0; i < extra; i += 1) {
      const created = await createCommitment(world.deps, EDITOR, {
        customerName: `Customer ${String(i)}`,
        title: `Promise ${String(i)}`,
        dueDate: '2027-12-31',
        ownerAccountId: 'acct-owner-1',
        consequence: 'Credit',
        sourceRef: 'MSA',
      });
      if (!created.ok) throw new Error(created.error.message);
      const a = await activateCommitment(
        world.deps,
        EDITOR,
        created.value.id,
        created.value.rowVersion,
      );
      if (!a.ok) throw new Error(a.error.message);
      world.links.set(`${created.value.id}:${String(20000 + i)}`, {
        commitmentId: created.value.id,
        issueId: String(20000 + i),
        issueKey: `BULK-${String(i + 1)}`,
        role: 'PRIMARY',
        createdAt: instant('2026-12-01T00:00:00Z'),
        createdBy: EDITOR.accountId,
        removedAt: null,
        removedBy: null,
      });
    }
    const sizes: number[] = [];
    (
      world.deps.evidence as {
        read: (
          l: readonly { issueId: string; issueKey: string; role: 'PRIMARY' | 'SUPPORTING' }[],
        ) => Promise<IssueEvidence[]>;
      }
    ).read = (links) => {
      sizes.push(links.length);
      return Promise.resolve(
        links.map((l) => ({ ...ok(), issueId: l.issueId, issueKey: l.issueKey })),
      );
    };
    const v = await load(world);
    expect(sizes).toEqual([MAX_EVIDENCE_ISSUES]);
    expect(area(v, 'JIRA_EVIDENCE')?.state).toBe('PARTIAL');
    expect(area(v, 'JIRA_EVIDENCE')?.note).toContain(
      `${String(MAX_EVIDENCE_ISSUES)} of ${String(extra + 1)} linked issues checked`,
    );
    expect(area(v, 'JIRA_EVIDENCE')?.note).toContain('6 issues not checked');
  });
});

describe('getProtectionCenter: stored forecasts, drift and acceptance', () => {
  function seed(
    world: FakeWorld,
    id: string,
    rows: [string, string | null, EvaluationStatus, number | null][],
  ): void {
    world.evaluations.length = 0;
    rows.forEach(([day, forecast, status, slack], i) => {
      const e: StoredEvaluation = {
        id: `e-${String(i)}`,
        commitmentId: id,
        computedAt: instant(`${day}T10:00:00Z`),
        forecastP50: null,
        forecastP85: null,
        forecastDate: forecast === null ? null : dateOnly(forecast),
        slackDays: slack,
        status,
        method: 'TEST',
        inputsHash: `h-${String(i)}`,
        errorCode: null,
        errorDetail: null,
        snapshotJson: JSON.stringify({
          drivers: [
            {
              issueKey: 'PLAT-12',
              kind: 'FIX_VERSION_RELEASE',
              date: forecast ?? '2027-01-15',
              label: '4.2',
            },
          ],
        }),
      };
      world.evaluations.push(e);
    });
  }

  it('reads the stored status: an at-risk promise is the first, critical action', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    seed(world, commitment.id, [['2026-12-12', '2027-02-10', 'AT_RISK', -10]]);
    world.behaviour.evidence = [ok()];
    const v = await load(world);
    expect(v.actions[0]).toMatchObject({ category: 'PROMISE_RISK', severity: 'CRITICAL', rank: 1 });
    expect(v.actions[0]?.freshness).toBe('TODAY');
  });

  it('does not treat repeated evaluations with the same date as drift', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    seed(world, commitment.id, [
      ['2026-12-01', '2027-01-15', 'ON_TRACK', 16],
      ['2026-12-05', '2027-01-15', 'ON_TRACK', 16],
      ['2026-12-12', '2027-01-15', 'ON_TRACK', 16],
    ]);
    world.behaviour.evidence = [ok()];
    expect(cats(await load(world))).not.toContain('FORECAST_DETERIORATION');
  });

  it('flags a forecast that moved later and shows the release that carries several promises', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    seed(world, commitment.id, [
      ['2026-12-01', '2027-01-05', 'ON_TRACK', 26],
      ['2026-12-12', '2027-01-25', 'WATCH', 6],
    ]);
    world.behaviour.evidence = [ok()];
    const v = await load(world);
    expect(cats(v)).toContain('FORECAST_DETERIORATION');
    const rel = v.actions.find((a) => a.category === 'RELEASE_DEPENDENCY');
    expect(rel?.promises.map((p) => p.id)).toEqual([commitment.id]);
    expect(rel?.note).toMatch(/no slip is simulated/i);
  });

  function deliver(world: FakeWorld, id: string, state?: Acceptance['state']): void {
    const c = world.commitments.get(id);
    if (c === undefined) throw new Error('missing');
    world.commitments.set(id, { ...c, lifecycleState: 'DELIVERED_PENDING_ACCEPTANCE' });
    if (state === undefined) return;
    world.acceptances.set('acc-1', {
      id: 'acc-1',
      commitmentId: id,
      deliveryCycle: c.deliveryCycle,
      jsmRequestKey: 'SUP-1',
      jsmRequestId: '501',
      customerAccountId: 'acct-customer-1',
      state,
      decidedBy: null,
      decidedAt: null,
      note: null,
      lastErrorCode: null,
      createdAt: instant('2026-12-10T00:00:00Z'),
      updatedAt: instant('2026-12-10T00:00:00Z'),
    });
  }

  it('a customer-reported gap is a HIGH action and the promise is not marked fulfilled', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    deliver(world, commitment.id, 'GAP_REPORTED');
    const v = await load(world);
    const a = v.actions.find((x) => x.category === 'PENDING_ACCEPTANCE');
    expect(a).toMatchObject({ severity: 'HIGH', title: 'The customer reported a gap' });
    expect(world.commitments.get(commitment.id)?.lifecycleState).toBe(
      'DELIVERED_PENDING_ACCEPTANCE',
    );
  });

  it('waiting on the customer is MEDIUM and an accepted delivery raises nothing', async () => {
    const waiting = await activeLinkedCommitment();
    deliver(waiting.world, waiting.commitment.id, 'REQUESTED');
    const w = await load(waiting.world);
    expect(w.actions.find((x) => x.category === 'PENDING_ACCEPTANCE')?.severity).toBe('MEDIUM');
    const done = await activeLinkedCommitment();
    deliver(done.world, done.commitment.id, 'CONFIRMED');
    expect(cats(await load(done.world))).not.toContain('PENDING_ACCEPTANCE');
  });
});

describe('getProtectionCenter: setup, roles and empty states', () => {
  it('an administrator sees the missing editor group as a setup action; a viewer does not', async () => {
    const { world } = await activeLinkedCommitment();
    world.admins.add(ADMIN.accountId);
    world.behaviour.evidence = [ok()];
    const admin = await load(world, ADMIN);
    const gap = admin.actions.find((a) => a.id === 'CONFIGURATION:editors');
    expect(gap).toMatchObject({ severity: 'HIGH', target: { kind: 'settings' } });
    expect(area(admin, 'SETUP')?.state).toBe('EVALUATED');
    const viewer = await load(world, VIEWER);
    expect(cats(viewer)).not.toContain('CONFIGURATION');
    expect(area(viewer, 'SETUP')?.state).toBe('PARTIAL');
  });

  it('with nothing recorded it reports an empty portfolio, not a clean bill of health', async () => {
    const { world } = await activeLinkedCommitment();
    world.commitments.clear();
    world.links.clear();
    world.evaluations.length = 0;
    const v = await load(world);
    expect(v.actions).toEqual([]);
    expect(v.tracked).toBe(0);
    expect(v.open).toBe(0);
    expect(v.lastEvaluatedAt).toBeNull();
    expect(area(v, 'JIRA_EVIDENCE')?.note).toBe('No active promise has linked Jira work to check.');
  });

  it('a viewer and an editor get the same actions; the view never carries ARR', async () => {
    const { world } = await activeLinkedCommitment({ arr: 24_000_000 });
    world.behaviour.evidence = [ok({ assigned: false })];
    const viewer = await load(world, VIEWER);
    const editor = await load(world, EDITOR);
    expect(viewer.canEdit).toBe(false);
    expect(editor.canEdit).toBe(true);
    expect(viewer.actions).toEqual(editor.actions);
    const text = JSON.stringify(editor);
    expect(text).not.toContain('24000000');
    expect(text.toLowerCase()).not.toMatch(/"arr|exposure/);
  });
});

describe('getProtectionCenter: it changes nothing', () => {
  const snapshot = (w: FakeWorld) =>
    JSON.stringify({
      commitments: [...w.commitments.values()],
      links: [...w.links.values()],
      evaluations: w.evaluations,
      audit: w.audit,
      settings: [...w.settings.entries()],
      sent: w.sentNotifications,
      queued: w.queued,
      properties: [...w.properties.entries()],
      inbox: [...w.inbox.entries()],
      eventQueue: w.eventQueue,
      dirty: [...w.propertyDirty.entries()],
      acceptances: [...w.acceptances.entries()],
      notifications: [...w.notifications.entries()],
      pending: [...w.pendingAudit.entries()],
    });

  it('opening it leaves every record as it was, for every role', async () => {
    const { world } = await activeLinkedCommitment();
    world.admins.add(ADMIN.accountId);
    world.behaviour.evidence = [ok({ assigned: false })];
    const before = snapshot(world);
    await load(world, VIEWER);
    await load(world, EDITOR);
    await load(world, ADMIN);
    expect(snapshot(world)).toBe(before);
    expect(world.logs.filter((l) => l.level === 'error')).toEqual([]);
  });

  it('is reachable through the API for a signed-in caller and refused without one', async () => {
    const { world } = await activeLinkedCommitment();
    world.behaviour.evidence = [ok()];
    const good = await handleApiRequest(
      world.deps,
      { ...VIEWER, module: 'GLOBAL_PAGE' },
      'getProtectionCenter',
      {},
    );
    expect(good.ok).toBe(true);
    const anonymous = await handleApiRequest(world.deps, null, 'getProtectionCenter', {});
    expect(anonymous).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
  });
});
