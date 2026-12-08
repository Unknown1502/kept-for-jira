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

## Later slices

| Slice                                                                          | Status                            |
| ------------------------------------------------------------------------------ | --------------------------------- |
| 2 Ledger (use cases, authz + ARR redaction, UI, CSV import, audit persistence) | NOT STARTED                       |
| 3 Jira linking, issue panel, explainable evaluation, what-if                   | NOT STARTED                       |
| 4 Event-driven recomputation, notifications, entity property                   | NOT STARTED                       |
| 5 JQL index and optional workflow guard                                        | NOT STARTED (needs real site)     |
| 6 JSM acceptance loop                                                          | NOT STARTED (needs real JSM site) |
| 7 Admin, health, demo seeder, runbook                                          | NOT STARTED                       |
| 8 Rovo / MCP (`app.rovo` metadata due 2027-01-05)                              | NOT STARTED                       |

## Documents not yet written

`FORGE_INSTALL_AND_DEPLOY.md`, `OPERATIONS_RUNBOOK.md`, `DEMO_SCENARIO.md` (depend on slices 2–7).
