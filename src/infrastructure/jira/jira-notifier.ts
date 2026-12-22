import type { Logger, OwnerNotification, OwnerNotifier } from '../../application/ports';
import { isErasedAccount } from '../../domain/privacy/personal-data';
import { asRecord, withRetry } from './jira-gateway';
import type { JiraGateway, Sleep } from './jira-gateway';

/** Atlassian account ids: e.g. `5b10ac8d82e05b22cc7d4ef5` or `712020:0a4b...`. Nothing else is mentioned. */
const ACCOUNT_RE = /^[0-9a-zA-Z:_-]{1,128}$/;
const PAGE = 100;

const HEADLINE: Readonly<Record<OwnerNotification['kind'], string>> = {
  WORSENED: 'a customer commitment needs attention',
  RECOVERED: 'a customer commitment is back on track',
};

function label(status: string): string {
  return status.toLowerCase().replace(/_/g, ' ');
}

function text(value: string, marks?: readonly { type: string }[]): Record<string, unknown> {
  return { type: 'text', text: value, ...(marks === undefined ? {} : { marks }) };
}

/**
 * The comment: an @mention of the owner, the customer, reference and title, the transition, the
 * dates, the engine's explanation and next action, and a marker line. NO ARR and nothing else
 * from the ledger. Built from typed nodes only (user text is only ever a text node).
 */
export function buildCommentBody(n: OwnerNotification): Record<string, unknown> {
  const forecast = n.forecastDate ?? 'no forecast';
  return {
    type: 'doc',
    version: 1,
    content: [
      {
        type: 'paragraph',
        content: [
          { type: 'mention', attrs: { id: n.ownerAccountId } },
          text(` ${HEADLINE[n.kind]}.`),
        ],
      },
      {
        type: 'paragraph',
        content: [text(`${n.customerName} · ${n.reference} — ${n.title}`, [{ type: 'strong' }])],
      },
      {
        type: 'paragraph',
        content: [
          text(
            `Status: ${label(n.fromStatus)} → ${label(n.toStatus)}. Promised ${n.dueDate}; forecast ${forecast}.`,
          ),
        ],
      },
      { type: 'paragraph', content: [text(n.explanation)] },
      { type: 'paragraph', content: [text(`Next action: ${label(n.nextAction)}.`)] },
      { type: 'paragraph', content: [text(`Kept ref ${n.notificationKey}`, [{ type: 'code' }])] },
    ],
  };
}

/**
 * Posts owner notifications as Jira comments (scope `write:jira-work`, already granted).
 *
 * Delivery guarantee (honest): AT-LEAST-ONCE with reconciliation. Jira offers no idempotency key for
 * comments, so before every post the notifier looks for the notification's marker among the issue's
 * latest 100 comments; a comment that landed before a crash/timeout is found and reused, never
 * duplicated. Residual window: a comment posted but not yet visible to the listing, or more than 100
 * newer comments on the issue, could allow one duplicate. If the listing itself fails the notifier
 * THROWS instead of posting blind.
 */
export function createJiraOwnerNotifier(options: {
  readonly gateway: JiraGateway;
  readonly sleep: Sleep;
  readonly logger: Logger;
}): OwnerNotifier {
  const { gateway, sleep, logger } = options;

  async function findExisting(issue: string, marker: string): Promise<string | null> {
    let startAt = 0;
    for (let page = 0; page < 2; page += 1) {
      const response = await withRetry(() => gateway.listComments(issue, startAt, PAGE), sleep);
      if (response.status < 200 || response.status >= 300) {
        throw new Error(`comment listing failed: ${String(response.status)}`);
      }
      const body = asRecord(response.body);
      const comments = body?.['comments'];
      const total = body?.['total'];
      if (!Array.isArray(comments) || typeof total !== 'number')
        throw new Error('comment listing malformed');
      for (const c of comments) {
        const record = asRecord(c);
        if (record !== null && JSON.stringify(record['body'] ?? null).includes(marker)) {
          const id = record['id'];
          return typeof id === 'string' ? id : null;
        }
      }
      // The newest comments are last (ascending order): if there are more, read the final page.
      if (total <= startAt + PAGE) return null;
      startAt = Math.max(0, total - PAGE);
    }
    return null;
  }

  return {
    async notifyOwner(n) {
      if (n.issueKey === null) return { delivered: false, reason: 'NO_TARGET' };
      // An erased owner (ADR 0024) is never @mentioned: there is no one to notify.
      if (!ACCOUNT_RE.test(n.ownerAccountId) || isErasedAccount(n.ownerAccountId)) {
        return { delivered: false, reason: 'INVALID_OWNER' };
      }

      const existing = await findExisting(n.issueKey, n.notificationKey);
      if (existing !== null) {
        logger.info('notification.reconciled', { commitmentId: n.commitmentId });
        return { delivered: true, commentId: existing };
      }
      const response = await withRetry(
        () => gateway.addComment(n.issueKey as string, buildCommentBody(n)),
        sleep,
      );
      if (response.status === 201) {
        const id = asRecord(response.body)?.['id'];
        return { delivered: true, commentId: typeof id === 'string' ? id : null };
      }
      // The issue is gone or invisible to the app: nothing to comment on, retrying cannot help.
      if (response.status === 404) return { delivered: false, reason: 'NO_TARGET' };
      // Anything else (400, 401, 403, 413, 429, 5xx) is surfaced: the claim stays retryable.
      throw new Error(`comment post failed: ${String(response.status)}`);
    },
  };
}
