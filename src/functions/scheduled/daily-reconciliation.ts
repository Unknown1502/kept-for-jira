import { Queue } from '@forge/events';

import { dailySweep } from '../../application/sweep';
import { createDeps } from '../deps';

const QUEUE_NAME = 'schema-migration-queue';

/**
 * Daily reconciliation, in this order:
 *  1. re-enqueue the (idempotent) migration so an installation whose install/upgrade event was
 *     missed or failed still converges;
 *  2. run the sweep: it first copies any audit event stranded in the outbox (ADR 0006), then
 *     re-evaluates every open commitment so time-based transitions happen without an event.
 * A sweep failure is thrown after step 1 so the platform records it; it never blocks the migration.
 */
export async function dailyReconciliation(): Promise<void> {
  await new Queue({ key: QUEUE_NAME }).push({ body: { reason: 'daily-reconciliation' } });
  const deps = await createDeps({ invokerAccountId: null });
  await dailySweep(deps, deps.ids());
}
