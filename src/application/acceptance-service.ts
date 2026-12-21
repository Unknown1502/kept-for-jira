import { transition } from '../domain/commitments/commitment.lifecycle';
import { conflict, notFound, validationError } from '../domain/shared/domain-error';
import type { DateOnly } from '../domain/shared/dates';
import { err, ok } from '../domain/shared/result';
import type { Result } from '../domain/shared/result';
import { ensureGapHold } from './gap-hold';
import type { Acceptance, Caller, Deps } from './ports';
import { persistChange } from './support';

const REQUEST_KEY_RE = /^[A-Z][A-Z0-9_]{1,49}-[1-9]\d{0,9}$/;
const MAX_NOTE = 1000;

/** What a portal customer may see: no ARR, consequence, description, owner or contract reference. */
export interface AcceptanceView {
  readonly requestKey: string;
  readonly title: string;
  readonly dueDate: DateOnly;
  readonly state: Acceptance['state'];
  readonly decidable: boolean;
}

export type AcceptanceDecision = 'CONFIRM' | 'REPORT_GAP';

/**
 * Loads the acceptance only if the *Forge-supplied* caller is its JSM reporter. Wrong caller and
 * unknown key are indistinguishable (both NOT_FOUND) so request keys cannot be probed.
 */
async function loadOwned(
  deps: Deps,
  caller: Caller,
  requestKey: unknown,
): Promise<Result<Acceptance>> {
  if (typeof requestKey !== 'string' || !REQUEST_KEY_RE.test(requestKey)) {
    return err(validationError('requestKey', 'requestKey must look like PROJ-123.'));
  }
  const acceptance = await deps.acceptances.getByRequestKey(requestKey);
  if (acceptance?.customerAccountId !== caller.accountId) {
    if (acceptance !== null) {
      deps.logger.warn('acceptance.access_denied', { requestKey });
    }
    return err(notFound('Acceptance request'));
  }
  return ok(acceptance);
}

export async function getAcceptanceView(
  deps: Deps,
  caller: Caller,
  requestKey: unknown,
): Promise<Result<AcceptanceView>> {
  const owned = await loadOwned(deps, caller, requestKey);
  if (!owned.ok) return owned;
  const commitment = await deps.commitments.getById(owned.value.commitmentId);
  if (commitment === null) return err(notFound('Acceptance request'));
  return ok({
    requestKey: owned.value.jsmRequestKey ?? '',
    title: commitment.title,
    dueDate: commitment.dueDate,
    state: owned.value.state,
    decidable:
      owned.value.state === 'REQUESTED' &&
      commitment.lifecycleState === 'DELIVERED_PENDING_ACCEPTANCE' &&
      commitment.deliveryCycle === owned.value.deliveryCycle,
  });
}

/**
 * Records the customer's decision exactly once. The decision is claimed with a compare-and-set on
 * the acceptance state, so duplicate clicks, replays and concurrent tabs yield one decision. A
 * decision whose second step (the lifecycle transition) was interrupted is completed on replay.
 */
export async function decideAcceptance(
  deps: Deps,
  caller: Caller,
  requestKey: unknown,
  decision: AcceptanceDecision,
  note: unknown,
): Promise<Result<AcceptanceView>> {
  const owned = await loadOwned(deps, caller, requestKey);
  if (!owned.ok) return owned;
  if (note !== undefined && note !== null && typeof note !== 'string') {
    return err(validationError('note', 'note must be text.'));
  }
  const cleanNote = typeof note === 'string' && note.trim().length > 0 ? note.trim() : null;
  if (cleanNote !== null && cleanNote.length > MAX_NOTE) {
    return err(validationError('note', 'note is too long.'));
  }
  if (decision === 'REPORT_GAP' && cleanNote === null) {
    return err(validationError('note', 'Please describe what is missing.'));
  }

  const acceptance = owned.value;
  const target = decision === 'CONFIRM' ? 'CONFIRMED' : 'GAP_REPORTED';
  const commitment = await deps.commitments.getById(acceptance.commitmentId);
  if (commitment === null) return err(notFound('Acceptance request'));
  if (commitment.deliveryCycle !== acceptance.deliveryCycle) {
    return err(conflict('This request is no longer current.'));
  }

  let decided = acceptance;
  if (acceptance.state === 'REQUESTED') {
    const next: Acceptance = {
      ...acceptance,
      state: target,
      decidedBy: caller.accountId,
      decidedAt: deps.clock.now(),
      note: cleanNote,
      updatedAt: deps.clock.now(),
    };
    const cas = await deps.acceptances.update(next, 'REQUESTED');
    if (cas !== 'OK') return err(conflict('This request has already been answered.'));
    decided = next;
  } else if (acceptance.state !== target) {
    return err(conflict('This request has already been answered.'));
  }

  // Idempotent second step: only a still-pending commitment is transitioned.
  if (commitment.lifecycleState === 'DELIVERED_PENDING_ACCEPTANCE') {
    const moved = transition(commitment, {
      type: decision === 'CONFIRM' ? 'CUSTOMER_CONFIRMED' : 'GAP_REPORTED',
      actor: caller.accountId,
      at: deps.clock.now(),
    });
    if (!moved.ok) return moved;
    const cas = await persistChange(deps, {
      commitment: moved.value.commitment,
      expectedRowVersion: commitment.rowVersion,
      audit: {
        type: moved.value.auditType,
        actor: caller.accountId,
        before: moved.value.before,
        after: {
          ...moved.value.after,
          requestKey: acceptance.jsmRequestKey,
          deliveryCycle: acceptance.deliveryCycle,
          ...(cleanNote === null ? {} : { note: cleanNote }),
        },
        correlationId: deps.ids(),
      },
    });
    if (cas !== 'OK') return err(conflict('Please try again.'));
    if (decision === 'REPORT_GAP') {
      // Hold the new cycle at once. Best effort: the recompute below creates it if this fails.
      try {
        await ensureGapHold(deps, moved.value.commitment);
      } catch {
        deps.logger.warn('gap_hold.create_deferred', { commitmentId: commitment.id });
      }
      try {
        await deps.queue.enqueue(commitment.id, 'gap_reported');
      } catch {
        deps.logger.warn('recompute.enqueue_failed', { commitmentId: commitment.id });
      }
    }
  }

  return ok({
    requestKey: decided.jsmRequestKey ?? '',
    title: commitment.title,
    dueDate: commitment.dueDate,
    state: decided.state,
    decidable: false,
  });
}
