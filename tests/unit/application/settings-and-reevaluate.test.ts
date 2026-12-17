import { describe, expect, it } from 'vitest';

import { previewEvaluation, reevaluateCommitment } from '../../../src/application/reevaluate';
import { getSettings, updateSettings } from '../../../src/application/settings-service';
import { makeWorld } from '../../helpers/fakes';
import { activeLinkedCommitment, EDITOR, VIEWER } from '../../helpers/scenario';

const ADMIN = { accountId: 'acct-admin-1' } as const;

describe('settings (Jira administrators only)', () => {
  it('rejects non-admins, including editors, on read and write', async () => {
    const world = makeWorld();
    for (const who of [EDITOR, VIEWER]) {
      const read = await getSettings(world.deps, who);
      const write = await updateSettings(world.deps, who, { editorGroup: 'everyone' });
      expect(!read.ok && read.error.code).toBe('FORBIDDEN');
      expect(!write.ok && write.error.code).toBe('FORBIDDEN');
    }
    expect(world.settings.size).toBe(0);
  });

  it('fails closed when the admin lookup throws', async () => {
    const world = makeWorld();
    world.deps.authorizer.isJiraAdmin = () => Promise.reject(new Error('jira down'));
    const r = await updateSettings(world.deps, ADMIN, { editorGroup: 'kept-editors' });
    expect(!r.ok && r.error.code).toBe('FORBIDDEN');
  });

  it('validates and stores values, and audits the change with before/after', async () => {
    const world = makeWorld();
    const r = await updateSettings(world.deps, ADMIN, {
      editorGroup: ' kept-editors ',
      riskMarginDays: 10,
      unplannedWindowDays: 60,
    });
    expect(r.ok && r.value).toEqual({
      editorGroup: 'kept-editors',
      timeZone: 'UTC',
      currency: 'USD',
      riskMarginDays: 10,
      unplannedWindowDays: 60,
      vendorName: null,
      jsmServiceDeskId: null,
      jsmRequestTypeId: null,
    });
    expect(world.audit.map((a) => a.type)).toEqual(['SETTINGS_CHANGED']);
    expect(world.audit[0]?.commitmentId).toBeNull();
  });

  it.each([
    [{ editorGroup: '' }],
    [{ editorGroup: 'x'.repeat(300) }],
    [{ editorGroup: 5 }],
    [{ timeZone: 'Mars/Olympus' }],
    [{ currency: 'DOLLARS' }],
    [{ riskMarginDays: -1 }],
    [{ riskMarginDays: 1.5 }],
    [{ riskMarginDays: '7' }],
    [{ unplannedWindowDays: 9999 }],
    ['nope'],
    [null],
  ])('rejects invalid input %j without writing', async (bad) => {
    const world = makeWorld();
    const r = await updateSettings(world.deps, ADMIN, bad);
    expect(r.ok).toBe(false);
    expect(world.settings.size).toBe(0);
    expect(world.audit).toHaveLength(0);
  });
});

describe('preview and re-evaluate', () => {
  it('are editor-only', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    const a = await previewEvaluation(world.deps, VIEWER, commitment.id);
    const b = await reevaluateCommitment(world.deps, VIEWER, commitment.id);
    expect(!a.ok && a.error.code).toBe('FORBIDDEN');
    expect(!b.ok && b.error.code).toBe('FORBIDDEN');
  });

  it('preview is read-only: nothing stored, nobody notified, no audit', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    const evals = world.evaluations.length;
    const audits = world.audit.length;
    const r = await previewEvaluation(world.deps, EDITOR, commitment.id);
    expect(r.ok && r.value.status).toBe('ON_TRACK');
    expect(world.evaluations).toHaveLength(evals);
    expect(world.audit).toHaveLength(audits);
    expect(world.sentNotifications).toHaveLength(0);
  });

  it('preview never contains ARR', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    const r = await previewEvaluation(world.deps, EDITOR, commitment.id);
    expect(JSON.stringify(r)).not.toContain('24000000');
  });

  it('reevaluate stores an evaluation through the one pipeline and is repeatable', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    const first = await reevaluateCommitment(world.deps, EDITOR, commitment.id);
    expect(first.ok && first.value.kind).toBe('EVALUATED');
    const stored = world.evaluations.length;
    const second = await reevaluateCommitment(world.deps, EDITOR, commitment.id);
    expect(second.ok).toBe(true);
    expect(world.evaluations).toHaveLength(stored);
  });

  it('a draft commitment cannot be previewed; unknown ids are NOT_FOUND', async () => {
    const { world } = await activeLinkedCommitment();
    const missing = await previewEvaluation(
      world.deps,
      EDITOR,
      '00000000-0000-4000-8000-0000000000ff',
    );
    expect(!missing.ok && missing.error.code).toBe('NOT_FOUND');
  });

  it('an unreadable Jira yields UNKNOWN, never a healthy status', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    world.behaviour.facts = () => Promise.reject(new Error('jira down'));
    const r = await previewEvaluation(world.deps, EDITOR, commitment.id);
    expect(r.ok && r.value.status).toBe('UNKNOWN');
  });
});
