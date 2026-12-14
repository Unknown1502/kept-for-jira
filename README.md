# Kept — Customer Commitment Ledger for Jira

Every promise to a customer, tracked against the work that keeps it. A Forge-only app (no external
infrastructure) that records customer commitments, evaluates them against Jira delivery facts with a
deterministic forecast engine, and closes the loop with customer acceptance through JSM.

**Status:** verified offline only. The domain, the application layer and the Forge SQL adapters (tested on a
SQLite harness) exist, along with:

- server-side authorization with ARR redaction, and an audit trail;
- Jira linking, the issue panel and event-driven recomputation (logic);
- the v2 presentation layer;
- an administrator demo environment: load, safe reset and a labelled demo clock
  ([docs/DEMO_SCENARIO.md](docs/DEMO_SCENARIO.md));
- the V2 interface: responsive ledger with Promise Delta, detail, risk queue, issue panel and CSV import
  ([ADR 0012](docs/adr/0012-v2-ui-routing-breakpoints-and-ui-kit-limits.md)).

The app has **not** been deployed. The UI has been rendered only in a local look-alike preview
(`npm run preview`), and nothing has run against a real Forge SQL database or Jira site.
See [docs/IMPLEMENTATION_CHECKLIST.md](docs/IMPLEMENTATION_CHECKLIST.md) for exactly what is
PASS / BLOCKED / NOT STARTED.

```bash
npm install
npm run verify   # format:check + lint + typecheck + tests
```

Docs: [product spec](docs/PRODUCT_SPEC.md) · [architecture](docs/ARCHITECTURE.md) ·
[data model](docs/DATA_MODEL.md) · [forecast model](docs/FORECAST_MODEL.md) ·
[security](docs/SECURITY_AND_PRIVACY.md) · [threat model](docs/THREAT_MODEL.md) ·
[API / use cases](docs/API_USE_CASES.md) · [test plan](docs/TEST_PLAN.md) · [local development](docs/LOCAL_DEVELOPMENT.md) ·
[demo scenario](docs/DEMO_SCENARIO.md) ·
[platform verification](docs/platform/ATLASSIAN_VERIFICATION.md) · [ADRs](docs/adr/).

The canonical specification is [KEPT_Development_Master_Prompt.md](KEPT_Development_Master_Prompt.md).
"Kept" is a provisional name pending Marketplace availability.
