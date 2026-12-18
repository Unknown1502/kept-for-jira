import { formatDate } from '../application/presentation/format';
import type { ProofActor, ProofIssue, ProofPack } from '../application/proof-pack';

/** Words for the printed Proof Pack. The report itself is built and allow-listed on the server. */

export const PRINT_HINT =
  "Opens your browser's print dialog. Choose Save as PDF there if you want a file. Kept does not create the file.";

/** The engine and the customer have fixed names; a person's name is looked up by the screen. */
export function actorLabel(actor: ProofActor): string | null {
  switch (actor.kind) {
    case 'engine':
      return 'Kept engine';
    case 'customer':
      return 'Customer contact';
    case 'person':
      return null;
  }
}

export function statusLine(pack: Pick<ProofPack, 'status' | 'sections'>): string {
  if (pack.status === 'COMPLETE') return 'Complete. Every section was read.';
  const missing = pack.sections.filter((s) => s.state === 'UNAVAILABLE').map((s) => s.label);
  return `Incomplete. ${missing.join(', ')} could not be read.`;
}

export function deliveryHeadline(delivery: ProofPack['delivery']): string {
  return delivery.state === 'JIRA_WORK_RESOLVED' && delivery.jiraWorkResolvedOn !== null
    ? `Jira work resolved on ${formatDate(delivery.jiraWorkResolvedOn)}`
    : 'No delivery detected in Jira';
}

export function fixVersionText(v: ProofIssue['fixVersions'][number]): string {
  const date =
    v.releaseDate === null ? 'no release date' : `release date ${formatDate(v.releaseDate)}`;
  return `${v.name}, ${date}, ${v.released ? 'released' : 'not released'}`;
}
