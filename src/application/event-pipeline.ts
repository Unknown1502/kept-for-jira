import type { IsoInstant } from '../domain/shared/dates';
import { isOpenLifecycleState } from '../domain/commitments/commitment.entity';
import { normalizeJiraEvent, parseNormalizedEvent } from './jira-events';
import type { NormalizedEvent, SubscribedEvent } from './jira-events';
import type { Deps } from './ports';
import { recomputeCommitment } from './recompute';

/**
 * Event pipeline (ADR 0009):
 *   trigger -> ingestJiraEvent (validate, relevance, fingerprint, durable inbox row, queue push)
 *           -> queue -> processQueueMessage (fresh facts, one engine, persist, audit, notify)
 * Every step is idempotent and the inbox row is the recovery record, so a crash anywhere leaves a
 * state the daily sweep (`repairInbox`) can finish.
 */

/** Versioned queue message. Identifiers only: no issue data, no customer data, no ARR. */
export type QueueMessage =
  | { readonly v: 1; readonly kind: 'EVENT'; readonly fingerprint: string }
  | {
      readonly v: 1;
      readonly kind: 'COMMITMENT';
      readonly commitmentId: string;
      readonly reason: string;
    };

export const MAX_ATTEMPTS = 6;
const PROCESSING_LEASE_SECONDS = 15 * 60;
const MAX_COMMITMENTS_PER_EVENT = 200;
/** A queued event that nobody picked up for this long is pushed again by the sweep. */
export const STALL_SECONDS = 10 * 60;
export const INBOX_RETENTION_DAYS = 14;

export type IngestResult =
  | { readonly kind: 'IGNORED'; readonly reason: string }
  | { readonly kind: 'INVALID'; readonly reason: string }
  | { readonly kind: 'DUPLICATE'; readonly fingerprint: string }
  | { readonly kind: 'QUEUED'; readonly fingerprint: string }
  /** Stored but not queued: the queue refused it. The sweep re-queues it. Never swallowed. */
  | { readonly kind: 'QUEUE_FAILED'; readonly fingerprint: string };

export async function ingestJiraEvent(
  deps: Deps,
  sourceEvent: SubscribedEvent,
  payload: unknown,
): Promise<IngestResult> {
  const receivedAt = deps.clock.now();
  const normalized = normalizeJiraEvent(sourceEvent, payload, receivedAt);
  if (normalized.kind === 'INVALID') {
    deps.logger.warn('event.invalid', { sourceEvent, reason: normalized.reason });
    return normalized;
  }
  if (normalized.kind === 'IGNORED') {
    deps.logger.info('event.ignored', { sourceEvent, reason: normalized.reason });
    return normalized;
  }
  const event = normalized.event;
  const registered = await deps.inbox.register({
    fingerprint: event.fingerprint,
    eventType: event.sourceEvent,
    eventAt: event.eventAt,
    receivedAt,
    payload: JSON.stringify(event),
  });
  if (registered === 'EXISTS') {
    const existing = await deps.inbox.get(event.fingerprint);
    // A repeat of an event that is already queued, running or finished is dropped. A repeat of one
    // that never reached the queue is the chance to queue it.
    if (existing !== null && existing.state !== 'PENDING' && existing.state !== 'RETRY_PENDING') {
      deps.logger.info('event.duplicate', { fingerprint: event.fingerprint.slice(0, 12) });
      return { kind: 'DUPLICATE', fingerprint: event.fingerprint };
    }
  }
  return pushToQueue(deps, event.fingerprint);
}

async function pushToQueue(deps: Deps, fingerprint: string): Promise<IngestResult> {
  try {
    await deps.queue.enqueueEvent(fingerprint);
  } catch {
    deps.logger.error('event.enqueue_failed', { fingerprint: fingerprint.slice(0, 12) });
    return { kind: 'QUEUE_FAILED', fingerprint };
  }
  await deps.inbox.markQueued(fingerprint, deps.clock.now());
  return { kind: 'QUEUED', fingerprint };
}

// ---------------------------------------------------------------------------------------------
// Worker
// ---------------------------------------------------------------------------------------------

export type WorkerOutcome =
  | { readonly kind: 'DONE'; readonly recomputed: number; readonly timings: StageTimings }
  | { readonly kind: 'DUPLICATE' }
  /** Transient: the platform should redeliver after `retryAfterSeconds`. */
  | { readonly kind: 'RETRY'; readonly reason: string; readonly retryAfterSeconds: number }
  /** Permanent: retrying cannot help. Recorded, logged, not retried. */
  | { readonly kind: 'PERMANENT'; readonly reason: string };

export interface StageTimings {
  /** Jira event time -> trigger received (null when the payload had no timestamp). */
  readonly triggerIngressMs: number | null;
  /** Queued -> worker started. */
  readonly queueWaitMs: number | null;
  /** Worker started -> finished. */
  readonly workerMs: number;
  /** Event time -> worker finished, the end-to-end figure. */
  readonly endToEndMs: number | null;
  readonly commitments: number;
}

function ms(from: IsoInstant | null, to: IsoInstant): number | null {
  return from === null ? null : Math.max(0, Date.parse(to) - Date.parse(from));
}

function backoff(attempt: number, hint: number | null): number {
  return Math.min(Math.max(hint ?? 0, 2 ** Math.min(attempt, 8) * 5), 900);
}

/** Which affected commitments an event touches, resolved from the ledger and (read-only) Jira. */
async function affectedCommitments(
  deps: Deps,
  event: NormalizedEvent,
): Promise<
  | { readonly ok: true; readonly ids: readonly string[]; readonly fanOutAll: boolean }
  | { readonly ok: false; readonly transient: boolean; readonly reason: string }
> {
  const issueIds = new Set<string>();
  if (event.kind !== 'VERSION_CHANGED' && event.issueId !== null) {
    issueIds.add(event.issueId);
    if (event.kind === 'ISSUE_UPDATED') {
      // A change to a child moves the epic's forecast: also look at the parent.
      const parent = await deps.eventResolver.parentOf(event.issueId);
      if (parent.ok) {
        if (parent.parentId !== null) issueIds.add(parent.parentId);
      } else if (parent.reason === 'RATE_LIMITED' || parent.reason === 'FETCH_FAILED') {
        return { ok: false, transient: true, reason: `PARENT_${parent.reason}` };
      }
      // NOT_FOUND / PERMISSION_DENIED: the issue itself is still handled via the persisted links.
    }
  } else if (event.versionId !== null) {
    const found = await deps.eventResolver.issuesWithVersion(event.versionId);
    if (!found.ok) {
      if (found.reason === 'RATE_LIMITED' || found.reason === 'FETCH_FAILED') {
        return { ok: false, transient: true, reason: `VERSION_${found.reason}` };
      }
      // The version is gone (deleted/merged away) or unreadable: no way to know which issues it
      // touched, so re-evaluate everything that is open rather than miss a delivery change.
      return { ok: true, ids: [], fanOutAll: true };
    }
    for (const id of found.issueIds) issueIds.add(id);
    if (found.truncated) return { ok: true, ids: [], fanOutAll: true };
  }
  const commitmentIds = new Set<string>();
  for (const id of issueIds) {
    for (const c of await deps.links.commitmentIdsForIssue(id)) commitmentIds.add(c);
  }
  return { ok: true, ids: [...commitmentIds].sort(), fanOutAll: false };
}

export interface MessageContext {
  /** `retryContext.retryCount` from the platform, 0 on the first delivery. */
  readonly retryCount: number;
}

/**
 * Consumer entry. Returns what the platform wrapper should do; never throws for expected failures.
 * Safe to call any number of times, concurrently or out of order, for the same message.
 */
export async function processQueueMessage(
  deps: Deps,
  raw: unknown,
  _context: MessageContext = { retryCount: 0 },
): Promise<WorkerOutcome> {
  const message = parseMessage(raw);
  if (message === null) {
    deps.logger.error('worker.invalid_message', {});
    return { kind: 'PERMANENT', reason: 'INVALID_MESSAGE' };
  }
  if (message.kind === 'COMMITMENT') return processCommitmentMessage(deps, message);
  return processEventMessage(deps, message.fingerprint);
}

function parseMessage(raw: unknown): QueueMessage | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const m = raw as Record<string, unknown>;
  if (m['v'] !== 1) return null;
  if (
    m['kind'] === 'EVENT' &&
    typeof m['fingerprint'] === 'string' &&
    /^[0-9a-f]{64}$/.test(m['fingerprint'])
  ) {
    return { v: 1, kind: 'EVENT', fingerprint: m['fingerprint'] };
  }
  if (
    m['kind'] === 'COMMITMENT' &&
    typeof m['commitmentId'] === 'string' &&
    /^[0-9a-f-]{36}$/.test(m['commitmentId']) &&
    typeof m['reason'] === 'string'
  ) {
    return {
      v: 1,
      kind: 'COMMITMENT',
      commitmentId: m['commitmentId'],
      reason: m['reason'].slice(0, 40),
    };
  }
  return null;
}

async function recomputeOne(
  deps: Deps,
  commitmentId: string,
  trigger: string,
  correlationId: string,
): Promise<'DONE' | 'TRANSIENT' | 'SKIPPED'> {
  try {
    const r = await recomputeCommitment(deps, { commitmentId, trigger, correlationId });
    if (r.ok) return 'DONE';
    if (r.error.code === 'NOT_FOUND') return 'SKIPPED';
    // CONFLICT / DEPENDENCY_FAILED are retryable by construction (another worker, Jira, notifier).
    deps.logger.warn('worker.commitment_failed', {
      commitmentId,
      code: r.error.code,
      correlationId,
    });
    return 'TRANSIENT';
  } catch {
    deps.logger.error('worker.commitment_threw', { commitmentId, correlationId });
    return 'TRANSIENT';
  }
}

async function processCommitmentMessage(
  deps: Deps,
  message: Extract<QueueMessage, { kind: 'COMMITMENT' }>,
): Promise<WorkerOutcome> {
  const started = deps.clock.now();
  const result = await recomputeOne(
    deps,
    message.commitmentId,
    `queue:${message.reason}`,
    deps.ids(),
  );
  if (result === 'TRANSIENT')
    return { kind: 'RETRY', reason: 'RECOMPUTE_FAILED', retryAfterSeconds: 30 };
  const done = deps.clock.now();
  return {
    kind: 'DONE',
    recomputed: result === 'DONE' ? 1 : 0,
    timings: {
      triggerIngressMs: null,
      queueWaitMs: null,
      workerMs: ms(started, done) ?? 0,
      endToEndMs: null,
      commitments: result === 'DONE' ? 1 : 0,
    },
  };
}

async function processEventMessage(deps: Deps, fingerprint: string): Promise<WorkerOutcome> {
  const row = await deps.inbox.get(fingerprint);
  if (row === null) {
    deps.logger.error('worker.unknown_event', { fingerprint: fingerprint.slice(0, 12) });
    return { kind: 'PERMANENT', reason: 'UNKNOWN_EVENT' };
  }
  if (row.state === 'COMPLETED') return { kind: 'DUPLICATE' };
  if (row.state === 'FAILED_PERMANENT')
    return { kind: 'PERMANENT', reason: row.lastError ?? 'FAILED' };

  const started = deps.clock.now();
  if (!(await deps.inbox.claimProcessing(fingerprint, started, PROCESSING_LEASE_SECONDS))) {
    return { kind: 'RETRY', reason: 'IN_PROGRESS_ELSEWHERE', retryAfterSeconds: 30 };
  }
  const attempt = row.attempts + 1;
  const fail = async (
    reason: string,
    transient: boolean,
    hint: number | null = null,
  ): Promise<WorkerOutcome> => {
    const at = deps.clock.now();
    if (transient && attempt < MAX_ATTEMPTS) {
      await deps.inbox.markRetry(fingerprint, at, reason);
      deps.logger.warn('worker.retry', { fingerprint: fingerprint.slice(0, 12), reason, attempt });
      return { kind: 'RETRY', reason, retryAfterSeconds: backoff(attempt, hint) };
    }
    await deps.inbox.markFailed(
      fingerprint,
      at,
      transient ? `EXHAUSTED_${reason}`.slice(0, 64) : reason,
    );
    deps.logger.error('worker.failed_permanently', {
      fingerprint: fingerprint.slice(0, 12),
      reason,
      attempt,
    });
    return { kind: 'PERMANENT', reason };
  };

  const event = parseNormalizedEvent(row.payload);
  if (event === null) return fail('CORRUPT_EVENT', false);

  let affected;
  try {
    affected = await affectedCommitments(deps, event);
  } catch {
    return fail('RESOLVE_FAILED', true);
  }
  if (!affected.ok) return fail(affected.reason, affected.transient);

  let ids = affected.ids;
  if (affected.fanOutAll) {
    const open: string[] = [];
    let after: string | null = null;
    for (;;) {
      const batch = await deps.commitments.listOpen(after, 100);
      if (batch.length === 0) break;
      for (const c of batch) if (isOpenLifecycleState(c.lifecycleState)) open.push(c.id);
      after = batch[batch.length - 1]?.id ?? null;
      if (batch.length < 100 || after === null || open.length >= MAX_COMMITMENTS_PER_EVENT) break;
    }
    ids = open;
  }

  const correlationId = fingerprint.slice(0, 16);
  let transient = false;
  let recomputed = 0;
  for (const id of ids.slice(0, MAX_COMMITMENTS_PER_EVENT)) {
    const r = await recomputeOne(deps, id, `event:${event.sourceEvent}`, correlationId);
    if (r === 'DONE') recomputed += 1;
    else if (r === 'TRANSIENT') transient = true;
  }
  // Re-run the whole event if any commitment failed: recompute is idempotent, so the ones that
  // already succeeded are no-ops, and an event is never marked complete with work undone.
  if (transient) return fail('RECOMPUTE_INCOMPLETE', true);

  const done = deps.clock.now();
  const timings: StageTimings = {
    triggerIngressMs: ms(event.eventAt, row.receivedAt),
    queueWaitMs: ms(row.queuedAt, started),
    workerMs: ms(started, done) ?? 0,
    endToEndMs: ms(event.eventAt, done),
    commitments: recomputed,
  };
  await deps.inbox.markCompleted(fingerprint, done, JSON.stringify(timings));
  deps.logger.info('worker.completed', {
    fingerprint: fingerprint.slice(0, 12),
    commitments: recomputed,
    workerMs: timings.workerMs,
    queueWaitMs: timings.queueWaitMs,
    triggerIngressMs: timings.triggerIngressMs,
    endToEndMs: timings.endToEndMs,
  });
  return { kind: 'DONE', recomputed, timings };
}

// ---------------------------------------------------------------------------------------------
// Repair (daily sweep)
// ---------------------------------------------------------------------------------------------

export interface InboxRepair {
  readonly requeued: number;
  readonly failedToRequeue: number;
  readonly purged: number;
}

/** Pushes every stalled event again (idempotent: the worker claims by fingerprint) and purges old rows. */
export async function repairInbox(deps: Deps): Promise<InboxRepair> {
  const stalled = await deps.inbox.listStalled(deps.clock.now(), STALL_SECONDS, 200);
  let requeued = 0;
  let failedToRequeue = 0;
  for (const row of stalled) {
    try {
      await deps.queue.enqueueEvent(row.fingerprint);
      await deps.inbox.markQueued(row.fingerprint, deps.clock.now());
      requeued += 1;
    } catch {
      failedToRequeue += 1;
      deps.logger.error('repair.enqueue_failed', { fingerprint: row.fingerprint.slice(0, 12) });
    }
  }
  const cutoff = new Date(
    Date.parse(deps.clock.now()) - INBOX_RETENTION_DAYS * 86_400_000,
  ).toISOString();
  const purged = await deps.inbox.purge(cutoff as IsoInstant, 1000);
  return { requeued, failedToRequeue, purged };
}
