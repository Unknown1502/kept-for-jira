# ADR 0016 — Promise Protection Center: one ranked, explainable action list

Status: accepted (2026-12-18). Verification: local only (see below).

## Context

Kept already evaluates each commitment (`evaluateCommitment`), reads Jira evidence, tracks forecast drift
and reports setup gaps. Each of those answers a narrow question on its own screen. Someone protecting a
customer promise needs one place that says what to do first, and why, without opening six screens.

## Decisions

1. **Ranking is a pure module.** `src/application/protection-actions.ts` takes already-computed facts (risk,
   drift, evidence quality, acceptance stage, setup gaps) and returns ranked actions. No clock, no I/O, no
   money. It never re-derives a status: `evaluateCommitment` stays the only forecast/status implementation.
2. **Deterministic and explainable.** Order is severity, then category order, then nearest contract date,
   then more promises affected, then id. Every action carries a `rank` and a plain-language `rankReason`.
   Severities (CRITICAL, HIGH, MEDIUM, LOW) and the rule for each category are documented in the module and
   covered by tests. No threshold is invented: "upcoming" reuses the existing `unplannedWindowDays`.
3. **Nine categories:** promise at risk, unowned work, unlinked, release dependency, forecast deterioration,
   pending acceptance, weak evidence, upcoming, configuration gap.
4. **Dedupe by entity, never by hiding.** Unowned work and weak evidence are one action per Jira issue; a
   release dependency is one action per release. Each action lists _every_ promise it affects. Forecast
   deterioration is folded into the promise-risk explanation when the promise is already at risk or breached,
   and identical repeated forecast dates are not drift.
5. **Release actions use stored slack only.** The screen never simulates a slip. It says so and links to
   Release impact, where a preview is explicit and saves nothing.
6. **Acceptance is never inferred.** A delivered promise waiting on the customer is shown as pending
   acceptance; Jira "Done" never fulfils it.
7. **Bounded Jira reads.** The portfolio is read once. Evidence is read once per _distinct_ issue, worst
   promises first, capped at 40 issues (the evidence reader costs one Jira call per issue). Issues beyond the
   cap are counted and labelled "not checked".
8. **Honest coverage.** The response carries a coverage entry per area (forecasts, Jira evidence, acceptance,
   setup): EVALUATED, PARTIAL or UNAVAILABLE. An area that could not be read shows
   "Unable to evaluate this area." and is never shown as zero problems. Empty text, when everything was
   evaluated and nothing needs doing, is "No immediate promise protection actions."
9. **Read-only, no money.** Opening the screen mutates nothing and sends no notification. Action payloads
   contain no ARR, contract text, emails or notes, and the response is the same shape for every role. Setup
   actions appear to administrators only.
10. **No new schema, scope or dependency.** `setupStatusFor` was extracted from `getSetupStatus` so the
    portfolio is not loaded twice; the `getSetupStatus` response is unchanged.
11. **Filters are view-only and not persisted:** All, Critical (CRITICAL), Needs attention (HIGH and MEDIUM),
    Evidence gaps, Customer follow-up. A filter only removes from the server's order.

## Not built

Owner reminders, bulk actions, saved views, snoozing/dismissing an action, and an AI-written summary.

## Verification status

Unit and service tests (ranking, dedupe, caps, outages, ARR absence, read-only) pass locally. Not yet run on a
Forge or Jira site.
