import { isOpenLifecycleState } from '../domain/commitments/commitment.entity';
import type { Deps } from './ports';
import { formatDate } from './presentation/format';
import { commitmentReference } from './views';

/** Transitions the optional Kept workflow validator protects (configurable by the admin later). */
export const PROTECTED_TRANSITIONS = ["Won't Do", 'Cancelled'] as const;

export interface TransitionCheck {
  readonly allowed: boolean;
  /** Jira shows this text as its own transition error; Kept supplies the words. */
  readonly message: string | null;
  readonly references: readonly string[];
}

/**
 * The decision behind the (Preview, optional) jira:workflowValidator: refuse Won't Do / Cancelled
 * on a work item while an active customer promise depends on it, and say where to waive. Read-only.
 * The Forge module itself is not wired in this build; this is the logic it would call.
 */
export async function checkTransition(deps: Deps, issueId: string): Promise<TransitionCheck> {
  const ids = await deps.links.commitmentIdsForIssue(issueId);
  const open = [];
  for (const id of ids) {
    const c = await deps.commitments.getById(id);
    if (c !== null && isOpenLifecycleState(c.lifecycleState)) open.push(c);
  }
  if (open.length === 0) return { allowed: true, message: null, references: [] };
  const earliest = open.map((c) => c.dueDate).sort()[0] as (typeof open)[number]['dueDate'];
  const noun =
    open.length === 1 ? 'active customer commitment depends' : 'active customer commitments depend';
  return {
    allowed: false,
    message: `Kept: ${String(open.length)} ${noun} on this work item (earliest contract date ${formatDate(earliest)}). Waive or renegotiate in Kept before moving it to Won't Do or Cancelled. See the Customer commitments panel.`,
    references: open.map((c) => commitmentReference(c.id, c.reference)),
  };
}
