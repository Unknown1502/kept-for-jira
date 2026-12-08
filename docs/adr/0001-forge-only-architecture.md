# ADR 0001 — Forge-only architecture, Node 24 runtime, repository layout

Status: Accepted (2026-12-08)

## Context

Kept must run entirely on Atlassian (Runs on Atlassian), with no external infrastructure or egress.
The master prompt prefers the current Node.js 24 runtime if the toolchain supports it. The Forge CLI
16.1.0 requires Node `^22.23.4 || ^24.22.1 || >=26.12.1`; the local machine has Node 22.17.1.

## Decision

- Forge-only: Forge SQL for data, async events for work queues, scheduled/product triggers for
  lifecycle; **no `permissions.external`, no remotes, no `fetch`** (enforced by a manifest contract test).
- `app.runtime.name: nodejs24.x`. Node 22/26 are one-line switches; no code depends on 24-only features.
- Repository root is the Forge app root (`manifest.yml` at the root), `src/` holds code. The master
  prompt's proposed tree is followed except `scripts/check-runtime.mjs` (plain JS, no build step) in
  place of `check-runtime.ts`.
- Strict layering enforced by ESLint `no-restricted-imports`: `domain` (pure) ← `application` (ports)
  ← `infrastructure`/`functions` (adapters) ← `frontend`. Domain may not import `@forge/*` or `node:*`.

## Consequences

- Local `forge` commands need Node ≥ 22.23.4 or ≥ 24.22.1 (documented in LOCAL_DEVELOPMENT.md);
  domain tests, lint and typecheck run on Node ≥ 22.12.
- A real `forge lint` is BLOCKED until `forge register`/`forge login` (see ATLASSIAN_VERIFICATION.md).
