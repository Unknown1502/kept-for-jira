# Local development

## Prerequisites

- **Node**: ≥ 22.12 for tests/lint/typecheck. **Forge CLI 16.1.0 needs Node ^22.23.4, ^24.22.1 or ≥ 26.12.1**;
  `npm run check:runtime` tells you which you have. Recommended: Node 24 LTS.
- npm ≥ 10. A Forge/Atlassian account and a development Jira/JSM site for anything beyond unit tests.

## Everyday commands

```bash
npm install            # exact pins, lockfile committed
npm run verify         # format:check + lint + typecheck + tests
npm run test:coverage  # coverage with domain thresholds
npm run check:runtime  # Node vs Forge CLI requirement
```

## Forge commands (need a login — see FORGE_INSTALL_AND_DEPLOY, not yet written)

`forge register` writes `app.id` into `manifest.yml`; `forge lint`; `forge deploy`; `forge install`.
Nothing has been registered or deployed yet.

## Offline manifest validation

Until you can run `forge lint`, validate against the CLI's own schema (`@forge/manifest` `validate()`) in a
directory containing `manifest.yml` with a placeholder `app.id` **and a copy of `src/`** (the validator
checks that handler and resource files exist). This is a substitute, not an equivalent. As of 2026-12-12 the
manifest validates with 0 errors; the only error without the placeholder is the missing `app.id`.

## The SQL adapter tests use SQLite

`tests/helpers/sqlite-executor.ts` builds an in-memory database from the real migration statements with the
built-in `node:sqlite` (Node >= 22.13; it prints an ExperimentalWarning, harmless). It proves the adapters'
statement shape and semantics, not TiDB behaviour. Real Forge SQL execution needs a site (BLOCKED).

## Running the UI (not done here)

The UI is a UI Kit app. `forge tunnel` / `forge deploy` need `forge register` + `forge login` and Node

> = 22.23.4 / 24.22.1. Then an administrator opens the **Kept** global page -> Settings and names the Jira
> group whose members may edit commitments. Until then nobody is an editor (fail closed). Do not install on a
> production site before the deep audit recorded in `TEAM.md` has run.

## Local-only files (never committed)

`TEAM.md` (task tracking) and `.aqg/` (engineering-gate ledgers) are git-ignored.

## Known issue: run tests from PowerShell/cmd

On the reference Windows/OneDrive machine, Vitest failed intermittently when launched from Git Bash. See TEST_PLAN.md (Known environment issue).

## Known issue: npm drops platform optional dependencies from the lockfile

Adding Forge packages made npm 11 rewrite `package-lock.json` without the per-platform optional entries
(`@rolldown/binding-*`, `lightningcss-*`, `fsevents`, ...), after which Vitest could not start ("Cannot find
native binding"). The 29 entries from the previous lockfile were restored (same versions and integrity
hashes) and `npm ci` verified. If a future `npm install` strips them again, restore them rather than
installing a single platform's binding with `--no-save`, or CI on another OS will fail.

## Seeing the real UI

There is no local look-alike preview any more (removed in ADR 0015): everything a person sees comes from the
real Jira site. Build the Custom UI with `npm run build:ui`, then use `forge tunnel` or `forge deploy` against
a development site. These need Node >= 22.23.4, `forge login`, and the app already registered (see
ATLASSIAN_VERIFICATION.md section 5). The unit and acceptance tests use in-memory fakes from `tests/helpers`,
including a synthetic five-commitment fixture; none of it ships in the app.
