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
- the interface as a Forge Custom UI ([ADR 0014](docs/adr/0014-custom-ui-frontend.md)).

Not yet deployed or run on a live Jira site: see [docs/IMPLEMENTATION_CHECKLIST.md](docs/IMPLEMENTATION_CHECKLIST.md)
and [ADR 0015](docs/adr/0015-real-product-no-demo-jsm-acceptance-automation-status.md) for exactly what is
PASS / BLOCKED / NOT STARTED.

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
