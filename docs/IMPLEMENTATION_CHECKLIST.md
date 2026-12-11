# Implementation checklist

Legend: NOT STARTED · IN PROGRESS · PASS (evidence recorded) · FAIL · BLOCKED (prerequisite named).
Evidence is from 2026-12-08 on Node 22.17.1 unless stated.

## Slice 0 — Reconnaissance and platform proof

| Item                                                                                | Status                   | Evidence / prerequisite                                                            |
| ----------------------------------------------------------------------------------- | ------------------------ | ---------------------------------------------------------------------------------- |
| Repo, toolchain, Git recon                                                          | PASS                     | Greenfield repo; Node 22.17.1 (too old for Forge CLI 16.1.0); `git init` on `main` |
| Platform verification doc                                                           | PASS (with PENDING rows) | [ATLASSIAN_VERIFICATION.md](platform/ATLASSIAN_VERIFICATION.md)                    |
| Product spec, architecture, data/forecast models, security, threat model, test plan | PASS                     | `docs/*.md`                                                                        |
| ADRs 0001–0004                                                                      | PASS                     | `docs/adr/` (0004 is a design constraint, not an implementation)                   |
| Valid minimal manifest                                                              | PASS (offline)           | `@forge/manifest` 13.10.0 `validate()` → success, 0 errors                         |
| `forge lint`                                                                        | **BLOCKED**              | `forge register` + `forge login` (interactive Atlassian login)                     |
| Strict TypeScript + lint + format                                                   | PASS                     | `tsc --noEmit` 0, `eslint .` 0, `prettier --check` clean                           |
| Runtime requirement check                                                           | PASS                     | `scripts/check-runtime.mjs` (correctly fails on Node 22.17.1)                      |
| Build/bundle for Forge                                                              | NOT STARTED              | Forge bundles at `deploy`; no UI build until Slice 2                               |

## Slice 1 — Domain and data foundation

| Item                                                                   | Status                                        | Evidence / prerequisite                          |
| ---------------------------------------------------------------------- | --------------------------------------------- | ------------------------------------------------ |
| Value objects: dates/time zone, money, ids, hash                       | PASS                                          | unit tests incl. DST and overflow                |
| Commitment rules + lifecycle state machine                             | PASS                                          | `commitment.rules`, `commitment.lifecycle` tests |
| Forecast engine (explicit, throughput, classifier, evaluate, exposure) | PASS                                          | 270 domain tests; coverage ≥ thresholds          |
| Seven tables via versioned idempotent migrations                       | PASS (static + fake runner)                   | `migrations.test.ts`                             |
| Migrations against a real database                                     | **BLOCKED**                                   | Docker daemon / Forge site                       |
| Install/upgrade trigger → queue → consumer wiring                      | PASS (manifest contract) / **BLOCKED** (live) | `manifest.test.ts`; needs deployed app           |
| Repository ports/adapters                                              | NOT STARTED                                   | Slice 2                                          |
| Seeded synthetic fixtures (tests only)                                 | PASS                                          | `tests/helpers/`                                 |

## Phase 2 — application layer (evidence 2026-12-12, PowerShell, Node 22.17.1)

`npm run verify` exit 0: 19 files / 361 tests. In-memory ports only; **no Forge SQL adapter, Jira
adapter, resolver, UI or JSM adapter exists yet**, so every "integration" below is BLOCKED or NOT STARTED.

| Item                                                                                      | Status                                  | Evidence / prerequisite                                         |
| ----------------------------------------------------------------------------------------- | --------------------------------------- | --------------------------------------------------------------- |
| `evaluate()` outcome (reason codes, explanation, next action, transition)                 | PASS                                    | `evaluation-outcome.test.ts` (13)                               |
| Application ports                                                                         | PASS (interfaces)                       | `src/application/ports.ts`                                      |
| Ledger use cases: create/update/activate/waive/renegotiate/link/unlink/list/get           | PASS (logic)                            | `ledger-service.test.ts` (18)                                   |
| Editor authorization + ARR redaction at the service boundary                              | PASS (logic)                            | non-editor writes FORBIDDEN; ARR key absent; fails closed       |
| Recompute pipeline: idempotent, concurrent-safe, deduped notification, unknown-on-failure | PASS (logic)                            | `recompute.test.ts` (22)                                        |
| Daily sweep, event fan-out                                                                | PASS (logic)                            | `recompute.test.ts`                                             |
| Delivery detection → one JSM acceptance request per delivery cycle                        | PASS (logic) / **BLOCKED** (JSM)        | needs JSM project, request type, customer account               |
| Customer confirm / report-gap with caller-identity check                                  | PASS (logic) / **BLOCKED** (portal)     | `acceptance.test.ts` (12); portal module unverified             |
| Derived `kept-commitments` property value                                                 | PASS (logic) / **BLOCKED** (Jira write) | needs site; JQL indexing unverified                             |
| Seeder v1 (ledger rows, synthetic flag, repeatable)                                       | PASS (logic) / NOT STARTED (Jira side)  | creates no Jira projects/issues/versions; reset not implemented |
| Six section-15 scenarios                                                                  | PASS (logic) / **BLOCKED** (on-site)    | [ACCEPTANCE_SCENARIOS.md](ACCEPTANCE_SCENARIOS.md)              |
| Forge SQL repositories                                                                    | NOT STARTED                             | next task; contract tests run on fakes only until a site exists |
| Jira adapters (facts, directory, comments, entity property), triggers, queue consumer     | NOT STARTED                             | needs `@forge/api`; behaviour unverified                        |
| Resolvers + UI Kit ledger, detail, issue panel, admin                                     | NOT STARTED                             | needs `@forge/react`, `@forge/resolver`, `@forge/bridge`        |
| Editor-group check against real Jira groups                                               | NOT STARTED                             | `Authorizer` port only                                          |
| CSV import, Rovo, validator                                                               | NOT STARTED                             |                                                                 |

## Later slices

| Slice                                                                          | Status                        |
| ------------------------------------------------------------------------------ | ----------------------------- |
| 2 Ledger (use cases, authz + ARR redaction, UI, CSV import, audit persistence) | IN PROGRESS (use cases done)  |
| 3 Jira linking, issue panel, explainable evaluation, what-if                   | IN PROGRESS (logic done)      |
| 4 Event-driven recomputation, notifications, entity property                   | IN PROGRESS (logic done)      |
| 5 JQL index and optional workflow guard                                        | NOT STARTED (needs real site) |
| 6 JSM acceptance loop                                                          | IN PROGRESS (logic done)      |
| 7 Admin, health, demo seeder, runbook                                          | NOT STARTED                   |
| 8 Rovo / MCP (`app.rovo` metadata due 2027-01-05)                              | NOT STARTED                   |

## Documents not yet written

`FORGE_INSTALL_AND_DEPLOY.md`, `OPERATIONS_RUNBOOK.md`, `DEMO_SCENARIO.md` (depend on slices 2–7).
