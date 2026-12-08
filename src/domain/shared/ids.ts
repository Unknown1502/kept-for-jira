import { validationError } from './domain-error';
import { err, ok } from './result';
import type { Result } from './result';

/**
 * Identifiers are UUIDs stored as lowercase canonical `CHAR(36)` strings (ADR 0002): Forge SQL
 * returns binary types as strings with an unspecified encoding, so BINARY(16) would put an
 * opaque conversion on every query. Random v4 ids also avoid the AUTO_INCREMENT hotspot problem.
 */
declare const uuidBrand: unique symbol;
export type Uuid = string & { readonly [uuidBrand]: true };
export type CommitmentId = Uuid;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function parseUuid(input: string, field = 'id'): Result<Uuid> {
  if (!UUID_RE.test(input)) {
    return err(validationError(field, 'Expected a lowercase canonical UUID.'));
  }
  return ok(input as Uuid);
}

/** Produced by infrastructure (crypto.randomUUID); the domain only validates what it is given. */
export type IdGenerator = () => string;
