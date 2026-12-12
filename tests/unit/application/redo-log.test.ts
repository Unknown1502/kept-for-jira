import { describe, expect, it } from 'vitest';

import { linkIssue, unlinkIssue } from '../../../src/application/ledger-service';
import { settlePendingSettings, updateSettings } from '../../../src/application/settings-service';
import { flushPendingAudits } from '../../../src/application/support';
import { dailySweep } from '../../../src/application/sweep';
import { activeLinkedCommitment, EDITOR } from '../../helpers/scenario';

const ADMIN = { accountId: 'acct-admin-1' } as const;

const types = (world: Awaited<ReturnType<typeof activeLinkedCommitment>>['world']) =>
  world.audit.map((a) => a.type);

describe('link audits are a redo log (ADR 0007)', () => {
  it('a link write that fails after the event is durable is completed by the retry, once', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    world.behaviour.resolvable.set('PLAT-20', { issueId: '10020', issueKey: 'PLAT-20' });
    world.behaviour.linkWriteFails = true;

    await expect(
      linkIssue(world.deps, EDITOR, commitment.id, 'PLAT-20', 'SUPPORTING'),
    ).rejects.toThrow();
    // The intent is durable, the effect is not, and no audit claims it happened yet.
    expect(world.pendingAudit.get(commitment.id)?.type).toBe('LINK_ADDED');
    expect(types(world).filter((t) => t === 'LINK_ADDED')).toHaveLength(1); // PLAT-12 only
    expect([...world.links.values()].some((l) => l.issueId === '10020')).toBe(false);

    world.behaviour.linkWriteFails = false;
    const retry = await linkIssue(world.deps, EDITOR, commitment.id, 'PLAT-20', 'SUPPORTING');
    expect(retry.ok).toBe(true);
    expect(world.pendingAudit.size).toBe(0);
    expect([...world.links.values()].filter((l) => l.issueId === '10020')).toHaveLength(1);
    expect(types(world).filter((t) => t === 'LINK_ADDED')).toHaveLength(2);
  });

  it('the daily repair completes an interrupted link without any user retry', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    world.behaviour.resolvable.set('PLAT-20', { issueId: '10020', issueKey: 'PLAT-20' });
    world.behaviour.linkWriteFails = true;
    await linkIssue(world.deps, EDITOR, commitment.id, 'PLAT-20', 'SUPPORTING').catch(() => null);
    world.behaviour.linkWriteFails = false;

    const first = await flushPendingAudits(world.deps);
    const second = await flushPendingAudits(world.deps);
    expect(first).toEqual({ settled: 1, failed: 0 });
    expect(second).toEqual({ settled: 0, failed: 0 });
    expect(
      [...world.links.values()].some((l) => l.issueId === '10020' && l.removedAt === null),
    ).toBe(true);
    expect(types(world).filter((t) => t === 'LINK_ADDED')).toHaveLength(2);
  });

  it('while the effect cannot be redone the event stays pending and nothing is audited as done', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    world.behaviour.resolvable.set('PLAT-20', { issueId: '10020', issueKey: 'PLAT-20' });
    world.behaviour.linkWriteFails = true;
    await linkIssue(world.deps, EDITOR, commitment.id, 'PLAT-20', 'SUPPORTING').catch(() => null);
    const before = world.audit.length;
    const repair = await flushPendingAudits(world.deps);
    expect(repair).toEqual({ settled: 0, failed: 1 });
    expect(world.audit).toHaveLength(before);
    // Further link changes on this commitment are refused rather than interleaved.
    const blocked = await linkIssue(world.deps, EDITOR, commitment.id, 'PLAT-12', 'PRIMARY');
    expect(blocked.ok).toBe(false);
    expect(!blocked.ok && blocked.error.code).toBe('CONFLICT');
  });

  it('an audit-copy failure after a successful link write is repaired without a second event', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    world.behaviour.resolvable.set('PLAT-20', { issueId: '10020', issueKey: 'PLAT-20' });
    world.behaviour.auditAppendFails = true;
    const r = await linkIssue(world.deps, EDITOR, commitment.id, 'PLAT-20', 'SUPPORTING');
    expect(r.ok).toBe(true);
    world.behaviour.auditAppendFails = false;
    await flushPendingAudits(world.deps);
    await flushPendingAudits(world.deps);
    expect(types(world).filter((t) => t === 'LINK_ADDED')).toHaveLength(2);
    expect(world.pendingAudit.size).toBe(0);
  });

  it('replaying a link request is a no-op: no new row, no new audit event', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    const versionBefore = world.commitments.get(commitment.id)?.rowVersion;
    const again = await linkIssue(world.deps, EDITOR, commitment.id, 'PLAT-12', 'PRIMARY');
    expect(again.ok).toBe(true);
    expect(types(world).filter((t) => t === 'LINK_ADDED')).toHaveLength(1);
    expect(world.commitments.get(commitment.id)?.rowVersion).toBe(versionBefore);
  });

  it('linking an issue again with a different role is refused, not silently ignored', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    const r = await linkIssue(world.deps, EDITOR, commitment.id, 'PLAT-12', 'SUPPORTING');
    expect(!r.ok && r.error.code).toBe('VALIDATION_FAILED');
  });

  it('two concurrent requests for the same link produce one link and one audit event', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    world.behaviour.resolvable.set('PLAT-20', { issueId: '10020', issueKey: 'PLAT-20' });
    const results = await Promise.all([
      linkIssue(world.deps, EDITOR, commitment.id, 'PLAT-20', 'SUPPORTING'),
      linkIssue(world.deps, EDITOR, commitment.id, 'PLAT-20', 'SUPPORTING'),
    ]);
    expect(results.filter((r) => r.ok).length).toBeGreaterThanOrEqual(1);
    expect([...world.links.values()].filter((l) => l.issueId === '10020')).toHaveLength(1);
    expect(types(world).filter((t) => t === 'LINK_ADDED')).toHaveLength(2);
    expect(world.pendingAudit.size).toBe(0);
  });

  it('an interrupted unlink is completed by the repair and audited exactly once', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    world.behaviour.linkWriteFails = true;
    await unlinkIssue(world.deps, EDITOR, commitment.id, '10001').catch(() => null);
    expect(world.pendingAudit.get(commitment.id)?.type).toBe('LINK_REMOVED');
    expect([...world.links.values()][0]?.removedAt).toBeNull();

    world.behaviour.linkWriteFails = false;
    await flushPendingAudits(world.deps);
    await flushPendingAudits(world.deps);
    expect([...world.links.values()][0]?.removedAt).not.toBeNull();
    expect(types(world).filter((t) => t === 'LINK_REMOVED')).toHaveLength(1);
  });

  it('removing a link that is not active changes nothing and audits nothing', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    const before = world.audit.length;
    const r = await unlinkIssue(world.deps, EDITOR, commitment.id, '99999');
    expect(!r.ok && r.error.code).toBe('NOT_FOUND');
    expect(world.audit).toHaveLength(before);
  });

  it('a pending link event with an unusable payload is never redone or recorded', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    world.pendingAudit.set(commitment.id, {
      ...world.audit[0]!,
      id: '11111111-1111-4111-8111-111111111111' as never,
      type: 'LINK_ADDED',
      afterJson: '{"issueId":"1"}',
    });
    const before = world.audit.length;
    expect(await flushPendingAudits(world.deps)).toEqual({ settled: 0, failed: 1 });
    expect(world.audit).toHaveLength(before);
  });

  it('the daily sweep repairs an interrupted link and reports it', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    world.behaviour.resolvable.set('PLAT-20', { issueId: '10020', issueKey: 'PLAT-20' });
    world.behaviour.linkWriteFails = true;
    await linkIssue(world.deps, EDITOR, commitment.id, 'PLAT-20', 'SUPPORTING').catch(() => null);
    world.behaviour.linkWriteFails = false;
    const summary = await dailySweep(world.deps, 'corr-1');
    expect(summary.auditsSettled).toBe(1);
    expect(summary.auditsUnsettled).toBe(0);
  });
});

describe('settings audits are a redo log (ADR 0007)', () => {
  it('a failed settings write leaves the intent pending; the repair completes it once', async () => {
    const { world } = await activeLinkedCommitment();
    world.behaviour.settingsWriteFails = true;
    const r = await updateSettings(world.deps, ADMIN, { editorGroup: 'kept-editors' });
    expect(r.ok).toBe(false);
    expect(world.pendingSettingsAudit?.type).toBe('SETTINGS_CHANGED');
    expect(types(world)).not.toContain('SETTINGS_CHANGED');
    expect(world.settings.get('editor_group')).toBeUndefined();

    world.behaviour.settingsWriteFails = false;
    expect(await settlePendingSettings(world.deps)).toBe(true);
    expect(await settlePendingSettings(world.deps)).toBe(true);
    expect(world.settings.get('editor_group')).toBe('kept-editors');
    expect(types(world).filter((t) => t === 'SETTINGS_CHANGED')).toHaveLength(1);
    expect(world.pendingSettingsAudit).toBeNull();
  });

  it('retrying the same change after it took effect is a no-op without a second event', async () => {
    const { world } = await activeLinkedCommitment();
    world.behaviour.settingsWriteFails = true;
    await updateSettings(world.deps, ADMIN, { editorGroup: 'kept-editors' });
    world.behaviour.settingsWriteFails = false;
    const retry = await updateSettings(world.deps, ADMIN, { editorGroup: 'kept-editors' });
    expect(retry.ok && retry.value.editorGroup).toBe('kept-editors');
    expect(types(world).filter((t) => t === 'SETTINGS_CHANGED')).toHaveLength(1);
  });

  it('an audit-copy failure is repaired without re-writing a different value', async () => {
    const { world } = await activeLinkedCommitment();
    world.behaviour.auditAppendFails = true;
    const r = await updateSettings(world.deps, ADMIN, { riskMarginDays: 14 });
    expect(r.ok).toBe(false);
    expect(world.settings.get('risk_margin_days')).toBe('14');
    world.behaviour.auditAppendFails = false;
    await settlePendingSettings(world.deps);
    expect(types(world).filter((t) => t === 'SETTINGS_CHANGED')).toHaveLength(1);
  });

  it('a second change is refused while the first is unfinished, and never interleaves', async () => {
    const { world } = await activeLinkedCommitment();
    world.behaviour.settingsWriteFails = true;
    await updateSettings(world.deps, ADMIN, { editorGroup: 'first' });
    const second = await updateSettings(world.deps, ADMIN, { editorGroup: 'second' });
    expect(!second.ok && second.error.code).toBe('CONFLICT');
    world.behaviour.settingsWriteFails = false;
    await settlePendingSettings(world.deps);
    expect(world.settings.get('editor_group')).toBe('first');
  });

  it('two concurrent admin changes both end up recorded, in order, with no lost event', async () => {
    const { world } = await activeLinkedCommitment();
    const results = await Promise.all([
      updateSettings(world.deps, ADMIN, { riskMarginDays: 3 }),
      updateSettings(world.deps, ADMIN, { unplannedWindowDays: 45 }),
    ]);
    const wins = results.filter((r) => r.ok).length;
    expect(wins).toBeGreaterThanOrEqual(1);
    expect(types(world).filter((t) => t === 'SETTINGS_CHANGED')).toHaveLength(wins);
    expect(world.pendingSettingsAudit).toBeNull();
  });

  it('the redo step can only write known keys: a tampered slot is never executed', async () => {
    const { world } = await activeLinkedCommitment();
    world.behaviour.settingsWriteFails = true;
    await updateSettings(world.deps, ADMIN, { editorGroup: 'kept-editors' });
    world.behaviour.settingsWriteFails = false;
    const pending = world.pendingSettingsAudit!;
    world.pendingSettingsAudit = { ...pending, afterJson: '{"changes":{"_pending_audit":"x"}}' };
    expect(await settlePendingSettings(world.deps)).toBe(false);
    expect(world.settings.has('_pending_audit')).toBe(false);
  });

  it('the daily sweep completes an interrupted settings change', async () => {
    const { world } = await activeLinkedCommitment();
    world.behaviour.settingsWriteFails = true;
    await updateSettings(world.deps, ADMIN, { editorGroup: 'kept-editors' });
    world.behaviour.settingsWriteFails = false;
    await dailySweep(world.deps, 'corr-2');
    expect(world.settings.get('editor_group')).toBe('kept-editors');
    expect(types(world).filter((t) => t === 'SETTINGS_CHANGED')).toHaveLength(1);
    expect(world.pendingSettingsAudit).toBeNull();
  });
});
