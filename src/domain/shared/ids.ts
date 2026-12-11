import { validationError } from './domain-error';
import { sha256Hex } from './hash';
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

/**
 * Stable id derived from a seed (name-based, SHA-256). Used where the same logical record must get
 * the same id on every attempt (idempotent evaluation/audit rows, seeded demo data), so a replayed
 * event cannot create a second row.
 */
export function deterministicUuid(seed: string): Uuid {
  const hex = sha256Hex(seed);
  const variant = ((Number.parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(18, 20)}-${hex.slice(20, 32)}` as Uuid;
}
