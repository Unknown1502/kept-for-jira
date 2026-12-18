# Kept — Customer Commitment Ledger for Jira

Every promise to a customer, tracked against the work that keeps it. A Forge-only app (no external
infrastructure) that records customer commitments, evaluates them against Jira delivery facts with a
deterministic forecast engine, and closes the loop with customer acceptance through JSM.

**Status:** built for real Jira, verified locally only. There is no demo mode and no preview build: a fresh
install shows empty states and works only on the site's own Jira data. The domain, the application layer
and the Forge SQL adapters (tested on a SQLite harness) exist, along with:

- server-side authorization with ARR redaction, and an immutable audit trail;
- Jira project and issue discovery, owner search and commitment-to-issue linking;
- event-driven recomputation with a durable inbox, retries and a daily repair;
- customer acceptance through a Jira Service Management portal panel;
- an administrator Automation Center that reports only what each automation has actually done;
- the interface as a Forge Custom UI ([ADR 0014](docs/adr/0014-custom-ui-frontend.md));
- Promise Protection, Proof Pack and Dependencies ([ADR 0016](docs/adr/0016-promise-protection-center.md),
  [0017](docs/adr/0017-proof-pack.md), [0018](docs/adr/0018-dependency-table.md));
- Discovery: Jira issues suggested by administrator rules and approved by an editor
  ([ADR 0019](docs/adr/0019-auto-discovery.md));
- API functions that answer only the Forge module they belong to ([ADR 0020](docs/adr/0020-module-aware-authorization.md)).

Deployed to the Forge **development** environment (`forge deploy list`: 2026-12-18T14:50:12Z, Success, major
version 2; the development installation reports Up-to-date). Staging and production were not deployed. Behaviour on
the live Jira site has **not** been verified yet: see [docs/IMPLEMENTATION_CHECKLIST.md](docs/IMPLEMENTATION_CHECKLIST.md)
and [ADR 0015](docs/adr/0015-real-product-no-demo-jsm-acceptance-automation-status.md) for exactly what is
PASS / BLOCKED / NOT TESTED.

```bash
npm install
npm run verify   # format:check + lint + typecheck + tests
```

Docs: [product spec](docs/PRODUCT_SPEC.md) · [architecture](docs/ARCHITECTURE.md) ·
[data model](docs/DATA_MODEL.md) · [forecast model](docs/FORECAST_MODEL.md) ·
[security](docs/SECURITY_AND_PRIVACY.md) · [threat model](docs/THREAT_MODEL.md) ·
[API / use cases](docs/API_USE_CASES.md) · [test plan](docs/TEST_PLAN.md) · [local development](docs/LOCAL_DEVELOPMENT.md) ·
[test fixture scenario](docs/DEMO_SCENARIO.md) ·
[platform verification](docs/platform/ATLASSIAN_VERIFICATION.md) · [ADRs](docs/adr/).

The product specification is [docs/PRODUCT_SPEC.md](docs/PRODUCT_SPEC.md); build status is in
[docs/IMPLEMENTATION_CHECKLIST.md](docs/IMPLEMENTATION_CHECKLIST.md) and decisions are recorded in [docs/adr/](docs/adr/).
"Kept" is a provisional name pending Marketplace availability.
