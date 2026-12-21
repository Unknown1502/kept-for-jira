import type { SchemaReadiness } from '../../application/ports';

/** The slice of `@forge/sql`'s `migrationRunner` this module needs (a fake in tests). */
export interface MigrationLister {
  list(): Promise<readonly { readonly name: string }[]>;
}

/**
 * The migrations the JSM dispatch path cannot run without (ADR 0023): the four claim columns and the
 * UNIQUE marker index. v018 is mandatory: with no unique index nothing stops two attempts from
 * holding the same marker, and there is no application-only fallback.
 */
export const DISPATCH_MIGRATIONS: readonly string[] = [
  'v014_add_acceptance_claim_token',
  'v015_add_acceptance_claim_expires',
  'v016_add_acceptance_attempt_count',
  'v017_add_acceptance_request_marker',
  'v018_unique_acceptance_request_marker',
];

/**
 * Fails closed. "Ready" is claimed only when the platform's own migration ledger lists every required
 * migration as applied; an unreadable ledger (the table is missing before the first migration, a
 * transient error, a timeout) is "not ready". Only a positive answer is remembered, and only for the
 * lifetime of this object (one invocation), so a migration that lands later is picked up by the next one.
 */
export function createSchemaReadiness(
  runner: MigrationLister,
  required: readonly string[] = DISPATCH_MIGRATIONS,
): SchemaReadiness {
  let ready = false;
  return {
    async dispatchReady() {
      if (ready) return true;
      try {
        const applied = new Set((await runner.list()).map((m) => m.name));
        ready = required.every((name) => applied.has(name));
      } catch {
        ready = false;
      }
      return ready;
    },
  };
}
