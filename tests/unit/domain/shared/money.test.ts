import { describe, expect, it } from 'vitest';

import {
  addMinorUnits,
  currencyExponent,
  formatMinorUnits,
  isValidCurrencyCode,
  parseMinorUnits,
  sumMinorUnits,
} from '../../../../src/domain/shared/money';

describe('parseMinorUnits (ARR is integer minor units, never a float)', () => {
  it('accepts non-negative safe integers, including zero', () => {
    expect(parseMinorUnits(0)).toEqual({ ok: true, value: 0 });
    expect(parseMinorUnits(25_000_000)).toEqual({ ok: true, value: 25_000_000 });
    expect(parseMinorUnits(Number.MAX_SAFE_INTEGER).ok).toBe(true);
  });

  it('accepts a digit-only string, because Forge SQL returns BIGINT as a string', () => {
    expect(parseMinorUnits('25000000')).toEqual({ ok: true, value: 25_000_000 });
    expect(parseMinorUnits('0')).toEqual({ ok: true, value: 0 });
  });

  it.each([
    1.5,
    -1,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.MAX_SAFE_INTEGER + 1,
    '12.5',
    '-3',
    '1e3',
    ' 5',
    '',
    '9007199254740993', // a BIGINT string above 2^53 must not be silently rounded
    null,
    undefined,
    {},
    true,
  ])('rejects %j', (input) => {
    expect(parseMinorUnits(input).ok).toBe(false);
  });
});

describe('integer arithmetic', () => {
  const m = (n: number) => {
    const r = parseMinorUnits(n);
    if (!r.ok) throw new Error('bad fixture');
    return r.value;
  };

  it('adds exactly (no 0.1 + 0.2 style drift)', () => {
    expect(addMinorUnits(m(10), m(20))).toEqual({ ok: true, value: 30 });
    expect(sumMinorUnits([m(1), m(2), m(3)])).toEqual({ ok: true, value: 6 });
    expect(sumMinorUnits([])).toEqual({ ok: true, value: 0 });
  });

  it('fails loudly on overflow instead of returning an imprecise total', () => {
    expect(addMinorUnits(m(Number.MAX_SAFE_INTEGER), m(1)).ok).toBe(false);
    expect(sumMinorUnits([m(Number.MAX_SAFE_INTEGER), m(1)]).ok).toBe(false);
  });
});

describe('currency handling (installation-level display only, no conversion)', () => {
  it('validates ISO-4217-shaped codes that the runtime knows', () => {
    expect(isValidCurrencyCode('USD')).toBe(true);
    expect(isValidCurrencyCode('EUR')).toBe(true);
    expect(isValidCurrencyCode('usd')).toBe(false);
    expect(isValidCurrencyCode('US')).toBe(false);
    expect(isValidCurrencyCode('XXXX')).toBe(false);
    expect(isValidCurrencyCode('')).toBe(false);
  });

  it('knows each currency exponent', () => {
    expect(currencyExponent('USD')).toBe(2);
    expect(currencyExponent('JPY')).toBe(0);
    expect(currencyExponent('KWD')).toBe(3);
  });

  it('formats minor units without floating-point division', () => {
    const usd = parseMinorUnits(12_345_678);
    const jpy = parseMinorUnits(5_000);
    if (!usd.ok || !jpy.ok) throw new Error('bad fixture');
    expect(formatMinorUnits(usd.value, 'USD')).toBe('$123,456.78');
    expect(formatMinorUnits(jpy.value, 'JPY')).toBe('¥5,000');
  });

  it('formats a value beyond float precision exactly', () => {
    const big = parseMinorUnits(Number.MAX_SAFE_INTEGER);
    if (!big.ok) throw new Error('bad fixture');
    expect(formatMinorUnits(big.value, 'USD')).toBe('$90,071,992,547,409.91');
  });
});
