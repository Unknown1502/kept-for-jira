# Architecture

## Layers (enforced by ESLint `no-restricted-imports`)

```
frontend (UI Kit)  ─┐
functions (Forge handlers: resolver, triggers, consumers, scheduled) ─┤  thin adapters
infrastructure (Forge SQL repos, Jira client, queue publisher) ───────┘
        ▲ implements ports
application (use cases, ports)      — no Forge, no SQL, no Jira REST
        ▲
domain (pure)                       — no @forge/*, no node:*, no I/O, no clock/randomness
```

- `domain/` is deterministic and unit-testable without Forge: `shared` (Result, DomainError, dates,
  money, hashing, ids), `commitments` (entity, rules, lifecycle), `forecast` (evaluation engine,
  exposure), `audit`.
- `application/` defines the ports (`src/application/ports.ts`) and the use cases that orchestrate domain +
  ports: ledger, audit history, recompute/sweep, acceptance, settings, re-evaluate/preview, and the
  transport-neutral `handleApiRequest` ([API_USE_CASES.md](API_USE_CASES.md)). Authorization is checked
  here, on every call. `persistChange` is the only way a commitment row changes (audit outbox, [ADR 0006](adr/0006-audit-outbox-no-transactions.md)).
- `infrastructure/` holds the adapters: `forge-sql/` (`SqlExecutor` seam over `@forge/sql`, row reader/mappers,
  one repository per port), `jira/` (editor-group and admin lookups), and `not-connected.ts` (honest
  stand-ins for integrations later slices deliver). `functions/` holds the composition root (`deps.ts`),
  the UI resolver, and the scheduled/queue handlers. Only these import `@forge/*` (the UI imports
  `@forge/react` and `@forge/bridge`). Handlers parse, call one use case and map errors; no business rules.
- `frontend/` is UI Kit (`@forge/react`). It calls the resolver through `invoke`, imports only _types_ from
  `application/`, and never touches SQL or computes a status or permission. `view-model.ts` holds the
  pure presentation helpers (labels, money text <-> minor units) and is unit-tested.
- `console.*` is an ESLint error except in `src/functions/**`; the one logger (`createLogger`) drops
  sensitive keys (arr, email, note, title, token, ...) even if a caller passes them.

## Runtime topology (Forge only)

| Module                                                                                                                     | Purpose                                                              | Status                                                |
| -------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- | ----------------------------------------------------- |
| `sql` (mysql)                                                                                                              | Source of truth                                                      | Built (schema + repositories; not run on a real site) |
| `trigger` installed/upgraded → `migration-enqueue` → queue `schema-migration-queue` → `consumer` → `migration-run` (900 s) | Run versioned migrations off the request path                        | Built; **not run on a real site**                     |
| `scheduledTrigger` daily → `daily-reconciliation`                                                                          | Re-enqueue migration, then the sweep (outbox repair + re-evaluation) | Built; sweep not run live                             |
| Jira issue/version triggers → evaluation queue                                                                             | Re-evaluate on delivery change                                       | Slice 4                                               |
| `jira:globalPage` (+ function `kept-resolver`)                                                                             | Ledger UI (list, detail, create/edit, history, settings)             | Built; **not rendered on a real site**                |
| `jira:issueContext`                                                                                                        | Issue panel                                                          | Slice 3                                               |
| `jira:entityProperty`, `jira:workflowValidator`                                                                            | JQL index, optional guard                                            | Slice 5                                               |
| `jiraServiceManagement:portalRequestDetailPanel`                                                                           | Customer acceptance                                                  | Slice 6                                               |
| `rovo:agent`, `action`, `rovo:mcp`                                                                                         | Secondary integration                                                | Slice 8                                               |

## Cross-cutting rules

- Events are at-least-once, possibly duplicate, late or out of order → every consumer is idempotent
  with stable keys; payloads are never trusted as latest truth (re-fetch Jira before evaluating).
- Every mutation writes an append-only `audit_event` in the same logical operation, with actor and
  correlation id.
- All external input (events, REST responses, CSV, Rovo inputs) is runtime-validated at the boundary;
  domain validators accept `unknown` and never throw on malformed data.
- Errors are values (`Result<T, DomainError>`) inside the domain; adapters convert to responses.

## Jira adapters (Stage 2)

`infrastructure/jira/` holds one seam (`JiraGateway`: five fixed REST operations; `forge-jira-gateway.ts`
is the only file that imports `@forge/api` for product calls) and three adapters built on it:

- `createJiraDeliveryFacts` (`DeliveryFactsProvider`): per linked issue, status category, resolution
  day in the installation time zone, due date, fix versions (release data from the version resource),
  open children via `parent = KEY AND statusCategory != Done` (cursor paging, 5 pages max, then
  `childrenTruncated`). Runs as the **app** (system evaluation, daily sweep). Every failure becomes an
  `UNAVAILABLE` issue fact with a reason; the evaluator turns that into UNKNOWN, never green.
- `createJiraIssueDirectory` (`IssueDirectory` + `IssueSearch`): runs as the **invoking user** and refuses
  to answer for any other account.
- `createJiraPropertyWriter` (`IssuePropertyWriter`): `PUT`/`DELETE` of `kept-commitments`
  (`{active, due, status}`, no ARR), idempotent. SQL stays the source of truth; the property is a derived
  index repaired by recompute and the sweep.

Transient 429/503 are retried at most twice (<= 5 s each). Facts are never cached across invocations.

## Jira issue panel (Stage 3)

- **Module:** `jira:issueContext`, key `kept-issue-panel`, label "Kept", title "Customer commitments",
  `render: native` (UI Kit), resource `issue-panel-ui` -> `src/frontend/issue-panel.tsx`, resolver function
  `kept-resolver` (shared with the ledger page; no second backend). New issue view only; the old issue
  view does not render it (documented platform limitation).
- **Flow:** `IssuePanel` waits for `useProductContext()` (undefined while loading -> spinner, never an empty
  state) -> `invoke('getIssueContext')` with **no issue id** -> `resolver.ts` `hostIssueFrom(context)` ->
  `handleApiRequest(..., host)` -> `getIssueContext(deps, caller, host)`.
- **Issue -> commitments:** `links.commitmentIdsForIssue(host.issueId)` (active links), open lifecycle only
  (closed ones are counted), at most 25 listed (`commitmentsTruncated`). For each: its own links, fresh Jira
  facts through the existing `DeliveryFactsProvider`, the stored previous evaluation, then `evaluate()`.
- **Ranking:** `domain/forecast/slack-ranking.ts` (see ADR 0008). **Simulation:** `application/issue-context.ts`
  `simulateSlip` + `domain/forecast/simulate-slip.ts`. Refreshes on `JIRA_ISSUE_CHANGED`.

## Event-driven pipeline (Stage 4, ADR 0009)

| Step                                  | Where                                                                  | Notes                                                                    |
| ------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Trigger (7 events, one function each) | `functions/triggers/jira-events.ts`                                    | validates, stores, queues; never calls Jira                              |
| Normalise + relevance + fingerprint   | `application/jira-events.ts`                                           | pure; changelog fallback = relevant                                      |
| Ingest, worker, repair                | `application/event-pipeline.ts`                                        | inbox CAS, retries, stage timings                                        |
| Queue                                 | `infrastructure/forge-queue.ts`, queue `recompute-queue`               | `@forge/events` 3.x; concurrency keys                                    |
| Consumer                              | `functions/consumers/recompute-consumer.ts`                            | returns `InvocationError` for transient failures                         |
| Recompute (unchanged engine)          | `application/recompute.ts`                                             | claim notification → audit → evaluation → lifecycle → deliver → property |
| Notification                          | `application/notifications.ts`, `infrastructure/jira/jira-notifier.ts` | outbox row, marker reconciliation, ADF mention                           |
| Property sync                         | `application/issue-property-sync.ts`                                   | dirty mark → write → clear                                               |
| Repair                                | `application/sweep.ts` (daily)                                         | audit outbox, settings slot, inbox, notifications, properties            |

**Worker lifecycle:** `PENDING → QUEUED → PROCESSING → COMPLETED`; `RETRY_PENDING` after a transient failure
(backoff 5·2^n s, ≤ 900 s, 6 attempts); `FAILED_PERMANENT` after that or for a corrupt event.

**Stage timing** (per event, in `event_inbox.timings` and the `worker.completed` log): `triggerIngressMs`
(Jira event time → trigger), `queueWaitMs`, `workerMs`, `endToEndMs`. The Jira API time is visible as the
difference inside `workerMs`; notification latency is the `notification_dedupe` row's claim→sent interval.

**Operations.** A stuck event shows as `event_inbox.state` PENDING/QUEUED/PROCESSING older than 10 minutes:
the next daily sweep pushes it again (`sweep.done.eventsRequeued`). `FAILED_PERMANENT` rows keep
`last_error`. Dirty properties: `issue_property_sync`. Unsent notifications: `notification_dedupe`
with `delivery_state <> 'SENT'` and `attempts < 5`. Structured logs never contain ARR, titles or Jira text.
