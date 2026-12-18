import type { EvidenceQuality, UnverifiedCheck } from '../domain/forecast/evidence-quality';

/** Wording of the evidence-quality panel. Words only: the judgement was made on the server. */

export const RISK_SEPARATION_NOTE =
  'Evidence quality does not change the risk status. Risk says whether the promise is forecast to be missed; this says whether the Jira work behind the forecast is complete and current.';

export type EvidenceTone = 'ok' | 'attention' | 'unknown';

export interface EvidenceHeadline {
  readonly label: string;
  readonly sentence: string;
  readonly tone: EvidenceTone;
}

const issues = (n: number): string => `${String(n)} ${n === 1 ? 'issue' : 'issues'}`;

export function headlineOf(q: EvidenceQuality): EvidenceHeadline {
  switch (q.headline) {
    case 'NO_EVIDENCE':
      return {
        label: 'No Jira work linked',
        sentence:
          'Link the Jira work that delivers this promise to see how healthy its evidence is.',
        tone: 'unknown',
      };
    case 'HEALTHY':
      return {
        label: 'Evidence looks healthy',
        sentence: `All ${String(q.checkedIssues)} linked ${q.checkedIssues === 1 ? 'issue' : 'issues'} passed the four checks.`,
        tone: 'ok',
      };
    case 'FLAGGED': {
      const withFlags = new Set(q.flags.map((f) => f.issueId)).size;
      const flags = `${String(q.flags.length)} ${q.flags.length === 1 ? 'flag' : 'flags'}`;
      const unchecked = q.totalIssues - q.checkedIssues;
      return {
        label: `${String(q.flags.length)} evidence ${q.flags.length === 1 ? 'flag' : 'flags'}`,
        sentence:
          `${flags} on ${String(withFlags)} of ${issues(q.checkedIssues)} checked.` +
          (unchecked > 0 ? ` ${issues(unchecked)} could not be checked.` : ''),
        tone: 'attention',
      };
    }
    case 'UNVERIFIED':
      return {
        label: 'Evidence could not be verified',
        sentence: `${String(q.checkedIssues)} of ${issues(q.totalIssues)} could be checked. What Kept could not read is unknown, which is not the same as healthy.`,
        tone: 'unknown',
      };
  }
}

export function unverifiedText(u: UnverifiedCheck): string {
  switch (u.reason) {
    case 'NOT_ACCESSIBLE':
      return `${u.issueKey}: Kept has no access to this issue, so none of its evidence was checked.`;
    case 'FAILED':
      return `${u.issueKey}: Jira did not answer, so none of its evidence was checked.`;
    case 'NOT_RETURNED':
      return `${u.issueKey}: Jira did not return its last update, so staleness is unknown.`;
  }
}
