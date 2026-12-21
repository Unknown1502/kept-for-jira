import { PersistenceError } from '../../application/errors';
import { DispatchTicket } from '../../application/dispatch-ticket';
import { ACCEPTANCE_STATE_LIST } from '../../application/ports';
import type {
  Acceptance,
  AcceptanceClaim,
  AcceptanceClaimResult,
  AcceptanceRepository,
  AcceptanceState,
  AuditRepository,
  CasResult,
  ClaimResult,
  CommitmentLink,
  EvaluationRepository,
  LinkRepository,
  NotificationKey,
  NotificationLedger,
  SettingsRepository,
  StoredEvaluation,
} from '../../application/ports';
import { AUDIT_EVENT_TYPES } from '../../domain/audit/audit-event';
import type { AuditEvent } from '../../domain/audit/audit-event';
import type { LinkRole } from '../../domain/forecast/forecast.types';
import type { IsoInstant } from '../../domain/shared/dates';
import {
  OUTBOX_ID_PREFIX_LENGTH,
  outboxIdPrefix,
  parseAuditEvent,
  serializeAuditEvent,
} from './audit-codec';
import { EVALUATION_STATUSES } from './commitment-repository';
import { instantToSql, RowReader } from './row-reader';
import type { SqlExecutor, SqlRow } from './sql-executor';
import type {
  ClaimOptions,
  EventInbox,
  InboxRecord,
  InboxState,
  NewInboxEvent,
  PropertySyncQueue,
  RecoverableNotification,
} from '../../application/ports';

const LINK_ROLES: readonly LinkRole[] = ['PRIMARY', 'SUPPORTING'];
const ACCEPTANCE_STATES: readonly AcceptanceState[] = ACCEPTANCE_STATE_LIST;
const ID_CHUNK = 100;

function chunks<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

// ---------------------------------------------------------------------------------------------
// Audit (append-only: there is no UPDATE or DELETE anywhere in this class)
// ---------------------------------------------------------------------------------------------

export function rowToAuditEvent(row: SqlRow): AuditEvent {
  const r = new RowReader('audit_event', row);
  return {
    id: r.uuid('id'),
    commitmentId: r.uuidOrNull('commitment_id'),
    type: r.oneOf('type', AUDIT_EVENT_TYPES),
    actor: r.string('actor', 128),
    at: r.instant('at'),
    beforeJson: r.stringOrNull('before_json'),
    afterJson: r.stringOrNull('after_json'),
    correlationId: r.string('correlation_id', 64),
  };
}

export class SqlAuditRepository implements AuditRepository {
  constructor(private readonly db: SqlExecutor) {}

  async append(event: AuditEvent): Promise<void> {
    // INSERT IGNORE on the primary key: replaying the same logical event is a no-op.
    await this.db.execute(
      `INSERT IGNORE INTO audit_event
         (id, commitment_id, type, actor, at, before_json, after_json, correlation_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        event.id,
        event.commitmentId,
        event.type,
        event.actor,
        instantToSql(event.at),
        event.beforeJson,
        event.afterJson,
        event.correlationId,
      ],
    );
  }

  async listByCommitment(commitmentId: string, limit: number): Promise<readonly AuditEvent[]> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
      throw new PersistenceError('UNEXPECTED', 'Invalid history limit.');
    }
    const rows = await this.db.query(
      `SELECT id, commitment_id, type, actor, at, before_json, after_json, correlation_id
       FROM audit_event WHERE commitment_id = ? ORDER BY at DESC, id DESC LIMIT ${String(limit)}`,
      [commitmentId],
    );
    return rows.map(rowToAuditEvent).reverse();
  }
}

// ---------------------------------------------------------------------------------------------
// Links
// ---------------------------------------------------------------------------------------------

function rowToLink(row: SqlRow): CommitmentLink {
  const r = new RowReader('commitment_link', row);
  return {
    commitmentId: r.uuid('commitment_id'),
    issueId: r.string('issue_id', 32),
    issueKey: r.string('issue_key', 64),
    role: r.oneOf('role', LINK_ROLES),
    createdAt: r.instant('created_at'),
    createdBy: r.string('created_by', 128),
    removedAt: r.instantOrNull('removed_at'),
    removedBy: r.stringOrNull('removed_by', 128),
  };
}

const LINK_COLUMNS =
  'commitment_id, issue_id, issue_key, role, created_at, created_by, removed_at, removed_by';

export class SqlLinkRepository implements LinkRepository {
  constructor(private readonly db: SqlExecutor) {}

  async add(link: CommitmentLink): Promise<CommitmentLink> {
    // Three idempotent single statements (no transactions): create if never linked, revive if it
    // was removed, then read back the winner. An already-active link is returned untouched.
    await this.db.execute(
      `INSERT IGNORE INTO commitment_link (${LINK_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL)`,
      [
        link.commitmentId,
        link.issueId,
        link.issueKey,
        link.role,
        instantToSql(link.createdAt),
        link.createdBy,
      ],
    );
    await this.db.execute(
      `UPDATE commitment_link SET issue_key = ?, role = ?, created_at = ?, created_by = ?,
         removed_at = NULL, removed_by = NULL
       WHERE commitment_id = ? AND issue_id = ? AND removed_at IS NOT NULL`,
      [
        link.issueKey,
        link.role,
        instantToSql(link.createdAt),
        link.createdBy,
        link.commitmentId,
        link.issueId,
      ],
    );
    const rows = await this.db.query(
      `SELECT ${LINK_COLUMNS} FROM commitment_link WHERE commitment_id = ? AND issue_id = ?`,
      [link.commitmentId, link.issueId],
    );
    if (rows[0] === undefined) throw new PersistenceError('UNEXPECTED', 'Link was not stored.');
    return rowToLink(rows[0]);
  }

  async remove(
    commitmentId: string,
    issueId: string,
    by: string,
    at: IsoInstant,
  ): Promise<boolean> {
    const result = await this.db.execute(
      `UPDATE commitment_link SET removed_at = ?, removed_by = ?
       WHERE commitment_id = ? AND issue_id = ? AND removed_at IS NULL`,
      [instantToSql(at), by, commitmentId, issueId],
    );
    return result.affectedRows > 0;
  }

  async listActive(commitmentId: string): Promise<readonly CommitmentLink[]> {
    const rows = await this.db.query(
      `SELECT ${LINK_COLUMNS} FROM commitment_link
       WHERE commitment_id = ? AND removed_at IS NULL ORDER BY issue_key ASC, issue_id ASC`,
      [commitmentId],
    );
    return rows.map(rowToLink);
  }

  async commitmentIdsForIssue(issueId: string): Promise<readonly string[]> {
    const rows = await this.db.query(
      `SELECT DISTINCT commitment_id FROM commitment_link
       WHERE issue_id = ? AND removed_at IS NULL ORDER BY commitment_id ASC`,
      [issueId],
    );
    return rows.map((row) => new RowReader('commitment_link', row).uuid('commitment_id'));
  }
}

// ---------------------------------------------------------------------------------------------
// Evaluations
// ---------------------------------------------------------------------------------------------

const EVAL_COLUMN_LIST = [
  'id',
  'commitment_id',
  'computed_at',
  'forecast_p50',
  'forecast_p85',
  'forecast_date',
  'slack_days',
  'status',
  'method',
  'inputs_hash',
  'error_code',
  'error_detail',
  'inputs_snapshot',
] as const;
const EVAL_COLUMNS = EVAL_COLUMN_LIST.join(', ');
const EVAL_COLUMNS_E = EVAL_COLUMN_LIST.map((c) => `e.${c}`).join(', ');

function rowToEvaluation(row: SqlRow): StoredEvaluation {
  const r = new RowReader('evaluation', row);
  return {
    id: r.uuid('id'),
    commitmentId: r.uuid('commitment_id'),
    computedAt: r.instant('computed_at'),
    forecastP50: r.dateOrNull('forecast_p50'),
    forecastP85: r.dateOrNull('forecast_p85'),
    forecastDate: r.dateOrNull('forecast_date'),
    slackDays: r.intOrNull('slack_days'),
    status: r.oneOf('status', EVALUATION_STATUSES),
    method: r.string('method', 32),
    inputsHash: r.string('inputs_hash', 64),
    errorCode: r.stringOrNull('error_code', 64),
    errorDetail: r.stringOrNull('error_detail', 500),
    snapshotJson: r.stringOrNull('inputs_snapshot') ?? '{}',
  };
}

export class SqlEvaluationRepository implements EvaluationRepository {
  constructor(private readonly db: SqlExecutor) {}

  async append(e: StoredEvaluation): Promise<void> {
    await this.db.execute(
      `INSERT IGNORE INTO evaluation (${EVAL_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        e.id,
        e.commitmentId,
        instantToSql(e.computedAt),
        e.forecastP50,
        e.forecastP85,
        e.forecastDate,
        e.slackDays,
        e.status,
        e.method,
        e.inputsHash,
        e.errorCode,
        e.errorDetail,
        e.snapshotJson,
      ],
    );
  }

  async latest(commitmentId: string): Promise<StoredEvaluation | null> {
    const rows = await this.db.query(
      `SELECT ${EVAL_COLUMNS} FROM evaluation WHERE commitment_id = ?
       ORDER BY computed_at DESC, id DESC LIMIT 1`,
      [commitmentId],
    );
    return rows[0] === undefined ? null : rowToEvaluation(rows[0]);
  }

  async history(commitmentId: string, limit: number): Promise<readonly StoredEvaluation[]> {
    const n = Math.min(Math.max(Math.trunc(limit), 1), 100);
    const rows = await this.db.query(
      `SELECT ${EVAL_COLUMNS} FROM evaluation WHERE commitment_id = ?
       ORDER BY computed_at DESC, id DESC LIMIT ${String(n)}`,
      [commitmentId],
    );
    return rows.map(rowToEvaluation);
  }

  async latestFor(
    commitmentIds: readonly string[],
  ): Promise<ReadonlyMap<string, StoredEvaluation>> {
    const out = new Map<string, StoredEvaluation>();
    for (const ids of chunks(commitmentIds, ID_CHUNK)) {
      const marks = ids.map(() => '?').join(', ');
      const rows = await this.db.query(
        `SELECT ${EVAL_COLUMNS_E}
         FROM evaluation e
         JOIN (SELECT commitment_id, MAX(computed_at) AS newest FROM evaluation
               WHERE commitment_id IN (${marks}) GROUP BY commitment_id) n
           ON n.commitment_id = e.commitment_id AND n.newest = e.computed_at`,
        ids,
      );
      for (const row of rows) {
        const e = rowToEvaluation(row);
        const prior = out.get(e.commitmentId);
        // A tie on computed_at resolves to the greater id, matching `latest`.
        if (prior === undefined || e.id > prior.id) out.set(e.commitmentId, e);
      }
    }
    return out;
  }
}

// ---------------------------------------------------------------------------------------------
// Notification ledger (unique per commitment + transition + day)
// ---------------------------------------------------------------------------------------------

function keyParams(key: NotificationKey): string[] {
  return [key.commitmentId, key.fromStatus, key.toStatus, key.onDate];
}

const KEY_WHERE = 'commitment_id = ? AND from_status = ? AND to_status = ? AND on_date = ?';

export class SqlNotificationLedger implements NotificationLedger {
  constructor(private readonly db: SqlExecutor) {}

  async claim(
    key: NotificationKey,
    now: IsoInstant,
    options: ClaimOptions,
    payload: string,
  ): Promise<ClaimResult> {
    const at = instantToSql(now);
    const inserted = await this.db.execute(
      `INSERT IGNORE INTO notification_dedupe
         (commitment_id, from_status, to_status, on_date, delivery_state, attempts, comment_id,
          created_at, updated_at, payload)
       VALUES (?, ?, ?, ?, 'PENDING', 1, NULL, ?, ?, ?)`,
      [...keyParams(key), at, at, payload],
    );
    if (inserted.affectedRows > 0) return 'CLAIMED';

    const rows = await this.db.query(
      `SELECT delivery_state, attempts, updated_at FROM notification_dedupe WHERE ${KEY_WHERE}`,
      keyParams(key),
    );
    const row = rows[0];
    if (row === undefined) return 'IN_PROGRESS';
    const r = new RowReader('notification_dedupe', row);
    const state = r.oneOf('delivery_state', ['PENDING', 'SENT', 'FAILED'] as const);
    const attempts = r.int('attempts');
    const updatedAt = r.instant('updated_at');
    if (state === 'SENT') return 'ALREADY_SENT';
    const leaseUntil = Date.parse(updatedAt) + options.leaseSeconds * 1000;
    if (state === 'PENDING' && leaseUntil > Date.parse(now)) return 'IN_PROGRESS';
    if (attempts >= options.maxAttempts) return 'EXHAUSTED';

    // Take over a failed / expired attempt, but only if nobody else changed it since we read it.
    const taken = await this.db.execute(
      `UPDATE notification_dedupe SET delivery_state = 'PENDING', attempts = attempts + 1, updated_at = ?
       WHERE ${KEY_WHERE} AND delivery_state = ? AND attempts = ? AND updated_at = ?`,
      [at, ...keyParams(key), state, attempts, instantToSql(updatedAt)],
    );
    return taken.affectedRows > 0 ? 'CLAIMED' : 'IN_PROGRESS';
  }

  async markSent(key: NotificationKey, commentId: string | null, now: IsoInstant): Promise<void> {
    await this.db.execute(
      `UPDATE notification_dedupe SET delivery_state = 'SENT', comment_id = ?, updated_at = ?
       WHERE ${KEY_WHERE}`,
      [commentId, instantToSql(now), ...keyParams(key)],
    );
  }

  async markFailed(key: NotificationKey, now: IsoInstant): Promise<void> {
    await this.db.execute(
      `UPDATE notification_dedupe SET delivery_state = 'FAILED', updated_at = ?
       WHERE ${KEY_WHERE} AND delivery_state = 'PENDING'`,
      [instantToSql(now), ...keyParams(key)],
    );
  }

  async markAbandoned(key: NotificationKey, now: IsoInstant): Promise<void> {
    // Attempts jump past any limit so neither a claim nor the repair ever picks it up again.
    await this.db.execute(
      `UPDATE notification_dedupe SET delivery_state = 'FAILED', attempts = ?, updated_at = ?
       WHERE ${KEY_WHERE} AND delivery_state <> 'SENT'`,
      [ABANDONED_ATTEMPTS, instantToSql(now), ...keyParams(key)],
    );
  }

  async listRecoverable(
    now: IsoInstant,
    options: ClaimOptions,
    limit: number,
  ): Promise<readonly RecoverableNotification[]> {
    const expired = instantToSql(
      new Date(Date.parse(now) - options.leaseSeconds * 1000).toISOString() as IsoInstant,
    );
    const rows = await this.db.query(
      `SELECT commitment_id, from_status, to_status, on_date, payload FROM notification_dedupe
       WHERE delivery_state <> 'SENT' AND payload IS NOT NULL AND attempts < ? AND updated_at <= ?
       ORDER BY updated_at ASC LIMIT ${String(Math.min(Math.max(Math.trunc(limit), 1), 200))}`,
      [options.maxAttempts, expired],
    );
    return rows.map((row) => {
      const r = new RowReader('notification_dedupe', row);
      return {
        key: {
          commitmentId: r.uuid('commitment_id'),
          fromStatus: r.oneOf('from_status', EVALUATION_STATUSES),
          toStatus: r.oneOf('to_status', EVALUATION_STATUSES),
          onDate: r.date('on_date'),
        },
        payload: r.string('payload'),
      };
    });
  }
}

const ABANDONED_ATTEMPTS = 1_000;

// ---------------------------------------------------------------------------------------------
// Event inbox and property-sync queue (ADR 0009)
// ---------------------------------------------------------------------------------------------

const INBOX_STATES = [
  'PENDING',
  'QUEUED',
  'PROCESSING',
  'COMPLETED',
  'RETRY_PENDING',
  'FAILED_PERMANENT',
] as const satisfies readonly InboxState[];

function rowToInbox(row: SqlRow): InboxRecord {
  const r = new RowReader('event_inbox', row);
  return {
    fingerprint: r.string('fingerprint', 64),
    eventType: r.string('event_type', 48),
    state: r.oneOf('state', INBOX_STATES),
    attempts: r.int('attempts'),
    lastError: r.stringOrNull('last_error', 64),
    eventAt: r.instantOrNull('event_at'),
    receivedAt: r.instant('received_at'),
    queuedAt: r.instantOrNull('queued_at'),
    startedAt: r.instantOrNull('started_at'),
    updatedAt: r.instant('updated_at'),
    payload: r.string('payload'),
  };
}

const INBOX_COLUMNS = `fingerprint, event_type, state, attempts, last_error, event_at, received_at,
  queued_at, started_at, updated_at, payload`;

export class SqlEventInbox implements EventInbox {
  constructor(private readonly db: SqlExecutor) {}

  async register(event: NewInboxEvent): Promise<'NEW' | 'EXISTS'> {
    const at = instantToSql(event.receivedAt);
    const result = await this.db.execute(
      `INSERT IGNORE INTO event_inbox
         (fingerprint, event_type, state, attempts, event_at, received_at, updated_at, payload)
       VALUES (?, ?, 'PENDING', 0, ?, ?, ?, ?)`,
      [
        event.fingerprint,
        event.eventType,
        event.eventAt === null ? null : instantToSql(event.eventAt),
        at,
        at,
        event.payload,
      ],
    );
    return result.affectedRows > 0 ? 'NEW' : 'EXISTS';
  }

  async get(fingerprint: string): Promise<InboxRecord | null> {
    const rows = await this.db.query(
      `SELECT ${INBOX_COLUMNS} FROM event_inbox WHERE fingerprint = ?`,
      [fingerprint],
    );
    return rows[0] === undefined ? null : rowToInbox(rows[0]);
  }

  async markQueued(fingerprint: string, at: IsoInstant): Promise<void> {
    // Never moves a row that a worker already picked up or finished backwards.
    await this.db.execute(
      `UPDATE event_inbox SET state = 'QUEUED', queued_at = ?, updated_at = ?
       WHERE fingerprint = ? AND state IN ('PENDING', 'RETRY_PENDING')`,
      [instantToSql(at), instantToSql(at), fingerprint],
    );
  }

  async claimProcessing(
    fingerprint: string,
    at: IsoInstant,
    leaseSeconds: number,
  ): Promise<boolean> {
    const expired = instantToSql(
      new Date(Date.parse(at) - leaseSeconds * 1000).toISOString() as IsoInstant,
    );
    const result = await this.db.execute(
      `UPDATE event_inbox SET state = 'PROCESSING', attempts = attempts + 1, started_at = ?, updated_at = ?
       WHERE fingerprint = ? AND (
         state IN ('PENDING', 'QUEUED', 'RETRY_PENDING') OR (state = 'PROCESSING' AND updated_at <= ?))`,
      [instantToSql(at), instantToSql(at), fingerprint, expired],
    );
    return result.affectedRows > 0;
  }

  async markCompleted(fingerprint: string, at: IsoInstant, timings: string): Promise<void> {
    await this.db.execute(
      `UPDATE event_inbox SET state = 'COMPLETED', completed_at = ?, updated_at = ?, last_error = NULL, timings = ?
       WHERE fingerprint = ?`,
      [instantToSql(at), instantToSql(at), timings, fingerprint],
    );
  }

  async markRetry(fingerprint: string, at: IsoInstant, errorCode: string): Promise<void> {
    await this.db.execute(
      `UPDATE event_inbox SET state = 'RETRY_PENDING', last_error = ?, updated_at = ?
       WHERE fingerprint = ? AND state <> 'COMPLETED'`,
      [errorCode.slice(0, 64), instantToSql(at), fingerprint],
    );
  }

  async markFailed(fingerprint: string, at: IsoInstant, errorCode: string): Promise<void> {
    await this.db.execute(
      `UPDATE event_inbox SET state = 'FAILED_PERMANENT', last_error = ?, updated_at = ?
       WHERE fingerprint = ? AND state <> 'COMPLETED'`,
      [errorCode.slice(0, 64), instantToSql(at), fingerprint],
    );
  }

  async listStalled(
    now: IsoInstant,
    olderThanSeconds: number,
    limit: number,
  ): Promise<readonly InboxRecord[]> {
    const cutoff = instantToSql(
      new Date(Date.parse(now) - olderThanSeconds * 1000).toISOString() as IsoInstant,
    );
    const rows = await this.db.query(
      `SELECT ${INBOX_COLUMNS} FROM event_inbox
       WHERE state IN ('PENDING', 'QUEUED', 'RETRY_PENDING', 'PROCESSING') AND updated_at <= ?
       ORDER BY updated_at ASC LIMIT ${String(Math.min(Math.max(Math.trunc(limit), 1), 500))}`,
      [cutoff],
    );
    return rows.map(rowToInbox);
  }

  async purge(before: IsoInstant, limit: number): Promise<number> {
    const result = await this.db.execute(
      `DELETE FROM event_inbox WHERE state IN ('COMPLETED', 'FAILED_PERMANENT') AND updated_at <= ?
       LIMIT ${String(Math.min(Math.max(Math.trunc(limit), 1), 1000))}`,
      [instantToSql(before)],
    );
    return result.affectedRows;
  }
}

export class SqlPropertySyncQueue implements PropertySyncQueue {
  constructor(private readonly db: SqlExecutor) {}

  async markDirty(issueId: string, at: IsoInstant): Promise<void> {
    await this.db.execute(
      `INSERT INTO issue_property_sync (issue_id, dirty_at, attempts) VALUES (?, ?, 0)
       ON DUPLICATE KEY UPDATE dirty_at = VALUES(dirty_at)`,
      [issueId, instantToSql(at)],
    );
  }

  async listDirty(limit: number): Promise<readonly { issueId: string; dirtyAt: IsoInstant }[]> {
    const rows = await this.db.query(
      `SELECT issue_id, dirty_at FROM issue_property_sync ORDER BY dirty_at ASC
       LIMIT ${String(Math.min(Math.max(Math.trunc(limit), 1), 500))}`,
      [],
    );
    return rows.map((row) => {
      const r = new RowReader('issue_property_sync', row);
      return { issueId: r.string('issue_id', 32), dirtyAt: r.instant('dirty_at') };
    });
  }

  async clear(issueId: string, dirtyAt: IsoInstant): Promise<void> {
    await this.db.execute('DELETE FROM issue_property_sync WHERE issue_id = ? AND dirty_at = ?', [
      issueId,
      instantToSql(dirtyAt),
    ]);
  }

  async recordFailure(issueId: string, errorCode: string): Promise<void> {
    await this.db.execute(
      'UPDATE issue_property_sync SET attempts = attempts + 1, last_error = ? WHERE issue_id = ?',
      [errorCode.slice(0, 64), issueId],
    );
  }
}

// ---------------------------------------------------------------------------------------------
// Acceptance
// ---------------------------------------------------------------------------------------------

/** The unique index v018 puts on `request_marker`; the name Forge reports when it refuses a marker. */
const ACCEPTANCE_MARKER_INDEX = 'uq_acceptance_marker';

const ACCEPTANCE_COLUMNS = `id, commitment_id, delivery_cycle, jsm_request_key, jsm_request_id,
  customer_account_id, state, decided_by, decided_at, note, last_error_code, created_at, updated_at`;

function rowToAcceptance(row: SqlRow): Acceptance {
  const r = new RowReader('acceptance', row);
  return {
    id: r.uuid('id'),
    commitmentId: r.uuid('commitment_id'),
    deliveryCycle: r.int('delivery_cycle'),
    jsmRequestKey: r.stringOrNull('jsm_request_key', 64),
    jsmRequestId: r.stringOrNull('jsm_request_id', 32),
    customerAccountId: r.stringOrNull('customer_account_id', 128),
    state: r.oneOf('state', ACCEPTANCE_STATES),
    decidedBy: r.stringOrNull('decided_by', 128),
    decidedAt: r.instantOrNull('decided_at'),
    note: r.stringOrNull('note', 1000),
    lastErrorCode: r.stringOrNull('last_error_code', 64),
    createdAt: r.instant('created_at'),
    updatedAt: r.instant('updated_at'),
  };
}

export class SqlAcceptanceRepository implements AcceptanceRepository {
  constructor(private readonly db: SqlExecutor) {}

  async createIfAbsent(a: Acceptance): Promise<{ created: boolean; acceptance: Acceptance }> {
    const inserted = await this.db.execute(
      `INSERT IGNORE INTO acceptance (${ACCEPTANCE_COLUMNS})
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        a.id,
        a.commitmentId,
        a.deliveryCycle,
        a.jsmRequestKey,
        a.jsmRequestId,
        a.customerAccountId,
        a.state,
        a.decidedBy,
        a.decidedAt === null ? null : instantToSql(a.decidedAt),
        a.note,
        a.lastErrorCode,
        instantToSql(a.createdAt),
        instantToSql(a.updatedAt),
      ],
    );
    if (inserted.affectedRows > 0) return { created: true, acceptance: a };
    const existing = await this.getByCommitmentCycle(a.commitmentId, a.deliveryCycle);
    if (existing === null) {
      // Ignored for another unique key (the JSM request key), not for this cycle.
      throw new PersistenceError('DUPLICATE', 'The acceptance request key is already in use.');
    }
    return { created: false, acceptance: existing };
  }

  async getByCommitmentCycle(commitmentId: string, cycle: number): Promise<Acceptance | null> {
    const rows = await this.db.query(
      `SELECT ${ACCEPTANCE_COLUMNS} FROM acceptance WHERE commitment_id = ? AND delivery_cycle = ?`,
      [commitmentId, cycle],
    );
    return rows[0] === undefined ? null : rowToAcceptance(rows[0]);
  }

  async getByRequestKey(requestKey: string): Promise<Acceptance | null> {
    const rows = await this.db.query(
      `SELECT ${ACCEPTANCE_COLUMNS} FROM acceptance WHERE jsm_request_key = ?`,
      [requestKey],
    );
    return rows[0] === undefined ? null : rowToAcceptance(rows[0]);
  }

  async update(next: Acceptance, expectedState: AcceptanceState): Promise<CasResult> {
    const result = await this.db.execute(
      `UPDATE acceptance SET jsm_request_key = ?, jsm_request_id = ?, customer_account_id = ?,
         state = ?, decided_by = ?, decided_at = ?, note = ?, last_error_code = ?, updated_at = ?
       WHERE id = ? AND state = ?`,
      [
        next.jsmRequestKey,
        next.jsmRequestId,
        next.customerAccountId,
        next.state,
        next.decidedBy,
        next.decidedAt === null ? null : instantToSql(next.decidedAt),
        next.note,
        next.lastErrorCode,
        instantToSql(next.updatedAt),
        next.id,
        expectedState,
      ],
    );
    if (result.affectedRows > 0) return 'OK';
    const rows = await this.db.query('SELECT state FROM acceptance WHERE id = ?', [next.id]);
    return rows[0] === undefined ? 'NOT_FOUND' : 'CONFLICT';
  }

  // -------------------------------------------------------------------------------------------
  // ADR 0023: the claim path. Each method is ONE conditional UPDATE (Forge SQL has no
  // transactions). The new columns appear only here, never in ACCEPTANCE_COLUMNS, so every other
  // read works on a schema that has not finished migrating. A statement that fails for a missing
  // column changes nothing, and the create needs a successful fence, so nothing can be sent.
  // None of these predicates names the gap-hold state (invariant I4; a test scans this class).
  // -------------------------------------------------------------------------------------------

  async readClaim(id: string): Promise<AcceptanceClaim | null> {
    const rows = await this.db.query(
      `SELECT claim_token, claim_expires_at, attempt_count, request_marker
         FROM acceptance WHERE id = ?`,
      [id],
    );
    if (rows[0] === undefined) return null;
    const r = new RowReader('acceptance', rows[0]);
    return {
      claimToken: r.stringOrNull('claim_token', 36),
      claimExpiresAt: r.instantOrNull('claim_expires_at'),
      attemptCount: r.int('attempt_count'),
      requestMarker: r.stringOrNull('request_marker', 12),
    };
  }

  async claim(input: {
    readonly id: string;
    readonly token: string;
    readonly marker: string;
    readonly at: IsoInstant;
    readonly leaseUntil: IsoInstant;
  }): Promise<AcceptanceClaimResult> {
    try {
      const result = await this.db.execute(
        `UPDATE acceptance
            SET state = 'REQUESTING', claim_token = ?, claim_expires_at = ?, request_marker = ?,
                updated_at = ?
          WHERE id = ? AND state IN ('PENDING_REQUEST', 'REQUEST_FAILED')`,
        [
          input.token,
          instantToSql(input.leaseUntil),
          input.marker,
          instantToSql(input.at),
          input.id,
        ],
      );
      return result.affectedRows > 0 ? 'CLAIMED' : 'LOST';
    } catch (error) {
      if (!(error instanceof PersistenceError) || error.code !== 'DUPLICATE') throw error;
      if (await this.refusedByMarkerIndex(error, input)) return 'MARKER_TAKEN';
      throw error;
    }
  }

  /**
   * A duplicate key on the claim UPDATE is a marker collision only if the MARKER index refused it.
   * Forge names the failed key, which decides. When the error names none, the database is asked
   * whether ANOTHER row holds the marker. A different named key, or no holder, is not a collision:
   * the error propagates, the claim fails and nothing is sent. A failing lookup propagates too.
   */
  private async refusedByMarkerIndex(
    error: PersistenceError,
    input: { readonly id: string; readonly marker: string },
  ): Promise<boolean> {
    const constraint = error.context['constraint'];
    if (constraint === ACCEPTANCE_MARKER_INDEX) return true;
    if (typeof constraint === 'string') return false;
    const holders = await this.db.query(
      'SELECT id FROM acceptance WHERE request_marker = ? AND id <> ? LIMIT 1',
      [input.marker, input.id],
    );
    return holders.length > 0;
  }

  async fence(input: {
    readonly id: string;
    readonly token: string;
    readonly at: IsoInstant;
    readonly leaseUntil: IsoInstant;
  }): Promise<DispatchTicket | null> {
    const result = await this.db.execute(
      `UPDATE acceptance
          SET state = 'REQUEST_DISPATCHED', claim_expires_at = ?, attempt_count = attempt_count + 1,
              updated_at = ?
        WHERE id = ? AND state = 'REQUESTING' AND claim_token = ? AND claim_expires_at > ?`,
      [
        instantToSql(input.leaseUntil),
        instantToSql(input.at),
        input.id,
        input.token,
        instantToSql(input.at),
      ],
    );
    if (result.affectedRows === 0) return null;
    // Only the token holder can change these two values now, so the read is exact.
    const claim = await this.readClaim(input.id);
    if (claim?.requestMarker == null || claim.claimToken !== input.token) {
      throw new PersistenceError('CORRUPT_ROW', 'The dispatched acceptance has no marker.');
    }
    return new DispatchTicket(input.id, input.token, claim.requestMarker, claim.attemptCount);
  }

  async recordCreated(input: {
    readonly id: string;
    readonly token: string;
    readonly request: {
      readonly requestKey: string;
      readonly requestId: string;
      readonly reporterAccountId: string;
    };
    readonly at: IsoInstant;
  }): Promise<boolean> {
    try {
      const result = await this.db.execute(
        `UPDATE acceptance
            SET state = 'REQUESTED', jsm_request_key = ?, jsm_request_id = ?, customer_account_id = ?,
                claim_token = NULL, claim_expires_at = NULL, last_error_code = NULL, updated_at = ?
          WHERE id = ? AND claim_token = ? AND state IN ('REQUEST_DISPATCHED', 'REQUEST_OUTCOME_UNKNOWN')`,
        [
          input.request.requestKey,
          input.request.requestId,
          input.request.reporterAccountId,
          instantToSql(input.at),
          input.id,
          input.token,
        ],
      );
      return result.affectedRows > 0;
    } catch (error) {
      // The request key is already linked to another row: nothing was recorded here.
      if (error instanceof PersistenceError && error.code === 'DUPLICATE') return false;
      throw error;
    }
  }

  async recordPreflightFailed(input: {
    readonly id: string;
    readonly token: string;
    readonly code: string;
    readonly at: IsoInstant;
  }): Promise<boolean> {
    const result = await this.db.execute(
      `UPDATE acceptance
          SET state = 'REQUEST_FAILED', last_error_code = ?, claim_token = NULL,
              claim_expires_at = NULL, updated_at = ?
        WHERE id = ? AND claim_token = ? AND state = 'REQUESTING'`,
      [input.code.slice(0, 64), instantToSql(input.at), input.id, input.token],
    );
    return result.affectedRows > 0;
  }

  async recordRefused(input: {
    readonly id: string;
    readonly token: string;
    readonly code: string;
    readonly at: IsoInstant;
  }): Promise<boolean> {
    const result = await this.db.execute(
      `UPDATE acceptance
          SET state = 'REQUEST_REFUSED', last_error_code = ?, claim_token = NULL,
              claim_expires_at = NULL, updated_at = ?
        WHERE id = ? AND claim_token = ? AND state = 'REQUEST_DISPATCHED'`,
      [input.code.slice(0, 64), instantToSql(input.at), input.id, input.token],
    );
    return result.affectedRows > 0;
  }

  async recordUnknown(input: {
    readonly id: string;
    readonly token: string;
    readonly code: string;
    readonly at: IsoInstant;
  }): Promise<boolean> {
    const result = await this.db.execute(
      `UPDATE acceptance
          SET state = 'REQUEST_OUTCOME_UNKNOWN', last_error_code = ?, claim_expires_at = NULL,
              updated_at = ?
        WHERE id = ? AND claim_token = ? AND state = 'REQUEST_DISPATCHED'`,
      [input.code.slice(0, 64), instantToSql(input.at), input.id, input.token],
    );
    return result.affectedRows > 0;
  }

  async expireDispatched(input: {
    readonly id: string;
    readonly tokenRead: string;
    readonly at: IsoInstant;
  }): Promise<boolean> {
    const result = await this.db.execute(
      `UPDATE acceptance
          SET state = 'REQUEST_OUTCOME_UNKNOWN', last_error_code = 'LEASE_EXPIRED',
              claim_expires_at = NULL, updated_at = ?
        WHERE id = ? AND claim_token = ? AND state = 'REQUEST_DISPATCHED' AND claim_expires_at <= ?`,
      [instantToSql(input.at), input.id, input.tokenRead, instantToSql(input.at)],
    );
    return result.affectedRows > 0;
  }

  async expireRequesting(input: {
    readonly id: string;
    readonly tokenRead: string;
    readonly at: IsoInstant;
  }): Promise<boolean> {
    const result = await this.db.execute(
      `UPDATE acceptance
          SET state = 'PENDING_REQUEST', claim_token = NULL, claim_expires_at = NULL, updated_at = ?
        WHERE id = ? AND state = 'REQUESTING' AND claim_token = ? AND claim_expires_at <= ?`,
      [instantToSql(input.at), input.id, input.tokenRead, instantToSql(input.at)],
    );
    return result.affectedRows > 0;
  }

  async raiseNew(input: {
    readonly id: string;
    readonly markerRead: string;
    readonly at: IsoInstant;
  }): Promise<boolean> {
    const result = await this.db.execute(
      `UPDATE acceptance
          SET state = 'PENDING_REQUEST', claim_token = NULL, claim_expires_at = NULL,
              last_error_code = NULL, updated_at = ?
        WHERE id = ? AND state = 'REQUEST_OUTCOME_UNKNOWN' AND request_marker = ?`,
      [instantToSql(input.at), input.id, input.markerRead],
    );
    return result.affectedRows > 0;
  }

  async retryRefused(input: {
    readonly id: string;
    readonly markerRead: string;
    readonly at: IsoInstant;
  }): Promise<boolean> {
    const result = await this.db.execute(
      `UPDATE acceptance
          SET state = 'PENDING_REQUEST', last_error_code = NULL, updated_at = ?
        WHERE id = ? AND state = 'REQUEST_REFUSED' AND request_marker = ?`,
      [instantToSql(input.at), input.id, input.markerRead],
    );
    return result.affectedRows > 0;
  }

  async takeReconcileGate(input: {
    readonly id: string;
    readonly at: IsoInstant;
    readonly until: IsoInstant;
  }): Promise<boolean> {
    const result = await this.db.execute(
      `UPDATE acceptance SET claim_expires_at = ?
        WHERE id = ? AND state = 'REQUEST_OUTCOME_UNKNOWN'
          AND (claim_expires_at IS NULL OR claim_expires_at <= ?)`,
      [instantToSql(input.until), input.id, instantToSql(input.at)],
    );
    return result.affectedRows > 0;
  }

  async listReconcilable(at: IsoInstant, limit: number): Promise<readonly Acceptance[]> {
    const rows = await this.db.query(
      `SELECT ${ACCEPTANCE_COLUMNS} FROM acceptance
        WHERE (state IN ('REQUESTING', 'REQUEST_DISPATCHED') AND claim_expires_at <= ?)
           OR (state = 'REQUEST_OUTCOME_UNKNOWN' AND (claim_expires_at IS NULL OR claim_expires_at <= ?))
        ORDER BY updated_at ASC LIMIT ${String(Math.min(Math.max(Math.trunc(limit), 1), 100))}`,
      [instantToSql(at), instantToSql(at)],
    );
    return rows.map(rowToAcceptance);
  }
}

// ---------------------------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------------------------

/** Reserved settings key holding the outbox event of an in-flight settings change (ADR 0007). */
export const PENDING_AUDIT_KEY = '_pending_audit';

export class SqlSettingsRepository implements SettingsRepository {
  constructor(private readonly db: SqlExecutor) {}

  async get(key: string): Promise<string | null> {
    const rows = await this.db.query('SELECT setting_value FROM settings WHERE setting_key = ?', [
      key,
    ]);
    return rows[0] === undefined
      ? null
      : new RowReader('settings', rows[0]).string('setting_value');
  }

  async getMany(keys: readonly string[]): Promise<ReadonlyMap<string, string>> {
    const unique = [...new Set(keys)];
    const found = new Map<string, string>();
    // Bounded IN lists: one statement per 100 keys.
    for (let i = 0; i < unique.length; i += 100) {
      const chunk = unique.slice(i, i + 100);
      const rows = await this.db.query(
        `SELECT setting_key, setting_value FROM settings WHERE setting_key IN (${chunk.map(() => '?').join(', ')})`,
        chunk,
      );
      for (const row of rows) {
        const r = new RowReader('settings', row);
        found.set(r.string('setting_key'), r.string('setting_value'));
      }
    }
    return found;
  }

  async set(key: string, value: string, actor: string, at: IsoInstant): Promise<void> {
    const when = instantToSql(at);
    // Upsert as one statement; the update clause avoids a read-then-write race.
    await this.db.execute(
      `INSERT INTO settings (setting_key, setting_value, updated_at, updated_by)
       VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value),
         updated_at = VALUES(updated_at), updated_by = VALUES(updated_by)`,
      [key, value, when, actor],
    );
  }

  async compareAndSet(
    key: string,
    expected: string | null,
    next: string,
    actor: string,
    at: IsoInstant,
  ): Promise<boolean> {
    const when = instantToSql(at);
    const result =
      expected === null
        ? await this.db.execute(
            `INSERT IGNORE INTO settings (setting_key, setting_value, updated_at, updated_by)
             VALUES (?, ?, ?, ?)`,
            [key, next, when, actor],
          )
        : await this.db.execute(
            `UPDATE settings SET setting_value = ?, updated_at = ?, updated_by = ?
             WHERE setting_key = ? AND setting_value = ?`,
            [next, when, actor, key, expected],
          );
    return result.affectedRows > 0;
  }

  async claimPendingAudit(event: AuditEvent): Promise<boolean> {
    // INSERT IGNORE on the primary key: exactly one claimant wins, the others see no affected row.
    const result = await this.db.execute(
      `INSERT IGNORE INTO settings (setting_key, setting_value, updated_at, updated_by)
       VALUES (?, ?, ?, ?)`,
      [PENDING_AUDIT_KEY, serializeAuditEvent(event), instantToSql(event.at), event.actor],
    );
    return result.affectedRows > 0;
  }

  async getPendingAudit(): Promise<AuditEvent | null> {
    const rows = await this.db.query('SELECT setting_value FROM settings WHERE setting_key = ?', [
      PENDING_AUDIT_KEY,
    ]);
    return rows[0] === undefined
      ? null
      : parseAuditEvent(new RowReader('settings', rows[0]).string('setting_value'), 'settings');
  }

  async clearPendingAudit(auditId: string): Promise<void> {
    await this.db.execute(
      `DELETE FROM settings WHERE setting_key = ? AND LEFT(setting_value, ${String(OUTBOX_ID_PREFIX_LENGTH)}) = ?`,
      [PENDING_AUDIT_KEY, outboxIdPrefix(auditId)],
    );
  }
}
