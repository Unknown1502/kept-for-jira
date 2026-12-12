# ADR 0008 — Issue panel: platform-supplied host issue, slack ranking, pure simulation

Status: accepted (2026-12-12).

## Context

Stage 3 adds a `jira:issueContext` panel that shows every customer promise depending on the issue it
is opened on, and a what-if "delivery slip". Three decisions were material.

## Decisions

1. **The host issue is never taken from a request.** `functions/resolver.ts` (`hostIssueFrom`) reads
   `context.extension.issue.{id,key}` from the platform invocation context and only when
   `context.extension.type === 'jira:issueContext'`. `handleApiRequest` receives it as a separate,
   re-validated parameter (`HostIssue`); `getIssueContext` and `simulateSlip` answer `FORBIDDEN` without
   it. Payload fields named `issueId`/`issueKey` are ignored. The ledger page's resolver calls therefore
   cannot reach the panel functions. _Unverified live:_ the docs describe `extension.issue` for the UI Kit
   hook and for `dynamicProperties`, not for resolver `req.context`; the resolver reads it defensively
   and fails closed (see ATLASSIAN_VERIFICATION.md).
2. **Slack is the engine's number, ranking is a pure total order.** Slack is
   `dueDate − forecastDate` (positive = forecast before the promise, 0 = on the day, negative = late)
   straight from `evaluateCommitment`; nothing re-derives it. `rankBySlack` orders: known negative slack
   (most negative first), then **unknown slack**, then slack ≥ 0 ascending; ties by contractual date then
   id. Unknown sits above any promise with room to spare so an unverified promise is never shown as safe.
3. **`simulate-slip` is read-only by construction.** It reads the ledger and fresh Jira facts, evaluates
   the real facts and a delayed copy (`applyDelay`, a pure domain function that shifts the target issue's
   own due date, unreleased version dates, and open children's dates/sprint ends, never released
   versions) with the same `evaluate()`, and returns both. It imports no writer. Tests guard this three
   ways: a Proxy over every port refuses any non-read method (and `ids`), a full-world snapshot must be
   unchanged, and a static test forbids writer identifiers in the module.

## Consequences

- Shared epics show one row per promise, each against its own contractual date (a version slip moves
  every dependent promise's forecast, but each keeps its own slack).
- The simulation shifts explicit dates only. Throughput forecasts are not simulated (none are produced
  by the Jira adapter yet); sprint end dates are not read yet, so they cannot move.
- `K-XXXXXXXX` (from the id) is the human handle; a sequential `C-101` number needs a data-model change
  and is deferred.
- Panel statuses are live evaluations; the ledger shows the last stored evaluation. They can differ
  until the next recompute (Stage 4).
