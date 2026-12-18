import { describe, expect, it } from 'vitest';

import {
  JSM_REQUEST_TYPE_KEY,
  JSM_SERVICE_DESK_KEY,
} from '../../../src/application/acceptance-config';
import { createCommitment } from '../../../src/application/ledger-service';
import { EDITOR_GROUP_KEY } from '../../../src/application/settings-service';
import { getSetupStatus } from '../../../src/application/setup-status';
import type { SetupStatus } from '../../../src/application/setup-status';
import type { IsoInstant } from '../../../src/domain/shared/dates';
import { makeWorld } from '../../helpers/fakes';
import { activeLinkedCommitment, ADMIN, DUE, EDITOR, VIEWER } from '../../helpers/scenario';

const AT = '2026-12-16T09:00:00.000Z' as IsoInstant;

async function status(
  world: Parameters<typeof getSetupStatus>[0] extends infer D ? { deps: D } : never,
  who: { accountId: string },
): Promise<SetupStatus> {
  const r = await getSetupStatus(world.deps, who);
  if (!r.ok) throw new Error(r.error.message);
  return r.value;
}

const state = (s: SetupStatus, key: string): string | undefined =>
  s.steps.find((x) => x.key === key)?.state;

describe('guided first-time setup (derived from stored evidence)', () => {
  it('an empty install starts at "record a commitment" and nothing is claimed done', async () => {
    const world = makeWorld();
    const s = await status(world, EDITOR);
    expect(state(s, 'record')).toBe('NOT_STARTED');
    expect(state(s, 'activate')).toBe('NOT_STARTED');
    expect(state(s, 'link')).toBe('NOT_STARTED');
    expect(s.complete).toBe(false);
    expect(s.steps.find((x) => x.key === 'record')?.target).toBe('create');
  });

  it('a viewer is not sent to a screen they cannot use; admin-only steps are unavailable', async () => {
    const world = makeWorld();
    const s = await status(world, VIEWER);
    expect(s.steps.find((x) => x.key === 'record')?.target).toBeNull();
    expect(state(s, 'acceptance')).toBe('UNAVAILABLE');
    expect(state(s, 'events')).toBe('UNAVAILABLE');
    expect(s.steps.find((x) => x.key === 'events')?.evidence).toContain('Jira administrator');
  });

  it('a draft is recorded but not yet forecast', async () => {
    const world = makeWorld();
    const created = await createCommitment(world.deps, EDITOR, {
      customerName: 'Acme',
      title: 'Report export',
      dueDate: DUE,
      ownerAccountId: 'acct-owner-1',
      consequence: 'Termination right if more than 30 days late',
      sourceRef: 'MSA 4.2',
    });
    expect(created.ok).toBe(true);
    const s = await status(world, EDITOR);
    expect(state(s, 'record')).toBe('COMPLETED');
    expect(state(s, 'activate')).toBe('IN_PROGRESS');
    expect(state(s, 'link')).toBe('NOT_STARTED');
  });

  it('an active, linked commitment completes the first three steps', async () => {
    const { world } = await activeLinkedCommitment();
    const s = await status(world, EDITOR);
    expect(['record', 'activate', 'link'].map((k) => state(s, k))).toEqual([
      'COMPLETED',
      'COMPLETED',
      'COMPLETED',
    ]);
  });

  it('an active commitment with no linked work needs attention and points at the unlinked view', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    const link = [...world.links.values()][0];
    expect(link).toBeDefined();
    if (link === undefined) return;
    await world.deps.links.remove(commitment.id, link.issueId, EDITOR.accountId, AT);
    const s = await status(world, EDITOR);
    expect(state(s, 'link')).toBe('NEEDS_ATTENTION');
    expect(s.steps.find((x) => x.key === 'link')?.target).toBe('unlinked');
    expect(s.complete).toBe(false);
  });

  it('the events step waits for real evidence, and the checklist stays open until it has some', async () => {
    const { world } = await activeLinkedCommitment();
    const before = await status(world, ADMIN);
    expect(state(before, 'events')).toBe('IN_PROGRESS');
    expect(before.complete).toBe(false);
    world.settings.set(EDITOR_GROUP_KEY, 'kept-editors');
    world.inbox.set('a', {
      fingerprint: 'a',
      eventType: 'avi:jira:updated:issue',
      state: 'COMPLETED',
      attempts: 1,
      lastError: null,
      eventAt: AT,
      receivedAt: AT,
      queuedAt: null,
      startedAt: null,
      updatedAt: AT,
      payload: '{}',
    });
    const after = await status(world, ADMIN);
    expect(state(after, 'events')).toBe('COMPLETED');
    // Acceptance is optional: it does not keep the checklist open.
    expect(state(after, 'acceptance')).not.toBe('COMPLETED');
    expect(after.complete).toBe(true);
  });

  it('acceptance setup is in progress when only part of it is chosen, never "done" by visiting', async () => {
    const { world } = await activeLinkedCommitment();
    expect(state(await status(world, ADMIN), 'acceptance')).toBe('NOT_STARTED');
    world.settings.set(JSM_SERVICE_DESK_KEY, '4');
    const partial = await status(world, ADMIN);
    expect(state(partial, 'acceptance')).toBe('IN_PROGRESS');
    expect(partial.steps.find((x) => x.key === 'acceptance')?.evidence).toContain('request type');
    world.settings.set(JSM_REQUEST_TYPE_KEY, '12');
    expect(state(await status(world, ADMIN), 'acceptance')).toBe('IN_PROGRESS');
  });

  it('never carries ARR, emails or customer text', async () => {
    const { world } = await activeLinkedCommitment();
    const text = JSON.stringify(await status(world, ADMIN));
    expect(text).not.toMatch(/24[,.]?000|@|Acme|Scheduled PDF/);
  });
});

describe('choosing who can record commitments', () => {
  it('is the first step, not started while no group is set, and points an admin at Settings', async () => {
    const world = makeWorld();
    const s = await status(world, ADMIN);
    expect(s.steps[0]?.key).toBe('editors');
    expect(state(s, 'editors')).toBe('NOT_STARTED');
    expect(s.steps[0]?.target).toBe('settings');
    expect(s.steps[0]?.evidence).toContain('nobody');
    expect(s.complete).toBe(false);
  });

  it('a non-admin is told who to ask and is not sent to a screen they cannot use', async () => {
    const s = await status(makeWorld(), EDITOR);
    expect(state(s, 'editors')).toBe('NOT_STARTED');
    expect(s.steps[0]?.target).toBeNull();
    expect(s.steps[0]?.evidence).toContain('Jira administrator');
  });

  it('is completed once a group is set, and says so without naming the group', async () => {
    const world = makeWorld();
    world.settings.set(EDITOR_GROUP_KEY, 'kept-editors');
    const s = await status(world, ADMIN);
    expect(state(s, 'editors')).toBe('COMPLETED');
    expect(JSON.stringify(s)).not.toContain('kept-editors');
  });

  it('tells an admin who is not in the group why they still see Kept as a viewer', async () => {
    const world = makeWorld();
    world.settings.set(EDITOR_GROUP_KEY, 'kept-editors');
    const s = await status(world, ADMIN);
    expect(s.steps[0]?.note).toContain('viewer');
  });

  it('an editor needs no such note', async () => {
    const world = makeWorld();
    world.settings.set(EDITOR_GROUP_KEY, 'kept-editors');
    const s = await status(world, EDITOR);
    expect(s.steps[0]?.note).toBeNull();
  });
});
