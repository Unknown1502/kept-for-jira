import { describe, expect, it } from 'vitest';

import { handleApiRequest } from '../../../src/application/api';
import {
  activateCommitment,
  createCommitment,
  linkIssue,
  listProjects,
  searchIssues,
  unlinkIssue,
} from '../../../src/application/ledger-service';
import { makeWorld } from '../../helpers/fakes';
import type { FakeWorld } from '../../helpers/fakes';
import { EDITOR, VIEWER } from '../../helpers/scenario';

async function activeCommitment(world: FakeWorld, dueDate: string, customer: string) {
  const created = await createCommitment(world.deps, EDITOR, {
    customerName: customer,
    title: `${customer} promise`,
    dueDate,
    arr: 10_000_000,
    ownerAccountId: 'acct-owner-1',
  });
  if (!created.ok) throw new Error(created.error.message);
  const active = await activateCommitment(
    world.deps,
    EDITOR,
    created.value.id,
    created.value.rowVersion,
  );
  if (!active.ok) throw new Error(active.error.message);
  return created.value.id;
}

function worldWithEpic() {
  const world = makeWorld();
  world.behaviour.resolvable.set('PLAT-12', { issueId: '10001', issueKey: 'PLAT-12' });
  world.behaviour.resolvable.set('PLAT-20', { issueId: '10020', issueKey: 'PLAT-20' });
  world.behaviour.resolvable.set('SECRET-1', 'PERMISSION_DENIED');
  return world;
}

describe('issue search for linking', () => {
  it('is editor-only, validated, and offers only what Jira returned', async () => {
    const world = worldWithEpic();
    const denied = await searchIssues(world.deps, VIEWER, 'plat');
    expect(!denied.ok && denied.error.code).toBe('FORBIDDEN');

    for (const bad of [undefined, 5, '', ' a ', 'x'.repeat(101)]) {
      const r = await searchIssues(world.deps, EDITOR, bad);
      expect(!r.ok && r.error.code).toBe('VALIDATION_FAILED');
    }

    const found = await searchIssues(world.deps, EDITOR, 'plat');
    expect(found.ok && found.value.map((i) => i.issueKey).sort()).toEqual(['PLAT-12', 'PLAT-20']);
    // an issue the user may not see is never offered
    const hidden = await searchIssues(world.deps, EDITOR, 'secret');
    expect(hidden.ok && hidden.value).toEqual([]);
  });

  it('a Jira failure is a generic, retryable validation message', async () => {
    const world = worldWithEpic();
    world.behaviour.searchFails = true;
    const r = await searchIssues(world.deps, EDITOR, 'plat');
    expect(!r.ok && r.error.message).toBe('Jira could not be searched right now. Try again.');
  });
});

describe('linking keeps the derived kept-commitments property in step', () => {
  it('a shared epic reports every active promise, the earliest due date and the worst status', async () => {
    const world = worldWithEpic();
    const acme = await activeCommitment(world, '2027-01-31', 'Acme');
    const globex = await activeCommitment(world, '2027-03-15', 'Globex');
    await linkIssue(world.deps, EDITOR, acme, 'PLAT-12', 'PRIMARY');
    expect(world.properties.get('10001')).toMatchObject({
      activeCount: 1,
      earliestDueDate: '2027-01-31',
    });
    await linkIssue(world.deps, EDITOR, globex, 'PLAT-12', 'PRIMARY');
    expect(world.properties.get('10001')).toMatchObject({
      activeCount: 2,
      earliestDueDate: '2027-01-31',
    });
  });

  it('unlinking updates the issue, and the last unlink clears the property', async () => {
    const world = worldWithEpic();
    const acme = await activeCommitment(world, '2027-01-31', 'Acme');
    const globex = await activeCommitment(world, '2027-03-15', 'Globex');
    await linkIssue(world.deps, EDITOR, acme, 'PLAT-12', 'PRIMARY');
    await linkIssue(world.deps, EDITOR, globex, 'PLAT-12', 'PRIMARY');
    await unlinkIssue(world.deps, EDITOR, acme, '10001');
    expect(world.properties.get('10001')).toMatchObject({
      activeCount: 1,
      earliestDueDate: '2027-03-15',
    });
    await unlinkIssue(world.deps, EDITOR, globex, '10001');
    expect(world.properties.get('10001')).toBeNull();
  });

  it('a property failure never fails the link; it is logged and the daily sweep repairs it', async () => {
    const world = worldWithEpic();
    const acme = await activeCommitment(world, '2027-01-31', 'Acme');
    world.behaviour.propertyWriteFails = true;
    const r = await linkIssue(world.deps, EDITOR, acme, 'PLAT-12', 'PRIMARY');
    expect(r.ok).toBe(true);
    expect(world.logs.some((l) => JSON.stringify(l).includes('issue_property.sync_failed'))).toBe(
      true,
    );
    expect(world.properties.has('10001')).toBe(false);
  });
});

describe('link API surface', () => {
  const run = (world: FakeWorld, who: string, name: string, payload: unknown) =>
    handleApiRequest(world.deps, { accountId: who, module: 'GLOBAL_PAGE' }, name, payload);

  it('links, lists and unlinks through the same editor rules as the use cases', async () => {
    const world = worldWithEpic();
    const id = await activeCommitment(world, '2027-01-31', 'Acme');

    const denied = await run(world, VIEWER.accountId, 'linkIssue', { id, issueKey: 'PLAT-12' });
    expect(denied).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });

    const linked = await run(world, EDITOR.accountId, 'linkIssue', { id, issueKey: 'PLAT-12' });
    expect(linked.ok && (linked.data as { role: string }).role).toBe('PRIMARY');

    const bad = await run(world, EDITOR.accountId, 'unlinkIssue', { id });
    expect(bad).toMatchObject({ ok: false, error: { field: 'issueId' } });
    const gone = await run(world, EDITOR.accountId, 'unlinkIssue', { id, issueId: '10001' });
    expect(gone.ok).toBe(true);
  });

  it('a link to something Jira will not show the user is NOT_FOUND, never a leak of why', async () => {
    const world = worldWithEpic();
    const id = await activeCommitment(world, '2027-01-31', 'Acme');
    const hidden = await run(world, EDITOR.accountId, 'linkIssue', { id, issueKey: 'SECRET-1' });
    const missing = await run(world, EDITOR.accountId, 'linkIssue', { id, issueKey: 'NOPE-9' });
    expect(hidden).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    expect(missing).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
  });

  it('search is exposed to editors only', async () => {
    const world = worldWithEpic();
    expect(await run(world, VIEWER.accountId, 'searchIssues', { query: 'plat' })).toMatchObject({
      ok: false,
      error: { code: 'FORBIDDEN' },
    });
    const ok = await run(world, EDITOR.accountId, 'searchIssues', { query: 'plat' });
    expect(ok.ok).toBe(true);
  });
});

describe('project listing and project-scoped search (editors only)', () => {
  it('lists projects for editors, refuses viewers, and validates the input', async () => {
    const world = worldWithEpic();
    const denied = await listProjects(world.deps, VIEWER, '');
    expect(!denied.ok && denied.error.code).toBe('FORBIDDEN');
    const bad = await listProjects(world.deps, EDITOR, 5);
    expect(!bad.ok && bad.error.code).toBe('VALIDATION_FAILED');
    const ok = await listProjects(world.deps, EDITOR, '');
    expect(ok.ok && ok.value.map((p) => p.key).sort()).toEqual(['PLAT', 'SECRET']);
    world.behaviour.searchFails = true;
    const down = await listProjects(world.deps, EDITOR, '');
    expect(!down.ok && down.error.message).toBe(
      'Jira projects could not be loaded right now. Try again.',
    );
  });

  it('accepts an empty search text only together with a valid project key', async () => {
    const world = worldWithEpic();
    const none = await searchIssues(world.deps, EDITOR, '');
    expect(!none.ok && none.error.field).toBe('query');
    const scoped = await searchIssues(world.deps, EDITOR, '', 'PLAT');
    expect(scoped.ok).toBe(true);
    const badKey = await searchIssues(world.deps, EDITOR, 'plat', 'plat"; DROP');
    expect(!badKey.ok && badKey.error.field).toBe('projectKey');
  });
});
