import { runPersonalDataReport } from '../../application/personal-data-report';
import { createPrivacyReporter } from '../../infrastructure/forge-privacy';
import {
  SqlAccountRegistry,
  SqlPersonalDataStore,
} from '../../infrastructure/forge-sql/personal-data-store';
import { createForgeSqlExecutor } from '../../infrastructure/forge-sql/sql-executor';
import { createLogger, nowInstant } from '../deps';

/**
 * Daily personal-data report (ADR 0024): register stored account IDs, report the ones due to
 * Atlassian, erase closed accounts. A failed run marks nothing, so the next daily run retries.
 * A failure is thrown after it is logged so the platform records the invocation as failed.
 */
export async function personalDataReport(): Promise<void> {
  const executor = createForgeSqlExecutor();
  const logger = createLogger();
  const summary = await runPersonalDataReport({
    clock: { now: nowInstant },
    logger,
    store: new SqlPersonalDataStore(executor),
    registry: new SqlAccountRegistry(executor),
    reporter: createPrivacyReporter(),
  });
  if (summary.failed)
    throw new Error('Personal-data report did not complete; it is retried tomorrow.');
}
