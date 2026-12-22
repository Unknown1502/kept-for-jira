import { privacy } from '@forge/api';

import type { AccountUpdate, PersonalDataReporter } from '../application/personal-data-report';
import { isReportableAccountId } from '../domain/privacy/personal-data';

/** The Forge helper's shape: it calls Atlassian's report-accounts API in batches of 90. */
export type ReportPersonalData = (
  accounts: { accountId: string; updatedAt: string }[],
) => Promise<readonly unknown[]>;

/**
 * Adapter over `privacy.reportPersonalData` (scope `report:personal-data`, ADR 0024). The answer is
 * untrusted: only well-formed `closed` / `updated` entries for real account IDs are passed on. Any
 * failure (rejection, non-2xx, an answer that is not a list) is FAILED, so nothing is marked reported.
 */
export function createPrivacyReporter(
  report: ReportPersonalData = privacy.reportPersonalData,
): PersonalDataReporter {
  return {
    async report(accounts) {
      if (accounts.length === 0) return { ok: true, updates: [] };
      let answer: unknown;
      try {
        answer = await report(
          accounts.map((a) => ({ accountId: a.accountId, updatedAt: a.updatedAt })),
        );
      } catch {
        return { ok: false, reason: 'FAILED' };
      }
      if (!Array.isArray(answer)) return { ok: false, reason: 'FAILED' };
      const updates: AccountUpdate[] = [];
      for (const entry of answer as unknown[]) {
        if (typeof entry !== 'object' || entry === null) continue;
        const { accountId, status } = entry as { accountId?: unknown; status?: unknown };
        if (!isReportableAccountId(accountId)) continue;
        if (status === 'closed' || status === 'updated') updates.push({ accountId, status });
      }
      return { ok: true, updates };
    },
  };
}
