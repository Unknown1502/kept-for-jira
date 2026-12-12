# ADR 0007 — Link and settings audits are a redo log

Status: accepted (2026-12-12). Extends [ADR 0006](0006-audit-outbox-no-transactions.md).

## Context

ADR 0006 makes a commitment change and its audit event atomic by writing the event into
`commitment.pending_audit` in the same single-row statement as the change. Two kinds of change write to
a **different table** than the one that holds the slot: link add/remove (`commitment_link`) and settings
(`settings`). Forge SQL has no transactions, so "write the row, then append the audit" could lose the
audit event on a crash, and "append the audit, then write the row" could audit a change that never
happened.

## Decision

The event is a **redo log**. The order is:

1. **Claim** the outbox slot with the event. The event carries everything needed to redo the change
   (the link's issue id/key/role/actor/time, or the exact setting keys and values).
2. **Apply** the effect (link row, settings rows). Every effect is idempotent.
3. **Settle**: copy the event to `audit_event` (deterministic id, `INSERT IGNORE`) and clear the slot.

If anything fails after step 1 the event stays in the slot. `settle` always **re-applies the effect
before copying the event**, so the audit trail can never record something that did not happen, and the
change is completed rather than lost. Repair runs on the next mutation of the same commitment (links),
the next settings change, and the daily sweep.

- **Links** reuse the commitment's slot. A link change therefore also bumps `row_version`/`updated_at`
  (an editor holding an older version gets a CONFLICT, which is accurate: the row changed). A second
  change on the same commitment is refused while one is unfinished, so redo cannot interleave.
- **Settings** use one reserved row `settings.setting_key = '_pending_audit'`, claimed with
  `INSERT IGNORE` (one winner). The redo step writes only an allow-list of known keys, so a tampered
  slot cannot become a generic writer. A settings request that would change nothing is a no-op with no
  event, which makes a retry after a lost reply safe.

## Consequences

- Retried requests never create a second logical event: linking an already-linked issue returns the
  existing link; an unchanged setting is a no-op; event ids are deterministic or single-use.
- Unlinking an already-removed link answers NOT_FOUND, including a retry of an unlink whose first
  attempt was completed by repair. The state is correct; only the retry's reply differs.
- If the effect cannot be redone (database outage), the event stays pending, the commitment/settings
  refuse further changes with CONFLICT "being finalised", and the sweep reports it as unsettled.
- Not verified on a live Forge SQL database (SQLite harness only): `INSERT IGNORE` affected-row
  semantics for the slot claim are assumed, as in ADR 0006.
