# ADR 0010 — v2 design: nullable ARR, C-### references, one presentation layer, no exposure totals

Status: accepted (2026-12-13).

## Context

The v2 product design ("Kept — Product Design" and "System and handoff") changes what Kept stores and
what it shows. Some v1 behaviour contradicted it: ARR was mandatory and a missing value became `$0`,
the human handle was `K-XXXXXXXX` from the id, each screen formatted its own dates and amounts, and the
ledger and issue panel summed "exposed ARR". Seven decisions are material.

## Decisions

1. **ARR is optional, and "not recorded" is distinct from zero (migration v012).**
   `arr_recorded TINYINT(1) NULL` is added. `0` means not recorded; `1` **or NULL** means recorded.
   - NULL counts as recorded so rows written before v012 keep their meaning with no backfill. Forge SQL
     has no transactions and a migration is one statement.
   - `arr_cents` stays `NOT NULL` and holds 0 for a missing value. The reader returns `null` only when
     `arr_recorded = 0`.
   - Missing ARR is shown as "Not in source" (demo data) or "Not set" (real data), never as `$0`.
   - A blank form field and a blank CSV cell are sent as `null`.
2. **Sequential references C-101, C-102, … (migration v013).**
   - `reference VARCHAR(16) NULL` holds the handle.
   - A per-site counter lives in `settings` under the reserved key `_reference_counter`.
   - The counter advances by a single-statement compare-and-set: `INSERT IGNORE` when absent,
     `UPDATE … WHERE setting_value = <expected>` otherwise. It retries 8 times, then fails with an
     explicit `UNAVAILABLE` error, so two concurrent creates can never get the same number.
   - The seeder reserves its fixed numbers with `reserveThrough`, which only moves the counter forward.
   - Updates write `reference = COALESCE(reference, ?)`, so a handle once set is never renumbered.
3. **One presentation layer.** `src/application/presentation/` builds the view model of every screen
   (ledger, detail, risk queue, portal) from stored evaluations and never re-derives a status: there is
   still one engine, `evaluateCommitment`.
   - `format.ts` formats every value:
     - dates as "Jan 31, 2027" with a no-break space;
     - U+2212 for negative numbers;
     - whole currency units;
     - a glyph, a word and a colour for every status.
   - `delta.ts` computes the Promise Delta geometry and places its labels.
   - The UI only renders.
4. **No exposure totals (decision U6).** `domain/forecast/exposure.ts` is deleted, and the `exposure` and
   `exposedArr` fields are gone from the ledger, issue-panel and simulation responses.
   - The ledger sentence states the total ARR the ledger carries and how many commitments have none
     recorded.
   - The risk queue shows each recorded ARR on one scale and never adds them up.
   - Per-commitment wording such as "Exposed: the promise is at risk" stays.
5. **Non-editors get no ARR value and no ARR key with a value.**
   - Table cells the design shows to everyone carry the placeholder
     `{ kind: 'restricted', text: 'Restricted' }`, which holds no amount.
   - Every other ARR field is omitted, not sent as null or empty: the risk queue's ARR list, the
     issue-panel `arr`/`arrText`, and the ledger-service `{ items, total }` response. `null` already
     means "not recorded".
   - Sorting by ARR as a viewer falls back to contract-date order, so the order cannot reveal hidden
     values.
6. **Display settings are read-only and separate.** `display-settings.ts` reads only the time zone and
   currency (two `settings.get` calls). The read-only issue panel and simulation import it, never the
   settings writer; a static test enforces this.
7. **Amounts follow the currency's ISO 4217 exponent.** Display and CSV import scale by the exponent
   (JPY 0, USD 2, KWD 3), not by 100. CSV import rejects amounts outside the safe-integer range, and its
   review runs the real domain validation as a dry run. Review and import therefore agree on which
   rows are valid; a storage failure part-way through can still leave some rows imported, and sending
   the same file again skips the rows that already exist.

## Consequences

- The SQLite harness tests the v011 → v013 upgrade with a legacy row, but not TiDB's
  `ADD COLUMN IF NOT EXISTS`, which is only checked statically. The first install on a development site
  is the real test; it is BLOCKED until the Forge CLI's Node version requirement is met.
- References can have gaps (the number is allocated and the insert then fails), never duplicates.
  There is no unique index on `reference`; adding one would need another migration.
- Rows created before v013 keep their `K-XXXXXXXX` handle. Nothing backfills them yet.
- The detail timeline shows renegotiation and waiver reasons to non-editors. These are not ARR,
  description or source reference, but v1 hid audit payloads from non-editors entirely.
- The CSV field label still says "ARR (USD)" on sites with another currency; this is left to the UI
  milestone.
