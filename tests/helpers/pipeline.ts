import {
  activateCommitment,
  createCommitment,
  linkIssue,
} from '../../src/application/ledger-service';
import type { CommitmentLink } from '../../src/application/ports';
import type { LinkedIssueFact } from '../../src/domain/forecast/forecast.types';
import { facts, issue, unavailableIssue, version } from './builders';
import { makeWorld } from './fakes';
import type { FakeWorld } from './fakes';
import { EDITOR } from './scenario';

export interface Jira {
  /** What "Jira" currently says about each issue key. Tests mutate it between events. */
  issues: Record<string, LinkedIssueFact | 'THROW'>;
  /** Advances the fake clock on every facts read, to model Jira latency (ms). */
  latencyMs: number;
  reads: number;
}

export const OWNER_ACME = 'acct-owner-acme';
export const OWNER_GLOBEX = 'acct-owner-globex';

async function create(
  world: FakeWorld,
  customer: string,
  due: string,
  arr: number,
  key: string,
  owner: string,
): Promise<string> {
  const c = await createCommitment(world.deps, EDITOR, {
    customerName: customer,
    title: `${customer} promise`,
    dueDate: due,
    arr,
    ownerAccountId: owner,
  });
  if (!c.ok) throw new Error(c.error.message);
  const a = await activateCommitment(world.deps, EDITOR, c.value.id, c.value.rowVersion);
  if (!a.ok) throw new Error(a.error.message);
  const l = await linkIssue(world.deps, EDITOR, c.value.id, key, 'PRIMARY');
  if (!l.ok) throw new Error(l.error.message);
  return c.value.id;
}

export const release = (key: string, id: string, date: string) =>
  issue({ issueId: id, issueKey: key, fixVersions: [version('4.2', date)] });

/** The seeded shape: C-101 (Acme) and C-104 (Globex) share PLAT-12; C-102 (Globex) is on PLAT-20. */
export async function seedPipeline(customize?: (world: FakeWorld) => void) {
  const world = makeWorld();
  customize?.(world);
  world.behaviour.resolvable.set('PLAT-12', { issueId: '10001', issueKey: 'PLAT-12' });
  world.behaviour.resolvable.set('PLAT-20', { issueId: '10020', issueKey: 'PLAT-20' });
  const jira: Jira = {
    issues: {
      'PLAT-12': release('PLAT-12', '10001', '2027-01-15'),
      'PLAT-20': issue({
        issueId: '10020',
        issueKey: 'PLAT-20',
        fixVersions: [version('4.3', '2027-02-10')],
      }),
    },
    latencyMs: 0,
    reads: 0,
  };
  (world.deps as { facts: unknown }).facts = {
    read: (links: readonly CommitmentLink[]) => {
      jira.reads += 1;
      if (jira.latencyMs > 0) {
        world.clock.set(
          world.clock.today(),
          new Date(Date.parse(world.clock.now()) + jira.latencyMs).toISOString().slice(11, 23),
        );
      }
      const list = links.map((l) => {
        const fact = jira.issues[l.issueKey];
        if (fact === 'THROW') throw new Error('jira down: secret-detail-777');
        if (fact === undefined) {
          return { ...unavailableIssue('NOT_FOUND'), issueId: l.issueId, issueKey: l.issueKey };
        }
        return { ...fact, role: l.role };
      });
      return Promise.resolve(facts(list, { fetchedAt: world.clock.now() }));
    },
  };
  const c101 = await create(world, 'Acme Health', '2027-01-31', 24_000_000, 'PLAT-12', OWNER_ACME);
  const c104 = await create(
    world,
    'Globex Logistics',
    '2027-03-15',
    18_000_000,
    'PLAT-12',
    OWNER_GLOBEX,
  );
  const c102 = await create(world, 'Globex Logistics', '2027-02-15', 0, 'PLAT-20', OWNER_GLOBEX);
  return { world, jira, c101, c104, c102 };
}

export function issueUpdatedPayload(
  issueId: string,
  fields: string[],
  over: { changelogId?: string; timestamp?: number; selfGenerated?: boolean } = {},
) {
  return {
    issue: { id: issueId, key: issueId === '10001' ? 'PLAT-12' : 'PLAT-20' },
    changelog: { id: over.changelogId ?? '700', items: fields.map((field) => ({ field })) },
    timestamp: String(over.timestamp ?? Date.parse('2026-12-12T12:00:00.000Z')),
    selfGenerated: over.selfGenerated ?? false,
  };
}
