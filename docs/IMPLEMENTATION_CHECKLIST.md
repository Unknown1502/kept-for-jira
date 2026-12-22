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

## Master execution — tracker (2026-12-19)

This table is the current status and supersedes every earlier deployment, `forge lint` and live-verification status in this file.
Values: PASS · FAIL · BLOCKED · NOT IMPLEMENTED · NOT TESTED · NOT TESTABLE (the prerequisite does not exist on the site, for example a second page
of data; nothing the owner must supply) · PARTIAL (some columns PASS and others NOT TESTED).

- **Unit tests**: domain and application tests with in-memory fakes.
- **Integration tests**: through `handleApiRequest`, or a Forge SQL adapter on the SQLite harness, or a Jira adapter
  against a recorded-response gateway. Never a live Jira.
- **Development deployed**: Kept **2.13.0** in the Forge development environment, 2026-12-19 about 09:20Z (2.13.0 adds the J2 gap hold,
  ADR 0022; the manifest, scopes and SQL are those of 2.7.0, 2026-12-18T20:47:29Z; 2.8.0 to 2.12.0 changed only the JSM acceptance error
  diagnostics).
  Staging and production are unchanged (last deployed 2026-12-16T17:11:38Z). `forge install list`: installation
  `b2ef39be…`, development, the development Jira site, Up-to-date.
  **Update 2026-12-21:** development was redeployed as **2.20.0** (a temporary D5 diagnostic build 2.19.0 ran from 07:52Z to 07:58Z and was
  replaced); the deployed source tree is identical to the clean 2.18.0 described next (hash `6d3d8e5b…afcc`). Later the same day it was
  redeployed clean again after each temporary fault build (2.22.0 after 2.21.0, then **2.24.0** after 2.23.0); 2.24.0 is the current build, same hash.
  **Update 2026-12-20:** development now runs the clean working-tree build **2.18.0** (deployed 2026-12-20T07:51:53Z). It includes J3
  (ADR 0023; migrations v014 to v018, applied 2026-12-19T20:07:15Z) and the `ER_DUP_ENTRY` classifier fix; manifest, scopes and the
  package files are unchanged. Staging and production are still untouched. The per-feature columns below were last set on 2.13.0;
  the J3 record is in the J3 note under "Notes".
- **Live verified**: observed working on the development Jira site in a real browser (Playwright attached over CDP to a
  visible Chrome with its own profile), as **one account, a Commitment Editor**. Nothing is marked PASS without that
  evidence. Evidence is local only (not in Git): screenshots with money and emails masked, and a QA report.
- **Status**: PASS only when every column is PASS. BLOCKED when only live verification is outstanding and it needs
  something this session does not have; the prerequisite is named in the notes below.

Checks run (PowerShell, Node 26.15.0), last run after the 2.13.0 source change (J2 gap hold): `npm run verify` exit 0 (107 files, 1950
tests); `npm run test:coverage` exit 0 (all files: statements 94.31 %, branches 88.82 %, functions 94.94 %, lines 95.86 %; thresholds
unchanged); `npm run build:ui`, `forge lint` ("No issues found."), `npm run check:runtime` and `git diff --check` exit 0. No manifest,
scope, package, SQL or migration change (`git status` shows `manifest.yml`, `package.json`, `package-lock.json` unchanged).
Those numbers describe the 2.13.0 tree. The checks run on the J3 tree (2.18.0) are listed in the J3 note under "Notes".

| Feature                                                            | Source          | Unit tests | Integration tests | Development deployed | Live verified                                 | Status          |
| ------------------------------------------------------------------ | --------------- | ---------- | ----------------- | -------------------- | --------------------------------------------- | --------------- |
| Module-aware authorization (ADR 0020)                              | PASS            | PASS       | PASS              | PASS                 | PASS                                          | PASS            |
| Viewer vs Editor security, 14 cases (ARR omission, no bypass)      | PASS            | PASS       | PASS              | PASS                 | BLOCKED                                       | BLOCKED         |
| Editor group readiness in Settings                                 | PASS            | PASS       | PASS              | PASS                 | PASS                                          | PASS            |
| Discovery rules in Settings (ADR 0019)                             | PASS            | PASS       | PASS              | PASS                 | PASS                                          | PASS            |
| Discovery inbox, approve, duplicate and decide-after-approve guard | PASS            | PASS       | PASS              | PASS                 | PASS                                          | PASS            |
| Discovery reject, dismiss, reopen                                  | PASS            | PASS       | PASS              | PASS                 | NOT TESTED                                    | NOT TESTED      |
| Commitment create, edit, activate                                  | PASS            | PASS       | PASS              | PASS                 | PASS                                          | PASS            |
| Commitment waive and renegotiate (live: through the resolver)      | PASS            | PASS       | PASS              | PASS                 | PASS                                          | PASS            |
| Waive and renegotiate forms in the browser                         | PASS            | PASS       | —                 | PASS                 | NOT TESTED                                    | NOT TESTED      |
| Forecast, risk queue, re-evaluate                                  | PASS            | PASS       | PASS              | PASS                 | PASS                                          | PASS            |
| Jira issue picker: open, project list, search (read-only)          | PASS            | PASS       | PASS              | PASS                 | PASS                                          | PASS            |
| Jira linking: saving and removing a link                           | PASS            | PASS       | PASS              | PASS                 | NOT TESTED                                    | NOT TESTED      |
| Issue panel and slip simulation                                    | PASS            | PASS       | PASS              | PASS                 | PASS                                          | PASS            |
| JSM portal acceptance                                              | PASS            | PASS       | PASS              | PASS                 | PASS                                          | PASS            |
| Event pipeline and recompute                                       | PASS            | PASS       | PASS              | PASS                 | PASS                                          | PASS            |
| Daily sweep                                                        | PASS            | PASS       | PASS              | PASS                 | NOT TESTED                                    | NOT TESTED      |
| Audit trail                                                        | PASS            | PASS       | PASS              | PASS                 | PASS                                          | PASS            |
| Promise Protection Center (ADR 0016)                               | PASS            | PASS       | PASS              | PASS                 | PASS                                          | PASS            |
| Proof Pack and print (ADR 0017)                                    | PASS            | PASS       | PASS              | PASS                 | PASS                                          | PASS            |
| Proof Pack never shows ARR                                         | PASS            | PASS       | PASS              | PASS                 | PASS                                          | PASS            |
| Dependencies (ADR 0018)                                            | PASS            | PASS       | PASS              | PASS                 | PASS                                          | PASS            |
| Release impact, Editor preview                                     | PASS            | PASS       | PASS              | PASS                 | PASS                                          | PASS            |
| Release impact denial message for a Viewer (D5)                    | PASS            | PASS       | PASS              | PASS                 | BLOCKED                                       | BLOCKED         |
| Automation Center                                                  | PASS            | PASS       | PASS              | PASS                 | PASS                                          | PASS            |
| CSV import, template download, file upload review                  | PASS            | PASS       | PASS              | PASS                 | PASS                                          | PASS            |
| CSV export of the ledger, Editor                                   | PASS            | PASS       | PASS              | PASS                 | PASS                                          | PASS            |
| CSV export as a Viewer (no ARR, no owner ids)                      | PASS            | PASS       | PASS              | PASS                 | BLOCKED                                       | BLOCKED         |
| Keyboard shortcuts and help, except `[` `]`                        | PASS            | PASS       | NOT TESTED        | PASS                 | PASS                                          | PASS            |
| Paging shortcuts `[` and `]`                                       | PASS            | PASS       | NOT TESTED        | PASS                 | NOT TESTABLE                                  | NOT TESTABLE    |
| Dark theme, 15 pages (Jira theme tokens, no inversion)             | PASS            | PASS       | —                 | PASS                 | PASS                                          | PASS            |
| Accessibility (keyboard, focus, labels)                            | PASS            | NOT TESTED | NOT TESTED        | PASS                 | PASS (scripted audit, see UI regression note) | PARTIAL         |
| Ctrl+K command palette                                             | NOT IMPLEMENTED | —          | —                 | —                    | —                                             | NOT IMPLEMENTED |
| Event-driven discovery (issue-created trigger)                     | NOT IMPLEMENTED | —          | —                 | —                    | —                                             | NOT IMPLEMENTED |

### Defects found by live QA

| ID  | Defect                                                                                           | Root cause                                                                                          | Regression test                                                              | Local                                | Live (dev)                                                                                                                                                                                                                                                                  |
| --- | ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | A Jira edit of a parentless issue never completed (retried forever)                              | the event resolver read a response with no `fields` as FETCH_FAILED                                 | `tests/unit/infrastructure/jira/pipeline-adapters.test.ts`                   | PASS                                 | PASS                                                                                                                                                                                                                                                                        |
| D2  | Unknown next step said "can't read the linked work" when it had read it                          | the wording ignored the stored reason                                                               | `tests/unit/presentation/commitment-view.test.ts`                            | PASS                                 | PASS                                                                                                                                                                                                                                                                        |
| D3  | Drift and evidence cards stale after Re-evaluate                                                 | cards keyed by commitment id only; `reloadAll` reloaded the model only                              | `tests/unit/frontend/detail-view-model.test.ts` (`cardKey`, revision)        | PASS                                 | PASS                                                                                                                                                                                                                                                                        |
| D4  | Validation messages persisted after the field was corrected                                      | errors were cleared only on the next submit                                                         | `tests/unit/frontend/view-model.test.ts` (`clearFieldError`)                 | PASS                                 | PASS                                                                                                                                                                                                                                                                        |
| D5  | Release impact said only "Permission needed" to a Viewer                                         | the banner had no explanation                                                                       | `tests/unit/frontend/release-impact-view.test.ts`                            | PASS                                 | BLOCKED (needs a Viewer)                                                                                                                                                                                                                                                    |
| D6  | Raw Atlassian account ids shown in the UI and the CSV owner column                               | the UI printed ids; the export wrote the owner id for every role                                    | `detail-view-model.test.ts`, `ledger-export.test.ts`                         | PASS                                 | UI PASS; Viewer CSV BLOCKED (Editor header verified)                                                                                                                                                                                                                        |
| D8  | Form called the Proof-Pack-visible description "Notes"                                           | label                                                                                               | `tests/unit/frontend/view-model.test.ts`                                     | PASS                                 | PASS                                                                                                                                                                                                                                                                        |
| D9  | Editing ARR, title, customer or grace failed with a generic error                                | the form asked for a reason only for a date change; the domain rule is wider                        | `commitment.rules.test.ts`, `view-model.test.ts`                             | PASS                                 | PASS                                                                                                                                                                                                                                                                        |
| D10 | Notification comments used K-xxxxxxxx and were public on JSM requests                            | the reference ignored the commitment reference; no internal comment flag                            | `notifications.test.ts`, `forge-jira-gateway.test.ts`                        | PASS                                 | PASS (comment shows C-###, internal property present)                                                                                                                                                                                                                       |
| N1  | A change to Unknown posted a Jira comment (ADR 0021)                                             | `notificationKind` mapped any change to UNKNOWN to UNVERIFIED                                       | `notification-policy.test.ts`, `notifications.test.ts`                       | PASS                                 | PASS (Forge logs: `notification: NOT_NEEDED`)                                                                                                                                                                                                                               |
| T1  | Dark theme: muted text on the selected row was 4.47:1 (needs 4.5)                                | the selected-row tint `--sel-bg`                                                                    | `tests/unit/frontend/theme-contrast.test.ts`                                 | PASS                                 | PASS (no failures on the ledger, inspector or help)                                                                                                                                                                                                                         |
| T2  | Light theme: muted text on the secondary surface was 4.29:1                                      | the muted ink `--ink-3` on `--surface-2`                                                            | `tests/unit/frontend/theme-contrast.test.ts`                                 | PASS                                 | PASS (0 failures on 14 of 15 pages; see notes)                                                                                                                                                                                                                              |
| J1  | A failed JSM acceptance request logged only `GATEWAY_ERROR`                                      | the gateway threw bare errors; the log carried no step, status or reason                            | `jsm-acceptance.test.ts`, `acceptance-setup.test.ts`                         | PASS                                 | PASS (log: step CREATE, 401, CONTACT_NOT_CUSTOMER)                                                                                                                                                                                                                          |
| J2  | A gap report is followed within seconds by a new acceptance request for the same delivery        | `GAP_REPORTED` restarts the cycle and the re-evaluation sees the linked issue still Done (ADR 0015) | `gap-hold.test.ts` (application, domain, presentation), `acceptance.test.ts` | PASS (ADR 0022)                      | PASS on 2.13.0 (C-112: gap 09:29:25Z, no new request; redelivery 09:33:30Z, one request KEPTJSMQA-8 `-C2`; C-113: Editor release, one request KEPTJSMQA-10)                                                                                                                 |
| J3  | Parallel first acceptance requests for one commitment can each call JSM (found while testing J2) | `createIfAbsent` returns the same `PENDING_REQUEST` row to every worker; no claim state or lease    | `acceptance-claim.test.ts`, `acceptance-marker-collision.test.ts`            | PASS (ADR 0023; all 2195 tests pass) | COMPLETE on the development site (2026-12-21): every row of the ADR 0023 live table (L0 to L5) PASS, each as one observed run; the ADR L4 `LINK`, REFUSED resolution and retry ran live on 2026-12-21. Staging and production not deployed; Viewer QA BLOCKED (see J3 note) |

Notes:

- **Blockers that need the owner.** (1) A genuine second login: a Jira user with product access and KEPTQA access who is **not**
  in `kept-commitment-editors`. The editor group has four members and only the QA account can browse KEPTQA; the other
  visible users are demo accounts, not logins. Without that login the Viewer cases, D5 and the Viewer CSV cannot be verified
  live. (2) JSM portal customer panel: **live PASS on 2026-12-19, Kept 2.12.0, with a genuine portal-only customer** (site account type `customer`,
  no group, no product role, no licence). The customer was created by the portal's own sign-up and set the password from the portal's
  "Check your email to set your password" mail. Observed live in a visible Chrome (port 9336) signed in as that customer:
  - It sees only its own requests (own list: KEPTJSMQA-3, -4, -6); another customer's request returned HTTP 403.
  - The Kept panel loads (no `INVOCATION_FORBIDDEN`). No manifest, scope, console or distribution change was made.
  - 21 of 21 internal functions return FORBIDDEN from the portal module (the Forge log shows `api.module_denied`). `getPortalAcceptance`
    returns only `vendor, promise, contractDate, deliveredOn, decision, decidedAt, gapNote, canDecide` (no ARR, owner, Jira key or email).
    A spoofed request key or commitment id in the payload still returns the caller's own commitment. The QA commitments carry no ARR, so
    "ARR excluded" is shown by the whitelisted response shape, not by a masked value.
  - Accept (C-107, KEPTQA-5, request KEPTJSMQA-3): Jira Done at 08:30:49Z did not accept; Kept raised one request and C-107 stayed
    "Delivered, pending acceptance" until the customer pressed Confirm delivery (08:32:51Z), then FULFILLED with one `CUSTOMER_CONFIRMED`
    event by the customer. A repeated confirm added no event; a Gap report after Accept returned CONFLICT and changed nothing.
  - Gap reported (C-108, KEPTQA-6, request KEPTJSMQA-4): a note shorter than 10 characters is refused in the form (button disabled) and by the
    resolver (`VALIDATION_FAILED`); a valid note is stored; one `GAP_REPORTED` event; Accept after the gap and a second gap note return CONFLICT.
  - Duplicate prevention: four re-evaluations of C-107 and C-108 created no request; the markers on the desk are unique per delivery cycle.
  - Internal comments (D10): Kept's WORSENED comment on a service-desk request (C-111, KEPTJSMQA-6) is `public: false` with
    `sd.public.comment` internal; the customer's portal API returned 0 comments and the portal page showed none of its text.
    **Finding J2 (found on 2.12.0, fixed by ADR 0022, live PASS on 2.13.0 below):** after the customer reports a gap, Kept restarts the delivery cycle and, because the linked
    issue is still Done, raises a new acceptance request about 2 seconds later (KEPTJSMQA-5, marker `-C2`). The owner is not messaged (ADR 0015) and
    a second Confirm would make the commitment FULFILLED although the gap was never resolved. Options: keep the commitment open until the delivery
    signal changes (issue reopened and done again), or notify the owner and wait for them. The owner chose the hold; it is built and verified
    live (next two items).
  - **J2 gap hold, live PASS (2026-12-19, Kept 2.13.0, dev only, real dev workflow, genuine portal-only customer).** New QA data only:
    C-112 (KEPTQA-7) and C-113 (KEPTQA-8); C-105, C-106, C-107, C-108 and every earlier request were not touched. The dev workflow
    stamps `resolutiondate` on Done and clears it on reopen, so redelivery by evidence works here.
    - C-112: Done 09:27:51Z, one request KEPTJSMQA-7 (`-C1`) in about 4 s. The customer reported a gap at 09:29:25Z (portal button). After
      that: ACTIVE at cycle 2, no new request, "Gap reported" on the ledger chip and detail page with the note and the "Mark ready" action
      for the Editor. Two forced re-evaluations and a Jira edit of the still-Done issue (`updated` changed, resolution did not) created
      nothing. Reopen (resolution cleared) created nothing. Done again at 09:33:28Z gave `GAP_HOLD_RELEASED` (actor system:kept) and exactly
      one request KEPTJSMQA-8 (`-C2`). Confirm on the old request returned CONFLICT "This request is no longer current" and the old
      request shows no buttons; Confirm on the new request gave FULFILLED. The audit history keeps the gap report.
    - C-113: after a gap, the Editor used "Mark ready for re-acceptance" with a reason: `GAP_HOLD_RELEASED` with the editor as actor, then
      exactly one request KEPTJSMQA-10 (`-C2`) because Jira still showed Done. The Forge log shows only info lines for both recomputes
      (`queue:gap_reported`, `queue:gap_hold_released`).
    - Not verified live: a Viewer's view (no Viewer login exists), the short-reason message of the dialog (the unit tests cover it), the
      Promise Protection HIGH action and the Proof Pack of a held commitment (unit tests only), and J3 (parallel first requests, unchanged at that time; J3 was built and partly verified afterwards, see the J3 note below).
      **Why earlier logins failed (setup rule):** a customer added by an admin through Customers > Add customers gets a site account with no portal
      password; the portal rejects every password and offers no reset, and the Atlassian ID password does not apply. The customer must sign up through
      the portal itself (an address not yet added), which sends a "set your password" mail through Jira outgoing mail. The dev site's Outgoing Mail
      was disabled by `provision-fy26-5-bot` (15 Dec 2026), so no such mail was delivered until the owner approved enabling it for 64 seconds
      (08:27:16Z to 08:28:20Z); it is DISABLED again. A licensed Jira user without a JSM licence (the earlier QA account) is `unlicensed` for JSM and the
      platform refuses the panel (`INVOCATION_FORBIDDEN`), as expected with `unlicensedAccess: [customer]` only.
      The marker lookup (`searchTerm`) is still NOT verified live (the request list returned no hit); the stored acceptance row is the guard.
      Viewer cases remain BLOCKED (needs a genuine non-editor login).
- **J3 acceptance claim fence (ADR 0023): live verification record, development only, 2026-12-19 to 2026-12-21. Status: COMPLETE on the
  development site (every row of the ADR 0023 live table passed, 2026-12-21).** Update 2026-12-21: L5 passes 8 of 8 assertions (the arm-record row was read directly, see "D5, A7 and the restore" below), the D5 index-lag probes ran and passed, and the ADR's L3 SQL-failure crash point (`AFTER_SEND_RECORD_FAILS`, ADR row R4) ran live once and passed (see "ADR L3 SQL-failure point" below). The ADR's live row L4 (Editor `LINK`, REFUSED resolution and retry) then ran live the same day and passed (see "ADR L4 `LINK` and REFUSED resolution and retry" below). That closed the last gate of the ADR 0023 live table, so J3 is marked COMPLETE on the development site. ADR 0023's status line and its row N9 were corrected in the documentation commit (see "Limits and open items"). Everything below ran on the Forge
  development installation and the development Jira site only, each scenario on the owner's explicit approval, with Jira Outgoing Mail
  verified DISABLED beforehand (last checked DISABLED at 2026-12-21T10:14Z). Nothing was deployed to staging or production, and no
  manifest, scope or package change was made. The migrations v014 to v018 were applied by the daily trigger at 2026-12-19T20:07:15Z
  (the five events are 20:07:04Z to 20:07:15Z in the Developer Console; see below).
  - **Scenario labels.** L0 to L4 are the labels of the live scenarios as they were run (L2 on the clean 2.14.0 build; L0, L1, L3, L4 and
    the first MARKER_COLLISION attempt on 2026-12-19 between 20:56Z and 21:35Z, on the temporary fault build 2.15.0 with the clean 2.16.0
    redeployed at 21:30:52Z). They are not the row numbers of the ADR 0023 live table, where L0 is the app-identity lookup diagnostic, L1
    the D5 index-lag experiment and L5 the check after cleanup. The results listed under "Results" claim neither the ADR L0 diagnostic nor D5; those ran separately on 2026-12-21 and are recorded under "D5, A7 and the restore".
  - **Results.**
    - **L0 PASS**, hook BEFORE_FENCE: C-115 / KEPTQA-10. The request KEPTJSMQA-12 appeared only after the lease expired; log `claim_expired`.
    - **L1 PASS**, hook AFTER_FENCE_BEFORE_SEND: C-116 / KEPTQA-11. No request was created; the row went to unknown
      (`ACCEPTANCE_OUTCOME_UNKNOWN`, `LEASE_EXPIRED`); the marker lookup found 0; no automatic retry.
    - **L2 PASS**, concurrency: C-114 / KEPTQA-9. Baseline 10 requests (KEPTJSMQA-1 to -10, 2026-12-19T20:42:21Z). The issue was moved to
      Done and 5 `reevaluateCommitment` calls ran in parallel as an Editor while the Jira event was being processed. Result: exactly one
      request, KEPTJSMQA-11 (created about 20:44:00Z; C-114's first acceptance event 20:44:01.174Z). The owner disabled Outgoing Mail by hand
      before this run.
    - **L3 PASS**, hook AFTER_SEND_BEFORE_RECORD: C-117 / KEPTQA-12. The created request KEPTJSMQA-13 was adopted by the marker lookup;
      no second POST. This also shows that the app identity's JQL lookup sees app-raised requests.
    - **L4 PASS**, Editor recovery: four safeguards refused as designed; two parallel RAISE_NEW calls gave one RAISED_NEW and one
      CONFLICT; the new request is KEPTJSMQA-14 (C-116, attempt 2).
    - **MARKER_COLLISION PASS** (re-run 2026-12-20). The first attempt on 2026-12-19 (C-118 / KEPTQA-13, armed 21:22:39Z, taken 21:22:48Z,
      invocation `d4da1ace…`) FAILED: `classifySqlError` did not recognise Forge's `ER_DUP_ENTRY`, which sits in `error.context.debug`.
      It was fixed locally test-first (`sql-errors.test.ts`, `acceptance-marker-collision.test.ts`) and re-run live on the temporary
      artifact `fault-build-marker-v2` (deployed as 2.17.0, 07:25:37Z to 07:27:10Z; full tree SHA-256 `242e58a9…e509`, deploy-relevant
      `dfc5780a…f0c8`) on a new QA commitment, C-119 / KEPTQA-14, whose customer has no mapped contact. Armed 07:31:39.883Z, one activation
      07:31:48.674Z. The single forced invocation is `3f853787-2dc5-4f81-ab8e-8d80169fe9cf`:
      - 07:31:49.712Z `qa_fault.taken`; 07:31:49.762Z `qa_marker_diag.db_error`: `ForgeSQLAPIError`, API code `SQL_EXECUTION_ERROR`,
        driver code `ER_DUP_ENTRY`, errno **1062**, identified constraint **`uq_acceptance_marker`**, classified DUPLICATE.
      - 07:31:49.763Z `claim_result`: outcome **`MARKER_TAKEN`** (no thrown error, no fallback lookup needed).
      - 07:31:49.848Z `redraw`: the fresh marker was persisted (`persistedMatchesFreshMarker` true, differs from the forced one, exactly
        one holder).
      - 07:31:49.883Z `acceptance.request_failed` `NOT_CONFIGURED_CUSTOMER_CONTACT`, phase `PRE_DISPATCH`, with the audit event
        `ACCEPTANCE_REQUEST_FAILED`: the preflight stopped the send, as intended for an unmapped customer.
      - **Zero JSM POSTs**: KEPTJSMQA stayed at 14 at every check; no dispatch or JSM-create log line. One platform retry followed at
        07:32:24Z (invocation `17b04728-a204-49bf-8cb0-b166afae812d`) with the same pre-dispatch failure and no POST.
      - C-119 was waived at 07:33:07.678Z through the existing `waiveCommitment` resolver (one-run guarded script) to stop its retries; no
        C-119 log line or audit event followed (checked through about 07:50Z). The 16 historical rows, C-114 included, were identical in
        the ledger snapshots taken before and after; only C-118 changed, by its own retries.
    - **L5 (after cleanup), 2026-12-20 08:46Z to 08:52Z, read-only: 7 assertions PASS, 1 NOT VERIFIED directly. L5 is not closed.**
      Spec: ADR 0023 live table L5 and the D4 "Removal" step. PASS: the installation is Up-to-date (`b2ef39be…`); development was last
      deployed 2026-12-20T07:51:53.659Z (the clean 2.18.0) and the deploy-relevant tree hash recomputed today equals the one recorded at
      that deploy (`6d3d8e5b…afcc`); `armQaFault`, `qaProbeCreate`, `qaProbePoll`, `qaFaultStatus` and `qaRows` each answer "Resolver has
      no definition" (Forge invocations `7fae47cd-8e15-443b-b9f5-c59116e5fb13`, `a5fa639c-c807-40ee-9983-bf071ce58d2a`,
      `41f722ee-a012-4040-8dc3-6d1939e2fe52`, `923ab37b-a816-42ff-b499-71b888d78bf2`, `6b5a95c8-c5be-43c0-b908-8a0a93d7508b`, 08:47:54Z to
      08:47:58Z); 10 of 10 read-only product resolvers answer (successful calls write no log line, so they have no invocation ids); 0
      `qa_fault` or `qa_marker_diag` events in the logs since the deploy, 0 hits for the fault-build identifiers in `src/` and `static/`,
      and the tripwire test passes (3 of 3). On 2026-12-20 NOT VERIFIED directly (assertion A7 of the L5 evidence file): "the arm record is gone". The record is a row in the `settings` table;
      the clean build has no code that can read it, and a read-only diagnostic build would need a deploy, which was not approved. Indirect
      evidence: 5 `qa_fault.armed` and 5 `qa_fault.taken` in the logs, matching one to one by point and commitment, and the hook logs
      `taken` only after its DELETE affected a row; the last arm expired 2026-12-20T07:46:39Z. **Superseded 2026-12-21: A7 is now verified
      directly, see "D5, A7 and the restore" below.**
      The version label 2.18.0 comes from the deploy log (the CLI shows only the deploy time), and the deployed bundle was not downloaded
      or inspected.
  - **D5, A7 and the restore (2026-12-21, development only, Jira Outgoing Mail DISABLED at every check, never toggled).** Evidence:
    `kept-qa\evidence\j3-final\` (`J3-FINAL-RESULT.txt`, `A7-RESULT.txt`, `SHA256SUMS.txt`).
    - **D5 index-lag experiment (ADR 0023 live L1, and the app-identity part of L0): PASS.** A temporary Editor-only diagnostic
      (`qa-probes.ts`, kept outside the repository, never committed) was deployed to development only as **2.19.0** (07:51:46Z to 07:52:54Z; deploy-relevant tree SHA-256
      `30142a4d…0d2b`, 192 files; it differs from the clean tree only by that new file and a 2-line registration in `resolver.ts`; manifest and
      `static/` byte-identical; no scope change; `forge lint` clean). Preconditions were checked immediately before the first probe
      (07:53:27Z): Outgoing Mail DISABLED, reporter = the QA alias customer's mapped QA portal contact, development installation. Ten
      probe requests `KEPTJSMQA-15` to `KEPTJSMQA-24` (summary `KEPT QA index-lag probe (test only) [KEPT-PROBE-<12 hex>-C1]`, 20 s apart,
      all HTTP 201, exactly 10 POSTs, 10 distinct markers; reporter, creator (the Forge app) and project were read back for each). The
      app identity's JQL found **10 of 10 on the first poll**; lag (server time) min 1155 ms, median 1233 ms, p95 = max 1360 ms (n = 10,
      nearest rank), 0 missed within 300 s. The old `searchTerm` lookup run as the app returned HTTP 200 with 0 values for 10 of 10, 1 to 3 s after
      the app's JQL had already seen them: it is blind to app-raised requests (measured once, not re-tested later). Acceptance counters
      (8, 2, 3, 2, 0, 0) and the C-112 audit count (13) were identical before and after; KEPTJSMQA went 14 to 24, KEPTQA stayed at 14.
      Limits: the 2 s and 10 s poll cadence was never exercised because every probe was visible on the first poll, so lag is only bounded by
      first-poll latency; n = 10, one site, one time of day, low load. The 5-minute throttle and 15-minute wait constants were not
      changed. Not checked: portal visibility of a probe to a customer session; the mailbox itself (no email rests on Outgoing Mail being
      DISABLED). Retry, claim and audit behaviour do not apply to probes (they bypass the acceptance table). The 10 probe requests are
      kept (ADR D5); the settings row `_qa_probe_batch` (markers, keys, timestamps; no personal data) remains and is inert in the clean build.
    - **A7 (the arm record is gone): PASS, verified directly.** Read through the Atlassian Developer Console (SQL, Manage, Schema
      details, Schema viewer, table `settings`, "Table data" tab, Environment filter Development; read-only, Download not used; no
      resolver, build or deploy added). An explicit `ORDER BY setting_key ASC` (applied twice) lists `_qa_probe_batch` first; `_qa_fault`
      shares the prefix `_qa_` and sorts before it under any collation, so it is absent. A sort by `updated_at` changed the order (the
      control). The view includes the D5 write of 2026-12-21T07:57:08Z, newer than the last arm. Limits: the viewer shows 10 rows and
      hides TEXT columns, so the conclusion is the sorted key check, not a row count.
    - **Migrations v014 to v018: now evidenced directly (was runner evidence only).** The console's Schema details for the development
      installation lists 18 successful migration events (identifiers 1 to 8, 30001 to 30006, 60001 to 60004): 13 on 2026-12-17 and 5 on
      2026-12-19T20:07:04Z to 20:07:15Z. The live `acceptance` table has `claim_token` CHAR(36), `claim_expires_at` DATETIME(3),
      `attempt_count` INT NOT NULL DEFAULT 0 and `request_marker` CHAR(12) with Key UNI (the unique index of v018). The console shows
      identifiers, not names, so the mapping of the five events to v014 to v018 rests on count, timestamp and this schema.
    - **Clean restore: deployed to development only as 2.20.0** (07:57:37Z to 07:58:42Z; deployed 07:58:37.992Z) from the unchanged repository
      tree; deploy-relevant SHA-256 `6d3d8e5b…afcc`, 191 files, identical to the clean 2.18.0; `forge lint` clean; installation Up-to-date;
      the console also shows "2.20.0 (latest)". Staging and production unchanged (2026-12-16T17:11:38Z). After the restore `armQaFault`, `qaProbeCreate`,
      `qaProbePoll`, `qaFaultStatus` and `qaRows` each answer "Resolver has no definition"; 10 of 10 read-only product resolvers answer; the
      Forge log window after the restore holds only those 5 probes. Source scan of `src/`, `static/`, `manifest.yml`, `package.json`: 0 hits
      for the temporary identifiers; tripwire test 3 of 3. `npm run verify`: exit 0 (118 files, 2195 tests passed, 0 failed, 0 skipped);
      `npm run test:coverage`: exit 0.
  - **ADR L3 SQL-failure point (`AFTER_SEND_RECORD_FAILS`, ADR row R4): PASS, one live run (2026-12-21, development only, Jira Outgoing
    Mail DISABLED at every check, never toggled).** Evidence: `kept-qa\evidence\j3-final\` (`L3-RESULT.txt`,
    `l3-sql-failure-equivalence.txt`, `SHA256SUMS.txt`).
    - **Why a new run was needed.** The earlier `AFTER_SEND_BEFORE_RECORD` run (C-117, KEPTJSMQA-13) is ADR row R5: the hook hung until the
      platform killed the invocation ("Function timed out. Limit of 25.00 seconds"), so no SQL error was raised, the owner did not stay
      alive and the application's `catch` path never ran (no `acceptance.record_failed` line). R4 (the result `UPDATE` fails, the owner
      stays alive) had no live evidence.
    - **Temporary artifact (kept outside the repository, never committed).** Deployed to development only as **2.21.0** (CLI 08:54:31Z to
      08:55:37Z; Console deployments row 08:54:59Z): deploy-relevant tree SHA-256 `4623f4be…faaa`, 192 files. It differs from the clean tree
      (`6d3d8e5b…afcc`, 191 files, HEAD `631df53`) only by the new `src/functions/qa-record-fail.ts` and a few lines in `deps.ts` and
      `resolver.ts`; `manifest.yml`, `package.json`, `package-lock.json` and `static/` byte-identical, no scope change, `forge lint` clean.
      Before the deploy: 19 new tests green, 15 of 15 mutants killed, `tsc` and `eslint` clean on the touched files. The hook replaces only
      `recordCreated` with a thrown `PersistenceError` (a simulated SQL error, not a real Forge SQL failure), is one-shot, development-only,
      and bound to one new QA commitment. The Forge deployment id is not shown by the CLI or the console list, so the deploy is identified
      by version, time and hash.
    - **The run.** One new QA commitment, **C-120 / KEPTQA-15**, armed 08:57:31Z, one activation 08:57:45Z. Log sequence (UTC):
      `qa_fault.taken` 08:57:48.700, `qa_fault.record_failed_injected` (requestKey `KEPTJSMQA-25`) .701, `acceptance.record_failed`
      phase `POST_DISPATCH` .702, `worker.commitment_failed` `DEPENDENCY_FAILED` .703. The audit event `ACCEPTANCE_REQUESTED` (method CREATED, marker
      `5359DF3CCD2D`) was written first (audit-first), then the result `UPDATE` was made to fail. The row stayed `REQUEST_DISPATCHED`
      ("Being raised" 1). A platform redelivery at 08:58:23Z inside the lease sent nothing. No further redelivery arrived after the lease
      (about 09:03:17Z), so one Editor `reevaluateCommitment` at 09:05:03Z was the recovery trigger: `ACCEPTANCE_OUTCOME_UNKNOWN`
      (`LEASE_EXPIRED`) 09:05:04.9Z, then the row became `REQUESTED` with the same key (read directly in the Developer Console Table data:
      `state` REQUESTED, `jsm_request_key` KEPTJSMQA-25, `attempt_count` 1, claim columns NULL, `updated_at` 09:05:05Z). KEPTJSMQA went 24 to
      25 (one POST); the marker returns one issue; the audit trail holds one `ACCEPTANCE_REQUESTED`, no duplicate; counters moved Waiting 8
      to 9 and Being raised 1 to 0; the 18 earlier commitments were identical in the before and after ledger snapshots.
    - **Restore.** Clean repository deployed to development only as **2.22.0** (CLI 09:06:43Z to 09:07:54Z; console row 09:07:16Z; console
      schema page "2.22.0 (latest)"), same hash `6d3d8e5b…afcc`. `armQaFault` and the four other temporary functions answer "Resolver has no
      definition"; 10 of 10 read-only product resolvers answer; 0 `qa_fault` log events after the restore; 0 source hits for the temporary
      identifiers; tripwire 3 of 3; `_qa_fault` absent from `settings` (sorted key view); Outgoing Mail DISABLED at 09:08Z and 09:17Z.
      `npm run verify` exit 0 (118 files, 2195 tests); `npm run test:coverage` exit 0. Staging and production untouched.
    - **Limits.** One run. The recovery was triggered by an Editor re-evaluation (no platform redelivery arrived after the lease); the
      daily sweep or a later redelivery would take the same path but that was not observed. Adoption has no dedicated log line: it is shown
      by the `UNKNOWN` audit event, the row and Jira, and the lookup is inferred to be the reconcile's marker JQL as the app identity
      (the key reached the row although the original `UPDATE` never ran). The platform wrapper `TypeError` (see below) appeared once more
      after the injected failure. The single `ACCEPTANCE_REQUESTED` event here says method CREATED because it was written before the
      failure (audit-first) and no second event was added at adoption, whereas the R5 run (C-117) records `ADOPTED_BY_LOOKUP`.
  - **ADR L4 `LINK` and REFUSED resolution and retry: PASS, one live run each (2026-12-21, development only, Jira Outgoing Mail DISABLED at
    every check, never toggled).** Evidence: `kept-qa\evidence\j3-final\` (`L4-PLAN.txt`, written before the run, `L4-RESULT.txt`,
    `SHA256SUMS.txt`). Both paths used new QA commitments and QA customers only (C-121 / KEPTQA-16 and C-122 / KEPTQA-17). The ledger
    snapshots before and after differ only by those two commitments (19 before, 21 after); C-114, C-116 and C-118 are identical.
    - **REFUSED resolution and retry (clean build 2.22.0, no deploy, no fault hook).** The preflight only checks that the JSM settings are
      present and well formed, so JSM decides. The admin gave C-121's customer a format-valid, non-existent contact (a fabricated id, not a
      real person). One activation (09:38:06.8Z): JSM answered HTTP 400. Log `acceptance.dispatch_refused`; audit `ACCEPTANCE_REQUEST_FAILED`
      (`HTTP_400`, `POST_DISPATCH`, marker `7CE77D8765B2`) at 09:38:09.620Z; the product showed the refusal and the retry action; "Needs an
      Editor" went 0 to 1; KEPTJSMQA stayed at 25 and the marker matched no request. Nothing was sent again in the next 6 minutes (one refusal
      log line, audit unchanged). On that row the Editor functions refused as designed: `LINK` and `RAISE_NEW` (CONFLICT "not waiting for a
      decision"), and a retry with a short or missing reason (VALIDATION_FAILED). The admin then mapped the known-valid QA contact and the
      Editor's `retryRefusedAcceptance` (09:45:17.5Z) wrote `ACCEPTANCE_RECONCILED` (`RETRY`, code `HTTP_400`); one normal claim then created
      **KEPTJSMQA-26** (`ACCEPTANCE_REQUESTED`, attempt 2, new marker `990FF6D07E29`, 09:45:23.283Z). KEPTJSMQA went 25 to 26, "Needs an
      Editor" back to 0.
    - **Editor `LINK` (every Editor action on the clean build 2.24.0; a temporary build only to prepare the row).** On the clean build a
      row can be `UNKNOWN` with an existing request only after a send followed by a crash or a failed record, so the ADR's own D4 hook
      `AFTER_SEND_RECORD_FAILS` (the L3 artifact, deploy-relevant SHA-256 `4623f4be…faaa`, 192 files, re-verified before the deploy; it differs
      from the clean tree only by `qa-record-fail.ts`, `deps.ts` and `resolver.ts`) was deployed to development only as **2.23.0** (CLI
      09:48:03Z to 09:49:12Z) and the clean tree as **2.24.0** (CLI 09:50:30Z to 09:51:39Z, hash `6d3d8e5b…afcc`), so the temporary build
      lived about 2.5 minutes. C-122: armed 09:49:41.7Z, one activation 09:49:49.9Z, one POST created **KEPTJSMQA-27** (marker
      `BE20E3C4D72A`, 09:49:53.7Z); the injected record failure left the row `REQUEST_DISPATCHED` (audit-first `ACCEPTANCE_REQUESTED`,
      method CREATED, 09:49:54.297Z). To keep the automatic lookup from adopting the request (as it did for C-117), the admin remapped that QA
      customer's contact to a different fabricated id just after the POST, so the lookup's reporter check fails. After the lease, one
      Editor re-evaluation (09:56:26Z) wrote `ACCEPTANCE_OUTCOME_UNKNOWN` (`LEASE_EXPIRED`, 09:56:28.175Z) and the row stayed unknown ("Needs an
      Editor" 0 to 1; the product's next step asks for a search of the marker and a link). Eleven refusals on the unknown row, each as designed with no
      state change: `LINK` with the wrong mapped contact, a malformed key, a short reason, a key that does not exist, and the keys of other
      rows' requests (KEPTJSMQA-26 and -25); `RAISE_NEW` with a short reason, with the acknowledgement as the string "true" and missing,
      after 1 min 40 s ("wait at least 15 minutes"), and after 15 min 28 s ("A request that carries this marker exists. Link it instead of
      raising a new one.", no create). With the valid contact restored, the Editor's `LINK` of KEPTJSMQA-27 (10:13:15.0Z) answered `LINKED`,
      the audit holds `ACCEPTANCE_RECONCILED` (`LINK`) at 10:13:17.383Z, the commitment shows "Awaiting response" ("Needs an Editor" back
      to 0), and KEPTJSMQA stayed at 27 (no further POST).
    - **Module isolation, live (read-only, bogus id).** The portal module and the Jira issue panel got FORBIDDEN for `resolveUnknownAcceptance`
      (`LINK`, `RAISE_NEW`) and `retryRefusedAcceptance`; the Global page reached the handler (NOT_FOUND).
    - **Restore and checks.** Clean 2.24.0 is live: the five temporary functions answer "Resolver has no definition", 10 of 10 read-only
      product resolvers answer, 0 `qa_fault` log events after the restore, source scan 0 hits, tripwire test 3 of 3, `_qa_fault` absent
      from `settings` (Developer Console, sorted key view), installation Up-to-date, Outgoing Mail DISABLED at 10:14Z. `npm run verify`
      exit 0 (118 files, 2195 tests); `npm run test:coverage` exit 0. Staging and production untouched.
    - **Limits.** One run of each path. The `LINK` row was prepared with the ADR's D4 hook and an admin contact remap, which is
      instrumentation and not a product path; the Editor actions and every refusal ran on the clean build. The audit trail shows method
      CREATED for KEPTJSMQA-27 (the hook run wrote the audit-first event and the recorder's event id is deterministic per attempt, so no
      second event was added), so the method `CREATED` does not by itself prove the `LINK`; the `LINK` is evidenced by the `ACCEPTANCE_RECONCILED`
      event, the state transition and the unchanged count. The two new acceptance rows (C-121 and C-122) were not read directly from the database (the Console table viewer shows 10 rows in ascending order only and the new
      rows rank beyond them, also by state and by commitment id); their state comes from the product's state view, the audit trail and the
      counters. A genuine Viewer on the Global page was not tested (Viewer login BLOCKED). The two new QA customers stay mapped to the
      known-valid QA contact. The platform wrapper `TypeError` appeared once more after the injected failure.
  - **Clean build restored and verified (2026-12-20).** The working tree was rebuilt (`npm run build:ui`) and deployed as **2.18.0** (07:50:46Z to
    07:51:57Z; deployed 07:51:53Z); deploy-relevant tree SHA-256 `6d3d8e5b…afcc`. It is the working tree including the classifier fix.
    `forge lint` at deploy: "No issues found." Staging and production unchanged; installation Up-to-date.
    `npm run verify` after the restore: exit 0, 118 files, 2195 tests (includes the tripwire
    `tests/security/no-temporary-qa-fault-code.test.ts`).
  - **Temporary fault hooks removed, absence verified (2026-12-20 about 07:52Z).** `armQaFault`, `qaProbeCreate`, `qaProbePoll`,
    `qaFaultStatus` and `qaRows` answer "Resolver has no definition"; `listCommitments` and `getAutomationStatus` still answer ok. No
    `qa_fault.*` or `qa_marker_diag.*` log event appears after the clean deploy.
  - **Evidence** (local only, not in Git, under `kept-qa\evidence\mc2\`; `kept-qa` is the owner's local QA harness folder, kept outside the repository): `forge-logs-since-0730Z.txt` and
    `forge-logs-since-0730Z-final.txt` (Forge logs of the arm, the forced invocation and its retry; the second file runs to 07:41Z and also
    shows a later retry of C-118), `status-after-forced.txt` (C-119 audit trail and counters after the forced run),
    `status-after-waive-0750.txt` (after the waiver), `deploy-temp-2.17.0.log`, `deploy-clean-2.18.0.log`, `forge-logs-since-0752Z-clean.txt` (logs after the clean deploy, including the
    absence probes). Also local, in `kept-qa\`: `f1-state.json` (C-115 to C-119 and their KEPTQA keys), `z32-state.json` and
    `z34-baseline.json` (the L2 run and its baseline), `mc2-ledger-pre2.json` and `mc2-ledger-post2.json` (whole-ledger snapshots around
    the re-run) and `mc2-preflight-*.json`. The original Forge log extract of the 2026-12-19 fault-build phase (L0, L1, L3, L4 and the first
    MARKER_COLLISION attempt) is preserved at `evidence\mc2\forge-logs-fault-phase-original-capture.txt`, and its provenance is in the
    accompanying `.PROVENANCE.txt` file. The SHA-256 of the original and of the copy match (`b826c524…f99c93`). Some assertions (the L1
    unknown state, the L3 adoption, the L4 safeguards and recovery outcomes) are supported by separate audit, ledger and Jira evidence, not
    by this log extract alone. The exact CLI start time and command line were not preserved, so they are not claimed as verified. The L5 evidence is under
    `kept-qa\evidence\l5\` (`L5-RESULT.txt` with the per-assertion results and the SHA-256 of each file, the two Forge log
    captures, the live-check JSON and the Forge environment and installation listings).
  - **Limits and open items (not dropped).**
    - L2 demonstrated one request in one observed concurrency run. It does not prove exactly-once delivery in general. The race was also
      never reproduced live before the fix (2.13.0), so L2 is not a before-and-after comparison; and the success path logs no claim line,
      so which worker won is inferred.
    - v018 (`uq_acceptance_marker`) enforcement was observed functionally, through MARKER_COLLISION, and (2026-12-21) the unique key on
      `request_marker` is now also visible in the Developer Console schema viewer. The console shows migration identifiers, not names.
    - D5 index-lag probes: RUN and PASS on 2026-12-21 (see "D5, A7 and the restore"). L5 is closed (8 of 8 assertions).
    - **ADR L3 SQL-failure crash point: CLOSED 2026-12-21** (see "ADR L3 SQL-failure point" above). The ADR was inconsistent about it (row
      N9 said "live with the D4 hook at three points"; D4 and L3 name four: `BEFORE_FENCE`, `AFTER_FENCE_BEFORE_SEND`,
      `AFTER_SEND_BEFORE_RECORD` and `AFTER_SEND_RECORD_FAILS`). Row N9 was corrected to "four points" in the documentation commit
      `docs: mark J3 development verification complete`; no ADR requirement, decision or test semantics changed.
    - **ADR live row L4: CLOSED 2026-12-21** (see "ADR L4 `LINK` and REFUSED resolution and retry" above). ADR 0023 says J3 "is not complete
      until the live development verification (L0 to L5) has passed", and its live row L4 reads "`UNKNOWN` and `REFUSED` resolution as an
      Editor, `LINK`, `RAISE_NEW` and retry". The `UNKNOWN` resolution by `RAISE_NEW` ran live earlier (C-116, KEPTJSMQA-14); on 2026-12-21 a
      successful Editor `LINK` (C-122, KEPTJSMQA-27) and a REFUSED resolution and retry (C-121, KEPTJSMQA-26) ran live, each once. With L0 to
      L3 and L5 already passed, every row of the ADR 0023 live table has passed on the development site, so J3 is marked COMPLETE there.
      The ADR's stale status line ("implementation in progress"; "not complete until the live development verification has passed") and
      its N9 row ("three points") were corrected in the documentation commit `docs: mark J3 development verification complete`: the status
      now reads "Development implementation and live verification COMPLETE (L0-L5 PASS). Staging and Production have not been verified."
      The ADR's technical requirements, historical decisions and test semantics were not changed. This sign-off does not cover staging or
      production (nothing was deployed there), Viewer-role QA (BLOCKED), or the two operational items below.
    - **C-118 recurring retry behaviour is an outstanding operational issue.** C-118's customer has no mapped contact, so every delivery
      of its event fails before dispatch and is retried by the platform (about every 15 minutes, no attempt cap in Kept's recompute). The
      retention window ends about 2026-12-20T21:22Z (an inference), and the daily sweep (about 20:07Z) re-claims every open unmapped row.
      Waiving C-118 or mapping its contact is the owner's decision and has not been done. The "Request failed" counter counts C-118 and
      C-119 (2).
    - **The Forge wrapper `TypeError`** (`ERR_INVALID_ARG_TYPE`, `Buffer.byteLength`, "Received undefined", raised in the platform's
      `wipeResultIfAsyncAndNotRetryRequest`) follows each `worker.commitment_failed` retry. Confirmed: Kept's consumer returns
      `new InvocationError({ retryAfter, retryReason })` with no `retryData`; the installed `@forge/events` 3.0.12 types and the
      async-events documentation both mark `retryData` optional (maximum 4 KB); the SDK constructor returns a plain
      `{ _retry: true, retryOptions }`; the failure is raised inside the platform wrapper, not in Kept code, when it handles that retry
      result; and the redelivery that follows uses the platform's own backoff (about 38, 51, 117, 197, 606, then 903 s), not Kept's
      `retryAfter` of 30 s. Not proven: that the missing `retryData` causes the TypeError (the wrapper source is not available; the message
      is consistent with measuring the size of `undefined`), and that `retryData: {}` would fix it. Recommended, not done because it is a
      production code change: a test deploy returning `retryData: {}` to see whether the TypeError disappears; and, separately, treating a
      configuration failure such as `NOT_CONFIGURED_CUSTOMER_CONTACT` as terminal for that event instead of RETRY, since it cannot succeed
      until someone maps the contact. The documented four-retry cap is for Atlassian product-event triggers; Kept's queue consumer is bound
      by the async-events retention window instead (C-118 had 43 failed delivery audit events by 2026-12-20T07:11Z).
    - The J3 code and the records up to 2026-12-20 are committed and pushed (`b759456`, `631df53`). The 2026-12-21 documentation records
      (D5, A7, the restores, the L3 SQL-failure run and the L4 run) are in the local documentation commit
      `docs: mark J3 development verification complete`, which has not been pushed.
- **Issue panel and slip simulation**: re-verified live on 2.12.0 (2026-12-19): the panel loads on KEPTQA-5 and KEPTQA-1, and "Simulate +14 days" on KEPTQA-1 shows "SIMULATION — NOT SAVED", delivery Feb 20, 2027 to Mar 6, 2027, "No commitment gets worse".
- **Waive and renegotiate** (live, through the real resolver on QA probe commitments C-110 and C-111, not through the forms): waive without a reason is refused (`VALIDATION_FAILED`), with a reason it succeeds (WAIVED); renegotiate with a new date and reason succeeds and the commitment stays ACTIVE. The Ledger view, Risk Queue, Proof Pack, CSV export and detail view also answered `ok` in the same run.
- **Keyboard shortcuts** (live, Editor, Light): `j` `k` `Enter` `/` `r` `n` `g l` `g r` `g p` `g d` `?` `Esc` behave as documented;
  shortcut letters typed into the search box or a form field stay text; `g r` is ignored while a dialog is open; Ctrl+g does
  nothing. `[` and `]` need more than one page of data. **Update 2026-12-20: NOT TESTABLE.** The development site now has 18
  commitments and the ledger page size is 25 (`LEDGER_PAGE_SIZE`), so there is exactly one page; no record was created to force a second
  one. With one page both keys are harmless no-ops (observed).
- **CSV** (live): the template and the ledger export download inside the Jira frame (UTF-8 BOM; the Editor export has 13
  columns; no cell starts with `=`, `+`, `-` or `@`). A real file upload is read and reviewed; nothing is committed until "Import" is pressed, and it was not.
- **Print** (live): the Print button in the Proof Pack fires `beforeprint` and opens the browser print preview; `afterprint` fires when it is
  cancelled. The paper or PDF output itself was not inspected. With print media emulated while the host theme is dark, the
  Proof Pack renders as white paper with dark ink and no ARR.
- **Dark theme** (live, QA account only, restored to Light afterwards): all 15 pages were audited on 2.5.0; after the T1 fix the ledger,
  inspector and help were re-audited on 2.6.0, and the Discovery approve view on 2.7.0 (2.7.0 changed light and print
  tokens only). Each audit computed colour contrast on every text node and checked for hard-coded light surfaces and
  low-contrast graphics.
  Remaining flagged items are the disabled "Reset" button in the Proof Inspector (inactive controls are exempt) and
  token-driven inverted primary buttons. Dark/light styling uses Jira theme tokens with fixed fallbacks; no global inversion.
  Not rendered live in dark: an error banner and a loading skeleton (the contrast of every banner and chip colour pair is
  pinned by unit tests instead).
- **Accessibility**: tables have captions and column scopes, dialogs use the native `<dialog>`, statuses carry words as well
  as colour. Computed contrast was measured on 15 pages in both themes. No axe run, no screen reader; no WCAG conformance is
  claimed.
- **Observed once, not reproduced**: Forge log `jira.facts_issue_failed` (ERROR) for KEPTQA-1 at 2026-12-18T20:54:25Z. It is the
  catch-all for an unexpected failure reading the issue, and the log line deliberately carries no cause. Nine repeat loads of
  the Risk queue, Protection Center and dossier did not repeat it, and no recompute or status change followed. If it recurs,
  add the error class (never the message) to that log line.
- The production code was reviewed in session against OWASP Top 10 and CWE Top 25 (one LOW finding fixed earlier: extra
  discovery JQL with unbalanced parentheses could escape the project filter). semgrep and a cross-vendor audit were not run.
- Notification comments still carry the customer name, title and dates; see [ADR 0021](adr/0021-unknown-forecast-never-comments.md).
- **UI regression, non-Viewer (2026-12-20, Kept 2.18.0, development site, one Editor account, Light theme, dedicated QA Chrome).** Result:
  **95 scripted checks PASS, no functional application defect reproduced.** A mutation watch over every resolver call of the run listed
  read resolvers only; no save, link, waive, renegotiate, approve, reject or import call was made, and no QA record or customer mapping
  was changed. Evidence (local only, not in Git, `kept-qa\evidence\ui\`): `UI-REGRESSION-RESULT.txt` (consolidated, with the SHA-256 of
  every file), `T1-shortcuts-core.txt`, `T2-keys.txt`, `T2b-dialog-tab.txt`, `T3-issue-picker.txt`, `T4-issue-panel.txt`,
  `T5-a11y-theme.txt` with its `.audit.json`, `T7-states.txt`, `T8-nav-proof.txt` and 29 screenshots (money and emails masked).
  - **PASS:** the core shortcuts (10 of 10) and their suppression while typing or while a dialog is open; the `?` help dialog; `g l`,
    `g r`, `g p`, `g d`; Ctrl+g, Shift+g, a `g` followed by a pause longer than 1.5 s and `g` plus an unknown key do not navigate. The Jira
    issue picker was opened and inspected and searched only (28 project options; Search stays disabled until a project or two characters
    are given; changing the project clears the results; nothing was linked or unlinked). The issue panel on KEPTQA-1, -2 and -5 shows no
    email and no horizontal scroll; "Simulate +14 days" shows "SIMULATION — NOT SAVED" and a reload shows identical text. A Tab walk of the
    ledger reached 66 stops with a visible focus ring before focus left the frame for the Jira page; all controls have names and no id is
    duplicated. Contrast was computed on the ledger, Risk queue, detail, Promise Protection and Dependencies in light and dark; dark has 0
    failures. Loading shows a status, an aborted request shows an error banner with "Try again" that works from the keyboard, and the page
    recovers (light and dark). Risk and Commitments tabs, Enter to detail, Back, Forward, deep link and breadcrumb all behave; the
    evidence quality card, the forecast drift card and the Proof Pack (8 sections, no email, Print not pressed) render. Dark mode was applied
    inside the Kept frame only; the account's Jira theme was not changed.
  - **NOT TESTABLE:** the paging shortcuts `[` and `]` (18 commitments, page size 25; no record was created to force a second page).
  - **NOT TESTED by instruction:** Discovery reject, dismiss and reopen; the waive and renegotiate forms; saving or removing a link.
  - **BLOCKED:** every Viewer case. A genuine Viewer pass is not claimed; the blocker is the missing non-Editor login (see Blockers above).
  - **Observations, low severity, none a confirmed defect, source unchanged:** (1) the white check mark on the green "delivered" marker in
    the ledger measures 4.21:1 (9 px glyph, 11 instances); it passes 3:1 for a graphic and fails 4.5:1 for text, so whether it is a WCAG
    shortfall depends on how it is classified; (2) two tables on the Risk page have a visible heading but no caption or `aria-label`;
    (3) the native help dialog lets Tab move focus to the Jira page outside the iframe and back, with no trap and Esc closing it; (4) Enter
    in the issue picker's search box does not search, the button does; (5) for about 1 to 2 seconds after a ledger search is typed, `j`
    still acts on the previous list.
  - Early harness runs failed for reasons that were mistakes of the test script, not of the app (focus escaped to the Jira page during a
    Tab loop, which then let later letter keys reach Jira's own shortcuts; a wrong expectation that an Editor should not see ARR; a focus
    ring read after a programmatic focus). They were corrected and re-run; the corrections are listed at the top of
    `UI-REGRESSION-RESULT.txt`. No axe run and no screen reader were used, and no WCAG conformance is claimed.
- **Demo recording (2026-12-20), `Kept_Product_Demo.mp4`, outside Git.** Local only, `kept-qa\submission\` (with `Kept_Product_Demo.srt` and
  `Kept_Product_Demo_script.md`) and `kept-qa\evidence\demo\` (recorder log, assembly log, narration check, `demo-manifest.txt`). 202.97 s,
  1920×1080, 30 fps, H.264 High with AAC 48 kHz stereo, 31,494,791 bytes, SHA-256
  `ec842d5dfdd4532e1972662081bd3633f1b4771bd1c4d507580df9fc001637f0`. Re-verified on 2026-12-20: the hash equals the recorded value, a full
  FFmpeg decode ends with exit 0 and no error line, the file opens and plays in the Windows media engine (muted, 100 s to 103.98 s in 4 s),
  and the 33 captions are well-formed (no overlap, none empty) and each appears in the narration script text. It shows the Ledger, the Risk Queue with the Promise
  Delta, Dependencies and Forecast Drift, a commitment detail, Evidence Quality and the Proof Pack, on existing QA data with money and the
  account owner's name masked; the recording run made no write call. It does **not** show customer acceptance, the JSM portal panel,
  J3, Discovery, CSV, a Viewer, or any write action, and it does not claim J3 is complete (its closing card says acceptance requests are
  still being verified). The narration has not been reviewed by ear; the only objective check is an offline
  speech recognizer that matched 375 of 409 reference words (92 %). Dead loading time was cut in three scenes.
- **Release readiness, 2026-12-21: open items (a summary, not a sign-off).** J3 is COMPLETE on the development site: every row of the ADR 0023 live
  table (L0 to L5) PASSED, each as one observed run, and nothing was deployed to staging or production. L0 to L4 (as run) and MARKER_COLLISION
  PASS; L5 8 of 8 PASS (A7, the arm record, verified directly on 2026-12-21) and re-checked after the last restore (2.24.0); D5 index-lag
  probes PASS (10 of 10 visible on the first poll); the ADR L3 SQL-failure crash point (`AFTER_SEND_RECORD_FAILS`) PASS (one run,
  2026-12-21); the ADR live row L4 (Editor `LINK`, REFUSED resolution and retry) PASS (2026-12-21). ADR 0023's status line and its row N9 were
  corrected in the documentation commit (development only; staging and production not verified).
  Viewer QA BLOCKED. Paging shortcuts NOT TESTABLE. Discovery reject, dismiss and reopen, the waive and
  renegotiate forms and saving a link NOT TESTED. Operational, not product defects: C-118's recurring retries (its customer has no
  mapped contact; waiving or mapping is the owner's decision and has not been done), the Forge wrapper `TypeError` whose cause is
  unproven (the `retryData: {}` change is a production code change that has not been made), and the other QA customers that have no
  mapped JSM contact, which were deliberately left unmapped. No independent database introspection path exists. Staging and
  production were not touched. The documentation is committed locally (not pushed); no deployment came with it.

## Personal-data reporting and closed-account erasure (ADR 0024), 2026-12-22

Built test-first (the new suites failed before the code existed) and verified on the development site only. Production, staging
and Distribution were not touched.

- **Code.** Scope `report:personal-data`; daily scheduled function `personal-data-report` (300 s); migration
  `v019_create_account_reference` (registry of stored account IDs, with `stored_since` and `last_reported_at`); a scan of every
  column and JSON payload that can hold an account ID (backfill); `privacy.reportPersonalData` about once per 7 days per account (6-hour margin);
  `closed` erases the ID everywhere with the tombstone `system:erased-account` and removes the registry entry; `updated` restarts
  `stored_since`; a failed report marks nothing, so the next run retries. Account IDs were removed from log lines (logger
  redaction keys `account`, `actor`, `owner`; the Editor-check log no longer carries the ID).
- **Local checks.** `npm run verify` exit 0 (122 files, 2254 tests); `npm run test:coverage` exit 0; `forge lint` 0 errors,
  0 warnings, 1 approval `MAJOR_VERSION_RULE` (new scope, new major version).
- **Development, live.** 3.0.0 deployed and the installation upgraded with the new scope; v019 applied 2026-12-22T14:15:33Z.
  Atlassian's active and closed test accounts were imported as owners of two Draft commitments (C-123, C-124). First run:
  7 registered, 7 reported, 1 closed, 3 updated, 0 failures. The closed test account was erased (C-124 owner became the tombstone,
  `row_version` 1 to 2, registry entry removed); the active test account was kept; the three `updated` accounts had
  `stored_since` restarted. Later runs reported 0 (the 7-day cadence holds). The first run also registered the bare `system`
  automation actor; that was fixed test-first (3.1.0) and the next run dropped it. Final build with the daily schedule (3.2.0, later 3.4.0 after the contact fix);
  installation "Up-to-date". 28 runs in 3 hours, all `report_done`, no `report_failed` or `erase_failed`. C-124's detail view
  shows "Erased account". Record: QA evidence `pd-final/PD-RESULT.txt` (outside the repository).
- **Limits.** Atlassian has no designated test account for `updated`; that path was seen live on real development accounts and is
  unit-tested. Report failure, erase failure and retry were unit-tested, not forced live. An ID typed into free text is not
  rewritten (ADR 0024).
- **Pre-release audits (2026-12-22).** Two independent fresh-context audits (data and erasure; reporting, jobs and logs) each
  returned one high-severity finding, the same one: the `contact:<uuid>` values of a Settings change in audit history were not
  registered, reported or erased. Fixed test-first, together with a 6-hour margin on the 7-day cycle (a daily trigger that fires
  slightly early could otherwise stretch it to 8 days). A focused re-audit of the fix found 0 critical and 0 high; its medium
  finding (JSON-looking free text such as a customer's note was opened by the scan, so a note could plant account IDs) was fixed
  test-first the same way: only the outbox fields `beforeJson` and `afterJson` are read as JSON-in-a-string, one level deep. That
  last change was verified by tests and the live run below, not by a further independent audit. Not fixed, recorded in
  ADR 0024: one failing report batch fails the run; `LIMIT/OFFSET` scan cost on a very large audit history; account IDs typed
  into free text are not scanned.
- **Live validation of the fix, development 3.3.0 (temporary build with a 5-minute trigger and a throwaway probe, not
  committed; clean 3.4.0 with the daily trigger restored afterwards).** The closed test account was mapped as the portal
  contact of my own test customer and re-mapped to the active test account through Settings, so it survived only in a
  `SETTINGS_CHANGED` audit row. Run 2026-12-22T17:24:46Z: registered 3 new accounts (that one and two QA placeholder contacts
  from earlier QA), reported 3, Atlassian answered `closed` for 1, erase failures 0; afterwards no `audit_event` or `settings`
  row held the test account, the registry (read in the Developer Console) no longer listed it, and the 17:29:45Z run reported
  nothing and did not re-register the tombstone. The probe ran the real erase on TiDB with synthetic IDs: plain JSON in
  `audit_event` and JSON inside a JSON string (the Settings outbox) were both rewritten, a longer ID sharing a prefix was left
  alone, the outbox stayed valid JSON and the probe rows were removed. Run twice, same result. My test commitment C-123 is now
  Active and its customer's portal contact is the active test account (test data only).
