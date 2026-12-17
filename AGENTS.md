# Repository conventions for coding agents

Read `docs/PRODUCT_SPEC.md` (product specification), `docs/IMPLEMENTATION_CHECKLIST.md` (build status) and
the decisions in `docs/adr/` first.

## Commands

`npm run verify` (format:check, lint, typecheck, test) must pass before any commit.
`npm run test:coverage` enforces domain thresholds. `npm run format` fixes formatting.
Forge CLI needs Node ^22.23.4 / ^24.22.1 / ≥26.12.1 (`npm run check:runtime`).

## Architecture boundaries (ESLint-enforced)

`domain` is pure: no `@forge/*`, no `node:*`, no `application/infrastructure/functions/frontend`
imports, no clock or randomness (inject them). `application` may not import adapters or Forge.
Only `infrastructure/` and `functions/` import Forge packages. No business logic in handlers or UI.
`console.*` only in `src/functions/**`.

## Rules

- One forecast/status implementation: `evaluateCommitment`. Never re-derive status elsewhere.
- Money is integer minor units; contractual dates are date-only; instants are UTC.
- Validators take `unknown`, return `Result`, never throw on bad input.
- Migrations are append-only (`vNNN_`), idempotent, one statement; never edit a shipped one.
- No egress, no external services, no LLM calls in the core. Manifest contract test enforces it.
- Never log ARR, contract text, emails, notes or tokens. Omit ARR from non-editor responses entirely.
- Never mark a check passed that was not run; record BLOCKED with the prerequisite.
- Record material decisions as ADRs in `docs/adr/`. `TEAM.md` and `.aqg/` are local-only (git-ignored).
