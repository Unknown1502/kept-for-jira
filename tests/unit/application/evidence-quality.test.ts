import { describe, expect, it } from 'vitest';

import { getEvidenceQuality } from '../../../src/application/evidence-quality';
import { linkIssue } from '../../../src/application/ledger-service';
import { getCommitmentView } from '../../../src/application/presentation/commitment-view';
import type { IssueEvidence } from '../../../src/domain/forecast/evidence-quality';
import { dateOnly } from '../../helpers/builders';
import { activeLinkedCommitment, EDITOR, VIEWER } from '../../helpers/scenario';

const evidence = (over: Partial<Extract<IssueEvidence, { read: 'OK' }>> = {}): IssueEvidence => ({
  read: 'OK',
  issueId: '10001',
  issueKey: 'PLAT-12',
  role: 'PRIMARY',
  assigned: true,
  isResolved: false,
  updatedOn: dateOnly('2027-01-04'),
  fixVersions: [{ id: '1', name: '4.2', released: false }],
  ...over,
});

describe('getEvidenceQuality', () => {
  it('reports real flags for the linked work of one commitment', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    world.behaviour.evidence = [evidence({ assigned: false })];
    const r = await getEvidenceQuality(world.deps, VIEWER, commitment.id);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.headline).toBe('FLAGGED');
    expect(r.value.flags.map((f) => `${f.issueKey}:${f.kind}`)).toEqual(['PLAT-12:UNASSIGNED']);
    expect(r.value.commitmentId).toBe(commitment.id);
  });

  it('a viewer gets the same answer as an editor, and it never contains ARR', async () => {
    const { world, commitment } = await activeLinkedCommitment({ arr: 24_000_000 });
    world.behaviour.evidence = [evidence({ assigned: false })];
    const asViewer = await getEvidenceQuality(world.deps, VIEWER, commitment.id);
    const asEditor = await getEvidenceQuality(world.deps, EDITOR, commitment.id);
    expect(asViewer).toEqual(asEditor);
    const text = JSON.stringify(asViewer);
    expect(text).not.toContain('24000000');
    expect(text.toLowerCase()).not.toContain('"arr');
  });

  it('a Jira outage is reported as unverified, never as healthy, and does not throw', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    world.behaviour.evidence = 'THROW';
    const r = await getEvidenceQuality(world.deps, VIEWER, commitment.id);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.headline).toBe('UNVERIFIED');
    expect(r.value.unverified).toEqual([
      { issueKey: 'PLAT-12', role: 'PRIMARY', check: 'ALL', reason: 'FAILED' },
    ]);
    expect(world.logs.some((l) => l.event === 'evidence.read_failed')).toBe(true);
  });

  it('an unknown commitment is NOT_FOUND', async () => {
    const { world } = await activeLinkedCommitment();
    const r = await getEvidenceQuality(world.deps, VIEWER, 'missing');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('NOT_FOUND');
  });

  it('a commitment with no linked Jira work has NO_EVIDENCE', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    for (const [k, l] of world.links) if (l.commitmentId === commitment.id) world.links.delete(k);
    world.behaviour.evidence = [];
    const r = await getEvidenceQuality(world.deps, VIEWER, commitment.id);
    expect(r.ok && r.value.headline).toBe('NO_EVIDENCE');
  });

  it('is read-only: nothing is stored, audited, notified, queued or written to Jira', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    world.behaviour.evidence = [evidence({ assigned: false, fixVersions: [] })];
    const before = {
      evaluations: world.evaluations.length,
      audit: world.audit.length,
      commitments: JSON.stringify([...world.commitments.values()]),
      sent: world.sentNotifications.length,
      queued: world.queued.length,
      properties: world.properties.size,
      settings: JSON.stringify([...world.settings.entries()]),
      pending: world.pendingAudit.size,
    };
    await getEvidenceQuality(world.deps, EDITOR, commitment.id);
    expect({
      evaluations: world.evaluations.length,
      audit: world.audit.length,
      commitments: JSON.stringify([...world.commitments.values()]),
      sent: world.sentNotifications.length,
      queued: world.queued.length,
      properties: world.properties.size,
      settings: JSON.stringify([...world.settings.entries()]),
      pending: world.pendingAudit.size,
    }).toEqual(before);
  });

  it('weak evidence never changes the forecast risk: same status with healthy and with flagged evidence', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    const read = async (): Promise<string | null> => {
      const v = await getCommitmentView(world.deps, VIEWER, commitment.id);
      return v.ok ? (v.value.status.risk?.status ?? null) : null;
    };
    world.behaviour.evidence = [evidence()];
    const healthy = await read();
    await getEvidenceQuality(world.deps, VIEWER, commitment.id);
    world.behaviour.evidence = [
      evidence({ assigned: false, fixVersions: [], updatedOn: dateOnly('2026-01-01') }),
    ];
    const flagged = await getEvidenceQuality(world.deps, VIEWER, commitment.id);
    expect(flagged.ok && flagged.value.headline).toBe('FLAGGED');
    expect(await read()).toBe(healthy);
  });

  it('shared Jira work stays visible on every commitment that uses it, tied to the right issue', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    const other = (await import('../../../src/application/ledger-service')).createCommitment;
    const second = await other(world.deps, EDITOR, {
      customerName: 'Beta Corp',
      title: 'Single sign-on',
      dueDate: '2027-02-28',
      ownerAccountId: 'acct-owner-2',
      consequence: 'Credit',
      sourceRef: 'Order form',
    });
    if (!second.ok) throw new Error(second.error.message);
    const linked = await linkIssue(world.deps, EDITOR, second.value.id, 'PLAT-12', 'SUPPORTING');
    expect(linked.ok).toBe(true);
    world.behaviour.evidence = [evidence({ assigned: false })];
    const a = await getEvidenceQuality(world.deps, VIEWER, commitment.id);
    const b = await getEvidenceQuality(world.deps, VIEWER, second.value.id);
    expect(a.ok && a.value.flags.map((f) => f.issueKey)).toEqual(['PLAT-12']);
    expect(b.ok && b.value.flags.map((f) => f.issueKey)).toEqual(['PLAT-12']);
  });
});
