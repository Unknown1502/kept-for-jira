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
directory containing `manifest.yml` with a placeholder `app.id`. This is a substitute, not an equivalent.

## Local-only files (never committed)

`TEAM.md` (task tracking) and `.aqg/` (engineering-gate ledgers) are git-ignored.

## Known issue: run tests from PowerShell/cmd

On the reference Windows/OneDrive machine, Vitest failed intermittently when launched from Git Bash. See TEST_PLAN.md (Known environment issue).
