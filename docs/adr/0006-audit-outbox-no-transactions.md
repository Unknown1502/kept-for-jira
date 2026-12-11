# ADR 0006 — Audit outbox: keeping a change and its audit event together without transactions

Status: accepted · 2026-12-12

## Context

Every commitment change must leave exactly one audit event, and a change must never be visible without
its event (or the reverse). Forge SQL gives us no way to do that with a transaction. Verified in the
live docs on 2026-12-12 (`/storage-reference/sql/`, `/limits-sql/`):

- "Transactions are not yet supported."
- Each API call runs **one** statement; multi-statement queries are rejected by the query policy.
- Foreign keys are not supported.

Writing the commitment and then the audit event as two statements leaves a window where a crash, a
timeout (writes: 10 s) or a platform retry produces a change with no event, which is the failure mode
the audit trail exists to prevent.

## Decision: an outbox column written in the same statement as the change

Migration `v008_add_commitment_pending_audit` adds `commitment.pending_audit TEXT NULL` (additive,
`ADD COLUMN IF NOT EXISTS`, never destructive).

1. **One atomic statement.** `INSERT`/`UPDATE commitment` writes the change **and** the serialised audit
   event into `pending_audit` in the same single-row statement. A single-row write is atomic in the
   database, so the change cannot exist without its event.
2. **Compare-and-set.** The update is `... WHERE id = ? AND row_version = ? AND pending_audit IS NULL`.
   A lost race (or a stale edit) matches no row, so it writes **nothing**: no change, no event, no
   misleading audit. When the row exists but still holds an earlier unsettled event the repository
   answers `AUDIT_PENDING` (distinct from `CONFLICT`).
3. **Settle.** The application then appends the event to `audit_event` (insert-if-absent on a
   deterministic id) and clears `pending_audit` (`settlePendingAudit`, which compares the first 44
   characters, `{"id":"<uuid>"`, so it can only clear the event it copied, never a newer one).
4. **Repair.** If step 3 fails the failure is logged (`audit.settle_deferred`, error level, no payload)
   and the marker stays. It is completed by (a) the next mutation of that commitment, which settles the
   pending event first and retries once (`AUDIT_PENDING` -> settle -> retry, else `CONFLICT`), or (b)
   the daily sweep, which first copies every stranded event (`flushPendingAudits`) and reports
   `auditsSettled` / `auditsUnsettled`. Reads (`loadAuditEntries`) merge the pending event into history,
   so a committed change is visible in history immediately even before the copy exists.
5. **Idempotency.** The audit id is `deterministicUuid('audit:' + commitmentId + ':' + rowVersion + ':' + type)`.
   A replay, a retry, or two workers settling the same event write one `audit_event` row.

`persistChange` (`src/application/support.ts`) is the only way a commitment row changes. Every use
case (create, activate, waive, update, renegotiate, delivery detected/revoked, acceptance decision, seed)
goes through it.

## Consequences

- Exactly-once logical audit per change, with at-least-once delivery to `audit_event`, and no state in
  which a change is invisible to the audit trail. The audit **table** can lag the commitment row for as
  long as a settle keeps failing; the **trail seen by users does not** (pending events are merged in).
- A mutation may be refused (`CONFLICT`) while an earlier event cannot be settled and the user must
  retry. This is deliberate: it keeps the audit order strict instead of dropping an event.
- `listPendingAudits` scans `commitment` for `pending_audit IS NOT NULL` (no index; table is small, runs
  daily). Add an index only if measured to matter.
- `risk_status` is written by the evaluation use case with its own compare-and-set and is **not** part of
  the outbox. `update` resets it only when `delivery_cycle` changes (the one lifecycle change that
  clears it), so a concurrent evaluation is never overwritten by a stale copy.
- Link add/remove and settings changes still use `appendAudit` (insert-if-absent) after their own
  idempotent write, because they are not commitment-row changes. Their audit id is derived from the link
  (`audit:link-added:<commitment>:<issue>:<createdAt>`), so a retried add does not duplicate. A crash
  between the link write and its audit event can lose that one event; recorded as a known gap.

## Not verified (BLOCKED: needs a real Forge site)

- v008 on real TiDB (`ADD COLUMN IF NOT EXISTS` is documented for TiDB release-8.5; the TiDB version
  behind Forge SQL is not stated).
- The exact duplicate-key error shape returned by Forge SQL (`classifySqlError` matches several
  patterns; an unmatched shape degrades to `UNEXPECTED`, which still fails the operation).
- Whether `affectedRows` counts matched or changed rows. The adapters tolerate both (a zero count is
  followed by a read that distinguishes NOT_FOUND / CONFLICT / AUDIT_PENDING / already-equal).
