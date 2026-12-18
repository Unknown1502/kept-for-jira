import { describe, expect, it } from 'vitest';

import { handleApiRequest } from '../../../src/application/api';
import { renegotiateCommitment, updateCommitment } from '../../../src/application/ledger-service';
import type { StoredEvaluation } from '../../../src/application/ports';
import type { AuditEvent } from '../../../src/domain/audit/audit-event';
import { reevaluateCommitment } from '../../../src/application/reevaluate';
import { getProofPack } from '../../../src/application/proof-pack';
import type { ProofPack } from '../../../src/application/proof-pack';
import type { IssueEvidence } from '../../../src/domain/forecast/evidence-quality';
import type { EvaluationStatus } from '../../../src/domain/forecast/forecast.types';
import { dateOnly, instant } from '../../helpers/builders';
import type { FakeWorld } from '../../helpers/fakes';
import { activeLinkedCommitment, deliveredFacts, EDITOR, VIEWER } from '../../helpers/scenario';

const evidence = (over: Partial<Extract<IssueEvidence, { read: 'OK' }>> = {}): IssueEvidence => ({
  read: 'OK',
  issueId: '10001',
  issueKey: 'PLAT-12',
  role: 'PRIMARY',
  assigned: true,
  isResolved: false,
  updatedOn: dateOnly('2026-12-10'),
  fixVersions: [{ id: '1', name: '4.2', released: false }],
  ...over,
});

async function pack(
  world: FakeWorld,
  id: string,
  caller: { readonly accountId: string } = VIEWER,
): Promise<ProofPack> {
  const r = await getProofPack(world.deps, caller, id);
  if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
  return r.value;
}

function evaluation(
  commitmentId: string,
  day: string,
  forecast: string | null,
  status: EvaluationStatus,
  n: number,
): StoredEvaluation {
  return {
    id: `pe-${String(n)}`,
    commitmentId,
    computedAt: instant(`${day}T10:00:00Z`),
    forecastP50: null,
    forecastP85: null,
    forecastDate: forecast === null ? null : dateOnly(forecast),
    slackDays: null,
    status,
    method: 'TEST',
    inputsHash: `ph-${String(n)}`,
    errorCode: null,
    errorDetail: null,
    snapshotJson: '{}',
  };
}

describe('getProofPack: an allow-listed report, never the commitment record', () => {
  it('carries the promise, forecast, evidence, drift, acceptance and history', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    world.behaviour.evidence = [evidence()];
    await reevaluateCommitment(world.deps, EDITOR, commitment.id);
    const p = await pack(world, commitment.id);
    expect(p.promise).toMatchObject({
      reference: expect.stringMatching(/^C-/) as string,
      customerName: 'Acme Health (demo)',
      title: 'Scheduled PDF reports',
      contractDate: '2027-01-31',
      originalContractDate: '2027-01-31',
      renegotiations: [],
      lifecycleState: 'ACTIVE',
    });
    expect(p.forecast).toMatchObject({ evaluated: true, risk: 'On track' });
    expect(p.evidence.issues.map((i) => i.issueKey)).toEqual(['PLAT-12']);
    expect(p.audit.entries.map((e) => e.title)).toEqual(
      expect.arrayContaining(['Commitment recorded', 'Activated', 'Linked PLAT-12 (primary)']),
    );
    expect(p.status).toBe('COMPLETE');
  });

  it('never contains ARR, the consequence, the contract reference or any raw audit payload', async () => {
    const { world, commitment } = await activeLinkedCommitment({ arr: 24_000_000 });
    world.behaviour.evidence = [evidence()];
    // An edit whose audit diff holds a new ARR: it must not reach the report.
    const edit = await updateCommitment(
      world.deps,
      EDITOR,
      commitment.id,
      commitment.rowVersion,
      { arr: 31_337_000 },
      'Price change agreed with finance (internal)',
    );
    expect(edit.ok).toBe(true);
    const text = JSON.stringify(await pack(world, commitment.id, EDITOR));
    for (const secret of [
      '24000000',
      '31337000',
      'Termination right',
      'MSA 4.2',
      'beforeJson',
      'afterJson',
    ]) {
      expect(text).not.toContain(secret);
    }
    expect(text.toLowerCase()).not.toMatch(/"arr|exposure|consequence|sourceref|customerorgid/);
  });

  it('does not call a price-only change a contract-date move', async () => {
    const { world, commitment } = await activeLinkedCommitment({ arr: 24_000_000 });
    await updateCommitment(
      world.deps,
      EDITOR,
      commitment.id,
      commitment.rowVersion,
      { arr: 25_000_000 },
      'Price change',
    );
    const p = await pack(world, commitment.id);
    const titles = p.audit.entries.map((e) => e.title);
    expect(titles).toContain('Commitment terms changed');
    expect(titles).not.toContain('Contract date renegotiated');
    expect(p.promise.renegotiations).toEqual([]);
    expect(p.promise.originalContractDate).toBe(p.promise.contractDate);
  });

  it('gives a viewer and an editor the same report', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    world.behaviour.evidence = [evidence()];
    const asViewer = await pack(world, commitment.id, VIEWER);
    const asEditor = await pack(world, commitment.id, EDITOR);
    expect(asViewer).toEqual(asEditor);
  });

  it('lists exactly the fields it promises on the promise block', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    const p = await pack(world, commitment.id);
    expect(Object.keys(p.promise).sort()).toEqual(
      [
        'contractDate',
        'customerName',
        'description',
        'graceDays',
        'id',
        'lifecycle',
        'lifecycleState',
        'originalContractDate',
        'ownerAccountId',
        'reference',
        'renegotiations',
        'title',
      ].sort(),
    );
  });
});

describe('getProofPack: forecast is not delivery, delivery is not acceptance', () => {
  function deliver(world: FakeWorld, id: string, resolvedOn: string): void {
    const c = world.commitments.get(id);
    if (c === undefined) throw new Error('missing');
    world.commitments.set(id, { ...c, lifecycleState: 'DELIVERED_PENDING_ACCEPTANCE' });
    world.evaluations.push(evaluation(id, '2026-12-12', resolvedOn, 'DELIVERED', 90));
  }

  it('an open promise has a forecast and no delivery date', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    await reevaluateCommitment(world.deps, EDITOR, commitment.id);
    const p = await pack(world, commitment.id);
    expect(p.forecast.forecastDate).not.toBeNull();
    expect(p.delivery).toMatchObject({ state: 'NOT_DELIVERED', jiraWorkResolvedOn: null });
    expect(p.acceptance.label).toBe('Not requested');
  });

  it('resolved Jira work is reported as exactly that, never as accepted or fulfilled', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    world.behaviour.facts = () => deliveredFacts(world);
    deliver(world, commitment.id, '2026-12-11');
    const p = await pack(world, commitment.id);
    expect(p.delivery.state).toBe('JIRA_WORK_RESOLVED');
    expect(p.delivery.jiraWorkResolvedOn).toBe('2026-12-11');
    expect(p.delivery.note).toMatch(/not customer acceptance/i);
    expect(p.promise.lifecycleState).toBe('DELIVERED_PENDING_ACCEPTANCE');
    expect(p.acceptance.decidedOn).toBeNull();
  });

  it('shows the customer decision and its day only when a decision is stored', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    deliver(world, commitment.id, '2026-12-11');
    const c = world.commitments.get(commitment.id);
    world.acceptances.set('a1', {
      id: 'a1',
      commitmentId: commitment.id,
      deliveryCycle: c?.deliveryCycle ?? 1,
      jsmRequestKey: 'SUP-1',
      jsmRequestId: '1',
      customerAccountId: 'acct-customer-1',
      state: 'CONFIRMED',
      decidedBy: 'acct-customer-1',
      decidedAt: instant('2026-12-14T08:00:00Z'),
      note: 'internal customer note',
      lastErrorCode: null,
      createdAt: instant('2026-12-12T00:00:00Z'),
      updatedAt: instant('2026-12-14T08:00:00Z'),
    });
    const p = await pack(world, commitment.id);
    expect(p.acceptance).toMatchObject({ label: 'Accepted', decidedOn: '2026-12-14' });
    const text = JSON.stringify(p);
    expect(text).not.toContain('internal customer note');
    expect(text).not.toContain('acct-customer-1');
  });
});

describe('getProofPack: the original contract date is never silently replaced', () => {
  it('keeps the original date, the new one and the move, without the internal reason', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    const moved = await renegotiateCommitment(
      world.deps,
      EDITOR,
      commitment.id,
      commitment.rowVersion,
      {
        newDueDate: '2027-03-15',
        reason: 'Customer asked for a later date after the scope change (internal)',
      },
    );
    expect(moved.ok).toBe(true);
    const p = await pack(world, commitment.id);
    expect(p.promise.contractDate).toBe('2027-03-15');
    expect(p.promise.originalContractDate).toBe('2027-01-31');
    expect(p.promise.renegotiations).toHaveLength(1);
    expect(p.promise.renegotiations[0]).toMatchObject({ from: '2027-01-31', to: '2027-03-15' });
    expect(JSON.stringify(p)).not.toContain('scope change');
  });
});

describe('getProofPack: Jira evidence', () => {
  it('joins Jira status, fix version, release date and quality flags for each issue', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    world.behaviour.evidence = [evidence({ assigned: false })];
    const p = await pack(world, commitment.id);
    const issue = p.evidence.issues[0];
    expect(issue).toMatchObject({
      issueKey: 'PLAT-12',
      availability: 'OK',
      assigned: false,
      lastUpdated: '2026-12-10',
    });
    expect(issue?.fixVersions[0]).toMatchObject({
      name: '4.2',
      released: false,
      releaseDate: '2027-01-15',
    });
    expect(p.evidence.flags.map((f) => f.title)).toContain('No assignee');
  });

  it('a Jira outage makes the section unavailable and the pack incomplete, without throwing', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    world.behaviour.evidence = 'THROW';
    world.behaviour.facts = () => Promise.reject(new Error('jira down'));
    const p = await pack(world, commitment.id);
    expect(p.evidence.read).toBe(false);
    expect(p.evidence.unavailableNote).toMatch(/could not be read/i);
    expect(p.sections.find((s) => s.key === 'EVIDENCE')?.state).toBe('UNAVAILABLE');
    expect(p.status).toBe('INCOMPLETE');
  });
});

describe('getProofPack: drift and history are only what was stored', () => {
  it('says the history is insufficient instead of drawing a trend', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    world.evaluations.length = 0;
    world.evaluations.push(evaluation(commitment.id, '2026-12-12', '2027-01-15', 'ON_TRACK', 1));
    const p = await pack(world, commitment.id);
    expect(p.drift?.state).toBe('BASELINE_ONLY');
    expect(p.forecast.original).toMatchObject({ forecastDate: '2027-01-15' });
  });

  it('never invents history for a promise that was never evaluated', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    world.evaluations.length = 0;
    const p = await pack(world, commitment.id);
    expect(p.forecast.evaluated).toBe(false);
    expect(p.forecast.forecastDate).toBeNull();
    expect(p.forecast.original).toBeNull();
    expect(p.drift?.sentence).toBe('Insufficient forecast history.');
    expect(p.sections.find((s) => s.key === 'FORECAST')?.state).toBe('UNAVAILABLE');
  });

  it('leaves notifications and settings changes out of the history', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    world.audit.push({
      id: 'x1' as AuditEvent['id'],
      commitmentId: commitment.id as AuditEvent['id'],
      type: 'OWNER_NOTIFIED',
      actor: 'system:kept',
      at: instant('2026-12-12T10:00:00Z'),
      beforeJson: null,
      afterJson: JSON.stringify({ issueKey: 'PLAT-12' }),
      correlationId: 'c1',
    });
    const p = await pack(world, commitment.id);
    expect(p.audit.entries.map((e) => e.title)).not.toContain('Owner notified');
  });
});

describe('getProofPack: refusals and side effects', () => {
  it('an unknown commitment is NOT_FOUND and a draft has no proof pack yet', async () => {
    const { world } = await activeLinkedCommitment();
    const missing = await getProofPack(world.deps, VIEWER, 'nope');
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.error.code).toBe('NOT_FOUND');
    const id = [...world.commitments.keys()][0] ?? '';
    const c = world.commitments.get(id);
    if (c !== undefined) world.commitments.set(id, { ...c, lifecycleState: 'DRAFT' });
    const draft = await getProofPack(world.deps, VIEWER, id);
    expect(draft.ok).toBe(false);
    if (!draft.ok) expect(draft.error.code).toBe('VALIDATION_FAILED');
  });

  it('changes nothing', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    world.behaviour.evidence = [evidence()];
    const snap = (): string =>
      JSON.stringify({
        c: [...world.commitments.values()],
        l: [...world.links.values()],
        e: world.evaluations,
        a: world.audit,
        s: [...world.settings.entries()],
        n: world.sentNotifications,
        q: world.queued,
        acc: [...world.acceptances.entries()],
        p: [...world.pendingAudit.entries()],
      });
    const before = snap();
    await pack(world, commitment.id, VIEWER);
    await pack(world, commitment.id, EDITOR);
    expect(snap()).toBe(before);
    expect(world.logs.filter((l) => l.level === 'error')).toEqual([]);
  });

  it('is reachable through the API for a signed-in caller only', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    world.behaviour.evidence = [evidence()];
    const good = await handleApiRequest(
      world.deps,
      { ...VIEWER, module: 'GLOBAL_PAGE' },
      'getProofPack',
      { id: commitment.id },
    );
    expect(good.ok).toBe(true);
    const anonymous = await handleApiRequest(world.deps, null, 'getProofPack', {
      id: commitment.id,
    });
    expect(anonymous).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
    const noId = await handleApiRequest(
      world.deps,
      { ...VIEWER, module: 'GLOBAL_PAGE' },
      'getProofPack',
      {},
    );
    expect(noId).toMatchObject({ ok: false, error: { code: 'VALIDATION_FAILED' } });
  });
});
