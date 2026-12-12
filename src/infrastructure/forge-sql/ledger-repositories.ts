import { PersistenceError } from '../../application/errors';
import type {
  Acceptance,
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

const LINK_ROLES: readonly LinkRole[] = ['PRIMARY', 'SUPPORTING'];
const ACCEPTANCE_STATES: readonly AcceptanceState[] = [
  'PENDING_REQUEST',
  'REQUESTED',
  'CONFIRMED',
  'GAP_REPORTED',
  'REQUEST_FAILED',
];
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
    options: { readonly leaseSeconds: number; readonly maxAttempts: number },
  ): Promise<ClaimResult> {
    const at = instantToSql(now);
    const inserted = await this.db.execute(
      `INSERT IGNORE INTO notification_dedupe
         (commitment_id, from_status, to_status, on_date, delivery_state, attempts, comment_id,
          created_at, updated_at)
       VALUES (?, ?, ?, ?, 'PENDING', 1, NULL, ?, ?)`,
      [...keyParams(key), at, at],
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
}

// ---------------------------------------------------------------------------------------------
// Acceptance
// ---------------------------------------------------------------------------------------------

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
