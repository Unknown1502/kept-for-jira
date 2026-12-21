/**
 * ADR 0023 on the real SQL (SQLite harness): every claim-path statement is ONE conditional UPDATE,
 * only the token holder can fence, and no statement can touch a J2 `AWAITING_REDELIVERY` row (I4).
 */
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import type { Acceptance, AcceptanceState } from '../../../../src/application/ports';
import { DispatchTicket } from '../../../../src/application/dispatch-ticket';
import { deterministicUuid } from '../../../../src/domain/shared/ids';
import { SqlAcceptanceRepository } from '../../../../src/infrastructure/forge-sql/ledger-repositories';
import { instant } from '../../../helpers/builders';
import { createSqliteHarness } from '../../../helpers/sqlite-executor';

const COMMITMENT = deterministicUuid('commitment-1');
const ID = deterministicUuid('acc-1');
const T1 = '11111111-1111-4111-8111-111111111111';
const T2 = '22222222-2222-4222-8222-222222222222';
const M1 = 'AAAAAAAAAAAA';
const M2 = 'BBBBBBBBBBBB';
const NOW = instant('2026-12-19T10:00:00.000Z');
const LATER = instant('2026-12-19T10:01:30.000Z');
const FAR = instant('2026-12-19T10:05:30.000Z');
const AFTER_LEASE = instant('2026-12-19T10:02:00.000Z');

function row(over: Partial<Acceptance> = {}): Acceptance {
  return {
    id: ID,
    commitmentId: COMMITMENT,
    deliveryCycle: 1,
    jsmRequestKey: null,
    jsmRequestId: null,
    customerAccountId: null,
    state: 'PENDING_REQUEST',
    decidedBy: null,
    decidedAt: null,
    note: null,
    lastErrorCode: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
  };
}

async function setup(state: AcceptanceState = 'PENDING_REQUEST') {
  const h = createSqliteHarness();
  const repo = new SqlAcceptanceRepository(h.executor);
  await repo.createIfAbsent(row({ state }));
  const stored = () => h.raw('SELECT * FROM acceptance WHERE id = ?', [ID])[0] ?? {};
  return { h, repo, stored };
}

const claim = (repo: SqlAcceptanceRepository, token = T1, marker = M1, id = ID) =>
  repo.claim({ id, token, marker, at: NOW, leaseUntil: LATER });

describe('claim (statement 1): one winner, one marker per attempt', () => {
  it('moves PENDING_REQUEST to REQUESTING with the token, the marker and a lease; a second caller loses', async () => {
    const { repo, stored } = await setup();
    expect(await claim(repo)).toBe('CLAIMED');
    expect(stored()).toMatchObject({
      state: 'REQUESTING',
      claim_token: T1,
      request_marker: M1,
      attempt_count: 0,
    });
    expect(await claim(repo, T2, M2)).toBe('LOST');
    expect(stored()).toMatchObject({ claim_token: T1, request_marker: M1 });
  });

  it('also claims a pre-dispatch REQUEST_FAILED row', async () => {
    const { repo, stored } = await setup('REQUEST_FAILED');
    expect(await claim(repo)).toBe('CLAIMED');
    expect(stored()).toMatchObject({ state: 'REQUESTING', claim_token: T1 });
  });

  it('never claims a row that was dispatched, is unknown, refused, requested, decided or held (I3, I4)', async () => {
    for (const state of [
      'REQUESTING',
      'REQUEST_DISPATCHED',
      'REQUEST_OUTCOME_UNKNOWN',
      'REQUEST_REFUSED',
      'REQUESTED',
      'CONFIRMED',
      'GAP_REPORTED',
      'AWAITING_REDELIVERY',
    ] as const) {
      const { repo, stored } = await setup(state);
      expect(await claim(repo), state).toBe('LOST');
      expect(stored(), state).toMatchObject({ state, claim_token: null, request_marker: null });
    }
  });

  it('reports a taken marker (the unique index) so the caller draws another; the row is unchanged', async () => {
    const { h, repo, stored } = await setup();
    const other = deterministicUuid('acc-2');
    await repo.createIfAbsent(row({ id: other, deliveryCycle: 2 }));
    expect(await claim(repo, T1, M1, other)).toBe('CLAIMED');
    expect(await claim(repo, T2, M1)).toBe('MARKER_TAKEN');
    expect(stored()).toMatchObject({ state: 'PENDING_REQUEST', request_marker: null });
    expect(await claim(repo, T2, M2)).toBe('CLAIMED');
    expect(
      h.raw('SELECT COUNT(*) AS n FROM acceptance WHERE request_marker IS NOT NULL')[0],
    ).toEqual({ n: 2 });
  });
});

describe('fence (statement 2): only the token holder with a live lease may dispatch', () => {
  it('returns a ticket, counts the attempt at the fence and extends the lease', async () => {
    const { repo, stored } = await setup();
    await claim(repo);
    expect(stored()).toMatchObject({ attempt_count: 0 });
    const ticket = await repo.fence({ id: ID, token: T1, at: NOW, leaseUntil: FAR });
    expect(ticket).toBeInstanceOf(DispatchTicket);
    expect(ticket).toMatchObject({ acceptanceId: ID, claimToken: T1, marker: M1, attempt: 1 });
    expect(stored()).toMatchObject({ state: 'REQUEST_DISPATCHED', attempt_count: 1 });
  });

  it('refuses a wrong token, an expired lease and a second fence', async () => {
    const { repo, stored } = await setup();
    await claim(repo);
    expect(await repo.fence({ id: ID, token: T2, at: NOW, leaseUntil: FAR })).toBeNull();
    expect(await repo.fence({ id: ID, token: T1, at: AFTER_LEASE, leaseUntil: FAR })).toBeNull();
    expect(stored()).toMatchObject({ state: 'REQUESTING', attempt_count: 0 });
    expect(await repo.fence({ id: ID, token: T1, at: NOW, leaseUntil: FAR })).not.toBeNull();
    expect(await repo.fence({ id: ID, token: T1, at: NOW, leaseUntil: FAR })).toBeNull();
    expect(stored()).toMatchObject({ attempt_count: 1 });
  });

  it('counts a second attempt only after an Editor sent the row back (never automatically)', async () => {
    const { repo, stored } = await setup();
    await claim(repo);
    await repo.fence({ id: ID, token: T1, at: NOW, leaseUntil: FAR });
    await repo.recordUnknown({ id: ID, token: T1, code: 'TIMEOUT', at: NOW });
    expect(await claim(repo, T2, M2)).toBe('LOST');
    expect(await repo.raiseNew({ id: ID, markerRead: M1, at: NOW })).toBe(true);
    expect(await claim(repo, T2, M2)).toBe('CLAIMED');
    const ticket = await repo.fence({ id: ID, token: T2, at: NOW, leaseUntil: FAR });
    expect(ticket).toMatchObject({ attempt: 2, marker: M2 });
    expect(stored()).toMatchObject({ attempt_count: 2, request_marker: M2 });
  });
});

describe('results: written only by the token, only from the right state', () => {
  const request = { requestKey: 'SUP-7', requestId: '9007', reporterAccountId: 'acct-customer-1' };

  async function dispatched() {
    const ctx = await setup();
    await claim(ctx.repo);
    await ctx.repo.fence({ id: ID, token: T1, at: NOW, leaseUntil: FAR });
    return ctx;
  }

  it('recordCreated links the key and clears the token, keeping the marker', async () => {
    const { repo, stored } = await dispatched();
    expect(await repo.recordCreated({ id: ID, token: T2, request, at: NOW })).toBe(false);
    expect(await repo.recordCreated({ id: ID, token: T1, request, at: NOW })).toBe(true);
    expect(stored()).toMatchObject({
      state: 'REQUESTED',
      jsm_request_key: 'SUP-7',
      customer_account_id: 'acct-customer-1',
      claim_token: null,
      claim_expires_at: null,
      request_marker: M1,
    });
    expect(await repo.recordCreated({ id: ID, token: T1, request, at: NOW })).toBe(false);
  });

  it('a slow legitimate owner can still record after the reaper made the row unknown', async () => {
    const { repo, stored } = await dispatched();
    expect(await repo.expireDispatched({ id: ID, tokenRead: T1, at: AFTER_LEASE })).toBe(false);
    const later = instant('2026-12-19T10:06:00.000Z');
    expect(await repo.expireDispatched({ id: ID, tokenRead: T1, at: later })).toBe(true);
    expect(stored()).toMatchObject({
      state: 'REQUEST_OUTCOME_UNKNOWN',
      last_error_code: 'LEASE_EXPIRED',
      claim_token: T1,
      claim_expires_at: null,
    });
    expect(await repo.recordCreated({ id: ID, token: T1, request, at: later })).toBe(true);
    expect(stored()).toMatchObject({ state: 'REQUESTED' });
  });

  it('a late result after an Editor raised a new request is refused (the token was cleared)', async () => {
    const { repo, stored } = await dispatched();
    await repo.recordUnknown({ id: ID, token: T1, code: 'TIMEOUT', at: NOW });
    await repo.raiseNew({ id: ID, markerRead: M1, at: NOW });
    expect(await repo.recordCreated({ id: ID, token: T1, request, at: NOW })).toBe(false);
    expect(stored()).toMatchObject({ state: 'PENDING_REQUEST', jsm_request_key: null });
  });

  it('refused and unknown are written from REQUEST_DISPATCHED by the token only', async () => {
    const a = await dispatched();
    expect(await a.repo.recordRefused({ id: ID, token: T2, code: 'HTTP_403', at: NOW })).toBe(
      false,
    );
    expect(await a.repo.recordRefused({ id: ID, token: T1, code: 'HTTP_403', at: NOW })).toBe(true);
    expect(a.stored()).toMatchObject({
      state: 'REQUEST_REFUSED',
      last_error_code: 'HTTP_403',
      claim_token: null,
      claim_expires_at: null,
    });
    const b = await dispatched();
    expect(await b.repo.recordUnknown({ id: ID, token: T2, code: 'TIMEOUT', at: NOW })).toBe(false);
    expect(await b.repo.recordUnknown({ id: ID, token: T1, code: 'TIMEOUT', at: NOW })).toBe(true);
    expect(b.stored()).toMatchObject({ state: 'REQUEST_OUTCOME_UNKNOWN', claim_token: T1 });
  });

  it('a preflight failure leaves REQUESTING only; a dispatched row cannot be marked "not sent"', async () => {
    const a = await setup();
    await claim(a.repo);
    expect(
      await a.repo.recordPreflightFailed({ id: ID, token: T1, code: 'NOT_CONFIGURED_X', at: NOW }),
    ).toBe(true);
    expect(a.stored()).toMatchObject({ state: 'REQUEST_FAILED', claim_token: null });
    const b = await dispatched();
    expect(
      await b.repo.recordPreflightFailed({ id: ID, token: T1, code: 'NOT_CONFIGURED_X', at: NOW }),
    ).toBe(false);
    expect(b.stored()).toMatchObject({ state: 'REQUEST_DISPATCHED' });
  });
});

describe('reaper, Editor transitions and the reconcile gate', () => {
  it('returns an expired REQUESTING to PENDING_REQUEST; a live lease or a newer token is untouched', async () => {
    const { repo, stored } = await setup();
    await claim(repo);
    expect(await repo.expireRequesting({ id: ID, tokenRead: T1, at: NOW })).toBe(false);
    expect(await repo.expireRequesting({ id: ID, tokenRead: T2, at: AFTER_LEASE })).toBe(false);
    expect(await repo.expireRequesting({ id: ID, tokenRead: T1, at: AFTER_LEASE })).toBe(true);
    expect(stored()).toMatchObject({ state: 'PENDING_REQUEST', claim_token: null });
  });

  it('the reaper and the fence have disjoint predicates at the lease boundary', async () => {
    const { repo } = await setup();
    await claim(repo);
    const fenced = await repo.fence({ id: ID, token: T1, at: AFTER_LEASE, leaseUntil: FAR });
    const reaped = await repo.expireRequesting({ id: ID, tokenRead: T1, at: AFTER_LEASE });
    expect([fenced !== null, reaped].filter(Boolean)).toHaveLength(1);
  });

  it('raiseNew works from UNKNOWN only; retryRefused from REFUSED only', async () => {
    for (const state of [
      'PENDING_REQUEST',
      'REQUESTING',
      'REQUEST_DISPATCHED',
      'REQUESTED',
      'REQUEST_FAILED',
      'AWAITING_REDELIVERY',
    ] as const) {
      const { repo, stored } = await setup(state);
      expect(await repo.raiseNew({ id: ID, markerRead: M1, at: NOW }), state).toBe(false);
      expect(await repo.retryRefused({ id: ID, markerRead: M1, at: NOW }), state).toBe(false);
      expect(stored(), state).toMatchObject({ state });
    }
    const dispatched = async () => {
      const ctx = await setup();
      await claim(ctx.repo);
      await ctx.repo.fence({ id: ID, token: T1, at: NOW, leaseUntil: FAR });
      return ctx;
    };
    const u = await dispatched();
    await u.repo.recordUnknown({ id: ID, token: T1, code: 'TIMEOUT', at: NOW });
    expect(await u.repo.retryRefused({ id: ID, markerRead: M1, at: NOW })).toBe(false);
    expect(await u.repo.raiseNew({ id: ID, markerRead: M1, at: NOW })).toBe(true);
    expect(u.stored()).toMatchObject({ state: 'PENDING_REQUEST', claim_token: null });
    const r = await dispatched();
    await r.repo.recordRefused({ id: ID, token: T1, code: 'HTTP_403', at: NOW });
    expect(await r.repo.raiseNew({ id: ID, markerRead: M1, at: NOW })).toBe(false);
    expect(await r.repo.retryRefused({ id: ID, markerRead: M1, at: NOW })).toBe(true);
    expect(r.stored()).toMatchObject({ state: 'PENDING_REQUEST' });
  });

  it('a decision made on one attempt cannot apply to the next (the marker must be the one the Editor saw)', async () => {
    const { repo, stored } = await setup();
    await claim(repo);
    await repo.fence({ id: ID, token: T1, at: NOW, leaseUntil: FAR });
    await repo.recordUnknown({ id: ID, token: T1, code: 'TIMEOUT', at: NOW });
    expect(await repo.raiseNew({ id: ID, markerRead: M2, at: NOW })).toBe(false);
    expect(stored()).toMatchObject({ state: 'REQUEST_OUTCOME_UNKNOWN', request_marker: M1 });
    expect(await repo.raiseNew({ id: ID, markerRead: M1, at: NOW })).toBe(true);
    // The second attempt becomes unknown too; the first decision, replayed late, changes nothing.
    await claim(repo, T2, M2);
    await repo.fence({ id: ID, token: T2, at: NOW, leaseUntil: FAR });
    await repo.recordUnknown({ id: ID, token: T2, code: 'TIMEOUT', at: NOW });
    expect(await repo.raiseNew({ id: ID, markerRead: M1, at: NOW })).toBe(false);
    expect(stored()).toMatchObject({ state: 'REQUEST_OUTCOME_UNKNOWN', request_marker: M2 });
  });

  it('the reconcile gate lets exactly one worker run the lookup per throttle window', async () => {
    const { repo } = await setup('REQUEST_OUTCOME_UNKNOWN');
    const gate = (at: ReturnType<typeof instant>) =>
      repo.takeReconcileGate({ id: ID, at, until: FAR });
    const results = await Promise.all([gate(NOW), gate(NOW), gate(NOW)]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await gate(LATER)).toBe(false);
    expect(await gate(instant('2026-12-19T10:06:00.000Z'))).toBe(true);
    for (const state of ['PENDING_REQUEST', 'REQUEST_DISPATCHED', 'AWAITING_REDELIVERY'] as const) {
      const other = await setup(state);
      expect(await other.repo.takeReconcileGate({ id: ID, at: NOW, until: FAR }), state).toBe(
        false,
      );
    }
  });

  it('lists reconcilable rows: expired leases and due unknowns, never a held cycle or a live lease', async () => {
    const h = createSqliteHarness();
    const repo = new SqlAcceptanceRepository(h.executor);
    const make = async (n: number, state: AcceptanceState) => {
      const id = deterministicUuid(`list-${String(n)}`);
      await repo.createIfAbsent(row({ id, deliveryCycle: n, state }));
      return id;
    };
    const held = await make(1, 'AWAITING_REDELIVERY');
    const unknown = await make(2, 'REQUEST_OUTCOME_UNKNOWN');
    const live = await make(3, 'PENDING_REQUEST');
    await claim(repo, T1, M1, live);
    const expired = await make(4, 'PENDING_REQUEST');
    await claim(repo, T2, M2, expired);
    const ids = (await repo.listReconcilable(AFTER_LEASE, 25)).map((a) => a.id);
    expect(ids).toContain(unknown);
    expect(ids).toContain(expired);
    expect(ids).not.toContain(held);
    expect(await repo.listReconcilable(NOW, 25)).toHaveLength(1);
    expect((await repo.listReconcilable(AFTER_LEASE, 1)).length).toBe(1);
  });
});

describe('the gap hold is never touched by the claim path (N6, I4)', () => {
  it('every claim-path method changes nothing on an AWAITING_REDELIVERY row', async () => {
    const { repo, stored } = await setup('AWAITING_REDELIVERY');
    const before = stored();
    const request = { requestKey: 'SUP-7', requestId: '9007', reporterAccountId: 'acct-1' };
    const outcomes = [
      await claim(repo),
      await repo.fence({ id: ID, token: T1, at: NOW, leaseUntil: FAR }),
      await repo.recordCreated({ id: ID, token: T1, request, at: NOW }),
      await repo.recordPreflightFailed({ id: ID, token: T1, code: 'X', at: NOW }),
      await repo.recordRefused({ id: ID, token: T1, code: 'X', at: NOW }),
      await repo.recordUnknown({ id: ID, token: T1, code: 'X', at: NOW }),
      await repo.expireDispatched({ id: ID, tokenRead: T1, at: AFTER_LEASE }),
      await repo.expireRequesting({ id: ID, tokenRead: T1, at: AFTER_LEASE }),
      await repo.raiseNew({ id: ID, markerRead: M1, at: NOW }),
      await repo.retryRefused({ id: ID, markerRead: M1, at: NOW }),
      await repo.takeReconcileGate({ id: ID, at: NOW, until: FAR }),
    ];
    expect(outcomes).toEqual(['LOST', null, ...Array<boolean>(9).fill(false)]);
    expect(stored()).toEqual(before);
  });

  it('no SQL of the acceptance repository names the held state (only the ADR 0022 release, through update(), can)', () => {
    const source = readFileSync('src/infrastructure/forge-sql/ledger-repositories.ts', 'utf8');
    const start = source.indexOf('export class SqlAcceptanceRepository');
    const end = source.indexOf('// Settings', start);
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    const klass = source.slice(start, end);
    expect(klass).not.toMatch(/AWAITING_REDELIVERY/);
    // and every statement that writes names the states it may change
    const updates = klass.match(/UPDATE acceptance[\s\S]*?(?=`,|`\))/g) ?? [];
    expect(updates.length).toBeGreaterThanOrEqual(11);
    for (const u of updates) expect(u).toMatch(/\bWHERE\b[\s\S]*\bstate\b/);
  });
});
