import { describe, expect, it } from 'vitest';

import type {
  Acceptance,
  CommitmentLink,
  NotificationKey,
  StoredEvaluation,
} from '../../../../src/application/ports';
import { createAuditEvent } from '../../../../src/domain/audit/audit-event';
import type { AuditEvent, AuditEventType } from '../../../../src/domain/audit/audit-event';
import { deterministicUuid } from '../../../../src/domain/shared/ids';
import {
  SqlAcceptanceRepository,
  SqlAuditRepository,
  SqlEvaluationRepository,
  SqlLinkRepository,
  SqlNotificationLedger,
  SqlSettingsRepository,
} from '../../../../src/infrastructure/forge-sql/ledger-repositories';
import { dateOnly, instant } from '../../../helpers/builders';
import { createSqliteHarness } from '../../../helpers/sqlite-executor';

const CID = deterministicUuid('commitment-1');

function event(seed: string, at: string, type: AuditEventType = 'COMMITMENT_UPDATED'): AuditEvent {
  const e = createAuditEvent({
    id: deterministicUuid(seed),
    commitmentId: CID,
    type,
    actor: 'acct-1',
    at: instant(at),
    before: { arr: 100 },
    after: { arr: 200 },
    correlationId: 'corr',
  });
  if (!e.ok) throw new Error('fixture');
  return e.value;
}

describe('audit repository (append-only, idempotent)', () => {
  it('replaying the same event adds no second row', async () => {
    const h = createSqliteHarness();
    const repo = new SqlAuditRepository(h.executor);
    const e = event('e1', '2026-12-12T10:00:00.000Z');
    await repo.append(e);
    await repo.append(e);
    expect(await repo.listByCommitment(CID, 10)).toEqual([e]);
  });

  it('returns the most recent N events, oldest first, ordered deterministically', async () => {
    const h = createSqliteHarness();
    const repo = new SqlAuditRepository(h.executor);
    await repo.append(event('e3', '2026-12-12T12:00:00.000Z'));
    await repo.append(event('e1', '2026-12-12T10:00:00.000Z'));
    await repo.append(event('e2', '2026-12-12T11:00:00.000Z'));
    const last2 = await repo.listByCommitment(CID, 2);
    expect(last2.map((e) => e.at)).toEqual([
      '2026-12-12T11:00:00.000Z',
      '2026-12-12T12:00:00.000Z',
    ]);
  });

  it('keeps original and revised dates in the stored payload', async () => {
    const h = createSqliteHarness();
    const repo = new SqlAuditRepository(h.executor);
    const e = createAuditEvent({
      id: deterministicUuid('reneg'),
      commitmentId: CID,
      type: 'COMMITMENT_RENEGOTIATED',
      actor: 'acct-1',
      at: instant('2026-12-12T10:00:00.000Z'),
      before: { dueDate: '2026-12-31' },
      after: { dueDate: '2027-03-31', reason: 'Scope change agreed' },
      correlationId: 'corr',
    });
    if (!e.ok) throw new Error('fixture');
    await repo.append(e.value);
    const [stored] = await repo.listByCommitment(CID, 5);
    expect(stored?.beforeJson).toContain('2026-12-31');
    expect(stored?.afterJson).toContain('2027-03-31');
  });

  it('has no UPDATE or DELETE path: the adapter source never issues one on audit_event', async () => {
    const h = createSqliteHarness();
    const repo = new SqlAuditRepository(h.executor);
    await repo.append(event('e1', '2026-12-12T10:00:00.000Z'));
    await repo.listByCommitment(CID, 5);
    expect(h.statements.every((s) => !/\b(UPDATE|DELETE)\b/i.test(s.sql))).toBe(true);
  });

  it('rejects an out-of-range history limit', async () => {
    const repo = new SqlAuditRepository(createSqliteHarness().executor);
    await expect(repo.listByCommitment(CID, 0)).rejects.toMatchObject({ code: 'UNEXPECTED' });
    await expect(repo.listByCommitment(CID, 9999)).rejects.toMatchObject({ code: 'UNEXPECTED' });
  });
});

function link(
  issueId: string,
  key: string,
  role: CommitmentLink['role'] = 'PRIMARY',
  at = '2026-12-01T00:00:00.000Z',
): CommitmentLink {
  return {
    commitmentId: CID,
    issueId,
    issueKey: key,
    role,
    createdAt: instant(at),
    createdBy: 'acct-1',
    removedAt: null,
    removedBy: null,
  };
}

describe('link repository', () => {
  it('add is idempotent and returns the existing active link untouched', async () => {
    const repo = new SqlLinkRepository(createSqliteHarness().executor);
    const first = await repo.add(link('10001', 'PLAT-12'));
    const again = await repo.add(
      link('10001', 'PLAT-12', 'SUPPORTING', '2026-12-05T00:00:00.000Z'),
    );
    expect(again).toEqual(first);
    expect(await repo.listActive(CID)).toHaveLength(1);
  });

  it('removes softly, reports a second removal as false, and can be re-added', async () => {
    const repo = new SqlLinkRepository(createSqliteHarness().executor);
    await repo.add(link('10001', 'PLAT-12'));
    expect(await repo.remove(CID, '10001', 'acct-2', instant('2026-12-02T00:00:00.000Z'))).toBe(
      true,
    );
    expect(await repo.remove(CID, '10001', 'acct-2', instant('2026-12-03T00:00:00.000Z'))).toBe(
      false,
    );
    expect(await repo.listActive(CID)).toHaveLength(0);
    const revived = await repo.add(
      link('10001', 'PLAT-12', 'SUPPORTING', '2026-12-09T00:00:00.000Z'),
    );
    expect(revived).toMatchObject({
      removedAt: null,
      role: 'SUPPORTING',
      createdAt: '2026-12-09T00:00:00.000Z',
    });
  });

  it('lists active links in a stable order and finds commitments by issue', async () => {
    const repo = new SqlLinkRepository(createSqliteHarness().executor);
    await repo.add(link('2', 'PLAT-9'));
    await repo.add(link('1', 'PLAT-12'));
    expect((await repo.listActive(CID)).map((l) => l.issueKey)).toEqual(['PLAT-12', 'PLAT-9']);
    expect(await repo.commitmentIdsForIssue('1')).toEqual([CID]);
    expect(await repo.commitmentIdsForIssue('404')).toEqual([]);
  });
});

function evaluation(
  seed: string,
  at: string,
  status: StoredEvaluation['status'] = 'ON_TRACK',
  cid = CID,
): StoredEvaluation {
  return {
    id: deterministicUuid(seed),
    commitmentId: cid,
    computedAt: instant(at),
    forecastP50: dateOnly('2027-01-10'),
    forecastP85: null,
    forecastDate: dateOnly('2027-01-10'),
    slackDays: 5,
    status,
    method: 'EXPLICIT',
    inputsHash: 'a'.repeat(64),
    errorCode: null,
    errorDetail: null,
    snapshotJson: '{"reasonCodes":[]}',
  };
}

describe('evaluation repository', () => {
  it('append is idempotent and latest returns the newest', async () => {
    const repo = new SqlEvaluationRepository(createSqliteHarness().executor);
    const a = evaluation('a', '2026-12-01T00:00:00.000Z');
    const b = evaluation('b', '2026-12-02T00:00:00.000Z', 'AT_RISK');
    await repo.append(a);
    await repo.append(a);
    await repo.append(b);
    expect(await repo.latest(CID)).toEqual(b);
    expect(await repo.latest(deterministicUuid('none'))).toBeNull();
  });

  it('latestFor returns one newest row per commitment, resolving ties by id', async () => {
    const repo = new SqlEvaluationRepository(createSqliteHarness().executor);
    const other = deterministicUuid('commitment-2');
    const t1 = evaluation('t1', '2026-12-03T00:00:00.000Z', 'WATCH');
    const t2 = evaluation('t2', '2026-12-03T00:00:00.000Z', 'AT_RISK');
    await repo.append(evaluation('old', '2026-12-01T00:00:00.000Z'));
    await repo.append(t1);
    await repo.append(t2);
    await repo.append(evaluation('o1', '2026-12-02T00:00:00.000Z', 'BREACHED', other));
    const map = await repo.latestFor([CID, other, deterministicUuid('absent')]);
    expect(map.size).toBe(2);
    expect(map.get(CID)?.id).toBe(t1.id > t2.id ? t1.id : t2.id);
    expect(map.get(other)?.status).toBe('BREACHED');
    expect((await repo.latest(CID))?.id).toBe(map.get(CID)?.id);
  });

  it('copes with more ids than one chunk', async () => {
    const repo = new SqlEvaluationRepository(createSqliteHarness().executor);
    const ids = Array.from({ length: 250 }, (_, i) => deterministicUuid(`bulk-${String(i)}`));
    await repo.append(evaluation('x', '2026-12-01T00:00:00.000Z', 'ON_TRACK', ids[249] ?? CID));
    expect((await repo.latestFor(ids)).size).toBe(1);
  });
});

const KEY: NotificationKey = {
  commitmentId: CID,
  fromStatus: 'ON_TRACK',
  toStatus: 'AT_RISK',
  onDate: dateOnly('2026-12-12'),
};
const OPTS = { leaseSeconds: 60, maxAttempts: 3 };

describe('notification ledger', () => {
  it('lets exactly one concurrent worker claim a transition', async () => {
    const ledger = new SqlNotificationLedger(createSqliteHarness().executor);
    const now = instant('2026-12-12T09:00:00.000Z');
    const results = await Promise.all([
      ledger.claim(KEY, now, OPTS, '{}'),
      ledger.claim(KEY, now, OPTS, '{}'),
      ledger.claim(KEY, now, OPTS, '{}'),
    ]);
    expect(results.filter((r) => r === 'CLAIMED')).toHaveLength(1);
    expect(results.filter((r) => r === 'IN_PROGRESS')).toHaveLength(2);
  });

  it('a sent notification is never sent again', async () => {
    const ledger = new SqlNotificationLedger(createSqliteHarness().executor);
    const now = instant('2026-12-12T09:00:00.000Z');
    await ledger.claim(KEY, now, OPTS, '{}');
    await ledger.markSent(KEY, 'comment-1', now);
    expect(await ledger.claim(KEY, instant('2026-12-12T23:00:00.000Z'), OPTS, '{}')).toBe(
      'ALREADY_SENT',
    );
  });

  it('reclaims after a failure or an expired lease, and stops at max attempts', async () => {
    const ledger = new SqlNotificationLedger(createSqliteHarness().executor);
    let now = instant('2026-12-12T09:00:00.000Z');
    expect(await ledger.claim(KEY, now, OPTS, '{}')).toBe('CLAIMED');
    await ledger.markFailed(KEY, now);
    now = instant('2026-12-12T09:00:05.000Z');
    expect(await ledger.claim(KEY, now, OPTS, '{}')).toBe('CLAIMED'); // attempt 2 (failed -> reclaim)
    expect(await ledger.claim(KEY, instant('2026-12-12T09:00:10.000Z'), OPTS, '{}')).toBe(
      'IN_PROGRESS',
    );
    now = instant('2026-12-12T09:05:00.000Z'); // lease expired
    expect(await ledger.claim(KEY, now, OPTS, '{}')).toBe('CLAIMED'); // attempt 3
    expect(await ledger.claim(KEY, instant('2026-12-12T09:10:00.000Z'), OPTS, '{}')).toBe(
      'EXHAUSTED',
    );
  });

  it('keys are per commitment, transition and day', async () => {
    const ledger = new SqlNotificationLedger(createSqliteHarness().executor);
    const now = instant('2026-12-12T09:00:00.000Z');
    await ledger.claim(KEY, now, OPTS, '{}');
    expect(await ledger.claim({ ...KEY, onDate: dateOnly('2026-12-13') }, now, OPTS, '{}')).toBe(
      'CLAIMED',
    );
    expect(await ledger.claim({ ...KEY, toStatus: 'BREACHED' }, now, OPTS, '{}')).toBe('CLAIMED');
  });
});

function acceptance(over: Partial<Acceptance> = {}): Acceptance {
  return {
    id: deterministicUuid('acc-1'),
    commitmentId: CID,
    deliveryCycle: 1,
    jsmRequestKey: 'SUP-1',
    jsmRequestId: '501',
    customerAccountId: 'acct-customer-1',
    state: 'REQUESTED',
    decidedBy: null,
    decidedAt: null,
    note: null,
    lastErrorCode: null,
    createdAt: instant('2026-12-12T09:00:00.000Z'),
    updatedAt: instant('2026-12-12T09:00:00.000Z'),
    ...over,
  };
}

describe('acceptance repository', () => {
  it('is unique per commitment cycle and returns the existing row on a replay', async () => {
    const repo = new SqlAcceptanceRepository(createSqliteHarness().executor);
    const a = acceptance();
    expect(await repo.createIfAbsent(a)).toEqual({ created: true, acceptance: a });
    const replay = await repo.createIfAbsent(
      acceptance({ id: deterministicUuid('acc-2'), jsmRequestKey: 'SUP-2' }),
    );
    expect(replay).toEqual({ created: false, acceptance: a });
  });

  it('refuses a request key already used by another cycle (does not hide it as "exists")', async () => {
    const repo = new SqlAcceptanceRepository(createSqliteHarness().executor);
    await repo.createIfAbsent(acceptance());
    await expect(
      repo.createIfAbsent(acceptance({ id: deterministicUuid('acc-3'), deliveryCycle: 2 })),
    ).rejects.toMatchObject({ code: 'DUPLICATE' });
  });

  it('reads by cycle and by request key; compare-and-set on state', async () => {
    const repo = new SqlAcceptanceRepository(createSqliteHarness().executor);
    const a = acceptance();
    await repo.createIfAbsent(a);
    expect(await repo.getByRequestKey('SUP-1')).toEqual(a);
    expect(await repo.getByCommitmentCycle(CID, 2)).toBeNull();
    const decided = {
      ...a,
      state: 'CONFIRMED' as const,
      decidedBy: 'acct-customer-1',
      decidedAt: instant('2026-12-13T09:00:00.000Z'),
    };
    expect(await repo.update(decided, 'REQUESTED')).toBe('OK');
    expect(await repo.update({ ...decided, state: 'GAP_REPORTED' }, 'REQUESTED')).toBe('CONFLICT');
    expect(await repo.update({ ...decided, id: deterministicUuid('ghost') }, 'REQUESTED')).toBe(
      'NOT_FOUND',
    );
    expect((await repo.getByCommitmentCycle(CID, 1))?.state).toBe('CONFIRMED');
  });
});

describe('acceptance repository: the gap hold row (ADR 0022)', () => {
  const held = (over: Partial<Acceptance> = {}) =>
    acceptance({
      id: deterministicUuid('acc-held'),
      deliveryCycle: 2,
      jsmRequestKey: null,
      jsmRequestId: null,
      customerAccountId: null,
      state: 'AWAITING_REDELIVERY',
      ...over,
    });

  it('stores and reads a held row with no request key, and keeps one per cycle', async () => {
    const repo = new SqlAcceptanceRepository(createSqliteHarness().executor);
    await repo.createIfAbsent(acceptance({ state: 'GAP_REPORTED', note: 'missing columns' }));
    const row = held();
    expect(await repo.createIfAbsent(row)).toEqual({ created: true, acceptance: row });
    const again = await repo.createIfAbsent(held({ id: deterministicUuid('acc-held-2') }));
    expect(again).toEqual({ created: false, acceptance: row });
    expect(await repo.getByCommitmentCycle(CID, 2)).toEqual(row);
    expect(await repo.getByRequestKey('SUP-1')).toMatchObject({ state: 'GAP_REPORTED' });
  });

  it('releases the hold exactly once: the second compare-and-set loses', async () => {
    const repo = new SqlAcceptanceRepository(createSqliteHarness().executor);
    const row = held();
    await repo.createIfAbsent(row);
    const released = { ...row, state: 'PENDING_REQUEST' as const };
    expect(await repo.update(released, 'AWAITING_REDELIVERY')).toBe('OK');
    expect(await repo.update(released, 'AWAITING_REDELIVERY')).toBe('CONFLICT');
    expect((await repo.getByCommitmentCycle(CID, 2))?.state).toBe('PENDING_REQUEST');
  });
});

describe('settings repository', () => {
  it('upserts and reads', async () => {
    const repo = new SqlSettingsRepository(createSqliteHarness().executor);
    expect(await repo.get('editor_group')).toBeNull();
    await repo.set(
      'editor_group',
      'kept-editors',
      'acct-admin-1',
      instant('2026-12-12T09:00:00.000Z'),
    );
    await repo.set(
      'editor_group',
      'ledger-team',
      'acct-admin-1',
      instant('2026-12-12T09:05:00.000Z'),
    );
    expect(await repo.get('editor_group')).toBe('ledger-team');
  });

  it('reads many keys at once, in bounded statements, returning only those that exist', async () => {
    const harness = createSqliteHarness();
    const repo = new SqlSettingsRepository(harness.executor);
    const at = instant('2026-12-12T09:00:00.000Z');
    expect((await repo.getMany([])).size).toBe(0);
    const keys = Array.from({ length: 250 }, (_, n) => `discovery:${String(20_000 + n)}`);
    for (const k of keys.filter((_, n) => n % 50 === 0)) await repo.set(k, `v-${k}`, 'acct-1', at);
    // Duplicates are asked for once; a key with SQL in it is just a key that does not exist.
    const found = await repo.getMany([...keys, keys[0] ?? '', "x' OR '1'='1"]);
    expect([...found.entries()]).toEqual(
      keys.filter((_, n) => n % 50 === 0).map((k) => [k, `v-${k}`]),
    );
  });
});
