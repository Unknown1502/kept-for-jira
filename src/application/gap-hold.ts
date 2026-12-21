import type { Commitment } from '../domain/commitments/commitment.entity';
import type { IsoInstant } from '../domain/shared/dates';
import { conflict, notFound, validationError } from '../domain/shared/domain-error';
import { deterministicUuid } from '../domain/shared/ids';
import { err, ok } from '../domain/shared/result';
import type { Result } from '../domain/shared/result';
import type { Acceptance, Caller, Deps } from './ports';
import { appendAudit, requireEditor } from './support';

/**
 * THE GAP HOLD (ADR 0022). When a customer reports a gap, the commitment returns to ACTIVE in a new
 * delivery cycle. The Jira work is usually still Done, and that Done is exactly the delivery the
 * customer rejected, so Kept must not ask again. The hold is the new cycle's acceptance row in state
 * `AWAITING_REDELIVERY` (unique per commitment and cycle, so there is at most one):
 *  - `ensureAcceptanceRequested` returns any such row untouched, so a held cycle cannot raise a request;
 *  - the hold ends only by a compare-and-set to PENDING_REQUEST, once, by genuine redelivery (the
 *    recompute) or by an authorised Editor (`markReadyForReacceptance`);
 *  - the row is derived from the previous cycle's GAP_REPORTED row, so a crash between the customer's
 *    answer and the creation of the hold row is healed by the next recompute, never by a request.
 */
export const MIN_READY_REASON = 15;
const MAX_REASON = 1000;
const HELD = 'AWAITING_REDELIVERY';

export interface GapHold {
  /** The held row of the current cycle; `null` only until the first recompute creates it. */
  readonly current: Acceptance | null;
  /** When the customer reported the gap (the previous cycle's decision). */
  readonly gapReportedAt: IsoInstant;
  /** What the customer said was missing. Editor-facing only. */
  readonly gapNote: string | null;
}

export type ReleaseMethod =
  | { readonly method: 'REDELIVERY' }
  | { readonly method: 'EDITOR'; readonly actor: string; readonly reason: string };

/** Read-only: is this commitment held after a customer's gap report? Never writes. */
export async function readGapHold(deps: Deps, commitment: Commitment): Promise<GapHold | null> {
  if (commitment.lifecycleState !== 'ACTIVE' || commitment.deliveryCycle < 2) return null;
  const [current, previous] = await Promise.all([
    deps.acceptances.getByCommitmentCycle(commitment.id, commitment.deliveryCycle),
    deps.acceptances.getByCommitmentCycle(commitment.id, commitment.deliveryCycle - 1),
  ]);
  if (previous?.state !== 'GAP_REPORTED') return null;
  if (current !== null && current.state !== HELD) return null;
  return {
    current,
    gapReportedAt: previous.decidedAt ?? previous.updatedAt,
    gapNote: previous.note,
  };
}

/** The hold of this commitment, creating its row idempotently when the gap report left none. */
export async function ensureGapHold(deps: Deps, commitment: Commitment): Promise<GapHold | null> {
  const hold = await readGapHold(deps, commitment);
  // Null (no hold) and a hold that already has its row are returned as they are.
  if (hold?.current !== null) return hold;
  const now = deps.clock.now();
  const { acceptance } = await deps.acceptances.createIfAbsent({
    id: deps.ids(),
    commitmentId: commitment.id,
    deliveryCycle: commitment.deliveryCycle,
    jsmRequestKey: null,
    jsmRequestId: null,
    customerAccountId: null,
    state: HELD,
    decidedBy: null,
    decidedAt: null,
    note: null,
    lastErrorCode: null,
    createdAt: now,
    updatedAt: now,
  });
  // Another worker may already have released it between the read and the insert.
  return acceptance.state === HELD ? { ...hold, current: acceptance } : null;
}

/**
 * Ends the hold: the audit event first (one deterministic id per commitment and cycle, so retries and
 * concurrent workers write it once), then the compare-and-set that lets the next recompute raise
 * exactly one request. Returns false when somebody else already released it.
 */
export async function releaseGapHold(
  deps: Deps,
  commitment: Commitment,
  hold: GapHold,
  how: ReleaseMethod,
  correlationId: string,
): Promise<boolean> {
  const row = hold.current;
  if (row?.state !== HELD) return false;
  await appendAudit(deps, {
    id: deterministicUuid(`gap-hold-released:${commitment.id}:${String(commitment.deliveryCycle)}`),
    commitmentId: commitment.id,
    type: 'GAP_HOLD_RELEASED',
    actor: how.method === 'EDITOR' ? how.actor : 'system:kept',
    before: { acceptance: HELD, deliveryCycle: commitment.deliveryCycle },
    after: {
      method: how.method,
      deliveryCycle: commitment.deliveryCycle,
      ...(how.method === 'EDITOR' ? { reason: how.reason } : {}),
    },
    correlationId,
  });
  const cas = await deps.acceptances.update(
    { ...row, state: 'PENDING_REQUEST', updatedAt: deps.clock.now() },
    HELD,
  );
  return cas === 'OK';
}

/**
 * An Editor's explicit "the gap is fixed, ask the customer again". It only lifts the hold: it never
 * marks anything delivered or fulfilled, and the next request is still raised only when Jira shows
 * the work Done. Only Commitment Editors, never the portal; a reason is required and audited.
 */
export async function markReadyForReacceptance(
  deps: Deps,
  caller: Caller,
  id: string,
  reason: unknown,
): Promise<Result<{ readonly released: true; readonly deliveryCycle: number }>> {
  const allowed = await requireEditor(deps, caller);
  if (!allowed.ok) return allowed;
  const clean = typeof reason === 'string' ? reason.trim() : '';
  if (clean.length < MIN_READY_REASON) {
    return err(
      validationError(
        'reason',
        `Say what was fixed, in at least ${String(MIN_READY_REASON)} characters.`,
      ),
    );
  }
  if (clean.length > MAX_REASON) return err(validationError('reason', 'The reason is too long.'));

  const commitment = await deps.commitments.getById(id);
  if (commitment === null) return err(notFound('Commitment'));
  const hold = await ensureGapHold(deps, commitment);
  if (hold === null) {
    return err(conflict('No customer gap report is waiting for redelivery on this commitment.'));
  }
  const released = await releaseGapHold(
    deps,
    commitment,
    hold,
    { method: 'EDITOR', actor: caller.accountId, reason: clean },
    deps.ids(),
  );
  if (!released) return err(conflict('This commitment was already marked ready.'));
  try {
    await deps.queue.enqueue(commitment.id, 'gap_hold_released');
  } catch {
    // The hold is released either way; the next Jira event or the daily sweep recomputes.
    deps.logger.warn('recompute.enqueue_failed', { commitmentId: commitment.id });
  }
  return ok({ released: true, deliveryCycle: commitment.deliveryCycle });
}
