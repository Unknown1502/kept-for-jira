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
- `application/` (Slice 2+) defines ports (`CommitmentRepository`, `Clock`, `AuditLog`, `JiraReader`,
  `QueuePublisher`) and use cases that orchestrate domain + ports. Authorization is checked here.
- `infrastructure/` and `functions/` hold the only code that imports `@forge/*`. Handlers parse and
  validate input, call one use case, and map errors. No business rules in handlers or UI.
- `console.*` is an ESLint error except in `src/functions/**` (structured logging is added in Slice 2).

## Runtime topology (Forge only)

| Module                                                                                                                     | Purpose                                            | Status                            |
| -------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- | --------------------------------- |
| `sql` (mysql)                                                                                                              | Source of truth                                    | Built (schema)                    |
| `trigger` installed/upgraded → `migration-enqueue` → queue `schema-migration-queue` → `consumer` → `migration-run` (900 s) | Run versioned migrations off the request path      | Built; **not run on a real site** |
| `scheduledTrigger` daily → `daily-reconciliation`                                                                          | Re-enqueue migration (and later: evaluation sweep) | Built (migration part)            |
| Jira issue/version triggers → evaluation queue                                                                             | Re-evaluate on delivery change                     | Slice 4                           |
| `jira:globalPage`, `jira:issueContext`                                                                                     | Ledger (Slice 2) and issue panel (Slice 3)         | Slice 2-3                         |
| `jira:entityProperty`, `jira:workflowValidator`                                                                            | JQL index, optional guard                          | Slice 5                           |
| `jiraServiceManagement:portalRequestDetailPanel`                                                                           | Customer acceptance                                | Slice 6                           |
| `rovo:agent`, `action`, `rovo:mcp`                                                                                         | Secondary integration                              | Slice 8                           |

## Cross-cutting rules

- Events are at-least-once, possibly duplicate, late or out of order → every consumer is idempotent
  with stable keys; payloads are never trusted as latest truth (re-fetch Jira before evaluating).
- Every mutation writes an append-only `audit_event` in the same logical operation, with actor and
  correlation id.
- All external input (events, REST responses, CSV, Rovo inputs) is runtime-validated at the boundary;
  domain validators accept `unknown` and never throw on malformed data.
- Errors are values (`Result<T, DomainError>`) inside the domain; adapters convert to responses.
