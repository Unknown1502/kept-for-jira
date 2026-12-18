import { describe, expect, it } from 'vitest';

import { createCommitment, linkIssue } from '../../../src/application/ledger-service';
import { simulateCommitmentSlip } from '../../../src/application/issue-context';
import {
  MAX_RELEASE_COMMITMENTS,
  PREVIEW_ONLY_NOTICE,
  listReleaseVersions,
  previewReleaseSlip,
} from '../../../src/application/release-impact';
import type {
  ReleaseImpactReady,
  ReleaseImpactResult,
} from '../../../src/application/release-impact';
import { formatDate } from '../../../src/application/presentation/format';
import type { FakeWorld } from '../../helpers/fakes';
import { dateOnly, doneIssue, issue, unavailableIssue } from '../../helpers/builders';
import { activeLinkedCommitment, EDITOR, freshFacts, VIEWER } from '../../helpers/scenario';

const VERSION_ID = '501';
const version = (releaseDate: string | null, released = false) => ({
  id: VERSION_ID,
  name: '4.2',
  released,
  releaseDate: releaseDate === null ? null : dateOnly(releaseDate),
});
const projectVersion = (over: Record<string, unknown> = {}) => ({
  id: VERSION_ID,
  name: '4.2',
  released: false,
  archived: false,
  releaseDate: dateOnly('2027-01-15'),
  ...over,
});

/** The contract date is Jan 31 2027, grace 0, "30 days late" consequence (Mar 2). Release 4.2 is Jan 15. */
async function setup(
  over: { versions?: unknown; facts?: () => ReturnType<typeof freshFacts>; grace?: number } = {},
) {
  const s = await activeLinkedCommitment({ graceDays: over.grace ?? 0 });
  const { world } = s;
  world.behaviour.releases.set('PLAT', [projectVersion()] as never);
  world.resolver.versions.set(VERSION_ID, ['10001']);
  world.behaviour.facts =
    over.facts ??
    (() =>
      freshFacts(world, [
        issue({
          issueId: '10001',
          issueKey: 'PLAT-12',
          fixVersions: [version('2027-01-15')],
        }),
      ]));
  return s;
}

async function preview(
  world: FakeWorld,
  proposedDate: unknown,
  extra: Record<string, unknown> = {},
  who: { accountId: string } = VIEWER,
): Promise<ReleaseImpactResult> {
  const r = await previewReleaseSlip(world.deps, who, {
    projectKey: 'PLAT',
    versionId: VERSION_ID,
    proposedDate,
    ...extra,
  });
  if (!r.ok) throw new Error(`${r.error.field ?? ''}: ${r.error.message}`);
  return r.value;
}
const ready = (r: ReleaseImpactResult): ReleaseImpactReady => {
  if (r.state !== 'READY') throw new Error(`unavailable: ${r.message}`);
  return r;
};

describe('release slip impact: what changes when the release moves', () => {
  it('a later release pushes an on-track promise to At risk, with before and after side by side', async () => {
    const { world, commitment } = await setup();
    const r = ready(await preview(world, '2027-02-10'));
    expect(r.simulation).toBe('NOT_SAVED');
    expect(r.notice).toBe('Preview only — no Jira or Kept records were changed.');
    expect(r.version).toMatchObject({
      name: '4.2',
      currentReleaseDate: '2027-01-15',
      proposedReleaseDate: '2027-02-10',
      shiftDays: 26,
      direction: 'LATER',
    });
    const row = r.commitments[0];
    expect(row).toMatchObject({
      id: commitment.id,
      contractDate: '2027-01-31',
      evaluable: true,
      changesRisk: true,
      crossesIntoAtRisk: true,
      crossesIntoWatch: false,
      reachesBreachDate: true,
      improves: false,
      forecastMovedDays: 26,
      slackChangeDays: -26,
    });
    expect(row?.before).toMatchObject({
      status: 'ON_TRACK',
      forecastDate: '2027-01-15',
      slackDays: 16,
    });
    expect(row?.after).toMatchObject({
      status: 'AT_RISK',
      forecastDate: '2027-02-10',
      slackDays: -10,
    });
    expect(row?.linkedIssues).toEqual([{ issueKey: 'PLAT-12', role: 'PRIMARY' }]);
    expect(r.summary).toMatchObject({
      affected: 1,
      evaluated: 1,
      notEvaluated: 0,
      riskChanged: 1,
      becomeAtRisk: 1,
      becomeWatch: 0,
      potentiallyBreached: 1,
      stayOnTrack: 0,
    });
    expect(r.summary.sentence).toContain('could put 1 commitment at risk');
    expect(r.summary.sentence).toContain(
      `Moving release 4.2 from ${formatDate(dateOnly('2027-01-15'))} to ${formatDate(dateOnly('2027-02-10'))}`,
    );
    expect(r.coverage).toEqual({ complete: true, notes: [] });
  });

  it('a small slip crosses into Watch, not At risk', async () => {
    const { world } = await setup();
    const r = ready(await preview(world, '2027-01-27'));
    expect(r.commitments[0]).toMatchObject({
      crossesIntoWatch: true,
      crossesIntoAtRisk: false,
      reachesBreachDate: false,
    });
    expect(r.commitments[0]?.after.status).toBe('WATCH');
    expect(r.summary.becomeWatch).toBe(1);
    expect(r.summary.sentence).toContain('move 1 commitment to Watch');
  });

  it('a slip that stays inside the margin leaves it on track and says so', async () => {
    const { world } = await setup();
    const r = ready(await preview(world, '2027-01-20'));
    expect(r.summary).toMatchObject({ stayOnTrack: 1, riskChanged: 0, becomeAtRisk: 0 });
    expect(r.summary.sentence).toContain('would not move any');
  });

  it('flags when the forecast reaches the consequence date written in the contract', async () => {
    const { world } = await setup();
    const near = ready(await preview(world, '2027-02-10'));
    expect(near.commitments[0]?.reachesConsequence).toBeNull();
    const far = ready(await preview(world, '2027-03-15'));
    expect(far.commitments[0]?.reachesConsequence).toContain('after');
  });

  it('grace days move the date the contract allows: a short slip inside the grace is not "past the contract date"', async () => {
    const { world } = await setup({ grace: 20 });
    const r = ready(await preview(world, '2027-02-10'));
    expect(r.commitments[0]?.after.status).toBe('AT_RISK');
    expect(r.commitments[0]?.reachesBreachDate).toBe(false);
    expect(r.summary.potentiallyBreached).toBe(0);
  });

  it('an earlier release can improve a promise, and the preview says it improves, not worsens', async () => {
    const { world } = await setup({
      facts: () => undefined as never,
    });
    world.behaviour.facts = () =>
      freshFacts(world, [
        issue({ issueId: '10001', issueKey: 'PLAT-12', fixVersions: [version('2027-02-05')] }),
      ]);
    world.behaviour.releases.set('PLAT', [
      projectVersion({ releaseDate: dateOnly('2027-02-05') }),
    ] as never);
    const r = ready(await preview(world, '2027-01-10'));
    expect(r.version.direction).toBe('EARLIER');
    expect(r.version.shiftDays).toBe(-26);
    expect(r.commitments[0]).toMatchObject({ improves: true, changesRisk: true });
    expect(r.commitments[0]?.before.status).toBe('AT_RISK');
    expect(r.commitments[0]?.after.status).toBe('ON_TRACK');
    expect(r.summary).toMatchObject({ improved: 1, becomeAtRisk: 0 });
    expect(r.summary.sentence).toContain('could improve 1 commitment');
  });

  it('uses the same engine as the issue what-if: the same shift gives the same forecast', async () => {
    const { world, commitment } = await setup();
    const release = ready(await preview(world, '2027-01-29')); // +14 days
    const issueSlip = await simulateCommitmentSlip(world.deps, VIEWER, commitment.id, {
      delayDays: 14,
    });
    expect(issueSlip.ok).toBe(true);
    if (!issueSlip.ok) return;
    expect(release.commitments[0]?.after.forecastDate).toBe(
      issueSlip.value.commitments[0]?.after.forecastDate,
    );
    expect(release.commitments[0]?.after.status).toBe(issueSlip.value.commitments[0]?.after.status);
    expect(release.commitments[0]?.before.status).toBe(
      issueSlip.value.commitments[0]?.before.status,
    );
  });
});

describe('release slip impact: shared work and several commitments', () => {
  it('lists each affected commitment once, even when they share the same Jira issue', async () => {
    const { world, commitment } = await setup();
    const second = await createCommitment(world.deps, EDITOR, {
      customerName: 'Beta Corp',
      title: 'Single sign-on',
      dueDate: '2027-02-28',
      ownerAccountId: 'acct-owner-2',
      consequence: 'Credit',
      sourceRef: 'Order form',
    });
    if (!second.ok) throw new Error(second.error.message);
    expect((await linkIssue(world.deps, EDITOR, second.value.id, 'PLAT-12', 'PRIMARY')).ok).toBe(
      true,
    );
    // make it ACTIVE so it is forecast
    const stored = world.commitments.get(second.value.id);
    if (stored === undefined) throw new Error('missing');
    world.commitments.set(second.value.id, { ...stored, lifecycleState: 'ACTIVE' });
    // the issue appears twice in what Jira returns for the version (as itself and as a parent)
    world.resolver.versions.set(VERSION_ID, ['10001', '10001']);
    const r = ready(await preview(world, '2027-02-10'));
    expect(r.commitments.map((c) => c.id).sort()).toEqual([commitment.id, second.value.id].sort());
    expect(r.summary.affected).toBe(2);
    expect(new Set(r.commitments.map((c) => c.id)).size).toBe(2);
  });

  it('ranks the worst proposed outcome first', async () => {
    const { world } = await setup();
    const second = await createCommitment(world.deps, EDITOR, {
      customerName: 'Beta Corp',
      title: 'Single sign-on',
      dueDate: '2027-06-30',
      ownerAccountId: 'acct-owner-2',
      consequence: 'Credit',
      sourceRef: 'Order form',
    });
    if (!second.ok) throw new Error(second.error.message);
    await linkIssue(world.deps, EDITOR, second.value.id, 'PLAT-12', 'PRIMARY');
    const stored = world.commitments.get(second.value.id);
    if (stored === undefined) throw new Error('missing');
    world.commitments.set(second.value.id, { ...stored, lifecycleState: 'ACTIVE' });
    const r = ready(await preview(world, '2027-02-10'));
    expect(r.commitments.map((c) => c.customerName)).toEqual(['Acme Health (demo)', 'Beta Corp']);
    expect(r.commitments[0]?.after.status).toBe('AT_RISK');
    expect(r.commitments[1]?.after.status).toBe('ON_TRACK');
    expect(r.summary).toMatchObject({ becomeAtRisk: 1, stayOnTrack: 1, affected: 2 });
  });

  it('says plainly when no commitment depends on the release', async () => {
    const { world } = await setup();
    world.resolver.versions.set(VERSION_ID, ['99999']);
    const r = ready(await preview(world, '2027-02-10'));
    expect(r.commitments).toEqual([]);
    expect(r.summary.sentence).toContain('no open Kept commitment depends on this release');
    expect(r.coverage.complete).toBe(true);
  });

  it('leaves Draft commitments out of the numbers and tells the user', async () => {
    const { world, commitment } = await setup();
    const stored = world.commitments.get(commitment.id);
    if (stored === undefined) throw new Error('missing');
    world.commitments.set(commitment.id, { ...stored, lifecycleState: 'DRAFT' });
    const r = ready(await preview(world, '2027-02-10'));
    expect(r.commitments).toEqual([]);
    expect(r.coverage.complete).toBe(false);
    expect(r.coverage.notes.join(' ')).toContain('Draft, Fulfilled or Waived');
  });
});

describe('release slip impact: partial and missing evidence is never presented as complete', () => {
  it('a commitment whose Jira work cannot be read is listed, counted nowhere, and marks the result partial', async () => {
    const { world } = await setup({
      facts: () => undefined as never,
    });
    world.behaviour.facts = () => freshFacts(world, [unavailableIssue('PERMISSION_DENIED')]);
    const r = ready(await preview(world, '2027-02-10'));
    expect(r.commitments[0]).toMatchObject({ evaluable: false });
    expect(r.commitments[0]?.notEvaluableReason).toContain('could not read');
    expect(r.summary).toMatchObject({
      affected: 1,
      evaluated: 0,
      notEvaluated: 1,
      becomeAtRisk: 0,
    });
    expect(r.coverage.complete).toBe(false);
    expect(r.summary.sentence).toContain('partial result');
  });

  it('a whole Jira outage on the facts read is partial, not an exception', async () => {
    const { world } = await setup();
    world.behaviour.facts = () => Promise.reject(new Error('jira down'));
    const r = ready(await preview(world, '2027-02-10'));
    expect(r.summary.notEvaluated).toBe(1);
    expect(r.coverage.complete).toBe(false);
  });

  it('an issue list Jira truncated makes the result partial and says why', async () => {
    const { world } = await setup();
    world.resolver.versionsTruncated = true;
    const r = ready(await preview(world, '2027-02-10'));
    expect(r.coverage.complete).toBe(false);
    expect(r.coverage.notes[0]).toContain('only the first issues');
    expect(r.summary.sentence).toContain('partial result');
  });

  it(`evaluates at most ${String(MAX_RELEASE_COMMITMENTS)} commitments and counts the rest`, async () => {
    const { world, commitment } = await setup();
    const template = world.commitments.get(commitment.id);
    if (template === undefined) throw new Error('missing');
    const ids: string[] = ['10001'];
    for (let i = 0; i < MAX_RELEASE_COMMITMENTS + 3; i += 1) {
      const id = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
      world.commitments.set(id, {
        ...template,
        id: id as never,
        reference: `C-${String(900 + i)}`,
      });
      world.links.set(`${id}|10001`, {
        commitmentId: id,
        issueId: '10001',
        issueKey: 'PLAT-12',
        role: 'PRIMARY',
        createdAt: world.clock.now(),
        createdBy: 'x',
        removedAt: null,
        removedBy: null,
      });
    }
    world.resolver.versions.set(VERSION_ID, ids);
    const r = ready(await preview(world, '2027-02-10'));
    expect(r.commitments).toHaveLength(MAX_RELEASE_COMMITMENTS);
    expect(r.coverage.notes.join(' ')).toContain('not shown');
    expect(r.coverage.complete).toBe(false);
  });
});

describe('release slip impact: when the analysis cannot be completed it explains why', () => {
  const code = async (world: FakeWorld, date: unknown): Promise<string> => {
    const r = await preview(world, date);
    if (r.state !== 'UNAVAILABLE') throw new Error('expected unavailable');
    expect(r.notice).toBe(PREVIEW_ONLY_NOTICE);
    expect(r.message.length).toBeGreaterThan(20);
    return r.code;
  };

  it('a release with no current date has nothing to move', async () => {
    const { world } = await setup();
    world.behaviour.releases.set('PLAT', [projectVersion({ releaseDate: null })] as never);
    expect(await code(world, '2027-02-10')).toBe('NO_CURRENT_DATE');
  });

  it('a proposed date equal to the current one is no change', async () => {
    const { world } = await setup();
    expect(await code(world, '2027-01-15')).toBe('NO_CHANGE');
  });

  it('a released or archived version is history and cannot slip', async () => {
    const { world } = await setup();
    world.behaviour.releases.set('PLAT', [projectVersion({ released: true })] as never);
    expect(await code(world, '2027-02-10')).toBe('VERSION_RELEASED');
    world.behaviour.releases.set('PLAT', [projectVersion({ archived: true })] as never);
    expect(await code(world, '2027-02-10')).toBe('VERSION_ARCHIVED');
  });

  it('more than a year of movement is refused', async () => {
    const { world } = await setup();
    expect(await code(world, '2028-06-01')).toBe('SHIFT_TOO_LARGE');
    expect(await code(world, '2025-06-01')).toBe('SHIFT_TOO_LARGE');
  });

  it('a version the user cannot see, or a project they cannot browse, is reported, not guessed', async () => {
    const { world } = await setup();
    world.behaviour.releases.set('PLAT', [] as never);
    expect(await code(world, '2027-02-10')).toBe('VERSION_NOT_FOUND');
    world.behaviour.releases.set('PLAT', 'PERMISSION_DENIED');
    expect(await code(world, '2027-02-10')).toBe('PROJECT_UNAVAILABLE');
    world.behaviour.releases.delete('PLAT');
    expect(await code(world, '2027-02-10')).toBe('PROJECT_UNAVAILABLE');
  });

  it('Jira failing to list the release’s issues is reported, never an empty "no impact"', async () => {
    const { world } = await setup();
    world.resolver.versions.set(VERSION_ID, 'ERR:RATE_LIMITED');
    expect(await code(world, '2027-02-10')).toBe('ISSUES_UNAVAILABLE');
  });

  it.each([
    [{ projectKey: 'plat', versionId: '501', proposedDate: '2027-02-10' }, 'projectKey'],
    [{ projectKey: 'PLAT', versionId: 'v-4.2', proposedDate: '2027-02-10' }, 'versionId'],
    [{ projectKey: 'PLAT', versionId: '501' }, 'proposedDate'],
    [{ projectKey: 'PLAT', versionId: '501', proposedDate: '' }, 'proposedDate'],
    [{ projectKey: 'PLAT', versionId: '501', proposedDate: '31/01/2027' }, 'proposedDate'],
    [{ projectKey: 'PLAT', versionId: '501', proposedDate: '2027-02-30' }, 'proposedDate'],
    [null, 'projectKey'],
  ])('rejects malformed input %j on %s', async (input, field) => {
    const { world } = await setup();
    const r = await previewReleaseSlip(world.deps, VIEWER, input);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.code).toBe('VALIDATION_FAILED');
      expect(r.error.field).toBe(field);
    }
  });
});

describe('release slip impact: nothing is saved, sent or changed', () => {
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
      gateway: w.gatewayCalls,
    });

  it('a preview, in either direction and for any role, leaves every record exactly as it was', async () => {
    const { world } = await setup();
    const before = snapshot(world);
    await preview(world, '2027-02-10', {}, EDITOR);
    await preview(world, '2027-01-02', {}, VIEWER);
    await preview(world, '2027-01-15', {}, VIEWER); // refused: no change
    expect(snapshot(world)).toBe(before);
    expect(world.logs.filter((l) => l.level === 'error')).toEqual([]);
  });

  it('never carries ARR, and a viewer and an editor get the same answer', async () => {
    const { world } = await setup();
    const asViewer = await preview(world, '2027-02-10', {}, VIEWER);
    const asEditor = await preview(world, '2027-02-10', {}, EDITOR);
    expect(asViewer).toEqual(asEditor);
    const text = JSON.stringify(asViewer);
    expect(text).not.toContain('24000000');
    expect(text.toLowerCase()).not.toContain('"arr');
  });

  it('does not mutate the Jira facts it read (a later real evaluation is unaffected)', async () => {
    const { world } = await setup();
    const f = freshFacts(world, [
      issue({ issueId: '10001', issueKey: 'PLAT-12', fixVersions: [version('2027-01-15')] }),
    ]);
    const frozen = JSON.stringify(f);
    world.behaviour.facts = f;
    await preview(world, '2027-02-10');
    expect(JSON.stringify(f)).toBe(frozen);
  });

  it('a done issue is not moved by a release it already shipped in', async () => {
    const { world } = await setup();
    world.behaviour.facts = () =>
      freshFacts(world, [
        doneIssue('2026-12-10', {
          issueId: '10001',
          issueKey: 'PLAT-12',
          fixVersions: [version('2027-01-15')],
        }),
      ]);
    const r = ready(await preview(world, '2027-02-10'));
    expect(r.commitments[0]?.after.status).toBe(r.commitments[0]?.before.status);
    expect(r.summary.becomeAtRisk).toBe(0);
  });
});

describe('listReleaseVersions', () => {
  it('offers only releases that can still slip, soonest first, and counts what it hid', async () => {
    const { world } = await setup();
    world.behaviour.releases.set('PLAT', [
      projectVersion({ id: '3', name: 'Later', releaseDate: dateOnly('2027-06-01') }),
      projectVersion({ id: '1', name: 'Soon', releaseDate: dateOnly('2027-01-15') }),
      projectVersion({ id: '2', name: 'Undated', releaseDate: null }),
      projectVersion({ id: '4', name: 'Shipped', released: true }),
      projectVersion({ id: '5', name: 'Old', archived: true }),
    ] as never);
    const r = await listReleaseVersions(world.deps, VIEWER, 'PLAT');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.versions.map((v) => v.name)).toEqual(['Soon', 'Later', 'Undated']);
    expect(r.value.hiddenCount).toBe(2);
    expect(r.value.projectKey).toBe('PLAT');
  });

  it('rejects a malformed project key and explains a Jira refusal', async () => {
    const { world } = await setup();
    const bad = await listReleaseVersions(world.deps, VIEWER, '../etc');
    expect(bad.ok).toBe(false);
    world.behaviour.releases.set('PLAT', 'PERMISSION_DENIED');
    const denied = await listReleaseVersions(world.deps, VIEWER, 'PLAT');
    expect(denied.ok).toBe(false);
    if (!denied.ok) expect(denied.error.message).toContain('does not let you');
  });
});
