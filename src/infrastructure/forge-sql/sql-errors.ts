import { PersistenceError } from '../../application/errors';

/** Wording of a duplicate in the top-level `message` / `code` (older drivers, SQLite in tests). */
const DUPLICATE_RE = /duplicate entry|er_dup_entry|\b1062\b|unique constraint|duplicate key/i;
const UNAVAILABLE_CODES: ReadonlySet<string> = new Set(['QUERY_TIMED_OUT', 'APP_NOT_ENABLED']);

const DUPLICATE_SQL_CODE = 'ER_DUP_ENTRY';
const DUPLICATE_ERRNO = 1062;
/** The failed key is the LAST clause of a duplicate message; a stored value cannot move it. */
const KEY_CLAUSE_RE = /for key '([^']*)'\s*$/i;
const CONSTRAINT_NAME_RE = /^[A-Za-z0-9_$]{1,64}$/;
const MAX_MESSAGE_TAIL = 400;

/** Reads a property without trusting the value to exist, be an object or have a safe getter. */
function read(source: unknown, name: string): unknown {
  if (typeof source !== 'object' || source === null) return undefined;
  try {
    return (source as Record<string, unknown>)[name];
  } catch {
    return undefined;
  }
}

function field(error: unknown, name: string): string {
  const value = read(error, name);
  return typeof value === 'string' ? value : '';
}

type Driver = Readonly<Record<string, unknown>>;

/**
 * The SQL driver detail. Atlassian documents it as `error.debug`; the installed `ForgeSQLAPIError`
 * keeps only code/message/suggestion/context and folds every other body field into `context`, so
 * at runtime it is `error.context.debug`. Only an object counts; anything else is ignored.
 */
function driverDetail(error: unknown): Driver | null {
  for (const candidate of [read(error, 'debug'), read(read(error, 'context'), 'debug')]) {
    if (typeof candidate === 'object' && candidate !== null && !Array.isArray(candidate)) {
      return candidate as Driver;
    }
  }
  return null;
}

function errnoOf(detail: Driver): number | null {
  const errno = read(detail, 'errno');
  if (typeof errno === 'number' && Number.isInteger(errno)) return errno;
  if (typeof errno === 'string' && /^\d{1,6}$/.test(errno.trim())) return Number(errno.trim());
  return null;
}

/** 'DUPLICATE' or 'OTHER' when the driver states a code or errno; null when it states neither. */
function driverVerdict(detail: Driver | null): 'DUPLICATE' | 'OTHER' | null {
  if (detail === null) return null;
  const code = read(detail, 'code');
  const errno = errnoOf(detail);
  if (code === DUPLICATE_SQL_CODE || errno === DUPLICATE_ERRNO) return 'DUPLICATE';
  if ((typeof code === 'string' && code !== '') || errno !== null) return 'OTHER';
  return null;
}

/**
 * The name of the unique key that refused the write, or null when it is not stated or not a plain
 * identifier. Only the identifier is returned (never the stored value that precedes it).
 */
function constraintName(error: unknown, detail: Driver | null): string | null {
  for (const candidate of [read(detail, 'sqlMessage'), read(error, 'message')]) {
    if (typeof candidate !== 'string') continue;
    const match = KEY_CLAUSE_RE.exec(candidate.slice(-MAX_MESSAGE_TAIL));
    if (match === null) continue;
    const name = (match[1] ?? '').split('.').pop() ?? '';
    return CONSTRAINT_NAME_RE.test(name) ? name : null;
  }
  return null;
}

/**
 * Maps a driver / Forge SQL failure to a `PersistenceError`. The original message is NOT forwarded:
 * a duplicate-key message embeds the key value and a failed statement can echo bound parameters
 * (ARR, free text), neither of which may reach logs or users. Only the Forge error code is kept,
 * and for a duplicate the NAME of the failed unique key (`context.constraint`, null if unknown), so
 * a caller can tell which constraint refused the write.
 *
 * Forge reports a duplicate key as `{ code: 'SQL_EXECUTION_ERROR', message: 'Unknown SQL execution
 * error', debug: { code: 'ER_DUP_ENTRY', errno: 1062, sqlMessage, sqlState } }`, which the
 * installed `ForgeSQLAPIError` exposes as `error.context.debug` (see `driverDetail`). When the
 * driver states a code or errno it is authoritative; otherwise the older wording is matched. A miss
 * degrades to UNEXPECTED, which still fails the operation, so it can never be mistaken for success.
 * The raw error has not yet been captured on a live site: docs/ATLASSIAN_VERIFICATION.md.
 */
export function classifySqlError(error: unknown): PersistenceError {
  const code = field(error, 'code');
  const context = { sqlCode: code === '' ? null : code };
  const detail = driverDetail(error);
  const verdict = driverVerdict(detail);
  const isDuplicate =
    verdict === null
      ? DUPLICATE_RE.test(`${field(error, 'message')} ${code}`)
      : verdict === 'DUPLICATE';
  if (isDuplicate) {
    return new PersistenceError('DUPLICATE', 'A record with this key already exists.', {
      ...context,
      constraint: constraintName(error, detail),
    });
  }
  if (UNAVAILABLE_CODES.has(code)) {
    return new PersistenceError('UNAVAILABLE', 'The database is temporarily unavailable.', context);
  }
  return new PersistenceError('UNEXPECTED', 'The database operation failed.', context);
}
