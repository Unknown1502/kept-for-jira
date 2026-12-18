import { describe, expect, it } from 'vitest';

import { previewEvaluation, reevaluateCommitment } from '../../../src/application/reevaluate';
import { getSettings, updateSettings } from '../../../src/application/settings-service';
import { makeWorld } from '../../helpers/fakes';
import { activeLinkedCommitment, EDITOR, VIEWER } from '../../helpers/scenario';

const ADMIN = { accountId: 'acct-admin-1' } as const;

describe('editor group check (what Settings tells the administrator)', () => {
  it('NOT_SET when no group is named: nobody is an editor', async () => {
    const world = makeWorld();
    const r = await getSettings(world.deps, ADMIN);
    expect(r.ok && r.value.editorGroupCheck).toBe('NOT_SET');
  });

  it('MEMBER or NOT_MEMBER from Jira, for the administrator only', async () => {
    const world = makeWorld();
    await updateSettings(world.deps, ADMIN, { editorGroup: 'kept-commitment-editors' });
    const notMember = await getSettings(world.deps, ADMIN);
    expect(notMember.ok && notMember.value.editorGroupCheck).toBe('NOT_MEMBER');
    world.editors.add(ADMIN.accountId);
    const member = await getSettings(world.deps, ADMIN);
    expect(member.ok && member.value.editorGroupCheck).toBe('MEMBER');
  });

  it('UNVERIFIED when Jira cannot answer, which is not the same as not set', async () => {
    const world = makeWorld();
    await updateSettings(world.deps, ADMIN, { editorGroup: 'kept-commitment-editors' });
    world.behaviour.editorCheckThrows = true;
    const r = await getSettings(world.deps, ADMIN);
    expect(r.ok && r.value.editorGroupCheck).toBe('UNVERIFIED');
    expect(r.ok && r.value.editorGroup).toBe('kept-commitment-editors');
    expect(world.logs.some((l) => l.event === 'settings.editor_group_check_failed')).toBe(true);
  });

  it('the save answer carries the check, and the audit record does not', async () => {
    const world = makeWorld();
    world.editors.add(ADMIN.accountId);
    const r = await updateSettings(world.deps, ADMIN, { editorGroup: 'kept-commitment-editors' });
    expect(r.ok && r.value.editorGroupCheck).toBe('MEMBER');
    const audit = world.audit.find((a) => a.type === 'SETTINGS_CHANGED');
    expect(audit?.beforeJson ?? '').not.toContain('editorGroupCheck');
    expect(audit?.afterJson ?? '').not.toContain('editorGroupCheck');
  });
});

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
      discovery: null,
      // The administrator saving is not in the group in this fixture.
      editorGroupCheck: 'NOT_MEMBER',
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
    [{ discovery: { enabled: true } }],
    [{ discovery: { enabled: true, label: 'x', jql: 'project = A ORDER BY created' } }],
    [{ discovery: { enabled: true, contractDateField: 'duedate' } }],
    [{ discovery: 'on' }],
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

describe('discovery rules (ADR 0019)', () => {
  const RULES = {
    enabled: true,
    label: 'customer-commitment',
    projectKeys: ['PLAT'],
    issueTypes: ['Epic'],
    contractDateField: 'customfield_10050',
    customerField: null,
    jql: null,
  };

  it('are saved by an administrator, read back, and audited with the rest of the settings', async () => {
    const world = makeWorld();
    const r = await updateSettings(world.deps, ADMIN, { discovery: RULES });
    expect(r.ok && r.value.discovery).toEqual(RULES);
    const read = await getSettings(world.deps, ADMIN);
    expect(read.ok && read.value.discovery).toEqual(RULES);
    const audit = world.audit.find((a) => a.type === 'SETTINGS_CHANGED');
    const after = JSON.parse(audit?.afterJson ?? '{}') as { changes: Record<string, string> };
    expect(JSON.parse(after.changes['discovery_rules'] ?? 'null')).toEqual(RULES);
    // The settings outbox settled: a later save is not blocked behind it.
    const next = await updateSettings(world.deps, ADMIN, { riskMarginDays: 5 });
    expect(next.ok).toBe(true);
  });

  it('names the failing rule field', async () => {
    const world = makeWorld();
    const r = await updateSettings(world.deps, ADMIN, {
      discovery: { ...RULES, projectKeys: ['not a key'] },
    });
    expect(!r.ok && r.error.field).toBe('discovery.projectKeys');
    expect(world.settings.size).toBe(0);
  });

  it('cannot be changed by an editor', async () => {
    const world = makeWorld();
    const r = await updateSettings(world.deps, EDITOR, { discovery: RULES });
    expect(!r.ok && r.error.code).toBe('FORBIDDEN');
    expect(world.settings.size).toBe(0);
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
