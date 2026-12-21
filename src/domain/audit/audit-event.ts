import { validationError } from '../shared/domain-error';
import type { IsoInstant } from '../shared/dates';
import { canonicalJson } from '../shared/hash';
import { parseUuid } from '../shared/ids';
import type { Uuid } from '../shared/ids';
import { err, ok } from '../shared/result';
import type { Result } from '../shared/result';

export const AUDIT_EVENT_TYPES = [
  'COMMITMENT_CREATED',
  'COMMITMENT_UPDATED',
  'COMMITMENT_RENEGOTIATED',
  'COMMITMENT_ACTIVATED',
  'COMMITMENT_WAIVED',
  'DELIVERY_DETECTED',
  'DELIVERY_REVOKED',
  'CUSTOMER_CONFIRMED',
  'ALTERNATIVE_CONFIRMATION',
  'GAP_REPORTED',
  /** A gap hold ended: the work was delivered again, or an editor marked it ready (ADR 0022). */
  'GAP_HOLD_RELEASED',
  'ACCEPTANCE_REQUESTED',
  'ACCEPTANCE_REQUEST_FAILED',
  /** ADR 0023: the create's result is ambiguous (timeout, 5xx, lease expiry, several matches). */
  'ACCEPTANCE_OUTCOME_UNKNOWN',
  /** ADR 0023: an Editor linked a request, raised a new one or retried; or a late result was recorded. */
  'ACCEPTANCE_RECONCILED',
  'NOTIFICATION_FAILED',
  'OWNER_NOTIFIED',
  'LINK_ADDED',
  'LINK_REMOVED',
  'LINK_ISSUE_DELETED',
  'RISK_STATUS_CHANGED',
  'IMPORT_COMMITTED',
  'SETTINGS_CHANGED',
  /** Auto-discovery (ADR 0019): an editor's decision on a Jira issue Kept suggested. */
  'DISCOVERY_APPROVED',
  'DISCOVERY_REJECTED',
  'DISCOVERY_DISMISSED',
  'DISCOVERY_REOPENED',
  /** A synthetic demo record was removed by an administrator's demo reset (ADR 0011). */
  'DEMO_RECORD_REMOVED',
] as const;

export type AuditEventType = (typeof AUDIT_EVENT_TYPES)[number];

/** Generous for a diff of a few fields; stops a runaway payload from bloating the audit table. */
const MAX_PAYLOAD_CHARS = 16_000;
const ACTOR_RE = /^[A-Za-z0-9:_.-]{1,128}$/;

/**
 * Append-only history. There is intentionally no update/delete here or in the repository port:
 * corrections are new events. `beforeJson`/`afterJson` may contain ARR (editor-visible only) so they
 * must never be logged.
 */
export interface AuditEvent {
  readonly id: Uuid;
  readonly commitmentId: Uuid | null;
  readonly type: AuditEventType;
  readonly actor: string;
  readonly at: IsoInstant;
  readonly beforeJson: string | null;
  readonly afterJson: string | null;
  readonly correlationId: string;
}

export interface AuditEventParams {
  readonly id: string;
  readonly commitmentId: string | null;
  readonly type: AuditEventType;
  readonly actor: string;
  readonly at: IsoInstant;
  readonly before: unknown;
  readonly after: unknown;
  readonly correlationId: string;
}

function serialise(field: string, value: unknown): Result<string | null> {
  if (value === null) return ok(null);
  let json: string;
  try {
    json = canonicalJson(value);
  } catch {
    return err(validationError(field, 'Audit payload cannot be serialised unambiguously.'));
  }
  if (json.length > MAX_PAYLOAD_CHARS) {
    return err(validationError(field, 'Audit payload is too large.'));
  }
  return ok(json);
}

export function createAuditEvent(params: AuditEventParams): Result<AuditEvent> {
  const id = parseUuid(params.id, 'id');
  if (!id.ok) return id;

  let commitmentId: Uuid | null = null;
  if (params.commitmentId !== null) {
    const parsed = parseUuid(params.commitmentId, 'commitmentId');
    if (!parsed.ok) return parsed;
    commitmentId = parsed.value;
  }

  if (!(AUDIT_EVENT_TYPES as readonly string[]).includes(params.type)) {
    return err(validationError('type', 'Unknown audit event type.'));
  }
  if (!ACTOR_RE.test(params.actor)) {
    return err(validationError('actor', 'An audit event needs a valid actor.'));
  }
  if (params.correlationId.trim().length === 0 || params.correlationId.length > 64) {
    return err(validationError('correlationId', 'An audit event needs a correlation id.'));
  }

  const before = serialise('before', params.before);
  if (!before.ok) return before;
  const after = serialise('after', params.after);
  if (!after.ok) return after;

  return ok({
    id: id.value,
    commitmentId,
    type: params.type,
    actor: params.actor,
    at: params.at,
    beforeJson: before.value,
    afterJson: after.value,
    correlationId: params.correlationId,
  });
}
