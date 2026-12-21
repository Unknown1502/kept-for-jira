/**
 * ADR 0023 (J3): concurrent recomputes, Editor re-evaluates and the daily sweep may all try to raise
 * the same delivery request. Exactly one worker may dispatch (N1), nothing is sent again once a
 * dispatch is recorded (N2), and a crash at any point ends in safe reconciliation (N3, N9).
 * "Crash" here means the worker never returns: its promise is abandoned, nothing after that point runs.
 */
import { describe, expect, it } from 'vitest';

import { contactSettingKey } from '../../../src/application/acceptance-config';
import { dailySweep } from '../../../src/application/sweep';
import { ensureAcceptanceRequested } from '../../../src/application/acceptance-request';
import {
  auditIds,
  DISPATCHED_LEASE_MS,
  REQUESTING_LEASE_MS,
} from '../../../src/application/acceptance-claim';
import {
  activateCommitment,
  createCommitment,
  linkIssue,
} from '../../../src/application/ledger-service';
import { reevaluateCommitment } from '../../../src/application/reevaluate';
import { recomputeCommitment } from '../../../src/application/recompute';
import { deterministicUuid } from '../../../src/domain/shared/ids';
import type { RequestCandidate } from '../../../src/application/ports';
import { instant } from '../../helpers/builders';
import type { FakeWorld } from '../../helpers/fakes';
import {
  at as setTime,
  gapped,
  done,
  rows as gapRows,
  run as gapRun,
} from '../../helpers/gap-scenario';
import {
  activeLinkedCommitment,
  deliveredFacts,
  DUE,
  EDITOR,
  onTrackFacts,
} from '../../helpers/scenario';

/** One macrotask: every pending microtask (all the fakes resolve at once) has run before it returns. */
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
const settle = async (): Promise<void> => {
  for (let i = 0; i < 40; i += 1) await flush();
};

async function delivered() {
  const s = await activeLinkedCommitment();
  s.world.behaviour.facts = () => deliveredFacts(s.world);
  const stored = s.world.commitments.get(s.commitment.id);
  if (stored === undefined) throw new Error('fixture: commitment vanished');
  // The mapped portal customer: the only reporter a lookup may adopt a request for.
  s.world.settings.set(contactSettingKey(stored.customerKey), 'acct-customer-1');
  return { ...s, id: s.commitment.id };
}

/** A second delivered commitment in the same ledger (same customer, its own issue). */
async function secondCommitment(world: FakeWorld, title: string): Promise<string> {
  world.behaviour.resolvable.set('PLAT-13', { issueId: '10002', issueKey: 'PLAT-13' });
  const created = await createCommitment(world.deps, EDITOR, {
    customerName: 'Acme Health (demo)',
    title,
    dueDate: DUE,
    arr: 12_000_000,
    ownerAccountId: 'acct-owner-1',
    consequence: 'Termination right if more than 30 days late',
    sourceRef: 'MSA 9.1',
  });
  if (!created.ok) throw new Error(`fixture: ${created.error.message}`);
  const activated = await activateCommitment(
    world.deps,
    EDITOR,
    created.value.id,
    created.value.rowVersion,
  );
  if (!activated.ok) throw new Error(`fixture: ${activated.error.message}`);
  const linked = await linkIssue(world.deps, EDITOR, created.value.id, 'PLAT-13', 'PRIMARY');
  if (!linked.ok) throw new Error(`fixture: ${linked.error.message}`);
  return created.value.id;
}

const recompute = (w: FakeWorld, id: string) =>
  recomputeCommitment(w.deps, { commitmentId: id, trigger: 'jira', correlationId: 'c' });

const plus = (w: FakeWorld, ms: number): void => {
  const d = new Date(Date.parse(w.clock.nowValue) + ms).toISOString();
  w.clock.set(d.slice(0, 10), d.slice(11, 19));
};

const list = (w: FakeWorld) => [...w.acceptances.values()];
const rowOf = (w: FakeWorld, commitmentId: string) =>
  list(w).find((a) => a.commitmentId === commitmentId);

/** A request exactly as the adoption predicate wants it; tests then break one property at a time. */
const candidate = (
  w: FakeWorld,
  marker: string,
  over: Partial<RequestCandidate> = {},
): RequestCandidate => ({
  requestKey: 'ACC-70',
  requestId: '7000',
  summary: `Please confirm delivery: Scheduled PDF reports [KEPT-${marker}-C1]`,
  reporterAccountId: 'acct-customer-1',
  creatorIsApp: true,
  createdAt: w.clock.now(),
  ...over,
});
const only = (w: FakeWorld) => {
  const all = list(w);
  expect(all).toHaveLength(1);
  return all[0];
};
const count = (w: FakeWorld, type: string) => w.audit.filter((a) => a.type === type).length;
const afterJson = (w: FakeWorld, type: string) =>
  w.audit.filter((a) => a.type === type).map((a) => JSON.parse(a.afterJson ?? 'null') as unknown);

/** A worker that never returns once `dispatch` (or the preflight) hangs. It is abandoned, not awaited. */
async function crashingWorker(w: FakeWorld, id: string, arm: () => void): Promise<void> {
  arm();
  void recompute(w, id);
  await flush();
}

describe('N1: only the owner of the valid atomic claim dispatches (concurrency)', () => {
  it('C1: 8 parallel queue recomputes of a fresh delivery send exactly one create', async () => {
    const { world, id } = await delivered();
    const results = await Promise.all(Array.from({ length: 8 }, () => recompute(world, id)));
    expect(results.every((r) => r.ok)).toBe(true);
    expect(world.gatewayCalls).toHaveLength(1);
    expect(only(world)?.state).toBe('REQUESTED');
    expect(count(world, 'ACCEPTANCE_REQUESTED')).toBe(1);
  });

  it('C2: while the owner’s create is in flight the others finish without sending, then the owner records it', async () => {
    const { world, id } = await delivered();
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    world.behaviour.dispatch = () => ({ kind: 'HOLD', release: held });
    const all = Array.from({ length: 6 }, () => recompute(world, id));
    await flush();
    expect(world.gatewayCalls).toHaveLength(1);
    expect(only(world)?.state).toBe('REQUEST_DISPATCHED');
    release();
    const results = await Promise.all(all);
    expect(results.every((r) => r.ok)).toBe(true);
    expect(world.gatewayCalls).toHaveLength(1);
    expect(only(world)?.state).toBe('REQUESTED');
  });

  it('C3: five concurrent Editor re-evaluates raise one request', async () => {
    const { world, id } = await delivered();
    await Promise.all(
      Array.from({ length: 5 }, () => reevaluateCommitment(world.deps, EDITOR, id)),
    );
    expect(world.gatewayCalls).toHaveLength(1);
    expect(only(world)?.state).toBe('REQUESTED');
  });

  it('C4: the daily sweep racing an Editor re-evaluate raises one request, in either order', async () => {
    for (const sweepFirst of [true, false]) {
      const { world, id } = await delivered();
      const sweep = () => dailySweep(world.deps, 'corr');
      const editor = () => reevaluateCommitment(world.deps, EDITOR, id);
      await Promise.all(sweepFirst ? [sweep(), editor()] : [editor(), sweep()]);
      expect(world.gatewayCalls, String(sweepFirst)).toHaveLength(1);
      expect(only(world)?.state).toBe('REQUESTED');
    }
  });

  it('C5: the daily sweep racing the queue consumer raises one request, in either order', async () => {
    for (const sweepFirst of [true, false]) {
      const { world, id } = await delivered();
      const sweep = () => dailySweep(world.deps, 'corr');
      const queue = () => recompute(world, id);
      await Promise.all(sweepFirst ? [sweep(), queue()] : [queue(), sweep()]);
      expect(world.gatewayCalls, String(sweepFirst)).toHaveLength(1);
    }
  });

  it('C6: queue consumers, Editor re-evaluates and the sweep all at once raise one request', async () => {
    const { world, id } = await delivered();
    await Promise.all([
      recompute(world, id),
      recompute(world, id),
      reevaluateCommitment(world.deps, EDITOR, id),
      reevaluateCommitment(world.deps, EDITOR, id),
      dailySweep(world.deps, 'corr'),
      recompute(world, id),
      dailySweep(world.deps, 'corr'),
    ]);
    expect(world.gatewayCalls).toHaveLength(1);
    expect(only(world)?.state).toBe('REQUESTED');
    expect(count(world, 'ACCEPTANCE_REQUESTED')).toBe(1);
  });

  it('C7: 200 seeded interleavings with random worker deaths never send twice and never resend after a dispatch', async () => {
    for (let seed = 1; seed <= 200; seed += 1) {
      const { world, id } = await delivered();
      let x = seed;
      const rand = () => {
        x = (x * 1103515245 + 12345) % 2147483648;
        return x / 2147483648;
      };
      // Microtask hops only, so every schedule is a pure function of the seed.
      world.behaviour.jitter = async () => {
        const r = rand();
        if (r < 0.04) return new Promise<void>(() => undefined); // this worker dies here
        const turns = Math.floor(r * 4);
        for (let i = 0; i < turns; i += 1) await Promise.resolve();
      };
      const launch = (n: number): void => {
        for (let i = 0; i < n; i += 1) void recompute(world, id).catch(() => undefined);
      };
      launch(4);
      await settle();
      // Time passes and later workers arrive (some die as well): still at most one send.
      plus(world, DISPATCHED_LEASE_MS + 1_000);
      launch(2);
      await settle();
      plus(world, 20 * 60_000);
      world.behaviour.jitter = null;
      launch(2);
      await settle();
      expect(world.gatewayCalls.length, `seed ${String(seed)}`).toBeLessThanOrEqual(1);
      const claim = [...world.claims.values()][0];
      expect(claim?.attemptCount ?? 0, `seed ${String(seed)}`).toBeLessThanOrEqual(1);
      expect(world.jsmIssues.length, `seed ${String(seed)}`).toBeLessThanOrEqual(1);
    }
  });

  it('C8: a stalled owner that resumes after the reaper and a newer owner cannot send', async () => {
    const { world, id } = await delivered();
    let resume: () => void = () => undefined;
    world.behaviour.preflightHold = new Promise<void>((resolve) => {
      resume = resolve;
    });
    const stalled = recompute(world, id);
    await flush();
    expect(only(world)?.state).toBe('REQUESTING');
    plus(world, REQUESTING_LEASE_MS + 1_000);
    world.behaviour.preflightHold = null;
    const newer = await recompute(world, id);
    expect(newer.ok).toBe(true);
    expect(world.gatewayCalls).toHaveLength(1);
    resume();
    await stalled;
    expect(world.gatewayCalls).toHaveLength(1);
    expect(only(world)?.state).toBe('REQUESTED');
  });

  it('C9: two cycles of one commitment keep independent rows, claims and markers', async () => {
    const { world, id } = await gapped();
    world.behaviour.facts = () => onTrackFacts(world);
    setTime(world, '13:00:00');
    await gapRun(world, id);
    world.behaviour.facts = () => done(world, '2026-12-12T15:00:00.000Z');
    setTime(world, '15:30:00');
    await Promise.all(Array.from({ length: 5 }, () => gapRun(world, id)));
    expect(gapRows(world)).toHaveLength(2);
    expect(world.gatewayCalls).toHaveLength(2);
    expect(gapRows(world)[0]?.state).toBe('GAP_REPORTED');
    expect(gapRows(world)[1]?.state).toBe('REQUESTED');
    const markers = [...world.claims.values()].map((c) => c.requestMarker);
    expect(new Set(markers).size).toBe(2);
  });

  it('C10: delivery is never revoked while a request may exist', async () => {
    const arms: [string, (w: FakeWorld) => void][] = [
      [
        'REQUESTING',
        (w) => {
          w.behaviour.preflightHangs = true;
        },
      ],
      [
        'REQUEST_DISPATCHED',
        (w) => {
          w.behaviour.dispatch = () => ({ kind: 'HANG_BEFORE_SEND' });
        },
      ],
      [
        'REQUEST_OUTCOME_UNKNOWN',
        (w) => {
          w.behaviour.dispatch = () => ({ kind: 'UNKNOWN_NOT_CREATED' });
        },
      ],
      [
        'REQUEST_REFUSED',
        (w) => {
          w.behaviour.dispatch = () => ({ kind: 'REFUSE', status: 403 });
        },
      ],
    ];
    for (const [state, arm] of arms) {
      const { world, id } = await delivered();
      await crashingWorker(world, id, () => {
        arm(world);
      });
      expect(only(world)?.state).toBe(state);
      world.behaviour.preflightHangs = false;
      world.behaviour.facts = () => onTrackFacts(world); // Jira no longer shows Done
      const r = await recompute(world, id);
      expect(r.ok, state).toBe(true);
      expect(world.commitments.get(id)?.lifecycleState, state).toBe('DELIVERED_PENDING_ACCEPTANCE');
      expect(only(world)?.state, state).toBe(state);
    }
  });

  it('C10b: an un-requested delivery is still revoked when Jira no longer shows Done', async () => {
    const { world, id } = await delivered();
    world.behaviour.schemaReady = false; // nothing is claimed or sent
    await recompute(world, id);
    expect(only(world)?.state).toBe('PENDING_REQUEST');
    world.behaviour.facts = () => onTrackFacts(world);
    await recompute(world, id);
    expect(world.commitments.get(id)?.lifecycleState).toBe('ACTIVE');
  });

  it('C10c: an in-flight request is reconciled even when Jira no longer shows Done', async () => {
    const { world, id } = await delivered();
    world.behaviour.dispatch = () => ({ kind: 'CREATE_THEN_UNKNOWN' });
    await recompute(world, id);
    world.behaviour.facts = () => onTrackFacts(world);
    plus(world, 6 * 60_000);
    await recompute(world, id);
    expect(only(world)?.state).toBe('REQUESTED');
    expect(world.gatewayCalls).toHaveLength(1);
  });

  it('C11: a stale token changes nothing', async () => {
    const { world, id } = await delivered();
    await crashingWorker(world, id, () => {
      world.behaviour.dispatch = () => ({ kind: 'HANG_BEFORE_SEND' });
    });
    const row = only(world);
    const claim = [...world.claims.values()][0];
    expect(row?.state).toBe('REQUEST_DISPATCHED');
    const at = world.clock.now();
    const stale = '99999999-9999-4999-8999-999999999999';
    const a = world.deps.acceptances;
    const request = { requestKey: 'ACC-9', requestId: '1', reporterAccountId: 'acct-customer-1' };
    expect(await a.recordCreated({ id: row?.id ?? '', token: stale, request, at })).toBe(false);
    expect(await a.recordRefused({ id: row?.id ?? '', token: stale, code: 'X', at })).toBe(false);
    expect(await a.recordUnknown({ id: row?.id ?? '', token: stale, code: 'X', at })).toBe(false);
    expect(await a.fence({ id: row?.id ?? '', token: stale, at, leaseUntil: at })).toBeNull();
    expect(only(world)?.state).toBe('REQUEST_DISPATCHED');
    expect([...world.claims.values()][0]).toEqual(claim);
  });
});

describe('N9: crash scenarios', () => {
  it('R0: a worker that dies before it claims leaves nothing behind; another worker raises one request', async () => {
    const { world, id } = await delivered();
    let first = true;
    world.behaviour.jitter = () => {
      if (first) {
        first = false;
        return new Promise<void>(() => undefined); // dies before the claim lands
      }
      return Promise.resolve();
    };
    void recompute(world, id);
    await flush();
    expect(list(world).map((a) => a.state)).toEqual(['PENDING_REQUEST']);
    await recompute(world, id);
    expect(world.gatewayCalls).toHaveLength(1);
    expect(only(world)?.state).toBe('REQUESTED');
  });

  it('R1: a crash after the claim, before the fence: the reaper returns it and one request is raised', async () => {
    const { world, id } = await delivered();
    await crashingWorker(world, id, () => {
      world.behaviour.preflightHangs = true;
    });
    expect(only(world)?.state).toBe('REQUESTING');
    world.behaviour.preflightHangs = false;
    await recompute(world, id);
    expect(world.gatewayCalls).toHaveLength(0); // the lease still runs: nobody may take over yet
    plus(world, REQUESTING_LEASE_MS + 1_000);
    const r = await recompute(world, id);
    expect(r.ok).toBe(true);
    expect(world.gatewayCalls).toHaveLength(1);
    expect(only(world)?.state).toBe('REQUESTED');
  });

  it('R2: a crash after dispatch, before the POST left: nothing exists, nothing is sent again, an Editor decides', async () => {
    const { world, id } = await delivered();
    await crashingWorker(world, id, () => {
      world.behaviour.dispatch = () => ({ kind: 'HANG_BEFORE_SEND' });
    });
    world.behaviour.dispatch = () => ({ kind: 'CREATE' });
    expect(only(world)?.state).toBe('REQUEST_DISPATCHED');
    await recompute(world, id);
    expect(world.gatewayCalls).toHaveLength(1);
    plus(world, DISPATCHED_LEASE_MS + 1_000);
    await recompute(world, id);
    expect(only(world)?.state).toBe('REQUEST_OUTCOME_UNKNOWN');
    expect(world.lookupCalls).toHaveLength(1);
    plus(world, 6 * 60_000);
    await recompute(world, id);
    await dailySweep(world.deps, 'c');
    expect(world.gatewayCalls).toHaveLength(1);
    expect(only(world)?.state).toBe('REQUEST_OUTCOME_UNKNOWN');
    expect(count(world, 'ACCEPTANCE_OUTCOME_UNKNOWN')).toBe(1);
  });

  it('R3: JSM created the request and the worker died before it stored the key: lookup adopts it, no second POST', async () => {
    const { world, id } = await delivered();
    await crashingWorker(world, id, () => {
      world.behaviour.dispatch = () => ({ kind: 'CREATE_THEN_HANG' });
    });
    world.behaviour.dispatch = () => ({ kind: 'CREATE' });
    expect(world.jsmIssues).toHaveLength(1);
    expect(only(world)?.state).toBe('REQUEST_DISPATCHED');
    plus(world, DISPATCHED_LEASE_MS + 1_000);
    await recompute(world, id);
    const row = only(world);
    expect(row?.state).toBe('REQUESTED');
    expect(row?.jsmRequestKey).toBe(world.jsmIssues[0]?.key);
    expect(row?.customerAccountId).toBe('acct-customer-1');
    expect(world.gatewayCalls).toHaveLength(1);
    expect(afterJson(world, 'ACCEPTANCE_REQUESTED')).toMatchObject([
      { method: 'ADOPTED_BY_LOOKUP', attempt: 1 },
    ]);
  });

  it('R4: the request was created and recording the key failed (SQL error): it stays dispatched, then lookup adopts it', async () => {
    const { world, id } = await delivered();
    world.behaviour.recordCreatedFails = 1;
    const first = await recompute(world, id);
    expect(first.ok).toBe(false);
    expect(only(world)?.state).toBe('REQUEST_DISPATCHED');
    expect(world.jsmIssues).toHaveLength(1);
    await recompute(world, id);
    expect(world.gatewayCalls).toHaveLength(1);
    plus(world, DISPATCHED_LEASE_MS + 1_000);
    await recompute(world, id);
    expect(only(world)?.state).toBe('REQUESTED');
    expect(world.gatewayCalls).toHaveLength(1);
    expect(count(world, 'ACCEPTANCE_REQUESTED')).toBe(1);
  });

  it('R5: a timeout where JSM did create the request: unknown, then adopted by lookup; never resent', async () => {
    const { world, id } = await delivered();
    world.behaviour.dispatch = () => ({ kind: 'CREATE_THEN_UNKNOWN', code: 'HTTP_504' });
    const r = await recompute(world, id);
    expect(r.ok).toBe(true);
    expect(only(world)?.state).toBe('REQUEST_OUTCOME_UNKNOWN');
    expect(only(world)?.lastErrorCode).toBe('HTTP_504');
    expect(afterJson(world, 'ACCEPTANCE_OUTCOME_UNKNOWN')).toMatchObject([
      { reason: 'HTTP_504', attempt: 1 },
    ]);
    plus(world, 6 * 60_000);
    world.behaviour.dispatch = () => ({ kind: 'CREATE' });
    await recompute(world, id);
    expect(only(world)?.state).toBe('REQUESTED');
    expect(world.gatewayCalls).toHaveLength(1);
  });

  it('R5b: a 201 whose body held no key is just as unknown (it may exist)', async () => {
    const { world, id } = await delivered();
    world.behaviour.dispatch = () => ({ kind: 'CREATE_THEN_UNKNOWN', code: 'NO_KEY' });
    await recompute(world, id);
    expect(only(world)?.state).toBe('REQUEST_OUTCOME_UNKNOWN');
    plus(world, 6 * 60_000);
    await recompute(world, id);
    expect(only(world)?.state).toBe('REQUESTED');
    expect(world.gatewayCalls).toHaveLength(1);
  });

  it('R6: JQL indexing delay: stays unknown while the index is blind, adopts once it sees it, lookups throttled to one per 5 minutes', async () => {
    const { world, id } = await delivered();
    world.behaviour.dispatch = () => ({ kind: 'CREATE_THEN_UNKNOWN' });
    world.behaviour.lookupBlind = 2;
    await recompute(world, id);
    expect(only(world)?.state).toBe('REQUEST_OUTCOME_UNKNOWN');
    expect(world.lookupCalls).toHaveLength(0); // the sender never looks for its own just-created request
    await recompute(world, id); // the first lookup: blind
    await recompute(world, id);
    await recompute(world, id);
    expect(world.lookupCalls).toHaveLength(1); // throttled to one per five minutes
    plus(world, 5 * 60_000 + 1_000);
    await recompute(world, id); // blind again
    expect(world.lookupCalls).toHaveLength(2);
    expect(only(world)?.state).toBe('REQUEST_OUTCOME_UNKNOWN');
    plus(world, 5 * 60_000 + 1_000);
    await recompute(world, id); // the index has caught up
    expect(only(world)?.state).toBe('REQUESTED');
    expect(world.lookupCalls).toHaveLength(3);
    expect(world.gatewayCalls).toHaveLength(1);
  });

  it('R6b: near-miss candidates are never adopted (wrong reporter, not created by the app, wrong marker, wrong cycle, too old)', async () => {
    const { world, id } = await delivered();
    world.behaviour.dispatch = () => ({ kind: 'UNKNOWN_NOT_CREATED' });
    await recompute(world, id);
    const marker = [...world.claims.values()][0]?.requestMarker ?? '';
    const base = candidate(world, marker, { requestKey: 'ACC-77', requestId: '7700' });
    const nearMisses: RequestCandidate[] = [
      { ...base, reporterAccountId: 'acct-someone-else' },
      { ...base, creatorIsApp: false },
      { ...base, summary: base.summary.replace(marker, 'FFFFFFFFFFFF') },
      { ...base, summary: base.summary.replace('-C1]', '-C10]') },
      { ...base, summary: `KEPT-${marker}-C1 is in the middle [not the end]` },
      {
        ...base,
        createdAt: instant(new Date(Date.parse(base.createdAt ?? '') - 600_000).toISOString()),
      },
    ];
    for (const near of nearMisses) {
      world.behaviour.lookupExtra = [near];
      plus(world, 6 * 60_000);
      await recompute(world, id);
      expect(only(world)?.state).toBe('REQUEST_OUTCOME_UNKNOWN');
    }
    expect(world.gatewayCalls).toHaveLength(1);
    // The exact candidate is adopted.
    world.behaviour.lookupExtra = [base];
    plus(world, 6 * 60_000);
    await recompute(world, id);
    expect(only(world)).toMatchObject({ state: 'REQUESTED', jsmRequestKey: 'ACC-77' });
  });

  it('R6c: a request key already linked to another row is never adopted', async () => {
    const { world, id } = await delivered();
    const other = await secondCommitment(world, 'Another promise');
    await recompute(world, id);
    const linkedKey = rowOf(world, id)?.jsmRequestKey ?? '';
    expect(linkedKey).not.toBe('');
    world.behaviour.dispatch = () => ({ kind: 'UNKNOWN_NOT_CREATED' });
    await recompute(world, other);
    const marker = world.claims.get(rowOf(world, other)?.id ?? '')?.requestMarker ?? '';
    world.behaviour.lookupExtra = [candidate(world, marker, { requestKey: linkedKey })];
    plus(world, 6 * 60_000);
    await recompute(world, other);
    expect(rowOf(world, other)?.state).toBe('REQUEST_OUTCOME_UNKNOWN');
  });

  it('R6d: two requests carrying the marker stay unknown, flagged, and nothing is adopted', async () => {
    const { world, id } = await delivered();
    world.behaviour.dispatch = () => ({ kind: 'CREATE_THEN_UNKNOWN' });
    await recompute(world, id);
    const marker = [...world.claims.values()][0]?.requestMarker ?? '';
    world.behaviour.lookupExtra = [
      candidate(world, marker, { requestKey: 'ACC-88', requestId: '8800' }),
    ];
    plus(world, 6 * 60_000);
    await recompute(world, id);
    expect(only(world)?.state).toBe('REQUEST_OUTCOME_UNKNOWN');
    expect(afterJson(world, 'ACCEPTANCE_OUTCOME_UNKNOWN')).toMatchObject([
      { reason: 'HTTP_504' },
      { reason: 'MULTIPLE_MATCHES', requestKeys: expect.arrayContaining(['ACC-88']) as unknown },
    ]);
    plus(world, 6 * 60_000);
    await recompute(world, id);
    expect(count(world, 'ACCEPTANCE_OUTCOME_UNKNOWN')).toBe(2); // the flag is written once
    expect(world.gatewayCalls).toHaveLength(1);
  });

  it('R7: a lookup that fails never creates and never changes the row', async () => {
    const { world, id } = await delivered();
    world.behaviour.dispatch = () => ({ kind: 'CREATE_THEN_UNKNOWN' });
    world.behaviour.lookupFails = true;
    await recompute(world, id);
    plus(world, 6 * 60_000);
    const r = await recompute(world, id);
    expect(r.ok).toBe(true);
    expect(only(world)?.state).toBe('REQUEST_OUTCOME_UNKNOWN');
    expect(world.gatewayCalls).toHaveLength(1);
  });
});

describe('N2: nothing is sent again once a dispatch is recorded', () => {
  it('R8: refusal classes lead to REQUEST_REFUSED and no worker, sweep or redelivery sends again', async () => {
    for (const status of [400, 401, 403, 404, 422, 429]) {
      const { world, id } = await delivered();
      world.behaviour.dispatch = () => ({ kind: 'REFUSE', status });
      const r = await recompute(world, id);
      expect(r.ok, String(status)).toBe(true);
      expect(only(world)?.state, String(status)).toBe('REQUEST_REFUSED');
      expect(only(world)?.lastErrorCode).toBe(`HTTP_${String(status)}`);
      world.behaviour.dispatch = () => ({ kind: 'CREATE' });
      plus(world, 60 * 60_000);
      await recompute(world, id);
      await reevaluateCommitment(world.deps, EDITOR, id);
      await dailySweep(world.deps, 'c');
      expect(world.gatewayCalls, String(status)).toHaveLength(1);
      expect(only(world)?.state).toBe('REQUEST_REFUSED');
      const failed = afterJson(world, 'ACCEPTANCE_REQUEST_FAILED');
      expect(failed).toMatchObject([{ phase: 'POST_DISPATCH', code: `HTTP_${String(status)}` }]);
    }
  });

  it('R9: ambiguous results (409, 5xx, timeouts) lead to unknown and are never resent', async () => {
    for (const code of [
      'HTTP_409',
      'HTTP_500',
      'HTTP_502',
      'HTTP_503',
      'HTTP_504',
      'HTTP_408',
      'NETWORK',
    ]) {
      const { world, id } = await delivered();
      world.behaviour.dispatch = () => ({ kind: 'UNKNOWN_NOT_CREATED', code });
      await recompute(world, id);
      plus(world, 60 * 60_000);
      await recompute(world, id);
      await dailySweep(world.deps, 'c');
      expect(world.gatewayCalls, code).toHaveLength(1);
      expect(only(world)?.state, code).toBe('REQUEST_OUTCOME_UNKNOWN');
    }
  });

  it('R10: a gateway that throws is an unknown outcome, not a retryable failure', async () => {
    const { world, id } = await delivered();
    world.behaviour.gatewayFails = true;
    const r = await recompute(world, id);
    expect(r.ok).toBe(true);
    expect(only(world)?.state).toBe('REQUEST_OUTCOME_UNKNOWN');
    world.behaviour.gatewayFails = false;
    plus(world, 60 * 60_000);
    await recompute(world, id);
    expect(world.gatewayCalls).toHaveLength(1);
  });

  it('R10b: a gateway call that throws is just as unknown', async () => {
    const { world, id } = await delivered();
    (world.deps.acceptanceGateway as { dispatch: unknown }).dispatch = () =>
      Promise.reject(new Error('socket hang up'));
    const r = await recompute(world, id);
    expect(r.ok).toBe(true);
    expect(only(world)?.state).toBe('REQUEST_OUTCOME_UNKNOWN');
    expect(only(world)?.lastErrorCode).toBe('GATEWAY_ERROR');
  });

  it('R11: an incomplete JSM setup (no call was made) is retried on the next recompute once fixed', async () => {
    const { world, id } = await delivered();
    world.behaviour.preflightMissing = 'CUSTOMER_CONTACT';
    const first = await recompute(world, id);
    expect(first.ok).toBe(false);
    expect(only(world)).toMatchObject({
      state: 'REQUEST_FAILED',
      lastErrorCode: 'NOT_CONFIGURED_CUSTOMER_CONTACT',
    });
    expect(world.gatewayCalls).toHaveLength(0);
    expect(afterJson(world, 'ACCEPTANCE_REQUEST_FAILED')).toMatchObject([
      { phase: 'PRE_DISPATCH', code: 'NOT_CONFIGURED_CUSTOMER_CONTACT' },
    ]);
    world.behaviour.preflightMissing = null;
    const again = await recompute(world, id);
    expect(again.ok).toBe(true);
    expect(world.gatewayCalls).toHaveLength(1);
    expect(only(world)?.state).toBe('REQUESTED');
  });

  it('R12: the attempt is counted at the fence, not at the claim', async () => {
    const { world, id } = await delivered();
    world.behaviour.preflightMissing = 'SERVICE_DESK';
    await recompute(world, id);
    await recompute(world, id);
    expect([...world.claims.values()][0]?.attemptCount).toBe(0);
    world.behaviour.preflightMissing = null;
    await recompute(world, id);
    expect([...world.claims.values()][0]?.attemptCount).toBe(1);
  });
});

describe('D8: the marker', () => {
  it('draws a fresh 12-hex marker per claim and writes it as the final token of the request', async () => {
    const { world, id } = await delivered();
    await recompute(world, id);
    const claim = [...world.claims.values()][0];
    expect(claim?.requestMarker).toMatch(/^[0-9A-F]{12}$/);
    expect(world.gatewayCalls[0]?.marker).toBe(claim?.requestMarker);
    expect(world.jsmIssues[0]?.summary.endsWith(` [KEPT-${claim?.requestMarker ?? ''}-C1]`)).toBe(
      true,
    );
  });

  it('redraws when the unique index refuses a marker another row holds (collision)', async () => {
    const a = await delivered();
    await recompute(a.world, a.id);
    const taken = [...a.world.claims.values()][0]?.requestMarker ?? '';
    // A second commitment in the same ledger: the first draws collide, the next one is free.
    const { world } = a;
    const second = await secondCommitment(world, 'Second promise');
    world.behaviour.markerQueue = [taken, taken, 'CCCCCCCCCCCC'];
    await recompute(world, second);
    const markers = [...world.claims.values()].map((c) => c.requestMarker);
    expect(new Set(markers).size).toBe(2);
    expect(markers).toContain('CCCCCCCCCCCC');
    expect(world.gatewayCalls).toHaveLength(2);
  });

  it('gives up without sending when every draw collides', async () => {
    const a = await delivered();
    await recompute(a.world, a.id);
    const taken = [...a.world.claims.values()][0]?.requestMarker ?? '';
    const { world } = a;
    const third = await secondCommitment(world, 'Third promise');
    world.behaviour.markerQueue = Array.from({ length: 10 }, () => taken);
    const r = await recompute(world, third);
    expect(r.ok).toBe(false);
    expect(world.gatewayCalls).toHaveLength(1);
    expect(rowOf(world, third)?.state).toBe('PENDING_REQUEST');
  });
});

describe('v018 is mandatory: the dispatch path is unavailable until the schema is ready', () => {
  it('claims and sends nothing while the schema is not ready, and the evaluation still completes', async () => {
    const { world, id } = await delivered();
    world.behaviour.schemaReady = false;
    const r = await recompute(world, id);
    expect(r.ok).toBe(true);
    expect(world.gatewayCalls).toHaveLength(0);
    expect(only(world)?.state).toBe('PENDING_REQUEST');
    expect(world.claims.size).toBe(0);
    expect(world.logs.some((l) => l.event === 'acceptance.dispatch_unavailable')).toBe(true);
    world.behaviour.schemaReady = true;
    await recompute(world, id);
    expect(world.gatewayCalls).toHaveLength(1);
    expect(only(world)?.state).toBe('REQUESTED');
  });

  it('a claim statement that fails (for example a column that is not there yet) sends nothing', async () => {
    const { world, id } = await delivered();
    const original = world.deps.acceptances.claim.bind(world.deps.acceptances);
    (world.deps.acceptances as { claim: unknown }).claim = () =>
      Promise.reject(new Error('Unknown column'));
    const r = await recompute(world, id);
    expect(r.ok).toBe(false);
    expect(world.gatewayCalls).toHaveLength(0);
    (world.deps.acceptances as { claim: unknown }).claim = original;
    await recompute(world, id);
    expect(world.gatewayCalls).toHaveLength(1);
  });
});

describe('N6: the J2 gap hold is never bypassed', () => {
  it('a held cycle is never claimed, reaped or reconciled, however many workers and sweeps run', async () => {
    const { world, id } = await gapped();
    expect(gapRows(world)[1]?.state).toBe('AWAITING_REDELIVERY');
    await Promise.all([
      ...Array.from({ length: 5 }, () => recompute(world, id)),
      reevaluateCommitment(world.deps, EDITOR, id),
      dailySweep(world.deps, 'c'),
    ]);
    plus(world, 60 * 60_000);
    await dailySweep(world.deps, 'c');
    expect(gapRows(world)[1]?.state).toBe('AWAITING_REDELIVERY');
    expect(world.gatewayCalls).toHaveLength(1); // only cycle 1’s request
    expect(world.claims.has(gapRows(world)[1]?.id ?? '')).toBe(false);
  });

  it('after genuine redelivery, concurrent workers release the hold once and raise exactly one cycle-2 request', async () => {
    const { world, id } = await gapped();
    const cycle1 = { ...gapRows(world)[0] };
    world.behaviour.facts = () => onTrackFacts(world);
    setTime(world, '13:00:00');
    await gapRun(world, id);
    world.behaviour.facts = () => done(world, '2026-12-12T15:00:00.000Z');
    setTime(world, '15:30:00');
    await Promise.all(Array.from({ length: 6 }, () => gapRun(world, id)));
    expect(world.gatewayCalls).toHaveLength(2);
    expect(gapRows(world)[0]).toEqual(cycle1);
    expect(gapRows(world)[1]?.state).toBe('REQUESTED');
    expect(count(world, 'GAP_HOLD_RELEASED')).toBe(1);
  });

  it('an in-flight cycle-2 request does not break the hold history', async () => {
    const { world, id } = await gapped();
    world.behaviour.dispatch = () => ({ kind: 'UNKNOWN_NOT_CREATED' });
    world.behaviour.facts = () => onTrackFacts(world);
    setTime(world, '13:00:00');
    await gapRun(world, id);
    world.behaviour.facts = () => done(world, '2026-12-12T15:00:00.000Z');
    setTime(world, '15:30:00');
    await gapRun(world, id);
    expect(gapRows(world)[1]?.state).toBe('REQUEST_OUTCOME_UNKNOWN');
    expect(gapRows(world)[0]?.state).toBe('GAP_REPORTED');
    expect(count(world, 'GAP_HOLD_RELEASED')).toBe(1);
  });
});

describe('ensureAcceptanceRequested contract', () => {
  it('returns the existing row, never sends, when a live owner holds the claim', async () => {
    const { world, id } = await delivered();
    await crashingWorker(world, id, () => {
      world.behaviour.dispatch = () => ({ kind: 'HANG_BEFORE_SEND' });
    });
    const commitment = world.commitments.get(id);
    if (commitment === undefined) throw new Error('fixture');
    const r = await ensureAcceptanceRequested(world.deps, commitment, null, 'c');
    expect(r.ok && r.value.state).toBe('REQUEST_DISPATCHED');
    expect(world.gatewayCalls).toHaveLength(1);
  });

  it('writes deterministic audit ids so a replay writes each event once', async () => {
    const { world, id } = await delivered();
    await recompute(world, id);
    const event = world.audit.find((a) => a.type === 'ACCEPTANCE_REQUESTED');
    // One event per commitment, delivery cycle and attempt: a replay or an adopter writes the same id.
    expect(event?.id).toBe(auditIds.requested(id, 1, 1));
    expect(event?.id).toBe(deterministicUuid(`acceptance-requested:${id}:1:1`));
  });
});
