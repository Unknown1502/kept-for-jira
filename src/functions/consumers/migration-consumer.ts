import { migrationRunner } from '@forge/sql';

import { LAST_MIGRATION_KEY, recordRun } from '../../application/automation-record';
import { createForgeSqlExecutor } from '../../infrastructure/forge-sql/sql-executor';
import { SqlSettingsRepository } from '../../infrastructure/forge-sql/ledger-repositories';
import { runMigrations } from '../../infrastructure/forge-sql/migrations';
import { nowInstant } from '../deps';

/**
 * Async-event consumer for `schema-migration-queue`. Throws on failure so the platform
 * redelivers the event (at-least-once). Safe to run repeatedly: every DDL is idempotent.
 */
export async function runMigration(): Promise<void> {
  const applied = await runMigrations(migrationRunner);
  console.info(JSON.stringify({ event: 'migrations.applied', applied }));
  // Evidence for the Automation Center. Best effort: the migration itself already succeeded.
  await recordRun(
    new SqlSettingsRepository(createForgeSqlExecutor()),
    LAST_MIGRATION_KEY,
    nowInstant(),
    { applied: applied.length },
  );
}
