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
| Repository ports/adapters                                              | PASS (SQLite harness) / **BLOCKED** (live)    | Slice 2 section below                            |
| Seeded synthetic fixtures (tests only)                                 | PASS                                          | `tests/helpers/`                                 |

## Phase 2 — application layer (evidence 2026-12-12, PowerShell, Node 22.17.1)

`npm run verify` exit 0: 19 files / 361 tests. In-memory ports only; **no Forge SQL adapter, Jira
adapter, resolver, UI or JSM adapter exists yet**, so every "integration" below is BLOCKED or NOT STARTED.

| Item                                                                                      | Status                                                        | Evidence / prerequisite                                         |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------- | --------------------------------------------------------------- |
| `evaluate()` outcome (reason codes, explanation, next action, transition)                 | PASS                                                          | `evaluation-outcome.test.ts` (13)                               |
| Application ports                                                                         | PASS (interfaces)                                             | `src/application/ports.ts`                                      |
| Ledger use cases: create/update/activate/waive/renegotiate/link/unlink/list/get           | PASS (logic)                                                  | `ledger-service.test.ts` (18)                                   |
| Editor authorization + ARR redaction at the service boundary                              | PASS (logic)                                                  | non-editor writes FORBIDDEN; ARR key absent; fails closed       |
| Recompute pipeline: idempotent, concurrent-safe, deduped notification, unknown-on-failure | PASS (logic)                                                  | `recompute.test.ts` (22)                                        |
| Daily sweep, event fan-out                                                                | PASS (logic)                                                  | `recompute.test.ts`                                             |
| Delivery detection → one JSM acceptance request per delivery cycle                        | PASS (logic) / **BLOCKED** (JSM)                              | needs JSM project, request type, customer account               |
| Customer confirm / report-gap with caller-identity check                                  | PASS (logic) / **BLOCKED** (portal)                           | `acceptance.test.ts` (12); portal module unverified             |
| Derived `kept-commitments` property value                                                 | PASS (logic) / **BLOCKED** (Jira write)                       | needs site; JQL indexing unverified                             |
| Seeder v1 (ledger rows, synthetic flag, repeatable)                                       | PASS (logic) / NOT STARTED (Jira side)                        | creates no Jira projects/issues/versions; reset: see P0-3 below |
| Six section-15 scenarios                                                                  | PASS (logic) / **BLOCKED** (on-site)                          | [ACCEPTANCE_SCENARIOS.md](ACCEPTANCE_SCENARIOS.md)              |
| Forge SQL repositories                                                                    | PASS (SQLite harness) / **BLOCKED** (live)                    | see Slice 2 section                                             |
| Jira adapters: facts, directory/search, entity property                                   | PASS (fake gateway, mocked `@forge/api`) / **BLOCKED** (live) | Stage 2 section below                                           |
| Jira comments/notifier, triggers, queue consumer                                          | NOT STARTED                                                   | Stage 4                                                         |
| Resolvers + UI Kit ledger, detail, admin (issue panel is Slice 3)                         | PASS (logic, types, lint) / **BLOCKED** (render)              | see Slice 2 section                                             |
| Editor-group check against real Jira groups                                               | PASS (mocked API) / **BLOCKED** (live)                        | see Slice 2 section                                             |
| CSV import, Rovo, validator                                                               | NOT STARTED                                                   |                                                                 |

## Slice 2 — persistence, authorization, first ledger UI (evidence 2026-12-12, PowerShell, Node 22.17.1)

`npm run verify` exit 0: 29 files / 557 tests. Nothing below has run against a real Forge SQL database,
a real Jira site or a rendered UI. The `deep` external audit required by the blast-radius rule
(authz, ARR redaction, data model) has **NOT been run**; do not push or deploy before it.

| Item                                                                              | Status                                    | Evidence / prerequisite                                                                           |
| --------------------------------------------------------------------------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Repository ports and error model (`PersistenceError`)                             | PASS                                      | `ports.ts`, `errors.ts`                                                                           |
| Forge SQL adapters on the seven tables (parameterised, allow-listed sort)         | PASS (SQLite harness)                     | `tests/unit/infrastructure/forge-sql/` (76) on real migrations; SQLite is not TiDB                |
| Optimistic concurrency + atomic commitment/audit via outbox (no SQL transactions) | PASS (SQLite harness)                     | [ADR 0006](adr/0006-audit-outbox-no-transactions.md); `audit-outbox.test.ts` (13); mutations      |
| Migration v008 (`pending_audit`) on TiDB                                          | **BLOCKED**                               | needs live Forge SQL; `ADD COLUMN IF NOT EXISTS` support unverified                               |
| Use cases: create/read/list/update/activate/waive/renegotiate/audit/re-evaluate   | PASS (logic + SQL)                        | `api.ts`, `reevaluate.ts`, `audit-history.ts`; `settings-and-reevaluate.test.ts` (20)             |
| Archive / delete                                                                  | PASS (by design)                          | domain has no archive state; deactivation = WAIVED; genuine rows never deleted (ADR 0011)         |
| Server-side authz: editors, admin, ARR omitted from non-editors, fail closed      | PASS (logic, mocked Jira API)             | `tests/security/authorization.test.ts` (43), `jira-authorizer.test.ts` (5)                        |
| Live Jira group / `mypermissions` calls via `asUser`                              | **BLOCKED**                               | needs a site; response shapes taken from docs, not observed                                       |
| Resolver + manifest wiring (`jira:globalPage`, scopes)                            | PASS (manifest contract) / **BLOCKED**    | `manifest.test.ts`; `forge lint` needs `forge register` + `forge login`; Node 22.17.1 < Forge CLI |
| Ledger UI: list, detail, create, edit, lifecycle, audit history, settings         | PASS (types, lint, view-model tests (26)) | **BLOCKED**: never rendered; bundle, accessibility and UI Kit behaviour unverified                |
| Loading / empty / error / denied / validation states                              | PASS (code) / **BLOCKED** (visual)        | `src/frontend/`                                                                                   |
| Linked-work UI, issue panel                                                       | NOT STARTED                               | Slice 3                                                                                           |
| CSV import                                                                        | NOT STARTED                               | deferred                                                                                          |
| Dependency audit                                                                  | ACCEPTED, TRACKED                         | `npm audit --omit=dev`: 15 transitive (7 moderate, 8 high) via `@forge/react`/`@forge/bridge`     |

Known gaps: ~~link add/remove and settings audits are not outbox-atomic~~ closed in Stage 1 (ADR 0007); re-evaluate falls
back to read-only preview when queue/property writers are not connected; Jira facts/issue/notifier
adapters remain honest "not connected" stubs until Slice 3/4.

## Later slices

| Slice                                                              | Status                                                  |
| ------------------------------------------------------------------ | ------------------------------------------------------- |
| 2 Ledger (use cases, authz + ARR redaction, UI, audit persistence) | DONE offline; live checks BLOCKED (CSV import deferred) |
| 3 Jira linking, issue panel, explainable evaluation, what-if       | IN PROGRESS (logic done)                                |
| 4 Event-driven recomputation, notifications, entity property       | IN PROGRESS (logic done)                                |
| 5 JQL index and optional workflow guard                            | NOT STARTED (needs real site)                           |
| 6 JSM acceptance loop                                              | IN PROGRESS (logic done)                                |
| 7 Admin, health, demo seeder, runbook                              | IN PROGRESS (demo load/reset/clock done offline, P0-3)  |
| 8 Rovo / MCP (`app.rovo` metadata due 2027-01-05)                  | NOT STARTED                                             |

## Documents not yet written

`FORGE_INSTALL_AND_DEPLOY.md`, `OPERATIONS_RUNBOOK.md` (depend on slices 2–7). `DEMO_SCENARIO.md` written in P0-3.

## Master execution — Stage 1 (2026-12-12)

| Item                                                                       | Status                              | Evidence                                                                          |
| -------------------------------------------------------------------------- | ----------------------------------- | --------------------------------------------------------------------------------- |
| Link add/remove audits recoverable, no duplicate logical events            | PASS (fakes + SQLite)               | [ADR 0007](adr/0007-redo-log-for-link-and-settings-audits.md); `redo-log.test.ts` |
| Settings audits recoverable, retry is a no-op, redo allow-listed           | PASS (fakes + SQLite)               | `redo-log.test.ts`, `sql-integration.test.ts`; 6 mutations killed                 |
| Daily sweep repairs interrupted link and settings changes                  | PASS                                | `redo-log.test.ts`                                                                |
| Re-evaluation uses the real pipeline (`recomputeCommitment`)               | PASS; Jira reader **not connected** | `reevaluate.ts`; real Jira facts arrive with Stage 2                              |
| Live Forge SQL semantics of the slot claim (`INSERT IGNORE` affected rows) | **BLOCKED**                         | needs a Forge site                                                                |

## Master execution — Stage 2 (2026-12-12)

`npm run verify` exit 0: 34 files / 635 tests. Nothing below has run against a live Jira site.

| Item                                                                              | Status                                                    | Evidence / prerequisite                                                           |
| --------------------------------------------------------------------------------- | --------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Jira REST/Forge facts verified from official OpenAPI + package sources            | PASS (documented)                                         | ATLASSIAN_VERIFICATION.md section 6                                               |
| Delivery facts adapter (status, resolution day, due, versions, children)          | PASS (fake gateway)                                       | `jira-delivery-facts.test.ts`; 8 mutations killed                                 |
| Missing / deleted / forbidden / throttled / malformed => UNAVAILABLE, never green | PASS (fake gateway + evaluation)                          | UNKNOWN on 403 verified through `previewEvaluation`                               |
| Issue and epic search, link, unlink (as the user); shared epic across commitments | PASS (fake gateway) / UI **never rendered**               | `linking.test.ts`; `LinkedWork.tsx`; API `searchIssues`/`linkIssue`/`unlinkIssue` |
| `kept-commitments` property (`active`, `due`, `status`) + manifest aliases        | PASS (manifest contract, offline schema valid)            | `keptActive`, `keptDue`, `keptStatus`; sync on link/unlink/recompute              |
| JQL `keptActive > 0 ORDER BY keptDue` returns the committed epics                 | **BLOCKED**                                               | needs a site: indexing latency, app-user edit permission                          |
| Re-evaluate uses real Jira facts                                                  | PASS (adapter wired in `createDeps`) / **BLOCKED** (live) |                                                                                   |
| Epic children via `parent = KEY`; sprint end dates; throughput history            | PARTIAL                                                   | children **unverified live**; sprint dates and throughput intentionally not read  |
| `LINK_ISSUE_DELETED` audit when a linked issue disappears                         | NOT STARTED                                               | facts report NOT_FOUND today; no audit event yet (Stage 4 reconciliation)         |
| New scope `write:jira-work`                                                       | PASS (pinned by test)                                     | only the issue-property PUT/DELETE uses it                                        |

## Master execution — Stage 3 (2026-12-12)

`npm run verify`: see TEAM.md for the latest counts. Nothing below has rendered on a live Jira site.

| Item                                                                                         | Status                                                                             | Evidence / prerequisite                                              |
| -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `jira:issueContext` module `kept-issue-panel` (native UI Kit, own resource, shared resolver) | PASS (manifest contract + offline schema validate) / **BLOCKED** (install, render) | `manifest.test.ts`; ATLASSIAN_VERIFICATION.md section 7              |
| Host issue from platform context, never payload                                              | PASS (tests) / **resolver context shape PENDING live**                             | `tests/security/issue-context.test.ts`; ADR 0008                     |
| Shared-epic aggregation: one row per promise, own contractual date                           | PASS (real engine, fake Jira)                                                      | `issue-context.test.ts`                                              |
| Slack definition + ranking (unknown never safe) + deterministic ties                         | PASS                                                                               | `slack-ranking.test.ts`; sign convention verified against the engine |
| Missing/deleted/forbidden/partial Jira data => UNKNOWN/partial, never green                  | PASS                                                                               | `issue-context.test.ts`                                              |
| `simulate-slip` application operation                                                        | PASS                                                                               | `simulateSlip`; deterministic; validation                            |
| Simulation side-effect freedom (guard Proxy, world snapshot, static check)                   | PASS                                                                               | `issue-context.test.ts`, `security/issue-context.test.ts`            |
| ARR absent for non-editors on every panel path                                               | PASS                                                                               | `security/issue-context.test.ts`                                     |
| Panel UI incl. what-if slider and "SIMULATION — NOT SAVED"                                   | PASS (types, lint, view-model) / **BLOCKED** (never rendered)                      | `IssuePanel.tsx`; docs/UI_ISSUE_PANEL.md                             |
| Human `C-101` numbering                                                                      | NOT DONE                                                                           | needs a data-model change; `K-XXXXXXXX` handle used                  |
| Sprint dates / throughput not simulated                                                      | KNOWN LIMIT                                                                        | Stage 2 adapter does not read them                                   |
| Panel statuses are live; ledger shows last stored                                            | KNOWN                                                                              | converge after Stage 4 recompute                                     |

## Master execution — Stage 4 (2026-12-12)

| Item                                                                                             | Status                                                           | Evidence / prerequisite                                   |
| ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------- | --------------------------------------------------------- |
| 7 Jira event subscriptions, one trigger + handler each; offline schema valid                     | PASS (contract + validate) / **BLOCKED** (live delivery)         | `manifest.test.ts`; ADR 0009                              |
| Normalised, versioned, validated event contract; relevance by changelog; fallbacks               | PASS                                                             | `jira-events.test.ts`                                     |
| Durable inbox, dedupe by fingerprint, queue failure recovery                                     | PASS (fakes + SQLite)                                            | `event-pipeline.test.ts`, `pipeline-repositories.test.ts` |
| Forge queue producer + consumer (`@forge/events` 3.x `function` form, `InvocationError`)         | PASS (mocked SDK) / **BLOCKED** (live)                           | `pipeline-adapters.test.ts`                               |
| Worker: fresh facts, per-commitment evaluation, shared epic, version mapping + fan-out fallback  | PASS                                                             | `event-pipeline.test.ts`                                  |
| Retries: transient vs permanent, bounded, state recorded                                         | PASS                                                             | `event-pipeline.test.ts`                                  |
| Audit durable and recoverable (audit-before-commit-point; outbox for edits)                      | PASS (SQLite)                                                    | ADR 0009 item 7                                           |
| Property sync: dirty mark + repair, never rolls back                                             | PASS                                                             | `event-pipeline.test.ts`, `pipeline-repositories.test.ts` |
| Owner notification: policy, outbox, marker reconciliation, no ARR, ADF mention                   | PASS (fake Jira) / **BLOCKED** (live comment, mention rendering) | `notifications.test.ts`                                   |
| Daily sweep repairs inbox, notifications, properties, audit, settings (single scheduled trigger) | PASS                                                             | `event-pipeline.test.ts`                                  |
| Stage timings measured                                                                           | PASS (fake clock only) / **BLOCKED** (real latency)              | `event-pipeline.test.ts`; no figure from a site exists    |
| "Update pending / last evaluated" in the UI                                                      | NOT DONE                                                         | no UI change in Stage 4; manual re-evaluate still exists  |
| 5-minute drain trigger for faster recovery                                                       | NOT DONE                                                         | owner decision (ADR 0009 item 12)                         |
| `created:issue` / issue-link events                                                              | NOT SUBSCRIBED                                                   | documented in ADR 0009                                    |

## P0-3 — Demo scenario, seeder, safe reset and demo clock (2026-12-13)

`npm run verify` exit 0: 60 files / 1174 tests. `npm run test:coverage` exit 0. Offline only: fakes,
the SQLite harness and the local preview. Nothing has run on a Jira site or on Forge SQL (TiDB).
Design: [ADR 0011](adr/0011-demo-environment-clock-and-safe-reset.md); runbook: [DEMO_SCENARIO.md](DEMO_SCENARIO.md).

| Item                                                                                       | Status                                         | Evidence / prerequisite                                                       |
| ------------------------------------------------------------------------------------------ | ---------------------------------------------- | ----------------------------------------------------------------------------- |
| Admin-only Load demo data: 5 synthetic rows, owners, vendor, links, properties, evaluation | PASS (fakes + SQLite)                          | `demo-environment.test.ts`, `sql-integration.test.ts`                         |
| Idempotent load (x3 = 5 rows, no duplicate links/properties/audit), partial recovery       | PASS                                           | `demo-environment.test.ts`                                                    |
| Refuses beside genuine records holding C-101..C-105; nothing written                       | PASS                                           | `demo-environment.test.ts`, `security/demo-environment.test.ts`               |
| Honest readiness: Jira artifacts missing / property sync pending / setup incomplete        | PASS (fakes) / **BLOCKED** (live Jira)         | epics resolved as the admin; versions are not checked by Kept                 |
| Reset: confirmation, synthetic-only (two markers + guarded SQL), shared issues preserved   | PASS (fakes + SQLite)                          | `demo-environment.test.ts`, SQLite `deleteSynthetic`                          |
| Reset: partial failure + retry, repeated reset, reset then reload (fresh ids, no history)  | PASS                                           | generation counter; deterministic `DEMO_RECORD_REMOVED` ids                   |
| Load/reset serialised (lease lock), stale lock expiry                                      | PASS (fakes)                                   | concurrent load+reset test                                                    |
| Demo clock: synthetic only, real timestamps, validation, persistence, banner, labels       | PASS                                           | `demo-clock.test.ts` (oracle holds with the real clock on Feb 20, 2027)       |
| No global time manipulation                                                                | PASS                                           | identity check on `Date.now`/`Date`; static scan of `src/`                    |
| Security: non-admin refused, identity from context, markers unforgeable, ARR, no totals    | PASS (mocked Jira identity) / **BLOCKED** live | `tests/security/demo-environment.test.ts`                                     |
| Settings UI: Demo environment section, confirmation modal, states, Demo scenario tag       | PASS (types, lint, view-model, local preview)  | rendered only in the local look-alike preview; real UI Kit **BLOCKED**        |
| Nine-step oracle after seeding through the admin load                                      | PASS                                           | `demo-oracle.test.ts` (engine-computed, nothing hard-coded)                   |
| Mutation check of the new safety rules                                                     | PASS: 19/19 killed                             | local script `mutate3.mjs` / `mutate3b.mjs` (not committed)                   |
| Migrations                                                                                 | NONE NEEDED                                    | existing `is_synthetic` + deterministic ids; v001-v013 unchanged              |
| Offline manifest validation (placeholder app id)                                           | PASS                                           | `@forge/manifest` `validate()` success, 0 errors; manifest unchanged          |
| Live load/reset on a site, property write as app, Jira demo artifacts                      | **BLOCKED**                                    | Node ≥22.23.4 for the Forge CLI, `forge login`, a Jira + JSM development site |

## P0-4 — Complete V2 UI (2026-12-14)

`npm run verify` exit 0: 63 files / 1244 tests (also in a clean copy after `npm ci`). `npm run test:coverage` exit 0
(94.51% statements / 89.06% branches). Evidence levels: **local preview verified** (the real frontend and application
code in a browser, with a UI Kit look-alike), **Forge bundle validated** (not done: no `forge` CLI session), **live Jira
verified** (not done). Design deviations: [ADR 0012](adr/0012-v2-ui-routing-breakpoints-and-ui-kit-limits.md).

| Item                                                                                         | Status                                    | Evidence / prerequisite                                                  |
| -------------------------------------------------------------------------------------------- | ----------------------------------------- | ------------------------------------------------------------------------ |
| Ledger: header, actions, sentence, chips, search, filters, sort, pagination, empty states    | PASS (view-model tests, local preview)    | `view-model.test.ts`, `ledger-view.test.ts`                              |
| Ledger layouts: wide table, medium table, narrow cards; no horizontal scroll at 320 px       | PASS (local preview, measured)            | breakpoints are the ADS ones, not 700 px (ADR 0012)                      |
| Promise Delta (xcss percentage widths; extreme, missing, negative values)                    | PASS (pure geometry tests, local preview) | `delta-view.test.ts`                                                     |
| Detail: summary, linked work, evidence, timeline, Edit, Activate, Renegotiate, Waive, Link   | PASS (local preview, logic tests)         | waiver reason minimum 15 shared with the server, tested                  |
| Issue panel: 5 rows then Show more, ranking, what-if labelled as not saved, live region      | PASS (logic tests, local preview)         | `issue-view-model.test.ts`; header status static (ADR 0012)              |
| Risk view: groups, forecast changes, 90-day table, per-item ARR bars for editors only        | PASS (local preview)                      | no exposure totals                                                       |
| Import CSV: paste, review with column mapping, commit, result                                | PASS (logic tests, local preview)         | `import-view.test.ts` (syncs with the server field list)                 |
| Subpages in the manifest (Commitments, Risk)                                                 | PASS offline / **BLOCKED** live           | contract test; `@forge/manifest` validate: 0 errors (placeholder app id) |
| Edge states: loading, empty, no match, Jira unavailable, failed refresh keeps last data      | PASS (local preview)                      | faults injected in the preview backend                                   |
| ARR: viewers see no ARR text; missing is "Not set", never `$0`                               | PASS (presentation tests, local preview)  | server omission unchanged                                                |
| Accessibility: keyboard, focus return on Escape, live region, invalid-field message          | PASS (local preview)                      | contrast, screen readers, WCAG **not measured**                          |
| Forge bundle validation, `forge lint`, live Jira rendering, `router.navigate` path semantics | **BLOCKED**                               | `forge login`, a Jira + JSM development site                             |
| Cross-vendor audit of the diff                                                               | **NOT RUN**                               | needs the user's authorization to send source to an external auditor     |

## Final sprint — Protection Center, Proof Pack, Dependencies (2026-12-18)

`npm run verify` exit 0: 97 files / 1676 tests. `npm run test:coverage` exit 0. `npm run build:ui` exit 0. No manifest,
package, SQL or migration change. Four separate statuses per feature: **source** / **local tests** / **Forge deployed** /
**live Jira verified**. Decisions: [0016](adr/0016-promise-protection-center.md), [0017](adr/0017-proof-pack.md),
[0018](adr/0018-dependency-table.md).

| Feature                   | Source | Local tests | Forge deployed   | Live Jira verified | Prerequisite                    |
| ------------------------- | ------ | ----------- | ---------------- | ------------------ | ------------------------------- |
| Promise Protection Center | yes    | PASS        | PASS (see below) | NOT TESTED         | live QA on the development site |
| Proof Pack + print        | yes    | PASS        | PASS (see below) | NOT TESTED         | `window.print()` in Jira iframe |
| Dependencies              | yes    | PASS        | PASS (see below) | NOT TESTED         | live QA on the development site |
| `forge lint`              | n/a    | n/a         | n/a              | PASS (see below)   | —                               |

Superseded on 2026-12-18 by the master execution tracker below: the user deployed these to development at 07:49:35Z
and `forge lint` now runs (exit 0, "No issues found").

## Master execution — tracker (2026-12-18)

This table is the current status and supersedes the deployment and `forge lint` statuses in the dated sections above.
Values: PASS · FAIL · BLOCKED · NOT IMPLEMENTED · NOT TESTED.

- **Unit tests**: domain and application tests with in-memory fakes.
- **Integration tests**: through `handleApiRequest`, or a Forge SQL adapter on the SQLite harness, or a Jira adapter
  against a recorded-response gateway. Never a live Jira.
- **Development deployed**: in the bundle deployed to the Forge development environment on 2026-12-18T14:50:12Z
  (`forge deploy list`: Success, major version 2; `forge install list -e development`: Up-to-date). Staging and
  production: not deployed.
- **Live verified**: observed working on the development Jira site. Nothing is marked PASS here without that evidence.
- **Status**: PASS only when every column is PASS. BLOCKED when only live verification is outstanding; the
  prerequisite is an editor and an administrator opening the app on the development site (no authenticated browser
  was available to this session).

Checks run for this deployment (PowerShell, Node 26.15.0): `npm run verify` exit 0 (103 files, 1826 tests);
`npm run test:coverage` exit 0 (all files: statements 94.06 %, branches 88.43 %, functions 94.59 %, lines 95.54 %;
domain thresholds unchanged); `npm run build:ui` exit 0; `npm exec -- forge lint` exit 0, "No issues found";
`git diff --check` exit 0 (tracked files only); `npm run check:runtime` exit 0. No manifest, scope, package, SQL or
migration change.

| Feature                                           | Source          | Unit tests | Integration tests | Development deployed | Live verified | Status          |
| ------------------------------------------------- | --------------- | ---------- | ----------------- | -------------------- | ------------- | --------------- |
| Module-aware authorization (ADR 0020)             | PASS            | PASS       | PASS              | PASS                 | NOT TESTED    | BLOCKED         |
| Editor group readiness in Settings                | PASS            | PASS       | PASS              | PASS                 | NOT TESTED    | BLOCKED         |
| Discovery rules in Settings (ADR 0019)            | PASS            | PASS       | PASS              | PASS                 | NOT TESTED    | BLOCKED         |
| Discovery inbox, approve, reject, dismiss, reopen | PASS            | PASS       | PASS              | PASS                 | NOT TESTED    | BLOCKED         |
| Commitment ledger (create, edit, activate, waive) | PASS            | PASS       | PASS              | PASS                 | NOT TESTED    | BLOCKED         |
| Forecast, risk queue, re-evaluate                 | PASS            | PASS       | PASS              | PASS                 | NOT TESTED    | BLOCKED         |
| Jira linking and issue picker                     | PASS            | PASS       | PASS              | PASS                 | NOT TESTED    | BLOCKED         |
| Issue panel and slip simulation                   | PASS            | PASS       | PASS              | PASS                 | NOT TESTED    | BLOCKED         |
| JSM portal acceptance                             | PASS            | PASS       | PASS              | PASS                 | NOT TESTED    | BLOCKED         |
| Event pipeline, recompute, daily sweep            | PASS            | PASS       | PASS              | PASS                 | NOT TESTED    | BLOCKED         |
| Audit trail                                       | PASS            | PASS       | PASS              | PASS                 | NOT TESTED    | BLOCKED         |
| Promise Protection Center (ADR 0016)              | PASS            | PASS       | PASS              | PASS                 | NOT TESTED    | BLOCKED         |
| Proof Pack and print (ADR 0017)                   | PASS            | PASS       | PASS              | PASS                 | NOT TESTED    | BLOCKED         |
| Dependencies (ADR 0018)                           | PASS            | PASS       | PASS              | PASS                 | NOT TESTED    | BLOCKED         |
| Release impact                                    | PASS            | PASS       | PASS              | PASS                 | NOT TESTED    | BLOCKED         |
| Automation Center                                 | PASS            | PASS       | PASS              | PASS                 | NOT TESTED    | BLOCKED         |
| CSV import and template download                  | PASS            | PASS       | PASS              | PASS                 | NOT TESTED    | BLOCKED         |
| CSV export of the ledger                          | PASS            | PASS       | PASS              | PASS                 | NOT TESTED    | BLOCKED         |
| Keyboard shortcuts and help (incl. g p, g d)      | PASS            | PASS       | NOT TESTED        | PASS                 | NOT TESTED    | BLOCKED         |
| Accessibility (keyboard, focus, labels)           | PASS            | NOT TESTED | NOT TESTED        | PASS                 | NOT TESTED    | BLOCKED         |
| Ctrl+K command palette                            | NOT IMPLEMENTED | —          | —                 | —                    | —             | NOT IMPLEMENTED |
| Event-driven discovery (issue-created trigger)    | NOT IMPLEMENTED | —          | —                 | —                    | —             | NOT IMPLEMENTED |

Notes:

- Keyboard shortcuts: the resolver, the handler registry and a source-level check that every action has a handler are
  unit-tested; there is no DOM test environment, so key events in the Jira iframe are NOT TESTED.
- CSV download: the browser download helper is tested with stand-ins for `Blob`, object URLs and the anchor; whether
  the Jira frame allows the download is NOT TESTED.
- Accessibility: tables have captions and column scopes, dialogs use the native `<dialog>`, statuses carry words as
  well as colour. No automated accessibility tool or screen reader was run; no WCAG conformance is claimed.
- The production code was reviewed in session against OWASP Top 10 and CWE Top 25 (one LOW finding fixed: extra
  discovery JQL with unbalanced parentheses could escape the project filter). semgrep and a cross-vendor audit were
  not run.
- Earlier `forge logs` (before this deployment) showed `authz.editor_group_unset` on the development site: the
  editor group is not configured there yet, so no one can edit until an administrator sets it.
