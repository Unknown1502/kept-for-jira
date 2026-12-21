import { parseInstant } from '../domain/shared/dates';
import type { IsoInstant } from '../domain/shared/dates';
import { deterministicUuid } from '../domain/shared/ids';

/**
 * Timing constants of the acceptance claim (ADR 0023). They are constants, not settings: the lease
 * is a safety property tied to the Forge function timeouts, and a contract test
 * (`tests/contract/acceptance-dispatch.test.ts`) fails if it stops outliving them.
 */

/** A claim that has not reached the fence: nothing was sent, so a short lease only delays a retry. */
export const REQUESTING_LEASE_MS = 90_000;

/**
 * From the fence on, the create may be in flight. Longer than the longest function that can send it
 * (`recompute-run`, 300 s), so an owner can never still be running when its lease is read as expired.
 */
export const DISPATCHED_LEASE_MS = 330_000;

/** At most one JQL lookup per unknown row per this interval (the index lags; D5 measures by how much). */
export const RECONCILE_THROTTLE_MS = 300_000;

/** An Editor may raise a new request only after the row has been unknown this long (D10). */
export const UNKNOWN_MIN_WAIT_MS = 900_000;

/** Clock skew tolerated between Kept and Jira when comparing creation times. A floor, not a window. */
export const CREATED_SKEW_MS = 120_000;

export const MIN_RECONCILE_REASON = 15;
export const MAX_RECONCILE_REASON = 1000;

/** Fresh markers tried before a claim gives up (a unique index refuses one another row holds). */
export const MAX_MARKER_REDRAWS = 4;

/** Rows the daily sweep reconciles per run. */
export const SWEEP_RECONCILE_LIMIT = 25;

export const SYSTEM_ACTOR = 'system:kept';

/**
 * Deterministic audit ids (ADR 0023): a replayed step, a concurrent worker or an adopter writes the
 * same event once. The attempt is the number of fences passed, so attempt 1's late result can never
 * overwrite attempt 2's record. A failure before any fence has no attempt and uses the claim token.
 */
export const auditIds = {
  requested: (commitmentId: string, cycle: number, attempt: number): string =>
    deterministicUuid(`acceptance-requested:${commitmentId}:${String(cycle)}:${String(attempt)}`),
  unknown: (commitmentId: string, cycle: number, attempt: number, tag = ''): string =>
    deterministicUuid(
      `acceptance-outcome-unknown:${commitmentId}:${String(cycle)}:${String(attempt)}${tag}`,
    ),
  failed: (commitmentId: string, cycle: number, attemptOrToken: number | string): string =>
    deterministicUuid(
      `acceptance-request-failed:${commitmentId}:${String(cycle)}:${String(attemptOrToken)}`,
    ),
  reconciled: (commitmentId: string, cycle: number, attempt: number, action: string): string =>
    deterministicUuid(
      `acceptance-reconciled:${commitmentId}:${String(cycle)}:${String(attempt)}:${action}`,
    ),
};

/** `at` plus `ms`, as an instant. */
export function plusMs(at: IsoInstant, ms: number): IsoInstant {
  const parsed = parseInstant(new Date(Date.parse(at) + ms).toISOString());
  if (!parsed.ok) throw new Error('Instant arithmetic produced an invalid timestamp.');
  return parsed.value;
}

/** True when `at` is at or after `deadline`. */
export function isDue(deadline: IsoInstant | null, at: IsoInstant): boolean {
  return deadline !== null && Date.parse(deadline) <= Date.parse(at);
}
