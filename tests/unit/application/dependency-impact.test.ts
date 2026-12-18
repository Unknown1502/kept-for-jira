import { describe, expect, it } from 'vitest';

import { handleApiRequest } from '../../../src/application/api';
import {
  getDependencyImpact,
  MAX_DEPENDENCY_ISSUES,
  UNABLE,
} from '../../../src/application/dependency-impact';
import type { DependencyView } from '../../../src/application/dependency-impact';
import {
  activateCommitment,
  createCommitment,
  linkIssue,
} from '../../../src/application/ledger-service';
import type { StoredEvaluation } from '../../../src/application/ports';
import type { LinkedIssueFact } from '../../../src/domain/forecast/forecast.types';
import { dateOnly, instant, issue, unavailableIssue, version } from '../../helpers/builders';
import type { FakeWorld } from '../../helpers/fakes';
import { activeLinkedCommitment, EDITOR, freshFacts, VIEWER } from '../../helpers/scenario';

async function load(
  world: FakeWorld,
  query?: unknown,
  caller: { readonly accountId: string } = VIEWER,
): Promise<DependencyView> {
  const r = await getDependencyImpact(world.deps, caller, query);
  if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
  return r.value;
}

/** An active commitment linked to the given Jira keys (all resolvable in the fake). */
async function promise(
  world: FakeWorld,
  customer: string,
  keys: readonly string[],
): Promise<string> {
  const created = await createCommitment(world.deps, EDITOR, {
    customerName: customer,
    title: `Promise for ${customer}`,
    dueDate: '2027-03-31',
    ownerAccountId: 'acct-owner-1',
    consequence: 'Credit',
    sourceRef: 'MSA',
  });
  if (!created.ok) throw new Error(created.error.message);
  const activated = await activateCommitment(
    world.deps,
    EDITOR,
    created.value.id,
    created.value.rowVersion,
  );
  if (!activated.ok) throw new Error(activated.error.message);
  for (const key of keys) {
    const linked = await linkIssue(world.deps, EDITOR, created.value.id, key, 'PRIMARY');
    if (!linked.ok) throw new Error(linked.error.message);
  }
  return created.value.id;
}

function resolvable(world: FakeWorld, key: string, id: string): void {
  world.behaviour.resolvable.set(key, { issueId: id, issueKey: key });
}

function withFacts(world: FakeWorld, issues: readonly LinkedIssueFact[]): void {
  world.behaviour.facts = () => freshFacts(world, issues);
}

const v42 = version('4.2', '2027-01-15');
const v43 = version('4.3', '2027-02-20');
const plat = (key: string, id: string, versions = [v42]): LinkedIssueFact =>
  issue({ issueId: id, issueKey: key, projectKey: 'PLAT', fixVersions: versions });

describe('by Jira issue', () => {
  it('lists every promise that depends on one shared issue, each once', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    const other = await promise(world, 'Globex', ['PLAT-12']);
    withFacts(world, [plat('PLAT-12', '10001')]);
    const v = await load(world);
    const row = v.byIssue.find((i) => i.issueKey === 'PLAT-12');
    expect(row?.commitments.map((c) => c.id).sort()).toEqual([commitment.id, other].sort());
    expect(row?.shared).toBe(true);
  });

  it('keeps an issue used by one promise and marks it as not shared', async () => {
    const { world } = await activeLinkedCommitment();
    resolvable(world, 'PLAT-30', '10030');
    await promise(world, 'Globex', ['PLAT-30']);
    withFacts(world, [plat('PLAT-12', '10001'), plat('PLAT-30', '10030')]);
    const v = await load(world);
    expect(v.byIssue.find((i) => i.issueKey === 'PLAT-30')?.shared).toBe(false);
  });

  it('carries the stored risk and forecast of each promise, and no money', async () => {
    const { world, commitment } = await activeLinkedCommitment({ arr: 24_000_000 });
    const e: StoredEvaluation = {
      id: 'e1',
      commitmentId: commitment.id,
      computedAt: instant('2026-12-12T10:00:00Z'),
      forecastP50: null,
      forecastP85: null,
      forecastDate: dateOnly('2027-02-10'),
      slackDays: -10,
      status: 'AT_RISK',
      method: 'TEST',
      inputsHash: 'h',
      errorCode: null,
      errorDetail: null,
      snapshotJson: '{}',
    };
    world.evaluations.length = 0;
    world.evaluations.push(e);
    withFacts(world, [plat('PLAT-12', '10001')]);
    const v = await load(world, undefined, EDITOR);
    const ref = v.byIssue[0]?.commitments[0];
    expect(ref).toMatchObject({ risk: 'AT_RISK', forecastDate: '2027-02-10', slackDays: -10 });
    const text = JSON.stringify(v);
    expect(text).not.toContain('24000000');
    expect(text.toLowerCase()).not.toMatch(/"arr|exposure/);
  });

  it('only counts open promises: a waived one is not a dependency', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    const c = world.commitments.get(commitment.id);
    if (c !== undefined) world.commitments.set(commitment.id, { ...c, lifecycleState: 'WAIVED' });
    withFacts(world, [plat('PLAT-12', '10001')]);
    const v = await load(world);
    expect(v.byIssue).toEqual([]);
    expect(v.coverage.activeCommitments).toBe(0);
  });
});

describe('by fix version', () => {
  it('puts a promise under every fix version of its issues, counting it once per version', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    resolvable(world, 'PLAT-30', '10030');
    await promise(world, 'Globex', ['PLAT-30']);
    // PLAT-12 has two versions; the first promise appears under both.
    withFacts(world, [plat('PLAT-12', '10001', [v42, v43]), plat('PLAT-30', '10030', [v42])]);
    const v = await load(world);
    const r42 = v.byVersion.find((x) => x.name === '4.2');
    const r43 = v.byVersion.find((x) => x.name === '4.3');
    expect(r42?.commitments).toHaveLength(2);
    expect(r42?.releaseDate).toBe('2027-01-15');
    expect(r43?.commitments.map((c) => c.id)).toEqual([commitment.id]);
    expect(r42?.issueKeys).toEqual(['PLAT-12', 'PLAT-30']);
  });

  it('counts a promise once even when two of its issues sit in the same version', async () => {
    const { world } = await activeLinkedCommitment();
    resolvable(world, 'PLAT-31', '10031');
    const id = await promise(world, 'Globex', ['PLAT-12', 'PLAT-31']);
    withFacts(world, [plat('PLAT-12', '10001'), plat('PLAT-31', '10031')]);
    const v = await load(world);
    const row = v.byVersion.find((x) => x.name === '4.2');
    expect(row?.commitments.filter((c) => c.id === id)).toHaveLength(1);
  });

  it('lists work with no fix version apart, never under a made-up version', async () => {
    const { world } = await activeLinkedCommitment();
    withFacts(world, [plat('PLAT-12', '10001', [])]);
    const v = await load(world);
    expect(v.byVersion).toEqual([]);
    expect(v.withoutVersion.map((i) => i.issueKey)).toEqual(['PLAT-12']);
  });

  it('shows whether a release has shipped, as its own fact', async () => {
    const { world } = await activeLinkedCommitment();
    withFacts(world, [plat('PLAT-12', '10001', [version('4.0', '2026-11-01', true)])]);
    const v = await load(world);
    expect(v.byVersion[0]).toMatchObject({ name: '4.0', released: true });
  });
});

describe('coverage and failure', () => {
  it('lists active promises with no linked Jira work and keeps them out of the tables', async () => {
    const { world } = await activeLinkedCommitment();
    const loose = await promise(world, 'Initech', []);
    withFacts(world, [plat('PLAT-12', '10001')]);
    const v = await load(world);
    expect(v.unlinked.map((c) => c.id)).toEqual([loose]);
    expect(v.byIssue.flatMap((i) => i.commitments).some((c) => c.id === loose)).toBe(false);
  });

  it('an issue Jira will not show is listed as unreadable and counted, not as having no version', async () => {
    const { world } = await activeLinkedCommitment();
    const denied = unavailableIssue('PERMISSION_DENIED');
    withFacts(world, [{ ...denied, issueId: '10001', issueKey: 'PLAT-12' }]);
    const v = await load(world);
    expect(v.byIssue[0]).toMatchObject({ issueKey: 'PLAT-12', availability: 'UNAVAILABLE' });
    expect(v.withoutVersion).toEqual([]);
    expect(v.coverage.unreadableIssues).toBe(1);
  });

  it('a Jira outage keeps the issue table from stored links and marks the versions unavailable', async () => {
    const { world } = await activeLinkedCommitment();
    world.behaviour.facts = () => Promise.reject(new Error('jira down'));
    const v = await load(world);
    expect(v.byIssue.map((i) => i.issueKey)).toEqual(['PLAT-12']);
    expect(v.byIssue[0]?.availability).toBe('NOT_CHECKED');
    expect(v.versions.available).toBe(false);
    expect(v.versions.note).toBe(UNABLE);
    expect(v.byVersion).toEqual([]);
  });

  it('reads at most MAX_DEPENDENCY_ISSUES issues and reports the rest as not checked', async () => {
    const { world } = await activeLinkedCommitment();
    const extra = MAX_DEPENDENCY_ISSUES + 4;
    for (let i = 0; i < extra; i += 1) {
      const key = `BULK-${String(i + 1)}`;
      resolvable(world, key, String(30000 + i));
      await promise(world, `C${String(i)}`, [key]);
    }
    const sizes: number[] = [];
    const reader = world.deps.facts;
    reader.read = (links) => {
      sizes.push(links.length);
      return Promise.resolve(
        freshFacts(
          world,
          links.map((l) => issue({ issueId: l.issueId, issueKey: l.issueKey, fixVersions: [v42] })),
        ),
      );
    };
    const v = await load(world);
    expect(sizes).toEqual([MAX_DEPENDENCY_ISSUES]);
    expect(v.coverage.linkedIssues).toBe(extra + 1);
    expect(v.coverage.skippedIssues).toBe(extra + 1 - MAX_DEPENDENCY_ISSUES);
    expect(v.byIssue.filter((i) => i.availability === 'NOT_CHECKED')).toHaveLength(
      v.coverage.skippedIssues,
    );
  });
});

describe('search and roles', () => {
  async function seeded(): Promise<FakeWorld> {
    const { world } = await activeLinkedCommitment();
    resolvable(world, 'PLAT-30', '10030');
    await promise(world, 'Globex', ['PLAT-30']);
    withFacts(world, [plat('PLAT-12', '10001', [v42]), plat('PLAT-30', '10030', [v43])]);
    return world;
  }

  it('finds an issue by key or a version by name, ignoring case', async () => {
    const world = await seeded();
    const byKey = await load(world, { search: 'plat-30' });
    expect(byKey.byIssue.map((i) => i.issueKey)).toEqual(['PLAT-30']);
    const byVersion = await load(world, { search: '4.2' });
    expect(byVersion.byVersion.map((x) => x.name)).toEqual(['4.2']);
    expect(byVersion.byIssue.map((i) => i.issueKey)).toEqual(['PLAT-12']);
  });

  it('treats an empty or malformed search as no search, and rejects a hostile one safely', async () => {
    const world = await seeded();
    expect((await load(world, { search: '' })).byIssue).toHaveLength(2);
    expect((await load(world, 42)).byIssue).toHaveLength(2);
    expect((await load(world, { search: 'x'.repeat(500) })).byIssue).toEqual([]);
  });

  it('gives a viewer and an editor the same answer', async () => {
    const world = await seeded();
    expect(await load(world, undefined, VIEWER)).toEqual(await load(world, undefined, EDITOR));
  });

  it('is reachable through the API for a signed-in caller only', async () => {
    const world = await seeded();
    const good = await handleApiRequest(
      world.deps,
      { ...VIEWER, module: 'GLOBAL_PAGE' },
      'getDependencyImpact',
      { query: {} },
    );
    expect(good.ok).toBe(true);
    const anonymous = await handleApiRequest(world.deps, null, 'getDependencyImpact', {});
    expect(anonymous).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
  });

  it('changes nothing', async () => {
    const world = await seeded();
    const snap = (): string =>
      JSON.stringify({
        c: [...world.commitments.values()],
        l: [...world.links.values()],
        e: world.evaluations,
        a: world.audit,
        s: [...world.settings.entries()],
        n: world.sentNotifications,
        q: world.queued,
        p: [...world.pendingAudit.entries()],
      });
    const before = snap();
    await load(world, undefined, VIEWER);
    await load(world, { search: '4.' }, EDITOR);
    expect(snap()).toBe(before);
    expect(world.logs.filter((l) => l.level === 'error')).toEqual([]);
  });
});
