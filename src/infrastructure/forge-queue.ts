import { Queue } from '@forge/events';

import type { RecomputeQueue } from '../application/ports';

/** Consumer module `recompute-consumer` listens to this queue (manifest). Name <= 36 chars. */
export const RECOMPUTE_QUEUE = 'recompute-queue';

/**
 * Forge async-events producer (`@forge/events` 3.x). Messages are small, versioned and carry only
 * identifiers. `push` throws a typed error (RateLimitError, PartialSuccessError, InvalidPayloadError,
 * PayloadTooBigError, InvocationLimitReachedError, InternalServerError...) on any refusal; nothing
 * is swallowed here, the callers decide (the ingest keeps the inbox row, the sweep re-pushes).
 *
 * Concurrency keys (documented: scoped to the installation, cap simultaneous runs per key):
 *  - one commitment never has two simultaneous recomputes;
 *  - event workers are capped so a burst of Jira events cannot exhaust Jira's rate limit.
 */
export function createForgeRecomputeQueue(): RecomputeQueue {
  const queue = new Queue({ key: RECOMPUTE_QUEUE });
  return {
    async enqueue(commitmentId, reason) {
      await queue.push({
        body: { v: 1, kind: 'COMMITMENT', commitmentId, reason },
        concurrency: { key: `commitment-${commitmentId}`, limit: 1 },
      });
    },
    async enqueueEvent(fingerprint) {
      await queue.push({
        body: { v: 1, kind: 'EVENT', fingerprint },
        concurrency: { key: 'jira-events', limit: 4 },
      });
    },
  };
}
