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
 * of truth). Idempotent. Failures are logged and reported, never thrown: the property is a derived
 * index and the daily sweep repairs it, so it must not fail the evaluation that triggered it.
 */
export async function syncIssueProperty(deps: Deps, issueId: string): Promise<boolean> {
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
    return true;
  } catch {
    deps.logger.error('issue_property.sync_failed', { issueId });
    return false;
  }
}
