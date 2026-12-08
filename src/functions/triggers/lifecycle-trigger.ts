import { Queue } from '@forge/events';

const QUEUE_NAME = 'schema-migration-queue';

/** Install/upgrade trigger: hand the migration to an async consumer (up to 15 min budget). */
export async function enqueueMigration(): Promise<void> {
  await new Queue({ key: QUEUE_NAME }).push({ body: { reason: 'lifecycle' } });
}
