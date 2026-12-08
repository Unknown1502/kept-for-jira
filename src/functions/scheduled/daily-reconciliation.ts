import { Queue } from '@forge/events';

const QUEUE_NAME = 'schema-migration-queue';

/**
 * Daily fallback: re-enqueue the (idempotent) migration so an installation whose
 * install/upgrade event was missed or failed still converges. Later slices add the
 * evaluation sweep here.
 */
export async function dailyReconciliation(): Promise<void> {
  await new Queue({ key: QUEUE_NAME }).push({ body: { reason: 'daily-reconciliation' } });
}
