import type {
  AcceptanceGateway,
  DeliveryFactsProvider,
  IssueDirectory,
  IssuePropertyWriter,
  OwnerNotifier,
  RecomputeQueue,
} from '../application/ports';
import type { IsoInstant } from '../domain/shared/dates';

/**
 * Honest stand-ins for integrations that later slices deliver (Jira reader, comment notifier,
 * entity-property writer, JSM acceptance, recompute queue). None of them pretends to succeed:
 * each either reports "not connected" or fails, so no code path can show a made-up Jira fact,
 * a "sent" notification or a created request.
 */

export class NotConnectedError extends Error {
  constructor(readonly integration: string) {
    super(`${integration} is not connected in this build.`);
    this.name = 'NotConnectedError';
  }
}

export function createNotConnectedFacts(now: () => IsoInstant): DeliveryFactsProvider {
  return {
    read(links) {
      const fetchedAt = now();
      if (links.length === 0) {
        // Truthfully nothing is linked: the evaluator decides UNPLANNED / UNKNOWN from that.
        return Promise.resolve({ outcome: 'AVAILABLE', fetchedAt, issues: [], throughput: null });
      }
      return Promise.resolve({
        outcome: 'UNAVAILABLE',
        fetchedAt,
        reason: 'FETCH_FAILED',
        detail: 'The Jira delivery reader is not connected in this build.',
      });
    },
  };
}

export const notConnectedIssues: IssueDirectory = {
  resolve: () => Promise.resolve({ ok: false, reason: 'FETCH_FAILED' }),
};

export const notConnectedNotifier: OwnerNotifier = {
  notifyOwner: () => Promise.resolve({ delivered: false, reason: 'NOT_CONNECTED' }),
};

export const notConnectedPropertyWriter: IssuePropertyWriter = {
  write: () => Promise.reject(new NotConnectedError('Issue property writer')),
};

export const notConnectedAcceptanceGateway: AcceptanceGateway = {
  createRequest: () => Promise.reject(new NotConnectedError('JSM acceptance')),
};

export const notConnectedQueue: RecomputeQueue = {
  enqueue: () => Promise.reject(new NotConnectedError('Recompute queue')),
  enqueueEvent: () => Promise.reject(new NotConnectedError('Recompute queue')),
};
