import { migrationRunner } from '@forge/sql';

import { runMigrations } from '../../infrastructure/forge-sql/migrations';

/**
 * Async-event consumer for `schema-migration-queue`. Throws on failure so the platform
 * redelivers the event (at-least-once). Safe to run repeatedly: every DDL is idempotent.
 */
export async function runMigration(): Promise<void> {
  const applied = await runMigrations(migrationRunner);
  console.info(JSON.stringify({ event: 'migrations.applied', applied }));
}
