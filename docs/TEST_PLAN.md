# Test plan

| Level                   | Tooling                                             | Scope                                                                                                           | Status                                                                                                |
| ----------------------- | --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Unit (domain)           | Vitest                                              | Dates/time zones/DST, money, hashing, validators, lifecycle table, forecast pieces, exposure                    | Built — domain 270 tests                                                                              |
| Mutation spot-checks    | manual mutate-and-rerun                             | 11 targeted mutations of boundary logic (BREACHED/UNPLANNED edges, percentile rank, slack margin, …) all caught | Done once, not automated                                                                              |
| Static DDL contract     | Vitest                                              | Seven tables, order, no AUTO_INCREMENT/FK/destructive DDL, unique acceptance keys                               | Built                                                                                                 |
| Migration runner        | Vitest + fake mirroring SDK semantics               | Idempotent re-run, retry-then-succeed, deadline then throw                                                      | Built                                                                                                 |
| Manifest contract       | Vitest + `yaml`                                     | Runtime, no egress, handlers exist and export, wiring, queue name parity, limits                                | Built                                                                                                 |
| Offline manifest schema | `@forge/manifest` `validate()`                      | Whole manifest against the CLI's schema                                                                         | Passed 2026-12-08 (placeholder app id); not in CI yet                                                 |
| Application use cases   | Vitest + in-memory ports (`tests/helpers/fakes.ts`) | Authz, ARR redaction, CAS, recompute idempotency, notification dedupe, acceptance identity, sweep, seeder       | Built — 71 tests (incl. evaluation outcome + scenarios); 8 targeted mutations, 7 caught, 1 equivalent |
| Six scenarios           | Vitest (`tests/acceptance`)                         | PDF section 15 scenarios through real use cases                                                                 | Logic PASS; on-site BLOCKED — see ACCEPTANCE_SCENARIOS.md                                             |
| Real DB migration       | Forge SQL / TiDB                                    | Create seven tables, re-run, concurrent run                                                                     | **BLOCKED** — no Docker daemon / Forge site                                                           |
| `forge lint`            | Forge CLI                                           | Real lint                                                                                                       | **BLOCKED** — needs `forge register` + login                                                          |
| Integration (Jira/JSM)  | real site                                           | Events, indexing latency, portal access                                                                         | **BLOCKED** — needs provisioned site                                                                  |
| UI / a11y               | Slice 2+                                            |                                                                                                                 | NOT STARTED                                                                                           |

## Coverage gate

`npm run test:coverage`; domain thresholds enforced: statements/lines/functions ≥ 95 %, branches ≥ 90 %.
Last run: statements 96.38 %, branches 93.16 %, functions 97.24 %, lines 97.7 % (infrastructure
included; `src/functions` handlers are thin and exercised by the manifest contract test only).

## Known environment issue (root cause unresolved)

On this machine (Windows, repo inside OneDrive) `vitest run` intermittently failed **every** test file with
`TypeError: Cannot read properties of undefined (reading 'config')` at the first `describe`. It was observed
only when launched from **Git Bash** (cwd `/c/Users/...`); runs from **PowerShell** (cwd `C:\Users\...`) were
green every time (5 consecutive full runs). Pinning `pool: 'forks'` did **not** fix it and was reverted.
Hypothesis, not confirmed: a path-form difference makes vitest load two copies of its runner.
Workaround: run the suite from PowerShell or cmd. If this recurs in CI or on another machine, treat it as a
real defect and investigate before trusting results.
