# Forecast model

Single entry point: `evaluateCommitment(subject, facts, clock, config)` in
`src/domain/forecast/evaluate-commitment.ts`. Every surface (ledger, panel, notifications, JQL index,
guard, Rovo) must consume its output; there is no other status logic. Rationale and deviations:
[ADR 0003](adr/0003-forecast-model.md).

## Pipeline

1. **Data quality gate** — facts unavailable / forbidden / partial / truncated, or older than
   `maxFactAgeMinutes` (15) → `UNKNOWN` with reason (`FETCH_FAILED`, `PERMISSION_DENIED`, `RATE_LIMITED`, `STALE_DATA`, `MALFORMED_DATA`, `PARTIAL_DATA`; plus `NO_LINKED_WORK` and `INSUFFICIENT_EVIDENCE` from classification). Never green.
2. **Delivered** — every PRIMARY linked issue is Done → `DELIVERED`; delivery date = latest resolution.
3. **Explicit forecast E** — latest of open primary due dates, unreleased fix-version release dates,
   and open children's sprint end / due date / fix versions. Drivers are returned (max 10) for explanation.
4. **Throughput forecast T** — requires ≥ 4 usable weeks out of the last 8 (null weeks skipped; malformed
   samples or an all-zero history disable the method). 2,000 draws; weeks sampled with replacement;
   final partial week prorated `ceil(7·remaining/sample)`; capped at 520 weeks (reported as capped).
   P50/P85 by nearest-rank.
5. **Combined** — `max(E, T85)`; if one exists use it. Clamped to ≥ today (`explicitDatesInPast` flagged).
6. **Classify** (priority order): `DELIVERED` > `BREACHED` (today strictly after due + grace) >
   no primary links: `UNPLANNED` if due within 90 days else `UNKNOWN/NO_LINKED_WORK` >
   no forecast: `UNKNOWN/INSUFFICIENT_EVIDENCE` > `AT_RISK` (slack < 0) > `WATCH` (slack < margin, 7) > `ON_TRACK`.
   `slack = dueDate − forecastDate` in days.

## Determinism and explainability

- Seed = first 32 bits of `sha256(remainingItems, samples, draws, maxWeeks)`; **today is excluded**, so a
  re-run on the same inputs gives the same answer. The seed, draws and usable weeks are stored.
- `inputsHash` = sha256 of canonical JSON of subject, today, config and canonicalised facts
  (order-independent; `fetchedAt` excluded). Same hash ⇒ same result.
- Label shown to users: _explicit dates_ vs _throughput simulation_. Probabilistic wording only when
  the minimum history threshold is met.

## Time policy

Contractual dates are date-only (`YYYY-MM-DD`). Instants are UTC. An instant becomes a date through the
installation's IANA time zone (`toDateOnlyInZone`); calendar math uses epoch days so DST cannot shift a
date. Jira offsets such as `+0530` are normalised.

## Exposure

`computeExposure`: sum of ARR for open lifecycle states (ACTIVE, DELIVERED_PENDING_ACCEPTANCE) with risk
`AT_RISK` or `BREACHED`; synthetic demo rows excluded unless requested; overflow returns an error rather
than a wrong total; by-customer and by-month groupings always sum to the total.
