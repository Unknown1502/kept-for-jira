# Data model (Forge SQL)

Source: `src/infrastructure/forge-sql/migrations/definitions.ts` (authoritative); decisions in
[ADR 0002](adr/0002-forge-sql-source-of-truth.md). Seven tables, as recommended by the master prompt;
no deviation.

| Table                 | Key                                                | Notes                                                                                                                                                                                                                                                                                             |
| --------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `commitment`          | `id CHAR(36)`                                      | Customer, title, `due_date DATE`, `grace_days`, `arr_cents BIGINT` (minor units), consequence, owner, `lifecycle_state`, engine-owned `risk_status`, `delivery_cycle`, `row_version` (optimistic concurrency), `is_synthetic`. Indexes: (state,due), (risk,due), (owner,due), (customer_key,due). |
| `commitment_link`     | `(commitment_id, issue_id)`                        | `role` PRIMARY/SUPPORTING; soft-removal (`removed_at/by`) so history survives; index on `issue_id` for event fan-out.                                                                                                                                                                             |
| `evaluation`          | `id`                                               | Timestamped snapshots: p50/p85/forecast dates, `slack_days`, `status`, `method`, `inputs_hash`, typed `error_code`, compact `inputs_snapshot`. Index (commitment, computed_at). Never user-editable.                                                                                              |
| `acceptance`          | `id`                                               | One per `(commitment_id, delivery_cycle)`; unique `jsm_request_key`; customer decision mirrored from JSM.                                                                                                                                                                                         |
| `audit_event`         | `id`                                               | Append-only; `commitment_id` nullable for install-level events; before/after JSON capped at 16,000 chars; `correlation_id`.                                                                                                                                                                       |
| `notification_dedupe` | `(commitment_id, from_status, to_status, on_date)` | At-most-once owner notifications per transition per day.                                                                                                                                                                                                                                          |
| `settings`            | `setting_key`                                      | JSON values; changes audited.                                                                                                                                                                                                                                                                     |

## Type conventions

`CHAR(36)` lowercase UUIDs; `DATE` for contractual dates; `DATETIME(3)` UTC for instants; `BIGINT`
read back as string and parsed with a safe-integer check; `TINYINT(1)` booleans.

## Migration rules

Append-only `vNNN_` names; one idempotent statement each; no `AUTO_INCREMENT`, FK, `DROP`,
`TRUNCATE`, `ALTER` in the baseline (a contract test enforces this). Platform limit: 25 DDL/min.

## Not yet verified

Real-database execution (BLOCKED, no Docker daemon locally), transaction API, query-timeout behaviour
at scale (SELECT timeout 5 s → all reads bounded and indexed).
