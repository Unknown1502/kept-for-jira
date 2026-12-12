import { InvocationError, InvocationErrorCode } from '@forge/events';

import { processQueueMessage } from '../../application/event-pipeline';
import { createDeps } from '../deps';

interface AsyncEvent {
  readonly body?: unknown;
  readonly retryContext?: { readonly retryCount?: number };
}

/**
 * Async-events consumer for `recompute-queue`.
 *  - DONE / DUPLICATE: return normally (the event is acknowledged).
 *  - Transient failure: return `InvocationError` with a backoff (documented contract; capped at
 *    900 s by the platform, reason FUNCTION_UPSTREAM_RATE_LIMITED for Jira throttling).
 *  - Permanent failure: log and return normally. Retrying an invalid or exhausted event forever
 *    would only burn invocations; the inbox row records the final outcome.
 * An unexpected exception propagates, which the platform treats as an app error and redelivers.
 */
export async function handler(event: AsyncEvent): Promise<InvocationError | undefined> {
  const deps = await createDeps({ invokerAccountId: null });
  const outcome = await processQueueMessage(deps, event.body, {
    retryCount: event.retryContext?.retryCount ?? 0,
  });
  if (outcome.kind === 'RETRY') {
    return new InvocationError({
      retryAfter: outcome.retryAfterSeconds,
      retryReason: outcome.reason.includes('RATE_LIMITED')
        ? InvocationErrorCode.FUNCTION_UPSTREAM_RATE_LIMITED
        : InvocationErrorCode.FUNCTION_RETRY_REQUEST,
    });
  }
  return undefined;
}
