import type { AuditEvent } from '../domain/audit/audit-event';
import { notFound } from '../domain/shared/domain-error';
import { err, ok } from '../domain/shared/result';
import type { Result } from '../domain/shared/result';
import type { Caller, Deps } from './ports';
import { isEditor } from './support';

export interface AuditEntry {
  readonly type: AuditEvent['type'];
  readonly actor: string;
  readonly at: AuditEvent['at'];
  /** Editors only: payloads can contain ARR and free text. */
  readonly beforeJson?: string | null;
  readonly afterJson?: string | null;
}

const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 200;

/**
 * Redaction boundary for history: non-editors get type, actor and time only — the before/after
 * payloads (which may hold ARR, notes, dates a customer must not see) are never copied for them.
 */
function toEntry(event: AuditEvent, editor: boolean): AuditEntry {
  return editor
    ? {
        type: event.type,
        actor: event.actor,
        at: event.at,
        beforeJson: event.beforeJson,
        afterJson: event.afterJson,
      }
    : { type: event.type, actor: event.actor, at: event.at };
}

/**
 * Persisted history plus any event still waiting in the outbox. A committed change is therefore
 * visible in history immediately, even if copying it to the audit table is still being retried.
 */
export async function loadAuditEntries(
  deps: Deps,
  commitmentId: string,
  editor: boolean,
  limit = DEFAULT_LIMIT,
): Promise<readonly AuditEntry[]> {
  const [events, pending] = await Promise.all([
    deps.audit.listByCommitment(commitmentId, limit),
    deps.commitments.getPendingAudit(commitmentId),
  ]);
  const all =
    pending !== null && !events.some((e) => e.id === pending.id) ? [...events, pending] : events;
  return all.map((e) => toEntry(e, editor));
}

/** Read-only. Any user with app access may read the trail; payloads are editor-only. */
export async function getAuditHistory(
  deps: Deps,
  caller: Caller,
  commitmentId: string,
  limit?: unknown,
): Promise<Result<readonly AuditEntry[]>> {
  if ((await deps.commitments.getById(commitmentId)) === null) return err(notFound('Commitment'));
  const n =
    typeof limit === 'number' && Number.isInteger(limit)
      ? Math.min(MAX_LIMIT, Math.max(1, limit))
      : DEFAULT_LIMIT;
  const editor = await isEditor(deps, caller);
  return ok(await loadAuditEntries(deps, commitmentId, editor, n));
}
