/**
 * Live finding (MARKER_COLLISION, 2026-12-19): Forge SQL reports a duplicate key as
 * `{ code: 'SQL_EXECUTION_ERROR', message: 'Unknown SQL execution error', debug: { code:
 * 'ER_DUP_ENTRY', errno: 1062, sqlMessage, sqlState } }`. The installed `ForgeSQLAPIError` keeps
 * `code`, `message`, `suggestion` and `context`, and folds every other body field (`debug`) INTO
 * `context`, so on the real class the detail is `error.context.debug`. The classifier used to read
 * only `message` and `code`, so a real duplicate became UNEXPECTED and the marker redraw never ran.
 *
 * These tests build the REAL `ForgeSQLAPIError` so the shape cannot drift from the runtime.
 */
import { ForgeSQLAPIError } from '@forge/sql';
import type * as ForgeSql from '@forge/sql';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { PersistenceError } from '../../../../src/application/errors';
import { createForgeSqlExecutor } from '../../../../src/infrastructure/forge-sql/sql-executor';
import { classifySqlError } from '../../../../src/infrastructure/forge-sql/sql-errors';

const forge = vi.hoisted(() => ({ execute: vi.fn() }));

vi.mock('@forge/sql', async (importOriginal) => {
  const actual = await importOriginal<typeof ForgeSql>();
  return {
    ...actual,
    sql: { prepare: () => ({ bindParams: () => ({ execute: forge.execute }) }) },
  };
});

const DETAILS = { status: 500, statusText: 'Internal Server Error', traceId: 'trace-1' };
const SECRET = '24000000';
const dupMessage = (key: string, value = 'A49FEACCBD87') =>
  `Duplicate entry '${value}' for key '${key}'`;

/** The documented body of a failed statement, as `ForgeSQLAPIError` receives it. */
function forgeBody(debug: unknown, over: Record<string, unknown> = {}) {
  return {
    code: 'SQL_EXECUTION_ERROR',
    message: 'Unknown SQL execution error',
    debug,
    ...over,
  } as unknown as ConstructorParameters<typeof ForgeSQLAPIError>[1];
}

const dupDebug = (sqlMessage: string) => ({
  code: 'ER_DUP_ENTRY',
  errno: 1062,
  sqlMessage,
  sqlState: '23000',
});

describe('the real Forge SQL error shape (installed @forge/sql)', () => {
  it('keeps the SQL driver detail in context.debug, not in error.debug', () => {
    const error = new ForgeSQLAPIError(DETAILS, forgeBody(dupDebug(dupMessage('acceptance.uq'))));
    expect(error.code).toBe('SQL_EXECUTION_ERROR');
    expect(error.message).toBe('Unknown SQL execution error');
    expect((error as unknown as { debug?: unknown }).debug).toBeUndefined();
    expect(error.context?.['debug']).toMatchObject({ code: 'ER_DUP_ENTRY', errno: 1062 });
  });
});

describe('classifySqlError: duplicate keys in every representation Forge can produce', () => {
  it('1. through code', () => {
    expect(classifySqlError({ code: 'ER_DUP_ENTRY', message: 'x' }).code).toBe('DUPLICATE');
  });

  it('2. through debug (the documented shape, an object on the error itself)', () => {
    const raw = {
      code: 'SQL_EXECUTION_ERROR',
      message: 'Unknown SQL execution error',
      debug: dupDebug(dupMessage('acceptance.uq_acceptance_marker')),
    };
    const e = classifySqlError(raw);
    expect(e.code).toBe('DUPLICATE');
    expect(e.context['constraint']).toBe('uq_acceptance_marker');
  });

  it('3. through context.debug (what the installed ForgeSQLAPIError actually produces)', () => {
    const error = new ForgeSQLAPIError(
      DETAILS,
      forgeBody(dupDebug(dupMessage('acceptance.uq_acceptance_marker'))),
    );
    const e = classifySqlError(error);
    expect(e.code).toBe('DUPLICATE');
    expect(e.context['constraint']).toBe('uq_acceptance_marker');
  });

  it.each([
    ['errno only', { errno: 1062 }],
    ['errno as a numeric string', { errno: '1062' }],
    ['code only', { code: 'ER_DUP_ENTRY' }],
  ])('recognises a duplicate from debug with %s and no sqlMessage', (_name, debug) => {
    const error = new ForgeSQLAPIError(DETAILS, forgeBody(debug));
    expect(classifySqlError(error).code).toBe('DUPLICATE');
    expect(classifySqlError(error).context['constraint']).toBeNull();
  });

  it('keeps recognising the older message-only wording', () => {
    expect(
      classifySqlError({ code: 'SQL_EXECUTION_ERROR', message: dupMessage('uq_acceptance_marker') })
        .context['constraint'],
    ).toBe('uq_acceptance_marker');
  });

  it('names the constraint without the table prefix and without the value', () => {
    const e = classifySqlError(
      new ForgeSQLAPIError(DETAILS, forgeBody(dupDebug(dupMessage('acceptance.PRIMARY', SECRET)))),
    );
    expect(e.context['constraint']).toBe('PRIMARY');
    expect(JSON.stringify([e.message, e.context])).not.toContain(SECRET);
  });
});

describe('classifySqlError: what must NOT become a duplicate', () => {
  it.each([
    [
      'unknown column (schema not migrated)',
      {
        code: 'ER_BAD_FIELD_ERROR',
        errno: 1054,
        sqlMessage: "Unknown column 'claim_token' in 'field list'",
      },
    ],
    [
      'missing table',
      { code: 'ER_NO_SUCH_TABLE', errno: 1146, sqlMessage: "Table 'acceptance' doesn't exist" },
    ],
    [
      'parse error',
      { code: 'ER_PARSE_ERROR', errno: 1064, sqlMessage: 'You have an error in your SQL syntax' },
    ],
    ['deadlock', { code: 'ER_LOCK_DEADLOCK', errno: 1213, sqlMessage: 'Deadlock found' }],
    [
      'a value that merely contains the digits',
      {
        code: 'ER_DATA_TOO_LONG',
        errno: 1406,
        sqlMessage: "Data too long for column 'note' at row 1062",
      },
    ],
  ])('4. %s stays a generic persistence failure', (_name, debug) => {
    const error = new ForgeSQLAPIError(DETAILS, forgeBody(debug));
    const e = classifySqlError(error);
    expect(e).toBeInstanceOf(PersistenceError);
    expect(e.code).toBe('UNEXPECTED');
    expect(e.context['constraint']).toBeUndefined();
  });

  it('keeps timeouts and a disabled app UNAVAILABLE', () => {
    expect(classifySqlError({ code: 'QUERY_TIMED_OUT', message: 'x' }).code).toBe('UNAVAILABLE');
    expect(classifySqlError({ code: 'APP_NOT_ENABLED', message: 'x' }).code).toBe('UNAVAILABLE');
  });

  it('5. identifies a different unique constraint as that constraint, never as the marker index', () => {
    for (const key of [
      'acceptance.uq_acceptance_request',
      'acceptance.uq_acceptance_cycle',
      'acceptance.PRIMARY',
    ]) {
      const e = classifySqlError(
        new ForgeSQLAPIError(DETAILS, forgeBody(dupDebug(dupMessage(key)))),
      );
      expect(e.code).toBe('DUPLICATE');
      expect(e.context['constraint']).toBe(key.split('.')[1]);
      expect(e.context['constraint']).not.toBe('uq_acceptance_marker');
    }
  });

  it('5b. a stored value that imitates the marker index cannot spoof the constraint name', () => {
    const spoof = "x' for key 'acceptance.uq_acceptance_marker";
    const e = classifySqlError(
      new ForgeSQLAPIError(DETAILS, forgeBody(dupDebug(dupMessage('acceptance.PRIMARY', spoof)))),
    );
    expect(e.context['constraint']).toBe('PRIMARY');
  });

  it('5c. an unparseable or unsafe key name is reported as unknown (null), never forwarded', () => {
    for (const sqlMessage of [
      "Duplicate entry 'v' for key ''",
      "Duplicate entry 'v' for key 'has space; DROP TABLE acceptance'",
      `Duplicate entry 'v' for key '${'a'.repeat(200)}'`,
      'Duplicate entry v without a key clause',
    ]) {
      const e = classifySqlError(new ForgeSQLAPIError(DETAILS, forgeBody(dupDebug(sqlMessage))));
      expect(e.code).toBe('DUPLICATE');
      expect(e.context['constraint']).toBeNull();
    }
  });
});

describe('classifySqlError: missing, malformed or hostile error details fail safely', () => {
  it.each([
    ['undefined', undefined],
    ['null', null],
    ['a string', 'boom'],
    ['a number', 1062],
    ['an empty object', {}],
    ['debug is null', { code: 'SQL_EXECUTION_ERROR', message: 'm', debug: null }],
    ['debug is a number', { code: 'SQL_EXECUTION_ERROR', message: 'm', debug: 1062 }],
    [
      'debug is an array',
      { code: 'SQL_EXECUTION_ERROR', message: 'm', debug: [1062, 'ER_DUP_ENTRY'] },
    ],
    [
      'debug.code is an object',
      { code: 'SQL_EXECUTION_ERROR', message: 'm', debug: { code: {}, errno: {} } },
    ],
    [
      'debug.errno is another number',
      { code: 'SQL_EXECUTION_ERROR', message: 'm', debug: { code: 'X', errno: 1054 } },
    ],
    ['context is a string', { code: 'SQL_EXECUTION_ERROR', message: 'm', context: 'debug' }],
    [
      'context.debug is a boolean',
      { code: 'SQL_EXECUTION_ERROR', message: 'm', context: { debug: true } },
    ],
    ['message is not a string', { code: 'SQL_EXECUTION_ERROR', message: ['Duplicate entry'] }],
  ])('%s is a generic failure, not a duplicate', (_name, raw) => {
    const e = classifySqlError(raw);
    expect(e).toBeInstanceOf(PersistenceError);
    expect(e.code).toBe('UNEXPECTED');
  });

  it('survives getters that throw and cyclic structures', () => {
    const cyclic: Record<string, unknown> = { code: 'SQL_EXECUTION_ERROR', message: 'm' };
    cyclic['debug'] = cyclic;
    cyclic['context'] = { debug: cyclic };
    const hostile = Object.defineProperty({ code: 'SQL_EXECUTION_ERROR' }, 'debug', {
      get() {
        throw new Error('boom');
      },
    });
    expect(classifySqlError(cyclic).code).toBe('UNEXPECTED');
    expect(classifySqlError(hostile).code).toBe('UNEXPECTED');
  });

  it('never forwards the driver message, sqlMessage or debug (they echo the stored value)', () => {
    const e = classifySqlError(
      new ForgeSQLAPIError(
        DETAILS,
        forgeBody(dupDebug(dupMessage('acceptance.uq_acceptance_marker', `Acme ${SECRET}`))),
      ),
    );
    const serialised = JSON.stringify([e.message, e.context]);
    expect(serialised).not.toContain(SECRET);
    expect(serialised).not.toContain('Acme');
    expect(serialised).not.toContain('sqlMessage');
  });
});

describe('createForgeSqlExecutor classifies the real Forge error on both paths', () => {
  beforeEach(() => {
    forge.execute.mockReset();
  });

  it('execute() rejects with a DUPLICATE that names the marker index', async () => {
    forge.execute.mockRejectedValue(
      new ForgeSQLAPIError(
        DETAILS,
        forgeBody(dupDebug(dupMessage('acceptance.uq_acceptance_marker'))),
      ),
    );
    const failure = await createForgeSqlExecutor()
      .execute('UPDATE acceptance SET request_marker = ?', ['A49FEACCBD87'])
      .then(
        () => null,
        (error: unknown) => error,
      );
    expect(failure).toBeInstanceOf(PersistenceError);
    expect(failure).toMatchObject({
      code: 'DUPLICATE',
      context: { constraint: 'uq_acceptance_marker' },
    });
  });

  it('query() rejects with the same classification', async () => {
    forge.execute.mockRejectedValue(
      new ForgeSQLAPIError(DETAILS, forgeBody({ code: 'ER_NO_SUCH_TABLE', errno: 1146 })),
    );
    const failure = await createForgeSqlExecutor()
      .query('SELECT 1', [])
      .then(
        () => null,
        (error: unknown) => error,
      );
    expect(failure).toMatchObject({ code: 'UNEXPECTED' });
  });
});
