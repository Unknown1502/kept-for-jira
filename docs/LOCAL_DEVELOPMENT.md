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

## Local UI preview (no Forge, no Jira)

`npm run preview` starts Vite on <http://127.0.0.1:5173/>. It runs the **real** `src/frontend` code and the
**real** application layer (`handleApiRequest`, the event pipeline, the notification policy) on the
in-memory fakes from `tests/helpers`, seeded with the Northwind demo (five promises; C-101/C-104 share
PLAT-12). `preview/shims/forge-react.tsx` is a DOM look-alike of the UI Kit components; `preview/backend.ts`
replaces `@forge/bridge`.

The toolbar switches role (editor sees ARR, viewer does not, admin sees settings), switches between the
ledger and the issue panel (PLAT-12 / PLAT-20), and fires a _simulated_ Jira event ("slip release 4.2 to
12 Feb"), which goes through the real ingest -> worker -> evaluate -> audit -> notification code.

What it is **not**: it is not Forge, not Jira and not Atlassian's real components, so layout, theming,
accessibility and the platform's behaviour are unverified. Data resets on every page load. Nothing leaves
the browser. The real app can only be seen with `forge tunnel` / `forge deploy`, which need Node >= 22.23.4,
`forge register` + `forge login` and a site (see ATLASSIAN_VERIFICATION.md section 5). `react-dom` is a
transitive dependency used only by the preview.
