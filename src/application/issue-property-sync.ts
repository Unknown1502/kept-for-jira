import { isOpenLifecycleState } from '../domain/commitments/commitment.entity';
import type { EvaluationStatus } from '../domain/forecast/forecast.types';
import type { DateOnly } from '../domain/shared/dates';
import type { Deps, KeptIssueProperty } from './ports';

/** Worst first. UNKNOWN outranks WATCH/ON_TRACK so an unverified promise is never shown as healthy. */
const SEVERITY: readonly EvaluationStatus[] = [
  'BREACHED',
  'AT_RISK',
  'UNPLANNED',
  'UNKNOWN',
  'WATCH',
  'ON_TRACK',
  'DELIVERED',
];

export function worstStatus(statuses: readonly EvaluationStatus[]): EvaluationStatus | null {
  for (const candidate of SEVERITY) if (statuses.includes(candidate)) return candidate;
  return null;
}

/**
 * Recomputes the derived `kept-commitments` property for one issue from the SQL ledger (the source
 * of truth) and writes it. Recoverable: the issue is first marked DIRTY in SQL, the property is
 * written, and only then is the mark cleared (and only if no newer change re-marked it). A failed
 * or interrupted write leaves the mark, which the daily repair works through. Never throws: the
 * property is a derived index and must not fail the evaluation that triggered it. Idempotent.
 */
export async function syncIssueProperty(deps: Deps, issueId: string): Promise<boolean> {
  const dirtyAt = deps.clock.now();
  try {
    await deps.propertySync.markDirty(issueId, dirtyAt);
  } catch {
    deps.logger.error('issue_property.mark_failed', { issueId });
    return false;
  }
  try {
    const ids = await deps.links.commitmentIdsForIssue(issueId);
    const open: { status: EvaluationStatus; due: DateOnly }[] = [];
    for (const id of ids) {
      const c = await deps.commitments.getById(id);
      if (c !== null && isOpenLifecycleState(c.lifecycleState)) {
        open.push({ status: c.riskStatus, due: c.dueDate });
      }
    }
    const value: KeptIssueProperty | null =
      open.length === 0
        ? null
        : {
            activeCount: open.length,
            earliestDueDate: open.map((o) => o.due).sort()[0] ?? null,
            worstStatus: worstStatus(open.map((o) => o.status)),
          };
    await deps.issueProperties.write(issueId, value);
    await deps.propertySync.clear(issueId, dirtyAt);
    return true;
  } catch {
    deps.logger.error('issue_property.sync_failed', { issueId });
    await deps.propertySync.recordFailure(issueId, 'WRITE_FAILED').catch(() => undefined);
    return false;
  }
}

export interface PropertyRepair {
  readonly repaired: number;
  readonly stillFailing: number;
}

/** Daily repair of every issue still marked dirty. Safe to run repeatedly and concurrently. */
export async function repairIssueProperties(deps: Deps): Promise<PropertyRepair> {
  const dirty = await deps.propertySync.listDirty(200);
  let repaired = 0;
  let stillFailing = 0;
  for (const { issueId } of dirty) {
    if (await syncIssueProperty(deps, issueId)) repaired += 1;
    else stillFailing += 1;
  }
  return { repaired, stillFailing };
}
