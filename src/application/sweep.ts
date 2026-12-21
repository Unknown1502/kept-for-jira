import { SWEEP_RECONCILE_LIMIT } from './acceptance-claim';
import { reconcileStaleAcceptances } from './acceptance-reconcile';
import { LAST_SWEEP_KEY, recordRun } from './automation-record';
import { repairInbox } from './event-pipeline';
import { repairIssueProperties } from './issue-property-sync';
import { repairNotifications } from './notifications';
import { recomputeCommitment } from './recompute';
import { settlePendingSettings } from './settings-service';
import { flushPendingAudits } from './support';
import type { Deps } from './ports';

const BATCH = 100;

export interface SweepSummary {
  readonly examined: number;
  readonly evaluated: number;
  readonly statusChanges: number;
  readonly failures: number;
  /** Audit events found in the outbox and copied to the audit table by this run. */
  readonly auditsSettled: number;
  readonly auditsUnsettled: number;
  /** Stored events pushed to the queue again, and rows purged past retention. */
  readonly eventsRequeued: number;
  readonly eventsPurged: number;
  readonly notificationsDelivered: number;
  readonly notificationsStillFailing: number;
  readonly propertiesRepaired: number;
  readonly propertiesStillFailing: number;
}

/**
 * Daily reconciliation: re-evaluates every open commitment so a missed Jira event, a stale entity
 * property or a time-based transition (a due date passing) is repaired without any event. Each
 * commitment is isolated: one failure is logged and counted, and never stops the sweep. Because
 * recompute is idempotent, the sweep cannot duplicate notifications or evaluations.
 */
export async function dailySweep(deps: Deps, correlationId: string): Promise<SweepSummary> {
  let after: string | null = null;
  let examined = 0;
  let evaluated = 0;
  let statusChanges = 0;
  let failures = 0;

  // First repair any change whose audit copy a crash left in the outbox (ADR 0006).
  let flushed: { settled: number; failed: number };
  try {
    flushed = await flushPendingAudits(deps);
  } catch {
    // A corrupt outbox row must not stop evaluation; it is reported and counted instead.
    deps.logger.error('sweep.audit_flush_failed', { correlationId });
    flushed = { settled: 0, failed: 1 };
  }

  // The settings outbox slot is repaired the same way (ADR 0007).
  try {
    if (!(await settlePendingSettings(deps))) flushed = { ...flushed, failed: flushed.failed + 1 };
  } catch {
    deps.logger.error('sweep.settings_flush_failed', { correlationId });
    flushed = { ...flushed, failed: flushed.failed + 1 };
  }

  // Pipeline repair (ADR 0009). Each repair is idempotent and isolated: one failing never blocks
  // the others or the re-evaluation below.
  const repairs = {
    eventsRequeued: 0,
    eventsPurged: 0,
    notificationsDelivered: 0,
    notificationsStillFailing: 0,
    propertiesRepaired: 0,
    propertiesStillFailing: 0,
  };
  try {
    const r = await repairInbox(deps);
    repairs.eventsRequeued = r.requeued;
    repairs.eventsPurged = r.purged;
  } catch {
    deps.logger.error('sweep.inbox_repair_failed', { correlationId });
  }
  try {
    const r = await repairNotifications(deps);
    repairs.notificationsDelivered = r.delivered;
    repairs.notificationsStillFailing = r.stillFailing;
  } catch {
    deps.logger.error('sweep.notification_repair_failed', { correlationId });
  }

  // Requests whose outcome is unknown, or whose owner died: looked up by marker, never re-sent
  // (ADR 0023). Capped, isolated, and before the loop so a recompute sees the settled state.
  let acceptancesReconciled = 0;
  try {
    const r = await reconcileStaleAcceptances(deps, correlationId, SWEEP_RECONCILE_LIMIT);
    acceptancesReconciled = r.examined;
  } catch {
    deps.logger.error('sweep.acceptance_repair_failed', { correlationId });
  }

  for (;;) {
    const batch = await deps.commitments.listOpen(after, BATCH);
    if (batch.length === 0) break;
    for (const commitment of batch) {
      examined += 1;
      try {
        const result = await recomputeCommitment(deps, {
          commitmentId: commitment.id,
          trigger: 'daily_sweep',
          correlationId,
        });
        if (!result.ok) {
          failures += 1;
          deps.logger.warn('sweep.commitment_failed', {
            commitmentId: commitment.id,
            code: result.error.code,
            correlationId,
          });
        } else if (result.value.kind === 'EVALUATED') {
          evaluated += 1;
          if (result.value.outcome.statusChanged) statusChanges += 1;
        }
      } catch {
        failures += 1;
        deps.logger.error('sweep.commitment_threw', { commitmentId: commitment.id, correlationId });
      }
    }
    after = batch[batch.length - 1]?.id ?? null;
    if (batch.length < BATCH || after === null) break;
  }
  // Derived properties last: they mirror the freshly re-evaluated ledger.
  try {
    const r = await repairIssueProperties(deps);
    repairs.propertiesRepaired = r.repaired;
    repairs.propertiesStillFailing = r.stillFailing;
  } catch {
    deps.logger.error('sweep.property_repair_failed', { correlationId });
  }

  deps.logger.info('sweep.done', {
    ...repairs,
    acceptancesReconciled,
    examined,
    evaluated,
    statusChanges,
    failures,
    auditsSettled: flushed.settled,
    auditsUnsettled: flushed.failed,
    correlationId,
  });
  const summary: SweepSummary = {
    examined,
    evaluated,
    statusChanges,
    failures,
    auditsSettled: flushed.settled,
    auditsUnsettled: flushed.failed,
    ...repairs,
  };
  // The Automation Center reads this: counters only, written last so it proves the sweep finished.
  await recordRun(deps.settings, LAST_SWEEP_KEY, deps.clock.now(), { ...summary });
  return summary;
}

/** Event handlers stay thin: map a Jira issue to affected commitments and enqueue them. */
export async function enqueueAffectedByIssues(
  deps: Deps,
  issueIds: readonly string[],
  reason: string,
): Promise<number> {
  const affected = new Set<string>();
  for (const issueId of new Set(issueIds)) {
    for (const id of await deps.links.commitmentIdsForIssue(issueId)) affected.add(id);
  }
  for (const id of affected) await deps.queue.enqueue(id, reason);
  return affected.size;
}
