import type { AuditEvent } from '../domain/audit/audit-event';
import { parseInstant } from '../domain/shared/dates';
import type { IsoInstant } from '../domain/shared/dates';
import type { CommitmentLink } from './ports';

/**
 * Payloads of audit events that double as a redo log (ADR 0007). A link or settings change is a
 * write to a table other than the one holding the outbox slot, so the event is written into the
 * slot FIRST, the effect is applied second, and recovery re-applies the effect from the event
 * (every effect is idempotent). The event therefore has to carry enough to redo the change.
 */

export interface LinkAddedPayload {
  readonly issueId: string;
  readonly issueKey: string;
  readonly role: 'PRIMARY' | 'SUPPORTING';
  readonly createdAt: string;
  readonly createdBy: string;
}

export function linkAddedPayload(link: CommitmentLink): LinkAddedPayload {
  return {
    issueId: link.issueId,
    issueKey: link.issueKey,
    role: link.role,
    createdAt: link.createdAt,
    createdBy: link.createdBy,
  };
}

function record(json: string | null): Record<string, unknown> | null {
  if (json === null) return null;
  try {
    const parsed: unknown = JSON.parse(json);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function str(r: Record<string, unknown>, key: string): string | null {
  const v = r[key];
  return typeof v === 'string' && v.length > 0 ? v : null;
}

function roleOf(r: Record<string, unknown>): 'PRIMARY' | 'SUPPORTING' | null {
  const v = r['role'];
  return v === 'PRIMARY' || v === 'SUPPORTING' ? v : null;
}

/** The redo step of a LINK_ADDED event, or null when the payload is not usable. */
export function redoLinkAdded(event: AuditEvent): CommitmentLink | null {
  const r = record(event.afterJson);
  if (r === null || event.commitmentId === null) return null;
  const issueId = str(r, 'issueId');
  const issueKey = str(r, 'issueKey');
  const role = roleOf(r);
  const createdAt = str(r, 'createdAt');
  const createdBy = str(r, 'createdBy');
  if (
    issueId === null ||
    issueKey === null ||
    role === null ||
    createdAt === null ||
    createdBy === null
  ) {
    return null;
  }
  const at = parseInstant(createdAt);
  if (!at.ok) return null;
  return {
    commitmentId: event.commitmentId,
    issueId,
    issueKey,
    role,
    createdAt: at.value,
    createdBy,
    removedAt: null,
    removedBy: null,
  };
}

export interface LinkRemoval {
  readonly commitmentId: string;
  readonly issueId: string;
  readonly removedBy: string;
  readonly removedAt: IsoInstant;
}

/** The redo step of a LINK_REMOVED event, or null when the payload is not usable. */
export function redoLinkRemoved(event: AuditEvent): LinkRemoval | null {
  const after = record(event.afterJson);
  const before = record(event.beforeJson);
  if (after === null || before === null || event.commitmentId === null) return null;
  const issueId = str(before, 'issueId');
  const removedBy = str(after, 'removedBy');
  const removedAtText = str(after, 'removedAt');
  if (issueId === null || removedBy === null || removedAtText === null) return null;
  const removedAt = parseInstant(removedAtText);
  if (!removedAt.ok) return null;
  return { commitmentId: event.commitmentId, issueId, removedBy, removedAt: removedAt.value };
}
