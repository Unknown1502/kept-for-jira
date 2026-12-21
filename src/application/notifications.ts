import type { Commitment } from '../domain/commitments/commitment.entity';
import type { EvaluationOutcome } from '../domain/forecast/evaluation-outcome';
import { notificationKind } from '../domain/forecast/notification-policy';
import type { EvaluationStatus } from '../domain/forecast/forecast.types';
import { sha256Hex } from '../domain/shared/hash';
import { deterministicUuid } from '../domain/shared/ids';
import type {
  ClaimOptions,
  CommitmentLink,
  Deps,
  NotificationKey,
  OwnerNotification,
} from './ports';
import { appendAudit } from './support';
import { commitmentReference } from './views';

const SYSTEM_ACTOR = 'system:kept';
export const CLAIM: ClaimOptions = { leaseSeconds: 300, maxAttempts: 5 };

export type DeliveryOutcome = 'SENT' | 'FAILED' | 'NOT_CONNECTED' | 'ABANDONED';

/** The one comment-target rule: the primary linked issue (by key), else any, else none. */
function targetIssueKey(links: readonly CommitmentLink[]): string | null {
  const sorted = [...links].sort((a, b) => a.issueKey.localeCompare(b.issueKey));
  return (sorted.find((l) => l.role === 'PRIMARY') ?? sorted[0])?.issueKey ?? null;
}

/** Stable idempotency key of one transition: the notification-ledger key, hashed to a short marker. */
export function notificationMarker(key: NotificationKey): string {
  return `kept-${sha256Hex(`${key.commitmentId}|${key.fromStatus}|${key.toStatus}|${key.onDate}`).slice(0, 16)}`;
}

/**
 * The notification a transition produces, or null when the policy says none. Contains no ARR and
 * no free text from the commitment other than its title and customer name (already shown to every
 * Jira user of the ledger).
 */
export function buildNotification(
  commitment: Commitment,
  outcome: EvaluationOutcome,
  links: readonly CommitmentLink[],
  key: NotificationKey,
): OwnerNotification | null {
  const kind = notificationKind(outcome.previousStatus, outcome.newStatus);
  if (kind === null) return null;
  return {
    notificationKey: notificationMarker(key),
    kind,
    customerName: commitment.customerName,
    // The handle people see in the ledger (C-101). The K- fallback is only for rows without one.
    reference: commitmentReference(commitment.id, commitment.reference),
    commitmentId: commitment.id,
    ownerAccountId: commitment.ownerAccountId,
    issueKey: targetIssueKey(links),
    title: commitment.title,
    fromStatus: outcome.previousStatus,
    toStatus: outcome.newStatus,
    explanation: outcome.explanation,
    nextAction: outcome.requiredNextAction,
    forecastDate: outcome.forecastDate,
    dueDate: outcome.dueDate,
  };
}

const STATUSES: readonly EvaluationStatus[] = [
  'ON_TRACK',
  'WATCH',
  'AT_RISK',
  'BREACHED',
  'UNPLANNED',
  'UNKNOWN',
  'DELIVERED',
];

/** Re-validates a stored payload: the database is not trusted blindly. */
export function parseNotification(json: string): OwnerNotification | null {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return null;
  }
  if (typeof raw !== 'object' || raw === null) return null;
  const o = raw as Record<string, unknown>;
  const str = (k: string): string | null => (typeof o[k] === 'string' ? o[k] : null);
  // A stored 'UNVERIFIED' (an Unknown notification queued before ADR 0021) is rejected here, so
  // the repair abandons it instead of posting a comment the policy no longer allows.
  const kinds = ['WORSENED', 'RECOVERED'] as const;
  const kind = kinds.find((k) => k === o['kind']);
  const from = STATUSES.find((s) => s === o['fromStatus']);
  const to = STATUSES.find((s) => s === o['toStatus']);
  const marker = str('notificationKey');
  const required = [
    str('customerName'),
    str('reference'),
    str('commitmentId'),
    str('ownerAccountId'),
    str('title'),
    str('explanation'),
    str('nextAction'),
    str('dueDate'),
  ];
  if (kind === undefined || from === undefined || to === undefined || marker === null) return null;
  if (required.some((v) => v === null)) return null;
  return raw as OwnerNotification;
}

/**
 * Posts one claimed notification and records the outcome. A post that fails, is refused or has an
 * unknown result leaves the row retryable: the notifier reconciles by the marker before posting
 * again, so a comment that did land is found, not duplicated. SENT is recorded only after the
 * notifier reports delivery.
 */
export async function deliverNotification(
  deps: Deps,
  key: NotificationKey,
  notification: OwnerNotification,
  correlationId: string,
): Promise<DeliveryOutcome> {
  let sent;
  try {
    sent = await deps.notifier.notifyOwner(notification);
  } catch {
    await deps.notifications.markFailed(key, deps.clock.now());
    deps.logger.error('notification.failed', { commitmentId: key.commitmentId, correlationId });
    // Made visible once per transition (deterministic id); the claim stays retryable until the
    // attempt limit, then the repair stops (never an endless loop).
    await appendAudit(deps, {
      id: deterministicUuid(
        `notification-error:${key.commitmentId}:${key.fromStatus}:${key.toStatus}:${key.onDate}`,
      ),
      commitmentId: key.commitmentId,
      type: 'NOTIFICATION_FAILED',
      actor: SYSTEM_ACTOR,
      before: { status: key.fromStatus },
      after: { status: key.toStatus, reason: 'DELIVERY_ERROR' },
      correlationId,
    }).catch(() => undefined);
    return 'FAILED';
  }
  if (sent.delivered) {
    await deps.notifications.markSent(key, sent.commentId, deps.clock.now());
    // The delivery is part of the commitment's history (deterministic id: one entry per transition).
    await appendAudit(deps, {
      id: deterministicUuid(
        `notification-sent:${key.commitmentId}:${key.fromStatus}:${key.toStatus}:${key.onDate}`,
      ),
      commitmentId: key.commitmentId,
      type: 'OWNER_NOTIFIED',
      actor: SYSTEM_ACTOR,
      before: null,
      after: { status: key.toStatus, issueKey: notification.issueKey },
      correlationId,
    }).catch(() => {
      deps.logger.warn('notification.audit_deferred', { commitmentId: key.commitmentId });
    });
    return 'SENT';
  }
  const permanent = sent.reason !== 'NOT_CONNECTED';
  if (permanent) await deps.notifications.markAbandoned(key, deps.clock.now());
  else await deps.notifications.markFailed(key, deps.clock.now());
  deps.logger.warn('notification.not_delivered', {
    commitmentId: key.commitmentId,
    reason: sent.reason,
    correlationId,
  });
  // The gap is audited under a deterministic id, so a replay records it once.
  await appendAudit(deps, {
    id: deterministicUuid(
      `notification-gap:${key.commitmentId}:${key.fromStatus}:${key.toStatus}:${key.onDate}:${sent.reason}`,
    ),
    commitmentId: key.commitmentId,
    type: 'NOTIFICATION_FAILED',
    actor: SYSTEM_ACTOR,
    before: { status: key.fromStatus },
    after: { status: key.toStatus, reason: sent.reason },
    correlationId,
  });
  return permanent ? 'ABANDONED' : 'NOT_CONNECTED';
}

export interface NotificationRepair {
  readonly delivered: number;
  readonly stillFailing: number;
  readonly abandoned: number;
}

/** Daily repair: deliver notifications whose transition committed but whose comment never landed. */
export async function repairNotifications(deps: Deps): Promise<NotificationRepair> {
  const pending = await deps.notifications.listRecoverable(deps.clock.now(), CLAIM, 100);
  let delivered = 0;
  let stillFailing = 0;
  let abandoned = 0;
  for (const row of pending) {
    const notification = parseNotification(row.payload);
    if (notification === null) {
      await deps.notifications.markAbandoned(row.key, deps.clock.now());
      deps.logger.error('repair.notification_corrupt', { commitmentId: row.key.commitmentId });
      abandoned += 1;
      continue;
    }
    const claim = await deps.notifications.claim(row.key, deps.clock.now(), CLAIM, row.payload);
    if (claim !== 'CLAIMED') continue;
    const outcome = await deliverNotification(deps, row.key, notification, deps.ids());
    if (outcome === 'SENT') delivered += 1;
    else if (outcome === 'ABANDONED') abandoned += 1;
    else stillFailing += 1;
  }
  return { delivered, stillFailing, abandoned };
}
