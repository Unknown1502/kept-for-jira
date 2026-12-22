/**
 * Atlassian personal-data reporting (ADR 0024), run once a day by a scheduled trigger.
 *
 *  1. Scan every place Kept stores an account ID and register new ones with their oldest row time
 *     (this is also the backfill: the first run registers everything already stored).
 *  2. Forget registered IDs that are no longer stored anywhere.
 *  3. Report the IDs due this cycle (never reported, or reported 7+ days ago) with their age.
 *  4. `closed`: replace the ID with the tombstone everywhere, then forget it.
 *     `updated`: Kept keeps no profile data, so nothing to refresh; the age restarts now.
 *
 * Retry-safe: nothing is marked reported unless the report succeeded, and a closed account whose
 * erasure failed stays registered and unreported, so the next run reports and erases it again.
 * Logs carry counts only, never an account ID.
 */
import { dueForReport, newRegistrations } from '../domain/privacy/personal-data';
import type { RegisteredAccount, StoredAccount } from '../domain/privacy/personal-data';
import type { IsoInstant } from '../domain/shared/dates';
import type { Clock, Logger } from './ports';

/** Where Kept's data lives, seen as a set of account IDs. */
export interface PersonalDataStore {
  /** Every reportable account ID stored anywhere, with the oldest time a row referencing it was written. */
  scan(): Promise<readonly StoredAccount[]>;
  /** Replaces the ID with the tombstone everywhere (and deletes mappings that only point at it). */
  erase(accountId: string): Promise<number>;
}

export interface AccountRegistry {
  list(): Promise<readonly RegisteredAccount[]>;
  /** Inserts entries that do not exist yet; existing entries are left as they are. */
  add(entries: readonly StoredAccount[]): Promise<void>;
  remove(accountIds: readonly string[]): Promise<void>;
  markReported(accountIds: readonly string[], at: IsoInstant): Promise<void>;
  /** After an `updated` answer: the age starts again from `at`. */
  restart(accountId: string, at: IsoInstant): Promise<void>;
}

export interface AccountUpdate {
  readonly accountId: string;
  readonly status: 'closed' | 'updated';
}

export type ReportOutcome =
  | { readonly ok: true; readonly updates: readonly AccountUpdate[] }
  | { readonly ok: false; readonly reason: 'FAILED' };

export interface PersonalDataReporter {
  report(
    accounts: readonly { readonly accountId: string; readonly updatedAt: IsoInstant }[],
  ): Promise<ReportOutcome>;
}

export interface PersonalDataDeps {
  readonly clock: Pick<Clock, 'now'>;
  readonly logger: Logger;
  readonly store: PersonalDataStore;
  readonly registry: AccountRegistry;
  readonly reporter: PersonalDataReporter;
}

export interface PersonalDataSummary {
  readonly registered: number;
  readonly added: number;
  readonly dropped: number;
  readonly reported: number;
  readonly closed: number;
  readonly updated: number;
  /** Answers about accounts Kept did not send, or malformed ones: never acted on. */
  readonly ignored: number;
  readonly eraseFailed: number;
  readonly failed: boolean;
}

/** One run reports at most this many accounts; the rest are due on the next daily run. */
export const REPORT_BATCH_LIMIT = 500;

export async function runPersonalDataReport(
  deps: PersonalDataDeps,
  limit = REPORT_BATCH_LIMIT,
): Promise<PersonalDataSummary> {
  const now = deps.clock.now();
  const stored = await deps.store.scan();
  const before = await deps.registry.list();
  const plan = newRegistrations(stored, before);
  await deps.registry.add(plan.add);
  await deps.registry.remove(plan.drop);

  const dropped = new Set(plan.drop);
  const current: RegisteredAccount[] = [
    ...before.filter((r) => !dropped.has(r.accountId)),
    ...plan.add.map((s) => ({
      accountId: s.accountId,
      storedSince: s.firstSeenAt,
      lastReportedAt: null,
    })),
  ];
  const due = dueForReport(current, now, limit);
  const base = {
    registered: current.length,
    added: plan.add.length,
    dropped: plan.drop.length,
  };

  if (due.length === 0) {
    const summary = {
      ...base,
      reported: 0,
      closed: 0,
      updated: 0,
      ignored: 0,
      eraseFailed: 0,
      failed: false,
    };
    deps.logger.info('personal_data.report_done', summary);
    return summary;
  }

  const outcome = await deps.reporter.report(
    due.map((d) => ({ accountId: d.accountId, updatedAt: d.storedSince })),
  );
  if (!outcome.ok) {
    deps.logger.error('personal_data.report_failed', { ...base, due: due.length });
    return {
      ...base,
      reported: 0,
      closed: 0,
      updated: 0,
      ignored: 0,
      eraseFailed: 0,
      failed: true,
    };
  }

  const sent = new Set(due.map((d) => d.accountId));
  const notReported = new Set<string>();
  let closed = 0;
  let updated = 0;
  let ignored = 0;
  let eraseFailed = 0;
  for (const u of outcome.updates) {
    if (!sent.has(u.accountId)) {
      ignored += 1;
      continue;
    }
    if (u.status === 'closed') {
      notReported.add(u.accountId);
      try {
        await deps.store.erase(u.accountId);
        await deps.registry.remove([u.accountId]);
        closed += 1;
      } catch {
        eraseFailed += 1;
      }
    } else {
      await deps.registry.restart(u.accountId, now);
      updated += 1;
    }
  }

  const reported = due.map((d) => d.accountId).filter((id) => !notReported.has(id));
  await deps.registry.markReported(reported, now);

  const summary = {
    ...base,
    reported: due.length,
    closed,
    updated,
    ignored,
    eraseFailed,
    failed: eraseFailed > 0,
  };
  if (eraseFailed > 0) deps.logger.error('personal_data.erase_failed', summary);
  else deps.logger.info('personal_data.report_done', summary);
  return summary;
}
