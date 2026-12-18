# Threat model

Written before any privileged flow exists, per the master prompt. Scope: Forge-hosted Kept app, three
actor classes (Commitment Editor, Jira user, JSM customer) plus admin. Status: **design**; mitigations
marked ✔ exist in code today, ◻ are required of the slice named.

## Assets

ARR and commercial terms (confidentiality); commitment status and audit history (integrity); acceptance
decisions (integrity/non-repudiation); availability of evaluation and migrations.

## Trust boundaries

Browser/UI Kit → resolver; JSM portal customer → resolver; Jira/JSM events and REST responses → app;
Rovo/MCP caller → action; CSV upload → importer. **Everything crossing these is untrusted.**

## Threats and mitigations

| #   | Threat (STRIDE)                                                 | Mitigation                                                                                                                                                   | Status                                             |
| --- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------- |
| T1  | Non-editor reads ARR (Info disclosure)                          | Server-side editor check; omit ARR from DTO                                                                                                                  | ✔ tests/security/authorization.test.ts             |
| T2  | Client forges account id / request key (Spoofing)               | Identity only from resolver context; ignore payload identities                                                                                               | ✔ tests/security (payload ignored)                 |
| T3  | Customer A confirms Customer B's acceptance (Elevation/IDOR)    | Acceptance looked up by `(commitment, cycle)` bound to the caller's own request; re-check before every mutation; cross-customer denial test on a real portal | ◻ Slice 6 (BLOCKED on real JSM site)               |
| T4  | Jira `Done` transition forges fulfilment (Tampering)            | Lifecycle only reaches FULFILLED through `CUSTOMER_CONFIRMED` / governed `ALTERNATIVE_CONFIRMATION`; no transition from Jira status                          | ✔ domain; ◻ end-to-end Slice 6                     |
| T5  | Duplicate/late/out-of-order events corrupt state (Tampering)    | Idempotent consumers, stable keys, re-fetch Jira before evaluating, optimistic `row_version`, unique constraints                                             | ✔ schema/lifecycle; ◻ consumers Slice 4            |
| T6  | Stale/failed Jira reads show a false green (Integrity)          | `UNKNOWN` with reason; 15-min staleness; never ON_TRACK without evidence                                                                                     | ✔                                                  |
| T7  | Silent edits to promises (Repudiation)                          | Renegotiation requires a reason; append-only audit with before/after; no hard delete with acceptance history                                                 | ✔ domain; ◻ persistence Slice 2                    |
| T8  | Malformed input crashes domain (DoS)                            | `unknown`-typed validators with runtime checks; bounded strings/ranges; audit payload cap 16,000 chars                                                       | ✔                                                  |
| T9  | Money overflow/rounding (Integrity)                             | Integer minor units, safe-integer check, overflow → error                                                                                                    | ✔                                                  |
| T10 | CSV injection / oversized import                                | Validate every cell, size/row caps, review-before-commit; escape on export                                                                                   | ✔ csv-import, ledger-export tests                  |
| T11 | Workflow validator blocks all transitions (Availability)        | Company-managed only, behind a setting, canary, documented off-switch; fail-safe design                                                                      | ◻ Slice 5                                          |
| T12 | Rovo `propose-commitment` activates/changes ARR (Elevation)     | Draft-only by construction; MCP exposes only the four GET actions                                                                                            | ◻ Slice 8                                          |
| T13 | Sensitive data in logs (Info disclosure)                        | Structured logger with redaction; ARR/emails/notes never logged                                                                                              | ◻ Slice 2                                          |
| T14 | Migration failure leaves schema half-applied (Availability)     | Idempotent `IF NOT EXISTS` DDL; retry with deadline; consumer throws → platform redelivery; daily re-enqueue                                                 | ✔ (fake runner) ; ◻ live site                      |
| T15 | Supply-chain compromise of dependencies                         | Exact pins, lockfile committed, `npm audit` tracked, minimal dependency set                                                                                  | ✔                                                  |
| T16 | Portal customer calls internal functions (Elevation)            | Module allow-list per function from the Forge context, closed by default (ADR 0020)                                                                          | ✔ tests/security/module-isolation.test.ts; ◻ live  |
| T17 | Discovery creates duplicate or invented commitments (Integrity) | Editor approval only; compare-and-set claim with pre-minted id; pre-fill only mapped fields (ADR 0019)                                                       | ✔ tests/unit/application/discovery.test.ts; ◻ live |
| T18 | Discovery lists issues the editor may not see (Info disclosure) | JQL runs as the invoking user only; adapter refuses another account                                                                                          | ✔ adapter tests; ◻ live                            |

## Residual risk / open questions

`unlicensedAccess` and request-permission semantics on JSM are unverified (T3). Transaction semantics of
Forge SQL are unverified (affects T5 atomicity of audit + state write); if transactions are unavailable
the audit write is ordered before the state change and the pair is reconciled idempotently.
