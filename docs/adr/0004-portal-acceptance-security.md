# ADR 0004 — Portal acceptance security (design commitment; implementation in Slice 6)

Status: Accepted as a design constraint (2026-12-08). **Not yet implemented or verified on a live JSM site.**

## Decision

- The customer identity, request key and portal come **only** from the Forge resolver/extension
  context, never from client-supplied payload fields.
- A customer may act only on the acceptance row bound to _their_ request for the _current delivery
  cycle_; the decision (confirm / report gap) is an idempotent state transition guarded by
  `UNIQUE (commitment_id, delivery_cycle)` and an expected-state check.
- Customer-visible responses expose a minimal, whitelisted projection (title, due date, delivered
  state). ARR, internal links, owners, risk status and notes are never returned.
- Everything about `unlicensedAccess` behaviour and request permissions is BLOCKED until tested on a
  real site (ATLASSIAN_VERIFICATION.md §4). If it cannot be made to work, acceptance falls back to an
  internal, auditable `ALTERNATIVE_CONFIRMATION` (reason required) — already modelled in the lifecycle.
