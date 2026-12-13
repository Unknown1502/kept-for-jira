import {
  activateCommitment,
  createCommitment,
  linkIssue,
} from '../../src/application/ledger-service';
import type { EditorCommitmentView } from '../../src/application/views';
import type { DeliveryFacts } from '../../src/domain/forecast/forecast.types';
import { doneIssue, facts, issue, version } from './builders';
import { makeWorld } from './fakes';
import type { FakeWorld } from './fakes';

export const EDITOR = { accountId: 'acct-editor-1' } as const;
export const VIEWER = { accountId: 'acct-viewer-1' } as const;
/** A Jira administrator (not an editor): the only role that may load or reset demo data. */
export const ADMIN = { accountId: 'acct-admin-1' } as const;
export const CUSTOMER = { accountId: 'acct-customer-1' } as const;

export const DUE = '2027-01-31';

/** Facts as Jira would report them right now (fetched at the fake clock's `now`). */
export function freshFacts(world: FakeWorld, issues: Parameters<typeof facts>[0]): DeliveryFacts {
  return facts(issues, { fetchedAt: world.clock.now() });
}

export function onTrackFacts(world: FakeWorld, release = '2027-01-15'): DeliveryFacts {
  return freshFacts(world, [
    issue({ issueId: '10001', issueKey: 'PLAT-12', fixVersions: [version('4.2', release)] }),
  ]);
}

export function deliveredFacts(world: FakeWorld): DeliveryFacts {
  return freshFacts(world, [doneIssue('2026-12-11', { issueId: '10001', issueKey: 'PLAT-12' })]);
}

export interface Scenario {
  world: FakeWorld;
  commitment: EditorCommitmentView;
}

/** An ACTIVE commitment linked (primary) to PLAT-12, owned by `acct-owner-1`, with ARR set. */
export async function activeLinkedCommitment(
  overrides: Record<string, unknown> = {},
): Promise<Scenario> {
  const world = makeWorld();
  world.behaviour.resolvable.set('PLAT-12', { issueId: '10001', issueKey: 'PLAT-12' });
  world.behaviour.facts = () => onTrackFacts(world);
  const created = await createCommitment(world.deps, EDITOR, {
    customerName: 'Acme Health (demo)',
    title: 'Scheduled PDF reports',
    dueDate: DUE,
    arr: 24_000_000,
    ownerAccountId: 'acct-owner-1',
    consequence: 'Termination right if more than 30 days late',
    sourceRef: 'MSA 4.2',
    ...overrides,
  });
  if (!created.ok) throw new Error(`fixture: ${created.error.message}`);
  const activated = await activateCommitment(
    world.deps,
    EDITOR,
    created.value.id,
    created.value.rowVersion,
  );
  if (!activated.ok) throw new Error(`fixture: ${activated.error.message}`);
  const linked = await linkIssue(world.deps, EDITOR, created.value.id, 'PLAT-12', 'PRIMARY');
  if (!linked.ok) throw new Error(`fixture: ${linked.error.message}`);
  // Linking claims the outbox slot and therefore bumps the row version (ADR 0007): hand back the
  // current row so callers hold the version an editor would see.
  const current = world.commitments.get(created.value.id);
  if (current === undefined) throw new Error('fixture: commitment vanished');
  return { world, commitment: { ...activated.value, rowVersion: current.rowVersion } };
}
