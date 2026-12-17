import { describe, expect, it } from 'vitest';

import { LAST_SWEEP_KEY, readRun, recordRun } from '../../../src/application/automation-record';
import { getAutomationStatus } from '../../../src/application/automation-status';
import { dailySweep } from '../../../src/application/sweep';
import type { InboxRecord } from '../../../src/application/ports';
import type { IsoInstant } from '../../../src/domain/shared/dates';
import { activeLinkedCommitment, ADMIN, EDITOR, VIEWER } from '../../helpers/scenario';

const AT = '2026-12-16T09:00:00.000Z' as IsoInstant;

function inbox(fingerprint: string, eventType: string, state: InboxRecord['state']): InboxRecord {
  return {
    fingerprint,
    eventType,
    state,
    attempts: 1,
    lastError: null,
    eventAt: AT,
    receivedAt: AT,
    queuedAt: null,
    startedAt: null,
    updatedAt: AT,
    payload: '{}',
  };
}

describe('Automation Center status', () => {
  it('is for Jira administrators only', async () => {
    const { world } = await activeLinkedCommitment();
    for (const who of [EDITOR, VIEWER]) {
      const r = await getAutomationStatus(world.deps, who);
      expect(!r.ok && r.error.code).toBe('FORBIDDEN');
    }
  });

  it('shows nothing as working before there is evidence, and needs setup for acceptance', async () => {
    const { world } = await activeLinkedCommitment();
    const r = await getAutomationStatus(world.deps, ADMIN);
    if (!r.ok) throw new Error(r.error.message);
    const byKey = Object.fromEntries(r.value.items.map((i) => [i.key, i]));
    expect(r.value.items.some((i) => i.state === 'OBSERVED')).toBe(false);
    expect(byKey['issue-changes']?.state).toBe('WAITING');
    expect(byKey['daily-check']?.state).toBe('WAITING');
    expect(byKey['customer-acceptance']?.state).toBe('NEEDS_SETUP');
    expect(byKey['customer-acceptance']?.required.length).toBeGreaterThan(0);
    expect(byKey['customer-acceptance']?.manualChecks.join(' ')).toContain('Sharing');
    expect(r.value.notAutomated.length).toBeGreaterThan(0);
  });

  it('reports processed events as observed and failed ones as needing attention', async () => {
    const { world } = await activeLinkedCommitment();
    world.inbox.set('a', inbox('a', 'avi:jira:updated:issue', 'COMPLETED'));
    world.inbox.set('b', inbox('b', 'avi:jira:deleted:issue', 'FAILED_PERMANENT'));
    world.inbox.set('c', inbox('c', 'avi:jira:released:version', 'QUEUED'));
    const r = await getAutomationStatus(world.deps, ADMIN);
    if (!r.ok) throw new Error(r.error.message);
    const byKey = Object.fromEntries(r.value.items.map((i) => [i.key, i]));
    expect(byKey['issue-changes']?.state).toBe('OBSERVED');
    expect(byKey['issue-deleted']?.state).toBe('ATTENTION');
    expect(byKey['release-changes']?.state).toBe('ATTENTION');
  });

  it('the daily sweep leaves a record that turns the daily check to observed, then overdue', async () => {
    const { world } = await activeLinkedCommitment();
    await dailySweep(world.deps, 'corr-1');
    const record = await readRun(world.deps.settings, LAST_SWEEP_KEY);
    expect(record?.counts['examined']).toBeGreaterThanOrEqual(1);
    const fresh = await getAutomationStatus(world.deps, ADMIN);
    expect(fresh.ok && fresh.value.items.find((i) => i.key === 'daily-check')?.state).toBe(
      'OBSERVED',
    );

    await recordRun(world.deps.settings, LAST_SWEEP_KEY, '2026-12-10T00:00:00.000Z' as IsoInstant, {
      examined: 1,
    });
    const stale = await getAutomationStatus(world.deps, ADMIN);
    expect(stale.ok && stale.value.items.find((i) => i.key === 'daily-check')?.state).toBe(
      'ATTENTION',
    );
  });

  it('reads a malformed run record as no run, never as a failure', async () => {
    const { world } = await activeLinkedCommitment();
    world.settings.set(LAST_SWEEP_KEY, '{not json');
    expect(await readRun(world.deps.settings, LAST_SWEEP_KEY)).toBeNull();
    world.settings.set(LAST_SWEEP_KEY, JSON.stringify({ at: AT, counts: { examined: 'x' } }));
    expect(await readRun(world.deps.settings, LAST_SWEEP_KEY)).toBeNull();
  });
});
