# Acceptance scenarios (research PDF, section 15)

The original master prompt (now retired) named "the six scenarios in Section 15" as the acceptance suite. The repository
spec has no numbered Section 15; the research PDF ("Codegeist 2026 — Market-Gap Discovery &
Winning Product Selection", pages 42–43) lists exactly six _"scenarios beyond the happy path (all
reproducible from the seed)"_. Those six are used verbatim. The five-minute happy-path demo
(page 40–41) is tracked separately in the demo script.

**Status key.** _Logic_ = executed by `tests/acceptance/scenarios.test.ts` through the real use cases
against in-memory ports (run: `npx vitest run tests/acceptance`). _On-site_ = executed on a real
Forge/Jira/JSM site. **No on-site run has happened**: there is no provisioned site, no
`forge register`, and no second site. Every on-site cell is therefore `BLOCKED`, not `PASS`.

| #   | Scenario (PDF)               | Initial state                                       | Action                                           | Expected evaluation / DB / notification                                                                                       | Logic                                                    | On-site |
| --- | ---------------------------- | --------------------------------------------------- | ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- | ------- |
| S1  | Unplanned promise            | C-103 ACTIVE, no links, due in 79 days              | recompute twice                                  | `UNPLANNED`; one evaluation row; one owner nudge (no issue to comment on, `issueKey = null`)                                  | **PASS** (1 test)                                        | BLOCKED |
| S2  | Breach and renegotiation     | C-105 ACTIVE, due 2026-12-10, linked work due 12-20 | recompute; renegotiate to 2027-01-15 with reason | `BREACHED` + one notification; after renegotiation `ON_TRACK`; audit event holds old date, new date, reason, actor            | **PASS** (1 test)                                        | BLOCKED |
| S3  | Customer rejects acceptance  | DELIVERED_PENDING_ACCEPTANCE, request raised        | reporter reports a gap with a note               | acceptance `GAP_REPORTED`; lifecycle `ACTIVE`, new delivery cycle; note in audit; recompute queued                            | **PASS** (1 test + 4 acceptance tests)                   | BLOCKED |
| S4  | Shared epic, different dates | two ACTIVE commitments on PLAT-12 (Jan 31, Mar 15)  | release moves 2027-01-15 → 2027-02-12            | only the Jan 31 commitment becomes `AT_RISK`; one notification; `kept-commitments` = {count 2, earliest 01-31, worst AT_RISK} | **PASS** (1 test); "panel ranks customers by slack" = UI | BLOCKED |
| S5  | Duplicate events             | ON_TRACK commitment                                 | same change processed concurrently and again     | one status change, one notification                                                                                           | **PASS** (1 test + 4 pipeline tests)                     | BLOCKED |
| S6  | Restricted ARR               | seeded ledger, caller not in Commitment Editors     | list + detail                                    | status and dates returned; ARR key absent from the serialised payload; no exposure totals                                     | **PASS** (1 test + 6 authz tests)                        | BLOCKED |

## What "PASS (logic)" does and does not show

It shows the application layer implements the rule, with the guards the prompt requires: compare-and-set
concurrency, the persistent notification ledger, deterministic ids for replay safety, and server-side
redaction. It does **not** show that Forge SQL behaves like the in-memory fakes (unique keys,
compare-and-set, `INSERT IGNORE`), that Jira delivers the events, or that the UI renders any of it.

## Known gaps against the PDF text

- "The on-time metric counts it as missed" (S2): no metric exists yet.
- "An option to create a linked follow-up issue" (S3): not implemented.
- "The panel ranks customers by slack" (S4): needs the issue-context panel UI.
- "Second site" reproduction: BLOCKED (needs two provisioned sites).
