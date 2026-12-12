import { describe, expect, it } from 'vitest';

import {
  activateCommitment,
  createCommitment,
  linkIssue,
  waiveCommitment,
} from '../../../src/application/ledger-service';
import { checkTransition } from '../../../src/application/workflow-guard';
import { makeWorld } from '../../helpers/fakes';
import type { FakeWorld } from '../../helpers/fakes';
import { guardDeps } from '../../helpers/readonly-deps';
import { EDITOR } from '../../helpers/scenario';

async function promise(
  world: FakeWorld,
  customerName: string,
  dueDate: string,
  options: { activate?: boolean; issueKey?: string } = {},
): Promise<{ id: string; rowVersion: number }> {
  const created = await createCommitment(world.deps, EDITOR, {
    customerName,
    title: `${customerName} promise`,
    dueDate,
    ownerAccountId: 'acct-owner-1',
  });
  if (!created.ok) throw new Error(created.error.message);
  let current = { id: created.value.id, rowVersion: created.value.rowVersion };
  if (options.activate !== false) {
    const a = await activateCommitment(world.deps, EDITOR, current.id, current.rowVersion);
    if (!a.ok) throw new Error(a.error.message);
    current = { id: a.value.id, rowVersion: a.value.rowVersion };
  }
  const linked = await linkIssue(
    world.deps,
    EDITOR,
    current.id,
    options.issueKey ?? 'PLAT-20',
    'PRIMARY',
  );
  if (!linked.ok) throw new Error(linked.error.message);
  const row = world.commitments.get(current.id);
  return { id: current.id, rowVersion: row?.rowVersion ?? 0 };
}

function worldWithIssues(): FakeWorld {
  const world = makeWorld();
  world.behaviour.resolvable.set('PLAT-20', { issueId: '10020', issueKey: 'PLAT-20' });
  world.behaviour.resolvable.set('PLAT-31', { issueId: '10031', issueKey: 'PLAT-31' });
  return world;
}

describe("checkTransition (Won't Do / Cancelled guard)", () => {
  it('allows the transition when no open promise depends on the work item', async () => {
    const world = worldWithIssues();
    expect(await checkTransition(world.deps, '10020')).toEqual({
      allowed: true,
      message: null,
      references: [],
    });
    // A draft does not block: it is not a promise yet.
    await promise(world, 'Draft Co', '2027-02-15', { activate: false });
    expect((await checkTransition(world.deps, '10020')).allowed).toBe(true);
  });

  it('refuses while an active promise depends on it, and names it by reference', async () => {
    const world = worldWithIssues();
    await promise(world, 'Northwind', '2027-02-15');
    const r = await checkTransition(world.deps, '10020');
    expect(r.allowed).toBe(false);
    expect(r.references).toEqual(['C-101']);
    expect(r.message).toBe(
      "Kept: 1 active customer commitment depends on this work item (earliest contract date Feb 15, 2027). Waive or renegotiate in Kept before moving it to Won't Do or Cancelled. See the Customer commitments panel.",
    );
  });

  it('with several promises it counts them and gives the earliest contract date', async () => {
    const world = worldWithIssues();
    await promise(world, 'Later Co', '2027-06-30');
    await promise(world, 'Sooner Co', '2027-02-01');
    const r = await checkTransition(world.deps, '10020');
    expect(r.references).toEqual(['C-101', 'C-102']);
    expect(r.message).toContain('2 active customer commitments depend on this work item');
    expect(r.message).toContain('earliest contract date Feb 1, 2027');
    // The message never carries ARR, owner or customer names.
    expect(r.message).not.toMatch(/Later Co|Sooner Co|acct-owner|\$/);
  });

  it('stops blocking once the promise is waived', async () => {
    const world = worldWithIssues();
    const p = await promise(world, 'Northwind', '2027-02-15');
    const waived = await waiveCommitment(
      world.deps,
      EDITOR,
      p.id,
      p.rowVersion,
      'Customer descoped the feature',
    );
    expect(waived.ok).toBe(true);
    expect((await checkTransition(world.deps, '10020')).allowed).toBe(true);
  });

  it('only looks at the work item being transitioned', async () => {
    const world = worldWithIssues();
    await promise(world, 'Northwind', '2027-02-15', { issueKey: 'PLAT-31' });
    expect((await checkTransition(world.deps, '10020')).allowed).toBe(true);
    expect((await checkTransition(world.deps, '10031')).allowed).toBe(false);
  });

  it('is read-only', async () => {
    const world = worldWithIssues();
    await promise(world, 'Northwind', '2027-02-15');
    const g = guardDeps(world.deps);
    await checkTransition(g.deps, '10020');
    expect(g.violations).toEqual([]);
  });
});
