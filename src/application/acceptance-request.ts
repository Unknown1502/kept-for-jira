import type { Commitment } from '../domain/commitments/commitment.entity';
import { err, ok } from '../domain/shared/result';
import type { Result } from '../domain/shared/result';
import { dependencyFailed } from '../domain/shared/domain-error';
import type { DateOnly } from '../domain/shared/dates';
import type { Acceptance, Deps } from './ports';
import { AcceptanceNotConfiguredError } from './acceptance-config';
import { appendAudit } from './support';

/**
 * Ensures exactly one JSM acceptance request exists for this commitment's current delivery cycle.
 * Safe to call repeatedly (every recompute of a delivered commitment): an existing REQUESTED or
 * decided acceptance is returned untouched; a failed one is retried.
 */
export async function ensureAcceptanceRequested(
  deps: Deps,
  commitment: Commitment,
  deliveredOn: DateOnly | null,
  correlationId: string,
): Promise<Result<Acceptance>> {
  const now = deps.clock.now();
  const { acceptance: existing } = await deps.acceptances.createIfAbsent({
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
  if (existing.state !== 'PENDING_REQUEST' && existing.state !== 'REQUEST_FAILED') {
    return ok(existing);
  }

  try {
    const request = await deps.acceptanceGateway.createRequest({
      commitmentId: commitment.id,
      deliveryCycle: commitment.deliveryCycle,
      title: commitment.title,
      dueDate: commitment.dueDate,
      deliveredOn,
      customerKey: commitment.customerKey,
    });
    const next: Acceptance = {
      ...existing,
      state: 'REQUESTED',
      jsmRequestKey: request.requestKey,
      jsmRequestId: request.requestId,
      customerAccountId: request.reporterAccountId,
      lastErrorCode: null,
      updatedAt: deps.clock.now(),
    };
    const cas = await deps.acceptances.update(next, existing.state);
    if (cas !== 'OK') {
      // Another worker recorded it first; their row is authoritative.
      const current = await deps.acceptances.getByCommitmentCycle(
        commitment.id,
        commitment.deliveryCycle,
      );
      return current === null
        ? err(dependencyFailed('Acceptance record disappeared.'))
        : ok(current);
    }
    await appendAudit(deps, {
      commitmentId: commitment.id,
      type: 'ACCEPTANCE_REQUESTED',
      actor: 'system:kept',
      before: null,
      after: { requestKey: request.requestKey, deliveryCycle: commitment.deliveryCycle },
      correlationId,
    });
    return ok(next);
  } catch (error) {
    const code =
      error instanceof AcceptanceNotConfiguredError
        ? `NOT_CONFIGURED_${error.missing}`
        : 'GATEWAY_ERROR';
    deps.logger.error('acceptance.request_failed', {
      commitmentId: commitment.id,
      deliveryCycle: commitment.deliveryCycle,
      correlationId,
      code,
    });
    await deps.acceptances.update(
      {
        ...existing,
        state: 'REQUEST_FAILED',
        lastErrorCode: code,
        updatedAt: deps.clock.now(),
      },
      existing.state,
    );
    await appendAudit(deps, {
      commitmentId: commitment.id,
      type: 'ACCEPTANCE_REQUEST_FAILED',
      actor: 'system:kept',
      before: null,
      after: { deliveryCycle: commitment.deliveryCycle, code },
      correlationId,
    });
    return err(dependencyFailed('The JSM acceptance request could not be created.'));
  }
}
