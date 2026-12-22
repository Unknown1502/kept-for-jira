# Data model (Forge SQL)

Source: `src/infrastructure/forge-sql/migrations/definitions.ts` (authoritative); decisions in
[ADR 0002](adr/0002-forge-sql-source-of-truth.md). Seven tables, as recommended by the master prompt. Slice 2
adds **one nullable column** to `commitment` (`pending_audit`, migration `v008`, [ADR 0006](adr/0006-audit-outbox-no-transactions.md))
and no new table; shipped migrations v001-v007 are unchanged.

| Table                 | Key                                                | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| --------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `commitment`          | `id CHAR(36)`                                      | Customer, title, `due_date DATE`, `grace_days`, `arr_cents BIGINT` (minor units), consequence, owner, `lifecycle_state`, engine-owned `risk_status`, `delivery_cycle`, `row_version` (optimistic concurrency), `is_synthetic`, **`pending_audit TEXT NULL`** (audit outbox: the serialised event written in the same statement as the change, cleared once copied to `audit_event`). Indexes: (state,due), (risk,due), (owner,due), (customer_key,due). |
| `commitment_link`     | `(commitment_id, issue_id)`                        | `role` PRIMARY/SUPPORTING; soft-removal (`removed_at/by`) so history survives; index on `issue_id` for event fan-out.                                                                                                                                                                                                                                                                                                                                   |
| `evaluation`          | `id`                                               | Timestamped snapshots: p50/p85/forecast dates, `slack_days`, `status`, `method`, `inputs_hash`, typed `error_code`, compact `inputs_snapshot`. Index (commitment, computed_at). Never user-editable.                                                                                                                                                                                                                                                    |
| `acceptance`          | `id`                                               | One per `(commitment_id, delivery_cycle)`; unique `jsm_request_key`; customer decision mirrored from JSM.                                                                                                                                                                                                                                                                                                                                               |
| `audit_event`         | `id`                                               | Append-only; `commitment_id` nullable for install-level events; before/after JSON capped at 16,000 chars; `correlation_id`.                                                                                                                                                                                                                                                                                                                             |
| `notification_dedupe` | `(commitment_id, from_status, to_status, on_date)` | At-most-once owner notifications per transition per day.                                                                                                                                                                                                                                                                                                                                                                                                |
| `settings`            | `setting_key`                                      | JSON values; changes audited.                                                                                                                                                                                                                                                                                                                                                                                                                           |

## Repository semantics (as implemented in `src/infrastructure/forge-sql/`)

- Every statement is **one parameterised statement**; user values are always bound (`?`). The only text
  interpolated into SQL is constant fragments, allow-listed `ORDER BY` expressions, and integers that were
  validated and clamped (`LIMIT`/`OFFSET`, max 200).
- Rows are read as `unknown` through `RowReader` and mapped to domain objects; a value that fails
  validation raises `PersistenceError('CORRUPT_ROW')` carrying only table and column (never the value).
- Writes: `commitment` INSERT is a plain `INSERT` (a duplicate id is an error, never silent). `UPDATE` is
  compare-and-set on `row_version` and `pending_audit IS NULL`. `audit_event`, `evaluation`, `commitment_link`,
  `acceptance` and `notification_dedupe` inserts are `INSERT IGNORE` on their primary/unique keys, so replays are no-ops.
- `audit_event` has no DELETE path, and its only UPDATE replaces a closed Atlassian account's ID with
  `system:erased-account` ([ADR 0024](adr/0024-personal-data-reporting-and-account-erasure.md)); otherwise it
  is append-only. `account_reference` (v019) lists the account IDs Kept stores, for Atlassian's
  personal-data reporting.
- Ordering is deterministic: every list ends with `id ASC`; risk sort uses an explicit severity `CASE`
  (BREACHED, AT_RISK, UNKNOWN, UNPLANNED, WATCH, ON_TRACK, DELIVERED). History returns the most recent N events, oldest first.
- Settings are an upsert (`ON DUPLICATE KEY UPDATE`). Keys in use: `editor_group`, `time_zone` (IANA, default
  UTC), `currency` (ISO 4217 for display only, default USD; one currency per installation),
  `risk_margin_days`, `unplanned_window_days`.
- No cross-table atomicity exists (no transactions, no FKs); each multi-step flow is built from idempotent
  steps with a deterministic key, and the commitment/audit pair uses the outbox.

## Type conventions

`CHAR(36)` lowercase UUIDs; `DATE` for contractual dates; `DATETIME(3)` UTC for instants; `BIGINT`
read back as string and parsed with a safe-integer check; `TINYINT(1)` booleans.

## Migration rules

Append-only `vNNN_` names; one idempotent statement each; no `AUTO_INCREMENT`, FK, `DROP`, `TRUNCATE`,
`RENAME`, `MODIFY` or `CHANGE`. The only non-`CREATE` migration is v008, an additive
`ALTER TABLE ... ADD COLUMN IF NOT EXISTS ... NULL` (a contract test pins this). Platform limit: 25 DDL/min.

## Not yet verified

Real-database execution (BLOCKED, no Docker daemon locally, no site). The adapters' SQL is executed in tests
against SQLite built from the same migrations (see TEST_PLAN.md): that proves statement shape, binding,
compare-and-set, uniqueness, ordering and pagination, **not** TiDB behaviour. Specifically unverified: v008 on
TiDB, the duplicate-key error shape, `affectedRows` semantics (matched vs changed; the adapters tolerate both),
and query-timeout behaviour at scale (SELECT timeout 5 s → every read is bounded and indexed; `pending_audit IS NOT NULL`
and the keyset `id` scan are unindexed table scans, acceptable at the expected size and run daily).
Transactions are **not available** (verified in the docs) - hence the outbox.

## Reserved settings key

`settings.setting_key = '_pending_audit'` is the settings outbox slot ([ADR 0007](adr/0007-redo-log-for-link-and-settings-audits.md)). It is never a user setting, is cleared after settle, and is not returned by any settings read.

## Stage 4 additions (migrations v009-v011, append-only)

| Migration | Change                                                                                                                                                           |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| v009      | `notification_dedupe.payload TEXT NULL`: the unsent notification (outbox); never ARR                                                                             |
| v010      | `event_inbox`: fingerprint PK, event_type, state, attempts, last_error, event_at, received/queued/started/completed/updated, timings, payload (normalised event) |
| v011      | `issue_property_sync`: issue_id PK, dirty_at, attempts, last_error                                                                                               |

A test pins the SHA-256 of v001-v008 so a shipped migration cannot be edited. `event_inbox` rows are
purged 14 days after completion. Notification key unchanged: (commitment, from, to, site day).

## P0-3 demo environment (no migration) — removed in ADR 0015

> The demo environment no longer exists in the app. `isSynthetic` and the `DEMO_RECORD_REMOVED` audit type stay in the schema because shipped migrations and stored audit rows are never edited; production code never sets them. The `demo_*` and `_demo_*` settings keys are unused. New settings keys: `jsm_service_desk_id`, `jsm_request_type_id`, `contact:<uuid>` (portal customer per Kept customer), `last_sweep` and `last_migration` (run records: counters only).

[ADR 0011](adr/0011-demo-environment-clock-and-safe-reset.md). No table or column was added; shipped
migrations are unchanged.

- **New repository reads and deletes on `commitment`.**
  - `listByReference(reference)`: an indexed-size read, at most 200 rows.
  - `deleteSynthetic(id)`: `DELETE FROM commitment WHERE id = ? AND is_synthetic = 1 AND pending_audit IS NULL`.
    This is the **only** DELETE on `commitment`. A genuine row, or one with an unsettled audit, can never
    match.
- **Genuine commitments are still never deleted.** Waiving stays the way to stop tracking one.
- **New audit type `DEMO_RECORD_REMOVED`.** One event per removed demo row, with a deterministic id. It
  fits `audit_event.type VARCHAR(40)`. There is still no UPDATE or DELETE on `audit_event`.
- **New user settings,** changed only through `updateSettings`, audited, and redoable from the settings
  outbox:
  - `vendor_name`: the name customers see in the portal. Blank means "Your vendor".
  - `demo_clock_date`: a date between 2000-01-01 and 2100-12-31. Blank means off.
- **New reserved settings keys,** never user settings and never returned by `getSettings`:
  - `_demo_generation`: the seed-id generation, advanced by compare-and-set after a complete reset.
  - `_demo_lock`: the load/reset lease, `<op>|<expiry>`.
  - `_demo_last_operation`: JSON `{kind, at, outcome, summary}`, holding counts only and no commercial
    data.
  - `_demo_vendor_set`: `'1'` while the seeder owns the vendor name.
- **Rows left in append-only tables.** Evaluations, notification claims and acceptance rows of removed
  demo rows stay. They are unreachable, because a reload uses new ids.
