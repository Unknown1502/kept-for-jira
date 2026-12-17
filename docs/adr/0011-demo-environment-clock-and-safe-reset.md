# ADR 0011 — Demo environment: synthetic ownership, labelled demo clock, safe reset

Status: superseded by [ADR 0015](0015-real-product-no-demo-jsm-acceptance-automation-status.md) (2026-12-17). The demo environment, clock and reset described here were removed from the app; the text below is history.

## Context

P0-3 asks for an administrator-controlled demo: load five synthetic commitments, run the demonstration,
reset, and load again without duplicates.

The scenario is written for Dec 16, 2026, so its states only hold on that date. Three risks follow:

- **Reset could delete real data.**
- **A demo date could leak onto genuine commitments.**
- **Repeated loads could leave duplicate rows, links or audit events.**

Forge SQL has no transactions and no foreign keys. Audit, evaluation and notification rows are
append-only.

## Decisions

1. **Ownership needs two server-controlled markers. No migration was added.**
   - **The marker pair.** A row is demo data only when both of these hold:
     - `is_synthetic = 1`, which has existed since v001;
     - its id equals the seeder's deterministic id for that reference in the current generation.
   - **No client path.** No API sets `is_synthetic`. `createCommitment` and the CSV import force it to
     false, and both are tested with a forged payload.
   - **Names never count.** Customer names and titles never decide anything.
   - **The SQL delete repeats the condition.** `CommitmentRepository.deleteSynthetic(id)` runs
     `DELETE … WHERE id = ? AND is_synthetic = 1 AND pending_audit IS NULL`. It is the only DELETE on
     `commitment`. A genuine row, or a row with an unsettled change, cannot match.
   - **Why no migration.** The existing column plus deterministic ids give reliable ownership.
2. **Reset advances a generation.**
   - **The id.** Seed id = `uuidv5("kept-demo-seed:v1:" + ref)` in generation 0, and
     `"kept-demo-seed:v1:g<n>:" + ref` after that.
   - **The counter.** It lives in the reserved setting `_demo_generation`.
   - **When it moves.** Only a reset with no failed step advances it, by compare-and-set. A partial
     reset is retried in the same generation.
   - **Why.** A reload must never reuse an id whose append-only history is retained. Otherwise the new
     row would show old audit events, read a stale "previous status" and be blocked by old notification
     claims.
3. **Load is idempotent and honest.**
   - **Lookup.** Rows are found by seed id, links by (commitment, issue) and evaluations by inputs hash.
     Audit ids are deterministic.
   - **Refusal.** The load refuses with CONFLICT when a demo reference is held by any record it did not
     create. This keeps the demo off a production ledger.
   - **Outcome.**
     - INCOMPLETE when an epic is missing or not visible to the administrator, a link failed, an
       evaluation failed, or a property write is still pending.
     - LOADED or ALREADY_LOADED only when every step passed.
   - **Repairs.** A link that was repaired is reported as "updated", even when it was finished by
     settling an interrupted change.
4. **Reset removes only what it owns.** For each owned row it:
   1. settles any pending audit;
   2. writes a write-ahead `DEMO_RECORD_REMOVED` event with a deterministic id;
   3. soft-removes the row's links;
   4. deletes the row with the guarded statement above;
   5. recomputes the issue property of every touched issue from the commitments that remain.

   It then:
   - turns the demo clock off;
   - clears the vendor name only when `_demo_vendor_set = '1'` and the value is still the seeder's.

   It never deletes Jira resources, genuine commitments, earlier audit events or other settings.

5. **Load and reset are serialised by a lease lock.**
   - The lock is the reserved setting `_demo_lock`, holding `<op>|<expiry>`, taken by compare-and-set.
   - The lease is 5 minutes and is released in `finally`.
   - A second caller gets CONFLICT. A crashed holder's lease expires.
6. **The demo clock is a labelled setting that only synthetic records use.**
   - **Storage.** `demo_clock_date` holds a validated date between 2000-01-01 and 2100-12-31. An empty
     value means off; an unreadable value fails closed to off.
   - **Evaluation day.** `evaluationDay(deps, commitment, demo)` returns the demo date only for
     `isSynthetic` records. Every caller of the engine (recompute, preview, what-if, ledger, detail, risk
     queue) uses it; genuine records use `deps.clock.today()`.
   - **Event timestamps stay real.** This covers audit `at`, evaluation `computedAt`, link `createdAt`,
     decisions, and the stored last-operation time, all from `deps.clock.now()`. Nothing replaces
     `Date.now` or the OS clock. A static test fails the build if production code patches time.
   - **Labels name each date for what it is.**
     - The banner reads **DEMO CLOCK — SYNTHETIC DATA ONLY** with the date.
     - An "Evaluated" label states the real date first and the demo date as "as of … on the demo clock",
       so a synthetic reference time is never shown as when something happened.
   - **`Deps.simulatedJira`.** The old `Deps.demo` flag was replaced by `simulatedJira`, set only by the
     test and preview harness. It only labels simulated Jira events.
7. **Authority.**
   - `getDemoStatus`, `loadDemoData` and `resetDemoData` require "Administer Jira" via
     `requireAdmin`, which fails closed. `seedDemoScenario` checks it again.
   - Load takes nothing from the payload. Owners default to the administrator; per-reference owners are a
     server-side option used only by the test and preview harness.
   - Reset requires `{ confirm: true }`, and the UI asks for confirmation first.
   - Demo status and results carry references and counts only: no customer names, no ARR.

## Consequences

- **A site with real commitments cannot load the demo.** Its C-101…C-105 are taken. This is intended:
  demos belong on a development site.
- **Append-only rows of removed demo records stay.** Their evaluations, notification claims and acceptance
  rows are unreachable from any screen. JSM requests created during a demo stay in JSM.
- **The demo epics must have exact keys.** The keys PLAT-12/20/31 must exist; Jira assigns issue numbers,
  so docs/DEMO_SCENARIO.md describes how to obtain them. Kept never creates Jira resources.
- **One new audit type.** `DEMO_RECORD_REMOVED` fits the existing `audit_event.type VARCHAR(40)`.
- **No live evidence yet.** Everything above is verified on fakes, SQLite and the local preview only.
  Live Forge SQL, the Jira property write and UI Kit rendering are BLOCKED until a development site
  exists.
