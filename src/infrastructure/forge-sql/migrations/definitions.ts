/**
 * Versioned, append-only Forge SQL migrations.
 *
 * Rules (see docs/DATA_MODEL.md and ADR 0002):
 *  - Never edit a shipped migration; add a new `vNNN_` entry instead.
 *  - Every statement is a single idempotent DDL (`IF NOT EXISTS`) so a retry after a partial
 *    failure (DDL applied, checkpoint not recorded) is safe.
 *  - No AUTO_INCREMENT (unsupported for app tables), no FOREIGN KEY (not enforced reliably on
 *    TiDB; integrity is application-level), no destructive changes.
 *  - UUIDs are lowercase CHAR(36); dates are DATE; instants are DATETIME(3) in UTC.
 */
export interface MigrationDefinition {
  readonly name: string;
  readonly statement: string;
}

export const MIGRATIONS: readonly MigrationDefinition[] = [
  {
    name: 'v001_create_commitment',
    statement: `CREATE TABLE IF NOT EXISTS commitment (
  id CHAR(36) NOT NULL,
  customer_org_id VARCHAR(64) NULL,
  customer_name VARCHAR(255) NOT NULL,
  customer_key VARCHAR(320) NOT NULL,
  title VARCHAR(255) NOT NULL,
  description TEXT NULL,
  due_date DATE NOT NULL,
  grace_days INT NOT NULL DEFAULT 0,
  arr_cents BIGINT NOT NULL DEFAULT 0,
  consequence VARCHAR(1000) NULL,
  owner_account_id VARCHAR(128) NOT NULL,
  lifecycle_state VARCHAR(40) NOT NULL,
  risk_status VARCHAR(20) NOT NULL DEFAULT 'UNKNOWN',
  source_ref VARCHAR(500) NULL,
  is_synthetic TINYINT(1) NOT NULL DEFAULT 0,
  delivery_cycle INT NOT NULL DEFAULT 1,
  row_version INT NOT NULL DEFAULT 1,
  activated_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL,
  created_by VARCHAR(128) NOT NULL,
  updated_at DATETIME(3) NOT NULL,
  updated_by VARCHAR(128) NOT NULL,
  PRIMARY KEY (id),
  INDEX idx_commitment_state_due (lifecycle_state, due_date),
  INDEX idx_commitment_risk_due (risk_status, due_date),
  INDEX idx_commitment_owner_due (owner_account_id, due_date),
  INDEX idx_commitment_customer_due (customer_key, due_date)
)`,
  },
  {
    name: 'v002_create_commitment_link',
    statement: `CREATE TABLE IF NOT EXISTS commitment_link (
  commitment_id CHAR(36) NOT NULL,
  issue_id VARCHAR(32) NOT NULL,
  issue_key VARCHAR(64) NOT NULL,
  role VARCHAR(16) NOT NULL,
  created_at DATETIME(3) NOT NULL,
  created_by VARCHAR(128) NOT NULL,
  removed_at DATETIME(3) NULL,
  removed_by VARCHAR(128) NULL,
  PRIMARY KEY (commitment_id, issue_id),
  INDEX idx_link_issue (issue_id)
)`,
  },
  {
    name: 'v003_create_evaluation',
    statement: `CREATE TABLE IF NOT EXISTS evaluation (
  id CHAR(36) NOT NULL,
  commitment_id CHAR(36) NOT NULL,
  computed_at DATETIME(3) NOT NULL,
  forecast_p50 DATE NULL,
  forecast_p85 DATE NULL,
  forecast_date DATE NULL,
  slack_days INT NULL,
  status VARCHAR(20) NOT NULL,
  method VARCHAR(32) NOT NULL,
  inputs_hash CHAR(64) NOT NULL,
  error_code VARCHAR(64) NULL,
  error_detail VARCHAR(500) NULL,
  inputs_snapshot TEXT NULL,
  PRIMARY KEY (id),
  INDEX idx_evaluation_commitment_time (commitment_id, computed_at)
)`,
  },
  {
    name: 'v004_create_acceptance',
    statement: `CREATE TABLE IF NOT EXISTS acceptance (
  id CHAR(36) NOT NULL,
  commitment_id CHAR(36) NOT NULL,
  delivery_cycle INT NOT NULL,
  jsm_request_key VARCHAR(64) NULL,
  jsm_request_id VARCHAR(32) NULL,
  customer_account_id VARCHAR(128) NULL,
  state VARCHAR(32) NOT NULL,
  decided_by VARCHAR(128) NULL,
  decided_at DATETIME(3) NULL,
  note VARCHAR(1000) NULL,
  last_error_code VARCHAR(64) NULL,
  created_at DATETIME(3) NOT NULL,
  updated_at DATETIME(3) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE INDEX uq_acceptance_cycle (commitment_id, delivery_cycle),
  UNIQUE INDEX uq_acceptance_request (jsm_request_key)
)`,
  },
  {
    name: 'v005_create_audit_event',
    statement: `CREATE TABLE IF NOT EXISTS audit_event (
  id CHAR(36) NOT NULL,
  commitment_id CHAR(36) NULL,
  type VARCHAR(40) NOT NULL,
  actor VARCHAR(128) NOT NULL,
  at DATETIME(3) NOT NULL,
  before_json TEXT NULL,
  after_json TEXT NULL,
  correlation_id VARCHAR(64) NOT NULL,
  PRIMARY KEY (id),
  INDEX idx_audit_commitment_time (commitment_id, at)
)`,
  },
  {
    name: 'v006_create_notification_dedupe',
    statement: `CREATE TABLE IF NOT EXISTS notification_dedupe (
  commitment_id CHAR(36) NOT NULL,
  from_status VARCHAR(20) NOT NULL,
  to_status VARCHAR(20) NOT NULL,
  on_date DATE NOT NULL,
  delivery_state VARCHAR(16) NOT NULL,
  attempts INT NOT NULL DEFAULT 0,
  comment_id VARCHAR(64) NULL,
  created_at DATETIME(3) NOT NULL,
  updated_at DATETIME(3) NOT NULL,
  PRIMARY KEY (commitment_id, from_status, to_status, on_date)
)`,
  },
  {
    name: 'v007_create_settings',
    statement: `CREATE TABLE IF NOT EXISTS settings (
  setting_key VARCHAR(64) NOT NULL,
  setting_value TEXT NOT NULL,
  updated_at DATETIME(3) NOT NULL,
  updated_by VARCHAR(128) NOT NULL,
  PRIMARY KEY (setting_key)
)`,
  },
  {
    // Audit outbox (ADR 0006). Forge SQL has no transactions, so a commitment change and its audit
    // event are made atomic by writing the event into this column in the SAME single-row statement
    // as the change; the event is then copied to audit_event and the column cleared. Additive and
    // idempotent (`IF NOT EXISTS`, supported by TiDB); never destructive.
    name: 'v008_add_commitment_pending_audit',
    statement: 'ALTER TABLE commitment ADD COLUMN IF NOT EXISTS pending_audit TEXT NULL',
  },
  {
    // Notification outbox (ADR 0009): the owner notification is stored with its claim so a crash
    // between "transition committed" and "comment posted" is repaired from the row, not recomputed.
    name: 'v009_add_notification_payload',
    statement: 'ALTER TABLE notification_dedupe ADD COLUMN IF NOT EXISTS payload TEXT NULL',
  },
  {
    // Durable inbox of Jira events (ADR 0009). Only identifiers and changed-field names are stored.
    name: 'v010_create_event_inbox',
    statement: `CREATE TABLE IF NOT EXISTS event_inbox (
  fingerprint CHAR(64) NOT NULL,
  event_type VARCHAR(48) NOT NULL,
  state VARCHAR(20) NOT NULL,
  attempts INT NOT NULL DEFAULT 0,
  last_error VARCHAR(64) NULL,
  event_at DATETIME(3) NULL,
  received_at DATETIME(3) NOT NULL,
  queued_at DATETIME(3) NULL,
  started_at DATETIME(3) NULL,
  completed_at DATETIME(3) NULL,
  updated_at DATETIME(3) NOT NULL,
  timings TEXT NULL,
  payload TEXT NOT NULL,
  PRIMARY KEY (fingerprint),
  INDEX idx_inbox_state (state, updated_at)
)`,
  },
  {
    // Issues whose derived `kept-commitments` property may be stale (ADR 0009).
    name: 'v011_create_issue_property_sync',
    statement: `CREATE TABLE IF NOT EXISTS issue_property_sync (
  issue_id VARCHAR(32) NOT NULL,
  dirty_at DATETIME(3) NOT NULL,
  attempts INT NOT NULL DEFAULT 0,
  last_error VARCHAR(64) NULL,
  PRIMARY KEY (issue_id)
)`,
  },
  {
    // ARR becomes optional ("Not set" differs from a recorded zero). 0 = not set; NULL/1 = recorded,
    // so every row written before this migration keeps its meaning.
    name: 'v012_add_commitment_arr_recorded',
    statement: 'ALTER TABLE commitment ADD COLUMN IF NOT EXISTS arr_recorded TINYINT(1) NULL',
  },
  {
    // Human handle, sequential per site (C-101...). NULL for rows created before it existed.
    name: 'v013_add_commitment_reference',
    statement: 'ALTER TABLE commitment ADD COLUMN IF NOT EXISTS reference VARCHAR(16) NULL',
  },
  // ---- ADR 0023 (J3): claim, fence and unknown outcome of the JSM acceptance request. ----
  // Additive and idempotent. Existing rows keep NULL / 0 and mean what they meant. Old builds use
  // explicit column lists, so they never read or write these. Owner-approved exactly as written.
  {
    // The fence token of the worker that holds the claim (a UUID from the injected id source).
    name: 'v014_add_acceptance_claim_token',
    statement: 'ALTER TABLE acceptance ADD COLUMN IF NOT EXISTS claim_token CHAR(36) NULL',
  },
  {
    // Owner lease while REQUESTING / REQUEST_DISPATCHED; reconcile throttle while the outcome is unknown.
    name: 'v015_add_acceptance_claim_expires',
    statement: 'ALTER TABLE acceptance ADD COLUMN IF NOT EXISTS claim_expires_at DATETIME(3) NULL',
  },
  {
    // Number of dispatch fences passed (incremented at the fence, not at the claim).
    name: 'v016_add_acceptance_attempt_count',
    statement:
      'ALTER TABLE acceptance ADD COLUMN IF NOT EXISTS attempt_count INT NOT NULL DEFAULT 0',
  },
  {
    // The 12-hex marker of the current attempt (customer-visible identifier, never a credential).
    name: 'v017_add_acceptance_request_marker',
    statement: 'ALTER TABLE acceptance ADD COLUMN IF NOT EXISTS request_marker CHAR(12) NULL',
  },
  {
    // Mandatory for dispatch (owner decision): uniqueness is a database fact. If this does not apply,
    // the dispatch path stays unavailable (see schema-readiness); there is no application-only fallback.
    name: 'v018_unique_acceptance_request_marker',
    statement:
      'CREATE UNIQUE INDEX IF NOT EXISTS uq_acceptance_marker ON acceptance (request_marker)',
  },
  {
    // ADR 0024: every Atlassian account ID Kept stores, its age (oldest row time, or the last refresh
    // after an `updated` answer) and when it was last reported. Additive; nothing reads it but the
    // personal-data report job, so older builds are unaffected.
    name: 'v019_create_account_reference',
    statement: `CREATE TABLE IF NOT EXISTS account_reference (
  account_id VARCHAR(128) NOT NULL,
  stored_since DATETIME(3) NOT NULL,
  last_reported_at DATETIME(3) NULL,
  PRIMARY KEY (account_id),
  INDEX idx_account_reference_reported (last_reported_at)
)`,
  },
];
