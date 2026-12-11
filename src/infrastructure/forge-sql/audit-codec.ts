import { PersistenceError } from '../../application/errors';
import { AUDIT_EVENT_TYPES } from '../../domain/audit/audit-event';
import type { AuditEvent } from '../../domain/audit/audit-event';
import { RowReader } from './row-reader';

/**
 * The outbox value. `id` is deliberately the first key: `settlePendingAudit` compares the first
 * 44 characters (`{"id":"<uuid>"`) so it can clear exactly the event it copied and never a newer one.
 */
export function serializeAuditEvent(event: AuditEvent): string {
  return JSON.stringify({
    id: event.id,
    commitmentId: event.commitmentId,
    type: event.type,
    actor: event.actor,
    at: event.at,
    beforeJson: event.beforeJson,
    afterJson: event.afterJson,
    correlationId: event.correlationId,
  });
}

export const OUTBOX_ID_PREFIX_LENGTH = '{"id":"'.length + 36 + 1;

export function outboxIdPrefix(auditId: string): string {
  return `{"id":"${auditId}"`;
}

function corrupt(commitmentId: string): PersistenceError {
  return new PersistenceError('CORRUPT_ROW', 'A pending audit event failed validation.', {
    table: 'commitment',
    column: 'pending_audit',
    commitmentId,
  });
}

/** Validates a stored outbox value; anything that is not a well-formed event is rejected. */
export function parseAuditEvent(json: string, commitmentId: string): AuditEvent {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw corrupt(commitmentId);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw corrupt(commitmentId);
  }
  const record = parsed as Record<string, unknown>;
  // The stored `at` is ISO (not the SQL form), so it is read through the instant column reader
  // after normalising only the separator; everything else is validated strictly.
  const reader = new RowReader('commitment', {
    ...record,
    at: typeof record['at'] === 'string' ? record['at'].replace('T', ' ') : record['at'],
  });
  try {
    return {
      id: reader.uuid('id'),
      commitmentId: reader.uuidOrNull('commitmentId'),
      type: reader.oneOf('type', AUDIT_EVENT_TYPES),
      actor: reader.string('actor', 128),
      at: reader.instant('at'),
      beforeJson: reader.stringOrNull('beforeJson', 16_000),
      afterJson: reader.stringOrNull('afterJson', 16_000),
      correlationId: reader.string('correlationId', 64),
    };
  } catch {
    throw corrupt(commitmentId);
  }
}
