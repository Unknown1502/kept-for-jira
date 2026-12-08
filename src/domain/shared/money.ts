import { validationError } from './domain-error';
import { err, ok } from './result';
import type { Result } from './result';

/**
 * ARR is stored and computed as integer minor currency units (cents). Floats never touch money.
 * One installation-level currency is used for display only; mixed currencies are rejected upstream
 * (CSV import) rather than converted. No accounting or revenue-recognition logic lives here.
 */

declare const minorUnitsBrand: unique symbol;
export type MinorUnits = number & { readonly [minorUnitsBrand]: true };

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

/**
 * Accepts a non-negative safe integer, or a digit-only string (Forge SQL returns BIGINT as a
 * string). A string above 2^53 - 1 is rejected rather than silently rounded.
 */
export function parseMinorUnits(value: unknown): Result<MinorUnits> {
  if (typeof value === 'number') {
    if (Number.isSafeInteger(value) && value >= 0) return ok(value as MinorUnits);
    return err(validationError('arr', 'ARR must be a non-negative whole number of minor units.'));
  }
  if (typeof value === 'string' && /^\d+$/.test(value)) {
    if (BigInt(value) <= MAX_SAFE) return ok(Number(value) as MinorUnits);
    return err(validationError('arr', 'ARR exceeds the supported range.'));
  }
  return err(validationError('arr', 'ARR must be a non-negative whole number of minor units.'));
}

export function addMinorUnits(a: MinorUnits, b: MinorUnits): Result<MinorUnits> {
  const total = a + b;
  if (!Number.isSafeInteger(total)) {
    return err(validationError('arr', 'ARR total exceeds the supported range.'));
  }
  return ok(total as MinorUnits);
}

export function sumMinorUnits(values: readonly MinorUnits[]): Result<MinorUnits> {
  let total = 0 as MinorUnits;
  for (const v of values) {
    const next = addMinorUnits(total, v);
    if (!next.ok) return next;
    total = next.value;
  }
  return ok(total);
}

export function isValidCurrencyCode(code: string): boolean {
  if (!/^[A-Z]{3}$/.test(code)) return false;
  try {
    return Intl.supportedValuesOf('currency').includes(code);
  } catch {
    return false;
  }
}

export function currencyExponent(code: string): number {
  return (
    new Intl.NumberFormat('en-US', { style: 'currency', currency: code }).resolvedOptions()
      .maximumFractionDigits ?? 2
  );
}

/** Display only. Splits with integer maths and hands Intl an exact decimal string. */
export function formatMinorUnits(amount: MinorUnits, currency: string, locale = 'en-US'): string {
  const exponent = currencyExponent(currency);
  const digits = String(amount).padStart(exponent + 1, '0');
  const whole = digits.slice(0, digits.length - exponent);
  const fraction = exponent === 0 ? '' : `.${digits.slice(digits.length - exponent)}`;
  return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(
    `${whole}${fraction}` as `${number}`,
  );
}
