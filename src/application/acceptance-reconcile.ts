import type { AuditEvent } from '../domain/audit/audit-event';
import type { Commitment } from '../domain/commitments/commitment.entity';
import { isRequestMarker, summaryCarriesMarker } from '../domain/commitments/acceptance-marker';
import type { IsoInstant } from '../domain/shared/dates';
import {
  conflict,
  dependencyFailed,
  notFound,
  validationError,
} from '../domain/shared/domain-error';
import { err, ok } from '../domain/shared/result';
import type { Result } from '../domain/shared/result';
import {
  auditIds,
  CREATED_SKEW_MS,
  isDue,
  MAX_RECONCILE_REASON,
  MIN_RECONCILE_REASON,
  plusMs,
  RECONCILE_THROTTLE_MS,
  SYSTEM_ACTOR,
  UNKNOWN_MIN_WAIT_MS,
} from './acceptance-claim';
import { contactSettingKey } from './acceptance-config';
import type {
  Acceptance,
  AcceptanceClaim,
  Caller,
  CreatedRequest,
  Deps,
  RequestCandidate,
} from './ports';
import { appendAudit, requireEditor } from './support';

/**
 * RECONCILIATION of an acceptance request whose outcome Kept could not establish (ADR 0023).
 *
 * Nothing in this file ever sends a create. It reads (a JQL lookup, one request by key), and it moves
 * a row by one of the claim-path statements. The only way back to a create is an Editor action that
 * puts the row in PENDING_REQUEST, after which the normal claim and fence apply again.
 */

/** What reconcile needs to know about a commitment. */
type Subject = Pick<Commitment, 'id' | 'customerKey'>;

const REQUEST_KEY_RE = /^[A-Z][A-Z0-9_]{1,19}-[1-9][0-9]{0,8}$/;
const AUDIT_HISTORY_LIMIT = 500;

export type RequestMethod = 'CREATED' | 'ADOPTED_BY_LOOKUP' | 'LINKED_BY_EDITOR';

async function reload(deps: Deps, row: Acceptance): Promise<Acceptance> {
  return (await deps.acceptances.getByCommitmentCycle(row.commitmentId, row.deliveryCycle)) ?? row;
}

// ---------------------------------------------------------------------------------------------
// Recording a request that is known to exist
// ---------------------------------------------------------------------------------------------

export interface KnownRequest {
  readonly commitmentId: string;
  readonly deliveryCycle: number;
  readonly acceptanceId: string;
  /** The claim token of the attempt that produced the request (as read, for adoption and linking). */
  readonly token: string;
  readonly request: CreatedRequest;
  readonly method: RequestMethod;
  readonly attempt: number;
  readonly marker: string | null;
  readonly actor: string;
  readonly correlationId: string;
}

/**
 * Records that a request exists: the audit event first (a deterministic id, so a replay, an adopter
 * and the sender write it once), then the token-guarded statement. When the statement changes
 * nothing the row has moved on. If it holds this very request the work is done; otherwise the
 * request is an extra one nobody linked, which is audited as `LATE_RESULT` so a person can close it.
 * Returns true when the row ends up holding this request.
 */
export async function recordRequestKnown(deps: Deps, k: KnownRequest): Promise<boolean> {
  await appendAudit(deps, {
    id: auditIds.requested(k.commitmentId, k.deliveryCycle, k.attempt),
    commitmentId: k.commitmentId,
    type: 'ACCEPTANCE_REQUESTED',
    actor: k.actor,
    before: null,
    after: {
      requestKey: k.request.requestKey,
      deliveryCycle: k.deliveryCycle,
      method: k.method,
      attempt: k.attempt,
      marker: k.marker,
    },
    correlationId: k.correlationId,
  });
  const recorded = await deps.acceptances.recordCreated({
    id: k.acceptanceId,
    token: k.token,
    request: k.request,
    at: deps.clock.now(),
  });
  if (recorded) return true;
  const current = await deps.acceptances.getByCommitmentCycle(k.commitmentId, k.deliveryCycle);
  if (current?.jsmRequestKey === k.request.requestKey) return true;
  await appendAudit(deps, {
    id: auditIds.reconciled(
      k.commitmentId,
      k.deliveryCycle,
      k.attempt,
      `LATE_RESULT:${k.request.requestKey}`,
    ),
    commitmentId: k.commitmentId,
    type: 'ACCEPTANCE_RECONCILED',
    actor: SYSTEM_ACTOR,
    before: null,
    after: {
      action: 'LATE_RESULT',
      requestKey: k.request.requestKey,
      deliveryCycle: k.deliveryCycle,
      attempt: k.attempt,
      marker: k.marker,
      method: k.method,
    },
    correlationId: k.correlationId,
  });
  deps.logger.warn('acceptance.late_result', {
    commitmentId: k.commitmentId,
    deliveryCycle: k.deliveryCycle,
    attempt: k.attempt,
    correlationId: k.correlationId,
  });
  return false;
}

// ---------------------------------------------------------------------------------------------
// The adoption predicate
// ---------------------------------------------------------------------------------------------

interface Evidence {
  /** Markers a request may legitimately carry: the row's own and any recorded for this cycle. */
  readonly markers: readonly string[];
  readonly deliveryCycle: number;
  /** The mapped portal customer: the only reporter whose request may be adopted. */
  readonly contact: string | null;
  readonly rowId: string;
  readonly rowCreatedAt: IsoInstant;
}

/**
 * A request is adopted only when ALL hold: the summary's final bracketed group equals one of the
 * markers and this cycle (anchored parse, never a substring), the reporter is the mapped contact, the
 * creator is a Forge app (Kept raised it), it was created no earlier than the row (less clock skew),
 * and the key is not already linked to another row. Anything less is not a match.
 */
async function passesPredicate(
  deps: Deps,
  candidate: RequestCandidate,
  e: Evidence,
): Promise<boolean> {
  if (!e.markers.some((m) => summaryCarriesMarker(candidate.summary, m, e.deliveryCycle))) {
    return false;
  }
  if (!candidate.creatorIsApp) return false;
  if (candidate.reporterAccountId === null || candidate.reporterAccountId !== e.contact) {
    return false;
  }
  if (
    candidate.createdAt === null ||
    Date.parse(candidate.createdAt) < Date.parse(e.rowCreatedAt) - CREATED_SKEW_MS
  ) {
    return false;
  }
  const linked = await deps.acceptances.getByRequestKey(candidate.requestKey);
  return linked === null || linked.id === e.rowId;
}

async function contactOf(deps: Deps, commitment: Subject): Promise<string | null> {
  return deps.settings.get(contactSettingKey(commitment.customerKey));
}

function asRequest(c: RequestCandidate): CreatedRequest {
  // The reporter is checked non-null by the predicate before this is used.
  return {
    requestKey: c.requestKey,
    requestId: c.requestId,
    reporterAccountId: c.reporterAccountId ?? '',
  };
}

// ---------------------------------------------------------------------------------------------
// Automatic reconciliation (recompute, daily sweep, Editor re-evaluate)
// ---------------------------------------------------------------------------------------------

/**
 * Moves an in-flight row forward as far as the evidence allows, and never sends:
 *  - an expired REQUESTING (nothing was sent) goes back to PENDING_REQUEST;
 *  - an expired REQUEST_DISPATCHED (the create may have left) becomes REQUEST_OUTCOME_UNKNOWN;
 *  - a REQUEST_OUTCOME_UNKNOWN is looked up by its marker, at most once per throttle window, and a
 *    single strict match is adopted.
 * A lookup that fails or finds nothing changes nothing: absence is not proof (the index lags).
 * Returns the row as it is afterwards.
 */
export async function reconcileAcceptance(
  deps: Deps,
  commitment: Subject,
  row: Acceptance,
  correlationId: string,
): Promise<Acceptance> {
  if (row.state === 'REQUESTING') {
    const claim = await deps.acceptances.readClaim(row.id);
    if (claim?.claimToken != null && isDue(claim.claimExpiresAt, deps.clock.now())) {
      const reaped = await deps.acceptances.expireRequesting({
        id: row.id,
        tokenRead: claim.claimToken,
        at: deps.clock.now(),
      });
      if (reaped) {
        deps.logger.info('acceptance.claim_expired', {
          commitmentId: row.commitmentId,
          deliveryCycle: row.deliveryCycle,
          correlationId,
        });
      }
    }
    return reload(deps, row);
  }

  let current = row;
  if (current.state === 'REQUEST_DISPATCHED') {
    const claim = await deps.acceptances.readClaim(current.id);
    if (claim?.claimToken == null || !isDue(claim.claimExpiresAt, deps.clock.now())) return current;
    await appendAudit(deps, {
      id: auditIds.unknown(current.commitmentId, current.deliveryCycle, claim.attemptCount),
      commitmentId: current.commitmentId,
      type: 'ACCEPTANCE_OUTCOME_UNKNOWN',
      actor: SYSTEM_ACTOR,
      before: { state: 'REQUEST_DISPATCHED' },
      after: {
        deliveryCycle: current.deliveryCycle,
        reason: 'LEASE_EXPIRED',
        attempt: claim.attemptCount,
        marker: claim.requestMarker,
      },
      correlationId,
    });
    await deps.acceptances.expireDispatched({
      id: current.id,
      tokenRead: claim.claimToken,
      at: deps.clock.now(),
    });
    current = await reload(deps, current);
  }

  if (current.state !== 'REQUEST_OUTCOME_UNKNOWN') return current;
  return lookupAndAdopt(deps, commitment, current, correlationId);
}

async function lookupAndAdopt(
  deps: Deps,
  commitment: Subject,
  row: Acceptance,
  correlationId: string,
): Promise<Acceptance> {
  const claim = await deps.acceptances.readClaim(row.id);
  if (claim?.claimToken == null || claim.requestMarker === null) return row;
  const now = deps.clock.now();
  // One worker per throttle window runs the lookup; the others return at once.
  const gate = await deps.acceptances.takeReconcileGate({
    id: row.id,
    at: now,
    until: plusMs(now, RECONCILE_THROTTLE_MS),
  });
  if (!gate) return row;

  let found;
  try {
    found = await deps.acceptanceGateway.lookup({
      marker: claim.requestMarker,
      deliveryCycle: row.deliveryCycle,
    });
  } catch {
    deps.logger.warn('acceptance.lookup_failed', { commitmentId: row.commitmentId, correlationId });
    return row;
  }
  if (found.kind === 'FAILED') {
    deps.logger.warn('acceptance.lookup_failed', {
      commitmentId: row.commitmentId,
      correlationId,
      code: found.code,
    });
    return row;
  }

  const evidence: Evidence = {
    markers: [claim.requestMarker],
    deliveryCycle: row.deliveryCycle,
    contact: await contactOf(deps, commitment),
    rowId: row.id,
    rowCreatedAt: row.createdAt,
  };
  const matches: RequestCandidate[] = [];
  for (const candidate of found.candidates) {
    if (await passesPredicate(deps, candidate, evidence)) matches.push(candidate);
  }

  if (matches.length === 1 && matches[0] !== undefined) {
    await recordRequestKnown(deps, {
      commitmentId: row.commitmentId,
      deliveryCycle: row.deliveryCycle,
      acceptanceId: row.id,
      token: claim.claimToken,
      request: asRequest(matches[0]),
      method: 'ADOPTED_BY_LOOKUP',
      attempt: claim.attemptCount,
      marker: claim.requestMarker,
      actor: SYSTEM_ACTOR,
      correlationId,
    });
    return reload(deps, row);
  }
  if (matches.length > 1) {
    // Two requests carry this marker: a person closes the extra one, then links the right one.
    await appendAudit(deps, {
      id: auditIds.unknown(row.commitmentId, row.deliveryCycle, claim.attemptCount, ':multiple'),
      commitmentId: row.commitmentId,
      type: 'ACCEPTANCE_OUTCOME_UNKNOWN',
      actor: SYSTEM_ACTOR,
      before: { state: 'REQUEST_OUTCOME_UNKNOWN' },
      after: {
        deliveryCycle: row.deliveryCycle,
        reason: 'MULTIPLE_MATCHES',
        attempt: claim.attemptCount,
        marker: claim.requestMarker,
        requestKeys: matches.map((m) => m.requestKey).sort(),
      },
      correlationId,
    });
  }
  return row;
}

/** `reconcileAcceptance` that never throws: a failure is logged and the row is returned as it was. */
export async function reconcileAcceptanceSafely(
  deps: Deps,
  commitment: Subject,
  row: Acceptance,
  correlationId: string,
): Promise<Acceptance> {
  try {
    return await reconcileAcceptance(deps, commitment, row, correlationId);
  } catch {
    deps.logger.error('acceptance.reconcile_failed', {
      commitmentId: row.commitmentId,
      deliveryCycle: row.deliveryCycle,
      correlationId,
    });
    return row;
  }
}

export interface ReconcileSummary {
  readonly examined: number;
  readonly failed: number;
}

/**
 * The daily repair: rows whose lease ran out, or whose outcome is unknown and due for a lookup, are
 * reconciled without waiting for their commitment to be recomputed. Capped; one failing row never
 * stops the others; sends nothing.
 */
export async function reconcileStaleAcceptances(
  deps: Deps,
  correlationId: string,
  limit: number,
): Promise<ReconcileSummary> {
  const rows = await deps.acceptances.listReconcilable(deps.clock.now(), limit);
  let failed = 0;
  for (const row of rows) {
    try {
      const commitment = await deps.commitments.getById(row.commitmentId);
      if (commitment === null) continue;
      await reconcileAcceptance(deps, commitment, row, correlationId);
    } catch {
      failed += 1;
      deps.logger.error('acceptance.reconcile_failed', {
        commitmentId: row.commitmentId,
        correlationId,
      });
    }
  }
  return { examined: rows.length, failed };
}

// ---------------------------------------------------------------------------------------------
// Editor actions
// ---------------------------------------------------------------------------------------------

type Fields = Readonly<Record<string, unknown>>;

function fieldsOf(input: unknown): Fields | null {
  return typeof input === 'object' && input !== null && !Array.isArray(input)
    ? (input as Fields)
    : null;
}

function reasonOf(fields: Fields): Result<string> {
  const raw = fields['reason'];
  const reason = typeof raw === 'string' ? raw.trim() : '';
  if (reason.length < MIN_RECONCILE_REASON) {
    return err(
      validationError(
        'reason',
        `Say what you checked, in at least ${String(MIN_RECONCILE_REASON)} characters.`,
      ),
    );
  }
  if (reason.length > MAX_RECONCILE_REASON) {
    return err(validationError('reason', 'The reason is too long.'));
  }
  return ok(reason);
}

function idOf(fields: Fields): Result<string> {
  const id = fields['id'];
  return typeof id === 'string' && id.length > 0 && id.length <= 64
    ? ok(id)
    : err(validationError('id', 'id is required.'));
}

/** Markers recorded for this cycle in earlier audit events (superseded attempts). */
function markersInAudit(events: readonly AuditEvent[], cycle: number): string[] {
  const found = new Set<string>();
  for (const event of events) {
    if (event.afterJson === null) continue;
    let after: unknown;
    try {
      after = JSON.parse(event.afterJson);
    } catch {
      continue;
    }
    const body = fieldsOf(after);
    if (body?.['deliveryCycle'] !== cycle) continue;
    for (const key of ['marker', 'supersededMarker']) {
      const value = body[key];
      if (isRequestMarker(value)) found.add(value);
    }
  }
  return [...found];
}

function flagged(events: readonly AuditEvent[], cycle: number, attempt: number): boolean {
  return events.some((event) => {
    if (event.type !== 'ACCEPTANCE_OUTCOME_UNKNOWN' || event.afterJson === null) return false;
    try {
      const body = fieldsOf(JSON.parse(event.afterJson));
      return (
        body?.['reason'] === 'MULTIPLE_MATCHES' &&
        body['deliveryCycle'] === cycle &&
        body['attempt'] === attempt
      );
    } catch {
      return false;
    }
  });
}

export type ResolveOutcome =
  | { readonly resolved: 'LINKED'; readonly requestKey: string }
  | { readonly resolved: 'RAISED_NEW' };

/**
 * An Editor's decision on a request whose outcome is unknown. Never sends a create:
 *  - `LINK`: the server reads the named request and links it only if it passes the same predicate as
 *    an automatic adoption, against the row's marker or any marker recorded for this cycle;
 *  - `RAISE_NEW`: allowed only with a reason, an explicit duplicate-risk acknowledgement, at least
 *    15 minutes as unknown, no flagged multiple matches, and a fresh server-side lookup that finds
 *    nothing carrying the marker. It audits first, then puts the row back to PENDING_REQUEST; the
 *    next recompute raises exactly one request through the normal claim and fence.
 */
export async function resolveUnknownAcceptance(
  deps: Deps,
  caller: Caller,
  input: unknown,
): Promise<Result<ResolveOutcome>> {
  const allowed = await requireEditor(deps, caller);
  if (!allowed.ok) return allowed;
  const fields = fieldsOf(input);
  if (fields === null) return err(validationError('input', 'A request body is required.'));
  const id = idOf(fields);
  if (!id.ok) return id;
  const action = fields['action'];
  if (action !== 'LINK' && action !== 'RAISE_NEW') {
    return err(validationError('action', 'Choose LINK or RAISE_NEW.'));
  }
  const reason = reasonOf(fields);
  if (!reason.ok) return reason;
  let requestKey = '';
  if (action === 'LINK') {
    const key = fields['requestKey'];
    if (typeof key !== 'string' || !REQUEST_KEY_RE.test(key)) {
      return err(validationError('requestKey', 'Enter the request key, for example SUP-12.'));
    }
    requestKey = key;
  } else if (fields['acknowledgeDuplicateRisk'] !== true) {
    return err(
      validationError(
        'acknowledgeDuplicateRisk',
        'Confirm that you understand a duplicate may result.',
      ),
    );
  }

  const commitment = await deps.commitments.getById(id.value);
  if (commitment === null) return err(notFound('Commitment'));
  const row = await deps.acceptances.getByCommitmentCycle(commitment.id, commitment.deliveryCycle);
  if (row?.state !== 'REQUEST_OUTCOME_UNKNOWN') {
    return err(conflict('This request is not waiting for a decision.'));
  }
  const claim = await deps.acceptances.readClaim(row.id);
  if (claim?.claimToken == null || claim.requestMarker === null) {
    return err(conflict('This request has no recorded attempt to reconcile.'));
  }
  const correlationId = deps.ids();
  return action === 'LINK'
    ? linkRequest(deps, caller, commitment, row, claim, requestKey, reason.value, correlationId)
    : raiseNewRequest(deps, caller, commitment, row, claim, reason.value, correlationId);
}

async function linkRequest(
  deps: Deps,
  caller: Caller,
  commitment: Subject,
  row: Acceptance,
  claim: AcceptanceClaim,
  requestKey: string,
  reason: string,
  correlationId: string,
): Promise<Result<ResolveOutcome>> {
  const token = claim.claimToken;
  const marker = claim.requestMarker;
  if (token === null || marker === null) return err(conflict('Nothing to link.'));
  let read;
  try {
    read = await deps.acceptanceGateway.readRequest(requestKey);
  } catch {
    return err(dependencyFailed('The request could not be read from Jira Service Management.'));
  }
  if (read.kind === 'NOT_FOUND') return err(notFound('Request'));
  if (read.kind === 'FAILED') {
    return err(dependencyFailed('The request could not be read from Jira Service Management.'));
  }
  const history = await deps.audit.listByCommitment(commitment.id, AUDIT_HISTORY_LIMIT);
  const markers = [...new Set([marker, ...markersInAudit(history, row.deliveryCycle)])];
  const passes = await passesPredicate(deps, read.candidate, {
    markers,
    deliveryCycle: row.deliveryCycle,
    contact: await contactOf(deps, commitment),
    rowId: row.id,
    rowCreatedAt: row.createdAt,
  });
  if (!passes) {
    return err(
      conflict(
        'That request does not belong to this one: its marker, reporter or creator does not match.',
      ),
    );
  }
  await appendAudit(deps, {
    id: auditIds.reconciled(commitment.id, row.deliveryCycle, claim.attemptCount, 'LINK'),
    commitmentId: commitment.id,
    type: 'ACCEPTANCE_RECONCILED',
    actor: caller.accountId,
    before: { state: 'REQUEST_OUTCOME_UNKNOWN' },
    after: {
      action: 'LINK',
      requestKey,
      reason,
      deliveryCycle: row.deliveryCycle,
      attempt: claim.attemptCount,
    },
    correlationId,
  });
  const recorded = await recordRequestKnown(deps, {
    commitmentId: commitment.id,
    deliveryCycle: row.deliveryCycle,
    acceptanceId: row.id,
    token,
    request: asRequest(read.candidate),
    method: 'LINKED_BY_EDITOR',
    attempt: claim.attemptCount,
    marker,
    actor: caller.accountId,
    correlationId,
  });
  return recorded
    ? ok({ resolved: 'LINKED', requestKey })
    : err(conflict('This request was resolved by someone else.'));
}

async function raiseNewRequest(
  deps: Deps,
  caller: Caller,
  commitment: Subject,
  row: Acceptance,
  claim: AcceptanceClaim,
  reason: string,
  correlationId: string,
): Promise<Result<ResolveOutcome>> {
  const marker = claim.requestMarker;
  if (marker === null) return err(conflict('Nothing to supersede.'));
  const now = deps.clock.now();
  // The row's updated_at is the moment it became unknown (nothing else changes an unknown row).
  if (Date.parse(now) - Date.parse(row.updatedAt) < UNKNOWN_MIN_WAIT_MS) {
    return err(
      conflict(
        'Wait at least 15 minutes after the outcome became unknown before raising a new request.',
      ),
    );
  }
  const history = await deps.audit.listByCommitment(commitment.id, AUDIT_HISTORY_LIMIT);
  if (flagged(history, row.deliveryCycle, claim.attemptCount)) {
    return err(
      conflict(
        'More than one request carries this marker. Close the extra one, then link the right one.',
      ),
    );
  }
  let found;
  try {
    found = await deps.acceptanceGateway.lookup({
      marker,
      deliveryCycle: row.deliveryCycle,
    });
  } catch {
    return err(
      dependencyFailed('Jira could not be searched, so a new request cannot be raised safely.'),
    );
  }
  if (found.kind === 'FAILED') {
    return err(
      dependencyFailed('Jira could not be searched, so a new request cannot be raised safely.'),
    );
  }
  // Anything that carries the marker is a sign a request exists, whatever else is wrong with it.
  if (found.candidates.some((c) => summaryCarriesMarker(c.summary, marker, row.deliveryCycle))) {
    return err(
      conflict('A request that carries this marker exists. Link it instead of raising a new one.'),
    );
  }
  await appendAudit(deps, {
    id: auditIds.reconciled(commitment.id, row.deliveryCycle, claim.attemptCount, 'RAISE_NEW'),
    commitmentId: commitment.id,
    type: 'ACCEPTANCE_RECONCILED',
    actor: caller.accountId,
    before: { state: 'REQUEST_OUTCOME_UNKNOWN' },
    after: {
      action: 'RAISE_NEW',
      reason,
      acknowledgeDuplicateRisk: true,
      supersededMarker: marker,
      deliveryCycle: row.deliveryCycle,
      attempt: claim.attemptCount,
    },
    correlationId,
  });
  const moved = await deps.acceptances.raiseNew({ id: row.id, markerRead: marker, at: now });
  if (!moved) return err(conflict('This request was resolved by someone else.'));
  try {
    await deps.queue.enqueue(commitment.id, 'acceptance_raise_new');
  } catch {
    // The row is released either way; the next Jira event or the daily sweep recomputes.
    deps.logger.warn('recompute.enqueue_failed', { commitmentId: commitment.id });
  }
  return ok({ resolved: 'RAISED_NEW' });
}

/**
 * An Editor sends a refused request back to be raised again (for example after granting the app the
 * permission JSM refused it for). A refusal class proves the request was not created, so no
 * duplicate-risk acknowledgement is needed; the reason and the actor are audited.
 */
export async function retryRefusedAcceptance(
  deps: Deps,
  caller: Caller,
  input: unknown,
): Promise<Result<{ readonly retried: true }>> {
  const allowed = await requireEditor(deps, caller);
  if (!allowed.ok) return allowed;
  const fields = fieldsOf(input);
  if (fields === null) return err(validationError('input', 'A request body is required.'));
  const id = idOf(fields);
  if (!id.ok) return id;
  const reason = reasonOf(fields);
  if (!reason.ok) return reason;
  const commitment = await deps.commitments.getById(id.value);
  if (commitment === null) return err(notFound('Commitment'));
  const row = await deps.acceptances.getByCommitmentCycle(commitment.id, commitment.deliveryCycle);
  if (row?.state !== 'REQUEST_REFUSED') {
    return err(conflict('This request was not refused, so there is nothing to retry.'));
  }
  const claim = await deps.acceptances.readClaim(row.id);
  if (claim?.requestMarker == null) return err(conflict('This request has no recorded attempt.'));
  await appendAudit(deps, {
    id: auditIds.reconciled(commitment.id, row.deliveryCycle, claim.attemptCount, 'RETRY'),
    commitmentId: commitment.id,
    type: 'ACCEPTANCE_RECONCILED',
    actor: caller.accountId,
    before: { state: 'REQUEST_REFUSED' },
    after: {
      action: 'RETRY',
      code: row.lastErrorCode,
      reason: reason.value,
      deliveryCycle: row.deliveryCycle,
      attempt: claim.attemptCount,
    },
    correlationId: deps.ids(),
  });
  const moved = await deps.acceptances.retryRefused({
    id: row.id,
    markerRead: claim.requestMarker,
    at: deps.clock.now(),
  });
  if (!moved) return err(conflict('This request was resolved by someone else.'));
  try {
    await deps.queue.enqueue(commitment.id, 'acceptance_retry');
  } catch {
    deps.logger.warn('recompute.enqueue_failed', { commitmentId: commitment.id });
  }
  return ok({ retried: true });
}
