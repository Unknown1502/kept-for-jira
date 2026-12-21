import { isOpenLifecycleState } from '../domain/commitments/commitment.entity';
import type { Commitment } from '../domain/commitments/commitment.entity';
import { isRedeliveryAfter } from '../domain/commitments/gap-hold';
import { transition } from '../domain/commitments/commitment.lifecycle';
import { evaluate } from '../domain/forecast/evaluation-outcome';
import type { EvaluationOutcome } from '../domain/forecast/evaluation-outcome';
import type { DeliveryFacts } from '../domain/forecast/forecast.types';
import { deterministicUuid } from '../domain/shared/ids';
import { notFound } from '../domain/shared/domain-error';
import { err, ok } from '../domain/shared/result';
import type { Result } from '../domain/shared/result';
import { reconcileAcceptanceSafely } from './acceptance-reconcile';
import { ensureAcceptanceRequested } from './acceptance-request';
import { ensureGapHold, releaseGapHold } from './gap-hold';
import { syncIssueProperty } from './issue-property-sync';
import { IN_FLIGHT_STATES } from './ports';
import type { CommitmentLink, Deps } from './ports';
import { buildNotification, CLAIM, deliverNotification } from './notifications';
import type { NotificationKey, OwnerNotification } from './ports';
import { appendAudit, loadForecastConfig, persistChange, toStoredEvaluation } from './support';

const SYSTEM_ACTOR = 'system:kept';
const MAX_CAS_RETRIES = 2;

export type NotificationOutcome =
  | 'SENT'
  | 'DEDUPED'
  | 'NOT_NEEDED'
  | 'EXHAUSTED'
  | 'IN_PROGRESS'
  /** No notification channel is connected; the evaluation is still committed, the gap is audited. */
  | 'NOT_CONNECTED'
  /** Delivery failed or was refused; recoverable from the claim row by the next run or the repair. */
  | 'FAILED';

export type RecomputeResult =
  | { readonly kind: 'SKIPPED'; readonly reason: 'NOT_OPEN' }
  | {
      readonly kind: 'EVALUATED';
      readonly outcome: EvaluationOutcome;
      readonly notification: NotificationOutcome;
      readonly lifecycleChanged: boolean;
    };

export interface RecomputeRequest {
  readonly commitmentId: string;
  readonly trigger: string;
  readonly correlationId: string;
}

async function readFacts(
  deps: Deps,
  links: readonly CommitmentLink[],
  correlationId: string,
): Promise<DeliveryFacts> {
  try {
    return await deps.facts.read(links);
  } catch {
    // Never fall back to a healthy status: an unreadable Jira yields UNKNOWN with a reason.
    deps.logger.error('recompute.facts_failed', { correlationId });
    return {
      outcome: 'UNAVAILABLE',
      fetchedAt: deps.clock.now(),
      reason: 'FETCH_FAILED',
      detail: 'Jira delivery facts could not be read.',
    };
  }
}

/**
 * Re-reads Jira, evaluates, and applies the result. Designed to be run any number of times, by any
 * number of concurrent workers, for the same event:
 *  - the previous status is the last *stored evaluation*, and the evaluation row (the commit point)
 *    is written last, so a crash anywhere before it is simply redone on retry;
 *  - the notification ledger's unique (commitment, from, to, day) claim means a transition is
 *    announced at most once no matter how often it is replayed;
 *  - evaluation and audit rows use deterministic ids, so a replay inserts nothing new.
 */
export async function recomputeCommitment(
  deps: Deps,
  request: RecomputeRequest,
): Promise<Result<RecomputeResult>> {
  const { commitmentId, correlationId } = request;
  const initial = await deps.commitments.getById(commitmentId);
  if (initial === null) return err(notFound('Commitment'));
  if (!isOpenLifecycleState(initial.lifecycleState)) {
    return ok({ kind: 'SKIPPED', reason: 'NOT_OPEN' });
  }

  const links = await deps.links.listActive(commitmentId);
  const [facts, config, latest] = await Promise.all([
    readFacts(deps, links, correlationId),
    loadForecastConfig(deps),
    deps.evaluations.latest(commitmentId),
  ]);
  const day = deps.clock.today();

  const evaluated = evaluate({
    commitment: initial,
    facts,
    clock: { today: day, now: deps.clock.now() },
    config,
    previousStatus: latest?.status ?? 'UNKNOWN',
    previousForecastDate: latest?.forecastDate ?? null,
  });
  if (!evaluated.ok) return evaluated;
  const outcome = evaluated.value;
  const to = outcome.newStatus;
  const from = outcome.previousStatus;

  // 1. Record the INTENT to notify before committing: the claim stores the full notification, so
  //    if the process dies after the commit point the repair delivers it from the row. At most one
  //    claim exists per (commitment, from, to, day): replays and concurrent workers cannot add one.
  let notification: NotificationOutcome = 'NOT_NEEDED';
  let toDeliver: { key: NotificationKey; payload: OwnerNotification } | null = null;
  if (outcome.statusChanged) {
    const key = { commitmentId, fromStatus: from, toStatus: to, onDate: day };
    const built = buildNotification(initial, outcome, links, key);
    if (built !== null) {
      const claim = await deps.notifications.claim(
        key,
        deps.clock.now(),
        CLAIM,
        JSON.stringify(built),
      );
      if (claim === 'CLAIMED') {
        toDeliver = { key, payload: built };
      } else if (claim === 'IN_PROGRESS') {
        notification = 'IN_PROGRESS';
      } else if (claim === 'ALREADY_SENT') {
        notification = 'DEDUPED';
      } else {
        notification = 'EXHAUSTED';
        deps.logger.error('notification.exhausted', { commitmentId, correlationId });
        await appendAudit(deps, {
          id: deterministicUuid(
            `notification-exhausted:${commitmentId}:${from}:${to}:${key.onDate}`,
          ),
          commitmentId,
          type: 'NOTIFICATION_FAILED',
          actor: SYSTEM_ACTOR,
          before: { status: from },
          after: { status: to },
          correlationId,
        });
      }
    }
  }

  // 2. Transition record, then the commit point. The audit event is written FIRST under a
  //    deterministic id and the evaluation row (the commit point: `previousStatus` is read from it)
  //    LAST. Reason: if the order were reversed, a crash between the two would leave a committed
  //    evaluation with no audit event, and the retry would see no transition and never write it.
  //    This way a failure after the audit simply re-runs both idempotent writes. Trade-off (ADR
  //    0009): until the evaluation lands, the trail can name a transition the cache has not yet
  //    taken; the retry or the daily sweep closes that gap.
  try {
    if (outcome.statusChanged) {
      const auditId = deterministicUuid(
        `risk:${commitmentId}:${outcome.evaluation.inputsHash}:${from}:${to}`,
      );
      await appendAudit(deps, {
        id: auditId,
        commitmentId,
        type: 'RISK_STATUS_CHANGED',
        actor: SYSTEM_ACTOR,
        before: { status: from, forecastDate: outcome.previousForecastDate },
        after: {
          status: to,
          forecastDate: outcome.forecastDate,
          reasonCodes: outcome.reasonCodes,
          trigger: request.trigger,
        },
        correlationId,
      });
    }

    if (latest?.inputsHash !== outcome.evaluation.inputsHash || outcome.statusChanged) {
      const evalId = deterministicUuid(
        `evaluation:${commitmentId}:${outcome.evaluation.inputsHash}`,
      );
      await deps.evaluations.append(toStoredEvaluation(evalId, outcome));
    }
  } catch (error) {
    // The claim above promised a delivery that will not happen in this run: release it so the
    // retry (or the repair) can claim it immediately instead of waiting out the lease.
    if (toDeliver !== null) {
      await deps.notifications.markFailed(toDeliver.key, deps.clock.now()).catch(() => undefined);
    }
    throw error;
  }

  // 3a. A customer's gap report holds the commitment until the work is delivered AGAIN (ADR 0022).
  //     The Done that the customer rejected, an outage, or a Done with no newer resolution moment
  //     never counts; only a primary issue resolved after the report releases the hold.
  let heldByGap = false;
  if (initial.lifecycleState === 'ACTIVE') {
    const hold = await ensureGapHold(deps, initial);
    if (hold !== null) {
      heldByGap = !(
        to === 'DELIVERED' &&
        isRedeliveryAfter(hold.gapReportedAt, facts) &&
        (await releaseGapHold(deps, initial, hold, { method: 'REDELIVERY' }, correlationId))
      );
      // Not released by this run: another worker or an editor may have released it meanwhile.
      if (heldByGap && (await ensureGapHold(deps, initial)) === null) heldByGap = false;
    }
  }

  // 3. Lifecycle: Jira Done detects delivery but never fulfils the promise.
  let current: Commitment = initial;
  let lifecycleChanged = false;
  for (let attempt = 0; attempt <= MAX_CAS_RETRIES; attempt += 1) {
    const event =
      to === 'DELIVERED' && current.lifecycleState === 'ACTIVE' && !heldByGap
        ? ({ type: 'DELIVERY_DETECTED', actor: SYSTEM_ACTOR, at: deps.clock.now() } as const)
        : null;
    if (event === null) break;
    const moved = transition(current, event);
    if (!moved.ok) return moved;
    const cas = await persistChange(deps, {
      commitment: moved.value.commitment,
      expectedRowVersion: current.rowVersion,
      audit: {
        type: moved.value.auditType,
        actor: SYSTEM_ACTOR,
        before: moved.value.before,
        after: moved.value.after,
        correlationId,
      },
    });
    if (cas === 'OK') {
      current = moved.value.commitment;
      lifecycleChanged = true;
      break;
    }
    const reloaded = await deps.commitments.getById(commitmentId);
    if (reloaded === null) return err(notFound('Commitment'));
    current = reloaded;
  }

  if (to !== 'DELIVERED' && current.lifecycleState === 'DELIVERED_PENDING_ACCEPTANCE') {
    const acceptance = await deps.acceptances.getByCommitmentCycle(
      commitmentId,
      current.deliveryCycle,
    );
    // An open customer request is never silently revoked; only an un-requested delivery is. A request
    // that may exist (claimed, dispatched, unknown or refused: ADR 0023) counts as open, and an
    // in-flight one is reconciled here even though Jira no longer shows Done.
    if (acceptance !== null && IN_FLIGHT_STATES.includes(acceptance.state)) {
      await reconcileAcceptanceSafely(deps, current, acceptance, correlationId);
    } else if (
      acceptance === null ||
      acceptance.state === 'PENDING_REQUEST' ||
      acceptance.state === 'REQUEST_FAILED'
    ) {
      const revoked = transition(current, {
        type: 'DELIVERY_REVOKED',
        actor: SYSTEM_ACTOR,
        at: deps.clock.now(),
      });
      if (revoked.ok) {
        const cas = await persistChange(deps, {
          commitment: revoked.value.commitment,
          expectedRowVersion: current.rowVersion,
          audit: {
            type: revoked.value.auditType,
            actor: SYSTEM_ACTOR,
            before: revoked.value.before,
            after: revoked.value.after,
            correlationId,
          },
        });
        if (cas === 'OK') {
          current = revoked.value.commitment;
          lifecycleChanged = true;
        }
      }
    }
  }

  if (to === 'DELIVERED' && current.lifecycleState === 'DELIVERED_PENDING_ACCEPTANCE') {
    const requested = await ensureAcceptanceRequested(
      deps,
      current,
      outcome.deliveredOn,
      correlationId,
    );
    if (!requested.ok) return requested;
  }

  // 4. Cache the status on the commitment (compare-and-set on the cached value; idempotent).
  const fresh = (await deps.commitments.getById(commitmentId)) ?? current;
  if (fresh.riskStatus !== to) {
    const cas = await deps.commitments.setRiskStatus(commitmentId, fresh.riskStatus, to);
    if (cas === 'CONFLICT') deps.logger.warn('recompute.status_cache_conflict', { commitmentId });
  }

  // 5a. Deliver the owner notification only now that the transition and its audit are recorded.
  //     A failure here never undoes the transition: the claim row keeps the payload, so the next
  //     run or the daily repair delivers it (the notifier reconciles by marker first).
  if (toDeliver !== null) {
    const delivered = await deliverNotification(
      deps,
      toDeliver.key,
      toDeliver.payload,
      correlationId,
    );
    notification =
      delivered === 'SENT' ? 'SENT' : delivered === 'NOT_CONNECTED' ? 'NOT_CONNECTED' : 'FAILED';
  }

  // 5. Derived Jira property (best effort; repaired by the sweep).
  for (const link of links) await syncIssueProperty(deps, link.issueId);

  deps.logger.info('recompute.done', {
    commitmentId,
    correlationId,
    from,
    to,
    notification,
    trigger: request.trigger,
  });
  return ok({ kind: 'EVALUATED', outcome, notification, lifecycleChanged });
}
