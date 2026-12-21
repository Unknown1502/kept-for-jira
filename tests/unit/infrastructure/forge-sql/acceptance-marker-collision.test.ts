/**
 * ADR 0023, live finding MARKER_COLLISION (2026-12-19): a forced duplicate marker raised
 * `PersistenceError UNEXPECTED` instead of `MARKER_TAKEN`, so the redraw never ran.
 *
 * The statement fails here exactly as in production: Forge raises a real `ForgeSQLAPIError`, the
 * executor wraps it with `classifySqlError`, and `claim()` decides. A marker collision is only
 * declared when the failed constraint is the marker index, or, when the error does not name the
 * constraint, when a follow-up read finds ANOTHER row holding the marker. Any other failure
 * propagates and the caller sends nothing.
 */
import { ForgeSQLAPIError } from '@forge/sql';
import { describe, expect, it } from 'vitest';

import type { Acceptance } from '../../../../src/application/ports';
import { PersistenceError } from '../../../../src/application/errors';
import { deterministicUuid } from '../../../../src/domain/shared/ids';
import { SqlAcceptanceRepository } from '../../../../src/infrastructure/forge-sql/ledger-repositories';
import { MIGRATIONS } from '../../../../src/infrastructure/forge-sql/migrations/definitions';
import { classifySqlError } from '../../../../src/infrastructure/forge-sql/sql-errors';
import type { SqlExecutor } from '../../../../src/infrastructure/forge-sql/sql-executor';
import { instant } from '../../../helpers/builders';
import { createSqliteHarness } from '../../../helpers/sqlite-executor';

const MINE = deterministicUuid('acc-mine');
const DONOR = deterministicUuid('acc-donor');
const T1 = '11111111-1111-4111-8111-111111111111';
const T2 = '22222222-2222-4222-8222-222222222222';
const TAKEN = 'AAAAAAAAAAAA';
const FRESH = 'BBBBBBBBBBBB';
const NOW = instant('2026-12-19T10:00:00.000Z');
const LATER = instant('2026-12-19T10:01:30.000Z');
const DETAILS = { status: 500, statusText: 'Internal Server Error', traceId: 'trace-1' };

function row(id: string, deliveryCycle: number): Acceptance {
  return {
    id,
    commitmentId: deterministicUuid(`commitment-${id}`),
    deliveryCycle,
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
  };
}

/** The raw error Forge SQL throws for a failed statement, built with the real installed class. */
function forgeError(debug: Record<string, unknown>): ForgeSQLAPIError {
  return new ForgeSQLAPIError(DETAILS, {
    code: 'SQL_EXECUTION_ERROR',
    message: 'Unknown SQL execution error',
    debug,
  } as unknown as ConstructorParameters<typeof ForgeSQLAPIError>[1]);
}

const duplicate = (key: string | null) =>
  forgeError({
    code: 'ER_DUP_ENTRY',
    errno: 1062,
    sqlState: '23000',
    sqlMessage: key === null ? 'Duplicate entry' : `Duplicate entry '${TAKEN}' for key '${key}'`,
  });

interface Setup {
  readonly repo: SqlAcceptanceRepository;
  readonly selects: string[];
  readonly stored: () => Record<string, unknown>;
}

/**
 * Real SQLite underneath. The marker-claiming UPDATE of MINE (and only that) is rejected with the
 * classified raw error, as `createForgeSqlExecutor` would do; the donor row can hold a marker.
 */
async function setup(raw: unknown, donorMarker: string | null = TAKEN): Promise<Setup> {
  const h = createSqliteHarness();
  const base: SqlExecutor = h.executor;
  const direct = new SqlAcceptanceRepository(base);
  await direct.createIfAbsent(row(MINE, 1));
  await direct.createIfAbsent(row(DONOR, 2));
  if (donorMarker !== null) {
    const claimed = await direct.claim({
      id: DONOR,
      token: T1,
      marker: donorMarker,
      at: NOW,
      leaseUntil: LATER,
    });
    expect(claimed).toBe('CLAIMED');
  }
  const selects: string[] = [];
  const executor: SqlExecutor = {
    query(statement, params) {
      selects.push(statement);
      return base.query(statement, params);
    },
    execute(statement, params) {
      if (statement.includes("SET state = 'REQUESTING'") && params.includes(MINE)) {
        return Promise.reject(classifySqlError(raw));
      }
      return base.execute(statement, params);
    },
  };
  return {
    repo: new SqlAcceptanceRepository(executor),
    selects,
    stored: () => h.raw('SELECT * FROM acceptance WHERE id = ?', [MINE])[0] ?? {},
  };
}

const claimMine = (repo: SqlAcceptanceRepository, marker: string) =>
  repo.claim({ id: MINE, token: T2, marker, at: NOW, leaseUntil: LATER });

describe('claim(): a duplicate marker is a collision only when it is the marker that collided', () => {
  it('reports MARKER_TAKEN when Forge names the marker index (real error shape), changing nothing', async () => {
    const { repo, stored } = await setup(duplicate('acceptance.uq_acceptance_marker'));
    expect(await claimMine(repo, TAKEN)).toBe('MARKER_TAKEN');
    expect(stored()).toMatchObject({ state: 'PENDING_REQUEST', request_marker: null });
  });

  it('asks the database when the error does not name the constraint, and a holder means MARKER_TAKEN', async () => {
    const { repo, selects } = await setup(duplicate(null));
    expect(await claimMine(repo, TAKEN)).toBe('MARKER_TAKEN');
    expect(selects.some((s) => s.includes('request_marker'))).toBe(true);
  });

  it('does NOT report a collision when the error is unnamed and no other row holds the marker', async () => {
    const { repo, stored } = await setup(duplicate(null), null);
    const failure = await claimMine(repo, FRESH).then(
      () => null,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(PersistenceError);
    expect(failure).toMatchObject({ code: 'DUPLICATE' });
    expect(stored()).toMatchObject({ state: 'PENDING_REQUEST', request_marker: null });
  });

  it.each([
    'acceptance.uq_acceptance_request',
    'acceptance.uq_acceptance_cycle',
    'acceptance.PRIMARY',
  ])(
    'does NOT report a collision for a different unique constraint (%s), even if the marker is held',
    async (key) => {
      const { repo, selects } = await setup(duplicate(key));
      const failure = await claimMine(repo, TAKEN).then(
        () => null,
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(PersistenceError);
      expect(failure).toMatchObject({
        code: 'DUPLICATE',
        context: { constraint: key.split('.')[1] },
      });
      expect(selects.some((s) => s.includes('request_marker'))).toBe(false);
    },
  );

  it.each([
    ['an unknown column (schema not migrated)', { code: 'ER_BAD_FIELD_ERROR', errno: 1054 }],
    ['a deadlock', { code: 'ER_LOCK_DEADLOCK', errno: 1213 }],
  ])('propagates %s as a generic failure, never as a collision', async (_name, debug) => {
    const { repo, selects } = await setup(forgeError(debug));
    const failure = await claimMine(repo, TAKEN).then(
      () => null,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(PersistenceError);
    expect(failure).toMatchObject({ code: 'UNEXPECTED' });
    expect(selects.some((s) => s.includes('request_marker'))).toBe(false);
  });

  it('fails closed when the follow-up lookup itself fails', async () => {
    const h = createSqliteHarness();
    const direct = new SqlAcceptanceRepository(h.executor);
    await direct.createIfAbsent(row(MINE, 1));
    const executor: SqlExecutor = {
      query: () => Promise.reject(classifySqlError({ code: 'QUERY_TIMED_OUT', message: 'x' })),
      execute: (statement, params) =>
        statement.includes("SET state = 'REQUESTING'")
          ? Promise.reject(classifySqlError(duplicate(null)))
          : h.executor.execute(statement, params),
    };
    const failure = await claimMine(new SqlAcceptanceRepository(executor), TAKEN).then(
      () => null,
      (error: unknown) => error,
    );
    expect(failure).toMatchObject({ code: 'UNAVAILABLE' });
  });

  it('trusts the index name that migration v018 actually creates', () => {
    const v018 = MIGRATIONS.find((m) => m.name === 'v018_unique_acceptance_request_marker');
    expect(v018?.statement).toBe(
      'CREATE UNIQUE INDEX IF NOT EXISTS uq_acceptance_marker ON acceptance (request_marker)',
    );
  });

  it('still lets the real SQLite unique index drive a redraw (its message names no index)', async () => {
    const h = createSqliteHarness();
    const repo = new SqlAcceptanceRepository(h.executor);
    await repo.createIfAbsent(row(MINE, 1));
    await repo.createIfAbsent(row(DONOR, 2));
    expect(
      await repo.claim({ id: DONOR, token: T1, marker: TAKEN, at: NOW, leaseUntil: LATER }),
    ).toBe('CLAIMED');
    expect(await claimMine(repo, TAKEN)).toBe('MARKER_TAKEN');
    expect(await claimMine(repo, FRESH)).toBe('CLAIMED');
  });
});
