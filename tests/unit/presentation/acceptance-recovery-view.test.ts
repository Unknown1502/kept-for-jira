/**
 * ADR 0023 (J3): what people inside Jira see when Kept could not establish whether a JSM request
 * exists (`REQUEST_OUTCOME_UNKNOWN`), when JSM refused it (`REQUEST_REFUSED`) and while it is being
 * sent. Honest wording, an explicit Editor action, and nothing the customer could read.
 */
import { describe, expect, it } from 'vitest';

import { MIN_RECONCILE_REASON } from '../../../src/application/acceptance-claim';
import {
  resolveUnknownAcceptance,
  retryRefusedAcceptance,
} from '../../../src/application/acceptance-reconcile';
import {
  contactSettingKey,
  JSM_REQUEST_TYPE_KEY,
  JSM_SERVICE_DESK_KEY,
} from '../../../src/application/acceptance-config';
import { getAutomationStatus } from '../../../src/application/automation-status';
import { getCommitmentView } from '../../../src/application/presentation/commitment-view';
import { getLedgerView } from '../../../src/application/presentation/ledger-view';
import { getProofPack } from '../../../src/application/proof-pack';
import { getProtectionCenter } from '../../../src/application/protection-center';
import { recomputeCommitment } from '../../../src/application/recompute';
import type { FakeWorld } from '../../helpers/fakes';
import {
  activeLinkedCommitment,
  ADMIN,
  CUSTOMER,
  deliveredFacts,
  EDITOR,
  VIEWER,
} from '../../helpers/scenario';
import {
  RECOVERY_REASON_MIN,
  recoveryProblems,
  auditLabel,
} from '../../../src/frontend/view-model';

const recompute = (w: FakeWorld, id: string) =>
  recomputeCommitment(w.deps, { commitmentId: id, trigger: 'jira', correlationId: 'c' });

const plus = (w: FakeWorld, ms: number): void => {
  const d = new Date(Date.parse(w.clock.nowValue) + ms).toISOString();
  w.clock.set(d.slice(0, 10), d.slice(11, 19));
};

async function delivered() {
  const s = await activeLinkedCommitment();
  s.world.behaviour.facts = () => deliveredFacts(s.world);
  const stored = s.world.commitments.get(s.commitment.id);
  if (stored === undefined) throw new Error('fixture: commitment vanished');
  s.world.settings.set(contactSettingKey(stored.customerKey), CUSTOMER.accountId);
  return { ...s, id: s.commitment.id };
}

const only = (w: FakeWorld) => [...w.acceptances.values()][0];
const marker = (w: FakeWorld): string => [...w.claims.values()][0]?.requestMarker ?? '';

async function view(world: FakeWorld, id: string, who: { readonly accountId: string } = EDITOR) {
  const r = await getCommitmentView(world.deps, who, id);
  if (!r.ok) throw new Error(r.error.code);
  return r.value;
}

describe('the detail page while the request outcome is unknown', () => {
  it('tells an Editor what Kept does not know, what to search for, and offers one explicit action', async () => {
    const s = await delivered();
    s.world.behaviour.dispatch = () => ({ kind: 'UNKNOWN_NOT_CREATED' });
    await recompute(s.world, s.id);
    expect(only(s.world)?.state).toBe('REQUEST_OUTCOME_UNKNOWN');

    const v = await view(s.world, s.id);
    expect(v.lifecycleState).toBe('DELIVERED_PENDING_ACCEPTANCE');
    expect(v.status.acceptance).toBe('Not requested');
    expect(v.nextStep.text).toMatch(/could not confirm whether the acceptance request/i);
    expect(v.nextStep.text).toContain(`KEPT-${marker(s.world)}-C1`);
    expect(v.nextStep.action).toMatchObject({
      kind: 'resolve-request',
      label: 'Resolve the request',
    });
    expect(v.acceptanceText).toMatch(/not confirmed/i);
    expect(v.timeline.map((e) => e.title)).toContain('Acceptance request outcome unknown');
  });

  it('shows a viewer the same facts but no action and no marker to search for', async () => {
    const s = await delivered();
    s.world.behaviour.dispatch = () => ({ kind: 'UNKNOWN_NOT_CREATED' });
    await recompute(s.world, s.id);
    const v = await view(s.world, s.id, VIEWER);
    expect(v.nextStep.action.kind).toBe('none');
    expect(v.nextStep.text).toMatch(/An Editor needs to check it/);
    expect(JSON.stringify(v.nextStep)).not.toContain(marker(s.world));
  });

  it('records an Editor link in the timeline with the editor, the key and the reason', async () => {
    const s = await delivered();
    s.world.behaviour.dispatch = () => ({ kind: 'CREATE_THEN_UNKNOWN' });
    s.world.behaviour.lookupBlind = 99;
    await recompute(s.world, s.id);
    const key = s.world.jsmIssues[0]?.key ?? '';
    const linked = await resolveUnknownAcceptance(s.world.deps, EDITOR, {
      id: s.id,
      action: 'LINK',
      requestKey: key,
      reason: 'Found it in the service desk by its marker.',
    });
    expect(linked.ok).toBe(true);
    const v = await view(s.world, s.id);
    expect(v.status.acceptance).toBe('Awaiting response');
    const entry = v.timeline.find((e) => e.title === 'Request linked by an Editor');
    expect(entry?.actor).toBe(EDITOR.accountId);
    expect(entry?.explanation).toContain(key);
    expect(entry?.explanation).toContain('Found it in the service desk');
    const requested = v.timeline.find((e) => e.title.startsWith('Acceptance requested'));
    expect(requested?.explanation).toMatch(/Linked by an Editor/);
  });

  it('records a new request authorised by an Editor, and the late result of an earlier attempt', async () => {
    const s = await delivered();
    s.world.behaviour.dispatch = () => ({ kind: 'UNKNOWN_NOT_CREATED' });
    await recompute(s.world, s.id);
    plus(s.world, 16 * 60_000);
    const raised = await resolveUnknownAcceptance(s.world.deps, EDITOR, {
      id: s.id,
      action: 'RAISE_NEW',
      reason: 'Searched the desk, nothing carries the marker.',
      acknowledgeDuplicateRisk: true,
    });
    expect(raised.ok).toBe(true);
    const v = await view(s.world, s.id);
    const entry = v.timeline.find((e) => e.title === 'New request authorised by an Editor');
    expect(entry?.explanation).toMatch(/duplicate/i);
    expect(entry?.explanation).toContain('Searched the desk');
  });
});

describe('the detail page while JSM refused the request', () => {
  it('names the code, says nothing was created, and offers a retry to an Editor only', async () => {
    const s = await delivered();
    s.world.behaviour.dispatch = () => ({ kind: 'REFUSE', status: 403 });
    await recompute(s.world, s.id);
    expect(only(s.world)?.state).toBe('REQUEST_REFUSED');

    const editor = await view(s.world, s.id);
    expect(editor.nextStep.text).toMatch(/refused the acceptance request \(HTTP_403\)/);
    expect(editor.nextStep.text).toMatch(/Nothing was created/);
    expect(editor.nextStep.action).toMatchObject({ kind: 'retry-request' });
    const entry = editor.timeline.find((e) => e.title === 'Acceptance request not created');
    expect(entry?.explanation).toMatch(/an Editor retries/);

    const viewer = await view(s.world, s.id, VIEWER);
    expect(viewer.nextStep.action.kind).toBe('none');
  });

  it('a pre-send failure (setup incomplete) still says Kept retries by itself', async () => {
    const s = await delivered();
    s.world.behaviour.preflightMissing = 'SERVICE_DESK';
    await recompute(s.world, s.id);
    expect(only(s.world)?.state).toBe('REQUEST_FAILED');
    const v = await view(s.world, s.id);
    const entry = v.timeline.find((e) => e.title === 'Acceptance request not created');
    expect(entry?.explanation).toMatch(/nothing was sent/i);
    expect(entry?.explanation).toMatch(/Kept retries/);
  });

  it('after an Editor retry the request is raised once more and the retry is on the timeline', async () => {
    const s = await delivered();
    s.world.behaviour.dispatch = () => ({ kind: 'REFUSE', status: 403 });
    await recompute(s.world, s.id);
    const retried = await retryRefusedAcceptance(s.world.deps, EDITOR, {
      id: s.id,
      reason: 'Fixed the request type in Settings.',
    });
    expect(retried.ok).toBe(true);
    s.world.behaviour.dispatch = () => ({ kind: 'CREATE' });
    await recompute(s.world, s.id);
    const v = await view(s.world, s.id);
    expect(v.status.acceptance).toBe('Awaiting response');
    expect(v.timeline.map((e) => e.title)).toContain('Refused request retried by an Editor');
  });
});

describe('every other surface keeps the honest word', () => {
  it('the ledger says Not requested while the request is unknown, refused or being sent', async () => {
    for (const dispatch of [
      { kind: 'UNKNOWN_NOT_CREATED' },
      { kind: 'REFUSE', status: 403 },
    ] as const) {
      const s = await delivered();
      s.world.behaviour.dispatch = () => dispatch;
      await recompute(s.world, s.id);
      const ledger = await getLedgerView(s.world.deps, EDITOR, undefined);
      if (!ledger.ok) throw new Error(ledger.error.code);
      expect(ledger.value.rows.find((r) => r.id === s.id)?.acceptance).toBe('Not requested');
    }
  });

  it('the Proof Pack never claims a request is waiting and exposes neither the marker nor a code', async () => {
    const s = await delivered();
    s.world.behaviour.dispatch = () => ({ kind: 'UNKNOWN_NOT_CREATED' });
    await recompute(s.world, s.id);
    const pack = await getProofPack(s.world.deps, VIEWER, s.id);
    if (!pack.ok) throw new Error(pack.error.code);
    expect(pack.value.acceptance.label).toBe('Not requested');
    const text = JSON.stringify(pack.value);
    expect(text).not.toContain(`KEPT-${marker(s.world)}`);
    expect(text).not.toMatch(/KEPT-[0-9A-F]{12}/);
    expect(text).not.toMatch(/OUTCOME_UNKNOWN|HTTP_\d{3}/);
  });

  it('Promise Protection raises a HIGH action for an unknown or refused request', async () => {
    for (const dispatch of [
      { kind: 'UNKNOWN_NOT_CREATED' },
      { kind: 'REFUSE', status: 403 },
    ] as const) {
      const s = await delivered();
      s.world.behaviour.dispatch = () => dispatch;
      await recompute(s.world, s.id);
      const center = await getProtectionCenter(s.world.deps, EDITOR);
      if (!center.ok) throw new Error(center.error.code);
      const action = center.value.actions.find((a) => a.category === 'PENDING_ACCEPTANCE');
      expect(action).toMatchObject({
        severity: 'HIGH',
        title: 'The acceptance request needs an Editor',
      });
      expect(action?.recommendation).toMatch(/link it or raise a new one/i);
    }
  });

  it('a request that is simply waiting for the customer stays MEDIUM', async () => {
    const s = await delivered();
    await recompute(s.world, s.id);
    expect(only(s.world)?.state).toBe('REQUESTED');
    const center = await getProtectionCenter(s.world.deps, EDITOR);
    if (!center.ok) throw new Error(center.error.code);
    expect(center.value.actions.find((a) => a.category === 'PENDING_ACCEPTANCE')?.severity).toBe(
      'MEDIUM',
    );
  });

  it('the Automation Center counts requests that need an Editor and calls it ATTENTION', async () => {
    const s = await delivered();
    s.world.admins.add(ADMIN.accountId);
    // Setup is complete, so the only thing wrong is the request itself.
    s.world.settings.set(JSM_SERVICE_DESK_KEY, '7');
    s.world.settings.set(JSM_REQUEST_TYPE_KEY, '31');
    s.world.behaviour.dispatch = () => ({ kind: 'UNKNOWN_NOT_CREATED' });
    await recompute(s.world, s.id);
    const status = await getAutomationStatus(s.world.deps, ADMIN);
    if (!status.ok) throw new Error(status.error.code);
    const item = status.value.items.find((i) => i.key === 'customer-acceptance');
    expect(item?.counts).toContainEqual({ label: 'Needs an Editor', value: 1 });
    expect(item?.state).toBe('ATTENTION');
    expect(item?.evidence).toMatch(/unknown or refused outcome/);
  });
});

describe('the recovery dialog gives early feedback and matches the server', () => {
  it('uses the same minimum reason length as the server', () => {
    expect(RECOVERY_REASON_MIN).toBe(MIN_RECONCILE_REASON);
  });

  it('asks for a key to link, an acknowledgement to raise a new one, and a reason for both', () => {
    expect(recoveryProblems('resolve', 'LINK', '', '', false)).toMatchObject({
      requestKey: 'Enter the request key, for example SUP-12.',
      reason: 'Say what you checked, in at least 15 characters.',
      acknowledged: null,
    });
    expect(recoveryProblems('resolve', 'LINK', ' sup-12 ', 'x'.repeat(15), false)).toMatchObject({
      requestKey: 'Enter the request key, for example SUP-12.',
    });
    expect(recoveryProblems('resolve', 'LINK', ' SUP-12 ', 'x'.repeat(15), false)).toEqual({
      requestKey: null,
      reason: null,
      acknowledged: null,
    });
    expect(recoveryProblems('resolve', 'RAISE_NEW', '', 'too short', false)).toMatchObject({
      requestKey: null,
      reason: 'Say what you checked, in at least 15 characters (9 so far).',
      acknowledged: 'Confirm that you understand a duplicate request may result.',
    });
    expect(recoveryProblems('resolve', 'RAISE_NEW', '', 'x'.repeat(15), true)).toEqual({
      requestKey: null,
      reason: null,
      acknowledged: null,
    });
  });

  it('a retry needs only a reason', () => {
    expect(recoveryProblems('retry', 'LINK', '', 'x'.repeat(15), false)).toEqual({
      requestKey: null,
      reason: null,
      acknowledged: null,
    });
    expect(recoveryProblems('retry', 'LINK', '', '', false).reason).not.toBeNull();
  });

  it('labels the two new audit events in plain words', () => {
    expect(auditLabel('ACCEPTANCE_OUTCOME_UNKNOWN')).toBe('Acceptance request outcome unknown');
    expect(auditLabel('ACCEPTANCE_RECONCILED')).toBe('Acceptance request reconciled');
  });
});
