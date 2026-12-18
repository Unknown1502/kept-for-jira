import { assessEvidence } from '../domain/forecast/evidence-quality';
import type { EvidenceQuality, IssueEvidence } from '../domain/forecast/evidence-quality';
import { notFound } from '../domain/shared/domain-error';
import { err, ok } from '../domain/shared/result';
import type { Result } from '../domain/shared/result';
import type { Caller, Deps } from './ports';

/** Evidence quality of one promise, with when it was read so a stale screen can say so. */
export interface EvidenceQualityView extends EvidenceQuality {
  readonly commitmentId: string;
  readonly readOn: string;
}

/**
 * READ ONLY. Judges the Jira work linked to one commitment (assignee, fix version, last update,
 * resolved-but-unreleased). It never touches the forecast, the stored risk, the audit trail or
 * Jira, carries no ARR, and reports anything Jira did not answer as unverified, never as healthy.
 */
export async function getEvidenceQuality(
  deps: Deps,
  _caller: Caller,
  id: string,
): Promise<Result<EvidenceQualityView>> {
  const commitment = await deps.commitments.getById(id);
  if (commitment === null) return err(notFound('Commitment'));
  const links = await deps.links.listActive(commitment.id);
  let evidence: readonly IssueEvidence[];
  try {
    evidence = await deps.evidence.read(links);
  } catch {
    deps.logger.error('evidence.read_failed', {});
    evidence = links.map((l): IssueEvidence => ({
      read: 'FAILED',
      issueId: l.issueId,
      issueKey: l.issueKey,
      role: l.role,
    }));
  }
  const quality = assessEvidence(evidence, deps.clock.today());
  return ok({ ...quality, commitmentId: commitment.id, readOn: deps.clock.today() });
}
