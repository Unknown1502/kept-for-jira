import { ingestJiraEvent } from '../../application/event-pipeline';
import type { SubscribedEvent } from '../../application/jira-events';
import { createDeps } from '../deps';

/**
 * One handler per subscribed Jira event (manifest `trigger` modules). The event name is fixed by
 * the wiring, never read from the payload. The handler only validates, stores durably and queues:
 * Jira is never called here, so a trigger always finishes fast.
 *
 * If the queue refuses the event the inbox row is kept (state PENDING) and the handler THROWS so
 * the failure is visible in the Forge logs; the daily sweep pushes the stored event again.
 */
function handlerFor(event: SubscribedEvent): (payload: unknown) => Promise<void> {
  return async (payload) => {
    const deps = await createDeps({ invokerAccountId: null });
    const result = await ingestJiraEvent(deps, event, payload);
    if (result.kind === 'QUEUE_FAILED') {
      throw new Error(
        'The event was stored but could not be queued; the daily repair will retry it.',
      );
    }
  };
}

export const issueUpdated = handlerFor('avi:jira:updated:issue');
export const issueDeleted = handlerFor('avi:jira:deleted:issue');
export const versionUpdated = handlerFor('avi:jira:updated:version');
export const versionReleased = handlerFor('avi:jira:released:version');
export const versionUnreleased = handlerFor('avi:jira:unreleased:version');
export const versionDeleted = handlerFor('avi:jira:deleted:version');
export const versionMerged = handlerFor('avi:jira:merged:version');
