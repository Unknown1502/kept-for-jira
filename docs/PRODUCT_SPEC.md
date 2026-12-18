# Kept — product specification

This page is the product specification. It is backed by the [architecture](ARCHITECTURE.md),
[data model](DATA_MODEL.md), [forecast model](FORECAST_MODEL.md), [security](SECURITY_AND_PRIVACY.md) and
[API / use cases](API_USE_CASES.md) documents and by the decisions in [adr/](adr/). The original
master prompt has been retired and is no longer a source; older documents that mention it do so
only as history. This page records what is **decided and built** versus **planned**.
"Kept" is a provisional name pending Marketplace name availability.

## What Kept is

A customer-commitment ledger for B2B teams on Jira and Jira Service Management. Each material promise
(customer, outcome, due date, ARR, consequence, owner, source reference, linked Jira work) is a
first-class record, continuously evaluated against Jira delivery facts, and confirmed by the customer
through a JSM request. Jira `Done` is **not** fulfilment: a commitment is _Fulfilled_ only after
customer confirmation, or an explicitly governed alternative with a recorded reason.

## Ownership of truth

| Fact                                                    | Owner                                                 |
| ------------------------------------------------------- | ----------------------------------------------------- |
| Promise, due date, ARR, consequence, owner, history     | Kept (Forge SQL)                                      |
| Issue status, due dates, versions, sprints, resolutions | Jira (re-read at evaluation time)                     |
| Customer identity, acceptance request and decision      | JSM (mirrored to Kept + audit log)                    |
| JQL index values                                        | Derived, rebuildable projection — never authoritative |

## Boundaries (non-negotiable)

No LLM dependency in the core, no CRM sync, no external email, no external backend/database, no
outbound non-Atlassian calls, no multi-currency accounting, no Marketplace billing. Rovo/MCP is a
secondary integration: the product must be fully useful with it disabled.

## Status vocabulary

Lifecycle: `DRAFT`, `ACTIVE`, `DELIVERED_PENDING_ACCEPTANCE`, `FULFILLED`, `WAIVED`.
Risk: `ON_TRACK`, `WATCH`, `AT_RISK`, `BREACHED`, `UNPLANNED`, `UNKNOWN` (never green), `DELIVERED`.

## Metrics (definitions)

- **On-time fulfilment rate** — commitments fulfilled by their contractual due date ÷ all commitments that fell due.
- **Warning lead time** — days from the first `AT_RISK` evaluation to the due date.
- **ARR exposed** — sum of ARR of open commitments in `AT_RISK` or `BREACHED` (one function, `computeExposure`, used by every surface; synthetic demo data excluded by default).
- **Unplanned promises** — commitments with no primary linked work and due within 90 days.
- **Customer acceptance cycle time** — delivery detected → customer decision.

## Validation hypotheses (not facts)

Prevalence of the problem and willingness to pay were **not verified** by the research; they are
hypotheses to test with design partners.

## Surfaces added on 2026-12-18 (built, deployed to development, not yet verified live)

- **Discovery** ([ADR 0019](adr/0019-auto-discovery.md)): a Jira administrator sets rules (a label, a contract-date or
  customer custom field, extra JQL; projects and issue types only narrow). Editors see matching Jira issues, read as
  themselves, and approve one into exactly one commitment linked as primary work, or reject (with a reason), dismiss
  or reopen it. Kept pre-fills only mapped fields; the Jira due date is never the contract date; nothing is recorded
  without an editor.
- **Promise Protection**, **Proof Pack** and **Dependencies** ([ADR 0016](adr/0016-promise-protection-center.md),
  [0017](adr/0017-proof-pack.md), [0018](adr/0018-dependency-table.md)).
- **Module-aware API** ([ADR 0020](adr/0020-module-aware-authorization.md)): the portal and the issue panel can call
  only their own functions.
- **Keyboard shortcuts**: `g` then `l` / `r` / `p` / `d` (ledger, risk, Protection, Dependencies), `?` for the list.

## Build status

See [IMPLEMENTATION_CHECKLIST.md](IMPLEMENTATION_CHECKLIST.md).
