import type { Commitment } from '../domain/commitments/commitment.entity';
import { isRequestMarker } from '../domain/commitments/acceptance-marker';
import type { DateOnly } from '../domain/shared/dates';
import { dependencyFailed } from '../domain/shared/domain-error';
import { err, ok } from '../domain/shared/result';
import type { Result } from '../domain/shared/result';
import {
  auditIds,
  DISPATCHED_LEASE_MS,
  MAX_MARKER_REDRAWS,
  plusMs,
  REQUESTING_LEASE_MS,
  SYSTEM_ACTOR,
} from './acceptance-claim';
import { reconcileAcceptanceSafely, recordRequestKnown } from './acceptance-reconcile';
import type { DispatchTicket } from './dispatch-ticket';
import { IN_FLIGHT_STATES } from './ports';
import type { Acceptance, CreateOutcome, Deps } from './ports';
import { appendAudit } from './support';

/**
 * Ensures exactly one JSM acceptance request is raised for this commitment's current delivery cycle,
 * however many workers (queue consumers, Editor re-evaluates, the daily sweep) call this at once
 * (ADR 0023). In order:
 *
 *  1. CLAIM: one conditional UPDATE gives one caller a token, a lease and a fresh random marker.
 *  2. PREFLIGHT: the JSM settings are checked (no HTTP). Incomplete setup is a failure that is simply
 *     claimed again once an administrator fixes it, because nothing was sent.
 *  3. FENCE: a second conditional UPDATE (token holder, lease still valid) records that the create may
 *     now leave and returns the only `DispatchTicket`. A caller without a ticket cannot call JSM.
 *  4. DISPATCH: the one create. Its result is classified, never retried: a definitive refusal is
 *     REQUEST_REFUSED, anything ambiguous is REQUEST_OUTCOME_UNKNOWN. Both wait for evidence or for an
 *     Editor. The recorded dispatch is what makes a crash after this point safe: no one sends again.
 *
 * Safe to call repeatedly. A row somebody else holds, or any state other than PENDING_REQUEST and
 * REQUEST_FAILED, is returned as it is (a gap hold in particular is never touched).
 */
export async function ensureAcceptanceRequested(
  deps: Deps,
  commitment: Commitment,
  deliveredOn: DateOnly | null,
  correlationId: string,
): Promise<Result<Acceptance>> {
  const now = deps.clock.now();
  const { acceptance } = await deps.acceptances.createIfAbsent({
    id: deps.ids(),
    commitmentId: commitment.id,
    deliveryCycle: commitment.deliveryCycle,
    jsmRequestKey: null,
    jsmRequestId: null,
    customerAccountId: null,
    state: 'PENDING_REQUEST',
    decidedBy: null,
    decidedAt: null,
    note: null,
    lastErrorCode: null,
    createdAt: now,
    updatedAt: now,
  });
  let row = acceptance;
  if (IN_FLIGHT_STATES.includes(row.state)) {
    row = await reconcileAcceptanceSafely(deps, commitment, row, correlationId);
  }
  if (row.state !== 'PENDING_REQUEST' && row.state !== 'REQUEST_FAILED') return ok(row);
  return raiseRequest(deps, commitment, row, deliveredOn, correlationId);
}

type Claimed =
  | { readonly kind: 'CLAIMED'; readonly token: string; readonly marker: string }
  | { readonly kind: 'LOST' }
  | { readonly kind: 'EXHAUSTED' };

/** Draws a marker and claims. A marker another row holds is refused by the unique index: draw again. */
async function claimWithMarker(deps: Deps, row: Acceptance): Promise<Claimed> {
  for (let draw = 0; draw <= MAX_MARKER_REDRAWS; draw += 1) {
    const marker = deps.markers();
    if (!isRequestMarker(marker)) throw new Error('The marker source returned an invalid marker.');
    const token = deps.ids();
    const at = deps.clock.now();
    const result = await deps.acceptances.claim({
      id: row.id,
      token,
      marker,
      at,
      leaseUntil: plusMs(at, REQUESTING_LEASE_MS),
    });
    if (result === 'CLAIMED') return { kind: 'CLAIMED', token, marker };
    if (result === 'LOST') return { kind: 'LOST' };
  }
  return { kind: 'EXHAUSTED' };
}

async function reload(deps: Deps, row: Acceptance): Promise<Acceptance> {
  return (await deps.acceptances.getByCommitmentCycle(row.commitmentId, row.deliveryCycle)) ?? row;
}

const FAILED_MESSAGE = 'The JSM acceptance request could not be created.';

async function raiseRequest(
  deps: Deps,
  commitment: Commitment,
  row: Acceptance,
  deliveredOn: DateOnly | null,
  correlationId: string,
): Promise<Result<Acceptance>> {
  const where = {
    commitmentId: commitment.id,
    deliveryCycle: commitment.deliveryCycle,
    correlationId,
  };

  // v018 (the unique marker index) is mandatory: until the schema is fully applied nothing is claimed
  // and nothing is sent. The row stays PENDING_REQUEST and is raised once the migration completes.
  let ready: boolean;
  try {
    ready = await deps.schema.dispatchReady();
  } catch {
    ready = false;
  }
  if (!ready) {
    deps.logger.error('acceptance.dispatch_unavailable', where);
    return ok(row);
  }

  // 1. Claim.
  let claimed: Claimed;
  try {
    claimed = await claimWithMarker(deps, row);
  } catch {
    // Nothing is known to have changed and nothing was sent; redelivery tries again.
    deps.logger.error('acceptance.claim_failed', where);
    return err(dependencyFailed(FAILED_MESSAGE));
  }
  if (claimed.kind === 'LOST') return ok(await reload(deps, row));
  if (claimed.kind === 'EXHAUSTED') {
    deps.logger.error('acceptance.marker_exhausted', where);
    return err(dependencyFailed(FAILED_MESSAGE));
  }
  const { token } = claimed;

  // 2. Preflight: no HTTP, so a failure here proves nothing was sent.
  let preflight;
  try {
    preflight = await deps.acceptanceGateway.preflight({ customerKey: commitment.customerKey });
  } catch {
    // The claim stays; its lease expires and the reaper hands the row back.
    deps.logger.error('acceptance.preflight_failed', where);
    return err(dependencyFailed(FAILED_MESSAGE));
  }
  if (!preflight.ok) {
    const code = `NOT_CONFIGURED_${preflight.missing}`;
    try {
      const moved = await deps.acceptances.recordPreflightFailed({
        id: row.id,
        token,
        code,
        at: deps.clock.now(),
      });
      if (moved) {
        deps.logger.error('acceptance.request_failed', { ...where, code, phase: 'PRE_DISPATCH' });
        await appendAudit(deps, {
          id: auditIds.failed(commitment.id, commitment.deliveryCycle, token),
          commitmentId: commitment.id,
          type: 'ACCEPTANCE_REQUEST_FAILED',
          actor: SYSTEM_ACTOR,
          before: null,
          after: { deliveryCycle: commitment.deliveryCycle, phase: 'PRE_DISPATCH', code },
          correlationId,
        });
      }
    } catch {
      deps.logger.error('acceptance.record_failed', { ...where, phase: 'PRE_DISPATCH' });
    }
    return err(dependencyFailed(FAILED_MESSAGE));
  }

  // 3. Fence: only the token holder, with a live lease, gets a ticket.
  let ticket: DispatchTicket | null;
  try {
    const at = deps.clock.now();
    ticket = await deps.acceptances.fence({
      id: row.id,
      token,
      at,
      leaseUntil: plusMs(at, DISPATCHED_LEASE_MS),
    });
  } catch {
    deps.logger.error('acceptance.fence_failed', where);
    return err(dependencyFailed(FAILED_MESSAGE));
  }
  // The lease ran out and the row moved on: this worker no longer owns the cycle and sends nothing.
  if (ticket === null) return ok(await reload(deps, row));

  // 4. Dispatch (the one create) and record what happened.
  const outcome = await sendOnce(deps, ticket, {
    commitmentId: commitment.id,
    deliveryCycle: commitment.deliveryCycle,
    title: commitment.title,
    dueDate: commitment.dueDate,
    deliveredOn,
    customerKey: commitment.customerKey,
    marker: ticket.marker,
  });
  try {
    await recordOutcome(deps, row, ticket, outcome, where);
  } catch {
    // The create may exist. The row stays REQUEST_DISPATCHED: when its lease expires it becomes
    // unknown and a marker lookup adopts the request. Nothing is sent again.
    deps.logger.error('acceptance.record_failed', { ...where, phase: 'POST_DISPATCH' });
    return err(dependencyFailed('The request was sent but could not be recorded yet.'));
  }
  return ok(await reload(deps, row));
}

/** The one place the create is called. No loop, no retry: a second call would be a second request. */
async function sendOnce(
  deps: Deps,
  ticket: DispatchTicket,
  input: Parameters<Deps['acceptanceGateway']['dispatch']>[1],
): Promise<CreateOutcome> {
  try {
    return await deps.acceptanceGateway.dispatch(ticket, input);
  } catch {
    return { kind: 'UNKNOWN', code: 'GATEWAY_ERROR' };
  }
}

async function recordOutcome(
  deps: Deps,
  row: Acceptance,
  ticket: DispatchTicket,
  outcome: CreateOutcome,
  where: { commitmentId: string; deliveryCycle: number; correlationId: string },
): Promise<void> {
  const { commitmentId, deliveryCycle, correlationId } = where;
  if (outcome.kind === 'CREATED') {
    await recordRequestKnown(deps, {
      commitmentId,
      deliveryCycle,
      acceptanceId: row.id,
      token: ticket.claimToken,
      request: {
        requestKey: outcome.requestKey,
        requestId: outcome.requestId,
        reporterAccountId: outcome.reporterAccountId,
      },
      method: 'CREATED',
      attempt: ticket.attempt,
      marker: ticket.marker,
      actor: SYSTEM_ACTOR,
      correlationId,
    });
    return;
  }
  if (outcome.kind === 'REFUSED') {
    // JSM refused before creating anything. Still never re-sent automatically: an Editor retries.
    deps.logger.error('acceptance.request_failed', {
      ...where,
      code: outcome.code,
      phase: 'POST_DISPATCH',
      httpStatus: outcome.status,
    });
    await appendAudit(deps, {
      id: auditIds.failed(commitmentId, deliveryCycle, ticket.attempt),
      commitmentId,
      type: 'ACCEPTANCE_REQUEST_FAILED',
      actor: SYSTEM_ACTOR,
      before: null,
      after: {
        deliveryCycle,
        phase: 'POST_DISPATCH',
        code: outcome.code,
        attempt: ticket.attempt,
        marker: ticket.marker,
      },
      correlationId,
    });
    await deps.acceptances.recordRefused({
      id: row.id,
      token: ticket.claimToken,
      code: outcome.code,
      at: deps.clock.now(),
    });
    return;
  }
  // Unknown: the create may or may not exist. Record that, look for it later, never send again.
  deps.logger.warn('acceptance.outcome_unknown', { ...where, code: outcome.code });
  await appendAudit(deps, {
    id: auditIds.unknown(commitmentId, deliveryCycle, ticket.attempt),
    commitmentId,
    type: 'ACCEPTANCE_OUTCOME_UNKNOWN',
    actor: SYSTEM_ACTOR,
    before: { state: 'REQUEST_DISPATCHED' },
    after: {
      deliveryCycle,
      reason: outcome.code,
      attempt: ticket.attempt,
      marker: ticket.marker,
    },
    correlationId,
  });
  await deps.acceptances.recordUnknown({
    id: row.id,
    token: ticket.claimToken,
    code: outcome.code,
    at: deps.clock.now(),
  });
}
