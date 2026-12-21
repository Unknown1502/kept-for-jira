/**
 * ADR 0023 (J3): what an Editor may do with a request whose outcome Kept could not establish
 * (`REQUEST_OUTCOME_UNKNOWN`) or that JSM refused (`REQUEST_REFUSED`), and the sweep's repair step.
 * Nothing here sends a request: the only POSTs are the ones a later normal claim makes.
 */
import { describe, expect, it } from 'vitest';

import {
  reconcileStaleAcceptances,
  resolveUnknownAcceptance,
  retryRefusedAcceptance,
} from '../../../src/application/acceptance-reconcile';
import { contactSettingKey } from '../../../src/application/acceptance-config';
import { DISPATCHED_LEASE_MS } from '../../../src/application/acceptance-claim';
import { recomputeCommitment } from '../../../src/application/recompute';
import type { RequestCandidate } from '../../../src/application/ports';
import type { FakeWorld } from '../../helpers/fakes';
import {
  activeLinkedCommitment,
  CUSTOMER,
  deliveredFacts,
  EDITOR,
  VIEWER,
} from '../../helpers/scenario';

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

const recompute = (w: FakeWorld, id: string) =>
  recomputeCommitment(w.deps, { commitmentId: id, trigger: 'jira', correlationId: 'c' });

const plus = (w: FakeWorld, ms: number): void => {
  const d = new Date(Date.parse(w.clock.nowValue) + ms).toISOString();
  w.clock.set(d.slice(0, 10), d.slice(11, 19));
};

const MIN = 60_000;
const REASON = 'Searched the desk, nothing carries the marker';

async function delivered() {
  const s = await activeLinkedCommitment();
  s.world.behaviour.facts = () => deliveredFacts(s.world);
  const stored = s.world.commitments.get(s.commitment.id);
  if (stored === undefined) throw new Error('fixture: commitment vanished');
  s.world.settings.set(contactSettingKey(stored.customerKey), CUSTOMER.accountId);
  return { ...s, id: s.commitment.id };
}

const row = (w: FakeWorld) => {
  const all = [...w.acceptances.values()];
  expect(all).toHaveLength(1);
  return all[0];
};
const claimOf = (w: FakeWorld) => [...w.claims.values()][0];
const audits = (w: FakeWorld, type: string) => w.audit.filter((a) => a.type === type);
const after = (w: FakeWorld, type: string) =>
  audits(w, type).map((a) => JSON.parse(a.afterJson ?? 'null') as Record<string, unknown>);

/** UNKNOWN because the create timed out: JSM did NOT create anything. */
async function unknownNotCreated() {
  const s = await delivered();
  s.world.behaviour.dispatch = () => ({ kind: 'UNKNOWN_NOT_CREATED' });
  await recompute(s.world, s.id);
  expect(row(s.world)?.state).toBe('REQUEST_OUTCOME_UNKNOWN');
  return s;
}

/** UNKNOWN because the response was lost: JSM DID create it, and the index cannot see it yet. */
async function unknownButCreated() {
  const s = await delivered();
  s.world.behaviour.dispatch = () => ({ kind: 'CREATE_THEN_UNKNOWN' });
  s.world.behaviour.lookupBlind = 99;
  await recompute(s.world, s.id);
  expect(row(s.world)?.state).toBe('REQUEST_OUTCOME_UNKNOWN');
  return s;
}

const raiseNew = (w: FakeWorld, id: string, over: Record<string, unknown> = {}) =>
  resolveUnknownAcceptance(w.deps, EDITOR, {
    id,
    action: 'RAISE_NEW',
    reason: REASON,
    acknowledgeDuplicateRisk: true,
    ...over,
  });

describe('resolveUnknownAcceptance: RAISE_NEW', () => {
  it('after every guard it supersedes the marker, audits it, and one later claim sends one request', async () => {
    const { world, id } = await unknownNotCreated();
    const superseded = claimOf(world)?.requestMarker;
    plus(world, 16 * MIN);
    const r = await raiseNew(world, id);
    expect(r.ok && r.value.resolved).toBe('RAISED_NEW');
    expect(row(world)?.state).toBe('PENDING_REQUEST');
    expect(after(world, 'ACCEPTANCE_RECONCILED')).toMatchObject([
      {
        action: 'RAISE_NEW',
        reason: REASON,
        acknowledgeDuplicateRisk: true,
        supersededMarker: superseded,
        deliveryCycle: 1,
      },
    ]);
    expect(world.gatewayCalls).toHaveLength(1); // the Editor decision itself sends nothing
    world.behaviour.dispatch = () => ({ kind: 'CREATE' });
    await recompute(world, id);
    await recompute(world, id);
    expect(world.gatewayCalls).toHaveLength(2);
    expect(row(world)?.state).toBe('REQUESTED');
    expect(claimOf(world)?.requestMarker).not.toBe(superseded);
  });

  it('is refused for a non-editor, and nothing changes', async () => {
    const { world, id } = await unknownNotCreated();
    plus(world, 16 * MIN);
    const r = await resolveUnknownAcceptance(world.deps, VIEWER, {
      id,
      action: 'RAISE_NEW',
      reason: REASON,
      acknowledgeDuplicateRisk: true,
    });
    expect(!r.ok && r.error.code).toBe('FORBIDDEN');
    expect(row(world)?.state).toBe('REQUEST_OUTCOME_UNKNOWN');
    expect(audits(world, 'ACCEPTANCE_RECONCILED')).toHaveLength(0);
  });

  it.each([
    ['no acknowledgement', { acknowledgeDuplicateRisk: undefined }],
    ['acknowledgement false', { acknowledgeDuplicateRisk: false }],
    ['a truthy string is not the boolean', { acknowledgeDuplicateRisk: 'true' }],
    ['a truthy number is not the boolean', { acknowledgeDuplicateRisk: 1 }],
    ['a 14 character reason', { reason: 'x'.repeat(14) }],
    ['a blank reason', { reason: '                    ' }],
    ['a reason over 1000 characters', { reason: 'y'.repeat(1001) }],
    ['a non-string reason', { reason: 42 }],
    ['an unknown action', { action: 'DELETE' }],
    ['no commitment id', { id: undefined }],
  ])('refuses %s (VALIDATION_FAILED) and changes nothing', async (_name, over) => {
    const { world, id } = await unknownNotCreated();
    plus(world, 16 * MIN);
    const r = await raiseNew(world, id, over);
    expect(!r.ok && r.error.code).toBe('VALIDATION_FAILED');
    expect(row(world)?.state).toBe('REQUEST_OUTCOME_UNKNOWN');
    expect(audits(world, 'ACCEPTANCE_RECONCILED')).toHaveLength(0);
  });

  it('refuses before 15 minutes of being unknown, and allows it from the 15th', async () => {
    const { world, id } = await unknownNotCreated();
    plus(world, 14 * MIN + 59_000);
    const early = await raiseNew(world, id);
    expect(!early.ok && early.error.code).toBe('CONFLICT');
    expect(row(world)?.state).toBe('REQUEST_OUTCOME_UNKNOWN');
    plus(world, 2_000);
    const ok = await raiseNew(world, id);
    expect(ok.ok).toBe(true);
  });

  it('refuses when the fresh lookup finds the request, and points to linking it', async () => {
    const { world, id } = await unknownButCreated();
    world.behaviour.lookupBlind = 0; // the index has caught up
    plus(world, 16 * MIN);
    const r = await raiseNew(world, id);
    expect(!r.ok && r.error.code).toBe('CONFLICT');
    expect(!r.ok && r.error.message).toMatch(/link/i);
    expect(row(world)?.state).toBe('REQUEST_OUTCOME_UNKNOWN');
    expect(world.gatewayCalls).toHaveLength(1);
  });

  it('refuses when a request carries the marker but fails the adoption predicate', async () => {
    const { world, id } = await unknownNotCreated();
    const marker = claimOf(world)?.requestMarker ?? '';
    world.behaviour.lookupExtra = [
      {
        requestKey: 'ACC-9',
        requestId: '9',
        summary: `Please confirm delivery: x [KEPT-${marker}-C1]`,
        reporterAccountId: 'acct-someone-else',
        creatorIsApp: true,
        createdAt: world.clock.now(),
      },
    ];
    plus(world, 16 * MIN);
    const r = await raiseNew(world, id);
    expect(!r.ok && r.error.code).toBe('CONFLICT');
    expect(row(world)?.state).toBe('REQUEST_OUTCOME_UNKNOWN');
  });

  it('refuses when the fresh lookup fails (no answer is not zero matches)', async () => {
    const { world, id } = await unknownNotCreated();
    world.behaviour.lookupFails = true;
    plus(world, 16 * MIN);
    const r = await raiseNew(world, id);
    expect(!r.ok && r.error.code).toBe('DEPENDENCY_FAILED');
    expect(row(world)?.state).toBe('REQUEST_OUTCOME_UNKNOWN');
    expect(audits(world, 'ACCEPTANCE_RECONCILED')).toHaveLength(0);
  });

  it('refuses after a MULTIPLE_MATCHES flag even when the index now shows nothing', async () => {
    const { world, id } = await unknownButCreated();
    const marker = claimOf(world)?.requestMarker ?? '';
    world.behaviour.lookupBlind = 0;
    const twin: RequestCandidate = {
      requestKey: 'ACC-88',
      requestId: '88',
      summary: `Please confirm delivery: x [KEPT-${marker}-C1]`,
      reporterAccountId: CUSTOMER.accountId,
      creatorIsApp: true,
      createdAt: world.clock.now(),
    };
    world.behaviour.lookupExtra = [twin];
    plus(world, 6 * MIN);
    await recompute(world, id); // two requests carry it: flagged, not adopted
    expect(
      after(world, 'ACCEPTANCE_OUTCOME_UNKNOWN').some((a) => a['reason'] === 'MULTIPLE_MATCHES'),
    ).toBe(true);
    world.behaviour.lookupExtra = [];
    world.behaviour.lookupBlind = 99; // the index loses sight of both
    plus(world, 16 * MIN);
    const r = await raiseNew(world, id);
    expect(!r.ok && r.error.code).toBe('CONFLICT');
    expect(row(world)?.state).toBe('REQUEST_OUTCOME_UNKNOWN');
  });

  it('refuses a row that is not unknown', async () => {
    const { world, id } = await delivered();
    await recompute(world, id);
    expect(row(world)?.state).toBe('REQUESTED');
    plus(world, 16 * MIN);
    const r = await raiseNew(world, id);
    expect(!r.ok && r.error.code).toBe('CONFLICT');
  });

  it('two simultaneous Editor recoveries: one succeeds, one is audited, then exactly one request goes out', async () => {
    const { world, id } = await unknownNotCreated();
    plus(world, 16 * MIN);
    const results = await Promise.all([
      raiseNew(world, id),
      raiseNew(world, id),
      raiseNew(world, id),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok).every((r) => r.error.code === 'CONFLICT')).toBe(true);
    expect(audits(world, 'ACCEPTANCE_RECONCILED')).toHaveLength(1);
    world.behaviour.dispatch = () => ({ kind: 'CREATE' });
    await Promise.all([recompute(world, id), recompute(world, id), recompute(world, id)]);
    expect(world.gatewayCalls).toHaveLength(2);
    expect(row(world)?.state).toBe('REQUESTED');
  });

  it('a second RAISE_NEW is refused while the first one is still waiting for its claim', async () => {
    const { world, id } = await unknownNotCreated();
    plus(world, 16 * MIN);
    expect((await raiseNew(world, id)).ok).toBe(true);
    const again = await raiseNew(world, id);
    expect(!again.ok && again.error.code).toBe('CONFLICT');
  });

  it('a slow first owner that returns after RAISE_NEW is audited as LATE_RESULT and never linked', async () => {
    const { world, id } = await delivered();
    let calls = 0;
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    world.behaviour.dispatch = () => {
      calls += 1;
      return calls === 1 ? { kind: 'HOLD', release: held } : { kind: 'CREATE' };
    };
    world.behaviour.lookupBlind = 99;
    void recompute(world, id).catch(() => undefined); // owner 1: in flight
    await flush();
    expect(row(world)?.state).toBe('REQUEST_DISPATCHED');
    plus(world, DISPATCHED_LEASE_MS + 1_000);
    await recompute(world, id); // the reaper: unknown, nothing found
    expect(row(world)?.state).toBe('REQUEST_OUTCOME_UNKNOWN');
    plus(world, 16 * MIN);
    expect((await raiseNew(world, id)).ok).toBe(true);
    await recompute(world, id); // the second attempt
    expect(row(world)?.state).toBe('REQUESTED');
    const linked = row(world)?.jsmRequestKey;
    release(); // owner 1 finally returns
    await flush();
    await flush();
    expect(row(world)?.jsmRequestKey).toBe(linked);
    expect(world.jsmIssues).toHaveLength(2);
    const late = after(world, 'ACCEPTANCE_RECONCILED').filter((a) => a['action'] === 'LATE_RESULT');
    expect(late).toHaveLength(1);
    expect(late[0]?.['requestKey']).toBe(world.jsmIssues[1]?.key);
    expect(late[0]?.['requestKey']).not.toBe(linked);
  });
});

describe('resolveUnknownAcceptance: LINK', () => {
  const link = (
    w: FakeWorld,
    id: string,
    requestKey: unknown,
    over: Record<string, unknown> = {},
  ) =>
    resolveUnknownAcceptance(w.deps, EDITOR, {
      id,
      action: 'LINK',
      requestKey,
      reason: REASON,
      ...over,
    });

  it('links the request the server verified, and audits who and why', async () => {
    const { world, id } = await unknownButCreated();
    const key = world.jsmIssues[0]?.key ?? '';
    const r = await link(world, id, key);
    expect(r.ok && r.value.resolved).toBe('LINKED');
    expect(row(world)).toMatchObject({
      state: 'REQUESTED',
      jsmRequestKey: key,
      customerAccountId: CUSTOMER.accountId,
    });
    expect(after(world, 'ACCEPTANCE_REQUESTED')).toMatchObject([{ method: 'LINKED_BY_EDITOR' }]);
    expect(after(world, 'ACCEPTANCE_RECONCILED')).toMatchObject([
      { action: 'LINK', requestKey: key, reason: REASON },
    ]);
    expect(audits(world, 'ACCEPTANCE_RECONCILED')[0]?.actor).toBe(EDITOR.accountId);
    expect(world.gatewayCalls).toHaveLength(1);
  });

  it('refuses a key JSM does not know', async () => {
    const { world, id } = await unknownButCreated();
    const r = await link(world, id, 'ACC-404');
    expect(!r.ok && r.error.code).toBe('NOT_FOUND');
    expect(row(world)?.state).toBe('REQUEST_OUTCOME_UNKNOWN');
  });

  it('refuses a request that does not carry this row’s marker (a stranger cannot be given decision rights)', async () => {
    const { world, id } = await unknownButCreated();
    world.jsmIssues.push({
      key: 'ACC-50',
      id: '5000',
      summary: 'Please confirm delivery: x [KEPT-AAAAAAAAAAAA-C1]',
      reporter: CUSTOMER.accountId,
      creatorIsApp: true,
      createdAt: world.clock.now(),
    });
    const r = await link(world, id, 'ACC-50');
    expect(!r.ok && r.error.code).toBe('CONFLICT');
    expect(row(world)?.state).toBe('REQUEST_OUTCOME_UNKNOWN');
  });

  it.each([
    ['another reporter', { reporter: 'acct-someone-else' }],
    ['a person as creator', { creatorIsApp: false }],
  ])('refuses a request with %s', async (_n, over) => {
    const { world, id } = await unknownButCreated();
    const issue = world.jsmIssues[0];
    if (issue === undefined) throw new Error('fixture');
    Object.assign(issue, over);
    const r = await link(world, id, issue.key);
    expect(!r.ok && r.error.code).toBe('CONFLICT');
    expect(row(world)?.state).toBe('REQUEST_OUTCOME_UNKNOWN');
  });

  it('refuses a request already linked to another commitment', async () => {
    const a = await unknownButCreated();
    const key = a.world.jsmIssues[0]?.key ?? '';
    // Another row already holds this key.
    a.world.acceptances.set('other', {
      ...(row(a.world) as NonNullable<ReturnType<typeof row>>),
      id: 'other',
      commitmentId: 'someone-else',
      deliveryCycle: 5,
      state: 'REQUESTED',
      jsmRequestKey: key,
    });
    const r = await link(a.world, a.id, key);
    expect(!r.ok && r.error.code).toBe('CONFLICT');
  });

  it.each([
    ['a lower-case key', 'acc-1'],
    ['a key with a path', 'ACC-1/../../x'],
    ['a key with a quote', 'ACC-1" OR 1=1'],
    ['a non-string', 12],
    ['nothing', undefined],
  ])('refuses %s before any JSM call', async (_n, requestKey) => {
    const { world, id } = await unknownButCreated();
    const r = await link(world, id, requestKey);
    expect(!r.ok && r.error.code).toBe('VALIDATION_FAILED');
  });

  it('needs an Editor and a 15 character reason', async () => {
    const { world, id } = await unknownButCreated();
    const key = world.jsmIssues[0]?.key ?? '';
    const viewer = await resolveUnknownAcceptance(world.deps, VIEWER, {
      id,
      action: 'LINK',
      requestKey: key,
      reason: REASON,
    });
    expect(!viewer.ok && viewer.error.code).toBe('FORBIDDEN');
    const short = await link(world, id, key, { reason: 'short' });
    expect(!short.ok && short.error.code).toBe('VALIDATION_FAILED');
    expect(row(world)?.state).toBe('REQUEST_OUTCOME_UNKNOWN');
  });

  it('links a request raised by a superseded attempt that only now appeared', async () => {
    const { world, id } = await unknownButCreated(); // attempt 1 created ACC-1 (marker M1)
    plus(world, 16 * MIN);
    expect((await raiseNew(world, id)).ok).toBe(true); // M1 is superseded and recorded in the audit
    world.behaviour.dispatch = () => ({ kind: 'UNKNOWN_NOT_CREATED' });
    await recompute(world, id); // attempt 2 (marker M2) is unknown again
    expect(row(world)?.state).toBe('REQUEST_OUTCOME_UNKNOWN');
    const late = world.jsmIssues[0]?.key ?? '';
    const r = await link(world, id, late);
    expect(r.ok).toBe(true);
    expect(row(world)).toMatchObject({ state: 'REQUESTED', jsmRequestKey: late });
    expect(world.gatewayCalls).toHaveLength(2);
  });

  it('two simultaneous links of the same request record it once', async () => {
    const { world, id } = await unknownButCreated();
    const key = world.jsmIssues[0]?.key ?? '';
    const results = await Promise.all([link(world, id, key), link(world, id, key)]);
    expect(results.filter((r) => r.ok).length).toBeGreaterThanOrEqual(1);
    expect(row(world)).toMatchObject({ state: 'REQUESTED', jsmRequestKey: key });
    expect(audits(world, 'ACCEPTANCE_REQUESTED')).toHaveLength(1);
  });
});

describe('retryRefusedAcceptance', () => {
  async function refused() {
    const s = await delivered();
    s.world.behaviour.dispatch = () => ({ kind: 'REFUSE', status: 403 });
    await recompute(s.world, s.id);
    expect(row(s.world)?.state).toBe('REQUEST_REFUSED');
    s.world.behaviour.dispatch = () => ({ kind: 'CREATE' });
    return s;
  }
  const retry = (w: FakeWorld, id: string, over: Record<string, unknown> = {}) =>
    retryRefusedAcceptance(w.deps, EDITOR, {
      id,
      reason: 'Granted the app permission on the desk',
      ...over,
    });

  it('puts a refused row back, audits it, and the next claim sends one request', async () => {
    const { world, id } = await refused();
    const r = await retry(world, id);
    expect(r.ok).toBe(true);
    expect(row(world)?.state).toBe('PENDING_REQUEST');
    expect(after(world, 'ACCEPTANCE_RECONCILED')).toMatchObject([
      { action: 'RETRY', code: 'HTTP_403', reason: 'Granted the app permission on the desk' },
    ]);
    expect(world.gatewayCalls).toHaveLength(1);
    await recompute(world, id);
    expect(world.gatewayCalls).toHaveLength(2);
    expect(row(world)?.state).toBe('REQUESTED');
  });

  it('needs an Editor, a reason, and a refused row', async () => {
    const { world, id } = await refused();
    const viewer = await retryRefusedAcceptance(world.deps, VIEWER, {
      id,
      reason: 'Granted the app permission',
    });
    expect(!viewer.ok && viewer.error.code).toBe('FORBIDDEN');
    const short = await retry(world, id, { reason: 'ok' });
    expect(!short.ok && short.error.code).toBe('VALIDATION_FAILED');
    expect(row(world)?.state).toBe('REQUEST_REFUSED');
    const unknown = await unknownNotCreated();
    const wrongState = await retry(unknown.world, unknown.id);
    expect(!wrongState.ok && wrongState.error.code).toBe('CONFLICT');
  });

  it('two simultaneous retries: one wins and exactly one more request goes out', async () => {
    const { world, id } = await refused();
    const results = await Promise.all([retry(world, id), retry(world, id)]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    await Promise.all([recompute(world, id), recompute(world, id)]);
    expect(world.gatewayCalls).toHaveLength(2);
  });
});

describe('reconcileStaleAcceptances (daily repair)', () => {
  it('adopts a created request whose owner died, without sending anything', async () => {
    const { world, id } = await delivered();
    world.behaviour.dispatch = () => ({ kind: 'CREATE_THEN_HANG' });
    void recompute(world, id).catch(() => undefined);
    await flush();
    expect(row(world)?.state).toBe('REQUEST_DISPATCHED');
    plus(world, DISPATCHED_LEASE_MS + 1_000);
    const summary = await reconcileStaleAcceptances(world.deps, 'corr', 25);
    expect(summary.examined).toBe(1);
    expect(row(world)).toMatchObject({
      state: 'REQUESTED',
      jsmRequestKey: world.jsmIssues[0]?.key,
    });
    expect(world.gatewayCalls).toHaveLength(1);
  });

  it('is capped, isolated per row, and ignores rows whose lease is still live', async () => {
    const { world, id } = await delivered();
    world.behaviour.dispatch = () => ({ kind: 'HANG_BEFORE_SEND' });
    void recompute(world, id).catch(() => undefined);
    await flush();
    const none = await reconcileStaleAcceptances(world.deps, 'corr', 25);
    expect(none.examined).toBe(0);
    plus(world, DISPATCHED_LEASE_MS + 1_000);
    world.behaviour.lookupFails = true; // a failing lookup must not throw out of the repair
    const done = await reconcileStaleAcceptances(world.deps, 'corr', 25);
    expect(done.examined).toBe(1);
    expect(row(world)?.state).toBe('REQUEST_OUTCOME_UNKNOWN');
    expect(world.gatewayCalls).toHaveLength(1);
  });
});

describe('claim secrecy', () => {
  it('the claim token never reaches an audit event or a log line', async () => {
    const { world, id } = await unknownButCreated();
    const token = claimOf(world)?.claimToken ?? '';
    expect(token).not.toBe('');
    plus(world, 16 * MIN);
    await raiseNew(world, id);
    await recompute(world, id);
    const text = JSON.stringify([world.audit, world.logs]);
    expect(text).not.toContain(token);
  });
});
