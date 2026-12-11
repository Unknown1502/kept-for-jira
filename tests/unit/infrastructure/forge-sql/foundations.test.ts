import { describe, expect, it } from 'vitest';

import { PersistenceError } from '../../../../src/application/errors';
import {
  parseAuditEvent,
  serializeAuditEvent,
} from '../../../../src/infrastructure/forge-sql/audit-codec';
import {
  instantToSql,
  minorUnitsToSql,
  RowReader,
} from '../../../../src/infrastructure/forge-sql/row-reader';
import { classifySqlError } from '../../../../src/infrastructure/forge-sql/sql-errors';
import { createAuditEvent } from '../../../../src/domain/audit/audit-event';
import { instant } from '../../../helpers/builders';
import { parseMinorUnits } from '../../../../src/domain/shared/money';

describe('classifySqlError', () => {
  it.each([
    ["Duplicate entry 'abc' for key 'PRIMARY'", 'DUPLICATE'],
    ['ER_DUP_ENTRY: something', 'DUPLICATE'],
    ['UNIQUE constraint failed: commitment.id', 'DUPLICATE'],
    ['Error 1062: dup', 'DUPLICATE'],
    ['syntax error near x', 'UNEXPECTED'],
  ])('maps %j to %s', (message, code) => {
    expect(classifySqlError({ code: 'SQL_EXECUTION_ERROR', message }).code).toBe(code);
  });

  it.each(['QUERY_TIMED_OUT', 'APP_NOT_ENABLED'])('maps %s to UNAVAILABLE', (sqlCode) => {
    expect(classifySqlError({ code: sqlCode, message: 'x' }).code).toBe('UNAVAILABLE');
  });

  it('never forwards the driver message (it can echo ARR or free text)', () => {
    const e = classifySqlError({
      code: 'SQL_EXECUTION_ERROR',
      message: "Duplicate entry 'Acme secret title 24000000' for key 'PRIMARY'",
    });
    expect(e).toBeInstanceOf(PersistenceError);
    expect(JSON.stringify([e.message, e.context])).not.toContain('24000000');
    expect(JSON.stringify([e.message, e.context])).not.toContain('Acme');
  });

  it('tolerates non-error throwables', () => {
    expect(classifySqlError(undefined).code).toBe('UNEXPECTED');
    expect(classifySqlError('boom').code).toBe('UNEXPECTED');
  });
});

describe('row reader and codecs', () => {
  const row = {
    s: 'hello',
    n: 7,
    ns: '42',
    big: '9007199254740991',
    b1: 1,
    b0: '0',
    d: '2026-12-12',
    t: '2026-12-12 09:30:00.123',
    t2: '2026-12-12 09:30:00',
    u: '3f2b8c1e-5d4a-4c6b-9e1f-0a2b3c4d5e6f',
    e: 'AT_RISK',
    nul: null,
  };
  const r = new RowReader('t', row);

  it('reads every scalar kind from the shapes Forge SQL returns', () => {
    expect(r.string('s')).toBe('hello');
    expect(r.int('n')).toBe(7);
    expect(r.int('ns')).toBe(42);
    expect(r.money('big')).toBe(9_007_199_254_740_991);
    expect(r.bool('b1')).toBe(true);
    expect(r.bool('b0')).toBe(false);
    expect(r.date('d')).toBe('2026-12-12');
    expect(r.instant('t')).toBe('2026-12-12T09:30:00.123Z');
    expect(r.instant('t2')).toBe('2026-12-12T09:30:00.000Z');
    expect(r.uuid('u')).toBe(row.u);
    expect(r.oneOf('e', ['AT_RISK', 'WATCH'] as const)).toBe('AT_RISK');
    expect(r.stringOrNull('nul')).toBeNull();
    expect(r.dateOrNull('missing')).toBeNull();
    expect(r.instantOrNull('nul')).toBeNull();
  });

  it('round-trips instants and money', () => {
    expect(instantToSql(instant('2026-12-12T09:30:00.123Z'))).toBe('2026-12-12 09:30:00.123');
    const m = parseMinorUnits(9_007_199_254_740_991);
    if (!m.ok) throw new Error('fixture');
    expect(minorUnitsToSql(m.value)).toBe('9007199254740991');
  });

  it.each([
    ['string', () => r.string('n')],
    ['int', () => r.int('s')],
    ['bool', () => r.bool('n')],
    ['uuid', () => r.uuid('s')],
    ['money', () => r.money('s')],
    ['date', () => r.date('t')],
    ['instant', () => r.instant('d')],
    ['oneOf', () => r.oneOf('s', ['A', 'B'] as const)],
  ])('rejects a corrupt %s with table and column only', (_name, read) => {
    let caught: unknown;
    try {
      read();
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(PersistenceError);
    const e = caught as PersistenceError;
    expect(e.code).toBe('CORRUPT_ROW');
    expect(Object.keys(e.context).sort()).toEqual(['column', 'table']);
    expect(e.message).not.toContain('hello');
  });

  it('rejects an impossible date and an over-long string', () => {
    expect(() => new RowReader('t', { d: '2026-02-30' }).date('d')).toThrow(PersistenceError);
    expect(() => new RowReader('t', { s: 'x'.repeat(10) }).string('s', 5)).toThrow(
      PersistenceError,
    );
  });
});

describe('outbox audit codec', () => {
  const built = createAuditEvent({
    id: '3f2b8c1e-5d4a-4c6b-9e1f-0a2b3c4d5e6f',
    commitmentId: '4f2b8c1e-5d4a-4c6b-9e1f-0a2b3c4d5e6f',
    type: 'COMMITMENT_UPDATED',
    actor: 'acct-1',
    at: instant('2026-12-12T09:30:00.000Z'),
    before: { arr: 1 },
    after: { arr: 2 },
    correlationId: 'corr-1',
  });
  if (!built.ok) throw new Error('fixture');

  it('round-trips an event and keeps the id as the first key', () => {
    const json = serializeAuditEvent(built.value);
    expect(json.startsWith(`{"id":"${built.value.id}"`)).toBe(true);
    expect(parseAuditEvent(json, built.value.commitmentId ?? '')).toEqual(built.value);
  });

  it.each(['not json', '[]', '{"id":"x"}', JSON.stringify({ ...built.value, type: 'NOPE' })])(
    'rejects malformed outbox value %#',
    (json) => {
      expect(() => parseAuditEvent(json, 'cid')).toThrow(PersistenceError);
    },
  );
});
