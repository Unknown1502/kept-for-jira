import { PersistenceError } from '../../application/errors';

const DUPLICATE_RE = /duplicate entry|er_dup_entry|\b1062\b|unique constraint|duplicate key/i;
const UNAVAILABLE_CODES: ReadonlySet<string> = new Set(['QUERY_TIMED_OUT', 'APP_NOT_ENABLED']);

function field(error: unknown, name: string): string {
  if (typeof error !== 'object' || error === null) return '';
  const value = (error as Record<string, unknown>)[name];
  return typeof value === 'string' ? value : '';
}

/**
 * Maps a driver / Forge SQL failure to a `PersistenceError`. The original message is NOT forwarded:
 * a duplicate-key message embeds the key value and a failed statement can echo bound parameters
 * (ARR, free text), neither of which may reach logs or users. Only the Forge error code is kept.
 *
 * The duplicate-key wording is matched by pattern because Forge's exact error shape for it has not
 * been verified against a live site (docs/ATLASSIAN_VERIFICATION.md); a miss degrades to
 * UNEXPECTED, which still fails the operation, so it can never be mistaken for success.
 */
export function classifySqlError(error: unknown): PersistenceError {
  const code = field(error, 'code');
  const haystack = `${field(error, 'message')} ${code}`;
  const context = { sqlCode: code === '' ? null : code };
  if (DUPLICATE_RE.test(haystack)) {
    return new PersistenceError('DUPLICATE', 'A record with this key already exists.', context);
  }
  if (UNAVAILABLE_CODES.has(code)) {
    return new PersistenceError('UNAVAILABLE', 'The database is temporarily unavailable.', context);
  }
  return new PersistenceError('UNEXPECTED', 'The database operation failed.', context);
}
