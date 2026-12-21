/**
 * The two state dimensions that are not the engine's forecast or the lifecycle: the customer's
 * acceptance and the linked Jira work's own status words. Shared by the ledger, the risk queue and
 * the Jira issue panel so each words them identically. Reads only; nothing here decides a status.
 */
import type { Commitment } from '../../domain/commitments/commitment.entity';
import type { DeliveryFacts } from '../../domain/forecast/forecast.types';
import { readGapHold } from '../gap-hold';
import type { Deps, CommitmentLink } from '../ports';
import { ACCEPTANCE } from './commitment-view';
import type { AcceptanceLabel } from './status';

/** One linked Jira issue: its key and Jira's own status words (null when Jira could not be read). */
export interface JiraChip {
  readonly key: string;
  readonly status: string | null;
}

/**
 * Customer acceptance for one commitment. Acceptance only exists once the work was delivered, so
 * any other lifecycle is "Not requested" without a read.
 */
export async function acceptanceFor(deps: Deps, c: Commitment): Promise<AcceptanceLabel> {
  // An ACTIVE promise in a later cycle may be held after a customer's gap report (ADR 0022).
  if (c.lifecycleState === 'ACTIVE') {
    return (await readGapHold(deps, c)) === null ? 'Not requested' : 'Gap reported';
  }
  if (c.lifecycleState !== 'DELIVERED_PENDING_ACCEPTANCE' && c.lifecycleState !== 'FULFILLED') {
    return 'Not requested';
  }
  const row = await deps.acceptances.getByCommitmentCycle(c.id, c.deliveryCycle);
  return row === null ? 'Not requested' : (ACCEPTANCE[row.state] ?? 'Not requested');
}

/**
 * True when the stored JSM request is unknown or refused (ADR 0023): Kept sends nothing more by
 * itself and an Editor must decide. Reads only.
 */
export async function acceptanceNeedsEditor(deps: Deps, c: Commitment): Promise<boolean> {
  if (c.lifecycleState !== 'DELIVERED_PENDING_ACCEPTANCE') return false;
  const row = await deps.acceptances.getByCommitmentCycle(c.id, c.deliveryCycle);
  return row?.state === 'REQUEST_OUTCOME_UNKNOWN' || row?.state === 'REQUEST_REFUSED';
}

/** Issue key to Jira's own status word, from facts already read. Unreadable issues are left out. */
export function statusesFromFacts(facts: DeliveryFacts): ReadonlyMap<string, string> {
  const byKey = new Map<string, string>();
  if (facts.outcome !== 'AVAILABLE') return byKey;
  for (const i of facts.issues) {
    if (i.availability !== 'OK') continue;
    const word = i.statusName ?? (i.isDone ? 'Done' : null);
    if (word !== null) byKey.set(i.issueKey, word);
  }
  return byKey;
}

/** One facts read for all the given links. Jira down: the keys stay, with no status. Never a guess. */
export async function jiraStatusByKey(
  deps: Deps,
  links: readonly CommitmentLink[],
): Promise<ReadonlyMap<string, string>> {
  if (links.length === 0) return new Map();
  try {
    return statusesFromFacts(await deps.facts.read(links));
  } catch {
    return new Map();
  }
}

export function jiraChipsOf(
  links: readonly CommitmentLink[],
  statusByKey: ReadonlyMap<string, string>,
): JiraChip[] {
  return links.map((k) => ({ key: k.issueKey, status: statusByKey.get(k.issueKey) ?? null }));
}
