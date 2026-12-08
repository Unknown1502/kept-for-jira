# ADR 0003 — Forecast and status model

Status: Accepted (2026-12-08). See FORECAST_MODEL.md for the full definition.

## Decisions (and deviations from the master prompt's wording)

1. **Lifecycle ≠ risk.** Lifecycle (DRAFT, ACTIVE, DELIVERED_PENDING_ACCEPTANCE, FULFILLED, WAIVED)
   is changed only by explicit events. Risk status (ON_TRACK, WATCH, AT_RISK, BREACHED, UNPLANNED,
   UNKNOWN, DELIVERED) is computed by the engine and written via `recordEvaluationStatus`.
2. **Priority ladder:** DELIVERED > BREACHED > UNPLANNED/UNKNOWN(no links) > UNKNOWN(no forecast) >
   AT_RISK > WATCH > ON_TRACK. _Deviation:_ an overdue commitment with no linked work is **BREACHED**,
   not UNPLANNED — a missed promise outranks a planning gap.
3. **Unknown is never green.** No evidence, stale facts (> 15 min), or unavailable / forbidden /
   partial / truncated Jira data yield `UNKNOWN` with a machine-readable reason.
4. **Only PRIMARY links** drive delivery and forecast; SUPPORTING links are context.
5. **Explicit date E** = latest of open primary issue due dates, unreleased fix-version release dates,
   and open child issues' sprint end / due date / fix versions. **Throughput T**: seeded Monte Carlo
   (2,000 draws, nearest-rank P50/P85) over ≥ 4 usable weeks of the last 8. **Forecast = max(E, T85)**,
   clamped to today.
6. **Determinism:** the RNG seed is derived from `sha256(remainingItems, samples, draws, maxWeeks)` and
   deliberately _excludes today_, so the same inputs give the same answer all day; evaluations record an
   `inputsHash` (order-independent, excludes `fetchedAt`).
7. **Time:** date-only contractual dates; epoch-day calendar arithmetic (DST-immune).

## Consequences

Status flips only when inputs change; every evaluation is reproducible from its stored snapshot.
