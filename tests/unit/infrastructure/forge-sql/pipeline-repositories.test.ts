import { describe, expect, it } from 'vitest';

import {
  SqlEventInbox,
  SqlNotificationLedger,
  SqlPropertySyncQueue,
} from '../../../../src/infrastructure/forge-sql/ledger-repositories';
import { dateOnly, instant } from '../../../helpers/builders';
import { createSqliteHarness } from '../../../helpers/sqlite-executor';

const FP = 'a'.repeat(64);
const event = (over: Partial<Parameters<SqlEventInbox['register']>[0]> = {}) => ({
  fingerprint: FP,
  eventType: 'avi:jira:updated:issue',
  eventAt: instant('2026-12-12T12:00:00.000Z'),
  receivedAt: instant('2026-12-12T12:01:30.000Z'),
  payload: '{"v":1}',
  ...over,
});

describe('event inbox (SQL)', () => {
  it('register is idempotent on the fingerprint: first NEW, then EXISTS, one row', async () => {
    const h = createSqliteHarness();
    const inbox = new SqlEventInbox(h.executor);
    const results = await Promise.all([
      inbox.register(event()),
      inbox.register(event()),
      inbox.register(event()),
    ]);
    expect(results.filter((r) => r === 'NEW')).toHaveLength(1);
    expect(h.raw('SELECT COUNT(*) AS n FROM event_inbox')[0]).toEqual({ n: 1 });
    expect(await inbox.get(FP)).toMatchObject({
      state: 'PENDING',
      attempts: 0,
      eventType: 'avi:jira:updated:issue',
    });
    expect(await inbox.get('b'.repeat(64))).toBeNull();
  });

  it('walks PENDING -> QUEUED -> PROCESSING -> COMPLETED and keeps the timestamps', async () => {
    const inbox = new SqlEventInbox(createSqliteHarness().executor);
    await inbox.register(event());
    await inbox.markQueued(FP, instant('2026-12-12T12:01:31.000Z'));
    expect(await inbox.claimProcessing(FP, instant('2026-12-12T12:02:00.000Z'), 900)).toBe(true);
    await inbox.markCompleted(FP, instant('2026-12-12T12:02:05.000Z'), '{"workerMs":5000}');
    expect(await inbox.get(FP)).toMatchObject({
      state: 'COMPLETED',
      attempts: 1,
      queuedAt: '2026-12-12T12:01:31.000Z',
      startedAt: '2026-12-12T12:02:00.000Z',
      eventAt: '2026-12-12T12:00:00.000Z',
    });
  });

  it('exactly one concurrent worker claims processing; a stale lease can be taken over', async () => {
    const inbox = new SqlEventInbox(createSqliteHarness().executor);
    await inbox.register(event());
    const at = instant('2026-12-12T12:02:00.000Z');
    const claims = await Promise.all([
      inbox.claimProcessing(FP, at, 900),
      inbox.claimProcessing(FP, at, 900),
      inbox.claimProcessing(FP, at, 900),
    ]);
    expect(claims.filter(Boolean)).toHaveLength(1);
    expect(await inbox.claimProcessing(FP, instant('2026-12-12T12:05:00.000Z'), 900)).toBe(false); // lease alive
    expect(await inbox.claimProcessing(FP, instant('2026-12-12T12:20:00.000Z'), 900)).toBe(true); // lease expired
    expect((await inbox.get(FP))?.attempts).toBe(2);
  });

  it('a finished event can never be claimed or moved backwards', async () => {
    const inbox = new SqlEventInbox(createSqliteHarness().executor);
    await inbox.register(event());
    await inbox.claimProcessing(FP, instant('2026-12-12T12:02:00.000Z'), 900);
    await inbox.markCompleted(FP, instant('2026-12-12T12:03:00.000Z'), '{}');
    expect(await inbox.claimProcessing(FP, instant('2026-12-12T13:00:00.000Z'), 900)).toBe(false);
    await inbox.markQueued(FP, instant('2026-12-12T13:00:00.000Z'));
    await inbox.markRetry(FP, instant('2026-12-12T13:00:00.000Z'), 'X');
    await inbox.markFailed(FP, instant('2026-12-12T13:00:00.000Z'), 'X');
    expect((await inbox.get(FP))?.state).toBe('COMPLETED');
  });

  it('records retry and permanent failure with the error code only', async () => {
    const inbox = new SqlEventInbox(createSqliteHarness().executor);
    await inbox.register(event());
    await inbox.markRetry(FP, instant('2026-12-12T12:03:00.000Z'), 'PARENT_RATE_LIMITED');
    expect(await inbox.get(FP)).toMatchObject({
      state: 'RETRY_PENDING',
      lastError: 'PARENT_RATE_LIMITED',
    });
    await inbox.markFailed(FP, instant('2026-12-12T12:04:00.000Z'), 'x'.repeat(200));
    expect((await inbox.get(FP))?.lastError).toHaveLength(64);
  });

  it('lists only stalled unfinished rows, oldest first, and purges only old finished ones', async () => {
    const h = createSqliteHarness();
    const inbox = new SqlEventInbox(h.executor);
    for (const [i, state] of ['PENDING', 'QUEUED', 'COMPLETED', 'FAILED_PERMANENT'].entries()) {
      const fp = String(i).repeat(64);
      await inbox.register(
        event({ fingerprint: fp, receivedAt: instant(`2026-12-0${String(i + 1)}T00:00:00.000Z`) }),
      );
      h.raw('UPDATE event_inbox SET state = ? WHERE fingerprint = ?', [state, fp]);
    }
    const stalled = await inbox.listStalled(instant('2026-12-12T00:00:00.000Z'), 600, 10);
    expect(stalled.map((r) => r.state)).toEqual(['PENDING', 'QUEUED']);
    expect(await inbox.listStalled(instant('2026-12-01T00:05:00.000Z'), 600, 10)).toEqual([]); // not stalled yet
    expect(await inbox.purge(instant('2026-12-12T00:00:00.000Z'), 100)).toBe(2);
    expect(h.raw('SELECT COUNT(*) AS n FROM event_inbox')[0]).toEqual({ n: 2 });
  });

  it('the stored payload is only what was registered (no hidden columns of Jira data)', async () => {
    const h = createSqliteHarness();
    await new SqlEventInbox(h.executor).register(event());
    expect(Object.keys(h.raw('SELECT * FROM event_inbox')[0] ?? {}).sort()).toEqual(
      [
        'attempts',
        'completed_at',
        'event_at',
        'event_type',
        'fingerprint',
        'last_error',
        'payload',
        'queued_at',
        'received_at',
        'started_at',
        'state',
        'timings',
        'updated_at',
      ].sort(),
    );
  });
});

describe('property sync queue (SQL)', () => {
  const T1 = instant('2026-12-12T12:00:00.000Z');
  const T2 = instant('2026-12-12T12:00:05.000Z');

  it('marks dirty idempotently, lists oldest first and clears', async () => {
    const q = new SqlPropertySyncQueue(createSqliteHarness().executor);
    await q.markDirty('10002', T2);
    await q.markDirty('10001', T1);
    await q.markDirty('10001', T1);
    expect((await q.listDirty(10)).map((d) => d.issueId)).toEqual(['10001', '10002']);
    await q.clear('10001', T1);
    expect((await q.listDirty(10)).map((d) => d.issueId)).toEqual(['10002']);
  });

  it('a mark made during a sync survives that sync’s clear (no lost update)', async () => {
    const q = new SqlPropertySyncQueue(createSqliteHarness().executor);
    await q.markDirty('10001', T1);
    await q.markDirty('10001', T2); // a newer change arrives while the first sync runs
    await q.clear('10001', T1); // the first sync finishes
    expect(await q.listDirty(10)).toEqual([{ issueId: '10001', dirtyAt: T2 }]);
  });

  it('counts failures with a bounded error code', async () => {
    const h = createSqliteHarness();
    const q = new SqlPropertySyncQueue(h.executor);
    await q.markDirty('10001', T1);
    await q.recordFailure('10001', 'WRITE_FAILED');
    await q.recordFailure('10001', 'x'.repeat(200));
    expect(h.raw('SELECT attempts, last_error FROM issue_property_sync')[0]).toMatchObject({
      attempts: 2,
    });
    expect(
      String(h.raw('SELECT last_error FROM issue_property_sync')[0]?.['last_error']),
    ).toHaveLength(64);
  });
});

describe('notification ledger as an outbox (SQL)', () => {
  const KEY = {
    commitmentId: '11111111-1111-4111-8111-111111111111',
    fromStatus: 'ON_TRACK',
    toStatus: 'AT_RISK',
    onDate: dateOnly('2026-12-12'),
  } as const;
  const OPTS = { leaseSeconds: 300, maxAttempts: 3 };

  it('stores the payload with the claim and lists unsent rows only after the lease', async () => {
    const ledger = new SqlNotificationLedger(createSqliteHarness().executor);
    const t0 = instant('2026-12-12T12:00:00.000Z');
    expect(await ledger.claim(KEY, t0, OPTS, '{"n":1}')).toBe('CLAIMED');
    expect(await ledger.listRecoverable(instant('2026-12-12T12:01:00.000Z'), OPTS, 10)).toEqual([]);
    const later = instant('2026-12-12T12:10:00.000Z');
    expect(await ledger.listRecoverable(later, OPTS, 10)).toEqual([
      { key: KEY, payload: '{"n":1}' },
    ]);
    // a later claim never overwrites the stored payload
    await ledger.markFailed(KEY, later);
    await ledger.claim(KEY, later, OPTS, '{"n":2}');
    await ledger.markFailed(KEY, later);
    expect(
      (await ledger.listRecoverable(instant('2026-12-12T13:00:00.000Z'), OPTS, 10))[0]?.payload,
    ).toBe('{"n":1}');
  });

  it('sent and abandoned rows are never recoverable; abandonment cannot be reclaimed', async () => {
    const ledger = new SqlNotificationLedger(createSqliteHarness().executor);
    const t0 = instant('2026-12-12T12:00:00.000Z');
    const far = instant('2026-12-13T12:00:00.000Z');
    await ledger.claim(KEY, t0, OPTS, '{}');
    await ledger.markSent(KEY, 'c-1', t0);
    expect(await ledger.listRecoverable(far, OPTS, 10)).toEqual([]);

    const other = { ...KEY, toStatus: 'BREACHED' } as const;
    await ledger.claim(other, t0, OPTS, '{}');
    await ledger.markAbandoned(other, t0);
    expect(await ledger.listRecoverable(far, OPTS, 10)).toEqual([]);
    expect(await ledger.claim(other, far, OPTS, '{}')).toBe('EXHAUSTED');
  });

  it('stops listing a row once its attempts are used up', async () => {
    const ledger = new SqlNotificationLedger(createSqliteHarness().executor);
    let now = Date.parse('2026-12-12T12:00:00.000Z');
    const at = () => instant(new Date(now).toISOString());
    expect(await ledger.claim(KEY, at(), OPTS, '{}')).toBe('CLAIMED');
    for (let i = 0; i < 2; i += 1) {
      await ledger.markFailed(KEY, at());
      now += 600_000;
      expect(await ledger.claim(KEY, at(), OPTS, '{}')).toBe('CLAIMED');
    }
    await ledger.markFailed(KEY, at());
    now += 600_000;
    expect(await ledger.listRecoverable(at(), OPTS, 10)).toEqual([]);
  });
});
