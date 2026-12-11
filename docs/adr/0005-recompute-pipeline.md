# ADR 0005 — Idempotent recompute pipeline and the single evaluation entry point

Status: accepted · 2026-12-12

## Context

Phase 2 requires Jira event → trigger → queue → evaluate → SQL update → notification, with duplicate
events, retries, concurrent workers and partial failures all safe, and the deterministic engine
callable as `evaluate(commitment, deliveryContext, currentDate)`.

## Decisions

1. **One engine.** `evaluate()` (`src/domain/forecast/evaluation-outcome.ts`) is a thin, auditable
   wrapper over `evaluateCommitment`. It adds reason codes, a plain-language explanation, a required
   next action and the previous→new transition. It contains no status logic of its own
   (AGENTS.md: "one forecast/status implementation").
2. **Previous status = last stored evaluation**, not the cached `risk_status`. The evaluation row is
   the **commit point** and is written last. A crash earlier is redone on retry; a crash later is
   repaired by the status-cache compare-and-set. This avoids the lost-notification window that
   "update cache, then notify" has.
3. **Exactly-once-ish notification** via `notification_dedupe` primary key
   (commitment, from, to, day): `claim` is atomic; `ALREADY_SENT` dedupes; a failed send is retried
   up to 5 times, then `EXHAUSTED` (audited) so a broken notifier cannot freeze status forever. Only
   worsening transitions notify (AT_RISK, BREACHED, UNPLANNED); same-day flapping is suppressed.
4. **Idempotent rows.** Evaluation and risk-change audit rows use ids derived from
   (commitment, inputs hash[, from, to]); the repositories' `append` is insert-if-absent. Replays and
   concurrent workers cannot double-write.
5. **Optimistic concurrency** for user edits and lifecycle transitions: compare-and-set on
   `row_version`. A lost race is `CONFLICT`, never an overwrite. The engine's cache write does not
   bump `row_version`.
6. **Fail closed.** Authorization lookup errors mean "not an editor"; a Jira read that throws yields
   `UNKNOWN/FETCH_FAILED`, never a healthy status. Customer acceptance identity comes only from the
   Forge-supplied caller and is compared with the JSM request reporter stored at request time; a
   wrong caller and an unknown key are indistinguishable (`NOT_FOUND`).
7. **No transaction primitive assumed.** The Forge SQL transaction API is still unverified, so no
   use case depends on multi-statement atomicity; ordering and idempotency provide the safety.

## Deviations from the Phase 2 prompt (recorded, not hidden)

- `ensureSchema()` is not implemented. The master prompt and ADR 0002 require the platform's
  `migrationRunner` (install/upgrade trigger + queue + daily fallback) instead of schema-on-request.
- "Foreign-key relationships where supported": Forge SQL does not reliably enforce them; integrity
  is enforced in services (ADR 0002).
- Name: the contract is `evaluate()`; the engine remains `evaluateCommitment`.

## Consequences

Status can lag if the notifier is failing (evaluation not committed until the notification is sent or
exhausted). This is deliberate and visible in logs and the audit trail.
