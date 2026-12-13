import { PersistenceError } from '../../application/errors';
import type {
  CasResult,
  CommitmentFilter,
  CommitmentRepository,
  CommitmentWriteResult,
  Page,
  PageRequest,
  PendingAudit,
} from '../../application/ports';
import type { AuditEvent } from '../../domain/audit/audit-event';
import { LIFECYCLE_STATES } from '../../domain/commitments/commitment.entity';
import type { Commitment } from '../../domain/commitments/commitment.entity';
import type { EvaluationStatus } from '../../domain/forecast/forecast.types';
import type { MinorUnits } from '../../domain/shared/money';
import { parseUuid } from '../../domain/shared/ids';
import {
  outboxIdPrefix,
  OUTBOX_ID_PREFIX_LENGTH,
  parseAuditEvent,
  serializeAuditEvent,
} from './audit-codec';
import { instantToSql, minorUnitsToSql, RowReader } from './row-reader';
import type { SqlExecutor, SqlRow, SqlValue } from './sql-executor';

const TABLE = 'commitment';

export const EVALUATION_STATUSES: readonly EvaluationStatus[] = [
  'ON_TRACK',
  'WATCH',
  'AT_RISK',
  'BREACHED',
  'UNPLANNED',
  'UNKNOWN',
  'DELIVERED',
];

const COLUMNS = `id, customer_org_id, customer_name, customer_key, title, description, due_date,
  grace_days, arr_cents, consequence, owner_account_id, lifecycle_state, risk_status, source_ref,
  is_synthetic, delivery_cycle, row_version, activated_at, created_at, created_by, updated_at,
  updated_by, arr_recorded, reference`;

const MAX_LIMIT = 200;
const OPEN_STATES = ['ACTIVE', 'DELIVERED_PENDING_ACCEPTANCE'] as const;

/** Allow-listed ORDER BY fragments: user input selects a key, it is never interpolated. */
const SEVERITY = `CASE risk_status WHEN 'BREACHED' THEN 0 WHEN 'AT_RISK' THEN 1 WHEN 'UNKNOWN' THEN 2
  WHEN 'UNPLANNED' THEN 3 WHEN 'WATCH' THEN 4 WHEN 'ON_TRACK' THEN 5 ELSE 6 END`;
const ORDER: Readonly<Record<PageRequest['sortBy'], (dir: 'ASC' | 'DESC') => string>> = {
  dueDate: (d) => `due_date ${d}, id ASC`,
  customerName: (d) => `customer_name ${d}, due_date ASC, id ASC`,
  riskStatus: (d) => `${SEVERITY} ${d}, due_date ASC, id ASC`,
  updatedAt: (d) => `updated_at ${d}, id ASC`,
};

export function rowToCommitment(row: SqlRow): Commitment {
  const r = new RowReader(TABLE, row);
  return {
    id: r.uuid('id'),
    reference: r.stringOrNull('reference', 16),
    customerOrgId: r.stringOrNull('customer_org_id', 64),
    customerName: r.string('customer_name', 255),
    customerKey: r.string('customer_key', 320),
    title: r.string('title', 255),
    description: r.stringOrNull('description'),
    dueDate: r.date('due_date'),
    graceDays: r.int('grace_days'),
    // v012: arr_recorded = 0 means "not set"; NULL (rows from before v012) and 1 mean recorded.
    arr: r.intOrNull('arr_recorded') === 0 ? null : r.money('arr_cents'),
    consequence: r.stringOrNull('consequence', 1000),
    ownerAccountId: r.string('owner_account_id', 128),
    lifecycleState: r.oneOf('lifecycle_state', LIFECYCLE_STATES),
    riskStatus: r.oneOf('risk_status', EVALUATION_STATUSES),
    sourceRef: r.stringOrNull('source_ref', 500),
    isSynthetic: r.bool('is_synthetic'),
    deliveryCycle: r.int('delivery_cycle'),
    rowVersion: r.int('row_version'),
    activatedAt: r.instantOrNull('activated_at'),
    createdAt: r.instant('created_at'),
    updatedAt: r.instant('updated_at'),
    createdBy: r.string('created_by', 128),
    updatedBy: r.string('updated_by', 128),
  };
}

function where(filter: CommitmentFilter): { clause: string; params: SqlValue[] } {
  const parts: string[] = [];
  const params: SqlValue[] = [];
  const inList = (column: string, values: readonly string[] | undefined): void => {
    if (values === undefined) return;
    if (values.length === 0) {
      parts.push('1 = 0');
      return;
    }
    parts.push(`${column} IN (${values.map(() => '?').join(', ')})`);
    params.push(...values);
  };
  inList('lifecycle_state', filter.lifecycle);
  inList('risk_status', filter.riskStatus);
  if (filter.ownerAccountId !== undefined) {
    parts.push('owner_account_id = ?');
    params.push(filter.ownerAccountId);
  }
  if (filter.customerKey !== undefined) {
    parts.push('customer_key = ?');
    params.push(filter.customerKey);
  }
  if (filter.dueFrom !== undefined) {
    parts.push('due_date >= ?');
    params.push(filter.dueFrom);
  }
  if (filter.dueTo !== undefined) {
    parts.push('due_date <= ?');
    params.push(filter.dueTo);
  }
  if (filter.includeSynthetic === false) parts.push('is_synthetic = 0');
  return { clause: parts.length === 0 ? '' : `WHERE ${parts.join(' AND ')}`, params };
}

function safeInt(value: number, min: number, max: number): number {
  if (!Number.isInteger(value)) throw new PersistenceError('UNEXPECTED', 'Invalid paging value.');
  return Math.min(max, Math.max(min, value));
}

function commitmentValues(c: Commitment): SqlValue[] {
  return [
    c.id,
    c.customerOrgId,
    c.customerName,
    c.customerKey,
    c.title,
    c.description,
    c.dueDate,
    c.graceDays,
    minorUnitsToSql(c.arr ?? (0 as MinorUnits)),
    c.consequence,
    c.ownerAccountId,
    c.lifecycleState,
    c.riskStatus,
    c.sourceRef,
    c.isSynthetic ? 1 : 0,
    c.deliveryCycle,
    c.rowVersion,
    c.activatedAt === null ? null : instantToSql(c.activatedAt),
    instantToSql(c.createdAt),
    c.createdBy,
    instantToSql(c.updatedAt),
    c.updatedBy,
    c.arr === null ? 0 : 1,
    c.reference,
  ];
}

export class SqlCommitmentRepository implements CommitmentRepository {
  constructor(private readonly db: SqlExecutor) {}

  async insert(commitment: Commitment, audit: AuditEvent): Promise<void> {
    // Plain INSERT (not IGNORE): an existing id must surface as DUPLICATE, never as success.
    await this.db.execute(
      `INSERT INTO commitment (${COLUMNS}, pending_audit)
       VALUES (${Array.from({ length: 25 }, () => '?').join(', ')})`,
      [...commitmentValues(commitment), serializeAuditEvent(audit)],
    );
  }

  async getById(id: string): Promise<Commitment | null> {
    const rows = await this.db.query(`SELECT ${COLUMNS} FROM commitment WHERE id = ?`, [id]);
    const row = rows[0];
    return row === undefined ? null : rowToCommitment(row);
  }

  async update(
    next: Commitment,
    expectedRowVersion: number,
    audit: AuditEvent,
  ): Promise<CommitmentWriteResult> {
    // One statement carries the change AND its audit event. `pending_audit IS NULL` refuses to
    // overwrite an earlier event that has not been copied yet. risk_status is only reset when the
    // delivery cycle moves (the one lifecycle change that clears it), so a concurrent evaluation
    // result is never overwritten by a stale copy.
    const result = await this.db.execute(
      `UPDATE commitment SET customer_org_id = ?, customer_name = ?, customer_key = ?, title = ?,
         description = ?, due_date = ?, grace_days = ?, arr_cents = ?, consequence = ?,
         owner_account_id = ?, lifecycle_state = ?, source_ref = ?, is_synthetic = ?,
         risk_status = CASE WHEN delivery_cycle <> ? THEN ? ELSE risk_status END,
         delivery_cycle = ?, row_version = ?, activated_at = ?, updated_at = ?, updated_by = ?,
         arr_recorded = ?, reference = COALESCE(reference, ?), pending_audit = ?
       WHERE id = ? AND row_version = ? AND pending_audit IS NULL`,
      [
        next.customerOrgId,
        next.customerName,
        next.customerKey,
        next.title,
        next.description,
        next.dueDate,
        next.graceDays,
        minorUnitsToSql(next.arr ?? (0 as MinorUnits)),
        next.consequence,
        next.ownerAccountId,
        next.lifecycleState,
        next.sourceRef,
        next.isSynthetic ? 1 : 0,
        next.deliveryCycle,
        next.riskStatus,
        next.deliveryCycle,
        next.rowVersion,
        next.activatedAt === null ? null : instantToSql(next.activatedAt),
        instantToSql(next.updatedAt),
        next.updatedBy,
        next.arr === null ? 0 : 1,
        next.reference,
        serializeAuditEvent(audit),
        next.id,
        expectedRowVersion,
      ],
    );
    if (result.affectedRows > 0) return 'OK';
    // Nothing matched: say why, so callers can tell a stale edit from a missing row.
    const rows = await this.db.query(
      'SELECT row_version, pending_audit IS NOT NULL AS has_pending FROM commitment WHERE id = ?',
      [next.id],
    );
    const row = rows[0];
    if (row === undefined) return 'NOT_FOUND';
    const reader = new RowReader(TABLE, row);
    if (reader.int('row_version') !== expectedRowVersion) return 'CONFLICT';
    return reader.bool('has_pending') ? 'AUDIT_PENDING' : 'CONFLICT';
  }

  async setRiskStatus(
    id: string,
    expected: EvaluationStatus,
    next: EvaluationStatus,
  ): Promise<CasResult> {
    const result = await this.db.execute(
      'UPDATE commitment SET risk_status = ? WHERE id = ? AND risk_status = ?',
      [next, id, expected],
    );
    if (result.affectedRows > 0) return 'OK';
    const rows = await this.db.query('SELECT risk_status FROM commitment WHERE id = ?', [id]);
    const row = rows[0];
    if (row === undefined) return 'NOT_FOUND';
    // A driver that counts only *changed* rows reports 0 when expected === next: that is success.
    return new RowReader(TABLE, row).oneOf('risk_status', EVALUATION_STATUSES) === next
      ? 'OK'
      : 'CONFLICT';
  }

  async getPendingAudit(id: string): Promise<AuditEvent | null> {
    const rows = await this.db.query('SELECT pending_audit FROM commitment WHERE id = ?', [id]);
    const json =
      rows[0] === undefined ? null : new RowReader(TABLE, rows[0]).stringOrNull('pending_audit');
    return json === null ? null : parseAuditEvent(json, id);
  }

  async listPendingAudits(limit: number): Promise<readonly PendingAudit[]> {
    const rows = await this.db.query(
      `SELECT id, pending_audit FROM commitment WHERE pending_audit IS NOT NULL
       ORDER BY updated_at ASC, id ASC LIMIT ${String(safeInt(limit, 1, MAX_LIMIT))}`,
      [],
    );
    return rows.map((row) => {
      const reader = new RowReader(TABLE, row);
      const commitmentId = reader.uuid('id');
      return { commitmentId, event: parseAuditEvent(reader.string('pending_audit'), commitmentId) };
    });
  }

  async settlePendingAudit(id: string, auditId: string): Promise<void> {
    const parsed = parseUuid(auditId, 'auditId');
    if (!parsed.ok) throw new PersistenceError('UNEXPECTED', 'Invalid audit id.');
    // Equality on a fixed-length prefix (no LIKE wildcards): clears only the event we copied.
    await this.db.execute(
      `UPDATE commitment SET pending_audit = NULL
       WHERE id = ? AND LEFT(pending_audit, ${String(OUTBOX_ID_PREFIX_LENGTH)}) = ?`,
      [id, outboxIdPrefix(parsed.value)],
    );
  }

  async list(filter: CommitmentFilter, page: PageRequest): Promise<Page<Commitment>> {
    const { clause, params } = where(filter);
    const limit = safeInt(page.limit, 1, MAX_LIMIT);
    const offset = safeInt(page.offset, 0, 1_000_000);
    const order = ORDER[page.sortBy](page.direction === 'desc' ? 'DESC' : 'ASC');
    const [rows, counts] = await Promise.all([
      this.db.query(
        `SELECT ${COLUMNS} FROM commitment ${clause} ORDER BY ${order}
         LIMIT ${String(limit)} OFFSET ${String(offset)}`,
        params,
      ),
      this.db.query(`SELECT COUNT(*) AS total FROM commitment ${clause}`, params),
    ]);
    const total = counts[0] === undefined ? 0 : new RowReader(TABLE, counts[0]).int('total');
    return { items: rows.map(rowToCommitment), total };
  }

  async listOpen(afterId: string | null, limit: number): Promise<readonly Commitment[]> {
    const keyset = afterId === null ? '' : 'AND id > ?';
    const rows = await this.db.query(
      `SELECT ${COLUMNS} FROM commitment WHERE lifecycle_state IN (?, ?) ${keyset}
       ORDER BY id ASC LIMIT ${String(safeInt(limit, 1, MAX_LIMIT))}`,
      afterId === null ? [...OPEN_STATES] : [...OPEN_STATES, afterId],
    );
    return rows.map(rowToCommitment);
  }

  async listByReference(reference: string): Promise<readonly Commitment[]> {
    const rows = await this.db.query(
      `SELECT ${COLUMNS} FROM commitment WHERE reference = ? ORDER BY id ASC LIMIT ${String(MAX_LIMIT)}`,
      [reference],
    );
    return rows.map(rowToCommitment);
  }

  async deleteSynthetic(id: string): Promise<boolean> {
    // The flag is part of the statement: a genuine row is never matched, whatever the caller did.
    const result = await this.db.execute(
      'DELETE FROM commitment WHERE id = ? AND is_synthetic = 1 AND pending_audit IS NULL',
      [id],
    );
    return result.affectedRows > 0;
  }
}
