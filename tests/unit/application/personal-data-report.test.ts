import { describe, expect, it } from 'vitest';

import { runPersonalDataReport } from '../../../src/application/personal-data-report';
import type {
  AccountRegistry,
  PersonalDataDeps,
  PersonalDataReporter,
  PersonalDataStore,
  ReportOutcome,
} from '../../../src/application/personal-data-report';
import type { IsoInstant } from '../../../src/domain/shared/dates';
import type { RegisteredAccount, StoredAccount } from '../../../src/domain/privacy/personal-data';
import { instant } from '../../helpers/builders';

const ACTIVE = '5be24ad8b1653240376955d2';
const CLOSED = '5be24ba3f91c106033269289';
const UPDATED = '712020:0a4b1c2d-3e4f-5a6b-7c8d-9e0f1a2b3c4d';

interface Harness {
  deps: PersonalDataDeps;
  stored: Map<string, IsoInstant>;
  registry: Map<string, RegisteredAccount>;
  sent: { accountId: string; updatedAt: string }[][];
  erased: string[];
  logs: { level: string; event: string; fields: Record<string, unknown> }[];
  setOutcome(o: ReportOutcome | Error): void;
  failEraseOf(id: string): void;
}

function harness(now = instant('2026-12-22T12:00:00Z')): Harness {
  const stored = new Map<string, IsoInstant>();
  const registry = new Map<string, RegisteredAccount>();
  const sent: { accountId: string; updatedAt: string }[][] = [];
  const erased: string[] = [];
  const logs: Harness['logs'] = [];
  const failing = new Set<string>();
  let outcome: ReportOutcome | Error = { ok: true, updates: [] };

  const store: PersonalDataStore = {
    scan: () =>
      Promise.resolve(
        [...stored].map(([accountId, firstSeenAt]): StoredAccount => ({ accountId, firstSeenAt })),
      ),
    erase(accountId) {
      if (failing.has(accountId)) return Promise.reject(new Error('sql down'));
      erased.push(accountId);
      stored.delete(accountId);
      return Promise.resolve(3);
    },
  };
  const accounts: AccountRegistry = {
    list: () => Promise.resolve([...registry.values()]),
    add(entries) {
      for (const e of entries)
        if (!registry.has(e.accountId))
          registry.set(e.accountId, {
            accountId: e.accountId,
            storedSince: e.firstSeenAt,
            lastReportedAt: null,
          });
      return Promise.resolve();
    },
    remove(ids) {
      for (const id of ids) registry.delete(id);
      return Promise.resolve();
    },
    markReported(ids, at) {
      for (const id of ids) {
        const e = registry.get(id);
        if (e !== undefined) registry.set(id, { ...e, lastReportedAt: at });
      }
      return Promise.resolve();
    },
    restart(id, at) {
      const e = registry.get(id);
      if (e !== undefined) registry.set(id, { ...e, storedSince: at });
      return Promise.resolve();
    },
  };
  const reporter: PersonalDataReporter = {
    report(list) {
      sent.push(list.map((a) => ({ accountId: a.accountId, updatedAt: a.updatedAt })));
      return outcome instanceof Error ? Promise.reject(outcome) : Promise.resolve(outcome);
    },
  };
  const log =
    (level: string) =>
    (event: string, fields: Record<string, unknown>): void => {
      logs.push({ level, event, fields });
    };
  return {
    deps: {
      clock: { now: () => now },
      logger: { info: log('info'), warn: log('warn'), error: log('error') },
      store,
      registry: accounts,
      reporter,
    },
    stored,
    registry,
    sent,
    erased,
    logs,
    setOutcome: (o) => {
      outcome = o;
    },
    failEraseOf: (id) => failing.add(id),
  };
}

const T0 = instant('2026-03-01T09:00:00Z');
const NOW = instant('2026-12-22T12:00:00Z');

describe('runPersonalDataReport', () => {
  it('backfills every stored account with its oldest time and reports it (covers: R1, R2)', async () => {
    const h = harness();
    h.stored.set(ACTIVE, T0);
    h.stored.set(UPDATED, instant('2026-04-01T00:00:00Z'));

    const summary = await runPersonalDataReport(h.deps);

    expect([...h.registry.keys()].sort()).toEqual([ACTIVE, UPDATED].sort());
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]).toContainEqual({ accountId: ACTIVE, updatedAt: T0 });
    expect(h.registry.get(ACTIVE)?.lastReportedAt).toBe(NOW);
    expect(summary).toMatchObject({
      registered: 2,
      added: 2,
      reported: 2,
      closed: 0,
      failed: false,
    });
  });

  it('does not report an account again inside the same cycle (covers: R2)', async () => {
    const h = harness();
    h.stored.set(ACTIVE, T0);
    h.registry.set(ACTIVE, {
      accountId: ACTIVE,
      storedSince: T0,
      lastReportedAt: instant('2026-12-19T12:00:00Z'),
    });

    const summary = await runPersonalDataReport(h.deps);

    expect(h.sent).toEqual([]);
    expect(summary.reported).toBe(0);
  });

  it('erases a closed account everywhere and forgets it (covers: R3)', async () => {
    const h = harness();
    h.stored.set(ACTIVE, T0);
    h.stored.set(CLOSED, T0);
    h.setOutcome({ ok: true, updates: [{ accountId: CLOSED, status: 'closed' }] });

    const summary = await runPersonalDataReport(h.deps);

    expect(h.erased).toEqual([CLOSED]);
    expect(h.registry.has(CLOSED)).toBe(false);
    expect(h.registry.get(ACTIVE)?.lastReportedAt).toBe(NOW);
    expect(summary).toMatchObject({ closed: 1, failed: false });
  });

  it('restarts the age of an updated account and changes no stored data (covers: R4)', async () => {
    const h = harness();
    h.stored.set(UPDATED, T0);
    h.setOutcome({ ok: true, updates: [{ accountId: UPDATED, status: 'updated' }] });

    const summary = await runPersonalDataReport(h.deps);

    expect(h.erased).toEqual([]);
    expect(h.registry.get(UPDATED)).toEqual({
      accountId: UPDATED,
      storedSince: NOW,
      lastReportedAt: NOW,
    });
    expect(summary.updated).toBe(1);
  });

  it('never acts on an account it did not send (covers: R3)', async () => {
    const h = harness();
    h.stored.set(ACTIVE, T0);
    h.setOutcome({ ok: true, updates: [{ accountId: CLOSED, status: 'closed' }] });

    const summary = await runPersonalDataReport(h.deps);

    expect(h.erased).toEqual([]);
    expect(summary).toMatchObject({ closed: 0, ignored: 1 });
  });

  it('marks nothing when the report fails, so the next run retries (covers: R2)', async () => {
    const h = harness();
    h.stored.set(ACTIVE, T0);
    h.setOutcome({ ok: false, reason: 'FAILED' });

    const summary = await runPersonalDataReport(h.deps);

    expect(h.registry.get(ACTIVE)?.lastReportedAt).toBeNull();
    expect(summary.failed).toBe(true);
    expect(h.logs.some((l) => l.event === 'personal_data.report_failed')).toBe(true);
  });

  it('keeps a closed account registered and unreported when erasure fails (covers: R3)', async () => {
    const h = harness();
    h.stored.set(CLOSED, T0);
    h.stored.set(ACTIVE, T0);
    h.failEraseOf(CLOSED);
    h.setOutcome({ ok: true, updates: [{ accountId: CLOSED, status: 'closed' }] });

    const summary = await runPersonalDataReport(h.deps);

    expect(h.registry.get(CLOSED)?.lastReportedAt).toBeNull();
    expect(h.registry.get(ACTIVE)?.lastReportedAt).toBe(NOW);
    expect(summary).toMatchObject({ closed: 0, eraseFailed: 1, failed: true });
  });

  it('drops registry entries whose account is no longer stored (covers: R1)', async () => {
    const h = harness();
    h.registry.set('old-1', { accountId: 'old-1', storedSince: T0, lastReportedAt: null });

    const summary = await runPersonalDataReport(h.deps);

    expect(h.registry.size).toBe(0);
    expect(h.sent).toEqual([]);
    expect(summary).toMatchObject({ dropped: 1, registered: 0 });
  });

  it('is idempotent: a second run in the same cycle sends nothing (covers: R2)', async () => {
    const h = harness();
    h.stored.set(ACTIVE, T0);
    await runPersonalDataReport(h.deps);
    await runPersonalDataReport(h.deps);
    expect(h.sent).toHaveLength(1);
  });

  it('never logs an account id (covers: R5)', async () => {
    const h = harness();
    h.stored.set(CLOSED, T0);
    h.setOutcome({ ok: true, updates: [{ accountId: CLOSED, status: 'closed' }] });
    await runPersonalDataReport(h.deps);
    expect(JSON.stringify(h.logs)).not.toContain(CLOSED);
  });
});
