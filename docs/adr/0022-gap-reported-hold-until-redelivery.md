# ADR 0022 — A reported gap holds the commitment until the work is delivered again

Status: accepted (2026-12-19). Approach approved by the product owner after live finding J2. Amends
[ADR 0015](0015-real-product-no-demo-jsm-acceptance-automation-status.md) (gap handling) and builds on
[ADR 0004](0004-portal-acceptance-security.md) and [ADR 0020](0020-module-aware-authorization.md).

## Context

Live QA on the development site (2026-12-19, request KEPTJSMQA-4, commitment C-108) showed this:

1. The customer reported a gap. The commitment correctly returned to ACTIVE in delivery cycle 2.
2. About two seconds later the recompute saw the linked Jira issue still **Done** and detected a
   "new" delivery. Kept raised a second acceptance request (KEPTJSMQA-5) for the same, unchanged work.
3. In cycle 2 the customer could have confirmed that unchanged delivery and made the commitment
   FULFILLED with the gap never resolved. Nobody was told (ADR 0015: no owner messages).

The Jira Done the customer rejected is not evidence of a new delivery. The engine had no way to tell
the two apart.

## Decision

After a customer reports a gap the commitment is **held**: it stays open, and Kept does not ask the
customer again, until the work is genuinely delivered again.

### Exact lifecycle semantics

| Moment                                                                                      | Commitment                                       | Acceptance rows (per cycle)                                    | Customer asked? |
| ------------------------------------------------------------------------------------------- | ------------------------------------------------ | -------------------------------------------------------------- | --------------- |
| Customer reports a valid gap (cycle N)                                                      | `DELIVERED_PENDING_ACCEPTANCE` → `ACTIVE`, N + 1 | N: `GAP_REPORTED` (note kept); N + 1: `AWAITING_REDELIVERY`    | No              |
| Jira still shows the same Done, any number of events, re-evaluations, sweeps                | `ACTIVE`, N + 1, never FULFILLED                 | unchanged                                                      | No              |
| Jira outage, stale facts, a Done with no newer resolution instant                           | `ACTIVE`, N + 1                                  | unchanged                                                      | No              |
| Linked work reopened                                                                        | `ACTIVE`, N + 1                                  | unchanged                                                      | No              |
| **Redelivery**: every primary issue Done and at least one resolved **after** the gap report | `ACTIVE` → `DELIVERED_PENDING_ACCEPTANCE`, N + 1 | N + 1: `AWAITING_REDELIVERY` → `PENDING_REQUEST` → `REQUESTED` | Once            |
| **Editor release** (reason required), then Jira shows Done                                  | same, once Jira is Done                          | same                                                           | Once            |
| Customer confirms the new request                                                           | `FULFILLED`                                      | N + 1: `CONFIRMED`; N stays `GAP_REPORTED`                     | n/a             |

Only the new cycle's request can fulfil the new cycle. The request of the rejected cycle answers
"This request is no longer current" (existing check in `decideAcceptance`).

### What counts as redelivery

`isRedeliveryAfter(gapReportedAt, facts)` (pure, `src/domain/commitments/gap-hold.ts`) is true only if
Jira facts are available, there is at least one PRIMARY issue, every primary issue was read and is
Done, and at least one primary issue's **resolution moment** is strictly later than the gap report.
Jira clears the resolution when work is reopened and stamps a new one when it is completed again.

- The fact model gains `resolvedAt` (the exact instant the adapter already parsed for
  `resolutionDate`). It is **not** part of the evaluation inputs hash, so no evaluation changes.
- An issue's `updated` timestamp is not used: any comment or edit changes it.
- The calendar day (`resolutionDate`) is not used: two deliveries on one day cannot be ordered.
- A missing instant, an unreadable or open primary issue, no primary issue, SUPPORTING issues and a
  Jira outage all mean "not redelivered".

### The explicit Editor action

When Jira cannot show redelivery (a workflow that sets no resolution, or the fix happened outside
Jira), a Commitment Editor can call `markReadyForReacceptance { id, reason }` (Mark ready for
re-acceptance on the detail page). It requires the editor group, a reason of at least 15 characters,
and a commitment that really is held. It only lifts the hold: it never marks anything delivered or
fulfilled, so the next request is still raised only when Jira shows the work Done. It is audited
(`GAP_HOLD_RELEASED`, actor = the editor, with the reason). The function belongs to the Kept page
only (closed to the portal and the issue panel by default, ADR 0020).

### Storage: no schema change

The hold is the new cycle's `acceptance` row in the new state `AWAITING_REDELIVERY`:

- `acceptance.state` is a `VARCHAR(32)` with no CHECK constraint, and `audit_event.type` is a
  `VARCHAR(40)`: the new values fit and **no migration** is needed.
- `UNIQUE (commitment_id, delivery_cycle)` makes the hold at most one row per cycle.
- `ensureAcceptanceRequested` returns any row that is not `PENDING_REQUEST` / `REQUEST_FAILED`
  untouched, so a held cycle can never raise a request, even through a path added later.
- The row is derived from the previous cycle's `GAP_REPORTED` row and created idempotently by the
  customer's answer and by every recompute, so a crash between the two is healed, not bypassed.
- Release is one compare-and-set `AWAITING_REDELIVERY → PENDING_REQUEST`. The audit event
  `GAP_HOLD_RELEASED` has a deterministic id per commitment and cycle and is written first (the
  pattern of ADR 0009), so retries and concurrent workers write it once.

### Visibility to internal Editors (no new notifications, ADR 0015 kept)

The held gap shows in the existing surfaces: the detail page (acceptance "Gap reported", the
sentence, the next step with the action, the customer's note for Editors only, the timeline), the
ledger and issue panel acceptance chip, the Proof Pack acceptance section (not fulfilled), Promise
Protection (a HIGH "The customer reported a gap" action), and the audit history. Nobody is messaged.

## Not changed

- No new Forge scope, no manifest change, no egress, no SQL migration, no owner message.
- The portal is unchanged: the old request keeps showing "Gap reported" and cannot be answered again.
- Existing commitments already in a later cycle with a request (for example C-108, request
  KEPTJSMQA-5, created before this decision) are untouched. The hold applies from the next gap report.

## Limits (stated, not hidden)

- Redelivery by evidence needs Jira to stamp a resolution. A workflow without a resolution needs the
  Editor action. Forge and Jira clocks are both Atlassian's; the comparison is strict `>`.
- **Finding J3, unchanged by this ADR:** two recomputes of the same commitment running at the same
  moment can both call JSM before either stores its request, because `createIfAbsent` returns the
  same `PENDING_REQUEST` row to both and the JSM `searchTerm` marker lookup was not found to work
  live. The hold releases exactly once and writes one audit event, but parallel first requests are a
  limit that predates it (reproduced with no gap involved). A claim state (`REQUESTING` with a lease)
  would close it; it changes the verified acceptance path and needs its own decision. A design proposal is in [ADR 0023](0023-acceptance-request-claim-fence-and-unknown-outcome.md) (proposed, not implemented).

## Verification

Unit and integration tests cover every rule above (`tests/unit/application/gap-hold.test.ts`,
`tests/unit/domain/commitments/gap-hold.test.ts`, `tests/unit/presentation/gap-hold-view.test.ts`).
Verified live on the development Jira site (Kept 2.13.0, 2026-12-19) with a portal-only customer and
the real development workflow, which stamps the resolution on Done and clears it on reopen: the
same Done and an edit of the Done issue asked nothing; reopen plus Done again raised exactly one
request; the old request answered CONFLICT; the new one fulfilled only its own cycle; an Editor
release with a reason raised exactly one request. Details are in `docs/IMPLEMENTATION_CHECKLIST.md`.

## Consequences

- A gap report can no longer be undone by the same Done, and cannot lead to FULFILLED without a new,
  separate customer answer to a new request.
- One more acceptance state and one more audit type are known to the codecs, the Automation Center
  (a held row is not counted as a request or a decision) and the UI labels.
