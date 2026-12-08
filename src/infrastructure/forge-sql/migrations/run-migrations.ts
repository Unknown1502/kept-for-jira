import { MIGRATIONS } from './definitions';
import type { MigrationDefinition } from './definitions';

/** The slice of `@forge/sql`'s `migrationRunner` this module depends on (enables a fake in tests). */
export interface MigrationRunnerLike {
  enqueue(name: string, statement: string): MigrationRunnerLike;
  run(): Promise<string[]>;
}

export interface RunMigrationsOptions {
  /** Total time budget for retrying a failing `run()`. Default 60s (Forge guidance). */
  readonly deadlineMs?: number;
  /** Delay between attempts. Default 2s. */
  readonly backoffMs?: number;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly migrations?: readonly MigrationDefinition[];
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/**
 * Enqueues every migration (the runner de-duplicates by name, so repeated calls on the
 * module-level singleton are safe) and runs it once, retrying transient failures until the
 * deadline. After the deadline the last error is thrown so the async-event consumer fails and
 * the platform retries delivery. Returns the names applied by the successful attempt.
 */
export async function runMigrations(
  runner: MigrationRunnerLike,
  options: RunMigrationsOptions = {},
): Promise<string[]> {
  const deadlineMs = options.deadlineMs ?? 60_000;
  const backoffMs = options.backoffMs ?? 2_000;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? defaultSleep;
  const migrations = options.migrations ?? MIGRATIONS;

  for (const m of migrations) runner.enqueue(m.name, m.statement);

  const startedAt = now();
  for (;;) {
    try {
      return await runner.run();
    } catch (error) {
      if (now() - startedAt + backoffMs >= deadlineMs) throw error;
      await sleep(backoffMs);
    }
  }
}
