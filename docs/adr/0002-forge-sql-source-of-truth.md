# ADR 0002 — Forge SQL is the source of truth; seven tables; type decisions

Status: Accepted (2026-12-08)

## Context

Commitments, links, evaluations, acceptances, audit and settings are relational, need unique
constraints and range queries, and must stay inside the customer's Atlassian tenant.

## Decision

- Forge SQL (per-install TiDB) is the only system of record. Jira entity properties are a _derived
  projection_ for JQL search and are never authoritative.
- Seven tables per the master prompt: `commitment`, `commitment_link`, `evaluation`, `acceptance`,
  `audit_event`, `notification_dedupe`, `settings`. Migrations `v001`–`v007`, one idempotent
  `CREATE TABLE IF NOT EXISTS` each, run by an async consumer on install/upgrade with a daily
  fallback. No `AUTO_INCREMENT`, no foreign keys, no destructive DDL; later changes are new
  backward-compatible migrations.
- **UUIDs** are lowercase `CHAR(36)` (BINARY returns an unspecified string encoding).
- **ARR** is `BIGINT` minor units. BIGINT is returned as a _string_, so it is parsed with a
  safe-integer check; values above 2^53−1 are rejected rather than rounded.
- **Dates**: contractual dates are `DATE` (date-only, no zone); instants are `DATETIME(3)` in UTC.
  Instant→date conversion uses the installation's IANA time zone.
- Integrity (e.g. `commitment_link` → `commitment`) is application-level with optimistic
  concurrency (`row_version`); `UNIQUE (commitment_id, delivery_cycle)` and `UNIQUE (jsm_request_key)`
  on `acceptance` make duplicate acceptance requests impossible at the database level.
- `audit_event` is append-only by construction (the repository exposes no update/delete).

## Consequences

- Row/transaction semantics must be re-verified when the repository is written (Slice 2);
  transaction support is still PENDING in the verification record.
- Real-database migration testing is BLOCKED locally (no Docker daemon); DDL is covered by static
  contract tests and a runner fake until a TiDB/Forge-site run exists.
